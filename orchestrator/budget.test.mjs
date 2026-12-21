// node --test orchestrator/budget.test.mjs
// Model, effort and budgets per stage (T03). No Claude session is started here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT, MODEL, MAX_TURNS, JOB_BUDGET_USD, STAGE_BUDGETS_USD } from "./config.mjs";
import { STAGES, stageModel, stageBudget, stopMessage, BudgetError } from "./stages.mjs";
import { stageQueryOptions, usageRecord, runClaudeStage } from "./claude.mjs";

const job = path.join(ROOT, "workspace", "jobs", "zz-test-budget");

test("defaults: Opus 5.5, 40 turns, $6 per job, the user's per-stage caps", { skip: process.env.SF_MODEL || process.env.SF_BUDGET_JOB ? "env overrides set" : false }, () => {
  assert.equal(MODEL, "claude-opus-5-5");
  assert.equal(MAX_TURNS, 40);
  assert.equal(JOB_BUDGET_USD, 6);
  const want = { plan: 2.5, brief: 1, critic: 1, analyze: 1, motion: 1, sound: 1, repair: 0.75, studio: 0.75, photo: 1 };
  for (const [k, v] of Object.entries(want)) if (!process.env[`SF_BUDGET_${k.toUpperCase()}`]) assert.equal(STAGE_BUDGETS_USD[k], v, k);
});

test("effort: high for brief, plan and critic; medium for the rest", () => {
  const high = new Set(["brief", "plan", "review"]);
  for (const stage of Object.keys(STAGES)) {
    if (process.env[`SF_EFFORT_${stage.toUpperCase()}`]) continue;
    assert.equal(stageModel(stage).effort, high.has(stage) ? "high" : "medium", stage);
  }
  assert.equal(stageModel("plan", { SF_EFFORT_PLAN: "xhigh" }).effort, "xhigh");
  assert.equal(stageModel("plan", { SF_EFFORT_PLAN: "bogus" }).effort, "high");
});

test("every stage has a budget key with a cap; studio and repair are $0.75 by default", () => {
  for (const stage of Object.keys(STAGES)) assert.ok(STAGE_BUDGETS_USD[STAGES[stage].budget] > 0, stage);
  assert.equal(STAGES.review.budget, "critic");
  assert.equal(STAGES.studio.budget, "studio");
  assert.equal(STAGES.repair.budget, "repair");
  assert.ok(!STAGES.render && !STAGES.fix, "the video render is deterministic (T05): no Claude render/fix stage");
});

test("a stage gets min(stage cap, job budget left); nothing left -> not started with a clear message", () => {
  const o = { jobBudgetUsd: 6, minUsd: 0.05 };
  const cap = STAGE_BUDGETS_USD.plan;
  assert.equal(stageBudget("plan", 0, o).maxBudgetUsd, cap);
  assert.equal(stageBudget("plan", 0, o).limitedBy, "stage");
  const late = stageBudget("plan", 5, o);
  assert.equal(late.maxBudgetUsd, 1);
  assert.equal(late.limitedBy, "job");
  assert.equal(late.envVar, "SF_BUDGET_JOB");
  assert.throws(() => stageBudget("plan", 5.98, o), (e) => e instanceof BudgetError && /Job budget used up: \$5\.98 of \$6\.00/.test(e.message) && /SF_BUDGET_JOB/.test(e.message));
  assert.throws(() => stageBudget("studio", 7, o), BudgetError);
});

test("stop messages say what happened and which setting to raise", () => {
  const b = stageBudget("plan", 0, { jobBudgetUsd: 6 });
  assert.match(stopMessage("plan", "error_max_budget_usd", { costUsd: 2.61, budget: b }), /'plan' stage stopped: it reached its \$2\.50 budget after spending \$2\.61\. Raise SF_BUDGET_PLAN/);
  const j = stageBudget("plan", 5.5, { jobBudgetUsd: 6 });
  assert.match(stopMessage("plan", "error_max_budget_usd", { costUsd: 0.51, budget: j }), /job budget.*Raise SF_BUDGET_JOB/);
  assert.match(stopMessage("render", "error_max_turns", { maxTurns: 40 }), /after 40 turns.*SF_MAX_TURNS/);
});

test("query options carry model, effort and the budget cap", () => {
  const q = stageQueryOptions({ jobDir: job, stage: "plan", maxBudgetUsd: 1.25 });
  assert.equal(q.model, MODEL);
  assert.equal(q.effort, stageModel("plan").effort);
  assert.equal(q.maxBudgetUsd, 1.25);
  assert.equal(q.maxTurns, MAX_TURNS);
});

test("usage record keeps model, effort, cost, modelUsage, turns, duration and denials", () => {
  const u = usageRecord({
    stage: "plan", model: "claude-opus-5-5", effort: "high", budget: { maxBudgetUsd: 2.5, limitedBy: "stage" },
    result: { subtype: "error_max_budget_usd", total_cost_usd: 2.6, modelUsage: { "claude-opus-5-5": { inputTokens: 10, outputTokens: 5, costUSD: 2.6 } }, num_turns: 12, duration_ms: 1000, session_id: "s" },
    denials: [{ tool: "Bash", reason: "x" }], init: { model: "claude-opus-5-5" },
  });
  for (const k of ["stage", "model", "effort", "total_cost_usd", "modelUsage", "num_turns", "duration_ms", "denials", "subtype", "max_budget_usd"]) assert.ok(k in u, k);
  assert.equal(u.denials, 1);
  assert.equal(u.modelUsage["claude-opus-5-5"].costUSD, 2.6);
});

test("every project agent pins claude-opus-5-5 (full IDs are valid in subagent frontmatter)", () => {
  const dir = path.join(ROOT, ".claude", "agents");
  for (const f of fs.readdirSync(dir)) {
    const t = fs.readFileSync(path.join(dir, f), "utf8");
    assert.match(t, /^model: claude-opus-5-5$/m, f);
  }
  for (const f of ["motion-designer.md", "sound-designer.md"]) assert.match(fs.readFileSync(path.join(dir, f), "utf8"), /^effort: medium$/m, f);
});

// A stand-in for the SDK's query(): yields the given messages, then optionally throws like the SDK does after an
// error result.
const fakeQuery = (messages, throwAfter) => () => (async function* () {
  for (const m of messages) yield m;
  if (throwAfter) throw new Error(throwAfter);
})();
const init = { type: "system", subtype: "init", model: "claude-opus-5-5", skills: ["plan-edit"], agents: [], mcp_servers: [], plugins: [], session_id: "s1" };

test("a stage that hits its budget stops with a clear message and keeps its usage (SDK error after the result)", async () => {
  const events = [];
  const result = { type: "result", subtype: "error_max_budget_usd", total_cost_usd: 0.2423, num_turns: 2, duration_ms: 6236, modelUsage: { "claude-opus-5-5": { costUSD: 0.24 } }, session_id: "s1" };
  await assert.rejects(
    runClaudeStage({ jobDir: job, stage: "plan", prompt: "x", emit: (e) => events.push(e), abort: new AbortController(), maxBudgetUsd: 0.02, queryFn: fakeQuery([init, result], "Claude Code returned an error result: Reached maximum budget ($0.02)") }),
    (e) => {
      assert.match(e.message, /^The 'plan' stage stopped: it reached its \$0\.02 budget after spending \$0\.24\. Raise SF_BUDGET_PLAN/);
      assert.equal(e.usage.subtype, "error_max_budget_usd");
      assert.equal(e.usage.total_cost_usd, 0.2423);
      assert.equal(e.usage.max_budget_usd, 0.02);
      assert.equal(e.usage.model, "claude-opus-5-5");
      return true;
    },
  );
  assert.ok(events.some((e) => e.type === "budget" && e.max_budget_usd === 0.02));
  assert.ok(events.some((e) => e.type === "session" && e.model === "claude-opus-5-5"));
});

test("a successful stage returns its usage; a stage with no budget left never calls the SDK", async () => {
  const ok = { type: "result", subtype: "success", result: "done", total_cost_usd: 1.1, num_turns: 5, duration_ms: 10, modelUsage: {}, session_id: "s2",
    structured_output: { summary: "done", files_written: [], assumptions: [], warnings: [] } };
  const r = await runClaudeStage({ jobDir: job, stage: "studio", prompt: "x", emit: () => {}, abort: new AbortController(), queryFn: fakeQuery([init, ok]) });
  assert.equal(r.text, "done");
  assert.equal(r.usage.effort, stageModel("studio").effort);
  assert.equal(r.usage.max_budget_usd, STAGE_BUDGETS_USD.studio);
  let called = false;
  await assert.rejects(
    runClaudeStage({ jobDir: job, stage: "plan", prompt: "x", emit: () => {}, abort: new AbortController(), spentUsd: JOB_BUDGET_USD, queryFn: () => { called = true; } }),
    BudgetError,
  );
  assert.equal(called, false);
});

test("stall watchdog: a session that goes silent is stopped with a clear message (no hours-long hang)", async () => {
  const job = path.join(ROOT, "workspace", "jobs", "zz-test-stall");
  const prev = process.env.SF_STAGE_STALL_S;
  process.env.SF_STAGE_STALL_S = "0.3";
  // yields init, then waits forever unless the abort controller fires (like a stalled API stream)
  const silentQuery = ({ options }) => (async function* () {
    yield init;
    await new Promise((resolve, reject) => {
      options.abortController.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  })();
  const t0 = Date.now();
  const keepAlive = setInterval(() => {}, 50); // the server's HTTP listener does this in real runs (the stall timer is unref'd)
  try {
    await assert.rejects(
      runClaudeStage({ jobDir: job, stage: "review", prompt: "x", emit: () => {}, abort: new AbortController(), queryFn: silentQuery }),
      (e) => /stopped responding in the 'review' stage/.test(e.message) && e.subtype === "stalled" && e.usage?.stage === "review",
    );
    assert.ok(Date.now() - t0 < 5000, "stopped quickly");
  } finally {
    clearInterval(keepAlive);
    if (prev === undefined) delete process.env.SF_STAGE_STALL_S; else process.env.SF_STAGE_STALL_S = prev;
  }
});

// StyleForge UI - plain JS, no build step. Talks only to the local orchestrator.
import { showStudio } from "./studio.js";
const $ = (s, el = document) => el.querySelector(s);
let leaveStudio = null;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const api = async (url, opts = {}) => {
  const r = await fetch(url, opts);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `${r.status} ${r.statusText}`);
  return body;
};

const STAGES = {
  video: [
    ["prepare", "Measure", "reference + your clips"],
    ["analyze", "Read style", "style-analyst"],
    ["plan", "Plan cuts", "edit-planner"],
    ["approval", "Your OK", "approve or change"],
    ["render", "Render", "video-editor"],
    ["review", "QC", "qc-reviewer"],
    ["done", "Done", ""],
  ],
  photo: [
    ["prepare", "Measure", "reference + photos"],
    ["photo_plan", "Match look", "photo-editor"],
    ["approval", "Your OK", "approve or change"],
    ["photo_render", "Batch", "photo-editor"],
    ["photo_review", "QC", "qc-reviewer"],
    ["done", "Done", ""],
  ],
  template: [
    ["prepare", "Prepare", "your text and media"],
    ["render_template", "Render template", "local, no Claude"],
    ["approval", "Studio", "polish and render"],
    ["done", "Done", ""],
  ],
};
const TYPE_TEXT = { video: "Video", photo: "Photos", template: "Template" };
// Pipeline stages after which a watched template job jumps straight into the studio.
const TEMPLATE_AUTO_STUDIO = ["prepare", "render_template", "template_render"];
const STATUS_TEXT = {
  created: "Starting", queued: "Waiting in queue", running: "Working", awaiting_approval: "Needs your OK",
  done: "Done", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted",
};

let current = null; // { id, es }
let jobs = [];

// ---------- tiny markdown (headings, lists, tables, bold, code) ----------
function md(src) {
  const lines = String(src || "").split("\n");
  let html = "", list = false, table = null;
  const inline = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  const flushTable = () => {
    if (!table) return;
    const [head, , ...rows] = table;
    const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    html += "<table><thead><tr>" + cells(head).map((c) => `<th>${inline(c)}</th>`).join("") + "</tr></thead><tbody>" +
      rows.map((r) => "<tr>" + cells(r).map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>").join("") + "</tbody></table>";
    table = null;
  };
  for (const l of lines) {
    if (/^\s*\|/.test(l)) { if (list) { html += "</ul>"; list = false; } (table ||= []).push(l.trim()); continue; }
    flushTable();
    const h = l.match(/^(#{1,4})\s+(.*)/);
    const li = l.match(/^\s*[-*]\s+(.*)/) || l.match(/^\s*\d+\.\s+(.*)/);
    if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { html += "</ul>"; list = false; }
    if (h) html += `<h3>${inline(h[2])}</h3>`;
    else if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  flushTable();
  if (list) html += "</ul>";
  return html;
}

// ---------- sidebar ----------
async function loadJobs() {
  try { jobs = await api("/api/jobs"); } catch { jobs = []; }
  renderSide();
}
function renderSide() {
  const nav = $("#jobList");
  if (!jobs.length) { nav.innerHTML = `<p class="empty-list">No edits yet. Start one with your clips and a reference.</p>`; return; }
  nav.innerHTML = jobs.map((j) => `
    <a class="job-link" href="#/job/${j.id}" ${current?.id === j.id ? 'aria-current="page"' : ""}>
      <span class="dot ${j.status}"></span><span class="t">${esc(j.title)}</span>
      <span class="s">${TYPE_TEXT[j.type] || "Video"} · ${STATUS_TEXT[j.status] || j.status}</span>
    </a>`).join("");
}

// ---------- new job ----------
async function showNew() {
  closeStream();
  current = null;
  renderSide();
  const main = $("#main");
  main.innerHTML = "";
  main.append($("#tpl-new").content.cloneNode(true));
  const form = $("#newForm");
  const F = form.elements;
  const sync = () => document.body.classList.toggle("photo", F.type.value === "photo");
  form.addEventListener("change", sync);
  sync();
  try {
    const styles = await api("/api/styles");
    $("#presetSelect").innerHTML += styles.map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join("");
  } catch {}
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#formError");
    err.textContent = "";
    const fd = new FormData();
    const type = F.type.value;
    fd.append("type", type);
    fd.append("title", F.title.value);
    fd.append("brief", F.brief.value);
    fd.append("referenceUrl", F.referenceUrl.value);
    for (const f of F.media.files) fd.append("media", f);
    for (const f of F.reference.files) fd.append("reference", f);
    if (type === "video" && F.music.files[0]) fd.append("music", F.music.files[0]);
    const options = { aspect: F.aspect.value };
    if (F.style_preset.value) options.style_preset = F.style_preset.value;
    if (F.no_reference.checked) options.no_reference = true;
    if (type === "video") {
      options.captions = F.captions.checked;
      options.analyze_reference_speech = F.analyze_reference_speech.checked;
      if (F.target_seconds.value) options.target_seconds = Number(F.target_seconds.value);
    }
    fd.append("options", JSON.stringify(options));
    if (!F.media.files.length) return (err.textContent = "Add at least one of your own clips or photos.");
    if (!F.referenceUrl.value && !F.reference.files.length && !F.style_preset.value && !F.no_reference.checked)
      return (err.textContent = "Add a reference link, upload a reference, pick a saved style, or tick “No reference”.");
    const btn = $("#startBtn");
    btn.disabled = true;
    btn.textContent = "Uploading…";
    try {
      const job = await api("/api/jobs", { method: "POST", body: fd });
      await loadJobs();
      location.hash = `#/job/${job.id}`;
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      btn.textContent = "Start edit";
    }
  });
}

// ---------- job view ----------
const fileUrl = (id, p, dl) => `/api/jobs/${id}/file?path=${encodeURIComponent(p)}${dl ? "&download=1" : ""}`;
const img = (job, key, caption) => {
  const a = job.artifacts?.[key];
  if (!a) return "";
  return `<figure><img class="shot" loading="lazy" src="${fileUrl(job.id, a.path)}&v=${a.mtime}" alt="${esc(caption)}" /><figcaption>${esc(caption)}</figcaption></figure>`;
};
const textCache = new Map();
async function fetchText(job, key) {
  const a = job.artifacts?.[key];
  if (!a) return null;
  const k = `${job.id}:${key}:${a.mtime}`;
  if (!textCache.has(k)) textCache.set(k, fetch(fileUrl(job.id, a.path)).then((r) => r.text()).catch(() => ""));
  return textCache.get(k);
}

function strip(job) {
  const stages = STAGES[job.type];
  const order = stages.map((s) => s[0]);
  const cur = job.status === "done" ? "done" : job.status === "awaiting_approval" ? "approval" : job.stage || "prepare";
  let idx = order.indexOf(cur);
  if (["fix", "photo_fix"].includes(cur)) idx = order.indexOf(job.type === "photo" ? "photo_review" : "review");
  if (job.type === "template" && idx < 0) idx = order.indexOf("approval"); // studio actions (re-render, final render)
  return `<div class="strip" role="list" aria-label="Progress">` + stages.map(([k, name, who], i) => {
    let cls = "";
    if (i < idx || job.status === "done") cls = "done";
    if (i === idx && job.status !== "done") cls = ["failed", "interrupted", "cancelled"].includes(job.status) ? "failed" : k === "approval" ? "gate" : "active";
    return `<div class="frame ${cls}" role="listitem"><b>${name}</b><span>${esc(who)}</span></div>`;
  }).join("") + `</div>`;
}

async function renderJob(job) {
  const main = $("#main");
  const keepLog = $("#logBody");
  const logScroll = keepLog ? keepLog.innerHTML : "";
  const running = ["running", "queued", "created"].includes(job.status);
  const canResume = ["failed", "interrupted", "cancelled"].includes(job.status);
  const isTpl = job.type === "template";
  const [planMd, styleMd, reviewTxt] = await Promise.all([fetchText(job, "plan_summary"), fetchText(job, "style_profile_md"), fetchText(job, "qc_review")]);
  if (location.hash.match(/^#\/job\/([\w-]+)/)?.[1] !== job.id) return; // navigated away (e.g. into the studio) meanwhile
  let review = null;
  try { review = reviewTxt ? JSON.parse(reviewTxt) : null; } catch {}

  const videos = job.outputs.filter((o) => /\.(mp4|mov|webm)$/i.test(o));
  const images = job.outputs.filter((o) => /\.(jpe?g|png|webp)$/i.test(o));

  const approval = job.status === "awaiting_approval" && isTpl ? `
    <section class="panel approval" aria-labelledby="apH">
      <h2 id="apH">Template rendered</h2>
      <p class="hint">Open it in the studio to change the text, timing, music and sound, then render the final there. Mark it done when you are happy with it.</p>
      <div class="approve-row"><button class="btn" id="approveBtn">Mark done</button></div>
    </section>` : job.status === "awaiting_approval" ? `
    <section class="panel approval" aria-labelledby="apH">
      <h2 id="apH">Check the plan before rendering</h2>
      <p class="hint">${job.type === "photo" ? "One photo has been styled as a preview." : "Stills below show the look at key moments of a rough cut."} Approve to render, or describe what to change.</p>
      ${img(job, job.type === "photo" ? "photo_preview" : "stills", job.type === "photo" ? "Preview: before and after" : "Stills from the rough cut")}
      ${planMd ? `<div class="md">${md(planMd)}</div>` : ""}
      <div class="approve-row">
        <textarea id="fbText" rows="3" placeholder="e.g. Start on the latte-art shot, fewer zooms, captions a bit higher"></textarea>
        <button class="btn primary" id="approveBtn">Approve and render</button>
        <button class="btn" id="reviseBtn">Send changes</button>
      </div>
    </section>` : "";

  const output = (videos.length || images.length) ? `
    <section class="panel"><h2>Output</h2>
      ${videos.map((v) => `<video class="out" controls preload="metadata" src="${fileUrl(job.id, v)}&v=${job.updatedAt}"></video>
        <a class="dl" href="${fileUrl(job.id, v, 1)}">Download ${esc(v.split("/").pop())}</a>`).join("")}
      ${images.length ? `<div class="outputs">${images.map((p) => `<figure><img class="shot" loading="lazy" src="${fileUrl(job.id, p)}&v=${job.updatedAt}" alt="${esc(p)}"/><figcaption><a href="${fileUrl(job.id, p, 1)}">Download</a></figcaption></figure>`).join("")}</div>` : ""}
      ${img(job, "before_after", "Before and after")}
      ${job.status === "done" && !isTpl ? `<div class="approve-row"><textarea id="fbText" rows="2" placeholder="Want changes? Describe them and Claude will re-plan."></textarea><button class="btn" id="reviseBtn">Re-plan with changes</button></div>` : ""}
    </section>` : "";

  const qc = review ? `
    <section class="panel review"><h2>Quality check</h2>
      <p><span class="verdict ${esc(review.verdict)}">${review.verdict === "PASS" ? "Passed" : "Fixes requested"}</span>${review.score != null ? ` · score ${esc(review.score)}/10` : ""}</p>
      ${review.notes_for_user ? `<p>${esc(review.notes_for_user)}</p>` : ""}
      ${review.strengths?.length ? `<h3>Working well</h3><ul>${review.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
      ${review.fixes?.length ? `<h3>Fixes</h3><ul>${review.fixes.map((f) => `<li>${esc(f.what)} <small>(${esc(f.where || "")})</small></li>`).join("")}</ul>` : ""}
      ${img(job, "qc_sheet", "Your output, one frame per shot")}
    </section>` : "";

  const style = (job.artifacts.reference_sheet || styleMd) ? `
    <section class="panel"><h2>Reference style</h2>
      ${styleMd ? `<div class="md">${md(styleMd)}</div>` : `<p class="hint">Claude hasn't written the style profile yet.</p>`}
      <div class="shots">${img(job, "reference_sheet", "Reference, one frame per shot")}${img(job, "hook_sheet", "Reference, first 3 seconds")}${img(job, "grade_preview", "Colour match: original · graded · reference")}</div>
    </section>` : "";

  const plan = job.status !== "awaiting_approval" && planMd ? `
    <section class="panel"><details><summary>Edit plan</summary><div class="md">${md(planMd)}</div>
      ${img(job, "stills", "Stills")}</details></section>` : "";

  const footage = job.footage_sheets?.length ? `
    <section class="panel"><details><summary>Your footage as Claude sees it</summary><div class="shots">
      ${job.footage_sheets.map((p) => `<figure><img class="shot" loading="lazy" src="${fileUrl(job.id, p)}" alt="${esc(p)}"/></figure>`).join("")}</div></details></section>` : "";

  main.innerHTML = `
    <section class="page">
      <header class="job-head">
        <div>
          <h1>${esc(job.title)} <span class="status ${job.status}">${STATUS_TEXT[job.status] || job.status}</span></h1>
          <div class="meta">${isTpl ? `Template: ${esc(job.template || "")}` : job.type === "photo" ? "Photo look" : "Video edit"} · ${new Date(job.createdAt).toLocaleString()}${job.cost_usd ? ` · Claude usage $${job.cost_usd.toFixed(2)}` : isTpl ? " · rendered locally, no Claude usage" : ""}${job.referenceUrl ? ` · <a href="${esc(job.referenceUrl)}" target="_blank" rel="noreferrer">reference</a>` : ""}</div>
          ${job.error ? `<p class="form-error">${esc(job.error)}</p>` : ""}
        </div>
        <div class="actions">
          ${running ? `<button class="btn warn" id="cancelBtn">Stop</button>` : ""}
          ${canResume ? `<button class="btn primary" id="resumeBtn">Resume from ${esc(job.stage || "start")}</button>` : ""}
          ${(job.type === "video" || isTpl) && job.artifacts.edit_plan ? `<a class="btn primary" href="#/studio/${job.id}">Open in studio</a>` : ""}
          ${job.artifacts.style_profile ? `<button class="btn" id="saveStyleBtn">Save style</button>` : ""}
        </div>
      </header>
      ${strip(job)}
      <div class="grid">
        <div class="col">${approval}${output}${qc}${style}${plan}${footage}</div>
        <aside class="panel log" aria-label="Live log"><h2>${isTpl ? "Log" : "What Claude is doing"}</h2><div class="log-body" id="logBody" aria-live="polite">${logScroll}</div></aside>
      </div>
    </section>`;
  bindJobActions(job);
  const lb = $("#logBody");
  lb.scrollTop = lb.scrollHeight;
}

function bindJobActions(job) {
  const post = (path, body) => api(`/api/jobs/${job.id}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const guard = (btn, fn) => btn && btn.addEventListener("click", async () => {
    btn.disabled = true;
    try { await fn(); } catch (e) { alert(e.message); btn.disabled = false; }
  });
  guard($("#approveBtn"), () => post("approve"));
  guard($("#reviseBtn"), async () => {
    const t = $("#fbText")?.value.trim();
    if (!t) throw new Error("Describe what to change first.");
    await post("revise", { feedback: t });
  });
  guard($("#cancelBtn"), () => post("cancel"));
  guard($("#resumeBtn"), () => post("resume"));
  guard($("#saveStyleBtn"), async () => {
    const name = prompt("Name this style (letters, numbers, dashes):", job.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30));
    if (!name) { $("#saveStyleBtn").disabled = false; return; }
    const r = await post("save-style", { name });
    alert(`Saved as "${r.name}". Pick it under "Reference style" next time.`);
    $("#saveStyleBtn").disabled = false;
  });
}

function logLine(ev) {
  const d = document.createElement("div");
  d.className = `ev ${ev.type}`;
  const who = ev.who && ev.who !== "main" ? `<span class="who">[${esc(ev.who)}]</span> ` : "";
  switch (ev.type) {
    case "stage": d.textContent = `▸ ${ev.stage}`; break;
    case "text": d.innerHTML = who + esc(ev.text); break;
    case "tool": d.innerHTML = `${who}<span class="name">${esc(ev.name)}</span> ${esc(ev.detail || "")}`; break;
    case "tool_log": d.textContent = ev.text; break;
    case "tool_error": d.textContent = `tool error: ${ev.text}`; break;
    case "denied": d.textContent = `blocked ${ev.tool}: ${ev.reason}`; break;
    case "result": d.textContent = `${ev.stage} finished${ev.cost_usd != null ? ` ($${Number(ev.cost_usd).toFixed(3)}, ${ev.turns} turns)` : ""}`; break;
    case "session": d.textContent = `Claude session started (${ev.model || "default model"})`; break;
    case "error": d.textContent = `Error: ${ev.text}`; break;
    case "progress":
      d.textContent = `${typeof ev.pct === "number" && Number.isFinite(ev.pct) ? `${Math.round(ev.pct)}% · ` : ""}${ev.text || ev.step || ""}`;
      d.dataset.step = String(ev.step ?? "");
      break;
    default: d.textContent = ev.text || ev.type;
  }
  return d;
}

function closeStream() { if (current?.es) current.es.close(); }

async function showJob(id) {
  closeStream();
  current = { id };
  renderSide();
  $("#main").innerHTML = `<section class="page"><p>Loading…</p></section>`;
  let job;
  try { job = await api(`/api/jobs/${id}`); } catch (e) { $("#main").innerHTML = `<section class="page"><p class="form-error">${esc(e.message)}</p></section>`; return; }
  await renderJob(job);
  let lastStatus = job.status, lastArtifacts = JSON.stringify(job.artifacts) + job.outputs.join();
  const es = new EventSource(`/api/jobs/${id}/events`);
  current.es = es;
  let pending = null;
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === "job") {
      const j = ev.job;
      const sig = JSON.stringify(j.artifacts) + j.outputs.join();
      const idx = jobs.findIndex((x) => x.id === j.id);
      if (idx >= 0) { jobs[idx] = j; renderSide(); }
      // A template job finished rendering while you watch: polish it in the studio.
      if (j.type === "template" && j.status !== lastStatus && ["awaiting_approval", "done"].includes(j.status) && TEMPLATE_AUTO_STUDIO.includes(job.stage)) {
        clearTimeout(pending);
        if (current?.id === id) location.hash = `#/studio/${id}`;
        return;
      }
      if (j.status !== lastStatus || sig !== lastArtifacts || j.stage !== job.stage) {
        lastStatus = j.status; lastArtifacts = sig; job = j;
        clearTimeout(pending);
        pending = setTimeout(() => current?.id === id && renderJob(j), 150);
      }
      return;
    }
    const lb = $("#logBody");
    if (!lb) return;
    const stick = lb.scrollHeight - lb.scrollTop - lb.clientHeight < 40;
    const last = lb.lastElementChild;
    if (ev.type === "progress" && ev.step && last?.classList.contains("progress") && last.dataset.step === String(ev.step)) last.replaceWith(logLine(ev));
    else lb.append(logLine(ev));
    if (stick) lb.scrollTop = lb.scrollHeight;
  };
}

// ---------- doctor, lightbox, routing ----------
$("#doctorBtn").addEventListener("click", async () => {
  const dlg = $("#doctorDlg");
  $("#doctorBody").textContent = "Checking…";
  dlg.showModal();
  try {
    const r = await api("/api/doctor");
    $("#doctorBody").innerHTML = `<p>${r.ok ? "Everything required is installed." : "Some required pieces are missing."} Python: <code>${esc(r.python)}</code></p>` +
      r.checks.map((c) => `<div class="doc-row"><span class="${c.ok ? "good" : c.required ? "bad" : "opt"}">${c.ok ? "✔" : c.required ? "✘" : "–"}</span><span>${esc(c.name)}</span><span>${esc(c.ok ? c.detail || "" : c.hint || c.detail || "")}</span></div>`).join("");
  } catch (e) { $("#doctorBody").textContent = e.message; }
});
document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.matches?.("img.shot")) {
    const box = document.createElement("div");
    box.className = "lightbox";
    box.innerHTML = `<img src="${t.src}" alt="${esc(t.alt)}" />`;
    box.addEventListener("click", () => box.remove());
    document.addEventListener("keydown", function k(ev) { if (ev.key === "Escape") { box.remove(); document.removeEventListener("keydown", k); } });
    document.body.append(box);
  }
});
$("#newBtn").addEventListener("click", () => (location.hash = "#/new"));

async function route() {
  if (leaveStudio) { leaveStudio(); leaveStudio = null; }
  const st = location.hash.match(/^#\/studio\/([\w-]+)/);
  if (st) {
    closeStream();
    current = { id: st[1] };
    leaveStudio = await showStudio(st[1], { api, esc, fileUrl });
    return;
  }
  const m = location.hash.match(/^#\/job\/([\w-]+)/);
  if (m) showJob(m[1]);
  else showNew();
}
window.addEventListener("hashchange", route);
await loadJobs();
route();
setInterval(loadJobs, 15000);

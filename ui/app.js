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
    ["preflight", "Footage check", "local, no Claude"],
    ["analyze", "Read style", "style-analyst"],
    ["brief", "Brief", "creative-director"],
    ["plan", "Plan cuts", "edit-planner"],
    ["rough_cut", "Rough cut", "local + passes"],
    ["approval", "Your OK", "approve or change"],
    ["finish", "Render", "local; Claude only repairs"],
    ["qc", "QC", "checks + qc-reviewer"],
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
  // "Open studio now" (a video job with options.studio_only): a starter timeline, no Claude anywhere
  studio: [
    ["prepare", "Prepare", "index your clips"],
    ["starter_plan", "Starter timeline", "local, no Claude"],
    ["approval", "Studio", "edit and render"],
    ["done", "Done", ""],
  ],
};
const isStarter = (job) => job?.type === "video" && job.options?.studio_only === true;
const flowOf = (job) => (isStarter(job) ? "studio" : STAGES[job?.type] ? job.type : "video");
const TYPE_TEXT = { video: "Video", photo: "Photos", template: "Template", studio: "Studio" };
// Pipeline stages after which a watched template job jumps straight into the studio.
const TEMPLATE_AUTO_STUDIO = ["prepare", "render_template", "template_render"];
const STATUS_TEXT = {
  created: "Starting", queued: "Waiting in queue", running: "Working", awaiting_approval: "Needs your OK",
  done: "Done", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted",
};
// Template and starter-timeline jobs wait in the studio, not for a sign-off.
const statusText = (job) => (job.status === "awaiting_approval" && (job.type === "template" || isStarter(job)) ? "Ready to edit" : STATUS_TEXT[job.status] || job.status);
// Plain names for pipeline stages in the log (the job's own flow first, then any flow, then studio actions).
const STAGE_EXTRA = {
  fix: "Fixes", photo_fix: "Fixes", render_preview: "Preview render", render_stills: "Stills", render_finish: "Finish render",
  render_final: "Render final", studio_ask: "Studio change", template_render: "Re-render template",
  render: "Render", review: "Critic", repair: "Repair (Claude)",
  motion: "Motion pass", sound: "Sound pass", preview: "Stills + animatic", draft_vo: "Draft voice-over",
};
// Stages drawn on another stage's frame of the strip: sub-steps, and stage names of jobs made before the
// deterministic render (render, fix). A repair shows on the step it repairs.
const STRIP_ALIAS = { draft_vo: "plan", review: "qc", fix: "qc", render: "finish", photo_fix: "photo_review", motion: "rough_cut", sound: "rough_cut", preview: "rough_cut" };
const stripStage = (job) => {
  const st = job.stage === "repair" ? job.repair_for || "finish" : job.stage;
  return STRIP_ALIAS[st] || st;
};
function stageName(stage, flow) {
  const hit = (list) => list?.find((s) => s[0] === stage)?.[1];
  return hit(STAGES[flow]) || STAGE_EXTRA[stage] || Object.values(STAGES).map(hit).find(Boolean) || String(stage || "").replace(/_/g, " ");
}

let current = null; // { id, es }
let jobs = [];
let view = ""; // "home" | "new" | "job" | "studio"
let navSeq = 0; // bumped on every route change: async page builders stop once it has moved on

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
  const home = $("#homeLink");
  if (view === "home") home.setAttribute("aria-current", "page");
  else home.removeAttribute("aria-current");
  const bl = $("#brandLink");
  if (view === "brand") bl.setAttribute("aria-current", "page");
  else bl.removeAttribute("aria-current");
  const nav = $("#jobList");
  if (!jobs.length) { nav.innerHTML = `<p class="empty-list">No edits yet. Pick a start on Home or press New edit.</p>`; return; }
  nav.innerHTML = jobs.map((j) => `
    <a class="job-link" href="#/job/${j.id}" ${current?.id === j.id ? 'aria-current="page"' : ""}>
      <span class="dot ${j.status}"></span><span class="t">${esc(j.title)}</span>
      <span class="s">${TYPE_TEXT[flowOf(j)]} · ${esc(statusText(j))}</span>
    </a>`).join("");
}

// ---------- icons (inline SVG, decorative: the text next to them carries the meaning) ----------
const svgIcon = (d, cls = "ico") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${d}</svg>`;
const ICON = {
  x: svgIcon('<path d="M6 6l12 12M18 6L6 18"/>'),
  film: svgIcon('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4"/>'),
  image: svgIcon('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-9 9"/>'),
  file: svgIcon('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>'),
  music: svgIcon('<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'),
  back: svgIcon('<path d="M15 6l-6 6 6 6"/>'),
  spark: svgIcon('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>'),
  local: svgIcon('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  ok: svgIcon('<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.6 2.6L16 9.5"/>', "ico doc-ico good"),
  bad: svgIcon('<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>', "ico doc-ico bad"),
  opt: svgIcon('<circle cx="12" cy="12" r="9"/><path d="M8.5 12h7"/>', "ico doc-ico opt"),
};
// A drawn waveform for audio files (no decoding needed).
const WAVE = `<svg class="wave" viewBox="0 0 64 24" aria-hidden="true" focusable="false"><g stroke="currentColor" stroke-width="2.4" stroke-linecap="round">${
  [5, 9, 15, 8, 19, 12, 6, 14, 21, 11, 7, 16, 10, 5, 13, 18, 9, 6].map((h, i) => `<line x1="${3.5 + i * 3.4}" x2="${3.5 + i * 3.4}" y1="${12 - h / 2}" y2="${12 + h / 2}"/>`).join("")
}</g></svg>`;

// ---------- small helpers ----------
const KIND_TEXT = { video: "Video", image: "Photo", audio: "Audio", other: "File" };
const EXT = {
  video: ["mp4", "mov", "m4v", "webm", "mkv", "avi", "mts", "m2ts", "3gp"],
  image: ["jpg", "jpeg", "png", "webp", "heic", "heif", "gif", "bmp", "tif", "tiff", "avif"],
  audio: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "aif", "aiff"],
};
function kindOf(f) {
  const t = f.type || "";
  for (const k of ["video", "image", "audio"]) if (t.startsWith(`${k}/`)) return k;
  const ext = (f.name.split(".").pop() || "").toLowerCase();
  return Object.keys(EXT).find((k) => EXT[k].includes(ext)) || "other";
}
const fmtSize = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const fmtDur = (s) => {
  if (!Number.isFinite(s) || s <= 0) return "";
  const r = Math.max(1, Math.round(s));
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, "0")}`;
};
const chars = (s) => [...String(s ?? "")].length; // the server counts code points
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Wait for one media event (or fail on error / timeout).
const waitFor = (el, type, ms = 8000) => new Promise((resolve, reject) => {
  const done = (fn, v) => { clearTimeout(timer); el.removeEventListener(type, onOk); el.removeEventListener("error", onErr); fn(v); };
  const onOk = () => done(resolve);
  const onErr = () => done(reject, new Error("unreadable"));
  const timer = setTimeout(() => done(reject, new Error("timeout")), ms);
  el.addEventListener(type, onOk);
  el.addEventListener("error", onErr);
});

// Duration + a poster frame (videos) read in the browser; nothing is uploaded for this.
async function probeFile(it) {
  if (it.kind === "video") {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = it.url;
    try {
      await waitFor(v, "loadedmetadata");
      it.duration = v.duration;
      v.currentTime = Number.isFinite(v.duration) ? Math.max(0.05, Math.min(1, v.duration * 0.25)) : 0.5;
      await waitFor(v, "seeked");
      const w = 320, h = Math.max(1, Math.round((w * (v.videoHeight || 9)) / (v.videoWidth || 16)));
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(v, 0, 0, w, h);
      it.poster = c.toDataURL("image/jpeg", 0.8);
    } catch {}
    v.removeAttribute("src"); v.load();
  } else if (it.kind === "audio") {
    const a = document.createElement("audio");
    a.preload = "metadata"; a.src = it.url;
    try { await waitFor(a, "loadedmetadata"); it.duration = a.duration; } catch {}
    a.removeAttribute("src"); a.load();
  }
  if (it.kind !== "image" && it.url) { URL.revokeObjectURL(it.url); it.url = null; } // images keep theirs for the thumbnail
}

function thumbHTML(it) {
  const media = it.kind === "image" && it.url ? `<img src="${it.url}" alt="" />`
    : it.poster ? `<img src="${it.poster}" alt="" />`
    : it.kind === "audio" ? WAVE : it.kind === "video" ? ICON.film : it.kind === "image" ? ICON.image : ICON.file;
  const meta = [it.kind === "video" || it.kind === "audio" ? fmtDur(it.duration) || (it.probing ? "Reading…" : "") : "", fmtSize(it.file.size)].filter(Boolean).join(" · ");
  return `<li class="thumb" data-id="${it.id}">
    <div class="tm">${media}<span class="kind ${it.kind}"><i></i>${KIND_TEXT[it.kind]}</span></div>
    <div class="ti"><div class="nm" title="${esc(it.file.name)}">${esc(it.file.name)}</div><div class="mt">${esc(meta)}</div></div>
    <button type="button" class="rm" aria-label="Remove ${esc(it.file.name)}"><span>${ICON.x}</span></button>
  </li>`;
}

// A list of picked files with a drop zone that also opens the file picker. Adding appends; single keeps one.
let fileUid = 0;
function fileBin({ input, drop, list, accept, single = false, onChange }) {
  const items = [];
  const render = () => {
    list.innerHTML = items.map(thumbHTML).join("");
    if (single) drop.hidden = items.length > 0;
  };
  const add = (files) => {
    const ok = files.filter(accept);
    const skipped = files.filter((f) => !accept(f)).map((f) => f.name);
    if (single && ok.length) { items.splice(0).forEach(release); ok.splice(1); }
    for (const file of ok) {
      const it = { id: ++fileUid, file, kind: kindOf(file), url: URL.createObjectURL(file), duration: null, poster: null, probing: true };
      items.push(it);
      probeFile(it).then(() => {
        it.probing = false;
        if (!list.isConnected) return; // the page was left while the file was being read
        const li = list.querySelector(`[data-id="${it.id}"]`);
        if (!li) return;
        const focused = li.contains(document.activeElement);
        li.outerHTML = thumbHTML(it);
        if (focused) list.querySelector(`[data-id="${it.id}"] .rm`)?.focus();
        onChange({ probed: true });
      });
    }
    render();
    onChange({ added: ok.length, skipped });
  };
  const release = (it) => { if (it.url) URL.revokeObjectURL(it.url); it.url = null; };
  drop.addEventListener("click", () => input.click());
  input.addEventListener("change", () => { add([...input.files]); input.value = ""; });
  drop.addEventListener("dragenter", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; drop.classList.add("over"); });
  drop.addEventListener("dragleave", (e) => { if (!drop.contains(e.relatedTarget)) drop.classList.remove("over"); });
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); add([...(e.dataTransfer?.files || [])]); });
  list.addEventListener("click", (e) => {
    const btn = e.target.closest(".rm");
    if (!btn) return;
    const li = btn.closest("li");
    const i = items.findIndex((x) => String(x.id) === li.dataset.id);
    if (i < 0) return;
    release(items[i]);
    items.splice(i, 1);
    render();
    const next = list.querySelectorAll(".rm")[Math.min(i, items.length - 1)];
    (next || drop).focus();
    onChange({ removed: true });
  });
  return { items, add, releaseAll: () => items.forEach(release) };
}

// ---------- new job ----------
const STUDIO_PENDING = "sf-open-studio"; // jobs created with "Open studio now": jump into the studio once they are ready
const pendingStudio = () => { try { return new Set(JSON.parse(sessionStorage.getItem(STUDIO_PENDING) || "[]")); } catch { return new Set(); } };
const setPendingStudio = (id, on) => {
  const s = pendingStudio();
  on ? s.add(id) : s.delete(id);
  try { sessionStorage.setItem(STUDIO_PENDING, JSON.stringify([...s])); } catch {}
};

// POST with upload progress (fetch has none).
function postForm(url, fd, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.responseType = "json";
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => {
      const body = x.response || {};
      if (x.status >= 200 && x.status < 300) resolve(body);
      else reject(new Error(body.error || `${x.status} ${x.statusText}`));
    };
    x.onerror = () => reject(new Error("Couldn't reach StyleForge. Check that the server is still running, then try again."));
    x.send(fd);
  });
}

// T11: whether new edits start with the creative brief (gate 1). Default on (Q6); "Skip brief next time" turns it off.
const SKIP_BRIEF = "sf-skip-brief";
const skipBriefPref = () => { try { return localStorage.getItem(SKIP_BRIEF) === "1"; } catch { return false; } };
const setSkipBriefPref = (on) => { try { on ? localStorage.setItem(SKIP_BRIEF, "1") : localStorage.removeItem(SKIP_BRIEF); } catch {} };

let newPage = null; // file bins of the open New edit page (object URLs are released when it is left)

const ASPECT_TEXT = { "9:16": "9:16 vertical", "4:5": "4:5 feed", "1:1": "1:1 square", "16:9": "16:9 landscape", match: "Match reference" };

// Platform profiles (data/platforms.json via GET /api/platforms): the picker sends options.platform (an organic id) and
// options.ad; the server checks both. The hint shows the chosen profile's length notes (and its CTA rule for ads).
const PLATFORMS = [["reels", "Reels"], ["shorts", "Shorts"], ["tiktok", "TikTok"], ["generic", "Any"]];
const PLATFORM_TEXT = { reels: "Reels", shorts: "Shorts", tiktok: "TikTok", generic: "any platform" };
let platformsCache = null;
const loadPlatforms = () => (platformsCache ||= api("/api/platforms").catch((e) => { platformsCache = null; throw e; }));
const noRefs = (t) => String(t || "").replace(/\s*\[S\d+\](\[S\d+\])*/g, "").trim();
function platformHint(cat, platform, ad) {
  const profiles = cat?.profiles || {};
  const adId = `${platform}_ad`;
  const p = profiles[ad && profiles[adId] ? adId : platform];
  if (!p) return "Sets the safe zone for text, the file and bitrate caps and the length notes.";
  const parts = [`${p.label}: ${noRefs(p.length_notes)}`];
  if (ad && profiles[adId]) parts.push(noRefs(p.cta_notes));
  if (ad && !profiles[adId]) parts.push("There is no separate ad profile for Any: the ad checks (music and voice rights) still apply; for an ad safe zone pick the platform.");
  return parts.filter(Boolean).join(" ");
}
// The same two controls for the template form (the New edit page has them in index.html).
const platformFieldHTML = (idp) => `<fieldset class="field"><legend id="${idp}L">Platform</legend>
  <div class="seg" role="radiogroup" aria-labelledby="${idp}L" aria-describedby="${idp}Hint">${PLATFORMS.map(([v, t], i) => `<label><input type="radio" name="platform" value="${v}"${i ? "" : " checked"} /><span>${t}</span></label>`).join("")}</div>
  <label class="check"><input type="checkbox" name="ad" aria-describedby="${idp}Hint" /> <span>This is a paid ad <small>(stricter text zone and ad limits)</small></span></label>
  <small class="hint" id="${idp}Hint"></small></fieldset>`;
// Live hint for a platform fieldset inside `root` (radios name="platform", checkbox name="ad").
function bindPlatformHint(root, hintEl, onChange) {
  const pick = () => ({ platform: root.querySelector('input[name="platform"]:checked')?.value || "reels", ad: !!root.querySelector('input[name="ad"]')?.checked });
  const show = () => loadPlatforms().then((cat) => { if (hintEl.isConnected) { const { platform, ad } = pick(); hintEl.textContent = platformHint(cat, platform, ad); } }, () => {});
  root.querySelectorAll('input[name="platform"], input[name="ad"]').forEach((el) => el.addEventListener("change", () => { show(); onChange?.(); }));
  show();
  return pick;
}

// Leave whatever page was showing (the live log stream, the New edit page's file previews).
function leavePage() {
  closeStream();
  current = null;
  renderSide();
  if (newPage) { newPage.bins.forEach((b) => b.releaseAll()); newPage = null; }
}

// opts (from #/new?…): ref=reel|saved|none preselects Step 2 (not template: that opens a dialog); start=studio makes "Open studio now" the main action.
async function showNew(opts = {}) {
  const seq = navSeq;
  leavePage();
  const main = $("#main");
  main.innerHTML = "";
  main.append($("#tpl-new").content.cloneNode(true));
  const form = $("#newForm");
  const F = form.elements;
  // "Skip brief next time" (gate 1) is remembered here; the switch on this page sets it too
  if (F.creative_brief) {
    F.creative_brief.checked = !skipBriefPref();
    F.creative_brief.addEventListener("change", () => setSkipBriefPref(!F.creative_brief.checked));
  }
  const page = main.querySelector(".page.new");
  const studioFirst = opts.start === "studio";
  if (["reel", "saved", "none"].includes(opts.ref)) form.querySelector(`input[name="ref"][value="${opts.ref}"]`).checked = true;
  if (studioFirst) {
    form.querySelector(".sum-actions").prepend($("#studioBtn"), $("#studioHint")); // DOM order = visual order
    page.querySelector(".lead").textContent = "Add your clips and open them straight in the studio: they go onto a timeline you edit by hand, with no Claude usage. Or pick a style below and Start edit to have Claude plan the cut.";
  }
  let tried = null; // "start" | "studio" once a submit was attempted: problems then update live
  let styles = [];

  const onFiles = ({ skipped } = {}) => {
    if (skipped?.length) $("#formError").textContent = "";
    refresh(skipped);
  };
  const media = fileBin({ input: $("#mediaInput"), drop: $("#mediaDrop"), list: $("#mediaList"), accept: (f) => ["video", "image"].includes(kindOf(f)), onChange: onFiles });
  const refs = fileBin({ input: $("#refInput"), drop: $("#refDrop"), list: $("#refList"), accept: (f) => ["video", "image"].includes(kindOf(f)), onChange: onFiles });
  const musicSlot = $("#musicSlot");
  musicSlot.innerHTML = `<button type="button" class="drop compact" id="musicDrop" aria-describedby="musicL">${ICON.music}<span><strong>Drop a music track here</strong> or <span class="u">choose one</span><span class="drop-s">MP3, WAV, M4A…</span></span></button><ul class="thumbs rows" id="musicList" aria-label="Music track"></ul>`;
  const music = fileBin({ input: $("#musicInput"), drop: $("#musicDrop"), list: $("#musicList"), single: true, accept: (f) => kindOf(f) === "audio", onChange: onFiles });
  newPage = { bins: [media, refs, music] };
  // Files dropped next to a zone must not make the browser navigate away from the form.
  page.addEventListener("dragover", (e) => e.preventDefault());
  page.addEventListener("drop", (e) => e.preventDefault());

  const type = () => F.type.value;
  const ref = () => form.querySelector('input[name="ref"]:checked')?.value || "";
  const aspect = () => form.querySelector('input[name="aspect"]:checked')?.value || "match";
  const lenChoice = () => form.querySelector('input[name="len"]:checked')?.value || "";
  const seconds = () => (lenChoice() === "custom" ? Number(F.target_seconds.value) : Number(lenChoice())) || 0;
  const studioOnlyAllowed = () => type() === "video" && ref() !== "template";
  const platformPick = bindPlatformHint(form, $("#platHint"));

  // ----- problems: what's missing and how to fix it, next to the step -----
  function problems(mode) {
    const out = [];
    const r = ref();
    if (!(mode === "start" && r === "template") && !media.items.length)
      out.push({ step: 1, err: "mediaErr", focus: $("#mediaDrop"), mark: [$("#mediaDrop")],
        msg: type() === "photo" ? "Add at least one photo - drop files above or choose them." : "Add at least one video or photo - drop files above or choose them." });
    if (mode === "start") {
      if (!r) out.push({ step: 2, err: "refErr", focus: form.querySelector('input[name="ref"]'), mark: [$("#refChoice")],
        msg: "Pick a reference: paste a link, upload a reel, choose a saved style, use a template, or choose No reference." });
      if (r === "reel" && !F.referenceUrl.value.trim() && !refs.items.length)
        out.push({ step: 2, err: "reelErr", focus: F.referenceUrl, mark: [F.referenceUrl, $("#refDrop")], msg: "Paste a link to the reel or upload it - or pick another option above." });
      if (r === "saved" && !F.style_preset.value)
        out.push({ step: 2, err: "presetErr", focus: styles.length ? F.style_preset : form.querySelector('input[name="ref"][value="saved"]'), mark: [F.style_preset],
          msg: styles.length ? "Choose one of your saved styles from the list." : "You have no saved styles yet - pick another option above." });
    }
    if (r === "reel" && F.referenceUrl.value.trim() && !/^https?:\/\/[^\s/]+\.[^\s]+/i.test(F.referenceUrl.value.trim()))
      out.push({ step: 2, err: "reelErr", focus: F.referenceUrl, mark: [F.referenceUrl], msg: "That link looks incomplete - paste the full address, starting with https://" });
    if (type() === "video" && lenChoice() === "custom") {
      const n = Number(F.target_seconds.value);
      if (!F.target_seconds.value || !(n >= 3 && n <= 600))
        out.push({ step: 3, err: "lenErr", focus: F.target_seconds, mark: [F.target_seconds], msg: "Enter a length between 3 and 600 seconds, or pick Auto." });
    }
    return out;
  }
  function showProblems(list) {
    for (const id of ["mediaErr", "refErr", "reelErr", "presetErr", "lenErr"]) $(`#${id}`).textContent = "";
    form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute("aria-invalid"));
    form.querySelectorAll(".step").forEach((s) => s.classList.remove("has-error"));
    const seen = new Set();
    for (const p of list) {
      if (seen.has(p.err)) continue;
      seen.add(p.err);
      $(`#${p.err}`).textContent = p.msg;
      p.mark.forEach((el) => el?.setAttribute("aria-invalid", "true"));
      $(`#step${p.step}`).classList.add("has-error");
    }
    const steps = [...new Set(list.map((p) => p.step))];
    $("#sumNote").textContent = steps.length ? steps.length > 1 ? `Check steps ${steps.slice(0, -1).join(", ")} and ${steps.at(-1)} - each says what's missing.` : `Check step ${steps[0]} - it says what's missing.` : "";
  }

  // ----- summary card -----
  function refresh(skipped) {
    if (!form.isConnected) return; // late callbacks after leaving the page
    const t = type(), r = ref(), isTpl = r === "template";
    form.dataset.type = t;
    $("#mediaDropT").textContent = t === "photo" ? "Drop your photos here" : "Drop your clips and photos here";
    form.querySelectorAll(".ref-panel").forEach((p) => (p.hidden = p.dataset.for !== r));
    $("#customLen").hidden = lenChoice() !== "custom";

    // media line
    const n = { video: 0, image: 0 };
    let dur = 0, known = true;
    for (const it of media.items) {
      n[it.kind] = (n[it.kind] || 0) + 1;
      if (it.kind === "video") { if (Number.isFinite(it.duration)) dur += it.duration; else known = false; }
    }
    const parts = [n.video && plural(n.video, "video"), n.image && plural(n.image, "photo")].filter(Boolean);
    const mediaText = parts.length ? `${parts.join(", ")}${n.video && dur && known ? ` · ${fmtDur(dur)} of footage` : ""}` : "";
    $("#mediaSum").textContent = media.items.length ? `${plural(media.items.length, "file")} added: ${mediaText}.${skipped?.length ? ` Skipped ${skipped.join(", ")} - only videos and photos go here.` : ""}` : skipped?.length ? `Skipped ${skipped.join(", ")} - only videos and photos go here.` : "";
    const sm = $("#sumMedia");
    const musicName = t === "video" && music.items[0] ? ` · music: ${music.items[0].file.name}` : "";
    sm.textContent = isTpl ? "Not needed - the template brings its own" : mediaText ? mediaText + musicName : "Nothing added yet";
    sm.classList.toggle("missing", !isTpl && !mediaText);

    // style line
    let styleText = "Not chosen yet";
    if (r === "reel") {
      const url = F.referenceUrl.value.trim();
      let host = "";
      try { host = url ? new URL(url).hostname.replace(/^www\./, "") : ""; } catch {}
      styleText = host ? `Remake the reel from ${host}` : url ? "Remake the reel from your link" : refs.items.length ? `Remake ${plural(refs.items.length, "uploaded reference")}` : "Remake a reel - add its link or file";
    } else if (r === "saved") styleText = F.style_preset.value ? `Saved style "${F.style_preset.value}"` : "Saved style - choose one";
    else if (isTpl) styleText = "A template - pick it in the gallery";
    else if (r === "none") styleText = "No reference - planned from your brief";
    $("#sumStyle").textContent = styleText;
    $("#sumStyle").classList.toggle("missing", !r);

    // format line (a starter timeline has no reference to match, no captions and no target length: the studio sets those)
    const studioMain = studioFirst && studioOnlyAllowed();
    const fmt = [studioMain && aspect() === "match" ? "9:16 vertical (no reference to match)" : ASPECT_TEXT[aspect()]];
    if (t === "video") { const pp = platformPick(); fmt.push(`${PLATFORM_TEXT[pp.platform] || pp.platform}${pp.ad ? " ad" : ""}`); }
    if (t === "video" && studioMain) fmt.push("length and captions set in the studio");
    else if (t === "video") {
      const s = seconds();
      fmt.push(lenChoice() === "custom" && !s ? "custom length" : s ? `${s} s` : "auto length");
      fmt.push(F.captions.checked ? "captions on" : "no captions");
    }
    $("#sumFormat").textContent = isTpl ? "Chosen with the template" : fmt.join(" · ");
    $("#studioFmtNote").hidden = !studioMain;

    // Claude usage + what happens (for the main action)
    const local = isTpl || studioMain;
    const usage = $("#sumUsage");
    usage.classList.toggle("local", local);
    usage.querySelector("svg").outerHTML = local ? ICON.local : ICON.spark;
    $("#usageT").textContent = local ? "Renders locally, no Claude usage" : "Plans with Claude";
    const nClips = media.items.length;
    $("#usageD").textContent = studioMain ? "Your clips go straight onto a timeline in the order you add them. You edit it by hand and render on this computer."
      : local ? "A ready-made intro or outro for your own footage, rendered on this computer with your text, then opened in the studio."
      : t === "photo" ? `Claude looks at the reference and ${nClips ? plural(nClips, "photo") : "your photos"} to match the look. Usage grows with the number of photos.`
      : `Claude reads contact sheets of ${nClips ? plural(nClips, "file") : "your clips"}${r === "none" ? "" : " and the reference"} to plan the cut. Usage grows with the number and length of clips.`;
    const steps = isTpl ? ["Pick an intro or outro and type your text", "It renders on this computer", "Add your clips around it in the studio, then render the final"]
      : studioMain ? ["Add your clips", "They go onto a starter timeline", "Edit it in the studio, then render the final"]
      : t === "photo" ? [r === "none" ? "Measure your photos" : "Measure the reference and your photos", "Claude matches the look on one photo", "You approve it or ask for changes", "The whole batch is styled and checked"]
      : [r === "none" ? "Measure your clips" : "Measure the reference and your clips", r === "none" ? "Claude plans the cut from your brief" : "Claude plans the cut and shows stills", "You approve it or ask for changes", "Render and quality check"];
    $("#sumSteps").innerHTML = steps.map((s) => `<li>${esc(s)}</li>`).join("");

    // buttons
    const start = $("#startBtn");
    if (!start.classList.contains("busy")) start.textContent = isTpl ? "Choose a template" : "Start edit";
    const showStudio = studioOnlyAllowed();
    $("#studioBtn").hidden = !showStudio;
    $("#studioHint").hidden = !showStudio;
    start.classList.toggle("primary", !studioMain);
    $("#studioBtn").classList.toggle("primary", studioMain);

    // step markers + live problems after the first attempt
    $("#step1").classList.toggle("is-done", media.items.length > 0 && !isTpl);
    if (tried) showProblems(problems(tried));
  }

  // ----- template choice: opens the gallery picker -----
  let arrowKey = false;
  $("#refChoice").addEventListener("keydown", (e) => { arrowKey = e.key.startsWith("Arrow"); });
  $("#refChoice").addEventListener("pointerdown", () => { arrowKey = false; });
  const pickTemplate = () => openTemplatePicker();
  form.addEventListener("change", (e) => {
    if (e.target.name === "ref" && e.target.value === "template" && !arrowKey) pickTemplate();
    if (e.target.name === "len" && e.target.value === "custom") requestAnimationFrame(() => F.target_seconds.focus());
    refresh();
  });
  form.addEventListener("input", (e) => { if (e.target.matches("input[type=url], input[type=number], textarea, input[name=title]")) refresh(); });
  $("#browseTpl").addEventListener("click", pickTemplate);

  // ----- brief examples -----
  form.querySelectorAll("[data-insert]").forEach((chip) => chip.addEventListener("click", () => {
    const ta = F.brief;
    const add = chip.dataset.insert;
    if (!ta.value.includes(add)) ta.value = ta.value.trim() ? `${ta.value.replace(/\s+$/, "")} ${add}` : add;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    refresh();
  }));

  // ----- saved styles -----
  try {
    styles = await api("/api/styles");
    if (seq !== navSeq || !page.isConnected) return; // navigated away meanwhile
    $("#presetSelect").innerHTML += styles.map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join("");
    if (!styles.length) $("#presetHint").textContent = "No saved styles yet. Open a finished edit and press Save style to keep its look for next time.";
  } catch {}
  refresh();

  // ----- submit: Start edit, or Open studio now (same form, options.studio_only) -----
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const mode = e.submitter?.value === "studio" && studioOnlyAllowed() ? "studio" : "start";
    const err = $("#formError");
    err.textContent = "";
    if (mode === "start" && ref() === "template") { pickTemplate(); return; }
    tried = mode;
    const list = problems(mode);
    showProblems(list);
    if (list.length) { list[0].focus?.focus(); return; }

    const t = type(), r = ref();
    const fd = new FormData();
    fd.append("type", t);
    fd.append("title", F.title.value.trim());
    fd.append("brief", F.brief.value);
    fd.append("referenceUrl", r === "reel" ? F.referenceUrl.value.trim() : "");
    for (const it of media.items) fd.append("media", it.file, it.file.name);
    if (r === "reel") for (const it of refs.items) fd.append("reference", it.file, it.file.name);
    if (t === "video" && music.items[0]) fd.append("music", music.items[0].file, music.items[0].file.name);
    const options = { aspect: aspect() };
    if (r === "saved" && F.style_preset.value) options.style_preset = F.style_preset.value;
    if (r === "none") options.no_reference = true;
    if (t === "video") {
      options.captions = F.captions.checked;
      if (F.creative_brief && !F.creative_brief.checked) options.brief = false; // T11: plan straight from the text
      options.analyze_reference_speech = F.analyze_reference_speech.checked;
      if (seconds()) options.target_seconds = seconds();
      const pp = platformPick();
      options.platform = pp.platform;
      if (pp.ad) options.ad = true;
    }
    if (mode === "studio") {
      options.studio_only = true;
      if (options.aspect === "match") options.aspect = "9:16"; // a starter timeline measures no reference
      const hasRef = (r === "reel" && (F.referenceUrl.value.trim() || refs.items.length)) || (r === "saved" && F.style_preset.value);
      if (!hasRef) options.no_reference = true;
    }
    fd.append("options", JSON.stringify(options));

    const btn = mode === "studio" ? $("#studioBtn") : $("#startBtn");
    const label = btn.textContent;
    const buttons = [$("#startBtn"), $("#studioBtn")];
    buttons.forEach((b) => (b.disabled = true));
    btn.classList.add("busy");
    btn.textContent = "Uploading…";
    try {
      const job = await postForm("/api/jobs", fd, (p) => { btn.textContent = p < 1 ? `Uploading ${Math.round(p * 100)}%` : "Starting…"; });
      if (mode === "studio") setPendingStudio(job.id, true);
      await loadJobs();
      location.hash = `#/job/${job.id}`;
    } catch (ex) {
      err.textContent = `Couldn't start the edit: ${ex.message}`;
      buttons.forEach((b) => (b.disabled = false));
      btn.classList.remove("busy");
      btn.textContent = label;
      refresh();
    }
  });
}

// ---------- template gallery picker (self-contained: the New edit page and the home page open it) ----------
const FRAME = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080], "4:5": [1080, 1350] };
const MIN_READABLE_PX = 40; // smallest readable text on a 1080 px short side, unless template.json sets fit.min_px
const tplFileUrl = (id, rel) => `/api/templates/${encodeURIComponent(id)}/file/${String(rel).split("/").map(encodeURIComponent).join("/")}`;
const tplFonts = new Map();
function templateFont(id, rel) {
  const key = `${id}/${rel}`;
  if (!tplFonts.has(key)) {
    const family = `sf-tpl-font-${tplFonts.size}`;
    const face = new FontFace(family, `url("${tplFileUrl(id, rel)}")`);
    tplFonts.set(key, face.load().then((f) => { document.fonts.add(f); return family; }).catch(() => null));
  }
  return tplFonts.get(key);
}
let fitCtx = null;
// Lines the text needs at px inside boxW, wrapping at spaces (Infinity if one word is wider than the box).
// tracking = letter spacing in em, as the template draws it.
function linesAt(family, text, px, boxW, tracking = 0) {
  fitCtx ||= document.createElement("canvas").getContext("2d");
  const REF = 100; // measure once at a reference size, scale linearly
  fitCtx.font = `${REF}px ${family ? `"${family}", ` : ""}serif`;
  const k = px / REF, tr = tracking * px;
  const width = (s) => fitCtx.measureText(s).width * k + tr * Math.max(0, chars(s) - 1);
  const space = fitCtx.measureText(" ").width * k + 2 * tr; // the gap plus the spacing on both sides of it
  let lines = 1, cur = 0;
  for (const w of text.trim().split(/\s+/).filter(Boolean)) {
    const ww = width(w);
    if (ww > boxW) return Infinity;
    if (!cur) cur = ww;
    else if (cur + space + ww <= boxW) cur += space + ww;
    else { lines++; cur = ww; }
  }
  return lines;
}
// A simple estimate: fits / may be shrunk to fit / too long. Never blocks Create.
// template.json fit: width (of the frame), max_lines, min_px (smallest the template draws it), max_px (below this it
// looks shrunk), tracking (em), and per-format overrides in fit.aspects["16:9"] etc. Sizes are px on a 1080 px short side.
function fitEstimate(field, text, aspect, family) {
  if (!field.fit || !String(text).trim()) return null;
  const fit = { ...field.fit, ...(field.fit.aspects?.[aspect] || {}) };
  const [W, H] = FRAME[aspect] || FRAME["9:16"];
  const unit = Math.min(W, H) / 1080;
  const boxW = (Number(fit.width) || 0.8) * W;
  const maxLines = Number(fit.max_lines) || 2;
  const tracking = Number(fit.tracking) || 0;
  const minPx = (Number(fit.min_px) || MIN_READABLE_PX) * unit;
  const comfyPx = (Number(fit.max_px) || (Number(fit.min_px) || MIN_READABLE_PX) * 2) * unit;
  if (linesAt(family, text, minPx, boxW, tracking) > maxLines)
    return { cls: "err", text: `Too long - shorten it. Even at the smallest readable size it needs more than ${plural(maxLines, "line")} in ${aspect}.` };
  if (linesAt(family, text, comfyPx, boxW, tracking) > maxLines) return { cls: "warn", text: `May be shrunk to fit in ${aspect}.` };
  return null;
}

// Template cards (the home gallery and the picker share them). The muted preview loops on hover or keyboard focus,
// never with reduced motion.
let templatesCache = null;
const loadTemplates = async () => {
  try { templatesCache = await api("/api/templates"); } catch (e) { if (!templatesCache) throw e; }
  return templatesCache;
};
const tplMeta = (t) => [t.duration ? `${t.duration} s` : "", (t.aspects || []).join(", ")].filter(Boolean).join(" · ");
function tplCardHTML(t) {
  return `<li class="tpl-card" data-id="${esc(t.id)}">
    <div class="tpl-media">${t.poster_url ? `<img src="${esc(t.poster_url)}" alt="" loading="lazy" />` : ""}${t.preview_url ? `<video muted loop playsinline preload="none" tabindex="-1" aria-hidden="true" src="${esc(t.preview_url)}"></video>` : ""}</div>
    <div class="tpl-info">
      <h3>${esc(t.name)}</h3>
      <p class="tpl-meta">${esc(tplMeta(t))}</p>
      ${t.description ? `<p class="tpl-desc">${esc(t.description)}</p>` : ""}
      <button type="button" class="btn primary" data-use="${esc(t.id)}" aria-label="Use template: ${esc(t.name)}">Use template</button>
    </div>
  </li>`;
}
function playPreview(card, on) {
  const v = card.querySelector("video");
  if (!v) return;
  if (on && !reduceMotion()) {
    v.play().then(() => v.classList.add("on")).catch(() => {});
  } else {
    v.pause();
    v.classList.remove("on");
    if (v.readyState) v.currentTime = 0;
  }
}
function bindPreviews(root) {
  root.querySelectorAll(".tpl-card").forEach((card) => {
    if (!card.querySelector("video")) return;
    card.addEventListener("mouseenter", () => playPreview(card, true));
    card.addEventListener("mouseleave", () => { if (!card.contains(document.activeElement)) playPreview(card, false); });
    card.addEventListener("focusin", () => playPreview(card, true));
    card.addEventListener("focusout", (e) => { if (!card.contains(e.relatedTarget)) playPreview(card, false); });
  });
}

export function openTemplatePicker({ preselect } = {}) {
  return new Promise((resolve) => {
    let created = null;
    let list = [];
    const dlg = document.createElement("dialog");
    dlg.className = "tpl-dlg";
    dlg.setAttribute("aria-labelledby", "tplDlgH");
    dlg.innerHTML = `<div class="dlg-head"><h2 id="tplDlgH" tabindex="-1">Choose a template</h2><button type="button" class="icon-btn" data-close aria-label="Close">${ICON.x}</button></div>
      <div class="dlg-body" id="tplDlgBody"><p class="hint">Loading templates…</p></div>`;
    document.body.append(dlg);
    const body = dlg.querySelector("#tplDlgBody");
    const head = dlg.querySelector("#tplDlgH");
    dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());
    let downOnBackdrop = false; // close on a click that starts and ends on the backdrop
    dlg.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === dlg; });
    dlg.addEventListener("click", (e) => { if (downOnBackdrop && e.target === dlg) dlg.close(); });
    dlg.addEventListener("close", () => {
      dlg.querySelectorAll("video").forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); });
      dlg.remove();
      resolve(created);
    });
    dlg.showModal();

    function showList() {
      head.textContent = "Choose a template";
      if (!list.length) {
        body.innerHTML = `<p class="hint">No templates are installed yet. Templates live in the templates folder of StyleForge.</p>`;
        return;
      }
      body.innerHTML = `<p class="hint" style="margin-bottom:16px">Ready-made intros and outros to put around your own footage, rendered on this computer with your text - no Claude usage. Each opens in the studio when it's done.</p>
        <ul class="tpl-grid">${list.map(tplCardHTML).join("")}</ul>`;
      bindPreviews(body);
      body.querySelectorAll("[data-use]").forEach((b) => b.addEventListener("click", () => showFields(list.find((t) => t.id === b.dataset.use))));
    }

    async function showFields(tpl) {
      body.querySelectorAll("video").forEach((v) => v.pause());
      head.textContent = tpl.name;
      body.innerHTML = `<p class="hint">Loading ${esc(tpl.name)}…</p>`;
      let defaults = {}, brandProps = {};
      try {
        const full = await api(`/api/templates/${encodeURIComponent(tpl.id)}`);
        defaults = full.defaults || {};
        brandProps = full.brand_props || {}; // brand-aware templates: what an empty field becomes (brand/brand.json)
      } catch {}
      if (!dlg.open) return;
      const aspects = tpl.aspects?.length ? tpl.aspects : ["9:16"];
      let aspect = aspects.includes(tpl.default_aspect) ? tpl.default_aspect : aspects[0];
      const fields = (tpl.fields || []).filter((f) => f && f.key && f.key !== "aspect");
      const textFields = fields.filter((f) => f.type !== "color");
      const fid = (f) => `tf_${String(f.key).replace(/\W/g, "_")}`;
      const arCls = { "9:16": "", "16:9": "r169", "1:1": "r11" };
      const fieldHTML = (f) => {
        const id = fid(f), label = esc(f.label || f.key);
        const dv = defaults[f.key] ?? f.default ?? "";
        const bv = String(brandProps[f.key] ?? "");
        if (f.type === "color") {
          // an empty colour of a brand-aware template = the kit's colour; it is sent as "" unless changed, so the
          // render keeps following the kit
          const fromBrand = !dv && /^#[0-9a-f]{6}$/i.test(bv);
          const v = /^#[0-9a-f]{6}$/i.test(String(dv)) ? String(dv) : fromBrand ? bv : "#ffffff";
          return `<div class="field"><label for="${id}">${label}</label><div class="color-row"><input type="color" id="${id}" data-key="${esc(f.key)}" value="${esc(v)}"${fromBrand ? ` data-brand="${esc(v.toLowerCase())}"` : ""} /><output for="${id}" id="${id}_v">${esc(v.toUpperCase())}${fromBrand ? " (brand kit)" : ""}</output></div></div>`;
        }
        const max = Number(f.max) || 0;
        const v = String(dv);
        return `<div class="field">
          <div class="lab-row"><label for="${id}">${label}${f.required ? "" : ` <span class="opt-tag">(optional)</span>`}</label>${max ? `<span class="count" id="${id}_c">${chars(v)} / ${max}</span>` : ""}</div>
          <input type="text" id="${id}" data-key="${esc(f.key)}" value="${esc(v)}"${!v && bv ? ` placeholder="${esc(bv)}" data-brand="1"` : ""}${max ? ` maxlength="${max}"` : ""}${f.required ? " required" : ""} autocomplete="off" aria-describedby="${max ? `${id}_c ` : ""}${!v && bv ? `${id}_b ` : ""}${id}_fit ${id}_err" />
          ${!v && bv ? `<small class="brand-ph" id="${id}_b">Empty uses your brand kit: "${esc(bv)}"</small>` : ""}
          <p class="fit" id="${id}_fit" aria-live="polite"></p>
          <p class="field-error" id="${id}_err" role="alert"></p>
        </div>`;
      };
      body.innerHTML = `
        <button type="button" class="btn ghost back-btn" id="tplBack">${ICON.back}All templates</button>
        <div class="tpl-cols" style="margin-top:12px">
          <div class="tpl-prev">
            <div class="tpl-media ${arCls[aspect] || ""}" id="tplPrevMedia">${tpl.poster_url ? `<img src="${esc(tpl.poster_url)}" alt="" />` : ""}</div>
            <p>${tpl.duration ? `${esc(tpl.duration)} s · ` : ""}${esc(tpl.description || "")}</p>
          </div>
          <form class="tpl-form" id="tplForm" novalidate>
            ${fields.map(fieldHTML).join("")}
            ${aspects.length > 1 ? `<fieldset class="field"><legend id="tplAspL">Format</legend><div class="seg" role="radiogroup" aria-labelledby="tplAspL">${aspects.map((a) => `<label><input type="radio" name="tplAspect" value="${esc(a)}"${a === aspect ? " checked" : ""} /><span><i class="ar ${{ "9:16": "r916", "16:9": "r169", "1:1": "r11", "4:5": "r45" }[a] || "r11"}" aria-hidden="true"></i>${esc(a)}</span></label>`).join("")}</div></fieldset>` : `<p class="hint">Format: ${esc(aspect)}</p>`}
            ${platformFieldHTML("tplPlat")}
            <p class="form-error" id="tplErr" role="alert"></p>
            <div class="dlg-actions" style="margin-top:4px">
              <button type="button" class="btn" id="tplCancel">Cancel</button>
              <button type="submit" class="btn primary" id="tplCreate">Create</button>
            </div>
            <p class="hint" style="text-align:right">Renders locally, no Claude usage. Opens in the studio when it's done.</p>
          </form>
        </div>`;
      const tf = body.querySelector("#tplForm");
      body.querySelector("#tplBack").addEventListener("click", () => { showList(); body.querySelector(`[data-use="${CSS.escape(tpl.id)}"]`)?.focus(); });
      body.querySelector("#tplCancel").addEventListener("click", () => dlg.close());

      // live counts + text-fit estimate (fonts load from the template folder)
      const families = {};
      const check = (f) => {
        const el = tf.querySelector(`#${fid(f)}`);
        const out = tf.querySelector(`#${fid(f)}_fit`);
        if (!el || !out) return;
        const est = f.font && families[f.key] === undefined ? null : fitEstimate(f, el.value || (el.dataset.brand ? el.placeholder : ""), aspect, families[f.key]);
        const text = est?.text || "";
        if (out.textContent !== text) out.textContent = text;
        out.className = `fit ${est?.cls || ""}`;
      };
      textFields.forEach((f) => {
        if (f.font) templateFont(tpl.id, f.font).then((fam) => { families[f.key] = fam; check(f); });
        else families[f.key] = null;
        const el = tf.querySelector(`#${fid(f)}`);
        let timer = null;
        el.addEventListener("input", () => {
          const c = tf.querySelector(`#${fid(f)}_c`);
          if (c) { const n = chars(el.value), max = Number(f.max); c.textContent = `${n} / ${max}`; c.classList.toggle("full", n >= max); }
          if (el.value.trim()) { tf.querySelector(`#${fid(f)}_err`).textContent = ""; el.removeAttribute("aria-invalid"); }
          clearTimeout(timer);
          timer = setTimeout(() => check(f), 120);
        });
        check(f);
      });
      fields.filter((f) => f.type === "color").forEach((f) => {
        const el = tf.querySelector(`#${fid(f)}`);
        el.addEventListener("input", () => (tf.querySelector(`#${fid(f)}_v`).textContent = el.value.toUpperCase() + (el.dataset.brand && el.value.toLowerCase() === el.dataset.brand ? " (brand kit)" : "")));
      });
      tf.querySelectorAll('input[name="tplAspect"]').forEach((r) => r.addEventListener("change", () => {
        aspect = r.value;
        tf.parentElement.querySelector("#tplPrevMedia").className = `tpl-media ${arCls[aspect] || ""}`;
        textFields.forEach(check);
      }));
      const platformPick = bindPlatformHint(tf, tf.querySelector("#tplPlatHint"));
      (tf.querySelector("input[type=text]") || tf.querySelector("input"))?.focus();

      tf.addEventListener("submit", async (e) => {
        e.preventDefault();
        const errBox = tf.querySelector("#tplErr");
        errBox.textContent = "";
        let first = null;
        for (const f of textFields) {
          const el = tf.querySelector(`#${fid(f)}`);
          const bad = f.required && !el.value.trim();
          tf.querySelector(`#${fid(f)}_err`).textContent = bad ? `Type a ${String(f.label || f.key).toLowerCase()} - it's required.` : "";
          bad ? el.setAttribute("aria-invalid", "true") : el.removeAttribute("aria-invalid");
          if (bad && !first) first = el;
        }
        if (first) { first.focus(); return; }
        const props = {};
        for (const f of fields) {
          const el = tf.querySelector(`#${fid(f)}`);
          props[f.key] = f.type === "color" ? (el.dataset.brand && el.value.toLowerCase() === el.dataset.brand ? "" : el.value.toUpperCase()) : el.value.trim();
        }
        const title = (fields.some((f) => f.key === "title") && props.title) || tpl.name;
        const btn = tf.querySelector("#tplCreate");
        btn.disabled = true;
        btn.classList.add("busy");
        btn.textContent = "Creating…";
        try {
          const job = await api("/api/jobs", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: "template", template: tpl.id, title, props, options: { aspect, ...platformPick() } }) });
          created = job;
          await loadJobs();
          dlg.close();
          location.hash = `#/job/${job.id}`;
        } catch (ex) {
          errBox.textContent = `Couldn't create it: ${ex.message}`;
          btn.disabled = false;
          btn.classList.remove("busy");
          btn.textContent = "Create";
        }
      });
    }

    (async () => {
      try { list = await loadTemplates(); } catch (e) {
        body.innerHTML = `<p class="form-error" role="alert">Couldn't load the templates: ${esc(e.message)}</p>`;
        return;
      }
      if (!dlg.open) return;
      const pre = preselect && list.find((t) => t.id === preselect);
      if (pre) showFields(pre);
      else { showList(); body.querySelector("[data-use]")?.focus(); }
    })();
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
  const flow = flowOf(job);
  const stages = STAGES[flow];
  const order = stages.map((s) => s[0]);
  const gate = job.status === "awaiting_approval" ? (["preflight", "brief"].includes(job.stage) ? job.stage : "approval") : null; // the gate the job waits at
  const cur = job.status === "done" ? "done" : gate || stripStage(job) || "prepare";
  let idx = order.indexOf(cur);
  if (["template", "studio"].includes(flow) && idx < 0) idx = order.indexOf("approval"); // studio actions (re-render, final render)
  return `<div class="strip" role="list" aria-label="Progress">` + stages.map(([k, name, who], i) => {
    let cls = "";
    if (i < idx || job.status === "done") cls = "done";
    if (i === idx && job.status !== "done") cls = ["failed", "interrupted", "cancelled"].includes(job.status) ? "failed" : k === gate ? "gate" : "active";
    const state = cls === "done" ? "done" : cls === "gate" ? "waiting for you" : cls === "active" ? "in progress" : cls === "failed" ? "stopped" : "";
    return `<div class="frame ${cls}" role="listitem"${cls && cls !== "done" ? ' aria-current="step"' : ""}><b>${name}${cls === "done" ? '<i class="tick" aria-hidden="true"></i>' : ""}${state ? `<span class="sr-only"> (${state})</span>` : ""}</b><span>${esc(who)}</span></div>`;
  }).join("") + `</div>`;
}

// Critic rubric (T13, qc/review.json): one row per dimension, PASS / FIX / UNKNOWN with the evidence.
const RUBRIC = [["hook", "Hook"], ["message", "Message"], ["pacing", "Pacing"], ["framing", "Framing"], ["captions", "Captions"],
  ["audio", "Audio"], ["brand", "Brand"], ["cta", "Call to action"], ["brief_match", "Brief"]];
function rubricTable(d) {
  return `<table class="rubric"><thead><tr><th>Check</th><th>Result</th><th>Why</th></tr></thead><tbody>${RUBRIC.filter(([k]) => d[k]).map(([k, name]) =>
    `<tr><td>${name}</td><td><span class="verdict ${esc(d[k].rating)}">${d[k].rating === "PASS" ? "OK" : d[k].rating === "FIX" ? "Fix" : "Can't tell"}</span></td><td>${esc(d[k].evidence)}${d[k].where ? ` <small>(${esc(d[k].where)})</small>` : ""}</td></tr>`).join("")}</tbody></table>`;
}
// Time-coded notes (qc/notes.json): critic notes wait for Accept / Dismiss; accepted ones go to the next re-plan.
const fmtT = (n) => (n.t_in == null ? "whole edit" : `${Number(n.t_in).toFixed(1)}${n.t_out != null && n.t_out !== n.t_in ? `-${Number(n.t_out).toFixed(1)}` : ""} s`);
const NOTE_STATUS = { open: "waiting for you", accepted: "will be applied", dismissed: "dismissed", resolved: "done" };
function notesBlock(job, notes) {
  const busy = ["running", "queued"].includes(job.status);
  const accepted = notes.filter((n) => n.status === "accepted").length;
  return `<h3>Notes</h3>
    ${notes.length ? `<ul class="notes">${notes.map((n) => `<li data-note="${esc(n.id)}"><b>${esc(fmtT(n))}</b> ${esc(n.text)}${n.how ? ` <small>- ${esc(n.how)}</small>` : ""}
      <small>(${esc(n.source === "critic" ? "critic" : n.source === "qc" ? "QC" : "you")}, ${esc(NOTE_STATUS[n.status] || n.status)})</small>
      ${n.status === "open" ? `<button class="btn" data-note-set="accepted">Accept</button><button class="btn" data-note-set="dismissed">Dismiss</button>` : ""}
      ${n.status === "accepted" && n.source !== "user" ? `<button class="btn" data-note-set="open">Undo</button>` : ""}</li>`).join("")}</ul>` : `<p class="hint">No notes yet.</p>`}
    <form class="note-add" id="noteForm"><label>At <input name="t_in" type="number" min="0" step="0.1" placeholder="s" aria-label="Start time in seconds" style="width:5em" /></label>
      <input name="text" placeholder="Add a note, e.g. hold the first shot longer" aria-label="Note" style="flex:1;min-width:12em" />
      <button class="btn" type="submit">Add note</button></form>
    ${accepted ? `<div class="approve-row"><button class="btn primary" id="replanNotesBtn"${busy ? " disabled" : ""}>Re-plan with ${accepted} accepted note${accepted > 1 ? "s" : ""}</button></div>` : ""}`;
}

// Gate 1 (T11): the creative brief - pick one of three hooks, check the outline, CTA, coverage gaps and the shots to
// film, then approve (with text edits), add footage, rewrite it from a note, or skip it.
const INSPIRATION = [["TikTok Creative Center", "https://ads.tiktok.com/business/creativecenter"], ["Meta Ad Library", "https://www.facebook.com/ads/library/"],
  ["Google Ads Transparency Center", "https://adstransparency.google.com/"]];
function briefGate(job, b) {
  const L = b.length || {};
  const row = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  return `
    <section class="panel approval brief-gate" aria-labelledby="bgH">
      <h2 id="bgH">Creative brief: pick how it opens</h2>
      <p class="hint">Written from your brief and the clips the creative director looked at. Nothing is planned yet.</p>
      <div class="md">${md(b.summary || "")}</div>
      <h3>Length</h3>
      <p>${L.requested_seconds ? `You asked for ${esc(L.requested_seconds)} s. ` : ""}Recommended:
        <input id="bgLen" type="number" min="1" max="600" step="0.5" value="${esc(L.recommended_seconds ?? "")}" aria-label="Length in seconds" style="width:5em" readonly /> s</p>
      ${L.reason ? `<p class="hint">${esc(L.reason)}</p>` : ""}
      <h3>Hook: the first 1-2 seconds</h3>
      <div class="hooks" role="radiogroup" aria-label="Hook">${(b.hooks || []).map((h) => `
        <label class="hook-opt"><input type="radio" name="bgHook" value="${esc(h.id)}"${h.id === b.chosen_hook ? " checked" : ""} />
          <span><input class="bg-line" data-hook="${esc(h.id)}" value="${esc(h.line)}" placeholder="(no text: a visual hook)" aria-label="Hook ${esc(h.id)} line" readonly />
          <br />${esc(h.visual)} <small>- ${esc(h.why)}${h.footage_refs?.length ? ` [${esc(h.footage_refs.join("; "))}]` : ""}</small></span></label>`).join("")}</div>
      <h3>Outline</h3>
      <table class="rubric"><thead><tr><th>#</th><th>Seconds</th><th>Beat</th><th>Footage</th></tr></thead><tbody>
        ${(b.beats || []).map((x, i) => row([i + 1, esc(x.seconds), esc(x.purpose), x.gap ? `<strong>Gap:</strong> ${esc(x.gap_note)}` : esc((x.footage_refs || []).join("; "))])).join("")}</tbody></table>
      <h3>Call to action</h3>
      <p><input id="bgCta" value="${esc(b.cta?.line || "")}" aria-label="Call to action" style="min-width:18em" readonly /> <small>at ${esc(b.cta?.at_seconds)} s</small></p>
      ${b.cta?.how ? `<p class="hint">${esc(b.cta.how)}</p>` : ""}
      ${String(b.vo_script || "").trim() ? `<h3>Voice-over script</h3>
      <div class="vo-script">${String(b.vo_script).split("\n").filter((l) => l.trim()).map((l) => `<p>${esc(l)}</p>`).join("")}</div>
      <div class="draft-vo" id="draftVo" aria-live="polite"><p class="hint">Checking the draft voice…</p></div>` : ""}
      ${b.coverage?.gaps?.length ? `<h3>What your footage doesn't show</h3><ul class="preflight">${b.coverage.gaps.map((g) => `<li><strong>${esc(g.beat)}:</strong> ${esc(g.missing)}</li>`).join("")}</ul>` : `<p class="hint">Your footage covers every beat.</p>`}
      ${b.shot_list?.length ? `<h3>Film these</h3><table class="rubric"><thead><tr><th>Shot</th><th>Fills</th><th>How to film</th></tr></thead><tbody>${b.shot_list.map((x) => row([`${esc(x.shot)}${x.seconds ? ` <small>(${esc(x.seconds)} s)</small>` : ""}`, esc(x.why), esc(x.how_to_film)])).join("")}</tbody></table>` : ""}
      ${b.risks?.length ? `<details><summary>Risks</summary><ul>${b.risks.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></details>` : ""}
      <p class="hint">Formats in your niche, to look at (not copy): ${INSPIRATION.map(([n, u]) => `<a href="${u}" target="_blank" rel="noreferrer">${n}</a>`).join(" · ")}</p>
      <div class="approve-row">
        <button class="btn final" id="briefApproveBtn">Approve brief and plan</button>
        <button class="btn" id="briefEditBtn" type="button">Edit text</button>
        <button class="btn" id="addFootageBtn" type="button">Add footage</button>
        <input type="file" id="addFootageInput" multiple accept="video/*,image/*" hidden />
        <button class="btn" id="briefSkipBtn">Skip brief</button>
      </div>
      <label class="check"><input type="checkbox" id="skipBriefNext"${skipBriefPref() ? " checked" : ""} /> <span>Skip the brief for new edits</span></label>
      <p class="hint" id="addFootageMsg" aria-live="polite"></p>
      <div class="approve-row"><textarea id="fbText" rows="2" aria-label="What to change in the brief" placeholder="Or say what to change, e.g. make it 20 s and open on the flex"></textarea><button class="btn" id="reviseBtn">Rewrite the brief</button></div>
    </section>`;
}

// Footage preflight (T09, tools/preflight.py): warnings ("warn") first, then notes ("info").
const pfWarn = (job) => (job.preflight?.warnings || []).filter((w) => w.severity === "warn");
function preflightList(job) {
  const ws = [...(job.preflight?.warnings || [])].sort((a, b) => (a.severity === "warn" ? 0 : 1) - (b.severity === "warn" ? 0 : 1));
  if (!ws.length) return `<p class="hint">No problems found in your footage.</p>`;
  return `<ul class="preflight">${ws.map((w) => `<li class="${w.severity === "warn" ? "warn" : "info"}">${w.severity === "warn" ? "<strong>Check:</strong> " : ""}${esc(w.text)}</li>`).join("")}</ul>`;
}
function preflightPanel(job) {
  if (!job.preflight) return "";
  if (job.status === "awaiting_approval" && job.stage === "preflight") return `
    <section class="panel approval" aria-labelledby="pfH">
      <h2 id="pfH">Check your footage before Claude plans</h2>
      <p class="hint">Measured on this computer - nothing has been sent to Claude yet. Continue as it is, or add more clips first.</p>
      ${preflightList(job)}
      <div class="approve-row">
        <button class="btn final" id="approveBtn">Continue</button>
        <button class="btn" id="addFootageBtn" type="button">Add more footage</button>
        <input type="file" id="addFootageInput" multiple accept="video/*,image/*" hidden />
      </div>
      <p class="hint" id="addFootageMsg" aria-live="polite"></p>
    </section>`;
  const n = pfWarn(job).length, notes = (job.preflight.warnings || []).length - n;
  return `
    <section class="panel"><details${n && (["running", "queued"].includes(job.status) && ["preflight", "analyze", "brief", "plan"].includes(job.stage) || (job.status === "awaiting_approval" && job.stage === "brief")) ? " open" : ""}>
      <summary>Footage check: ${n ? `${n} warning${n > 1 ? "s" : ""}` : "no problems"}${notes ? `, ${notes} note${notes > 1 ? "s" : ""}` : ""}</summary>
      ${preflightList(job)}</details></section>`;
}

async function renderJob(job) {
  const main = $("#main");
  const keepLog = $("#logBody");
  const logScroll = keepLog ? keepLog.innerHTML : "";
  const running = ["running", "queued", "created"].includes(job.status);
  const canResume = ["failed", "interrupted", "cancelled"].includes(job.status);
  const isTpl = job.type === "template";
  const starter = isStarter(job);
  const local = isTpl || starter; // no Claude anywhere in these flows
  const [planMd, styleMd, reviewTxt, notes, briefTxt, shotMd, tplList] = await Promise.all([fetchText(job, "plan_summary"), fetchText(job, "style_profile_md"), fetchText(job, "qc_review"),
    job.type === "video" && !isStarter(job) ? api(`/api/jobs/${job.id}/notes`).then((r) => r.notes || []).catch(() => []) : Promise.resolve([]),
    fetchText(job, "creative_brief"), fetchText(job, "shot_list"),
    isTpl ? (templatesCache ? Promise.resolve(templatesCache) : loadTemplates().catch(() => [])) : Promise.resolve(null)]);
  // the template's name from the catalogue (job.template is its id)
  const tplName = isTpl ? (tplList || []).find((t) => t.id === job.template)?.name || job.template || "" : "";
  const plat = job.type === "video" && job.options?.platform ? ` · ${PLATFORM_TEXT[job.options.platform] || job.options.platform}${job.options.ad ? " ad" : ""}` : "";
  let cbrief = null;
  try { cbrief = briefTxt ? JSON.parse(briefTxt) : null; } catch {}
  const atBrief = job.status === "awaiting_approval" && job.stage === "brief";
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
    </section>` : job.status === "awaiting_approval" && starter ? `
    <section class="panel approval" aria-labelledby="apH">
      <h2 id="apH">Starter timeline ready</h2>
      <p class="hint">Your clips are on a timeline in the order you added them. Open it in the studio to trim, arrange and add text, music and sound. Render final there, or here once you are happy with it.</p>
      <div class="approve-row"><button class="btn final" id="approveBtn">Render final</button></div>
    </section>` : job.status === "awaiting_approval" ? `
    <section class="panel approval" aria-labelledby="apH">
      <h2 id="apH">Check the plan before rendering</h2>
      <p class="hint">${job.type === "photo" ? "One photo has been styled as a preview." : "Stills below show the look at key moments of a rough cut."} Approve to render, or describe what to change.</p>
      ${img(job, job.type === "photo" ? "photo_preview" : "stills", job.type === "photo" ? "Preview: before and after" : "Stills from the rough cut")}
      ${job.type !== "photo" && job.artifacts.animatic ? `<figure class="animatic"><video class="out" controls muted playsinline preload="metadata" src="${fileUrl(job.id, job.artifacts.animatic.path)}&v=${job.artifacts.animatic.mtime}#t=0.8"></video><figcaption>Animatic: the rough cut with shot numbers and notes (small and fast to load; the final render is full quality)</figcaption></figure>` : ""}
      ${job.type !== "photo" && job.artifacts.draft_vo ? `<figure class="draft-audio"><audio controls preload="none" src="${fileUrl(job.id, job.artifacts.draft_vo.path)}&v=${job.artifacts.draft_vo.mtime}"></audio><figcaption><b class="draft-tag">DRAFT</b> voice-over made on this computer for timing; it is mixed in at the final render. Replace it with your own recording before publishing.</figcaption></figure>` : ""}
      ${planMd ? `<div class="md">${md(planMd)}</div>` : ""}
      <div class="approve-row">
        <textarea id="fbText" rows="3" aria-label="What to change" placeholder="e.g. Start on the latte-art shot, fewer zooms, captions a bit higher"></textarea>
        <button class="btn final" id="approveBtn">Approve and render</button>
        <button class="btn" id="reviseBtn">Send changes</button>
      </div>
    </section>` : "";

  const output = (videos.length || images.length) ? `
    <section class="panel"><h2>Output</h2>
      ${videos.map((v) => `<video class="out" controls preload="metadata" src="${fileUrl(job.id, v)}&v=${job.updatedAt}"></video>
        <a class="btn dl" href="${fileUrl(job.id, v, 1)}">Download ${esc(v.split("/").pop())}</a>`).join("")}
      ${images.length ? `<div class="outputs">${images.map((p) => `<figure><img class="shot" loading="lazy" src="${fileUrl(job.id, p)}&v=${job.updatedAt}" alt="${esc(p)}"/><figcaption><a href="${fileUrl(job.id, p, 1)}">Download</a></figcaption></figure>`).join("")}</div>` : ""}
      ${img(job, "before_after", "Before and after")}
      ${job.status === "done" && !local ? `<div class="approve-row"><textarea id="fbText" rows="2" aria-label="Changes to make" placeholder="Want changes? Describe them and Claude will re-plan."></textarea><button class="btn" id="reviseBtn">Re-plan with changes</button></div>` : ""}
    </section>` : "";

  const qc = review || notes.length ? `
    <section class="panel review"><h2>Quality check</h2>
      ${review ? `<p><span class="verdict ${esc(review.verdict)}">${review.verdict === "PASS" ? "Passed" : "Changes suggested"}</span>${review.score != null ? ` · score ${esc(review.score)}/10` : ""}${review.compared_to_previous && review.compared_to_previous !== "n/a" ? ` · ${esc(review.compared_to_previous)} than the previous version` : ""}</p>` : ""}
      ${review?.notes_for_user ? `<p>${esc(review.notes_for_user)}</p>` : ""}
      ${review?.dimensions ? rubricTable(review.dimensions) : ""}
      ${review?.strengths?.length ? `<h3>Working well</h3><ul>${review.strengths.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
      ${!review?.dimensions && review?.fixes?.length ? `<h3>Fixes</h3><ul>${review.fixes.map((f) => `<li>${esc(f.what)} <small>(${esc(f.where || "")})</small></li>`).join("")}</ul>` : ""}
      ${job.type === "video" && !local ? notesBlock(job, notes) : ""}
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

  // Local flows (template, starter timeline) show their progress up top instead of an empty column.
  const runPanel = local && running ? `
    <section class="panel run-panel" aria-labelledby="runH">
      <h2 id="runH">${job.status === "queued" ? "Waiting to start" : isTpl ? "Rendering your template" : "Building your starter timeline"}</h2>
      <div class="run-bar" id="runBar" role="progressbar" aria-labelledby="runH" aria-valuemin="0" aria-valuemax="100"><i></i></div>
      <p class="run-text" id="runText"></p>
    </section>` : "";

  const footage = job.footage_sheets?.length ? `
    <section class="panel"><details><summary>${local ? "Your footage" : "Your footage as Claude sees it"}</summary><div class="shots">
      ${job.footage_sheets.map((p) => `<figure><img class="shot" loading="lazy" src="${fileUrl(job.id, p)}" alt="${esc(p)}"/></figure>`).join("")}</div></details></section>` : "";

  main.innerHTML = `
    <section class="page">
      <header class="job-head">
        <div>
          <h1>${esc(job.title)} <span class="status ${job.status}">${esc(statusText(job))}</span></h1>
          <div class="meta">${isTpl ? `Template: ${esc(tplName)}` : starter ? "Starter timeline" : job.type === "photo" ? "Photo look" : "Video edit"}${esc(plat)} · ${new Date(job.createdAt).toLocaleString()}${job.cost_usd ? ` · Claude usage $${job.cost_usd.toFixed(2)}` : local ? " · rendered locally, no Claude usage" : ""}${job.referenceUrl ? ` · <a href="${esc(job.referenceUrl)}" target="_blank" rel="noreferrer">reference</a>` : ""}</div>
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
        <div class="col">${runPanel}${atBrief && cbrief ? briefGate(job, cbrief) : ""}${["preflight", "brief"].includes(job.stage) && job.status === "awaiting_approval" ? "" : approval}${preflightPanel(job)}${output}${qc}${!atBrief && shotMd && cbrief?.shot_list?.length ? `<section class="panel"><details><summary>Shots to film (from the brief)</summary><div class="md">${md(shotMd)}</div></details></section>` : ""}${style}${plan}${footage}</div>
        <aside class="panel log" aria-label="Live log"><h2>${local ? "Log" : "What Claude is doing"}</h2><div class="log-body" id="logBody" aria-live="polite">${logScroll}</div></aside>
      </div>
    </section>`;
  bindJobActions(job);
  if (current?.id === job.id) { current.flow = flowOf(job); current.run ||= {}; current.run.stage ||= job.stage; showRun(); }
  const lb = $("#logBody");
  lb.scrollTop = lb.scrollHeight;
  // Narrow screens scroll the film strip: keep the current stage in view.
  const film = main.querySelector(".strip"), cur = film?.querySelector('[aria-current="step"]');
  if (film && cur && film.scrollWidth > film.clientWidth) film.scrollLeft = cur.offsetLeft - (film.clientWidth - cur.offsetWidth) / 2;
}

// Gate 1, T26: "Make a draft voice-over" (Kokoro on this computer, after the brief is approved; no Claude usage).
// When the voice or its model is not set up, say what to run in a terminal; the server never downloads it.
const DRAFT_VO_PREF = "sf-draft-vo";
async function fillDraftVoice(box, job) {
  let st;
  try { st = await api("/api/draft-voice"); } catch (e) { st = { available: false, message: e.message }; }
  if (!box.isConnected) return;
  if (!st.available) {
    box.innerHTML = `<p class="hint"><strong>Draft voice-over:</strong> ${esc(st.message).replace(esc(st.setup || "\u0000"), `<code>${esc(st.setup)}</code>`)}</p>`;
    return;
  }
  let pref = {};
  try { pref = JSON.parse(localStorage.getItem(DRAFT_VO_PREF) || "{}"); } catch {}
  const voice = st.voices.some((v) => v.id === pref.voice) ? pref.voice : st.default;
  box.innerHTML = `<label class="check"><input type="checkbox" id="draftVoOn"${pref.on ? " checked" : ""} /> <span>Make a draft voice-over <small>(on this computer after you approve, no Claude usage)</small></span></label>
    <div class="vo-row"><label for="draftVoVoice">Voice</label><select id="draftVoVoice">${st.voices.map((v) => `<option value="${esc(v.id)}"${v.id === voice ? " selected" : ""}>${esc(v.label)}</option>`).join("")}</select></div>
    <p class="hint">For timing the script only: the planner cuts to it, and it is marked DRAFT. Replace it with your own recording before publishing${job.options?.ad ? " - an ad cannot be exported with the draft voice" : ""}.</p>`;
  const save = () => { try { localStorage.setItem(DRAFT_VO_PREF, JSON.stringify({ on: $("#draftVoOn").checked, voice: $("#draftVoVoice").value })); } catch {} };
  box.querySelectorAll("input, select").forEach((el) => el.addEventListener("change", save));
}

function bindJobActions(job) {
  const post = (path, body) => api(`/api/jobs/${job.id}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const guard = (btn, fn) => btn && btn.addEventListener("click", async () => {
    btn.disabled = true;
    try { await fn(); } catch (e) { alert(e.message); btn.disabled = false; }
  });
  guard($("#approveBtn"), () => post("approve"));
  // notes (T13): accept / dismiss critic notes, add your own, re-plan with the accepted ones
  document.querySelectorAll("[data-note-set]").forEach((b) => guard(b, async () => {
    await post(`notes/${b.closest("[data-note]").dataset.note}`, { status: b.dataset.noteSet });
    renderJob(await api(`/api/jobs/${job.id}`));
  }));
  $("#noteForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      await post("notes", { t_in: f.t_in.value === "" ? null : Number(f.t_in.value), text: f.text.value });
      renderJob(await api(`/api/jobs/${job.id}`));
    } catch (err) { alert(err.message); }
  });
  // gate 1 (T11)
  guard($("#briefApproveBtn"), () => {
    const hooks = {};
    document.querySelectorAll(".bg-line").forEach((i) => { hooks[i.dataset.hook] = i.value; });
    const vo = $("#draftVoOn")?.checked ? { voice: $("#draftVoVoice")?.value } : undefined;
    return post("approve", { brief: { chosen_hook: document.querySelector('input[name="bgHook"]:checked')?.value, hooks,
      cta_line: $("#bgCta")?.value, recommended_seconds: Number($("#bgLen")?.value) || undefined }, draft_vo: vo });
  });
  guard($("#briefSkipBtn"), () => post("approve", { skip_brief: true }));
  $("#briefEditBtn")?.addEventListener("click", () => {
    document.querySelectorAll(".bg-line, #bgCta, #bgLen").forEach((i) => i.removeAttribute("readonly"));
    document.querySelector(".bg-line")?.focus();
  });
  $("#skipBriefNext")?.addEventListener("change", (e) => setSkipBriefPref(e.target.checked));
  if ($("#draftVo")) fillDraftVoice($("#draftVo"), job);
  guard($("#replanNotesBtn"), () => post("revise", { feedback: "Apply the accepted time-coded notes (qc/notes.json)." }));
  // preflight gate: "Add more footage" uploads into the job's input/ (studio library endpoint); "Continue" then
  // indexes and checks the footage again before any Claude stage
  const addBtn = $("#addFootageBtn"), addIn = $("#addFootageInput");
  if (addBtn && addIn) {
    addBtn.addEventListener("click", () => addIn.click());
    addIn.addEventListener("change", async () => {
      const files = [...addIn.files];
      if (!files.length) return;
      const msg = $("#addFootageMsg");
      addBtn.disabled = true;
      msg.textContent = `Uploading ${files.length} file${files.length > 1 ? "s" : ""}…`;
      try {
        const fd = new FormData();
        files.forEach((f) => fd.append("files", f));
        const r = await api(`/api/jobs/${job.id}/library`, { method: "POST", body: fd });
        msg.textContent = `Added ${r.added?.length || files.length} file${files.length > 1 ? "s" : ""}. Press Continue to check your footage again.`;
        const ab = $("#approveBtn");
        if (ab) ab.textContent = "Check again and continue";
        const bb = $("#briefApproveBtn");
        if (bb) bb.textContent = "Check the new footage and rewrite the brief";
      } catch (e) { msg.textContent = `Upload failed: ${e.message}`; }
      addBtn.disabled = false;
      addIn.value = "";
    });
  }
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
    case "stage": d.textContent = stageName(ev.stage, current?.flow); break; // the marker is drawn in CSS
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

// The progress panel of a running template / starter job: the newest step and its percentage.
const RUN_TEXT = { prepare: "Getting your text and media ready", starter_plan: "Putting your clips on a timeline", render_template: "Rendering on this computer" };
function showRun() {
  const bar = $("#runBar"), txt = $("#runText");
  if (!bar || !txt) return;
  const r = current?.run || {};
  const known = typeof r.pct === "number" && Number.isFinite(r.pct);
  bar.classList.toggle("indet", !known);
  if (known) {
    const pct = Math.max(0, Math.min(100, Math.round(r.pct)));
    bar.setAttribute("aria-valuenow", String(pct));
    bar.setAttribute("aria-valuetext", `${pct}%`);
    bar.firstElementChild.style.width = `${pct}%`;
  } else { bar.removeAttribute("aria-valuenow"); bar.removeAttribute("aria-valuetext"); bar.firstElementChild.style.width = ""; }
  const step = r.stage ? stageName(r.stage, current?.flow) : "";
  const detail = r.text || RUN_TEXT[r.stage] || "Starting…";
  txt.innerHTML = `${step ? `<b>${esc(step)}</b> · ` : ""}${esc(detail)}${known ? ` <span class="pct">${Math.round(r.pct)}%</span>` : ""}`;
}

function closeStream() { if (current?.es) current.es.close(); }

async function showJob(id) {
  closeStream();
  current = { id };
  renderSide();
  $("#main").innerHTML = `<section class="page"><p>Loading…</p></section>`;
  let job;
  try { job = await api(`/api/jobs/${id}`); } catch (e) {
    if (current?.id === id) $("#main").innerHTML = `<section class="page"><p class="form-error">${esc(e.message)}</p></section>`;
    return;
  }
  if (current?.id !== id) return; // navigated elsewhere while loading
  if (pendingStudio().has(id) && ["awaiting_approval", "done"].includes(job.status)) {
    setPendingStudio(id, false);
    location.hash = `#/studio/${id}`;
    return;
  }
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
      // Created with "Open studio now": open the studio as soon as the job is ready for editing.
      if (pendingStudio().has(id) && ["awaiting_approval", "done"].includes(j.status)) {
        setPendingStudio(id, false);
        clearTimeout(pending);
        if (current?.id === id) location.hash = `#/studio/${id}`;
        return;
      }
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
    if (current?.id === id) {
      if (ev.type === "stage") { current.run = { stage: ev.stage }; showRun(); }
      else if (ev.type === "progress") { current.run = { ...(current.run || {}), pct: ev.pct, text: ev.text || "" }; showRun(); }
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

// ---------- home: welcome, how it works, setup status, template gallery and the other starts ----------
const HOME_HIDDEN = "sf-home-hidden"; // "Don't show again": New edit opens first even with no edits
const homeHidden = () => { try { return localStorage.getItem(HOME_HIDDEN) === "1"; } catch { return false; } };
const setHomeHidden = (on) => { try { on ? localStorage.setItem(HOME_HIDDEN, "1") : localStorage.removeItem(HOME_HIDDEN); } catch {} };
const homeIsDefault = () => !jobs.length && !homeHidden();

let setupCheck = null; // { at, p }: the home strip reuses a check from the last minute; "Check setup" always runs a new one
function checkSetup(fresh = false) {
  if (fresh || !setupCheck || Date.now() - setupCheck.at > 60000) {
    const p = api("/api/doctor");
    const entry = { at: Date.now(), p };
    setupCheck = entry;
    p.catch(() => { if (setupCheck === entry) setupCheck = null; });
  }
  return setupCheck.p;
}
function renderSetupStrip(r, err) {
  const el = $("#setupStrip");
  if (!el) return;
  const missing = r ? r.checks.filter((c) => c.required && !c.ok) : [];
  const ok = r?.ok && !err;
  const html = err ? `${ICON.bad}<div class="setup-text"><p><b>Couldn't check the setup.</b> ${esc(err.message)}</p></div><button type="button" class="btn" data-doctor>Check setup</button>`
    : ok ? `${ICON.ok}<div class="setup-text"><p><b>Everything required is installed</b></p></div>`
    : `${ICON.bad}<div class="setup-text"><p><b>${missing.length === 1 ? "1 required piece is" : missing.length ? `${missing.length} required pieces are` : "Some required pieces are"} missing.</b> Install ${missing.length === 1 ? "it" : "them"}, then check again.</p>
      ${missing.length ? `<ul class="miss">${missing.map((c) => `<li><span class="nm">${esc(c.name)}</span>${c.hint ? `<span class="hn">${esc(c.hint)}</span>` : ""}</li>`).join("")}</ul>` : ""}</div>
      <button type="button" class="btn" data-doctor>Check setup</button>`;
  if (el.dataset.html === html) return; // unchanged: keep the button that focus returns to
  el.dataset.html = html;
  el.className = `setup-strip ${ok ? "ok" : "bad"}`;
  el.innerHTML = html;
}

async function showHome() {
  const seq = navSeq;
  leavePage();
  const main = $("#main");
  main.innerHTML = "";
  main.append($("#tpl-home").content.cloneNode(true));
  const page = main.querySelector(".page.home");
  const alive = () => seq === navSeq && page.isConnected;

  // "Don't show again" only matters while Home is what opens first (no edits yet)
  const opt = $("#welcomeOpt");
  const renderOpt = () => {
    opt.innerHTML = jobs.length ? "" : homeHidden()
      ? `<p>New edit opens first now. Home stays in the sidebar.</p><button type="button" class="link-btn" data-home="show">Open Home first again</button>`
      : `<button type="button" class="link-btn" data-home="hide">Don't show again</button>`;
  };
  opt.addEventListener("click", (e) => {
    const b = e.target.closest("[data-home]");
    if (!b) return;
    setHomeHidden(b.dataset.home === "hide");
    renderOpt();
    opt.querySelector("button")?.focus();
  });
  renderOpt();

  page.addEventListener("click", (e) => { if (e.target.closest("[data-doctor]")) openDoctor(); });
  checkSetup().then((r) => alive() && renderSetupStrip(r), (e) => alive() && renderSetupStrip(null, e));
  renderBrandStrip(alive);

  // "Use template" opens the template dialog straight on that template's fields
  const grid = $("#startGrid");
  grid.addEventListener("click", (e) => {
    const b = e.target.closest("[data-use]");
    if (!b) return;
    openTemplatePicker({ preselect: b.dataset.use }).then((job) => { if (!job && b.isConnected) b.focus(); });
  });
  try {
    const list = await loadTemplates();
    if (!alive()) return;
    grid.insertAdjacentHTML("afterbegin", list.map(tplCardHTML).join(""));
    bindPreviews(grid);
    if (!list.length) page.querySelector(".sec-head .hint").textContent = "No templates are installed yet. Templates live in the templates folder of StyleForge.";
  } catch (e) {
    if (alive()) page.querySelector(".sec-head .hint").outerHTML = `<p class="form-error" role="alert">Couldn't load the templates: ${esc(e.message)}</p>`;
  }
}

// ---------- brand kit page (#/brand): every field of brand/brand.json over GET / PUT /api/brand ----------
// The page edits the file as written (`raw`); tools/brand.py checks it on save (errors come back per field) and
// orchestrator/brand.mjs clears `placeholder` when the user saves. Logo and font files upload into brand/ first.
const BRAND_COLORS = ["primary", "accent", "text", "background", "caption_highlight"];
const BRAND_COLOR_TEXT = { primary: "Primary", accent: "Accent", text: "Text", background: "Background", caption_highlight: "Caption highlight" };
const brandSections = (raw) => {
  const roles = [...new Set(["heading", "body", "caption", ...Object.keys(raw.fonts || {})])];
  const colors = [...new Set([...BRAND_COLORS, ...Object.keys(raw.colors || {})])];
  return [
    { id: "identity", title: "Name and lines", hint: "Used by the end card, lower thirds and the brand note Claude reads.", fields: [
      ["name", "Name", "text", { max: 30, required: true }], ["tagline", "Tagline", "text", { max: 48 }],
      ["end_line", "End line", "text", { max: 32, hint: "Closing line of the magic-school template; the call to action when there are no lines below." }],
      ["handle", "Handle", "text", { max: 30, ph: "@yourname" }], ["website", "Website", "text", { ph: "example.com" }]] },
    { id: "logo", title: "Logo", hint: "A transparent PNG, WebP or SVG. PNG and WebP are also drawn as a small logo in the corner of renders (inside the safe zone); SVG shows on the end card only.", fields: [
      ["logo.file", "Logo file", "file", { kind: "logo" }],
      ["logo.placement", "Corner", "select", { options: ["top-left", "top-right", "bottom-left", "bottom-right", "center"] }],
      ["logo.max_width", "Width (share of the frame)", "num", { min: 0.04, max: 0.5, step: 0.01 }],
      ["logo.min_px", "Never smaller than (px)", "num", { min: 16, max: 1080, step: 1 }],
      ["logo.opacity", "Opacity", "num", { min: 0.1, max: 1, step: 0.05 }]] },
    { id: "colors", title: "Colours", hint: "A colour is #RRGGBB or the name of another colour here (e.g. accent), so changing one changes everything that uses it.", fields:
      colors.map((k) => [`colors.${k}`, BRAND_COLOR_TEXT[k] || k, "color"]) },
    ...roles.map((r) => ({ id: `font-${r}`, title: `Font: ${r}`, hint: r === "heading" ? "Titles, the end card name, lower-third names." : r === "body" ? "Taglines, buttons, handles, lower-third roles." : r === "caption" ? "Burned-in captions." : "", fields: [
      [`fonts.${r}.family`, "Family", "text", { ph: "Montserrat" }], [`fonts.${r}.file`, "Font file (.ttf / .otf)", "font", { role: r }],
      [`fonts.${r}.weight`, "Weight", "num", { min: 100, max: 900, step: 100 }], [`fonts.${r}.licence`, "Licence file", "text", { ph: "brand/fonts/<family>/OFL.txt" }]] })),
    { id: "tone", title: "Tone", hint: "Short sentences, one per line. Claude follows them when it writes hooks, text and calls to action.", fields: [
      ["tone.do", "Do", "lines"], ["tone.dont", "Don't", "lines"]] },
    { id: "cta", title: "Calls to action", fields: [
      ["cta.lines", "Lines (one per line, up to 32 characters each)", "lines"], ["cta.default", "Default line", "text", { max: 32 }]] },
    { id: "timing", title: "Timing and sound", fields: [
      ["intro_max_seconds", "Branding before the hook, at most (s)", "num", { min: 0, max: 15, step: 0.5 }],
      ["loudness_lufs", "Loudness target (LUFS)", "num", { min: -24, max: -9, step: 0.5, hint: "-14 suits Reels, Shorts and TikTok." }]] },
    { id: "captions", title: "Caption style", fields: [
      ["caption_style.font", "Font", "role", { roles }], ["caption_style.size_px", "Size (px on a 1080x1920 frame)", "num", { min: 24, max: 160, step: 1 }],
      ["caption_style.color", "Colour", "color"], ["caption_style.highlight", "Highlighted word", "color"],
      ["caption_style.outline_color", "Outline colour", "color"], ["caption_style.outline_px", "Outline (px)", "num", { min: 0, max: 20, step: 1 }],
      ["caption_style.max_lines", "Lines at most", "num", { min: 1, max: 3, step: 1 }], ["caption_style.uppercase", "Upper case", "bool"]] },
    { id: "text", title: "Titles", fields: [
      ["text_style.font", "Font", "role", { roles }], ["text_style.color", "Colour", "color"],
      ["text_style.stroke_px", "Stroke (px)", "num", { min: 0, max: 30, step: 1 }], ["text_style.stroke_color", "Stroke colour", "color"],
      ["text_style.box", "Bar behind the text", "color", { empty: true, hint: "Empty: no bar." }]] },
    { id: "lower", title: "Lower third", fields: [
      ["lower_third.template", "Template", "text"], ["lower_third.seconds", "Length (s)", "num", { min: 2, max: 6, step: 0.5 }],
      ["lower_third.align", "Position", "select", { options: ["left", "right", "center"] }],
      ["lower_third.bar", "Panel", "color"], ["lower_third.accent", "Stripe", "color"], ["lower_third.name_color", "Name", "color"], ["lower_third.role_color", "Role", "color"]] },
    { id: "end", title: "End card", fields: [
      ["end_card.template", "Template", "text"], ["end_card.seconds", "Length (s)", "num", { min: 2, max: 6, step: 0.5 }],
      ["end_card.background", "Background", "color"],
      ["end_card.cta", "Button text", "text", { hint: '"default" (the default line above), a line number from the list (0 = first), or your own text.' }],
      ["end_card.show_logo", "Show the logo", "bool"], ["end_card.show_tagline", "Show the tagline", "bool"]] },
    { id: "platforms", title: "Per-platform changes", fields: [
      ["platforms", "Overrides (JSON)", "json", { hint: 'Fields that differ on one platform, e.g. {"tiktok": {"cta": {"default": "Follow for part 2"}}}. Ads use the base name.' }]] },
  ];
};
const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, p, v) {
  const ks = p.split(".");
  let cur = o;
  ks.slice(0, -1).forEach((k) => { if (!cur[k] || typeof cur[k] !== "object" || Array.isArray(cur[k])) cur[k] = {}; cur = cur[k]; });
  if (v === undefined) delete cur[ks.at(-1)];
  else cur[ks.at(-1)] = v;
}
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const fullHex = (h) => (h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h).toLowerCase();
const brandFileUrl = (rel) => `/api/brand/file?path=${encodeURIComponent(rel)}`;
const brandFonts = new Map();
function brandFont(rel) {
  if (!rel || !/\.(ttf|otf)$/i.test(rel)) return Promise.resolve(null);
  if (!brandFonts.has(rel)) {
    const family = `sf-brand-font-${brandFonts.size}`;
    brandFonts.set(rel, new FontFace(family, `url("${brandFileUrl(rel)}")`).load().then((f) => { document.fonts.add(f); return family; }).catch(() => null));
  }
  return brandFonts.get(rel);
}
// Black or white text on a background, whichever reads better (WCAG relative luminance).
function onColour(hex) {
  const h = fullHex(hex).slice(1);
  const lin = (i) => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
  return L > 0.4 ? "#111111" : "#ffffff";
}

async function showBrand() {
  const seq = navSeq;
  leavePage();
  const main = $("#main");
  main.innerHTML = `<section class="page brand-page"><p>Loading your brand kit…</p></section>`;
  let got;
  try {
    const r = await fetch("/api/brand");
    got = await r.json();
  } catch (e) { got = { ok: false, error: e.message }; }
  if (seq !== navSeq) return;
  let raw = got.raw && typeof got.raw === "object" ? got.raw : { version: 1, name: "" };
  const noFile = !got.raw;
  const sections = brandSections(raw);
  const fid = (p) => `bk_${p.replace(/\W/g, "_")}`;
  const colourOf = (v, form) => {
    // resolve a colour value or role name through the colours on the form (one level of names, like brand.py)
    const s = String(v || "").trim();
    if (HEX.test(s)) return fullHex(s);
    const ref = form?.querySelector(`#${fid(`colors.${s}`)}`)?.value?.trim() ?? raw.colors?.[s];
    return ref && HEX.test(ref) ? fullHex(ref) : HEX.test(String(raw.colors?.[ref] || "")) ? fullHex(raw.colors[ref]) : null;
  };
  const fieldHTML = ([p, label, type, o = {}]) => {
    const id = fid(p), v = getPath(raw, p);
    const help = `${o.hint ? `<small id="${id}_h">${esc(o.hint)}</small>` : ""}<p class="field-error" id="${id}_err" role="alert"></p>`;
    const desc = `aria-describedby="${o.hint ? `${id}_h ` : ""}${id}_err"`;
    if (type === "bool") return `<div class="field bk-bool"><label class="check"><input type="checkbox" id="${id}" data-path="${p}" data-type="bool"${v ? " checked" : ""} ${desc} /> <span>${esc(label)}</span></label>${help}</div>`;
    if (type === "select" || type === "role") {
      const opts = type === "role" ? o.roles : o.options;
      return `<div class="field"><label for="${id}">${esc(label)}</label><select id="${id}" data-path="${p}" data-type="text" ${desc}><option value=""${v == null || v === "" ? " selected" : ""}>(default)</option>${opts.map((x) => `<option${x === v ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>${help}</div>`;
    }
    if (type === "num") return `<div class="field"><label for="${id}">${esc(label)}</label><input type="number" id="${id}" data-path="${p}" data-type="num" value="${esc(v ?? "")}" min="${o.min}" max="${o.max}" step="${o.step}" placeholder="default" ${desc} />${help}</div>`;
    if (type === "lines") return `<div class="field wide"><label for="${id}">${esc(label)}</label><textarea id="${id}" data-path="${p}" data-type="lines" rows="3" ${desc}>${esc((Array.isArray(v) ? v : []).join("\n"))}</textarea>${help}</div>`;
    if (type === "json") return `<div class="field wide"><label for="${id}">${esc(label)}</label><textarea id="${id}" data-path="${p}" data-type="json" rows="3" spellcheck="false" class="mono" ${desc}>${esc(JSON.stringify(v ?? {}, null, 2))}</textarea>${help}</div>`;
    if (type === "color") {
      const hex = colourOf(v) || "#000000";
      return `<div class="field"><label for="${id}">${esc(label)}</label><div class="color-row"><input type="color" id="${id}_sw" value="${hex}" aria-label="${esc(label)}: pick a colour" tabindex="-1" /><input type="text" id="${id}" data-path="${p}" data-type="text" data-colour="1" value="${esc(v ?? "")}" placeholder="${o.empty ? "none" : "#RRGGBB or a colour name"}" autocomplete="off" spellcheck="false" ${desc} /></div>${help}</div>`;
    }
    if (type === "file" || type === "font") {
      const accept = type === "file" ? ".png,.svg,.webp" : ".ttf,.otf,.txt,.md";
      return `<div class="field wide"><label for="${id}">${esc(label)}</label><div class="file-row"><input type="text" id="${id}" data-path="${p}" data-type="text" value="${esc(v ?? "")}" placeholder="${type === "file" ? "none" : "brand/fonts/<family>/<file>.ttf"}" autocomplete="off" spellcheck="false" ${desc} />
        <input type="file" id="${id}_up" accept="${accept}" ${type === "font" ? "multiple" : ""} hidden /><button type="button" class="btn" data-upload="${type === "file" ? "logo" : "font"}" data-for="${id}" data-role="${o.role || ""}">${type === "file" ? "Upload logo" : "Upload font + licence"}</button>${type === "file" ? `<button type="button" class="btn ghost" data-clear="${id}">Remove</button>` : ""}</div>
        ${type === "font" ? `<small>Choose the .ttf or .otf together with its licence file (OFL.txt or LICENSE): fonts need a licence that allows embedding in videos.</small>` : ""}${help}</div>`;
    }
    return `<div class="field"><div class="lab-row"><label for="${id}">${esc(label)}${o.required ? ' <span class="opt-tag">(required)</span>' : ""}</label>${o.max ? `<span class="count" id="${id}_c">${chars(v ?? "")} / ${o.max}</span>` : ""}</div><input type="text" id="${id}" data-path="${p}" data-type="text" value="${esc(v ?? "")}"${o.max ? ` maxlength="${o.max}"` : ""}${o.ph ? ` placeholder="${esc(o.ph)}"` : ""}${o.required ? " required" : ""} autocomplete="off" ${desc} />${help}</div>`;
  };
  main.innerHTML = `
    <section class="page brand-page" aria-labelledby="bkH">
      <h1 id="bkH">Brand kit</h1>
      <p class="lead">Your name, colours, fonts, logo and calls to action, set once for every edit: captions, titles, the end card and lower-third templates use them, and Claude gets a short brand note. Every field except the name is optional (empty = the default). Saved in <code>brand/brand.json</code> on this computer.</p>
      <div id="bkBanner"></div>
      <div class="form-error bk-errors" id="bkErrors" role="alert" tabindex="-1"></div>
      <div class="bk-grid">
        <form class="bk-form" id="bkForm" novalidate>
          ${sections.map((s) => `<section class="panel bk-sec" aria-labelledby="bks_${s.id}"><h2 id="bks_${s.id}">${esc(s.title)}</h2>${s.hint ? `<p class="hint">${esc(s.hint)}</p>` : ""}<div class="bk-fields">${s.fields.map(fieldHTML).join("")}</div></section>`).join("")}
          <div class="bk-actions">
            <button type="submit" class="btn primary" id="bkSave">Save brand kit</button>
            <button type="button" class="btn" id="bkUndo">Undo changes</button>
            <p class="hint" id="bkMsg" aria-live="polite"></p>
          </div>
        </form>
        <aside class="bk-prev" aria-label="Preview"><div class="panel"><h2>Preview</h2><div id="bkPreview"></div>
          <p class="hint">A sketch of the kit; the end card and lower-third templates lay it out inside each platform's safe zone.</p></div></aside>
      </div>
    </section>`;
  const form = $("#bkForm");
  const banner = () => {
    const ph = raw.placeholder === true;
    $("#bkBanner").innerHTML = noFile ? `<div class="panel bk-banner"><h2>No brand kit yet</h2><p>There is no <code>brand/brand.json</code>: tools use their own defaults. Fill in at least your name and Save to create it.</p></div>`
      : ph ? `<div class="panel bk-banner"><h2>Placeholder kit</h2><p>These are StyleForge's sample name, colours and fonts. While the kit is the placeholder, edits use only its fonts and colours as neutral defaults: no brand name, logo, end card or call to action. Put in your own brand and press <b>Save brand kit</b> - saving makes it yours.</p></div>` : "";
  };
  banner();
  const showErrors = (errors = [], warnings = []) => {
    form.querySelectorAll(".field-error").forEach((e) => (e.textContent = ""));
    form.querySelectorAll('[aria-invalid="true"]').forEach((e) => e.removeAttribute("aria-invalid"));
    const paths = [...form.querySelectorAll("[data-path]")].map((el) => el.dataset.path).sort((a, b) => b.length - a.length);
    let first = null;
    const loose = [];
    for (const msg of errors) {
      const tok = (String(msg).match(/^([\w.]+)/) || [])[1] || "";
      const p = paths.find((x) => tok === x || tok.startsWith(`${x}.`) || tok.startsWith(`${x}[`));
      const el = p && form.querySelector(`[data-path="${p}"]`);
      if (!el) { loose.push(msg); continue; }
      const box = $(`#${el.id}_err`);
      box.textContent = box.textContent ? `${box.textContent} ${msg}` : msg;
      el.setAttribute("aria-invalid", "true");
      first ||= el;
    }
    const top = $("#bkErrors");
    top.innerHTML = errors.length ? `<p><b>Not saved: ${plural(errors.length, "problem")} to fix.</b> Each is shown next to its field.</p><ul>${errors.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>`
      : warnings.length ? `<ul class="warn">${warnings.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : "";
    top.className = `bk-errors ${errors.length ? "form-error" : warnings.length ? "warnings" : ""}`;
    return first || (loose.length ? top : null);
  };
  if (!got.ok && got.errors?.length) showErrors(got.errors, got.warnings);
  else if (!got.ok && got.error && !noFile) showErrors([got.error]);

  // the kit as it stands on the form
  function collect() {
    const b = JSON.parse(JSON.stringify(raw));
    if ("placeholder" in b) b.placeholder = false; // a kit saved from this page is the user's own (orchestrator/brand.mjs writes placeholder: false)
    const bad = [];
    form.querySelectorAll("[data-path]").forEach((el) => {
      const p = el.dataset.path, t = el.dataset.type;
      if (t === "bool") setPath(b, p, el.checked);
      else if (t === "num") setPath(b, p, el.value === "" ? undefined : Number(el.value));
      else if (t === "lines") setPath(b, p, el.value.split("\n").map((l) => l.trim()).filter(Boolean));
      else if (t === "json") {
        try { const v = JSON.parse(el.value.trim() || "{}"); if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(); setPath(b, p, v); }
        catch { bad.push(`${p} must be a JSON object like {"tiktok": {...}}`); }
      } else {
        const v = el.value.trim();
        if (p === "end_card.cta" && /^\d+$/.test(v)) setPath(b, p, Number(v));
        else if (el.tagName === "SELECT" && v === "") setPath(b, p, undefined);
        else setPath(b, p, v);
      }
    });
    return { brand: b, bad };
  }

  // preview (debounced)
  let pv = 0;
  async function preview() {
    const my = ++pv;
    const { brand: b } = collect();
    const col = (v, d) => colourOf(v, form) || d;
    const C = { bg: col(getPath(b, "end_card.background") || "background", "#0a1234"), primary: col("primary", "#13235a"), accent: col("accent", "#e8b85a"), text: col("text", "#f6e7c6") };
    const capC = col(b.caption_style?.color || "#ffffff", "#ffffff"), capH = col(b.caption_style?.highlight || "caption_highlight", C.accent), capO = col(b.caption_style?.outline_color || "#000000", "#000000");
    const role = (r) => b.fonts?.[r]?.file;
    const [fh, fb, fc] = await Promise.all([brandFont(role("heading")), brandFont(role("body")), brandFont(role(b.caption_style?.font || "caption"))]);
    if (my !== pv || !form.isConnected) return;
    const ctaLines = b.cta?.lines || [];
    const ec = b.end_card?.cta;
    const cta = typeof ec === "number" ? ctaLines[ec] || "" : ec && ec !== "default" ? ec : b.cta?.default || ctaLines[0] || b.end_line || "";
    const logo = b.logo?.file && b.end_card?.show_logo !== false ? `<img src="${brandFileUrl(b.logo.file)}" alt="" />` : `<span style="color:${C.accent};font-family:${fh ? `'${fh}',` : ""}serif">${esc((b.name || "?").trim().charAt(0).toUpperCase())}</span>`;
    const ff = (f, fallback) => `${f ? `'${f}', ` : ""}${fallback}`;
    $("#bkPreview").innerHTML = `
      <div class="bk-card" style="background:radial-gradient(circle at 50% 35%, ${C.primary} 0%, ${C.bg} 70%)">
        <div class="bk-ring" style="border-color:${C.accent}">${logo}</div>
        <div class="bk-name" style="color:${C.text};font-family:${ff(fh, "serif")};font-weight:${b.fonts?.heading?.weight || 600}">${esc(b.name || "Your name")}</div>
        <div class="bk-rule" style="background:${C.accent}"></div>
        ${b.tagline && b.end_card?.show_tagline !== false ? `<div class="bk-tag" style="color:${C.text};font-family:${ff(fb, "sans-serif")}">${esc(b.tagline)}</div>` : ""}
        ${cta ? `<div class="bk-cta" style="background:${C.accent};color:${onColour(C.accent)};font-family:${ff(fb, "sans-serif")}">${esc(cta)}</div>` : ""}
        ${b.handle ? `<div class="bk-handle" style="color:${C.accent};font-family:${ff(fb, "sans-serif")}">${esc(b.handle)}</div>` : ""}
      </div>
      <div class="bk-capbox"><span class="bk-cap" style="font-family:${ff(fc, "sans-serif")};color:${capC};-webkit-text-stroke:${Math.min(3, (b.caption_style?.outline_px ?? 5) / 2.5)}px ${capO};paint-order:stroke fill;${b.caption_style?.uppercase ? "text-transform:uppercase;" : ""}">Every rep <span style="color:${capH}">counts</span></span></div>
      <ul class="bk-swatches">${Object.keys(b.colors || {}).map((k) => { const h = col(k, null); return `<li><i style="background:${h || "transparent"}"></i><span>${esc(k)}</span><code>${esc(h ? h.toUpperCase() : String(b.colors[k]))}</code></li>`; }).join("")}</ul>`;
  }
  let pvTimer = null;
  const later = () => { clearTimeout(pvTimer); pvTimer = setTimeout(preview, 150); };
  form.addEventListener("input", (e) => {
    const el = e.target;
    if (el.type === "color" && el.id.endsWith("_sw")) {
      const txt = $(`#${el.id.slice(0, -3)}`);
      txt.value = el.value.toUpperCase();
    }
    if (el.dataset.colour) { const sw = $(`#${el.id}_sw`), h = colourOf(el.value, form); if (sw && h) sw.value = h; }
    if (el.maxLength > 0) { const c = $(`#${el.id}_c`); if (c) { c.textContent = `${chars(el.value)} / ${el.maxLength}`; c.classList.toggle("full", chars(el.value) >= el.maxLength); } }
    $("#bkMsg").textContent = "Not saved yet.";
    later();
  });
  form.addEventListener("change", later);
  // the swatch opens from a click on it (it is not in the tab order: the text field next to it is the control)
  form.querySelectorAll('input[type="color"]').forEach((sw) => sw.removeAttribute("tabindex"));

  // uploads: logo -> brand/logo/, font (+ licence) -> brand/fonts/uploads/; the paths go into the form, Save writes them
  form.addEventListener("click", async (e) => {
    const clr = e.target.closest("[data-clear]");
    if (clr) { $(`#${clr.dataset.clear}`).value = ""; $("#bkMsg").textContent = "Not saved yet."; later(); return; }
    const b = e.target.closest("[data-upload]");
    if (!b) return;
    const input = $(`#${b.dataset.for}_up`);
    input.onchange = async () => {
      const files = [...input.files];
      input.value = "";
      if (!files.length) return;
      const err = $(`#${b.dataset.for}_err`);
      err.textContent = "";
      const fd = new FormData();
      files.forEach((f) => fd.append("files", f, f.name));
      b.disabled = true;
      const label = b.textContent;
      b.textContent = "Uploading…";
      try {
        const r = await api(`/api/brand/${b.dataset.upload}`, { method: "POST", body: fd });
        if (b.dataset.upload === "logo") $(`#${b.dataset.for}`).value = r.files[0] || "";
        else {
          const font = r.files.find((f) => /\.(ttf|otf)$/i.test(f)), lic = r.files.find((f) => /\.(txt|md)$/i.test(f));
          if (font) $(`#${b.dataset.for}`).value = font;
          const role = b.dataset.role;
          if (lic) $(`#${fid(`fonts.${role}.licence`)}`).value = lic;
          const fam = $(`#${fid(`fonts.${role}.family`)}`);
          if (font && fam && !fam.value.trim()) fam.value = font.split("/").pop().replace(/\.(ttf|otf)$/i, "").replace(/[-_](Regular|Bold|VariableFont.*)$/i, "");
          if (!lic) err.textContent = "Uploaded. Add the font's licence file too (choose both files together), or type its path in Licence file.";
        }
        $("#bkMsg").textContent = "Uploaded - press Save brand kit to use it.";
        later();
      } catch (ex) { err.textContent = `Upload failed: ${ex.message}`; }
      b.disabled = false;
      b.textContent = label;
    };
    input.click();
  });

  $("#bkUndo").addEventListener("click", () => showBrand());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const { brand: b, bad } = collect();
    if (!String(b.name || "").trim()) bad.push("name is required");
    if (bad.length) { showErrors(bad)?.focus(); return; }
    const btn = $("#bkSave");
    btn.disabled = true;
    btn.classList.add("busy");
    btn.textContent = "Checking and saving…";
    try {
      const r = await fetch("/api/brand", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brand: b }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { (showErrors(body.errors?.length ? body.errors : [body.error || `${r.status} ${r.statusText}`]) || $("#bkErrors")).focus(); $("#bkMsg").textContent = ""; }
      else {
        raw = { ...b, placeholder: false }; // brand.mjs saved it as the user's own kit
        showErrors([], body.warnings || []);
        banner();
        $("#bkMsg").textContent = "Saved. New edits use this kit.";
        brandStatus = null;
      }
    } catch (ex) { showErrors([ex.message]); }
    btn.disabled = false;
    btn.classList.remove("busy");
    btn.textContent = "Save brand kit";
  });
  preview();
}

// The home page's brand line: placeholder kit -> an invitation to fill it in; a real kit -> its name and an edit link.
let brandStatus = null;
async function renderBrandStrip(alive) {
  const el = $("#brandStrip");
  if (!el) return;
  try { brandStatus ||= await fetch("/api/brand").then((r) => r.json()); } catch { return; }
  if (!alive()) return;
  const raw = brandStatus.raw;
  const ph = !raw || raw.placeholder === true;
  el.innerHTML = `${svgIcon('<circle cx="12" cy="12" r="9"/><circle cx="8.5" cy="10" r="1.3"/><circle cx="12" cy="7.5" r="1.3"/><circle cx="15.5" cy="10" r="1.3"/>', "ico")}<div class="setup-text"><p>${ph
    ? "<b>Your brand kit is still the placeholder.</b> Set your name, colours, fonts and logo once and every edit, caption and end card uses them."
    : `<b>Brand kit: ${esc(raw.name || "")}</b> - used by captions, titles, the end card and Claude's plans.`}</p></div><a class="btn" href="#/brand">${ph ? "Set up your brand" : "Edit brand kit"}</a>`;
  el.hidden = false;
}

// ---------- doctor, lightbox, routing ----------
async function openDoctor() {
  const dlg = $("#doctorDlg");
  $("#doctorBody").textContent = "Checking…";
  if (!dlg.open) dlg.showModal();
  try {
    const r = await checkSetup(true);
    $("#doctorBody").innerHTML = `<p>${r.ok ? "Everything required is installed." : "Some required pieces are missing."} Python: <code>${esc(r.python)}</code></p>` +
      `<div class="doc-list">` + r.checks.map((c) => `<div class="doc-row">${c.ok ? ICON.ok : c.required ? ICON.bad : ICON.opt}<span>${esc(c.name)}<span class="sr-only"> - ${c.ok ? "installed" : c.required ? "missing, required" : "missing, optional"}</span></span><span>${esc(c.ok ? c.detail || "" : c.hint || c.detail || "")}</span></div>`).join("") + `</div>`;
    renderSetupStrip(r);
  } catch (e) { $("#doctorBody").textContent = e.message; }
}
$("#doctorBtn").addEventListener("click", () => openDoctor());
// The home strip's "Check setup" button is gone once the setup is fixed: land on the strip instead of nowhere.
$("#doctorDlg").addEventListener("close", () => setTimeout(() => {
  const strip = $("#setupStrip");
  if (strip && (document.activeElement === document.body || !document.activeElement)) { strip.tabIndex = -1; strip.focus(); }
}));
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
  navSeq++;
  if (leaveStudio) { leaveStudio(); leaveStudio = null; }
  const h = location.hash;
  const st = h.match(/^#\/studio\/([\w-]+)/);
  if (st) {
    view = "studio";
    closeStream();
    current = { id: st[1] };
    const seq = navSeq;
    let leave = null;
    try { leave = await showStudio(st[1], { api, esc, fileUrl }); } catch (e) { if (seq === navSeq) throw e; }
    if (seq === navSeq) { leaveStudio = leave; return; }
    // Left while the studio was still loading: stop it, and keep the page that is showing now intact.
    leave?.();
    document.body.classList.toggle("studio-on", view === "studio");
    return;
  }
  const m = h.match(/^#\/job\/([\w-]+)/);
  const n = h.match(/^#\/new(?:\?(.*))?$/);
  window.scrollTo(0, 0); // a new page starts at its top
  if (m) { view = "job"; showJob(m[1]); }
  else if (/^#\/brand\/?$/.test(h)) { view = "brand"; showBrand(); }
  else if (n) { view = "new"; showNew(Object.fromEntries(new URLSearchParams(n[1] || ""))); }
  else if (/^#\/home\/?$/.test(h) || homeIsDefault()) { view = "home"; showHome(); }
  else { view = "new"; showNew(); }
  // The link that was pressed is gone with the old page: keep keyboard focus at the start of the new one.
  if (!document.activeElement || document.activeElement === document.body) $("#main").focus({ preventScroll: true });
}
window.addEventListener("hashchange", route);
await loadJobs();
route();
setInterval(loadJobs, 15000);

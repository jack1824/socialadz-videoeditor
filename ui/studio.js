// StyleForge Studio - multi-track timeline over plan/edit_plan.json.
// Edits here change the plan; "Update preview" re-assembles a rough cut locally (no tokens);
// "Ask Claude" sends an instruction to the agents; "Render final" runs the full render.

const XFADES = ["cut", "fade", "fadeblack", "fadewhite", "dissolve", "smoothleft", "smoothright", "smoothup", "smoothdown", "slideleft", "slideright",
  "slideup", "slidedown", "wipeleft", "wiperight", "zoomin", "circleopen", "circleclose", "radial", "hblur", "pixelize", "squeezeh", "squeezev",
  "coverleft", "coverright", "revealleft", "revealright"];
const LANES = [
  ["video", "VIDEO"], ["fx", "EFFECTS"], ["text", "TEXT"], ["gfx", "GRAPHICS"], ["sfx", "SFX"], ["music", "MUSIC"], ["vo", "VOICE-OVER"], ["voice", "CLIP AUDIO"],
];
const ROW = 34;
const VOICE_CHAIN = [["off", "Off"], ["light", "Light"], ["strong", "Strong"]];
const DUCKING = [["auto", "Auto (under speech)"], ["timeline", "Speech timeline"], ["sidechain", "Sidechain"], ["off", "Off"]];
const ASPECTS = [["9:16", "9:16 vertical"], ["1:1", "1:1 square"], ["4:5", "4:5 feed"], ["16:9", "16:9 landscape"]];
const VARIANT_GROUPS = [["hook_text", "Hook text"], ["cta", "Call to action"], ["first_clip", "First clip"], ["cover", "Cover frame"]];
const CU_KINDS = { silences: ["silence", "Pause"], fillers: ["filler", "Filler"], retakes: ["retake", "Retake"] };
const WHISPER_NOTE = "Whisper often leaves out filler words, so some 'um's are not listed; the pauses around them usually are.";
const BEHIND_MAX = 5; // subject_mask.py segments ranges up to 5 s

export async function showStudio(id, { api, esc, fileUrl }) {
  document.body.classList.add("studio-on");
  const main = document.querySelector("#main");
  const S = {
    id, job: null, plan: null, mtime: 0, assembledAt: 0, lib: [], libInfo: {}, sel: null,
    pps: 90, snap: true, undo: [], redo: [], dirty: false, saving: false, playhead: 0,
    peaks: { voice: null, music: null }, beats: { beats: [], bars: [] }, view: "rough", es: null, raf: 0, timelineH: 368,
    tpl: null, tplError: "", tplDraft: null, tplSent: null, workStage: null, // template jobs only
    profile: null, guides: false, framing: false, looks: null, sfxLib: null, sfxCat: "", cleanup: null, cuHidden: new Set(),
    captions: null, capError: "", notes: [], finish: null, task: null, platforms: null,
  };
  const $ = (s) => main.querySelector(s);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const fmt = (t) => {
    t = Math.max(0, t || 0);
    const m = Math.floor(t / 60), s = Math.floor(t % 60), f = Math.floor((t % 1) * 100);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(f).padStart(2, "0")}`;
  };
  const r2 = (x) => Math.round(x * 1000) / 1000;
  const fps = () => S.plan?.output?.fps || 30;
  const isTpl = () => S.job?.type === "template";
  const isBusy = () => ["running", "queued", "created"].includes(S.job?.status) || !!S.task;
  const post = (url, body) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

  // ---------- model helpers ----------
  // speed_ramp [{t: source s into the clip, speed}]: linear between points, held after the last (render_edl ramp_steps)
  const rampPts = (c) => (Array.isArray(c.speed_ramp) && c.speed_ramp.length ? c.speed_ramp.map((p) => ({ t: Math.max(0, Number(p.t) || 0), v: Math.max(0.05, Number(p.speed) || 1) })).sort((a, b) => a.t - b.t) : null);
  const segOut = (L, v0, v1) => (L <= 0 ? 0 : Math.abs(v1 - v0) < 1e-6 ? L / v0 : (L * Math.log(v1 / v0)) / (v1 - v0));
  // output seconds from the clip's start to source offset u (seconds after `in`)
  function outAt(c, u) {
    const pts = rampPts(c);
    if (!pts) return u / (Number(c.speed) || 1);
    let o = 0, t = 0, v = pts[0].v;
    for (const p of pts) {
      if (p.t > t) {
        const end = Math.min(u, p.t);
        const vEnd = v + ((p.v - v) * (end - t)) / (p.t - t);
        o += segOut(end - t, v, vEnd);
        if (u <= p.t) return o;
        t = p.t;
      }
      v = p.v;
    }
    return o + Math.max(0, u - t) / v;
  }
  function srcAt(c, o) { // inverse of outAt (bisection; monotonic)
    const L = Number(c.out) - Number(c.in);
    let lo = 0, hi = L;
    for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (outAt(c, m) < o) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  const isStill = (c) => c.duration != null && (c.in == null || c.out == null);
  const clipDur = (c) => (isStill(c) ? Number(c.duration) : outAt(c, Number(c.out) - Number(c.in)));
  function layout() {
    const items = [];
    let t = 0;
    (S.plan?.clips || []).forEach((c, i) => {
      const d = Math.max(0.04, clipDur(c));
      let T = 0;
      const tr = c.transition_in;
      if (i > 0 && tr && tr.type && tr.type !== "cut") T = Math.max(0.04, Math.min(Number(tr.dur ?? 0.3), d / 2, t / 2));
      const start = i === 0 ? 0 : t - T;
      items.push({ i, start, dur: d, T });
      t = start + d;
    });
    return { items, total: t };
  }
  const srcInfo = (src) => S.libInfo[src] || {};
  const isImage = (src) => /\.(jpe?g|png|webp|bmp|tiff?|heic)$/i.test(src || "");

  function commit(label) {
    S.undo.push(S.snapshot);
    if (S.undo.length > 100) S.undo.shift();
    S.redo = [];
    S.snapshot = clone(S.plan);
    S.dirty = true;
    scheduleSave();
    drawAll();
    if (label) log(`edited: ${label}`, "me");
  }
  function undo() {
    if (!S.undo.length) return;
    S.redo.push(clone(S.plan));
    S.plan = S.undo.pop();
    S.snapshot = clone(S.plan);
    S.dirty = true; scheduleSave(); drawAll(); renderInspector();
  }
  function redo() {
    if (!S.redo.length) return;
    S.undo.push(clone(S.plan));
    S.plan = S.redo.pop();
    S.snapshot = clone(S.plan);
    S.dirty = true; scheduleSave(); drawAll(); renderInspector();
  }

  let saveTimer = null;
  function scheduleSave() {
    clearTimeout(saveTimer);
    setSaveLabel("Unsaved");
    saveTimer = setTimeout(save, 900);
  }
  async function save() {
    clearTimeout(saveTimer);
    if (!S.dirty) return;
    S.saving = true;
    setSaveLabel("Saving…");
    try {
      const r = await api(`/api/jobs/${id}/plan`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plan: S.plan }) });
      S.mtime = r.mtime;
      S.dirty = false;
      setSaveLabel("Saved");
    } catch (e) {
      setSaveLabel("Not saved");
      log(e.message, "er");
    }
    S.saving = false;
    updateStaleBadge();
  }
  const setSaveLabel = (t) => { const el = $("#sSave"); if (el) el.textContent = t; };

  // ---------- data loading ----------
  async function loadPlan() {
    const d = await api(`/api/jobs/${id}/plan`);
    S.plan = d.plan;
    S.mtime = d.mtime;
    S.assembledAt = d.assembled;
    S.snapshot = clone(S.plan || {});
    S.chat = d.chat || [];
    S.finish = d.finish || null;
    S.task = d.task || null;
  }
  async function loadLib() {
    S.lib = await api(`/api/jobs/${id}/library`);
    S.libInfo = Object.fromEntries(S.lib.map((x) => [x.path, x]));
  }
  async function loadPeaks() {
    S.peaks.voice = S.assembledAt ? await fetch(`/api/jobs/${id}/peaks?path=work/assembled.mp4`).then((r) => r.json()).catch(() => null) : null;
    const m = S.plan?.audio?.music;
    S.peaks.music = m ? await fetch(`/api/jobs/${id}/peaks?path=${encodeURIComponent(m)}`).then((r) => r.json()).catch(() => null) : null;
    S.beats = m ? await fetch(`/api/jobs/${id}/beats?path=${encodeURIComponent(m)}&start=${Number(S.plan.audio.music_start || 0)}`).then((r) => r.json()).catch(() => ({ beats: [] })) : { beats: [], bars: [] };
    drawLanes();
  }

  // ---------- skeleton ----------
  const W = () => S.plan?.output?.width || 1080, H = () => S.plan?.output?.height || 1920;
  main.innerHTML = `
  <div class="studio" id="studio" style="--row:${ROW}px">
    <header class="s-top">
      <div class="s-top-id">
        <button class="sbtn" id="sBack" title="Back to the edit overview">← Overview</button>
        <span class="name" id="sName"></span>
        <span class="s-pill" id="sStatus"></span>
        <span class="s-pill warn" id="sStale" hidden>Preview out of date</span>
      </div>
      <span class="spacer"></span>
      <div class="s-top-acts">
        <span class="s-save" id="sSave">Saved</span>
        <button class="sbtn" id="sUndo" title="Undo (Ctrl+Z)">Undo</button>
        <button class="sbtn" id="sRedo" title="Redo (Ctrl+Shift+Z)">Redo</button>
        <button class="sbtn go" id="sPreview" title="Re-assemble the rough cut from the timeline (local, no Claude usage)">Update preview</button>
        <button class="sbtn final" id="sFinal" title="Grade, captions, graphics, music and loudness - the deliverable">Render final</button>
        <button class="sbtn" id="sExportBtn" title="Platform versions, cover, A/B variants, the pre-publish checklist and the hand-off to another editor">Export…</button>
        <a class="sbtn" id="sDownload" hidden>Download</a>
      </div>
    </header>
    <aside class="s-lib" aria-label="Media library">
      <button class="s-fold" type="button" data-fold="lib" aria-expanded="false"><span>Library <span id="libCountF"></span></span></button>
      <div class="s-fold-body">
        <div class="s-h"><span>Library</span><span id="libCount"></span></div>
        <div id="libList"></div>
        <label class="lib-drop">Add files<input type="file" id="libUpload" multiple accept="video/*,image/*,audio/*" /></label>
        <div class="s-h"><span>Sound library</span><span class="lib-lic" title="Every sound is CC0: free for commercial use and ads, no credit needed">CC0</span></div>
        <div class="sfx-lib" id="sfxLib"><p class="insp-note">Loading sounds…</p></div>
      </div>
    </aside>
    <section class="s-stage">
      <div class="s-screen"><div class="s-frame" id="sFrame">
        <video id="sVideo" playsinline preload="auto"></video>
        <div class="s-ov" id="sOv"></div>
        <div class="s-guide" id="sGuide" hidden></div>
        <div class="s-framing" id="sFraming" hidden></div>
        <div class="s-empty" id="sEmpty" hidden></div>
      </div></div>
      <div class="s-transport">
        <button class="sbtn" id="sPlay" aria-label="Play">Play</button>
        <span class="s-time" id="sTime">00:00.00</span>
        <span class="spacer"></span>
        <button class="sbtn" id="sGuides" aria-pressed="false" title="Show the platform's safe zone (where captions, text and logos stay clear of the app's buttons)">Safe zone</button>
        <div class="s-seg" role="group" aria-label="Preview source">
          <button id="vRough" aria-pressed="true">Rough cut</button><button id="vFinal" aria-pressed="false">Final</button>
        </div>
      </div>
      <div class="s-dock">
        <div class="s-log" id="sLog" aria-live="polite"></div>
        <form class="s-ask" id="sAsk">
          <input id="sAskIn" placeholder="Ask Claude: “add a whoosh on every transition”, “make the hook faster”, “animated title at 0s”" autocomplete="off" />
          <button class="sbtn go" id="sAskBtn">Ask</button>
        </form>
      </div>
    </section>
    <aside class="s-insp" aria-label="Inspector">
      <button class="s-fold" type="button" data-fold="insp" aria-expanded="true">Inspector</button>
      <div class="s-fold-body" id="sInsp"></div>
    </aside>
    <section class="s-tl" id="sTl">
      <div class="resize" id="tlResize" title="Drag to resize"></div>
      <div class="tl-bar">
        <span class="tc" id="tlTc">00:00.00</span>
        <span id="tlDur" style="color:var(--muted)"></span>
        <span class="spacer"></span>
        <button class="sbtn" id="tAddText" title="Add a text overlay at the playhead">+ Text</button>
        <button class="sbtn" id="tLower" title="Add your brand lower third (name strap) at the playhead - rendered locally">+ Lower third</button>
        <button class="sbtn" id="tNote" title="Leave a time-coded note at the playhead (for you or the next plan revision)">+ Note</button>
        <button class="sbtn" id="tCleanup" title="Pauses, filler words and retakes found in your clips - proposals only">Clean-up</button>
        <button class="sbtn" id="tSplit" title="Split the clip under the playhead (S)">Split</button>
        <button class="sbtn" id="tDel" title="Delete selected (Del)">Delete</button>
        <label><input type="checkbox" id="tSnap" checked /> Snap to beats</label>
        <label>Zoom <input type="range" id="tZoom" min="20" max="400" value="90" /></label>
      </div>
      <div class="tl-scroll" id="tlScroll"><div class="tl-grid">
        <div class="tl-labels"><div class="ruler-l"></div>${LANES.map(([, n]) => `<div class="${n === "VIDEO" ? "" : ""}" style="${n === "VIDEO" ? `height:${ROW + 12}px` : ""}">${n}</div>`).join("")}</div>
        <div class="tl-lanes" id="tlLanes">
          <div class="tl-ruler" id="tlRuler"></div>
          ${LANES.map(([k]) => `<div class="lane ${k}" data-lane="${k}"></div>`).join("")}
          <div class="tl-notes" id="tlNotes"></div>
          <div class="playhead" id="tlPh"></div>
          <div class="tl-end" id="tlEnd"></div>
        </div>
      </div></div>
    </section>
    <dialog class="s-dlg" id="sDlg" aria-labelledby="sDlgT"></dialog>
  </div>`;

  const video = $("#sVideo");

  // ---------- log ----------
  function log(text, cls = "") {
    const box = $("#sLog");
    if (!box) return;
    const d = document.createElement("div");
    d.className = cls;
    d.textContent = text;
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
    box.append(d);
    while (box.childElementCount > 400) box.firstChild.remove();
    if (stick) box.scrollTop = box.scrollHeight;
  }
  // Progress lines from local tools (render_template.py): one line per step, updated in place.
  function logProgress(ev) {
    const text = `${typeof ev.pct === "number" && Number.isFinite(ev.pct) ? `${Math.round(ev.pct)}% ` : ""}${ev.text || ev.step || ""}`;
    const last = $("#sLog")?.lastElementChild;
    if (ev.step && last?.dataset.step === String(ev.step)) { last.textContent = text; return; }
    log(text);
    const added = $("#sLog")?.lastElementChild;
    if (added && ev.step) added.dataset.step = String(ev.step);
  }

  // ---------- drawing ----------
  function drawAll() {
    drawLanes();
    drawOverlay();
    updateStaleBadge();
    $("#sUndo").disabled = !S.undo.length;
    $("#sRedo").disabled = !S.redo.length;
  }

  function block(lane, { cls, start, dur, label, key, title, handles = true, bg }) {
    const el = document.createElement("div");
    el.className = `blk ${cls}${S.sel && S.sel.key === key ? " sel" : ""}`;
    el.style.left = `${start * S.pps}px`;
    el.style.width = `${Math.max(4, dur * S.pps)}px`;
    if (bg) el.style.backgroundImage = bg;
    el.dataset.key = key;
    el.title = title || label || "";
    el.innerHTML = `${handles ? '<i class="h l"></i>' : ""}<span>${esc(label || "")}</span>${handles ? '<i class="h r"></i>' : ""}`;
    lane.append(el);
    return el;
  }

  function drawLanes() {
    if (!S.plan || !$("#tlScroll")) return; // no plan yet, or the studio was left while peaks were loading
    const { items, total } = layout();
    S.total = total;
    const width = Math.max((total + 4) * S.pps, $("#tlScroll").clientWidth - 92);
    $("#tlLanes").style.width = `${width}px`;
    $("#tlDur").textContent = `/ ${fmt(total)}  ·  ${S.plan.clips.length} clips`;
    $("#tlEnd").style.left = `${total * S.pps}px`;
    // ruler
    const ruler = $("#tlRuler");
    ruler.innerHTML = "";
    const step = S.pps >= 160 ? 0.5 : S.pps >= 60 ? 1 : S.pps >= 30 ? 2 : 5;
    for (let t = 0; t <= total + 4; t += step) {
      const s = document.createElement("span");
      s.style.left = `${t * S.pps}px`;
      s.textContent = Number.isInteger(t) ? `${t}s` : "";
      ruler.append(s);
    }
    const lanes = Object.fromEntries([...main.querySelectorAll(".lane")].map((l) => [l.dataset.lane, l]));
    Object.values(lanes).forEach((l) => (l.innerHTML = ""));
    // video + fx
    items.forEach(({ i, start, dur, T }) => {
      const c = S.plan.clips[i];
      const name = (c.src || "").split("/").pop();
      const thumbT = isImage(c.src) ? 0 : Number(c.in || 0) + 0.1;
      block(lanes.video, {
        cls: "video", start, dur, key: `clip:${i}`, label: `${i + 1}. ${c.note || name}`,
        title: `${name}  ${isImage(c.src) ? "" : `${Number(c.in).toFixed(2)}–${Number(c.out).toFixed(2)}s`}  (${dur.toFixed(2)}s)`,
        bg: `linear-gradient(90deg, #0008, #0004), url("/api/jobs/${id}/thumb?src=${encodeURIComponent(c.src)}&t=${thumbT.toFixed(2)}")`,
      });
      if (T > 0) block(lanes.fx, { cls: "fx", start, dur: T, key: `clip:${i}`, label: c.transition_in.type, handles: false, title: `${c.transition_in.type} ${T.toFixed(2)}s` });
      const z = c.zoom;
      if (z && (Math.abs((z.from ?? 1) - 1) > 0.001 || Math.abs((z.to ?? z.from ?? 1) - 1) > 0.001))
        block(lanes.fx, { cls: "zoom", start: start + T, dur: dur - T, key: `clip:${i}`, label: `zoom ${Number(z.from ?? 1).toFixed(2)}→${Number(z.to ?? z.from ?? 1).toFixed(2)}`, handles: false });
      if (c.flash) block(lanes.fx, { cls: "flash", start, dur: 0.06, key: `clip:${i}`, label: "", handles: false, title: "white flash" });
      const ramp = rampPts(c);
      if (ramp) block(lanes.fx, { cls: "zoom ramp", start: start + T, dur: Math.max(0.2, dur - T), key: `clip:${i}`, label: `ramp ${ramp.map((p) => `${+p.v.toFixed(2)}×`).join("→")}`, handles: false, title: "speed ramp" });
      else if (c.speed && Number(c.speed) !== 1) block(lanes.fx, { cls: "zoom", start: start + T, dur: Math.min(dur - T, 1.2), key: `clip:${i}`, label: `${c.speed}×`, handles: false });
      if (c.stabilise || c.stabilize) block(lanes.fx, { cls: "badge", start: start + dur - Math.min(dur, 0.55), dur: Math.min(dur, 0.55), key: `clip:${i}`, label: "stab", handles: false, title: "stabilised (deshake, 3% crop)" });
      // J/L cuts: the clip's sound starts before its picture (audio_lead) or runs on after it (audio_tail)
      const lead = Number(c.audio_lead) || 0, tail = Number(c.audio_tail) || 0;
      if (lead > 0 && i > 0) block(lanes.voice, { cls: "jl", start: Math.max(0, start - lead), dur: lead, key: `clip:${i}`, label: `J ${lead.toFixed(2)}s`, handles: false, title: `clip ${i + 1}: sound starts ${lead.toFixed(2)} s before its picture (J-cut)` });
      if (tail > 0 && i < items.length - 1) block(lanes.voice, { cls: "jl", start: start + dur, dur: tail, key: `clip:${i}`, label: `L ${tail.toFixed(2)}s`, handles: false, title: `clip ${i + 1}: sound runs ${tail.toFixed(2)} s over the next picture (L-cut)` });
    });
    drawCleanup(lanes.video, items);
    (S.plan.texts || []).forEach((t, k) => block(lanes.text, { cls: "text", start: Number(t.start || 0), dur: Number(t.end ?? t.start + 1.5) - Number(t.start || 0), key: `text:${k}`, label: t.text }));
    (S.plan.overlays || []).forEach((o, k) => block(lanes.gfx, { cls: "gfx", start: Number(o.start || 0), dur: Number(o.end ?? o.start + 2) - Number(o.start || 0), key: `ov:${k}`, label: (o.src || "").split("/").pop() }));
    (S.plan.sfx || []).forEach((s, k) => {
      const d = srcInfo(s.src).duration || 0.5;
      block(lanes.sfx, { cls: "sfx", start: Number(s.start || 0), dur: Math.min(d, 6), key: `sfx:${k}`, label: (s.src || "").split("/").pop(), handles: false });
    });
    // music
    const au = S.plan.audio || {};
    if (au.music) {
      const mb = block(lanes.music, { cls: "music", start: 0, dur: total, key: "music", label: "", handles: false, title: `${au.music.split("/").pop()} from ${Number(au.music_start || 0).toFixed(2)}s` });
      mb.style.zIndex = 0;
      drawWave(lanes.music, S.peaks.music, Number(au.music_start || 0), total, getComputedStyle(main.querySelector(".studio")).getPropertyValue("--c-music"));
      const bars = new Set((S.beats.bars || []).map((b) => b.toFixed(3)));
      (S.beats.beats || []).forEach((b) => {
        if (b > total) return;
        const d = document.createElement("div");
        d.className = `beat${bars.has(b.toFixed(3)) ? " bar" : ""}`;
        d.style.left = `${b * S.pps}px`;
        lanes.music.append(d);
      });
    }
    // voice-over (plan.audio.voiceover): a hatched DRAFT VOICE block while it is the generated draft
    const vo = au.voiceover;
    if (vo?.src) {
      const vd = srcInfo(vo.src).duration || Math.max(1, total - Number(vo.start || 0));
      const vb = block(lanes.vo, { cls: `vo${vo.draft ? " draft" : ""}`, start: Number(vo.start || 0), dur: vd, key: "vo", handles: false,
        label: vo.draft ? `DRAFT VOICE · ${vo.src.split("/").pop()}` : vo.src.split("/").pop(),
        title: vo.draft ? "Generated draft voice (for timing only): replace it with your recording before publishing" : `voice-over ${vo.src}` });
      vb.dataset.drag = "vo";
    } else if (!lanes.vo.childElementCount) lanes.vo.innerHTML = `<span class="lane-hint">No voice-over. Audio in the library → “Use as voice-over”.</span>`;
    if (S.peaks.voice) drawWave(lanes.voice, S.peaks.voice, 0, total, getComputedStyle(main.querySelector(".studio")).getPropertyValue("--c-voice"));
    else lanes.voice.insertAdjacentHTML("afterbegin", `<span class="lane-hint">Update preview to see the assembled audio</span>`);
    drawNotes();
    placePlayhead();
  }

  function drawWave(lane, data, offset, total, color) {
    if (!data?.peaks?.length) return;
    const ps = data.per_second || 50;
    const wpx = Math.min(Math.ceil(total * S.pps), 30000);
    const cv = document.createElement("canvas");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = wpx * dpr; cv.height = ROW * dpr;
    cv.style.width = `${wpx}px`; cv.style.height = `${ROW}px`;
    const g = cv.getContext("2d");
    g.scale(dpr, dpr);
    g.fillStyle = color.trim() || "#4fbf7a";
    const mid = ROW / 2;
    for (let x = 0; x < wpx; x++) {
      const t0 = offset + (x / S.pps) * (total * S.pps / wpx);
      const i0 = Math.floor(t0 * ps), i1 = Math.max(i0 + 1, Math.floor((t0 + 1 / S.pps) * ps));
      let m = 0;
      for (let i = i0; i < i1 && i < data.peaks.length; i++) m = Math.max(m, data.peaks[i]);
      const h = Math.max(1, m * (ROW - 8));
      g.fillRect(x, mid - h / 2, 1, h);
    }
    lane.prepend(cv);
  }

  // ---------- clean-up proposals (analysis/cleanup.json, source time) on the VIDEO lane ----------
  const cuKey = (src, id) => `cu:${encodeURIComponent(src)}|${id}`;
  function cuItems() { // every visible proposal: {src, id, kind, start, end, label, item}
    const out = [];
    for (const c of S.cleanup?.clips || []) {
      for (const [list, [kind, name]] of Object.entries(CU_KINDS)) {
        for (const it of c[list] || []) {
          if (S.cuHidden.has(`${c.src}|${it.id}`)) continue;
          const what = it.word ? `“${it.word}”` : it.text ? `“${String(it.text).slice(0, 40)}${String(it.text).length > 40 ? "…" : ""}”` : `${Number(it.dur ?? it.end - it.start).toFixed(1)} s`;
          out.push({ src: c.src, id: it.id, kind, start: Number(it.start), end: Number(it.end), label: `${name} ${what}`, item: it, clip: c });
        }
      }
    }
    return out;
  }
  // where a source range shows on the timeline: one span per plan clip that uses that part of the source
  function cuSpans(p, items) {
    const spans = [];
    (S.plan?.clips || []).forEach((c, i) => {
      if (c.src !== p.src || isStill(c)) return;
      const a = Math.max(p.start, Number(c.in)), b = Math.min(p.end, Number(c.out));
      if (b - a < 0.02) return;
      const it = items[i];
      spans.push({ i, start: it.start + outAt(c, a - Number(c.in)), end: it.start + outAt(c, b - Number(c.in)) });
    });
    return spans;
  }
  function drawCleanup(lane, items) {
    const list = cuItems();
    const btn = $("#tCleanup");
    if (btn) btn.textContent = list.length ? `Clean-up (${list.length})` : "Clean-up";
    for (const p of list) {
      for (const sp of cuSpans(p, items)) {
        const el = block(lane, { cls: `cu ${p.kind}`, start: sp.start, dur: sp.end - sp.start, key: cuKey(p.src, p.id), label: "", handles: false,
          title: `${p.label} - proposed cut (${(p.end - p.start).toFixed(2)} s). Click for Accept / Ignore.` });
        el.style.zIndex = 4;
      }
    }
  }
  // Remove source ranges of one source from the clips (Accept): each clip is split around them; texts, graphics and
  // SFX after a cut move up by what was removed, so they stay on their moment (timeline-edit rule 2).
  function cutSource(src, ranges) {
    const rs = [];
    for (const r of ranges.map(([a, b]) => [Number(a), Number(b)]).filter(([a, b]) => b - a > 0.01).sort((x, y) => x[0] - y[0])) {
      const last = rs[rs.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else rs.push(r); // merged: each second removed once
    }
    if (!rs.length) return 0;
    const { items } = layout();
    const removed = []; // output spans removed, in the old timeline
    const clips = [];
    S.plan.clips.forEach((c, i) => {
      if (c.src !== src || isStill(c)) return clips.push(c);
      const cin = Number(c.in), cout = Number(c.out);
      let pieces = [[cin, cout]];
      for (const [a, b] of rs) {
        if (b <= cin || a >= cout) continue;
        const st = items[i].start;
        removed.push([st + outAt(c, Math.max(a, cin) - cin), st + outAt(c, Math.min(b, cout) - cin)]);
        pieces = pieces.flatMap(([x, y]) => (b <= x || a >= y ? [[x, y]] : [[x, Math.min(a, y)], [Math.max(b, x), y]]));
      }
      pieces = pieces.filter(([x, y]) => y - x >= 0.05);
      pieces.forEach(([x, y], k) => {
        const n = clone(c);
        n.in = r2(x); n.out = r2(y);
        if (k > 0) { n.transition_in = { type: "cut" }; delete n.flash; delete n.audio_lead; }
        if (k < pieces.length - 1) delete n.audio_tail;
        delete n.speed_ramp; // a ramp is defined over the whole clip: a split clip keeps its plain speed
        if (n.focus_path) n.focus_path = n.focus_path.filter((q) => q.t >= x - 0.5 && q.t <= y + 0.5);
        clips.push(n);
      });
    });
    if (!clips.length) return 0;
    S.plan.clips = clips;
    const gone = (t) => removed.reduce((acc, [a, b]) => acc + Math.max(0, Math.min(t, b) - a) * (t > a ? 1 : 0), 0);
    const move = (t) => r2(Math.max(0, t - gone(t)));
    for (const arr of [S.plan.texts, S.plan.overlays]) for (const o of arr || []) { const s0 = Number(o.start || 0); o.start = move(s0); if (o.end != null) o.end = Math.max(o.start + 0.1, move(Number(o.end))); }
    for (const o of S.plan.sfx || []) o.start = move(Number(o.start || 0));
    if (S.plan.audio?.voiceover) S.plan.audio.voiceover.start = move(Number(S.plan.audio.voiceover.start || 0));
    return removed.reduce((a, [x, y]) => a + (y - x), 0);
  }
  function acceptCleanup(list) {
    const bySrc = new Map();
    for (const p of list) bySrc.set(p.src, [...(bySrc.get(p.src) || []), [p.start, p.end]]);
    let cut = 0;
    for (const [src, rs] of bySrc) cut += cutSource(src, rs);
    return cut;
  }
  function acceptAllCleanup() {
    let cut = 0;
    for (const c of S.cleanup?.clips || []) {
      const hidden = [...S.cuHidden].some((k) => k.startsWith(`${c.src}|`));
      const keep = c.if_all_accepted?.keep || [];
      const rs = cuItems().filter((p) => p.src === c.src).map((p) => [p.start, p.end]);
      if (!hidden && keep.length) { // plus the gaps between the tool's kept ranges (whole words only); the same cuts unless edited
        let t = 0;
        for (const [a, b] of keep) { if (a - t > 0.01) rs.push([t, a]); t = b; }
        if (Number(c.duration) - t > 0.01) rs.push([t, Number(c.duration)]);
      }
      cut += cutSource(c.src, rs);
    }
    return cut;
  }
  const hideKey = () => `sf-cleanup-hidden:${id}:${S.cleanup?.created || ""}`;
  function ignoreCleanup(p) {
    S.cuHidden.add(`${p.src}|${p.id}`);
    try { localStorage.setItem(hideKey(), JSON.stringify([...S.cuHidden])); } catch {}
  }
  async function loadCleanup() {
    try {
      S.cleanup = await api(`/api/jobs/${id}/cleanup`);
      try { S.cuHidden = new Set(JSON.parse(localStorage.getItem(hideKey()) || "[]")); } catch { S.cuHidden = new Set(); }
    } catch { S.cleanup = null; }
  }

  // ---------- notes (qc/notes.json) as markers on the ruler ----------
  async function loadNotes() {
    try { S.notes = (await api(`/api/jobs/${id}/notes`)).notes || []; } catch { S.notes = []; }
    drawNotes();
  }
  function drawNotes() {
    const box = $("#tlNotes");
    if (!box) return;
    box.innerHTML = (S.notes || []).filter((n) => n.t_in != null && !["dismissed", "resolved"].includes(n.status)).map((n) =>
      `<button class="note-mk ${esc(n.source || "")}" style="left:${Number(n.t_in) * S.pps}px" data-t="${Number(n.t_in)}" title="${esc(`${n.source === "critic" ? "Critic" : "Note"} at ${fmt(n.t_in)}: ${n.text}`)}" aria-label="Note at ${fmt(n.t_in)}"></button>`).join("");
    box.querySelectorAll(".note-mk").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); seek(Number(b.dataset.t)); log(b.title); }));
  }

  function placePlayhead() {
    $("#tlPh").style.left = `${S.playhead * S.pps}px`;
    $("#tlTc").textContent = fmt(S.playhead);
    $("#sTime").textContent = `${fmt(S.playhead)} / ${fmt(S.total || 0)}`;
  }

  function drawOverlay() {
    const ov = $("#sOv");
    if (!ov || !S.plan) return;
    if (S.view === "final") { ov.innerHTML = ""; drawGuide(); drawFraming(); return; }
    const t = S.playhead;
    const h = H();
    const parts = [];
    (S.plan.overlays || []).forEach((o) => {
      if (t < Number(o.start || 0) || t > Number(o.end ?? 1e9)) return;
      const inner = isImage(o.src) ? `<img src="${fileUrl(id, o.src)}" alt="" style="opacity:${o.opacity ?? 1}" />` : esc((o.src || "").split("/").pop());
      parts.push(`<div class="gx" style="left:${(o.x ?? 0.5) * 100}%;top:${(o.y ?? 0.5) * 100}%;width:${(o.width ?? 1) * 100}%">${inner}</div>`);
    });
    (S.plan.texts || []).forEach((x) => {
      if (t < Number(x.start || 0) || t > Number(x.end ?? 1e9)) return;
      const size = (Number(x.size || h * 0.045) / h) * 100;
      const left = x.x === undefined || x.x === "center" ? "" : `left:${x.x * 100}%;right:auto;transform:translate(-50%,-50%);`;
      parts.push(`<div class="tx${x.behind_subject ? " behind" : ""}" style="top:${(x.y ?? textY()) * 100}%;font-size:${size}cqh;color:${x.color || "#fff"};${left}${x.box ? "background:#0009;padding:.1em .3em;" : ""}"${x.behind_subject ? ' title="Behind the person in the final render"' : ""}>${esc(x.text)}</div>`);
    });
    ov.innerHTML = parts.join("");
    drawGuide();
    drawFraming();
  }
  // profile defaults (tools/platforms.py): texts in the upper third of the safe zone, captions in its lower third
  const textY = () => S.profile?.text_y ?? 0.2;
  const captionY = () => S.profile?.caption_y ?? 0.72;

  // the platform's safe zone over the preview (the same box render_edl --stage stills --guides draws)
  function drawGuide() {
    const g = $("#sGuide");
    if (!g) return;
    const r = S.profile?.safe_rect_px;
    g.hidden = !S.guides || !r;
    if (g.hidden) return;
    const w = W(), h = H();
    g.innerHTML = `<div class="zone" style="left:${(r.x0 / w) * 100}%;top:${(r.y0 / h) * 100}%;width:${(r.w / w) * 100}%;height:${(r.h / h) * 100}%"><span>${esc(S.profile.label || S.profile.id)} safe zone</span></div>` +
      `<div class="cap-line" style="top:${captionY() * 100}%" title="caption centre"></div>`;
  }

  // Framing view: the selected clip's source frame with the crop window the output takes from it (focus_x/focus_y),
  // draggable; a focus_path (find_subject on a moving subject) shows as a line of subject points.
  function cropBox(c) {
    const info = srcInfo(c.src);
    const sw = info.width || W(), sh = info.height || H();
    const out = W() / H(), sa = sw / sh;
    const cw = sa > out ? out / sa : 1, ch = sa > out ? 1 : sa / out; // crop size as fractions of the source
    const fx = c.focus_x ?? 0.5, fy = c.focus_y ?? 0.5;
    return { sa, cw, ch, x: (1 - cw) * fx, y: (1 - ch) * fy, axis: cw < 0.999 ? "x" : ch < 0.999 ? "y" : null };
  }
  function drawFraming() {
    const f = $("#sFraming");
    if (!f) return;
    const s = selected();
    const on = S.framing && s?.kind === "clip" && S.view !== "final";
    f.hidden = !on;
    if (!on) return;
    const c = s.obj;
    const b = cropBox(c);
    const t = isStill(c) ? 0 : Math.min(Number(c.out) - 0.05, Math.max(Number(c.in), Number(c.in) + (S.playhead - (layout().items[s.k]?.start || 0)) * (Number(c.speed) || 1)));
    const path = Array.isArray(c.focus_path) && c.focus_path.length ? c.focus_path : null;
    const pts = path ? path.map((q) => `${(q.x * 100).toFixed(2)},${(q.y * 100).toFixed(2)}`).join(" ") : "";
    f.innerHTML = `<div class="src" style="aspect-ratio:${b.sa}"><img alt="" src="/api/jobs/${id}/thumb?src=${encodeURIComponent(c.src)}&t=${t.toFixed(2)}&h=360" />` +
      (path ? `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" /></svg>` : "") +
      `<div class="crop${b.axis ? "" : " fixed"}" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.cw * 100}%;height:${b.ch * 100}%"><i></i></div></div>` +
      `<p>${b.axis ? (path ? `Following the subject (${path.length} points). Drag the box to use one fixed framing instead.` : "Drag the box to choose what the output shows.") : "The source already has the output's shape: nothing to frame."}</p>`;
    const crop = f.querySelector(".crop");
    if (!b.axis) return;
    crop.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      const box = f.querySelector(".src").getBoundingClientRect();
      const x0 = e.clientX, y0 = e.clientY, fx0 = c.focus_x ?? 0.5, fy0 = c.focus_y ?? 0.5;
      const before = clone(S.plan);
      let moved = false;
      const mv = (ev) => {
        moved = true;
        if (b.axis === "x") c.focus_x = r2(Math.min(1, Math.max(0, fx0 + (ev.clientX - x0) / box.width / (1 - b.cw))));
        else c.focus_y = r2(Math.min(1, Math.max(0, fy0 + (ev.clientY - y0) / box.height / (1 - b.ch))));
        delete c.focus_path; delete c.focus_from;
        const nb = cropBox(c);
        crop.style.left = `${nb.x * 100}%`; crop.style.top = `${nb.y * 100}%`;
        f.querySelector("svg")?.remove();
      };
      const up = () => {
        window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up);
        if (moved) { S.snapshot = before; commit(`framing clip ${s.k + 1}`); renderInspector(); }
      };
      window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
    });
  }

  function updateStaleBadge() {
    const stale = S.plan && (S.dirty || S.mtime > S.assembledAt + 500);
    $("#sStale").hidden = !stale || S.view === "final";
  }

  // ---------- video sync ----------
  function setVideoSource() {
    const outPath = S.plan?.output?.path || "output/final.mp4";
    const hasFinal = (S.job?.outputs || []).includes(outPath);
    $("#vFinal").disabled = !hasFinal;
    const dl = $("#sDownload");
    dl.hidden = !hasFinal;
    if (hasFinal) dl.href = fileUrl(id, outPath, 1);
    let src = null;
    if (S.view === "final" && hasFinal) src = fileUrl(id, outPath) + `&v=${S.job.updatedAt}`;
    else if (S.assembledAt) src = fileUrl(id, "work/assembled.mp4") + `&v=${S.assembledAt}`;
    const empty = $("#sEmpty");
    if (!src) {
      video.removeAttribute("src");
      empty.hidden = false;
      empty.innerHTML = S.plan ? `<div>No preview yet.<br/>Press <b>Update preview</b> to assemble the timeline.</div>` : isTpl() ? `<div>No timeline yet.<br/>The template is still rendering.</div>` : `<div>No timeline yet.<br/>Claude is still planning this edit.</div>`;
    } else {
      empty.hidden = true;
      if (video.dataset.src !== src) {
        const t = S.playhead;
        video.dataset.src = src;
        video.src = src;
        video.addEventListener("loadedmetadata", () => { video.currentTime = Math.min(t, video.duration || t); }, { once: true });
      }
    }
    const ar = `${W()} / ${H()}`;
    $("#sFrame").style.setProperty("--ar", ar);
    drawOverlay();
  }

  function seek(t) {
    S.playhead = Math.max(0, Math.min(t, S.total || 0));
    if (video.src && Math.abs(video.currentTime - S.playhead) > 0.03) video.currentTime = S.playhead;
    placePlayhead();
    drawOverlay();
  }
  function tick() {
    if (!video.paused) {
      S.playhead = video.currentTime;
      placePlayhead();
      drawOverlay();
      const sc = $("#tlScroll");
      const x = S.playhead * S.pps;
      if (x > sc.scrollLeft + sc.clientWidth - 140) sc.scrollLeft = x - 200;
      S.raf = requestAnimationFrame(tick);
    }
  }
  video.addEventListener("play", () => { $("#sPlay").textContent = "Pause"; S.raf = requestAnimationFrame(tick); });
  video.addEventListener("pause", () => { $("#sPlay").textContent = "Play"; cancelAnimationFrame(S.raf); });
  const togglePlay = () => { if (!video.src) return; video.paused ? video.play() : video.pause(); };
  $("#sPlay").onclick = togglePlay;

  // ---------- selection + inspector ----------
  function selected() {
    if (!S.sel || !S.plan) return null;
    const [kind, k] = S.sel.key.split(":");
    const map = { clip: S.plan.clips, text: S.plan.texts, ov: S.plan.overlays, sfx: S.plan.sfx };
    if (kind === "music") return { kind, obj: (S.plan.audio ||= {}) };
    if (kind === "vo") return S.plan.audio?.voiceover ? { kind, obj: S.plan.audio.voiceover } : null;
    if (kind === "cu") {
      const rest = S.sel.key.slice(3);
      const bar = rest.lastIndexOf("|");
      const src = decodeURIComponent(rest.slice(0, bar)), pid = rest.slice(bar + 1);
      const p = cuItems().find((x) => x.src === src && x.id === pid);
      return p ? { kind, obj: p } : null;
    }
    const arr = map[kind];
    return arr && arr[+k] ? { kind, k: +k, obj: arr[+k] } : null;
  }
  function select(key) {
    if (key !== S.sel?.key) { const pane = main.querySelector(".s-insp"); if (pane) pane.scrollTop = 0; }
    S.sel = key ? { key } : null;
    drawLanes();
    renderInspector();
    if (window.matchMedia("(max-width: 1100px)").matches) main.querySelector(".studio").classList.toggle("insp-open", !!key);
    if (key) setFold("insp", true);
  }

  const libOptions = (kinds, cur) => {
    const opts = S.lib.filter((x) => kinds.includes(x.kind)).map((x) => `<option value="${esc(x.path)}" ${x.path === cur ? "selected" : ""}>${esc(x.name)}</option>`);
    if (cur && !S.libInfo[cur]) opts.unshift(`<option value="${esc(cur)}" selected>${esc(cur)}</option>`);
    return opts.join("");
  };

  // field spec: [path, label, type, extra]
  function field([path, label, type, ex = {}], obj) {
    const get = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
    const v = get(obj, path);
    const idA = `f_${path.replace(/\W/g, "_")}`;
    let input = "";
    if (type === "num") input = `<input type="number" id="${idA}" step="${ex.step ?? 0.01}" ${ex.min != null ? `min="${ex.min}"` : ""} ${ex.max != null ? `max="${ex.max}"` : ""} value="${v ?? ex.def ?? ""}" />`;
    else if (type === "range") input = `<div class="rv"><input type="range" id="${idA}" min="${ex.min}" max="${ex.max}" step="${ex.step}" value="${v ?? ex.def}" /><output>${Number(v ?? ex.def).toFixed(2)}</output></div>`;
    else if (type === "text") input = `<input type="text" id="${idA}" value="${esc(v ?? "")}" />`;
    else if (type === "area") input = `<textarea id="${idA}">${esc(v ?? "")}</textarea>`;
    else if (type === "bool") input = `<input type="checkbox" id="${idA}" ${v ?? ex.def ? "checked" : ""}${ex.disabled ? " disabled" : ""} />`;
    else if (type === "color") input = `<input type="color" id="${idA}" value="${/^#[0-9a-f]{6}$/i.test(v || "") ? v : ex.def || "#ffffff"}" />`;
    else if (type === "select") input = `<select id="${idA}">${ex.options.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v ?? ex.def) ? "selected" : ""}>${esc(lab)}</option>`; }).join("")}</select>`;
    else if (type === "src") input = `<select id="${idA}">${libOptions(ex.kinds, v)}</select>`;
    return `<div class="f" data-path="${path}" data-type="${type}"${ex.delFalse ? " data-del-false" : ""}${ex.hint ? ` title="${esc(ex.hint)}"` : ""}><label for="${idA}">${label}</label>${input}</div>`;
  }

  function bindFields(root, obj, onChange) {
    root.querySelectorAll(".f[data-path]").forEach((row) => {
      const path = row.dataset.path, type = row.dataset.type;
      const el = row.querySelector("input,select,textarea");
      const setv = (val) => {
        const ks = path.split(".");
        let o = obj;
        ks.slice(0, -1).forEach((k) => (o = o[k] ||= {}));
        const last = ks[ks.length - 1];
        if (val === "" || val == null || (val === false && row.hasAttribute("data-del-false"))) delete o[last];
        else o[last] = val;
      };
      const read = () => {
        if (type === "bool") return el.checked;
        if (type === "num" || type === "range") return el.value === "" ? "" : Number(el.value);
        return el.value;
      };
      el.addEventListener("input", () => {
        if (type === "range") row.querySelector("output").textContent = Number(el.value).toFixed(2);
        setv(read());
        onChange(false);
      });
      el.addEventListener("change", () => { setv(read()); onChange(true); });
    });
  }

  function renderInspector() {
    const box = $("#sInsp");
    if (!S.plan) {
      box.innerHTML = `<div class="s-h">Inspector</div><p class="insp-note">${isTpl() ? "The timeline appears once the template has rendered." : "The timeline appears once Claude has planned the edit."}</p>` + (isTpl() ? `<div id="sTpl"></div>` : "");
      if (isTpl()) tplSection($("#sTpl"));
      return;
    }
    const s = selected();
    let html = "", obj = null, label = "";
    const after = []; // custom controls bound after the plain fields
    const del = `<button class="sbtn" data-act="del">Delete</button>`;
    if (s?.kind === "clip") {
      const c = s.obj; obj = c; label = `clip ${s.k + 1}`;
      const img = isStill(c) || isImage(c.src);
      const srcDur = srcInfo(c.src).duration;
      const ramp = rampPts(c);
      const path = Array.isArray(c.focus_path) && c.focus_path.length;
      const slow = !ramp && (Number(c.speed) || 1) < 1 && clipDur(c) <= 3;
      html = `<div class="s-h">Clip ${s.k + 1}<span>${clipDur(c).toFixed(2)}s</span></div>` +
        field(["src", "Source", "src", { kinds: ["video", "image"] }], c) +
        (img ? field(["duration", "Duration", "num", { min: 0.1 }], c)
          : field(["in", "In (s)", "num", { min: 0, max: srcDur }], c) + field(["out", "Out (s)", "num", { min: 0, max: srcDur }], c) +
            (ramp ? "" : field(["speed", "Speed", "range", { min: 0.25, max: 4, step: 0.05, def: 1 }], c)) +
            `<div class="f"><label for="rampOn">Speed ramp</label><input type="checkbox" id="rampOn" ${ramp ? "checked" : ""} /></div>` +
            (ramp ? `<div class="ramp-ed"><label>From<input type="number" id="rampA" min="0.25" max="4" step="0.05" value="${ramp[0].v}" /></label>` +
              `<label>to<input type="number" id="rampB" min="0.25" max="4" step="0.05" value="${ramp[ramp.length - 1].v}" /></label>` +
              `<label>over<input type="number" id="rampLen" min="0.05" step="0.05" max="${r2(Number(c.out) - Number(c.in))}" value="${ramp[ramp.length - 1].t}" /> s</label></div>` +
              field(["ramp_blur", "Blend fast steps", "bool", { delFalse: true, hint: "motion-blur look on steps faster than 1.5x" }], c) +
              `<p class="insp-note">Speed changes smoothly from the first to the second speed over that much of the source, then holds. The clip's length changes with it.</p>` : "") +
            (slow ? field(["interpolate", "Real slow-mo frames", "bool", { delFalse: true, hint: "minterpolate: smoother slow motion, slow to render, can warp fast motion" }], c) : "")) +
        `<div class="insp-sec">Framing</div>` +
        field(["focus_x", "Focus X", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], c) +
        field(["focus_y", "Focus Y", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], c) +
        (img ? "" : `<div class="insp-actions"><button class="sbtn" data-act="framing" aria-pressed="${S.framing}">Frame on preview</button><button class="sbtn" data-act="subject" title="Apple Vision finds the person or subject and sets the framing (local)">Find subject</button></div>`) +
        `<p class="insp-note" id="subjMsg">${path ? `Following the subject: ${c.focus_path.length} points${c.focus_from === "find_subject" ? " (Find subject)" : ""}. Moving Focus X/Y sets one fixed framing instead.` : ""}</p>` +
        field(["zoom.from", "Zoom from", "range", { min: 1, max: 1.6, step: 0.01, def: 1 }], c) +
        field(["zoom.to", "Zoom to", "range", { min: 1, max: 1.6, step: 0.01, def: 1 }], c) +
        (img ? "" : field(["stabilise", "Stabilise", "bool", { delFalse: true }], c) + `<p class="insp-note sub">Smooths hand-held shake: translation only (no rotation or rolling shutter); crops 3%.</p>`) +
        `<div class="insp-sec">In transition</div>` +
        field(["transition_in.type", "Type", "select", { options: XFADES, def: "cut" }], c) +
        field(["transition_in.dur", "Duration", "range", { min: 0.05, max: 1, step: 0.01, def: 0.25 }], c) +
        field(["flash", "White flash", "bool", { delFalse: true }], c) +
        `<div class="insp-sec">Audio</div>` + field(["mute", "Mute clip", "bool", { delFalse: true }], c) + field(["gain_db", "Gain dB", "range", { min: -24, max: 12, step: 0.5, def: 0 }], c) +
        (img ? "" : ramp ? `<p class="insp-note sub">J/L cuts are not available on a speed-ramped clip.</p>`
          : (s.k > 0 ? field(["audio_lead", "Sound early (J)", "num", { min: 0, max: 1.5, step: 0.05, hint: "seconds this clip's sound starts before its picture" }], c) : "") +
            (s.k < S.plan.clips.length - 1 ? field(["audio_tail", "Sound runs on (L)", "num", { min: 0, max: 1.5, step: 0.05, hint: "seconds this clip's sound runs over the next picture" }], c) : "") +
            `<p class="insp-note sub">J/L cuts move the sound edit (0-1.5 s), not the picture; the length stays the same.</p>`) +
        field(["note", "Note", "text"], c) +
        `<div class="insp-actions"><button class="sbtn" data-act="dup">Duplicate</button><button class="sbtn" data-act="left">Move left</button><button class="sbtn" data-act="right">Move right</button>${del}</div>`;
      after.push(() => bindRamp(box, c));
      after.push(() => box.querySelectorAll('[data-path="focus_x"] input, [data-path="focus_y"] input').forEach((el) => el.addEventListener("input", () => { delete c.focus_path; delete c.focus_from; })));
    } else if (s?.kind === "text") {
      obj = s.obj; label = `text ${s.k + 1}`;
      const long = Number(obj.end ?? obj.start + 1.5) - Number(obj.start || 0) > BEHIND_MAX;
      html = `<div class="s-h">Text ${s.k + 1}</div>` + field(["text", "Text", "area"], obj) + field(["start", "Start", "num"], obj) + field(["end", "End", "num"], obj) +
        field(["y", "Height (0 top)", "range", { min: 0.05, max: 0.95, step: 0.01, def: textY() }], obj) + field(["size", "Size px", "num", { step: 1, def: Math.round(H() * 0.045) }], obj) +
        field(["color", "Colour", "color", { def: "#ffffff" }], obj) + field(["stroke", "Outline px", "num", { step: 1, def: 4 }], obj) + field(["box", "Background box", "bool"], obj) + field(["font", "Font", "text"], obj) +
        field(["role", "Role", "select", { options: [["", "Text"], ["cta", "Call to action"]], def: "" }], obj) +
        behindRow(obj, long) +
        `<div class="insp-actions">${del}</div>`;
    } else if (s?.kind === "ov") {
      obj = s.obj; label = `graphic ${s.k + 1}`;
      const long = Number(obj.end ?? obj.start + 2) - Number(obj.start || 0) > BEHIND_MAX;
      html = `<div class="s-h">Graphic ${s.k + 1}</div>` + field(["src", "Source", "src", { kinds: ["video", "image"] }], obj) + field(["start", "Start", "num"], obj) + field(["end", "End", "num"], obj) +
        field(["x", "Centre X", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], obj) + field(["y", "Centre Y", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], obj) +
        field(["width", "Width", "range", { min: 0.05, max: 1, step: 0.01, def: 1 }], obj) + field(["opacity", "Opacity", "range", { min: 0, max: 1, step: 0.01, def: 1 }], obj) +
        field(["fade", "Fade s", "range", { min: 0, max: 1, step: 0.05, def: 0 }], obj) + behindRow(obj, long) +
        `<p class="insp-note">Transparent WebM/MOV and PNG keep their alpha. Graphics sit above the colour grade.</p><div class="insp-actions">${del}</div>`;
    } else if (s?.kind === "sfx") {
      obj = s.obj; label = `sfx ${s.k + 1}`;
      const libName = /^work\/sfx\/(.+)\.wav$/.exec(obj.src || "")?.[1];
      const fromLib = libName && (S.sfxLib?.sounds || []).some((x) => x.name === libName);
      html = `<div class="s-h">Sound effect ${s.k + 1}</div>` + field(["src", "Source", "src", { kinds: ["audio"] }], obj) + field(["start", "Start", "num"], obj) +
        field(["gain_db", "Gain dB", "range", { min: -30, max: 6, step: 0.5, def: -6 }], obj) +
        `<p class="insp-note">${fromLib ? "From the sound library (CC0, recorded in rights.json)." : "Not from the sound library: make sure you may use it."}</p><div class="insp-actions">${del}</div>`;
    } else if (s?.kind === "music") {
      obj = s.obj; label = "music";
      html = `<div class="s-h">Music</div>` + field(["music", "Track", "src", { kinds: ["audio"] }], obj) + field(["music_start", "Start in song (s)", "num", { min: 0 }], obj) +
        field(["music_gain_db", "Music dB", "range", { min: -30, max: 6, step: 0.5, def: -4 }], obj) + field(["keep_clip_audio", "Keep clip audio", "bool", { def: true }], obj) +
        duckingRows(obj) + field(["fade_out", "Fade out s", "num", { min: 0, def: 0.8 }], obj) + mixReadout() +
        `<p class="insp-note">Beat lines on the music lane come from this track at this start point. Snap uses them. Use only music you have the rights to: an ad needs a licence record (library/music/README.md).</p>`;
    } else if (s?.kind === "vo") {
      obj = s.obj; label = "voice-over";
      const ad = !!S.job?.options?.ad;
      html = `<div class="s-h">Voice-over${obj.draft ? ' <span class="s-pill draft">DRAFT VOICE</span>' : ""}</div>` +
        field(["src", "Track", "src", { kinds: ["audio"] }], obj) + field(["start", "Starts at (s)", "num", { min: 0 }], obj) +
        field(["gain_db", "Gain dB", "range", { min: -24, max: 12, step: 0.5, def: 0 }], obj) +
        (obj.draft ? `<p class="insp-note">A generated draft voice, for timing only. Pick your real recording as the track to replace it (that turns the draft off).</p>` +
          (ad ? `<div class="f"><label for="allowDraft">Allow in this ad</label><input type="checkbox" id="allowDraft" ${S.job?.options?.allow_draft_voice ? "checked" : ""} /></div><p class="insp-note sub">An ad is not rendered with the draft voice unless you tick this.</p>` : "")
          : `<p class="insp-note">Mixed under the music's ducking: the music dips while the voice speaks.</p>`) +
        `<div class="insp-actions"><button class="sbtn" data-act="vo-del">Remove voice-over</button></div>`;
      after.push(() => {
        const sel = box.querySelector('[data-path="src"] select');
        sel?.addEventListener("change", () => { // a real recording replaces the draft
          const item = S.libInfo[obj.src];
          if (!item?.draft) { obj.draft = false; delete obj.voice; delete obj.engine; commit("voice-over: recording"); renderInspector(); loadPeaksSoon(); }
        });
        box.querySelector("#allowDraft")?.addEventListener("change", async (e) => {
          try { await post(`/api/jobs/${id}/allow-draft-voice`, { allow: e.target.checked }); S.job.options = { ...(S.job.options || {}), allow_draft_voice: e.target.checked || undefined }; log(e.target.checked ? "the draft voice may go out in this ad" : "the draft voice is blocked in this ad again", "me"); }
          catch (err) { log(err.message, "er"); }
        });
      });
    } else if (s?.kind === "cu") {
      const p = s.obj; label = "clean-up";
      const it = p.item;
      const name = { silence: "Pause", filler: "Filler word", retake: "Retake" }[p.kind];
      const spans = cuSpans(p, layout().items);
      html = `<div class="s-h">${name}<span>${(p.end - p.start).toFixed(2)} s</span></div>` +
        `<dl class="cu-dl"><dt>Source</dt><dd>${esc(p.src.split("/").pop())} ${p.start.toFixed(2)}–${p.end.toFixed(2)} s</dd>` +
        (it.word ? `<dt>Word</dt><dd>“${esc(it.word)}” (${esc(it.confidence || "")} confidence)</dd>` : "") +
        (it.text ? `<dt>Take</dt><dd>“${esc(it.text)}”${it.kind ? ` (${esc(it.kind)})` : ""}</dd>` : "") +
        (it.kept_take ? `<dt>Kept</dt><dd>“${esc(it.kept_take.text)}” (the later take)</dd>` : "") +
        (it.pause != null ? `<dt>Pause</dt><dd>${Number(it.pause).toFixed(2)} s, keeps ${(S.cleanup?.settings?.pad_s ?? 0.12).toFixed(2)} s next to the words</dd>` : "") + `</dl>` +
        `<div class="insp-actions"><button class="sbtn go" data-act="cu-accept">Accept</button><button class="sbtn" data-act="cu-ignore">Ignore</button><button class="sbtn" data-act="cu-all">Accept all (${cuItems().length})</button></div>` +
        `<p class="insp-note">${spans.length ? "Accept cuts this part out of the clip; words on either side stay whole." : "This part of the source is not on the timeline."} Ignore only hides it.</p>` +
        `<p class="insp-note sub">${esc(WHISPER_NOTE)}</p>`;
    } else {
      obj = S.plan; label = "project";
      const look = (S.plan.look ||= {});
      const cu = cuItems();
      html = `<div class="s-h">Project</div>` + (isTpl() ? `<div id="sTpl"></div>` : "") +
        field(["output.width", "Width", "num", { step: 2 }], obj) + field(["output.height", "Height", "num", { step: 2 }], obj) + field(["output.fps", "FPS", "num", { step: 1 }], obj) +
        `<div class="insp-sec">Look</div><div id="lookPick"></div>` + field(["grade.lut", "LUT file", "text"], obj) +
        field(["contrast", "Contrast", "range", { min: 0.6, max: 1.6, step: 0.01, def: 1 }], look) + field(["saturation", "Saturation", "range", { min: 0, max: 2, step: 0.01, def: 1 }], look) +
        field(["brightness", "Brightness", "range", { min: -0.3, max: 0.3, step: 0.01, def: 0 }], look) + field(["vignette", "Vignette", "bool"], look) + field(["grain", "Grain", "range", { min: 0, max: 30, step: 1, def: 0 }], look) +
        `<div class="insp-sec">Captions</div>` + field(["captions.enabled", "Burn captions", "bool"], obj) +
        field(["captions.style.highlight", "Highlight", "color", { def: "#ffe14d" }], obj) + field(["captions.style.y", "Height", "range", { min: 0.1, max: 0.9, step: 0.01, def: captionY() }], obj) +
        field(["captions.style.max_words", "Words at once", "num", { step: 1, min: 1, max: 8, def: 3 }], obj) + field(["captions.style.uppercase", "Uppercase", "bool", { def: true }], obj) +
        `<div id="capPanel" class="cap-panel"></div>` +
        `<div class="insp-sec">Audio</div>` + field(["audio.voice_chain", "Voice clean-up", "select", { options: VOICE_CHAIN, def: "off" }], obj) +
        `<p class="insp-note sub">Light for talking heads and phone voice-overs, Strong for noisy rooms. Skipped when there is no speech.</p>` +
        duckingRows(obj.audio ||= {}, "audio.") + mixReadout() +
        field(["audio.target_lufs", "Target LUFS", "num", { step: 0.5, def: -14 }], obj) +
        `<div class="insp-sec">Clean-up</div>` +
        `<p class="insp-note">${S.cleanup ? (cu.length ? `${cu.length} proposed cut${cu.length > 1 ? "s" : ""} (dashed on the VIDEO track): pauses grey, fillers yellow, retakes red.` : "No proposals left.") : "Find long pauses, filler words and retakes in your clips (local speech recognition, no Claude)."}</p>` +
        `<div class="insp-actions">${cu.length ? `<button class="sbtn go" data-act="cu-all">Accept all (${cu.length})</button>` : ""}<button class="sbtn" data-act="cu-run">${S.cleanup ? "Look again" : "Find pauses and retakes"}</button></div>` +
        (S.cleanup ? `<p class="insp-note sub">${esc(WHISPER_NOTE)}</p>` : "") +
        `<p class="insp-note">Select a block on the timeline to edit it. Space plays, S splits, Delete removes, Ctrl+Z undoes. Captions, the LUT and graphics with motion show in the final render.</p>`;
      after.push(() => lookPicker($("#lookPick")));
      after.push(() => renderCaptions($("#capPanel")));
    }
    box.innerHTML = html;
    if (label !== "project") after.forEach((f) => f()); // before bindFields: their listeners run first
    bindFields(box, obj || {}, (final) => {
      if (s?.kind === "clip" && obj.transition_in?.type === "cut") delete obj.transition_in.dur;
      if (obj?.ducking || obj?.audio?.ducking) delete (obj.ducking ? obj : obj.audio).duck_music_under_speech; // the select replaces the old switch
      if (final) {
        commit(label);
        if (s?.kind === "music" || s?.kind === "clip" || s?.kind === "vo") loadPeaksSoon();
        if ((s?.kind === "text" || s?.kind === "ov")) renderInspector(); // the 5 s limit of "Behind the person" follows the range
      } else {
        S.dirty = true; scheduleSave(); drawLanes(); drawOverlay();
      }
    });
    if (label === "project") after.forEach((f) => f());
    box.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => act(b.dataset.act)));
    if (label === "project" && isTpl()) tplSection($("#sTpl")); // filled after bindFields so its rows stay out of the plan
    drawFraming();
  }

  // "Behind the person" (subject_mask.py, Apple Vision person mask): only for ranges under 5 s
  function behindRow(o, long) {
    return field(["behind_subject", "Behind the person", "bool", { delFalse: true, disabled: long && !o.behind_subject }], o) +
      `<p class="insp-note sub">${long ? (o.behind_subject ? "Over 5 s: the final render draws it on top. Shorten it to 5 s or less." : "Only for 5 s or less: shorten it to use this.") : "Puts it behind the person in the final render (one clear person; Apple Vision)."}</p>`;
  }
  function duckingRows(a, pre = "") {
    const cur = a.ducking ?? (a.duck_music_under_speech === false ? "off" : "auto");
    return field([`${pre}ducking`, "Ducking", "select", { options: DUCKING, def: cur }], pre ? S.plan : a) +
      field([`${pre}duck_db`, "Duck depth dB", "num", { min: 4, max: 20, step: 1, def: 10 }], pre ? S.plan : a);
  }
  function mixReadout() {
    const a = S.finish?.audio;
    const v = a?.voice_to_music_db;
    const txt = v != null ? `Last final: voice ${Number(v).toFixed(1)} dB above the music${a.ducking ? ` (ducking ${esc(a.ducking.mode || a.ducking)})` : ""}. Under talk, 10-20 dB is usual.`
      : S.finish ? "Last final: no voice and music together to measure." : "Voice vs music is measured by Render final.";
    return `<p class="insp-note mix" id="mixRead">${txt}</p>`;
  }
  function bindRamp(box, c) {
    const on = box.querySelector("#rampOn");
    if (!on) return;
    on.addEventListener("change", () => {
      if (on.checked) {
        const v = Number(c.speed) || 1;
        c.speed_ramp = [{ t: 0, speed: v }, { t: r2(Math.min(0.8, (Number(c.out) - Number(c.in)) / 2)), speed: r2(Math.min(4, Math.max(v * 3, 0.25))) }];
        delete c.speed; delete c.audio_lead; delete c.audio_tail; delete c.interpolate;
      } else {
        const v = rampPts(c)?.[0]?.v || 1;
        delete c.speed_ramp; delete c.ramp_blur;
        if (v !== 1) c.speed = v;
      }
      commit("speed ramp"); renderInspector();
    });
    const upd = () => {
      const cl = (x, a, b, d) => Math.min(b, Math.max(a, Number.isFinite(Number(x)) ? Number(x) : d));
      const a = cl(box.querySelector("#rampA").value, 0.25, 4, 1), b = cl(box.querySelector("#rampB").value, 0.25, 4, 1);
      const len = cl(box.querySelector("#rampLen").value, 0.05, Math.max(0.05, Number(c.out) - Number(c.in)), 0.5);
      c.speed_ramp = [{ t: 0, speed: r2(a) }, { t: r2(len), speed: r2(b) }];
      commit("speed ramp"); renderInspector();
    };
    for (const k of ["#rampA", "#rampB", "#rampLen"]) box.querySelector(k)?.addEventListener("change", upd);
  }

  // ---------- template text (template jobs only; edits job.props, not the plan) ----------
  const ASPECT_NAMES = { "9:16": "9:16 vertical", "16:9": "16:9 landscape", "1:1": "1:1 square", "4:5": "4:5 feed" };
  const HEX = /^#[0-9a-f]{6}$/i;
  const TEXT_TYPES = ["text", "textarea", "string"];
  // Fields the server checks: colours and text. Counted in code points like the server does.
  const tplFields = () => (Array.isArray(S.tpl?.fields) ? S.tpl.fields : []).filter((f) => f?.key && (f.type === "color" || !f.type || TEXT_TYPES.includes(f.type)));
  const chars = (s) => [...String(s ?? "")].length;
  function resetTplDraft() {
    S.tplDraft = { props: clone(S.job?.props || {}), aspect: S.job?.options?.aspect || "" };
  }
  async function loadTemplate() {
    if (!S.job?.template) S.tplError = "This edit has no template name.";
    else {
      try {
        S.tpl = await api(`/api/templates/${encodeURIComponent(S.job.template)}`);
        S.tplError = "";
      } catch (e) {
        S.tpl = null;
        S.tplError = `Could not load the template "${S.job.template}": ${e.message}`;
      }
    }
    tplSection($("#sTpl"));
  }

  function tplSection(el) {
    if (!el) return;
    const head = `<div class="insp-sec">Template text</div>`;
    if (!S.tpl) { el.innerHTML = head + `<p class="insp-note">${esc(S.tplError || "Loading the template…")}</p>`; return; }
    if (!S.tplDraft) resetTplDraft();
    const d = S.tplDraft;
    const aspects = Array.isArray(S.tpl.aspects) && S.tpl.aspects.length ? S.tpl.aspects : ["9:16"];
    if (!aspects.includes(d.aspect)) d.aspect = aspects.includes(S.tpl.default_aspect) ? S.tpl.default_aspect : aspects[0];
    const rows = tplFields().map((f) => {
      const idA = `tpl_${String(f.key).replace(/\W/g, "_")}`;
      if (d.props[f.key] == null) {
        const dv = S.tpl.defaults?.[f.key] ?? f.default;
        if (dv != null) d.props[f.key] = dv;
      }
      const v = String(d.props[f.key] ?? "");
      const lab = `<label for="${idA}">${esc(f.label || f.key)}</label>`;
      if (f.type === "color") {
        return `<div class="f">${lab}<input type="color" id="${idA}" data-key="${esc(f.key)}" value="${HEX.test(v) ? v : HEX.test(f.default || "") ? f.default : "#ffffff"}" /></div>`;
      }
      const max = Number(f.max) || 0;
      const attrs = `id="${idA}" data-key="${esc(f.key)}"${max ? ` maxlength="${max}"` : ""}${f.required ? " required" : ""}`;
      const input = f.type === "textarea" || f.multiline ? `<textarea ${attrs}>${esc(v)}</textarea>` : `<input type="text" ${attrs} value="${esc(v)}" />`;
      if (!max) return `<div class="f">${lab}${input}</div>`;
      const left = max - chars(v);
      return `<div class="f">${lab}<div class="rv">${input}<output data-left-for="${idA}" title="Characters left" aria-label="${left} characters left"${left <= 3 ? ' style="color:#f0d35a"' : ""}>${left}</output></div></div>`;
    }).join("");
    const aspectRow = `<div class="f"><label for="tpl__aspect">Format</label><select id="tpl__aspect">${aspects.map((a) => `<option value="${esc(a)}"${a === d.aspect ? " selected" : ""}>${esc(ASPECT_NAMES[a] || a)}</option>`).join("")}</select></div>`;
    el.innerHTML = head +
      `<p class="insp-note">${esc(S.tpl.name || S.tpl.id || "")}${S.tpl.duration ? ` · ${esc(S.tpl.duration)} s` : ""}.${tplFields().some((f) => f.type !== "color" && Number(f.max)) ? " Numbers show characters left." : ""}</p>` +
      rows + aspectRow +
      `<div class="insp-actions"><button class="sbtn go" id="tplRender" title="Render the template again with this text (local, no Claude usage)">Re-render template</button></div>` +
      `<p class="insp-note" id="tplMsg" role="status" style="padding-top:0;padding-bottom:0"></p>` +
      `<p class="insp-note">Renders on this computer, no Claude usage. Keeps your music, sound effects, text, graphics and look; replaces the template clips on the VIDEO track and the frame size.</p>`;
    el.querySelectorAll("[data-key]").forEach((inp) => inp.addEventListener("input", () => {
      d.props[inp.dataset.key] = inp.value;
      const out = el.querySelector(`[data-left-for="${inp.id}"]`);
      if (!out) return;
      const left = Number(inp.getAttribute("maxlength")) - chars(inp.value);
      out.textContent = left;
      out.setAttribute("aria-label", `${left} characters left`);
      out.style.color = left <= 3 ? "#f0d35a" : "";
    }));
    el.querySelector("#tpl__aspect").addEventListener("change", (e) => (d.aspect = e.target.value));
    const btn = el.querySelector("#tplRender");
    btn.disabled = isBusy();
    btn.addEventListener("click", rerenderTemplate);
  }

  async function rerenderTemplate() {
    const say = (t, bad) => { const m = $("#tplMsg"); if (m) { m.textContent = t; m.style.color = bad ? "#ff8a80" : ""; } };
    const d = S.tplDraft;
    if (!S.tpl || !d) return;
    for (const f of tplFields()) {
      if (f.type === "color") continue;
      const v = String(d.props[f.key] ?? "").trim();
      const name = f.label || f.key;
      if (f.required && !v) return say(`${name} is required.`, true);
      if (Number(f.max) && chars(v) > Number(f.max)) return say(`${name} is too long - ${f.max} characters at most.`, true);
    }
    const btn = $("#tplRender");
    if (btn) btn.disabled = true;
    await save(); // keep the user's timeline edits before the render reads the plan
    if (S.dirty) {
      say("Your timeline edits could not be saved, so nothing was re-rendered. Try again.", true);
      if (btn) btn.disabled = isBusy();
      return;
    }
    try {
      S.tplSent = JSON.stringify(d);
      // only the template's fields; the format goes as aspect (the server copies it into props.aspect)
      const props = Object.fromEntries(tplFields().map((f) => [f.key, d.props[f.key] ?? ""]));
      await api(`/api/jobs/${id}/template-render`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ props, aspect: d.aspect }) });
      say("Re-rendering the template…");
      log("re-rendering the template (local, no Claude)…");
    } catch (e) {
      S.tplSent = null;
      say(e.message, true);
      log(e.message, "er");
      const b = $("#tplRender");
      if (b) b.disabled = isBusy();
    }
  }

  let peaksTimer = null;
  const loadPeaksSoon = () => { clearTimeout(peaksTimer); peaksTimer = setTimeout(loadPeaks, 600); };

  function act(a) {
    const s = selected();
    if (a === "cu-all") {
      const n = cuItems().length;
      const cut = acceptAllCleanup();
      S.sel = null;
      commit(`accepted ${n} clean-up cut${n === 1 ? "" : "s"}`);
      log(`clean-up: ${n} proposal${n === 1 ? "" : "s"} accepted, ${cut.toFixed(2)} s removed - Update preview to hear it`, "me");
      const midway = (S.cleanup?.clips || []).flatMap((c) => c.if_all_accepted?.check?.words_cut_midway || []);
      if (midway.length) log(`check these words at the cuts: ${midway.join(", ")}`, "er");
      return renderInspector();
    }
    if (a === "cu-run") return runCleanup();
    if (!s) return;
    if (a === "del") return deleteSelected();
    if (a === "cu-accept" && s.kind === "cu") {
      const cut = acceptCleanup([s.obj]);
      S.sel = null;
      commit(`accepted clean-up ${s.obj.id}`);
      log(cut > 0 ? `cut ${cut.toFixed(2)} s (${s.obj.label})` : "that part is not on the timeline", "me");
      return renderInspector();
    }
    if (a === "cu-ignore" && s.kind === "cu") { ignoreCleanup(s.obj); S.sel = null; drawLanes(); return renderInspector(); }
    if (a === "vo-del" && s.kind === "vo") { delete S.plan.audio.voiceover; S.sel = null; commit("removed voice-over"); return renderInspector(); }
    if (a === "framing") { S.framing = !S.framing; renderInspector(); return; }
    if (a === "subject" && s.kind === "clip") return findSubject(s.k);
    if (s.kind !== "clip") return;
    const arr = S.plan.clips;
    if (a === "dup") { arr.splice(s.k + 1, 0, clone(s.obj)); S.sel = { key: `clip:${s.k + 1}` }; }
    if (a === "left" && s.k > 0) { [arr[s.k - 1], arr[s.k]] = [arr[s.k], arr[s.k - 1]]; S.sel = { key: `clip:${s.k - 1}` }; }
    if (a === "right" && s.k < arr.length - 1) { [arr[s.k + 1], arr[s.k]] = [arr[s.k], arr[s.k + 1]]; S.sel = { key: `clip:${s.k + 1}` }; }
    commit(`clip ${a}`);
    renderInspector();
  }

  function deleteSelected() {
    const s = selected();
    if (!s || s.kind === "music") return;
    const map = { clip: S.plan.clips, text: S.plan.texts, ov: S.plan.overlays, sfx: S.plan.sfx };
    if (s.kind === "clip" && S.plan.clips.length <= 1) return log("A timeline needs at least one clip.", "er");
    map[s.kind].splice(s.k, 1);
    S.sel = null;
    commit(`deleted ${s.kind}`);
    renderInspector();
  }

  function splitAtPlayhead() {
    const { items } = layout();
    const it = items.find((x) => S.playhead > x.start + 0.05 && S.playhead < x.start + x.dur - 0.05);
    if (!it) return log("Put the playhead inside a clip to split it.", "er");
    const c = S.plan.clips[it.i];
    const off = S.playhead - it.start;
    const a = clone(c), b = clone(c);
    if (isImage(c.src) || (c.in == null && c.duration != null)) { a.duration = r2(off); b.duration = r2(it.dur - off); }
    else { const cut = r2(Number(c.in) + off * (Number(c.speed) || 1)); a.out = cut; b.in = cut; }
    b.transition_in = { type: "cut" };
    delete b.flash;
    S.plan.clips.splice(it.i, 1, a, b);
    S.sel = { key: `clip:${it.i + 1}` };
    commit(`split clip ${it.i + 1}`);
    renderInspector();
  }

  // ---------- deterministic tool actions (never Claude) ----------
  // A long local step (export, lower third, clean-up, find subject): the studio shows it as busy until it returns.
  async function task(label, fn) {
    if (isBusy()) { log("Wait for the current step to finish.", "er"); return null; }
    S.task = label;
    setStatus();
    try { return await fn(); }
    catch (e) { log(e.message, "er"); return null; }
    finally { S.task = null; setStatus(); }
  }

  async function runCleanup() {
    log("looking for pauses, filler words and retakes (local speech recognition, no Claude)…");
    const r = await task("cleanup", () => post(`/api/jobs/${id}/cleanup/run`));
    if (!r) return;
    await loadCleanup();
    const n = cuItems().length;
    log(n ? `clean-up: ${n} proposal${n === 1 ? "" : "s"} - dashed on the VIDEO track. ${WHISPER_NOTE}` : "clean-up: nothing to propose", "me");
    drawLanes(); renderInspector();
  }

  async function findSubject(k) {
    const msg = (t, bad) => { const m = $("#subjMsg"); if (m) { m.textContent = t; m.classList.toggle("bad", !!bad); } };
    msg("Looking for the subject (Apple Vision, local)…");
    const r = await task("find_subject", () => post(`/api/jobs/${id}/subject`, { clip: k }));
    if (!r) return msg("Find subject did not work on this clip (it needs macOS with Apple Vision). Set the framing by hand.", true);
    const c = S.plan.clips[k];
    if (!c || c.src !== r.src) return;
    if (!r.subject) return msg("No subject found: keep the centre or drag the framing.", true);
    if (r.static) { c.focus_x = r.focus_x; c.focus_y = r.focus_y; delete c.focus_path; }
    else { c.focus_path = r.focus_path; delete c.focus_x; delete c.focus_y; }
    c.focus_from = "find_subject";
    commit(`find subject clip ${k + 1}`);
    renderInspector();
    const what = { face: "face", human: "person", saliency: "main subject" }[r.used] || "subject";
    msg(r.static ? `Found the ${what} and framed on it.` : `The ${what} moves: the framing follows it (${r.focus_path.length} points).`);
  }

  // Look picker: named looks (data/looks.json) built into analysis/grade.cube by make_look.py
  async function lookPicker(el) {
    if (!el) return;
    if (!S.looks) { try { S.looks = (await api("/api/looks")).looks || {}; } catch { S.looks = {}; } }
    const g = S.plan.grade || {};
    const cur = g.preset || "";
    const st = g.strength ?? 1;
    el.innerHTML = `<div class="f"><label for="sLook">Look</label><select id="sLook"><option value="">${g.lut && !cur ? "Reference colour match" : "None"}</option>` +
      Object.entries(S.looks).map(([k, v]) => `<option value="${esc(k)}" ${k === cur ? "selected" : ""} title="${esc(v.description || "")}">${esc(v.title || k)}</option>`).join("") + `</select></div>` +
      `<div class="f"><label for="sLookS">Strength</label><div class="rv"><input type="range" id="sLookS" min="0" max="1" step="0.05" value="${st}" ${cur ? "" : "disabled"} /><output>${Number(st).toFixed(2)}</output></div></div>` +
      (cur && S.looks[cur]?.description ? `<p class="insp-note sub">${esc(S.looks[cur].description)}</p>` : "") +
      (cur && S.lookPreview ? `<img class="look-prev" alt="Original (left) and with the look (right)" src="${fileUrl(id, S.lookPreview)}&v=${S.lookAt || 0}" />` : "");
    const sel = el.querySelector("#sLook"), rng = el.querySelector("#sLookS");
    rng.addEventListener("input", () => (rng.nextElementSibling.textContent = Number(rng.value).toFixed(2)));
    const apply = async () => {
      const look = sel.value;
      if (!look) { // no look: back to the reference colour match when the job had one (the server kept a copy), else no LUT
        if (!cur) return;
        const r = await task("look", () => post(`/api/jobs/${id}/look`, { look: "" }));
        if (!r) return renderInspector();
        if (r.grade) S.plan.grade = { ...(S.plan.grade || {}), ...r.grade };
        else delete S.plan.grade;
        if (S.plan.grade) { delete S.plan.grade.preset; delete S.plan.grade.strength; }
        commit(r.restored ? "look: reference match" : "look: none");
        return renderInspector();
      }
      sel.disabled = rng.disabled = true;
      const r = await task("look", () => post(`/api/jobs/${id}/look`, { look, strength: Number(rng.value) }));
      if (r) {
        S.plan.grade = { ...(S.plan.grade || {}), ...r.grade };
        S.plan.look = { ...(S.plan.look || {}), ...(r.look || {}) };
        S.lookPreview = r.preview; S.lookAt = Date.now();
        commit(`look ${look}`);
        log(`look "${S.looks[look]?.title || look}" at ${Math.round(r.grade.strength * 100)}% - it shows in Render final (the rough cut has no grade)`, "me");
      }
      renderInspector();
    };
    sel.addEventListener("change", apply);
    rng.addEventListener("change", apply);
  }

  // Captions: chunks as burned (make_captions.py --list), word fixes (--edit) that keep the other words' timing
  async function loadCaptions() {
    try { S.captions = await api(`/api/jobs/${id}/captions`); S.capError = ""; }
    catch (e) { S.captions = null; S.capError = e.message; }
  }
  function renderCaptions(el) {
    if (!el) return;
    if (!S.plan?.captions?.enabled && !S.captions) { el.innerHTML = ""; return; }
    const c = S.captions;
    if (!c) {
      el.innerHTML = `<p class="insp-note">${esc(S.capError || "Loading captions…")}</p>`;
      if (!S.capError) loadCaptions().then(() => renderCaptions($("#capPanel")));
      return;
    }
    const chk = c.check || {};
    el.innerHTML = `<div class="cap-head"><span>${c.chunks.length} captions${c.edited ? " · edited" : ""}${chk.cps_max ? ` · fastest ${chk.cps_max} cps` : ""}</span>` +
      `${c.srt ? `<a href="${fileUrl(id, c.srt, 1)}">Download .srt</a>` : ""}<button class="lnk" id="capRefresh" type="button">Refresh</button></div>` +
      `<ol class="cap-list">` + c.chunks.map((k, n) => {
        const badges = [k.cps > 20 ? `<span class="bdg bad" title="Reading speed: more than 20 characters per second">${k.cps} cps</span>` : `<span class="bdg">${k.cps} cps</span>`,
          k.flags.includes("low_confidence") ? `<span class="bdg warn" title="The speech recognition was unsure about a word here">unsure</span>` : "",
          k.flags.includes("review_numbers_symbols") ? `<span class="bdg warn" title="Numbers or symbols: check how they are written">check</span>` : ""].join("");
        return `<li data-n="${n}"><button class="cap-t" type="button" data-t="${k.start}" title="Play from here">${fmt(k.start)}</button>${badges}` +
          `<input type="text" value="${esc(k.text)}" aria-label="Caption ${n + 1} text" maxlength="500" /><button class="sbtn cap-save" type="button" hidden>Save</button></li>`;
      }).join("") + `</ol><p class="insp-note sub">Fixes keep the timing of words you did not change. They show in the next Render final.</p>`;
    el.querySelector("#capRefresh").onclick = async () => { await loadCaptions(); renderCaptions($("#capPanel")); };
    el.querySelectorAll(".cap-t").forEach((b) => (b.onclick = () => seek(Number(b.dataset.t))));
    el.querySelectorAll("li").forEach((li) => {
      const k = c.chunks[+li.dataset.n];
      const inp = li.querySelector("input"), sv = li.querySelector(".cap-save");
      inp.addEventListener("input", () => (sv.hidden = inp.value === k.text));
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sv.click(); } });
      sv.onclick = async () => {
        sv.disabled = true;
        try {
          const r = await post(`/api/jobs/${id}/captions/edit`, { from: k.from, to: k.to, text: inp.value.trim() });
          S.captions = { ...S.captions, ...r, srt: S.captions.srt };
          log(`caption fixed: “${inp.value.trim()}” - Render final to burn it in`, "me");
        } catch (e) { log(e.message, "er"); }
        renderCaptions($("#capPanel"));
      };
    });
  }

  async function loadProfile() {
    try { S.profile = (await api(`/api/jobs/${id}/platform`)).profile; } catch { S.profile = null; }
    $("#sGuides").disabled = !S.profile;
    drawOverlay();
  }

  // ---------- sound library (library/sfx, CC0) ----------
  const previewAudio = new Audio();
  async function renderSfxLib() {
    const el = $("#sfxLib");
    if (!el) return;
    if (!S.sfxLib) {
      try { S.sfxLib = await api("/api/sfx-library"); } catch (e) { el.innerHTML = `<p class="insp-note">${esc(e.message)}</p>`; return; }
    }
    const cats = Object.keys(S.sfxLib.categories || {});
    if (!S.sfxCat) S.sfxCat = cats[0] || "";
    const list = (S.sfxLib.sounds || []).filter((x) => x.category === S.sfxCat);
    el.innerHTML = `<select id="sfxCat" aria-label="Sound category">${cats.map((c) => `<option value="${esc(c)}" ${c === S.sfxCat ? "selected" : ""}>${esc(c)} (${(S.sfxLib.sounds || []).filter((x) => x.category === c).length})</option>`).join("")}</select>` +
      `<p class="insp-note sub">${esc(S.sfxLib.categories[S.sfxCat] || "")}</p>` +
      list.map((x) => `<div class="sfx-item"><button class="lnk play" data-play="${esc(x.name)}" aria-label="Listen to ${esc(x.name)}" title="Listen">▶</button>` +
        `<span class="nm" title="${esc(x.what || "")}">${esc(x.name)}</span><span class="meta">${Number(x.duration).toFixed(1)}s</span>` +
        `<button class="lnk" data-sfx="${esc(x.name)}" title="Copy into this edit (rights recorded) and place it at the playhead">+ at playhead</button></div>`).join("");
    el.querySelector("#sfxCat").onchange = (e) => { S.sfxCat = e.target.value; renderSfxLib(); };
    el.querySelectorAll("[data-play]").forEach((b) => (b.onclick = () => { previewAudio.src = `/api/sfx-library/${encodeURIComponent(b.dataset.play)}/audio`; previewAudio.play().catch(() => {}); }));
    el.querySelectorAll("[data-sfx]").forEach((b) => (b.onclick = () => addLibrarySfx(b.dataset.sfx)));
  }
  async function addLibrarySfx(name) {
    if (!S.plan) return log("Wait for the plan before adding sounds.", "er");
    const at = r2(S.playhead);
    try {
      const r = await post(`/api/jobs/${id}/sfx`, { names: [name] });
      const c = r.copied?.[0];
      if (!c) return;
      (S.plan.sfx ||= []).push({ src: c.src, start: at, gain_db: Number.isFinite(c.suggested_gain_db) ? c.suggested_gain_db : -6 });
      S.sel = { key: `sfx:${S.plan.sfx.length - 1}` };
      await loadLib(); renderLib();
      commit(`added sound ${name}`);
      renderInspector();
    } catch (e) { log(e.message, "er"); }
  }

  // ---------- small forms in a dialog (lower third, note) ----------
  function dialog(title, bodyHtml, { ok = "OK", onOk, wide = false } = {}) {
    const d = $("#sDlg");
    d.classList.toggle("wide", wide);
    d.innerHTML = `<form method="dialog" class="dlg-f"><h2 id="sDlgT">${esc(title)}</h2><div class="dlg-b">${bodyHtml}</div>` +
      `<p class="dlg-msg" role="status"></p><div class="dlg-acts"><button class="sbtn" value="cancel" formnovalidate>Close</button>${onOk ? `<button class="sbtn go" value="ok" id="dlgOk">${esc(ok)}</button>` : ""}</div></form>`;
    const say = (t, bad) => { const m = d.querySelector(".dlg-msg"); m.textContent = t || ""; m.classList.toggle("bad", !!bad); };
    // only Close closes: the other buttons in the body (export actions) and Enter in a field must not submit the form
    d.querySelector("form").addEventListener("submit", (e) => { if (e.submitter?.value !== "cancel") e.preventDefault(); });
    if (onOk) d.querySelector("#dlgOk").addEventListener("click", async (e) => {
      e.preventDefault();
      const b = e.currentTarget;
      b.disabled = true;
      try { if ((await onOk(d, say)) !== false) d.close(); } finally { b.disabled = false; }
    });
    if (!d.open) d.showModal();
    return { d, say };
  }

  function lowerThirdDialog() {
    if (!S.plan) return;
    const at = r2(S.playhead);
    dialog("Add lower third", `<p class="insp-note">Your brand's name strap (brand kit fonts and colours), rendered on this computer as a transparent graphic at ${fmt(at)}. Empty fields use the brand kit.</p>` +
      `<label class="dl">Name<input id="ltName" maxlength="32" autocomplete="off" /></label>` +
      `<label class="dl">Role or handle<input id="ltRole" maxlength="48" autocomplete="off" /></label>` +
      `<label class="dl">Seconds<input id="ltSecs" type="number" min="2" max="6" step="0.5" value="4" /></label>`, {
      ok: "Render and add",
      onOk: async (d, say) => {
        say("Rendering the lower third (local, about half a minute)…");
        const props = { name: d.querySelector("#ltName").value.trim(), role: d.querySelector("#ltRole").value.trim() };
        const r = await task("lower_third", () => post(`/api/jobs/${id}/lower-third`, { props, seconds: Number(d.querySelector("#ltSecs").value) }));
        if (!r) { say("The lower third could not be rendered - see the log.", true); return false; }
        const o = { ...r.overlay, start: at, end: r2(at + (Number(r.duration) || Number(r.overlay.end) || 4)) };
        delete o.note;
        (S.plan.overlays ||= []).push(o);
        S.sel = { key: `ov:${S.plan.overlays.length - 1}` };
        await loadLib(); renderLib();
        commit("added lower third");
        renderInspector();
        log("lower third added on the GRAPHICS track - it shows in Render final", "me");
      },
    });
  }

  function noteDialog() {
    const at = r2(S.playhead);
    dialog(`Note at ${fmt(at)}`, `<label class="dl">What should change here?<textarea id="ntText" rows="3" maxlength="1000"></textarea></label>` +
      `<label class="dl">About<select id="ntCat">${["pacing", "hook", "framing", "captions", "audio", "brand", "cta", "message", "other"].map((c) => `<option>${c}</option>`).join("")}</select></label>` +
      `<p class="insp-note sub">Notes are saved with the edit (qc/notes.json); “Re-plan with accepted notes” on the overview uses them.</p>`, {
      ok: "Save note",
      onOk: async (d, say) => {
        const text = d.querySelector("#ntText").value.trim();
        if (!text) { say("Write the note first.", true); return false; }
        try {
          const r = await post(`/api/jobs/${id}/notes`, { text, t_in: at, category: d.querySelector("#ntCat").value });
          S.notes = r.notes || S.notes;
          drawNotes();
          log(`note at ${fmt(at)}: ${text}`, "me");
        } catch (e) { say(e.message, true); return false; }
      },
    });
    setTimeout(() => $("#ntText")?.focus(), 30);
  }

  // Render final blocked by the rights check (409): what is wrong and how to fix it
  function blockedDialog(err) {
    const r = err.body?.rights || {};
    const draft = r.voiceover?.draft && r.ad;
    const items = [];
    if (r.music && !r.music.recorded) items.push(`<li><b>Music</b> ${esc(r.music.file)} has no licence record. Put <code>${esc(String(r.music.file).split("/").pop().replace(/\.[^.]+$/, ""))}.licence.json</code> next to the track (source, licence, allowed uses including ads, proof; see <code>library/music/README.md</code>), or use another track.</li>`);
    else if (r.music && r.ad && !r.music.ads) items.push(`<li><b>Music</b>: its licence does not allow ads. Use another track or a licence that covers ads.</li>`);
    if (draft) items.push(`<li><b>Voice-over</b> is still the generated DRAFT voice. Pick your real recording on the VOICE-OVER lane, or allow the draft voice for this ad below.</li>`);
    const musicBlocks = items.length > (draft ? 1 : 0);
    dialog("Render final is blocked", (items.length ? `<ul class="blk-list">${items.join("")}</ul>` : `<p>${esc(err.message)}</p>`) +
      `<p class="insp-note">This is an ad: it needs rights for everything you can hear. Other warnings do not block.</p>`, {
      ok: draft ? (musicBlocks ? "Allow the draft voice" : "Allow the draft voice and render") : "OK",
      onOk: draft ? async (d, say) => {
        try { await post(`/api/jobs/${id}/allow-draft-voice`, { allow: true }); S.job.options = { ...(S.job.options || {}), allow_draft_voice: true }; }
        catch (e) { say(e.message, true); return false; }
        if (musicBlocks) { log("the draft voice may go out in this ad; the music still needs its licence record", "me"); return; }
        render("all");
      } : async () => {},
    });
  }

  // ---------- Export dialog: versions, cover, A/B variants, pre-publish checklist, hand-off (all local tools) ----------
  async function exportDialog() {
    if (!S.plan) return;
    await save();
    if (!S.platforms) { try { S.platforms = await api("/api/platforms"); } catch { S.platforms = { profiles: {} }; } }
    const { d } = dialog("Export", `<div id="exBody"><p class="insp-note">Loading…</p></div>`, { wide: true });
    d.querySelector("form").classList.add("ex-form");
    await drawExport();
  }
  async function drawExport(msg) {
    const body = $("#exBody");
    if (!body) return;
    let st = {};
    try { st = await api(`/api/jobs/${id}/export`); } catch (e) { body.innerHTML = `<p class="dlg-msg bad">${esc(e.message)}</p>`; return; }
    const profs = Object.entries(S.platforms?.profiles || {});
    const vers = S.plan.versions || [];
    const busy = isBusy();
    const dis = busy ? "disabled" : "";
    const ck = st.checklist;
    const order = { blocked: 0, warn: 1, todo: 2, ok: 3 };
    const ckItems = ck ? [...ck.items].sort((a, b) => order[a.status] - order[b.status]) : [];
    const tag = (i) => i.id === "consent" ? `<span class="bdg">reminder</span>` : i.status === "blocked" ? `<span class="bdg bad">BLOCKED</span>` : i.status === "warn" ? `<span class="bdg warn">check</span>` : i.status === "ok" ? `<span class="bdg ok">ok</span>` : `<span class="bdg">to do</span>`;
    body.innerHTML = (msg ? `<p class="dlg-msg ${msg.bad ? "bad" : ""}">${esc(msg.text)}</p>` : "") +
      `<section class="ex-sec"><h3>Before you publish</h3>` +
      (ck ? `<p class="ex-status ${ck.status}">${ck.status === "blocked" ? "Blocked: fix the BLOCKED items first." : "Ready, with reminders."} <span class="insp-note">(${esc(ck.platform)}${ck.ad ? ", ad" : ""}, checked ${esc(String(ck.created || "").replace("T", " "))})</span></p>` +
        `<ul class="ck-list">${ckItems.map((i) => `<li class="${i.status}">${tag(i)}<span>${esc(i.text)}</span></li>`).join("")}</ul>` : `<p class="insp-note">Rights, consent, labels, captions and QC in one list. Consent is a reminder; an ad without rights for its music or with the draft voice is blocked.</p>`) +
      `<div class="insp-actions"><button class="sbtn go" data-ex="check" ${dis}>${ck ? "Check again" : "Run the checklist"}</button></div></section>` +
      `<section class="ex-sec"><h3>Platform versions</h3><p class="insp-note">Extra renders of this edit for other formats: each gets its frame size, the platform's safe zone and captions re-wrapped from the same words.</p>` +
      `<div class="ver-rows">${vers.map((v, n) => `<div class="ver-row" data-n="${n}"><input aria-label="Version name" value="${esc(v.name || "")}" data-k="name" maxlength="40" />` +
        `<select aria-label="Platform" data-k="platform">${profs.map(([k, p]) => `<option value="${esc(k)}" ${k === v.platform ? "selected" : ""}>${esc(p.label || k)}</option>`).join("")}</select>` +
        `<select aria-label="Format" data-k="aspect">${ASPECTS.map(([k, l]) => `<option value="${k}" ${k === v.aspect ? "selected" : ""}>${l}</option>`).join("")}</select>` +
        `<button class="lnk" data-rm="${n}" aria-label="Remove version ${esc(v.name || n + 1)}">Remove</button></div>`).join("")}</div>` +
      `<div class="insp-actions"><button class="sbtn" data-ex="addver">+ Add version</button><button class="sbtn go" data-ex="versions" ${vers.length ? dis : "disabled"}>Export versions</button></div>` +
      (st.versions?.length ? `<ul class="ex-files">${st.versions.map((f) => `<li><a href="${fileUrl(id, f, 1)}">${esc(f.replace("output/versions/", ""))}</a></li>`).join("")}</ul>` : "") + `</section>` +
      `<section class="ex-sec"><h3>Cover frame</h3>` +
      (st.final ? `<div class="cover-pick"><video id="cvVid" muted playsinline preload="auto" src="${fileUrl(id, st.final)}&v=${S.job?.updatedAt || ""}"></video>` +
        `<div><input type="range" id="cvT" min="0" max="1" step="0.01" value="${st.cover?.t ?? 0.5}" aria-label="Cover time" /><output id="cvO">${fmt(st.cover?.t ?? 0.5)}</output>` +
        `<div class="insp-actions"><button class="sbtn go" data-ex="cover" ${dis}>Use this frame</button><button class="sbtn" data-ex="cover-auto" ${dis} title="0.5 s into the hook text">Pick for me</button></div>` +
        (st.cover ? `<img class="cover-img" alt="Current cover" src="${fileUrl(id, st.cover.file)}&v=${Date.now()}" /><a href="${fileUrl(id, st.cover.file, 1)}">Download cover.jpg</a>` : "") + `</div></div>`
        : `<p class="insp-note">Render final first: the cover is a frame of the final video.</p>`) + `</section>` +
      `<section class="ex-sec"><h3>A/B variants</h3><p class="insp-note">A copy of this edit with exactly one thing changed, to test which works better.</p>` +
      `<div class="var-form"><select id="vaG" aria-label="What changes">${VARIANT_GROUPS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>` +
      `<input id="vaV" placeholder="New hook text" aria-label="New value" /><input id="vaN" placeholder="name, e.g. hook-b" aria-label="Variant name" maxlength="40" />` +
      `<label class="chk"><input type="checkbox" id="vaR" /> render it</label><button class="sbtn go" data-ex="variant" ${dis}>Make variant</button></div>` +
      (st.variants?.length ? `<ul class="ex-files">${st.variants.map((v) => { const f = st.variant_files.find((x) => x.endsWith(`/${v.name}.mp4`)); return `<li><b>${esc(v.name)}</b>: ${esc(v.changed)} → ${esc(typeof v.to === "string" ? v.to : JSON.stringify(v.to))}${f ? ` · <a href="${fileUrl(id, f, 1)}">video</a>` : ""}</li>`; }).join("")}</ul>` : "") + `</section>` +
      `<section class="ex-sec"><h3>Hand-off to another editor</h3><p class="insp-note">OpenTimelineIO, EDL and Final Cut XML with your media, for Resolve or Premiere.</p>` +
      `<div class="insp-actions"><button class="sbtn" data-ex="handoff" ${dis}>Export for editor</button></div><div id="hoOut">${st.handoff ? `<p class="insp-note">Last hand-off: <code>output/handoff/</code> · <a href="${fileUrl(id, st.handoff)}" target="_blank" rel="noopener">README.txt</a></p>` : ""}</div></section>`;
    // versions rows
    body.querySelectorAll(".ver-row [data-k]").forEach((el) => el.addEventListener("change", () => {
      const v = S.plan.versions[+el.closest(".ver-row").dataset.n];
      v[el.dataset.k] = el.dataset.k === "name" ? el.value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-") || "version" : el.value;
      commit("export versions");
    }));
    body.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = () => { S.plan.versions.splice(+b.dataset.rm, 1); if (!S.plan.versions.length) delete S.plan.versions; commit("export versions"); drawExport(); }));
    // cover scrubber
    const cv = body.querySelector("#cvVid"), ct = body.querySelector("#cvT");
    if (cv && ct) {
      cv.addEventListener("loadedmetadata", () => { ct.max = Math.max(0.1, cv.duration - 0.05).toFixed(2); cv.currentTime = Number(ct.value); });
      ct.addEventListener("input", () => { cv.currentTime = Number(ct.value); body.querySelector("#cvO").textContent = fmt(Number(ct.value)); });
    }
    const vg = body.querySelector("#vaG"), vv = body.querySelector("#vaV");
    const ph = { hook_text: "New hook text", cta: "New call to action", first_clip: '{"src": "input/b.mp4", "in": 2, "out": 3.5}', cover: "Cover time in seconds, e.g. 1.7" };
    vg.onchange = () => (vv.placeholder = ph[vg.value]);
    body.querySelectorAll("[data-ex]").forEach((b) => (b.onclick = () => exportAction(b.dataset.ex)));
  }
  async function exportAction(what) {
    const body = $("#exBody");
    const run = async (label, fn, okText) => {
      body.querySelectorAll("button").forEach((b) => (b.disabled = true));
      body.insertAdjacentHTML("afterbegin", `<p class="dlg-msg">${esc(label)}…</p>`);
      let res = null, err = null;
      S.task = what; setStatus();
      try { res = await fn(); } catch (e) { err = e; }
      S.task = null; setStatus();
      if (err) log(err.message, "er");
      else if (okText) log(okText(res), "me");
      await drawExport(err ? { text: err.message, bad: true } : okText ? { text: okText(res) } : null);
      return res;
    };
    if (what === "addver") {
      const used = new Set((S.plan.versions || []).map((v) => v.aspect));
      const [aspect] = ASPECTS.find(([k]) => !used.has(k) && k !== (W() > H() ? "16:9" : W() === H() ? "1:1" : "9:16")) || ASPECTS[1];
      (S.plan.versions ||= []).push({ name: aspect === "16:9" ? "landscape" : aspect === "1:1" ? "square" : aspect === "4:5" ? "feed" : "vertical", platform: aspect === "16:9" ? "shorts" : (S.profile?.id || "reels").replace(/_ad$/, ""), aspect });
      commit("export versions");
      return drawExport();
    }
    await save();
    if (what === "check") return run("Checking rights, labels, captions and QC", () => post(`/api/jobs/${id}/export`, { checklist: true }), (r) => `checklist: ${r.result?.checklist?.status}`);
    if (what === "versions") return run("Rendering the versions (local; a few seconds each)", () => post(`/api/jobs/${id}/export`, { versions: true, checklist: true }), (r) => `versions: ${(r.result?.versions || []).filter((v) => v.ok).length} of ${(r.result?.versions || []).length} rendered`);
    if (what === "cover" || what === "cover-auto") {
      const t = what === "cover" ? Number($("#cvT").value) : "auto";
      const r = await run("Taking the cover frame", () => post(`/api/jobs/${id}/export`, { cover: t }), (x) => `cover: ${fmt(x.result?.cover?.t)}`);
      if (r?.result?.cover) { S.plan.cover = { ...(S.plan.cover || {}), t: r.result.cover.t, file: "output/cover.jpg" }; S.snapshot = clone(S.plan); S.mtime = r.plan_mtime || S.mtime; }
      return;
    }
    if (what === "variant") {
      const change = $("#vaG").value, raw = $("#vaV").value.trim(), name = $("#vaN").value.trim() || `${change.replace("_", "-")}-b`;
      if (!raw) return drawExport({ text: "Type the new value first.", bad: true });
      let value = raw;
      if (change === "first_clip") { try { value = JSON.parse(raw); } catch { return drawExport({ text: 'First clip: give JSON like {"src": "input/b.mp4", "in": 2, "out": 3.5}', bad: true }); } }
      if (change === "cover") value = Number(raw);
      return run($("#vaR").checked ? "Making and rendering the variant" : "Making the variant", () => post(`/api/jobs/${id}/variant`, { name, change, value, render: $("#vaR").checked }), (r) => `variant ${r.variant?.name}: ${r.variant?.changed} changed`);
    }
    if (what === "handoff") {
      const r = await run("Writing the hand-off (OTIO, EDL, XML and media)", () => post(`/api/jobs/${id}/handoff`), (x) => `hand-off written to ${x.handoff}`);
      const out = $("#hoOut");
      if (r && out) {
        out.innerHTML = `<p class="insp-note">Folder: <code>${esc(r.handoff)}</code> (in the job folder)</p>` +
          `<p class="insp-note">Files: ${esc((Array.isArray(r.files) ? r.files : Object.values(r.files || {})).map((f) => String(f).split("/").pop()).join(", "))}</p>` +
          (r.readback ? `<p class="insp-note sub">Checked: ${esc(JSON.stringify(r.readback).slice(0, 160))}</p>` : "") +
          `<h4>Does not transfer</h4><ul class="ex-files">${(r.not_transferred || []).map((x) => `<li>${esc(typeof x === "string" ? x : JSON.stringify(x))}</li>`).join("") || "<li>Nothing listed.</li>"}</ul>` +
          ((r.missing_media || []).length ? `<p class="dlg-msg bad">Missing media (the hand-off still completed): ${esc(r.missing_media.join(", "))}</p>` : "");
      }
    }
  }

  // ---------- library ----------
  function renderLib() {
    $("#libCount").textContent = S.lib.length ? `${S.lib.length}` : "";
    $("#libCountF").textContent = S.lib.length ? `(${S.lib.length})` : "";
    $("#libList").innerHTML = S.lib.map((x, n) => {
      const th = x.kind === "video" || x.kind === "image" ? `style="background-image:url('/api/jobs/${id}/thumb?src=${encodeURIComponent(x.path)}&t=0.5')"` : "";
      const icon = x.kind === "audio" ? "♪" : x.kind === "other" ? "?" : "";
      const meta = [x.kind, x.duration ? `${x.duration.toFixed(1)}s` : "", x.width ? `${x.width}×${x.height}` : "", x.graphic ? "graphic" : "", x.sfx ? "sfx" : "", x.voiceover ? (x.draft ? "draft voice" : "voice-over") : ""].filter(Boolean).join(" · ");
      const acts = x.kind === "video" || x.kind === "image"
        ? `<button data-add="clip" data-n="${n}">+ Clip</button><button data-add="ov" data-n="${n}">+ Graphic</button>`
        : x.kind === "audio" ? `<button data-add="sfx" data-n="${n}">+ SFX at playhead</button><button data-add="music" data-n="${n}">Use as music</button><button data-add="vo" data-n="${n}">Use as voice-over</button>` : "";
      return `<div class="lib-item"><div class="th" ${th}>${icon}</div><div><div class="nm" title="${esc(x.name)}">${esc(x.name)}</div><div class="meta">${esc(meta)}</div></div><div class="acts">${acts}</div></div>`;
    }).join("") || `<p class="insp-note">No media yet.</p>`;
    $("#libList").querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => addFromLib(b.dataset.add, S.lib[+b.dataset.n])));
  }

  function addFromLib(kind, x) {
    if (!S.plan) return log("Wait for the plan before adding media.", "er");
    const ph = r2(S.playhead);
    if (kind === "clip") {
      const c = x.kind === "image" ? { src: x.path, duration: 1.5 } : { src: x.path, in: 0, out: r2(Math.min(x.duration || 2, 2)) };
      c.transition_in = { type: "cut" };
      const { items } = layout();
      const after = items.findIndex((it) => ph < it.start + it.dur);
      const at = after < 0 ? S.plan.clips.length : after + 1;
      S.plan.clips.splice(at, 0, c);
      S.sel = { key: `clip:${at}` };
    } else if (kind === "ov") {
      (S.plan.overlays ||= []).push({ src: x.path, start: ph, end: r2(ph + Math.min(x.duration || 2, 3)), x: 0.5, y: 0.5, width: 0.6 });
      S.sel = { key: `ov:${S.plan.overlays.length - 1}` };
    } else if (kind === "sfx") {
      (S.plan.sfx ||= []).push({ src: x.path, start: ph, gain_db: -6 });
      S.sel = { key: `sfx:${S.plan.sfx.length - 1}` };
    } else if (kind === "music") {
      S.plan.audio = { ...(S.plan.audio || {}), music: x.path, music_start: 0 };
      S.sel = { key: "music" };
      loadPeaksSoon();
    } else if (kind === "vo") { // a recording (or the draft file itself, which stays a draft)
      const prev = S.plan.audio?.voiceover || {};
      S.plan.audio = { ...(S.plan.audio || {}), voiceover: { start: prev.start ?? 0, gain_db: prev.gain_db ?? 0, src: x.path, draft: !!x.draft } };
      S.sel = { key: "vo" };
    }
    commit(`added ${kind}`);
    renderInspector();
  }

  $("#libUpload").addEventListener("change", async (e) => {
    const fd = new FormData();
    for (const f of e.target.files) fd.append("files", f);
    if (!e.target.files.length) return;
    log(`uploading ${e.target.files.length} file(s)…`);
    try {
      await api(`/api/jobs/${id}/library`, { method: "POST", body: fd });
      await loadLib();
      renderLib();
      log("added to library");
    } catch (err) { log(err.message, "er"); }
    e.target.value = "";
  });

  // ---------- timeline interaction ----------
  const lanesEl = $("#tlLanes");
  const scrollEl = $("#tlScroll");
  const timeAt = (clientX) => (clientX - lanesEl.getBoundingClientRect().left) / S.pps;

  function snapTargets(excludeKey) {
    const pts = [0, S.playhead];
    const { items } = layout();
    items.forEach((it) => pts.push(it.start, it.start + it.dur));
    if (S.snap) (S.beats.beats || []).forEach((b) => pts.push(b));
    (S.plan.texts || []).forEach((t, k) => excludeKey !== `text:${k}` && pts.push(Number(t.start), Number(t.end)));
    (S.plan.overlays || []).forEach((o, k) => excludeKey !== `ov:${k}` && pts.push(Number(o.start), Number(o.end)));
    return pts;
  }
  function snapT(t, excludeKey) {
    const tol = 7 / S.pps;
    let best = t, bd = tol;
    for (const p of snapTargets(excludeKey)) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
    const line = $(".snapline") || Object.assign(document.createElement("div"), { className: "snapline" });
    if (best !== t) { line.style.left = `${best * S.pps}px`; lanesEl.append(line); } else line.remove();
    return best;
  }

  lanesEl.addEventListener("pointerdown", (e) => {
    const blk = e.target.closest(".blk");
    if (e.target.closest("#tlRuler") || (!blk && e.target.closest(".lane"))) {
      // scrub
      const move = (ev) => seek(timeAt(ev.clientX));
      move(e);
      if (!blk) select(null);
      const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      return;
    }
    if (!blk) return;
    const key = blk.dataset.key;
    select(key);
    const s = selected();
    if (!s || s.kind === "music" || s.kind === "cu") return;
    const mode = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : "move";
    if (["fx", "zoom", "flash", "jl", "badge", "cu"].some((c) => blk.classList.contains(c))) return;
    const startX = e.clientX;
    const base = clone(S.plan);
    const before = clone(S.plan);
    const { items } = layout();
    let moved = false;
    const onMove = (ev) => {
      const dt = (ev.clientX - startX) / S.pps;
      if (!moved && Math.abs(ev.clientX - startX) < 3) return;
      moved = true;
      S.plan = clone(base);
      const obj = selectedFrom(S.plan, key);
      if (s.kind === "clip") {
        const it = items[s.k];
        const c = obj;
        const sp = Number(c.speed) || 1;
        const img = isImage(c.src) || (c.in == null && c.duration != null);
        const srcDur = srcInfo(c.src).duration || 1e9;
        if (mode === "r") {
          let end = snapT(it.start + it.dur + dt, key);
          const nd = Math.max(0.1, end - it.start);
          if (img) c.duration = r2(nd); else c.out = r2(Math.min(srcDur, Number(c.in) + nd * sp));
        } else if (mode === "l") {
          if (img) c.duration = r2(Math.max(0.1, it.dur - dt));
          else c.in = r2(Math.max(0, Math.min(Number(c.out) - 0.1 * sp, Number(c.in) + dt * sp)));
        } else {
          const center = it.start + it.dur / 2 + dt;
          const others = items.filter((x) => x.i !== s.k);
          let idx = others.filter((x) => x.start + x.dur / 2 < center).length;
          const arr = S.plan.clips;
          const [m] = arr.splice(s.k, 1);
          arr.splice(idx, 0, m);
          S.sel = { key: `clip:${idx}` };
        }
      } else if (s.kind === "vo") {
        const v = S.plan.audio.voiceover;
        v.start = r2(Math.max(0, snapT(Number(base.audio.voiceover.start || 0) + dt, key)));
      } else {
        const st0 = Number(selectedFrom(base, key).start || 0);
        const en0 = Number(selectedFrom(base, key).end ?? st0 + 1);
        if (mode === "move" || s.kind === "sfx") {
          let ns = Math.max(0, st0 + dt);
          const snapped = snapT(ns, key);
          ns = snapped;
          obj.start = r2(ns);
          if (obj.end != null || s.kind !== "sfx") obj.end = r2(ns + (en0 - st0));
          if (s.kind === "sfx") delete obj.end;
        } else if (mode === "l") obj.start = r2(Math.min(en0 - 0.1, Math.max(0, snapT(st0 + dt, key))));
        else obj.end = r2(Math.max(st0 + 0.1, snapT(en0 + dt, key)));
      }
      drawLanes();
      drawOverlay();
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      $(".snapline")?.remove();
      if (moved) {
        S.snapshot = before;
        commit(`${mode === "move" ? "moved" : "trimmed"} ${s.kind}`);
        renderInspector();
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  function selectedFrom(plan, key) {
    const [kind, k] = key.split(":");
    const map = { clip: plan.clips, text: plan.texts, ov: plan.overlays, sfx: plan.sfx };
    return map[kind]?.[+k];
  }

  // resize timeline height
  $("#tlResize").addEventListener("pointerdown", (e) => {
    const y0 = e.clientY, h0 = S.timelineH;
    const mv = (ev) => { S.timelineH = Math.max(180, Math.min(window.innerHeight - 260, h0 - (ev.clientY - y0))); main.querySelector(".studio").style.setProperty("--tl-h", `${S.timelineH}px`); };
    const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  });

  $("#tZoom").addEventListener("input", (e) => { S.pps = Number(e.target.value); drawLanes(); });
  $("#tSnap").addEventListener("change", (e) => (S.snap = e.target.checked));
  $("#tSplit").onclick = splitAtPlayhead;
  $("#tDel").onclick = deleteSelected;
  $("#tAddText").onclick = () => {
    if (!S.plan) return;
    // no y: the renderer puts it at the platform profile's text height (inside the safe zone)
    (S.plan.texts ||= []).push({ text: "Your text", start: r2(S.playhead), end: r2(S.playhead + 1.5), size: Math.round(H() * 0.05) });
    S.sel = { key: `text:${S.plan.texts.length - 1}` };
    commit("added text");
    renderInspector();
    $("#sInsp textarea")?.select();
  };
  $("#sUndo").onclick = undo;
  $("#sRedo").onclick = redo;
  $("#sBack").onclick = () => (location.hash = `#/job/${id}`);
  const setView = (v) => {
    S.view = v;
    $("#vRough").setAttribute("aria-pressed", String(v === "rough"));
    $("#vFinal").setAttribute("aria-pressed", String(v === "final"));
    setVideoSource();
    updateStaleBadge();
  };
  $("#vRough").onclick = () => setView("rough");
  $("#vFinal").onclick = () => setView("final");

  async function render(kind) {
    await save();
    try {
      const r = await fetch(`/api/jobs/${id}/render`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        const err = Object.assign(new Error(body.error || `${r.status} ${r.statusText}`), { body });
        if (body.blocked) { log(`Render final blocked: ${body.error}`, "er"); return blockedDialog(err); }
        throw err;
      }
      log(kind === "all" ? "rendering final…" : "assembling preview…");
      for (const w of body.warnings || []) log(`rights: ${w}`, "er");
    } catch (e) { log(e.message, "er"); }
  }
  $("#sPreview").onclick = () => render("preview");
  $("#sFinal").onclick = () => render("all");
  $("#sExportBtn").onclick = exportDialog;
  $("#tLower").onclick = lowerThirdDialog;
  $("#tNote").onclick = noteDialog;
  $("#tCleanup").onclick = () => { S.sel = null; select(null); setFold("insp", true); $("#sInsp").querySelector('[data-act="cu-run"]')?.scrollIntoView({ block: "center" }); };
  $("#sGuides").onclick = () => { S.guides = !S.guides; $("#sGuides").setAttribute("aria-pressed", String(S.guides)); drawGuide(); };
  // phone: library and inspector fold open/closed (desktop ignores it)
  function setFold(which, open) {
    const btn = main.querySelector(`.s-fold[data-fold="${which}"]`);
    if (!btn) return;
    btn.setAttribute("aria-expanded", String(open));
    btn.parentElement.classList.toggle("folded", !open);
  }
  main.querySelectorAll(".s-fold").forEach((b) => (b.onclick = () => setFold(b.dataset.fold, b.getAttribute("aria-expanded") !== "true")));
  setFold("lib", false);

  $("#sAsk").addEventListener("submit", async (e) => {
    e.preventDefault();
    const inp = $("#sAskIn");
    const msg = inp.value.trim();
    if (!msg) return;
    await save();
    try {
      await api(`/api/jobs/${id}/ask`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: msg }) });
      inp.value = "";
    } catch (err) { log(err.message, "er"); }
  });

  // keyboard
  const onKey = (e) => {
    if (!document.body.contains(main.querySelector(".studio"))) return;
    if (e.target.closest("input,textarea,select") || $("#sDlg")?.open) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelected(); }
    else if (e.key.toLowerCase() === "s" && !mod) splitAtPlayhead();
    else if (e.key.toLowerCase() === "s" && mod) { e.preventDefault(); save(); }
    else if (e.key.toLowerCase() === "z" && mod) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (e.key === "ArrowLeft") seek(S.playhead - (e.shiftKey ? 1 : 1 / fps()));
    else if (e.key === "ArrowRight") seek(S.playhead + (e.shiftKey ? 1 : 1 / fps()));
    else if (e.key === "+" || e.key === "=") { S.pps = Math.min(400, S.pps * 1.25); $("#tZoom").value = S.pps; drawLanes(); }
    else if (e.key === "-") { S.pps = Math.max(20, S.pps / 1.25); $("#tZoom").value = S.pps; drawLanes(); }
  };
  document.addEventListener("keydown", onKey);
  const onResize = () => drawLanes();
  window.addEventListener("resize", onResize);

  // ---------- status + live events ----------
  function setStatus() {
    const st = $("#sStatus");
    const busy = isBusy();
    const names = { render_preview: "Assembling preview", render_final: "Rendering final", studio_ask: "Claude is editing", prepare: "Measuring", analyze: "Reading style", plan: "Planning", render: "Rendering", review: "Checking",
      render_template: "Rendering template", template_render: "Re-rendering template", cleanup: "Finding pauses", find_subject: "Finding the subject", look: "Building the look",
      lower_third: "Rendering lower third", export: "Exporting", versions: "Rendering versions", check: "Checking", cover: "Taking the cover", "cover-auto": "Taking the cover", variant: "Making variant", handoff: "Writing hand-off" };
    const stage = S.task || S.job.stage;
    st.textContent = busy ? (names[stage] || "Working") + "…" : S.job.status === "done" ? "Final rendered" : S.job.status === "awaiting_approval" ? "Editing" : S.job.status;
    st.className = `s-pill${busy ? " busy" : ""}`;
    for (const b of ["#sPreview", "#sFinal", "#sAskBtn", "#tLower"]) $(b).disabled = busy || !S.plan;
    $("#sExportBtn").disabled = !S.plan;
    const tb = $("#tplRender");
    if (tb) tb.disabled = busy;
    $("#sName").textContent = S.job.title;
  }

  function onEvent(ev) {
    if (ev.type === "job") {
      const was = S.job?.status;
      S.job = ev.job;
      if (ev.job.status === "running") S.workStage = ev.job.stage;
      setStatus();
      setVideoSource();
      if (["running", "queued"].includes(was) && !["running", "queued"].includes(ev.job.status)) refreshAfterWork(S.workStage);
      return;
    }
    if (ev.type === "studio_done" && ev.stage === "template_render") {
      // Adopt the saved props (server-normalised) unless the user typed more while it rendered.
      if (S.tplDraft && S.tplSent === JSON.stringify(S.tplDraft)) resetTplDraft();
      S.tplSent = null;
      log("template re-rendered", "me");
      tplSection($("#sTpl"));
      return;
    }
    if (ev.type === "progress") return logProgress(ev);
    if (ev.type === "text") log(`${ev.who && ev.who !== "main" ? `[${ev.who}] ` : ""}${ev.text}`, "cl");
    else if (ev.type === "tool") log(`${ev.who && ev.who !== "main" ? `[${ev.who}] ` : ""}${ev.name} ${ev.detail || ""}`, "tl");
    else if (ev.type === "error" || ev.type === "tool_error" || ev.type === "denied") log(ev.text || ev.reason, "er");
    else if (ev.type === "stage") log(`▸ ${ev.stage}`);
    else if (ev.type === "result") log(`done ${ev.cost_usd != null ? `($${Number(ev.cost_usd).toFixed(3)})` : ""}`);
    else if (ev.type === "info" && !ev.text.startsWith("You: ")) log(ev.text);
    else if (ev.type === "info") log(ev.text, "me");
  }

  async function refreshAfterWork(stage) {
    const d = await api(`/api/jobs/${id}/plan`);
    const planChanged = d.mtime && d.mtime !== S.mtime;
    const fromTemplate = ["template_render", "render_template"].includes(stage);
    S.assembledAt = d.assembled;
    if (planChanged && S.dirty && fromTemplate) {
      // the template render rewrote the clips and frame size; edits made meanwhile stay reachable through Undo
      clearTimeout(saveTimer);
      S.dirty = false;
      setSaveLabel("Saved");
    }
    if (planChanged && !S.dirty) {
      const hadPlan = !!S.plan;
      if (hadPlan) {
        const prev = clone(S.plan);
        // the template video was replaced in place, so an Undo keeps the new frame size that fits it
        if (fromTemplate && prev.output && d.plan?.output) {
          for (const k of ["width", "height"]) if (d.plan.output[k] != null) prev.output[k] = d.plan.output[k];
        }
        S.undo.push(prev);
        if (S.undo.length > 100) S.undo.shift();
      }
      S.plan = d.plan; S.mtime = d.mtime; S.snapshot = clone(S.plan);
      if (!hadPlan) log(fromTemplate ? "timeline ready - the template has rendered" : "timeline ready", "me");
      else if (fromTemplate) log("timeline updated from the template - Undo brings back your earlier timeline edits, not the old template text (change that with Re-render template)", "me");
      else log("timeline updated by Claude - Undo restores your previous version", "me");
    }
    S.finish = d.finish || null;
    if (stage === "render_final" || stage === "cleanup") { S.captions = null; S.capError = ""; }
    if (stage === "cleanup") await loadCleanup();
    video.dataset.src = "";
    await loadLib();
    renderLib();
    setVideoSource();
    await loadPeaks();
    renderInspector();
    drawAll();
  }

  // ---------- boot ----------
  try {
    [S.job] = await Promise.all([api(`/api/jobs/${id}`), loadPlan(), loadLib()]);
  } catch (e) {
    main.innerHTML = `<section class="page"><p class="form-error">${esc(e.message)}</p></section>`;
    document.body.classList.remove("studio-on");
    return () => {};
  }
  if (isTpl()) resetTplDraft();
  if (window.matchMedia("(max-width: 760px)").matches) setFold("insp", false);
  setStatus();
  renderLib();
  renderInspector();
  setVideoSource();
  if (S.plan) drawAll();
  loadPeaks();
  renderSfxLib();
  Promise.all([loadProfile(), loadCleanup(), loadNotes()]).then(() => { if (S.plan) { drawAll(); renderInspector(); } });
  if (isTpl()) loadTemplate();
  for (const m of S.chat || []) log(m.role === "user" ? `You: ${m.text}` : m.text, m.role === "user" ? "me" : "cl");
  if (!S.plan) log(isTpl() ? "No timeline yet - it appears here as soon as the template has rendered." : "No timeline yet - it appears here as soon as Claude finishes the plan stage.");
  S.es = new EventSource(`/api/jobs/${id}/events`);
  let replay = true;
  setTimeout(() => (replay = false), 400);
  S.es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (replay && ev.type !== "job") return; // skip history replay in the studio log
    onEvent(ev);
    if (ev.type === "job" && !S.plan && ev.job.artifacts?.edit_plan) loadPlan().then(() => { renderInspector(); drawAll(); setVideoSource(); loadPeaks(); });
  };

  // cleanup when leaving the studio
  return () => {
    S.es?.close();
    cancelAnimationFrame(S.raf);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", onResize);
    video.pause();
    if (S.dirty) save();
    document.body.classList.remove("studio-on");
  };
}

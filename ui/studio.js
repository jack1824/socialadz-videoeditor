// StyleForge Studio - multi-track timeline over plan/edit_plan.json.
// Edits here change the plan; "Update preview" re-assembles a rough cut locally (no tokens);
// "Ask Claude" sends an instruction to the agents; "Render final" runs the full render.

const XFADES = ["cut", "fade", "fadeblack", "fadewhite", "dissolve", "smoothleft", "smoothright", "smoothup", "smoothdown", "slideleft", "slideright",
  "slideup", "slidedown", "wipeleft", "wiperight", "zoomin", "circleopen", "circleclose", "radial", "hblur", "pixelize", "squeezeh", "squeezev",
  "coverleft", "coverright", "revealleft", "revealright"];
const LANES = [
  ["video", "VIDEO"], ["fx", "EFFECTS"], ["text", "TEXT"], ["gfx", "GRAPHICS"], ["sfx", "SFX"], ["music", "MUSIC"], ["voice", "CLIP AUDIO"],
];
const ROW = 34;

export async function showStudio(id, { api, esc, fileUrl }) {
  document.body.classList.add("studio-on");
  const main = document.querySelector("#main");
  const S = {
    id, job: null, plan: null, mtime: 0, assembledAt: 0, lib: [], libInfo: {}, sel: null,
    pps: 90, snap: true, undo: [], redo: [], dirty: false, saving: false, playhead: 0,
    peaks: { voice: null, music: null }, beats: { beats: [], bars: [] }, view: "rough", es: null, raf: 0, timelineH: 330,
    tpl: null, tplError: "", tplDraft: null, tplSent: null, workStage: null, // template jobs only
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
  const isBusy = () => ["running", "queued", "created"].includes(S.job?.status);

  // ---------- model helpers ----------
  const clipDur = (c) => (c.duration != null && (c.in == null || c.out == null) ? Number(c.duration) : (Number(c.out) - Number(c.in)) / (Number(c.speed) || 1));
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
      <button class="sbtn" id="sBack" title="Back to the edit overview">← Overview</button>
      <span class="name" id="sName"></span>
      <span class="s-pill" id="sStatus"></span>
      <span class="s-pill warn" id="sStale" hidden>Preview out of date</span>
      <span class="spacer"></span>
      <span class="s-save" id="sSave">Saved</span>
      <button class="sbtn" id="sUndo" title="Undo (Ctrl+Z)">Undo</button>
      <button class="sbtn" id="sRedo" title="Redo (Ctrl+Shift+Z)">Redo</button>
      <button class="sbtn go" id="sPreview" title="Re-assemble the rough cut from the timeline (local, no Claude usage)">Update preview</button>
      <button class="sbtn final" id="sFinal" title="Grade, captions, graphics, music and loudness - the deliverable">Render final</button>
      <a class="sbtn" id="sDownload" hidden>Download</a>
    </header>
    <aside class="s-lib" aria-label="Media library">
      <div class="s-h"><span>Library</span><span id="libCount"></span></div>
      <div id="libList"></div>
      <label class="lib-drop">Add files<input type="file" id="libUpload" multiple accept="video/*,image/*,audio/*" /></label>
    </aside>
    <section class="s-stage">
      <div class="s-screen"><div class="s-frame" id="sFrame">
        <video id="sVideo" playsinline preload="auto"></video>
        <div class="s-ov" id="sOv"></div>
        <div class="s-empty" id="sEmpty" hidden></div>
      </div></div>
      <div class="s-transport">
        <button class="sbtn" id="sPlay" aria-label="Play">Play</button>
        <span class="s-time" id="sTime">00:00.00</span>
        <span class="spacer"></span>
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
    <aside class="s-insp" id="sInsp" aria-label="Inspector"></aside>
    <section class="s-tl" id="sTl">
      <div class="resize" id="tlResize" title="Drag to resize"></div>
      <div class="tl-bar">
        <span class="tc" id="tlTc">00:00.00</span>
        <span id="tlDur" style="color:var(--muted)"></span>
        <span class="spacer"></span>
        <button class="sbtn" id="tAddText" title="Add a text overlay at the playhead">+ Text</button>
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
          <div class="playhead" id="tlPh"></div>
          <div class="tl-end" id="tlEnd"></div>
        </div>
      </div></div>
    </section>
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
      if (c.speed && Number(c.speed) !== 1) block(lanes.fx, { cls: "zoom", start: start + T, dur: Math.min(dur - T, 1.2), key: `clip:${i}`, label: `${c.speed}×`, handles: false });
    });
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
    if (S.peaks.voice) drawWave(lanes.voice, S.peaks.voice, 0, total, getComputedStyle(main.querySelector(".studio")).getPropertyValue("--c-voice"));
    else lanes.voice.innerHTML = `<span style="position:absolute;left:8px;top:9px;color:var(--muted);font-size:11px">Update preview to see the assembled audio</span>`;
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

  function placePlayhead() {
    $("#tlPh").style.left = `${S.playhead * S.pps}px`;
    $("#tlTc").textContent = fmt(S.playhead);
    $("#sTime").textContent = `${fmt(S.playhead)} / ${fmt(S.total || 0)}`;
  }

  function drawOverlay() {
    const ov = $("#sOv");
    if (!ov || !S.plan) return;
    if (S.view === "final") { ov.innerHTML = ""; return; }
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
      parts.push(`<div class="tx" style="top:${(x.y ?? 0.2) * 100}%;font-size:${size}cqh;color:${x.color || "#fff"};${left}${x.box ? "background:#0009;padding:.1em .3em;" : ""}">${esc(x.text)}</div>`);
    });
    ov.innerHTML = parts.join("");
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
    const arr = map[kind];
    return arr && arr[+k] ? { kind, k: +k, obj: arr[+k] } : null;
  }
  function select(key) {
    S.sel = key ? { key } : null;
    drawLanes();
    renderInspector();
    if (window.matchMedia("(max-width: 1100px)").matches) main.querySelector(".studio").classList.toggle("insp-open", !!key);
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
    else if (type === "bool") input = `<input type="checkbox" id="${idA}" ${v ?? ex.def ? "checked" : ""} />`;
    else if (type === "color") input = `<input type="color" id="${idA}" value="${/^#[0-9a-f]{6}$/i.test(v || "") ? v : ex.def || "#ffffff"}" />`;
    else if (type === "select") input = `<select id="${idA}">${ex.options.map((o) => `<option ${String(o) === String(v ?? ex.def) ? "selected" : ""}>${o}</option>`).join("")}</select>`;
    else if (type === "src") input = `<select id="${idA}">${libOptions(ex.kinds, v)}</select>`;
    return `<div class="f" data-path="${path}" data-type="${type}"><label for="${idA}">${label}</label>${input}</div>`;
  }

  function bindFields(root, obj, onChange) {
    root.querySelectorAll(".f").forEach((row) => {
      const path = row.dataset.path, type = row.dataset.type;
      const el = row.querySelector("input,select,textarea");
      const setv = (val) => {
        const ks = path.split(".");
        let o = obj;
        ks.slice(0, -1).forEach((k) => (o = o[k] ||= {}));
        const last = ks[ks.length - 1];
        if (val === "" || val == null) delete o[last];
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
    if (s?.kind === "clip") {
      const c = s.obj; obj = c; label = `clip ${s.k + 1}`;
      const img = isImage(c.src);
      const srcDur = srcInfo(c.src).duration;
      html = `<div class="s-h">Clip ${s.k + 1}<span>${clipDur(c).toFixed(2)}s</span></div>` +
        field(["src", "Source", "src", { kinds: ["video", "image"] }], c) +
        (img ? field(["duration", "Duration", "num", { min: 0.1 }], c) : field(["in", "In (s)", "num", { min: 0, max: srcDur }], c) + field(["out", "Out (s)", "num", { min: 0, max: srcDur }], c) + field(["speed", "Speed", "range", { min: 0.25, max: 4, step: 0.05, def: 1 }], c)) +
        `<div class="insp-sec">Framing</div>` +
        field(["focus_x", "Focus X", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], c) +
        field(["focus_y", "Focus Y", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], c) +
        field(["zoom.from", "Zoom from", "range", { min: 1, max: 1.6, step: 0.01, def: 1 }], c) +
        field(["zoom.to", "Zoom to", "range", { min: 1, max: 1.6, step: 0.01, def: 1 }], c) +
        `<div class="insp-sec">In transition</div>` +
        field(["transition_in.type", "Type", "select", { options: XFADES, def: "cut" }], c) +
        field(["transition_in.dur", "Duration", "range", { min: 0.05, max: 1, step: 0.01, def: 0.25 }], c) +
        field(["flash", "White flash", "bool"], c) +
        `<div class="insp-sec">Audio</div>` + field(["mute", "Mute clip", "bool"], c) + field(["gain_db", "Gain dB", "range", { min: -24, max: 12, step: 0.5, def: 0 }], c) +
        field(["note", "Note", "text"], c) +
        `<div class="insp-actions"><button class="sbtn" data-act="dup">Duplicate</button><button class="sbtn" data-act="left">Move left</button><button class="sbtn" data-act="right">Move right</button><button class="sbtn" data-act="del">Delete</button></div>`;
    } else if (s?.kind === "text") {
      obj = s.obj; label = `text ${s.k + 1}`;
      html = `<div class="s-h">Text ${s.k + 1}</div>` + field(["text", "Text", "area"], obj) + field(["start", "Start", "num"], obj) + field(["end", "End", "num"], obj) +
        field(["y", "Height (0 top)", "range", { min: 0.05, max: 0.95, step: 0.01, def: 0.2 }], obj) + field(["size", "Size px", "num", { step: 1, def: Math.round(H() * 0.045) }], obj) +
        field(["color", "Colour", "color", { def: "#ffffff" }], obj) + field(["stroke", "Outline px", "num", { step: 1, def: 4 }], obj) + field(["box", "Background box", "bool"], obj) + field(["font", "Font", "text"], obj) +
        `<div class="insp-actions"><button class="sbtn" data-act="del">Delete</button></div>`;
    } else if (s?.kind === "ov") {
      obj = s.obj; label = `graphic ${s.k + 1}`;
      html = `<div class="s-h">Graphic ${s.k + 1}</div>` + field(["src", "Source", "src", { kinds: ["video", "image"] }], obj) + field(["start", "Start", "num"], obj) + field(["end", "End", "num"], obj) +
        field(["x", "Centre X", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], obj) + field(["y", "Centre Y", "range", { min: 0, max: 1, step: 0.01, def: 0.5 }], obj) +
        field(["width", "Width", "range", { min: 0.05, max: 1, step: 0.01, def: 1 }], obj) + field(["opacity", "Opacity", "range", { min: 0, max: 1, step: 0.01, def: 1 }], obj) +
        field(["fade", "Fade s", "range", { min: 0, max: 1, step: 0.05, def: 0 }], obj) +
        `<p class="insp-note">Transparent WebM/MOV and PNG keep their alpha. Graphics sit above the colour grade.</p><div class="insp-actions"><button class="sbtn" data-act="del">Delete</button></div>`;
    } else if (s?.kind === "sfx") {
      obj = s.obj; label = `sfx ${s.k + 1}`;
      html = `<div class="s-h">Sound effect ${s.k + 1}</div>` + field(["src", "Source", "src", { kinds: ["audio"] }], obj) + field(["start", "Start", "num"], obj) +
        field(["gain_db", "Gain dB", "range", { min: -30, max: 6, step: 0.5, def: -6 }], obj) + `<div class="insp-actions"><button class="sbtn" data-act="del">Delete</button></div>`;
    } else if (s?.kind === "music") {
      obj = s.obj; label = "music";
      html = `<div class="s-h">Music</div>` + field(["music", "Track", "src", { kinds: ["audio"] }], obj) + field(["music_start", "Start in song (s)", "num", { min: 0 }], obj) +
        field(["music_gain_db", "Music dB", "range", { min: -30, max: 6, step: 0.5, def: -4 }], obj) + field(["keep_clip_audio", "Keep clip audio", "bool", { def: true }], obj) +
        field(["duck_music_under_speech", "Duck under speech", "bool", { def: true }], obj) + field(["fade_out", "Fade out s", "num", { min: 0, def: 0.8 }], obj) +
        `<p class="insp-note">Beat lines on the music lane come from this track at this start point. Snap uses them.</p>`;
    } else {
      obj = S.plan; label = "project";
      const look = (S.plan.look ||= {});
      html = `<div class="s-h">Project</div>` + (isTpl() ? `<div id="sTpl"></div>` : "") +
        field(["output.width", "Width", "num", { step: 2 }], obj) + field(["output.height", "Height", "num", { step: 2 }], obj) + field(["output.fps", "FPS", "num", { step: 1 }], obj) +
        `<div class="insp-sec">Look</div>` + field(["grade.lut", "LUT file", "text"], obj) +
        field(["contrast", "Contrast", "range", { min: 0.6, max: 1.6, step: 0.01, def: 1 }], look) + field(["saturation", "Saturation", "range", { min: 0, max: 2, step: 0.01, def: 1 }], look) +
        field(["brightness", "Brightness", "range", { min: -0.3, max: 0.3, step: 0.01, def: 0 }], look) + field(["vignette", "Vignette", "bool"], look) + field(["grain", "Grain", "range", { min: 0, max: 30, step: 1, def: 0 }], look) +
        `<div class="insp-sec">Captions</div>` + field(["captions.enabled", "Burn captions", "bool"], obj) +
        field(["captions.style.highlight", "Highlight", "color", { def: "#ffe14d" }], obj) + field(["captions.style.y", "Height", "range", { min: 0.1, max: 0.9, step: 0.01, def: 0.72 }], obj) +
        field(["captions.style.max_words", "Words at once", "num", { step: 1, min: 1, max: 8, def: 3 }], obj) + field(["captions.style.uppercase", "Uppercase", "bool", { def: true }], obj) +
        `<div class="insp-sec">Loudness</div>` + field(["audio.target_lufs", "Target LUFS", "num", { step: 0.5, def: -14 }], obj) +
        `<p class="insp-note">Select a block on the timeline to edit it. Space plays, S splits, Delete removes, Ctrl+Z undoes. Captions, the LUT and graphics with motion show in the final render.</p>`;
    }
    box.innerHTML = html;
    bindFields(box, obj, (final) => {
      if (s?.kind === "clip" && obj.transition_in?.type === "cut") delete obj.transition_in.dur;
      if (final) {
        commit(label);
        if (s?.kind === "music" || s?.kind === "clip") loadPeaksSoon();
      } else {
        S.dirty = true; scheduleSave(); drawLanes(); drawOverlay();
      }
    });
    box.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => act(b.dataset.act)));
    if (label === "project" && isTpl()) tplSection($("#sTpl")); // filled after bindFields so its rows stay out of the plan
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
    if (!s) return;
    if (a === "del") return deleteSelected();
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

  // ---------- library ----------
  function renderLib() {
    $("#libCount").textContent = S.lib.length ? `${S.lib.length}` : "";
    $("#libList").innerHTML = S.lib.map((x, n) => {
      const th = x.kind === "video" || x.kind === "image" ? `style="background-image:url('/api/jobs/${id}/thumb?src=${encodeURIComponent(x.path)}&t=0.5')"` : "";
      const icon = x.kind === "audio" ? "♪" : x.kind === "other" ? "?" : "";
      const meta = [x.kind, x.duration ? `${x.duration.toFixed(1)}s` : "", x.width ? `${x.width}×${x.height}` : "", x.graphic ? "graphic" : "", x.sfx ? "sfx" : ""].filter(Boolean).join(" · ");
      const acts = x.kind === "video" || x.kind === "image"
        ? `<button data-add="clip" data-n="${n}">+ Clip</button><button data-add="ov" data-n="${n}">+ Graphic</button>`
        : x.kind === "audio" ? `<button data-add="sfx" data-n="${n}">+ SFX at playhead</button><button data-add="music" data-n="${n}">Use as music</button>` : "";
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
    if (!s || s.kind === "music") return;
    const mode = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : "move";
    if (blk.classList.contains("fx") || blk.classList.contains("zoom") || blk.classList.contains("flash")) return;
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
    (S.plan.texts ||= []).push({ text: "Your text", start: r2(S.playhead), end: r2(S.playhead + 1.5), y: 0.2, size: Math.round(H() * 0.05) });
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
      await api(`/api/jobs/${id}/render`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind }) });
      log(kind === "all" ? "rendering final…" : "assembling preview…");
    } catch (e) { log(e.message, "er"); }
  }
  $("#sPreview").onclick = () => render("preview");
  $("#sFinal").onclick = () => render("all");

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
    if (e.target.closest("input,textarea,select")) return;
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
    const busy = ["running", "queued", "created"].includes(S.job.status);
    const names = { render_preview: "Assembling preview", render_final: "Rendering final", studio_ask: "Claude is editing", prepare: "Measuring", analyze: "Reading style", plan: "Planning", render: "Rendering", review: "Checking",
      render_template: "Rendering template", template_render: "Re-rendering template" };
    st.textContent = busy ? (names[S.job.stage] || "Working") + "…" : S.job.status === "done" ? "Final rendered" : S.job.status === "awaiting_approval" ? "Editing" : S.job.status;
    st.className = `s-pill${busy ? " busy" : ""}`;
    for (const b of ["#sPreview", "#sFinal", "#sAskBtn"]) $(b).disabled = busy || !S.plan;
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
  setStatus();
  renderLib();
  renderInspector();
  setVideoSource();
  if (S.plan) drawAll();
  loadPeaks();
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

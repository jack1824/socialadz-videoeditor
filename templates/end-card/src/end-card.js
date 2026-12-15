// Brand end card: layout, measured text fitting, background and the per-frame render. Deterministic: everything
// visible is a function of timeline time; randomness only from a seeded PRNG; fonts and the logo load from files
// inside the render copy (the renderer copies the brand's files to brand/). No network, no clock, no timers.
(function () {
  "use strict";
  var P = window.__SF_PROPS || {};
  var root = document.getElementById("root");
  var W = Number(root.getAttribute("data-width")) || 1080;
  var H = Number(root.getAttribute("data-height")) || 1920;
  var DUR = Number(root.getAttribute("data-duration")) || 4;
  var U = Math.min(W, H);
  var HEX = /^#([0-9a-f]{6})$/i;
  function col(v, d) { return typeof v === "string" && HEX.test(v.trim()) ? v.trim() : d; }
  function str(v, d) { return typeof v === "string" && v.trim() ? v.trim() : d; }

  var C = {
    accent: col(P.accent, "#E8B85A"),
    primary: col(P.primary, "#13235A"),
    text: col(P.text_color, "#F6E7C6"),
    bg: col(P.background, "#0A1234"),
  };
  var TXT = {
    name: str(P.name, "Your brand"),
    tagline: str(P.tagline, ""),
    cta: str(P.cta, "Follow for more"),
    handle: str(P.handle, ""),
  };
  // safe zone (fractions of the frame): the renderer passes the job's platform profile zone
  var Z0 = P.safe_zone || {};
  function frac(v, d) { v = Number(v); return isFinite(v) && v >= 0 && v < 0.5 ? v : d; }
  var ZF = { top: frac(Z0.top, 0.14), bottom: frac(Z0.bottom, 0.35), left: frac(Z0.left, 0.1), right: frac(Z0.right, 0.1) };
  var Z = { x0: W * ZF.left, y0: H * ZF.top, x1: W * (1 - ZF.right), y1: H * (1 - ZF.bottom) };
  Z.w = Z.x1 - Z.x0;
  Z.h = Z.y1 - Z.y0;
  Z.cx = (Z.x0 + Z.x1) / 2;

  // ------------------------------------------------------------ helpers (deterministic)
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function prog(t, a, b) { return clamp01((t - a) / (b - a)); }
  var ease = {
    p2o: function (x) { return 1 - (1 - x) * (1 - x); },
    p3o: function (x) { return 1 - Math.pow(1 - x, 3); },
    p2i: function (x) { return x * x; },
    p3io: function (x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
    back: function (x) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); },
  };
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rgb(hex) { var n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function rgba(hex, a) { var c = rgb(hex); return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")"; }
  function lum(hex) {
    return rgb(hex).map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); })
      .reduce(function (s, v, i) { return s + v * [0.2126, 0.7152, 0.0722][i]; }, 0);
  }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

  // ------------------------------------------------------------ fonts (files copied by the renderer)
  var FONT = {
    heading: { family: '"SF Brand Heading", Georgia, serif', weight: 600 },
    body: { family: '"SF Brand Body", Helvetica, Arial, sans-serif', weight: 700 },
  };
  var loads = [];
  ["heading", "body"].forEach(function (role) {
    var f = (P.fonts || {})[role];
    if (!f || !f.url) return;
    var alias = role === "heading" ? "SF Brand Heading" : "SF Brand Body";
    FONT[role].weight = Number(f.weight) || FONT[role].weight;
    try {
      var face = new FontFace(alias, 'url("' + f.url + '")', { weight: "100 900", style: "normal" });
      document.fonts.add(face);
      loads.push(face.load().then(function () { return true; }, function () { return false; }));
    } catch (e) { /* the fallback family is used */ }
  });
  function css(role, px) { return FONT[role].weight + " " + px + "px " + FONT[role].family; }

  // ------------------------------------------------------------ measured text fitting
  var mctx = document.createElement("canvas").getContext("2d");
  function unitWidth(text, role, tracking) {  // width at 1 px font size
    mctx.font = css(role, 100);
    return mctx.measureText(text).width / 100 + tracking * Math.max(0, [...text].length - 1);
  }
  // Largest size <= maxPx that fits boxW in 1 line, or 2 balanced lines split at a space when clearly larger.
  // Below minPx it keeps shrinking rather than overflow (the field limits are set so that rarely happens).
  function fit(text, role, o) {
    var tr = o.tracking || 0;
    var w1 = unitWidth(text, role, tr);
    var best = { lines: [text], px: Math.min(o.maxPx, o.boxW / Math.max(w1, 1e-6)), widths: [w1] };
    if ((o.maxLines || 1) >= 2) {
      var words = text.split(" ");
      for (var i = 1; i < words.length; i++) {
        var a = words.slice(0, i).join(" "), b = words.slice(i).join(" ");
        var wa = unitWidth(a, role, tr), wb = unitWidth(b, role, tr);
        var px = Math.min(o.maxPx, o.boxW / Math.max(wa, wb, 1e-6));
        if (px > best.px * 1.18 && (best.lines.length === 1 ? px > best.px * 1.18 : px > best.px)) {
          best = { lines: [a, b], px: px, widths: [wa, wb] };
        }
      }
    }
    best.shrunk = best.px < o.minPx;
    best.px = Math.floor(best.px * 100) / 100;
    best.lineW = Math.max.apply(null, best.widths) * best.px;
    best.h = best.lines.length * best.px * (o.lh || 1.2);
    return best;
  }

  // ------------------------------------------------------------ layout
  var E = {}, G = {}, ready = false, lastT = -1;
  var hasLogo = typeof P.logo === "string" && P.logo !== "";
  var logoImg = null;

  function layout() {
    var maxBox = Math.min(Z.w, 0.92 * U);
    var k = 1, L, i;
    for (i = 0; i < 12; i++) {
      L = {
        mark: { d: 0.17 * U * k },
        name: fit(TXT.name, "heading", { boxW: maxBox, maxPx: 0.1 * U * k, minPx: 0.05 * U * k, maxLines: 2, tracking: 0.04, lh: 1.08 }),
        tag: TXT.tagline ? fit(TXT.tagline, "body", { boxW: maxBox * 0.9, maxPx: 0.04 * U * k, minPx: 0.026 * U * k, maxLines: 2, tracking: 0.01, lh: 1.28 }) : null,
        cta: fit(TXT.cta, "body", { boxW: maxBox * 0.82 - 0.09 * U * k, maxPx: 0.048 * U * k, minPx: 0.03 * U * k, maxLines: 1, tracking: 0.02, lh: 1 }),
        handle: TXT.handle ? fit(TXT.handle, "body", { boxW: maxBox, maxPx: 0.034 * U * k, minPx: 0.022 * U * k, maxLines: 1, tracking: 0.03, lh: 1.2 }) : null,
        gap: { mark: 0.055 * U * k, name: 0.032 * U * k, rule: 0.032 * U * k, tag: 0.06 * U * k, cta: 0.036 * U * k },
      };
      L.cta.padX = 0.045 * U * k;
      L.cta.padY = 0.42 * L.cta.px;
      L.cta.pillW = L.cta.lineW + 2 * L.cta.padX;
      L.cta.pillH = L.cta.px * 1.18 + 2 * L.cta.padY;
      L.ruleH = Math.max(2, Math.round(0.003 * U));
      L.ringPad = 0.014 * U * k;
      var total = (L.mark.d + 2 * L.ringPad) + L.gap.mark + L.name.h + L.gap.name + L.ruleH + (L.tag ? L.gap.rule + L.tag.h : 0) +
        L.gap.tag + L.cta.pillH + (L.handle ? L.gap.cta + L.handle.h : 0);
      L.total = total;
      if (total <= Z.h * 0.96) break;
      k *= 0.93;
    }
    L.k = k;
    var y = Z.y0 + (Z.h - L.total) / 2;
    G.markY = y + L.ringPad;
    y += L.mark.d + 2 * L.ringPad + L.gap.mark;
    G.nameY = y; y += L.name.h + L.gap.name;
    G.ruleY = y; y += L.ruleH;
    if (L.tag) { y += L.gap.rule; G.tagY = y; y += L.tag.h; }
    y += L.gap.tag;
    G.ctaY = y; y += L.cta.pillH;
    if (L.handle) { y += L.gap.cta; G.handleY = y; }
    G.L = L;
    G.maxBox = maxBox;
  }

  function place(el, x, y, w, h) {
    el.style.left = x + "px"; el.style.top = y + "px"; el.style.width = w + "px"; el.style.height = h + "px";
  }
  function setText(el, f, role, color, tracking, lh) {
    el.textContent = f.lines.join("\n");
    el.style.font = css(role, f.px);
    el.style.lineHeight = lh;
    el.style.letterSpacing = tracking + "em";
    el.style.paddingLeft = tracking + "em";  // CSS adds tracking after the last letter too: keep it centred
    el.style.color = color;
  }

  function build() {
    layout();
    var L = G.L;
    ["mark", "name", "rule", "tagline", "cta", "handle"].forEach(function (id) { E[id] = document.getElementById(id); });
    E.markT = document.getElementById("mark-t");
    E.ctaT = document.getElementById("cta-t");
    E.shine = document.getElementById("shine");
    E.ring = document.getElementById("ring");
    E.ringC = document.getElementById("ring-c");
    E.bg = document.getElementById("bg");
    E.bg.width = W; E.bg.height = H;
    E.ctx = E.bg.getContext("2d");
    root.style.background = C.bg;

    // logo or monogram
    var d = L.mark.d;
    G.mark = { x: Z.cx - d / 2, y: G.markY, d: d };
    place(E.mark, G.mark.x, G.mark.y, d, d);
    if (hasLogo && logoImg) {
      E.mark.innerHTML = "";
      E.mark.appendChild(logoImg);
      E.mark.style.borderRadius = "0";
    } else {
      var letter = ([...TXT.name].find(function (ch) { return /[\p{L}\p{N}]/u.test(ch); }) || "S").toUpperCase();
      E.markT.textContent = letter;
      E.mark.style.background = "radial-gradient(circle at 50% 38%, " + rgba(C.primary, 1) + " 0%, " + rgba(C.bg, 1) + " 100%)";
      E.markT.style.font = css("heading", d * 0.5);
      E.markT.style.color = C.accent;
      E.markT.style.lineHeight = "1";
      E.markT.style.textShadow = "0 0 " + (d * 0.08) + "px " + rgba(C.accent, 0.45);
      G.letter = letter;
    }
    var r = d / 2 + L.ringPad * 0.6, sw = Math.max(2, 0.0055 * U);
    G.ring = { r: r, sw: sw, c: 2 * Math.PI * r };
    var rs = 2 * (r + sw);
    E.ring.setAttribute("width", rs); E.ring.setAttribute("height", rs);
    E.ring.style.left = (Z.cx - rs / 2) + "px"; E.ring.style.top = (G.markY + d / 2 - rs / 2) + "px";
    E.ringC.setAttribute("cx", rs / 2); E.ringC.setAttribute("cy", rs / 2); E.ringC.setAttribute("r", r);
    E.ringC.setAttribute("stroke", C.accent); E.ringC.setAttribute("stroke-width", sw);
    E.ringC.setAttribute("stroke-dasharray", G.ring.c);
    E.ringC.setAttribute("transform", "rotate(-90 " + rs / 2 + " " + rs / 2 + ")");

    setText(E.name, L.name, "heading", C.text, 0.04, 1.08);
    E.name.style.textShadow = "0 0 " + (L.name.px * 0.35) + "px " + rgba(C.accent, 0.35);
    place(E.name, Z.cx - G.maxBox / 2, G.nameY, G.maxBox, L.name.h);
    var rw = Math.min(0.24 * U, G.maxBox);
    place(E.rule, Z.cx - rw / 2, G.ruleY, rw, L.ruleH);
    E.rule.style.background = "linear-gradient(90deg, " + rgba(C.accent, 0) + ", " + rgba(C.accent, 1) + " 50%, " + rgba(C.accent, 0) + ")";
    if (L.tag) {
      setText(E.tagline, L.tag, "body", rgba(C.text, 0.88), 0.01, 1.28);
      place(E.tagline, Z.cx - G.maxBox / 2, G.tagY, G.maxBox, L.tag.h);
    } else E.tagline.style.display = "none";
    // CTA pill: accent fill, text in whichever of background / white reads better on it
    var ink = contrast(C.accent, C.bg) >= contrast(C.accent, "#FFFFFF") ? C.bg : "#FFFFFF";
    setText(E.ctaT, L.cta, "body", ink, 0.02, 1);
    E.ctaT.style.display = "block";
    E.ctaT.style.whiteSpace = "pre";
    place(E.cta, Z.cx - L.cta.pillW / 2, G.ctaY, L.cta.pillW, L.cta.pillH);
    E.cta.style.background = C.accent;
    E.cta.style.boxShadow = "0 " + (0.012 * U) + "px " + (0.04 * U) + "px " + rgba("#000000", 0.35);
    E.cta.style.display = "flex"; E.cta.style.alignItems = "center"; E.cta.style.justifyContent = "center";
    if (L.handle) {
      setText(E.handle, L.handle, "body", C.accent, 0.03, 1.2);
      place(E.handle, Z.cx - G.maxBox / 2, G.handleY, G.maxBox, L.handle.h);
    } else E.handle.style.display = "none";

    // background motes (seeded)
    var rnd = mulberry32(20261216);
    G.motes = [];
    for (var i = 0; i < 30; i++) {
      G.motes.push({ x: rnd() * W, y: rnd() * H, v: (0.015 + rnd() * 0.035) * H, r: (0.0018 + rnd() * 0.0045) * U,
                     a: 0.1 + rnd() * 0.25, ph: rnd() * Math.PI * 2, sw: (rnd() - 0.5) * 0.02 * W });
    }
    ready = true;
    publish();
  }

  // What was laid out, for tests and tooling (text boxes are the real ink widths, centred).
  function publish() {
    var L = G.L;
    function tb(name, f, y) { return { name: name, x: Z.cx - f.lineW / 2, y: y, w: f.lineW, h: f.h, px: f.px, lines: f.lines, shrunk: f.shrunk }; }
    var boxes = [{ name: "mark", x: Z.cx - G.ring.r - G.ring.sw, y: G.markY + L.mark.d / 2 - G.ring.r - G.ring.sw,
                   w: 2 * (G.ring.r + G.ring.sw), h: 2 * (G.ring.r + G.ring.sw) }, tb("name", L.name, G.nameY)];
    if (L.tag) boxes.push(tb("tagline", L.tag, G.tagY));
    boxes.push({ name: "cta", x: Z.cx - L.cta.pillW / 2, y: G.ctaY, w: L.cta.pillW, h: L.cta.pillH, px: L.cta.px, lines: L.cta.lines });
    if (L.handle) boxes.push(tb("handle", L.handle, G.handleY));
    window.__sfLayout = { template: "end-card", size: [W, H], duration: DUR, scale: +L.k.toFixed(3),
      zone: { x0: Z.x0, y0: Z.y0, x1: Z.x1, y1: Z.y1, fractions: ZF }, boxes: boxes,
      logo: hasLogo && !!logoImg, letter: G.letter || null, fonts: FONT };
  }

  // ------------------------------------------------------------ render
  function drawBg(t) {
    var x = E.ctx, g = ease.p3o(prog(t, 0, 0.6));
    x.fillStyle = C.bg;
    x.fillRect(0, 0, W, H);
    var cy = Z.y0 + Z.h * 0.42, R = Math.max(W, H) * (0.62 + 0.12 * g);
    var gr = x.createRadialGradient(Z.cx, cy, 0, Z.cx, cy, R);
    gr.addColorStop(0, rgba(C.primary, 0.95 * g));
    gr.addColorStop(0.55, rgba(C.primary, 0.35 * g));
    gr.addColorStop(1, rgba(C.primary, 0));
    x.fillStyle = gr;
    x.fillRect(0, 0, W, H);
    var gl = x.createRadialGradient(Z.cx, G.markY + G.L.mark.d / 2, 0, Z.cx, G.markY + G.L.mark.d / 2, 0.6 * U);
    gl.addColorStop(0, rgba(C.accent, 0.16 * g));
    gl.addColorStop(1, rgba(C.accent, 0));
    x.fillStyle = gl;
    x.fillRect(0, 0, W, H);
    for (var i = 0; i < G.motes.length; i++) {
      var m = G.motes[i];
      var y = ((m.y - m.v * t) % H + H) % H;
      var xx = m.x + Math.sin(m.ph + t * 0.9) * m.sw;
      var a = m.a * (0.6 + 0.4 * Math.sin(m.ph * 3 + t * 2.4)) * g;
      x.beginPath();
      x.fillStyle = rgba(C.accent, a.toFixed(3));
      x.arc(xx, y, m.r, 0, Math.PI * 2);
      x.fill();
    }
    var v = x.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    v.addColorStop(0, "rgba(0,0,0,0)");
    v.addColorStop(1, "rgba(0,0,0,0.45)");
    x.fillStyle = v;
    x.fillRect(0, 0, W, H);
  }

  function show(el, a, dy, s) {
    el.style.opacity = a.toFixed(4);
    el.style.transform = "translate3d(0," + (dy || 0).toFixed(2) + "px,0) scale(" + (s == null ? 1 : s).toFixed(4) + ")";
  }

  function render(t) {
    if (!ready) return;
    t = Math.max(0, Math.min(DUR, t));
    if (t === lastT) return;
    lastT = t;
    drawBg(t);
    var k = Math.min(1, (DUR - 0.5) / 2.2);           // short cards compress the intro
    function T(a) { return a * k; }
    var out = 1 - ease.p2i(prog(t, DUR - 0.45, DUR - 0.05));
    var m = prog(t, T(0.15), T(0.75));
    show(E.mark, ease.p2o(m) * out, 0, 0.6 + 0.4 * ease.back(m));
    var r = prog(t, T(0.25), T(0.95));
    E.ring.style.opacity = (r > 0 ? out : 0).toFixed(4);
    E.ringC.setAttribute("stroke-dashoffset", (G.ring.c * (1 - ease.p3io(r))).toFixed(2));
    var n = prog(t, T(0.35), T(0.95));
    show(E.name, ease.p2o(n) * out, (1 - ease.p3o(n)) * 0.04 * U);
    var ru = prog(t, T(0.7), T(1.1));
    E.rule.style.opacity = (ru > 0 ? out : 0).toFixed(4);
    E.rule.style.transform = "scaleX(" + ease.p3o(ru).toFixed(4) + ")";
    var tg = prog(t, T(0.8), T(1.3));
    show(E.tagline, ease.p2o(tg) * out, (1 - ease.p3o(tg)) * 0.02 * U);
    var c = prog(t, T(1.0), T(1.5));
    show(E.cta, ease.p2o(c) * out, 0, 0.85 + 0.15 * ease.back(c));
    var sh = prog(t, T(1.6), T(2.2));
    E.shine.style.opacity = sh > 0 && sh < 1 ? "1" : "0";
    E.shine.style.left = (-40 + 180 * ease.p3io(sh)).toFixed(2) + "%";
    var h = prog(t, T(1.3), T(1.7));
    show(E.handle, ease.p2o(h) * out, (1 - ease.p3o(h)) * 0.015 * U);
  }

  window.addEventListener("hf-seek", function (e) { render(e && e.detail ? e.detail.time : 0); });

  function loadLogo() {
    if (!hasLogo) return Promise.resolve(null);
    return new Promise(function (res) {
      var img = new Image();
      img.onload = function () { (img.decode ? img.decode() : Promise.resolve()).then(function () { res(img); }, function () { res(img); }); };
      img.onerror = function () { res(null); };
      img.src = P.logo;
    });
  }

  window.EndCard = {
    duration: DUR,
    render: render,
    ready: Promise.all(loads)
      .then(function () { return document.fonts.ready; })
      .then(loadLogo)
      .then(function (img) { logoImg = img; build(); return window.EndCard; }, function () { build(); return window.EndCard; }),
  };
})();

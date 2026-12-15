// Brand lower third: layout inside the safe zone, measured text fitting, optional backdrop, per-frame render.
// Deterministic: a function of timeline time only; seeded PRNG; fonts from files in the render copy (brand/).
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
    bar: col(P.bar, col(P.primary, "#13235A")),
    primary: col(P.primary, "#13235A"),
    name: col(P.name_color, col(P.text_color, "#F6E7C6")),
    role: col(P.role_color, col(P.accent, "#E8B85A")),
    bg: col(P.background, "#0A1234"),
  };
  var TXT = { name: str(P.name, "Your name"), role: str(P.role, "") };
  var ALIGN = ["left", "right", "center"].indexOf(P.align) >= 0 ? P.align : "left";
  var BACKDROP = P.backdrop === "none" ? "none" : "brand";
  var Z0 = P.safe_zone || {};
  function frac(v, d) { v = Number(v); return isFinite(v) && v >= 0 && v < 0.5 ? v : d; }
  var ZF = { top: frac(Z0.top, 0.14), bottom: frac(Z0.bottom, 0.35), left: frac(Z0.left, 0.1), right: frac(Z0.right, 0.1) };
  var Z = { x0: W * ZF.left, y0: H * ZF.top, x1: W * (1 - ZF.right), y1: H * (1 - ZF.bottom) };
  Z.w = Z.x1 - Z.x0;
  Z.cx = (Z.x0 + Z.x1) / 2;

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function prog(t, a, b) { return clamp01((t - a) / (b - a)); }
  var ease = {
    p2o: function (x) { return 1 - (1 - x) * (1 - x); },
    p3o: function (x) { return 1 - Math.pow(1 - x, 3); },
    p3i: function (x) { return x * x * x; },
    p3io: function (x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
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

  var FONT = {
    heading: { family: '"SF Brand Heading", Georgia, serif', weight: 600 },
    body: { family: '"SF Brand Body", Helvetica, Arial, sans-serif', weight: 700 },
  };
  var loads = [];
  ["heading", "body"].forEach(function (role) {
    var f = (P.fonts || {})[role];
    if (!f || !f.url) return;
    FONT[role].weight = Number(f.weight) || FONT[role].weight;
    try {
      var face = new FontFace(role === "heading" ? "SF Brand Heading" : "SF Brand Body", 'url("' + f.url + '")',
        { weight: "100 900", style: "normal" });
      document.fonts.add(face);
      loads.push(face.load().then(function () { return true; }, function () { return false; }));
    } catch (e) { /* fallback family */ }
  });
  function css(role, px) { return FONT[role].weight + " " + px + "px " + FONT[role].family; }
  var mctx = document.createElement("canvas").getContext("2d");
  function unitWidth(text, role, tracking) {
    mctx.font = css(role, 100);
    return mctx.measureText(text).width / 100 + tracking * Math.max(0, [...text].length - 1);
  }
  function fit(text, role, o) {  // one line, largest size <= maxPx that fits boxW (shrinks below minPx rather than overflow)
    var w = unitWidth(text, role, o.tracking || 0);
    var px = Math.floor(Math.min(o.maxPx, o.boxW / Math.max(w, 1e-6)) * 100) / 100;
    return { lines: [text], px: px, lineW: w * px, h: px * (o.lh || 1.2), shrunk: px < o.minPx };
  }

  var E = {}, G = {}, ready = false, lastT = -1;

  function build() {
    ["stripe", "panel", "name", "role", "bg"].forEach(function (id) { E[id] = document.getElementById(id); });
    E.bg.width = W; E.bg.height = H;
    E.ctx = E.bg.getContext("2d");
    var sw = Math.max(4, 0.012 * U), padX = 0.036 * U, padY = 0.024 * U, gap = 0.012 * U;
    var maxText = Z.w - sw - 2 * padX;
    var nf = fit(TXT.name, "heading", { boxW: maxText, maxPx: 0.062 * U, minPx: 0.036 * U, tracking: 0.02, lh: 1.1 });
    var rf = TXT.role ? fit(TXT.role.toUpperCase(), "body", { boxW: maxText, maxPx: 0.03 * U, minPx: 0.02 * U, tracking: 0.12, lh: 1.15 }) : null;
    var textW = Math.max(nf.lineW, rf ? rf.lineW : 0);
    var pw = Math.min(Z.w - sw, textW + 2 * padX);
    var ph = padY + nf.h + (rf ? gap + rf.h : 0) + padY;
    var bw = sw + pw;
    var x = ALIGN === "left" ? Z.x0 : ALIGN === "right" ? Z.x1 - bw : Z.cx - bw / 2;
    var y = Z.y1 - ph - 0.01 * U;  // bottom of the safe zone, a hair above its edge
    var stripeLeft = ALIGN !== "right";
    G = { x: x, y: y, sw: sw, pw: pw, ph: ph, padX: padX, padY: padY, gap: gap, nf: nf, rf: rf, stripeLeft: stripeLeft };
    G.stripeX = stripeLeft ? x : x + pw;
    G.panelX = stripeLeft ? x + sw : x;
    G.textX = G.panelX + padX;

    function place(el, px, py, w, h) { el.style.left = px + "px"; el.style.top = py + "px"; el.style.width = w + "px"; el.style.height = h + "px"; }
    place(E.stripe, G.stripeX, y, sw, ph);
    E.stripe.style.background = C.accent;
    E.stripe.style.transformOrigin = "50% 100%";
    place(E.panel, G.panelX, y, pw, ph);
    E.panel.style.background = "linear-gradient(90deg, " + rgba(C.bar, 0.96) + ", " + rgba(C.bar, 0.86) + ")";
    E.panel.style.borderRadius = stripeLeft ? "0 " + 0.012 * U + "px " + 0.012 * U + "px 0" : 0.012 * U + "px 0 0 " + 0.012 * U + "px";
    E.panel.style.boxShadow = "0 " + 0.01 * U + "px " + 0.035 * U + "px " + rgba("#000000", 0.3);
    var ta = ALIGN === "right" ? "right" : "left";
    E.name.textContent = nf.lines[0];
    E.name.style.font = css("heading", nf.px);
    E.name.style.letterSpacing = "0.02em";
    E.name.style.lineHeight = "1.1";
    E.name.style.color = C.name;
    E.name.style.textAlign = ta;
    place(E.name, G.textX, y + padY, pw - 2 * padX, nf.h);
    if (rf) {
      E.role.textContent = rf.lines[0];
      E.role.style.font = css("body", rf.px);
      E.role.style.letterSpacing = "0.12em";
      E.role.style.lineHeight = "1.15";
      E.role.style.color = C.role;
      E.role.style.textAlign = ta;
      place(E.role, G.textX, y + padY + nf.h + gap, pw - 2 * padX + 0.12 * rf.px, rf.h);
    } else E.role.style.display = "none";

    if (BACKDROP === "brand") {  // a stand-alone clip: brand background with soft seeded bokeh
      var rnd = mulberry32(731);
      G.bokeh = [];
      for (var i = 0; i < 14; i++) {
        G.bokeh.push({ x: rnd() * W, y: rnd() * H * 0.85, r: (0.05 + rnd() * 0.12) * U, a: 0.05 + rnd() * 0.08,
                       dx: (rnd() - 0.5) * 0.03 * W, c: rnd() < 0.35 ? C.accent : C.primary });
      }
    }
    ready = true;
    window.__sfLayout = { template: "lower-third", size: [W, H], duration: DUR, align: ALIGN, backdrop: BACKDROP,
      zone: { x0: Z.x0, y0: Z.y0, x1: Z.x1, y1: Z.y1, fractions: ZF },
      boxes: [{ name: "block", x: x, y: y, w: bw, h: ph },
              { name: "name", x: G.textX, y: y + padY, w: nf.lineW, h: nf.h, px: nf.px, lines: nf.lines, shrunk: nf.shrunk }]
        .concat(rf ? [{ name: "role", x: G.textX, y: y + padY + nf.h + gap, w: rf.lineW, h: rf.h, px: rf.px, lines: rf.lines, shrunk: rf.shrunk }] : []),
      fonts: FONT };
  }

  function drawBg(t) {
    var x = E.ctx;
    x.clearRect(0, 0, W, H);
    if (BACKDROP !== "brand") return;
    var g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, C.primary);
    g.addColorStop(1, C.bg);
    x.fillStyle = g;
    x.fillRect(0, 0, W, H);
    for (var i = 0; i < G.bokeh.length; i++) {
      var b = G.bokeh[i], bx = b.x + b.dx * (t / Math.max(DUR, 1));
      var rg = x.createRadialGradient(bx, b.y, 0, bx, b.y, b.r);
      rg.addColorStop(0, rgba(b.c, b.a));
      rg.addColorStop(1, rgba(b.c, 0));
      x.fillStyle = rg;
      x.fillRect(bx - b.r, b.y - b.r, 2 * b.r, 2 * b.r);
    }
  }

  function render(t) {
    if (!ready) return;
    t = Math.max(0, Math.min(DUR, t));
    if (t === lastT) return;
    lastT = t;
    drawBg(t);
    var k = Math.min(1, (DUR - 0.6) / 1.4);
    var o = DUR - 0.55;
    var sIn = ease.p3o(prog(t, 0, 0.35 * k)), sOut = 1 - ease.p3i(prog(t, o + 0.25, o + 0.5));
    E.stripe.style.opacity = (sIn > 0 && sOut > 0 ? 1 : 0).toString();
    E.stripe.style.transform = "scaleY(" + (sIn * sOut).toFixed(4) + ")";
    var pIn = ease.p3io(prog(t, 0.12 * k, 0.55 * k)), pOut = 1 - ease.p3io(prog(t, o + 0.05, o + 0.4));
    var reveal = pIn * pOut;
    E.panel.style.opacity = reveal > 0 ? "1" : "0";
    var cut = ((1 - reveal) * 100).toFixed(3) + "%";
    E.panel.style.clipPath = G.stripeLeft ? "inset(0 " + cut + " 0 0)" : "inset(0 0 0 " + cut + ")";
    var dir = G.stripeLeft ? -1 : 1;
    var nIn = prog(t, 0.3 * k, 0.75 * k), nOut = prog(t, o, o + 0.25);
    E.name.style.opacity = (ease.p2o(nIn) * (1 - nOut)).toFixed(4);
    E.name.style.transform = "translate3d(" + (dir * (1 - ease.p3o(nIn) + ease.p3i(nOut)) * 0.03 * U).toFixed(2) + "px,0,0)";
    var rIn = prog(t, 0.45 * k, 0.9 * k), rOut = prog(t, o - 0.05, o + 0.2);
    E.role.style.opacity = (ease.p2o(rIn) * (1 - rOut)).toFixed(4);
    E.role.style.transform = "translate3d(" + (dir * (1 - ease.p3o(rIn) + ease.p3i(rOut)) * 0.02 * U).toFixed(2) + "px,0,0)";
  }

  window.addEventListener("hf-seek", function (e) { render(e && e.detail ? e.detail.time : 0); });

  window.LowerThird = {
    duration: DUR,
    render: render,
    ready: Promise.all(loads).then(function () { return document.fonts.ready; })
      .then(function () { build(); return window.LowerThird; }, function () { build(); return window.LowerThird; }),
  };
})();

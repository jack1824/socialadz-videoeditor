/*
 * Magic school intro - StyleForge template (HyperFrames composition script).
 * Everything is drawn here from seeded randomness; every frame is a function of timeline time.
 * Props come from props.js (window.__SF_PROPS) and, when they differ from the declared defaults,
 * from HyperFrames variables (--variables / Studio). Frame size comes from #root data-width/height.
 * Sync points (light trail, sparkle burst, title reveal, wax seal) come from sync.js (window.__SF_SYNC), shared with the sound.
 */
(function () {
  "use strict";

  // ------------------------------------------------------------------
  // Constants, props, frame size
  // ------------------------------------------------------------------
  var DUR = 15;
  var SECTIONS = {
    night: [0.0, 2.8],
    candles: [2.8, 5.5],
    title: [5.5, 9.0],
    scroll: [9.0, 12.5],
    finale: [12.5, 15.0],
  };
  var DEFAULTS = {
    title: "StyleForge",
    tagline: "Where every edit casts a spell",
    end_line: "Follow for more",
    accent: "#E8B85A",
  };

  // Picture sync points come from sync.js (window.__SF_SYNC), the one place they are set:
  // tools/render_template.py places the sound effects from the same file. No fallback values on purpose,
  // so the picture can never quietly drift from the sound.
  function readSync() {
    var s = window.__SF_SYNC;
    if (!s || typeof s !== "object") throw new Error("magic-school: sync.js is missing (window.__SF_SYNC is not set)");
    ["trail_start", "trail_end", "burst", "title_reveal", "seal_stamp"].forEach(function (k) {
      if (typeof s[k] !== "number" || !isFinite(s[k])) throw new Error("magic-school: sync.js " + k + " must be a number of seconds");
    });
    if (!(s.trail_start < s.trail_end && s.trail_end <= s.burst && s.burst >= SECTIONS.title[0] &&
          s.title_reveal >= s.burst + 0.5 && s.title_reveal + 0.85 < SECTIONS.scroll[0] &&
          s.seal_stamp > SECTIONS.scroll[0] + 1.5 && s.seal_stamp < SECTIONS.scroll[1])) {
      throw new Error("magic-school: sync.js points are out of order or outside their sections");
    }
    return s;
  }
  var SYNC = readSync();

  var root = document.getElementById("root");
  var W = parseInt(root.getAttribute("data-width"), 10) || 1080;
  var H = parseInt(root.getAttribute("data-height"), 10) || 1920;
  var U = Math.min(W, H) / 1080; // one design pixel
  var DPR = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  var ASPECT = W > H * 1.15 ? "16:9" : H > W * 1.15 ? "9:16" : "1:1";

  function cleanText(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }

  function readProps() {
    var injected = window.__SF_PROPS && typeof window.__SF_PROPS === "object" ? window.__SF_PROPS : {};
    var vars = {};
    try {
      if (window.__hyperframes && typeof window.__hyperframes.getVariables === "function") {
        vars = window.__hyperframes.getVariables() || {};
      }
    } catch (e) {
      vars = {};
    }
    var p = {};
    Object.keys(DEFAULTS).forEach(function (k) {
      p[k] = DEFAULTS[k];
      if (typeof injected[k] === "string") p[k] = injected[k];
      // A --variables override (or a Studio edit) differs from the declared default: it wins.
      if (typeof vars[k] === "string" && vars[k] !== DEFAULTS[k]) p[k] = vars[k];
    });
    p.title = cleanText(p.title) || DEFAULTS.title;
    p.tagline = cleanText(p.tagline);
    p.end_line = cleanText(p.end_line);
    p.accent = cleanText(p.accent);
    if (!/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(p.accent)) p.accent = DEFAULTS.accent;
    p.aspect = typeof injected.aspect === "string" ? injected.aspect : ASPECT;
    return p;
  }
  var P = readProps();

  // ------------------------------------------------------------------
  // Per-aspect layout (fractions of W / H; d sizes are fractions of min(W, H))
  // Text boxes stay inside y 0.12-0.80 and 8% side margins in every aspect.
  // ------------------------------------------------------------------
  var LAYOUTS = {
    "9:16": {
      title: { y: 0.38, w: 0.8, maxPx: 150, minPx: 60, maxH: 0.165 },
      paper: { top: 0.474, h: 0.13, w: 0.8 },
      tag: { w: 0.64, maxPx: 58, minPx: 30, maxH: 0.075, yIn: 0.41 },
      seal: { d: 0.125 },
      end: { y: 0.68, w: 0.76, maxPx: 78, minPx: 34, maxH: 0.085 },
      castle: { x: 0.5, w: 0.94, base: 1.06 },
      moon: { x: 0.76, y: 0.135, r: 0.072 },
      tilt: 0.15,
      focusY: 0.78,
      trail: [[-0.1, 0.6], [0.24, 0.5], [0.62, 0.4], [0.86, 0.29], [0.74, 0.2], [0.46, 0.22], [0.5, 0.38]],
      candles: { near: 4, mid: 6, far: 9, yMin: 0.05, yMax: 0.71 },
    },
    "16:9": {
      title: { y: 0.272, w: 0.62, maxPx: 124, minPx: 52, maxH: 0.2 },
      paper: { top: 0.455, h: 0.2, w: 0.45 },
      tag: { w: 0.4, maxPx: 56, minPx: 28, maxH: 0.115, yIn: 0.42 },
      seal: { d: 0.115 },
      end: { y: 0.745, w: 0.56, maxPx: 60, minPx: 28, maxH: 0.06 },
      castle: { x: 0.5, w: 0.3, base: 1.07 },
      moon: { x: 0.82, y: 0.17, r: 0.075 },
      tilt: 0.13,
      focusY: 0.8,
      trail: [[-0.06, 0.72], [0.2, 0.58], [0.5, 0.47], [0.76, 0.3], [0.66, 0.15], [0.44, 0.17], [0.5, 0.29]],
      candles: { near: 4, mid: 8, far: 11, yMin: 0.06, yMax: 0.74 },
    },
    "1:1": {
      title: { y: 0.265, w: 0.8, maxPx: 118, minPx: 48, maxH: 0.19 },
      paper: { top: 0.405, h: 0.19, w: 0.72 },
      tag: { w: 0.58, maxPx: 50, minPx: 26, maxH: 0.105, yIn: 0.42 },
      seal: { d: 0.115 },
      end: { y: 0.74, w: 0.74, maxPx: 60, minPx: 28, maxH: 0.075 },
      castle: { x: 0.5, w: 0.52, base: 1.07 },
      moon: { x: 0.84, y: 0.12, r: 0.056 },
      tilt: 0.14,
      focusY: 0.8,
      trail: [[-0.08, 0.66], [0.22, 0.54], [0.56, 0.44], [0.82, 0.3], [0.7, 0.14], [0.44, 0.15], [0.5, 0.265]],
      candles: { near: 3, mid: 6, far: 9, yMin: 0.05, yMax: 0.72 },
    },
  };
  var L = LAYOUTS[ASPECT];

  var FONTS = {
    title: { family: '"Cinzel Decorative"', weight: 700, style: "normal", tracking: 0.03, lh: 1.08 },
    tag: { family: '"IM Fell English"', weight: 400, style: "italic", tracking: 0.005, lh: 1.22 },
    end: { family: '"Cinzel"', weight: 600, style: "normal", tracking: 0.14, lh: 1.15 },
    seal: { family: '"Cinzel Decorative"', weight: 900, style: "normal", tracking: 0, lh: 1 },
  };

  // ------------------------------------------------------------------
  // Small maths helpers (deterministic only: no Math.random, no clock)
  // ------------------------------------------------------------------
  function clamp01(x) {
    return x < 0 ? 0 : x > 1 ? 1 : x;
  }
  function prog(t, a, b) {
    return clamp01((t - a) / (b - a));
  }
  function lerp(a, b, t) {
    return a + (b - a) * t;
  }
  var ease = {
    p2o: function (x) { return 1 - (1 - x) * (1 - x); },
    p3o: function (x) { return 1 - Math.pow(1 - x, 3); },
    p4o: function (x) { return 1 - Math.pow(1 - x, 4); },
    p2i: function (x) { return x * x; },
    p3i: function (x) { return x * x * x; },
    p2io: function (x) { return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; },
    p3io: function (x) { return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; },
    sio: function (x) { return -(Math.cos(Math.PI * x) - 1) / 2; },
  };
  function bump(t, a, b) {
    // smooth 0 -> 1 -> 0 between a and b
    var u = prog(t, a, b);
    return Math.sin(Math.PI * u);
  }
  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash1(n) {
    var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return x - Math.floor(x);
  }
  function noise1(x) {
    var i = Math.floor(x);
    var f = x - i;
    var u = f * f * (3 - 2 * f);
    return hash1(i) * (1 - u) + hash1(i + 1) * u;
  }

  // ------------------------------------------------------------------
  // Colour helpers
  // ------------------------------------------------------------------
  function hexToRgb(h) {
    h = h.replace("#", "");
    if (h.length === 3) h = h.split("").map(function (c) { return c + c; }).join("");
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function mix(a, b, t) {
    return [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];
  }
  function rgba(c, a) {
    return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + (a == null ? 1 : a) + ")";
  }
  var WHITE = [255, 255, 255];
  var BLACK = [0, 0, 0];
  var ACC = hexToRgb(P.accent);
  var ACC_LIGHT = mix(ACC, [255, 247, 225], 0.62);
  var ACC_PALE = mix(ACC, WHITE, 0.85);
  var ACC_DEEP = mix(ACC, [40, 20, 5], 0.55);
  var CANDLE = [255, 196, 110];

  // ------------------------------------------------------------------
  // Canvas helpers
  // ------------------------------------------------------------------
  function makeCanvas(w, h) {
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.ceil(w * DPR));
    c.height = Math.max(1, Math.ceil(h * DPR));
    var x = c.getContext("2d");
    x.setTransform(DPR, 0, 0, DPR, 0, 0);
    c.cw = w;
    c.ch = h;
    return { c: c, x: x };
  }
  function setupLayer(id) {
    var c = document.getElementById(id);
    c.width = Math.round(W * DPR);
    c.height = Math.round(H * DPR);
    var x = c.getContext("2d");
    return { c: c, x: x };
  }
  function resetCtx(ctx) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.filter = "none";
    ctx.shadowBlur = 0;
    ctx.shadowColor = "transparent";
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }
  function clearLayer(layer) {
    resetCtx(layer.x);
    layer.x.clearRect(0, 0, W, H);
  }
  function glowSprite(rgb, core) {
    var s = 128;
    var k = makeCanvas(s, s);
    var g = k.x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    var hot = mix(rgb, WHITE, 0.75);
    g.addColorStop(0, rgba(hot, 1));
    g.addColorStop(core, rgba(rgb, 0.85));
    g.addColorStop(Math.min(0.95, core + 0.22), rgba(rgb, 0.22));
    g.addColorStop(1, rgba(rgb, 0));
    k.x.fillStyle = g;
    k.x.fillRect(0, 0, s, s);
    return k.c;
  }
  function flareSprite(rgb) {
    var s = 128;
    var k = makeCanvas(s, s);
    var x = k.x;
    x.globalCompositeOperation = "lighter";
    var g = x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s * 0.18);
    g.addColorStop(0, rgba(WHITE, 1));
    g.addColorStop(0.4, rgba(rgb, 0.7));
    g.addColorStop(1, rgba(rgb, 0));
    x.fillStyle = g;
    x.fillRect(0, 0, s, s);
    [0, Math.PI / 2].forEach(function (a) {
      x.save();
      x.translate(s / 2, s / 2);
      x.rotate(a);
      var lg = x.createLinearGradient(-s / 2, 0, s / 2, 0);
      lg.addColorStop(0, rgba(rgb, 0));
      lg.addColorStop(0.5, rgba(mix(rgb, WHITE, 0.6), 0.95));
      lg.addColorStop(1, rgba(rgb, 0));
      x.fillStyle = lg;
      x.beginPath();
      x.moveTo(-s / 2, 0);
      x.quadraticCurveTo(0, -s * 0.022, s / 2, 0);
      x.quadraticCurveTo(0, s * 0.022, -s / 2, 0);
      x.fill();
      x.restore();
    });
    return k.c;
  }
  function sprite(ctx, img, x, y, r, a) {
    if (a <= 0.003 || r <= 0.05) return;
    ctx.globalAlpha = a > 1 ? 1 : a;
    ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
  }

  // ------------------------------------------------------------------
  // Camera: slow push-in toward the castle, then a tilt up to the sky.
  // k is a layer's parallax depth (0 = infinitely far, 1 = castle plane).
  // ------------------------------------------------------------------
  function camera(t) {
    var push = 1 + 0.06 * ease.p2io(prog(t, 0, 4.4)) + 0.004 * Math.max(0, t - 4.4);
    var tilt = -L.tilt * H * (1 - ease.p2io(prog(t, 1.3, 6.8)));
    return { push: push, tilt: tilt };
  }
  function applyCam(ctx, cam, k) {
    var s = 1 + (cam.push - 1) * k;
    var fx = W * 0.5;
    var fy = H * L.focusY;
    ctx.setTransform(DPR * s, 0, 0, DPR * s, DPR * (fx - fx * s), DPR * (fy - fy * s + cam.tilt * k));
  }

  // ------------------------------------------------------------------
  // Text fitting: measure with the real fonts, shrink and wrap to at most
  // two lines inside the box. Same routine for every aspect.
  // ------------------------------------------------------------------
  var measureCtx = makeCanvas(8, 8).x;
  function setFont(ctx, f, px) {
    ctx.font = f.style + " " + f.weight + " " + px.toFixed(2) + "px " + f.family;
    ctx.letterSpacing = (f.tracking * px).toFixed(2) + "px";
  }
  function measure(f, str, px) {
    setFont(measureCtx, f, px);
    return measureCtx.measureText(str).width - f.tracking * px;
  }
  function fitText(text, f, box) {
    var words = text.split(" ").filter(Boolean);
    if (!words.length) return null;
    var REF = 100;
    var cands = [[words.join(" ")]];
    if (box.maxLines >= 2 && words.length >= 2) {
      for (var i = 1; i < words.length; i++) {
        cands.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
      }
    }
    var best = null;
    cands.forEach(function (lines) {
      var mw = 0;
      lines.forEach(function (l) { mw = Math.max(mw, measure(f, l, REF)); });
      var px = Math.min(box.maxPx, (box.maxW * REF) / mw, box.maxH / (lines.length * f.lh));
      var score = px * (lines.length === 1 ? 1 : box.wrapPenalty);
      if (!best || score > best.score) best = { lines: lines, px: px, score: score };
    });
    var px = best.px;
    for (var k = 0; k < 24; k++) {
      var mw = 0;
      best.lines.forEach(function (l) { mw = Math.max(mw, measure(f, l, px)); });
      if (mw <= box.maxW) break;
      px *= (box.maxW / mw) * 0.995;
    }
    var widths = best.lines.map(function (l) { return measure(f, l, px); });
    setFont(measureCtx, f, px);
    var mH = measureCtx.measureText("H");
    var capH = mH.actualBoundingBoxAscent || px * 0.7;
    return {
      lines: best.lines,
      px: px,
      widths: widths,
      maxWidth: Math.max.apply(null, widths),
      lh: px * f.lh,
      height: best.lines.length * px * f.lh,
      capH: capH,
    };
  }

  // Draw a fitted block centred at (cx, cy) into ctx. fill(ctx, lineIndex, baselineY) sets fillStyle.
  function drawBlock(ctx, fit, f, cx, cy, styleFn, mode) {
    setFont(ctx, f, fit.px);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    var trackShift = (f.tracking * fit.px) / 2;
    fit.lines.forEach(function (line, i) {
      var lineCy = cy - fit.height / 2 + fit.lh * (i + 0.5);
      var base = lineCy + fit.capH / 2;
      if (styleFn) styleFn(ctx, i, base);
      if (mode === "stroke") ctx.strokeText(line, cx + trackShift, base);
      else ctx.fillText(line, cx + trackShift, base);
    });
  }

  // ------------------------------------------------------------------
  // Layers and state filled by build()
  // ------------------------------------------------------------------
  var LY = {};
  var A = {}; // prerendered art
  var G = {}; // geometry
  var ready = false;
  var lastT = -1;

  // ==================================================================
  // BUILD
  // ==================================================================
  function build() {
    LY.night = setupLayer("s1-night");
    LY.candles = setupLayer("s2-candles");
    LY.title = setupLayer("s3-title");
    LY.scroll = setupLayer("s4-scroll");
    LY.finale = setupLayer("s5-finale");

    A.dotGold = glowSprite(ACC, 0.16);
    A.dotPale = glowSprite(ACC_LIGHT, 0.2);
    A.dotWarm = glowSprite(CANDLE, 0.12);
    A.dotStar = glowSprite([200, 215, 255], 0.14);
    A.flareGold = flareSprite(ACC_LIGHT);
    A.flareStar = flareSprite([215, 228, 255]);
    A.halo = (function () {
      var s = 256;
      var k = makeCanvas(s, s);
      var g = k.x.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, "rgba(255,214,140,0.55)");
      g.addColorStop(0.25, "rgba(255,180,90,0.22)");
      g.addColorStop(0.6, "rgba(255,160,70,0.06)");
      g.addColorStop(1, "rgba(255,150,60,0)");
      k.x.fillStyle = g;
      k.x.fillRect(0, 0, s, s);
      return k.c;
    })();

    buildText();
    buildSky();
    buildCastle();
    buildDust();
    buildCandles();
    buildTrail();
    buildSparkles();
    buildScroll();
    buildFinale();
    ready = true;
  }

  // ------------------------------------------------------------------
  // Text: fit, prerender title / tagline / end line, sample title points
  // ------------------------------------------------------------------
  function buildText() {
    // Title
    var tf = FONTS.title;
    G.title = {
      cx: W * 0.5,
      cy: H * L.title.y,
      fit: fitText(P.title, tf, {
        maxW: W * L.title.w,
        maxH: H * L.title.maxH,
        maxPx: L.title.maxPx * U,
        maxLines: 2,
        wrapPenalty: 0.8,
      }),
    };
    var fit = G.title.fit;
    var pad = Math.ceil(fit.px * 0.7);
    var bw = Math.ceil(fit.maxWidth + pad * 2);
    var bh = Math.ceil(fit.height + pad * 2);
    var main = makeCanvas(bw, bh);
    drawBlock(main.x, fit, tf, bw / 2, bh / 2, function (ctx, i, base) {
      var g = ctx.createLinearGradient(0, base - fit.capH * 1.08, 0, base + fit.capH * 0.12);
      g.addColorStop(0, rgba(mix(ACC, ACC_DEEP, 0.35)));
      g.addColorStop(0.3, rgba(ACC));
      g.addColorStop(0.52, rgba(ACC_LIGHT));
      g.addColorStop(0.7, rgba(ACC));
      g.addColorStop(1, rgba(ACC_DEEP));
      ctx.fillStyle = g;
    });
    // inner glow: a soft light rim kept inside the letters
    main.x.save();
    main.x.globalCompositeOperation = "source-atop";
    main.x.filter = "blur(" + (fit.px * 0.035).toFixed(2) + "px)";
    main.x.lineWidth = fit.px * 0.06;
    main.x.strokeStyle = rgba(ACC_PALE, 0.85);
    drawBlock(main.x, fit, tf, bw / 2, bh / 2, null, "stroke");
    main.x.restore();
    // a hairline dark edge for definition
    main.x.save();
    main.x.globalCompositeOperation = "source-atop";
    main.x.lineWidth = Math.max(1, fit.px * 0.012);
    main.x.strokeStyle = rgba(ACC_DEEP, 0.55);
    drawBlock(main.x, fit, tf, bw / 2, bh / 2, null, "stroke");
    main.x.restore();

    var glow = makeCanvas(bw, bh);
    glow.x.filter = "blur(" + (fit.px * 0.16).toFixed(2) + "px)";
    drawBlock(glow.x, fit, tf, bw / 2, bh / 2, function (ctx) { ctx.fillStyle = rgba(ACC, 0.9); });
    glow.x.filter = "blur(" + (fit.px * 0.45).toFixed(2) + "px)";
    drawBlock(glow.x, fit, tf, bw / 2, bh / 2, function (ctx) { ctx.fillStyle = rgba(ACC, 0.55); });
    A.title = main.c;
    A.titleGlow = glow.c;
    G.title.bw = bw;
    G.title.bh = bh;
    G.title.x0 = G.title.cx - bw / 2;
    G.title.y0 = G.title.cy - bh / 2;
    G.title.box = {
      x: G.title.cx - fit.maxWidth / 2,
      y: G.title.cy - fit.height / 2,
      w: fit.maxWidth,
      h: fit.height,
    };
    A.scratch = makeCanvas(W, H);

    // Sample points on the title glyphs: the sparkles fly to these.
    var img = main.x.getImageData(0, 0, main.c.width, main.c.height);
    var step = Math.max(2, Math.round(fit.px * 0.045 * DPR));
    var pts = [];
    for (var y = 0; y < main.c.height; y += step) {
      for (var x = 0; x < main.c.width; x += step) {
        if (img.data[(y * main.c.width + x) * 4 + 3] > 150) {
          pts.push([G.title.x0 + x / DPR, G.title.y0 + y / DPR]);
        }
      }
    }
    var rng = mulberry32(9001);
    for (var i = pts.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var tmp = pts[i];
      pts[i] = pts[j];
      pts[j] = tmp;
    }
    var maxPts = Math.round(1400 * Math.sqrt((W * H) / (1080 * 1920)));
    G.titlePts = pts.slice(0, maxPts);

    // Tagline (ink on parchment)
    var pw = W * L.paper.w;
    var ph = H * L.paper.h;
    G.paper = { x: (W - pw) / 2, y: H * L.paper.top, w: pw, h: ph };
    G.paper.roll = Math.max(14 * U, ph * 0.13);
    if (P.tagline) {
      var gf = FONTS.tag;
      var tfit = fitText(P.tagline, gf, {
        maxW: W * L.tag.w,
        maxH: H * L.tag.maxH,
        maxPx: L.tag.maxPx * U,
        maxLines: 2,
        wrapPenalty: 0.86,
      });
      var tpad = Math.ceil(tfit.px * 0.5);
      var tw = Math.ceil(tfit.maxWidth + tpad * 2);
      var th = Math.ceil(tfit.height + tpad * 2);
      var ink = makeCanvas(tw, th);
      // a faint bleed under the ink, then the ink itself
      ink.x.filter = "blur(" + (tfit.px * 0.03).toFixed(2) + "px)";
      drawBlock(ink.x, tfit, gf, tw / 2, th / 2, function (ctx) { ctx.fillStyle = "rgba(70,38,14,0.45)"; });
      ink.x.filter = "none";
      drawBlock(ink.x, tfit, gf, tw / 2, th / 2, function (ctx) { ctx.fillStyle = "rgba(48,25,9,0.95)"; });
      A.tagline = ink.c;
      G.tag = {
        fit: tfit,
        tw: tw,
        th: th,
        pad: tpad,
        cx: W * 0.5,
        cy: G.paper.y + ph * L.tag.yIn,
      };
    }

    // End line
    if (P.end_line) {
      var ef = FONTS.end;
      var efit = fitText(P.end_line, ef, {
        maxW: W * L.end.w,
        maxH: H * L.end.maxH,
        maxPx: L.end.maxPx * U,
        maxLines: 2,
        wrapPenalty: 0.85,
      });
      var epad = Math.ceil(efit.px * 0.8);
      var ew = Math.ceil(efit.maxWidth + epad * 2);
      var eh = Math.ceil(efit.height + epad * 2);
      var em = makeCanvas(ew, eh);
      drawBlock(em.x, efit, ef, ew / 2, eh / 2, function (ctx, i, base) {
        var g = ctx.createLinearGradient(0, base - efit.capH, 0, base);
        g.addColorStop(0, rgba(ACC_PALE));
        g.addColorStop(0.55, rgba(ACC_LIGHT));
        g.addColorStop(1, rgba(ACC));
        ctx.fillStyle = g;
      });
      var eg = makeCanvas(ew, eh);
      eg.x.filter = "blur(" + (efit.px * 0.22).toFixed(2) + "px)";
      drawBlock(eg.x, efit, ef, ew / 2, eh / 2, function (ctx) { ctx.fillStyle = rgba(ACC, 0.95); });
      eg.x.filter = "blur(" + (efit.px * 0.6).toFixed(2) + "px)";
      drawBlock(eg.x, efit, ef, ew / 2, eh / 2, function (ctx) { ctx.fillStyle = rgba(ACC, 0.6); });
      A.endLine = em.c;
      A.endGlow = eg.c;
      G.end = { fit: efit, ew: ew, eh: eh, cx: W * 0.5, cy: H * L.end.y };
      G.end.box = { x: G.end.cx - efit.maxWidth / 2, y: G.end.cy - efit.height / 2, w: efit.maxWidth, h: efit.height };
    }
  }

  // ------------------------------------------------------------------
  // Section 1 art: sky, moon, stars, clouds
  // ------------------------------------------------------------------
  function buildSky() {
    var rng = mulberry32(1234);
    // stars
    var nStars = Math.round(300 * (W * H) / (1080 * 1920));
    G.stars = [];
    for (var i = 0; i < nStars; i++) {
      var big = rng() < 0.06;
      G.stars.push({
        x: rng() * W,
        y: rng() * H * 0.86 - H * 0.04,
        r: (big ? 2.4 + rng() * 2.2 : 0.6 + rng() * 1.3) * U,
        b: 0.35 + rng() * 0.65,
        f: 0.25 + rng() * 1.1,
        ph: rng(),
        big: big,
        warm: rng() < 0.18,
      });
    }
    // moon
    var mr = L.moon.r * Math.min(W, H) * (ASPECT === "9:16" ? 1.0 : 1.0);
    var ms = makeCanvas(mr * 10, mr * 10);
    var c = mr * 5;
    var halo = ms.x.createRadialGradient(c, c, mr * 0.9, c, c, mr * 5);
    halo.addColorStop(0, "rgba(190,205,255,0.36)");
    halo.addColorStop(0.25, "rgba(150,170,240,0.13)");
    halo.addColorStop(1, "rgba(120,140,220,0)");
    ms.x.fillStyle = halo;
    ms.x.fillRect(0, 0, mr * 10, mr * 10);
    var disc = ms.x.createRadialGradient(c - mr * 0.3, c - mr * 0.3, mr * 0.1, c, c, mr);
    disc.addColorStop(0, "#fffaf0");
    disc.addColorStop(0.7, "#f1e6c8");
    disc.addColorStop(1, "#d9c9a2");
    ms.x.fillStyle = disc;
    ms.x.beginPath();
    ms.x.arc(c, c, mr, 0, Math.PI * 2);
    ms.x.fill();
    ms.x.save();
    ms.x.clip();
    [[-0.28, -0.12, 0.42, 0.1], [0.22, 0.18, 0.34, 0.08], [0.05, -0.38, 0.22, 0.06], [-0.1, 0.42, 0.26, 0.05]].forEach(function (m) {
      var mg = ms.x.createRadialGradient(c + m[0] * mr, c + m[1] * mr, 0, c + m[0] * mr, c + m[1] * mr, m[2] * mr);
      mg.addColorStop(0, "rgba(140,125,100," + m[3] + ")");
      mg.addColorStop(1, "rgba(140,125,100,0)");
      ms.x.fillStyle = mg;
      ms.x.fillRect(0, 0, mr * 10, mr * 10);
    });
    for (var k = 0; k < 40; k++) {
      var a = rng() * Math.PI * 2;
      var d = Math.sqrt(rng()) * mr * 0.9;
      ms.x.fillStyle = "rgba(130,118,95," + (0.04 + rng() * 0.05).toFixed(3) + ")";
      ms.x.beginPath();
      ms.x.arc(c + Math.cos(a) * d, c + Math.sin(a) * d, mr * (0.015 + rng() * 0.045), 0, Math.PI * 2);
      ms.x.fill();
    }
    ms.x.restore();
    A.moon = ms.c;
    G.moon = { x: W * L.moon.x, y: H * L.moon.y, r: mr };

    // cloud sprites: long wisps, moonlit on top, darker underneath
    A.clouds = [];
    for (var n = 0; n < 5; n++) {
      var cw = 900 * U;
      var ch = 300 * U;
      var raw = makeCanvas(cw, ch);
      var blobs = [];
      var nb = 18 + Math.floor(rng() * 8);
      for (var b = 0; b < nb; b++) {
        var bx = cw * (0.14 + rng() * 0.72);
        var taper = 1 - Math.abs(bx / cw - 0.5) * 1.15;
        var rx = ch * (0.16 + rng() * 0.2) * taper;
        blobs.push([bx, ch * (0.52 + (rng() - 0.5) * 0.16), rx, rx * (0.32 + rng() * 0.16)]);
      }
      function paintBlobs(dy, col, alpha) {
        blobs.forEach(function (bl) {
          raw.x.save();
          raw.x.translate(bl[0], bl[1] + dy * bl[3]);
          raw.x.scale(1, bl[3] / bl[2]);
          var gg = raw.x.createRadialGradient(0, 0, 0, 0, 0, bl[2]);
          gg.addColorStop(0, rgba(col, alpha));
          gg.addColorStop(0.55, rgba(col, alpha * 0.6));
          gg.addColorStop(1, rgba(col, 0));
          raw.x.fillStyle = gg;
          raw.x.fillRect(-bl[2], -bl[2], bl[2] * 2, bl[2] * 2);
          raw.x.restore();
        });
      }
      paintBlobs(0, [30, 45, 98], 0.8);
      raw.x.globalCompositeOperation = "source-atop";
      paintBlobs(-0.55, [122, 142, 206], 0.32);
      paintBlobs(0.6, [12, 18, 46], 0.38);
      raw.x.globalCompositeOperation = "source-over";
      var soft = makeCanvas(cw, ch);
      soft.x.filter = "blur(" + (3 * U).toFixed(1) + "px)";
      soft.x.drawImage(raw.c, 0, 0, cw, ch);
      A.clouds.push(soft.c);
    }
    G.clouds = [];
    var nClouds = ASPECT === "16:9" ? 8 : 7;
    for (var q = 0; q < nClouds; q++) {
      var depth = q / (nClouds - 1);
      G.clouds.push({
        img: q % A.clouds.length,
        x: (rng() * 1.3 - 0.35) * W,
        y: (0.0 + (q / nClouds) * 0.5 + rng() * 0.06) * H,
        s: (0.9 + rng() * 0.8) * (ASPECT === "16:9" ? 1.3 : 1),
        v: (5 + rng() * 12) * U * (0.6 + depth),
        a: 0.55 + rng() * 0.35,
        k: 0.18 + depth * 0.3,
      });
    }
    // mist bands near the castle base
    G.mist = [];
    for (var m = 0; m < 6; m++) {
      G.mist.push({ x: rng() * W, y: (0.86 + rng() * 0.1) * H, w: (0.6 + rng() * 0.6) * W, h: (0.05 + rng() * 0.05) * H, v: (rng() - 0.5) * 16 * U, a: 0.07 + rng() * 0.08 });
    }
    A.mist = (function () {
      var k = makeCanvas(256, 64);
      var g = k.x.createRadialGradient(128, 128, 0, 128, 128, 128);
      g.addColorStop(0, "rgba(150,170,225,1)");
      g.addColorStop(0.6, "rgba(150,170,225,0.35)");
      g.addColorStop(1, "rgba(150,170,225,0)");
      k.x.setTransform(DPR, 0, 0, DPR * 0.25, 0, 0);
      k.x.fillStyle = g;
      k.x.fillRect(0, 0, 256, 256);
      return k.c;
    })();
  }

  // ------------------------------------------------------------------
  // Section 1 art: an original castle (observatory dome, clock tower,
  // great hall, viaduct) on a rocky hill, plus far hills and a pine ridge.
  // ------------------------------------------------------------------
  function buildCastle() {
    var rng = mulberry32(777);
    var cwPx = W * L.castle.w; // width of the 1000-unit core
    var u = cwPx / 1000;
    G.castle = { u: u, x: W * L.castle.x, base: H * L.castle.base };

    var body = new Path2D();
    function rect(x0, y0, x1, y1) { body.rect(x0, y0, x1 - x0, y1 - y0); }
    function poly(pts) {
      body.moveTo(pts[0][0], pts[0][1]);
      for (var i = 1; i < pts.length; i++) body.lineTo(pts[i][0], pts[i][1]);
      body.closePath();
    }
    function merlons(x0, x1, y, mw, mh, gap) {
      for (var x = x0; x + mw <= x1 + 0.1; x += mw + gap) rect(x, y - mh, x + mw, y + 1);
    }
    // rocky hill (extends far down so the push and tilt never show its bottom)
    var hillPath = new Path2D();
    var hill = [[-760, 900], [-760, 10]];
    var hx = [-700, -620, -540, -470, -400, -330, -250, -160, -60, 40, 140, 240, 330, 420, 500, 580, 660, 760];
    var hy = [-30, -70, -96, -128, -152, -168, -182, -192, -198, -199, -194, -186, -170, -150, -128, -96, -54, 0];
    for (var i = 0; i < hx.length; i++) hill.push([hx[i], hy[i] + (rng() - 0.5) * 14]);
    hill.push([760, 900]);
    hillPath.moveTo(hill[0][0], hill[0][1]);
    for (var hi = 1; hi < hill.length; hi++) hillPath.lineTo(hill[hi][0], hill[hi][1]);
    hillPath.closePath();
    // a few rock ledges for texture
    var ledges = [];
    for (var li = 0; li < 9; li++) {
      var lx = -620 + rng() * 1240;
      var ly = -150 + rng() * 380 + Math.abs(lx) * 0.12;
      ledges.push([lx, ly, 50 + rng() * 120]);
    }
    // curtain wall with crenellations
    rect(-400, -300, 420, 60);
    merlons(-400, 420, -300, 16, 14, 11);
    // far-left turret with a cone roof
    rect(-450, -360, -398, 60);
    poly([[-462, -360], [-424, -462], [-386, -360]]);
    // observatory tower: round keep with a dome, ring balcony and finial
    rect(-352, -470, -248, 60);
    rect(-362, -492, -238, -470);
    merlons(-362, -238, -492, 12, 12, 9);
    body.moveTo(-352, -492);
    body.ellipse(-300, -492, 52, 50, 0, Math.PI, 0, false);
    body.closePath();
    rect(-302.5, -566, -297.5, -538);
    body.moveTo(-292, -570);
    body.arc(-300, -570, 8, 0, Math.PI * 2);
    // back wing (behind the hall)
    rect(-250, -360, -170, -200);
    poly([[-256, -360], [-210, -410], [-164, -360]]);
    // great hall with a long roof and a slender fleche
    rect(-200, -398, 86, 60);
    poly([[-212, -398], [-182, -472], [62, -472], [96, -398]]);
    rect(-74, -500, -46, -470);
    poly([[-78, -500], [-60, -612], [-42, -500]]);
    // buttresses along the hall
    [-206, -150, -95, -40, 15, 70].forEach(function (bx) { poly([[bx, 60], [bx, -330], [bx + 10, -330], [bx + 20, 60]]); });
    // clock tower: the tallest, with pinnacles and a long spire
    rect(108, -560, 192, 60);
    rect(100, -580, 200, -560);
    merlons(100, 200, -580, 12, 13, 10);
    poly([[100, -580], [106, -612], [112, -580]]);
    poly([[188, -580], [194, -612], [200, -580]]);
    poly([[116, -580], [150, -800], [184, -580]]);
    // right tower with a cone roof
    rect(258, -428, 332, 60);
    poly([[248, -428], [295, -548], [342, -428]]);
    rect(292.5, -572, 297.5, -548);
    // small turret on the wall's right end
    rect(380, -338, 424, 60);
    poly([[372, -338], [402, -402], [432, -338]]);
    // viaduct with arches and a gatehouse
    rect(424, -246, 650, -222);
    for (var bay = 0; bay < 4; bay++) {
      var x0 = 430 + bay * 56;
      var x1 = x0 + 44;
      body.moveTo(x0, -222);
      body.lineTo(x1, -222);
      body.lineTo(x1, -196);
      body.arc((x0 + x1) / 2, -196, (x1 - x0) / 2, 0, Math.PI, true);
      body.closePath();
      rect(x1, -222, x1 + 12, 60);
    }
    rect(418, -222, 430, 60);
    rect(650, -310, 704, 60);
    poly([[642, -310], [677, -372], [712, -310]]);
    G.castleBody = body;

    // lit windows (castle units): [x, y, w, h, arched]
    G.windows = [
      [-300, -510, 4, 26, 0], // dome slit
      [-318, -430, 9, 16, 1], [-284, -430, 9, 16, 1], [-300, -360, 10, 18, 1], [-318, -290, 9, 16, 1],
      [-424, -320, 8, 14, 1], [-424, -260, 8, 14, 1],
      [-210, -320, 9, 14, 1],
      [-172, -372, 15, 54, 1], [-117, -372, 15, 54, 1], [-62, -372, 15, 54, 1], [-7, -372, 15, 54, 1], [48, -372, 15, 54, 1],
      [-60, -490, 6, 10, 1],
      [150, -540, 14, 26, 1], [150, -430, 10, 18, 1], [150, -360, 10, 18, 1], [150, -280, 10, 18, 1],
      [295, -400, 10, 18, 1], [295, -330, 10, 18, 1], [295, -260, 10, 18, 1],
      [402, -300, 8, 13, 1],
      [677, -280, 9, 16, 1], [677, -220, 9, 16, 1],
      [-360, -230, 7, 10, 0], [-250, -240, 7, 10, 0], [-130, -240, 7, 10, 0], [210, -240, 7, 10, 0], [350, -250, 7, 10, 0],
    ];
    G.clock = { x: 150, y: -486, r: 17 };
    // lanterns on a winding path down the hill
    G.lanterns = [[662, -36], [604, -14], [546, 8], [488, 30], [424, 52], [356, 74], [288, 98], [220, 122], [150, 146], [80, 170], [8, 194], [-64, 218]];

    // prerender the castle silhouette with a moonlit rim
    var spanL = -780, spanR = 780, top = -820, bottom = 260;
    var cwid = (spanR - spanL) * u;
    var chei = (bottom - top) * u;
    var cc = makeCanvas(cwid, chei);
    var x = cc.x;
    x.translate(-spanL * u, -top * u);
    x.scale(u, u);
    x.fillStyle = "rgba(92,112,178,0.85)";
    x.fill(body);
    x.save();
    x.translate(-2.2, 2.2);
    var bg = x.createLinearGradient(0, -800, 0, 100);
    bg.addColorStop(0, "#0e1a44");
    bg.addColorStop(0.55, "#09122f");
    bg.addColorStop(1, "#050a1c");
    x.fillStyle = bg;
    x.fill(body);
    x.restore();
    // the hill in front of the castle's foundations: deep blue, never black
    x.fillStyle = "rgba(80,100,170,0.7)";
    x.fill(hillPath);
    x.save();
    x.translate(-2.5, 3);
    var hg = x.createLinearGradient(0, -220, 0, 500);
    hg.addColorStop(0, "#101b48");
    hg.addColorStop(0.4, "#0d1740");
    hg.addColorStop(1, "#0b1438");
    x.fillStyle = hg;
    x.fill(hillPath);
    x.restore();
    ledges.forEach(function (lg) {
      x.strokeStyle = "rgba(90,110,180,0.22)";
      x.lineWidth = 2.2;
      x.beginPath();
      x.moveTo(lg[0] - lg[2] / 2, lg[1] + 6);
      x.quadraticCurveTo(lg[0], lg[1] - 8, lg[0] + lg[2] / 2, lg[1] + 4);
      x.stroke();
    });

    // clock face
    x.fillStyle = "rgba(255,214,140,0.28)";
    x.beginPath();
    x.arc(G.clock.x, G.clock.y, G.clock.r, 0, Math.PI * 2);
    x.fill();
    x.strokeStyle = "rgba(255,220,160,0.55)";
    x.lineWidth = 2;
    x.stroke();
    x.beginPath();
    x.moveTo(G.clock.x, G.clock.y);
    x.lineTo(G.clock.x, G.clock.y - 12);
    x.moveTo(G.clock.x, G.clock.y);
    x.lineTo(G.clock.x + 8, G.clock.y + 3);
    x.stroke();
    A.castle = cc.c;
    G.castleImg = { spanL: spanL, top: top, w: cwid, h: chei };

    // far hills (full width), behind the castle
    var fh = makeCanvas(W * 1.3, H * 0.6);
    var fx = fh.x;
    var g1 = fx.createLinearGradient(0, 0, 0, H * 0.6);
    g1.addColorStop(0, "#16255a");
    g1.addColorStop(0.5, "#0f1a44");
    g1.addColorStop(1, "#0a1234");
    fx.fillStyle = g1;
    fx.beginPath();
    fx.moveTo(0, H * 0.6);
    var steps = 48;
    for (var s = 0; s <= steps; s++) {
      var px = (s / steps) * W * 1.3;
      var py = H * 0.6 * (0.62 + 0.07 * Math.sin(s * 0.33 + 1.3) + 0.025 * Math.sin(s * 0.9 + 0.4) + (rng() - 0.5) * 0.006);
      fx.lineTo(px, py);
    }
    fx.lineTo(W * 1.3, H * 0.6);
    fx.closePath();
    fx.fill();
    A.farHills = fh.c;

    // foreground ridge with pines (full width)
    var rh = H * 0.2;
    var fr = makeCanvas(W * 1.3, rh);
    var rx = fr.x;
    rx.fillStyle = "#0a1234";
    rx.beginPath();
    rx.moveTo(0, rh);
    for (var r = 0; r <= 30; r++) {
      var qx = (r / 30) * W * 1.3;
      var qy = rh * (0.62 + 0.1 * Math.sin(r * 0.7 + 0.4) + (rng() - 0.5) * 0.05);
      rx.lineTo(qx, qy);
    }
    rx.lineTo(W * 1.3, rh);
    rx.closePath();
    rx.fill();
    var nP = Math.round(14 * (W / 1080));
    for (var p = 0; p < nP; p++) {
      var ex = rng();
      if (ex > 0.3 && ex < 0.7 && rng() < 0.75) continue; // keep the centre open
      var tx = ex * W * 1.3;
      var th = (0.12 + rng() * 0.2) * rh;
      var tw = th * (0.28 + rng() * 0.08);
      var tb = rh * (0.7 + rng() * 0.08);
      for (var tier = 0; tier < 4; tier++) {
        var ty = tb - (th * tier) / 4.2;
        var wd = tw * (1 - tier * 0.2);
        rx.beginPath();
        rx.moveTo(tx - wd / 2, ty);
        rx.lineTo(tx, ty - th * 0.42);
        rx.lineTo(tx + wd / 2, ty);
        rx.closePath();
        rx.fill();
      }
      rx.fillRect(tx - tw * 0.05, tb - 2, tw * 0.1, rh - tb + 2);
    }
    A.ridge = fr.c;
  }

  // ------------------------------------------------------------------
  // Golden dust drifting upward (far layer in section 1, near layer later)
  // ------------------------------------------------------------------
  function buildDust() {
    var rng = mulberry32(4242);
    var area = (W * H) / (1080 * 1920);
    function make(n, near) {
      var out = [];
      for (var i = 0; i < n; i++) {
        out.push({
          x: rng() * W,
          y: rng() * (H + 80 * U),
          v: (near ? 30 + rng() * 40 : 14 + rng() * 26) * U,
          ax: (6 + rng() * 22) * U,
          f: 0.08 + rng() * 0.25,
          ph: rng() * Math.PI * 2,
          r: (near ? 3 + rng() * 5 : 1.8 + rng() * 3.2) * U,
          a: near ? 0.25 + rng() * 0.3 : 0.45 + rng() * 0.5,
          tw: 0.6 + rng() * 1.6,
        });
      }
      return out;
    }
    G.dustFar = make(Math.round(190 * area), false);
    G.dustNear = make(Math.round(22 * area), true);
  }
  function drawDust(ctx, list, t, alphaMul, k) {
    var span = H + 80 * U;
    ctx.globalCompositeOperation = "lighter";
    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      var y = d.y - d.v * t;
      y = ((y % span) + span) % span - 40 * U;
      var x = d.x + Math.sin(t * d.f * 6.283 + d.ph) * d.ax;
      var a = d.a * (0.6 + 0.4 * Math.sin(t * d.tw * 3.1 + d.ph * 2)) * alphaMul;
      sprite(ctx, A.dotGold, x, y, d.r * 3, a);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------
  // Section 2: floating candles at three depths
  // ------------------------------------------------------------------
  function candleSprite(scale, blur) {
    var bw = 26 * scale * U;
    var bh = 120 * scale * U;
    var pad = 12 * U;
    var k = makeCanvas(bw + pad * 2, bh + pad * 2);
    var x = k.x;
    if (blur > 0) x.filter = "blur(" + blur.toFixed(2) + "px)";
    var x0 = pad;
    var y0 = pad;
    var g = x.createLinearGradient(x0, 0, x0 + bw, 0);
    g.addColorStop(0, "#fff4dc");
    g.addColorStop(0.35, "#f6e7c6");
    g.addColorStop(0.75, "#cdb590");
    g.addColorStop(1, "#8f7a5c");
    x.fillStyle = g;
    x.beginPath();
    x.moveTo(x0, y0 + bw * 0.12);
    x.lineTo(x0, y0 + bh);
    x.ellipse(x0 + bw / 2, y0 + bh, bw / 2, bw * 0.12, 0, Math.PI, 0, true);
    x.lineTo(x0 + bw, y0 + bw * 0.12);
    x.closePath();
    x.fill();
    // warm light on the top from the flame
    var tg = x.createLinearGradient(0, y0, 0, y0 + bh * 0.35);
    tg.addColorStop(0, "rgba(255,200,120,0.55)");
    tg.addColorStop(1, "rgba(255,200,120,0)");
    x.fillStyle = tg;
    x.fillRect(x0, y0, bw, bh * 0.35);
    // top rim
    x.fillStyle = "#fff8e8";
    x.beginPath();
    x.ellipse(x0 + bw / 2, y0 + bw * 0.12, bw / 2, bw * 0.12, 0, 0, Math.PI * 2);
    x.fill();
    // drips
    x.fillStyle = "#fbf0d6";
    [[0.15, 0.22], [0.62, 0.34], [0.86, 0.16]].forEach(function (d) {
      var dx = x0 + bw * d[0];
      var dl = bh * d[1];
      x.beginPath();
      x.moveTo(dx - bw * 0.07, y0 + bw * 0.1);
      x.lineTo(dx - bw * 0.07, y0 + dl);
      x.arc(dx, y0 + dl, bw * 0.07, Math.PI, 0, true);
      x.lineTo(dx + bw * 0.07, y0 + bw * 0.1);
      x.fill();
    });
    // wick
    x.strokeStyle = "#2a1a0e";
    x.lineWidth = Math.max(1, bw * 0.06);
    x.beginPath();
    x.moveTo(x0 + bw / 2, y0 + bw * 0.12);
    x.lineTo(x0 + bw / 2 + bw * 0.03, y0 - bw * 0.18);
    x.stroke();
    return { img: k.c, w: bw + pad * 2, h: bh + pad * 2, topX: pad + bw / 2, topY: pad - bw * 0.18, bw: bw };
  }
  function flameSprite() {
    var s = 64;
    var k = makeCanvas(s, s * 2);
    var x = k.x;
    var g = x.createRadialGradient(s / 2, s * 1.35, 1, s / 2, s * 1.2, s * 0.75);
    g.addColorStop(0, "rgba(255,255,245,1)");
    g.addColorStop(0.25, "rgba(255,236,170,1)");
    g.addColorStop(0.55, "rgba(255,170,60,0.9)");
    g.addColorStop(1, "rgba(255,120,30,0)");
    x.fillStyle = g;
    x.beginPath();
    x.moveTo(s / 2, s * 0.15);
    x.bezierCurveTo(s * 0.62, s * 0.7, s * 0.82, s * 1.1, s * 0.78, s * 1.42);
    x.bezierCurveTo(s * 0.74, s * 1.8, s * 0.26, s * 1.8, s * 0.22, s * 1.42);
    x.bezierCurveTo(s * 0.18, s * 1.1, s * 0.38, s * 0.7, s / 2, s * 0.15);
    x.fill();
    return k.c;
  }
  function buildCandles() {
    A.flame = flameSprite();
    A.candleTiers = [candleSprite(0.62, 1.8 * U), candleSprite(0.95, 0.7 * U), candleSprite(1.32, 0)];
    function grow(b, mx, my) { return { x: b.x - mx, y: b.y - my, w: b.w + mx * 2, h: b.h + my * 2 }; }
    function inside(b, x, y) { return x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h; }
    // Text zones, each with the time its text (or its sparkles) first needs the space.
    var zones = [];
    zones.push({ box: grow(G.title.box, 0.06 * W, 0.03 * H), need: SYNC.burst + 0.7 }); // sparkles gather from the burst
    var rollW = G.paper.w * 1.05 + G.paper.roll * 1.8;
    zones.push({ box: grow({ x: W / 2 - rollW / 2, y: G.paper.y, w: rollW, h: G.paper.h }, 0.05 * W, 0.035 * H), need: SECTIONS.scroll[0] });
    if (G.end) {
      // the end line's whole band, edge to edge: a candle beside the text reads as a stray bar on the end card
      var eb = grow(G.end.box, 0.05 * W, 0.025 * H);
      zones.push({ box: { x: -W, y: eb.y, w: 3 * W, h: eb.h }, need: SECTIONS.scroll[0] }); // gone with the parchment's, so the seal and end card stay clean
    }
    var moon = grow({ x: G.moon.x - G.moon.r, y: G.moon.y - G.moon.r, w: G.moon.r * 2, h: G.moon.r * 2 }, 0.03 * W, 0.03 * H);
    var C = L.candles;
    var list = [];
    var tiers = [
      { tier: 0, z: 0.45, n: C.far, minD: 0.09 },
      { tier: 1, z: 0.7, n: C.mid, minD: 0.12 },
      { tier: 2, z: 1.0, n: C.near, minD: 0.16 },
    ];
    // Pass 1 keeps every text zone clear for the whole film. Pass 2 (own seed, so pass 1 never changes) fills a
    // tier that came up short, e.g. 1:1 with a two-line title, with candles that may sit in a text zone during
    // the candle beat and fade out before that zone's text needs it.
    function place(rng, T, want, fill) {
      var placed = 0;
      for (var tries = 0; tries < 900 && placed < want; tries++) {
        var nx = 0.05 + rng() * 0.9;
        var ny = C.yMin + rng() * (C.yMax - C.yMin);
        if (T.tier === 2 && nx > 0.24 && nx < 0.76) continue; // near candles frame the edges
        if (T.tier === 2 && (ny > 0.5 || ny < C.yMin + 0.06)) continue;
        var x = nx * W;
        var y = ny * H;
        var spr = A.candleTiers[T.tier];
        var halfH = spr.h * 0.5 + 18 * U;
        var halfW = spr.bw * 0.5 + 6 * U;
        if (y - halfH < 0.015 * H || x - halfW < 0 || x + halfW > W) continue;
        var probes = [[x, y], [x, y - halfH], [x, y + halfH], [x - halfW, y], [x + halfW, y]];
        var hitMoon = false;
        var need = Infinity;
        probes.forEach(function (q) {
          if (inside(moon, q[0], q[1])) hitMoon = true;
          zones.forEach(function (zn) { if (inside(zn.box, q[0], q[1])) need = Math.min(need, zn.need); });
        });
        if (hitMoon || (need < Infinity && !fill)) continue;
        var ok = true;
        for (var j = 0; j < list.length && ok; j++) {
          var o = list[j];
          var dx = (o.x - x) / Math.min(W, H);
          var dy = (o.y - y) / Math.min(W, H);
          if (Math.sqrt(dx * dx + dy * dy) < T.minD * (o.tier === T.tier ? 1 : 0.55)) ok = false;
          // candles on different depths must not overlap, or two read as one double-length candle
          var os = A.candleTiers[o.tier];
          if (o.tier !== T.tier && Math.abs(o.x - x) < (spr.bw + os.bw) / 2 + 8 * U && Math.abs(o.y - y) < (spr.h + os.h) / 2) ok = false;
        }
        if (!ok) continue;
        var t0 = SECTIONS.candles[0] + rng() * 0.95 + (2 - T.tier) * 0.1;
        var dur = 2.0 + rng() * 0.6 - T.tier * 0.15;
        // a fill candle must be fully in before it fades, so it only goes where its zone is needed late enough
        if (need < Infinity && need < t0 + dur * 0.7 + 0.5) continue;
        list.push({
          tier: T.tier,
          z: T.z,
          x: x,
          y: y,
          t0: t0,
          dur: dur,
          drop: (0.16 + rng() * 0.14 + T.z * 0.12) * H,
          bob: (4 + rng() * 5) * U * T.z,
          bf: 0.12 + rng() * 0.12,
          ph: rng() * Math.PI * 2,
          seed: rng() * 100,
          fade: need < Infinity ? [need - 0.5, need] : null,
        });
        placed++;
      }
      return placed;
    }
    var rng = mulberry32(31337);
    var short = tiers.map(function (T) { return T.n - place(rng, T, T.n, false); });
    var rngFill = mulberry32(7331);
    tiers.forEach(function (T, i) { if (short[i] > 0) place(rngFill, T, short[i], true); });
    list.sort(function (a, b) { return a.z - b.z; });
    G.candles = list;
  }
  function drawCandles(ctx, t, cam) {
    for (var i = 0; i < G.candles.length; i++) {
      var c = G.candles[i];
      var u = prog(t, c.t0, c.t0 + c.dur);
      if (u <= 0) continue;
      var e = ease.p3o(u);
      var spr = A.candleTiers[c.tier];
      var y = c.y - (1 - e) * c.drop + Math.sin(t * c.bf * 6.283 + c.ph) * c.bob + cam.tilt * 0.12 * c.z;
      var x = c.x + Math.sin(t * c.bf * 3.7 + c.ph * 1.3) * 2.5 * U * c.z;
      var a = clamp01(u * 3) * (c.tier === 0 ? 0.75 : c.tier === 1 ? 0.9 : 1);
      if (c.fade) a *= 1 - ease.p2io(prog(t, c.fade[0], c.fade[1]));
      if (a <= 0.002) continue;
      var fl = noise1(t * 7.5 + c.seed);
      var fl2 = noise1(t * 13 + c.seed * 3);
      // halo
      ctx.globalCompositeOperation = "lighter";
      var hr = (150 + 30 * fl) * U * c.z;
      sprite(ctx, A.halo, x, y - spr.h * 0.5 + spr.topY, hr, a * (0.75 + 0.25 * fl));
      ctx.globalCompositeOperation = "source-over";
      // body
      ctx.globalAlpha = a;
      ctx.drawImage(spr.img, x - spr.topX, y - spr.h * 0.5, spr.w, spr.h);
      // flame
      var fx = x - spr.topX + spr.topX + (fl2 - 0.5) * spr.bw * 0.12;
      var fy = y - spr.h * 0.5 + spr.topY;
      var fh = spr.bw * (1.85 + 0.4 * fl);
      var fw = spr.bw * (0.72 + 0.1 * fl2);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = a * (0.85 + 0.15 * fl);
      ctx.drawImage(A.flame, fx - fw / 2, fy - fh * 0.82, fw, fh);
      sprite(ctx, A.dotWarm, fx, fy - fh * 0.3, spr.bw * 1.5, a * 0.6);
      ctx.globalCompositeOperation = "source-over";
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------
  // Section 2: wand-stroke light trail along a spline that ends on the title
  // ------------------------------------------------------------------
  function buildTrail() {
    var pts = L.trail.map(function (p) { return [p[0] * W, p[1] * H]; });
    pts[pts.length - 1] = [G.title.cx, G.title.cy];
    var samples = [];
    function cr(p0, p1, p2, p3, t) {
      var t2 = t * t;
      var t3 = t2 * t;
      return [
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ];
    }
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[Math.max(0, i - 1)];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[Math.min(pts.length - 1, i + 2)];
      for (var s = 0; s < 80; s++) samples.push(cr(p0, p1, p2, p3, s / 80));
    }
    samples.push(pts[pts.length - 1]);
    var len = [0];
    for (var k = 1; k < samples.length; k++) {
      var dx = samples[k][0] - samples[k - 1][0];
      var dy = samples[k][1] - samples[k - 1][1];
      len.push(len[k - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    var total = len[len.length - 1];
    // resample at equal arc length
    var N = 600;
    var eq = [];
    var j = 0;
    for (var n = 0; n <= N; n++) {
      var target = (n / N) * total;
      while (j < len.length - 2 && len[j + 1] < target) j++;
      var seg = len[j + 1] - len[j] || 1;
      var f = (target - len[j]) / seg;
      eq.push([lerp(samples[j][0], samples[j + 1][0], f), lerp(samples[j][1], samples[j + 1][1], f)]);
    }
    G.trail = { pts: eq, N: N, t0: SYNC.trail_start, t1: SYNC.trail_end, tail: 0.42 };
    var rng = mulberry32(555);
    G.sparks = [];
    for (var m = 0; m < 130; m++) {
      G.sparks.push({
        tb: G.trail.t0 + 0.1 + ((G.trail.t1 - G.trail.t0 - 0.1) * m) / 130 + rng() * 0.02,
        vx: (rng() - 0.5) * 70 * U,
        vy: (rng() - 0.35) * 60 * U,
        life: 0.55 + rng() * 0.7,
        r: (1.2 + rng() * 2.2) * U,
      });
    }
  }
  function trailHead(t) {
    return ease.p2io(prog(t, G.trail.t0, G.trail.t1));
  }
  function trailPt(s) {
    var f = clamp01(s) * G.trail.N;
    var i = Math.min(G.trail.N - 1, Math.floor(f));
    var r = f - i;
    var a = G.trail.pts[i];
    var b = G.trail.pts[i + 1];
    return [lerp(a[0], b[0], r), lerp(a[1], b[1], r)];
  }
  function drawTrail(ctx, t) {
    var T = G.trail;
    if (t < T.t0 || t > T.t1 + 0.9) return;
    var h = trailHead(t);
    var retract = ease.p2i(prog(t, T.t1, T.t1 + 0.35));
    var tailLen = T.tail * (1 - retract);
    var s0 = Math.max(0, h - tailLen);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    var segs = tailLen > 0.002 ? 110 : 0; // a fully retracted tail draws nothing
    var fadeTail = 1 - retract;
    var prev = trailPt(s0);
    for (var i = 1; i <= segs; i++) {
      var s = s0 + ((h - s0) * i) / segs;
      var p = trailPt(s);
      var u = tailLen > 0 ? (s - (h - tailLen)) / tailLen : 1;
      u = clamp01(u);
      var w = (1.1 + 6.5 * Math.pow(u, 1.5)) * U;
      var a = Math.pow(u, 1.2) * fadeTail;
      ctx.strokeStyle = rgba(ACC, 0.16 * a);
      ctx.lineWidth = w * 6;
      ctx.beginPath();
      ctx.moveTo(prev[0], prev[1]);
      ctx.lineTo(p[0], p[1]);
      ctx.stroke();
      ctx.strokeStyle = rgba(ACC_LIGHT, 0.85 * a);
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(prev[0], prev[1]);
      ctx.lineTo(p[0], p[1]);
      ctx.stroke();
      prev = p;
    }
    // the head
    var hp = trailPt(h);
    var headA = 1 - retract;
    sprite(ctx, A.dotGold, hp[0], hp[1], 46 * U, 0.7 * headA);
    sprite(ctx, A.flareGold, hp[0], hp[1], 40 * U, 0.9 * headA);
    // sparks shed by the head
    for (var k = 0; k < G.sparks.length; k++) {
      var sp = G.sparks[k];
      var age = t - sp.tb;
      if (age < 0 || age > sp.life) continue;
      var bp = trailPt(trailHead(sp.tb));
      var x = bp[0] + sp.vx * age;
      var y = bp[1] + sp.vy * age + 18 * U * age * age;
      var aa = Math.pow(1 - age / sp.life, 1.5);
      sprite(ctx, A.dotPale, x, y, sp.r * 3, aa);
    }
    // the burst flash where the stroke ends
    if (t > T.t1 - 0.05) {
      var bu = prog(t, T.t1 - 0.05, T.t1 + 0.6);
      var end = trailPt(1);
      sprite(ctx, A.dotGold, end[0], end[1], (40 + 220 * ease.p3o(bu)) * U, 0.9 * (1 - bu));
      sprite(ctx, A.flareGold, end[0], end[1], (60 + 240 * ease.p3o(bu)) * U, 1 - bu);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------
  // Section 3: sparkles burst, then gather into the title glyphs
  // ------------------------------------------------------------------
  function buildSparkles() {
    var pts = G.titlePts;
    var n = pts.length;
    var rng = mulberry32(2024);
    var end = trailPt(1);
    var box = G.title.box;
    var S = { n: n, t0: SYNC.burst };
    ["bx", "by", "dx", "dy", "v", "kd", "tg", "dg", "tx", "ty", "c", "r", "hue"].forEach(function (k) { S[k] = new Float32Array(n); });
    for (var i = 0; i < n; i++) {
      var a = rng() * Math.PI * 2;
      S.bx[i] = end[0] + (rng() - 0.5) * 10 * U;
      S.by[i] = end[1] + (rng() - 0.5) * 10 * U;
      S.dx[i] = Math.cos(a);
      S.dy[i] = Math.sin(a) * 0.8;
      S.v[i] = (180 + Math.pow(rng(), 0.7) * 820) * U * (ASPECT === "16:9" ? 1.2 : 1);
      S.kd[i] = 2.6 + rng() * 1.6;
      S.tx[i] = pts[i][0];
      S.ty[i] = pts[i][1];
      var xn = box.w > 0 ? clamp01((pts[i][0] - box.x) / box.w) : 0.5;
      S.tg[i] = 5.72 + 0.72 * xn + 0.18 * rng();
      S.dg[i] = 0.72 + 0.28 * rng();
      S.c[i] = (rng() - 0.5) * 0.7;
      S.r[i] = (1.3 + rng() * 2.4) * U;
      S.hue[i] = rng();
    }
    G.spark = S;
    G.titleReveal = { a: SYNC.title_reveal, b: SYNC.title_reveal + 0.85 };
    // shimmer points that keep twinkling on the finished title
    var sh = [];
    var K = Math.min(n, Math.round(70 * Math.sqrt((W * H) / (1080 * 1920))));
    for (var k = 0; k < K; k++) {
      var p = pts[Math.floor(rng() * n)];
      sh.push({ x: p[0], y: p[1], f: 0.22 + rng() * 0.5, ph: rng(), r: (6 + rng() * 12) * U, big: rng() < 0.3 });
    }
    G.shimmer = sh;
  }
  function sparkPos(i, t, out) {
    var S = G.spark;
    var tb = Math.min(t, S.tg[i]) - S.t0;
    var k = S.kd[i];
    var dist = (S.v[i] * (1 - Math.exp(-k * tb))) / k;
    var bx = S.bx[i] + S.dx[i] * dist;
    var by = S.by[i] + S.dy[i] * dist + 22 * U * tb * tb;
    if (t <= S.tg[i]) {
      out[0] = bx;
      out[1] = by;
      out[2] = 0;
      return;
    }
    var u = clamp01((t - S.tg[i]) / S.dg[i]);
    var e = ease.p3io(u);
    var mx = (bx + S.tx[i]) / 2;
    var my = (by + S.ty[i]) / 2;
    var vx = S.tx[i] - bx;
    var vy = S.ty[i] - by;
    var cx = mx - vy * S.c[i];
    var cy = my + vx * S.c[i];
    var o = 1 - e;
    out[0] = o * o * bx + 2 * o * e * cx + e * e * S.tx[i];
    out[1] = o * o * by + 2 * o * e * cy + e * e * S.ty[i];
    out[2] = u;
  }
  function drawTitleImage(ctx, alpha, glowA, revealFront) {
    var T = G.title;
    if (alpha <= 0.002) return;
    if (glowA > 0) {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = Math.min(1, glowA * alpha);
      ctx.drawImage(A.titleGlow, T.x0, T.y0, T.bw, T.bh);
      ctx.globalCompositeOperation = "source-over";
    }
    if (revealFront != null && revealFront < 1.2) {
      // soft left-to-right reveal through a scratch canvas
      var s = A.scratch.x;
      resetCtx(s);
      s.clearRect(0, 0, W, H);
      s.drawImage(A.title, T.x0, T.y0, T.bw, T.bh);
      s.globalCompositeOperation = "destination-in";
      var bx = T.box.x;
      var bw = T.box.w;
      var fx = bx + bw * revealFront;
      var soft = bw * 0.22 + 40 * U;
      var g = s.createLinearGradient(fx - soft, 0, fx, 0);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      s.fillStyle = g;
      s.fillRect(0, 0, W, H);
      s.globalCompositeOperation = "source-over";
      ctx.globalAlpha = alpha;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(A.scratch.c, 0, 0);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    } else {
      ctx.globalAlpha = alpha;
      ctx.drawImage(A.title, T.x0, T.y0, T.bw, T.bh);
    }
    ctx.globalAlpha = 1;
  }
  function drawSparkles(ctx, t) {
    var S = G.spark;
    var out = [0, 0, 0];
    ctx.globalCompositeOperation = "lighter";
    var burstA = 1 - 0.35 * prog(t, SYNC.burst, SYNC.burst + 0.7);
    for (var i = 0; i < S.n; i++) {
      var ta = S.tg[i] + S.dg[i];
      if (t > ta + 0.5) continue;
      sparkPos(i, t, out);
      var a;
      var r = S.r[i];
      if (out[2] < 1) {
        a = burstA * (0.65 + 0.35 * Math.sin(t * 9 + i));
        if (out[2] > 0.85) r *= 1 + (out[2] - 0.85) * 4;
      } else {
        var after = prog(t, ta, ta + 0.5);
        a = 1 - after;
        r *= 1.6 * (1 - after * 0.7);
      }
      var img = S.hue[i] < 0.6 ? A.dotGold : A.dotPale;
      sprite(ctx, img, out[0], out[1], r * 3, a);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }
  function drawShimmer(ctx, t, mul) {
    if (mul <= 0) return;
    ctx.globalCompositeOperation = "lighter";
    for (var i = 0; i < G.shimmer.length; i++) {
      var s = G.shimmer[i];
      var w = Math.sin((t * s.f + s.ph) * Math.PI * 2);
      if (w <= 0) continue;
      var a = Math.pow(w, 8) * mul;
      if (a < 0.01) continue;
      sprite(ctx, s.big ? A.flareGold : A.dotPale, s.x, s.y, s.r * (s.big ? 1.6 : 0.8), a);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------
  // Section 4: parchment, rollers, tagline ink, wax seal
  // ------------------------------------------------------------------
  function buildScroll() {
    var rng = mulberry32(8080);
    var pw = G.paper.w;
    var ph = G.paper.h;
    var k = makeCanvas(pw, ph);
    var x = k.x;
    // irregular side edges
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(pw, 0);
    for (var i = 0; i <= 24; i++) x.lineTo(pw - (rng() * 4 + 1) * U, (ph * i) / 24);
    x.lineTo(0, ph);
    for (var j = 24; j >= 0; j--) x.lineTo((rng() * 4 + 1) * U, (ph * j) / 24);
    x.closePath();
    x.clip();
    var base = x.createLinearGradient(0, 0, 0, ph);
    base.addColorStop(0, "#efdcae");
    base.addColorStop(0.5, "#e8d19e");
    base.addColorStop(1, "#dcbf88");
    x.fillStyle = base;
    x.fillRect(0, 0, pw, ph);
    // stains
    for (var s = 0; s < 26; s++) {
      var sx = rng() * pw;
      var sy = rng() * ph;
      var sr = (0.04 + rng() * 0.22) * pw;
      var sg = x.createRadialGradient(sx, sy, 0, sx, sy, sr);
      var sa = 0.03 + rng() * 0.07;
      sg.addColorStop(0, "rgba(150,100,45," + sa.toFixed(3) + ")");
      sg.addColorStop(1, "rgba(150,100,45,0)");
      x.fillStyle = sg;
      x.fillRect(sx - sr, sy - sr, sr * 2, sr * 2);
    }
    // fibres
    x.lineWidth = 0.7 * U;
    for (var f = 0; f < Math.round(700 * (pw * ph) / (864 * 250)); f++) {
      var fx = rng() * pw;
      var fy = rng() * ph;
      var fl = (4 + rng() * 16) * U;
      var fa = (rng() - 0.5) * 0.5;
      x.strokeStyle = "rgba(120,80,40," + (0.04 + rng() * 0.08).toFixed(3) + ")";
      x.beginPath();
      x.moveTo(fx, fy);
      x.lineTo(fx + Math.cos(fa) * fl, fy + Math.sin(fa) * fl);
      x.stroke();
    }
    // specks
    for (var p = 0; p < 220; p++) {
      x.fillStyle = "rgba(90,60,30," + (0.08 + rng() * 0.2).toFixed(3) + ")";
      x.fillRect(rng() * pw, rng() * ph, (0.6 + rng() * 1.4) * U, (0.6 + rng() * 1.4) * U);
    }
    // aged edges
    var eL = x.createLinearGradient(0, 0, pw * 0.1, 0);
    eL.addColorStop(0, "rgba(120,70,25,0.45)");
    eL.addColorStop(1, "rgba(120,70,25,0)");
    x.fillStyle = eL;
    x.fillRect(0, 0, pw * 0.1, ph);
    var eR = x.createLinearGradient(pw, 0, pw * 0.9, 0);
    eR.addColorStop(0, "rgba(120,70,25,0.45)");
    eR.addColorStop(1, "rgba(120,70,25,0)");
    x.fillStyle = eR;
    x.fillRect(pw * 0.9, 0, pw * 0.1, ph);
    var eT = x.createLinearGradient(0, 0, 0, ph * 0.18);
    eT.addColorStop(0, "rgba(110,65,25,0.35)");
    eT.addColorStop(1, "rgba(110,65,25,0)");
    x.fillStyle = eT;
    x.fillRect(0, 0, pw, ph * 0.18);
    var eB = x.createLinearGradient(0, ph, 0, ph * 0.82);
    eB.addColorStop(0, "rgba(110,65,25,0.35)");
    eB.addColorStop(1, "rgba(110,65,25,0)");
    x.fillStyle = eB;
    x.fillRect(0, ph * 0.82, pw, ph * 0.18);
    A.paper = k.c;

    // roller
    var rd = G.paper.roll;
    var rw = pw * 1.05;
    var knob = rd * 0.9;
    var rk = makeCanvas(rw + knob * 2, rd);
    var rx = rk.x;
    var rg = rx.createLinearGradient(0, 0, 0, rd);
    rg.addColorStop(0, "#7d5d33");
    rg.addColorStop(0.28, "#e9d3a2");
    rg.addColorStop(0.45, "#f6e6c0");
    rg.addColorStop(0.75, "#c9a66d");
    rg.addColorStop(1, "#5e4322");
    rx.fillStyle = rg;
    rx.fillRect(knob, 0, rw, rd);
    // knobs: dark wood with gold caps
    [knob * 0.5, knob + rw + knob * 0.5].forEach(function (cx, idx) {
      var kg = rx.createLinearGradient(0, 0, 0, rd);
      kg.addColorStop(0, "#2a170b");
      kg.addColorStop(0.4, "#6b4122");
      kg.addColorStop(1, "#1d0f06");
      rx.fillStyle = kg;
      rx.beginPath();
      rx.ellipse(cx, rd / 2, knob * 0.5, rd * 0.42, 0, 0, Math.PI * 2);
      rx.fill();
      var cg = rx.createLinearGradient(0, rd * 0.2, 0, rd * 0.8);
      cg.addColorStop(0, rgba(ACC_PALE));
      cg.addColorStop(0.5, rgba(ACC));
      cg.addColorStop(1, rgba(ACC_DEEP));
      rx.fillStyle = cg;
      rx.beginPath();
      rx.ellipse(idx === 0 ? cx - knob * 0.32 : cx + knob * 0.32, rd / 2, knob * 0.16, rd * 0.3, 0, 0, Math.PI * 2);
      rx.fill();
    });
    A.roller = rk.c;
    G.roller = { w: rw + knob * 2, h: rd };

    // wax seal with the title's first letter
    var D = L.seal.d * Math.min(W, H);
    var pad = D * 0.3;
    var sz = D + pad * 2;
    var sk = makeCanvas(sz, sz);
    var sx2 = sk.x;
    var c = sz / 2;
    var R = D / 2;
    sx2.beginPath();
    var nPts = 72;
    var bumps = [];
    for (var b = 0; b < 7; b++) bumps.push([rng() * Math.PI * 2, 0.04 + rng() * 0.07, 0.15 + rng() * 0.25]);
    for (var q = 0; q <= nPts; q++) {
      var ang = (q / nPts) * Math.PI * 2;
      var rr = R * (1 + 0.018 * Math.sin(ang * 9 + 1.2) + 0.012 * Math.sin(ang * 17));
      bumps.forEach(function (bb) {
        var dA = Math.atan2(Math.sin(ang - bb[0]), Math.cos(ang - bb[0]));
        rr += R * bb[1] * Math.exp(-(dA * dA) / (bb[2] * bb[2] * 0.2));
      });
      var px = c + Math.cos(ang) * rr;
      var py = c + Math.sin(ang) * rr;
      if (q === 0) sx2.moveTo(px, py);
      else sx2.lineTo(px, py);
    }
    sx2.closePath();
    var wg = sx2.createRadialGradient(c - R * 0.3, c - R * 0.35, R * 0.05, c, c, R * 1.15);
    wg.addColorStop(0, "#d2404c");
    wg.addColorStop(0.45, "#9e1d2a");
    wg.addColorStop(1, "#5a0912");
    sx2.fillStyle = wg;
    sx2.fill();
    sx2.save();
    sx2.clip();
    sx2.lineWidth = R * 0.12;
    sx2.strokeStyle = "rgba(60,4,10,0.45)";
    sx2.stroke();
    sx2.restore();
    // pressed inner disc and ring
    var ig = sx2.createRadialGradient(c + R * 0.12, c + R * 0.14, R * 0.1, c, c, R * 0.72);
    ig.addColorStop(0, "#8c1824");
    ig.addColorStop(1, "#6e0f1a");
    sx2.fillStyle = ig;
    sx2.beginPath();
    sx2.arc(c, c, R * 0.7, 0, Math.PI * 2);
    sx2.fill();
    sx2.lineWidth = R * 0.05;
    sx2.strokeStyle = "rgba(235,120,125,0.45)";
    sx2.beginPath();
    sx2.arc(c - R * 0.012, c - R * 0.012, R * 0.72, Math.PI * 1.0, Math.PI * 1.85);
    sx2.stroke();
    sx2.strokeStyle = "rgba(55,3,9,0.7)";
    sx2.beginPath();
    sx2.arc(c, c, R * 0.7, Math.PI * 0.05, Math.PI * 0.95);
    sx2.stroke();
    // dotted ring between rim and disc
    for (var dd = 0; dd < 24; dd++) {
      var da = (dd / 24) * Math.PI * 2;
      sx2.fillStyle = "rgba(240,140,140,0.35)";
      sx2.beginPath();
      sx2.arc(c + Math.cos(da) * R * 0.82, c + Math.sin(da) * R * 0.82, R * 0.028, 0, Math.PI * 2);
      sx2.fill();
    }
    // the letter, embossed
    var letter = (function () {
      var m = P.title.match(/[\p{L}\p{N}]/u);
      var ch = m ? m[0] : Array.from(P.title)[0] || "S";
      return ch.toLocaleUpperCase();
    })();
    G.sealLetter = letter;
    var sf = FONTS.seal;
    var lpx = R * 0.95;
    var lw = measure(sf, letter, lpx);
    if (lw > R * 1.05) lpx *= (R * 1.05) / lw;
    setFont(sx2, sf, lpx);
    sx2.textAlign = "center";
    sx2.textBaseline = "alphabetic";
    var capm = sx2.measureText("H").actualBoundingBoxAscent || lpx * 0.7;
    var ly = c + capm / 2;
    sx2.fillStyle = "rgba(45,2,8,0.85)";
    sx2.fillText(letter, c + R * 0.03, ly + R * 0.035);
    sx2.fillStyle = "rgba(245,140,145,0.5)";
    sx2.fillText(letter, c - R * 0.02, ly - R * 0.025);
    sx2.fillStyle = "#a41f2d";
    sx2.fillText(letter, c, ly);
    // gloss
    var gl = sx2.createRadialGradient(c - R * 0.38, c - R * 0.42, 0, c - R * 0.38, c - R * 0.42, R * 0.5);
    gl.addColorStop(0, "rgba(255,230,230,0.35)");
    gl.addColorStop(1, "rgba(255,230,230,0)");
    sx2.fillStyle = gl;
    sx2.fillRect(0, 0, sz, sz);
    A.seal = sk.c;
    G.seal = {
      d: D,
      sz: sz,
      cx: G.paper.x + G.paper.w - D * 0.72,
      cy: G.paper.y + G.paper.h + G.paper.roll * 0.1,
      impact: SYNC.seal_stamp,
    };
    var pr = mulberry32(99);
    G.puff = [];
    for (var pp = 0; pp < 30; pp++) {
      var pa = (pp / 30) * Math.PI * 2 + pr() * 0.2;
      G.puff.push({ a: pa, v: (0.55 + pr() * 0.6) * D, r: (1.5 + pr() * 2.5) * U, life: 0.5 + pr() * 0.45 });
    }
  }
  function drawScroll(ctx, t) {
    var Pp = G.paper;
    var appear = ease.p3o(prog(t, 9.0, 9.5));
    if (appear <= 0) return;
    var unroll = ease.p2io(prog(t, 9.25, 10.2));
    var shake = 0;
    var Ti = G.seal.impact;
    if (t > Ti) shake = 3.2 * U * Math.exp(-(t - Ti) * 13) * Math.sin((t - Ti) * 95);
    var y0 = Pp.y - (1 - appear) * 0.02 * H + shake;
    var rollY = y0 + unroll * Pp.h;
    var rd = Pp.roll;
    ctx.globalAlpha = appear;
    // shadow under the open paper
    if (rollY - y0 > 2) {
      ctx.save();
      ctx.shadowColor = "rgba(2,4,14,0.7)";
      ctx.shadowBlur = 34 * U;
      ctx.shadowOffsetY = 12 * U;
      ctx.fillStyle = "rgba(20,14,8,0.9)";
      ctx.fillRect(Pp.x + 8 * U, y0 + 4 * U, Pp.w - 16 * U, rollY - y0 - 4 * U);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(Pp.x - 20 * U, y0, Pp.w + 40 * U, rollY - y0);
      ctx.clip();
      ctx.drawImage(A.paper, Pp.x, y0, Pp.w, Pp.h);
      // curl shading just above the moving roller
      var cs = ctx.createLinearGradient(0, rollY - rd * 1.2, 0, rollY);
      cs.addColorStop(0, "rgba(90,55,20,0)");
      cs.addColorStop(1, "rgba(90,55,20," + (0.35 * (1 - unroll * 0.6)).toFixed(3) + ")");
      ctx.fillStyle = cs;
      ctx.fillRect(Pp.x, rollY - rd * 1.2, Pp.w, rd * 1.2);
      // tagline, inked left to right
      if (A.tagline) drawTagline(ctx, t, y0 - Pp.y);
      ctx.restore();
    }
    // rollers
    ctx.globalAlpha = appear;
    ctx.drawImage(A.roller, W / 2 - G.roller.w / 2, y0 - rd / 2, G.roller.w, rd);
    ctx.drawImage(A.roller, W / 2 - G.roller.w / 2, rollY - rd / 2, G.roller.w, rd);
    ctx.globalAlpha = 1;
    drawSeal(ctx, t, shake);
  }
  function drawTagline(ctx, t, dy) {
    var g = G.tag;
    var fit = g.fit;
    var x0 = g.cx - g.tw / 2;
    var y0 = g.cy - g.th / 2 + dy;
    var ws = fit.widths;
    var total = ws.reduce(function (a, b) { return a + b; }, 0);
    var tA = 10.0;
    var tB = 11.45;
    var s = A.scratch.x;
    resetCtx(s);
    s.clearRect(0, 0, W, H);
    s.drawImage(A.tagline, x0, y0, g.tw, g.th);
    s.globalCompositeOperation = "destination-in";
    // build the reveal mask line by line
    var acc = 0;
    var mask = A.mask || (A.mask = makeCanvas(W, H));
    var m = mask.x;
    resetCtx(m);
    m.clearRect(0, 0, W, H);
    var glints = [];
    for (var i = 0; i < fit.lines.length; i++) {
      var la = tA + ((tB - tA) * acc) / total;
      var lb = tA + ((tB - tA) * (acc + ws[i])) / total;
      acc += ws[i];
      var u = prog(t, la, lb);
      var lineCy = g.cy + dy - fit.height / 2 + fit.lh * (i + 0.5);
      var lx0 = g.cx - ws[i] / 2;
      var soft = fit.px * 0.9;
      var front = lx0 - soft + (ws[i] + soft * 2) * ease.sio(u);
      var band = { y: lineCy - fit.lh * 0.62, h: fit.lh * 1.24 };
      if (u >= 1) {
        m.fillStyle = "#000";
        m.fillRect(0, band.y, W, band.h);
      } else if (u > 0) {
        var lg = m.createLinearGradient(front - soft, 0, front, 0);
        lg.addColorStop(0, "rgba(0,0,0,1)");
        lg.addColorStop(1, "rgba(0,0,0,0)");
        m.fillStyle = lg;
        m.fillRect(0, band.y, W, band.h);
        glints.push([Math.min(front - soft * 0.4, lx0 + ws[i]), lineCy + fit.capH * 0.15]);
      }
    }
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.drawImage(mask.c, 0, 0);
    s.setTransform(DPR, 0, 0, DPR, 0, 0);
    s.globalCompositeOperation = "source-over";
    var keep = ctx.globalAlpha;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(A.scratch.c, 0, 0);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // a small gold glint at the pen tip
    ctx.globalCompositeOperation = "lighter";
    glints.forEach(function (gp) {
      sprite(ctx, A.dotGold, gp[0], gp[1], fit.px * 0.45, 0.55 * keep);
      sprite(ctx, A.flareGold, gp[0], gp[1], fit.px * 0.4, 0.5 * keep);
    });
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = keep;
  }
  function drawSeal(ctx, t, shake) {
    var S = G.seal;
    var a0 = S.impact - 0.34;
    if (t < a0) return;
    var u = prog(t, a0, S.impact);
    var scale = 1.9 - 0.9 * ease.p3i(u);
    var settle = t > S.impact ? 1 - 0.035 * Math.exp(-(t - S.impact) * 10) : 1;
    scale *= settle;
    var alpha = prog(t, a0, a0 + 0.12);
    var rot = (-17 + 8 * ease.p2o(u)) * (Math.PI / 180);
    var lift = scale - 1;
    // impact flash
    ctx.globalCompositeOperation = "lighter";
    if (t > S.impact) {
      var fu = prog(t, S.impact, S.impact + 0.55);
      sprite(ctx, A.dotGold, S.cx, S.cy + shake, S.d * (0.6 + 0.9 * ease.p3o(fu)), 0.55 * (1 - fu));
      for (var i = 0; i < G.puff.length; i++) {
        var p = G.puff[i];
        var age = t - S.impact;
        if (age > p.life) continue;
        var e = ease.p3o(age / p.life);
        var d = S.d * 0.5 + p.v * e;
        sprite(ctx, A.dotPale, S.cx + Math.cos(p.a) * d, S.cy + shake + Math.sin(p.a) * d * 0.8, p.r * 3, 1 - age / p.life);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(S.cx, S.cy + shake);
    ctx.rotate(rot);
    ctx.scale(scale, scale);
    ctx.shadowColor = "rgba(5,2,2," + (0.6 - lift * 0.3).toFixed(3) + ")";
    ctx.shadowBlur = (6 + 40 * lift) * U;
    ctx.shadowOffsetX = (3 + 26 * lift) * U;
    ctx.shadowOffsetY = (5 + 46 * lift) * U;
    ctx.drawImage(A.seal, -S.sz / 2, -S.sz / 2, S.sz, S.sz);
    ctx.restore();
  }

  // ------------------------------------------------------------------
  // Section 5: dim, end line, divider, final sparkle sweep
  // ------------------------------------------------------------------
  function buildFinale() {
    var rng = mulberry32(6060);
    var top = G.title.box.y - 0.04 * H;
    var bot = (G.end ? G.end.box.y + G.end.box.h : G.paper.y + G.paper.h) + 0.05 * H;
    G.sweep = [];
    var n = Math.round(280 * Math.sqrt((W * H) / (1080 * 1920)));
    for (var i = 0; i < n; i++) {
      G.sweep.push({ y: top + rng() * (bot - top), d: Math.pow(rng(), 1.6) * 0.3 * W, r: (1.5 + rng() * 3.5) * U, f: 2 + rng() * 5, ph: rng() * 6.28, big: rng() < 0.12 });
    }
    G.sweepT = { a: 13.5, b: 14.5, top: top, bot: bot };
  }
  function sweepFront(t) {
    var u = ease.p2io(prog(t, G.sweepT.a, G.sweepT.b));
    return lerp(-0.25 * W, 1.35 * W, u);
  }
  function drawSheen(ctx, img, x0, y0, w, h, fx, slant, alpha) {
    var s = A.scratch.x;
    resetCtx(s);
    s.clearRect(0, 0, W, H);
    s.drawImage(img, x0, y0, w, h);
    s.globalCompositeOperation = "destination-in";
    var bw = 0.12 * W;
    s.save();
    s.transform(1, 0, slant, 1, -slant * (y0 + h / 2), 0);
    var g = s.createLinearGradient(fx - bw, 0, fx + bw, 0);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(0.5, "rgba(0,0,0,1)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    s.fillStyle = g;
    s.fillRect(fx - bw * 2, y0 - h, bw * 4, h * 3);
    s.restore();
    s.globalCompositeOperation = "source-over";
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(A.scratch.c, 0, 0);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
  }
  function drawFinale(ctx, t) {
    var dim = ease.p2io(prog(t, 12.5, 13.3));
    if (dim > 0) {
      ctx.fillStyle = "rgba(10,20,62," + (0.5 * dim).toFixed(3) + ")";
      ctx.fillRect(0, 0, W, H);
    }
    var slant = -0.32;
    if (G.end) {
      var E = G.end;
      var a = ease.p2o(prog(t, 12.8, 13.75));
      if (a > 0) {
        var blur = 9 * U * (1 - a);
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = Math.min(1, a * (0.75 + 0.45 * bump(t, 13.2, 14.3)));
        ctx.drawImage(A.endGlow, E.cx - E.ew / 2, E.cy - E.eh / 2, E.ew, E.eh);
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = a;
        if (blur > 0.3) ctx.filter = "blur(" + blur.toFixed(2) + "px)";
        ctx.drawImage(A.endLine, E.cx - E.ew / 2, E.cy - E.eh / 2, E.ew, E.eh);
        ctx.filter = "none";
        // divider: two gold hairlines and a small diamond, drawing outward
        var du = ease.p3o(prog(t, 13.05, 14.0));
        if (du > 0) {
          var dyy = E.box.y + E.box.h + Math.max(16 * U, E.fit.px * 0.45);
          var half = Math.min(E.box.w * 0.5, 0.3 * W) * du;
          var dsz = 5 * U;
          ctx.globalAlpha = 0.85 * a;
          var lg = ctx.createLinearGradient(E.cx - half, 0, E.cx + half, 0);
          lg.addColorStop(0, rgba(ACC, 0));
          lg.addColorStop(0.5, rgba(ACC_LIGHT, 1));
          lg.addColorStop(1, rgba(ACC, 0));
          ctx.fillStyle = lg;
          ctx.fillRect(E.cx - half, dyy - 0.75 * U, half * 2, 1.5 * U);
          ctx.fillStyle = rgba(ACC_LIGHT, 1);
          ctx.beginPath();
          ctx.moveTo(E.cx, dyy - dsz);
          ctx.lineTo(E.cx + dsz, dyy);
          ctx.lineTo(E.cx, dyy + dsz);
          ctx.lineTo(E.cx - dsz, dyy);
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }
    // final sparkle sweep
    if (t >= G.sweepT.a && t <= G.sweepT.b + 0.4) {
      var fx = sweepFront(t);
      var env = 1 - prog(t, G.sweepT.b - 0.1, G.sweepT.b + 0.4);
      if (G.end) drawSheen(ctx, A.endLine, G.end.cx - G.end.ew / 2, G.end.cy - G.end.eh / 2, G.end.ew, G.end.eh, fx, slant, 0.9 * env);
      drawSheen(ctx, A.title, G.title.x0, G.title.y0, G.title.bw, G.title.bh, fx, slant, 0.45 * env);
      ctx.globalCompositeOperation = "lighter";
      // a soft diagonal band of light riding with the front
      ctx.save();
      var midYb = (G.sweepT.top + G.sweepT.bot) / 2;
      ctx.transform(1, 0, slant, 1, -slant * midYb, 0);
      var band = ctx.createLinearGradient(fx - 0.16 * W, 0, fx + 0.04 * W, 0);
      band.addColorStop(0, rgba(ACC, 0));
      band.addColorStop(0.75, rgba(ACC, 0.07 * env));
      band.addColorStop(1, rgba(ACC, 0));
      ctx.fillStyle = band;
      ctx.fillRect(fx - 0.2 * W, G.sweepT.top, 0.3 * W, G.sweepT.bot - G.sweepT.top);
      ctx.restore();
      for (var i = 0; i < G.sweep.length; i++) {
        var s = G.sweep[i];
        var midY = (G.sweepT.top + G.sweepT.bot) / 2;
        var x = fx + (s.y - midY) * slant - s.d;
        if (x < -20 || x > W + 20) continue;
        var fade = 1 - s.d / (0.3 * W);
        var tw = 0.6 + 0.4 * Math.sin(t * s.f * 6.28 + s.ph);
        sprite(ctx, s.big ? A.flareGold : A.dotPale, x, s.y, s.r * (s.big ? 4 : 2.2), fade * tw * env);
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    }
  }

  // ==================================================================
  // RENDER: every pixel is a function of t alone
  // ==================================================================
  function drawNight(t) {
    var ly = LY.night;
    var ctx = ly.x;
    clearLayer(ly);
    var cam = camera(t);
    // sky
    var sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#13235a");
    sky.addColorStop(0.45, "#1c3170");
    sky.addColorStop(0.78, "#284184");
    sky.addColorStop(1, "#2f4a90");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // stars
    applyCam(ctx, cam, 0.15);
    ctx.globalCompositeOperation = "lighter";
    for (var i = 0; i < G.stars.length; i++) {
      var s = G.stars[i];
      var tw = 0.55 + 0.45 * Math.sin((t * s.f + s.ph) * 6.283);
      var a = s.b * tw;
      if (s.big) {
        sprite(ctx, A.dotStar, s.x, s.y, s.r * 2.2, a * 0.8);
        sprite(ctx, A.flareStar, s.x, s.y, s.r * 3.2, a * 0.55);
      } else {
        sprite(ctx, s.warm ? A.dotPale : A.dotStar, s.x, s.y, s.r * 1.8, a);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    // moon
    applyCam(ctx, cam, 0.22);
    ctx.globalAlpha = 1;
    ctx.drawImage(A.moon, G.moon.x - G.moon.r * 5, G.moon.y - G.moon.r * 5, G.moon.r * 10, G.moon.r * 10);
    // clouds
    for (var c = 0; c < G.clouds.length; c++) {
      var cl = G.clouds[c];
      applyCam(ctx, cam, cl.k);
      var img = A.clouds[cl.img];
      var cw = img.cw * cl.s;
      var ch = img.ch * cl.s;
      ctx.globalAlpha = cl.a;
      ctx.drawImage(img, cl.x + cl.v * t, cl.y, cw, ch);
    }
    ctx.globalAlpha = 1;
    // warm glow of the school behind the castle
    applyCam(ctx, cam, 0.9);
    var gx = G.castle.x;
    var gy = G.castle.base - 330 * G.castle.u;
    var gr = 620 * G.castle.u + 0.1 * W;
    var wg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    wg.addColorStop(0, "rgba(255,170,90,0.16)");
    wg.addColorStop(0.5, "rgba(255,150,80,0.05)");
    wg.addColorStop(1, "rgba(255,150,80,0)");
    ctx.fillStyle = wg;
    ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
    // far hills
    applyCam(ctx, cam, 0.7);
    ctx.drawImage(A.farHills, -0.15 * W, G.castle.base - H * 0.42 - 0.05 * H, W * 1.3, H * 0.6);
    // castle
    applyCam(ctx, cam, 1.0);
    var u = G.castle.u;
    var cx0 = G.castle.x + G.castleImg.spanL * u;
    var cy0 = G.castle.base + G.castleImg.top * u;
    ctx.drawImage(A.castle, cx0, cy0, G.castleImg.w, G.castleImg.h);
    // lit windows
    ctx.globalCompositeOperation = "lighter";
    for (var w = 0; w < G.windows.length; w++) {
      var win = G.windows[w];
      var fl = 0.72 + 0.28 * noise1(t * (1.4 + (w % 5) * 0.37) + w * 7.13);
      var wx = G.castle.x + win[0] * u;
      var wy = G.castle.base + win[1] * u;
      var ww = win[2] * u;
      var wh = win[3] * u;
      sprite(ctx, A.dotWarm, wx, wy, Math.max(ww, wh) * 1.6, 0.35 * fl);
      ctx.globalAlpha = fl;
      ctx.fillStyle = "rgba(255,206,120,1)";
      ctx.beginPath();
      if (win[4]) {
        ctx.moveTo(wx - ww / 2, wy + wh / 2);
        ctx.lineTo(wx - ww / 2, wy - wh / 2 + ww / 2);
        ctx.quadraticCurveTo(wx - ww / 2, wy - wh / 2, wx, wy - wh / 2 - ww * 0.25);
        ctx.quadraticCurveTo(wx + ww / 2, wy - wh / 2, wx + ww / 2, wy - wh / 2 + ww / 2);
        ctx.lineTo(wx + ww / 2, wy + wh / 2);
        ctx.closePath();
      } else {
        ctx.rect(wx - ww / 2, wy - wh / 2, ww, wh);
      }
      ctx.fill();
    }
    for (var ln = 0; ln < G.lanterns.length; ln++) {
      var lt = G.lanterns[ln];
      var lf = 0.7 + 0.3 * noise1(t * 2.1 + ln * 3.3);
      var lx = G.castle.x + lt[0] * u;
      var lyy = G.castle.base + lt[1] * u;
      sprite(ctx, A.dotWarm, lx, lyy, 16 * U, 0.5 * lf);
      sprite(ctx, A.dotWarm, lx, lyy, 4.5 * U, lf);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    // mist
    applyCam(ctx, cam, 1.1);
    for (var m = 0; m < G.mist.length; m++) {
      var mi = G.mist[m];
      ctx.globalAlpha = mi.a;
      ctx.drawImage(A.mist, mi.x - mi.w / 2 + mi.v * t, G.castle.base - (mi.y - 0.8 * H) * 2.2 - 170 * G.castle.u - mi.h / 2, mi.w, mi.h);
    }
    ctx.globalAlpha = 1;
    // foreground ridge with pines
    applyCam(ctx, cam, 1.05);
    var ridgeY = Math.max(H - H * 0.2 * 0.62, G.castle.base + 150 * G.castle.u - H * 0.2 * 0.62);
    ctx.drawImage(A.ridge, -0.15 * W, ridgeY, W * 1.3, H * 0.2);
    ctx.fillStyle = "#0a1234";
    ctx.fillRect(-0.15 * W, ridgeY + H * 0.2 - 1, W * 1.3, H * 0.5);
    // far dust (screen space with a little parallax)
    applyCam(ctx, cam, 0.5);
    drawDust(ctx, G.dustFar, t, 1, 0.5);
    resetCtx(ctx);
  }

  function drawCandleLayer(t) {
    var ly = LY.candles;
    clearLayer(ly);
    if (t < SECTIONS.candles[0]) return;
    var ctx = ly.x;
    var cam = camera(t);
    drawCandles(ctx, t, cam);
    drawTrail(ctx, t);
    resetCtx(ctx);
  }

  function drawTitleLayer(t) {
    var ly = LY.title;
    clearLayer(ly);
    if (t < SECTIONS.title[0]) return;
    var ctx = ly.x;
    var R = G.titleReveal;
    var front = (t - R.a) / (R.b - R.a);
    var alpha = ease.p2o(prog(t, R.a - 0.1, R.b + 0.25));
    var glowA = 0.5 + 0.55 * bump(t, R.b - 0.3, R.b + 0.9);
    drawTitleImage(ctx, alpha, glowA, front < 1.3 ? Math.max(-0.3, front) : null);
    drawSparkles(ctx, t);
    drawShimmer(ctx, t, prog(t, R.b - 0.2, R.b + 0.6));
    // near dust in front for depth
    drawDust(ctx, G.dustNear, t, prog(t, 5.5, 6.5) * 0.8, 1);
    resetCtx(ctx);
  }

  function drawScrollLayer(t) {
    var ly = LY.scroll;
    clearLayer(ly);
    if (t < SECTIONS.scroll[0]) return;
    drawScroll(ly.x, t);
    resetCtx(ly.x);
  }

  function drawFinaleLayer(t) {
    var ly = LY.finale;
    clearLayer(ly);
    if (t < SECTIONS.finale[0]) return;
    drawFinale(ly.x, t);
    resetCtx(ly.x);
  }

  function renderAll(t) {
    if (!ready) return;
    t = Math.max(0, Math.min(DUR, t));
    if (t === lastT) return;
    lastT = t;
    drawNight(t);
    drawCandleLayer(t);
    drawTitleLayer(t);
    drawScrollLayer(t);
    drawFinaleLayer(t);
  }

  // Expose a read-only summary for tooling and tests.
  function exposeInfo() {
    window.__magicSchool = {
      props: P,
      aspect: ASPECT,
      size: [W, H],
      title: { lines: G.title.fit.lines, px: +G.title.fit.px.toFixed(2), minPx: L.title.minPx * U, box: G.title.box },
      tagline: G.tag
        ? {
            lines: G.tag.fit.lines,
            px: +G.tag.fit.px.toFixed(2),
            minPx: L.tag.minPx * U,
            box: { x: G.tag.cx - G.tag.fit.maxWidth / 2, y: G.tag.cy - G.tag.fit.height / 2, w: G.tag.fit.maxWidth, h: G.tag.fit.height },
          }
        : null,
      end_line: G.end ? { lines: G.end.fit.lines, px: +G.end.fit.px.toFixed(2), minPx: L.end.minPx * U, box: G.end.box } : null,
      paper: { x: G.paper.x, y: G.paper.y, w: G.paper.w, h: G.paper.h },
      seal: { cx: G.seal.cx, cy: G.seal.cy, d: G.seal.d },
      seal_letter: G.sealLetter,
      sections: SECTIONS,
      sync: SYNC,
      candles: G.candles.map(function (c) {
        return { tier: c.tier, x: +(c.x / W).toFixed(3), y: +(c.y / H).toFixed(3), fade: c.fade };
      }),
    };
  }

  window.addEventListener("hf-seek", function (e) {
    renderAll(e && e.detail ? e.detail.time : 0);
  });

  // Build after the bundled fonts are loaded (text is measured with them), then register the timeline.
  var fontLoads = [
    '700 100px "Cinzel Decorative"',
    '900 100px "Cinzel Decorative"',
    'italic 400 100px "IM Fell English"',
    '400 100px "IM Fell English"',
    '600 100px "Cinzel"',
  ].map(function (f) { return document.fonts.load(f, P.title + P.tagline + P.end_line + "H"); });

  // index.html waits on this, then builds and registers the paused GSAP timeline.
  window.MagicSchool = {
    duration: DUR,
    sections: SECTIONS,
    render: renderAll,
    ready: Promise.all(fontLoads)
      .then(function () { return document.fonts.ready; })
      .catch(function () { return null; })
      .then(function () {
        build();
        exposeInfo();
        return window.MagicSchool;
      }),
  };
})();

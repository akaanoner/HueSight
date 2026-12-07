/* Huesight — main app
 * Flow: pick a target color from the artwork → place a guess on the wheel (+ brightness) → lock in → score.
 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
  const SAMPLE_SIZES = [1, 3, 5, 9, 15];
  const FORMATS = Color.FORMATS;
  const STORE = 'huesight.v1';

  /* ================= color pipeline settings & device capabilities =================
   * Read before any canvas exists: a canvas' color space and bit depth are fixed when
   * its context is created, so changing them later needs a reload.
   */
  const SETTINGS_KEY = 'huesight.settings.v1';
  const DEFAULT_SETTINGS = {
    space: 'auto',          // 'auto' | 'srgb' | 'display-p3'
    highBit: true,          // 16-bit float canvases where the browser supports them
    precision: 16,          // bit depth of your answer: 8 | 10 | 16 | 0 (continuous)
    sampleMode: 'gamma',    // average sample areas in 'gamma' (like Photoshop) or 'linear' light
    metric: 'de2000',       // 'de2000' | 'de94' | 'de76' | 'ok'
    strictness: 'standard', // 'relaxed' | 'standard' | 'strict' | 'expert'
    dither: true,           // dither gradients on 8-bit canvases to avoid banding
    surround: 'checker',    // artwork background: 'checker' | 'dark' | 'gray' | 'white'
    habitHints: true,       // remind you of your habits while you guess
    statsScope: 'display',  // stats & habits for 'display' (this screen) or 'all'
    displayNames: {},       // DISPLAY_ID -> name you gave it
  };
  const settings = Object.assign({}, DEFAULT_SETTINGS, (() => {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { return {}; }
  })());
  const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ } };

  function detectCaps() {
    const mq = (q) => { try { return matchMedia(q).matches; } catch (e) { return false; } };
    const caps = {
      gamut: mq('(color-gamut: rec2020)') ? 'rec2020' : mq('(color-gamut: p3)') ? 'p3' : 'srgb',
      hdr: mq('(dynamic-range: high)'),
      cssP3: !!(window.CSS && CSS.supports && CSS.supports('color', 'color(display-p3 1 0 0)')),
      p3Canvas: false, f16Canvas: false, f16ImageData: false,
    };
    try {
      const c = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' });
      caps.p3Canvas = !!c && (c.getContextAttributes ? c.getContextAttributes().colorSpace === 'display-p3' : false);
    } catch (e) { /* unsupported */ }
    try {
      const c = document.createElement('canvas').getContext('2d', { colorType: 'float16' });
      caps.f16Canvas = !!c && !!c.getContextAttributes && c.getContextAttributes().colorType === 'float16';
    } catch (e) { /* unsupported */ }
    try {
      if (typeof Float16Array !== 'undefined') {
        const d = new ImageData(new Float16Array(4), 1, 1, { pixelFormat: 'rgba-float16' });
        caps.f16ImageData = d.pixelFormat === 'rgba-float16';
      }
    } catch (e) { /* unsupported */ }
    return caps;
  }
  const CAPS = detectCaps();
  /** Rounds are tagged with the display they were played on, so scores from different screens don't mix. */
  const DISPLAY_ID = (() => {
    const w = Math.max(screen.width, screen.height), h = Math.min(screen.width, screen.height); // orientation-proof
    return `${CAPS.gamut}|${w}x${h}|${(window.devicePixelRatio || 1).toFixed(2)}`;
  })();
  const P3_OK = CAPS.p3Canvas && CAPS.cssP3;
  const SPACE = (settings.space === 'auto' ? (CAPS.gamut !== 'srgb' && P3_OK) : (settings.space === 'display-p3' && P3_OK)) ? 'display-p3' : 'srgb';
  const F16 = !!settings.highBit && CAPS.f16Canvas && CAPS.f16ImageData;
  Color.setSpace(SPACE);
  /** 2D context in the working color space (and 16-bit float when available). */
  function getCtx(canvas, extra = {}) {
    const opts = { colorSpace: SPACE, ...(F16 ? { colorType: 'float16' } : {}), ...extra };
    try { return canvas.getContext('2d', opts) || canvas.getContext('2d', extra); } catch (e) { return canvas.getContext('2d', extra); }
  }
  /** Pixel buffer for writing gradients; S = scale of one channel (255 for 8-bit, 1 for float). */
  function pixelBuffer(ctx, w, h) {
    if (F16) {
      try {
        const img = ctx.createImageData(w, h, { pixelFormat: 'rgba-float16', colorSpace: SPACE });
        if (img.pixelFormat === 'rgba-float16') return { img, p: img.data, S: 1, dz: () => 0 };
      } catch (e) { /* fall through */ }
    }
    let img;
    try { img = ctx.createImageData(w, h, { colorSpace: SPACE }); } catch (e) { img = ctx.createImageData(w, h); }
    // TPDF dither of ±1 code value: turns visible banding into invisible fine noise on 8-bit output
    let seed = 0x9e3779b9;
    const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
    return { img, p: img.data, S: 255, dz: settings.dither ? () => rnd() - rnd() : () => 0 };
  }
  /** Read pixels as the most precise format available; returns {data, k} where value*k is 0..1. */
  function readPixels(ctx, w, h) {
    if (F16) {
      try {
        const d = ctx.getImageData(0, 0, w, h, { pixelFormat: 'rgba-float16', colorSpace: SPACE });
        if (d.pixelFormat === 'rgba-float16') return { data: d.data, k: 1, float: true };
      } catch (e) { /* fall through */ }
    }
    let d;
    try { d = ctx.getImageData(0, 0, w, h, { colorSpace: SPACE }); } catch (e) { d = ctx.getImageData(0, 0, w, h); }
    return { data: d.data, k: 1 / 255, float: false };
  }
  const PICKERS = ['wheel', 'square', 'ringsquare', 'ringtri'];
  const PICKER_NAMES = { wheel: 'Wheel', square: 'Square', ringsquare: 'Ring + square', ringtri: 'Ring + triangle' };

  const state = {
    tool: 'pick',
    sample: 3,
    gray: false,
    isolate: false,
    blind: false,
    shade: false,
    format: 'HEX',
    picker: 'wheel',
    mode: 'picker',         // 'picker' (find it) | 'paint' (mix it)
    paletteId: 'zorn',
    parts: {},              // paletteId -> parts per paint
    mixRgb: null,           // current mix in the working space
    recipe: null,           // best recipe for the revealed target
    artId: null,
    target: null,          // {rgb, hsv, lab, px, py, n, random}
    guess: { h: 0, s: 0.5, v: 0.75 },
    hasGuess: false,
    revealed: false,
    result: null,
    history: [],
    space: false,
  };

  /* ================= persistence ================= */
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!s) return;
      state.history = (Array.isArray(s.history) ? s.history : []).map((h) => {
        if (h && Array.isArray(h.t) && h.t.some((x) => x > 1)) {
          return { ...h, t: h.t.map((x) => x / 255), g: h.g.map((x) => x / 255), space: 'srgb' };
        }
        return h;
      }).map((h) => (h && !h.disp ? { ...h, disp: DISPLAY_ID } : h)); // older rounds: assume this display
      if (s.v === 2 && typeof s.blind === 'boolean') state.blind = s.blind; // Blind is off by default from v2
      if (typeof s.shade === 'boolean') state.shade = s.shade;
      if (FORMATS.includes(s.format)) state.format = s.format;
      if (SAMPLE_SIZES.includes(s.sample)) state.sample = s.sample;
      if (PICKERS.includes(s.picker)) state.picker = s.picker;
      if (s.mode === 'paint' || s.mode === 'picker') state.mode = s.mode;
      if (typeof s.paletteId === 'string') state.paletteId = s.paletteId;
    } catch (e) { /* storage unavailable */ }
  }
  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        v: 2, history: state.history.slice(-300), blind: state.blind, shade: state.shade, format: state.format, sample: state.sample, picker: state.picker, mode: state.mode, paletteId: state.paletteId,
      }));
    } catch (e) { /* ignore */ }
  }

  /* ================= artwork panel ================= */
  const panel = $('artPanel');
  const art = {
    canvas: $('artCanvas'), ctx: getCtx($('artCanvas')), k: 1 / 255, info: null,
    w: 0, h: 0, src: null, data: null, iw: 0, ih: 0,
    view: { s: 1, x: 0, y: 0 }, fitted: true, pan: null, mouse: null,
  };
  $('isolate') && panel.appendChild($('isolate'));

  function resizeArt() {
    const r = panel.getBoundingClientRect();
    art.w = r.width; art.h = r.height;
    const d = DPR();
    art.canvas.width = Math.round(art.w * d); art.canvas.height = Math.round(art.h * d);
    art.canvas.style.width = art.w + 'px'; art.canvas.style.height = art.h + 'px';
    if (art.fitted) fitArt(); else drawArt();
  }

  function fitArt() {
    if (!art.src) return drawArt();
    const pad = 0.94;
    const s = Math.min(art.w / art.iw, art.h / art.ih) * pad;
    art.view = { s, x: (art.w - art.iw * s) / 2, y: (art.h - art.ih * s) / 2 };
    art.fitted = true;
    drawArt();
  }

  function zoomArtAt(sx, sy, factor) {
    if (!art.src) return;
    const v = art.view;
    const ns = clamp(v.s * factor, 0.05, 64);
    v.x = sx - (sx - v.x) * (ns / v.s);
    v.y = sy - (sy - v.y) * (ns / v.s);
    v.s = ns;
    art.fitted = false;
    drawArt();
  }

  const toImage = (sx, sy) => [(sx - art.view.x) / art.view.s, (sy - art.view.y) / art.view.s];

  function drawArt() {
    const c = art.ctx, d = DPR();
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, art.w, art.h);
    updateArtHud();
    if (!art.src) return;
    const v = art.view;
    c.save();
    c.translate(v.x, v.y); c.scale(v.s, v.s);
    c.imageSmoothingEnabled = v.s < 1.5;
    c.imageSmoothingQuality = 'high';
    if (state.gray) c.filter = 'grayscale(1)';
    c.shadowColor = 'rgba(0,0,0,.5)'; c.shadowBlur = 24 / v.s;
    c.drawImage(art.src, 0, 0);
    c.restore();

    // pixel grid when zoomed far in
    if (v.s >= 14) {
      const x0 = Math.max(0, Math.floor(-v.x / v.s)), x1 = Math.min(art.iw, Math.ceil((art.w - v.x) / v.s));
      const y0 = Math.max(0, Math.floor(-v.y / v.s)), y1 = Math.min(art.ih, Math.ceil((art.h - v.y) / v.s));
      c.beginPath();
      for (let x = x0; x <= x1; x++) { const sx = Math.round(v.x + x * v.s) + 0.5; c.moveTo(sx, v.y + y0 * v.s); c.lineTo(sx, v.y + y1 * v.s); }
      for (let y = y0; y <= y1; y++) { const sy = Math.round(v.y + y * v.s) + 0.5; c.moveTo(v.x + x0 * v.s, sy); c.lineTo(v.x + x1 * v.s, sy); }
      c.strokeStyle = 'rgba(0,0,0,0.22)'; c.lineWidth = 1; c.stroke();
    }

    // target marker
    const t = state.target;
    if (t) {
      const half = Math.floor(t.n / 2);
      const bx = v.x + (t.px - half) * v.s, by = v.y + (t.py - half) * v.s, bs = t.n * v.s;
      const cx = v.x + (t.px + 0.5) * v.s, cy = v.y + (t.py + 0.5) * v.s;
      c.lineWidth = 2;
      if (bs >= 14) {
        c.strokeStyle = '#000'; c.strokeRect(bx - 1, by - 1, bs + 2, bs + 2);
        c.strokeStyle = '#fff'; c.strokeRect(bx + 1, by + 1, bs - 2, bs - 2);
      } else {
        c.beginPath(); c.arc(cx, cy, 11, 0, Math.PI * 2); c.strokeStyle = '#000'; c.lineWidth = 4; c.stroke();
        c.beginPath(); c.arc(cx, cy, 11, 0, Math.PI * 2); c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke();
        c.beginPath(); c.arc(cx, cy, 1.8, 0, Math.PI * 2); c.fillStyle = '#fff'; c.fill();
      }
    }
  }

  function updateArtHud() {
    const parts = [];
    parts.push(`${SPACE === 'display-p3' ? 'P3' : 'sRGB'} ${F16 ? '16f' : '8-bit'}`);
    if (art.src) parts.push(Math.round(art.view.s * 100) + '%');
    parts.push(`${state.sample}×${state.sample} sample`);
    if (state.gray) parts.push('grayscale');
    if (art.mouse && art.src) {
      const [ix, iy] = toImage(art.mouse[0], art.mouse[1]);
      if (ix >= 0 && iy >= 0 && ix < art.iw && iy < art.ih) parts.push(`x ${Math.floor(ix)}, y ${Math.floor(iy)}`);
    }
    $('artHud').textContent = parts.join('  ·  ');
  }

  /** Average an n×n area around image pixel (ix, iy). */
  function sampleAt(ix, iy, n) {
    ix = Math.floor(ix); iy = Math.floor(iy);
    if (ix < 0 || iy < 0 || ix >= art.iw || iy >= art.ih) return null;
    const half = Math.floor(n / 2);
    const lin = settings.sampleMode === 'linear', f = lin ? Color.toLin : (x) => x, d = art.data, kk = art.k;
    let r = 0, g = 0, b = 0, k = 0;
    for (let y = iy - half; y <= iy + half; y++) {
      if (y < 0 || y >= art.ih) continue;
      for (let x = ix - half; x <= ix + half; x++) {
        if (x < 0 || x >= art.iw) continue;
        const i = (y * art.iw + x) * 4;
        r += f(d[i] * kk); g += f(d[i + 1] * kk); b += f(d[i + 2] * kk); k++;
      }
    }
    const avg = [r / k, g / k, b / k];
    return (lin ? avg.map(Color.toEnc) : avg).map((c) => clamp(c, 0, 1));
  }

  /* ----- loupe ----- */
  const loupe = $('loupe'), loupeCanvas = $('loupeCanvas'), loupeCtx = getCtx(loupeCanvas);
  const LOUPE_PX = 152, LOUPE_N = 13;
  loupeCanvas.width = loupeCanvas.height = LOUPE_PX * DPR();

  function drawLoupe(sx, sy, touch) {
    if (!art.src || state.tool !== 'pick' || art.pan || state.space) { loupe.hidden = true; return; }
    const [ix, iy] = toImage(sx, sy);
    if (ix < 0 || iy < 0 || ix >= art.iw || iy >= art.ih) { loupe.hidden = true; return; }
    loupe.hidden = false;
    const d = DPR(), c = loupeCtx, cell = LOUPE_PX / LOUPE_N, mid = Math.floor(LOUPE_N / 2);
    c.setTransform(d, 0, 0, d, 0, 0);
    const cx = Math.floor(ix), cy = Math.floor(iy);
    for (let j = 0; j < LOUPE_N; j++) {
      for (let i = 0; i < LOUPE_N; i++) {
        const x = cx - mid + i, y = cy - mid + j;
        if (x < 0 || y < 0 || x >= art.iw || y >= art.ih) { c.fillStyle = '#151515'; }
        else {
          const k = (y * art.iw + x) * 4;
          let rgb = [art.data[k] * art.k, art.data[k + 1] * art.k, art.data[k + 2] * art.k];
          if (state.gray) rgb = Color.gray(rgb);
          c.fillStyle = Color.css(rgb);
        }
        c.fillRect(i * cell, j * cell, cell + 0.6, cell + 0.6);
      }
    }
    c.strokeStyle = 'rgba(0,0,0,.18)'; c.lineWidth = 1; c.beginPath();
    for (let i = 1; i < LOUPE_N; i++) { const p = Math.round(i * cell) + 0.5; c.moveTo(p, 0); c.lineTo(p, LOUPE_PX); c.moveTo(0, p); c.lineTo(LOUPE_PX, p); }
    c.stroke();
    const n = Math.min(state.sample, LOUPE_N), off = (mid - Math.floor(n / 2)) * cell;
    c.lineWidth = 3; c.strokeStyle = '#000'; c.strokeRect(off - 1, off - 1, n * cell + 2, n * cell + 2);
    c.lineWidth = 1.5; c.strokeStyle = '#fff'; c.strokeRect(off + 0.5, off + 0.5, n * cell - 1, n * cell - 1);

    let avg = sampleAt(ix, iy, state.sample);
    if (state.gray) avg = Color.gray(avg);
    $('loupeSwatch').style.background = Color.css(avg);

    const W = 158, H = 190, gap = 26;
    let left, top;
    if (touch) { // keep it clear of the finger: centered above, or below if there's no room
      left = clamp(sx - W / 2, 6, art.w - W - 6);
      top = sy - H - 70;
      if (top < 6) top = Math.min(sy + 70, art.h - H - 6);
    } else {
      left = sx + gap; top = sy - gap - H;
      if (left + W > art.w - 6) left = sx - gap - W;
      if (top < 6) top = sy + gap;
    }
    loupe.style.left = left + 'px'; loupe.style.top = top + 'px';
  }

  /* ----- pointer handling on artwork -----
   * Mouse: click picks; right/middle-drag, Space or the hand tool pans; scroll zooms.
   * Touch/pen: drag to look through the loupe (shown above your finger), lift to pick.
   *            Two fingers pinch to zoom and drag to pan.
   */
  const artPtrs = new Map();           // active touch/pen pointers
  let pinch = null, touchPick = null;
  const localXY = (e) => { const r = art.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const pinchInfo = () => {
    const [a, b] = [...artPtrs.values()];
    return { cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1 };
  };

  art.canvas.addEventListener('pointerdown', (e) => {
    const [sx, sy] = localXY(e);
    art.canvas.setPointerCapture(e.pointerId);
    if (e.pointerType !== 'mouse') {
      artPtrs.set(e.pointerId, [sx, sy]);
      if (artPtrs.size === 2) {            // second finger: switch to pinch, cancel any pick
        touchPick = null; art.pan = null; loupe.hidden = true;
        pinch = pinchInfo();
        e.preventDefault(); return;
      }
      if (artPtrs.size > 2) return;
      if (state.tool === 'hand' || state.space) {
        art.pan = { x: e.clientX, y: e.clientY }; panel.classList.add('panning');
      } else if (state.tool === 'pick') {
        touchPick = { x: sx, y: sy };
        drawLoupe(sx, sy, true);
      }
      e.preventDefault(); return;
    }
    const panning = e.button === 1 || e.button === 2 || state.tool === 'hand' || state.space;
    if (panning) {
      art.pan = { x: e.clientX, y: e.clientY };
      panel.classList.add('panning'); loupe.hidden = true;
      e.preventDefault();
      return;
    }
    if (e.button === 0 && state.tool === 'pick') pickAt(sx, sy, false);
  });

  art.canvas.addEventListener('pointermove', (e) => {
    const [sx, sy] = localXY(e);
    if (e.pointerType !== 'mouse' && artPtrs.has(e.pointerId)) {
      artPtrs.set(e.pointerId, [sx, sy]);
      if (pinch && artPtrs.size === 2) {
        const now = pinchInfo();
        art.view.x += now.cx - pinch.cx; art.view.y += now.cy - pinch.cy; // two-finger pan
        zoomArtAt(now.cx, now.cy, now.d / pinch.d);                        // pinch zoom
        pinch = now; art.fitted = false;
        return;
      }
      if (touchPick) { touchPick = { x: sx, y: sy }; drawLoupe(sx, sy, true); return; }
    }
    art.mouse = e.pointerType === 'mouse' ? [sx, sy] : null;
    if (art.pan) {
      art.view.x += e.clientX - art.pan.x; art.view.y += e.clientY - art.pan.y;
      art.pan = { x: e.clientX, y: e.clientY }; art.fitted = false;
      drawArt();
      return;
    }
    if (e.pointerType === 'mouse') drawLoupe(sx, sy);
    updateArtHud();
  });

  function endArtPointer(e) {
    if (e.pointerType !== 'mouse') {
      const wasPicking = touchPick && artPtrs.size === 1 && e.type === 'pointerup';
      artPtrs.delete(e.pointerId);
      if (artPtrs.size < 2) pinch = null;
      if (wasPicking) {
        const { x, y } = touchPick;
        touchPick = null; loupe.hidden = true;
        if (pickAt(x, y, false)) revealWheelOnSmallScreens();
      }
      if (!artPtrs.size) { touchPick = null; loupe.hidden = true; }
    }
    art.pan = null; panel.classList.remove('panning');
  }
  art.canvas.addEventListener('pointerup', endArtPointer);
  art.canvas.addEventListener('pointercancel', endArtPointer);
  art.canvas.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse') { loupe.hidden = true; art.mouse = null; updateArtHud(); }
  });
  art.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  art.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = art.canvas.getBoundingClientRect();
    zoomArtAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    drawLoupe(e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  /** On stacked (tablet portrait / phone) layouts, bring the picker into view after a pick. */
  const stacked = () => matchMedia('(max-width: 1100px)').matches;
  const isTouch = () => matchMedia('(pointer: coarse)').matches;
  function revealWheelOnSmallScreens() {
    if (!stacked()) return;
    setTimeout(() => document.querySelector('.wheel-head').scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
  }

  function pickAt(sx, sy, random) {
    const [ix, iy] = toImage(sx, sy);
    const rgb = sampleAt(ix, iy, state.sample);
    if (!rgb) return false;
    setTarget(rgb, Math.floor(ix), Math.floor(iy), random);
    return true;
  }

  function randomTarget() {
    if (!art.src) return;
    const m = Math.max(Math.ceil(state.sample / 2), Math.round(Math.min(art.iw, art.ih) * 0.03));
    const px = m + Math.floor(Math.random() * (art.iw - 2 * m));
    const py = m + Math.floor(Math.random() * (art.ih - 2 * m));
    setTarget(sampleAt(px, py, state.sample), px, py, true);
    // bring it into view if it's off screen
    const v = art.view, cx = v.x + (px + 0.5) * v.s, cy = v.y + (py + 0.5) * v.s;
    if (cx < 0 || cy < 0 || cx > art.w || cy > art.h) { // only move the view if the spot is off screen
      v.x += art.w / 2 - cx; v.y += art.h / 2 - cy; art.fitted = false; drawArt();
    }
  }

  function setTarget(rgb, px, py, random) {
    state.target = { ...Color.describe(rgb), hsv: Color.rgbToHsv(...rgb), px, py, n: state.sample, random };
    state.revealed = false; state.result = null; state.hasGuess = false; state.recipe = null;
    if (state.mode === 'paint') resetParts();
    $('status').hidden = true;
    drawArt();
    updateAll();
    scheduleWheel(true);
  }

  function clearTarget() {
    state.target = null; state.revealed = false; state.result = null; state.hasGuess = false; state.recipe = null;
    if (state.mode === 'paint') resetParts();
    drawArt(); updateAll(); scheduleWheel(true);
  }

  /* ----- loading artwork ----- */
  function setArtwork(srcCanvas, id, info = {}) {
    // Copy into a canvas in the working space (P3 / float16 when available) so nothing is clipped or rounded.
    const c = document.createElement('canvas');
    c.width = srcCanvas.width; c.height = srcCanvas.height;
    const ctx = getCtx(c, { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    art.src = c; art.iw = c.width; art.ih = c.height;
    const px = readPixels(ctx, art.iw, art.ih);
    art.data = px.data; art.k = px.k;
    art.info = { ...info, w: art.iw, h: art.ih, float: px.float, ...analysePixels(px) };
    state.artId = id;
    $('emptyHint').hidden = true;
    renderArtPicker();
    clearTarget();
    fitArt();
  }

  /** Sample the image: does it hold more than 8-bit precision, and colors beyond sRGB? */
  function analysePixels({ data, k, float }) {
    const n = data.length / 4, step = Math.max(1, Math.floor(n / 40000));
    let deep = 0, wide = 0, count = 0;
    for (let i = 0; i < n; i += step) {
      const o = i * 4, rgb = [data[o] * k, data[o + 1] * k, data[o + 2] * k];
      if (float) for (const c of rgb) { const v = c * 255; if (Math.abs(v - Math.round(v)) > 0.2) { deep++; break; } }
      if (SPACE === 'display-p3' && !Color.inGamut(Color.convert(rgb, 'display-p3', 'srgb'), 0.01)) wide++;
      count++;
    }
    return { deep: float && deep / count > 0.1, wideShare: wide / count };
  }

  function loadBuiltIn(id) {
    document.body.style.cursor = 'progress';
    setTimeout(() => { setArtwork(Artworks.get(id), id); document.body.style.cursor = ''; }, 10);
  }

  let userArt = null;
  function loadFile(file) {
    if (!file || !file.type.startsWith('image/')) { setStatus('That file is not an image.', true); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    const headerP = fileHeaderInfo(file);
    img.onload = async () => {
      const MAX = F16 ? 3072 : 4096, k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      getCtx(c, { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const info = { name: file.name || 'Pasted image', ...(await headerP), scaled: k < 1 };
      userArt = { canvas: c, name: info.name, info };
      setArtwork(c, 'user', info);
    };
    img.onerror = () => { URL.revokeObjectURL(url); setStatus('Could not read that image.', true); };
    img.src = url;
  }

  /** Read the file header for its format and stored bit depth (PNG IHDR / JPEG SOF). */
  async function fileHeaderInfo(file) {
    try {
      const b = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
      if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
        const types = { 0: 'gray', 2: 'RGB', 3: 'indexed', 4: 'gray + alpha', 6: 'RGBA' };
        return { format: 'PNG', bits: b[24], layout: types[b[25]] || '' };
      }
      if (b[0] === 0xff && b[1] === 0xd8) {
        for (let i = 2; i < b.length - 9;) {
          if (b[i] !== 0xff) { i++; continue; }
          const m = b[i + 1];
          if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { format: 'JPEG', bits: b[i + 4] };
          i += 2 + ((b[i + 2] << 8) | b[i + 3]);
        }
        return { format: 'JPEG', bits: 8 };
      }
      return { format: (file.type.split('/')[1] || 'image').toUpperCase() };
    } catch (e) { return {}; }
  }

  function renderArtPicker() {
    const nav = $('artPicker');
    nav.innerHTML = '';
    for (const a of Artworks.list) {
      const b = document.createElement('button');
      b.className = 'chip' + (state.artId === a.id ? ' active' : '');
      b.textContent = a.name;
      b.onclick = () => loadBuiltIn(a.id);
      nav.appendChild(b);
    }
    if (userArt) {
      const b = document.createElement('button');
      b.className = 'chip' + (state.artId === 'user' ? ' active' : '');
      b.textContent = userArt.name.length > 22 ? userArt.name.slice(0, 20) + '…' : userArt.name;
      b.title = userArt.name;
      b.onclick = () => setArtwork(userArt.canvas, 'user', userArt.info);
      nav.appendChild(b);
    }
    const up = document.createElement('button');
    up.className = 'chip ghost'; up.textContent = '+ Your artwork';
    up.onclick = () => $('fileInput').click();
    nav.appendChild(up);
  }

  $('fileInput').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('emptyUpload').onclick = () => $('fileInput').click();
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragDepth++; $('dropOverlay').classList.add('show'); } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropOverlay').classList.remove('show'); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; $('dropOverlay').classList.remove('show');
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });

  /* ================= tools ================= */
  function setTool(t) {
    state.tool = t;
    document.querySelectorAll('.tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    panel.classList.toggle('pick', t === 'pick');
    panel.classList.toggle('hand', t === 'hand');
    if (t !== 'pick') loupe.hidden = true;
  }
  document.querySelectorAll('.tool[data-tool]').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $('zoomIn').onclick = () => zoomArtAt(art.w / 2, art.h / 2, 1.5);
  $('zoomOut').onclick = () => zoomArtAt(art.w / 2, art.h / 2, 1 / 1.5);
  $('fitBtn').onclick = fitArt;
  $('sampleBtn').onclick = cycleSample;
  $('grayBtn').onclick = toggleGray;
  $('isolateBtn').onclick = toggleIsolate;
  $('randomBtn').onclick = () => { randomTarget(); revealWheelOnSmallScreens(); };
  $('uploadBtn').onclick = () => $('fileInput').click();

  function cycleSample() {
    state.sample = SAMPLE_SIZES[(SAMPLE_SIZES.indexOf(state.sample) + 1) % SAMPLE_SIZES.length];
    $('sampleBtn').textContent = state.sample === 1 ? '1px' : `${state.sample}×${state.sample}`;
    save(); updateArtHud();
    if (art.mouse) drawLoupe(...art.mouse);
  }
  function toggleGray() {
    state.gray = !state.gray;
    $('grayBtn').classList.toggle('on', state.gray);
    drawArt();
  }
  function toggleIsolate() {
    if (!state.target && !state.isolate) { setStatus('Pick a target first, then isolate it.', true); return; }
    state.isolate = !state.isolate;
    $('isolateBtn').classList.toggle('on', state.isolate);
    updateIsolate();
  }
  function updateIsolate() {
    const on = state.isolate && !!state.target;
    $('isolate').hidden = !on;
    if (on) $('isolateSwatch').style.background = Color.css(state.target.rgb);
  }

  /* ================= wheel ================= */
  const wrap = $('wheelStage');
  const wheel = {
    canvas: $('wheelCanvas'), ctx: getCtx($('wheelCanvas')),
    buf: document.createElement('canvas'), size: 0,
    zoom: 1, cx: 0, cy: 0, drag: null, hover: null,
    rebuild: true, raf: 0,
  };
  const R_K = 0.47;
  const wR = () => wheel.size * R_K;
  const wheelToScreen = (wx, wy) => [(wx - wheel.cx) * wheel.zoom * wR() + wheel.size / 2, (wy - wheel.cy) * wheel.zoom * wR() + wheel.size / 2];
  const screenToWheel = (sx, sy) => [(sx - wheel.size / 2) / (wR() * wheel.zoom) + wheel.cx, (sy - wheel.size / 2) / (wR() * wheel.zoom) + wheel.cy];
  const hsToWheel = (h, s) => { const a = (h * Math.PI) / 180; return [s * Math.sin(a), -s * Math.cos(a)]; };
  const wheelToHs = (wx, wy) => { let h = (Math.atan2(wx, -wy) * 180) / Math.PI; if (h < 0) h += 360; return [h, Math.hypot(wx, wy)]; };
  const concealed = () => state.blind && !state.revealed && state.mode !== 'paint';

  function resizeWheel() {
    const r = wrap.getBoundingClientRect();
    const size = Math.floor(Math.max(200, Math.min(r.width, r.height)));
    if (size === wheel.size) return;
    wheel.size = size;
    const d = DPR();
    wheel.canvas.width = wheel.canvas.height = Math.round(size * d);
    wheel.canvas.style.width = wheel.canvas.style.height = size + 'px';
    scheduleWheel(true);
  }

  function scheduleWheel(rebuild) {
    if (rebuild) wheel.rebuild = true;
    if (wheel.raf) return;
    wheel.raf = requestAnimationFrame(() => {
      wheel.raf = 0;
      if (wheel.rebuild) { buildWheel(); wheel.rebuild = false; }
      drawWheel();
    });
  }

  /** Paint the hue/saturation disk at the current zoom into an offscreen buffer. */
  function buildWheel() {
    if (state.picker !== 'wheel') return buildShape();
    const d = DPR(), N = Math.round(wheel.size * d);
    if (!N) return;
    wheel.buf.width = wheel.buf.height = N;
    const bctx = getCtx(wheel.buf);
    const { img, p, S, dz } = pixelBuffer(bctx, N, N);
    const R = wR() * d, inv = 1 / (R * wheel.zoom), half = N / 2;
    const V = state.shade && !concealed() ? state.guess.v : 1;
    const edge = (1 + 2 * inv) * (1 + 2 * inv);
    const K = 3 / Math.PI;
    const lens2 = (R + 1) * (R + 1);
    for (let y = 0; y < N; y++) {
      const wy = (y + 0.5 - half) * inv + wheel.cy;
      const dy = y + 0.5 - half;
      let i = y * N * 4;
      for (let x = 0; x < N; x++, i += 4) {
        const dx = x + 0.5 - half;
        const d2 = dx * dx + dy * dy;
        if (d2 > lens2) continue; // outside the round lens
        const wx = dx * inv + wheel.cx;
        const r2 = wx * wx + wy * wy;
        if (r2 > edge) continue;
        const r = Math.sqrt(r2);
        const a = Math.min(clamp((1 - r) / inv + 0.5, 0, 1), clamp(R - Math.sqrt(d2) + 0.5, 0, 1));
        if (a <= 0) continue;
        let hh = Math.atan2(wx, -wy) * K; if (hh < 0) hh += 6;
        const s = r > 1 ? 1 : r;
        const c = V * s, xx = c * (1 - Math.abs((hh % 2) - 1)), m = V - c;
        let rr, gg, bb;
        switch (hh | 0) {
          case 0: rr = c; gg = xx; bb = 0; break;
          case 1: rr = xx; gg = c; bb = 0; break;
          case 2: rr = 0; gg = c; bb = xx; break;
          case 3: rr = 0; gg = xx; bb = c; break;
          case 4: rr = xx; gg = 0; bb = c; break;
          default: rr = c; gg = 0; bb = xx;
        }
        p[i] = (rr + m) * S + dz(); p[i + 1] = (gg + m) * S + dz(); p[i + 2] = (bb + m) * S + dz(); p[i + 3] = a * S;
      }
    }
    bctx.putImageData(img, 0, 0);

    // Guide grid when zoomed in: hue spokes + saturation rings for precise placement.
    const z = wheel.zoom;
    if (z >= 2.5) {
      bctx.save();
      bctx.scale(d, d);
      const [ox, oy] = wheelToScreen(0, 0);
      const Rz = wR() * z;
      bctx.beginPath(); bctx.arc(wheel.size / 2, wheel.size / 2, wR(), 0, Math.PI * 2); bctx.clip();
      bctx.beginPath(); bctx.arc(ox, oy, Rz, 0, Math.PI * 2); bctx.clip();
      const hueStep = z < 5 ? 15 : z < 12 ? 5 : z < 30 ? 2 : 1;
      const satStep = z < 5 ? 0.1 : z < 12 ? 0.05 : z < 30 ? 0.02 : 0.01;
      const line = (major) => { bctx.strokeStyle = major ? 'rgba(0,0,0,0.38)' : 'rgba(0,0,0,0.16)'; bctx.lineWidth = major ? 1.2 : 1; };
      for (let h = 0; h < 360; h += hueStep) {
        const [ex, ey] = wheelToScreen(...hsToWheel(h, 1));
        line(h % 30 === 0); bctx.beginPath(); bctx.moveTo(ox, oy); bctx.lineTo(ex, ey); bctx.stroke();
      }
      for (let s = satStep; s < 1.0001; s += satStep) {
        const major = Math.abs(s * 10 - Math.round(s * 10)) < 1e-6;
        line(major); bctx.beginPath(); bctx.arc(ox, oy, s * Rz, 0, Math.PI * 2); bctx.stroke();
      }
      // labels on major spokes that are on screen
      bctx.font = '600 11px Segoe UI, system-ui, sans-serif';
      bctx.fillStyle = 'rgba(0,0,0,0.6)';
      bctx.textAlign = 'center'; bctx.textBaseline = 'middle';
      const [cH] = wheelToHs(wheel.cx, wheel.cy);
      const cS = Math.hypot(wheel.cx, wheel.cy);
      for (let h = 0; h < 360; h += hueStep >= 5 ? 30 : 10) {
        const s = clamp(cS, 0.08, 0.97);
        const [lx, ly] = wheelToScreen(...hsToWheel(h, s));
        if (lx > 10 && ly > 10 && lx < wheel.size - 10 && ly < wheel.size - 10) bctx.fillText(h + '°', lx, ly);
      }
      void cH;
      bctx.restore();
    }
    $('wZoomLabel').textContent = Math.round(z * 100) + '%';
  }

  /** Small arrowhead on the guess→target line, pointing toward the target. */
  function arrowHead(c, gx, gy, tx, ty) {
    const L = Math.hypot(tx - gx, ty - gy);
    if (L < 34) return;
    const a = Math.atan2(ty - gy, tx - gx), x = tx - Math.cos(a) * 20, y = ty - Math.sin(a) * 20;
    c.save(); c.translate(x, y); c.rotate(a);
    c.beginPath(); c.moveTo(4, 0); c.lineTo(-7, -6); c.lineTo(-7, 6); c.closePath();
    c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 2; c.stroke(); c.fill();
    c.restore();
  }

  function marker(c, x, y, fill, kind) {
    c.save();
    if (kind === 'target') {
      c.translate(x, y); c.rotate(Math.PI / 4);
      c.fillStyle = fill; c.strokeStyle = '#111'; c.lineWidth = 5;
      c.strokeRect(-9, -9, 18, 18);
      c.strokeStyle = '#fff'; c.lineWidth = 2.5; c.fillRect(-9, -9, 18, 18); c.strokeRect(-9, -9, 18, 18);
    } else {
      c.beginPath(); c.arc(x, y, 12, 0, Math.PI * 2);
      if (fill) { c.fillStyle = fill; c.fill(); }
      c.lineWidth = 5; c.strokeStyle = 'rgba(0,0,0,.85)'; c.stroke();
      c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.stroke();
      if (!fill) {
        c.beginPath(); c.moveTo(x - 4, y); c.lineTo(x + 4, y); c.moveTo(x, y - 4); c.lineTo(x, y + 4);
        c.lineWidth = 1.5; c.stroke();
      }
    }
    c.restore();
  }

  function drawWheel() {
    const c = wheel.ctx, d = DPR();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, wheel.canvas.width, wheel.canvas.height);
    c.drawImage(wheel.buf, 0, 0);
    c.setTransform(d, 0, 0, d, 0, 0);
    if (state.picker !== 'wheel') return drawShapeMarkers(c);
    if (wheel.zoom > 1.001) { // lens rim so it reads as a magnifier
      c.beginPath(); c.arc(wheel.size / 2, wheel.size / 2, wR() + 1, 0, Math.PI * 2);
      c.lineWidth = 3; c.strokeStyle = 'rgba(255,255,255,.35)'; c.stroke();
    }
    c.save(); c.beginPath(); c.arc(wheel.size / 2, wheel.size / 2, wR() + 14, 0, Math.PI * 2); c.clip();

    const g = state.guess;
    const [gx, gy] = wheelToScreen(...hsToWheel(g.h, g.s));
    if (state.revealed && state.target) {
      const t = state.target.hsv;
      const [tx, ty] = wheelToScreen(...hsToWheel(t.h, t.s));
      c.save();
      c.setLineDash([6, 5]); c.lineWidth = 2;
      c.strokeStyle = 'rgba(0,0,0,.7)'; c.beginPath(); c.moveTo(gx, gy); c.lineTo(tx, ty); c.stroke();
      c.lineDashOffset = 5.5; c.strokeStyle = 'rgba(255,255,255,.9)'; c.beginPath(); c.moveTo(gx, gy); c.lineTo(tx, ty); c.stroke();
      c.restore();
      arrowHead(c, gx, gy, tx, ty);
      marker(c, gx, gy, Color.css(Color.hsvToRgb(g.h, g.s, g.v)), 'guess');
      marker(c, tx, ty, Color.css(state.target.rgb), 'target');
      c.font = '600 11px Segoe UI, system-ui, sans-serif';
      c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 3;
      const ly = ty < 30 ? ty + 26 : ty - 20;
      c.textAlign = 'center'; c.strokeText('TARGET', tx, ly); c.fillText('TARGET', tx, ly);
    } else if (state.target) {
      c.globalAlpha = state.hasGuess ? 1 : 0.55;
      marker(c, gx, gy, concealed() ? null : Color.css(Color.hsvToRgb(g.h, g.s, g.v)), 'guess');
      c.globalAlpha = 1;
    }
    c.restore();
  }
  const inLens = (sx, sy) => Math.hypot(sx - wheel.size / 2, sy - wheel.size / 2) <= wR() + 10;

  function setGuessFromWheel(sx, sy) {
    const [wx, wy] = screenToWheel(sx, sy);
    const [h, s] = wheelToHs(wx, wy);
    setGuess({ h, s: Math.min(1, s) });
  }

  const wheelPtrs = new Map();
  let wheelPinch = null;
  const wheelPinchInfo = () => {
    const [a, b] = [...wheelPtrs.values()];
    return { cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1 };
  };
  wheel.canvas.addEventListener('pointerdown', (e) => {
    const r = wheel.canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    wheel.canvas.setPointerCapture(e.pointerId);
    if (e.pointerType !== 'mouse') {
      wheelPtrs.set(e.pointerId, [sx, sy]);
      if (wheelPtrs.size === 2 && state.picker === 'wheel') {
        wheel.drag = null; wheelPinch = wheelPinchInfo(); e.preventDefault(); return;
      }
      if (wheelPtrs.size > 1) return;
    }
    if (state.picker !== 'wheel') {
      if (e.button !== 0) return;
      if (!state.target) { setStatus('Pick a color from the artwork first.', true); return; }
      if (state.revealed) return;
      const zone = hitZone(geom(), sx, sy);
      if (!zone) return;
      wheel.drag = { mode: 'shape', zone };
      applyZone(zone, sx, sy);
      e.preventDefault();
      return;
    }
    if (e.button === 0 && !state.space) {
      if (!state.target) { setStatus('Pick a color from the artwork first.', true); return; }
      if (state.revealed || !inLens(sx, sy)) return;
      wheel.drag = { mode: 'guess' };
      setGuessFromWheel(sx, sy);
    } else {
      wheel.drag = { mode: 'pan', x: sx, y: sy };
      wheel.canvas.classList.add('panning');
    }
    e.preventDefault();
  });
  wheel.canvas.addEventListener('pointermove', (e) => {
    const r = wheel.canvas.getBoundingClientRect(), sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (wheelPtrs.has(e.pointerId)) wheelPtrs.set(e.pointerId, [sx, sy]);
    if (wheelPinch && wheelPtrs.size === 2) {
      const now = wheelPinchInfo(), k = 1 / (wR() * wheel.zoom);
      wheel.cx -= (now.cx - wheelPinch.cx) * k; wheel.cy -= (now.cy - wheelPinch.cy) * k;
      zoomWheelAt(now.cx, now.cy, now.d / wheelPinch.d);
      wheelPinch = now;
      return;
    }
    if (state.picker !== 'wheel') {
      if (e.pointerType === 'mouse') shapeHud(sx, sy);
      if (wheel.drag && wheel.drag.mode === 'shape') applyZone(wheel.drag.zone, sx, sy);
      return;
    }
    const [wx, wy] = screenToWheel(sx, sy);
    const [h, s] = wheelToHs(wx, wy);
    updateWheelHud(h, s, s <= 1 && inLens(sx, sy));
    if (!wheel.drag) return;
    if (wheel.drag.mode === 'guess') setGuessFromWheel(sx, sy);
    else {
      const k = 1 / (wR() * wheel.zoom);
      wheel.cx -= (sx - wheel.drag.x) * k; wheel.cy -= (sy - wheel.drag.y) * k;
      wheel.drag.x = sx; wheel.drag.y = sy;
      clampWheelCenter(); scheduleWheel(true);
    }
  });
  function updateWheelHud(h, s, inside) {
    const hud = $('wheelHud');
    if (!inside) { hud.innerHTML = ''; return; }
    const dec = wheel.zoom >= 5 ? 1 : 0;
    const sw = concealed() ? '' : `<i style="background:${Color.css(Color.hsvToRgb(h, s, state.guess.v))}"></i>`;
    hud.innerHTML = `${sw}H ${h.toFixed(dec)}°  ·  S ${(s * 100).toFixed(dec)}%`;
  }
  const endWheelDrag = (e) => {
    wheelPtrs.delete(e.pointerId);
    if (wheelPtrs.size < 2) wheelPinch = null;
    wheel.drag = null; wheel.canvas.classList.remove('panning');
  };
  wheel.canvas.addEventListener('pointerup', endWheelDrag);
  wheel.canvas.addEventListener('pointercancel', endWheelDrag);
  wheel.canvas.addEventListener('pointerleave', () => { $('wheelHud').innerHTML = ''; });
  wheel.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  wheel.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.picker !== 'wheel') return;
    const r = wheel.canvas.getBoundingClientRect();
    zoomWheelAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  function zoomWheelAt(sx, sy, factor) {
    const [wx, wy] = screenToWheel(sx, sy);
    wheel.zoom = clamp(wheel.zoom * factor, 1, 60);
    const k = 1 / (wR() * wheel.zoom);
    wheel.cx = wx - (sx - wheel.size / 2) * k;
    wheel.cy = wy - (sy - wheel.size / 2) * k;
    clampWheelCenter();
    scheduleWheel(true);
  }
  function clampWheelCenter() {
    if (wheel.zoom <= 1.0001) { wheel.cx = 0; wheel.cy = 0; return; }
    const r = Math.hypot(wheel.cx, wheel.cy);
    if (r > 1) { wheel.cx /= r; wheel.cy /= r; }
  }
  /** Zoom the wheel in, centered on the current guess (handy for fine adjustment). */
  function zoomWheelOnGuess(factor) {
    const [gx, gy] = hsToWheel(state.guess.h, state.guess.s);
    if (state.hasGuess && wheel.zoom * factor > 1.01) { wheel.cx = gx; wheel.cy = gy; }
    wheel.zoom = clamp(wheel.zoom * factor, 1, 60);
    clampWheelCenter(); scheduleWheel(true);
  }
  $('wZoomIn').onclick = () => zoomWheelOnGuess(1.6);
  $('wZoomOut').onclick = () => zoomWheelOnGuess(1 / 1.6);
  $('wZoomReset').onclick = () => { wheel.zoom = 1; wheel.cx = wheel.cy = 0; scheduleWheel(true); };

  /* ================= other picker styles ================= */
  // Square (Photoshop), hue ring + square (Procreate/CSP), hue ring + triangle (Krita/Painter).
  // All map to the same HSB guess, so scoring is identical whichever style you use.
  function triVerts(c, r, hue) {
    const pt = (deg) => { const a = (deg * Math.PI) / 180; return [c + r * Math.sin(a), c - r * Math.cos(a)]; };
    return { H: pt(hue), W: pt(hue + 240), B: pt(hue + 120) }; // hue vertex points at the hue on the ring
  }
  function geom() {
    const S = wheel.size, c = S / 2;
    if (state.picker === 'square') {
      const Q = S * 0.8, x0 = S * 0.04, y0 = (S - Q) / 2;
      return { S, c, sq: { x: x0, y: y0, w: Q, h: Q }, strip: { x: x0 + Q + S * 0.05, y: y0, w: S * 0.08, h: Q } };
    }
    const R1 = S * 0.47, R0 = S * 0.385;
    if (state.picker === 'ringsquare') { const k = R0 * 0.68; return { S, c, R1, R0, sq: { x: c - k, y: c - k, w: 2 * k, h: 2 * k } }; }
    return { S, c, R1, R0, tri: triVerts(c, R0 * 0.93, state.guess.h) };
  }
  // Triangle: P = B + v·(W − B) + v·s·(H − W)  (exactly how HSB mixes: black → white → pure hue)
  const triPoint = (T, s, v) => [
    T.B[0] + v * (T.W[0] - T.B[0]) + v * s * (T.H[0] - T.W[0]),
    T.B[1] + v * (T.W[1] - T.B[1]) + v * s * (T.H[1] - T.W[1]),
  ];
  function triInverse(T, x, y) {
    const e1x = T.W[0] - T.B[0], e1y = T.W[1] - T.B[1], e2x = T.H[0] - T.W[0], e2y = T.H[1] - T.W[1];
    const dx = x - T.B[0], dy = y - T.B[1], det = e1x * e2y - e1y * e2x;
    const a = clamp((dx * e2y - dy * e2x) / det, 0, 1);
    const b = clamp((e1x * dy - e1y * dx) / det, 0, a);
    return { v: a, s: a > 1e-6 ? b / a : 0 };
  }
  const ringHue = (G, x, y) => { let h = (Math.atan2(x - G.c, -(y - G.c)) * 180) / Math.PI; if (h < 0) h += 360; return h; };

  function buildShape() {
    const d = DPR(), N = Math.round(wheel.size * d);
    if (!N) return;
    wheel.buf.width = wheel.buf.height = N;
    const bctx = getCtx(wheel.buf), { img, p, S, dz } = pixelBuffer(bctx, N, N);
    const G = geom(), H6 = state.guess.h / 60;
    const put = (i, h6, s, v, a) => {
      const c = v * s, x = c * (1 - Math.abs((h6 % 2) - 1)), m = v - c;
      let r, g, b;
      switch (h6 | 0) {
        case 0: r = c; g = x; b = 0; break;
        case 1: r = x; g = c; b = 0; break;
        case 2: r = 0; g = c; b = x; break;
        case 3: r = 0; g = x; b = c; break;
        case 4: r = x; g = 0; b = c; break;
        default: r = c; g = 0; b = x;
      }
      p[i] = (r + m) * S + dz(); p[i + 1] = (g + m) * S + dz(); p[i + 2] = (b + m) * S + dz(); p[i + 3] = a * S;
    };
    const rect = (R, fn) => {
      const x0 = Math.round(R.x * d), y0 = Math.round(R.y * d), w = Math.round(R.w * d), h = Math.round(R.h * d);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) fn(((y0 + yy) * N + x0 + xx) * 4, xx / (w - 1), yy / (h - 1));
    };
    if (G.R1) { // hue ring
      const c = G.c * d, R1 = G.R1 * d, R0 = G.R0 * d, K = 3 / Math.PI;
      for (let y = 0; y < N; y++) {
        const dy = y + 0.5 - c;
        for (let x = 0; x < N; x++) {
          const dx = x + 0.5 - c, r = Math.sqrt(dx * dx + dy * dy);
          if (r < R0 - 1 || r > R1 + 1) continue;
          const a = Math.min(clamp(R1 - r + 0.5, 0, 1), clamp(r - R0 + 0.5, 0, 1));
          let h6 = Math.atan2(dx, -dy) * K; if (h6 < 0) h6 += 6;
          put((y * N + x) * 4, h6, 1, 1, a);
        }
      }
    }
    if (G.sq) rect(G.sq, (i, u, v) => put(i, H6, u, 1 - v, 1));
    if (G.strip) rect(G.strip, (i, u, v) => put(i, (v * 6) % 6, 1, 1, 1));
    if (G.tri) {
      const V = [G.tri.H, G.tri.W, G.tri.B].map(([x, y]) => [x * d, y * d]);
      const T = { H: V[0], W: V[1], B: V[2] };
      const cx = (V[0][0] + V[1][0] + V[2][0]) / 3, cy = (V[0][1] + V[1][1] + V[2][1]) / 3;
      const edges = [[V[0], V[1]], [V[1], V[2]], [V[2], V[0]]].map(([P, Q]) => {
        let nx = -(Q[1] - P[1]), ny = Q[0] - P[0];
        const len = Math.hypot(nx, ny); nx /= len; ny /= len;
        if (nx * (cx - P[0]) + ny * (cy - P[1]) < 0) { nx = -nx; ny = -ny; }
        return [nx, ny, -(nx * P[0] + ny * P[1])];
      });
      const xs = V.map((v) => v[0]), ys = V.map((v) => v[1]);
      const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), x1 = Math.min(N - 1, Math.ceil(Math.max(...xs)) + 1);
      const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1), y1 = Math.min(N - 1, Math.ceil(Math.max(...ys)) + 1);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5, py = y + 0.5;
          let m = Infinity;
          for (const [nx, ny, c0] of edges) m = Math.min(m, nx * px + ny * py + c0);
          if (m < -1) continue;
          const sv = triInverse(T, px, py);
          put((y * N + x) * 4, H6, sv.s, sv.v, clamp(m + 0.5, 0, 1));
        }
      }
    }
    bctx.putImageData(img, 0, 0);
  }

  const innerPos = (G, s, v) => (G.sq ? [G.sq.x + s * G.sq.w, G.sq.y + (1 - v) * G.sq.h] : triPoint(G.tri, s, v));
  function huePos(G, h) {
    if (G.strip) return [G.strip.x + G.strip.w / 2, G.strip.y + (h / 360) * G.strip.h];
    const r = (G.R0 + G.R1) / 2, a = (h * Math.PI) / 180;
    return [G.c + r * Math.sin(a), G.c - r * Math.cos(a)];
  }
  function hueMarker(c, G, h, kind) {
    const [x, y] = huePos(G, h);
    const fill = Color.css(Color.hsvToRgb(h, 1, 1));
    if (kind === 'target') return marker(c, x, y, fill, 'target');
    c.save();
    c.beginPath();
    if (G.strip) { const w = G.strip.w + 8; c.rect(x - w / 2, y - 5, w, 10); }
    else c.arc(x, y, (G.R1 - G.R0) * 0.42, 0, Math.PI * 2);
    c.fillStyle = fill; c.fill();
    c.lineWidth = 5; c.strokeStyle = 'rgba(0,0,0,.85)'; c.stroke();
    c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.stroke();
    c.restore();
  }
  function drawShapeMarkers(c) {
    if (!state.target) return;
    const G = geom(), g = state.guess;
    const [gx, gy] = innerPos(G, g.s, g.v);
    const gcol = Color.css(Color.hsvToRgb(g.h, g.s, g.v));
    if (state.revealed) {
      const t = state.target.hsv;
      const [tx, ty] = innerPos(G, t.s, t.v);
      c.save(); c.setLineDash([6, 5]); c.lineWidth = 2;
      c.strokeStyle = 'rgba(0,0,0,.7)'; c.beginPath(); c.moveTo(gx, gy); c.lineTo(tx, ty); c.stroke();
      c.lineDashOffset = 5.5; c.strokeStyle = 'rgba(255,255,255,.9)'; c.beginPath(); c.moveTo(gx, gy); c.lineTo(tx, ty); c.stroke();
      c.restore();
      arrowHead(c, gx, gy, tx, ty);
      hueMarker(c, G, g.h, 'guess');
      hueMarker(c, G, t.h, 'target');
      marker(c, gx, gy, gcol, 'guess');
      marker(c, tx, ty, Color.css(state.target.rgb), 'target');
      c.font = '600 11px Segoe UI, system-ui, sans-serif';
      c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,.8)'; c.lineWidth = 3; c.textAlign = 'center';
      const ly = ty < 30 ? ty + 26 : ty - 20;
      c.strokeText('TARGET', tx, ly); c.fillText('TARGET', tx, ly);
    } else {
      c.globalAlpha = state.hasGuess ? 1 : 0.55;
      hueMarker(c, G, g.h, 'guess');
      marker(c, gx, gy, concealed() ? null : gcol, 'guess');
      c.globalAlpha = 1;
    }
  }
  function hitZone(G, x, y) {
    const pad = 10;
    const inRect = (R) => x >= R.x - pad && x <= R.x + R.w + pad && y >= R.y - pad && y <= R.y + R.h + pad;
    if (G.strip) return inRect(G.strip) ? 'hue' : inRect(G.sq) ? 'sv' : null;
    const r = Math.hypot(x - G.c, y - G.c);
    if (r >= G.R0 - 2 && r <= G.R1 + pad) return 'hue';
    return r < G.R0 - 2 ? 'sv' : null;
  }
  function applyZone(zone, x, y) {
    const G = geom();
    if (zone === 'hue') {
      setGuess({ h: G.strip ? clamp((y - G.strip.y) / G.strip.h, 0, 0.9999) * 360 : ringHue(G, x, y) });
    } else if (G.sq) {
      setGuess({ s: clamp((x - G.sq.x) / G.sq.w, 0, 1), v: clamp(1 - (y - G.sq.y) / G.sq.h, 0, 1) });
    } else {
      setGuess(triInverse(G.tri, x, y));
    }
  }
  function shapeHud(x, y) {
    const G = geom(), zone = hitZone(G, x, y), hud = $('wheelHud');
    if (!zone) { hud.innerHTML = ''; return; }
    let h = state.guess.h, sv;
    if (zone === 'hue') h = G.strip ? clamp((y - G.strip.y) / G.strip.h, 0, 0.9999) * 360 : ringHue(G, x, y);
    else sv = G.sq ? { s: clamp((x - G.sq.x) / G.sq.w, 0, 1), v: clamp(1 - (y - G.sq.y) / G.sq.h, 0, 1) } : triInverse(G.tri, x, y);
    const rgb = sv ? Color.hsvToRgb(h, sv.s, sv.v) : Color.hsvToRgb(h, 1, 1);
    const sw = concealed() ? '' : `<i style="background:${Color.css(rgb)}"></i>`;
    hud.innerHTML = sv ? `${sw}S ${Math.round(sv.s * 100)}%  ·  B ${Math.round(sv.v * 100)}%` : `${sw}H ${Math.round(h)}°`;
  }

  function setPicker(p) {
    if (!PICKERS.includes(p)) return;
    state.picker = p; save();
    document.querySelectorAll('.pstyle').forEach((b) => {
      const on = b.dataset.picker === p;
      b.classList.toggle('active', on); b.setAttribute('aria-checked', on);
    });
    $('wheelZoom').classList.toggle('off', p !== 'wheel');
    $('shadeChip').hidden = p !== 'wheel';
    $('wheelHud').innerHTML = '';
    scheduleWheel(true);
    updateLockButton();
  }
  document.querySelectorAll('.pstyle').forEach((b) => (b.onclick = () => setPicker(b.dataset.picker)));

  /* ================= sliders ================= */
  function makeSlider(id, onValue) {
    const el = $(id), track = el.querySelector('.track'), thumb = el.querySelector('.thumb'), tick = el.querySelector('.tick');
    const fromEvent = (e) => { const r = track.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width, 0, 1); };
    let value = 0;
    el.addEventListener('pointerdown', (e) => {
      if (!state.target) { setStatus('Pick a color from the artwork first.', true); return; }
      if (state.revealed) return;
      el.setPointerCapture(e.pointerId); el.focus();
      onValue(fromEvent(e));
      const move = (ev) => onValue(fromEvent(ev));
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
    });
    el.addEventListener('keydown', (e) => {
      const step = (e.shiftKey ? 5 : 1) / (id === 'hSlider' ? 360 : 100);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { onValue(clamp(value - step, 0, 1)); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { onValue(clamp(value + step, 0, 1)); e.preventDefault(); e.stopPropagation(); }
    });
    // Fix-direction arrows: from your value to the target (two segments if hue wraps around 0°/360°)
    const deltas = [0, 1].map(() => { const d = document.createElement('div'); d.className = 'delta'; d.hidden = true; el.insertBefore(d, thumb); return d; });
    return {
      set(v) { value = v; thumb.style.left = v * 100 + '%'; el.setAttribute('aria-valuenow', Math.round(v * 100)); },
      track, thumb,
      tick(v) { tick.hidden = v == null; if (v != null) tick.style.left = v * 100 + '%'; },
      delta(from, to, wrap) {
        deltas.forEach((d) => (d.hidden = true));
        if (from == null || Math.abs(to - from) < 0.006) return;
        const segs = !wrap || Math.abs(to - from) <= 0.5 ? [[from, to, true]]
          : to < from ? [[from, 1, false], [0, to, true]] : [[from, 0, false], [1, to, true]];
        segs.forEach(([a, b, head], i) => {
          const d = deltas[i];
          d.hidden = false;
          d.style.left = Math.min(a, b) * 100 + '%'; d.style.width = Math.abs(b - a) * 100 + '%';
          d.className = 'delta ' + (b > a ? 'right' : 'left') + (head ? ' head' : '');
        });
      },
    };
  }
  const sl = {
    h: makeSlider('hSlider', (v) => setGuess({ h: v * 360 })),
    s: makeSlider('sSlider', (v) => setGuess({ s: v })),
    v: makeSlider('vSlider', (v) => setGuess({ v })),
  };
  const HUE_GRADIENT = 'linear-gradient(to right,' + [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 360]
    .map((h) => `${Color.css(Color.hsvToRgb(h, 1, 1))} ${(h / 360) * 100}%`).join(',') + ')';
  sl.h.track.style.background = HUE_GRADIENT;

  function bindInput(id, key, scale) {
    const inp = $(id);
    inp.addEventListener('change', () => {
      if (!state.target || state.revealed) { syncGuessUI(); return; }
      const n = parseFloat(inp.value);
      if (!Number.isFinite(n)) { syncGuessUI(); return; }
      setGuess({ [key]: key === 'h' ? ((n % 360) + 360) % 360 : clamp(n / scale, 0, 1) });
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.blur(); } e.stopPropagation(); });
  }
  bindInput('hInput', 'h', 1); bindInput('sInput', 's', 100); bindInput('vInput', 'v', 100);

  function setGuess(patch) {
    if (!state.target || state.revealed) return;
    const vChanged = patch.v !== undefined && patch.v !== state.guess.v;
    const hChanged = patch.h !== undefined && patch.h !== state.guess.h;
    Object.assign(state.guess, patch);
    state.guess.h = ((state.guess.h % 360) + 360) % 360;
    const firstGuess = !state.hasGuess;
    state.hasGuess = true;
    syncGuessUI();
    if (firstGuess) updateAll();
    scheduleWheel(state.picker === 'wheel' ? vChanged && state.shade && !concealed() : hChanged);
  }

  function syncGuessUI() {
    const g = state.guess, hide = concealed();
    sl.h.set(g.h / 360); sl.s.set(g.s); sl.v.set(g.v);
    const fine = +settings.precision !== 8, nf = (x) => (fine ? +x.toFixed(1) : Math.round(x));
    $('hInput').value = nf(g.h); $('sInput').value = nf(g.s * 100); $('vInput').value = nf(g.v * 100);
    const full = Color.css(Color.hsvToRgb(g.h, 1, 1));
    if (hide) {
      sl.s.track.style.background = `linear-gradient(to right, #c4c4c4, ${full})`;
      sl.v.track.style.background = 'linear-gradient(to right, #000, #fff)';
      [sl.h, sl.s, sl.v].forEach((s) => (s.thumb.style.background = '#d9d9d9'));
      sl.h.thumb.style.background = full;
    } else {
      sl.s.track.style.background = `linear-gradient(to right, ${Color.css(Color.hsvToRgb(g.h, 0, g.v))}, ${Color.css(Color.hsvToRgb(g.h, 1, g.v))})`;
      sl.v.track.style.background = `linear-gradient(to right, #000, ${Color.css(Color.hsvToRgb(g.h, g.s, 1))})`;
      const col = Color.css(Color.hsvToRgb(g.h, g.s, g.v));
      sl.h.thumb.style.background = full; sl.s.thumb.style.background = col; sl.v.thumb.style.background = col;
    }
    renderMatch();
  }

  /** Your answer as a color: HSB → RGB in the working space, rounded to the chosen bit depth. */
  const guessRgb = (g = state.guess) => (state.mode === 'paint' && g === state.guess
    ? (state.mixRgb || [0, 0, 0]).slice()
    : Color.quantize(Color.hsvToRgb(g.h, g.s, g.v), +settings.precision || 0));
  /** Marks colors that only exist on wide-gamut screens. */
  const beyondSrgb = (rgb) => SPACE === 'display-p3' && !Color.inGamut(Color.convert(rgb, 'display-p3', 'srgb'), 0.01);

  /** The big Target | Your color comparison panel under the wheel. */
  function renderMatch() {
    const t = state.target, g = state.guess, hide = concealed();
    const mt = $('matchTarget'), mg = $('matchGuess');
    const grgb = guessRgb(g);
    mt.classList.toggle('empty', !t);
    mt.style.background = t ? Color.css(t.rgb) : '';
    setInk(mt, t && t.rgb);
    $('matchTargetVal').textContent = !t ? 'Pick a color from the artwork' : state.revealed ? Color.format(t.rgb, state.format) + (beyondSrgb(t.rgb) ? ' · beyond sRGB' : '') : '';
    const showGuess = !!t && state.hasGuess && !hide;
    mg.classList.toggle('empty', !t || (!state.hasGuess && !hide));
    mg.classList.toggle('hidden-guess', !!t && hide);
    mg.style.background = showGuess ? Color.css(grgb) : '';
    setInk(mg, showGuess && grgb);
    $('matchGuessVal').textContent = !t ? '' : hide ? 'Hidden (Blind mode)' : !state.hasGuess ? (state.mode === 'paint' ? 'Add paint' : 'Click the wheel') : Color.format(grgb, state.format) + (beyondSrgb(grgb) ? ' · beyond sRGB' : '');
  }
  /** Pick black or white label text so it stays readable on any swatch. */
  function setInk(el, rgb) {
    el.classList.toggle('dark-ink', !!rgb && Color.rgbToLab(...rgb)[0] > 62);
  }

  /* ================= scoring ================= */
  function lockIn() {
    if (!state.target) { setStatus('Pick a color from the artwork first.', true); return; }
    if (state.revealed) return;
    if (!state.hasGuess) { setStatus('Place your guess on the wheel first.', true); return; }
    const g = state.guess, t = state.target;
    const grgb = guessRgb(g);
    const metric = settings.metric, strictness = settings.strictness;
    const dE = Color.difference(t, Color.describe(grgb), metric);
    const acc = Color.accuracy(dE, metric, strictness);
    let dh = g.h - t.hsv.h; if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
    state.result = { dE, acc, dh, ds: g.s - t.hsv.s, dv: g.v - t.hsv.v, grgb, metric, strictness };
    state.revealed = true;
    const r6 = (x) => +x.toFixed(6);
    state.history.push({
      t: t.rgb.map(r6), g: grgb.map(r6), space: SPACE, metric, strictness, acc: +acc.toFixed(1), dE: +dE.toFixed(3),
      dh: +state.result.dh.toFixed(1), ds: +state.result.ds.toFixed(3), dv: +state.result.dv.toFixed(3),
      ts: t.hsv.s, art: state.artId, at: Date.now(), disp: DISPLAY_ID, mode: state.mode,
      ...(state.mode === 'paint' ? { palette: state.paletteId, parts: currentParts().slice() } : {}),
    });
    save();
    updateAll();
    scheduleWheel(true);
    if (state.mode === 'paint') computeRecipe();
  }

  function next() {
    if (state.target && state.target.random) randomTarget();
    else clearTarget();
  }

  function grade(acc) {
    if (acc >= 95) return 'Perfect eye';
    if (acc >= 88) return 'Sharp';
    if (acc >= 75) return 'Close';
    if (acc >= 55) return 'In the neighborhood';
    return 'Way off';
  }
  function scoreColor(acc) {
    // red → amber → green
    const h = clamp((acc - 40) / 55, 0, 1) * 130;
    return `hsl(${h}, 80%, 62%)`;
  }

  /* ================= UI sync ================= */
  /** Short-lived message above the main button (e.g. "Pick a color first"). */
  function setStatus(msg, nudge) {
    if (!nudge) return;
    const el = $('status');
    el.textContent = msg; el.hidden = false;
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
    $('lockBtn').classList.remove('shake'); void $('lockBtn').offsetWidth; $('lockBtn').classList.add('shake');
    clearTimeout(setStatus.t); setStatus.t = setTimeout(() => (el.hidden = true), 2600);
  }
  const ICONS = {
    drop: '<svg viewBox="0 0 24 24"><path d="M15.5 3.5a2.4 2.4 0 0 1 3.4 0l1.6 1.6a2.4 2.4 0 0 1 0 3.4L18 11l-5-5z"/><path d="M13 6l5 5"/><path d="M14.5 9.5L6 18l-2.5.8.8-2.5L12.8 7.8"/></svg>',
    aim: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/></svg>',
    lock: '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M5 12h13M13 6.5 18.5 12 13 17.5"/></svg>',
  };
  function updateLockButton() {
    const btn = $('lockBtn'), where = state.picker === 'wheel' ? 'wheel' : 'picker';
    let icon, label, hint, cls, enabled;
    if (!state.target) {
      icon = ICONS.drop; label = 'Step 1 · Pick a color'; cls = 'waiting'; enabled = false;
      hint = !art.src ? 'Load an artwork to begin'
        : isTouch() ? 'Drag on the artwork and lift to pick, or tap the dice' : 'Click the artwork with the eyedropper, or press R';
    } else if (state.revealed) {
      icon = ICONS.next; label = 'Next color'; cls = 'next'; enabled = true;
      hint = state.target.random ? 'Another random spot · or pick one yourself' : 'Or pick a new color from the artwork';
    } else if (!state.hasGuess && state.mode === 'paint') {
      icon = ICONS.aim; label = 'Step 2 · Mix it'; cls = 'waiting'; enabled = false;
      hint = 'Add paint with + until your mix matches the target';
    } else if (!state.hasGuess) {
      icon = ICONS.aim; label = `Step 2 · Find it on the ${where}`; cls = 'waiting'; enabled = false;
      hint = state.picker === 'wheel' ? (isTouch() ? 'Tap the wheel, then set brightness with B · pinch to zoom' : 'Click the wheel, then set brightness with B') : 'Pick the hue, then the shade inside';
    } else {
      icon = ICONS.lock; label = state.mode === 'paint' ? 'Step 3 · Lock in mix' : 'Step 3 · Lock in guess'; cls = 'ready'; enabled = true;
      hint = state.mode === 'paint' ? 'Reveals the real color and the best recipe this palette can make' : 'Reveals the real color and your accuracy';
      const habits = settings.habitHints ? findHabits(scopedHistory()).slice(0, 2) : [];
      if (habits.length) hint = `Habit check: you tend to ${habits.map((h) => h.phrase).join(' and ')}`;
    }
    btn.className = 'lock-btn ' + cls;
    btn.disabled = !enabled;
    btn.innerHTML = `${icon}<span>${label}</span>${enabled ? '<kbd>Enter</kbd>' : ''}`;
    $('lockHint').textContent = hint;
    $('lockHint').classList.toggle('habit-hint', hint.startsWith('Habit check'));
  }
  const updateStatus = updateLockButton;

  function updateAll() {
    const t = state.target;
    // target swatches
    $('targetCard').hidden = !t;
    if (t) $('targetSwatch').style.background = Color.css(t.rgb);
    updateIsolate();
    syncGuessUI();


    // score
    const sn = $('scoreNum');
    if (state.result) {
      sn.textContent = '%' + Math.round(state.result.acc);
      sn.style.color = scoreColor(state.result.acc);
      $('scoreLabel').innerHTML = 'Accuracy<br><small>' + grade(state.result.acc) + '</small>';
    } else {
      sn.textContent = '%–'; sn.style.color = '#777'; $('scoreLabel').textContent = 'Accuracy';
    }

    // slider target ticks
    if (state.revealed) {
      const g = state.guess;
      sl.h.tick(t.hsv.h / 360); sl.s.tick(t.hsv.s); sl.v.tick(t.hsv.v);
      const nearGray = t.hsv.s < 0.08 || t.hsv.v < 0.06;
      sl.h.delta(nearGray ? null : g.h / 360, t.hsv.h / 360, true); sl.s.delta(g.s, t.hsv.s); sl.v.delta(g.v, t.hsv.v);
    } else {
      sl.h.tick(null); sl.s.tick(null); sl.v.tick(null);
      sl.h.delta(null); sl.s.delta(null); sl.v.delta(null);
    }

    renderBreakdown();
    renderReadouts();
    renderHistory();
    if (state.mode === 'paint') renderPaint();
    updateStatus();
    $('blindChip').classList.toggle('on', state.blind);
    $('shadeChip').classList.toggle('on', state.shade);
  }

  /* ----- temperature, tint and habits -----
   * Measured in CIE Lab like a photo editor's white balance:
   * temperature = shift along the orange↔blue axis, tint = shift along the magenta↔green axis.
   */
  const TEMP_AXIS = [Math.cos(65 * Math.PI / 180), Math.sin(65 * Math.PI / 180)];   // toward orange
  const TINT_AXIS = [Math.cos(-25 * Math.PI / 180), Math.sin(-25 * Math.PI / 180)]; // toward magenta
  function labShift(tLab, gLab) {
    const dL = gLab[0] - tLab[0], da = gLab[1] - tLab[1], db = gLab[2] - tLab[2];
    const dC = Math.hypot(gLab[1], gLab[2]) - Math.hypot(tLab[1], tLab[2]);
    return { dL, dC, warm: da * TEMP_AXIS[0] + db * TEMP_AXIS[1], tint: da * TINT_AXIS[0] + db * TINT_AXIS[1] };
  }
  function historyShift(h) {
    if (!h._shift) {
      const sp = h.space || 'srgb';
      Object.defineProperty(h, '_shift', { value: labShift(Color.rgbToLab(...h.t, sp), Color.rgbToLab(...h.g, sp)), enumerable: false });
    }
    return h._shift;
  }

  const HABITS = {
    warm: { icon: '🔥', label: 'Runs warm', phrase: 'run warm', tip: 'Shadows, grays and skies are usually cooler than they feel. Try nudging toward blue.' },
    cool: { icon: '❄️', label: 'Runs cool', phrase: 'run cool', tip: 'Warm light and skin tones are often warmer than they feel. Try nudging toward orange.' },
    magenta: { icon: '🌸', label: 'Leans magenta', phrase: 'lean magenta', tip: 'Foliage and many grays carry more green than they seem. Try a touch of green.' },
    green: { icon: '🌿', label: 'Leans green', phrase: 'lean green', tip: 'Try a touch more magenta or red than feels right.' },
    light: { icon: '☀️', label: 'Guesses light', phrase: 'go too light', tip: 'Colors next to dark areas look lighter than they are. Isolate (X) shows the color on its own.' },
    dark: { icon: '🌑', label: 'Guesses dark', phrase: 'go too dark', tip: 'Colors next to light areas look darker than they are. Isolate (X) shows the color on its own.' },
    oversat: { icon: '🎨', label: 'Over-saturates', phrase: 'over-saturate', tip: 'Most painted colors are grayer than they feel. Pull saturation back a little.' },
    undersat: { icon: '🌫️', label: 'Under-saturates', phrase: 'under-saturate', tip: 'Push saturation a little further than feels right.' },
    hue: { icon: '🎯', label: 'Hue drifts', phrase: 'drift in hue', tip: 'Zoom the wheel in and use the spoke guides to place hue more precisely.' },
  };
  /**
   * A habit = a consistent lean, not a one-off: the average shift must be clear AND most
   * rounds must lean the same way. Looks at your last 15 rounds.
   */
  function findHabits(H) {
    const last = H.slice(-15);
    if (last.length < 4) return [];
    const out = [];
    const lean = (vals, thresh, posId, negId, unit, minAbs = 1) => {
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      if (Math.abs(mean) < thresh) return;
      const counted = vals.filter((v) => Math.abs(v) >= minAbs);
      const same = counted.filter((v) => Math.sign(v) === Math.sign(mean)).length;
      if (counted.length < 3 || same / vals.length < 0.6) return;
      const id = mean > 0 ? posId : negId;
      out.push({ id, ...HABITS[id], strength: (Math.abs(mean) / thresh) * (same / vals.length),
        detail: `${mean > 0 ? '+' : '−'}${Math.abs(mean).toFixed(1)} ${unit} on average · ${same} of ${vals.length} rounds` });
    };
    const shifts = last.map(historyShift);
    lean(shifts.map((s) => s.warm), 2.5, 'warm', 'cool', 'warmth');
    lean(shifts.map((s) => s.tint), 2.5, 'magenta', 'green', 'tint');
    lean(shifts.map((s) => s.dL), 3, 'light', 'dark', 'L*');
    const colorful = last.filter((h) => (h.ts || 0) > 0.12);
    if (colorful.length >= 4) {
      lean(colorful.map((h) => historyShift(h).dC), 4, 'oversat', 'undersat', 'chroma');
      const hueAbs = colorful.reduce((a, h) => a + Math.abs(h.dh), 0) / colorful.length;
      if (hueAbs > 12) out.push({ id: 'hue', ...HABITS.hue, strength: hueAbs / 12 * 0.8, detail: `about ${Math.round(hueAbs)}° off on average` });
    }
    return out.sort((a, b) => b.strength - a.strength);
  }

  function renderBreakdown() {
    const el = $('breakdown'), r = state.result, t = state.target;
    if (!r) {
      el.innerHTML = ['Hue', 'Saturation', 'Brightness', 'Temperature', Color.METRICS[settings.metric].name].map((k) =>
        `<div class="bd placeholder"><div class="k">${k}</div><div class="v">—</div><div class="d">after lock-in</div></div>`).join('');
      return;
    }
    const nearGray = t.hsv.s < 0.08 || t.hsv.v < 0.06;
    const errs = {
      h: nearGray ? 0 : (Math.abs(r.dh) / 180) * Math.min(t.hsv.s, 1) * 1.4,
      s: Math.abs(r.ds),
      v: Math.abs(r.dv) * 1.2,
    };
    const worst = Object.entries(errs).sort((a, b) => b[1] - a[1])[0][0];
    const pct = (x) => Math.round(Math.abs(x) * 100) + '%';
    const hueDesc = nearGray
      ? 'barely matters for near-grays'
      : Math.abs(r.dh) < 1.5 ? 'spot on'
      : state.mode === 'paint' ? `shift toward ${hueName(t.hsv.h)}`
      : state.picker === 'square' ? `move ${r.dh > 0 ? 'up' : 'down'} the hue strip`
      : `turn ${r.dh > 0 ? '↺ counter-clockwise' : '↻ clockwise'}`;
    const satDesc = Math.abs(r.ds) < 0.015 ? 'spot on' : r.ds > 0 ? 'too saturated' : 'too dull';
    const valDesc = Math.abs(r.dv) < 0.015 ? 'spot on' : r.dv > 0 ? 'too bright' : 'too dark';
    const sign = (x) => (x > 0 ? '+' : x < 0 ? '−' : '');
    el.innerHTML = `
      <div class="bd ${worst === 'h' ? 'worst' : ''}"><div class="k">Hue</div><div class="v">${Math.abs(r.dh).toFixed(Math.abs(r.dh) < 10 ? 1 : 0)}°</div><div class="d">${hueDesc}</div></div>
      <div class="bd ${worst === 's' ? 'worst' : ''}"><div class="k">Saturation</div><div class="v">${sign(Math.round(r.ds * 100))}${pct(r.ds)}</div><div class="d">${satDesc}</div></div>
      <div class="bd ${worst === 'v' ? 'worst' : ''}"><div class="k">Brightness</div><div class="v">${sign(Math.round(r.dv * 100))}${pct(r.dv)}</div><div class="d">${valDesc}</div></div>
      ${tempCard(t, r)}
      <div class="bd"><div class="k">${Color.METRICS[r.metric].name}</div><div class="v">${r.dE.toFixed(r.dE < 10 ? 2 : 1)}</div><div class="d">${Color.describeDeltaE(r.dE, r.metric)}</div></div>`;
  }

  function tempCard(t, r) {
    const sh = labShift(t.lab, Color.rgbToLab(...r.grgb));
    const w = sh.warm, mag = Math.abs(w), pos = clamp(50 + (w / 15) * 50, 2, 98);
    const v = mag < 1 ? 'neutral' : `${w > 0 ? '+' : '−'}${mag.toFixed(1)}`;
    let d = mag < 1 ? 'matches' : w > 0 ? 'too warm → bluer' : 'too cool → warmer';
    if (Math.abs(sh.tint) >= 2.5) d += sh.tint > 0 ? ', bit magenta' : ', bit green';
    return `<div class="bd temp" title="Shift along the orange–blue axis in CIE Lab (like white balance in a photo editor)">
      <div class="k">Temperature</div><div class="v">${v}</div>
      <div class="tbar"><span class="mid"></span><i style="left:${pos}%"></i></div>
      <div class="d">${d}</div></div>`;
  }

  function renderReadouts() { $('fmtBtn').textContent = Color.FORMAT_LABELS[state.format] + ' ⇄'; }
  $('fmtBtn').onclick = () => {
    state.format = FORMATS[(FORMATS.indexOf(state.format) + 1) % FORMATS.length];
    save(); renderReadouts(); renderMatch();
  };

  /** Rounds that count for stats and habits: this display only, or everything. */
  const scopedHistory = () => (settings.statsScope === 'all' ? state.history : state.history.filter((h) => h.disp === DISPLAY_ID));
  const displayName = () => settings.displayNames[DISPLAY_ID] || '';

  function renderHistory() {
    const H = scopedHistory(), N = 12, strip = $('historyStrip');
    $('historyTitle').textContent = settings.statsScope === 'all' ? 'History · all displays' : `History · ${displayName() || 'this display'}`;
    const recent = H.slice(-N).reverse(); // newest first
    let html = '';
    for (let i = 0; i < N; i++) {
      const h = recent[i];
      if (!h) { html += '<div class="hist empty"></div>'; continue; }
      const sp = h.space || 'srgb', mname = (Color.METRICS[h.metric] || Color.METRICS.de2000).name;
      html += `<div class="hist" title="Target ${Color.format(h.t, 'HEX', sp)} · Guess ${Color.format(h.g, 'HEX', sp)} · ${mname} ${h.dE}"
        style="background:linear-gradient(135deg, ${Color.css(h.t, sp)} 50%, ${Color.css(h.g, sp)} 50%)"><span>${Math.round(h.acc)}</span></div>`;
    }
    strip.innerHTML = html;

    $('statRounds').textContent = H.length;
    if (H.length) {
      const avg = H.reduce((a, h) => a + h.acc, 0) / H.length;
      $('statAvg').textContent = '%' + Math.round(avg);
      $('statBest').textContent = '%' + Math.round(Math.max(...H.map((h) => h.acc)));
    } else { $('statAvg').textContent = '–'; $('statBest').textContent = '–'; }

    const habits = findHabits(H);
    $('habits').innerHTML = habits.map((h) => `<span class="habit" title="${h.detail}">${h.icon} ${h.label}</span>`).join('');
    $('insight').textContent = habits.length ? `${habits[0].label}: ${habits[0].detail}. ${habits[0].tip}` : insight(H);
  }

  /** Look for consistent biases in the last guesses — the useful part for an artist. */
  function insight(H) {
    if (H.length < 4) return H.length ? `${4 - H.length} more round${H.length === 3 ? '' : 's'} and Huesight starts spotting your habits (warm or cool, light or dark…).` : '';
    const last = H.slice(-12);
    const mean = (arr) => arr.reduce((a, b) => a + b, 0) / (arr.length || 1);
    const dv = mean(last.map((h) => h.dv));
    const sat = last.filter((h) => h.ts > 0.12);
    const ds = mean(sat.map((h) => h.ds));
    const hueAbs = mean(sat.map((h) => Math.abs(h.dh)));
    const cands = [];
    if (Math.abs(dv) > 0.05) cands.push([Math.abs(dv) * 1.2, `You tend to guess ${dv > 0 ? 'brighter' : 'darker'} than the real color (by ${Math.round(Math.abs(dv) * 100)}% on average). ${dv > 0 ? 'Colors surrounded by dark areas look lighter than they are.' : 'Colors surrounded by light areas look darker than they are.'} Try the Isolate tool (X) to check.`]);
    if (sat.length >= 2 && Math.abs(ds) > 0.05) cands.push([Math.abs(ds), `You tend to guess ${ds > 0 ? 'more saturated' : 'duller'} than reality (by ${Math.round(Math.abs(ds) * 100)}% on average). ${ds > 0 ? 'Most colors in paintings are grayer than they feel.' : 'Try pushing saturation a little further than feels right.'}`]);
    if (sat.length >= 2 && hueAbs > 12) cands.push([hueAbs / 180, `Your hue is off by about ${Math.round(hueAbs)}° on average. Zoom the wheel in and use the spoke guides to place hue more precisely.`]);
    if (!cands.length) return `No strong bias across your last ${last.length} guesses. Average accuracy %${Math.round(mean(last.map((h) => h.acc)))}.`;
    return cands.sort((a, b) => b[0] - a[0])[0][1];
  }

  /* ================= toggles ================= */
  $('blindChip').onclick = toggleBlind;
  function toggleBlind() {
    state.blind = !state.blind; save();
    $('shadeChip').disabled = false;
    updateAll(); scheduleWheel(true);
  }
  $('shadeChip').onclick = () => {
    state.shade = !state.shade; save();
    if (state.shade && concealed()) setStatus('Shade wheel shows your brightness once you turn Blind off or lock in.', true);
    updateAll(); scheduleWheel(true);
  };
  $('lockBtn').onclick = () => (state.revealed ? next() : lockIn());
  $('resetStats').onclick = () => {
    if (!state.history.length) return;
    if (confirmReset()) { state.history = []; save(); renderHistory(); }
  };
  function confirmReset() {
    const b = $('resetStats');
    if (b.dataset.armed) { delete b.dataset.armed; b.textContent = 'Clear'; return true; }
    b.dataset.armed = '1'; b.textContent = 'Click again to clear';
    setTimeout(() => { delete b.dataset.armed; b.textContent = 'Clear'; }, 2500);
    return false;
  }

  // help
  const help = $('helpModal');
  $('helpBtn').onclick = () => (help.hidden = false);
  $('helpClose').onclick = () => (help.hidden = true);
  help.addEventListener('click', (e) => { if (e.target === help) help.hidden = true; });

  /* ================= Mix it (paint mode) ================= */
  const HUE_NAMES = ['red', 'orange', 'yellow', 'yellow-green', 'green', 'green', 'cyan', 'sky blue', 'blue', 'violet', 'magenta', 'pink'];
  const hueName = (h) => HUE_NAMES[Math.round((((h % 360) + 360) % 360) / 30) % 12];
  const palette = () => Paint.PALETTES.find((p) => p.id === state.paletteId) || Paint.PALETTES[0];
  function currentParts() {
    const pal = palette();
    if (!Array.isArray(state.parts[pal.id]) || state.parts[pal.id].length !== pal.paints.length) state.parts[pal.id] = pal.paints.map(() => 0);
    return state.parts[pal.id];
  }
  function resetParts() { state.parts[palette().id] = palette().paints.map(() => 0); state.mixRgb = null; state.hasGuess = false; renderPaint(); }

  /** Recompute the mix from the parts and make it the current guess. */
  function updateMix() {
    const parts = currentParts();
    const srgb = Paint.mix(palette(), parts);
    state.mixRgb = srgb ? Color.convert(srgb, 'srgb', SPACE).map((c) => clamp(c, 0, 1)) : null;
    const had = state.hasGuess;
    state.hasGuess = !!srgb;
    if (srgb) Object.assign(state.guess, Color.rgbToHsv(...state.mixRgb));
    renderPaint();
    renderMatch();
    if (had !== state.hasGuess) updateLockButton();
  }

  function setMode(mode, initial) {
    if (mode !== 'paint' && mode !== 'picker') return;
    const changed = mode !== state.mode;
    state.mode = mode; save();
    document.querySelectorAll('#modeSwitch button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    document.querySelector('.wheel-panel').classList.toggle('paint-mode', mode === 'paint');
    $('paintPanel').hidden = mode !== 'paint';
    $('wheelStage').hidden = mode === 'paint';
    $('wheelZoom').classList.toggle('off', mode === 'paint' || state.picker !== 'wheel');
    if (changed && !initial && state.target && !state.revealed) { // switching mid-round starts the guess over
      state.hasGuess = false; state.mixRgb = null;
      if (mode === 'paint') resetParts();
    }
    if (mode === 'paint') renderPaint(); else scheduleWheel(true);
    updateAll();
  }
  document.querySelectorAll('#modeSwitch button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));

  function renderPaint() {
    if (state.mode !== 'paint') return;
    const pal = palette(), parts = currentParts(), locked = state.revealed || !state.target;
    $('paintPalettes').innerHTML = Paint.PALETTES.map((p) => `<button class="chip ${p.id === pal.id ? 'active' : ''}" data-p="${p.id}">${p.name}</button>`).join('');
    $('paintPalettes').querySelectorAll('button').forEach((b) => (b.onclick = () => {
      if (state.revealed) return;
      state.paletteId = b.dataset.p; save(); updateMix();
    }));
    $('paintNote').textContent = pal.note;

    const total = parts.reduce((a, b) => a + b, 0);
    $('paintTubes').innerHTML = pal.paints.map((id, i) => {
      const P = Paint.PAINTS[id];
      return `<div class="tube ${parts[i] > 0 ? 'used' : ''}">
        <span class="tube-dot" style="background:${Color.css(Paint.srgbOf(id), 'srgb')}"></span>
        <span class="tube-name">${P.name}</span>
        <button class="icon-btn tube-btn" data-i="${i}" data-d="-0.5" ${locked || !parts[i] ? 'disabled' : ''} aria-label="Less ${P.name}">−</button>
        <span class="tube-parts">${parts[i] ? Paint.fmtParts(parts[i]) : '0'}</span>
        <button class="icon-btn tube-btn" data-i="${i}" data-d="0.5" ${locked ? 'disabled' : ''} aria-label="More ${P.name}">+</button>
      </div>`;
    }).join('');
    $('paintTubes').querySelectorAll('.tube-btn').forEach((b) => (b.onclick = () => {
      if (!state.target) { setStatus('Pick a color from the artwork first.', true); return; }
      if (state.revealed) return;
      const i = +b.dataset.i, p = currentParts();
      // whole parts by default; ½ parts when "½ steps" is on (or Shift is held)
      const step = state.halfSteps || window.event?.shiftKey ? 0.5 : 1;
      p[i] = clamp(Math.round((p[i] + Math.sign(+b.dataset.d) * step) * 2) / 2, 0, 20);
      updateMix();
    }));

    const blob = $('mixBlob');
    blob.style.background = state.mixRgb ? Color.css(state.mixRgb) : '';
    blob.classList.toggle('empty', !state.mixRgb);
    $('mixBlobLabel').textContent = state.mixRgb ? '' : (state.target ? 'Add paint' : 'Pick a target first');
    $('mixRatio').innerHTML = total ? pal.paints.map((id, i) => (parts[i] ? `<span style="flex:${parts[i]};background:${Color.css(Paint.srgbOf(id), 'srgb')}" title="${Paint.fmtParts(parts[i])} ${Paint.PAINTS[id].name}"></span>` : '')).join('') : '';
    $('paintClear').disabled = locked || !total;
    $('halfSteps').classList.toggle('on', !!state.halfSteps);
    renderRecipe();
  }
  $('halfSteps').onclick = () => { state.halfSteps = !state.halfSteps; renderPaint(); };
  $('paintClear').onclick = () => { if (!state.revealed && state.target) { resetParts(); updateMix(); } };

  /** After lock-in: the best recipe this palette can make (computed off the main thread's critical path). */
  function computeRecipe() {
    const t = state.target, pal = palette();
    state.recipe = { pending: true };
    renderRecipe();
    setTimeout(() => {
      if (state.target !== t || !state.revealed) return;
      const tgtSrgb = Color.convert(t.rgb, SPACE, 'srgb').map((c) => clamp(c, 0, 1));
      state.recipe = { ...Paint.bestRecipe(pal, tgtSrgb, state.result.metric), palette: pal.id };
      renderRecipe();
    }, 40);
  }
  function renderRecipe() {
    const el = $('paintReveal'), r = state.recipe;
    if (state.mode !== 'paint' || !state.revealed || !r) { el.hidden = true; return; }
    el.hidden = false;
    if (r.pending) { el.innerHTML = '<div class="recipe-wait">Finding the best recipe this palette can make…</div>'; return; }
    const pal = Paint.PALETTES.find((p) => p.id === r.palette), m = state.result.metric, jnd = Color.METRICS[m].jnd;
    const mine = state.result.dE, best = r.dE, name = Color.METRICS[m].name;
    const recipeRgb = Color.convert(r.rgb, 'srgb', SPACE).map((c) => clamp(c, 0, 1));
    let verdict;
    if (r.reach > 5 * jnd) verdict = `<b>${pal.name} can't reach this color</b>: the closest it gets is ${name} ${r.reach.toFixed(1)}. That's a palette limit, not your eye. Real painters would switch paints or shift the whole painting's key.`;
    else if (mine <= best + jnd) verdict = `<b>As good as this palette gets.</b> Your mix is within one just-noticeable difference of the best recipe.`;
    else verdict = `The palette can get to ${name} ${best.toFixed(1)}; your mix is ${mine.toFixed(1)}. Compare the recipe with yours below.`;
    el.innerHTML = `
      <div class="recipe-row">
        <div class="recipe-sw" style="background:${Color.css(recipeRgb)}" title="Best recipe"></div>
        <div class="recipe-text">
          <div class="recipe-k">Best ${pal.name} recipe · ${name} ${best.toFixed(1)}</div>
          <div class="recipe-v">${Paint.describeParts(pal, r.parts)}</div>
          <div class="recipe-yours">Yours: ${Paint.describeParts(pal, currentParts()) || '—'}</div>
        </div>
      </div>
      <p class="recipe-verdict">${verdict}</p>
      <p class="recipe-fine">Simulated with Kubelka–Munk mixing (spectral.js); real paints vary by brand.</p>`;
  }

  /* ================= settings ================= */
  const F16_OK = CAPS.f16Canvas && CAPS.f16ImageData;
  const SETTINGS_UI = {
    color: [
      { key: 'space', reload: true, label: 'Working color space',
        help: 'The gamut colors are picked, shown and scored in.',
        options: [['auto', 'Auto'], ['srgb', 'sRGB'], ['display-p3', 'Display P3']],
        disabled: { 'display-p3': !P3_OK },
        note: () => (P3_OK
          ? `Auto picks <b>Display P3</b> on wide-gamut screens (iPad, iPhone, Macs, many newer laptops and monitors). P3 holds about a third more colors than sRGB, so saturated colors in P3 images aren't clipped. Your screen reports: <b>${CAPS.gamut === 'srgb' ? 'sRGB' : CAPS.gamut === 'p3' ? 'Display P3' : 'Rec. 2020'}</b>.`
          : 'This browser cannot draw Display P3 on a canvas (Firefox, for example), so Huesight uses sRGB here. Chrome, Edge and Safari support P3.') },
      { key: 'highBit', reload: true, label: 'Internal bit depth',
        help: 'Precision of the canvases the artwork and pickers live in.',
        options: [[true, '16-bit float'], [false, '8-bit']],
        disabled: { true: !F16_OK },
        note: () => (F16_OK
          ? '16-bit float keeps the full precision of 16-bit PNGs and lets gradients go past 8 bits on 10-bit screens.'
          : 'This browser does not support 16-bit float canvases yet, so Huesight uses 8-bit canvases with dithering. All color math is still done in full floating point.') },
      { key: 'precision', label: 'Answer precision',
        help: 'How finely your guess is resolved before scoring.',
        options: [[8, '8-bit'], [10, '10-bit'], [16, '16-bit'], [0, 'Continuous']],
        note: () => '8-bit matches what you can enter in most paint apps (256 levels per channel). One 8-bit step is about ΔE00 0.24 on average, a quarter of a just-noticeable difference, so higher settings matter mainly for wide-gamut and 16-bit work. Number fields show decimals above 8-bit, and <b>Alt + arrows</b> nudge by 0.1.' },
      { key: 'sampleMode', label: 'Eyedropper averaging',
        help: 'How a 3×3 (or larger) sample is averaged.',
        options: [['gamma', 'Gamma (like Photoshop)'], ['linear', 'Linear light']],
        note: () => 'Linear light averages the actual light, like mixing paint by optical blending. Gamma averages the stored values, which is what Photoshop, Procreate and Krita do. The difference shows on high-contrast edges.' },
      { key: 'dither', label: 'Dither 8-bit gradients',
        help: 'Hides banding in the pickers on 8-bit output.',
        options: [[true, 'On'], [false, 'Off']],
        note: () => (F16 ? 'Not needed right now: the pickers are drawn at 16-bit float.' : 'Adds ±1 step of invisible noise so smooth gradients don\'t show stair-steps.') },
    ],
    scoring: [
      { key: 'metric', label: 'Color difference formula',
        help: 'How the gap between your guess and the target is measured.',
        options: [['de2000', 'ΔE 2000'], ['de94', 'ΔE 94'], ['de76', 'ΔE 76'], ['ok', 'OKLab']],
        note: () => '<b>ΔE 2000</b> (CIEDE2000) is the industry standard and matches human perception best. <b>ΔE 94</b> is its predecessor, used in print. <b>ΔE 76</b> is plain distance in Lab and over-weights saturated colors. <b>OKLab</b> is a modern perceptual space used by CSS and design tools. Applies from your next round.' },
      { key: 'strictness', label: 'Strictness',
        help: 'How quickly the score drops as the difference grows.',
        options: [['relaxed', 'Relaxed'], ['standard', 'Standard'], ['strict', 'Strict'], ['expert', 'Expert']],
        note: () => {
          const m = settings.metric, at = (dE) => Math.round(Color.accuracy(dE, m, settings.strictness));
          const j = Color.METRICS[m].jnd;
          return `With the current formula: 1 just-noticeable difference scores <b>%${at(j)}</b>, 5 score <b>%${at(5 * j)}</b>, 10 score <b>%${at(10 * j)}</b>. Expert is for people who calibrate their screens. Applies from your next round.`;
        } },
      { key: 'habitHints', label: 'Habit reminders',
        help: 'A short note under the main button while you guess.',
        options: [[true, 'On'], [false, 'Off']],
        note: () => 'Once a habit shows up consistently (for example, running warm in 7 of your last 10 rounds), Huesight reminds you of it before you lock in, so you can correct for it.' },
    ],
    display: [
      { key: 'statsScope', label: 'Stats and habits',
        help: 'Which rounds your averages, history and habits are based on.',
        options: [['display', 'This display'], ['all', 'All displays']],
        note: () => {
          const here = state.history.filter((h) => h.disp === DISPLAY_ID).length;
          return `Every screen shows color a little differently, so Huesight keeps track of which display each round was played on. <b>${here}</b> of your ${state.history.length} rounds were on this one. Name it below in "Your setup" (for example "Studio monitor" or "iPad").`;
        } },
      { key: 'surround', label: 'Artwork background',
        help: 'What surrounds the artwork. Colors look different depending on what is around them.',
        options: [['checker', 'Checker'], ['dark', 'Dark'], ['gray', 'Neutral gray'], ['white', 'White']],
        note: () => 'Neutral gray is the standard viewing surround for judging color, as used in print viewing booths.' },
    ],
  };

  function renderSettings() {
    const make = (list, host) => {
      host.innerHTML = '';
      for (const item of list) {
        const row = document.createElement('div');
        row.className = 'set-row';
        const cur = String(settings[item.key]);
        row.innerHTML = `<div class="set-label">${item.label}<small>${item.help}</small></div>
          <div class="seg" role="radiogroup" aria-label="${item.label}">${item.options.map(([v, l]) =>
            `<button data-v="${v}" class="${String(v) === cur ? 'on' : ''}" ${item.disabled && item.disabled[String(v)] ? 'disabled title="Not supported on this device or browser"' : ''}>${l}</button>`).join('')}</div>
          <div class="set-note">${item.note ? item.note() : ''}</div>`;
        row.querySelectorAll('.seg button').forEach((b) => (b.onclick = () => {
          const opt = item.options.find(([v]) => String(v) === b.dataset.v)[0];
          settings[item.key] = opt; saveSettings();
          applySetting(item.key, item.reload);
          renderSettings();
        }));
        host.appendChild(row);
      }
    };
    make(SETTINGS_UI.color, document.querySelector('[data-panel="color"]'));
    make(SETTINGS_UI.scoring, document.querySelector('[data-panel="scoring"]'));
    make(SETTINGS_UI.display, $('displayOptions'));
    renderPipelineSummary();
    renderCaps();
  }

  function pipelineLabel() { return `${SPACE === 'display-p3' ? 'Display P3' : 'sRGB'} · ${F16 ? '16-bit float' : '8-bit'}`; }
  function renderPipelineSummary() {
    const pills = [
      [`Working space: ${SPACE === 'display-p3' ? 'Display P3' : 'sRGB'}`, SPACE === 'display-p3' ? 'good' : ''],
      [`Canvas: ${F16 ? '16-bit float' : '8-bit' + (settings.dither ? ' + dither' : '')}`, F16 ? 'good' : ''],
      [`Answer: ${+settings.precision ? settings.precision + '-bit' : 'continuous'}`, ''],
      [`Score: ${Color.METRICS[settings.metric].label}, ${settings.strictness}`, ''],
    ];
    if (CAPS.gamut !== 'srgb' && SPACE === 'srgb') pills.push(['Your screen can show more colors: switch to Display P3', 'warn']);
    $('pipelineSummary').innerHTML = pills.map(([t, c]) => `<span class="pill ${c}">${t}</span>`).join('');
  }

  function renderCaps() {
    const yn = (b, y = 'Yes', n = 'No') => `<span class="${b ? 'yes' : 'no'}">${b ? y : n}</span>`;
    const i = art.info;
    const rows = [
      ['Screen gamut', CAPS.gamut === 'rec2020' ? 'Rec. 2020 (wider than P3)' : CAPS.gamut === 'p3' ? 'Display P3 (wide gamut)' : 'sRGB'],
      ['HDR screen', CAPS.hdr ? 'Yes' : 'No (not needed for color training)'],
      ['Wide-gamut canvas', yn(P3_OK, 'Supported', 'Not supported')],
      ['16-bit float canvas', yn(F16_OK, 'Supported', 'Not supported')],
      ['Pixel density', `${(window.devicePixelRatio || 1).toFixed(2)}×`],
      ['Huesight is using', `<b>${pipelineLabel()}</b>`],
      ['This display', `<input class="disp-name" id="dispName" maxlength="40" placeholder="Name this display, e.g. Studio monitor" value="${(displayName() || '').replace(/"/g, '&quot;')}">`],
    ];
    if (i) {
      const src = [i.name, i.format, i.bits ? `${i.bits}-bit` : '', i.layout].filter(Boolean).join(' · ') || Artworks.list.find((a) => a.id === state.artId)?.name || 'Built-in artwork';
      rows.push(['Current artwork', `${src} · ${i.w}×${i.h}${i.scaled ? ' (scaled down)' : ''}`]);
      rows.push(['Precision in use', i.float ? (i.deep ? '<span class="yes">More than 8 bits per channel detected</span>' : '8 bits per channel (the image itself is 8-bit)') : '8 bits per channel']);
      if (SPACE === 'display-p3') rows.push(['Colors beyond sRGB', i.wideShare > 0.001 ? `<span class="yes">${(i.wideShare * 100).toFixed(1)}% of pixels</span>` : 'None (this artwork fits in sRGB)']);
    }
    $('capsList').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
    const dn = $('dispName');
    if (dn) {
      dn.onchange = () => { settings.displayNames = { ...settings.displayNames, [DISPLAY_ID]: dn.value.trim() }; saveSettings(); renderHistory(); };
      dn.onkeydown = (e) => e.stopPropagation();
    }
  }

  /** Draw the screen-check visuals (only when the Display tab is open). */
  function renderChecks() {
    const host = $('ramps');
    host.innerHTML = '';
    const rows = [];
    if (F16) rows.push(['16-bit float', 'f16']);
    rows.push(['8-bit', 'u8'], ['8-bit + dither', 'u8d']);
    for (const [label, mode] of rows) {
      const row = document.createElement('div'); row.className = 'ramp-row';
      const cv = document.createElement('canvas');
      row.innerHTML = `<span>${label}</span>`; row.appendChild(cv); host.appendChild(row);
      const w = Math.max(200, Math.round(host.clientWidth - 120) || 500), h = 34;
      cv.width = w; cv.height = h;
      const ctx = mode === 'f16' ? getCtx(cv) : cv.getContext('2d', { colorSpace: SPACE });
      let img, p, S = 255;
      if (mode === 'f16') { ({ img, p, S } = pixelBuffer(ctx, w, h)); } else { img = ctx.createImageData(w, h); p = img.data; }
      let seed = 12345;
      const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = (x / (w - 1)) * 0.22, i = (y * w + x) * 4;      // 0 → 22% gray, where banding is worst
        const dz = mode === 'u8d' ? rnd() - rnd() : 0;
        p[i] = p[i + 1] = p[i + 2] = mode === 'u8d' ? v * 255 + dz : v * S; p[i + 3] = S;
        if (mode === 'u8') p[i] = p[i + 1] = p[i + 2] = Math.round(v * 255);
      }
      ctx.putImageData(img, 0, 0);
    }
    const lv = (host, from, dir) => {
      host.innerHTML = Array.from({ length: 16 }, (_, k) => {
        const v = from + dir * k;
        return `<div style="background:rgb(${v},${v},${v})"><span>${v}</span></div>`;
      }).join('');
    };
    lv($('levelsBlack'), 0, 1); lv($('levelsWhite'), 255, -1);
    $('p3Bars').innerHTML = [['1 0 0', '255 0 0'], ['0 1 0', '0 255 0'], ['0 0.6 1', '0 153 255']]
      .map(([p3, s]) => `<div><span style="background:rgb(${s})"></span><span style="background:color(display-p3 ${p3})"></span></div>`).join('');
  }

  function applySetting(key, reload) {
    if (reload) { $('reloadBar').hidden = false; return; }
    if (key === 'precision') {
      ['hInput', 'sInput', 'vInput'].forEach((id) => ($(id).step = +settings.precision === 8 ? 1 : 0.1));
      syncGuessUI(); scheduleWheel(false);
    }
    if (key === 'dither') scheduleWheel(true);
    if (key === 'surround') applySurround();
    if (key === 'statsScope') { renderHistory(); updateLockButton(); }
    if (key === 'sampleMode' && art.mouse) drawLoupe(...art.mouse);
  }
  function applySurround() {
    panel.classList.remove('surround-dark', 'surround-gray', 'surround-white');
    if (settings.surround !== 'checker') panel.classList.add('surround-' + settings.surround);
  }

  const settingsModal = $('settingsModal');
  function openSettings(tab) {
    settingsModal.hidden = false;
    renderSettings();
    if (tab) selectTab(tab);
    if (!document.querySelector('[data-panel="display"]').hidden) renderChecks();
  }
  function selectTab(tab) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    document.querySelectorAll('.tab-panel').forEach((pn) => (pn.hidden = pn.dataset.panel !== tab));
    if (tab === 'display') { renderCaps(); requestAnimationFrame(renderChecks); }
  }
  document.querySelectorAll('.tab').forEach((t) => (t.onclick = () => selectTab(t.dataset.tab)));
  $('settingsBtn').onclick = () => openSettings();
  $('settingsClose').onclick = () => (settingsModal.hidden = true);
  settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) settingsModal.hidden = true; });
  $('reloadBtn').onclick = () => location.reload();

  /* ================= keyboard ================= */
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (!help.hidden) { if (e.key === 'Escape' || e.key === 'Enter') help.hidden = true; return; }
    if (!settingsModal.hidden) { if (e.key === 'Escape') settingsModal.hidden = true; return; }
    if (e.key === ',') { openSettings(); return; }
    if (e.ctrlKey || e.metaKey) return;
    const big = e.shiftKey ? 5 : e.altKey ? 0.1 : 1;
    if (e.altKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
      e.preventDefault(); setGuess({ v: clamp(state.guess.v + (e.code === 'BracketRight' ? 1 : -1) * big / 100, 0, 1) }); return;
    }
    if (e.altKey && !e.key.startsWith('Arrow')) return;
    switch (e.key) {
      case ' ': if (!state.space) { state.space = true; panel.classList.add('hand'); loupe.hidden = true; } e.preventDefault(); break;
      case 'Enter': e.preventDefault(); state.revealed ? next() : lockIn(); break;
      case 'i': case 'I': setTool('pick'); break;
      case 'h': case 'H': setTool('hand'); break;
      case '+': case '=': zoomArtAt(art.w / 2, art.h / 2, 1.5); break;
      case '-': case '_': zoomArtAt(art.w / 2, art.h / 2, 1 / 1.5); break;
      case '0': fitArt(); break;
      case 's': case 'S': cycleSample(); break;
      case 'g': case 'G': toggleGray(); break;
      case 'x': case 'X': toggleIsolate(); break;
      case 'r': case 'R': randomTarget(); break;
      case 'u': case 'U': $('fileInput').click(); break;
      case 'b': case 'B': toggleBlind(); break;
      case '?': help.hidden = false; break;
      case '1': case '2': case '3': case '4': if (state.mode === 'picker') setPicker(PICKERS[+e.key - 1]); break;
      case 'm': case 'M': setMode(state.mode === 'paint' ? 'picker' : 'paint'); break;
      case 'Escape': if (state.isolate) toggleIsolate(); break;
      case 'ArrowLeft': e.preventDefault(); setGuess({ h: state.guess.h - big }); break;
      case 'ArrowRight': e.preventDefault(); setGuess({ h: state.guess.h + big }); break;
      case 'ArrowUp': e.preventDefault(); setGuess({ s: clamp(state.guess.s + big / 100, 0, 1) }); break;
      case 'ArrowDown': e.preventDefault(); setGuess({ s: clamp(state.guess.s - big / 100, 0, 1) }); break;
      case ']': case '}': setGuess({ v: clamp(state.guess.v + big / 100, 0, 1) }); break;
      case '[': case '{': setGuess({ v: clamp(state.guess.v - big / 100, 0, 1) }); break;
      default: return;
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') { state.space = false; panel.classList.toggle('hand', state.tool === 'hand'); }
  });

  /* ================= download / install ================= */
  // Set this once to your GitHub repo; the .zip and GitHub links are built from it.
  const REPO = 'akaanoner/HueSight';
  const BRANCH = 'main';
  const dl = { menu: $('dlMenu'), btn: $('dlBtn'), prompt: null };
  const repoKnown = !REPO.includes('OWNER');
  $('dlZip').href = repoKnown ? `https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip` : '#';
  $('dlGithub').href = repoKnown ? `https://github.com/${REPO}` : '#';
  if (!repoKnown) { $('dlZip').setAttribute('aria-disabled', 'true'); $('dlGithub').setAttribute('aria-disabled', 'true'); }

  const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); dl.prompt = e; });
  window.addEventListener('appinstalled', () => { dl.prompt = null; showDlNote('Installed. You can open Huesight from your apps like any other program.'); });

  function showDlNote(msg) { const n = $('dlNote'); n.textContent = msg; n.hidden = !msg; }
  function toggleDlMenu(open) {
    dl.menu.hidden = !open; dl.btn.setAttribute('aria-expanded', open);
    if (open) {
      showDlNote('');
      $('dlInstallSub').textContent = isStandalone() ? 'You are already using the installed app.' : 'Its own window, works offline. Desktop, tablet or phone.';
    }
  }
  dl.btn.onclick = (e) => { e.stopPropagation(); toggleDlMenu(dl.menu.hidden); };
  document.addEventListener('click', (e) => { if (!dl.menu.hidden && !e.target.closest('.dl-wrap')) toggleDlMenu(false); });
  $('dlInstall').onclick = async () => {
    if (isStandalone()) return showDlNote('Huesight is already installed and running as an app.');
    if (dl.prompt) {
      dl.prompt.prompt();
      const { outcome } = await dl.prompt.userChoice;
      dl.prompt = null;
      if (outcome === 'accepted') toggleDlMenu(false);
      return;
    }
    const ua = navigator.userAgent;
    if (!location.protocol.startsWith('http')) return showDlNote('Installing needs the online version of Huesight. You opened a local copy. Use "Download .zip" to keep a local copy instead.');
    if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return showDlNote('On iPhone or iPad: tap the Share button in Safari, then "Add to Home Screen".');
    if (/Firefox/.test(ua)) return showDlNote('Firefox can\'t install web apps. Open this page in Chrome or Edge, or use "Download .zip".');
    if (/Safari/.test(ua) && !/Chrome/.test(ua)) return showDlNote('In Safari on Mac: File menu, then "Add to Dock".');
    showDlNote('Use the install icon at the right end of the address bar, or the browser menu, then "Install Huesight".');
  };

  /* ================= boot ================= */
  load();
  $('sampleBtn').textContent = state.sample === 1 ? '1px' : `${state.sample}×${state.sample}`;
  setTool('pick');
  setPicker(state.picker);
  setMode(state.mode, true);
  applySurround();
  ['hInput', 'sInput', 'vInput'].forEach((id) => ($(id).step = +settings.precision === 8 ? 1 : 0.1));
  new ResizeObserver(resizeArt).observe(panel);
  new ResizeObserver(resizeWheel).observe(wrap);
  resizeArt(); resizeWheel();
  renderArtPicker();
  updateAll();
  loadBuiltIn('dusk');
  if (!state.history.length) setTimeout(() => (help.hidden = false), 400);
})();

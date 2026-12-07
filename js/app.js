/* Huesight — main app
 * Flow: pick a target color from the artwork → place a guess on the wheel (+ brightness) → lock in → score.
 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
  const SAMPLE_SIZES = [1, 3, 5, 9, 15];
  const FORMATS = ['HEX', 'RGB', 'HSB', 'CMYK'];
  const STORE = 'huesight.v1';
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
      state.history = Array.isArray(s.history) ? s.history : [];
      if (s.v === 2 && typeof s.blind === 'boolean') state.blind = s.blind; // Blind is off by default from v2
      if (typeof s.shade === 'boolean') state.shade = s.shade;
      if (FORMATS.includes(s.format)) state.format = s.format;
      if (SAMPLE_SIZES.includes(s.sample)) state.sample = s.sample;
      if (PICKERS.includes(s.picker)) state.picker = s.picker;
    } catch (e) { /* storage unavailable */ }
  }
  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        v: 2, history: state.history.slice(-300), blind: state.blind, shade: state.shade, format: state.format, sample: state.sample, picker: state.picker,
      }));
    } catch (e) { /* ignore */ }
  }

  /* ================= artwork panel ================= */
  const panel = $('artPanel');
  const art = {
    canvas: $('artCanvas'), ctx: $('artCanvas').getContext('2d'),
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
    let r = 0, g = 0, b = 0, k = 0;
    for (let y = iy - half; y <= iy + half; y++) {
      if (y < 0 || y >= art.ih) continue;
      for (let x = ix - half; x <= ix + half; x++) {
        if (x < 0 || x >= art.iw) continue;
        const i = (y * art.iw + x) * 4;
        r += art.data[i]; g += art.data[i + 1]; b += art.data[i + 2]; k++;
      }
    }
    return [Math.round(r / k), Math.round(g / k), Math.round(b / k)];
  }

  /* ----- loupe ----- */
  const loupe = $('loupe'), loupeCanvas = $('loupeCanvas'), loupeCtx = loupeCanvas.getContext('2d');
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
          let rgb = [art.data[k], art.data[k + 1], art.data[k + 2]];
          if (state.gray) { const g = Color.gray(rgb); rgb = [g, g, g]; }
          c.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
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
    if (state.gray) { const g = Color.gray(avg); avg = [g, g, g]; }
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
    const hsv = Color.rgbToHsv(...rgb);
    state.target = { rgb, hsv, lab: Color.rgbToLab(...rgb), px, py, n: state.sample, random };
    state.revealed = false; state.result = null; state.hasGuess = false;
    $('status').hidden = true;
    drawArt();
    updateAll();
    scheduleWheel(true);
  }

  function clearTarget() {
    state.target = null; state.revealed = false; state.result = null; state.hasGuess = false;
    drawArt(); updateAll(); scheduleWheel(true);
  }

  /* ----- loading artwork ----- */
  function setArtwork(srcCanvas, id) {
    art.src = srcCanvas; art.iw = srcCanvas.width; art.ih = srcCanvas.height;
    art.data = srcCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, art.iw, art.ih).data;
    state.artId = id;
    $('emptyHint').hidden = true;
    renderArtPicker();
    clearTarget();
    fitArt();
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
    img.onload = () => {
      const MAX = 4096, k = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      userArt = { canvas: c, name: file.name || 'Pasted image' };
      setArtwork(c, 'user');
    };
    img.onerror = () => { URL.revokeObjectURL(url); setStatus('Could not read that image.', true); };
    img.src = url;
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
      b.onclick = () => setArtwork(userArt.canvas, 'user');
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
    canvas: $('wheelCanvas'), ctx: $('wheelCanvas').getContext('2d'),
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
  const concealed = () => state.blind && !state.revealed;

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
    const bctx = wheel.buf.getContext('2d');
    const img = bctx.createImageData(N, N), p = img.data;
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
        p[i] = (rr + m) * 255; p[i + 1] = (gg + m) * 255; p[i + 2] = (bb + m) * 255; p[i + 3] = a * 255;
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
    const bctx = wheel.buf.getContext('2d'), img = bctx.createImageData(N, N), p = img.data;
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
      p[i] = (r + m) * 255; p[i + 1] = (g + m) * 255; p[i + 2] = (b + m) * 255; p[i + 3] = a * 255;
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
    return {
      set(v) { value = v; thumb.style.left = v * 100 + '%'; el.setAttribute('aria-valuenow', Math.round(v * 100)); },
      track, thumb,
      tick(v) { tick.hidden = v == null; if (v != null) tick.style.left = v * 100 + '%'; },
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
    $('hInput').value = Math.round(g.h); $('sInput').value = Math.round(g.s * 100); $('vInput').value = Math.round(g.v * 100);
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

  /** The big Target | Your color comparison panel under the wheel. */
  function renderMatch() {
    const t = state.target, g = state.guess, hide = concealed();
    const mt = $('matchTarget'), mg = $('matchGuess');
    const grgb = Color.hsvToRgb(g.h, g.s, g.v);
    mt.classList.toggle('empty', !t);
    mt.style.background = t ? Color.css(t.rgb) : '';
    setInk(mt, t && t.rgb);
    $('matchTargetVal').textContent = !t ? 'Pick a color from the artwork' : state.revealed ? Color.format(t.rgb, state.format) : '';
    const showGuess = !!t && state.hasGuess && !hide;
    mg.classList.toggle('empty', !t || (!state.hasGuess && !hide));
    mg.classList.toggle('hidden-guess', !!t && hide);
    mg.style.background = showGuess ? Color.css(grgb) : '';
    setInk(mg, showGuess && grgb);
    $('matchGuessVal').textContent = !t ? '' : hide ? 'Hidden (Blind mode)' : !state.hasGuess ? 'Click the wheel' : Color.format(grgb, state.format);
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
    const grgb = Color.hsvToRgb(g.h, g.s, g.v);
    const dE = Color.deltaE2000(t.lab, Color.rgbToLab(...grgb));
    const acc = Color.accuracy(dE);
    let dh = g.h - t.hsv.h; if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
    state.result = { dE, acc, dh, ds: g.s - t.hsv.s, dv: g.v - t.hsv.v, grgb };
    state.revealed = true;
    state.history.push({
      t: t.rgb, g: grgb, acc: +acc.toFixed(1), dE: +dE.toFixed(2),
      dh: +state.result.dh.toFixed(1), ds: +state.result.ds.toFixed(3), dv: +state.result.dv.toFixed(3),
      ts: t.hsv.s, art: state.artId, at: Date.now(),
    });
    save();
    updateAll();
    scheduleWheel(true);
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
    } else if (!state.hasGuess) {
      icon = ICONS.aim; label = `Step 2 · Find it on the ${where}`; cls = 'waiting'; enabled = false;
      hint = state.picker === 'wheel' ? (isTouch() ? 'Tap the wheel, then set brightness with B · pinch to zoom' : 'Click the wheel, then set brightness with B') : 'Pick the hue, then the shade inside';
    } else {
      icon = ICONS.lock; label = 'Step 3 · Lock in guess'; cls = 'ready'; enabled = true;
      hint = 'Reveals the real color and your accuracy';
    }
    btn.className = 'lock-btn ' + cls;
    btn.disabled = !enabled;
    btn.innerHTML = `${icon}<span>${label}</span>${enabled ? '<kbd>Enter</kbd>' : ''}`;
    $('lockHint').textContent = hint;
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
    if (state.revealed) { sl.h.tick(t.hsv.h / 360); sl.s.tick(t.hsv.s); sl.v.tick(t.hsv.v); }
    else { sl.h.tick(null); sl.s.tick(null); sl.v.tick(null); }

    renderBreakdown();
    renderReadouts();
    renderHistory();
    updateStatus();
    $('blindChip').classList.toggle('on', state.blind);
    $('shadeChip').classList.toggle('on', state.shade);
  }

  function renderBreakdown() {
    const el = $('breakdown'), r = state.result, t = state.target;
    if (!r) {
      el.innerHTML = ['Hue', 'Saturation', 'Brightness', 'ΔE 2000'].map((k) =>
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
      : state.picker === 'square' ? `move ${r.dh > 0 ? 'up' : 'down'} the hue strip`
      : `turn ${r.dh > 0 ? '↺ counter-clockwise' : '↻ clockwise'}`;
    const satDesc = Math.abs(r.ds) < 0.015 ? 'spot on' : r.ds > 0 ? 'too saturated' : 'too dull';
    const valDesc = Math.abs(r.dv) < 0.015 ? 'spot on' : r.dv > 0 ? 'too bright' : 'too dark';
    const sign = (x) => (x > 0 ? '+' : x < 0 ? '−' : '');
    el.innerHTML = `
      <div class="bd ${worst === 'h' ? 'worst' : ''}"><div class="k">Hue</div><div class="v">${Math.abs(r.dh).toFixed(Math.abs(r.dh) < 10 ? 1 : 0)}°</div><div class="d">${hueDesc}</div></div>
      <div class="bd ${worst === 's' ? 'worst' : ''}"><div class="k">Saturation</div><div class="v">${sign(Math.round(r.ds * 100))}${pct(r.ds)}</div><div class="d">${satDesc}</div></div>
      <div class="bd ${worst === 'v' ? 'worst' : ''}"><div class="k">Brightness</div><div class="v">${sign(Math.round(r.dv * 100))}${pct(r.dv)}</div><div class="d">${valDesc}</div></div>
      <div class="bd"><div class="k">ΔE 2000</div><div class="v">${r.dE.toFixed(1)}</div><div class="d">${Color.describeDeltaE(r.dE)}</div></div>`;
  }

  function renderReadouts() { $('fmtBtn').textContent = state.format + ' ⇄'; }
  $('fmtBtn').onclick = () => {
    state.format = FORMATS[(FORMATS.indexOf(state.format) + 1) % FORMATS.length];
    save(); renderReadouts(); renderMatch();
  };

  function renderHistory() {
    const H = state.history, N = 12, strip = $('historyStrip');
    const recent = H.slice(-N).reverse(); // newest first
    let html = '';
    for (let i = 0; i < N; i++) {
      const h = recent[i];
      if (!h) { html += '<div class="hist empty"></div>'; continue; }
      html += `<div class="hist" title="Target ${Color.toHex(h.t)} · Guess ${Color.toHex(h.g)} · ΔE ${h.dE}"
        style="background:linear-gradient(135deg, ${Color.css(h.t)} 50%, ${Color.css(h.g)} 50%)"><span>${Math.round(h.acc)}</span></div>`;
    }
    strip.innerHTML = html;

    $('statRounds').textContent = H.length;
    if (H.length) {
      const avg = H.reduce((a, h) => a + h.acc, 0) / H.length;
      $('statAvg').textContent = '%' + Math.round(avg);
      $('statBest').textContent = '%' + Math.round(Math.max(...H.map((h) => h.acc)));
    } else { $('statAvg').textContent = '–'; $('statBest').textContent = '–'; }

    $('insight').textContent = insight(H);
  }

  /** Look for consistent biases in the last guesses — the useful part for an artist. */
  function insight(H) {
    if (H.length < 3) return H.length ? `${3 - H.length} more round${H.length === 2 ? '' : 's'} and I'll look for patterns in your guesses.` : '';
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

  /* ================= keyboard ================= */
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (!help.hidden) { if (e.key === 'Escape' || e.key === 'Enter') help.hidden = true; return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const big = e.shiftKey ? 5 : 1;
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
      case '1': case '2': case '3': case '4': setPicker(PICKERS[+e.key - 1]); break;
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
  new ResizeObserver(resizeArt).observe(panel);
  new ResizeObserver(resizeWheel).observe(wrap);
  resizeArt(); resizeWheel();
  renderArtPicker();
  updateAll();
  loadBuiltIn('dusk');
  if (!state.history.length) setTimeout(() => (help.hidden = false), 400);
})();

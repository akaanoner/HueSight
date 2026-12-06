/* Huesight — built-in practice artworks.
 * All painted procedurally on canvas, so there are no image files or licensing issues.
 * Each generator returns a <canvas>.
 */
const Artworks = (() => {
  'use strict';

  function mulberry32(seed) {
    return () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function noise1D(rand) {
    const pts = Array.from({ length: 512 }, rand);
    return (x) => {
      const i = Math.floor(x), f = x - i;
      const a = pts[i & 511], b = pts[(i + 1) & 511];
      const u = f * f * (3 - 2 * f);
      return a + (b - a) * u;
    };
  }

  function fbm(n, x, oct = 5) {
    let v = 0, a = 0.5, f = 1, norm = 0;
    for (let o = 0; o < oct; o++) { v += a * n(x * f); norm += a; f *= 2.03; a *= 0.5; }
    return v / norm;
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return [c, c.getContext('2d', { willReadFrequently: true })];
  }

  function grain(g, w, h, amount, rand) {
    const img = g.getImageData(0, 0, w, h), p = img.data;
    for (let i = 0; i < p.length; i += 4) {
      const n = (rand() - 0.5) * amount;
      p[i] += n; p[i + 1] += n * 0.9; p[i + 2] += n * 1.1;
    }
    g.putImageData(img, 0, 0);
  }

  function ridgePath(g, w, h, n, base, amp, freq, offset) {
    const pts = [];
    for (let x = -8; x <= w + 8; x += 4) pts.push([x, h * base - h * amp * fbm(n, x * freq + offset)]);
    return pts;
  }

  function fillRidge(g, pts, w, h, style) {
    g.beginPath();
    g.moveTo(-10, h + 10);
    for (const [x, y] of pts) g.lineTo(x, y);
    g.lineTo(w + 10, h + 10);
    g.closePath();
    g.fillStyle = style;
    g.fill();
  }

  function strokeRidge(g, pts) {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  }

  /* ---------- 1. Ember Dusk: sunset over layered mountains ---------- */
  function emberDusk() {
    const W = 1200, H = 1500, rand = mulberry32(7);
    const [c, g] = makeCanvas(W, H);

    const sky = g.createLinearGradient(0, 0, 0, H * 0.78);
    sky.addColorStop(0, '#140c2e');
    sky.addColorStop(0.28, '#3b1f5c');
    sky.addColorStop(0.5, '#8e3470');
    sky.addColorStop(0.64, '#e0566a');
    sky.addColorStop(0.73, '#f79a5a');
    sky.addColorStop(0.79, '#ffd38a');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);

    // soft cloud streaks
    g.save(); g.filter = 'blur(10px)';
    for (let i = 0; i < 9; i++) {
      const y = H * (0.18 + rand() * 0.42), x = rand() * W;
      const t = y / H;
      g.fillStyle = t < 0.4 ? 'rgba(120,60,140,0.45)' : 'rgba(255,140,140,0.35)';
      g.beginPath(); g.ellipse(x, y, 160 + rand() * 260, 10 + rand() * 18, 0, 0, Math.PI * 2); g.fill();
    }
    g.restore();

    const sx = W * 0.6, sy = H * 0.7;
    g.save(); g.globalCompositeOperation = 'screen';
    const glow = g.createRadialGradient(sx, sy, 0, sx, sy, W * 0.75);
    glow.addColorStop(0, 'rgba(255,200,130,0.75)');
    glow.addColorStop(0.25, 'rgba(255,120,90,0.28)');
    glow.addColorStop(1, 'rgba(255,80,120,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.restore();
    g.fillStyle = '#fff2cf';
    g.beginPath(); g.arc(sx, sy, 68, 0, Math.PI * 2); g.fill();

    const layers = [
      { base: 0.72, amp: 0.09, freq: 0.0035, top: '#c0627e', bottom: '#9a4a74', rim: 0.9 },
      { base: 0.77, amp: 0.1, freq: 0.004, top: '#86406f', bottom: '#5e2c60', rim: 0.7 },
      { base: 0.83, amp: 0.11, freq: 0.005, top: '#552656', bottom: '#3a1a44', rim: 0.5 },
      { base: 0.89, amp: 0.12, freq: 0.006, top: '#2e1538', bottom: '#1d0d26', rim: 0.35 },
      { base: 0.96, amp: 0.1, freq: 0.007, top: '#160a1d', bottom: '#0b0510', rim: 0.2 },
    ];
    layers.forEach((L, i) => {
      const n = noise1D(rand);
      const pts = ridgePath(g, W, H, n, L.base, L.amp, L.freq, i * 37);
      const grad = g.createLinearGradient(0, H * (L.base - L.amp), 0, H);
      grad.addColorStop(0, L.top); grad.addColorStop(1, L.bottom);
      fillRidge(g, pts, W, H, grad);
      // warm rim light, strongest near the sun
      const rim = g.createRadialGradient(sx, sy, 0, sx, sy, W * 0.7);
      rim.addColorStop(0, `rgba(255,190,120,${L.rim})`);
      rim.addColorStop(1, 'rgba(255,120,100,0)');
      g.strokeStyle = rim; g.lineWidth = 3 - i * 0.4;
      strokeRidge(g, pts);
      // haze between layers
      if (i < layers.length - 1) {
        const hz = g.createLinearGradient(0, H * (L.base - L.amp * 0.3), 0, H);
        hz.addColorStop(0, 'rgba(230,110,120,0)');
        hz.addColorStop(1, 'rgba(230,110,120,0.16)');
        g.fillStyle = hz; g.fillRect(0, H * (L.base - L.amp), W, H);
      }
    });

    // birds
    g.strokeStyle = 'rgba(30,12,35,0.8)'; g.lineWidth = 2.2; g.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      const bx = W * (0.25 + rand() * 0.35), by = H * (0.38 + rand() * 0.14), s = 8 + rand() * 10;
      g.beginPath(); g.moveTo(bx - s, by - s * 0.4); g.quadraticCurveTo(bx - s * 0.4, by - s * 0.5, bx, by);
      g.quadraticCurveTo(bx + s * 0.4, by - s * 0.5, bx + s, by - s * 0.4); g.stroke();
    }

    grain(g, W, H, 10, rand);
    return c;
  }

  /* ---------- 2. Moonlit Pines: cool night, fog and one warm window ---------- */
  function pine(g, x, base, h, w, rand) {
    const tiers = 7;
    g.beginPath();
    g.moveTo(x, base - h);
    for (let k = 1; k <= tiers; k++) {
      const y = base - h + (h * 0.9 * k) / tiers;
      const ww = (w * k) / tiers * (0.85 + rand() * 0.3);
      g.lineTo(x + ww, y);
      g.lineTo(x + ww * 0.45, y - h * 0.03);
    }
    g.lineTo(x + w * 0.08, base); g.lineTo(x - w * 0.08, base);
    for (let k = tiers; k >= 1; k--) {
      const y = base - h + (h * 0.9 * k) / tiers;
      const ww = (w * k) / tiers * (0.85 + rand() * 0.3);
      g.lineTo(x - ww * 0.45, y - h * 0.03);
      g.lineTo(x - ww, y);
    }
    g.closePath(); g.fill();
  }

  function moonlitPines() {
    const W = 1200, H = 1500, rand = mulberry32(21);
    const [c, g] = makeCanvas(W, H);

    const sky = g.createLinearGradient(0, 0, 0, H * 0.8);
    sky.addColorStop(0, '#050b18');
    sky.addColorStop(0.45, '#102a44');
    sky.addColorStop(0.72, '#2a5a6e');
    sky.addColorStop(1, '#6b9a92');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);

    for (let i = 0; i < 280; i++) {
      const y = Math.pow(rand(), 1.6) * H * 0.6;
      g.fillStyle = `rgba(235,240,255,${0.25 + rand() * 0.7})`;
      g.beginPath(); g.arc(rand() * W, y, rand() * 1.5 + 0.3, 0, Math.PI * 2); g.fill();
    }

    const mx = W * 0.72, my = H * 0.2;
    g.save(); g.globalCompositeOperation = 'screen';
    const glow = g.createRadialGradient(mx, my, 0, mx, my, 520);
    glow.addColorStop(0, 'rgba(210,235,240,0.55)');
    glow.addColorStop(0.2, 'rgba(120,170,200,0.2)');
    glow.addColorStop(1, 'rgba(60,110,150,0)');
    g.fillStyle = glow; g.fillRect(0, 0, W, H);
    g.restore();
    g.fillStyle = '#f3efd9'; g.beginPath(); g.arc(mx, my, 55, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(190,185,160,0.35)';
    [[-14, -10, 12], [16, 8, 9], [-6, 20, 7]].forEach(([dx, dy, r]) => { g.beginPath(); g.arc(mx + dx, my + dy, r, 0, Math.PI * 2); g.fill(); });

    const layers = [
      { base: 0.6, amp: 0.1, col: '#3f6f78', trees: 0 },
      { base: 0.67, amp: 0.08, col: '#2c5560', trees: 26, th: 70 },
      { base: 0.75, amp: 0.08, col: '#1d3f4b', trees: 20, th: 140 },
      { base: 0.85, amp: 0.07, col: '#122c37', trees: 12, th: 260 },
      { base: 0.97, amp: 0.06, col: '#08161d', trees: 6, th: 520 },
    ];
    let cabin = null;
    layers.forEach((L, i) => {
      const n = noise1D(rand);
      const pts = ridgePath(g, W, H, n, L.base, L.amp, 0.004 + i * 0.001, i * 51);
      fillRidge(g, pts, W, H, L.col);
      g.fillStyle = L.col;
      const ridgeY = (x) => H * L.base - H * L.amp * fbm(n, x * (0.004 + i * 0.001) + i * 51);
      for (let t = 0; t < L.trees; t++) {
        const x = rand() * W;
        if (i === 3 && x > W * 0.3 && x < W * 0.5) continue; // clearing for the cabin
        const h = L.th * (0.6 + rand() * 0.6);
        pine(g, x, ridgeY(x) + 6, h, h * 0.22, rand);
      }
      if (i === 3) cabin = { x: W * 0.4, y: ridgeY(W * 0.4) };
      if (i === 3) {
        // cabin with a warm window
        const { x, y } = cabin;
        g.fillStyle = '#0c1d24';
        g.fillRect(x - 46, y - 46, 92, 56);
        g.beginPath(); g.moveTo(x - 58, y - 44); g.lineTo(x, y - 90); g.lineTo(x + 58, y - 44); g.closePath(); g.fill();
        g.save(); g.globalCompositeOperation = 'screen';
        const wg = g.createRadialGradient(x + 12, y - 22, 0, x + 12, y - 22, 170);
        wg.addColorStop(0, 'rgba(255,170,80,0.55)'); wg.addColorStop(1, 'rgba(255,120,40,0)');
        g.fillStyle = wg; g.fillRect(x - 200, y - 200, 400, 400);
        g.restore();
        g.fillStyle = '#ffbf66'; g.fillRect(x + 2, y - 32, 22, 20);
        g.fillStyle = '#ff9a3c'; g.fillRect(x - 30, y - 30, 16, 18);
      }
      // fog band
      if (i < layers.length - 1) {
        const top = H * (L.base - L.amp * 0.2);
        const fog = g.createLinearGradient(0, top, 0, top + H * 0.12);
        fog.addColorStop(0, 'rgba(150,200,200,0)');
        fog.addColorStop(0.5, 'rgba(150,200,200,0.14)');
        fog.addColorStop(1, 'rgba(150,200,200,0)');
        g.fillStyle = fog; g.fillRect(0, top, W, H * 0.12);
      }
    });

    grain(g, W, H, 8, rand);
    return c;
  }

  /* ---------- 3. Still Life: three lit spheres, colored shadows ---------- */
  function sphere(g, cx, cy, r, col) {
    g.save();
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.clip();
    const base = g.createRadialGradient(cx - 0.35 * r, cy - 0.4 * r, 0, cx - 0.12 * r, cy - 0.12 * r, r * 1.3);
    base.addColorStop(0, col.light);
    base.addColorStop(0.28, col.base);
    base.addColorStop(0.7, col.shadow);
    base.addColorStop(1, col.deep);
    g.fillStyle = base; g.fillRect(cx - r, cy - r, r * 2, r * 2);
    g.globalCompositeOperation = 'screen';
    const bounce = g.createRadialGradient(cx + 0.15 * r, cy + r * 1.1, 0, cx + 0.15 * r, cy + r * 1.1, r * 0.95);
    bounce.addColorStop(0, 'rgba(190,110,60,0.45)'); bounce.addColorStop(1, 'rgba(190,110,60,0)');
    g.fillStyle = bounce; g.fillRect(cx - r, cy - r, r * 2, r * 2);
    const rim = g.createRadialGradient(cx + r * 1.15, cy - r * 0.1, 0, cx + r * 1.15, cy - r * 0.1, r * 0.75);
    rim.addColorStop(0, 'rgba(110,150,230,0.4)'); rim.addColorStop(1, 'rgba(110,150,230,0)');
    g.fillStyle = rim; g.fillRect(cx - r, cy - r, r * 2, r * 2);
    const spec = g.createRadialGradient(cx - 0.4 * r, cy - 0.45 * r, 0, cx - 0.4 * r, cy - 0.45 * r, r * 0.2);
    spec.addColorStop(0, 'rgba(255,250,240,0.95)'); spec.addColorStop(1, 'rgba(255,250,240,0)');
    g.fillStyle = spec; g.fillRect(cx - r, cy - r, r * 2, r * 2);
    g.restore();
  }

  function stillLife() {
    const W = 1500, H = 1150, rand = mulberry32(3);
    const [c, g] = makeCanvas(W, H);
    const tableY = H * 0.6;

    const wall = g.createLinearGradient(0, 0, W, 0);
    wall.addColorStop(0, '#62574c'); wall.addColorStop(1, '#2f2a2a');
    g.fillStyle = wall; g.fillRect(0, 0, W, tableY);
    const key = g.createRadialGradient(W * 0.15, -H * 0.1, 0, W * 0.15, -H * 0.1, W * 0.9);
    key.addColorStop(0, 'rgba(255,225,190,0.35)'); key.addColorStop(1, 'rgba(255,225,190,0)');
    g.fillStyle = key; g.fillRect(0, 0, W, tableY);

    const table = g.createLinearGradient(0, tableY, 0, H);
    table.addColorStop(0, '#7a4d30'); table.addColorStop(1, '#3a2316');
    g.fillStyle = table; g.fillRect(0, tableY, W, H - tableY);
    const tl = g.createRadialGradient(W * 0.2, tableY, 0, W * 0.2, tableY, W * 0.8);
    tl.addColorStop(0, 'rgba(255,200,150,0.25)'); tl.addColorStop(1, 'rgba(255,200,150,0)');
    g.fillStyle = tl; g.fillRect(0, tableY, W, H - tableY);
    g.fillStyle = 'rgba(255,210,170,0.35)'; g.fillRect(0, tableY, W, 3);

    const balls = [
      { x: 0.78, base: 0.74, r: 105, col: { light: '#ffe8a8', base: '#d99a2b', shadow: '#6b3d12', deep: '#2e1a0c' } },
      { x: 0.33, base: 0.79, r: 185, col: { light: '#ff9a84', base: '#c9302c', shadow: '#5a1022', deep: '#2a0a1a' } },
      { x: 0.6, base: 0.87, r: 135, col: { light: '#a8f2e4', base: '#1f9c8f', shadow: '#0d4148', deep: '#06202a' } },
    ];
    for (const b of balls) {
      const cx = W * b.x, by = H * b.base, cy = by - b.r;
      g.save(); g.filter = 'blur(16px)';
      g.fillStyle = 'rgba(25,10,25,0.55)';
      g.beginPath(); g.ellipse(cx + b.r * 0.75, by - 4, b.r * 1.25, b.r * 0.24, 0, 0, Math.PI * 2); g.fill();
      g.filter = 'blur(5px)'; g.fillStyle = 'rgba(10,4,10,0.75)';
      g.beginPath(); g.ellipse(cx + b.r * 0.1, by - 2, b.r * 0.55, b.r * 0.08, 0, 0, Math.PI * 2); g.fill();
      g.restore();
      sphere(g, cx, cy, b.r, b.col);
    }

    grain(g, W, H, 6, rand);
    return c;
  }

  const list = [
    { id: 'dusk', name: 'Ember Dusk', make: emberDusk },
    { id: 'pines', name: 'Moonlit Pines', make: moonlitPines },
    { id: 'still', name: 'Still Life', make: stillLife },
  ];
  const cache = {};
  function get(id) {
    const item = list.find((a) => a.id === id);
    if (!item) return null;
    if (!cache[id]) cache[id] = item.make();
    return cache[id];
  }

  return { list, get };
})();

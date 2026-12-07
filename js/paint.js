/* Huesight — Paint mode (subtractive mixing)
 *
 * Mixes paints with the Kubelka–Munk model via spectral.js (MIT, js/vendor/spectral.js).
 * Paint colors are approximations of common artist pigments, not measured paint data,
 * so treat mixes as "how paint tends to behave", not as a recipe for a specific brand.
 *
 * All colors in/out of this module are float sRGB 0..1 (the app converts to its working space).
 */
const Paint = (() => {
  'use strict';
  const S = window.spectral;
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

  // Approximate masstone colors of common pigments (sRGB).
  const PAINTS = {
    white:     { name: 'Titanium White',      hex: '#F4F2EC' },
    black:     { name: 'Ivory Black',         hex: '#1E1C1C' },
    ochre:     { name: 'Yellow Ochre',        hex: '#C8962E' },
    cadRedL:   { name: 'Cadmium Red Light',   hex: '#D0321E' },
    hansa:     { name: 'Hansa Yellow',        hex: '#F4D000' },
    quinMag:   { name: 'Quinacridone Magenta', hex: '#8E1450' },
    phthalo:   { name: 'Phthalo Blue',        hex: '#10265C' },
    lemon:     { name: 'Lemon Yellow',        hex: '#F2E21A' },
    cadYelD:   { name: 'Cadmium Yellow Deep', hex: '#F0A300' },
    cadRed:    { name: 'Cadmium Red',         hex: '#C42A1C' },
    alizarin:  { name: 'Alizarin Crimson',    hex: '#7A1428' },
    ultra:     { name: 'Ultramarine Blue',    hex: '#1F1A7A' },
    cerulean:  { name: 'Cerulean Blue',       hex: '#1E6FA8' },
    sienna:    { name: 'Burnt Sienna',        hex: '#7A3A16' },
    umber:     { name: 'Burnt Umber',         hex: '#3E2A1E' },
    sap:       { name: 'Sap Green',           hex: '#4E6A1A' },
  };

  const PALETTES = [
    { id: 'zorn', name: 'Zorn', note: 'Four paints, famous for skin tones. Black stands in for blue.',
      paints: ['white', 'ochre', 'cadRedL', 'black'] },
    { id: 'primaries', name: 'Primaries', note: 'Modern near-primaries plus black and white. Wide reach, strong blue.',
      paints: ['white', 'hansa', 'quinMag', 'phthalo', 'black'] },
    { id: 'split', name: 'Split primary', note: 'A warm and a cool of each primary: the classic teaching palette.',
      paints: ['white', 'lemon', 'cadYelD', 'cadRed', 'alizarin', 'ultra', 'cerulean'] },
    { id: 'earth', name: 'Earth', note: 'Landscape and portrait staples. Low chroma, easy harmony.',
      paints: ['white', 'ochre', 'sienna', 'umber', 'ultra', 'sap'] },
  ];

  const cache = {};
  const pigment = (id) => (cache[id] ||= new S.Color(hex(PAINTS[id].hex)));
  const toSrgb = (lin) => lin.map((c) => Math.min(1, Math.max(0, Color.toEnc(c))));
  const srgbOf = (id) => hex(PAINTS[id].hex).map((v) => v / 255);

  /** parts: array of numbers, one per paint in the palette. Returns float sRGB or null if empty. */
  function mix(palette, parts) {
    const pairs = [];
    palette.paints.forEach((id, i) => { if (parts[i] > 0) pairs.push([pigment(id), parts[i]]); });
    if (!pairs.length) return null;
    if (pairs.length === 1) return srgbOf(palette.paints[parts.findIndex((p) => p > 0)]);
    return toSrgb(S.mix(...pairs).lRGB);
  }

  /**
   * The closest color this palette can reach, as a recipe in simple "parts".
   * Continuous search (random restarts + coordinate descent), then rounded to
   * half parts the way a painter would measure, and re-scored.
   */
  function bestRecipe(palette, targetSrgb, metric = 'de2000') {
    const n = palette.paints.length;
    const tgt = Color.describe(targetSrgb, 'srgb');
    const cost = (w) => {
      const rgb = mix(palette, w);
      return rgb ? Color.difference(tgt, Color.describe(rgb, 'srgb'), metric) : Infinity;
    };
    // Painters want short recipes: each paint beyond two costs a little, so a 3-paint mix
    // wins over a 6-paint mix unless the longer one is clearly closer.
    const PER_PAINT = 0.6 * (Color.METRICS[metric] || Color.METRICS.de2000).jnd;
    const used = (w) => { const s = w.reduce((a, b) => a + b, 0); return w.filter((x) => x / s >= 0.03).length; };
    const penalised = (w) => cost(w) + PER_PAINT * Math.max(0, used(w) - 2);

    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const one = (idx) => { const w = Array(n).fill(0); idx.forEach((i) => (w[i] = 1)); return w; };
    const simpleStarts = [];
    for (let i = 0; i < n; i++) simpleStarts.push(one([i]));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) simpleStarts.push(one([i, j]));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) simpleStarts.push(one([i, j, k]));

    // Coordinate descent: nudge each paint up/down (or drop it), halve the step when stuck.
    const search = (score, starts) => {
      let best = null, bestS = Infinity;
      for (const s0 of starts) {
        let w = s0.slice(); if (!w.some((x) => x > 0)) w[0] = 1;
        let sc = score(w), step = 0.5;
        for (let it = 0; it < 40 && step > 0.01; it++) {
          let improved = false;
          for (let i = 0; i < n; i++) {
            const cands = [];
            for (const dir of [1, -1]) { const t = w.slice(); t[i] = Math.max(0, t[i] + dir * step * (t[i] > 0 ? Math.max(t[i], 0.2) : 0.3)); cands.push(t); }
            if (w[i] > 0) { const t = w.slice(); t[i] = 0; cands.push(t); }
            for (const t of cands) {
              if (!t.some((x) => x > 0)) continue;
              const ts = score(t);
              if (ts < sc - 1e-6) { w = t; sc = ts; improved = true; }
            }
          }
          if (!improved) step *= 0.5;
        }
        if (sc < bestS) { bestS = sc; best = w; }
      }
      return best;
    };
    // Express as parts: drop traces (<3%), smallest remaining paint = 1 part, round to ½ part.
    const toParts = (best) => {
    const sum = best.reduce((a, b) => a + b, 0);
    const w = best.map((x) => (x / sum < 0.03 ? 0 : x));
    const minW = Math.min(...w.filter((x) => x > 0));
    let parts = w.map((x) => (x > 0 ? Math.max(0.5, Math.round((x / minW) * 2) / 2) : 0));
    const maxP = Math.max(...parts);
    if (maxP > 20) parts = parts.map((p) => (p > 0 ? Math.max(0.5, Math.round((p / maxP) * 40) / 2) : 0));
    return parts;
    };
    // 1) the simplest good recipe (≤3 paints favoured), 2) the closest this palette can get
    const simpleW = search(penalised, simpleStarts);
    const richStarts = [simpleW, Array(n).fill(1)];
    for (let k = 0; k < 10; k++) richStarts.push(Array.from({ length: n }, () => (rnd() < 0.6 ? rnd() + 0.1 : 0)));
    const exactW = search(cost, richStarts);
    const simple = toParts(simpleW), exact = toParts(exactW);
    const dExact = cost(exact), dSimple = cost(simple);
    const jnd = (Color.METRICS[metric] || Color.METRICS.de2000).jnd;
    const parts = dSimple <= dExact + 1.5 * jnd ? simple : exact;
    return { parts, rgb: mix(palette, parts), dE: cost(parts), reach: Math.min(dExact, dSimple) };
  }

  const describeParts = (palette, parts) => palette.paints
    .map((id, i) => [parts[i], PAINTS[id].name])
    .filter(([p]) => p > 0)
    .sort((a, b) => b[0] - a[0])
    .map(([p, name]) => `${fmtParts(p)} ${name}`)
    .join(' · ');
  const fmtParts = (p) => (p === 0.5 ? '½' : Number.isInteger(p) ? String(p) : `${Math.floor(p)}½`);

  return { PAINTS, PALETTES, mix, bestRecipe, describeParts, fmtParts, srgbOf };
})();

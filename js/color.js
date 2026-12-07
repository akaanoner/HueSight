/* Huesight — color science
 *
 * All colors are float RGB triplets in 0..1, encoded in the current *working space*
 * ('srgb' or 'display-p3'; both use the sRGB transfer curve). Nothing is rounded to
 * 8-bit unless you ask for it (quantize / toHex), so precision is limited only by the
 * source image and your chosen answer precision.
 *
 * Pipeline for a difference:  encoded RGB → linear RGB → XYZ (D65) → CIE Lab / OKLab → ΔE
 */
const Color = (() => {
  'use strict';
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  let SPACE = 'srgb';

  // Linear RGB → XYZ (D65) and back. Values from CSS Color 4.
  const M = {
    'srgb': {
      toXYZ: [[0.41239079926595934, 0.357584339383878, 0.1804807884018343],
              [0.21263900587151027, 0.715168678767756, 0.07219231536073371],
              [0.01933081871559182, 0.11919477979462598, 0.9505321522496607]],
      fromXYZ: [[3.2409699419045226, -1.537383177570094, -0.4986107602930034],
                [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
                [0.05563007969699366, -0.20397695888897652, 1.0569715142428786]],
    },
    'display-p3': {
      toXYZ: [[0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
              [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
              [0.0, 0.04511338185890264, 1.043944368900976]],
      fromXYZ: [[2.493496911941425, -0.9313836179191239, -0.40271078445071684],
                [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577],
                [0.03584583024378447, -0.07617238926804182, 0.9568845240076872]],
    },
  };
  const WHITE = [0.3127 / 0.329, 1, (1 - 0.3127 - 0.329) / 0.329]; // D65
  const mul = (m, v) => [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
  // sRGB transfer curve (also used by Display P3)
  const toLin = (c) => { const a = Math.abs(c); return a <= 0.04045 ? c / 12.92 : Math.sign(c) * Math.pow((a + 0.055) / 1.055, 2.4); };
  const toEnc = (c) => { const a = Math.abs(c); return a <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * Math.pow(a, 1 / 2.4) - 0.055); };

  function setSpace(s) { SPACE = s === 'display-p3' ? 'display-p3' : 'srgb'; }
  const space = () => SPACE;

  const linear = (rgb) => rgb.map(toLin);
  const encode = (lin) => lin.map(toEnc);
  const toXYZ = (rgb, sp = SPACE) => mul(M[sp].toXYZ, linear(rgb));
  const fromXYZ = (xyz, sp = SPACE) => encode(mul(M[sp].fromXYZ, xyz));
  /** Convert an encoded RGB triplet between working spaces (unclamped: out-of-gamut values go <0 or >1). */
  const convert = (rgb, from, to) => (from === to ? rgb.slice() : fromXYZ(toXYZ(rgb, from), to));
  const inGamut = (rgb, eps = 1e-4) => rgb.every((c) => c >= -eps && c <= 1 + eps);

  /** h: degrees, s,v: 0..1 → float RGB 0..1 (working space). */
  function hsvToRgb(h, s, v) {
    h = (((h % 360) + 360) % 360) / 60;
    const c = v * s, x = c * (1 - Math.abs((h % 2) - 1)), m = v - c;
    let r, g, b;
    switch (Math.floor(h)) {
      case 0: r = c; g = x; b = 0; break;
      case 1: r = x; g = c; b = 0; break;
      case 2: r = 0; g = c; b = x; break;
      case 3: r = 0; g = x; b = c; break;
      case 4: r = x; g = 0; b = c; break;
      default: r = c; g = 0; b = x;
    }
    return [r + m, g + m, b + m];
  }
  function rgbToHsv(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d > 1e-9) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s: max <= 0 ? 0 : d / max, v: max };
  }

  /** Round each channel to an n-bit code value (n = 0 → no rounding). */
  function quantize(rgb, bits) {
    if (!bits) return rgb.slice();
    const q = Math.pow(2, bits) - 1;
    return rgb.map((c) => Math.round(clamp(c) * q) / q);
  }

  /* ---------- perceptual spaces ---------- */
  function xyzToLab([X, Y, Z]) {
    const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    const fx = f(X / WHITE[0]), fy = f(Y / WHITE[1]), fz = f(Z / WHITE[2]);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }
  /** Float RGB (working space unless given) → CIE Lab (D65). */
  const rgbToLab = (r, g, b, sp) => xyzToLab(toXYZ([r, g, b], sp));

  // OKLab from XYZ (Björn Ottosson; XYZ-based matrices)
  const OK1 = [[0.8190224379967030, 0.3619062600528904, -0.1288737815209879],
               [0.0329836539323885, 0.9292868615863434, 0.0361446663506424],
               [0.0481771893596242, 0.2642395317527308, 0.6335478284694309]];
  const OK2 = [[0.2104542683093140, 0.7936177747023054, -0.0040720430116193],
               [1.9779985324311684, -2.4285922420485799, 0.4505937096174110],
               [0.0259040424655478, 0.7827717124575296, -0.8086757549230774]];
  const rgbToOklab = (rgb, sp) => mul(OK2, mul(OK1, toXYZ(rgb, sp)).map(Math.cbrt));
  function oklch(rgb, sp) {
    const [L, a, b] = rgbToOklab(rgb, sp);
    let h = (Math.atan2(b, a) * 180) / Math.PI; if (h < 0) h += 360;
    return [L, Math.hypot(a, b), h];
  }

  /* ---------- colour differences ---------- */
  function deltaE2000([L1, a1, b1], [L2, a2, b2]) {
    const rad = Math.PI / 180, deg = 180 / Math.PI, p7 = (x) => Math.pow(x, 7);
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(p7(Cb) / (p7(Cb) + p7(25))));
    const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const hp = (b, a) => (b === 0 && a === 0 ? 0 : (Math.atan2(b, a) * deg + 360) % 360);
    const h1p = hp(b1, a1p), h2p = hp(b2, a2p);
    const dLp = L2 - L1, dCp = C2p - C1p;
    let dhp = 0;
    if (C1p * C2p !== 0) { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360; }
    const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * rad) / 2);
    const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
    let hbp;
    if (C1p * C2p === 0) hbp = h1p + h2p;
    else if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
    else hbp = (h1p + h2p + (h1p + h2p < 360 ? 360 : -360)) / 2;
    const T = 1 - 0.17 * Math.cos((hbp - 30) * rad) + 0.24 * Math.cos(2 * hbp * rad)
      + 0.32 * Math.cos((3 * hbp + 6) * rad) - 0.20 * Math.cos((4 * hbp - 63) * rad);
    const dTheta = 30 * Math.exp(-Math.pow((hbp - 275) / 25, 2));
    const Rc = 2 * Math.sqrt(p7(Cbp) / (p7(Cbp) + p7(25)));
    const Sl = 1 + (0.015 * Math.pow(Lbp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbp - 50, 2));
    const Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T;
    const Rt = -Math.sin(2 * dTheta * rad) * Rc;
    return Math.sqrt(Math.pow(dLp / Sl, 2) + Math.pow(dCp / Sc, 2) + Math.pow(dHp / Sh, 2) + Rt * (dCp / Sc) * (dHp / Sh));
  }
  const deltaE76 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function deltaE94([L1, a1, b1], [L2, a2, b2]) { // graphic arts weights
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
    const dL = L1 - L2, dC = C1 - C2, da = a1 - a2, db = b1 - b2;
    const dH = Math.sqrt(Math.max(0, da * da + db * db - dC * dC));
    return Math.hypot(dL, dC / (1 + 0.045 * C1), dH / (1 + 0.015 * C1));
  }
  const deltaEOK = (a, b) => 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); // ×100 so it reads like ΔE

  /**
   * Metrics. `jnd` = roughly one just-noticeable difference in that metric's units,
   * `k` = the distance that scores ~37% at "standard" strictness.
   */
  const METRICS = {
    de2000: { name: 'ΔE 2000', label: 'CIEDE2000', jnd: 1.0, k: 20, space: 'lab', fn: deltaE2000 },
    de94:   { name: 'ΔE 94',   label: 'CIE94',     jnd: 1.0, k: 20, space: 'lab', fn: deltaE94 },
    de76:   { name: 'ΔE 76',   label: 'CIE76',     jnd: 2.3, k: 32, space: 'lab', fn: deltaE76 },
    ok:     { name: 'ΔE OK',   label: 'OKLab',     jnd: 2.0, k: 16, space: 'ok',  fn: deltaEOK },
  };
  const STRICT = { relaxed: 1.6, standard: 1, strict: 0.6, expert: 0.35 };

  /** Everything needed to compare a color later. */
  const describe = (rgb, sp = SPACE) => ({ rgb: rgb.slice(), lab: xyzToLab(toXYZ(rgb, sp)), ok: rgbToOklab(rgb, sp), space: sp });
  function difference(a, b, metric = 'de2000') {
    const m = METRICS[metric] || METRICS.de2000;
    return m.fn(m.space === 'ok' ? a.ok : a.lab, m.space === 'ok' ? b.ok : b.lab);
  }
  function accuracy(dE, metric = 'de2000', strictness = 'standard') {
    const m = METRICS[metric] || METRICS.de2000;
    const k = m.k * (STRICT[strictness] || 1);
    return clamp(100 * Math.exp(-Math.pow(dE / k, 1.2)), 0, 100);
  }
  function describeDeltaE(dE, metric = 'de2000') {
    const n = dE / (METRICS[metric] || METRICS.de2000).jnd; // in "just noticeable differences"
    if (n < 1) return 'indistinguishable';
    if (n < 2.3) return 'barely noticeable';
    if (n < 5) return 'noticeable side by side';
    if (n < 10) return 'clearly different';
    if (n < 25) return 'very different';
    return 'a different color';
  }

  /* ---------- output ---------- */
  const hex2 = (n) => n.toString(16).padStart(2, '0');
  const to8 = (rgb) => rgb.map((c) => Math.round(clamp(c) * 255));
  const toHex = (rgb) => ('#' + to8(rgb).map(hex2).join('')).toUpperCase();
  const r4 = (x) => +x.toFixed(4);
  /** CSS color string in the given space (default: working space). */
  function css(rgb, sp = SPACE) {
    if (sp === 'display-p3') return `color(display-p3 ${r4(clamp(rgb[0]))} ${r4(clamp(rgb[1]))} ${r4(clamp(rgb[2]))})`;
    return `rgb(${r4(clamp(rgb[0]) * 255)} ${r4(clamp(rgb[1]) * 255)} ${r4(clamp(rgb[2]) * 255)})`;
  }
  function toCmyk(rgb) {
    const [R, G, B] = rgb.map((c) => clamp(c));
    const k = 1 - Math.max(R, G, B);
    if (k >= 1) return [0, 0, 0, 100];
    return [(1 - R - k) / (1 - k), (1 - G - k) / (1 - k), (1 - B - k) / (1 - k), k].map((x) => Math.round(x * 100));
  }
  const FORMATS = ['HEX', 'RGB', 'RGB16', 'FLOAT', 'HSB', 'LAB', 'OKLCH', 'CMYK'];
  const FORMAT_LABELS = { HEX: 'HEX', RGB: 'RGB 8-bit', RGB16: 'RGB 16-bit', FLOAT: 'Float', HSB: 'HSB', LAB: 'Lab', OKLCH: 'OKLCH', CMYK: 'CMYK' };
  function format(rgb, fmt, sp = SPACE) {
    const pre = sp === 'display-p3' && /^(HEX|RGB|RGB16|FLOAT|HSB|CMYK)$/.test(fmt) ? 'P3 ' : '';
    switch (fmt) {
      case 'RGB': return pre + rgb.map((c) => +(clamp(c) * 255).toFixed(1)).join(', ');
      case 'RGB16': return pre + rgb.map((c) => Math.round(clamp(c) * 65535)).join(', ');
      case 'FLOAT': return pre + rgb.map((c) => clamp(c).toFixed(4)).join(', ');
      case 'HSB': { const { h, s, v } = rgbToHsv(...rgb); return pre + `${h.toFixed(1)}°, ${(s * 100).toFixed(1)}%, ${(v * 100).toFixed(1)}%`; }
      case 'LAB': { const [L, a, b] = rgbToLab(...rgb, sp); return `L ${L.toFixed(1)}  a ${a.toFixed(1)}  b ${b.toFixed(1)}`; }
      case 'OKLCH': { const [L, C, h] = oklch(rgb, sp); return `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${h.toFixed(1)})`; }
      case 'CMYK': return pre + toCmyk(rgb).join(', ');
      default: return pre + toHex(rgb);
    }
  }
  /** Luminance-weighted gray (same weights as CSS grayscale()). */
  const gray = (rgb) => { const g = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]; return [g, g, g]; };

  return {
    clamp, setSpace, space, linear, encode, toLin, toEnc, convert, inGamut, toXYZ, fromXYZ,
    hsvToRgb, rgbToHsv, quantize, rgbToLab, rgbToOklab, oklch,
    deltaE2000, deltaE94, deltaE76, deltaEOK, METRICS, STRICT, describe, difference, accuracy, describeDeltaE,
    toHex, css, toCmyk, FORMATS, FORMAT_LABELS, format, gray,
  };
})();

if (typeof module !== 'undefined') module.exports = Color;

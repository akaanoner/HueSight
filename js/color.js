/* Huesight — color science helpers
 * sRGB <-> HSV, sRGB -> CIE Lab (D65), CIEDE2000 distance, and the accuracy score.
 */
const Color = (() => {
  'use strict';
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

  /** h: degrees, s,v: 0..1  ->  [r,g,b] integers 0..255 */
  function hsvToRgb(h, s, v) {
    h = (((h % 360) + 360) % 360) / 60;
    const c = v * s;
    const x = c * (1 - Math.abs((h % 2) - 1));
    const m = v - c;
    let r, g, b;
    switch (Math.floor(h)) {
      case 0: r = c; g = x; b = 0; break;
      case 1: r = x; g = c; b = 0; break;
      case 2: r = 0; g = c; b = x; break;
      case 3: r = 0; g = x; b = c; break;
      case 4: r = x; g = 0; b = c; break;
      default: r = c; g = 0; b = x;
    }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }

  /** [r,g,b] 0..255 -> {h: degrees, s: 0..1, v: 0..1} */
  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    return { h, s: max === 0 ? 0 : d / max, v: max };
  }

  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };

  /** [r,g,b] 0..255 -> [L, a, b] (CIE Lab, D65) */
  function rgbToLab(r, g, b) {
    const R = lin(r), G = lin(g), B = lin(b);
    const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
    const Y = (0.2126729 * R + 0.7151522 * G + 0.0721750 * B);
    const Z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883;
    const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    const fx = f(X), fy = f(Y), fz = f(Z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }

  /** CIEDE2000 colour difference between two Lab colours. */
  function deltaE2000([L1, a1, b1], [L2, a2, b2]) {
    const rad = Math.PI / 180, deg = 180 / Math.PI;
    const p7 = (x) => Math.pow(x, 7);
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
    const Cb = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(p7(Cb) / (p7(Cb) + p7(25))));
    const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const hp = (b, a) => (b === 0 && a === 0 ? 0 : (Math.atan2(b, a) * deg + 360) % 360);
    const h1p = hp(b1, a1p), h2p = hp(b2, a2p);
    const dLp = L2 - L1, dCp = C2p - C1p;
    let dhp = 0;
    if (C1p * C2p !== 0) {
      dhp = h2p - h1p;
      if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360;
    }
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
    const Sc = 1 + 0.045 * Cbp;
    const Sh = 1 + 0.015 * Cbp * T;
    const Rt = -Math.sin(2 * dTheta * rad) * Rc;
    return Math.sqrt(
      Math.pow(dLp / Sl, 2) + Math.pow(dCp / Sc, 2) + Math.pow(dHp / Sh, 2) + Rt * (dCp / Sc) * (dHp / Sh)
    );
  }

  /**
   * Perceptual accuracy 0..100 from a CIEDE2000 distance.
   * ΔE 1 ≈ 97%, 2.3 (just noticeable) ≈ 93%, 5 ≈ 82%, 10 ≈ 65%, 20 ≈ 37%, 40 ≈ 10%.
   */
  function accuracy(dE) {
    return clamp(100 * Math.exp(-Math.pow(dE / 20, 1.2)), 0, 100);
  }

  function describeDeltaE(dE) {
    if (dE < 1) return 'indistinguishable';
    if (dE < 2.3) return 'barely noticeable';
    if (dE < 5) return 'noticeable side by side';
    if (dE < 10) return 'clearly different';
    if (dE < 25) return 'very different';
    return 'a different color';
  }

  const hex2 = (n) => n.toString(16).padStart(2, '0');
  const toHex = ([r, g, b]) => ('#' + hex2(r) + hex2(g) + hex2(b)).toUpperCase();
  const css = ([r, g, b]) => `rgb(${r}, ${g}, ${b})`;

  function toCmyk([r, g, b]) {
    const R = r / 255, G = g / 255, B = b / 255;
    const k = 1 - Math.max(R, G, B);
    if (k >= 1) return [0, 0, 0, 100];
    return [(1 - R - k) / (1 - k), (1 - G - k) / (1 - k), (1 - B - k) / (1 - k), k].map((x) => Math.round(x * 100));
  }

  function format(rgb, fmt) {
    switch (fmt) {
      case 'RGB': return rgb.join(', ');
      case 'HSB': {
        const { h, s, v } = rgbToHsv(...rgb);
        return `${Math.round(h)}°, ${Math.round(s * 100)}%, ${Math.round(v * 100)}%`;
      }
      case 'CMYK': return toCmyk(rgb).join(', ');
      default: return toHex(rgb);
    }
  }

  /** Relative luminance-ish gray like CSS grayscale(1). */
  const gray = ([r, g, b]) => Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);

  return { clamp, hsvToRgb, rgbToHsv, rgbToLab, deltaE2000, accuracy, describeDeltaE, toHex, css, toCmyk, format, gray };
})();

if (typeof module !== 'undefined') module.exports = Color;

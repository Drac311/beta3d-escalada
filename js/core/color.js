// Utilidades de color: conversión sRGB → CIELAB / LCh y paletas de presas.
// Módulo puro (sin DOM) para poder testearlo en Node.

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const Xn = 0.95047, Yn = 1.0, Zn = 1.08883;
const EPS = 216 / 24389, KAPPA = 24389 / 27;
const f = (t) => (t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116);

/** sRGB (0-255) → [L, a, b] */
export function rgbToLab(r, g, b) {
  const R = LIN[r | 0], G = LIN[g | 0], B = LIN[b | 0];
  const X = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / Xn;
  const Y = (R * 0.2126729 + G * 0.7151522 + B * 0.072175) / Yn;
  const Z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / Zn;
  const fx = f(X), fy = f(Y), fz = f(Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** [L,a,b] → [L, C, h°] */
export function labToLch(L, a, b) {
  const C = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return [L, C, h];
}

export function rgbToLch(r, g, b) {
  const [L, a, bb] = rgbToLab(r, g, b);
  return labToLch(L, a, bb);
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

export function hueDist(h1, h2) {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Convierte un buffer RGBA en tres planos Float32 (L, C, h).
 * Se calcula una vez por foto y se reutiliza al cambiar color/tolerancia.
 */
export function rgbaToLchPlanes(data, n) {
  const L = new Float32Array(n), C = new Float32Array(n), H = new Float32Array(n);
  // caché por color cuantizado (5 bits por canal) para acelerar fotos grandes
  const cacheL = new Float32Array(32768).fill(-1), cacheC = new Float32Array(32768), cacheH = new Float32Array(32768);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = data[p], g = data[p + 1], b = data[p + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (cacheL[key] < 0) {
      const lch = rgbToLch((r & 0xf8) | 4, (g & 0xf8) | 4, (b & 0xf8) | 4);
      cacheL[key] = lch[0]; cacheC[key] = lch[1]; cacheH[key] = lch[2];
    }
    L[i] = cacheL[key]; C[i] = cacheC[key]; H[i] = cacheH[key];
  }
  return { L, C, H };
}

/** Paleta de colores habituales de presas en rocódromos. */
export const PRESETS = [
  { id: 'rojo', name: 'Rojo', hex: '#d7263d' },
  { id: 'naranja', name: 'Naranja', hex: '#f77f00' },
  { id: 'amarillo', name: 'Amarillo', hex: '#f5d000' },
  { id: 'lima', name: 'Lima', hex: '#9bd12e' },
  { id: 'verde', name: 'Verde', hex: '#1f9d55' },
  { id: 'turquesa', name: 'Turquesa', hex: '#12b5b0' },
  { id: 'azul', name: 'Azul', hex: '#1e63d6' },
  { id: 'morado', name: 'Morado', hex: '#7b3fbf' },
  { id: 'rosa', name: 'Rosa', hex: '#ec4fa0' },
  { id: 'blanco', name: 'Blanco', hex: '#f4f4f0' },
  { id: 'gris', name: 'Gris', hex: '#8a8d91' },
  { id: 'negro', name: 'Negro', hex: '#1b1b1d' },
].map((p) => {
  const rgb = hexToRgb(p.hex);
  const lch = rgbToLch(...rgb);
  return { ...p, rgb, lch };
});

/**
 * Construye una especificación de color a partir de una muestra RGB.
 * chromatic = true si el color tiene saturación suficiente para filtrar por tono.
 */
export function makeColorSpec(rgb, source = 'sample', presetId = null) {
  const lch = rgbToLch(...rgb);
  return {
    source,
    presetId,
    rgb: rgb.map((v) => Math.round(v)),
    hex: rgbToHex(...rgb),
    lch,
    chromatic: lch[1] >= 18,
  };
}

/**
 * Devuelve una función clasificadora (L,C,H) → bool según la especificación y tolerancia (0-100).
 */
export function makeClassifier(spec, tolerance = 40) {
  const t = Math.max(0, Math.min(100, tolerance));
  const [rL, rC, rH] = spec.lch;
  if (spec.chromatic) {
    const hueTol = 8 + t * 0.42; // 8° … 50°
    const minC = Math.max(9, rC * (0.62 - t * 0.0045)); // exige saturación parecida
    const minL = Math.max(4, rL - 48 - t * 0.2);
    const maxL = Math.min(99, rL + 30 + t * 0.15);
    return (L, C, H) => C >= minC && L >= minL && L <= maxL && hueDist(H, rH) <= hueTol * (C < rC * 0.5 ? 0.75 : 1);
  }
  // Acromáticos: blanco / gris / negro
  if (rL >= 75) {
    const minL = rL - (9 + t * 0.32);
    const maxC = 7 + t * 0.14;
    return (L, C) => L >= minL && C <= maxC;
  }
  if (rL <= 28) {
    const maxL = rL + 7 + t * 0.3;
    const maxC = 9 + t * 0.18;
    return (L, C) => L <= maxL && C <= maxC;
  }
  const dL = 5 + t * 0.24;
  const maxC = 6 + t * 0.12;
  return (L, C) => Math.abs(L - rL) <= dL && C <= maxC;
}

export function presetById(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

/** Nombre aproximado en español para un color muestreado (para la interfaz). */
export function describeColor(spec) {
  if (spec.presetId) return presetById(spec.presetId)?.name || 'Personalizado';
  let best = null, bestD = Infinity;
  for (const p of PRESETS) {
    const [L1, C1, H1] = spec.lch, [L2, C2, H2] = p.lch;
    const d = spec.chromatic && p.lch[1] >= 18
      ? hueDist(H1, H2) * 1.2 + Math.abs(C1 - C2) * 0.3 + Math.abs(L1 - L2) * 0.2
      : !spec.chromatic && p.lch[1] < 18
        ? Math.abs(L1 - L2)
        : 999;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best ? best.name : 'Personalizado';
}

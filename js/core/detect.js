// Detección de presas por color: clasificación LCh → morfología → componentes conexas.
// Módulo puro (sin DOM). Trabaja sobre una copia reducida de la foto.

import { rgbaToLchPlanes, makeClassifier, PRESETS, makeColorSpec } from './color.js';

/**
 * Prepara una foto para detección.
 * @param {{data:Uint8ClampedArray,width:number,height:number}} imageData copia reducida
 * @param {number} scale factor (resolución de trabajo / resolución original)
 */
export function prepareImage(imageData, scale = 1) {
  const { width: w, height: h, data } = imageData;
  const planes = rgbaToLchPlanes(data, w * h);
  return { w, h, data, planes, scale };
}

// ---------- morfología binaria (elemento estructurante cuadrado, separable) ----------
function passH(src, w, h, r, erode) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) count += src[row + x];
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - r), hi = Math.min(w - 1, x + r);
      const size = hi - lo + 1;
      out[row + x] = erode ? (count === size ? 1 : 0) : (count > 0 ? 1 : 0);
      // desplazar ventana
      const add = x + r + 1, rem = x - r;
      if (add < w) count += src[row + add];
      if (rem >= 0) count -= src[row + rem];
    }
  }
  return out;
}
function passV(src, w, h, r, erode) {
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) count += src[y * w + x];
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - r), hi = Math.min(h - 1, y + r);
      const size = hi - lo + 1;
      out[y * w + x] = erode ? (count === size ? 1 : 0) : (count > 0 ? 1 : 0);
      const add = y + r + 1, rem = y - r;
      if (add < h) count += src[add * w + x];
      if (rem >= 0) count -= src[rem * w + x];
    }
  }
  return out;
}
export const erode = (m, w, h, r) => (r <= 0 ? m : passV(passH(m, w, h, r, true), w, h, r, true));
export const dilate = (m, w, h, r) => (r <= 0 ? m : passV(passH(m, w, h, r, false), w, h, r, false));
export const open = (m, w, h, r) => dilate(erode(m, w, h, r), w, h, r);
export const close = (m, w, h, r) => erode(dilate(m, w, h, r), w, h, r);

// ---------- geometría 2D ----------
export function convexHull(pts) {
  if (pts.length <= 3) return pts.slice();
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

/** Remuestrea un polígono cerrado a n puntos equiespaciados en perímetro. */
export function resamplePolygon(poly, n = 24) {
  if (poly.length < 3) return poly.slice();
  const segs = [];
  let total = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push(len); total += len;
  }
  if (total === 0) return poly.slice(0, 1);
  const out = [];
  let seg = 0, acc = 0;
  for (let k = 0; k < n; k++) {
    const target = (k / n) * total;
    while (seg < segs.length - 1 && acc + segs[seg] < target) { acc += segs[seg]; seg++; }
    const a = poly[seg], b = poly[(seg + 1) % poly.length];
    const t = segs[seg] > 0 ? (target - acc) / segs[seg] : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

export function polygonArea(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

export function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---------- estadísticas de región ----------
function newStats() {
  return { area: 0, sx: 0, sy: 0, sxx: 0, syy: 0, sxy: 0, x0: 1e9, y0: 1e9, x1: -1, y1: -1, r: 0, g: 0, b: 0, boundary: [] };
}
function addPixel(s, x, y, data, i) {
  s.area++; s.sx += x; s.sy += y; s.sxx += x * x; s.syy += y * y; s.sxy += x * y;
  if (x < s.x0) s.x0 = x; if (x > s.x1) s.x1 = x; if (y < s.y0) s.y0 = y; if (y > s.y1) s.y1 = y;
  const p = i * 4; s.r += data[p]; s.g += data[p + 1]; s.b += data[p + 2];
}
function mergeStats(a, b) {
  a.area += b.area; a.sx += b.sx; a.sy += b.sy; a.sxx += b.sxx; a.syy += b.syy; a.sxy += b.sxy;
  a.x0 = Math.min(a.x0, b.x0); a.y0 = Math.min(a.y0, b.y0); a.x1 = Math.max(a.x1, b.x1); a.y1 = Math.max(a.y1, b.y1);
  a.r += b.r; a.g += b.g; a.b += b.b;
  a.boundary = a.boundary.concat(b.boundary);
  return a;
}

/** Convierte estadísticas (unidades de trabajo) en una presa (unidades de la foto original). */
function statsToHold(s, k) {
  const n = s.area;
  const cx = s.sx / n, cy = s.sy / n;
  const vxx = s.sxx / n - cx * cx, vyy = s.syy / n - cy * cy, vxy = s.sxy / n - cx * cy;
  const tr = vxx + vyy, det = vxx * vyy - vxy * vxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
  const angle = 0.5 * Math.atan2(2 * vxy, vxx - vyy);
  let hull = convexHull(s.boundary.length ? s.boundary : [[cx, cy]]);
  // expandir medio píxel hacia fuera (los píxeles de borde son centros)
  hull = hull.map(([x, y]) => {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
    return [x + (dx / d) * 0.5, y + (dy / d) * 0.5];
  });
  const contour = resamplePolygon(hull, 28).map(([x, y]) => [x * k, y * k]);
  return {
    x: cx * k,
    y: cy * k,
    area: n * k * k,
    r: Math.sqrt(n / Math.PI) * k, // radio equivalente
    bbox: [s.x0 * k, s.y0 * k, (s.x1 + 1) * k, (s.y1 + 1) * k],
    axes: { major: 2 * Math.sqrt(l1) * k, minor: 2 * Math.sqrt(l2) * k, angle },
    color: [Math.round(s.r / n), Math.round(s.g / n), Math.round(s.b / n)],
    contour,
    fill: n / Math.max(1, (s.x1 - s.x0 + 1) * (s.y1 - s.y0 + 1)),
  };
}

/** Etiquetado de componentes conexas (8-vecindad). */
function components(mask, w, h, data) {
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  const comps = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start] >= 0) continue;
    const id = comps.length;
    const s = newStats();
    let sp = 0;
    stack[sp++] = start; labels[start] = id;
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % w, y = (i - x) / w;
      addPixel(s, x, y, data, i);
      let border = false;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) { border = true; continue; }
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= w) { border = true; continue; }
          const j = yy * w + xx;
          if (!mask[j]) { if (!dx || !dy) border = true; continue; }
          if (labels[j] < 0) { labels[j] = id; stack[sp++] = j; }
        }
      }
      if (border) s.boundary.push([x, y]);
    }
    comps.push(s);
  }
  return { comps, labels };
}

/**
 * Detecta las presas del color indicado.
 * @returns {{holds:Array, mask:Uint8Array, w:number, h:number, rawCount:number, warning?:string}}
 */
export function detectHolds(prep, spec, opts = {}) {
  const { w, h, data, planes, scale } = prep;
  const n = w * h;
  const k = 1 / scale;
  const tolerance = opts.tolerance ?? 40;
  const cls = makeClassifier(spec, tolerance);
  const { L, C, H } = planes;
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) raw[i] = cls(L[i], C[i], H[i]) ? 1 : 0;

  const minDim = Math.min(w, h);
  const rOpen = Math.max(1, Math.round(minDim / 520));
  const rClose = Math.max(1, Math.round(minDim / 260));
  let m = open(raw, w, h, rOpen);
  m = close(m, w, h, rClose);

  const { comps, labels } = components(m, w, h, data);
  const minArea = Math.max(10, n * (opts.minAreaFrac ?? 0.00003));
  const maxArea = n * (opts.maxAreaFrac ?? 0.06);

  // Fusionar fragmentos muy próximos (brillos, agujeros del tornillo, sombras internas)
  const cand = comps.map((s, i) => ({ s, i, alive: s.area >= Math.max(4, minArea * 0.25) }));
  const gap = Math.max(2, Math.round(minDim * 0.006));
  const alive = cand.filter((c) => c.alive);
  const parent = alive.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let a = 0; a < alive.length; a++) {
    const A = alive[a].s;
    const da = Math.max(A.x1 - A.x0, A.y1 - A.y0);
    for (let b = a + 1; b < alive.length; b++) {
      const B = alive[b].s;
      const gx = Math.max(0, Math.max(A.x0, B.x0) - Math.min(A.x1, B.x1));
      const gy = Math.max(0, Math.max(A.y0, B.y0) - Math.min(A.y1, B.y1));
      if (gx > gap || gy > gap) continue;
      const db = Math.max(B.x1 - B.x0, B.y1 - B.y0);
      // sólo fusionar si uno es pequeño respecto al otro (fragmento) o están casi tocándose
      if (gx + gy <= gap * 0.6 || Math.min(A.area, B.area) < Math.max(A.area, B.area) * 0.18 || Math.min(da, db) < gap * 2) {
        parent[find(a)] = find(b);
      }
    }
  }
  const groups = new Map();
  alive.forEach((c, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(c);
  });

  const accepted = new Uint8Array(comps.length);
  const holds = [];
  for (const members of groups.values()) {
    const s = members.reduce((acc, c) => (acc ? mergeStats(acc, { ...c.s, boundary: c.s.boundary }) : { ...c.s, boundary: c.s.boundary.slice() }), null);
    if (s.area < minArea || s.area > maxArea) continue;
    const hold = statsToHold(s, k);
    if (hold.axes.minor < 1.6 * k) continue; // líneas finas (cinta, cantos)
    if (hold.fill < 0.18) continue; // formas muy huecas o alargadas
    const elong = hold.axes.major / Math.max(1e-6, hold.axes.minor);
    if (elong > 9) continue;
    members.forEach((c) => (accepted[c.i] = 1));
    holds.push(hold);
  }

  // Máscara para visualización: 1 = píxel del color, 2 = pertenece a una presa aceptada
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (raw[i]) mask[i] = 1;
    const l = labels[i];
    if (l >= 0 && accepted[l]) mask[i] = 2;
  }

  holds.sort((a, b) => b.y - a.y || a.x - b.x);
  const out = { holds, mask, w, h, rawCount: comps.length };
  if (holds.length > 120) out.warning = 'many';
  if (holds.length === 0) out.warning = 'none';
  return out;
}

/**
 * Crecimiento de región desde un punto (herramienta "añadir presa").
 * Devuelve una presa o null si la región se desborda o es diminuta.
 */
export function growRegion(prep, px, py, opts = {}) {
  const { w, h, data, planes, scale } = prep;
  const k = 1 / scale;
  const sx = Math.round(px * scale), sy = Math.round(py * scale);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;
  const { L, C, H } = planes;
  const lab = (i) => {
    const hr = (H[i] * Math.PI) / 180;
    return [L[i], C[i] * Math.cos(hr), C[i] * Math.sin(hr)];
  };
  // color semilla = media 5x5
  let mL = 0, ma = 0, mb = 0, cnt = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const x = sx + dx, y = sy + dy;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const v = lab(y * w + x); mL += v[0]; ma += v[1]; mb += v[2]; cnt++;
  }
  mL /= cnt; ma /= cnt; mb /= cnt;
  const thr = 10 + (opts.tolerance ?? 40) * 0.22;
  const maxArea = w * h * 0.05;
  const visited = new Uint8Array(w * h);
  const stack = [sy * w + sx];
  visited[sy * w + sx] = 1;
  const region = [];
  while (stack.length) {
    const i = stack.pop();
    const v = lab(i);
    const d = Math.sqrt(((v[0] - mL) * 0.6) ** 2 + (v[1] - ma) ** 2 + (v[2] - mb) ** 2);
    if (d > thr) continue;
    region.push(i);
    if (region.length > maxArea) return null;
    const x = i % w, y = (i - x) / w;
    if (x > 0 && !visited[i - 1]) { visited[i - 1] = 1; stack.push(i - 1); }
    if (x < w - 1 && !visited[i + 1]) { visited[i + 1] = 1; stack.push(i + 1); }
    if (y > 0 && !visited[i - w]) { visited[i - w] = 1; stack.push(i - w); }
    if (y < h - 1 && !visited[i + w]) { visited[i + w] = 1; stack.push(i + w); }
  }
  if (region.length < 12) return null;
  let m = new Uint8Array(w * h);
  for (const i of region) m[i] = 1;
  m = close(m, w, h, 1);
  const { comps } = components(m, w, h, data);
  if (!comps.length) return null;
  const s = comps.reduce((a, b) => (b.area > a.area ? b : a));
  return statsToHold(s, k);
}

/** Presa circular por defecto (cuando no se puede segmentar). */
export function circleHold(x, y, r, color = [200, 200, 200]) {
  const contour = [];
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    contour.push([x + Math.cos(a) * r, y + Math.sin(a) * r]);
  }
  return {
    x, y, area: Math.PI * r * r, r,
    bbox: [x - r, y - r, x + r, y + r],
    axes: { major: 2 * r, minor: 2 * r, angle: 0 },
    color, contour, fill: 0.78,
  };
}

/** Reduce una imagen preparada a la mitad (o factor f) para cálculos rápidos. */
export function downsamplePrep(prep, f = 2) {
  const w = Math.floor(prep.w / f), h = Math.floor(prep.h / f);
  const n = w * h;
  const data = new Uint8ClampedArray(n * 4);
  const L = new Float32Array(n), C = new Float32Array(n), H = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = y * w + x, i = y * f * prep.w + x * f;
    L[j] = prep.planes.L[i]; C[j] = prep.planes.C[i]; H[j] = prep.planes.H[i];
    data[j * 4] = prep.data[i * 4]; data[j * 4 + 1] = prep.data[i * 4 + 1]; data[j * 4 + 2] = prep.data[i * 4 + 2]; data[j * 4 + 3] = 255;
  }
  return { w, h, data, planes: { L, C, H }, scale: prep.scale / f };
}

/**
 * Puntos de referencia multicolor para alinear fotos: presas de todos los colores habituales,
 * etiquetadas por color. Mucho más robusto que alinear sólo con las presas del bloque.
 */
export function detectKeypoints(prep) {
  const small = prep.w > 700 ? downsamplePrep(prep, 2) : prep;
  const out = [];
  for (const p of PRESETS) {
    if (p.id === 'gris' || p.id === 'blanco') continue; // suelen confundirse con la pared
    const spec = makeColorSpec(p.rgb, 'preset', p.id);
    const det = detectHolds(small, spec, { tolerance: 30, minAreaFrac: 0.00006 });
    if (det.holds.length > 60) continue; // color dominante (probablemente la pared o un volumen)
    for (const h of det.holds) out.push({ x: h.x, y: h.y, r: h.r, area: h.area, label: p.id });
  }
  return out;
}

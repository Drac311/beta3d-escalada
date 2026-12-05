// Escaneo corporal a partir de 4 fotos (frente, espalda, perfil izquierdo y derecho).
// Módulo puro (sin DOM): segmentación de la persona respecto al fondo, puntos clave por plantilla
// ajustada a la silueta, medidas antropométricas y colores de piel, pelo y ropa.

import { rgbToLab } from '../core/color.js';
import { open, close } from '../core/detect.js';

export const VIEWS = ['front', 'back', 'left', 'right'];
export const VIEW_NAMES = { front: 'Frente', back: 'Espalda', left: 'Perfil izquierdo', right: 'Perfil derecho' };
export const POINTS_FB = ['headTop', 'nose', 'shL', 'shR', 'elL', 'elR', 'wrL', 'wrR', 'hipL', 'hipR', 'knL', 'knR', 'anL', 'anR', 'feet'];
export const POINTS_SIDE = ['headTop', 'nose', 'sh', 'hip', 'kn', 'an', 'heel', 'toe'];
export const POINT_NAMES = {
  headTop: 'Coronilla', nose: 'Nariz', shL: 'Hombro izq.', shR: 'Hombro der.', elL: 'Codo izq.', elR: 'Codo der.',
  wrL: 'Muñeca izq.', wrR: 'Muñeca der.', hipL: 'Cadera izq.', hipR: 'Cadera der.', knL: 'Rodilla izq.', knR: 'Rodilla der.',
  anL: 'Tobillo izq.', anR: 'Tobillo der.', feet: 'Suelo (pies)', sh: 'Hombro', hip: 'Cadera', kn: 'Rodilla', an: 'Tobillo', heel: 'Talón', toe: 'Punta del pie',
};
export const pointsFor = (view) => (view === 'front' || view === 'back' ? POINTS_FB : POINTS_SIDE);

// ---------------------------------------------------------------------------
// Segmentación por modelo de fondo (para fondos lisos / pared)
// ---------------------------------------------------------------------------
function kmeans(points, k, iters = 12) {
  const centers = [];
  for (let i = 0; i < k; i++) centers.push(points[Math.floor((i + 0.5) * points.length / k)].slice());
  const assign = new Int32Array(points.length);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < points.length; i++) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < k; c++) {
        const d = (points[i][0] - centers[c][0]) ** 2 + (points[i][1] - centers[c][1]) ** 2 + (points[i][2] - centers[c][2]) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      assign[i] = best;
    }
    const sum = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < points.length; i++) { const s = sum[assign[i]]; s[0] += points[i][0]; s[1] += points[i][1]; s[2] += points[i][2]; s[3]++; }
    for (let c = 0; c < k; c++) if (sum[c][3]) centers[c] = [sum[c][0] / sum[c][3], sum[c][1] / sum[c][3], sum[c][2] / sum[c][3]];
  }
  return centers;
}

function otsu(values, bins = 128, max) {
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.floor((v / max) * bins))]++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 0;
  for (let i = 0; i < bins; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = i; }
  }
  return ((thr + 0.5) / bins) * max;
}

/** Máscara de la persona (Uint8Array, 1 = persona). */
export function segmentPerson({ data, width: w, height: h }) {
  const n = w * h;
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const [L, a, b] = rgbToLab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    lab[i * 3] = L * 0.65; lab[i * 3 + 1] = a; lab[i * 3 + 2] = b;
  }
  // muestras de fondo: bandas superior y laterales
  const samples = [];
  const bx = Math.max(2, Math.round(w * 0.07)), by = Math.max(2, Math.round(h * 0.05));
  const step = Math.max(1, Math.round(Math.sqrt((w * by + h * bx * 2) / 3000)));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    if (y < by || x < bx || x >= w - bx) { const i = y * w + x; samples.push([lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]]); }
  }
  const centers = kmeans(samples, Math.min(5, samples.length));
  const dist = new Float32Array(n);
  let maxD = 0;
  for (let i = 0; i < n; i++) {
    let bd = Infinity;
    for (const c of centers) {
      const d = (lab[i * 3] - c[0]) ** 2 + (lab[i * 3 + 1] - c[1]) ** 2 + (lab[i * 3 + 2] - c[2]) ** 2;
      if (d < bd) bd = d;
    }
    dist[i] = Math.sqrt(bd);
    if (dist[i] > maxD) maxD = dist[i];
  }
  const sub = [];
  for (let i = 0; i < n; i += 7) sub.push(dist[i]);
  const thr = Math.max(9, Math.min(40, otsu(sub, 128, maxD || 1) * 0.8));
  let m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = dist[i] > thr ? 1 : 0;
  const r = Math.max(1, Math.round(Math.min(w, h) / 220));
  m = open(m, w, h, r);
  m = close(m, w, h, r * 3);
  m = largestCentralComponent(m, w, h);
  m = fillHoles(m, w, h);
  return m;
}

function largestCentralComponent(m, w, h) {
  const labels = new Int32Array(w * h).fill(-1);
  const stack = new Int32Array(w * h);
  let best = -1, bestScore = -1, id = 0;
  const sizes = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || labels[s] >= 0) continue;
    let sp = 0, size = 0, cx = 0;
    stack[sp++] = s; labels[s] = id;
    while (sp) {
      const i = stack[--sp]; size++;
      const x = i % w; cx += x;
      const y = (i - x) / w;
      if (x > 0 && m[i - 1] && labels[i - 1] < 0) { labels[i - 1] = id; stack[sp++] = i - 1; }
      if (x < w - 1 && m[i + 1] && labels[i + 1] < 0) { labels[i + 1] = id; stack[sp++] = i + 1; }
      if (y > 0 && m[i - w] && labels[i - w] < 0) { labels[i - w] = id; stack[sp++] = i - w; }
      if (y < h - 1 && m[i + w] && labels[i + w] < 0) { labels[i + w] = id; stack[sp++] = i + w; }
    }
    const centrality = 1 - Math.abs(cx / size / w - 0.5) * 1.2;
    const score = size * Math.max(0.2, centrality);
    sizes.push(size);
    if (score > bestScore) { bestScore = score; best = id; }
    id++;
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = labels[i] === best ? 1 : 0;
  return out;
}

function fillHoles(m, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = [];
  const push = (i) => { if (!m[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i - x) / w;
    if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (y > 0) push(i - w); if (y < h - 1) push(i + w);
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = m[i] || !outside[i] ? 1 : 0;
  return out;
}

// ---------------------------------------------------------------------------
// Utilidades sobre la máscara
// ---------------------------------------------------------------------------
export function maskBBox(m, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

/** Tramos (runs) de máscara en una fila. */
function rowRuns(m, w, y) {
  const runs = [];
  let start = -1;
  const row = Math.round(y) * w;
  for (let x = 0; x <= w; x++) {
    const on = x < w && m[row + x];
    if (on && start < 0) start = x;
    if (!on && start >= 0) { runs.push([start, x - 1]); start = -1; }
  }
  return runs;
}

/** Ancho (px) del tramo de máscara que contiene x en la fila y (o el más cercano). */
export function widthAt(m, w, h, y, x) {
  if (y < 0 || y >= h) return 0;
  const runs = rowRuns(m, w, y);
  if (!runs.length) return 0;
  let best = runs[0], bd = Infinity;
  for (const r of runs) {
    const d = x >= r[0] && x <= r[1] ? 0 : Math.min(Math.abs(x - r[0]), Math.abs(x - r[1]));
    if (d < bd) { bd = d; best = r; }
  }
  return best[1] - best[0] + 1;
}

/** Ancho perpendicular a un segmento (para brazos), en px. */
export function widthAcross(m, w, h, a, b) {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  let dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const px = -dy / L, py = dx / L;
  const inside = (t) => { const x = Math.round(mx + px * t), y = Math.round(my + py * t); return x >= 0 && y >= 0 && x < w && y < h && m[y * w + x]; };
  if (!inside(0)) return 0;
  let t1 = 0, t2 = 0;
  while (inside(t1 + 1) && t1 < L * 2) t1++;
  while (inside(t2 - 1) && t2 > -L * 2) t2--;
  return t1 - t2 + 1;
}

// ---------------------------------------------------------------------------
// Puntos clave por plantilla ajustada a la silueta
// ---------------------------------------------------------------------------
export function landmarksFromMask(view, m, w, h) {
  const bb = maskBBox(m, w, h);
  if (!bb) return null;
  const top = bb.y0, bot = bb.y1, Hp = bot - top;
  const Y = (f) => top + Hp * f;
  const runsAt = (f) => rowRuns(m, w, Y(f));
  // centro del cuerpo: tramo más ancho a la altura del pecho
  const chestRuns = runsAt(0.3);
  const torso = chestRuns.reduce((a, r) => (r[1] - r[0] > a[1] - a[0] ? r : a), chestRuns[0] || [bb.x0, bb.x1]);
  const cx = (torso[0] + torso[1]) / 2;
  const pts = {};
  pts.headTop = [cx, top];
  pts.nose = [cx, Y(0.065)];
  if (view === 'front' || view === 'back') {
    // front: la izquierda de la persona queda a la derecha de la imagen; back: al revés
    const s = view === 'front' ? 1 : -1;
    const shRun = runsAt(0.19).reduce((a, r) => (r[0] <= cx && r[1] >= cx ? r : a), torso);
    const shHalf = Math.max(((shRun[1] - shRun[0]) / 2) - Hp * 0.028, Hp * 0.085);
    pts.shL = [cx + s * shHalf, Y(0.19)];
    pts.shR = [cx - s * shHalf, Y(0.19)];
    const armAt = (f, side) => {
      const runs = runsAt(f);
      const outer = runs.filter((r) => (side > 0 ? r[0] > cx + Hp * 0.06 : r[1] < cx - Hp * 0.06));
      if (outer.length) {
        const r = side > 0 ? outer[outer.length - 1] : outer[0];
        return (r[0] + r[1]) / 2;
      }
      const body = runs.reduce((a, r) => (r[0] <= cx && r[1] >= cx ? r : a), runs[0] || [cx, cx]);
      return side > 0 ? body[1] - Hp * 0.02 : body[0] + Hp * 0.02;
    };
    pts.elL = [armAt(0.37, s), Y(0.37)];
    pts.elR = [armAt(0.37, -s), Y(0.37)];
    pts.wrL = [armAt(0.5, s), Y(0.5)];
    pts.wrR = [armAt(0.5, -s), Y(0.5)];
    const hipRun = runsAt(0.5).reduce((a, r) => (r[0] <= cx && r[1] >= cx ? r : a), torso);
    const hipHalf = Math.max((hipRun[1] - hipRun[0]) * 0.22, Hp * 0.045);
    pts.hipL = [cx + s * hipHalf, Y(0.47)];
    pts.hipR = [cx - s * hipHalf, Y(0.47)];
    const legAt = (f, side) => {
      const runs = runsAt(f).filter((r) => r[1] - r[0] > Hp * 0.015);
      const cands = runs.filter((r) => (side > 0 ? (r[0] + r[1]) / 2 >= cx : (r[0] + r[1]) / 2 < cx));
      if (cands.length) { const r = cands.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a)); return (r[0] + r[1]) / 2; }
      return cx + side * hipHalf;
    };
    pts.knL = [legAt(0.715, s), Y(0.715)];
    pts.knR = [legAt(0.715, -s), Y(0.715)];
    pts.anL = [legAt(0.955, s), Y(0.955)];
    pts.anR = [legAt(0.955, -s), Y(0.955)];
    pts.feet = [cx, bot];
  } else {
    const bodyX = (f) => {
      const runs = runsAt(f);
      const r = runs.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a), runs[0] || [cx, cx]);
      return (r[0] + r[1]) / 2;
    };
    pts.sh = [bodyX(0.2), Y(0.19)];
    pts.hip = [bodyX(0.48), Y(0.47)];
    pts.kn = [bodyX(0.715), Y(0.715)];
    pts.an = [bodyX(0.955), Y(0.955)];
    // pie: extremos del tramo inferior
    const footRun = runsAt(0.99).reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a), runsAt(0.99)[0] || [cx - 10, cx + 10]);
    const facingRight = view === 'right'; // perfil derecho: la persona mira hacia la derecha de la imagen
    pts.heel = [facingRight ? footRun[0] : footRun[1], Y(0.99)];
    pts.toe = [facingRight ? footRun[1] : footRun[0], Y(0.99)];
  }
  return pts;
}

/** Convierte los 33 puntos de MediaPipe Pose (normalizados) a nuestros puntos. */
export function landmarksFromMediaPipe(view, lm, w, h, mask) {
  const P = (i) => [lm[i].x * w, lm[i].y * h];
  const vis = (i) => lm[i].visibility ?? 1;
  const pts = {};
  // coronilla: punto más alto de la máscara sobre la nariz (o estimado)
  const nose = P(0);
  let headTop = null;
  if (mask) {
    const x = Math.round(nose[0]);
    for (let y = 0; y < nose[1]; y++) {
      let hit = false;
      for (let dx = -3; dx <= 3; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && mask[y * w + xx]) hit = true; }
      if (hit) { headTop = [nose[0], y]; break; }
    }
  }
  const ankleY = Math.max(P(27)[1], P(28)[1]);
  if (!headTop) headTop = [nose[0], nose[1] - (ankleY - nose[1]) * 0.075];
  const feetY = Math.max(P(29)[1], P(30)[1], P(31)[1], P(32)[1]);
  if (view === 'front' || view === 'back') {
    Object.assign(pts, {
      headTop, nose,
      shL: P(11), shR: P(12), elL: P(13), elR: P(14), wrL: P(15), wrR: P(16),
      hipL: P(23), hipR: P(24), knL: P(25), knR: P(26), anL: P(27), anR: P(28),
      feet: [(P(29)[0] + P(30)[0]) / 2, feetY],
    });
  } else {
    // en perfil usamos el lado más visible
    const L = vis(11) + vis(23) + vis(25) >= vis(12) + vis(24) + vis(26);
    const idx = L ? { sh: 11, hip: 23, kn: 25, an: 27, heel: 29, toe: 31 } : { sh: 12, hip: 24, kn: 26, an: 28, heel: 30, toe: 32 };
    Object.assign(pts, { headTop, nose });
    for (const [k, i] of Object.entries(idx)) pts[k] = P(i);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Medidas
// ---------------------------------------------------------------------------
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const avg = (arr) => { const v = arr.filter((x) => Number.isFinite(x) && x > 0); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const clampR = (v, a, b, def) => (Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : def);

function viewHeightPx(view, p) {
  const bottom = view === 'front' || view === 'back' ? p.feet[1] : Math.max(p.heel[1], p.toe[1]);
  return bottom - p.headTop[1];
}

/**
 * Calcula el avatar a partir de las vistas.
 * views: {front?, back?, left?, right?} → {w, h, points, mask?}
 */
export function computeBody(views, heightM) {
  const H = heightM;
  const fb = ['front', 'back'].filter((v) => views[v]?.points);
  const sides = ['left', 'right'].filter((v) => views[v]?.points);
  const lengths = { shoulderW: [], hipW: [], upper: [], fore: [], thigh: [], shank: [], torso: [], headR: [], foot: [] };
  const widths = { chest: [], waist: [], hips: [], thigh: [], calf: [], upperArm: [], forearm: [], neck: [], head: [] };
  const depths = { chest: [], waist: [], hips: [], thigh: [], calf: [], head: [] };
  for (const v of fb) {
    const { points: p, mask, w, h } = views[v];
    const k = H / viewHeightPx(v, p);
    lengths.shoulderW.push(d2(p.shL, p.shR) * k);
    lengths.hipW.push(d2(p.hipL, p.hipR) * k);
    lengths.upper.push(d2(p.shL, p.elL) * k, d2(p.shR, p.elR) * k);
    lengths.fore.push(d2(p.elL, p.wrL) * k, d2(p.elR, p.wrR) * k);
    lengths.thigh.push(d2(p.hipL, p.knL) * k, d2(p.hipR, p.knR) * k);
    lengths.shank.push(d2(p.knL, p.anL) * k, d2(p.knR, p.anR) * k);
    lengths.torso.push(d2(mid(p.shL, p.shR), mid(p.hipL, p.hipR)) * k);
    lengths.headR.push((p.nose[1] - p.headTop[1]) * 1.05 * k);
    if (mask) {
      const sh = mid(p.shL, p.shR), hp = mid(p.hipL, p.hipR);
      const at = (pt) => widthAt(mask, w, h, pt[1], pt[0]) * k;
      widths.chest.push(at(lerp2(sh, hp, 0.28)));
      widths.waist.push(at(lerp2(sh, hp, 0.68)));
      widths.hips.push(at(lerp2(hp, mid(p.knL, p.knR), 0.06)));
      widths.thigh.push(at(lerp2(p.hipL, p.knL, 0.3)), at(lerp2(p.hipR, p.knR, 0.3)));
      widths.calf.push(at(lerp2(p.knL, p.anL, 0.32)), at(lerp2(p.knR, p.anR, 0.32)));
      widths.upperArm.push(widthAcross(mask, w, h, p.shL, p.elL) * k, widthAcross(mask, w, h, p.shR, p.elR) * k);
      widths.forearm.push(widthAcross(mask, w, h, p.elL, p.wrL) * k, widthAcross(mask, w, h, p.elR, p.wrR) * k);
      widths.neck.push(at(lerp2(p.nose, sh, 0.72)));
      widths.head.push(at(lerp2(p.headTop, p.nose, 0.8)));
    }
  }
  for (const v of sides) {
    const { points: p, mask, w, h } = views[v];
    const k = H / viewHeightPx(v, p);
    lengths.foot.push(d2(p.heel, p.toe) * k);
    if (!fb.length) {
      lengths.thigh.push(d2(p.hip, p.kn) * k);
      lengths.shank.push(d2(p.kn, p.an) * k);
      lengths.torso.push(d2(p.sh, p.hip) * k);
    }
    if (mask) {
      const at = (pt) => widthAt(mask, w, h, pt[1], pt[0]) * k;
      depths.chest.push(at(lerp2(p.sh, p.hip, 0.28)));
      depths.waist.push(at(lerp2(p.sh, p.hip, 0.68)));
      depths.hips.push(at(lerp2(p.hip, p.kn, 0.06)));
      depths.thigh.push(at(lerp2(p.hip, p.kn, 0.3)));
      depths.calf.push(at(lerp2(p.kn, p.an, 0.32)));
      depths.head.push(at(lerp2(p.headTop, p.nose, 0.85)));
    }
  }
  const m = {
    shoulderW: clampR(avg(lengths.shoulderW), 0.15 * H, 0.28 * H, 0.2 * H),
    hipW: clampR(avg(lengths.hipW), 0.075 * H, 0.16 * H, 0.1 * H),
    upper: clampR(avg(lengths.upper), 0.14 * H, 0.24 * H, 0.186 * H),
    fore: clampR(avg(lengths.fore), 0.11 * H, 0.19 * H, 0.146 * H),
    thigh: clampR(avg(lengths.thigh), 0.19 * H, 0.29 * H, 0.245 * H),
    shank: clampR(avg(lengths.shank), 0.19 * H, 0.29 * H, 0.246 * H),
    torso: clampR(avg(lengths.torso), 0.23 * H, 0.35 * H, 0.288 * H),
    headR: clampR(avg(lengths.headR), 0.05 * H, 0.08 * H, 0.064 * H),
    foot: clampR(avg(lengths.foot), 0.12 * H, 0.18 * H, 0.152 * H),
  };
  m.hand = m.fore * 0.74;
  // MediaPipe sitúa las caderas algo más abiertas que la articulación
  const sw = m.shoulderW;
  const W = (key, a, b, def) => clampR(avg(widths[key]), a, b, def);
  const D = (key, a, b, def) => clampR(avg(depths[key]), a, b, def);
  const shape = {
    chestW: W('chest', sw * 0.75, sw * 1.35, sw * 1.0),
    waistW: W('waist', sw * 0.55, sw * 1.3, sw * 0.82),
    hipsW: W('hips', sw * 0.65, sw * 1.4, sw * 0.95),
    thighW: W('thigh', 0.05 * H, 0.13 * H, 0.085 * H),
    calfW: W('calf', 0.035 * H, 0.09 * H, 0.06 * H),
    upperArmW: W('upperArm', 0.035 * H, 0.085 * H, 0.055 * H),
    forearmW: W('forearm', 0.028 * H, 0.07 * H, 0.045 * H),
    neckW: W('neck', 0.035 * H, 0.08 * H, 0.06 * H),
    headW: W('head', 0.07 * H, 0.12 * H, 0.09 * H),
  };
  Object.assign(shape, {
    chestD: D('chest', shape.chestW * 0.45, shape.chestW * 0.95, shape.chestW * 0.62),
    waistD: D('waist', shape.waistW * 0.45, shape.waistW * 1.1, shape.waistW * 0.7),
    hipsD: D('hips', shape.hipsW * 0.45, shape.hipsW * 0.95, shape.hipsW * 0.68),
    thighD: D('thigh', shape.thighW * 0.75, shape.thighW * 1.5, shape.thighW * 1.05),
    calfD: D('calf', shape.calfW * 0.8, shape.calfW * 1.6, shape.calfW * 1.1),
    headD: D('head', shape.headW * 1.0, shape.headW * 1.45, shape.headW * 1.18),
  });
  const span = m.shoulderW + 2 * (m.upper + m.fore + m.hand);
  return { measured: m, shape, span, ape: Math.round((span - H) * 100) };
}

// ---------------------------------------------------------------------------
// Colores
// ---------------------------------------------------------------------------
function sampleRegion(img, mask, cx, cy, rx, ry) {
  const { data, width: w, height: h } = img;
  const R = [], G = [], B = [];
  for (let y = Math.max(0, Math.round(cy - ry)); y <= Math.min(h - 1, Math.round(cy + ry)); y++) {
    for (let x = Math.max(0, Math.round(cx - rx)); x <= Math.min(w - 1, Math.round(cx + rx)); x++) {
      const i = y * w + x;
      if (mask && !mask[i]) continue;
      R.push(data[i * 4]); G.push(data[i * 4 + 1]); B.push(data[i * 4 + 2]);
    }
  }
  if (R.length < 4) return null;
  const med = (a) => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
  return [med(R), med(G), med(B)];
}
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const labDist = (a, b) => { const A = rgbToLab(...a), B = rgbToLab(...b); return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]); };

export function computeColors(views) {
  const f = views.front, b = views.back;
  const src = f || b;
  const out = { skin: '#d9a98a', hair: '#2a2420', top: '#2f7cf6', bottom: '#2b313c', shoes: '#1b1f27', sleeves: 'short', legs: 'long' };
  if (!src?.image) return out;
  const p = src.points, img = src.image, mask = src.mask;
  const Hp = viewHeightPx(src === f ? 'front' : 'back', p);
  const r = Hp * 0.018;
  const sh = mid(p.shL, p.shR), hp = mid(p.hipL, p.hipR);
  // piel: mejillas/boca (por debajo de la nariz, lejos del pelo)
  let skin = f ? sampleRegion(f.image, f.mask, f.points.nose[0], f.points.nose[1] + Hp * 0.018, r * 1.1, r * 0.8) : null;
  const top = sampleRegion(img, mask, lerp2(sh, hp, 0.35)[0], lerp2(sh, hp, 0.35)[1], Math.abs(p.shL[0] - p.shR[0]) * 0.22, Hp * 0.05);
  const bottom = sampleRegion(img, mask, ...lerp2(hp, mid(p.knL, p.knR), 0.3), Math.abs(p.hipL[0] - p.hipR[0]) * 0.6 + r, Hp * 0.04);
  const shoes = sampleRegion(img, mask, (p.anL[0] + p.anR[0]) / 2, (p.anL[1] + p.feet[1]) / 2, Math.abs(p.anL[0] - p.anR[0]) * 0.7 + r, Math.max(2, (p.feet[1] - p.anL[1]) * 0.45));
  const upperArm = sampleRegion(img, mask, ...lerp2(p.shL, p.elL, 0.6), r * 0.6, r * 0.6) || sampleRegion(img, mask, ...lerp2(p.shR, p.elR, 0.6), r * 0.6, r * 0.6);
  const forearm = sampleRegion(img, mask, ...lerp2(p.elL, p.wrL, 0.55), r * 0.5, r * 0.5) || sampleRegion(img, mask, ...lerp2(p.elR, p.wrR, 0.55), r * 0.5, r * 0.5);
  const shin = sampleRegion(img, mask, ...lerp2(p.knL, p.anL, 0.45), r * 0.6, r * 0.6) || sampleRegion(img, mask, ...lerp2(p.knR, p.anR, 0.45), r * 0.6, r * 0.6);
  let hair = null;
  if (b?.image) hair = sampleRegion(b.image, b.mask, b.points.headTop[0], b.points.headTop[1] + Hp * 0.04, Hp * 0.025, Hp * 0.025);
  if (!hair && f?.image) hair = sampleRegion(f.image, f.mask, f.points.headTop[0], f.points.headTop[1] + Hp * 0.012, Hp * 0.02, Hp * 0.01);
  // si la "piel" de la cara coincide con el pelo (flequillo, gorra…), usar el antebrazo
  if ((!skin || (hair && labDist(skin, hair) < 14)) && forearm && (!top || labDist(forearm, top) > 18)) skin = forearm;
  if (skin) out.skin = hex(skin);
  if (hair) out.hair = hex(hair);
  if (top) out.top = hex(top);
  if (bottom) out.bottom = hex(bottom);
  if (shoes) out.shoes = hex(shoes);
  if (skin) {
    const near = (c) => c && labDist(c, skin) < 16;
    out.sleeves = near(upperArm) ? 'none' : near(forearm) ? 'short' : 'long';
    out.legs = near(shin) ? 'short' : 'long';
  }
  return out;
}

// Cuerpo del escalador: medidas antropométricas, puntos de contacto, solver de postura e IK.
import { add, sub, mul, madd, dot, cross, len, norm, lerp, dist, clamp } from './vec.js';

export const LIMBS = ['lh', 'rh', 'lf', 'rf'];

/**
 * Medidas (m) a partir de la altura y el índice de simio (envergadura − altura, en cm).
 * Proporciones de Drillis & Contini.
 */
export function bodyDims(height = 1.75, apeCm = 0, measured = null) {
  const H = clamp(height, 1.2, 2.2);
  const span = H + clamp(apeCm, -20, 25) / 100;
  const shoulderW = 0.2 * H;
  const armTotal = (span - shoulderW) / 2; // hombro → punta de dedos
  const upper = armTotal * 0.4227, fore = armTotal * 0.3318, hand = armTotal * 0.2455;
  const d = {
    H, span, shoulderW, armTotal, upper, fore, hand,
    torso: 0.288 * H,
    hipW: 0.1 * H,
    thigh: 0.245 * H, shank: 0.246 * H,
    ankleH: 0.039 * H, foot: 0.152 * H,
    neck: 0.055 * H, headR: 0.064 * H,
    pelvisDrop: 0.02 * H,
  };
  // medidas reales del avatar (si existen y son plausibles)
  if (measured) {
    const lim = { shoulderW: [0.13, 0.3], hipW: [0.06, 0.18], upper: [0.13, 0.25], fore: [0.1, 0.2], hand: [0.07, 0.14], torso: [0.22, 0.36], thigh: [0.18, 0.3], shank: [0.18, 0.3], foot: [0.11, 0.19], neck: [0.03, 0.09], headR: [0.045, 0.085] };
    for (const [k, [a, b]] of Object.entries(lim)) {
      const v = measured[k];
      if (Number.isFinite(v) && v / H >= a && v / H <= b) d[k] = v;
    }
    d.armTotal = d.upper + d.fore + d.hand;
    d.span = d.shoulderW + 2 * d.armTotal;
    d.custom = true;
  }
  d.armReach = d.upper + d.fore; // hombro → muñeca
  d.legReach = d.thigh + d.shank; // cadera → tobillo
  d.ape = Math.round((d.span - H) * 100);
  return d;
}

/** Posición 3D del centro (superficie exterior) de una presa. */
export function holdCenter(h, wall) {
  return wall.point(h.u, h.v, h.depth * 0.55);
}

/** Objetivo de muñeca para agarrar una presa. */
export function handTarget(h, wall, dims) {
  const n = wall.normal(h.v), up = wall.up(h.v);
  const g = madd(madd(wall.point(h.u, h.v, h.depth * 0.5), up, h.size * 0.32), n, 0.012);
  const grip = dims.hand * 0.55;
  return { grip: g, ik: madd(madd(g, up, -grip * 0.8), n, grip * 0.55) };
}

/** Objetivo de tobillo para pisar una presa (o una adherencia si depth = 0). */
export function footTarget(h, wall, dims) {
  const n = wall.normal(h.v), up = wall.up(h.v);
  const toe = madd(madd(wall.point(h.u, h.v, h.depth * 0.55), up, h.size * 0.28), n, 0.01);
  const ik = madd(madd(toe, n, dims.foot * 0.7), up, dims.ankleH * 1.15);
  return { toe, ik };
}

function torsoFrame(P, handsMid, wall, wp) {
  const wallUp = wp.up;
  const toHands = handsMid ? norm(sub(handsMid, P)) : wallUp;
  const up = norm(lerp(wallUp, toHands, 0.55));
  const fwd = mul(wp.n, -1);
  let right = cross(fwd, up);
  const rl = len(right);
  right = rl > 1e-6 ? mul(right, 1 / rl) : [1, 0, 0];
  return { up, right };
}

/**
 * Evalúa coste y gradiente de una posición de cadera P.
 * ctx: {hands:[ik|null, ik|null], feet:[ik|null, ik|null], dims, wall, handsMid, feetMid}
 */
function evalPose(P, ctx, wantGrad = true) {
  const { dims, wall } = ctx;
  const wp = wall.project(P);
  const { up, right } = torsoFrame(P, ctx.handsMid, wall, wp);
  const chest = madd(P, up, dims.torso);
  const S = [madd(chest, right, -dims.shoulderW / 2), madd(chest, right, dims.shoulderW / 2)];
  const J = [madd(madd(P, right, -dims.hipW / 2), up, -dims.pelvisDrop), madd(madd(P, right, dims.hipW / 2), up, -dims.pelvisDrop)];
  let c = 0, soft = 0, maxOver = 0;
  const g = [0, 0, 0];
  const K = 600;
  const Ra = dims.armReach * 0.985, Rl = dims.legReach * 0.985;
  const ext = [0, 0, 0, 0];
  // lo: extensión mínima cómoda, hi: máxima cómoda; wLo/wHi pesos fuera de la banda
  const term = (root, target, R, lo, hi, wLo, wHi, idx) => {
    const d = sub(root, target);
    const e = len(d) || 1e-6;
    ext[idx] = e / R;
    const over = e - R;
    if (over > 0) {
      c += K * over * over;
      if (over > maxOver) maxOver = over;
      if (wantGrad) { const s = (2 * K * over) / e; g[0] += s * d[0]; g[1] += s * d[1]; g[2] += s * d[2]; }
    }
    const r = e / R;
    let x = 0, w = 0;
    if (r > hi) { x = r - hi; w = wHi; } else if (r < lo) { x = r - lo; w = wLo; }
    if (w) {
      const sc = w * x * x;
      c += sc; soft += sc;
      if (wantGrad) { const s = (2 * w * x) / R / e; g[0] += s * d[0]; g[1] += s * d[1]; g[2] += s * d[2]; }
    }
  };
  // brazos: preferimos estirados (ahorro de fuerza) pero sin bloquear al límite
  for (let i = 0; i < 2; i++) if (ctx.hands[i]) term(S[i], ctx.hands[i], Ra, 0.82, 0.95, 1.6, 3, i);
  // piernas: flexionadas en una banda cómoda
  for (let i = 0; i < 2; i++) if (ctx.feet[i]) term(J[i], ctx.feet[i], Rl, 0.42, 0.86, 2.5, 7, 2 + i);

  // distancia a la pared (cadera y pecho)
  const d0 = ctx.hipWall ?? 0.24;
  const dw = wp.d;
  const xw = dw - d0;
  c += 3 * xw * xw; soft += 3 * xw * xw;
  if (wantGrad) { g[0] += 6 * xw * wp.n[0]; g[1] += 6 * xw * wp.n[1]; g[2] += 6 * xw * wp.n[2]; }
  const minHip = 0.13;
  if (dw < minHip) {
    const o = minHip - dw;
    c += K * o * o; if (o > maxOver) maxOver = Math.max(maxOver, o - 0.02);
    if (wantGrad) { g[0] -= 2 * K * o * wp.n[0]; g[1] -= 2 * K * o * wp.n[1]; g[2] -= 2 * K * o * wp.n[2]; }
  }
  const cp = wall.project(chest);
  const minChest = 0.12;
  if (cp.d < minChest) {
    const o = minChest - cp.d;
    c += K * o * o; if (o > maxOver) maxOver = Math.max(maxOver, o - 0.02);
    if (wantGrad) { g[0] -= 2 * K * o * cp.n[0]; g[1] -= 2 * K * o * cp.n[1]; g[2] -= 2 * K * o * cp.n[2]; }
  }

  // equilibrio lateral: el centro de masas sobre los pies (menos importante en desplome)
  const steep = clamp((ctx.angle ?? 0) / 45, 0, 1);
  const fx = [];
  for (let i = 0; i < 2; i++) if (ctx.feet[i]) fx.push(ctx.feet[i][0]);
  const hx = [];
  for (let i = 0; i < 2; i++) if (ctx.hands[i]) hx.push(ctx.hands[i][0]);
  if (fx.length) {
    const tx = fx.reduce((a, b) => a + b, 0) / fx.length;
    const wB = (fx.length === 1 ? 2.2 : 3.2) * (1 - steep * 0.55);
    const bx = P[0] - tx;
    c += wB * bx * bx; soft += wB * bx * bx;
    if (wantGrad) g[0] += 2 * wB * bx;
  }
  if (hx.length) {
    const tx = hx.reduce((a, b) => a + b, 0) / hx.length;
    const wH = 0.6 + steep * 1.2;
    const bx = P[0] - tx;
    c += wH * bx * bx; soft += wH * bx * bx;
    if (wantGrad) g[0] += 2 * wH * bx;
  }

  // cadera por debajo de las manos y no por debajo de los pies
  if (ctx.handsMaxY != null) {
    const o = P[1] - (ctx.handsMaxY - 0.3);
    if (o > 0) { c += 10 * o * o; soft += 10 * o * o; if (wantGrad) g[1] += 20 * o; }
  }
  if (ctx.feetMinY != null) {
    const o = ctx.feetMinY + 0.02 - P[1];
    if (o > 0) { c += 14 * o * o; soft += 14 * o * o; if (wantGrad) g[1] -= 28 * o; }
  }
  // continuidad temporal con la postura anterior (no cuenta como esfuerzo)
  if (ctx.anchor) {
    const w = ctx.anchorW ?? 1.5;
    const d = sub(P, ctx.anchor);
    c += w * dot(d, d);
    if (wantGrad) { g[0] += 2 * w * d[0]; g[1] += 2 * w * d[1]; g[2] += 2 * w * d[2]; }
  }
  return { c, g, soft, maxOver, ext, up, right, chest, S, J, wp };
}

/**
 * Busca la posición de cadera que mejor satisface los apoyos.
 * contacts: {lh, rh, lf, rf} con objetivos IK (o null si la extremidad está libre).
 */
export function solvePose(contacts, wall, dims, opts = {}) {
  const hands = [contacts.lh, contacts.rh];
  const feet = [contacts.lf, contacts.rf];
  const hs = hands.filter(Boolean), fs = feet.filter(Boolean);
  const handsMid = hs.length ? mul(hs.reduce((a, b) => add(a, b), [0, 0, 0]), 1 / hs.length) : null;
  const feetMid = fs.length ? mul(fs.reduce((a, b) => add(a, b), [0, 0, 0]), 1 / fs.length) : null;
  const ctx = {
    hands, feet, dims, wall, handsMid, feetMid,
    handsMaxY: hs.length ? Math.max(...hs.map((h) => h[1])) : null,
    feetMinY: fs.length ? Math.min(...fs.map((f) => f[1])) : null,
    hipWall: opts.hipWall,
    angle: wall.cfg?.angle ?? 0,
    anchor: opts.anchor || null,
    anchorW: opts.anchorW,
  };
  let P;
  if (opts.init) P = opts.init.slice();
  else if (handsMid && feetMid) {
    P = lerp(feetMid, handsMid, 0.42);
  } else if (handsMid) {
    P = madd(handsMid, [0, -1, 0], dims.armReach + dims.torso * 0.9);
  } else P = feetMid ? madd(feetMid, [0, 1, 0], dims.legReach * 0.7) : [0, 1, 0.3];
  // colocar delante del muro
  {
    const wp = wall.project(P);
    P = madd(P, wp.n, 0.26 - wp.d);
  }
  let r = evalPose(P, ctx);
  let step = opts.step ?? 0.06;
  const iters = opts.iters ?? 40;
  for (let it = 0; it < iters && step > 2e-4; it++) {
    const gl = len(r.g);
    if (gl < 1e-7) break;
    const dir = mul(r.g, -1 / gl);
    const Pn = madd(P, dir, step);
    const rn = evalPose(Pn, ctx);
    if (rn.c < r.c) { P = Pn; r = rn; step *= 1.25; } else step *= 0.45;
  }
  return {
    P,
    up: r.up,
    right: r.right,
    chest: r.chest,
    shoulders: r.S,
    hips: r.J,
    cost: r.c,
    strain: r.soft,
    maxOver: r.maxOver,
    ext: r.ext,
    feasible: r.maxOver <= (opts.tolerance ?? 0.018),
  };
}

/**
 * IK analítica de dos huesos.
 * @returns {{mid:number[], end:number[], reached:boolean}}
 */
export function twoBoneIK(root, target, a, b, pole) {
  const d = sub(target, root);
  let L = len(d);
  const dir = L > 1e-6 ? mul(d, 1 / L) : [0, -1, 0];
  const maxR = a + b - 1e-4, minR = Math.abs(a - b) + 1e-3;
  const reached = L <= maxR;
  L = clamp(L, minR, maxR);
  const cosA = clamp((a * a + L * L - b * b) / (2 * a * L), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  let pn = sub(pole, mul(dir, dot(pole, dir)));
  const pl = len(pn);
  if (pl < 1e-6) {
    pn = Math.abs(dir[1]) < 0.9 ? norm(cross(dir, [0, 1, 0])) : norm(cross(dir, [1, 0, 0]));
  } else pn = mul(pn, 1 / pl);
  const mid = madd(madd(root, dir, a * cosA), pn, a * sinA);
  const end = madd(root, dir, L);
  return { mid, end, reached };
}

/** ¿Existe una posición intermedia de hombro desde la que se alcanzan a la vez la presa vieja y la nueva? */
export function staticReach(S0, S1, oldT, newT, R) {
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    const S = [S0[0] + (S1[0] - S0[0]) * t, S0[1] + (S1[1] - S0[1]) * t, S0[2] + (S1[2] - S0[2]) * t];
    if (dist(S, oldT) <= R * 1.04 && dist(S, newT) <= R * 1.04) return true;
  }
  return false;
}

export { dist };

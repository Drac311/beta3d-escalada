// Planificador de beta v2.
// Busca con A* ponderado una secuencia de movimientos desde el suelo (o colgado) hasta el top.
// Estados: (MI, MD, PI, PD) → índice de punto de apoyo, -1 = extremidad libre.
// Tipos de transición:
//   · estático       — una extremidad se mueve y el resto aguanta
//   · lanzamiento    — una mano, sin posición intermedia alcanzable (punto muerto)
//   · salto (dino)   — las dos manos sueltan a la vez
//   · pies fuera     — al atrapar, los pies se quedan colgando
//   · campus         — mover mano sin pies (sólo avanzado y en desplome)
//   · salida saltando— la salida no se alcanza de pie desde la colchoneta
// Cada estado se valida con el solver de postura (alcance real del escalador).

import { Wall } from './wall.js';
import { bodyDims, handTarget, footTarget, holdCenter, solvePose, staticReach } from './body.js';
export { staticReach };
import { dist, madd, lerp } from './vec.js';
import { describeStep } from './techniques.js';

export const PAD_H = 0.32; // altura de la colchoneta (m)

export const LEVELS = {
  iniciacion: { name: 'Iniciación', launch: 0.1, double: false, cut: false, campus: false, comfy: 0.25, jump: 0.2 },
  intermedio: { name: 'Intermedio', launch: 0.27, double: true, cut: true, campus: false, comfy: 0.27, jump: 0.3 },
  avanzado: { name: 'Avanzado', launch: 0.42, double: true, cut: true, campus: true, comfy: 0.29, jump: 0.4 },
};
export const STYLES = {
  estatico: { name: 'Estático', dyn: 4.5, dbl: 12, cut: 6, campus: 7 },
  natural: { name: 'Natural', dyn: 2.2, dbl: 6.5, cut: 3.2, campus: 4.2 },
  dinamico: { name: 'Dinámico', dyn: 0.6, dbl: 1.6, cut: 1.5, campus: 2.4 },
};

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) {
    const a = this.a; a.push(x);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

/** v a lo largo del muro correspondiente a una altura vertical y. */
function vAtHeight(wall, y) {
  let lo = 0, hi = 20;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (wall.heightAt(m) < y) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

/**
 * @param {{holds:Array, wall:Object, climber:{height:number, ape:number, measured?:Object},
 *   type?:string, feetMode?:string, level?:string, style?:string, previous?:Array,
 *   maxExpansions?:number, groundStart?:boolean}} input
 */
export function planBeta(input) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const wall = new Wall(input.wall);
  const dims = bodyDims(input.climber?.height ?? 1.75, input.climber?.ape ?? 0, input.climber?.measured);
  const type = input.type === 'traverse' ? 'traverse' : 'boulder';
  const level = LEVELS[input.level] || LEVELS.intermedio;
  const style = STYLES[input.style] || STYLES.natural;
  const angle = input.wall?.angle ?? 0;
  const steep = angle >= 15;
  const maxLaunch = level.launch * dims.H;
  const holds = input.holds.filter((h) => h.role !== 'off');
  if (holds.length < 2) return fail('Marca al menos dos presas (salida y top) para calcular el beta.');

  // ---------- puntos de apoyo ----------
  const spots = [];
  const mkSpot = (h, kind = 'hold') => {
    const smear = kind === 'smear', ground = kind === 'ground';
    const s = {
      i: spots.length, hold: h, id: h.id, u: h.u, v: h.v, size: h.size || 0,
      smear, ground,
      canHand: kind === 'hold' && h.role !== 'foot',
      canFoot: kind !== 'hold' || h.role !== 'top',
      center: ground ? h.center : holdCenter(h, wall),
      hand: kind === 'hold' ? handTarget(h, wall, dims) : null,
      foot: ground ? h.foot : footTarget(h, wall, dims),
    };
    spots.push(s);
    return s;
  };
  holds.forEach((h) => mkSpot(h));
  const realSpots = spots.slice();

  let starts = spots.filter((s) => s.hold.role === 'start');
  let tops = spots.filter((s) => s.hold.role === 'top');
  const handSpotsAll = spots.filter((s) => s.canHand);
  if (!starts.length) {
    const c = handSpotsAll.filter((s) => s.v >= 0.5).sort((a, b) => a.v - b.v);
    if (c.length) starts = [c[0]];
  }
  if (!tops.length) {
    const hs = handSpotsAll.filter((s) => !starts.includes(s));
    if (type === 'boulder') tops = hs.sort((a, b) => b.v - a.v).slice(0, 1);
    else {
      const su = starts.reduce((a, s) => a + s.u, 0) / Math.max(1, starts.length);
      tops = hs.sort((a, b) => Math.abs(b.u - su) - Math.abs(a.u - su)).slice(0, 1);
    }
  }
  if (!starts.length || !tops.length) return fail('No se han encontrado presas de salida o de final. Márcalas en el editor.');
  starts = starts.slice().sort((a, b) => a.u - b.u);
  if (starts.length > 2) {
    let best = null;
    for (let i = 0; i < starts.length; i++) for (let j = i + 1; j < starts.length; j++) {
      const sc = starts[i].v + starts[j].v + dist(starts[i].center, starts[j].center) * 0.5;
      if (!best || sc < best.sc) best = { sc, a: starts[i], b: starts[j] };
    }
    starts = [best.a, best.b].sort((a, b) => a.u - b.u);
  }
  const topSet = new Set(tops.map((s) => s.i));
  const topCenter = tops.map((s) => s.center).reduce((a, c) => [a[0] + c[0] / tops.length, a[1] + c[1] / tops.length, a[2] + c[2] / tops.length], [0, 0, 0]);
  const startU = starts.reduce((a, s) => a + s.u, 0) / starts.length;
  const dirSign = type === 'traverse' ? Math.sign(tops[0].u - startU) || 1 : 0;

  // ---------- suelo (colchoneta) ----------
  const groundStart = input.groundStart !== false;
  const vPad = vAtHeight(wall, PAD_H);
  const padZ = wall.point(0, vPad)[2];
  const mkGround = (u, name) => {
    const toe = [u, PAD_H + 0.012, padZ + 0.16];
    const ik = [u, PAD_H + dims.ankleH + 0.01, toe[2] + dims.foot * 0.7];
    return mkSpot({ id: name, u, v: 0, size: 0, depth: 0, role: 'ground', center: toe, foot: { toe, ik } }, 'ground');
  };
  const GL = groundStart ? mkGround(startU - dims.hipW * 0.7, 'suelo-izq') : null;
  const GR = groundStart ? mkGround(startU + dims.hipW * 0.7, 'suelo-der') : null;
  const isGround = (i) => i >= 0 && spots[i].ground;

  // ---------- adherencias ----------
  const addSmears = (dense) => {
    const us = realSpots.map((s) => s.u), vs = realSpots.map((s) => s.v);
    const u0 = Math.min(...us) - 0.35, u1 = Math.max(...us) + 0.35;
    const vTop = Math.max(...vs) - 0.55, v0 = 0.25;
    let step = dense ? 0.3 : 0.38;
    const count = () => Math.ceil((u1 - u0) / step) * Math.ceil(Math.max(0.01, vTop - v0) / step);
    while (count() > 70) step *= 1.12;
    for (let v = v0; v <= vTop; v += step) for (let u = u0; u <= u1; u += step) {
      if (realSpots.some((s) => Math.hypot(s.u - u, s.v - v) < 0.14)) continue;
      if (spots.some((s) => s.smear && Math.hypot(s.u - u, s.v - v) < step * 0.5)) continue;
      mkSpot({ id: `smear-${spots.length}`, u, v, size: 0, depth: 0, role: 'smear', num: null }, 'smear');
    }
  };
  let usedSmears = false;
  if (input.feetMode === 'free') { addSmears(true); usedSmears = true; }

  // ---------- poses (memo) ----------
  const memo = new Map();
  const keyOf = (s) => s.join(',');
  const contactsOf = (s) => ({
    lh: s[0] >= 0 ? spots[s[0]].hand.ik : null,
    rh: s[1] >= 0 ? spots[s[1]].hand.ik : null,
    lf: s[2] >= 0 ? spots[s[2]].foot.ik : null,
    rf: s[3] >= 0 ? spots[s[3]].foot.ik : null,
  });
  const hipWall = 0.2 + Math.max(0, angle) * 0.002;
  const poseOf = (s) => {
    const k = keyOf(s);
    if (memo.has(k)) return memo.get(k);
    const p = solvePose(contactsOf(s), wall, dims, { iters: 32, hipWall });
    const r = p.feasible ? p : null;
    memo.set(k, r);
    return r;
  };
  /** Postura de pie en la colchoneta sin manos (antes de una salida saltando). */
  const standingPose = () => {
    const mid = lerp(GL.foot.ik, GR.foot.ik, 0.5);
    const P = [mid[0], PAD_H + dims.legReach * 0.97 + dims.ankleH, mid[2] + 0.02];
    const up = [0, 1, 0], right = [1, 0, 0];
    const chest = madd(P, up, dims.torso);
    return {
      P, up, right, chest, cost: 0, strain: 0, ext: [0.5, 0.5, 0.95, 0.95], feasible: true,
      shoulders: [madd(chest, right, -dims.shoulderW / 2), madd(chest, right, dims.shoulderW / 2)],
      hips: [madd(P, right, -dims.hipW / 2), madd(P, right, dims.hipW / 2)],
    };
  };

  const progress = (s) => (type === 'boulder' ? s.v : dirSign * s.u);
  const heuristic = (st) => {
    if (st[0] < 0 || st[1] < 0) return 30;
    const a = spots[st[0]].center, b = spots[st[1]].center;
    return ((dist(a, topCenter) + dist(b, topCenter)) / (dims.armTotal * 0.95)) * 1.8;
  };
  const isGoal = (st) => topSet.has(st[0]) && topSet.has(st[1]);
  const prevMoves = new Set((input.previous || []).map((m) => `${m.limb}:${m.toId}`));
  const comfyHand = level.comfy * dims.H, comfyFoot = 0.3 * dims.H;

  // ---------- estado inicial ----------
  const startHands = () => [starts[0].i, (starts[1] || starts[0]).i];
  const bestFeetFor = (lh, rh, allowFree = true) => {
    const handV = Math.min(spots[lh].v, spots[rh].v);
    const feetC = spots.filter((s) => s.canFoot && !s.ground && s.i !== lh && s.i !== rh && s.v <= handV - 0.3);
    const opts = [...(allowFree ? [-1] : []), ...feetC.map((s) => s.i)];
    let best = null;
    for (const lf of opts) for (const rf of opts) {
      if (lf === -1 && rf === -1) continue;
      if (lf >= 0 && rf >= 0 && lf === rf && spots[lf].smear) continue;
      const st = [lh, rh, lf, rf];
      const p = poseOf(st);
      if (!p) continue;
      let c = p.strain * 1.5;
      if (lf === -1 || rf === -1) c += 1.2;
      if (lf >= 0 && rf >= 0 && lf === rf) c += 0.6;
      if (lf >= 0 && spots[lf].smear) c += 0.5;
      if (rf >= 0 && spots[rf].smear) c += 0.5;
      if (lf >= 0 && rf >= 0 && spots[lf].u > spots[rf].u + 0.08) c += 1.0;
      if (!best || c < best.c) best = { c, st, p };
    }
    return best;
  };

  let root = null, startKind = 'hanging';
  const buildRoot = () => {
    const [lh, rh] = startHands();
    if (groundStart) {
      const st = [lh, rh, GL.i, GR.i];
      const p = poseOf(st);
      if (p) { startKind = 'ground'; return { s: st, g: 0, pose: p, kind: 'start' }; }
      // ¿salida saltando? (sólo si la salida está más alta de lo alcanzable de pie)
      const standReach = PAD_H + dims.legReach + dims.ankleH + dims.torso + dims.armReach + dims.hand * 0.4;
      const handsY = Math.min(spots[lh].center[1], spots[rh].center[1]);
      if (handsY > standReach - 0.25) {
        startKind = 'jump';
        return { s: [-1, -1, GL.i, GR.i], g: 0, pose: standingPose(), kind: 'start' };
      }
    }
    const b = bestFeetFor(lh, rh);
    if (b) { startKind = 'hanging'; return { s: b.st, g: 0, pose: b.p, kind: 'start' }; }
    const st = [lh, rh, -1, -1];
    const p = solvePose(contactsOf(st), wall, dims, { iters: 40, hipWall });
    if (p.feasible) { startKind = 'hanging'; return { s: st, g: 3, pose: p, kind: 'start' }; }
    return null;
  };
  root = buildRoot();
  if (!root && !usedSmears) { addSmears(false); usedSmears = true; memo.clear(); root = buildRoot(); }
  if (!root) return fail('Las presas de salida no son alcanzables con estas medidas. Revisa la escala del muro (altura visible) o la altura del escalador.');

  // ---------- generación de movimientos ----------
  function successors(node) {
    const out = [];
    const [lh, rh, lf, rf] = node.s;
    const P0 = node.pose.P;
    const feetFree = lf < 0 && rf < 0;
    const onGround = isGround(lf) || isGround(rf);
    const feetOnHolds = (lf >= 0 && !isGround(lf)) || (rf >= 0 && !isGround(rf));

    // salida saltando desde la colchoneta
    if (lh < 0 && rh < 0) {
      const [sl, sr] = startHands();
      const cand = [];
      const b = bestFeetFor(sl, sr);
      if (b) cand.push({ st: b.st, p: b.p });
      const free = [sl, sr, -1, -1];
      const pf = poseOf(free) || (() => { const p = solvePose(contactsOf(free), wall, dims, { iters: 40, hipWall }); return p.feasible ? p : null; })();
      if (pf) cand.push({ st: free, p: pf });
      for (const c of cand) {
        const travel = dist(P0, c.p.P);
        if (travel > level.jump * dims.H + 0.45) continue;
        out.push({ st: c.st, p: c.p, kind: 'jumpstart', moved: [0, 1].concat(c.st[2] !== lf ? [2] : [], c.st[3] !== rf ? [3] : []), cost: 1.5 + travel * 0.8 + c.p.strain * 2 });
      }
      return out;
    }

    const handsMinProg = Math.min(progress(spots[lh]), progress(spots[rh]));
    const handsMaxProg = Math.max(progress(spots[lh]), progress(spots[rh]));
    const handsMaxV = Math.max(spots[lh].v, spots[rh].v);
    const feetMaxV = Math.max(lf >= 0 && !isGround(lf) ? spots[lf].v : -9, rf >= 0 && !isGround(rf) ? spots[rf].v : -9);

    // --- una mano ---
    if (!onGround) {
      for (let limb = 0; limb < 2; limb++) {
        const cur = node.s[limb], other = node.s[1 - limb];
        for (const sp of spots) {
          if (!sp.canHand || sp.i === cur) continue;
          if (sp.i === lf || sp.i === rf) continue;
          if (progress(sp) < handsMinProg - 0.35) continue;
          if (sp.v < feetMaxV + 0.25) continue;
          if (dist(sp.center, spots[other].center) > dims.span * 0.95) continue;
          if (dist(sp.center, spots[cur].center) > dims.armTotal * 2.6) continue;
          const st = node.s.slice(); st[limb] = sp.i;
          let p = poseOf(st);
          let kind = 'static', cut = false;
          if (p) {
            if (sp.i !== other && !staticReach(node.pose.shoulders[limb], p.shoulders[limb], spots[cur].hand.ik, sp.hand.ik, dims.armReach)) {
              if (dist(P0, p.P) > maxLaunch) continue;
              kind = feetFree ? 'campus' : 'deadpoint';
            } else if (feetFree) kind = 'campus';
          } else {
            // ¿atrapando con los pies fuera?
            if (!level.cut || feetFree) continue;
            const stc = [st[0], st[1], -1, -1];
            p = poseOf(stc);
            if (!p || dist(P0, p.P) > maxLaunch * 1.1) continue;
            st[2] = -1; st[3] = -1; kind = 'deadpoint'; cut = true;
          }
          if (kind === 'campus' && !(level.campus && steep)) continue;
          out.push({ st, p, kind, cut, moved: [limb].concat(cut ? [2, 3].filter((l) => node.s[l] >= 0) : []), limb, from: cur, to: sp.i });
        }
      }
    }

    // --- salto con las dos manos (dino) ---
    if (!onGround && level.double && feetOnHolds) {
      const cands = [];
      const hs = spots.filter((s) => s.canHand && s.i !== lf && s.i !== rf && progress(s) > handsMaxProg + 0.05);
      for (let a = 0; a < hs.length; a++) for (let b = a; b < hs.length; b++) {
        const A = hs[a].u <= hs[b].u ? hs[a] : hs[b], B = A === hs[a] ? hs[b] : hs[a];
        if (dist(A.center, B.center) > dims.span * 0.8) continue;
        const gain = Math.min(progress(A), progress(B)) - handsMaxProg;
        if (gain < 0.3) continue;
        const reachEst = dist(lerp(A.center, B.center, 0.5), lerp(spots[lh].center, spots[rh].center, 0.5));
        if (reachEst > dims.armReach * 1.2 + maxLaunch * 1.4) continue;
        cands.push({ A, B, gain, reachEst });
      }
      cands.sort((x, y) => y.gain - x.gain || x.reachEst - y.reachEst);
      for (const c of cands.slice(0, 10)) {
        let st = [c.A.i, c.B.i, lf, rf];
        let p = poseOf(st), cut = false;
        if (!p && level.cut) { st = [c.A.i, c.B.i, -1, -1]; p = poseOf(st); cut = true; }
        if (!p) continue;
        if (dist(P0, p.P) > maxLaunch * 1.25) continue;
        out.push({ st, p, kind: 'dyno', cut, moved: [0, 1].concat(cut ? [2, 3].filter((l) => node.s[l] >= 0) : []), limb: 0, from: lh, to: c.A.i });
      }
    }

    // --- pies ---
    const hipU = P0[0];
    for (let limb = 2; limb < 4; limb++) {
      const cur = node.s[limb], other = node.s[5 - limb];
      const choices = [-1];
      const curC = cur >= 0 && !isGround(cur) ? spots[cur] : null;
      const smearC = [];
      for (const sp of spots) {
        if (!sp.canFoot || sp.ground) continue;
        if (Math.abs(sp.u - hipU) > dims.legReach * 1.15) continue;
        if (sp.smear) {
          const ref = curC || (isGround(cur) ? { u: spots[cur].u, v: 0 } : null) || (other >= 0 && !isGround(other) ? spots[other] : { u: hipU, v: Math.max(0, Math.min(spots[lh].v, spots[rh].v) - 1.0) });
          const dd = Math.hypot(sp.u - ref.u, sp.v - ref.v);
          if (dd > 0.75 || sp.v < ref.v - 0.15) continue;
          smearC.push([dd + Math.abs(sp.u - hipU) * 0.5 - (sp.v - ref.v) * 0.3, sp.i]);
        } else choices.push(sp.i);
      }
      smearC.sort((a, b) => a[0] - b[0]);
      for (const [, i] of smearC.slice(0, 7)) choices.push(i);
      for (const to of choices) {
        if (to === cur) continue;
        if (to === -1) { if (other < 0 || isGround(other) && isGround(cur)) continue; }
        else {
          const sp = spots[to];
          if (sp.i === lh || sp.i === rh) continue;
          if (sp.v > handsMaxV - 0.4) continue;
          if (to === other && sp.smear) continue;
          const ref = cur >= 0 ? spots[cur].center : spots[lh].center;
          if (dist(sp.center, ref) > dims.legReach * 1.8) continue;
        }
        const st = node.s.slice(); st[limb] = to;
        const p = poseOf(st);
        if (!p) continue;
        out.push({ st, p, kind: 'foot', moved: [limb], limb, from: cur, to });
      }
    }
    return out;
  }

  function moveCost(node, m) {
    if (m.cost != null) return m.cost;
    const p = m.p;
    const [lh, rh] = node.s;
    const [nlh, nrh, nlf, nrf] = m.st;
    let cost = m.limb < 2 ? 0.7 : 0.95;
    if (m.kind === 'foot' || m.kind === 'static') if (node.move && node.move.limb === m.limb && node.move.kind !== 'dyno') cost += 0.8;
    let mvDist;
    if (m.kind === 'dyno') mvDist = dist(lerp(spots[lh].center, spots[rh].center, 0.5), lerp(spots[nlh].center, spots[nrh].center, 0.5));
    else {
      const fromC = m.from >= 0 ? spots[m.from].center : node.pose.P;
      const toC = m.to >= 0 ? spots[m.to].center : p.P;
      mvDist = dist(fromC, toC);
    }
    const comfy = m.limb < 2 ? comfyHand : comfyFoot;
    const longMv = Math.max(0, mvDist - comfy);
    const hipMove = dist(node.pose.P, p.P);
    cost += 0.35 * mvDist + (m.limb < 2 ? 10 : 5) * longMv * longMv * (m.kind === 'dyno' || m.kind === 'deadpoint' ? 0.35 : 1) + 2.2 * p.strain + 1.2 * hipMove * (m.kind === 'dyno' ? 0.4 : 1);
    cost += 0.7 * ((nlf < 0 ? 1 : 0) + (nrf < 0 ? 1 : 0)) * (m.kind === 'campus' ? 0.4 : 1);
    if (m.kind === 'deadpoint') cost += style.dyn;
    if (m.kind === 'dyno') cost += style.dbl - Math.min(1.2, mvDist * 0.6);
    if (m.kind === 'campus') cost += style.campus;
    if (m.cut) cost += style.cut;
    // cruces
    if (m.limb < 2 && m.kind !== 'dyno') {
      const crossedH = spots[nlh].u > spots[nrh].u + 0.08;
      const wasCrossedH = lh >= 0 && rh >= 0 && spots[lh].u > spots[rh].u + 0.08;
      if (crossedH && !wasCrossedH) cost += 1.5 + 8 * (spots[nlh].u - spots[nrh].u);
      if (nlh === nrh && !topSet.has(nlh)) cost += 1.2;
    }
    if (nlf >= 0 && nrf >= 0 && !isGround(nlf) && !isGround(nrf) && spots[nlf].u > spots[nrf].u + 0.1) cost += 0.8;
    if (m.kind === 'foot') {
      if (m.to === -1) cost += 1.4;
      else {
        if (spots[m.to].smear) cost += 0.55;
        if (nlf === nrf) cost += 1.0;
      }
    }
    if (prevMoves.size && m.to >= 0 && spots[m.to] && prevMoves.has(`${m.limb}:${spots[m.to].id}`)) cost += 1.4;
    return cost;
  }

  // ---------- búsqueda ----------
  const runSearch = (maxExp) => {
    const open = new Heap();
    const bestG = new Map();
    const r = { ...root, f: heuristic(root.s), parent: null, move: null };
    open.push(r);
    bestG.set(keyOf(r.s), r.g);
    let expansions = 0, closest = r;
    const W = input.feetMode === 'free' ? 2.1 : 1.6;
    while (open.size && expansions < maxExp) {
      const node = open.pop();
      const k = keyOf(node.s);
      if ((bestG.get(k) ?? Infinity) < node.g - 1e-9) continue;
      if (isGoal(node.s)) return { node, expansions, done: true };
      expansions++;
      if (heuristic(node.s) < heuristic(closest.s)) closest = node;
      for (const m of successors(node)) {
        const k2 = keyOf(m.st);
        const g2 = node.g + moveCost(node, m);
        if ((bestG.get(k2) ?? Infinity) <= g2) continue;
        bestG.set(k2, g2);
        open.push({ s: m.st, g: g2, f: g2 + W * heuristic(m.st), parent: node, move: m, pose: m.p });
      }
    }
    return { node: closest, expansions, done: false };
  };

  const maxExp = input.maxExpansions ?? (input.feetMode === 'free' ? 14000 : 9000);
  let res = runSearch(maxExp);
  if (!res.done && !usedSmears) {
    addSmears(false); usedSmears = true; memo.clear();
    const r2root = buildRoot();
    if (r2root) { root = r2root; const r2 = runSearch(maxExp); if (r2.done || heuristic(r2.node.s) < heuristic(res.node.s)) res = r2; }
  }

  // ---------- reconstrucción ----------
  const chain = [];
  for (let n = res.node; n; n = n.parent) chain.push(n);
  chain.reverse();

  const poses = [];
  let prevP = null;
  for (const n of chain) {
    if (n.s[0] < 0) { poses.push(n.pose); prevP = n.pose.P; continue; }
    const p = solvePose(contactsOf(n.s), wall, dims, { iters: 90, hipWall, init: prevP || n.pose.P, anchor: prevP, anchorW: 0.8, step: 0.04 });
    const best = p.feasible ? p : solvePose(contactsOf(n.s), wall, dims, { iters: 90, hipWall, init: n.pose.P });
    poses.push(best.feasible ? best : n.pose);
    prevP = poses[poses.length - 1].P;
  }

  const ctx = { spots, dims, wall, topSet, type, angle, PAD_H, startKind };
  const steps = chain.map((n, idx) => describeStep(ctx, chain, idx, poses));
  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    ok: res.done,
    partial: !res.done,
    message: res.done
      ? null
      : 'No se ha encontrado una secuencia completa hasta el top. Se muestra el mejor beta parcial: revisa las presas marcadas, la escala, prueba "pies libres" o sube el nivel.',
    steps,
    spots: spots.map((s) => ({ id: s.id, u: s.u, v: s.v, size: s.size, smear: s.smear, ground: s.ground, center: s.center, hand: s.hand, foot: s.foot, num: s.hold.num })),
    dims,
    padH: PAD_H,
    startKind,
    usedSmears: steps.some((st) => st.state.some((i, k) => k >= 2 && i >= 0 && spots[i].smear)),
    stats: { expansions: res.expansions, states: memo.size, ms: Math.round(elapsed) },
  };

  function fail(message) {
    return { ok: false, partial: false, message, steps: [], spots: [], dims, stats: {} };
  }
}

// Planificador de beta: busca una secuencia de movimientos (una extremidad cada vez)
// desde las presas de salida hasta el top con A* ponderado sobre estados (MI, MD, PI, PD).
// Cada estado se valida con el solver de postura (alcance real según medidas del escalador).

import { Wall } from './wall.js';
import { bodyDims, handTarget, footTarget, holdCenter, solvePose } from './body.js';
import { dist } from './vec.js';

const LIMB_NAMES = ['Mano izquierda', 'Mano derecha', 'Pie izquierdo', 'Pie derecho'];
const LIMB_SHORT = ['MI', 'MD', 'PI', 'PD'];

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) {
    const a = this.a; a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0], last = a.pop();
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

/** ¿Existe una posición intermedia de cadera desde la que se alcanzan a la vez la presa vieja y la nueva? */
function staticReach(S0, S1, oldT, newT, R) {
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    const S = [S0[0] + (S1[0] - S0[0]) * t, S0[1] + (S1[1] - S0[1]) * t, S0[2] + (S1[2] - S0[2]) * t];
    if (dist(S, oldT) <= R * 1.04 && dist(S, newT) <= R * 1.04) return true;
  }
  return false;
}

function direction(du, dv) {
  const d = Math.hypot(du, dv);
  if (d < 0.06) return 'en el sitio';
  const ang = (Math.atan2(dv, du) * 180) / Math.PI; // 0 = derecha, 90 = arriba
  const names = ['a la derecha', 'arriba a la derecha', 'arriba', 'arriba a la izquierda', 'a la izquierda', 'abajo a la izquierda', 'abajo', 'abajo a la derecha'];
  const idx = Math.round(((ang + 360) % 360) / 45) % 8;
  return names[idx];
}

/**
 * @param {{holds:Array, wall:Object, climber:{height:number, ape:number}, type?:string,
 *          feetMode?:string, previous?:Array, maxExpansions?:number}} input
 */
export function planBeta(input) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const wall = new Wall(input.wall);
  const dims = bodyDims(input.climber?.height ?? 1.75, input.climber?.ape ?? 0);
  const type = input.type === 'traverse' ? 'traverse' : 'boulder';
  const holds = input.holds.filter((h) => h.role !== 'off');
  if (holds.length < 2) return fail('Marca al menos dos presas (salida y top) para calcular el beta.');

  // ---------- puntos de apoyo ----------
  const spots = [];
  const mkSpot = (h, smear = false) => {
    const s = {
      i: spots.length,
      hold: h,
      id: h.id,
      u: h.u, v: h.v,
      smear,
      canHand: !smear && h.role !== 'foot',
      canFoot: smear || h.role !== 'top',
      center: holdCenter(h, wall),
      hand: smear ? null : handTarget(h, wall, dims),
      foot: footTarget(h, wall, dims),
    };
    spots.push(s);
    return s;
  };
  holds.forEach((h) => mkSpot(h));

  const handSpots = () => spots.filter((s) => s.canHand);
  let starts = spots.filter((s) => s.hold.role === 'start');
  let tops = spots.filter((s) => s.hold.role === 'top');
  if (!starts.length) {
    const cands = handSpots().filter((s) => s.v >= 0.5).sort((a, b) => a.v - b.v);
    if (cands.length) starts = [cands[0]];
  }
  if (!tops.length) {
    const hs = handSpots().filter((s) => !starts.includes(s));
    if (type === 'boulder') tops = hs.sort((a, b) => b.v - a.v).slice(0, 1);
    else {
      const su = starts.reduce((a, s) => a + s.u, 0) / Math.max(1, starts.length);
      tops = hs.sort((a, b) => Math.abs(b.u - su) - Math.abs(a.u - su)).slice(0, 1);
    }
  }
  if (!starts.length || !tops.length) return fail('No se han encontrado presas de salida o de final. Márcalas en el editor.');
  starts = starts.slice().sort((a, b) => a.u - b.u);
  if (starts.length > 2) {
    // las dos de salida más bajas y cercanas entre sí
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

  // adherencias (pies libres) — rejilla sobre la pared
  const addSmears = (dense) => {
    const real = spots.filter((s) => !s.smear);
    const us = real.map((s) => s.u), vs = real.map((s) => s.v);
    const u0 = Math.min(...us) - 0.35, u1 = Math.max(...us) + 0.35;
    const vTop = Math.max(...vs) - 0.55;
    const v0 = 0.22;
    let step = dense ? 0.3 : 0.38;
    const count = () => Math.ceil((u1 - u0) / step) * Math.ceil(Math.max(0.01, vTop - v0) / step);
    while (count() > 70) step *= 1.12;
    for (let v = v0; v <= vTop; v += step) {
      for (let u = u0; u <= u1; u += step) {
        if (real.some((s) => Math.hypot(s.u - u, s.v - v) < 0.14)) continue;
        if (spots.some((s) => s.smear && Math.hypot(s.u - u, s.v - v) < step * 0.5)) continue;
        mkSpot({ id: `smear-${spots.length}`, u, v, size: 0, depth: 0, role: 'smear', num: null }, true);
      }
    }
  };
  let usedSmears = false;
  if (input.feetMode === 'free') { addSmears(true); usedSmears = true; }

  // ---------- poses (memo) ----------
  const memo = new Map();
  const keyOf = (s) => s.join(',');
  const contactsOf = (s) => ({
    lh: spots[s[0]].hand.ik,
    rh: spots[s[1]].hand.ik,
    lf: s[2] >= 0 ? spots[s[2]].foot.ik : null,
    rf: s[3] >= 0 ? spots[s[3]].foot.ik : null,
  });
  const hipWall = 0.2 + Math.max(0, (input.wall?.angle ?? 0)) * 0.002;
  const poseOf = (s) => {
    const k = keyOf(s);
    if (memo.has(k)) return memo.get(k);
    const p = solvePose(contactsOf(s), wall, dims, { iters: 32, hipWall });
    const r = p.feasible ? p : null;
    memo.set(k, r);
    return r;
  };

  const progress = (s) => (type === 'boulder' ? s.v : dirSign * s.u);
  const heuristic = (st) => {
    const a = spots[st[0]].center, b = spots[st[1]].center;
    const per = dims.armTotal * 0.95;
    return ((dist(a, topCenter) + dist(b, topCenter)) / per) * 1.8;
  };
  const isGoal = (st) => topSet.has(st[0]) && topSet.has(st[1]);
  const prevMoves = new Set((input.previous || []).map((m) => `${m.limb}:${m.toId}`));

  // ---------- estado inicial ----------
  const chooseStartFeet = () => {
    const lh = starts[0].i, rh = (starts[1] || starts[0]).i;
    const handV = Math.min(spots[lh].v, spots[rh].v);
    const feetC = spots.filter((s) => s.canFoot && s.i !== lh && s.i !== rh && s.v <= handV - 0.3);
    const opts = [-1, ...feetC.map((s) => s.i)];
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
    if (!best) {
      const st = [lh, rh, -1, -1];
      const p = solvePose(contactsOf(st), wall, dims, { iters: 40, hipWall });
      if (p.feasible) best = { c: 5, st, p, campus: true };
    }
    return best;
  };

  let start = chooseStartFeet();
  if (!start && !usedSmears) { addSmears(false); usedSmears = true; memo.clear(); start = chooseStartFeet(); }
  if (!start) {
    return fail('Las presas de salida no son alcanzables con estas medidas. Revisa la escala del muro (altura visible) o la altura del escalador.');
  }

  // ---------- búsqueda ----------
  const runSearch = (maxExp) => {
    const open = new Heap();
    const bestG = new Map();
    const root = { s: start.st, g: 0, f: heuristic(start.st), parent: null, move: null, pose: start.p };
    open.push(root);
    bestG.set(keyOf(root.s), 0);
    let expansions = 0, closest = root;
    const W = 1.6;
    while (open.size && expansions < maxExp) {
      const node = open.pop();
      const k = keyOf(node.s);
      if ((bestG.get(k) ?? Infinity) < node.g - 1e-9) continue;
      if (isGoal(node.s)) return { node, expansions, done: true };
      expansions++;
      if (heuristic(node.s) < heuristic(closest.s)) closest = node;
      const [lh, rh, lf, rf] = node.s;
      const handsMinProg = Math.min(progress(spots[lh]), progress(spots[rh]));
      const handsMaxV = Math.max(spots[lh].v, spots[rh].v);
      const feetMaxV = Math.max(lf >= 0 ? spots[lf].v : -9, rf >= 0 ? spots[rf].v : -9);
      const succ = [];
      // movimientos de mano
      for (let limb = 0; limb < 2; limb++) {
        const cur = node.s[limb], other = node.s[1 - limb];
        for (const sp of spots) {
          if (!sp.canHand || sp.i === cur) continue;
          if (sp.i === lf || sp.i === rf) continue;
          if (progress(sp) < handsMinProg - 0.35) continue;
          if (sp.v < feetMaxV + 0.25) continue;
          if (dist(sp.center, spots[other].center) > dims.span * 0.93) continue;
          if (dist(sp.center, spots[cur].center) > dims.armTotal * 2.3) continue;
          const st = node.s.slice(); st[limb] = sp.i;
          succ.push({ st, limb, from: cur, to: sp.i });
        }
      }
      // movimientos de pie
      const hipU = node.pose.P[0];
      for (let limb = 2; limb < 4; limb++) {
        const cur = node.s[limb], other = node.s[5 - limb];
        const choices = [-1];
        const curC = cur >= 0 ? spots[cur] : null;
        const smearC = [];
        for (const sp of spots) {
          if (!sp.canFoot) continue;
          if (Math.abs(sp.u - hipU) > dims.legReach * 1.15) continue;
          if (sp.smear) {
            // sólo adherencias cercanas y que suban o se mantengan
            const ref = curC || spots[other >= 0 ? other : lh];
            const dd = Math.hypot(sp.u - ref.u, sp.v - ref.v);
            if (dd > 0.75 || sp.v < ref.v - 0.15) continue;
            smearC.push([dd + Math.abs(sp.u - hipU) * 0.5 - (sp.v - ref.v) * 0.3, sp.i]);
          } else choices.push(sp.i);
        }
        smearC.sort((a, b) => a[0] - b[0]);
        for (const [, i] of smearC.slice(0, 7)) choices.push(i);
        for (const to of choices) {
          if (to === cur) continue;
          if (to === -1) { if (other === -1) continue; }
          else {
            const sp = spots[to];
            if (sp.i === lh || sp.i === rh) continue;
            if (sp.v > handsMaxV - 0.45) continue;
            if (to === other && sp.smear) continue;
            const ref = cur >= 0 ? spots[cur].center : spots[lh].center;
            if (dist(sp.center, ref) > dims.legReach * 1.7) continue;
          }
          const st = node.s.slice(); st[limb] = to;
          succ.push({ st, limb, from: cur, to });
        }
      }
      for (const m of succ) {
        const p = poseOf(m.st);
        if (!p) continue;
        const k2 = keyOf(m.st);
        let cost = m.limb < 2 ? 0.7 : 0.95;
        if (node.move && node.move.limb === m.limb) cost += 0.8; // misma extremidad dos veces seguidas
        const fromC = m.from >= 0 ? spots[m.from].center : node.pose.P;
        const toC = m.to >= 0 ? spots[m.to].center : p.P;
        const mvDist = dist(fromC, toC);
        const comfy = (m.limb < 2 ? 0.27 : 0.3) * dims.H;
        const longMv = Math.max(0, mvDist - comfy);
        cost += 0.35 * mvDist + (m.limb < 2 ? 10 : 5) * longMv * longMv + 2.2 * p.strain + 1.2 * dist(node.pose.P, p.P);
        // pies en el aire: cuesta mientras dure (evita banderas innecesarias)
        cost += 0.7 * ((m.st[2] < 0 ? 1 : 0) + (m.st[3] < 0 ? 1 : 0));
        if (m.limb < 2 && m.to !== node.s[1 - m.limb]) {
          // si no hay posición desde la que alcanzar ambas presas, el movimiento es dinámico (penalizado)
          if (!staticReach(node.pose.shoulders[m.limb], p.shoulders[m.limb], spots[m.from].hand.ik, spots[m.to].hand.ik, dims.armReach)) cost += 1.6;
        }
        const [nlh, nrh, nlf, nrf] = m.st;
        const crossedH = spots[nlh].u > spots[nrh].u + 0.08;
        const wasCrossedH = spots[lh].u > spots[rh].u + 0.08;
        if (crossedH && !wasCrossedH) cost += 1.5 + 8 * (spots[nlh].u - spots[nrh].u);
        if (nlf >= 0 && nrf >= 0 && spots[nlf].u > spots[nrf].u + 0.1) cost += 0.8;
        if (m.limb < 2 && nlh === nrh && !topSet.has(nlh)) cost += 1.2;
        if (m.limb >= 2) {
          if (m.to === -1) cost += 1.4;
          else {
            if (spots[m.to].smear) cost += 0.55;
            if (nlf === nrf) cost += 1.0;
          }
        }
        if (prevMoves.size && m.to >= 0 && prevMoves.has(`${m.limb}:${spots[m.to].id}`)) cost += 1.4;
        const g2 = node.g + cost;
        if ((bestG.get(k2) ?? Infinity) <= g2) continue;
        bestG.set(k2, g2);
        open.push({ s: m.st, g: g2, f: g2 + W * heuristic(m.st), parent: node, move: m, pose: p });
      }
    }
    return { node: closest, expansions, done: false };
  };

  const maxExp = input.maxExpansions ?? (input.feetMode === 'free' ? 9000 : 7000);
  let res = runSearch(maxExp);
  if (!res.done && !usedSmears) {
    addSmears(false); usedSmears = true; memo.clear();
    const s2 = chooseStartFeet();
    if (s2) { start = s2; const r2 = runSearch(maxExp); if (r2.done || heuristic(r2.node.s) < heuristic(res.node.s)) res = r2; }
  }

  // ---------- reconstrucción ----------
  const chain = [];
  for (let n = res.node; n; n = n.parent) chain.push(n);
  chain.reverse();

  // Poses de visualización: más iteraciones y continuidad temporal
  const poses = [];
  let prevP = null;
  for (const n of chain) {
    // postura con continuidad respecto a la anterior (evita que la cadera "bote" entre pasos)
    const p = solvePose(contactsOf(n.s), wall, dims, { iters: 90, hipWall, init: prevP || n.pose.P, anchor: prevP, anchorW: 0.8, step: 0.04 });
    const best = p.feasible ? p : solvePose(contactsOf(n.s), wall, dims, { iters: 90, hipWall, init: n.pose.P });
    poses.push(best);
    prevP = best.P;
  }

  const steps = chain.map((n, idx) => buildStep(n, idx, poses[idx], chain[idx - 1], poses[idx - 1], spots, dims, wall, topSet, type));
  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  return {
    ok: res.done,
    partial: !res.done,
    message: res.done
      ? null
      : 'No se ha encontrado una secuencia completa hasta el top. Se muestra el mejor beta parcial: revisa las presas marcadas, la escala o prueba "pies libres".',
    steps,
    spots: spots.map((s) => ({ id: s.id, u: s.u, v: s.v, smear: s.smear, center: s.center, hand: s.hand, foot: s.foot, num: s.hold.num })),
    dims,
    usedSmears: steps.some((st) => st.state.some((i, k) => k >= 2 && i >= 0 && spots[i].smear)),
    stats: { expansions: res.expansions, states: memo.size, ms: Math.round(elapsed) },
  };

  function fail(message) {
    return { ok: false, partial: false, message, steps: [], spots: [], dims, stats: {} };
  }
}

function holdLabel(sp, topSet) {
  if (!sp) return 'aire';
  if (sp.smear) return 'adherencia';
  if (topSet.has(sp.i)) return 'el TOP';
  return `la presa ${sp.hold.num ?? '?'}`;
}

function buildStep(n, idx, pose, prevNode, prevPose, spots, dims, wall, topSet, type) {
  const st = n.s;
  const base = {
    index: idx,
    state: st.slice(),
    contactsIds: st.map((i) => (i >= 0 ? spots[i].id : null)),
    pose: { P: pose.P, up: pose.up, right: pose.right, ext: pose.ext, shoulders: pose.shoulders },
    strain: pose.strain,
  };
  if (!n.move) {
    const lh = spots[st[0]], rh = spots[st[1]];
    const handsTxt = st[0] === st[1] ? `ambas manos en ${holdLabel(lh, topSet)}` : `mano izquierda en ${holdLabel(lh, topSet)} y mano derecha en ${holdLabel(rh, topSet)}`;
    const feetTxt = st[2] < 0 && st[3] < 0
      ? 'sin pies (salida colgado)'
      : st[2] === st[3] && st[2] >= 0
        ? `ambos pies en ${holdLabel(spots[st[2]], topSet)}`
        : `pie izquierdo en ${st[2] >= 0 ? holdLabel(spots[st[2]], topSet) : 'libre'} y pie derecho en ${st[3] >= 0 ? holdLabel(spots[st[3]], topSet) : 'libre'}`;
    return {
      ...base,
      limb: -1,
      title: 'Posición de salida',
      detail: `Coloca ${handsTxt}; ${feetTxt}. Brazos estirados y cadera cerca de la pared antes de despegar.`,
      tags: ['salida'],
      difficulty: rate(pose),
    };
  }
  const m = n.move;
  const limb = m.limb;
  const to = m.to >= 0 ? spots[m.to] : null;
  const from = m.from >= 0 ? spots[m.from] : null;
  const tags = [];
  const fromC = from ? from.center : prevPose.P;
  const toC = to ? to.center : pose.P;
  const du = toC[0] - fromC[0], dv = toC[1] - fromC[1];
  const dCm = Math.round(Math.hypot(du, dv, toC[2] - fromC[2]) * 100);
  const dirTxt = direction(du, dv);
  let title, detail;
  const L = LIMB_NAMES[limb];
  const isTop = to && topSet.has(to.i);
  if (limb < 2) {
    const otherHand = st[1 - limb];
    const match = m.to === otherHand;
    const crossed = spots[st[0]].u > spots[st[1]].u + 0.08 && !(spots[prevNode.s[0]].u > spots[prevNode.s[1]].u + 0.08);
    const dyno = !match && !staticReach(prevPose.shoulders[limb], pose.shoulders[limb], from.hand.ik, to.hand.ik, dims.armReach);
    if (dyno) tags.push('dinámico');
    if (match) {
      title = isTop ? 'Junta manos en el TOP' : `Junta manos en ${holdLabel(to, topSet)}`;
      detail = isTop
        ? '¡Bloque encadenado! Junta las dos manos en la presa final y mantén el control 2-3 segundos antes de bajar.'
        : 'Deja sitio en la presa para la otra mano y cambia el peso con calma.';
      tags.push(isTop ? 'top' : 'junta manos');
    } else if (dyno) {
      title = `Lanzamiento: ${L.toLowerCase()} a ${holdLabel(to, topSet)}`;
      detail = `Movimiento dinámico ${dirTxt} (${dCm} cm). Carga las piernas, empuja explosivo con la cadera hacia la pared y atrapa la presa en el punto muerto.`;
    } else if (crossed) {
      title = `Cruce: ${L.toLowerCase()} a ${holdLabel(to, topSet)}`;
      detail = `Pasa la mano por encima del otro brazo (${dirTxt}, ${dCm} cm) y gira la cadera hacia la pared para ganar alcance.`;
      tags.push('cruce');
    } else {
      title = `${L} a ${holdLabel(to, topSet)}`;
      const lateral = Math.abs(du) > Math.abs(dv) * 1.2 && Math.abs(du) > 0.35;
      if (isTop) detail = `Estírate ${dirTxt} (${dCm} cm) hasta el top. Empuja con las piernas y no sueltes la tensión de los pies.`;
      else if (lateral) detail = `Movimiento lateral ${dirTxt} (${dCm} cm). Mete la cadera del lado de la mano que se mueve y estira el brazo contrario.`;
      else if (dCm > dims.armTotal * 100) detail = `Movimiento largo ${dirTxt} (${dCm} cm). Sube primero la cadera empujando con las piernas y luego suelta la mano.`;
      else {
        const tips = [
          'Mantén el brazo de apoyo estirado y la cadera pegada a la pared.',
          'Empuja con las piernas antes de soltar: el movimiento nace en los pies.',
          'Gira un poco la cadera hacia la mano que se mueve para ganar alcance.',
          'Mira la presa antes de soltar y agárrala con decisión.',
        ];
        detail = `Mano ${dirTxt} (${dCm} cm). ${tips[idx % tips.length]}`;
      }
      if (isTop) tags.push('top');
    }
    if ((wall.cfg.angle ?? 0) >= 20 && !isTop && idx % 3 === 1) detail += ' En desplome, aprieta el core para que no se te escapen los pies.';
  } else {
    const otherFoot = st[5 - limb];
    if (m.to === -1) {
      const side = limb === 2 ? 'izquierda' : 'derecha';
      title = `Bandera con el ${L.toLowerCase()}`;
      detail = `Despega el pie y deja la pierna ${side} estirada contra la pared como contrapeso para no abrir puerta.`;
      tags.push('bandera');
    } else if (to.smear) {
      title = `${L} en adherencia`;
      detail = `Apoya la punta del gato contra la pared ${dirTxt}, talón bajo y peso encima del pie.`;
      tags.push('adherencia');
    } else if (m.to === otherFoot) {
      title = `Junta pies en ${holdLabel(to, topSet)}`;
      detail = 'Deja sitio en la presa y cambia de pie con precisión (puedes hacer un salto de pie).';
      tags.push('cambio de pie');
    } else {
      const hipY = pose.P[1];
      const high = to.center[1] > hipY - 0.05;
      title = high ? `Pie alto: ${L.toLowerCase()} a ${holdLabel(to, topSet)}` : `${L} a ${holdLabel(to, topSet)}`;
      detail = high
        ? `Sube el pie ${dirTxt} (${dCm} cm), mete la rodilla y transfiere la cadera encima del pie antes de empujar.`
        : [`Coloca la punta del gato ${dirTxt} (${dCm} cm) mirando el pie hasta apoyarlo bien.`, `Pie ${dirTxt} (${dCm} cm): apoya con la punta y deja el talón relajado.`, `Recoloca el pie ${dirTxt} (${dCm} cm) sin arrastrarlo, en silencio y con precisión.`][idx % 3];
      if (high) tags.push('pie alto');
    }
  }
  title = title.replace(/ a el TOP/g, ' al TOP');
  detail = detail.replace(/ a el TOP/g, ' al TOP');
  return {
    ...base,
    limb,
    limbName: L,
    limbShort: LIMB_SHORT[limb],
    from: m.from,
    to: m.to,
    toId: to ? to.id : null,
    title,
    detail,
    tags,
    distance: dCm,
    difficulty: rate(pose),
    dynamic: tags.includes('dinámico'),
  };
}

function rate(pose) {
  const ext = Math.max(pose.ext[0] || 0, pose.ext[1] || 0);
  const s = pose.strain + Math.max(0, ext - 0.9) * 8;
  return Math.max(1, Math.min(5, Math.round(1 + s * 2.2)));
}

export { LIMB_NAMES, LIMB_SHORT };

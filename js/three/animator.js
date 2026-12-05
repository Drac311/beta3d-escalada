// Reproductor del beta v2: interpola posturas entre pasos y resuelve la IK de cada extremidad.
// Soporta movimientos estáticos, lanzamientos, saltos con dos manos, salida saltando, pies fuera
// (péndulo), campus, talón, punta, rodilla adentro, banderas, agarres en lateral/gastón/invertido
// y giro de cadera.
import { add, sub, mul, madd, cross, norm, lerp, dist, clamp, smooth, smoother, dot } from '../core/vec.js';
import { twoBoneIK } from '../core/body.js';

const DWELL = 0.55;
const DUR = { static: 1.55, foot: 1.25, deadpoint: 1.2, campus: 1.3, dyno: 1.45, jumpstart: 1.7 };

function rotateAround(v, axis, ang) {
  // Rodrigues
  const c = Math.cos(ang), s = Math.sin(ang);
  const k = norm(axis);
  const kxv = cross(k, v);
  const kdv = dot(k, v);
  return [v[0] * c + kxv[0] * s + k[0] * kdv * (1 - c), v[1] * c + kxv[1] * s + k[1] * kdv * (1 - c), v[2] * c + kxv[2] * s + k[2] * kdv * (1 - c)];
}
const bez2 = (a, b, c, t) => lerp(lerp(a, b, t), lerp(b, c, t), t);
const win = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

export class BetaAnimator {
  constructor({ steps, spots, dims, wall }) {
    this.steps = steps;
    this.spots = spots;
    this.dims = dims;
    this.wall = wall;
    this.segments = [];
    let t = 0.6;
    for (let i = 1; i < steps.length; i++) {
      const s = steps[i];
      const dur = s.kind === 'foot' && s.to === -1 ? 1.0 : DUR[s.kind] || 1.4;
      this.segments.push({ i, start: t, dur, len: dur + DWELL });
      t += dur + DWELL;
    }
    this.duration = Math.max(t, 0.6);
  }

  timeOfStep(i) {
    if (i <= 0) return 0;
    const seg = this.segments[i - 1];
    return seg ? seg.start + seg.dur : this.duration;
  }

  segmentAt(T) {
    if (!this.segments.length || T < this.segments[0].start) return { k: 0, local: 1, T0: T };
    for (let s = 0; s < this.segments.length; s++) {
      const seg = this.segments[s];
      if (T < seg.start + seg.len || s === this.segments.length - 1) return { k: seg.i, local: clamp((T - seg.start) / seg.dur, 0, 1), since: T - seg.start };
    }
    return { k: this.steps.length - 1, local: 1, since: 0 };
  }

  /** Objetivo de una extremidad en un paso, para una postura de cadera dada. */
  limbTarget(step, limb, P, up, right, time = 0) {
    const d = this.dims;
    const si = step.state[limb];
    const side = limb === 0 || limb === 2 ? -1 : 1;
    const wp = this.wall.project(P);
    const n = wp.n;
    if (limb < 2) {
      const chest = madd(P, up, d.torso);
      const sh = madd(chest, right, (side * d.shoulderW) / 2);
      if (si < 0) {
        // mano libre: colgando junto al cuerpo
        const ik = madd(madd(madd(sh, up, -d.armReach * 0.92), right, side * 0.07), n, 0.04);
        return { ik, tip: madd(ik, up, -d.hand * 0.5), free: true };
      }
      const sp = this.spots[si];
      let ik = sp.hand.ik, tip = sp.hand.grip;
      const other = step.state[1 - limb];
      if (other === si) { const off = side * 0.035; ik = madd(ik, [1, 0, 0], off); tip = madd(tip, [1, 0, 0], off); }
      const st = step.handStyle?.[limb] || 'over';
      const gUp = this.wall.up(sp.v);
      const gripLen = d.hand * 0.55;
      if (st === 'side') ik = madd(madd(tip, right, side * gripLen * 0.85), n, gripLen * 0.45);
      else if (st === 'gaston') ik = madd(madd(tip, right, -side * gripLen * 0.85), n, gripLen * 0.45);
      else if (st === 'under') ik = madd(madd(tip, gUp, -gripLen * 0.55), n, gripLen * 0.75);
      return { ik, tip, style: st };
    }
    // pies
    const hip = madd(madd(P, right, (side * d.hipW) / 2), up, -d.pelvisDrop);
    const st = step.footStyle?.[limb - 2] || 'toe';
    if (si < 0) {
      let an;
      if (st === 'flagOut') an = madd(madd(hip, right, side * d.legReach * 0.72), up, -d.legReach * 0.6);
      else if (st === 'flagBack') {
        const o = step.state[5 - limb];
        const base = o >= 0 ? this.spots[o].foot.ik : madd(hip, up, -d.legReach * 0.9);
        an = madd(madd(base, right, -side * 0.2), n, 0.12);
      } else {
        // colgando (pies fuera / salto): péndulo amortiguado
        const swing = 0.22 * Math.sin(time * 4.2) * Math.exp(-time * 1.3);
        an = madd(madd(madd(hip, up, -d.legReach * 0.93), n, 0.06 + swing), right, side * 0.05);
      }
      const pa = this.wall.project(an);
      if (pa.d < 0.12) an = madd(an, pa.n, 0.12 - pa.d);
      const toe = madd(madd(an, up, -d.ankleH * 0.7), pa.n, -d.foot * 0.55);
      return { ik: an, tip: toe, free: true, style: st, footUp: up };
    }
    const sp = this.spots[si];
    let ik = sp.foot.ik, tip = sp.foot.toe;
    const other = step.state[5 - limb];
    if (other === si && !sp.ground) { const off = side * 0.04; ik = madd(ik, [1, 0, 0], off); tip = madd(tip, [1, 0, 0], off); }
    if (sp.ground) return { ik, tip, style: 'ground', footUp: [0, 1, 0] };
    const gUp = this.wall.up(sp.v);
    const gn = this.wall.normal(sp.v);
    const sideDir = Math.sign(sp.center[0] - P[0]) || side;
    if (st === 'heel') {
      const hc = madd(madd(sp.center, gUp, (sp.size || 0.1) * 0.3), gn, 0.02);
      return {
        ik: madd(madd(madd(hc, gUp, d.ankleH * 0.9), [1, 0, 0], -sideDir * d.foot * 0.12), gn, 0.05),
        tip: madd(madd(hc, [1, 0, 0], sideDir * d.foot * 0.75), gUp, d.foot * 0.2),
        style: st, footUp: norm(add(mul(gn, 0.7), mul(gUp, 0.3))),
      };
    }
    if (st === 'toehook') {
      return {
        ik: madd(madd(sp.center, gUp, -0.1), gn, 0.15),
        tip: madd(madd(sp.center, gUp, -0.03), gn, 0.03),
        style: st, footUp: gUp,
      };
    }
    return { ik, tip, style: st };
  }

  targetsFor(step, P, up, right, time) {
    return [0, 1, 2, 3].map((l) => this.limbTarget(step, l, P, up, right, time));
  }

  rigAt(T) {
    const { k, local, since } = this.segmentAt(T);
    const cur = this.steps[k];
    if (k === 0 || !cur) return this.rigStatic(this.steps[0], T);
    const prev = this.steps[k - 1];
    const kind = cur.kind;
    const P0 = prev.pose.P, P1 = cur.pose.P;
    const n0 = this.wall.project(P0).n;
    const upW = [0, 1, 0];
    let P;
    // ---- trayectoria de la cadera ----
    if (kind === 'dyno' || kind === 'jumpstart') {
      const crouch = madd(madd(P0, upW, kind === 'jumpstart' ? -0.24 : -0.12), n0, kind === 'jumpstart' ? 0.02 : 0.07);
      const apex = madd(P1, upW, 0.07);
      const ctrl = madd(lerp(crouch, apex, 0.5), upW, 0.18);
      if (local < 0.3) P = lerp(P0, crouch, smooth(local / 0.3));
      else if (local < 0.62) P = bez2(crouch, ctrl, apex, smoother((local - 0.3) / 0.32));
      else P = lerp(apex, P1, smooth((local - 0.62) / 0.38));
    } else if (kind === 'deadpoint' || kind === 'campus') {
      const dip = madd(P0, sub(P1, P0), -0.08);
      const over = madd(P1, sub(P1, P0), 0.08);
      if (local < 0.25) P = lerp(P0, dip, smooth(local / 0.25));
      else if (local < 0.62) P = lerp(dip, over, smoother((local - 0.25) / 0.37));
      else P = lerp(over, P1, smooth((local - 0.62) / 0.38));
    } else if (kind === 'foot') {
      const lf = cur.limb;
      const otherT = this.limbTarget(prev, 5 - lf, P0, prev.pose.up, prev.pose.right);
      const shift = otherT && !otherT.free ? mul(norm([otherT.ik[0] - P0[0], 0, 0]), 0.04) : [0, 0, 0];
      const Ps = add(P0, shift);
      P = local < 0.3 ? lerp(P0, Ps, smooth(local / 0.3)) : lerp(Ps, P1, smooth((local - 0.3) / 0.7));
    } else {
      const hipT = 0.85 * smooth(win(local, 0, 0.6)) + 0.15 * smooth(win(local, 0.6, 1));
      P = lerp(P0, P1, hipT);
    }
    const a = smooth(clamp(local, 0, 1));
    const up = norm(lerp(prev.pose.up, cur.pose.up, a));
    const twist = (prev.twist || 0) + ((cur.twist || 0) - (prev.twist || 0)) * a;
    let right = norm(lerp(prev.pose.right, cur.pose.right, a));
    if (twist) right = norm(rotateAround(right, up, twist));

    // ---- extremidades ----
    const tA = this.targetsFor(prev, P, up, right, since + 2);
    const tB = this.targetsFor(cur, P, up, right, since);
    const moved = new Set(cur.moved || []);
    const targets = [];
    for (let l = 0; l < 4; l++) {
      const A = tA[l], B = tB[l];
      const changed = moved.has(l) || prev.state[l] !== cur.state[l];
      if (!changed) {
        // misma presa; puede cambiar el estilo (p. ej. rodilla adentro) → transición suave
        const sb = (A.style || '') !== (B.style || '') ? smooth(win(local, 0.05, 0.6)) : 1;
        targets.push(sb >= 1 ? B : { ...B, ik: lerp(A.ik, B.ik, sb), tip: lerp(A.tip, B.tip, sb) });
        continue;
      }
      let w0 = 0.38, w1 = 0.9, lift = l < 2 ? 0.11 : 0.07;
      if (kind === 'foot') { w0 = 0.18; w1 = 0.78; }
      else if (kind === 'deadpoint' || kind === 'campus') { w0 = 0.3; w1 = 0.62; lift = 0.06; }
      else if (kind === 'dyno') { w0 = l < 2 ? 0.3 : 0.4; w1 = l < 2 ? 0.6 : 0.75; lift = l < 2 ? 0.05 : 0.02; }
      else if (kind === 'jumpstart') { w0 = l < 2 ? 0.3 : B.free ? 0.35 : 0.55; w1 = l < 2 ? 0.62 : 0.9; lift = 0.03; }
      if (B.free && l >= 2 && (kind === 'deadpoint' || kind === 'dyno' || kind === 'campus')) { w0 = 0.42; w1 = 0.72; lift = 0; }
      const lt = smoother(win(local, w0, w1));
      const ik = madd(lerp(A.ik, B.ik, lt), n0, lift * Math.sin(Math.PI * lt));
      const tip = madd(lerp(A.tip, B.tip, lt), n0, lift * Math.sin(Math.PI * lt));
      targets.push({ ...(lt > 0.5 ? B : A), ik, tip, moving: lt > 0 && lt < 1 });
    }
    const mainTo = cur.to >= 0 ? this.spots[cur.to] : null;
    const next = this.steps[k + 1];
    const look = mainTo && local < 1 ? mainTo.center : next && next.to >= 0 ? this.spots[next.to].center : null;
    const rig = this.solveRig(P, up, right, targets, look, cur);
    rig.k = k; rig.local = local; rig.limb = cur.limb; rig.moving = local < 1;
    const primary = cur.limb >= 0 ? cur.limb : 0;
    rig.limbPos = targets[primary] ? targets[primary].tip : null;
    rig.limbPos2 = cur.limb === -2 ? targets[1].tip : null;
    return rig;
  }

  rigStatic(step, T = 0) {
    let right = step.pose.right;
    if (step.twist) right = norm(rotateAround(right, step.pose.up, step.twist));
    const targets = this.targetsFor(step, step.pose.P, step.pose.up, right, T + 3);
    const next = this.steps[step.index + 1];
    const look = next && next.to >= 0 ? this.spots[next.to].center : null;
    const rig = this.solveRig(step.pose.P, step.pose.up, right, targets, look, step);
    rig.k = step.index; rig.local = 1; rig.limb = -1; rig.moving = false;
    return rig;
  }

  solveRig(P, up, right, targets, lookAt, step) {
    const d = this.dims;
    const fwd = norm(cross(up, right));
    const n = mul(fwd, -1);
    const chest = madd(P, up, d.torso);
    const shL = madd(chest, right, -d.shoulderW / 2), shR = madd(chest, right, d.shoulderW / 2);
    const hipL = madd(madd(P, right, -d.hipW / 2), up, -d.pelvisDrop), hipR = madd(madd(P, right, d.hipW / 2), up, -d.pelvisDrop);
    const headBase = madd(madd(chest, up, d.neck * 0.95), n, 0.01);
    const head = madd(madd(headBase, up, d.headR * 0.95), n, 0.012);
    const look = lookAt || madd(head, fwd, 1);
    const poleArm = (side, t) => {
      if (t && t.free) return add(mul(up, -0.3), add(mul(right, side * 0.8), mul(n, 0.4)));
      if (t && t.style === 'under') return add(mul(up, -1), mul(n, 0.9));
      if (t && t.style === 'gaston') return add(mul(right, side * 1.2), mul(n, 0.4));
      return add(add(mul(up, -1), mul(right, side * 0.55)), mul(n, 0.55));
    };
    const poleLeg = (side, t) => {
      if (t && t.style === 'dropknee') return add(add(mul(up, -1), mul(right, -side * 0.7)), mul(n, 0.15));
      if (t && t.style === 'heel') return add(mul(up, 0.6), add(mul(right, side * 0.4), mul(n, 0.6)));
      if (t && t.style === 'ground') return add(mul(n, 1), mul(right, side * 0.35));
      if (t && t.free) return add(mul(n, 1), mul(up, 0.2));
      return add(add(mul(right, side * 0.85), mul(n, 0.9)), mul(up, 0.25));
    };
    const aL = twoBoneIK(shL, targets[0].ik, d.upper, d.fore, poleArm(-1, targets[0]));
    const aR = twoBoneIK(shR, targets[1].ik, d.upper, d.fore, poleArm(1, targets[1]));
    const lL = twoBoneIK(hipL, targets[2].ik, d.thigh, d.shank, poleLeg(-1, targets[2]));
    const lR = twoBoneIK(hipR, targets[3].ik, d.thigh, d.shank, poleLeg(1, targets[3]));
    const tip = (t, end) => (t.tip ? add(end, sub(t.tip, t.ik)) : end);
    const footUp = (t) => {
      if (t.footUp) return t.footUp;
      const wp = this.wall.project(t.tip);
      return norm(lerp(wp.up, [0, 1, 0], 0.5));
    };
    return {
      P, up, right, fwd, n,
      joints: {
        pelvis: P, chest, up, fwd,
        shL, shR, hipL, hipR, headBase, head, look,
        elL: aL.mid, elR: aR.mid, wrL: aL.end, wrR: aR.end,
        gripL: tip(targets[0], aL.end), gripR: tip(targets[1], aR.end),
        knL: lL.mid, knR: lR.mid, anL: lL.end, anR: lR.end,
        toeL: tip(targets[2], lL.end), toeR: tip(targets[3], lR.end),
        footUpL: footUp(targets[2]), footUpR: footUp(targets[3]),
      },
      reach: [aL.reached, aR.reached, lL.reached, lR.reached],
    };
  }
}

export { dist };

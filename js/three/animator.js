// Reproductor del beta: interpola posturas entre pasos y resuelve la IK de cada extremidad.
import { add, sub, mul, madd, cross, norm, lerp, dist, clamp, smooth, smoother } from '../core/vec.js';
import { twoBoneIK } from '../core/body.js';

const DWELL = 0.55;

export class BetaAnimator {
  /**
   * @param {{steps:Array, spots:Array, dims:Object, wall:import('../core/wall.js').Wall}} o
   */
  constructor({ steps, spots, dims, wall }) {
    this.steps = steps;
    this.spots = spots;
    this.dims = dims;
    this.wall = wall;
    this.segments = [];
    let t = 0.6; // pequeña pausa inicial en la posición de salida
    for (let i = 1; i < steps.length; i++) {
      const s = steps[i];
      const dur = s.limb < 2 ? (s.dynamic ? 1.15 : 1.55) : s.to === -1 ? 1.0 : 1.25;
      this.segments.push({ i, start: t, dur, len: dur + DWELL });
      t += dur + DWELL;
    }
    this.duration = Math.max(t, 0.6);
  }

  /** Tiempo (s) en el que termina el movimiento del paso i. */
  timeOfStep(i) {
    if (i <= 0) return 0;
    const seg = this.segments[i - 1];
    return seg ? seg.start + seg.dur : this.duration;
  }

  segmentAt(T) {
    if (!this.segments.length || T < this.segments[0].start) return { k: 0, local: 1, seg: null };
    for (let s = 0; s < this.segments.length; s++) {
      const seg = this.segments[s];
      if (T < seg.start + seg.len || s === this.segments.length - 1) {
        return { k: seg.i, local: clamp((T - seg.start) / seg.dur, 0, 1), seg };
      }
    }
    return { k: this.steps.length - 1, local: 1, seg: null };
  }

  /** Objetivos (ik + punto de contacto) de cada extremidad para un estado. */
  targetsFor(state) {
    const out = [];
    const right = [1, 0, 0];
    for (let limb = 0; limb < 4; limb++) {
      const si = state[limb];
      if (si < 0) { out.push(null); continue; }
      const sp = this.spots[si];
      const isHand = limb < 2;
      const t = isHand ? sp.hand : sp.foot;
      let ik = t.ik, tip = isHand ? t.grip : t.toe;
      // dos extremidades en la misma presa: separarlas un poco
      const other = isHand ? state[1 - limb] : state[5 - limb];
      if (other === si) {
        const off = (limb === 0 || limb === 2 ? -1 : 1) * (isHand ? 0.035 : 0.04);
        ik = madd(ik, right, off); tip = madd(tip, right, off);
      }
      out.push({ ik, tip });
    }
    return out;
  }

  flagTarget(limb, P, up, right) {
    const side = limb === 2 ? -1 : 1;
    const wp = this.wall.project(P);
    let an = madd(madd(madd(P, up, -this.dims.legReach * 0.88), right, side * 0.2 * this.dims.H), wp.n, -0.02);
    const pa = this.wall.project(an);
    if (pa.d < 0.12) an = madd(an, pa.n, 0.12 - pa.d);
    const toe = madd(madd(an, up, -this.dims.ankleH * 0.6), pa.n, -this.dims.foot * 0.55);
    return { ik: an, tip: toe, free: true };
  }

  rigAt(T) {
    const { k, local } = this.segmentAt(T);
    const cur = this.steps[k];
    if (k === 0 || !cur) return this.rigStatic(this.steps[0]);
    const prev = this.steps[k - 1];
    const limb = cur.limb;
    const P0 = prev.pose.P, P1 = cur.pose.P;
    const tA = this.targetsFor(prev.state), tB = this.targetsFor(cur.state);
    const n0 = this.wall.normal(this.wall.project(P0).v);
    let hipT, lt = 0, lift;
    let P;
    if (limb < 2) {
      if (cur.dynamic) {
        const dip = madd(P0, sub(P1, P0), -0.08);
        const over = madd(P1, sub(P1, P0), 0.08);
        if (local < 0.25) P = lerp(P0, dip, smooth(local / 0.25));
        else if (local < 0.62) P = lerp(dip, over, smoother((local - 0.25) / 0.37));
        else P = lerp(over, P1, smooth((local - 0.62) / 0.38));
        lt = smoother(clamp((local - 0.3) / 0.32, 0, 1));
        lift = 0.06;
      } else {
        hipT = 0.85 * smooth(clamp(local / 0.6, 0, 1)) + 0.15 * smooth(clamp((local - 0.6) / 0.4, 0, 1));
        P = lerp(P0, P1, hipT);
        lt = smoother(clamp((local - 0.38) / 0.52, 0, 1));
        lift = 0.11;
      }
    } else {
      // pie: descargar el pie (cadera hacia el otro apoyo) y luego recolocar
      const otherFoot = tA[5 - limb] || tA[limb];
      const shift = otherFoot ? mul(norm([otherFoot.ik[0] - P0[0], 0, 0]), 0.04) : [0, 0, 0];
      const Ps = add(P0, shift);
      if (local < 0.3) P = lerp(P0, Ps, smooth(local / 0.3));
      else P = lerp(Ps, P1, smooth((local - 0.3) / 0.7));
      lt = smoother(clamp((local - 0.18) / 0.6, 0, 1));
      lift = 0.07;
    }
    const a = clamp(local, 0, 1);
    const up = norm(lerp(prev.pose.up, cur.pose.up, smooth(a)));
    const right = norm(lerp(prev.pose.right, cur.pose.right, smooth(a)));
    // objetivos: extremidades fijas usan el estado nuevo (= viejo salvo la que se mueve)
    const targets = [];
    for (let l = 0; l < 4; l++) {
      if (l !== limb) {
        targets.push(tB[l] || this.flagTarget(l, P, up, right));
        continue;
      }
      const from = tA[l] || this.flagTarget(l, P, up, right);
      const to = tB[l] || this.flagTarget(l, P, up, right);
      const ik = madd(lerp(from.ik, to.ik, lt), n0, lift * Math.sin(Math.PI * lt));
      const tip = madd(lerp(from.tip, to.tip, lt), n0, lift * Math.sin(Math.PI * lt));
      targets.push({ ik, tip, moving: true, free: lt > 0 && lt < 1 });
    }
    const moveTarget = cur.to >= 0 ? this.spots[cur.to] : null;
    const look = moveTarget && local < 1 ? moveTarget.center : (this.steps[k + 1] && this.steps[k + 1].to >= 0 ? this.spots[this.steps[k + 1].to].center : null);
    const rig = this.solveRig(P, up, right, targets, look);
    rig.k = k; rig.local = local; rig.limb = limb; rig.moving = local < 1;
    rig.limbPos = targets[limb] ? targets[limb].tip : null;
    rig.targetSpot = moveTarget;
    return rig;
  }

  rigStatic(step) {
    const targets = this.targetsFor(step.state).map((t, l) => t || this.flagTarget(l, step.pose.P, step.pose.up, step.pose.right));
    const next = this.steps[step.index + 1];
    const look = next && next.to >= 0 ? this.spots[next.to].center : null;
    const rig = this.solveRig(step.pose.P, step.pose.up, step.pose.right, targets, look);
    rig.k = step.index; rig.local = 1; rig.limb = -1; rig.moving = false;
    return rig;
  }

  solveRig(P, up, right, targets, lookAt) {
    const d = this.dims;
    const fwd = norm(cross(up, right)); // hacia la pared
    const n = mul(fwd, -1);
    const chest = madd(P, up, d.torso);
    const shL = madd(chest, right, -d.shoulderW / 2), shR = madd(chest, right, d.shoulderW / 2);
    const hipL = madd(madd(P, right, -d.hipW / 2), up, -d.pelvisDrop), hipR = madd(madd(P, right, d.hipW / 2), up, -d.pelvisDrop);
    const headBase = madd(madd(chest, up, d.neck * 0.95), n, 0.01);
    const head = madd(madd(headBase, up, d.headR * 0.95), n, 0.012);
    const look = lookAt ? lookAt : madd(head, fwd, 1);
    // polos: codos hacia abajo y fuera; rodillas hacia fuera y separadas de la pared
    const poleArm = (side) => add(add(mul(up, -1), mul(right, side * 0.55)), mul(n, 0.55));
    const poleLeg = (side) => add(add(mul(right, side * 0.85), mul(n, 0.9)), mul(up, 0.25));
    const arm = (sh, t, side) => twoBoneIK(sh, t.ik, d.upper, d.fore, poleArm(side));
    const leg = (hp, t, side) => twoBoneIK(hp, t.ik, d.thigh, d.shank, poleLeg(side));
    const aL = arm(shL, targets[0], -1), aR = arm(shR, targets[1], 1);
    const lL = leg(hipL, targets[2], -1), lR = leg(hipR, targets[3], 1);
    const tipOrDefault = (ik, end, tip) => (tip ? add(end, sub(tip, ik)) : end);
    const footUp = (t) => {
      const wp = this.wall.project(t.tip);
      return norm(lerp(wp.up, [0, 1, 0], 0.5));
    };
    return {
      P, up, right, fwd, n,
      joints: {
        pelvis: P, chest, up, fwd,
        shL, shR, hipL, hipR, headBase, head, look,
        elL: aL.mid, elR: aR.mid, wrL: aL.end, wrR: aR.end,
        gripL: tipOrDefault(targets[0].ik, aL.end, targets[0].tip),
        gripR: tipOrDefault(targets[1].ik, aR.end, targets[1].tip),
        knL: lL.mid, knR: lR.mid, anL: lL.end, anR: lR.end,
        toeL: tipOrDefault(targets[2].ik, lL.end, targets[2].tip),
        toeR: tipOrDefault(targets[3].ik, lR.end, targets[3].tip),
        footUpL: footUp(targets[2]), footUpR: footUp(targets[3]),
      },
      reach: [aL.reached, aR.reached, lL.reached, lR.reached],
    };
  }
}

export { dist };

// Modelo geométrico del muro: perfil con uno o dos tramos de inclinación.
// Ejes del mundo: x → derecha, y → arriba, z → hacia el escalador (fuera del muro).
// Ángulo positivo = desplome; negativo = placa.

import { dot, sub, madd } from './vec.js';

const RAD = Math.PI / 180;

export class Wall {
  /**
   * @param {{angle:number, kink?:boolean, kinkHeight?:number, angle2?:number}} cfg
   */
  constructor(cfg = {}) {
    const a1 = (cfg.angle ?? 0) * RAD;
    const useKink = !!cfg.kink;
    const a2 = (useKink ? cfg.angle2 ?? cfg.angle ?? 0 : cfg.angle ?? 0) * RAD;
    const kv = useKink ? Math.max(0.3, cfg.kinkHeight ?? 2) : 1e6;
    this.cfg = { ...cfg };
    this.segs = [];
    const s1 = { v0: 0, v1: kv, a: a1, origin: [0, 0, 0] };
    s1.up = [0, Math.cos(a1), Math.sin(a1)];
    s1.n = [0, -Math.sin(a1), Math.cos(a1)];
    this.segs.push(s1);
    if (useKink) {
      const o = [0, kv * Math.cos(a1), kv * Math.sin(a1)];
      const s2 = { v0: kv, v1: 1e6, a: a2, origin: o };
      s2.up = [0, Math.cos(a2), Math.sin(a2)];
      s2.n = [0, -Math.sin(a2), Math.cos(a2)];
      this.segs.push(s2);
    }
  }

  seg(v) {
    return v <= this.segs[0].v1 || this.segs.length === 1 ? this.segs[0] : this.segs[1];
  }

  /** Punto de la superficie para coordenadas de muro (u: horizontal, v: a lo largo del muro). */
  point(u, v, d = 0) {
    const s = this.seg(v);
    const t = v - s.v0;
    return [u, s.origin[1] + s.up[1] * t + s.n[1] * d, s.origin[2] + s.up[2] * t + s.n[2] * d];
  }

  normal(v) { return this.seg(v).n; }
  up(v) { return this.seg(v).up; }

  /** Proyección de un punto 3D: {u, v, d (distancia con signo, + delante del muro), n, up}. */
  project(p) {
    let best = null;
    for (const s of this.segs) {
      const rel = sub(p, s.origin);
      let t = dot(rel, s.up);
      const vRaw = s.v0 + t;
      const v = Math.min(Math.max(vRaw, s.v0), s.v1);
      const q = madd([p[0], s.origin[1], s.origin[2]], s.up, v - s.v0);
      const dd = Math.hypot(p[1] - q[1], p[2] - q[2]);
      const sign = dot(sub(p, q), s.n) >= 0 ? 1 : -1;
      const cand = { u: p[0], v, d: sign * dd, n: s.n, up: s.up, dd };
      if (!best || dd < best.dd) best = cand;
    }
    return best;
  }

  /** Altura vertical (y) correspondiente a una coordenada v. */
  heightAt(v) { return this.point(0, v)[1]; }
}

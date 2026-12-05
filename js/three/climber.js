// Escalador procedural: maniquí paramétrico con huesos rígidos (cápsulas) y un torso con volumen
// real (secciones elípticas a partir de las siluetas del escaneo corporal). Se coloca a partir de las
// posiciones de las articulaciones calculadas por la IK.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const Y = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3(), tmpD = new THREE.Vector3();

/** Aspecto por defecto (sin avatar). */
export function defaultLook(d) {
  const H = d.H;
  return {
    colors: { skin: '#e2bfa3', hair: '#1d2330', top: '#2f7cf6', bottom: '#2b313c', shoes: '#1b1f27', sleeves: 'short', legs: 'long' },
    shape: {
      chestW: d.shoulderW * 1.02, chestD: d.shoulderW * 0.62, waistW: d.shoulderW * 0.82, waistD: d.shoulderW * 0.58,
      hipsW: d.shoulderW * 0.95, hipsD: d.shoulderW * 0.64, thighW: 0.085 * H, thighD: 0.09 * H, calfW: 0.06 * H, calfD: 0.066 * H,
      upperArmW: 0.06 * H, forearmW: 0.048 * H, neckW: 0.058 * H, headW: 0.09 * H, headD: 0.106 * H,
    },
  };
}

/** Aspecto a partir de un avatar guardado. */
export function lookFromAvatar(av, d) {
  const base = defaultLook(d);
  if (!av) return base;
  return { colors: { ...base.colors, ...(av.colors || {}) }, shape: { ...base.shape, ...(av.shape || {}) } };
}

/** Articulaciones de una postura de pie en A (para la vista previa del avatar). */
export function standingJoints(d) {
  const up = [0, 1, 0], right = [1, 0, 0], fwd = [0, 0, 1];
  const P = [0, d.legReach + d.ankleH + d.pelvisDrop, 0];
  const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const chest = add(P, up, d.torso);
  const shL = add(chest, right, -d.shoulderW / 2), shR = add(chest, right, d.shoulderW / 2);
  const hipL = add(add(P, right, -d.hipW / 2), up, -d.pelvisDrop), hipR = add(add(P, right, d.hipW / 2), up, -d.pelvisDrop);
  const arm = (sh, s) => {
    const a = (12 * Math.PI) / 180;
    const dir = [s * Math.sin(a), -Math.cos(a), 0];
    const el = add(sh, dir, d.upper), wr = add(el, dir, d.fore);
    return { el, wr, grip: add(wr, dir, d.hand * 0.5) };
  };
  const L = arm(shL, -1), R = arm(shR, 1);
  const leg = (hp, s) => {
    const kn = add(hp, [s * 0.01, -d.thigh, 0.01]);
    const an = add(kn, [0, -d.shank, 0]);
    return { kn, an, toe: add(add(an, [0, -d.ankleH * 0.7, 0]), fwd, d.foot * 0.7) };
  };
  const LL = leg(hipL, -1), LR = leg(hipR, 1);
  const headBase = add(chest, up, d.neck * 0.95);
  const head = add(headBase, up, d.headR * 0.95);
  return {
    pelvis: P, chest, up, fwd, shL, shR, hipL, hipR, headBase, head, look: add(head, fwd, 2),
    elL: L.el, elR: R.el, wrL: L.wr, wrR: R.wr, gripL: L.grip, gripR: R.grip,
    knL: LL.kn, knR: LR.kn, anL: LL.an, anR: LR.an, toeL: LL.toe, toeR: LR.toe, footUpL: up, footUpR: up,
  };
}

/** Torso con volumen: anillos elípticos interpolados, color de camiseta y pantalón con vertex colors. */
function torsoGeometry(d, s, topColor, bottomColor) {
  const T = d.torso;
  const upperArmR = s.upperArmW / 2;
  const rings = [
    { y: -0.17 * T, a: s.hipsW * 0.36, b: s.hipsD * 0.36, z: 0.05 * s.hipsD, c: 0 },
    { y: -0.07 * T, a: s.hipsW * 0.49, b: s.hipsD * 0.47, z: 0.08 * s.hipsD, c: 0 },
    { y: 0.1 * T, a: s.hipsW * 0.47, b: s.hipsD * 0.46, z: 0.05 * s.hipsD, c: 0 },
    { y: 0.1 * T, a: s.hipsW * 0.47, b: s.hipsD * 0.46, z: 0.05 * s.hipsD, c: 1 },
    { y: 0.42 * T, a: s.waistW * 0.5, b: s.waistD * 0.5, z: 0, c: 1 },
    { y: 0.72 * T, a: s.chestW * 0.5, b: s.chestD * 0.5, z: -0.06 * s.chestD, c: 1 },
    { y: 0.9 * T, a: d.shoulderW * 0.5 + upperArmR * 0.55, b: s.chestD * 0.44, z: -0.02 * s.chestD, c: 1 },
    { y: 1.0 * T, a: d.shoulderW * 0.36, b: s.chestD * 0.32, z: 0, c: 1 },
    { y: 1.05 * T, a: s.neckW * 0.62, b: s.neckW * 0.6, z: 0, c: 1 },
  ];
  const N = 28;
  const pos = [], col = [], idx = [];
  const ct = new THREE.Color(topColor), cb = new THREE.Color(bottomColor);
  for (const r of rings) {
    const c = r.c ? ct : cb;
    for (let i = 0; i < N; i++) {
      const th = (i / N) * Math.PI * 2;
      pos.push(Math.cos(th) * r.a, r.y, r.z + Math.sin(th) * r.b);
      col.push(c.r, c.g, c.b);
    }
  }
  for (let k = 0; k < rings.length - 1; k++) {
    if (k === 2) continue; // costura entre pantalón y camiseta (anillos duplicados)
    for (let i = 0; i < N; i++) {
      const a = k * N + i, b = k * N + ((i + 1) % N), c = (k + 1) * N + i, e = (k + 1) * N + ((i + 1) % N);
      idx.push(a, b, c, b, e, c);
    }
  }
  // tapas
  const addCap = (k, y, z, color, flip) => {
    const center = pos.length / 3;
    pos.push(0, y, z); col.push(color.r, color.g, color.b);
    for (let i = 0; i < N; i++) {
      const a = k * N + i, b = k * N + ((i + 1) % N);
      if (flip) idx.push(center, a, b); else idx.push(center, b, a);
    }
  };
  addCap(0, rings[0].y - 0.02 * T, rings[0].z, cb, true);
  addCap(rings.length - 1, rings[rings.length - 1].y, 0, ct, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export class Climber {
  constructor(dims, look) {
    this.group = new THREE.Group();
    this.group.name = 'Escalador';
    this.mats = [];
    this.build(dims, look || defaultLook(dims));
  }

  mat(color, rough = 0.7, extra = {}) {
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });
    this.mats.push(m);
    return m;
  }

  dispose() {
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    this.mats.forEach((m) => m.dispose());
  }

  bone(len, radius, mat, name) {
    const g = new THREE.CapsuleGeometry(radius, Math.max(0.001, len), 6, 14);
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true; m.receiveShadow = true;
    m.name = name;
    m.userData.len = len;
    this.group.add(m);
    return m;
  }

  build(d, look) {
    this.dispose();
    this.mats = [];
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.d = d;
    this.look = look;
    const c = look.colors, s = look.shape, H = d.H;
    const skin = this.mat(c.skin, 0.6), top = this.mat(c.top, 0.72), bottom = this.mat(c.bottom, 0.85);
    const shoe = this.mat(c.shoes, 0.55), rand = this.mat('#ff5a36', 0.5), hair = this.mat(c.hair, 0.9), bag = this.mat('#f2b134', 0.75);
    const upperArmMat = c.sleeves === 'none' ? skin : top;
    const foreMat = c.sleeves === 'long' ? top : skin;
    const shinMat = c.legs === 'short' ? skin : bottom;
    const rUA = s.upperArmW / 2, rFA = s.forearmW / 2;
    const rT = (s.thighW + s.thighD) / 4, rC = (s.calfW + s.calfD) / 4;
    // torso con volumen
    const torsoMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
    this.mats.push(torsoMat);
    const torso = new THREE.Mesh(torsoGeometry(d, s, c.top, c.bottom), torsoMat);
    torso.castShadow = true; torso.receiveShadow = true; torso.name = 'torso';
    this.group.add(torso);
    this.parts = {
      torso,
      neck: this.bone(d.neck * 0.9, s.neckW * 0.42, skin, 'neck'),
      upperL: this.bone(d.upper * 0.82, rUA, upperArmMat, 'upperL'),
      upperR: this.bone(d.upper * 0.82, rUA, upperArmMat, 'upperR'),
      foreL: this.bone(d.fore * 0.86, rFA, foreMat, 'foreL'),
      foreR: this.bone(d.fore * 0.86, rFA, foreMat, 'foreR'),
      handL: this.bone(d.hand * 0.42, rFA * 0.85, skin, 'handL'),
      handR: this.bone(d.hand * 0.42, rFA * 0.85, skin, 'handR'),
      thighL: this.bone(d.thigh * 0.8, rT, bottom, 'thighL'),
      thighR: this.bone(d.thigh * 0.8, rT, bottom, 'thighR'),
      shinL: this.bone(d.shank * 0.86, rC, shinMat, 'shinL'),
      shinR: this.bone(d.shank * 0.86, rC, shinMat, 'shinR'),
    };
    // rodillas/codos suaves
    for (const [k, r, m] of [['kneeL', rC * 1.02, shinMat], ['kneeR', rC * 1.02, shinMat], ['elbowL', rFA * 1.05, foreMat], ['elbowR', rFA * 1.05, foreMat]]) {
      const j = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), m);
      j.castShadow = true; this.group.add(j); this.parts[k] = j;
    }
    // cabeza
    const head = new THREE.Group();
    head.name = 'cabeza';
    const hw = s.headW / 2, hh = d.headR * 1.08, hd = s.headD / 2;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 20), skin);
    skull.scale.set(hw, hh, hd);
    skull.castShadow = true;
    const hairM = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.62), hair);
    hairM.scale.set(hw * 1.06, hh * 1.04, hd * 1.06);
    hairM.position.set(0, hh * 0.05, -hd * 0.08);
    hairM.rotation.x = -0.75;
    hairM.castShadow = true;
    const nose = new THREE.Mesh(new THREE.SphereGeometry(hh * 0.15, 10, 8), skin);
    nose.position.set(0, -hh * 0.06, hd * 0.95);
    const earGeo = new THREE.SphereGeometry(hh * 0.16, 8, 8);
    const earL = new THREE.Mesh(earGeo, skin), earR = new THREE.Mesh(earGeo, skin);
    earL.position.set(-hw * 0.98, -hh * 0.05, 0); earR.position.set(hw * 0.98, -hh * 0.05, 0);
    earL.scale.set(0.45, 1, 0.8); earR.scale.set(0.45, 1, 0.8);
    head.add(skull, hairM, nose, earL, earR);
    this.group.add(head);
    this.parts.head = head;
    // pies (gatos)
    const shoeGeo = new RoundedBoxGeometry(0.055 * H, 0.05 * H, d.foot, 3, 0.018 * H);
    const randGeo = new RoundedBoxGeometry(0.058 * H, 0.016 * H, d.foot * 1.02, 2, 0.006 * H);
    for (const side of ['L', 'R']) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(shoeGeo, shoe); body.castShadow = true;
      const r = new THREE.Mesh(randGeo, rand); r.position.y = -0.018 * H;
      g.add(body, r);
      this.group.add(g);
      this.parts['foot' + side] = g;
    }
    const bagM = new THREE.Mesh(new THREE.CylinderGeometry(0.03 * H, 0.026 * H, 0.06 * H, 14), bag);
    bagM.castShadow = true;
    this.group.add(bagM);
    this.parts.bag = bagM;
  }

  placeBone(mesh, a, b) {
    tmpD.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const L = tmpD.length() || 1e-6;
    tmpD.multiplyScalar(1 / L);
    mesh.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    mesh.quaternion.setFromUnitVectors(Y, tmpD);
    const s = Math.max(0.6, Math.min(1.35, L / (mesh.userData.len + 1e-6)));
    mesh.scale.set(1, s > 1 ? 1 + (s - 1) * 0.9 : 1, 1);
  }

  update(j) {
    const p = this.parts;
    // torso rígido orientado con la cadera
    const up = new THREE.Vector3(...j.up).normalize();
    const fwd = new THREE.Vector3(...j.fwd).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    const back = fwd.clone().negate();
    const up2 = new THREE.Vector3().crossVectors(back, right).normalize();
    p.torso.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up2, back));
    p.torso.position.set(j.pelvis[0], j.pelvis[1], j.pelvis[2]);
    this.placeBone(p.neck, j.chest, j.headBase);
    this.placeBone(p.upperL, j.shL, j.elL);
    this.placeBone(p.upperR, j.shR, j.elR);
    this.placeBone(p.foreL, j.elL, j.wrL);
    this.placeBone(p.foreR, j.elR, j.wrR);
    this.placeHand(p.handL, j.wrL, j.gripL);
    this.placeHand(p.handR, j.wrR, j.gripR);
    this.placeBone(p.thighL, j.hipL, j.knL);
    this.placeBone(p.thighR, j.hipR, j.knR);
    this.placeBone(p.shinL, j.knL, j.anL);
    this.placeBone(p.shinR, j.knR, j.anR);
    p.kneeL.position.set(...j.knL); p.kneeR.position.set(...j.knR);
    p.elbowL.position.set(...j.elL); p.elbowR.position.set(...j.elR);
    this.placeFoot(p.footL, j.anL, j.toeL, j.footUpL);
    this.placeFoot(p.footR, j.anR, j.toeR, j.footUpR);
    p.head.position.set(j.head[0], j.head[1], j.head[2]);
    p.head.up.set(j.up[0], j.up[1], j.up[2]);
    tmpA.set(j.look[0], j.look[1], j.look[2]);
    p.head.lookAt(tmpA);
    const H = this.d.H;
    p.bag.position.set(j.pelvis[0] - j.fwd[0] * 0.09 * H + j.up[0] * 0.03, j.pelvis[1] - j.fwd[1] * 0.09 * H + j.up[1] * 0.03, j.pelvis[2] - j.fwd[2] * 0.09 * H + j.up[2] * 0.03);
    p.bag.quaternion.setFromUnitVectors(Y, up);
  }

  placeHand(mesh, wr, grip) {
    tmpD.set(grip[0] - wr[0], grip[1] - wr[1], grip[2] - wr[2]);
    const L = tmpD.length() || 1e-6;
    tmpD.multiplyScalar(1 / L);
    const len = this.d.hand * 0.55;
    mesh.position.set(wr[0] + tmpD.x * len * 0.5, wr[1] + tmpD.y * len * 0.5, wr[2] + tmpD.z * len * 0.5);
    mesh.quaternion.setFromUnitVectors(Y, tmpD);
  }

  placeFoot(group, an, toe, up) {
    const U = this._u || (this._u = new THREE.Vector3());
    const F = this._f || (this._f = new THREE.Vector3());
    const R = this._r || (this._r = new THREE.Vector3());
    const U2 = this._u2 || (this._u2 = new THREE.Vector3());
    const M = this._m || (this._m = new THREE.Matrix4());
    U.set(up[0], up[1], up[2]).normalize();
    F.set(toe[0] - an[0], toe[1] - an[1], toe[2] - an[2]);
    F.addScaledVector(U, -F.dot(U));
    if (F.lengthSq() < 1e-8) F.set(0, 0, -1);
    F.normalize();
    R.crossVectors(U, F).normalize();
    U2.crossVectors(F, R).normalize();
    M.makeBasis(R, U2, F);
    group.quaternion.setFromRotationMatrix(M);
    const d = this.d;
    const k = d.foot * 0.25, lift = 0.025 * d.H;
    group.position.set(an[0] - U2.x * d.ankleH + F.x * k + U2.x * lift, an[1] - U2.y * d.ankleH + F.y * k + U2.y * lift, an[2] - U2.z * d.ankleH + F.z * k + U2.z * lift);
  }
}

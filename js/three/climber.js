// Escalador procedural: maniquí paramétrico con huesos rígidos (cápsulas) que se colocan
// a partir de las posiciones de las articulaciones calculadas por la IK.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const Y = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3(), tmpD = new THREE.Vector3();

export class Climber {
  constructor(dims) {
    this.group = new THREE.Group();
    this.group.name = 'Escalador';
    this.mats = {
      skin: new THREE.MeshStandardMaterial({ color: 0xe2bfa3, roughness: 0.62, metalness: 0.0 }),
      shirt: new THREE.MeshStandardMaterial({ color: 0x2f7cf6, roughness: 0.7 }),
      shirt2: new THREE.MeshStandardMaterial({ color: 0x2563d6, roughness: 0.7 }),
      pants: new THREE.MeshStandardMaterial({ color: 0x2b313c, roughness: 0.85 }),
      shoe: new THREE.MeshStandardMaterial({ color: 0x1b1f27, roughness: 0.55 }),
      rand: new THREE.MeshStandardMaterial({ color: 0xff5a36, roughness: 0.5 }),
      hair: new THREE.MeshStandardMaterial({ color: 0x1d2330, roughness: 0.9 }),
      bag: new THREE.MeshStandardMaterial({ color: 0xf2b134, roughness: 0.75 }),
    };
    this.build(dims);
  }

  dispose() {
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    Object.values(this.mats).forEach((m) => m.dispose());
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

  build(d) {
    // limpiar
    while (this.group.children.length) {
      const c = this.group.children.pop();
      c.traverse((o) => o.geometry && o.geometry.dispose());
    }
    this.d = d;
    const H = d.H;
    this.parts = {
      pelvis: this.bone(d.hipW * 0.9, 0.06 * H, this.mats.pants, 'pelvis'),
      abdomen: this.bone(d.torso * 0.62, 0.072 * H, this.mats.shirt, 'abdomen'),
      chest: this.bone(d.shoulderW * 0.72, 0.07 * H, this.mats.shirt, 'chest'),
      neck: this.bone(d.neck * 0.9, 0.024 * H, this.mats.skin, 'neck'),
      upperL: this.bone(d.upper * 0.8, 0.033 * H, this.mats.shirt2, 'upperL'),
      upperR: this.bone(d.upper * 0.8, 0.033 * H, this.mats.shirt2, 'upperR'),
      foreL: this.bone(d.fore * 0.86, 0.026 * H, this.mats.skin, 'foreL'),
      foreR: this.bone(d.fore * 0.86, 0.026 * H, this.mats.skin, 'foreR'),
      handL: this.bone(d.hand * 0.42, 0.024 * H, this.mats.skin, 'handL'),
      handR: this.bone(d.hand * 0.42, 0.024 * H, this.mats.skin, 'handR'),
      thighL: this.bone(d.thigh * 0.82, 0.047 * H, this.mats.pants, 'thighL'),
      thighR: this.bone(d.thigh * 0.82, 0.047 * H, this.mats.pants, 'thighR'),
      shinL: this.bone(d.shank * 0.86, 0.035 * H, this.mats.pants, 'shinL'),
      shinR: this.bone(d.shank * 0.86, 0.035 * H, this.mats.pants, 'shinR'),
    };
    // cabeza
    const head = new THREE.Group();
    head.name = 'cabeza';
    const skull = new THREE.Mesh(new THREE.SphereGeometry(d.headR, 24, 18), this.mats.skin);
    skull.scale.set(0.92, 1.1, 1.0);
    skull.castShadow = true;
    const hair = new THREE.Mesh(new THREE.SphereGeometry(d.headR * 1.05, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), this.mats.hair);
    hair.scale.set(0.95, 1.1, 1.04);
    hair.position.set(0, d.headR * 0.05, -d.headR * 0.1);
    hair.rotation.x = -0.75;
    hair.castShadow = true;
    const nose = new THREE.Mesh(new THREE.SphereGeometry(d.headR * 0.16, 10, 8), this.mats.skin);
    nose.position.set(0, -d.headR * 0.05, d.headR * 0.95);
    head.add(skull, hair, nose);
    this.group.add(head);
    this.parts.head = head;
    // pies (gatos de escalada)
    const shoeGeo = new RoundedBoxGeometry(0.055 * H, 0.05 * H, d.foot, 3, 0.018 * H);
    for (const side of ['L', 'R']) {
      const shoe = new THREE.Group();
      const body = new THREE.Mesh(shoeGeo, this.mats.shoe);
      body.castShadow = true;
      const rand = new THREE.Mesh(new RoundedBoxGeometry(0.058 * H, 0.016 * H, d.foot * 1.02, 2, 0.006 * H), this.mats.rand);
      rand.position.y = -0.018 * H;
      shoe.add(body, rand);
      this.group.add(shoe);
      this.parts['foot' + side] = shoe;
    }
    // bolsa de magnesio
    const bag = new THREE.Mesh(new THREE.CylinderGeometry(0.03 * H, 0.026 * H, 0.06 * H, 14), this.mats.bag);
    bag.castShadow = true;
    this.group.add(bag);
    this.parts.bag = bag;
  }

  placeBone(mesh, a, b, offsetA = 0.5) {
    tmpD.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const L = tmpD.length() || 1e-6;
    tmpD.multiplyScalar(1 / L);
    const len = mesh.userData.len;
    // centrar la cápsula de longitud fija entre a y b
    const t = offsetA;
    tmpA.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
    mesh.position.copy(tmpA);
    mesh.quaternion.setFromUnitVectors(Y, tmpD);
    // estirar levemente si el hueso real es más largo (evita huecos)
    const s = Math.max(0.6, Math.min(1.35, L / (len + 1e-6)));
    mesh.scale.set(1, s > 1 ? 1 + (s - 1) * 0.9 : 1, 1);
  }

  /** j: posiciones de articulaciones (arrays [x,y,z]) y ejes del torso. */
  update(j) {
    const p = this.parts;
    this.placeBone(p.pelvis, j.hipL, j.hipR);
    const absTop = [j.chest[0] - j.up[0] * this.d.torso * 0.12, j.chest[1] - j.up[1] * this.d.torso * 0.12, j.chest[2] - j.up[2] * this.d.torso * 0.12];
    this.placeBone(p.abdomen, j.pelvis, absTop);
    this.placeBone(p.chest, j.shL, j.shR);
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
    this.placeFoot(p.footL, j.anL, j.toeL, j.footUpL);
    this.placeFoot(p.footR, j.anR, j.toeR, j.footUpR);
    // cabeza: mira hacia el objetivo
    p.head.position.set(j.head[0], j.head[1], j.head[2]);
    tmpA.set(j.look[0], j.look[1], j.look[2]);
    p.head.up.set(j.up[0], j.up[1], j.up[2]);
    p.head.lookAt(tmpA);
    // bolsa de magnesio en la parte baja de la espalda
    const back = [j.pelvis[0] - j.fwd[0] * 0.09 * this.d.H + j.up[0] * 0.03, j.pelvis[1] - j.fwd[1] * 0.09 * this.d.H + j.up[1] * 0.03, j.pelvis[2] - j.fwd[2] * 0.09 * this.d.H + j.up[2] * 0.03];
    p.bag.position.set(back[0], back[1], back[2]);
    p.bag.quaternion.setFromUnitVectors(Y, tmpD.set(j.up[0], j.up[1], j.up[2]));
  }

  placeHand(mesh, wr, grip) {
    // la mano va de la muñeca hacia el punto de agarre con longitud fija
    tmpD.set(grip[0] - wr[0], grip[1] - wr[1], grip[2] - wr[2]);
    const L = tmpD.length() || 1e-6;
    tmpD.multiplyScalar(1 / L);
    const len = this.d.hand * 0.55;
    tmpB.set(wr[0] + tmpD.x * len * 0.5, wr[1] + tmpD.y * len * 0.5, wr[2] + tmpD.z * len * 0.5);
    mesh.position.copy(tmpB);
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
    // la planta queda bajo el tobillo; el talón, un 25 % del pie por detrás
    const d = this.d;
    const sole = [an[0] - U2.x * d.ankleH, an[1] - U2.y * d.ankleH, an[2] - U2.z * d.ankleH];
    const k = d.foot * 0.25, lift = 0.025 * d.H;
    group.position.set(sole[0] + F.x * k + U2.x * lift, sole[1] + F.y * k + U2.y * lift, sole[2] + F.z * k + U2.z * lift);
  }
}

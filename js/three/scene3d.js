// Escena 3D: muro (con perfil e inclinación), presas con volumen texturizadas desde la foto,
// colchoneta, luces, cámara orbital y efectos de ayuda (anillo objetivo y trayectoria).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const LIMB_COLORS = [0x4fb6ff, 0xff8a5c, 0x6ee08a, 0xc084fc];
const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);

function plywoodTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#cfc9bd';
  g.fillRect(0, 0, 512, 512);
  // vetas suaves
  for (let i = 0; i < 220; i++) {
    g.strokeStyle = `rgba(${150 + Math.random() * 40},${140 + Math.random() * 30},${120 + Math.random() * 20},0.08)`;
    g.lineWidth = 1 + Math.random() * 2;
    const y = Math.random() * 512;
    g.beginPath(); g.moveTo(0, y);
    g.bezierCurveTo(170, y + (Math.random() - 0.5) * 20, 340, y + (Math.random() - 0.5) * 20, 512, y + (Math.random() - 0.5) * 10);
    g.stroke();
  }
  // tuercas (rejilla de 6×6 por panel de 1.22 m)
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
    const x = (i + 0.5) * (512 / 6), y = (j + 0.5) * (512 / 6);
    g.fillStyle = 'rgba(60,55,50,0.85)';
    g.beginPath(); g.arc(x, y, 3.2, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(120,115,105,0.6)'; g.lineWidth = 1.2;
    g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2); g.stroke();
  }
  g.strokeStyle = 'rgba(70,64,56,0.6)'; g.lineWidth = 3;
  g.strokeRect(1.5, 1.5, 509, 509);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

function labelTexture(text, { bg = '#f4f4f0', fg = '#15171a', w = 256, h = 96, font = 'bold 64px Inter, sans-serif', radius = 10 } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = bg;
  g.beginPath();
  g.roundRect ? g.roundRect(4, 4, w - 8, h - 8, radius) : g.rect(4, 4, w - 8, h - 8);
  g.fill();
  g.fillStyle = fg; g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2 + 3);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function numberTexture(n) {
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(14,16,19,0.86)';
  g.beginPath(); g.arc(48, 48, 40, 0, Math.PI * 2); g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 5; g.stroke();
  g.fillStyle = '#fff'; g.font = 'bold 44px Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(n), 48, 51);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f1216);
    scene.fog = new THREE.Fog(0x0f1216, 14, 32);
    this.scene = scene;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.45;

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 80);
    this.camera.position.set(0, 2, 6);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.8;
    this.controls.maxDistance = 16;
    this.controls.maxPolarAngle = Math.PI * 0.53;
    this.controls.target.set(0, 1.8, 0);
    this.controls.addEventListener('start', () => { this.userOrbiting = true; this.camAnim = null; });
    this.controls.addEventListener('end', () => { this.userOrbiting = false; });

    // luces
    const hemi = new THREE.HemisphereLight(0xe8eefc, 0x3a3328, 0.85);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xfff3e2, 2.3);
    key.position.set(-3, 6.5, 6);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4;
    scene.add(key, key.target);
    this.key = key;
    const fill = new THREE.DirectionalLight(0xbcd2ff, 0.55);
    fill.position.set(5, 3, 4);
    scene.add(fill);

    // suelo
    const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 48), new THREE.MeshStandardMaterial({ color: 0x14171c, roughness: 0.95 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.GridHelper(40, 40, 0x2a313b, 0x1b2027);
    grid.position.y = 0.002;
    grid.material.transparent = true;
    grid.material.opacity = 0.5;
    scene.add(grid);

    this.wallGroup = new THREE.Group(); this.wallGroup.name = 'Muro';
    this.holdGroup = new THREE.Group(); this.holdGroup.name = 'Presas';
    this.markerGroup = new THREE.Group(); this.markerGroup.name = 'Marcas';
    this.numberGroup = new THREE.Group(); this.numberGroup.name = 'Números';
    this.fxGroup = new THREE.Group();
    this.padGroup = new THREE.Group(); this.padGroup.name = 'Colchoneta';
    scene.add(this.wallGroup, this.holdGroup, this.markerGroup, this.numberGroup, this.fxGroup, this.padGroup);

    this.plywood = plywoodTexture();
    this.matWall = new THREE.MeshStandardMaterial({ map: this.plywood, roughness: 0.9, side: THREE.DoubleSide });
    this.matWallSide = new THREE.MeshStandardMaterial({ color: 0x343a44, roughness: 0.85 });
    this.matPhoto = new THREE.MeshStandardMaterial({ roughness: 0.88, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    this.matHoldPhoto = new THREE.MeshStandardMaterial({ roughness: 0.62 });
    this.matHoldSolid = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.55 });
    this.matHoldFoot = new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.6 });

    // anillo objetivo + trayectoria
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 10, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthTest: false }));
    this.ring.renderOrder = 10;
    this.ring.visible = false;
    this.ringNext = new THREE.Mesh(new THREE.TorusGeometry(1, 0.045, 8, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthTest: false }));
    this.ringNext.renderOrder = 9;
    this.ringNext.visible = false;
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 32), 3));
    this.trail = new THREE.Line(trailGeo, new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.05, gapSize: 0.035, transparent: true, opacity: 0.9, depthTest: false }));
    this.trail.renderOrder = 11;
    this.trail.visible = false;
    this.trail.frustumCulled = false;
    this.fxGroup.add(this.ring, this.ringNext, this.trail);

    this.photoMode = true;
    this.follow = true;
    this.showNumbers = true;
    this.lastT = 0;
    this.onFrame = null;
    this.running = false;
    this.camAnim = null;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement);
    this.resize();
  }

  resize() {
    const el = this.canvas.parentElement;
    const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastT = performance.now();
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      const now = performance.now();
      const dt = Math.min(0.05, (now - this.lastT) / 1000);
      this.lastT = now;
      if (this.onFrame) this.onFrame(dt);
      this.updateCamera(dt);
      this.controls.update();
      const t = performance.now() / 1000;
      if (this.ring.visible) { const s = this.ring.userData.base * (1 + 0.08 * Math.sin(t * 6)); this.ring.scale.setScalar(s); }
      if (this.ringNext.visible) { const s = this.ringNext.userData.base * (1 + 0.05 * Math.sin(t * 3)); this.ringNext.scale.setScalar(s); }
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  stop() { this.running = false; cancelAnimationFrame(this.raf); }

  clearGroup(g) {
    while (g.children.length) {
      const c = g.children.pop();
      c.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material && o.material.map && o.material.userData.ownMap) o.material.map.dispose();
        if (o.material && o.material.userData.own) o.material.dispose();
      });
    }
  }

  /**
   * Construye el muro y las presas.
   * model: {wall, extent:{u0,u1,v1}, tex:{canvas,u0,u1,v0,v1}|null, relief|null, holds:[], holdColor}
   */
  setModel(model) {
    this.model = model;
    const { wall, extent } = model;
    this.clearGroup(this.wallGroup); this.clearGroup(this.holdGroup); this.clearGroup(this.markerGroup); this.clearGroup(this.numberGroup); this.clearGroup(this.padGroup);
    const reliefAt = model.relief ? model.relief.at : () => 0;

    // ----- base del muro (contrachapado) -----
    const u0 = extent.u0, u1 = extent.u1, vTop = extent.v1;
    const vs = this.vSamples(0, vTop, 48, wall);
    const nu = 2;
    const base = this.gridGeometry(u0, u1, vs, nu, (u, v) => wall.point(u, v, 0), (u, v) => [u / 1.22, v / 1.22]);
    const baseMesh = new THREE.Mesh(base, this.matWall);
    baseMesh.receiveShadow = true;
    baseMesh.name = 'Superficie';
    this.wallGroup.add(baseMesh);
    // grosor (laterales y techo)
    this.wallGroup.add(this.wallSides(wall, u0, u1, vs, 0.22));

    // ----- capa de foto con relieve -----
    if (model.tex) {
      const t = model.tex;
      if (this.photoTex) this.photoTex.dispose();
      this.photoTex = new THREE.CanvasTexture(t.canvas);
      this.photoTex.colorSpace = THREE.SRGBColorSpace;
      this.photoTex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      this.photoTex.generateMipmaps = true;
      this.photoTex.minFilter = THREE.LinearMipmapLinearFilter;
      this.matPhoto.map = this.photoTex; this.matPhoto.needsUpdate = true;
      this.matHoldPhoto.map = this.photoTex; this.matHoldPhoto.needsUpdate = true;
      const pv0 = Math.max(0, t.v0), pv1 = Math.min(vTop, t.v1);
      if (pv1 > pv0) {
        const aspect = (pv1 - pv0) / Math.max(0.1, t.u1 - t.u0);
        const nU = model.relief ? 150 : 24;
        const pvs = this.vSamples(pv0, pv1, model.relief ? Math.round(nU * aspect) : 24, wall);
        const uvOf = (u, v) => [(u - t.u0) / (t.u1 - t.u0), (v - t.v0) / (t.v1 - t.v0)];
        const g = this.gridGeometry(t.u0, t.u1, pvs, nU, (u, v) => wall.point(u, v, 0.003 + reliefAt(u, v)), uvOf);
        const photo = new THREE.Mesh(g, this.matPhoto);
        photo.receiveShadow = true;
        photo.name = 'Foto';
        this.photoMesh = photo;
        this.wallGroup.add(photo);
      }
    } else this.photoMesh = null;

    // ----- presas -----
    const hc = new THREE.Color(model.holdColor || '#ff7a1a');
    this.matHoldSolid.color.copy(hc);
    this.matHoldFoot.color.copy(hc).lerp(new THREE.Color('#ffffff'), 0.35);
    this.holdMeshes = new Map();
    for (const h of model.holds) {
      if (h.role === 'off') continue;
      const geo = this.domeGeometry(h, wall, model.tex, reliefAt);
      const mesh = new THREE.Mesh(geo, this.photoMode && model.tex ? this.matHoldPhoto : h.role === 'foot' ? this.matHoldFoot : this.matHoldSolid);
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.name = `Presa ${h.num ?? ''}`.trim();
      mesh.userData.role = h.role;
      this.holdGroup.add(mesh);
      this.holdMeshes.set(h.id, mesh);
      // marcas de salida / top
      if (h.role === 'start' || h.role === 'top') {
        const tex = labelTexture(h.role === 'top' ? 'TOP' : 'S', { bg: h.role === 'top' ? '#facc15' : '#34d399' });
        const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, polygonOffset: true, polygonOffsetFactor: -4 });
        mat.userData.own = true; mat.userData.ownMap = true;
        const tape = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.042), mat);
        const vv = h.v - h.size * 0.5 - 0.045;
        const p = wall.point(h.u, vv, 0.006 + reliefAt(h.u, vv));
        tape.position.copy(V(p));
        const n = V(wall.normal(vv));
        tape.lookAt(tape.position.clone().add(n));
        this.markerGroup.add(tape);
      }
      if (h.num != null) {
        const sm = new THREE.SpriteMaterial({ map: numberTexture(h.num), depthTest: false, transparent: true });
        sm.userData.own = true; sm.userData.ownMap = true;
        const sp = new THREE.Sprite(sm);
        sp.scale.setScalar(0.11);
        sp.renderOrder = 5;
        const off = h.size * 0.55 + 0.05;
        sp.position.copy(V(wall.point(h.u + off * 0.75, h.v + off * 0.6, h.depth + 0.04 + reliefAt(h.u, h.v))));
        this.numberGroup.add(sp);
      }
    }
    this.numberGroup.visible = this.showNumbers;
    this.setPhotoMode(this.photoMode);

    // ----- colchoneta -----
    const padW = u1 - u0 + 0.6, padD = 2.0 + Math.max(0, wall.point(0, vTop)[2]) * 0.6;
    const pad = new THREE.Mesh(new RoundedBoxGeometry(padW, 0.32, padD, 3, 0.06), new THREE.MeshStandardMaterial({ color: 0x27303d, roughness: 0.9 }));
    pad.position.set((u0 + u1) / 2, 0.16, padD / 2 + 0.05);
    pad.receiveShadow = true; pad.castShadow = false;
    this.padGroup.add(pad);
    const seamMat = new THREE.MeshStandardMaterial({ color: 0x1b222c, roughness: 1 });
    for (let x = u0 - 0.3 + 1.0; x < u1 + 0.3; x += 1.0) {
      const seam = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.005, padD - 0.1), seamMat);
      seam.position.set(x, 0.322, padD / 2 + 0.05);
      this.padGroup.add(seam);
    }

    // sombra: ajustar cámara de sombras al muro
    const cx = (u0 + u1) / 2;
    const sc = this.key.shadow.camera;
    const half = Math.max(u1 - u0, vTop) * 0.75 + 1;
    sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 0.5; sc.far = 30;
    sc.updateProjectionMatrix();
    this.key.target.position.set(cx, vTop * 0.45, 0);
    this.key.position.set(cx - 3.2, vTop * 0.45 + 5.5, 6.5);
    this.wallInfo = { u0, u1, vTop, wall };
  }

  vSamples(v0, v1, n, wall) {
    const out = [];
    for (let i = 0; i <= n; i++) out.push(v0 + ((v1 - v0) * i) / n);
    const k = wall.segs.length > 1 ? wall.segs[0].v1 : null;
    if (k != null && k > v0 && k < v1 && !out.some((v) => Math.abs(v - k) < 1e-4)) {
      out.push(k);
      out.sort((a, b) => a - b);
    }
    return out;
  }

  gridGeometry(u0, u1, vs, nu, posFn, uvFn) {
    const cols = nu + 1, rows = vs.length;
    const pos = new Float32Array(cols * rows * 3), uv = new Float32Array(cols * rows * 2);
    let p = 0, q = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const u = u0 + ((u1 - u0) * c) / nu, v = vs[r];
        const P = posFn(u, v);
        pos[p++] = P[0]; pos[p++] = P[1]; pos[p++] = P[2];
        const T = uvFn(u, v);
        uv[q++] = T[0]; uv[q++] = T[1];
      }
    }
    const idx = [];
    for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, d = a + cols, e = d + 1;
      idx.push(a, b, d, b, e, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  wallSides(wall, u0, u1, vs, thick) {
    const pos = [], idx = [];
    const add = (p) => { pos.push(p[0], p[1], p[2]); return pos.length / 3 - 1; };
    for (const u of [u0, u1]) {
      let prevF = null, prevB = null;
      for (const v of vs) {
        const f = add(wall.point(u, v, 0)), b = add(wall.point(u, v, -thick));
        if (prevF != null) idx.push(prevF, f, prevB, f, b, prevB);
        prevF = f; prevB = b;
      }
    }
    // techo
    const vt = vs[vs.length - 1];
    const a = add(wall.point(u0, vt, 0)), b = add(wall.point(u1, vt, 0)), c = add(wall.point(u1, vt, -thick)), d = add(wall.point(u0, vt, -thick));
    idx.push(a, b, c, a, c, d);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x343a44, roughness: 0.85, side: THREE.DoubleSide }));
    m.material.userData.own = true;
    m.castShadow = true;
    return m;
  }

  /** Presa con volumen: anillos concéntricos del contorno detectado, con la foto proyectada. */
  domeGeometry(h, wall, tex, reliefAt) {
    const R = 5;
    const cont = h.contour && h.contour.length >= 6 ? h.contour : null;
    const N = cont ? cont.length : 20;
    const ring = [];
    for (let i = 0; i < N; i++) {
      if (cont) ring.push([cont[i][0] - h.u, cont[i][1] - h.v]);
      else { const a = (i / N) * Math.PI * 2; ring.push([Math.cos(a) * h.size * 0.5, Math.sin(a) * h.size * 0.5]); }
    }
    const baseD = reliefAt(h.u, h.v) * (h.reliefFollow ?? 1);
    const height = h.depth;
    const pos = [], uv = [], idx = [];
    const uvOf = (u, v) => (tex ? [(u - tex.u0) / (tex.u1 - tex.u0), (v - tex.v0) / (tex.v1 - tex.v0)] : [0.5, 0.5]);
    // falda (ligeramente hundida para no dejar huecos con el relieve)
    for (let i = 0; i < N; i++) {
      const u = h.u + ring[i][0] * 1.06, v = h.v + ring[i][1] * 1.06;
      const p = wall.point(u, v, baseD - 0.004);
      pos.push(...p); uv.push(...uvOf(u, v));
    }
    for (let k = 0; k < R; k++) {
      const t = k / R;
      const f = Math.cos((t * Math.PI) / 2) ** 0.85;
      const z = height * Math.sin((t * Math.PI) / 2) ** 0.9;
      for (let i = 0; i < N; i++) {
        const u = h.u + ring[i][0] * f, v = h.v + ring[i][1] * f;
        const p = wall.point(u, v, baseD + 0.003 + z);
        pos.push(...p); uv.push(...uvOf(u, v));
      }
    }
    const top = pos.length / 3;
    pos.push(...wall.point(h.u, h.v, baseD + 0.003 + height));
    uv.push(...uvOf(h.u, h.v));
    for (let k = 0; k < R; k++) {
      for (let i = 0; i < N; i++) {
        const a = k * N + i, b = k * N + ((i + 1) % N), c = (k + 1) * N + i, d = (k + 1) * N + ((i + 1) % N);
        idx.push(a, c, b, b, c, d);
      }
    }
    for (let i = 0; i < N; i++) idx.push(R * N + i, top, R * N + ((i + 1) % N));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    // orientar las normales hacia fuera del muro si quedaron invertidas
    const n = wall.normal(h.v), nrm = g.attributes.normal;
    const ti = top * 3;
    if (nrm.array[ti] * n[0] + nrm.array[ti + 1] * n[1] + nrm.array[ti + 2] * n[2] < 0) {
      for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
      g.setIndex(idx);
      g.computeVertexNormals();
    }
    return g;
  }

  setPhotoMode(on) {
    this.photoMode = on;
    const hasTex = !!(this.model && this.model.tex);
    if (this.photoMesh) this.photoMesh.visible = on && hasTex;
    if (this.holdGroup) {
      for (const m of this.holdGroup.children) m.material = on && hasTex ? this.matHoldPhoto : m.userData.role === 'foot' ? this.matHoldFoot : this.matHoldSolid;
    }
  }

  setNumbers(on) { this.showNumbers = on; this.numberGroup.visible = on; }

  setClimber(climber) {
    if (this.climber) { this.scene.remove(this.climber.group); this.climber.dispose(); }
    this.climber = climber;
    if (climber) this.scene.add(climber.group);
  }

  /** Efectos: anillo en la presa objetivo y trayectoria de la extremidad. */
  setHighlight(h) {
    const wall = this.wallInfo?.wall;
    if (!h || !wall) { this.ring.visible = this.ringNext.visible = this.trail.visible = false; return; }
    const place = (mesh, spot, color, scale) => {
      if (!spot) { mesh.visible = false; return; }
      mesh.visible = true;
      mesh.material.color.setHex(color);
      const n = V(wall.normal(spot.v));
      mesh.position.copy(V(spot.center)).addScaledVector(n, 0.01);
      mesh.lookAt(mesh.position.clone().add(n));
      mesh.userData.base = scale;
      mesh.scale.setScalar(scale);
    };
    const colorOf = (l) => (l === -2 ? 0xfacc15 : LIMB_COLORS[l] ?? 0xffffff);
    place(this.ring, h.target, colorOf(h.limb), Math.max(0.07, (h.target?.size || 0.12) * 0.62 + 0.03));
    place(this.ringNext, h.next, colorOf(h.nextLimb), Math.max(0.06, (h.next?.size || 0.12) * 0.55 + 0.025));
    if (h.trail && h.showTrail) {
      const arr = this.trail.geometry.attributes.position.array;
      const [a, b] = h.trail;
      const n = wall.normal(h.target ? h.target.v : 1.5);
      for (let i = 0; i < 32; i++) {
        const t = i / 31;
        const l = 0.12 * Math.sin(Math.PI * t);
        arr[i * 3] = a[0] + (b[0] - a[0]) * t + n[0] * l;
        arr[i * 3 + 1] = a[1] + (b[1] - a[1]) * t + n[1] * l;
        arr[i * 3 + 2] = a[2] + (b[2] - a[2]) * t + n[2] * l;
      }
      this.trail.geometry.attributes.position.needsUpdate = true;
      this.trail.computeLineDistances();
      this.trail.material.color.setHex(colorOf(h.limb));
      this.trail.visible = true;
    } else this.trail.visible = false;
  }

  // ---------- cámara ----------
  frame(center, height) {
    this.focus = center.slice();
    const fov = (this.camera.fov * Math.PI) / 180;
    this.viewDist = Math.min(12, Math.max(2.6, (height * 0.62) / Math.tan(fov / 2)));
  }

  setCameraPreset(name, instant = false) {
    const wall = this.wallInfo?.wall;
    if (!wall || !this.focus) return;
    const f = this.focus;
    const wp = wall.project(f);
    const n = wp.n;
    const d = this.viewDist || 5;
    let pos;
    if (name === 'side') pos = [f[0] + d * 0.85, f[1] + 0.25, f[2] + n[2] * d * 0.45 + 0.5];
    else if (name === 'low') pos = [f[0] + d * 0.12, 0.55, f[2] + d * 0.62];
    else pos = [f[0] + d * 0.08, f[1] + 0.2, f[2] + Math.max(1.5, d * 0.98)];
    pos[1] = Math.max(0.45, pos[1]);
    this.camPreset = name;
    if (instant) {
      this.camera.position.set(...pos);
      this.controls.target.set(...f);
      this.camAnim = null;
    } else {
      this.camAnim = { t: 0, fromPos: this.camera.position.clone(), toPos: V(pos), fromT: this.controls.target.clone(), toT: V(f) };
    }
  }

  /** Seguir a la cadera del escalador (llamado cada frame con su posición). */
  followPoint(p, dt) {
    if (!this.follow || !p || this.userOrbiting || this.camAnim) return;
    const target = this.controls.target;
    const desired = new THREE.Vector3(p[0], p[1] + 0.25, p[2]);
    const k = 1 - Math.exp(-dt * 2.2);
    const delta = desired.sub(target).multiplyScalar(k);
    target.add(delta);
    this.camera.position.add(delta);
  }

  updateCamera(dt) {
    if (!this.camAnim) return;
    const a = this.camAnim;
    a.t = Math.min(1, a.t + dt / 0.7);
    const e = a.t < 0.5 ? 4 * a.t ** 3 : 1 - (-2 * a.t + 2) ** 3 / 2;
    this.camera.position.lerpVectors(a.fromPos, a.toPos, e);
    this.controls.target.lerpVectors(a.fromT, a.toT, e);
    if (a.t >= 1) this.camAnim = null;
  }

  // ---------- exportación ----------
  async exportGLB() {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const exporter = new GLTFExporter();
    const root = new THREE.Group();
    root.name = 'Beta3D';
    const items = [this.wallGroup, this.holdGroup, this.markerGroup, this.padGroup];
    if (this.climber) items.push(this.climber.group);
    for (const it of items) root.add(it.clone(true));
    return new Promise((resolve, reject) => {
      exporter.parse(root, (res) => resolve(new Blob([res], { type: 'model/gltf-binary' })), reject, { binary: true, maxTextureSize: 2048 });
    });
  }

  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return new Promise((resolve) => this.renderer.domElement.toBlob(resolve, 'image/png'));
  }
}

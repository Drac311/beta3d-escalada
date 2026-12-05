// Estudio de avatar: 4 fotos del cuerpo → escalador 3D con tus proporciones, volumen y colores.
import {
  VIEWS, VIEW_NAMES, pointsFor, POINT_NAMES, segmentPerson, landmarksFromMask, landmarksFromMediaPipe,
  computeBody, computeColors,
} from './body-scan.js';
import { bodyDims } from '../core/body.js';
import { db, uid, requestPersistence } from '../storage.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const SKELETON_FB = [['headTop', 'nose'], ['shL', 'shR'], ['shL', 'elL'], ['elL', 'wrL'], ['shR', 'elR'], ['elR', 'wrR'], ['shL', 'hipL'], ['shR', 'hipR'], ['hipL', 'hipR'], ['hipL', 'knL'], ['knL', 'anL'], ['hipR', 'knR'], ['knR', 'anR']];
const SKELETON_SIDE = [['headTop', 'nose'], ['nose', 'sh'], ['sh', 'hip'], ['hip', 'kn'], ['kn', 'an'], ['heel', 'toe'], ['an', 'heel']];

function canvasFrom(img, maxH = 960) {
  const w0 = img.width || img.naturalWidth, h0 = img.height || img.naturalHeight;
  const k = Math.min(1, maxH / h0, 1400 / w0);
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, c.width, c.height);
  return c;
}
async function decode(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (_) {
    return await new Promise((res, rej) => { const i = new Image(); const u = URL.createObjectURL(file); i.onload = () => res(i); i.onerror = () => rej(new Error('formato')); i.src = u; });
  }
}
const thumb = (c, h = 220) => {
  const t = document.createElement('canvas');
  t.height = h; t.width = Math.round((c.width / c.height) * h);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return t.toDataURL('image/jpeg', 0.8);
};

export class AvatarStudio {
  constructor({ onSave, onUseGeneric, toast }) {
    this.onSave = onSave;
    this.onUseGeneric = onUseGeneric;
    this.toast = toast || (() => {});
    this.dlg = $('#avatarModal');
    this.canvas = $('#avEditor');
    this.ctx = this.canvas.getContext('2d');
    this.views = { front: null, back: null, left: null, right: null };
    this.current = 'front';
    this.useAI = true;
    this.drag = null;
    this.editing = null; // id del avatar que se edita
    this.bind();
  }

  async open(avatar = null) {
    this.reset();
    if (avatar) await this.load(avatar);
    await this.renderList();
    this.dlg.showModal();
    requestAnimationFrame(() => { this.resizeEditor(); this.draw(); this.updateResult(); });
  }

  reset() {
    this.views = { front: null, back: null, left: null, right: null };
    this.result = null;
    this.colors = null;
    this.editing = null;
    this.saved = null;
    this.colorsEdited = false;
    this.photosChanged = false;
    $('#avName').value = 'Yo';
    $('#avHeight').value = '175';
    $('#avSavePhotos').checked = false;
    this.current = 'front';
    this.renderSlots();
  }

  async load(av) {
    this.editing = av.id;
    $('#avName').value = av.name || 'Yo';
    $('#avHeight').value = String(Math.round((av.height || 1.75) * 100));
    this.colors = { ...av.colors };
    this.saved = av;
    if (av.photos) {
      $('#avSavePhotos').checked = true;
      for (const v of VIEWS) {
        const ph = av.photos[v];
        if (!ph) continue;
        const img = await decode(ph.blob);
        const c = canvasFrom(img);
        const id = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        this.views[v] = { canvas: c, image: id, w: c.width, h: c.height, points: ph.points, mask: null, source: 'guardado', blob: ph.blob };
        // recalcular silueta local para las medidas de volumen
        this.views[v].mask = segmentPerson(id);
      }
    }
    this.renderSlots();
    this.updateResult();
  }

  bind() {
    $$('#avatarModal [data-av-slot]').forEach((el) => {
      const v = el.dataset.avSlot;
      el.querySelector('input').addEventListener('change', (e) => { if (e.target.files[0]) this.addPhoto(v, e.target.files[0]); e.target.value = ''; });
      el.addEventListener('click', (e) => {
        if (e.target.closest('input') || e.target.closest('label')) return;
        if (this.views[v]) { this.current = v; this.renderSlots(); this.draw(); }
      });
    });
    $('#avHeight').addEventListener('input', () => this.updateResult());
    $('#avUseAI').addEventListener('change', (e) => (this.useAI = e.target.checked));
    $('#avShowMask').addEventListener('change', () => this.draw());
    $$('#avColors input[type=color], #avColors select').forEach((el) => el.addEventListener('input', () => {
      this.colors = this.colors || {};
      this.colors[el.dataset.color] = el.value;
      this.colorsEdited = true;
      this.refreshPreview();
    }));
    $('#avSave').addEventListener('click', () => this.save());
    $('#avGeneric').addEventListener('click', () => { this.onUseGeneric(); this.dlg.close(); });
    $('#avRedetect').addEventListener('click', () => { const v = this.views[this.current]; if (v) this.detect(this.current, true); });
    $('#avList').addEventListener('click', async (e) => {
      const use = e.target.closest('[data-av-use]'), del = e.target.closest('[data-av-del]'), edit = e.target.closest('[data-av-edit]');
      if (use) { const av = await db.get('avatars', use.dataset.avUse); if (av) { this.onSave(av); this.dlg.close(); } }
      if (edit) { const av = await db.get('avatars', edit.dataset.avEdit); if (av) { this.reset(); await this.load(av); this.draw(); } }
      if (del) {
        if (del.dataset.confirm !== '1') { del.dataset.confirm = '1'; del.textContent = '¿Seguro?'; setTimeout(() => { del.dataset.confirm = ''; del.textContent = 'Borrar'; }, 3000); return; }
        await db.del('avatars', del.dataset.avDel);
        this.renderList();
      }
    });
    // edición de puntos
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      const v = this.views[this.current];
      if (!v || !v.points) return;
      const [x, y] = this.toImage(e.offsetX, e.offsetY);
      let best = null, bd = 22 / this.view.s;
      for (const [k, p] of Object.entries(v.points)) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = k; } }
      if (best) { this.drag = best; c.setPointerCapture(e.pointerId); }
    });
    c.addEventListener('pointermove', (e) => {
      const v = this.views[this.current];
      if (!v) return;
      const [x, y] = this.toImage(e.offsetX, e.offsetY);
      if (this.drag) {
        v.points[this.drag] = [Math.max(0, Math.min(v.w, x)), Math.max(0, Math.min(v.h, y))];
        v.source = v.source.includes('ajustado') ? v.source : `${v.source} · ajustado`;
        this.draw();
        clearTimeout(this.rt); this.rt = setTimeout(() => this.updateResult(), 120);
      } else {
        let hover = null, bd = 22 / (this.view?.s || 1);
        for (const [k, p] of Object.entries(v.points || {})) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; hover = k; } }
        if (hover !== this.hover) { this.hover = hover; c.style.cursor = hover ? 'grab' : 'default'; this.draw(); }
      }
    });
    c.addEventListener('pointerup', () => { if (this.drag) { this.drag = null; this.renderSlots(); } });
    new ResizeObserver(() => { this.resizeEditor(); this.draw(); }).observe(c.parentElement);
    this.dlg.addEventListener('close', () => { if (this.preview) this.preview.running = false; });
  }

  async addPhoto(v, file) {
    try {
      const img = await decode(file);
      const c = canvasFrom(img);
      const id = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
      this.views[v] = { canvas: c, image: id, w: c.width, h: c.height, points: null, mask: null, source: 'procesando', blob: null, file };
      this.photosChanged = true;
      this.current = v;
      this.renderSlots();
      await this.detect(v);
    } catch (err) {
      console.error(err);
      this.toast(`No se ha podido abrir la foto (${VIEW_NAMES[v]}).`, 'err');
    }
  }

  async detect(v, force = false) {
    const view = this.views[v];
    if (!view) return;
    this.setStatus(`Analizando ${VIEW_NAMES[v].toLowerCase()}…`);
    await new Promise((r) => setTimeout(r, 20));
    // 1) silueta local (rápida, sin red)
    view.mask = segmentPerson(view.image);
    view.points = landmarksFromMask(v, view.mask, view.w, view.h);
    view.source = 'silueta';
    this.renderSlots(); this.draw(); this.updateResult();
    // 2) IA de pose (MediaPipe) si está activada
    if (this.useAI) {
      this.setStatus('Detectando el cuerpo con IA (la primera vez descarga ~9 MB)…');
      try {
        const { detectPose } = await import('./pose-detect.js');
        const res = await detectPose(view.canvas);
        if (res && this.views[v] === view) {
          if (res.mask) view.mask = res.mask;
          view.points = landmarksFromMediaPipe(v, res.landmarks, view.w, view.h, view.mask);
          view.source = 'IA';
          this.setStatus('');
        } else if (!res) this.setStatus('La IA no ha encontrado a la persona: se usa la silueta. Ajusta los puntos si hace falta.');
      } catch (err) {
        console.warn('MediaPipe no disponible', err);
        this.setStatus('Modo sin conexión: puntos estimados por la silueta. Arrástralos para ajustarlos.');
      }
    } else this.setStatus('');
    if (!view.points) this.setStatus('No se ha distinguido a la persona del fondo. Prueba con un fondo liso y buena luz.');
    this.renderSlots(); this.draw(); this.updateResult();
  }

  setStatus(t) { $('#avStatus').textContent = t; $('#avStatus').hidden = !t; }

  renderSlots() {
    for (const v of VIEWS) {
      const el = $(`#avatarModal [data-av-slot="${v}"]`);
      const view = this.views[v];
      el.classList.toggle('filled', !!view);
      el.classList.toggle('active', this.current === v && !!view);
      const img = el.querySelector('img');
      if (view) { img.src = view.canvas.toDataURL('image/jpeg', 0.7); img.hidden = false; }
      else img.hidden = true;
      el.querySelector('.av-state').textContent = view ? (view.points ? `✓ ${view.source}` : view.source) : 'Opcional';
    }
    $('#avEditorEmpty').hidden = !!this.views[this.current];
    $('#avRedetect').disabled = !this.views[this.current];
    $('#avViewName').textContent = this.views[this.current] ? VIEW_NAMES[this.current] : '';
  }

  resizeEditor() {
    const el = this.canvas.parentElement;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, el.clientWidth * dpr);
    this.canvas.height = Math.max(1, el.clientHeight * dpr);
    this.dpr = dpr;
  }

  toImage(sx, sy) { const v = this.view || { s: 1, x: 0, y: 0 }; return [(sx - v.x) / v.s, (sy - v.y) / v.s]; }

  draw() {
    const ctx = this.ctx, dpr = this.dpr || 1;
    const W = this.canvas.width / dpr, H = this.canvas.height / dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const v = this.views[this.current];
    if (!v || W < 40 || H < 40) return;
    const s = Math.min((W - 16) / v.w, (H - 16) / v.h);
    this.view = { s, x: (W - v.w * s) / 2, y: (H - v.h * s) / 2 };
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * this.view.x, dpr * this.view.y);
    ctx.drawImage(v.canvas, 0, 0);
    if (v.mask && $('#avShowMask').checked) {
      if (!v.maskCanvas || v.maskCanvas._src !== v.mask) {
        const mc = document.createElement('canvas');
        mc.width = v.w; mc.height = v.h;
        const id = mc.getContext('2d').createImageData(v.w, v.h);
        for (let i = 0; i < v.mask.length; i++) if (v.mask[i]) { id.data[i * 4] = 255; id.data[i * 4 + 1] = 122; id.data[i * 4 + 2] = 26; id.data[i * 4 + 3] = 90; }
        mc.getContext('2d').putImageData(id, 0, 0);
        mc._src = v.mask;
        v.maskCanvas = mc;
      }
      ctx.drawImage(v.maskCanvas, 0, 0);
    }
    if (!v.points) return;
    const lw = 1 / s;
    const sk = this.current === 'front' || this.current === 'back' ? SKELETON_FB : SKELETON_SIDE;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 5 * lw;
    for (const [a, b] of sk) { const A = v.points[a], B = v.points[b]; if (!A || !B) continue; ctx.beginPath(); ctx.moveTo(...A); ctx.lineTo(...B); ctx.stroke(); }
    ctx.strokeStyle = '#4fb6ff'; ctx.lineWidth = 2.5 * lw;
    for (const [a, b] of sk) { const A = v.points[a], B = v.points[b]; if (!A || !B) continue; ctx.beginPath(); ctx.moveTo(...A); ctx.lineTo(...B); ctx.stroke(); }
    for (const [k, p] of Object.entries(v.points)) {
      const hot = k === this.hover || k === this.drag;
      ctx.beginPath(); ctx.arc(p[0], p[1], (hot ? 8 : 5.5) * lw, 0, Math.PI * 2);
      ctx.fillStyle = k === 'headTop' || k === 'feet' || k === 'heel' || k === 'toe' ? '#facc15' : '#fff';
      ctx.fill(); ctx.lineWidth = 2 * lw; ctx.strokeStyle = '#0e1013'; ctx.stroke();
      if (hot) {
        ctx.font = `600 ${12 * lw}px Inter, sans-serif`;
        const t = POINT_NAMES[k] || k;
        const tw = ctx.measureText(t).width;
        ctx.fillStyle = 'rgba(14,16,19,0.9)';
        ctx.fillRect(p[0] + 10 * lw, p[1] - 10 * lw, tw + 10 * lw, 20 * lw);
        ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
        ctx.fillText(t, p[0] + 15 * lw, p[1]);
      }
    }
  }

  heightM() { return Math.max(1.2, Math.min(2.2, (+$('#avHeight').value || 175) / 100)); }

  updateResult() {
    const views = {};
    for (const v of VIEWS) if (this.views[v]?.points) views[v] = this.views[v];
    const out = $('#avMeasures');
    if (!views.front && !views.back) {
      this.result = null;
      out.innerHTML = '<p class="hint">Añade al menos la foto de <b>frente</b> para calcular tus medidas.</p>';
      $('#avSave').disabled = !this.saved;
      this.refreshPreview();
      return;
    }
    const H = this.heightM();
    const body = computeBody(views, H);
    const auto = computeColors(views);
    if (!this.colorsEdited) this.colors = this.saved && !this.photosChanged ? { ...auto, ...this.saved.colors } : auto;
    this.result = { ...body, height: H };
    const m = body.measured, s = body.shape;
    const cm = (x) => `${Math.round(x * 100)} cm`;
    const rows = [
      ['Altura', cm(H)], ['Envergadura estimada', cm(body.span)], ['Índice de simio', `${body.ape >= 0 ? '+' : ''}${body.ape} cm`],
      ['Hombros', cm(m.shoulderW)], ['Brazo (hombro-muñeca)', cm(m.upper + m.fore)], ['Pierna (cadera-tobillo)', cm(m.thigh + m.shank)],
      ['Torso', cm(m.torso)], ['Pecho (ancho × fondo)', `${cm(s.chestW)} × ${cm(s.chestD)}`], ['Cadera (ancho × fondo)', `${cm(s.hipsW)} × ${cm(s.hipsD)}`],
    ];
    out.innerHTML = `<dl>${rows.map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join('')}</dl>
      <p class="hint">${views.left || views.right ? 'Volumen calculado con las fotos de perfil.' : 'Añade las fotos de perfil para calcular el volumen (fondo) del cuerpo.'}</p>`;
    for (const el of $$('#avColors [data-color]')) if (this.colors[el.dataset.color] != null) el.value = this.colors[el.dataset.color];
    $('#avSave').disabled = false;
    this.refreshPreview();
  }

  avatarRecord() {
    const H = this.heightM();
    const r = this.result;
    return {
      id: this.editing || uid('av'),
      name: ($('#avName').value || 'Yo').trim().slice(0, 40),
      height: H,
      ape: r ? r.ape : this.saved?.ape ?? 0,
      measured: r ? r.measured : this.saved?.measured,
      shape: r ? r.shape : this.saved?.shape,
      colors: { ...(this.colors || this.saved?.colors || {}) },
      thumb: this.views.front ? thumb(this.views.front.canvas, 160) : this.saved?.thumb || null,
      createdAt: this.saved?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };
  }

  async save() {
    const rec = this.avatarRecord();
    if (!rec.measured) { this.toast('Añade al menos la foto de frente.', 'warn'); return; }
    if ($('#avSavePhotos').checked) {
      rec.photos = {};
      for (const v of VIEWS) {
        const view = this.views[v];
        if (!view) continue;
        const blob = view.blob || await new Promise((res) => view.canvas.toBlob(res, 'image/jpeg', 0.88));
        rec.photos[v] = { blob, points: view.points };
      }
    }
    try {
      await db.put('avatars', rec);
      requestPersistence();
      this.toast(`Avatar "${rec.name}" guardado en este dispositivo.`, 'ok');
    } catch (err) {
      console.error(err);
      this.toast('No se ha podido guardar el avatar (¿almacenamiento lleno o modo privado?). Se usará sólo en esta sesión.', 'warn', 7000);
    }
    this.onSave(rec);
    this.dlg.close();
  }

  async renderList() {
    const box = $('#avList');
    let list = [];
    try { list = (await db.all('avatars')).sort((a, b) => b.updatedAt - a.updatedAt); } catch (_) { /* sin IndexedDB */ }
    if (!list.length) { box.innerHTML = ''; box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<span class="field-label">Tus escaladores guardados</span>' + list.map((a) => `
      <div class="av-chip">
        ${a.thumb ? `<img src="${a.thumb}" alt="" />` : '<span class="av-ph"></span>'}
        <div><strong></strong><span>${(a.height * 100).toFixed(0)} cm · ${a.ape >= 0 ? '+' : ''}${a.ape} cm</span></div>
        <button type="button" class="btn btn-sm btn-primary" data-av-use="${a.id}">Usar</button>
        <button type="button" class="btn btn-sm btn-soft" data-av-edit="${a.id}">Editar</button>
        <button type="button" class="btn btn-sm btn-ghost" data-av-del="${a.id}">Borrar</button>
      </div>`).join('');
    $$('#avList .av-chip strong').forEach((el, i) => (el.textContent = list[i].name));
  }

  // ---------- vista previa 3D ----------
  async refreshPreview() {
    const rec = this.result || this.saved ? this.avatarRecord() : null;
    const box = $('#avPreview');
    if (!rec || !rec.measured) { box.classList.add('empty'); if (this.preview) this.preview.climber.group.visible = false; return; }
    box.classList.remove('empty');
    if (!this.preview) {
      const THREE = await import('three');
      const { Climber, lookFromAvatar, standingJoints } = await import('../three/climber.js');
      const canvas = $('#avPreviewCanvas');
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      const scene = new THREE.Scene();
      scene.add(new THREE.HemisphereLight(0xeef2ff, 0x30281f, 1.1));
      const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(2, 3, 4); scene.add(key);
      const rim = new THREE.DirectionalLight(0x9cc3ff, 1.0); rim.position.set(-3, 2, -3); scene.add(rim);
      const floor = new THREE.Mesh(new THREE.CircleGeometry(0.7, 40), new THREE.MeshStandardMaterial({ color: 0x1c2129, roughness: 1 }));
      floor.rotation.x = -Math.PI / 2; scene.add(floor);
      const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
      const turn = new THREE.Group(); scene.add(turn);
      this.preview = { THREE, renderer, scene, camera, turn, Climber, lookFromAvatar, standingJoints, climber: null, running: true, angle: 0.5 };
      let dragX = null;
      canvas.addEventListener('pointerdown', (e) => { dragX = e.clientX; canvas.setPointerCapture(e.pointerId); });
      canvas.addEventListener('pointermove', (e) => { if (dragX != null) { this.preview.angle += (e.clientX - dragX) * 0.012; dragX = e.clientX; this.preview.userTurn = performance.now(); } });
      canvas.addEventListener('pointerup', () => (dragX = null));
    }
    const pv = this.preview;
    const dims = bodyDims(rec.height, rec.ape, rec.measured);
    if (pv.climber) { pv.turn.remove(pv.climber.group); pv.climber.dispose(); }
    pv.climber = new pv.Climber(dims, pv.lookFromAvatar(rec, dims));
    pv.climber.update(pv.standingJoints(dims));
    pv.turn.add(pv.climber.group);
    pv.camera.position.set(0, dims.H * 0.55, dims.H * 2.6);
    pv.camera.lookAt(0, dims.H * 0.5, 0);
    if (!pv.running || !pv.loopStarted) {
      pv.running = true; pv.loopStarted = true;
      const loop = () => {
        if (!this.dlg.open) { pv.loopStarted = false; return; }
        requestAnimationFrame(loop);
        const el = pv.renderer.domElement.parentElement;
        const w = el.clientWidth, h = el.clientHeight;
        if (pv.w !== w || pv.h !== h) { pv.renderer.setSize(w, h, false); pv.camera.aspect = w / h; pv.camera.updateProjectionMatrix(); pv.w = w; pv.h = h; }
        if (!pv.userTurn || performance.now() - pv.userTurn > 2500) pv.angle += 0.008;
        pv.turn.rotation.y = pv.angle;
        pv.renderer.render(pv.scene, pv.camera);
      };
      loop();
    }
  }
}

// Beta3D — controlador principal de la aplicación.
import { PRESETS, presetById, makeColorSpec, describeColor, rgbToHex } from './core/color.js';
import { prepareImage, detectHolds, growRegion, circleHold, detectKeypoints } from './core/detect.js';
import { alignHolds, fuseHolds, unionBounds, compositeImage, invertH, applyH, localScale } from './core/fusion.js';
import { Wall } from './core/wall.js';
import { bodyDims } from './core/body.js';
import { planBeta } from './core/planner.js';
import { Editor2D } from './editor2d.js';
import { db, uid, requestPersistence, storageInfo, exportRecord, importFile, formatBytes } from './storage.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------
const STAGES = ['photos', 'holds', 'wall', 'beta'];
const state = {
  stage: 'photos',
  visited: new Set(['photos']),
  photos: [],
  spec: null,
  tolerance: 40,
  holds: [],
  overrides: [],
  manual: [],
  composite: null,
  fusionInfo: { aligned: 0, added: 0, confirmed: 0 },
  settings: {
    type: 'boulder', angle: 0, kink: false, kinkHeight: 2, angle2: 30,
    visibleHeight: 4, visibleAuto: true, baseOffset: 0,
    climberHeight: 1.75, ape: 0, feetMode: 'route', aiRelief: false, reliefScale: 1,
    photoTexture: true, showNumbers: true, showMask: false, follow: true, showTrail: true,
    level: 'intermedio', style: 'natural',
  },
  project: null, // {id, name, createdAt, nameEdited}
  avatar: null,
  relief: null,
  beta: null,
  betaHistory: [],
  view: '2d',
  viewPhoto: 'combined',
  tool: 'select',
  measure: { points: [] },
  holdsVersion: 0,
};
let photoSeq = 0;

// ---------------------------------------------------------------------------
// Utilidades de interfaz
// ---------------------------------------------------------------------------
function toast(msg, kind = 'info', ms = 4200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, ms);
}
function busy(on, text = 'Procesando…') {
  $('#busy').hidden = !on;
  $('#busyText').textContent = text;
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
function setRangeFill(input) {
  const min = +input.min, max = +input.max, v = +input.value;
  input.style.setProperty('--p', `${((v - min) / (max - min)) * 100}%`);
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------------------------------------------------------------------------
// Carga de fotos
// ---------------------------------------------------------------------------
async function decodeFile(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (_) {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('formato')); };
      img.src = url;
    });
  }
}

async function loadPhoto(file) {
  const src = await decodeFile(file);
  let w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
  if (!w || !h) throw new Error('formato');
  const maxDim = 2400;
  let image = src;
  if (Math.max(w, h) > maxDim) {
    const k = maxDim / Math.max(w, h);
    w = Math.round(w * k); h = Math.round(h * k);
    const c = makeCanvas(w, h);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, w, h);
    image = c;
    if (src.close) src.close();
  }
  // copia de trabajo para detección (≤1024 px)
  const wk = Math.min(1, 1024 / Math.max(w, h));
  const wc = makeCanvas(w * wk, h * wk);
  const wg = wc.getContext('2d', { willReadFrequently: true });
  wg.drawImage(image, 0, 0, wc.width, wc.height);
  const prep = prepareImage(wg.getImageData(0, 0, wc.width, wc.height), wc.width / w);
  // copia para texturas (≤1600 px)
  const tk = Math.min(1, 1600 / Math.max(w, h));
  const tc = makeCanvas(w * tk, h * tk);
  const tg = tc.getContext('2d', { willReadFrequently: true });
  tg.drawImage(image, 0, 0, tc.width, tc.height);
  const texData = tg.getImageData(0, 0, tc.width, tc.height);
  // miniatura
  const th = makeCanvas(160, 160 * (h / w));
  th.getContext('2d').drawImage(image, 0, 0, th.width, th.height);
  return {
    id: ++photoSeq,
    name: file.name || `Foto ${photoSeq}`,
    w, h, image, prep,
    tex: { canvas: tc, data: texData.data, w: tc.width, h: tc.height, k: tc.width / w },
    thumb: th.toDataURL('image/jpeg', 0.8),
    detection: null,
    align: null,
    isMain: false,
  };
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i.test(f.name));
  if (!files.length) { toast('No se ha encontrado ninguna imagen en lo que has añadido.', 'warn'); return; }
  showApp();
  busy(true, files.length > 1 ? `Cargando ${files.length} fotos…` : 'Cargando foto…');
  await nextFrame();
  let ok = 0;
  for (const f of files) {
    try {
      const p = await loadPhoto(f);
      if (!state.photos.some((q) => q.isMain)) p.isMain = true;
      state.photos.push(p);
      ok++;
    } catch (err) {
      const heic = /\.(heic|heif)$/i.test(f.name);
      toast(heic ? `"${f.name}": tu navegador no abre HEIC. Expórtala como JPG.` : `No se ha podido abrir "${f.name}".`, 'err', 6000);
    }
  }
  busy(false);
  if (!ok) return;
  state.relief = null;
  if (state.spec) await runDetection();
  else { state.viewPhoto = 'combined'; refreshEditorSource(); }
  renderPhotoList();
  renderStrip();
  updateStepper();
  scheduleSave();
  if (state.stage === 'photos') toast(ok === 1 ? 'Foto añadida. Cuando quieras, pasa a elegir las presas.' : `${ok} fotos añadidas.`, 'ok');
}

function mainPhoto() { return state.photos.find((p) => p.isMain) || state.photos[0] || null; }

function removePhoto(id) {
  const i = state.photos.findIndex((p) => p.id === id);
  if (i < 0) return;
  const wasMain = state.photos[i].isMain;
  state.photos.splice(i, 1);
  if (wasMain && state.photos.length) state.photos[0].isMain = true;
  if (wasMain) { state.overrides = []; state.manual = []; state.relief = null; }
  state.viewPhoto = 'combined';
  if (!state.photos.length) {
    state.holds = []; state.composite = null; state.beta = null;
    refreshEditorSource();
  } else runDetection();
  renderPhotoList(); renderStrip(); updateStepper();
  scheduleSave();
}

function setMain(id) {
  const p = state.photos.find((q) => q.id === id);
  if (!p || p.isMain) return;
  state.photos.forEach((q) => (q.isMain = q.id === id));
  state.overrides = []; state.manual = []; state.relief = null; state.settings.visibleAuto = true;
  runDetection();
  renderPhotoList(); renderStrip();
  toast('Foto principal cambiada. Las funciones de las presas se han recalculado.', 'info');
}

function renderPhotoList() {
  const ul = $('#photoList');
  ul.innerHTML = '';
  for (const p of state.photos) {
    const li = document.createElement('li');
    li.className = 'photo-item' + (p.isMain ? ' main' : '');
    let tag = '';
    if (p.isMain) tag = '<span class="tag">★ Principal</span>';
    else if (state.spec && p.align) tag = `<span class="tag ok">Alineada · ${p.align.pairs.length} puntos en común</span>`;
    else if (state.spec && p.detection) tag = '<span class="tag bad">Sin alinear (pocas presas comunes)</span>';
    else tag = '<span class="tag">Secundaria</span>';
    li.innerHTML = `
      <img src="${p.thumb}" alt="" />
      <div class="photo-meta"><strong></strong><span>${p.w}×${p.h}</span><br />${tag}</div>
      <div class="photo-actions">
        <button class="icon-btn" type="button" data-main="${p.id}" aria-pressed="${p.isMain}" title="Usar como principal" aria-label="Usar como principal"><svg viewBox="0 0 24 24"><path d="m12 3.5 2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.8l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z"/></svg></button>
        <button class="icon-btn" type="button" data-remove="${p.id}" title="Quitar" aria-label="Quitar foto"><svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg></button>
      </div>`;
    li.querySelector('strong').textContent = p.name;
    ul.appendChild(li);
  }
  $('#emptyState').hidden = state.photos.length > 0;
}

function renderStrip() {
  const strip = $('#photoStrip');
  strip.innerHTML = '';
  if (state.photos.length < 2) return;
  const mk = (key, label, bg, badge) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'strip-btn' + (key === 'combined' ? ' combined' : '');
    b.dataset.viewPhoto = key;
    b.setAttribute('aria-pressed', String(String(state.viewPhoto) === String(key)));
    b.title = label;
    b.setAttribute('aria-label', label);
    if (bg) b.style.backgroundImage = `url(${bg})`;
    else b.innerHTML = 'Vista<br>combinada';
    if (badge) { const s = document.createElement('span'); s.className = 'badge'; s.textContent = badge; b.appendChild(s); }
    strip.appendChild(b);
  };
  mk('combined', 'Vista combinada (editable)', null);
  state.photos.forEach((p, i) => mk(i, p.name, p.thumb, p.isMain ? '★' : String(i + 1)));
}

// ---------------------------------------------------------------------------
// Detección, fusión y funciones de presa
// ---------------------------------------------------------------------------
async function runDetection() {
  const main = mainPhoto();
  if (!main || !state.spec) return;
  const many = state.photos.length > 1;
  if (many) { busy(true, 'Detectando y alineando fotos…'); await nextFrame(); }
  for (const p of state.photos) p.detection = detectHolds(p.prep, state.spec, { tolerance: state.tolerance });
  let aligned = 0;
  const keyLabels = new Set(['rojo', 'naranja', 'amarillo', 'lima', 'verde', 'turquesa', 'azul', 'morado', 'rosa', 'negro']);
  const featuresOf = (p) => {
    if (!p.keypoints) p.keypoints = detectKeypoints(p.prep);
    const extra = keyLabels.has(state.spec.presetId) ? [] : p.detection.holds.map((h) => ({ x: h.x, y: h.y, r: h.r, area: h.area, label: 'sel' }));
    return p.keypoints.concat(extra);
  };
  for (const p of state.photos) {
    if (p === main) { p.align = null; continue; }
    // 1º: puntos multicolor (robusto); 2º: sólo las presas del bloque
    p.align = alignHolds(featuresOf(p), featuresOf(main), { width: p.w, height: p.h })
      || alignHolds(p.detection.holds, main.detection.holds, { width: p.w, height: p.h });
    if (p.align) aligned++;
  }
  state.fusionInfo.aligned = aligned;
  buildComposite();
  if (state.settings.visibleAuto) estimateScale();
  rebuildHolds();
  state.maskCache = new Map();
  busy(false);
  renderPhotoList();
  renderStrip();
}

function rebuildHolds() {
  const main = mainPhoto();
  if (!main || !main.detection) { state.holds = []; refreshEditorSource(); updateStats(); return; }
  const others = state.photos
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => p !== main && p.align)
    .map(({ p, i }) => ({ photoIndex: i, holds: p.detection.holds, align: p.align }));
  const fused = fuseHolds(main.detection.holds, others, { w: main.w, h: main.h });
  state.fusionInfo.added = fused.added;
  state.fusionInfo.confirmed = fused.confirmed;
  const holds = fused.holds.map((h) => ({ ...h, role: null, override: false }));
  for (const m of state.manual) holds.push({ ...m, manual: true, override: true, views: 1 });
  // aplicar correcciones del usuario
  const used = new Set();
  for (const o of state.overrides) {
    let best = -1, bd = Infinity;
    holds.forEach((h, i) => {
      if (h.manual || used.has(i)) return;
      const d = Math.hypot(h.x - o.x, h.y - o.y);
      if (d < Math.max(14, h.r * 1.4) && d < bd) { bd = d; best = i; }
    });
    if (best >= 0) { holds[best].role = o.role; holds[best].override = true; used.add(best); }
  }
  autoRoles(holds);
  numberHolds(holds);
  holds.forEach((h, i) => (h.id = `h${i}`));
  state.holds = holds;
  state.holdsVersion++;
  refreshEditorSource();
  updateStats();
  updateStepper();
  invalidateModel();
  scheduleSave();
}

function metersPerPx() {
  const main = mainPhoto();
  return main ? state.settings.visibleHeight / main.h : 0.004;
}
function toWallUV(x, y) {
  const main = mainPhoto();
  const s = metersPerPx();
  return [(x - main.w / 2) * s, (main.h - y) * s + state.settings.baseOffset];
}

function estimateScale() {
  const main = mainPhoto();
  const hs = main?.detection?.holds || [];
  let vh = 4;
  if (hs.length >= 3) {
    const medD = median(hs.map((h) => 2 * h.r));
    vh = clamp((0.13 / medD) * main.h, 2.2, 8);
  }
  state.settings.visibleHeight = Math.round(vh * 20) / 20;
  syncWallInputs();
}

function autoRoles(holds) {
  const s = state.settings;
  const active = holds.filter((h) => h.role !== 'off');
  if (!active.length) return;
  const wall = active.map((h) => { const [u, v] = toWallUV(h.x, h.y); return { h, u, v }; });
  const free = wall.filter((w) => !w.h.override);
  const hasStart = active.some((h) => h.override && h.role === 'start');
  const hasTop = active.some((h) => h.override && h.role === 'top');
  const medR = median(active.map((h) => h.r));
  free.forEach((w) => (w.h.role = 'hand'));
  if (!free.length) return;
  if (s.type === 'traverse') {
    const band = free.filter((w) => w.v >= 0.7 && w.v <= 2.4);
    const pool = band.length >= 2 ? band : free;
    const sorted = pool.slice().sort((a, b) => a.u - b.u);
    const startSide = s.traverseDir === 'rtl' ? sorted.reverse() : sorted;
    if (!hasStart) {
      const st = startSide[0];
      st.h.role = 'start';
      const second = startSide.slice(1).find((w) => Math.abs(w.u - st.u) < 0.55 && Math.abs(w.v - st.v) < 0.4);
      if (second) second.h.role = 'start';
    }
    if (!hasTop) {
      const end = startSide[startSide.length - 1];
      if (end && end.h.role !== 'start') end.h.role = 'top';
    }
  } else {
    if (!hasTop) {
      const top = free.reduce((a, b) => (b.v > a.v ? b : a));
      top.h.role = 'top';
    }
    if (!hasStart) {
      const cands = free.filter((w) => w.h.role !== 'top' && w.h.r >= medR * 0.6).sort((a, b) => a.v - b.v);
      const st = cands.find((w) => w.v >= 0.75) || cands[cands.length - 1];
      if (st) {
        st.h.role = 'start';
        const second = cands
          .filter((w) => w !== st && Math.abs(w.v - st.v) < 0.35 && Math.abs(w.u - st.u) < 0.7)
          .sort((a, b) => Math.abs(a.v - st.v) - Math.abs(b.v - st.v))[0];
        if (second) second.h.role = 'start';
      }
    }
    // presas pequeñas por debajo de la salida → pies
    const startV = Math.min(...wall.filter((w) => w.h.role === 'start').map((w) => w.v), Infinity);
    if (isFinite(startV)) {
      for (const w of free) if (w.h.role === 'hand' && w.v < startV - 0.3 && w.h.r < medR * 0.75) w.h.role = 'foot';
    }
  }
}

function numberHolds(holds) {
  const act = holds.filter((h) => h.role !== 'off').map((h) => ({ h, v: toWallUV(h.x, h.y) }));
  act.sort((a, b) => a.v[1] - b.v[1] || a.v[0] - b.v[0]);
  holds.forEach((h) => (h.num = null));
  act.forEach((a, i) => (a.h.num = i + 1));
}

function setRole(index, role) {
  const h = state.holds[index];
  if (!h) return;
  if (h.manual) {
    const m = state.manual.find((q) => Math.hypot(q.x - h.x, q.y - h.y) < 1);
    if (m) {
      if (role === 'off') state.manual.splice(state.manual.indexOf(m), 1);
      else m.role = role;
    }
  } else {
    const o = state.overrides.find((q) => Math.hypot(q.x - h.x, q.y - h.y) < Math.max(10, h.r));
    if (o) o.role = role; else state.overrides.push({ x: h.x, y: h.y, role });
  }
  rebuildHolds();
}

function addHoldAt(mx, my) {
  const main = mainPhoto();
  if (!main) return;
  let hold = null;
  if (mx >= 0 && my >= 0 && mx <= main.w && my <= main.h) {
    hold = growRegion(main.prep, mx, my, { tolerance: state.tolerance });
  } else {
    for (const p of state.photos) {
      if (!p.align) continue;
      const Hi = invertH(p.align.H);
      const [px, py] = applyH(Hi, mx, my);
      if (px < 0 || py < 0 || px > p.w || py > p.h) continue;
      const g = growRegion(p.prep, px, py, { tolerance: state.tolerance });
      if (g) {
        const [x, y] = applyH(p.align.H, g.x, g.y);
        const contour = g.contour.map(([cx, cy]) => applyH(p.align.H, cx, cy));
        const xs = contour.map((q) => q[0]), ys = contour.map((q) => q[1]);
        const sc = localScale(p.align.H, g.x, g.y);
        hold = { ...g, x, y, contour, r: g.r * sc, area: g.area * sc * sc, bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
      }
      break;
    }
  }
  const medR = median(state.holds.map((h) => h.r)) || 18;
  if (!hold || hold.r > medR * 4 || hold.r < medR * 0.15) hold = circleHold(mx, my, medR, state.spec ? state.spec.rgb : [200, 200, 200]);
  state.manual.push({ ...hold, role: 'hand', fused: false });
  rebuildHolds();
  toast('Presa añadida. Tócala con "Funciones" para cambiar su función.', 'ok', 2800);
}

function buildComposite() {
  const main = mainPhoto();
  if (!main) { state.composite = null; return; }
  const aligned = state.photos.filter((p) => p !== main && p.align);
  if (!aligned.length) {
    state.composite = { canvas: main.tex.canvas, data: main.tex.data, cw: main.tex.w, ch: main.tex.h, bounds: { x0: 0, y0: 0, x1: main.w, y1: main.h }, quads: [] };
    return;
  }
  const bounds = unionBounds({ w: main.w, h: main.h }, aligned.map((p) => ({ w: p.w, h: p.h, H: p.align.H })));
  const bw = bounds.x1 - bounds.x0, bh = bounds.y1 - bounds.y0;
  const k = Math.min(1, 2048 / Math.max(bw, bh), main.tex.k * 1.15);
  const cw = Math.round(bw * k), ch = Math.round(bh * k);
  // color de relleno: media de la foto principal
  let r = 0, g = 0, b = 0, n = 0;
  const d = main.tex.data;
  for (let i = 0; i < d.length; i += 4 * 97) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  const fill = [r / n, g / n, b / n].map((v) => v * 0.8);
  const images = [{ data: main.tex.data, w: main.tex.w, h: main.tex.h, k: main.tex.k, Hinv: null }]
    .concat(aligned.map((p) => ({ data: p.tex.data, w: p.tex.w, h: p.tex.h, k: p.tex.k, Hinv: invertH(p.align.H) })));
  const px = compositeImage(images, bounds, cw, ch, fill);
  const c = makeCanvas(cw, ch);
  const id = new ImageData(px, cw, ch);
  c.getContext('2d').putImageData(id, 0, 0);
  const quads = aligned.map((p) => [[0, 0], [p.w, 0], [p.w, p.h], [0, p.h]].map(([x, y]) => applyH(p.align.H, x, y)));
  quads.unshift([[0, 0], [main.w, 0], [main.w, main.h], [0, main.h]]);
  state.composite = { canvas: c, data: px, cw, ch, bounds, quads };
}

function maskCanvasFor(photo) {
  state.maskCache = state.maskCache || new Map();
  if (state.maskCache.has(photo.id)) return state.maskCache.get(photo.id);
  const det = photo.detection;
  if (!det) return null;
  const c = makeCanvas(det.w, det.h);
  const g = c.getContext('2d');
  const id = g.createImageData(det.w, det.h);
  const [r, gg, b] = state.spec.rgb;
  for (let i = 0; i < det.mask.length; i++) {
    const m = det.mask[i];
    if (!m) continue;
    const p = i * 4;
    if (m === 2) { id.data[p] = r; id.data[p + 1] = gg; id.data[p + 2] = b; id.data[p + 3] = 255; }
    else { id.data[p] = 255; id.data[p + 1] = 255; id.data[p + 2] = 255; id.data[p + 3] = 90; }
  }
  g.putImageData(id, 0, 0);
  state.maskCache.set(photo.id, c);
  return c;
}

function updateStats() {
  const el = $('#detectStatus');
  if (!state.spec) { el.innerHTML = ''; return; }
  const act = state.holds.filter((h) => h.role !== 'off').length;
  const n = state.photos.length;
  const warn = act < 2;
  el.innerHTML = `
    <div class="stat ${warn ? 'warn' : ''}"><b>${act}</b><span>presas activas</span></div>
    <div class="stat"><b>${n > 1 ? `${state.fusionInfo.aligned}/${n - 1}` : '—'}</b><span>fotos alineadas</span></div>
    <div class="stat"><b>${n > 1 ? `+${state.fusionInfo.added}` : '—'}</b><span>presas de otras vistas</span></div>`;
  const main = mainPhoto();
  if (main?.detection?.warning === 'none' && state.stage === 'holds') setHint('No se detectan presas de este color. Sube la tolerancia o usa el cuentagotas sobre una presa.');
  else if (main?.detection?.warning === 'many' && state.stage === 'holds') setHint('Se detectan demasiadas regiones: baja la tolerancia o elige el color con el cuentagotas.');
}

// ---------------------------------------------------------------------------
// Editor 2D
// ---------------------------------------------------------------------------
let editor;
function setHint(t) { $('#editorHint').textContent = t || ''; }

function refreshEditorSource() {
  const main = mainPhoto();
  if (!editor) return;
  if (!main) { editor.setSource(null); editor.setOverlay({ holds: [] }); return; }
  const vp = state.viewPhoto;
  if (vp === 'combined' || state.photos.length < 2 || state.photos[vp] === main) {
    const c = state.composite;
    if (c) {
      const b = c.bounds;
      editor.setSource({ image: c.canvas, width: b.x1 - b.x0, height: b.y1 - b.y0, originX: b.x0, originY: b.y0, kind: 'combined', key: `comb-${main.id}-${state.photos.length}-${Math.round(b.x0)}-${Math.round(b.y0)}-${Math.round(b.x1)}-${Math.round(b.y1)}` }, true);
    } else {
      editor.setSource({ image: main.image, width: main.w, height: main.h, originX: 0, originY: 0, kind: 'combined', key: `main-${main.id}` }, true);
    }
    if (editor.source && editor._lastKey !== editor.source.key) { editor._lastKey = editor.source.key; editor.fit(); }
  } else {
    const p = state.photos[vp];
    editor.setSource({ image: p.image, width: p.w, height: p.h, originX: 0, originY: 0, kind: 'photo', key: `photo-${p.id}` }, true);
    if (editor._lastKey !== `photo-${p.id}`) { editor._lastKey = `photo-${p.id}`; editor.fit(); }
  }
  updateOverlay();
}

function updateOverlay() {
  if (!editor || !editor.source) return;
  const src = editor.source;
  const main = mainPhoto();
  const ov = {
    holds: src.kind === 'combined' ? state.holds : [],
    showNumbers: state.settings.showNumbers,
    showMask: state.settings.showMask && !!state.spec,
    masks: null,
    photoQuads: state.composite?.quads?.length > 1 ? state.composite.quads : null,
    photoHolds: null,
    ruler: null,
    measure: state.tool === 'measure' ? state.measure : null,
  };
  if (ov.showMask) {
    if (src.kind === 'combined') {
      const mc = maskCanvasFor(main);
      ov.masks = mc ? [{ canvas: mc, x: 0, y: 0, w: main.w, h: main.h }] : null;
    } else {
      const p = state.photos[state.viewPhoto];
      const mc = maskCanvasFor(p);
      ov.masks = mc ? [{ canvas: mc, x: 0, y: 0, w: p.w, h: p.h }] : null;
    }
  }
  if (src.kind === 'photo') {
    const p = state.photos[state.viewPhoto];
    const matched = new Set((p.align?.pairs || []).map(([i]) => i));
    ov.photoHolds = (p.detection?.holds || []).map((h, i) => ({ ...h, matched: matched.has(i) }));
  }
  if (state.stage === 'wall' && main) {
    const s = metersPerPx();
    const b = state.composite?.bounds || { x0: 0, y0: 0, x1: main.w, y1: main.h };
    ov.ruler = {
      pxPerMeter: 1 / s,
      floorY: main.h + state.settings.baseOffset / s,
      x: b.x0 + 14 * (main.w / 1000),
      maxMeters: Math.min(9, (main.h + state.settings.baseOffset / s - b.y0) * s),
      climberHeight: state.avatar ? state.avatar.height : state.settings.climberHeight,
    };
  }
  editor.setOverlay(ov);
}

function onEditorClick(e) {
  closePopover();
  const tool = state.tool;
  if (tool === 'measure') {
    state.measure.points.push([e.ix, e.iy]);
    if (state.measure.points.length > 2) state.measure.points = [[e.ix, e.iy]];
    if (state.measure.points.length === 2) showMeasureResult();
    updateOverlay();
    return;
  }
  if (tool === 'pick') {
    const rgb = sampleColor(e);
    if (!rgb) return;
    setSpec(makeColorSpec(rgb, 'sample'));
    setTool('select');
    return;
  }
  if (e.source.kind === 'photo') {
    toast('Esta es una foto secundaria (solo lectura). Edita las presas en la vista combinada.', 'info', 3200);
    return;
  }
  if (!state.spec) { toast('Primero elige el color de las presas (paleta o cuentagotas).', 'warn'); return; }
  if (tool === 'select') {
    if (e.hold >= 0) openPopover(e.hold, e.screen);
  } else if (tool === 'add') {
    if (e.hold >= 0 && state.holds[e.hold].role === 'off') setRole(e.hold, 'hand');
    else if (e.hold >= 0) toast('Esa presa ya está en el bloque.', 'info', 2000);
    else addHoldAt(e.main[0], e.main[1]);
  } else if (tool === 'erase') {
    if (e.hold >= 0) setRole(e.hold, state.holds[e.hold].role === 'off' ? 'hand' : 'off');
  }
}

function sampleColor(e) {
  const src = e.source;
  let data, w, h, x, y;
  if (src.kind === 'combined' && state.composite) {
    const c = state.composite;
    data = c.data; w = c.cw; h = c.ch;
    x = (e.ix / src.width) * w; y = (e.iy / src.height) * h;
  } else {
    const p = src.kind === 'photo' ? state.photos[state.viewPhoto] : mainPhoto();
    data = p.tex.data; w = p.tex.w; h = p.tex.h;
    x = e.ix * p.tex.k; y = e.iy * p.tex.k;
  }
  x = Math.round(x); y = Math.round(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  // muestreamos un disco alrededor del toque y nos quedamos con los píxeles más saturados
  // (evita el agujero del tornillo, sombras y brillos)
  const rad = Math.max(3, Math.round(Math.min(w, h) / 220));
  const px = [];
  for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    if (dx * dx + dy * dy > rad * rad) continue;
    const xx = x + dx, yy = y + dy;
    if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
    const i = (yy * w + xx) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    px.push({ r, g, b, sat: mx - mn, lum: r + g + b });
  }
  if (!px.length) return null;
  px.sort((a, b) => b.sat - a.sat);
  const topSat = px[Math.floor(px.length * 0.25)].sat;
  let pick = px;
  if (topSat > 40) pick = px.slice(0, Math.max(3, Math.ceil(px.length * 0.5)));
  else {
    // acromático: descartar extremos de luminancia (brillos y agujeros)
    pick = px.slice().sort((a, b) => a.lum - b.lum);
    pick = pick.slice(Math.floor(pick.length * 0.2), Math.ceil(pick.length * 0.8));
  }
  return [median(pick.map((q) => q.r)), median(pick.map((q) => q.g)), median(pick.map((q) => q.b))];
}

// popover de funciones
let popIndex = -1;
function openPopover(index, [sx, sy]) {
  const pop = $('#rolePopover');
  popIndex = index;
  const h = state.holds[index];
  $('#popTitle').textContent = h.role === 'off' ? 'Presa descartada' : `Presa ${h.num ?? ''}${h.fused ? ' · desde otra foto' : ''}${h.manual ? ' · añadida a mano' : ''}`;
  $$('#rolePopover [data-role]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.role === h.role)));
  pop.hidden = false;
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let x = sx + 14, y = sy - ph / 2;
  if (x + pw > window.innerWidth - 8) x = sx - pw - 14;
  y = clamp(y, 8, window.innerHeight - ph - 8);
  x = clamp(x, 8, window.innerWidth - pw - 8);
  pop.style.left = `${x}px`; pop.style.top = `${y}px`;
  editor.setOverlay({ selected: index });
  pop.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
}
function closePopover() {
  if ($('#rolePopover').hidden) return;
  $('#rolePopover').hidden = true;
  popIndex = -1;
  editor && editor.setOverlay({ selected: -1 });
}

function setTool(t) {
  state.tool = t;
  editor.setTool(t);
  $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
  const hints = {
    pick: 'Toca una presa del bloque para copiar su color.',
    add: 'Toca una presa que falte: se recorta automáticamente.',
    erase: 'Toca una presa para descartarla (o recuperarla).',
    measure: 'Toca la base del muro y luego un punto alto del mismo borde (foto de perfil).',
    select: state.spec ? 'Toca una presa para marcarla como salida, top, pie…' : '',
  };
  setHint(state.stage === 'holds' || t === 'measure' || t === 'pick' ? hints[t] : '');
  $('#measureHint').hidden = t !== 'measure';
  if (t !== 'measure') state.measure.points = [];
  updateOverlay();
}

function setSpec(spec) {
  state.spec = spec;
  state.maskCache = new Map();
  $$('#swatches .swatch').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.preset === spec.presetId)));
  const cc = $('#customColor');
  cc.hidden = spec.source !== 'sample';
  if (spec.source === 'sample') {
    cc.style.setProperty('--c', spec.hex);
    cc.querySelector('.cc-dot').style.background = spec.hex;
    cc.querySelector('.cc-label').textContent = `Color muestreado · parecido a ${describeColor(spec).toLowerCase()}`;
  }
  state.overrides = []; state.manual = [];
  runDetection().then(() => {
    const n = state.holds.filter((h) => h.role !== 'off').length;
    if (n) setHint(`${n} presas detectadas. Toca una para cambiar su función.`);
  });
}

// ---------------------------------------------------------------------------
// Medición del ángulo
// ---------------------------------------------------------------------------
function showMeasureResult() {
  const [a, b] = state.measure.points;
  const ang = Math.round((Math.atan2(Math.abs(b[0] - a[0]), Math.abs(a[1] - b[1])) * 180) / Math.PI);
  const el = $('#measureHint');
  el.hidden = false;
  el.innerHTML = `Medido: <b>${ang}°</b> respecto a la vertical. Aplicar como: `;
  const mk = (label, val) => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn btn-sm btn-soft'; btn.style.margin = '6px 6px 0 0';
    btn.textContent = label;
    btn.onclick = () => {
      state.settings.angle = clamp(val, -20, 65);
      syncWallInputs(); invalidateModel(true);
      setTool('select');
      toast(`Inclinación ajustada a ${state.settings.angle}°.`, 'ok');
    };
    el.appendChild(btn);
  };
  mk(`Desplome ${ang}°`, ang);
  mk(`Placa ${ang}°`, -ang);
}

// ---------------------------------------------------------------------------
// Navegación por pasos
// ---------------------------------------------------------------------------
function canEnter(stage) {
  const act = state.holds.filter((h) => h.role !== 'off').length;
  if (stage === 'photos') return true;
  if (stage === 'holds') return state.photos.length > 0;
  if (stage === 'wall') return state.photos.length > 0 && !!state.spec && act >= 2;
  if (stage === 'beta') return canEnter('wall');
  return false;
}

function updateStepper() {
  $$('.stepper [data-goto]').forEach((b) => {
    const st = b.dataset.goto;
    b.disabled = !canEnter(st);
    b.toggleAttribute('aria-current', false);
    if (st === state.stage) b.setAttribute('aria-current', 'step');
    b.classList.toggle('done', STAGES.indexOf(st) < STAGES.indexOf(state.stage) && canEnter(st));
  });
  const idx = STAGES.indexOf(state.stage);
  const next = STAGES[idx + 1];
  const nb = $('[data-action="next"]');
  const labels = { photos: 'Elegir presas', holds: 'Ver en 3D', wall: 'Ver el beta', beta: player.playing ? 'Pausa' : 'Reproducir' };
  $('#nextLabel').textContent = labels[state.stage];
  nb.disabled = state.stage === 'beta' ? !state.beta || !state.beta.steps.length : !canEnter(next);
  $('[data-action="prev"]').disabled = idx === 0;
  $('[data-view="3d"]').disabled = !canEnter('wall');
}

function goto(stage) {
  if (!canEnter(stage)) return;
  closePopover();
  state.stage = stage;
  state.visited.add(stage);
  $$('.stage').forEach((s) => (s.hidden = s.dataset.stage !== stage));
  $('.panel-scroll').scrollTop = 0;
  if (stage === 'holds') {
    setTool(state.spec ? 'select' : 'pick');
    if (!state.spec) setHint('Toca una presa del bloque para copiar su color, o elige un color de la paleta.');
    setView('2d');
  } else if (stage === 'photos') {
    setTool('select'); setHint(''); setView('2d');
  } else {
    if (state.tool !== 'measure') setTool('select');
    setHint('');
    setView('3d');
    ensureModel();
  }
  $('#player').hidden = stage !== 'beta';
  scheduleSave();
  if (stage === 'beta') { renderSteps(); if (state.beta) player.goto(0, false); }
  updateOverlay();
  updateStepper();
}

function setView(v) {
  if (v === '3d' && !canEnter('wall')) v = '2d';
  state.view = v;
  $$('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === v)));
  $('#view2d').hidden = v !== '2d';
  $('#view3d').hidden = v !== '3d';
  if (v === '3d') { ensure3D().then(() => { scene3d.resize(); scene3d.start(); }); }
  else if (scene3d) scene3d.stop();
  if (v === '2d' && editor) editor.resize();
}

function showApp() {
  $('#landing').hidden = true;
  $('#app').hidden = false;
  if (!editor) {
    editor = new Editor2D($('#editorCanvas'), { onClick: onEditorClick });
    editor.setTool(state.tool);
  }
  requestAnimationFrame(() => editor.resize());
  updateStepper();
}
function showLanding() {
  $('#app').hidden = true;
  $('#landing').hidden = false;
  if (saveTimer) saveProject();
  renderSavedHome();
  if (scene3d) scene3d.stop();
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// Ajustes del muro
// ---------------------------------------------------------------------------
function angleLabel(a) {
  if (a <= -3) return `${Math.abs(a)}° · Placa`;
  if (a < 3) return `${a}° · Vertical`;
  if (a < 60) return `${a}° · Desplome`;
  return `${a}° · Techo`;
}
function syncWallInputs() {
  const s = state.settings;
  const set = (id, v, out) => { const el = $(id); el.value = v; setRangeFill(el); if (out) $(id + 'Out').textContent = out; };
  set('#angle', s.angle, angleLabel(s.angle));
  set('#kinkHeight', s.kinkHeight, `${s.kinkHeight.toFixed(2)} m`);
  set('#angle2', s.angle2, `${s.angle2}°`);
  set('#visibleHeight', s.visibleHeight, `${s.visibleHeight.toFixed(2)} m`);
  set('#baseOffset', s.baseOffset, `${s.baseOffset.toFixed(2)} m`);
  set('#climberHeight', s.climberHeight, `${s.climberHeight.toFixed(2)} m`);
  set('#ape', s.ape, `${s.ape >= 0 ? '+' : ''}${s.ape} cm`);
  set('#reliefScale', Math.round(s.reliefScale * 100), `${Math.round(s.reliefScale * 100)}%`);
  $('#kink').checked = s.kink;
  $$('#anglePresets button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.angle === s.angle)));
  $$('[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === s.type)));
  $$('[data-feet]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.feet === s.feetMode)));
}

// ---------------------------------------------------------------------------
// Modelo 3D y beta
// ---------------------------------------------------------------------------
let THREE_MODS = null, scene3d = null, climber = null, animator = null, scenePromise = null;
let modelDirty = true, betaDirty = true, modelTimer = 0;

function ensure3D() {
  if (!scenePromise) scenePromise = create3D();
  return scenePromise;
}
async function create3D() {
  $('#loading3d').hidden = false;
  try {
    const [{ Scene3D }, { Climber, lookFromAvatar }, { BetaAnimator }] = await Promise.all([
      import('./three/scene3d.js'), import('./three/climber.js'), import('./three/animator.js'),
    ]);
    THREE_MODS = { Climber, BetaAnimator, lookFromAvatar };
    scene3d = new Scene3D($('#sceneCanvas'));
    scene3d.onFrame = (dt) => player.frame(dt);
    scene3d.setPhotoMode(state.settings.photoTexture);
    scene3d.setNumbers(state.settings.showNumbers);
    scene3d.follow = state.settings.follow;
  } catch (err) {
    console.error(err);
    toast('Tu navegador no ha podido iniciar WebGL para la vista 3D.', 'err', 8000);
  } finally {
    $('#loading3d').hidden = true;
  }
}

function invalidateModel(alsoBeta = true) {
  modelDirty = true;
  scheduleSave();
  if (alsoBeta) betaDirty = true;
  if (state.stage === 'wall' || state.stage === 'beta') {
    clearTimeout(modelTimer);
    modelTimer = setTimeout(ensureModel, 160);
  }
}

function reliefAtFactory() {
  const main = mainPhoto();
  if (!state.relief || !state.settings.aiRelief || !main) return null;
  const s = metersPerPx(), base = state.settings.baseOffset;
  const R = state.relief, k = state.settings.reliefScale * 0.13;
  return (u, v) => {
    const x = u / s + main.w / 2, y = main.h - (v - base) / s;
    const nx = x / main.w, ny = y / main.h;
    if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return 0;
    const edge = Math.min(nx, ny, 1 - nx, 1 - ny);
    const fade = Math.min(1, edge / 0.03);
    return Math.max(-0.04, sample(R, nx, ny) * k * fade);
  };
}
let sample = () => 0;

function buildModelData() {
  const main = mainPhoto();
  const s = metersPerPx();
  const reliefAt = reliefAtFactory();
  const holds = state.holds
    .filter((h) => h.role !== 'off')
    .map((h) => {
      const [u, v] = toWallUV(h.x, h.y);
      const size = clamp(2 * h.r * s, 0.025, 0.7);
      const base = reliefAt ? Math.max(0, reliefAt(u, v)) : 0;
      const dome = reliefAt ? clamp(size * 0.22, 0.012, 0.06) : clamp(size * 0.42, 0.02, 0.13);
      return {
        id: h.id, u, v, size, role: h.role, num: h.num,
        depth: dome, protrusion: base + dome,
        contour: (h.contour || []).map(([x, y]) => toWallUV(x, y)),
      };
    });
  const b = state.composite?.bounds || { x0: 0, y0: 0, x1: main.w, y1: main.h };
  const [tu0, tv1] = toWallUV(b.x0, b.y0);
  const [tu1, tv0] = toWallUV(b.x1, b.y1);
  const tex = state.composite ? { canvas: state.composite.canvas, u0: tu0, u1: tu1, v0: tv0, v1: tv1 } : null;
  const us = holds.map((h) => h.u), vs = holds.map((h) => h.v);
  const extent = {
    u0: Math.min(tu0, ...us.map((u) => u - 0.4)) - 0.1,
    u1: Math.max(tu1, ...us.map((u) => u + 0.4)) + 0.1,
    v1: Math.max(tv1, ...vs.map((v) => v + 0.5), 2.6),
  };
  const st = state.settings;
  const wallCfg = { angle: st.angle, kink: st.kink, kinkHeight: st.kinkHeight, angle2: st.angle2 };
  return { holds, tex, extent, wallCfg, reliefAt };
}

async function ensureModel() {
  if (!canEnter('wall')) return;
  await ensure3D();
  if (!scene3d) return;
  if (modelDirty) {
    const d = buildModelData();
    const wall = new Wall(d.wallCfg);
    scene3d.setModel({ wall, extent: d.extent, tex: d.tex, relief: d.reliefAt ? { at: d.reliefAt } : null, holds: d.holds, holdColor: displayColor() });
    state.model = { ...d, wall };
    const vs = d.holds.map((h) => h.v);
    const us = d.holds.map((h) => h.u);
    const cu = (Math.min(...us) + Math.max(...us)) / 2;
    const cv = (Math.min(...vs) + Math.max(...vs)) / 2;
    const first = !scene3d.focus;
    scene3d.frame(wall.point(cu, cv, 0.4), Math.max(...vs) - Math.min(...vs) + 1.4);
    if (first) scene3d.setCameraPreset('front', true);
    modelDirty = false;
  }
  if (betaDirty) computeBeta();
}

// --- planificador en worker ---
let plannerWorker = null, planSeq = 0;
function runPlanner(input) {
  return new Promise((resolve, reject) => {
    const id = ++planSeq;
    try {
      if (!plannerWorker) plannerWorker = new Worker(new URL('./planner-worker.js', import.meta.url), { type: 'module' });
    } catch (_) {
      try { resolve({ id, res: planBeta(input) }); } catch (e) { reject(e); }
      return;
    }
    const onMsg = (e) => {
      if (e.data.id !== id) return;
      plannerWorker.removeEventListener('message', onMsg);
      if (e.data.ok) resolve({ id, res: e.data.res }); else reject(new Error(e.data.message));
    };
    plannerWorker.addEventListener('message', onMsg);
    plannerWorker.addEventListener('error', (err) => {
      plannerWorker = null;
      try { resolve({ id, res: planBeta(input) }); } catch (e) { reject(e); }
      err.preventDefault && err.preventDefault();
    }, { once: true });
    plannerWorker.postMessage({ id, input });
  });
}

async function computeBeta(alternative = false) {
  if (!state.model) return;
  betaDirty = false;
  const st = state.settings;
  const input = {
    holds: state.model.holds.map((h) => ({ id: h.id, u: h.u, v: h.v, size: h.size, depth: h.protrusion, role: h.role, num: h.num })),
    wall: state.model.wallCfg,
    climber: state.avatar ? { height: state.avatar.height, ape: state.avatar.ape, measured: state.avatar.measured } : { height: st.climberHeight, ape: st.ape },
    type: st.type,
    feetMode: st.feetMode,
    level: st.level,
    style: st.style,
    previous: alternative && state.beta ? state.betaHistory.flat() : null,
  };
  if (!alternative) state.betaHistory = [];
  $('#betaSummary').textContent = 'Calculando la mejor secuencia…';
  const myId = planSeq + 1;
  let out;
  try {
    out = await runPlanner(input);
  } catch (err) {
    console.error(err);
    toast('Error al calcular el beta: ' + err.message, 'err');
    return;
  }
  if (out.id !== planSeq || myId !== out.id) return; // resultado obsoleto
  const res = out.res;
  state.beta = res;
  if (res.steps.length) state.betaHistory.push(res.steps.filter((s) => s.limb >= 0).map((s) => ({ limb: s.limb, toId: s.toId })));
  // escalador y animador
  const dims = res.dims || bodyDims(st.climberHeight, st.ape);
  const key = `${dims.H}|${dims.span}|${state.avatar ? state.avatar.id + state.avatar.updatedAt : 'gen'}`;
  if (!climber || climber._key !== key) {
    climber = new THREE_MODS.Climber(dims, THREE_MODS.lookFromAvatar(state.avatar, dims));
    climber._key = key;
    scene3d.setClimber(climber);
  }
  if (res.steps.length) {
    animator = new THREE_MODS.BetaAnimator({ steps: res.steps, spots: res.spots.map((s) => ({ ...s, size: sizeOfSpot(s) })), dims, wall: state.model.wall });
    climber.group.visible = true;
  } else {
    animator = null;
    climber.group.visible = false;
  }
  player.reset();
  renderSteps();
  updateStepper();
  if (!res.ok && res.message) toast(res.message, 'warn', 7000);
  else if (alternative) toast('Beta alternativa calculada.', 'ok', 2500);
}

/** Color "limpio" de las presas para el modo sin textura (más vivo que la muestra con sombras). */
function displayColor() {
  const spec = state.spec;
  if (!spec) return '#ff7a1a';
  if (spec.presetId) return presetById(spec.presetId).hex;
  const cols = state.holds.filter((h) => h.role !== 'off' && h.color).map((h) => h.color);
  const base = cols.length ? [0, 1, 2].map((k) => median(cols.map((c) => c[k]))) : spec.rgb;
  let [r, g, b] = base.map((v) => v / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let hh = 0, l = (mx + mn) / 2, sat = 0;
  const dd = mx - mn;
  if (dd > 1e-6) {
    sat = l > 0.5 ? dd / (2 - mx - mn) : dd / (mx + mn);
    hh = mx === r ? (g - b) / dd + (g < b ? 6 : 0) : mx === g ? (b - r) / dd + 2 : (r - g) / dd + 4;
    hh /= 6;
  }
  if (spec.chromatic) { sat = Math.max(sat, 0.68); l = clamp(l, 0.45, 0.6); }
  const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return rgbToHex(f(hh + 1 / 3) * 255, f(hh) * 255, f(hh - 1 / 3) * 255);
}

function sizeOfSpot(s) {
  const h = state.model.holds.find((q) => q.id === s.id);
  return h ? h.size : 0.06;
}

function renderSteps() {
  const ol = $('#stepsList');
  const res = state.beta;
  const warn = $('#betaWarning');
  if (!res) { ol.innerHTML = ''; return; }
  const moves = res.steps.length ? res.steps.length - 1 : 0;
  const dyn = res.steps.filter((s) => s.dynamic).length;
  const tech = [...new Set(res.steps.flatMap((s) => s.tags || []).filter((t) => !['salida', 'top', 'despegue'].includes(t)))].slice(0, 5);
  const who = state.avatar ? `${state.avatar.name} (${(state.avatar.height * 100).toFixed(0)} cm)` : `escalador de ${state.settings.climberHeight.toFixed(2)} m`;
  $('#betaSummary').textContent = res.steps.length
    ? `${moves} movimientos · ${dyn ? `${dyn} dinámico${dyn > 1 ? 's' : ''} · ` : ''}${who}${tech.length ? ` · ${tech.join(', ')}` : ''}`
    : 'No se ha podido calcular un beta.';
  warn.hidden = !(res.message || res.usedSmears);
  warn.textContent = res.message || (res.usedSmears ? 'Algunos pies van en adherencia (sin presa del bloque) porque no hay pies suficientes.' : '');
  ol.innerHTML = '';
  res.steps.forEach((s, i) => {
    const li = document.createElement('li');
    const chipCls = chipClass(s);
    const chipTxt = chipText(s);
    const tags = (s.tags || []).filter((t) => t !== 'salida').map((t) => `<span class="tag t-${t.replace(/\s+/g, '-')}">${t}</span>`).join('');
    const diff = Array.from({ length: 5 }, (_, k) => `<i class="${k < s.difficulty ? 'on' : ''}"></i>`).join('');
    li.innerHTML = `<button class="step" type="button" data-step="${i}">
      <span class="idx">${i === 0 ? '0' : i}</span>
      <span class="body">
        <span class="row"><span class="chip ${chipCls}">${chipTxt}</span><strong></strong><span class="diff" title="Exigencia ${s.difficulty}/5">${diff}</span></span>
        <p></p>
        ${tags ? `<span class="tags">${tags}</span>` : ''}
      </span></button>`;
    li.querySelector('strong').textContent = s.title;
    li.querySelector('p').textContent = s.detail;
    ol.appendChild(li);
  });
  highlightStep(player.k ?? 0);
}

function chipClass(s) { return s.limb >= 0 ? ['lh', 'rh', 'lf', 'rf'][s.limb] : s.limb === -2 ? 'both' : 'start'; }
function chipText(s) { return s.limb >= 0 ? s.limbShort : s.limb === -2 ? 'MM' : 'S'; }

function highlightStep(k) {
  $$('#stepsList .step').forEach((b) => {
    const i = +b.dataset.step;
    b.classList.toggle('current', i === k);
    b.classList.toggle('past', i < k);
  });
  const cur = $(`#stepsList .step[data-step="${k}"]`);
  if (cur && state.stage === 'beta') {
    const sc = $('.panel-scroll');
    const r = cur.getBoundingClientRect(), pr = sc.getBoundingClientRect();
    if (r.top < pr.top + 60 || r.bottom > pr.bottom - 20) sc.scrollTo({ top: sc.scrollTop + (r.top - pr.top) - 120, behavior: 'smooth' });
  }
  const s = state.beta?.steps?.[k];
  if (s) {
    const chip = $('#playerChip');
    chip.className = 'chip ' + chipClass(s);
    chip.textContent = chipText(s);
    $('#playerTitle').textContent = s.title;
    $('#playerDetail').textContent = s.detail;
    $('#playerCount').textContent = `${k}/${state.beta.steps.length - 1}`;
  }
}

// --- reproductor ---
const player = {
  T: 0, playing: false, speed: 1, k: 0, stopAt: null,
  reset() { this.T = 0; this.k = -1; this.playing = false; this.stopAt = null; this.sync(); this.frame(0); },
  sync() {
    $('#player').classList.toggle('playing', this.playing);
    $('[data-play="toggle"]').setAttribute('aria-label', this.playing ? 'Pausa' : 'Reproducir');
    updateStepper();
  },
  toggle() {
    if (!animator) return;
    if (!this.playing && this.T >= animator.duration - 1e-3) this.T = 0;
    this.playing = !this.playing; this.stopAt = null; this.sync();
  },
  goto(i, animate = true) {
    if (!animator) return;
    const n = state.beta.steps.length;
    i = clamp(i, 0, n - 1);
    if (animate && i > 0) { this.T = animator.timeOfStep(i - 1) + 0.001; this.stopAt = animator.timeOfStep(i); this.playing = true; }
    else { this.T = animator.timeOfStep(i); this.playing = false; this.stopAt = null; }
    this.sync();
  },
  next() { if (!animator) return; this.goto(Math.min(this.k + 1, state.beta.steps.length - 1), true); },
  prev() { if (!animator) return; const target = this.isMidMove ? this.k - 1 : this.k - 1; this.goto(Math.max(0, target), false); },
  frame(dt) {
    if (!scene3d || !climber) return;
    if (!animator) { scene3d.setHighlight(null); return; }
    if (state.stage !== 'beta') {
      // en el paso 3 mostramos la posición de salida
      const rig = animator.rigAt(0);
      climber.update(rig.joints);
      scene3d.setHighlight(null);
      return;
    }
    if (this.playing) {
      this.T += dt * this.speed;
      if (this.stopAt != null && this.T >= this.stopAt) { this.T = this.stopAt; this.playing = false; this.stopAt = null; this.sync(); }
      if (this.T >= animator.duration) { this.T = animator.duration; this.playing = false; this.sync(); }
    }
    const rig = animator.rigAt(this.T);
    climber.update(rig.joints);
    scene3d.followPoint(rig.P, dt);
    this.isMidMove = rig.moving;
    if (rig.k !== this.k) { this.k = rig.k; highlightStep(rig.k); }
    const steps = state.beta.steps;
    const spotOf = (i) => (i >= 0 ? { ...state.beta.spots[i], size: sizeOfSpot(state.beta.spots[i]) } : null);
    const next = steps[rig.k + 1];
    const cur = steps[rig.k];
    const both = cur.limb === -2 && rig.moving;
    scene3d.setHighlight({
      target: rig.moving && cur.to >= 0 ? spotOf(cur.to) : null,
      limb: cur.limb,
      next: both && cur.to2 >= 0 && cur.to2 !== cur.to ? spotOf(cur.to2) : !rig.moving && next && next.to >= 0 ? spotOf(next.to) : null,
      nextLimb: both ? -2 : next ? next.limb : 0,
      trail: rig.moving && rig.limbPos && steps[rig.k].to >= 0 ? [rig.limbPos, state.beta.spots[steps[rig.k].to].center] : null,
      showTrail: state.settings.showTrail,
    });
    const sc = $('#scrubber');
    if (document.activeElement !== sc) { sc.value = String(this.T / animator.duration); setRangeFill(sc); }
  },
};

// ---------------------------------------------------------------------------
// Relieve con IA
// ---------------------------------------------------------------------------
async function enableRelief() {
  const main = mainPhoto();
  if (!main) return;
  if (state.relief) { invalidateModel(true); return; }
  const box = $('#aiStatus');
  box.hidden = false;
  const bar = $('#aiProgress'), txt = $('#aiStatusText');
  bar.style.width = '2%';
  txt.textContent = 'Preparando el modelo de profundidad…';
  try {
    const depthMod = await import('./depth.js');
    sample = depthMod.sampleField;
    // imagen reducida (el modelo trabaja a ~518 px)
    const k = Math.min(1, 640 / Math.max(main.w, main.h));
    const c = makeCanvas(main.w * k, main.h * k);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(main.image, 0, 0, c.width, c.height);
    const id = g.getImageData(0, 0, c.width, c.height);
    const res = await depthMod.estimateDepth(id, (m) => {
      if (m.type === 'progress' && m.total) {
        const p = clamp(m.loaded / m.total, 0, 1);
        bar.style.width = `${Math.max(3, p * 100)}%`;
        txt.textContent = p < 1 ? `Descargando modelo… ${Math.round(p * 100)}% (${(m.total / 1e6).toFixed(0)} MB)` : 'Modelo listo';
      } else if (m.type === 'status') txt.textContent = m.message;
    });
    if (mainPhoto() !== main) return;
    state.relief = depthMod.depthToRelief(res);
    bar.style.width = '100%';
    txt.textContent = 'Relieve aplicado al modelo 3D.';
    invalidateModel(true);
    toast('Relieve calculado con IA.', 'ok');
  } catch (err) {
    console.warn(err);
    state.settings.aiRelief = false;
    $('#aiRelief').checked = false;
    bar.style.width = '0';
    txt.textContent = `No disponible: ${err.message}. Se usa el relieve estimado por tamaño de presa.`;
    toast('No se ha podido cargar el modelo de profundidad. El 3D sigue funcionando con relieve estimado.', 'warn', 7000);
  }
}

// ---------------------------------------------------------------------------
// Ejemplo
// ---------------------------------------------------------------------------
async function loadDemo() {
  showApp();
  busy(true, 'Generando el ejemplo…');
  await nextFrame();
  const { makeDemoPhotos } = await import('./demo.js');
  const demo = await makeDemoPhotos();
  // reiniciar (el ejemplo es un proyecto nuevo)
  resetProjectState();
  busy(false);
  const s = demo.settings;
  Object.assign(state.settings, { visibleHeight: s.visibleHeight, visibleAuto: false, angle: s.angle, climberHeight: s.climberHeight, ape: s.ape, type: 'boulder', feetMode: 'route', kink: false, baseOffset: 0 });
  state.project = { id: 'pj-ejemplo', name: 'Ejemplo · bloque naranja', createdAt: Date.now(), nameEdited: true };
  syncWallInputs();
  await addFiles(demo.files);
  goto('holds');
  const preset = presetById(s.color);
  setSpec(makeColorSpec(preset.rgb, 'preset', preset.id));
  toast('Ejemplo cargado: 2 fotos del mismo bloque naranja (la segunda incluye el top).', 'ok', 6000);
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------
function bindUI() {
  // swatches
  const sw = $('#swatches');
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.preset = p.id;
    b.style.setProperty('--c', p.hex);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', 'false');
    b.setAttribute('aria-label', p.name);
    b.title = p.name;
    b.addEventListener('click', () => { setSpec(makeColorSpec(p.rgb, 'preset', p.id)); if (state.tool === 'pick') setTool('select'); });
    sw.appendChild(b);
  }

  // ficheros
  for (const id of ['#fileInput', '#fileInputHero']) {
    $(id).addEventListener('change', (e) => { if (e.target.files.length) addFiles(e.target.files); e.target.value = ''; });
  }
  const dz = $('#dropzone');
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  $('#photoList').addEventListener('click', (e) => {
    const m = e.target.closest('[data-main]'), r = e.target.closest('[data-remove]');
    if (m) setMain(+m.dataset.main);
    if (r) removePhoto(+r.dataset.remove);
  });
  $('#photoStrip').addEventListener('click', (e) => {
    const b = e.target.closest('[data-view-photo]');
    if (!b) return;
    const v = b.dataset.viewPhoto;
    state.viewPhoto = v === 'combined' ? 'combined' : +v;
    if (state.viewPhoto !== 'combined' && state.photos[state.viewPhoto]?.isMain) state.viewPhoto = 'combined';
    renderStrip();
    refreshEditorSource();
  });

  // acciones generales
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]');
    if (!a) return;
    const act = a.dataset.action;
    if (act === 'demo') loadDemo();
    else if (act === 'home') { if ($('#app').hidden && state.photos.length) showApp(); else showLanding(); }
    else if (act === 'help') $('#helpModal').showModal();
    else if (act === 'next') {
      if (state.stage === 'beta') player.toggle();
      else goto(STAGES[STAGES.indexOf(state.stage) + 1]);
    } else if (act === 'prev') goto(STAGES[Math.max(0, STAGES.indexOf(state.stage) - 1)]);
    else if (act === 'reset-roles') { state.overrides = []; state.manual.forEach((m) => (m.role = 'hand')); rebuildHolds(); toast('Funciones restablecidas.', 'ok', 2000); }
    else if (act === 'alt-beta') computeBeta(true);
    else if (act === 'copy-beta') copyBeta();
    else if (act === 'export-glb') exportGLB();
    else if (act === 'export-png') exportPNG();
  });
  $$('.stepper [data-goto]').forEach((b) => b.addEventListener('click', () => goto(b.dataset.goto)));
  $$('[data-view]').forEach((b) => b.addEventListener('click', () => { setView(b.dataset.view); if (b.dataset.view === '3d') ensureModel(); }));
  $$('[data-tool]').forEach((b) => b.addEventListener('click', () => {
    const t = b.dataset.tool;
    if (t === 'measure') {
      const on = state.tool !== 'measure';
      if (on) { setView('2d'); if (state.photos.length > 1 && state.viewPhoto === 'combined') toast('Elige abajo la foto lateral en la que medir.', 'info', 3500); }
      setTool(on ? 'measure' : 'select');
      return;
    }
    setTool(state.tool === t && t === 'pick' ? 'select' : t);
  }));
  $$('[data-zoom]').forEach((b) => b.addEventListener('click', () => {
    const z = b.dataset.zoom;
    if (z === 'fit') editor.fit(); else editor.zoomBy(z === 'in' ? 1.3 : 1 / 1.3);
  }));

  // popover
  $('#rolePopover').addEventListener('click', (e) => {
    const b = e.target.closest('[data-role]');
    if (!b || popIndex < 0) return;
    const i = popIndex;
    closePopover();
    setRole(i, b.dataset.role);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!$('#rolePopover').hidden && !e.target.closest('#rolePopover') && e.target.id !== 'editorCanvas') closePopover();
  });

  // tolerancia
  let tolTimer = 0;
  $('#tolerance').addEventListener('input', (e) => {
    state.tolerance = +e.target.value;
    $('#toleranceOut').textContent = e.target.value;
    setRangeFill(e.target);
    clearTimeout(tolTimer);
    tolTimer = setTimeout(() => state.spec && runDetection(), 140);
  });
  $('#showMask').addEventListener('change', (e) => { state.settings.showMask = e.target.checked; updateOverlay(); });
  $('#showNumbers').addEventListener('change', (e) => { state.settings.showNumbers = e.target.checked; updateOverlay(); scene3d && scene3d.setNumbers(e.target.checked); });

  // muro
  const bindRange = (id, key, fmt, opts = {}) => {
    $(id).addEventListener('input', (e) => {
      const v = +e.target.value;
      state.settings[key] = opts.scale ? v / opts.scale : v;
      if (opts.onSet) opts.onSet(v);
      $(id + 'Out').textContent = fmt(state.settings[key]);
      setRangeFill(e.target);
      if (key === 'angle') $$('#anglePresets button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.angle === v)));
      if (opts.overlay) updateOverlay();
      if (opts.roles) rebuildHolds(); else invalidateModel(true);
    });
  };
  bindRange('#angle', 'angle', angleLabel);
  bindRange('#kinkHeight', 'kinkHeight', (v) => `${v.toFixed(2)} m`);
  bindRange('#angle2', 'angle2', (v) => `${v}°`);
  bindRange('#visibleHeight', 'visibleHeight', (v) => `${v.toFixed(2)} m`, { overlay: true, roles: true, onSet: () => (state.settings.visibleAuto = false) });
  bindRange('#baseOffset', 'baseOffset', (v) => `${v.toFixed(2)} m`, { overlay: true, roles: true });
  bindRange('#climberHeight', 'climberHeight', (v) => `${v.toFixed(2)} m`, { overlay: true });
  bindRange('#ape', 'ape', (v) => `${v >= 0 ? '+' : ''}${v} cm`);
  bindRange('#reliefScale', 'reliefScale', (v) => `${Math.round(v * 100)}%`, { scale: 100 });
  $('#kink').addEventListener('change', (e) => { state.settings.kink = e.target.checked; invalidateModel(true); });
  $$('#anglePresets button').forEach((b) => b.addEventListener('click', () => {
    state.settings.angle = +b.dataset.angle; syncWallInputs(); invalidateModel(true);
  }));
  $$('[data-type]').forEach((b) => b.addEventListener('click', () => {
    state.settings.type = b.dataset.type; syncWallInputs(); rebuildHolds();
    toast(b.dataset.type === 'traverse' ? 'Travesía: salida en un extremo y final (TOP) en el otro.' : 'Bloque: de la salida al top.', 'info', 2600);
  }));
  $$('[data-feet]').forEach((b) => b.addEventListener('click', () => { state.settings.feetMode = b.dataset.feet; syncWallInputs(); invalidateModel(true); }));
  $('#aiRelief').addEventListener('change', (e) => {
    state.settings.aiRelief = e.target.checked;
    if (e.target.checked) enableRelief(); else invalidateModel(true);
  });

  // vista 3D
  $$('[data-cam]').forEach((b) => b.addEventListener('click', () => scene3d && scene3d.setCameraPreset(b.dataset.cam)));
  $('#followCam').addEventListener('change', (e) => { state.settings.follow = e.target.checked; if (scene3d) scene3d.follow = e.target.checked; });
  $('#photoTexture').addEventListener('change', (e) => { state.settings.photoTexture = e.target.checked; scene3d && scene3d.setPhotoMode(e.target.checked); });
  $('#showTrail').addEventListener('change', (e) => { state.settings.showTrail = e.target.checked; });

  // reproductor
  $$('[data-play]').forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.play;
    if (a === 'toggle') player.toggle(); else if (a === 'next') player.next(); else player.prev();
  }));
  $('#speed').addEventListener('change', (e) => (player.speed = +e.target.value));
  $('#scrubber').addEventListener('input', (e) => {
    if (!animator) return;
    player.playing = false; player.stopAt = null; player.sync();
    player.T = +e.target.value * animator.duration;
    setRangeFill(e.target);
  });
  $('#stepsList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    if (state.view !== '3d') setView('3d');
    player.goto(+b.dataset.step, true);
  });

  // teclado
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea') && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if ($('#app').hidden || $('#helpModal').open) return;
    if (e.key === 'Escape') { closePopover(); if (state.tool !== 'select') setTool('select'); return; }
    if (state.stage === 'beta') {
      if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); player.toggle(); }
      else if (e.key === 'ArrowRight' && e.target.type !== 'range') { e.preventDefault(); player.next(); }
      else if (e.key === 'ArrowLeft' && e.target.type !== 'range') { e.preventDefault(); player.prev(); }
    }
    if (state.stage === 'holds' && !e.metaKey && !e.ctrlKey) {
      const k = e.key.toLowerCase();
      if (k === 's') setTool('select'); else if (k === 'a') setTool('add'); else if (k === 'd') setTool('erase'); else if (k === 'c') setTool('pick');
    }
  });

  $$('input[type="range"]').forEach(setRangeFill);
}

async function copyBeta() {
  if (!state.beta?.steps?.length) return;
  const st = state.settings;
  const lines = [`Beta3D — ${st.type === 'traverse' ? 'Travesía' : 'Bloque'} · muro ${angleLabel(st.angle)} · escalador ${st.climberHeight.toFixed(2)} m`, ''];
  state.beta.steps.forEach((s, i) => lines.push(`${i}. ${s.title} — ${s.detail}`));
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    toast('Beta copiado al portapapeles.', 'ok', 2200);
  } catch (_) {
    download(new Blob([lines.join('\n')], { type: 'text/plain' }), 'beta3d-beta.txt');
  }
}

async function exportGLB() {
  if (!scene3d) return;
  busy(true, 'Exportando modelo 3D…');
  try {
    const blob = await scene3d.exportGLB();
    download(blob, 'beta3d-bloque.glb');
    toast('Modelo 3D exportado (.glb). Ábrelo en Blender o en cualquier visor glTF.', 'ok');
  } catch (err) {
    console.error(err);
    toast('No se ha podido exportar el modelo.', 'err');
  } finally { busy(false); }
}
async function exportPNG() {
  if (!scene3d) return;
  const blob = await scene3d.screenshot();
  if (blob) download(blob, 'beta3d-captura.png');
}


// ---------------------------------------------------------------------------
// Guardado local (IndexedDB) — nada sale del dispositivo
// ---------------------------------------------------------------------------
let saveTimer = 0, saving = false, saveAgain = false;
const PRESET_NAMES = Object.fromEntries(PRESETS.map((p) => [p.id, p.name]));

function setSaveState(text, cls = '') {
  const el = $('#saveState');
  el.hidden = !text;
  el.textContent = text || '';
  el.className = `save-state ${cls}`;
}

function defaultProjectName() {
  const d = new Date();
  const color = state.spec ? (state.spec.presetId ? PRESET_NAMES[state.spec.presetId] : describeColor(state.spec)) : null;
  const date = d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  return `${state.settings.type === 'traverse' ? 'Travesía' : 'Bloque'}${color ? ' ' + color.toLowerCase() : ''} · ${date}`;
}

function scheduleSave() {
  if (!state.photos.length || state.restoring) return;
  clearTimeout(saveTimer);
  setSaveState('Sin guardar', 'saving');
  saveTimer = setTimeout(saveProject, 1200);
}

async function photoBlob(p) {
  if (p.blob) return p.blob;
  const c = makeCanvas(p.w, p.h);
  c.getContext('2d').drawImage(p.image, 0, 0, p.w, p.h);
  p.blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9));
  return p.blob;
}

function projectThumb() {
  const c = state.composite;
  if (!c) return null;
  const b = c.bounds;
  const W = 360, Hh = Math.round((W * (b.y1 - b.y0)) / (b.x1 - b.x0));
  const t = makeCanvas(W, Math.min(480, Hh));
  const g = t.getContext('2d');
  const k = W / (b.x1 - b.x0);
  g.drawImage(c.canvas, 0, 0, W, Hh);
  g.lineWidth = 2.5;
  for (const h of state.holds) {
    if (h.role === 'off' || !h.contour) continue;
    g.strokeStyle = h.role === 'start' ? '#34d399' : h.role === 'top' ? '#facc15' : '#ffffff';
    g.beginPath();
    h.contour.forEach(([x, y], i) => (i ? g.lineTo((x - b.x0) * k, (y - b.y0) * k) : g.moveTo((x - b.x0) * k, (y - b.y0) * k)));
    g.closePath(); g.stroke();
  }
  return t.toDataURL('image/jpeg', 0.78);
}

async function serializeProject() {
  const pj = state.project;
  const photos = [];
  for (const p of state.photos) photos.push({ name: p.name, blob: await photoBlob(p), isMain: p.isMain });
  const keep = ['type', 'angle', 'kink', 'kinkHeight', 'angle2', 'visibleHeight', 'visibleAuto', 'baseOffset', 'climberHeight', 'ape', 'feetMode', 'aiRelief', 'reliefScale', 'level', 'style'];
  const settings = Object.fromEntries(keep.map((k) => [k, state.settings[k]]));
  return {
    id: pj.id, name: pj.name, createdAt: pj.createdAt, updatedAt: Date.now(),
    thumb: projectThumb(), photos,
    spec: state.spec, tolerance: state.tolerance,
    overrides: state.overrides, manual: state.manual,
    settings, stage: state.stage,
    holdsCount: state.holds.filter((h) => h.role !== 'off').length,
    moves: state.beta?.steps?.length ? state.beta.steps.length - 1 : null,
  };
}

async function saveProject() {
  if (!state.photos.length) return;
  if (saving) { saveAgain = true; return; }
  saving = true;
  if (!state.project) state.project = { id: uid('pj'), name: defaultProjectName(), createdAt: Date.now(), nameEdited: false };
  else if (!state.project.nameEdited) state.project.name = defaultProjectName();
  setSaveState('Guardando…', 'saving');
  try {
    await db.put('projects', await serializeProject());
    await db.meta('lastProject', state.project.id);
    setSaveState('Guardado en este dispositivo');
    if (!state.persistAsked) { state.persistAsked = true; requestPersistence(); }
  } catch (err) {
    console.error(err);
    setSaveState('No se pudo guardar', 'error');
    if (!state.saveWarned) { state.saveWarned = true; toast('No se ha podido guardar (¿modo privado o sin espacio?). Puedes seguir trabajando; exporta el proyecto a archivo si quieres conservarlo.', 'warn', 8000); }
  } finally {
    saving = false;
    if (saveAgain) { saveAgain = false; scheduleSave(); }
  }
}

function resetProjectState() {
  state.photos = []; state.spec = null; state.holds = []; state.overrides = []; state.manual = [];
  state.composite = null; state.relief = null; state.beta = null; state.betaHistory = [];
  state.project = null; state.viewPhoto = 'combined'; state.tolerance = 40;
  animator = null;
  if (climber) climber.group.visible = false;
  modelDirty = true; betaDirty = true;
  if (scene3d) scene3d.focus = null;
  $('#tolerance').value = 40; $('#toleranceOut').textContent = '40'; setRangeFill($('#tolerance'));
  $$('#swatches .swatch').forEach((b) => b.setAttribute('aria-checked', 'false'));
  $('#customColor').hidden = true;
  setSaveState('');
  renderPhotoList(); renderStrip(); refreshEditorSource(); updateStats();
}

async function openProject(id) {
  let rec;
  try { rec = await db.get('projects', id); } catch (_) { rec = null; }
  if (!rec) { toast('No se ha encontrado el bloque.', 'err'); return; }
  $('#projectsModal').open && $('#projectsModal').close();
  resetProjectState();
  showApp();
  busy(true, 'Abriendo bloque…');
  state.restoring = true;
  try {
    for (const ph of rec.photos) {
      const file = new File([ph.blob], ph.name || 'foto.jpg', { type: ph.blob.type || 'image/jpeg' });
      const p = await loadPhoto(file);
      p.blob = ph.blob; p.name = ph.name; p.isMain = !!ph.isMain;
      state.photos.push(p);
    }
    if (!state.photos.some((p) => p.isMain) && state.photos[0]) state.photos[0].isMain = true;
    state.project = { id: rec.id, name: rec.name, createdAt: rec.createdAt, nameEdited: true };
    Object.assign(state.settings, rec.settings || {});
    state.tolerance = rec.tolerance ?? 40;
    $('#tolerance').value = state.tolerance; $('#toleranceOut').textContent = String(state.tolerance); setRangeFill($('#tolerance'));
    state.overrides = rec.overrides || []; state.manual = rec.manual || [];
    syncWallInputs(); syncLevelStyle();
    if (rec.spec) {
      state.spec = rec.spec;
      $$('#swatches .swatch').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.preset === rec.spec.presetId)));
      $('#customColor').hidden = rec.spec.source !== 'sample';
      if (rec.spec.source === 'sample') $('#customColor .cc-dot').style.background = rec.spec.hex;
      busy(false);
      await runDetection();
    }
    renderPhotoList(); renderStrip(); refreshEditorSource();
    busy(false);
    state.restoring = false;
    const target = rec.stage && canEnter(rec.stage) ? rec.stage : state.spec ? 'holds' : 'photos';
    goto(target);
    setSaveState('Guardado en este dispositivo');
    toast(`"${rec.name}" abierto.`, 'ok', 2500);
  } catch (err) {
    console.error(err);
    toast('No se ha podido abrir el bloque guardado.', 'err');
  } finally { busy(false); state.restoring = false; }
}

function newProject() {
  $('#projectsModal').open && $('#projectsModal').close();
  resetProjectState();
  showApp();
  goto('photos');
}

const fmtDate = (t) => new Date(t).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function projectCard(p, current) {
  const el = document.createElement('article');
  el.className = 'pj-card' + (current ? ' current' : '');
  el.innerHTML = `
    <button class="pj-thumb" type="button" data-pj-open="${p.id}" aria-label="Abrir">${current ? '<span class="pj-badge">Abierto</span>' : ''}</button>
    <div class="pj-info">
      <input class="pj-name" data-pj-name="${p.id}" maxlength="60" aria-label="Nombre del bloque" />
      <span class="pj-meta">${fmtDate(p.updatedAt)} · ${p.photos.length} foto${p.photos.length > 1 ? 's' : ''}${p.holdsCount ? ` · ${p.holdsCount} presas` : ''}${p.moves ? ` · ${p.moves} mov.` : ''}</span>
      <div class="pj-actions">
        <button class="btn btn-primary" type="button" data-pj-open="${p.id}">Abrir</button>
        <button class="btn btn-soft" type="button" data-pj-export="${p.id}">Exportar</button>
        <button class="btn btn-ghost" type="button" data-pj-del="${p.id}">Borrar</button>
      </div>
    </div>`;
  el.querySelector('.pj-name').value = p.name;
  if (p.thumb) el.querySelector('.pj-thumb').style.backgroundImage = `url(${p.thumb})`;
  return el;
}

async function listProjects() {
  try { return (await db.all('projects')).sort((a, b) => b.updatedAt - a.updatedAt); } catch (_) { return null; }
}

async function renderProjects() {
  const grid = $('#projectGrid');
  const list = await listProjects();
  grid.innerHTML = '';
  if (list === null) { grid.innerHTML = '<p class="pj-empty">Este navegador no permite guardar datos locales (¿modo privado?).</p>'; return; }
  if (!list.length) grid.innerHTML = '<p class="pj-empty">Aún no tienes bloques guardados. Se guardan solos mientras trabajas.</p>';
  for (const p of list) grid.appendChild(projectCard(p, state.project && state.project.id === p.id));
  const info = await storageInfo();
  $('#pjStorage').textContent = `${formatBytes(info.usage)} usados${info.quota ? ` de ${formatBytes(info.quota)}` : ''}${info.persisted ? ' · almacenamiento persistente' : ''}`;
}

async function renderSavedHome() {
  const list = await listProjects();
  const box = $('#savedHome');
  if (!list || !list.length) { box.hidden = true; return; }
  box.hidden = false;
  const grid = $('#savedHomeGrid');
  grid.innerHTML = '';
  for (const p of list.slice(0, 4)) grid.appendChild(projectCard(p, false));
}

async function onProjectsClick(e) {
  const open = e.target.closest('[data-pj-open]'), exp = e.target.closest('[data-pj-export]'), del = e.target.closest('[data-pj-del]');
  if (open) openProject(open.dataset.pjOpen);
  if (exp) {
    const rec = await db.get('projects', exp.dataset.pjExport);
    if (rec) {
      const blob = await exportRecord('project', rec);
      download(blob, `${rec.name.replace(/[^\p{L}\p{N} _.-]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'bloque'}.beta3d`);
    }
  }
  if (del) {
    if (del.dataset.confirm !== '1') {
      del.dataset.confirm = '1'; del.textContent = '¿Seguro?';
      setTimeout(() => { del.dataset.confirm = ''; del.textContent = 'Borrar'; }, 3000);
      return;
    }
    await db.del('projects', del.dataset.pjDel);
    if (state.project && state.project.id === del.dataset.pjDel) state.project = null;
    renderProjects(); renderSavedHome();
    toast('Bloque borrado de este dispositivo.', 'info', 2200);
  }
}

async function onProjectRename(e) {
  const inp = e.target.closest('[data-pj-name]');
  if (!inp) return;
  const rec = await db.get('projects', inp.dataset.pjName);
  if (!rec) return;
  rec.name = inp.value.trim() || rec.name;
  await db.put('projects', rec);
  if (state.project && state.project.id === rec.id) { state.project.name = rec.name; state.project.nameEdited = true; }
  renderSavedHome();
}

async function onImport(file) {
  try {
    const { kind, data } = await importFile(file);
    if (kind === 'project') {
      if (await db.get('projects', data.id)) data.id = uid('pj');
      data.updatedAt = Date.now();
      await db.put('projects', data);
      toast(`Bloque "${data.name}" importado.`, 'ok');
      renderProjects(); renderSavedHome();
    } else {
      if (await db.get('avatars', data.id)) data.id = uid('av');
      await db.put('avatars', data);
      toast(`Avatar "${data.name}" importado.`, 'ok');
    }
  } catch (err) { toast(err.message, 'err', 6000); }
}

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------
let studio = null;
async function openAvatarStudio(edit = false) {
  try {
    if (!studio) {
      const { AvatarStudio } = await import('./avatar/avatar-ui.js');
      studio = new AvatarStudio({ onSave: (av) => applyAvatar(av, true), onUseGeneric: () => applyAvatar(null, true), toast });
    }
    await studio.open(edit ? state.avatar : null);
  } catch (err) {
    console.error(err);
    toast('No se ha podido abrir el estudio de avatar.', 'err');
  }
}

function applyAvatar(av, persist = false) {
  state.avatar = av || null;
  if (persist) db.meta('activeAvatar', av ? av.id : null).catch(() => {});
  const card = $('#climberCard');
  card.classList.toggle('active', !!av);
  $('#ccName').textContent = av ? av.name : 'Escalador genérico';
  $('#ccMeta').textContent = av ? `${(av.height * 100).toFixed(0)} cm · índice ${av.ape >= 0 ? '+' : ''}${av.ape} cm · medidas reales` : 'Proporciones medias';
  $('#ccBtn').textContent = av ? 'Cambiar' : 'Crear mi avatar';
  const ph = $('#ccAvatar');
  ph.style.backgroundImage = av && av.thumb ? `url(${av.thumb})` : '';
  ph.querySelector('svg').style.display = av && av.thumb ? 'none' : '';
  $('#genericBody').hidden = !!av;
  $('#genericHint').hidden = !!av;
  if (persist) toast(av ? `Usando tu avatar "${av.name}".` : 'Usando el escalador genérico.', 'ok', 2500);
  updateOverlay();
  invalidateModel(true);
}

function syncLevelStyle() {
  $$('[data-level]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.level === state.settings.level)));
  $$('[data-style]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.style === state.settings.style)));
}

function bindV2() {
  $('#projectGrid').addEventListener('click', onProjectsClick);
  $('#savedHomeGrid').addEventListener('click', onProjectsClick);
  $('#projectGrid').addEventListener('change', onProjectRename);
  $('#savedHomeGrid').addEventListener('change', onProjectRename);
  $('#importFile').addEventListener('change', (e) => { if (e.target.files[0]) onImport(e.target.files[0]); e.target.value = ''; });
  $$('[data-level]').forEach((b) => b.addEventListener('click', () => { state.settings.level = b.dataset.level; syncLevelStyle(); invalidateModel(true); scheduleSave(); }));
  $$('[data-style]').forEach((b) => b.addEventListener('click', () => { state.settings.style = b.dataset.style; syncLevelStyle(); invalidateModel(true); scheduleSave(); }));
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-action]');
    if (!a) return;
    const act = a.dataset.action;
    if (act === 'projects') { renderProjects(); $('#projectsModal').showModal(); }
    else if (act === 'new-project') newProject();
    else if (act === 'avatar') openAvatarStudio(!!state.avatar && a.id === 'ccBtn');
  });
  window.addEventListener('beforeunload', () => { if (saveTimer) saveProject(); });
}

async function initStorage() {
  try {
    const id = await db.meta('activeAvatar');
    if (id) { const av = await db.get('avatars', id); if (av) applyAvatar(av); }
  } catch (_) { /* sin almacenamiento */ }
  renderSavedHome();
}

// ---------------------------------------------------------------------------
// Inicio
// ---------------------------------------------------------------------------
bindUI();
bindV2();
syncWallInputs();
syncLevelStyle();
updateStepper();
initStorage();
window.__beta3d = { state, goto, loadDemo, player, get scene() { return scene3d; }, get editor() { return editor; } };
if (new URLSearchParams(location.search).has('demo')) loadDemo();

// Almacenamiento 100 % local (IndexedDB). Nada sale del dispositivo.
// Tiendas: projects (bloques), avatars (escaladores), meta (preferencias).

const DB_NAME = 'beta3d';
const DB_VER = 1;
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in self)) { reject(new Error('Tu navegador no permite guardar datos locales (IndexedDB).')); return; }
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('avatars')) db.createObjectStore('avatars', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir el almacenamiento local.'));
    req.onblocked = () => reject(new Error('El almacenamiento está bloqueado por otra pestaña.'));
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((r) => { out = r; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Operación cancelada (¿sin espacio?)'));
  }));
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const db = {
  put: (store, obj) => tx(store, 'readwrite', (s) => reqP(s.put(obj))),
  get: (store, key) => tx(store, 'readonly', (s) => reqP(s.get(key))),
  all: (store) => tx(store, 'readonly', (s) => reqP(s.getAll())),
  del: (store, key) => tx(store, 'readwrite', (s) => reqP(s.delete(key))),
  async meta(key, value) {
    if (value === undefined) { const r = await db.get('meta', key); return r ? r.value : undefined; }
    return db.put('meta', { key, value });
  },
};

export function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Pide al navegador que no borre los datos automáticamente. */
export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch (_) { /* no soportado */ }
  return false;
}

export async function storageInfo() {
  const out = { usage: 0, quota: 0, persisted: false };
  try {
    if (navigator.storage?.estimate) Object.assign(out, await navigator.storage.estimate());
    if (navigator.storage?.persisted) out.persisted = await navigator.storage.persisted();
  } catch (_) { /* */ }
  return out;
}

// ---------- exportación / importación a archivo (sigue siendo local) ----------
const blobToDataURL = (b) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); });
async function dataURLToBlob(u) { const r = await fetch(u); return r.blob(); }

async function deepEncode(v) {
  if (v instanceof Blob) return { __blob: await blobToDataURL(v) };
  if (v instanceof Float32Array) return { __f32: Array.from(v) };
  if (Array.isArray(v)) return Promise.all(v.map(deepEncode));
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = await deepEncode(x);
    return o;
  }
  return v;
}
async function deepDecode(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (v.__blob) return dataURLToBlob(v.__blob);
    if (v.__f32) return Float32Array.from(v.__f32);
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = await deepDecode(x);
    return o;
  }
  if (Array.isArray(v)) return Promise.all(v.map(deepDecode));
  return v;
}

export async function exportRecord(kind, record) {
  const payload = { format: `beta3d-${kind}`, version: 1, exportedAt: new Date().toISOString(), data: await deepEncode(record) };
  return new Blob([JSON.stringify(payload)], { type: 'application/json' });
}

export async function importFile(file) {
  const text = await file.text();
  let json;
  try { json = JSON.parse(text); } catch (_) { throw new Error('El archivo no es un proyecto de Beta3D válido.'); }
  if (!json || !/^beta3d-(project|avatar)$/.test(json.format)) throw new Error('El archivo no es un proyecto ni un avatar de Beta3D.');
  return { kind: json.format.slice(7), data: await deepDecode(json.data) };
}

export function formatBytes(n) {
  if (!n) return '0 MB';
  if (n < 1e6) return `${Math.round(n / 1e3)} kB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(1)} MB`;
  return `${(n / 1e9).toFixed(2)} GB`;
}

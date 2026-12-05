// Cliente del worker de profundidad + conversión del mapa de profundidad en relieve (metros).

let worker = null;
let seq = 0;

/**
 * Estima la profundidad relativa de una imagen.
 * @param {ImageData} imageData
 * @param {(p:{type:string,loaded?:number,total?:number,message?:string})=>void} onProgress
 * @returns {Promise<{width:number,height:number,depth:Float32Array}>}
 */
export function estimateDepth(imageData, onProgress) {
  return new Promise((resolve, reject) => {
    try {
      if (!worker) worker = new Worker(new URL('./depth-worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      reject(new Error('Tu navegador no admite workers de módulo.'));
      return;
    }
    const id = ++seq;
    const timeout = setTimeout(() => { cleanup(); reject(new Error('Tiempo de espera agotado al descargar el modelo.')); }, 240000);
    const onMsg = (e) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress' || m.type === 'status') onProgress && onProgress(m);
      else if (m.type === 'result') { cleanup(); resolve(m); }
      else if (m.type === 'error') { cleanup(); reject(new Error(m.message)); }
    };
    const onErr = (e) => { cleanup(); reject(new Error(e.message || 'Error en el worker de profundidad')); };
    function cleanup() {
      clearTimeout(timeout);
      worker.removeEventListener('message', onMsg);
      worker.removeEventListener('error', onErr);
    }
    worker.addEventListener('message', onMsg);
    worker.addEventListener('error', onErr);
    const copy = new Uint8ClampedArray(imageData.data);
    worker.postMessage({ id, width: imageData.width, height: imageData.height, data: copy.buffer }, [copy.buffer]);
  });
}

function percentile(arr, p) {
  const a = Float32Array.from(arr).sort();
  return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1))))];
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (2 * r + 1);
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

/**
 * Convierte la profundidad relativa (inversa: mayor = más cerca) en un campo de relieve
 * normalizado respecto al plano dominante del muro. Devuelve valores aprox. en [-0.3, 1].
 */
export function depthToRelief(res) {
  const { width: w, height: h, depth } = res;
  const lo = percentile(depth, 0.02), hi = percentile(depth, 0.98);
  const span = hi - lo || 1;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = Math.min(1.2, Math.max(-0.2, (depth[i] - lo) / span));
  // ajuste de plano (mínimos cuadrados) sobre una rejilla
  let Sxx = 0, Sxy = 0, Sx = 0, Syy = 0, Sy = 0, S1 = 0, Sxz = 0, Syz = 0, Sz = 0;
  const step = Math.max(1, Math.floor(Math.min(w, h) / 64));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const z = d[y * w + x], X = x / w, Y = y / h;
    Sxx += X * X; Sxy += X * Y; Sx += X; Syy += Y * Y; Sy += Y; S1 += 1; Sxz += X * z; Syz += Y * z; Sz += z;
  }
  const A = [[Sxx, Sxy, Sx], [Sxy, Syy, Sy], [Sx, Sy, S1]], B = [Sxz, Syz, Sz];
  const sol = solve3(A, B) || [0, 0, Sz / S1];
  const r = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    r[i] = d[i] - (sol[0] * (x / w) + sol[1] * (y / h) + sol[2]);
  }
  const smooth = boxBlur(r, w, h, Math.max(1, Math.round(Math.min(w, h) / 260)));
  // escala robusta: el 99 % de los residuos positivos → 1
  const pos = [];
  for (let i = 0; i < smooth.length; i += 7) if (smooth[i] > 0) pos.push(smooth[i]);
  const s99 = pos.length ? percentile(pos, 0.99) : 1;
  const med = percentile(smooth, 0.5);
  for (let i = 0; i < smooth.length; i++) smooth[i] = Math.max(-0.3, Math.min(1.2, (smooth[i] - med) / (s99 - med || 1)));
  return { width: w, height: h, data: smooth };
}

function solve3(A, b) {
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A);
  if (Math.abs(D) < 1e-12) return null;
  const col = (k) => A.map((row, i) => row.map((v, j) => (j === k ? b[i] : v)));
  return [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
}

/** Muestreo bilineal de un campo (coordenadas normalizadas 0..1). */
export function sampleField(f, x, y) {
  if (x < 0 || y < 0 || x > 1 || y > 1) return 0;
  const fx = x * (f.width - 1), fy = y * (f.height - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(f.width - 1, x0 + 1), y1 = Math.min(f.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const d = f.data, w = f.width;
  return (d[y0 * w + x0] * (1 - tx) + d[y0 * w + x1] * tx) * (1 - ty) + (d[y1 * w + x0] * (1 - tx) + d[y1 * w + x1] * tx) * ty;
}

// Worker de profundidad monocular (Depth Anything V2 small) con Transformers.js.
// Se carga bajo demanda; los pesos se descargan de Hugging Face y quedan en la caché del navegador.
// Transformers.js se carga desde el CDN (sólo cuando se activa el relieve con IA)
import { pipeline, env, RawImage } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

const MODEL = 'onnx-community/depth-anything-v2-small';
env.allowLocalModels = false;
env.useBrowserCache = true;

let estimatorPromise = null;

async function pickDevice() {
  try {
    if (self.navigator && navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter && adapter.features && adapter.features.has('shader-f16')) return { device: 'webgpu', dtype: 'fp16' };
    }
  } catch (_) { /* sin WebGPU */ }
  return { device: 'wasm', dtype: 'q8' };
}

function getEstimator(post) {
  if (estimatorPromise) return estimatorPromise;
  estimatorPromise = (async () => {
    const files = new Map();
    const progress_callback = (p) => {
      if (p.status === 'progress' && p.file) {
        files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
        let loaded = 0, total = 0;
        for (const f of files.values()) { loaded += f.loaded; total += f.total; }
        post({ type: 'progress', loaded, total });
      } else if (p.status === 'ready') post({ type: 'progress', loaded: 1, total: 1 });
    };
    const pref = await pickDevice();
    post({ type: 'status', message: pref.device === 'webgpu' ? 'Usando WebGPU' : 'Usando WebAssembly' });
    try {
      return await pipeline('depth-estimation', MODEL, { ...pref, progress_callback });
    } catch (err) {
      if (pref.device === 'wasm') throw err;
      post({ type: 'status', message: 'WebGPU no disponible, usando WebAssembly' });
      return await pipeline('depth-estimation', MODEL, { device: 'wasm', dtype: 'q8', progress_callback });
    }
  })();
  estimatorPromise.catch(() => { estimatorPromise = null; });
  return estimatorPromise;
}

self.onmessage = async (e) => {
  const { id, width, height, data } = e.data;
  const post = (msg) => self.postMessage({ id, ...msg });
  try {
    const estimator = await getEstimator(post);
    post({ type: 'status', message: 'Calculando profundidad…' });
    const image = new RawImage(new Uint8ClampedArray(data), width, height, 4);
    const out = await estimator(image);
    const t = out.predicted_depth;
    const [h, w] = t.dims.slice(-2);
    const arr = Float32Array.from(t.data);
    self.postMessage({ id, type: 'result', width: w, height: h, depth: arr }, [arr.buffer]);
  } catch (err) {
    post({ type: 'error', message: String(err && err.message ? err.message : err) });
  }
};

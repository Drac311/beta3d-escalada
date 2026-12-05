// Detección de pose y silueta con MediaPipe Pose Landmarker (se ejecuta en el navegador).
// El modelo se descarga una vez (≈9 MB) y queda en caché; las fotos no se envían a ningún sitio.
const VER = '1.3.0';
const BUNDLE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/vision_bundle.mjs`;
const WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VER}/wasm`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

let landmarkerPromise = null;

export function loadPoseLandmarker() {
  if (landmarkerPromise) return landmarkerPromise;
  landmarkerPromise = (async () => {
    const { FilesetResolver, PoseLandmarker } = await import(/* @vite-ignore */ BUNDLE);
    const fileset = await FilesetResolver.forVisionTasks(WASM);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'IMAGE', numPoses: 1, outputSegmentationMasks: true,
      minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4,
    });
    try { return await PoseLandmarker.createFromOptions(fileset, opts('GPU')); }
    catch (_) { return await PoseLandmarker.createFromOptions(fileset, opts('CPU')); }
  })();
  landmarkerPromise.catch(() => { landmarkerPromise = null; });
  return landmarkerPromise;
}

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<{landmarks:Array, mask:Uint8Array|null}|null>}
 */
export async function detectPose(canvas) {
  const lm = await loadPoseLandmarker();
  const res = lm.detect(canvas);
  if (!res || !res.landmarks || !res.landmarks.length) return null;
  let mask = null;
  const sm = res.segmentationMasks && res.segmentationMasks[0];
  if (sm) {
    try {
      const f = sm.getAsFloat32Array();
      if (sm.width === canvas.width && sm.height === canvas.height) {
        mask = new Uint8Array(f.length);
        for (let i = 0; i < f.length; i++) mask[i] = f[i] > 0.5 ? 1 : 0;
      }
    } finally { sm.close(); }
  }
  return { landmarks: res.landmarks[0], mask };
}

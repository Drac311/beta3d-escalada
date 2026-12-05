// Worker del planificador: calcula el beta sin bloquear la interfaz.
import { planBeta } from './core/planner.js';

self.onmessage = (e) => {
  const { id, input } = e.data;
  try {
    const res = planBeta(input);
    self.postMessage({ id, ok: true, res });
  } catch (err) {
    self.postMessage({ id, ok: false, message: String(err && err.message ? err.message : err) });
  }
};

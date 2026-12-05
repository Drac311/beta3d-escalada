// Generador del ejemplo: dibuja de forma procedural un muro de rocódromo con varios bloques
// y lo "fotografía" desde dos encuadres distintos (frontal y detalle superior en ángulo).
import { fitHomography, applyH } from './core/fusion.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const COLORS = {
  naranja: '#f47a0f', azul: '#1f5fd1', verde: '#1e9a52', amarillo: '#f2cf0c',
  rosa: '#e8489a', negro: '#232326', morado: '#7740b8', blanco: '#ededea',
};

// Bloque protagonista (naranja) en metros: u horizontal, v altura
const ROUTE = [
  { u: -0.42, v: 0.32, s: 0.075, crimp: true },
  { u: 0.18, v: 0.42, s: 0.07, crimp: true },
  { u: -0.12, v: 0.78, s: 0.065, crimp: true },
  { u: 0.44, v: 0.92, s: 0.075, crimp: true },
  { u: -0.34, v: 1.36, s: 0.15, tape: true },
  { u: 0.06, v: 1.3, s: 0.14, tape: true },
  { u: 0.42, v: 1.74, s: 0.13 },
  { u: -0.26, v: 2.06, s: 0.16 },
  { u: 0.26, v: 2.42, s: 0.12 },
  { u: -0.18, v: 2.8, s: 0.15 },
  { u: 0.34, v: 3.14, s: 0.13 },
  { u: -0.06, v: 3.52, s: 0.16 },
  { u: 0.18, v: 3.98, s: 0.21, top: true },
];

function buildScene() {
  const rand = rng(20261205);
  const holds = ROUTE.map((h, i) => ({ ...h, color: COLORS.naranja, seed: 100 + i }));
  const others = ['azul', 'verde', 'amarillo', 'rosa', 'negro', 'morado', 'blanco'];
  const tooClose = (u, v, s) => holds.some((h) => Math.hypot(h.u - u, h.v - v) < (h.s + s) * 0.75 + 0.07);
  for (const c of others) {
    const n = 9 + Math.floor(rand() * 5);
    for (let k = 0, tries = 0; k < n && tries < 400; tries++) {
      const u = -1.9 + rand() * 3.8;
      const v = 0.2 + rand() * 4.0;
      const s = 0.06 + rand() * 0.13;
      if (tooClose(u, v, s)) continue;
      holds.push({ u, v, s, color: COLORS[c], seed: Math.floor(rand() * 1e6), crimp: s < 0.09 && rand() < 0.5 });
      k++;
    }
  }
  return { holds };
}

function holdShape(h) {
  const r = rng(h.seed);
  const n = 16;
  const a1 = r() * 6.28, a2 = r() * 6.28, a3 = r() * 6.28;
  const elong = h.crimp ? 0.45 + r() * 0.2 : 0.75 + r() * 0.3;
  const rot = (r() - 0.5) * 1.2;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const rad = (h.s / 2) * (1 + 0.16 * Math.sin(2 * t + a1) + 0.1 * Math.sin(3 * t + a2) + 0.06 * Math.sin(5 * t + a3));
    let x = Math.cos(t) * rad, y = Math.sin(t) * rad * elong;
    const xr = x * Math.cos(rot) - y * Math.sin(rot), yr = x * Math.sin(rot) + y * Math.cos(rot);
    pts.push([h.u + xr, h.v + yr]);
  }
  return pts;
}

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (f >= 0) { r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
  else { r *= 1 + f; g *= 1 + f; b *= 1 + f; }
  return `rgb(${r | 0},${g | 0},${b | 0})`;
}

/**
 * Renderiza una vista. quad: esquinas del encuadre en coordenadas de muro (u,v)
 * [arriba-izq, arriba-der, abajo-der, abajo-izq].
 */
function renderView(scene, quad, W, Hpx, seed) {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = Hpx;
  const ctx = canvas.getContext('2d');
  const img = [[0, 0], [W, 0], [W, Hpx], [0, Hpx]];
  const H = fitHomography(quad, img);
  const P = (u, v) => applyH(H, u, v);
  const scaleAt = (u, v) => {
    const a = P(u, v), b = P(u + 0.1, v);
    return Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1;
  };
  const poly = (pts) => {
    ctx.beginPath();
    pts.forEach(([u, v], i) => { const [x, y] = P(u, v); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.closePath();
  };

  // suelo/colchoneta bajo el muro (por si el encuadre lo incluye)
  ctx.fillStyle = '#2a2f3a';
  ctx.fillRect(0, 0, W, Hpx);
  // paneles de madera pintada
  const r = rng(seed);
  const pw = 1.22, ph = 1.22;
  for (let u = -3.66; u < 3.66; u += pw) {
    for (let v = 0; v < 4.88; v += ph) {
      const tone = 196 + Math.floor(r() * 14);
      ctx.fillStyle = `rgb(${tone},${tone - 4},${tone - 12})`;
      poly([[u, v + ph], [u + pw, v + ph], [u + pw, v], [u, v]]);
      ctx.fill();
      ctx.strokeStyle = 'rgba(70,64,56,0.55)';
      ctx.lineWidth = Math.max(1, scaleAt(u, v) * 0.006);
      ctx.stroke();
    }
  }
  // agujeros de tuerca (rejilla 20 cm)
  for (let u = -3.6; u < 3.6; u += 0.2) {
    for (let v = 0.1; v < 4.85; v += 0.2) {
      const [x, y] = P(u, v);
      if (x < -5 || y < -5 || x > W + 5 || y > Hpx + 5) continue;
      const rr = Math.max(0.8, scaleAt(u, v) * 0.008);
      ctx.fillStyle = 'rgba(40,36,32,0.7)';
      ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.fill();
    }
  }
  // volumen gris (no debe detectarse como presa)
  const vol = [[0.9, 2.9], [1.65, 2.55], [1.45, 1.75], [0.85, 2.0]];
  ctx.fillStyle = '#7d828a'; poly(vol); ctx.fill();
  ctx.fillStyle = '#9399a1'; poly([vol[0], vol[1], [1.25, 2.3]]); ctx.fill();
  ctx.fillStyle = '#676c74'; poly([vol[2], vol[3], [1.25, 2.3]]); ctx.fill();
  // magnesio en la pared
  for (const h of scene.holds) {
    if (h.color !== COLORS.naranja || h.crimp) continue;
    const [x, y] = P(h.u, h.v + h.s * 0.25);
    const s = scaleAt(h.u, h.v) * h.s * 1.1;
    const g = ctx.createRadialGradient(x, y, 0, x, y, s);
    g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, s, 0, Math.PI * 2); ctx.fill();
  }
  // presas
  for (const h of scene.holds) {
    const pts = holdShape(h);
    const sc = scaleAt(h.u, h.v);
    // sombra
    ctx.save();
    ctx.translate(sc * h.s * 0.07, sc * h.s * 0.12);
    ctx.fillStyle = 'rgba(30,25,20,0.35)';
    poly(pts); ctx.fill();
    ctx.restore();
    const [cx, cy] = P(h.u, h.v);
    const g = ctx.createRadialGradient(cx - sc * h.s * 0.18, cy - sc * h.s * 0.2, sc * h.s * 0.05, cx, cy, sc * h.s * 0.62);
    g.addColorStop(0, shade(h.color, 0.25));
    g.addColorStop(0.55, h.color);
    g.addColorStop(1, shade(h.color, -0.35));
    ctx.fillStyle = g; poly(pts); ctx.fill();
    // tornillo
    if (!h.crimp) {
      ctx.fillStyle = 'rgba(25,25,25,0.75)';
      ctx.beginPath(); ctx.arc(cx, cy, Math.max(1, sc * 0.011), 0, Math.PI * 2); ctx.fill();
    }
    // cinta de salida / top
    if (h.tape || h.top) {
      const [tx, ty] = P(h.u - h.s * 0.1, h.v - h.s * 0.75);
      ctx.save();
      ctx.translate(tx, ty); ctx.rotate(-0.25);
      ctx.fillStyle = 'rgba(240,240,236,0.92)';
      const tw = sc * 0.07, th = sc * 0.03;
      ctx.fillRect(-tw / 2, -th / 2, tw, th);
      ctx.fillStyle = '#222';
      ctx.font = `bold ${Math.max(7, th * 0.75)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(h.top ? 'TOP' : 'S', 0, 0);
      ctx.restore();
    }
  }
  // iluminación, viñeteado y grano de cámara
  const lg = ctx.createLinearGradient(0, 0, W, Hpx);
  lg.addColorStop(0, 'rgba(255,248,235,0.10)');
  lg.addColorStop(1, 'rgba(0,0,10,0.16)');
  ctx.fillStyle = lg; ctx.fillRect(0, 0, W, Hpx);
  const vg = ctx.createRadialGradient(W / 2, Hpx / 2, Math.min(W, Hpx) * 0.35, W / 2, Hpx / 2, Math.max(W, Hpx) * 0.75);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, Hpx);
  const id = ctx.getImageData(0, 0, W, Hpx);
  const d = id.data, rn = rng(seed + 1);
  for (let i = 0; i < d.length; i += 4) {
    const n = (rn() - 0.5) * 10;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  ctx.putImageData(id, 0, 0);
  return canvas;
}

function canvasToFile(canvas, name) {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(new File([b], name, { type: 'image/jpeg' })), 'image/jpeg', 0.9));
}

/** Devuelve dos fotos (File) del ejemplo y los ajustes recomendados. */
export async function makeDemoPhotos() {
  const scene = buildScene();
  // Vista 1: frontal, sin el top (queda justo por encima del encuadre)
  const a = renderView(scene, [[-1.48, 3.8], [1.48, 3.8], [1.48, -0.15], [-1.48, -0.15]], 900, 1200, 11);
  // Vista 2: parte superior, girada y con perspectiva (desde abajo a la derecha)
  const b = renderView(scene, [[-1.05, 4.42], [1.62, 4.3], [1.42, 1.45], [-1.2, 1.55]], 960, 1040, 23);
  const files = await Promise.all([canvasToFile(a, 'ejemplo-frontal.jpg'), canvasToFile(b, 'ejemplo-parte-alta.jpg')]);
  return {
    files,
    settings: { color: 'naranja', visibleHeight: 3.95, angle: 15, climberHeight: 1.75, ape: 2 },
  };
}

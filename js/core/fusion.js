// Fusión de varias fotos del mismo bloque.
// Alinea las presas detectadas en cada foto con las de la foto principal (RANSAC afín
// + refinado por homografía) y combina la información en un único conjunto de presas.

// ---------- álgebra lineal mínima ----------
function solve(A, b) {
  // Eliminación gaussiana con pivoteo parcial. A: n×n (array de arrays), b: n
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

export function invertH(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-14) return null;
  const inv = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d];
  return inv.map((v) => v / det);
}

/** Escala local (raíz del jacobiano) de H en (x,y). */
export function localScale(H, x, y) {
  const e = 1;
  const p = applyH(H, x, y), px = applyH(H, x + e, y), py = applyH(H, x, y + e);
  const j = (px[0] - p[0]) * (py[1] - p[1]) - (px[1] - p[1]) * (py[0] - p[0]);
  return Math.sqrt(Math.abs(j));
}

export function fitAffine(src, dst) {
  // mínimos cuadrados: [x' y'] = [x y 1]·M
  const n = src.length;
  if (n < 3) return null;
  const AtA = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const v = [src[i][0], src[i][1], 1];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) AtA[r][c] += v[r] * v[c];
      bx[r] += v[r] * dst[i][0];
      by[r] += v[r] * dst[i][1];
    }
  }
  const px = solve(AtA, bx), py = solve(AtA, by);
  if (!px || !py) return null;
  return [px[0], px[1], px[2], py[0], py[1], py[2], 0, 0, 1];
}

function normalizer(pts) {
  let mx = 0, my = 0;
  for (const p of pts) { mx += p[0]; my += p[1]; }
  mx /= pts.length; my /= pts.length;
  let d = 0;
  for (const p of pts) d += Math.hypot(p[0] - mx, p[1] - my);
  d = d / pts.length || 1;
  const s = Math.SQRT2 / d;
  return { T: [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1], apply: (p) => [(p[0] - mx) * s, (p[1] - my) * s] };
}

function mul3(A, B) {
  const C = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) C[r * 3 + c] += A[r * 3 + k] * B[k * 3 + c];
  return C;
}

export function fitHomography(src, dst) {
  const n = src.length;
  if (n < 4) return null;
  const ns = normalizer(src), nd = normalizer(dst);
  const S = src.map(ns.apply), D = dst.map(nd.apply);
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
  const Atb = new Array(8).fill(0);
  const addRow = (row, b) => {
    for (let r = 0; r < 8; r++) {
      Atb[r] += row[r] * b;
      for (let c = 0; c < 8; c++) AtA[r][c] += row[r] * row[c];
    }
  };
  for (let i = 0; i < n; i++) {
    const [x, y] = S[i], [u, v] = D[i];
    addRow([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    addRow([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }
  const h = solve(AtA, Atb);
  if (!h) return null;
  const Hn = [...h, 1];
  const Tdi = invertH(nd.T);
  const H = mul3(mul3(Tdi, Hn), ns.T);
  const s = H[8];
  return H.map((v) => v / s);
}

function median(arr) {
  if (!arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

/** Emparejamiento voraz 1-a-1 por proximidad dado un transform. */
function matchUnder(H, A, B, tau) {
  const cand = [];
  for (let i = 0; i < A.length; i++) {
    const [x, y] = applyH(H, A[i].x, A[i].y);
    const la = A[i].label;
    for (let j = 0; j < B.length; j++) {
      if (la && B[j].label && la !== B[j].label) continue;
      const d = Math.hypot(x - B[j].x, y - B[j].y);
      if (d < tau) cand.push([d, i, j]);
    }
  }
  cand.sort((a, b) => a[0] - b[0]);
  const ua = new Set(), ub = new Set(), pairs = [];
  let err = 0;
  for (const [d, i, j] of cand) {
    if (ua.has(i) || ub.has(j)) continue;
    ua.add(i); ub.add(j); pairs.push([i, j]); err += d * d;
  }
  return { pairs, rms: pairs.length ? Math.sqrt(err / pairs.length) : Infinity };
}

function affineOK(H) {
  // sin reflexión y anisotropía razonable
  const a = H[0], b = H[1], d = H[3], e = H[4];
  const det = a * e - b * d;
  if (det <= 0) return false;
  const s1 = Math.hypot(a, d), s2 = Math.hypot(b, e);
  const ratio = Math.max(s1, s2) / Math.max(1e-9, Math.min(s1, s2));
  return ratio < 2.6;
}

function convexQuad(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-9) return false;
    const s = Math.sign(cr);
    if (sign === 0) sign = s; else if (s !== sign) return false;
  }
  return true;
}

/** RNG determinista (para que la alineación sea reproducible). */
function rng(seed = 12345) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/**
 * Alinea las presas A (foto secundaria) sobre B (foto principal).
 * @returns {{H:number[], pairs:number[][], rms:number, model:string}|null}
 */
export function alignHolds(A, B, opts = {}) {
  if (A.length < 3 || B.length < 3) return null;
  const medA = median(A.map((h) => h.r)) || 1;
  const medB = median(B.map((h) => h.r)) || 1;
  const tau = opts.tau ?? Math.max(4, medB * 1.1);
  const cand = [];
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < B.length; j++) {
      if (A[i].label && B[j].label && A[i].label !== B[j].label) continue;
      const ratio = A[i].r / medA / (B[j].r / medB);
      if (ratio > 0.45 && ratio < 2.2) cand.push([i, j]);
    }
  }
  if (cand.length < 3) return null;
  const rand = rng(opts.seed ?? 7);
  let best = null;
  const iters = opts.iters ?? Math.min(9000, 600 + cand.length * 8);
  const target = Math.min(A.length, B.length);
  for (let it = 0; it < iters; it++) {
    const p = [cand[(rand() * cand.length) | 0], cand[(rand() * cand.length) | 0], cand[(rand() * cand.length) | 0]];
    if (p[0][0] === p[1][0] || p[0][0] === p[2][0] || p[1][0] === p[2][0]) continue;
    if (p[0][1] === p[1][1] || p[0][1] === p[2][1] || p[1][1] === p[2][1]) continue;
    const s = p.map(([i]) => [A[i].x, A[i].y]);
    const d = p.map(([, j]) => [B[j].x, B[j].y]);
    const area = Math.abs((s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]));
    if (area < medA * medA * 4) continue; // triángulo degenerado
    const H = fitAffine(s, d);
    if (!H || !affineOK(H)) continue;
    const m = matchUnder(H, A, B, tau);
    if (!best || m.pairs.length > best.pairs.length || (m.pairs.length === best.pairs.length && m.rms < best.rms)) {
      best = { H, ...m };
      if (best.pairs.length >= target * 0.7 && it > 300) break;
    }
  }
  if (!best || best.pairs.length < Math.min(4, target)) return null;

  // Refinado iterativo: afín → homografía (con emparejamiento guiado más permisivo)
  let H = best.H, pairs = best.pairs, rms = best.rms, model = 'afín';
  for (let k = 0; k < 3; k++) {
    if (pairs.length >= 5) {
      const wide = matchUnder(H, A, B, tau * 2.2);
      if (wide.pairs.length >= 5) {
        const Hw = fitHomography(wide.pairs.map(([i]) => [A[i].x, A[i].y]), wide.pairs.map(([, j]) => [B[j].x, B[j].y]));
        if (Hw && opts.width && opts.height) {
          const q = [[0, 0], [opts.width, 0], [opts.width, opts.height], [0, opts.height]].map(([x, y]) => applyH(Hw, x, y));
          if (convexQuad(q)) {
            const m = matchUnder(Hw, A, B, tau);
            if (m.pairs.length > pairs.length || (m.pairs.length === pairs.length && m.rms < rms)) { H = Hw; pairs = m.pairs; rms = m.rms; model = 'homografía'; }
          }
        }
      }
    }
    const s = pairs.map(([i]) => [A[i].x, A[i].y]);
    const d = pairs.map(([, j]) => [B[j].x, B[j].y]);
    const Ha = fitAffine(s, d);
    if (Ha && affineOK(Ha)) {
      const m = matchUnder(Ha, A, B, tau);
      if (m.pairs.length >= pairs.length) { H = Ha; pairs = m.pairs; rms = m.rms; model = 'afín'; }
    }
    if (pairs.length >= 6) {
      const s2 = pairs.map(([i]) => [A[i].x, A[i].y]);
      const d2 = pairs.map(([, j]) => [B[j].x, B[j].y]);
      const Hh = fitHomography(s2, d2);
      if (Hh && opts.width && opts.height) {
        const q = [[0, 0], [opts.width, 0], [opts.width, opts.height], [0, opts.height]].map(([x, y]) => applyH(Hh, x, y));
        if (convexQuad(q)) {
          const m = matchUnder(Hh, A, B, tau);
          if (m.pairs.length >= pairs.length && m.rms <= rms * 1.05) { H = Hh; pairs = m.pairs; rms = m.rms; model = 'homografía'; }
        }
      }
    }
  }
  const minInliers = Math.max(4, Math.min(6, Math.round(target * 0.3)));
  if (pairs.length < minInliers) return null;
  return { H, pairs, rms, model, inlierRatio: pairs.length / target };
}

/**
 * Combina presas de varias fotos en el sistema de coordenadas de la foto principal.
 * @param {Array} mainHolds presas de la principal
 * @param {Array<{photoIndex:number, holds:Array, align:{H,pairs}}>} others
 * @param {{w:number,h:number}} mainSize
 */
export function fuseHolds(mainHolds, others, mainSize) {
  const medB = median(mainHolds.map((h) => h.r)) || 10;
  const tau = medB * 1.2;
  const result = mainHolds.map((h, i) => ({ ...h, views: 1, origin: { photo: 0, index: i }, fused: false }));
  let added = 0, confirmed = 0;
  for (const o of others) {
    if (!o.align) continue;
    const { H } = o.align;
    o.holds.forEach((h, i) => {
      const [x, y] = applyH(H, h.x, h.y);
      const s = localScale(H, h.x, h.y);
      const inside = x >= 0 && y >= 0 && x <= mainSize.w && y <= mainSize.h;
      // ¿ya existe una presa cercana (de la principal o añadida desde otra foto)?
      let near = null, nd = Infinity;
      for (const r of result) {
        const d = Math.hypot(r.x - x, r.y - y);
        if (d < nd) { nd = d; near = r; }
      }
      // dentro de la principal somos conservadores: sólo añadimos si no hay ninguna presa cerca
      const radius = inside ? Math.max(tau * 2.5, (h.r * s) * 2) : tau;
      if (near && nd < radius) { near.views++; confirmed++; return; }
      const margin = medB * 1.5;
      const nearBorder = inside && (x < margin || y < margin || x > mainSize.w - margin || y > mainSize.h - margin);
      if (inside && !nearBorder && o.align.inlierRatio < 0.35) return;
      result.push({
        ...h,
        x, y,
        r: h.r * s,
        area: h.area * s * s,
        bbox: null,
        contour: h.contour.map(([cx, cy]) => applyH(H, cx, cy)),
        views: 1,
        origin: { photo: o.photoIndex, index: i },
        fused: true,
        outside: !inside,
      });
      added++;
    });
  }
  // bbox de las añadidas
  for (const h of result) {
    if (!h.bbox) {
      const xs = h.contour.map((p) => p[0]), ys = h.contour.map((p) => p[1]);
      h.bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    }
  }
  return { holds: result, added, confirmed };
}

/** Límites (en coords de la principal) que cubren todas las fotos alineadas. */
export function unionBounds(mainSize, aligned) {
  let x0 = 0, y0 = 0, x1 = mainSize.w, y1 = mainSize.h;
  for (const a of aligned) {
    const q = [[0, 0], [a.w, 0], [a.w, a.h], [0, a.h]].map(([x, y]) => applyH(a.H, x, y));
    for (const [x, y] of q) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
  }
  // limitar a un margen razonable para evitar homografías extremas
  const mw = mainSize.w, mh = mainSize.h;
  x0 = Math.max(x0, -mw * 0.8); y0 = Math.max(y0, -mh * 0.8);
  x1 = Math.min(x1, mw * 1.8); y1 = Math.min(y1, mh * 1.8);
  return { x0, y0, x1, y1 };
}

/**
 * Compone una textura panorámica en coordenadas de la principal.
 * images: [{data,w,h, Hinv (main→foto) | null para la principal}] — la principal primero.
 */
export function compositeImage(images, bounds, outW, outH, fill = [128, 128, 128]) {
  const out = new Uint8ClampedArray(outW * outH * 4);
  const sx = (bounds.x1 - bounds.x0) / outW, sy = (bounds.y1 - bounds.y0) / outH;
  for (let oy = 0; oy < outH; oy++) {
    const my = bounds.y0 + (oy + 0.5) * sy;
    for (let ox = 0; ox < outW; ox++) {
      const mx = bounds.x0 + (ox + 0.5) * sx;
      const o = (oy * outW + ox) * 4;
      let done = false;
      for (const im of images) {
        let px = mx, py = my;
        if (im.Hinv) [px, py] = applyH(im.Hinv, mx, my);
        // coordenadas en la copia reducida
        px *= im.k; py *= im.k;
        if (px < 0 || py < 0 || px > im.w - 1 || py > im.h - 1) continue;
        const x0 = px | 0, y0 = py | 0, x1 = Math.min(im.w - 1, x0 + 1), y1 = Math.min(im.h - 1, y0 + 1);
        const fx = px - x0, fy = py - y0;
        const d = im.data, w = im.w;
        for (let c = 0; c < 3; c++) {
          const v00 = d[(y0 * w + x0) * 4 + c], v10 = d[(y0 * w + x1) * 4 + c];
          const v01 = d[(y1 * w + x0) * 4 + c], v11 = d[(y1 * w + x1) * 4 + c];
          out[o + c] = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
        }
        out[o + 3] = 255;
        done = true;
        break;
      }
      if (!done) {
        const n = ((ox * 73856093) ^ (oy * 19349663)) & 15;
        out[o] = fill[0] + n - 8; out[o + 1] = fill[1] + n - 8; out[o + 2] = fill[2] + n - 8; out[o + 3] = 255;
      }
    }
  }
  return out;
}

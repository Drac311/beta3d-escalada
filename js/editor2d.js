// Editor 2D: muestra la foto (o la vista combinada), la máscara de color, las presas con su función,
// la regla de escala y la herramienta de medición. Zoom con rueda/pellizco y desplazamiento arrastrando.
import { pointInPolygon } from './core/detect.js';

const ROLE_STYLE = {
  start: { stroke: '#34d399', fill: 'rgba(52,211,153,0.16)', width: 3 },
  top: { stroke: '#facc15', fill: 'rgba(250,204,21,0.16)', width: 3 },
  hand: { stroke: '#f8fafc', fill: 'rgba(255,255,255,0.06)', width: 2.2 },
  foot: { stroke: '#38bdf8', fill: 'rgba(56,189,248,0.08)', width: 2, dash: [5, 4] },
  off: { stroke: 'rgba(248,113,113,0.75)', fill: 'rgba(0,0,0,0)', width: 1.4, dash: [3, 4] },
};

export class Editor2D {
  constructor(canvas, handlers = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.h = handlers;
    this.view = { s: 1, x: 0, y: 0 };
    this.source = null;
    this.overlay = { holds: [], showMask: false, showNumbers: true };
    this.tool = 'select';
    this.pointers = new Map();
    this.hover = -1;
    this.needs = false;
    this.bind();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement);
    this.resize();
  }

  resize() {
    const el = this.canvas.parentElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    const first = !this.cw;
    this.cw = w; this.ch = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    if (first || this.autoFit) this.fit();
    this.draw();
  }

  /** source: {image, width, height, originX, originY, kind, key} */
  setSource(src, keepView = false) {
    const changed = !this.source || !src || this.source.key !== src.key;
    this.source = src;
    if (changed && !keepView) this.fit();
    this.requestDraw();
  }

  setOverlay(o) { Object.assign(this.overlay, o); this.requestDraw(); }
  setTool(t) {
    this.tool = t;
    this.canvas.className = `tool-${t}`;
    this.requestDraw();
  }

  fit() {
    if (!this.source || !this.cw) return;
    const pad = 28;
    const extraBottom = 76; // tira de fotos
    const s = Math.min((this.cw - pad * 2) / this.source.width, (this.ch - pad * 2 - extraBottom) / this.source.height);
    this.view.s = Math.max(0.02, s);
    this.view.x = (this.cw - this.source.width * this.view.s) / 2;
    this.view.y = (this.ch - extraBottom - this.source.height * this.view.s) / 2 + 6;
    this.autoFit = true;
    this.requestDraw();
  }

  zoomBy(f, cx = this.cw / 2, cy = this.ch / 2) {
    const s0 = this.view.s;
    const s1 = Math.min(40, Math.max(0.02, s0 * f));
    this.view.x = cx - ((cx - this.view.x) * s1) / s0;
    this.view.y = cy - ((cy - this.view.y) * s1) / s0;
    this.view.s = s1;
    this.autoFit = false;
    this.requestDraw();
  }

  toImage(sx, sy) {
    return [(sx - this.view.x) / this.view.s, (sy - this.view.y) / this.view.s];
  }
  toScreen(ix, iy) {
    return [ix * this.view.s + this.view.x, iy * this.view.s + this.view.y];
  }
  /** coordenadas de imagen → coordenadas del marco principal */
  toMain(ix, iy) {
    return [ix + (this.source?.originX || 0), iy + (this.source?.originY || 0)];
  }

  hitHold(ix, iy) {
    const [mx, my] = this.toMain(ix, iy);
    const holds = this.overlay.holds || [];
    let best = -1, bestA = Infinity;
    const tol = 6 / this.view.s;
    holds.forEach((h, i) => {
      const inPoly = h.contour && h.contour.length > 2 && pointInPolygon(mx, my, h.contour);
      const near = Math.hypot(mx - h.x, my - h.y) < Math.max(h.r * 1.15, tol * 1.6);
      if ((inPoly || near) && h.area < bestA) { best = i; bestA = h.area; }
    });
    return best;
  }

  bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY, x0: e.offsetX, y0: e.offsetY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      }
      this.moved = false;
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) {
        // hover
        if (!this.source) return;
        const [ix, iy] = this.toImage(e.offsetX, e.offsetY);
        const hv = this.source.kind !== 'photo' ? this.hitHold(ix, iy) : -1;
        if (hv !== this.hover) { this.hover = hv; this.requestDraw(); }
        if (this.tool === 'measure') { this.measureCursor = [ix, iy]; this.requestDraw(); }
        return;
      }
      const dx = e.offsetX - p.x, dy = e.offsetY - p.y;
      p.x = e.offsetX; p.y = e.offsetY;
      if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        this.zoomBy(d / (this.pinch.d || d), cx, cy);
        this.view.x += cx - this.pinch.cx; this.view.y += cy - this.pinch.cy;
        this.pinch = { d, cx, cy };
        this.moved = true;
        return;
      }
      if (Math.hypot(p.x - p.x0, p.y - p.y0) > 5) this.moved = true;
      if (this.moved) {
        this.view.x += dx; this.view.y += dy;
        this.autoFit = false;
        c.classList.add('panning');
        this.requestDraw();
      }
    });
    const up = (e) => {
      const p = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      c.classList.remove('panning');
      if (this.pointers.size < 2) this.pinch = null;
      if (!p || this.moved || !this.source) return;
      const [ix, iy] = this.toImage(e.offsetX, e.offsetY);
      const rect = c.getBoundingClientRect();
      const screen = [rect.left + e.offsetX, rect.top + e.offsetY];
      const hold = this.source.kind !== 'photo' ? this.hitHold(ix, iy) : -1;
      this.h.onClick && this.h.onClick({ ix, iy, main: this.toMain(ix, iy), hold, screen, tool: this.tool, source: this.source });
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', (e) => { this.pointers.delete(e.pointerId); this.pinch = null; c.classList.remove('panning'); });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
      this.zoomBy(f, e.offsetX, e.offsetY);
    }, { passive: false });
    c.addEventListener('pointerleave', () => { if (this.hover !== -1) { this.hover = -1; this.requestDraw(); } });
  }

  requestDraw() {
    if (this.needs) return;
    this.needs = true;
    requestAnimationFrame(() => { this.needs = false; this.draw(); });
  }

  draw() {
    const { ctx, dpr } = this;
    if (!ctx || !this.cw) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const src = this.source;
    if (!src) return;
    const s = this.view.s;
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * this.view.x, dpr * this.view.y);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // sombra del lienzo
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 24 / s;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, src.width, src.height);
    ctx.restore();
    ctx.drawImage(src.image, 0, 0, src.width, src.height);
    const ov = this.overlay;
    const ox = src.originX || 0, oy = src.originY || 0;

    // máscara
    if (ov.showMask && ov.masks) {
      ctx.save();
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = 'rgba(8,10,14,0.55)';
      ctx.fillRect(0, 0, src.width, src.height);
      for (const m of ov.masks) ctx.drawImage(m.canvas, m.x - ox, m.y - oy, m.w, m.h);
      ctx.restore();
    }

    // contorno de las fotos alineadas en la vista combinada
    if (ov.photoQuads && src.kind === 'combined') {
      ctx.save();
      ctx.setLineDash([8 / s, 6 / s]);
      ctx.lineWidth = 1.4 / s;
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      for (const q of ov.photoQuads) {
        ctx.beginPath();
        q.forEach(([x, y], i) => (i ? ctx.lineTo(x - ox, y - oy) : ctx.moveTo(x - ox, y - oy)));
        ctx.closePath(); ctx.stroke();
      }
      ctx.restore();
    }

    // presas
    const holds = ov.holds || [];
    const lw = 1 / s;
    holds.forEach((h, i) => {
      const st = ROLE_STYLE[h.role] || ROLE_STYLE.hand;
      const hover = i === this.hover || i === ov.selected;
      ctx.save();
      ctx.beginPath();
      const pts = h.contour && h.contour.length > 2 ? h.contour : null;
      if (pts) pts.forEach(([x, y], k) => (k ? ctx.lineTo(x - ox, y - oy) : ctx.moveTo(x - ox, y - oy)));
      else ctx.arc(h.x - ox, h.y - oy, h.r, 0, Math.PI * 2);
      ctx.closePath();
      ctx.fillStyle = st.fill; ctx.fill();
      if (h.fused) ctx.setLineDash([6 * lw, 4 * lw]);
      else if (st.dash) ctx.setLineDash(st.dash.map((d) => d * lw));
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.lineWidth = (st.width + 2.2 + (hover ? 1.5 : 0)) * lw;
      ctx.stroke();
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = (st.width + (hover ? 1.5 : 0)) * lw;
      ctx.stroke();
      if (h.role === 'off') {
        const r = Math.max(h.r * 0.45, 5 * lw);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(h.x - ox - r, h.y - oy - r); ctx.lineTo(h.x - ox + r, h.y - oy + r);
        ctx.moveTo(h.x - ox + r, h.y - oy - r); ctx.lineTo(h.x - ox - r, h.y - oy + r);
        ctx.stroke();
      }
      ctx.restore();
    });
    // etiquetas (encima de todo)
    holds.forEach((h) => {
      const tag = h.role === 'start' ? 'S' : h.role === 'top' ? 'TOP' : ov.showNumbers && h.num != null ? String(h.num) : null;
      if (!tag) return;
      const fs = 12 * lw;
      ctx.font = `700 ${fs}px Inter, system-ui, sans-serif`;
      const tw = ctx.measureText(tag).width;
      const bw = Math.max(tw + 9 * lw, 18 * lw), bh = 18 * lw;
      const bx = h.bbox ? h.bbox[2] - ox - bw * 0.25 : h.x - ox + h.r;
      const by = h.bbox ? h.bbox[1] - oy - bh * 0.75 : h.y - oy - h.r;
      ctx.fillStyle = h.role === 'start' ? '#34d399' : h.role === 'top' ? '#facc15' : 'rgba(14,16,19,0.88)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 5 * lw); else ctx.rect(bx, by, bw, bh);
      ctx.fill();
      ctx.lineWidth = lw; ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.stroke();
      ctx.fillStyle = h.role === 'start' || h.role === 'top' ? '#0b0d10' : '#fff';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(tag, bx + bw / 2, by + bh / 2 + 0.5 * lw);
    });

    // detecciones propias de una foto secundaria
    if (src.kind === 'photo' && ov.photoHolds) {
      ctx.save();
      ov.photoHolds.forEach((h) => {
        ctx.beginPath();
        h.contour.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.strokeStyle = h.matched ? '#34d399' : 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 2 * lw;
        ctx.setLineDash(h.matched ? [] : [5 * lw, 4 * lw]);
        ctx.stroke();
      });
      ctx.restore();
    }

    // regla de escala + silueta de referencia
    if (ov.ruler && src.kind !== 'photo') this.drawRuler(ov.ruler, ox, oy, lw);

    // medición de ángulo
    if (ov.measure && ov.measure.points && ov.measure.points.length) this.drawMeasure(ov.measure, lw);
  }

  drawRuler(r, ox, oy, lw) {
    const { ctx } = this;
    const ppm = r.pxPerMeter;
    const floorY = r.floorY - oy;
    const x = r.x - ox;
    const topM = Math.ceil(r.maxMeters);
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.fillStyle = 'rgba(14,16,19,0.75)';
    ctx.fillRect(x - 6 * lw, floorY - topM * ppm, 34 * lw, topM * ppm);
    ctx.lineWidth = 2 * lw;
    ctx.beginPath(); ctx.moveTo(x, floorY); ctx.lineTo(x, floorY - topM * ppm); ctx.stroke();
    ctx.font = `600 ${11 * lw}px Inter, sans-serif`;
    ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
    for (let m = 0; m <= topM * 2; m++) {
      const y = floorY - (m / 2) * ppm;
      const major = m % 2 === 0;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (major ? 12 : 7) * lw, y); ctx.stroke();
      if (major) ctx.fillText(`${m / 2} m`, x + 14 * lw, y);
    }
    // silueta del escalador a escala
    const hpx = r.climberHeight * ppm;
    const cx = x + 62 * lw + hpx * 0.12;
    ctx.translate(cx, floorY);
    ctx.scale(hpx / 100, hpx / 100);
    ctx.fillStyle = 'rgba(255,122,26,0.5)';
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.2 * lw * (100 / hpx);
    ctx.beginPath();
    ctx.arc(0, -93, 6.5, 0, Math.PI * 2); // cabeza
    ctx.moveTo(-9, -84); ctx.lineTo(9, -84); ctx.lineTo(11, -52); ctx.lineTo(7, -50); ctx.lineTo(6, -2);
    ctx.lineTo(1, -2); ctx.lineTo(0, -46); ctx.lineTo(-1, -2); ctx.lineTo(-6, -2); ctx.lineTo(-7, -50); ctx.lineTo(-11, -52); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  drawMeasure(m, lw) {
    const { ctx } = this;
    const pts = m.points.slice();
    if (pts.length === 1 && this.measureCursor) pts.push(this.measureCursor);
    ctx.save();
    ctx.lineWidth = 3 * lw;
    ctx.strokeStyle = '#ff7a1a';
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    // vertical de referencia
    ctx.setLineDash([6 * lw, 5 * lw]);
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1.5 * lw;
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[0][0], pts[0][1] - 4000); ctx.stroke();
    ctx.setLineDash([]);
    for (const [x, y] of pts) {
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(x, y, 5 * lw, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ff7a1a'; ctx.lineWidth = 2 * lw; ctx.stroke();
    }
    if (pts.length === 2) {
      const ang = Math.round((Math.atan2(Math.abs(pts[1][0] - pts[0][0]), Math.abs(pts[0][1] - pts[1][1])) * 180) / Math.PI);
      ctx.font = `700 ${14 * lw}px Inter, sans-serif`;
      ctx.fillStyle = 'rgba(14,16,19,0.9)';
      const tx = (pts[0][0] + pts[1][0]) / 2 + 12 * lw, ty = (pts[0][1] + pts[1][1]) / 2;
      ctx.fillRect(tx - 4 * lw, ty - 12 * lw, 50 * lw, 24 * lw);
      ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
      ctx.fillText(`${ang}°`, tx + 4 * lw, ty);
    }
    ctx.restore();
  }
}

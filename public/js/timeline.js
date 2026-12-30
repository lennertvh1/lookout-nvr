import { api } from './api.js';
import { fmt, h, pic, typeTag } from './ui.js';

const STEPS = [5e3, 10e3, 30e3, 6e4, 3e5, 6e5, 18e5, 36e5, 108e5, 216e5, 864e5];
const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);

// A ribbon of time under a fixed playhead: drag to scrub, scroll to zoom, click to jump.
export class Timeline {
  constructor(cameras, { onSeek, onData = () => {} }) {
    Object.assign(this, { cameras: [].concat(cameras), onSeek, onData, time: Date.now(), span: 2 * 36e5, days: new Map(), dragging: false });
    this.canvas = h('canvas', { tabIndex: 0, role: 'slider', 'aria-label': 'Recording timeline. Use the left and right arrow keys to move.' });
    this.peek = h('div.peek', { hidden: true });
    this.el = h('div.tl', this.canvas, this.peek);
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.el);
    const c = this.canvas; let sx, st, moved, pts = new Map(), pinch;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); pts.set(e.pointerId, e.clientX); if (pts.size === 2) pinch = { d: this.#dist(pts), s: this.span }; sx = e.clientX; st = this.time; moved = false; });
    c.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return this.#hover(e);
      pts.set(e.pointerId, e.clientX);
      if (pts.size === 2 && pinch) { moved = this.dragging = true; this.zoomTo(pinch.s * pinch.d / Math.max(20, this.#dist(pts))); return; }
      if (Math.abs(e.clientX - sx) > 4) moved = this.dragging = true;
      if (moved && !pinch) { this.peek.hidden = true; this.time = Math.min(Date.now(), st - (e.clientX - sx) * this.span / c.clientWidth); this.draw(); }
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId) || pts.size) return;
      const wasPinch = pinch; pinch = null; this.dragging = false;
      if (e.type === 'pointercancel' || wasPinch) return this.draw();
      const hit = !moved && this.#eventAt(e.offsetX, e.offsetY);
      const t = moved ? this.time : hit ? hit.start - 2000 : this.#at(e.offsetX);
      this.time = Math.min(Date.now(), t); this.draw(); onSeek(this.time);
    };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => { this.peek.hidden = true; });
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomTo(this.span * 1.0018 ** e.deltaY); }, { passive: false });
    c.addEventListener('keydown', (e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); this.time = Math.min(Date.now(), this.time + d * (e.shiftKey ? 6e4 : 1e4)); this.draw(); onSeek(this.time); } if (e.key === '+' || e.key === '=') this.zoomTo(this.span / 1.5); if (e.key === '-') this.zoomTo(this.span * 1.5); });
  }
  #dist(p) { const [a, b] = [...p.values()]; return Math.abs(a - b); }
  #at(x) { return this.time + (x / this.canvas.clientWidth - 0.5) * this.span; }
  zoomTo(s) { this.span = Math.min(864e5, Math.max(6e4, s)); this.draw(); }
  setTime(t) { if (!this.dragging) { this.time = t; this.draw(); } }
  #load(d) {
    if (this.days.has(d)) return;
    const day = { ranges: [], events: [] };
    this.days.set(d, day);
    for (const id of this.cameras) api('GET', `/cameras/${id}/timeline?start=${d}&end=${dayStart(d + 30 * 36e5)}`).then((r) => { day.ranges.push(...r.ranges.map(([a, b]) => [a, b, id])); day.events.push(...r.events); day.events.sort((a, b) => a.start - b.start); this.draw(); this.onData(); }, () => setTimeout(() => this.days.delete(d), 3000));
  }
  addSegment(s, e, id) { const r = this.days.get(dayStart(s))?.ranges; if (!r) return; const l = r.findLast((x) => x[2] === id); if (l && s - l[1] < 1500) l[1] = Math.max(l[1], e); else r.push([s, e, id]); this.draw(); }
  addEvent(ev) { const l = this.days.get(dayStart(ev.start))?.events; if (!l) return; const i = l.findIndex((x) => x.id === ev.id); if (i < 0) l.push(ev); else l[i] = ev; this.draw(); this.onData(); }
  eventsOn(t) { return this.days.get(dayStart(t))?.events || []; }
  nextEvent(t, dir) { const all = [...this.days.values()].flatMap((d) => d.events).sort((a, b) => a.start - b.start); return dir > 0 ? all.find((e) => e.start - 2000 > t + 500) : all.findLast((e) => e.start - 2000 < t - 3000); }
  #eventAt(x, y) { if (y < 26 || y > 74) return null; const t = this.#at(x), pad = 5 * this.span / this.canvas.clientWidth; return [...this.days.values()].flatMap((d) => d.events).filter((e) => t > e.start - pad && t < (e.end || Date.now()) + pad).sort((a, b) => (a.type === 'motion') - (b.type === 'motion'))[0]; }
  #hover(e) {
    const ev = e.pointerType === 'mouse' && this.#eventAt(e.offsetX, e.offsetY);
    this.canvas.style.cursor = ev ? 'pointer' : '';
    if (!ev) { this.peek.hidden = true; return; }
    if (this.peekId !== `${ev.id}${ev.score}`) { this.peekId = `${ev.id}${ev.score}`; this.peek.replaceChildren(pic(ev), h('div.dh', typeTag(ev.type), h('span.num.dim', fmt.time(ev.start)))); }
    this.peek.style.left = `${Math.min(this.canvas.clientWidth - 100, Math.max(100, e.offsetX))}px`;
    this.peek.hidden = false;
  }
  draw() { this.raf ||= requestAnimationFrame(() => { this.raf = 0; this.#paint(); }); }
  #paint() {
    const c = this.canvas, w = c.clientWidth, H = c.clientHeight, dpr = devicePixelRatio || 1;
    if (!w) return;
    if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
    if (c.height !== Math.round(H * dpr)) c.height = Math.round(H * dpr);
    const g = c.getContext('2d'), css = getComputedStyle(c), v = (n) => css.getPropertyValue(n).trim();
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, H);
    const t0 = this.time - this.span / 2, t1 = this.time + this.span / 2, X = (t) => (t - t0) / this.span * w;
    for (let d = dayStart(t0); d <= Math.min(t1, Date.now()); d = dayStart(d + 30 * 36e5)) this.#load(d);
    const days = [...this.days].filter(([d]) => d < t1 && d + 90e6 > t0).map((x) => x[1]);
    g.fillStyle = v('--hover'); g.fillRect(0, 48, w, 26);
    g.fillStyle = v('--band');
    for (const d of days) for (const [a, b] of d.ranges) if (b > t0 && a < t1) g.fillRect(X(a), 48, Math.max(1, X(b) - X(a)), 26);
    const evs = days.flatMap((d) => d.events).filter((e) => (e.end || Date.now()) > t0 && e.start < t1).sort((a, b) => (b.type === 'motion') - (a.type === 'motion'));
    for (const e of evs) { const m = e.type === 'motion'; g.fillStyle = v(`--${e.type}`); g.beginPath(); g.roundRect(X(e.start), m ? 60 : 30, Math.max(3, X(e.end || Date.now()) - X(e.start)), m ? 14 : 44, 2); g.fill(); }
    const now = X(Date.now()); if (now < w) { g.fillStyle = v('--bg'); g.fillRect(now, 26, w - now, H); }
    const step = STEPS.find((s) => s / this.span * w > 74) || STEPS.at(-1), off = new Date(this.time).getTimezoneOffset() * 6e4;
    g.font = `12px ${css.fontFamily}`; g.textAlign = 'center';
    for (let t = Math.ceil((t0 - off) / step) * step + off; t < t1; t += step) {
      const x = X(t), mid = dayStart(t) === t; g.fillStyle = v('--line'); g.fillRect(x, 22, 1, H - 22);
      g.fillStyle = v(mid ? '--text' : '--dim'); g.fillText(mid ? fmt.date(t) : step < 6e4 ? fmt.time(t) : fmt.hm(t), x, 15);
    }
    g.fillStyle = v('--bad'); g.fillRect(w / 2 - 1, 20, 2, H - 20); g.beginPath(); g.moveTo(w / 2 - 6, 18); g.lineTo(w / 2 + 6, 18); g.lineTo(w / 2, 27); g.fill();
    c.setAttribute('aria-valuetext', fmt.full(this.time)); c.setAttribute('aria-valuenow', Math.round(this.time / 1000));
  }
  destroy() { this.ro.disconnect(); cancelAnimationFrame(this.raf); }
}

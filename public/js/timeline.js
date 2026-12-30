import { api } from './api.js';
import { fmt, h, pic, still, typeTag } from './ui.js';

const STEPS = [5e3, 10e3, 30e3, 6e4, 3e5, 6e5, 18e5, 36e5, 108e5, 216e5, 864e5];
const SPANS = [[6e5, '10 min'], [36e5, '1 h'], [216e5, '6 h'], [864e5, '24 h']];
const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);

// A ribbon of time under a fixed playhead: drag to scrub, scroll to zoom, click to jump.
export class Timeline {
  constructor(cameras, { onSeek, onScrub = () => {}, onData = () => {}, names = [] }) {
    Object.assign(this, { cameras: [].concat(cameras), onSeek, onData, names, time: Date.now(), span: 36e5, vt: Date.now(), vs: 36e5, days: new Map(), dragging: false });
    this.canvas = h('canvas', { tabIndex: 0, role: 'slider', 'aria-label': 'Recording timeline. Use the left and right arrow keys to move.' });
    this.peek = h('div.peek', { hidden: true });
    this.el = h('div.tl', this.canvas, this.peek);
    // One lane per camera, under a row of clock times.
    this.lane = this.cameras.length > 4 ? 22 : this.cameras.length > 1 ? 30 : 52; this.el.style.height = `${this.cameras.length * this.lane + 44}px`;
    this.zoom = h('div.seg', { role: 'group', 'aria-label': 'Length of the timeline' }, SPANS.map(([s, t]) => h('button', { type: 'button', onclick: () => this.zoomTo(s) }, t)));
    this.theme = () => this.draw(); addEventListener('theme', this.theme); this.#mark();
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.el);
    const c = this.canvas; let sx, st, moved, pts = new Map(), pinch;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); this.peek.hidden = true; pts.set(e.pointerId, e.clientX); if (pts.size === 2) pinch = { d: this.#dist(pts), s: this.span }; sx = e.clientX; st = this.time = this.vt; moved = false; });
    c.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return this.#hover(e);
      pts.set(e.pointerId, e.clientX);
      if (pts.size === 2 && pinch) { moved = this.dragging = true; this.zoomTo(pinch.s * pinch.d / Math.max(20, this.#dist(pts))); return; }
      if (Math.abs(e.clientX - sx) > 4) moved = this.dragging = true;
      if (moved && !pinch) { this.peek.hidden = true; this.time = Math.min(Date.now(), st - (e.clientX - sx) * this.span / c.clientWidth); this.draw(); onScrub(this.time); }
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId) || pts.size) return;
      const wasPinch = pinch; pinch = null; this.dragging = false;
      if (e.type === 'pointercancel' && moved && !wasPinch) return onSeek(this.time);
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
  #at(x) { return this.vt + (x / this.canvas.clientWidth - 0.5) * this.vs; }
  zoomTo(s) { this.span = Math.min(864e5, Math.max(6e4, s)); this.#mark(); this.draw(); }
  #mark() { [...this.zoom.children].forEach((b, i) => b.setAttribute('aria-pressed', String(Math.abs(this.span - SPANS[i][0]) < 1000))); }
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
  #eventAt(x, y) { const cam = this.cameras[Math.floor((y - 34) / this.lane)]; if (y < 34 || !cam) return null; const t = this.#at(x), pad = 5 * this.vs / this.canvas.clientWidth; return [...this.days.values()].flatMap((d) => d.events).filter((e) => e.camera === cam && t > e.start - pad && t < (e.end || Date.now()) + pad).sort((a, b) => (a.type === 'motion') - (b.type === 'motion'))[0]; }
  #hover(e) {
    const ev = e.pointerType === 'mouse' && this.#eventAt(e.offsetX, e.offsetY);
    this.canvas.style.cursor = ev ? 'pointer' : '';
    if (!ev) { this.peek.hidden = true; return; }
    if (this.peekId !== `${ev.id}${ev.score}`) { this.peekId = `${ev.id}${ev.score}`; this.peek.replaceChildren(pic(ev), h('div.dh', typeTag(ev.type), h('span.num.dim', fmt.time(ev.start)))); }
    this.peek.style.left = `${Math.min(this.canvas.clientWidth - 112, Math.max(112, e.offsetX))}px`;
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
    // Glide to a new moment or zoom level instead of jumping.
    const dt = this.time - this.vt, ds = this.span - this.vs, calm = this.dragging || still() || Math.abs(dt) > this.vs * 40;
    if (!calm && Math.abs(dt) > this.vs * 0.004) this.vt += dt * 0.2; else this.vt = this.time;
    if (!calm && Math.abs(ds) > this.vs * 0.004) this.vs += ds * 0.2; else this.vs = this.span;
    if (this.vt !== this.time || this.vs !== this.span) this.draw();
    const time = this.vt, span = this.vs, t0 = time - span / 2, t1 = time + span / 2, X = (t) => (t - t0) / span * w, top = 34, L = this.lane, bottom = top + L * this.cameras.length;
    for (let d = dayStart(t0); d <= Math.min(t1, Date.now()); d = dayStart(d + 30 * 36e5)) this.#load(d);
    const days = [...this.days].filter(([d]) => d < t1 && d + 90e6 > t0).map((x) => x[1]), now = Math.min(w, X(Date.now())), family = css.fontFamily;
    const bar = (x, y, bw, bh, r) => { g.beginPath(); g.roundRect(x, y, bw, bh, Math.min(r, bw / 2)); g.fill(); };
    const step = STEPS.find((s) => s / span * w > 78) || STEPS.at(-1), off = new Date(time).getTimezoneOffset() * 6e4;
    g.font = `500 12.5px ${family}`; g.textAlign = 'center';
    for (let t = Math.ceil((t0 - off) / step) * step + off; t < t1; t += step) {
      const x = X(t), mid = dayStart(t) === t; g.fillStyle = v('--line'); g.fillRect(x, 28, 1, bottom - 26);
      g.fillStyle = v(mid ? '--text' : '--dim'); g.fillText(mid ? fmt.date(t) : step < 6e4 ? fmt.time(t) : fmt.hm(t), x, 19);
    }
    const evs = days.flatMap((d) => d.events).filter((e) => (e.end || Date.now()) > t0 && e.start < t1).sort((a, b) => (b.type === 'motion') - (a.type === 'motion'));
    this.cameras.forEach((cam, i) => {
      const y = top + i * L, m = L > 40 ? 5 : 3, hh = L - 2 * m, thin = Math.max(5, Math.round(hh * 0.34)), mine = (l, k) => l.filter((x) => x[k] === cam);
      g.fillStyle = v('--hover'); if (now > 0) bar(0, y + m, now, hh, 5);
      g.fillStyle = v('--band'); for (const d of days) for (const [a, b] of mine(d.ranges, 2)) if (b > t0 && a < t1) { const x = Math.max(-9, X(a)); bar(x, y + m, Math.max(1, Math.min(w + 9, X(b)) - x), hh, 5); }
      for (const e of mine(evs, 'camera')) { const low = e.type === 'motion', x = X(e.start), bw = Math.max(4, X(e.end || Date.now()) - x); g.fillStyle = v(`--${e.type}`); bar(x, low ? y + L - m - thin : y + m, bw, low ? thin : hh, 4); }
      const name = this.names[i];
      if (name) { g.font = `560 12.5px ${family}`; g.textAlign = 'left'; const tw = g.measureText(name).width; g.fillStyle = v('--panel'); g.globalAlpha = 0.88; bar(8, y + m + 1, tw + 14, hh - 2, 5); g.globalAlpha = 1; g.fillStyle = v('--text'); g.fillText(name, 15, y + L / 2 + 4.5); }
    });
    // The playhead carries the exact time.
    const label = fmt.time(time); g.font = `620 13px ${family}`; g.textAlign = 'center'; const lw = g.measureText(label).width + 18;
    g.fillStyle = v('--text'); bar(w / 2 - 1.25, 24, 2.5, H - 28, 1); bar(w / 2 - lw / 2, 3, lw, 24, 8); g.fillStyle = v('--panel'); g.fillText(label, w / 2, 19.5);
    c.setAttribute('aria-valuetext', fmt.full(this.time)); c.setAttribute('aria-valuenow', Math.round(this.time / 1000));
  }
  destroy() { removeEventListener('theme', this.theme); this.ro.disconnect(); cancelAnimationFrame(this.raf); }
}

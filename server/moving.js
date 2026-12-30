// Decides what really moves. Rain, insects and noise light up cells for a moment, each time somewhere else, and a parked
// car is recognised as a car in every picture. Neither should be reported.

// Light that sweeps over a wall or a wet road grows and shrinks. Of a real object both sides go the same way.
function shifted(trail) {
  const a = trail[0], b = trail.at(-1), same = (p, q) => p * q > 0 && Math.min(Math.abs(p), Math.abs(q)) >= 1;
  const sizes = trail.map((s) => s.own.length);
  return (same(b.x0 - a.x0, b.x1 - a.x1) || same(b.y0 - a.y0, b.y1 - a.y1)) && Math.max(...sizes) <= Math.min(...sizes) * 4;
}

// Groups changed cells into spots and follows each spot from picture to picture.
export class Tracks {
  constructor(cols, rows) { Object.assign(this, { cols, rows, list: [], stray: 0 }); }
  #spots(cells) {
    const { cols, rows } = this, done = new Uint8Array(cells.length), out = [];
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i] || done[i]) continue;
      const stack = [i], own = []; done[i] = 1;
      let x0 = cols, y0 = rows, x1 = 0, y1 = 0, sx = 0, sy = 0;
      while (stack.length) {
        const k = stack.pop(), x = k % cols, y = (k / cols) | 0;
        own.push(k); sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy < 2; dy++) for (let dx = -1; dx < 2; dx++) {
          const nx = x + dx, ny = y + dy, n = ny * cols + nx;
          if (nx >= 0 && ny >= 0 && nx < cols && ny < rows && cells[n] && !done[n]) { done[n] = 1; stack.push(n); }
        }
      }
      if (own.length >= 3) out.push({ own, x0, y0, x1: x1 + 1, y1: y1 + 1, x: sx / own.length, y: sy / own.length });
    }
    return out.sort((a, b) => b.own.length - a.own.length);
  }
  // Returns the spots seen now: `maybe` were there before, `sure` have also travelled in one direction for long enough.
  step(cells, now) {
    this.list = this.list.filter((t) => now - t.last <= 500);
    // The more loose spots there are, the longer something has to be followed.
    const free = new Set(this.list), maybe = [], sure = [], need = 6 + Math.round(Math.min(5, this.stray * 2));
    let loose = 0;
    for (const s of cells ? this.#spots(cells) : []) {
      let best = null, near = 2;
      for (const t of free) {
        const p = t.spot, gap = Math.max(p.x0 - s.x1, s.x0 - p.x1, p.y0 - s.y1, s.y0 - p.y1), ratio = p.own.length / s.own.length;
        if (gap < near && ratio < 5 && ratio > 0.2) { near = gap; best = t; }
      }
      if (best) free.delete(best); else loose++, this.list.push(best = { first: now, x: s.x, y: s.y, hits: 0, far: 0, path: 0, spot: s, trail: [] });
      best.path += Math.hypot(s.x - best.spot.x, s.y - best.spot.y);
      best.spot = s; best.last = now; best.hits++;
      best.trail.push(s); if (best.trail.length > need) best.trail.shift();
      best.far = Math.max(best.far, Math.hypot(s.x - best.x, s.y - best.y));
      if (best.hits >= 2) maybe.push(best);
      if (best.hits >= need && best.far >= 2 && best.far > best.path * 0.6 && best.hits * 200 >= (now - best.first) * 0.8 && shifted(best.trail)) sure.push(best);
    }
    this.stray += (loose - this.stray) * 0.05;
    return { maybe, sure };
  }
}

const near = (a, b) => a.filter((v, i) => Math.abs(v - b[i]) < 0.05).length;
const share = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - w * h);
};
const inside = (a, b) => a[0] > b[0] - 0.04 && a[1] > b[1] - 0.04 && a[2] < b[2] + 0.04 && a[3] < b[3] + 0.04;
// The same place, also when something in front hides one side of it.
const sameSpot = (known, box) => share(known, box) > 0.75 || (share(known, box) > 0.3 && near(known, box) >= 3 && inside(box, known));
const moved = (a, b) => {
  const size = Math.min(a[2] - a[0], a[3] - a[1], b[2] - b[0], b[3] - b[1]);
  return Math.hypot((a[0] + a[2] - b[0] - b[2]) / 2, (a[1] + a[3] - b[1] - b[3]) / 2) > Math.max(0.02, size * 0.12);
};

// Remembers which recognised objects stand still, so that only the ones that move are reported.
export class Objects {
  constructor() { this.parked = []; this.recent = []; }
  // cover(box): which part of the box is filled by something that travels
  see(found, now, cover = () => 0) {
    this.parked = this.parked.filter((p) => now - p.last < Math.min(24 * 3600e3, Math.max(15 * 60e3, (p.last - p.first) * 3))) /* a short stop is soon forgotten */;
    this.recent = this.recent.filter((t) => now - t.last < 60000);
    const out = [], used = new Set();
    this.fresh = [];
    for (const f of found) {
      const p = this.parked.find((x) => sameSpot(x.box, f.box));
      if (p) { p.last = now; continue; }
      this.fresh.push(f);
      let t = null, best = 0.1;
      for (const r of this.recent) { const s = share(r.box, f.box); if (!used.has(r) && r.label === f.label && s > best) { best = s; t = r; } }
      if (!t) this.recent.push(t = { label: f.label, from: f.box, still: f.box, since: now, looks: 0, moving: false });
      else if (now - t.last > 3000) { t.moving = false; t.from = f.box; }
      used.add(t); t.box = f.box; t.last = now;
      if (moved(t.from, f.box) || cover(f.box) > 0.35) t.moving = true;
      if (sameSpot(t.still, f.box)) t.looks++; else { t.still = f.box; t.since = now; t.looks = 1; }
      // Someone who stands still for a moment is still of interest; a vehicle that stops is parked.
      if (t.looks >= 3 && now - t.since >= (f.label === 'vehicle' ? 4000 : 30000)) {
        this.parked.push({ box: t.still, first: t.since, last: now }); if (this.parked.length > 60) this.parked.shift();
        this.recent.splice(this.recent.indexOf(t), 1); continue;
      }
      if (t.moving) out.push(f);
    }
    return out;
  }
}

// Puts both together for one camera. The caller runs the recogniser on a picture when `look` says so.
// Plain motion waits a few seconds when there are zones: the headlights of a car that passes outside them shine into
// them, before and after the car itself is in the picture. Then it is dropped.
const WAIT = 4000;
export class Watch {
  constructor(motion) { this.objects = new Objects(); this.passed = -Infinity; this.use(motion); }
  use(motion) { this.motion = motion; this.tracks = new Tracks(motion.cols, motion.rows); this.held = null; this.nextLook = 0; this.begun = 0; }
  // busy: something is being recorded as an event already, so motion simply belongs to it
  frame(picture, now, { busy = false, sees = false } = {}) {
    this.begun ||= now;
    const m = this.motion.process(picture), { maybe, sure } = this.tracks.step(m.active ? m.cells : null, now);
    let moving = null;
    if (sure.length) {
      const seen = this.motion.describe(sure.flatMap((t) => t.spot.own)), start = Math.min(...sure.map((t) => t.first));
      if (busy || !sees || !this.motion.zones.length) moving = { start, times: [now], ...seen };
      else {
        const h = (this.held ||= { start, times: [], score: 0 });
        h.times.push(now); if (seen.score > h.score) Object.assign(h, seen, { at: now });
      }
    }
    const h = this.held;
    if (h && now - h.start >= WAIT + 1000) { this.held = null; if (this.passed < h.start - 3000) moving = h; }
    // Now and then also look when nothing moves, to learn what stands still.
    const look = now >= this.nextLook && (maybe.length > 0 || !!this.held || now >= (this.nextCalm || 0));
    if (look) { this.nextLook = now + 350; this.nextCalm = now + (now - this.begun < 12000 ? 2000 : 20000); }
    return { look, maybe, moving };
  }
  // Motion that was waiting, when something recognised turns up.
  take() { const h = this.held; this.held = null; return h; }
  found(list, maybe, now) {
    const { cols, rows } = this.motion;
    const count = (tracks, [x0, y0, x1, y1]) => tracks.reduce((n, t) => n + t.spot.own.filter((k) => { const x = (k % cols + 0.5) / cols, y = (((k / cols) | 0) + 0.5) / rows; return x > x0 && x < x1 && y > y0 && y < y1; }).length, 0);
    const going = maybe.filter((t) => t.far >= 1);
    const part = (b) => count(going, b) / Math.max(4, (b[2] - b[0]) * cols * (b[3] - b[1]) * rows);
    const out = this.objects.see(list, now, part).filter((f) => f.score >= 0.45 && count(maybe, f.box) >= 2);
    if (this.objects.fresh.some((f) => f.label === 'vehicle' && !this.motion.zonesAt(f.box).length)) this.passed = now;
    return out;
  }
}

// Playback of several cameras at the same moment.
import { on, state } from './api.js';
import { Playback, Scrub } from './player.js';
import { Timeline } from './timeline.js';
import { fitWall, fmt, h, iconBtn, say, setIcon, toast } from './ui.js';
import { emptyState } from './views-watch.js';

const EDGE = 12000; // the newest seconds are still being written
const MAX = 9;

export function reviewView(root, _, q) {
  if (!state.cameras.length) { root.append(emptyState()); return; }
  const saved = JSON.parse(localStorage.getItem('review') || 'null');
  let ids = state.cameras.map((c) => c.id).filter((id) => !saved || saved.includes(id)).slice(0, MAX);
  if (!ids.length) ids = state.cameras.slice(0, MAX).map((c) => c.id);
  const wall = h('div.wall'), tlBox = h('div'), zoomBox = h('div'), stamp = h('b.num');
  let tiles = [], tl, playing = true, clock = Number(q.get('t')) || Date.now() - 60000, last = performance.now(), hold = 0;

  const chips = h('div.chips', state.cameras.map((c) => {
    const b = h('button.chip', { 'aria-pressed': String(ids.includes(c.id)), onclick: () => {
      const has = ids.includes(c.id);
      if (has && ids.length === 1) return toast('Keep at least one camera');
      if (!has && ids.length >= MAX) return toast(`At most ${MAX} cameras at the same time`);
      ids = state.cameras.map((x) => x.id).filter((id) => (id === c.id ? !has : ids.includes(id)));
      localStorage.setItem('review', JSON.stringify(ids)); b.setAttribute('aria-pressed', String(!has)); build();
    } }, c.name);
    return b;
  }));
  // While dragging, every picture follows; playing goes on after letting go.
  const scrub = (t) => { clock = Math.min(Date.now() - EDGE, t); stamp.textContent = fmt.full(clock); for (const x of tiles) x.s.to(clock); };
  const seek = (t) => {
    clock = Math.min(Date.now() - EDGE, t); hold = performance.now() + 5000; // wait for all pictures, but not forever
    for (const x of tiles) { x.s.end(); x.none = 0; x.loading = true; x.p.pause(); x.p.seek(clock, false); if (x.p.target === null) { x.loading = false; x.s.hide(); } }
    tl.setTime(clock);
  };
  function build() {
    tiles.forEach((x) => { x.p.close(); x.s.close(); }); tl?.destroy();
    const span = tl?.span; tl = new Timeline(ids, { onSeek: seek, onScrub: scrub, names: ids.map((id) => state.cameras.find((c) => c.id === id).name) }); tlBox.replaceChildren(tl.el); zoomBox.replaceChildren(tl.zoom); if (span) tl.zoomTo(span);
    fitWall(wall, ids.length);
    tiles = ids.map((id, i) => {
      const c = state.cameras.find((x) => x.id === id), video = h('video', { muted: true, playsInline: true }), msg = h('div.msg');
      const x = { loading: true, none: 0, msg, video };
      x.p = new Playback(video, id, { manual: true, onEnd: () => { x.loading = false; x.none = clock; if (!x.s.on) x.s.hide(); }, onState: (s, m) => { if (s !== 'loading' && !x.s.on) x.s.hide(); x.loading = s === 'loading'; x.err = s === 'error' ? m : ''; } });
      x.s = new Scrub(id, () => x.p, (gap) => say(msg, gap ? 'No recording at this moment' : ''));
      x.el = h('a.tile', { style: `--i:${i}`, data: { id }, href: `#/camera/${id}`, 'aria-label': `Open ${c.name} at this moment`, onclick: (e) => { e.preventDefault(); location.hash = `#/camera/${id}?t=${Math.round(clock)}`; } }, video, x.s.img, msg, h('span.tag', c.name));
      return x;
    });
    wall.replaceChildren(...tiles.map((x) => x.el)); seek(clock);
  }
  const speed = h('select', { 'aria-label': 'Playback speed' }, ['0.5', '1', '2', '4'].map((s) => h('option', { value: s }, `${s}×`))); speed.value = '1';
  const playB = iconBtn('pause', 'Pause', () => { playing = !playing; setIcon(playB, playing ? 'pause' : 'play', playing ? 'Pause' : 'Play'); });
  playB.classList.add('playb');
  const jump = (d) => { const e = tl.nextEvent(clock, d); if (e) seek(e.start - 2000); else toast(d > 0 ? 'No later detections' : 'No earlier detections on this day'); };
  const date = h('input', { type: 'date', 'aria-label': 'Go to date', onchange: () => { if (!date.value) return; const [y, m, d] = date.value.split('-').map(Number), n = new Date(clock); seek(new Date(y, m - 1, d, n.getHours(), n.getMinutes()).getTime()); } });
  root.append(h('div.review', h('div.bar', h('h1', 'Playback'), state.cameras.every((c) => c.plan.mode === 'never') && h('span.dim', 'Recording is off'), h('span.grow'), chips, date), h('div.wallbox', wall),
    h('div.dock', h('div.controls', iconBtn('prev', 'Previous detection', () => jump(-1)), iconBtn('back10', 'Back 10 seconds', () => seek(clock - 1e4)), playB, iconBtn('fwd10', 'Forward 10 seconds', () => seek(clock + 1e4)), iconBtn('next', 'Next detection', () => jump(1)), speed, h('span.gap'), stamp, h('span', { style: 'width:10px' }), zoomBox), tlBox)));
  build(); const ro = new ResizeObserver(() => fitWall(wall, ids.length)); ro.observe(wall.parentElement);

  // One clock leads. Each camera waits, catches up or jumps so that it shows the clock's moment.
  const step = () => {
    const now = performance.now(), rate = Number(speed.value), waiting = now < hold && tiles.some((x) => x.loading);
    if (playing && !waiting && !tl.dragging) clock = Math.min(Date.now() - EDGE, clock + (now - last) * rate);
    last = now;
    if (tl.dragging) return;
    for (const x of tiles) {
      const drift = clock - x.p.time, gap = !x.loading && !x.none && drift < -1500;
      if (x.none && clock - x.none > 15000) { x.none = 0; x.p.seek(clock, false); }
      const show = !x.loading && !x.none && !gap && !x.err;
      say(x.msg, show ? '' : x.err || (x.loading ? 'Loading…' : 'No recording at this moment'));
      if (!show) { if (gap) x.p.video.pause(); continue; }
      if (drift > 2500 && playing) { x.p.seek(clock, false); continue; }
      x.video.playbackRate = Math.max(0.25, rate * (1 + Math.max(-0.25, Math.min(0.25, drift / 2000))));
      if (playing && !waiting) { if (x.video.paused && !x.video.ended) x.video.play().catch(() => {}); } else if (!x.video.paused) x.video.pause();
    }
    tl.setTime(clock); stamp.textContent = fmt.full(clock);
    if (document.activeElement !== date) date.value = fmt.input(clock).slice(0, 10);
  };
  const timer = setInterval(step, 200);
  const off = [on('segment', (s) => ids.includes(s.camera) && tl.addSegment(s.start, s.end, s.camera)), on('event', ({ event }) => ids.includes(event.camera) && tl.addEvent(event))];
  return () => { ro.disconnect(); clearInterval(timer); off.forEach((f) => f()); tiles.forEach((x) => { x.p.close(); x.s.close(); }); tl.destroy(); };
}

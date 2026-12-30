// Live wall, single camera with timeline, and the detections library.
import { api, camera, isAdmin, on, state } from './api.js';
import { LivePlayer, Playback, Scrub } from './player.js';
import { Timeline } from './timeline.js';
import { attempt, confirmBox, dialog, evSig, fitWall, fmt, h, icon, iconBtn, keyed, pic, say, setIcon, toast, TYPES, typeTag } from './ui.js';

const STATUS = { connecting: 'Connecting…', offline: 'Offline', disabled: 'Turned off', online: 'Online' };
const go = (hash) => { location.hash = hash; };
const camName = (id) => camera(id)?.name || 'Removed camera';
const evButton = (ev, onclick) => h('button.ev', { onclick }, pic(ev), h('span.grow', typeTag(ev.type), h('div', camName(ev.camera)), h('div.dim.num', fmt.time(ev.start))));
const evList = (box, evs, onclick) => keyed(box, evs, (e) => e.id, (e) => evSig(e) + camName(e.camera), (e) => evButton(e, () => onclick(e)));
const still = (id) => `/api/cameras/${id}/snapshot.jpg?${Date.now()}`;

export const emptyState = () => h('div.empty', h('h1', 'No cameras yet'),
  h('p', isAdmin() ? 'Add a camera from your network, or start with a demo camera to look around.' : 'An administrator has to add a camera first.'),
  isAdmin() && h('a.btn.primary', { href: '#/cameras?add' }, icon('plus'), 'Add camera'));

export { camName, evButton };
export function openClip(ev) {
  dialog(`${TYPES[ev.type]} at ${camName(ev.camera)}`, (body, close) => {
    const video = h('video', { muted: true, playsInline: true, controls: false }), msg = h('div.msg'); say(msg, 'Loading…');
    const from = ev.start - 4000, to = (ev.end || ev.start + 15000) + 3000;
    const pb = new Playback(video, ev.camera, { onState: (s, m) => say(msg, s === 'ready' ? '' : s === 'error' ? m : 'Loading…'), onEnd: () => say(msg, 'There is no recording of this moment') });
    const btn = iconBtn('pause', 'Pause', () => (video.paused ? pb.play() : pb.pause())); btn.classList.add('playb');
    const sync = () => setIcon(btn, video.paused ? 'play' : 'pause', video.paused ? 'Play' : 'Pause');
    video.addEventListener('play', sync); video.addEventListener('pause', sync);
    const pos = h('input', { type: 'range', min: 0, max: to - from, step: 100, 'aria-label': 'Position in clip', oninput: () => pb.seek(from + Number(pos.value)) });
    video.addEventListener('timeupdate', () => { if (pb.target !== null) return; pos.value = pb.time - from; if (pb.time > to) { pb.pause(); pb.seek(from, false); } });
    // Marks on the bar: when there was movement (low) and when the object itself was seen (high).
    const marks = h('div.marks'), legend = h('div.legend');
    const paintMarks = (e) => {
      const act = Object.keys(e.activity || {}).length ? e.activity : { [e.type]: [[e.start, e.end || Date.now()]] }, kinds = Object.keys(TYPES).filter((k) => act[k]?.length);
      const pc = (t) => Math.min(100, Math.max(0, (t - from) / (to - from) * 100));
      marks.replaceChildren(...[...kinds].reverse().flatMap((k) => act[k].filter(([a, b]) => b > from && a < to).map(([a, b]) => h(`i${k === 'motion' ? '.low' : ''}`, { data: { type: k }, title: `${TYPES[k]} ${fmt.time(a)} to ${fmt.time(b)}`, style: `left:${pc(a)}%;width:${pc(b) - pc(a)}%` }))));
      legend.replaceChildren(...kinds.map((k) => { const n = act[k].length, b = h('button', { data: { type: k }, onclick: () => { const t = pb.time, next = act[k].find(([a]) => a - 1000 > t + 300) || act[k][0]; pb.seek(Math.max(from, next[0] - 1000)); } }, h('span.key'), `${TYPES[k]} ${fmt.time(act[k][0][0])}${n > 1 ? `, ${n} times` : ''}`); b.title = `Go to the ${n > 1 ? 'next ' : ''}moment`; return b; }));
    };
    paintMarks(ev);
    const offEv = on('event', ({ event }) => event.id === ev.id && paintMarks(event));
    body.append(h('div.stage', video, msg), h('div.acts.scrub', btn, h('div.clipbar.grow', marks, pos)), legend,
      h('div.stats', h('div', h('span.dim', 'When'), h('b.num', fmt.full(ev.start))), h('div', h('span.dim', 'Length'), h('b.num', ev.end ? fmt.dur(ev.end - ev.start) : 'Still going')),
        h('div', h('span.dim', 'Seen'), h('b', ev.labels.map((l) => TYPES[l]).join(', '))), ev.zones.length > 0 && h('div', h('span.dim', 'Zone'), h('b', ev.zones.join(', ')))),
      h('div.acts', h('a.btn.primary', { href: `#/camera/${ev.camera}?t=${from}`, onclick: close }, 'Open in timeline'),
        h('a.btn', { href: `/api/cameras/${ev.camera}/export?start=${from}&end=${to}`, download: '' }, icon('download'), 'Download clip'),
        isAdmin() && h('button.danger', { onclick: () => attempt(async () => { if (await confirmBox('Delete detection?', 'The detection and its picture are removed. The recording stays on the timeline.', 'Delete detection')) { await api('DELETE', `/events/${ev.id}`); removed(ev.id); close(); } }) }, 'Delete')));
    pb.seek(from);
    return () => { offEv(); pb.close(); };
  }, true);
}
const removed = (id) => dispatchEvent(new CustomEvent('event-removed', { detail: id }));

export function liveView(root) {
  const wall = h('div.wall'), box = h('div.wallbox', wall), today = h('div.today'), side = h('div.side', h('h2', 'Today'), today, h('h2', 'Recent detections')), players = [], tiles = new Map();
  const list = h('div.evs'), hits = new Map(), online = h('span.sum'); side.append(list);
  let recent = [], key = '';
  const layout = h('select.grid-only', { 'aria-label': 'Grid size', onchange: () => { localStorage.setItem('cols', layout.value); size(); key = ''; build(); } }, [['0', 'Fit to screen'], ['1', '1 column'], ['2', '2 columns'], ['3', '3 columns'], ['4', '4 columns']].map(([v, t]) => h('option', { value: v }, t)));
  layout.value = localStorage.getItem('cols') || '0';
  const size = () => { const was = wall.hasAttribute('data-hero'); if (tiles.size && fitWall(wall, tiles.size, Number(layout.value)) !== was) { key = ''; build(); } };
  const ro = new ResizeObserver(size); ro.observe(box);
  side.hidden = localStorage.getItem('side') === '0';
  const toggle = iconBtn('list', 'Show recent detections', () => { side.hidden = !side.hidden; localStorage.setItem('side', side.hidden ? '0' : '1'); toggle.classList.toggle('on', !side.hidden); });
  toggle.classList.toggle('on', !side.hidden);
  root.append(h('div.live', h('div.bar', h('h1', 'Live'), online, h('span.grow'), layout, toggle, iconBtn('full', 'Full screen', () => (document.fullscreenElement ? document.exitFullscreen() : box.requestFullscreen?.()))), box, side));
  const count = () => { const n = state.cameras.length, up = state.cameras.filter((c) => c.status === 'online').length; online.replaceChildren(...(n ? [h(`span.dot.${up === n ? 'online' : 'offline'}`), up === n ? `${n === 1 ? 'Camera' : `All ${n} cameras`} online` : `${up} of ${n} online`] : [])); };
  const paintToday = () => { const d = new Date().setHours(0, 0, 0, 0); return api('GET', `/events/summary?from=${d}&to=${d + 864e5}`).then((r) => today.replaceChildren(...Object.entries(TYPES).map(([k, t]) => h('a', { href: `#/detections?types=${k}`, data: { type: k } }, icon(k), h('b.num', String(r.reduce((n, x) => n + (x.type === k ? x.n : 0), 0))), h('span', t))))).catch(() => {}); };
  paintToday(); const every = setInterval(paintToday, 30000);

  const paint = (c) => { const t = tiles.get(c.id); if (!t) return; t.dot.className = `dot ${c.status}`; say(t.msg, t.err || (c.status !== 'online' ? STATUS[c.status] : t.playing ? '' : 'Loading…')); };
  const build = () => {
    count();
    const k = state.cameras.map((c) => `${c.id}:${c.name}:${c.hasSub}`).join();
    if (k === key && key) return state.cameras.forEach(paint);
    key = k; players.splice(0).forEach((p) => p.close()); tiles.clear(); wall.replaceChildren();
    if (!state.cameras.length) { fitWall(wall, 1, 1); wall.append(emptyState()); return; }
    const hero = fitWall(wall, state.cameras.length, Number(layout.value));
    for (const [i, c] of state.cameras.entries()) {
      const video = h('video', { muted: true, playsInline: true, autoplay: true, poster: c.status === 'online' ? still(c.id) : null }), dot = h('span.dot'), msg = h('div.msg');
      const el = h('a.tile', { href: `#/camera/${c.id}`, 'aria-label': `Open ${c.name}`, draggable: isAdmin(), style: `--i:${i}`, data: { id: c.id } }, video, msg, h('span.tag', dot, c.name));
      const t = { el, dot, msg }; tiles.set(c.id, t); wall.append(el); paint(c);
      players.push(new LivePlayer(video, c.id, state.cameras.length > 1 && !(hero && !i) ? 'low' : 'high', (s, m) => { if (s === 'playing') { t.playing = true; t.err = ''; } else t.err = m; paint(camera(c.id) || c); }));
    }
  };
  let drag;
  wall.addEventListener('dragstart', (e) => { drag = e.target.closest('.tile'); drag?.classList.add('drop'); });
  wall.addEventListener('dragover', (e) => { const o = e.target.closest('.tile'); if (!drag || !o) return; e.preventDefault(); if (o !== drag) { const a = [...wall.children]; o[a.indexOf(drag) < a.indexOf(o) ? 'after' : 'before'](drag); } });
  wall.addEventListener('dragend', () => { if (!drag) return; drag.classList.remove('drop'); drag = null; const ids = [...wall.children].map((x) => Number(x.dataset.id)); state.cameras.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)); key = state.cameras.map((c) => `${c.id}:${c.name}:${c.hasSub}`).join(); attempt(() => api('PUT', '/cameras/order', { ids })); if (wall.hasAttribute('data-hero')) { key = ''; build(); } });

  const paintList = () => (recent.length ? evList(list, recent, openClip) : list.replaceChildren(h('p.dim', { style: 'padding:0 6px' }, 'Nothing detected yet.')));
  api('GET', '/events?limit=30').then((r) => { recent = r; paintList(); }, (e) => toast(e.message, true));
  build();
  const gone = (e) => { recent = recent.filter((x) => x.id !== e.detail); paintList(); }; addEventListener('event-removed', gone);
  const off = [on('cameras', build), on('status', (c) => { paint(c); count(); }), on('event', ({ event: ev }) => {
    if (ev.end) paintToday();
    const i = recent.findIndex((x) => x.id === ev.id); if (i < 0) recent = [ev, ...recent].slice(0, 30); else recent[i] = ev; paintList();
    const t = tiles.get(ev.camera); if (!t) return;
    clearTimeout(hits.get(ev.camera));
    const calm = () => { delete t.el.dataset.hit; t.hit?.remove(); t.hit = null; };
    if (ev.end) calm(); else { t.el.dataset.hit = ''; if (t.hit?.dataset.type !== ev.type) { t.hit?.remove(); t.el.append(t.hit = h('span.hit', { data: { type: ev.type } }, icon(ev.type), TYPES[ev.type])); } t.el.style.setProperty('--hit', `var(--${ev.type})`); hits.set(ev.camera, setTimeout(calm, 60000)); }
  })];
  return () => { ro.disconnect(); clearInterval(every); off.forEach((f) => f()); removeEventListener('event-removed', gone); hits.forEach(clearTimeout); players.forEach((p) => p.close()); };
}

export function cameraView(root, id, q) {
  id = Number(id);
  if (!camera(id)) { root.append(h('div.empty', h('h1', 'Camera not found'), h('a.btn', { href: '#/live' }, 'Back to live'))); return; }
  let video, live, pb, wasMuted = true, drawnDay = 0, count = -1;
  const stage = h('div.stage'), holder = h('div'), msg = h('div.msg'), stampTxt = h('span.num'), stampDot = h('span.dot'), stamp = h('div.stamp', stampDot, stampTxt); stage.append(holder, msg, stamp);
  const show = (t) => say(msg, t);
  const sc = new Scrub(id, () => pb, (gap) => show(gap && Date.now() - tl.time > 20000 ? 'No recording at this moment' : ''));
  const scrub = (t) => { sc.to(t); stampTxt.textContent = fmt.full(t); stampDot.className = 'dot'; };
  const tl = new Timeline(id, { onScrub: scrub, onSeek: (t) => { sc.end(); seek(t); }, onData: () => paintList(true) });
  const now = () => (pb ? pb.time : Date.now());
  const reset = () => {
    if (video) wasMuted = video.muted;
    live?.close(); pb?.close(); live = pb = null;
    video = h('video', { muted: wasMuted, playsInline: true }); holder.replaceChildren(video);
    for (const e of ['play', 'pause']) video.addEventListener(e, sync);
  };
  stage.insertBefore(sc.img, msg);
  const goLive = () => { reset(); sc.hide(); const c = camera(id); if (c?.status === 'online') video.poster = still(id); show(c?.status === 'online' ? 'Loading…' : STATUS[c?.status]); live = new LivePlayer(video, id, 'high', (s, m) => show(s === 'error' ? m : '')); speed.value = '1'; sync(); };
  const seek = (t, play = !pb || pb.wantPlay) => {
    if (t > Date.now() - 3000) return goLive();
    if (!pb) { reset(); pb = new Playback(video, id, { onState: (s, m) => { if (s !== 'loading' && !sc.on) sc.hide(); show(s === 'error' ? m : s === 'loading' ? 'Loading…' : ''); }, onEnd: () => goLive() }); pb.setRate(Number(speed.value)); }
    pb.resumeAt = 0; pb.seek(t, play); if (pb.target === null) { sc.hide(); show(''); } sync();
  };
  const toggle = () => { if (live) { const t = Date.now() - 1000; const f = video; f.pause(); live.close(); live = null; pb = new Playback(video, id, { onState: (s, m) => show(s === 'error' ? m : s === 'loading' ? 'Loading…' : ''), onEnd: goLive }); pb.target = t; pb.wantPlay = false; pb.resumeAt = t; sync(); } else if (pb.resumeAt) { const t = pb.resumeAt; pb.resumeAt = 0; pb.seek(t); sync(); } else if (video.paused) pb.play(); else pb.pause(); };
  const playB = iconBtn('pause', 'Pause', toggle), muteB = iconBtn('mute', 'Turn sound on', () => { video.muted = !video.muted; sync(); }); playB.classList.add('playb');
  const liveB = h('button.live-btn', { onclick: goLive }, 'Live');
  const speed = h('select', { 'aria-label': 'Playback speed', onchange: () => { if (live && speed.value !== '1') { speed.value = '1'; toast('Live video plays at normal speed'); } pb?.setRate(Number(speed.value)); } }, ['0.25', '0.5', '1', '2', '4', '8'].map((s) => h('option', { value: s }, `${s}×`))); speed.value = '1';
  const date = h('input', { type: 'date', 'aria-label': 'Go to date', onchange: () => { if (!date.value) return; const [y, m, d] = date.value.split('-').map(Number), n = new Date(now()); seek(new Date(y, m - 1, d, n.getHours(), n.getMinutes()).getTime()); } });
  function sync() { const p = video.paused && !live && !(sc.on && pb?.wantPlay); setIcon(playB, p ? 'play' : 'pause', p ? 'Play' : 'Pause'); setIcon(muteB, video.muted ? 'mute' : 'sound', video.muted ? 'Turn sound on' : 'Turn sound off'); liveB.classList.toggle('on', !!live); liveB.setAttribute('aria-pressed', !!live); ptzBox.hidden = !live; stampDot.className = `dot ${live ? 'live-dot' : ''}`; }
  const jump = (dir) => { const e = tl.nextEvent(now(), dir); if (e) seek(e.start - 2000, true); else toast(dir > 0 ? 'No later detections' : 'No earlier detections on this day'); };
  const photo = () => { if (!video.videoWidth) return; const c = h('canvas', { width: video.videoWidth, height: video.videoHeight }); c.getContext('2d').drawImage(video, 0, 0); c.toBlob((b) => { const a = h('a', { href: URL.createObjectURL(b), download: `${camName(id)} ${fmt.input(now()).replace(/:/g, '-')}.jpg` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }, 'image/jpeg', 0.92); };
  const ptzBox = h('div'); let ptzOn = null;
  const paintPtz = () => { const c = camera(id), want = !!(c?.ptz && isAdmin()); if (want === ptzOn) return; ptzOn = want; ptzBox.replaceChildren(...(want ? [ptzPad(id)] : [])); };
  stage.append(ptzBox);
  const pick = h('select', { 'aria-label': 'Camera', onchange: () => go(`/camera/${pick.value}${live ? '' : `?t=${Math.round(now())}`}`) }, state.cameras.map((c) => h('option', { value: c.id }, c.name))); pick.value = id;
  const side = h('div.side'), sideHead = h('h2'), list = h('div.evs'); side.append(sideHead, list);
  function paintList(force) {
    const evs = tl.eventsOn(now()), d = new Date(now()).setHours(0, 0, 0, 0);
    if (!force && d === drawnDay && evs.length === count) return;
    if (d !== drawnDay) list.replaceChildren();
    drawnDay = d; count = evs.length; sideHead.textContent = fmt.day(now());
    if (evs.length) evList(list, evs.slice(-80).reverse(), (ev) => seek(ev.start - 2000, true)); else list.replaceChildren(h('p.dim', { style: 'padding:0 6px' }, 'No detections on this day.'));
  }
  root.append(h('div.cam', h('div.bar', h('a.btn.icon', { href: '#/live', title: 'Back to live', 'aria-label': 'Back to live' }, icon('back')), pick, h('span.grow'), date, isAdmin() && h('a.btn.icon', { href: `#/cameras/${id}`, title: 'Camera settings', 'aria-label': 'Camera settings' }, icon('settings'))),
    stage, side,
    h('div.dock', h('div.controls', iconBtn('prev', 'Previous detection', () => jump(-1)), iconBtn('back10', 'Back 10 seconds', () => seek(now() - 1e4)), playB, iconBtn('fwd10', 'Forward 10 seconds', () => !live && seek(now() + 1e4)), iconBtn('next', 'Next detection', () => jump(1)), liveB, speed, h('span.gap'), tl.zoom,
      muteB, iconBtn('photo', 'Save picture', photo), iconBtn('download', 'Export clip', () => exportDialog(id, now())), iconBtn('full', 'Full screen', () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen?.()))), tl.el)));
  const tick = setInterval(() => { if (tl.dragging) return; const t = now(); stampTxt.textContent = live ? `Live ${fmt.time(t)}` : fmt.full(t); tl.setTime(t); paintList(); const cur = !live && tl.eventsOn(t).findLast((e) => t > e.start - 2500 && t < (e.end || Date.now()) + 1000); for (const e of list.children) if (e.hasAttribute('aria-current') !== (cur && e.dataset.key === String(cur.id))) e.toggleAttribute('aria-current'); if (document.activeElement !== date) date.value = fmt.input(t).slice(0, 10); }, 250);
  const keys = (e) => { if (/INPUT|SELECT|CANVAS|BUTTON/.test(e.target.tagName) || document.querySelector('dialog')) return; const f = { ' ': toggle, ArrowLeft: () => seek(now() - 1e4), ArrowRight: () => !live && seek(now() + 1e4), l: goLive }[e.key]; if (f) { e.preventDefault(); f(); } };
  document.addEventListener('keydown', keys);
  paintPtz();
  const off = [on('cameras', paintPtz), on('segment', (s) => s.camera === id && tl.addSegment(s.start, s.end, id)), on('event', ({ event }) => event.camera === id && tl.addEvent(event)), on('status', (c) => { if (c.id === id && live) show(c.status === 'online' ? '' : c.error ? `${STATUS[c.status]}: ${c.error}` : STATUS[c.status]); })];
  if (q.get('t')) seek(Number(q.get('t')), true); else goLive();
  return () => { clearInterval(tick); document.removeEventListener('keydown', keys); off.forEach((f) => f()); live?.close(); pb?.close(); sc.close(); tl.destroy(); };
}

// Hold a button to move; letting go stops the camera.
function ptzPad(id) {
  const act = (b) => api('POST', `/cameras/${id}/ptz`, b);
  const hold = (name, label, v) => {
    let timer, busy;
    const stop = async () => { if (!timer) return; clearInterval(timer); timer = null; await busy?.catch(() => {}); act({ action: 'stop' }).catch((e) => toast(e.message, true)); };
    const go = () => { if (timer) return; const run = () => { busy = act({ action: 'move', ...v }); busy.catch((e) => { clearInterval(timer); timer = null; toast(e.message, true); }); }; timer = setInterval(run, 1000); run(); };
    const b = iconBtn(name, label);
    b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); go(); });
    for (const n of ['pointerup', 'pointercancel', 'blur']) b.addEventListener(n, stop);
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } }); b.addEventListener('keyup', stop);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  };
  const pos = h('select', { 'aria-label': 'Go to saved position', onchange: () => { const t = pos.value; pos.value = ''; if (t === '+') save(); else if (t === '-') manage(); else if (t) attempt(() => act({ action: 'goto', token: t })); } });
  let presets = [];
  const load = () => attempt(async () => { presets = (await api('GET', `/cameras/${id}/ptz`)).presets; pos.replaceChildren(h('option', { value: '' }, 'Positions'), ...presets.map((p) => h('option', { value: p.token }, p.name)), h('option', { value: '+' }, 'Save this position…'), presets.length > 0 && h('option', { value: '-' }, 'Remove a position…')); });
  const save = () => dialog('Save this position', (b, close) => { const n = h('input', { placeholder: 'Gate' }), go = h('button.primary', { onclick: () => attempt(async () => { await act({ action: 'save', name: n.value }); await load(); close(); }, go) }, 'Save position'); b.append(h('label.f', 'Name', n), h('div.acts', go)); n.focus(); });
  const manage = () => dialog('Remove a position', (b, close) => { b.append(h('div.list', presets.map((p) => h('div.item', h('span.grow', p.name), h('button.danger', { onclick: (e) => attempt(async () => { await act({ action: 'remove', token: p.token }); await load(); close(); }, e.currentTarget) }, 'Remove'))))); });
  load();
  return h('div.ptz', hold('up', 'Tilt up', { y: 0.5 }), hold('left', 'Pan left', { x: -0.5 }), hold('right', 'Pan right', { x: 0.5 }), hold('down', 'Tilt down', { y: -0.5 }), hold('plus', 'Zoom in', { zoom: 0.5 }), hold('minus', 'Zoom out', { zoom: -0.5 }), pos);
}

function exportDialog(id, t) {
  dialog('Export clip', (b) => {
    const end = Math.min(Date.now(), t + 30000), err = h('p.err', { hidden: true });
    const a = h('input', { type: 'datetime-local', step: 1, value: fmt.input(end - 60000) }), z = h('input', { type: 'datetime-local', step: 1, value: fmt.input(end) });
    const btn = h('button.primary', { onclick: async () => {
      const s = +new Date(a.value), e = +new Date(z.value); err.hidden = true; btn.disabled = true;
      try {
        if (!(e > s)) throw new Error('The end must be later than the start');
        const r = await fetch(`/api/cameras/${id}/export?start=${s}&end=${e}`); if (!r.ok) throw new Error((await r.json()).error);
        const l = h('a', { href: URL.createObjectURL(await r.blob()), download: r.headers.get('content-disposition').match(/filename="(.+)"/)[1] }); l.click(); setTimeout(() => URL.revokeObjectURL(l.href), 60000); toast('Clip saved to your downloads');
      } catch (x) { err.textContent = x.message; err.hidden = false; } btn.disabled = false;
    } }, icon('download'), 'Download MP4');
    b.append(h('p.dim', `Save footage from ${camName(id)} as an MP4 file, up to 3 hours.`), h('div.two', h('label.f', 'Start', a), h('label.f', 'End', z)), err, h('div.acts', btn));
  });
}

const HOUR = 36e5;
// Detections per hour of one day, stacked by type. Choosing an hour filters the list.
function activity(onHour) {
  const el = h('section.act', { 'aria-label': 'Detections per hour' });
  return { el, async load(day, cam, types, hour) {
    const from = new Date(day).setHours(0, 0, 0, 0), to = new Date(from).setDate(new Date(from).getDate() + 1);
    const rows = await api('GET', `/events/summary?from=${from}&to=${to}${cam ? `&camera=${cam}` : ''}`), kinds = Object.keys(TYPES).filter((t) => !types.size || types.has(t));
    const at = Array.from({ length: Math.round((to - from) / HOUR) }, (_, i) => kinds.map((k) => [k, rows.find((r) => r.slot === i && r.type === k)?.n || 0]).filter((x) => x[1]));
    const sum = (l) => l.reduce((n, x) => n + x[1], 0), max = Math.max(4, ...at.map(sum)), total = at.reduce((n, l) => n + sum(l), 0);
    el.replaceChildren(h('div.dh', h('h2.grow', `${fmt.day(from)}: ${total} ${total === 1 ? 'detection' : 'detections'}`), h('div.keys', kinds.map((k) => h('span', { data: { type: k } }, h('i.key'), TYPES[k], h('b.num', { style: 'color:var(--text)' }, rows.reduce((n, r) => n + (r.type === k ? r.n : 0), 0)))))),
      h('div.hours', { style: `grid-template-columns:repeat(${at.length},minmax(0,1fr))` }, at.map((l, i) => {
        const t = from + i * HOUR, name = `${fmt.hm(t)} to ${fmt.hm(t + HOUR)}`, text = l.map(([k, n]) => `${TYPES[k]} ${n}`).join(', ') || 'nothing detected';
        return h('button.hour', { style: `--i:${i}`, disabled: !l.length, 'aria-pressed': String(hour === t), 'aria-label': `${name}: ${text}`, onclick: () => onHour(hour === t ? null : t) },
          l.length > 0 && h('span.tip', h('b.num', name), l.map(([k, n]) => h('span', { data: { type: k } }, h('i.key', { style: 'animation:none;width:10px' }), TYPES[k], h('b.num', String(n))))),
          [...l].reverse().map(([k, n]) => h('i', { data: { type: k }, style: `height:${Math.max(3, n / max * 88)}px` })), i % 3 === 0 && h('small.num', fmt.hm(t).slice(0, 2)));
      })));
  } };
}

export function detectionsView(root, _, q) {
  const types = new Set((q.get('types') || '').split(',').filter((t) => TYPES[t])), cards = h('div.cards'), more = h('button', { hidden: true, onclick: () => load() }, 'Load more'), none = h('div');
  let items = [], loading = 0, hour = null, later;
  const cam = h('select', { 'aria-label': 'Camera', onchange: () => load(true) }, h('option', { value: '' }, 'All cameras'), state.cameras.map((c) => h('option', { value: c.id }, c.name))); cam.value = q.get('camera') || '';
  const date = h('input', { type: 'date', 'aria-label': 'Date', onchange: () => { hour = null; load(true); } });
  const chips = h('div.chips', Object.keys(TYPES).map((t) => { const b = h('button.chip', { data: { type: t }, 'aria-pressed': String(types.has(t)), onclick: () => { types.has(t) ? types.delete(t) : types.add(t); b.setAttribute('aria-pressed', types.has(t)); load(true); } }, icon(t), TYPES[t]); return b; }));
  const act = activity((t) => { hour = t; load(true); }), day = () => (date.value ? new Date(`${date.value}T00:00`) : new Date());
  const chart = () => act.load(day(), cam.value, types, hour).catch((e) => toast(e.message, true));
  root.append(h('div.bar', h('h1', 'Detections'), h('span.grow'), chips, cam, date), h('div.page', act.el, cards, none, h('div.acts', { style: 'justify-content:center;margin-top:28px' }, more)));
  const matches = (e) => (!cam.value || e.camera === Number(cam.value)) && (!types.size || e.labels.some((l) => types.has(l))) && (!date.value || fmt.input(e.start).startsWith(date.value)) && (!hour || (e.start >= hour && e.start < hour + HOUR));
  const card = (ev) => { const p = pic(ev), extra = ev.labels.length - 1; p.append(h('span.badge', { data: { type: ev.type } }, icon(ev.type), TYPES[ev.type])); if (ev.end) p.append(h('span.more.num', fmt.dur(ev.end - ev.start)));
    return h('button.card', { data: { type: ev.type }, 'aria-label': `${TYPES[ev.type]} at ${camName(ev.camera)}, ${fmt.full(ev.start)}`, title: extra > 0 ? ev.labels.map((l) => TYPES[l]).join(', ') : '', onclick: () => openClip(ev) }, p, h('span.row', h('b', camName(ev.camera)), h('span.num.dim', fmt.time(ev.start)))); };
  const paint = () => {
    const rows = []; let last;
    for (const ev of items) { const d = fmt.day(ev.start); if (d !== last) rows.push({ day: (last = d) }); rows.push(ev); }
    keyed(cards, rows, (x) => x.day || x.id, (x) => x.day || evSig(x) + camName(x.camera), (x) => (x.day ? h('h2.day', x.day) : card(x)));
    none.replaceChildren(...(items.length ? [] : [h('div.empty', h('h1', 'No detections found'), h('p', types.size || cam.value || date.value || hour ? 'Try another camera, date, hour or type.' : 'Movement in front of your cameras shows up here.'))]));
  };
  async function load(fresh) {
    const n = ++loading; if (fresh) { items = []; chart(); none.replaceChildren(); more.hidden = true; cards.replaceChildren(...Array.from({ length: 8 }, () => h('div.skel'))); }
    const p = new URLSearchParams({ limit: 48, types: [...types].join() }); if (items.length) p.set('before', items.at(-1).id); if (cam.value) p.set('camera', cam.value);
    if (hour) { p.set('from', hour); p.set('to', hour + HOUR); } else if (date.value) { const d = day(); p.set('from', +d); p.set('to', new Date(d).setDate(d.getDate() + 1)); }
    await attempt(async () => { const r = await api('GET', `/events?${p}`); if (n !== loading) return; if (fresh) cards.replaceChildren(); items.push(...r); more.hidden = r.length < 48; paint(); });
  }
  load(true);
  const gone = (e) => { items = items.filter((x) => x.id !== e.detail); paint(); chart(); }; addEventListener('event-removed', gone);
  const off = on('event', ({ event }) => { clearTimeout(later); later = setTimeout(() => !act.el.matches(':hover') && chart(), 2000); const i = items.findIndex((x) => x.id === event.id); if (i >= 0) items[i] = event; else if (matches(event)) items.unshift(event); else return; paint(); });
  return () => { clearTimeout(later); off(); removeEventListener('event-removed', gone); };
}

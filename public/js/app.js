import { api, bus, camera, connect, disconnect, loadCameras, on, state } from './api.js';
import { cycleTheme, fmt, h, icon, iconBtn, pic, still, toast, TYPES } from './ui.js';
import { cameraView, detectionsView, liveView } from './views-watch.js';
import { reviewView } from './view-review.js';
import { alarmsView } from './view-alarms.js';
import { camerasView, settingsView } from './views-manage.js';

const app = document.getElementById('app');
const ROUTES = [[/^\/live$/, liveView, 'live'], [/^\/camera\/(\d+)$/, cameraView, 'live'], [/^\/review$/, reviewView, 'review'], [/^\/alarms$/, alarmsView, 'alarms'], [/^\/detections$/, detectionsView, 'detections'], [/^\/cameras$/, camerasView, 'cameras'], [/^\/cameras\/(\d+)$/, camerasView, 'cameras'], [/^\/settings$/, settingsView, 'settings']];
let main, rail, cleanup, version, glide, sysbox, here;

function route() {
  if (!main) return;
  const [path, query] = (location.hash.slice(1) || '/live').split('?');
  const r = ROUTES.map(([re, v, n]) => [path.match(re), v, n]).find(([m]) => m);
  if (!r) { location.hash = '#/live'; return; }
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const cam = r[1] === cameraView && r[0][1], from = here; here = { cam, view: r[1] };
  const swap = () => {
    if (!main) return;
    cleanup?.(); cleanup = null; main.replaceChildren(); main.scrollTop = 0;
    rail.querySelectorAll('a').forEach((a) => (a.dataset.n === r[2] ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    place(); cleanup = r[1](main, r[0][1], new URLSearchParams(query));
  };
  if (!from || !document.startViewTransition || document.hidden || still()) return swap();
  // A camera grows out of its tile, and shrinks back into it.
  const tile = (id) => main.querySelector(`.tile[data-id="${id}"]`), mark = (e) => { if (e) e.style.viewTransitionName = 'camera'; return e; };
  const old = mark(cam ? tile(cam) : from.cam ? main.querySelector('.stage') : null);
  let next; const vt = document.startViewTransition(() => { if (old) old.style.viewTransitionName = ''; swap(); if (old && main) next = mark(cam ? main.querySelector('.stage') : tile(from.cam)); });
  vt.ready.catch(() => {}); vt.finished.finally(() => { if (next) next.style.viewTransitionName = ''; });
}
function place() {
  const a = rail?.querySelector('[aria-current]'); if (!a) return;
  Object.assign(glide.style, { width: `${a.offsetWidth}px`, height: `${a.offsetHeight}px`, transform: `translate(${a.offsetLeft}px, ${a.offsetTop}px)` });
}
addEventListener('resize', place);
async function paintSys() {
  if (!sysbox) return;
  const s = await api('GET', '/system').catch(() => null); if (!s) return;
  const n = state.cameras.length, up = state.cameras.filter((c) => c.status === 'online').length, d = s.disk;
  sysbox.replaceChildren(...[h('div.row', h('span.state', h(`span.dot.${up === n ? 'online' : 'offline'}`), n ? `${up} of ${n} online` : 'No cameras')), h('div.meter', h('i', { style: `width:${(d.total - d.free) / d.total * 100}%` })), h('div.row.dim.num', h('span', `${fmt.bytes(d.free)} free`), h('span', `of ${fmt.bytes(d.total)}`)), n > 0 && state.cameras.every((c) => c.plan.mode === 'never') && h('div.row.dim', 'Recording is off')].filter(Boolean));
}
setInterval(paintSys, 60000); on('cameras', () => { clearTimeout(paintSys.t); paintSys.t = setTimeout(paintSys, 800); }); on('status', () => { clearTimeout(paintSys.t); paintSys.t = setTimeout(paintSys, 800); });

async function start() {
  await loadCameras();
  main = h('main');
  const link = (n, i, t) => h('a', { href: `#/${n}`, data: { n }, title: t, 'aria-label': t }, icon(i), h('span', t));
  glide = h('span.glide', { 'aria-hidden': 'true' }); sysbox = h('div.sysbox'); here = null;
  rail = h('nav.rail', { 'aria-label': 'Main' }, glide, h('div.brand', h('img', { src: '/icon.svg', alt: '' }), h('span', 'Lookout')), link('live', 'live', 'Live'), link('review', 'review', 'Playback'), link('detections', 'detections', 'Detections'), state.user.role === 'admin' && link('alarms', 'alarm', 'Alarms'), link('cameras', 'camera', 'Devices'), link('settings', 'settings', 'Settings'), h('span.grow'), sysbox,
    h('div.me', h('span.ava', { 'aria-hidden': 'true' }, state.user.username[0]), h('span.who.grow', state.user.username), iconBtn('theme', 'Light or dark', cycleTheme), iconBtn('logout', 'Sign out', async () => { await api('POST', '/logout').catch(() => {}); signOut(); })));
  app.replaceChildren(h('div.shell', rail, main));
  connect(); route();
  document.fonts?.ready.then(place); badge(); paintSys();
}
function badge() {
  if (state.user?.role !== 'admin') return;
  api('GET', '/update').then((u) => { const a = rail.querySelector('[data-n=settings]'); a.classList.toggle('new', u.available); a.title = u.available ? `Settings: version ${u.latest} is available` : 'Settings'; a.setAttribute('aria-label', a.title); }, () => {});
}
on('update', badge);
function signOut() { cleanup?.(); cleanup = main = sysbox = null; state.user = null; disconnect(); document.querySelectorAll('dialog').forEach((d) => d.close()); gate(false); }

function gate(setup) {
  const u = h('input', { autocomplete: 'username', required: true, autofocus: true }), p = h('input', { type: 'password', autocomplete: setup ? 'new-password' : 'current-password', required: true, minLength: setup ? 8 : 0 }), err = h('p.err', { hidden: true }), btn = h('button.primary', { type: 'submit' }, setup ? 'Create account' : 'Sign in');
  app.replaceChildren(h('div.auth', h('form', { onsubmit: async (e) => { e.preventDefault(); err.hidden = true; btn.disabled = true; try { state.user = (await api('POST', setup ? '/setup' : '/login', { username: u.value, password: p.value })).user; await start(); } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; } } },
    h('img', { src: '/icon.svg', alt: '' }), h('h1', setup ? 'Create your administrator account' : 'Sign in to Lookout'), h('label.f', 'Username', u), h('label.f', 'Password', p, setup && h('small', 'At least 8 characters')), err, btn), lens()));
  u.focus();
}

// The eye on the sign-in page follows the pointer.
function lens() {
  const box = h('div.lens', { 'aria-hidden': 'true' });
  box.innerHTML = '<svg viewBox="0 0 800 800" preserveAspectRatio="xMidYMid slice"><path d="M-40 400C90 190 240 90 400 90s310 100 440 310C710 610 560 710 400 710S90 610-40 400z" fill="#123229"/><path d="M40 400c105-160 225-236 360-236s255 76 360 236c-105 160-225 236-360 236S145 560 40 400z" fill="#e9f2ee"/><path d="M40 400c105-160 225-236 360-236s255 76 360 236c-60-92-190-172-360-172S100 308 40 400z" fill="#c3d6cd"/><g class="iris"><circle cx="400" cy="400" r="168" fill="#0f8a66"/><circle cx="400" cy="400" r="150" fill="#1fc391"/><path d="M250 400a150 150 0 0 0 300 0c0 62-67 104-150 104s-150-42-150-104z" fill="#5fe0b8"/><path d="M250 400a150 150 0 0 1 300 0c0-66-67-110-150-110s-150 44-150 110z" fill="#12a378"/><circle cx="400" cy="400" r="78" fill="#07110d"/><circle cx="440" cy="354" r="26" fill="#fff"/><circle cx="366" cy="442" r="11" fill="#fff" opacity=".55"/></g></svg>';
  const iris = box.querySelector('.iris');
  const look = (e) => { if (!box.isConnected) return removeEventListener('pointermove', look); const r = box.getBoundingClientRect(), x = (e.clientX - r.left - r.width / 2) / innerWidth, y = (e.clientY - r.top - r.height / 2) / innerHeight; iris.style.transform = `translate(${x * 130}px, ${y * 70}px)`; };
  setTimeout(() => addEventListener('pointermove', look)); return box;
}

addEventListener('hashchange', route);
bus.addEventListener('signedout', () => state.user && signOut());
let down;
on('link', async (up) => {
  // After an update the server has new pages; an open tab has to load them.
  if (up) { const s = await api('GET', '/session').catch(() => null); if (s?.version) { if (version && s.version !== version) return location.reload(); version = s.version; } }
  if (!up && state.user) { down = true; toast('Connection to the server lost. Trying again…', true); } else if (down) { down = false; toast('Connected again'); } });
on('alarm', (a) => {
  const what = `${TYPES[a.detection]} at ${a.cameraName}`, go = () => { location.hash = `#/camera/${a.camera}?t=${a.start - 3000}`; };
  if (!document.hidden && here?.view === liveView) return; // the picture itself already shows it
  if (!document.hidden) return toast([h('b', a.name), h('div.dim', what)], false, go, pic({ id: a.event, type: a.detection, thumb: true, score: a.start % 1000 }));
  if (localStorage.getItem('notify') !== '1' || window.Notification?.permission !== 'granted') return;
  const n = new Notification(a.name, { body: what, tag: `ev${a.event}`, icon: `/api/events/${a.event}/thumb.jpg` });
  n.onclick = () => { focus(); go(); n.close(); };
});

try { const s = await api('GET', '/session'); state.user = s.user; if (s.user) await start(); else gate(s.setup); } catch (e) { app.replaceChildren(h('div.empty', h('h1', 'Lookout is not reachable'), h('p', e.message), h('button', { onclick: () => location.reload() }, 'Try again'))); }

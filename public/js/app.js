import { api, bus, camera, connect, disconnect, loadCameras, on, state } from './api.js';
import { h, icon, toast, TYPES } from './ui.js';
import { cameraView, detectionsView, liveView } from './views-watch.js';
import { cameraSettings, camerasView, settingsView } from './views-manage.js';

const app = document.getElementById('app');
const ROUTES = [[/^\/live$/, liveView, 'live'], [/^\/camera\/(\d+)$/, cameraView, 'live'], [/^\/detections$/, detectionsView, 'detections'], [/^\/cameras$/, camerasView, 'cameras'], [/^\/cameras\/(\d+)$/, cameraSettings, 'cameras'], [/^\/settings$/, settingsView, 'settings']];
let main, rail, cleanup, version;

function route() {
  if (!main) return;
  const [path, query] = (location.hash.slice(1) || '/live').split('?');
  const r = ROUTES.map(([re, v, n]) => [path.match(re), v, n]).find(([m]) => m);
  if (!r) { location.hash = '#/live'; return; }
  document.querySelectorAll('dialog').forEach((d) => d.close());
  cleanup?.(); main.replaceChildren(); main.scrollTop = 0;
  rail.querySelectorAll('a').forEach((a) => (a.dataset.n === r[2] ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  cleanup = r[1](main, r[0][1], new URLSearchParams(query));
}
const cycleTheme = () => { const dark = getComputedStyle(document.documentElement).colorScheme === 'dark', t = dark ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); dispatchEvent(new Event('resize')); };

async function start() {
  await loadCameras();
  main = h('main');
  const link = (n, i, t) => h('a', { href: `#/${n}`, data: { n }, title: t, 'aria-label': t }, icon(i), h('span', t));
  rail = h('nav.rail', { 'aria-label': 'Main' }, h('div.brand', h('img', { src: '/icon.svg', alt: '' }), h('span', 'Lookout')), link('live', 'live', 'Live'), link('detections', 'detections', 'Detections'), link('cameras', 'camera', 'Cameras'), link('settings', 'settings', 'Settings'), h('span.grow'),
    h('button.deskonly', { onclick: cycleTheme, title: 'Light or dark', 'aria-label': 'Light or dark' }, icon('theme'), h('span', 'Light or dark')),
    h('button', { title: 'Sign out', 'aria-label': 'Sign out', onclick: async () => { await api('POST', '/logout').catch(() => {}); signOut(); } }, icon('logout'), h('span', `Sign out ${state.user.username}`)));
  app.replaceChildren(h('div.shell', rail, main));
  connect(); route();
  badge();
}
function badge() {
  if (state.user?.role !== 'admin') return;
  api('GET', '/update').then((u) => { const a = rail.querySelector('[data-n=settings]'); a.classList.toggle('new', u.available); a.title = u.available ? `Settings: version ${u.latest} is available` : 'Settings'; a.setAttribute('aria-label', a.title); }, () => {});
}
on('update', badge);
function signOut() { cleanup?.(); cleanup = main = null; state.user = null; disconnect(); document.querySelectorAll('dialog').forEach((d) => d.close()); gate(false); }

function gate(setup) {
  const u = h('input', { autocomplete: 'username', required: true, autofocus: true }), p = h('input', { type: 'password', autocomplete: setup ? 'new-password' : 'current-password', required: true, minLength: setup ? 8 : 0 }), err = h('p.err', { hidden: true }), btn = h('button.primary', { type: 'submit' }, setup ? 'Create account' : 'Sign in');
  app.replaceChildren(h('div.auth', h('form', { onsubmit: async (e) => { e.preventDefault(); err.hidden = true; btn.disabled = true; try { state.user = (await api('POST', setup ? '/setup' : '/login', { username: u.value, password: p.value })).user; await start(); } catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; } } },
    h('img', { src: '/icon.svg', alt: '' }), h('h1', setup ? 'Create your administrator account' : 'Sign in to Lookout'), h('label.f', 'Username', u), h('label.f', 'Password', p, setup && h('small', 'At least 8 characters')), err, btn)));
  u.focus();
}

addEventListener('hashchange', route);
bus.addEventListener('signedout', () => state.user && signOut());
let down;
on('link', async (up) => {
  // After an update the server has new pages; an open tab has to load them.
  if (up) { const s = await api('GET', '/session').catch(() => null); if (s?.version) { if (version && s.version !== version) return location.reload(); version = s.version; } }
  if (!up && state.user) { down = true; toast('Connection to the server lost. Trying again…', true); } else if (down) { down = false; toast('Connected again'); } });
const told = new Set();
on('event', ({ event: e }) => {
  if (localStorage.getItem('notify') !== '1' || !document.hidden || e.type === 'motion' || told.has(`${e.id}${e.type}`) || window.Notification?.permission !== 'granted') return;
  told.add(`${e.id}${e.type}`);
  const n = new Notification(`${TYPES[e.type]} at ${camera(e.camera)?.name || 'camera'}`, { tag: `ev${e.id}`, icon: `/api/events/${e.id}/thumb.jpg` });
  n.onclick = () => { focus(); location.hash = `#/camera/${e.camera}?t=${e.start - 3000}`; n.close(); };
});

try { const s = await api('GET', '/session'); state.user = s.user; if (s.user) await start(); else gate(s.setup); } catch (e) { app.replaceChildren(h('div.empty', h('h1', 'Lookout is not reachable'), h('p', e.message), h('button', { onclick: () => location.reload() }, 'Try again'))); }

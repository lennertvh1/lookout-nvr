// Camera management and settings.
import { api, camera, isAdmin, loadCameras, on, state } from './api.js';
import { attempt, confirmBox, dialog, fmt, h, icon, iconBtn, toast, TYPES } from './ui.js';
import { emptyState } from './views-watch.js';

const STATUS = { connecting: 'Connecting', offline: 'Offline', disabled: 'Turned off', online: 'Online' };
const MODES = { always: 'Always', events: 'Detections only', never: 'Never' };
const stateTag = (c) => h('span.state', h(`span.dot.${c.status}`), STATUS[c.status]);
const f = (label, input, hint) => h('label.f', label, input, hint && h('small', hint));
const check = (label, checked, props) => { const i = h('input', { type: 'checkbox', checked, ...props }); return { el: h('label.c', i, label), i }; };
const typeChecks = (sel) => { const m = Object.entries(TYPES).map(([k, t]) => [k, check(t, sel.includes(k))]); return { els: m.map(([, c]) => c.el), get: () => m.filter(([, c]) => c.i.checked).map(([k]) => k) }; };
const codec = (i) => (i ? `${i.width}×${i.height} ${i.codec === 'hevc' ? 'H.265' : i.codec === 'h264' ? 'H.264' : i.codec.toUpperCase()}` : 'Unknown format');

export function camerasView(root, _, q) {
  const list = h('div.list');
  const paint = () => {
    if (!state.cameras.length) { list.className = ''; return list.replaceChildren(emptyState()); }
    list.className = 'list';
    list.replaceChildren(...state.cameras.map((c) => h(isAdmin() ? 'a.item' : 'div.item', isAdmin() ? { href: `#/cameras/${c.id}` } : {},
      h('span.pic', c.status === 'online' && h('img', { src: `/api/cameras/${c.id}/snapshot.jpg?${Date.now()}`, alt: '', onerror: (e) => e.target.remove() })), h('span.grow', h('b', c.name), h('div', stateTag(c)), c.status === 'offline' && c.error && h('div.dim', c.error)),
      h('span.facts', h('div', codec(c.info)), h('div.dim.num', c.info?.fps ? `${c.info.fps} fps, ${(c.bitrate / 1e6).toFixed(1)} Mbit/s` : '')), h('span.facts', h('div', `Record: ${MODES[c.config.recording].toLowerCase()}`), h('div.dim', `Keep ${c.config.retentionDays} days`)))));
  };
  root.append(h('div.bar', h('h1.grow', 'Cameras'), isAdmin() && h('button.primary', { onclick: addDialog }, icon('plus'), 'Add camera')), h('div.page', list));
  paint();
  if (q.has('add') && isAdmin()) { history.replaceState(null, '', '#/cameras'); addDialog(); }
  const t = setInterval(() => loadCameras().catch(() => {}), 10000), off = [on('cameras', paint), on('status', paint)];
  return () => { clearInterval(t); off.forEach((x) => x()); };
}

function addDialog() {
  dialog('Add camera', (b, close) => {
    const tabs = h('div.tabs', { role: 'tablist' }), pane = h('div.form'); b.append(tabs, pane);
    const add = async (o) => { const c = await api('POST', '/cameras', o); await loadCameras(); toast(`${o.name} added`); close(); location.hash = `#/cameras/${c.id}`; };
    const T = {
      'Find on network'() {
        const out = h('div.form', h('p.dim', 'Searching for cameras…'));
        const user = h('input', { autocomplete: 'off' }), pass = h('input', { type: 'password', autocomplete: 'new-password' }), addr = h('input', { placeholder: '192.168.1.50' });
        const ask = h('div.form', { hidden: true }), res = h('div.form');
        const connect = h('button.primary', { onclick: () => attempt(async () => {
          res.replaceChildren(h('p.dim', 'Asking the camera for its streams…'));
          try {
            const r = await api('POST', '/onvif/streams', { address: addr.value, username: user.value, password: pass.value }), s = r.streams;
            const opt = (n) => s.map((x, i) => h('option', { value: x.url, selected: i === n }, `${x.width}×${x.height} ${x.encoding}`)), name = h('input', { value: 'Camera' });
            const main = h('select', opt(0)), sub = h('select', h('option', { value: '' }, 'None'), opt(s.length > 1 ? s.length - 1 : -1));
            const save = h('button.primary', { onclick: () => attempt(() => add({ name: name.value, main: main.value, sub: sub.value, onvif: r.onvif }), save) }, 'Add camera');
            res.replaceChildren(f('Name', name), h('div.two', f('Recording stream', main), f('Preview stream', sub)), h('div.acts', save));
          } catch (e) { res.replaceChildren(h('p.err', e.message)); }
        }, connect) }, 'Connect');
        ask.append(f('Address', addr), h('div.two', f('Camera username', user), f('Camera password', pass)), h('div.acts', connect), res);
        api('GET', '/discover').then((r) => { out.replaceChildren(...(r.length ? [h('div.list', r.map((d) => h('div.item', h('span.grow', h('b', d.name), h('div.dim', d.address)), d.added ? h('span.dim', 'Added') : h('button', { onclick: () => { addr.value = d.url; ask.hidden = false; user.focus(); } }, 'Select'))))] : [h('p.dim', 'No cameras answered. Check that ONVIF is turned on in the camera, or enter the address yourself.')])); ask.hidden = r.length > 0; }, (e) => { out.replaceChildren(h('p.err', e.message)); ask.hidden = false; });
        return [out, ask];
      },
      'Stream address'() {
        const name = h('input', { placeholder: 'Front door' }), main = h('input', { placeholder: 'rtsp://user:password@192.168.1.50:554/stream1', spellcheck: false }), sub = h('input', { placeholder: 'rtsp://user:password@192.168.1.50:554/stream2', spellcheck: false }), res = h('div');
        const test = h('button', { onclick: () => attempt(async () => { res.replaceChildren(h('p.dim', 'Connecting…')); try { const i = await api('POST', '/cameras/test', { url: main.value }); res.replaceChildren(h('p', `Works: ${codec(i)}, ${i.fps} fps, ${i.audio ? 'with sound' : 'no sound'}`)); } catch (e) { res.replaceChildren(h('p.err', e.message)); } }, test) }, 'Test connection');
        const save = h('button.primary', { onclick: () => attempt(() => add({ name: name.value, main: main.value, sub: sub.value }), save) }, 'Add camera');
        return [f('Name', name), f('Recording stream', main, 'The full quality stream. UniFi cameras: turn on RTSPS in Protect and paste that address.'), f('Preview stream (optional)', sub, 'A low resolution stream. Makes the live grid and detection much lighter.'), res, h('div.acts', save, test)];
      },
      'Demo camera': () => [h('p.dim', 'Drawn scenes that behave like real cameras, to try out recording and detections.'), h('div.list', [['driveway', 'Driveway', 'A car and a person pass by'], ['front-door', 'Front door', 'A parcel is delivered'], ['garden', 'Garden', 'A cat at night']].map(([k, n, d]) => { const x = h('button', { onclick: () => attempt(() => add({ name: n, main: `demo:${k}`, sub: '' }), x) }, 'Add'); return h('div.item', h('span.grow', h('b', n), h('div.dim', d)), x); }))],
    };
    const open = (k) => { [...tabs.children].forEach((t) => t.setAttribute('aria-selected', t.textContent === k)); pane.replaceChildren(...T[k]()); };
    tabs.append(...Object.keys(T).map((k) => h('button', { role: 'tab', onclick: () => open(k) }, k)));
    open('Find on network');
  });
}

const KINDS = { include: 'Detect here', exclude: 'Ignore here', privacy: 'Privacy: black out' };
const FILL = { include: 'rgba(91,157,255,.28)', exclude: 'rgba(245,168,58,.28)', privacy: 'rgba(0,0,0,.85)' }, STROKE = { include: '#5b9dff', exclude: '#f5a83a', privacy: '#fff' };
function zoneEditor(cam, zones) {
  for (const z of zones) z.kind ||= 'include';
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 1000 1000'); svg.setAttribute('preserveAspectRatio', 'none');
  const box = h('div.zone', { style: cam.info ? `aspect-ratio:${cam.info.width}/${cam.info.height}` : '' }, cam.status === 'online' && h('img', { src: `/api/cameras/${cam.id}/snapshot.jpg?${Date.now()}`, alt: `Current picture of ${cam.name}` }), svg), list = h('div.form'), hint = h('p.hint');
  let draft = null, drag = null;
  const pos = (e) => { const r = svg.getBoundingClientRect(), k = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4; return [k((e.clientX - r.left) / r.width), k((e.clientY - r.top) / r.height)]; };
  const n = (tag, a) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); svg.append(e); return e; };
  const paint = () => {
    svg.replaceChildren(); box.classList.toggle('draw', !!draft); const r = cam.info ? cam.info.width / cam.info.height : 16 / 9;
    for (const z of [...zones, draft].filter(Boolean)) {
      n(z === draft ? 'polyline' : 'polygon', { points: z.points.map((p) => `${p[0] * 1000},${p[1] * 1000}`).join(' '), fill: z === draft ? 'none' : FILL[z.kind], stroke: STROKE[z.kind], 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke' });
      z.points.forEach((p) => { const e = n('ellipse', { cx: p[0] * 1000, cy: p[1] * 1000, rx: 9, ry: 9 * r, fill: '#fff', stroke: '#1d6fe0', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', style: draft ? '' : 'cursor:move' }); if (!draft) e.addEventListener('pointerdown', (ev) => { drag = p; svg.setPointerCapture(ev.pointerId); ev.stopPropagation(); }); });
    }
    hint.textContent = draft ? `Click in the picture to place corners (${draft.points.length} placed, at least 3).` : [zones.some((z) => z.kind === 'include') ? 'Only movement inside a “Detect here” zone counts.' : 'Movement anywhere counts, except in “Ignore here” zones.', zones.length ? 'Drag a corner to adjust.' : '', zones.some((z) => z.kind === 'privacy') ? 'Privacy zones are black in live video and in new recordings. Earlier recordings do not change. The video has to be converted for this, which uses much more processor time.' : ''].join(' ');
    list.replaceChildren(...zones.map((z, i) => h('div.acts', h('input.grow', { value: z.name, 'aria-label': 'Zone name', oninput: (e) => { z.name = e.target.value; } }), (() => { const k = h('select', { 'aria-label': `Kind of zone for ${z.name}`, onchange: () => { z.kind = k.value; paint(); } }, Object.entries(KINDS).map(([v, t]) => h('option', { value: v }, t))); k.value = z.kind; return k; })(), h('button.danger', { type: 'button', onclick: () => { zones.splice(i, 1); paint(); } }, 'Remove'))),
      h('div.acts', draft ? [h('button.primary', { type: 'button', disabled: draft.points.length < 3, onclick: () => { zones.push(draft); draft = null; paint(); } }, 'Finish zone'), h('button', { type: 'button', onclick: () => { draft = null; paint(); } }, 'Cancel')] : h('button', { type: 'button', onclick: () => { draft = { name: `Zone ${zones.length + 1}`, kind: 'include', points: [] }; paint(); } }, icon('plus'), 'Draw zone')));
  };
  svg.addEventListener('pointerdown', (e) => { if (draft && draft.points.length < 40) { draft.points.push(pos(e)); paint(); } });
  svg.addEventListener('pointermove', (e) => { if (drag) { [drag[0], drag[1]] = pos(e); paint(); } }); svg.addEventListener('pointerup', () => { drag = null; });
  paint();
  return h('div.form', box, hint, list);
}

export function cameraSettings(root, id) {
  const c = camera(id);
  if (!c || !isAdmin()) { root.append(h('div.empty', h('h1', 'Camera not found'), h('a.btn', { href: '#/cameras' }, 'Back to cameras'))); return; }
  const g = c.config, zones = structuredClone(g.zones), err = h('p.err', { hidden: true }), st = h('span');
  const name = h('input', { value: c.name }), main = h('input', { value: c.main, spellcheck: false }), sub = h('input', { value: c.sub, spellcheck: false }), onvif = h('input', { value: c.onvif, spellcheck: false, placeholder: 'http://user:password@192.168.1.50/onvif/device_service' });
  const en = check('Camera is turned on', g.enabled), au = check('Record sound', g.audio), tr = check('Convert to H.264', g.transcode);
  const mode = h('select', Object.entries(MODES).map(([k, t]) => h('option', { value: k, selected: k === g.recording }, t))), keep = h('input', { type: 'number', min: 1, max: 3650, value: g.retentionDays });
  const val = h('span.num', String(g.sensitivity)), sens = h('input', { type: 'range', min: 1, max: 100, value: g.sensitivity, oninput: () => { val.textContent = sens.value; } }), types = typeChecks(g.detections);
  const save = h('button.primary', { onclick: async () => {
    err.hidden = true; save.disabled = true;
    try { await api('PUT', `/cameras/${id}`, { name: name.value, main: main.value, sub: sub.value, onvif: onvif.value.trim(), config: { enabled: en.i.checked, audio: au.i.checked, transcode: tr.i.checked, recording: mode.value, retentionDays: Number(keep.value), sensitivity: Number(sens.value), detections: types.get(), zones } }); await loadCameras(); toast('Camera saved'); } catch (e) { err.textContent = e.message; err.hidden = false; }
    save.disabled = false;
  } }, 'Save changes');
  const paint = () => { const k = camera(id); if (k) st.replaceChildren(stateTag(k), k.status === 'offline' && k.error ? h('span.dim', ` ${k.error}`) : ''); }; paint();
  root.append(h('div.bar', h('a.btn.icon', { href: '#/cameras', title: 'Back to cameras', 'aria-label': 'Back to cameras' }, icon('back')), h('h1', c.name), st, h('span.grow'), h('a.btn', { href: `#/camera/${id}` }, 'View'), save), h('div.page', err,
    h('section.sect', h('h2', 'General'), f('Name', name), en.el),
    h('section.sect', h('h2', 'Streams'), f('Recording stream', main), f('Preview stream', sub, c.subFailed ? 'This stream did not answer, so the recording stream is used instead.' : 'Optional low resolution stream for the live grid and detection.'), f('ONVIF address', onvif, c.ptz ? 'Connected. This camera can be moved from its live view.' : c.ptzError || 'Optional. Lets you pan, tilt and zoom cameras that have a motor.'), au.el, h('div', tr.el, h('p.hint', 'Turn this on if live video stays black in your browser. It uses much more processor time.'))),
    h('section.sect', h('h2', 'Recording'), h('div.two', f('Record', mode), f('Keep for (days)', keep, 'Older footage is removed sooner when the disk is full.'))),
    h('section.sect', h('h2', 'Detections'), h('div.acts', { style: 'gap:6px 22px' }, types.els), h('label.f', h('span', 'Motion sensitivity ', val), sens, h('small', 'Lower this if rain, shadows or trees cause detections.'))),
    h('section.sect', h('h2', 'Zones'), zoneEditor(c, zones)),
    h('section.sect', h('h2', 'Remove camera'), h('p.dim', 'Deletes this camera with all its recordings and detections.'), h('div.acts', h('button.danger', { onclick: async () => { if (await confirmBox(`Remove ${c.name}?`, 'All recordings and detections of this camera are deleted for good.', 'Remove camera')) attempt(async () => { await api('DELETE', `/cameras/${id}`); await loadCameras(); location.hash = '#/cameras'; }); } }, 'Remove camera')))));
  return on('status', paint);
}

export function settingsView(root) {
  const page = h('div.page'); root.append(h('div.bar', h('h1', 'Settings')), page);
  const sys = h('section.sect', h('h2', 'Storage')), rest = h('div'); page.append(sys, rest);
  const paintSys = async () => {
    const s = await api('GET', '/system'), d = s.disk, other = d.total - d.free - d.recordings;
    const stat = (k, v) => h('div', h('span.dim', k), h('b.num', v));
    sys.replaceChildren(h('h2', 'Storage'), h('div.meter', { role: 'img', 'aria-label': `Recordings use ${fmt.bytes(d.recordings)} of ${fmt.bytes(d.total)}` }, h('i', { style: `width:${d.recordings / d.total * 100}%` }), h('i', { style: `width:${Math.max(0, other) / d.total * 100}%` })),
      h('div.stats', stat('Recordings', fmt.bytes(d.recordings)), stat('Free', fmt.bytes(d.free)), stat('Disk size', fmt.bytes(d.total)), stat('Oldest footage', s.oldest ? fmt.full(s.oldest) : 'None')),
      h('div.stats', stat('Processor load', `${Math.min(100, Math.round(s.load * 100))}%`), stat('Detections in 24 hours', s.eventsToday), stat('Object recognition', s.detector.ready ? (s.detector.avgMs ? `On, ${Math.round(s.detector.avgMs)} ms` : 'On') : 'Off')), s.detector.ready ? '' : h('p.hint', s.detector.reason));
  };
  attempt(paintSys); const t = setInterval(() => paintSys().catch(() => {}), 10000);
  const account = () => { const a = h('input', { type: 'password', autocomplete: 'current-password' }), n = h('input', { type: 'password', autocomplete: 'new-password' }); const b = h('button', { onclick: () => attempt(async () => { await api('POST', '/password', { current: a.value, password: n.value }); a.value = n.value = ''; toast('Password changed'); }, b) }, 'Change password');
    const note = h('button', { onclick: async () => { if (!('Notification' in window) || !isSecureContext) return toast('Browser notifications need an https:// address', true); const p = await Notification.requestPermission(); if (p === 'granted') { localStorage.setItem('notify', localStorage.getItem('notify') === '1' ? '0' : '1'); label(); } else toast('Notifications are blocked in your browser settings', true); } }), label = () => { note.textContent = localStorage.getItem('notify') === '1' ? 'Turn off notifications here' : 'Turn on notifications here'; }; label();
    return [h('section.sect', h('h2', 'This browser'), h('p.dim', 'Shows alarms as a notification while Lookout is open in a background tab. Choose what counts under Alarms.'), h('div.acts', note)), h('section.sect', h('h2', 'Your password'), h('div.two', f('Current password', a), f('New password', n, 'At least 8 characters')), h('div.acts', b))]; };
  if (isAdmin()) attempt(async () => {
    const [s, users, up] = await Promise.all([api('GET', '/settings'), api('GET', '/users'), api('GET', '/update')]);
    const max = h('input', { type: 'number', min: 0, value: s.maxStorageGB }), free = h('input', { type: 'number', min: 1, max: 90, value: s.minFreePercent });
    const b1 = h('button.primary', { onclick: () => attempt(async () => { await api('PUT', '/settings', { maxStorageGB: Number(max.value), minFreePercent: Number(free.value) }); toast('Storage limits saved'); paintSys(); }, b1) }, 'Save limits');
    const ul = h('div.list'), paintU = (l) => ul.replaceChildren(...l.map((u) => h('div.item', h('span.grow', h('b', u.username), h('div.dim', u.role === 'admin' ? 'Administrator' : 'Viewer')), u.id !== state.user.id && h('button.danger', { onclick: async () => { if (await confirmBox(`Remove ${u.username}?`, 'This person is signed out and can no longer open Lookout.', 'Remove user')) attempt(async () => { await api('DELETE', `/users/${u.id}`); paintU(await api('GET', '/users')); }); } }, 'Remove')))); paintU(users);
    const addU = h('button', { onclick: () => dialog('Add user', (b, close) => { const n = h('input', { autocomplete: 'off' }), p = h('input', { type: 'password', autocomplete: 'new-password' }), r = h('select', h('option', { value: 'viewer' }, 'Viewer: can watch and play back'), h('option', { value: 'admin' }, 'Administrator: can change everything')); const go = h('button.primary', { onclick: () => attempt(async () => { await api('POST', '/users', { username: n.value, password: p.value, role: r.value }); paintU(await api('GET', '/users')); close(); }, go) }, 'Add user'); b.append(f('Username', n), f('Password', p, 'At least 8 characters'), f('Role', r), h('div.acts', go)); }) }, icon('plus'), 'Add user');
    const upd = h('div.form'), auto = check('Check for updates automatically', s.checkUpdates, { onchange: () => attempt(async () => { await api('PUT', '/settings', { checkUpdates: auto.i.checked }); toast(auto.i.checked ? 'Lookout checks twice a day' : 'Automatic checks are off'); }) });
    const paintUp = (u) => upd.replaceChildren(...[
      h('div.stats', h('div', h('span.dim', 'Installed'), h('b.num', u.version)), h('div', h('span.dim', 'Newest'), h('b.num', u.latest || 'Unknown')), h('div', h('span.dim', 'Last checked'), h('b.num', u.checked ? fmt.full(u.checked) : 'Not yet'))),
      u.available && h('p', h('b', `Version ${u.latest} is ready to install. `), 'Update the app in MajaOS, or run “docker compose pull” and “docker compose up -d”. Recordings and settings are kept.'),
      u.available && u.notes && h('div.notes', u.notes),
      !u.available && u.latest && !u.error && h('p.dim', 'You have the newest version.'),
      u.error && h('p.err', u.error)].filter(Boolean),
      h('div.acts', chk, u.available && h('a.btn', { href: u.url, target: '_blank', rel: 'noopener' }, 'View on GitHub')));
    const chk = h('button', { onclick: () => attempt(async () => paintUp(await api('POST', '/update/check')), chk) }, 'Check now');
    paintUp(up);
    rest.append(h('section.sect', h('h2', 'Updates'), upd, auto.el), h('section.sect', h('h2', 'Storage limits'), h('div.two', f('Most space for recordings (GB)', max, '0 means no fixed limit'), f('Always keep free (%)', free, 'The oldest footage is removed first')), h('div.acts', b1)),
      h('section.sect', h('h2', 'Users'), ul, h('div.acts', addU)), ...account());
  }); else rest.append(...account());
  return () => clearInterval(t);
}

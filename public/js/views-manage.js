// Camera management and settings.
import { api, bus, camera, isAdmin, loadCameras, on, state } from './api.js';
import { attempt, confirmBox, dialog, fmt, h, icon, iconBtn, cycleTheme, say, toast, TYPES } from './ui.js';
import { LivePlayer } from './player.js';
import { emptyState } from './views-watch.js';

const STATUS = { connecting: 'Connecting', offline: 'Offline', disabled: 'Turned off', online: 'Online' };
const MODES = { always: 'All the time', events: 'Only around detections', never: 'Never' };
const FOREVER = 36500, DAYS = [1, 2, 3, 7, 14, 30, 60, 90, 180, 365, FOREVER];
const span = (d) => (d >= FOREVER ? 'Until the disk is full' : d === 365 ? '1 year' : `${d} ${d === 1 ? 'day' : 'days'}`);
// A list of usual periods, with a field for any other number of days. `extra` is [value, text] of a choice on top.
const daysSelect = (value, extra) => {
  const other = h('input', { type: 'number', min: 1, max: 3650, value: value > 0 && value < FOREVER ? value : 30, hidden: true, 'aria-label': 'Number of days' });
  const usual = !value || DAYS.includes(value) ? DAYS : [...DAYS, value].sort((a, b) => a - b);
  const sel = h('select', { onchange: () => { other.hidden = sel.value !== 'other'; if (!other.hidden) other.focus(); } }, extra && h('option', { value: '', selected: !value }, extra), usual.map((d) => h('option', { value: d, selected: d === value }, span(d))), h('option', { value: 'other' }, 'Other number of days…'));
  return { el: h('span.days', sel, other), get: () => (sel.value === 'other' ? Number(other.value) : sel.value === '' ? null : Number(sel.value)) };
};
// Asks first when a shorter period removes things that are stored now.
const mayRemove = async (path, body) => {
  const r = await api('POST', path, body);
  if (r.bytes < 1e6 && !r.detections) return true;
  const what = [r.bytes >= 1e6 && `${fmt.bytes(r.bytes)} of recordings`, r.detections && `${r.detections} ${r.detections === 1 ? 'detection' : 'detections'}`].filter(Boolean).join(' and ');
  return confirmBox('Remove older footage?', `${what} ${r.detections === 1 && r.bytes < 1e6 ? 'is' : 'are'} older than the new period and will be deleted for good.`, 'Save and delete');
};
const stateTag = (c) => h('span.state', h(`span.dot.${c.status}`), STATUS[c.status]);
const f = (label, input, hint) => h('label.f', label, input, hint && h('small', hint));
const check = (label, checked, props) => { const i = h('input', { type: 'checkbox', checked, ...props }); return { el: h('label.c.sw', i, label), i }; };
const typeChecks = (sel) => { const m = Object.entries(TYPES).map(([k, t]) => { const c = check(t, sel.includes(k)); c.el.append(h('span.key', { data: { type: k } })); return [k, c]; }); return { els: m.map(([, c]) => c.el), get: () => m.filter(([, c]) => c.i.checked).map(([k]) => k) }; };
const codec = (i) => (i ? `${i.width}×${i.height} ${i.codec === 'hevc' ? 'H.265' : i.codec === 'h264' ? 'H.264' : i.codec.toUpperCase()}` : 'Unknown format');

const host = (u) => { try { return new URL(u.replace(/^\w+:/, 'http:')).hostname; } catch { return ''; } };
const address = (c) => (c.main?.startsWith('demo:') ? 'Demo camera' : host(c.main || ''));
const ago = (t) => { const m = Math.floor((Date.now() - t) / 6e4); return m < 1 ? 'Less than a minute' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor(m % 1440 / 60)} h`; };
const rate = (c) => (c.status === 'online' && c.bitrate ? `${(c.bitrate / 1e6).toFixed(1)} Mbit/s` : '');

// All devices in a table; choosing one opens its settings beside it.
export function camerasView(root, id, q) {
  const body = h('div.scroll'), panelBox = h('aside.panel', { hidden: true, 'aria-label': 'Device settings' }), pics = new Map(), count = h('span.dim');
  let sel = null, panel = null, stats = {}, filter = 'all', pictures = 0;
  const search = h('input', { type: 'search', placeholder: 'Search name or address', 'aria-label': 'Search devices', oninput: () => paint() });
  const filters = h('div.chips', [['all', 'All'], ['online', 'Online'], ['offline', 'Needs attention']].map(([k, t]) => h('button.chip', { 'aria-pressed': String(k === filter), onclick: (e) => { filter = k; [...filters.children].forEach((x) => x.setAttribute('aria-pressed', String(x === e.currentTarget))); paint(); } }, t)));
  const picture = (c) => {
    let p = pics.get(c.id); if (!p) pics.set(c.id, (p = { img: h('img', { alt: '', onerror: () => { p.img.style.visibility = 'hidden'; }, onload: () => { p.img.style.visibility = ''; } }), n: -1 }));
    if (c.status === 'online' && p.n !== pictures) { p.n = pictures; p.img.src = `/api/cameras/${c.id}/snapshot.jpg?${Date.now()}`; }
    return h('span.pic', p.img);
  };
  const paint = () => {
    if (!state.cameras.length) return body.replaceChildren(emptyState());
    const text = search.value.trim().toLowerCase();
    const rows = state.cameras.filter((c) => (filter === 'all' || (filter === 'online' ? c.status === 'online' : ['offline', 'connecting'].includes(c.status))) && `${c.name} ${address(c)}`.toLowerCase().includes(text));
    count.textContent = `${state.cameras.filter((c) => c.status === 'online').length} of ${state.cameras.length} online`;
    const focused = document.activeElement?.closest?.('tr')?.dataset.id;
    body.replaceChildren(rows.length ? h('table.devices', h('thead', h('tr', ['Device', 'Status', 'Address', 'Video', 'Data rate', 'Recording', 'Storage'].map((t, i) => h(`th${i > 3 ? '.c-more' : i > 1 ? '.c-mid' : ''}`, { scope: 'col' }, t)))), h('tbody', rows.map((c) => {
      const s = stats[c.id], open = () => select(c.id);
      return h('tr', { data: { id: c.id }, 'aria-selected': String(sel === c.id), onclick: open }, h('td', h('div.dev', picture(c), isAdmin() ? h('button.link', { onclick: (e) => { e.stopPropagation(); open(); } }, c.name) : h('b', c.name))),
        h('td', stateTag(c), c.status === 'online' && c.onlineSince && h('div.dim', ago(c.onlineSince))), h('td.c-mid', address(c)), h('td.num.c-mid', c.info ? codec(c.info) : '', c.info?.fps ? h('div.dim', `${c.info.fps} fps`) : ''), h('td.num.c-more', rate(c)),
        h('td.c-more', MODES[c.plan.mode], c.plan.mode !== 'never' && h('div.dim', c.plan.days >= FOREVER ? span(FOREVER) : `Keep ${span(c.plan.days)}`)), h('td.num.c-more', s ? fmt.bytes(s.bytes) : 'None'));
    }))) : h('p.dim', { style: 'padding:20px 0' }, 'No device matches your search.'));
    if (focused) body.querySelector(`tr[data-id="${focused}"] .link`)?.focus({ preventScroll: true });
  };
  async function select(next) {
    if (!isAdmin()) { location.hash = `#/camera/${next}`; return; }
    if (next === sel || (panel?.dirty() && !await confirmBox('Leave without saving?', `Your changes to ${camera(sel)?.name || 'this camera'} are not saved yet.`, 'Discard changes'))) return;
    panel?.close(); panel = null; sel = next; layout.classList.toggle('open', !!next); panelBox.hidden = !next; panelBox.classList.remove('wide');
    history.replaceState(null, '', next ? `#/cameras/${next}` : '#/cameras');
    if (next) panel = devicePanel(panelBox, next, { close: () => select(null), stats: () => stats[next], gone: () => { panel = null; sel = null; select0(); } });
    paint();
  }
  const select0 = () => { layout.classList.remove('open'); panelBox.hidden = true; history.replaceState(null, '', '#/cameras'); paint(); };
  const refresh = async () => { pictures++; const [, s] = await Promise.all([loadCameras(), api('GET', '/system')]); stats = s.perCamera; paint(); panel?.update(); };
  const layout = h('div.devpage', h('div.devlist', h('div.bar', h('h1', 'Devices'), count, h('span.grow'), filters, search, isAdmin() && h('button.primary', { onclick: addDialog }, icon('plus'), 'Add camera')), body), panelBox);
  root.append(layout); paint(); refresh().catch(() => {});
  if (q.has('add') && isAdmin()) { history.replaceState(null, '', '#/cameras'); addDialog(); }
  if (id && camera(id)) select(Number(id));
  const t = setInterval(() => refresh().catch(() => {}), 10000), off = [on('cameras', paint), on('status', () => { paint(); panel?.update(); })];
  const esc = (e) => { if (e.key === 'Escape' && sel && !document.querySelector('dialog')) select(null); }; document.addEventListener('keydown', esc);
  return () => { clearInterval(t); off.forEach((x) => x()); document.removeEventListener('keydown', esc); panel?.close(); };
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
const FILL = { include: 'rgba(47,207,156,.3)', exclude: 'rgba(240,176,60,.3)', privacy: 'rgba(0,0,0,.85)' }, STROKE = { include: '#2fcf9c', exclude: '#f0b03c', privacy: '#fff' };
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

function deleteRecordings(cam) {
  dialog(cam ? `Delete recordings of ${cam.name}?` : 'Delete all recordings?', (b, close) => {
    const also = check('Also delete detections and their pictures', false);
    const go = h('button.danger', { onclick: () => attempt(async () => { await api('POST', '/recordings/delete', { camera: cam?.id, detections: also.i.checked }); close(); toast('Recordings deleted'); }, go) }, 'Delete recordings');
    b.append(h('p.dim', cam ? 'All stored video of this camera is deleted for good.' : 'All stored video of every camera is deleted for good.'), also.el, h('div.acts', go, h('button', { onclick: () => close() }, 'Cancel')));
  });
}

function devicePanel(root, id, { close, stats, gone }) {
  const c = camera(id), g = c.config, zones = structuredClone(g.zones).map((z) => ({ ...z, kind: z.kind || 'include' })), err = h('p.err', { hidden: true }), title = h('h2.grow'), st = h('div'), facts = h('dl.facts-list');
  const video = h('video', { muted: true, playsInline: true, poster: c.status === 'online' ? `/api/cameras/${id}/snapshot.jpg?${Date.now()}` : null }), msg = h('div.msg');
  const live = new LivePlayer(video, id, 'low', (s, m) => { playing = s === 'playing'; say(msg, playing ? '' : m); }); let playing = false;
  const name = h('input', { value: c.name }), main = h('input', { value: c.main, spellcheck: false }), sub = h('input', { value: c.sub, spellcheck: false }), onvif = h('input', { value: c.onvif, spellcheck: false, placeholder: 'http://user:password@192.168.1.50/onvif/device_service' });
  const en = check('Camera is turned on', g.enabled), au = check('Record sound', g.audio), tr = check('Convert to H.264', g.transcode);
  const mode = h('select', h('option', { value: 'default', selected: g.recording === 'default' }, 'Same as general settings'), Object.entries(MODES).map(([k, t]) => h('option', { value: k, selected: k === g.recording }, t))), keep = daysSelect(g.retentionDays, 'Same as general settings');
  const wipe = h('button.danger', { onclick: () => deleteRecordings(c) }, 'Delete recordings');
  const val = h('span.num', String(g.sensitivity)), sens = h('input', { type: 'range', min: 1, max: 100, value: g.sensitivity, oninput: () => { val.textContent = sens.value; } }), types = typeChecks(g.detections);
  const value = () => ({ name: name.value, main: main.value, sub: sub.value, onvif: onvif.value.trim(), config: { enabled: en.i.checked, audio: au.i.checked, transcode: tr.i.checked, recording: mode.value, retentionDays: keep.get(), sensitivity: Number(sens.value), detections: types.get(), zones } });
  let base = JSON.stringify(value());
  const dirty = () => JSON.stringify(value()) !== base;
  const save = h('button.primary', { onclick: async () => {
    err.hidden = true; save.disabled = true;
    try { const v = value(); if (!await mayRemove(`/cameras/${id}/check`, v)) { save.disabled = false; return; } const r = await api('PUT', `/cameras/${id}`, v); main.value = r.main; sub.value = r.sub; onvif.value = r.onvif; base = JSON.stringify(value()); await loadCameras(); toast('Changes saved'); } catch (e) { err.textContent = e.message; err.hidden = false; }
    save.disabled = false; mark();
  } }, 'Save changes'), undo = h('button', { onclick: () => { base = JSON.stringify(value()); live.close(); reopen(); } }, 'Undo');
  const foot = h('div.panel-foot', { hidden: true }, save, undo), mark = () => { foot.hidden = !dirty(); };
  const reopen = () => { root.replaceChildren(); Object.assign(self, devicePanel(root, id, { close, stats, gone })); };

  const remove = h('button.danger', { onclick: async () => { if (await confirmBox(`Remove ${c.name}?`, 'All recordings and detections of this camera are deleted for good.', 'Remove camera')) attempt(async () => { await api('DELETE', `/cameras/${id}`); live.close(); await loadCameras(); gone(); }, remove); } }, 'Remove camera');
  const again = h('button', { onclick: () => attempt(async () => { await api('POST', `/cameras/${id}/restart`); toast('Reconnecting to the camera'); }, again) }, 'Reconnect');
  const off = h('p.note', { hidden: true }, 'Recording is turned off for all cameras under Settings.'); api('GET', '/settings').then((s) => { off.hidden = s.recordingEnabled; }, () => {});
  const pages = {
    Overview: [facts, h('div.acts', h('a.btn', { href: `#/camera/${id}` }, 'Open live view'), h('a.btn', { href: `#/detections?camera=${id}` }, 'Detections'), again)],
    General: [f('Name', name), en.el, f('Recording stream', main), f('Preview stream', sub, c.subFailed ? 'This stream did not answer, so the recording stream is used instead.' : 'Optional low resolution stream for the live grid and detection.'), f('ONVIF address', onvif, c.ptz ? 'Connected. This camera can be moved from its live view.' : c.ptzError || 'Optional. Lets you pan, tilt and zoom cameras that have a motor.'), h('div', tr.el, h('p.hint', 'Turn this on if live video stays black in your browser. It uses much more processor time.')), h('div.sect', h('p.dim', 'Removing a camera also deletes its recordings and detections.'), h('div.acts', remove))],
    Recording: [off, f('Record', mode), f('Keep for', keep.el, 'Older footage is removed sooner when the disk is full.'), au.el, h('p.hint', 'The general settings are under ', h('a', { href: '#/settings' }, 'Settings'), '.'), h('div.sect', h('div.acts', wipe))],
    Detections: [h('div', types.els), h('label.f', h('span', 'Motion sensitivity ', val), sens, h('small', 'Rain and parked vehicles are ignored. Lower this if shadows or trees still cause detections.'))],
    Zones: [zoneEditor(c, zones)],
  };
  const tabs = h('div.tabs', { role: 'tablist' }), panes = Object.fromEntries(Object.entries(pages).map(([k, v]) => [k, h('div.form', { role: 'tabpanel', hidden: true, 'aria-label': k }, v)]));
  const open = (k) => { for (const t of tabs.children) t.setAttribute('aria-selected', String(t.textContent === k)); for (const [n, p] of Object.entries(panes)) p.hidden = n !== k; root.classList.toggle('wide', k === 'Zones'); preview.hidden = k === 'Zones'; };
  tabs.append(...Object.keys(pages).map((k) => h('button', { role: 'tab', type: 'button', onclick: () => open(k) }, k)));
  const preview = h('div.stage', video, msg);
  const content = h('div.panel-body', preview, tabs, err, ...Object.values(panes));
  for (const n of ['input', 'change', 'click', 'pointerup']) content.addEventListener(n, () => setTimeout(mark));
  root.replaceChildren(h('div.panel-head', title, iconBtn('close', 'Close', close)), content, foot);
  const update = () => {
    const k = camera(id); if (!k) return;
    title.textContent = k.name; if (k.status !== 'online') say(msg, STATUS[k.status]); else if (!playing) say(msg, 'Loading…');
    st.replaceChildren(stateTag(k)); const s = stats();
    const row = (t, v) => v && [h('dt', t), h('dd', v)];
    facts.replaceChildren(...[row('Status', st), k.status === 'offline' && row('Problem', k.error), k.onlineSince && row('Connected for', ago(k.onlineSince)), row('Address', address(k)), row('Video', codec(k.info)), k.info?.fps && row('Frame rate', `${k.info.fps} fps`), row('Data rate', rate(k)), row('Sound', k.info && (k.info.audio ? 'Yes' : 'No')), row('Preview stream', k.hasSub ? 'In use' : 'Not in use'), row('Pan, tilt, zoom', k.ptz ? 'Yes' : 'No'), row('Storage used', s ? fmt.bytes(s.bytes) : 'None'), s && row('Oldest footage', fmt.full(s.since))].filter(Boolean).flat());
  };
  update(); open('Overview');
  const self = { dirty, update, close: () => live.close() };
  return self;
}

export function settingsView(root) {
  const page = h('div.page.settings'); root.append(h('div.bar', h('h1', 'Settings')), page);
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
    return [h('section.sect', h('h2', 'This device'), h('p.dim', 'Shows alarms as a notification while Lookout is open in a background tab. Choose what counts under Alarms.'), h('div.acts', note, h('button', { onclick: cycleTheme }, icon('theme'), 'Light or dark'), h('button', { onclick: async () => { await api('POST', '/logout').catch(() => {}); bus.dispatchEvent(new Event('signedout')); } }, icon('logout'), 'Sign out'))), h('section.sect', h('h2', 'Your password'), h('div.two', f('Current password', a), f('New password', n, 'At least 8 characters')), h('div.acts', b))]; };
  if (isAdmin()) attempt(async () => {
    const [s, users, up] = await Promise.all([api('GET', '/settings'), api('GET', '/users'), api('GET', '/update')]);
    const rec = check('Record video', s.recordingEnabled), how = h('select', ['always', 'events'].map((k) => h('option', { value: k, selected: k === s.recording }, MODES[k])));
    const keep = daysSelect(s.retentionDays), keepD = daysSelect(s.detectionDays, 'As long as recordings'), guess = h('p.hint'), own = h('p.hint', { hidden: true });
    const max = h('input', { type: 'number', min: 0, value: s.maxStorageGB }), free = h('input', { type: 'number', min: 1, max: 90, value: s.minFreePercent });
    const b1 = h('button.primary', { onclick: () => attempt(async () => { const v = { recordingEnabled: rec.i.checked, recording: how.value, retentionDays: keep.get(), detectionDays: keepD.get() || 0, maxStorageGB: Number(max.value), minFreePercent: Number(free.value) };
      if (!await mayRemove('/settings/check', v)) return;
      await api('PUT', '/settings', v); await loadCameras(); toast(v.recordingEnabled ? 'Recording settings saved' : 'Recording is off. Live view and detections go on.'); paintSys(); estimate(); }, b1) }, 'Save');
    // What the choice means for the disk, from what the cameras send right now.
    let disk = null; api('GET', '/system').then((x) => { disk = x.disk; estimate(); }, () => {});
    const estimate = () => {
      const on = rec.i.checked, days = keep.get(), rate = state.cameras.reduce((n, c) => n + (c.config.recording === 'never' ? 0 : c.bitrate || 0), 0) * 10800, room = disk && Math.min(Number(max.value) * 1e9 || Infinity, disk.recordings + disk.free - disk.total * Number(free.value) / 100);
      for (const x of [how, max, free]) x.disabled = !on;
      guess.textContent = !on ? 'Nothing new is recorded. Live view, detections and their pictures go on. What is stored now stays until its time is up.'
        : !rate || !room ? '' : `Recording all the time takes about ${fmt.bytes(rate)} per day now. ${days * rate > room ? `The disk has room for about ${Math.max(0, Math.floor(room / rate))} days; after that the oldest footage is removed.` : `${span(days)} needs about ${fmt.bytes(days * rate)}, which fits.`}${how.value === 'events' ? ' Only around detections takes less.' : ''}`;
      const other = state.cameras.filter((c) => c.config.recording !== 'default' || c.config.retentionDays); own.hidden = !other.length; own.replaceChildren('With their own settings: ', ...other.flatMap((c, i) => [i ? ', ' : '', h('a', { href: `#/cameras/${c.id}` }, c.name)]), '.');
    };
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
    const recording = h('section.sect', { oninput: () => estimate(), onchange: () => estimate() }, h('h2', 'Recording'), rec.el, h('div.two', f('Record', how), f('Keep recordings for', keep.el), f('Keep detections for', keepD.el), h('span')), guess, own, h('div.two', f('Most space for recordings (GB)', max, '0 means no fixed limit'), f('Always keep free (%)', free, 'The oldest footage is removed first')), h('div.acts', b1, h('button.danger', { onclick: () => deleteRecordings() }, 'Delete all recordings')));
    estimate(); rest.append(recording, h('section.sect', h('h2', 'Updates'), upd, auto.el),
      h('section.sect', h('h2', 'Users'), ul, h('div.acts', addU)), ...account());
  }); else rest.append(...account());
  return () => clearInterval(t);
}

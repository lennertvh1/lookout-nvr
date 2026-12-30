import { api, isAdmin, state } from './api.js';
import { attempt, confirmBox, dialog, fmt, h, icon, toast, TYPES } from './ui.js';
import { emptyState, evButton, openClip } from './views-watch.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], WEEK = [1, 2, 3, 4, 5, 6, 0];
const f = (label, input, hint) => h('label.f', label, input, hint && h('small', hint));
const tick = (label, checked, value) => { const i = h('input', { type: 'checkbox', checked, value }); return { i, el: h('label.c', i, label) }; };
const picked = (list) => list.filter((x) => x.i.checked).map((x) => x.i.value);
const camNames = (ids) => (ids.length ? ids.map((id) => state.cameras.find((c) => c.id === id)?.name).filter(Boolean).join(', ') || 'A removed camera' : 'All cameras');
const when = (s) => (s ? `${s.days.length === 7 ? 'Every day' : WEEK.filter((d) => s.days.includes(d)).map((d) => DAYS[d]).join(', ')} ${s.from} to ${s.to}` : 'Always');

export function alarmsView(root) {
  if (!isAdmin()) { root.append(h('div.empty', h('h1', 'Only administrators can manage alarms'))); return; }
  if (!state.cameras.length) { root.append(emptyState()); return; }
  const list = h('div');
  const load = () => attempt(async () => {
    const rows = await api('GET', '/alarms');
    list.className = rows.length ? 'list' : '';
    list.replaceChildren(...(rows.length ? rows.map((a) => {
      const on = h('input.sw', { type: 'checkbox', checked: a.enabled, 'aria-label': `${a.name} is on`, onchange: () => attempt(async () => { await api('PUT', `/alarms/${a.id}`, { enabled: on.checked }); on.closest('.item').toggleAttribute('data-off', !on.checked); toast(on.checked ? `${a.name} is on` : `${a.name} is off`); }) });
      return h('div.item', { data: a.enabled ? {} : { off: '' } }, on, h('span.grow', h('b', a.name), h('div.icons', a.types.map((t) => h('span.type', { data: { type: t }, title: TYPES[t] }, icon(t), h('span', TYPES[t])))), h('div.dim', `${camNames(a.cameras)}${a.zones.length ? `, in ${a.zones.join(', ')}` : ''}. ${when(a.schedule)}.`), h('div.dim', a.last ? `Last alarm ${fmt.full(a.last)}` : 'No alarm yet')), h('button', { onclick: () => edit(a) }, 'Edit'));
    }) : [h('div.empty', h('h1', 'No alarms'), h('p', 'An alarm tells you when something you choose happens, such as a person at the gate at night.'))]));
  });
  function edit(a) {
    const isNew = !a; a ||= { name: '', cameras: [], types: ['person'], zones: [], schedule: null, cooldown: 60, notify: true, webhook: '' };
    dialog(isNew ? 'New alarm' : 'Edit alarm', (b, close) => {
      const name = h('input', { value: a.name, placeholder: 'Person at the gate' });
      const types = Object.entries(TYPES).map(([k, t]) => tick(t, a.types.includes(k), k));
      const cams = state.cameras.map((c) => tick(c.name, a.cameras.includes(c.id), c.id)), zoneBox = h('div');
      let zones = [];
      const paintZones = () => {
        const keep = zones.length ? picked(zones) : a.zones, ids = picked(cams).map(Number);
        const names = [...new Set(state.cameras.filter((c) => !ids.length || ids.includes(c.id)).flatMap((c) => c.config.zones.filter((z) => !z.kind || z.kind === 'include').map((z) => z.name)))];
        zones = names.map((n) => tick(n, keep.includes(n), n));
        zoneBox.replaceChildren(...(names.length ? [h('b', 'Zones'), h('p.hint', 'Leave all empty to count every zone.'), h('div.acts', { style: 'gap:6px 22px' }, zones.map((z) => z.el))] : []));
      };
      cams.forEach((c) => c.i.addEventListener('change', paintZones)); paintZones();
      const timed = tick('Only at certain times', !!a.schedule), s = a.schedule || { days: [0, 1, 2, 3, 4, 5, 6], from: '22:00', to: '06:00' }, days = new Set(s.days);
      const from = h('input', { type: 'time', value: s.from }), to = h('input', { type: 'time', value: s.to });
      const box = h('div.form', { hidden: !a.schedule }, h('div.days', WEEK.map((d) => { const x = h('button', { type: 'button', 'aria-pressed': String(days.has(d)), onclick: () => { days.has(d) ? days.delete(d) : days.add(d); x.setAttribute('aria-pressed', String(days.has(d))); } }, DAYS[d]); return x; })), h('div.two', f('From', from), f('To', to, 'May be on the next morning')));
      timed.i.addEventListener('change', () => { box.hidden = !timed.i.checked; });
      const cool = h('select', [[0, 'No pause'], [60, '1 minute'], [300, '5 minutes'], [900, '15 minutes'], [3600, '1 hour']].map(([v, t]) => h('option', { value: v }, t))); cool.value = String(a.cooldown); if (!cool.value) cool.value = '60';
      const notify = tick('Show in Lookout and as a browser notification', a.notify), hook = h('input', { value: a.webhook, spellcheck: false, placeholder: 'http://homeassistant.local:8123/api/webhook/lookout' });
      const value = () => ({ name: name.value, types: picked(types), cameras: picked(cams).map(Number), zones: picked(zones), schedule: timed.i.checked ? { days: [...days], from: from.value, to: to.value, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } : null, cooldown: Number(cool.value), notify: notify.i.checked, webhook: hook.value.trim() });
      const out = h('div'), err = h('p.err', { hidden: true });
      const test = h('button', { type: 'button', onclick: () => attempt(async () => { const r = await api('POST', '/alarms/preview', value()); out.replaceChildren(h('p', h('b', r.count === 1 ? '1 alarm' : `${r.count} alarms`), ' in the past 7 days with these choices.'), ...r.events.map((e) => evButton(e, () => openClip(e)))); }, test) }, 'Try on past detections');
      const hookTest = h('button', { type: 'button', onclick: () => attempt(async () => { await api('POST', '/alarms/test', { webhook: hook.value.trim() }); toast('Test message delivered'); }, hookTest) }, 'Send test');
      const save = h('button.primary', { onclick: async () => { err.hidden = true; save.disabled = true; try { await api(isNew ? 'POST' : 'PUT', isNew ? '/alarms' : `/alarms/${a.id}`, value()); toast('Alarm saved'); close(); load(); } catch (e) { err.textContent = e.message; err.hidden = false; } save.disabled = false; } }, 'Save alarm');
      b.append(f('Name', name), h('b', 'When this is seen'), h('div.acts', { style: 'gap:6px 22px' }, types.map((t) => t.el)),
        h('b', 'Cameras'), h('p.hint', 'Leave all empty to use every camera.'), h('div.acts', { style: 'gap:6px 22px' }, cams.map((c) => c.el)), zoneBox, timed.el, box, f('Pause between alarms per camera', cool),
        h('b', 'Then'), notify.el, f('Send a webhook (optional)', hook, 'For Home Assistant and other services'), h('div.acts', hookTest), err, h('div.acts', save, test, !isNew && h('button.danger', { onclick: async () => { if (await confirmBox(`Remove ${a.name}?`, 'You will no longer be told about this.', 'Remove alarm')) attempt(async () => { await api('DELETE', `/alarms/${a.id}`); close(); load(); }); } }, 'Remove')), out);
    });
  }
  root.append(h('div.bar', h('h1.grow', 'Alarms'), h('button.primary', { onclick: () => edit() }, icon('plus'), 'New alarm')), h('div.page', list));
  load();
}

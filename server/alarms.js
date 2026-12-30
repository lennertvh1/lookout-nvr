// Alarm rules: "when this is seen, on these cameras, in these zones, at these times, then do that".
import { all, get, getSettings, run } from './db.js';
import { bus } from './bus.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const alarmJson = (r) => ({ id: r.id, name: r.name, enabled: !!r.enabled, last: r.last, ...JSON.parse(r.config) });
export const listAlarms = () => all('SELECT * FROM alarms ORDER BY id').map(alarmJson);

const minutes = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
// The day is the one the period starts on: Friday 22:00 to 06:00 still counts early on Saturday.
export function inSchedule(s, t) {
  if (!s) return true;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: s.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(t).map((x) => [x.type, x.value]));
  const day = DAYS.indexOf(p.weekday), now = Number(p.hour) * 60 + Number(p.minute), from = minutes(s.from), to = minutes(s.to);
  if (from === to) return s.days.includes(day);
  if (from < to) return s.days.includes(day) && now >= from && now < to;
  return now >= from ? s.days.includes(day) : now < to && s.days.includes((day + 6) % 7);
}
// d: { camera, types, zones, start }
export function matches(a, d) {
  return (!a.cameras.length || a.cameras.includes(d.camera)) && a.types.some((t) => d.types.includes(t))
    && (!a.zones.length || a.zones.some((z) => d.zones.includes(z))) && inSchedule(a.schedule, d.start);
}
export function preview(a, now = Date.now()) {
  const hits = []; const last = new Map();
  for (const r of all('SELECT * FROM events WHERE start>? ORDER BY start', now - 7 * 864e5)) {
    if (!matches(a, { camera: r.camera_id, types: JSON.parse(r.labels), zones: JSON.parse(r.zones), start: r.start })) continue;
    if (r.start - (last.get(r.camera_id) ?? -Infinity) < a.cooldown * 1000) continue;
    last.set(r.camera_id, r.start); hits.push(r);
  }
  return { count: hits.length, events: hits.slice(-8).reverse() };
}

export async function sendWebhook(url, payload) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`status ${r.status}`);
}

const fired = new Map(); // "alarm:camera" -> { at, event }
export function onDetection(d) {
  for (const a of listAlarms()) {
    if (!a.enabled || !matches(a, { camera: d.camera, types: [d.type], zones: d.zones, start: d.start })) continue;
    const key = `${a.id}:${d.camera}`, f = fired.get(key), now = Date.now();
    if (f && (f.event === d.id || now - f.at < a.cooldown * 1000)) continue;
    fired.set(key, { at: now, event: d.id });
    run('UPDATE alarms SET last=? WHERE id=?', now, a.id);
    if (a.notify) bus.emit('push', { type: 'alarm', name: a.name, event: d.id, detection: d.type, camera: d.camera, cameraName: d.cameraName, start: d.start });
    if (a.webhook) {
      sendWebhook(a.webhook, { alarm: a.name, eventId: d.id, type: d.type, camera: d.cameraName, cameraId: d.camera, start: new Date(d.start).toISOString(), zones: d.zones, path: `/#/camera/${d.camera}?t=${d.start}` })
        .catch((e) => console.error(`alarm "${a.name}" webhook:`, e.cause?.code || e.message));
    }
  }
}

// Before 1.2 there was one webhook and fixed browser notifications. Carry both over as a normal alarm.
export function migrateAlarms() {
  if (get("SELECT 1 x FROM settings WHERE key='alarmsReady'")) return;
  const s = getSettings();
  const types = s.webhookUrl && s.webhookTypes.length ? s.webhookTypes : ['person', 'vehicle', 'animal'];
  run('INSERT INTO alarms(name,enabled,config) VALUES(?,1,?)', 'Someone or something seen', JSON.stringify({ cameras: [], types, zones: [], schedule: null, cooldown: 60, notify: true, webhook: s.webhookUrl }));
  run("INSERT INTO settings(key,value) VALUES('alarmsReady','1')");
}

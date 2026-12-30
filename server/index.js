import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { clearTemporary, HOST, PORT, ROOT, THUMBS } from './config.js';
import { all, get, getSettings, run, saveSettings } from './db.js';
import { bus } from './bus.js';
import * as auth from './auth.js';
import { DEFAULT_CONFIG, eventJson, probe } from './camera.js';
import { FOREVER, plan, tooOld } from './plan.js';
import { addCamera, cameras, changeSettings, deleteCamera, orderCameras, startAll, stopAll, updateCamera } from './manager.js';
import { exportClip, play, still } from './playback.js';
import { diskUsage, removeAll, removeEvents, sweep } from './storage.js';
import { detector, initDetector } from './detect.js';
import { backupOnUpgrade, checkUpdate, scheduleUpdates, update, VERSION } from './update.js';
import { discover, streams } from './onvif.js';
import { alarmJson, listAlarms, migrateAlarms, onDetection, preview, sendWebhook } from './alarms.js';

const TYPES = ['person', 'vehicle', 'animal', 'motion'];
const DEMOS = ['driveway', 'front-door', 'garden'];
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg) => { throw new HttpError(400, msg); };

// ---- input checks ----
const MASK = '****';
const maskUrl = (u) => u.replace(/^(\w+:\/\/[^:@/]*):[^@]*@/, `$1:${MASK}@`);
function str(v, label, max = 100) { if (typeof v !== 'string' || !v.trim() || v.length > max) bad(`Enter a valid ${label}`); return v.trim(); }
function num(v, label, min, max) { if (typeof v !== 'number' || !(v >= min && v <= max)) bad(`${label} must be between ${min} and ${max}`); return v; }
function streamUrl(v, old = '', optional = false) {
  if (optional && !v) return '';
  v = str(v, 'stream address', 2000);
  if (v.startsWith('demo:')) return DEMOS.includes(v.slice(5)) ? v : bad('Unknown demo camera');
  if (v.includes(`:${MASK}@`)) { // the form got a hidden password; put the stored one back
    if (v !== maskUrl(old)) bad('Enter the camera password again when you change the address');
    v = old;
  }
  if (!/^(rtsps?|rtmp|https?):\/\/[^\s]+$/i.test(v)) bad('The stream address must start with rtsp://, rtmp:// or http://');
  return v;
}
function onvifUrl(v, old) { const u = streamUrl(v, old, true); if (u && !/^https?:\/\//i.test(u)) bad('The ONVIF address must start with http://'); try { return u && new URL(u).href; } catch { return bad('Enter a valid ONVIF address'); } }
const clock = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : bad('Enter times as hours and minutes'));
function alarmInput(b) {
  const list = (v) => (Array.isArray(v) ? v : []), types = TYPES.filter((t) => list(b.types).includes(t));
  if (!types.length) bad('Choose at least one thing to watch for');
  let schedule = null;
  if (b.schedule) {
    const days = [0, 1, 2, 3, 4, 5, 6].filter((d) => list(b.schedule.days).includes(d));
    if (!days.length) bad('Choose at least one day');
    let timezone = String(b.schedule.timezone || 'UTC'); try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { timezone = 'UTC'; }
    schedule = { days, from: clock(b.schedule.from), to: clock(b.schedule.to), timezone };
  }
  const webhook = b.webhook ? (/^https?:\/\/\S+$/.test(b.webhook) && b.webhook.length < 2000 ? b.webhook : bad('The webhook address must start with http:// or https://')) : '';
  const ids = list(b.cameras).map(Number).filter((id) => cameras.has(id));
  if (list(b.cameras).length && !ids.length) bad('Choose a camera that still exists');
  return { cameras: ids, types, zones: list(b.zones).filter((z) => typeof z === 'string').slice(0, 50).map((z) => z.slice(0, 40)),
    schedule, cooldown: num(b.cooldown ?? 60, 'Pause between alarms', 0, 86400), notify: !!b.notify, webhook };
}
function cameraInput(b, cam) {
  const c = { ...DEFAULT_CONFIG, ...cam?.config }, i = b.config || {};
  for (const k of ['enabled', 'audio', 'transcode']) if (k in i) c[k] = !!i[k];
  if ('recording' in i) c.recording = ['default', 'always', 'events', 'never'].includes(i.recording) ? i.recording : bad('Unknown recording mode');
  if ('retentionDays' in i) { if (i.retentionDays === null) delete c.retentionDays; else c.retentionDays = num(i.retentionDays, 'The number of days', 1, FOREVER); }
  if ('sensitivity' in i) c.sensitivity = num(i.sensitivity, 'Sensitivity', 1, 100);
  if ('detections' in i) c.detections = TYPES.filter((t) => Array.isArray(i.detections) && i.detections.includes(t));
  if ('zones' in i) {
    if (!Array.isArray(i.zones) || i.zones.length > 16) bad('A camera can have at most 16 zones');
    c.zones = i.zones.map((z) => ({ kind: ['include', 'exclude', 'privacy'].includes(z.kind) ? z.kind : 'include', name: str(z.name, 'zone name', 40), points: Array.isArray(z.points) && z.points.length >= 3 && z.points.length <= 40
      ? z.points.map((p) => [num(p[0], 'Zone point', 0, 1), num(p[1], 'Zone point', 0, 1)]) : bad('A zone needs 3 to 40 points') }));
  }
  return {
    name: 'name' in b || !cam ? str(b.name, 'camera name', 60) : cam.name,
    main: 'main' in b || !cam ? streamUrl(b.main, cam?.main) : cam.main,
    sub: 'sub' in b || !cam ? streamUrl(b.sub, cam?.sub, true) : cam.sub, config: c,
    onvif: 'onvif' in b ? onvifUrl(b.onvif, cam?.onvif) : cam?.onvif || '',
  };
}
function settingsInput(body) {
  const s = {};
  if ('recordingEnabled' in body) s.recordingEnabled = !!body.recordingEnabled;
  if ('recording' in body) s.recording = ['always', 'events'].includes(body.recording) ? body.recording : bad('Unknown recording mode');
  if ('retentionDays' in body) s.retentionDays = num(body.retentionDays, 'The number of days', 1, FOREVER);
  if ('detectionDays' in body) s.detectionDays = body.detectionDays === 0 ? 0 : num(body.detectionDays, 'The number of days', 1, FOREVER);
  if ('maxStorageGB' in body) s.maxStorageGB = num(body.maxStorageGB, 'Storage limit', 0, 1e6);
  if ('minFreePercent' in body) s.minFreePercent = num(body.minFreePercent, 'Free space', 1, 90);
  if ('checkUpdates' in body) s.checkUpdates = !!body.checkUpdates;
  return s;
}
const cameraJson = (c, admin) => ({ id: c.id, name: c.name, status: c.status, error: admin ? c.error : '', info: c.info, bitrate: c.bitrate, onlineSince: c.onlineSince || null, hasSub: !!c.sub && !c.subFailed,
  ptz: !!c.ptz, config: c.config, plan: plan(c.config), ...(admin && { onvif: maskUrl(c.onvif), ptzError: c.ptzError || '', main: maskUrl(c.main), sub: maskUrl(c.sub), subFailed: !!c.subFailed }) });

// ---- routes: [method, pattern, access, handler] ----
const cam = (id) => cameras.get(Number(id)) || (() => { throw new HttpError(404, 'This camera no longer exists'); })();
const time = (q, k, d) => { const v = Number(q.get(k) ?? d); return Number.isFinite(v) ? v : bad(`Invalid ${k}`); };
const password = (p) => (typeof p === 'string' && p.length >= 8 && p.length <= 200 ? p : bad('Use a password of at least 8 characters'));

async function motor(id, fn) {
  const o = cam(id).ptz;
  if (!o) bad('This camera cannot be moved from here');
  try { return await fn(o); } catch (e) { if (e.status) throw e; return bad(e.name === 'TimeoutError' || e.message === 'fetch failed' ? 'The camera did not answer' : e.message); }
}

const publicSettings = () => { const { webhookUrl, webhookTypes, ...s } = getSettings(); return s; };
const routes = [
  ['GET', '/api/session', 'open', ({ user }) => ({ user, setup: !get('SELECT 1 x FROM users'), ...(user && { version: VERSION }) })],
  ['POST', '/api/setup', 'open', async ({ req, res, body }) => {
    if (get('SELECT 1 x FROM users')) throw new HttpError(403, 'Setup is already done');
    const name = str(body.username, 'username', 40), hash = await auth.hashPassword(password(body.password));
    if (get('SELECT 1 x FROM users')) throw new HttpError(403, 'Setup is already done');
    const id = Number(run('INSERT INTO users(username,role,hash,created) VALUES(?,?,?,?)', name, 'admin', hash, Date.now()).lastInsertRowid);
    res.setHeader('set-cookie', auth.cookie(req, auth.createSession(id)));
    return { user: { id, username: name, role: 'admin' } };
  }],
  ['POST', '/api/login', 'open', async ({ req, res, body }) => {
    const ip = req.socket.remoteAddress;
    if (auth.throttled(ip)) throw new HttpError(429, 'Too many attempts. Try again in five minutes.');
    const u = await auth.login(String(body.username || ''), String(body.password || ''), ip);
    if (!u) throw new HttpError(401, 'Wrong username or password');
    res.setHeader('set-cookie', auth.cookie(req, auth.createSession(u.id)));
    return { user: { id: u.id, username: u.username, role: u.role } };
  }],
  ['POST', '/api/logout', 'viewer', ({ req, res }) => { auth.endSession(req); res.setHeader('set-cookie', auth.cookie(req)); return {}; }],
  ['POST', '/api/password', 'viewer', async ({ user, body, req, res }) => {
    if (!await auth.login(user.username, String(body.current || ''), `pw:${user.id}`)) throw new HttpError(400, 'Your current password is not correct');
    run('UPDATE users SET hash=? WHERE id=?', await auth.hashPassword(password(body.password)), user.id);
    run('DELETE FROM sessions WHERE user_id=?', user.id);
    res.setHeader('set-cookie', auth.cookie(req, auth.createSession(user.id)));
    return {};
  }],

  ['GET', '/api/cameras', 'viewer', ({ user }) => [...cameras.values()].sort((a, b) => a.ord - b.ord || a.id - b.id).map((c) => cameraJson(c, user.role === 'admin'))],
  ['POST', '/api/cameras', 'admin', ({ body }) => cameraJson(addCamera(cameraInput(body)), true)],
  ['PUT', '/api/cameras/order', 'admin', ({ body }) => { orderCameras(Array.isArray(body.ids) ? body.ids.map(Number) : bad('Invalid order')); return {}; }],
  ['PUT', '/api/cameras/:id', 'admin', async ({ p, body }) => { const c = cam(p.id); await updateCamera(c, cameraInput(body, c)); return cameraJson(c, true); }],
  ['DELETE', '/api/cameras/:id', 'admin', async ({ p }) => { await deleteCamera(cam(p.id), removeEvents); return {}; }],
  ['POST', '/api/cameras/:id/restart', 'admin', async ({ p }) => { await cam(p.id).restart(); return {}; }],
  ['POST', '/api/cameras/test', 'admin', async ({ body }) => { const u = streamUrl(body.url); try { return await probe(u); } catch (e) { bad(e.message); } }],
  ['GET', '/api/cameras/:id/snapshot.jpg', 'viewer', ({ p, res }) => sendFile(res, cam(p.id).snapshot, 'no-store')],
  ['GET', '/api/cameras/:id/timeline', 'viewer', ({ p, q }) => {
    const id = cam(p.id).id, s = time(q, 'start'), e = time(q, 'end');
    if (!(e > s && e - s <= 32 * 86400e3)) bad('Choose a period of at most 32 days');
    const ranges = [];
    for (const r of all('SELECT start,end FROM segments WHERE camera_id=? AND end>? AND start<? ORDER BY start', id, s, e)) {
      const l = ranges.at(-1);
      if (l && r.start - l[1] < 1500) l[1] = r.end; else ranges.push([r.start, r.end]);
    }
    return { ranges, events: all('SELECT * FROM events WHERE camera_id=? AND COALESCE(end,start)>=? AND start<? ORDER BY start', id, s, e).map(eventJson),
      first: get('SELECT MIN(start) m FROM segments WHERE camera_id=?', id).m };
  }],
  ['GET', '/api/cameras/:id/ptz', 'admin', async ({ p }) => ({ presets: await motor(p.id, (o) => o.presets()) })],
  ['POST', '/api/cameras/:id/ptz', 'admin', async ({ p, body: b }) => {
    const v = (k) => num(b[k] ?? 0, 'Speed', -1, 1);
    await motor(p.id, (o) => {
      if (b.action === 'move') return o.move(v('x'), v('y'), v('zoom'));
      if (b.action === 'stop') return o.stop();
      if (b.action === 'goto') return o.goto(str(b.token, 'position', 100));
      if (b.action === 'save') return o.savePreset(str(b.name, 'name for this position', 40));
      if (b.action === 'remove') return o.removePreset(str(b.token, 'position', 100));
      return bad('Unknown action');
    });
    return {};
  }],

  ['GET', '/api/alarms', 'admin', () => listAlarms()],
  ['POST', '/api/alarms', 'admin', ({ body: b }) => { const c = alarmInput(b); return { id: Number(run('INSERT INTO alarms(name,enabled,config) VALUES(?,?,?)', str(b.name, 'name', 60), b.enabled === false ? 0 : 1, JSON.stringify(c)).lastInsertRowid) }; }],
  ['PUT', '/api/alarms/:id', 'admin', ({ p, body: b }) => {
    const old = get('SELECT * FROM alarms WHERE id=?', Number(p.id));
    if (!old) throw new HttpError(404, 'This alarm no longer exists');
    const m = { ...alarmJson(old), ...b };
    run('UPDATE alarms SET name=?, enabled=?, config=? WHERE id=?', str(m.name, 'name', 60), m.enabled ? 1 : 0, JSON.stringify(alarmInput(m)), old.id);
    return {};
  }],
  ['DELETE', '/api/alarms/:id', 'admin', ({ p }) => { run('DELETE FROM alarms WHERE id=?', Number(p.id)); return {}; }],
  ['POST', '/api/alarms/preview', 'admin', ({ body }) => { const r = preview(alarmInput(body)); return { count: r.count, events: r.events.map(eventJson) }; }],
  ['POST', '/api/alarms/test', 'admin', async ({ body }) => {
    const { webhook } = alarmInput({ types: ['person'], webhook: body.webhook });
    if (!webhook) bad('Enter a webhook address first');
    try { await sendWebhook(webhook, { test: true, alarm: 'Test', type: 'person', camera: 'Test camera', start: new Date().toISOString() }); } catch (e) { bad(`Webhook failed: ${e.cause?.code || e.message}`); }
    return {};
  }],
  ['GET', '/api/cameras/:id/frame.jpg', 'viewer', ({ p, q, res }) => still(res, cam(p.id).id, time(q, 't'))],
  ['GET', '/api/cameras/:id/export', 'viewer', ({ p, q, res }) => {
    const s = time(q, 'start'), e = time(q, 'end');
    if (!(e > s && e - s <= 3 * 3600e3)) bad('A clip can be at most 3 hours long');
    return exportClip(res, cam(p.id), s, e);
  }],

  ['GET', '/api/events', 'viewer', ({ q }) => {
    const where = ['id < ?'], a = [time(q, 'before', Number.MAX_SAFE_INTEGER)];
    if (q.get('camera')) { where.push('camera_id = ?'); a.push(time(q, 'camera')); }
    const types = (q.get('types') || '').split(',').filter((t) => TYPES.includes(t));
    if (types.length) { where.push(`(${types.map(() => 'labels LIKE ?').join(' OR ')})`); a.push(...types.map((t) => `%"${t}"%`)); }
    if (q.get('from')) { where.push('start >= ?'); a.push(time(q, 'from')); }
    if (q.get('to')) { where.push('start < ?'); a.push(time(q, 'to')); }
    return all(`SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`, ...a, Math.min(100, Math.max(1, time(q, 'limit', 40)))).map(eventJson);
  }],
  // Number of detections per time slot and type, for the activity overview.
  ['GET', '/api/events/summary', 'viewer', ({ q }) => {
    const from = time(q, 'from'), to = time(q, 'to'), step = time(q, 'step', 3600e3);
    if (!(to > from && step >= 60e3 && (to - from) / step <= 800)) bad('Invalid period');
    const cam = q.get('camera') ? time(q, 'camera') : null;
    return all(`SELECT CAST((start-?)/? AS INTEGER) slot, type, COUNT(*) n FROM events WHERE start>=? AND start<? ${cam === null ? '' : 'AND camera_id=?'} GROUP BY slot,type ORDER BY slot`, from, step, from, to, ...(cam === null ? [] : [cam]));
  }],
  ['GET', '/api/events/:id/thumb.jpg', 'viewer', ({ p, res }) => sendFile(res, path.join(THUMBS, `${Number(p.id)}.jpg`), 'private, max-age=5')],
  ['DELETE', '/api/events/:id', 'admin', async ({ p }) => { await removeEvents([{ id: Number(p.id) }]); return {}; }],

  ['GET', '/api/discover', 'admin', async () => { const known = [...cameras.values()].map((c) => c.main); return (await discover()).map((d) => ({ ...d, added: known.some((u) => u.includes(d.address)) })); }],
  ['POST', '/api/onvif/streams', 'admin', async ({ body }) => {
    let url = str(body.address, 'camera address', 300);
    if (!/^https?:\/\//.test(url)) url = `http://${url}/onvif/device_service`;
    try { return await streams(url, String(body.username || ''), String(body.password || '')); } catch (e) { bad(e.message); }
  }],

  ['GET', '/api/system', 'viewer', async () => ({
    disk: await diskUsage(), oldest: get('SELECT MIN(start) m FROM segments').m, load: os.loadavg()[0] / os.cpus().length,
    memory: { total: os.totalmem(), free: os.freemem() }, uptime: process.uptime(), detector, eventsToday: get('SELECT COUNT(*) n FROM events WHERE start>?', Date.now() - 86400e3).n,
    perCamera: Object.fromEntries(all('SELECT camera_id, SUM(bytes) b, MIN(start) s FROM segments GROUP BY camera_id').map((r) => [r.camera_id, { bytes: r.b, since: r.s }])),
  })],
  ['GET', '/api/update', 'admin', () => update],
  ['POST', '/api/update/check', 'admin', () => checkUpdate()],
  ['GET', '/api/settings', 'admin', () => publicSettings()],
  ['PUT', '/api/settings', 'admin', async ({ body }) => { const s = settingsInput(body); await changeSettings(() => saveSettings(s)); sweep(); return publicSettings(); }],
  // How much would be removed at once by these settings, to warn before saving.
  ['POST', '/api/settings/check', 'admin', ({ body }) => tooOld([...cameras.values()], { ...getSettings(), ...settingsInput(body) })],
  ['POST', '/api/cameras/:id/check', 'admin', ({ p, body }) => { const c = cam(p.id); return tooOld([{ id: c.id, config: cameraInput(body, c).config }]); }],
  ['POST', '/api/recordings/delete', 'admin', async ({ body }) => { await removeAll(body.camera ? cam(body.camera).id : null, !!body.detections); bus.emit('push', { type: 'cameras' }); return {}; }],

  ['GET', '/api/users', 'admin', () => all('SELECT id,username,role,created FROM users ORDER BY id')],
  ['POST', '/api/users', 'admin', async ({ body }) => {
    const name = str(body.username, 'username', 40);
    if (get('SELECT 1 x FROM users WHERE username=?', name)) bad('This username is already taken');
    run('INSERT INTO users(username,role,hash,created) VALUES(?,?,?,?)', name, body.role === 'admin' ? 'admin' : 'viewer', await auth.hashPassword(password(body.password)), Date.now());
    return {};
  }],
  ['DELETE', '/api/users/:id', 'admin', ({ p, user }) => {
    if (Number(p.id) === user.id) bad('You cannot remove your own account');
    run('DELETE FROM users WHERE id=?', Number(p.id));
    for (const c of sockets) if (c.userId === Number(p.id)) c.close(4401);
    return {};
  }],
].map(([method, pattern, access, fn]) => ({ method, access, fn, re: new RegExp(`^${pattern.replace(/\./g, '\\.').replace(/:(\w+)/g, '(?<$1>\\d+)')}$`) }));

// ---- http ----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json' };
async function sendFile(res, file, cache = 'no-cache') {
  const data = await fsp.readFile(file).catch(() => null);
  if (!data) throw new HttpError(404, 'Not found');
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-length': data.length, 'cache-control': cache });
  res.end(data);
}
async function readBody(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e5) throw new HttpError(413, 'Request too large'); }
  try { const o = s ? JSON.parse(s) : {}; return o && typeof o === 'object' ? o : {}; } catch { bad('Invalid request'); }
}
const PUBLIC = path.join(ROOT, 'public');
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'");
  if (!url.pathname.startsWith('/api/')) {
    let rel; try { rel = decodeURIComponent(url.pathname); } catch { bad('Invalid address'); }
    const file = path.join(PUBLIC, path.normalize(rel));
    if (file.startsWith(PUBLIC + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return sendFile(res, file);
    return sendFile(res, path.join(PUBLIC, 'index.html'));
  }
  for (const r of routes) {
    const m = r.method === req.method && url.pathname.match(r.re);
    if (!m) continue;
    // Other sites can't set this header without our consent, which stops cross-site requests.
    if (req.method !== 'GET' && req.headers['x-lookout'] !== '1') throw new HttpError(403, 'Forbidden');
    const user = auth.currentUser(req);
    if (r.access !== 'open' && !user) throw new HttpError(401, 'Sign in first');
    if (r.access === 'admin' && user.role !== 'admin') throw new HttpError(403, 'Only administrators can do this');
    const body = req.method === 'GET' ? null : await readBody(req);
    const out = await r.fn({ req, res, user, body, p: m.groups || {}, q: url.searchParams });
    if (out !== undefined && !res.headersSent) { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)); }
    return;
  }
  throw new HttpError(404, 'Not found');
}
const server = http.createServer((req, res) => handle(req, res).catch((e) => {
  if (!e.status) console.error(req.method, req.url.split('?')[0], e);
  if (res.headersSent) return res.destroy();
  res.writeHead(e.status || 500, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: e.status ? e.message : 'Something went wrong on the server' }));
}));

// ---- websockets ----
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const sockets = new Set(), listeners = new Set();
server.on('upgrade', (req, sock, head) => {
  const deny = (s) => { sock.end(`HTTP/1.1 ${s}\r\nConnection: close\r\n\r\n`); };
  const url = new URL(req.url, 'http://x');
  let origin = null; try { origin = req.headers.origin && new URL(req.headers.origin).host; } catch { return deny('403 Forbidden'); }
  const user = auth.currentUser(req);
  if (!user) return deny('401 Unauthorized');
  if (origin && origin !== (req.headers['x-forwarded-host'] || req.headers.host)) return deny('403 Forbidden');
  const playing = url.pathname === '/ws/play', at = Number(url.searchParams.get('t'));
  const camera = (url.pathname === '/ws/live' || (playing && Number.isFinite(at))) && cameras.get(Number(url.searchParams.get('camera')));
  if (!camera && url.pathname !== '/ws/events') return deny('404 Not Found');
  wss.handleUpgrade(req, sock, head, (ws) => {
    ws.userId = user.id; ws.admin = user.role === 'admin'; ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    sockets.add(ws); ws.on('close', () => { sockets.delete(ws); listeners.delete(ws); });
    if (!camera) return listeners.add(ws);
    if (playing) return play(ws, camera.id, at);
    camera.live[url.searchParams.get('quality') === 'low' && camera.sub && !camera.subFailed ? 'low' : 'high'].add(ws);
  });
});
setInterval(() => { for (const w of sockets) { if (!w.alive) { w.terminate(); continue; } w.alive = false; w.ping(); } }, 20000).unref();
bus.on('push', (m) => { for (const w of listeners) if (m.type !== 'update' || w.admin) w.send(JSON.stringify(m.type === 'camera' && !w.admin ? { ...m, error: '' } : m)); });

bus.on('detection', onDetection);

const saved = backupOnUpgrade();
if (saved) console.log(`Database copied to ${saved}`);
migrateAlarms();
clearTemporary();
await initDetector();
startAll();
setInterval(sweep, 60000).unref();
setTimeout(sweep, 5000).unref();
scheduleUpdates();
server.listen(PORT, HOST, () => console.log(`Lookout ${VERSION} is running on http://localhost:${PORT} (object recognition: ${detector.ready ? 'on' : detector.reason})`));
let closing = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { if (closing) return; closing = true; await stopAll(); process.exit(0); });
process.on('unhandledRejection', (e) => console.error('unhandled:', e));

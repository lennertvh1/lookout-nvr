import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookout-')), port = 17000 + (process.pid % 1000), base = `http://127.0.0.1:${port}`;
let srv;
const call = async (method, p, body, cookie, headers = { 'x-lookout': '1' }) => {
  const r = await fetch(base + p, { method, headers: { ...headers, ...(cookie && { cookie }) }, body: body && JSON.stringify(body) });
  return { status: r.status, headers: r.headers, cookie: r.headers.get('set-cookie')?.split(';')[0], data: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`Timed out: ${fn}`); await new Promise((r) => setTimeout(r, 300)); } };
before(async () => {
  srv = spawn('node', ['--disable-warning=ExperimentalWarning', 'server/index.js'], { env: { ...process.env, DATA_DIR: dir, PORT: port, HOST: '127.0.0.1' }, stdio: 'inherit' });
  await until(() => fetch(`${base}/api/session`).then(() => true, () => false));
});
after(async () => { if (srv.exitCode === null) { srv.kill(); await new Promise((r) => srv.once('exit', r)); } fs.rmSync(dir, { recursive: true, force: true }); });

let admin, viewer, cam;
test('setup works once, and sign-in is required', async () => {
  assert.equal((await call('GET', '/api/cameras')).status, 401);
  assert.equal((await call('POST', '/api/setup', { username: 'a', password: 'short' })).status, 400);
  const r = await call('POST', '/api/setup', { username: 'admin', password: 'long-enough' });
  admin = r.cookie; assert.equal(r.status, 200);
  assert.equal((await call('POST', '/api/setup', { username: 'b', password: 'long-enough' })).status, 403);
  assert.equal((await call('POST', '/api/login', { username: 'admin', password: 'nope' })).status, 401);
});
test('refuses requests from other sites', async () => {
  assert.equal((await call('POST', '/api/cameras', { name: 'x', main: 'demo:garden' }, admin, {})).status, 403);
  const code = await new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}/ws/events`, { headers: { cookie: admin, origin: 'http://evil.test' } }); w.on('unexpected-response', (_, x) => r(x.statusCode)); w.on('open', () => r(101)); w.on('error', () => {}); });
  assert.equal(code, 403);
});
test('refuses stream addresses that are not network streams', async () => {
  for (const main of ['file:///etc/passwd', '-i', '/etc/passwd', 'concat:a|b', 'demo:../x']) assert.equal((await call('POST', '/api/cameras', { name: 'x', main, sub: '' }, admin)).status, 400, main);
});
test('hides the camera password, and keeps it on save', async () => {
  const c = (await call('POST', '/api/cameras', { name: 'Pw', main: 'rtsp://u:secret@127.0.0.1:1/x', sub: '', config: { enabled: false } }, admin)).data;
  assert.equal(c.main, 'rtsp://u:****@127.0.0.1:1/x');
  assert.equal((await call('PUT', `/api/cameras/${c.id}`, { name: 'Pw2', main: c.main }, admin)).status, 200);
  const db = new DatabaseSync(path.join(dir, 'lookout.db'), { readOnly: true });
  assert.equal(db.prepare('SELECT main_url FROM cameras WHERE id=?').get(c.id).main_url, 'rtsp://u:secret@127.0.0.1:1/x'); db.close();
  assert.equal((await call('PUT', `/api/cameras/${c.id}`, { main: 'rtsp://u:****@other.host/x' }, admin)).status, 400);
  assert.equal((await call('DELETE', `/api/cameras/${c.id}`, null, admin)).status, 200);
});
test('viewers can watch but not change or see addresses', async () => {
  await call('POST', '/api/users', { username: 'guest', password: 'long-enough', role: 'viewer' }, admin);
  viewer = (await call('POST', '/api/login', { username: 'guest', password: 'long-enough' })).cookie;
  cam = (await call('POST', '/api/cameras', { name: 'Drive', main: 'demo:driveway', sub: '' }, admin)).data.id;
  const list = (await call('GET', '/api/cameras', null, viewer)).data;
  assert.equal(list[0].name, 'Drive'); assert.equal(list[0].main, undefined);
  for (const [m, p] of [['POST', '/api/cameras'], ['PUT', `/api/cameras/${cam}`], ['DELETE', `/api/cameras/${cam}`], ['GET', '/api/settings'], ['GET', '/api/users']]) assert.equal((await call(m, p, null, viewer)).status, 403, p);
});
const watch = (t) => new Promise((ok, no) => { const got = [], w = new WebSocket(`ws://127.0.0.1:${port}/ws/play?camera=${cam}&t=${t}`, { headers: { cookie: viewer } }); w.on('message', (d, bin) => { got.push(bin ? d : JSON.parse(d)); if (bin) w.send(String(d.length)); }); w.on('close', () => ok(got)); w.on('error', no); });
test('streams live video, starting on a keyframe', async () => {
  await until(async () => (await call('GET', '/api/cameras', null, viewer)).data[0].status === 'online');
  const got = [], w = new WebSocket(`ws://127.0.0.1:${port}/ws/live?camera=${cam}&quality=low`, { headers: { cookie: viewer } });
  w.on('message', (d, bin) => got.push(bin ? d : JSON.parse(d)));
  await until(() => got.length > 5); w.close();
  assert.match(got[0].mime, /avc1/); assert.equal(got[1].toString('latin1', 4, 8), 'ftyp'); assert.equal(got[2].toString('latin1', 4, 8), 'moof');
});
test('records, detects, plays back and exports', async () => {
  const tl = await until(async () => { const n = Date.now(), t = (await call('GET', `/api/cameras/${cam}/timeline?start=${n - 6e5}&end=${n}`, null, viewer)).data; return t.ranges[0]?.[1] - t.ranges[0]?.[0] > 9000 && t.events.length && t; }, 40000);
  assert.equal(tl.ranges.length, 1);
  const play = await watch(0);
  assert.equal(play[0].start, tl.ranges[0][0]); assert.match(play[0].mime, /avc1.*mp4a/); assert.equal(play.at(-1).type, 'end');
  const still = await call('GET', `/api/cameras/${cam}/frame.jpg?t=${tl.ranges[0][0] + 4500}`, null, viewer);
  assert.equal(still.status, 200); assert.equal(still.data.readUInt16BE(0), 0xffd8); assert.equal((await call('GET', `/api/cameras/${cam}/frame.jpg?t=1000`, null, viewer)).status, 404);
  assert.ok(play.filter(Buffer.isBuffer).reduce((n, b) => n + b.length, 0) > 100000);
  const clip = await call('GET', `/api/cameras/${cam}/export?start=${tl.ranges[0][0] + 2000}&end=${tl.ranges[0][0] + 7000}`, null, viewer);
  assert.equal(clip.status, 200); assert.equal(clip.data.toString('latin1', 4, 8), 'ftyp');
  assert.deepEqual(await watch(Date.now() + 1e6), [{ type: 'none' }]);
  const ev = (await call('GET', '/api/events', null, viewer)).data[0];
  const sum = (await call('GET', `/api/events/summary?from=${ev.start - 1000}&to=${ev.start + 3599e3}&camera=${cam}`, null, viewer)).data;
  assert.equal(sum[0].slot, 0); assert.ok(sum.reduce((n, x) => n + x.n, 0) >= 1);
  assert.equal((await call('GET', '/api/events/summary?from=0&to=9e12', null, viewer)).status, 400);
  assert.ok(ev.activity.motion[0][0] >= ev.start, 'keeps when the movement was');
  assert.equal((await until(async () => { const r = await call('GET', `/api/events/${ev.id}/thumb.jpg`, null, viewer); return r.status === 200 && r; })).data.readUInt16BE(0), 0xffd8);
});
test('alarms: rules are checked, previewed and sent', async (t) => {
  const hits = [], hook = http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; hits.push(JSON.parse(b)); r.end(); }).listen(0, '127.0.0.1'); t.after(() => hook.close());
  await new Promise((r) => hook.once('listening', r));
  assert.equal((await call('GET', '/api/alarms', null, viewer)).status, 403);
  assert.equal((await call('GET', '/api/alarms', null, admin)).data.length, 1, 'starts with one default alarm');
  assert.equal((await call('POST', '/api/alarms', { name: 'x', types: [] }, admin)).status, 400);
  const a = { name: 'Moving', types: ['motion', 'person', 'vehicle'], cameras: [cam], webhook: `http://127.0.0.1:${hook.address().port}/`, cooldown: 0, notify: true };
  const { id } = (await call('POST', '/api/alarms', a, admin)).data;
  assert.ok((await call('POST', '/api/alarms/preview', a, admin)).data.count >= 1);
  assert.equal((await call('POST', '/api/alarms/preview', { ...a, types: ['animal'] }, admin)).data.count, 0);
  const got = await until(() => hits[0]); assert.equal(got.alarm, 'Moving'); assert.equal(got.camera, 'Drive');
  assert.equal((await call('PUT', `/api/alarms/${id}`, { enabled: false }, admin)).status, 200);
  assert.equal((await call('GET', '/api/alarms', null, admin)).data[1].webhook, a.webhook);
});
test('privacy zones are black in what is stored', async () => {
  const c = (await call('POST', '/api/cameras', { name: 'Private', main: 'demo:front-door', sub: '', config: { zones: [{ name: 'Door', kind: 'privacy', points: [[0, 0], [0.5, 0], [0.5, 1], [0, 1]] }] } }, admin)).data;
  const seg = await until(async () => { const n = Date.now(); return (await call('GET', `/api/cameras/${c.id}/timeline?start=${n - 6e5}&end=${n}`, null, admin)).data.ranges[0]; }, 40000);
  const clip = path.join(dir, 'private.mp4'); fs.writeFileSync(clip, (await call('GET', `/api/cameras/${c.id}/export?start=${seg[0]}&end=${seg[1]}`, null, admin)).data);
  const light = (x) => execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-vf', `crop=iw/2-16:ih:${x}:0,scale=1:1`, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'])[0];
  assert.ok(light(0) <= 18, `masked half is ${light(0)}`); assert.ok(light('iw/2+16') > 90);
});
test('recording can be turned off for all cameras, while live view goes on', async () => {
  const count = async () => { const n = Date.now(), t = (await call('GET', `/api/cameras/${cam}/timeline?start=${n - 6e5}&end=${n}`, null, admin)).data; return t.ranges.at(-1)?.[1] || 0; };
  assert.equal((await call('PUT', '/api/settings', { recordingEnabled: false }, viewer)).status, 403);
  assert.equal((await call('PUT', '/api/settings', { retentionDays: 0 }, admin)).status, 400);
  assert.deepEqual((await call('POST', '/api/settings/check', { retentionDays: 1 }, admin)).data, { bytes: 0, detections: 0 });
  assert.equal((await call('PUT', '/api/settings', { recordingEnabled: false }, admin)).data.recordingEnabled, false);
  const one = async () => (await call('GET', '/api/cameras', null, admin)).data.find((c) => c.id === cam);
  const c = await until(async () => { const x = await one(); return x.status === 'online' && x; });
  assert.equal(c.plan.mode, 'never');
  const end = await count(); await new Promise((r) => setTimeout(r, 12500)); assert.equal(await count(), end);
  await call('PUT', '/api/settings', { recordingEnabled: true }, admin);
  await until(async () => await count() > end);
});
test('stopping saves the last seconds of video', async () => {
  const before = Date.now();
  srv.kill(); await new Promise((r) => srv.once('exit', r));
  const db = new DatabaseSync(path.join(dir, 'lookout.db'), { readOnly: true });
  const last = db.prepare('SELECT * FROM segments ORDER BY start DESC').get(); db.close();
  assert.ok(before - last.end < 3000, `last footage ends ${before - last.end} ms before the stop`);
  assert.ok(fs.existsSync(path.join(dir, 'recordings', last.path)));
});
test('storage: age, disk budget and detections-only rules', async () => {
  process.env.DATA_DIR = path.join(dir, 'retention');
  const { run, all, saveSettings } = await import('../server/db.js'), { cameras } = await import('../server/manager.js'), { sweep } = await import('../server/storage.js'), { RECORDINGS } = await import('../server/config.js');
  const now = Date.now(), add = (id, start, bytes) => { const p = `${id}/${start}.ts`; fs.mkdirSync(path.join(RECORDINGS, String(id)), { recursive: true }); fs.writeFileSync(path.join(RECORDINGS, p), 'x'); run('INSERT INTO segments(camera_id,start,end,path,bytes,codec) VALUES(?,?,?,?,?,?)', id, start, start + 10000, p, bytes, 'h264'); };
  for (const [id, config] of [[1, { retentionDays: 2, recording: 'always' }], [2, { retentionDays: 30, recording: 'events' }]]) { run('INSERT INTO cameras(id,name,main_url,config,created) VALUES(?,?,?,?,?)', id, 'c', 'x', '{}', 0); cameras.set(id, { id, config }); }
  saveSettings({ minFreePercent: 1 });
  add(1, now - 3 * 864e5, 10); add(1, now - 864e5, 6e8); add(1, now - 36e5, 6e8);
  add(2, now - 300000, 10); add(2, now - 200000, 10); add(2, now - 20000, 10);
  run('INSERT INTO events(camera_id,start,end,type) VALUES(2,?,?,?)', now - 195000, now - 193000, 'motion');
  await sweep(now);
  assert.deepEqual(all('SELECT start FROM segments WHERE camera_id=1 ORDER BY start').map((r) => r.start), [now - 864e5, now - 36e5]);
  assert.deepEqual(all('SELECT start FROM segments WHERE camera_id=2 ORDER BY start').map((r) => r.start), [now - 200000, now - 20000]);
  saveSettings({ maxStorageGB: 1 }); await sweep(now);
  assert.deepEqual(all('SELECT start FROM segments WHERE camera_id=1').map((r) => r.start), [now - 36e5]);
  assert.equal(fs.readdirSync(path.join(RECORDINGS, '1')).length, 1);
  // A camera without its own settings follows the general ones; detections can be kept for longer than video.
  const { tooOld } = await import('../server/plan.js'), { removeAll } = await import('../server/storage.js');
  saveSettings({ maxStorageGB: 0, retentionDays: 3, detectionDays: 10 }); cameras.set(3, { id: 3, config: { recording: 'default' } }); run("INSERT INTO cameras(id,name,main_url,config,created) VALUES(3,'c','x','{}',0)");
  for (const d of [1, 2, 5, 12]) { add(3, now - d * 864e5, 100); run('INSERT INTO events(camera_id,start,end,type) VALUES(3,?,?,?)', now - d * 864e5, now - d * 864e5 + 1000, 'motion'); }
  const n = (t) => all(`SELECT start FROM ${t} WHERE camera_id=3`).length;
  await sweep(now); assert.deepEqual([n('segments'), n('events')], [2, 3]);
  assert.deepEqual(tooOld([cameras.get(3)], { recordingEnabled: true, recording: 'always', retentionDays: 1, detectionDays: 0 }, now + 60000), { bytes: 200, detections: 3 });
  saveSettings({ recordingEnabled: false }); await sweep(now); assert.equal(n('segments'), 2, 'turning off does not delete');
  await removeAll(3, true); assert.deepEqual([n('segments'), n('events')], [0, 0]); assert.equal(all('SELECT 1 FROM segments WHERE camera_id=1').length, 1);
});

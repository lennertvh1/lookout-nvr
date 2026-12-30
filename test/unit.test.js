import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { addMoment } from '../server/camera.js';
import { Fmp4Splitter } from '../server/fmp4.js';
import { FRAME, FRAME_BYTES, insidePolygon, MotionDetector } from '../server/motion.js';
import { Objects, Watch } from '../server/moving.js';
import { Onvif, parseProbeMatch, streams } from '../server/onvif.js';

const encode = (codec, extra) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=10:d=4', '-f', 'lavfi', '-i', 'sine=d=4', '-c:v', codec, ...extra, '-pix_fmt', 'yuv420p', '-c:a', 'aac',
  '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof+delay_moov+frag_keyframe', '-frag_duration', '200000', 'pipe:1'], { maxBuffer: 1e8 });
for (const [codec, extra, want] of [['libx264', ['-g', '20', '-bf', '0'], /avc1\.[0-9a-f]{6}, mp4a\.40\.2/], ['libx265', ['-x265-params', 'keyint=20:log-level=none', '-tag:v', 'hvc1'], /hvc1\.1\.6\.L\d+\.90, mp4a/]]) {
  test(`splits ${codec} into fragments whatever the chunk size`, () => {
    const data = encode(codec, extra);
    for (const size of [1, 777, 65536].slice(codec === 'libx264' ? 0 : 1)) {
      let init, info; const frags = [];
      const s = new Fmp4Splitter({ onInit: (b, i) => { init = b; info = i; }, onFragment: (b, key) => frags.push([b, key]) });
      for (let i = 0; i < data.length; i += size) s.push(data.subarray(i, i + size));
      assert.match(info.mime, want);
      assert.deepEqual([info.width, info.height], [320, 240]);
      assert.equal(frags.filter((f) => f[1]).length, 2, 'one keyframe fragment per 2 seconds');
      assert.ok(frags[0][1]); assert.ok(frags.length > 10);
      assert.ok(init.length + frags.reduce((n, f) => n + f[0].length, 0) <= data.length);
    }
  });
}

const frame = (paint = []) => { const f = Buffer.alloc(FRAME_BYTES, 90); for (const [x, y, w, h, v] of paint) for (let r = y; r < y + h; r++) f.fill(v, (r * FRAME + x) * 3, (r * FRAME + x + w) * 3); return f; };
test('motion: finds a moving block, with its position', () => {
  const m = new MotionDetector({ width: 1280, height: 720 });
  assert.equal(m.process(frame()).active, false);
  assert.equal(m.process(frame()).active, false);
  const r = m.process(frame([[200, 100, 48, 48, 220]]));
  assert.equal(r.active, true);
  assert.ok(Math.abs(r.box[0] - 200 / 416) < 0.03);
});
test('motion: a light switched on is not motion', () => {
  const m = new MotionDetector({ width: 1280, height: 720 });
  m.process(frame());
  assert.equal(m.process(frame([[0, 0, 416, 234, 200]])).active, false);
  assert.equal(m.process(frame([[0, 0, 416, 234, 200]])).active, false);
});
test('motion: only counts inside zones', () => {
  const zones = [{ name: 'Gate', points: [[0, 0], [0.4, 0], [0.4, 1], [0, 1]] }];
  const m = new MotionDetector({ width: 1280, height: 720, zones });
  m.process(frame());
  assert.equal(m.process(frame([[300, 100, 48, 48, 220]])).active, false);
  assert.deepEqual(m.process(frame([[60, 100, 48, 48, 220]])).zones, ['Gate']);
  assert.ok(insidePolygon(0.2, 0.5, zones[0].points));
});

test('motion: ignored areas do not count, whatever else is drawn', () => {
  const m = new MotionDetector({ width: 1280, height: 720, zones: [{ name: 'Tree', kind: 'exclude', points: [[0.5, 0], [1, 0], [1, 1], [0.5, 1]] }] });
  m.process(frame());
  assert.equal(m.process(frame([[300, 100, 48, 48, 220]])).active, false);
  assert.equal(m.process(frame([[60, 100, 48, 48, 220]])).active, true);
  assert.ok(m.isIgnored([0.7, 0.2, 0.8, 0.6])); assert.ok(!m.isIgnored([0.1, 0.2, 0.2, 0.6]));
});

test('activity: joins nearby moments and splits distant ones', () => {
  const a = {};
  for (const t of [1000, 1200, 1400, 5000, 5200]) addMoment(a, 'motion', t, 1000);
  addMoment(a, 'person', 5000, 2500);
  assert.deepEqual(a, { motion: [[1000, 1400], [5000, 5200]], person: [[5000, 5200]] });
});

test('ONVIF: reads a discovery answer', () => {
  const d = parseProbeMatch('<a:Env><d:Scopes>onvif://www.onvif.org/name/Front%20Cam onvif://www.onvif.org/hardware/X100</d:Scopes><d:XAddrs>http://[fe80::1]/onvif http://10.0.0.5/onvif/device_service</d:XAddrs></a:Env>', '10.0.0.5');
  assert.deepEqual(d, { address: '10.0.0.5', url: 'http://10.0.0.5/onvif/device_service', name: 'Front Cam', model: 'X100' });
});
test('ONVIF: signs in and lists streams, largest first', async (t) => {
  const moves = [];
  const srv = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    const send = (x, code = 200) => { res.writeHead(code); res.end(`<s:Envelope xmlns:s="x"><s:Body>${x}</s:Body></s:Envelope>`); };
    if (b.includes('GetSystemDateAndTime')) return send('<tds:R><tt:UTCDateTime><tt:Time><tt:Hour>1</tt:Hour><tt:Minute>2</tt:Minute><tt:Second>3</tt:Second></tt:Time><tt:Date><tt:Year>2020</tt:Year><tt:Month>5</tt:Month><tt:Day>6</tt:Day></tt:Date></tt:UTCDateTime></tds:R>');
    const [, digest] = b.match(/PasswordDigest">([^<]+)/), [, nonce] = b.match(/Base64Binary">([^<]+)/), [, created] = b.match(/<Created[^>]*>([^<]+)/);
    assert.ok(created.startsWith('2020-05-06T01:02'), 'uses the camera clock');
    if (crypto.createHash('sha1').update(Buffer.concat([Buffer.from(nonce, 'base64'), Buffer.from(`${created}p@ss`)])).digest('base64') !== digest) return send('<s:Fault><s:Code>ter:NotAuthorized</s:Code></s:Fault>', 400);
    if (/ContinuousMove|<Stop|GotoPreset|SetPreset/.test(b)) { moves.push(b.match(/<Body>|<s:Body>([\s\S]*)<\/s:Body>/)[1]); return send('<r/>'); }
    if (b.includes('GetPresets')) return send('<tptz:Preset token="1"><tt:Name>Gate &amp; path</tt:Name></tptz:Preset><tptz:Preset token="2"><tt:Name/></tptz:Preset>');
    if (b.includes('GetCapabilities')) return send(`<tds:R><tt:PTZ><tt:XAddr>http://127.0.0.1:${srv.address().port}/ptz</tt:XAddr></tt:PTZ><tt:Media><tt:XAddr>http://127.0.0.1:${srv.address().port}/media</tt:XAddr></tt:Media></tds:R>`);
    if (b.includes('GetProfiles')) return send(['s', 'm'].map((k) => `<trt:Profiles fixed="true" token="${k}"><tt:Name>${k}</tt:Name><tt:VideoEncoderConfiguration token="e"><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>${k === 's' ? 640 : 2560}</tt:Width><tt:Height>360</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration><tt:PTZConfiguration token="z"><tt:Name>z</tt:Name></tt:PTZConfiguration></trt:Profiles>`).join(''));
    send(`<trt:R><trt:MediaUri><tt:Uri>rtsp://10.0.0.5/x?a=1&amp;b=${b.match(/ProfileToken>(\w)/)[1]}</tt:Uri></trt:MediaUri></trt:R>`);
  }).listen(0);
  t.after(() => srv.close());
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${srv.address().port}/onvif`;
  const r = await streams(url, 'admin', 'p@ss'), s = r.streams;
  assert.equal(r.ptz, true); assert.ok(r.onvif.startsWith('http://admin:p%40ss@'));
  const o = await new Onvif(r.onvif).connect();
  await o.move(0.5, 0, 0); await o.stop(); await o.goto('1');
  assert.match(moves[0], /ContinuousMove.*<PanTilt x="0.5" y="0".*PT2S/); assert.match(moves[1], /<Stop/); assert.match(moves[2], /PresetToken>1</);
  assert.deepEqual(await o.presets(), [{ token: '1', name: 'Gate & path' }, { token: '2', name: 'Position 2' }]);
  assert.deepEqual(s.map((x) => x.width), [2560, 640]);
  assert.equal(s[0].url, 'rtsp://admin:p%40ss@10.0.0.5/x?a=1&b=m');
  await assert.rejects(streams(url, 'admin', 'wrong'), /refused/);
});

const run = (pictures, watch) => pictures.map((p, i) => watch.frame(frame(p), i * 200).moving);
const watcher = () => new Watch(new MotionDetector({ width: 1280, height: 720 }));
test('moving: something that travels counts, rain and a flickering spot do not', () => {
  const walk = run([[], [], ...Array.from({ length: 12 }, (_, i) => [[40 + i * 14, 100, 24, 48, 220]])], watcher());
  assert.ok(walk.some(Boolean)); assert.ok(walk.find(Boolean).box[2] < 0.6);
  let n = 7; const drop = () => [(n = (n * 16807) % 2147483647) % 390, (n = (n * 16807) % 2147483647) % 190];
  assert.ok(!run([[], [], ...Array.from({ length: 200 }, () => [[...drop(), 16, 40, 230], [...drop(), 24, 24, 230]])], watcher()).some(Boolean));
  assert.ok(!run([[], [], ...Array.from({ length: 40 }, (_, i) => (i % 3 ? [[200, 100, 32, 32, 220]] : []))], watcher()).some(Boolean));
});
test('moving: a parked car is not reported, also when partly hidden; driving off and arriving is', () => {
  const o = new Objects(), car = (x0, y0, x1, y1, d = 0) => [{ label: 'vehicle', score: 0.6, box: [x0 + d, y0 - d, x1 - d, y1] }];
  let t = 0;
  for (let i = 0; i < 50; i++) assert.equal(o.see(car(0.04, 0.39, 0.64, 0.99, (i % 3) / 200), t += 400).length, 0);
  assert.equal(o.see(car(0.25, 0.39, 0.63, 0.98), t += 400).length, 0, 'someone stands in front of it');
  assert.equal(o.see(car(0.04, 0.39, 0.64, 0.99), t += 36e5).length, 0, 'an hour later');
  let seen = 0; for (let i = 1; i < 12; i++) seen += o.see(car(0.04 + i * 0.04, 0.39, Math.min(1, 0.64 + i * 0.04), 0.99), t += 400).length;
  assert.ok(seen >= 5, `drives off (${seen})`);
  seen = 0; for (let i = 0; i < 8; i++) seen += o.see(car(0.85 - i * 0.05, 0.1, 0.99 - i * 0.05, 0.25), t += 400).length;
  assert.ok(seen >= 6, `arrives (${seen})`);
});
test('moving: headlights of a car outside the zone are dropped, other motion is told after a moment', () => {
  const zones = [{ name: 'Drive', points: [[0, 0.5], [1, 0.5], [1, 1], [0, 1]] }];
  for (const car of [true, false]) {
    const w = new Watch(new MotionDetector({ width: 1280, height: 720, zones })), told = [];
    for (let i = 0; i < 60; i++) {
      const t = i * 200, r = w.frame(frame(i > 4 && i < 20 ? [[i * 14, 150, 24, 48, 220]] : []), t, { sees: true });
      if (r.look) assert.equal(w.found(car && i > 12 && i < 20 ? [{ label: 'vehicle', score: 0.8, box: [i * 0.03, 0.1, i * 0.03 + 0.2, 0.3] }] : [], r.maybe, t).length, 0);
      if (r.moving) told.push(r.moving);
    }
    assert.equal(told.length, car ? 0 : 1);
    if (!car) { assert.ok(told[0].start <= 1200); assert.deepEqual(told[0].zones, ['Drive']); }
  }
});

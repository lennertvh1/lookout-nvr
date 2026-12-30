// One camera: runs ffmpeg, keeps the recording index, fans out live video, turns motion into events.
import { spawn, execFile } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { DATA, HWACCEL, RECORDINGS, ROOT, RUN, SEGMENT_SECONDS, THUMBS } from './config.js';
import { get, run } from './db.js';
import { plan } from './plan.js';
import { bus } from './bus.js';
import { Fmp4Splitter } from './fmp4.js';
import { FRAME, FRAME_BYTES, insidePolygon, MotionDetector } from './motion.js';
import { Watch } from './moving.js';
import { Onvif } from './onvif.js';
import { detect, detector } from './detect.js';

export const DEFAULT_CONFIG = {
  enabled: true, recording: 'default', sensitivity: 50,
  detections: ['motion', 'person', 'vehicle', 'animal'], zones: [], audio: true, transcode: false,
};
const FPS = 5;
const EVENT_IDLE = 6000;       // quiet time that closes an event
const EVENT_MAX = 5 * 60000;   // long events are split
const PRIORITY = ['person', 'vehicle', 'animal', 'motion'];
const redact = (s) => String(s).replace(/(\w+:\/\/)[^@\s/]*@/g, '$1***@');
const explain = (s) => (/401|403|authoriz/i.test(s) ? 'The camera refused the username or password'
  : /404|not found/i.test(s) ? 'The camera is reachable, but this stream does not exist'
  : /refused/i.test(s) ? 'The camera refused the connection. Check the address and port.'
  : /timed? ?out|no route|unreachable/i.test(s) ? 'The camera does not answer. Check that it is on and connected.'
  : /resolve|name or service/i.test(s) ? 'This camera address is unknown on your network' : redact(s));

// A see-through picture with black polygons, laid over the video before anything is stored or shown.
export function privacyMask(width, height, zones) {
  const px = Buffer.alloc(width * height * 4);
  for (const { points } of zones) {
    const xs = points.map((p) => p[0] * width), ys = points.map((p) => p[1] * height);
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(width, Math.ceil(Math.max(...xs)));
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(height, Math.ceil(Math.max(...ys))); y++)
      for (let x = x0; x < x1; x++) if (insidePolygon((x + 0.5) / width, (y + 0.5) / height, points)) px[(y * width + x) * 4 + 3] = 255;
  }
  return Buffer.concat([Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), px]);
}

export function inputArgs(url) {
  if (url.startsWith('demo:')) return ['-re', '-stream_loop', '-1', '-i', path.join(ROOT, 'demo', `${url.slice(5)}.mp4`)];
  if (/^rtsps?:/i.test(url)) return ['-rtsp_transport', 'tcp', '-timeout', '10000000', '-i', url];
  return ['-rw_timeout', '10000000', '-i', url];
}
export function probe(url) {
  const args = inputArgs(url).filter((a) => a !== '-re');
  const i = args.indexOf('-stream_loop'); if (i >= 0) args.splice(i, 2);
  return new Promise((resolve, reject) => {
    execFile('ffprobe', ['-v', 'error', ...args, '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate', '-of', 'json'],
      { timeout: 20000 }, (err, out, stderr) => {
        if (err) return reject(new Error(err.killed ? 'The camera did not answer in time' : explain(stderr.trim().split('\n').pop() || 'Could not open the stream')));
        const streams = JSON.parse(out).streams || [];
        const v = streams.find((s) => s.codec_type === 'video' && s.width);
        if (!v) return reject(new Error('The stream has no video'));
        const [n, d] = (v.avg_frame_rate || '0/1').split('/').map(Number);
        resolve({ codec: v.codec_name, width: v.width, height: v.height, fps: d ? Math.round(n / d) : 0, audio: streams.some((s) => s.codec_type === 'audio') });
      });
  });
}

class LiveStream {
  constructor() { this.clients = new Set(); this.reset(); }
  reset() { this.init = null; this.info = null; this.gop = []; this.gopBytes = 0; }
  setInit(init, info) { this.reset(); this.init = init; this.info = info; for (const c of this.clients) this.#start(c); }
  #start(c) {
    c.synced = false;
    c.ws.send(JSON.stringify({ type: 'init', mime: this.info.mime }));
    c.ws.send(this.init);
    if (this.gop.length) { for (const f of this.gop) c.ws.send(f); c.synced = true; }
  }
  fragment(buf, key) {
    if (key) { this.gop = []; this.gopBytes = 0; }
    if (key || this.gop.length) { this.gop.push(buf); this.gopBytes += buf.length; }
    if (this.gopBytes > 24e6) { this.gop = []; this.gopBytes = 0; }
    for (const c of this.clients) {
      if (c.ws.bufferedAmount > 6e6) c.synced = false; // slow viewer: skip ahead to the next keyframe
      else if (key) c.synced = true;
      if (c.synced) c.ws.send(buf);
    }
  }
  add(ws) {
    const c = { ws, synced: false };
    this.clients.add(c);
    ws.on('close', () => this.clients.delete(c));
    if (this.init) this.#start(c);
  }
}

// Remembers when something was seen, joining moments that lie close together.
export function addMoment(activity, label, t, join) {
  const list = (activity[label] ||= []), last = list.at(-1);
  if (last && t - last[1] <= join) last[1] = Math.max(last[1], t); else list.push([t, t + 200]);
}

export class Camera {
  constructor(row) {
    this.id = row.id;
    this.live = { high: new LiveStream(), low: new LiveStream() };
    this.status = 'connecting'; this.error = ''; this.info = null;
    this.procs = new Set(); this.pending = new Set(); this.failures = 0; this.bytes = 0; this.bitrate = 0;
    this.event = null; this.stopped = true;
    this.dir = path.join(RUN, String(row.id));
    this.snapshot = path.join(this.dir, 'snapshot.jpg');
    this.load(row);
    this.watchdog = setInterval(() => this.#watch(), 5000);
  }
  load(row) {
    this.name = row.name; this.main = row.main_url; this.sub = row.sub_url; this.onvif = row.onvif; this.ord = row.ord;
    this.config = { ...DEFAULT_CONFIG, ...JSON.parse(row.config) };
    this.motion?.setOptions(this.config);
  }
  setStatus(status, error = '') {
    if (this.status === status && this.error === error) return;
    this.onlineSince = status === 'online' ? Date.now() : null;
    this.status = status; this.error = error;
    bus.emit('push', { type: 'camera', id: this.id, status, error, info: this.info });
  }

  async start() {
    this.stopped = false;
    const gen = (this.gen = (this.gen || 0) + 1);
    if (!this.config.enabled) return this.setStatus('disabled');
    this.setStatus('connecting', this.error);
    this.findPtz();
    try {
      const info = await probe(this.main);
      const subInfo = this.sub ? await probe(this.sub).catch(() => null) : null;
      if (gen !== this.gen || this.stopped) return;
      this.info = info;
      this.subFailed = !!this.sub && !subInfo;
      await fsp.rm(this.dir, { recursive: true, force: true });
      await fsp.mkdir(this.dir, { recursive: true });
      const small = subInfo || info;
      this.motion = new MotionDetector({ width: small.width, height: small.height, ...this.config });
      if (this.watch) this.watch.use(this.motion); else this.watch = new Watch(this.motion);
      this.lastData = Date.now(); this.segEnd = 0;
      if (subInfo) { this.#spawn(this.main, info, 'high', true, false, gen); this.#spawn(this.sub, subInfo, 'low', false, true, gen); }
      else this.#spawn(this.main, info, 'high', true, true, gen);
    } catch (e) { if (gen === this.gen && !this.stopped) this.#retry(e.message); }
  }
  async stop() {
    this.stopped = true; this.gen = (this.gen || 0) + 1;
    clearTimeout(this.timer);
    this.#kill();
    await Promise.all([...this.procs].map((p) => new Promise((r) => (p.exitCode !== null || p.signalCode ? r() : p.once('close', r)))));
    await new Promise((r) => setImmediate(r));
    await Promise.all(this.pending);
    this.#closeEvent(Date.now());
    for (const q of Object.values(this.live)) q.reset();
  }
  async restart() { await this.stop(); this.failures = 0; this.error = ''; await this.start(); }
  destroy() { clearInterval(this.watchdog); return this.stop(); }

  // Optional: a camera without ONVIF or without a motor simply has no controls.
  async findPtz() {
    if (this.ptzFor === this.onvif && this.ptz) return;
    this.ptz = null; this.ptzFor = this.onvif; this.ptzError = '';
    if (!this.onvif) return;
    const url = this.onvif;
    try {
      const o = new Onvif(url); await o.connect();
      if (this.onvif !== url) return;
      if (o.ptz) this.ptz = o; else this.ptzError = 'This camera has no pan, tilt or zoom';
    } catch (e) { if (this.onvif === url) this.ptzError = e.message; }
    bus.emit('push', { type: 'cameras' });
  }

  #kill() { for (const p of this.procs) { p.kill('SIGTERM'); setTimeout(() => p.exitCode === null && !p.signalCode && p.kill('SIGKILL'), 3000).unref(); } }
  #retry(msg) {
    clearTimeout(this.timer);
    this.#closeEvent(Date.now());
    for (const q of Object.values(this.live)) q.reset();
    this.setStatus('offline', msg);
    this.timer = setTimeout(() => this.start(), Math.min(20000, 2000 * 2 ** this.failures++));
  }
  #watch() {
    if (this.status !== 'online') return;
    this.bitrate = Math.round((this.bytes * 8) / 5); this.bytes = 0;
    if (Date.now() - this.lastData > 15000) { this.stallMsg = 'The video stream stopped'; this.#kill(); }
  }

  #spawn(url, info, quality, record, analyse, gen) {
    const { config } = this;
    const native = ['h264', 'hevc'].includes(info.codec);
    const secret = config.zones.filter((z) => z.kind === 'privacy');
    const copy = native && !config.transcode && !secret.length;
    const tag = copy && info.codec === 'hevc' ? ['-tag:v', 'hvc1'] : [];
    const video = copy ? ['-c:v', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-crf', '23',
      '-g', String((info.fps || 15) * 2), '-sc_threshold', '0'];
    const recording = record && plan(config).mode !== 'never';
    // With privacy zones every output takes its video from the masked picture, never from the camera directly.
    let graph = '', pads = 0;
    const source = (filter) => {
      if (!secret.length) return filter ? ['-map', '0:v:0', '-vf', filter] : ['-map', '0:v:0'];
      const n = pads++;
      if (filter) graph += `;[v${n}]${filter}[f${n}]`;
      return ['-map', filter ? `[f${n}]` : `[v${n}]`];
    };
    const maps = () => (config.audio && info.audio ? [...source(), '-map', '0:a:0', '-c:a', 'aac', '-b:a', '64k', '-ar', '48000', '-ac', '1'] : source());
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (HWACCEL && analyse) args.push('-hwaccel', HWACCEL);
    args.push(...inputArgs(url));
    const out = [];
    out.push(...maps(), ...video, ...tag, '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof+delay_moov+frag_keyframe', '-frag_duration', '200000', 'pipe:1');
    if (recording) {
      out.push(...maps(), ...video, '-f', 'segment', '-segment_time', String(SEGMENT_SECONDS), '-segment_format', 'mpegts', '-reset_timestamps', '1',
        '-segment_list', 'pipe:3', '-segment_list_type', 'csv', '-segment_list_size', '0', '-y', path.join(this.dir, `rec-${gen}-%08d.ts`));
    }
    if (analyse) {
      out.push(...source(`fps=${FPS},scale=${FRAME}:${FRAME}:force_original_aspect_ratio=decrease,pad=${FRAME}:${FRAME}:0:0:color=0x727272`), '-an',
        '-pix_fmt', 'bgr24', '-f', 'rawvideo', 'pipe:4');
      out.push(...source(`fps=${FPS},scale='min(1280,iw)':-2`), '-an', '-q:v', '4', '-f', 'image2', '-update', '1', '-atomic_writing', '1', '-y', this.snapshot);
    }
    if (secret.length) {
      const file = path.join(this.dir, `mask-${quality}.pam`);
      fs.writeFileSync(file, privacyMask(info.width, info.height, secret));
      args.push('-i', file, '-filter_complex', `[0:v:0][1:v]overlay=eof_action=repeat:format=auto,format=yuv420p,split=${pads}${Array.from({ length: pads }, (_, i) => `[v${i}]`).join('')}${graph}`);
    }
    args.push(...out);
    const p = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
    this.procs.add(p);
    const live = this.live[quality];
    const splitter = new Fmp4Splitter({
      onInit: (init, i) => {
        if (gen !== this.gen) return;
        live.setInit(init, i);
        this.failures = 0;
        this.setStatus('online');
      },
      onFragment: (buf, key) => gen === this.gen && live.fragment(buf, key),
    });
    p.stdout.on('data', (d) => {
      this.lastData = Date.now();
      if (quality === 'high') this.bytes += d.length;
      try { splitter.push(d); } catch (e) { this.stallMsg = e.message; p.kill('SIGKILL'); }
    });
    readline.createInterface({ input: p.stdio[3] }).on('line', (l) => {
      const job = this.#segment(l, copy ? info.codec : 'h264').catch((e) => console.error(`[${this.name}] segment:`, e.message)).then(() => this.pending.delete(job));
      this.pending.add(job);
    });
    let frame = Buffer.allocUnsafe(FRAME_BYTES), fill = 0;
    p.stdio[4].on('data', (d) => {
      let o = 0;
      while (o < d.length) {
        const n = d.copy(frame, fill, o, Math.min(d.length, o + FRAME_BYTES - fill));
        fill += n; o += n;
        if (fill === FRAME_BYTES) { if (gen === this.gen) this.#frame(frame); frame = Buffer.allocUnsafe(FRAME_BYTES); fill = 0; }
      }
    });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    p.on('error', (e) => { err = e.message; });
    p.on('close', () => {
      this.procs.delete(p);
      if (gen !== this.gen || this.stopped) return;
      this.gen++; // ignore the sibling process and any late callbacks
      this.#kill();
      const msg = this.stallMsg || explain(err.trim().split('\n').pop()) || 'The camera closed the connection';
      this.stallMsg = '';
      this.#retry(msg);
    });
  }

  // ffmpeg reports "file,start,end" in stream time each time it finishes a file.
  async #segment(line, codec) {
    const [name, s, e] = line.split(',');
    const src = path.join(this.dir, path.basename(name)), dur = Math.round((e - s) * 1000);
    const now = Date.now();
    if (!(dur > 200)) return fsp.rm(src, { force: true });
    // Chain segments so a recording has no hairline gaps; re-anchor when the camera clock drifts.
    let start = now - dur;
    if (this.segEnd && Math.abs(this.segEnd - start) < 2000) start = this.segEnd;
    const end = start + dur;
    this.segEnd = end;
    const d = new Date(start).toISOString();
    const rel = path.join(String(this.id), d.slice(0, 10), d.slice(11, 13), `${start}.ts`), dst = path.join(RECORDINGS, rel);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    await fsp.rename(src, dst).catch(async (err) => {
      if (err.code !== 'EXDEV') throw err; // recordings on another disk
      await fsp.copyFile(src, dst); await fsp.rm(src, { force: true });
    });
    const { size } = await fsp.stat(dst);
    run('INSERT INTO segments(camera_id,start,end,path,bytes,codec) VALUES(?,?,?,?,?,?)', this.id, start, end, rel, size, codec);
    bus.emit('push', { type: 'segment', camera: this.id, start, end });
  }

  #frame(frame) {
    const now = Date.now(), wants = this.config.detections;
    if (!wants.length) return;
    const ev = this.event, watch = this.watch;
    if (ev && (now - ev.last > EVENT_IDLE || now - ev.start > EVENT_MAX)) this.#closeEvent(ev.last + 1000);
    const { moving, maybe, look } = watch.frame(frame, now, { busy: !!this.event?.id, sees: detector.ready && wants.some((w) => w !== 'motion') });
    if (watch.held?.at === now) watch.held.shot = fsp.readFile(this.snapshot).catch(() => null);
    if (moving) {
      const e = this.#open(now, moving.start);
      e.last = moving.times.at(-1);
      for (const t of moving.times) addMoment(e.activity, 'motion', t, 1000);
      moving.zones.forEach((z) => e.zones.add(z));
      if (wants.includes('motion')) this.#publish(e, 'motion', moving.score, moving.box, moving.zones, moving.shot);
    }
    if (!look || !detector.ready || !wants.some((w) => w !== 'motion')) return;
    const { motion } = this, shot = maybe.length ? fsp.readFile(this.snapshot).catch(() => null) : null; // the picture that belongs to this frame
    detect(frame, motion.contentW, motion.contentH, 0.3).then((found) => {
      if (!found) { watch.nextCalm = 0; return; }
      if (watch !== this.watch || motion !== this.motion || this.stopped) return;
      for (const f of watch.found(found, maybe, now)) if (wants.includes(f.label) && !motion.isIgnored(f.box)) {
        const h = watch.take(), e = this.#open(now, h ? h.start : now);
        for (const t of h?.times || []) addMoment(e.activity, 'motion', t, 1000);
        e.last = Math.max(e.last, now);
        addMoment(e.activity, f.label, now, 2500);
        this.#publish(e, f.label, f.score, f.box, motion.zonesAt(f.box), shot);
      }
    });
  }
  #open(now, start) {
    return (this.event ||= { start: Math.max(start, now - 6000), last: now, labels: {}, zones: new Set(), score: 0, box: null, id: null, seen: {}, activity: {} });
  }
  #publish(e, label, score, box, zonesNow, shot) {
    const type = PRIORITY.find((p) => p === label || p in e.labels);
    // The best picture is a confident, large subject that is fully in view.
    const [x0, y0, x1, y1] = box, cut = x0 < 0.01 || y0 < 0.01 || x1 > 0.99 || y1 > 0.99;
    const quality = score * Math.sqrt((x1 - x0) * (y1 - y0)) * (cut ? 0.4 : 1);
    const isNew = !(label in e.labels);
    const seen = (e.seen[label] ||= new Set()), entered = zonesNow.some((z) => !seen.has(z));
    zonesNow.forEach((z) => { seen.add(z); e.zones.add(z); });
    const tell = () => bus.emit('detection', { id: e.id, camera: this.id, cameraName: this.name, type: label, start: e.start, zones: [...seen] });
    if (!isNew && quality < e.labels[label] * 1.15) { if (entered && e.id) tell(); return; }
    e.labels[label] = quality;
    const lead = label === type; // the picture shows the most important thing seen
    if (lead) { e.box = box; e.score = score; }
    const labels = JSON.stringify(PRIORITY.filter((p) => p in e.labels)), zones = JSON.stringify([...e.zones]);
    if (!e.id) {
      e.id = Number(run('INSERT INTO events(camera_id,start,type,labels,zones,score,box) VALUES(?,?,?,?,?,?,?)',
        this.id, e.start, type, labels, zones, e.score, JSON.stringify(e.box)).lastInsertRowid);
    } else run('UPDATE events SET type=?, labels=?, zones=?, score=?, box=? WHERE id=?', type, labels, zones, e.score, JSON.stringify(e.box), e.id);
    const id = e.id;
    const done = () => {
      this.#push(id);
      if (isNew || entered) tell();
    };
    if (lead) Promise.resolve(shot || fsp.readFile(this.snapshot).catch(() => null)).then((jpg) => { if (!jpg) throw new Error('no picture yet'); return fsp.writeFile(path.join(THUMBS, `${id}.jpg`), jpg); }).then(() => { run('UPDATE events SET thumb=1 WHERE id=?', id); }, () => {}).then(done);
    else done();
  }
  #push(id) {
    if (this.event?.id === id) run('UPDATE events SET activity=? WHERE id=?', JSON.stringify(this.event.activity), id);
    const row = get('SELECT * FROM events WHERE id=?', id);
    if (row) bus.emit('push', { type: 'event', event: eventJson(row) });
  }
  #closeEvent(end) {
    const e = this.event;
    this.event = null;
    if (!e?.id) return;
    run('UPDATE events SET end=?, zones=?, activity=? WHERE id=?', Math.max(end, e.start + 1000), JSON.stringify([...e.zones]), JSON.stringify(e.activity), e.id);
    this.#push(e.id);
  }
}

export const eventJson = (r) => ({ id: r.id, camera: r.camera_id, start: r.start, end: r.end, type: r.type,
  labels: JSON.parse(r.labels), zones: JSON.parse(r.zones), score: r.score, box: r.box && JSON.parse(r.box), activity: JSON.parse(r.activity), thumb: !!r.thumb });

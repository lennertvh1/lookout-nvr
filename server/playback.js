import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { RECORDINGS, TMP } from './config.js';
import { all, get } from './db.js';
import { Fmp4Splitter } from './fmp4.js';

const GAP = 1500;
const list = (segs) => 'ffconcat version 1.0\n' + segs.map((s) => `file 'file:${path.join(RECORDINGS, s.path).replaceAll("'", "'\\''")}'\nduration ${(s.end - s.start) / 1000}\n`).join('');
const tag = (codec) => (codec === 'hevc' ? ['-tag:v', 'hvc1'] : []);

// Streams footage from the segment that holds `t` (or the first one after it) until the next gap.
export function play(res, cameraId, t) {
  const first = get('SELECT * FROM segments WHERE camera_id=? AND end>? ORDER BY start LIMIT 1', cameraId, t);
  if (!first) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"No recording after this time"}'); }
  const segs = [];
  for (const s of all('SELECT * FROM segments WHERE camera_id=? AND start>=? ORDER BY start LIMIT 180', cameraId, first.start)) {
    const prev = segs.at(-1);
    if (prev && (s.start - prev.end > GAP || s.codec !== prev.codec)) break;
    segs.push(s);
  }
  const p = spawn('ffmpeg', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'concat', '-safe', '0', '-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0?',
    '-c', 'copy', '-bsf:a', 'aac_adtstoasc', ...tag(first.codec), '-f', 'mp4', '-movflags', 'empty_moov+default_base_moof+delay_moov+frag_keyframe', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
  p.stdin.on('error', () => {});
  p.stdin.end(list(segs));
  const send = (b) => { if (!res.write(b)) { p.stdout.pause(); res.once('drain', () => p.stdout.resume()); } };
  const split = new Fmp4Splitter({
    onInit: (b, info) => {
      res.writeHead(200, { 'content-type': 'video/mp4', 'cache-control': 'no-store', 'x-mime': info.mime, 'x-start': first.start, 'x-end': segs.at(-1).end });
      send(b);
    },
    onFragment: send,
  });
  p.stdout.on('data', (d) => { try { split.push(d); } catch { p.kill('SIGKILL'); } });
  p.on('error', () => res.destroy());
  p.on('close', () => { if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"This recording could not be read"}'); } else res.end(); });
  res.on('close', () => p.kill('SIGKILL'));
}

export async function exportClip(res, cam, start, end) {
  const segs = all('SELECT * FROM segments WHERE camera_id=? AND end>? AND start<? ORDER BY start', cam.id, start, end);
  if (!segs.length) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"Nothing was recorded in this period"}'); }
  const out = path.join(TMP, `${crypto.randomUUID()}.mp4`);
  try {
    const recorded = segs.reduce((n, s) => n + Math.min(s.end, end) - Math.max(s.start, start), 0);
    const p = spawn('ffmpeg', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'concat', '-safe', '0', '-i', 'pipe:0',
      '-ss', String(Math.max(0, start - segs[0].start) / 1000), '-t', String(recorded / 1000), '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', ...tag(segs[0].codec),
      '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    p.stdin.on('error', () => {}); p.stdin.end(list(segs));
    res.on('close', () => p.kill('SIGKILL'));
    const code = await new Promise((r) => { p.on('close', r); p.on('error', () => r(1)); });
    if (code !== 0) throw new Error(err.trim().split('\n').pop() || 'Export failed');
    const { size } = await fsp.stat(out);
    const name = `${cam.name.replace(/[^\w-]+/g, '_')}_${new Date(start).toISOString().slice(0, 19).replace(/:/g, '-')}Z.mp4`;
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'content-disposition': `attachment; filename="${name}"` });
    await new Promise((r) => { const s = fs.createReadStream(out); s.on('close', r); res.on('close', () => s.destroy()); s.pipe(res); });
  } finally { await fsp.rm(out, { force: true }); }
}

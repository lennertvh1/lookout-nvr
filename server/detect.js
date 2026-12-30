// Object recognition with YOLOX-Tiny (Apache-2.0) on the CPU. Optional: without the
// runtime or the model file the recorder falls back to plain motion events.
import fs from 'node:fs';
import { MODEL } from './config.js';
import { FRAME } from './motion.js';

const CLASSES = { 0: 'person', 1: 'vehicle', 2: 'vehicle', 3: 'vehicle', 5: 'vehicle', 7: 'vehicle',
  14: 'animal', 15: 'animal', 16: 'animal', 17: 'animal', 18: 'animal', 19: 'animal', 21: 'animal' };
let ort, session, busy = false;
export const detector = { ready: false, reason: 'Starting', avgMs: 0 };

export async function initDetector() {
  if (!fs.existsSync(MODEL)) { detector.reason = 'Model file not installed. Run “npm run model”.'; return; }
  try {
    ort = await import('onnxruntime-node');
    ort = ort.default || ort;
    session = await ort.InferenceSession.create(MODEL, { intraOpNumThreads: 2, logSeverityLevel: 3 });
    detector.ready = true; detector.reason = '';
  } catch (e) { detector.reason = `Could not load: ${e.message.split('\n')[0]}`; }
}

const GRID = [];
for (const s of [8, 16, 32]) for (let y = 0; y < FRAME / s; y++) for (let x = 0; x < FRAME / s; x++) GRID.push([x, y, s]);

const iou = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const i = w * h;
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
};

// One picture at a time over all cameras; a busy detector returns null and the caller tries a later frame.
export async function detect(frame, contentW, contentH, minScore = 0.45) {
  if (!detector.ready || busy) return null;
  busy = true;
  const t0 = performance.now();
  try {
    const n = FRAME * FRAME, input = new Float32Array(n * 3);
    for (let i = 0, p = 0; i < n; i++, p += 3) { input[i] = frame[p]; input[n + i] = frame[p + 1]; input[2 * n + i] = frame[p + 2]; }
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, FRAME, FRAME]) });
    const d = out[session.outputNames[0]].data, found = [];
    for (let i = 0; i < GRID.length; i++) {
      const o = i * 85, obj = d[o + 4];
      if (obj < minScore) continue;
      let best = 0, cls = -1;
      for (let c = 0; c < 80; c++) if (d[o + 5 + c] > best) { best = d[o + 5 + c]; cls = c; }
      const score = obj * best, label = CLASSES[cls];
      if (score < minScore || !label) continue;
      const [gx, gy, s] = GRID[i];
      const cx = (d[o] + gx) * s, cy = (d[o + 1] + gy) * s, w = Math.exp(d[o + 2]) * s, h = Math.exp(d[o + 3]) * s;
      const cl = (v, m) => Math.min(1, Math.max(0, v / m));
      found.push({ label, score, box: [cl(cx - w / 2, contentW), cl(cy - h / 2, contentH), cl(cx + w / 2, contentW), cl(cy + h / 2, contentH)] });
    }
    found.sort((a, b) => b.score - a.score);
    const keep = [];
    for (const f of found) if (!keep.some((k) => k.label === f.label && iou(k.box, f.box) > 0.45)) keep.push(f);
    const ms = performance.now() - t0;
    detector.avgMs = detector.avgMs ? detector.avgMs * 0.9 + ms * 0.1 : ms;
    return keep;
  } catch (e) {
    detector.ready = false; detector.reason = `Stopped: ${e.message}`;
    return null;
  } finally { busy = false; }
}

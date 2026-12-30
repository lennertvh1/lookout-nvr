import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx';
const SHA256 = '427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7';
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../models/yolox_tiny.onnx');
const res = await fetch(URL_);
if (!res.ok) throw new Error(`Download failed: ${res.status}`);
const buf = Buffer.from(await res.arrayBuffer());
if (crypto.createHash('sha256').update(buf).digest('hex') !== SHA256) throw new Error('Checksum mismatch, model not saved');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, buf);
console.log(`Saved ${out}`);

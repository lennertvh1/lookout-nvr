import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
export const RECORDINGS = path.resolve(process.env.RECORDINGS_DIR || path.join(DATA, 'recordings'));
export const THUMBS = path.join(DATA, 'thumbs');
export const RUN = path.join(DATA, 'run');
export const TMP = path.join(DATA, 'tmp');
export const MODEL = process.env.MODEL_PATH || path.join(ROOT, 'models', 'yolox_tiny.onnx');
export const PORT = Number(process.env.PORT || 7080);
export const HOST = process.env.HOST || '0.0.0.0';
export const HWACCEL = process.env.FFMPEG_HWACCEL || '';
export const SEGMENT_SECONDS = 10;

for (const d of [DATA, RECORDINGS, THUMBS]) fs.mkdirSync(d, { recursive: true });
// Only the server itself may do this, at its start: other scripts can load this file while it is recording.
export function clearTemporary() { for (const d of [RUN, TMP]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); } }

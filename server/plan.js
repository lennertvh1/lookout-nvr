// What to record and how long to keep it. The general settings apply, unless a camera has its own.
import { get, getSettings } from './db.js';

export const FOREVER = 36500; // days: only removed when the disk is full
export function plan(config, s = getSettings()) {
  const mode = !s.recordingEnabled ? 'never' : config.recording && config.recording !== 'default' ? config.recording : s.recording;
  const days = config.retentionDays ?? s.retentionDays;
  return { mode, days, detectionDays: s.detectionDays || days };
}
// What would be removed right away under other settings.
export function tooOld(list, s, now = Date.now()) {
  const out = { bytes: 0, detections: 0 };
  for (const { id, config } of list) {
    const p = plan(config, s);
    out.bytes += get('SELECT COALESCE(SUM(bytes),0) b FROM segments WHERE camera_id=? AND end<?', id, now - p.days * 86400e3).b;
    out.detections += get('SELECT COUNT(*) n FROM events WHERE camera_id=? AND COALESCE(end,start)<?', id, now - p.detectionDays * 86400e3).n;
  }
  return out;
}

// Enforces retention: age limits per camera, the disk budget, and "detections only" recording.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { RECORDINGS, THUMBS } from './config.js';
import { all, get, getSettings, run } from './db.js';
import { plan } from './plan.js';
import { cameras } from './manager.js';

export const PAD = 10000; // footage kept around an event
const removeSegments = async (rows) => {
  for (const r of rows) {
    await fsp.rm(path.join(RECORDINGS, r.path), { force: true });
    run('DELETE FROM segments WHERE id=?', r.id);
  }
};
export async function removeEvents(rows) {
  for (const r of rows) { await fsp.rm(path.join(THUMBS, `${r.id}.jpg`), { force: true }); run('DELETE FROM events WHERE id=?', r.id); }
}
export async function removeAll(cameraId, detections) {
  const ids = cameraId ? [cameraId] : all('SELECT id FROM cameras').map((r) => r.id);
  for (const id of ids) {
    await removeSegments(all('SELECT id,path FROM segments WHERE camera_id=?', id));
    if (detections) await removeEvents(all('SELECT id FROM events WHERE camera_id=? AND end IS NOT NULL', id));
  }
}
export async function diskUsage() {
  const s = await fsp.statfs(RECORDINGS);
  return { total: s.blocks * s.bsize, free: s.bavail * s.bsize, recordings: get('SELECT COALESCE(SUM(bytes),0) b FROM segments').b };
}

let running = false;
export async function sweep(now = Date.now()) {
  if (running) return;
  running = true;
  try {
    for (const cam of cameras.values()) {
      const { mode, days, detectionDays } = plan(cam.config);
      await removeSegments(all('SELECT id,path FROM segments WHERE camera_id=? AND end<?', cam.id, now - days * 86400e3));
      await removeEvents(all('SELECT id FROM events WHERE camera_id=? AND COALESCE(end,start)<?', cam.id, now - detectionDays * 86400e3));
      if (mode === 'events') {
        // Wait a minute, so an event that starts just after a segment can still claim it.
        for (const s of all('SELECT id,path,start,end FROM segments WHERE camera_id=? AND checked=0 AND end<?', cam.id, now - 60000)) {
          const hit = get('SELECT 1 x FROM events WHERE camera_id=? AND start<=? AND COALESCE(end,?)>=? LIMIT 1', cam.id, s.end + PAD, now, s.start - PAD);
          if (hit) run('UPDATE segments SET checked=1 WHERE id=?', s.id); else await removeSegments([s]);
        }
      } else run('UPDATE segments SET checked=1 WHERE camera_id=? AND checked=0', cam.id);
    }
    const { maxStorageGB, minFreePercent } = getSettings();
    for (;;) {
      const d = await diskUsage();
      const over = Math.max(maxStorageGB ? d.recordings - maxStorageGB * 1e9 : 0, d.total * minFreePercent / 100 - d.free);
      if (over <= 0) break;
      const rows = []; let sum = 0;
      for (const r of all('SELECT id,path,bytes,end FROM segments ORDER BY start LIMIT 500')) { rows.push(r); sum += r.bytes; if (sum >= over) break; }
      if (!rows.length) break;
      await removeSegments(rows);
      if (sum >= over) break;
    }
    // Empty hour and day folders.
    for (const c of await fsp.readdir(RECORDINGS).catch(() => [])) for (const d of await fsp.readdir(path.join(RECORDINGS, c)).catch(() => [])) {
      const day = path.join(RECORDINGS, c, d);
      if (Date.parse(d) > now - 2 * 86400e3 && get('SELECT 1 x FROM cameras WHERE id=?', Number(c))) continue;
      for (const h of await fsp.readdir(day).catch(() => [])) await fsp.rmdir(path.join(day, h)).catch(() => {});
      await fsp.rmdir(day).catch(() => {});
    }
  } catch (e) { console.error('storage sweep:', e.message); } finally { running = false; }
}

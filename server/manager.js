import fsp from 'node:fs/promises';
import path from 'node:path';
import { RECORDINGS } from './config.js';
import { all, get, run } from './db.js';
import { plan } from './plan.js';
import { bus } from './bus.js';
import { Camera } from './camera.js';

export const cameras = new Map();

export function startAll() {
  for (const row of all('SELECT * FROM cameras ORDER BY ord, id')) { const c = new Camera(row); cameras.set(row.id, c); c.start(); }
}
export async function stopAll() { await Promise.all([...cameras.values()].map((c) => c.destroy())); }

export function addCamera({ name, main, sub, onvif = '', config }) {
  const id = Number(run('INSERT INTO cameras(name,main_url,sub_url,onvif,config,ord,created) VALUES(?,?,?,?,?,?,?)',
    name, main, sub, onvif, JSON.stringify(config), (get('SELECT MAX(ord) m FROM cameras').m ?? 0) + 1, Date.now()).lastInsertRowid);
  const c = new Camera(get('SELECT * FROM cameras WHERE id=?', id));
  cameras.set(id, c); c.start();
  bus.emit('push', { type: 'cameras' });
  return c;
}
export async function updateCamera(cam, { name, main, sub, onvif, config }) {
  const masks = (c) => JSON.stringify(c.zones.filter((z) => z.kind === 'privacy').map((z) => z.points)), before = masks(cam.config);
  const old = { main: cam.main, sub: cam.sub, ...cam.config }, off = plan(cam.config).mode === 'never';
  run('UPDATE cameras SET name=?, main_url=?, sub_url=?, onvif=?, config=? WHERE id=?', name, main, sub, onvif, JSON.stringify(config), cam.id);
  cam.load(get('SELECT * FROM cameras WHERE id=?', cam.id));
  const now = { main: cam.main, sub: cam.sub, ...cam.config };
  if (['main', 'sub', 'enabled', 'audio', 'transcode'].some((k) => old[k] !== now[k]) || before !== masks(cam.config) || off !== (plan(cam.config).mode === 'never')) await cam.restart();
  else cam.findPtz();
  bus.emit('push', { type: 'cameras' });
}
// Saves general settings; only cameras that have to start or stop recording reconnect.
export async function changeSettings(save) {
  const list = [...cameras.values()], off = list.map((c) => plan(c.config).mode === 'never');
  save();
  bus.emit('push', { type: 'cameras' });
  await Promise.all(list.filter((c, i) => off[i] !== (plan(c.config).mode === 'never')).map((c) => c.restart()));
}
export async function deleteCamera(cam, removeEvents) {
  await cam.destroy();
  cameras.delete(cam.id);
  await removeEvents(all('SELECT id FROM events WHERE camera_id=?', cam.id));
  run('DELETE FROM cameras WHERE id=?', cam.id);
  await fsp.rm(path.join(RECORDINGS, String(cam.id)), { recursive: true, force: true });
  bus.emit('push', { type: 'cameras' });
}
export function orderCameras(ids) {
  ids.forEach((id, i) => { const c = cameras.get(id); if (c) { c.ord = i; run('UPDATE cameras SET ord=? WHERE id=?', i, id); } });
  bus.emit('push', { type: 'cameras' });
}

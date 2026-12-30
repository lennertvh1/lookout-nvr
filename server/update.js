// Version info: tells administrators when a newer release exists, and backs up the database around updates.
// Installing is left to Docker, so this app never needs control over the host.
import fs from 'node:fs';
import path from 'node:path';
import { DATA, ROOT } from './config.js';
import { db, get, getSettings, run } from './db.js';
import { bus } from './bus.js';

export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const REPO = process.env.UPDATE_REPO || 'lennertvh1/lookout-nvr';
const API = process.env.UPDATE_URL || `https://api.github.com/repos/${REPO}/releases/latest`;
export const update = { version: VERSION, latest: null, available: false, notes: '', url: '', checked: null, error: '' };

export function newer(a, b) {
  const p = (v) => (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v) || []).slice(1).map(Number);
  const x = p(a), y = p(b);
  if (!x.length || !y.length) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

let busy;
export const checkUpdate = () => (busy ||= check().finally(() => { busy = null; }));
async function check() {
  const was = update.available;
  try {
    const r = await fetch(API, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'lookout-nvr' }, signal: AbortSignal.timeout(10000) });
    if (r.status === 404) throw new Error('No release has been published yet');
    if (!r.ok) throw new Error(`GitHub answered with status ${r.status}`);
    const d = await r.json();
    const latest = String(d.tag_name || '').replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error('The newest release has no usable version number');
    Object.assign(update, { latest, available: newer(latest, VERSION), notes: String(d.body || '').slice(0, 5000),
      url: `https://github.com/${REPO}/releases/tag/v${latest}`, error: '' });
  } catch (e) { update.error = e.cause || e.name === 'TimeoutError' ? 'GitHub could not be reached' : e.message; }
  update.checked = Date.now();
  if (update.available !== was) bus.emit('push', { type: 'update', available: update.available });
  return update;
}
export function scheduleUpdates() {
  const go = () => { if (getSettings().checkUpdates) checkUpdate(); };
  setTimeout(go, 15000).unref();
  setInterval(go, 12 * 3600e3).unref();
}

// The first start of another version keeps a copy of the database as the previous version left it.
export function backupOnUpgrade(version = VERSION) {
  const last = get("SELECT value FROM settings WHERE key='lastVersion'")?.value;
  const used = get('SELECT 1 x FROM users');
  if (last === version) return null;
  let file = null;
  if (used) {
    const dir = path.join(DATA, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `lookout-${Date.now()}-before-${version}.db`);
    db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    for (const f of fs.readdirSync(dir).filter((x) => /^lookout-\d+-before-.*\.db$/.test(x)).sort().slice(0, -3)) fs.rmSync(path.join(dir, f));
  }
  run("INSERT INTO settings(key,value) VALUES('lastVersion',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", version);
  return file;
}

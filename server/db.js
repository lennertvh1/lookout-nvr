import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { DATA } from './config.js';

export const db = new DatabaseSync(path.join(DATA, 'lookout.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cameras (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, main_url TEXT NOT NULL, sub_url TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL, ord INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS segments (
  id INTEGER PRIMARY KEY, camera_id INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  start INTEGER NOT NULL, end INTEGER NOT NULL, path TEXT NOT NULL, bytes INTEGER NOT NULL,
  codec TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS seg_cam ON segments(camera_id, start);
CREATE INDEX IF NOT EXISTS seg_start ON segments(start);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, camera_id INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
  start INTEGER NOT NULL, end INTEGER, type TEXT NOT NULL, labels TEXT NOT NULL DEFAULT '[]',
  zones TEXT NOT NULL DEFAULT '[]', score REAL NOT NULL DEFAULT 0, box TEXT, thumb INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ev_cam ON events(camera_id, start);
CREATE INDEX IF NOT EXISTS ev_start ON events(start);
`);
db.exec(`CREATE TABLE IF NOT EXISTS alarms (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, enabled INTEGER NOT NULL, config TEXT NOT NULL, last INTEGER)`);
if (!db.prepare('PRAGMA table_info(cameras)').all().some((c) => c.name === 'onvif')) db.exec("ALTER TABLE cameras ADD COLUMN onvif TEXT NOT NULL DEFAULT ''");
if (!db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'activity')) db.exec("ALTER TABLE events ADD COLUMN activity TEXT NOT NULL DEFAULT '{}'");
// Cameras that still have the old standard values follow the general settings from now on.
if (db.prepare('PRAGMA user_version').get().user_version < 1) {
  for (const r of db.prepare('SELECT id,config FROM cameras').all()) {
    const c = JSON.parse(r.config);
    if ((c.recording ?? 'always') !== 'always' || (c.retentionDays ?? 30) !== 30) continue;
    c.recording = 'default'; delete c.retentionDays;
    db.prepare('UPDATE cameras SET config=? WHERE id=?').run(JSON.stringify(c), r.id);
  }
  db.exec('PRAGMA user_version = 1');
}
// Events left open by a crash or power cut never got an end time.
db.exec('UPDATE events SET end = start + 10000 WHERE end IS NULL');

const cache = new Map();
const stmt = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, (s = db.prepare(sql))); return s; };
export const all = (sql, ...a) => stmt(sql).all(...a);
export const get = (sql, ...a) => stmt(sql).get(...a);
export const run = (sql, ...a) => stmt(sql).run(...a);

const DEFAULTS = {
  recordingEnabled: true, // off: nothing is recorded, live view and detections go on
  recording: 'always',    // or 'events'
  retentionDays: 30,
  detectionDays: 0,       // 0 = as long as recordings
  maxStorageGB: 0,      // 0 = use the disk until only minFreePercent is left
  minFreePercent: 10,
  checkUpdates: true,
  webhookUrl: '',
  webhookTypes: ['person', 'vehicle', 'animal'],
};
export function getSettings() {
  const out = { ...DEFAULTS };
  for (const r of all('SELECT key, value FROM settings')) if (r.key in out) out[r.key] = JSON.parse(r.value);
  return out;
}
export function saveSettings(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (k in DEFAULTS) run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, JSON.stringify(v));
  }
}

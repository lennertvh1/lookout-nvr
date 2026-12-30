import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookout-al-'));
process.env.DATA_DIR = dir;
const { inSchedule, listAlarms, matches, migrateAlarms } = await import('../server/alarms.js');
const { saveSettings } = await import('../server/db.js');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('schedule follows the local clock, also past midnight', () => {
  const s = { days: [5], from: '22:00', to: '06:00', timezone: 'Europe/Brussels' }; // Friday night
  assert.ok(inSchedule(s, Date.parse('2026-01-02T21:30:00Z')), 'Friday 22:30');
  assert.ok(inSchedule(s, Date.parse('2026-01-03T04:30:00Z')), 'Saturday 05:30');
  assert.ok(!inSchedule(s, Date.parse('2026-01-02T20:30:00Z')), 'Friday 21:30');
  assert.ok(!inSchedule(s, Date.parse('2026-01-02T04:30:00Z')), 'Friday 05:30 belongs to Thursday night');
  assert.ok(inSchedule(s, Date.parse('2026-07-03T20:30:00Z')), 'summer time');
  assert.ok(inSchedule({ days: [1], from: '08:00', to: '17:00', timezone: 'UTC' }, Date.parse('2026-01-05T08:00:00Z')));
  assert.ok(inSchedule(null, 0));
});
test('matches on camera, type and zone', () => {
  const a = { cameras: [1], types: ['person'], zones: ['Gate'], schedule: null }, d = { camera: 1, types: ['person'], zones: ['Gate'], start: 0 };
  assert.ok(matches(a, d)); assert.ok(!matches(a, { ...d, camera: 2 })); assert.ok(!matches(a, { ...d, types: ['motion'] })); assert.ok(!matches(a, { ...d, zones: [] }));
  assert.ok(matches({ ...a, cameras: [], zones: [] }, { ...d, camera: 9, zones: [] }));
});
test('an existing webhook becomes an alarm, once', () => {
  saveSettings({ webhookUrl: 'http://ha.test/x', webhookTypes: ['person'] });
  migrateAlarms(); migrateAlarms();
  const l = listAlarms(); assert.equal(l.length, 1); assert.deepEqual([l[0].webhook, l[0].types], ['http://ha.test/x', ['person']]);
});

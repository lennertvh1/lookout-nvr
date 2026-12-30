import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookout-up-'));
let answer = { code: 200, body: {} };
const srv = http.createServer((_, res) => { res.writeHead(answer.code); res.end(JSON.stringify(answer.body)); }).listen(0);
await new Promise((r) => srv.once('listening', r));
process.env.DATA_DIR = dir;
process.env.UPDATE_URL = `http://127.0.0.1:${srv.address().port}/`;
const { backupOnUpgrade, checkUpdate, newer, VERSION } = await import('../server/update.js');
const { run } = await import('../server/db.js');
after(() => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('compares versions by number', () => {
  assert.ok(newer('1.10.0', '1.9.9')); assert.ok(newer('v2.0.0', '1.9.9'));
  assert.ok(!newer('1.1.0', '1.1.0')); assert.ok(!newer('1.0.9', '1.1.0')); assert.ok(!newer('junk', '1.0.0'));
});
test('finds a new release, and survives bad answers', async () => {
  answer = { code: 200, body: { tag_name: 'v99.0.0', body: 'New things' } };
  let u = await checkUpdate();
  assert.deepEqual([u.available, u.latest, u.notes, u.error], [true, '99.0.0', 'New things', '']);
  answer = { code: 500, body: {} }; u = await checkUpdate();
  assert.match(u.error, /500/); assert.equal(u.available, true);
  answer = { code: 200, body: { tag_name: `v${VERSION}` } }; u = await checkUpdate();
  assert.deepEqual([u.available, u.error], [false, '']);
});
test('backs up the database once per version, and keeps three copies', () => {
  assert.equal(backupOnUpgrade('1.0.0'), null, 'nothing to save on a fresh install');
  run("INSERT INTO users(username,role,hash,created) VALUES('a','admin','x',0)");
  assert.equal(backupOnUpgrade('1.0.0'), null);
  for (const v of ['1.1.0', '1.2.0', '1.3.0', '1.4.0']) { const f = backupOnUpgrade(v); assert.ok(fs.statSync(f).size > 0); }
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 3);
});

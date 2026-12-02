import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function run(script, args) {
  return spawnSync(process.execPath, [resolve(root, 'scripts', script), ...args], {
    cwd: root, encoding: 'utf8', timeout: 30_000
  });
}

test('备份与恢复 CLI：临时目录完整回环、数据一致且拒绝覆盖', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cityhealth-restore-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const source = join(directory, 'source.sqlite');
  const backup = join(directory, 'backup.sqlite');
  const restored = join(directory, 'restored.sqlite');
  const db = openDatabase({ filename: source, seed: true });
  db.prepare('UPDATE facilities SET external_code = ? WHERE id = ?').run('RESTORE-ROUNDTRIP', 'fac-1');
  db.close();

  const backupResult = run('backup.mjs', ['--db', source, '--out', backup]);
  assert.equal(backupResult.status, 0, backupResult.stderr);
  assert.ok(existsSync(backup));
  assert.equal(existsSync(`${backup}-wal`), false, '备份不得残留 -wal 边车文件');
  assert.equal(existsSync(`${backup}-shm`), false, '备份不得残留 -shm 边车文件');
  const restoreResult = run('restore.mjs', ['--db', backup, '--out', restored]);
  assert.equal(restoreResult.status, 0, restoreResult.stderr);
  assert.equal(existsSync(`${restored}-wal`), false, '恢复输出不得残留 -wal 边车文件');
  assert.equal(existsSync(`${restored}-shm`), false, '恢复输出不得残留 -shm 边车文件');
  const restoredDb = openDatabase({ filename: restored, seed: false });
  assert.equal(restoredDb.prepare('SELECT external_code FROM facilities WHERE id = ?').get('fac-1').external_code, 'RESTORE-ROUNDTRIP');
  assert.equal(restoredDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  restoredDb.close();

  const before = existsSync(restored) ? restored : null;
  writeFileSync(restored, 'keep-existing');
  const refused = run('restore.mjs', ['--db', backup, '--out', restored]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /拒绝覆盖/);
  assert.ok(before);
  assert.equal(existsSync(restored), true);
});

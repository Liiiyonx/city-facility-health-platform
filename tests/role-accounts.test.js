import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { closeServer, createPlatformServer, listen } from '../src/server.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const script = resolve(root, 'scripts', 'role-accounts.mjs');

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 });
}

function parseCard(path) {
  const rows = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [username, password, role, name] = line.split('\t');
    rows[username] = { password, role, name };
  }
  return rows;
}

function credentials(db) {
  return JSON.stringify(db.prepare('SELECT id, username, password_hash AS hash, must_change_password AS mustChange FROM users ORDER BY id').all());
}

async function login(base, username, password) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data, cookie: response.headers.get('set-cookie') };
}

async function serve(dbFile, t) {
  const uploadDir = mkdtempSync(join(tmpdir(), 'cityhealth-role-accounts-'));
  const db = openDatabase({ filename: dbFile, seed: false });
  const server = createPlatformServer({ db, uploadDir, demoMode: false, roleDirectory: true });
  t.after(async () => {
    // closeServer 内部已 db.close()：再关一次在 Windows 上会踩到 libuv 断言并把测试进程挂死。
    await closeServer(server);
    rmSync(uploadDir, { recursive: true, force: true });
  });
  const { url } = await listen(server, 0);
  return { db, url };
}

test('角色账号脚本：口令可真实登录、重复执行不覆盖、轮换与吊销生效', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cityhealth-role-accounts-test-'));
  const dbFile = join(directory, 'platform.sqlite');
  const card = join(directory, 'card.txt');
  openDatabase({ filename: dbFile, seed: true }).close();

  const first = run(['--db', dbFile, '--out', card]);
  assert.equal(first.status, 0, first.stderr);
  const issued = parseCard(card);
  assert.ok(Object.keys(issued).length >= 8, `应覆盖全部角色账号，实际 ${Object.keys(issued).length} 个`);
  assert.ok(issued['demo-gov-1'], '口令卡缺少政府角色');
  assert.ok(issued['demo-gov-1'].password.length >= 10, '口令长度必须满足密码策略');
  assert.equal(readFileSync(card, 'utf8').includes('# 城建设施'), true, '口令卡应带用途说明');
  assert.equal(first.stdout.includes(issued['demo-gov-1'].password), false, '脚本不得把口令打印到终端');

  const { db, url } = await serve(dbFile, t);
  // t.after 按注册顺序执行：目录清理必须晚于 serve 注册的关库钩子，否则 Windows 上句柄未释放会 EPERM。
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const list = await fetch(`${url}/api/auth/demo-users`).then(response => response.json());
  assert.ok(list.every(user => user.demoPassword === null), '清单不得返回口令');
  const government = await login(url, 'demo-gov-1', issued['demo-gov-1'].password);
  assert.equal(government.status, 200, JSON.stringify(government.data));
  assert.equal(government.data.role, 'government');
  assert.equal(government.data.mustChangePassword, false, '交付账号不应被强制改密阻断');

  const unchangedBefore = credentials(db);
  const second = run(['--db', dbFile, '--out', join(directory, 'card-2.txt')]);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(credentials(db), unchangedBefore, '重复执行不得改写已有口令');
  assert.match(readFileSync(join(directory, 'card-2.txt'), 'utf8'), /保留原口令/);

  const rotated = run(['--db', dbFile, '--out', card, '--rotate']);
  assert.equal(rotated.status, 0, rotated.stderr);
  const fresh = parseCard(card)['demo-gov-1'].password;
  assert.notEqual(fresh, issued['demo-gov-1'].password, '轮换应换发新口令');
  const stale = await login(url, 'demo-gov-1', issued['demo-gov-1'].password);
  assert.equal(stale.status, 403, '旧口令轮换后必须失效');
  const renewed = await login(url, 'demo-gov-1', fresh);
  assert.equal(renewed.status, 200, JSON.stringify(renewed.data));

  const revoked = run(['--db', dbFile, '--revoke', 'expert-1']);
  assert.equal(revoked.status, 0, revoked.stderr);
  const row = db.prepare('SELECT username, password_hash AS hash FROM users WHERE id = ?').get('expert-1');
  assert.equal(row.username, null);
  assert.equal(row.hash, null);
  const afterRevoke = await login(url, 'demo-expert-1', parseCard(card)['demo-expert-1'].password);
  assert.equal(afterRevoke.status, 403, '吊销后不得再登录');
});

test('角色账号脚本：拒绝把口令卡写进项目目录', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cityhealth-role-accounts-guard-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbFile = join(directory, 'platform.sqlite');
  openDatabase({ filename: dbFile, seed: true }).close();
  const inside = resolve(root, 'data', 'role-card.txt');
  const result = run(['--db', dbFile, '--out', inside]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /口令卡不能写在项目目录内/);
  assert.equal(existsSync(inside), false, '拒绝后不得留下口令卡');
});

test('角色账号脚本：口令卡已存在时必须显式轮换', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'cityhealth-role-accounts-overwrite-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const dbFile = join(directory, 'platform.sqlite');
  const card = join(directory, 'card.txt');
  openDatabase({ filename: dbFile, seed: true }).close();
  assert.equal(run(['--db', dbFile, '--out', card]).status, 0);
  const kept = readFileSync(card, 'utf8');
  const refused = run(['--db', dbFile, '--out', card]);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /口令卡已存在/);
  assert.equal(readFileSync(card, 'utf8'), kept, '被拒绝的执行不得改写口令卡');
});

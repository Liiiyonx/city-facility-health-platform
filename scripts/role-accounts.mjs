#!/usr/bin/env node
import { existsSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/db.js';
import { hashPasswordSync } from '../src/auth.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = resolve(homedir(), '.qoder-cn', 'secrets', 'cityhealth-role-accounts.txt');

const HELP = `用法：npm run role-accounts -- [--db <数据库>] [--out <口令卡>] [--rotate] [--revoke <账号id|all>]

为登录页角色清单建立可真实登录的账号：用户名 demo-<id>，随机强口令写入口令卡。
口令卡默认 ${DEFAULT_OUT}（必须位于项目目录之外，脚本拒绝写进仓库）。
重复执行跳过已有登录的账号；--rotate 重新生成口令并覆盖口令卡；--revoke 使账号不可登录。
脚本不把口令打印到终端。
`;

function fail(message) {
  console.error(`角色账号操作失败：${message}`);
  process.exitCode = 1;
}

function newPassword() {
  return `CityRole-${randomBytes(12).toString('base64url')}!`;
}

function assertOutsideRoot(path) {
  const normalized = process.platform === 'win32' ? path.toLowerCase() : path;
  const root = process.platform === 'win32' ? ROOT.toLowerCase() : ROOT;
  if (normalized === root || normalized.startsWith(`${root}/`) || normalized.startsWith(`${root}\\`)) {
    throw new Error(`口令卡不能写在项目目录内：${path}`);
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      db: { type: 'string', default: resolve(ROOT, 'data', 'platform.sqlite') },
      out: { type: 'string', default: DEFAULT_OUT },
      rotate: { type: 'boolean', default: false },
      revoke: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    allowPositionals: false
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const db = openDatabase({ filename: resolve(values.db), seed: true });
  try {
    if (values.revoke) {
      const ids = values.revoke === 'all' ? null : [values.revoke];
      const rows = db.prepare(`SELECT id, username, role FROM users WHERE role <> 'admin' AND active = 1
        ${ids ? 'AND id = ?' : ''}`).all(...(ids ?? []));
      if (!rows.length) throw new Error(`没有匹配到可吊销的账号：${values.revoke}`);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const row of rows) {
          db.prepare('UPDATE users SET username = NULL, password_hash = NULL, must_change_password = 1 WHERE id = ?').run(row.id);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      console.log(`已吊销 ${rows.length} 个角色的登录凭据（口令卡中的对应行随即失效）。`);
      return;
    }

    const out = resolve(values.out);
    assertOutsideRoot(out);
    if (existsSync(out) && !values.rotate) {
      throw new Error(`口令卡已存在：${out}。要换发新口令请加 --rotate。`);
    }
    const rows = db.prepare(`SELECT id, username, role, role_label AS roleLabel, name, password_hash AS passwordHash
      FROM users WHERE role <> 'admin' AND active = 1 ORDER BY role, id`).all();
    if (!rows.length) throw new Error('数据库里没有可建立登录的角色账号');

    const lines = ['# 城建设施轻量化体检与健康评估平台 —— 角色账号口令卡',
      '# 仅内部交付使用：不要把本文件放进项目目录、版本库或聊天记录。',
      '# 字段：用户名\t口令\t角色\t姓名'];
    let created = 0;
    let reused = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        const usable = Boolean(row.username && row.passwordHash);
        if (usable && !values.rotate) {
          reused += 1;
          lines.push(`${row.username}\t（保留原口令，未在本次输出）\t${row.roleLabel}\t${row.name}`);
          continue;
        }
        const username = row.username || `demo-${row.id}`;
        const password = newPassword();
        db.prepare('UPDATE users SET username = ?, password_hash = ?, must_change_password = 0, failed_attempts = 0, locked_until = NULL WHERE id = ?')
          .run(username, hashPasswordSync(password), row.id);
        lines.push(`${username}\t${password}\t${row.roleLabel}\t${row.name}`);
        created += 1;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }

    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${lines.join('\n')}\n`, { mode: 0o600 });
    try {
      chmodSync(out, 0o600);
    } catch { /* Windows ACL 由文件系统继承，POSIX 权限位不适用 */ }
    console.log(`角色账号：新建/轮换 ${created} 个，跳过已有登录 ${reused} 个。`);
    console.log(`口令卡：${out}（0600）。请通过受控渠道分发，并定期 --rotate。`);
  } finally {
    db.close();
  }
}

try {
  main();
} catch (error) {
  fail(error.message);
}

#!/usr/bin/env node
import { closeSync, openSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { parseArgs } from 'node:util';

const HELP = `用法：npm run restore -- --db <备份数据库> --out <新数据库文件>

将备份恢复为一个全新的 SQLite 文件，绝不覆盖现有数据库。
执行源备份与输出文件的 PRAGMA integrity_check，任一失败则删除不完整输出。
恢复后需人工核对业务数据，再按部署手册替换应用数据库。
`;

function fail(message) {
  console.error(`恢复失败：${message}`);
  process.exitCode = 1;
}

function normalizePath(path) {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function assertNewDestination(source, destination) {
  if (normalizePath(source) === normalizePath(destination)) {
    throw new Error('恢复目标不能与备份源文件相同');
  }
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      lstatSync(`${destination}${suffix}`);
      throw new Error(`目标已存在，拒绝覆盖：${destination}${suffix}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function assertIntegrity(db, label) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  if (rows.length !== 1 || rows[0].integrity_check !== 'ok') {
    throw new Error(`${label}完整性检查失败：${rows.map(row => row.integrity_check).join('; ')}`);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    allowPositionals: false
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  if (!values.db || !values.out) throw new Error('必须同时指定 --db 与 --out；使用 --help 查看示例');
  const source = resolve(values.db);
  const destination = resolve(values.out);
  let sourceStat;
  try {
    sourceStat = lstatSync(source);
  } catch (error) {
    throw new Error(`备份文件不存在或不可访问：${source}（${error.code || error.message}）`);
  }
  if (!sourceStat.isFile()) throw new Error(`备份源不是普通文件：${source}`);
  assertNewDestination(source, destination);
  mkdirSync(dirname(destination), { recursive: true });

  const db = new DatabaseSync(source, { readOnly: true });
  let reserved = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    assertIntegrity(db, '备份源数据库');
    // 独占预创建，确保无论备份成功与否，都不会改写任何既有数据库。
    const handle = openSync(destination, 'wx', 0o600);
    reserved = true;
    closeSync(handle);
    await backup(db, destination);
    assertIntegrity(db, '恢复后备份源数据库');
    const restored = new DatabaseSync(destination);
    try {
      // 输出文件同样继承 WAL 模式；不收敛边车文件会导致「单文件恢复」实际依赖 -wal 才能读全数据。
      restored.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      restored.exec('PRAGMA journal_mode = DELETE');
      assertIntegrity(restored, '恢复输出数据库');
    } finally {
      restored.close();
    }
    console.log(`恢复完成（新文件）：${destination}`);
    console.log('完整性检查：ok。未覆盖任何现有数据库；请核对数据后按部署手册切换。');
  } catch (error) {
    if (reserved) {
      for (const suffix of ['', '-wal', '-shm']) {
        try { unlinkSync(`${destination}${suffix}`); } catch { /* 保留原始错误 */ }
      }
    }
    throw error;
  } finally {
    db.close();
  }
}

main().catch(error => fail(error.message));

#!/usr/bin/env node
import { closeSync, openSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HELP = `用法：npm run backup -- [--db <数据库文件>] [--out <新备份文件>]

默认源库：data/platform.sqlite
默认输出：data/backups/platform-<UTC时间>.sqlite
仅创建新文件；源库不存在、不是普通文件或目标已存在时拒绝执行。
备份后执行 integrity_check。附件 data/uploads 需单独备份。
`;

function fail(message) {
  console.error(`备份失败：${message}`);
  process.exitCode = 1;
}

function normalizePath(path) {
  const absolute = resolve(path);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function assertNewDestination(source, destination) {
  if (normalizePath(source) === normalizePath(destination)) {
    throw new Error('备份目标不能与源数据库相同');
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
      db: { type: 'string', default: resolve(ROOT, 'data', 'platform.sqlite') },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    allowPositionals: false
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const source = resolve(values.db);
  const destination = resolve(values.out || resolve(ROOT, 'data', 'backups', `platform-${timestamp}.sqlite`));
  let sourceStat;
  try {
    sourceStat = lstatSync(source);
  } catch (error) {
    throw new Error(`源数据库不存在或不可访问：${source}（${error.code || error.message}）`);
  }
  if (!sourceStat.isFile()) throw new Error(`源数据库不是普通文件：${source}`);
  assertNewDestination(source, destination);
  mkdirSync(dirname(destination), { recursive: true });

  const db = new DatabaseSync(source, { readOnly: true });
  let reserved = false;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    assertIntegrity(db, '源数据库');
    // 先以独占方式创建目标，避免检查后被其他文件占用；只覆盖自己刚创建的文件。
    const handle = openSync(destination, 'wx', 0o600);
    reserved = true;
    closeSync(handle);
    await backup(db, destination);
    assertIntegrity(db, '备份后源数据库');
    const copy = new DatabaseSync(destination);
    try {
      // 目标库继承源库的 WAL 模式，而只读连接无法 checkpoint：边车文件会留在备份目录，
      // 使备份不再是单文件，且按 *.sqlite 匹配的保留期清理会漏掉它们。
      copy.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      copy.exec('PRAGMA journal_mode = DELETE');
      assertIntegrity(copy, '备份文件');
    } finally {
      copy.close();
    }
    console.log(`备份完成：${destination}`);
    console.log('完整性检查：ok。请另行备份 data/uploads 和部署密钥，并定期演练恢复。');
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

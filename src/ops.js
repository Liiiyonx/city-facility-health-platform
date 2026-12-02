import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const MAX_RESTORE_BYTES = 50 * 1024 * 1024;
const COUNTS = ['facilities', 'buildings', 'components', 'inspections', 'media', 'detections', 'assessments', 'reviews', 'responses', 'workorders', 'acceptances', 'public_reports', 'attachments', 'users', 'audit_logs', 'report_snapshots'];
const startedAt = new Date().toISOString();

function fail(message, status = 400, code = 'VALIDATION_ERROR') {
  const error = new Error(message); error.status = status; error.code = code; throw error;
}

function redact(message) {
  return String(message || '未知错误')
    .replace(/(authorization\s*[:=]\s*|cookie\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
    .replace(/(password|token|secret|csrf)[^,}\s]*["']?\s*[:=]\s*["']?[^,}\s"']+/gi, '$1=[REDACTED]')
    .replace(/(?:[A-Za-z]:)?[\\/][^\s"'<>]+\.sqlite(?:-wal|-shm)?/gi, '[SQLITE_PATH]')
    .slice(0, 500);
}

export function createOpsState({ maxSamples = 2000 } = {}) {
  const samples = [];
  return {
    samples,
    record(status, durationMs, method, pathname, at = new Date().toISOString()) {
      samples.push({ status, durationMs, method, pathname, at });
      if (samples.length > maxSamples) samples.splice(0, samples.length - maxSamples);
    }
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)].toFixed(1));
}

export function opsSnapshot(state, db, uploadDir) {
  const samples = state.samples;
  const durations = samples.map((row) => row.durationMs);
  const errors = samples.filter((row) => row.status >= 500);
  const since24h = Date.now() - 86_400_000;
  const recent = samples.filter((row) => Date.parse(row.at) >= since24h);
  const perRoute = new Map();
  for (const row of samples) {
    const key = `${row.method} ${row.pathname.replace(/\/[0-9a-f-]{16,}$/i, '/:id')}`;
    const entry = perRoute.get(key) || { count: 0, errors: 0, durations: [] };
    entry.count += 1; entry.errors += row.status >= 500 ? 1 : 0; entry.durations.push(row.durationMs);
    perRoute.set(key, entry);
  }
  const sla = {};
  const workorders = db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN status = '已销号' THEN 1 ELSE 0 END) AS closed,
    SUM(CASE WHEN overdue = 1 THEN 1 ELSE 0 END) AS overdue FROM workorders`).get();
  const responses = db.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN responded_at IS NOT NULL THEN 1 ELSE 0 END) AS responded,
    SUM(CASE WHEN responded_at IS NOT NULL AND julianday(responded_at) <= julianday(due_at) THEN 1 ELSE 0 END) AS compliant FROM responses`).get();
  const reviews = db.prepare(`SELECT COUNT(*) AS total,
    SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
    SUM(CASE WHEN completed_at IS NOT NULL AND julianday(completed_at) <= julianday(due_at) THEN 1 ELSE 0 END) AS compliant FROM reviews`).get();
  const rate = (done, eligible) => eligible ? Number((done / eligible * 100).toFixed(1)) : null;
  sla.workorders = { total: workorders.total, closed: workorders.closed, overdue: workorders.overdue, onTimeCloseRate: rate(workorders.closed - workorders.overdue, workorders.closed) };
  sla.responses = { total: responses.total, responded: responses.responded, targetHours: 72, complianceRate: rate(responses.compliant, responses.responded) };
  sla.reviews = { total: reviews.total, completed: reviews.completed, complianceRate: rate(reviews.compliant, reviews.completed) };
  return {
    generatedAt: new Date().toISOString(), window: 'rolling-process-memory', sampleLimit: 2000,
    requests: { total: samples.length, last24h: recent.length, errors4xx: samples.filter((row) => row.status >= 400 && row.status < 500).length,
      errors5xx: errors.length, errorRate: samples.length ? Number((errors.length / samples.length * 100).toFixed(2)) : 0 },
    latencyMs: { avg: durations.length ? Number((durations.reduce((a, b) => a + b, 0) / durations.length).toFixed(1)) : 0,
      p50: percentile(durations, 0.5), p95: percentile(durations, 0.95), p99: percentile(durations, 0.99), max: Math.max(0, ...durations) },
    sla,
    routes: [...perRoute.entries()].map(([route, value]) => ({ route, count: value.count, errors: value.errors,
      avgMs: Number((value.durations.reduce((a, b) => a + b, 0) / value.count).toFixed(1)), p95Ms: percentile(value.durations, 0.95) })).sort((a, b) => b.count - a.count).slice(0, 100)
  };
}

export function healthDetail(db, uploadDir) {
  let uploadCount = 0, uploadBytes = 0, storage = 'ok';
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) { uploadCount += 1; uploadBytes += statSync(path).size; }
    }
  };
  try { accessSync(uploadDir, constants.R_OK | constants.W_OK); walk(uploadDir); } catch { storage = 'down: storage'; }
  let database = 'ok', migrationVersion = null;
  try { database = db.prepare('SELECT 1 AS ok').get().ok === 1 ? 'ok' : 'down: database'; migrationVersion = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get().version; } catch { database = 'down: database'; }
  const counts = {};
  for (const table of COUNTS) {
    try { counts[table] = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count; } catch { counts[table] = null; }
  }
  return {
    status: database === 'ok' && storage === 'ok' ? 'ok' : 'degraded', uptimeSeconds: Math.round(process.uptime()), startedAt,
    timestamp: new Date().toISOString(), node: process.version, mode: 'local-zero-runtime-dependency', database, migrationVersion,
    storage, uploads: { count: uploadCount, bytes: uploadBytes }, counts, timer: { intervalSeconds: 60, unref: true }
  };
}

// Node 22 的 node:sqlite 没有 serialize()，用 VACUUM INTO 取一致性快照。
function snapshotBytes(db) {
  if (typeof db.serialize === 'function') return Buffer.from(db.serialize());
  const temp = join(tmpdir(), `cityhealth-snapshot-${randomUUID()}.sqlite`);
  try {
    db.exec(`VACUUM INTO '${temp.replaceAll("'", "''")}'`);
    return readFileSync(temp);
  } finally {
    try { unlinkSync(temp); } catch { /* 快照文件已随读取消费 */ }
  }
}

export function backupResponse(db) {
  const bytes = snapshotBytes(db);
  const filename = `cityhealth-backup-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.sqlite`;
  return { bytes, filename, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export function validateRestore(db, uploadDir, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_RESTORE_BYTES) fail('恢复文件必须为100字节至50MB的SQLite数据库', 413, 'PAYLOAD_TOO_LARGE');
  if (bytes.length < 100) fail('恢复文件必须为100字节至50MB的SQLite数据库', 400, 'INVALID_SQLITE');
  if (bytes.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') fail('SQLite文件魔数校验失败', 400, 'INVALID_SQLITE');
  const tempName = join(uploadDir, `restore-check-${randomUUID()}.sqlite`);
  writeFileSync(tempName, bytes, { flag: 'wx', mode: 0o600 });
  let candidate;
  try {
    candidate = new DatabaseSync(tempName, { readOnly: true });
    const integrity = candidate.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') fail('SQLite完整性检查失败', 400, 'INTEGRITY_CHECK_FAILED');
    const foreignKeys = candidate.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeys.length) fail('恢复文件存在外键不一致', 400, 'FOREIGN_KEY_CHECK_FAILED');
    const tables = new Set(candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name));
    for (const table of ['users', 'facilities', 'schema_migrations']) {
      if (!tables.has(table)) fail(`恢复文件缺少必要表：${table}`, 400, 'SCHEMA_MISMATCH');
    }
    const sourceVersion = candidate.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get().version;
    const currentVersion = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get().version;
    if (sourceVersion > currentVersion) fail('恢复文件来自更新版本，需先升级应用', 400, 'SCHEMA_VERSION_MISMATCH');
    const backup = backupResponse(db);
    mkdirSync(join(uploadDir, 'backups'), { recursive: true });
    const backupName = `pre-restore-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.sqlite`;
    writeFileSync(join(uploadDir, 'backups', backupName), backup.bytes, { flag: 'wx', mode: 0o600 });
    return {
      maintenanceRequired: true, applied: false, backup: { filename: backupName, sha256: backup.sha256 },
      source: { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), migrationVersion: sourceVersion },
      maintenanceSteps: [
        '停止 src/server.js 服务及所有数据库连接，确保无进程继续写入。',
        '将当前 data/platform.sqlite 及可能存在的 -wal/-shm 文件整组改名保存为故障现场；确认新库位置没有遗留 -wal/-shm。',
        '保留原始备份文件，执行 node scripts/restore.mjs --db <原始备份文件> --out <不存在的新数据库文件>；CLI 只恢复为新文件，绝不覆盖目标。',
        '核对新文件的完整性、迁移版本和关键业务数据，并恢复同批次附件目录；停服后整组替换 data/platform.sqlite，不要混用旧 WAL/SHM。',
        '启动服务执行幂等迁移并验证 GET /api/health/detail；确认业务数据与附件目录一致后恢复对外服务，失败时按文档使用 pre-restore 自动备份回滚。'
      ]
    };
  } finally {
    if (candidate) candidate.close();
    try { unlinkSync(tempName); } catch { /* temporary cleanup best effort */ }
  }
}

export function sanitizedLogs(db, limit = 100) {
  const rows = db.prepare('SELECT id, user_id AS userId, action, summary, metadata, created_at AS createdAt FROM security_events ORDER BY created_at DESC, id LIMIT ?').all(limit);
  return { items: rows.map(({ metadata, ...row }) => ({ ...row, summary: redact(row.summary), metadata: redact(metadata) })), generatedAt: new Date().toISOString() };
}

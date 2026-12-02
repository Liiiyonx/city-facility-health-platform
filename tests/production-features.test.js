import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { backupResponse } from '../src/ops.js';
import { DatabaseSync } from 'node:sqlite';
import { closeServer, createPlatformServer, listen } from '../src/server.js';

async function startServer(t, { demoMode = true, seed = true } = {}) {
  const uploadDir = mkdtempSync(join(tmpdir(), 'cityhealth-production-test-'));
  const db = openDatabase({ filename: ':memory:', seed });
  const server = createPlatformServer({ db, uploadDir, demoMode });
  t.after(async () => {
    await closeServer(server);
    rmSync(uploadDir, { recursive: true, force: true });
  });
  const { url } = await listen(server, 0);
  return { db, uploadDir, url };
}

async function request(base, path, { method = 'GET', body, headers = {}, cookie, csrfToken } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...headers,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = bytes.toString('utf8');
  let data = text;
  if (text) {
    try { data = JSON.parse(text); } catch { /* binary download */ }
  }
  return { status: response.status, data, text, bytes, headers: response.headers };
}

async function adminSession(db, url) {
  const login = await request(url, '/api/auth/login', { method: 'POST', body: { username: 'admin', password: db.initialAdminPassword } });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  const csrfToken = login.data.csrfToken;
  const changed = await request(url, '/api/auth/password', {
    method: 'POST', cookie, csrfToken,
    body: { currentPassword: db.initialAdminPassword, newPassword: 'ProductionAdmin!123' }
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  return { cookie, csrfToken };
}

test('公众上报幂等：相同内容与并发重试复用编号，不同内容返回409', async (t) => {
  const { db, url } = await startServer(t);
  const payload = {
    type: 'crack', description: '测试社区外墙发现连续裂缝，需要工作人员现场核查。',
    location: '测试社区1栋南侧', communityId: 'community-1', buildingId: 'bld-1-1',
    idempotencyKey: '11111111111111111111111111111111'
  };
  const first = await request(url, '/api/public/reports', { method: 'POST', body: payload });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.idempotent, undefined);
  const retry = await request(url, '/api/public/reports', { method: 'POST', body: payload });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.code, first.data.code);
  assert.equal(retry.data.idempotent, true);
  const conflict = await request(url, '/api/public/reports', {
    method: 'POST', body: { ...payload, description: '测试内容已经发生变化，不能复用原来的幂等键。' }
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM public_reports WHERE idempotency_key = ?').get(payload.idempotencyKey).count, 1);

  const concurrentKey = '22222222222222222222222222222222';
  const results = await Promise.all(Array.from({ length: 4 }, () => request(url, '/api/public/reports', {
    method: 'POST', body: { ...payload, idempotencyKey: concurrentKey }
  })));
  assert.ok(results.every((result) => result.status === 200), JSON.stringify(results.map((result) => result.data)));
  assert.equal(new Set(results.map((result) => result.data.code)).size, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM public_reports WHERE idempotency_key = ?').get(concurrentKey).count, 1);
});

test('公众上报：未选社区或建筑时将空字符串归一为 NULL', async (t) => {
  const { db, url } = await startServer(t);
  const response = await request(url, '/api/public/reports', {
    method: 'POST',
    body: {
      type: 'crack', description: '测试线索未选择社区和建筑，应仍可正常提交。',
      location: '测试社区外围', communityId: '', buildingId: ''
    }
  });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const stored = db.prepare('SELECT community_id, building_id FROM public_reports WHERE code = ?').get(response.data.code);
  assert.equal(stored.community_id, null);
  assert.equal(stored.building_id, null);
});

test('附件证据：登记下载封存、重复封存幂等、越权与文件篡改拒绝', async (t) => {
  const { db, uploadDir, url } = await startServer(t);
  const headers = { 'x-user-id': 'gov-1' };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
  writeFileSync(join(uploadDir, 'qa-evidence.png'), png);
  const sha256 = createHash('sha256').update(png).digest('hex');
  const media = await request(url, '/api/media', {
    method: 'POST', headers,
    body: { inspectionId: 'insp-1', type: 'visible', fileName: 'qa-evidence.png', mimeType: 'image/png', path: 'qa-evidence.png', sha256, size: png.length }
  });
  assert.equal(media.status, 200, JSON.stringify(media.data));
  const created = await request(url, '/api/attachments', {
    method: 'POST', headers,
    body: { entityType: 'facility', entityId: 'fac-1', category: '现场照片', mediaId: media.data.id }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.immutable, false);
  assert.equal(created.data.sha256, sha256);

  const list = await request(url, '/api/attachments?entityType=facility&entityId=fac-1', { headers });
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 1);
  const download = await request(url, `/api/attachments/${created.data.id}/download`, { headers });
  assert.equal(download.status, 200);
  assert.deepEqual(download.bytes, png);

  const forbidden = await request(url, '/api/attachments?entityType=facility&entityId=fac-1', { headers: { 'x-user-id': 'community-2' } });
  assert.equal(forbidden.status, 403);
  const mismatch = await request(url, '/api/attachments', {
    method: 'POST', headers,
    body: { entityType: 'facility', entityId: 'fac-3', category: '错配证据', mediaId: media.data.id }
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.data.error.code, 'ENTITY_MISMATCH');

  const seal = await request(url, `/api/attachments/${created.data.id}/seal`, { method: 'POST', headers, body: {} });
  assert.equal(seal.status, 200, JSON.stringify(seal.data));
  assert.equal(seal.data.immutable, true);
  const sealedAgain = await request(url, `/api/attachments/${created.data.id}/seal`, { method: 'POST', headers, body: {} });
  assert.equal(sealedAgain.status, 200);
  assert.equal(sealedAgain.data.sealedAt, seal.data.sealedAt);

  const stored = db.prepare('SELECT storage_path FROM attachments WHERE id = ?').get(created.data.id);
  writeFileSync(join(uploadDir, stored.storage_path), Buffer.from('tampered'));
  const tampered = await request(url, `/api/attachments/${created.data.id}/download`, { headers });
  assert.equal(tampered.status, 409);
  assert.equal(tampered.data.error.code, 'HASH_MISMATCH');
});

test('附件证据：直接上传、去重、文件头校验、封存与越权保护', async (t) => {
  const { url } = await startServer(t);
  const headers = { 'x-user-id': 'gov-1' };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
  const payload = {
    entityType: 'facility', entityId: 'fac-1', category: '现场照片',
    fileName: 'direct-evidence.png', mimeType: 'image/png', dataBase64: png.toString('base64')
  };
  const created = await request(url, '/api/attachments/upload', { method: 'POST', headers, body: payload });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.mediaId, null);
  assert.equal(created.data.sha256, createHash('sha256').update(png).digest('hex'));
  const duplicate = await request(url, '/api/attachments/upload', { method: 'POST', headers, body: payload });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.id, created.data.id);
  const mismatch = await request(url, '/api/attachments/upload', {
    method: 'POST', headers, body: { ...payload, dataBase64: Buffer.from('not an image').toString('base64') }
  });
  assert.equal(mismatch.status, 415);
  assert.equal(mismatch.data.error.code, 'MIME_MISMATCH');
  const download = await request(url, `/api/attachments/${created.data.id}/download`, { headers });
  assert.equal(download.status, 200);
  assert.deepEqual(download.bytes, png);
  const forbidden = await request(url, `/api/attachments/${created.data.id}/download`, { headers: { 'x-user-id': 'community-2' } });
  assert.equal(forbidden.status, 403);
  const seal = await request(url, `/api/attachments/${created.data.id}/seal`, { method: 'POST', headers, body: {} });
  assert.equal(seal.status, 200);
  assert.equal(seal.data.immutable, true);
});

test('附件证据：物业、施工与专家只能访问本单位或本人分配范围', async (t) => {
  const { url } = await startServer(t);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=', 'base64');
  const payload = {
    entityType: 'facility', entityId: 'fac-1', category: '现场照片',
    fileName: 'scope-evidence.png', mimeType: 'image/png', dataBase64: png.toString('base64')
  };
  const created = await request(url, '/api/attachments/upload', { method: 'POST', headers: { 'x-user-id': 'gov-1' }, body: payload });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const ownUnit = await request(url, `/api/attachments/${created.data.id}/download`, { headers: { 'x-user-id': 'property-1' } });
  assert.equal(ownUnit.status, 200);
  const otherFacility = await request(url, '/api/attachments/upload', {
    method: 'POST', headers: { 'x-user-id': 'property-1' }, body: { ...payload, entityId: 'fac-2' }
  });
  assert.equal(otherFacility.status, 403);
  const otherOrder = await request(url, '/api/attachments?entityType=workorder&entityId=wo-3', { headers: { 'x-user-id': 'repair-1' } });
  assert.equal(otherOrder.status, 403);
  const unassignedExpert = await request(url, '/api/attachments?entityType=detection&entityId=det-4', { headers: { 'x-user-id': 'expert-1' } });
  assert.equal(unassignedExpert.status, 403);
  const assignedExpert = await request(url, '/api/attachments?entityType=detection&entityId=det-3', { headers: { 'x-user-id': 'expert-1' } });
  assert.equal(assignedExpert.status, 200);
});

test('报告快照：版本递增、数据库级不可变、社区周期报告相互隔离', async (t) => {
  const { db, url } = await startServer(t);
  db.prepare(`INSERT INTO users (id, name, role, role_label, org, expertise, active, region_id)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)`).run(
    'community-account-2', '文晖社区管理员', 'community', '社区管理人员', '文晖社区', '[]', 'community-2'
  );
  const headers = { 'x-user-id': 'community-1' };
  const first = await request(url, '/api/facilities/fac-1/report/snapshots', { method: 'POST', headers, body: {} });
  const second = await request(url, '/api/facilities/fac-1/report/snapshots', { method: 'POST', headers, body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(first.data.version, 1);
  assert.equal(second.data.version, 2);
  assert.throws(() => db.prepare('UPDATE report_snapshots SET data_json = ? WHERE id = ?').run('{}', first.data.id), /immutable/);
  assert.throws(() => db.prepare('DELETE FROM report_snapshots WHERE id = ?').run(first.data.id), /immutable/);

  const period = { from: '2026-01-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' };
  const community1 = await request(url, '/api/reports/snapshots', { method: 'POST', headers, body: { type: 'periodic', ...period } });
  const community2 = await request(url, '/api/reports/snapshots', {
    method: 'POST', headers: { 'x-user-id': 'community-account-2' }, body: { type: 'periodic', ...period }
  });
  assert.equal(community1.status, 200, JSON.stringify(community1.data));
  assert.equal(community2.status, 200, JSON.stringify(community2.data));
  assert.equal(community1.data.version, 1);
  assert.equal(community2.data.version, 1);
  assert.ok(community1.data.report.facilities.every((row) => row.communityName !== '文晖社区'));
  assert.ok(community2.data.report.facilities.every((row) => row.communityName !== '桂花苑社区'));
  const crossRead = await request(url, `/api/reports/snapshots/${community2.data.id}`, { headers });
  assert.equal(crossRead.status, 403);
  const history = await request(url, '/api/reports/snapshots?type=periodic', { headers });
  assert.equal(history.status, 200, JSON.stringify(history.data));
  assert.deepEqual(history.data.items.map((row) => row.id), [community1.data.id]);
  const facilityHistory = await request(url, '/api/reports/snapshots?type=facility&facilityId=fac-1', { headers });
  assert.deepEqual(facilityHistory.data.items.map((row) => row.version), [2, 1]);
  assert.equal(facilityHistory.data.items[0].facilityName, '桂花苑小区');
  for (const role of ['repair-1', 'property-1', 'inspector-1']) {
    const deniedRead = await request(url, `/api/reports/snapshots/${first.data.id}`, { headers: { 'x-user-id': role } });
    assert.equal(deniedRead.status, 403);
    const deniedList = await request(url, '/api/reports/snapshots', { headers: { 'x-user-id': role } });
    assert.equal(deniedList.status, 403);
  }
});

test('运维：健康检查、指标日志权限、SQLite备份与校验后离线恢复边界', async (t) => {
  const { db, uploadDir, url } = await startServer(t, { demoMode: false });
  const session = await adminSession(db, url);
  const health = await request(url, '/api/health/detail');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');
  assert.equal(health.data.database, 'ok');
  assert.equal(health.data.storage, 'ok');

  const denied = await request(url, '/api/ops/metrics', { headers: { 'x-user-id': 'gov-1' } });
  assert.equal(denied.status, 403);
  const metrics = await request(url, '/api/ops/metrics', { cookie: session.cookie });
  assert.equal(metrics.status, 200);
  assert.ok(metrics.data.requests.total > 0);
  assert.equal(metrics.data.sampleLimit, 2000);

  db.prepare('INSERT INTO security_events (id, user_id, action, summary, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('ops-test-event', 'admin-1', '测试', 'token=secret-value', JSON.stringify({ password: 'hidden-value' }), new Date().toISOString());
  const logs = await request(url, '/api/ops/logs', { cookie: session.cookie });
  assert.equal(logs.status, 200);
  assert.ok(logs.data.items.some((row) => row.id === 'ops-test-event' && !row.summary.includes('secret-value') && !row.metadata.includes('hidden-value')));

  const backup = await request(url, '/api/backup', { method: 'POST', cookie: session.cookie, csrfToken: session.csrfToken, body: {} });
  assert.equal(backup.status, 200, JSON.stringify(backup.data));
  assert.equal(backup.bytes.subarray(0, 16).toString('ascii'), 'SQLite format 3\0');
  assert.match(backup.headers.get('content-type'), /sqlite/);
  const restore = await request(url, '/api/restore', {
    method: 'POST', cookie: session.cookie, csrfToken: session.csrfToken,
    body: { base64: backup.bytes.toString('base64') }
  });
  assert.equal(restore.status, 200, JSON.stringify(restore.data));
  assert.equal(restore.data.applied, false);
  assert.equal(restore.data.maintenanceRequired, true);
  assert.ok(restore.data.maintenanceSteps.some((step) => step.includes('scripts/restore.mjs --db') && step.includes('--out')));
  assert.equal(readdirSync(join(uploadDir, 'backups')).filter((name) => name.startsWith('pre-restore-')).length, 1);
  const invalid = await request(url, '/api/restore', {
    method: 'POST', cookie: session.cookie, csrfToken: session.csrfToken,
    body: { base64: Buffer.from('not a sqlite database').toString('base64') }
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.error.code, 'INVALID_SQLITE');
});

test('缺少 serialize() 的 node:sqlite（Node 22）仍能导出可用备份', (t) => {
  const db = openDatabase({ filename: ':memory:' });
  const dir = mkdtempSync(join(tmpdir(), 'cityhealth-backup-compat-'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.serialize = undefined;

  const backup = backupResponse(db);
  assert.equal(backup.bytes.subarray(0, 16).toString('ascii'), 'SQLite format 3\0');
  assert.match(backup.sha256, /^[0-9a-f]{64}$/);
  assert.equal(backup.bytes.length > 4096, true, '快照不应为空库');

  const target = join(dir, 'backup.sqlite');
  writeFileSync(target, backup.bytes);
  const copy = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(copy.prepare('SELECT COUNT(*) AS count FROM facilities').get().count, 6);
  } finally {
    copy.close();
  }
});

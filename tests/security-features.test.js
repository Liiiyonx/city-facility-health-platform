import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { closeServer, createPlatformServer, listen } from '../src/server.js';

async function startServer(t, { demoMode = false, roleDirectory = false, seed = true } = {}) {
  const uploadDir = mkdtempSync(join(tmpdir(), 'cityhealth-security-test-'));
  const db = openDatabase({ filename: ':memory:', seed });
  const server = createPlatformServer({ db, uploadDir, demoMode, roleDirectory });
  t.after(async () => {
    await closeServer(server);
    rmSync(uploadDir, { recursive: true, force: true });
  });
  const { url } = await listen(server, 0);
  return { db, url };
}

async function request(base, path, { method = 'GET', cookie, csrfToken, body, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let data = text;
  if (text) {
    try { data = JSON.parse(text); } catch { /* CSV and text responses */ }
  }
  return { status: response.status, data, text, headers: response.headers };
}

async function login(base, username, password) {
  const response = await request(base, '/api/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(response.status, 200, `登录失败：${JSON.stringify(response.data)}`);
  const setCookie = response.headers.get('set-cookie');
  assert.match(setCookie, /^cityhealth_session=[^;]+;/);
  assert.match(setCookie, /;\s*HttpOnly(?:;|$)/i);
  assert.match(setCookie, /;\s*SameSite=Strict(?:;|$)/i);
  assert.match(setCookie, /;\s*Path=\/(?:;|$)/i);
  return { cookie: setCookie.split(';', 1)[0], csrfToken: response.data.csrfToken, user: response.data };
}

async function changePassword(base, session, currentPassword, newPassword) {
  const response = await request(base, '/api/auth/password', {
    method: 'POST', cookie: session.cookie, csrfToken: session.csrfToken,
    body: { currentPassword, newPassword }
  });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return { ...session, user: { ...session.user, mustChangePassword: false } };
}

function csvRow(values) {
  return values.map(value => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  }).join(',');
}

function facilityCsv(rows) {
  return '\uFEFF' + [
    csvRow(['设施名称', '地址', '分类', '街道ID', '社区ID', '管理单位', '建成年份', '结构类型', '经度', '纬度', '外部编号']),
    ...rows.map(row => csvRow(row))
  ].join('\r\n');
}

function count(db, table) {
  return db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
}

async function ensureOrganization(base, name, type) {
  const headers = { 'x-user-id': 'gov-1' };
  const existing = await request(base, '/api/organizations', { headers });
  assert.equal(existing.status, 200);
  const found = existing.data.find(row => row.name === name && row.active === 1);
  if (found) return found;
  const created = await request(base, '/api/organizations', {
    method: 'POST', headers,
    body: { name, type, contact: '测试联系人', phone: '13800000000' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  return { id: created.data.id, name, type, active: 1 };
}

test('演示账号：一键填入凭据仅限演示模式且可真实登录', async (t) => {
  const { db, url } = await startServer(t, { demoMode: true });
  db.prepare("UPDATE users SET username = id WHERE role <> 'admin'").run();
  db.prepare("UPDATE users SET username = 'custom-street', password_hash = 'custom-hash' WHERE id = 'street-1'").run();
  const [demoUsers, concurrent] = await Promise.all([
    request(url, '/api/auth/demo-users'),
    request(url, '/api/auth/demo-users')
  ]);
  assert.equal(demoUsers.status, 200, JSON.stringify(demoUsers.data));
  const government = demoUsers.data.find(user => user.id === 'gov-1');
  assert.ok(government, '演示账号列表缺少政府角色');
  assert.match(government.username, /^demo-/);
  assert.ok(government.demoPassword.length >= 10, '演示密码至少10个字符');
  assert.equal(concurrent.data.find(user => user.id === 'gov-1').demoPassword, government.demoPassword, '并发加载应返回同一组演示凭据');
  assert.equal(demoUsers.data.find(user => user.role === 'admin').demoPassword, null, '不得返回正式管理员密码');
  assert.equal(demoUsers.data.every(user => user.passwordless === true), true, '演示模式必须声明免密可直入，前端据此区分两种清单');
  const custom = demoUsers.data.find(user => user.id === 'street-1');
  assert.equal(custom.username, 'custom-street', '不得覆盖自定义用户名');
  assert.equal(custom.demoPassword, null, '不得返回自定义账号密码');
  assert.equal(db.prepare('SELECT password_hash FROM users WHERE id = ?').get('street-1').password_hash, 'custom-hash', '不得覆盖自定义账号密码');

  const session = await login(url, government.username, government.demoPassword);
  assert.equal(session.user.id, 'gov-1');
  assert.equal(session.user.mustChangePassword, false, '演示账号不应触发首次改密');
  const stored = db.prepare('SELECT username, must_change_password FROM users WHERE id = ?').get('gov-1');
  assert.equal(stored.username, government.username);
  assert.equal(stored.must_change_password, 0);
  const repeated = await request(url, '/api/auth/demo-users');
  assert.equal(repeated.data.find(user => user.id === 'gov-1').demoPassword, government.demoPassword, '同一进程重复加载应保持演示凭据稳定');
  await changePassword(url, session, government.demoPassword, 'ChangedDemo!123');
  const refreshed = await request(url, '/api/auth/demo-users');
  assert.equal(refreshed.data.find(user => user.id === 'gov-1').demoPassword, 'ChangedDemo!123', '演示账号改密后一键填入应返回新密码');
  const relogged = await login(url, government.username, 'ChangedDemo!123');
  assert.equal(relogged.user.id, 'gov-1');
});

test('角色清单：安全模式开启后只暴露用户名，不含口令、不写库、不免密', async (t) => {
  const { db, url } = await startServer(t, { roleDirectory: true });
  const snapshot = () => JSON.stringify(db.prepare('SELECT id, username, password_hash AS hash FROM users ORDER BY id').all());
  const before = snapshot();
  const response = await request(url, '/api/auth/demo-users');
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.ok(Array.isArray(response.data) && response.data.length >= 9, '清单应覆盖全部活跃角色账号');
  for (const user of response.data) {
    for (const [key, value] of Object.entries(user)) {
      if (/password/i.test(key) && key !== 'passwordless') assert.equal(value, null, `字段 ${key} 不得携带口令`);
    }
    assert.equal(user.passwordless, false, '安全模式不得声明免密');
  }
  assert.equal(snapshot(), before, '匿名 GET 清单不得改动 users 表');
  assert.equal((await request(url, '/api/auth/demo', { method: 'POST', body: { userId: 'gov-1' } })).status, 403, '清单模式不得开放免密登录');
  assert.equal((await request(url, '/api/session', { method: 'PUT', body: { userId: 'gov-1' } })).status, 403);
  assert.equal((await request(url, '/api/facilities', { headers: { 'x-user-id': 'gov-1' } })).status, 403);
});

test('演示模式：管理员直接进入不触发首次改密阻断', async (t) => {
  const { db, url } = await startServer(t, { demoMode: true });
  db.prepare("UPDATE users SET must_change_password = 1 WHERE id = 'admin-1'").run();
  const response = await request(url, '/api/auth/demo', { method: 'POST', body: { userId: 'admin-1' } });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(response.data.mustChangePassword, false);
  assert.equal(db.prepare("SELECT must_change_password FROM users WHERE id = 'admin-1'").get().must_change_password, 0);
  const cookie = response.headers.get('set-cookie').split(';', 1)[0];
  const facilities = await request(url, '/api/facilities', { cookie });
  assert.equal(facilities.status, 200, JSON.stringify(facilities.data));
});

test('真实认证：初始管理员登录、HttpOnly/Strict Cookie、会话CSRF与安全模式边界', async (t) => {
  const { db, url } = await startServer(t);
  assert.equal(typeof db.initialAdminPassword, 'string');
  assert.ok(db.initialAdminPassword.length >= 10);

  const spoofed = await request(url, '/api/facilities', { headers: { 'x-user-id': 'gov-1' } });
  assert.equal(spoofed.status, 403, '安全模式不得接受 x-user-id 冒充身份');
  assert.equal((await request(url, '/api/auth/demo-users')).status, 404);
  assert.equal((await request(url, '/api/session', { method: 'PUT', body: { userId: 'gov-1' } })).status, 403);

  const admin = await login(url, 'admin', db.initialAdminPassword);
  assert.equal(admin.user.id, 'admin-1');
  assert.equal(admin.user.role, 'admin');
  assert.equal(admin.user.mustChangePassword, true);
  assert.equal(admin.user.demoMode, false);
  assert.match(admin.csrfToken, /^[A-Za-z0-9_-]{32,}$/);
  const session = await request(url, '/api/session', { cookie: admin.cookie });
  assert.equal(session.status, 200);
  assert.equal(session.data.id, 'admin-1');
  assert.equal(session.data.csrfToken, admin.csrfToken);
  assert.equal(session.data.demoMode, false);

  const forcedChange = await request(url, '/api/notifications/read', {
    method: 'POST', cookie: admin.cookie, csrfToken: admin.csrfToken, body: { all: 1 }
  });
  assert.equal(forcedChange.status, 403);
  assert.equal(forcedChange.data.error.code, 'PASSWORD_CHANGE_REQUIRED', '首次登录必须强制修改密码');
  const activated = await changePassword(url, admin, db.initialAdminPassword, 'ActivatedAdmin!123');
  const noCsrf = await request(url, '/api/notifications/read', { method: 'POST', cookie: activated.cookie, body: { all: 1 } });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.data.error.code, 'CSRF_FAILED');
  const wrongCsrf = await request(url, '/api/notifications/read', {
    method: 'POST', cookie: activated.cookie, csrfToken: `${activated.csrfToken}x`, body: { all: 1 }
  });
  assert.equal(wrongCsrf.status, 403);
  assert.equal(wrongCsrf.data.error.code, 'CSRF_FAILED');
  const withCsrf = await request(url, '/api/notifications/read', {
    method: 'POST', cookie: activated.cookie, csrfToken: activated.csrfToken, body: { all: 1 }
  });
  assert.equal(withCsrf.status, 200);
  assert.equal(withCsrf.data.ok, true);
  const badOrigin = await request(url, '/api/notifications/read', {
    method: 'POST', cookie: activated.cookie, csrfToken: activated.csrfToken,
    headers: { Origin: 'https://attacker.invalid' }, body: { all: 1 }
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(badOrigin.data.error.code, 'ORIGIN_REJECTED');

  const wrongPassword = await request(url, '/api/auth/login', {
    method: 'POST', body: { username: 'admin', password: 'definitely-wrong-password' }
  });
  assert.equal(wrongPassword.status, 403);
  assert.equal(wrongPassword.headers.get('set-cookie'), null);
  assert.equal(count(db, 'sessions'), 1, '错误密码不得创建会话');
  assert.ok(db.prepare("SELECT id FROM security_events WHERE action = '登录失败'").get());
  const stillLoggedIn = await request(url, '/api/session', { cookie: admin.cookie });
  assert.equal(stillLoggedIn.status, 200, '错误密码不得撤销已有会话');
});

test('真实认证：用户管理权限、账号创建更新停用与安全事件记录', async (t) => {
  const { db, url } = await startServer(t);
  const admin = await changePassword(url, await login(url, 'admin', db.initialAdminPassword), db.initialAdminPassword, 'UserAdmin!123');
  const govCreated = await request(url, '/api/users', {
    method: 'POST', cookie: admin.cookie, csrfToken: admin.csrfToken,
    body: { name: '测试监管员', username: 'test.gov', password: 'Government!123', role: 'government', roleLabel: '政府监管人员', org: '区住建局' }
  });
  assert.equal(govCreated.status, 200, JSON.stringify(govCreated.data));
  const gov = await changePassword(url, await login(url, 'test.gov', 'Government!123'), 'Government!123', 'Government!456');
  assert.equal((await request(url, '/api/users', { cookie: gov.cookie })).status, 403, '非管理员不得读取用户管理');
  const forbiddenCreate = await request(url, '/api/users', {
    method: 'POST', cookie: gov.cookie, csrfToken: gov.csrfToken,
    body: { name: '越权用户', username: 'forbidden-user', password: 'Forbidden!123', role: 'admin', roleLabel: '管理员', org: '测试' }
  });
  assert.equal(forbiddenCreate.status, 403);
  assert.equal(db.prepare("SELECT id FROM users WHERE username = 'forbidden-user'").get(), undefined);

  const created = await request(url, '/api/users', {
    method: 'POST', cookie: admin.cookie, csrfToken: admin.csrfToken,
    body: { name: '测试街道员', username: 'Test.Street', password: 'Street!12345', role: 'street', roleLabel: '街道管理人员', org: '试点街道', regionId: 'street-1' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const userId = created.data.id;
  const stored = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  assert.equal(stored.username, 'test.street');
  assert.equal(stored.role, 'street');
  assert.equal(stored.region_id, 'street-1');
  assert.equal(stored.must_change_password, 1);
  assert.notEqual(stored.password_hash, 'Street!12345');
  assert.match(stored.password_hash, /^scrypt\$/);
  assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action = '新建用户' AND object_id = ?").get(userId));

  const duplicate = await request(url, '/api/users', {
    method: 'POST', cookie: admin.cookie, csrfToken: admin.csrfToken,
    body: { name: '重复用户', username: 'test.street', password: 'Street!12345', role: 'street', roleLabel: '街道管理人员', org: '试点街道', regionId: 'street-1' }
  });
  assert.equal(duplicate.status, 409);
  const weak = await request(url, '/api/users', {
    method: 'POST', cookie: admin.cookie, csrfToken: admin.csrfToken,
    body: { name: '弱密码用户', username: 'weak-user', password: 'short', role: 'street', roleLabel: '街道管理人员', org: '试点街道' }
  });
  assert.equal(weak.status, 400);
  const invalidRole = await request(url, '/api/users', {
    method: 'POST', cookie: admin.cookie, csrfToken: admin.csrfToken,
    body: { name: '非法角色', username: 'invalid-role', password: 'Street!12345', role: 'root', roleLabel: '非法角色', org: '测试' }
  });
  assert.equal(invalidRole.status, 400);

  const street = await login(url, 'test.street', 'Street!12345');
  assert.equal(street.user.mustChangePassword, true);
  assert.equal(street.user.regionId, 'street-1');
  assert.equal((await request(url, '/api/facilities/fac-3', { cookie: street.cookie })).status, 403, '未修改初始密码不得访问业务数据');
  await changePassword(url, street, 'Street!12345', 'Street!67890');
  assert.equal((await request(url, '/api/users', { cookie: street.cookie })).status, 403);
  assert.equal((await request(url, '/api/facilities/fac-1', { cookie: street.cookie })).status, 200, '账号ID与辖区ID分离后仍可访问所属街道设施');
  assert.equal((await request(url, '/api/facilities/fac-3', { cookie: street.cookie })).status, 403, '街道用户不得访问其他街道设施');

  const updated = await request(url, `/api/users/${userId}`, {
    method: 'PATCH', cookie: admin.cookie, csrfToken: admin.csrfToken,
    body: { name: '已停用街道员', active: 0 }
  });
  assert.equal(updated.status, 200);
  assert.equal((await request(url, '/api/session', { cookie: street.cookie })).status, 403, '停用账号必须撤销已有会话');
  const disabledLogin = await request(url, '/api/auth/login', {
    method: 'POST', body: { username: 'test.street', password: 'Street!67890' }
  });
  assert.equal(disabledLogin.status, 403);
  assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action = '更新用户' AND object_id = ?").get(userId));

  const lastAdmin = await request(url, `/api/users/${admin.user.id}`, {
    method: 'PATCH', cookie: admin.cookie, csrfToken: admin.csrfToken, body: { active: 0 }
  });
  assert.equal(lastAdmin.status, 400, '不得停用当前登录管理员');
});

test('真实认证：修改密码撤销其他会话并允许新密码登录', async (t) => {
  const { db, url } = await startServer(t);
  const first = await login(url, 'admin', db.initialAdminPassword);
  const second = await login(url, 'admin', db.initialAdminPassword);
  assert.equal(count(db, 'sessions'), 2);
  const newPassword = 'NewAdmin!2026';
  const wrongCurrent = await request(url, '/api/auth/password', {
    method: 'POST', cookie: first.cookie, csrfToken: first.csrfToken,
    body: { currentPassword: 'WrongCurrent!123', newPassword }
  });
  assert.equal(wrongCurrent.status, 403);
  assert.equal(count(db, 'sessions'), 2);

  const changed = await request(url, '/api/auth/password', {
    method: 'POST', cookie: first.cookie, csrfToken: first.csrfToken,
    body: { currentPassword: db.initialAdminPassword, newPassword }
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.ok, true);
  assert.equal((await request(url, '/api/session', { cookie: first.cookie })).status, 200, '修改密码的当前会话应保留');
  assert.equal((await request(url, '/api/session', { cookie: second.cookie })).status, 403, '其他会话必须被撤销');
  assert.equal(count(db, 'sessions'), 1);
  assert.equal(db.prepare("SELECT must_change_password FROM users WHERE id = 'admin-1'").get().must_change_password, 0);

  const oldPassword = await request(url, '/api/auth/login', {
    method: 'POST', body: { username: 'admin', password: db.initialAdminPassword }
  });
  assert.equal(oldPassword.status, 403);
  const relogged = await login(url, 'admin', newPassword);
  assert.equal(relogged.user.mustChangePassword, false);
  assert.notEqual(relogged.csrfToken, first.csrfToken);
  const reused = await request(url, '/api/auth/password', {
    method: 'POST', cookie: first.cookie, csrfToken: first.csrfToken,
    body: { currentPassword: newPassword, newPassword }
  });
  assert.equal(reused.status, 400, '新旧密码相同必须拒绝');
});

test('设施CSV导入导出完整，非法第二批数据导致整批回滚', async (t) => {
  const { db, url } = await startServer(t, { demoMode: true });
  const headers = { 'x-user-id': 'gov-1' };
  const template = await request(url, '/api/facilities/template.csv', { headers });
  assert.equal(template.status, 200);
  assert.match(template.headers.get('content-type'), /^text\/csv/);
  assert.match(template.headers.get('content-disposition'), /attachment/);
  assert.match(template.text, /设施名称.*地址.*街道ID.*社区ID/);
  assert.match(template.text, /示例设施/);
  assert.equal(template.headers.get('x-content-type-options'), 'nosniff');

  const validCsv = facilityCsv([
    ['导入测试小区"A"', '测试路1号', '住宅楼', 'street-1', 'community-1', '测试物业', '2008', '框架结构', '120.1', '30.2', 'EXT-A'],
    ['导入测试小区B', '测试路2号', '公共建筑', 'street-1', 'community-2', '测试管理单位', '2010', '钢结构', '120.2', '30.3', 'EXT-B']
  ]);
  const beforeImport = { facilities: count(db, 'facilities'), audits: count(db, 'audit_logs') };
  const imported = await request(url, '/api/facilities/import', { method: 'POST', headers, body: { csv: validCsv } });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  assert.equal(imported.data.imported, 2);
  assert.deepEqual(imported.data.errors, []);
  assert.equal(imported.data.records.length, 2);
  assert.equal(count(db, 'facilities'), beforeImport.facilities + 2);
  for (const record of imported.data.records) {
    assert.ok(record.id);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = '导入设施档案' AND object_id = ?").get(record.id).count, 1);
  }
  const exported = await request(url, '/api/facilities/export.csv', { headers });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /^text\/csv/);
  assert.match(exported.text, /导入测试小区""A""/);
  assert.match(exported.text, /导入测试小区B/);
  assert.match(exported.text, /EXT-A/);
  assert.match(exported.text, /桂花苑小区/);

  const invalidCsv = facilityCsv([
    ['本不应落库小区', '回滚路1号', '住宅楼', 'street-1', 'community-1', '测试物业', '2008'],
    ['非法社区小区', '回滚路2号', '住宅楼', 'street-1', 'not-a-community', '测试物业', '2008']
  ]);
  const beforeInvalid = { facilities: count(db, 'facilities'), audits: count(db, 'audit_logs') };
  const rejected = await request(url, '/api/facilities/import', { method: 'POST', headers, body: { csv: invalidCsv } });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.data.error.code, 'IMPORT_VALIDATION_FAILED');
  assert.match(rejected.data.error.message, /第3行/);
  assert.equal(count(db, 'facilities'), beforeInvalid.facilities, '非法批次不得留下第一条合法记录');
  assert.equal(count(db, 'audit_logs'), beforeInvalid.audits, '非法批次不得写入导入审计');
  assert.equal(db.prepare("SELECT id FROM facilities WHERE name = '本不应落库小区'").get(), undefined);

  const forbidden = await request(url, '/api/facilities/import', {
    method: 'POST', headers: { 'x-user-id': 'repair-1' }, body: { csv: validCsv }
  });
  assert.equal(forbidden.status, 403);
  assert.equal(count(db, 'facilities'), beforeInvalid.facilities);
});

test('已确认公众报告转换生成真实检测评估响应工单，重复转换返回409', async (t) => {
  const { db, url } = await startServer(t, { demoMode: true });
  const created = await request(url, '/api/public/reports', {
    method: 'POST',
    body: { type: 'crack', description: '公众线索转工单测试：外墙裂缝需要现场核查。', location: '桂花苑社区1幢南侧', communityId: 'community-1', buildingId: 'bld-1-1' }
  });
  assert.equal(created.status, 200);
  const report = db.prepare('SELECT * FROM public_reports WHERE code = ?').get(created.data.code);
  const organization = await ensureOrganization(url, '城维工程有限公司', '施工单位');
  const premature = await request(url, `/api/public/reports/${report.id}/convert`, {
    method: 'POST', headers: { 'x-user-id': 'gov-1' },
    body: { buildingId: 'bld-1-1', expertGrade: 'IV', unitId: organization.id, owner: '李维修', dueAt: new Date(Date.now() + 86_400_000).toISOString(), requirement: '未确认不得转单' }
  });
  assert.equal(premature.status, 400);
  for (const status of ['待筛查', '待专家复核', '复核中', '已确认']) {
    const handled = await request(url, `/api/public/reports/${report.id}`, {
      method: 'PATCH', headers: { 'x-user-id': 'expert-1' }, body: { status, feedback: `测试：${status}` }
    });
    assert.equal(handled.status, 200, `${status}: ${JSON.stringify(handled.data)}`);
  }
  const before = { workorders: count(db, 'workorders'), detections: count(db, 'detections'), assessments: count(db, 'assessments'), inspections: count(db, 'inspections'), responses: count(db, 'responses') };
  const converted = await request(url, `/api/public/reports/${report.id}/convert`, {
    method: 'POST', headers: { 'x-user-id': 'gov-1' },
    body: { buildingId: 'bld-1-1', expertGrade: 'III', severity: 70, unitId: organization.id, owner: '李维修', dueAt: new Date(Date.now() + 86_400_000).toISOString(), requirement: '完成裂缝核查与专业处置。' }
  });
  assert.equal(converted.status, 200, JSON.stringify(converted.data));
  assert.equal(converted.data.status, '待接单');
  const order = db.prepare('SELECT * FROM workorders WHERE id = ?').get(converted.data.workorderId);
  assert.equal(order.source_type, 'public');
  assert.equal(order.source_id, report.id);
  assert.equal(order.public_report_id, report.id);
  assert.equal(order.facility_id, 'fac-1');
  assert.equal(order.building_id, 'bld-1-1');
  assert.equal(order.grade, 'III');
  assert.equal(db.prepare('SELECT status, workorder_id FROM public_reports WHERE id = ?').get(report.id).status, '已转工单');
  assert.equal(db.prepare('SELECT workorder_id FROM public_reports WHERE id = ?').get(report.id).workorder_id, order.id);
  assert.equal(count(db, 'workorders'), before.workorders + 1);
  assert.equal(count(db, 'detections'), before.detections + 1);
  assert.equal(count(db, 'assessments'), before.assessments + 1);
  assert.equal(count(db, 'inspections'), before.inspections + 1);
  assert.equal(count(db, 'responses'), before.responses + 1);
  const chain = db.prepare(`SELECT w.id AS workorderId, w.assessment_id AS assessmentId, w.detection_id AS detectionId,
    d.analysis_id AS analysisId, a.inspection_id AS inspectionId, r.id AS responseId
    FROM workorders w JOIN detections d ON d.id = w.detection_id JOIN analyses a ON a.id = d.analysis_id
    JOIN assessments ass ON ass.id = w.assessment_id JOIN responses r ON r.assessment_id = ass.id WHERE w.id = ?`).get(order.id);
  assert.ok(chain.workorderId && chain.assessmentId && chain.detectionId && chain.analysisId && chain.inspectionId && chain.responseId, '转工单必须建立完整真实业务链');
  assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action = '公众线索转工单' AND object_id = ?").get(report.id));
  assert.ok(db.prepare("SELECT id FROM workorder_events WHERE workorder_id = ? AND note LIKE ?").get(order.id, `%${report.code}%`));

  const repeated = await request(url, `/api/public/reports/${report.id}/convert`, {
    method: 'POST', headers: { 'x-user-id': 'gov-1' },
    body: { buildingId: 'bld-1-1', expertGrade: 'IV', unitId: organization.id, owner: '李维修', dueAt: new Date(Date.now() + 86_400_000).toISOString(), requirement: '不得重复生成' }
  });
  assert.equal(repeated.status, 409);
  assert.equal(repeated.data.error.code, 'ALREADY_CONVERTED');
  assert.equal(count(db, 'workorders'), before.workorders + 1, '重复转换不得新增工单');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workorders WHERE public_report_id = ?').get(report.id).count, 1);
});

test('工单自动派发、手动转派与重复建单防护', async (t) => {
  const { db, url } = await startServer(t, { demoMode: true });
  const analyzed = await request(url, '/api/inspections/insp-extra-3/analyze', {
    method: 'POST', headers: { 'x-user-id': 'gov-1' },
    body: { defectType: 'spall', severity: 95, componentImportance: 'structural', environment: 80 }
  });
  assert.equal(analyzed.status, 200);
  await ensureOrganization(url, '城维工程有限公司', '施工单位');
  await ensureOrganization(url, '桂花苑物业服务中心', '物业');
  const repairOrg = await ensureOrganization(url, '城维工程有限公司', '施工单位');
  const body = {
    assessmentId: analyzed.data.assessment.id, unitId: repairOrg.id, owner: '李维修',
    dueAt: new Date(Date.now() + 86_400_000).toISOString(), requirement: '自动派发测试：完成结构修复。'
  };
  const auto = await request(url, '/api/workorders', { method: 'POST', headers: { 'x-user-id': 'gov-1' }, body });
  assert.equal(auto.status, 200);
  assert.equal(auto.data.status, '待接单');
  assert.equal(db.prepare('SELECT unit, status FROM workorders WHERE id = ?').get(auto.data.id).unit, '城维工程有限公司');
  assert.ok(db.prepare("SELECT id FROM workorder_events WHERE workorder_id = ? AND note LIKE '已自动派发给%'").get(auto.data.id));
  const repair = db.prepare("SELECT id FROM users WHERE org = '城维工程有限公司' AND role = 'repair' AND active = 1").get();
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id = ? AND type = '工单派发' AND entity_id = ?").get(repair.id, auto.data.id));
  const duplicate = await request(url, '/api/workorders', { method: 'POST', headers: { 'x-user-id': 'gov-1' }, body });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.error.code, 'DUPLICATE_WORKORDER');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workorders WHERE assessment_id = ?').get(body.assessmentId).count, 1);

  const propertyOrg = await ensureOrganization(url, '桂花苑物业服务中心', '物业');
  const assigned = await request(url, '/api/workorders/wo-1/assign', {
    method: 'PATCH', headers: { 'x-user-id': 'gov-1' },
    body: { unitId: propertyOrg.id, owner: '钱物业', dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), requirement: '手动派发测试：物业现场核查。', reason: '按设施管理责任转派' }
  });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
  const manualOrder = db.prepare('SELECT * FROM workorders WHERE id = ?').get('wo-1');
  assert.equal(manualOrder.unit, '桂花苑物业服务中心');
  assert.equal(manualOrder.status, '待接单');
  assert.equal(manualOrder.overdue, 0);
  const event = db.prepare("SELECT * FROM workorder_events WHERE workorder_id = 'wo-1' ORDER BY created_at DESC LIMIT 1").get();
  assert.equal(event.status, '转派');
  assert.match(event.note, /城维工程有限公司 → 桂花苑物业服务中心/);
  assert.match(event.note, /按设施管理责任转派/);
  assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action = '转派治理工单' AND object_id = 'wo-1'").get());
  const propertyUser = db.prepare("SELECT id FROM users WHERE org = '桂花苑物业服务中心' AND role = 'property' AND active = 1").get();
  assert.ok(db.prepare("SELECT id FROM notifications WHERE user_id = ? AND type = '工单转派' AND entity_id = 'wo-1'").get(propertyUser.id));
  assert.equal((await request(url, '/api/workorders/wo-1', {
    method: 'PATCH', headers: { 'x-user-id': 'repair-1' }, body: { status: '处理中' }
  })).status, 403, '转派后原维修单位不得继续处理');

  const reassigned = await request(url, '/api/workorders/wo-1/assign', {
    method: 'PATCH', headers: { 'x-user-id': 'gov-1' },
    body: { unitId: repairOrg.id, owner: '李维修', dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), reason: '需施工单位专业处置' }
  });
  assert.equal(reassigned.status, 200);
  assert.equal(db.prepare("SELECT requirement FROM workorders WHERE id = 'wo-1'").get().requirement, '手动派发测试：物业现场核查。');
});

test('SLA超时升级复核、响应和工单，重复检查不重复通知或审计', async (t) => {
  const { db, url } = await startServer(t, { demoMode: true });
  const overdue = new Date(Date.now() - 60_000).toISOString();
  db.prepare("UPDATE reviews SET status = '待接单', due_at = ? WHERE id = 'review-3'").run(overdue);
  db.prepare("UPDATE responses SET due_at = ? WHERE id = 'response-3'").run(overdue);
  db.prepare("UPDATE workorders SET due_at = ?, overdue = 0 WHERE id = 'wo-2'").run(overdue);
  const expected = [
    { table: 'reviews', id: 'review-3', status: '超时', action: '专家复核超时', type: 'review' },
    { table: 'responses', id: 'response-3', status: '已超时', action: '部门响应超时', type: 'response' },
    { table: 'workorders', id: 'wo-2', status: '处理中', action: '整改工单超时', type: 'workorder' }
  ];
  for (const item of expected) {
    const before = db.prepare(`SELECT COUNT(*) AS count FROM notifications WHERE type = 'SLA超时' AND entity_type = ? AND entity_id = ?`).get(item.type, item.id).count;
    assert.equal(before, 0, '测试需要无既有超时通知');
  }
  const overview = await request(url, '/api/sla/overview', { headers: { 'x-user-id': 'gov-1' } });
  assert.equal(overview.status, 200);
  assert.ok(overview.data.overdueReviews >= 1);
  assert.ok(overview.data.overdueResponses >= 1);
  assert.ok(overview.data.overdueWorkorders >= 1);
  for (const item of expected) {
    if (item.table === 'workorders') {
      assert.equal(db.prepare('SELECT overdue FROM workorders WHERE id = ?').get(item.id).overdue, 1);
      assert.equal(db.prepare('SELECT status FROM workorders WHERE id = ?').get(item.id).status, item.status);
    } else {
      assert.equal(db.prepare(`SELECT status FROM ${item.table} WHERE id = ?`).get(item.id).status, item.status);
    }
    const notifications = db.prepare("SELECT * FROM notifications WHERE type = 'SLA超时' AND entity_type = ? AND entity_id = ?").all(item.type, item.id);
    assert.ok(notifications.length > 0, `${item.id} 超时未通知`);
    assert.ok(notifications.every(row => row.user_id && row.title && row.body));
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = ? AND object_id = ?").get(item.action, item.id).count, 1);
  }
  const firstCounts = {
    notifications: count(db, 'notifications'),
    audit: db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action IN ('专家复核超时', '部门响应超时', '整改工单超时')").get().count
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    assert.equal((await request(url, '/api/sla/overview', { headers: { 'x-user-id': 'gov-1' } })).status, 200);
  }
  assert.equal(count(db, 'notifications'), firstCounts.notifications, '重复检查不得产生重复超时通知');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action IN ('专家复核超时', '部门响应超时', '整改工单超时')").get().count, firstCounts.audit, '重复检查不得产生重复超时审计');
});

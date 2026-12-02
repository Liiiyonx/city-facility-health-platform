import { randomBytes, scrypt as scryptCallback, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);

export function hashPasswordSync(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 128) {
    const error = new Error('密码长度必须为10—128个字符');
    error.status = 400;
    error.code = 'WEAK_PASSWORD';
    throw error;
  }
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(password, salt, 64).toString('hex')}`;
}

export async function hashPassword(password) {
  return hashPasswordSync(password);
}

export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [scheme, salt, expected] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const actual = await scrypt(password, salt, 64);
  const expectedBuffer = Buffer.from(expected, 'hex');
  return expectedBuffer.length === actual.length && timingSafeEqual(actual, expectedBuffer);
}

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function tokenDigest(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function sessionExpiry() {
  return new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
}

export function cookieOptions(request) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.COOKIE_SECURE === 'true',
    path: '/',
    maxAge: SESSION_DAYS * 86_400
  };
}

export function parseCookies(request) {
  const result = {};
  for (const part of String(request.headers.cookie || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    let name, value;
    try {
      name = decodeURIComponent(part.slice(0, index).trim());
      value = decodeURIComponent(part.slice(index + 1).trim());
    } catch { continue; }
    if (/^[A-Za-z0-9_-]+$/.test(name)) result[name] = value;
  }
  return result;
}

export function sessionUser(db, request) {
  const token = parseCookies(request).cityhealth_session;
  if (!token) return null;
  return db.prepare(`
    SELECT u.id, u.name, u.username, u.role, u.role_label AS roleLabel, u.org, u.expertise, u.active, u.must_change_password,
      u.region_id AS regionId, s.id AS sessionId, s.csrf_token AS csrfToken, s.expires_at AS expiresAt
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1
  `).get(tokenDigest(token), new Date().toISOString()) ?? null;
}

export function assertCsrf(request, user) {
  if (!user?.csrfToken) return;
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
  if (process.env.DEMO_MODE === 'true' && request.headers['x-user-id'] === user?.id && !user?.csrfToken) return;
  const supplied = request.headers['x-csrf-token'];
  if (typeof supplied !== 'string') {
    const error = new Error('安全校验失败，请刷新页面后重试');
    error.status = 403;
    error.code = 'CSRF_FAILED';
    throw error;
  }
  const suppliedDigest = createHash('sha256').update(supplied).digest();
  const expectedDigest = createHash('sha256').update(user.csrfToken).digest();
  if (!timingSafeEqual(suppliedDigest, expectedDigest)) {
    const error = new Error('安全校验失败，请刷新页面后重试');
    error.status = 403;
    error.code = 'CSRF_FAILED';
    throw error;
  }
  const origin = request.headers.origin;
  if (origin) {
    let expected;
    try { expected = new URL(origin).host; } catch { expected = ''; }
    if (expected !== request.headers.host) {
      const error = new Error('请求来源校验失败');
      error.status = 403;
      error.code = 'ORIGIN_REJECTED';
      throw error;
    }
  }
}

export function auditSecurity(db, userId, action, summary, metadata = {}) {
  db.prepare(`INSERT INTO security_events (id, user_id, action, summary, metadata, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(randomBytes(16).toString('hex'), userId, action, summary,
    JSON.stringify(metadata), new Date().toISOString());
}

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, sep, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openDatabase } from './db.js';
import { buildRoutes, errorResponse, json, processDueTasks, routeApi } from './routes.js';
import { auditSecurity } from './auth.js';
import { createOpsState } from './ops.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DEFAULT_PUBLIC_DIR = resolve(ROOT, 'public');
const DEFAULT_UPLOAD_DIR = resolve(ROOT, 'data', 'uploads');
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), geolocation=(self), microphone=()'
};
const HTML_CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon'
};

async function readBody(request, maxBytes = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error(`请求体超过${Math.round(maxBytes / 1024 / 1024)}MB限制`);
      error.code = 'PAYLOAD_TOO_LARGE';
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const contentType = String(request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    const error = new Error('写请求必须使用 application/json');
    error.code = 'UNSUPPORTED_MEDIA_TYPE';
    error.status = 415;
    throw error;
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('请求体不是有效JSON');
    error.code = 'INVALID_JSON';
    error.status = 400;
    throw error;
  }
}

function staticPath(pathname, publicDir) {
  let target;
  if (pathname === '/' || pathname === '/admin' || pathname === '/admin/') {
    target = resolve(publicDir, 'admin', 'index.html');
  } else if (pathname === '/citizen' || pathname === '/public' || pathname === '/citizen/' || pathname === '/public/') {
    target = resolve(publicDir, 'citizen', 'index.html');
  } else {
    target = resolve(publicDir, `.${pathname}`);
  }
  if (target !== publicDir && !target.startsWith(`${publicDir}${sep}`)) return null;
  return target;
}

async function serveStatic(response, pathname, publicDir, headOnly = false) {
  const target = staticPath(pathname, publicDir);
  if (!target) {
    json(response, 403, { error: { code: 'FORBIDDEN', message: '禁止访问该路径' } });
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error('not a file');
    const content = await readFile(target);
    const contentType = MIME[extname(target).toLowerCase()] || 'application/octet-stream';
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
      ...(contentType.startsWith('text/html') ? { 'Content-Security-Policy': HTML_CSP } : {})
    });
    response.end(headOnly ? undefined : content);
  } catch {
    json(response, 404, { error: { code: 'NOT_FOUND', message: '文件不存在' } });
  }
}

function createRateLimiter({ publicReports = 10, publicLookup = 30, login = 20, windowMs = 60_000 } = {}) {
  const buckets = new Map();
  return (request, pathname, method) => {
    const bucket = method === 'POST' && ['/api/auth/login', '/api/auth/demo'].includes(pathname)
      ? 'login'
      : method === 'POST' && pathname === '/api/public/reports'
        ? 'reports'
        : method === 'GET' && /^\/api\/public\/reports\/[^/]+$/.test(pathname)
          ? 'lookup'
          : null;
    if (!bucket) return;
    const timestamp = Date.now();
    if (buckets.size > 10_000) {
      for (const [key, value] of buckets) if (timestamp >= value.resetAt) buckets.delete(key);
    }
    const key = `${request.socket.remoteAddress || 'unknown'}:${bucket}`;
    const entry = buckets.get(key);
    const limit = { reports: publicReports, lookup: publicLookup, login }[bucket];
    if (!entry || timestamp >= entry.resetAt) {
      buckets.set(key, { count: 1, resetAt: timestamp + windowMs });
      return;
    }
    if (entry.count >= limit) {
      const error = new Error('请求过于频繁，请稍后再试');
      error.code = 'RATE_LIMITED';
      error.status = 429;
      throw error;
    }
    entry.count += 1;
  };
}

function assertDemoHost(host, demoMode) {
  const loopback = host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.');
  if (loopback) return;
  if (demoMode) throw new Error('演示身份可一键切换，禁止直接绑定非本机地址；正式私有部署请设置 DEMO_MODE=false。');
  console.warn('安全提示：远程私有部署必须置于可信网络，并通过 HTTPS 反向代理对外提供服务。');
}

export function createPlatformServer({
  db = openDatabase(),
  publicDir = DEFAULT_PUBLIC_DIR,
  uploadDir = DEFAULT_UPLOAD_DIR,
  host = '127.0.0.1',
  demoMode = process.env.DEMO_MODE === 'true',
  roleDirectory = process.env.ROLE_DIRECTORY === 'true',
  rateLimit = {},
  ops = createOpsState(),
  runDueTasksOnStart = true
} = {}) {
  assertDemoHost(host, demoMode);
  db.demoMode = demoMode;
  db.roleDirectory = roleDirectory;
  mkdirSync(uploadDir, { recursive: true });
  const routes = buildRoutes({ db, uploadDir, ops });
  const consumeRateLimit = createRateLimiter(rateLimit);
  const runDueTasks = () => {
    try { processDueTasks(db); }
    catch (error) {
      console.error('到期任务处理失败：', error.message);
      try { auditSecurity(db, null, '定时任务失败', 'processDueTasks执行失败', { error: String(error.message).slice(0, 300) }); } catch { /* avoid recursive failures */ }
    }
  };
  if (runDueTasksOnStart) runDueTasks();
  const dueTaskTimer = setInterval(runDueTasks, 60_000);
  dueTaskTimer.unref();
  const server = createServer(async (request, response) => {
    const started = process.hrtime.bigint();
    response.once('finish', () => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      ops.record(response.statusCode, Number((process.hrtime.bigint() - started) / 1_000_000n) / 1000, request.method, pathname);
    });
    try {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      consumeRateLimit(request, pathname, request.method);
      if (pathname.startsWith('/api/')) {
        const acceptsPhotos = /^\/api\/workorders\/[^/]+\/acceptance$/.test(pathname) && request.method === 'POST';
        const isAttachmentUpload = pathname === '/api/attachments/upload' && request.method === 'POST';
        const isRestore = pathname === '/api/restore' && request.method === 'POST';
        const body = ['POST', 'PUT', 'PATCH'].includes(request.method)
          ? await readBody(request, acceptsPhotos ? 24 * 1024 * 1024 : isAttachmentUpload ? 14 * 1024 * 1024 : isRestore ? 68 * 1024 * 1024 : undefined)
          : {};
        const result = await routeApi(request, response, routes, body);
        if (request.download) {
          const download = request.download;
          response.writeHead(200, {
            'Content-Type': download.mimeType || download.row.mime_type,
            'Content-Length': download.bytes.length,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(download.filename || download.row.file_name)}`,
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
            'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
          });
          response.end(download.bytes);
          return;
        }
        if ((pathname === '/api/export/regulation.csv' || pathname === '/api/facilities/export.csv' || pathname === '/api/facilities/template.csv') && result?.csv !== undefined) {
          response.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
            'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
          });
          response.end(result.csv);
          return;
        }
        if (!response.headersSent) json(response, 200, result);
        return;
      }
      if (!['GET', 'HEAD'].includes(request.method)) {
        json(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: '不支持的请求方法' } });
        return;
      }
      await serveStatic(response, pathname, publicDir, request.method === 'HEAD');
    } catch (error) {
      console.error(`[${new Date().toISOString()}] ${request.method} ${request.url}:`, error.message);
      try { auditSecurity(db, request.user?.id ?? null, '请求处理失败', error.code || 'INTERNAL_ERROR', { method: request.method, status: error.status || 500 }); } catch { /* preserve HTTP error */ }
      if (!response.headersSent) errorResponse(response, error);
      else response.end();
    }
  });
  server.host = host;
  server.db = db;
  server.routes = routes;
  server.ops = ops;
  server.dueTaskTimer = dueTaskTimer;
  return server;
}

export async function listen(server, port = Number(process.env.PORT || 3000)) {
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, server.host, resolvePromise);
  });
  const address = server.address();
  return { port: address.port, url: `http://${server.host}:${address.port}` };
}

export async function closeServer(server) {
  clearInterval(server.dueTaskTimer);
  if (server.listening) await new Promise((resolvePromise) => server.close(resolvePromise));
  server.db.close();
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const db = openDatabase({ filename: resolve(ROOT, 'data', 'platform.sqlite') });
  if (db.initialAdminPassword) {
    const credentialPath = resolve(ROOT, 'data', 'initial-admin-password.txt');
    writeFileSync(credentialPath, `首次管理员账号：admin\n初始密码：${db.initialAdminPassword}\n首次登录后必须修改密码，请妥善保管并及时删除本文件。\n`, { mode: 0o600 });
    console.log(`首次登录凭据已写入：${credentialPath}`);
  }
  const server = createPlatformServer({ db, host: process.env.HOST || '127.0.0.1' });
  try {
    const info = await listen(server);
    console.log(`城建设施健康平台已启动：${info.url}`);
    console.log(`管理端：${info.url}/admin/`);
    console.log(`公众端：${info.url}/citizen/`);
    console.log(db.demoMode === true
      ? '本地演示模式：AI结果由可解释规则生成，不构成正式安全鉴定。'
      : '安全模式：AI结果仅为可解释规则初判，需专家复核，不构成正式安全鉴定。');
  } catch (error) {
    console.error('启动失败：', error.message);
    db.close();
    process.exitCode = 1;
  }

  const shutdown = async () => {
    await closeServer(server);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

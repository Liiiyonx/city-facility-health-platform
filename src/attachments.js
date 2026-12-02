import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const ENTITY_TYPES = ['facility', 'inspection', 'detection', 'workorder', 'publicReport', 'acceptance'];
const MIME_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);
const MAX_BYTES = 10 * 1024 * 1024;
const MAGIC = [
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['application/pdf', [0x25, 0x50, 0x44, 0x46, 0x2d]]
];

function fail(message, status = 400, code = 'VALIDATION_ERROR') {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  throw error;
}

function inScope(facility, user) {
  return !((user.role === 'street' && facility.street_id !== (user.region_id || user.regionId || user.id)) ||
    (user.role === 'community' && facility.community_id !== (user.region_id || user.regionId || user.id)));
}

export function attachmentEntity(db, type, entityId) {
  if (typeof type !== 'string' || typeof entityId !== 'string' || !ENTITY_TYPES.includes(type)) {
    fail('不支持的附件实体类型', 400, 'INVALID_ENTITY_TYPE');
  }
  const queries = {
    facility: `SELECT f.id, f.street_id, f.community_id, f.manager FROM facilities f WHERE f.id = ?`,
    inspection: `SELECT f.id, f.street_id, f.community_id, i.assignee FROM inspections i JOIN facilities f ON f.id = i.facility_id WHERE i.id = ?`,
    detection: `SELECT f.id, f.street_id, f.community_id, d.id AS detection_id FROM detections d JOIN facilities f ON f.id = d.facility_id WHERE d.id = ?`,
    workorder: `SELECT f.id, f.street_id, f.community_id, w.unit, w.detection_id FROM workorders w JOIN facilities f ON f.id = w.facility_id WHERE w.id = ?`,
    acceptance: `SELECT f.id, f.street_id, f.community_id FROM acceptances ac JOIN workorders w ON w.id = ac.workorder_id JOIN facilities f ON f.id = w.facility_id WHERE ac.id = ?`,
    publicReport: `SELECT f.id, f.street_id, f.community_id FROM public_reports p JOIN buildings b ON b.id = p.building_id JOIN facilities f ON f.id = b.facility_id WHERE p.id = ?`
  };
  const entity = db.prepare(queries[type]).get(entityId);
  if (!entity) fail(type === 'publicReport' ? '公众线索不存在或尚未关联设施' : '附件关联实体不存在', 404, 'NOT_FOUND');
  return entity;
}

export function assertAttachmentAccess(db, user, type, entityId) {
  const entity = attachmentEntity(db, type, entityId);
  if (!inScope(entity, user)) fail('无权访问其他街道或社区的附件', 403, 'FORBIDDEN');
  const denied = () => fail('无权访问其他单位或未分配任务的附件', 403, 'FORBIDDEN');
  if (['property', 'repair'].includes(user.role)) {
    if (type === 'facility' && user.role === 'property' && entity.manager !== user.org) denied();
    const assigned = type === 'workorder'
      ? entity.unit === user.org
      : db.prepare('SELECT 1 AS ok FROM workorders WHERE facility_id = ? AND unit = ? LIMIT 1').get(entity.id, user.org);
    if (!assigned) denied();
  } else if (user.role === 'pilot') {
    const assigned = type === 'inspection' ? entity.assignee === user.name
      : type !== 'publicReport' && db.prepare('SELECT 1 AS ok FROM inspections WHERE facility_id = ? AND assignee = ? LIMIT 1').get(entity.id, user.name);
    if (!assigned) denied();
  } else if (user.role === 'expert') {
    const assigned = type === 'detection'
      ? db.prepare('SELECT 1 AS ok FROM reviews WHERE detection_id = ? AND expert_id = ? LIMIT 1').get(entity.detection_id, user.id)
      : type === 'workorder'
        ? db.prepare('SELECT 1 AS ok FROM reviews WHERE detection_id = ? AND expert_id = ? LIMIT 1').get(entity.detection_id, user.id)
        : type !== 'publicReport' && db.prepare(`SELECT 1 AS ok FROM reviews r JOIN detections d ON d.id = r.detection_id
            WHERE d.facility_id = ? AND r.expert_id = ? LIMIT 1`).get(entity.id, user.id);
    if (!assigned) denied();
  }
  return entity;
}

function mediaFacility(db, mediaId) {
  const row = db.prepare(`SELECT f.id AS facilityId, f.street_id, f.community_id, m.mime_type AS mimeType,
      m.size, m.sha256, m.path FROM media m JOIN inspections i ON i.id = m.inspection_id
    JOIN facilities f ON f.id = i.facility_id WHERE m.id = ?`).get(mediaId);
  if (!row) fail('媒体不存在', 404, 'NOT_FOUND');
  return row;
}

function serialize(row) {
  return {
    id: row.id, entityType: row.owner_type, entityId: row.owner_id, facilityId: row.facility_id,
    category: row.category, mediaId: row.media_id, fileName: row.file_name, mimeType: row.mime_type,
    size: row.size, sha256: row.sha256, createdAt: row.created_at, uploadedBy: row.uploaded_by,
    sealedAt: row.sealed_at, sealedBy: row.sealed_by,
    immutable: Boolean(row.sealed_at)
  };
}

function checkMagic(bytes, mimeType) {
  return MAGIC.find(([type]) => type === mimeType)?.[1].every((byte, index) => bytes[index] === byte) === true;
}

export function attachmentRoutes({ db, uploadDir, requireUser, requireRoles, audit, inTransaction, id, now }) {
  const add = (method, path, handler) => ({ method, path, handler, access: 'auth', authorize: (request) => requireUser(db, request) });
  const root = resolve(uploadDir, 'attachments');
  mkdirSync(root, { recursive: true });

  const readEvidence = (attachmentId, user) => {
    const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId);
    if (!row) fail('附件不存在', 404, 'NOT_FOUND');
    assertAttachmentAccess(db, user, row.owner_type, row.owner_id);
    return row;
  };

  return [
    add('POST', '/api/attachments/upload', (request, body) => {
      const user = requireUser(db, request);
      requireRoles(user, ['street', 'community', 'government', 'pilot', 'expert', 'property', 'repair', 'acceptance', 'admin']);
      const { entityType, entityId, category, fileName, mimeType, dataBase64 } = body;
      const entity = assertAttachmentAccess(db, user, entityType, entityId);
      if (typeof category !== 'string' || !/^[\p{L}\p{N}_-]{1,40}$/u.test(category.trim())) fail('附件类别必须为1—40个字符');
      if (typeof fileName !== 'string' || !fileName.trim() || fileName.length > 200 || /[\\/\r\n\0]/.test(fileName)) fail('附件文件名不合法');
      if (!MIME_TYPES.has(mimeType)) fail('仅允许上传 JPEG、PNG 或 PDF 证据', 415, 'UNSUPPORTED_MEDIA_TYPE');
      if (typeof dataBase64 !== 'string' || dataBase64.length > Math.ceil(MAX_BYTES / 3) * 4 + 4) fail('证据文件不能超过10MB', 413, 'PAYLOAD_TOO_LARGE');
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(dataBase64)) fail('附件内容不是有效的Base64编码');
      const bytes = Buffer.from(dataBase64, 'base64');
      if (!bytes.length || bytes.length > MAX_BYTES) fail('证据文件大小必须在1字节至10MB之间', 413, 'PAYLOAD_TOO_LARGE');
      if (!checkMagic(bytes, mimeType)) fail('附件内容与声明的MIME类型不匹配', 415, 'MIME_MISMATCH');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const existing = db.prepare('SELECT * FROM attachments WHERE owner_type = ? AND owner_id = ? AND sha256 = ? ORDER BY created_at LIMIT 1')
        .get(entityType, entityId, sha256);
      if (existing) return serialize(existing);
      const attachmentId = id();
      const relativePath = join('attachments', `${attachmentId}-${randomUUID()}.evidence`);
      const timestamp = now();
      return inTransaction(db, () => {
        writeFileSync(join(uploadDir, relativePath), bytes, { flag: 'wx', mode: 0o600 });
        try {
          db.prepare(`INSERT INTO attachments (id, owner_type, owner_id, category, media_id, facility_id, file_name,
            mime_type, size, sha256, storage_path, uploaded_by, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(attachmentId, entityType, entityId, category.trim(), entity.id, fileName.trim(),
              mimeType, bytes.length, sha256, relativePath, user.id, timestamp);
          audit(db, user, '上传附件', entityType, entityId, `上传${category}证据`, null, { attachmentId, sha256 });
        } catch (error) {
          try { unlinkSync(join(uploadDir, relativePath)); } catch { /* preserve original */ }
          throw error;
        }
        return serialize(db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId));
      });
    }),
    add('POST', '/api/attachments', (request, body) => {
      const user = requireUser(db, request);
      requireRoles(user, ['street', 'community', 'government', 'pilot', 'expert', 'property', 'repair', 'acceptance', 'admin']);
      const { entityType, entityId, category, mediaId } = body;
      const entity = assertAttachmentAccess(db, user, entityType, entityId);
      if (typeof category !== 'string' || !/^[\p{L}\p{N}_-]{1,40}$/u.test(category.trim())) fail('附件类别必须为1—40个字符');
      const media = mediaFacility(db, mediaId);
      if (media.facilityId !== entity.id) fail('媒体与附件实体不属于同一设施', 400, 'ENTITY_MISMATCH');
      if (!MIME_TYPES.has(media.mimeType)) fail('仅允许上传 JPEG、PNG 或 PDF 证据', 415, 'UNSUPPORTED_MEDIA_TYPE');
      if (!Number.isSafeInteger(media.size) || media.size <= 0 || media.size > MAX_BYTES) fail('证据文件大小必须在1字节至10MB之间', 413, 'PAYLOAD_TOO_LARGE');
      const target = resolve(uploadDir, media.path);
      if (!target.startsWith(`${resolve(uploadDir)}${sep}`)) fail('媒体存储路径不合法', 400, 'INVALID_MEDIA_PATH');
      if (statSync(target).size > MAX_BYTES) fail('证据文件不能超过10MB', 413, 'PAYLOAD_TOO_LARGE');
      let bytes;
      try { bytes = readFileSync(target); } catch { fail('媒体文件缺失', 404, 'MEDIA_NOT_FOUND'); }
      if (bytes.length !== media.size) fail('媒体大小与登记不一致', 409, 'MEDIA_SIZE_MISMATCH');
      if (!checkMagic(bytes, media.mimeType)) fail('媒体内容与声明的MIME类型不匹配', 415, 'MIME_MISMATCH');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (media.sha256 && media.sha256 !== sha256) fail('媒体哈希校验失败', 409, 'HASH_MISMATCH');
      const attachmentId = id();
      const relativePath = join('attachments', `${attachmentId}-${randomUUID()}.evidence`);
      const timestamp = now();
      return inTransaction(db, () => {
        writeFileSync(join(uploadDir, relativePath), bytes, { flag: 'wx', mode: 0o600 });
        try {
          db.prepare(`INSERT INTO attachments (id, owner_type, owner_id, category, media_id, facility_id, file_name,
            mime_type, size, sha256, storage_path, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(attachmentId, entityType, entityId, category.trim(), mediaId, entity.id, media.path.split('/').at(-1),
              media.mimeType, bytes.length, sha256, relativePath, user.id, timestamp);
          audit(db, user, '上传附件', entityType, entityId, `登记${category}证据`, null, { attachmentId, sha256 });
        } catch (error) {
          try { unlinkSync(join(uploadDir, relativePath)); } catch { /* preserve original */ }
          throw error;
        }
        return serialize(db.prepare('SELECT * FROM attachments WHERE id = ?').get(attachmentId));
      });
    }),
    add('GET', '/api/attachments', (request) => {
      const user = requireUser(db, request);
      const { entityType, entityId } = request.query;
      assertAttachmentAccess(db, user, entityType, entityId);
      const rows = db.prepare('SELECT * FROM attachments WHERE owner_type = ? AND owner_id = ? ORDER BY created_at DESC, id').all(entityType, entityId);
      return { items: rows.map(serialize), generatedAt: now() };
    }),
    add('GET', '/api/attachments/:id/download', (request, body, params) => {
      const user = requireUser(db, request);
      const row = readEvidence(params.id, user);
      const target = resolve(uploadDir, row.storage_path);
      if (!target.startsWith(`${resolve(uploadDir)}${sep}`)) fail('附件存储路径不合法');
      let bytes;
      try { bytes = readFileSync(target); } catch { fail('附件文件缺失', 404, 'MEDIA_NOT_FOUND'); }
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== row.sha256) fail('附件完整性校验失败，禁止下载', 409, 'HASH_MISMATCH');
      request.download = { bytes, row };
      return { ok: true };
    }),
    add('POST', '/api/attachments/:id/seal', (request, body, params) => {
      const user = requireUser(db, request);
      requireRoles(user, ['street', 'community', 'government', 'admin']);
      const row = readEvidence(params.id, user);
      const target = resolve(uploadDir, row.storage_path);
      if (!target.startsWith(`${resolve(uploadDir)}${sep}`)) fail('附件存储路径不合法');
      let bytes;
      try { bytes = readFileSync(target); } catch { fail('附件文件缺失', 404, 'MEDIA_NOT_FOUND'); }
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== row.sha256) fail('附件完整性校验失败，禁止封存', 409, 'HASH_MISMATCH');
      return inTransaction(db, () => {
        const current = db.prepare('SELECT * FROM attachments WHERE id = ?').get(params.id);
        if (current.sealed_at) return serialize(current);
        db.prepare('UPDATE attachments SET sealed_at = ?, sealed_by = ? WHERE id = ?').run(now(), user.id, params.id);
        audit(db, user, '封存附件', row.owner_type, row.owner_id, `SHA256封存附件${params.id}`, serialize(row), serialize({ ...row, sealed_at: now(), sealed_by: user.id }));
        return serialize(db.prepare('SELECT * FROM attachments WHERE id = ?').get(params.id));
      });
    })
  ];
}

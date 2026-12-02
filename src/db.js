import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { seedDatabase } from './seed.js';
import { hashPasswordSync } from './auth.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  role_label TEXT NOT NULL,
  org TEXT NOT NULL,
  expertise TEXT NOT NULL DEFAULT '[]',
  username TEXT UNIQUE,
  password_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  region_id TEXT,
  last_login_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);

CREATE TABLE IF NOT EXISTS regions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  level TEXT NOT NULL,
  parent_id TEXT,
  FOREIGN KEY (parent_id) REFERENCES regions(id)
);

CREATE TABLE IF NOT EXISTS facilities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  address TEXT NOT NULL,
  street_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  manager TEXT NOT NULL,
  built_year INTEGER,
  structure TEXT,
  longitude REAL,
  latitude REAL,
  risk_grade TEXT NOT NULL DEFAULT 'I',
  status TEXT NOT NULL DEFAULT '在用',
  external_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (street_id) REFERENCES regions(id),
  FOREIGN KEY (community_id) REFERENCES regions(id)
);

CREATE TABLE IF NOT EXISTS buildings (
  id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL,
  name TEXT NOT NULL,
  floors INTEGER,
  height REAL,
  area REAL,
  structure TEXT,
  wall_material TEXT,
  roof_type TEXT,
  built_year INTEGER,
  FOREIGN KEY (facility_id) REFERENCES facilities(id)
);

CREATE TABLE IF NOT EXISTS components (
  id TEXT PRIMARY KEY,
  building_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  importance TEXT NOT NULL,
  location TEXT,
  FOREIGN KEY (building_id) REFERENCES buildings(id)
);

CREATE TABLE IF NOT EXISTS inspections (
  id TEXT PRIMARY KEY,
  task_no TEXT NOT NULL UNIQUE,
  facility_id TEXT NOT NULL,
  building_id TEXT NOT NULL,
  component_id TEXT,
  scope TEXT NOT NULL,
  sensors TEXT NOT NULL,
  planned_at TEXT NOT NULL,
  assignee TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  external_task_no TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (facility_id) REFERENCES facilities(id),
  FOREIGN KEY (building_id) REFERENCES buildings(id),
  FOREIGN KEY (component_id) REFERENCES components(id)
);

CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  inspection_id TEXT NOT NULL,
  type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT,
  size INTEGER,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (inspection_id) REFERENCES inspections(id)
);

CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY,
  inspection_id TEXT NOT NULL,
  status TEXT NOT NULL,
  model_version TEXT NOT NULL,
  dataset_version TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  error TEXT,
  FOREIGN KEY (inspection_id) REFERENCES inspections(id)
);

CREATE TABLE IF NOT EXISTS detections (
  id TEXT PRIMARY KEY,
  analysis_id TEXT NOT NULL,
  facility_id TEXT NOT NULL,
  building_id TEXT NOT NULL,
  component_id TEXT,
  type TEXT NOT NULL,
  subtype TEXT NOT NULL,
  confidence REAL NOT NULL,
  bbox TEXT NOT NULL,
  geometry TEXT NOT NULL,
  model_version TEXT NOT NULL,
  review_status TEXT NOT NULL DEFAULT '待复核',
  created_at TEXT NOT NULL,
  updated_at TEXT,
  FOREIGN KEY (analysis_id) REFERENCES analyses(id),
  FOREIGN KEY (facility_id) REFERENCES facilities(id),
  FOREIGN KEY (building_id) REFERENCES buildings(id),
  FOREIGN KEY (component_id) REFERENCES components(id)
);

CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  detection_id TEXT NOT NULL UNIQUE,
  defect_type TEXT NOT NULL,
  dimensions TEXT NOT NULL,
  total_score REAL NOT NULL,
  ai_grade TEXT NOT NULL,
  expert_grade TEXT,
  status TEXT NOT NULL DEFAULT '待复核',
  rule_version TEXT NOT NULL,
  reasons TEXT NOT NULL,
  recommendation TEXT NOT NULL,
  disclaimer TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (detection_id) REFERENCES detections(id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL UNIQUE,
  detection_id TEXT NOT NULL,
  expert_id TEXT NOT NULL,
  status TEXT NOT NULL,
  conclusion TEXT,
  opinion TEXT,
  expert_grade TEXT,
  due_at TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  accepted_at TEXT,
  completed_at TEXT,
  FOREIGN KEY (assessment_id) REFERENCES assessments(id),
  FOREIGN KEY (detection_id) REFERENCES detections(id),
  FOREIGN KEY (expert_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS responses (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL UNIQUE,
  grade TEXT NOT NULL,
  department TEXT NOT NULL,
  owner TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL,
  received_at TEXT NOT NULL,
  responded_at TEXT,
  action TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (assessment_id) REFERENCES assessments(id)
);

CREATE TABLE IF NOT EXISTS workorders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  assessment_id TEXT NOT NULL,
  detection_id TEXT NOT NULL,
  facility_id TEXT NOT NULL,
  building_id TEXT NOT NULL,
  component_id TEXT,
  grade TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'assessment',
  source_id TEXT,
  public_report_id TEXT,
  unit TEXT NOT NULL,
  owner TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL,
  requirement TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (assessment_id) REFERENCES assessments(id),
  FOREIGN KEY (detection_id) REFERENCES detections(id),
  FOREIGN KEY (facility_id) REFERENCES facilities(id),
  FOREIGN KEY (building_id) REFERENCES buildings(id),
  FOREIGN KEY (component_id) REFERENCES components(id)
);

CREATE TABLE IF NOT EXISTS workorder_events (
  id TEXT PRIMARY KEY,
  workorder_id TEXT NOT NULL,
  status TEXT NOT NULL,
  note TEXT NOT NULL,
  operator TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (workorder_id) REFERENCES workorders(id)
);

CREATE TABLE IF NOT EXISTS acceptances (
  id TEXT PRIMARY KEY,
  workorder_id TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  result TEXT NOT NULL,
  opinion TEXT NOT NULL,
  before_photo TEXT,
  after_photo TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (workorder_id) REFERENCES workorders(id)
);

CREATE TABLE IF NOT EXISTS public_reports (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  contact TEXT,
  type TEXT NOT NULL,
  description TEXT NOT NULL,
  location TEXT NOT NULL,
  community_id TEXT,
  building_id TEXT,
  photo_data TEXT,
  photo_path TEXT,
  quality_score REAL NOT NULL DEFAULT 0,
  confidence REAL NOT NULL DEFAULT 0,
  workorder_id TEXT,
  merged_into_id TEXT,
  idempotency_key TEXT,
  request_hash TEXT,
  status TEXT NOT NULL DEFAULT '待筛查',
  feedback TEXT NOT NULL DEFAULT '已提交，系统正在进行本地快速筛查。',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (community_id) REFERENCES regions(id),
  FOREIGN KEY (building_id) REFERENCES buildings(id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  ip TEXT NOT NULL,
  success INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (uploaded_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS report_snapshots (
  id TEXT PRIMARY KEY,
  report_no TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  facility_id TEXT,
  period_start TEXT,
  period_end TEXT,
  data_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (facility_id) REFERENCES facilities(id),
  FOREIGN KEY (created_by) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS facility_changes (
  id TEXT PRIMARY KEY,
  facility_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (facility_id) REFERENCES facilities(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_facilities_region ON facilities(street_id, community_id);
CREATE INDEX IF NOT EXISTS idx_buildings_facility ON buildings(facility_id);
CREATE INDEX IF NOT EXISTS idx_inspections_facility ON inspections(facility_id, status);
CREATE INDEX IF NOT EXISTS idx_detections_review ON detections(review_status);
CREATE INDEX IF NOT EXISTS idx_detections_facility ON detections(facility_id);
CREATE INDEX IF NOT EXISTS idx_detections_analysis ON detections(analysis_id);
CREATE INDEX IF NOT EXISTS idx_reviews_status ON reviews(status, due_at);
CREATE INDEX IF NOT EXISTS idx_reviews_assessment ON reviews(assessment_id);
CREATE INDEX IF NOT EXISTS idx_workorders_status ON workorders(status, due_at);
CREATE INDEX IF NOT EXISTS idx_workorders_assessment ON workorders(assessment_id);
CREATE INDEX IF NOT EXISTS idx_workorder_events_order ON workorder_events(workorder_id, created_at);
CREATE INDEX IF NOT EXISTS idx_media_inspection ON media(inspection_id);
CREATE INDEX IF NOT EXISTS idx_analyses_inspection ON analyses(inspection_id);
CREATE INDEX IF NOT EXISTS idx_inspections_updated ON inspections(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_public_code ON public_reports(code);
CREATE INDEX IF NOT EXISTS idx_public_community ON public_reports(community_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
`;

export function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function ensureColumn(db, table, column, definition) {
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
  if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

export function migrateDatabase(db) {
  const migrations = [
    [1, '身份认证与安全审计', () => {
      for (const [column, definition] of [
        ['username', 'TEXT'], ['password_hash', 'TEXT'], ['active', 'INTEGER NOT NULL DEFAULT 1'],
        ['must_change_password', 'INTEGER NOT NULL DEFAULT 0'], ['last_login_at', 'TEXT'],
        ['failed_attempts', 'INTEGER NOT NULL DEFAULT 0'], ['locked_until', 'TEXT']
      ]) ensureColumn(db, 'users', column, definition);
      db.exec(`UPDATE users SET username = id WHERE username IS NULL OR username = ''`);
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_security_created ON security_events(created_at)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(username, created_at)');
    }],
    [2, '设施主数据与组织', () => {
      ensureColumn(db, 'facilities', 'status', "TEXT NOT NULL DEFAULT '在用'");
      ensureColumn(db, 'facilities', 'external_code', 'TEXT');
      ensureColumn(db, 'buildings', 'status', "TEXT NOT NULL DEFAULT '在用'");
      ensureColumn(db, 'components', 'status', "TEXT NOT NULL DEFAULT '在用'");
      db.exec('CREATE INDEX IF NOT EXISTS idx_facilities_status ON facilities(status, category)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_facility_changes ON facility_changes(facility_id, created_at)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_attachments_owner ON attachments(owner_type, owner_id)');
    }],
    [3, '工单来源与公众线索闭环', () => {
      ensureColumn(db, 'workorders', 'source_type', "TEXT NOT NULL DEFAULT 'assessment'");
      ensureColumn(db, 'workorders', 'source_id', 'TEXT');
      ensureColumn(db, 'workorders', 'public_report_id', 'TEXT');
      ensureColumn(db, 'public_reports', 'workorder_id', 'TEXT');
      ensureColumn(db, 'public_reports', 'merged_into_id', 'TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_workorders_source ON workorders(source_type, source_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_public_report_order ON public_reports(workorder_id)');
    }],
    [4, '消息与报告快照', () => {
      db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_reports_type ON report_snapshots(type, created_at)');
    }],
    [5, '工单超时状态', () => {
      ensureColumn(db, 'workorders', 'overdue', 'INTEGER NOT NULL DEFAULT 0');
      db.exec('CREATE INDEX IF NOT EXISTS idx_workorders_due ON workorders(due_at, overdue)');
    }],
    [6, '附件证据链与不可变报告快照', () => {
      ensureColumn(db, 'attachments', 'category', "TEXT NOT NULL DEFAULT 'evidence'");
      ensureColumn(db, 'attachments', 'media_id', 'TEXT');
      ensureColumn(db, 'attachments', 'facility_id', 'TEXT');
      ensureColumn(db, 'attachments', 'sealed_at', 'TEXT');
      ensureColumn(db, 'attachments', 'sealed_by', 'TEXT');
      ensureColumn(db, 'report_snapshots', 'version', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'report_snapshots', 'street_id', 'TEXT');
      db.exec(`CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(owner_type, owner_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_attachments_facility ON attachments(facility_id);
        CREATE INDEX IF NOT EXISTS idx_attachments_media ON attachments(media_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_version ON report_snapshots(type, COALESCE(facility_id, ''),
          COALESCE(period_start, ''), COALESCE(period_end, ''), COALESCE(street_id, ''), version);
        CREATE TRIGGER IF NOT EXISTS trg_attachments_sealed_update BEFORE UPDATE ON attachments
        WHEN OLD.sealed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'sealed attachments are immutable'); END;
        CREATE TRIGGER IF NOT EXISTS trg_attachments_sealed_delete BEFORE DELETE ON attachments
        WHEN OLD.sealed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'sealed attachments are immutable'); END;
        CREATE TRIGGER IF NOT EXISTS trg_report_snapshots_update BEFORE UPDATE ON report_snapshots
        BEGIN SELECT RAISE(ABORT, 'report snapshots are immutable'); END;
        CREATE TRIGGER IF NOT EXISTS trg_report_snapshots_delete BEFORE DELETE ON report_snapshots
        BEGIN SELECT RAISE(ABORT, 'report snapshots are immutable'); END;`);
    }],
    [7, '检测记录更新时间兼容', () => {
      ensureColumn(db, 'detections', 'updated_at', 'TEXT');
    }],
    [8, '周期报告社区快照版本隔离', () => {
      ensureColumn(db, 'report_snapshots', 'scope_id', 'TEXT');
      db.exec(`DROP INDEX IF EXISTS idx_reports_version;
        CREATE UNIQUE INDEX idx_reports_version ON report_snapshots(type, COALESCE(facility_id, ''),
          COALESCE(period_start, ''), COALESCE(period_end, ''), COALESCE(street_id, ''),
          COALESCE(scope_id, ''), version);`);
    }],
    [9, '账号辖区与公众上报幂等', () => {
      ensureColumn(db, 'users', 'region_id', 'TEXT');
      ensureColumn(db, 'public_reports', 'idempotency_key', 'TEXT');
      ensureColumn(db, 'public_reports', 'request_hash', 'TEXT');
      db.exec(`UPDATE users SET region_id = id WHERE region_id IS NULL AND role IN ('street', 'community')
        AND EXISTS (SELECT 1 FROM regions r WHERE r.id = users.id AND r.level = users.role);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_public_idempotency ON public_reports(idempotency_key) WHERE idempotency_key IS NOT NULL`);
    }]
  ];
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  for (const [version, name, apply] of migrations) {
    if (db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(version)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      apply();
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(version, name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  // Repair a manually damaged/legacy table even when its migration version is already recorded.
  if (!db.prepare('PRAGMA table_info(detections)').all().some((column) => column.name === 'updated_at')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      ensureColumn(db, 'detections', 'updated_at', 'TEXT');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const timestamp = new Date().toISOString();
  db.exec(`INSERT OR IGNORE INTO organizations (id, name, type, contact, phone, active, created_at, updated_at)
    SELECT id, org, CASE role WHEN 'property' THEN '物业' WHEN 'repair' THEN '施工单位' ELSE '管理部门' END,
      NULL, NULL, 1, ?, ? FROM users WHERE org <> ''`, [timestamp, timestamp]);
}

export function openDatabase({ filename = ':memory:', seed = true } = {}) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  migrateDatabase(db);
  const count = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (seed && count === 0) {
    seedDatabase(db);
    migrateDatabase(db);
  }
  const admin = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  if (admin && !db.prepare('SELECT password_hash FROM users WHERE id = ?').get(admin.id).password_hash) {
    const password = process.env.INITIAL_ADMIN_PASSWORD || `City!${randomBytes(9).toString('base64url')}`;
    db.prepare("UPDATE users SET username = COALESCE(username, 'admin'), password_hash = ?, must_change_password = 1 WHERE id = ?")
      .run(hashPasswordSync(password), admin.id);
    db.initialAdminPassword = password;
  }
  return db;
}

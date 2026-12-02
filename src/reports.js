import { createHash, randomUUID } from 'node:crypto';

function fail(message, status = 400, code = 'VALIDATION_ERROR') {
  const error = new Error(message); error.status = status; error.code = code; throw error;
}

function normalizePeriod(value, field, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(`${field}必须为有效ISO时间`);
  return new Date(value).toISOString();
}

function facilityRecord(db, facilityId) {
  const facility = db.prepare(`SELECT f.*, s.name AS streetName, c.name AS communityName FROM facilities f
    JOIN regions s ON s.id = f.street_id JOIN regions c ON c.id = f.community_id WHERE f.id = ?`).get(facilityId);
  if (!facility) fail('设施不存在', 404, 'NOT_FOUND');
  return facility;
}

function latestVersion(db, type, facilityId, periodStart, periodEnd, streetId = null, scopeId = null) {
  const row = db.prepare(`SELECT COALESCE(MAX(version), 0) AS version FROM report_snapshots
    WHERE type = ? AND facility_id IS ? AND period_start IS ? AND period_end IS ? AND street_id IS ? AND scope_id IS ?`)
    .get(type, facilityId, periodStart, periodEnd, streetId, scopeId);
  return row.version + 1;
}

function evidenceCounts(db, facilityId) {
  const rows = db.prepare(`SELECT owner_type AS entityType, COUNT(*) AS count,
    SUM(CASE WHEN sealed_at IS NOT NULL THEN 1 ELSE 0 END) AS sealed
    FROM attachments WHERE facility_id = ? GROUP BY owner_type`).all(facilityId);
  return { total: rows.reduce((sum, row) => sum + row.count, 0), sealed: rows.reduce((sum, row) => sum + row.sealed, 0), byEntityType: Object.fromEntries(rows.map((row) => [row.entityType, row.count])) };
}

function facilitySections(db, facility, generatedAt) {
  const facilityId = facility.id;
  const inspections = db.prepare(`SELECT i.id, i.task_no AS taskNo, i.scope, i.status, i.planned_at AS plannedAt,
      i.assignee, i.created_at AS createdAt, i.updated_at AS updatedAt, b.name AS buildingName, c.name AS componentName
    FROM inspections i JOIN buildings b ON b.id = i.building_id LEFT JOIN components c ON c.id = i.component_id
    WHERE i.facility_id = ? ORDER BY i.planned_at DESC, i.created_at DESC`).all(facilityId);
  const defects = db.prepare(`SELECT d.id, d.type, d.subtype, d.confidence, d.review_status AS reviewStatus,
      d.created_at AS createdAt, b.name AS buildingName, c.name AS componentName, a.id AS assessmentId,
      a.total_score AS totalScore, a.ai_grade AS aiGrade, a.expert_grade AS expertGrade, a.status AS assessmentStatus,
      a.recommendation, a.disclaimer, a.rule_version AS ruleVersion
    FROM detections d JOIN buildings b ON b.id = d.building_id LEFT JOIN components c ON c.id = d.component_id
    LEFT JOIN assessments a ON a.detection_id = d.id WHERE d.facility_id = ? ORDER BY d.created_at DESC, d.id`).all(facilityId);
  const assessments = db.prepare(`SELECT a.*, d.type, u.name AS expertName, r.status AS reviewStatus, r.completed_at AS reviewCompletedAt
    FROM assessments a JOIN detections d ON d.id = a.detection_id LEFT JOIN reviews r ON r.assessment_id = a.id
    LEFT JOIN users u ON u.id = r.expert_id WHERE d.facility_id = ? ORDER BY a.created_at DESC, a.id`).all(facilityId);
  const responses = db.prepare(`SELECT r.*, d.type FROM responses r
    JOIN assessments a ON a.id = r.assessment_id JOIN detections d ON d.id = a.detection_id
    WHERE d.facility_id = ? ORDER BY r.received_at DESC`).all(facilityId);
  const workorders = db.prepare(`SELECT w.*, d.type, ac.result AS acceptanceResult, ac.opinion AS acceptanceOpinion, ac.created_at AS acceptedAt
    FROM workorders w JOIN detections d ON d.id = w.detection_id LEFT JOIN acceptances ac ON ac.workorder_id = w.id
    WHERE w.facility_id = ? ORDER BY w.created_at DESC, w.id`).all(facilityId);
  const workorderEvents = db.prepare(`SELECT e.id, e.workorder_id AS workorderId, e.status, e.note, e.operator, e.created_at AS createdAt
    FROM workorder_events e JOIN workorders w ON w.id = e.workorder_id WHERE w.facility_id = ? ORDER BY e.created_at, e.id`).all(facilityId);
  const publicReports = db.prepare(`SELECT p.id, p.code, p.type, p.description, p.status, p.created_at AS createdAt, p.updated_at AS updatedAt,
      p.workorder_id AS workorderId FROM public_reports p JOIN buildings b ON b.id = p.building_id
    WHERE b.facility_id = ? ORDER BY p.created_at DESC`).all(facilityId);
  const timeline = [];
  const add = (at, stage, title, referenceId = null) => {
    if (at && Number.isFinite(Date.parse(at))) timeline.push({ at, stage, title, referenceId });
  };
  inspections.forEach((row) => { add(row.createdAt, 'inspection', `创建巡检 ${row.taskNo}`, row.id); add(row.updatedAt, 'inspection', `巡检${row.status} ${row.taskNo}`, row.id); });
  defects.forEach((row) => add(row.createdAt, 'defect', `缺陷记录 ${row.type}`, row.id));
  assessments.forEach((row) => { add(row.created_at, 'assessment', `规则评估 ${row.aiGrade}级`, row.id); add(row.updated_at, 'assessment', `评估${row.status}`, row.id); add(row.reviewCompletedAt, 'review', `专家复核${row.reviewStatus || '未完成'}`, row.id); });
  responses.forEach((row) => { add(row.received_at, 'response', `部门响应任务 ${row.status}`, row.id); add(row.responded_at, 'response', `部门反馈 ${row.status}`, row.id); });
  workorders.forEach((row) => { add(row.created_at, 'workorder', `创建工单 ${row.order_no}`, row.id); add(row.updated_at, 'workorder', `工单${row.status}`, row.id); add(row.acceptedAt, 'acceptance', `复检${row.acceptanceResult}`, row.id); });
  workorderEvents.forEach((row) => add(row.createdAt, 'workorder', `工单${row.status}`, row.workorderId));
  publicReports.forEach((row) => { add(row.createdAt, 'publicReport', `公众线索 ${row.code}`, row.id); add(row.updatedAt, 'publicReport', `公众线索${row.status}`, row.id); });
  const attachments = db.prepare(`SELECT id, owner_type AS entityType, owner_id AS entityId, category, sha256, sealed_at AS sealedAt, created_at AS createdAt
    FROM attachments WHERE facility_id = ? ORDER BY created_at, id`).all(facilityId);
  attachments.forEach((row) => { add(row.createdAt, 'attachment', `附件登记 ${row.category}`, row.id); add(row.sealedAt, 'seal', `附件封存 ${row.sha256.slice(0, 12)}…`, row.id); });
  timeline.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.title.localeCompare(b.title));
  const allTimes = [facility.created_at, facility.updated_at, ...timeline.map((row) => row.at)].filter((value) => value && Number.isFinite(Date.parse(value))).sort();
  return {
    basic: { ...facility, builtYear: facility.built_year, riskGrade: facility.risk_grade, status: facility.status },
    buildings: db.prepare('SELECT * FROM buildings WHERE facility_id = ? ORDER BY id').all(facilityId),
    components: db.prepare(`SELECT c.*, b.name AS buildingName FROM components c JOIN buildings b ON b.id = c.building_id WHERE b.facility_id = ? ORDER BY c.id`).all(facilityId),
    assessment: { assessments, ruleBased: true, disclaimer: '评估分来自本地可解释规则，不是机器学习模型结论，不构成正式安全鉴定。' },
    inspections, defects, responses, workorders, workorderEvents, publicReports,
    evidence: { ...evidenceCounts(db, facilityId), items: attachments },
    timeline,
    dataCutoff: allTimes.at(-1) || facility.created_at
  };
}

export function facilityReport(db, facilityId, generatedAt) {
  const facility = facilityRecord(db, facilityId);
  const version = latestVersion(db, 'facility', facilityId, null, null);
  return { facility, generatedAt, version, sections: facilitySections(db, facility, generatedAt) };
}

function periodMetrics(db, facilityIds, from, to, streetId) {
  const marks = facilityIds.map(() => '?').join(',') || "''";
  const facilityParams = [...facilityIds];
  const inspectionWhere = `i.facility_id IN (${marks}) AND i.planned_at >= ? AND i.planned_at < ?`;
  const defectWhere = `d.facility_id IN (${marks}) AND d.created_at >= ? AND d.created_at < ?`;
  const orderWhere = `w.facility_id IN (${marks}) AND w.created_at >= ? AND w.created_at < ?`;
  const scope = '';
  const scoped = [...facilityParams, from, to];
  const inspections = db.prepare(`SELECT i.status, COUNT(*) AS count FROM inspections i JOIN facilities f ON f.id = i.facility_id
    WHERE ${inspectionWhere}${scope} GROUP BY i.status`).all(...scoped);
  const defects = db.prepare(`SELECT COALESCE(a.ai_grade, '未评估') AS grade, COUNT(*) AS count FROM detections d
    JOIN facilities f ON f.id = d.facility_id LEFT JOIN assessments a ON a.detection_id = d.id
    WHERE ${defectWhere}${scope} GROUP BY grade`).all(...scoped);
  const orders = db.prepare(`SELECT w.status, w.overdue, COUNT(*) AS count FROM workorders w JOIN facilities f ON f.id = w.facility_id
    WHERE ${orderWhere}${scope} GROUP BY w.status, w.overdue`).all(...scoped);
  const responseRows = db.prepare(`SELECT r.received_at AS receivedAt, r.responded_at AS respondedAt, r.due_at AS dueAt, r.status,
      f.id AS facilityId FROM responses r JOIN assessments a ON a.id = r.assessment_id JOIN detections d ON d.id = a.detection_id
      JOIN facilities f ON f.id = d.facility_id WHERE d.facility_id IN (${marks}) AND r.received_at >= ? AND r.received_at < ?${scope}`)
    .all(...scoped);
  const responded = responseRows.filter((row) => row.respondedAt && Date.parse(row.respondedAt) <= Date.parse(to));
  const compliant = responded.filter((row) => Date.parse(row.respondedAt) <= Date.parse(row.dueAt));
  const reviewRows = db.prepare(`SELECT r.due_at AS dueAt, r.completed_at AS completedAt, r.status, f.id AS facilityId FROM reviews r
    JOIN assessments a ON a.id = r.assessment_id JOIN detections d ON d.id = a.detection_id JOIN facilities f ON f.id = d.facility_id
    WHERE d.facility_id IN (${marks}) AND r.assigned_at >= ? AND r.assigned_at < ?${scope}`).all(...scoped);
  const completedReviews = reviewRows.filter((row) => row.completedAt && Date.parse(row.completedAt) <= Date.parse(to));
  const compliantReviews = completedReviews.filter((row) => Date.parse(row.completedAt) <= Date.parse(row.dueAt));
  const sum = (rows, predicate = () => true) => rows.filter(predicate).reduce((total, row) => total + row.count, 0);
  return {
    facilityCount: facilityIds.length,
    inspectionCount: sum(inspections), completedInspections: sum(inspections, (row) => row.status === '已完成'),
    defectCount: sum(defects), defectsByGrade: Object.fromEntries(defects.map((row) => [row.grade, row.count])),
    workorderCount: sum(orders), closedWorkorders: sum(orders, (row) => row.status === '已销号'),
    overdueWorkorders: sum(orders, (row) => Number(row.overdue) === 1),
    responseCount: responseRows.length, responseSlaRate: responded.length ? Number((compliant.length / responded.length * 100).toFixed(1)) : null,
    reviewCount: reviewRows.length, reviewSlaRate: completedReviews.length ? Number((compliantReviews.length / completedReviews.length * 100).toFixed(1)) : null
  };
}

export function periodicReport(db, options, generatedAt) {
  const { from, to, streetId } = options;
  const start = normalizePeriod(from, 'from', '1970-01-01T00:00:00.000Z');
  const end = normalizePeriod(to, 'to', generatedAt);
  if (Date.parse(start) >= Date.parse(end)) fail('from必须早于to', 400, 'INVALID_PERIOD');
  if (streetId) {
    const street = db.prepare("SELECT id FROM regions WHERE id = ? AND level = 'street'").get(streetId);
    if (!street) fail('街道不存在', 404, 'NOT_FOUND');
  }
  const rows = db.prepare('SELECT id FROM facilities WHERE created_at < ? ORDER BY id').all(end)
    .filter((row) => !options.facilityIds || options.facilityIds.includes(row.id));
  const facilityIds = rows.map((row) => row.id);
  const scopedFacilityIds = streetId ? facilityIds.filter((facilityId) => db.prepare('SELECT street_id FROM facilities WHERE id = ?').get(facilityId)?.street_id === streetId) : facilityIds;
  const metrics = periodMetrics(db, scopedFacilityIds, start, end, streetId);
  const facilities = facilityIds.map((facilityId) => {
    const facility = facilityRecord(db, facilityId);
    const sections = facilitySections(db, facility, generatedAt);
    const cutoff = Date.parse(end);
    const filterPeriod = (row, field) => Date.parse(row[field]) >= Date.parse(start) && Date.parse(row[field]) < cutoff;
    return {
      id: facility.id, name: facility.name, category: facility.category, streetId: facility.street_id,
      streetName: facility.streetName, communityName: facility.communityName, riskGrade: facility.risk_grade,
      status: facility.status, inspectionCount: sections.inspections.filter((row) => filterPeriod(row, 'plannedAt')).length,
      defectCount: sections.defects.filter((row) => filterPeriod(row, 'createdAt')).length,
      workorderCount: sections.workorders.filter((row) => filterPeriod(row, 'created_at')).length,
      unresolvedWorkorders: sections.workorders.filter((row) => !['已销号', '已取消'].includes(row.status)).length,
      evidenceCount: sections.evidence.total, dataCutoff: sections.dataCutoff
    };
  }).filter((row) => !streetId || row.streetId === streetId);
  return { from: start, to: end, streetId: streetId || null, scopeId: options.scopeId || null, generatedAt, version: latestVersion(db, 'periodic', null, start, end, streetId || null, options.scopeId || null), metrics, facilities };
}

export function createReportSnapshot(db, report, user, type) {
  const facilityId = type === 'facility' ? report.facility.id : null;
  const from = type === 'facility' ? null : report.from;
  const to = type === 'facility' ? null : report.to;
  const streetId = type === 'facility' ? null : report.streetId;
  const scopeId = type === 'facility' ? null : report.scopeId;
  const snapshotId = randomUUID();
  const timestamp = new Date().toISOString();
  let created;
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = latestVersion(db, type, facilityId, from, to, streetId, scopeId);
    const reportNo = `RPT-${timestamp.slice(0, 10).replaceAll('-', '')}-${snapshotId.slice(0, 8).toUpperCase()}`;
    db.prepare(`INSERT INTO report_snapshots (id, report_no, version, type, facility_id, period_start, period_end, street_id, scope_id, data_json, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(snapshotId, reportNo, version, type, facilityId, from, to, streetId, scopeId, JSON.stringify({ ...report, version }), user.id, timestamp);
    db.prepare(`INSERT INTO audit_logs (id, user_id, action, object_type, object_id, before_json, after_json, summary, created_at)
      VALUES (?, ?, '生成报告快照', ?, ?, NULL, ?, ?, ?)`).run(randomUUID(), user.id, type, snapshotId,
      JSON.stringify({ reportNo, version, sha256: snapshotDigest(report, version) }), `生成${type}报告版本${version}`, timestamp);
    created = db.prepare('SELECT * FROM report_snapshots WHERE id = ?').get(snapshotId);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve original */ }
    throw error;
  }
  return { id: created.id, reportNo: created.report_no, version: created.version, type: created.type, facilityId: created.facility_id,
    from: created.period_start, to: created.period_end, streetId: created.street_id, scopeId: created.scope_id, report: JSON.parse(created.data_json), createdAt: created.created_at };
}

function snapshotDigest(report, version) {
  // Stable digest of canonical report content, independent of generatedAt.
  const { generatedAt, ...content } = report;
  return createHash('sha256').update(JSON.stringify({ ...content, version })).digest('hex');
}

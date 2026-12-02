import { api, setCsrfToken } from '../shared/api.js';
import { mountDroneSimulator } from './drone-simulator.js';
import { createDefectPhotoZoom, defectPhotoViewerMarkup, defectReferenceAlt, defectReferenceAttribution, getDefectReference } from './drone/defect-detail.js';
import {
  icon, escapeHtml, formatDate, formatDateTime, gradeLabel, gradeKey, gradeTone, statusTone,
  badge, gradeBadge, loading, emptyState, errorState, toast, openModal, closeModal,
  confirmDialog, facilityArtwork, formField
} from '../shared/ui.js';

const app = document.querySelector('#app');
const demoCredentials = new Map();
const titles = {
  dashboard: '健康总览', facilities: '设施台账', facility: '设施详情', inspections: '巡检任务',
  detections: 'AI 缺陷识别', reviews: '专家复核', responses: '部门响应', workorders: '整改工单',
  public: '公众线索', reports: '周期报告', audit: '审计日志', users: '用户与权限',
  'master-data': '主数据管理', flight: '无人机飞行预演'
};
const DEFECT_LABELS = {
  crack: '墙体裂缝', hollow: '外墙饰面空鼓与脱落', spall: '混凝土剥落与露筋',
  corrosion: '钢结构锈蚀', leak: '屋面渗漏痕迹', sealant: '幕墙密封胶失效', other: '其他异常'
};
const IMPORTANCE_LABELS = { low: '一般构件', medium: '重要构件', high: '关键构件', structural: '主体结构构件' };
const filters = {
  facilities: { q: '', category: '', grade: '' },
  inspections: { q: '', status: '' },
  detections: { q: '', reviewStatus: '', grade: '' },
  reviews: { q: '', status: '' },
  responses: { q: '', status: '' },
  workorders: { q: '', status: '', source: '', overdue: '' },
  public: { q: '', status: '' },
  audit: { q: '', action: '' },
  users: { q: '', role: '', active: '' },
  organizations: { q: '', type: '', active: '' }
};
filters['master-data'] = filters.organizations;
const listViews = {
  facilities: { path: '/api/facilities', renderer: renderFacilities },
  inspections: { path: '/api/inspections', renderer: renderInspections },
  detections: { path: '/api/detections', renderer: renderDetections },
  reviews: { path: '/api/reviews', renderer: renderReviews },
  responses: { path: '/api/responses', renderer: renderResponses },
  workorders: { path: '/api/workorders', renderer: renderWorkorders },
  public: { path: '/api/public/reports', renderer: renderPublic },
  audit: { path: '/api/audit', renderer: renderAudit },
  'master-data': { path: '/api/master-data/context', renderer: renderMasterData },
  users: { path: '/api/users', renderer: renderUsers }
};
const listCache = new Map();
let session = null;
let renderToken = 0;
let searchTimer;
let droneController = null;
let masterData = { streets: [], communities: [], organizations: [], categories: [] };
let notificationState = { items: [], unread: 0, sla: null, loaded: false };
let notificationTimer;
const ROLE_OPTIONS = [
  ['government', '政府监管'], ['street', '街道管理'], ['community', '社区工作人员'],
  ['pilot', '巡检飞手'], ['expert', '专家'], ['property', '物业'],
  ['repair', '施工单位'], ['acceptance', '验收机构'], ['admin', '系统管理员']
];
const TRANSITIONS = {
  inspection: {
    待执行: ['采集中', '异常终止'], 采集中: ['待上传', '异常终止'], 待上传: ['数据质检中', '异常终止'],
    数据质检中: ['待分析', '异常终止'], 待分析: ['分析中', '异常终止'], 分析中: ['已完成', '异常终止'],
    已完成: [], 异常终止: ['待执行']
  },
  review: {
    待分配: ['待接单', '退回补充'], 待接单: ['复核中', '已完成', '退回补充'], 复核中: ['已完成', '退回补充'],
    已完成: [], 退回补充: ['待接单'], 超时: ['待接单']
  },
  response: {
    待响应: ['已响应', '处置中', '已取消', '已超时'], 已超时: ['已响应', '处置中'], 已响应: ['处置中', '已完成'],
    处置中: ['已完成'], 已完成: [], 已取消: []
  },
  workorder: {
    待派单: ['待接单', '已取消'], 待接单: ['处理中', '已取消'], 处理中: ['待复检'],
    待复检: ['已销号', '整改不通过'], 整改不通过: ['处理中'], 已销号: [], 已取消: []
  },
  publicReport: {
    待筛查: ['补充材料', '待专家复核', '未采纳', '已归档'], 补充材料: ['待筛查'],
    待专家复核: ['复核中', '已归档'], 复核中: ['已确认', '未采纳', '已归档'],
    已确认: ['已转工单', '已归档'], 未采纳: ['已归档'], 已转工单: ['已归档'], 已归档: []
  }
};
function nextStatuses(entity, status) { return TRANSITIONS[entity]?.[status] || []; }
function transitionOptions(entity, status) { return nextStatuses(entity, status).length ? nextStatuses(entity, status) : [status]; }

function destroyDroneSimulator() {
  droneController?.destroy();
  droneController = null;
}

function fillIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
}
fillIcons();

function text(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') {
    if (value.message) return value.message;
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}
function ratioPercent(value) {
  const number = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(number)) return '—';
  return `${Math.round(number * 1000) / 10}%`;
}
function percentage(value) {
  const number = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(number)) return '—';
  return `${Math.round(number * 10) / 10}%`;
}
function decimal(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 10) / 10 : '—';
}
function measurement(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '—';
}
function confidenceValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? (number <= 1 ? Math.round(number * 100) : Math.round(number)) : 0;
}
function listText(value) { return Array.isArray(value) ? value.join('、') : text(value); }
function defectLabel(value) { return DEFECT_LABELS[value] || value || '其他异常'; }
function canInternal(...roles) { return session?.role === 'admin' || roles.includes(session?.role); }
const restrictedViews = {
  public: ['government', 'street', 'community', 'expert'],
  reports: ['government', 'street', 'community', 'pilot', 'expert'],
  audit: ['government'],
  flight: ['pilot', 'street', 'government', 'expert'],
  users: ['admin'],
  'master-data': ['government', 'street']
};
function canViewPage(name) { return !restrictedViews[name] || restrictedViews[name].includes(session?.role); }
function applyRoleNavigation() {
  document.querySelectorAll('[data-nav]').forEach(link => {
    if (link.dataset.nav !== 'facility') link.hidden = !canViewPage(link.dataset.nav);
  });
  if (canViewPage(routeFromHash().name)) return true;
  location.hash = '#/dashboard';
  toast('当前演示角色无权访问该页面', 'error');
  return false;
}
function unique(...values) { return [...new Set(values.filter(v => v !== undefined && v !== null && v !== ''))]; }
function statusOptions(rows, key, current = '') {
  return unique(...rows.map(row => row[key]), current).map(value => [value, value]);
}
function selectedOptions(options, value) {
  return options.some(option => String(Array.isArray(option) ? option[0] : option) === String(value)) ? options : [[value, value], ...options];
}
function pageHead(title, description, actions = '') {
  return `<div class="page-head"><div><span class="eyebrow">CITY FACILITY HEALTH</span><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>${actions ? `<div class="page-actions">${actions}</div>` : ''}</div>`;
}
function primaryButton(action, label, name = 'plus', attrs = '') {
  return `<button class="btn btn-primary" type="button" data-action="${action}" ${attrs}>${icon(name)}${escapeHtml(label)}</button>`;
}
function searchFilter(key, placeholder, value) {
  return `<label class="field search-field"><span>关键词检索</span><div class="field-with-icon">${icon('search')}<input data-filter="q" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" aria-label="关键词检索"></div></label>`;
}
function selectFilter(label, name, value, options) {
  return `<label class="field"><span>${escapeHtml(label)}</span><select data-filter="${escapeHtml(name)}"><option value="">全部</option>${selectedOptions(options, value).map(option => { const [val, textValue] = Array.isArray(option) ? option : [option, option]; return `<option value="${escapeHtml(val)}" ${String(value) === String(val) ? 'selected' : ''}>${escapeHtml(textValue)}</option>`; }).join('')}</select></label>`;
}
function cardHead(title, subtitle = '', extra = '') {
  return `<div class="card-head"><div><h2>${escapeHtml(title)}</h2>${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}</div>${extra}</div>`;
}
function filterToolbar(inner) {
  return `<div class="filter-bar">${inner}</div>`;
}
function tableCard(title, columns, rows, subtitle = '', emptyText = '暂无符合条件的记录') {
  const body = Array.isArray(rows) ? rows.join('') : String(rows || '');
  const count = Array.isArray(rows) ? rows.length : (body.match(/<tr>/g) || []).length;
  return `<section class="card table-card">${cardHead(title, subtitle, `<span class="result-count">${paginationText(count)}</span>`)}${count ? `<div class="table-scroll"><table><thead><tr>${columns.map(column => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>` : emptyState('未找到记录', emptyText)}</section>`;
}
function paginationText(count) { return `${count} 条记录`; }
function actionButton(action, label, id, extra = '') {
  return `<button class="btn btn-sm" type="button" data-action="${action}" data-id="${escapeHtml(id)}" ${extra}>${escapeHtml(label)}</button>`;
}
function infoRow(label, value) { return `<div class="info-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(text(value))}</strong></div>`; }

async function loadMasterData(required = false) {
  try {
    const data = await api('/api/master-data/context');
    masterData = {
      streets: Array.isArray(data.streets) ? data.streets : [],
      communities: Array.isArray(data.communities) ? data.communities : [],
      organizations: Array.isArray(data.organizations) ? data.organizations : [],
      categories: Array.isArray(data.categories) ? data.categories : []
    };
  } catch (error) {
    if (required) throw error;
  }
  return masterData;
}
function organizationOptions(includeInactive = false) {
  return masterData.organizations.filter(row => includeInactive || Number(row.active) === 1).map(row => [row.id, `${row.name}（${row.type}）`]);
}
function dispatchableOrganizationOptions() {
  return masterData.organizations
    .filter(row => Number(row.active) === 1 && ['物业', '施工单位'].includes(row.type) && (session?.role !== 'property' || row.name === session.org))
    .map(row => [row.id, `${row.name}（${row.type}）`]);
}
function dateInputValue(value = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}
function localDateTimeInput(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}
function reportPeriodQuery(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) throw new Error('请选择有效的报告起止日期。');
  const dateAt = (value, endOfDay) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = endOfDay ? new Date(year, month - 1, day, 23, 59, 59, 999) : new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) throw new Error('请选择有效的报告起止日期。');
    return date;
  };
  const start = dateAt(from, false), end = dateAt(to, true);
  if (start > end) throw new Error('开始日期不能晚于结束日期。');
  return new URLSearchParams({ from: start.toISOString(), to: end.toISOString() });
}
function downloadBlob(content, filename, type = 'text/csv;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename || '导出文件.csv'; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function downloadCsv(path, fallbackName) {
  const csv = await api(path, { responseType: 'text' });
  downloadBlob(csv, fallbackName);
}
function readFileText(file) {
  return new Promise((resolve, reject) => {
    if (!file) { resolve(''); return; }
    if (file.size > 2 * 1024 * 1024) { reject(new Error('CSV 文件不能超过 2MB。')); return; }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').replace(/^\uFEFF/, ''));
    reader.onerror = () => reject(new Error('CSV 文件读取失败，请重新选择。'));
    reader.readAsText(file, 'UTF-8');
  });
}
function boolActive(value) { return Number(value) === 1; }
function userStatus(row) {
  if (!boolActive(row.active)) return badge('已停用', 'neutral');
  if (row.lockedUntil && Date.parse(row.lockedUntil) > Date.now()) return badge('已锁定', 'danger');
  if (row.mustChangePassword) return badge('待改密', 'warning');
  return badge('启用中', 'success');
}
function sourceLabel(row) {
  if (row.publicReportId || row.sourceType === 'public') return '公众线索';
  if (row.sourceType === 'assessment' || row.assessmentId) return '健康评估';
  return row.sourceType || '未标注';
}
function overdueBadge(row) {
  return Number(row.overdue) === 1 || row.status === '超时' ? badge('已超时', 'danger') : badge('正常', 'success');
}
function parseMaybeJson(value) {
  if (value && typeof value === 'object') return value;
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}
function reportValue(value) {
  if (value === null || value === undefined || value === '') return '<span class="report-empty">未提供</span>';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) {
    if (!value.length) return '<span class="report-empty">空列表</span>';
    return `<div class="report-list">${value.map(item => `<div>${reportValue(item)}</div>`).join('')}</div>`;
  }
  if (typeof value === 'object') return reportObject(value, false);
  return escapeHtml(String(value));
}
const REPORT_FIELD_LABELS = {
  id: 'ID', name: '名称', title: '标题', facility: '设施', facilityId: '设施 ID', facilityName: '设施名称',
  generatedAt: '生成时间', generated_at: '生成时间', version: '版本', from: '开始时间', to: '结束时间',
  startDate: '开始日期', endDate: '结束日期', streetId: '街道 ID', communityId: '社区 ID',
  metrics: '指标', facilities: '设施', buildings: '建筑', components: '构件', sections: '章节', summary: '摘要',
  description: '说明', status: '状态', riskGrade: '风险等级', risk_grade: '风险等级', latestGrade: '最新等级', address: '地址',
  category: '分类', streetName: '街道', communityName: '社区', manager: '管理单位', builtYear: '建成年份', built_year: '建成年份',
  structure: '结构类型', total: '合计', count: '数量', value: '数值', unit: '单位', label: '名称', score: '得分',
  grade: '等级', recommendation: '建议', disclaimer: '免责声明', content: '内容', items: '条目', type: '类型',
  overdue: '是否超时', orderNo: '工单编号', dueAt: '截止时间', createdAt: '创建时间', created_at: '创建时间', updatedAt: '更新时间', updated_at: '更新时间',
  basic: '设施档案', assessment: '健康评估', assessments: '评估记录', inspections: '巡检记录', defects: '缺陷记录',
  responses: '部门响应', workorders: '整改工单', workorderEvents: '工单流转', publicReports: '公众线索', evidence: '证据材料',
  timeline: '业务时间线', dataCutoff: '数据截止时间', ruleBased: '规则评估', byEntityType: '按业务类型统计',
  facilityCount: '设施数', inspectionCount: '巡检数', completedInspections: '已完成巡检', defectCount: '缺陷数',
  defectsByGrade: '按等级统计', workorderCount: '工单数', closedWorkorders: '已销号工单', overdueWorkorders: '超时工单',
  responseCount: '响应数', responseSlaRate: '响应及时率（%）', reviewCount: '复核数', reviewSlaRate: '复核及时率（%）',
  unresolvedWorkorders: '未结案工单', evidenceCount: '证据数', sealed: '已封存证据', lastSealedAt: '最近封存时间',
  taskNo: '巡检编号', scope: '巡检范围', plannedAt: '计划时间', planned_at: '计划时间', assignee: '负责人',
  buildingName: '建筑名称', componentName: '构件名称', subtype: '缺陷子类', confidence: '置信度', reviewStatus: '复核状态',
  assessmentId: '评估 ID', totalScore: '综合得分', aiGrade: 'AI 等级', expertGrade: '专家等级', assessmentStatus: '评估状态',
  ruleVersion: '规则版本', expertName: '专家姓名', reviewCompletedAt: '复核完成时间', receivedAt: '接收时间', respondedAt: '响应时间',
  department: '责任部门', owner: '工单负责人', action: '处置说明', acceptanceResult: '复检结论', acceptanceOpinion: '复检意见',
  acceptedAt: '复检时间', note: '流转说明', operator: '经办人', code: '编号', workorderId: '关联工单 ID',
  entityType: '业务类型', entityId: '业务 ID', sha256: 'SHA-256', sealedAt: '封存时间', ownerType: '所属类型', ownerId: '所属 ID',
  fileName: '文件名', mimeType: '文件类型', storagePath: '存储路径', uploadedBy: '上传人', size: '大小',
  floors: '层数', height: '高度', area: '面积', wallMaterial: '墙体材料', wall_material: '墙体材料', roofType: '屋面类型', roof_type: '屋面类型',
  buildingId: '建筑 ID', importance: '构件重要性', location: '位置', externalCode: '外部编号', external_code: '外部编号',
  street_id: '街道 ID', community_id: '社区 ID', facility_id: '设施 ID', building_id: '建筑 ID', component_id: '构件 ID',
  detection_id: '检测 ID', assessment_id: '评估 ID', workorder_id: '工单 ID', source_type: '来源类型', source_id: '来源 ID',
  public_report_id: '公众线索 ID', order_no: '工单编号', unit: '处置单位', requirement: '整改要求', dimensions: '评分维度', reasons: '评分依据',
  at: '发生时间', stage: '业务阶段', referenceId: '关联记录 ID', progress: '进度', sensors: '采集方式', externalTaskNo: '外部任务编号',
  longitude: '经度', latitude: '纬度', modelVersion: '模型版本', metadata: '元数据'
};
const REPORT_DATE_FIELDS = new Set([
  'generatedAt', 'generated_at', 'from', 'to', 'startDate', 'endDate', 'dataCutoff', 'createdAt', 'created_at',
  'updatedAt', 'updated_at', 'plannedAt', 'planned_at', 'dueAt', 'due_at', 'lastSealedAt', 'reviewCompletedAt',
  'receivedAt', 'respondedAt', 'acceptedAt', 'sealedAt', 'at', 'assignedAt', 'completedAt'
]);
const REPORT_JSON_FIELDS = new Set(['dimensions', 'reasons', 'sensors', 'metadata', 'bbox', 'geometry']);
function reportFieldValue(key, value) {
  if (REPORT_DATE_FIELDS.has(key) && typeof value === 'string' && Number.isFinite(Date.parse(value))) return escapeHtml(formatDateTime(value));
  if (REPORT_JSON_FIELDS.has(key) && typeof value === 'string') {
    const parsed = parseMaybeJson(value);
    if (parsed && typeof parsed === 'object') return reportValue(parsed);
  }
  if (key === 'type' && DEFECT_LABELS[value]) return escapeHtml(DEFECT_LABELS[value]);
  if (key === 'importance' && IMPORTANCE_LABELS[value]) return escapeHtml(IMPORTANCE_LABELS[value]);
  return reportValue(value);
}
function reportObject(object) {
  const entries = Object.entries(object).filter(([, value]) => value !== undefined);
  if (!entries.length) return '<span class="report-empty">未提供</span>';
  const metadata = entries.filter(([, value]) => value === null || ['string', 'number', 'boolean'].includes(typeof value));
  const nested = entries.filter(([, value]) => value !== null && typeof value === 'object');
  const metaHtml = metadata.length ? `<dl class="report-meta-grid">${metadata.map(([key, value]) => `<div><dt>${escapeHtml(REPORT_FIELD_LABELS[key] || key)}</dt><dd>${reportFieldValue(key, value)}</dd></div>`).join('')}</dl>` : '';
  const nestedHtml = nested.map(([key, value]) => `<section class="report-section"><h3>${escapeHtml(REPORT_FIELD_LABELS[key] || key)}</h3>${reportValue(value)}</section>`).join('');
  return `${metaHtml}${nestedHtml}`;
}
function normalizeReportResponse(data) {
  if (data?.report) return data.report;
  if (data?.data?.report) return data.data.report;
  if (data?.data && typeof data.data === 'object') return data.data;
  return data || {};
}
function renderReportBody(data, kind = 'facility') {
  const report = normalizeReportResponse(data);
  const sections = report.sections;
  let body = '';
  if (Array.isArray(sections) && sections.length) {
    body += sections.map((section, index) => {
      if (section && typeof section === 'object') {
        const { title, name, heading, ...rest } = section;
        const label = title || name || heading || `第 ${index + 1} 节`;
        return `<section class="report-section"><h3>${escapeHtml(label)}</h3>${reportValue(rest)}</section>`;
      }
      return `<section class="report-section"><h3>第 ${index + 1} 节</h3>${reportValue(section)}</section>`;
    }).join('');
    const { sections: ignored, ...remainder } = report;
    if (Object.keys(remainder).length) body += `<section class="report-section"><h3>报告信息</h3>${reportObject(remainder, false)}</section>`;
  } else if (sections && typeof sections === 'object') {
    body += Object.entries(sections).map(([key, value]) => `<section class="report-section"><h3>${escapeHtml(REPORT_FIELD_LABELS[key] || key)}</h3>${reportValue(value)}</section>`).join('');
    const { sections: ignored, ...remainder } = report;
    if (Object.keys(remainder).length) body += `<section class="report-section"><h3>报告信息</h3>${reportObject(remainder, false)}</section>`;
  } else body = reportObject(report, false);
  return `<article class="report-document report-${kind}"><header class="report-document-head"><span class="eyebrow">CITY FACILITY HEALTH REPORT</span><h1>${escapeHtml(kind === 'periodic' ? '周期健康评估报告' : '设施健康评估报告')}</h1><p>${escapeHtml(kind === 'periodic' ? '本报告展示服务端返回的周期统计与设施明细。' : '本报告展示服务端返回的设施档案、评估与处置信息。')}</p></header>${body}</article>`;
}
function reportMeta(data, kind) {
  const report = normalizeReportResponse(data);
  const rows = [
    ['报告编号', data?.reportNo],
    ['生成时间', report.generatedAt || report.generated_at],
    ['报告版本', report.version],
    ['快照保存时间', data?.createdAt ? formatDateTime(data.createdAt) : ''],
    kind === 'periodic'
      ? ['统计周期', (report.from || report.startDate) ? `${formatDateTime(report.from || report.startDate)} 至 ${report.to || report.endDate ? formatDateTime(report.to || report.endDate) : '—'}` : '']
      : ['设施', report.facility?.name || report.facilityName || report.name]
  ].filter(([, value]) => value !== undefined && value !== null && value !== '');
  return rows.map(([label, value]) => infoRow(label, label === '生成时间' ? formatDateTime(value) : value)).join('');
}

async function loadView(token, loader, renderer, cacheKey = '') {
  try {
    const data = await loader();
    if (token !== renderToken) return;
    app.innerHTML = renderer(data);
    if (cacheKey && filters[cacheKey]) listCache.set(cacheKey, data);
  } catch (error) {
    if (token !== renderToken) return;
    app.innerHTML = errorState(error, location.hash);
  }
}

function routeFromHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'dashboard';
  const [name, param] = raw.split('/');
  return { name: titles[name] ? name : 'dashboard', param: param ? decodeURIComponent(param) : '' };
}

function redrawList(page) {
  const view = listViews[page];
  if (!view || !listCache.has(page)) return false;
  app.innerHTML = view.renderer(listCache.get(page));
  return true;
}
function restoreFilterFocus(selector, selection) {
  const control = app.querySelector(selector);
  if (!control) return;
  control.focus({ preventScroll: true });
  if (selection && control.setSelectionRange) control.setSelectionRange(selection.start, selection.end);
}

async function render() {
  if (session?.mustChangePassword) {
    app.innerHTML = '<section class="card"><div class="card-body">首次登录请先修改密码，完成后即可访问业务数据。</div></section>';
    return;
  }
  if (!applyRoleNavigation()) return;
  destroyDroneSimulator();
  clearTimeout(searchTimer);
  listCache.clear();
  const token = ++renderToken;
  const route = routeFromHash();
  document.title = `${titles[route.name]} · 城市设施健康平台`;
  document.querySelector('#page-title').textContent = titles[route.name];
  document.querySelectorAll('[data-nav]').forEach(link => {
    const active = link.dataset.nav === route.name || (route.name === 'facility' && link.dataset.nav === 'facilities');
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.querySelector('[data-nav="facility"]').hidden = route.name !== 'facility';
  closeSidebar();
  app.innerHTML = loading(`正在加载${titles[route.name]}…`);
  if (['facilities', 'master-data', 'facility', 'public', 'workorders'].includes(route.name)) await loadMasterData();
  if (token !== renderToken) return;
  const loaders = {
    dashboard: () => loadView(token, () => api('/api/dashboard'), renderDashboard),
    'master-data': () => loadView(token, () => api('/api/master-data/context'), renderMasterData, 'master-data'),
    reports: () => loadView(token, () => api('/api/reports/snapshots'), renderReportsPage),
    users: () => loadView(token, () => api('/api/users'), renderUsers, 'users'),
    flight: async () => {
      const facilities = await api('/api/facilities');
      const selected = facilities.find(item => item.id === route.param) || facilities[0];
      if (!selected) throw new Error('暂无可预演的设施');
      const detail = await api(`/api/facilities/${encodeURIComponent(selected.id)}`);
      if (token !== renderToken) return;
      droneController = mountDroneSimulator(app, {
        facilities,
        detail,
        loadFacility: facilityId => api(`/api/facilities/${encodeURIComponent(facilityId)}`)
      });
    },
    facility: () => route.param ? loadView(token, async () => {
      const id = encodeURIComponent(route.param);
      const [detail, changes] = await Promise.all([
        api(`/api/facilities/${id}`),
        api(`/api/facilities/${id}/changes`).catch(() => [])
      ]);
      return { ...detail, changes: Array.isArray(changes) ? changes : changes?.items || [] };
    }, data => renderFacility(data, route.param)) : notFound(),
    ...Object.fromEntries(Object.entries(listViews).map(([name, view]) => [name, () => loadView(token, () => api(view.path), view.renderer, name)]))
  };
  try { await loaders[route.name](); }
  catch (error) { if (token === renderToken) app.innerHTML = errorState(error, location.hash); }
  if (token === renderToken) app.focus({ preventScroll: true });
}
function notFound() { app.innerHTML = errorState(new Error('未找到该设施或路由地址。'), location.hash); }

function applySession(user) {
  session = user;
  if (user.mustChangePassword && location.hash !== '#/dashboard') location.hash = '#/dashboard';
  setCsrfToken(user.csrfToken || '');
  notificationState = { items: [], unread: 0, sla: null, loaded: false };
  document.querySelector('#notification-count').hidden = true;
  setNotificationExpanded(false);
  document.querySelector('#user-avatar').textContent = String(user.name || user.roleLabel || '—').slice(0, 1);
  document.querySelector('#user-label').textContent = user.roleLabel || user.role;
  document.querySelector('#user-label').title = `${user.org || ''} / ${user.roleLabel || ''}`;
  document.querySelector('#user-name').textContent = user.name || user.username || '已登录';
  document.querySelector('#environment-label').innerHTML = `<i></i>${user.demoMode ? '本地演示模式' : '安全模式'} · 规则待专家评审`;
  document.querySelector('#demo-access').hidden = !user.demoMode;
  clearInterval(notificationTimer);
  if (!user.mustChangePassword) {
    refreshNotifications(true);
    notificationTimer = setInterval(() => refreshNotifications(true), 60000);
  }
}
function updateNotificationBadge() {
  const count = Number(notificationState.unread) || 0;
  const badgeEl = document.querySelector('#notification-count');
  badgeEl.textContent = count > 99 ? '99+' : String(count);
  badgeEl.hidden = count <= 0;
  document.querySelector('#notifications-button').setAttribute('aria-label', count ? `消息中心，${count} 条未读` : '消息中心');
}
function setNotificationExpanded(expanded) {
  document.querySelector('#notifications-button').setAttribute('aria-expanded', String(expanded));
}
function markLocalNotificationsRead(id = '') {
  const readAt = new Date().toISOString();
  const target = id ? notificationState.items.find(row => row.id === id) : null;
  const wasUnread = id ? Boolean(target && !target.readAt) : notificationState.unread > 0;
  notificationState.items = notificationState.items.map(row => !id || row.id === id ? { ...row, readAt: row.readAt || readAt } : row);
  if (id) notificationState.unread = Math.max(0, notificationState.unread - (wasUnread ? 1 : 0));
  else notificationState.unread = 0;
  updateNotificationBadge();
}
async function refreshNotifications(silent = false) {
  if (!session) return null;
  try {
    const [data, sla] = await Promise.all([
      api('/api/notifications'),
      api('/api/sla/overview').catch(() => null)
    ]);
    notificationState = {
      items: Array.isArray(data) ? data : data?.items || [],
      unread: Number(Array.isArray(data) ? data.filter(item => !item.readAt).length : data?.unread) || 0,
      sla: sla || null, loaded: true
    };
    updateNotificationBadge();
    return notificationState;
  } catch (error) {
    if (!silent) toast(error.message, 'error');
    return null;
  }
}
function notificationTarget(row) {
  const type = row.entityType, id = row.entityId;
  if (!id) return '';
  if (type === 'facility') return `#/facility/${encodeURIComponent(id)}`;
  if (type === 'workorder') return '#/workorders';
  if (type === 'public' || type === 'publicReport') return '#/public';
  if (type === 'review') return '#/reviews';
  if (type === 'response') return '#/responses';
  if (type === 'inspection') return '#/inspections';
  if (type === 'detection') return '#/detections';
  return '';
}
function renderNotifications() {
  const state = notificationState, sla = state.sla || {};
  const items = state.items || [];
  const summary = `<div class="sla-summary"><div><span>超时工单</span><strong>${escapeHtml(sla.overdueWorkorders ?? '—')}</strong></div><div><span>超时响应</span><strong>${escapeHtml(sla.overdueResponses ?? '—')}</strong></div><div><span>超时复核</span><strong>${escapeHtml(sla.overdueReviews ?? '—')}</strong></div></div>`;
  const list = items.length ? `<div class="notification-list">${items.map(row => {
    const target = notificationTarget(row), unread = !row.readAt;
    return `<button class="notification-item${unread ? ' is-unread' : ''}" type="button" data-action="notification-open" data-id="${escapeHtml(row.id)}" data-target="${escapeHtml(target)}"><span class="notification-dot"></span><span class="notification-content"><strong>${escapeHtml(row.title || '消息')}</strong><span>${escapeHtml(row.body || '')}</span><small>${escapeHtml(formatDateTime(row.createdAt))}</small></span>${unread ? '<span class="tag">未读</span>' : ''}</button>`;
  }).join('')}</div>` : emptyState('暂无消息', '新的派单、复核和超时提醒会显示在这里。');
  return `${summary}<div class="notification-toolbar"><span>共 ${items.length} 条，未读 ${state.unread} 条</span><button class="btn btn-sm btn-secondary" type="button" data-action="notifications-read-all" ${state.unread ? '' : 'disabled'}>${icon('check')}全部已读</button></div>${list}`;
}
async function openNotifications(trigger) {
  const state = await refreshNotifications();
  if (!state) return;
  openModal({
    title: '消息中心', wide: true, returnFocus: trigger,
    content: renderNotifications(),
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>关闭</button><button class="btn btn-primary" type="button" data-action="refresh-notifications">${icon('refresh')}刷新消息</button>`
  });
  setNotificationExpanded(true);
}

async function loadSession() {
  try {
    const user = await api('/api/session');
    applySession(user);
    document.querySelector('#auth-screen').hidden = true;
    document.querySelector('#admin-shell').hidden = false;
    return true;
  } catch (error) {
    session = null;
    setCsrfToken('');
    clearInterval(notificationTimer);
    notificationState = { items: [], unread: 0, sla: null, loaded: false };
    document.querySelector('#notification-count').hidden = true;
    document.querySelector('#auth-screen').hidden = false;
    document.querySelector('#admin-shell').hidden = true;
    try {
      const demoUsers = await api('/api/auth/demo-users');
      demoCredentials.clear();
      const passwordless = demoUsers.some(user => user.passwordless === true);
      demoUsers.forEach(user => demoCredentials.set(user.id, {
        username: user.username || '', password: user.demoPassword || '', passwordless: user.passwordless === true
      }));
      document.querySelector('#demo-access-title').textContent = passwordless ? '演示账号' : '角色账号';
      document.querySelector('#demo-access-note').textContent = passwordless
        ? '仅本地演示 · 点击一键填入账号密码' : '安全模式 · 点击填入用户名，口令见交付单';
      document.querySelector('#demo-access').hidden = false;
      document.querySelector('#demo-users').innerHTML = demoUsers.map(user =>
        `<button type="button" data-demo-fill="${escapeHtml(user.id)}"><strong>${escapeHtml(user.roleLabel)}</strong><small>${escapeHtml(user.name)} · ${escapeHtml(user.username || '未开通登录')}</small><em>${user.demoPassword ? '点击一键填入账号密码' : user.passwordless ? '点击直接进入演示' : '点击填入用户名'}</em></button>`).join('');
      document.querySelector('#demo-toggle').hidden = !passwordless;
      document.querySelector('#demo-toggle').dataset.userId = demoUsers.find(user => user.role === 'admin')?.id || demoUsers[0]?.id || '';
    } catch { document.querySelector('#demo-access').hidden = true; }
    return false;
  }
}

async function enterDemoSession(userId) {
  const user = await api('/api/auth/demo', { method: 'POST', body: { userId } });
  applySession(user);
  document.querySelector('#auth-screen').hidden = true;
  document.querySelector('#admin-shell').hidden = false;
  if (!location.hash) location.hash = '/dashboard'; else await render();
  if (user.mustChangePassword) showPasswordChange();
}

function showPasswordChange() {
  openModal({
    title: '修改登录密码',
    content: `<form id="password-form" class="form-grid">
      <label class="field field-full"><span>当前密码</span><input name="currentPassword" type="password" autocomplete="current-password" required></label>
      <label class="field field-full"><span>新密码（至少10个字符）</span><input name="newPassword" type="password" autocomplete="new-password" minlength="10" required></label>
      <label class="field field-full"><span>确认新密码</span><input name="confirmPassword" type="password" autocomplete="new-password" minlength="10" required></label>
      <p class="form-error field-full" id="password-error" role="alert"></p></form>`,
    footer: '<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="password-form">确认修改</button>',
    onOpen(modal) {
      modal.querySelector('#password-form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (form.get('newPassword') !== form.get('confirmPassword')) {
          modal.querySelector('#password-error').textContent = '两次输入的新密码不一致。';
          return;
        }
        try {
          await api('/api/auth/password', { method: 'POST', body: { currentPassword: form.get('currentPassword'), newPassword: form.get('newPassword') } });
          applySession(await api('/api/session'));
          closeModal(); await render(); toast('密码已更新，其他设备上的会话已退出。');
        } catch (error) { modal.querySelector('#password-error').textContent = error.message; }
      });
    }
  });
}

function metric(label, value, unit, note, name, emphasis = false) {
  return `<article class="metric-card${emphasis ? ' emphasis' : ''}"><div class="metric-top"><span>${escapeHtml(label)}</span><span class="metric-icon">${icon(name)}</span></div><div class="metric-value">${escapeHtml(value)}${unit ? `<span class="metric-unit">${escapeHtml(unit)}</span>` : ''}</div><div class="metric-note">${escapeHtml(note)}</div></article>`;
}

function donutChart(rows) {
  const normalized = rows.map(row => [gradeKey(row.grade), Number(row.count) || 0]);
  const total = normalized.reduce((sum, row) => sum + row[1], 0);
  const radius = 52, circumference = 2 * Math.PI * radius;
  let offset = 0;
  const colors = { I: '#3b9178', II: '#5b94a7', III: '#d2a04c', IV: '#c9685c', A: '#3b9178', B: '#5b94a7', C: '#d2a04c', D: '#c9685c' };
  const circles = normalized.map(([grade, count]) => {
    const length = total ? count / total * circumference : 0;
    const circle = `<circle cx="70" cy="70" r="${radius}" fill="none" stroke="${colors[grade] || '#819590'}" stroke-width="16" stroke-dasharray="${Math.max(0, length - (length ? 2 : 0))} ${circumference}" stroke-dashoffset="${-offset}"><title>${escapeHtml(gradeLabel(grade))}：${count}</title></circle>`;
    offset += length;
    return circle;
  }).join('');
  const list = ['I', 'II', 'III', 'IV'].map(grade => {
    const row = normalized.find(item => item[0] === grade) || [grade, 0];
    return `<div class="grade-row"><b class="tone-${gradeTone(grade)}">${grade} 级</b><span class="mini-track"><i class="tone-${gradeTone(grade)}" style="width:${total ? row[1] / total * 100 : 0}%"></i></span><b>${row[1]}</b></div>`;
  }).join('');
  return `<div class="grade-overview"><div class="donut-wrap"><svg viewBox="0 0 140 140" role="img" aria-label="四级健康分布"><circle cx="70" cy="70" r="${radius}" fill="none" stroke="#edf1ef" stroke-width="16"/>${circles}</svg><div class="donut-center"><strong>${total}</strong><span>设施总数</span></div></div><div class="grade-list">${list}</div></div>`;
}

function trendChart(rows) {
  const width = 680, height = 190, left = 35, right = 18, top = 17, bottom = 30;
  const values = rows.map(row => Number(row.count) || 0);
  const max = Math.max(1, ...values);
  const chartWidth = width - left - right, chartHeight = height - top - bottom;
  const point = (value, index) => [left + (rows.length <= 1 ? chartWidth / 2 : index * chartWidth / (rows.length - 1)), top + chartHeight - value / max * chartHeight];
  const points = values.map((value, index) => point(value, index));
  const line = points.map((p, index) => `${index ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const area = points.length ? `${line} L${points.at(-1)[0]},${top + chartHeight} L${points[0][0]},${top + chartHeight} Z` : '';
  const grid = [0, 1, 2, 3].map(index => { const y = top + chartHeight * index / 3; const value = Math.round(max * (3 - index) / 3); return `<line class="grid-line" x1="${left}" x2="${width - right}" y1="${y}" y2="${y}"/><text x="${left - 9}" y="${y + 3}" text-anchor="end">${value}</text>`; }).join('');
  const labelIndexes = unique(0, Math.floor((rows.length - 1) / 2), rows.length - 1).filter(index => index >= 0);
  const labels = labelIndexes.map(index => `<text x="${points[index][0]}" y="${height - 7}" text-anchor="middle">${escapeHtml(rows[index].date)}</text>`).join('');
  const dots = points.map((p, index) => `<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="#fff" stroke="#278f7f" stroke-width="2"><title>${escapeHtml(formatDate(rows[index].date))}：${values[index]} 次</title></circle>`).join('');
  return `<svg class="trend-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="巡检趋势"><defs><linearGradient id="trendGradient" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#4ba08d" stop-opacity=".24"/><stop offset="1" stop-color="#4ba08d" stop-opacity="0"/></linearGradient></defs>${grid}<path class="trend-area" d="${area}"/><path class="trend-line" d="${line}"/>${dots}${labels}</svg>`;
}

function renderDashboard(data) {
  const m = data.metrics || {};
  const grades = data.gradeDistribution || [];
  const streets = data.streetStats || [];
  const alerts = data.recentAlerts || [];
  const trend = data.inspectionTrend || [];
  const maxStreet = Math.max(1, ...streets.map(row => Number(row.facilities) || 0));
  const streetHtml = streets.length ? streets.map(row => {
    const total = Number(row.facilities) || 0, high = Number(row.highRisk) || 0;
    const riskWidth = total ? Math.min(100, high / total * 100) : 0;
    return `<div class="street-row"><div class="street-row-top"><span>${escapeHtml(row.name)}</span><small>${high} 项高风险 · ${row.openOrders} 项待办</small></div><div class="street-track"><i style="width:${total / maxStreet * 100}%"></i><i style="width:${riskWidth}%"></i></div></div>`;
  }).join('') : emptyState('暂无街道统计');
  const alertHtml = alerts.length ? alerts.map(row => `<a class="alert-item" href="#/facility/${encodeURIComponent(row.facilityId)}"><span class="alert-mark">${icon('alert')}</span><span class="alert-info"><strong>${escapeHtml(row.facilityName)}</strong><small>${escapeHtml(defectLabel(row.type))} · ${escapeHtml(formatDateTime(row.createdAt))}</small></span><span class="alert-meta">${gradeBadge(row.grade)}<small>${escapeHtml(row.status)}</small></span></a>`).join('') : emptyState('暂无近期预警');
  const actions = canInternal('government') ? `<button class="btn btn-secondary" type="button" data-action="export">${icon('download')}导出监管报表</button>` : '';
  return `${pageHead('健康总览', '汇聚设施、巡检、评估与处置数据，辅助开展分级监管。', actions)}
    <div class="metric-grid">
      ${metric('设施总数', m.facilities ?? 0, '项', '已纳入平台监管', 'building')}
      ${metric('楼栋数量', m.buildings ?? 0, '栋', '设施下属建筑台账', 'layers')}
      ${metric('累计巡检', m.inspections ?? 0, '次', '轻量化体检记录', 'clipboard')}
      ${metric('高风险设施', m.highRisk ?? 0, '项', '需优先复核与处置', 'alert', true)}
      ${metric('待复核评估', m.pendingReviews ?? 0, '项', '等待专家出具意见', 'shield')}
      ${metric('在办工单', m.activeWorkorders ?? 0, '项', '整改处置持续跟踪', 'workorder')}
      ${metric('公众报告', m.publicReports ?? 0, '条', '社会协同发现线索', 'public')}
      ${metric('闭环率', percentage(m.closureRate), '', '已销号工单占比', 'check')}
      ${metric('平均响应时长', decimal(m.avgResponseHours), '小时', '部门受理至响应', 'clock')}
      ${metric('响应及时率', percentage(m.responseCompliance), '', '按规则口径统计', 'activity')}
    </div>
    <div class="dashboard-grid">
      <section class="dashboard-hero"><div class="hero-copy"><span class="eyebrow">AI-ASSISTED ASSESSMENT</span><h2>让设施风险早发现、处置全过程可追溯</h2><p>融合巡检影像、结构构件与环境信息，形成“识别—评估—复核—响应—整改—复检”业务闭环。演示结果仅供辅助决策。</p><div class="hero-actions">${canInternal('pilot', 'street', 'government') ? `<a class="btn btn-sm" href="#/inspections">${icon('plus')}新建巡检</a>` : ''}${canViewPage('flight') ? `<a class="btn btn-sm" href="#/flight">${icon('drone')}飞行预演</a>` : ''}<a class="btn btn-sm" href="#/detections">查看识别结果 ${icon('arrow')}</a></div></div><div class="hero-art"><img src="../assets/civic-building.svg" alt="公共建筑健康巡检示意"></div></section>
      <section class="card">${cardHead('四级健康分布', '按设施当前风险等级统计', '<a class="text-link" href="#/facilities">设施台账 ' + icon('arrow') + '</a>')}${donutChart(grades)}</section>
      <section class="card">${cardHead('巡检趋势', '近期巡检任务完成趋势')}${trend.length ? `<div class="card-body">${trendChart(trend)}</div>` : emptyState('暂无趋势数据')}</section>
      <section class="card">${cardHead('街道风险分布', '设施规模与高风险设施对比')}<div class="street-list">${streetHtml}</div></section>
      <section class="card span-2">${cardHead('最近预警', '按预警产生时间展示', '<a class="text-link" href="#/detections">识别中心 ' + icon('arrow') + '</a>')}<div class="alert-list">${alertHtml}</div></section>
      <section class="card">${cardHead('快捷入口', '常用业务操作')}<div class="card-body"><div class="info-list"><a class="info-row" href="#/reviews"><span>专家复核工作台</span><strong>进入 ${icon('chevron')}</strong></a><a class="info-row" href="#/workorders"><span>整改工单跟踪</span><strong>进入 ${icon('chevron')}</strong></a>${canViewPage('public') ? `<a class="info-row" href="#/public"><span>公众线索处置</span><strong>进入 ${icon('chevron')}</strong></a>` : ''}${canViewPage('audit') ? `<a class="info-row" href="#/audit"><span>审计与监管报表</span><strong>进入 ${icon('chevron')}</strong></a>` : ''}</div></div></section>
    </div>`;
}

function renderUsers(rows) {
  const f = filters.users, query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.name} ${row.username} ${row.org} ${row.roleLabel}`.toLowerCase().includes(query)) && (!f.role || row.role === f.role) && (!f.active || (f.active === '1') === boolActive(row.active)));
  const body = filtered.map(row => `<tr><td><span class="cell-title"><strong>${escapeHtml(row.name)}</strong></span><span class="cell-sub mono">${escapeHtml(row.username)}</span></td><td>${escapeHtml(row.roleLabel || row.role)}<span class="cell-sub mono">${escapeHtml(row.role)}</span></td><td>${escapeHtml(row.org || '—')}<span class="cell-sub">${escapeHtml(row.expertise || '')}${row.regionName ? ` · 辖区：${escapeHtml(row.regionName)}` : ''}</span></td><td>${userStatus(row)}</td><td>${escapeHtml(formatDateTime(row.lastLoginAt))}<span class="cell-sub">${row.mustChangePassword ? '首次登录需改密' : '密码状态正常'}</span></td><td><div class="row-actions">${actionButton('user-edit', '编辑权限', row.id)}</div></td></tr>`).join('');
  return `${pageHead('用户与权限', '管理正式账号、角色范围与启用状态。', primaryButton('user-create', '新建用户', 'plus'))}
    ${filterToolbar(`${searchFilter('users', '姓名 / 用户名 / 单位', f.q)}${selectFilter('角色', 'role', f.role, ROLE_OPTIONS)}${selectFilter('账号状态', 'active', f.active, [['1', '启用'], ['0', '停用']])}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('账号列表', ['用户', '角色', '所属单位', '状态', '最近登录', '操作'], body, '角色变更与停用会立即失效目标账号会话')}`;
}

function renderMasterData(data) {
  const streets = data.streets || [], communities = data.communities || [], organizations = data.organizations || [], categories = data.categories || [];
  const f = filters.organizations, query = f.q.trim().toLowerCase();
  const orgRows = organizations.filter(row => (!query || `${row.name} ${row.contact} ${row.phone}`.toLowerCase().includes(query)) && (!f.type || row.type === f.type) && (!f.active || (f.active === '1') === boolActive(row.active)));
  const orgBody = orgRows.map(row => `<tr><td><strong>${escapeHtml(row.name)}</strong><span class="cell-sub mono">${escapeHtml(row.id)}</span></td><td>${escapeHtml(row.type)}</td><td>${escapeHtml(row.contact || '—')}<span class="cell-sub">${escapeHtml(row.phone || '—')}</span></td><td>${boolActive(row.active) ? badge('启用中', 'success') : badge('已停用', 'neutral')}</td><td>${canInternal('government') ? `<div class="row-actions">${actionButton('organization-edit', '编辑', row.id)}${actionButton('organization-toggle', boolActive(row.active) ? '停用' : '启用', row.id)}</div>` : '<span class="cell-sub">仅政府和管理员可维护</span>'}</td></tr>`).join('');
  const streetBody = streets.map(row => `<tr><td>${escapeHtml(row.name)}</td><td class="mono">${escapeHtml(row.id)}</td><td>${communities.filter(item => item.streetId === row.id).length}</td></tr>`).join('');
  return `${pageHead('主数据管理', '维护行政区划、设施分类与协作单位，为台账和工单提供基础选项。', `${canInternal('government') ? primaryButton('organization-create', '新建协作单位', 'plus') : ''}<button class="btn btn-secondary" type="button" data-action="facility-template">${icon('download')}设施导入模板</button>`)}
    <div class="metric-grid master-metric-grid">${metric('街道', streets.length, '个', '主数据行政区划', 'pin')}${metric('社区', communities.length, '个', '设施归属社区', 'home')}${metric('协作单位', organizations.filter(row => boolActive(row.active)).length, '家', '启用中的物业 / 施工单位等', 'building')}${metric('设施分类', categories.length, '类', '台账分类选项', 'layers')}</div>
    <section class="card table-card">${cardHead('协作单位', '工单转派仅可选择启用中的物业或施工单位')}<div class="table-toolbar">${filterToolbar(`${searchFilter('organizations', '单位 / 联系人 / 电话', f.q)}${selectFilter('单位类型', 'type', f.type, unique(...organizations.map(row => row.type)))}${selectFilter('状态', 'active', f.active, [['1', '启用'], ['0', '停用']])}`)}</div>${orgBody ? `<div class="table-scroll"><table><thead><tr><th>单位</th><th>类型</th><th>联系人</th><th>状态</th><th>操作</th></tr></thead><tbody>${orgBody}</tbody></table></div>` : emptyState('暂无协作单位')}</section>
    <div class="master-data-grid"><section class="card table-card">${cardHead('街道与社区', '来自主数据上下文')}${streetBody ? `<div class="table-scroll"><table><thead><tr><th>街道</th><th>街道 ID</th><th>社区数</th></tr></thead><tbody>${streetBody}</tbody></table></div>` : emptyState('暂无街道')}</section><section class="card">${cardHead('设施分类', '用于新增与 CSV 导入')}<div class="card-body"><div class="facility-tags">${categories.map(category => `<span class="tag">${escapeHtml(category)}</span>`).join('') || emptyState('暂无分类')}</div></div></section></div>`;
}

function renderReportsPage(data) {
  const snapshots = data.items || [];
  return `${pageHead('周期报告', '按日期范围生成服务端统计报告，保存版本快照，并打印或保存为 PDF。', primaryButton('periodic-report', '生成周期报告', 'file'))}
    <section class="card report-entry"><div class="report-entry-icon">${icon('file')}</div><div><h2>周期健康评估报告</h2><p>展示周期指标、设施清单与服务端生成的报告版本。报告内容完全来自接口，不在前端补造统计值。</p></div><button class="btn btn-primary" type="button" data-action="periodic-report">${icon('file')}选择周期并生成</button></section>
    <section class="card table-card"><div class="card-head"><div><h2>已保存报告快照</h2><p>快照保存后不可修改，可按报告编号和版本追溯。</p></div><button class="btn btn-secondary btn-sm" type="button" data-action="refresh-report-snapshots">刷新</button></div>${snapshots.length ? `<div class="table-scroll"><table><thead><tr><th>报告编号</th><th>类型 / 版本</th><th>设施 / 范围</th><th>保存时间</th><th>操作</th></tr></thead><tbody>${snapshots.map(row => `<tr><td class="mono">${escapeHtml(row.reportNo)}</td><td>${row.type === 'facility' ? '设施报告' : '周期报告'}<span class="cell-sub">V${escapeHtml(row.version)}</span></td><td>${escapeHtml(row.facilityName || row.facilityId || row.streetId || row.scopeId || '全域')}</td><td>${escapeHtml(formatDateTime(row.createdAt))}</td><td>${actionButton('view-report-snapshot', '查看', row.id)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('暂无报告快照', '生成报告后点击“保存报告快照”，即可在这里追溯历史版本。')}</section>
    <section class="card report-help"><h3>打印与保存 PDF</h3><p>生成报告后，在报告弹窗中选择“打印 / 保存 PDF”。浏览器打印窗口可将目标打印机选择为“另存为 PDF”。打印版会隐藏导航和操作按钮，仅保留报告正文。</p></section>`;
}

function renderFacilities(rows) {
  const f = filters.facilities;
  const categories = unique(...rows.map(row => row.category));
  const query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.name} ${row.address} ${row.streetName} ${row.communityName} ${row.manager}`.toLowerCase().includes(query)) && (!f.category || row.category === f.category) && (!f.grade || gradeKey(row.riskGrade) === f.grade));
  const cards = filtered.map(row => `<article class="card facility-card"><a class="facility-art" href="#/facility/${encodeURIComponent(row.id)}"><img src="${facilityArtwork(row.category)}" alt="${escapeHtml(row.category || '设施')}示意图" loading="lazy">${gradeBadge(row.riskGrade).replace('class="badge', 'class="badge facility-grade')}</a><div class="facility-body"><h3><a href="#/facility/${encodeURIComponent(row.id)}">${escapeHtml(row.name)}</a></h3><div class="facility-address">${icon('pin')}<span>${escapeHtml(row.address)}</span></div><div class="facility-tags"><span class="tag">${escapeHtml(row.category)}</span><span class="tag">${escapeHtml(row.streetName)}</span><span class="tag">${escapeHtml(row.communityName)}</span></div><div class="facility-foot"><span>管理人 <strong>${escapeHtml(row.manager || '未登记')}</strong></span><span>楼栋 <strong>${row.buildingCount ?? 0}</strong> · 建成年份 <strong>${escapeHtml(row.builtYear || '—')}</strong></span></div></div></article>`).join('');
  const actions = `${canInternal('government', 'street') ? primaryButton('new-facility', '新增设施', 'plus') : ''}${canInternal('government') ? `<button class="btn btn-secondary" type="button" data-action="facility-import">${icon('file')}CSV 导入</button>` : ''}<button class="btn btn-secondary" type="button" data-action="facility-template">${icon('download')}下载模板</button><button class="btn btn-secondary" type="button" data-action="facility-export">${icon('download')}导出台账</button>${canViewPage('master-data') ? '<a class="btn btn-secondary" href="#/master-data">主数据管理</a>' : ''}`;
  return `${pageHead('设施台账', '查询设施基础信息、风险等级与健康评估状态。', actions)}
    ${filterToolbar(`${searchFilter('facilities', '设施名称 / 地址 / 管理人', f.q)}${selectFilter('设施类型', 'category', f.category, categories)}${selectFilter('风险等级', 'grade', f.grade, unique('I', 'II', 'III', 'IV', ...rows.map(row => gradeKey(row.riskGrade))))}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置筛选</button>`)}
    ${filtered.length ? `<div class="facility-grid">${cards}</div>` : emptyState('暂无设施', '没有符合当前筛选条件的设施，请调整关键词或重置筛选。')}`;
}

function renderAssessmentReference(type) {
  const reference = getDefectReference(type);
  if (!reference) return '';
  const label = DEFECT_LABELS[type] || '缺陷';
  return `<figure class="assessment-reference"><button class="assessment-reference-open" type="button" data-action="open-defect-photo" data-defect-type="${escapeHtml(type)}" aria-label="放大查看${escapeHtml(label)}真实参考照片"><img src="${escapeHtml(reference.image)}" alt="${escapeHtml(defectReferenceAlt(reference, label))}" loading="lazy"></button><figcaption><strong>${escapeHtml(reference.photoTitle)}</strong><span>真实参考照片 · 非本设施实拍 · 非检测证据</span><small>${escapeHtml(defectReferenceAttribution(reference))}</small></figcaption></figure>`;
}

function openDefectPhoto(type, trigger) {
  const reference = getDefectReference(type);
  if (!reference) return;
  const label = DEFECT_LABELS[type] || '缺陷';
  openModal({
    title: `${label} · 真实参考照片`,
    wide: true,
    returnFocus: trigger,
    content: `<figure class="assessment-photo-dialog">${defectPhotoViewerMarkup()}<figcaption><strong>${escapeHtml(reference.photoTitle)}</strong><span>真实研究照片 · 非本设施实拍 · 非检测证据</span><small>${escapeHtml(defectReferenceAttribution(reference))}</small></figcaption></figure><p class="photo-reference-note">放大仅展示原始照片已有像素，不生成新的检测证据；评估等级与置信度仍以模拟记录为准。</p>`,
    onOpen(modal) {
      const image = modal.querySelector('[data-photo-zoom-image]');
      image.src = reference.image;
      image.alt = defectReferenceAlt(reference, label);
      const zoom = createDefectPhotoZoom(modal);
      return () => zoom.destroy();
    }
  });
}

function renderFacility(data, id) {
  const facility = data.facility || {};
  const buildings = data.buildings || [], components = data.components || [], inspections = data.recentInspections || [], assessments = data.assessments || [], orders = data.workorders || [], changes = data.changes || [];
  const buildingRows = buildings.map(row => `<tr><td><span class="cell-title"><strong>${escapeHtml(row.name)}</strong></span><span class="cell-sub mono">${escapeHtml(row.id)}</span></td><td>${escapeHtml(row.floors ?? '—')} 层</td><td>${escapeHtml(row.height ?? '—')} m</td><td>${escapeHtml(row.area ?? '—')} ㎡</td><td>${escapeHtml(row.structure)}</td><td>${escapeHtml(row.wallMaterial)}</td><td>${escapeHtml(row.roofType)}</td><td>${escapeHtml(row.builtYear)}</td>${canInternal('government', 'street') ? `<td><div class="row-actions">${actionButton('building-edit', '编辑', row.id)}</div></td>` : ''}</tr>`).join('');
  const changeRows = changes.map(row => {
    const before = parseMaybeJson(row.beforeJson), after = parseMaybeJson(row.afterJson);
    const keys = unique(...Object.keys(before || {}), ...Object.keys(after || {}));
    const details = keys.filter(key => before?.[key] !== after?.[key]).map(key => `${REPORT_FIELD_LABELS[key] || key}: ${text(before?.[key])} → ${text(after?.[key])}`).join('；');
    return `<tr><td>${escapeHtml(row.action || '变更')}</td><td>${escapeHtml(row.userName || '—')}</td><td>${escapeHtml(formatDateTime(row.createdAt))}</td><td>${escapeHtml(details || '未返回字段差异')}</td></tr>`;
  }).join('');
  const inspectionRows = inspections.map(row => `<tr><td><span class="mono">${escapeHtml(row.taskNo || row.id)}</span></td><td>${escapeHtml(row.componentName || row.buildingName)}</td><td>${escapeHtml(row.scope)}</td><td>${escapeHtml(formatDateTime(row.plannedAt))}</td><td>${escapeHtml(row.assignee)}</td><td>${badge(row.status)}</td><td>${canInternal('pilot', 'street', 'government') && ['待分析', '分析中'].includes(row.status) ? actionButton('analyze', '轻量分析', row.id) : '<span class="cell-sub">无待执行分析</span>'}</td></tr>`).join('');
  const assessmentHtml = assessments.length ? assessments.map(row => `<div class="assessment-item"><div class="assessment-top"><strong>${escapeHtml(defectLabel(row.type))}</strong><span>${badge(row.status)}</span><small>${escapeHtml(formatDateTime(row.createdAt))}</small></div><div class="assessment-rec"><span>AI ${escapeHtml(gradeLabel(row.aiGrade))}${row.expertGrade ? ` · 专家 ${escapeHtml(gradeLabel(row.expertGrade))}` : ''}</span><span>${escapeHtml(text(row.recommendation) || '暂无处置建议')}</span></div>${renderAssessmentReference(row.type)}</div>`).join('') : emptyState('暂无评估记录');
  const orderRows = orders.map(row => `<tr><td class="mono">${escapeHtml(row.orderNo || row.id)}</td><td>${escapeHtml(defectLabel(row.type))}</td><td>${gradeBadge(row.grade)}</td><td>${escapeHtml(row.unit)}</td><td>${escapeHtml(formatDate(row.dueAt))}</td><td>${badge(row.status)}</td><td>${actionButton('workorder-detail', '详情', row.id)}</td></tr>`).join('');
  return `${pageHead(facility.name || '设施详情', '设施档案、构件清单、健康评估与处置记录。', `<a class="btn btn-secondary" href="#/facilities">${icon('arrow')}返回台账</a>${canViewPage('reports') ? actionButton('facility-report', '设施报告', facility.id || id, `data-facility-id="${escapeHtml(facility.id || id)}"`) : ''}${actionButton('facility-attachments', '证据附件', facility.id || id)}${canViewPage('flight') ? `<a class="btn btn-secondary" href="#/flight/${encodeURIComponent(facility.id || id)}">${icon('drone')}飞行预演</a>` : ''}${canInternal('pilot', 'street', 'government') ? primaryButton('new-inspection', '发起巡检', 'clipboard', `data-id="${escapeHtml(facility.id || id)}"`) : ''}${canInternal('pilot', 'street', 'community', 'government', 'expert') ? actionButton('facility-model', '参数化模型', facility.id || id) : ''}${canInternal('government', 'street') ? actionButton('facility-edit', '编辑档案', facility.id || id) : ''}`)}
    <section class="detail-hero"><div class="detail-copy"><span class="eyebrow">FACILITY PROFILE · ${escapeHtml(facility.id || id)}</span><h1>${escapeHtml(facility.name)}</h1><p>${escapeHtml(facility.address)}</p><div class="detail-meta">${gradeBadge(facility.riskGrade)}<span class="tag">${escapeHtml(facility.category)}</span><span class="tag">${escapeHtml(facility.streetName)}</span><span class="tag">${escapeHtml(facility.communityName)}</span></div><div class="detail-facts"><div class="fact"><small>结构类型</small><strong>${escapeHtml(facility.structure || '—')}</strong></div><div class="fact"><small>建成年份</small><strong>${escapeHtml(facility.builtYear || '—')}</strong></div><div class="fact"><small>设施管理人</small><strong>${escapeHtml(facility.manager || '—')}</strong></div><div class="fact"><small>楼栋数量</small><strong>${facility.buildingCount ?? buildings.length} 栋</strong></div><div class="fact"><small>最新健康等级</small><strong>${escapeHtml(gradeLabel(facility.latestGrade))}</strong></div><div class="fact"><small>地理坐标</small><strong>${escapeHtml(facility.longitude ?? '—')}, ${escapeHtml(facility.latitude ?? '—')}</strong></div></div></div><div class="detail-art"><img src="${facilityArtwork(facility.category)}" alt="设施健康巡检示意图"></div></section>
    <div class="detail-grid"><div>
      <section class="card table-card" style="margin-bottom:18px">${cardHead('建筑清单', `${buildings.length} 栋建筑`, canInternal('government', 'street') ? actionButton('building-create', '新增建筑', facility.id || id) : '')}${buildings.length ? `<div class="table-scroll"><table><thead><tr><th>建筑名称</th><th>层数</th><th>高度</th><th>面积</th><th>结构</th><th>墙体材料</th><th>屋面类型</th><th>建成年份</th>${canInternal('government', 'street') ? '<th>操作</th>' : ''}</tr></thead><tbody>${buildingRows}</tbody></table></div>` : emptyState('暂无建筑')}</section>
      <section class="card table-card" style="margin-bottom:18px">${cardHead('近期巡检', '查看任务并触发轻量化分析')}${inspections.length ? `<div class="table-scroll"><table><thead><tr><th>任务编号</th><th>构件 / 建筑</th><th>范围</th><th>计划时间</th><th>负责人</th><th>状态</th><th>操作</th></tr></thead><tbody>${inspectionRows}</tbody></table></div>` : emptyState('暂无巡检记录')}</section>
      <section class="card table-card">${cardHead('关联工单', '整改处置跟踪')}${orders.length ? `<div class="table-scroll"><table><thead><tr><th>工单编号</th><th>缺陷类型</th><th>等级</th><th>处置单位</th><th>截止日期</th><th>状态</th><th>操作</th></tr></thead><tbody>${orderRows}</tbody></table></div>` : emptyState('暂无关联工单')}</section>
    </div><aside>
      <section class="card" style="margin-bottom:18px">${cardHead('构件清单', `${components.length} 个登记构件`, canInternal('government', 'street') ? actionButton('component-create', '新增构件', facility.id || id) : '')}<div class="card-body"><div class="component-grid">${components.length ? components.map(row => `<div class="component-item">${icon('layers')}<div><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(row.buildingName)} · ${escapeHtml(row.type)} · ${escapeHtml(IMPORTANCE_LABELS[row.importance] || row.importance || '未标注')}</small><small>${escapeHtml(row.location)}</small>${canInternal('government', 'street') ? `<div class="row-actions">${actionButton('component-edit', '编辑构件', row.id)}</div>` : ''}</div></div>`).join('') : emptyState('暂无构件')}</div></div></section>
      <section class="card">${cardHead('健康评估', 'AI 建议、专家意见与真实参考照片')}<div class="card-body">${assessmentHtml}</div></section>
    </aside></div>
    <section class="card report-help"><h3>证据链</h3><p>现场照片与 PDF 按设施归档，下载和封存时均执行 SHA-256 完整性校验；封存后数据库禁止修改或删除。</p><button class="btn btn-secondary" type="button" data-action="facility-attachments" data-id="${escapeHtml(facility.id || id)}">${icon('file')}管理证据附件</button></section>
    <section class="card table-card change-card">${cardHead('设施变更记录', '设施档案的服务端审计变更')}${changeRows ? `<div class="table-scroll"><table><thead><tr><th>动作</th><th>操作人</th><th>时间</th><th>字段变化</th></tr></thead><tbody>${changeRows}</tbody></table></div>` : emptyState('暂无变更记录', '修改设施档案后会在这里留下字段差异。')}</section>`;
}

function renderInspections(rows) {
  const f = filters.inspections, query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.taskNo} ${row.facilityName} ${row.buildingName} ${row.componentName} ${row.assignee}`.toLowerCase().includes(query)) && (!f.status || row.status === f.status));
  const body = filtered.map(row => `<tr><td><strong class="mono">${escapeHtml(row.taskNo || row.id)}</strong><span class="cell-sub">${escapeHtml(row.externalTaskNo || '无外部任务号')}</span></td><td><span class="cell-title"><strong>${escapeHtml(row.facilityName)}</strong></span><span class="cell-sub">${escapeHtml(row.buildingName)} · ${escapeHtml(row.componentName)}</span></td><td>${escapeHtml(row.scope)}<span class="cell-sub">${escapeHtml(listText(row.sensors))}</span></td><td>${escapeHtml(formatDateTime(row.plannedAt))}</td><td>${escapeHtml(row.assignee)}</td><td>${badge(row.status)}</td><td><div class="confidence"><span class="progress"><i style="width:${Math.max(0, Math.min(100, Number(row.progress) || 0))}%"></i></span><strong>${Math.round(Number(row.progress) || 0)}%</strong></div></td><td><div class="row-actions">${canInternal('pilot', 'street', 'government') && nextStatuses('inspection', row.status).length ? actionButton('inspection-status', '更新状态', row.id) : ''}${canInternal('pilot', 'street', 'government') && ['待分析', '分析中'].includes(row.status) ? actionButton('analyze', '轻量分析', row.id) : ''}</div></td></tr>`).join('');
  return `${pageHead('巡检任务', '制定轻量化体检任务，跟踪执行进度并生成缺陷分析。', canInternal('pilot', 'street', 'government') ? primaryButton('new-inspection', '新建巡检任务', 'plus') : '')}
    ${filterToolbar(`${searchFilter('inspections', '任务编号 / 设施 / 负责人', f.q)}${selectFilter('任务状态', 'status', f.status, statusOptions(rows, 'status', f.status))}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('任务列表', ['任务编号', '设施 / 构件', '巡检范围', '计划时间', '负责人', '状态', '进度', '操作'], body, '任务执行与 AI 分析入口')}`;
}

function bboxPreview(row) {
  const box = row.bbox || {};
  const x = Math.max(5, Math.min(75, Number(box.x) || 25)), y = Math.max(5, Math.min(65, Number(box.y) || 18));
  const width = Math.max(10, Math.min(90 - x, Number(box.width) || 22)), height = Math.max(8, Math.min(55 - y, Number(box.height) || 15));
  return `<span class="detection-thumb" aria-label="缺陷定位框示意"><span class="detection-box" style="left:${x / 2}px;top:${y / 2}px;width:${width / 2}px;height:${height / 2}px"></span></span>`;
}
function renderDetections(rows) {
  const f = filters.detections, query = f.q.trim().toLowerCase();
  const gradeOf = row => gradeKey(row.assessment?.expertGrade || row.assessment?.aiGrade || '');
  const filtered = rows.filter(row => (!query || `${row.facilityName} ${row.buildingName} ${row.componentName} ${row.type} ${row.subtype}`.toLowerCase().includes(query)) && (!f.reviewStatus || row.reviewStatus === f.reviewStatus) && (!f.grade || gradeOf(row) === f.grade));
  const body = filtered.map(row => {
    const geometry = row.geometry || {}, assessment = row.assessment;
    return `<tr><td>${bboxPreview(row)}</td><td><span class="cell-title"><strong>${escapeHtml(row.facilityName)}</strong></span><span class="cell-sub">${escapeHtml(row.buildingName)} · ${escapeHtml(row.componentName)}</span></td><td><strong>${escapeHtml(defectLabel(row.type))}</strong><span class="cell-sub">${escapeHtml(row.subtype)}</span></td><td>${escapeHtml([geometry.length, geometry.width].filter(v => v !== undefined && v !== null).map(measurement).join(' × '))} ${escapeHtml(geometry.unit || '')}<span class="cell-sub">${escapeHtml(geometry.severity)}</span></td><td><div class="confidence"><span class="progress"><i style="width:${confidenceValue(row.confidence)}%"></i></span><strong>${confidenceValue(row.confidence)}%</strong></div><span class="cell-sub">${escapeHtml(row.modelVersion)}</span></td><td>${assessment ? `<span class="cell-title">${gradeBadge(assessment.expertGrade || assessment.aiGrade)}</span><span class="cell-sub">${escapeHtml(assessment.status)}</span>` : '<span class="tag">待生成评估</span>'}</td><td>${badge(row.reviewStatus || '待复核')}</td><td><div class="row-actions">${canInternal('government', 'expert', 'street') ? `${!assessment || assessment.status === '待重新评估' ? actionButton('create-assessment', assessment ? '重新评估' : '生成评估', row.id) : ''}${actionButton('review-detection', '人工复核', row.id)}${canInternal('expert', 'government', 'street') ? actionButton('calibrate-detection', '尺寸标定', row.id) : ''}` : ''}</div></td></tr>`;
  }).join('');
  return `${pageHead('AI 缺陷识别', '查看识别结果、几何量与置信度，并进行人工复核。', `<span class="tag">AI 结果需专家复核</span>`)}
    ${filterToolbar(`${searchFilter('detections', '设施 / 构件 / 缺陷类型', f.q)}${selectFilter('复核状态', 'reviewStatus', f.reviewStatus, statusOptions(rows, 'reviewStatus', f.reviewStatus))}${selectFilter('健康等级', 'grade', f.grade, ['I', 'II', 'III', 'IV'])}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('识别记录', ['定位', '设施 / 构件', '缺陷类型', '几何量', '模型置信度', '评估等级', '复核状态', '操作'], body, '模型版本与定位框来自接口记录')}`;
}

function renderReviews(rows) {
  const f = filters.reviews, query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.id} ${row.assessmentId} ${row.facilityName} ${row.type} ${row.expertName}`.toLowerCase().includes(query)) && (!f.status || row.status === f.status));
  const body = filtered.map(row => `<tr><td><strong class="mono">${escapeHtml(row.id)}</strong><span class="cell-sub">评估 ${escapeHtml(row.assessmentId)}</span></td><td><strong>${escapeHtml(row.facilityName)}</strong><span class="cell-sub">${escapeHtml(defectLabel(row.type))}</span></td><td>${gradeBadge(row.aiGrade)}<span class="cell-sub">${row.expertGrade ? `专家 ${escapeHtml(row.expertGrade)}` : '暂无专家定级'}</span></td><td>${escapeHtml(row.expertName)}<span class="cell-sub">${escapeHtml(row.expertId)}</span></td><td>${badge(row.status)}</td><td>${escapeHtml(formatDateTime(row.dueAt))}<span class="cell-sub">派单 ${escapeHtml(formatDateTime(row.assignedAt))}</span></td><td>${escapeHtml(row.conclusion || '—')}<span class="cell-sub">${escapeHtml(row.completedAt ? formatDateTime(row.completedAt) : '尚未完成')}</span></td><td>${canInternal('expert', 'government', 'street') && nextStatuses('review', row.status).length ? actionButton('update-review', row.status === '待接单' ? '接单处理' : '复核处理', row.id) : ''}</td></tr>`).join('');
  return `${pageHead('专家复核', '对 III / IV 级评估开展专业复核，记录结论与专家定级。', `<span class="tag">规则待专家评审</span>`)}
    ${filterToolbar(`${searchFilter('reviews', '设施 / 评估编号 / 专家', f.q)}${selectFilter('复核状态', 'status', f.status, ['待分配', '待接单', '复核中', '已完成', '退回补充', ...statusOptions(rows, 'status', f.status)])}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('复核任务', ['复核编号', '设施 / 类型', 'AI / 专家等级', '专家', '状态', '时限', '结论', '操作'], body)}`;
}

function renderResponses(rows) {
  const f = filters.responses, query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.facilityName} ${row.type} ${row.department} ${row.owner}`.toLowerCase().includes(query)) && (!f.status || row.status === f.status));
  const body = filtered.map(row => `<tr><td><strong class="mono">${escapeHtml(row.id)}</strong><span class="cell-sub">评估 ${escapeHtml(row.assessmentId)}</span></td><td><strong>${escapeHtml(row.facilityName)}</strong><span class="cell-sub">${escapeHtml(defectLabel(row.type))}</span></td><td>${gradeBadge(row.grade)}</td><td>${escapeHtml(row.department)}<span class="cell-sub">${escapeHtml(row.owner)}</span></td><td>${escapeHtml(formatDateTime(row.dueAt))}<span class="cell-sub">接收 ${escapeHtml(formatDateTime(row.receivedAt))}</span></td><td>${badge(row.status)}</td><td>${escapeHtml(row.responseHours ?? '—')} 小时<span class="cell-sub">响应 ${escapeHtml(formatDateTime(row.respondedAt))}</span></td><td>${escapeHtml(row.action || '尚未填写处置说明')}</td><td>${canInternal('government', 'street') && nextStatuses('response', row.status).length ? actionButton('update-response', '响应处置', row.id) : ''}</td></tr>`).join('');
  return `${pageHead('部门响应', '跟踪风险告知后的部门响应与处置说明。')}
    ${filterToolbar(`${searchFilter('responses', '设施 / 部门 / 负责人', f.q)}${selectFilter('响应状态', 'status', f.status, ['待响应', '已响应', '处置中', '已完成', ...statusOptions(rows, 'status', f.status)])}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('响应台账', ['响应编号', '设施 / 类型', '等级', '责任部门', '时限', '状态', '响应时长', '处置说明', '操作'], body)}`;
}

function workorderEvents(row) {
  const events = row.events || [];
  return events.length ? `<div class="timeline">${events.map(event => `<div class="timeline-item"><span class="timeline-dot">${icon('check')}</span><div class="timeline-content"><strong>${escapeHtml(event.status)}</strong><small>${escapeHtml(event.operator)} · ${escapeHtml(formatDateTime(event.createdAt))}</small><p>${escapeHtml(event.note || '无补充说明')}</p></div></div>`).join('')}</div>` : emptyState('暂无流转记录');
}
function renderWorkorders(rows) {
  const f = filters.workorders, query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.orderNo} ${row.facilityName} ${row.buildingName} ${row.type} ${row.unit} ${row.owner}`.toLowerCase().includes(query)) && (!f.status || row.status === f.status) && (!f.source || sourceLabel(row) === f.source) && (!f.overdue || (f.overdue === '1') === (Number(row.overdue) === 1 || row.status === '超时')));
  const body = filtered.map(row => `<tr><td><strong class="mono">${escapeHtml(row.orderNo || row.id)}</strong><span class="cell-sub">${row.publicReportId ? `公众线索 ${escapeHtml(row.publicReportId)}` : `检测 ${escapeHtml(row.detectionId)}`}</span></td><td><strong>${escapeHtml(row.facilityName)}</strong><span class="cell-sub">${escapeHtml(row.buildingName)} · ${escapeHtml(defectLabel(row.type))}</span></td><td>${gradeBadge(row.grade)}</td><td><span class="tag">${escapeHtml(sourceLabel(row))}</span>${overdueBadge(row)}</td><td>${escapeHtml(row.unit)}<span class="cell-sub">${escapeHtml(row.owner)}</span></td><td>${escapeHtml(formatDateTime(row.dueAt))}</td><td>${badge(row.status)}</td><td>${escapeHtml(row.requirement)}</td><td>${escapeHtml(formatDateTime(row.updatedAt))}</td><td><div class="row-actions">${actionButton('workorder-detail', '详情', row.id)}${canInternal('government', 'street') && !['已销号', '已取消'].includes(row.status) ? actionButton('workorder-assign', '转派', row.id) : ''}${canInternal('acceptance', 'street', 'government') && row.status === '待复检' ? actionButton('acceptance', '提交复检', row.id) : ''}${canInternal('repair', 'property', 'street', 'government') && nextStatuses('workorder', row.status).length ? actionButton('workorder-update', '流转', row.id) : ''}</div></td></tr>`).join('');
  return `${pageHead('整改工单', '覆盖派单、接单、整改、复检与销号全过程。', canInternal('government', 'street', 'property') ? primaryButton('new-workorder', '新建工单', 'plus') : '')}
    ${filterToolbar(`${searchFilter('workorders', '工单号 / 设施 / 单位', f.q)}${selectFilter('工单状态', 'status', f.status, ['待派单', '待接单', '处理中', '待复检', '整改不通过', '已销号', '已取消', '超时', ...statusOptions(rows, 'status', f.status)])}${selectFilter('来源', 'source', f.source, ['健康评估', '公众线索'])}${selectFilter('时限', 'overdue', f.overdue, [['1', '已超时'], ['0', '正常']])}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('工单列表', ['工单编号', '设施 / 缺陷', '等级', '来源 / 时限', '处置单位', '截止时间', '状态', '整改要求', '最近更新', '操作'], body)}`;
}

function renderPublic(rows) {
  const f = filters.public, query = f.q.trim().toLowerCase();
  const filtered = rows.filter(row => (!query || `${row.code} ${row.type} ${row.description} ${row.location}`.toLowerCase().includes(query)) && (!f.status || row.status === f.status));
  const body = filtered.map(row => `<tr><td><strong class="mono">${escapeHtml(row.code || row.id)}</strong><span class="cell-sub">${escapeHtml(formatDateTime(row.createdAt))}</span></td><td><strong>${escapeHtml(defectLabel(row.type))}</strong><span class="cell-sub">${escapeHtml(row.location)} · ${escapeHtml(row.description)}</span></td><td>${badge(row.status)}${row.workorderId ? `<span class="cell-sub">工单 ${escapeHtml(row.workorderId)}</span>` : ''}</td><td>${escapeHtml(ratioPercent(row.confidence))}<span class="cell-sub">质量分 ${escapeHtml(ratioPercent(row.qualityScore))}</span></td><td>${escapeHtml(row.feedback || '尚未反馈')}</td><td><div class="row-actions">${actionButton('public-detail', '查看线索', row.id)}${canInternal('government', 'street', 'community', 'expert') && nextStatuses('publicReport', row.status).length ? actionButton('public-update', '处理线索', row.id) : ''}${canInternal('government', 'street', 'expert') && row.status === '已确认' && !row.workorderId ? actionButton('public-convert', '转为工单', row.id) : ''}</div></td></tr>`).join('');
  return `${pageHead('公众线索', '汇集市民提交的设施隐患线索，开展核查与反馈。', `<a class="btn btn-secondary" href="../citizen/index.html" target="_blank" rel="noopener">${icon('external')}打开公众端</a>`)}
    ${filterToolbar(`${searchFilter('public', '报告编号 / 类型 / 位置', f.q)}${selectFilter('线索状态', 'status', f.status, statusOptions(rows, 'status', f.status))}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('线索台账', ['报告编号', '线索类型', '位置与描述', '状态', '识别质量', '反馈', '操作'], body, '公众端仅反馈进度，不公开内部缺陷与专家意见')}`;
}

function renderAudit(rows) {
  const f = filters.audit, query = f.q.trim().toLowerCase();
  const actions = unique(...rows.map(row => row.action));
  const filtered = rows.filter(row => (!query || `${row.userName} ${row.action} ${row.objectType} ${row.objectId} ${row.summary}`.toLowerCase().includes(query)) && (!f.action || row.action === f.action));
  const body = filtered.map(row => `<tr><td class="mono">${escapeHtml(row.id)}</td><td>${escapeHtml(row.userName)}</td><td>${escapeHtml(row.action)}</td><td>${escapeHtml(row.objectType)}<span class="cell-sub mono">${escapeHtml(row.objectId)}</span></td><td>${escapeHtml(row.summary)}</td><td>${escapeHtml(formatDateTime(row.createdAt))}</td></tr>`).join('');
  return `${pageHead('审计日志', '记录关键业务操作，支持监管报表导出与追溯。', `<button class="btn btn-primary" type="button" data-action="export">${icon('download')}导出监管报表</button>`)}
    ${filterToolbar(`${searchFilter('audit', '用户 / 对象 / 操作摘要', f.q)}${selectFilter('操作类型', 'action', f.action, actions)}<span class="filter-spacer"></span><button class="btn btn-secondary" type="button" data-action="clear-filters">${icon('refresh')}重置</button>`)}
    ${tableCard('操作记录', ['日志编号', '操作人', '动作', '对象', '操作摘要', '发生时间'], body, '日志数据由服务端记录')}`;
}

async function openFacilityForm(facility = null) {
  await loadMasterData(true);
  const editing = Boolean(facility), id = facility?.id || '';
  const streetId = facility?.streetId || facility?.street_id || (session?.role === 'street' ? session.regionId : '');
  const communityId = facility?.communityId || facility?.community_id || '';
  const streetOptions = [['', '请选择街道'], ...masterData.streets
    .filter(row => session?.role !== 'street' || row.id === streetId)
    .map(row => [row.id, row.name])];
  const communities = masterData.communities.filter(row => !streetId || row.streetId === streetId);
  openModal({
    title: editing ? '编辑设施档案' : '新增设施', wide: true,
    content: `<form id="facility-form" data-form="${editing ? 'facility-edit' : 'facility-create'}" data-id="${escapeHtml(id)}"><div class="form-grid">
      ${formField({ label: '设施名称', name: 'name', required: true, value: facility?.name, placeholder: '请输入设施名称' })}
      ${formField({ label: '设施类型', name: 'category', required: true, value: facility?.category, options: selectedOptions(unique(...masterData.categories, facility?.category).map(value => [value, value]), facility?.category) })}
      ${formField({ label: '详细地址', name: 'address', required: true, value: facility?.address, placeholder: '请输入街道、门牌等地址' })}
      ${formField({ label: '管理人', name: 'manager', required: true, value: facility?.manager, placeholder: '姓名或管理单位' })}
      ${formField({ label: '街道', name: 'streetId', required: true, value: streetId, options: streetOptions })}
      ${formField({ label: '社区', name: 'communityId', required: true, value: communityId, options: [['', '请选择社区'], ...communities.map(row => [row.id, row.name])] })}
      ${formField({ label: '建成年份', name: 'builtYear', type: 'number', min: 1800, max: 2200, value: facility?.builtYear || facility?.built_year, placeholder: '如 2010' })}
      ${formField({ label: '结构类型', name: 'structure', value: facility?.structure, placeholder: '如：钢筋混凝土结构' })}
      ${formField({ label: '经度', name: 'longitude', type: 'number', step: 'any', value: facility?.longitude, placeholder: '如 120.16' })}
      ${formField({ label: '纬度', name: 'latitude', type: 'number', step: 'any', value: facility?.latitude, placeholder: '如 30.27' })}
      ${editing ? formField({ label: '设施状态', name: 'status', required: true, value: facility?.status || '在用', options: ['在用', '停用', '归档'] }) : ''}
      ${editing ? formField({ label: '外部编号', name: 'externalCode', value: facility?.externalCode || facility?.external_code, placeholder: '可选' }) : ''}
    </div><p class="form-tip">${icon('info')}${editing ? '保存后会记录设施档案字段变更；街道与社区归属不可在档案编辑中修改。' : '新增设施后，可在设施详情中继续维护建筑与构件。'}</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="facility-form">${icon('check')}保存设施</button>`,
    onOpen(modal) {
      const street = modal.querySelector('[name="streetId"]'), community = modal.querySelector('[name="communityId"]');
      if (editing) { street.disabled = true; community.disabled = true; return; }
      street.addEventListener('change', () => {
        const options = masterData.communities.filter(row => row.streetId === street.value);
        community.innerHTML = `<option value="">请选择社区</option>${options.map(row => `<option value="${escapeHtml(row.id)}">${escapeHtml(row.name)}</option>`).join('')}`;
      });
    }
  });
}

function openFacilityImport() {
  openModal({
    title: 'CSV 导入设施台账', wide: true,
    content: `<form id="facility-import-form" data-form="facility-import"><div class="form-grid">
      <label class="field field-full"><span>选择 CSV 文件</span><input name="csv" type="file" accept=".csv,text/csv" required><small>请使用平台模板，UTF-8 编码，单次最多 500 条、文件不超过 2MB。</small></label>
    </div><p class="form-tip">${icon('info')}导入前请核对街道 ID、社区 ID 与管理单位。系统会先校验全部记录，再一次性写入。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="facility-import-form">${icon('file')}开始导入</button>`
  });
}

function attachmentRows(items) {
  if (!items.length) return emptyState('暂无证据附件', '上传现场照片或 PDF 后，可下载核验并封存。');
  return `<div class="table-scroll"><table><thead><tr><th>文件</th><th>类别</th><th>完整性</th><th>封存状态</th><th>操作</th></tr></thead><tbody>${items.map(row => `<tr><td><strong>${escapeHtml(row.fileName)}</strong><span class="cell-sub mono">${escapeHtml(row.sha256.slice(0, 16))}… · ${(Number(row.size) / 1024).toFixed(1)} KB</span></td><td>${escapeHtml(row.category)}</td><td><span class="tag">SHA-256</span></td><td>${row.immutable ? badge('已封存', 'success') : badge('未封存', 'warning')}<span class="cell-sub">${escapeHtml(formatDateTime(row.sealedAt))}</span></td><td><div class="row-actions"><a class="btn btn-sm" href="/api/attachments/${encodeURIComponent(row.id)}/download">下载</a>${!row.immutable && canInternal('street', 'community', 'government') ? actionButton('attachment-seal', '封存', row.id) : ''}</div></td></tr>`).join('')}</tbody></table></div>`;
}
async function openFacilityAttachments(facilityId, trigger) {
  const data = await api(`/api/attachments?entityType=facility&entityId=${encodeURIComponent(facilityId)}`);
  openModal({
    title: '设施证据附件', wide: true, returnFocus: trigger,
    content: `<form id="attachment-upload-form" class="attachment-upload"><div class="form-grid">
      <label class="field"><span>证据类别</span><input name="category" value="现场照片" required maxlength="40"></label>
      <label class="field"><span>选择图片或 PDF</span><input name="file" type="file" accept="image/jpeg,image/png,application/pdf" required><small>JPEG、PNG 或 PDF，最大 10MB；相同文件自动去重。</small></label>
    </div><p class="form-error" data-upload-error role="alert"></p><button class="btn btn-primary" type="submit">${icon('file')}上传证据</button></form><div class="attachment-list" data-attachment-list>${attachmentRows(data.items || [])}</div>`,
    footer: '<button class="btn btn-secondary" type="button" data-close-modal>关闭</button>',
    onOpen(modal) {
      modal.querySelector('#attachment-upload-form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget, file = form.elements.file.files[0], error = form.querySelector('[data-upload-error]');
        error.textContent = '';
        if (!file) return;
        if (file.size > 10 * 1024 * 1024) { error.textContent = '证据文件不能超过 10MB。'; return; }
        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          const dataBase64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
            reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'));
            reader.readAsDataURL(file);
          });
          await api('/api/attachments/upload', {
            method: 'POST', timeoutMs: 30000,
            body: { entityType: 'facility', entityId: facilityId, category: form.elements.category.value, fileName: file.name, mimeType: file.type, dataBase64 }
          });
          const refreshed = await api(`/api/attachments?entityType=facility&entityId=${encodeURIComponent(facilityId)}`);
          modal.querySelector('[data-attachment-list]').innerHTML = attachmentRows(refreshed.items || []);
          form.reset();
          form.elements.category.value = '现场照片';
          toast('证据附件已上传并通过完整性校验。');
        } catch (uploadError) { error.textContent = uploadError.message; }
        finally { submit.disabled = false; }
      });
    }
  });
}

async function openUserForm(row = null) {
  await loadMasterData(true);
  const editing = Boolean(row), role = row?.role || 'government';
  openModal({
    title: editing ? '编辑用户与权限' : '新建用户', wide: true,
    content: `<form id="user-form" data-form="${editing ? 'user-edit' : 'user-create'}" data-id="${escapeHtml(row?.id || '')}"><div class="form-grid">
      ${formField({ label: '姓名', name: 'name', required: true, value: row?.name, placeholder: '请输入姓名' })}
      ${editing ? `<div class="field"><span>用户名</span><input value="${escapeHtml(row.username)}" disabled></div>` : formField({ label: '用户名', name: 'username', required: true, placeholder: '至少 3 位字母、数字或 _.-' })}
      ${formField({ label: '角色', name: 'role', required: true, value: role, options: ROLE_OPTIONS })}
      ${formField({ label: '角色名称', name: 'roleLabel', required: true, value: row?.roleLabel || ROLE_OPTIONS.find(item => item[0] === role)?.[1] || '', placeholder: '如：政府监管' })}
      ${formField({ label: '所属单位', name: 'org', required: true, value: row?.org, placeholder: '请输入单位名称' })}
      <label class="field" data-region-field hidden><span>数据辖区</span><select name="regionId" required></select><small>街道或社区账号必须绑定辖区，决定可访问的设施范围。</small></label>
      ${editing ? formField({ label: '账号状态', name: 'active', required: true, value: String(row.active), options: [['1', '启用'], ['0', '停用']] }) : ''}
      ${formField({ label: editing ? '重置密码（可选）' : '初始密码', name: 'password', type: 'password', autocomplete: 'new-password', required: !editing, min: undefined, placeholder: editing ? '留空则不修改' : '至少 10 个字符', help: '密码至少 10 个字符；重置后目标账号需要修改密码。' }).replace('type="password"', `type="password" ${editing ? '' : 'minlength="10"'} autocomplete="new-password"`)}
    </div><p class="form-tip">${icon('shield')}不能停用或降级当前登录管理员，系统必须保留至少一个启用中的管理员。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="user-form">${icon('check')}保存账号</button>`,
    onOpen(modal) {
      const roleSelect = modal.querySelector('[name="role"]'), roleLabel = modal.querySelector('[name="roleLabel"]');
      const regionField = modal.querySelector('[data-region-field]'), regionSelect = modal.querySelector('[name="regionId"]');
      const syncRegion = () => {
        const scoped = ['street', 'community'].includes(roleSelect.value);
        regionField.hidden = !scoped;
        regionSelect.disabled = !scoped;
        regionSelect.required = scoped;
        if (!scoped) { regionSelect.value = ''; return; }
        const options = roleSelect.value === 'street' ? masterData.streets : masterData.communities;
        const current = roleSelect.value === row?.role ? row.regionId : '';
        regionSelect.innerHTML = `<option value="">请选择${roleSelect.value === 'street' ? '街道' : '社区'}</option>${options.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('')}`;
        regionSelect.value = current || '';
      };
      roleSelect.addEventListener('change', () => {
        roleLabel.value = ROLE_OPTIONS.find(item => item[0] === roleSelect.value)?.[1] || '';
        syncRegion();
      });
      syncRegion();
    }
  });
}

function openOrganizationForm(row = null) {
  const editing = Boolean(row);
  openModal({
    title: editing ? '编辑协作单位' : '新建协作单位', wide: true,
    content: `<form id="organization-form" data-form="${editing ? 'organization-edit' : 'organization-create'}" data-id="${escapeHtml(row?.id || '')}"><div class="form-grid">
      ${formField({ label: '单位名称', name: 'name', required: true, value: row?.name, placeholder: '请输入单位全称' })}
      ${formField({ label: '单位类型', name: 'type', required: true, value: row?.type, options: ['管理部门', '物业', '施工单位', '验收机构'] })}
      ${formField({ label: '联系人', name: 'contact', value: row?.contact, placeholder: '请输入联系人' })}
      ${formField({ label: '联系电话', name: 'phone', value: row?.phone, placeholder: '请输入联系电话' })}
      ${editing ? formField({ label: '单位状态', name: 'active', required: true, value: String(row.active), options: [['1', '启用'], ['0', '停用']] }) : ''}
    </div><p class="form-tip">${icon('info')}停用前需结清该单位全部未结案工单；停用后不可再派发新工单。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="organization-form">${icon('check')}保存单位</button>`
  });
}

function openBuildingForm(facilityId, row = null) {
  const editing = Boolean(row);
  openModal({
    title: editing ? '编辑建筑' : '新增建筑', wide: true,
    content: `<form id="building-form" data-form="${editing ? 'building-edit' : 'building-create'}" data-facility-id="${escapeHtml(facilityId)}" data-building-id="${escapeHtml(row?.id || '')}"><div class="form-grid">
      ${formField({ label: '建筑名称', name: 'name', required: true, value: row?.name, placeholder: '如：1 号楼' })}
      ${formField({ label: '层数', name: 'floors', type: 'number', min: 1, max: 200, value: row?.floors })}
      ${formField({ label: '高度（m）', name: 'height', type: 'number', min: 1, max: 1000, step: 'any', value: row?.height })}
      ${formField({ label: '面积（㎡）', name: 'area', type: 'number', min: 1, max: 10000000, step: 'any', value: row?.area })}
      ${formField({ label: '结构类型', name: 'structure', value: row?.structure, placeholder: '如：框架结构' })}
      ${formField({ label: '墙体材料', name: 'wallMaterial', value: row?.wallMaterial, placeholder: '如：加气混凝土砌块' })}
      ${formField({ label: '屋面类型', name: 'roofType', value: row?.roofType, placeholder: '如：平屋面' })}
      ${formField({ label: '建成年份', name: 'builtYear', type: 'number', min: 1800, max: 2200, value: row?.builtYear })}
      ${editing ? formField({ label: '建筑状态', name: 'status', required: true, value: row?.status || '', options: [['', '保持原状态'], ...['在用', '停用', '归档'].filter(status => status !== row?.status).map(status => [status, status])], help: row?.status ? '' : '接口未返回建筑状态时，保持服务端原状态。' }) : ''}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="building-form">${icon('check')}保存建筑</button>`
  });
}

function openComponentForm(facilityId, buildings, row = null) {
  const editing = Boolean(row);
  const buildingId = row?.buildingId || buildings[0]?.id || '';
  openModal({
    title: editing ? '编辑构件' : '新增构件', wide: true,
    content: `<form id="component-form" data-form="${editing ? 'component-edit' : 'component-create'}" data-facility-id="${escapeHtml(facilityId)}" data-building-id="${escapeHtml(buildingId)}" data-component-id="${escapeHtml(row?.id || '')}"><div class="form-grid">
      ${editing ? `<div class="field"><span>所属建筑</span><input value="${escapeHtml(buildings.find(item => item.id === buildingId)?.name || buildingId)}" disabled></div>` : formField({ label: '所属建筑', name: 'buildingId', required: true, value: buildingId, options: [['', '请选择建筑'], ...buildings.map(item => [item.id, item.name])] })}
      ${formField({ label: '构件名称', name: 'name', required: true, value: row?.name, placeholder: '如：东侧外墙' })}
      ${formField({ label: '构件类型', name: 'type', required: true, value: row?.type, placeholder: '如：承重墙 / 屋面' })}
      ${formField({ label: '构件重要性', name: 'importance', required: true, value: row?.importance || (editing ? '' : 'medium'), options: editing && !row?.importance ? [['', '保持原状态']] : Object.entries(IMPORTANCE_LABELS).map(([value, label]) => [value, label]) })}
      ${formField({ label: '位置说明', name: 'location', value: row?.location, placeholder: '如：屋面东侧 / 3 层外墙' })}
      ${editing ? formField({ label: '构件状态', name: 'status', required: true, value: row?.status || '', options: [['', '保持原状态'], ...['在用', '停用', '归档'].filter(status => status !== row?.status).map(status => [status, status])], help: row?.status ? '' : '接口未返回构件状态时，保持服务端原状态。' }) : ''}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="component-form">${icon('check')}保存构件</button>`
  });
}

async function openPublicConvert(row) {
  await loadMasterData(true);
  const context = await api('/api/public/context');
  const buildings = (context.buildings || []).filter(item => !row.communityId || item.communityId === row.communityId);
  const units = dispatchableOrganizationOptions();
  const due = new Date(); due.setDate(due.getDate() + 7);
  openModal({
    title: '公众线索转为工单', wide: true,
    content: `<form id="public-convert-form" data-form="public-convert" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>已确认线索</span><strong>${escapeHtml(row.code || row.id)} · ${escapeHtml(defectLabel(row.type))}</strong></div>
      <div class="full info-row"><span>所属社区</span><strong>${escapeHtml(masterData.communities.find(item => item.id === row.communityId)?.name || row.communityId || '未提供，无法转换')}</strong></div>
      ${formField({ label: '关联建筑', name: 'buildingId', required: true, value: row.buildingId || buildings[0]?.id, options: [['', buildings.length ? '请选择建筑' : '该社区暂无建筑，请先建档'], ...buildings.map(item => [item.id, `${item.name}（${item.facilityName || item.facilityId}）`])] })}
      ${formField({ label: '专家结论等级', name: 'expertGrade', required: true, value: 'III', options: ['I', 'II', 'III', 'IV'] })}
      ${formField({ label: '严重程度（0—100）', name: 'severity', type: 'number', required: true, min: 0, max: 100, value: 60 })}
      ${formField({ label: '处置单位', name: 'unitId', required: true, options: [['', '请选择物业或施工单位'], ...units] })}
      ${formField({ label: '工单负责人', name: 'owner', required: true, placeholder: '请输入负责人' })}
      ${formField({ label: '整改截止时间', name: 'dueAt', type: 'datetime-local', required: true, value: localDateTimeInput(due) })}
      ${formField({ label: '整改要求', name: 'requirement', type: 'textarea', required: true, value: `核查并处置公众线索${row.code || row.id}：${row.location || ''}`, placeholder: '明确处置标准与验收要求' })}
    </div><p class="form-tip">${icon('shield')}仅“已确认”且尚未关联工单的线索可转办。系统会生成现场核查、识别、评估与工单记录。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="public-convert-form">确认转为工单</button>`
  });
}

async function openWorkorderAssign(row) {
  await loadMasterData(true);
  const due = new Date(); due.setDate(due.getDate() + 7);
  openModal({
    title: '手动转派工单', wide: true,
    content: `<form id="workorder-assign-form" data-form="workorder-assign" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>工单</span><strong>${escapeHtml(row.orderNo || row.id)} · ${escapeHtml(row.facilityName)}</strong></div>
      <div class="full info-row"><span>当前单位 / 负责人</span><strong>${escapeHtml(row.unit)} / ${escapeHtml(row.owner)}</strong></div>
      ${formField({ label: '转派单位', name: 'unitId', required: true, options: [['', '请选择启用中的物业或施工单位'], ...dispatchableOrganizationOptions()] })}
      ${formField({ label: '负责人', name: 'owner', required: true, placeholder: '请输入负责人' })}
      ${formField({ label: '整改截止时间', name: 'dueAt', type: 'datetime-local', required: true, value: localDateTimeInput(due) })}
      ${formField({ label: '整改要求', name: 'requirement', type: 'textarea', value: row.requirement, placeholder: '可选，留空沿用原要求' })}
      ${formField({ label: '转派原因', name: 'reason', type: 'textarea', required: true, placeholder: '请说明转派原因，至少 2 个字符' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="workorder-assign-form">确认转派</button>`
  });
}

function openPeriodicReportForm() {
  const now = new Date(), from = new Date(now.getFullYear(), now.getMonth(), 1);
  openModal({
    title: '生成周期报告', content: `<form id="periodic-report-form" data-form="periodic-report"><div class="form-grid">
      ${formField({ label: '开始日期', name: 'from', type: 'date', required: true, value: dateInputValue(from) })}
      ${formField({ label: '结束日期', name: 'to', type: 'date', required: true, value: dateInputValue(now) })}
    </div><p class="form-tip">${icon('info')}日期范围将提交给服务端，报告指标以接口实际返回为准。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="periodic-report-form">生成报告</button>`
  });
}
function showReportModal(data, kind) {
  const canSave = !data.id && canInternal('street', 'community', 'government', 'pilot', 'expert');
  const facilityId = data.facility?.id || '';
  openModal({
    title: kind === 'periodic' ? '周期健康评估报告' : '设施健康评估报告', wide: true,
    content: `<div class="report-summary no-print">${reportMeta(data, kind)}</div>${renderReportBody(data, kind)}`,
    footer: `${canSave ? `<button class="btn btn-secondary no-print" type="button" data-action="save-report-snapshot" data-kind="${kind}" data-id="${escapeHtml(facilityId)}" data-from="${escapeHtml(data.from || '')}" data-to="${escapeHtml(data.to || '')}">${icon('file')}保存报告快照</button>` : ''}<button class="btn btn-secondary no-print" type="button" data-close-modal>关闭</button><button class="btn btn-primary no-print" type="button" data-action="print-report">${icon('file')}打印 / 保存 PDF</button>`
  });
}
async function openFacilityReport(id) {
  const data = await api(`/api/facilities/${encodeURIComponent(id)}/report`);
  showReportModal(data, 'facility');
}
async function openPeriodicReport(from, to) {
  const query = reportPeriodQuery(from, to);
  const data = await api(`/api/reports/periodic?${query.toString()}`);
  showReportModal(data, 'periodic');
}

function openInspectionForm(preFacilityId = '') {
  openModal({
    title: '新建巡检任务', wide: true,
    content: `<form id="inspection-create-form" data-form="inspection-create"><div class="form-grid">
      ${formField({ label: '设施 ID', name: 'facilityId', required: true, value: preFacilityId, placeholder: '请输入设施 ID' })}
      ${formField({ label: '建筑 ID', name: 'buildingId', required: true, placeholder: '请输入建筑 ID' })}
      ${formField({ label: '构件 ID', name: 'componentId', required: true, placeholder: '请输入待检构件 ID' })}
      ${formField({ label: '巡检范围', name: 'scope', required: true, placeholder: '如：屋面、外墙、主体结构' })}
      ${formField({ label: '传感器 / 采集方式', name: 'sensors', placeholder: '多个以逗号分隔，如：可见光,红外' })}
      ${formField({ label: '计划时间', name: 'plannedAt', type: 'datetime-local', required: true })}
      ${formField({ label: '负责人', name: 'assignee', required: true, placeholder: '巡检人员姓名' })}
      ${formField({ label: '外部任务编号', name: 'externalTaskNo', placeholder: '可选' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="inspection-create-form">${icon('plus')}创建任务</button>`
  });
}

function openInspectionStatus(row) {
  openModal({
    title: '更新巡检状态', content: `<form id="inspection-status-form" data-form="inspection-status" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>任务编号</span><strong>${escapeHtml(row.taskNo || row.id)}</strong></div>
      <div class="full info-row"><span>设施名称</span><strong>${escapeHtml(row.facilityName)}</strong></div>
      ${formField({ label: '任务状态', name: 'status', required: true, value: row.status, options: transitionOptions('inspection', row.status) })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="inspection-status-form">保存状态</button>`
  });
}

function openAnalyze(row) {
  openModal({
    title: '轻量化缺陷分析', wide: true,
    content: `<form id="analyze-form" data-form="analyze" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>巡检任务</span><strong>${escapeHtml(row.taskNo || row.id)} · ${escapeHtml(row.facilityName)}</strong></div>
      ${formField({ label: '缺陷类型', name: 'defectType', required: true, options: Object.entries(DEFECT_LABELS).map(([value, label]) => [value, label]) })}
      ${formField({ label: '严重程度（0—100）', name: 'severity', type: 'number', required: true, min: 0, max: 100, placeholder: '数值越大表示几何异常越严重' })}
      ${formField({ label: '构件重要性', name: 'componentImportance', required: true, options: [['low', '一般构件'], ['medium', '重要构件'], ['high', '关键构件'], ['structural', '主体结构构件']] })}
      ${formField({ label: '环境指数（0—100）', name: 'environment', type: 'number', required: true, min: 0, max: 100, placeholder: '综合潮湿、冻融、高温等影响' })}
      ${formField({ label: '缺陷位置', name: 'location', required: true, placeholder: '如：屋面东侧 / 3 层外墙' })}
    </div><p class="form-tip">${icon('info')}分析结果由服务端规则生成，仅作为 AI 辅助评估，需经复核后使用。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="analyze-form">${icon('spark')}开始分析</button>`
  });
}

function analysisResultHtml(result) {
  const assessment = result.assessment || {};
  const dimensions = Object.entries(assessment.dimensions || {}).map(([key, item]) => {
    const label = key === 'component' ? IMPORTANCE_LABELS[item.value] || item.label : item.label;
    const name = key === 'defectType' ? '缺陷类型' : key === 'geometry' ? '几何与分布' : key === 'component' ? '构件重要性' : key === 'environment' ? '环境因素' : key;
    return infoRow(`评分维度 · ${name}`, `${label || '—'}：${item.score ?? '—'} / ${item.max ?? '—'} 分`);
  }).join('');
  return `<div class="info-list">${infoRow('识别分析', `${result.analysis?.status || '成功'} · ${result.analysis?.modelVersion || 'demo-vision-0.1'}`)}${infoRow('分析记录 ID', result.analysis?.id)}${infoRow('识别记录 ID', result.detection?.id)}${infoRow('评估 ID', assessment.id)}${infoRow('AI 健康等级', gradeLabel(assessment.aiGrade))}${infoRow('综合得分', `${assessment.totalScore ?? '—'} / 100`)}${dimensions}${infoRow('复核任务 ID', result.review?.id || '无需生成')}${infoRow('处置建议', assessment.recommendation)}</div><p class="form-tip">${icon('info')}${escapeHtml(assessment.disclaimer || '演示规则生成，不构成正式安全鉴定。')}</p>`;
}

function openDetectionReview(row) {
  openModal({
    title: '人工复核识别结果', wide: true,
    content: `<form id="detection-review-form" data-form="detection-review" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>设施 / 构件</span><strong>${escapeHtml(row.facilityName)} · ${escapeHtml(row.componentName)}</strong></div>
      <div class="full info-row"><span>AI 识别</span><strong>${escapeHtml(defectLabel(row.type))} / ${escapeHtml(row.subtype)} · 置信度 ${confidenceValue(row.confidence)}%</strong></div>
      ${formField({ label: '复核结论', name: 'status', required: true, options: ['确认', '修正', '否决'], value: row.reviewStatus && ['确认', '修正', '否决'].includes(row.reviewStatus) ? row.reviewStatus : '确认' })}
      ${formField({ label: '缺陷类型', name: 'defectType', options: [['', '请选择修正后的类型'], ...Object.entries(DEFECT_LABELS).map(([value, label]) => [value, label])], value: row.reviewStatus === '修正' ? row.type : '', help: '选择“修正”时必须指定修正后的缺陷类型。' })}
      ${formField({ label: '复核说明', name: 'note', type: 'textarea', required: true, placeholder: '请填写判断依据或修正内容' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="detection-review-form">提交复核</button>`
  });
}

function openCalibrationForm(row) {
  const geometry = row.geometry || {};
  openModal({
    title: '缺陷尺寸标定', wide: true,
    content: `<form id="detection-calibration-form" data-form="detection-calibration" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>设施 / 构件</span><strong>${escapeHtml(row.facilityName)} · ${escapeHtml(row.componentName)}</strong></div>
      <div class="full info-row"><span>当前几何量</span><strong>${escapeHtml([geometry.length, geometry.width].filter(value => value !== undefined && value !== null).map(decimal).join(' × '))} ${escapeHtml(geometry.unit || '')}</strong></div>
      ${formField({ label: '标定方法', name: 'method', required: true, options: [['reference', '参照物尺度'], ['camera', '相机针孔模型']], value: geometry.calibration?.method === '相机针孔模型' ? 'camera' : 'reference' })}
      ${formField({ label: '原图宽度（px）', name: 'imageWidthPx', type: 'number', required: true, min: 1, step: 1, value: geometry.calibration?.imageWidthPx || 4000 })}
      ${formField({ label: '原图高度（px）', name: 'imageHeightPx', type: 'number', required: true, min: 1, step: 1, value: geometry.calibration?.imageHeightPx || 3000 })}
      ${formField({ label: '缺陷长度（px）', name: 'lengthPx', type: 'number', required: true, min: 0.000001, step: 'any', value: geometry.calibration?.sourceLengthPx || geometry.length || 120 })}
      ${formField({ label: '缺陷宽度（px）', name: 'widthPx', type: 'number', required: true, min: 0.000001, step: 'any', value: geometry.calibration?.sourceWidthPx || geometry.width || 12 })}
      ${formField({ label: '参照物像素长度', name: 'referenceLengthPx', type: 'number', min: 0.01, step: 'any', placeholder: '参照物方法必填' })}
      ${formField({ label: '参照物实际长度（m）', name: 'referenceLengthMeters', type: 'number', min: 0.001, step: 'any', placeholder: '如同一把 1 米直尺' })}
      ${formField({ label: '焦距（px）', name: 'focalLengthPx', type: 'number', min: 0.01, step: 'any', placeholder: '相机方法必填；可与参照物交叉校验' })}
      ${formField({ label: '拍摄距离（m）', name: 'distanceMeters', type: 'number', min: 0.05, step: 'any', placeholder: '相机方法必填' })}
      ${formField({ label: '传感器宽度（mm）', name: 'sensorWidthMm', type: 'number', min: 0.01, step: 'any', placeholder: '相机方法必填' })}
    </div><p class="form-tip">${icon('info')}标定只更新几何量，不自动改变 AI 等级、置信度或专家结论；进入治理流程后记录锁定。尺寸为参数估算，非现场实测。</p></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="detection-calibration-form">保存标定</button>`
  });
}

async function openFacilityModel(id) {
  const model = await api(`/api/facilities/${encodeURIComponent(id)}/model`);
  const rows = model.buildings.map(building => `<tr><td><strong>${escapeHtml(building.name)}</strong><span class="cell-sub mono">${escapeHtml(building.id)}</span></td><td>${building.width} × ${building.depth} × ${building.height} m</td><td>${building.floors} 层</td><td>${building.components.length} 个</td><td><span class="cell-sub">${escapeHtml(building.source)}</span></td></tr>`).join('');
  const routes = model.routes.map(route => `<div class="info-row"><span>${escapeHtml(route.name)}</span><strong>${route.lengthMeters} m · ${route.estimatedSeconds} s · ${route.collisionCheck.passed ? '净空通过' : '净空未通过'} · 最小净空 ${route.collisionCheck.minimumClearanceMeters} m</strong></div>`).join('');
  openModal({
    title: '台账参数化模型与航线校核', wide: true,
    content: `<div class="info-list">${infoRow('模型版本', model.modelVersion)}${infoRow('模型来源', model.source)}${infoRow('建筑 / 构件', `${model.buildings.length} 栋 / ${model.buildings.reduce((sum, item) => sum + item.components.length, 0)} 个`)}${infoRow('数量一致性', model.validation.buildingCountMatches && model.validation.componentCountMatches ? '通过' : '未通过')}${infoRow('航线安全净空', `${model.parameters.routeSafetyClearanceMeters} m`)}</div><div class="table-scroll"><table><thead><tr><th>建筑</th><th>参数化尺寸</th><th>层数</th><th>绑定构件</th><th>来源</th></tr></thead><tbody>${rows}</tbody></table></div><h3 class="section-title">逐段采样碰撞校核</h3><div class="info-list">${routes || emptyState('暂无航线')}</div><p class="form-tip">${icon('info')}${escapeHtml(model.disclaimer)}</p>`,
    footer: `<button class="btn btn-primary" type="button" data-close-modal>完成</button>`
  });
}

function openReviewForm(row) {
  openModal({
    title: '专家复核处理', wide: true,
    content: `<form id="review-update-form" data-form="review-update" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>设施 / 缺陷</span><strong>${escapeHtml(row.facilityName)} · ${escapeHtml(defectLabel(row.type))}</strong></div>
      <div class="full info-row"><span>AI 评估等级</span><strong>${escapeHtml(gradeLabel(row.aiGrade))}</strong></div>
      ${formField({ label: '复核状态', name: 'status', required: true, value: row.status, options: transitionOptions('review', row.status) })}
      ${formField({ label: '专家定级', name: 'expertGrade', options: [['', '暂不定级'], ['I', 'I 级'], ['II', 'II 级'], ['III', 'III 级'], ['IV', 'IV 级']], value: row.expertGrade || '' })}
      ${formField({ label: '复核结论', name: 'conclusion', value: row.conclusion, placeholder: '完成复核时必填' })}
      ${formField({ label: '专家意见', name: 'opinion', type: 'textarea', value: row.opinion, placeholder: '完成复核时必填：专业判断、依据与处置建议' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="review-update-form">保存复核</button>`
  });
}

function openResponseForm(row) {
  openModal({
    title: '部门响应处置',
    content: `<form id="response-update-form" data-form="response-update" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>设施 / 等级</span><strong>${escapeHtml(row.facilityName)} · ${escapeHtml(gradeLabel(row.grade))}</strong></div>
      ${formField({ label: '响应状态', name: 'status', required: true, value: row.status, options: transitionOptions('response', row.status) })}
      ${formField({ label: '处置说明', name: 'action', type: 'textarea', required: true, value: row.action, placeholder: '请填写已采取措施与后续计划' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="response-update-form">保存响应</button>`
  });
}

async function openWorkorderForm() {
  await loadMasterData(true);
  openModal({
    title: '新建整改工单', wide: true,
    content: `<form id="workorder-create-form" data-form="workorder-create"><div class="form-grid">
      ${formField({ label: '评估 ID', name: 'assessmentId', required: true, placeholder: '请输入健康评估 ID' })}
      ${formField({ label: '处置单位', name: 'unitId', required: true, options: [['', '请选择物业或施工单位'], ...dispatchableOrganizationOptions()] })}
      ${formField({ label: '工单负责人', name: 'owner', required: true, placeholder: '请输入负责人' })}
      ${formField({ label: '整改截止时间', name: 'dueAt', type: 'datetime-local', required: true })}
      ${formField({ label: '整改要求', name: 'requirement', type: 'textarea', required: true, placeholder: '明确缺陷位置、整改标准与验收要求' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="workorder-create-form">创建工单</button>`
  });
}

function openWorkorderUpdate(row) {
  openModal({
    title: '工单状态流转',
    content: `<form id="workorder-update-form" data-form="workorder-update" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>工单编号</span><strong>${escapeHtml(row.orderNo || row.id)}</strong></div>
      <div class="full info-row"><span>当前状态</span><strong>${escapeHtml(row.status)}</strong></div>
      ${formField({ label: '目标状态', name: 'status', required: true, value: row.status, options: transitionOptions('workorder', row.status) })}
      ${formField({ label: '流转说明', name: 'note', type: 'textarea', required: true, placeholder: '填写本次处理进展或状态变更依据' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="workorder-update-form">确认流转</button>`
  });
}

function openAcceptance(row) {
  openModal({
    title: '整改复检申请', wide: true,
    content: `<form id="acceptance-form" data-form="acceptance" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>工单 / 设施</span><strong>${escapeHtml(row.orderNo || row.id)} · ${escapeHtml(row.facilityName)}</strong></div>
      ${formField({ label: '复检结论', name: 'result', required: true, options: ['通过', '不通过'] })}
      ${formField({ label: '复检人', name: 'reviewer', required: true, placeholder: '请输入复检人员姓名' })}
      ${formField({ label: '整改前照片', name: 'beforePhoto', type: 'file', accept: 'image/jpeg,image/png,image/webp', help: '支持 JPG / PNG / WebP，单张不超过 8MB' })}
      ${formField({ label: '整改后照片', name: 'afterPhoto', type: 'file', accept: 'image/jpeg,image/png,image/webp', help: '支持 JPG / PNG / WebP，单张不超过 8MB' })}
      ${formField({ label: '复检意见', name: 'opinion', type: 'textarea', required: true, placeholder: '请填写现场核查情况与验收意见' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="acceptance-form">提交复检</button>`
  });
}

function acceptanceRecordsHtml(records = []) {
  if (!records.length) return emptyState('暂无复检记录');
  return records.map(record => `<section class="acceptance-record"><div class="info-row"><span>复检结论</span><strong>${escapeHtml(record.result)} · ${escapeHtml(record.reviewer)}</strong></div><p>${escapeHtml(record.opinion)}</p>${record.beforePhoto || record.afterPhoto ? `<div class="acceptance-photos">${record.beforePhoto ? `<figure><img src="${escapeHtml(record.beforePhoto)}" alt="整改前照片" loading="lazy"><figcaption>整改前</figcaption></figure>` : ''}${record.afterPhoto ? `<figure><img src="${escapeHtml(record.afterPhoto)}" alt="整改后照片" loading="lazy"><figcaption>整改后</figcaption></figure>` : ''}</div>` : ''}</section>`).join('');
}
function openWorkorderDetail(row) {
  openModal({
    title: '工单详情与流转记录', drawer: true,
    content: `<div class="info-list">${infoRow('工单编号', row.orderNo || row.id)}${infoRow('关联评估', row.assessmentId)}${infoRow('设施 / 建筑', `${row.facilityName} / ${row.buildingName}`)}${infoRow('缺陷 / 等级', `${defectLabel(row.type)} / ${gradeLabel(row.grade)}`)}${infoRow('来源', sourceLabel(row))}${infoRow('时限状态', Number(row.overdue) === 1 || row.status === '超时' ? '已超时' : '正常')}${infoRow('处置单位 / 负责人', `${row.unit} / ${row.owner}`)}${infoRow('当前状态', row.status)}${infoRow('整改截止', formatDateTime(row.dueAt))}${infoRow('整改要求', row.requirement)}</div><h3 class="detail-subtitle">流转时间线</h3>${workorderEvents(row)}<h3 class="detail-subtitle">复检记录</h3>${acceptanceRecordsHtml(row.acceptances)}`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>关闭</button>${canInternal('acceptance', 'street', 'government') && row.status === '待复检' ? `<button class="btn btn-primary" type="button" data-action="acceptance" data-id="${escapeHtml(row.id)}">提交复检</button>` : ''}`
  });
}

function openPublicDetail(row) {
  openModal({
    title: '公众线索详情', drawer: true,
    content: `<div class="public-detail"><div class="info-list">${infoRow('报告编号', row.code || row.id)}${infoRow('线索类型', row.type)}${infoRow('线索位置', row.location)}${infoRow('提交时间', formatDateTime(row.createdAt))}${infoRow('当前状态', row.status)}${infoRow('质量评分', row.qualityScore)}${infoRow('识别置信度', row.confidence)}</div><h3 class="detail-subtitle">线索描述</h3><p>${escapeHtml(row.description)}</p><div class="feedback"><strong>已反馈内容</strong><p>${escapeHtml(row.feedback || '尚未反馈')}</p></div><p class="form-tip">${icon('shield')}请勿向公众反馈内部缺陷详情、专家意见或建筑敏感信息。</p></div>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>关闭</button>${canInternal('government', 'street', 'community', 'expert') ? `<button class="btn btn-primary" type="button" data-action="public-update" data-id="${escapeHtml(row.id)}">处理线索</button>` : ''}${canInternal('government', 'street', 'expert') && row.status === '已确认' && !row.workorderId ? `<button class="btn btn-primary" type="button" data-action="public-convert" data-id="${escapeHtml(row.id)}">转为工单</button>` : ''}`
  });
}

function openPublicUpdate(row) {
  openModal({
    title: '处理公众线索', wide: true,
    content: `<form id="public-update-form" data-form="public-update" data-id="${escapeHtml(row.id)}"><div class="form-grid">
      <div class="full info-row"><span>报告编号</span><strong>${escapeHtml(row.code || row.id)}</strong></div>
      ${formField({ label: '处理状态', name: 'status', required: true, value: row.status, options: transitionOptions('publicReport', row.status) })}
      ${formField({ label: '公众反馈', name: 'feedback', type: 'textarea', required: true, value: row.feedback, help: '仅填写处理进度与安全提示，不展示内部缺陷或专家意见。' })}
    </div></form>`,
    footer: `<button class="btn btn-secondary" type="button" data-close-modal>取消</button><button class="btn btn-primary" type="submit" form="public-update-form">保存处理结果</button>`
  });
}

function setFormBusy(form, busy) {
  const button = form.closest('.modal')?.querySelector('button[type="submit"]') || form.querySelector('button[type="submit"]');
  if (!button) return;
  if (busy) {
    button.dataset.original = button.innerHTML;
    button.disabled = true;
    button.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>提交中…';
  } else {
    button.disabled = false;
    if (button.dataset.original) button.innerHTML = button.dataset.original;
  }
}
async function fileData(file) {
  if (!file || !file.size) return '';
  if (file.size > 8 * 1024 * 1024) throw new Error('照片大小不能超过 8MB。');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('照片读取失败，请重新选择。'));
    reader.readAsDataURL(file);
  });
}
function localDateTime(value) {
  if (!value) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

document.addEventListener('submit', async event => {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  if (!form.reportValidity()) return;
  const kind = form.dataset.form, id = form.dataset.id;
  let body = Object.fromEntries(new FormData(form).entries());
  let path = '', method = 'POST', message = '操作成功';
  let showAnalysis = false;
  try {
    if (kind === 'facility-create') {
      path = '/api/facilities'; message = '设施已新增';
      body.builtYear = body.builtYear ? Number(body.builtYear) : undefined;
      body.longitude = body.longitude ? Number(body.longitude) : undefined;
      body.latitude = body.latitude ? Number(body.latitude) : undefined;
    } else if (kind === 'facility-edit') {
      path = `/api/facilities/${encodeURIComponent(id)}`; method = 'PATCH'; message = '设施档案已更新';
      delete body.streetId; delete body.communityId;
      ['builtYear', 'longitude', 'latitude'].forEach(key => { if (body[key] !== '') body[key] = Number(body[key]); else delete body[key]; });
    } else if (kind === 'user-create') {
      path = '/api/users'; message = '用户已创建';
    } else if (kind === 'user-edit') {
      path = `/api/users/${encodeURIComponent(id)}`; method = 'PATCH'; message = '用户权限已更新';
      body.active = Number(body.active); if (!body.password) delete body.password;
    } else if (kind === 'organization-create') {
      path = '/api/organizations'; message = '协作单位已创建';
    } else if (kind === 'organization-edit') {
      path = `/api/organizations/${encodeURIComponent(id)}`; method = 'PATCH'; message = '协作单位已更新'; body.active = Number(body.active);
    } else if (kind === 'building-create') {
      path = `/api/facilities/${encodeURIComponent(form.dataset.facilityId)}/buildings`; message = '建筑已新增';
    } else if (kind === 'building-edit') {
      path = `/api/facilities/${encodeURIComponent(form.dataset.facilityId)}/buildings/${encodeURIComponent(form.dataset.buildingId)}`; method = 'PATCH'; message = '建筑已更新';
      if (!body.status) delete body.status;
    } else if (kind === 'component-create') {
      path = `/api/buildings/${encodeURIComponent(body.buildingId)}/components`; message = '构件已新增'; delete body.buildingId;
    } else if (kind === 'component-edit') {
      path = `/api/buildings/${encodeURIComponent(form.dataset.buildingId)}/components/${encodeURIComponent(form.dataset.componentId)}`; method = 'PATCH'; message = '构件已更新';
      if (!body.status) delete body.status;
      if (!body.importance) delete body.importance;
    } else if (kind === 'public-convert') {
      path = `/api/public/reports/${encodeURIComponent(id)}/convert`; message = '公众线索已转为工单';
      delete body.communityId; body.severity = Number(body.severity); body.dueAt = localDateTime(body.dueAt);
    } else if (kind === 'workorder-assign') {
      path = `/api/workorders/${encodeURIComponent(id)}/assign`; method = 'PATCH'; message = '工单已转派';
      body.dueAt = localDateTime(body.dueAt); if (!body.requirement?.trim()) delete body.requirement;
    } else if (kind === 'facility-import') {
      path = '/api/facilities/import'; message = '设施台账导入完成';
      body = { csv: await readFileText(body.csv) };
    } else if (kind === 'periodic-report') {
      setFormBusy(form, true);
      await openPeriodicReport(body.from, body.to);
      toast('周期报告已生成'); return;
    } else if (kind === 'inspection-create') {
      path = '/api/inspections'; message = '巡检任务已创建';
      body.sensors = body.sensors ? body.sensors.split(/[,，]/).map(v => v.trim()).filter(Boolean) : [];
      body.plannedAt = localDateTime(body.plannedAt);
    } else if (kind === 'inspection-status') {
      path = `/api/inspections/${encodeURIComponent(id)}/status`; method = 'PATCH'; message = '巡检状态已更新';
    } else if (kind === 'analyze') {
      path = `/api/inspections/${encodeURIComponent(id)}/analyze`; message = '分析完成'; showAnalysis = true;
      body.severity = Number(body.severity);
      body.environment = Number(body.environment);
    } else if (kind === 'detection-review') {
      path = `/api/detections/${encodeURIComponent(id)}/review`; method = 'POST'; message = '复核结果已提交';
      if (body.status === '修正' && !body.defectType) {
        toast('修正检测结果时必须选择缺陷类型', 'error'); return;
      }
      if (body.status !== '修正') delete body.defectType;
    } else if (kind === 'detection-calibration') {
      path = `/api/detections/${encodeURIComponent(id)}/calibration`; method = 'PATCH'; message = '尺寸标定已保存，健康评分保持不变';
      Object.keys(body).forEach(key => { if (body[key] !== '') body[key] = Number(body[key]); else delete body[key]; });
      if (body.method === 'camera') {
        delete body.referenceLengthPx;
        delete body.referenceLengthMeters;
      } else {
        if (!body.referenceLengthPx || !body.referenceLengthMeters) {
          toast('参照物标定必须同时填写像素长度和实际长度', 'error'); return;
        }
        if (body.method !== 'reference') delete body.method;
      }
    } else if (kind === 'review-update') {
      if (body.status === '已完成' && (!body.expertGrade || !body.conclusion?.trim() || !body.opinion?.trim())) {
        toast('完成复核时必须填写专家定级、复核结论与专家意见', 'error'); return;
      }
      path = `/api/reviews/${encodeURIComponent(id)}`; method = 'PATCH'; message = '专家复核已保存';
      if (!body.expertGrade) delete body.expertGrade;
    } else if (kind === 'response-update') {
      path = `/api/responses/${encodeURIComponent(id)}`; method = 'PATCH'; message = '部门响应已保存';
    } else if (kind === 'public-update') {
      path = `/api/public/reports/${encodeURIComponent(id)}`; method = 'PATCH'; message = '公众线索处理结果已保存';
    } else if (kind === 'workorder-create') {
      path = '/api/workorders'; message = '整改工单已创建'; body.dueAt = localDateTime(body.dueAt);
    } else if (kind === 'workorder-update') {
      path = `/api/workorders/${encodeURIComponent(id)}`; method = 'PATCH'; message = '工单状态已流转';
    } else if (kind === 'acceptance') {
      path = `/api/workorders/${encodeURIComponent(id)}/acceptance`; message = '复检结果已提交';
      body.beforePhoto = await fileData(body.beforePhoto);
      body.afterPhoto = await fileData(body.afterPhoto);
    } else return;
    if (['building-create', 'building-edit'].includes(kind)) {
      ['floors', 'height', 'area', 'builtYear'].forEach(key => { if (body[key] !== '') body[key] = Number(body[key]); else delete body[key]; });
    }
    setFormBusy(form, true);
    const result = await api(path, { method, body });
    closeModal();
    if (kind === 'facility-import') toast(`导入完成，共新增 ${result?.imported ?? 0} 条设施记录。`);
    else if (kind === 'public-convert') toast(`线索已转为工单${result?.orderNo ? ` ${result.orderNo}` : ''}。`);
    else toast(message);
    await render();
    if (showAnalysis) {
      openModal({ title: '分析结果', wide: true, content: analysisResultHtml(result), footer: `<button class="btn btn-primary" type="button" data-close-modal>完成</button>` });
    }
  } catch (error) {
    setFormBusy(form, false); toast(error.message, 'error');
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action, id = button.dataset.id;
  const rowsFor = async path => api(path);
  try {
    if (action === 'retry') { await render(); return; }
    if (action === 'clear-filters') {
      clearTimeout(searchTimer);
      const key = routeFromHash().name;
      if (filters[key]) {
        Object.keys(filters[key]).forEach(name => { filters[key][name] = ''; });
        if (!redrawList(key)) await render();
        else restoreFilterFocus('[data-filter="q"]');
      }
      return;
    }
    if (action === 'new-facility') await openFacilityForm();
    else if (action === 'facility-edit') {
      const row = await rowsFor(`/api/facilities/${encodeURIComponent(id)}`); await openFacilityForm(row.facility || row);
    }
    else if (action === 'facility-template') { await downloadCsv('/api/facilities/template.csv', '设施台账导入模板.csv'); toast('导入模板已下载'); }
    else if (action === 'facility-export') { await downloadCsv('/api/facilities/export.csv', '设施台账.csv'); toast('设施台账已导出'); }
    else if (action === 'facility-import') openFacilityImport();
    else if (action === 'facility-report') await openFacilityReport(id);
    else if (action === 'facility-attachments') await openFacilityAttachments(id, button);
    else if (action === 'attachment-seal') {
      await api(`/api/attachments/${encodeURIComponent(id)}/seal`, { method: 'POST', body: {} });
      toast('附件已封存，后续修改与删除将被数据库拒绝。');
      const list = document.querySelector('[data-attachment-list]');
      if (list) {
        const facilityId = routeFromHash().param;
        const data = await api(`/api/attachments?entityType=facility&entityId=${encodeURIComponent(facilityId)}`);
        list.innerHTML = attachmentRows(data.items || []);
      }
    }
    else if (action === 'periodic-report') openPeriodicReportForm();
    else if (action === 'refresh-report-snapshots') { await render(); toast('报告快照已刷新'); }
    else if (action === 'save-report-snapshot') {
      button.disabled = true;
      try {
        const kind = button.dataset.kind;
        const snapshot = kind === 'facility'
          ? await api(`/api/facilities/${encodeURIComponent(button.dataset.id)}/report/snapshots`, { method: 'POST', body: {} })
          : await api('/api/reports/snapshots', { method: 'POST', body: { type: 'periodic', from: button.dataset.from, to: button.dataset.to } });
        if (kind === 'periodic' && routeFromHash().name === 'reports') await render();
        showReportModal(snapshot, kind);
        toast(`报告快照已保存：${snapshot.reportNo}（V${snapshot.version}）`);
      } finally { button.disabled = false; }
    }
    else if (action === 'view-report-snapshot') {
      const snapshot = await api(`/api/reports/snapshots/${encodeURIComponent(id)}`);
      showReportModal(snapshot, snapshot.type);
    }
    else if (action === 'print-report') { window.print(); }
    else if (action === 'user-create') await openUserForm();
    else if (action === 'user-edit') {
      const rows = listCache.get('users') || await rowsFor('/api/users'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该用户。'); await openUserForm(row);
    }
    else if (action === 'organization-create') openOrganizationForm();
    else if (action === 'organization-edit' || action === 'organization-toggle') {
      const rows = masterData.organizations.length ? masterData.organizations : await rowsFor('/api/organizations'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该协作单位。');
      if (action === 'organization-edit') openOrganizationForm(row);
      else {
        const enable = !boolActive(row.active);
        const ok = await confirmDialog({ title: enable ? '启用协作单位' : '停用协作单位', message: `确定${enable ? '启用' : '停用'}“${row.name}”吗？`, confirmText: enable ? '确认启用' : '确认停用', tone: enable ? 'primary' : 'danger' });
        if (!ok) return;
        await api(`/api/organizations/${encodeURIComponent(id)}`, { method: 'PATCH', body: { active: enable ? 1 : 0 } });
        toast(enable ? '协作单位已启用' : '协作单位已停用'); await render();
      }
    }
    else if (action === 'building-create') openBuildingForm(id);
    else if (action === 'building-edit') {
      const detail = await rowsFor(`/api/facilities/${encodeURIComponent(routeFromHash().param)}`); const row = (detail.buildings || []).find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该建筑。'); openBuildingForm(detail.facility.id, row);
    }
    else if (action === 'component-create') {
      const detail = await rowsFor(`/api/facilities/${encodeURIComponent(id)}`); openComponentForm(detail.facility.id, detail.buildings || []);
    }
    else if (action === 'component-edit') {
      const detail = await rowsFor(`/api/facilities/${encodeURIComponent(routeFromHash().param)}`); const row = (detail.components || []).find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该构件。'); openComponentForm(detail.facility.id, detail.buildings || [], row);
    }
    else if (action === 'public-convert') {
      const rows = await rowsFor('/api/public/reports'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该公众线索。'); await openPublicConvert(row);
    }
    else if (action === 'workorder-assign') {
      const rows = await rowsFor('/api/workorders'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该工单。'); await openWorkorderAssign(row);
    }
    else if (action === 'notifications-read-all') {
      button.disabled = true;
      try {
        await api('/api/notifications/read', { method: 'POST', body: { all: 1 } }); markLocalNotificationsRead();
        const modalBody = document.querySelector('.modal-body'); if (modalBody) modalBody.innerHTML = renderNotifications();
        toast('全部消息已标记为已读'); void refreshNotifications(true);
      } finally {
        if (button.isConnected) button.disabled = notificationState.unread === 0;
      }
    }
    else if (action === 'refresh-notifications') {
      button.disabled = true;
      let state;
      try { state = await refreshNotifications(); }
      finally { button.disabled = false; }
      if (!state) return;
      const modalBody = document.querySelector('.modal-body'); if (modalBody) modalBody.innerHTML = renderNotifications(); toast('消息已刷新');
    }
    else if (action === 'notification-open') {
      await api('/api/notifications/read', { method: 'POST', body: { id } }); markLocalNotificationsRead(id);
      setNotificationExpanded(false); closeModal(); void refreshNotifications(true);
      if (button.dataset.target) location.hash = button.dataset.target.replace(/^#/, '');
    }
    else if (action === 'open-defect-photo') {
      button.focus({ preventScroll: true });
      openDefectPhoto(button.dataset.defectType, button);
    }
    else if (action === 'new-inspection') openInspectionForm(id || '');
    else if (action === 'export') {
      const original = button.innerHTML;
      button.disabled = true; button.innerHTML = '<span class="spinner" style="width:14px;height:14px"></span>导出中…';
      try {
        const blob = await api('/api/export/regulation.csv', { responseType: 'blob' });
        const url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url; link.download = `监管报表_${new Date().toISOString().slice(0, 10)}.csv`; document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000); toast('监管报表已导出');
      } finally {
        button.disabled = false;
        button.innerHTML = original;
      }
    } else if (['inspection-status', 'analyze'].includes(action)) {
      const rows = await rowsFor('/api/inspections');
      const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该巡检任务。');
      if (action === 'inspection-status') openInspectionStatus(row);
      else openAnalyze(row);
    } else if (['workorder-update', 'acceptance', 'workorder-detail'].includes(action)) {
      const orders = await rowsFor('/api/workorders'); const order = orders.find(item => String(item.id) === String(id));
      if (!order) throw new Error('未找到该工单。');
      if (action === 'workorder-update') openWorkorderUpdate(order);
      else if (action === 'acceptance') openAcceptance(order);
      else {
        order.acceptances = await rowsFor(`/api/workorders/${encodeURIComponent(id)}/acceptances`);
        openWorkorderDetail(order);
      }
    } else if (action === 'review-detection') {
      const rows = await rowsFor('/api/detections'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该识别记录。'); openDetectionReview(row);
    } else if (action === 'calibrate-detection') {
      const rows = await rowsFor('/api/detections'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该识别记录。'); openCalibrationForm(row);
    } else if (action === 'facility-model') {
      await openFacilityModel(id);
    } else if (action === 'create-assessment') {
      const ok = await confirmDialog({ title: '生成健康评估', message: '将根据该识别记录生成 AI 辅助评估，III / IV 级评估会同时创建专家复核任务。是否继续？', confirmText: '生成评估' });
      if (!ok) return;
      button.disabled = true;
      const result = await api('/api/assessments', { method: 'POST', body: { detectionId: id } });
      toast(`评估已生成：${gradeLabel(result?.assessment?.aiGrade)}`); await render();    } else if (action === 'update-review') {
      const rows = await rowsFor('/api/reviews'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该复核任务。'); openReviewForm(row);
    } else if (action === 'update-response') {
      const rows = await rowsFor('/api/responses'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该响应记录。'); openResponseForm(row);
    } else if (action === 'new-workorder') await openWorkorderForm();
    else if (action === 'public-detail') {
      const rows = await rowsFor('/api/public/reports'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该公众线索。'); openPublicDetail(row);
    } else if (action === 'public-update') {
      const rows = await rowsFor('/api/public/reports'); const row = rows.find(item => String(item.id) === String(id));
      if (!row) throw new Error('未找到该公众线索。'); openPublicUpdate(row);
    }
  } catch (error) {
    if (action === 'export') { button.disabled = false; button.innerHTML = `${icon('download')}导出监管报表`; }
    toast(error.message, 'error');
  }
});

document.addEventListener('click', async event => {
  if (event.target.closest('#account-button')) {
    openModal({
      title: '账号与安全',
      content: `<div class="account-panel"><strong>${escapeHtml(session?.name || '')}</strong><span>${escapeHtml(session?.roleLabel || '')} · ${escapeHtml(session?.org || '')}</span>
        <button class="btn btn-secondary btn-block" type="button" data-account-action="password">修改密码</button>
        ${session?.demoMode ? '<button class="btn btn-secondary btn-block" type="button" data-account-action="switch">切换演示角色</button>' : ''}
        <button class="btn btn-danger btn-block" type="button" data-account-action="logout">退出登录</button></div>`
    });
    return;
  }
  const accountAction = event.target.closest('[data-account-action]')?.dataset.accountAction;
  if (accountAction === 'password') { closeModal(); showPasswordChange(); return; }
  if (accountAction === 'switch') {
    closeModal();
    try {
      const users = await api('/api/auth/demo-users');
      openModal({ title: '切换演示角色', content: `<div class="demo-users">${users.map(user => `<button type="button" data-demo-user="${escapeHtml(user.id)}">${escapeHtml(user.roleLabel)}<small>${escapeHtml(user.name)}</small></button>`).join('')}</div>` });
    } catch (error) { toast(error.message, 'error'); }
    return;
  }
  if (accountAction === 'logout') {
    await api('/api/auth/logout', { method: 'POST' }); closeModal(); clearInterval(notificationTimer); location.hash = ''; await loadSession(); return;
  }
  const demoUser = event.target.closest('[data-demo-user]')?.dataset.demoUser;
  if (demoUser) {
    try {
      const user = await api('/api/auth/demo', { method: 'POST', body: { userId: demoUser } });
      applySession(user); closeModal(); toast(`已进入${user.roleLabel}演示会话`); await render();
    } catch (error) { toast(error.message, 'error'); }
  }
});

document.addEventListener('input', event => {
  const input = event.target.closest('[data-filter="q"]');
  if (!input) return;
  const page = routeFromHash().name, value = input.value;
  if (!filters[page] || !listCache.has(page)) return;
  filters[page].q = value;
  const restoreFocus = document.activeElement === input;
  const selection = { start: input.selectionStart, end: input.selectionEnd };
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (routeFromHash().name !== page || !redrawList(page)) return;
    if (restoreFocus && (document.activeElement === input || document.activeElement === document.body)) {
      restoreFilterFocus('[data-filter="q"]', selection);
    }
  }, 350);
});
document.addEventListener('change', async event => {
  const select = event.target.closest('select[data-filter]');
  if (select) {
    clearTimeout(searchTimer);
    const page = routeFromHash().name;
    if (filters[page]) {
      filters[page][select.dataset.filter] = select.value;
      if (!redrawList(page)) await render();
      else restoreFilterFocus(`select[data-filter="${select.dataset.filter}"]`);
    }
    return;
  }
});

function closeSidebar() {
  document.querySelector('#sidebar').classList.remove('is-open');
  document.querySelector('#sidebar-scrim').hidden = true;
}
document.querySelector('#menu-toggle').addEventListener('click', () => {
  document.querySelector('#sidebar').classList.add('is-open');
  document.querySelector('#sidebar-scrim').hidden = false;
});
document.querySelector('#sidebar-scrim').addEventListener('click', closeSidebar);
document.querySelector('#notifications-button').addEventListener('click', event => openNotifications(event.currentTarget));
document.addEventListener('click', event => {
  if (event.target.closest('[data-close-modal]') || event.target.classList.contains('modal-overlay')) setNotificationExpanded(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') setNotificationExpanded(false);
});
window.addEventListener('hashchange', () => { if (session) render(); });

document.querySelector('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const error = document.querySelector('#login-error');
  button.disabled = true; error.textContent = '';
  const form = new FormData(event.currentTarget);
  try {
    const user = await api('/api/auth/login', { method: 'POST', body: { username: form.get('username'), password: form.get('password') } });
    applySession(user);
    document.querySelector('#auth-screen').hidden = true;
    document.querySelector('#admin-shell').hidden = false;
    if (!location.hash) location.hash = '/dashboard'; else await render();
    if (user.mustChangePassword) showPasswordChange();
  } catch (loginError) { error.textContent = loginError.message; }
  finally { button.disabled = false; }
});
document.querySelector('#demo-toggle').addEventListener('click', async event => {
  const button = event.currentTarget;
  const userId = button.dataset.userId;
  if (!userId) return;
  button.disabled = true;
  try { await enterDemoSession(userId); }
  catch (error) { toast(error.message, 'error'); }
  finally { button.disabled = false; }
});
document.querySelector('#demo-users').addEventListener('click', async event => {
  const button = event.target.closest('[data-demo-fill]');
  if (!button) return;
  const credentials = demoCredentials.get(button.dataset.demoFill);
  if (!credentials?.password) {
    if (credentials?.passwordless) {
      try { await enterDemoSession(button.dataset.demoFill); }
      catch (error) { toast(error.message, 'error'); }
      return;
    }
    if (!credentials?.username) {
      toast('该角色尚未开通登录，请先执行 npm run role-accounts', 'error');
      return;
    }
    document.querySelector('#login-username').value = credentials.username;
    document.querySelector('#login-password').value = '';
    document.querySelector('#login-error').textContent = '';
    document.querySelector('#login-password').focus();
    toast('已填入用户名，请从口令卡输入该角色口令');
    return;
  }
  document.querySelector('#login-username').value = credentials.username;
  document.querySelector('#login-password').value = credentials.password;
  document.querySelector('#login-error').textContent = '';
  document.querySelector('#login-password').focus();
});

async function bootstrap() {
  const authenticated = await loadSession();
  if (authenticated) {
    if (!location.hash) location.hash = '/dashboard';
    else await render();
    if (session.mustChangePassword) showPasswordChange();
  }
}
bootstrap();

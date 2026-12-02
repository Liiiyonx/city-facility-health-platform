import { api } from '../shared/api.js';
import { escapeHtml, formatDateTime, icon, toast } from '../shared/ui.js';
import { CameraRig } from './drone/camera.js';
import { MISSION_PHASES, RISK_COLORS, ROUTES, TOUR_INTERVAL, TOUR_VIEWS } from './drone/config.js';
import { createDefectPhotoZoom, defectPhotoViewerMarkup, defectReferenceAlt, defectReferenceAttribution, getDefectReference } from './drone/defect-detail.js';
import { makeBuildings } from './drone/geometry.js';
import { clamp } from './drone/math.js';
import { createDefects } from './drone/mock.js';
import { activeWaypointIndex, effectiveCruiseAltitude, sampleVehicleRoute } from './drone/route.js';
import { createSceneRenderer } from './drone/scene.js';
import { DroneSimulation } from './drone/simulation.js';

function formatTime(seconds) {
  const value = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function vehicleStateLabel(state) {
  return ({ cruise: '正常行驶', cruising: '正常行驶', follow: '跟车减速', following: '跟车减速', yield: '路口让行', yielding: '路口让行', fault: '故障停车' })[state] || '等待调度';
}

const DEFECT_TYPE_LABELS = { crack: '裂缝', hollow: '空鼓', spall: '剥落', leak: '渗漏', corrosion: '腐蚀', sealant: '密封失效' };

export function mountDroneSimulator(root, { facilities, detail, loadFacility }) {
  const initialFacility = detail?.facility || facilities[0] || {};
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let simulation = new DroneSimulation({
    buildings: makeBuildings(detail),
    route: 'facade',
    altitude: 42,
    progress: 0.12,
    playing: !reducedMotion,
    speed: 1,
    reducedMotion
  });
  simulation.facility = initialFacility;
  let defects = createDefects(simulation.buildings, initialFacility);
  const camera = new CameraRig('iso', reducedMotion);
  let selection = null;
  let autoTour = false;
  let tourIndex = 0;
  let tourElapsed = 0;
  let previousAlarm = simulation.alarm;
  let timeline = null;
  let timelineIndex = -1;
  let timelinePlaying = false;
  let timelineElapsed = 0;
  let timelineVersion = 0;

  const options = facilities.map(facility => `<option value="${escapeHtml(facility.id)}" ${facility.id === initialFacility.id ? 'selected' : ''}>${escapeHtml(facility.name)}</option>`).join('');
  root.innerHTML = `
    <div class="flight-page">
      <section class="flight-commandbar card">
        <div class="flight-command-identity">
          <span class="flight-command-icon">${icon('drone')}</span>
          <div><span class="eyebrow">FLIGHT PREVIEW · DEMO</span><h1>无人机飞行预演</h1><p>在三维园区中预演巡检航线，模拟飞行姿态、车辆协同与采集过程。</p></div>
        </div>
        <div class="flight-command-fields">
          <label class="field"><span>预演设施</span><select data-drone-control="facility" aria-label="选择预演设施">${options}</select></label>
          <div class="flight-environment"><span class="flight-live-dot"></span><div><strong>模拟环境正常</strong><small>东南风 2.4 m/s · 能见度良好</small></div></div>
        </div>
      </section>

      <div class="flight-layout">
        <section class="flight-stage" aria-label="无人机三维飞行模拟视图">
          <canvas id="drone-canvas" tabindex="0" aria-label="可左键拖拽旋转、右键拖拽平移、滚轮缩放、点击选中对象的无人机园区飞行模拟画面">当前浏览器不支持 Canvas，无法显示三维飞行预演。</canvas>
          <div class="flight-stage-top">
            <div class="flight-scene-title"><span class="flight-live-dot"></span><div><strong>园区三维航线</strong><small data-drone-readout="scene">${escapeHtml(initialFacility.name || '设施')} · 等距视角</small></div></div>
            <div class="flight-stage-tools">
              <div class="flight-view-switch" role="group" aria-label="切换三维视角">
                ${[['iso', '等距'], ['top', '俯视'], ['street', '沿街'], ['roof', '屋面'], ['defect', '缺陷'], ['drone', '跟随']].map(([view, label]) => `<button type="button" class="${view === 'iso' ? 'active' : ''}" data-drone-action="view" data-view="${view}">${label}</button>`).join('')}
              </div>
              <button class="flight-tour-button" type="button" data-drone-action="tour" aria-pressed="false">${icon('tour')}<span data-drone-readout="tour">自动巡游</span></button>
            </div>
          </div>

          <div class="flight-selection" data-drone-selection hidden>
            <button class="icon-btn flight-selection-close" type="button" data-drone-action="close-selection" aria-label="关闭对象详情">${icon('close')}</button>
            <span class="eyebrow">SELECTED OBJECT</span>
            <h3 data-drone-selection="title"></h3>
            <p data-drone-selection="description"></p>
            <div class="flight-selection-facts" data-drone-selection="facts"></div>
            <button class="btn btn-secondary btn-sm" type="button" data-drone-action="focus-selection">${icon('focus')}聚焦对象</button>
          </div>

          <div class="flight-defect-overlay flight-page" data-drone-defect-detail hidden>
            <section class="flight-defect-dialog" role="dialog" aria-modal="true" aria-labelledby="drone-defect-title" aria-describedby="drone-defect-note">
              <button class="icon-btn flight-defect-close" type="button" data-drone-action="close-defect-detail" aria-label="关闭缺陷参考照片">${icon('close')}</button>
              <div class="flight-defect-heading"><span class="eyebrow">REAL REFERENCE PHOTO · DEMO RECORD</span><h2 id="drone-defect-title">缺陷参考照片</h2><p id="drone-defect-note">以下为开放授权的真实研究照片，仅用于说明缺陷形态，非本设施实拍，非检测证据；缺陷记录、等级与置信度仍为模拟数据。</p></div>
              <figure class="flight-defect-image">${defectPhotoViewerMarkup()}<figcaption><strong data-drone-defect-detail="caption"></strong><span data-drone-defect-detail="source"></span></figcaption></figure>
              <div class="flight-defect-footer"><span data-drone-defect-detail="meta"></span><strong>模拟缺陷记录 · 待专家复核</strong></div>
            </section>
          </div>

          <div class="flight-scene-legend" aria-label="场景图例">
            <span><i class="is-healthy"></i>健康</span><span><i class="is-warning"></i>关注</span><span><i class="is-danger"></i>预警</span><span><i class="is-vehicle"></i>模拟车辆</span>
          </div>
          <div class="flight-stage-side"><span>UAV—01</span><i></i><small>SIMULATION</small></div>
          <div class="flight-stage-bottom">
            <div class="flight-stage-caption"><span data-drone-readout="phase">航线初始化</span><strong data-drone-readout="next">正在前往起飞点</strong></div>
            <div class="flight-mini-stats">
              <span><small>ALT</small><b data-drone-readout="altitude">42.0 m</b></span>
              <span><small>SPD</small><b data-drone-readout="speed">0.0 m/s</b></span>
              <span><small>BAT</small><b data-drone-readout="battery">92%</b></span>
            </div>
          </div>
          <div class="flight-drag-tip">${icon('mouse')}左键选中 / 拖拽旋转 · 右键平移 · 滚轮缩放 · 空格播放</div>
        </section>

        <aside class="flight-panel" aria-label="飞行模拟控制面板">
          <section class="flight-panel-card">
            <div class="flight-panel-head"><div><span class="eyebrow">MISSION CONTROL</span><h2>任务控制</h2></div><span class="flight-status-pill" data-drone-readout="status">预演中</span></div>
            <label class="field"><span>巡检航线</span><select data-drone-control="route">${Object.entries(ROUTES).map(([key, route]) => `<option value="${key}" ${key === simulation.route ? 'selected' : ''}>${route.name}</option>`).join('')}</select></label>
            <p class="flight-route-description" data-drone-readout="description">${ROUTES[simulation.route].description}</p>
            <div class="flight-primary-controls">
              <button class="btn btn-primary" type="button" data-drone-action="toggle"><span data-drone-icon="play">${icon(simulation.playing ? 'pause' : 'play')}</span><span data-drone-readout="play">${simulation.playing ? '暂停飞行' : '继续飞行'}</span></button>
              <button class="icon-btn" type="button" data-drone-action="reset" aria-label="重新开始飞行" title="重新开始">${icon('refresh')}</button>
              <button class="icon-btn" type="button" data-drone-action="speed" aria-label="切换飞行速度" title="切换速度"><b data-drone-readout="speedFactor">${simulation.speed}×</b></button>
            </div>
            <label class="flight-range"><span>任务进度 <b data-drone-readout="progress">12%</b></span><input type="range" min="0" max="1000" value="120" data-drone-control="progress" aria-label="飞行任务进度"></label>
            <label class="flight-range"><span>模拟高度 <b data-drone-readout="heightSetting">42 m</b></span><input type="range" min="25" max="80" value="42" data-drone-control="altitude" aria-label="模拟飞行高度"></label>
            <div class="flight-traffic-status">
              <span class="flight-traffic-icon">${icon('car')}</span>
              <div><strong data-drone-readout="traffic">路网正常</strong><small data-drone-readout="vehicleDetail">4 辆模拟车 · 跟车与路口让行已启用</small></div>
              <button class="btn btn-secondary btn-sm" type="button" data-drone-action="fault">故障演练</button>
            </div>
            <div class="flight-secondary-controls"><button class="btn btn-secondary btn-sm" type="button" data-drone-action="export">${icon('download')}导出预演图</button><span>仅生成画面，不连接无人机</span></div>
          </section>

          <section class="flight-panel-card flight-waypoint-card">
            <div class="flight-panel-head"><div><span class="eyebrow">ROUTE NODES</span><h2>航线节点</h2></div><span class="mono" data-drone-readout="nodeCount">${simulation.points.length} 个</span></div>
            <ol class="flight-waypoints" data-drone-list="waypoints"></ol>
          </section>
        </aside>
      </div>

      <div class="flight-bottom-grid">
        <section class="card flight-summary-card">
          <div class="flight-summary-head"><div><span class="eyebrow">COVERAGE</span><h2>巡检覆盖</h2></div><strong data-drone-readout="coverage">12<small>%</small></strong></div>
          <div class="flight-coverage-track"><i data-drone-readout="coverageBar"></i></div>
          <div class="flight-summary-stats"><span><small>已完成航点</small><b data-drone-readout="completedNodes">1 / ${simulation.points.length}</b></span><span><small>模拟航程</small><b data-drone-readout="distance">0.18 km</b></span><span><small>预计剩余</small><b data-drone-readout="remaining">01:08</b></span></div>
        </section>
        <section class="card flight-event-card">
          <div class="flight-panel-head"><div><span class="eyebrow">LIVE FEED</span><h2>模拟事件</h2></div><span class="flight-status-pill">实时</span></div>
          <div class="flight-event-list" data-drone-list="events" aria-live="polite"></div>
        </section>
        <section class="card flight-timeline-card" aria-label="设施业务时间线回放">
          <div class="flight-panel-head"><div><span class="eyebrow">HEALTH TIMELINE</span><h2>健康状态时空回放</h2><p>按真实业务记录顺序回放着色；时间线为本地演示数据，着色表示设施整体等级，不归属单栋建筑。</p></div><span class="flight-status-pill" data-drone-readout="timelineGrade">未启用</span></div>
          <div class="flight-timeline-controls"><button class="btn btn-secondary btn-sm" type="button" data-drone-action="timeline-toggle" aria-pressed="false">启用回放着色</button><button class="icon-btn" type="button" data-drone-action="timeline-play" aria-label="播放业务时间线" disabled>${icon('play')}</button></div>
          <label class="flight-range"><span>业务节点 <b data-drone-readout="timelinePosition">—</b></span><input type="range" min="0" max="0" value="0" data-drone-control="timeline" aria-label="业务时间线节点" disabled></label>
          <div class="flight-timeline-current" data-drone-readout="timelineEvent" aria-live="polite">正在加载设施业务时间线…</div>
        </section>
      </div>
      <p class="flight-disclaimer">${icon('info')}本页面为纯前端航线预演，模拟高度、速度、电量、车辆与采集事件均为演示数据，不构成飞行计划或安全鉴定。</p>
    </div>`;

  const canvas = root.querySelector('#drone-canvas');
  const stage = root.querySelector('.flight-stage');
  const ctx = canvas.getContext('2d');
  const renderer = createSceneRenderer(ctx);
  const facilitySelect = root.querySelector('[data-drone-control="facility"]');
  const routeSelect = root.querySelector('[data-drone-control="route"]');
  const progressInput = root.querySelector('[data-drone-control="progress"]');
  const altitudeInput = root.querySelector('[data-drone-control="altitude"]');
  const selectionPanel = root.querySelector('[data-drone-selection]');
  const defectDetailOverlay = root.querySelector('[data-drone-defect-detail]');
  const defectDetailImage = defectDetailOverlay.querySelector('[data-photo-zoom-image]');
  const defectDetailImageError = defectDetailOverlay.querySelector('[data-photo-zoom-error]');
  defectDetailImage.dataset.droneDefectDetail = 'image';
  defectDetailImageError.dataset.droneDefectDetail = 'image-error';
  const defectPhotoZoom = createDefectPhotoZoom(defectDetailOverlay.querySelector('[data-photo-zoom]'));
  const defectDetailClose = defectDetailOverlay.querySelector('[data-drone-action="close-defect-detail"]');
  document.body.append(defectDetailOverlay);
  let width = 0;
  let height = 0;
  let animationFrame = 0;
  let previousTime = performance.now();
  let previousUiTime = 0;
  let disposed = false;
  let drag = null;
  let suppressClickUntil = 0;

  function currentScale() {
    return Math.min(width / 64, height / 52) * 0.98 * camera.zoom;
  }

  function updateViewButtons() {
    root.querySelectorAll('[data-drone-action="view"]').forEach(button => button.classList.toggle('active', button.dataset.view === camera.view));
    const tourButton = root.querySelector('[data-drone-action="tour"]');
    tourButton?.classList.toggle('is-active', autoTour);
    tourButton?.setAttribute('aria-pressed', String(autoTour));
    const tourLabel = root.querySelector('[data-drone-readout="tour"]');
    if (tourLabel) tourLabel.textContent = autoTour ? '退出巡游' : '自动巡游';
  }

  function takeOverCamera() {
    if (!autoTour) return;
    autoTour = false;
    tourElapsed = 0;
    updateViewButtons();
  }

  function applyTourView() {
    const view = TOUR_VIEWS[tourIndex % TOUR_VIEWS.length];
    camera.setView(view, { building: simulation.buildings[0], dronePoint: simulation.getDroneSample().point });
    updateViewButtons();
  }

  function setAutoTour(enabled) {
    autoTour = enabled;
    tourElapsed = 0;
    if (enabled) {
      tourIndex = 0;
      applyTourView();
      toast('自动巡游已开启，拖拽或滚轮可立即接管');
    }
    updateViewButtons();
  }

  function setView(view) {
    takeOverCamera();
    camera.setView(view, { building: simulation.buildings[0], dronePoint: simulation.getDroneSample().point });
    updateViewButtons();
    updateReadouts();
  }

  function openDefectDetail(defect) {
    const building = simulation.buildings.find(item => item.id === defect.buildingId);
    const label = DEFECT_TYPE_LABELS[defect.type] || defect.label || defect.name || '缺陷';
    const reference = getDefectReference(defect.type);
    defectDetailImage.hidden = !reference;
    defectDetailImageError.hidden = Boolean(reference);
    defectDetailImage.removeAttribute('src');
    defectDetailImage.dataset.referenceType = reference?.type || '';
    if (reference) {
      defectDetailImage.src = reference.image;
      defectDetailImage.alt = defectReferenceAlt(reference, label);
    } else {
      defectDetailImage.alt = '暂无已核实的真实参考照片';
    }
    defectPhotoZoom.reset();
    defectDetailOverlay.querySelector('#drone-defect-title').textContent = `${building?.name || '园区建筑'} · ${label}`;
    defectDetailOverlay.querySelector('[data-drone-defect-detail="caption"]').textContent = reference?.photoTitle || '暂无已核实的真实参考照片';
    defectDetailOverlay.querySelector('[data-drone-defect-detail="source"]').textContent = reference ? defectReferenceAttribution(reference) : '不使用来源不明的替代图片。';
    defectDetailOverlay.querySelector('[data-drone-defect-detail="meta"]').textContent = `${defect.grade || 'III'} 级 · 模拟置信度 ${Math.round((defect.confidence || 0) * 100)}% · ${defect.status || '待模拟复核'}`;
    defectDetailOverlay.hidden = false;
    requestAnimationFrame(() => defectDetailClose.focus({ preventScroll: true }));
  }

  function closeDefectDetail(restoreFocus = true) {
    if (defectDetailOverlay.hidden) return;
    defectDetailOverlay.hidden = true;
    if (restoreFocus) canvas.focus({ preventScroll: true });
  }

  function onDefectDetailKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDefectDetail();
    } else if (event.key === 'Tab') {
      const focusable = [...defectDetailOverlay.querySelectorAll('button:not([disabled]), [tabindex="0"]')];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function updateSelectionPanel() {
    selectionPanel.hidden = !selection;
    if (!selection) return;
    const { type, data } = selection;
    const title = root.querySelector('[data-drone-selection="title"]');
    const description = root.querySelector('[data-drone-selection="description"]');
    const facts = root.querySelector('[data-drone-selection="facts"]');
    if (type === 'building') {
      title.textContent = data.name || data.id || '园区楼栋';
      description.textContent = data.simulated
        ? '补充社区建筑，楼层、风险与几何均为模拟数据，用于扩展完整园区预演。'
        : '建筑基础信息来自设施台账，程序化模型可聚焦查看立面、楼层与屋顶设备。';
      facts.innerHTML = `<span><small>健康等级</small><b style="color:${RISK_COLORS[data.riskGrade] || RISK_COLORS.I}">${escapeHtml(data.riskGrade || 'I')} 级</b></span><span><small>建筑高度</small><b>${Math.round(Number(data.height) || data.worldHeight * 3.8)} m</b></span><span><small>模型楼层</small><b>${data.floors || '—'} F</b></span>`;
    } else if (type === 'drone') {
      const phase = MISSION_PHASES[simulation.phase] || MISSION_PHASES.standby;
      title.textContent = 'UAV—01 模拟无人机';
      description.textContent = phase.detail;
      facts.innerHTML = `<span><small>任务阶段</small><b>${escapeHtml(phase.label)}</b></span><span><small>模拟高度</small><b>${simulation.altitude} m</b></span><span><small>旋翼状态</small><b>${simulation.playing ? '运行' : '暂停'}</b></span>`;
    } else if (type === 'vehicle') {
      title.textContent = data.name || data.id;
      description.textContent = '沿闭合园区路网行驶，受跟车距离、路口信号与故障状态约束。';
      facts.innerHTML = `<span><small>车辆状态</small><b>${escapeHtml(vehicleStateLabel(data.state))}</b></span><span><small>模拟速度</small><b>${(data.speed || 0).toFixed(1)} m/s</b></span><span><small>报警联动</small><b>${simulation.alarm ? '已触发' : '正常'}</b></span>`;
    } else {
      title.textContent = `模拟缺陷 · ${DEFECT_TYPE_LABELS[data.type] || data.label || data.name || '缺陷'}`;
      description.textContent = '用于演示 AI 初判、专家复核与后续处置流程，不代表真实检测结论。';
      facts.innerHTML = `<span><small>建议等级</small><b style="color:${RISK_COLORS[data.grade] || RISK_COLORS.III}">${escapeHtml(data.grade || 'III')} 级</b></span><span><small>模拟置信度</small><b>${Math.round((data.confidence || 0) * 100)}%</b></span><span><small>处置状态</small><b>${escapeHtml(data.status || '待复核')}</b></span>`;
    }
  }

  function focusSelection() {
    if (!selection) return;
    takeOverCamera();
    if (selection.type === 'drone') {
      camera.setView('drone', { dronePoint: simulation.getDroneSample().point });
    } else if (selection.type === 'vehicle') {
      const sample = simulation.vehicleRouteData ? sampleVehicleRoute(simulation.vehicleRouteData, selection.data.routeDistance) : null;
      camera.setFollow('vehicle', { ...selection.data, ...sample?.point });
    } else {
      camera.focusPoint(selection.data.position || selection.data, selection.type === 'defect' ? 1.52 : 1.3);
    }
    updateViewButtons();
  }

  function selectObject(pickable) {
    selection = pickable;
    if (pickable.type === 'drone') camera.setView('drone', { dronePoint: simulation.getDroneSample().point });
    else if (pickable.type === 'vehicle') {
      const sample = sampleVehicleRoute(simulation.vehicleRouteData, pickable.data.routeDistance);
      camera.setFollow('vehicle', { ...pickable.data, ...sample.point });
    } else camera.focusPoint(pickable.data.position || pickable.data, pickable.type === 'defect' ? 1.5 : 1.28);
    updateSelectionPanel();
    updateViewButtons();
    if (pickable.type === 'defect') openDefectDetail(pickable.data);
  }

  function clearSelection() {
    selection = null;
    closeDefectDetail(false);
    updateSelectionPanel();
  }

  function updateWaypoints() {
    const activeIndex = activeWaypointIndex(simulation.progress, simulation.routeData);
    root.querySelector('[data-drone-list="waypoints"]').innerHTML = simulation.points.map((point, index) => {
      const done = simulation.progress + 0.0001 >= (simulation.routeData.waypointProgress[index] || 0);
      const active = index === activeIndex;
      return `<li class="${done ? 'is-done' : ''} ${active ? 'is-active' : ''}"><span class="flight-waypoint-index">${done && !active ? icon('check') : String(index + 1).padStart(2, '0')}</span><div><strong>${escapeHtml(point.label)}</strong><small>${index === 0 ? '检查设备与返航准备' : index === simulation.points.length - 1 ? '完成航线并安全降落' : `预计高度 ${Math.round(point.y * 4.8)} m · 可见光采集`}</small></div><i></i></li>`;
    }).join('');
  }

  function updateEvents() {
    const candidates = simulation.getEvents()
      .filter(event => event.at <= simulation.progress + 0.0001)
      .slice(-4)
      .reverse();
    root.querySelector('[data-drone-list="events"]').innerHTML = candidates.map((event, index) => `<div class="flight-event-item ${index === 0 ? 'is-current' : ''} ${event.type === 'fault' && simulation.alarm ? 'is-alert' : ''}"><span></span><div><strong>${escapeHtml(event.title)}</strong><small>${escapeHtml(event.detail)}</small></div></div>`).join('');
  }

  function currentTimelineEvent() {
    return timelineIndex >= 0 ? timeline?.events[timelineIndex] || null : null;
  }

  function updateTimeline() {
    const events = timeline?.events || [];
    const event = currentTimelineEvent();
    const input = root.querySelector('[data-drone-control="timeline"]');
    const play = root.querySelector('[data-drone-action="timeline-play"]');
    const toggle = root.querySelector('[data-drone-action="timeline-toggle"]');
    if (input) {
      input.max = String(Math.max(0, events.length - 1));
      input.value = String(Math.max(0, timelineIndex));
      input.disabled = !events.length;
    }
    if (play) {
      play.disabled = !events.length;
      play.innerHTML = icon(timelinePlaying ? 'pause' : 'play');
      play.setAttribute('aria-label', timelinePlaying ? '暂停业务时间线' : '播放业务时间线');
    }
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(timelineIndex >= 0));
      toggle.textContent = timelineIndex >= 0 ? '退出现场回放' : '启用回放着色';
    }
    const setText = (key, value) => {
      const element = root.querySelector(`[data-drone-readout="${key}"]`);
      if (element) element.textContent = value;
    };
    setText('timelineGrade', timelineIndex >= 0 ? `${event?.grade || 'I'} 级 · 设施整体` : '未启用');
    setText('timelinePosition', events.length ? `${timelineIndex + 1} / ${events.length}` : '—');
    setText('timelineEvent', event ? `${formatDateTime(event.at)} · ${event.title}：${event.detail}` : events.length ? '选择节点开始回放' : '暂无业务时间线');
  }

  function setTimelineIndex(index) {
    if (!timeline?.events?.length) return;
    timelineIndex = clamp(index, 0, timeline.events.length - 1);
    timelineElapsed = 0;
    simulation.healthMode = true;
    simulation.healthGrade = currentTimelineEvent()?.grade || null;
    updateReadouts();
  }

  function toggleTimeline() {
    if (!timeline?.events?.length) {
      toast('当前设施暂无业务时间线', 'error');
      return;
    }
    if (timelineIndex >= 0) {
      timelineIndex = -1;
      timelinePlaying = false;
      simulation.healthMode = false;
      simulation.healthGrade = null;
      updateReadouts();
    } else {
      setTimelineIndex(timeline.events.length - 1);
    }
  }

  async function loadTimeline(facilityId) {
    const version = ++timelineVersion;
    timeline = null;
    timelineIndex = -1;
    timelinePlaying = false;
    updateTimeline();
    try {
      const data = await api(`/api/facilities/${encodeURIComponent(facilityId)}/timeline`);
      if (disposed || version !== timelineVersion) return;
      timeline = data;
      updateTimeline();
    } catch (error) {
      if (disposed || version !== timelineVersion) return;
      const element = root.querySelector('[data-drone-readout="timelineEvent"]');
      if (element) element.textContent = `时间线加载失败：${error.message}`;
    }
  }

  function updateReadouts() {
    const route = ROUTES[simulation.route];
    const activeIndex = activeWaypointIndex(simulation.progress, simulation.routeData);
    const nextIndex = Math.min(simulation.points.length - 1, activeIndex + 1);
    const point = simulation.points[activeIndex] || simulation.points[0];
    const next = simulation.points[nextIndex] || point;
    const telemetry = simulation.getTelemetry();
    const altitude = telemetry.altitude;
    const speed = telemetry.speed;
    const battery = telemetry.battery;
    const completedNodes = simulation.points.filter((_, index) => simulation.progress + 0.0001 >= (simulation.routeData.waypointProgress[index] || 0)).length;
    const phase = MISSION_PHASES[simulation.phase] || MISSION_PHASES.standby;
    const values = {
      scene: `${simulation.facility?.name || '设施'} · ${camera.name}`,
      phase: simulation.progress >= 1 ? '航线完成' : phase.label,
      next: simulation.progress >= 1 ? '模拟降落完成' : nextIndex === activeIndex ? point.label : `飞往 ${next.label}`,
      altitude: `${altitude.toFixed(1)} m`,
      speed: `${speed.toFixed(1)} m/s`,
      battery: `${battery}%`,
      status: simulation.alarm ? '警报联动' : simulation.progress >= 1 ? '已完成' : simulation.playing ? '预演中' : '已暂停',
      play: simulation.playing ? '暂停飞行' : simulation.progress >= 1 ? '重新播放' : '继续飞行',
      progress: `${Math.round(simulation.progress * 100)}%`,
      heightSetting: effectiveCruiseAltitude(simulation.buildings, simulation.altitude) > simulation.altitude ? `${simulation.altitude} m · 净空提升至 ${Math.round(effectiveCruiseAltitude(simulation.buildings, simulation.altitude))} m` : `${simulation.altitude} m`,
      speedFactor: `${simulation.speed}×`,
      nodeCount: `${simulation.points.length} 个`,
      coverage: `${Math.round(simulation.progress * 100)}<small>%</small>`,
      completedNodes: `${completedNodes} / ${simulation.points.length}`,
      distance: `${(simulation.progress * simulation.routeData.length * 0.05).toFixed(2)} km`,
      remaining: formatTime(route.duration * (1 - simulation.progress)),
      description: route.description,
      traffic: simulation.alarm ? '故障警报 · 车辆已停车' : '路网正常',
      vehicleDetail: simulation.alarm ? `${simulation.faultVehicleId || '模拟车辆'} 故障 · 后车保持安全间距` : `${simulation.vehicles.length} 辆模拟车 · 跟车与路口让行已启用`
    };
    Object.entries(values).forEach(([key, value]) => {
      const element = root.querySelector(`[data-drone-readout="${key}"]`);
      if (!element) return;
      if (key === 'coverage') element.innerHTML = value;
      else element.textContent = value;
    });
    root.querySelector('.flight-traffic-status')?.classList.toggle('is-alert', simulation.alarm);
    const coverageBar = root.querySelector('[data-drone-readout="coverageBar"]');
    if (coverageBar) coverageBar.style.width = `${simulation.progress * 100}%`;
    progressInput.value = String(Math.round(simulation.progress * 1000));
    canvas.dataset.cameraFollow = camera.follow || '';
    canvas.dataset.followedVehicle = camera.followVehicleId || '';
    canvas.dataset.healthGrade = simulation.healthGrade || '';
    root.querySelector('[data-drone-icon="play"]').innerHTML = icon(simulation.playing ? 'pause' : 'play');
    updateWaypoints();
    updateEvents();
    updateTimeline();
    updateSelectionPanel();
    updateViewButtons();
  }

  function rebuildRoute() {
    simulation.rebuildRoute();
    clearSelection();
    updateReadouts();
  }

  function togglePlayback() {
    simulation.toggle();
    previousTime = performance.now();
    updateReadouts();
  }

  async function changeFacility(id) {
    facilitySelect.disabled = true;
    try {
      const nextDetail = await loadFacility(id);
      if (disposed) return;
      const nextFacility = nextDetail.facility || facilities.find(item => item.id === id) || {};
      simulation = new DroneSimulation({
        buildings: makeBuildings(nextDetail),
        facility: nextFacility,
        route: simulation.route,
        altitude: simulation.altitude,
        progress: 0.08,
        playing: !reducedMotion,
        speed: simulation.speed,
        reducedMotion
      });
      simulation.facility = nextFacility;
      defects = createDefects(simulation.buildings, nextFacility);
      clearSelection();
      camera.setView('iso');
      previousAlarm = null;
      loadTimeline(nextFacility.id);
      updateReadouts();
      toast(`已切换至${nextFacility.name || '所选设施'}飞行预演`);
    } catch (error) {
      facilitySelect.value = simulation.facility?.id || initialFacility.id;
      toast(error.message || '设施详情加载失败', 'error');
    } finally {
      facilitySelect.disabled = false;
    }
  }

  function exportFrame() {
    const output = document.createElement('canvas');
    output.width = canvas.width;
    output.height = canvas.height;
    const outputContext = output.getContext('2d');
    outputContext.drawImage(canvas, 0, 0);
    const bannerHeight = Math.max(58, Math.round(output.height * 0.12));
    outputContext.fillStyle = 'rgba(4, 20, 27, 0.9)';
    outputContext.fillRect(0, output.height - bannerHeight, output.width, bannerHeight);
    outputContext.fillStyle = '#ffcf70';
    outputContext.font = `700 ${Math.max(18, Math.round(output.width * 0.022))}px "Microsoft YaHei", sans-serif`;
    outputContext.textAlign = 'left';
    outputContext.fillText('模拟预演 · 非真实检测 · 不构成飞行计划', 24, output.height - bannerHeight + bannerHeight * 0.46);
    outputContext.fillStyle = '#d8eeeb';
    outputContext.font = `500 ${Math.max(13, Math.round(output.width * 0.014))}px "Microsoft YaHei", sans-serif`;
    outputContext.fillText(`${simulation.facility?.name || '设施'} · ${ROUTES[simulation.route]?.name || '巡检航线'} · ${new Date().toLocaleString('zh-CN')}`, 24, output.height - bannerHeight * 0.28);
    output.toBlob(blob => {
      if (!blob) {
        toast('预演图导出失败，请重试', 'error');
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `无人机飞行预演_${simulation.facility?.name || '设施'}_${new Date().toISOString().slice(0, 10)}.png`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('预演图已导出');
    }, 'image/png');
  }

  function onDefectDetailClick(event) {
    event.stopPropagation();
    onClick(event);
  }

  function onClick(event) {
    if (performance.now() < suppressClickUntil && event.target === canvas) return;
    if (event.target === defectDetailOverlay) {
      closeDefectDetail();
      return;
    }
    const button = event.target.closest('[data-drone-action]');
    if (!button) return;
    const action = button.dataset.droneAction;
    if (action === 'toggle') togglePlayback();
    else if (action === 'reset') {
      simulation.reset();
      clearSelection();
      setAutoTour(false);
      camera.setView('iso');
      updateReadouts();
    } else if (action === 'speed') {
      const speeds = [0.5, 1, 1.5, 2];
      simulation.setSpeed(speeds[(speeds.indexOf(simulation.speed) + 1) % speeds.length]);
      updateReadouts();
    } else if (action === 'view') setView(button.dataset.view);
    else if (action === 'tour') setAutoTour(!autoTour);
    else if (action === 'close-selection') clearSelection();
    else if (action === 'close-defect-detail') closeDefectDetail();
    else if (action === 'focus-selection') focusSelection();
    else if (action === 'fault') {
      if (simulation.completed) {
        toast('任务已完成，请重新播放后再进行故障演练', 'error');
      } else if (simulation.alarm) {
        simulation.clearFault();
      } else if (simulation.triggerFault()) {
        simulation.playing = true;
      }
      updateReadouts();
    } else if (action === 'timeline-toggle') toggleTimeline();
    else if (action === 'timeline-play') {
      timelinePlaying = !timelinePlaying;
      if (timelinePlaying && timelineIndex < 0) setTimelineIndex(0);
      updateTimeline();
    } else if (action === 'export') exportFrame();
  }

  function onInput(event) {
    const control = event.target.dataset.droneControl;
    if (control === 'progress') {
      simulation.setProgress(Number(event.target.value) / 1000);
      simulation.playing = false;
      clearSelection();
      updateReadouts();
    } else if (control === 'timeline') {
      timelinePlaying = false;
      setTimelineIndex(Number(event.target.value));
    } else if (control === 'altitude') {
      simulation.setAltitude(Number(event.target.value));
      rebuildRoute();
    }
  }

  function onChange(event) {
    const control = event.target.dataset.droneControl;
    if (control === 'route') {
      simulation.setRoute(event.target.value);
      simulation.progress = 0.06;
      simulation.playing = !reducedMotion;
      rebuildRoute();
    } else if (control === 'facility') changeFacility(event.target.value);
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      takeOverCamera();
      camera.rotate(event.key === 'ArrowLeft' ? -0.12 : 0.12);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      takeOverCamera();
      camera.tiltBy(event.key === 'ArrowUp' ? 0.06 : -0.06);
    } else if (event.key === '+' || event.key === '=' || event.key === '-') {
      event.preventDefault();
      takeOverCamera();
      camera.zoomBy(event.key === '-' ? -0.08 : 0.08);
    } else if (event.code === 'Space') {
      event.preventDefault();
      togglePlayback();
    } else if (event.key === 'Home') {
      event.preventDefault();
      takeOverCamera();
      camera.setView('iso');
    } else if (event.key === 'Escape') {
      clearSelection();
    }
    updateReadouts();
  }

  function onPointerDown(event) {
    takeOverCamera();
    canvas.focus({ preventScroll: true });
    drag = {
      pointerId: event.pointerId,
      button: event.button,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false
    };
    canvas.setPointerCapture(event.pointerId);
    canvas.classList.add('is-dragging');
  }

  function onPointerMove(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.lastX;
    const deltaY = event.clientY - drag.lastY;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) drag.moved = true;
    if (drag.button === 2 || event.shiftKey) camera.panBy(deltaX, deltaY, currentScale());
    else camera.rotate(deltaX * 0.008);
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
  }

  function onPointerUp(event) {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const shouldPick = drag.button === 0 && !drag.moved;
    drag = null;
    canvas.classList.remove('is-dragging');
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (shouldPick) {
      suppressClickUntil = performance.now() + 400;
      const rect = canvas.getBoundingClientRect();
      const pickable = renderer.pickAt(event.clientX - rect.left, event.clientY - rect.top);
      if (pickable) selectObject(pickable);
      else clearSelection();
    }
    updateReadouts();
  }

  function onWheel(event) {
    event.preventDefault();
    takeOverCamera();
    camera.zoomBy(-event.deltaY * 0.0007);
  }

  function onContextMenu(event) {
    event.preventDefault();
  }

  function resize() {
    const rect = stage.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    renderer.resize(width, height, Math.min(2, window.devicePixelRatio || 1));
  }

  function loop(now) {
    if (disposed) return;
    const delta = Math.min(0.08, Math.max(0, (now - previousTime) / 1000));
    previousTime = now;
    if (simulation.playing) simulation.update(delta);
    if (autoTour) {
      tourElapsed += delta;
      if (tourElapsed >= TOUR_INTERVAL) {
        tourElapsed = 0;
        tourIndex = (tourIndex + 1) % TOUR_VIEWS.length;
        applyTourView();
      }
    }
    if (timelinePlaying && timeline?.events?.length) {
      timelineElapsed += delta;
      if (timelineElapsed >= 1.5) {
        timelineElapsed = 0;
        if (timelineIndex >= timeline.events.length - 1) timelinePlaying = false;
        else setTimelineIndex(timelineIndex + 1);
      }
    }
    const followedVehicle = camera.follow === 'vehicle'
      ? simulation.vehicles.find(vehicle => vehicle.id === camera.followVehicleId)
      : null;
    const vehiclePoint = followedVehicle
      ? sampleVehicleRoute(simulation.vehicleRouteData, followedVehicle.routeDistance).point
      : null;
    camera.update(delta, simulation.getDroneSample().point, vehiclePoint);
    simulation.healthMode = timelineIndex >= 0;
    simulation.healthGrade = currentTimelineEvent()?.grade || null;
    renderer.render({ simulation, camera, defects, selection, time: now / 1000 });
    if (simulation.alarm !== previousAlarm) {
      previousAlarm = simulation.alarm;
      toast(simulation.alarm ? '模拟车辆故障，警报与跟车停车已联动' : '模拟车辆故障已解除，路网恢复通行', simulation.alarm ? 'error' : 'success');
    }
    if (now - previousUiTime > 120) {
      updateReadouts();
      previousUiTime = now;
    }
    animationFrame = requestAnimationFrame(loop);
  }

  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  defectDetailOverlay.addEventListener('keydown', onDefectDetailKeyDown);
  defectDetailOverlay.addEventListener('click', onDefectDetailClick);
  canvas.addEventListener('keydown', onKeyDown);
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(stage);
  resize();
  updateReadouts();
  loadTimeline(initialFacility.id);
  animationFrame = requestAnimationFrame(loop);

  return {
    getState() {
      return {
        progress: simulation.progress,
        playing: simulation.playing,
        altitude: simulation.getTelemetry().altitude,
        camera: { view: camera.view, follow: camera.follow, followVehicleId: camera.followVehicleId },
        timelineIndex,
        timelinePlaying,
        healthGrade: simulation.healthGrade,
        eventCount: simulation.getEvents().length
      };
    },
    destroy() {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      defectPhotoZoom.destroy();
      root.removeEventListener('click', onClick);
      root.removeEventListener('input', onInput);
      root.removeEventListener('change', onChange);
      defectDetailOverlay.removeEventListener('keydown', onDefectDetailKeyDown);
      defectDetailOverlay.removeEventListener('click', onDefectDetailClick);
      defectDetailOverlay.remove();
      canvas.removeEventListener('keydown', onKeyDown);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
    }
  };
}

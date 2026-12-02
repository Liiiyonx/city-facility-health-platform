import { RISK_COLORS } from './config.js';
import { COMMUNITY_LAYOUT, ROAD_CENTERS, SITE_BOUNDS } from './geometry.js';
import { clamp, lerp, shadeColor } from './math.js';
import { activeWaypointIndex, sampleRoute, sampleVehicleRoute } from './route.js';

const TREES = [
  [-21.1, -14.5, 1.08], [-21.1, -7.2, 0.96], [-21.1, 0, 1.04], [-21.1, 7.2, 0.92], [-21.1, 14.5, 1.12],
  [21.1, -14.5, 1.02], [21.1, -7.2, 0.94], [21.1, 0, 1.08], [21.1, 7.2, 0.98], [21.1, 14.5, 1.04],
  [-17.5, -18.2, 1.02], [-10.5, -18.2, 0.9], [10.5, -18.2, 0.96], [17.5, -18.2, 1.06],
  [-17.5, 18.2, 0.96], [-10.5, 18.2, 0.88], [10.5, 18.2, 0.9], [17.5, 18.2, 1.04],
  [-8.05, -10.6, 0.78], [8.05, -10.6, 0.84], [-11.65, -10.6, 0.8], [11.65, -10.6, 0.86],
  [-8.05, 0, 0.82], [8.05, 0, 0.8], [-11.65, 0, 0.88], [11.65, 0, 0.84],
  [-8.05, 10.6, 0.86], [8.05, 10.6, 0.82], [-11.65, 10.6, 0.8], [11.65, 10.6, 0.9],
  [-2.7, -5.2, 0.7], [2.7, -5.2, 0.74], [-2.7, 5.2, 0.72], [2.7, 5.2, 0.7],
  [-5.2, 17.9, 0.68], [5.2, 17.9, 0.72], [-5.2, -17.9, 0.7], [5.2, -17.9, 0.68]
];

const DEFAULT_ROUTE_POINTS = [
  { x: -19.5, y: 0.08, z: -16.5 }, { x: 19.5, y: 0.08, z: -16.5 },
  { x: 19.5, y: 0.08, z: 16.5 }, { x: -19.5, y: 0.08, z: 16.5 },
  { x: -19.5, y: 0.08, z: -16.5 }
];

const PARKING_LOTS = [
  { x: -9.9, z: -10.6 }, { x: 9.9, z: -10.6 },
  { x: -9.9, z: 10.6 }, { x: 9.9, z: 10.6 }
];

const STREET_LAMPS = [
  [-2.9, -5.2], [2.9, -5.2], [-2.9, 5.2], [2.9, 5.2],
  [-9.9, -14.9], [9.9, -14.9], [-9.9, 14.9], [9.9, 14.9],
  [-18.2, -7.4], [18.2, -7.4], [-18.2, 7.4], [18.2, 7.4],
  [-7.2, -15.7], [7.2, -15.7], [-7.2, 15.7], [7.2, 15.7]
];

const DEFECT_LABELS = {
  crack: '裂缝', hollow: '空鼓', spall: '剥落', leak: '渗漏', corrosion: '腐蚀', sealant: '密封失效'
};

const TRAFFIC_INTERSECTIONS = [
  { id: 'north-gate', x: 0, z: -16.5 },
  { id: 'east-gate', x: 19.5, z: 0 },
  { id: 'south-gate', x: 0, z: 16.5 },
  { id: 'west-gate', x: -19.5, z: 0 }
];

function roundedRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function tint(color, factor) {
  return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
    ? shadeColor(color, factor)
    : color;
}

function finiteNumber(...values) {
  return values.find(value => Number.isFinite(Number(value)) && value !== null && value !== '');
}

function asPoint(value, fallback = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(value)) return { x: Number(value[0]) || 0, y: Number(value[1]) || 0, z: Number(value[2]) || 0 };
  if (!value || typeof value !== 'object') return fallback;
  return {
    x: Number(finiteNumber(value.x, fallback.x, 0)),
    y: Number(finiteNumber(value.y, fallback.y, 0)),
    z: Number(finiteNumber(value.z, fallback.z, 0))
  };
}

function defectPoint(defect, buildings) {
  const direct = defect.position || defect.point || defect.coordinates || (Number.isFinite(Number(defect.x)) ? defect : null);
  if (direct) return asPoint(direct, { x: 0, y: 2.4, z: 0 });
  const building = buildings.find(item => item.id === defect.buildingId || item.name === defect.buildingName);
  if (!building) return { x: 0, y: 2.4, z: 0 };
  return {
    x: Number(finiteNumber(defect.localX, building.x)),
    y: Number(finiteNumber(defect.worldY, defect.height, building.worldHeight * 0.56, 2.4)),
    z: Number(finiteNumber(defect.localZ, building.z + building.depth / 2 + 0.04))
  };
}

function pointInPolygon(x, y, points) {
  let inside = false;
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index, index += 1) {
    const currentPoint = points[index];
    const previousPoint = points[previous];
    const crosses = (currentPoint.y > y) !== (previousPoint.y > y)
      && x < (previousPoint.x - currentPoint.x) * (y - currentPoint.y) / ((previousPoint.y - currentPoint.y) || 1e-9) + currentPoint.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

function riskColor(defect) {
  const grade = defect.riskGrade ?? defect.riskLevel ?? defect.risk ?? defect.grade ?? defect.severity;
  const normalized = String(grade ?? 'III').toUpperCase();
  if (RISK_COLORS[normalized]) return RISK_COLORS[normalized];
  if (['高', '严重', 'HIGH', 'CRITICAL'].includes(normalized)) return RISK_COLORS.IV;
  if (['中', 'MEDIUM', 'MODERATE'].includes(normalized)) return RISK_COLORS.III;
  if (['低', 'LOW'].includes(normalized)) return RISK_COLORS.I;
  const numeric = Number(grade);
  if (Number.isFinite(numeric)) return numeric >= 0.75 ? RISK_COLORS.IV : numeric >= 0.5 ? RISK_COLORS.III : numeric >= 0.25 ? RISK_COLORS.II : RISK_COLORS.I;
  return RISK_COLORS.III;
}

export function createSceneRenderer(ctx) {
  let width = 0;
  let height = 0;
  let scale = 16;
  let pixelRatio = 1;
  let camera = null;
  let state = {};
  let selection = null;
  let pickables = [];

  function project(point) {
    return camera.project(point, width, height, scale);
  }

  function isSelected(type, data) {
    if (!selection) return false;
    if (selection === data) return true;
    if (selection.type && selection.type !== type) return false;
    const selectedId = selection.id ?? selection.data?.id;
    const normalizeId = value => String(value).replace(/[—–_-]/g, '').toLowerCase();
    const ownId = data.id ?? (type === 'drone' ? 'UAV-01' : undefined);
    return selectedId !== undefined && ownId !== undefined && normalizeId(selectedId) === normalizeId(ownId);
  }

  function addPickable(type, data, shape) {
    pickables.push({ type, id: data.id, data, ...shape });
  }

  function polygon(points, fill, stroke = '', lineWidth = 1) {
    if (!points.length) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) ctx.lineTo(points[index].x, points[index].y);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  function line3d(a, b, color, lineWidth = 1, dash = []) {
    const start = project(a);
    const end = project(b);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawBox3d(x, y, z, boxWidth, boxDepth, boxHeight, colors, outline = 'rgba(7,24,31,.48)') {
    const a = { x: x - boxWidth / 2, y, z: z - boxDepth / 2 };
    const b = { x: x + boxWidth / 2, y, z: z - boxDepth / 2 };
    const c = { x: x + boxWidth / 2, y, z: z + boxDepth / 2 };
    const d = { x: x - boxWidth / 2, y, z: z + boxDepth / 2 };
    const faces = [
      { a: b, b: c, color: colors[0] }, { a: c, b: d, color: colors[1] },
      { a: d, b: a, color: colors[2] }, { a: a, b: b, color: colors[3] }
    ].map(face => ({ ...face, depth: (project(face.a).depth + project(face.b).depth) / 2 }))
      .sort((left, right) => left.depth - right.depth);
    for (const face of faces) {
      polygon([
        project(face.a), project(face.b),
        project({ ...face.b, y: y + boxHeight }), project({ ...face.a, y: y + boxHeight })
      ], face.color, outline, 0.65);
    }
    polygon([
      project({ ...a, y: y + boxHeight }), project({ ...b, y: y + boxHeight }),
      project({ ...c, y: y + boxHeight }), project({ ...d, y: y + boxHeight })
    ], colors[4] || tint(colors[0], 1.15), 'rgba(208,231,230,.32)', 0.7);
  }

  function groundRect(x, z, rectWidth, rectDepth, fill, stroke = '', y = 0.04) {
    polygon([
      project({ x: x - rectWidth / 2, y, z: z - rectDepth / 2 }),
      project({ x: x + rectWidth / 2, y, z: z - rectDepth / 2 }),
      project({ x: x + rectWidth / 2, y, z: z + rectDepth / 2 }),
      project({ x: x - rectWidth / 2, y, z: z + rectDepth / 2 })
    ], fill, stroke, 0.8);
  }

  function vehicleRoadPoints() {
    const samples = state.vehicleRouteData?.samples || state.vehicleRouteData?.points;
    if (Array.isArray(samples) && samples.length > 1) {
      const points = samples.map(sample => project({ ...asPoint(sample), y: 0.075 }));
      if (state.vehicleRouteData?.closed !== false && Math.hypot(points[0].x - points[points.length - 1].x, points[0].y - points[points.length - 1].y) > 1) {
        points.push(points[0]);
      }
      return points;
    }
    return DEFAULT_ROUTE_POINTS.map(project);
  }

  function strokeScreenPath(points, color, lineWidth, dash = []) {
    if (points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length; index += 1) ctx.lineTo(points[index].x, points[index].y);
    if (points.length > 2) ctx.closePath();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawSignalHead(x, z, signalState) {
    const unit = scale / 17;
    const base = project({ x, y: 0.1, z });
    const top = project({ x, y: 2.05, z });
    ctx.beginPath();
    ctx.ellipse(base.x + 2 * unit, base.y + unit, 4 * unit, 2 * unit, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(1,12,16,.35)';
    ctx.fill();
    line3d({ x, y: 0.1, z }, { x, y: 2.05, z }, '#637b7d', 2.1 * unit);
    ctx.save();
    ctx.translate(top.x, top.y);
    const headWidth = 7 * unit;
    const headHeight = 16.5 * unit;
    roundedRect(ctx, -headWidth / 2, -headHeight / 2, headWidth, headHeight, 2.2 * unit);
    ctx.fillStyle = '#132a30';
    ctx.fill();
    ctx.strokeStyle = '#779294';
    ctx.lineWidth = 0.8 * unit;
    ctx.stroke();
    const lamps = [
      { y: -5.1, state: 'red', color: '#ff6b6b' },
      { y: 0, state: 'yellow', color: '#f2b65f' },
      { y: 5.1, state: 'green', color: '#55e6c4' }
    ];
    for (const lamp of lamps) {
      const on = signalState === lamp.state;
      ctx.beginPath();
      ctx.arc(0, lamp.y * unit, 2.05 * unit, 0, Math.PI * 2);
      ctx.fillStyle = on ? lamp.color : '#294146';
      ctx.shadowColor = on ? lamp.color : 'transparent';
      ctx.shadowBlur = on ? 6 * unit : 0;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(207,226,222,.28)';
      ctx.lineWidth = 0.5 * unit;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawTrafficLights(simulationTime) {
    const configured = Array.isArray(state.trafficLights) && state.trafficLights.length
      ? state.trafficLights
      : Array.isArray(state.trafficSignals) && state.trafficSignals.length ? state.trafficSignals : null;
    const nsGreen = Math.floor(Math.max(0, simulationTime) / 6) % 2 === 0;
    const intersections = (configured || TRAFFIC_INTERSECTIONS).slice(0, 4);
    for (const intersection of intersections) {
      if (!Number.isFinite(Number(intersection.x)) || !Number.isFinite(Number(intersection.z))) continue;
      const x = Number(intersection.x);
      const z = Number(intersection.z);
      const horizontal = intersection.horizontal || (nsGreen ? 'red' : 'green');
      const vertical = intersection.vertical || (nsGreen ? 'green' : 'red');
      drawSignalHead(x - 0.62, z - 0.62, horizontal);
      drawSignalHead(x + 0.62, z + 0.62, vertical);
    }
  }

  function drawLamp(x, z) {
    const base = project({ x, y: 0.08, z });
    const arm = project({ x: x + 0.42, y: 3.08, z });
    line3d({ x, y: 0.08, z }, { x, y: 3.1, z }, '#6c8588', 1.8);
    line3d({ x, y: 3.08, z }, { x: x + 0.42, y: 3.08, z }, '#6c8588', 1.5);
    ctx.beginPath();
    ctx.arc(arm.x, arm.y, 2.3 * scale / 17, 0, Math.PI * 2);
    ctx.fillStyle = '#d9e7c6';
    ctx.shadowColor = 'rgba(213,235,188,.65)';
    ctx.shadowBlur = 7 * scale / 17;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.ellipse(base.x, base.y, 3.4 * scale / 17, 1.7 * scale / 17, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(2,12,16,.35)';
    ctx.fill();
  }

  function drawBench(x, z, rotation = 0) {
    const unit = scale / 17;
    const screen = project({ x, y: 0.38, z });
    ctx.save();
    ctx.translate(screen.x, screen.y);
    ctx.rotate(rotation);
    ctx.fillStyle = '#826d50';
    roundedRect(ctx, -7 * unit, -2 * unit, 14 * unit, 3 * unit, unit);
    ctx.fill();
    ctx.fillStyle = '#465d61';
    ctx.fillRect(-5 * unit, 0, 1.4 * unit, 4 * unit);
    ctx.fillRect(3.6 * unit, 0, 1.4 * unit, 4 * unit);
    ctx.restore();
  }

  function drawShrub(x, z, size = 1, baseY = 0) {
    const screen = project({ x, y: baseY + 0.35 * size, z });
    const radius = 4.5 * scale / 17 * size;
    const gradient = ctx.createRadialGradient(screen.x - radius * 0.4, screen.y - radius * 0.4, 1, screen.x, screen.y, radius);
    gradient.addColorStop(0, '#6c9b78');
    gradient.addColorStop(1, '#285645');
    ctx.beginPath();
    ctx.ellipse(screen.x, screen.y, radius * 1.4, radius * 0.65, 0, 0, Math.PI * 2);
    ctx.fillStyle = gradient;
    ctx.fill();
  }

  function drawParkingLot(lot, index) {
    groundRect(lot.x, lot.z, 3.7, 5.3, '#263f47', 'rgba(112,147,150,.34)', 0.08);
    for (let stall = 0; stall < 3; stall += 1) {
      const z = lot.z - 1.75 + stall * 1.75;
      line3d({ x: lot.x - 1.55, y: 0.1, z }, { x: lot.x - 0.35, y: 0.1, z }, 'rgba(183,204,199,.52)', 0.85);
      line3d({ x: lot.x + 0.35, y: 0.1, z }, { x: lot.x + 1.55, y: 0.1, z }, 'rgba(183,204,199,.52)', 0.85);
      if ((stall + index) % 3 !== 1) {
        const carColor = (stall + index) % 2 ? '#91a9ac' : '#607e88';
        drawBox3d(lot.x - 0.95, 0.12, z + 0.62, 1.15, 2.05, 0.55, [carColor, tint(carColor, 0.7), tint(carColor, 1.08), tint(carColor, 0.86), '#9db4b4']);
        drawBox3d(lot.x - 0.95, 0.68, z + 0.62, 0.92, 1.05, 0.35, ['#294b58', '#1c3541', '#527681', '#6b8d93', '#89a6a8']);
      }
    }
    if (index % 2 === 0) {
      drawBox3d(lot.x + 1.65, 0.08, lot.z - 2.1, 0.38, 0.55, 1.05, ['#3e656a', '#294950', '#5d8284', '#779797', '#a3b8b4']);
      line3d({ x: lot.x + 1.65, y: 1.05, z: lot.z - 2.1 }, { x: lot.x + 1.15, y: 0.85, z: lot.z - 1.7 }, '#55e6c4', 1.1);
    }
  }

  function drawPlaza(x, z, index) {
    groundRect(x, z, 8.4, 2.5, '#476368', 'rgba(147,177,176,.38)', 0.09);
    for (let tile = -3; tile <= 3; tile += 1) {
      line3d({ x: x + tile * 1.05, y: 0.11, z: z - 1.1 }, { x: x + tile * 1.05, y: 0.11, z: z + 1.1 }, 'rgba(187,205,197,.18)', 0.65);
    }
    for (const offset of [-3.2, 3.2]) {
      drawBench(x + offset, z + 0.5, index ? -0.18 : 0.18);
      drawShrub(x + offset, z - 0.65, 0.8);
    }
    if (index === 1) {
      const center = project({ x, y: 0.16, z });
      const radius = 10 * scale / 17;
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, radius * 1.35, radius * 0.58, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#214b57';
      ctx.fill();
      ctx.strokeStyle = '#9bb8b4';
      ctx.lineWidth = 2.2 * scale / 17;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, radius * 0.95, radius * 0.38, 0, 0, Math.PI * 2);
      const water = ctx.createRadialGradient(center.x - radius * 0.2, center.y - radius * 0.1, 1, center.x, center.y, radius);
      water.addColorStop(0, '#7ed6d2');
      water.addColorStop(1, '#2a7a89');
      ctx.fillStyle = water;
      ctx.fill();
      line3d({ x, y: 0.18, z }, { x, y: 1.15, z }, 'rgba(174,238,230,.78)', 1.5);
      const jet = project({ x, y: 1.25, z });
      ctx.beginPath();
      ctx.arc(jet.x, jet.y, 2 * scale / 17, 0, Math.PI * 2);
      ctx.fillStyle = '#baf4e9';
      ctx.fill();
    }
  }

  function drawGatehouse() {
    const x = 3.4;
    const z = 18.2;
    drawBox3d(x, 0.08, z, 2.3, 1.65, 1.75, ['#657d80', '#405b63', '#819697', '#9aadaa', '#b4c2bd']);
    drawBox3d(x, 1.84, z, 2.65, 1.95, 0.18, ['#354f57', '#243c45', '#516c72', '#6b8588', '#8ba19f']);
    polygon([
      project({ x: x - 0.85, y: 0.5, z: z - 0.84 }), project({ x: x + 0.85, y: 0.5, z: z - 0.84 }),
      project({ x: x + 0.85, y: 1.55, z: z - 0.84 }), project({ x: x - 0.85, y: 1.55, z: z - 0.84 })
    ], '#21414d', '#7aa3a7', 0.8);
    line3d({ x: 1.9, y: 0.95, z: 17.35 }, { x: 5.6, y: 0.95, z: 17.35 }, '#d6d8c5', 2);
  }

  function drawFence() {
    const west = SITE_BOUNDS.west + 0.7;
    const east = SITE_BOUNDS.east - 0.7;
    const north = SITE_BOUNDS.north + 0.7;
    const south = SITE_BOUNDS.south - 0.7;
    const gate = 2.6;
    const segments = [
      [{ x: west, z: south }, { x: -gate, z: south }],
      [{ x: gate, z: south }, { x: east, z: south }],
      [{ x: east, z: south }, { x: east, z: north }],
      [{ x: east, z: north }, { x: west, z: north }],
      [{ x: west, z: north }, { x: west, z: south }]
    ];
    for (const [start, end] of segments) {
      const length = Math.hypot(end.x - start.x, end.z - start.z);
      const posts = Math.ceil(length / 1.7);
      for (let index = 0; index <= posts; index += 1) {
        const t = index / posts;
        const x = lerp(start.x, end.x, t);
        const z = lerp(start.z, end.z, t);
        line3d({ x, y: 0.05, z }, { x, y: 1.05, z }, '#70898b', 1.25);
      }
      for (const y of [0.46, 0.9]) {
        line3d({ x: start.x, y, z: start.z }, { x: end.x, y, z: end.z }, 'rgba(133,163,161,.64)', 0.9);
      }
    }
    for (const x of [-gate, gate]) {
      drawBox3d(x, 0.05, south, 0.32, 0.32, 1.55, ['#657d80', '#405c63', '#779093', '#8ca1a0', '#a4b4b0']);
    }
    drawGatehouse();
  }

  function drawGround(simulationTime) {
    const { west, east, north, south } = SITE_BOUNDS;
    const corners = [
      { x: west, y: 0, z: north }, { x: east, y: 0, z: north },
      { x: east, y: 0, z: south }, { x: west, y: 0, z: south }
    ];
    const bottom = corners.map(point => project({ ...point, y: -0.85 }));
    polygon([bottom[1], bottom[2], corners[2], corners[1]], '#0c2732');
    polygon([bottom[2], bottom[3], corners[3], corners[2]], '#102f39');
    polygon(corners.map(project), '#1c414a', '#42666b', 1.25);

    ctx.save();
    ctx.globalAlpha = 0.2;
    for (let x = west + 2; x < east; x += 2) line3d({ x, y: 0.02, z: north + 1 }, { x, y: 0.02, z: south - 1 }, '#4b6b6d', 0.5);
    for (let z = north + 2; z < south; z += 2) line3d({ x: west + 1, y: 0.02, z }, { x: east - 1, y: 0.02, z }, '#4b6b6d', 0.5);
    ctx.restore();

    for (const building of COMMUNITY_LAYOUT) {
      groundRect(building.x, building.z, 6.6, 7.25, '#2b554b', 'rgba(100,143,111,.36)');
    }
    groundRect(0, north + 1.4, 43, 2.7, '#2d584b', 'rgba(100,143,111,.3)');
    groundRect(0, south - 1.4, 43, 2.7, '#2d584b', 'rgba(100,143,111,.3)');

    for (const x of ROAD_CENTERS.vertical) {
      const width = x === 0 ? 4.8 : 4;
      groundRect(x, 0, width + 0.8, 33.8, '#6a817e', 'rgba(137,163,158,.22)', 0.045);
      groundRect(x, 0, width, 33.2, '#4b6267', '', 0.065);
    }
    for (const z of ROAD_CENTERS.horizontal) {
      groundRect(0, z, 40.2, 5, '#6a817e', 'rgba(137,163,158,.22)', 0.05);
      groundRect(0, z, 39.5, 4.2, '#4b6267', '', 0.075);
    }

    const loop = vehicleRoadPoints();
    strokeScreenPath(loop, '#718783', 3.9 * scale);
    strokeScreenPath(loop, '#4b6267', 3.1 * scale);
    strokeScreenPath(loop, 'rgba(179,196,186,.62)', Math.max(0.85, scale / 17), [6, 9]);

    ctx.save();
    ctx.globalAlpha = 0.7;
    for (let z = -14.5; z <= 14.5; z += 2.4) {
      if (Math.abs(z) > 3.2) line3d({ x: 0, y: 0.1, z }, { x: 0, y: 0.1, z: z + 1.15 }, '#c1cfc3', 1.1);
      if (Math.abs(z) > 3.2) {
        line3d({ x: -9.9, y: 0.1, z }, { x: -9.9, y: 0.1, z: z + 1 }, '#aabdb4', 0.9);
        line3d({ x: 9.9, y: 0.1, z }, { x: 9.9, y: 0.1, z: z + 1 }, '#aabdb4', 0.9);
      }
    }
    for (let x = -17.5; x <= 17.5; x += 2.4) {
      if (Math.abs(x) > 2.7) {
        for (const z of ROAD_CENTERS.horizontal) line3d({ x, y: 0.1, z }, { x: x + 1.1, y: 0.1, z }, '#c1cfc3', 1.05);
      }
    }
    ctx.restore();

    for (const intersection of TRAFFIC_INTERSECTIONS) {
      const horizontal = intersection.id === 'north-gate' || intersection.id === 'south-gate';
      for (let stripe = -2; stripe <= 2; stripe += 1) {
        if (horizontal) {
          line3d({ x: intersection.x + stripe * 0.5, y: 0.11, z: intersection.z - 1.3 }, { x: intersection.x + stripe * 0.5, y: 0.11, z: intersection.z - 0.55 }, 'rgba(224,232,218,.76)', 1.8);
        } else {
          line3d({ x: intersection.x - 1.3, y: 0.11, z: intersection.z + stripe * 0.5 }, { x: intersection.x - 0.55, y: 0.11, z: intersection.z + stripe * 0.5 }, 'rgba(224,232,218,.76)', 1.8);
        }
      }
    }

    PARKING_LOTS.forEach(drawParkingLot);
    drawPlaza(-9.9, 17.5, 0);
    drawPlaza(0, 17.5, 1);
    drawPlaza(9.9, 17.5, 2);
    drawPlaza(-9.9, -17.5, 2);
    drawPlaza(0, -17.5, 0);
    drawPlaza(9.9, -17.5, 1);

    STREET_LAMPS.forEach(([x, z]) => drawLamp(x, z));
    drawTrafficLights(simulationTime);
    drawFence();

    const pad = [
      { x: -21.55, y: 0.13, z: 15.35 }, { x: -19.55, y: 0.13, z: 15.35 },
      { x: -19.55, y: 0.13, z: 17.55 }, { x: -21.55, y: 0.13, z: 17.55 }
    ];
    polygon(pad.map(project), '#21434a', '#4dd6bb', 1.5);
    const center = project({ x: -20.55, y: 0.15, z: 16.45 });
    ctx.beginPath();
    ctx.ellipse(center.x, center.y, 8 * scale / 17, 4 * scale / 17, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(77,214,187,.72)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(center.x - 4 * scale / 17, center.y);
    ctx.lineTo(center.x + 4 * scale / 17, center.y);
    ctx.moveTo(center.x, center.y - 3.5 * scale / 17);
    ctx.lineTo(center.x, center.y + 3.5 * scale / 17);
    ctx.stroke();
    ctx.font = `${Math.max(8, 9 * scale / 17)}px ui-monospace, monospace`;
    ctx.fillStyle = '#7ce7d0';
    ctx.textAlign = 'center';
    ctx.fillText('H', center.x, center.y - 7 * scale / 17);
  }

  function drawFaceWindows(a, b, building, faceIndex) {
    const baseY = building.baseY ?? 0.3;
    const topY = building.topY ?? building.worldHeight;
    const usableHeight = topY - baseY;
    const floors = building.floors;
    const edgeLength = Math.hypot(b.x - a.x, b.z - a.z);
    const columns = clamp(Math.round(edgeLength / 1.02), 4, 8);
    const detailed = scale >= 9.5;
    const bottomA = project({ ...a, y: baseY });
    const bottomB = project({ ...b, y: baseY });
    const topA = project({ ...a, y: topY });
    const topB = project({ ...b, y: topY });
    const pointAt = (u, v) => ({
      x: lerp(lerp(bottomA.x, bottomB.x, u), lerp(topA.x, topB.x, u), v),
      y: lerp(lerp(bottomA.y, bottomB.y, u), lerp(topA.y, topB.y, u), v)
    });
    const worldAt = (u, y) => ({ x: lerp(a.x, b.x, u), y, z: lerp(a.z, b.z, u) });

    for (let row = 0; row < floors; row += 1) {
      const bandY = baseY + usableHeight * row / floors;
      line3d(worldAt(0, bandY), worldAt(1, bandY), 'rgba(16,40,48,.42)', detailed ? 0.8 : 0.5);
      for (let column = 0; column < columns; column += 1) {
        const u0 = (column + 0.16) / columns;
        const u1 = (column + 0.84) / columns;
        const v0 = (row + 0.24) / floors;
        const v1 = (row + 0.76) / floors;
        polygon([pointAt(u0, v0), pointAt(u1, v0), pointAt(u1, v1), pointAt(u0, v1)], 'rgba(15,37,45,.8)', 'rgba(184,211,210,.2)', 0.45);
        const inset = 0.045 / columns;
        const glass = [
          pointAt(u0 + inset, v0 + 0.025 / floors), pointAt(u1 - inset, v0 + 0.025 / floors),
          pointAt(u1 - inset, v1 - 0.025 / floors), pointAt(u0 + inset, v1 - 0.025 / floors)
        ];
        const warm = (row * 3 + column + faceIndex + building.id.length) % 7 === 0;
        polygon(glass, warm ? 'rgba(246,205,137,.62)' : `rgba(${building.glass.slice(1)},.5)`);
        if (detailed) {
          polygon([
            pointAt(u0 - 0.025 / columns, v0 - 0.02 / floors), pointAt(u1 + 0.025 / columns, v0 - 0.02 / floors),
            pointAt(u1 + 0.025 / columns, v0 + 0.015 / floors), pointAt(u0 - 0.025 / columns, v0 + 0.015 / floors)
          ], building.trim || 'rgba(190,207,203,.48)');
          line3d(worldAt((u0 + u1) / 2, bandY + usableHeight * 0.25 / floors), worldAt((u0 + u1) / 2, bandY + usableHeight * 0.75 / floors), 'rgba(202,222,219,.3)', 0.45);
        }
      }
    }

    if (detailed && building.architectureStyle === 'tower') {
      for (let column = 0; column <= columns; column += 1) {
        const u = column / columns;
        line3d(worldAt(u, baseY), worldAt(u, topY), 'rgba(205,222,217,.2)', 0.75);
      }
    }
  }

  function drawRoofUnit(x, y, z, unitWidth, unitDepth, unitHeight) {
    drawBox3d(x, y, z, unitWidth, unitDepth, unitHeight, ['#819397', '#647a81', '#93a4a6', '#a5b2b2', '#b9c5c3']);
    if (scale < 9) return;
    for (let index = 0; index < 4; index += 1) {
      const offset = -unitWidth * 0.32 + index * unitWidth * 0.21;
      line3d(
        { x: x + offset, y: y + unitHeight * 0.42, z: z + unitDepth / 2 + 0.01 },
        { x: x + offset, y: y + unitHeight * 0.82, z: z + unitDepth / 2 + 0.01 },
        'rgba(31,56,62,.55)', 0.8
      );
    }
    const fan = project({ x, y: y + unitHeight + 0.02, z });
    ctx.beginPath();
    ctx.ellipse(fan.x, fan.y, unitWidth * scale * 0.22, unitDepth * scale * 0.11, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(46,70,75,.58)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  function drawRoofTank(x, y, z) {
    const bottom = project({ x, y, z });
    const top = project({ x, y: y + 1.25, z });
    const radius = 0.72 * scale;
    const gradient = ctx.createLinearGradient(bottom.x - radius, bottom.y, bottom.x + radius, top.y);
    gradient.addColorStop(0, '#6f858b');
    gradient.addColorStop(0.48, '#b4c2c1');
    gradient.addColorStop(1, '#74898e');
    ctx.beginPath();
    ctx.moveTo(bottom.x - radius, bottom.y);
    ctx.lineTo(top.x - radius, top.y);
    ctx.quadraticCurveTo(top.x, top.y + radius * 0.42, top.x + radius, top.y);
    ctx.lineTo(bottom.x + radius, bottom.y);
    ctx.quadraticCurveTo(bottom.x, bottom.y - radius * 0.36, bottom.x - radius, bottom.y);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.strokeStyle = 'rgba(218,234,230,.42)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    for (const level of [0.28, 0.82]) {
      const band = project({ x, y: y + 1.25 * level, z });
      ctx.beginPath();
      ctx.ellipse(band.x, band.y, radius, radius * 0.32, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(42,68,75,.45)';
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(top.x, top.y, radius, radius * 0.32, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#aebdbc';
    ctx.fill();
    ctx.strokeStyle = '#d3dfdc';
    ctx.stroke();
  }

  function drawSolarPanel(x, y, z, panelWidth = 1.8, panelDepth = 1.05) {
    const tilt = 0.28;
    const points = [
      { x: x - panelWidth / 2, y, z: z - panelDepth / 2 },
      { x: x + panelWidth / 2, y, z: z - panelDepth / 2 },
      { x: x + panelWidth / 2, y: y + tilt, z: z + panelDepth / 2 },
      { x: x - panelWidth / 2, y: y + tilt, z: z + panelDepth / 2 }
    ];
    polygon(points.map(project), '#264f68', '#8cb3c1', 0.8);
    for (let index = 1; index < 4; index += 1) {
      const u = index / 4;
      line3d(
        { x: lerp(points[0].x, points[1].x, u), y: lerp(points[0].y, points[1].y, u), z: lerp(points[0].z, points[1].z, u) },
        { x: lerp(points[3].x, points[2].x, u), y: lerp(points[3].y, points[2].y, u), z: lerp(points[3].z, points[2].z, u) },
        'rgba(132,183,202,.48)', 0.5
      );
    }
    line3d(
      { x: lerp(points[0].x, points[3].x, 0.5), y: lerp(points[0].y, points[3].y, 0.5), z: lerp(points[0].z, points[3].z, 0.5) },
      { x: lerp(points[1].x, points[2].x, 0.5), y: lerp(points[1].y, points[2].y, 0.5), z: lerp(points[1].z, points[2].z, 0.5) },
      'rgba(132,183,202,.48)', 0.5
    );
  }

  function drawBuildingMass(x, z, bw, bd, baseY, topY, building, faceOffset = 0) {
    const a = { x: x - bw / 2, y: baseY, z: z - bd / 2 };
    const b = { x: x + bw / 2, y: baseY, z: z - bd / 2 };
    const c = { x: x + bw / 2, y: baseY, z: z + bd / 2 };
    const d = { x: x - bw / 2, y: baseY, z: z + bd / 2 };
    const faces = [{ a: b, b: c }, { a: c, b: d }, { a: d, b: a }, { a: a, b: b }].map((face, index) => {
      const edgeX = face.b.x - face.a.x;
      const edgeZ = face.b.z - face.a.z;
      const edgeLength = Math.hypot(edgeX, edgeZ) || 1;
      const light = Math.max(0, (edgeZ / edgeLength) * -0.58 + (-edgeX / edgeLength) * 0.72);
      return {
        ...face,
        index: index + faceOffset,
        color: tint(building.body || '#789099', 0.77 + light * 0.32),
        depth: (project(face.a).depth + project(face.b).depth) / 2
      };
    }).sort((left, right) => left.depth - right.depth);

    for (const face of faces) {
      const facePoints = [
        project(face.a), project(face.b), project({ ...face.b, y: topY }), project({ ...face.a, y: topY })
      ];
      polygon(facePoints, face.color, 'rgba(8,27,33,.52)', 0.85);
      addPickable('building', building, { shape: 'polygon', points: facePoints, depth: face.depth });
      drawFaceWindows(face.a, face.b, {
        ...building,
        baseY,
        topY,
        floors: Math.max(1, Math.round((topY - baseY) / 1.35))
      }, face.index);
      line3d(face.a, { ...face.a, y: topY }, 'rgba(196,218,215,.26)', 0.8);
      line3d(face.b, { ...face.b, y: topY }, 'rgba(196,218,215,.26)', 0.8);
    }

    if (topY === building.worldHeight) {
      polygon([
        project({ ...a, y: topY }), project({ ...b, y: topY }), project({ ...c, y: topY }), project({ ...d, y: topY })
      ], building.roof || '#93a7aa', 'rgba(205,224,220,.55)', 1);
    }
  }

  function drawBalcony(x, z, front, bd, y, index) {
    const balconyZ = z + front * (bd / 2 + 0.18);
    const railZ = z + front * (bd / 2 + 0.52);
    const width = 2.15;
    drawBox3d(x, y, balconyZ, width, 0.62, 0.12, ['#586f75', '#405a62', '#71868a', '#819598', '#9aabaa']);
    polygon([
      project({ x: x - width / 2, y: y + 0.16, z: railZ }),
      project({ x: x + width / 2, y: y + 0.16, z: railZ }),
      project({ x: x + width / 2, y: y + 0.72, z: railZ }),
      project({ x: x - width / 2, y: y + 0.72, z: railZ })
    ], 'rgba(113,169,177,.24)', 'rgba(189,211,208,.66)', 0.65);
    line3d({ x: x - width / 2, y: y + 0.72, z: railZ }, { x: x + width / 2, y: y + 0.72, z: railZ }, 'rgba(207,226,221,.68)', 0.8);
    for (const offset of [-width / 2, 0, width / 2]) {
      line3d({ x: x + offset, y: y + 0.12, z: railZ }, { x: x + offset, y: y + 0.72, z: railZ }, 'rgba(189,211,208,.48)', 0.6);
    }
    if (index % 2 === 0) drawShrub(x + width * 0.28, balconyZ + front * 0.08, 0.35, y + 0.12);
  }

  function drawHelipad(x, y, z, radius = 1.05) {
    const center = project({ x, y, z });
    ctx.beginPath();
    ctx.ellipse(center.x, center.y, radius * scale, radius * scale * 0.38, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#3b5c62';
    ctx.fill();
    ctx.strokeStyle = '#d6e8d9';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = `700 ${Math.max(10, 14 * scale / 17)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e3f4e8';
    ctx.fillText('H', center.x, center.y + 4 * scale / 17);
  }

  function drawRoofGarden(x, y, z, width, depth) {
    groundRect(x, z, width, depth, '#3c6a55', 'rgba(130,177,132,.4)', y);
    for (let index = 0; index < 4; index += 1) {
      drawShrub(x - width * 0.32 + index * width * 0.21, z + (index % 2 ? 0.35 : -0.25), 0.45, y);
    }
  }

  function drawBuilding(building) {
    const healthGrade = state.healthMode ? String(state.healthGrade || 'I').toUpperCase() : '';
    const healthColor = RISK_COLORS[healthGrade];
    building = healthColor ? { ...building, body: tint(healthColor, 0.58), roof: tint(healthColor, 0.7) } : building;
    const x = Number(building.x) || 0;
    const z = Number(building.z) || 0;
    const bw = Number(building.width) || 5.6;
    const bd = Number(building.depth) || 6.2;
    const bh = Number(building.worldHeight) || clamp(Number(building.height || 54) / 4.8, 5.2, 18);
    const floors = Number(building.floors) || clamp(Math.round(bh / 1.35), 4, 16);
    const baseY = 0.28;
    const podiumY = 1.35;
    const detailed = scale >= 9.5;
    const selected = isSelected('building', building);
    const style = building.architectureStyle || 'tower';
    const inset = Number(building.towerInset) || 0.3;
    const setbackY = style === 'stepped' ? podiumY + (bh - podiumY) * 0.58 : bh;
    const upperWidth = bw - inset * 2;
    const upperDepth = bd - inset * 2;
    const front = Number(building.front) || (z < 0 ? 1 : -1);
    const footprint = [
      { x: x - bw / 2 - 0.3, y: 0.03, z: z - bd / 2 - 0.3 },
      { x: x + bw / 2 + 0.3, y: 0.03, z: z - bd / 2 - 0.3 },
      { x: x + bw / 2 + 0.3, y: 0.03, z: z + bd / 2 + 0.3 },
      { x: x - bw / 2 - 0.3, y: 0.03, z: z + bd / 2 + 0.3 }
    ];
    polygon(footprint.map(point => project({ ...point, x: point.x + 0.6, z: point.z + 0.45 })), 'rgba(2,13,18,.3)');
    drawBox3d(x, 0.02, z, bw + 0.55, bd + 0.55, baseY, ['#405b64', '#304b54', '#506970', '#5c757b', '#70878a']);
    drawBuildingMass(x, z, bw, bd, baseY, podiumY, { ...building, worldHeight: bh, floors: 1 }, 0);
    if (style === 'stepped') {
      drawBuildingMass(x, z, bw, bd, podiumY, setbackY, { ...building, worldHeight: bh }, 1);
      drawBuildingMass(x, z, upperWidth, upperDepth, setbackY, bh, { ...building, worldHeight: bh }, 2);
    } else {
      drawBuildingMass(x, z, bw, bd, podiumY, bh, { ...building, worldHeight: bh }, 1);
    }

    const roofY = bh + 0.08;
    const roofWidth = style === 'stepped' ? upperWidth : bw;
    const roofDepth = style === 'stepped' ? upperDepth : bd;
    drawBox3d(x, roofY, z - roofDepth / 2 + 0.12, roofWidth + 0.08, 0.24, 0.32, ['#6d8389', '#506971', '#82979a', '#98a8a8', '#b4c1be']);
    drawBox3d(x, roofY, z + roofDepth / 2 - 0.12, roofWidth + 0.08, 0.24, 0.32, ['#6d8389', '#506971', '#82979a', '#98a8a8', '#b4c1be']);
    drawBox3d(x - roofWidth / 2 + 0.12, roofY, z, 0.24, roofDepth, 0.32, ['#6d8389', '#506971', '#82979a', '#98a8a8', '#b4c1be']);
    drawBox3d(x + roofWidth / 2 - 0.12, roofY, z, 0.24, roofDepth, 0.32, ['#6d8389', '#506971', '#82979a', '#98a8a8', '#b4c1be']);

    const equipmentY = bh + 0.4;
    if (building.roofType === 'tank') {
      drawRoofTank(x - 0.9, equipmentY, z - 0.35);
      drawRoofUnit(x + 1.05, equipmentY, z + 0.7, 1.05, 0.85, 0.48);
    } else if (building.roofType === 'solar') {
      for (const offset of [-1.05, 0.75]) drawSolarPanel(x + offset, equipmentY, z - 0.45, 1.55, 1.2);
      drawRoofGarden(x - 0.7, equipmentY, z + 1.15, 2.6, 0.75);
      drawRoofUnit(x + 1.25, equipmentY, z + 1.05, 1.05, 0.75, 0.5);
    } else if (building.roofType === 'helipad') {
      drawHelipad(x, equipmentY, z, Math.min(1.35, roofWidth * 0.25));
      drawRoofUnit(x + roofWidth * 0.32, equipmentY, z - roofDepth * 0.28, 0.9, 0.75, 0.45);
    } else {
      drawRoofUnit(x - 1.05, equipmentY, z - 0.35, 1.45, 1.05, 0.58);
      drawRoofUnit(x + 1.1, equipmentY, z + 0.55, 1.1, 0.9, 0.46);
      drawRoofGarden(x, equipmentY, z + 1.45, 2.4, 0.65);
    }
    if (detailed) {
      line3d({ x: x + roofWidth * 0.34, y: roofY, z: z - roofDepth * 0.32 }, { x: x + roofWidth * 0.34, y: roofY + 1.8, z: z - roofDepth * 0.32 }, '#8ba2a4', 0.9);
      const beacon = project({ x: x + roofWidth * 0.34, y: roofY + 1.85, z: z - roofDepth * 0.32 });
      ctx.beginPath();
      ctx.arc(beacon.x, beacon.y, 1.6, 0, Math.PI * 2);
      ctx.fillStyle = '#ff7b7b';
      ctx.shadowColor = '#ff6b6b';
      ctx.shadowBlur = 6;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    const entranceZ = z + front * (bd / 2 + 0.02);
    polygon([
      project({ x: x - 0.72, y: baseY, z: entranceZ }), project({ x: x + 0.72, y: baseY, z: entranceZ }),
      project({ x: x + 0.72, y: 1.18, z: entranceZ }), project({ x: x - 0.72, y: 1.18, z: entranceZ })
    ], '#153641', 'rgba(154,205,208,.62)', 0.8);
    line3d({ x, y: baseY, z: entranceZ + front * 0.01 }, { x, y: 1.18, z: entranceZ + front * 0.01 }, 'rgba(178,211,209,.55)', 0.7);
    drawBox3d(x, 1.25, entranceZ + front * 0.42, 2.05, 0.95, 0.14, ['#4d676d', '#354f57', '#698084', '#7d9292', '#9cacaa']);
    drawBox3d(x, 0.04, entranceZ + front * 0.7, 1.95, 0.62, 0.1, ['#506a6f', '#3a555d', '#617a7d', '#71898b', '#879b9a']);
    if (detailed) {
      for (const shopOffset of [-1.75, 1.75]) {
        polygon([
          project({ x: x + shopOffset - 0.55, y: 0.42, z: entranceZ }),
          project({ x: x + shopOffset + 0.55, y: 0.42, z: entranceZ }),
          project({ x: x + shopOffset + 0.55, y: 1.05, z: entranceZ }),
          project({ x: x + shopOffset - 0.55, y: 1.05, z: entranceZ })
        ], 'rgba(34,72,81,.82)', 'rgba(150,199,201,.38)', 0.55);
        drawBox3d(x + shopOffset, 1.08, entranceZ + front * 0.22, 1.25, 0.55, 0.08, [building.trim || '#9aabaa', '#657c80', '#a9bab6', '#becac5', '#d2d9cf']);
      }
      const balconyStep = style === 'slab' ? 1 : 2;
      for (let row = 2; row < floors - 1; row += balconyStep) {
        const balconyY = podiumY + (setbackY - podiumY) * row / Math.max(1, floors - 1) + 0.15;
        if (balconyY < setbackY - 0.3) drawBalcony(x, z, front, bd, balconyY, row);
      }
      for (const side of [-1, 1]) {
        const finX = x + side * (bw / 2 + 0.04);
        line3d({ x: finX, y: podiumY, z: z - bd * 0.32 }, { x: finX, y: setbackY, z: z - bd * 0.32 }, 'rgba(205,222,217,.26)', 1.1);
        line3d({ x: finX, y: podiumY, z: z + bd * 0.32 }, { x: finX, y: setbackY, z: z + bd * 0.32 }, 'rgba(205,222,217,.26)', 1.1);
      }
    }

    const a = { x: x - bw / 2, y: 0, z: z - bd / 2 };
    const b = { x: x + bw / 2, y: 0, z: z - bd / 2 };
    const c = { x: x + bw / 2, y: 0, z: z + bd / 2 };
    const d = { x: x - bw / 2, y: 0, z: z + bd / 2 };
    if (healthColor && scale >= 7) {
      const label = project({ x, y: bh + 1.2, z });
      ctx.font = '700 9px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.fillStyle = healthColor;
      ctx.fillText(`${healthGrade} 级 · 设施整体`, label.x, label.y);
    }

    if (selected) {
      const outline = [
        project({ ...a, y: bh }), project({ ...b, y: bh }), project({ ...c, y: bh }), project({ ...d, y: bh }),
        project({ ...a, y: bh })
      ];
      ctx.save();
      ctx.strokeStyle = '#8ff5dd';
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(85,230,196,.75)';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      outline.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
      ctx.stroke();
      for (const corner of [a, b, c, d]) line3d(corner, { ...corner, y: bh }, 'rgba(143,245,221,.8)', 1.2);
      ctx.restore();
    }

    const label = project({ x, y: bh + 1.8, z });
    const labelText = building.name || `${building.id || '楼栋'}`;
    const detailText = `${floors}F · ${Math.round(Number(building.height) || bh * 4.8)} m`;
    const labelX = clamp(label.x, 72, width - 72);
    const labelY = clamp(label.y, 62, height - 62);
    ctx.textAlign = 'center';
    ctx.font = `600 ${Math.max(10, 11 * scale / 17)}px -apple-system, "Microsoft YaHei", sans-serif`;
    const textWidth = Math.max(ctx.measureText(labelText).width, detailed ? ctx.measureText(detailText).width : 0);
    const boxHeight = detailed ? 38 : 24;
    line3d({ x, y: bh + 0.5, z }, { x, y: bh + 1.45, z }, 'rgba(125,187,188,.34)', 0.8);
    roundedRect(ctx, labelX - textWidth / 2 - 11, labelY - boxHeight / 2, textWidth + 22, boxHeight, 9);
    ctx.fillStyle = selected ? 'rgba(12,55,57,.94)' : 'rgba(5,22,29,.84)';
    ctx.fill();
    ctx.strokeStyle = selected ? '#55e6c4' : 'rgba(111,188,194,.26)';
    ctx.lineWidth = selected ? 1.4 : 0.8;
    if (selected) {
      ctx.shadowColor = 'rgba(85,230,196,.4)';
      ctx.shadowBlur = 8;
    }
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = selected ? '#d8fff4' : '#d6ecec';
    ctx.fillText(labelText, labelX, labelY - (detailed ? 4 : 0));
    if (detailed) {
      ctx.font = `500 ${Math.max(8, 9 * scale / 17)}px ui-monospace, monospace`;
      ctx.fillStyle = selected ? '#8ff5dd' : '#79a7aa';
      ctx.fillText(detailText, labelX, labelY + 11);
    }
  }

  function drawTree(x, z, size = 1) {
    const unit = scale / 17;
    const ground = project({ x, y: 0.1, z });
    const top = project({ x, y: 2.05 * size, z });
    const crown = 10.5 * unit * size;
    ctx.beginPath();
    ctx.ellipse(ground.x + 4 * unit, ground.y + 2 * unit, 12 * unit * size, 5 * unit * size, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(1,12,17,.3)';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(ground.x, ground.y, 6.5 * unit * size, 2.8 * unit * size, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#3d5550';
    ctx.fill();
    ctx.strokeStyle = 'rgba(142,166,150,.3)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(ground.x, ground.y);
    ctx.lineTo(top.x, top.y + crown * 0.3);
    ctx.strokeStyle = '#6f7560';
    ctx.lineWidth = Math.max(1.5, 3 * unit * size);
    ctx.lineCap = 'round';
    ctx.stroke();
    const gradient = ctx.createRadialGradient(top.x - crown * 0.35, top.y - crown * 0.45, 1, top.x, top.y, crown * 1.2);
    gradient.addColorStop(0, '#61967a');
    gradient.addColorStop(0.55, '#3f7964');
    gradient.addColorStop(1, '#245445');
    ctx.beginPath();
    ctx.arc(top.x, top.y, crown, 0, Math.PI * 2);
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(top.x + crown * 0.48, top.y + crown * 0.2, crown * 0.68, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(34,83,65,.88)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(top.x - crown * 0.42, top.y + crown * 0.28, crown * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(54,105,80,.82)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(top.x - crown * 0.28, top.y - crown * 0.34, crown * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(137,180,139,.16)';
    ctx.fill();
  }

  function vehicleDistance(vehicle, routeData) {
    const explicit = finiteNumber(vehicle.distance, vehicle.routeDistance, vehicle.travelDistance, vehicle.offset);
    if (explicit !== undefined) return Number(explicit);
    if (Number.isFinite(Number(vehicle.progress))) return Number(vehicle.progress) * (routeData?.length || 1);
    return 0;
  }

  function vehicleSample(vehicle) {
    const routeData = state.vehicleRouteData;
    const distance = vehicleDistance(vehicle, routeData);
    if (routeData?.samples?.length || routeData?.points?.length) {
      const sample = sampleVehicleRoute(routeData, distance) || {};
      const point = asPoint(sample.point || sample.position || sample, { x: 0, y: 0.2, z: 0 });
      const tangent = asPoint(sample.tangent || sample.direction || vehicle.tangent, { x: 1, y: 0, z: 0 });
      return { point, tangent, distance };
    }
    return {
      point: asPoint(vehicle.position || vehicle.point || vehicle, { x: 0, y: 0.2, z: 0 }),
      tangent: asPoint(vehicle.tangent || vehicle.direction, { x: 1, y: 0, z: 0 }),
      distance
    };
  }

  function vehicleHasFault(vehicle) {
    const status = String(vehicle.status || vehicle.state || '').toLowerCase();
    return Boolean(vehicle.fault || vehicle.faultActive || vehicle.brokenDown || vehicle.warning || vehicle.alert
      || ['fault', 'faulty', 'broken', 'breakdown', '故障', '异常'].includes(status));
  }

  function drawVehicle(vehicle, time) {
    const sample = vehicleSample(vehicle);
    const point = { ...sample.point, y: Number(finiteNumber(sample.point.y, 0.28)) };
    const screen = project(point);
    const tangentLength = Math.hypot(sample.tangent.x, sample.tangent.z) || 1;
    const ahead = project({
      x: point.x + sample.tangent.x / tangentLength,
      y: point.y,
      z: point.z + sample.tangent.z / tangentLength
    });
    const heading = Math.atan2(ahead.y - screen.y, ahead.x - screen.x);
    const unit = clamp(scale / 17, 0.72, 1.55);
    const selected = isSelected('vehicle', vehicle);
    const faulty = vehicleHasFault(vehicle);
    const bodyColor = vehicle.color || '#7da7ad';

    ctx.save();
    ctx.translate(screen.x, screen.y);
    ctx.rotate(heading);
    ctx.scale(unit, unit);
    ctx.beginPath();
    ctx.ellipse(2, 5, 17, 6.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(1,10,15,.42)';
    ctx.fill();

    for (const wheelX of [-9.5, 9.5]) {
      for (const wheelY of [-5.7, 5.7]) {
        roundedRect(ctx, wheelX - 3.1, wheelY - 1.8, 6.2, 3.6, 1.2);
        ctx.fillStyle = '#07161b';
        ctx.fill();
        ctx.fillStyle = '#72878a';
        ctx.fillRect(wheelX - 1.2, wheelY - 0.8, 2.4, 1.6);
      }
    }

    const bodyGradient = ctx.createLinearGradient(0, -7, 0, 7);
    bodyGradient.addColorStop(0, tint(bodyColor, 1.18));
    bodyGradient.addColorStop(0.48, bodyColor);
    bodyGradient.addColorStop(1, tint(bodyColor, 0.7));
    roundedRect(ctx, -15.5, -6.1, 31, 12.2, 4.2);
    ctx.fillStyle = bodyGradient;
    ctx.fill();
    ctx.strokeStyle = selected ? '#8ff5dd' : 'rgba(4,18,24,.7)';
    ctx.lineWidth = selected ? 1.7 : 0.9;
    if (selected) {
      ctx.shadowColor = 'rgba(85,230,196,.65)';
      ctx.shadowBlur = 8;
    }
    ctx.stroke();
    ctx.shadowBlur = 0;

    polygon([
      { x: -8.5, y: -5.2 }, { x: 5.8, y: -5.2 }, { x: 8.1, y: 5.2 }, { x: -8.5, y: 5.2 }
    ], 'rgba(19,49,59,.82)', 'rgba(170,207,207,.48)', 0.65);
    polygon([
      { x: -6.8, y: -4.5 }, { x: -1.8, y: -4.5 }, { x: -1.8, y: 4.5 }, { x: -6.8, y: 4.5 }
    ], '#426671', 'rgba(186,219,217,.55)', 0.5);
    polygon([
      { x: -0.8, y: -4.5 }, { x: 3.5, y: -4.5 }, { x: 5.6, y: 4.5 }, { x: -0.8, y: 4.5 }
    ], '#517b84', 'rgba(186,219,217,.55)', 0.5);
    ctx.beginPath();
    ctx.moveTo(-7.4, -4.4);
    ctx.lineTo(-2.4, -2.4);
    ctx.strokeStyle = 'rgba(225,244,238,.45)';
    ctx.lineWidth = 0.7;
    ctx.stroke();

    ctx.fillStyle = 'rgba(236,247,231,.9)';
    ctx.fillRect(14.1, -4.6, 1.8, 2.5);
    ctx.fillRect(14.1, 2.1, 1.8, 2.5);
    ctx.fillStyle = faulty && Math.floor(time * 4) % 2 === 0 ? '#ff8585' : '#b94747';
    ctx.fillRect(-15.3, -4.6, 1.5, 2.4);
    ctx.fillRect(-15.3, 2.2, 1.5, 2.4);
    ctx.fillStyle = '#263d44';
    ctx.fillRect(-16.2, -2, 1.1, 4);

    if (faulty) {
      const flash = Math.floor(time * 4) % 2 === 0;
      roundedRect(ctx, -3.2, -7.8, 6.4, 3.3, 1.2);
      ctx.fillStyle = flash ? '#ff6b6b' : '#7d343c';
      ctx.shadowColor = '#ff6b6b';
      ctx.shadowBlur = flash ? 9 : 0;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.restore();

    addPickable('vehicle', vehicle, { shape: 'circle', x: screen.x, y: screen.y, radius: Math.max(11, 18 * unit), depth: screen.depth });
    if (faulty || selected) {
      const label = faulty ? '车辆故障' : vehicle.name || vehicle.id || '车辆';
      ctx.font = `600 ${Math.max(9, 9.5 * unit)}px -apple-system, "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      const textWidth = ctx.measureText(label).width;
      const labelY = screen.y - 22 * unit;
      roundedRect(ctx, screen.x - textWidth / 2 - 6, labelY - 10, textWidth + 12, 18, 5);
      ctx.fillStyle = 'rgba(5,22,29,.9)';
      ctx.fill();
      ctx.strokeStyle = faulty ? '#ff6b6b' : '#55e6c4';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.fillStyle = faulty ? '#ffb0b0' : '#c6f8ec';
      ctx.fillText(label, screen.x, labelY + 3);
    }
  }

  function drawRoute(time) {
    if (!state.routeData?.samples?.length) return;
    const samples = state.routeData.samples.map(project);
    const completedDistance = state.progress * state.routeData.length;
    const completed = samples.filter((_, index) => state.routeData.distances[index] <= completedDistance);
    ctx.beginPath();
    samples.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.strokeStyle = 'rgba(3,18,24,.62)';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(102,188,181,.4)';
    ctx.lineWidth = 1.3;
    ctx.setLineDash([4, 7]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (completed.length > 1) {
      ctx.beginPath();
      completed.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
      ctx.strokeStyle = '#55e6c4';
      ctx.lineWidth = 2.3;
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(85,230,196,.52)';
      ctx.shadowBlur = 9;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    const activeIndex = activeWaypointIndex(state.progress, state.routeData);
    state.points.forEach((point, index) => {
      const screen = project(point);
      const ground = project({ x: point.x, y: 0.12, z: point.z });
      const active = index === activeIndex;
      const done = state.progress + 0.0001 >= (state.routeData.waypointProgress[index] || 0);
      ctx.beginPath();
      ctx.moveTo(ground.x, ground.y);
      ctx.lineTo(screen.x, screen.y);
      ctx.strokeStyle = active ? 'rgba(85,230,196,.58)' : 'rgba(116,163,171,.17)';
      ctx.lineWidth = active ? 1.2 : 0.8;
      ctx.setLineDash([2, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (active) {
        const pulse = 10 + Math.sin(time * 3.5) * 1.5;
        ctx.beginPath();
        ctx.arc(screen.x, screen.y, pulse, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(85,230,196,.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(screen.x - 14, screen.y);
        ctx.lineTo(screen.x - 8, screen.y);
        ctx.moveTo(screen.x + 8, screen.y);
        ctx.lineTo(screen.x + 14, screen.y);
        ctx.moveTo(screen.x, screen.y - 14);
        ctx.lineTo(screen.x, screen.y - 8);
        ctx.moveTo(screen.x, screen.y + 8);
        ctx.lineTo(screen.x, screen.y + 14);
        ctx.strokeStyle = 'rgba(185,249,231,.65)';
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, active ? 5.5 : 3.6, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#55e6c4' : done ? '#2ca88f' : '#193f48';
      ctx.fill();
      ctx.strokeStyle = active ? '#d5fff2' : '#4b7a80';
      ctx.lineWidth = active ? 1.5 : 0.8;
      ctx.stroke();
      if (active || index === 0 || index === state.points.length - 1) {
        ctx.font = `600 ${Math.max(9, 10 * scale / 17)}px ui-monospace, monospace`;
        ctx.textAlign = 'center';
        ctx.fillStyle = active ? '#baf9e7' : '#7fa4aa';
        ctx.fillText(index === 0 ? 'HOME' : index === state.points.length - 1 ? 'RTB' : `W${String(index + 1).padStart(2, '0')}`, screen.x, screen.y - 16);
      }
    });
  }

  function drawScanBeam(dronePoint, time, tangent) {
    const directionLength = Math.hypot(tangent.x, tangent.z) || 1;
    const direction = { x: tangent.x / directionLength, z: tangent.z / directionLength };
    const perpendicular = { x: -direction.z, z: direction.x };
    const radius = 1.75 + Math.sin(time * 2) * 0.16;
    const center = { x: dronePoint.x + direction.x * 0.85, y: 0.15, z: dronePoint.z + direction.z * 0.85 };
    const left = project({ x: center.x + perpendicular.x * radius, y: 0.15, z: center.z + perpendicular.z * radius });
    const right = project({ x: center.x - perpendicular.x * radius, y: 0.15, z: center.z - perpendicular.z * radius });
    const front = project({ x: center.x + direction.x * radius, y: 0.15, z: center.z + direction.z * radius });
    const drone = project(dronePoint);
    const ground = project(center);
    const gradient = ctx.createLinearGradient(drone.x, drone.y, ground.x, ground.y);
    gradient.addColorStop(0, 'rgba(85,230,196,.2)');
    gradient.addColorStop(1, 'rgba(85,230,196,.025)');
    polygon([drone, left, front, right], gradient);
    const screenDirection = project({ x: center.x + direction.x, y: 0.15, z: center.z + direction.z });
    const angle = Math.atan2(screenDirection.y - ground.y, screenDirection.x - ground.x);
    ctx.beginPath();
    ctx.ellipse(ground.x, ground.y, 20 * scale / 17, 8 * scale / 17, angle, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(85,230,196,.48)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(ground.x, ground.y, 11 * scale / 17, 4.5 * scale / 17, angle, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(85,230,196,.18)';
    ctx.stroke();
  }

  function currentDroneSample() {
    if (typeof state.getDroneSample === 'function') {
      const sample = state.getDroneSample();
      if (sample) return sample;
    }
    return sampleRoute(state.routeData, state.progress);
  }

  function drawDrone(routeSample, time) {
    const dronePoint = routeSample.point;
    const tangent = routeSample.tangent;
    const screen = project(dronePoint);
    const ahead = project({ x: dronePoint.x + tangent.x * 0.8, y: dronePoint.y, z: dronePoint.z + tangent.z * 0.8 });
    const heading = Math.atan2(ahead.y - screen.y, ahead.x - screen.x);
    const before = sampleRoute(state.routeData, state.progress - 0.006);
    const after = sampleRoute(state.routeData, state.progress + 0.006);
    const beforeScreen = project(before.point);
    const afterScreen = project(after.point);
    const headingBefore = Math.atan2(beforeScreen.y - screen.y, beforeScreen.x - screen.x);
    const headingAfter = Math.atan2(afterScreen.y - screen.y, afterScreen.x - screen.x);
    const turn = Math.atan2(Math.sin(headingAfter - headingBefore), Math.cos(headingAfter - headingBefore));
    const bank = clamp(turn * 1.4, -0.16, 0.16);
    const ground = project({ x: dronePoint.x, y: 0.12, z: dronePoint.z });
    const size = clamp(scale / 17, 0.82, 1.38);
    const selected = isSelected('drone', { id: 'UAV-01' }) || isSelected('drone', routeSample);

    ctx.save();
    ctx.globalAlpha = clamp(1 - dronePoint.y / 24, 0.12, 0.34);
    ctx.beginPath();
    ctx.ellipse(ground.x, ground.y, 23 * size, 8 * size, heading, 0, Math.PI * 2);
    ctx.fillStyle = '#020c11';
    ctx.fill();
    ctx.restore();

    if (selected) {
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, 34 * size, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(85,230,196,.8)';
      ctx.lineWidth = 1.5;
      ctx.shadowColor = 'rgba(85,230,196,.6)';
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
    }

    drawScanBeam(dronePoint, time, tangent);
    ctx.save();
    ctx.translate(screen.x, screen.y + Math.sin(time * 3.2) * 1.1);
    ctx.scale(size, size);
    ctx.rotate(heading + bank);

    ctx.lineCap = 'round';
    for (const skidY of [-13, 13]) {
      ctx.beginPath();
      ctx.moveTo(-9, skidY * 0.72);
      ctx.lineTo(-7, skidY);
      ctx.lineTo(9, skidY);
      ctx.quadraticCurveTo(12, skidY, 10, skidY * 0.82);
      ctx.strokeStyle = '#354b51';
      ctx.lineWidth = 2.8;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(198,216,214,.55)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    for (const x of [-7, 7]) {
      for (const skidY of [-13, 13]) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, skidY);
        ctx.strokeStyle = '#657a7e';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }

    const rotors = [[-19, -15], [19, -15], [-19, 15], [19, 15]];
    rotors.forEach(([x, y], index) => {
      ctx.beginPath();
      ctx.moveTo(x * 0.38, y * 0.35);
      ctx.lineTo(x, y);
      ctx.strokeStyle = '#31474e';
      ctx.lineWidth = 6.2;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x * 0.38 - 0.8, y * 0.35 - 0.8);
      ctx.lineTo(x - 0.8, y - 0.8);
      ctx.strokeStyle = index % 2 ? '#9aadb0' : '#c3d0ce';
      ctx.lineWidth = 3.1;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x * 0.45, y * 0.42 - 1);
      ctx.lineTo(x * 0.82, y * 0.8 - 1);
      ctx.strokeStyle = 'rgba(236,248,244,.65)';
      ctx.lineWidth = 0.7;
      ctx.stroke();

      const motorGradient = ctx.createRadialGradient(x - 1.5, y - 1.8, 0.5, x, y, 6.2);
      motorGradient.addColorStop(0, '#d6e0dc');
      motorGradient.addColorStop(0.45, '#82999d');
      motorGradient.addColorStop(1, '#2d464f');
      ctx.beginPath();
      ctx.arc(x, y, 6.1, 0, Math.PI * 2);
      ctx.fillStyle = motorGradient;
      ctx.fill();
      ctx.strokeStyle = 'rgba(224,241,237,.62)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = '#203840';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x - 0.7, y - 0.8, 1.4, 0, Math.PI * 2);
      ctx.fillStyle = '#aabbb9';
      ctx.fill();

      const disc = ctx.createRadialGradient(x, y, 2, x, y, 13.5);
      disc.addColorStop(0, 'rgba(205,229,225,.04)');
      disc.addColorStop(0.72, state.playing ? 'rgba(191,219,216,.14)' : 'rgba(191,219,216,.08)');
      disc.addColorStop(1, 'rgba(205,235,232,.32)');
      ctx.beginPath();
      ctx.ellipse(x, y, 13.5, 5.4, 0, 0, Math.PI * 2);
      ctx.fillStyle = disc;
      ctx.fill();
      ctx.strokeStyle = 'rgba(205,235,236,.62)';
      ctx.lineWidth = 0.85;
      ctx.stroke();
      const bladeAngle = time * 26 + index * 1.37 + x * 0.03;
      for (const opposite of [0, Math.PI]) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(bladeAngle + opposite);
        ctx.beginPath();
        ctx.moveTo(2, -0.7);
        ctx.bezierCurveTo(5, -2.2, 10.5, -1.7, 12.5, -0.2);
        ctx.quadraticCurveTo(8.5, 0.3, 2, 0.7);
        ctx.closePath();
        ctx.fillStyle = 'rgba(225,240,236,.78)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.45)';
        ctx.lineWidth = 0.45;
        ctx.stroke();
        ctx.restore();
      }
    });

    ctx.beginPath();
    ctx.moveTo(-15, -8);
    ctx.quadraticCurveTo(-20, -5, -20, 0);
    ctx.quadraticCurveTo(-20, 5, -15, 8);
    ctx.lineTo(11, 9);
    ctx.quadraticCurveTo(18, 7, 19, 0);
    ctx.quadraticCurveTo(18, -7, 11, -9);
    ctx.closePath();
    ctx.fillStyle = '#3c535a';
    ctx.fill();
    ctx.strokeStyle = 'rgba(4,18,23,.65)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const bodyGradient = ctx.createLinearGradient(-14, -10, 15, 11);
    bodyGradient.addColorStop(0, '#f0f5f0');
    bodyGradient.addColorStop(0.38, '#c2d0cc');
    bodyGradient.addColorStop(0.72, '#8fa4a6');
    bodyGradient.addColorStop(1, '#5b737b');
    ctx.beginPath();
    ctx.moveTo(-15, -8);
    ctx.quadraticCurveTo(-20, -5, -19, 0);
    ctx.quadraticCurveTo(-19, 5, -14, 8);
    ctx.lineTo(11, 9);
    ctx.quadraticCurveTo(17, 7, 18, 0);
    ctx.quadraticCurveTo(17, -7, 11, -9);
    ctx.closePath();
    ctx.fillStyle = bodyGradient;
    ctx.fill();
    ctx.strokeStyle = 'rgba(238,255,250,.82)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-14, 5.5);
    ctx.quadraticCurveTo(0, 9, 14, 5.5);
    ctx.lineTo(12, 8.5);
    ctx.quadraticCurveTo(0, 12, -13, 8.5);
    ctx.closePath();
    ctx.fillStyle = 'rgba(45,69,77,.58)';
    ctx.fill();

    roundedRect(ctx, -13.5, -5.8, 11.5, 11.6, 3.5);
    ctx.fillStyle = '#2c4249';
    ctx.fill();
    ctx.strokeStyle = 'rgba(207,225,220,.4)';
    ctx.lineWidth = 0.7;
    ctx.stroke();
    for (let index = 0; index < 5; index += 1) {
      ctx.beginPath();
      ctx.moveTo(-12.2 + index * 1.8, -4.7);
      ctx.lineTo(-12.2 + index * 1.8, 4.7);
      ctx.strokeStyle = 'rgba(151,178,177,.34)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
    roundedRect(ctx, -5.5, -5.2, 12.5, 10.4, 4.5);
    ctx.fillStyle = '#496269';
    ctx.fill();
    ctx.strokeStyle = 'rgba(227,242,236,.5)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-3.5, -3.7);
    ctx.quadraticCurveTo(2, -5.4, 5.4, -2.4);
    ctx.strokeStyle = 'rgba(235,248,242,.62)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    for (const ledX of [-1.5, 1.2, 3.9]) {
      ctx.beginPath();
      ctx.arc(ledX, 2.9, 0.85, 0, Math.PI * 2);
      ctx.fillStyle = ledX === 1.2 ? '#f2c96d' : '#61d9bd';
      ctx.shadowColor = ctx.fillStyle;
      ctx.shadowBlur = 4;
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    ctx.beginPath();
    ctx.moveTo(11, 2.5);
    ctx.lineTo(16, 5.5);
    ctx.lineTo(18.5, 5.5);
    ctx.strokeStyle = '#253d45';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.strokeStyle = '#9eb2b2';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(18.8, 7.2, 5.6, 0, Math.PI * 2);
    ctx.fillStyle = '#102a34';
    ctx.fill();
    ctx.strokeStyle = '#a9bfbd';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    const lens = ctx.createRadialGradient(19.8, 6.1, 0.4, 18.8, 7.2, 3.8);
    lens.addColorStop(0, '#9ce8df');
    lens.addColorStop(0.28, '#328b91');
    lens.addColorStop(0.7, '#0b3848');
    lens.addColorStop(1, '#04151e');
    ctx.beginPath();
    ctx.arc(18.8, 7.2, 3.7, 0, Math.PI * 2);
    ctx.fillStyle = lens;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(16.9, 9.2, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = '#061b24';
    ctx.fill();
    ctx.strokeStyle = '#789b9f';
    ctx.lineWidth = 0.7;
    ctx.stroke();

    for (const antennaY of [-5.5, 5.5]) {
      ctx.beginPath();
      ctx.moveTo(-16, antennaY);
      ctx.quadraticCurveTo(-21, antennaY * 1.25, -23, antennaY * 1.55);
      ctx.strokeStyle = '#263d44';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(-23, antennaY * 1.55, 0.9, 0, Math.PI * 2);
      ctx.fillStyle = '#9db2b1';
      ctx.fill();
    }

    for (const [lightX, lightY, color] of [[13, -8, '#ff6b6b'], [13, 8, '#62efbd'], [-17, 0, '#e8f5ef']]) {
      ctx.beginPath();
      ctx.arc(lightX, lightY, 1.9, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 8;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.restore();

    const droneData = routeSample;
    addPickable('drone', droneData, { id: droneData.id || 'UAV-01', shape: 'circle', x: screen.x, y: screen.y, radius: 31 * size, depth: screen.depth });
    const labelX = clamp(screen.x, 48, width - 48);
    const labelY = clamp(screen.y - 36 * size, 54, height - 54);
    ctx.beginPath();
    ctx.moveTo(screen.x, screen.y - 18 * size);
    ctx.lineTo(labelX, labelY + 10);
    ctx.strokeStyle = 'rgba(116,211,193,.38)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    roundedRect(ctx, labelX - 31, labelY - 9, 62, 19, 6);
    ctx.fillStyle = selected ? 'rgba(15,57,55,.94)' : 'rgba(5,22,29,.84)';
    ctx.fill();
    ctx.strokeStyle = selected ? '#55e6c4' : 'rgba(101,211,190,.34)';
    ctx.lineWidth = 0.7;
    ctx.stroke();
    ctx.font = `700 ${Math.max(9, 9.5 * size)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#c6f8ec';
    ctx.fillText('UAV—01', labelX, labelY + 4);
  }

  function drawDefect(defect, time) {
    const point = defectPoint(defect, state.buildings);
    const screen = project(point);
    const ground = project({ x: point.x, y: 0.12, z: point.z });
    const color = riskColor(defect);
    const selected = isSelected('defect', defect);
    const pulse = 10 + (Math.sin(time * 3.2) + 1) * 3;

    ctx.beginPath();
    ctx.moveTo(ground.x, ground.y);
    ctx.lineTo(screen.x, screen.y + 5);
    ctx.strokeStyle = `${color}66`;
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(screen.x, screen.y, pulse + (selected ? 4 : 0), 0, Math.PI * 2);
    ctx.strokeStyle = selected ? color : `${color}88`;
    ctx.lineWidth = selected ? 2 : 1.2;
    ctx.shadowColor = color;
    ctx.shadowBlur = selected ? 12 : 5;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(screen.x, screen.y, selected ? 5.5 : 4, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#f2fff9';
    ctx.lineWidth = 1;
    ctx.stroke();

    const label = String(DEFECT_LABELS[defect.type] || defect.label || defect.name || '缺陷').slice(0, 12);
    ctx.font = `600 ${Math.max(9, 9.5 * scale / 17)}px -apple-system, "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    const textWidth = ctx.measureText(label).width;
    const labelX = clamp(screen.x, 50, width - 50);
    const labelY = clamp(screen.y - 22, 30, height - 30);
    roundedRect(ctx, labelX - textWidth / 2 - 6, labelY - 9, textWidth + 12, 18, 5);
    ctx.fillStyle = selected ? 'rgba(35,39,34,.96)' : 'rgba(5,22,29,.9)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = selected ? 1.4 : 0.8;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(label, labelX, labelY + 3.5);
    addPickable('defect', defect, { shape: 'circle', x: screen.x, y: screen.y, radius: Math.max(13, pulse + 3), depth: screen.depth });
  }

  function drawBackground() {
    const background = ctx.createRadialGradient(width * 0.53, height * 0.42, 20, width * 0.5, height * 0.55, Math.max(width, height) * 0.7);
    background.addColorStop(0, '#173f4b');
    background.addColorStop(0.58, '#0f2f3c');
    background.addColorStop(1, '#091f2b');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.globalAlpha = 0.22;
    for (let index = 0; index < 16; index += 1) {
      const x = (index * 97 + 31) % width;
      const y = (index * 61 + 19) % height;
      ctx.beginPath();
      ctx.arc(x, y, index % 3 === 0 ? 1.2 : 0.7, 0, Math.PI * 2);
      ctx.fillStyle = '#79aeb1';
      ctx.fill();
    }
    ctx.restore();
  }

  function drawAxes() {
    ctx.save();
    ctx.translate(27, height - 28);
    ctx.strokeStyle = '#5b858b';
    ctx.fillStyle = '#8cb3b6';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(22, 0);
    ctx.lineTo(22, -22);
    ctx.stroke();
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText('X', 27, 3);
    ctx.fillText('Z', 18, -26);
    ctx.restore();
  }

  function resize(nextWidth, nextHeight, nextPixelRatio = 1) {
    width = Math.max(0, Number(nextWidth) || 0);
    height = Math.max(0, Number(nextHeight) || 0);
    pixelRatio = Math.max(0.1, Number(nextPixelRatio) || 1);
    if (ctx.canvas) {
      ctx.canvas.width = Math.max(1, Math.round(width * pixelRatio));
      ctx.canvas.height = Math.max(1, Math.round(height * pixelRatio));
    }
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    pickables = [];
  }

  function render({ simulation = {}, camera: nextCamera = camera, defects = [], selection: nextSelection = null, time = 0 } = {}) {
    state = simulation || {};
    camera = nextCamera;
    selection = nextSelection;
    pickables = [];
    if (!camera || typeof camera.project !== 'function') throw new Error('scene renderer requires a camera with project()');
    scale = Math.min(width / 64, height / 52) * 0.98 * (Number(camera.zoom) || 1);
    const simulationTime = Number.isFinite(Number(state.simulationTime)) ? Number(state.simulationTime) : Number(time) || 0;
    const routeData = state.routeData;
    const progress = clamp(Number(state.progress) || 0, 0, 1);
    state = {
      ...state,
      routeData,
      progress,
      points: Array.isArray(state.points) ? state.points : [],
      buildings: Array.isArray(state.buildings) ? state.buildings : [],
      vehicles: Array.isArray(state.vehicles) ? state.vehicles : []
    };

    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    drawBackground();
    drawGround(simulationTime);
    const renderables = [
      ...state.buildings.map(building => ({ depth: project({ x: building.x, y: 0, z: building.z }).depth, draw: () => drawBuilding(building) })),
      ...TREES.map(([x, z, size]) => ({ depth: project({ x, y: 0, z }).depth, draw: () => drawTree(x, z, size) })),
      ...state.vehicles.map(vehicle => {
        const sample = vehicleSample(vehicle);
        return { depth: project(sample.point).depth, draw: () => drawVehicle(vehicle, simulationTime) };
      })
    ].sort((left, right) => left.depth - right.depth);
    renderables.forEach(item => item.draw());
    drawRoute(simulationTime);
    defects.forEach(defect => {
      const screen = project(defectPoint(defect, state.buildings));
      if (!isOccluded(screen, screen.depth)) drawDefect(defect, simulationTime);
    });
    const droneSample = currentDroneSample();
    drawDrone(droneSample, simulationTime);
    drawAxes();
    ctx.restore();
  }

  function isOccluded(screen, depth) {
    return pickables.some(item => item.type === 'building' && item.shape === 'polygon'
      && item.depth > depth + 0.25 && pointInPolygon(screen.x, screen.y, item.points));
  }

  function pickAt(x, y) {
    for (let index = pickables.length - 1; index >= 0; index -= 1) {
      const item = pickables[index];
      let hit = false;
      if (item.shape === 'polygon') hit = pointInPolygon(x, y, item.points);
      else if (item.shape === 'rect') {
        hit = x >= item.x && x <= item.x + item.width && y >= item.y && y <= item.y + item.height;
      } else if (item.shape === 'circle') {
        hit = Math.hypot(x - item.x, y - item.y) <= item.radius;
      }
      if (hit && (item.type === 'building' || !isOccluded({ x, y }, item.depth ?? -Infinity))) {
        return { type: item.type, id: item.id, data: item.data };
      }
    }
    return null;
  }

  function getPickables() {
    return pickables.slice();
  }

  return { resize, render, pickAt, getPickables };
}

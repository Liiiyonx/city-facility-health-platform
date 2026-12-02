import { ROUTES } from './config.js';
import { COMMUNITY_LAYOUT, pointInBuilding } from './geometry.js';
import { clamp, lerp } from './math.js';

const ROUTE_SAMPLE_COUNT = 481;
const DEFAULT_CLEARANCE = 0.65;

export function effectiveCruiseAltitude(buildings = [], altitude = 42) {
  const requested = Number.isFinite(Number(altitude)) ? Math.max(0, Number(altitude)) : 42;
  const maxHeight = buildings.reduce((height, building) => Math.max(height, Number(building.worldHeight) || 0), 0);
  return Math.max(requested, (maxHeight + 1.6) * 4.8);
}

export function cruiseWorldHeight(buildings = [], altitude = 42) {
  return effectiveCruiseAltitude(buildings, altitude) / 4.8;
}

function catmullPoint(points, progress) {
  if (!points.length) return { x: 0, y: 0, z: 0 };
  if (points.length === 1) return { ...points[0] };

  const scaled = clamp(progress, 0, 1) * (points.length - 1);
  const index = Math.min(points.length - 2, Math.floor(scaled));
  const t = scaled - index;
  const p0 = points[Math.max(0, index - 1)];
  const p1 = points[index];
  const p2 = points[index + 1];
  const p3 = points[Math.min(points.length - 1, index + 2)];
  const component = key => 0.5 * (
    2 * p1[key]
    + (-p0[key] + p2[key]) * t
    + (2 * p0[key] - 5 * p1[key] + 4 * p2[key] - p3[key]) * t * t
    + (-p0[key] + 3 * p1[key] - 3 * p2[key] + p3[key]) * t * t * t
  );

  return { x: component('x'), y: component('y'), z: component('z') };
}

function routePoint(point, index, mode) {
  return {
    ...point,
    id: index + 1,
    label: point.label || ROUTES[mode]?.nodes[index] || `航点 ${index + 1}`
  };
}

export function makeRoute(buildings, mode = 'facade', altitude = 42) {
  const routeMode = Object.hasOwn(ROUTES, mode) ? mode : 'facade';
  const source = Array.isArray(buildings) ? buildings : [];
  const cruiseHeight = cruiseWorldHeight(source, altitude);
  const home = { x: -20.55, y: 1.2, z: 16.45, label: '起降点' };
  const maxHeight = source.reduce((height, building) => Math.max(height, Number(building.worldHeight) || 0), 0);
  const safeHeight = Math.max(cruiseHeight, maxHeight + 1.6);
  const panoramaHeight = maxHeight + 3.2;
  const west = -18.6;
  const east = 18.6;
  const building = index => source[index] || {
    ...(COMMUNITY_LAYOUT[index] || { x: 0, z: 0 }),
    worldHeight: 8,
    depth: 6.2,
    name: `${index + 1}号楼`
  };
  const name = index => building(index).name || `${index + 1}号楼`;
  const roofPoint = (index, part) => {
    const item = building(index);
    return {
      x: item.x + (part === '排水口' ? -1.15 : 0.85),
      y: Math.max(safeHeight, (Number(item.worldHeight) || 8) + 3.6),
      z: item.z + (part === '排水口' ? 0.9 : -0.55),
      label: `${name(index)}${part}`
    };
  };
  const facadePoint = (index, side, z) => ({
    x: building(index).x,
    y: safeHeight,
    z,
    label: `${name(index)}${side}`
  });
  let points;

  if (routeMode === 'roof') {
    points = [
      home,
      { x: west, y: safeHeight, z: -14.6, label: '西侧爬升廊道' },
      roofPoint(0, '设备区'), roofPoint(1, '排水口'), roofPoint(2, '设备区'), roofPoint(3, '设备区'),
      { x: east, y: safeHeight, z: -5.2, label: '东侧转换廊道' },
      roofPoint(7, '排水口'), roofPoint(6, '设备区'), roofPoint(5, '排水口'), roofPoint(4, '设备区'),
      { x: west, y: safeHeight, z: 5.2, label: '西侧转换廊道' },
      roofPoint(8, '设备区'), roofPoint(9, '排水口'), roofPoint(10, '设备区'), roofPoint(11, '排水口'),
      { x: east, y: safeHeight, z: 15.8, label: '南侧返航廊道' },
      { x: 0, y: safeHeight, z: 17.2, label: '南门上空' },
      { x: -20.4, y: safeHeight, z: 16.4, label: '西侧返航廊道' },
      { ...home }
    ];
  } else if (routeMode === 'orbit') {
    points = [
      home,
      { x: west, y: panoramaHeight, z: 0, label: '西侧上空' },
      { x: -20.2, y: panoramaHeight, z: 16.5, label: '西南角' },
      { x: 0, y: panoramaHeight + 0.5, z: 18.2, label: '南侧边界' },
      { x: 20.2, y: panoramaHeight, z: 16.5, label: '东南角' },
      { x: 21.2, y: panoramaHeight + 0.6, z: 0, label: '东侧边界' },
      { x: 20.2, y: panoramaHeight, z: -16.5, label: '东北角' },
      { x: 0, y: panoramaHeight + 0.8, z: -18.2, label: '北侧边界' },
      { x: -20.2, y: panoramaHeight, z: -16.5, label: '西北角' },
      { x: -20.4, y: panoramaHeight, z: 0, label: '西侧返航廊道' },
      { ...home }
    ];
  } else if (routeMode === 'perimeter') {
    points = [
      home,
      { x: -20.5, y: cruiseHeight, z: 17, label: '西南边界' },
      { x: -20.5, y: cruiseHeight, z: 0, label: '西侧围栏' },
      { x: -20.5, y: cruiseHeight, z: -17, label: '西北角' },
      { x: -9.9, y: cruiseHeight + 0.4, z: -17, label: '北侧绿带' },
      { x: 0, y: cruiseHeight, z: -17, label: '北门区域' },
      { x: 9.9, y: cruiseHeight + 0.4, z: -17, label: '东北公共区' },
      { x: 20.5, y: cruiseHeight + 0.4, z: -17, label: '东北角' },
      { x: 20.5, y: cruiseHeight, z: 0, label: '东侧围栏' },
      { x: 20.5, y: cruiseHeight, z: 17, label: '东南角' },
      { x: 9.9, y: cruiseHeight + 0.3, z: 17, label: '东南绿带' },
      { x: 0, y: cruiseHeight, z: 17, label: '南门区域' },
      { x: -9.9, y: cruiseHeight + 0.3, z: 17, label: '西南绿带' },
      { ...home }
    ];
  } else if (routeMode === 'public') {
    points = [
      home,
      { x: -19.5, y: cruiseHeight, z: 5.2, label: '西门通道' },
      { x: -9.9, y: cruiseHeight + 0.3, z: 5.2, label: '西组团绿带' },
      { x: 0, y: cruiseHeight + 0.8, z: 5.2, label: '中央路口' },
      { x: 9.9, y: cruiseHeight + 0.3, z: 5.2, label: '东组团绿带' },
      { x: 19.5, y: cruiseHeight, z: 5.2, label: '东门通道' },
      { x: 19.5, y: cruiseHeight + 0.3, z: 16.8, label: '东南公共区' },
      { x: 9.9, y: cruiseHeight + 0.4, z: 17.5, label: '东侧活动广场' },
      { x: 0, y: cruiseHeight + 0.6, z: 17.5, label: '中央水景广场' },
      { x: 0, y: cruiseHeight + 0.3, z: 5.2, label: '南侧中央道路' },
      { x: 0, y: cruiseHeight + 0.5, z: -5.2, label: '北侧中央道路' },
      { x: 0, y: cruiseHeight + 0.4, z: -17.5, label: '北侧活动广场' },
      { x: -19.5, y: cruiseHeight + 0.3, z: -17.5, label: '西北公共区' },
      { x: -19.5, y: cruiseHeight, z: 16.8, label: '西侧返航廊道' },
      { ...home }
    ];
  } else {
    points = [home, { x: west, y: safeHeight, z: 14.6, label: '西侧爬升廊道' }];
    for (let row = 0; row < 3; row += 1) {
      const start = row * 4;
      const centerZ = building(start).z || 0;
      const depth = Number(building(start).depth) || 6.2;
      const northZ = centerZ - depth / 2 - 1.05;
      const southZ = centerZ + depth / 2 + 1.05;
      points.push({ x: west, y: safeHeight, z: northZ, label: `第${row + 1}排北侧廊道` });
      for (let column = 0; column < 4; column += 1) points.push(facadePoint(start + column, '北立面', northZ));
      points.push({ x: east, y: safeHeight, z: northZ, label: `第${row + 1}排东北角` });
      points.push({ x: east, y: safeHeight, z: southZ, label: `第${row + 1}排东南角` });
      for (let column = 3; column >= 0; column -= 1) points.push(facadePoint(start + column, '南立面', southZ));
      points.push({ x: west, y: safeHeight, z: southZ, label: `第${row + 1}排西南角` });
    }
    points.push({ x: -20.4, y: safeHeight, z: 16.4, label: '西侧返航廊道' }, { ...home });
  }

  return points.map((point, index) => routePoint(point, index, routeMode));
}

export function buildRouteData(points) {
  const source = Array.isArray(points) ? points : [];
  if (!source.length) return { samples: [], distances: [], length: 0, waypointProgress: [] };

  const samples = Array.from(
    { length: ROUTE_SAMPLE_COUNT },
    (_, index) => catmullPoint(source, index / (ROUTE_SAMPLE_COUNT - 1))
  );
  const distances = [0];
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    distances.push(distances[index - 1] + Math.hypot(
      current.x - previous.x,
      current.y - previous.y,
      current.z - previous.z
    ));
  }
  const length = distances[distances.length - 1];
  const waypointProgress = source.map(point => {
    let nearest = 0;
    let nearestDistance = Infinity;
    samples.forEach((sample, index) => {
      const distance = Math.hypot(sample.x - point.x, sample.y - point.y, sample.z - point.z);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    });
    return length ? distances[nearest] / length : 0;
  });

  return { samples, distances, length, waypointProgress };
}

export function sampleRoute(routeData, progress) {
  if (!routeData?.samples?.length) {
    return { point: { x: 0, y: 0, z: 0 }, tangent: { x: 1, y: 0, z: 0 }, distance: 0 };
  }
  if (!routeData.length) {
    return { point: { ...routeData.samples[0] }, tangent: { x: 1, y: 0, z: 0 }, distance: 0 };
  }

  const distance = clamp(Number(progress) || 0, 0, 1) * routeData.length;
  let low = 0;
  let high = routeData.distances.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (routeData.distances[middle] <= distance) low = middle;
    else high = middle - 1;
  }
  const index = Math.min(routeData.samples.length - 1, low + 1);
  const previousDistance = routeData.distances[low];
  const segmentLength = routeData.distances[index] - previousDistance;
  const t = segmentLength > 0 ? clamp((distance - previousDistance) / segmentLength, 0, 1) : 0;
  const previous = routeData.samples[low];
  const next = routeData.samples[index];
  const before = routeData.samples[Math.max(0, low - 1)];
  const after = routeData.samples[Math.min(routeData.samples.length - 1, index + 1)];
  const point = {
    x: lerp(previous.x, next.x, t),
    y: lerp(previous.y, next.y, t),
    z: lerp(previous.z, next.z, t)
  };
  let tangent = { x: after.x - before.x, y: after.y - before.y, z: after.z - before.z };
  let tangentLength = Math.hypot(tangent.x, tangent.y, tangent.z);
  if (tangentLength < 1e-9) {
    tangent = { x: next.x - previous.x, y: next.y - previous.y, z: next.z - previous.z };
    tangentLength = Math.hypot(tangent.x, tangent.y, tangent.z);
  }
  if (tangentLength < 1e-9) {
    tangent = { x: 1, y: 0, z: 0 };
    tangentLength = 1;
  }

  return {
    point,
    tangent: {
      x: tangent.x / tangentLength,
      y: tangent.y / tangentLength,
      z: tangent.z / tangentLength
    },
    distance
  };
}

export function activeWaypointIndex(progress, routeData) {
  let active = 0;
  const value = clamp(Number(progress) || 0, 0, 1);
  routeData?.waypointProgress?.forEach((threshold, index) => {
    if (value + 0.0001 >= threshold) active = index;
  });
  return active;
}

export function validateRouteClearance(routeData, buildings, clearance = DEFAULT_CLEARANCE) {
  if (!Array.isArray(routeData?.samples) || !routeData.samples.length) return false;
  const margin = Math.max(0, Number(clearance) || 0);
  return routeData.samples.every(point => !(Array.isArray(buildings) ? buildings : []).some(building => (
    point.y < Number(building.worldHeight) + 1
    && pointInBuilding(point, building, margin)
  )));
}

export function createVehicleRouteData() {
  const points = [
    { x: -19.5, y: 0, z: -16.5 },
    { x: 19.5, y: 0, z: -16.5 },
    { x: 19.5, y: 0, z: 16.5 },
    { x: -19.5, y: 0, z: 16.5 }
  ];
  const distances = [0];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    distances.push(distances[index - 1] + Math.hypot(current.x - previous.x, current.z - previous.z));
  }
  const last = points[points.length - 1];
  const first = points[0];
  const length = distances[distances.length - 1] + Math.hypot(first.x - last.x, first.z - last.z);
  return { points, distances, length, closed: true };
}

export function sampleVehicleRoute(routeData, distance) {
  const fallback = { point: { x: 0, y: 0, z: 0 }, tangent: { x: 1, y: 0, z: 0 }, distance: 0, segmentIndex: 0 };
  if (!routeData?.points?.length || !(routeData.length > 0)) return fallback;

  const cumulative = ((Number(distance) || 0) % routeData.length + routeData.length) % routeData.length;
  let low = 0;
  let high = routeData.distances.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (routeData.distances[middle] <= cumulative) low = middle;
    else high = middle - 1;
  }
  const segmentIndex = routeData.closed ? low % routeData.points.length : Math.min(low, routeData.points.length - 1);
  const nextIndex = (segmentIndex + 1) % routeData.points.length;
  const start = routeData.points[segmentIndex];
  const end = routeData.points[nextIndex];
  const startDistance = routeData.distances[segmentIndex];
  const segmentLength = routeData.closed && segmentIndex === routeData.points.length - 1
    ? routeData.length - startDistance
    : routeData.distances[nextIndex] - startDistance;
  const t = segmentLength > 0 ? clamp((cumulative - startDistance) / segmentLength, 0, 1) : 0;
  const tangentLength = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) || 1;

  return {
    point: {
      x: lerp(start.x, end.x, t),
      y: lerp(start.y, end.y, t),
      z: lerp(start.z, end.z, t)
    },
    tangent: {
      x: (end.x - start.x) / tangentLength,
      y: (end.y - start.y) / tangentLength,
      z: (end.z - start.z) / tangentLength
    },
    distance: cumulative,
    segmentIndex
  };
}

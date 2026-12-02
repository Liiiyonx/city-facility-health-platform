const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function number(value, label, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    const error = new Error(`${label}应在 ${min}—${max} 之间`);
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  return value;
}

function layoutBuildings(buildings) {
  const columns = Math.max(1, Math.ceil(Math.sqrt(buildings.length)));
  const rows = Math.max(1, Math.ceil(buildings.length / columns));
  const dimensions = buildings.map((building) => {
    const area = Math.max(1, building.area || 3200);
    const width = Number(clamp(Math.sqrt(area * 0.58), 14, 36).toFixed(2));
    const depth = Number(clamp(area / width, 10, 32).toFixed(2));
    const floors = Math.max(1, Math.round(building.floors || 6));
    const height = Number(Math.max(3, building.height || floors * 3).toFixed(2));
    return { width, depth, floors, height };
  });
  const maxWidth = Math.max(...dimensions.map((item) => item.width), 14);
  const maxDepth = Math.max(...dimensions.map((item) => item.depth), 10);
  return buildings.map((building, index) => {
    const size = dimensions[index];
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      ...building,
      ...size,
      position: {
        x: Number(((column - (columns - 1) / 2) * (maxWidth + 12)).toFixed(2)),
        y: 0,
        z: Number(((row - (rows - 1) / 2) * (maxDepth + 14)).toFixed(2))
      },
      roof: building.roofType === '坡屋面' ? 'gable' : 'flat',
      modelId: `parametric-${building.id}`,
      source: '台账参数化生成'
    };
  });
}

function buildingBounds(building, clearance = 0) {
  return {
    minX: building.position.x - building.width / 2 - clearance,
    maxX: building.position.x + building.width / 2 + clearance,
    minY: building.position.y - clearance,
    maxY: building.position.y + building.height + clearance,
    minZ: building.position.z - building.depth / 2 - clearance,
    maxZ: building.position.z + building.depth / 2 + clearance
  };
}

function distanceToBounds(point, bounds) {
  const dx = Math.max(bounds.minX - point.x, 0, point.x - bounds.maxX);
  const dy = Math.max(bounds.minY - point.y, 0, point.y - bounds.maxY);
  const dz = Math.max(bounds.minZ - point.z, 0, point.z - bounds.maxZ);
  return Math.hypot(dx, dy, dz);
}

function interpolate(start, end, ratio) {
  return {
    x: start.x + (end.x - start.x) * ratio,
    y: start.y + (end.y - start.y) * ratio,
    z: start.z + (end.z - start.z) * ratio
  };
}

function pathLength(points) {
  return points.slice(1).reduce((total, point, index) => total + Math.hypot(
    point.x - points[index].x,
    point.y - points[index].y,
    point.z - points[index].z
  ), 0);
}

function checkRoute(points, buildings, clearance = 2) {
  const bounds = buildings.map((building) => ({
    id: building.id,
    name: building.name,
    actual: buildingBounds(building),
    safe: buildingBounds(building, clearance)
  }));
  let minimumClearance = Infinity;
  const violations = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    const samples = Math.max(2, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) / 0.75));
    for (let sample = 0; sample <= samples; sample += 1) {
      const point = interpolate(start, end, sample / samples);
      for (const building of bounds) {
        const safeDistance = distanceToBounds(point, building.safe);
        minimumClearance = Math.min(minimumClearance, distanceToBounds(point, building.actual));
        if (safeDistance < 0.01 && violations.length < 12) {
          violations.push({ buildingId: building.id, segment: index, point });
        }
      }
    }
  }
  return {
    passed: violations.length === 0,
    safetyClearanceMeters: clearance,
    minimumClearanceMeters: Number.isFinite(minimumClearance) ? Number(minimumClearance.toFixed(2)) : null,
    sampleCount: points.slice(1).reduce((total, point, index) => total + Math.max(2, Math.ceil(Math.hypot(
      point.x - points[index].x, point.y - points[index].y, point.z - points[index].z
    ) / 0.75)) + 1, 0),
    violations
  };
}

function makeRoutes(buildings) {
  if (!buildings.length) return [];
  const routes = [];
  const facade = [];
  const roof = [];
  const transitAltitude = Math.max(...buildings.map((building) => building.height)) + 12;
  for (const building of buildings) {
    const { x, z } = building.position;
    const { width, depth, height } = building;
    const transitPoint = { x, y: transitAltitude, z: z + depth / 2 + 14 };
    facade.push(
      transitPoint,
      { x: x - width / 2 - 5, y: height * 0.55, z: z + depth / 2 + 8 },
      { x: x + width / 2 + 5, y: height * 0.55, z: z + depth / 2 + 8 },
      { x: x + width / 2 + 5, y: height + 4, z: z + depth / 2 + 8 },
      { x: x - width / 2 - 5, y: height + 4, z: z + depth / 2 + 8 },
      transitPoint
    );
    roof.push(
      transitPoint,
      { x, y: height + 9, z: z - depth / 2 - 4 },
      { x, y: height + 9, z: z + depth / 2 + 4 },
      transitPoint
    );
  }
  if (facade.length) routes.push({ id: 'facade', name: '立面巡检', points: facade, speedMps: 4.5 });
  if (roof.length) routes.push({ id: 'roof', name: '屋面巡检', points: roof, speedMps: 4 });
  const minX = Math.min(...buildings.map((item) => item.position.x - item.width / 2)) - 12;
  const maxX = Math.max(...buildings.map((item) => item.position.x + item.width / 2)) + 12;
  const minZ = Math.min(...buildings.map((item) => item.position.z - item.depth / 2)) - 12;
  const maxZ = Math.max(...buildings.map((item) => item.position.z + item.depth / 2)) + 12;
  const perimeterHeight = Math.max(...buildings.map((item) => item.height)) + 10;
  const perimeter = [
    { x: minX, y: perimeterHeight, z: minZ },
    { x: maxX, y: perimeterHeight, z: minZ },
    { x: maxX, y: perimeterHeight, z: maxZ },
    { x: minX, y: perimeterHeight, z: maxZ },
    { x: minX, y: perimeterHeight, z: minZ }
  ];
  routes.push({ id: 'perimeter', name: '园区围界', points: perimeter, speedMps: 5.5 });
  return routes.map((route) => {
    const length = pathLength(route.points);
    return {
      ...route,
      lengthMeters: Number(length.toFixed(2)),
      estimatedSeconds: Math.ceil(length / route.speedMps),
      collisionCheck: checkRoute(route.points, buildings)
    };
  });
}

export function createDigitalModel(facility, buildings = [], components = []) {
  const modeledBuildings = layoutBuildings(buildings);
  const componentsByBuilding = new Map();
  for (const component of components) {
    const list = componentsByBuilding.get(component.buildingId) || [];
    list.push(component);
    componentsByBuilding.set(component.buildingId, list);
  }
  for (const building of modeledBuildings) {
    building.components = (componentsByBuilding.get(building.id) || []).map((component, index) => ({
      ...component,
      position: {
        x: building.position.x + (index % 2 ? 1 : -1) * building.width * 0.22,
        y: component.type === '屋面' ? building.height + 0.2 : building.height * (0.42 + index * 0.16),
        z: component.type === '屋面' ? building.position.z : building.position.z + building.depth / 2 + 0.12
      }
    }));
  }
  const routes = makeRoutes(modeledBuildings);
  return {
    facility: { id: facility.id, name: facility.name, structure: facility.structure, builtYear: facility.built_year },
    modelVersion: 'PARAMETRIC-DEMO-0.1',
    source: '由设施台账确定性生成，非实测三维模型',
    units: 'meters',
    parameters: {
      floorHeightMeters: 3,
      roadWidthMeters: 6,
      routeSafetyClearanceMeters: 2,
      layout: `${Math.max(1, Math.ceil(Math.sqrt(modeledBuildings.length)))} 列参数化布局`
    },
    buildings: modeledBuildings,
    routes,
    validation: {
      buildingCountMatches: modeledBuildings.length === buildings.length,
      componentCountMatches: modeledBuildings.reduce((sum, item) => sum + item.components.length, 0) === components.length,
      allRoutesClear: routes.length > 0 && routes.every((route) => route.collisionCheck.passed)
    },
    disclaimer: '参数化模型与碰撞校核仅用于本地流程演示；执行真实飞行前须使用实测模型、现场踏勘和适航审核。'
  };
}

export function calibrateDetectionGeometry(geometry = {}, input = {}) {
  const imageWidth = number(input.imageWidthPx, '原图宽度', 1, 30_000);
  const imageHeight = number(input.imageHeightPx, '原图高度', 1, 30_000);
  const pixelLength = number(input.lengthPx ?? geometry.length, '缺陷长度', 0.000001, 30_000);
  const pixelWidth = number(input.widthPx ?? geometry.width, '缺陷宽度', 0.000001, 30_000);
  const hasReference = input.referenceLengthPx !== undefined || input.referenceLengthMeters !== undefined;
  if (hasReference && (input.referenceLengthPx === undefined || input.referenceLengthMeters === undefined)) {
    const error = new Error('参照物标定必须同时提供像素长度和实际长度');
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  let metersPerPixel;
  let method;
  let relativeUncertainty;
  let cameraCrossCheck = null;
  if (hasReference) {
    const referencePixels = number(input.referenceLengthPx, '参照物像素长度', 0.01, 30_000);
    const referenceMeters = number(input.referenceLengthMeters, '参照物实际长度', 0.001, 1000);
    metersPerPixel = referenceMeters / referencePixels;
    method = '参照物尺度';
    relativeUncertainty = 0.1;
  } else {
    const focalLength = number(input.focalLengthPx, '焦距', 0.01, 100_000);
    const distance = number(input.distanceMeters, '拍摄距离', 0.05, 2000);
    const sensorWidth = number(input.sensorWidthMm, '传感器宽度', 0.01, 100);
    metersPerPixel = distance * (sensorWidth / 1000) / (focalLength * imageWidth);
    method = '相机针孔模型';
    relativeUncertainty = 0.15;
  }
  if (input.focalLengthPx !== undefined && input.distanceMeters !== undefined && input.sensorWidthMm !== undefined && hasReference) {
    const focalLength = number(input.focalLengthPx, '焦距', 0.01, 100_000);
    const distance = number(input.distanceMeters, '拍摄距离', 0.05, 2000);
    const sensorWidth = number(input.sensorWidthMm, '传感器宽度', 0.01, 100);
    const cameraScale = distance * (sensorWidth / 1000) / (focalLength * imageWidth);
    cameraCrossCheck = Number((Math.abs(cameraScale - metersPerPixel) / metersPerPixel * 100).toFixed(1));
  }
  if (!Number.isFinite(metersPerPixel) || metersPerPixel <= 0 || metersPerPixel > 100) {
    const error = new Error('标定尺度不合理，请检查焦距、距离、传感器宽度或参照物参数');
    error.code = 'VALIDATION_ERROR';
    error.status = 400;
    throw error;
  }
  const length = pixelLength * metersPerPixel;
  const width = pixelWidth * metersPerPixel;
  return {
    ...geometry,
    length: Number(length.toFixed(6)),
    width: Number(width.toFixed(6)),
    area: Number((length * width).toFixed(6)),
    unit: 'm',
    calibrated: true,
    calibration: {
      method,
      metersPerPixel: Number(metersPerPixel.toFixed(12)),
      imageWidthPx: imageWidth,
      imageHeightPx: imageHeight,
      sourceLengthPx: pixelLength,
      sourceWidthPx: pixelWidth,
      relativeUncertainty,
      cameraCrossCheckDifferencePercent: cameraCrossCheck,
      calibratedAt: new Date().toISOString(),
      disclaimer: '尺寸由输入参数估算，非现场实测；缺陷等级与AI置信度不因标定自动改变。'
    }
  };
}

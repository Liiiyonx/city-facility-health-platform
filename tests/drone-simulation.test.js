import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFECT_REFERENCES, defectReferenceAlt, defectReferenceAttribution, getDefectReference } from '../public/admin/drone/defect-detail.js';
import { CameraRig } from '../public/admin/drone/camera.js';
import { ROUTES } from '../public/admin/drone/config.js';
import { makeBuildings } from '../public/admin/drone/geometry.js';
import { createDefects, createVehicles, missionEventCandidates } from '../public/admin/drone/mock.js';
import {
  activeWaypointIndex,
  buildRouteData,
  createVehicleRouteData,
  cruiseWorldHeight,
  effectiveCruiseAltitude,
  makeRoute,
  sampleRoute,
  sampleVehicleRoute,
  validateRouteClearance
} from '../public/admin/drone/route.js';
import { DroneSimulation, getMissionPhase } from '../public/admin/drone/simulation.js';

const buildings = makeBuildings({
  facility: { id: 'fac-test', name: '模拟园区', riskGrade: 'II' },
  buildings: [18, 21, 24, 27, 30, 33].map((height, index) => ({
    id: `building-${index + 1}`,
    name: `${index + 1}号楼`,
    height
  }))
});

function minimumCircularGap(vehicles, length) {
  let minimum = Infinity;
  vehicles.forEach(vehicle => {
    vehicles.forEach(other => {
      if (vehicle.id === other.id) return;
      const gap = ((other.routeDistance - vehicle.routeDistance) % length + length) % length;
      minimum = Math.min(minimum, gap);
    });
  });
  return minimum;
}

function minimumSpatialGap(simulation) {
  const samples = simulation.vehicles.map(vehicle => sampleVehicleRoute(simulation.vehicleRouteData, vehicle.routeDistance).point);
  let minimum = Infinity;
  samples.forEach((point, index) => {
    samples.slice(index + 1).forEach(other => {
      minimum = Math.min(minimum, Math.hypot(point.x - other.x, point.z - other.z));
    });
  });
  return minimum;
}

test('社区生成十二栋建筑且补充楼栋明确标注模拟来源', () => {
  assert.equal(buildings.length, 12);
  assert.equal(buildings.filter(building => building.simulated).length, 6);
  assert.ok(buildings.filter(building => building.simulated).every(building => building.dataSource === 'SIMULATED_DATA' && building.notice));
  assert.equal(new Set(buildings.map(building => building.id)).size, 12);
  assert.equal(new Set(buildings.map(building => building.architectureStyle)).size, 3);
  assert.ok(buildings.every(building => building.floors >= 4 && building.roofType && Number.isFinite(building.front)));
});

test('立面和屋面航线覆盖全部十二栋建筑', () => {
  const facade = makeRoute(buildings, 'facade', 42);
  const roof = makeRoute(buildings, 'roof', 42);
  assert.equal(facade.filter(point => /[南北]立面$/.test(point.label)).length, 24);
  assert.equal(roof.filter(point => /(设备区|排水口)$/.test(point.label)).length, 12);
});

test('五条无人机航线在不同模拟高度下净空有效', () => {
  for (const altitude of [25, 42, 80]) {
    for (const route of Object.keys(ROUTES)) {
      const points = makeRoute(buildings, route, altitude);
      const routeData = buildRouteData(points);
      assert.equal(validateRouteClearance(routeData, buildings), true, `${route} / ${altitude}m 航线发生碰撞`);
      assert.equal(points[0].x, points.at(-1).x);
      assert.equal(points[0].z, points.at(-1).z);
      assert.ok(routeData.length > 0);
    }
  }
});

test('净空检测只统计低空且落入建筑外扩范围的采样点', () => {
  const building = { x: 0, z: 0, width: 4, depth: 4, worldHeight: 8 };
  const lowInside = { samples: [{ x: 0, y: 8.9, z: 0 }] };
  const safeHeight = { samples: [{ x: 0, y: 9, z: 0 }] };
  const highInside = { samples: [{ x: 0, y: 12, z: 0 }] };
  const outsideBody = { samples: [{ x: 2.3, y: 2, z: 0 }] };
  assert.equal(validateRouteClearance(lowInside, [building]), false);
  assert.equal(validateRouteClearance(safeHeight, [building]), true);
  assert.equal(validateRouteClearance(highInside, [building]), true);
  assert.equal(validateRouteClearance(outsideBody, [building], 0), true);
  assert.equal(validateRouteClearance(outsideBody, [building], 0.65), false);
});

test('Catmull-Rom 等弧长采样近似匀速且返回单位切向量', () => {
  for (const route of Object.keys(ROUTES)) {
    const routeData = buildRouteData(makeRoute(buildings, route, 42));
    const steps = 120;
    const lengths = [];
    let previous = sampleRoute(routeData, 0).point;
    for (let index = 1; index <= steps; index += 1) {
      let chunkLength = 0;
      for (let substep = 1; substep <= 10; substep += 1) {
        const sample = sampleRoute(routeData, (index - 1 + substep / 10) / steps);
        chunkLength += Math.hypot(
          sample.point.x - previous.x,
          sample.point.y - previous.y,
          sample.point.z - previous.z
        );
        previous = sample.point;
      }
      lengths.push(chunkLength);
      const endpoint = sampleRoute(routeData, index / steps);
      assert.ok(Math.abs(Math.hypot(endpoint.tangent.x, endpoint.tangent.y, endpoint.tangent.z) - 1) < 1e-9);
      assert.ok(Math.abs(endpoint.distance - routeData.length * index / steps) < 1e-9);
    }
    const mean = lengths.reduce((sum, value) => sum + value, 0) / lengths.length;
    const maxDeviation = Math.max(...lengths.map(value => Math.abs(value - mean) / mean));
    assert.ok(maxDeviation < 0.08, `${route} 等弧长步长偏差过大: ${maxDeviation}`);
    assert.equal(activeWaypointIndex(1, routeData), routeData.waypointProgress.length - 1);
  }
});

test('车辆园区环路闭合且按累计距离采样', () => {
  const routeData = createVehicleRouteData();
  assert.equal(routeData.closed, true);
  assert.equal(routeData.length, 144);
  assert.deepEqual(routeData.distances, [0, 39, 72, 111]);
  assert.deepEqual(sampleVehicleRoute(routeData, 0).point, sampleVehicleRoute(routeData, 144).point);
  const middle = sampleVehicleRoute(routeData, 18);
  assert.ok(Math.abs(middle.point.x + 1.5) < 1e-9);
  assert.ok(Math.abs(middle.point.z + 16.5) < 1e-9);
});

test('任务阶段按待机、起飞、巡航、采集、返航、降落顺序推进', () => {
  const cases = [
    [0, 'standby'],
    [0.1, 'takeoff'],
    [0.3, 'cruise'],
    [0.75, 'inspect'],
    [0.92, 'return'],
    [0.99, 'land']
  ];
  cases.forEach(([progress, phase]) => assert.equal(getMissionPhase('facade', progress), phase));
  const simulation = new DroneSimulation({ buildings, playing: false });
  cases.forEach(([progress, phase]) => {
    simulation.setProgress(progress);
    assert.equal(simulation.phase, phase);
  });
});

test('暂停时无人机、车辆、信号与模拟时间不变，恢复后连续推进', () => {
  const simulation = new DroneSimulation({ buildings, progress: 0.12, playing: false });
  const before = simulation.getTelemetry();
  simulation.update(2);
  assert.equal(simulation.progress, before.progress);
  assert.equal(simulation.simulationTime, before.simulationTime);
  assert.deepEqual(simulation.vehicles.map(vehicle => vehicle.routeDistance), before.vehicles.map(vehicle => vehicle.routeDistance));
  assert.deepEqual(simulation.trafficLights, before.trafficLights);

  simulation.toggle();
  simulation.update(0.5);
  assert.ok(Math.abs(simulation.progress - (0.12 + 0.5 / ROUTES.facade.duration)) < 1e-9);
  assert.ok(Math.abs(simulation.simulationTime - 0.5) < 1e-9);
  assert.ok(simulation.vehicles.some((vehicle, index) => vehicle.routeDistance !== before.vehicles[index].routeDistance));
});

test('故障停车时后车保持安全跟车距离', () => {
  const simulation = new DroneSimulation({ buildings, playing: true });
  simulation.vehicles[0].routeDistance = 28;
  simulation.vehicles[1].routeDistance = 20;
  simulation.vehicles[2].routeDistance = 16;
  simulation.triggerFault('veh-2');
  const faultDistance = simulation.vehicles[1].routeDistance;
  for (let index = 0; index < 40; index += 1) {
    simulation.update(0.05);
    assert.ok(minimumCircularGap(simulation.vehicles, simulation.vehicleRouteData.length) >= 1.2);
    assert.ok(minimumSpatialGap(simulation) >= 1.2 - 1e-6);
  }
  assert.equal(simulation.vehicles[1].routeDistance, faultDistance);
  assert.equal(simulation.vehicles[1].state, 'fault');
  assert.equal(simulation.alarm.active, true);
  assert.ok(simulation.vehicles[1].routeDistance - simulation.vehicles[2].routeDistance >= 1.2);
});

test('车辆闭环行驶经过路口和转角时始终维持安全间距', () => {
  const simulation = new DroneSimulation({ buildings, progress: 0, playing: true });
  for (let second = 0; second < 60; second += 1) {
    simulation.update(1);
    assert.ok(minimumCircularGap(simulation.vehicles, simulation.vehicleRouteData.length) >= 1.2);
    assert.ok(minimumSpatialGap(simulation) >= 1.2 - 1e-6);
  }
});

test('故障警报在五秒模拟时间后自动恢复，跨过阈值只自动触发一次', () => {
  const manual = new DroneSimulation({ buildings, playing: true });
  manual.triggerFault();
  manual.update(4.9);
  assert.equal(manual.alarm.active, true);
  assert.ok(Math.abs(manual.faultTimer - 0.1) < 1e-8);
  manual.update(0.2);
  assert.equal(manual.alarm, null);
  assert.equal(manual.faultVehicleId, null);
  assert.equal(manual.faultTimer, 0);
  assert.equal(manual.vehicles[1].state !== 'fault', true);

  const automatic = new DroneSimulation({ buildings, progress: 0.455, playing: true });
  automatic.update(122);
  assert.equal(automatic.completed, true);
  assert.equal(automatic._autoFaultTriggered, true);
  assert.equal(automatic.getEvents().filter(event => event.type === 'fault').length, 1);
  assert.equal(automatic.alarm, null);
});

test('路口红灯存在让行状态且车辆停在停止线前', () => {
  const simulation = new DroneSimulation({ buildings, playing: true });
  simulation.simulationTime = 6.9;
  simulation.vehicles[0].routeDistance = 19;
  simulation.vehicles[1].routeDistance = 58;
  simulation.vehicles[2].routeDistance = 82;
  simulation.vehicles[3].routeDistance = 112;
  simulation.update(0.2);
  assert.ok(simulation.trafficLights.length >= 4);
  assert.ok(simulation.trafficLights.some(light => light.state.includes('red')));
  assert.equal(simulation.vehicles[0].state, 'yielding');
  assert.ok(simulation.vehicles[0].routeDistance <= 19.46);
});

test('模拟缺陷、车辆与任务事件明确标注数据来源', () => {
  const defects = createDefects(buildings, { id: 'fac-test', name: '模拟园区' });
  assert.equal(defects.length, buildings.length);
  defects.forEach((defect, index) => {
    assert.equal(defect.buildingId, buildings[index].id);
    assert.equal(defect.simulated, true);
    assert.match(defect.notice, /非真实检测结果/);
    for (const key of ['id', 'type', 'grade', 'confidence', 'status', 'position']) {
      assert.ok(Object.hasOwn(defect, key));
    }
  });
  const vehicles = createVehicles();
  assert.equal(vehicles.length, 4);
  vehicles.forEach(vehicle => {
    assert.equal(vehicle.simulated, true);
    for (const key of ['id', 'name', 'color', 'routeDistance', 'speed', 'state']) {
      assert.ok(Object.hasOwn(vehicle, key));
    }
  });
  const events = missionEventCandidates(0.8, 2, '建筑立面巡检');
  assert.equal(events.length, 3);
  assert.ok(events.every(event => event.simulated));
});

function jpegDimensions(buffer) {
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9) continue;
    const length = buffer.readUInt16BE(offset);
    if ([0xc0, 0xc1, 0xc2, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { width: buffer.readUInt16BE(offset + 5), height: buffer.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  throw new Error('JPEG 中未找到尺寸信息');
}

test('六类缺陷均映射到带署名的本地真实参考照片', () => {
  const types = ['crack', 'hollow', 'spall', 'leak', 'corrosion', 'sealant'];
  assert.deepEqual(Object.keys(DEFECT_REFERENCES), types);
  assert.equal(Object.isFrozen(DEFECT_REFERENCES), true);
  types.forEach(type => {
    const reference = getDefectReference(type);
    assert.equal(reference.type, type);
    assert.match(reference.image, /^\.\/assets\/defect-references\/[a-z]+\.jpg$/);
    for (const field of ['photoTitle', 'creator', 'article', 'sourceUrl', 'figure', 'license', 'licenseUrl']) {
      assert.ok(reference[field], `${type} 缺少 ${field}`);
    }
    assert.equal(reference.license, 'CC BY 4.0');
    assert.equal(reference.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
    const file = readFileSync(new URL(`../public/admin${reference.image.slice(1)}`, import.meta.url));
    assert.ok(file.length > 10000, `${type} 图片文件过小`);
    assert.deepEqual([...file.subarray(0, 3)], [0xff, 0xd8, 0xff], `${type} 不是 JPEG 图片`);
    assert.match(defectReferenceAlt(reference, '裂缝'), /真实参考照片.*非本设施实拍.*非检测证据/);
    assert.match(defectReferenceAttribution(reference), /Chew|Kimura|Cho/);
    assert.match(defectReferenceAttribution(reference), /CC BY 4\.0.*裁剪\/缩放/);
  });
  assert.equal(getDefectReference('unknown'), null);
});

test('墙面裂缝与饰面缺失照片保留可放大的原生像素', () => {
  const crack = readFileSync(new URL('../public/admin/assets/defect-references/crack.jpg', import.meta.url));
  const spall = readFileSync(new URL('../public/admin/assets/defect-references/spall.jpg', import.meta.url));
  assert.deepEqual(jpegDimensions(crack), { width: 1189, height: 794 });
  assert.deepEqual(jpegDimensions(spall), { width: 2206, height: 1576 });
  assert.match(getDefectReference('crack').article, /Crack Detection on Concrete Structures/);
  assert.match(getDefectReference('spall').photoTitle, /外墙饰面/);
});

test('遥测高度与航线几何使用同一净空口径', () => {
  for (const altitude of [25, 42, 80]) {
    const simulation = new DroneSimulation({ buildings, altitude, progress: 0.5, playing: false });
    const telemetry = simulation.getTelemetry();
    assert.equal(telemetry.effectiveAltitude, effectiveCruiseAltitude(buildings, altitude));
    const expectedAltitude = telemetry.effectiveAltitude + (simulation.getDroneSample().point.y - cruiseWorldHeight(buildings, altitude)) * 4.8;
    assert.ok(Math.abs(telemetry.altitude - expectedAltitude) < 1e-9);
    assert.ok(simulation.points.slice(1, -1).every(point => point.y >= telemetry.effectiveAltitude / 4.8 - 1e-9));
    assert.equal(simulation.points[0].y, 1.2);
    assert.equal(simulation.points.at(-1).y, 1.2);
    assert.equal(cruiseWorldHeight(buildings, altitude), telemetry.effectiveAltitude / 4.8);
  }
});

test('完成任务后禁止故障触发且提前清除手动故障不会再次自动触发', () => {
  const completed = new DroneSimulation({ buildings, progress: 1, playing: false });
  assert.equal(completed.triggerFault(), false);
  assert.equal(completed.alarm, null);

  const manual = new DroneSimulation({ buildings, progress: 0.2, playing: true });
  assert.equal(manual.triggerFault(), true);
  manual.clearFault();
  manual.setProgress(0.46);
  manual.update(0.05);
  assert.equal(manual.alarm, null);
  assert.equal(manual.getEvents().filter(event => event.type === 'fault').length, 1);
  assert.equal(manual.getEvents().filter(event => event.type === 'fault-cleared').length, 1);
});

test('车辆跟随相机持续跟随累计路程位置并在切换视角后解除', () => {
  const camera = new CameraRig('iso', true);
  camera.setFollow('vehicle', { id: 'veh-2', x: 1, z: 2 });
  camera.update(0.1, { x: 99, z: 99 }, { x: 8, z: 9 });
  assert.equal(camera.follow, 'vehicle');
  assert.equal(camera.followVehicleId, 'veh-2');
  assert.equal(camera.targetPanX, 8);
  assert.equal(camera.targetPanZ, 9);
  camera.setView('iso');
  assert.equal(camera.follow, null);
  assert.equal(camera.followVehicleId, null);
});

test('控制方法更新航线、高度、倍速并可重置模拟状态', () => {
  const simulation = new DroneSimulation({ buildings, playing: false, reducedMotion: true });
  const initialData = simulation.routeData;
  simulation.setAltitude(60).setSpeed(2).setRoute('roof');
  assert.equal(simulation.altitude, 60);
  assert.equal(simulation.speed, 2);
  assert.equal(simulation.route, 'roof');
  assert.notEqual(simulation.routeData, initialData);
  assert.equal(simulation.progress, 0);
  simulation.triggerFault();
  simulation.reset();
  assert.equal(simulation.progress, 0);
  assert.equal(simulation.simulationTime, 0);
  assert.equal(simulation.playing, false);
  assert.equal(simulation.alarm, null);
  assert.throws(() => simulation.setRoute('missing'), RangeError);
});

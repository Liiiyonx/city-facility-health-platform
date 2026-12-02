import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrateDetectionGeometry, createDigitalModel } from '../src/digital-model.js';

const fixture = {
  id: 'fac-test', name: '参数化测试小区', structure: '框架结构', built_year: 2005,
  buildings: [
    { id: 'b1', name: '1幢', floors: 6, height: 18, area: 3200, roofType: '平屋面' },
    { id: 'b2', name: '2幢', floors: 8, height: 24, area: 4600, roofType: '坡屋面' },
    { id: 'b3', name: '3幢', floors: 7, height: 21, area: 3900, roofType: '平屋面' }
  ],
  components: [
    { id: 'c1', buildingId: 'b1', name: '南立面', type: '外墙饰面' },
    { id: 'c2', buildingId: 'b2', name: '屋面', type: '屋面' }
  ]
};

test('参数化模型保留台账数量、尺寸与构件绑定且可重复生成', () => {
  const first = createDigitalModel(fixture, fixture.buildings, fixture.components);
  const second = createDigitalModel(fixture, fixture.buildings, fixture.components);
  assert.deepEqual(first, second);
  assert.equal(first.buildings.length, 3);
  assert.equal(first.buildings[0].height, 18);
  assert.equal(first.buildings[1].roof, 'gable');
  assert.equal(first.buildings[0].components[0].id, 'c1');
  assert.equal(first.buildings[1].components[0].position.y, 24.2);
  assert.deepEqual(first.validation, { buildingCountMatches: true, componentCountMatches: true, allRoutesClear: true });
  assert.match(first.disclaimer, /实测模型/);
});

test('三条航线逐段采样并全部通过建筑外扩净空校核', () => {
  const model = createDigitalModel(fixture, fixture.buildings, fixture.components);
  assert.deepEqual(model.routes.map(route => route.id), ['facade', 'roof', 'perimeter']);
  for (const route of model.routes) {
    assert.ok(route.points.length >= 2);
    assert.ok(route.lengthMeters > 0);
    assert.ok(route.estimatedSeconds > 0);
    assert.equal(route.collisionCheck.passed, true, `${route.name} 航线发生碰撞`);
    assert.ok(route.collisionCheck.minimumClearanceMeters >= 2);
    assert.ok(route.collisionCheck.sampleCount > route.points.length);
  }
});

test('无建筑台账时返回明确空模型而不伪造航线', () => {
  const model = createDigitalModel(fixture, [], []);
  assert.deepEqual(model.buildings, []);
  assert.deepEqual(model.routes, []);
  assert.equal(model.validation.allRoutesClear, false);
});

test('参照物标定将像素尺寸换算为米并保留原严重度', () => {
  const geometry = { length: 200, width: 12, area: 2400, unit: 'px', severity: 82, calibrated: false };
  const result = calibrateDetectionGeometry(geometry, {
    imageWidthPx: 4000, imageHeightPx: 3000, referenceLengthPx: 500, referenceLengthMeters: 1
  });
  assert.equal(result.length, 0.4);
  assert.equal(result.width, 0.024);
  assert.equal(result.area, 0.0096);
  assert.equal(result.unit, 'm');
  assert.equal(result.calibrated, true);
  assert.equal(result.severity, 82);
  assert.equal(result.calibration.method, '参照物尺度');
  assert.equal(result.calibration.metersPerPixel, 0.002);
  assert.equal(geometry.calibrated, false);
});

test('相机参数标定可计算地面分辨率并支持双方法交叉校验', () => {
  const geometry = { length: 100, width: 10, severity: 40 };
  const camera = calibrateDetectionGeometry(geometry, {
    imageWidthPx: 4000, imageHeightPx: 3000, focalLengthPx: 24, distanceMeters: 12, sensorWidthMm: 6.4
  });
  assert.equal(camera.calibration.metersPerPixel, 0.0000008);
  assert.equal(camera.length, 0.00008);
  const crossChecked = calibrateDetectionGeometry(geometry, {
    imageWidthPx: 4000, imageHeightPx: 3000, focalLengthPx: 24, distanceMeters: 12, sensorWidthMm: 6.4,
    referenceLengthPx: 1250, referenceLengthMeters: 0.001
  });
  assert.equal(crossChecked.calibration.method, '参照物尺度');
  assert.equal(crossChecked.calibration.cameraCrossCheckDifferencePercent, 0);
});

test('标定拒绝不完整参照物、越界图像与不合理尺度', () => {
  const geometry = { length: 100, width: 10 };
  assert.throws(() => calibrateDetectionGeometry(geometry, {
    imageWidthPx: 4000, imageHeightPx: 3000, referenceLengthPx: 500
  }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => calibrateDetectionGeometry(geometry, {
    imageWidthPx: 0, imageHeightPx: 3000, focalLengthPx: 2400, distanceMeters: 12, sensorWidthMm: 6.4
  }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => calibrateDetectionGeometry(geometry, {
    imageWidthPx: 4000, imageHeightPx: 3000, focalLengthPx: 0.001, distanceMeters: 2000, sensorWidthMm: 100
  }), { code: 'VALIDATION_ERROR' });
});

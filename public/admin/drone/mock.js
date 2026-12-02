import { RISK_COLORS } from './config.js';
import { clamp } from './math.js';

const DEFECT_TYPES = ['crack', 'hollow', 'spall', 'leak', 'corrosion', 'sealant'];
const GRADES = Object.keys(RISK_COLORS);
const SIMULATION_NOTICE = '模拟数据，非真实检测结果';

function seededValue(seed) {
  const value = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return value - Math.floor(value);
}

export function createDefects(buildings, facility) {
  return (Array.isArray(buildings) ? buildings : []).map((building, index) => {
    const seed = index + 1;
    const type = DEFECT_TYPES[index % DEFECT_TYPES.length];
    const grade = GRADES[Math.floor(seededValue(seed + 2) * GRADES.length)];
    const roofDefect = type === 'leak';
    const worldHeight = Number(building.worldHeight) || 6;
    const width = Number(building.width) || 5.7;
    const depth = Number(building.depth) || 4.5;
    const offset = (seededValue(seed + 4) - 0.5) * width * 0.45;

    return {
      id: `sim-defect-${building.id || index + 1}-${index + 1}`,
      buildingId: building.id,
      facilityId: facility?.id || null,
      type,
      grade,
      confidence: Number(clamp(0.72 + seededValue(seed + 6) * 0.25, 0, 1).toFixed(2)),
      status: '待模拟复核',
      position: {
        x: building.x + (roofDefect ? offset * 0.4 : offset),
        y: roofDefect ? worldHeight + 0.12 : clamp(worldHeight * (0.28 + seededValue(seed + 8) * 0.42), 0.5, worldHeight),
        z: building.z + (roofDefect ? offset * 0.3 : depth / 2 + 0.08)
      },
      simulated: true,
      dataSource: 'SIMULATED_DATA',
      notice: SIMULATION_NOTICE
    };
  });
}

export function createVehicles() {
  return [
    { id: 'veh-1', name: '园区巡检车 01', color: '#d7e2df', routeDistance: 4, speed: 2.25, state: 'cruising' },
    { id: 'veh-2', name: '园区巡逻车 02', color: '#567985', routeDistance: 40, speed: 2.1, state: 'cruising' },
    { id: 'veh-3', name: '园区接驳车 03', color: '#b9a66e', routeDistance: 76, speed: 2.2, state: 'cruising' },
    { id: 'veh-4', name: '园区巡检车 04', color: '#6f8f79', routeDistance: 112, speed: 2.05, state: 'cruising' }
  ].map(vehicle => ({
    ...vehicle,
    actualSpeed: 0,
    simulated: true,
    dataSource: 'SIMULATED_DATA',
    notice: SIMULATION_NOTICE
  }));
}

export function missionEventCandidates(progress, activeIndex, routeName) {
  const value = clamp(Number(progress) || 0, 0, 1);
  const waypoint = Number.isFinite(Number(activeIndex)) ? Number(activeIndex) + 1 : 1;
  const name = typeof routeName === 'string' ? routeName : routeName?.name || '当前航线';
  return [
    { at: 0, title: '预演航线已加载', detail: `${name} · 模拟航点已就绪` },
    { at: 0.08, title: '无人机模拟起飞', detail: '飞控状态正常，正在建立巡检航线' },
    { at: 0.28, title: '可见光采集开启', detail: `正在记录模拟航点 ${waypoint} 影像` },
    { at: 0.52, title: 'AI 辅助识别待执行', detail: '模拟采集画面将进入后续演示识别流程' },
    { at: 0.78, title: '返航检查完成', detail: '模拟电量充足，航线剩余航点已确认' },
    { at: 0.985, title: '本次预演已完成', detail: '模拟降落完成，可重新播放或导出当前画面' }
  ]
    .filter(event => value >= event.at)
    .slice(-3)
    .reverse()
    .map((event, index) => ({
      ...event,
      id: `mission-${event.at}-${index}`,
      simulated: true,
      dataSource: 'SIMULATED_DATA'
    }));
}

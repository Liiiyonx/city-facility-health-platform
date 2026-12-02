import { BUILDING_PALETTES } from './config.js';
import { clamp } from './math.js';

export const SITE_BOUNDS = { west: -22.5, east: 22.5, north: -19.5, south: 19.5 };
export const ROAD_CENTERS = { vertical: [-9.9, 0, 9.9], horizontal: [-5.2, 5.2] };

export const COMMUNITY_LAYOUT = [
  { x: -14.8, z: -10.6 }, { x: -5, z: -10.6 }, { x: 5, z: -10.6 }, { x: 14.8, z: -10.6 },
  { x: -14.8, z: 0 }, { x: -5, z: 0 }, { x: 5, z: 0 }, { x: 14.8, z: 0 },
  { x: -14.8, z: 10.6 }, { x: -5, z: 10.6 }, { x: 5, z: 10.6 }, { x: 14.8, z: 10.6 }
];
const COMMUNITY_HEIGHTS = [54, 68, 46, 78, 36, 82, 58, 70, 42, 64, 88, 52];
const ARCHITECTURE_STYLES = ['stepped', 'tower', 'slab', 'stepped'];

export function buildingLayout(count) {
  return COMMUNITY_LAYOUT.slice(0, clamp(Math.round(count), 1, COMMUNITY_LAYOUT.length));
}

function entranceSide(z, index) {
  if (z < -1) return 1;
  if (z > 1) return -1;
  return index % 2 === 0 ? -1 : 1;
}

export function makeBuildings(detail) {
  const source = Array.isArray(detail?.buildings) ? detail.buildings : [];
  const layout = buildingLayout(COMMUNITY_LAYOUT.length);
  return layout.map((position, index) => {
    const recorded = source[index];
    const height = Number(recorded?.height) || COMMUNITY_HEIGHTS[index];
    const worldHeight = clamp(height / 4.8, 5.2, 18);
    const style = ARCHITECTURE_STYLES[index % ARCHITECTURE_STYLES.length];
    return {
      id: recorded?.id || `sim-building-${index + 1}`,
      name: recorded?.name || `${index + 1}号楼`,
      height,
      ...position,
      ...BUILDING_PALETTES[index % BUILDING_PALETTES.length],
      worldHeight,
      width: 5.5 + (index % 2) * 0.2,
      depth: 6.2,
      floors: clamp(Math.round(worldHeight / 1.35), 4, 16),
      architectureStyle: style,
      towerInset: style === 'stepped' ? 0.55 : style === 'tower' ? 0.32 : 0.12,
      front: entranceSide(position.z, index),
      roofType: index % 4 === 1 ? 'tank' : index % 4 === 2 ? 'solar' : index % 4 === 3 ? 'helipad' : 'hvac',
      riskGrade: recorded?.riskGrade || detail?.facility?.riskGrade || 'I',
      simulated: !recorded,
      dataSource: recorded ? 'FACILITY_RECORD' : 'SIMULATED_DATA',
      notice: recorded ? '' : '补充社区建筑为模拟数据'
    };
  });
}

export function pointInBuilding(point, building, clearance = 0) {
  return Math.abs(point.x - building.x) < building.width / 2 + clearance
    && Math.abs(point.z - building.z) < building.depth / 2 + clearance;
}

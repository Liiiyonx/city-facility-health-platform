export const ROUTES = {
  facade: {
    name: '建筑立面巡检',
    description: '覆盖十二栋建筑南北立面、连续阳台、裙房与檐口细节',
    duration: 220,
    nodes: ['起降点', '西侧爬升廊道', '北排北立面', '北排南立面', '中排北立面', '中排南立面', '南排北立面', '南排南立面', '西侧返航廊道', '返航点']
  },
  roof: {
    name: '屋面细节巡检',
    description: '逐栋检查屋顶花园、光伏板、水箱、设备区与排水构件',
    duration: 168,
    nodes: ['起降点', '西侧爬升廊道', '北排屋面', '中排屋面', '南排屋面', '南侧返航廊道', '西侧返航廊道', '返航点']
  },
  orbit: {
    name: '园区全景巡航',
    description: '高空巡查十二栋住宅、完整路网与南北公共广场',
    duration: 118,
    nodes: ['起降点', '西侧上空', '西南角', '南侧边界', '东南角', '东侧边界', '东北角', '北侧边界', '西北角', '西侧返航廊道', '返航点']
  },
  perimeter: {
    name: '周界巡检',
    description: '沿扩大后的社区围栏、四个出入口与边界绿带低空巡视',
    duration: 126,
    nodes: ['起降点', '西南边界', '西侧围栏', '西北角', '北侧绿带', '北门区域', '东北公共区', '东北角', '东侧围栏', '东南角', '东南绿带', '南门区域', '西南绿带', '返航点']
  },
  public: {
    name: '公共空间巡检',
    description: '覆盖中央道路、组团绿带、水景广场与公共活动空间',
    duration: 142,
    nodes: ['起降点', '西门通道', '西组团绿带', '中央路口', '东组团绿带', '东门通道', '东南公共区', '东侧活动广场', '中央水景广场', '南侧中央道路', '北侧中央道路', '北侧活动广场', '西北公共区', '西侧返航廊道', '返航点']
  }
};

export const CAMERA_VIEWS = {
  iso: { yaw: -0.72, pitch: 0.58, height: 0.62, zoom: 1, name: '等距视角', focus: 'campus' },
  top: { yaw: -0.18, pitch: 0.92, height: 0.2, zoom: 1, name: '俯视视角', focus: 'campus' },
  street: { yaw: 0.08, pitch: 0.5, height: 0.68, zoom: 1.08, name: '沿街视角', focus: 'street' },
  roof: { yaw: -0.58, pitch: 0.78, height: 0.5, zoom: 1.32, name: '屋面细节', focus: 'roof' },
  defect: { yaw: -0.95, pitch: 0.46, height: 0.66, zoom: 1.46, name: '缺陷细节', focus: 'defect' },
  drone: { yaw: -0.72, pitch: 0.56, height: 0.62, zoom: 1.18, name: '无人机跟随', focus: 'drone' }
};

export const TOUR_VIEWS = ['iso', 'top', 'street', 'roof', 'defect', 'drone'];
export const TOUR_INTERVAL = 7.5;

export const BUILDING_PALETTES = [
  { body: '#8d9fa5', side: '#687f88', roof: '#a8b8ba', trim: '#c4d0cf', glass: '#9bdbe2' },
  { body: '#9ba59f', side: '#74827e', roof: '#b3bcb6', trim: '#d1d6d0', glass: '#f0cd8d' },
  { body: '#849ba4', side: '#617d88', roof: '#9cb1b7', trim: '#bacdcf', glass: '#a9dfe4' },
  { body: '#999fa1', side: '#727c80', roof: '#afb7b9', trim: '#ccd2d2', glass: '#e9c98f' }
];

export const RISK_COLORS = {
  I: '#55e6c4',
  II: '#73bde8',
  III: '#f2b65f',
  IV: '#ff6b6b'
};

export const MISSION_PHASES = {
  standby: { label: '待机检查', detail: '检查设备与返航准备' },
  takeoff: { label: '模拟起飞', detail: '建立安全高度并进入航线' },
  cruise: { label: '航线巡航', detail: '沿规划航线匀速飞行' },
  inspect: { label: '设施采集', detail: '云台对准目标并开启模拟采集' },
  return: { label: '返航检查', detail: '确认剩余航点与模拟电量' },
  land: { label: '模拟降落', detail: '完成航线并安全降落' }
};

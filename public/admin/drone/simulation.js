import { MISSION_PHASES, RISK_COLORS, ROUTES } from './config.js';
import { clamp } from './math.js';
import { createVehicles, missionEventCandidates } from './mock.js';
import {
  activeWaypointIndex,
  buildRouteData,
  createVehicleRouteData,
  cruiseWorldHeight,
  effectiveCruiseAltitude,
  makeRoute,
  sampleRoute,
  sampleVehicleRoute
} from './route.js';

const MIN_VEHICLE_GAP = 1.25;
const MIN_VEHICLE_DISTANCE = 1.2;
const MAX_SIMULATION_STEP = 0.05;
const AUTO_FAULT_PROGRESS = 0.46;
const FAULT_DURATION = 5;
const SIGNAL_CYCLE = 15;
const SIMULATION_NOTICE = '飞行、车辆、缺陷与警报均为模拟数据，不构成真实检测或飞行计划';

const PHASE_THRESHOLDS = [
  ['standby', 0.06],
  ['takeoff', 0.16],
  ['cruise', 0.68],
  ['inspect', 0.88],
  ['return', 0.985],
  ['land', Infinity]
];

const TRAFFIC_INTERSECTIONS = [
  {
    id: 'north-gate', x: 0, z: -16.5,
    approaches: [{ distance: 19.5, axis: 'horizontal' }]
  },
  {
    id: 'east-gate', x: 19.5, z: 0,
    approaches: [{ distance: 55.5, axis: 'vertical' }]
  },
  {
    id: 'south-gate', x: 0, z: 16.5,
    approaches: [{ distance: 91.5, axis: 'horizontal' }]
  },
  {
    id: 'west-gate', x: -19.5, z: 0,
    approaches: [{ distance: 127.5, axis: 'vertical' }]
  }
];

function wrapDistance(distance, length) {
  return ((distance % length) + length) % length;
}

function forwardGap(from, to, length) {
  return wrapDistance(to - from, length);
}

function signalStateAt(time) {
  const value = ((time % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  if (value < 5) return { horizontal: 'green', vertical: 'red', remaining: 5 - value };
  if (value < 6.5) return { horizontal: 'yellow', vertical: 'red', remaining: 6.5 - value };
  if (value < 8) return { horizontal: 'red', vertical: 'red', remaining: 8 - value };
  if (value < 13) return { horizontal: 'red', vertical: 'green', remaining: 13 - value };
  if (value < 14.5) return { horizontal: 'red', vertical: 'yellow', remaining: 14.5 - value };
  return { horizontal: 'red', vertical: 'red', remaining: SIGNAL_CYCLE - value };
}

export function getMissionPhase(route, progress) {
  const value = clamp(Number(progress) || 0, 0, 1);
  return PHASE_THRESHOLDS.find(([, threshold]) => value < threshold)[0];
}

export class DroneSimulation {
  constructor(options = {}) {
    const reducedMotion = Boolean(options.reducedMotion);
    this.buildings = Array.isArray(options.buildings) ? options.buildings.slice() : [];
    this.route = Object.hasOwn(ROUTES, options.route) ? options.route : 'facade';
    this.altitude = Number.isFinite(Number(options.altitude)) ? Number(options.altitude) : 42;
    this.progress = clamp(Number.isFinite(Number(options.progress)) ? Number(options.progress) : 0.12, 0, 1);
    this.playing = Boolean(options.playing ?? !reducedMotion);
    this.speed = Number.isFinite(Number(options.speed)) ? Math.max(0, Number(options.speed)) : 1;
    this.reducedMotion = reducedMotion;
    this.completed = this.progress >= 1;
    if (this.completed) this.playing = false;
    this.phase = getMissionPhase(this.route, this.progress);
    this.vehicleRouteData = createVehicleRouteData();
    this.vehicles = createVehicles();
    this.simulationTime = 0;
    this.alarm = null;
    this.faultVehicleId = null;
    this.faultTimer = 0;
    this.trafficLights = [];
    this.trafficSignals = this.trafficLights;
    this._autoFaultTriggered = false;
    this._incidentEvents = [];
    this.points = makeRoute(this.buildings, this.route, this.altitude);
    this.routeData = buildRouteData(this.points);
    this._updateTrafficLights();
  }

  rebuildRoute() {
    this.points = makeRoute(this.buildings, this.route, this.altitude);
    this.routeData = buildRouteData(this.points);
    this.phase = getMissionPhase(this.route, this.progress);
    return this;
  }

  setProgress(progress) {
    this.progress = clamp(Number.isFinite(Number(progress)) ? Number(progress) : 0, 0, 1);
    this.completed = this.progress >= 1;
    if (this.completed) this.playing = false;
    this.phase = getMissionPhase(this.route, this.progress);
    return this;
  }

  setRoute(route) {
    if (!Object.hasOwn(ROUTES, route)) throw new RangeError(`未知无人机航线: ${route}`);
    this.route = route;
    this.progress = 0;
    this.completed = false;
    this._autoFaultTriggered = false;
    this.clearFault();
    this.rebuildRoute();
    return this;
  }

  setAltitude(altitude) {
    if (Number.isFinite(Number(altitude))) this.altitude = Number(altitude);
    this.rebuildRoute();
    return this;
  }

  setSpeed(speed) {
    if (Number.isFinite(Number(speed))) this.speed = Math.max(0, Number(speed));
    return this;
  }

  toggle() {
    if (this.completed) {
      this.setProgress(0);
      this._autoFaultTriggered = false;
      this.playing = true;
    } else {
      this.playing = !this.playing;
    }
    return this.playing;
  }

  reset() {
    this.progress = 0;
    this.playing = !this.reducedMotion;
    this.completed = false;
    this.phase = 'standby';
    this.simulationTime = 0;
    this.clearFault();
    this.vehicles = createVehicles();
    this._autoFaultTriggered = false;
    this._incidentEvents = [];
    this._updateTrafficLights();
    return this;
  }

  update(delta) {
    if (!this.playing) return this;
    const amount = Number(delta);
    if (!Number.isFinite(amount) || amount <= 0) return this;

    let remaining = Math.min(amount, 300);
    while (remaining > 1e-9 && this.playing) {
      const step = Math.min(MAX_SIMULATION_STEP, remaining);
      const previousProgress = this.progress;
      this.simulationTime += step;
      this._updateTrafficLights();
      this.progress = clamp(
        this.progress + step / ROUTES[this.route].duration * this.speed,
        0,
        1
      );
      this.completed = this.progress >= 1;
      this.phase = getMissionPhase(this.route, this.progress);

      if (!this._autoFaultTriggered && previousProgress < AUTO_FAULT_PROGRESS && this.progress >= AUTO_FAULT_PROGRESS) {
        this._autoFaultTriggered = true;
        this.triggerFault('veh-2');
      }
      if (this.faultVehicleId) {
        this.faultTimer = Math.max(0, this.faultTimer - step);
        if (this.faultTimer <= 1e-9) this.clearFault();
      }
      this._updateVehicles(step);
      if (this.completed) this.playing = false;
      remaining -= step;
    }
    return this;
  }

  triggerFault(vehicleId = 'veh-2') {
    const vehicle = this.vehicles.find(item => item.id === vehicleId);
    if (this.completed || !vehicle || this.faultVehicleId === vehicleId) return false;
    if (this.faultVehicleId) this.clearFault();
    vehicle.state = 'fault';
    vehicle.actualSpeed = 0;
    this.faultVehicleId = vehicleId;
    this.faultTimer = FAULT_DURATION;
    this.alarm = {
      active: true,
      severity: 'warning',
      title: '模拟车辆故障停车',
      message: `${vehicle.name} 已安全停车，请跟随车辆保持间距`,
      vehicleId,
      startedAt: this.simulationTime,
      duration: FAULT_DURATION,
      simulated: true,
      color: RISK_COLORS.IV
    };
    this._incidentEvents.push({
      id: `fault-${vehicleId}-${this.simulationTime}`,
      at: this.progress,
      simulationTime: this.simulationTime,
      type: 'fault',
      title: this.alarm.title,
      detail: this.alarm.message,
      simulated: true
    });
    return true;
  }

  clearFault() {
    if (!this.faultVehicleId) {
      this.alarm = null;
      this.faultTimer = 0;
      return false;
    }
    const vehicleId = this.faultVehicleId;
    this._autoFaultTriggered = true;
    const vehicle = this.vehicles.find(item => item.id === vehicleId);
    if (vehicle) vehicle.state = 'cruising';
    this.faultVehicleId = null;
    this.faultTimer = 0;
    this.alarm = null;
    this._incidentEvents.push({
      id: `fault-cleared-${vehicleId}-${this.simulationTime}`,
      at: this.progress,
      simulationTime: this.simulationTime,
      type: 'fault-cleared',
      title: '模拟车辆故障已恢复',
      detail: `${vehicle?.name || vehicleId} 已恢复模拟行驶`,
      simulated: true
    });
    return true;
  }

  getDroneSample() {
    return sampleRoute(this.routeData, this.progress);
  }

  getTelemetry() {
    const route = ROUTES[this.route];
    const droneSample = this.getDroneSample();
    const activeIndex = activeWaypointIndex(this.progress, this.routeData);
    const nextIndex = Math.min(this.points.length - 1, activeIndex + 1);
    const point = this.points[activeIndex] || this.points[0];
    const next = this.points[nextIndex] || point;
    const effectiveAltitude = effectiveCruiseAltitude(this.buildings, this.altitude);
    const cruiseHeight = cruiseWorldHeight(this.buildings, this.altitude);
    const altitude = clamp(effectiveAltitude + (droneSample.point.y - cruiseHeight) * 4.8, 0, 180);
    const speed = this.playing ? 5.8 + Math.sin(this.progress * 24) * 0.65 + this.speed * 0.35 : 0;
    const battery = Math.max(62, Math.round(92 - this.progress * 19));
    const completedNodes = this.points.filter(
      (_, index) => this.progress + 0.0001 >= (this.routeData.waypointProgress[index] || 0)
    ).length;

    return {
      simulated: true,
      disclaimer: SIMULATION_NOTICE,
      route: this.route,
      routeName: route.name,
      progress: this.progress,
      playing: this.playing,
      effectiveAltitude,
      speedFactor: this.speed,
      completed: this.completed,
      phase: this.phase,
      phaseLabel: MISSION_PHASES[this.phase].label,
      phaseDetail: MISSION_PHASES[this.phase].detail,
      activeWaypointIndex: activeIndex,
      next: this.completed ? '模拟降落完成' : nextIndex === activeIndex ? point.label : `飞往 ${next.label}`,
      altitude,
      speed,
      battery,
      distance: droneSample.distance,
      distanceKm: this.progress * this.routeData.length * 0.05,
      remaining: route.duration * (1 - this.progress),
      completedNodes,
      nodeCount: this.points.length,
      drone: droneSample,
      simulationTime: this.simulationTime,
      vehicles: this.vehicles.map(vehicle => {
        const sample = sampleVehicleRoute(this.vehicleRouteData, vehicle.routeDistance);
        return { ...vehicle, position: sample.point, tangent: sample.tangent };
      }),
      trafficLights: this.trafficLights.map(light => ({ ...light })),
      alarm: this.alarm ? { ...this.alarm } : null,
      faultVehicleId: this.faultVehicleId,
      faultTimer: this.faultTimer
    };
  }

  getEvents() {
    const activeIndex = activeWaypointIndex(this.progress, this.routeData);
    return [
      ...this._incidentEvents,
      ...missionEventCandidates(this.progress, activeIndex, ROUTES[this.route].name)
    ].sort((left, right) => right.at - left.at || right.simulationTime - left.simulationTime);
  }

  _updateTrafficLights() {
    const state = signalStateAt(this.simulationTime);
    this.trafficLights = TRAFFIC_INTERSECTIONS.map(intersection => ({
      ...intersection,
      horizontal: state.horizontal,
      vertical: state.vertical,
      state: `horizontal-${state.horizontal}`,
      remaining: state.remaining,
      simulated: true
    }));
    this.trafficSignals = this.trafficLights;
  }

  _updateVehicles(delta) {
    const length = this.vehicleRouteData.length;
    const desiredMoves = this.vehicles.map(vehicle => vehicle.speed * delta);
    const signalBlocks = new Array(this.vehicles.length).fill(false);

    this.vehicles.forEach((vehicle, index) => {
      if (vehicle.id === this.faultVehicleId) {
        desiredMoves[index] = 0;
        return;
      }
      const tangent = sampleVehicleRoute(this.vehicleRouteData, vehicle.routeDistance).tangent;
      const axis = Math.abs(tangent.x) > Math.abs(tangent.z) ? 'horizontal' : 'vertical';
      let nearestStop = Infinity;
      this.trafficLights.forEach(light => {
        light.approaches.forEach(approach => {
          if (approach.axis !== axis) return;
          const gap = forwardGap(vehicle.routeDistance, approach.distance, length);
          if (gap <= 4 && gap < nearestStop) nearestStop = gap;
        });
      });
      if (nearestStop <= 4) {
        const light = this.trafficLights.find(item => item.approaches.some(approach => (
          approach.axis === axis && forwardGap(vehicle.routeDistance, approach.distance, length) === nearestStop
        )));
        if (light && light[axis] !== 'green') {
          desiredMoves[index] = Math.min(desiredMoves[index], Math.max(0, nearestStop - 0.04));
          signalBlocks[index] = true;
        }
      }
    });

    const leaders = this.vehicles.map((vehicle, index) => {
      let leader = index;
      let gap = Infinity;
      this.vehicles.forEach((other, otherIndex) => {
        if (otherIndex === index) return;
        const candidate = forwardGap(vehicle.routeDistance, other.routeDistance, length);
        if (candidate < gap) {
          gap = candidate;
          leader = otherIndex;
        }
      });
      return leader;
    });
    const gaps = this.vehicles.map((vehicle, index) => (
      forwardGap(vehicle.routeDistance, this.vehicles[leaders[index]].routeDistance, length)
    ));
    const moves = desiredMoves.slice();
    for (let pass = 0; pass <= this.vehicles.length; pass += 1) {
      this.vehicles.forEach((vehicle, index) => {
        const leader = leaders[index];
        const finalGap = gaps[index] + moves[leader] - moves[index];
        if (finalGap < MIN_VEHICLE_GAP) {
          moves[index] = Math.max(0, moves[leader] + gaps[index] - MIN_VEHICLE_GAP - 1e-7);
        }
      });
    }

    // Arc spacing alone can shrink the straight-line distance when two cars
    // straddle a corner. Constrain the leader/follower chord as well.
    for (let pass = 0; pass <= this.vehicles.length; pass += 1) {
      this.vehicles.forEach((vehicle, index) => {
        const leader = leaders[index];
        if (leader === index) return;
        const leaderPosition = sampleVehicleRoute(
          this.vehicleRouteData,
          this.vehicles[leader].routeDistance + moves[leader]
        ).point;
        const isSafe = move => {
          const position = sampleVehicleRoute(this.vehicleRouteData, vehicle.routeDistance + move).point;
          return Math.hypot(position.x - leaderPosition.x, position.z - leaderPosition.z) >= MIN_VEHICLE_DISTANCE + 1e-7;
        };
        if (isSafe(moves[index])) return;
        if (!isSafe(0)) {
          moves[index] = 0;
          return;
        }
        let low = 0;
        let high = moves[index];
        for (let iteration = 0; iteration < 24; iteration += 1) {
          const middle = (low + high) / 2;
          if (isSafe(middle)) low = middle;
          else high = middle;
        }
        moves[index] = low;
      });
    }

    this.vehicles.forEach((vehicle, index) => {
      vehicle.routeDistance = wrapDistance(vehicle.routeDistance + moves[index], length);
      vehicle.actualSpeed = moves[index] / delta;
      if (vehicle.id === this.faultVehicleId) vehicle.state = 'fault';
      else if (signalBlocks[index]) vehicle.state = 'yielding';
      else if (moves[index] < desiredMoves[index] - 1e-7) vehicle.state = 'following';
      else vehicle.state = 'cruising';
    });
  }
}

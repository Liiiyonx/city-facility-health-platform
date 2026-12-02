import { CAMERA_VIEWS } from './config.js';
import { clamp, lerp } from './math.js';

export class CameraRig {
  constructor(view = 'iso', reducedMotion = false) {
    this.reducedMotion = reducedMotion;
    this.view = view;
    this.follow = null;
    this.followVehicleId = null;
    const preset = CAMERA_VIEWS[view] || CAMERA_VIEWS.iso;
    this.yaw = preset.yaw;
    this.pitch = preset.pitch;
    this.height = preset.height;
    this.zoom = preset.zoom;
    this.panX = 0;
    this.panZ = 0;
    this.targetYaw = preset.yaw;
    this.targetPitch = preset.pitch;
    this.targetHeight = preset.height;
    this.targetZoom = preset.zoom;
    this.targetPanX = 0;
    this.targetPanZ = 0;
  }

  get name() {
    return CAMERA_VIEWS[this.view]?.name || '自由视角';
  }

  setView(view, target = {}) {
    const preset = CAMERA_VIEWS[view];
    if (!preset) return false;
    this.view = view;
    this.targetYaw = preset.yaw;
    this.targetPitch = preset.pitch;
    this.targetHeight = preset.height;
    this.targetZoom = preset.zoom;
    this.follow = null;
    this.followVehicleId = null;
    if (preset.focus === 'drone' && target.dronePoint) {
      this.follow = 'drone';
      this.targetPanX = target.dronePoint.x;
      this.targetPanZ = target.dronePoint.z;
    } else if ((preset.focus === 'roof' || preset.focus === 'defect') && target.building) {
      this.targetPanX = target.building.x;
      this.targetPanZ = target.building.z;
    } else {
      this.targetPanX = 0;
      this.targetPanZ = 0;
    }
    return true;
  }

  setFollow(target, point) {
    this.follow = target;
    this.followVehicleId = target === 'vehicle' ? point?.id || null : null;
    if (point) {
      this.targetPanX = point.x;
      this.targetPanZ = point.z;
      this.targetZoom = Math.max(this.targetZoom, 1.12);
    }
  }

  focusPoint(point, zoom = 1.25) {
    this.view = 'free';
    this.follow = null;
    this.targetPanX = point.x;
    this.targetPanZ = point.z;
    this.targetZoom = clamp(zoom, 0.72, 1.75);
  }

  tiltBy(delta) {
    this.targetPitch = clamp(this.targetPitch + delta, 0.24, 1.08);
    this.view = 'free';
    this.follow = null;
  }

  rotate(delta) {
    this.targetYaw += delta;
    this.view = 'free';
    this.follow = null;
  }

  zoomBy(delta) {
    this.targetZoom = clamp(this.targetZoom + delta, 0.72, 1.75);
  }

  panBy(deltaX, deltaY, scale) {
    const cosine = Math.cos(this.targetYaw);
    const sine = Math.sin(this.targetYaw);
    const horizontal = deltaX / Math.max(1, scale);
    const vertical = deltaY / Math.max(1, scale * this.targetPitch);
    this.targetPanX -= horizontal * cosine + vertical * sine;
    this.targetPanZ += horizontal * sine - vertical * cosine;
    this.view = 'free';
    this.follow = null;
  }

  update(delta, dronePoint, vehiclePoint) {
    const damping = this.reducedMotion ? 1 : 1 - Math.exp(-delta * 8);
    if (this.follow === 'drone' && dronePoint) {
      this.targetPanX = dronePoint.x;
      this.targetPanZ = dronePoint.z;
    } else if (this.follow === 'vehicle' && vehiclePoint) {
      this.targetPanX = vehiclePoint.x;
      this.targetPanZ = vehiclePoint.z;
    }
    this.yaw = lerp(this.yaw, this.targetYaw, damping);
    this.pitch = lerp(this.pitch, this.targetPitch, damping);
    this.height = lerp(this.height, this.targetHeight, damping);
    this.zoom = lerp(this.zoom, this.targetZoom, damping);
    this.panX = lerp(this.panX, this.targetPanX, damping);
    this.panZ = lerp(this.panZ, this.targetPanZ, damping);
  }

  project(point, width, height, scale) {
    const cosine = Math.cos(this.yaw);
    const sine = Math.sin(this.yaw);
    const rotatedX = (point.x - this.panX) * cosine - (point.z - this.panZ) * sine;
    const rotatedZ = (point.x - this.panX) * sine + (point.z - this.panZ) * cosine;
    return {
      x: width / 2 + rotatedX * scale,
      y: height * 0.61 + rotatedZ * scale * this.pitch - point.y * scale * this.height,
      depth: rotatedZ - point.y * 0.04
    };
  }
}

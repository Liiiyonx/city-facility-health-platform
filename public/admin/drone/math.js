export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function distance2d(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function shadeColor(hex, factor) {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = clamp(Math.round(((value >> 16) & 255) * factor), 0, 255);
  const green = clamp(Math.round(((value >> 8) & 255) * factor), 0, 255);
  const blue = clamp(Math.round((value & 255) * factor), 0, 255);
  return `rgb(${red},${green},${blue})`;
}

export function normalizeAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

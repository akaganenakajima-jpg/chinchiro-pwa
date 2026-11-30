import * as THREE from 'three';
import { DIMENSIONS_MM, toSceneUnits } from './dimensions.js';
export { releaseSpin, throwVelocity } from './launch.js';

// A gesture owns its camera snapshot, so camera changes never become throw velocity.
export function createHandProjector(camera, rect, height = toSceneUnits(DIMENSIONS_MM.holdHeight)) {
  const fixedCamera = camera.clone();
  fixedCamera.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  // Aim at the bowl floor; the visible hand floats above the finger's landing target.
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  return ({ clientX, clientY }) => {
    ray.setFromCamera(new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1,
      1 - (clientY - rect.top) / rect.height * 2), fixedCamera);
    const position = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (!position) return null;
    position.x = THREE.MathUtils.clamp(position.x, -4.2, 4.2);
    position.z = THREE.MathUtils.clamp(position.z, -4.2, 4.2);
    position.y = height;
    return position;
  };
}

export function releaseVelocity(samples, now, maxSpeed = 40) {
  const zero = { x: 0, y: 0, z: 0 };
  if (!samples.length || !Number.isFinite(now) || samples.some(p => ![p.time, p.x, p.z].every(Number.isFinite))) return zero;
  const last = samples[samples.length - 1];
  if (now - last.time > 80) return zero;
  const recent = samples.filter(p => p.time >= now - 100 && p.time <= now);
  if (recent.length < 2) return zero;
  const first = recent[0];
  const seconds = (now - first.time) / 1000;
  if (seconds < 0.012) return zero;
  let x = (last.x - first.x) / seconds;
  let z = (last.z - first.z) / seconds;
  const speed = Math.hypot(x, z);
  if (speed < 0.08) return zero;
  if (speed > maxSpeed) { x *= maxSpeed / speed; z *= maxSpeed / speed; }
  return { x, y: 0, z };
}

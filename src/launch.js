// Both control methods use this single physical launch envelope.
export const MAX_SWIPE_SPEED = 14;

export function releaseSpin(velocity) {
  const x = velocity.z * 1.8;
  const z = -velocity.x * 1.8;
  const factor = Math.min(1, 25 / (Math.hypot(x, z) || 1));
  return { x: x === 0 ? 0 : x * factor, y: 0, z: z === 0 ? 0 : z * factor };
}

export function launchForPower({ strength = 0, direction = 0 } = {}) {
  const power = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0;
  const angle = Number.isFinite(direction) ? direction : 0;
  const speed = 12 * power ** 2;
  const velocity = speed === 0 ? {x:0,y:0,z:0}
    : { x: Math.sin(angle) * speed, y: -12 * power ** 3, z: -Math.cos(angle) * speed };
  return { velocity, angularVelocity: releaseSpin(velocity) };
}

export function throwVelocity(raw) {
  if (![raw?.x, raw?.z].every(Number.isFinite)) return {x:0,y:0,z:0};
  const speed = Math.hypot(raw.x, raw.z);
  return launchForPower({ strength: speed / MAX_SWIPE_SPEED, direction: Math.atan2(raw.x, -raw.z) }).velocity;
}

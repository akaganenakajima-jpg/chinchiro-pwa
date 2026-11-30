// Scene seconds per display second. A higher release can still take longer.
const MAX_FLIGHT_RATE = 2.7;
const MIN_FLIGHT_SECONDS = 0.34;

// Estimate how soon any die could touch the bowl. Before first contact the
// three centres follow the same damped free flight. A circumscribed sphere
// and the inscribed radius of the rim give a conservative earliest contact
// for any orientation. This only sets the display clock; no forces are added.
export function flightRateForLaunch(bowl, positions, velocity, step) {
  const apothem = Math.cos(Math.PI / bowl.segments);
  const floorRadius = bowl.bottomRadius * apothem;
  const slope = (bowl.topRadius * apothem - floorRadius) / bowl.height;
  const dieRadius = Math.sqrt(3) * bowl.diceSize / 2;
  const sideClearance = dieRadius * Math.hypot(1, slope);
  const damping = (1 - bowl.linearDamping) ** step;
  let horizontalFactor = 1, travel = 0;
  let verticalSpeed = velocity.y, verticalOffset = 0;
  // Once the shortest possible fall meets the target at the normal rate,
  // further prediction cannot change the answer. About 112 ticks at 120 Hz.
  for (let elapsed = step; elapsed < MAX_FLIGHT_RATE * MIN_FLIGHT_SECONDS + step; elapsed += step) {
    horizontalFactor *= damping;
    travel += horizontalFactor * step;
    verticalSpeed = verticalSpeed * damping - 9.81 * step;
    verticalOffset += verticalSpeed * step;
    const close = positions.some(p => {
      const y = p.y + verticalOffset;
      if (y <= dieRadius) return true;
      if (y > bowl.height + dieRadius) return false;
      const radial = Math.hypot(p.x + velocity.x * travel, p.z + velocity.z * travel);
      return radial + sideClearance >= floorRadius + slope * y;
    });
    if (close) return Math.min(MAX_FLIGHT_RATE, Math.max(step, elapsed - step) / MIN_FLIGHT_SECONDS);
  }
  return MAX_FLIGHT_RATE;
}

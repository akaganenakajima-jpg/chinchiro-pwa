import { METRES_PER_UNIT } from './dimensions.js';
import { FIXED_STEP } from './physics.js';

// Scene gravity is 9.81 units/s². Convert its time to real seconds so that
// acceleration in metres is 9.81 m/s²; collisions and spin use the same clock.
export const TIME_SCALE = Math.sqrt(1 / METRES_PER_UNIT);
export const POST_IMPACT_TIME_SCALE = 2.2;

// One shared display clock for animation, Monte Carlo reports and impact audio.
// Free fall uses real gravity; the bounce/roll portion is deliberately slowed.
export function simulationToDisplayTime(simulationSeconds, firstBowlContactTime = null) {
  if (firstBowlContactTime === null || simulationSeconds <= firstBowlContactTime) return simulationSeconds / TIME_SCALE;
  return firstBowlContactTime / TIME_SCALE + (simulationSeconds - firstBowlContactTime) / POST_IMPACT_TIME_SCALE;
}

const clocks = new WeakMap();

export function advanceSimulation(simulation, wallSeconds) {
  if (!Number.isFinite(wallSeconds) || wallSeconds <= 0) return;
  let state = clocks.get(simulation);
  const initial = simulation.getDiagnostics?.();
  if (!state || (initial && initial.elapsed < state.elapsed - 1e-10)) {
    state = { budget: 0, elapsed: initial?.elapsed ?? 0 };
    clocks.set(simulation, state);
  }
  state.budget += Math.min(wallSeconds, 0.1);
  while (true) {
    const before = simulation.getDiagnostics?.();
    const rate = before?.firstBowlContactTime != null ? POST_IMPACT_TIME_SCALE : TIME_SCALE;
    const wallStep = FIXED_STEP / rate;
    if (state.budget + 1e-12 < wallStep) break;
    simulation.step(FIXED_STEP);
    state.budget = Math.max(0, state.budget - wallStep);
    const after = simulation.getDiagnostics?.();
    if (after && after.elapsed <= state.elapsed + 1e-12) {
      // Holding, idle or finished: do not accumulate unused display time.
      state.budget = 0;
      break;
    }
    state.elapsed = after?.elapsed ?? state.elapsed + FIXED_STEP;
  }
}

import { METRES_PER_UNIT } from './dimensions.js';
import { FIXED_STEP } from './physics.js';

// SI conversion for physical speeds and impact strength, independent of playback.
export const TIME_SCALE = Math.sqrt(1 / METRES_PER_UNIT);
export const POST_IMPACT_TIME_SCALE = 1.45;
const REBOUND_RATE = 3.2;
const ROLL_RATE = 1.15;

// Integral of a smooth transition in seconds-per-step. Before start it is
// zero; after the interval it increases linearly with simulation time.
function accumulatedTransition(time, start, duration) {
  const after = Math.max(0, time - start);
  const u = Math.min(1, after / duration);
  return duration * u ** 3 * (1 - 0.5 * u) + Math.max(0, after - duration);
}

// Use the launch-specific clock from the first frame. The initial rebound can
// pick up speed after a deliberately paced fall. Linger on the tumble, then
// let the smaller final rotations come to rest without stretching the tail.
export function simulationToDisplayTime(simulationSeconds, firstBowlContactTime = null, flightRate = TIME_SCALE) {
  const rate = flightRate ?? TIME_SCALE;
  if (firstBowlContactTime === null || simulationSeconds <= firstBowlContactTime) return simulationSeconds / rate;
  const post = simulationSeconds - firstBowlContactTime;
  return simulationSeconds / rate
    + accumulatedTransition(post, 0, 0.1) * (1 / REBOUND_RATE - 1 / rate)
    + accumulatedTransition(post, 0.22, 0.4) * (1 / ROLL_RATE - 1 / REBOUND_RATE)
    + accumulatedTransition(post, 1.45, 0.6) * (1 / POST_IMPACT_TIME_SCALE - 1 / ROLL_RATE);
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
    const rate = before?.flightRate ?? TIME_SCALE;
    const wallStep = before?.firstBowlContactTime != null
      ? simulationToDisplayTime(before.elapsed + FIXED_STEP, before.firstBowlContactTime, rate)
        - simulationToDisplayTime(before.elapsed, before.firstBowlContactTime, rate)
      : FIXED_STEP / rate;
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

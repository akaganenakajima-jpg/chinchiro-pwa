// Convert scaled scene time to real time uniformly, including collisions and spin.
export const TIME_SCALE = 1.8;

export function advanceSimulation(simulation, wallSeconds) {
  if (!Number.isFinite(wallSeconds) || wallSeconds <= 0) return;
  let remaining = Math.min(wallSeconds, 0.1) * TIME_SCALE;
  // physics.step caps an individual call at 0.1 s; retain slower frames by chunking.
  while (remaining > 1e-10) {
    const step = Math.min(remaining, 0.1);
    simulation.step(step);
    remaining -= step;
  }
}

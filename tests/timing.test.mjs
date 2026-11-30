import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceSimulation, TIME_SCALE } from '../src/timing.js';

test('low frame rates retain the same physical time as smooth rendering', () => {
  const run = delta => {
    let elapsed = 0;
    const sim = { step(dt) { assert(dt <= 0.1); elapsed += dt; } };
    for (let i = 0; i < Math.round(1 / delta); i++) advanceSimulation(sim, delta);
    return elapsed;
  };
  assert(Math.abs(run(1 / 60) - TIME_SCALE) < 1e-10);
  assert(Math.abs(run(1 / 15) - TIME_SCALE) < 1e-10);
});

test('a resumed or invalid frame cannot cause unbounded catch-up', () => {
  let elapsed = 0;
  const sim = { step(dt) { elapsed += dt; } };
  for (const delta of [0, -1, NaN, Infinity]) advanceSimulation(sim, delta);
  assert.equal(elapsed, 0);
  advanceSimulation(sim, 60);
  assert(Math.abs(elapsed - 0.1 * TIME_SCALE) < 1e-10);
});

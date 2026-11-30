import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceSimulation, TIME_SCALE, POST_IMPACT_TIME_SCALE, simulationToDisplayTime } from '../src/timing.js';
import { createSimulation } from '../src/physics.js';
import { METRES_PER_UNIT } from '../src/dimensions.js';

test('scene scale and real-time scale reproduce 9.81 metres per second squared', () => {
  const metresPerUnit = 15 / 0.55 / 1000;
  assert.ok(Math.abs(9.81 * metresPerUnit * TIME_SCALE ** 2 - 9.81) < 1e-10);
});

test('a released die falls the real-world gravitational distance after 50 milliseconds', () => {
  const sim = createSimulation({ config: { linearDamping: 0 } });
  sim.grab();
  const startY = sim.dice[1].position.y;
  sim.release();
  advanceSimulation(sim, 0.05);
  const actualMetres = (startY - sim.dice[1].position.y) * METRES_PER_UNIT;
  const expectedMetres = 0.5 * 9.81 * 0.05 ** 2;
  assert.ok(Math.abs(actualMetres - expectedMetres) < 0.0005, `${actualMetres} vs ${expectedMetres} m`);
  assert.equal(sim.getDiagnostics().contactsBowl, 0);
  sim.dispose();
});

test('low frame rates retain the same physical time as smooth rendering', () => {
  const run = delta => {
    let elapsed = 0;
    const sim = { step(dt) { assert(dt <= 0.1); elapsed += dt; } };
    for (let i = 0; i < Math.round(1 / delta); i++) advanceSimulation(sim, delta);
    return elapsed;
  };
  assert(Math.abs(run(1 / 60) - TIME_SCALE) < 1 / 120);
  assert(Math.abs(run(1 / 15) - TIME_SCALE) < 1 / 120);
  assert(Math.abs(run(1 / 60) - run(1 / 15)) < 1e-10);
});

test('a resumed or invalid frame cannot cause unbounded catch-up', () => {
  let elapsed = 0;
  const sim = { step(dt) { elapsed += dt; } };
  for (const delta of [0, -1, NaN, Infinity]) advanceSimulation(sim, delta);
  assert.equal(elapsed, 0);
  advanceSimulation(sim, 60);
  assert(Math.abs(elapsed - 0.1 * TIME_SCALE) < 1 / 120);
});

test('the first collision switches display speed at a fixed step independently of frame rate', () => {
  const run = frameDelta => {
    let elapsed = 0, firstBowlContactTime = null;
    const sim = {
      step(dt) {
        assert.ok(Math.abs(dt - 1 / 120) < 1e-12);
        elapsed += dt;
        if (elapsed >= 0.1 - 1e-12 && firstBowlContactTime === null) firstBowlContactTime = elapsed;
      },
      getDiagnostics: () => ({ elapsed, firstBowlContactTime }),
    };
    for (let i = 0; i < Math.round(1 / frameDelta); i++) advanceSimulation(sim, frameDelta);
    const displayed = simulationToDisplayTime(elapsed, firstBowlContactTime);
    assert.ok(displayed <= 1 + 1e-10 && 1 - displayed < (1 / 120) / POST_IMPACT_TIME_SCALE);
    return elapsed;
  };
  assert.equal(run(1 / 60), run(1 / 15));
  assert.equal(simulationToDisplayTime(0.05, 0.1), 0.05 / TIME_SCALE);
  assert.equal(simulationToDisplayTime(0.1, 0.1), 0.1 / TIME_SCALE);
  const lateFrame = simulationToDisplayTime(2.3, 0.1) - simulationToDisplayTime(2.2, 0.1);
  assert.ok(Math.abs(lateFrame - 0.1 / POST_IMPACT_TIME_SCALE) < 1e-12);
});

test('the rebound leaves the bowl at the same clock speed as the incoming die and eases into rolling', () => {
  const impact = 0.9, dt = 1 / 120;
  const rateAt = t => dt / (simulationToDisplayTime(impact + t + dt, impact) - simulationToDisplayTime(impact + t, impact));
  assert.ok(Math.abs(rateAt(0) - TIME_SCALE) < 1e-9);
  assert.ok(Math.abs(rateAt(0.2) - TIME_SCALE) < 1e-9);
  assert.ok(rateAt(0.45) < TIME_SCALE && rateAt(0.45) > rateAt(0.65));
  assert.ok(rateAt(0.65) > POST_IMPACT_TIME_SCALE);
  assert.ok(Math.abs(rateAt(1) - POST_IMPACT_TIME_SCALE) < 1e-9);
});

test('display pacing preserves the physical trajectory and clears the contact clock on a new throw', () => {
  const run = frameDelta => {
    let seed = 123;
    const sim = createSimulation({ random: () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296) });
    sim.roll({ strength: 0.65 });
    for (let count = 0; count < 4000 && !sim.getResult(); count++) {
      if (frameDelta) advanceSimulation(sim, frameDelta);
      else sim.step(1 / 120);
    }
    assert.ok(sim.getResult());
    const diagnostics = sim.getDiagnostics();
    assert.ok(diagnostics.firstBowlContactTime > 0);
    const snapshot = { result: sim.getResult(), diagnostics,
      poses: sim.dice.map(body => ({ position: { ...body.position }, quaternion: { ...body.quaternion } })) };
    sim.grab();
    assert.equal(sim.getDiagnostics().firstBowlContactTime, null);
    sim.dispose();
    return snapshot;
  };
  assert.deepEqual(run(1 / 60), run(0));
  assert.deepEqual(run(1 / 15), run(0));
});

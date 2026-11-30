import test from 'node:test';
import assert from 'node:assert/strict';
import { BOWL, FACE_VALUES, classifyDice, readTopFace, createSimulation } from '../src/physics.js';

function seeded(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function finish(sim) {
  for (let i = 0; i < 2400 && !sim.getResult(); i++) sim.step(1 / 120);
  assert.ok(sim.getResult(), 'every roll must terminate');
  return sim.getResult();
}

test('all 216 rolls classify into standard no-parent chinchiro roles', () => {
  const counts = new Map();
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) {
    const result = classifyDice([a, b, c]);
    counts.set(result.roleIndex, (counts.get(result.roleIndex) || 0) + 1);
    assert.deepEqual(result, classifyDice([c, a, b]));
  }
  assert.equal(counts.get(0), 1);
  assert.equal(counts.get(1), 5);
  assert.equal(counts.get(2), 6);
  assert.equal(counts.get(10), 6);
  assert.equal(counts.get(9), 108);
  for (let role = 3; role <= 8; role++) assert.equal(counts.get(role), 15);
  assert.equal(classifyDice([2, 2, 6]).label, '6の目');
  assert.throws(() => classifyDice([1, 2, 7]));
  assert.throws(() => classifyDice([1, 2]));
});

test('top faces follow actual quaternion orientation and reject cocked dice', () => {
  const h = Math.SQRT1_2;
  const q = [
    { x: 0, y: 0, z: h, w: h },
    { x: 0, y: 0, z: -h, w: h },
    { x: 0, y: 0, z: 0, w: 1 },
    { x: 1, y: 0, z: 0, w: 0 },
    { x: -h, y: 0, z: 0, w: h },
    { x: h, y: 0, z: 0, w: h },
  ];
  assert.deepEqual(q.map(readTopFace), FACE_VALUES);
  assert.equal(readTopFace({ x: 0, y: 0, z: Math.sin(Math.PI / 8), w: Math.cos(Math.PI / 8) }), null);
});

test('real rigid bodies accelerate under gravity and collide with the floor', () => {
  const sim = createSimulation({ random: seeded(9) });
  assert.equal(sim.dice.length, 3);
  sim.roll({ strength: 0.15, direction: 0 });
  const initial = sim.dice.map(body => body.velocity.y);
  sim.step(1 / 120);
  sim.dice.forEach((body, i) => assert.ok(body.velocity.y < initial[i]));
  const result = finish(sim);
  assert.equal(result.kind, 'valid');
  sim.dice.forEach(body => {
    assert.ok(body.position.y > BOWL.diceSize * 0.45);
    assert.ok(body.position.y < BOWL.height);
  });
  assert.deepEqual(result.values, sim.dice.map(body => readTopFace(body.quaternion)));
  sim.dispose();
  assert.equal(sim.world.bodies.length, 0);
});

test('dice collide with one another instead of passing through', () => {
  const sim = createSimulation({ random: seeded(1) });
  sim.roll({ strength: 0, direction: 0 });
  sim.dice.forEach((body, i) => {
    body.position.set((i - 1) * 0.8, 0.5, 0);
    body.velocity.set((1 - i) * 3, 0, 0);
    body.angularVelocity.set(0, 0, 0);
    body.quaternion.set(0, 0, 0, 1);
  });
  let diceContacts = 0;
  sim.dice.forEach(body => body.addEventListener('collide', event => {
    if (sim.dice.includes(event.body)) diceContacts++;
  }));
  finish(sim);
  assert.ok(diceContacts > 0);
  sim.dispose();
});

test('strong launches can leave the bowl and become shonben without repositioning', () => {
  const sim = createSimulation({ random: seeded(42) });
  sim.roll({ strength: 1, direction: 0 });
  const result = finish(sim);
  assert.equal(result.kind, 'shonben');
  assert.equal(result.roleIndex, null);
  assert.ok(sim.dice.some(body => Math.hypot(body.position.x, body.position.z) > BOWL.topRadius));
  sim.dispose();
});

test('normal and strong seeded launches terminate; normal rolls usually remain inside', () => {
  let valid = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.roll({ strength: 0.2, direction: (seed - 6) * 0.06 });
    const result = finish(sim);
    if (result.kind === 'valid') valid++;
    assert.ok(['valid', 'shonben', 'cocked'].includes(result.kind));
    sim.dispose();
  }
  assert.ok(valid >= 9, `${valid}/12 normal rolls valid`);
});

test('an escaped die remains a foul even if it later re-enters', () => {
  const sim = createSimulation({ random: seeded(9) });
  sim.roll({ strength: 0, direction: 0 });
  const body = sim.dice[0];
  body.position.set(BOWL.topRadius + BOWL.diceSize, 1.3, 0);
  sim.step(1 / 120);
  body.position.set(0, 0.4, 0);
  body.velocity.set(0, 0, 0);
  assert.equal(finish(sim).kind, 'shonben');
  sim.dispose();
});

test('a die settled just beyond the outside rim is still shonben', () => {
  const sim = createSimulation({ random: seeded(9) });
  sim.roll({ strength: 0, direction: 0 });
  sim.dice[0].position.set(BOWL.topRadius + 0.27, BOWL.tableY + BOWL.diceSize / 2, 0);
  sim.dice[0].quaternion.set(0, 0, 0, 1);
  sim.dice[0].velocity.set(0, 0, 0);
  sim.dice[0].angularVelocity.set(0, 0, 0);
  assert.equal(finish(sim).kind, 'shonben');
  sim.dispose();
});

test('roll cannot restart while running but reinitializes after a completed throw', () => {
  const sim = createSimulation({ random: seeded(42) });
  assert.equal(sim.roll({ strength: 1, direction: 0 }), true);
  assert.equal(sim.roll({ strength: 0, direction: 0 }), false);
  assert.equal(finish(sim).kind, 'shonben');
  assert.equal(sim.roll({ strength: 0.15, direction: 0 }), true);
  assert.equal(sim.getResult(), null);
  assert.equal(finish(sim).kind, 'valid');
  sim.dispose();
});

test('invalid time deltas and long background pauses cannot corrupt the world', () => {
  const sim = createSimulation({ random: seeded(7) });
  sim.roll({ strength: 0.1, direction: 0 });
  sim.step(NaN);
  sim.step(-5);
  sim.step(300);
  sim.dice.forEach(body => assert.ok(Number.isFinite(body.position.y)));
  assert.ok(finish(sim));
  sim.dispose();
});

test('grab holds three non-overlapping dice against gravity and follows the hand', () => {
  const sim = createSimulation({ random: seeded(101) });
  assert.equal(sim.grab({ position: { x: 0, y: 2.4, z: 0 } }), true);
  assert.equal(sim.isHeld(), true);
  const before = sim.dice.map(body => ({ ...body.position }));
  for (let i = 0; i < 120; i++) sim.step(1 / 60);
  sim.dice.forEach((body, i) => assert.deepEqual({ ...body.position }, before[i]));
  assert.ok(sim.dice[0].position.distanceTo(sim.dice[1].position) > Math.sqrt(3) * BOWL.diceSize);
  const orientations = sim.dice.map(body => ({ ...body.quaternion }));
  assert.equal(sim.moveHeld({ position: { x: 1, y: 3, z: -0.5 } }), true);
  sim.dice.forEach((body, i) => {
    assert.equal(body.position.x, before[i].x + 1);
    assert.equal(body.position.y, 3);
    assert.equal(body.position.z, -0.5);
    assert.deepEqual({ ...body.quaternion }, orientations[i]);
  });
  sim.dispose();
});

test('release preserves displayed position and orientation; zero velocity drops vertically', () => {
  const sim = createSimulation({ random: seeded(123) });
  sim.grab({ position: { x: 0, y: 2.4, z: 0 } });
  sim.moveHeld({ position: { x: 0.15, y: 2.7, z: 0.1 } });
  const positions = sim.dice.map(body => ({ ...body.position }));
  const orientations = sim.dice.map(body => ({ ...body.quaternion }));
  assert.equal(sim.release({ velocity: { x: 0, y: 0, z: 0 } }), true);
  assert.equal(sim.isHeld(), false);
  sim.dice.forEach((body, i) => {
    assert.deepEqual({ ...body.position }, positions[i]);
    assert.deepEqual({ ...body.quaternion }, orientations[i]);
    assert.equal(body.velocity.length(), 0);
    assert.equal(body.angularVelocity.length(), 0);
  });
  sim.step(1 / 120);
  sim.dice.forEach((body, i) => {
    assert.equal(body.position.x, positions[i].x);
    assert.equal(body.position.z, positions[i].z);
    assert.ok(body.position.y < positions[i].y);
  });
  // A physical drop can legitimately lean against the bowl; never fabricate a face.
  assert.ok(['valid', 'cocked'].includes(finish(sim).kind));
  sim.dispose();
});

test('release uses swipe velocity and spin without rerandomizing or teleporting', () => {
  const sim = createSimulation({ random: seeded(5) });
  sim.grab({ position: { x: 0.5, y: 2.5, z: 0.5 } });
  const position = { ...sim.dice[1].position };
  sim.release({ velocity: { x: 4, y: 1, z: -2 }, angularVelocity: { x: 3, y: -2, z: 1 } });
  sim.dice.forEach(body => {
    assert.deepEqual({ ...body.velocity }, { x: 4, y: 1, z: -2 });
    assert.deepEqual({ ...body.angularVelocity }, { x: 3, y: -2, z: 1 });
  });
  assert.deepEqual({ ...sim.dice[1].position }, position);
  sim.step(1 / 120);
  assert.ok(sim.dice[1].position.x > position.x);
  assert.ok(sim.dice[1].position.z < position.z);
  sim.dispose();
});

test('hold/release state guards reject duplicate operations and active-roll grabbing', () => {
  const sim = createSimulation({ random: seeded(100) });
  assert.equal(sim.release(), false);
  assert.equal(sim.moveHeld({ position: { x: 0, y: 2, z: 0 } }), false);
  assert.equal(sim.grab(), true);
  assert.equal(sim.grab(), false);
  assert.equal(sim.roll(), false);
  assert.equal(sim.release(), true);
  assert.equal(sim.release(), false);
  assert.equal(sim.grab(), false);
  finish(sim);
  assert.equal(sim.grab(), true);
  sim.dispose();
  assert.equal(sim.isHeld(), false);
});

test('releasing outside the bowl becomes shonben and invalid inputs are finite/clamped', () => {
  const sim = createSimulation({ random: seeded(7) });
  sim.grab({ position: { x: 4.5, y: 2.2, z: 0 } });
  sim.release();
  assert.equal(finish(sim).kind, 'shonben');
  sim.grab({ position: { x: Infinity, y: -999, z: NaN } });
  sim.moveHeld({ position: { x: 1e9, y: Infinity, z: -1e9 } });
  sim.release({ velocity: { x: Infinity, y: NaN, z: -1e9 }, angularVelocity: { x: 1e9, y: -Infinity, z: NaN } });
  sim.dice.forEach(body => {
    for (const v of [body.position.x, body.position.y, body.position.z, body.velocity.x, body.velocity.y, body.velocity.z,
      body.angularVelocity.x, body.angularVelocity.y, body.angularVelocity.z]) assert.ok(Number.isFinite(v));
    assert.ok(body.velocity.length() <= 21);
    assert.ok(body.position.y >= 1.5);
  });
  assert.ok(finish(sim));
  sim.dispose();
});

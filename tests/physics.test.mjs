import test from 'node:test';
import assert from 'node:assert/strict';
import { BOWL, FACE_VALUES, classifyDice, readTopFace, createSimulation } from '../src/physics.js';
import { launchForPower } from '../src/launch.js';
import { DIMENSIONS_MM, toSceneUnits } from '../src/dimensions.js';

function seeded(seed) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
function finish(sim) {
  for (let i = 0; i < 2400 && !sim.getResult(); i++) sim.step(1 / 120);
  assert.ok(sim.getResult(), 'every roll must terminate');
  return sim.getResult();
}

function controlledPoseSimulation() {
  const sim = createSimulation({ random: seeded(100) });
  sim.roll();
  sim.world.gravity.set(0, 0, 0);
  sim.dice.forEach((body, i) => {
    body.type = body.constructor.KINEMATIC;
    body.allowSleep = false;
    body.updateMassProperties();
    body.position.set(i - 1, BOWL.diceSize / 2, 0);
    body.quaternion.set(0, 0, 0, 1);
    body.velocity.set(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
    body.wakeUp();
  });
  return sim;
}

test('loaded flat dice keep spinning freely at speed and grip progressively near rest', () => {
  function spinLoss(omega) {
    const sim = createSimulation();
    const die = sim.dice[1];
    die.position.set(0, sim.bowl.diceSize / 2 - 0.0001, 0);
    die.quaternion.set(0, 0, 0, 1);
    die.angularVelocity.set(0, omega, 0);
    die.wakeUp();
    sim.world.step(1 / 120);
    const loss = Math.abs(omega) - Math.abs(die.angularVelocity.y);
    assert.equal(Math.sign(die.angularVelocity.y), Math.sign(omega));
    assert.ok(loss > 0);
    sim.dispose();
    return loss;
  }
  for (const sign of [-1, 1]) assert.ok(spinLoss(sign) > spinLoss(sign * 8) * 1.2);
});

test('the bowl loses more normal energy in fast impacts while ordinary drops stay lively', () => {
  function floorRestitutionAt(speed) {
    const sim = createSimulation();
    const die = sim.dice[1];
    die.position.set(0, sim.bowl.diceSize / 2 - 0.0001, 0);
    die.velocity.set(0, -speed, 0);
    die.wakeUp();
    sim.world.step(1 / 120);
    const contact = sim.world.contacts.find(c => (c.bi === die && c.bj.material.name === 'ceramic')
      || (c.bj === die && c.bi.material.name === 'ceramic'));
    assert.ok(contact);
    sim.dispose();
    return contact.restitution;
  }
  const [ordinary, tallDrop, brisk, fast] = [9, 11.2, 12, 16].map(floorRestitutionAt);
  assert.equal(ordinary, BOWL.floorRestitution);
  assert.ok(tallDrop <= 0.55, `high fall retained excessive restitution: ${tallDrop}`);
  assert.ok(ordinary > brisk && brisk > fast && fast > 0);
});

test('the rebound of a flat face is independent of penetration at impact detection', () => {
  function rebound(depth) {
    const sim = createSimulation();
    const die = sim.dice[1];
    const speed = 9.9;
    die.position.set(0, sim.bowl.diceSize / 2 - depth, 0);
    die.velocity.set(0, -speed, 0);
    die.wakeUp();
    sim.world.step(1 / 120);
    const result = die.velocity.y / speed;
    sim.dispose();
    return result;
  }
  const shallow = rebound(0.0001), deep = rebound(0.065);
  assert.ok(shallow > 0.4 && deep > 0.4);
  assert.ok(Math.abs(deep - shallow) < 0.05, `effective rebounds ${shallow}, ${deep}`);
});

test('sub-millimetre contact jitter settles based on a stable pose window', () => {
  const sim = controlledPoseSimulation();
  for (let i = 0; i < 180 && !sim.getResult(); i++) {
    sim.dice[0].velocity.set(i % 2 ? 0.12 : -0.12, 0, 0);
    sim.step(1 / 120);
  }
  assert.equal(sim.getResult()?.kind, 'valid');
  sim.dispose();
});

test('slow translation and rotation cannot settle by accumulating small per-frame movement', () => {
  for (const motion of ['translation', 'rotation']) {
    const sim = controlledPoseSimulation();
    if (motion === 'translation') sim.dice[0].velocity.set(0.04, 0, 0);
    else sim.dice[0].angularVelocity.set(0, 0.07, 0);
    for (let i = 0; i < 240; i++) sim.step(1 / 120);
    assert.equal(sim.getResult(), null, `${motion} is still moving over the complete window`);
    sim.dice[0].velocity.setZero();
    sim.dice[0].angularVelocity.setZero();
    for (let i = 0; i < 180 && !sim.getResult(); i++) sim.step(1 / 120);
    assert.equal(sim.getResult()?.kind, 'valid');
    sim.dispose();
  }
});

test('timeout before a complete 0.7-second stable window remains cocked', () => {
  const sim = controlledPoseSimulation();
  sim.dice[0].velocity.set(0, 0.1, 0);
  for (let i = 0; i < 1608; i++) sim.step(1 / 120);
  assert.equal(sim.getResult(), null);
  sim.dice[0].velocity.setZero();
  const result = finish(sim);
  const diagnostics = sim.getDiagnostics();
  assert.ok(diagnostics.elapsed >= 14);
  assert.ok(diagnostics.stableSeconds >= 0.5 && diagnostics.stableSeconds < 0.7);
  assert.equal(result.kind, 'cocked', 'timeout cannot shorten the required stability window');
  sim.dispose();
});

test('all 216 rolls classify into standard no-parent chinchiro roles', () => {
  const counts = new Map();
  for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) {
    const result = classifyDice([a, b, c]);
    counts.set(result.roleIndex, (counts.get(result.roleIndex) || 0) + 1);
    assert.deepEqual(result, classifyDice([c, a, b]));
  }
  assert.equal(counts.get(0), 1);
  assert.equal(counts.get(1), 5);
  assert.deepEqual(classifyDice([1, 1, 1]), { label: 'ピンゾロ', roleIndex: 0 });
  for (let face = 2; face <= 6; face++) {
    assert.deepEqual(classifyDice([face, face, face]), { label: 'アラシ', roleIndex: 1 });
  }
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
  assert.equal(readTopFace({ x: 0, y: 0, z: Math.sin(Math.PI / 12), w: Math.cos(Math.PI / 12) }), 2, 'a clearly topmost face at 30 degrees is readable');
});

test('all three dice enter before any possible escape even for extreme initial gestures', () => {
  for (let seed = 1; seed <= 24; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.grab({ position: { x: seed % 2 ? 5 : -5, y: 3.6, z: 5 } });
    sim.release({ velocity: { x: seed % 2 ? 12 : -12, y: seed % 3 ? -8 : 10, z: 12 } });
    finish(sim);
    const diagnostics = sim.getDiagnostics();
    assert.deepEqual(diagnostics.entered, [true, true, true]);
    assert.equal(diagnostics.escapedBeforeEntry, false);
    if (sim.getResult().kind === 'shonben') assert.ok(diagnostics.contactsBowl + diagnostics.contactsDice > 0);
    sim.dispose();
  }
});

test('Monte Carlo config controls physical geometry and materials per simulation', () => {
  const sim = createSimulation({ random: seeded(1), config: { topRadius: 3.5, height: 2, restitution: 0.3, diceSize: 0.5 } });
  assert.equal(sim.bowl.topRadius, 3.5);
  assert.equal(sim.bowl.height, 2);
  assert.equal(sim.bowl.diceSize, 0.5);
  assert.equal(sim.world.contactmaterials[0].restitution, 0.3);
  assert.ok(Math.abs(BOWL.topRadius - 3.025) < 1e-10, 'global geometry must not be mutated');
  sim.dispose();
});

test('outward flicks at all hand heights retain speed and enter before any collision', () => {
  for (const height of [BOWL.minHoldHeight, BOWL.holdHeight, BOWL.maxHoldHeight]) for (let seed = 1; seed <= 32; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    const direction = (seed % 8) * Math.PI / 4;
    const x = Math.sin(direction), z = -Math.cos(direction);
    sim.grab({ position: { x: x * sim.bowl.safeHandRadius, y: height, z: z * sim.bowl.safeHandRadius } });
    sim.release(launchForPower({ strength: 1, direction }));
    const velocity = sim.getDiagnostics().releaseVelocity;
    assert.ok(Math.hypot(velocity.x, velocity.z) > 1, 'an outward flick must not collapse to a vertical drop');
    let steps = 0;
    while (!sim.getDiagnostics().entered.every(Boolean) && steps++ < 600) {
      sim.step(1 / 120);
      const diagnostics = sim.getDiagnostics();
      assert.equal(diagnostics.contactsBowl, 0, 'all dice must enter before a bowl collision');
      assert.equal(diagnostics.contactsDice, 0, 'all dice must enter before a dice collision');
    }
    assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
    assert.equal(sim.getDiagnostics().contactBeforeAllEntered, false);
    finish(sim);
    assert.equal(sim.getDiagnostics().escapedBeforeEntry, false);
    sim.dispose();
  }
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

test('strong button launches enter first and resolve from physical contact', () => {
  const sim = createSimulation({ random: seeded(42) });
  sim.roll({ strength: 1, direction: 0 });
  const result = finish(sim);
  assert.ok(['valid', 'cocked', 'shonben'].includes(result.kind));
  assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
  assert.equal(sim.getDiagnostics().escapedBeforeEntry, false);
  assert.ok(sim.getDiagnostics().contactsBowl > 0);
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

test('a physical spill after all three dice enter the bowl awards the settlement role', () => {
  const sim = createSimulation({ random: seeded(8) });
  sim.grab({ position: { x: 1, y: BOWL.holdHeight, z: -0.2 } });
  sim.release({ velocity: { x: 5, y: -12, z: 11 }, angularVelocity: { x: 19.8, y: 0, z: -9 } });
  const result = finish(sim);
  assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
  assert.equal(sim.getDiagnostics().escapedBeforeEntry, false);
  assert.equal(result.kind, 'shonben');
  assert.equal(result.label, 'ションベン');
  assert.equal(result.roleIndex, 11);
  assert.equal(result.values.length, 3);
  sim.dispose();
});

test('an escaped die remains a spill even if it later re-enters', () => {
  const sim = createSimulation({ random: seeded(9) });
  sim.roll({ strength: 0, direction: 0 });
  const body = sim.dice[0];
  body.position.set(BOWL.topRadius + BOWL.diceSize * 2, 1.3, 0);
  sim.step(1 / 120);
  body.position.set(0, 0.4, 0);
  body.velocity.set(0, 0, 0);
  assert.equal(finish(sim).kind, 'shonben');
  assert.equal(sim.getDiagnostics().escapedBeforeEntry, true, 'injected impossible trajectories are detected, not hidden');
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
  assert.ok(finish(sim));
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
  assert.equal(sim.moveHeld({ position: { x: 0.2, y: 3, z: -0.2 } }), true);
  sim.dice.forEach((body, i) => {
    assert.equal(body.position.x, before[i].x + 0.2);
    assert.equal(body.position.y, BOWL.minHoldHeight);
    assert.equal(body.position.z, -0.2);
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
    assert.ok(body.angularVelocity.length() > 0 && body.angularVelocity.length() <= sim.bowl.openingSpin + 1e-10);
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
  sim.grab({ position: { x: 0, y: 3.6, z: 0 } });
  const position = { ...sim.dice[1].position };
  sim.release({ velocity: { x: 0.2, y: 0, z: -0.1 }, angularVelocity: { x: 3, y: -2, z: 1 } });
  sim.dice.forEach(body => {
    assert.deepEqual({ ...body.velocity }, { x: 0.2, y: 0, z: -0.1 });
    const opening = body.angularVelocity.vsub({ x: 3, y: -2, z: 1 });
    assert.ok(Math.abs(opening.length() - sim.bowl.openingSpin) < 1e-10);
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

test('outward hand positions are constrained before release and invalid inputs remain finite', () => {
  const sim = createSimulation({ random: seeded(7) });
  sim.grab({ position: { x: 4.5, y: 2.2, z: 0 } });
  assert.ok(Math.hypot(sim.dice[1].position.x, sim.dice[1].position.z) <= sim.bowl.safeHandRadius);
  sim.release();
  assert.notEqual(finish(sim).kind, 'shonben');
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

test('minimum and default hand heights provide a real gravity-powered tumble', () => {
  assert.equal(BOWL.holdHeight, toSceneUnits(DIMENSIONS_MM.holdHeight));
  assert.ok(Math.abs(BOWL.minHoldHeight * 15 / 0.55 - 100) < 1e-10);
  const sim = createSimulation({ random: seeded(5) });
  sim.grab();
  sim.dice.forEach(body => assert.equal(body.position.y, BOWL.holdHeight));
  sim.moveHeld({ position: { x: 0, y: -10, z: 0 } });
  sim.dice.forEach(body => assert.equal(body.position.y, BOWL.minHoldHeight));
  sim.release();
  sim.dice.forEach(body => {
    assert.equal(body.velocity.length(), 0);
    assert.ok(Math.abs(body.angularVelocity.length() - sim.bowl.openingSpin) < 1e-10);
  });
  sim.dispose();
});

test('button throws use the same launch and pose as an equivalent hand release', () => {
  for (const strength of [0, 0.35, 1]) for (const direction of [-Math.PI / 3, 0, Math.PI / 3]) {
    const button = createSimulation({ random: seeded(37) });
    const hand = createSimulation({ random: seeded(37) });
    button.roll({ strength, direction });
    hand.grab();
    hand.release(launchForPower({ strength, direction }));
    button.dice.forEach((body, i) => {
      assert.deepEqual(body.position, hand.dice[i].position);
      assert.deepEqual(body.quaternion, hand.dice[i].quaternion);
      assert.deepEqual(body.velocity, hand.dice[i].velocity);
      assert.deepEqual(body.angularVelocity, hand.dice[i].angularVelocity);
    });
    assert.deepEqual(finish(button), finish(hand));
    assert.deepEqual(button.getDiagnostics().entered, [true, true, true]);
    assert.equal(button.getDiagnostics().escapedBeforeEntry, false);
    button.dispose(); hand.dispose();
  }
});

test('physical dimensions include wall and bottom thickness, with shared 10–20 cm hand limits', () => {
  const mm = units => units * 15 / 0.55;
  assert.ok(Math.abs(mm(2 * (BOWL.topRadius + BOWL.wallThickness)) - 175) < 1e-10);
  assert.ok(Math.abs(mm(BOWL.height - BOWL.tableY) - 90) < 1e-10);
  for (let heightMM = 100; heightMM <= 200; heightMM += 5) {
    const height = heightMM * 0.55 / 15;
    const button = createSimulation({ random: seeded(37) });
    const hand = createSimulation({ random: seeded(37) });
    button.roll({ strength: 0.35, height });
    hand.grab({ position: { x: 0, y: height, z: 0 } });
    hand.release(launchForPower({ strength: 0.35 }));
    button.dice.forEach((body, i) => {
      assert.ok(Math.abs(mm(body.position.y) - heightMM) < 1e-10);
      assert.deepEqual(body.position, hand.dice[i].position);
      assert.deepEqual(body.velocity, hand.dice[i].velocity);
    });
    finish(button);
    assert.deepEqual(button.getDiagnostics().entered, [true, true, true]);
    assert.equal(button.getDiagnostics().contactBeforeAllEntered, false);
    button.dispose(); hand.dispose();
  }
  const sim = createSimulation();
  sim.grab();
  sim.moveHeld({ position: { x: 0, y: 999, z: 0 } });
  assert.ok(Math.abs(mm(sim.dice[1].position.y) - 200) < 1e-10);
  sim.dispose();
});

test('all 21 comparison heights allow entry before contact for maximum outward flicks in eight directions', () => {
  for (let heightMM = 100; heightMM <= 200; heightMM += 5) for (let directionIndex = 0; directionIndex < 8; directionIndex++) {
    const direction = directionIndex * Math.PI / 4;
    const sim = createSimulation({ random: seeded(heightMM + directionIndex) });
    const position = { x: Math.sin(direction) * sim.bowl.safeHandRadius,
      y: heightMM * 0.55 / 15, z: -Math.cos(direction) * sim.bowl.safeHandRadius };
    sim.grab();
    sim.moveHeld({ position });
    assert.ok(Math.abs(sim.dice[1].position.y - position.y) < 1e-10);
    sim.release(launchForPower({ strength: 1, direction }));
    for (let step = 0; step < 600 && !sim.getDiagnostics().entered.every(Boolean); step++) sim.step(1 / 120);
    assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
    assert.equal(sim.getDiagnostics().contactBeforeAllEntered, false);
    assert.equal(sim.getDiagnostics().escapedBeforeEntry, false);
    sim.dispose();
  }
});

test('opening the hand adds deterministic pose-based spin without changing translation or sampling randomness', () => {
  let calls = 0;
  const random = seeded(85);
  const sim = createSimulation({ random: () => { calls++; return random(); } });
  sim.grab();
  const expectedPoses = sim.dice.map(body => ({ p: { ...body.position }, q: { ...body.quaternion } }));
  const callsBeforeRelease = calls;
  sim.release();
  assert.equal(calls, callsBeforeRelease);
  sim.dice.forEach((body, i) => {
    assert.deepEqual({ ...body.position }, expectedPoses[i].p);
    assert.deepEqual({ ...body.quaternion }, expectedPoses[i].q);
    assert.equal(body.velocity.length(), 0);
    assert.ok(Math.abs(body.angularVelocity.length() - sim.bowl.openingSpin) < 1e-10);
  });
  assert.ok(sim.dice[0].angularVelocity.vsub(sim.dice[1].angularVelocity).length() > 0.1);
  assert.ok(sim.dice[1].angularVelocity.vsub(sim.dice[2].angularVelocity).length() > 0.1);
  sim.dispose();
});

test('hand-opening spin fades smoothly to zero and leaves strong trajectories unchanged', () => {
  const magnitude = fraction => {
    const sim = createSimulation({ random: seeded(23) });
    sim.grab(); sim.release({ velocity: { x: 12 * fraction, y: 0, z: 0 } });
    const value = sim.dice[0].angularVelocity.length();
    sim.dispose(); return value;
  };
  assert.ok(Math.abs(magnitude(0) - BOWL.openingSpin) < 1e-10);
  assert.ok(Math.abs(magnitude(0.2) - magnitude(0.2001)) < 1e-5);
  assert.ok(magnitude(0.35) > 0 && magnitude(0.35) < BOWL.openingSpin);
  assert.ok(Math.abs(magnitude(0.4999) - magnitude(0.5)) < 1e-5);
  assert.equal(magnitude(0.5), 0);
  for (let seed = 1; seed <= 12; seed++) {
    const current = createSimulation({ random: seeded(seed) });
    const previous = createSimulation({ random: seeded(seed), config: { openingSpin: 0 } });
    current.roll({ strength: 1, direction: seed });
    previous.roll({ strength: 1, direction: seed });
    current.dice.forEach((body, i) => {
      assert.deepEqual(body.velocity, previous.dice[i].velocity);
      assert.deepEqual(body.angularVelocity, previous.dice[i].angularVelocity);
    });
    assert.deepEqual(finish(current), finish(previous));
    assert.deepEqual(current.getDiagnostics(), previous.getDiagnostics());
    current.dispose(); previous.dispose();
  }
});

test('a stationary release makes at least three quarters of a turn in the air at 15 cm', () => {
  for (const seed of [17, 31, 85, 127]) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.grab({ position: { x: 0, y: toSceneUnits(150), z: 0 } });
    sim.release();
    const rotation = [0, 0, 0];
    for (let step = 0; step < 300; step++) {
      sim.step(1 / 120);
      if (sim.getDiagnostics().firstBowlContactTime !== null) break;
      sim.dice.forEach((body, die) => { rotation[die] += body.angularVelocity.length() / 120; });
    }
    assert.notEqual(sim.getDiagnostics().firstBowlContactTime, null);
    for (const radians of rotation) {
      const turns = radians / (2 * Math.PI);
      assert.ok(turns >= 0.75 && turns <= 1.15, `visible airborne rotation ${turns}`);
    }
    assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
    assert.equal(sim.getDiagnostics().contactBeforeAllEntered, false);
    sim.dispose();
  }
});

test('a default throw rebounds more than one and a third die heights on first landing', () => {
  const rises = [];
  for (let seed = 16401; seed <= 16412; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.roll({ strength: 0.35 });
    const heights = sim.dice.map(body => [body.position.y]);
    const first = [null, null, null];
    for (let frame = 1; frame < 400; frame++) {
      sim.step(1 / 120);
      const d = sim.getDiagnostics();
      sim.dice.forEach((body, i) => {
        heights[i].push(body.position.y);
        if (first[i] === null && d.dieContactsBowl[i]) first[i] = frame;
      });
    }
    for (let i = 0; i < 3; i++) {
      const y = heights[i];
      let valley = first[i] - 1;
      while (valley + 1 < y.length && y[valley + 1] <= y[valley]) valley++;
      let peak = valley;
      while (peak + 1 < y.length && y[peak + 1] > y[peak]) peak++;
      rises.push((y[peak] - y[valley]) / sim.bowl.diceSize);
    }
    sim.dispose();
  }
  rises.sort((a,b) => a-b);
  assert.ok(rises[17] > 4 / 3, `median first rebound ${rises[17]} die widths`);
});

test('24 seeded gentle drops acquire substantial total rotation', () => {
  const turns = [], durations = [];
  for (let seed = 1; seed <= 24; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.grab({ position: { x: 0, y: 0, z: 0 } });
    sim.release();
    const rotation = [0, 0, 0];
    let steps = 0;
    while (!sim.getResult() && steps < 2400) {
      sim.step(1 / 120);
      sim.dice.forEach((body, i) => { rotation[i] += body.angularVelocity.length() / 120; });
      steps++;
    }
    assert.ok(sim.getResult());
    turns.push(...rotation.map(radians => radians / (2 * Math.PI)));
    durations.push(steps / 120);
    sim.dispose();
  }
  const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  assert.ok(average(turns) > 0.65, `average turns ${average(turns)}`);
  assert.ok(turns.filter(turn => turn > 0.5).length >= 54, 'most dice should tumble over half a full rotation');
  assert.ok(average(durations) > 3.5, `average settle seconds ${average(durations)}`);
});

test('ordinary low-speed throws stay in the deeper bowl across 100 seeded positions', () => {
  let fouls = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    const x = ((seed % 5) - 2) * 0.4;
    const z = ((Math.floor(seed / 5) % 5) - 2) * 0.4;
    const speed = [0, 1.25, 2.5][seed % 3];
    const angle = seed * 2.399963229728653;
    sim.grab({ position: { x, y: BOWL.holdHeight, z } });
    sim.release({ velocity: { x: Math.sin(angle) * speed, y: 0, z: Math.cos(angle) * speed } });
    if (finish(sim).kind === 'shonben') fouls++;
    sim.dispose();
  }
  assert.ok(fouls <= 2, `${fouls}/100 ordinary throws escaped`);
});

test('high-speed horizontal flicks are limited before release rather than missing the bowl', () => {
  let fouls = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    const angle = seed * Math.PI / 6;
    const speed = seed % 2 ? 10 : 12;
    sim.grab({ position: { x: 0, y: BOWL.holdHeight, z: 0 } });
    sim.release({ velocity: { x: Math.sin(angle) * speed, y: 0, z: Math.cos(angle) * speed } });
    if (finish(sim).kind === 'shonben') fouls++;
    assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
    assert.equal(sim.getDiagnostics().escapedBeforeEntry, false);
    sim.dispose();
  }
  assert.equal(fouls, 0);
});

test('default button throws stay inside across 40 seeds and maximum throws never bypass entry', () => {
  let defaultFouls = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.roll({ strength: 0.35, direction: 0 });
    if (finish(sim).kind === 'shonben') defaultFouls++;
    sim.dispose();
  }
  assert.equal(defaultFouls, 0);
  for (let seed = 1; seed <= 12; seed++) {
    const sim = createSimulation({ random: seeded(seed) });
    sim.roll({ strength: 1, direction: 0 });
    finish(sim);
    assert.deepEqual(sim.getDiagnostics().entered, [true, true, true]);
    assert.equal(sim.getDiagnostics().escapedBeforeEntry, false);
    sim.dispose();
  }
});

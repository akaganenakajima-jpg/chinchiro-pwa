import * as CANNON from 'cannon-es';
import { launchForPower } from './launch.js';
import { DIMENSIONS_MM as MM, toSceneUnits } from './dimensions.js';
import { flightRateForLaunch } from './flight-clock.js';

// Metres are scaled to the scene. Both renderer and collision geometry use these values.
export const BOWL = Object.freeze({
  bottomRadius: 2.3,
  topRadius: toSceneUnits(MM.bowlOuterDiameter / 2 - MM.wallThickness),
  height: toSceneUnits(MM.bowlOuterHeight - MM.bottomThickness), diceSize: toSceneUnits(MM.diceSize),
  wallThickness: toSceneUnits(MM.wallThickness), segments: 48, tableY: -toSceneUnits(MM.bottomThickness),
  holdHeight: toSceneUnits(MM.holdHeight), minHoldHeight: toSceneUnits(MM.minHoldHeight),
  maxHoldHeight: toSceneUnits(MM.maxHoldHeight),
  restitution: 0.49, floorRestitution: 0.65, mediumImpactRestitution: 0.52, fastImpactRestitution: 0.49,
  friction: 0.22, diceRestitution: 0.3, diceFriction: 0.28,
  linearDamping: 0.12, angularDamping: 0.03, torsionStaticRatio: 2.2,
  openingSpin: 7.0,
});
export const FACE_VALUES = Object.freeze([1, 6, 2, 5, 3, 4]);
const NORMALS = [
  new CANNON.Vec3(1, 0, 0), new CANNON.Vec3(-1, 0, 0),
  new CANNON.Vec3(0, 1, 0), new CANNON.Vec3(0, -1, 0),
  new CANNON.Vec3(0, 0, 1), new CANNON.Vec3(0, 0, -1),
];
export const FIXED_STEP = 1 / 120;
const MAX_ROLL_SECONDS = 14;
const STABLE_SECONDS = 0.7;
function smoothTransition(value, start, end) {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}
// Each grip opens around a different local axis. Transforming with the held
// orientation models release torque without choosing or changing an outcome.
const OPENING_AXES = [
  new CANNON.Vec3(1, 0.6, 0.25).unit(),
  new CANNON.Vec3(-0.4, 1, 0.35).unit(),
  new CANNON.Vec3(0.3, -0.5, 1).unit(),
];

// On the flat glaze, use a sliding resultant below the die's centre and a
// separate torsional resistance for a loaded face. Independent friction at
// each corner otherwise arrests face spin almost instantly in the solver.
class BowlContactSolver extends CANNON.GSSolver {
  constructor(floor, walls, bowl) {
    super();
    this.floor = floor;
    this.walls = walls;
    this.bowl = bowl;
    this.floorContacts = new Map();
  }
  solve(dt, world) {
    const { floor, walls, bowl, floorContacts } = this;
    floorContacts.clear();
    for (const contact of world.contacts) {
      const { bi, bj, ni } = contact;
      const closingSpeed = contact.getImpactVelocityAlongNormal();
      const onFloor = bi === floor || bj === floor;
      if (onFloor || bi === walls || bj === walls) {
        const die = bi === floor || bi === walls ? bj : bi;
        // Faster normal impacts dissipate more energy. Oblique, grazing hits
        // use the same material curve as a vertical fall at the same normal speed.
        const speed = Math.abs(die.velocity.dot(ni));
        const usual = onFloor ? bowl.floorRestitution : bowl.restitution;
        const middle = Math.min(usual, bowl.mediumImpactRestitution);
        const fast = Math.min(middle, bowl.fastImpactRestitution);
        contact.restitution = usual
          + (middle - usual) * smoothTransition(speed, 9.8, 11.2)
          + (fast - middle) * smoothTransition(speed, 14.5, 16);
        if (onFloor && Math.abs(ni.y) > 0.99) {
          floorContacts.set(die, (floorContacts.get(die) || 0) + 1);
          // At first impact, use the velocity-level impulse. A position
          // correction proportional to one tick of penetration would otherwise
          // add rebound speed according to the frame on which contact began.
          const impulse = smoothTransition(closingSpeed, 0.7, 2);
          contact.a *= 1 - impulse;
          contact.b += (1 - contact.b) * impulse;
        }
      }
      // Resting contacts do not repeatedly bounce on minor solver corrections.
      if (Math.abs(closingSpeed) < 0.7) contact.restitution = 0;
    }
    for (const friction of world.frictionEquations) {
      const die = friction.bi === floor ? friction.bj : friction.bj === floor ? friction.bi : null;
      if (!floorContacts.has(die)) continue;
      const arm = friction.bi === die ? friction.ri : friction.rj;
      arm.x = 0;
      arm.z = 0;
    }
    for (const [die, points] of floorContacts) {
      if (points < 2 || die.position.y > bowl.diceSize * 0.52 ||
        Math.hypot(die.angularVelocity.x, die.angularVelocity.z) > 0.4) continue;
      // Coulomb torque = friction coefficient × normal load × effective radius.
      // A square resting face has a mean radius of about 0.38 side lengths.
      const omega = die.angularVelocity.y;
      // Friction rises smoothly as the tangential speed approaches rest.
      const grip = 1 + (bowl.torsionStaticRatio - 1) * Math.exp(-(omega * omega) / 9);
      const torque = grip * bowl.friction * die.mass * Math.abs(world.gravity.y) * 0.38 * bowl.diceSize;
      die.angularVelocity.y -= Math.sign(omega) * Math.min(Math.abs(omega), torque * die.invInertia.y * dt);
    }
    return super.solve(dt, world);
  }
}

export function classifyDice(values) {
  if (!Array.isArray(values) || values.length !== 3 || values.some(v => !Number.isInteger(v) || v < 1 || v > 6)) {
    throw new TypeError('Three dice with values from 1 to 6 are required');
  }
  const [a, b, c] = [...values].sort((x, y) => x - y);
  if (a === c) return a === 1 ? { label: 'ピンゾロ', roleIndex: 0 } : { label: 'ゾロ目', roleIndex: 1 };
  if (a === 4 && b === 5 && c === 6) return { label: 'シゴロ', roleIndex: 2 };
  if (a === 1 && b === 2 && c === 3) return { label: 'ヒフミ', roleIndex: 10 };
  const point = a === b ? c : b === c ? a : null;
  if (point !== null) return { label: `${point}の目`, roleIndex: 9 - point };
  return { label: '目なし', roleIndex: 9 };
}

export function readTopFace(quaternion) {
  const q = new CANNON.Quaternion(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
  let best = -Infinity;
  let second = -Infinity;
  let value = null;
  NORMALS.forEach((normal, i) => {
    const up = q.vmult(normal).y;
    if (up > best) { second = best; best = up; value = FACE_VALUES[i]; }
    else if (up > second) second = up;
  });
  // A die resting on an edge or a bowl wall is not silently snapped to a face.
  return best >= 0.78 && best - second >= 0.18 ? value : null;
}

function wallSegment(index, bowl) {
  const { bottomRadius: r0, topRadius: r1, height, wallThickness: thickness, segments } = bowl;
  const a = index * 2 * Math.PI / segments;
  const b = (index + 1) * 2 * Math.PI / segments;
  const point = (radius, y, angle) => new CANNON.Vec3(radius * Math.cos(angle), y, radius * Math.sin(angle));
  const vertices = [
    point(r0, 0, a), point(r0, 0, b), point(r0 + thickness, 0, a), point(r0 + thickness, 0, b),
    point(r1, height, a), point(r1, height, b), point(r1 + thickness, height, a), point(r1 + thickness, height, b),
  ];
  const center = vertices.reduce((sum, v) => sum.vadd(v), new CANNON.Vec3()).scale(1 / 8);
  const faces = [[0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5], [0, 2, 3, 1], [4, 5, 7, 6]];
  // Ensure each convex face points away from the sector's own centroid.
  for (const face of faces) {
    const v0 = vertices[face[0]], v1 = vertices[face[1]], v2 = vertices[face[2]];
    const normal = v1.vsub(v0).cross(v2.vsub(v0));
    if (normal.dot(v0.vsub(center)) < 0) face.reverse();
  }
  // Cannon expects local vertices around the shape origin for normal validation.
  vertices.forEach(v => v.vsub(center, v));
  return { shape: new CANNON.ConvexPolyhedron({ vertices, faces }), offset: center };
}

export function createSimulation({ random = Math.random, config = {} } = {}) {
  const settings = { ...BOWL, ...config };
  if (Object.values(settings).some(value => !Number.isFinite(value)) || settings.diceSize <= 0 ||
    settings.openingSpin < 0 || settings.openingSpin > 12 || settings.torsionStaticRatio < 1 ||
    settings.bottomRadius <= settings.diceSize * 3 || settings.topRadius <= settings.bottomRadius ||
    settings.height <= settings.diceSize * 2 || !Number.isInteger(settings.segments) || settings.segments < 12) {
    throw new RangeError('Invalid physical bowl configuration');
  }
  const boundingRadius = Math.sqrt(3) * settings.diceSize / 2;
  const diceSpacing = 2 * boundingRadius + 0.08;
  const safeFloorRadius = settings.bottomRadius - boundingRadius - 0.08;
  settings.safeHandRadius = safeFloorRadius - diceSpacing;
  if (settings.safeHandRadius <= 0) throw new RangeError('The bowl is too small to hold three separated dice');
  settings.minHoldHeight = Math.max(settings.minHoldHeight, settings.height + boundingRadius + 0.05);
  settings.maxHoldHeight = Math.max(settings.maxHoldHeight, settings.minHoldHeight);
  settings.holdHeight = Math.max(settings.holdHeight, settings.minHoldHeight);
  const bowl = Object.freeze(settings);
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0), allowSleep: true });
  const ceramic = new CANNON.Material('ceramic');
  const floorCeramic = new CANNON.Material('ceramic');
  const ivory = new CANNON.Material('dice');
  const wood = new CANNON.Material('table');
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, ceramic, { friction: bowl.friction, restitution: bowl.restitution }));
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, floorCeramic, { friction: bowl.friction, restitution: bowl.floorRestitution }));
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, ivory, { friction: bowl.diceFriction, restitution: bowl.diceRestitution }));
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, wood, { friction: 0.48, restitution: 0.2 }));

  const table = new CANNON.Body({ mass: 0, material: wood, shape: new CANNON.Plane() });
  table.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  table.position.y = bowl.tableY;
  world.addBody(table);
  const bottom = new CANNON.Body({ mass: 0, material: floorCeramic });
  bottom.addShape(new CANNON.Cylinder(bowl.bottomRadius + 0.03, bowl.bottomRadius + 0.03, 0.12, bowl.segments));
  bottom.position.y = -0.06;
  world.addBody(bottom);
  const walls = new CANNON.Body({ mass: 0, material: ceramic });
  for (let i = 0; i < bowl.segments; i++) {
    const { shape, offset } = wallSegment(i, bowl);
    walls.addShape(shape, offset);
  }
  world.addBody(walls);

  const half = bowl.diceSize / 2;
  const dice = Array.from({ length: 3 }, (_, i) => {
    const body = new CANNON.Body({
      mass: 0.02, material: ivory,
      shape: new CANNON.Box(new CANNON.Vec3(half, half, half)),
      linearDamping: bowl.linearDamping, angularDamping: bowl.angularDamping,
      allowSleep: true, sleepSpeedLimit: 0.09, sleepTimeLimit: 0.65,
    });
    body.position.set((i - 1) * 0.8, half, 0);
    body.sleep();
    world.addBody(body);
    return body;
  });
  world.solver = new BowlContactSolver(bottom, walls, bowl);
  world.solver.iterations = 20;
  world.solver.tolerance = 0.00001;
  let running = false;
  let held = false;
  let elapsed = 0;
  let accumulator = 0;
  let result = null;
  let escaped = false;
  let stable = 0;
  let settleAnchors = null;
  let heldPosition = { x: 0, y: bowl.holdHeight, z: 0 };
  let diagnostics;
  function resetDiagnostics() {
    diagnostics = { entered: [false, false, false], contactsDice: 0, contactsBowl: 0,
      escapedBeforeEntry: false, contactBeforeAllEntered: false, firstBowlContactTime: null, flightRate: null,
      rotationTotal: [0, 0, 0], rebounds: 0, exitEvents: [],
      dieContactsDice: [0, 0, 0], dieContactsBowl: [0, 0, 0], releaseVelocity: { x: 0, y: 0, z: 0 } };
  }
  resetDiagnostics();
  dice.forEach((body, index) => body.addEventListener('collide', ({ body: other }) => {
    if (!running) return;
    if (!diagnostics.entered.every(Boolean)) diagnostics.contactBeforeAllEntered = true;
    if (dice.includes(other)) { diagnostics.contactsDice++; diagnostics.dieContactsDice[index]++; }
    if (other === bottom || other === walls) {
      diagnostics.contactsBowl++; diagnostics.dieContactsBowl[index]++;
      if (diagnostics.firstBowlContactTime === null) diagnostics.firstBowlContactTime = elapsed + FIXED_STEP;
    }
  }));

  function recordEscape(index) {
    escaped = true;
    if (diagnostics.exitEvents.some(event => event.die === index)) return;
    const allEntered = diagnostics.entered.every(Boolean);
    if (!allEntered) diagnostics.escapedBeforeEntry = true;
    diagnostics.exitEvents.push({ die: index, elapsed, allEntered, entered: [...diagnostics.entered],
      contactsDice: diagnostics.contactsDice, contactsBowl: diagnostics.contactsBowl,
      dieContactsDice: diagnostics.dieContactsDice[index], dieContactsBowl: diagnostics.dieContactsBowl[index] });
  }

  const finiteClamp = (value, fallback, min, max) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;

  function randomOrientation(body) {
    const u = random(), v = random(), w = random();
    body.quaternion.set(
      Math.sqrt(1 - u) * Math.sin(2 * Math.PI * v), Math.sqrt(1 - u) * Math.cos(2 * Math.PI * v),
      Math.sqrt(u) * Math.sin(2 * Math.PI * w), Math.sqrt(u) * Math.cos(2 * Math.PI * w),
    );
  }

  function synchronizePose(body) {
    body.aabbNeedsUpdate = true;
    body.previousPosition.copy(body.position);
    body.interpolatedPosition.copy(body.position);
    body.previousQuaternion.copy(body.quaternion);
    body.interpolatedQuaternion.copy(body.quaternion);
  }

  function moveHeld({ position = heldPosition } = {}) {
    if (!held) return false;
    heldPosition = {
      x: finiteClamp(position?.x, heldPosition.x, -bowl.safeHandRadius, bowl.safeHandRadius),
      y: finiteClamp(position?.y, heldPosition.y, bowl.minHoldHeight, bowl.maxHoldHeight),
      z: finiteClamp(position?.z, heldPosition.z, -bowl.safeHandRadius, bowl.safeHandRadius),
    };
    const radius = Math.hypot(heldPosition.x, heldPosition.z);
    if (radius > bowl.safeHandRadius) {
      heldPosition.x *= bowl.safeHandRadius / radius;
      heldPosition.z *= bowl.safeHandRadius / radius;
    }
    dice.forEach((body, i) => {
      // A one-metre separation exceeds the cube diagonal in every orientation.
      body.position.set(heldPosition.x + (i - 1) * diceSpacing, heldPosition.y, heldPosition.z);
      synchronizePose(body);
    });
    return true;
  }

  function grab({ position = { x: 0, y: bowl.holdHeight, z: 0 } } = {}) {
    if (running || held) return false;
    held = true;
    result = null;
    elapsed = 0; accumulator = 0; stable = 0; escaped = false;
    settleAnchors = null;
    resetDiagnostics();
    dice.forEach(body => {
      body.type = CANNON.Body.KINEMATIC;
      body.updateMassProperties();
      body.velocity.setZero(); body.angularVelocity.setZero();
      body.force.setZero(); body.torque.setZero();
      randomOrientation(body);
      body.sleep();
    });
    moveHeld({ position });
    return true;
  }

  function release({ velocity = { x: 0, y: 0, z: 0 }, angularVelocity = { x: 0, y: 0, z: 0 } } = {}) {
    if (!held) return false;
    held = false;
    running = true;
    elapsed = 0; accumulator = 0; stable = 0; escaped = false; result = null;
    settleAnchors = null;
    resetDiagnostics();
    const requested = {
      x: finiteClamp(velocity?.x, 0, -12, 12),
      y: finiteClamp(velocity?.y, 0, -12, 0),
      z: finiteClamp(velocity?.z, 0, -12, 12),
    };
    // Limit only the approach to full entry, not the later floor landing.
    // Predict the same free-flight steps as Cannon: damping, gravity, position.
    // All dice start at one height and retain the same translation until contact.
    const entryY = bowl.height - boundingRadius - 0.05;
    const damping = Math.pow(1 - bowl.linearDamping, FIXED_STEP);
    let predictedY = dice[0].position.y, verticalSpeed = requested.y;
    let horizontalFactor = 1, travel = 0;
    while (predictedY > entryY) {
      horizontalFactor *= damping;
      travel += horizontalFactor * FIXED_STEP;
      verticalSpeed = verticalSpeed * damping - 9.81 * FIXED_STEP;
      predictedY += verticalSpeed * FIXED_STEP;
    }
    // The actual wall is a polygonal frustum: use its inscribed radius, not
    // the vertex radius. The sphere-to-slope clearance is R * sqrt(1 + k²).
    const apothem = Math.cos(Math.PI / bowl.segments);
    const slope = (bowl.topRadius - bowl.bottomRadius) / bowl.height * apothem;
    const sphereClearance = boundingRadius * Math.sqrt(1 + slope * slope) + 0.08;
    const inside = (x, y, z) => Math.hypot(x, z) + sphereClearance <= bowl.bottomRadius * apothem + slope * y;
    // Along free flight, radius - slope*y is convex in horizontal travel:
    // horizontal positions are linear; gravity makes y concave. Thus the
    // endpoints bound the entire approach, including the portion above the rim.
    // After release no correction forces or position changes are applied.
    const fits = scale => dice.every(body =>
      inside(body.position.x, body.position.y, body.position.z) &&
      inside(body.position.x + requested.x * scale * travel, predictedY,
        body.position.z + requested.z * scale * travel));
    let scale = 1;
    if (!fits(1)) {
      let low = 0, high = 1;
      for (let i = 0; i < 32; i++) { const mid = (low + high) / 2; if (fits(mid)) low = mid; else high = mid; }
      scale = low;
    }
    const launchVelocity = { x: requested.x * scale, y: requested.y, z: requested.z * scale };
    diagnostics.releaseVelocity = launchVelocity;
    diagnostics.flightRate = flightRateForLaunch(bowl, dice.map(body => body.position), launchVelocity, FIXED_STEP);
    const requestedSpin = new CANNON.Vec3(...['x', 'y', 'z'].map(axis => finiteClamp(angularVelocity?.[axis], 0, -25, 25)));
    const effort = Math.max(Math.hypot(requested.x, requested.z) / 12, -requested.y / 12, requestedSpin.length() / 21.6);
    const fade = Math.max(0, Math.min(1, (effort - 0.2) / 0.3));
    const openingMagnitude = bowl.openingSpin * (1 - fade * fade * (3 - 2 * fade));
    dice.forEach((body, index) => {
      body.type = CANNON.Body.DYNAMIC;
      body.updateMassProperties();
      body.wakeUp();
      body.velocity.set(launchVelocity.x, launchVelocity.y, launchVelocity.z);
      body.angularVelocity.copy(requestedSpin);
      if (openingMagnitude > 0) {
        const opening = body.quaternion.vmult(OPENING_AXES[index]);
        // The thumb and fingertips twist the three dice about different axes.
        opening.y += index === 1 ? -2.5 : 2.5;
        opening.normalize();
        opening.scale(openingMagnitude, opening);
        body.angularVelocity.vadd(opening, body.angularVelocity);
      }
      body.force.setZero(); body.torque.setZero();
      // Releasing changes only velocities, never the pose already shown in the hand.
      synchronizePose(body);
    });
    return true;
  }

  function roll({ strength = 0.3, direction = 0, height = bowl.holdHeight } = {}) {
    if (running || held) return false;
    grab({ position: { x: 0, y: height, z: 0 } });
    return release(launchForPower({ strength, direction }));
  }

  function resolve() {
    // Preserve die positions in the result: a cocked die is null, not removed.
    const values = dice.map(body => readTopFace(body.quaternion));
    // A die may come to rest beside the wall before its centre passes the
    // in-flight full-clearance threshold. It is outside the bowl nonetheless.
    dice.forEach((body, i) => { if (Math.hypot(body.position.x, body.position.z) > bowl.topRadius) recordEscape(i); });
    if (escaped) result = { kind: 'shonben', values, label: 'しょんべん', roleIndex: null };
    else if (values.some(value => value === null) || stable < STABLE_SECONDS) result = { kind: 'cocked', values, label: '判定できません', roleIndex: null };
    else result = { kind: 'valid', values, ...classifyDice(values) };
    running = false;
  }

  function step(seconds) {
    if (!running || !Number.isFinite(seconds) || seconds <= 0) return;
    accumulator += Math.min(seconds, 0.1);
    while (accumulator + Number.EPSILON >= FIXED_STEP && running) {
      const previousVertical = dice.map(body => body.velocity.y);
      world.step(FIXED_STEP);
      accumulator -= FIXED_STEP;
      elapsed += FIXED_STEP;
      dice.forEach((body, i) => {
        if (body.position.y + boundingRadius <= bowl.height &&
          Math.hypot(body.position.x, body.position.z) + boundingRadius <= bowl.topRadius) diagnostics.entered[i] = true;
        diagnostics.rotationTotal[i] += body.angularVelocity.length() * FIXED_STEP;
        if (previousVertical[i] < -0.6 && body.velocity.y > 0.6) diagnostics.rebounds++;
      });
      dice.forEach((body, i) => {
        if (Math.hypot(body.position.x, body.position.z) > bowl.topRadius + bowl.wallThickness + boundingRadius || body.position.y < -1) recordEscape(i);
      });
      // Judge the whole stable window against a fixed pose, not tiny movement
      // between adjacent frames. This tolerates solver contact jitter without
      // accepting slow continuous sliding/rotation or forcing a body to sleep.
      const poseStable = settleAnchors && dice.every((body, i) => {
        const anchor = settleAnchors[i];
        const q = body.quaternion, a = anchor.quaternion;
        const dot = Math.abs(q.x * a.x + q.y * a.y + q.z * a.z + q.w * a.w);
        return body.position.distanceSquared(anchor.position) <= 0.015 ** 2 && dot >= Math.cos(0.025 / 2);
      });
      if (poseStable) stable += FIXED_STEP;
      else {
        stable = 0;
        settleAnchors = dice.map(body => ({ position: body.position.clone(), quaternion: body.quaternion.clone() }));
      }
      if (elapsed > 0.75 && (stable >= STABLE_SECONDS || elapsed >= MAX_ROLL_SECONDS)) resolve();
    }
  }
  return {
    world, dice, bowl, roll, step, grab, moveHeld, release,
    getDiagnostics: () => ({ ...diagnostics, elapsed, stableSeconds: stable, entered: [...diagnostics.entered], rotationTotal: [...diagnostics.rotationTotal],
      exitEvents: diagnostics.exitEvents.map(event => ({ ...event, entered: [...event.entered] })) }),
    isHeld: () => held,
    getResult: () => result,
    dispose() { [...world.bodies].forEach(body => world.removeBody(body)); running = false; held = false; },
  };
}

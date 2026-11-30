import * as CANNON from 'cannon-es';

// Metres are scaled to the scene. Both renderer and collision geometry use these values.
export const BOWL = Object.freeze({
  bottomRadius: 2.1, topRadius: 2.8, height: 1, diceSize: 0.55,
  wallThickness: 0.18, segments: 48, tableY: -0.2,
});
export const FACE_VALUES = Object.freeze([1, 6, 2, 5, 3, 4]);
const NORMALS = [
  new CANNON.Vec3(1, 0, 0), new CANNON.Vec3(-1, 0, 0),
  new CANNON.Vec3(0, 1, 0), new CANNON.Vec3(0, -1, 0),
  new CANNON.Vec3(0, 0, 1), new CANNON.Vec3(0, 0, -1),
];
const FIXED_STEP = 1 / 120;
const MAX_ROLL_SECONDS = 14;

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
  let value = null;
  NORMALS.forEach((normal, i) => {
    const up = q.vmult(normal).y;
    if (up > best) { best = up; value = FACE_VALUES[i]; }
  });
  // A die resting on an edge or a bowl wall is not silently snapped to a face.
  return best >= 0.97 ? value : null;
}

function wallSegment(index) {
  const { bottomRadius: r0, topRadius: r1, height, wallThickness: thickness, segments } = BOWL;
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

export function createSimulation({ random = Math.random } = {}) {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0), allowSleep: true });
  world.solver.iterations = 20;
  world.solver.tolerance = 0.00001;
  const ceramic = new CANNON.Material('ceramic');
  const ivory = new CANNON.Material('dice');
  const wood = new CANNON.Material('table');
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, ceramic, { friction: 0.32, restitution: 0.36 }));
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, ivory, { friction: 0.28, restitution: 0.3 }));
  world.addContactMaterial(new CANNON.ContactMaterial(ivory, wood, { friction: 0.48, restitution: 0.2 }));

  const table = new CANNON.Body({ mass: 0, material: wood, shape: new CANNON.Plane() });
  table.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  table.position.y = BOWL.tableY;
  world.addBody(table);
  const bottom = new CANNON.Body({ mass: 0, material: ceramic });
  bottom.addShape(new CANNON.Cylinder(BOWL.bottomRadius + 0.03, BOWL.bottomRadius + 0.03, 0.12, BOWL.segments));
  bottom.position.y = -0.06;
  world.addBody(bottom);
  const walls = new CANNON.Body({ mass: 0, material: ceramic });
  for (let i = 0; i < BOWL.segments; i++) {
    const { shape, offset } = wallSegment(i);
    walls.addShape(shape, offset);
  }
  world.addBody(walls);

  const half = BOWL.diceSize / 2;
  const dice = Array.from({ length: 3 }, (_, i) => {
    const body = new CANNON.Body({
      mass: 0.02, material: ivory,
      shape: new CANNON.Box(new CANNON.Vec3(half, half, half)),
      linearDamping: 0.12, angularDamping: 0.16,
      allowSleep: true, sleepSpeedLimit: 0.09, sleepTimeLimit: 0.65,
    });
    body.position.set((i - 1) * 0.8, half, 0);
    body.sleep();
    world.addBody(body);
    return body;
  });
  let running = false;
  let held = false;
  let elapsed = 0;
  let accumulator = 0;
  let result = null;
  let escaped = false;
  let stable = 0;
  let heldPosition = { x: 0, y: 2.4, z: 0 };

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
      x: finiteClamp(position?.x, heldPosition.x, -5, 5),
      y: finiteClamp(position?.y, heldPosition.y, 1.55, 4.5),
      z: finiteClamp(position?.z, heldPosition.z, -5, 5),
    };
    dice.forEach((body, i) => {
      // A one-metre separation exceeds the cube diagonal in every orientation.
      body.position.set(heldPosition.x + i - 1, heldPosition.y, heldPosition.z);
      synchronizePose(body);
    });
    return true;
  }

  function grab({ position = { x: 0, y: 2.4, z: 0 } } = {}) {
    if (running || held) return false;
    held = true;
    result = null;
    elapsed = 0; accumulator = 0; stable = 0; escaped = false;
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
    dice.forEach(body => {
      body.type = CANNON.Body.DYNAMIC;
      body.updateMassProperties();
      body.wakeUp();
      body.velocity.set(...['x', 'y', 'z'].map(axis => finiteClamp(velocity?.[axis], 0, -12, 12)));
      body.angularVelocity.set(...['x', 'y', 'z'].map(axis => finiteClamp(angularVelocity?.[axis], 0, -25, 25)));
      body.force.setZero(); body.torque.setZero();
      // Releasing changes only velocities, never the pose already shown in the hand.
      synchronizePose(body);
    });
    return true;
  }

  function roll({ strength = 0.3, direction = 0 } = {}) {
    if (running || held) return false;
    const power = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0.3;
    const angle = Number.isFinite(direction) ? direction : 0;
    running = true; elapsed = 0; accumulator = 0; result = null; escaped = false; stable = 0;
    dice.forEach((body, i) => {
      body.wakeUp();
      // More than a full diagonal apart: random orientations cannot begin interpenetrating.
      body.position.set((i - 1) * 1, 1.55 + i * 0.15, 1.05 + (random() - 0.5) * 0.12);
      randomOrientation(body);
      const speed = 0.8 + power * power * 10;
      body.velocity.set(Math.sin(angle) * speed + (random() - 0.5) * 0.4, 0.5 + power * 2, -Math.cos(angle) * speed);
      body.angularVelocity.set((random() - 0.5) * 22, (random() - 0.5) * 22, (random() - 0.5) * 22);
      body.force.setZero(); body.torque.setZero();
      synchronizePose(body);
    });
    return true;
  }

  function resolve() {
    // Preserve die positions in the result: a cocked die is null, not removed.
    const values = dice.map(body => readTopFace(body.quaternion));
    // A die may come to rest beside the wall before its centre passes the
    // in-flight full-clearance threshold. It is outside the bowl nonetheless.
    escaped ||= dice.some(body => Math.hypot(body.position.x, body.position.z) > BOWL.topRadius);
    if (escaped) result = { kind: 'shonben', values, label: 'しょんべん', roleIndex: null };
    else if (values.some(value => value === null) || stable < 0.5) result = { kind: 'cocked', values, label: '判定できません', roleIndex: null };
    else result = { kind: 'valid', values, ...classifyDice(values) };
    running = false;
  }

  function step(seconds) {
    if (!running || !Number.isFinite(seconds) || seconds <= 0) return;
    accumulator += Math.min(seconds, 0.1);
    while (accumulator + Number.EPSILON >= FIXED_STEP && running) {
      world.step(FIXED_STEP);
      accumulator -= FIXED_STEP;
      elapsed += FIXED_STEP;
      for (const body of dice) {
        if (Math.hypot(body.position.x, body.position.z) > BOWL.topRadius + BOWL.wallThickness + half || body.position.y < -1) escaped = true;
      }
      const resting = dice.every(body => body.velocity.lengthSquared() < 0.0081 && body.angularVelocity.lengthSquared() < 0.0081);
      stable = resting ? stable + FIXED_STEP : 0;
      if (elapsed > 0.75 && (stable >= 0.7 || elapsed >= MAX_ROLL_SECONDS)) resolve();
    }
  }
  return {
    world, dice, roll, step, grab, moveHeld, release,
    isHeld: () => held,
    getResult: () => result,
    dispose() { [...world.bodies].forEach(body => world.removeBody(body)); running = false; held = false; },
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSceneFraming, createCameraDirector } from '../src/camera.js';

const bowl = { topRadius: 2.8, wallThickness: 0.18, height: 1, diceSize: 0.55 };
function setup(aspect = 370 / 315) {
  const camera = new THREE.OrthographicCamera(-4.2 * aspect, 4.2 * aspect, 4.2, -4.2, 0.1, 60);
  camera.position.set(0, 9, 7);
  camera.lookAt(0, 0.15, 0);
  const dice = [-0.8, 0, 0.8].map(x => ({ position: new THREE.Vector3(x, 0.275, 0) }));
  return { camera, dice, fit: createSceneFraming(camera, bowl, dice) };
}
function assertVisible(camera, points) {
  camera.updateMatrixWorld(true);
  for (const point of points) {
    const ndc = point.clone().project(camera);
    assert.ok(Math.abs(ndc.x) < 0.9, `x clipped: ${ndc.x}`);
    assert.ok(Math.abs(ndc.y) < 0.9, `y clipped: ${ndc.y}`);
    assert.ok(ndc.z > -1 && ndc.z < 1, `depth clipped: ${ndc.z}`);
  }
}
function corners(dice) {
  const points = [];
  const radius = bowl.topRadius + bowl.wallThickness + 0.04;
  for (const x of [-radius, radius]) for (const y of [-0.2, 1.04]) for (const z of [-radius, radius]) {
    points.push(new THREE.Vector3(x, y, z));
  }
  const half = Math.sqrt(3) * bowl.diceSize / 2;
  for (const die of dice) for (const x of [-half, half]) for (const y of [-half, half]) for (const z of [-half, half]) {
    points.push(die.position.clone().add(new THREE.Vector3(x, y, z)));
  }
  return points;
}

test('normal roll retains original framing', () => {
  const { camera, fit } = setup();
  const position = camera.position.clone();
  fit(1);
  assert.equal(camera.zoom, 1);
  assert.ok(camera.position.distanceTo(position) < 1e-10);
});

test('all spilled dice and the bowl remain visible, even during smooth tracking', () => {
  for (const aspect of [0.8, 370 / 315, 1.7]) {
    const { camera, dice, fit } = setup(aspect);
    fit(1);
    dice[0].position.set(-18, 0.275, -24);
    dice[1].position.set(28, 0.275, -30);
    dice[2].position.set(20, 4, 26);
    fit(0.12);
    assertVisible(camera, corners(dice));
    assert.ok(camera.zoom < 0.35);
    for (let i = 0; i < 100; i++) fit(0.12);
    assertVisible(camera, corners(dice));
    assert.notEqual(camera.position.x, 0);
  }
});

test('next throw smoothly restores original view without clipping', () => {
  const { camera, dice, fit } = setup();
  dice[0].position.set(30, 0.275, 30);
  fit(1);
  dice.forEach((die, i) => die.position.set((i - 1) * 0.8, 0.275, 0));
  for (let i = 0; i < 180; i++) {
    fit(0.12);
    assertVisible(camera, corners(dice));
  }
  assert.ok(Math.abs(camera.zoom - 1) < 1e-8);
  assert.ok(camera.position.distanceTo(new THREE.Vector3(0, 9, 7)) < 1e-8);
});

function diceCorners(dice) {
  const half = Math.sqrt(3) * bowl.diceSize / 2;
  return dice.flatMap(die => [-half, half].flatMap(x => [-half, half].flatMap(y => [-half, half].map(z => die.position.clone().add(new THREE.Vector3(x, y, z))))));
}

test('valid result cuts straight overhead and enlarges without moving any dice', () => {
  const { camera, dice } = setup(370 / 341);
  dice.forEach((die, i) => { die.quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, i, 0)); });
  const director = createCameraDirector(camera, bowl, dice);
  const original = dice.map(die => die.position.toArray());
  const orientations = dice.map(die => die.quaternion.toArray());
  const beforeZoom = camera.zoom;
  director.showResult('valid');
  assert.equal(camera.zoom, beforeZoom, 'magnification starts at the prior zoom');
  assert.deepEqual(camera.position.toArray(), [0, 12, 0], 'cut immediately to the fixed bowl-centred position');
  assert.ok(camera.getWorldDirection(new THREE.Vector3()).distanceTo(new THREE.Vector3(0, -1, 0)) < 1e-12);
  assert.equal(director.isAnimating(), true);
  director.update(1 / 60);
  assert.ok(camera.zoom < 3.3, 'zoom progresses rather than jumping to its maximum');
  for (let i = 0; i < 40; i++) { director.update(1 / 60); assertVisible(camera, diceCorners(dice)); }
  assert.equal(director.isAnimating(), false);
  assert.ok(camera.zoom > 2, 'all three normal dice are enlarged at least twice');
  assert.ok(camera.getWorldDirection(new THREE.Vector3()).y < -0.99, 'camera sees actual top faces');
  assert.deepEqual(dice.map(die => die.position.toArray()), original, 'camera leaves the physical positions untouched');
  assert.deepEqual(dice.map(die => die.quaternion.toArray()), orientations, 'camera leaves the physical top faces untouched');
});

test('every result uses the same exact overhead pose from the cut through zoom and resize', () => {
  const { camera, dice } = setup(370 / 341);
  const director = createCameraDirector(camera, bowl, dice);
  let fixedRotation;
  for (const side of [-1, 1]) {
    director.reset();
    dice.forEach((die, i) => die.position.set(side * (1.1 + i * 0.4), 0.275 + i * 0.2, side * (0.6 + i * 0.35)));
    director.showResult('valid');
    fixedRotation ??= camera.quaternion.toArray();
    let previousZoom = camera.zoom;
    for (let frame = 0; frame < 45; frame++) {
      assert.deepEqual(camera.position.toArray(), [0, 12, 0]);
      assert.deepEqual(camera.quaternion.toArray(), fixedRotation);
      assert.deepEqual(camera.up.toArray(), [0, 0, -1]);
      assert.ok(camera.getWorldDirection(new THREE.Vector3()).distanceTo(new THREE.Vector3(0, -1, 0)) < 1e-12);
      assertVisible(camera, diceCorners(dice));
      assert.ok(camera.zoom >= previousZoom, 'only monotonic magnification occurs after the cut');
      previousZoom = camera.zoom;
      director.update(1 / 60);
    }
    assert.ok(camera.zoom > 1, 'off-centre results still enlarge when space permits');
    camera.left = -4.2 * 0.6; camera.right = 4.2 * 0.6;
    director.resize();
    assert.deepEqual(camera.position.toArray(), [0, 12, 0]);
    assert.deepEqual(camera.quaternion.toArray(), fixedRotation);
    assertVisible(camera, diceCorners(dice));
    director.update(0, true);
    assert.deepEqual(camera.position.toArray(), [0, 12, 0]);
    assert.deepEqual(camera.quaternion.toArray(), fixedRotation);
    assertVisible(camera, diceCorners(dice));
    camera.left = -4.2 * 370 / 341; camera.right = 4.2 * 370 / 341;
  }
});

test('result framing keeps all three dice visible in compact and wide viewports', () => {
  for (const aspect of [0.65, 370 / 341, 1.8]) {
    const { camera, dice } = setup(aspect);
    dice[0].position.set(-2, 0.275, -1.5);
    dice[1].position.set(1.8, 0.275, 1.5);
    const director = createCameraDirector(camera, bowl, dice);
    director.showResult('valid'); director.update(0, true);
    assertVisible(camera, diceCorners(dice));
    assert.equal(director.isAnimating(), false, 'reduced motion arrives without tweening');
    camera.left = -4.2 * 0.6; camera.right = 4.2 * 0.6;
    director.resize();
    assertVisible(camera, diceCorners(dice));
  }
});

test('invalid results retain context and interaction reset restores a fixed camera', () => {
  for (const kind of ['shonben', 'cocked']) {
    const { camera, dice } = setup();
    const director = createCameraDirector(camera, bowl, dice);
    director.showResult('valid'); director.update(0, true);
    dice[0].position.set(10, 0.275, 12);
    director.showResult(kind);
    assertVisible(camera, corners(dice));
    assert.ok(camera.zoom < 1, 'invalid result preserves the outside die and bowl');
    director.reset();
    assert.equal(camera.zoom, 1);
    assert.ok(camera.position.distanceTo(new THREE.Vector3(0, 9, 7)) < 1e-10);
    assert.equal(director.isAnimating(), false);
  }
});

test('20 cm held dice and the bowl fit before the fixed input projection is captured', () => {
  const { camera, dice } = setup(370 / 341);
  const physicalBowl = { ...bowl, bottomRadius: 2.3, height: 85 / (15 / 0.55) };
  const director = createCameraDirector(camera, physicalBowl, dice);
  const height = 200 / (15 / 0.55);
  director.prepareHold(height);
  const fixedPosition = camera.position.clone(), fixedZoom = camera.zoom;
  for (const x of [-1.6, 1.6]) for (const z of [-1.6, 1.6]) {
    dice.forEach(die => die.position.set(x, height, z));
    assertVisible(camera, diceCorners(dice));
  }
  director.update(1 / 60);
  assert.equal(camera.zoom, fixedZoom);
  assert.deepEqual(camera.position.toArray(), fixedPosition.toArray(), 'held camera cannot produce a false swipe');
});

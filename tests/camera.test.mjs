import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSceneFraming } from '../src/camera.js';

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

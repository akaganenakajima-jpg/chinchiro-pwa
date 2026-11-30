import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseVelocity } from '../src/gesture.js';

test('holding still and releasing drops with no artificial launch velocity', () => {
  assert.deepEqual(releaseVelocity([{ time: 0, x: 2, z: 3 }, { time: 100, x: 2, z: 3 }], 100), { x: 0, y: 0, z: 0 });
  assert.deepEqual(releaseVelocity([{ time: 0, x: 0, z: 0 }, { time: 50, x: 3, z: 4 }], 200), { x: 0, y: 0, z: 0 });
});
test('recent world-space swipe supplies the actual release direction and speed', () => {
  const velocity = releaseVelocity([{ time: 0, x: 0, z: 0 }, { time: 100, x: 0.6, z: -0.8 }], 100);
  assert.ok(Math.abs(velocity.x - 6) < 1e-10);
  assert.ok(Math.abs(velocity.z + 8) < 1e-10);
  assert.equal(velocity.y, 0);
});
test('extreme swipes are capped and insufficient or invalid samples are zero', () => {
  const velocity = releaseVelocity([{ time: 0, x: 0, z: 0 }, { time: 20, x: 300, z: -300 }], 20);
  assert.ok(Math.abs(Math.hypot(velocity.x, velocity.z) - 40) < 1e-10);
  assert.deepEqual(releaseVelocity([{ time: 0, x: 0, z: 0 }], 0), { x: 0, y: 0, z: 0 });
  assert.deepEqual(releaseVelocity([{ time: 0, x: NaN, z: 0 }, { time: 20, x: 1, z: 1 }], 20), { x: 0, y: 0, z: 0 });
});

import * as THREE from 'three';
import { createHandProjector } from '../src/gesture.js';
test('a held hand uses a fixed projection and cannot move because the camera moved', () => {
  const camera = new THREE.OrthographicCamera(-4.2,4.2,4.2,-4.2,0.1,60);
  camera.position.set(0,9,7); camera.lookAt(0,.15,0); camera.updateMatrixWorld(true);
  const project = createHandProjector(camera,{left:16,top:92,width:370,height:384});
  const before = project({clientX:260,clientY:270});
  camera.zoom=.5; camera.position.x=3; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
  const after = project({clientX:260,clientY:270});
  assert.deepEqual(after,before);
  assert.equal(after.y,4.8);
  assert.deepEqual(releaseVelocity([{...before,time:0},{...after,time:100}],100),{x:0,y:0,z:0});
});


test('hand projection uses the higher release plane', () => {
  const camera = new THREE.OrthographicCamera(-4.2,4.2,4.2,-4.2,.1,60);
  camera.position.set(0,12,5); camera.lookAt(0,.15,0); camera.updateMatrixWorld(true);
  const p = createHandProjector(camera,{left:0,top:0,width:402,height:384},4.8)({clientX:201,clientY:192});
  assert.equal(p.y,4.8);
  assert.ok(Math.hypot(p.x,p.z)<0.1,'centre grip should aim at the bowl centre');
});

import { releaseSpin } from '../src/gesture.js';
test('swipe spin follows the hand and stays zero for a quiet drop',()=>{
  assert.deepEqual(releaseSpin({x:0,y:0,z:0}),{x:0,y:0,z:0});
  const spin=releaseSpin({x:4,y:0,z:-3});
  assert(spin.x<0 && spin.z<0);
  assert(Math.hypot(spin.x,spin.y,spin.z)<=25);
});

import { throwVelocity } from '../src/gesture.js';
test('ordinary swipes are gentle while deliberate fast flicks can escape',()=>{
  const ordinary=throwVelocity({x:3,y:0,z:0});
  assert(ordinary.x>0 && ordinary.x<0.6);
  assert(Math.abs(ordinary.y)<0.1);
  const fast=throwVelocity({x:24,y:0,z:-18});
  assert(Math.abs(Math.hypot(fast.x,fast.z)-12)<1e-10);
  assert(Math.abs(fast.x/fast.z+4/3)<1e-10);
  assert.equal(fast.y,-10);
  assert.deepEqual(throwVelocity({x:0,y:0,z:0}),{x:0,y:0,z:0});
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { launchForPower, throwVelocity, releaseSpin } from '../src/launch.js';

test('a reachable fast swipe reproduces the maximum button launch and direction', () => {
  for (const direction of [-Math.PI / 3, 0, Math.PI / 3]) {
    const button = launchForPower({ strength: 1, direction });
    const swipe = throwVelocity({ x: Math.sin(direction) * 14, y: 0, z: -Math.cos(direction) * 14 });
    for (const axis of ['x', 'y', 'z']) assert(Math.abs(swipe[axis] - button.velocity[axis]) < 1e-10);
    assert.deepEqual(releaseSpin(swipe), button.angularVelocity);
  }
});

test('a quiet release remains gravity only, gentle swipes remain gentle', () => {
  assert.deepEqual(throwVelocity({x:0,y:0,z:0}), {x:0,y:0,z:0});
  assert.deepEqual(launchForPower({strength:0,direction:0}).velocity, {x:0,y:0,z:0});
  const slow = throwVelocity({x:3,y:0,z:0});
  assert(slow.x > 0 && slow.x < 0.6);
  assert(Math.abs(slow.y) < 0.12);
  const fast = throwVelocity({x:140,y:0,z:0});
  assert.equal(fast.x,12);
  assert.equal(fast.y,-12);
  assert.equal(Math.hypot(...Object.values(releaseSpin(fast))), 21.6);
});

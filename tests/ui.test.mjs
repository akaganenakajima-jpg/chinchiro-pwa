import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import * as THREE from 'three';
import { BOWL } from '../src/physics.js';
import { MM_PER_UNIT } from '../src/dimensions.js';

const root = new URL('../', import.meta.url);
test('game is self-contained and provides a non-WebGL fallback', async () => {
  const html = await readFile(new URL('dice.html', root), 'utf8');
  assert.match(html, /id="scene-error"/);
  assert.match(html, /href="\.\/index\.html"/);
  assert.match(html, /src="\.\/assets\/dice\.bundle\.js"/);
  assert.doesNotMatch(html, /(?:src|href)="https?:/);
});

test('throw controls and result are usable without a pointer', async () => {
  const html = await readFile(new URL('dice.html', root), 'utf8');
  for (const id of ['strength', 'direction']) assert.match(html, new RegExp(`for="${id}"`));
  assert.match(html, /<button[^>]*id="throw"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);
});

test('drop height has three labelled keyboard choices with 12.5 cm selected', async () => {
  const html = await readFile(new URL('dice.html', root), 'utf8');
  assert.match(html, /<fieldset[^>]*id="height-controls"/);
  assert.match(html, /<legend[^>]*>内底からの高さ<\/legend>/);
  for (const height of [100, 125, 150]) {
    assert.match(html, new RegExp(`<input[^>]*type="radio"[^>]*name="drop-height"[^>]*value="${height}"`));
    assert.match(html, new RegExp(`for="height-${height}"`));
  }
  assert.match(html, /value="125"[^>]*checked/);
});

async function loadUi(height) {
  const elements = new Map();
  const makeElement = () => ({
    disabled: false, value: '35', textContent: '', dataset: {}, style: {},
    children: [{}, {}, {}], handlers: {},
    classList: { add() {}, remove() {} },
    addEventListener(name, callback) { this.handlers[name] = callback; },
    setAttribute() {}, setPointerCapture() {}, hasPointerCapture: () => false,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 370, height: 380 }),
  });
  const element = id => { if (!elements.has(id)) elements.set(id, makeElement()); return elements.get(id); };
  const launches = [], holds = [], projections = [], timers = [];
  const context = {
    THREE, BOWL, MM_PER_UNIT, performance: { now: () => 1000 },
    matchMedia: () => ({ matches: false }),
    document: {
      getElementById: element,
      querySelector: selector => selector.includes(':checked') ? { value: String(height) } : element('result-card'),
      body: makeElement(), addEventListener() {},
    },
    window: { addEventListener() {} },
    setTimeout: callback => { timers.push(callback); return timers.length; },
    clearTimeout() {},
    createSceneFraming: () => () => {},
    createHandProjector: (_camera, _rect, y) => { projections.push(y); return () => new THREE.Vector3(0, y, 0); },
    simulationStub: { dice: [], isHeld: () => false, roll: options => { launches.push(options); return false; }, grab: options => { holds.push(options); return true; }, moveHeld: () => false },
  };
  const source = (await readFile(new URL('src/dice.js', root), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/updateControls\(\);\s*init\(\);\s*$/, '');
  runInNewContext(`${source}\nsimulation = simulationStub; camera = new THREE.OrthographicCamera(-4.2,4.2,4.2,-4.2,.1,60); globalThis.actions = { throwDice, bindGestures, makeBowl, finish, setAudio: value => { diceAudio = value; } }; scene = new THREE.Scene(); globalThis.testScene = scene;`, context);
  return { context, element, launches, holds, projections, timers };
}

test('touch and button launches use the same chosen physical height', async () => {
  for (const millimetres of [100, 125, 150]) {
    const ui = await loadUi(millimetres);
    ui.context.actions.throwDice();
    assert.equal(ui.launches[0].height, millimetres / MM_PER_UNIT);
    ui.context.actions.bindGestures();
    ui.element('scene').handlers.pointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
    ui.timers[0]();
    assert.equal(ui.holds[0].position.y, millimetres / MM_PER_UNIT);
    assert.equal(ui.projections[0], millimetres / MM_PER_UNIT);
    assert.equal(ui.element('height-controls').disabled, true, 'height must remain fixed while holding');
  }
});

test('black bowl rendering respects physical outer dimensions and touches the table', async () => {
  const ui = await loadUi(125);
  ui.context.actions.makeBowl();
  let lowest = Infinity, highest = -Infinity, widest = 0;
  ui.context.testScene.updateMatrixWorld(true);
  for (const mesh of ui.context.testScene.children) {
    const positions = mesh.geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const point = new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld);
      lowest = Math.min(lowest, point.y); highest = Math.max(highest, point.y);
      widest = Math.max(widest, Math.hypot(point.x, point.z));
    }
  }
  assert.ok(Math.abs(lowest - BOWL.tableY) < 1e-6, 'bowl base rests on the tabletop');
  assert.ok(highest <= BOWL.height + 1e-6, 'rim must not add hidden height');
  assert.ok(widest <= BOWL.topRadius + BOWL.wallThickness + 1e-6, 'rim must fit the stated outside diameter');
  const color = ui.context.testScene.children[0].material.color;
  assert.ok(Math.max(color.r, color.g, color.b) < 0.03, 'glaze remains black under lighting');
});

test('touch release also unlocks audio on browsers that activate only at pointerup', async () => {
  const ui = await loadUi(125);
  let unlocks = 0;
  ui.context.actions.setAudio({ unlock: () => { unlocks++; } });
  ui.context.actions.bindGestures();
  const event = { isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} };
  ui.element('scene').handlers.pointerdown(event);
  ui.element('scene').handlers.pointerup(event);
  assert.equal(unlocks, 2, 'Both start and end of a touch offer a synchronous unlock');
});

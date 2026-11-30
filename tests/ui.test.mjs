import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import * as THREE from 'three';
import { BOWL } from '../src/physics.js';
import { MM_PER_UNIT, DIMENSIONS_MM } from '../src/dimensions.js';
import { releaseSpin, releaseVelocity, throwVelocity } from '../src/gesture.js';

const root = new URL('../', import.meta.url);
test('game and preview only offer live sound and listening controls', async () => {
  for (const path of ['dice.html','preview/dice.html']) {
    const html=await readFile(new URL(path,root),'utf8');
    assert.match(html,/id="sound-test"/);
    assert.doesNotMatch(html,/id="save-audio"|投球音を保存|音の確認と保存|WAVで保存/);
  }
});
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

test('both game pages show a fixed release height and expose only strength and direction sliders', async () => {
  for (const page of ['dice.html','preview/dice.html']) {
    const html=await readFile(new URL(page,root),'utf8');
    assert.match(html, /id="release-height"/);
    assert.deepEqual([...html.matchAll(/<input id="([^"]+)" type="range"/g)].map(m=>m[1]), ['strength','direction']);
    assert.doesNotMatch(html,/height-picker|drop-height|height-controls/);
  }
});

async function loadUi() {
  const elements = new Map();
  const makeElement = () => ({
    disabled: false, value: '35', textContent: '', dataset: {}, style: {},
    children: [{}, {}, {}], handlers: {},
    classList: { add() {}, remove() {} },
    addEventListener(name, callback) { this.handlers[name] = callback; },
    setAttribute(name, value) { this[name] = value; }, setPointerCapture() {}, hasPointerCapture: () => false,
    replaceChildren(...children) { this.children = children; },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 370, height: 380 }),
  });
  const element = id => { if (!elements.has(id)) elements.set(id, makeElement()); return elements.get(id); };
  const launches = [], holds = [], projections = [], timers = [], frames = new Map(), docHandlers = {}, windowHandlers = {};
  let frameNumber = 0;
  const director = { active: false, mode: 'overview', updates: 0,
    isAnimating() { return this.active; }, reset() { this.active = false; this.mode = 'overview'; },
    prepareHold() { this.active = false; this.mode = 'holding'; },
    showResult(kind) { this.mode = kind; this.active = kind === 'valid'; },
    update(_delta, immediate) { this.updates++; if (immediate) this.active = false; return this.active; }, resize() { this.active = false; } };
  const media = { matches: false, addEventListener(_event, handler) { this.onchange = handler; } };
  const context = {
    THREE, BOWL, MM_PER_UNIT, DIMENSIONS_MM, performance: { now: () => 1000 },
    matchMedia: () => media,
    document: {
      getElementById: element,
      querySelector: () => element('result-card'),
      body: makeElement(), hidden: false, createElement: makeElement,
      addEventListener(name, callback) { docHandlers[name] = callback; },
    },
    window: { addEventListener(name, callback) { windowHandlers[name] = callback; } },
    setTimeout: callback => { timers.push(callback); return timers.length; },
    clearTimeout() {},
    requestAnimationFrame: callback => { frames.set(++frameNumber, callback); return frameNumber; },
    cancelAnimationFrame: id => frames.delete(id),
    createSceneFraming: () => () => {},
    createCameraDirector: () => director,
    releaseSpin, releaseVelocity, throwVelocity,
    createHandProjector: (_camera, _rect, y) => { projections.push(y); return () => new THREE.Vector3(0, y, 0); },
    simulationStub: { dice: [], isHeld: () => false, roll: options => { launches.push(options); return false; }, grab: options => { holds.push(options); return true; }, moveHeld: () => false },
  };
  const source = (await readFile(new URL('src/dice.js', root), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '')
    .replace(/updateControls\(\);\s*init\(\);\s*$/, '');
  runInNewContext(`${source}\nsimulation = simulationStub; camera = new THREE.OrthographicCamera(-4.2,4.2,4.2,-4.2,.1,60); cameraDirector = createCameraDirector(); renderer = {render(){},setSize(){}}; globalThis.actions = { throwDice, bindGestures, makeBowl, finish, frame, beginRolling, resize, setAudio: value => { diceAudio = value; } }; scene = new THREE.Scene(); globalThis.testScene = scene;`, context);
  return { context, element, launches, holds, projections, timers, frames, docHandlers, windowHandlers, director, media };
}

test('button, long press, drag and release keep the fixed physical height', async () => {
  const ui=await loadUi();
  const fixedHeight=DIMENSIONS_MM.holdHeight / MM_PER_UNIT;
  assert.equal(ui.element('release-height').textContent, `${DIMENSIONS_MM.holdHeight / 10} cm`);
  ui.context.actions.throwDice();
  assert.equal(ui.launches[0].height,fixedHeight);
  ui.context.actions.bindGestures();
  const pointer={isPrimary:true,button:0,pointerId:1,clientX:100,clientY:100,preventDefault(){}};
  ui.element('scene').handlers.pointerdown(pointer);
  ui.timers[0]();
  assert.equal(ui.holds[0].position.y,fixedHeight);
  assert.equal(ui.projections[0],fixedHeight);
  const moved=[];
  ui.context.simulationStub.isHeld=()=>true;
  ui.context.simulationStub.moveHeld=({position})=>{moved.push(position);return false;};
  ui.context.simulationStub.release=()=>true;
  ui.element('scene').handlers.pointermove({...pointer,clientX:140});
  ui.element('scene').handlers.pointerup({...pointer,clientX:175});
  assert.deepEqual(moved.map(p=>p.y),[fixedHeight,fixedHeight]);
});

test('a stopped player cannot throw using the button or a long press; an aborted pickup releases its reservation', async () => {
  const ui = await loadUi();
  let allowed = false, cancelled = 0, attempts = 0;
  ui.context.linked = {
    reserveThrow:() => { attempts++; return allowed; },
    cancelThrow:() => { cancelled++; },
  };
  runInNewContext('roundUi = linked', ui.context);
  ui.context.actions.bindGestures();
  const surface = ui.element('scene');
  const pointer = {isPrimary:true,button:0,pointerId:1,clientX:170,clientY:110,preventDefault(){}};
  ui.context.actions.throwDice();
  surface.handlers.pointerdown(pointer);
  assert.equal(attempts,2);
  assert.equal(ui.launches.length,0);
  assert.equal(ui.timers.length,0);
  allowed = true;
  surface.handlers.pointerdown(pointer);
  surface.handlers.pointercancel(pointer);
  ui.timers[0]();
  assert.equal(cancelled,1);
  assert.equal(ui.holds.length,0);
  ui.context.actions.throwDice();
  assert.equal(ui.launches.length,1);
  assert.equal(cancelled,2,'a physical launch that was declined releases its reservation');
});

test('the game locks page magnification while leaving single-finger controls available', async () => {
  const html = await readFile(new URL('dice.html',root),'utf8');
  const css = await readFile(new URL('dice.css',root),'utf8');
  const viewport = html.match(/name="viewport" content="([^"]+)"/)[1];
  for (const flag of ['initial-scale=1','minimum-scale=1','maximum-scale=1','viewport-fit=cover']) {
    assert.ok(viewport.includes(flag),flag);
  }
  assert.match(css,/html\s*,\s*body\s*\{[^}]*touch-action:\s*pan-x\s+pan-y/);
  const docHandlers={};
  runInNewContext(await readFile(new URL('pwa.js',root),'utf8'),{
    document:{addEventListener:(name,callback)=>{docHandlers[name]=callback;}},navigator:{}
  });
  for (const type of ['gesturestart','gesturechange','dblclick','touchmove']) {
    let cancelled=false;
    docHandlers[type]({touches:[{},{}],cancelable:true,preventDefault(){cancelled=true;}});
    assert.ok(cancelled,type);
  }
  docHandlers.touchmove({touches:[{}],cancelable:true,preventDefault(){assert.fail('single-finger scrolling or range control was cancelled');}});
});

test('result camera animates after physics stops and resumes after hidden/page cache', async () => {
  const ui = await loadUi();
  ui.context.actions.finish({ kind: 'valid', values: [1, 1, 2], label: '2の目', roleIndex: 7 });
  assert.equal(ui.director.active, true);
  ui.context.actions.frame(1000);
  assert.ok(ui.director.updates > 0);
  assert.ok(ui.frames.size > 0, 'camera continues after rolling ends');
  ui.context.document.hidden = true; ui.docHandlers.visibilitychange();
  assert.equal(ui.frames.size, 0);
  ui.context.document.hidden = false; ui.docHandlers.visibilitychange();
  assert.equal(ui.frames.size, 1, 'hidden-result camera resumes once');
  ui.windowHandlers.pagehide(); assert.equal(ui.frames.size, 0);
  ui.windowHandlers.pageshow(); assert.equal(ui.frames.size, 1);
  ui.media.matches = true; ui.media.onchange();
  assert.equal(ui.director.active, false, 'reduced motion finishes without a tween');
});

test('next throw, completed hold, resize, and invalid results exit the result zoom safely', async () => {
  const ui = await loadUi();
  ui.director.showResult('valid');
  ui.context.actions.beginRolling();
  assert.equal(ui.director.active, false);
  assert.equal(ui.director.mode, 'overview');
  ui.context.actions.finish({ kind: 'cocked', values: [null, 1, 2] });
  assert.equal(ui.director.mode, 'cocked');
  ui.context.actions.finish({ kind: 'valid', values: [1, 1, 2], label: '2の目', roleIndex: 7 });
  ui.context.actions.resize(); assert.equal(ui.director.active, false);
  ui.context.actions.bindGestures();
  ui.element('scene').handlers.pointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  ui.timers[0]();
  assert.equal(ui.director.mode, 'holding');
  assert.equal(ui.projections[0], BOWL.holdHeight);
});

test('cancelling, resizing, or hiding a held result starts a safe drop without a stuck camera', async () => {
  for (const trigger of ['pointercancel', 'resize', 'visibilitychange']) {
    const ui = await loadUi();
    let held = false;
    const releases = [];
    const grab = ui.context.simulationStub.grab;
    ui.context.simulationStub.grab = options => { held = true; return grab(options); };
    ui.context.simulationStub.isHeld = () => held;
    ui.context.simulationStub.release = options => { releases.push(options); held = false; return true; };
    ui.context.actions.bindGestures();
    ui.element('scene').handlers.pointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
    ui.timers[0]();
    if (trigger === 'pointercancel') ui.element('scene').handlers.pointercancel({ pointerId: 1 });
    else if (trigger === 'resize') ui.context.actions.resize();
    else { ui.context.document.hidden = true; ui.docHandlers.visibilitychange(); }
    assert.equal(releases.length, 1);
    assert.equal(JSON.stringify(releases[0].velocity), JSON.stringify({ x: 0, y: 0, z: 0 }));
    assert.equal(ui.director.mode, 'overview');
    assert.equal(ui.frames.size, trigger === 'visibilitychange' ? 0 : 1);
  }
});

test('cancelling before long-press completion leaves the result camera intact', async () => {
  const ui = await loadUi();
  ui.director.showResult('valid');
  ui.context.actions.bindGestures();
  ui.element('scene').handlers.pointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} });
  ui.element('scene').handlers.pointercancel({ pointerId: 1 });
  ui.timers[0]();
  assert.equal(ui.holds.length, 0);
  assert.equal(ui.director.mode, 'valid');
  assert.equal(ui.director.active, true);
});

test('black bowl rendering respects physical outer dimensions and touches the table', async () => {
  const ui = await loadUi();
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
  const ui = await loadUi();
  let unlocks = 0;
  ui.context.actions.setAudio({ isMuted:()=>false, unlock: async () => { unlocks++;return true; } });
  ui.context.actions.bindGestures();
  const event = { isPrimary: true, button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault() {} };
  ui.element('scene').handlers.pointerdown(event);
  ui.element('scene').handlers.pointerup(event);
  assert.equal(unlocks, 2, 'Both start and end of a touch offer a synchronous unlock');
});

test('sound controls distinguish preparation, mute and a running audio context', async () => {
  const ui=await loadUi();
  for(const file of ['dice.html','preview/dice.html']){
    const html=await readFile(new URL(file,root),'utf8');
    assert.match(html,/id="sound-toggle"[^>]*aria-pressed="false"[^>]*>音をオン/);
    assert.match(html,/id="sound-test"/);
    assert.match(html,/id="audio-status"[^>]*role="status"/);
  }
  const store=new Map();ui.context.localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)};
  let state='waiting',muted=false,listener,unlocks=0,tests=0,resumes=0;
  function changed(next){state=next;listener(next);}
  ui.context.createDiceAudio=(_sim,options)=>{
    listener=options.onStateChange;
    return {
      getPlaybackState:()=>state,isMuted:()=>muted,
      setMuted(value){muted=value;changed(value?'muted':'waiting');},
      async unlock(){unlocks++;changed('ready');return true;},
      async preview(){tests++;changed('ready');return true;},
      syncClock(){resumes++;}
    };
  };
  const start=()=>runInNewContext('initializeSound()',ui.context);
  start();
  const toggle=ui.element('sound-toggle'),trial=ui.element('sound-test'),status=ui.element('audio-status');
  assert.equal(toggle['aria-pressed'],'false');
  await toggle.handlers.click();
  assert.equal(unlocks,1);assert.equal(tests,0);assert.equal(toggle['aria-pressed'],'true');
  changed('waiting');
  assert.equal(toggle['aria-pressed'],'false');assert.match(toggle.textContent,/再開/);
  ui.context.document.hidden=false;ui.docHandlers.visibilitychange();ui.windowHandlers.pageshow();
  assert.ok(resumes>0,'a visible idle page also reconnects existing audio');
  await toggle.handlers.click();assert.equal(toggle['aria-pressed'],'true');
  await toggle.handlers.click();assert.equal(muted,true);assert.equal(toggle['aria-pressed'],'false');
  state='waiting';muted=false;start();
  assert.equal(muted,true,'an explicit mute survives startup');
  const unlocksBeforeMutedThrow=unlocks;
  ui.context.actions.throwDice();
  assert.equal(unlocks,unlocksBeforeMutedThrow,'a muted throw cannot reactivate audio');
  assert.match(trial.textContent,/オン/);
  await trial.handlers.click();
  assert.equal(muted,false);assert.equal(tests,1);assert.match(status.textContent,/器.*サイコロ/);
  changed('unavailable');assert.ok(toggle.disabled);assert.ok(trial.disabled);
});

test('a failed audio activation leaves the game playable and offers another tap', async () => {
  const ui=await loadUi();
  ui.context.actions.setAudio({getPlaybackState:()=>'waiting',isMuted:()=>false,unlock:async()=>false});
  await ui.element('sound-toggle').handlers.click();
  assert.match(ui.element('audio-status').textContent,/再試行/);
  ui.context.actions.throwDice();
  assert.equal(ui.launches.length,1);
});

test('a failed sample is reported even if the context says ready; the test waits during a throw', async () => {
  const ui=await loadUi();
  let previews=0;
  ui.context.actions.setAudio({
    getPlaybackState:()=>'ready',isMuted:()=>false,preview:async()=>{previews++;return false;},
    begin(){},end(){},canExport:()=>false
  });
  const trial=ui.element('sound-test'),status=ui.element('audio-status');
  await trial.handlers.click();
  assert.match(status.textContent,/再試行/);
  ui.context.actions.beginRolling();
  assert.ok(trial.disabled);assert.match(status.textContent,/投球|止ま/);
  await trial.handlers.click();assert.equal(previews,1);
  ui.context.actions.finish({ kind:'valid',values:[1,1,2],label:'2の目' });
  assert.equal(trial.disabled,false);
});

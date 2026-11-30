import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BOWL, FACE_VALUES, createSimulation } from './physics.js';
import { createSceneFraming } from './camera.js';
import { releaseVelocity, createHandProjector, releaseSpin, throwVelocity } from './gesture.js';
import { advanceSimulation } from './timing.js';
import { MAX_SWIPE_SPEED } from './launch.js';

const $ = id => document.getElementById(id);
const button = $('throw');
const strength = $('strength');
const direction = $('direction');
const resultCard = document.querySelector('.result-card');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let simulation;
let renderer;
let running = false;
let frameId = 0;
let lastTime = 0;
let throwCount = 0;
let scene;
let camera;
let fitCamera;
let diceMeshes = [];
let landingMarker;
const resources = [];
let activePointer = null;
let holdTimer = 0;
let pointerPosition = null;
let gestureSamples = [];
let projectHand = null;
const marker = $('hand-marker');

function updateControls() {
  const power = Number(strength.value);
  const powerLabel = power < 25 ? 'そっと' : power < 60 ? 'ふつう' : power < 85 ? '強め' : '思いきり';
  $('strength-label').value = powerLabel;
  strength.setAttribute('aria-valuetext', powerLabel);
  const angle = Number(direction.value);
  const directionLabel = angle === 0 ? 'まっすぐ' : `${angle < 0 ? '左' : '右'} ${Math.abs(angle)}°`;
  $('direction-label').value = directionLabel;
  direction.setAttribute('aria-valuetext', directionLabel);
}

function makeFace(value) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf5';
  ctx.fillRect(0, 0, 256, 256);
  const positions = {
    1: [[0, 0]],
    2: [[-1, -1], [1, 1]],
    3: [[-1, -1], [0, 0], [1, 1]],
    4: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
    5: [[-1, -1], [-1, 1], [0, 0], [1, -1], [1, 1]],
    6: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 0], [1, 1]],
  };
  for (const [x, y] of positions[value]) {
    const px = 128 + x * 62;
    const py = 128 + y * 62;
    const radius = value === 1 ? 32 : 22;
    const fill = ctx.createRadialGradient(px - 4, py - 4, 2, px, py, radius);
    fill.addColorStop(0, value === 1 ? '#b64936' : '#35433c');
    fill.addColorStop(1, value === 1 ? '#8d231c' : '#111d17');
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.3, metalness: 0 });
  resources.push(texture, material);
  return material;
}

function makeBowl() {
  const { bottomRadius: bottom, topRadius: top, height, wallThickness = 0.18 } = BOWL;
  // The inner profile is the same straight slope used by the collision sectors.
  const profile = [
    new THREE.Vector2(0, -0.12),
    new THREE.Vector2(bottom + wallThickness, -0.12),
    new THREE.Vector2(top + wallThickness, height - 0.02),
    new THREE.Vector2(top + wallThickness * 0.85, height + 0.04),
    new THREE.Vector2(top + wallThickness * 0.2, height + 0.04),
    new THREE.Vector2(top, height),
    new THREE.Vector2(bottom, 0),
    new THREE.Vector2(0, 0),
  ];
  const geometry = new THREE.LatheGeometry(profile, BOWL.segments || 48);
  const material = new THREE.MeshStandardMaterial({ color: 0xf5eee0, roughness: 0.24, metalness: 0, side: THREE.DoubleSide });
  const bowl = new THREE.Mesh(geometry, material);
  bowl.castShadow = true;
  bowl.receiveShadow = true;
  scene.add(bowl);
  resources.push(geometry, material);
  const rimGeometry = new THREE.TorusGeometry(top + wallThickness * 0.5, 0.035, 8, 96);
  const rimMaterial = new THREE.MeshStandardMaterial({ color: 0x406759, roughness: 0.35 });
  const rim = new THREE.Mesh(rimGeometry, rimMaterial);
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = height + 0.04;
  scene.add(rim);
  resources.push(rimGeometry, rimMaterial);
  const circleGeometry = new THREE.TorusGeometry(bottom * 0.91, 0.013, 6, 80);
  const circle = new THREE.Mesh(circleGeometry, rimMaterial);
  circle.rotation.x = -Math.PI / 2;
  circle.position.y = 0.009;
  scene.add(circle);
  resources.push(circleGeometry);
}

function syncMeshes() {
  simulation.dice.forEach((body, i) => {
    diceMeshes[i].position.copy(body.position);
    diceMeshes[i].quaternion.copy(body.quaternion);
  });
}

function resize() {
  if (!renderer || !camera) return;
  if (simulation?.isHeld()) endGesture(true);
  const bounds = $('scene').getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const aspect = bounds.width / bounds.height;
  const size = 4.2;
  camera.left = -size * aspect;
  camera.right = size * aspect;
  camera.top = size;
  camera.bottom = -size;
  fitCamera?.(1);
  camera.updateProjectionMatrix();
  renderer.setSize(bounds.width, bounds.height, false);
  renderer.render(scene, camera);
}

function finish(result) {
  running = false;
  document.body.classList.remove('rolling');
  strength.disabled = direction.disabled = false;
  button.disabled = false;
  $('throw-label').textContent = 'もう一度振る';
  $('phase').textContent = result.kind === 'valid' ? '出目が決まりました' : '振り直せます';
  resultCard.dataset.kind = result.kind;
  const shown = Array.from({ length: 3 }, (_, i) => result.values[i] ?? '—');
  $('faces').replaceChildren(...shown.map(value => {
    const el = document.createElement('span');
    el.textContent = String(value);
    return el;
  }));
  $('faces').setAttribute('aria-label', `出目 ${shown.join('、')}`);
  if (result.kind === 'shonben') {
    $('result-title').textContent = 'しょんべん';
    $('result-detail').textContent = 'サイコロが器の外へ。もう一度どうぞ。';
    $('scene-hint').textContent = '器からこぼれました。';
  } else if (result.kind === 'cocked') {
    $('result-title').textContent = '振り直し';
    $('result-detail').textContent = '上の面を確定できませんでした。';
    $('scene-hint').textContent = '斜め・重なりなどで判定できません。';
  } else {
    $('result-title').textContent = result.label;
    $('result-detail').textContent = result.roleIndex === 0 ? 'ピンゾロ！ 割り勘では完全無料。' : '割り勘ページでこの役を入力できます。';
    $('scene-hint').textContent = '止まった面が、そのまま結果に。';
  }
  $('scene').setAttribute('aria-label', `3つのサイコロの結果：${$('result-title').textContent}。${shown.join('、')}`);
}

function frame(now) {
  frameId = 0;
  if (!running || document.hidden) return;
  const delta = lastTime ? (now - lastTime) / 1000 : 1 / 60;
  lastTime = now;
  advanceSimulation(simulation, delta);
  syncMeshes();
  fitCamera(reduceMotion.matches ? 1 : 0.12);
  renderer.render(scene, camera);
  const result = simulation.getResult();
  if (result) finish(result);
  else frameId = requestAnimationFrame(frame);
}

function beginRolling() {
  running = true;
  lastTime = 0;
  throwCount += 1;
  button.disabled = strength.disabled = direction.disabled = true;
  document.body.classList.add('rolling');
  $('throw-label').textContent = 'ころがっています…';
  $('phase').textContent = 'サイコロが止まるまで…';
  $('throw-count').textContent = `${throwCount}投目`;
  $('result-title').textContent = 'ころがっています';
  $('result-detail').textContent = '止まるまでお待ちください。';
  $('scene-hint').textContent = 'ころがり方を見守って。';
  $('scene').setAttribute('aria-label', '3つのサイコロがころがっています。止まるまでお待ちください。');
  delete resultCard.dataset.kind;
  [...$('faces').children].forEach(el => { el.textContent = '·'; });
  $('faces').setAttribute('aria-label', '出目を判定中');
  syncMeshes();
  frameId = requestAnimationFrame(frame);
}

function throwDice() {
  if (running || !simulation || simulation.isHeld()) return;
  if (!simulation.roll({ strength: Number(strength.value) / 100, direction: Number(direction.value) * Math.PI / 180 })) return;
  beginRolling();
}

function positionUnderPointer(event) {
  return projectHand?.(event) ?? null;
}

function recordPosition(position, time) {
  gestureSamples.push({ x: position.x, z: position.z, time });
  gestureSamples = gestureSamples.filter(sample => sample.time >= time - 160);
}

function paintHand(position) {
  const rect = $('scene').getBoundingClientRect();
  const ndc = position.clone().project(camera);
  marker.style.left = `${(ndc.x + 1) * rect.width / 2}px`;
  marker.style.top = `${(1 - ndc.y) * rect.height / 2}px`;
  const radius = Math.hypot(position.x, position.z);
  const height = radius <= BOWL.bottomRadius ? 0 : radius <= BOWL.topRadius
    ? (radius - BOWL.bottomRadius) / (BOWL.topRadius - BOWL.bottomRadius) * BOWL.height
    : BOWL.tableY;
  landingMarker.position.set(position.x, height + 0.035, position.z);
  landingMarker.visible = true;
}

function moveHand(event, record = true) {
  const position = positionUnderPointer(event);
  if (!position || !simulation.moveHeld({ position })) return;
  const actualPosition = new THREE.Vector3().copy(simulation.dice[1].position);
  // Position stays above the bowl; finger velocity independently controls the throw.
  // Sliding against the position boundary must not erase a deliberate flick.
  if (record) recordPosition(position, performance.now());
  const swipe = releaseVelocity(gestureSamples, performance.now());
  const power = Math.min(1, Math.hypot(swipe.x, swipe.z) / MAX_SWIPE_SPEED);
  $('scene-hint').textContent = power > 0.95 ? '勢い：最大' : power > 0.6 ? '勢い：強め' : power > 0.2 ? '勢い：ふつう' : '手を止めて離すと、真下へ。';
  syncMeshes();
  // Keep the view still while held: the finger is positioning the hand, not the camera.
  paintHand(actualPosition);
  renderer.render(scene, camera);
}

function endGesture(cancelled = false) {
  clearTimeout(holdTimer);
  holdTimer = 0;
  const pointerId = activePointer;
  activePointer = null;
  marker.hidden = true;
  if (landingMarker) landingMarker.visible = false;
  marker.classList.remove('held', 'pending');
  document.body.classList.remove('holding');
  if (pointerId !== null && $('scene').hasPointerCapture(pointerId)) $('scene').releasePointerCapture(pointerId);
  if (!simulation?.isHeld()) return;
  const velocity = cancelled ? { x: 0, y: 0, z: 0 } : throwVelocity(releaseVelocity(gestureSamples, performance.now()));
  if (simulation.release({ velocity, angularVelocity: releaseSpin(velocity) })) beginRolling();
  gestureSamples = [];
}

function bindGestures() {
  const surface = $('scene');
  surface.addEventListener('contextmenu', event => event.preventDefault());
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || activePointer !== null || running) return;
    event.preventDefault();
    activePointer = event.pointerId;
    pointerPosition = { clientX: event.clientX, clientY: event.clientY };
    surface.setPointerCapture(event.pointerId);
    const rect = surface.getBoundingClientRect();
    marker.style.left = `${event.clientX - rect.left}px`;
    marker.style.top = `${event.clientY - rect.top}px`;
    marker.hidden = false;
    marker.classList.add('pending');
    holdTimer = setTimeout(() => {
      if (activePointer === null || running) return;
      camera.position.set(0, 12, 5);
      camera.zoom = 1;
      camera.lookAt(0, 0.15, 0);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
      fitCamera = createSceneFraming(camera, BOWL, simulation.dice);
      projectHand = createHandProjector(camera, surface.getBoundingClientRect(), BOWL.holdHeight);
      const position = positionUnderPointer(pointerPosition);
      if (!position || !simulation.grab({ position })) { endGesture(true); return; }
      gestureSamples = [];
      recordPosition(position, performance.now());
      marker.classList.add('held');
      marker.classList.remove('pending');
      document.body.classList.add('holding');
      button.disabled = strength.disabled = direction.disabled = true;
      $('phase').textContent = 'つかんでいます';
      $('scene-hint').textContent = '押したまま手を動かして、離す。';
      $('result-title').textContent = '器の中で位置を調整';
      $('result-detail').textContent = '黄色の輪が落下位置の目安。止めて離すと真下へ。';
      delete resultCard.dataset.kind;
      [...$('faces').children].forEach(el => { el.textContent = '—'; });
      $('faces').setAttribute('aria-label', 'サイコロをつかんでいます');
      surface.setAttribute('aria-label', 'つかんだサイコロの位置を動かしています。離すと落下します。');
      moveHand(pointerPosition, false);
    }, 220);
  });
  surface.addEventListener('pointermove', event => {
    if (event.pointerId !== activePointer) return;
    event.preventDefault();
    pointerPosition = { clientX: event.clientX, clientY: event.clientY };
    if (simulation.isHeld()) moveHand(pointerPosition);
  });
  surface.addEventListener('pointerup', event => {
    if (event.pointerId !== activePointer) return;
    event.preventDefault();
    if (simulation.isHeld()) moveHand(event);
    endGesture(false);
  });
  surface.addEventListener('pointercancel', event => {
    if (event.pointerId === activePointer) endGesture(true);
  });
  surface.addEventListener('lostpointercapture', event => {
    if (event.pointerId === activePointer) endGesture(true);
  });
}

function init() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.25));
    renderer.setClearColor(0x284c3c);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    $('scene').append(renderer.domElement);
    scene = new THREE.Scene();
    camera = new THREE.OrthographicCamera(-4.2, 4.2, 4.2, -4.2, 0.1, 60);
    camera.position.set(0, 12, 5);
    camera.lookAt(0, 0.15, 0);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x35523c, 2.5));
    const light = new THREE.DirectionalLight(0xfff4dc, 3);
    light.position.set(-3, 8, 4);
    light.castShadow = true;
    light.shadow.mapSize.set(512, 512);
    Object.assign(light.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 0.5, far: 25 });
    light.shadow.normalBias = 0.025;
    light.shadow.bias = -0.0001;
    scene.add(light);
    const tableGeometry = new THREE.PlaneGeometry(100, 100);
    const tableMaterial = new THREE.MeshStandardMaterial({ color: 0x315441, roughness: 0.92 });
    const table = new THREE.Mesh(tableGeometry, tableMaterial);
    table.rotation.x = -Math.PI / 2;
    table.position.y = BOWL.tableY ?? -0.2;
    table.receiveShadow = true;
    scene.add(table);
    resources.push(tableGeometry, tableMaterial);
    makeBowl();
    const landingGeometry = new THREE.RingGeometry(0.25, 0.32, 48);
    const landingMaterial = new THREE.MeshBasicMaterial({color:0xffcb58,side:THREE.DoubleSide,depthTest:false,transparent:true,opacity:0.9});
    landingMarker = new THREE.Mesh(landingGeometry, landingMaterial);
    landingMarker.rotation.x = -Math.PI / 2;
    landingMarker.renderOrder = 2;
    landingMarker.visible = false;
    scene.add(landingMarker);
    resources.push(landingGeometry, landingMaterial);
    simulation = createSimulation();
    fitCamera = createSceneFraming(camera, BOWL, simulation.dice);
    const dieGeometry = new RoundedBoxGeometry(BOWL.diceSize, BOWL.diceSize, BOWL.diceSize, 2, 0.025);
    const materials = FACE_VALUES.map(makeFace);
    resources.push(dieGeometry);
    diceMeshes = simulation.dice.map(() => {
      const mesh = new THREE.Mesh(dieGeometry, materials);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    });
    syncMeshes();
    resize();
    button.disabled = false;
    $('throw-label').textContent = 'サイコロを振る';
    button.addEventListener('click', throwDice);
    bindGestures();
    new ResizeObserver(resize).observe($('scene'));
    renderer.domElement.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      cancelAnimationFrame(frameId);
      running = false;
      button.disabled = true;
      $('scene-error').hidden = false;
    });
  } catch (error) {
    console.error('3D scene initialization failed', error);
    $('scene-error').hidden = false;
    $('phase').textContent = '3D表示を利用できません';
    $('throw-label').textContent = '3D表示を利用できません';
    button.disabled = true;
    renderer?.dispose();
  }
}

strength.addEventListener('input', updateControls);
direction.addEventListener('input', updateControls);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) endGesture(true);
  cancelAnimationFrame(frameId);
  frameId = 0;
  lastTime = 0;
  if (!document.hidden && running) frameId = requestAnimationFrame(frame);
});
window.addEventListener('pagehide', () => {
  endGesture(true);
  cancelAnimationFrame(frameId);
  frameId = 0;
});
window.addEventListener('pageshow', () => {
  if (running && !frameId && !document.hidden) {
    lastTime = 0;
    frameId = requestAnimationFrame(frame);
  }
});
updateControls();
init();

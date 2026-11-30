import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BOWL, FACE_VALUES, createSimulation } from './physics.js';
import { createCameraDirector } from './camera.js';
import { releaseVelocity, createHandProjector, releaseSpin, throwVelocity } from './gesture.js';
import { advanceSimulation } from './timing.js';
import { MAX_SWIPE_SPEED } from './launch.js';
import { DIMENSIONS_MM } from './dimensions.js';
import { createDiceAudio } from './dice-audio.js';
import { createRoundUi } from './round-ui.js';

const $ = id => document.getElementById(id);
const button = $('throw');
const strength = $('strength');
const direction = $('direction');
const resultCard = document.querySelector('.result-card');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let simulation;
let diceAudio;
let hadReadyAudio = false;
let soundAttempt = 0;
let renderer;
let running = false;
let roundUi;
let frameId = 0;
let lastTime = 0;
let throwCount = 0;
let scene;
let camera;
let cameraDirector;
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
  ctx.fillStyle = '#fdfdfc';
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
  const { bottomRadius: bottom, topRadius: top, height, wallThickness, tableY } = BOWL;
  const outer = top + wallThickness;
  // Inner floor is y=0; the underside rests on tableY, including bottom thickness.
  // The lip stays inside the physical outside diameter and overall height.
  const profile = [
    new THREE.Vector2(0, tableY),
    new THREE.Vector2(bottom + wallThickness, tableY),
    new THREE.Vector2(outer, height - wallThickness * 0.25),
    new THREE.Vector2(outer - wallThickness * 0.12, height),
    new THREE.Vector2(top, height),
    new THREE.Vector2(bottom, 0),
    new THREE.Vector2(0, 0),
  ];
  const geometry = new THREE.LatheGeometry(profile, BOWL.segments || 48);
  const material = new THREE.MeshPhysicalMaterial({ color: 0x191b1c, roughness: 0.3, metalness: 0,
    clearcoat: 0.8, clearcoatRoughness: 0.24, side: THREE.DoubleSide });
  const bowl = new THREE.Mesh(geometry, material);
  bowl.castShadow = true;
  bowl.receiveShadow = true;
  scene.add(bowl);
  resources.push(geometry, material);
  const lipRadius = wallThickness * 0.18;
  const rimGeometry = new THREE.TorusGeometry(outer - wallThickness * 0.5, lipRadius, 8, 96);
  const rimMaterial = new THREE.MeshPhysicalMaterial({ color: 0x303335, roughness: 0.25, metalness: 0,
    clearcoat: 0.9, clearcoatRoughness: 0.2 });
  const rim = new THREE.Mesh(rimGeometry, rimMaterial);
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = height - lipRadius;
  scene.add(rim);
  resources.push(rimGeometry, rimMaterial);
}

function makeTablecloth() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#a5a5a3';
  ctx.fillRect(0, 0, 256, 256);
  // Low-contrast weave is mipmapped so the cloth does not shimmer on small screens.
  for (let line = 0; line < 256; line += 4) {
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    ctx.fillRect(line, 0, 1, 256);
    ctx.fillStyle = 'rgba(0,0,0,0.025)';
    ctx.fillRect(0, line + 2, 256, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(40, 40);
  texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const geometry = new THREE.PlaneGeometry(100, 100);
  const material = new THREE.MeshStandardMaterial({ map: texture, roughness: 1, metalness: 0 });
  const table = new THREE.Mesh(geometry, material);
  table.rotation.x = -Math.PI / 2;
  table.position.y = BOWL.tableY;
  table.receiveShadow = true;
  scene.add(table);
  resources.push(texture, geometry, material);
}

function syncMeshes() {
  simulation.dice.forEach((body, i) => {
    diceMeshes[i].position.copy(body.position);
    diceMeshes[i].quaternion.copy(body.quaternion);
  });
}

function updateCameraStatus() {
  $('scene').dataset.cameraView = simulation?.isHeld() ? 'holding' : running ? 'rolling'
    : resultCard.dataset.kind === 'valid' ? 'result' : 'overview';
  $('scene').dataset.cameraMoving = String(cameraDirector?.isAnimating() || false);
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
  cameraDirector?.resize();
  updateCameraStatus();
  camera.updateProjectionMatrix();
  renderer.setSize(bounds.width, bounds.height, false);
  renderer.render(scene, camera);
}

function finish(result) {
  diceAudio?.end();
  running = false;
  if (diceAudio) showSoundState(diceAudio.getPlaybackState());
  cameraDirector?.showResult(result.kind);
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
    $('result-detail').textContent = result.roleIndex === 0 ? 'ピンゾロ！ 割り勘では完全無料。' : (roundUi ? '投球履歴から採用する役を変更できます。' : '割り勘ページでこの役を入力できます。');
    $('scene-hint').textContent = '止まった面が、そのまま結果に。';
  }
  $('scene').setAttribute('aria-label', `3つのサイコロの結果：${$('result-title').textContent}。${shown.join('、')}`);
  roundUi?.finishThrow(result);
}

function frame(now) {
  frameId = 0;
  if (document.hidden || (!running && !cameraDirector?.isAnimating())) return;
  const delta = lastTime ? (now - lastTime) / 1000 : 1 / 60;
  lastTime = now;
  if (running) {
    advanceSimulation(simulation, delta);
    syncMeshes();
    const result = simulation.getResult();
    if (result) finish(result);
  }
  cameraDirector.update(delta, reduceMotion.matches);
  updateCameraStatus();
  renderer.render(scene, camera);
  if (running || cameraDirector.isAnimating()) frameId = requestAnimationFrame(frame);
}

function beginRolling() {
  cancelAnimationFrame(frameId);
  frameId = 0;
  cameraDirector?.reset();
  cameraDirector?.update(0, true);
  diceAudio?.begin();
  running = true;
  if (diceAudio) showSoundState(diceAudio.getPlaybackState());
  lastTime = 0;
  throwCount += 1;
  if (roundUi) $('round-result-owner').hidden = true;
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
  updateCameraStatus();
  frameId = requestAnimationFrame(frame);
}

function throwDice() {
  if (running || !simulation || simulation.isHeld()) return;
  if (roundUi && !roundUi.reserveThrow()) return;
  requestSound();
  if (!simulation.roll({ strength: Number(strength.value) / 100, direction: Number(direction.value) * Math.PI / 180, height: BOWL.holdHeight })) {
    roundUi?.cancelThrow();
    return;
  }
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
  if (!simulation?.isHeld()) {
    if (pointerId !== null) roundUi?.cancelThrow();
    return;
  }
  const velocity = cancelled ? { x: 0, y: 0, z: 0 } : throwVelocity(releaseVelocity(gestureSamples, performance.now()));
  if (simulation.release({ velocity, angularVelocity: releaseSpin(velocity) })) beginRolling();
  else roundUi?.cancelThrow();
  gestureSamples = [];
}

function bindGestures() {
  const surface = $('scene');
  surface.addEventListener('contextmenu', event => event.preventDefault());
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || activePointer !== null || running) return;
    if (roundUi && !roundUi.reserveThrow()) return;
    requestSound();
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
      cancelAnimationFrame(frameId);
      frameId = 0;
      cameraDirector.prepareHold(BOWL.holdHeight);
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
      updateCameraStatus();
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
    requestSound(); // A touch may first grant audio playback when the finger lifts.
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
  if (window.location?.search && new URLSearchParams(window.location.search).get('mode') === 'split') {
    roundUi = createRoundUi({store: window.ChinchiroRounds, document, onChange() {
      if (simulation && !running && $('scene-error').hidden) button.disabled = !roundUi.canThrow();
    }});
    roundUi.start();
    window.addEventListener('storage', event => {
      if (!event.key || event.key === 'chinchiro' || event.key === 'chinchiro-rounds-v1') roundUi.refresh();
    });
    window.addEventListener('pageshow', () => roundUi.refresh());
  }
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.25));
    renderer.setClearColor(0xa5a5a3);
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
    scene.add(new THREE.HemisphereLight(0xf4f6f8, 0x777777, 1.9));
    const light = new THREE.DirectionalLight(0xffffff, 2.8);
    light.position.set(-3, 8, 4);
    light.castShadow = true;
    light.shadow.mapSize.set(512, 512);
    Object.assign(light.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 0.5, far: 25 });
    light.shadow.normalBias = 0.025;
    light.shadow.bias = -0.0001;
    light.shadow.radius = 3;
    scene.add(light);
    const edgeLight = new THREE.DirectionalLight(0xe8eef5, 1.4);
    edgeLight.position.set(4, 5, -4);
    scene.add(edgeLight);
    makeTablecloth();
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
    initializeSound();
    cameraDirector = createCameraDirector(camera, simulation.bowl || BOWL, simulation.dice);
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
    button.disabled = !!roundUi && !roundUi.canThrow();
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
      roundUi?.cancelThrow();
    });
  } catch (error) {
    console.error('3D scene initialization failed', error);
    $('scene-error').hidden = false;
    $('phase').textContent = '3D表示を利用できません';
    $('throw-label').textContent = '3D表示を利用できません';
    if (!diceAudio) showSoundState('unavailable');
    button.disabled = true;
    renderer?.dispose();
  }
}

strength.addEventListener('input', updateControls);
direction.addEventListener('input', updateControls);
reduceMotion.addEventListener?.('change', () => {
  if (reduceMotion.matches && cameraDirector?.isAnimating()) {
    cameraDirector.update(0, true);
    updateCameraStatus();
    renderer.render(scene, camera);
    if (!running) { cancelAnimationFrame(frameId); frameId = 0; }
  }
});
function initializeSound() {
  diceAudio = createDiceAudio(simulation, { onStateChange: showSoundState });
  try {
    if (localStorage.getItem('chinchiro-sound-muted') === 'true') diceAudio.setMuted(true);
  } catch { /* Sound controls still work when local storage is unavailable. */ }
  showSoundState(diceAudio.getPlaybackState());
}

function showSoundState(state) {
  const toggle = $('sound-toggle'), test = $('sound-test');
  if (state === 'ready') hadReadyAudio = true;
  const waitingLabel = hadReadyAudio ? '音を再開' : '音をオン';
  const labels = { ready: '音あり', muted: '音なし', waiting: waitingLabel, unavailable: '音声非対応' };
  const instructions = '器の音、サイコロ同士の音の順に試せます。';
  const messages = {
    ready: instructions,
    muted: '衝突音はオフです。',
    waiting: hadReadyAudio ? '音声が中断されました。「音を再開」をタップしてください。' : instructions,
    unavailable: 'このブラウザでは衝突音を再生できません。'
  };
  toggle.disabled = state === 'unavailable';
  test.disabled = toggle.disabled || running;
  toggle.setAttribute('aria-pressed', String(state === 'ready'));
  toggle.textContent = labels[state];
  test.textContent = state === 'muted' ? '音をオンにしてテスト' : '音をテスト';
  $('audio-status').textContent = running && !toggle.disabled
    ? 'サイコロが止まると音をテストできます。' : messages[state];
}

function setSoundMuted(muted) {
  diceAudio.setMuted(muted);
  try { localStorage.setItem('chinchiro-sound-muted', String(muted)); }
  catch { /* The preference still applies to this page. */ }
  showSoundState(diceAudio.getPlaybackState());
}

async function requestSound(test = false) {
  if (!diceAudio || diceAudio.isMuted()) return;
  const attempt = ++soundAttempt;
  // Start playback inside the original touch or click before the first await.
  const started = await (test ? diceAudio.preview() : diceAudio.unlock());
  if (attempt !== soundAttempt || diceAudio.isMuted() || (test && running)) return;
  if (test && started) {
    $('audio-status').textContent = '器の音、サイコロ同士の音の順に再生しました。聞こえないときは、端末の音量と出力先を確認してください。';
  } else if (test && !started && diceAudio.getPlaybackState() !== 'unavailable') {
    $('audio-status').textContent = 'テスト音を再生できませんでした。「音をテスト」をタップして再試行してください。';
  } else if (!started && diceAudio.getPlaybackState() === 'waiting') {
    $('audio-status').textContent = '音声を開始できませんでした。「音をテスト」で再試行できます。';
  }
}

$('sound-toggle').addEventListener('click', () => {
  if (!diceAudio) return;
  if (diceAudio.getPlaybackState() === 'ready') {
    ++soundAttempt;
    setSoundMuted(true);
    return;
  }
  if (diceAudio.isMuted()) setSoundMuted(false);
  return requestSound();
});
$('sound-test').addEventListener('click', () => {
  if (!diceAudio || running) return;
  if (diceAudio.isMuted()) setSoundMuted(false);
  return requestSound(true);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { endGesture(true); diceAudio?.pause(); }
  cancelAnimationFrame(frameId);
  frameId = 0;
  lastTime = 0;
  if (!document.hidden) {
    diceAudio?.syncClock();
    if (running || cameraDirector?.isAnimating()) frameId = requestAnimationFrame(frame);
  }
});
window.addEventListener('pagehide', () => {
  endGesture(true);
  diceAudio?.pause();
  cancelAnimationFrame(frameId);
  frameId = 0;
});
window.addEventListener('pageshow', () => {
  if (document.hidden) return;
  diceAudio?.syncClock();
  if ((running || cameraDirector?.isAnimating()) && !frameId) {
    lastTime = 0;
    frameId = requestAnimationFrame(frame);
  }
});
$('release-height').textContent = `${DIMENSIONS_MM.holdHeight / 10} cm`;
updateControls();
init();

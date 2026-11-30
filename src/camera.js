import * as THREE from 'three';

// Fit projected bounds, not world-space radius: off-centre spills can travel in any direction.
export function createSceneFraming(camera, bowl, dice) {
  const base = camera.position.clone();
  const inverseRotation = camera.quaternion.clone().invert();
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
  const back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion);
  const pad = 0.88;
  let centerX = 0;
  let centerY = 0;
  const projected = new THREE.Vector3();
  return (smoothing = 0.12) => {
    const halfWidth = (camera.right - camera.left) / 2;
    const halfHeight = (camera.top - camera.bottom) / 2;
    let minX = -halfWidth * pad, maxX = halfWidth * pad;
    let minY = -halfHeight * pad, maxY = halfHeight * pad;
    let minZ = -1, maxZ = -1;
    function include(x, y, z) {
      projected.set(x, y, z).sub(base).applyQuaternion(inverseRotation);
      minX = Math.min(minX, projected.x); maxX = Math.max(maxX, projected.x);
      minY = Math.min(minY, projected.y); maxY = Math.max(maxY, projected.y);
      minZ = Math.min(minZ, projected.z); maxZ = Math.max(maxZ, projected.z);
    }
    const radius = bowl.topRadius + bowl.wallThickness + 0.04;
    for (const x of [-radius, radius]) for (const y of [-0.2, bowl.height + 0.04]) for (const z of [-radius, radius]) include(x, y, z);
    // Bounding spheres cover all orientations without depending on render geometry details.
    const half = Math.sqrt(3) * bowl.diceSize / 2;
    for (const die of dice) for (const x of [-half, half]) for (const y of [-half, half]) for (const z of [-half, half]) {
      include(die.position.x + x, die.position.y + y, die.position.z + z);
    }
    const blend = Math.max(0, Math.min(1, smoothing));
    centerX += ((minX + maxX) / 2 - centerX) * blend;
    centerY += ((minY + maxY) / 2 - centerY) * blend;
    const extentX = Math.max(maxX - centerX, centerX - minX);
    const extentY = Math.max(maxY - centerY, centerY - minY);
    const fittingZoom = Math.min(1, halfWidth * pad / extentX, halfHeight * pad / extentY);
    // Expand immediately so a newly escaping die cannot be clipped during interpolation.
    camera.zoom = Math.min(fittingZoom, camera.zoom + (fittingZoom - camera.zoom) * blend);
    const depth = Math.max(0, maxZ + 1);
    camera.position.copy(base).addScaledVector(right, centerX).addScaledVector(up, centerY).addScaledVector(back, depth);
    camera.far = Math.max(60, depth - minZ + 2);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  };
}

// A settled result gets its own framing. Only the camera is changed: the dice
// retain the positions and quaternions that produced the displayed result.
export function createCameraDirector(camera, bowl, dice) {
  const homePosition = camera.position.clone();
  const homeRotation = camera.quaternion.clone();
  const homeUp = camera.up.clone();
  const homeFar = camera.far;
  let overview = createSceneFraming(camera, bowl, dice);
  let mode = 'overview', animating = false, elapsed = 0;
  let startZoom, targetZoom;
  const duration = 0.55;

  function updateMatrices() {
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  }

  function reset() {
    mode = 'overview'; animating = false; elapsed = 0;
    camera.position.copy(homePosition); camera.quaternion.copy(homeRotation); camera.up.copy(homeUp);
    camera.zoom = 1; camera.far = homeFar;
    updateMatrices();
    overview = createSceneFraming(camera, bowl, dice);
  }

  function measureResult() {
    // Cut to the same bowl-centred vertical shot for every result. The camera
    // never follows the dice: only orthographic magnification may animate.
    camera.position.set(0, 12, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);
    const half = Math.sqrt(3) * bowl.diceSize / 2;
    // Measure from the fixed optical axis, including each die's bounding sphere.
    // Off-centre results get less zoom so all three remain inside the frame.
    const extentX = Math.max(...dice.map(die => Math.abs(die.position.x) + half));
    const extentZ = Math.max(...dice.map(die => Math.abs(die.position.z) + half));
    targetZoom = Math.min(3.3,
      (camera.right - camera.left) * 0.44 / extentX,
      (camera.top - camera.bottom) * 0.44 / extentZ);
    startZoom = Math.min(camera.zoom, targetZoom);
    camera.zoom = startZoom;
    updateMatrices();
    elapsed = 0; animating = true;
  }

  function update(delta = 1 / 60, immediate = false) {
    if (mode === 'holding') return false;
    if (mode !== 'result') { overview(immediate ? 1 : 0.12); return false; }
    if (!animating && !immediate) return false;
    elapsed = immediate ? duration : Math.min(duration, elapsed + Math.max(0, Math.min(delta || 0, 0.1)));
    const progress = elapsed / duration;
    const eased = progress * progress * (3 - 2 * progress);
    camera.zoom = startZoom + (targetZoom - startZoom) * eased;
    updateMatrices();
    animating = progress < 1;
    return animating;
  }

  return {
    reset,
    prepareHold(height) {
      reset();
      // Frame the entire permitted hand region once, then freeze the camera.
      // Previously settled/spilled dice must not influence the next hand mapping.
      const radius = bowl.bottomRadius || bowl.topRadius;
      const envelope = [-radius, radius].flatMap(x => [-radius, radius].map(z => ({ position: new THREE.Vector3(x, height, z) })));
      createSceneFraming(camera, bowl, envelope)(1);
      mode = 'holding';
    },
    showResult(kind) {
      if (kind === 'valid' && dice.length) { mode = 'result'; measureResult(); }
      else { reset(); overview(1); }
    },
    update,
    resize() {
      if (mode === 'result') { measureResult(); update(0, true); }
      else overview(1);
    },
    isAnimating: () => animating,
  };
}

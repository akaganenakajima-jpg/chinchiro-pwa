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

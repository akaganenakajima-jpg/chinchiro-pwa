// The numerical scene retains a 0.55-unit die for stable rigid-body contacts.
export const MM_PER_UNIT = 15 / 0.55;
export const METRES_PER_UNIT = MM_PER_UNIT / 1000;
export const toSceneUnits = millimetres => millimetres / MM_PER_UNIT;
export const DIMENSIONS_MM = Object.freeze({
  diceSize: 15,
  bowlOuterDiameter: 175,
  bowlOuterHeight: 90,
  wallThickness: 5,
  bottomThickness: 5,
  minHoldHeight: 100,
  holdHeight: 150,
  maxHoldHeight: 200,
  holdHeightStep: 5,
});

import { WORLD_SCALE } from "./waves.js";

const S = WORLD_SCALE; // 1 world px = 0.1 Three.js units

export const MAP_HALF = 160.0; // 3200 x 3200 world px sea arena

export const PLAYER_SHIP_CFG = {
  id: "player",
  name: "海盗旗舰",
  voxUrl: "./assets/vox/ships/ship_player.vox",
  hp: 120,
  mass: 2.2,
  radius: 22 * S,
  vFull: 300 * S,
  vHalf: 165 * S,
  kAcc: 0.9,
  kDec: 0.55,
  kLat: 2.6,
  maxTurnRate: 1.75,
  gunsPerSide: 7,
  reloadTime: 3.0,
  damage: 8,
  vHoriz: 277.482 * S,
  vVert: 81.914 * S,
  foamScale: 1.0,
  yPivotOffset: 8,
};

export const ENEMY_SHIP_CFGS = {
  sloop: {
    id: "sloop",
    name: "单桅快船",
    voxUrl: "./assets/vox/ships/ship_enemy_sloop.vox",
    hp: 45,
    mass: 0.9,
    radius: 14 * S,
    vFull: 250 * S,
    vHalf: 140 * S,
    kAcc: 1.1,
    kDec: 0.7,
    kLat: 2.9,
    maxTurnRate: 2.2,
    gunsPerSide: 3,
    reloadTime: 3.4,
    damage: 5,
    vHoriz: 236.306 * S,
    vVert: 75.152 * S,
    aiAccuracy: 0.60,
    foamScale: 0.72,
    yPivotOffset: 6,
  },
  brig: {
    id: "brig",
    name: "双桅船",
    voxUrl: "./assets/vox/ships/ship_enemy_brig.vox",
    hp: 80,
    mass: 1.5,
    radius: 18 * S,
    vFull: 215 * S,
    vHalf: 120 * S,
    kAcc: 0.85,
    kDec: 0.55,
    kLat: 2.6,
    maxTurnRate: 1.6,
    gunsPerSide: 5,
    reloadTime: 3.8,
    damage: 7,
    vHoriz: 254.677 * S,
    vVert: 78.492 * S,
    aiAccuracy: 0.72,
    foamScale: 0.88,
    yPivotOffset: 7,
  },
  warship: {
    id: "warship",
    name: "三桅战舰",
    voxUrl: "./assets/vox/ships/ship_enemy_warship.vox",
    hp: 170,
    mass: 3.2,
    radius: 26 * S,
    vFull: 180 * S,
    vHalf: 100 * S,
    kAcc: 0.65,
    kDec: 0.4,
    kLat: 2.3,
    maxTurnRate: 1.15,
    gunsPerSide: 8,
    reloadTime: 4.2,
    damage: 9,
    vHoriz: 268.788 * S,
    vVert: 83.750 * S,
    aiAccuracy: 0.80,
    foamScale: 1.14,
    yPivotOffset: 9,
  },
};

export const WAVE_BATTLES = [
  { wave: 1, weather: "sunny", sloop: 2, brig: 0, warship: 0 },
  { wave: 2, weather: "sunny", sloop: 1, brig: 2, warship: 0 },
  { wave: 3, weather: "rain",  sloop: 0, brig: 2, warship: 1 },
  { wave: 4, weather: "storm", sloop: 2, brig: 2, warship: 1 },
];

export const WAVE_INTERMISSION_SEC = 5.0;
export const WAVE_HEAL_RATIO = 0.15;

export const CANNON_CFG = {
  gunsPerSide: 7,
  reloadTime: 3.0,
  fireInterval: 0.04,
  spreadDeg: 4.0,
  damage: 8,
  gravity: 155 * S,
  muzzleHeight: 10 * S,
  ballRadius: 2 * S,
  protectDist: 40 * S,
  vHoriz: 277.482 * S,
  vVert: 81.914 * S,
  maxFlightTime: 3.5,
  substeps: 6,
};

export const HARPOON_CFG = {
  range: 340 * S,              // 34.0 u
  speed: 760 * S,              // 76.0 u/s
  cdHit: 2.5,                  // s after releasing hooked target
  cdMiss: 1.5,                 // s after miss
  minLen: 75 * S,              // 7.5 u
  maxLen: 340 * S,             // 34.0 u
  reelSpeed: 135 * S,          // 13.5 u/s
  stiffness: 0.85,
  tensionNormDist: 45 * S,     // 4.5 u
  segments: 16,
  verletDamping: 0.96,
  whipBoost: 60 * S,           // 6.0 u/s^2
  reelTangentialBoost: 40 * S, // 4.0 u/s^2
  whipMaxSpeedMult: 1.35,
};

export const WEATHER_CONFIGS = {
  sunny: {
    id: "sunny",
    label: "晴天",
    ampScale: 1.00,
    speedScale: 1.00,
    blockScale: 1.00,
    ambientDark: 0.0,
    handlingMult: 1.00,
    aiDetectRadius: 1100 * S,
    rainCount: 0,
    lanternIntensity: 0.0,
    targetRate: 0.20,
  },
  rain: {
    id: "rain",
    label: "雨夜",
    ampScale: 1.28,
    speedScale: 1.22,
    blockScale: 1.15,
    ambientDark: 0.34,
    handlingMult: 0.95,
    aiDetectRadius: 850 * S,
    rainCount: 150,
    lanternIntensity: 0.85,
    targetRate: 0.30,
  },
  storm: {
    id: "storm",
    label: "雷暴",
    ampScale: 1.55,
    speedScale: 1.45,
    blockScale: 1.60,
    ambientDark: 0.44,
    handlingMult: 0.88,
    aiDetectRadius: 700 * S,
    rainCount: 240,
    lanternIntensity: 1.0,
    targetRate: 0.38,
  },
};

export const WIND_CFG = {
  tailwind: 1.00,
  beamReach: 1.10,
  headwind: 0.65,
};

export const BOUNDARY_CFG = {
  softMargin: 160 * S,
  pushMultiplier: 1.2,
  enemyTurnMargin: 200 * S, // 20.0 u (200 world px)
};

export const COLLISION_CFG = {
  speedThreshold: 60 * S,     // 6.0 u/s (60 world px/s)
  damageK: 3.2,
  energyDiv: 1000.0,
  draggedMult: 1.5,
  playerTakenMult: 0.5,
  pairCooldown: 0.6,
  restitution: 0.2,
};

export function evalWindFactor(cosAngle) {
  const c = Math.max(-1, Math.min(1, cosAngle));
  if (c >= 0) {
    return WIND_CFG.beamReach + (WIND_CFG.tailwind - WIND_CFG.beamReach) * (c * c);
  } else {
    const u = -c;
    return WIND_CFG.beamReach + (WIND_CFG.headwind - WIND_CFG.beamReach) * (u * u);
  }
}

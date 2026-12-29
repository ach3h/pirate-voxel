import { WORLD_SCALE } from "./waves.js";

const S = WORLD_SCALE; // 1 world px = 0.1 Three.js units

// R3: expanded sea arena 3200 x 3200 world px
export const MAP_HALF = 160.0;

export const PLAYER_SHIP_CFG = {
  hp: 120,
  mass: 2.2,
  radius: 22 * S,        // 2.2 u
  vFull: 300 * S,        // 30.0 u/s
  vHalf: 165 * S,        // 16.5 u/s
  kAcc: 0.9,             // 1/s
  kDec: 0.55,            // 1/s
  kLat: 2.6,             // 1/s
  maxTurnRate: 1.75,     // rad/s
};

export const CANNON_CFG = {
  gunsPerSide: 7,
  reloadTime: 3.0,          // s
  fireInterval: 0.04,       // s between adjacent guns
  spreadDeg: 4.0,           // +/- 4 deg
  damage: 8,
  gravity: 155 * S,         // 15.5 u/s^2
  muzzleHeight: 10 * S,     // 1.0 u above waterline
  ballRadius: 2 * S,        // 0.2 u
  protectDist: 40 * S,      // 4.0 u (40 world px)
  vHoriz: 277.482 * S,      // 27.7482 u/s
  vVert: 81.914 * S,        // 8.1914 u/s
  maxFlightTime: 3.5,       // s
  substeps: 6,              // per-frame substeps for wave blocking
};

export const WEATHER_CONFIGS = {
  sunny: {
    id: "sunny",
    label: "晴天",
    ampScale: 1.00,
    speedScale: 1.00,
    blockScale: 1.00,   // calibrated -> ~20% blocking rate
    ambientDark: 0.0,
    targetRate: 0.20,
  },
  rain: {
    id: "rain",
    label: "雨夜",
    ampScale: 1.28,
    speedScale: 1.22,
    blockScale: 1.15,   // calibrated -> ~30% blocking rate
    ambientDark: 0.34,
    targetRate: 0.30,
  },
  storm: {
    id: "storm",
    label: "雷暴",
    ampScale: 1.55,
    speedScale: 1.45,
    blockScale: 1.60,   // calibrated -> ~38% blocking rate
    ambientDark: 0.44,
    targetRate: 0.38,
  },
};

export const WIND_CFG = {
  tailwind: 1.00,
  beamReach: 1.10,
  headwind: 0.65,
};

export const BOUNDARY_CFG = {
  softMargin: 160 * S,   // 16.0 u (160 world px)
  pushMultiplier: 1.2,   // max push = 1.2x full-sail thrust
  enemyTurnMargin: 200 * S,
};

export const COLLISION_CFG = {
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

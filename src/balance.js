import { WORLD_SCALE } from "./waves.js";

const S = WORLD_SCALE; // 1 world px = 0.1 Three.js units

export const MAP_HALF = 120.0; // 2400 x 2400 world px sea arena

export const PLAYER_SHIP_CFG = {
  hp: 120,
  mass: 2.2,
  radius: 22 * S,        // 2.2 u
  vFull: 300 * S,        // 30.0 u/s
  vHalf: 165 * S,        // 16.5 u/s
  kAcc: 0.9,             // 1/s
  kDec: 0.55,            // 1/s
  kLat: 2.6,             // 1/s lateral drift damping
  maxTurnRate: 1.75,     // rad/s (~100 deg/s)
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

/**
 * Compute wind efficiency multiplier from dot(shipForward, windDir) in [-1, +1].
 * cosA = +1 (tailwind) -> 1.00, cosA = 0 (beam reach) -> 1.10, cosA = -1 (headwind) -> 0.65.
 */
export function evalWindFactor(cosAngle) {
  const c = Math.max(-1, Math.min(1, cosAngle));
  if (c >= 0) {
    // Interpolate beamReach (0) -> tailwind (+1)
    return WIND_CFG.beamReach + (WIND_CFG.tailwind - WIND_CFG.beamReach) * (c * c);
  } else {
    // Interpolate beamReach (0) -> headwind (-1)
    const u = -c;
    return WIND_CFG.beamReach + (WIND_CFG.headwind - WIND_CFG.beamReach) * (u * u);
  }
}

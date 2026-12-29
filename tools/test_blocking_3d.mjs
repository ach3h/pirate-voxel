import { sampleWaveAtWorld, setWaveWeather } from "../src/waves.js";
import { CANNON_CFG, WEATHER_CONFIGS, MAP_HALF } from "../src/balance.js";

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runBlockingTest(weather, shots = 2000, seed = 20261229) {
  setWaveWeather(weather.id);
  const rng = mulberry32(seed);
  let blocked = 0;
  const dt = (1 / 60) / CANNON_CFG.substeps;
  const maxSteps = Math.ceil(CANNON_CFG.maxFlightTime / dt);

  for (let i = 0; i < shots; i++) {
    const sx = (rng() - 0.5) * (MAP_HALF * 1.6);
    const sz = (rng() - 0.5) * (MAP_HALF * 1.6);
    const ang = rng() * Math.PI * 2;
    const t0 = rng() * 40.0;

    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const startWave = sampleWaveAtWorld(sx, sz, t0, 3, weather.ampScale, weather.speedScale);
    let x = sx;
    let y = startWave.y + CANNON_CFG.muzzleHeight;
    let z = sz;
    const vx = dx * CANNON_CFG.vHoriz;
    let vy = CANNON_CFG.vVert;
    const vz = dz * CANNON_CFG.vHoriz;

    let dist = 0;
    let t = t0;
    for (let step = 0; step < maxSteps; step++) {
      x += vx * dt;
      z += vz * dt;
      vy -= CANNON_CFG.gravity * dt;
      y += vy * dt;
      dist += CANNON_CFG.vHoriz * dt;
      t += dt;

      if (dist >= CANNON_CFG.protectDist) {
        const w = sampleWaveAtWorld(x, z, t, 2, weather.ampScale, weather.speedScale);
        if (w.swellY > 0.0 && y <= w.swellY * weather.blockScale) {
          blocked++;
          break;
        }
        if (y <= w.y) break;
      }
      if (y < -20.0) break;
    }
  }
  const rate = blocked / shots;
  const withinTol = Math.abs(rate - weather.targetRate) <= 0.03;
  return {
    id: weather.id,
    label: weather.label,
    ampScale: weather.ampScale,
    speedScale: weather.speedScale,
    blockScale: weather.blockScale,
    shots,
    blocked,
    ratePct: +(rate * 100).toFixed(2),
    targetPct: +(weather.targetRate * 100).toFixed(0),
    passed: withinTol,
  };
}

const results = [];
let allPass = true;
for (const key of ["sunny", "rain", "storm"]) {
  const r = runBlockingTest(WEATHER_CONFIGS[key], 2000, 20261229);
  results.push(r);
  if (!r.passed) allPass = false;
  console.log(`[${r.passed ? "PASS" : "FAIL"}] ${r.label} (${r.id}): blockScale=${r.blockScale.toFixed(2)}, ampScale=${r.ampScale.toFixed(2)} -> ${r.ratePct}% (target ${r.targetPct}% +/-3%)`);
}
console.log("JSON_RESULTS:", JSON.stringify(results));
if (!allPass) process.exit(1);

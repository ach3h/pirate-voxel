// Shared Gerstner wave & seabed depth math (JS + GLSL single source of truth)
// Coordinate convention: 1 world pixel = 0.1 Three.js units (WORLD_SCALE = 0.1)
// Right-handed Y-up: X = east (right), Z = south (down on screen), Y = height (up)

export const WORLD_SCALE = 0.1;

export const PRIMARY_WAVE_ANGLE_DEG = -15.0;
export const PRIMARY_WAVE_ANGLE_RAD = (PRIMARY_WAVE_ANGLE_DEG * Math.PI) / 180.0;

function dirFromAngle(rad) {
  return { dirX: Math.cos(rad), dirZ: Math.sin(rad) };
}

const primaryDir = dirFromAngle(PRIMARY_WAVE_ANGLE_RAD);
const crossDir = dirFromAngle(PRIMARY_WAVE_ANGLE_RAD - 0.88);
const chop1Dir = dirFromAngle(PRIMARY_WAVE_ANGLE_RAD + 0.42);
const chop2Dir = dirFromAngle(PRIMARY_WAVE_ANGLE_RAD + 1.85);
const chop3Dir = dirFromAngle(PRIMARY_WAVE_ANGLE_RAD - 1.35);

export const WIND_DIR = { x: primaryDir.dirX, z: primaryDir.dirZ };

const boatDir = dirFromAngle(PRIMARY_WAVE_ANGLE_RAD + 28.0 * Math.PI / 180.0);

export const WAVE_LIST = [
  // Primary mega-swell #1 (wavelength 122 u = 1220 world px)
  {
    dirX: primaryDir.dirX, dirZ: primaryDir.dirZ,
    amp: 2.35,
    wavelength: 122.0,
    steepness: 0.56,
    speed: 14.0,
    phase: 0.0,
    warpAmp1: 0.88, warpFreq1: 0.044, warpPhase1: 0.5,
    warpAmp2: 0.44, warpFreq2: 0.092, warpPhase2: -1.2,
    isSwell: true,
  },
  // 2nd harmonic of primary mega-swell #1
  {
    dirX: primaryDir.dirX, dirZ: primaryDir.dirZ,
    amp: 0.52,
    wavelength: 61.0,
    steepness: 0.26,
    speed: 14.0,
    phase: -0.78,
    warpAmp1: 1.76, warpFreq1: 0.044, warpPhase1: 0.5,
    warpAmp2: 0.88, warpFreq2: 0.092, warpPhase2: -1.2,
    isSwell: true,
  },
  // Secondary sparse cross-swell (wavelength 96 u = 960 world px)
  {
    dirX: crossDir.dirX, dirZ: crossDir.dirZ,
    amp: 0.55,
    wavelength: 96.0,
    steepness: 0.22,
    speed: 13.0,
    phase: 1.7,
    warpAmp1: 0.55, warpFreq1: 0.036, warpPhase1: -0.4,
    warpAmp2: 0.25, warpFreq2: 0.075, warpPhase2: 2.1,
    isSwell: true,
  },
  // Fine visual chop #1..3 (visual only, isSwell = false)
  {
    dirX: chop1Dir.dirX, dirZ: chop1Dir.dirZ,
    amp: 0.13, wavelength: 21.0, steepness: 0.15, speed: 5.4, phase: 0.4,
    warpAmp1: 0.0, warpFreq1: 0.0, warpPhase1: 0.0,
    warpAmp2: 0.0, warpFreq2: 0.0, warpPhase2: 0.0,
    isSwell: false,
  },
  {
    dirX: chop2Dir.dirX, dirZ: chop2Dir.dirZ,
    amp: 0.10, wavelength: 15.5, steepness: 0.13, speed: 4.7, phase: 2.2,
    warpAmp1: 0.0, warpFreq1: 0.0, warpPhase1: 0.0,
    warpAmp2: 0.0, warpFreq2: 0.0, warpPhase2: 0.0,
    isSwell: false,
  },
  {
    dirX: chop3Dir.dirX, dirZ: chop3Dir.dirZ,
    amp: 0.07, wavelength: 10.2, steepness: 0.11, speed: 3.9, phase: -1.1,
    warpAmp1: 0.0, warpFreq1: 0.0, warpPhase1: 0.0,
    warpAmp2: 0.0, warpFreq2: 0.0, warpPhase2: 0.0,
    isSwell: false,
  },
  // Boat-feel wave: contributes to rendering and buoyancy, never to swellY.
  {
    dirX: boatDir.dirX, dirZ: boatDir.dirZ,
    amp: 0.80, wavelength: 34.0, steepness: 0.18, speed: 34.0 / 4.2, phase: 0.85,
    warpAmp1: 0, warpFreq1: 0, warpPhase1: 0,
    warpAmp2: 0, warpFreq2: 0, warpPhase2: 0,
    isSwell: false, boatFeel: true,
  },
];

const TWO_PI = Math.PI * 2.0;
export const SWELL_ENVELOPE_PERIOD = 20.0;
export const SWELL_PEAK_TIME = 8.0;

// Zero in calm intervals, one at the peak of each 20-second swell cycle.
export function swellPulse(t) {
  const u = 0.5 + 0.5 * Math.cos(TWO_PI * (t - SWELL_PEAK_TIME) / SWELL_ENVELOPE_PERIOD);
  return u * u * u;
}
export function swellEnvelope(t) {
  return 0.72 + 1.68 * swellPulse(t);
}


// Tilt is measured from the screen's vertical axis for the wave propagation direction.
export const WAVE_DIRECTION = {
  x: WIND_DIR.x, z: WIND_DIR.z,
  tiltDeg: PRIMARY_WAVE_ANGLE_DEG,
  cycle: 0,
  weather: "sunny",
};

const BASE_DIRECTIONS = WAVE_LIST.map(w => {
  const a = Math.atan2(w.dirZ, w.dirX) - PRIMARY_WAVE_ANGLE_RAD;
  return { c: Math.cos(a), s: Math.sin(a) };
});

let directionSeed = (Math.random() * 4294967296) >>> 0;
const directionCache = new Map();
let cachedCycle = NaN, cachedEntry = null;

export function resetWaveDirections(seed = (Math.random() * 4294967296) >>> 0) {
  directionSeed = seed >>> 0;
  directionCache.clear();
  cachedCycle = NaN;
  cachedEntry = null;
}

export function setWaveWeather(weather) {
  if (WAVE_DIRECTION.weather === weather) return;
  WAVE_DIRECTION.weather = weather;
  directionCache.clear();
  cachedCycle = NaN;
  cachedEntry = null;
}

export function waveCycleAt(t) {
  // Change direction halfway between giant-wave peaks, when the swell is weakest.
  const half = SWELL_ENVELOPE_PERIOD * 0.5;
  return Math.floor((t - (SWELL_PEAK_TIME - half)) / SWELL_ENVELOPE_PERIOD);
}

function randomForCycle(cycle) {
  let h = (directionSeed ^ Math.imul(cycle | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function waveDirectionAt(t) {
  const cycle = waveCycleAt(t);
  if (cycle === cachedCycle && cachedEntry) return cachedEntry;
  let entry = directionCache.get(cycle);
  if (!entry) {
    const r = randomForCycle(cycle);
    const storm = WAVE_DIRECTION.weather === "storm";
    const magnitude = Math.min(40, 20 + 20 * ((r * 2) % 1));
    const tiltDeg = storm ? 35 : (r < 0.5 ? -magnitude : magnitude);
    const tilt = tiltDeg * Math.PI / 180;
    // Waves travel down the screen. The storm wave comes from the upper right.
    const signed = storm ? -tilt : tilt;
    const x = Math.sin(signed);
    const z = Math.cos(signed);
    entry = {
      cycle, tiltDeg, x, z,
      waves: BASE_DIRECTIONS.map(b => ({
        dirX: x * b.c - z * b.s,
        dirZ: z * b.c + x * b.s,
      })),
    };
    if (directionCache.size > 128) directionCache.clear();
    directionCache.set(cycle, entry);
  }
  cachedCycle = cycle;
  cachedEntry = entry;
  return entry;
}

// Current direction used by wind-dependent gameplay and rendering.
export function syncWaveDirection(t) {
  const d = waveDirectionAt(t);
  WAVE_DIRECTION.x = d.x;
  WAVE_DIRECTION.z = d.z;
  WAVE_DIRECTION.tiltDeg = d.tiltDeg;
  WAVE_DIRECTION.cycle = d.cycle;
  WIND_DIR.x = d.x;
  WIND_DIR.z = d.z;
  for (let i = 0; i < WAVE_LIST.length; i++) {
    WAVE_LIST[i].dirX = d.waves[i].dirX;
    WAVE_LIST[i].dirZ = d.waves[i].dirZ;
  }
  return WAVE_DIRECTION;
}

export function evalGerstnerDisplaced(x0, z0, t, ampScale = 1.0, speedScale = 1.0) {
  let dx = 0.0;
  let dy = 0.0;
  let dz = 0.0;
  let swellY = 0.0;

  let txX = 1.0, txY = 0.0, txZ = 0.0;
  let tzX = 0.0, tzY = 0.0, tzZ = 1.0;

  let primaryCrest = 0.0;
  let primaryFrontSlope = 0.0;
  let primaryTheta = 0.0;
  const pulse = swellPulse(t);
  const envelope = 0.72 + 1.68 * pulse;
  const lift = 0.28 * pulse;
  const frontSharp = 0.42 * pulse;

  const directions = waveDirectionAt(t).waves;
  for (let i = 0; i < WAVE_LIST.length; i++) {
    const w = WAVE_LIST[i];
    const k = TWO_PI / w.wavelength;
    const dX = directions[i].dirX;
    const dZ = directions[i].dirZ;
    let amp = w.amp * ampScale;
    let spd = w.speed * speedScale;
    if (w.boatFeel) {
      amp = ampScale <= 1.0 ? 0.8 * ampScale :
        ampScale <= 1.28 ? 0.8 + (1.1 - 0.8) * (ampScale - 1.0) / 0.28 :
        1.1 + (1.4 - 1.1) * (ampScale - 1.28) / 0.27;
      spd = w.speed;
    }
    if (w.isSwell) {
      amp *= envelope;
      // Keep the main swell between 12 and 16 units/s across weather.
      spd = w.speed + (Math.min(speedScale, 1.45) - 1.0) / 0.45 * 2.0;
    }

    const perp = -dZ * x0 + dX * z0;
    const warp = w.warpAmp1 * Math.sin(perp * w.warpFreq1 + w.warpPhase1)
               + w.warpAmp2 * Math.sin(perp * w.warpFreq2 + w.warpPhase2);
    const dWarpDPerp = w.warpAmp1 * w.warpFreq1 * Math.cos(perp * w.warpFreq1 + w.warpPhase1)
                     + w.warpAmp2 * w.warpFreq2 * Math.cos(perp * w.warpFreq2 + w.warpPhase2);

    const theta = k * (dX * x0 + dZ * z0 - spd * t) + w.phase + warp;
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    const dThetaDx = k * dX - dZ * dWarpDPerp;
    const dThetaDz = k * dZ + dX * dWarpDPerp;

    const qa = w.steepness * amp * (w.isSwell ? (1.0 + 0.35 * pulse) / envelope : 1.0);
    let height = c;
    let dh = -s;
    if (w.isSwell) {
      // Preserve crest height while limiting trough depth, and steepen the leading face.
      height = (c + lift) / (1.0 + lift) - frontSharp * 0.5 * s * (1.0 + c);
      dh = -s / (1.0 + lift) - frontSharp * 0.5 * (c + 2.0 * c * c - 1.0);
    }
    dx += -dX * qa * s;
    dy += amp * height;
    dz += -dZ * qa * s;

    if (w.isSwell) {
      swellY += amp * height;
    }

    txX += -dX * qa * c * dThetaDx;
    txY += amp * dh * dThetaDx;
    txZ += -dZ * qa * c * dThetaDx;

    tzX += -dX * qa * c * dThetaDz;
    tzY += amp * dh * dThetaDz;
    tzZ += -dZ * qa * c * dThetaDz;

    if (i === 0) {
      primaryCrest += Math.max(0.0, c);
      primaryFrontSlope += s;
      primaryTheta = theta;
    } else if (i === 1) {
      primaryCrest += 0.35 * Math.max(0.0, c);
      primaryFrontSlope += 0.45 * s;
    }
  }

  let nx = tzY * txZ - tzZ * txY;
  let ny = tzZ * txX - tzX * txZ;
  let nz = tzX * txY - tzY * txX;
  const nLen = Math.hypot(nx, ny, nz) || 1.0;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  return {
    x: x0 + dx,
    y: dy,
    z: z0 + dz,
    dx,
    dz,
    swellY,
    nx,
    ny,
    nz,
    crest: primaryCrest,
    frontSlope: primaryFrontSlope,
    primaryTheta,
  };
}

export function sampleWaveAtWorld(wx, wz, t, iterations = 4, ampScale = 1.0, speedScale = 1.0) {
  let x0 = wx;
  let z0 = wz;
  let res = null;
  for (let i = 0; i < iterations; i++) {
    res = evalGerstnerDisplaced(x0, z0, t, ampScale, speedScale);
    x0 = wx - res.dx;
    z0 = wz - res.dz;
  }
  return evalGerstnerDisplaced(x0, z0, t, ampScale, speedScale);
}

// Lightweight surface sampling for decorative wakes; gameplay sampling is unchanged.
let wakePulse = 0;
let wakeCacheT = NaN, wakeCacheAmp = NaN, wakeCacheSpeed = NaN, wakeCacheDirections = null;
const wakeParams = WAVE_LIST.map(() => ({ k: 0, dx: 0, dz: 0, amp: 0, qa: 0, phase: 0 }));
const wakeSurface = { x: 0, y: 0, z: 0, gx: 0, gz: 0, swellY: 0 };
const wakeOut = { y: 0, gx: 0, gz: 0, swellY: 0 };

function evalWakeDisplacement(x, z) {
  let dx = 0, dy = 0, dz = 0, gx = 0, gz = 0, swellY = 0;
  for (let i = 0; i < WAVE_LIST.length; i++) {
    const w = WAVE_LIST[i], q = wakeParams[i];
    let warp = 0, dw = 0;
    if (w.warpAmp1 || w.warpAmp2) {
      const perp = -q.dz * x + q.dx * z;
      const a = perp * w.warpFreq1 + w.warpPhase1;
      const b = perp * w.warpFreq2 + w.warpPhase2;
      warp = w.warpAmp1 * Math.sin(a) + w.warpAmp2 * Math.sin(b);
      dw = w.warpAmp1 * w.warpFreq1 * Math.cos(a) + w.warpAmp2 * w.warpFreq2 * Math.cos(b);
    }
    const theta = q.k * (q.dx * x + q.dz * z) + q.phase + warp;
    const c = Math.cos(theta), sn = Math.sin(theta);
    dx -= q.dx * q.qa * sn;
    dz -= q.dz * q.qa * sn;
    let height = c, slope = -q.amp * sn;
    if (q.swell) {
      const lift = 0.28 * wakePulse;
      const sharp = 0.42 * wakePulse;
      height = (c + lift) / (1 + lift) - sharp * 0.5 * sn * (1 + c);
      slope = q.amp * (-sn / (1 + lift) - sharp * 0.5 * (c + 2 * c * c - 1));
    }
    dy += q.amp * height;
    if (q.swell) swellY += q.amp * height;
    gx += slope * (q.k * q.dx - q.dz * dw);
    gz += slope * (q.k * q.dz + q.dx * dw);
  }
  wakeSurface.x = dx; wakeSurface.y = dy; wakeSurface.z = dz;
  wakeSurface.gx = gx; wakeSurface.gz = gz; wakeSurface.swellY = swellY;
  return wakeSurface;
}

export function sampleWakeSurface(x, z, t, ampScale = 1, speedScale = 1) {
  const directions=waveDirectionAt(t).waves;
  if (t !== wakeCacheT || ampScale !== wakeCacheAmp || speedScale !== wakeCacheSpeed || directions !== wakeCacheDirections) {
    wakeCacheDirections=directions;
    wakePulse=swellPulse(t);
    wakeCacheT=t; wakeCacheAmp=ampScale; wakeCacheSpeed=speedScale;
    for (let i=0;i<WAVE_LIST.length;i++) {
      const w=WAVE_LIST[i],q=wakeParams[i];
      let amp=w.amp*ampScale,spd=w.speed*speedScale;
      if(w.boatFeel){
        amp=ampScale<=1 ? .8*ampScale :
          ampScale<=1.28 ? .8+.3*(ampScale-1)/.28 :
          1.1+.3*(ampScale-1.28)/.27;
        spd=w.speed;
      }
      if(w.isSwell){
        amp*=swellEnvelope(t);
        spd=w.speed+(Math.min(speedScale,1.45)-1)/.45*2;
      }
      q.swell=w.isSwell;
      q.k=TWO_PI/w.wavelength;q.dx=directions[i].dirX;q.dz=directions[i].dirZ;
      q.amp=amp;q.qa=w.steepness*amp*(w.isSwell?(1+0.35*wakePulse)/swellEnvelope(t):1);q.phase=w.phase-q.k*spd*t;
    }
  }
  let a=evalWakeDisplacement(x,z);
  let x0=x-a.x,z0=z-a.z;
  a=evalWakeDisplacement(x0,z0);
  x0=x-a.x;z0=z-a.z;
  a=evalWakeDisplacement(x0,z0);
  wakeOut.y=a.y;wakeOut.gx=a.gx;wakeOut.gz=a.gz;wakeOut.swellY=a.swellY;
  return wakeOut;
}

export function getSeabedY(x, z) {
  const n1 = Math.sin(x * 0.035 + 0.4) * Math.cos(z * 0.032 - 0.5);
  const n2 = Math.sin((x * 0.068 - z * 0.052) + 1.2) * 0.5;
  const n3 = Math.cos((x * 0.13 + z * 0.11) - 0.8) * 0.25;
  const base = -5.8 + (n1 + n2 + n3) * 2.1;

  const dx1 = (x + 60.0) * 0.036;
  const dz1 = (z - 0.0) * 0.042;
  const shoal1 = 4.4 * Math.exp(-(dx1 * dx1 + dz1 * dz1));

  const dx2 = (x + 16.0) * 0.055;
  const dz2 = (z + 14.0) * 0.055;
  const shoal2 = 3.9 * Math.exp(-(dx2 * dx2 + dz2 * dz2));

  const dx3 = (x - 22.0) * 0.052;
  const dz3 = (z - 14.0) * 0.058;
  const shoal3 = 3.8 * Math.exp(-(dx3 * dx3 + dz3 * dz3));

  const ripples = 0.14 * Math.sin(x * 0.28 + z * 0.18 + Math.sin(z * 0.09) * 1.6);

  const y = base + shoal1 + shoal2 + shoal3 + ripples;
  return Math.max(-10.5, Math.min(-1.25, y));
}

export function buildWaveGLSL() {
  const f = (n) => {
    const s = Number(n).toPrecision(9);
    return (s.includes(".") || s.includes("e")) ? s : s + ".0";
  };

  let body = "";
  WAVE_LIST.forEach((w, i) => {
    const k = TWO_PI / w.wavelength;
    body += `
  {
    const float k = ${f(k)};
    const vec2 baseDir = vec2(${f(BASE_DIRECTIONS[i].c)}, ${f(BASE_DIRECTIONS[i].s)});
    vec2 dir = vec2(
      uWaveDir.x * baseDir.x - uWaveDir.y * baseDir.y,
      uWaveDir.y * baseDir.x + uWaveDir.x * baseDir.y);
    ${w.boatFeel
      ? "float amp = ampScale <= 1.0 ? 0.8 * ampScale : ampScale <= 1.28 ? 0.8 + 0.3 * (ampScale - 1.0) / 0.28 : 1.1 + 0.3 * (ampScale - 1.28) / 0.27;"
      : "float amp = " + f(w.amp) + " * ampScale;"}
    ${w.isSwell ? "amp *= 0.72 + 1.68 * swellPulse;" : ""}
    float qa = ${f(w.steepness)} * amp${w.isSwell ? " * ((1.0 + 0.35 * swellPulse) / (0.72 + 1.68 * swellPulse))" : ""};
    ${w.boatFeel ? "float spd = " + f(w.speed) + ";" :
      w.isSwell ? "float spd = " + f(w.speed) + " + (min(speedScale, 1.45) - 1.0) / 0.45 * 2.0;" :
      "float spd = " + f(w.speed) + " * speedScale;"}
    const float ph = ${f(w.phase)};
    float perp = -dir.y * p0.x + dir.x * p0.y;
    float warp = ${f(w.warpAmp1)} * sin(perp * ${f(w.warpFreq1)} + ${f(w.warpPhase1)})
               + ${f(w.warpAmp2)} * sin(perp * ${f(w.warpFreq2)} + ${f(w.warpPhase2)});
    float dWarp = ${f(w.warpAmp1 * w.warpFreq1)} * cos(perp * ${f(w.warpFreq1)} + ${f(w.warpPhase1)})
                + ${f(w.warpAmp2 * w.warpFreq2)} * cos(perp * ${f(w.warpFreq2)} + ${f(w.warpPhase2)});
    float theta = k * (dir.x * p0.x + dir.y * p0.y - spd * t) + ph + warp;
    float c = cos(theta);
    float s = sin(theta);
    float dThetaDx = k * dir.x - dir.y * dWarp;
    float dThetaDz = k * dir.y + dir.x * dWarp;

    float height = c;
    float dh = -s;
    ${w.isSwell ? "float lift = 0.28 * swellPulse; float sharp = 0.42 * swellPulse; height = (c + lift) / (1.0 + lift) - sharp * 0.5 * s * (1.0 + c); dh = -s / (1.0 + lift) - sharp * 0.5 * (c + 2.0 * c * c - 1.0);" : ""}
    disp.x += -dir.x * qa * s;
    disp.y += amp * height;
    disp.z += -dir.y * qa * s;
    ${w.isSwell ? "swellY += amp * height;" : ""}

    tx.x += -dir.x * qa * c * dThetaDx;
    tx.y += amp * dh * dThetaDx;
    tx.z += -dir.y * qa * c * dThetaDx;

    tz.x += -dir.x * qa * c * dThetaDz;
    tz.y += amp * dh * dThetaDz;
    tz.z += -dir.y * qa * c * dThetaDz;
    ${i === 0 ? "crest += max(0.0, c); frontSlope += s; primaryTheta = theta;" : ""}
    ${i === 1 ? "crest += 0.35 * max(0.0, c); frontSlope += 0.45 * s;" : ""}
  }`;
  });

  return `
uniform vec2 uWaveDir;
#define PRIMARY_WIND_DIR uWaveDir

struct WaveSample {
  vec3 disp;
  vec3 normal;
  float swellY;
  float crest;
  float frontSlope;
  float primaryTheta;
};

WaveSample evalGerstnerDisplaced(vec2 p0, float t, float ampScale, float speedScale) {
  vec3 disp = vec3(0.0);
  float swellY = 0.0;
  vec3 tx = vec3(1.0, 0.0, 0.0);
  vec3 tz = vec3(0.0, 0.0, 1.0);
  float crest = 0.0;
  float frontSlope = 0.0;
  float primaryTheta = 0.0;
  float swellU = 0.5 + 0.5 * cos(6.283185307 * (t - ${f(SWELL_PEAK_TIME)}) / ${f(SWELL_ENVELOPE_PERIOD)});
  float swellPulse = swellU * swellU * swellU;
  ${body}
  WaveSample ws;
  ws.disp = disp;
  ws.normal = normalize(cross(tz, tx));
  ws.swellY = swellY;
  ws.crest = crest;
  ws.frontSlope = frontSlope;
  ws.primaryTheta = primaryTheta;
  return ws;
}
`;
}

export const GLSL_SEABED_DEPTH = `
float getSeabedY(vec2 p) {
  float n1 = sin(p.x * 0.035 + 0.4) * cos(p.y * 0.032 - 0.5);
  float n2 = sin((p.x * 0.068 - p.y * 0.052) + 1.2) * 0.5;
  float n3 = cos((p.x * 0.13 + p.y * 0.11) - 0.8) * 0.25;
  float base = -5.8 + (n1 + n2 + n3) * 2.1;

  vec2 d1 = vec2((p.x + 60.0) * 0.036, (p.y - 0.0) * 0.042);
  float shoal1 = 4.4 * exp(-dot(d1, d1));

  vec2 d2 = vec2((p.x + 16.0) * 0.055, (p.y + 14.0) * 0.055);
  float shoal2 = 3.9 * exp(-dot(d2, d2));

  vec2 d3 = vec2((p.x - 22.0) * 0.052, (p.y - 14.0) * 0.058);
  float shoal3 = 3.8 * exp(-dot(d3, d3));

  float ripples = 0.14 * sin(p.x * 0.28 + p.y * 0.18 + sin(p.y * 0.09) * 1.6);
  return clamp(base + shoal1 + shoal2 + shoal3 + ripples, -10.5, -1.25);
}
`;

syncWaveDirection(0);

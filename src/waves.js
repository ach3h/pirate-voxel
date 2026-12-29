// Shared Gerstner wave & seabed depth math (JS + GLSL single source of truth)
// Coordinate convention: 1 world pixel = 0.1 Three.js units (WORLD_SCALE = 0.1)
// Right-handed Y-up: X = east (right), Z = south (down on screen), Y = height (up)

export const WORLD_SCALE = 0.1;

// Wave parameter table (in Three.js units; multiply by 10 for world pixels)
// Waves 0..2 are primary swells (isSwell = true -> used for cannonball blocking in R3).
// Wave 0 + Wave 1 form an asymmetric primary mega-swell (steep front face, gentle back slope).
// Wave 2 is a secondary long cross-swell for natural modulation.
// Waves 3..5 are fine surface ripples (visual only, isSwell = false).
export const WAVE_LIST = [
  // Primary mega-swell #1 (wavelength 122 u = 1220 world px -> 0..1 giant wall per screen)
  {
    dirX: 0.96126, dirZ: 0.27564, // ~16 deg, rolling left-to-right slightly downward (matches ref 08)
    amp: 2.35,
    wavelength: 122.0,
    steepness: 0.56,
    speed: 10.5,
    phase: 0.0,
    warpAmp1: 1.05, warpFreq1: 0.042, warpPhase1: 0.6,
    warpAmp2: 0.55, warpFreq2: 0.089, warpPhase2: -1.3,
    isSwell: true,
  },
  // 2nd harmonic of primary mega-swell #1 -> steepens front face & flattens back trough
  {
    dirX: 0.96126, dirZ: 0.27564,
    amp: 0.52,
    wavelength: 61.0,
    steepness: 0.26,
    speed: 10.5, // phase-locked to primary swell
    phase: -0.78,
    warpAmp1: 2.10, warpFreq1: 0.042, warpPhase1: 0.6,
    warpAmp2: 1.10, warpFreq2: 0.089, warpPhase2: -1.3,
    isSwell: true,
  },
  // Secondary sparse cross-swell (wavelength 96 u = 960 world px)
  {
    dirX: 0.68200, dirZ: -0.73135,
    amp: 0.62,
    wavelength: 96.0,
    steepness: 0.24,
    speed: 8.2,
    phase: 1.7,
    warpAmp1: 0.65, warpFreq1: 0.036, warpPhase1: -0.4,
    warpAmp2: 0.30, warpFreq2: 0.075, warpPhase2: 2.1,
    isSwell: true,
  },
  // Fine visual chop #1
  {
    dirX: 0.84805, dirZ: 0.52992,
    amp: 0.14,
    wavelength: 21.0,
    steepness: 0.16,
    speed: 5.4,
    phase: 0.4,
    warpAmp1: 0.0, warpFreq1: 0.0, warpPhase1: 0.0,
    warpAmp2: 0.0, warpFreq2: 0.0, warpPhase2: 0.0,
    isSwell: false,
  },
  // Fine visual chop #2
  {
    dirX: -0.42262, dirZ: 0.90631,
    amp: 0.11,
    wavelength: 15.5,
    steepness: 0.14,
    speed: 4.7,
    phase: 2.2,
    warpAmp1: 0.0, warpFreq1: 0.0, warpPhase1: 0.0,
    warpAmp2: 0.0, warpFreq2: 0.0, warpPhase2: 0.0,
    isSwell: false,
  },
  // Fine visual chop #3
  {
    dirX: 0.25882, dirZ: -0.96593,
    amp: 0.07,
    wavelength: 10.2,
    steepness: 0.12,
    speed: 3.9,
    phase: -1.1,
    warpAmp1: 0.0, warpFreq1: 0.0, warpPhase1: 0.0,
    warpAmp2: 0.0, warpFreq2: 0.0, warpPhase2: 0.0,
    isSwell: false,
  },
];

const TWO_PI = Math.PI * 2.0;

export function evalGerstnerDisplaced(x0, z0, t) {
  let dx = 0.0;
  let dy = 0.0;
  let dz = 0.0;
  let swellY = 0.0;

  let txX = 1.0, txY = 0.0, txZ = 0.0;
  let tzX = 0.0, tzY = 0.0, tzZ = 1.0;

  let primaryCrest = 0.0;
  let primaryFrontSlope = 0.0;

  for (let i = 0; i < WAVE_LIST.length; i++) {
    const w = WAVE_LIST[i];
    const k = TWO_PI / w.wavelength;
    const dX = w.dirX;
    const dZ = w.dirZ;
    const perp = -dZ * x0 + dX * z0;
    const warp = w.warpAmp1 * Math.sin(perp * w.warpFreq1 + w.warpPhase1)
               + w.warpAmp2 * Math.sin(perp * w.warpFreq2 + w.warpPhase2);
    const dWarpDPerp = w.warpAmp1 * w.warpFreq1 * Math.cos(perp * w.warpFreq1 + w.warpPhase1)
                     + w.warpAmp2 * w.warpFreq2 * Math.cos(perp * w.warpFreq2 + w.warpPhase2);

    const theta = k * (dX * x0 + dZ * z0 - w.speed * t) + w.phase + warp;
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    const dThetaDx = k * dX - dZ * dWarpDPerp;
    const dThetaDz = k * dZ + dX * dWarpDPerp;

    const qa = w.steepness * w.amp;
    const dispX = -dX * qa * s;
    const dispY = w.amp * c;
    const dispZ = -dZ * qa * s;

    dx += dispX;
    dy += dispY;
    dz += dispZ;

    if (w.isSwell) {
      swellY += dispY;
    }

    txX += -dX * qa * c * dThetaDx;
    txY += -w.amp * s * dThetaDx;
    txZ += -dZ * qa * c * dThetaDx;

    tzX += -dX * qa * c * dThetaDz;
    tzY += -w.amp * s * dThetaDz;
    tzZ += -dZ * qa * c * dThetaDz;

    if (i === 0) {
      primaryCrest += Math.max(0.0, c);
      primaryFrontSlope += s;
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
  };
}

export function sampleWaveAtWorld(wx, wz, t, iterations = 4) {
  let x0 = wx;
  let z0 = wz;
  let res = null;
  for (let i = 0; i < iterations; i++) {
    res = evalGerstnerDisplaced(x0, z0, t);
    x0 = wx - res.dx;
    z0 = wz - res.dz;
  }
  return evalGerstnerDisplaced(x0, z0, t);
}

export function getSeabedY(x, z) {
  const n1 = Math.sin(x * 0.035 + 0.4) * Math.cos(z * 0.032 - 0.5);
  const n2 = Math.sin((x * 0.068 - z * 0.052) + 1.2) * 0.5;
  const n3 = Math.cos((x * 0.13 + z * 0.11) - 0.8) * 0.25;
  const base = -5.6 + (n1 + n2 + n3) * 2.1;

  const dx1 = (x + 60.0) * 0.034;
  const dz1 = (z - 0.0) * 0.040;
  const shoal1 = 3.9 * Math.exp(-(dx1 * dx1 + dz1 * dz1));

  const dx2 = (x + 16.0) * 0.055;
  const dz2 = (z + 14.0) * 0.055;
  const shoal2 = 3.6 * Math.exp(-(dx2 * dx2 + dz2 * dz2));

  const dx3 = (x - 20.0) * 0.052;
  const dz3 = (z - 13.0) * 0.058;
  const shoal3 = 3.5 * Math.exp(-(dx3 * dx3 + dz3 * dz3));

  const ripples = 0.16 * Math.sin(x * 0.28 + z * 0.18 + Math.sin(z * 0.09) * 1.6);

  const y = base + shoal1 + shoal2 + shoal3 + ripples;
  return Math.max(-10.5, Math.min(-1.35, y));
}

export function buildWaveGLSL() {
  const f = (n) => {
    const s = Number(n).toPrecision(9);
    return (s.includes(".") || s.includes("e")) ? s : s + ".0";
  };

  let body = "";
  WAVE_LIST.forEach((w, i) => {
    const k = TWO_PI / w.wavelength;
    const qa = w.steepness * w.amp;
    body += `
  {
    const float k = ${f(k)};
    const vec2 dir = vec2(${f(w.dirX)}, ${f(w.dirZ)});
    const float amp = ${f(w.amp)};
    const float qa = ${f(qa)};
    const float spd = ${f(w.speed)};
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

    disp.x += -dir.x * qa * s;
    disp.y += amp * c;
    disp.z += -dir.y * qa * s;
    ${w.isSwell ? "swellY += amp * c;" : ""}

    tx.x += -dir.x * qa * c * dThetaDx;
    tx.y += -amp * s * dThetaDx;
    tx.z += -dir.y * qa * c * dThetaDx;

    tz.x += -dir.x * qa * c * dThetaDz;
    tz.y += -amp * s * dThetaDz;
    tz.z += -dir.y * qa * c * dThetaDz;
    ${i === 0 ? "crest += max(0.0, c); frontSlope += s;" : ""}
    ${i === 1 ? "crest += 0.35 * max(0.0, c); frontSlope += 0.45 * s;" : ""}
  }`;
  });

  return `
struct WaveSample {
  vec3 disp;
  vec3 normal;
  float swellY;
  float crest;
  float frontSlope;
};

WaveSample evalGerstnerDisplaced(vec2 p0, float t) {
  vec3 disp = vec3(0.0);
  float swellY = 0.0;
  vec3 tx = vec3(1.0, 0.0, 0.0);
  vec3 tz = vec3(0.0, 0.0, 1.0);
  float crest = 0.0;
  float frontSlope = 0.0;
  ${body}
  WaveSample ws;
  ws.disp = disp;
  ws.normal = normalize(cross(tz, tx));
  ws.swellY = swellY;
  ws.crest = crest;
  ws.frontSlope = frontSlope;
  return ws;
}
`;
}

export const GLSL_SEABED_DEPTH = `
float getSeabedY(vec2 p) {
  float n1 = sin(p.x * 0.035 + 0.4) * cos(p.y * 0.032 - 0.5);
  float n2 = sin((p.x * 0.068 - p.y * 0.052) + 1.2) * 0.5;
  float n3 = cos((p.x * 0.13 + p.y * 0.11) - 0.8) * 0.25;
  float base = -5.6 + (n1 + n2 + n3) * 2.1;

  vec2 d1 = vec2((p.x + 60.0) * 0.034, (p.y - 0.0) * 0.040);
  float shoal1 = 3.9 * exp(-dot(d1, d1));

  vec2 d2 = vec2((p.x + 16.0) * 0.055, (p.y + 14.0) * 0.055);
  float shoal2 = 3.6 * exp(-dot(d2, d2));

  vec2 d3 = vec2((p.x - 20.0) * 0.052, (p.y - 13.0) * 0.058);
  float shoal3 = 3.5 * exp(-dot(d3, d3));

  float ripples = 0.16 * sin(p.x * 0.28 + p.y * 0.18 + sin(p.y * 0.09) * 1.6);
  return clamp(base + shoal1 + shoal2 + shoal3 + ripples, -10.5, -1.35);
}
`;

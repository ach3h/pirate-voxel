import { sampleWaveAtWorld, swellEnvelope, waveDirectionAt, WAVE_LIST } from "./waves.js";

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Matches the shaded wave wall in sea.js.
export function waveWallWidth(t, weather) {
  const ratio = Math.min(1, Math.max(0, swellEnvelope(t) * (weather?.ampScale ?? 1) / 3.72));
  return 0.80 + 1.90 * ratio;
}

export function alignToWaveSlope(x, z, t, weather) {
  const amp = weather?.ampScale ?? 1;
  const speed = weather?.speedScale ?? 1;
  const width = waveWallWidth(t, weather);
  const slopeWidth = width * 0.36;
  const k = Math.PI * 2 / WAVE_LIST[0].wavelength;
  let q = sampleWaveAtWorld(x, z, t, 3, amp, speed);
  const initial = wrap(q.primaryTheta);
  let target = initial;

  // Keep impacts on the upper and middle front slope, just below the bright crest edge.
  const top = 0.10 + slopeWidth * 0.20;
  const bottom = 0.10 + slopeWidth * 0.48;
  if (initial < top || initial > bottom) {
    const strength = Math.min(1, Math.max(0, q.swellY / Math.max(1, 3.0 * amp * swellEnvelope(t))));
    target = bottom - (bottom - top) * (0.25 + 0.5 * strength);
  }

  const dir = waveDirectionAt(t);
  let nx = x, nz = z;
  if (target !== initial) {
    for (let i = 0; i < 4; i++) {
      q = sampleWaveAtWorld(nx, nz, t, 3, amp, speed);
      const delta = wrap(target - q.primaryTheta);
      nx += dir.x * delta / k;
      nz += dir.z * delta / k;
      if (Math.abs(delta) < 0.005) break;
    }
  }
  q = sampleWaveAtWorld(nx, nz, t, 3, amp, speed);
  return { x: nx, z: nz, y: q.y, target };
}

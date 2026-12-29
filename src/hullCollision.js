// Capsules approximate the hull only, excluding bowsprits, sails and lanterns.
export function hullCapsule(ship) {
  const art = ship.hullMesh?.geometry.userData.art;
  if (!art?.hull_bounds_vox || !art.hull_length_vox || !art.hull_beam_vox) {
    return { x1: ship.x, z1: ship.z, x2: ship.x, z2: ship.z, r: ship.radius };
  }
  const sc = art.voxelSize;
  const bounds = art.hull_bounds_vox;
  const o = art.origin_vox;
  const r = art.hull_beam_vox * sc * 0.5;
  const stern = (bounds.min[0] - o[0]) * sc + r;
  const bow = (bounds.max_exclusive[0] - o[0]) * sc - r;
  const side = ((bounds.min[1] + bounds.max_exclusive[1]) * 0.5 - o[1]) * sc;
  const fx = -Math.sin(ship.heading), fz = -Math.cos(ship.heading);
  const rx = Math.cos(ship.heading), rz = -Math.sin(ship.heading);
  const a = Math.min(stern, bow), b = Math.max(stern, bow);
  return {
    x1: ship.x + fx * a + rx * side,
    z1: ship.z + fz * a + rz * side,
    x2: ship.x + fx * b + rx * side,
    z2: ship.z + fz * b + rz * side,
    r,
  };
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

export function nearestOnHull(ship, x, z) {
  const h = hullCapsule(ship);
  const dx = h.x2 - h.x1, dz = h.z2 - h.z1;
  const len = dx * dx + dz * dz;
  const t = len > 1e-8 ? clamp01(((x - h.x1) * dx + (z - h.z1) * dz) / len) : 0;
  return { x: h.x1 + dx * t, z: h.z1 + dz * t, r: h.r };
}

export function hullContact(a, b) {
  const A = hullCapsule(a), B = hullCapsule(b);
  const d1x = A.x2 - A.x1, d1z = A.z2 - A.z1;
  const d2x = B.x2 - B.x1, d2z = B.z2 - B.z1;
  const rx = A.x1 - B.x1, rz = A.z1 - B.z1;
  const aa = d1x * d1x + d1z * d1z;
  const ee = d2x * d2x + d2z * d2z;
  const f = d2x * rx + d2z * rz;
  let s = 0, t = 0;

  if (aa <= 1e-8 && ee <= 1e-8) {
    s = t = 0;
  } else if (aa <= 1e-8) {
    t = clamp01(f / ee);
  } else {
    const c = d1x * rx + d1z * rz;
    if (ee <= 1e-8) {
      s = clamp01(-c / aa);
    } else {
      const bb = d1x * d2x + d1z * d2z;
      const denom = aa * ee - bb * bb;
      s = denom > 1e-8 ? clamp01((bb * f - c * ee) / denom) : 0;
      t = (bb * s + f) / ee;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / aa);
      } else if (t > 1) {
        t = 1;
        s = clamp01((bb - c) / aa);
      }
    }
  }
  let dx = (B.x1 + d2x * t) - (A.x1 + d1x * s);
  let dz = (B.z1 + d2z * t) - (A.z1 + d1z * s);
  let dist = Math.hypot(dx, dz);
  if (dist < 1e-6) {
    const cx = b.x - a.x, cz = b.z - a.z;
    const c = Math.hypot(cx, cz);
    dx = c > 1e-6 ? cx / c : 1;
    dz = c > 1e-6 ? cz / c : 0;
    dist = 0;
  } else {
    dx /= dist;
    dz /= dist;
  }
  return { nx: dx, nz: dz, overlap: A.r + B.r - dist };
}


// All components are in world coordinates. Reefs retain their original single circle.
export function obstacleCircles(o) {
  return o.circles || [o];
}

export function obstacleContains(o, x, z, margin = 0) {
  if (!o.circles) return Math.hypot(x - o.x, z - o.z) <= o.radius + margin;
  const limit = o.radius + margin;
  const dx = x - o.x, dz = z - o.z;
  if (dx * dx + dz * dz > limit * limit) return false;
  for (const c of o.circles) {
    const cx = x - c.x, cz = z - c.z, r = c.radius + margin;
    if (cx * cx + cz * cz <= r * r) return true;
  }
  return false;
}

const flattened = new WeakMap();
let obstacleVersion = 0;
export function invalidateObstacleCircles() { obstacleVersion++; }

export function flattenObstacles(obstacles) {
  if (!obstacles) return obstacles;
  const old = flattened.get(obstacles);
  if (old && old.version === obstacleVersion && old.length === obstacles.length) return old.list;
  let compound = false;
  const list = [];
  for (const o of obstacles) {
    if (o.circles) {
      compound = true;
      for (const c of o.circles) list.push(c);
    } else list.push(o);
  }
  const result = compound ? list : obstacles;
  flattened.set(obstacles, { version: obstacleVersion, length: obstacles.length, list: result });
  return result;
}

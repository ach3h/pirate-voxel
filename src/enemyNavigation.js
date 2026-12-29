import { hullCapsule, flattenObstacles } from "./hullCollision.js";
import { MAP_HALF } from "./balance.js";

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const headingTo = (x, z) => Math.atan2(-x, -z);

function extent(ship) {
  const c = hullCapsule(ship);
  return Math.max(
    ship.radius,
    Math.hypot(c.x1 - ship.x, c.z1 - ship.z) + c.r,
    Math.hypot(c.x2 - ship.x, c.z2 - ship.z) + c.r
  );
}

// Distance along a ray to the first inflated island, or Infinity.
// Starting inside the safety margin is allowed only when moving outward.
function rayHit(x, z, dx, dz, length, o, radius) {
  const ox = o.x - x, oz = o.z - z;
  const along = ox * dx + oz * dz;
  const d2 = ox * ox + oz * oz;
  if (d2 < radius * radius) return along > 0.01 ? 0 : Infinity;
  if (along < 0) return Infinity;
  const perp2 = Math.max(0, d2 - along * along);
  if (perp2 >= radius * radius) return Infinity;
  const hit = along - Math.sqrt(radius * radius - perp2);
  return hit <= length ? Math.max(0, hit) : Infinity;
}

function firstHit(x, z, tx, tz, obstacles, margin) {
  const len = Math.hypot(tx - x, tz - z);
  if (len < 1e-6) return null;
  const dx = (tx - x) / len, dz = (tz - z) / len;
  let best = null;
  for (const parent of obstacles) {
    if (!parent.circles) {
      const d = rayHit(x, z, dx, dz, len, parent, parent.radius + margin);
      if (d < Infinity && (!best || d < best.d)) best = { o: parent, d };
      continue;
    }
    // Broad phase, followed by the actual collision circles of the island.
    const ox = parent.x-x, oz = parent.z-z;
    const along = Math.max(0, Math.min(len, ox*dx+oz*dz));
    const cx = ox-dx*along, cz = oz-dz*along;
    const limit = parent.radius+margin;
    if (cx*cx+cz*cz > limit*limit) continue;
    for (const c of parent.circles) {
      const d = rayHit(x, z, dx, dz, len, c, c.radius + margin);
      if (d < Infinity && (!best || d < best.d)) best = { o: parent, d };
    }
  }
  return best;
}

export function resetNavigation(ship) {
  delete ship.aiNavigation;
}

function navigateEnemyBase(enemy, dt, desiredHeading, sail, obstacles, targetX, targetZ) {
  const ext = extent(enemy);
  const margin = ext + 1.4;
  let n = enemy.aiNavigation;
  if (!n) {
    n = enemy.aiNavigation = {
      ax: enemy.x, az: enemy.z, timer: 0, recoveries: 0,
      recovery: null, detour: null, waypoint: null, avoiding: false,
    };
  }

  if (enemy.isDragged) {
    n.ax = enemy.x; n.az = enemy.z; n.timer = 0;
    n.recovery = null; n.detour = null; n.waypoint = null;
  } else if (n.recovery) {
    // Recovery time is not counted as another stuck episode.
    n.ax = enemy.x; n.az = enemy.z; n.timer = 0;
  } else if (sail <= 0 || Math.hypot(enemy.x - n.ax, enemy.z - n.az) >= 1.8) {
    n.ax = enemy.x; n.az = enemy.z; n.timer = 0;
  } else {
    n.timer += dt;
  }

  const nearestObstacle = () => {
    let best = null, score = Infinity;
    for (const c of flattenObstacles(obstacles)) {
      const d = Math.hypot(enemy.x - c.x, enemy.z - c.z) - c.radius - ext;
      if (d < score) { score = d; best = c.parent || c; }
    }
    return best;
  };

  const chooseSide = (o, preferred = 0) => {
    const a = Math.atan2(enemy.z - o.z, enemy.x - o.x);
    const b = Math.atan2(targetZ - o.z, targetX - o.x);
    const delta = wrap(b - a);
    const radius = o.radius + margin + 3.5;
    let bestSide = 1, bestCost = Infinity;
    for (const side of [1, -1]) {
      const travel = side > 0
        ? (delta >= 0 ? delta : delta + Math.PI * 2)
        : (delta <= 0 ? -delta : -delta + Math.PI * 2);
      const wa = a + side * 0.65;
      const wx = o.x + Math.cos(wa) * radius, wz = o.z + Math.sin(wa) * radius;
      let cost = travel;
      cost += Math.abs(wrap(headingTo(wx - enemy.x, wz - enemy.z) - enemy.heading)) * 0.28;
      if (Math.abs(wx) > MAP_HALF - 12 || Math.abs(wz) > MAP_HALF - 12) cost += 8;
      const hit = firstHit(enemy.x, enemy.z, wx, wz, obstacles, margin * 0.92);
      if (hit && hit.o !== o) cost += 5;
      if (preferred && side === preferred) cost -= 1.0;
      if (cost < bestCost) { bestCost = cost; bestSide = side; }
    }
    return bestSide;
  };

  if (!enemy.isDragged && !n.recovery && n.timer >= 1.7) {
    const o = nearestObstacle();
    n.recoveries++;
    n.timer = 0;
    let vx, vz;
    if (o && Math.hypot(enemy.x - o.x, enemy.z - o.z) < o.radius + ext + 16) {
      const old = n.detour && n.detour.o === o ? n.detour.side : n.lastSide;
      // Repeated failures switch to the other side of the island.
      const side = old && n.recoveries > 1 ? -old : chooseSide(o);
      const a = Math.atan2(enemy.z - o.z, enemy.x - o.x) + side * 0.85;
      const radius = o.radius + margin + 5;
      vx = o.x + Math.cos(a) * radius;
      vz = o.z + Math.sin(a) * radius;
      n.detour = { o, side, time: 0 };
      n.lastSide = side;
    } else {
      // Find a clear escape direction if another ship or the boundary caused the stop.
      let best = -Infinity;
      vx = enemy.x + Math.sin(enemy.heading) * 12;
      vz = enemy.z + Math.cos(enemy.heading) * 12;
      for (let i = 0; i < 16; i++) {
        const h = enemy.heading + i * Math.PI / 8;
        const x = enemy.x - Math.sin(h) * 18, z = enemy.z - Math.cos(h) * 18;
        const hit = firstHit(enemy.x, enemy.z, x, z, obstacles, margin);
        const boundary = Math.abs(x) > MAP_HALF - 12 || Math.abs(z) > MAP_HALF - 12;
        const score = (hit ? hit.d : 18) - (boundary ? 30 : 0) - Math.abs(wrap(h - desiredHeading));
        if (score > best) { best = score; vx = x; vz = z; }
      }
      n.detour = null;
    }
    vx = Math.max(-MAP_HALF + 12, Math.min(MAP_HALF - 12, vx));
    vz = Math.max(-MAP_HALF + 12, Math.min(MAP_HALF - 12, vz));
    n.recovery = { time: 0, x: vx, z: vz };
    n.waypoint = { x: vx, z: vz };
  }

  if (n.recovery) {
    const r = n.recovery;
    r.time += dt;
    const heading = headingTo(r.x - enemy.x, r.z - enemy.z);
    if (r.time < 1.05) return { heading, sail: 1, reverse: true };
    if (r.time < 3.8 && Math.hypot(r.x - enemy.x, r.z - enemy.z) > 3.0) {
      // If recovery itself stops making progress, allow a fresh recovery attempt.
      if (r.time < 1.05 + dt * 1.5) {
        n.ax = enemy.x; n.az = enemy.z;
      }
      if (r.time > 2.8 && Math.abs(wrap(heading - enemy.heading)) < 0.5 && Math.hypot(enemy.vx, enemy.vz) < 1.5) {
        n.recovery = null;
      }
      if (n.recovery) {
        const hit = firstHit(enemy.x, enemy.z, r.x, r.z, obstacles, Math.max(enemy.radius, ext - 0.5));
        if (!hit || r.time < 1.3) return { heading, sail: 1, reverse: false };
      }
    }
    n.recovery = null;
    n.ax = enemy.x; n.az = enemy.z; n.timer = 0;
  }

  const look = Math.max(24, Math.hypot(enemy.vx, enemy.vz) * 1.7 + ext);
  const dx = -Math.sin(desiredHeading), dz = -Math.cos(desiredHeading);
  // Probe the requested course, the current course, and three forward lanes.
  let hit = firstHit(enemy.x, enemy.z, enemy.x + dx * look, enemy.z + dz * look, obstacles, margin);
  const fx = -Math.sin(enemy.heading), fz = -Math.cos(enemy.heading);
  if (!hit) {
    const forwardLook = Math.max(10, Math.hypot(enemy.vx, enemy.vz) * 1.05 + ext);
    for (const lane of [-0.16, 0, 0.16]) {
      const h = enemy.heading + lane;
      const probe = firstHit(enemy.x, enemy.z,
        enemy.x - Math.sin(h) * forwardLook,
        enemy.z - Math.cos(h) * forwardLook, obstacles, Math.max(enemy.radius, ext * 0.85));
      if (probe) {
        // Only override a clear desired course if the ship is actually drifting/turning into land.
        const ox = probe.o.x - enemy.x, oz = probe.o.z - enemy.z;
        if (ox * dx + oz * dz > 0 || ox * fx + oz * fz > probe.o.radius + ext) {
          // The desired course is clear; don't force a detour unless current motion is imminent danger.
          if (probe.d < Math.max(3, Math.hypot(enemy.vx, enemy.vz) * 0.45)) hit = probe;
        }
      }
      if (hit) break;
    }
  }

  if (n.detour) {
    n.detour.time += dt;
    const o = n.detour.o;
    const distance = Math.hypot(enemy.x - o.x, enemy.z - o.z);
    const routeHit = firstHit(enemy.x, enemy.z, enemy.x + dx * look, enemy.z + dz * look, obstacles, margin);
    if ((!routeHit && n.detour.time > 0.4) || distance > o.radius + margin + 42 || n.detour.time > 12) {
      n.detour = null;
    }
  }

  if (!n.detour && hit) {
    const side = chooseSide(hit.o);
    n.detour = { o: hit.o, side, time: 0 };
    n.lastSide = side;
  }

  n.avoiding = Boolean(n.detour);
  if (!n.detour) {
    n.waypoint = null;
    return { heading: desiredHeading, sail, reverse: false };
  }

  const { o, side } = n.detour;
  const a = Math.atan2(enemy.z - o.z, enemy.x - o.x);
  const orbit = o.radius + margin + 3.0;

  // Pick the farthest useful point around the island that can be reached safely.
  let chosen = null;
  for (const step of [1.0, 0.8, 0.6, 0.4, 0.25]) {
    const wa = a + side * step;
    const x = o.x + Math.cos(wa) * orbit;
    const z = o.z + Math.sin(wa) * orbit;
    if (Math.abs(x) > MAP_HALF - 8 || Math.abs(z) > MAP_HALF - 8) continue;
    const block = firstHit(enemy.x, enemy.z, x, z, obstacles, margin);
    if (!block) { chosen = { x, z }; break; }
  }
  if (!chosen) {
    // Near the shore, first move outward along a tangent before continuing around.
    const x = enemy.x + Math.cos(a) * 9 - Math.sin(a) * side * 9;
    const z = enemy.z + Math.sin(a) * 9 + Math.cos(a) * side * 9;
    chosen = { x, z };
  }

  let heading = headingTo(chosen.x - enemy.x, chosen.z - enemy.z);
  const checkLen = 14;
  let blocked = firstHit(enemy.x, enemy.z,
    enemy.x - Math.sin(heading) * checkLen,
    enemy.z - Math.cos(heading) * checkLen, obstacles, Math.max(enemy.radius, ext - 1));
  if (blocked) {
    // Search alternate headings when two islands overlap the planned route.
    let best = Infinity;
    let alternative = heading;
    for (let i = -7; i <= 8; i++) {
      const h = heading + i * Math.PI / 8;
      const x = enemy.x - Math.sin(h) * 18, z = enemy.z - Math.cos(h) * 18;
      const hit2 = firstHit(enemy.x, enemy.z, x, z, obstacles, Math.max(enemy.radius, ext - 1));
      if (hit2) continue;
      if (Math.abs(x) > MAP_HALF - 8 || Math.abs(z) > MAP_HALF - 8) continue;
      const cost = Math.abs(wrap(h - heading)) + 0.3 * Math.abs(wrap(h - enemy.heading));
      if (cost < best) { best = cost; alternative = h; }
    }
    heading = alternative;
  }
  n.waypoint = chosen;
  return { heading, sail: Math.abs(wrap(heading - enemy.heading)) > 1.3 ? 1 : sail, reverse: false };
}


// Final safety check predicts the curved path while the ship turns.
function predictedRisk(enemy, targetHeading, obstacles, hull, horizon = 1.5) {
  let x = enemy.x, z = enemy.z, h = enemy.heading;
  const speed = Math.max(4, Math.hypot(enemy.vx, enemy.vz));
  const steps = 10, dt = horizon / steps;
  let risk = 0;
  const nearby = [];
  for (const parent of obstacles) {
    if (Math.hypot(parent.x-x,parent.z-z) >= parent.radius+hull.ext+speed*horizon+4) continue;
    for (const c of parent.circles || [parent]) {
      if (Math.hypot(c.x-x,c.z-z) < c.radius+hull.ext+speed*horizon+4) nearby.push(c);
    }
  }
  if (!nearby.length) return 0;

  const clearance = (px, pz, ph, o) => {
    const fx = -Math.sin(ph), fz = -Math.cos(ph);
    const rx = Math.cos(ph), rz = -Math.sin(ph);
    const ax = px + fx * hull.a + rx * hull.side;
    const az = pz + fz * hull.a + rz * hull.side;
    const bx = px + fx * hull.b + rx * hull.side;
    const bz = pz + fz * hull.b + rz * hull.side;
    const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz;
    const q = l > 1e-6 ? Math.max(0, Math.min(1, ((o.x - ax) * dx + (o.z - az) * dz) / l)) : 0;
    return Math.hypot(ax + dx * q - o.x, az + dz * q - o.z) - o.radius - hull.r;
  };
  const initial = nearby.map(o => clearance(x, z, h, o));
  for (let i = 1; i <= steps; i++) {
    const diff = wrap(targetHeading - h);
    const turn = enemy.cfg.maxTurnRate * 0.85 * dt;
    h += Math.max(-turn, Math.min(turn, diff));
    x -= Math.sin(h) * speed * dt;
    z -= Math.cos(h) * speed * dt;
    for (let j = 0; j < nearby.length; j++) {
      const d = clearance(x, z, h, nearby[j]);
      const wanted = Math.min(1.0, initial[j] + 0.15);
      if (d < wanted) risk += (wanted - d + 0.4) * (1.2 - 0.5 * i / steps);
    }
    if (Math.abs(x) > MAP_HALF - 5 || Math.abs(z) > MAP_HALF - 5) risk += 2;
  }
  return risk;
}

export function navigateEnemy(enemy, dt, desiredHeading, sail, obstacles, targetX, targetZ) {
  const result = navigateEnemyBase(enemy, dt, desiredHeading, sail, obstacles, targetX, targetZ);
  if (enemy.isDragged || result.reverse) return result;

  const c = hullCapsule(enemy);
  const fx = -Math.sin(enemy.heading), fz = -Math.cos(enemy.heading);
  const rx = Math.cos(enemy.heading), rz = -Math.sin(enemy.heading);
  const hull = {
    a: (c.x1 - enemy.x) * fx + (c.z1 - enemy.z) * fz,
    b: (c.x2 - enemy.x) * fx + (c.z2 - enemy.z) * fz,
    side: (c.x1 - enemy.x) * rx + (c.z1 - enemy.z) * rz,
    r: c.r,
    ext: extent(enemy),
  };
  const baseRisk = predictedRisk(enemy, result.heading, obstacles, hull);
  if (baseRisk <= 0) return result;

  let best = result.heading, bestScore = baseRisk * 3;
  let bestRisk = baseRisk;
  const n = enemy.aiNavigation;
  for (let i = 1; i <= 8; i++) {
    for (const sign of [-1, 1]) {
      if (i === 8 && sign === -1) continue;
      const h = result.heading + sign * i * Math.PI / 8;
      const risk = predictedRisk(enemy, h, obstacles, hull);
      let score = risk * 3 + Math.abs(wrap(h - result.heading)) * 0.85
        + Math.abs(wrap(h - enemy.heading)) * 0.20;
      if (n.lastSafeHeading !== undefined) score += Math.abs(wrap(h - n.lastSafeHeading)) * 0.12;
      if (score < bestScore) {
        bestScore = score; best = h; bestRisk = risk;
      }
    }
  }
  n.lastSafeHeading = best;
  return { ...result, heading: best, sail: bestRisk > 1.0 ? 1 : result.sail };
}

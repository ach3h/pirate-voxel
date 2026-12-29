
import * as THREE from "three";
import { CANNON_CFG } from "./balance.js";
import { sampleWakeSurface, sampleWaveAtWorld } from "./waves.js";

const RED = new THREE.Color(0xff4545);
const RED_LIGHT = new THREE.Color(0xffb0a0);
const BLUE_WHITE = new THREE.Color(0xc8f4ff);

export function createAimPreview(scene) {
  const MAX = 1800;
  const positions = new Float32Array(MAX * 3);
  const colors = new Float32Array(MAX * 3);
  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", posAttr);
  geometry.setAttribute("color", colAttr);
  geometry.setDrawRange(0, 0);
  const material = new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.9,
    depthWrite: false, depthTest: false, toneMapped: false,
  });
  const lines = new THREE.LineSegments(geometry, material);
  lines.name = "aim-preview";
  lines.frustumCulled = false;
  lines.renderOrder = 12;
  lines.visible = false;
  scene.add(lines);

  const state = { visible: false, side: 1, blocked: false, hit: false, predictions: [] };
  let mouse = null;
  let elapsed = 1;
  let forcedSide = null;

  window.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") mouse = { x: e.clientX, y: e.clientY };
  }, { passive: true });

  function predict(ship, side, angle, t, weather, enemies) {
    const cfg = ship.cfg || CANNON_CFG;
    const sh = Math.sin(ship.heading), ch = Math.cos(ship.heading);
    const dirX = ch * side, dirZ = -sh * side;
    const art = ship.hullMesh?.geometry.userData.art;
    let beam = 1.6 * (cfg.foamScale ?? 1);
    let center = 0;
    if (art?.hull_bounds_vox) {
      beam = art.hull_beam_vox * art.voxelSize * 0.5 + 0.25;
      center = ((art.hull_bounds_vox.min[0] + art.hull_bounds_vox.max_exclusive[0]) * 0.5 - art.origin_vox[0]) * art.voxelSize;
    }
    const cs = Math.cos(angle), sn = Math.sin(angle);
    const fdx = dirX * cs - dirZ * sn;
    const fdz = dirX * sn + dirZ * cs;
    const x0 = ship.x - sh * center + dirX * beam;
    const z0 = ship.z - ch * center + dirZ * beam;
    const y0 = sampleWaveAtWorld(x0, z0, t, 2, weather.ampScale, weather.speedScale).y + CANNON_CFG.muzzleHeight;
    const vh = cfg.vHoriz ?? CANNON_CFG.vHoriz;
    const vv = cfg.vVert ?? CANNON_CFG.vVert;
    const vx = fdx * vh + ship.vx * 0.22;
    const vz = fdz * vh + ship.vz * 0.22;
    const horizontal = Math.hypot(vx, vz) || 1;
    const dt = 1.2 / horizontal;
    const points = [{ x: x0, y: y0, z: z0, blocked: false, t: 0 }];
    let blockedAt = null, hit = false, hitPoint = null;

    for (let i = 1; i * dt <= CANNON_CFG.maxFlightTime; i++) {
      const ft = i * dt;
      const x = x0 + vx * ft, z = z0 + vz * ft;
      const y = y0 + vv * ft - 0.5 * CANNON_CFG.gravity * ft * ft;
      const w = sampleWakeSurface(x, z, t + ft, weather.ampScale, weather.speedScale);
      if (!blockedAt && !hit) {
        for (const e of enemies) {
          if (!e || e === ship || e.team === ship.team || e.sinking || e.dead || !e.group.visible) continue;
          if (Math.hypot(x - e.x, z - e.z) <= e.radius + CANNON_CFG.ballRadius + 0.5 &&
              y <= e.group.position.y + 5.5 && y >= e.group.position.y - 1.5) {
            hit = true;
            hitPoint = { x, y, z, blocked: false, t: ft };
            break;
          }
        }
      }
      if (hit) {
        points.push(hitPoint);
        break;
      }
      if (!blockedAt && horizontal * ft >= CANNON_CFG.protectDist &&
          w.swellY > 0 && y <= w.swellY * weather.blockScale) {
        blockedAt = { x, y: w.y + 0.15, z, t: ft };
        points.push({ x, y: Math.max(y, w.y + 0.15), z, blocked: false, t: ft });
        continue;
      }
      points.push({ x, y: Math.max(y, w.y + 0.15), z, blocked: Boolean(blockedAt), t: ft });
      if (horizontal * ft >= CANNON_CFG.protectDist && y <= w.y) break;
      // A short dashed tail is enough to show that the rest of the path is blocked.
      if (blockedAt && ft - blockedAt.t > 0.38) break;
      if (y < -20) break;
    }
    return { points, blocked: Boolean(blockedAt), blockedAt, hit };
  }

  let n = 0;
  function segment(a, b, c) {
    if (n + 2 > MAX) return;
    positions[n * 3] = a.x; positions[n * 3 + 1] = a.y; positions[n * 3 + 2] = a.z;
    colors[n * 3] = c.r; colors[n * 3 + 1] = c.g; colors[n * 3 + 2] = c.b;
    n++;
    positions[n * 3] = b.x; positions[n * 3 + 1] = b.y; positions[n * 3 + 2] = b.z;
    colors[n * 3] = c.r; colors[n * 3 + 1] = c.g; colors[n * 3 + 2] = c.b;
    n++;
  }

  function update(dt, ship, enemies, t, weather, visible, projectMouse = null, force = false) {
    visible = Boolean(visible && ship && !ship.dead && !ship.sinking && ship.group.visible);
    lines.visible = visible;
    const wasVisible = state.visible;
    state.visible = visible;
    if (!visible) { elapsed = 1; return; }
    elapsed += dt;
    if (!force && wasVisible && elapsed < 0.08) return;
    elapsed = 0;

    let side = state.side;
    if (forcedSide) side = forcedSide;
    else if (mouse && projectMouse) {
      const p = projectMouse(mouse.x, mouse.y);
      side = (p.x - ship.x) * Math.cos(ship.heading) - (p.z - ship.z) * Math.sin(ship.heading) >= 0 ? 1 : -1;
    } else {
      let best = null, bd = Infinity;
      for (const e of enemies) {
        if (!e || e === ship || e.team === ship.team || e.dead || e.sinking || !e.group.visible) continue;
        const d = Math.hypot(e.x - ship.x, e.z - ship.z);
        if (d < bd) { bd = d; best = e; }
      }
      if (best) side = (best.x - ship.x) * Math.cos(ship.heading) - (best.z - ship.z) * Math.sin(ship.heading) >= 0 ? 1 : -1;
    }
    state.side = side;
    const spread = Math.max(CANNON_CFG.spreadDeg, 4) * Math.PI / 180;
    const predictions = [-spread, 0, spread].map(a => predict(ship, side, a, t, weather, enemies));
    n = 0;
    for (const p of [predictions[0], predictions[2]]) {
      let dashDist = 0;
      for (let i = 1; i < p.points.length; i++) {
        const a = p.points[i - 1], b = p.points[i];
        if (!b.blocked) segment(a, b, RED);
        else {
          // Interleave visible and hidden segments along the blocked tail.
          const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
          const f = Math.min(1, 0.72 / Math.max(length, 0.001));
          if ((Math.floor(dashDist / 1.2) % 2) === 0 || length > 1.0) {
            // Split into short dashes so the pattern remains visible at pixel resolution.
            const pieces = Math.max(1, Math.round(length / 1.2));
            for (let j = 0; j < pieces; j++) {
              const u = j / pieces, v = (j + 0.58) / pieces;
              const pa = { x: a.x + (b.x-a.x)*u, y: a.y+(b.y-a.y)*u, z: a.z+(b.z-a.z)*u };
              const pb = { x: a.x + (b.x-a.x)*v, y: a.y+(b.y-a.y)*v, z: a.z+(b.z-a.z)*v };
              segment(pa, pb, BLUE_WHITE);
            }
          }
          dashDist += length;
        }
      }
      if (p.blockedAt) {
        const c = p.blockedAt;
        segment({ x:c.x-0.65, y:c.y, z:c.z }, { x:c.x, y:c.y+0.85, z:c.z }, BLUE_WHITE);
        segment({ x:c.x, y:c.y+0.85, z:c.z }, { x:c.x+0.65, y:c.y, z:c.z }, BLUE_WHITE);
      }
    }
    const center = predictions[1];
    const end = center.blockedAt || center.points[center.points.length - 1];
    const radius = center.hit ? 1.65 : 1.25;
    for (let j = 0; j < 16; j++) {
      if (center.blocked && j % 2 === 1) continue;
      const a = j / 16 * Math.PI * 2, b = (j + 1) / 16 * Math.PI * 2;
      const pa = { x: end.x + Math.cos(a)*radius, y: end.y, z: end.z + Math.sin(a)*radius };
      const pb = { x: end.x + Math.cos(b)*radius, y: end.y, z: end.z + Math.sin(b)*radius };
      segment(pa, pb, center.blocked ? BLUE_WHITE : center.hit ? RED_LIGHT : RED);
    }
    state.predictions = predictions.map(p => ({
      blocked: p.blocked, hit: p.hit, blockedAt: p.blockedAt,
      points: p.points,
    }));
    state.blocked = predictions.some(p => p.blocked);
    state.hit = center.hit;
    geometry.setDrawRange(0, n);
    posAttr.clearUpdateRanges(); posAttr.addUpdateRange(0, n * 3); posAttr.needsUpdate = true;
    colAttr.clearUpdateRanges(); colAttr.addUpdateRange(0, n * 3); colAttr.needsUpdate = true;
  }

  return {
    lines, state, update, predict,
    setSide(side) { forcedSide = side; elapsed = 1; },
  };
}

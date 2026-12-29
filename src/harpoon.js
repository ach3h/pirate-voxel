import { obstacleContains, hullContact } from "./hullCollision.js";
import * as THREE from "three";
import { buildVoxelGeometry, loadVoxGeometry } from "./voxLoader.js";
import { sampleWaveAtWorld } from "./waves.js";
import { HARPOON_CFG } from "./balance.js";
import { audio } from "./audio.js";
import { createHarpoonEffects } from "./harpoonFx.js";

function buildVoxelHarpoonHead() {
  const voxels = [];
  const add = (x, y, z, color) => voxels.push({ x, y, z, color });
  const steel = 0xd4e2ea;
  const dark = 0x5c6f7c;
  // Shaft along -Z
  for (let z = -3; z <= 3; z++) add(0, 0, z, dark);
  // Barbed arrowhead at -Z
  add(0, 0, -4, steel);
  add(0, 0, -5, steel);
  add(-1, 0, -3, steel); add(1, 0, -3, steel);
  add(-2, 0, -2, steel); add(2, 0, -2, steel);
  add(0, 1, -3, steel);
  const geom = buildVoxelGeometry(voxels, 0.22, [0, 0, 0]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: 0x3b5263, emissiveIntensity: 0.35 });
  return new THREE.Mesh(geom, mat);
}

export function createHarpoonSystem(scene, callbacks = {}) {
  const N = HARPOON_CFG.segments; // 16 segments -> 17 nodes
  const linkGeom = new THREE.BoxGeometry(0.28, 0.28, 0.72);
  const linkMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    emissive: 0x2a3c48,
    emissiveIntensity: 0.35,
  });
  const MAX_VISUAL_LINKS = 256;
  const chainInst = new THREE.InstancedMesh(linkGeom, linkMat, MAX_VISUAL_LINKS);
  chainInst.count = N;
  let artChainLoaded = false;
  let artHeadLoaded = false;
  chainInst.frustumCulled = false;
  chainInst.renderOrder = 5;
  chainInst.visible = false;
  scene.add(chainInst);

  // R5g: readable steel cable ribbon. The voxel chain_link art is only ~1 voxel
  // (0.16 u) thick and every other link is rolled edge-on, so at 1/3 resolution it
  // collapses to a broken ~1 px dark dashed line. The ribbon keeps a minimum
  // on-screen width, a dark outline and a bright highlight, and ignores lighting so
  // it stays visible on storm nights.
  const RIBBON_COLS = 10; // flat bands: outline | steel | highlight | steel | outline (2 verts per band, no interpolation)
  const ribbonGeom = new THREE.BufferGeometry();
  const ribbonPos = new Float32Array((N + 1) * RIBBON_COLS * 3);
  const ribbonCol = new Float32Array((N + 1) * RIBBON_COLS * 3);
  ribbonGeom.setAttribute("position", new THREE.BufferAttribute(ribbonPos, 3).setUsage(THREE.DynamicDrawUsage));
  ribbonGeom.setAttribute("color", new THREE.BufferAttribute(ribbonCol, 3).setUsage(THREE.DynamicDrawUsage));
  {
    const idx = [];
    for (let i = 0; i < N; i++) {
      for (let c = 0; c < RIBBON_COLS - 1; c += 2) {
        const a0 = i * RIBBON_COLS + c, b0 = a0 + 1;
        const a1 = a0 + RIBBON_COLS, b1 = a1 + 1;
        idx.push(a0, a1, b0, b0, a1, b1);
      }
    }
    ribbonGeom.setIndex(idx);
  }
  const ribbonMat = new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    toneMapped: false, fog: false,
    // transparent pass: the sea is transparent and draws after all opaque objects,
    // so an opaque ribbon would be painted over (and tinted) by the water.
    transparent: true,
  });
  const ribbon = new THREE.Mesh(ribbonGeom, ribbonMat);
  ribbon.frustumCulled = false;
  ribbon.renderOrder = 20;
  ribbon.visible = false;
  scene.add(ribbon);
  const ribbonStats = { coreWorld: 0, outlineWorld: 0, worldPerPx: 0 };

  const headMesh = buildVoxelHarpoonHead();
  headMesh.visible = false;
  headMesh.renderOrder = 5;
  scene.add(headMesh);

  const voxReadyPromise = Promise.all([
    loadVoxGeometry("./assets/vox/props/chain_link.vox", { voxelSize: 0.16, axisMode: "ship" })
      .then((g) => {
        chainInst.geometry.dispose();
        chainInst.geometry = g;
        chainInst.material = new THREE.MeshLambertMaterial({
          vertexColors: true, emissive: 0x8495a3, emissiveIntensity: 0.65, side: THREE.DoubleSide,
        });
        linkMat.dispose();
        artChainLoaded = true;
        return true;
      }).catch((err) => {
        console.warn("[harpoon] chain fallback:", err.message);
        return false;
      }),
    loadVoxGeometry("./assets/vox/props/harpoon_head.vox", { voxelSize: 0.16, axisMode: "ship" })
      .then((g) => {
        headMesh.geometry.dispose();
        headMesh.material.dispose();
        headMesh.geometry = g;
        headMesh.material = new THREE.MeshLambertMaterial({
          vertexColors: true, emissive: 0x606b73, emissiveIntensity: 0.55, side: THREE.DoubleSide,
        });
        artHeadLoaded = true;
        return true;
      }).catch((err) => {
        console.warn("[harpoon] head fallback:", err.message);
        return false;
      }),
  ]);
  const headPosition = new THREE.Vector3();
  function newHeadOffset(pos, dir, len) {
    return headPosition.set(pos.x - dir.x * len, pos.y - dir.y * len, pos.z - dir.z * len);
  }
  const chainDir = new THREE.Vector3();
  const chainForward = new THREE.Vector3(0, 0, -1);
  const chainLengths = new Float32Array(N + 1);

  // Verlet nodes: N+1 points
  const nodes = [];
  for (let i = 0; i <= N; i++) {
    nodes.push({ x: 0, y: 1, z: 0, px: 0, py: 1, pz: 0 });
  }

  const state = {
    status: "ready", // "ready" | "flying" | "hooked" | "cooldown"
    cooldown: 0,
    tension: 0,      // 0 = slack, 1 = taut
    ropeLen: HARPOON_CFG.maxLen,
    reeling: false,

    // Projectile state
    hx: 0, hy: 1.0, hz: 0,
    hvx: 0, hvz: 0,
    heading: 0,
    traveled: 0,

    // Hooked target info
    targetType: null, // "ship" | "obstacle"
    targetRef: null,
    localOffX: 0,
    localOffZ: 0,
    localOffY: 1.25,

    // Miss / retract presentation
    retractT: 0,
    retractMiss: false,
    retractSplashed: false,
    retractFrom: null,
    pendingCd: 0,
    hookAge: 0,
  };

  const effects = createHarpoonEffects(scene);

  // Small voxel chips: sparks + wood splinters on hook, water drops on a miss.
  const chips = (() => {
    const MAX = 96;
    const geom = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    const mesh = new THREE.InstancedMesh(geom, mat, MAX);
    mesh.frustumCulled = false;
    mesh.renderOrder = 21;
    mesh.count = 0;
    mesh.material.depthTest = false;
    scene.add(mesh);
    const list = [];
    const d = new THREE.Object3D();
    const col = new THREE.Color();
    const stats = { spark: 0, wood: 0, splash: 0 };
    function add(kind, x, y, z, vx, vy, vz, life, size, hex) {
      if (list.length >= MAX) list.shift();
      list.push({ kind, x, y, z, vx, vy, vz, life, maxLife: life, size, hex });
      stats[kind]++;
    }
    function burst(x, y, z) {
      for (let i = 0; i < 10; i++) {
        const a = Math.random() * Math.PI * 2, sp = 4 + Math.random() * 7;
        add("spark", x, y, z, Math.cos(a) * sp, 3 + Math.random() * 6, Math.sin(a) * sp,
          0.25 + Math.random() * 0.2, 0.22 + Math.random() * 0.12, i % 3 ? 0xffd36a : 0xfff4c2);
      }
      for (let i = 0; i < 8; i++) {
        const a = Math.random() * Math.PI * 2, sp = 2.5 + Math.random() * 5;
        add("wood", x, y, z, Math.cos(a) * sp, 3 + Math.random() * 5, Math.sin(a) * sp,
          0.55 + Math.random() * 0.35, 0.28 + Math.random() * 0.18, i % 2 ? 0x9a6232 : 0xc48a4a);
      }
    }
    function splash(x, y, z) {
      for (let i = 0; i < 14; i++) {
        const a = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 4;
        add("splash", x, y + 0.2, z, Math.cos(a) * sp, 4 + Math.random() * 5, Math.sin(a) * sp,
          0.5 + Math.random() * 0.3, 0.3 + Math.random() * 0.2, i % 2 ? 0xe8fbff : 0xbfeeff);
      }
    }
    function update(dt) {
      let k = 0;
      for (let i = list.length - 1; i >= 0; i--) {
        const p = list[i];
        p.life -= dt;
        if (p.life <= 0) { list.splice(i, 1); continue; }
        p.vy -= (p.kind === "spark" ? 14 : 22) * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      }
      for (const p of list) {
        const f = Math.max(0.25, p.life / p.maxLife);
        d.position.set(p.x, p.y, p.z);
        d.rotation.set(p.life * 5, p.life * 3, 0);
        d.scale.setScalar(p.size * (0.6 + 0.4 * f) * (p.kind === "wood" ? 1.3 : 1));
        d.updateMatrix();
        mesh.setMatrixAt(k, d.matrix);
        col.setHex(p.hex, THREE.NoColorSpace);
        mesh.setColorAt(k, col);
        k++;
      }
      mesh.count = k;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    function clear() { list.length = 0; mesh.count = 0; }
    return { burst, splash, update, clear, stats, mesh };
  })();
  let dragFxTimer = 0;
  let currentWeather = null;
  let currentTime = 0;
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  function hullLength(ship) {
    const art = ship.hullMesh?.geometry.userData.art;
    if (art?.hull_length_vox && art.voxelSize) return art.hull_length_vox * art.voxelSize;
    return (ship.radius || 2) * 3;
  }
  // Reeling stops at ~1.5 player hull lengths so a readable length of cable always remains.
  function minRopeLen(playerShip) {
    return Math.max(HARPOON_CFG.minLen, hullLength(playerShip) * 1.5);
  }

  // Keep the hooked enemy from overlapping the player: hull clearance of at least 1 u,
  // and never let the hulls interpenetrate while dragging or reeling.
  function separateHookedShips(player, enemy) {
    const c = hullContact(player, enemy);
    const gap = -c.overlap; // >0 when separated
    const minGap = 1.0;
    // Also keep the ships far enough apart that a visible stretch of cable remains
    // even when the rope is slack (e.g. the player sails toward the hooked ship).
    const cd = Math.hypot(enemy.x - player.x, enemy.z - player.z);
    const minCenter = minRopeLen(player) * 0.8;
    let push = gap < minGap ? minGap - gap : 0;
    if (cd < minCenter) push = Math.max(push, minCenter - cd);
    if (push <= 0) return;
    const invP = 1 / player.mass, invE = 1 / enemy.mass;
    const sum = invP + invE;
    // contact normal points from player toward enemy
    player.x -= c.nx * push * (invP / sum);
    player.z -= c.nz * push * (invP / sum);
    enemy.x += c.nx * push * (invE / sum);
    enemy.z += c.nz * push * (invE / sum);
    // cancel closing velocity along the normal
    const vn = (enemy.vx - player.vx) * c.nx + (enemy.vz - player.vz) * c.nz;
    if (vn < 0) {
      player.vx += c.nx * vn * (invP / sum);
      player.vz += c.nz * vn * (invP / sum);
      enemy.vx -= c.nx * vn * (invE / sum);
      enemy.vz -= c.nz * vn * (invE / sum);
    }
  }

  function getAnchorWorld(ship) {
    const sinH = Math.sin(ship.heading);
    const cosH = Math.cos(ship.heading);
    // Bow harpoon launcher
    const art = ship.hullMesh?.geometry.userData.art;
    const bow = art?.hull_bounds_vox
      ? (art.hull_bounds_vox.max_exclusive[0] - art.origin_vox[0]) * art.voxelSize
      : 4.2;
    return {
      x: ship.x - sinH * bow,
      y: ship.group.position.y + 1.35,
      z: ship.z - cosH * bow,
    };
  }

  function getHookWorld() {
    if (state.status === "flying" || state.status === "retracting") {
      return { x: state.hx, y: state.hy, z: state.hz };
    }
    if (state.status === "hooked" && state.targetRef) {
      if (state.targetType === "ship") {
        const tgt = state.targetRef;
        const cs = Math.cos(tgt.heading);
        const sn = Math.sin(tgt.heading);
        const wx = tgt.x + state.localOffX * cs - state.localOffZ * sn;
        const wz = tgt.z + state.localOffX * sn + state.localOffZ * cs;
        return { x: wx, y: tgt.group.position.y + (state.localOffY ?? 1.25), z: wz };
      } else {
        return {
          x: state.targetRef.x + state.localOffX,
          y: 1.4,
          z: state.targetRef.z + state.localOffZ,
        };
      }
    }
    return { x: 0, y: 0, z: 0 };
  }

  function initChainNodes(a, b) {
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const x = a.x + (b.x - a.x) * f;
      const y = a.y + (b.y - a.y) * f;
      const z = a.z + (b.z - a.z) * f;
      nodes[i].x = nodes[i].px = x;
      nodes[i].y = nodes[i].py = y;
      nodes[i].z = nodes[i].pz = z;
    }
  }

  function fire(playerShip, targetWorldX, targetWorldZ) {
    if (state.status !== "ready" || state.cooldown > 0) return false;
    const anchor = getAnchorWorld(playerShip);
    const dx = targetWorldX - anchor.x;
    const dz = targetWorldZ - anchor.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return false;

    const dirX = dx / len;
    const dirZ = dz / len;
    state.status = "flying";
    state.hx = anchor.x;
    state.hy = anchor.y;
    state.hz = anchor.z;
    state.hvx = dirX * HARPOON_CFG.speed;
    state.hvz = dirZ * HARPOON_CFG.speed;
    state.heading = Math.atan2(-dirX, -dirZ);
    state.traveled = 0;
    state.tension = 0;
    state.targetRef = null;
    state.targetType = null;

    initChainNodes(anchor, { x: anchor.x + dirX * 1.5, y: anchor.y, z: anchor.z + dirZ * 1.5 });
    chainInst.visible = true;
    headMesh.visible = true;
    audio.play("launch");
    return true;
  }

  function hideCable() {
    chainInst.visible = false;
    ribbon.visible = false;
    headMesh.visible = false;
  }

  // Start pulling the cable back to the launcher; cooldown begins once it is back.
  function beginRetract(isMiss) {
    if (state.status === "hooked" && state.targetType === "ship" && state.targetRef) {
      state.targetRef.isDragged = false;
    }
    const end = getHookWorld();
    state.retractFrom = {
      x: state.status === "flying" || isMiss ? state.hx : end.x,
      y: state.status === "flying" || isMiss ? state.hy : end.y,
      z: state.status === "flying" || isMiss ? state.hz : end.z,
      nodes: nodes.map((n) => ({ x: n.x, y: n.y, z: n.z })),
    };
    state.status = "retracting";
    state.retractT = 0;
    state.retractMiss = Boolean(isMiss);
    state.retractSplashed = false;
    state.pendingCd = isMiss ? HARPOON_CFG.cdMiss : HARPOON_CFG.cdHit;
    state.tension = 0;
    state.reeling = false;
    state.targetRef = null;
    state.targetType = null;
    dragFxTimer = 0;
    headMesh.visible = true;
    ribbon.visible = true;
    if (!isMiss) audio.play("release");
  }

  function release(isMiss = false) {
    if (state.status === "ready" || state.status === "cooldown" || state.status === "retracting") return false;
    beginRetract(isMiss);
    return true;
  }

  function update(dt, t, playerShip, enemies, obstacles, weather, reelingInput) {
    effects.update(dt);
    chips.update(dt);
    currentWeather = weather;
    currentTime = t;
    if (state.status === "cooldown") {
      state.cooldown = Math.max(0, state.cooldown - dt);
      if (state.cooldown <= 0) state.status = "ready";
      return;
    }
    if (state.status === "ready") return;

    const anchor = getAnchorWorld(playerShip);

    // 1) Flying phase
    if (state.status === "flying") {
      const stepDist = HARPOON_CFG.speed * dt;
      state.hx += state.hvx * dt;
      state.hz += state.hvz * dt;
      state.traveled += stepDist;
      const w = sampleWaveAtWorld(state.hx, state.hz, t, 2, weather.ampScale, weather.speedScale);
      state.hy = Math.max(w.y + 0.7, anchor.y);

      // Check hit against enemy ships
      for (const e of enemies) {
        if (e.sinking || e.dead || !e.group.visible) continue;
        const d = Math.hypot(state.hx - e.x, state.hz - e.z);
        if (d <= e.radius + 1.0) {
          state.status = "hooked";
          state.targetType = "ship";
          state.targetRef = e;
          e.isDragged = true;
          state.hookAge = 0;
          // Store hit offset in enemy local frame; pull the point inward so the
          // harpoon head is embedded in the hull rather than floating beside it.
          let rx = state.hx - e.x;
          let rz = state.hz - e.z;
          const rd = Math.hypot(rx, rz);
          if (rd > 1e-4) {
            const embed = Math.min(rd, Math.max(0.35, e.radius * 0.45));
            rx -= rx / rd * embed;
            rz -= rz / rd * embed;
          }
          // A visible tug: the enemy jerks toward the player at the moment of hooking.
          if (rd > 1e-4) {
            const jx = (anchor.x - e.x), jz = (anchor.z - e.z);
            const jd = Math.hypot(jx, jz) || 1;
            e.vx += jx / jd * 5.5;
            e.vz += jz / jd * 5.5;
          }
          const cs = Math.cos(-e.heading);
          const sn = Math.sin(-e.heading);
          state.localOffX = rx * cs - rz * sn;
          state.localOffZ = rx * sn + rz * cs;
          state.localOffY = Math.max(0.6, state.hy - e.group.position.y);
          state.hx = e.x + rx; state.hz = e.z + rz;
          const distNow = Math.hypot(e.x - anchor.x, e.z - anchor.z);
          state.ropeLen = Math.max(minRopeLen(playerShip), Math.min(HARPOON_CFG.maxLen, distNow + 2.5));
          effects.spawn("hit", state.hx, state.hy + 0.3, state.hz);
          chips.burst(state.hx, state.hy + 0.4, state.hz);
          audio.play("hook");
          callbacks.onFeedback?.(0.18);
          if (callbacks.onHook) callbacks.onHook(e.name, state.hx, state.hy + 1.5, state.hz);
          break;
        }
      }

      // Check hit against islands/reefs (allows whipping around rocks!)
      if (state.status === "flying") {
        for (const obs of obstacles) {
          if (obstacleContains(obs, state.hx, state.hz, 0.6)) {
            state.status = "hooked";
            state.targetType = "obstacle";
            state.targetRef = obs;
            state.localOffX = state.hx - obs.x;
            state.localOffZ = state.hz - obs.z;
            const distNow = Math.hypot(state.hx - anchor.x, state.hz - anchor.z);
            state.ropeLen = Math.max(HARPOON_CFG.minLen, Math.min(HARPOON_CFG.maxLen, distNow + 2.0));
            effects.spawn("hit", state.hx, state.hy + 0.3, state.hz);
            audio.play("hook");
            if (callbacks.onHook) callbacks.onHook(obs.name, state.hx, state.hy + 1.5, state.hz);
            break;
          }
        }
      }

      if (state.status === "flying" && state.traveled >= HARPOON_CFG.range) {
        beginRetract(true);
      }
    }

    // 1b) Miss / release: head drops into the sea (miss), splashes, cable reels back.
    if (state.status === "retracting") {
      state.retractT += dt;
      const from = state.retractFrom;
      const dropT = state.retractMiss ? 0.28 : 0;
      if (state.retractMiss && state.retractT < dropT) {
        const f = state.retractT / dropT;
        const w = sampleWaveAtWorld(from.x, from.z, t, 1, weather.ampScale, weather.speedScale);
        state.hx = from.x; state.hz = from.z;
        state.hy = from.y + (w.y + 0.1 - from.y) * f * f;
      } else {
        if (state.retractMiss && !state.retractSplashed) {
          state.retractSplashed = true;
          const w = sampleWaveAtWorld(from.x, from.z, t, 1, weather.ampScale, weather.speedScale);
          state.hy = w.y + 0.1;
          chips.splash(from.x, w.y, from.z);
          audio.play("splash");
        }
        const pullT = 0.42;
        const f = Math.min(1, (state.retractT - dropT) / pullT);
        const ease = f * f * (3 - 2 * f);
        const w = sampleWaveAtWorld(from.x, from.z, t, 1, weather.ampScale, weather.speedScale);
        const sx = state.retractMiss ? from.x : from.x;
        const sy = state.retractMiss ? w.y + 0.25 : from.y;
        state.hx = sx + (anchor.x - sx) * ease;
        state.hz = from.z + (anchor.z - from.z) * ease;
        state.hy = sy + (anchor.y - sy) * ease;
        if (f >= 1) {
          state.status = "cooldown";
          state.cooldown = state.pendingCd;
          hideCable();
          return;
        }
      }
    }

    // 2) Hooked phase: reeling, tension, ship dragging & whipping boost
    if (state.status === "hooked") {
      if (state.targetType === "ship" && (!state.targetRef || state.targetRef.sinking || state.targetRef.dead)) {
        release(false);
        return;
      }

      state.reeling = Boolean(reelingInput);
      if (state.reeling) {
        state.ropeLen = Math.max(minRopeLen(playerShip), state.ropeLen - HARPOON_CFG.reelSpeed * dt);
      }

      const hook = getHookWorld();
      const dx = hook.x - anchor.x;
      const dz = hook.z - anchor.z;
      const dist = Math.hypot(dx, dz) || 1e-4;
      const dirX = dx / dist;
      const dirZ = dz / dist;

      // Slack vs taut tension
      const stretch = dist - state.ropeLen;
      state.tension = Math.max(0, Math.min(1, stretch / HARPOON_CFG.tensionNormDist));

      if (stretch > 0) {
        const pull = stretch * HARPOON_CFG.stiffness * 12.0; // spring-like impulse force
        if (state.targetType === "ship") {
          const tgt = state.targetRef;
          const invM1 = 1.0 / playerShip.mass;
          const invM2 = 1.0 / tgt.mass;
          const invSum = invM1 + invM2;
          // Drag enemy ship strongly while applying reaction on player
          playerShip.vx += dirX * pull * (invM1 / invSum) * dt;
          playerShip.vz += dirZ * pull * (invM1 / invSum) * dt;
          tgt.vx -= dirX * pull * (invM2 / invSum) * dt;
          tgt.vz -= dirZ * pull * (invM2 / invSum) * dt;
          // Slight steering pull so dragged ship swings smoothly
          tgt.isDragged = true;
        } else {
          // Hooked onto static island/reef: player whips around it!
          playerShip.vx += dirX * pull * dt;
          playerShip.vz += dirZ * pull * dt;
        }

        // Tangential whipping boost when taut
        const tanX = -dirZ;
        const tanZ = dirX;
        const playerTanV = playerShip.vx * tanX + playerShip.vz * tanZ;
        const tanSign = playerTanV >= 0 ? 1 : -1;
        const boost = HARPOON_CFG.whipBoost + (state.reeling ? HARPOON_CFG.reelTangentialBoost : 0);
        playerShip.vx += tanX * tanSign * boost * dt;
        playerShip.vz += tanZ * tanSign * boost * dt;
      }

      state.heading = Math.atan2(-dirX, -dirZ);
    }

    if (state.status === "hooked") state.hookAge += dt;
    if (state.status === "hooked" && state.targetType === "ship" && state.targetRef && !state.targetRef.sinking) {
      separateHookedShips(playerShip, state.targetRef);
    }

    // 3) 16-segment Verlet chain integration (natural slack sag + lateral sway)
    const hookPos = getHookWorld();
    const totalDist = Math.hypot(hookPos.x - anchor.x, hookPos.z - anchor.z);
    const curSegLen = Math.max(0.35, Math.max(totalDist, state.status === "hooked" ? state.ropeLen : totalDist) / N);
    const damp = HARPOON_CFG.verletDamping;
    const slackAmount = state.status === "hooked" ? Math.max(0, 1.0 - state.tension) : 0.15;

    for (let i = 1; i < N; i++) {
      const n = nodes[i];
      const vx = (n.x - n.px) * damp;
      const vy = (n.y - n.py) * damp;
      const vz = (n.z - n.pz) * damp;
      n.px = n.x; n.py = n.y; n.pz = n.z;
      // Gravity sag + gentle lateral catenary droop when slack so curve is clearly readable from 65° top-down
      n.x += vx;
      n.y += vy - (9.5 + slackAmount * 12.0) * dt * dt;
      n.z += vz + slackAmount * 6.5 * dt * dt;
    }

    // Pin endpoints & solve distance constraints (6 iterations)
    for (let iter = 0; iter < 6; iter++) {
      nodes[0].x = anchor.x; nodes[0].y = anchor.y; nodes[0].z = anchor.z;
      nodes[N].x = hookPos.x; nodes[N].y = hookPos.y; nodes[N].z = hookPos.z;
      for (let i = 0; i < N; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dz = b.z - a.z;
        const d = Math.hypot(dx, dy, dz) || 1e-4;
        const diff = (d - curSegLen) / d;
        const wA = i === 0 ? 0 : 0.5;
        const wB = i + 1 === N ? 0 : 0.5;
        a.x += dx * diff * wA; a.y += dy * diff * wA; a.z += dz * diff * wA;
        b.x -= dx * diff * wB; b.y -= dy * diff * wB; b.z -= dz * diff * wB;
      }
    }

    // Keep chain above wave surface so it never hides underwater
    for (let i = 1; i < N; i++) {
      const n = nodes[i];
      const w = sampleWaveAtWorld(n.x, n.z, t, 1, weather.ampScale, weather.speedScale);
      if (n.y < w.y + 0.25) n.y = w.y + 0.25;
    }

    if (state.status === "retracting") {
      // Blend the previous cable shape toward the straight line anchor->head while
      // the head is pulled back, so the cable visibly shortens as it is reeled in.
      const from = state.retractFrom;
      const dropT = state.retractMiss ? 0.28 : 0;
      const f = Math.max(0, Math.min(1, (state.retractT - dropT) / 0.42));
      const ease = f * f * (3 - 2 * f);
      for (let i = 0; i <= N; i++) {
        const q = i / N;
        const o = from.nodes[i];
        const lx = anchor.x + (state.hx - anchor.x) * q;
        const ly = anchor.y + (state.hy - anchor.y) * q;
        const lz = anchor.z + (state.hz - anchor.z) * q;
        const n = nodes[i];
        n.x = n.px = o.x + (lx - o.x) * ease;
        n.y = n.py = o.y + (ly - o.y) * ease;
        n.z = n.pz = o.z + (lz - o.z) * ease;
      }
      nodes[0].x = anchor.x; nodes[0].y = anchor.y; nodes[0].z = anchor.z;
      nodes[N].x = state.hx; nodes[N].y = state.hy; nodes[N].z = state.hz;
    } else if (state.status === "hooked" && state.hookAge < 0.45) {
      // Right after hooking the cable is loose: exaggerate the sag briefly, then it tightens.
      const k = 1 - state.hookAge / 0.45;
      for (let i = 1; i < N; i++) {
        const n = nodes[i];
        const q = i / N;
        n.y -= Math.sin(q * Math.PI) * 0.9 * k;
      }
    }

    if (artChainLoaded) {
      chainLengths[0] = 0;
      for (let i = 0; i < N; i++) {
        const a = nodes[i], b = nodes[i + 1];
        chainLengths[i + 1] = chainLengths[i] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      }
      const headLength = artHeadLoaded ? -headMesh.geometry.boundingBox.min.z : 0;
      const total = Math.max(0, chainLengths[N] - headLength);
      const art = chainInst.geometry.userData.art;
      const voxel = art?.voxelSize || 0.16;
      const enlarge = 1.15;
      const nominal = (art?.recommended_spacing_vox || 3) * voxel * enlarge;
      const count = Math.max(1, Math.min(MAX_VISUAL_LINKS, Math.ceil(total / nominal)));
      const spacing = total / count;
      tmpColor.setRGB(
        state.tension > 0.55 ? 1.25 : 1.0,
        state.tension > 0.55 ? 1.3 : 1.0,
        state.tension > 0.55 ? 1.35 : 1.0
      );
      let seg = 0;
      for (let i = 0; i < count; i++) {
        const distance = (i + 0.5) * spacing;
        while (seg < N - 1 && chainLengths[seg + 1] < distance) seg++;
        const a = nodes[seg], b = nodes[seg + 1];
        const len = chainLengths[seg + 1] - chainLengths[seg];
        const f = len > 1e-6 ? (distance - chainLengths[seg]) / len : 0;
        dummy.position.set(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f);
        chainDir.set(b.x - a.x, b.y - a.y, b.z - a.z);
        if (chainDir.lengthSq() < 1e-10) chainDir.copy(chainForward);
        else chainDir.normalize();
        dummy.quaternion.setFromUnitVectors(chainForward, chainDir);
        if (i % 2) dummy.rotateZ(Math.PI * 0.5);
        dummy.scale.set(enlarge, enlarge, total > 0 ? spacing / (3 * voxel) : enlarge);
        dummy.updateMatrix();
        chainInst.setMatrixAt(i, dummy.matrix);
        chainInst.setColorAt(i, tmpColor);
      }
      chainInst.count = count;
    } else {
      // 4) Update InstancedMesh chain links & harpoon spearhead
      const linkHex = state.tension > 0.55 ? 0xdbe8f0 : (state.tension > 0.15 ? 0x8ea4b5 : 0x566978);
      tmpColor.setHex(linkHex, THREE.NoColorSpace);

      for (let i = 0; !artChainLoaded && i < N; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5;
        const mz = (a.z + b.z) * 0.5;
        const segD = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

        dummy.position.set(mx, my, mz);
        dummy.lookAt(b.x, b.y, b.z);
        // Alternate link roll by 90 deg for real chain look
        dummy.rotateZ((i % 2) * (Math.PI * 0.5));
        dummy.scale.set(1.0, 1.0, Math.max(0.4, segD / 0.65));
        dummy.updateMatrix();
        chainInst.setMatrixAt(i, dummy.matrix);
        chainInst.setColorAt(i, tmpColor);
      }
      chainInst.instanceMatrix.needsUpdate = true;
      if (chainInst.instanceColor) chainInst.instanceColor.needsUpdate = true;

    }
    headMesh.position.set(hookPos.x, hookPos.y, hookPos.z);
    headMesh.rotation.set(0, state.heading, 0);
    if (artHeadLoaded) {
      const a = nodes[N - 1], b = nodes[N];
      chainDir.set(b.x - a.x, b.y - a.y, b.z - a.z);
      if (chainDir.lengthSq() > 1e-8) {
        chainDir.normalize();
        // Place the tip at the collision point, keeping the chain attached to the tail.
        const headLength = -headMesh.geometry.boundingBox.min.z;
        headMesh.position.copy(newHeadOffset(hookPos, chainDir, headLength));
        headMesh.quaternion.setFromUnitVectors(chainForward, chainDir);
      }
    }

    chainInst.visible = false;
    updateRibbon(anchor);

    if (state.status === "hooked" && (state.tension > 0.05 || state.reeling)) {
      if (state.reeling) audio.play("reel");
      dragFxTimer -= dt;
      if (dragFxTimer <= 0) {
        dragFxTimer = 0.16;
        const target = state.targetType === "ship" ? state.targetRef : playerShip;
        const side = (effects.stats.drag % 2 === 0 ? 1 : -1) * 1.3;
        const dx = hookPos.x - anchor.x, dz = hookPos.z - anchor.z;
        const d = Math.hypot(dx, dz) || 1;
        const x = target.x - dz / d * side;
        const z = target.z + dx / d * side;
        const w = sampleWaveAtWorld(x, z, currentTime, 2, currentWeather.ampScale, currentWeather.speedScale);
        effects.spawn("drag", x, w.y + 1.0, z);
      }
    } else {
      dragFxTimer = 0;
    }
  }

  let viewCamera = null;
  let viewCanvas = null;
  const ribSide = new THREE.Vector3();
  const ribTan = new THREE.Vector3();
  const ribCol = new THREE.Color();
  const OUTLINE = 0x141a20;
  function viewDirTo(p, out) {
    if (!viewCamera) return out.set(0, -1, 0);
    if (viewCamera.isPerspectiveCamera) return out.copy(viewCamera.position).sub(p).normalize();
    return out.set(0, 0, 1).applyQuaternion(viewCamera.quaternion);
  }
  const ribP = new THREE.Vector3();
  const ribV = new THREE.Vector3();
  function updateRibbon() {
    const active = state.status === "flying" || state.status === "hooked" || state.status === "retracting";
    ribbon.visible = active;
    if (!active) return;
    // World units per final (CSS) screen pixel at the cable.
    let worldPerPx = 0.075;
    if (viewCamera) {
      const h = (viewCanvas && viewCanvas.clientHeight) || window.innerHeight || 720;
      ribP.set(nodes[N >> 1].x, nodes[N >> 1].y, nodes[N >> 1].z);
      if (viewCamera.isPerspectiveCamera) {
        const dist = viewCamera.position.distanceTo(ribP);
        worldPerPx = 2 * dist * Math.tan(THREE.MathUtils.degToRad(viewCamera.fov) * 0.5) / h;
      } else {
        worldPerPx = (viewCamera.top - viewCamera.bottom) / viewCamera.zoom / h;
      }
    }
    // Core ~3.4 final px, dark outline ~1.5 final px on each side (total ~6.4 px).
    // Low-res pixel = 3 final px; outline must be >= ~1 low-res px to survive sampling.
    const coreHalf = Math.max(0.2, worldPerPx * 3.4);
    const outHalf = coreHalf + Math.max(0.15, worldPerPx * 3.0);
    ribbonStats.coreWorld = coreHalf * 2;
    ribbonStats.outlineWorld = outHalf * 2;
    ribbonStats.worldPerPx = worldPerPx;

    const taut = state.status === "hooked" ? state.tension : 0;
    const steel = [0x8d9aa7, 0x9aa7b4, 0xb6c2cc];
    const bright = [0xc9d4dd, 0xd8e2ea, 0xebf1f5];
    const mix = Math.min(1, taut * 1.2);
    const cols = [];
    for (let c = 0; c < 3; c++) {
      ribCol.setHex(steel[c], THREE.NoColorSpace);
      const b = new THREE.Color().setHex(bright[c], THREE.NoColorSpace);
      ribCol.lerp(b, mix);
      cols.push(ribCol.clone());
    }
    const outline = new THREE.Color().setHex(OUTLINE, THREE.NoColorSpace);
    const hi = coreHalf * 0.34;
    const offsets = [-outHalf, -coreHalf, -coreHalf, -hi, -hi, hi, hi, coreHalf, coreHalf, outHalf];
    const colIdx = [null, null, 0, 0, 2, 2, 1, 1, null, null];
    for (let i = 0; i <= N; i++) {
      const n = nodes[i];
      const a = nodes[Math.max(0, i - 1)], b = nodes[Math.min(N, i + 1)];
      ribTan.set(b.x - a.x, b.y - a.y, b.z - a.z);
      if (ribTan.lengthSq() < 1e-10) ribTan.set(0, 0, -1);
      ribTan.normalize();
      ribP.set(n.x, n.y, n.z);
      viewDirTo(ribP, ribV);
      ribSide.crossVectors(ribTan, ribV);
      if (ribSide.lengthSq() < 1e-8) ribSide.set(-ribTan.z, 0, ribTan.x);
      ribSide.normalize();
      // Lift slightly toward the camera so the cable reads on top of decks and waves.
      for (let c = 0; c < RIBBON_COLS; c++) {
        const o = (i * RIBBON_COLS + c) * 3;
        ribbonPos[o] = n.x + ribSide.x * offsets[c] + ribV.x * 0.15;
        ribbonPos[o + 1] = n.y + ribSide.y * offsets[c] + ribV.y * 0.15;
        ribbonPos[o + 2] = n.z + ribSide.z * offsets[c] + ribV.z * 0.15;
        const cc = colIdx[c] === null ? outline : cols[colIdx[c]];
        ribbonCol[o] = cc.r; ribbonCol[o + 1] = cc.g; ribbonCol[o + 2] = cc.b;
      }
    }
    ribbonGeom.attributes.position.needsUpdate = true;
    ribbonGeom.attributes.color.needsUpdate = true;
    ribbonGeom.computeBoundingSphere();
  }

  return {
    state,
    nodes,
    effects,
    voxReadyPromise,
    chainInst,
    ribbon,
    ribbonStats,
    headMesh,
    get artLoaded() { return { chain: artChainLoaded, head: artHeadLoaded }; },
    fire,
    release,
    setView(camera, canvas) { viewCamera = camera; viewCanvas = canvas || null; },
    chips,
    update,
    reset() {
      if (state.status === "hooked" && state.targetType === "ship" && state.targetRef) {
        state.targetRef.isDragged = false;
      }
      state.status = "ready";
      state.cooldown = 0;
      state.tension = 0;
      state.reeling = false;
      state.targetRef = null;
      state.targetType = null;
      chainInst.visible = false;
      ribbon.visible = false;
      headMesh.visible = false;
      effects.clear();
      chips.clear();
      dragFxTimer = 0;
    },
  };
}

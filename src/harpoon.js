import { obstacleContains } from "./hullCollision.js";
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
  };

  const effects = createHarpoonEffects(scene);
  let dragFxTimer = 0;
  let currentWeather = null;
  let currentTime = 0;
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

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
    if (state.status === "flying") {
      return { x: state.hx, y: state.hy, z: state.hz };
    }
    if (state.status === "hooked" && state.targetRef) {
      if (state.targetType === "ship") {
        const tgt = state.targetRef;
        const cs = Math.cos(tgt.heading);
        const sn = Math.sin(tgt.heading);
        const wx = tgt.x + state.localOffX * cs - state.localOffZ * sn;
        const wz = tgt.z + state.localOffX * sn + state.localOffZ * cs;
        return { x: wx, y: tgt.group.position.y + 1.25, z: wz };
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

  function release(isMiss = false) {
    if (state.status === "hooked" && state.targetType === "ship" && state.targetRef) {
      state.targetRef.isDragged = false;
    }
    if (state.status === "ready" || state.status === "cooldown") return false;
    state.status = "cooldown";
    state.cooldown = isMiss ? HARPOON_CFG.cdMiss : HARPOON_CFG.cdHit;
    audio.play("release");
    dragFxTimer = 0;
    state.tension = 0;
    state.reeling = false;
    state.targetRef = null;
    state.targetType = null;
    chainInst.visible = false;
    headMesh.visible = false;
    return true;
  }

  function update(dt, t, playerShip, enemies, obstacles, weather, reelingInput) {
    effects.update(dt);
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
          // Store hit offset in enemy local frame
          const rx = state.hx - e.x;
          const rz = state.hz - e.z;
          const cs = Math.cos(-e.heading);
          const sn = Math.sin(-e.heading);
          state.localOffX = rx * cs - rz * sn;
          state.localOffZ = rx * sn + rz * cs;
          const distNow = Math.hypot(e.x - anchor.x, e.z - anchor.z);
          state.ropeLen = Math.max(HARPOON_CFG.minLen, Math.min(HARPOON_CFG.maxLen, distNow + 2.5));
          effects.spawn("hit", state.hx, state.hy + 0.3, state.hz);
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
        release(true);
        return;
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
        state.ropeLen = Math.max(HARPOON_CFG.minLen, state.ropeLen - HARPOON_CFG.reelSpeed * dt);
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

  return {
    state,
    nodes,
    effects,
    voxReadyPromise,
    chainInst,
    headMesh,
    get artLoaded() { return { chain: artChainLoaded, head: artHeadLoaded }; },
    fire,
    release,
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
      headMesh.visible = false;
      effects.clear();
      dragFxTimer = 0;
    },
  };
}

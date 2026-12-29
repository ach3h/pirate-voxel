import * as THREE from "three";
import { loadVoxGeometry } from "./voxLoader.js";
import { sampleWaveAtWorld } from "./waves.js";
import { CANNON_CFG } from "./balance.js";

export function createCombatSystem(scene) {
  // Fallback box geometries while .vox particles load
  let ballGeom = new THREE.BoxGeometry(0.42, 0.42, 0.42);
  let smokeGeoms = [new THREE.BoxGeometry(0.7, 0.7, 0.7)];
  let splashGeoms = [new THREE.BoxGeometry(0.55, 0.75, 0.55)];
  let explosionGeoms = [new THREE.BoxGeometry(0.95, 0.95, 0.95)];
  let debrisGeom = new THREE.BoxGeometry(0.35, 0.25, 0.55);

  const ballMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const fallbackBallMat = new THREE.MeshLambertMaterial({ color: 0x22262e });
  const voxMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const fallbackSmokeMat = new THREE.MeshLambertMaterial({ color: 0xe6eef2 });
  const fallbackSplashMat = new THREE.MeshLambertMaterial({ color: 0xe6fcff });
  const fallbackExpMat = new THREE.MeshLambertMaterial({ color: 0xff8c38, emissive: 0xff5500, emissiveIntensity: 0.6 });
  const fallbackDebrisMat = new THREE.MeshLambertMaterial({ color: 0x8a542d });

  let voxParticlesLoaded = false;

  const voxReadyPromise = (async () => {
    try {
      const [
        cBall,
        sm0, sm1, sm2, sm3,
        sp0, sp1, sp2,
        ex0, ex1, ex2, ex3, ex4,
        deb,
      ] = await Promise.all([
        loadVoxGeometry("./assets/vox/particles/particle_cannonball.vox", { voxelSize: 0.08 }),
        loadVoxGeometry("./assets/vox/particles/particle_smoke_0.vox", { voxelSize: 0.13 }),
        loadVoxGeometry("./assets/vox/particles/particle_smoke_1.vox", { voxelSize: 0.14 }),
        loadVoxGeometry("./assets/vox/particles/particle_smoke_2.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/particles/particle_smoke_3.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/particles/particle_splash_0.vox", { voxelSize: 0.14 }),
        loadVoxGeometry("./assets/vox/particles/particle_splash_1.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/particles/particle_splash_2.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/particles/particle_explosion_0.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/particles/particle_explosion_1.vox", { voxelSize: 0.16 }),
        loadVoxGeometry("./assets/vox/particles/particle_explosion_2.vox", { voxelSize: 0.16 }),
        loadVoxGeometry("./assets/vox/particles/particle_explosion_3.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/particles/particle_explosion_4.vox", { voxelSize: 0.14 }),
        loadVoxGeometry("./assets/vox/particles/particle_debris.vox", { voxelSize: 0.11 }),
      ]);
      ballGeom = cBall;
      smokeGeoms = [sm0, sm1, sm2, sm3];
      splashGeoms = [sp0, sp1, sp2];
      explosionGeoms = [ex0, ex1, ex2, ex3, ex4];
      debrisGeom = deb;
      voxParticlesLoaded = true;
      return true;
    } catch (err) {
      console.warn("[combat] .vox particle load fallback:", err.message);
      return false;
    }
  })();

  const trailMat = new THREE.LineBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0.72 });

  const pendingShots = []; // queued staggered gun firings
  const balls = [];        // active 3D cannonballs
  const fxList = [];       // active voxel smoke / splash / explosion / debris meshes

  const state = {
    portCd: 0,
    stbdCd: 0,
    stats: {
      fired: 0,
      hits: 0,
      blocked: 0,
      splashed: 0,
      lastEvent: "",
    },
  };

  function spawnFx({ kind, x, y, z, vx = 0, vy = 0, vz = 0, gravity = 0, maxLife = 0.5, scale = 1.0, spin = 0 }) {
    let geoms;
    let mat;
    if (kind === "smoke") {
      geoms = smokeGeoms;
      mat = voxParticlesLoaded ? voxMat : fallbackSmokeMat;
    } else if (kind === "splash") {
      geoms = splashGeoms;
      mat = voxParticlesLoaded ? voxMat : fallbackSplashMat;
    } else if (kind === "explosion") {
      geoms = explosionGeoms;
      mat = voxParticlesLoaded ? voxMat : fallbackExpMat;
    } else {
      geoms = [debrisGeom];
      mat = voxParticlesLoaded ? voxMat : fallbackDebrisMat;
    }

    const mesh = new THREE.Mesh(geoms[0], mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(scale);
    mesh.renderOrder = 5;
    scene.add(mesh);

    fxList.push({
      kind,
      mesh,
      geoms,
      x, y, z,
      vx, vy, vz,
      gravity,
      life: 0,
      maxLife,
      scale,
      spin,
    });
  }

  function spawnSplashBurst(x, y, z, isWaveBlock = false) {
    const scale = isWaveBlock ? 1.45 : 1.0;
    spawnFx({
      kind: "splash",
      x, y: y + 0.25, z,
      vx: 0, vy: isWaveBlock ? 3.2 : 2.2, vz: 0,
      gravity: 6.5,
      maxLife: isWaveBlock ? 0.58 : 0.45,
      scale,
    });
    const extra = isWaveBlock ? 4 : 2;
    for (let i = 0; i < extra; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (isWaveBlock ? 3.8 : 2.4) * (0.5 + Math.random() * 0.7);
      spawnFx({
        kind: "splash",
        x: x + Math.cos(ang) * 0.4,
        y: y + 0.2,
        z: z + Math.sin(ang) * 0.4,
        vx: Math.cos(ang) * spd,
        vy: 2.6 + Math.random() * 2.8,
        vz: Math.sin(ang) * spd,
        gravity: 11.0,
        maxLife: 0.42 + Math.random() * 0.2,
        scale: scale * 0.6,
      });
    }
  }

  function spawnHitExplosion(x, y, z) {
    spawnFx({
      kind: "explosion",
      x, y: y + 0.4, z,
      vx: 0, vy: 1.4, vz: 0,
      gravity: 0,
      maxLife: 0.52,
      scale: 1.35,
    });
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 + Math.random() * 0.5;
      const spd = 3.5 + Math.random() * 5.0;
      spawnFx({
        kind: "debris",
        x, y: y + 0.5, z,
        vx: Math.cos(ang) * spd,
        vy: 4.5 + Math.random() * 4.5,
        vz: Math.sin(ang) * spd,
        gravity: 16.0,
        maxLife: 0.65 + Math.random() * 0.35,
        scale: 0.9 + Math.random() * 0.5,
        spin: (Math.random() - 0.5) * 10,
      });
    }
  }

  function fireSingleGun(ship, side, gunIndex, totalGuns, weather, t) {
    const sinH = Math.sin(ship.heading);
    const cosH = Math.cos(ship.heading);
    const fwdX = -sinH;
    const fwdZ = -cosH;
    // side = -1 -> port (-right), side = +1 -> starboard (+right)
    const dirX = cosH * side;
    const dirZ = -sinH * side;

    // Distribute 7 guns evenly along hull length
    const frac = totalGuns > 1 ? (gunIndex / (totalGuns - 1)) - 0.5 : 0;
    const alongOff = frac * 5.8;
    const beamOff = 1.65;

    const mx = ship.x + fwdX * alongOff + dirX * beamOff;
    const mz = ship.z + fwdZ * alongOff + dirZ * beamOff;
    const w = sampleWaveAtWorld(mx, mz, t, 2, weather.ampScale, weather.speedScale);
    const my = w.y + CANNON_CFG.muzzleHeight;

    // +/- 4 deg horizontal spread
    const spreadRad = ((Math.random() * 2 - 1) * CANNON_CFG.spreadDeg * Math.PI) / 180;
    const cs = Math.cos(spreadRad);
    const sn = Math.sin(spreadRad);
    const fdx = dirX * cs - dirZ * sn;
    const fdz = dirX * sn + dirZ * cs;

    // Muzzle voxel smoke puff
    spawnFx({
      kind: "smoke",
      x: mx + fdx * 0.5,
      y: my + 0.15,
      z: mz + fdz * 0.5,
      vx: fdx * 2.8 + ship.vx * 0.25,
      vy: 1.6 + Math.random() * 0.8,
      vz: fdz * 2.8 + ship.vz * 0.25,
      gravity: -0.4, // rises gently
      maxLife: 0.62 + Math.random() * 0.22,
      scale: 0.95 + Math.random() * 0.35,
    });

    // Cannonball mesh + parabolic trail
    const mesh = new THREE.Mesh(ballGeom, voxParticlesLoaded ? ballMat : fallbackBallMat);
    mesh.position.set(mx, my, mz);
    mesh.renderOrder = 5;
    scene.add(mesh);

    const trailMax = 14;
    const trailPos = new Float32Array(trailMax * 3);
    for (let i = 0; i < trailMax; i++) {
      trailPos[i * 3] = mx;
      trailPos[i * 3 + 1] = my;
      trailPos[i * 3 + 2] = mz;
    }
    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
    const trailLine = new THREE.Line(trailGeom, trailMat);
    trailLine.frustumCulled = false;
    trailLine.renderOrder = 4;
    scene.add(trailLine);

    balls.push({
      mesh,
      trailLine,
      trailGeom,
      trailPos,
      trailMax,
      owner: ship,
      x: mx,
      y: my,
      z: mz,
      vx: fdx * CANNON_CFG.vHoriz + ship.vx * 0.22,
      vy: CANNON_CFG.vVert,
      vz: fdz * CANNON_CFG.vHoriz + ship.vz * 0.22,
      dist: 0,
      age: 0,
    });

    state.stats.fired++;
  }

  /**
   * Trigger a 7-gun broadside salvo on port (side = -1, Q) or starboard (side = +1, E).
   */
  function fireBroadside(ship, side) {
    if (side < 0 && state.portCd > 0) return false;
    if (side > 0 && state.stbdCd > 0) return false;

    if (side < 0) state.portCd = CANNON_CFG.reloadTime;
    else state.stbdCd = CANNON_CFG.reloadTime;

    for (let i = 0; i < CANNON_CFG.gunsPerSide; i++) {
      pendingShots.push({
        ship,
        side,
        gunIndex: i,
        totalGuns: CANNON_CFG.gunsPerSide,
        delay: i * CANNON_CFG.fireInterval,
      });
    }
    return true;
  }

  function removeBall(idx) {
    const b = balls[idx];
    scene.remove(b.mesh);
    scene.remove(b.trailLine);
    b.trailGeom.dispose();
    balls.splice(idx, 1);
  }

  function update(dt, t, weather, targetShips, obstacles) {
    state.portCd = Math.max(0, state.portCd - dt);
    state.stbdCd = Math.max(0, state.stbdCd - dt);

    // Flush staggered gun queue
    for (let i = pendingShots.length - 1; i >= 0; i--) {
      pendingShots[i].delay -= dt;
      if (pendingShots[i].delay <= 0) {
        const s = pendingShots[i];
        fireSingleGun(s.ship, s.side, s.gunIndex, s.totalGuns, weather, t);
        pendingShots.splice(i, 1);
      }
    }

    // Substepped 3D parabolic cannonball integration & swell-only wave blocking
    const substeps = CANNON_CFG.substeps;
    const subDt = dt / substeps;

    for (let i = balls.length - 1; i >= 0; i--) {
      const b = balls[i];
      let removed = false;

      for (let s = 0; s < substeps; s++) {
        const stepT = t - dt + (s + 1) * subDt;
        const dx = b.vx * subDt;
        const dz = b.vz * subDt;
        b.x += dx;
        b.z += dz;
        b.vy -= CANNON_CFG.gravity * subDt;
        b.y += b.vy * subDt;
        b.dist += Math.hypot(dx, dz);
        b.age += subDt;

        // 1) Target ship hit detection
        for (const tgt of targetShips) {
          if (tgt === b.owner || tgt.sinking || !tgt.group.visible) continue;
          const d = Math.hypot(b.x - tgt.x, b.z - tgt.z);
          if (d <= tgt.radius + CANNON_CFG.ballRadius + 0.5 && b.y <= tgt.group.position.y + 5.5 && b.y >= tgt.group.position.y - 1.5) {
            tgt.takeDamage(CANNON_CFG.damage);
            spawnHitExplosion(b.x, b.y, b.z);
            state.stats.hits++;
            state.stats.lastEvent = `命中 ${tgt.name} (-${CANNON_CFG.damage})`;
            removeBall(i);
            removed = true;
            break;
          }
        }
        if (removed) break;

        // 2) Island / reef hit detection
        for (const obs of obstacles) {
          const d = Math.hypot(b.x - obs.x, b.z - obs.z);
          if (d <= obs.radius && b.y <= 4.2) {
            spawnHitExplosion(b.x, b.y, b.z);
            removeBall(i);
            removed = true;
            break;
          }
        }
        if (removed) break;

        // 3) Wave blocking (only after protectDist = 40 world px = 4.0 u, swellY only!)
        if (b.dist >= CANNON_CFG.protectDist) {
          const w = sampleWaveAtWorld(b.x, b.z, stepT, 2, weather.ampScale, weather.speedScale);
          const blockH = w.swellY * weather.blockScale;
          if (w.swellY > 0.0 && b.y <= blockH) {
            spawnSplashBurst(b.x, Math.max(w.y, b.y), b.z, true);
            state.stats.blocked++;
            state.stats.lastEvent = "浪墙挡弹！";
            removeBall(i);
            removed = true;
            break;
          }
          if (b.y <= w.y) {
            spawnSplashBurst(b.x, w.y, b.z, false);
            state.stats.splashed++;
            removeBall(i);
            removed = true;
            break;
          }
        }

        if (b.age >= CANNON_CFG.maxFlightTime || b.y < -8.0) {
          removeBall(i);
          removed = true;
          break;
        }
      }

      if (!removed) {
        b.mesh.position.set(b.x, b.y, b.z);
        // Shift trail vertices
        const tp = b.trailPos;
        for (let k = b.trailMax - 1; k > 0; k--) {
          tp[k * 3] = tp[(k - 1) * 3];
          tp[k * 3 + 1] = tp[(k - 1) * 3 + 1];
          tp[k * 3 + 2] = tp[(k - 1) * 3 + 2];
        }
        tp[0] = b.x;
        tp[1] = b.y;
        tp[2] = b.z;
        b.trailGeom.attributes.position.needsUpdate = true;
      }
    }

    // Update voxel FX (smoke, splash, explosion, debris)
    for (let i = fxList.length - 1; i >= 0; i--) {
      const fx = fxList[i];
      fx.life += dt;
      if (fx.life >= fx.maxLife) {
        scene.remove(fx.mesh);
        fxList.splice(i, 1);
        continue;
      }
      const p = fx.life / fx.maxLife;
      fx.vy -= fx.gravity * dt;
      fx.x += fx.vx * dt;
      fx.y += fx.vy * dt;
      fx.z += fx.vz * dt;
      fx.mesh.position.set(fx.x, fx.y, fx.z);

      if (fx.geoms.length > 1) {
        const fi = Math.min(fx.geoms.length - 1, Math.floor(p * fx.geoms.length));
        if (fx.mesh.geometry !== fx.geoms[fi]) fx.mesh.geometry = fx.geoms[fi];
      }
      if (fx.kind === "smoke") {
        fx.mesh.scale.setScalar(fx.scale * (0.7 + p * 0.9) * (1.0 - p * 0.35));
      } else if (fx.kind === "debris") {
        fx.mesh.rotation.x += fx.spin * dt;
        fx.mesh.rotation.z += fx.spin * 0.7 * dt;
        fx.mesh.scale.setScalar(fx.scale * (1.0 - p * 0.6));
      } else {
        fx.mesh.scale.setScalar(fx.scale * (1.0 - p * 0.3));
      }
    }
  }

  return {
    voxReadyPromise,
    get voxParticlesLoaded() { return voxParticlesLoaded; },
    state,
    balls,
    fxList,
    fireBroadside,
    update,
    reset() {
      pendingShots.length = 0;
      while (balls.length) removeBall(balls.length - 1);
      while (fxList.length) {
        scene.remove(fxList[fxList.length - 1].mesh);
        fxList.pop();
      }
      state.portCd = 0;
      state.stbdCd = 0;
    },
  };
}

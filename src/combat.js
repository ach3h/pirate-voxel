import * as THREE from "three";
import { audio } from "./audio.js";
import { obstacleContains } from "./hullCollision.js";
import { buildVoxelGeometry } from "./voxLoader.js";
import { createInstancedParticles } from "./particles.js";
import { sampleWaveAtWorld, WAVE_LIST, waveDirectionAt } from "./waves.js";
import { createWaterColumns } from "./waterColumns.js";
import { alignToWaveSlope } from "./waveWall.js";
import { CANNON_CFG } from "./balance.js";

export function createCombatSystem(scene, callbacks = {}) {
  let ballGeom = new THREE.BoxGeometry(0.42, 0.42, 0.42);
  let smokeGeoms = [new THREE.BoxGeometry(0.7, 0.7, 0.7)];
  let splashGeoms = [new THREE.BoxGeometry(0.55, 0.75, 0.55)];
  let explosionGeoms = [new THREE.BoxGeometry(0.95, 0.95, 0.95)];
  let debrisGeom = new THREE.BoxGeometry(0.35, 0.25, 0.55);

  // Transparent queue renders projectiles after the sea, so the sea depth buffer hides them.
  const ballMat = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 1 });
  const fallbackBallMat = new THREE.MeshLambertMaterial({ color: 0x22262e, transparent: true, opacity: 1 });

  // R4: Fluffy bright white-to-light-gray cannon smoke (emissive lift so it never looks dirty dark gray)
  const smokeMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    color: 0xffffff,
    emissive: 0xdce6ee,
    emissiveIntensity: 0.68,
    side: THREE.DoubleSide,
  });
  // R4: Bright luminous wave-block splash (clearly readable even in stormy night!)
  const splashMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    color: 0xf0fdff,
    emissive: 0xb8f4ff,
    emissiveIntensity: 0.58,
    side: THREE.DoubleSide,
  });
  const explosionMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    emissive: 0xff6e20,
    emissiveIntensity: 0.42,
    side: THREE.DoubleSide,
  });
  const debrisMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });

  const fallbackSmokeMat = new THREE.MeshLambertMaterial({ color: 0xf2f6f9, emissive: 0xd8e2ea, emissiveIntensity: 0.65 });
  const fallbackSplashMat = new THREE.MeshLambertMaterial({ color: 0xeefdff, emissive: 0xb8f4ff, emissiveIntensity: 0.55 });
  const fallbackExpMat = new THREE.MeshLambertMaterial({ color: 0xff8c38, emissive: 0xff5500, emissiveIntensity: 0.6 });
  const fallbackDebrisMat = new THREE.MeshLambertMaterial({ color: 0x8a542d });

  let voxParticlesLoaded = false;

  const particles = createInstancedParticles(scene);
  const waterColumns = createWaterColumns(scene);
  const absorbed = [];
  const voxReadyPromise = particles.ready.then(() => {
    if (particles.cannonball) {
      ballGeom = particles.cannonball;
      voxParticlesLoaded = true;
    }
    return particles.loadedCount === 14;
  });

  const trailMat = new THREE.LineBasicMaterial({ color: 0xe6f8ff, transparent: true, opacity: 0.72 });
  const enemyTrailMat = new THREE.LineBasicMaterial({ color: 0xffd2a6, transparent: true, opacity: 0.65 });

  const pendingShots = [];
  const balls = [];
  const fxList = [];

  const state = {
    stats: {
      fired: 0,
      hits: 0,
      blocked: 0,
      splashed: 0,
      lastEvent: "",
        totalBlocked: 0,
    },
  };

  function spawnFx({ kind, x, y, z, vx = 0, vy = 0, vz = 0, gravity = 0, maxLife = 0.5, scale = 1.0, spin = 0 }) {
    let geoms, mat;
    if (kind === "smoke") {
      geoms = smokeGeoms;
      mat = voxParticlesLoaded ? smokeMat : fallbackSmokeMat;
    } else if (kind === "splash") {
      geoms = splashGeoms;
      mat = voxParticlesLoaded ? splashMat : fallbackSplashMat;
    } else if (kind === "explosion") {
      geoms = explosionGeoms;
      mat = voxParticlesLoaded ? explosionMat : fallbackExpMat;
    } else {
      geoms = [debrisGeom];
      mat = voxParticlesLoaded ? debrisMat : fallbackDebrisMat;
    }

    const mesh = new THREE.Mesh(geoms[0], mat);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(scale);
    mesh.renderOrder = 5;
    scene.add(mesh);

    fxList.push({ kind, mesh, geoms, x, y, z, vx, vy, vz, gravity, life: 0, maxLife, scale, spin });
  }

  function spawnSplashBurst(x, y, z, isWaveBlock = false, weather = null) {
    audio.play(isWaveBlock ? "blocked" : "splash");
    waterColumns.spawn(x, y, z, weather);
    if (particles.splash(x, y, z, isWaveBlock)) return;
    // R4: Dramatic tall luminous splash column when a wave swallows a cannonball
    const scale = isWaveBlock ? 2.05 : 0.95;
    spawnFx({
      kind: "splash",
      x, y: y + 0.45, z,
      vx: 0, vy: isWaveBlock ? 5.2 : 2.2, vz: 0,
      gravity: 7.5,
      maxLife: isWaveBlock ? 0.72 : 0.42,
      scale,
    });
    const extra = isWaveBlock ? 7 : 2;
    for (let i = 0; i < extra; i++) {
      const ang = (i / extra) * Math.PI * 2 + Math.random() * 0.4;
      const spd = (isWaveBlock ? 5.2 : 2.4) * (0.45 + Math.random() * 0.75);
      spawnFx({
        kind: "splash",
        x: x + Math.cos(ang) * 0.55,
        y: y + 0.35,
        z: z + Math.sin(ang) * 0.55,
        vx: Math.cos(ang) * spd,
        vy: (isWaveBlock ? 4.4 : 2.4) + Math.random() * 3.2,
        vz: Math.sin(ang) * spd,
        gravity: 11.5,
        maxLife: (isWaveBlock ? 0.58 : 0.38) + Math.random() * 0.22,
        scale: scale * (0.48 + Math.random() * 0.25),
      });
    }
  }

  function spawnHitExplosion(x, y, z, scale = 1.35) {
    if (particles.explosion(x, y, z, Math.min(1.1, Math.max(0.8, scale / 1.35)))) return;
    spawnFx({
      kind: "explosion",
      x, y: y + 0.4, z,
      vx: 0, vy: 1.4, vz: 0,
      gravity: 0,
      maxLife: 0.52,
      scale,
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
    if (ship.sinking || ship.dead) return;
    const scfg = ship.cfg || CANNON_CFG;
    const sinH = Math.sin(ship.heading);
    const cosH = Math.cos(ship.heading);
    const fwdX = -sinH;
    const fwdZ = -cosH;
    const dirX = cosH * side;
    const dirZ = -sinH * side;

    const frac = totalGuns > 1 ? (gunIndex / (totalGuns - 1)) - 0.5 : 0;
    const art = ship.hullMesh?.geometry.userData.art;
    let hullSpan = 5.6 * (scfg.foamScale ?? 1.0);
    let beamOff = 1.6 * (scfg.foamScale ?? 1.0);
    let gunCenter = 0;
    if (art?.hull_bounds_vox) {
      hullSpan = art.hull_length_vox * art.voxelSize * 0.62;
      beamOff = art.hull_beam_vox * art.voxelSize * 0.5 + 0.25;
      gunCenter = ((art.hull_bounds_vox.min[0] + art.hull_bounds_vox.max_exclusive[0]) * 0.5 - art.origin_vox[0]) * art.voxelSize;
    }
    const alongOff = frac * hullSpan + gunCenter;

    const mx = ship.x + fwdX * alongOff + dirX * beamOff;
    const mz = ship.z + fwdZ * alongOff + dirZ * beamOff;
    const w = sampleWaveAtWorld(mx, mz, t, 2, weather.ampScale, weather.speedScale);
    const my = w.y + CANNON_CFG.muzzleHeight;

    // Enemy accuracy widens spread slightly
    const acc = scfg.aiAccuracy ?? 1.0;
    const spreadDeg = CANNON_CFG.spreadDeg / Math.max(0.45, acc);
    const spreadRad = ((Math.random() * 2 - 1) * spreadDeg * Math.PI) / 180;
    const cs = Math.cos(spreadRad);
    const sn = Math.sin(spreadRad);
    const fdx = dirX * cs - dirZ * sn;
    const fdz = dirX * sn + dirZ * cs;

    // Fluffy bright white muzzle smoke puffs
    if (!particles.smoke(mx + fdx * 0.55, my + 0.2, mz + fdz * 0.55, fdx, fdz, ship.vx, ship.vz)) {
      spawnFx({
        kind: "smoke",
        x: mx + fdx * 0.55,
        y: my + 0.2,
        z: mz + fdz * 0.55,
        vx: fdx * 3.0 + ship.vx * 0.22,
        vy: 1.8 + Math.random() * 0.9,
        vz: fdz * 3.0 + ship.vz * 0.22,
        gravity: -0.45,
        maxLife: 0.65 + Math.random() * 0.25,
        scale: 1.15 + Math.random() * 0.4,
      });

    }

    const mesh = new THREE.Mesh(ballGeom, voxParticlesLoaded ? ballMat : fallbackBallMat);
    mesh.position.set(mx, my, mz);
    mesh.renderOrder = 5;
    scene.add(mesh);

    const trailMax = 14;
    const trailPos = new Float32Array(trailMax * 3);
    for (let i = 0; i < trailMax; i++) {
      trailPos[i * 3] = mx; trailPos[i * 3 + 1] = my; trailPos[i * 3 + 2] = mz;
    }
    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
    const trailLine = new THREE.Line(trailGeom, ship.team === "player" ? trailMat : enemyTrailMat);
    trailLine.frustumCulled = false;
    trailLine.renderOrder = 4;
    scene.add(trailLine);

    const vH = scfg.vHoriz ?? CANNON_CFG.vHoriz;
    const vV = scfg.vVert ?? CANNON_CFG.vVert;

    balls.push({
      mesh, trailLine, trailGeom, trailPos, trailMax,
      owner: ship,
      team: ship.team,
      damage: scfg.damage ?? CANNON_CFG.damage,
      x: mx, y: my, z: mz,
      vx: fdx * vH + ship.vx * 0.22,
      vy: vV,
      vz: fdz * vH + ship.vz * 0.22,
      dist: 0,
      age: 0,
    });

    if (ship.team === "player") state.stats.fired++;
  }

  function fireBroadside(ship, side) {
    if (ship.sinking || ship.dead) return false;
    if (side < 0 && ship.portCd > 0) return false;
    if (side > 0 && ship.stbdCd > 0) return false;

    const scfg = ship.cfg || CANNON_CFG;
    const reload = scfg.reloadTime ?? CANNON_CFG.reloadTime;
    const guns = scfg.gunsPerSide ?? CANNON_CFG.gunsPerSide;

    if (side < 0) ship.portCd = reload;
    else ship.stbdCd = reload;

    audio.play("cannon", ship.team === "player" ? 1.0 : 0.55);
    callbacks.onFeedback?.(ship.team === "player" ? 0.30 : 0.03);
    for (let i = 0; i < guns; i++) {
      pendingShots.push({
        ship,
        side,
        gunIndex: i,
        totalGuns: guns,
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

  function absorbBall(idx, w, weather, t, waveBlocked = false) {
    const b = balls[idx];
    balls.splice(idx, 1);
    b.trailLine.visible = false;
    b.visualAge = 0;
    b.entered = b.y <= w.y + 0.05;
    b.entryAge = 0;
    b.waveBlocked = waveBlocked;
    if (waveBlocked) {
      b.blockX = b.x;
      b.blockY = b.y;
      b.blockZ = b.z;
      b.blockTime = t;
      b.entered = false;
    }
    if (b.entered) waterColumns.spawn(b.x, w.y, b.z, weather);
    absorbed.push(b);
  }

  let blockBannerCooldown = 0;

  function update(dt, t, weather, allShips, obstacles) {
    blockBannerCooldown = Math.max(0, blockBannerCooldown - dt);

    for (let i = pendingShots.length - 1; i >= 0; i--) {
      pendingShots[i].delay -= dt;
      if (pendingShots[i].delay <= 0) {
        const s = pendingShots[i];
        if (!s.ship.sinking && !s.ship.dead) fireSingleGun(s.ship, s.side, s.gunIndex, s.totalGuns, weather, t);
        pendingShots.splice(i, 1);
      }
    }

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

        // 1) Ship hit detection (no friendly fire)
        for (const tgt of allShips) {
          if (tgt === b.owner || tgt.team === b.team || tgt.sinking || tgt.dead || !tgt.group.visible) continue;
          const d = Math.hypot(b.x - tgt.x, b.z - tgt.z);
          if (d <= tgt.radius + CANNON_CFG.ballRadius + 0.5 && b.y <= tgt.group.position.y + 5.5 && b.y >= tgt.group.position.y - 1.5) {
            tgt.takeDamage(b.damage);
            spawnHitExplosion(b.x, b.y, b.z);
            audio.play("hit", tgt.team === "player" ? 1.0 : 0.8);
            callbacks.onFeedback?.(tgt.team === "player" ? 0.65 : 0.30);
            if (b.team === "player") {
              state.stats.hits++;
              state.stats.lastEvent = `命中 ${tgt.name} (-${b.damage})`;
            }
            if (callbacks.onFloatingText) {
              callbacks.onFloatingText(`-${b.damage}`, b.x, b.y + 2.2, b.z, b.team === "player" ? "#ffd27a" : "#ff6b6b");
            }
            removeBall(i);
            removed = true;
            break;
          }
        }
        if (removed) break;

        // 2) Island / reef hit detection
        for (const obs of obstacles) {
          if (b.y <= 4.2 && obstacleContains(obs, b.x, b.z)) {
            spawnHitExplosion(b.x, b.y, b.z, 1.0);
            removeBall(i);
            removed = true;
            break;
          }
        }
        if (removed) break;

        // 3) Wave blocking (swellY only, after protectDist = 40 world px)
        if (b.dist >= CANNON_CFG.protectDist) {
          const w = sampleWaveAtWorld(b.x, b.z, stepT, 2, weather.ampScale, weather.speedScale);
          const blockH = w.swellY * weather.blockScale;
          if (w.swellY > 0.0 && b.y <= blockH) {
            audio.play("blocked");
            state.stats.totalBlocked++;
            if (b.team === "player") {
              state.stats.blocked++;
              state.stats.lastEvent = "巨浪吞弹！";
              if (blockBannerCooldown <= 0 && callbacks.onWaveBlocked) {
                blockBannerCooldown = 0.28;
                callbacks.onWaveBlocked(b.x, w.y + 2.4, b.z);
              }
            }
            absorbBall(i, w, weather, stepT, true);
            removed = true;
            break;
          }
          if (b.y <= w.y) {
            audio.play("splash");
            absorbBall(i, w, weather, stepT);
            if (b.team === "player") state.stats.splashed++;
            removed = true;
            break;
          }
        }

        if (b.age >= CANNON_CFG.maxFlightTime || b.y < -20.0) {
          removeBall(i);
          removed = true;
          break;
        }
      }

      if (!removed) {
        b.mesh.position.set(b.x, b.y, b.z);
        b.trailClock = (b.trailClock || 0) + dt;
        if (b.trailClock >= 0.05) {
          b.trailClock = 0;
          particles.trail(b.x, b.y, b.z);
        }
        const tp = b.trailPos;
        for (let k = b.trailMax - 1; k > 0; k--) {
          tp[k * 3] = tp[(k - 1) * 3];
          tp[k * 3 + 1] = tp[(k - 1) * 3 + 1];
          tp[k * 3 + 2] = tp[(k - 1) * 3 + 2];
        }
        tp[0] = b.x; tp[1] = b.y; tp[2] = b.z;
        b.trailGeom.attributes.position.needsUpdate = true;
      }
    }

    particles.update(dt);

    // Keep absorbed projectiles visible until they actually enter the water surface.
    for (let i = absorbed.length - 1; i >= 0; i--) {
      const b = absorbed[i];
      b.visualAge += dt;
      const steps = Math.max(1, Math.ceil(dt / (1 / 60)));
      const h = dt / steps;
      for (let k = 0; k < steps; k++) {
        if (!b.entered && b.waveBlocked) {
          // Carry the blocked shot onto the visible front slope without changing hit detection.
          const duration = 0.14;
          const elapsed = Math.min(duration, b.visualAge);
          const u = elapsed / duration;
          const ws = WAVE_LIST[0].speed + (Math.min(weather.speedScale, 1.45) - 1.0) / 0.45 * 2.0;
          if (!b.slopeTarget) b.slopeTarget = alignToWaveSlope(b.blockX, b.blockZ, b.blockTime, weather);
          const carry = ws * Math.max(0, t - b.blockTime);
          const dir = waveDirectionAt(b.blockTime);
          const tx = b.slopeTarget.x + dir.x * carry;
          const tz = b.slopeTarget.z + dir.z * carry;
          const surf = sampleWaveAtWorld(tx, tz, t, 2, weather.ampScale, weather.speedScale);
          // Use the total elapsed fraction for each substep; the final substep reaches u.
          const subU = duration > 0 ? Math.min(1, Math.max(0, (b.visualAge - dt + (k + 1) * h) / duration)) : 1;
          b.x = b.blockX + (tx - b.blockX) * subU;
          b.z = b.blockZ + (tz - b.blockZ) * subU;
          b.y = b.blockY + (surf.y - b.blockY) * subU;
          if (u >= 1.0) {
            b.entered = true;
            b.waterY = surf.y;
            waterColumns.spawn(b.x, surf.y, b.z, weather, true);
          }
        } else if (!b.entered) {
          const prevX = b.x, prevY = b.y, prevZ = b.z;
          b.x += b.vx * h;
          b.z += b.vz * h;
          b.vy -= CANNON_CFG.gravity * h;
          // Dive toward the wave rather than continuing far beyond the blocked point.
          b.vy -= 65.0 * h;
          b.y += b.vy * h;
          const sample = sampleWaveAtWorld(b.x, b.z, t, 2, weather.ampScale, weather.speedScale);
          if (b.y <= sample.y || b.visualAge > 0.8) {
            const previous = sampleWaveAtWorld(prevX, prevZ, t, 2, weather.ampScale, weather.speedScale);
            const a = prevY - previous.y, c = b.y - sample.y;
            const f = a > c ? THREE.MathUtils.clamp(a / (a - c), 0, 1) : 1;
            b.x = prevX + (b.x - prevX) * f;
            b.z = prevZ + (b.z - prevZ) * f;
            b.y = previous.y + (sample.y - previous.y) * f;
            b.entered = true;
            b.waterY = b.y;
            waterColumns.spawn(b.x, b.y, b.z, weather);
          }
        } else {
          b.entryAge += h;
          b.y -= 5.0 * h;
        }
      }
      b.mesh.position.set(b.x, b.y, b.z);
      if (b.entered && b.entryAge >= 0.08) {
        scene.remove(b.mesh);
        scene.remove(b.trailLine);
        b.trailGeom.dispose();
        absorbed.splice(i, 1);
      }
    }
    waterColumns.update(dt, t, weather);

    // Update voxel FX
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
        fx.mesh.scale.setScalar(fx.scale * (0.75 + p * 0.95) * (1.0 - p * 0.35));
      } else if (fx.kind === "debris") {
        fx.mesh.rotation.x += fx.spin * dt;
        fx.mesh.rotation.z += fx.spin * 0.7 * dt;
        fx.mesh.scale.setScalar(fx.scale * (1.0 - p * 0.6));
      } else {
        fx.mesh.scale.setScalar(fx.scale * (1.0 - p * 0.25));
      }
    }
  }

  return {
    voxReadyPromise,
    get voxParticlesLoaded() { return voxParticlesLoaded && particles.loadedCount === 14; },
    particles,
    waterColumns,
    absorbed,
    state,
    balls,
    fxList,
    fireBroadside,
    spawnHitExplosion,
    spawnSplashBurst,
    update,
    reset() {
      particles.clear();
      waterColumns.clear();
      while (absorbed.length) {
        const b = absorbed.pop();
        scene.remove(b.mesh);
        scene.remove(b.trailLine);
        b.trailGeom.dispose();
      }
      pendingShots.length = 0;
      while (balls.length) removeBall(balls.length - 1);
      while (fxList.length) {
        scene.remove(fxList[fxList.length - 1].mesh);
        fxList.pop();
      }
      state.stats.fired = 0;
      state.stats.hits = 0;
      state.stats.blocked = 0;
      state.stats.splashed = 0;
      state.stats.totalBlocked = 0;
      state.stats.lastEvent = "";
    },
  };
}

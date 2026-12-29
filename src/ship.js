import * as THREE from "three";
import { buildVoxelGeometry, loadVoxModel } from "./voxLoader.js";
import { sampleWaveAtWorld, WIND_DIR } from "./waves.js";
import {
  MAP_HALF,
  PLAYER_SHIP_CFG,
  BOUNDARY_CFG,
  COLLISION_CFG,
  evalWindFactor,
} from "./balance.js";

/**
 * Fallback procedural voxel ship used while .vox loads or if .vox is unavailable.
 */
function buildFallbackHullMesh(options = {}) {
  const {
    sailAccent = 0xc93832,
    hullDark = 0x5c361c,
    hullMid = 0x8a542d,
    deckCol = 0xc79558,
    trimCol = 0xd9b15f,
    sailWhite = 0xf4ecdc,
    sailShade = 0xdcd0ba,
    mastCol = 0x4b2c17,
    flagCol = 0x1d1d24,
  } = options;

  const voxels = [];
  const add = (x, y, z, color) => voxels.push({ x, y, z, color });

  for (let z = -16; z <= 14; z++) {
    let halfW;
    if (z < -13) halfW = 1;
    else if (z < -10) halfW = 2;
    else if (z < -6) halfW = 3;
    else if (z < -2) halfW = 4;
    else if (z <= 8) halfW = 5;
    else if (z <= 11) halfW = 4;
    else halfW = 3;

    const sternRaise = z >= 8 ? 2 : z >= 5 ? 1 : 0;
    const bowRaise = z <= -11 ? 1 : 0;
    const topY = 5 + sternRaise + bowRaise;

    for (let y = 0; y <= topY; y++) {
      const yShrink = y === 0 ? 2 : y === 1 ? 1 : 0;
      const w = Math.max(0, halfW - yShrink);
      for (let x = -w; x <= w; x++) {
        const isEdge = Math.abs(x) === w || z === 14 || z <= -14;
        if (y < 4) {
          if (isEdge || y === 0) add(x, y, z, y <= 1 ? hullDark : hullMid);
        } else if (y === 4) {
          add(x, y, z, isEdge ? hullMid : deckCol);
        } else if (isEdge) {
          add(x, y, z, y === topY ? trimCol : hullMid);
        } else if (z >= 8 && y === topY - 1) {
          add(x, y, z, deckCol);
        }
      }
    }
  }
  for (let i = 1; i <= 5; i++) add(0, 5 + Math.floor(i * 0.5), -16 - i, mastCol);
  add(0, 9, 14, 0xffe296);

  function addMastAndSails(mz, mastHeight, sailHalfW, lowerSailY, upperSailY) {
    for (let y = 5; y <= mastHeight; y++) add(0, y, mz, mastCol);
    for (let x = -sailHalfW; x <= sailHalfW; x++) {
      add(x, lowerSailY + 4, mz, mastCol);
      for (let sy = 0; sy <= 4; sy++) {
        const billow = (sy >= 1 && sy <= 3) ? -2 : -1;
        const isRed = sy === 2 || (Math.abs(x) <= 1 && sy === 1);
        add(x, lowerSailY + sy, mz + billow, isRed ? sailAccent : (Math.abs(x) === sailHalfW ? sailShade : sailWhite));
      }
    }
    const topW = Math.max(2, sailHalfW - 1);
    for (let x = -topW; x <= topW; x++) {
      add(x, upperSailY + 3, mz, mastCol);
      for (let sy = 0; sy <= 3; sy++) {
        const billow = (sy === 1 || sy === 2) ? -2 : -1;
        const isRed = sy === 1 && Math.abs(x) <= 1;
        add(x, upperSailY + sy, mz + billow, isRed ? sailAccent : sailWhite);
      }
    }
  }
  addMastAndSails(-6, 20, 4, 8, 14);
  addMastAndSails(2, 24, 5, 9, 16);
  for (let fx = 0; fx <= 3; fx++) {
    add(fx, 24, 2, flagCol);
    add(fx, 25, 2, fx === 1 ? sailAccent : flagCol);
  }

  const geom = buildVoxelGeometry(voxels, 0.27, [0, 2.2, -1]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  return new THREE.Mesh(geom, mat);
}

/**
 * Dynamic V-shaped dual foam wake ribbon in world space (conforms to live Gerstner wave height).
 */
function createDynamicWake(scene, maxPoints = 48) {
  // Two ribbons (port & starboard V arms) packed into one BufferGeometry
  const vertsPerArm = maxPoints * 2;
  const totalVerts = vertsPerArm * 2;
  const positions = new Float32Array(totalVerts * 3);
  const alphas = new Float32Array(totalVerts);
  const indices = [];

  for (let arm = 0; arm < 2; arm++) {
    const base = arm * vertsPerArm;
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = base + i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));
  geom.setIndex(indices);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      void main() {
        if (vAlpha < 0.03) discard;
        vec3 col = mix(vec3(0.68, 0.94, 0.97), vec3(0.95, 1.0, 1.0), smoothstep(0.25, 0.85, vAlpha));
        gl_FragColor = vec4(col, vAlpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(mesh);

  const trail = []; // [{x, z, rx, rz, age, speed}]
  let sampleAccum = 0;

  return {
    mesh,
    clear() {
      trail.length = 0;
      alphas.fill(0);
      geom.attributes.aAlpha.needsUpdate = true;
    },
    seedBehind(x, z, heading, speed, t) {
      trail.length = 0;
      const sinH = Math.sin(heading);
      const cosH = Math.cos(heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;
      const count = 26;
      for (let i = 0; i < count; i++) {
        const dist = 3.6 + i * 1.45;
        trail.push({
          x: x - fwdX * dist,
          z: z - fwdZ * dist,
          rx: rightX,
          rz: rightZ,
          age: i * 0.09,
          speed,
        });
      }
      this.rebuildGeometry(t);
    },
    update(dt, x, z, heading, speed, t) {
      const sinH = Math.sin(heading);
      const cosH = Math.cos(heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      // Age existing points
      const maxAge = 2.6;
      for (let i = trail.length - 1; i >= 0; i--) {
        trail[i].age += dt;
        if (trail[i].age > maxAge) trail.splice(i, 1);
      }

      sampleAccum += dt;
      if (speed > 2.0 && sampleAccum >= 0.045) {
        sampleAccum = 0;
        trail.unshift({
          x: x - fwdX * 3.8,
          z: z - fwdZ * 3.8,
          rx: rightX,
          rz: rightZ,
          age: 0,
          speed,
        });
        if (trail.length > maxPoints) trail.pop();
      }
      this.rebuildGeometry(t);
    },
    rebuildGeometry(t) {
      const n = trail.length;
      const maxAge = 2.6;
      for (let arm = 0; arm < 2; arm++) {
        const sign = arm === 0 ? -1 : 1;
        const base = arm * vertsPerArm;
        for (let i = 0; i < maxPoints; i++) {
          const p = i < n ? trail[i] : (n > 0 ? trail[n - 1] : { x: 0, z: 0, rx: 1, rz: 0, age: maxAge, speed: 0 });
          const life = Math.max(0, 1.0 - p.age / maxAge);
          const speedNorm = Math.min(1.0, p.speed / 22.0);
          const spread = 1.25 + p.age * (1.8 + speedNorm * 1.4);
          const halfRibbon = 0.38 + p.age * 0.42;

          const innerOff = sign * Math.max(0.2, spread - halfRibbon);
          const outerOff = sign * (spread + halfRibbon);

          const ix = p.x + p.rx * innerOff;
          const iz = p.z + p.rz * innerOff;
          const ox = p.x + p.rx * outerOff;
          const oz = p.z + p.rz * outerOff;

          const wy = n > 0 && i < n ? sampleWaveAtWorld(p.x, p.z, t, 2).y + 0.18 : -10;
          const a = (i < n ? life * life * speedNorm * 0.84 : 0);

          const vi = (base + i * 2) * 3;
          positions[vi] = ix;
          positions[vi + 1] = wy;
          positions[vi + 2] = iz;
          alphas[base + i * 2] = a * 0.85;

          positions[vi + 3] = ox;
          positions[vi + 4] = wy;
          positions[vi + 5] = oz;
          alphas[base + i * 2 + 1] = a;
        }
      }
      geom.attributes.position.needsUpdate = true;
      geom.attributes.aAlpha.needsUpdate = true;
    },
  };
}

/**
 * Instanced voxel water-splash particle pool (bow spray, wave crests, island collisions).
 */
function createSplashPool(scene, maxCount = 140) {
  const geom = new THREE.BoxGeometry(0.36, 0.36, 0.36);
  const mat = new THREE.MeshBasicMaterial({ color: 0xe6fcff, transparent: true, opacity: 0.92 });
  const inst = new THREE.InstancedMesh(geom, mat, maxCount);
  inst.frustumCulled = false;
  inst.renderOrder = 4;
  scene.add(inst);

  const particles = [];
  for (let i = 0; i < maxCount; i++) {
    particles.push({ active: false, x: 0, y: -50, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.6, scale: 1 });
  }
  let cursor = 0;
  const dummy = new THREE.Object3D();

  return {
    spawn(x, y, z, vx, vy, vz, scale = 1.0, maxLife = 0.55) {
      const p = particles[cursor];
      cursor = (cursor + 1) % maxCount;
      p.active = true;
      p.x = x; p.y = y; p.z = z;
      p.vx = vx; p.vy = vy; p.vz = vz;
      p.life = 0; p.maxLife = maxLife; p.scale = scale;
    },
    burst(x, y, z, count = 14, speed = 7.0) {
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + Math.random() * 0.5;
        const spd = speed * (0.4 + Math.random() * 0.8);
        this.spawn(
          x + (Math.random() - 0.5) * 1.2,
          y + 0.3,
          z + (Math.random() - 0.5) * 1.2,
          Math.cos(ang) * spd,
          3.5 + Math.random() * 5.0,
          Math.sin(ang) * spd,
          0.7 + Math.random() * 0.9,
          0.45 + Math.random() * 0.35
        );
      }
    },
    update(dt) {
      for (let i = 0; i < maxCount; i++) {
        const p = particles[i];
        if (!p.active) {
          dummy.position.set(0, -100, 0);
          dummy.scale.setScalar(0.001);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
          continue;
        }
        p.life += dt;
        if (p.life >= p.maxLife) {
          p.active = false;
          dummy.position.set(0, -100, 0);
          dummy.scale.setScalar(0.001);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
          continue;
        }
        p.vy -= 16.0 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        const s = p.scale * (1.0 - p.life / p.maxLife);
        dummy.position.set(p.x, p.y, p.z);
        dummy.scale.setScalar(Math.max(0.05, s));
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
    },
  };
}

export function createVoxelShip(scene, options = {}) {
  const {
    voxUrl = "./assets/vox/ships/ship_player.vox",
    voxelSize = 0.12,
    yPivotOffset = 8,
    enableWake = true,
    enableSplash = true,
    fallbackOptions = {},
  } = options;

  const group = new THREE.Group();
  let hullMesh = buildFallbackHullMesh(fallbackOptions);
  group.add(hullMesh);

  // Warm stern lantern point light (subtle in daytime, ready for R4 night mode)
  const lanternLight = new THREE.PointLight(0xffcf70, 1.2, 18);
  lanternLight.position.set(0, 3.2, 4.2);
  group.add(lanternLight);

  scene.add(group);

  const wake = enableWake ? createDynamicWake(scene) : null;
  const splash = enableSplash ? createSplashPool(scene) : null;

  let voxLoaded = false;
  let voxReadyPromise = Promise.resolve(false);
  if (voxUrl) {
    voxReadyPromise = loadVoxModel(voxUrl, { voxelSize, axisMode: "ship", yPivotOffset })
      .then((loadedMesh) => {
        group.remove(hullMesh);
        hullMesh.geometry.dispose();
        hullMesh = loadedMesh;
        group.add(hullMesh);
        voxLoaded = true;
        return true;
      })
      .catch((err) => {
        console.warn("[ship] .vox load fallback:", err.message);
        return false;
      });
  }

  const ship = {
    group,
    get hullMesh() { return hullMesh; },
    get voxLoaded() { return voxLoaded; },
    voxReadyPromise,
    wake,
    splash,

    // Transform & kinematic state
    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    heading: 0,     // radians; 0 = facing -Z (north / up on screen)
    rudder: 0,      // [-1, +1] smoothed steering input
    sailLevel: 1,   // 0 = stop, 1 = half sail, 2 = full sail
    radius: PLAYER_SHIP_CFG.radius,

    // Telemetry for HUD & verification
    speed: 0,
    windFactor: 1.0,
    windLabel: "侧风",
    surfFactor: 1.0,
    surfState: "平稳",
    boundaryIntensity: 0,
    boundaryWarning: false,
    collisionCount: 0,
    sprayAccum: 0,

    setSailLevel(lvl) {
      this.sailLevel = Math.max(0, Math.min(2, lvl));
    },

    /**
     * Full R2 inertial sailing physics + 4-point wave buoyancy + surfing + island collision + soft boundary pushback.
     */
    stepPhysics(dt, input, obstacles, t) {
      const cfg = PLAYER_SHIP_CFG;

      // 1) Smoothed rudder steering
      const steerTarget = (input.left ? 1 : 0) - (input.right ? 1 : 0);
      this.rudder += (steerTarget - this.rudder) * Math.min(1, dt * 7.5);

      const curSpeed = Math.hypot(this.vx, this.vz);
      // Rudder authority scales with speed, keeping 35% authority at rest so ship never feels stuck
      const turnAuthority = 0.35 + 0.65 * Math.min(1.0, curSpeed / (cfg.vHalf * 0.85));
      this.heading += this.rudder * cfg.maxTurnRate * turnAuthority * dt;

      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      // 2) Wind efficiency from balance.csv (tailwind 1.00, beam 1.10, headwind 0.65)
      const cosWind = fwdX * WIND_DIR.x + fwdZ * WIND_DIR.z;
      this.windFactor = evalWindFactor(cosWind);
      this.windLabel = cosWind > 0.45 ? "顺风" : (cosWind < -0.45 ? "逆风" : "侧风");

      // 3) 4-point wave buoyancy & surfing slope feedback
      const b = this.updateBuoyancy(t);
      const slopeFwd = b.slopeFwd; // >0 climbing wave uphill, <0 surfing downhill
      const surfMod = Math.max(-0.22, Math.min(0.26, -slopeFwd * 0.95));
      this.surfFactor = 1.0 + surfMod;
      this.surfState = surfMod > 0.06 ? "顺浪加速" : (surfMod < -0.06 ? "爬浪阻力" : "平稳");

      // 4) Decompose velocity into forward & lateral (for authentic lateral drift damping)
      let vFwd = this.vx * fwdX + this.vz * fwdZ;
      let vLat = this.vx * rightX + this.vz * rightZ;

      const baseTarget = this.sailLevel === 2 ? cfg.vFull : (this.sailLevel === 1 ? cfg.vHalf : 0);
      const vTarget = baseTarget * this.windFactor * this.surfFactor;
      const k = vTarget > vFwd ? cfg.kAcc : cfg.kDec;
      vFwd += (vTarget - vFwd) * Math.min(1.0, k * dt);

      // Lateral keel damping (drifting during sharp turns)
      vLat *= Math.exp(-cfg.kLat * dt);

      this.vx = fwdX * vFwd + rightX * vLat;
      this.vz = fwdZ * vFwd + rightZ * vLat;

      // 5) Soft boundary pushback (within 160 world px = 16.0 Three units of MAP_HALF)
      const softEdge = MAP_HALF - BOUNDARY_CFG.softMargin;
      const fullThrustAcc = cfg.vFull * cfg.kAcc; // 27.0 u/s^2
      const maxPushAcc = fullThrustAcc * BOUNDARY_CFG.pushMultiplier; // 1.2x full thrust

      let pushX = 0;
      let pushZ = 0;
      let maxFrac = 0;

      if (Math.abs(this.x) > softEdge) {
        const over = Math.abs(this.x) - softEdge;
        const frac = Math.min(1.0, over / BOUNDARY_CFG.softMargin);
        pushX = -Math.sign(this.x) * maxPushAcc * frac;
        if (frac > maxFrac) maxFrac = frac;
      }
      if (Math.abs(this.z) > softEdge) {
        const over = Math.abs(this.z) - softEdge;
        const frac = Math.min(1.0, over / BOUNDARY_CFG.softMargin);
        pushZ = -Math.sign(this.z) * maxPushAcc * frac;
        if (frac > maxFrac) maxFrac = frac;
      }

      this.vx += pushX * dt;
      this.vz += pushZ * dt;
      this.boundaryIntensity = maxFrac;
      this.boundaryWarning = maxFrac > 0.01;

      // 6) Integrate position
      this.x += this.vx * dt;
      this.z += this.vz * dt;

      // 7) Hard wall fallback at MAP_HALF
      if (this.x < -MAP_HALF) { this.x = -MAP_HALF; if (this.vx < 0) this.vx = 0; }
      if (this.x >  MAP_HALF) { this.x =  MAP_HALF; if (this.vx > 0) this.vx = 0; }
      if (this.z < -MAP_HALF) { this.z = -MAP_HALF; if (this.vz < 0) this.vz = 0; }
      if (this.z >  MAP_HALF) { this.z =  MAP_HALF; if (this.vz > 0) this.vz = 0; }

      // 8) Island & reef circle collision with elastic bounce (restitution = 0.2)
      for (const obs of obstacles) {
        const dx = this.x - obs.x;
        const dz = this.z - obs.z;
        const dist = Math.hypot(dx, dz);
        const minDist = this.radius + obs.radius;
        if (dist < minDist && dist > 1e-4) {
          const nx = dx / dist;
          const nz = dz / dist;
          this.x = obs.x + nx * minDist;
          this.z = obs.z + nz * minDist;
          const vn = this.vx * nx + this.vz * nz;
          if (vn < 0) {
            const j = -(1 + COLLISION_CFG.restitution) * vn;
            this.vx += j * nx;
            this.vz += j * nz;
            this.collisionCount++;
            if (splash && -vn > 3.5) {
              splash.burst(obs.x + nx * obs.radius, b.y + 0.4, obs.z + nz * obs.radius, 18, 8.0);
            }
          }
        }
      }

      this.speed = Math.hypot(this.vx, this.vz);

      // Update final buoyancy transform at post-collision position
      const bFinal = this.updateBuoyancy(t);

      // 9) Dynamic V-wake & bow/wave splash particles
      if (wake) {
        wake.update(dt, this.x, this.z, this.heading, this.speed, t);
      }
      if (splash) {
        this.sprayAccum += dt * (this.speed * 0.65);
        while (this.sprayAccum >= 1.0) {
          this.sprayAccum -= 1.0;
          const side = Math.random() < 0.5 ? -1 : 1;
          const bowX = this.x + fwdX * 3.8 + rightX * side * 1.1;
          const bowZ = this.z + fwdZ * 3.8 + rightZ * side * 1.1;
          splash.spawn(
            bowX,
            bFinal.y + 0.35,
            bowZ,
            rightX * side * (2.2 + Math.random() * 2.5) - fwdX * 1.5,
            2.2 + Math.random() * 2.4 + Math.max(0, slopeFwd) * 4.0,
            rightZ * side * (2.2 + Math.random() * 2.5) - fwdZ * 1.5,
            0.55 + Math.random() * 0.55,
            0.38 + Math.random() * 0.25
          );
        }
        splash.update(dt);
      }
    },

    updateBuoyancy(t) {
      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      const halfLen = 3.8;
      const halfBeam = 1.5;

      const bow = sampleWaveAtWorld(this.x + fwdX * halfLen, this.z + fwdZ * halfLen, t);
      const stern = sampleWaveAtWorld(this.x - fwdX * halfLen, this.z - fwdZ * halfLen, t);
      const stbd = sampleWaveAtWorld(this.x + rightX * halfBeam, this.z + rightZ * halfBeam, t);
      const port = sampleWaveAtWorld(this.x - rightX * halfBeam, this.z - rightZ * halfBeam, t);
      const center = sampleWaveAtWorld(this.x, this.z, t);

      const avgY = (bow.y + stern.y + stbd.y + port.y + center.y * 2.0) / 6.0;
      const slopeFwd = (bow.y - stern.y) / (halfLen * 2.0);
      const pitch = Math.atan(slopeFwd) * 0.88;
      // Add subtle heeling roll when turning
      const heel = -this.rudder * Math.min(1, this.speed / 22) * 0.14;
      const roll = Math.atan2(port.y - stbd.y, halfBeam * 2.0) * 0.88 + heel;

      group.position.set(this.x, avgY + 0.12, this.z);
      group.rotation.order = "YXZ";
      group.rotation.y = this.heading;
      group.rotation.x = pitch;
      group.rotation.z = roll;

      return { y: avgY, pitch, roll, slopeFwd, centerWave: center };
    },
  };

  return ship;
}

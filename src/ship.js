import * as THREE from "three";
import { buildVoxelGeometry, loadVoxModel } from "./voxLoader.js";
import { sampleWaveAtWorld, getSeabedY, WIND_DIR } from "./waves.js";
import {
  MAP_HALF,
  PLAYER_SHIP_CFG,
  BOUNDARY_CFG,
  COLLISION_CFG,
  evalWindFactor,
} from "./balance.js";

function buildFallbackHullMesh(options = {}) {
  const { sailAccent = 0xc93832, hullMid = 0x8a542d } = options;
  const voxels = [];
  const add = (x, y, z, color) => voxels.push({ x, y, z, color });
  for (let z = -14; z <= 12; z++) {
    const w = Math.max(1, Math.min(4, 5 - Math.floor(Math.abs(z) / 4)));
    for (let x = -w; x <= w; x++) {
      for (let y = 0; y <= 4; y++) {
        if (Math.abs(x) === w || y === 4 || y === 0) add(x, y, z, y === 4 ? 0xc79558 : hullMid);
      }
    }
  }
  for (let y = 5; y <= 18; y++) add(0, y, 0, 0x4b2c17);
  for (let x = -4; x <= 4; x++) {
    for (let sy = 8; sy <= 14; sy++) add(x, sy, -1, sy === 11 ? sailAccent : 0xf4ecdc);
  }
  const geom = buildVoxelGeometry(voxels, 0.27, [0, 2.0, 0]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  return new THREE.Mesh(geom, mat);
}

/**
 * R4 Refined Waterline Foam:
 * - Thin 1-2 logical-pixel white line hugging only the port/starboard hull sides
 * - Wider, broken-up splashy foam at the bow (pushing water)
 * - ZERO foam at the stern (handed off cleanly to the V-wake!)
 */
function createWaterlineFoam(halfLen = 4.6, halfBeam = 1.8) {
  const uniforms = { uTime: { value: 0 }, uSpeed: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uSpeed;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float bayer4(vec2 p) {
        vec2 m = mod(floor(p), 4.0);
        int idx = int(m.y) * 4 + int(m.x);
        float v = 0.0;
        if (idx == 0) v = 0.0; else if (idx == 1) v = 8.0; else if (idx == 2) v = 2.0; else if (idx == 3) v = 10.0;
        else if (idx == 4) v = 12.0; else if (idx == 5) v = 4.0; else if (idx == 6) v = 14.0; else if (idx == 7) v = 6.0;
        else if (idx == 8) v = 3.0; else if (idx == 9) v = 11.0; else if (idx == 10) v = 1.0; else if (idx == 11) v = 9.0;
        else if (idx == 12) v = 15.0; else if (idx == 13) v = 7.0; else if (idx == 14) v = 13.0; else v = 5.0;
        return (v + 0.5) / 16.0;
      }

      void main() {
        // p.y = -1 at bow, +1 at stern; p.x in [-1, +1] across beam
        vec2 p = (vUv - 0.5) * 2.0;

        // No foam behind stern (leave cleanly to V-wake)
        if (p.y > 0.58) discard;

        // Tapered hull half-width profile along ship length
        float hullHalfX = p.y < -0.15
          ? mix(0.62, 0.06, clamp((-p.y - 0.15) / 0.72, 0.0, 1.0))
          : mix(0.62, 0.52, clamp((p.y + 0.15) / 0.75, 0.0, 1.0));

        float distOut = abs(p.x) - hullHalfX;
        float dither = bayer4(gl_FragCoord.xy);
        float spdFac = 0.65 + 0.35 * clamp(uSpeed / 22.0, 0.0, 1.0);

        // 1) Thin 1-2px side waterline along port & starboard flanks
        float sideFadeStern = smoothstep(0.58, 0.36, p.y);
        float sideBand = smoothstep(-0.02, 0.01, distOut) * smoothstep(0.11, 0.03, distOut) * sideFadeStern;

        // 2) Wider, choppier broken foam at the bow wave (p.y < -0.42)
        float bowZone = smoothstep(-0.38, -0.78, p.y) * smoothstep(-1.02, -0.84, p.y);
        float bowNoise = hash21(floor(vec2(p.x * 14.0, p.y * 14.0 - uTime * 7.0)));
        float bowSpread = smoothstep(-0.04, 0.02, distOut) * smoothstep(0.32, 0.04, distOut);
        float bowFoam = bowZone * bowSpread * (0.55 + 0.65 * bowNoise);

        float signal = max(sideBand * 0.85, bowFoam) * spdFac;
        float alpha = step(0.42 + (dither - 0.5) * 0.30, signal) * 0.90;
        if (alpha < 0.05) discard;

        gl_FragColor = vec4(0.95, 1.0, 1.0, alpha);
      }
    `,
  });
  const geom = new THREE.PlaneGeometry(halfBeam * 2.5, halfLen * 2.25);
  geom.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.y = 0.14;
  mesh.renderOrder = 3;
  return { mesh, uniforms };
}

/**
 * Shallow-water seabed shadow cast below the ship.
 */
function createSeabedShadow(scene, halfLen = 4.5, halfBeam = 1.8) {
  const uniforms = { uOpacity: { value: 0.40 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float bowPinch = p.y < 0.0 ? (1.0 + (-p.y) * 0.45) : 1.0;
        float r = length(vec2(p.x * bowPinch, p.y));
        float a = smoothstep(1.0, 0.32, r) * uOpacity;
        if (a < 0.02) discard;
        gl_FragColor = vec4(0.03, 0.13, 0.24, a);
      }
    `,
  });
  const geom = new THREE.PlaneGeometry(halfBeam * 2.3, halfLen * 2.15);
  geom.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 1;
  scene.add(mesh);
  return { mesh, uniforms };
}

/**
 * R4 Nighttime warm lantern water reflection glow (additive blending on sea surface).
 */
function createLanternWaterGlow(scene, radius = 9.0) {
  const uniforms = { uIntensity: { value: 0.0 }, uTime: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uIntensity;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        if (uIntensity < 0.02) discard;
        vec2 p = (vUv - 0.5) * 2.0;
        float d = length(p);
        if (d > 1.0) discard;
        float flicker = 0.92 + 0.08 * sin(uTime * 9.0 + p.x * 4.0) * cos(uTime * 6.5 - p.y * 4.0);
        // Specular water shimmer streaks inside warm lantern halo
        float shimmer = 0.80 + 0.25 * sin(p.y * 18.0 - uTime * 4.2 + sin(p.x * 8.0));
        float falloff = pow(1.0 - d, 1.55) * uIntensity * flicker * shimmer;
        // art-spec 4.4 warm lantern glow color +(150, 105, 30) / 255
        vec3 col = vec3(0.68, 0.46, 0.14) * falloff;
        gl_FragColor = vec4(col, falloff);
      }
    `,
  });
  const geom = new THREE.PlaneGeometry(radius * 2, radius * 2);
  geom.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 3;
  scene.add(mesh);
  return { mesh, uniforms };
}

/**
 * R4 Upgraded Bright-White Pixel-Dithered V-Wake (matches Ref 03):
 * Starts narrow & bright white right at the stern, progressively widens, fades and breaks up with Bayer dithering.
 */
function createDynamicWake(scene, maxPoints = 52) {
  const vertsPerArm = maxPoints * 2;
  const totalVerts = vertsPerArm * 2;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2); // (across 0..1, along 0..1)
  const alphas = new Float32Array(totalVerts);
  const indices = [];

  for (let arm = 0; arm < 2; arm++) {
    const base = arm * vertsPerArm;
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = base + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("aUv", new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));
  geom.setIndex(indices);

  const uniforms = { uTime: { value: 0 }, uAmbientDark: { value: 0 } };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      attribute vec2 aUv;
      attribute float aAlpha;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        vUv = aUv;
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAmbientDark;
      varying vec2 vUv;
      varying float vAlpha;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float bayer4(vec2 p) {
        vec2 m = mod(floor(p), 4.0);
        int idx = int(m.y) * 4 + int(m.x);
        float v = 0.0;
        if (idx == 0) v = 0.0; else if (idx == 1) v = 8.0; else if (idx == 2) v = 2.0; else if (idx == 3) v = 10.0;
        else if (idx == 4) v = 12.0; else if (idx == 5) v = 4.0; else if (idx == 6) v = 14.0; else if (idx == 7) v = 6.0;
        else if (idx == 8) v = 3.0; else if (idx == 9) v = 11.0; else if (idx == 10) v = 1.0; else if (idx == 11) v = 9.0;
        else if (idx == 12) v = 15.0; else if (idx == 13) v = 7.0; else if (idx == 14) v = 13.0; else v = 5.0;
        return (v + 0.5) / 16.0;
      }

      void main() {
        if (vAlpha < 0.02) discard;
        // Soft cross-ribbon core (brightest in middle of each V arm)
        float crossCore = 1.0 - abs(vUv.x * 2.0 - 1.0);
        // Break up progressively toward tail (vUv.y -> 1)
        float n = vnoise(vec2(vUv.x * 5.0, vUv.y * 18.0 - uTime * 3.5));
        float breakup = mix(1.0, 0.35 + 0.85 * n, smoothstep(0.10, 0.85, vUv.y));
        float signal = vAlpha * (0.45 + 0.65 * crossCore) * breakup;

        float dither = bayer4(gl_FragCoord.xy);
        float pix = step(0.24 + (dither - 0.5) * 0.36, signal);
        if (pix < 0.5) discard;

        // Bright crisp white at stern fading to light cyan-white toward tail (matches Ref 03)
        vec3 colBright = vec3(0.96, 1.00, 1.00);
        vec3 colTail   = vec3(0.76, 0.96, 0.99);
        vec3 col = mix(colBright, colTail, smoothstep(0.15, 0.85, vUv.y));
        col *= (1.0 - uAmbientDark * 0.40);
        float alpha = clamp(mix(0.96, 0.55, vUv.y), 0.35, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(mesh);

  const trail = [];
  let sampleAccum = 0;

  return {
    mesh,
    uniforms,
    clear() {
      trail.length = 0;
      alphas.fill(0);
      geom.attributes.aAlpha.needsUpdate = true;
    },
    seedBehind(x, z, heading, speed, t, ampScale = 1.0, speedScale = 1.0) {
      trail.length = 0;
      const sinH = Math.sin(heading);
      const cosH = Math.cos(heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;
      for (let i = 0; i < 28; i++) {
        const dist = 3.2 + i * 1.35;
        trail.push({
          x: x - fwdX * dist,
          z: z - fwdZ * dist,
          rx: rightX,
          rz: rightZ,
          age: i * 0.085,
          speed,
        });
      }
      this.rebuildGeometry(t, ampScale, speedScale);
    },
    update(dt, x, z, heading, speed, t, ampScale = 1.0, speedScale = 1.0) {
      uniforms.uTime.value = t;
      const sinH = Math.sin(heading);
      const cosH = Math.cos(heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      const maxAge = 2.6;
      for (let i = trail.length - 1; i >= 0; i--) {
        trail[i].age += dt;
        if (trail[i].age > maxAge) trail.splice(i, 1);
      }

      sampleAccum += dt;
      if (speed > 1.8 && sampleAccum >= 0.04) {
        sampleAccum = 0;
        trail.unshift({
          x: x - fwdX * 3.3,
          z: z - fwdZ * 3.3,
          rx: rightX,
          rz: rightZ,
          age: 0,
          speed,
        });
        if (trail.length > maxPoints) trail.pop();
      }
      this.rebuildGeometry(t, ampScale, speedScale);
    },
    rebuildGeometry(t, ampScale = 1.0, speedScale = 1.0) {
      uniforms.uTime.value = t;
      const n = trail.length;
      const maxAge = 2.6;
      for (let arm = 0; arm < 2; arm++) {
        const sign = arm === 0 ? -1 : 1;
        const base = arm * vertsPerArm;
        for (let i = 0; i < maxPoints; i++) {
          const p = i < n ? trail[i] : (n > 0 ? trail[n - 1] : { x: 0, z: 0, rx: 1, rz: 0, age: maxAge, speed: 0 });
          const alongFrac = Math.min(1.0, p.age / maxAge);
          const life = Math.max(0, 1.0 - alongFrac);
          const speedNorm = Math.min(1.0, p.speed / 18.0);

          // Narrow bright start at stern (spread 0.55), fanning out into crisp V
          const spread = 0.55 + p.age * (2.15 + speedNorm * 1.45);
          const halfRibbon = 0.42 + p.age * 0.72;

          const innerOff = sign * Math.max(0.05, spread - halfRibbon);
          const outerOff = sign * (spread + halfRibbon);

          const ix = p.x + p.rx * innerOff;
          const iz = p.z + p.rz * innerOff;
          const ox = p.x + p.rx * outerOff;
          const oz = p.z + p.rz * outerOff;

          const wy = n > 0 && i < n ? sampleWaveAtWorld(p.x, p.z, t, 2, ampScale, speedScale).y + 0.18 : -10;
          const a = (i < n ? Math.pow(life, 1.35) * speedNorm * 1.05 : 0);

          const vi = (base + i * 2) * 3;
          const ui = (base + i * 2) * 2;
          positions[vi] = ix;
          positions[vi + 1] = wy;
          positions[vi + 2] = iz;
          uvs[ui] = 0;
          uvs[ui + 1] = alongFrac;
          alphas[base + i * 2] = a;

          positions[vi + 3] = ox;
          positions[vi + 4] = wy;
          positions[vi + 5] = oz;
          uvs[ui + 2] = 1;
          uvs[ui + 3] = alongFrac;
          alphas[base + i * 2 + 1] = a;
        }
      }
      geom.attributes.position.needsUpdate = true;
      geom.attributes.aUv.needsUpdate = true;
      geom.attributes.aAlpha.needsUpdate = true;
    },
  };
}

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
  const cfg = options.cfg || PLAYER_SHIP_CFG;
  const {
    team = "player",
    voxUrl = cfg.voxUrl,
    voxelSize = 0.12,
    yPivotOffset = cfg.yPivotOffset ?? 8,
    radius = cfg.radius,
    maxHp = cfg.hp,
    mass = cfg.mass,
    name = cfg.name || "船只",
    enableWake = true,
    enableSplash = true,
    foamScale = cfg.foamScale ?? 1.0,
    fallbackOptions = {},
  } = options;

  const group = new THREE.Group();
  let hullMesh = buildFallbackHullMesh(fallbackOptions);
  group.add(hullMesh);

  const waterlineFoam = createWaterlineFoam(4.6 * foamScale, 1.85 * foamScale);
  group.add(waterlineFoam.mesh);

  const seabedShadow = createSeabedShadow(scene, 4.5 * foamScale, 1.8 * foamScale);
  const lanternGlow = createLanternWaterGlow(scene, 9.2 * foamScale);

  // Warm stern lantern point light (driven by weather lanternIntensity in rain/storm)
  const lanternLight = new THREE.PointLight(0xffcf70, 0.0, 26);
  lanternLight.position.set(0, 3.4 * foamScale, 3.8 * foamScale);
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
    team,
    cfg,
    name,
    group,
    waterlineFoam,
    seabedShadow,
    lanternGlow,
    lanternLight,
    get hullMesh() { return hullMesh; },
    get voxLoaded() { return voxLoaded; },
    voxReadyPromise,
    wake,
    splash,

    x: 0,
    z: 0,
    vx: 0,
    vz: 0,
    heading: 0,
    rudder: 0,
    sailLevel: 1,
    radius,
    mass,
    maxHp,
    hp: maxHp,
    portCd: 0,
    stbdCd: 0,
    flashTimer: 0,
    sinking: false,
    sinkTimer: 0,
    dead: false,

    speed: 0,
    windFactor: 1.0,
    windLabel: "侧风",
    surfFactor: 1.0,
    surfState: "平稳",
    boundaryIntensity: 0,
    boundaryWarning: false,
    collisionCount: 0,
    sprayAccum: 0,
    isDragged: false,

    setSailLevel(lvl) {
      this.sailLevel = Math.max(0, Math.min(2, lvl));
    },

    takeDamage(dmg) {
      if (this.sinking || this.dead) return false;
      const d = Math.max(1, Math.round(dmg));
      this.hp = Math.max(0, this.hp - d);
      this.flashTimer = 0.08;
      if (this.hp <= 0) {
        this.sinking = true;
        this.sinkTimer = 0;
      }
      return true;
    },

    updateHitVisuals(dt) {
      this.portCd = Math.max(0, this.portCd - dt);
      this.stbdCd = Math.max(0, this.stbdCd - dt);
      if (this.flashTimer > 0) {
        this.flashTimer = Math.max(0, this.flashTimer - dt);
        if (hullMesh.material && hullMesh.material.emissive) {
          hullMesh.material.emissive.setHex(this.flashTimer > 0 ? 0xffffff : 0x000000);
          hullMesh.material.emissiveIntensity = this.flashTimer > 0 ? 0.78 : 0.0;
        }
      }
      if (this.sinking) {
        this.sinkTimer += dt;
        if (this.sinkTimer >= 3.0) {
          this.dead = true;
          this.group.visible = false;
          this.seabedShadow.mesh.visible = false;
          this.lanternGlow.mesh.visible = false;
        }
      }
    },

    dispose() {
      scene.remove(this.group);
      scene.remove(this.seabedShadow.mesh);
      scene.remove(this.lanternGlow.mesh);
      if (this.wake) scene.remove(this.wake.mesh);
      if (this.splash) {
        // splash pool owned only by player; ignore for enemies
      }
    },

    stepPhysics(dt, input, obstacles, t, weather, options = {}) {
      const ampScale = weather.ampScale;
      const speedScale = weather.speedScale;
      const handlingMult = weather.handlingMult ?? 1.0;
      const maxSpeedMult = options.maxSpeedMult ?? 1.0;

      this.updateHitVisuals(dt);
      if (this.sinking || this.dead) {
        this.updateBuoyancy(t, weather);
        return;
      }

      const steerTarget = (input.left ? 1 : 0) - (input.right ? 1 : 0);
      this.rudder += (steerTarget - this.rudder) * Math.min(1, dt * 7.5);

      const curSpeed = Math.hypot(this.vx, this.vz);
      const turnAuthority = 0.35 + 0.65 * Math.min(1.0, curSpeed / (cfg.vHalf * 0.85));
      this.heading += this.rudder * cfg.maxTurnRate * handlingMult * turnAuthority * dt;

      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      const cosWind = fwdX * WIND_DIR.x + fwdZ * WIND_DIR.z;
      this.windFactor = evalWindFactor(cosWind);
      this.windLabel = cosWind > 0.45 ? "顺风" : (cosWind < -0.45 ? "逆风" : "侧风");

      const b = this.updateBuoyancy(t, weather);
      const slopeFwd = b.slopeFwd;
      const surfMod = Math.max(-0.22, Math.min(0.26, -slopeFwd * 0.95));
      this.surfFactor = 1.0 + surfMod;
      this.surfState = surfMod > 0.06 ? "顺浪加速" : (surfMod < -0.06 ? "爬浪阻力" : "平稳");

      let vFwd = this.vx * fwdX + this.vz * fwdZ;
      let vLat = this.vx * rightX + this.vz * rightZ;

      const baseTarget = this.sailLevel === 2 ? cfg.vFull : (this.sailLevel === 1 ? cfg.vHalf : 0);
      const vTarget = baseTarget * this.windFactor * this.surfFactor * handlingMult;
      const k = vTarget > vFwd ? cfg.kAcc : cfg.kDec;
      vFwd += (vTarget - vFwd) * Math.min(1.0, k * dt);
      vLat *= Math.exp(-cfg.kLat * dt);

      this.vx = fwdX * vFwd + rightX * vLat;
      this.vz = fwdZ * vFwd + rightZ * vLat;

      // Clamp max speed (allows whipMaxSpeedMult = 1.35 when harpoon-whipping)
      const cap = cfg.vFull * 1.15 * maxSpeedMult;
      const spdNow = Math.hypot(this.vx, this.vz);
      if (spdNow > cap) {
        this.vx = (this.vx / spdNow) * cap;
        this.vz = (this.vz / spdNow) * cap;
      }

      // Soft boundary pushback (160 world px = 16.0 u inside MAP_HALF = 160)
      const softEdge = MAP_HALF - BOUNDARY_CFG.softMargin;
      const fullThrustAcc = cfg.vFull * cfg.kAcc;
      const maxPushAcc = fullThrustAcc * BOUNDARY_CFG.pushMultiplier;

      let pushX = 0, pushZ = 0, maxFrac = 0;
      if (Math.abs(this.x) > softEdge) {
        const frac = Math.min(1.0, (Math.abs(this.x) - softEdge) / BOUNDARY_CFG.softMargin);
        pushX = -Math.sign(this.x) * maxPushAcc * frac;
        if (frac > maxFrac) maxFrac = frac;
      }
      if (Math.abs(this.z) > softEdge) {
        const frac = Math.min(1.0, (Math.abs(this.z) - softEdge) / BOUNDARY_CFG.softMargin);
        pushZ = -Math.sign(this.z) * maxPushAcc * frac;
        if (frac > maxFrac) maxFrac = frac;
      }

      this.vx += pushX * dt;
      this.vz += pushZ * dt;
      this.boundaryIntensity = maxFrac;
      this.boundaryWarning = maxFrac > 0.01;

      this.x += this.vx * dt;
      this.z += this.vz * dt;

      if (this.x < -MAP_HALF) { this.x = -MAP_HALF; if (this.vx < 0) this.vx = 0; }
      if (this.x >  MAP_HALF) { this.x =  MAP_HALF; if (this.vx > 0) this.vx = 0; }
      if (this.z < -MAP_HALF) { this.z = -MAP_HALF; if (this.vz < 0) this.vz = 0; }
      if (this.z >  MAP_HALF) { this.z =  MAP_HALF; if (this.vz > 0) this.vz = 0; }

      // Island & reef collisions (callback reports impact velocity for energy damage)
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
            const impactSpeed = -vn;
            const j = -(1 + COLLISION_CFG.restitution) * vn;
            this.vx += j * nx;
            this.vz += j * nz;
            this.collisionCount++;
            if (options.onIslandImpact) {
              options.onIslandImpact(this, obs, impactSpeed, obs.x + nx * obs.radius, b.y + 0.5, obs.z + nz * obs.radius);
            }
            if (splash && impactSpeed > 3.5) {
              splash.burst(obs.x + nx * obs.radius, b.y + 0.4, obs.z + nz * obs.radius, 18, 8.0);
            }
          }
        }
      }

      this.speed = Math.hypot(this.vx, this.vz);
      const bFinal = this.updateBuoyancy(t, weather);

      if (wake) {
        wake.uniforms.uAmbientDark.value = weather.ambientDark ?? 0;
        wake.update(dt, this.x, this.z, this.heading, this.speed, t, ampScale, speedScale);
      }
      if (splash) {
        this.sprayAccum += dt * (this.speed * 0.65);
        while (this.sprayAccum >= 1.0) {
          this.sprayAccum -= 1.0;
          const side = Math.random() < 0.5 ? -1 : 1;
          const bowX = this.x + fwdX * 3.8 + rightX * side * 1.1;
          const bowZ = this.z + fwdZ * 3.8 + rightZ * side * 1.1;
          splash.spawn(
            bowX, bFinal.y + 0.35, bowZ,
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

    updateBuoyancy(t, weather = { ampScale: 1, speedScale: 1, lanternIntensity: 0 }) {
      const ampScale = weather.ampScale ?? 1.0;
      const speedScale = weather.speedScale ?? 1.0;
      const lanternInt = weather.lanternIntensity ?? 0.0;

      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      const halfLen = 3.8 * foamScale;
      const halfBeam = 1.5 * foamScale;

      const bow = sampleWaveAtWorld(this.x + fwdX * halfLen, this.z + fwdZ * halfLen, t, 4, ampScale, speedScale);
      const stern = sampleWaveAtWorld(this.x - fwdX * halfLen, this.z - fwdZ * halfLen, t, 4, ampScale, speedScale);
      const stbd = sampleWaveAtWorld(this.x + rightX * halfBeam, this.z + rightZ * halfBeam, t, 4, ampScale, speedScale);
      const port = sampleWaveAtWorld(this.x - rightX * halfBeam, this.z - rightZ * halfBeam, t, 4, ampScale, speedScale);
      const center = sampleWaveAtWorld(this.x, this.z, t, 4, ampScale, speedScale);

      const avgY = (bow.y + stern.y + stbd.y + port.y + center.y * 2.0) / 6.0;
      const slopeFwd = (bow.y - stern.y) / (halfLen * 2.0);
      const pitch = Math.atan(slopeFwd) * 0.88;
      const heel = -this.rudder * Math.min(1, this.speed / 22) * 0.14;
      const sinkDrop = this.sinking ? Math.min(1.0, this.sinkTimer / 3.0) * 6.5 : 0;
      const roll = Math.atan2(port.y - stbd.y, halfBeam * 2.0) * 0.88 + heel + (this.sinking ? sinkDrop * 0.12 : 0);

      group.position.set(this.x, avgY + 0.12 - sinkDrop, this.z);
      group.rotation.order = "YXZ";
      group.rotation.y = this.heading;
      group.rotation.x = pitch;
      group.rotation.z = roll;

      waterlineFoam.uniforms.uTime.value = t;
      waterlineFoam.uniforms.uSpeed.value = this.speed;
      waterlineFoam.mesh.visible = group.visible && !this.sinking;

      const sx = this.x + 1.15;
      const sz = this.z + 0.85;
      const bedY = getSeabedY(sx, sz);
      const waterDepth = Math.max(0.2, avgY - bedY);
      const shadowAlpha = Math.max(0.0, 0.42 * (1.0 - Math.min(1.0, (waterDepth - 1.4) / 4.2)));
      seabedShadow.mesh.visible = group.visible && !this.sinking && shadowAlpha > 0.02;
      seabedShadow.mesh.position.set(sx, bedY + 0.14, sz);
      seabedShadow.mesh.rotation.y = this.heading;
      seabedShadow.uniforms.uOpacity.value = shadowAlpha;

      // Nighttime lantern point light + additive warm glow on sea surface
      lanternLight.intensity = this.sinking ? 0 : lanternInt * 3.8;
      lanternGlow.mesh.visible = group.visible && !this.sinking && lanternInt > 0.05;
      lanternGlow.mesh.position.set(this.x, avgY + 0.22, this.z);
      lanternGlow.uniforms.uIntensity.value = lanternInt * 0.92;
      lanternGlow.uniforms.uTime.value = t;

      return { y: avgY, pitch, roll, slopeFwd, centerWave: center };
    },
  };

  return ship;
}

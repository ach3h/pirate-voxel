import { nearestOnHull, obstacleCircles } from "./hullCollision.js";
import * as THREE from "three";
import { audio } from "./audio.js";
import { buildVoxelGeometry, loadVoxModel } from "./voxLoader.js";
import { sampleWaveAtWorld, sampleWakeSurface, getSeabedY, WIND_DIR, swellPulse, buildWaveGLSL, waveDirectionAt } from "./waves.js";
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
let lanternWaveGLSL = null;
function createLanternWaterGlow(scene, radius = 9.0) {
  const uniforms = { uIntensity: { value: 0.0 }, uTime: { value: 0 }, uDown: { value: new THREE.Vector2(0, 1) }, uCenter: { value: new THREE.Vector2() }, uRadius: { value: 18.4 }, uAmpScale: { value: 1 }, uSpeedScale: { value: 1 }, uWaveDir: { value: new THREE.Vector2(1, 0) } };
  if (!lanternWaveGLSL) lanternWaveGLSL = buildWaveGLSL();
  const additive = {
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    side: THREE.DoubleSide,
  };
  const mat = new THREE.ShaderMaterial({
    ...additive,
    uniforms,
    polygonOffset: true,
    polygonOffsetFactor: -2.0,
    polygonOffsetUnits: -4.0,
    vertexShader: `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uAmpScale;
      uniform float uSpeedScale;
      varying vec2 vUv;
      varying vec3 vGlowWorld;
      ${lanternWaveGLSL}
      void main() {
        vUv = uv;
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        if (uIntensity >= 0.02) {
          vec2 basePos = wp.xz;
          WaveSample ws = evalGerstnerDisplaced(basePos, uTime, uAmpScale, uSpeedScale);
          basePos = wp.xz - ws.disp.xz;
          ws = evalGerstnerDisplaced(basePos, uTime, uAmpScale, uSpeedScale);
          basePos = wp.xz - ws.disp.xz;
          ws = evalGerstnerDisplaced(basePos, uTime, uAmpScale, uSpeedScale);
          wp.y = ws.disp.y + 0.5;
        }
        vGlowWorld = wp;
        // Move toward the camera along the view ray to reduce clipping without shifting the glow on screen.
        wp += normalize(cameraPosition - wp) * 1.6;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uIntensity;
      uniform float uTime;
      uniform vec2 uDown;
      uniform vec2 uCenter;
      uniform float uRadius;
      varying vec2 vUv;
      varying vec3 vGlowWorld;
      void main() {
        if (uIntensity < 0.02) discard;
        vec2 p = (vUv - 0.5) * 2.0;
        float d = length(p);
        if (d > 1.0) discard;
        float flicker = 0.92 + 0.08 * sin(uTime * 9.0 + p.x * 4.0) * cos(uTime * 6.5 - p.y * 4.0);
        float edge = 1.0 - smoothstep(0.65, 1.0, d);
        float halo = exp(-d * d * 7.0) * edge;

        // Broken reflection extending down the screen from the lantern.
        vec2 localGlow = (vGlowWorld.xz - uCenter) / uRadius;
        float ry = dot(localGlow, uDown) + 0.05;
        float sideCoord = dot(localGlow, vec2(uDown.y, -uDown.x));
        float width = 0.085 + max(0.0, ry) * 0.13;
        float wobble = sin(ry * 21.0 + uTime * 2.2) * 0.025;
        float rx = (sideCoord - wobble) / width;
        float band = exp(-rx * rx);
        float ripple = 0.5 + 0.5 * sin(ry * 60.0 - uTime * 3.4 + sin(sideCoord * 18.0 + ry * 8.0) * 1.5);
        float dash = smoothstep(0.45, 0.85, ripple);
        float reflection = band * dash * smoothstep(-0.05, 0.08, ry) * (1.0 - smoothstep(0.35, 0.98, ry));
        float sideBand = exp(-pow((sideCoord + 0.19 + wobble) / 0.045, 2.0));
        float sideReflection = sideBand * dash * smoothstep(0.0, 0.1, ry) * (1.0 - smoothstep(0.25, 0.65, ry)) * 0.30;

        vec3 col = vec3(1.0, 0.43, 0.10) * halo * 0.30
                 + vec3(1.0, 0.60, 0.20) * (reflection + sideReflection) * 0.36;
        col *= uIntensity * flicker;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const geom = new THREE.PlaneGeometry(radius * 4, radius * 4, 24, 24);
  geom.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  uniforms.uRadius.value = radius * 2;
  mesh.onBeforeRender = (renderer, sc, camera) => {
    const e = camera.matrixWorld.elements;
    // Camera up projected onto the water plane; its opposite points down the screen.
    uniforms.uDown.value.set(-e[4], -e[6]).normalize();
    uniforms.uCenter.value.set(mesh.position.x, mesh.position.z);
    const dir = waveDirectionAt(uniforms.uTime.value);
    uniforms.uWaveDir.value.set(dir.x, dir.z);
  };
  scene.add(mesh);

  const haloMat = new THREE.ShaderMaterial({
    ...additive,
    uniforms,
    vertexShader: `
      varying vec2 vUv;
      uniform float uTime;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        mv.xy += position.xy;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uIntensity;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float d = length(p);
        if (d >= 1.0 || uIntensity < 0.02) discard;
        float glow = exp(-d * d * 5.0) * (1.0 - smoothstep(0.7, 1.0, d));
        float core = exp(-d * d * 65.0);
        float flicker = 0.94 + 0.06 * sin(uTime * 8.0);
        vec3 col = (vec3(1.0, 0.46, 0.12) * glow * 0.24 + vec3(1.0, 0.72, 0.32) * core * 0.12);
        gl_FragColor = vec4(col * uIntensity * flicker, 1.0);
      }
    `,
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(radius * 1.25, radius * 1.25), haloMat);
  halo.position.y = 2.2;
  halo.frustumCulled = false;
  halo.renderOrder = 6;
  mesh.add(halo);
  return { mesh, uniforms, halo };
}

/**
 * Historical curved pixel-dithered V-wake:
 * Starts narrow & bright white right at the stern, progressively widens, fades and breaks up with Bayer dithering.
 */
const heaveInverse = new THREE.Quaternion();
export const cameraWaveVisual = {
  distance: 110,
  targetX: 0,
  targetZ: 0,
  distanceScale: Math.tan(35 * Math.PI / 360) / Math.tan(20 * Math.PI / 360),
};

function createDynamicWake(scene, initialScale = 1.0, maxPoints = 44) {
  const across = 2;
  const vertsPerArm = maxPoints * across;
  const totalVerts = vertsPerArm * 2;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2); // (across 0..1, along 0..1)
  const alphas = new Float32Array(totalVerts);
  const indices = [];

  for (let arm = 0; arm < 2; arm++) {
    const base = arm * vertsPerArm;
    for (let i = 0; i < maxPoints - 1; i++) {
        for (let j = 0; j < across - 1; j++) {
          const a = base + i * across + j;
          const b = a + across;
          indices.push(a, a + 1, b, a + 1, b + 1, b);
        }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("aUv", new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));
  const sides = new Float32Array(totalVerts);
  for (let k = 0; k < totalVerts; k++) sides[k] = k < vertsPerArm ? -1 : 1;
  geom.setAttribute("aSide", new THREE.BufferAttribute(sides, 1));
  const offsets = new Float32Array(totalVerts * 2);
  geom.setAttribute("aOffset", new THREE.BufferAttribute(offsets, 2));
  const tangents = new Float32Array(totalVerts * 2);
  geom.setAttribute("aTangent", new THREE.BufferAttribute(tangents, 2));
  geom.setIndex(indices);

  const uniforms = {
    uTime: { value: 0 },
    uAmbientDark: { value: 0 },
    uResolution: { value: new THREE.Vector2(320, 240) },
    uShipLengths: { value: 3.7 }
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      attribute vec2 aUv;
      attribute float aAlpha;
      attribute float aSide;
      attribute vec2 aOffset;
      attribute vec2 aTangent;
      uniform vec2 uResolution;
      uniform float uShipLengths;
      varying float vSide;
      varying vec2 vWorld;
      varying vec2 vUv;
      varying float vAlpha;
      void main() {
        vSide = aSide;
        vWorld = position.xz;
        vUv = aUv;
        vAlpha = aAlpha;
        float along = aUv.y * uShipLengths;
        float t = clamp((along - 0.5) / max(0.001, uShipLengths - 0.5), 0.0, 1.0);
        float widthPx = mix(2.0, 7.0, t);
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vec4 next = projectionMatrix * modelViewMatrix * vec4(position + vec3(aOffset.x, 0.0, aOffset.y) * 0.1, 1.0);
        vec2 dir = (next.xy / next.w - clip.xy / clip.w) * uResolution;
        dir = length(dir) > 0.000001 ? normalize(dir) : vec2(1.0, 0.0);
        vec4 tangentClip = projectionMatrix * modelViewMatrix * vec4(position + vec3(aTangent.x, 0.0, aTangent.y) * 0.1, 1.0);
        vec2 tangent = (tangentClip.xy / tangentClip.w - clip.xy / clip.w) * uResolution;
        if (length(tangent) > 0.000001) {
          vec2 perpendicular = normalize(vec2(-tangent.y, tangent.x));
          dir = dot(perpendicular, dir) < 0.0 ? -perpendicular : perpendicular;
        }
        clip.xy += dir * (aUv.x * 2.0 - 1.0) * widthPx / uResolution * clip.w;
        gl_Position = clip;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uShipLengths;
      uniform float uAmbientDark;
      varying float vSide;
      varying vec2 vWorld;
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
        if (vAlpha < 0.005) discard;
        float u = vUv.y;
        float along = u * uShipLengths;
        if (u >= 0.98 || along > 4.0) discard;
        float t = clamp((along - 0.5) / max(0.001, uShipLengths * 0.98 - 0.5), 0.0, 1.0);
        float alpha = 0.9 * (1.0 - t) * min(1.0, vAlpha);
        float dither = bayer4(gl_FragCoord.xy);
        if (u > 0.5) {
          float mid = (u - 0.5) / 0.5;
          // Separate foam clusters begin at the middle and shrink into dots.
          float phase = along * 3.4 + vSide * 0.31;
          float cell = floor(phase);
          float f = fract(phase);
          float jitter = hash21(vec2(cell, vSide + 4.0));
          float dash = abs(f - (0.46 + 0.08 * jitter));
          float halfDash = mix(0.34, 0.13, mid);
          float crossDist = abs(vUv.x * 2.0 - 1.0);
          float shape = 1.0 - (dash / halfDash) * (dash / halfDash);
          if (shape < crossDist * crossDist * mix(0.15, 0.85, mid)) discard;
          if (mid > 0.72 && dither > mix(1.0, 0.35, (mid - 0.72) / 0.28)) discard;
        }
        if (alpha < 0.008) discard;
        vec3 col = vec3(1.0) * (1.0 - uAmbientDark * 0.22);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.onBeforeRender = (renderer) => {
    const target = renderer.getRenderTarget();
    if (target) uniforms.uResolution.value.set(target.width, target.height);
    else renderer.getDrawingBufferSize(uniforms.uResolution.value);
  };
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(mesh);

  // Historical stern positions, newest first. The first point follows the stern.
  const trail = [];
  const samples = Array.from({ length: maxPoints }, () => ({ x: 0, z: 0, rx: 1, rz: 0, y: 0 }));
  let shipLength = 8.0 * initialScale;
  let sternOffset = 4.86 * initialScale;
  let widthScale = initialScale;
  let fade = 1;
  let initialized = false;
  let seedInfo = null;
  let renderedLength = 0;

  function stern(x, z, heading) {
    return { x: x + Math.sin(heading) * sternOffset, z: z + Math.cos(heading) * sternOffset };
  }
  function historyPoint(x, z, h) {
    const rx = Math.cos(h), rz = -Math.sin(h);
    const offset = 0.85 * widthScale;
    return { x, z, h, left: [x - rx * offset, z - rz * offset], right: [x + rx * offset, z + rz * offset] };
  }

  const api = {
    mesh,
    uniforms,
    get info() { return { length: renderedLength, shipLength, sternOffset, fade, points: trail.length }; },
    samples,
    setDimensions(length, sternZ, beam) {
      if (length > 0.5) shipLength = length;
      if (sternZ > 0) sternOffset = sternZ;
      widthScale = Math.max(0.65, Math.min(1.6, beam / 1.8));
      if (seedInfo) {
        const s = seedInfo;
        this.seedBehind(s.x, s.z, s.heading, s.speed, s.t, s.ampScale, s.speedScale);
      }
    },
    clear() {
      trail.length = 0;
      initialized = false;
      renderedLength = 0;
      seedInfo = null;
      alphas.fill(0);
      geom.attributes.aAlpha.needsUpdate = true;
    },
    seedBehind(x, z, heading, speed, t, ampScale = 1.0, speedScale = 1.0) {
      seedInfo = { x, z, heading, speed, t, ampScale, speedScale };
      trail.length = 0;
      const p = stern(x, z, heading);
      const length = shipLength * 3.7;
      for (let i = 0; i <= 40; i++) {
        const d = length * i / 40;
        trail.push(historyPoint(p.x + Math.sin(heading) * d, p.z + Math.cos(heading) * d, heading));
      }
      fade = 1;
      initialized = true;
      this.rebuildGeometry(t, ampScale, speedScale);
    },
    update(dt, x, z, heading, speed, t, ampScale = 1.0, speedScale = 1.0) {
      seedInfo = null;
      const p = stern(x, z, heading);
      if (!initialized || trail.length === 0) {
        trail.push(historyPoint(p.x, p.z, heading));
        initialized = true;
      }
      const head = trail[0];
      const jump = Math.hypot(p.x - head.x, p.z - head.z);
      if (jump > shipLength * 2.5) {
        trail.length = 0;
        trail.push(historyPoint(p.x, p.z, heading));
      } else if (trail.length === 1) {
        if (jump > 0.05) trail.unshift(historyPoint(p.x, p.z, heading));
      } else {
        // trail[0] is a moving endpoint; fix it once enough distance accumulated.
        const prev = trail[1];
        const d = Math.hypot(p.x - prev.x, p.z - prev.z);
        if (d > shipLength * 0.09) {
          trail.unshift(historyPoint(p.x, p.z, heading));
        } else {
          trail[0] = historyPoint(p.x, p.z, heading);
        }
      }

      if (speed > 1.8) fade = Math.min(1, fade + dt * 2.0);
      else fade = Math.max(0, fade - dt * 0.45);

      let acc = 0;
      const maxLen = shipLength * 3.7;
      for (let i = 1; i < trail.length; i++) {
        acc += Math.hypot(trail[i].x - trail[i - 1].x, trail[i].z - trail[i - 1].z);
        if (acc > maxLen + shipLength * 0.2) {
          trail.length = i + 1;
          break;
        }
      }
      this.rebuildGeometry(t, ampScale, speedScale);
    },
    rebuildGeometry(t, ampScale = 1.0, speedScale = 1.0) {
      uniforms.uTime.value = t;
      if (fade <= 0.001) {
        if (alphas[0] !== 0) {
          alphas.fill(0);
          geom.attributes.aAlpha.needsUpdate = true;
        }
        return;
      }
      if (trail.length < 2) {
        renderedLength = 0;
        alphas.fill(0);
        geom.attributes.aAlpha.needsUpdate = true;
        return;
      }
      let available = 0;
      for (let i = 1; i < trail.length; i++) {
        available += Math.hypot(trail[i].x - trail[i - 1].x, trail[i].z - trail[i - 1].z);
      }
      const maxLen = shipLength * 3.7;
      const length = Math.min(available, maxLen);
      renderedLength = length;
      uniforms.uShipLengths.value = Math.max(0.001, length / shipLength);

      let seg = 0;
      let segStart = 0;
      let segLen = Math.hypot(trail[1].x - trail[0].x, trail[1].z - trail[0].z);
      for (let i = 0; i < maxPoints; i++) {
        const d = length * i / (maxPoints - 1);
        while (seg < trail.length - 2 && segStart + segLen < d) {
          segStart += segLen;
          seg++;
          segLen = Math.hypot(trail[seg + 1].x - trail[seg].x, trail[seg + 1].z - trail[seg].z);
        }
        const a = trail[seg], b = trail[seg + 1];
        const f = segLen > 1e-6 ? Math.max(0, Math.min(1, (d - segStart) / segLen)) : 0;
        const s = samples[i];
        s.x = a.x + (b.x - a.x) * f;
        s.z = a.z + (b.z - a.z) * f;
        const delta = Math.atan2(Math.sin(b.h - a.h), Math.cos(b.h - a.h));
        const h = a.h + delta * f;
        s.h = h;
        s.rx = Math.cos(h);
        s.rz = -Math.sin(h);
        s.left ??= [0, 0];
        s.right ??= [0, 0];
        for (const key of ["left", "right"]) {
          s[key][0] = a[key][0] + (b[key][0] - a[key][0]) * f;
          s[key][1] = a[key][1] + (b[key][1] - a[key][1]) * f;
        }
      }

      for (let arm = 0; arm < 2; arm++) {
        const sign = arm === 0 ? -1 : 1;
        const base = arm * vertsPerArm;
        for (let i = 0; i < maxPoints; i++) {
          const p = samples[i];
          const u = i / (maxPoints - 1);
          const later = Math.max(0, (u - 1 / 3) / (2 / 3));
          // Each arm opens 17.5 degrees outward from the historical sailing path.
          let expansion = length * u * Math.tan(17.5 * Math.PI / 180.0);
          // During tight turns, keep the inner arm from folding over itself.
          const i0 = Math.max(0, i - 3), i1 = Math.min(maxPoints - 1, i + 3);
          const s0 = samples[i0], s1 = samples[i1];
          const dh = Math.atan2(Math.sin(s1.h - s0.h), Math.cos(s1.h - s0.h));
          const span = Math.max(0.001, length * (i1 - i0) / (maxPoints - 1));
          const inwardCurve = sign * dh / span;
          if (inwardCurve > 0.0001) {
            const availableRadius = Math.max(0, 0.62 / inwardCurve - 0.85 * widthScale);
            // Smooth minimum leaves gentle turns and straight sailing unchanged.
            const k = Math.max(0.2, shipLength * 0.12);
            const diff = availableRadius - expansion;
            expansion = Math.min(expansion, availableRadius) -
              Math.max(0, k - Math.abs(diff)) ** 2 / (4 * k);
            expansion = Math.max(0, expansion);
          }
          const edge = arm === 0 ? p.left : p.right;
          const cx = edge[0] + p.rx * sign * expansion;
          const cz = edge[1] + p.rz * sign * expansion;
          const surface = sampleWakeSurface(cx, cz, t, ampScale, speedScale);
          const lateralSlope = surface.gx * p.rx + surface.gz * p.rz;
          for (let side = 0; side < across; side++) {
            const v = side / (across - 1);
            const k = base + i * across + side;
            positions[k * 3] = cx;
            positions[k * 3 + 1] = surface.y + 0.22;
            positions[k * 3 + 2] = cz;
            offsets[k * 2] = p.rx;
            offsets[k * 2 + 1] = p.rz;
            const spread = Math.tan(17.5 * Math.PI / 180.0) * sign;
            tangents[k * 2] = -p.rz + p.rx * spread;
            tangents[k * 2 + 1] = p.rx + p.rz * spread;
            uvs[k * 2] = v;
            uvs[k * 2 + 1] = u;
            alphas[k] = fade;
          }
        }
      }
      geom.attributes.position.needsUpdate = true;
      geom.attributes.aOffset.needsUpdate = true;
      geom.attributes.aTangent.needsUpdate = true;
      geom.attributes.aUv.needsUpdate = true;
      geom.attributes.aAlpha.needsUpdate = true;
    },
  };
  return api;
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
    mesh: inst,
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


function installHitFlash(mesh) {
  const mat = mesh.material;
  const flash = { value: 0 };
  const fill = { value: 0.82 };
  const mastSway = { value: 0 };
  const waveShade = { value: 1 };
  mat.userData.waveShade = waveShade;
  mat.userData.mastSway = mastSway;
  mat.userData.hitFlash = flash;
  mat.userData.shipFill = fill;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHitFlash = flash;
    shader.uniforms.uWaveShade = waveShade;
    shader.uniforms.uShipFill = fill;
    shader.uniforms.uMastSway = mastSway;
    shader.vertexShader = "uniform float uMastSway;\n" + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\n" +
      "float mastWeight = smoothstep(1.0, 3.5, transformed.y);\n" +
      "float mastAngle = uMastSway * mastWeight;\n" +
      "float mastC = cos(mastAngle), mastS = sin(mastAngle);\n" +
      "transformed.xy = vec2(mastC * transformed.x - mastS * (transformed.y - 1.0), 1.0 + mastS * transformed.x + mastC * (transformed.y - 1.0)) * mastWeight + transformed.xy * (1.0 - mastWeight);\n"
    );
    shader.fragmentShader = "uniform float uWaveShade;\nuniform float uHitFlash;\nuniform float uShipFill;\n" + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      "outgoingLight = mix(max(min(outgoingLight * 1.5, diffuseColor.rgb * 1.02 + vec3(0.02)), diffuseColor.rgb * uShipFill) * uWaveShade, vec3(1.0), uHitFlash);\n#include <opaque_fragment>"
    );
  };
  mat.customProgramCacheKey = () => "ship-hit-flash-r5";
}

const bubbleGeometry = new THREE.IcosahedronGeometry(1, 0);
const bubbleMaterial = new THREE.MeshBasicMaterial({
  color: 0xc9f8ff, transparent: true, opacity: 0.88, depthWrite: false,
});

function createSinkBubbles(scene) {
  const count = 48;
  const mesh = new THREE.InstancedMesh(bubbleGeometry, bubbleMaterial, count);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.count = 0;
  scene.add(mesh);
  const parts = [];
  const dummy = new THREE.Object3D();
  let accum = 0;
  return {
    mesh,
    get count() { return parts.length; },
    update(dt, ship, t, weather) {
      if (ship.sinking && !ship.dead) {
        accum += dt;
        while (accum >= 0.035) {
          accum -= 0.035;
          const along = (Math.random() - 0.5) * 7.0;
          const side = (Math.random() < 0.5 ? -1 : 1) * (0.8 + Math.random() * 1.5);
          const cs = Math.cos(ship.heading), sn = Math.sin(ship.heading);
          if (parts.length < count) parts.push({
            x: ship.x + side * cs - along * sn,
            z: ship.z + side * sn + along * cs,
            age: 0, life: 0.55 + Math.random() * 0.65,
            size: 0.16 + Math.random() * 0.25,
          });
          audio.play("bubble", ship.team === "player" ? 1 : 0.5);
        }
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        parts[i].age += dt;
        if (parts[i].age >= parts[i].life) parts.splice(i, 1);
      }
      parts.forEach((p, i) => {
        const f = p.age / p.life;
        const w = sampleWaveAtWorld(p.x, p.z, t, 2, weather.ampScale ?? 1, weather.speedScale ?? 1);
        dummy.position.set(p.x + Math.sin(p.age * 8 + i) * 0.08, w.y + 0.15 + f * 1.25, p.z);
        dummy.scale.setScalar(p.size * (f < 0.8 ? 0.65 + f * 0.65 : (1 - f) * 5.85));
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.count = parts.length;
      mesh.instanceMatrix.needsUpdate = true;
    },
    clear() { parts.length = 0; mesh.count = 0; accum = 0; },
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
  installHitFlash(hullMesh);
  group.add(hullMesh);

  const waterlineFoam = createWaterlineFoam(4.6 * foamScale, 1.85 * foamScale);
  group.add(waterlineFoam.mesh);

  const seabedShadow = createSeabedShadow(scene, 4.5 * foamScale, 1.8 * foamScale);
  const lanternGlow = createLanternWaterGlow(scene, 9.2 * foamScale);

  // Warm stern lantern point light (driven by weather lanternIntensity in rain/storm)
  const lanternLight = new THREE.PointLight(0xffa64d, 0.0, 52);
  lanternLight.position.set(0, 3.4 * foamScale, 3.8 * foamScale);
  group.add(lanternLight);

  scene.add(group);

  const wake = enableWake ? createDynamicWake(scene, foamScale) : null;
  const splash = enableSplash ? createSplashPool(scene) : null;

  const attitude = {
    initialized: false, lastT: 0, pitch: 0, roll: 0, pitchV: 0, rollV: 0,
    lastTheta: 0, lastX: 0, lastZ: 0,
    crossingT: -1, cooldown: 0, crossings: 0, plunges: 0,
    speedScale: 1, lift: 0,
  };
  const buoyancyCache = { valid: false };
  let voxLoaded = false;
  let artDimensionsApplied = false;
  let disposed = false;
  let bubbles = null;
  let voxReadyPromise = Promise.resolve(false);
  if (voxUrl) {
    voxReadyPromise = loadVoxModel(voxUrl, { voxelSize, axisMode: "ship", yPivotOffset })
      .then((loadedMesh) => {
        if (disposed) {
          loadedMesh.material.dispose();
          return false;
        }
        group.remove(hullMesh);
        if (!hullMesh.geometry.userData.sharedVox) hullMesh.geometry.dispose();
        hullMesh.material.dispose();
        hullMesh = loadedMesh;
        installHitFlash(hullMesh);
        group.add(hullMesh);
        voxLoaded = true;

        const art = hullMesh.geometry.userData.art;
        if (art?.hull_bounds_vox && art.hull_length_vox && art.hull_beam_vox) {
          const sc = art.voxelSize;
          const len = art.hull_length_vox * sc;
          const beam = art.hull_beam_vox * sc;
          const stern = (art.origin_vox[0] - art.hull_bounds_vox.min[0]) * sc;
          const bow = (art.hull_bounds_vox.max_exclusive[0] - art.origin_vox[0]) * sc;
          wake?.setDimensions(len, stern - 0.1, beam * 0.5);
          waterlineFoam.mesh.scale.set((beam * 0.5) / (1.85 * foamScale), 1, (len * 0.5) / (4.6 * foamScale));
          waterlineFoam.mesh.position.z = (stern - bow) * 0.5;
          if (art.lanterns_vox?.length) {
            const ls = art.lanterns_vox;
            const avg = [0, 1, 2].map((k) => ls.reduce((sum, p) => sum + p[k], 0) / ls.length);
            lanternLight.position.set(
              (avg[1] - art.origin_vox[1]) * sc,
              (avg[2] - art.origin_vox[2]) * sc,
              (art.origin_vox[0] - avg[0]) * sc
            );
          }
          artDimensionsApplied = true;
        }

        // Derive wake dimensions from the loaded hull so replacement .vox files fit automatically.
        const pos = hullMesh.geometry.attributes.position;
        const bounds = hullMesh.geometry.boundingBox;
        if (wake && pos && bounds && !artDimensionsApplied) {
          let minZ = Infinity, maxZ = -Infinity, minX = Infinity, maxX = -Infinity;
          const waterlineTop = Math.min(bounds.max.y, Math.max(bounds.min.y + 0.6, 0.45));
          for (let i = 0; i < pos.count; i++) {
            if (pos.getY(i) > waterlineTop) continue;
            const z = pos.getZ(i), x = pos.getX(i);
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
          }
          if (Number.isFinite(minZ)) wake.setDimensions(maxZ - minZ, maxZ - 0.12, (maxX - minX) * 0.5);
          else wake.setDimensions(bounds.max.z - bounds.min.z, bounds.max.z, 1.8 * foamScale);
        }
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
    get attitude() { return attitude; },
    isDragged: false,

    setSailLevel(lvl) {
      this.sailLevel = Math.max(0, Math.min(2, lvl));
    },

    takeDamage(dmg) {
      if (this.sinking || this.dead) return false;
      const d = Math.max(1, Math.round(dmg));
      this.hp = Math.max(0, this.hp - d);
      this.flashTimer = 0.18;
      if (hullMesh.material.userData.hitFlash) hullMesh.material.userData.hitFlash.value = 0.92;
      if (this.hp <= 0) {
        this.sinking = true;
        this.sinkTimer = 0;
        audio.play("sink", this.team === "player" ? 1 : 0.65);
      }
      return true;
    },

    updateHitVisuals(dt) {
      this.portCd = Math.max(0, this.portCd - dt);
      this.stbdCd = Math.max(0, this.stbdCd - dt);
      if (this.flashTimer > 0) {
        this.flashTimer = Math.max(0, this.flashTimer - dt);
        if (hullMesh.material.userData.hitFlash) {
          hullMesh.material.userData.hitFlash.value = this.flashTimer > 0 ? Math.min(0.92, 0.25 + this.flashTimer * 4.0) : 0;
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

    get bubbles() { return bubbles; },
    resetVisuals() {
      this.flashTimer = 0;
      buoyancyCache.valid = false;
      hullMesh.position.set(0, 0, 0);
      this.sinkTimer = 0;
      if (hullMesh.material.userData.hitFlash) hullMesh.material.userData.hitFlash.value = 0;
      hullMesh.rotation.set(0, 0, 0);
      hullMesh.scale.setScalar(1);
      if (hullMesh.material.userData.mastSway) hullMesh.material.userData.mastSway.value = 0;
      Object.assign(attitude, {
        initialized: false, pitch: 0, roll: 0, pitchV: 0, rollV: 0,
        crossingT: -1, cooldown: 0, crossings: 0, plunges: 0, speedScale: 1, lift: 0,
      });
      bubbles?.clear();
      if (wake) wake.mesh.visible = true;
    },
    tickEffects(dt, t, weather) {
      if (this.sinking && !bubbles && !disposed) bubbles = createSinkBubbles(scene);
      if (bubbles) bubbles.update(dt, this, t, weather);
      if (wake && this.sinking) {
        // Leave the existing wake in place and fade it while the hull goes down.
        wake.mesh.visible = this.sinkTimer < 1.0;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      scene.remove(this.group);
      const roots = [this.group, this.seabedShadow.mesh, this.lanternGlow.mesh];
      if (this.wake) roots.push(this.wake.mesh);
      if (this.splash) roots.push(this.splash.mesh);
      if (bubbles) roots.push(bubbles.mesh);
      for (const root of roots) {
        scene.remove(root);
        root.traverse((obj) => {
          if (obj.isLight) obj.dispose();
          if (obj.geometry && !obj.geometry.userData.sharedVox && obj.geometry !== bubbleGeometry) obj.geometry.dispose();
          if (obj.material && obj.material !== bubbleMaterial) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) m.dispose();
          }
          if (obj.isInstancedMesh) obj.dispose();
        });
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
      if (input.unstick && this.team === "enemy" && !this.isDragged) {
        this.heading += this.rudder * cfg.maxTurnRate * handlingMult * Math.max(turnAuthority, 0.85) * dt;
      } else {
        this.heading += this.rudder * cfg.maxTurnRate * handlingMult * turnAuthority * dt;
      }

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
      this.surfFactor = attitude.crossingT >= 0 ? attitude.speedScale : 1.0 + surfMod * 0.45;
      this.surfState = surfMod > 0.06 ? "顺浪加速" : (surfMod < -0.06 ? "爬浪阻力" : "平稳");

      let vFwd = this.vx * fwdX + this.vz * fwdZ;
      let vLat = this.vx * rightX + this.vz * rightZ;

      const baseTarget = this.sailLevel === 2 ? cfg.vFull : (this.sailLevel === 1 ? cfg.vHalf : 0);
      let vTarget = baseTarget * this.windFactor * this.surfFactor * handlingMult;
      if (input.reverse && this.team === "enemy" && !this.isDragged) {
        vTarget = -Math.max(5.0, cfg.vHalf * 0.55);
      }
      const k = input.reverse && this.team === "enemy" && !this.isDragged
        ? 2.5 : (vTarget > vFwd ? cfg.kAcc : cfg.kDec);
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
      for (const parent of obstacles) {
        if (parent.circles && Math.hypot(this.x-parent.x,this.z-parent.z) > parent.radius + Math.max(this.radius, 8)) continue;
        let reportedImpact = false;
        for (const obs of obstacleCircles(parent)) {
        const near = nearestOnHull(this, obs.x, obs.z);
        const dx = near.x - obs.x;
        const dz = near.z - obs.z;
        const dist = Math.hypot(dx, dz);
        const minDist = near.r + obs.radius;
        if (dist < minDist) {
          let nx, nz;
          if (dist > 1e-4) {
            nx = dx / dist; nz = dz / dist;
          } else {
            const ox = this.x - parent.x, oz = this.z - parent.z;
            const od = Math.hypot(ox, oz);
            nx = od > 1e-4 ? ox / od : 1;
            nz = od > 1e-4 ? oz / od : 0;
          }
          this.x += nx * (minDist - dist);
          this.z += nz * (minDist - dist);
          const vn = this.vx * nx + this.vz * nz;
          if (vn < 0) {
            const impactSpeed = -vn;
            const j = -(1 + COLLISION_CFG.restitution) * vn;
            this.vx += j * nx;
            this.vz += j * nz;
            this.collisionCount++;
            if (options.onIslandImpact) {
              if (!reportedImpact) options.onIslandImpact(this, parent, impactSpeed, obs.x + nx * obs.radius, b.y + 0.5, obs.z + nz * obs.radius);
            }
            if (!reportedImpact && splash && impactSpeed > 3.5) {
              splash.burst(obs.x + nx * obs.radius, b.y + 0.4, obs.z + nz * obs.radius, 18, 8.0);
            }
            reportedImpact = true;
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
      if (hullMesh.material.userData.shipFill) {
        hullMesh.material.userData.shipFill.value = 0.82 * (1.0 - (weather.ambientDark ?? 0) * 1.05);
      }

      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      const halfLen = 3.8 * foamScale;
      const halfBeam = 1.5 * foamScale;

      const bc = buoyancyCache;
      const distant = team !== "player" &&
        Math.hypot(this.x - cameraWaveVisual.targetX, this.z - cameraWaveVisual.targetZ) > 100;
      const sameWeather = bc.amp === ampScale && bc.speed === speedScale;
      const movement = Math.hypot(this.x - bc.x, this.z - bc.z);
      const elapsed = t - bc.t;
      const exact = bc.valid && sameWeather && elapsed === 0 && movement === 0 && bc.heading === this.heading;
      const reuseDistant = bc.valid && sameWeather && distant && attitude.initialized &&
        elapsed >= 0 && elapsed < 1 / 20 && movement < 2 && Math.abs(this.heading - bc.heading) < 0.15;
      if (!exact && !reuseDistant) {
        const iterations = distant ? 2 : 4;
        bc.samples = [
          sampleWaveAtWorld(this.x + fwdX * halfLen, this.z + fwdZ * halfLen, t, iterations, ampScale, speedScale),
          sampleWaveAtWorld(this.x - fwdX * halfLen, this.z - fwdZ * halfLen, t, iterations, ampScale, speedScale),
          sampleWaveAtWorld(this.x + rightX * halfBeam, this.z + rightZ * halfBeam, t, iterations, ampScale, speedScale),
          sampleWaveAtWorld(this.x - rightX * halfBeam, this.z - rightZ * halfBeam, t, iterations, ampScale, speedScale),
          sampleWaveAtWorld(this.x, this.z, t, iterations, ampScale, speedScale),
        ];
        bc.valid = true; bc.t = t; bc.x = this.x; bc.z = this.z;
        bc.heading = this.heading; bc.amp = ampScale; bc.speed = speedScale;
      }
      const [bow, stern, stbd, port, center] = bc.samples;

      const avgY = (bow.y + stern.y + stbd.y + port.y + center.y * 2.0) / 6.0;
      const slopeFwd = (bow.y - stern.y) / (halfLen * 2.0);
      const heel = -this.rudder * Math.min(1, this.speed / 22) * 0.14;
      const sinkProgress = this.sinking ? Math.min(1.0, this.sinkTimer / 3.0) : 0;
      const sinkDrop = sinkProgress * sinkProgress * 6.5 + sinkProgress * 0.6;
      const tilt = THREE.MathUtils.smoothstep(sinkProgress, 0.0, 0.55);
      const deg = THREE.MathUtils.DEG2RAD;
      const weatherAmount = THREE.MathUtils.clamp((ampScale - 1.0) / 0.55, 0.0, 1.0);
      const limit = THREE.MathUtils.lerp(10.0, 18.0, weatherAmount) * deg;
      const soft = (v, l) => l * Math.tanh(v / l);

      const theta = center.primaryTheta;
      const rawDt = t - attitude.lastT;
      const moved = Math.hypot(this.x - attitude.lastX, this.z - attitude.lastZ);
      const reset = !attitude.initialized || rawDt < 0 || rawDt > 1.0 || moved > 20.0;
      const dt = reset ? 0 : rawDt;

      let basePitch = Math.atan(slopeFwd) * 1.6;
      let baseRoll = Math.atan2(port.y - stbd.y, halfBeam * 2.0) * 1.6 + heel;

      if (!reset && dt > 0 && !this.sinking) {
        attitude.cooldown = Math.max(0, attitude.cooldown - dt);
        let delta = theta - attitude.lastTheta;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        const phase = Math.atan2(Math.sin(theta), Math.cos(theta));
        const distanceToCrest = delta < 0
          ? (phase >= 0 ? phase : phase + Math.PI * 2)
          : (phase <= 0 ? -phase : phase + Math.PI * 2);
        if (attitude.cooldown <= 0 && attitude.crossingT < 0 &&
            Math.abs(delta) > 1e-6 && Math.abs(delta) < 1.5 && distanceToCrest < 0.65) {
          attitude.crossingT = 0;
          attitude.crossings++;
          attitude.cooldown = 3.0;
          attitude.plunged = false;
        }
      }

      let crestPitch = 0;
      let crestWeight = 0;
      attitude.speedScale = 1;
      if (!reset && attitude.crossingT >= 0) {
        attitude.crossingT += dt;
      } else if (reset) {
        attitude.crossingT = -1;
      }
      const ct = attitude.crossingT;
      if (ct >= 0) {
        const liftAngle = THREE.MathUtils.lerp(15.0, 17.0, weatherAmount) * deg;
        const smooth = (v) => { const q = THREE.MathUtils.clamp(v, 0, 1); return q * q * (3 - 2 * q); };
        if (ct < 0.55) {
          crestWeight = smooth(ct / 0.35);
          crestPitch = liftAngle;
          attitude.speedScale = 1 - 0.20 * smooth(ct / 0.4);
        } else if (ct < 1.15) {
          const q = smooth((ct - 0.55) / 0.40);
          crestWeight = 1;
          crestPitch = THREE.MathUtils.lerp(liftAngle, -Math.min(limit, 12 * deg), q);
          attitude.speedScale = THREE.MathUtils.lerp(0.80, 1.16, q);
          if (ct >= 0.73 && !attitude.plunged) {
            attitude.plunged = true;
            attitude.plunges++;
            const art = hullMesh.geometry.userData.art;
            const bowDistance = art?.hull_bounds_vox
              ? (art.hull_bounds_vox.max_exclusive[0] - art.origin_vox[0]) * art.voxelSize
              : halfLen;
            if (splash && !this.sinking) {
              for (let i = 0; i < 36; i++) {
                const side = i % 2 === 0 ? -1 : 1;
                const spread = 2.0 + Math.random() * 4.5;
                const forward = Math.random() * 3.0;
                splash.spawn(
                  this.x + fwdX * bowDistance + rightX * side * 1.1,
                  bow.y + 0.3,
                  this.z + fwdZ * bowDistance + rightZ * side * 1.1,
                  rightX * side * spread + fwdX * forward + this.vx * 0.15,
                  6.0 + Math.random() * 6.0,
                  rightZ * side * spread + fwdZ * forward + this.vz * 0.15,
                  1.3 + Math.random() * 1.3,
                  0.75 + Math.random() * 0.45
                );
              }
              if (this.team === "player") audio.play("splash", 0.55);
            }
          }
        } else if (ct < 1.85) {
          const q = smooth((ct - 1.15) / 0.70);
          crestWeight = 1 - q;
          crestPitch = -Math.min(limit, 12 * deg);
          attitude.speedScale = THREE.MathUtils.lerp(1.16, 1.0, q);
        } else {
          attitude.crossingT = -1;
        }
      }
      if (this.sinking) {
        crestWeight = 0;
        crestPitch = 0;
        attitude.speedScale = 1;
      }

      const normalPitch = soft(basePitch, limit);
      const targetPitch = THREE.MathUtils.lerp(normalPitch, crestPitch, crestWeight);
      const targetRoll = soft(baseRoll, limit);
      if (reset) {
        attitude.pitch = targetPitch;
        attitude.roll = targetRoll;
        attitude.pitchV = attitude.rollV = 0;
        attitude.initialized = true;
      } else if (dt > 0) {
        const omega = Math.PI * 2 * 1.2;
        const damping = 0.5;
        const steps = Math.ceil(dt / (1 / 120));
        const h = dt / steps;
        for (let i = 0; i < steps; i++) {
          attitude.pitchV += (omega * omega * (targetPitch - attitude.pitch) - 2 * damping * omega * attitude.pitchV) * h;
          attitude.rollV += (omega * omega * (targetRoll - attitude.roll) - 2 * damping * omega * attitude.rollV) * h;
          attitude.pitch += attitude.pitchV * h;
          attitude.roll += attitude.rollV * h;
        }
      }
      attitude.lastT = t;
      attitude.lastTheta = theta;
      attitude.lastX = this.x;
      attitude.lastZ = this.z;

      // Smooth limiting preserves spring overshoot without hard clipping.
      const knee = (v, l) => {
        const abs = Math.abs(v), start = l * 0.8;
        if (abs <= start) return v;
        return Math.sign(v) * (start + (l - start) * Math.tanh((abs - start) / (l - start)));
      };
      const crossingLimit = attitude.crossingT >= 0 ? 20 * deg : limit;
      if (reset) attitude.pitchLimit = crossingLimit;
      else if (dt > 0) {
        attitude.pitchLimit = attitude.pitchLimit ?? limit;
        // Raise the allowed range only when needed, and recover gradually afterwards.
        const desired = attitude.crossingT >= 0
          ? Math.max(limit, Math.min(20 * deg, Math.max(limit, Math.abs(crestPitch) * crestWeight + 3 * deg)))
          : limit;
        const rate = desired > attitude.pitchLimit ? 30 : 8;
        attitude.pitchLimit += (desired - attitude.pitchLimit) * (1 - Math.exp(-rate * dt));
      }
      const pitchLimit = attitude.pitchLimit ?? limit;
      const pitch = knee(attitude.pitch, attitude.pitch >= 0 ? pitchLimit : Math.max(limit, Math.min(pitchLimit, limit + 2 * deg)));
      const roll = knee(attitude.roll, limit);

      group.position.set(this.x, avgY + 0.12 - sinkDrop, this.z);
      group.rotation.order = "YXZ";
      group.rotation.y = this.heading;
      group.rotation.x = pitch - tilt * 0.38;
      group.rotation.z = roll + tilt * 0.78;

      const lift = THREE.MathUtils.smoothstep(avgY, -1.0, 3.2 * ampScale);
      if (hullMesh.material.userData.waveShade) {
        const ph = Math.atan2(Math.sin(center.primaryTheta), Math.cos(center.primaryTheta));
        const trough = 1.0 - THREE.MathUtils.smoothstep(avgY, -2.0 * ampScale, -0.15);
        const front = THREE.MathUtils.smoothstep(ph, 0.15, 0.55) *
          (1.0 - THREE.MathUtils.smoothstep(ph, 1.5, 2.3));
        const shade = Math.max(0.125 * trough, 0.15 * front * swellPulse(t));
        hullMesh.material.userData.waveShade.value = 1.0 - shade;
      }
      attitude.lift = lift;
      // Preserve the stronger on-screen heave of the previous 35-degree camera
      // without changing the physical wave height or the ship's origin.
      const visual = cameraWaveVisual;
      let compensation = 1;
      hullMesh.position.set(0, 0, 0);
      if (!this.sinking) {
        const distance = Math.max(20, visual.distance);
        const previous = distance / visual.distanceScale;
        const sy = Math.sin(65 * deg);
        const oldFactor = previous / Math.max(previous * 0.4, previous - avgY * sy);
        const newFactor = distance / Math.max(distance * 0.4, distance - avgY * sy);
        compensation = THREE.MathUtils.clamp(Math.pow(oldFactor / newFactor, 1.36), 0.75, 1.32);
        // Apply extra heave only to the rendered hull; the pivot group stays on the wave.
        heaveInverse.copy(group.quaternion).invert();
        hullMesh.position.set(0, avgY * 0.10, 0).applyQuaternion(heaveInverse);
      }
      hullMesh.scale.setScalar(this.sinking ? 1 : (1 + 0.03 * lift) * compensation);
      hullMesh.rotation.set(this.sinking ? 0 : pitch * 0.12, 0, this.sinking ? 0 : roll * 0.15);
      if (hullMesh.material.userData.mastSway) {
        hullMesh.material.userData.mastSway.value = roll * 0.30;
      }

      waterlineFoam.uniforms.uTime.value = t;
      waterlineFoam.uniforms.uSpeed.value = this.speed;
      waterlineFoam.mesh.visible = group.visible && !this.sinking;

      const shadowHeight = Math.max(0.0, avgY + 2.0);
      const sx = this.x + 0.65 + shadowHeight * 0.48;
      const sz = this.z + 0.45 + shadowHeight * 0.34;
      const bedY = getSeabedY(sx, sz);
      const waterDepth = Math.max(0.2, avgY - bedY);
      const depthVisibility = 1.0 - 0.72 * THREE.MathUtils.clamp((waterDepth - 1.4) / 6.0, 0.0, 1.0);
      const shadowAlpha = Math.max(0.0, 0.42 * depthVisibility * (1.0 - 0.65 * attitude.lift));
      seabedShadow.mesh.visible = group.visible && !this.sinking && shadowAlpha > 0.02;
      seabedShadow.mesh.position.set(sx, bedY + 0.14, sz);
      seabedShadow.mesh.rotation.y = this.heading;
      seabedShadow.uniforms.uOpacity.value = shadowAlpha;

      // Nighttime lantern point light + additive warm glow on sea surface
      lanternLight.intensity = this.sinking ? 0 : lanternInt * 7.6;
      lanternGlow.mesh.visible = group.visible && !this.sinking && lanternInt > 0.05;
      lanternGlow.mesh.position.set(this.x, avgY + 0.65, this.z);
      lanternGlow.uniforms.uIntensity.value = lanternInt * 1.84;
      lanternGlow.uniforms.uTime.value = t;
      lanternGlow.uniforms.uAmpScale.value = weather?.ampScale ?? 1;
      lanternGlow.uniforms.uSpeedScale.value = weather?.speedScale ?? 1;

      return { y: avgY, pitch, roll, slopeFwd, centerWave: center };
    },
  };

  return ship;
}

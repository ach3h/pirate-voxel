import * as THREE from "three";
import { buildVoxelGeometry } from "./voxLoader.js";
import { getSeabedY } from "./waves.js";

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 14 islands & emergent reefs distributed across 320x320 Three-unit arena ([-160, +160])
// Kept clear of Ref 03 shallow shoal (-60, 0) and Ref 08 mega-wave framing (0, 0)
export const OBSTACLE_DEFS = [
  { x: -34,  z: -32,  radius: 6.4, type: "island", seed: 101, name: "北棕榈岛" },
  { x: 44,   z: -36,  radius: 5.8, type: "island", seed: 202, name: "东礁岛" },
  { x: -46,  z: 40,   radius: 7.2, type: "island", seed: 303, name: "南沙洲" },
  { x: 54,   z: 44,   radius: 6.6, type: "island", seed: 404, name: "沉船岩岛" },
  { x: -108, z: -64,  radius: 6.5, type: "island", seed: 505, name: "西北礁岛" },
  { x: 106,  z: -18,  radius: 6.8, type: "island", seed: 606, name: "东海孤岛" },
  { x: -112, z: 76,   radius: 6.2, type: "island", seed: 1111, name: "西南椰岛" },
  { x: 104,  z: 96,   radius: 6.5, type: "island", seed: 1212, name: "东南灯塔岛" },
  { x: 12,   z: -104, radius: 6.0, type: "island", seed: 1313, name: "极北礁岛" },
  { x: -8,   z: 106,  radius: 6.4, type: "island", seed: 1414, name: "南海环礁" },
  { x: -14,  z: 48,   radius: 3.4, type: "reef",   seed: 707, name: "中南暗礁" },
  { x: 24,   z: -56,  radius: 3.3, type: "reef",   seed: 808, name: "北海礁石" },
  { x: -92,  z: 24,   radius: 3.8, type: "reef",   seed: 909, name: "西海尖礁" },
  { x: 86,   z: -92,  radius: 4.0, type: "reef",   seed: 1010, name: "东北礁群" },
];

function buildIslandVoxelMesh(def) {
  const rng = mulberry32(def.seed);
  const voxels = [];
  const add = (x, y, z, color) => voxels.push({ x, y, z, color });

  const voxelSize = 0.55;
  const rVox = Math.round(def.radius / voxelSize);

  const sandLight = 0xe4d69c;
  const sandMid   = 0xcfbd80;
  const grassCol  = 0x4ca85a;
  const grassDark = 0x358246;
  const rockLight = 0x7d8a8e;
  const rockDark  = 0x526066;
  const trunkCol  = 0x7c502d;
  const leafCol   = 0x3ca34f;
  const leafHi    = 0x62c468;

  if (def.type === "island") {
    for (let x = -rVox; x <= rVox; x++) {
      for (let z = -rVox; z <= rVox; z++) {
        const d = Math.hypot(x, z) / rVox;
        const wobble = 0.14 * Math.sin(Math.atan2(z, x) * 3 + def.seed) + 0.08 * Math.cos(Math.atan2(z, x) * 5);
        const eff = d + wobble;
        if (eff > 1.0) continue;

        const maxH = Math.max(1, Math.round((1.0 - eff) * 7.5 + (rng() - 0.5) * 1.1));
        for (let y = -5; y <= maxH; y++) {
          let col = sandMid;
          if (y <= 1) col = (x + z) % 2 === 0 ? sandLight : sandMid;
          else if (y <= 3) col = eff < 0.55 ? grassCol : sandLight;
          else col = rng() < 0.4 ? grassDark : grassCol;
          if (eff < 0.28 && y >= maxH - 1 && rng() < 0.35) col = rockLight;
          add(x, y, z, col);
        }
      }
    }

    const treeCount = 2 + Math.floor(rng() * 2);
    for (let t = 0; t < treeCount; t++) {
      const ang = (t / treeCount) * Math.PI * 2 + rng() * 1.2;
      const dist = rVox * (0.18 + rng() * 0.28);
      const tx = Math.round(Math.cos(ang) * dist);
      const tz = Math.round(Math.sin(ang) * dist);
      const baseH = 5;
      const leanX = rng() < 0.5 ? 1 : -1;
      for (let h = 0; h < 7; h++) {
        const lx = tx + (h >= 4 ? leanX : 0);
        add(lx, baseH + h, tz, trunkCol);
      }
      const cx = tx + leanX;
      const cy = baseH + 7;
      for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
          if (Math.abs(dx) + Math.abs(dz) <= 3 && (dx === 0 || dz === 0 || Math.abs(dx) === Math.abs(dz))) {
            const drop = Math.max(0, Math.abs(dx) + Math.abs(dz) - 2);
            add(cx + dx, cy - drop, tz + dz, (dx + dz) % 2 === 0 ? leafHi : leafCol);
          }
        }
      }
    }
  } else {
    for (let x = -rVox; x <= rVox; x++) {
      for (let z = -rVox; z <= rVox; z++) {
        const d = Math.hypot(x, z) / rVox;
        const wobble = 0.2 * Math.sin(Math.atan2(z, x) * 4 + def.seed);
        if (d + wobble > 1.0) continue;
        const maxH = Math.max(1, Math.round((1.0 - d) * 6.5 + rng() * 1.8));
        for (let y = -5; y <= maxH; y++) {
          add(x, y, z, y >= maxH - 1 ? rockLight : rockDark);
        }
      }
    }
  }

  const geom = buildVoxelGeometry(voxels, voxelSize, [0, 0, 0]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  return new THREE.Mesh(geom, mat);
}

export function createIslands(scene) {
  const obstacles = [];
  const foamUniforms = { uTime: { value: 0 } };

  const shoreFoamMat = new THREE.ShaderMaterial({
    uniforms: foamUniforms,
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
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float ang = atan(p.y, p.x);
        float wave = 0.05 * sin(ang * 5.0 + uTime * 1.8) + 0.04 * cos(uTime * 2.4 - r * 8.0);
        float ring = smoothstep(0.60, 0.74, r + wave) * smoothstep(0.98, 0.80, r + wave);
        float alpha = ring * 0.75;
        if (alpha < 0.05) discard;
        gl_FragColor = vec4(0.90, 0.99, 1.0, alpha);
      }
    `,
  });

  for (const def of OBSTACLE_DEFS) {
    const group = new THREE.Group();
    group.position.set(def.x, 0, def.z);

    const mesh = buildIslandVoxelMesh(def);
    group.add(mesh);

    const foamGeom = new THREE.PlaneGeometry(def.radius * 2.55, def.radius * 2.55);
    foamGeom.rotateX(-Math.PI / 2);
    const foamMesh = new THREE.Mesh(foamGeom, shoreFoamMat);
    foamMesh.position.y = 0.25;
    foamMesh.renderOrder = 3;
    group.add(foamMesh);

    scene.add(group);
    obstacles.push({
      ...def,
      group,
      bedY: getSeabedY(def.x, def.z),
    });
  }

  return {
    obstacles,
    update(t) {
      foamUniforms.uTime.value = t;
    },
  };
}

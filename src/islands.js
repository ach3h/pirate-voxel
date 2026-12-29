import * as THREE from "three";
import { buildVoxelGeometry, loadVoxModel, manifestPromise } from "./voxLoader.js";
import { invalidateObstacleCircles } from "./hullCollision.js";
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

export function createIslands(scene, sea = null) {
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

    if (def.type !== "island") {
      // Retain the existing foam around the four reefs.
      const foamGeom = new THREE.PlaneGeometry(def.radius * 2.55, def.radius * 2.55);
      foamGeom.rotateX(-Math.PI / 2);
      const foamMesh = new THREE.Mesh(foamGeom, shoreFoamMat);
      foamMesh.position.y = 0.25;
      foamMesh.renderOrder = 3;
      group.add(foamMesh);
    }

    scene.add(group);
    obstacles.push({
      ...def,
      group,
      bedY: getSeabedY(def.x, def.z),
    });
  }

  const models = new Map();
  const sharedMaterials = new Map();

  function loadShore(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load shore map: " + url));
      img.src = url;
    });
  }

  const ready = (async () => {
    const vox3d = await manifestPromise;
    if (!vox3d?.islands || !vox3d?.island_assignment) {
      console.warn("[islands] 3D island metadata unavailable; using procedural islands");
      return false;
    }
    const shores = new Map();
    const loaded = [];
    await Promise.all(obstacles.filter(o => o.type === "island").map(async (o) => {
      try {
        const id = vox3d.island_assignment[String(o.seed)];
        const entry = vox3d.islands[id];
        if (!entry) throw new Error("No island model assigned to " + o.seed);
        const model = await loadVoxModel("./assets/" + entry.file, { axisMode: "prop" });
        if (sharedMaterials.has(id)) {
          model.material.dispose();
          model.material = sharedMaterials.get(id);
        } else {
          // Keep the baked voxel colors readable under the game's lighting.
          model.material.onBeforeCompile = (shader) => {
            shader.fragmentShader = shader.fragmentShader.replace(
              "#include <opaque_fragment>",
              "outgoingLight = mix(outgoingLight, diffuseColor.rgb * min(1.0, length(outgoingLight) / max(length(diffuseColor.rgb), 0.001) * 1.55), 0.85);\n#include <opaque_fragment>"
            );
          };
          model.material.customProgramCacheKey = () => "island-v2-fill";
          sharedMaterials.set(id, model.material);
        }
        model.castShadow = true;
        model.receiveShadow = true;
        model.name = id;

        if (!shores.has(id)) shores.set(id, loadShore("./assets/" + entry.shore_map.file));
        const image = await shores.get(id);

        const oldMeshes = o.group.children.slice();
        o.group.add(model);
        for (const old of oldMeshes) {
          o.group.remove(old);
          old.geometry.dispose();
          old.material.dispose();
        }
        o.islandId = id;
        o.shoreMap = entry.shore_map;
        o.circles = entry.collision.circles.map(c => ({
          x: o.x + c.offset_three[0],
          z: o.z + c.offset_three[1],
          radius: c.radius_three,
          type: o.type,
          name: o.name,
          parent: o,
        }));
        o.radius = Math.max(entry.collision.enclosing_radius_three,
          ...o.circles.map(c => Math.hypot(c.x - o.x, c.z - o.z) + c.radius));
        models.set(o.seed, model);
        loaded.push({ o, image });
      } catch (err) {
        console.warn("[islands] failed to load " + o.name + "; using procedural island", err);
      }
    }));
    invalidateObstacleCircles();
    if (loaded.length) buildShoreTexture(loaded);
    return loaded.length === obstacles.filter(o => o.type === "island").length;
  })();

  // One world-space texture avoids sampling every island for every sea fragment.
  // 0.25 units per texel over the entire arena.
  function buildShoreTexture(loaded) {
    const size = 1408, min = -176, span = 352;
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      data[i * 4] = 255;
      data[i * 4 + 3] = 255;
    }
    const cache = new Map();
    for (const { o, image } of loaded) {
      let source = cache.get(image);
      if (!source) {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        source = ctx.getImageData(0, 0, canvas.width, canvas.height);
        cache.set(image, source);
      }
      const m = o.shoreMap, [w, h] = m.size, unit = m.texel_to_three || 0.32;
      const x0 = o.x - m.origin_px[0] * unit;
      const z0 = o.z - m.origin_px[1] * unit;
      const ix0 = Math.max(0, Math.floor((x0 - min) / span * size));
      const iz0 = Math.max(0, Math.floor((z0 - min) / span * size));
      const ix1 = Math.min(size - 1, Math.ceil((x0 + w * unit - min) / span * size));
      const iz1 = Math.min(size - 1, Math.ceil((z0 + h * unit - min) / span * size));
      const kind = o.islandId === "island_sandbar" ? 255 : o.islandId === "island_cliff" ? 128 : 0;

      for (let iz = iz0; iz <= iz1; iz++) {
        const z = min + (iz + 0.5) / size * span;
        const py = (z - z0) / unit;
        if (py < 0 || py >= h) continue;
        for (let ix = ix0; ix <= ix1; ix++) {
          const x = min + (ix + 0.5) / size * span;
          const px = (x - x0) / unit;
          if (px < 0 || px >= w) continue;
          const fx = Math.max(0, Math.min(w - 1, px - 0.5));
          const fy = Math.max(0, Math.min(h - 1, py - 0.5));
          const ax = Math.floor(fx), ay = Math.floor(fy);
          const bx = Math.min(w - 1, ax + 1), by = Math.min(h - 1, ay + 1);
          const tx = fx - ax, ty = fy - ay;
          const p00 = (ay * w + ax) * 4, p10 = (ay * w + bx) * 4;
          const p01 = (by * w + ax) * 4, p11 = (by * w + bx) * 4;
          const sd = source.data;
          const dist = (sd[p00] * (1 - tx) + sd[p10] * tx) * (1 - ty)
                     + (sd[p01] * (1 - tx) + sd[p11] * tx) * ty;
          const land = (sd[p00 + 1] * (1 - tx) + sd[p10 + 1] * tx) * (1 - ty)
                     + (sd[p01 + 1] * (1 - tx) + sd[p11 + 1] * tx) * ty;
          const idx = (iz * size + ix) * 4;
          if (dist <= data[idx]) {
            data[idx] = Math.round(dist);
            data[idx + 1] = Math.round(land);
            data[idx + 2] = kind;
          }
        }
      }
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    if (sea) {
      sea.uniforms.uShoreMap.value = texture;
      sea.uniforms.uShoreBounds.value.set(min, min, span, 1);
    }
  }

  return {
    obstacles,
    ready,
    models,
    update(t) {
      foamUniforms.uTime.value = t;
    },
  };
}

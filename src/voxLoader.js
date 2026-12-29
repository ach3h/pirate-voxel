import * as THREE from "three";

// Outward-facing CCW quad corners for right-handed Y-up coordinates
const FACES = [
  { dir: [1, 0, 0],  corners: [[1,0,1],[1,0,0],[1,1,0],[1,1,1]], normal: [1,0,0] },
  { dir: [-1, 0, 0], corners: [[0,0,0],[0,0,1],[0,1,1],[0,1,0]], normal: [-1,0,0] },
  { dir: [0, 1, 0],  corners: [[0,1,1],[1,1,1],[1,1,0],[0,1,0]], normal: [0,1,0] },
  { dir: [0, -1, 0], corners: [[0,0,0],[1,0,0],[1,0,1],[0,0,1]], normal: [0,-1,0] },
  { dir: [0, 0, 1],  corners: [[0,0,1],[1,0,1],[1,1,1],[0,1,1]], normal: [0,0,1] },
  { dir: [0, 0, -1], corners: [[1,0,0],[0,0,0],[0,1,0],[1,1,0]], normal: [0,0,-1] },
];

/**
 * Fast face-culled vertex-colored BufferGeometry builder from integer voxel array [{x, y, z, color}].
 */
export function buildVoxelGeometry(voxels, voxelSize = 0.25, pivot = [0, 0, 0], merge = false) {
  if (!voxels.length) return new THREE.BufferGeometry();
  if (merge) return buildMergedVoxelGeometry(voxels, voxelSize, pivot, merge === "uniform");

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const v of voxels) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
  }

  const sx = maxX - minX + 1;
  const sy = maxY - minY + 1;
  const sz = maxZ - minZ + 1;
  const grid = new Uint8Array(sx * sy * sz);
  const idxOf = (x, y, z) => (x - minX) + (y - minY) * sx + (z - minZ) * sx * sy;

  for (const v of voxels) {
    grid[idxOf(v.x, v.y, v.z)] = 1;
  }

  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];
  const tmpColor = new THREE.Color();

  let vertCount = 0;
  for (const v of voxels) {
    // Keep sRGB hex values vivid under our direct low-res pixelation pass
    tmpColor.setHex(v.color, THREE.NoColorSpace);
    for (const f of FACES) {
      const nx = v.x + f.dir[0];
      const ny = v.y + f.dir[1];
      const nz = v.z + f.dir[2];
      if (
        nx >= minX && nx <= maxX &&
        ny >= minY && ny <= maxY &&
        nz >= minZ && nz <= maxZ &&
        grid[idxOf(nx, ny, nz)]
      ) {
        continue;
      }

      for (const c of f.corners) {
        positions.push(
          (v.x + c[0] - pivot[0]) * voxelSize,
          (v.y + c[1] - pivot[1]) * voxelSize,
          (v.z + c[2] - pivot[2]) * voxelSize
        );
        normals.push(f.normal[0], f.normal[1], f.normal[2]);
        colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
      }
      indices.push(vertCount, vertCount + 1, vertCount + 2, vertCount, vertCount + 2, vertCount + 3);
      vertCount += 4;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  return geom;
}

// Merge coplanar, equally colored exposed voxel faces. The surface is unchanged.
function buildMergedVoxelGeometry(voxels, voxelSize, pivot, ignoreColors = false) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const v of voxels) {
    const c = [v.x, v.y, v.z];
    for (let k = 0; k < 3; k++) {
      if (c[k] < min[k]) min[k] = c[k];
      if (c[k] > max[k]) max[k] = c[k];
    }
  }
  const dims = max.map((v, k) => v - min[k] + 1);
  const volume = dims[0] * dims[1] * dims[2];
  const colors = new Int32Array(volume).fill(-1);
  const index = (x, y, z) => x + y * dims[0] + z * dims[0] * dims[1];
  for (const v of voxels) colors[index(v.x - min[0], v.y - min[1], v.z - min[2])] = v.color;

  const positions = [], normals = [], outColors = [], indices = [];
  const rgb = new Map();
  const tmp = new THREE.Color();
  let count = 0;
  for (const f of FACES) {
    const axis = f.dir[0] !== 0 ? 0 : f.dir[1] !== 0 ? 1 : 2;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const mask = new Int32Array(dims[u] * dims[v]);
    for (let plane = 0; plane < dims[axis]; plane++) {
      for (let j = 0; j < dims[v]; j++) {
        for (let i = 0; i < dims[u]; i++) {
          const c = [0, 0, 0];
          c[axis] = plane; c[u] = i; c[v] = j;
          const col = colors[index(c[0], c[1], c[2])];
          let value = -1;
          if (col !== -1) {
            const n = plane + f.dir[axis];
            if (n < 0 || n >= dims[axis]) value = ignoreColors ? 0xffffff : col;
            else {
              c[axis] = n;
              if (colors[index(c[0], c[1], c[2])] === -1) value = ignoreColors ? 0xffffff : col;
            }
          }
          mask[i + j * dims[u]] = value;
        }
      }
      for (let j = 0; j < dims[v]; j++) {
        for (let i = 0; i < dims[u];) {
          const col = mask[i + j * dims[u]];
          if (col === -1) { i++; continue; }
          let width = 1;
          while (i + width < dims[u] && mask[i + width + j * dims[u]] === col) width++;
          let height = 1;
          outer: while (j + height < dims[v]) {
            for (let k = 0; k < width; k++) {
              if (mask[i + k + (j + height) * dims[u]] !== col) break outer;
            }
            height++;
          }
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) mask[i + x + (j + y) * dims[u]] = -1;

          let color = rgb.get(col);
          if (!color) {
            tmp.setHex(col, THREE.NoColorSpace);
            color = [tmp.r, tmp.g, tmp.b];
            rgb.set(col, color);
          }
          const base = [0, 0, 0];
          base[axis] = plane; base[u] = i; base[v] = j;
          const sizes = [1, 1, 1];
          sizes[u] = width; sizes[v] = height;
          for (const c of f.corners) {
            for (let k = 0; k < 3; k++)
              positions.push((min[k] + base[k] + c[k] * sizes[k] - pivot[k]) * voxelSize);
            normals.push(f.normal[0], f.normal[1], f.normal[2]);
            outColors.push(color[0], color[1], color[2]);
          }
          indices.push(count, count + 1, count + 2, count, count + 2, count + 3);
          count += 4;
          i += width;
        }
      }
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute("color", new THREE.Float32BufferAttribute(outColors, 3));
  geom.setIndex(indices);
  geom.computeBoundingBox();
  return geom;
}

const voxCache = new Map();
function readManifest(url) {
  return fetch(url, { cache: "no-cache" })
    .then(r => r.ok ? r.json() : null)
    .then(data => data?.vox3d || (data?.ships ? data : null))
    .catch(() => null);
}
// Prefer the artist's original manifest; retain the runtime extract for older builds.
export const manifestPromise = readManifest("./assets/assets.json")
  .then(data => data || readManifest("./assets/vox3d.json"));

function cleanUrl(url) {
  return url.split("?")[0].replace(/^\.\//, "").replace(/^assets\//, "");
}
function validOrigin(o) {
  return Array.isArray(o) && o.length === 3 && o.every(Number.isFinite);
}
function attachmentsOf(entry) {
  return Array.isArray(entry?.sail_parts) ? entry.sail_parts : [];
}
async function getVoxMetadata(url) {
  const manifest = await manifestPromise;
  if (!manifest) return null;
  const clean = cleanUrl(url);
  const scale = manifest.units?.voxel_to_three || 0.16;
  for (const category of ["ships", "sails", "seabed", "particles", "props", "islands"]) {
    for (const [key, entry] of Object.entries(manifest[category] || {})) {
      if (!entry || typeof entry !== "object") continue;
      if (entry.file && cleanUrl(entry.file) === clean) {
        if (category === "sails") {
          const parent = manifest.ships?.[entry.ship];
          if (parent) return {
            entry: { ...entry, origin_vox: validOrigin(entry.origin_vox) ? entry.origin_vox : parent.origin_vox },
            scale
          };
        }
        if (category === "ships") {
          const linked = Object.values(manifest.sails || {}).filter(sail =>
            sail && (sail.ship === key || sail.ship === entry.file));
          return { entry: { ...entry, sail_parts: [...attachmentsOf(entry), ...linked] }, scale };
        }
        return { entry, scale };
      }
      for (const part of attachmentsOf(entry)) {
        if (part && typeof part === "object" && part.file && cleanUrl(part.file) === clean) {
          return { entry: { ...part, origin_vox: validOrigin(part.origin_vox) ? part.origin_vox : entry.origin_vox }, scale };
        }
      }
    }
  }
  return null;
}

/**
 * Load a MagicaVoxel (.vox) file and return a cached BufferGeometry (vertex-colored, face-culled).
 * options:
 *   voxelSize: Three.js units per voxel (default 0.12)
 *   axisMode:
 *     "ship" -> MagicaVoxel +X (bow) maps to Three.js -Z (forward), +Z (up) -> +Y, +Y -> +X
 *     "prop" -> MagicaVoxel +X -> +X, +Z (up) -> +Y, +Y -> +Z
 *   yPivotOffset: extra vertical pivot offset in voxel units (e.g. keel depth below waterline)
 */
export async function loadVoxGeometry(url, options = {}) {
  let { voxelSize = 0.12, axisMode = "prop", yPivotOffset = 0 } = options;
  const cacheKey = `${url}|${voxelSize}|${axisMode}|${yPivotOffset}` + (options.inheritedOrigin ? "|" + options.inheritedOrigin.join(",") : "");
  if (voxCache.has(cacheKey)) {
    return voxCache.get(cacheKey);
  }

  const resp = await fetch(url, { cache: "no-cache" });
  if (!resp.ok) {
    throw new Error(`Failed to load .vox from ${url}: HTTP ${resp.status}`);
  }
  const buf = await resp.arrayBuffer();
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "VOX ") {
    throw new Error(`Invalid .vox magic header: ${magic}`);
  }

  let size = [0, 0, 0];
  const raw = [];
  const palette = new Uint32Array(256);
  for (let i = 0; i < 256; i++) palette[i] = (i << 16) | (i << 8) | i;

  function readChunks(start, end) {
    let p = start;
    while (p + 12 <= end) {
      const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
      const contentBytes = dv.getUint32(p + 4, true);
      const childrenBytes = dv.getUint32(p + 8, true);
      const contentStart = p + 12;

      if (id === "SIZE" && contentBytes >= 12) {
        size = [
          dv.getUint32(contentStart, true),
          dv.getUint32(contentStart + 4, true),
          dv.getUint32(contentStart + 8, true),
        ];
      } else if (id === "XYZI" && contentBytes >= 4) {
        const count = dv.getUint32(contentStart, true);
        for (let i = 0; i < count; i++) {
          const base = contentStart + 4 + i * 4;
          raw.push({
            vx: dv.getUint8(base),
            vy: dv.getUint8(base + 1),
            vz: dv.getUint8(base + 2),
            ci: dv.getUint8(base + 3),
          });
        }
      } else if (id === "RGBA" && contentBytes >= 1024) {
        for (let i = 0; i < 255; i++) {
          const base = contentStart + i * 4;
          const r = dv.getUint8(base);
          const g = dv.getUint8(base + 1);
          const b = dv.getUint8(base + 2);
          palette[i + 1] = (r << 16) | (g << 8) | b;
        }
      }

      if (childrenBytes > 0) {
        readChunks(contentStart + contentBytes, contentStart + contentBytes + childrenBytes);
      }
      p = contentStart + contentBytes + childrenBytes;
    }
  }

  readChunks(8, buf.byteLength);

  const [sx, sy, sz] = size;
  let voxels;
  const meta = await getVoxMetadata(url);
  const entry = meta?.entry;
  // The declared origin is independent of the model's bounds or sail dimensions.
  const useMeta = Boolean(entry && validOrigin(entry.origin_vox));
  if (meta) voxelSize = entry.voxel_to_three || meta.scale;
  const o = useMeta ? entry.origin_vox : (validOrigin(options.inheritedOrigin) ? options.inheritedOrigin : null);
  let pivot;

  if (axisMode === "ship") {
    // MagicaVoxel +X (bow) -> Three.js -Z, +Z (up) -> +Y, +Y (width) -> +X
    voxels = raw.map((v) => ({
      x: v.vy,
      y: v.vz,
      z: sx - 1 - v.vx,
      color: palette[v.ci],
    }));
    pivot = o ? [o[1], o[2], sx - o[0]] : [sy * 0.5, meta && url.includes('/ships/') ? 3 : yPivotOffset, sx * 0.5];
  } else {
    voxels = raw.map((v) => ({
      x: v.vx,
      y: v.vz,
      z: v.vy,
      color: palette[v.ci],
    }));
    pivot = o ? [o[0], o[2], o[1]] : [sx * 0.5, yPivotOffset, sy * 0.5];
  }

  const isParticle = cleanUrl(url).includes("vox/particles/");
  let geom = buildVoxelGeometry(voxels, voxelSize, pivot, isParticle ? "uniform" : true);
  if (axisMode === "ship" && entry?.sail_parts?.length && !options.skipAttachments) {
    const parts = [geom];
    for (const part of entry.sail_parts) {
      const file = typeof part === "string" ? part : part?.file;
      if (!file) continue;
      try {
        const partUrl = "./assets/" + cleanUrl(file);
        parts.push(await loadVoxGeometry(partUrl, {
          voxelSize, axisMode: "ship", yPivotOffset,
          inheritedOrigin: o || undefined, skipAttachments: true
        }));
      } catch (err) {
        console.warn("[ship] sail .vox unavailable:", file, err.message);
      }
    }
    if (parts.length > 1) {
      const merged = new THREE.BufferGeometry();
      for (const name of ["position", "normal", "color"]) {
        const count = parts.reduce((n, g) => n + (g.attributes[name]?.array.length || 0), 0);
        const array = new Float32Array(count);
        let offset = 0;
        for (const g of parts) {
          const attr = g.attributes[name];
          if (attr) { array.set(attr.array, offset); offset += attr.array.length; }
        }
        merged.setAttribute(name, new THREE.BufferAttribute(array, 3));
      }
      const indices = [];
      let base = 0;
      for (const g of parts) {
        if (g.index) for (let i = 0; i < g.index.count; i++) indices.push(g.index.getX(i) + base);
        base += g.attributes.position?.count || 0;
      }
      merged.setIndex(indices);
      merged.computeBoundingBox();
      geom.dispose();
      geom = merged;
    }
  }
  geom.userData.sharedVox = true;
  if (o) geom.userData.originVox = [...o];
  geom.userData.pivot = [...pivot];
  geom.userData.sizeVox = [sx, sy, sz];
  if (useMeta) geom.userData.art = { ...entry, size_xyz: [sx, sy, sz], voxelSize };
  voxCache.set(cacheKey, geom);
  return geom;
}

export async function loadVoxModel(url, options = {}) {
  const geom = await loadVoxGeometry(url, options);
  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  return new THREE.Mesh(geom, mat);
}

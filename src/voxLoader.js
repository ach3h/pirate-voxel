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
export function buildVoxelGeometry(voxels, voxelSize = 0.25, pivot = [0, 0, 0]) {
  if (!voxels.length) return new THREE.BufferGeometry();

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

const voxCache = new Map();
const manifestPromise = fetch("./assets/vox3d.json", { cache: "no-cache" })
  .then((r) => r.ok ? r.json() : null)
  .catch(() => null);

async function getVoxMetadata(url) {
  const manifest = await manifestPromise;
  if (!manifest) return null;
  const clean = url.replace(/^\.\//, "").replace(/^assets\//, "");
  for (const category of ["ships", "seabed", "particles", "props"]) {
    for (const entry of Object.values(manifest[category] || {})) {
      if (entry.file === clean) return { entry, scale: manifest.units?.voxel_to_three || 0.16 };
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
  const cacheKey = `${url}|${voxelSize}|${axisMode}|${yPivotOffset}`;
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
  const useMeta = Boolean(entry && Array.isArray(entry.origin_vox) &&
    Array.isArray(entry.size_xyz) && entry.size_xyz.every((v, i) => v === size[i]));
  if (meta) voxelSize = entry.voxel_to_three || meta.scale;
  const o = useMeta ? entry.origin_vox : null;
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

  const geom = buildVoxelGeometry(voxels, voxelSize, pivot);
  geom.userData.sharedVox = true;
  if (useMeta) geom.userData.art = { ...entry, voxelSize };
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

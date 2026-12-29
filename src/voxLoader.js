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
 * Merge a list of voxels [{x, y, z, color}] into a single face-culled BufferGeometry
 * with vertex colors (no textures needed, per Appendix D #5).
 */
export function buildVoxelGeometry(voxels, voxelSize = 0.25, pivot = [0, 0, 0]) {
  const occupied = new Set();
  for (const v of voxels) {
    occupied.add(`${v.x},${v.y},${v.z}`);
  }

  const positions = [];
  const normals = [];
  const colors = [];
  const indices = [];
  const tmpColor = new THREE.Color();

  let vertCount = 0;
  for (const v of voxels) {
    tmpColor.setHex(v.color, THREE.NoColorSpace);
    for (const f of FACES) {
      const nx = v.x + f.dir[0];
      const ny = v.y + f.dir[1];
      const nz = v.z + f.dir[2];
      if (occupied.has(`${nx},${ny},${nz}`)) continue;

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

/**
 * Reserved interface for loading MagicaVoxel (.vox) files in R2 once art delivers .vox models.
 * Parses RIFF-like VOX header + SIZE / XYZI / RGBA chunks and returns a vertex-colored THREE.Mesh.
 */
export async function loadVoxModel(url, options = {}) {
  const { voxelSize = 0.25 } = options;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to load .vox model from ${url}: HTTP ${resp.status}`);
  }
  const buf = await resp.arrayBuffer();
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== "VOX ") {
    throw new Error(`Invalid .vox magic header: ${magic}`);
  }

  let offset = 8; // skip "VOX " + version(4)
  let size = [0, 0, 0];
  let rawVoxels = [];
  const palette = new Uint32Array(256);
  // Default fallback grayscale palette if RGBA chunk absent
  for (let i = 0; i < 256; i++) palette[i] = (i << 16) | (i << 8) | i;

  function readChunks(start, end) {
    let p = start;
    while (p + 12 <= end) {
      const id = String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
      const contentBytes = dv.getUint32(p + 4, true);
      const childrenBytes = dv.getUint32(p + 8, true);
      const contentStart = p + 12;

      if (id === "SIZE" && contentBytes >= 12) {
        size = [dv.getUint32(contentStart, true), dv.getUint32(contentStart + 4, true), dv.getUint32(contentStart + 8, true)];
      } else if (id === "XYZI" && contentBytes >= 4) {
        const count = dv.getUint32(contentStart, true);
        for (let i = 0; i < count; i++) {
          const base = contentStart + 4 + i * 4;
          const vx = dv.getUint8(base);
          const vy = dv.getUint8(base + 1);
          const vz = dv.getUint8(base + 2);
          const ci = dv.getUint8(base + 3);
          // MagicaVoxel Z-up -> Three.js Y-up
          rawVoxels.push({ x: vx, y: vz, z: vy, ci });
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

  readChunks(offset, buf.byteLength);

  const voxels = rawVoxels.map((v) => ({ x: v.x, y: v.y, z: v.z, color: palette[v.ci] }));
  const pivot = [size[0] * 0.5, 0, size[1] * 0.5];
  const geom = buildVoxelGeometry(voxels, voxelSize, pivot);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  return new THREE.Mesh(geom, mat);
}


import * as THREE from "three";
import { sampleWakeSurface, swellEnvelope, WIND_DIR, WAVE_LIST } from "./waves.js";

// Dedicated instancing keeps one visible voxel column for every wave impact.
export function createWaterColumns(scene) {
  const MAX = 64;
  const SEGMENTS = 6;
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const mesh = new THREE.InstancedMesh(geometry, material, MAX * SEGMENTS);
  mesh.name = "particles-water-columns";
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  mesh.setColorAt(0, color.setHex(0xffffff));
  scene.add(mesh);
  const columns = [];
  let time = 0, amp = 1, speed = 1, spawned = 0;

  function spawn(x, y, z, weather, followWave = false) {
    if (columns.length >= MAX) columns.shift();
    const a = weather?.ampScale ?? 1;
    const waveHeight = Math.max(2.4, y, 3.0 * a * swellEnvelope(time));
    columns.push({ x, y, z, age: 0, waveBlocked: followWave, height: Math.max(1.0, waveHeight / 3.0) });
    spawned++;
  }

  function update(dt, t, weather) {
    time = t;
    amp = weather?.ampScale ?? amp;
    speed = weather?.speedScale ?? speed;
    let n = 0;
    for (let i = columns.length - 1; i >= 0; i--) {
      columns[i].age += dt;
      if (columns[i].age >= 0.6) {
        columns[i] = columns[columns.length - 1];
        columns.pop();
      }
    }
    for (const c of columns) {
      const p = c.age / 0.6;
      if (c.waveBlocked) {
        const waveSpeed = WAVE_LIST[0].speed + (Math.min(speed, 1.45) - 1.0) / 0.45 * 2.0;
        c.x += WIND_DIR.x * waveSpeed * dt;
        c.z += WIND_DIR.z * waveSpeed * dt;
      }
      const surf = sampleWakeSurface(c.x, c.z, time, amp, speed);
      const base = surf.y + 0.08;
      const rise = p < 0.25 ? 0.35 + 0.65 * (p / 0.25) : 1.0 - Math.pow((p - 0.25) / 0.75, 1.6) * 0.85;
      const h = c.height * rise;
      const fade = p > 0.75 ? Math.max(0.15, (1 - p) / 0.25) : 1;
      for (let j = 0; j < SEGMENTS; j++) {
        let width, height, dx = 0, dy;
        if (j < 3) {
          width = [0.72, 0.60, 0.42][j] * fade;
          height = Math.max(0.08, h / 3 * 0.92);
          dy = h * (j + 0.5) / 3;
        } else if (j < 5) {
          const side = j === 3 ? -1 : 1;
          width = 0.46 * fade;
          height = 0.46 * fade;
          dx = side * (0.55 + Math.sin(Math.min(1, p * 1.8) * Math.PI * 0.5) * 0.45);
          dy = h * 0.68;
        } else {
          width = 0.26 * fade;
          height = 0.26 * fade;
          dy = h * 1.02;
        }
        dummy.position.set(c.x + dx, base + dy, c.z);
        dummy.rotation.set(0, 0.35 * j, 0);
        dummy.scale.set(width, height, width);
        dummy.updateMatrix();
        mesh.setMatrixAt(n, dummy.matrix);
        mesh.setColorAt(n, color.setHex(j === 0 ? 0x9edcf2 : j === 1 ? 0xe0f7ff : 0xffffff));
        n++;
      }
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, n * 16);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, n * 3);
      mesh.instanceColor.needsUpdate = true;
    }
  }

  return {
    mesh, columns, spawn, update,
    get spawned() { return spawned; },
    clear() { columns.length = 0; mesh.count = 0; mesh.visible = false; spawned = 0; },
  };
}

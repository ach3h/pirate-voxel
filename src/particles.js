import * as THREE from "three";
import { loadVoxGeometry, buildVoxelGeometry } from "./voxLoader.js";

const rand = (a, b) => a + Math.random() * (b - a);
const count = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const color = (hex) => new THREE.Color().setHex(hex, THREE.NoColorSpace);

const KINDS = {
  smoke: {
    frames: ["smoke_0", "smoke_1", "smoke_2", "smoke_3"],
    colors: [0xf4f1ea, 0xd9dbe0, 0xb4bac4, 0x8b93a0],
  },
  splash: {
    frames: ["splash_0", "splash_1", "splash_2"],
    colors: [0xffffff, 0xd8f8fb, 0x8fe6ea],
  },
  explosion: {
    frames: ["explosion_0", "explosion_1", "explosion_2", "explosion_3", "explosion_4"],
    colors: [0xfff6c8, 0xffc23a, 0xf47a1f, 0xc8361c, 0x4a3a3a],
  },
  debris: { frames: ["debris"], colors: [0x8a5a2b] },
  trail: { frames: ["trail"], colors: [0xd2d5d8, 0xa0a5ad] },
};
for (const k of Object.values(KINDS)) k.colors = k.colors.map(color);

function fallbackGeometry(size) {
  const v = [];
  for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) for (let z = 0; z < 2; z++) {
    v.push({ x, y, z, color: 0xffffff });
  }
  return buildVoxelGeometry(v, size * 0.08, [1, 1, 1]);
}

export function createInstancedParticles(scene) {
  const mobile = window.matchMedia("(pointer: coarse)").matches;
  const MAX = mobile ? 900 : 1800;
  const particles = [];
  const batches = {};
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const emitted = { smoke: 0, splash: 0, blocked: 0, explosion: 0, debris: 0 };
  let cannonball = null;
  let loadedCount = 0;

  const specs = {};
  for (const [kind, def] of Object.entries(KINDS)) {
    def.frames.forEach((f, i) => { specs[f] = kind; });
  }

  function makeBatch(name, source) {
    const g = source.clone();
    const c = g.attributes.color;
    if (c) {
      for (let i = 0; i < c.count; i++) c.setXYZ(i, 1, 1, 1);
      c.needsUpdate = true;
    }
    const opacity = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1);
    opacity.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("particleOpacity", opacity);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = "attribute float particleOpacity;\nvarying float vParticleOpacity;\nvarying float vParticleLight;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace("#include <begin_vertex>",
        "#include <begin_vertex>\nvParticleOpacity = particleOpacity;\nvParticleLight = 0.78 + 0.22 * max(normal.y, 0.0) + 0.08 * max(-normal.x, 0.0);");
      shader.fragmentShader = "varying float vParticleOpacity;\nvarying float vParticleLight;\n" + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>",
        "#include <color_fragment>\ndiffuseColor.rgb *= min(vParticleLight, 1.0);\n" +
        "vec2 q = mod(floor(gl_FragCoord.xy), 4.0);\n" +
        "float threshold = (mod(q.x * 3.0 + q.y * 5.0 + q.x * q.y * 7.0, 16.0) + 0.5) / 16.0;\n" +
        "if (vParticleOpacity <= threshold) discard;");
    };
    const mesh = new THREE.InstancedMesh(g, mat, MAX);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, tmpColor.setRGB(1, 1, 1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    mesh.name = "particles-" + name;
    scene.add(mesh);
    return { mesh, opacity };
  }

  const ready = (async () => {
    await Promise.all([
      ...Object.entries(specs).map(async ([name, kind]) => {
        let g;
        if (name === "trail") {
          g = buildVoxelGeometry([{ x: 0, y: 0, z: 0, color: 0xffffff }], 0.16, [0.5, 0.5, 0.5]);
        } else {
          try {
            g = await loadVoxGeometry("./assets/vox/particles/particle_" + name + ".vox", { voxelSize: 0.16 });
            loadedCount++;
          } catch (err) {
            console.warn("[combat] .vox particle load fallback:", name, err.message);
            g = fallbackGeometry(kind === "debris" ? 2 : kind === "splash" ? 2 : 5);
          }
        }
        batches[name] = makeBatch(name, g);
      }),
      loadVoxGeometry("./assets/vox/particles/particle_cannonball.vox", { voxelSize: 0.16 })
        .then((g) => { cannonball = g; loadedCount++; })
        .catch((err) => console.warn("[combat] cannonball fallback:", err.message)),
    ]);
    return loadedCount === 14;
  })();

  function add(kind, x, y, z, vx, vy, vz, maxLife, options = {}) {
    if (!batches[KINDS[kind].frames[0]]) return false;
    if (particles.length >= MAX) particles.shift();
    particles.push({
      kind, x, y, z, vx, vy, vz, life: 0, maxLife,
      gravity: options.gravity || 0,
      drag: options.drag || 0,
      scale: options.scale || 1,
      spin: rand(-7, 7),
      rotation: rand(0, Math.PI * 2),
      waterY: options.waterY ?? -100,
    });
    return true;
  }

  // Build a velocity inside a cone around a normalized direction.
  function cone(dx, dy, dz, speed, degrees) {
    const ux = Math.abs(dy) < 0.9 ? 0 : 1;
    const uy = Math.abs(dy) < 0.9 ? 1 : 0;
    let ax = dy * 0 - dz * uy;
    let ay = dz * ux - dx * 0;
    let az = dx * uy - dy * ux;
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    const bx = dy * az - dz * ay;
    const by = dz * ax - dx * az;
    const bz = dx * ay - dy * ax;
    const theta = Math.random() * degrees * Math.PI / 180;
    const phi = rand(0, Math.PI * 2);
    const c = Math.cos(theta), s = Math.sin(theta);
    const u = Math.cos(phi) * s, v = Math.sin(phi) * s;
    return [
      (dx * c + ax * u + bx * v) * speed,
      (dy * c + ay * u + by * v) * speed,
      (dz * c + az * u + bz * v) * speed,
    ];
  }

  return {
    ready,
    particles,
    emitted,
    batches,
    get cannonball() { return cannonball; },
    get loadedCount() { return loadedCount; },

    smoke(x, y, z, dx, dz, shipVx = 0, shipVz = 0) {
      if (!batches.smoke_0) return false;
      const n = count(6, 10);
      emitted.smoke += n;
      for (let i = 0; i < n; i++) {
        const v = cone(dx, 0, dz, rand(6, 11), 25);
        add("smoke", x, y, z, v[0] + shipVx * 0.22, v[1] + 2, v[2] + shipVz * 0.22, rand(0.9, 1.4),
          { drag: 2.4, gravity: -0.25, scale: rand(0.75, 1.0) });
      }
      return true;
    },

    splash(x, y, z, blocked = false) {
      if (!batches.splash_0) return false;
      const n = blocked ? count(20, 30) : count(8, 14);
      emitted[blocked ? "blocked" : "splash"] += n;
      for (let i = 0; i < n; i++) {
        const up = rand(9, 16);
        const angle = rand(0, Math.PI * 2);
        const horizontal = Math.min(rand(3, 6), up * Math.tan(40 * Math.PI / 180));
        add("splash", x + rand(-0.3, 0.3), y + 0.15, z + rand(-0.3, 0.3),
          Math.cos(angle) * horizontal, up, Math.sin(angle) * horizontal,
          rand(0.5, 0.8), { gravity: 30, scale: rand(0.85, 1.2), waterY: y });
      }
      return true;
    },

    explosion(x, y, z, scale = 1) {
      if (!batches.explosion_0) return false;
      const n = count(24, 36);
      emitted.explosion += n;
      for (let i = 0; i < n; i++) {
        const uy = rand(-1, 1), phi = rand(0, Math.PI * 2);
        const r = Math.sqrt(1 - uy * uy), speed = rand(8, 18) * scale;
        add("explosion", x, y + 0.3, z,
          Math.cos(phi) * r * speed, uy * speed, Math.sin(phi) * r * speed,
          rand(0.6, 1.0), { drag: 3.8, scale: rand(0.55, 0.85) });
      }
      const d = count(6, 10);
      emitted.debris += d;
      for (let i = 0; i < d; i++) {
        const phi = rand(0, Math.PI * 2), speed = rand(8, 18);
        add("debris", x, y + 0.4, z, Math.cos(phi) * speed, rand(3, 9), Math.sin(phi) * speed,
          0.8, { gravity: 25 });
      }
      return true;
    },

    trail(x, y, z) {
      add("trail", x, y, z, 0, 0.2, 0, 0.15, { scale: rand(1, 2) });
    },

    update(dt) {
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          particles[i] = particles[particles.length - 1];
          particles.pop();
          continue;
        }
        p.vy -= p.gravity * dt;
        if (p.drag) {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d; p.vz *= d;
          if (p.kind === "explosion") p.vy *= d;
        }
        if (p.kind === "explosion" && p.life / p.maxLife > 0.75) p.vy += 3 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.kind === "splash" && p.vy < 0 && p.y < p.waterY) {
          particles[i] = particles[particles.length - 1];
          particles.pop();
        }
      }
      for (const name in batches) batches[name].mesh.count = 0;
      for (const p of particles) {
        const def = KINDS[p.kind];
        const t = p.life / p.maxLife;
        const fi = Math.min(def.frames.length - 1, Math.floor(t * def.frames.length));
        const batch = batches[def.frames[fi]];
        if (!batch) continue;
        const idx = batch.mesh.count++;
        let scale = p.scale;
        if (p.kind === "smoke") scale *= 1 + 0.5 * t;
        else if (p.kind === "explosion") scale *= t > 0.75 ? 1 + (t - 0.75) * 1.6 : 1;
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(p.rotation + p.spin * p.life * 0.2, p.rotation, p.kind === "debris" ? p.spin * p.life : 0);
        dummy.scale.setScalar(scale);
        dummy.updateMatrix();
        batch.mesh.setMatrixAt(idx, dummy.matrix);

        const cf = t * (def.colors.length - 1);
        const ci = Math.min(def.colors.length - 1, Math.floor(cf));
        const ni = Math.min(def.colors.length - 1, ci + 1);
        tmpColor.copy(def.colors[ci]).lerp(def.colors[ni], cf - ci);
        batch.mesh.setColorAt(idx, tmpColor);
        batch.opacity.array[idx] = t < 0.7 ? 1 : Math.max(0, 1 - (t - 0.7) / 0.3);
      }
      for (const name in batches) {
        const b = batches[name], m = b.mesh;
        m.visible = m.count > 0;
        if (m.visible) {
          m.instanceMatrix.clearUpdateRanges();
          m.instanceMatrix.addUpdateRange(0, m.count * 16);
          m.instanceMatrix.needsUpdate = true;
          m.instanceColor.clearUpdateRanges();
          m.instanceColor.addUpdateRange(0, m.count * 3);
          m.instanceColor.needsUpdate = true;
          b.opacity.clearUpdateRanges();
          b.opacity.addUpdateRange(0, m.count);
          b.opacity.needsUpdate = true;
        }
      }
    },

    clear() {
      particles.length = 0;
      for (const name in batches) {
        batches[name].mesh.count = 0;
        batches[name].mesh.visible = false;
      }
    },
  };
}

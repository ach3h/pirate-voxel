import * as THREE from "three";
import { getSeabedY, GLSL_SEABED_DEPTH } from "./waves.js";
import { loadVoxGeometry } from "./voxLoader.js";

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSeabed(scene) {
  const size = 380; // covers full 320x320 arena + horizon margin
  const segs = 180;
  const geom = new THREE.PlaneGeometry(size, size, segs, segs);
  geom.rotateX(-Math.PI / 2);

  const pos = geom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    pos.setY(i, getSeabedY(x, z));
  }
  geom.computeVertexNormals();

  const uniforms = {
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(-0.55, 0.78, -0.30).normalize() },
    uAmbientDark: { value: 0.0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uLightDir;
      uniform float uAmbientDark;
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      ${GLSL_SEABED_DEPTH}

      vec2 hash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }

      // Softer, gentler Voronoi caustics (luminous but never glaring, matching Ref 03)
      float voronoiCaustic(vec2 uv, float t) {
        uv += vec2(
          sin(uv.y * 1.45 + t * 0.65) * 0.32 + cos(uv.x * 0.95 - t * 0.45) * 0.22,
          cos(uv.x * 1.35 - t * 0.55) * 0.32 + sin(uv.y * 0.90 + t * 0.50) * 0.22
        );
        vec2 n = floor(uv);
        vec2 f = fract(uv);
        float md1 = 8.0;
        float md2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = hash22(n + g);
            o = 0.5 + 0.40 * sin(t * 0.85 + 6.2831 * o);
            vec2 r = g + o - f;
            float d = dot(r, r);
            if (d < md1) {
              md2 = md1;
              md1 = d;
            } else if (d < md2) {
              md2 = d;
            }
          }
        }
        float edge = sqrt(md2) - sqrt(md1);
        float core = smoothstep(0.34, 0.04, edge);
        float halo = smoothstep(0.52, 0.10, edge) * 0.42;
        return clamp(core * 0.70 + halo, 0.0, 1.0);
      }

      void main() {
        float depth = max(0.0, -vWorldPos.y);
        // Slightly lower saturation on shallow shoals: clear, luminous, non-glaring (Ref 03)
        vec3 colSandBeige   = vec3(0.71, 0.81, 0.68); // softened warm sand-green
        vec3 colShallowTeal = vec3(0.41, 0.79, 0.77); // gentle turquoise
        vec3 colMidCyan     = vec3(0.22, 0.68, 0.72); // calm mid teal
        vec3 colDeepBed     = vec3(0.07, 0.26, 0.54); // deep cobalt floor

        float ripple = 0.5 + 0.5 * sin(vWorldPos.x * 0.36 + vWorldPos.z * 0.24 + sin(vWorldPos.z * 0.11) * 1.8);
        vec3 sandCol = mix(colShallowTeal, colSandBeige, 0.38 + ripple * 0.40);

        float shallowT = smoothstep(1.3, 3.8, depth);
        float deepT = smoothstep(3.4, 8.2, depth);
        vec3 baseCol = mix(sandCol, colMidCyan, shallowT);
        baseCol = mix(baseCol, colDeepBed, deepT);

        float ndl = clamp(dot(normalize(vNormal), uLightDir), 0.0, 1.0);
        baseCol *= (0.82 + 0.24 * ndl);

        // Caustics: brightness reduced ~35% (0.50 -> 0.32), softer edges, shallow-strong & deep-fade to 0.15
        vec2 cUv1 = vWorldPos.xz * 0.26 + vec2(uTime * 0.07, uTime * 0.045);
        vec2 cUv2 = vWorldPos.xz * 0.36 - vec2(uTime * 0.055, -uTime * 0.065);
        float c1 = voronoiCaustic(cUv1, uTime * 0.78);
        float c2 = voronoiCaustic(cUv2 + 4.1, uTime * 0.96);
        float caustic = clamp(c1 * 0.68 + c2 * 0.42, 0.0, 1.0);

        float causticFade = mix(0.15, 1.0, exp(-max(0.0, depth - 1.5) * 0.48));
        vec3 causticCol = vec3(0.72, 0.95, 0.93);
        baseCol = min(baseCol + causticCol * caustic * causticFade * 0.32, vec3(0.80, 0.90, 0.87));

        // Weather darkening (rain/storm)
        baseCol *= (1.0 - uAmbientDark * 0.65);

        gl_FragColor = vec4(baseCol, 1.0);
      }
    `,
  });

  const seabedMesh = new THREE.Mesh(geom, mat);
  seabedMesh.receiveShadow = true;
  scene.add(seabedMesh);

  const propGroup = new THREE.Group();
  scene.add(propGroup);

  const mantaActors = [
    { group: new THREE.Group(), frames: [], cx: -69.5, cz: 5.0, rx: 2.4, rz: 1.7, speed: 0.26, phase: 0.3, scale: 1.05 },
    { group: new THREE.Group(), frames: [], cx: -65.5, cz: 7.0, rx: 1.9, rz: 1.5, speed: 0.30, phase: 1.3, scale: 0.76 },
  ];
  mantaActors.forEach((m) => scene.add(m.group));

  const voxReadyPromise = (async () => {
    try {
      const [coralBrain, coralBranch, coralFan, rock, rockSmall, ray0, ray1, ray2] = await Promise.all([
        loadVoxGeometry("./assets/vox/seabed/coral_brain.vox", { voxelSize: 0.14 }),
        loadVoxGeometry("./assets/vox/seabed/coral_branch.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/seabed/coral_fan.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/seabed/seabed_rock.vox", { voxelSize: 0.16 }),
        loadVoxGeometry("./assets/vox/seabed/seabed_rock_small.vox", { voxelSize: 0.15 }),
        loadVoxGeometry("./assets/vox/seabed/ray_frame0.vox", { voxelSize: 0.16, axisMode: "ship" }),
        loadVoxGeometry("./assets/vox/seabed/ray_frame1.vox", { voxelSize: 0.16, axisMode: "ship" }),
        loadVoxGeometry("./assets/vox/seabed/ray_frame2.vox", { voxelSize: 0.16, axisMode: "ship" }),
      ]);

      const propMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      const propGeoms = [coralBrain, coralBranch, coralFan, rock, rockSmall];
      const rng = mulberry32(4207);

      const placements = [
        [-72, -10], [-65, -9], [-69, -4], [-55, -6],
        [-64, 1], [-71, 11], [-66, 12], [-53, 9],
        [-21, -13], [-17, -15], [-13, -13],
        [19, 14], [23, 13],
      ];
      for (let i = 0; i < 82; i++) {
        const cx = (rng() - 0.5) * 300;
        const cz = (rng() - 0.5) * 300;
        if (Math.hypot(cx + 60, cz) < 16) continue;
        if (getSeabedY(cx, cz) > -4.6) placements.push([cx, cz]);
      }

      const buckets = propGeoms.map(() => []);
      for (const [cx, cz] of placements) {
        const count = 2 + Math.floor(rng() * 3);
        for (let k = 0; k < count; k++) {
          const x = cx + (rng() - 0.5) * 2.6;
          const z = cz + (rng() - 0.5) * 2.6;
          const y = getSeabedY(x, z) - 0.1;
          const gi = Math.floor(rng() * propGeoms.length);
          buckets[gi].push({ x, y, z, rotY: rng() * Math.PI * 2, s: 0.8 + rng() * 0.55 });
        }
      }

      const dummy = new THREE.Object3D();
      buckets.forEach((list, gi) => {
        if (!list.length) return;
        const inst = new THREE.InstancedMesh(propGeoms[gi], propMat, list.length);
        list.forEach((it, idx) => {
          dummy.position.set(it.x, it.y, it.z);
          dummy.rotation.set(0, it.rotY, 0);
          dummy.scale.setScalar(it.s);
          dummy.updateMatrix();
          inst.setMatrixAt(idx, dummy.matrix);
        });
        inst.instanceMatrix.needsUpdate = true;
        propGroup.add(inst);
      });

      const rayMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
      const rayGeoms = [ray0, ray1, ray2, ray1];
      for (const m of mantaActors) {
        m.frames = rayGeoms.map((g, idx) => {
          const mesh = new THREE.Mesh(g, rayMat);
          mesh.visible = idx === 0;
          mesh.scale.setScalar(m.scale);
          m.group.add(mesh);
          return mesh;
        });
      }
      return true;
    } catch (err) {
      console.warn("[seabed] .vox prop load skipped:", err.message);
      return false;
    }
  })();

  return {
    mesh: seabedMesh,
    uniforms,
    voxReadyPromise,
    update(t) {
      uniforms.uTime.value = t;
      for (const m of mantaActors) {
        const ang = t * m.speed + m.phase;
        const x = m.cx + Math.cos(ang) * m.rx;
        const z = m.cz + Math.sin(ang) * m.rz;
        const dx = -Math.sin(ang) * m.rx;
        const dz = Math.cos(ang) * m.rz;
        const bedY = getSeabedY(x, z);
        m.group.position.set(x, bedY + 0.55, z);
        m.group.rotation.y = Math.atan2(-dx, -dz);
        if (m.frames.length) {
          const fi = Math.floor(t * 4.5 + m.phase * 2) % m.frames.length;
          m.frames.forEach((f, idx) => { f.visible = idx === fi; });
        }
      }
    },
  };
}

import * as THREE from "three";
import { getSeabedY, GLSL_SEABED_DEPTH } from "./waves.js";
import { loadVoxGeometry, buildVoxelGeometry } from "./voxLoader.js";
import { createWaterUniforms, WATER_UNIFORM_GLSL } from "./waterArt.js";

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROP_CAUSTICS = '\n          if (uCausticsEnabled > 0.5) {\n            float bd = clamp((-vBedWorld.y - 1.25) / 7.75, 0.0, 1.0);\n            float bc1 = texture2D(uCaustics, vBedWorld.xz * 0.045 + vec2(uTime * 0.008, uTime * 0.005)).r;\n            float bc2 = texture2D(uCaustics, vBedWorld.xz * 0.061 - vec2(uTime * 0.007, -uTime * 0.009)).r;\n            float bc = pow(clamp(bc1, 0.0, 1.0), 2.0) * 0.65 + pow(clamp(bc2, 0.0, 1.0), 3.0) * 0.35;\n            float shallowFade = mix(0.75, 1.0, 1.0 - smoothstep(1.7, 2.7, -vBedWorld.y));\n            outgoingLight += uCausticTint * bc * pow(1.0 - bd, 1.5) * 0.22 * shallowFade;\n          }\n';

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
    ...createWaterUniforms(),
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
      ${WATER_UNIFORM_GLSL}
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

        float depth01 = clamp((depth - 1.25) / (9.0 - 1.25), 0.0, 1.0);
        if (uWaterLutEnabled > 0.5) {
          vec3 lutCol = texture2D(uWaterLut, vec2((depth01 * 255.0 + 0.5) / 256.0, 0.5)).rgb;
          baseCol = lutCol * (0.94 + 0.10 * ripple);
          float sand = (1.0 - smoothstep(0.0, 0.35, depth01)) * 0.12;
          baseCol = mix(baseCol, vec3(0.71, 0.81, 0.68) * (1.0 - uAmbientDark * 1.5), sand);
        }
        float ndl = clamp(dot(normalize(vNormal), uLightDir), 0.0, 1.0);
        if (uWaterLutEnabled > 0.5) baseCol *= (0.95 + 0.06 * ndl);
        else baseCol *= (0.82 + 0.24 * ndl);

        // Bright caustics remain only in the very shallow water; deeper shallows are subdued.
        vec2 cUv1 = vWorldPos.xz * 0.26 + vec2(uTime * 0.07, uTime * 0.045);
        vec2 cUv2 = vWorldPos.xz * 0.36 - vec2(uTime * 0.055, -uTime * 0.065);
        float caustic;
        if (uCausticsEnabled > 0.5) {
          float c1 = texture2D(uCaustics, vWorldPos.xz * 0.045 + vec2(uTime * 0.008, uTime * 0.005)).r;
          float c2 = texture2D(uCaustics, vWorldPos.xz * 0.061 - vec2(uTime * 0.007, -uTime * 0.009)).r;
          caustic = pow(clamp(c1, 0.0, 1.0), 2.0) * 0.65 + pow(clamp(c2, 0.0, 1.0), 3.0) * 0.35;
        } else {
          float c1 = voronoiCaustic(cUv1, uTime * 0.78);
          float c2 = voronoiCaustic(cUv2 + 4.1, uTime * 0.96);
          caustic = clamp(c1 * 0.68 + c2 * 0.42, 0.0, 1.0);
        }

        float previousFade = mix(0.15, 1.0, exp(-max(0.0, depth - 1.5) * 0.48));
        float veryShallow = 1.0 - smoothstep(1.7, 2.7, depth);
        float reduction = mix(0.40, 0.73, 1.0 - smoothstep(3.5, 6.0, depth));
        float causticFade = previousFade * mix(reduction, 1.0, veryShallow);
        vec3 causticCol = vec3(0.72, 0.95, 0.93);
        if (uCausticsEnabled > 0.5 || uWaterLutEnabled > 0.5) {
          if (uCausticsEnabled > 0.5) causticCol = uCausticTint;
          baseCol += causticCol * caustic * causticFade * 0.55;
          if (uAmbientDark < 0.05) baseCol = min(baseCol, vec3(0.82, 0.92, 0.90));
        } else {
          baseCol = min(baseCol + causticCol * caustic * causticFade * 0.32, vec3(0.80, 0.90, 0.87));
        }

        // Weather LUTs already contain the darker rain and storm colors.
        if (uWaterLutEnabled < 0.5) baseCol *= (1.0 - uAmbientDark * 0.65);

        gl_FragColor = vec4(baseCol, 1.0);
      }
    `,
  });

  const seabedMesh = new THREE.Mesh(geom, mat);
  seabedMesh.receiveShadow = true;
  scene.add(seabedMesh);

  // Keep the original terrain, but draw only chunks intersecting the view.
  const chunks = 10;
  const chunkSize = segs / chunks;
  seabedMesh.count = 0;
  geom.setDrawRange(0, 0);
  const terrainSource = geom.attributes;
  for (let cz = 0; cz < chunks; cz++) {
    for (let cx = 0; cx < chunks; cx++) {
      const positions = new Float32Array((chunkSize + 1) * (chunkSize + 1) * 3);
      const normals = new Float32Array(positions.length);
      const indices = [];
      for (let j = 0; j <= chunkSize; j++) {
        for (let i = 0; i <= chunkSize; i++) {
          const src = (cz * chunkSize + j) * (segs + 1) + cx * chunkSize + i;
          const dst = (j * (chunkSize + 1) + i) * 3;
          for (let k = 0; k < 3; k++) {
            positions[dst + k] = terrainSource.position.array[src * 3 + k];
            normals[dst + k] = terrainSource.normal.array[src * 3 + k];
          }
          if (i < chunkSize && j < chunkSize) {
            const a0 = j * (chunkSize + 1) + i;
            const b0 = a0 + chunkSize + 1;
            indices.push(a0, b0, a0 + 1, b0, b0 + 1, a0 + 1);
          }
        }
      }
      const chunk = new THREE.BufferGeometry();
      chunk.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      chunk.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      chunk.setIndex(indices);
      chunk.computeBoundingSphere();
      chunk.computeBoundingBox();
      const cm = new THREE.Mesh(chunk, mat);
      cm.receiveShadow = true;
      seabedMesh.add(cm);
    }
  }

  const propGroup = new THREE.Group();
  const culledProps = [];
  const upAxis = new THREE.Vector3(0, 1, 0);
  scene.add(propGroup);

  const mantaActors = [
    { group: new THREE.Group(), frames: [], cx: -69.5, cz: 5.0, rx: 2.4, rz: 1.7, speed: 0.26, phase: 0.3, scale: 1.05 },
    { group: new THREE.Group(), frames: [], cx: -65.5, cz: 7.0, rx: 1.9, rz: 1.5, speed: 0.30, phase: 1.3, scale: 0.76 },
  ];
  mantaActors.forEach((m) => scene.add(m.group));

  let loadedAssets = 0;
  const voxReadyPromise = (async () => {
    const fallback = (name, color, sx, sy, sz) => {
      const voxels = [];
      for (let x = 0; x < sx; x++) for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) {
        const nx = (x + 0.5 - sx / 2) / (sx / 2);
        const nz = (z + 0.5 - sz / 2) / (sz / 2);
        const ny = (y + 0.5) / sy;
        let inside;
        if (name.startsWith("ray")) inside = Math.abs(nx) + Math.abs(nz) < 1.0 && y < Math.max(1, sy / 3);
        else if (name === "coral_branch") inside = (x === Math.floor(sx / 2) || x === 2 || x === sx - 3) && z === Math.floor(sz / 2);
        else if (name === "coral_fan") inside = nx * nx + ny * ny < 1.0;
        else inside = nx * nx + nz * nz + ny * ny < 1.0;
        if (inside) voxels.push({ x, y, z, color });
      }
      return buildVoxelGeometry(voxels, 0.16, [sx / 2, 0, sz / 2]);
    };
    const specs = [
      ["coral_brain", 0x3ebdb2, 8, 5, 8],
      ["coral_branch", 0xe98443, 8, 9, 8],
      ["coral_fan", 0x9b62bb, 9, 9, 3],
      ["seabed_rock", 0x405c64, 8, 4, 8],
      ["seabed_rock_small", 0x49636a, 5, 3, 5],
      ["ray_frame0", 0x315c70, 13, 3, 15],
      ["ray_frame1", 0x315c70, 13, 3, 15],
      ["ray_frame2", 0x315c70, 13, 3, 15],
    ];
    function decorate(mat) {
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = "varying vec3 vBedWorld;\n" + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace("#include <begin_vertex>",
          "#include <begin_vertex>\nvec4 bedPos = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nbedPos = instanceMatrix * bedPos;\n#endif\nvBedWorld = (modelMatrix * bedPos).xyz;");
        shader.fragmentShader = "varying vec3 vBedWorld;\n" + WATER_UNIFORM_GLSL + "uniform float uTime;\n" + shader.fragmentShader;
        shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
          PROP_CAUSTICS + "#include <opaque_fragment>");
      };
      mat.customProgramCacheKey = () => "seabed-caustics-r5";
      return mat;
    }

    try {
      const loaded = await Promise.all(specs.map(async ([name, color, sx, sy, sz]) => {
        try {
          const g = await loadVoxGeometry("./assets/vox/seabed/" + name + ".vox", {
            voxelSize: 0.16, axisMode: name.startsWith("ray") ? "ship" : "prop",
          });
          loadedAssets++;
          return g;
        } catch (err) {
          console.warn("[seabed] .vox prop load fallback:", name, err.message);
          return fallback(name, color, sx, sy, sz);
        }
      }));
      const [coralBrain, coralBranch, coralFan, rock, rockSmall, ray0, ray1, ray2] = loaded;
      const propMat = decorate(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.FrontSide }));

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
        const g = propGeoms[gi];
        g.computeBoundingSphere();
        const spheres = list.map((it) => {
          const center = g.boundingSphere.center.clone()
            .applyAxisAngle(upAxis, it.rotY).multiplyScalar(it.s);
          center.x += it.x; center.y += it.y; center.z += it.z;
          return new THREE.Sphere(center, g.boundingSphere.radius * it.s + 1.0);
        });
        culledProps.push({ inst, original: inst.instanceMatrix.array.slice(), spheres, visible: new Uint8Array(list.length).fill(2) });
        inst.frustumCulled = false;
        propGroup.add(inst);
      });

      const rayMat = decorate(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
      const rayGeoms = [ray0, ray1, ray0, ray2, ray0];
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

  const frustum = new THREE.Frustum();
  const projection = new THREE.Matrix4();

  return {
    mesh: seabedMesh,
    cull(camera) {
      projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projection);
      for (const p of culledProps) {
        let changed = false;
        for (let i = 0; i < p.spheres.length; i++) {
          const visible = frustum.intersectsSphere(p.spheres[i]) ? 1 : 0;
          if (p.visible[i] !== visible) {
            p.visible[i] = visible;
            changed = true;
          }
        }
        if (!changed) continue;
        let n = 0;
        const out = p.inst.instanceMatrix.array;
        for (let i = 0; i < p.spheres.length; i++) {
          if (!p.visible[i]) continue;
          for (let k = 0; k < 16; k++) out[n * 16 + k] = p.original[i * 16 + k];
          n++;
        }
        p.inst.count = n;
        p.inst.instanceMatrix.clearUpdateRanges();
        p.inst.instanceMatrix.addUpdateRange(0, n * 16);
        p.inst.instanceMatrix.needsUpdate = true;
      }
    },
    uniforms,
    voxReadyPromise,
    get loadedAssets() { return loadedAssets; },
    mantas: mantaActors,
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
          const fi = Math.floor(t / 0.30 + m.phase * 2) % m.frames.length;
          m.frames.forEach((f, idx) => { f.visible = idx === fi; });
        }
      }
    },
  };
}

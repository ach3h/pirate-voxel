import * as THREE from "three";
import { getSeabedY, GLSL_SEABED_DEPTH } from "./waves.js";

function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSeabed(scene) {
  const size = 260;
  const segs = 160;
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
      varying vec3 vWorldPos;
      varying vec3 vNormal;

      ${GLSL_SEABED_DEPTH}

      vec2 hash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }

      // Thicker, softer-edged warped Voronoi caustics (no glass-crack look)
      float voronoiCaustic(vec2 uv, float t) {
        uv += vec2(
          sin(uv.y * 1.45 + t * 0.65) * 0.30 + cos(uv.x * 0.95 - t * 0.45) * 0.20,
          cos(uv.x * 1.35 - t * 0.55) * 0.30 + sin(uv.y * 0.90 + t * 0.50) * 0.20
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
        // Broader soft ribbon instead of thin sharp crack
        float core = smoothstep(0.30, 0.02, edge);
        float halo = smoothstep(0.46, 0.08, edge) * 0.45;
        return clamp(core * 0.78 + halo, 0.0, 1.0);
      }

      void main() {
        float depth = max(0.0, -vWorldPos.y);
        // R1.1 Palette: shallow sand reveals warm beige-green #cfe3b0, transitioning through #7fe8d8/#3fd6d0 to #1a5fb4
        vec3 colSandBeige = vec3(0.812, 0.890, 0.690); // #cfe3b0
        vec3 colShallowTeal = vec3(0.498, 0.910, 0.847); // #7fe8d8
        vec3 colMidCyan = vec3(0.247, 0.839, 0.816); // #3fd6d0
        vec3 colDeepBed = vec3(0.075, 0.285, 0.580); // deep cobalt floor

        // Soft undulating sandbars
        float ripple = 0.5 + 0.5 * sin(vWorldPos.x * 0.36 + vWorldPos.z * 0.24 + sin(vWorldPos.z * 0.11) * 1.8);
        vec3 sandCol = mix(colShallowTeal, colSandBeige, 0.45 + ripple * 0.45);

        float shallowT = smoothstep(1.3, 3.6, depth);
        float deepT = smoothstep(3.2, 8.2, depth);
        vec3 baseCol = mix(sandCol, colMidCyan, shallowT);
        baseCol = mix(baseCol, colDeepBed, deepT);

        float ndl = clamp(dot(normalize(vNormal), uLightDir), 0.0, 1.0);
        baseCol *= (0.82 + 0.26 * ndl);

        // Caustics: cell scale reduced to ~0.55x (frequency ~1.8x), thicker soft edges, +40% brighter
        vec2 cUv1 = vWorldPos.xz * 0.26 + vec2(uTime * 0.07, uTime * 0.045);
        vec2 cUv2 = vWorldPos.xz * 0.36 - vec2(uTime * 0.055, -uTime * 0.065);
        float c1 = voronoiCaustic(cUv1, uTime * 0.78);
        float c2 = voronoiCaustic(cUv2 + 4.1, uTime * 0.96);
        float caustic = clamp(c1 * 0.72 + c2 * 0.45, 0.0, 1.0);

        // Strong in shallow water, fades down to 0.15 in deep water
        float causticFade = mix(0.15, 1.0, exp(-max(0.0, depth - 1.5) * 0.48));
        vec3 causticCol = vec3(0.76, 0.99, 0.96);
        baseCol = min(baseCol + causticCol * caustic * causticFade * 0.50, vec3(0.88, 0.96, 0.93));

        gl_FragColor = vec4(baseCol, 1.0);
      }
    `,
  });

  const seabedMesh = new THREE.Mesh(geom, mat);
  seabedMesh.receiveShadow = true;
  scene.add(seabedMesh);

  // Subtle underwater coral/kelp tufts & rocks
  const rng = mulberry32(4207);
  const voxelBox = new THREE.BoxGeometry(1, 1, 1);
  const voxelMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: new THREE.Color(0x1b5c5c), emissiveIntensity: 0.45 });

  const instances = [];
  const palette = [
    new THREE.Color(0x45a889),
    new THREE.Color(0x61c89c),
    new THREE.Color(0x368f96),
    new THREE.Color(0x88d4b2),
    new THREE.Color(0x5da497),
    new THREE.Color(0x9bd6bc),
  ];

  const clusterCenters = [
    [-72, -10], [-65, -9], [-69, -4], [-55, -6],
    [-64, 1], [-71, 11], [-66, 12], [-53, 9],
    [-21, -13], [-17, -15], [-13, -13],
    [19, 14], [23, 13],
  ];

  for (let i = 0; i < 42; i++) {
    const cx = (rng() - 0.5) * 180;
    const cz = (rng() - 0.5) * 140;
    if (Math.hypot(cx + 60, cz) < 16) continue;
    if (getSeabedY(cx, cz) > -4.2) {
      clusterCenters.push([cx, cz]);
    }
  }

  for (const [cx, cz] of clusterCenters) {
    const baseY = getSeabedY(cx, cz);
    if (baseY < -5.0) continue;
    const count = 4 + Math.floor(rng() * 6);
    for (let j = 0; j < count; j++) {
      const ox = (rng() - 0.5) * 2.2;
      const oz = (rng() - 0.5) * 2.2;
      const sx = 0.38 + rng() * 0.62;
      const sy = 0.30 + rng() * 0.72;
      const sz = 0.38 + rng() * 0.62;
      const y = getSeabedY(cx + ox, cz + oz) + sy * 0.32;
      const col = palette[Math.floor(rng() * palette.length)];
      instances.push({ x: cx + ox, y, z: cz + oz, sx, sy, sz, rotY: rng() * Math.PI, col });
    }
  }

  const coralInst = new THREE.InstancedMesh(voxelBox, voxelMat, instances.length);
  const dummy = new THREE.Object3D();
  instances.forEach((it, idx) => {
    dummy.position.set(it.x, it.y, it.z);
    dummy.rotation.set(0, it.rotY, 0);
    dummy.scale.set(it.sx, it.sy, it.sz);
    dummy.updateMatrix();
    coralInst.setMatrixAt(idx, dummy.matrix);
    coralInst.setColorAt(idx, it.col);
  });
  coralInst.instanceMatrix.needsUpdate = true;
  if (coralInst.instanceColor) coralInst.instanceColor.needsUpdate = true;
  scene.add(coralInst);

  // Swimming voxel manta rays in shallow shoal
  function createMantaRay(scale = 1.0) {
    const group = new THREE.Group();
    const mMat = new THREE.MeshLambertMaterial({ color: 0x264b64, emissive: new THREE.Color(0x0b2234), emissiveIntensity: 0.4 });
    const wingMat = new THREE.MeshLambertMaterial({ color: 0x335e79, emissive: new THREE.Color(0x0e2a3e), emissiveIntensity: 0.4 });

    const body = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.20, 1.4), mMat);
    group.add(body);

    const leftWing = new THREE.Group();
    leftWing.position.set(-0.5, 0, 0);
    const lw1 = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.14, 1.15), wingMat);
    lw1.position.set(-0.4, 0, 0.05);
    const lw2 = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.10, 0.65), wingMat);
    lw2.position.set(-1.1, 0, 0.12);
    leftWing.add(lw1, lw2);
    group.add(leftWing);

    const rightWing = new THREE.Group();
    rightWing.position.set(0.5, 0, 0);
    const rw1 = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.14, 1.15), wingMat);
    rw1.position.set(0.4, 0, 0.05);
    const rw2 = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.10, 0.65), wingMat);
    rw2.position.set(1.1, 0, 0.12);
    rightWing.add(rw1, rw2);
    group.add(rightWing);

    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 1.75), mMat);
    tail.position.set(0, 0, 1.45);
    group.add(tail);

    group.scale.setScalar(scale);
    return { group, leftWing, rightWing };
  }

  const mantas = [
    { ...createMantaRay(1.2), cx: -69.5, cz: 5.0, rx: 2.2, rz: 1.6, speed: 0.26, phase: 0.3 },
    { ...createMantaRay(0.85), cx: -66.0, cz: 6.8, rx: 1.8, rz: 1.4, speed: 0.30, phase: 1.2 },
  ];
  mantas.forEach((m) => scene.add(m.group));

  return {
    mesh: seabedMesh,
    update(t) {
      uniforms.uTime.value = t;
      for (const m of mantas) {
        const ang = t * m.speed + m.phase;
        const x = m.cx + Math.cos(ang) * m.rx;
        const z = m.cz + Math.sin(ang) * m.rz;
        const dx = -Math.sin(ang) * m.rx;
        const dz = Math.cos(ang) * m.rz;
        const bedY = getSeabedY(x, z);
        m.group.position.set(x, bedY + 0.48, z);
        m.group.rotation.y = Math.atan2(-dx, -dz);
        const flap = Math.sin(t * 2.8 + m.phase) * 0.22;
        m.leftWing.rotation.z = -flap;
        m.rightWing.rotation.z = flap;
      }
    },
  };
}

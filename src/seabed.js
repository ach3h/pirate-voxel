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

      // Organic warped Voronoi caustics (curved soft light-webs like Ref 03, not rigid polygons)
      float voronoiCaustic(vec2 uv, float t) {
        // Gentle domain warp so cell edges bend smoothly like refracted sunlight
        uv += vec2(
          sin(uv.y * 1.35 + t * 0.6) * 0.28 + cos(uv.x * 0.9 - t * 0.4) * 0.18,
          cos(uv.x * 1.25 - t * 0.5) * 0.28 + sin(uv.y * 0.85 + t * 0.45) * 0.18
        );
        vec2 n = floor(uv);
        vec2 f = fract(uv);
        float md1 = 8.0;
        float md2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = hash22(n + g);
            o = 0.5 + 0.42 * sin(t * 0.85 + 6.2831 * o);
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
        return pow(smoothstep(0.24, 0.0, edge), 1.6);
      }

      void main() {
        float depth = max(0.0, -vWorldPos.y);
        // Bright sunlit turquoise-sand shallow floor matching Ref 03
        vec3 colSandLight = vec3(0.62, 0.91, 0.82); // sunlit sandy turquoise
        vec3 colSand      = vec3(0.32, 0.81, 0.78); // bright shallow cyan-green
        vec3 colMidBed    = vec3(0.09, 0.55, 0.68); // transitional teal
        vec3 colDeepBed   = vec3(0.03, 0.22, 0.46); // deep cobalt floor

        // Soft undulating sandbars
        float ripple = 0.5 + 0.5 * sin(vWorldPos.x * 0.36 + vWorldPos.z * 0.24 + sin(vWorldPos.z * 0.11) * 1.8);
        vec3 sandCol = mix(colSand, colSandLight, ripple * 0.52);

        float shallowT = smoothstep(1.5, 4.4, depth);
        float deepT = smoothstep(4.0, 9.2, depth);
        vec3 baseCol = mix(sandCol, colMidBed, shallowT);
        baseCol = mix(baseCol, colDeepBed, deepT);

        float ndl = clamp(dot(normalize(vNormal), uLightDir), 0.0, 1.0);
        baseCol *= (0.78 + 0.32 * ndl);

        // Dual-layer organic caustics
        vec2 cUv1 = vWorldPos.xz * 0.145 + vec2(uTime * 0.055, uTime * 0.035);
        vec2 cUv2 = vWorldPos.xz * 0.205 - vec2(uTime * 0.040, -uTime * 0.050);
        float c1 = voronoiCaustic(cUv1, uTime * 0.75);
        float c2 = voronoiCaustic(cUv2 + 4.1, uTime * 0.95);
        float caustic = clamp(c1 * 0.72 + c2 * 0.42, 0.0, 1.0);

        float causticFade = exp(-depth * 0.28);
        vec3 causticCol = vec3(0.72, 0.98, 0.96);
        baseCol += causticCol * caustic * causticFade * 0.52;

        gl_FragColor = vec4(baseCol, 1.0);
      }
    `,
  });

  const seabedMesh = new THREE.Mesh(geom, mat);
  seabedMesh.receiveShadow = true;
  scene.add(seabedMesh);

  // Subtle, natural underwater coral/kelp tufts & rocks (tinted to blend under turquoise water)
  const rng = mulberry32(4207);
  const voxelBox = new THREE.BoxGeometry(1, 1, 1);
  const voxelMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: new THREE.Color(0x134852), emissiveIntensity: 0.45 });

  const instances = [];
  const palette = [
    new THREE.Color(0x3b9d86), // underwater green coral
    new THREE.Color(0x52bd97), // sunlit kelp green
    new THREE.Color(0x2d8492), // teal reef
    new THREE.Color(0x6ec9ac), // pale coral sand rock
    new THREE.Color(0x4f9894), // sea rock
    new THREE.Color(0x7cc8b8), // light reef highlight
  ];

  // Sparser, well-composed clusters like Ref 03 (left/top-left/bottom-left) & Ref 08 (top-left/bottom-right)
  const clusterCenters = [
    // Ref 03 shallow shoal around (-60, 0)
    [-72, -10], [-65, -9], [-69, -4], [-55, -6],
    [-64, 1], [-71, 11], [-66, 12], [-53, 9],
    // Ref 08 upper-left reef around (-16, -14)
    [-21, -13], [-17, -15], [-13, -13],
    // Ref 08 lower-right shallow edge around (+20, +13)
    [19, 14], [23, 13],
  ];

  for (let i = 0; i < 42; i++) {
    const cx = (rng() - 0.5) * 180;
    const cz = (rng() - 0.5) * 140;
    // Keep away from the exact center of Ref 03 shoal so sand + mantas read cleanly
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

  // Swimming voxel manta rays in the shallow shoal (lower-left of Ref 03)
  function createMantaRay(scale = 1.0) {
    const group = new THREE.Group();
    const mMat = new THREE.MeshLambertMaterial({ color: 0x264b64, emissive: 0x0b2234, emissiveIntensity: 0.4 });
    const wingMat = new THREE.MeshLambertMaterial({ color: 0x335e79, emissive: 0x0e2a3e, emissiveIntensity: 0.4 });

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

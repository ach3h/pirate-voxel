import * as THREE from "three";
import { buildWaveGLSL, GLSL_SEABED_DEPTH, evalGerstnerDisplaced, sampleWaveAtWorld } from "./waves.js";

export function createSea(scene) {
  const size = 180;
  const segs = 200;
  const gridStep = size / segs;

  const geom = new THREE.PlaneGeometry(size, size, segs, segs);
  geom.rotateX(-Math.PI / 2);

  const uniforms = {
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(-0.55, 0.78, -0.30).normalize() },
    uSunColor: { value: new THREE.Color(0xe6fcff) },
  };

  const waveGLSL = buildWaveGLSL();

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      uniform float uTime;
      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vWaveY;
      varying float vSwellY;
      varying float vCrest;
      varying float vFrontSlope;

      ${waveGLSL}

      void main() {
        vec4 baseWorld = modelMatrix * vec4(position, 1.0);
        WaveSample ws = evalGerstnerDisplaced(baseWorld.xz, uTime);
        vec3 displaced = baseWorld.xyz + ws.disp;

        vWorldPos = displaced;
        vNormal = ws.normal;
        vWaveY = displaced.y;
        vSwellY = ws.swellY;
        vCrest = ws.crest;
        vFrontSlope = ws.frontSlope;

        gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uLightDir;
      uniform vec3 uSunColor;

      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vWaveY;
      varying float vSwellY;
      varying float vCrest;
      varying float vFrontSlope;

      ${GLSL_SEABED_DEPTH}

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          v += a * vnoise(p);
          p = rot * p * 2.05 + vec2(13.1, 7.7);
          a *= 0.5;
        }
        return v;
      }

      vec2 hash22(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return fract(sin(p) * 43758.5453);
      }

      float foamWeb(vec2 uv, float t) {
        uv += vec2(sin(uv.y * 1.4 + t * 0.5) * 0.25, cos(uv.x * 1.3 - t * 0.5) * 0.25);
        vec2 n = floor(uv);
        vec2 f = fract(uv);
        float md1 = 8.0;
        float md2 = 8.0;
        for (int j = -1; j <= 1; j++) {
          for (int i = -1; i <= 1; i++) {
            vec2 g = vec2(float(i), float(j));
            vec2 o = hash22(n + g);
            o = 0.5 + 0.4 * sin(t * 0.7 + 6.2831 * o);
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
        return pow(smoothstep(0.18, 0.0, sqrt(md2) - sqrt(md1)), 1.5);
      }

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);

        float bedY = getSeabedY(vWorldPos.xz);
        float waterDepth = max(0.2, vWaveY - bedY);

        // Vivid tropical turquoise -> rich cobalt blue palette (Ref 03 & Ref 08)
        vec3 colShallowHi = vec3(0.24, 0.82, 0.85); // bright turquoise
        vec3 colShallow   = vec3(0.12, 0.71, 0.80); // clear cyan-teal
        vec3 colMid       = vec3(0.08, 0.52, 0.72); // ocean teal-blue
        vec3 colDeep      = vec3(0.05, 0.39, 0.68); // cobalt blue
        vec3 colDeepDark  = vec3(0.03, 0.25, 0.52); // steep front shadow
        vec3 colAbyss     = vec3(0.02, 0.18, 0.42); // deep wave trough

        float d1 = smoothstep(1.4, 4.4, waterDepth);
        float d2 = smoothstep(3.8, 8.2, waterDepth);
        vec3 waterCol = mix(colShallowHi, colShallow, smoothstep(1.3, 2.8, waterDepth));
        waterCol = mix(waterCol, colMid, d1);
        waterCol = mix(waterCol, colDeep, d2);

        // Irregular organic surface color mottling (no flat fills)
        float patchNoise = fbm(vWorldPos.xz * 0.065 + vec2(uTime * 0.05, -uTime * 0.03));
        waterCol = mix(waterCol * 0.88, waterCol * 1.12, patchNoise);

        // Steep front face & deep wave trough shading (signature look of Ref 08)
        float ndl = clamp(dot(N, uLightDir), 0.0, 1.0);
        float frontShadow = smoothstep(-0.05, 0.85, vFrontSlope);
        float troughDark = smoothstep(0.6, -2.0, vSwellY);
        waterCol = mix(waterCol, colDeepDark, frontShadow * 0.68);
        waterCol = mix(waterCol, colAbyss, clamp(frontShadow * 0.58 + troughDark * 0.52, 0.0, 0.86));

        // Backlit turquoise subsurface glow on the upper wave wall
        float sss = smoothstep(1.0, 2.6, vSwellY) * smoothstep(0.5, -0.3, vFrontSlope);
        waterCol = mix(waterCol, vec3(0.18, 0.82, 0.88), sss * 0.36);

        waterCol *= (0.80 + 0.28 * ndl);

        // Subtle Fresnel sheen
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
        waterCol = mix(waterCol, vec3(0.38, 0.78, 0.92), fresnel * 0.24);

        // --- Focused tumbling crest foam (60-110px wide meandering band, matching Ref 08) ---
        vec2 foamUv = vWorldPos.xz * 0.26 - vec2(uTime * 0.42, uTime * 0.12);
        float nFoam = fbm(foamUv);
        float nFine = fbm(vWorldPos.xz * 0.65 - vec2(uTime * 0.6, uTime * 0.16));

        // Use primary wave crest (vCrest in [0..1.35]) so only the actual wave wall ridge foams
        float crestSignal = vCrest + (nFoam - 0.50) * 0.30;
        float coreFoam = smoothstep(1.16, 1.30, crestSignal);
        float edgeFoam = smoothstep(1.02, 1.22, crestSignal) * smoothstep(0.42, 0.74, nFine);

        // Delicate reticulated foam web trailing on the gentler back slope (Ref 08 left side)
        float backSlopeMask = smoothstep(0.15, -0.50, vFrontSlope) * smoothstep(0.55, 1.12, vCrest);
        float web = foamWeb(vWorldPos.xz * 0.34 - vec2(uTime * 0.22, uTime * 0.06), uTime);
        float backWebFoam = backSlopeMask * web * 0.28;

        // Elongated wind-driven foam streaks in the deep trough (Ref 08 center-right)
        vec2 streakUv = vec2(
          vWorldPos.x * 0.26 + vWorldPos.z * 0.07 - uTime * 0.12,
          vWorldPos.z * 0.055 - vWorldPos.x * 0.015 + uTime * 0.02
        );
        float sNoise = fbm(streakUv * vec2(2.2, 1.0));
        float streakMask = smoothstep(0.68, 0.85, sNoise) * (1.0 - coreFoam) * smoothstep(2.2, 5.0, waterDepth);
        float windStreaks = streakMask * 0.36;

        float totalFoam = clamp(coreFoam + edgeFoam * 0.65 + backWebFoam + windStreaks, 0.0, 1.0);

        vec3 colFoamWhite = vec3(0.92, 0.99, 1.00);
        vec3 colFoamEdge  = vec3(0.58, 0.90, 0.95);
        vec3 foamCol = mix(colFoamEdge, colFoamWhite, smoothstep(0.28, 0.84, totalFoam));
        vec3 finalCol = mix(waterCol, foamCol, totalFoam);

        // Tiny sun sparkles
        vec3 H = normalize(uLightDir + V);
        float spec = pow(max(dot(N, H), 0.0), 110.0);
        float glintNoise = hash21(floor(vWorldPos.xz * 1.1) + floor(uTime * 1.4));
        float sparkle = step(0.994, glintNoise) * smoothstep(0.10, 0.45, spec + 0.16);
        finalCol += uSunColor * (spec * 0.20 + sparkle * 0.65);

        // Clear translucent shallow water so sand, caustics, coral & manta rays shine through cleanly
        float depthAlpha = mix(0.32, 0.88, smoothstep(1.3, 7.2, waterDepth));
        float alpha = clamp(max(depthAlpha, max(totalFoam * 0.94, frontShadow * 0.78)), 0.30, 0.96);

        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 2;
  scene.add(mesh);

  return {
    mesh,
    gridStep,
    update(t, centerX, centerZ) {
      uniforms.uTime.value = t;
      mesh.position.x = Math.round(centerX / gridStep) * gridStep;
      mesh.position.z = Math.round(centerZ / gridStep) * gridStep;
    },
  };
}

export function runGpuJsWaveConsistencyTest(renderer, t = 12.345) {
  const N = 64;
  const points = [];
  for (let i = 0; i < N; i++) {
    const gx = (i % 8) - 3.5;
    const gz = Math.floor(i / 8) - 3.5;
    points.push([gx * 17.3 + 4.2, gz * 15.7 - 2.8]);
  }

  const sampleVecs = points.map(([x, z]) => new THREE.Vector2(x, z));
  const waveGLSL = buildWaveGLSL();

  const isWebGL2 = renderer.capabilities.isWebGL2;
  const hasFloatRT = isWebGL2 && renderer.extensions.has("EXT_color_buffer_float");

  let gpuDx, gpuDy, gpuDz, gpuSwellY;
  let encodingLabel = "";

  if (hasFloatRT) {
    encodingLabel = "RGBA32F (WebGL2 FloatType)";
    const rt = new THREE.WebGLRenderTarget(N, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.FloatType,
      depthBuffer: false,
      stencilBuffer: false,
    });

    const verifyScene = new THREE.Scene();
    const verifyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const verifyMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: t },
        uPoints: { value: sampleVecs },
      },
      vertexShader: `
        void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
      `,
      fragmentShader: `
        precision highp float;
        uniform float uTime;
        uniform vec2 uPoints[${N}];
        ${waveGLSL}
        void main() {
          int idx = int(floor(gl_FragCoord.x));
          vec2 p0 = vec2(0.0);
          for (int i = 0; i < ${N}; i++) {
            if (i == idx) p0 = uPoints[i];
          }
          WaveSample ws = evalGerstnerDisplaced(p0, uTime);
          gl_FragColor = vec4(ws.disp.x, ws.disp.y, ws.disp.z, ws.swellY);
        }
      `,
    });

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), verifyMat);
    verifyScene.add(quad);

    const prevTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    renderer.render(verifyScene, verifyCam);
    const buf = new Float32Array(N * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, N, 1, buf);
    renderer.setRenderTarget(prevTarget);

    rt.dispose();
    verifyMat.dispose();
    quad.geometry.dispose();

    gpuDx = new Float64Array(N);
    gpuDy = new Float64Array(N);
    gpuDz = new Float64Array(N);
    gpuSwellY = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      gpuDx[i] = buf[i * 4];
      gpuDy[i] = buf[i * 4 + 1];
      gpuDz[i] = buf[i * 4 + 2];
      gpuSwellY[i] = buf[i * 4 + 3];
    }
  } else {
    encodingLabel = "RGBA8-24bit fallback";
    const RANGE = 16.0;
    function runChannelPass(channelExpr) {
      const rt = new THREE.WebGLRenderTarget(N, 1, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false,
      });
      const verifyScene = new THREE.Scene();
      const verifyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const verifyMat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: t }, uPoints: { value: sampleVecs } },
        vertexShader: `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
        fragmentShader: `
          precision highp float;
          uniform float uTime;
          uniform vec2 uPoints[${N}];
          ${waveGLSL}
          vec4 encodeFloat24(float v) {
            float norm = clamp((v + ${RANGE.toFixed(1)}) / ${(RANGE * 2).toFixed(1)}, 0.0, 1.0);
            float scaled = norm * 16777215.0;
            float r = floor(scaled / 65536.0);
            float g = floor(mod(scaled, 65536.0) / 256.0);
            float b = floor(mod(scaled, 256.0));
            return vec4(r / 255.0, g / 255.0, b / 255.0, 1.0);
          }
          void main() {
            int idx = int(floor(gl_FragCoord.x));
            vec2 p0 = vec2(0.0);
            for (int i = 0; i < ${N}; i++) { if (i == idx) p0 = uPoints[i]; }
            WaveSample ws = evalGerstnerDisplaced(p0, uTime);
            gl_FragColor = encodeFloat24(${channelExpr});
          }
        `,
      });
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), verifyMat);
      verifyScene.add(quad);
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      renderer.render(verifyScene, verifyCam);
      const buf = new Uint8Array(N * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, N, 1, buf);
      renderer.setRenderTarget(prevTarget);
      rt.dispose(); verifyMat.dispose(); quad.geometry.dispose();
      const out = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const norm = (buf[i * 4] * 65536 + buf[i * 4 + 1] * 256 + buf[i * 4 + 2]) / 16777215.0;
        out[i] = norm * (RANGE * 2) - RANGE;
      }
      return out;
    }
    gpuDx = runChannelPass("ws.disp.x");
    gpuDy = runChannelPass("ws.disp.y");
    gpuDz = runChannelPass("ws.disp.z");
    gpuSwellY = runChannelPass("ws.swellY");
  }

  let maxErrY = 0;
  let maxErrSwellY = 0;
  let maxErrXZ = 0;
  let sumSqY = 0;
  let maxWorldInvertErr = 0;
  const samples = [];

  for (let i = 0; i < N; i++) {
    const [x0, z0] = points[i];
    const js = evalGerstnerDisplaced(x0, z0, t);

    const errY = Math.abs(gpuDy[i] - js.y);
    const errSwell = Math.abs(gpuSwellY[i] - js.swellY);
    const errXZ = Math.max(Math.abs(gpuDx[i] - js.dx), Math.abs(gpuDz[i] - js.dz));

    if (errY > maxErrY) maxErrY = errY;
    if (errSwell > maxErrSwellY) maxErrSwellY = errSwell;
    if (errXZ > maxErrXZ) maxErrXZ = errXZ;
    sumSqY += errY * errY;

    const inv = sampleWaveAtWorld(js.x, js.z, t);
    const invErr = Math.abs(inv.y - js.y);
    if (invErr > maxWorldInvertErr) maxWorldInvertErr = invErr;

    if (i < 6) {
      samples.push({
        x0: +x0.toFixed(2),
        z0: +z0.toFixed(2),
        jsY: +js.y.toFixed(6),
        gpuY: +gpuDy[i].toFixed(6),
        errY: +errY.toFixed(7),
        jsSwellY: +js.swellY.toFixed(6),
        gpuSwellY: +gpuSwellY[i].toFixed(6),
      });
    }
  }

  return {
    sampleCount: N,
    time: t,
    encoding: encodingLabel,
    hasFloatRT,
    maxErrY,
    rmsErrY: Math.sqrt(sumSqY / N),
    maxErrSwellY,
    maxErrXZ,
    maxWorldInvertErr,
    passed: maxErrY < 1e-3 && maxErrSwellY < 1e-3 && maxErrXZ < 1e-3 && maxWorldInvertErr < 1e-3,
    samples,
  };
}

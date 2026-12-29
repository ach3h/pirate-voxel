import * as THREE from "three";
import { buildWaveGLSL, GLSL_SEABED_DEPTH, WIND_DIR, evalGerstnerDisplaced, sampleWaveAtWorld } from "./waves.js";

export function createSea(scene) {
  const size = 190;
  const segs = 200;
  const gridStep = size / segs;

  const geom = new THREE.PlaneGeometry(size, size, segs, segs);
  geom.rotateX(-Math.PI / 2);

  const uniforms = {
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(-0.55, 0.78, -0.30).normalize() },
    uSunColor: { value: new THREE.Color(0xe6fcff) },
    uBoundaryDark: { value: 0.0 }, // Used in R2 for soft-boundary darkening/fog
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
      varying float vPrimaryTheta;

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
        vPrimaryTheta = ws.primaryTheta;

        gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uLightDir;
      uniform vec3 uSunColor;
      uniform float uBoundaryDark;

      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vWaveY;
      varying float vSwellY;
      varying float vCrest;
      varying float vFrontSlope;
      varying float vPrimaryTheta;

      ${GLSL_SEABED_DEPTH}

      // Primary wind/wave basis injected from waves.js
      const vec2 WIND_DIR = vec2(${Number(WIND_DIR.x).toPrecision(9)}, ${Number(WIND_DIR.z).toPrecision(9)});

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

      // 4x4 Bayer ordered dithering for crisp pixel-art brushstroke edges (no gaussian blur!)
      float bayer4(vec2 fragCoord) {
        vec2 p = mod(floor(fragCoord), 4.0);
        int x = int(p.x);
        int y = int(p.y);
        int idx = y * 4 + x;
        float m = 0.0;
        if (idx == 0) m = 0.0;   else if (idx == 1) m = 8.0;  else if (idx == 2) m = 2.0;  else if (idx == 3) m = 10.0;
        else if (idx == 4) m = 12.0; else if (idx == 5) m = 4.0; else if (idx == 6) m = 14.0; else if (idx == 7) m = 6.0;
        else if (idx == 8) m = 3.0;  else if (idx == 9) m = 11.0; else if (idx == 10) m = 1.0; else if (idx == 11) m = 9.0;
        else if (idx == 12) m = 15.0; else if (idx == 13) m = 7.0; else if (idx == 14) m = 13.0; else m = 5.0;
        return (m + 0.5) / 16.0;
      }

      void main() {
        vec3 N = normalize(vNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float dither = bayer4(gl_FragCoord.xy);

        float bedY = getSeabedY(vWorldPos.xz);
        float waterDepth = max(0.15, vWaveY - bedY);

        // R1.1 Palette: bright turquoise #7fe8d8 -> #3fd6d0 -> cobalt #1a5fb4 -> dark trough
        vec3 colShallowHi = vec3(0.498, 0.910, 0.847); // #7fe8d8
        vec3 colShallow   = vec3(0.247, 0.839, 0.816); // #3fd6d0
        vec3 colMid       = vec3(0.145, 0.625, 0.775); // transition teal-blue
        vec3 colDeep      = vec3(0.102, 0.373, 0.706); // #1a5fb4 cobalt blue
        vec3 colTrough    = vec3(0.032, 0.178, 0.425); // distinct dark trough band

        float d1 = smoothstep(1.6, 4.0, waterDepth);
        float d2 = smoothstep(3.6, 7.2, waterDepth);
        vec3 waterCol = mix(colShallowHi, colShallow, smoothstep(1.2, 2.6, waterDepth));
        waterCol = mix(waterCol, colMid, d1);
        waterCol = mix(waterCol, colDeep, d2);

        // Subtle organic mottling
        float patchNoise = fbm(vWorldPos.xz * 0.065 + vec2(uTime * 0.04, -uTime * 0.03));
        waterCol = mix(waterCol * 0.90, waterCol * 1.10, patchNoise);

        // Wrapped primary wave phase in [-PI, +PI], 0 = exact wave crest,
        // >0 = leading front face (direction of wave travel), <0 = trailing back slope
        float phase = mod(vPrimaryTheta + 3.14159265, 6.2831853) - 3.14159265;

        // --- Distinct dark trough band directly ahead of the wave wall (phase in [0.18 .. 1.45]) ---
        float troughBand = smoothstep(0.12, 0.42, phase) * smoothstep(1.65, 0.78, phase);
        float ndl = clamp(dot(N, uLightDir), 0.0, 1.0);
        waterCol = mix(waterCol, colTrough, troughBand * 0.78);

        // Subtle turquoise subsurface light on the upper back slope just behind crest
        float sss = smoothstep(-1.1, -0.15, phase) * smoothstep(0.12, -0.05, phase);
        waterCol = mix(waterCol, vec3(0.28, 0.88, 0.86), sss * 0.34);

        waterCol *= (0.82 + 0.25 * ndl);

        // Fresnel sheen
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
        waterCol = mix(waterCol, vec3(0.45, 0.85, 0.95), fresnel * 0.20);

        // --- Narrow crisp wave foam band (8-10% of wavelength = ~0.50-0.63 rad phase width) ---
        // Local coordinates aligned with wave travel (along = wind dir, perp = along ridge)
        vec2 perpDir = vec2(-WIND_DIR.y, WIND_DIR.x);
        float along = dot(vWorldPos.xz, WIND_DIR);
        float perp  = dot(vWorldPos.xz, perpDir);

        float nEdge = fbm(vec2(along * 0.24 - uTime * 0.5, perp * 0.28));
        float nStreak = fbm(vec2(along * 0.14 - uTime * 0.35, perp * 0.72)); // stretched along wave travel

        // Asymmetric foam profile:
        // Leading edge (phase > 0): sharp hard white edge around phase = +0.16..+0.24
        float jitterPhase = phase + (nEdge - 0.5) * 0.20;
        float frontCut = 1.0 - step(0.19, jitterPhase + (dither - 0.5) * 0.045);

        // Core narrow bright band: phase in [-0.30 .. +0.19] (~8% of 2*PI = 0.50 rad!)
        float coreBand = smoothstep(-0.34, -0.10, jitterPhase) * frontCut;
        float corePixel = step(0.42 + (dither - 0.5) * 0.30, coreBand + (nEdge - 0.45) * 0.35);

        // Bright hard leading-edge highlight rim (top of steep front slope)
        float leadHighlight = smoothstep(-0.04, 0.08, jitterPhase) * frontCut;

        // Trailing back-slope streaky breakup: phase in [-0.88 .. -0.22]
        float trailZone = smoothstep(-0.92, -0.26, phase) * (1.0 - smoothstep(-0.22, -0.02, phase));
        float trailSignal = trailZone * (0.28 + 0.92 * nStreak);
        float trailFoam = step(0.56 + (dither - 0.5) * 0.34, trailSignal) * 0.72;

        // --- Deep-water wind streaks between wave walls (<= 5% coverage, aligned with wind) ---
        vec2 windUv = vec2(along * 0.075 - uTime * 0.14, perp * 0.48);
        float wNoise = fbm(windUv);
        float deepMask = smoothstep(3.2, 5.2, waterDepth) * (1.0 - corePixel) * (1.0 - trailZone);
        // Very high threshold so coverage stays ~2-4% (<= 5%)
        float windStreak = step(0.735 + (dither - 0.5) * 0.06, wNoise) * deepMask * 0.58;

        float totalFoam = clamp(max(corePixel, max(trailFoam, windStreak)), 0.0, 1.0);

        vec3 colFoamBright = vec3(0.97, 1.00, 1.00); // hard leading-edge bright white
        vec3 colFoamMid    = vec3(0.84, 0.97, 0.98);
        vec3 colFoamTrail  = vec3(0.62, 0.92, 0.95);
        vec3 foamCol = mix(colFoamTrail, colFoamMid, corePixel);
        foamCol = mix(foamCol, colFoamBright, leadHighlight * corePixel);

        vec3 finalCol = mix(waterCol, foamCol, totalFoam);

        // Tiny crisp sun sparkles
        vec3 H = normalize(uLightDir + V);
        float spec = pow(max(dot(N, H), 0.0), 120.0);
        float glintNoise = hash21(floor(vWorldPos.xz * 1.1) + floor(uTime * 1.4));
        float sparkle = step(0.995, glintNoise) * smoothstep(0.08, 0.42, spec + 0.15);
        finalCol += uSunColor * (spec * 0.16 + sparkle * 0.65);

        // Boundary fog/darkening hook (0 in R1.1, driven in R2 near map edges)
        if (uBoundaryDark > 0.001) {
          finalCol = mix(finalCol, vec3(0.05, 0.14, 0.26), uBoundaryDark * 0.65);
        }

        // Steep depth-based transparency: nearly fully clear when waterDepth < 2.0 units
        float depthAlpha = mix(0.10, 0.90, smoothstep(1.85, 5.2, waterDepth));
        float alpha = clamp(max(depthAlpha, max(totalFoam * 0.96, troughBand * 0.86)), 0.10, 0.97);

        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 2;
  scene.add(mesh);

  return {
    mesh,
    uniforms,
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
      vertexShader: `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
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

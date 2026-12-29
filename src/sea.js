import * as THREE from "three";
import { createWaterUniforms, WATER_UNIFORM_GLSL } from "./waterArt.js";
import { buildWaveGLSL, GLSL_SEABED_DEPTH, WAVE_DIRECTION, waveDirectionAt, evalGerstnerDisplaced, sampleWaveAtWorld } from "./waves.js";

export function createSea(scene) {
  const size = 190;
  const segs = 112;
  const gridStep = size / segs;

  const geom = new THREE.PlaneGeometry(size, size, segs, segs);
  geom.rotateX(-Math.PI / 2);

  const uniforms = {
    ...createWaterUniforms(),
    uTime: { value: 0 },
    uWaveDir: { value: new THREE.Vector2(WAVE_DIRECTION.x, WAVE_DIRECTION.z) },
    uAmpScale: { value: 1.0 },
    uSpeedScale: { value: 1.0 },
    uAmbientDark: { value: 0.0 },
    uLightDir: { value: new THREE.Vector3(-0.55, 0.78, -0.30).normalize() },
    uSunColor: { value: new THREE.Color(0xe6fcff) },
    uBoundaryDark: { value: 0.0 },
    uShoreMap: { value: null },
    uShoreBounds: { value: new THREE.Vector4(-176, -176, 352, 0) },
  };

  const waveGLSL = buildWaveGLSL();

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexShader: `
      uniform float uTime;
      uniform float uAmpScale;
      uniform float uSpeedScale;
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
        WaveSample ws = evalGerstnerDisplaced(baseWorld.xz, uTime, uAmpScale, uSpeedScale);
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
      uniform float uAmpScale;
      uniform float uAmbientDark;
      uniform vec3 uLightDir;
      uniform vec3 uSunColor;
      uniform float uBoundaryDark;
      uniform sampler2D uShoreMap;
      uniform vec4 uShoreBounds;
      ${WATER_UNIFORM_GLSL}

      varying vec3 vWorldPos;
      varying vec3 vNormal;
      varying float vWaveY;
      varying float vSwellY;
      varying float vCrest;
      varying float vFrontSlope;
      varying float vPrimaryTheta;

      ${GLSL_SEABED_DEPTH}

      uniform vec2 uWaveDir;
      #define WIND_DIR uWaveDir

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

      float bayer4(vec2 fragCoord) {
        vec2 p = mod(floor(fragCoord), 4.0);
        int idx = int(p.y) * 4 + int(p.x);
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

        // Clear turquoise shallow (slightly desaturated for Ref 03 clarity) -> cobalt deep #1a5fb4
        vec3 colShallowHi = vec3(0.45, 0.85, 0.81);
        vec3 colShallow   = vec3(0.24, 0.77, 0.77);
        vec3 colMid       = vec3(0.14, 0.59, 0.74);
        vec3 colDeep      = vec3(0.102, 0.373, 0.706); // #1a5fb4
        vec3 colTrough    = vec3(0.032, 0.178, 0.425);

        float shoreD = 8.0;
        float shoreLand = 0.0;
        float shoreKind = 0.0;
        if (uShoreBounds.w > 0.5) {
          vec2 shorePos = (floor(vWorldPos.xz / 0.16) + 0.5) * 0.16;
          vec2 shoreUv = (shorePos - uShoreBounds.xy) / uShoreBounds.z;
          if (shoreUv.x >= 0.0 && shoreUv.y >= 0.0 && shoreUv.x <= 1.0 && shoreUv.y <= 1.0) {
            vec4 shore = texture2D(uShoreMap, shoreUv);
            shoreD = shore.r * 8.0;
            shoreLand = shore.g;
            shoreKind = shore.b;
          }
        }
        bool isSandbar = shoreKind > 0.75;
        float shoreInfluence = 1.0 - smoothstep(isSandbar ? 2.8 : 4.0, isSandbar ? 4.3 : 7.0, shoreD);

        float d1 = smoothstep(1.6, 4.0, waterDepth);
        float d2 = smoothstep(3.6, 7.2, waterDepth);
        vec3 waterCol = mix(colShallowHi, colShallow, smoothstep(1.2, 2.6, waterDepth));
        waterCol = mix(waterCol, colMid, d1);
        waterCol = mix(waterCol, colDeep, d2);
        float depthU = 0.5 + 0.5 * cos(6.283185307 * (uTime - 8.0) / 20.0);
        float depthBig = depthU * depthU * depthU;
        float paletteDepth = max(0.15, waterDepth - depthBig * 0.75 * vWaveY);
        float depth01 = clamp((paletteDepth - 1.25) / (9.0 - 1.25), 0.0, 1.0);
        float shoreDepth = 0.72 * smoothstep(0.0, isSandbar ? 4.0 : 5.5, shoreD);
        depth01 = mix(depth01, min(depth01, shoreDepth), shoreInfluence);
        float shallowDepth = 1.25 + shoreDepth * (9.0 - 1.25);
        float colorDepth = mix(paletteDepth, min(paletteDepth, shallowDepth), shoreInfluence);
        d1 = smoothstep(1.6, 4.0, colorDepth);
        d2 = smoothstep(3.6, 7.2, colorDepth);
        waterCol = mix(colShallowHi, colShallow, smoothstep(1.2, 2.6, colorDepth));
        waterCol = mix(waterCol, colMid, d1);
        waterCol = mix(waterCol, colDeep, d2);
        if (uWaterLutEnabled > 0.5) {
          waterCol = texture2D(uWaterLut, vec2((depth01 * 255.0 + 0.5) / 256.0, 0.5)).rgb;
          colTrough = texture2D(uWaterLut, vec2(255.5 / 256.0, 0.5)).rgb * 0.72;
        }

        float patchNoise = fbm(vWorldPos.xz * 0.065 + vec2(uTime * 0.04, -uTime * 0.03));
        waterCol = mix(waterCol * 0.90, waterCol * 1.10, patchNoise);

        float phase = mod(vPrimaryTheta + 3.14159265, 6.2831853) - 3.14159265;

        // Distinct dark trough band directly ahead of wave wall
        float swellU = 0.5 + 0.5 * cos(6.283185307 * (uTime - 8.0) / 20.0);
        float swellBig = swellU * swellU * swellU;
        float wallHeightRatio = clamp((0.72 + 1.68 * swellBig) * uAmpScale / 3.72, 0.0, 1.0);
        float wallWidth = 0.80 + 1.90 * wallHeightRatio;
        float slopeWidth = wallWidth * 0.36;
        float ndl = clamp(dot(N, uLightDir), 0.0, 1.0);
        float nightWater = smoothstep(0.08, 0.35, uAmbientDark);
        float leadingFace = smoothstep(0.02, 0.12, phase) * (1.0 - smoothstep(slopeWidth, slopeWidth + 0.12, phase));
        float troughBand = leadingFace;

        vec2 perpDir = vec2(-WIND_DIR.y, WIND_DIR.x);
        float along = dot(vWorldPos.xz, WIND_DIR);
        float perp  = dot(vWorldPos.xz, perpDir);
        float nJagLow  = vnoise(vec2(perp * 0.22, along * 0.18 - uTime * 0.35));
        float nJagHigh = vnoise(vec2(perp * 0.85, along * 0.45 - uTime * 0.6));
        float frontJitter = (nJagLow - 0.5) * 0.14 + (nJagHigh - 0.5) * 0.07;

        float crestFront = 0.10 + frontJitter;
        float wallFront = crestFront + slopeWidth * (0.94 + 0.12 * patchNoise);
        float wallBack = crestFront - wallWidth + slopeWidth;
        // Normalized position across the wall: 0 = back, 1 = bottom of the front slope.
        float wu = (phase - wallBack) / max(0.1, wallFront - wallBack);
        float wallMask = smoothstep(-0.06, 0.05, wu) * (1.0 - smoothstep(0.98, 1.04, wu));

        vec3 bodyNight = vec3(0.035, 0.205, 0.245);
        vec3 bodyDay = vec3(0.075, 0.43, 0.53);
        vec3 bodyCol = mix(bodyDay, bodyNight, nightWater);
        bodyCol *= 0.88 + 0.24 * patchNoise;
        vec3 backCol = bodyCol + mix(vec3(0.025, 0.09, 0.09), vec3(0.015, 0.055, 0.055), nightWater);
        bodyCol = mix(bodyCol, backCol, 1.0 - smoothstep(0.25, 0.64, wu));

        float shoreKeep = 1.0 - shoreInfluence * 0.65;
        waterCol = mix(waterCol, bodyCol, wallMask * mix(0.45, 0.92, smoothstep(0.05, 0.65, wallHeightRatio)) * shoreKeep);

        // Front slope: shaded face, darker toward its base, with a bright edge below the crest foam.
        float su = (phase - crestFront) / max(0.1, wallFront - crestFront);
        float slopeMask = step(0.0, su) * (1.0 - step(1.0, su));
        vec3 slopeCol = mix(
          mix(vec3(0.055, 0.31, 0.43), vec3(0.035, 0.205, 0.265), nightWater),
          mix(vec3(0.025, 0.19, 0.33), vec3(0.018, 0.085, 0.135), nightWater),
          smoothstep(0.0, 1.0, su));
        // Faint descending contours give the front face a visible slope.
        float slopeCoord = su * 3.0 + (patchNoise - 0.5) * 0.28;
        float slopeLine = 1.0 - smoothstep(0.025, 0.065, abs(fract(slopeCoord) - 0.5));
        slopeCol += mix(vec3(0.015, 0.05, 0.055), vec3(0.010, 0.038, 0.047), nightWater)
                  * slopeLine * (0.45 + 0.55 * nJagLow) * (1.0 - clamp(su, 0.0, 1.0) * 0.6);
        waterCol = mix(waterCol, slopeCol, slopeMask * shoreKeep);

        float shadowWidth = max(0.09, wallWidth * 0.075);
        float baseShadow = step(wallFront, phase) * (1.0 - smoothstep(wallFront + shadowWidth * 0.55, wallFront + shadowWidth, phase + (dither - 0.5) * 0.025));
        vec3 shadowCol = mix(vec3(0.015, 0.12, 0.25), vec3(0.008, 0.035, 0.075), nightWater);
        waterCol = mix(waterCol, shadowCol, baseShadow * 0.94 * shoreKeep);

        float rimWidth = max(0.035, wallWidth * 0.035);
        float rim = step(crestFront, phase) * (1.0 - step(crestFront + rimWidth, phase));
        vec3 rimCol = mix(vec3(0.38, 0.82, 0.82), vec3(0.22, 0.57, 0.62), nightWater);
        waterCol = mix(waterCol, rimCol, rim * 0.9 * shoreKeep);

        if (uWaterLutEnabled > 0.5) waterCol *= (0.96 + 0.06 * ndl);
        else waterCol *= (0.86 + 0.18 * ndl);

        vec2 seaC1 = vWorldPos.xz * 0.045 + vec2(uTime * 0.008, uTime * 0.005);
        vec2 seaC2 = vWorldPos.xz * 0.061 - vec2(uTime * 0.007, -uTime * 0.009);
        if (uCausticsEnabled > 0.5) {
          float a = texture2D(uCaustics, seaC1).r;
          float b = texture2D(uCaustics, seaC2).r;
          float surfaceCaustic = pow(clamp(a * b, 0.0, 1.0), 2.0);
          float shallow = 1.0 - smoothstep(1.7, 2.7, waterDepth);
          waterCol += uCausticTint * surfaceCaustic * (0.16 + 0.06 * shoreInfluence) * mix(0.35, 1.0, max(shallow, shoreInfluence)) * (1.0 - depth01);
        }

        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
        vec3 fresnelCol = uWaterLutEnabled > 0.5 ? uFoamEdge : vec3(0.45, 0.83, 0.93);
        waterCol = mix(waterCol, fresnelCol, fresnel * 0.18);

        // Solid foam only on the crest; the rest of the wall carries broken foam streaks.
        float crestShare = 0.25;
        float crestWidth = wallWidth * crestShare;
        float crestBack = crestFront - crestWidth;
        float crestPos = (crestFront - phase) / max(0.1, crestWidth);
        float nSwirl = vnoise(vec2(perp * 0.30 + 1.7, phase * 3.0 - uTime * 0.45));

        // Break the rear part of the crest into lacy foam, keeping its leading lip solid.
        float crestArea = step(crestBack, phase) * (1.0 - step(crestFront, phase));
        float lipShare = 0.22 + 0.14 * nJagLow;
        float corePixel = crestArea * (1.0 - step(lipShare, crestPos));

        float streakNoise = vnoise(vec2(perp * 0.12 + phase * 1.3, phase * 1.6 - uTime * 0.18));
        float streakNoise2 = vnoise(vec2(perp * 0.20 - 2.0, phase * 3.2));
        float streakCoord = wu * 8.0 + streakNoise * 1.35 + perp * 0.018 + sin(perp * 0.11 + uTime * 0.3) * 0.22;
        float streakDist = abs(fract(streakCoord) - 0.5);
        float streak = 1.0 - smoothstep(0.045, 0.085, streakDist);
        float streakMask = step(0.04, wu) * (1.0 - step(crestBack, phase));
        float streakBreak = smoothstep(0.43, 0.54, streakNoise2);
        float trailFoam = streak * streakMask * streakBreak * (0.72 - 0.30 * (1.0 - clamp(wu / 0.65, 0.0, 1.0)));

        // A few short diagonal streaks on the upper front slope.
        float frontStreakCoord = su * 4.0 - perp * 0.045 + streakNoise * 0.9;
        float frontStreak = (1.0 - smoothstep(0.035, 0.07, abs(fract(frontStreakCoord) - 0.5)))
          * slopeMask * smoothstep(0.08, 0.16, su) * (1.0 - smoothstep(0.35, 0.75, su))
          * smoothstep(0.55, 0.68, streakNoise2) * 0.48;

        // Deep-water wind streaks
        vec2 windUv = vec2(along * 0.075 - uTime * 0.14, perp * 0.48);
        float wNoise = vnoise(windUv);
        float deepMask = smoothstep(3.2, 5.2, waterDepth) * (1.0 - wallMask);
        float windStreak = step(0.79, wNoise) * deepMask * 0.22;

        float totalFoam = clamp(max(corePixel, max(trailFoam, max(frontStreak, windStreak))), 0.0, 1.0);
        float darkMottle = step(0.72, nSwirl) * corePixel;
        float leadHighlight = 1.0 - step(0.22, crestPos);

        vec3 colFoamBright = vec3(0.97, 1.00, 1.00);
        vec3 colFoamMid    = vec3(0.84, 0.96, 0.97);
        vec3 colFoamDark   = vec3(0.46, 0.79, 0.88); // tumbling dark cyan-blue pocket inside foam
        vec3 colFoamTrail  = vec3(0.60, 0.90, 0.94);

        if (uWaterLutEnabled > 0.5) {
          colFoamBright = uFoam;
          colFoamMid = mix(uFoam, uFoamMid, 0.55);
          colFoamDark = uFoamEdge;
          colFoamTrail = uFoamMid;
        }
        vec3 foamCol = mix(colFoamTrail, colFoamMid, corePixel);
        foamCol = mix(foamCol, colFoamDark, darkMottle * 0.72);
        foamCol = mix(foamCol, colFoamBright, leadHighlight * corePixel);

        vec3 finalCol = mix(waterCol, foamCol, totalFoam);

        // Tiny sun sparkles
        vec3 H = normalize(uLightDir + V);
        float spec = pow(max(dot(N, H), 0.0), 120.0);
        float glintNoise = hash21(floor(vWorldPos.xz * 1.1) + floor(uTime * 1.4));
        float sparkle = step(0.995, glintNoise) * smoothstep(0.08, 0.42, spec + 0.15);
        finalCol += uSunColor * (spec * 0.16 + sparkle * 0.62) * (uWaterLutEnabled > 0.5 ? 1.0 - uAmbientDark * 1.4 : 1.0);

        // Weather darkening (rain/storm)
        if (uWaterLutEnabled < 0.5) finalCol *= (1.0 - uAmbientDark * 0.55);

        float shoreFoam = 0.0;
        float shoreLine = 0.0;
        if (shoreD < 2.5 && shoreLand < 0.5) {
          vec2 sp = (floor(vWorldPos.xz / 0.32) + 0.5) * 0.32;
          float noiseS = vnoise(sp * 0.72 + vec2(uTime * 0.08, -uTime * 0.06));
          float widthS = (shoreKind > 0.25 && shoreKind < 0.75) ? 1.2 : 1.0;
          float innerWidth = (0.22 + 0.10 * noiseS + 0.06 * sin(uTime * 1.4)) * widthS;
          float inner = 1.0 - smoothstep(innerWidth * 0.75, innerWidth, shoreD);
          float cycle = fract(uTime / 3.5);
          float centerS = mix(1.6, 0.35, cycle);
          float band = (0.20 + 0.02 * noiseS) * widthS;
          float outer = 1.0 - smoothstep(band * 0.35, band, abs(shoreD - centerS));
          outer *= sin(cycle * 3.14159265) * smoothstep(0.35, 0.65, shoreD);
          float breakup = smoothstep(0.36, 0.46, noiseS);
          shoreFoam = max(inner * (0.65 + 0.20 * noiseS), outer * (0.25 + 0.25 * noiseS)) * breakup;
          shoreFoam *= (1.0 - smoothstep(0.25, 0.5, shoreLand));
          vec3 shoreFoamCol = uAmbientDark > 0.39 ? vec3(0.769, 0.863, 0.918)
                            : uAmbientDark > 0.1 ? vec3(0.722, 0.824, 0.886)
                            : vec3(0.949, 0.996, 1.0);
          shoreFoam *= uAmbientDark > 0.1 ? 0.72 : 1.0;
          finalCol = mix(finalCol, shoreFoamCol, shoreFoam);
        }

        // Bright, thin foam line within distance 0 to 1 of the shore map, broken up by noise.
        if (shoreD >= 0.0 && shoreD <= 1.0 && shoreLand < 0.5) {
          vec2 lp = (floor(vWorldPos.xz / 0.16) + 0.5) * 0.16;
          float gapNoise = vnoise(lp * 0.85 + vec2(uTime * 0.10, -uTime * 0.07));
          float lineCenter = 0.62 + 0.08 * sin(uTime * 1.4 + gapNoise * 3.0);
          float lineMask = 1.0 - step(0.20, abs(shoreD - lineCenter));
          shoreLine = lineMask * step(0.36, gapNoise);
          finalCol = mix(finalCol, vec3(222.0, 249.0, 255.0) / 255.0, shoreLine);
        }

        // Soft boundary fog/darkening
        if (uBoundaryDark > 0.001) {
          finalCol = mix(finalCol, vec3(0.05, 0.14, 0.26), uBoundaryDark * 0.65);
        }

        float depthAlpha = mix(0.10, 0.90, smoothstep(1.85, 5.2, waterDepth));
        float shoreAlpha = mix(0.65, 0.94, smoothstep(0.0, isSandbar ? 4.0 : 5.5, shoreD));
        depthAlpha = mix(depthAlpha, shoreAlpha, shoreInfluence);
        float wallOpacity = smoothstep(2.0, 7.0, vSwellY) * mix(0.98, 0.76, wallMask * (1.0 - slopeMask));
        float alpha = clamp(max(max(max(depthAlpha, wallOpacity), shoreFoam * 0.95), max(totalFoam * 0.96, troughBand * 0.86 * (1.0 - shoreInfluence))), 0.10, 0.97);

        alpha = mix(alpha, 1.0, shoreLine);
        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  const fitRay = new THREE.Vector3();
  const fitPoint = new THREE.Vector3();
  mesh.renderOrder = 2;
  scene.add(mesh);

  return {
    mesh,
    uniforms,
    gridStep,
    update(t, centerX, centerZ) {
      uniforms.uTime.value = t;
      const dir = waveDirectionAt(t);
      uniforms.uWaveDir.value.set(dir.x, dir.z);
      mesh.position.x = Math.round(centerX / gridStep) * gridStep;
      mesh.position.z = Math.round(centerZ / gridStep) * gridStep;
    },
    fitToCamera(camera) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      let valid = true;
      for (let i = 0; i < 4; i++) {
        fitPoint.set(i === 0 || i === 3 ? -1 : 1, i < 2 ? -1 : 1, 0.5).unproject(camera);
        fitRay.copy(fitPoint).sub(camera.position).normalize();
        // Include both troughs and crests, which shift the visible surface.
        for (const y of [-12, 20]) {
          const d = (y - camera.position.y) / fitRay.y;
          if (!(d > 0)) { valid = false; continue; }
          const x = camera.position.x + fitRay.x * d;
          const z = camera.position.z + fitRay.z * d;
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
        }
      }
      if (!valid) {
        mesh.scale.set(1, 1, 1);
      } else {
        const w = Math.ceil((maxX - minX + 16) / 8) * 8;
        const h = Math.ceil((maxZ - minZ + 16) / 8) * 8;
        mesh.position.x = Math.round((minX + maxX) * 0.5 / 2) * 2;
        mesh.position.z = Math.round((minZ + maxZ) * 0.5 / 2) * 2;
        mesh.scale.set(w / size, 1, h / size);
      }
      mesh.updateMatrixWorld();
    },
  };
}

export function runGpuJsWaveConsistencyTest(renderer, t = 12.345, ampScale = 1.0, speedScale = 1.0) {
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
  let encodingLabel = hasFloatRT ? "RGBA32F (WebGL2 FloatType)" : "RGBA8-24bit fallback";

  const rt = new THREE.WebGLRenderTarget(N, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: hasFloatRT ? THREE.FloatType : THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  });

  const verifyScene = new THREE.Scene();
  const verifyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const verifyMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: t },
      uWaveDir: { value: new THREE.Vector2(waveDirectionAt(t).x, waveDirectionAt(t).z) },
      uAmpScale: { value: ampScale },
      uSpeedScale: { value: speedScale },
      uPoints: { value: sampleVecs },
    },
    vertexShader: `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `
      precision highp float;
      uniform float uTime;
      uniform float uAmpScale;
      uniform float uSpeedScale;
      uniform vec2 uPoints[${N}];
      ${waveGLSL}
      void main() {
        int idx = int(floor(gl_FragCoord.x));
        vec2 p0 = vec2(0.0);
        for (int i = 0; i < ${N}; i++) {
          if (i == idx) p0 = uPoints[i];
        }
        WaveSample ws = evalGerstnerDisplaced(p0, uTime, uAmpScale, uSpeedScale);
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

  let maxErrY = 0;
  let maxErrSwellY = 0;
  let maxErrXZ = 0;
  let sumSqY = 0;
  let maxWorldInvertErr = 0;

  for (let i = 0; i < N; i++) {
    const [x0, z0] = points[i];
    const js = evalGerstnerDisplaced(x0, z0, t, ampScale, speedScale);

    const errY = Math.abs(gpuDy[i] - js.y);
    const errSwell = Math.abs(gpuSwellY[i] - js.swellY);
    const errXZ = Math.max(Math.abs(gpuDx[i] - js.dx), Math.abs(gpuDz[i] - js.dz));

    if (errY > maxErrY) maxErrY = errY;
    if (errSwell > maxErrSwellY) maxErrSwellY = errSwell;
    if (errXZ > maxErrXZ) maxErrXZ = errXZ;
    sumSqY += errY * errY;

    const inv = sampleWaveAtWorld(js.x, js.z, t, 4, ampScale, speedScale);
    const invErr = Math.abs(inv.y - js.y);
    if (invErr > maxWorldInvertErr) maxWorldInvertErr = invErr;
  }

  return {
    sampleCount: N,
    time: t,
    ampScale,
    speedScale,
    encoding: encodingLabel,
    maxErrY,
    rmsErrY: Math.sqrt(sumSqY / N),
    maxErrSwellY,
    maxErrXZ,
    maxWorldInvertErr,
    passed: maxErrY < 1e-3 && maxErrSwellY < 1e-3 && maxErrXZ < 1e-3 && maxWorldInvertErr < 1e-3,
  };
}

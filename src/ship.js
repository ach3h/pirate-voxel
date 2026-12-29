import * as THREE from "three";
import { buildVoxelGeometry } from "./voxLoader.js";
import { sampleWaveAtWorld } from "./waves.js";

/**
 * Build a chunky voxel pirate ship placeholder (~9.2 Three units long, ~3.4 wide, ~8.2 tall).
 * Sized to occupy ~22-25% of screen height at 65 deg pitch & distance 54 (Appendix D #1).
 */
export function createPlaceholderVoxelShip(options = {}) {
  const {
    sailAccent = 0xc93832, // crimson stripe/emblem
    hullDark = 0x5c361c,
    hullMid = 0x8a542d,
    deckCol = 0xc79558,
    trimCol = 0xd9b15f,
    sailWhite = 0xf4ecdc,
    sailShade = 0xdcd0ba,
    mastCol = 0x4b2c17,
    flagCol = 0x1d1d24,
  } = options;

  const voxels = [];
  const add = (x, y, z, color) => voxels.push({ x, y, z, color });

  // Ship local axes: -Z = bow (front), +Z = stern (back), +Y = up, X = port/starboard
  // Voxel grid: Z from -16 (bow tip) to +14 (stern), X from -5 to +5, Y from 0 to 26
  for (let z = -16; z <= 14; z++) {
    // Tapered hull width profile
    let halfW;
    if (z < -13) halfW = 1;
    else if (z < -10) halfW = 2;
    else if (z < -6) halfW = 3;
    else if (z < -2) halfW = 4;
    else if (z <= 8) halfW = 5;
    else if (z <= 11) halfW = 4;
    else halfW = 3;

    const sternRaise = z >= 8 ? 2 : z >= 5 ? 1 : 0;
    const bowRaise = z <= -11 ? 1 : 0;
    const topY = 5 + sternRaise + bowRaise;

    for (let y = 0; y <= topY; y++) {
      const yShrink = y === 0 ? 2 : y === 1 ? 1 : 0;
      const w = Math.max(0, halfW - yShrink);
      for (let x = -w; x <= w; x++) {
        const isEdge = Math.abs(x) === w || z === 14 || z <= -14;
        if (y < 4) {
          // Solid lower hull
          if (isEdge || y === 0) {
            add(x, y, z, y <= 1 ? hullDark : hullMid);
          }
        } else if (y === 4) {
          // Main deck
          add(x, y, z, isEdge ? hullMid : deckCol);
        } else {
          // Bulwarks / stern castle
          if (isEdge) {
            add(x, y, z, y === topY ? trimCol : hullMid);
          } else if (z >= 8 && y === topY - 1) {
            add(x, y, z, deckCol);
          }
        }
      }
    }
  }

  // Bowsprit pointing forward (-Z)
  for (let i = 1; i <= 5; i++) {
    add(0, 5 + Math.floor(i * 0.5), -16 - i, mastCol);
  }

  // Stern lantern glow cube
  add(0, 9, 14, 0xffe296);

  // Two masts (foremast at z=-6, mainmast at z=+2) with billowing red-and-white sails
  function addMastAndSails(mz, mastHeight, sailHalfW, lowerSailY, upperSailY) {
    for (let y = 5; y <= mastHeight; y++) {
      add(0, y, mz, mastCol);
    }
    // Lower yardarm & billowing sail
    for (let x = -sailHalfW; x <= sailHalfW; x++) {
      add(x, lowerSailY + 4, mz, mastCol);
      for (let sy = 0; sy <= 4; sy++) {
        const billow = (sy >= 1 && sy <= 3) ? -2 : -1;
        const isRedStripe = sy === 2 || (Math.abs(x) <= 1 && sy === 1);
        const col = isRedStripe ? sailAccent : (Math.abs(x) === sailHalfW ? sailShade : sailWhite);
        add(x, lowerSailY + sy, mz + billow, col);
      }
    }
    // Upper topsail
    const topW = Math.max(2, sailHalfW - 1);
    for (let x = -topW; x <= topW; x++) {
      add(x, upperSailY + 3, mz, mastCol);
      for (let sy = 0; sy <= 3; sy++) {
        const billow = (sy === 1 || sy === 2) ? -2 : -1;
        const isRedStripe = sy === 1 && Math.abs(x) <= 1;
        const col = isRedStripe ? sailAccent : sailWhite;
        add(x, upperSailY + sy, mz + billow, col);
      }
    }
  }

  addMastAndSails(-6, 20, 4, 8, 14);
  addMastAndSails(2, 24, 5, 9, 16);

  // Pirate flag at top of mainmast
  for (let fx = 0; fx <= 3; fx++) {
    add(fx, 24, 2, flagCol);
    add(fx, 25, 2, fx === 1 ? sailAccent : flagCol);
  }

  const voxelSize = 0.27;
  const geom = buildVoxelGeometry(voxels, voxelSize, [0, 2.2, -1]);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const hullMesh = new THREE.Mesh(geom, mat);
  hullMesh.castShadow = true;

  const group = new THREE.Group();
  group.add(hullMesh);

  // Simple translucent waterline foam ring + V-wake trail behind stern (visual anchor in R1)
  const wakeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        // vUv.y = 0 at bow, 1 at far wake behind stern
        float x = (vUv.x - 0.5) * 2.0;
        float y = vUv.y;
        // V-shaped dual wake trails widening toward stern
        float spread = 0.20 + y * 0.62;
        float arm = exp(-pow((abs(x) - spread) * 5.2, 2.0));
        float centerFoam = exp(-x * x * 9.0) * smoothstep(0.65, 0.05, y) * 0.45;
        float ripple = 0.72 + 0.28 * sin(y * 28.0 - uTime * 9.0 + abs(x) * 8.0);
        float fade = smoothstep(1.0, 0.12, y) * smoothstep(0.0, 0.12, y);
        float alpha = clamp((arm * 0.72 + centerFoam) * ripple * fade, 0.0, 0.85);
        gl_FragColor = vec4(0.90, 0.99, 1.0, alpha);
      }
    `,
  });
  const wakeGeom = new THREE.PlaneGeometry(7.6, 15.0);
  wakeGeom.rotateX(-Math.PI / 2);
  const wakeMesh = new THREE.Mesh(wakeGeom, wakeMat);
  wakeMesh.position.set(0, 0.35, 8.4);
  wakeMesh.renderOrder = 3;
  group.add(wakeMesh);

  return {
    group,
    hullMesh,
    wakeMat,
    x: 0,
    z: 0,
    heading: 0, // radians; 0 = facing -Z (north / up on screen)
    /**
     * 4-point wave buoyancy sampling using JS sampleWaveAtWorld()
     * Produces realistic heave, pitch and roll matching the GPU sea mesh.
     */
    updateBuoyancy(t) {
      wakeMat.uniforms.uTime.value = t;

      const sinH = Math.sin(this.heading);
      const cosH = Math.cos(this.heading);
      const fwdX = -sinH;
      const fwdZ = -cosH;
      const rightX = cosH;
      const rightZ = -sinH;

      const halfLen = 3.4;
      const halfBeam = 1.4;

      const bow = sampleWaveAtWorld(this.x + fwdX * halfLen, this.z + fwdZ * halfLen, t);
      const stern = sampleWaveAtWorld(this.x - fwdX * halfLen, this.z - fwdZ * halfLen, t);
      const stbd = sampleWaveAtWorld(this.x + rightX * halfBeam, this.z + rightZ * halfBeam, t);
      const port = sampleWaveAtWorld(this.x - rightX * halfBeam, this.z - rightZ * halfBeam, t);
      const center = sampleWaveAtWorld(this.x, this.z, t);

      const avgY = (bow.y + stern.y + stbd.y + port.y + center.y * 2.0) / 6.0;
      const pitch = Math.atan2(bow.y - stern.y, halfLen * 2.0) * 0.85;
      const roll = Math.atan2(port.y - stbd.y, halfBeam * 2.0) * 0.85;

      group.position.set(this.x, avgY + 0.15, this.z);
      group.rotation.order = "YXZ";
      group.rotation.y = this.heading;
      group.rotation.x = pitch;
      group.rotation.z = roll;

      return { y: avgY, pitch, roll, centerWave: center };
    },
  };
}

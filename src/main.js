import * as THREE from "three";
import { createSeabed } from "./seabed.js";
import { createSea, runGpuJsWaveConsistencyTest } from "./sea.js";
import { createVoxelShip } from "./ship.js";
import { createIslands } from "./islands.js";
import { createPixelPipeline } from "./pixelPass.js";
import { WORLD_SCALE, WIND_DIR, PRIMARY_WAVE_ANGLE_DEG, sampleWaveAtWorld } from "./waves.js";
import { MAP_HALF, BOUNDARY_CFG } from "./balance.js";

// --- Renderer ---
const canvas = document.getElementById("game-canvas");
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: "high-performance",
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(1);
renderer.setClearColor(0x14539c, 1);

const scene = new THREE.Scene();
// Soft distance fog (intensified when ship enters soft boundary zone)
const baseFogColor = new THREE.Color(0x14539c);
const warnFogColor = new THREE.Color(0x071a33);
scene.fog = new THREE.FogExp2(0x14539c, 0.0012);

// --- Lighting ---
const sunLight = new THREE.DirectionalLight(0xfff8ec, 1.38);
sunLight.position.set(-40, 62, -24);
scene.add(sunLight);

const hemiLight = new THREE.HemisphereLight(0xc2f2fa, 0x2c6e85, 0.88);
scene.add(hemiLight);

// --- Camera (Perspective, 65 deg pitch, FOV 35, smooth follow + velocity lookahead) ---
const camera = new THREE.PerspectiveCamera(35, 4 / 3, 1, 380);

const camState = {
  targetX: 0,
  targetZ: 0,
  pitchDeg: 65,
  distance: 54,
  fov: 35,
  followPlayer: true,
  lookAheadFactor: 0.28,
};

function updateCameraImmediate() {
  const pitchRad = THREE.MathUtils.degToRad(camState.pitchDeg);
  const dy = Math.sin(pitchRad) * camState.distance;
  const dz = Math.cos(pitchRad) * camState.distance;
  camera.fov = camState.fov;
  camera.position.set(camState.targetX, dy, camState.targetZ + dz);
  camera.lookAt(camState.targetX, 0, camState.targetZ);
  camera.updateProjectionMatrix();
}

// --- World Objects ---
const seabed = createSeabed(scene);
const sea = createSea(scene);
const islands = createIslands(scene);

// Player ship (loads real art ship_player.vox)
const playerShip = createVoxelShip(scene, {
  voxUrl: "./assets/vox/ships/ship_player.vox",
  voxelSize: 0.12,
  yPivotOffset: 8,
  enableWake: true,
  enableSplash: true,
});

// Second reference ship (loads ship_enemy_brig.vox, visible in Ref 08 preset)
const secondShip = createVoxelShip(scene, {
  voxUrl: "./assets/vox/ships/ship_enemy_brig.vox",
  voxelSize: 0.12,
  yPivotOffset: 7,
  enableWake: false,
  enableSplash: false,
  fallbackOptions: { sailAccent: 0xd94338, hullMid: 0x7d4c2a },
});
secondShip.group.visible = false;

// --- 1/3 Resolution Pixelation Pipeline ---
const pixelPass = createPixelPipeline(renderer, 3);

function handleResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  updateCameraImmediate();
  const { lowW, lowH } = pixelPass.resize(w, h);
  const el = document.getElementById("info-res");
  if (el) el.textContent = `${lowW}×${lowH} (1/${pixelPass.pixelScale})`;
}
window.addEventListener("resize", handleResize);

// --- Modes & Presets ---
let simTime = 0;
let paused = false;
let activeMode = "play"; // "play" | "shallow" | "megawave"

function applyPreset(name) {
  activeMode = name;
  if (name === "play") {
    camState.followPlayer = true;
    camState.pitchDeg = 65;
    camState.distance = 54;
    playerShip.x = -20;
    playerShip.z = 8;
    playerShip.vx = 0;
    playerShip.vz = -14;
    playerShip.heading = 0.25;
    playerShip.setSailLevel(1);
    playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 14, simTime);
    secondShip.group.visible = false;
    camState.targetX = playerShip.x;
    camState.targetZ = playerShip.z;
  } else if (name === "shallow") {
    camState.followPlayer = false;
    simTime = 0.0;
    camState.targetX = -60.0;
    camState.targetZ = 1.0;
    camState.pitchDeg = 65;
    camState.distance = 52;
    playerShip.x = -59.0;
    playerShip.z = 2.5;
    playerShip.vx = 0;
    playerShip.vz = -16;
    playerShip.heading = 0.08;
    playerShip.setSailLevel(1);
    playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 16, simTime);
    secondShip.group.visible = false;
  } else if (name === "megawave") {
    camState.followPlayer = false;
    simTime = 2.2;
    let bestX = -8;
    let bestY = -999;
    for (let x = -30; x <= 20; x += 0.5) {
      const s = sampleWaveAtWorld(x, 0, simTime);
      if (s.swellY > bestY) { bestY = s.swellY; bestX = x; }
    }
    camState.targetX = bestX + 12.0;
    camState.targetZ = 0.0;
    camState.pitchDeg = 65;
    camState.distance = 54;

    playerShip.x = bestX - 3.2;
    playerShip.z = -1.2;
    playerShip.vx = 0;
    playerShip.vz = -18;
    playerShip.heading = -0.18;
    playerShip.setSailLevel(2);
    playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 18, simTime);

    secondShip.group.visible = true;
    secondShip.x = bestX + 21.0;
    secondShip.z = 5.5;
    secondShip.heading = 0.14;
  }
  updateCameraImmediate();
  syncUiValues();
}

// --- Input: W/S sail gear, A/D rudder, 1/2/3 modes, Space pause, H toggle debug ---
const keys = new Set();
window.addEventListener("keydown", (e) => {
  if (!keys.has(e.code)) {
    if (e.code === "KeyW" || e.code === "ArrowUp") {
      playerShip.setSailLevel(playerShip.sailLevel + 1);
      syncUiValues();
    } else if (e.code === "KeyS" || e.code === "ArrowDown") {
      playerShip.setSailLevel(playerShip.sailLevel - 1);
      syncUiValues();
    } else if (e.key === "1") {
      applyPreset("shallow");
    } else if (e.key === "2") {
      applyPreset("megawave");
    } else if (e.key === "3") {
      applyPreset("play");
    } else if (e.code === "Space") {
      paused = !paused;
      syncUiValues();
    } else if (e.key.toLowerCase() === "h") {
      const hud = document.getElementById("r1-hud");
      if (hud) hud.classList.toggle("hidden");
    }
  }
  keys.add(e.code);
});
window.addEventListener("keyup", (e) => keys.delete(e.code));

// --- HUD Wiring ---
const SAIL_NAMES = ["停帆 (0)", "半帆 (1)", "满帆 (2)"];

function syncUiValues() {
  const pitchEl = document.getElementById("ctrl-pitch");
  const distEl = document.getElementById("ctrl-dist");
  const pitchVal = document.getElementById("val-pitch");
  const distVal = document.getElementById("val-dist");
  if (pitchEl) pitchEl.value = String(camState.pitchDeg);
  if (distEl) distEl.value = String(camState.distance);
  if (pitchVal) pitchVal.textContent = `${camState.pitchDeg}°`;
  if (distVal) distVal.textContent = `${camState.distance}`;
  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.preset === activeMode);
  });
  document.querySelectorAll("[data-scale]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.scale) === pixelPass.pixelScale);
  });
  const sailEl = document.getElementById("hud-sail");
  if (sailEl) sailEl.textContent = SAIL_NAMES[playerShip.sailLevel];
}

function updateLiveHud() {
  const sailEl = document.getElementById("hud-sail");
  const spdEl = document.getElementById("hud-speed");
  const windEl = document.getElementById("hud-wind");
  const surfEl = document.getElementById("hud-surf");
  const arrowEl = document.getElementById("wind-arrow");
  const warnEl = document.getElementById("boundary-warning");

  if (sailEl) sailEl.textContent = SAIL_NAMES[playerShip.sailLevel];
  if (spdEl) spdEl.textContent = `${Math.round(playerShip.speed / WORLD_SCALE)} px/s`;
  if (windEl) windEl.textContent = `${playerShip.windLabel} ×${playerShip.windFactor.toFixed(2)}`;
  if (surfEl) surfEl.textContent = playerShip.surfState;
  if (arrowEl) {
    // Rotate compass arrow to show wind direction on screen
    const deg = (Math.atan2(WIND_DIR.z, WIND_DIR.x) * 180) / Math.PI + 90;
    arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
  }
  if (warnEl) {
    warnEl.classList.toggle("visible", playerShip.boundaryWarning);
  }
}

document.querySelectorAll("[data-preset]").forEach((btn) => {
  btn.addEventListener("click", () => applyPreset(btn.dataset.preset));
});
document.querySelectorAll("[data-scale]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sc = Number(btn.dataset.scale);
    const { lowW, lowH } = pixelPass.setPixelScale(sc, window.innerWidth, window.innerHeight);
    const el = document.getElementById("info-res");
    if (el) el.textContent = `${lowW}×${lowH} (1/${sc})`;
    syncUiValues();
  });
});

const pitchInput = document.getElementById("ctrl-pitch");
if (pitchInput) {
  pitchInput.addEventListener("input", () => {
    camState.pitchDeg = Number(pitchInput.value);
    updateCameraImmediate();
    syncUiValues();
  });
}
const distInput = document.getElementById("ctrl-dist");
if (distInput) {
  distInput.addEventListener("input", () => {
    camState.distance = Number(distInput.value);
    updateCameraImmediate();
    syncUiValues();
  });
}

const verifyBtn = document.getElementById("btn-verify");
if (verifyBtn) {
  verifyBtn.addEventListener("click", () => {
    const res = runGpuJsWaveConsistencyTest(renderer, simTime || 12.345);
    const out = document.getElementById("verify-out");
    if (out) {
      out.textContent = `${res.passed ? "PASS" : "FAIL"} | maxErrY=${res.maxErrY.toExponential(2)} | invErr=${res.maxWorldInvertErr.toExponential(2)}`;
    }
  });
}

// --- Step & Render ---
function stepSimulation(dt, manualInput = null) {
  simTime += dt;
  const input = manualInput || {
    left: keys.has("KeyA") || keys.has("ArrowLeft"),
    right: keys.has("KeyD") || keys.has("ArrowRight"),
  };

  if (activeMode === "play") {
    playerShip.stepPhysics(dt, input, islands.obstacles, simTime);
    if (camState.followPlayer) {
      const desiredX = playerShip.x + playerShip.vx * camState.lookAheadFactor;
      const desiredZ = playerShip.z + playerShip.vz * camState.lookAheadFactor;
      const smooth = 1.0 - Math.exp(-5.5 * dt);
      camState.targetX += (desiredX - camState.targetX) * smooth;
      camState.targetZ += (desiredZ - camState.targetZ) * smooth;
    }
  } else {
    playerShip.updateBuoyancy(simTime);
    playerShip.wake?.rebuildGeometry(simTime);
    if (secondShip.group.visible) secondShip.updateBuoyancy(simTime);
  }

  // Soft boundary sea darkening & fog feedback
  const bi = playerShip.boundaryIntensity;
  sea.uniforms.uBoundaryDark.value = bi;
  scene.fog.density = 0.0012 + bi * 0.011;
  scene.fog.color.copy(baseFogColor).lerp(warnFogColor, bi * 0.85);
  renderer.setClearColor(scene.fog.color, 1);

  seabed.update(simTime);
  sea.update(simTime, camState.targetX, camState.targetZ);
  islands.update(simTime);
  updateCameraImmediate();
  updateLiveHud();
}

function renderFrame() {
  pixelPass.render(scene, camera);
}

let lastNow = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastNow) / 1000);
  lastNow = now;
  if (!paused) {
    stepSimulation(dt);
  }
  renderFrame();
}

// --- Automation & Verification Hooks ---
const api = {
  WORLD_SCALE,
  MAP_HALF,
  BOUNDARY_CFG,
  PRIMARY_WAVE_ANGLE_DEG,
  renderer,
  scene,
  camera,
  camState,
  pixelPass,
  playerShip,
  secondShip,
  islands,
  seabed,
  sea,
  applyPreset,
  setPaused(v) { paused = v; },
  setTime(t) { simTime = t; },
  setHudVisible(visible) {
    const hud = document.getElementById("r1-hud");
    if (hud) hud.classList.toggle("hidden", !visible);
  },
  setPlayHudVisible(visible) {
    const ph = document.getElementById("play-hud");
    if (ph) ph.classList.toggle("hidden", !visible);
  },
  setPixelScale(sc) {
    pixelPass.setPixelScale(sc, window.innerWidth, window.innerHeight);
    syncUiValues();
  },
  step(dt, manualInput = null) {
    stepSimulation(dt, manualInput);
  },
  renderNow() {
    seabed.update(simTime);
    sea.update(simTime, camState.targetX, camState.targetZ);
    islands.update(simTime);
    playerShip.updateBuoyancy(simTime);
    playerShip.wake?.rebuildGeometry(simTime);
    if (secondShip.group.visible) secondShip.updateBuoyancy(simTime);
    updateCameraImmediate();
    updateLiveHud();
    renderFrame();
  },
  async waitReady() {
    await Promise.all([
      playerShip.voxReadyPromise,
      secondShip.voxReadyPromise,
      seabed.voxReadyPromise,
    ]);
    return {
      playerVox: playerShip.voxLoaded,
      secondVox: secondShip.voxLoaded,
    };
  },
  runConsistencyTest(t = 12.345) {
    return runGpuJsWaveConsistencyTest(renderer, t);
  },
};

window.__R1__ = api;
window.__R2__ = api;

handleResize();
applyPreset("play");
renderFrame();
requestAnimationFrame(animate);

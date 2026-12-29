import * as THREE from "three";
import { createSeabed } from "./seabed.js";
import { createSea, runGpuJsWaveConsistencyTest } from "./sea.js";
import { createPlaceholderVoxelShip } from "./ship.js";
import { createPixelPipeline } from "./pixelPass.js";
import { WORLD_SCALE, sampleWaveAtWorld } from "./waves.js";

// --- Renderer ---
const canvas = document.getElementById("game-canvas");
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  powerPreference: "high-performance",
  preserveDrawingBuffer: true, // allows clean screenshot capture
});
renderer.setPixelRatio(1); // pixelation pass controls exact low-res target
renderer.setClearColor(0x0b5a99, 1);

const scene = new THREE.Scene();

// --- Lighting (top-left warm sunlight + sky/sea hemisphere fill) ---
const sunLight = new THREE.DirectionalLight(0xfff8ec, 1.35);
sunLight.position.set(-40, 62, -24);
scene.add(sunLight);

const hemiLight = new THREE.HemisphereLight(0xc2f2fa, 0x2c6e85, 0.85);
scene.add(hemiLight);

// --- Camera (Perspective, 65 deg pitch, FOV 35, ship ~22-25% screen height) ---
const camera = new THREE.PerspectiveCamera(35, 4 / 3, 1, 350);

const camState = {
  targetX: -60,
  targetZ: 0,
  pitchDeg: 65,
  distance: 54,
  fov: 35,
};

function updateCamera() {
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

// Player placeholder voxel ship + second ship for Ref 08 mega-wave duel framing
const playerShip = createPlaceholderVoxelShip({ sailAccent: 0xc93832 });
scene.add(playerShip.group);

const secondShip = createPlaceholderVoxelShip({ sailAccent: 0xd94338, hullMid: 0x7d4c2a });
scene.add(secondShip.group);

// --- 1/3 Resolution Pixelation Pipeline ---
const pixelPass = createPixelPipeline(renderer, 3);

function handleResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  updateCamera();
  const { lowW, lowH } = pixelPass.resize(w, h);
  const el = document.getElementById("info-res");
  if (el) el.textContent = `${lowW}×${lowH} (1/${pixelPass.pixelScale})`;
}
window.addEventListener("resize", handleResize);

// --- Presets matching Ref 03 (Shallow + Caustics) & Ref 08 (Single Mega-Wave Wall) ---
let simTime = 0;
let paused = false;
let activePreset = "shallow";

function applyPreset(name) {
  activePreset = name;
  if (name === "shallow") {
    // Ref 03: clear shallow turquoise shoal, visible corals, Voronoi caustics, manta rays
    // Set time so the giant swell is far away from x = -60 (calm shallow trough/flat)
    simTime = 0.0;
    camState.targetX = -60.0;
    camState.targetZ = 1.0;
    camState.pitchDeg = 65;
    camState.distance = 52;

    playerShip.x = -59.0;
    playerShip.z = 2.5;
    playerShip.heading = 0.08;
    secondShip.group.visible = false;
  } else if (name === "megawave") {
    // Ref 08: single huge meandering wave wall on the left, deep cobalt trough in center,
    // one ship riding the wave crest on the left and a second ship in the trough on the right
    simTime = 2.2;
    // Find exact crest X near x = -8 at z = 0 for simTime = 2.2 so framing is dead-on
    let bestX = -8;
    let bestY = -999;
    for (let x = -30; x <= 20; x += 0.5) {
      const s = sampleWaveAtWorld(x, 0, simTime);
      if (s.swellY > bestY) {
        bestY = s.swellY;
        bestX = x;
      }
    }
    camState.targetX = bestX + 12.0;
    camState.targetZ = 0.0;
    camState.pitchDeg = 65;
    camState.distance = 54;

    playerShip.x = bestX - 3.2;
    playerShip.z = -1.2;
    playerShip.heading = -0.18;

    secondShip.group.visible = true;
    secondShip.x = bestX + 21.0;
    secondShip.z = 5.5;
    secondShip.heading = 0.14;
  }
  updateCamera();
  syncUiValues();
}

// --- Simple keyboard controls (1/2 presets, WASD pan, Space pause, H toggle HUD) ---
const keys = new Set();
window.addEventListener("keydown", (e) => {
  keys.add(e.code);
  if (e.key === "1") applyPreset("shallow");
  if (e.key === "2") applyPreset("megawave");
  if (e.code === "Space") {
    paused = !paused;
    syncUiValues();
  }
  if (e.key.toLowerCase() === "h") {
    const hud = document.getElementById("r1-hud");
    if (hud) hud.classList.toggle("hidden");
  }
});
window.addEventListener("keyup", (e) => keys.delete(e.code));

// --- HUD Wiring ---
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
    btn.classList.toggle("active", btn.dataset.preset === activePreset);
  });
  document.querySelectorAll("[data-scale]").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.scale) === pixelPass.pixelScale);
  });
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
    updateCamera();
    syncUiValues();
  });
}
const distInput = document.getElementById("ctrl-dist");
if (distInput) {
  distInput.addEventListener("input", () => {
    camState.distance = Number(distInput.value);
    updateCamera();
    syncUiValues();
  });
}

const verifyBtn = document.getElementById("btn-verify");
if (verifyBtn) {
  verifyBtn.addEventListener("click", () => {
    const res = runGpuJsWaveConsistencyTest(renderer, simTime || 12.345);
    const out = document.getElementById("verify-out");
    if (out) {
      out.textContent = `${res.passed ? "PASS" : "FAIL"} | maxErrY=${res.maxErrY.toExponential(2)} | maxErrSwell=${res.maxErrSwellY.toExponential(2)} | invErr=${res.maxWorldInvertErr.toExponential(2)}`;
    }
  });
}

// --- Frame update & render ---
function renderFrame() {
  seabed.update(simTime);
  sea.update(simTime, camState.targetX, camState.targetZ);
  playerShip.updateBuoyancy(simTime);
  if (secondShip.group.visible) {
    secondShip.updateBuoyancy(simTime);
  }
  pixelPass.render(scene, camera);
}

let lastNow = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastNow) / 1000);
  lastNow = now;

  // WASD camera pan
  const panSpeed = 24 * dt;
  if (keys.has("KeyW") || keys.has("ArrowUp")) camState.targetZ -= panSpeed;
  if (keys.has("KeyS") || keys.has("ArrowDown")) camState.targetZ += panSpeed;
  if (keys.has("KeyA") || keys.has("ArrowLeft")) camState.targetX -= panSpeed;
  if (keys.has("KeyD") || keys.has("ArrowRight")) camState.targetX += panSpeed;
  if (keys.size > 0) updateCamera();

  if (!paused) {
    simTime += dt;
  }
  renderFrame();
}

// --- Expose verification & automation API ---
window.__R1__ = {
  WORLD_SCALE,
  renderer,
  scene,
  camera,
  camState,
  pixelPass,
  playerShip,
  secondShip,
  applyPreset,
  setPaused(v) { paused = v; },
  setTime(t) { simTime = t; },
  setHudVisible(visible) {
    const hud = document.getElementById("r1-hud");
    if (hud) hud.classList.toggle("hidden", !visible);
  },
  setPixelScale(sc) {
    pixelPass.setPixelScale(sc, window.innerWidth, window.innerHeight);
    syncUiValues();
  },
  renderNow() {
    updateCamera();
    renderFrame();
  },
  runConsistencyTest(t = 12.345) {
    return runGpuJsWaveConsistencyTest(renderer, t);
  },
};

handleResize();
applyPreset("megawave");
renderFrame();
requestAnimationFrame(animate);

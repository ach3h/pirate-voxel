import * as THREE from "three";
import { createSeabed } from "./seabed.js";
import { createSea, runGpuJsWaveConsistencyTest } from "./sea.js";
import { createVoxelShip } from "./ship.js";
import { createIslands } from "./islands.js";
import { createCombatSystem } from "./combat.js";
import { createPixelPipeline } from "./pixelPass.js";
import { WORLD_SCALE, WIND_DIR, PRIMARY_WAVE_ANGLE_DEG, sampleWaveAtWorld } from "./waves.js";
import { MAP_HALF, BOUNDARY_CFG, WEATHER_CONFIGS, CANNON_CFG } from "./balance.js";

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
const baseFogColor = new THREE.Color(0x14539c);
const nightFogColor = new THREE.Color(0x0b1f3a);
const warnFogColor = new THREE.Color(0x071a33);
scene.fog = new THREE.FogExp2(0x14539c, 0.0012);

// --- Lighting ---
const sunLight = new THREE.DirectionalLight(0xfff8ec, 1.38);
sunLight.position.set(-40, 62, -24);
scene.add(sunLight);

const hemiLight = new THREE.HemisphereLight(0xc2f2fa, 0x2c6e85, 0.88);
scene.add(hemiLight);

// --- Camera ---
const camera = new THREE.PerspectiveCamera(35, 4 / 3, 1, 420);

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
const combat = createCombatSystem(scene);

// Player ship
const playerShip = createVoxelShip(scene, {
  name: "玩家船",
  voxUrl: "./assets/vox/ships/ship_player.vox",
  voxelSize: 0.12,
  yPivotOffset: 8,
  enableWake: true,
  enableSplash: true,
});

// Two slow-cruising enemy target ships for R3 broadside hit & wave-blocking tests
const targetBrig = createVoxelShip(scene, {
  name: "双桅靶船",
  voxUrl: "./assets/vox/ships/ship_enemy_brig.vox",
  voxelSize: 0.12,
  yPivotOffset: 7,
  radius: 1.8,
  maxHp: 80,
  foamScale: 0.88,
  enableWake: false,
  enableSplash: false,
  fallbackOptions: { sailAccent: 0xd94338, hullMid: 0x7d4c2a },
});
targetBrig.respawnPos = { x: 4, z: -2 };
targetBrig.cruise = { cx: 4, cz: -2, rx: 14, rz: 10, speed: 0.22, phase: 0.0 };

const targetSloop = createVoxelShip(scene, {
  name: "快船靶船",
  voxUrl: "./assets/vox/ships/ship_enemy_sloop.vox",
  voxelSize: 0.12,
  yPivotOffset: 6,
  radius: 1.4,
  maxHp: 45,
  foamScale: 0.72,
  enableWake: false,
  enableSplash: false,
  fallbackOptions: { sailAccent: 0x2e86de, hullMid: 0x7a5130 },
});
targetSloop.respawnPos = { x: -44, z: -6 };
targetSloop.cruise = { cx: -44, cz: -6, rx: 12, rz: 9, speed: 0.28, phase: 1.8 };

const targetShips = [targetBrig, targetSloop];

// --- Weather state ---
const WEATHER_ORDER = ["sunny", "rain", "storm"];
let currentWeather = WEATHER_CONFIGS.sunny;

function setWeather(id) {
  currentWeather = WEATHER_CONFIGS[id] || WEATHER_CONFIGS.sunny;
  sea.uniforms.uAmpScale.value = currentWeather.ampScale;
  sea.uniforms.uSpeedScale.value = currentWeather.speedScale;
  sea.uniforms.uAmbientDark.value = currentWeather.ambientDark;
  seabed.uniforms.uAmbientDark.value = currentWeather.ambientDark;

  const bright = 1.0 - currentWeather.ambientDark * 0.65;
  sunLight.intensity = 1.38 * bright;
  hemiLight.intensity = 0.88 * bright;
  syncUiValues();
}

// --- Pixelation Pipeline ---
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
let activeMode = "play";

function applyPreset(name) {
  activeMode = name;
  combat.reset();
  if (name === "play") {
    camState.followPlayer = true;
    camState.pitchDeg = 65;
    camState.distance = 54;
    playerShip.x = -14;
    playerShip.z = 8;
    playerShip.vx = 0;
    playerShip.vz = -14;
    playerShip.heading = 0.15;
    playerShip.setSailLevel(1);
    playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 14, simTime, currentWeather.ampScale, currentWeather.speedScale);
    targetBrig.group.visible = true;
    targetSloop.group.visible = true;
    camState.targetX = playerShip.x;
    camState.targetZ = playerShip.z;
  } else if (name === "shallow") {
    setWeather("sunny");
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
    targetBrig.group.visible = false;
    targetSloop.group.visible = false;
  } else if (name === "megawave") {
    setWeather("sunny");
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

    targetBrig.group.visible = true;
    targetBrig.x = bestX + 21.0;
    targetBrig.z = 5.5;
    targetBrig.heading = 0.14;
    targetSloop.group.visible = false;
  }
  updateCameraImmediate();
  syncUiValues();
}

// --- Input: W/S sail, A/D rudder, Q/E broadside, T weather, 1/2/3 modes, Space pause, H debug ---
const keys = new Set();
window.addEventListener("keydown", (e) => {
  if (!keys.has(e.code)) {
    if (e.code === "KeyW" || e.code === "ArrowUp") {
      playerShip.setSailLevel(playerShip.sailLevel + 1);
      syncUiValues();
    } else if (e.code === "KeyS" || e.code === "ArrowDown") {
      playerShip.setSailLevel(playerShip.sailLevel - 1);
      syncUiValues();
    } else if (e.code === "KeyQ") {
      combat.fireBroadside(playerShip, -1);
    } else if (e.code === "KeyE") {
      combat.fireBroadside(playerShip, +1);
    } else if (e.code === "KeyT") {
      const idx = (WEATHER_ORDER.indexOf(currentWeather.id) + 1) % WEATHER_ORDER.length;
      setWeather(WEATHER_ORDER[idx]);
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

// --- HUD ---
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
  document.querySelectorAll("[data-weather]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.weather === currentWeather.id);
  });
}

const tmpProj = new THREE.Vector3();
function updateTargetHpBars() {
  const layer = document.getElementById("hp-layer");
  if (!layer) return;
  const w = window.innerWidth;
  const h = window.innerHeight;

  targetShips.forEach((tgt, idx) => {
    let el = document.getElementById(`tgt-hp-${idx}`);
    if (!el) {
      el = document.createElement("div");
      el.id = `tgt-hp-${idx}`;
      el.className = "tgt-hp";
      el.innerHTML = `<div class="tgt-name"></div><div class="tgt-bar"><div class="tgt-fill"></div></div>`;
      layer.appendChild(el);
    }
    if (!tgt.group.visible || activeMode !== "play") {
      el.style.display = "none";
      return;
    }
    tmpProj.set(tgt.x, tgt.group.position.y + 6.5, tgt.z);
    tmpProj.project(camera);
    if (tmpProj.z > 1 || tmpProj.x < -1.1 || tmpProj.x > 1.1 || tmpProj.y < -1.1 || tmpProj.y > 1.1) {
      el.style.display = "none";
      return;
    }
    const sx = (tmpProj.x * 0.5 + 0.5) * w;
    const sy = (-tmpProj.y * 0.5 + 0.5) * h;
    el.style.display = "block";
    el.style.left = `${sx.toFixed(1)}px`;
    el.style.top = `${sy.toFixed(1)}px`;
    el.querySelector(".tgt-name").textContent = `${tgt.name} ${tgt.hp}/${tgt.maxHp}`;
    el.querySelector(".tgt-fill").style.width = `${Math.round((tgt.hp / tgt.maxHp) * 100)}%`;
  });
}

function updateLiveHud() {
  const sailEl = document.getElementById("hud-sail");
  const spdEl = document.getElementById("hud-speed");
  const windEl = document.getElementById("hud-wind");
  const weatherEl = document.getElementById("hud-weather");
  const portEl = document.getElementById("hud-port");
  const stbdEl = document.getElementById("hud-stbd");
  const statsEl = document.getElementById("hud-combat-stats");
  const arrowEl = document.getElementById("wind-arrow");
  const warnEl = document.getElementById("boundary-warning");

  if (sailEl) sailEl.textContent = SAIL_NAMES[playerShip.sailLevel];
  if (spdEl) spdEl.textContent = `${Math.round(playerShip.speed / WORLD_SCALE)} px/s`;
  if (windEl) windEl.textContent = `${playerShip.windLabel} ×${playerShip.windFactor.toFixed(2)}`;
  if (weatherEl) weatherEl.textContent = `${currentWeather.label} (bS=${currentWeather.blockScale.toFixed(2)})`;
  if (portEl) portEl.textContent = combat.state.portCd > 0 ? `${combat.state.portCd.toFixed(1)}s` : "就绪";
  if (stbdEl) stbdEl.textContent = combat.state.stbdCd > 0 ? `${combat.state.stbdCd.toFixed(1)}s` : "就绪";
  if (statsEl) {
    const st = combat.state.stats;
    statsEl.textContent = `射${st.fired} · 中${st.hits} · 浪挡${st.blocked}`;
  }
  if (arrowEl) {
    const deg = (Math.atan2(WIND_DIR.z, WIND_DIR.x) * 180) / Math.PI + 90;
    arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
  }
  if (warnEl) warnEl.classList.toggle("visible", playerShip.boundaryWarning);
  updateTargetHpBars();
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
document.querySelectorAll("[data-weather]").forEach((btn) => {
  btn.addEventListener("click", () => setWeather(btn.dataset.weather));
});

const pitchInput = document.getElementById("ctrl-pitch");
if (pitchInput) pitchInput.addEventListener("input", () => { camState.pitchDeg = Number(pitchInput.value); updateCameraImmediate(); syncUiValues(); });
const distInput = document.getElementById("ctrl-dist");
if (distInput) distInput.addEventListener("input", () => { camState.distance = Number(distInput.value); updateCameraImmediate(); syncUiValues(); });

const verifyBtn = document.getElementById("btn-verify");
if (verifyBtn) {
  verifyBtn.addEventListener("click", () => {
    const res = runGpuJsWaveConsistencyTest(renderer, simTime || 12.345, currentWeather.ampScale, currentWeather.speedScale);
    const out = document.getElementById("verify-out");
    if (out) out.textContent = `${res.passed ? "PASS" : "FAIL"} | maxErrY=${res.maxErrY.toExponential(2)} | invErr=${res.maxWorldInvertErr.toExponential(2)}`;
  });
}

// --- Step & Render ---
function updateTargetCruising(dt) {
  for (const tgt of targetShips) {
    tgt.updateHitVisuals(dt);
    if (!tgt.group.visible) continue;
    if (activeMode === "play" && !tgt.sinking && tgt.cruise) {
      const c = tgt.cruise;
      const ang = simTime * c.speed + c.phase;
      const nx = c.cx + Math.cos(ang) * c.rx;
      const nz = c.cz + Math.sin(ang) * c.rz;
      const dx = nx - tgt.x;
      const dz = nz - tgt.z;
      tgt.x = nx;
      tgt.z = nz;
      if (Math.hypot(dx, dz) > 1e-4) {
        tgt.heading = Math.atan2(-dx, -dz);
      }
      tgt.speed = Math.hypot(dx, dz) / Math.max(dt, 1e-4);
    }
    tgt.updateBuoyancy(simTime, currentWeather.ampScale, currentWeather.speedScale);
  }
}

function stepSimulation(dt, manualInput = null) {
  simTime += dt;
  const input = manualInput || {
    left: keys.has("KeyA") || keys.has("ArrowLeft"),
    right: keys.has("KeyD") || keys.has("ArrowRight"),
  };

  if (activeMode === "play") {
    playerShip.stepPhysics(dt, input, islands.obstacles, simTime, currentWeather.ampScale, currentWeather.speedScale);
    if (camState.followPlayer) {
      const desiredX = playerShip.x + playerShip.vx * camState.lookAheadFactor;
      const desiredZ = playerShip.z + playerShip.vz * camState.lookAheadFactor;
      const smooth = 1.0 - Math.exp(-5.5 * dt);
      camState.targetX += (desiredX - camState.targetX) * smooth;
      camState.targetZ += (desiredZ - camState.targetZ) * smooth;
    }
  } else {
    playerShip.updateBuoyancy(simTime, currentWeather.ampScale, currentWeather.speedScale);
    playerShip.wake?.rebuildGeometry(simTime, currentWeather.ampScale, currentWeather.speedScale);
  }

  updateTargetCruising(dt);
  combat.update(dt, simTime, currentWeather, targetShips, islands.obstacles);

  const bi = playerShip.boundaryIntensity;
  sea.uniforms.uBoundaryDark.value = bi;
  const weatherFog = baseFogColor.clone().lerp(nightFogColor, currentWeather.ambientDark);
  scene.fog.density = 0.0012 + currentWeather.ambientDark * 0.002 + bi * 0.011;
  scene.fog.color.copy(weatherFog).lerp(warnFogColor, bi * 0.85);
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
  CANNON_CFG,
  WEATHER_CONFIGS,
  PRIMARY_WAVE_ANGLE_DEG,
  renderer,
  scene,
  camera,
  camState,
  pixelPass,
  playerShip,
  targetBrig,
  targetSloop,
  targetShips,
  islands,
  seabed,
  sea,
  combat,
  get currentWeather() { return currentWeather; },
  setWeather,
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
    const hl = document.getElementById("hp-layer");
    if (hl) hl.style.display = visible ? "block" : "none";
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
    playerShip.updateBuoyancy(simTime, currentWeather.ampScale, currentWeather.speedScale);
    playerShip.wake?.rebuildGeometry(simTime, currentWeather.ampScale, currentWeather.speedScale);
    for (const tgt of targetShips) {
      if (tgt.group.visible) tgt.updateBuoyancy(simTime, currentWeather.ampScale, currentWeather.speedScale);
    }
    updateCameraImmediate();
    updateLiveHud();
    renderFrame();
  },
  async waitReady() {
    await Promise.all([
      playerShip.voxReadyPromise,
      targetBrig.voxReadyPromise,
      targetSloop.voxReadyPromise,
      seabed.voxReadyPromise,
      combat.voxReadyPromise,
    ]);
    return {
      playerVox: playerShip.voxLoaded,
      brigVox: targetBrig.voxLoaded,
      sloopVox: targetSloop.voxLoaded,
      particlesVox: combat.voxParticlesLoaded,
    };
  },
  runConsistencyTest(t = 12.345) {
    return runGpuJsWaveConsistencyTest(renderer, t, currentWeather.ampScale, currentWeather.speedScale);
  },
};

window.__R1__ = api;
window.__R2__ = api;
window.__R3__ = api;

handleResize();
setWeather("sunny");
applyPreset("play");
renderFrame();
requestAnimationFrame(animate);

import * as THREE from "three";
import { createSeabed } from "./seabed.js";
import { createSea, runGpuJsWaveConsistencyTest } from "./sea.js";
import { createVoxelShip } from "./ship.js";
import { createIslands } from "./islands.js";
import { createCombatSystem } from "./combat.js";
import { createHarpoonSystem } from "./harpoon.js";
import { createBattleManager } from "./enemyAI.js";
import { createWeatherOverlay } from "./weather.js";
import { createPixelPipeline } from "./pixelPass.js";
import { WORLD_SCALE, WIND_DIR, PRIMARY_WAVE_ANGLE_DEG, sampleWaveAtWorld } from "./waves.js";
import {
  MAP_HALF,
  PLAYER_SHIP_CFG,
  BOUNDARY_CFG,
  WEATHER_CONFIGS,
  CANNON_CFG,
  HARPOON_CFG,
  WAVE_BATTLES,
} from "./balance.js";

// --- Renderer ---
const canvas = document.getElementById("game-canvas");
const weatherCanvas = document.getElementById("weather-canvas");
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
const nightFogColor = new THREE.Color(0x09182e);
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

// --- Floating world-projected text layer ("巨浪吞弹！", damage numbers, hook notices) ---
const floatingTexts = [];
const tmpProj = new THREE.Vector3();

function spawnFloatingText(text, x, y, z, color = "#e6fcff", isLarge = false) {
  const layer = document.getElementById("float-layer");
  if (!layer) return;
  const el = document.createElement("div");
  el.className = isLarge ? "float-msg float-large" : "float-msg";
  el.textContent = text;
  el.style.color = color;
  layer.appendChild(el);
  floatingTexts.push({ el, x, y, z, life: 0, maxLife: isLarge ? 1.25 : 0.9 });
}

function updateFloatingTexts(dt) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  for (let i = floatingTexts.length - 1; i >= 0; i--) {
    const f = floatingTexts[i];
    f.life += dt;
    f.y += dt * 2.8;
    if (f.life >= f.maxLife) {
      f.el.remove();
      floatingTexts.splice(i, 1);
      continue;
    }
    tmpProj.set(f.x, f.y, f.z);
    tmpProj.project(camera);
    if (tmpProj.z > 1) {
      f.el.style.display = "none";
    } else {
      f.el.style.display = "block";
      f.el.style.left = `${((tmpProj.x * 0.5 + 0.5) * w).toFixed(1)}px`;
      f.el.style.top = `${((-tmpProj.y * 0.5 + 0.5) * h).toFixed(1)}px`;
      f.el.style.opacity = String(Math.max(0, 1.0 - Math.pow(f.life / f.maxLife, 1.8)));
    }
  }
}

// --- World & Systems ---
const seabed = createSeabed(scene);
const sea = createSea(scene);
const islands = createIslands(scene);
const weatherOverlay = createWeatherOverlay(scene, weatherCanvas);

const combat = createCombatSystem(scene, {
  onFloatingText: (txt, x, y, z, col) => spawnFloatingText(txt, x, y, z, col, false),
  onWaveBlocked: (x, y, z) => spawnFloatingText("巨浪吞弹！", x, y, z, "#aef8ff", true),
});

const harpoon = createHarpoonSystem(scene, {
  onHook: (name, x, y, z) => spawnFloatingText(`钩住 ${name}！`, x, y, z, "#ffe296", false),
});

const battle = createBattleManager(scene, combat, {
  onFloatingText: (txt, x, y, z, col) => spawnFloatingText(txt, x, y, z, col, false),
  onMatchEnd: (result) => showResultModal(result),
});

// Player ship
const playerShip = createVoxelShip(scene, {
  team: "player",
  cfg: PLAYER_SHIP_CFG,
  enableWake: true,
  enableSplash: true,
});
playerShip.id = "player";

// Showcase reference ship (only visible in preset 2 megawave comparison)
const showcaseBrig = createVoxelShip(scene, {
  team: "enemy",
  voxUrl: "./assets/vox/ships/ship_enemy_brig.vox",
  voxelSize: 0.12,
  yPivotOffset: 7,
  enableWake: false,
  enableSplash: false,
});
showcaseBrig.group.visible = false;

// --- Weather ---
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
  weatherOverlay.resize(w, h);
  camera.aspect = w / h;
  updateCameraImmediate();
  const { lowW, lowH } = pixelPass.resize(w, h);
  const el = document.getElementById("info-res");
  if (el) el.textContent = `${lowW}×${lowH} (1/${pixelPass.pixelScale})`;
}
window.addEventListener("resize", handleResize);

// --- Match Result Modal ---
function showResultModal(result) {
  const modal = document.getElementById("result-modal");
  const title = document.getElementById("result-title");
  const desc = document.getElementById("result-desc");
  if (!modal) return;
  modal.classList.remove("hidden");
  if (result === "victory") {
    title.textContent = "🏴‍☠️ 胜利！征服全部 4 波敌舰";
    desc.textContent = `共击沉 ${battle.state.totalSunk} 艘敌船 · 命中 ${combat.state.stats.hits} 发 · 巨浪吞弹 ${combat.state.stats.blocked} 发`;
  } else {
    title.textContent = "💀 战败！旗舰沉没";
    desc.textContent = `止步第 ${battle.state.waveIndex + 1} 波 · 共击沉 ${battle.state.totalSunk} 艘敌船`;
  }
}

function hideResultModal() {
  const modal = document.getElementById("result-modal");
  if (modal) modal.classList.add("hidden");
}

// --- Modes & Presets ---
let simTime = 0;
let paused = false;
let activeMode = "play";

function resetMatch(startWave = 0) {
  hideResultModal();
  combat.reset();
  harpoon.reset();
  battle.state.totalSunk = 0;
  battle.state.impactEvents = 0;

  playerShip.hp = playerShip.maxHp;
  playerShip.sinking = false;
  playerShip.dead = false;
  playerShip.group.visible = true;
  playerShip.x = -12;
  playerShip.z = 8;
  playerShip.vx = 0;
  playerShip.vz = -14;
  playerShip.heading = 0.15;
  playerShip.portCd = 0;
  playerShip.stbdCd = 0;
  playerShip.setSailLevel(1);
  playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 14, simTime, currentWeather.ampScale, currentWeather.speedScale);

  showcaseBrig.group.visible = false;
  battle.spawnWave(startWave, playerShip, setWeather);
  camState.targetX = playerShip.x;
  camState.targetZ = playerShip.z;
}

function applyPreset(name) {
  activeMode = name;
  combat.reset();
  harpoon.reset();
  hideResultModal();

  if (name === "play") {
    camState.followPlayer = true;
    camState.pitchDeg = 65;
    camState.distance = 54;
    resetMatch(0);
  } else if (name === "shallow") {
    battle.clearEnemies();
    setWeather("sunny");
    camState.followPlayer = false;
    simTime = 0.0;
    camState.targetX = -60.0;
    camState.targetZ = 1.0;
    camState.pitchDeg = 65;
    camState.distance = 52;
    playerShip.group.visible = true;
    playerShip.sinking = false;
    playerShip.dead = false;
    playerShip.x = -59.0;
    playerShip.z = 2.5;
    playerShip.vx = 0;
    playerShip.vz = -18;
    playerShip.speed = 18;
    playerShip.heading = 0.08;
    playerShip.setSailLevel(1);
    playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 18, simTime);
    showcaseBrig.group.visible = false;
  } else if (name === "megawave") {
    battle.clearEnemies();
    setWeather("sunny");
    camState.followPlayer = false;
    simTime = 2.2;
    let bestX = -8, bestY = -999;
    for (let x = -30; x <= 20; x += 0.5) {
      const s = sampleWaveAtWorld(x, 0, simTime);
      if (s.swellY > bestY) { bestY = s.swellY; bestX = x; }
    }
    camState.targetX = bestX + 12.0;
    camState.targetZ = 0.0;
    camState.pitchDeg = 65;
    camState.distance = 54;

    playerShip.group.visible = true;
    playerShip.sinking = false;
    playerShip.dead = false;
    playerShip.x = bestX - 3.2;
    playerShip.z = -1.2;
    playerShip.vx = 0;
    playerShip.vz = -18;
    playerShip.speed = 18;
    playerShip.heading = -0.18;
    playerShip.setSailLevel(2);
    playerShip.wake?.seedBehind(playerShip.x, playerShip.z, playerShip.heading, 18, simTime);

    showcaseBrig.group.visible = true;
    showcaseBrig.x = bestX + 21.0;
    showcaseBrig.z = 5.5;
    showcaseBrig.heading = 0.14;
  }
  updateCameraImmediate();
  syncUiValues();
}

// --- Raycast mouse to sea plane (Y=0) for harpoon aiming ---
const raycaster = new THREE.Raycaster();
const seaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const mouseNdc = new THREE.Vector2();
const mouseWorld = new THREE.Vector3();

function screenToSeaWorld(clientX, clientY) {
  mouseNdc.x = (clientX / window.innerWidth) * 2 - 1;
  mouseNdc.y = -(clientY / window.innerHeight) * 2 + 1;
  raycaster.setFromCamera(mouseNdc, camera);
  raycaster.ray.intersectPlane(seaPlane, mouseWorld);
  return { x: mouseWorld.x, z: mouseWorld.z };
}

canvas.addEventListener("mousedown", (e) => {
  if (e.button !== 0 || activeMode !== "play" || paused) return;
  const pt = screenToSeaWorld(e.clientX, e.clientY);
  harpoon.fire(playerShip, pt.x, pt.z);
});

// --- Keyboard Controls ---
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
    } else if (e.code === "KeyF") {
      harpoon.release(false);
    } else if (e.code === "Space" && activeMode === "play") {
      // Space fires harpoon toward nearest enemy or ahead of bow
      let tx = playerShip.x - Math.sin(playerShip.heading) * 25;
      let tz = playerShip.z - Math.cos(playerShip.heading) * 25;
      let bestD = HARPOON_CFG.range;
      for (const en of battle.enemies) {
        if (en.sinking || en.dead) continue;
        const d = Math.hypot(en.x - playerShip.x, en.z - playerShip.z);
        if (d < bestD) { bestD = d; tx = en.x; tz = en.z; }
      }
      harpoon.fire(playerShip, tx, tz);
    } else if (e.code === "KeyT") {
      const idx = (WEATHER_ORDER.indexOf(currentWeather.id) + 1) % WEATHER_ORDER.length;
      setWeather(WEATHER_ORDER[idx]);
    } else if (e.key === "1") {
      applyPreset("shallow");
    } else if (e.key === "2") {
      applyPreset("megawave");
    } else if (e.key === "3") {
      applyPreset("play");
    } else if (e.key.toLowerCase() === "p") {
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
  document.querySelectorAll("[data-preset]").forEach((btn) => btn.classList.toggle("active", btn.dataset.preset === activeMode));
  document.querySelectorAll("[data-scale]").forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.scale) === pixelPass.pixelScale));
  document.querySelectorAll("[data-weather]").forEach((btn) => btn.classList.toggle("active", btn.dataset.weather === currentWeather.id));
}

function updateEnemyHpBars() {
  const layer = document.getElementById("hp-layer");
  if (!layer) return;
  layer.innerHTML = "";
  if (activeMode !== "play") return;

  const w = window.innerWidth;
  const h = window.innerHeight;
  for (const tgt of battle.enemies) {
    if (!tgt.group.visible || tgt.dead) continue;
    tmpProj.set(tgt.x, tgt.group.position.y + 6.5, tgt.z);
    tmpProj.project(camera);
    if (tmpProj.z > 1 || tmpProj.x < -1.1 || tmpProj.x > 1.1 || tmpProj.y < -1.1 || tmpProj.y > 1.1) continue;
    const el = document.createElement("div");
    el.className = "tgt-hp";
    el.style.left = `${((tmpProj.x * 0.5 + 0.5) * w).toFixed(1)}px`;
    el.style.top = `${((-tmpProj.y * 0.5 + 0.5) * h).toFixed(1)}px`;
    const pct = Math.round((tgt.hp / tgt.maxHp) * 100);
    el.innerHTML = `<div class="tgt-name">${tgt.name} ${tgt.hp}/${tgt.maxHp}</div><div class="tgt-bar"><div class="tgt-fill" style="width:${pct}%"></div></div>`;
    layer.appendChild(el);
  }
}

function updateLiveHud() {
  const hpFill = document.getElementById("player-hp-fill");
  const hpText = document.getElementById("player-hp-text");
  const waveText = document.getElementById("wave-info");
  const sailEl = document.getElementById("hud-sail");
  const spdEl = document.getElementById("hud-speed");
  const windEl = document.getElementById("hud-wind");
  const weatherEl = document.getElementById("hud-weather");
  const portEl = document.getElementById("hud-port");
  const stbdEl = document.getElementById("hud-stbd");
  const harpEl = document.getElementById("hud-harpoon");
  const statsEl = document.getElementById("hud-combat-stats");
  const arrowEl = document.getElementById("wind-arrow");
  const warnEl = document.getElementById("boundary-warning");

  if (hpFill) hpFill.style.width = `${Math.round((playerShip.hp / playerShip.maxHp) * 100)}%`;
  if (hpText) hpText.textContent = `HP ${playerShip.hp}/${playerShip.maxHp}`;
  if (waveText) {
    if (battle.state.status === "intermission") {
      waveText.textContent = `第 ${battle.state.waveIndex + 2}/4 波即将到达 (${battle.state.intermissionTimer.toFixed(1)}s)`;
    } else {
      waveText.textContent = `第 ${battle.state.waveIndex + 1}/4 波 · 剩余敌舰 ${battle.aliveCount}`;
    }
  }
  if (sailEl) sailEl.textContent = SAIL_NAMES[playerShip.sailLevel];
  if (spdEl) spdEl.textContent = `${Math.round(playerShip.speed / WORLD_SCALE)} px/s`;
  if (windEl) windEl.textContent = `${playerShip.windLabel} ×${playerShip.windFactor.toFixed(2)}`;
  if (weatherEl) weatherEl.textContent = currentWeather.label;
  if (portEl) portEl.textContent = playerShip.portCd > 0 ? `${playerShip.portCd.toFixed(1)}s` : "就绪";
  if (stbdEl) stbdEl.textContent = playerShip.stbdCd > 0 ? `${playerShip.stbdCd.toFixed(1)}s` : "就绪";
  if (harpEl) {
    const hs = harpoon.state;
    if (hs.status === "ready") harpEl.textContent = "就绪";
    else if (hs.status === "flying") harpEl.textContent = "飞行中";
    else if (hs.status === "hooked") harpEl.textContent = hs.tension > 0.3 ? "张紧(R收/F放)" : "松弛(R收/F放)";
    else harpEl.textContent = `冷却 ${hs.cooldown.toFixed(1)}s`;
  }
  if (statsEl) {
    const st = combat.state.stats;
    statsEl.textContent = `射${st.fired} · 中${st.hits} · 吞弹${st.blocked}`;
  }
  if (arrowEl) {
    const deg = (Math.atan2(WIND_DIR.z, WIND_DIR.x) * 180) / Math.PI + 90;
    arrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
  }
  if (warnEl) warnEl.classList.toggle("visible", playerShip.boundaryWarning);
  updateEnemyHpBars();
}

document.querySelectorAll("[data-preset]").forEach((btn) => btn.addEventListener("click", () => applyPreset(btn.dataset.preset)));
document.querySelectorAll("[data-scale]").forEach((btn) => btn.addEventListener("click", () => {
  const sc = Number(btn.dataset.scale);
  const { lowW, lowH } = pixelPass.setPixelScale(sc, window.innerWidth, window.innerHeight);
  const el = document.getElementById("info-res");
  if (el) el.textContent = `${lowW}×${lowH} (1/${sc})`;
  syncUiValues();
}));
document.querySelectorAll("[data-weather]").forEach((btn) => btn.addEventListener("click", () => setWeather(btn.dataset.weather)));
const restartBtn = document.getElementById("btn-restart");
if (restartBtn) restartBtn.addEventListener("click", () => resetMatch(0));

const pitchInput = document.getElementById("ctrl-pitch");
if (pitchInput) pitchInput.addEventListener("input", () => { camState.pitchDeg = Number(pitchInput.value); updateCameraImmediate(); syncUiValues(); });
const distInput = document.getElementById("ctrl-dist");
if (distInput) distInput.addEventListener("input", () => { camState.distance = Number(distInput.value); updateCameraImmediate(); syncUiValues(); });

const verifyBtn = document.getElementById("btn-verify");
if (verifyBtn) verifyBtn.addEventListener("click", () => {
  const res = runGpuJsWaveConsistencyTest(renderer, simTime || 12.345, currentWeather.ampScale, currentWeather.speedScale);
  const out = document.getElementById("verify-out");
  if (out) out.textContent = `${res.passed ? "PASS" : "FAIL"} | maxErrY=${res.maxErrY.toExponential(2)}`;
});

// --- Main Simulation Step ---
function stepSimulation(dt, manualInput = null) {
  simTime += dt;
  const input = manualInput || {
    left: keys.has("KeyA") || keys.has("ArrowLeft"),
    right: keys.has("KeyD") || keys.has("ArrowRight"),
    reel: keys.has("KeyR"),
  };

  if (activeMode === "play") {
    const maxSpeedMult = harpoon.state.status === "hooked" ? HARPOON_CFG.whipMaxSpeedMult : 1.0;
    playerShip.stepPhysics(dt, input, islands.obstacles, simTime, currentWeather, {
      maxSpeedMult,
      onIslandImpact: (s, obs, impactSpd, hx, hy, hz) => {
        battle.applyImpactDamage(s, null, impactSpd, hx, hy, hz);
      },
    });
    battle.update(dt, simTime, playerShip, islands.obstacles, currentWeather, setWeather);
    harpoon.update(dt, simTime, playerShip, battle.enemies, islands.obstacles, currentWeather, input.reel);

    if (camState.followPlayer) {
      const desiredX = playerShip.x + playerShip.vx * camState.lookAheadFactor;
      const desiredZ = playerShip.z + playerShip.vz * camState.lookAheadFactor;
      const smooth = 1.0 - Math.exp(-5.5 * dt);
      camState.targetX += (desiredX - camState.targetX) * smooth;
      camState.targetZ += (desiredZ - camState.targetZ) * smooth;
    }
  } else {
    playerShip.updateBuoyancy(simTime, currentWeather);
    playerShip.wake?.rebuildGeometry(simTime, currentWeather.ampScale, currentWeather.speedScale);
    if (showcaseBrig.group.visible) showcaseBrig.updateBuoyancy(simTime, currentWeather);
  }

  combat.update(dt, simTime, currentWeather, [playerShip, ...battle.enemies], islands.obstacles);

  const bi = playerShip.boundaryIntensity;
  sea.uniforms.uBoundaryDark.value = bi;
  const weatherFog = baseFogColor.clone().lerp(nightFogColor, currentWeather.ambientDark);
  scene.fog.density = 0.0012 + currentWeather.ambientDark * 0.0022 + bi * 0.011;
  scene.fog.color.copy(weatherFog).lerp(warnFogColor, bi * 0.85);
  renderer.setClearColor(scene.fog.color, 1);

  seabed.update(simTime);
  sea.update(simTime, camState.targetX, camState.targetZ);
  islands.update(simTime);
  weatherOverlay.update(dt, currentWeather);
  updateCameraImmediate();
  updateFloatingTexts(dt);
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
  if (!paused) stepSimulation(dt);
  renderFrame();
}

// --- Automation & Verification Hooks ---
const api = {
  WORLD_SCALE,
  MAP_HALF,
  WAVE_BATTLES,
  WEATHER_CONFIGS,
  renderer,
  scene,
  camera,
  camState,
  pixelPass,
  playerShip,
  showcaseBrig,
  battle,
  harpoon,
  combat,
  islands,
  seabed,
  sea,
  weatherOverlay,
  get currentWeather() { return currentWeather; },
  setWeather,
  applyPreset,
  resetMatch,
  setPaused(v) { paused = v; },
  setTime(t) { simTime = t; },
  setHudVisible(visible) {
    const hud = document.getElementById("r1-hud");
    if (hud) hud.classList.toggle("hidden", !visible);
  },
  setPlayHudVisible(visible) {
    ["play-hud", "top-hud", "hp-layer", "float-layer"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.style.display = visible ? "" : "none";
    });
  },
  step(dt, manualInput = null) { stepSimulation(dt, manualInput); },
  renderNow() {
    seabed.update(simTime);
    sea.update(simTime, camState.targetX, camState.targetZ);
    islands.update(simTime);
    playerShip.updateBuoyancy(simTime, currentWeather);
    playerShip.wake?.rebuildGeometry(simTime, currentWeather.ampScale, currentWeather.speedScale);
    if (showcaseBrig.group.visible) showcaseBrig.updateBuoyancy(simTime, currentWeather);
    for (const e of battle.enemies) if (e.group.visible) e.updateBuoyancy(simTime, currentWeather);
    weatherOverlay.update(0.001, currentWeather);
    updateCameraImmediate();
    updateFloatingTexts(0.001);
    updateLiveHud();
    renderFrame();
  },
  async waitReady() {
    await Promise.all([
      playerShip.voxReadyPromise,
      showcaseBrig.voxReadyPromise,
      seabed.voxReadyPromise,
      combat.voxReadyPromise,
      ...battle.enemies.map((e) => e.voxReadyPromise),
    ]);
    return {
      playerVox: playerShip.voxLoaded,
      particlesVox: combat.voxParticlesLoaded,
      enemyVoxCount: battle.enemies.filter((e) => e.voxLoaded).length,
    };
  },
  runConsistencyTest(t = 12.345) {
    return runGpuJsWaveConsistencyTest(renderer, t, currentWeather.ampScale, currentWeather.speedScale);
  },
};

window.__R1__ = api;
window.__R2__ = api;
window.__R3__ = api;
window.__R4__ = api;

handleResize();
applyPreset("play");
renderFrame();
requestAnimationFrame(animate);

import { createWaterArt } from "./waterArt.js";
import * as THREE from "three";
import { createEnemyIndicators } from "./enemyIndicators.js";
import { createSeabed } from "./seabed.js";
import { createSea, runGpuJsWaveConsistencyTest } from "./sea.js";
import { createVoxelShip, cameraWaveVisual } from "./ship.js";
import { createIslands } from "./islands.js";
import { createCombatSystem } from "./combat.js";
import { createAimPreview } from "./aimPreview.js";
import { createHarpoonSystem } from "./harpoon.js";
import { createBattleManager } from "./enemyAI.js";
import { createWeatherOverlay } from "./weather.js";
import { createPixelPipeline } from "./pixelPass.js";
import { audio } from "./audio.js";
import { createGameUI } from "./ui.js";

let ui = null;
let inTitle = false;
let helpOpen = false;
let pauseOverlay = false;
let matchTime = 0;
let shakeTrauma = 0;
let shakeClock = 0;
let pendingResult = null;
let pendingResultTime = 0;

function addShake(amount) {
  if (!inTitle) shakeTrauma = Math.min(1.0, Math.max(shakeTrauma, amount));
}
import { WORLD_SCALE, WIND_DIR, sampleWaveAtWorld, syncWaveDirection, setWaveWeather, resetWaveDirections } from "./waves.js";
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
// Narrow perspective limits mast parallax while preserving the previous framing.
const CAMERA_FOV = 20;
const CAMERA_DISTANCE_SCALE = Math.tan(THREE.MathUtils.degToRad(35 / 2)) /
  Math.tan(THREE.MathUtils.degToRad(CAMERA_FOV / 2));
const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 4 / 3, 1, 1400);
const camState = {
  targetX: 0,
  targetZ: 0,
  pitchDeg: 65,
  distance: 58 * CAMERA_DISTANCE_SCALE,
  fov: CAMERA_FOV,
  followPlayer: true,
  lookAheadFactor: 0.70,
  autoZoom: true,
};

let cameraWaveEnabled = true;
try { cameraWaveEnabled = localStorage.getItem("pirate-voxel-camera-wave") !== "off"; } catch (_) {}
let waveCameraOffset = 0;

function setCameraWaveEnabled(enabled) {
  cameraWaveEnabled = Boolean(enabled);
  try { localStorage.setItem("pirate-voxel-camera-wave", cameraWaveEnabled ? "on" : "off"); } catch (_) {}
  if (typeof playerShip !== "undefined") updateCameraImmediate();
}

const CAMERA_CLOSE_SHARE = 0.235;
const CAMERA_FAST_SHARE = 0.15;
const framingSamples = new WeakMap();

function effectiveFovDegrees() {
  if (camera.aspect >= 1) return camState.fov;
  const half = THREE.MathUtils.degToRad(camState.fov) * 0.5;
  return Math.min(72, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / Math.sqrt(Math.max(0.2, camera.aspect)))));
}

// Use neutral attitude so wave-induced pitch and roll do not make the camera pump.
function shipScreenExtent(ship) {
  const g = ship.hullMesh.geometry;
  let points = framingSamples.get(g);
  if (!points || points.children !== ship.hullMesh.children.length) {
    const list = [];
    for (const geo of [g, ...ship.hullMesh.children.map(c => c.geometry).filter(Boolean)]) {
      const pos = geo.attributes.position;
      if (!pos) continue;
      const step = Math.max(1, Math.floor(pos.count / 1200));
      for (let i = 0; i < pos.count; i += step) list.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      geo.computeBoundingBox();
    }
    // Cache extrema for each heading, including thin masts and bowsprits.
    const selectedGeometries = [g, ...ship.hullMesh.children.map(c => c.geometry).filter(Boolean)];
    list.length = 0;
    const basePitch = Math.PI * 65 / 180;
    for (const geo of selectedGeometries) {
      const pos = geo.attributes.position;
      if (!pos) continue;
      const selected = new Set();
      for (let angle = 0; angle < 64; angle++) {
        const t = angle / 64 * Math.PI * 2;
        const ax = Math.cos(t) * Math.sin(basePitch);
        const az = Math.sin(t) * Math.sin(basePitch);
        const ay = Math.cos(basePitch);
        let max = -Infinity, min = Infinity, hiIndex = 0, loIndex = 0;
        for (let i = 0; i < pos.count; i++) {
          const val = ax * pos.getX(i) + ay * pos.getY(i) + az * pos.getZ(i);
          if (val > max) { max = val; hiIndex = i; }
          if (val < min) { min = val; loIndex = i; }
        }
        selected.add(hiIndex);
        selected.add(loIndex);
      }
      for (const i of selected) list.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    }
    points = { list, children: ship.hullMesh.children.length };
    framingSamples.set(g, points);
  }
  const pitch = THREE.MathUtils.degToRad(camState.pitchDeg);
  const sn = Math.sin(ship.heading), cs = Math.cos(ship.heading);
  const cy = Math.cos(pitch), sy = Math.sin(pitch);
  let lo = Infinity, hi = -Infinity;
  const v = points.list;
  for (let i = 0; i < v.length; i += 3) {
    const up = v[i + 1] * cy - (-sn * v[i] + cs * v[i + 2]) * sy;
    if (up < lo) lo = up;
    if (up > hi) hi = up;
  }
  return hi > lo ? Math.max(2, hi - lo) : 10;
}

function cannonRange() {
  const c = CANNON_CFG;
  const t = (c.vVert + Math.sqrt(c.vVert * c.vVert + 2 * c.gravity * c.muzzleHeight)) / c.gravity;
  return c.vHoriz * t;
}

function cannonRangeVisible(distance) {
  const s = playerShip;
  const range = cannonRange() + 2;
  const pitch = THREE.MathUtils.degToRad(camState.pitchDeg);
  const halfV = Math.tan(THREE.MathUtils.degToRad(effectiveFovDegrees()) * 0.5);
  for (const side of [-1, 1]) {
    const x = Math.cos(s.heading) * side * range;
    const z = -Math.sin(s.heading) * side * range;
    const up = -z * Math.sin(pitch);
    const depth = distance + z * Math.cos(pitch);
    if (depth <= 0 || Math.abs(up) / (depth * halfV) > 0.88 ||
        Math.abs(x) / (depth * halfV * camera.aspect) > 0.88) return false;
  }
  return true;
}

function desiredCameraDistance() {
  const s = playerShip;
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(effectiveFovDegrees()) * 0.5);
  const close = shipScreenExtent(s) * 1.06 / (2 * tanHalf * CAMERA_CLOSE_SHARE);
  if (cannonRangeVisible(close)) return close;
  const q = THREE.MathUtils.clamp(Math.hypot(s.vx, s.vz) / Math.max(1, s.cfg?.vFull || 30), 0, 1);
  const fast = close * CAMERA_CLOSE_SHARE / CAMERA_FAST_SHARE;
  return THREE.MathUtils.lerp(close, fast, q * q * (3 - 2 * q));
}

let cameraPlayerX = 0, cameraPlayerZ = 0;
function updateGameplayCamera(dt, immediate = false) {
  const s = playerShip;
  if (camState.autoZoom) {
    const desired = desiredCameraDistance();
    camState.distance = immediate ? desired :
      camState.distance + (desired - camState.distance) * (1 - Math.exp(-dt * 2.2));
  }
  const speed = Math.hypot(s.vx, s.vz);
  const pitch = THREE.MathUtils.degToRad(camState.pitchDeg);
  const viewHeight = 2 * camState.distance * Math.tan(THREE.MathUtils.degToRad(effectiveFovDegrees()) * 0.5);
  const horizontalLimit = camera.aspect < 1 ? Math.max(0.35, camera.aspect * 1.15) : 1;
  const maxLead = viewHeight * 0.18 / Math.sin(pitch) * horizontalLimit;
  const lead = Math.min(speed * camState.lookAheadFactor, maxLead);
  const x = s.x - Math.sin(s.heading) * lead;
  const z = s.z - Math.cos(s.heading) * lead;
  const previousCameraPlayerX = cameraPlayerX;
  const previousCameraPlayerZ = cameraPlayerZ;
  cameraPlayerX = s.x;
  cameraPlayerZ = s.z;
  if (immediate) {
    camState.targetX = x;
    camState.targetZ = z;
  } else {
    // Compensate follow lag so the actual offset remains ahead of the ship.
    const smooth = 1 - Math.exp(-6.5 * dt);
    const movedX = s.x - previousCameraPlayerX;
    const movedZ = s.z - previousCameraPlayerZ;
    if (Math.hypot(movedX, movedZ) < 5) {
      camState.targetX += movedX;
      camState.targetZ += movedZ;
    }
    camState.targetX += (x - camState.targetX) * smooth;
    camState.targetZ += (z - camState.targetZ) * smooth;
  }
}

function updateCameraImmediate() {
  const pitchRad = THREE.MathUtils.degToRad(camState.pitchDeg);
  const dy = Math.sin(pitchRad) * camState.distance;
  const dz = Math.cos(pitchRad) * camState.distance;
  let fov = camState.fov;
  if (camera.aspect < 1) {
    const half = THREE.MathUtils.degToRad(fov) * 0.5;
    fov = Math.min(72, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / Math.sqrt(Math.max(0.2, camera.aspect)))));
  }
  camera.fov = fov;
  const amount = shakeTrauma * shakeTrauma * 0.65;
  const ox = Math.sin(shakeClock * 71.0) * amount;
  const oy = Math.cos(shakeClock * 89.0) * amount * 0.65 + (cameraWaveEnabled ? waveCameraOffset : 0);
  camera.position.set(camState.targetX + ox, dy + oy, camState.targetZ + dz);
  cameraWaveVisual.distance = camState.distance;
  cameraWaveVisual.targetX = camState.targetX;
  cameraWaveVisual.targetZ = camState.targetZ;
  // Keep the depth range useful after moving the camera farther away.
  camera.near = Math.max(1, camState.distance * 0.15);
  camera.far = camState.distance + 650;
  camera.lookAt(camState.targetX + ox, oy, camState.targetZ);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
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
const waterArt = createWaterArt(sea, seabed);
const islands = createIslands(scene, sea);
const weatherOverlay = createWeatherOverlay(scene, weatherCanvas);

const combat = createCombatSystem(scene, {
  onFeedback: addShake,
  onFloatingText: (txt, x, y, z, col) => spawnFloatingText(txt, x, y, z, col, false),
  onWaveBlocked: (x, y, z) => {
    if (activeMode === "play" && !inTitle && ui?.consumeWaveBlockText())
      spawnFloatingText("巨浪吞弹！", x, y, z, "#aef8ff", true);
  },
});

const aimPreview = createAimPreview(scene);
function refreshAimPreview(dt, force = false) {
  if (!ui) return;
  aimPreview.update(dt, playerShip, battle.enemies, simTime, currentWeather,
    activeMode === "play" && !inTitle && !isEnded(), screenToSeaWorld, force);
  // While the harpoon is hooked the red aim lines dominate the picture; fade them out.
  aimPreview.lines.material.opacity = harpoon.state.status === "hooked" ? 0.0 : 0.9;
}

const harpoon = createHarpoonSystem(scene, {
  onFeedback: addShake,
  onHook: (name, x, y, z) => spawnFloatingText(`钩住 ${name}！`, x, y + 2.2, z, "#ffe296", false),
});
harpoon.setView(camera, canvas);

const battle = createBattleManager(scene, combat, {
  onFeedback: addShake,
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
  setWaveWeather(currentWeather.id);
  syncWaveDirection(simTime);
  sea.uniforms.uAmpScale.value = currentWeather.ampScale;
  sea.uniforms.uSpeedScale.value = currentWeather.speedScale;
  sea.uniforms.uAmbientDark.value = currentWeather.ambientDark;
  seabed.uniforms.uAmbientDark.value = currentWeather.ambientDark;
  waterArt.setWeather(currentWeather.id);

  const bright = 1.0 - currentWeather.ambientDark * 0.65;
  sunLight.intensity = 1.38 * bright;
  hemiLight.intensity = 0.88 * bright;
  syncUiValues();
}

// --- Pixelation Pipeline ---
const initialTouch = window.matchMedia("(pointer: coarse)").matches || new URLSearchParams(location.search).has("touch");
const pixelPass = createPixelPipeline(renderer, initialTouch ? 4 : 3);

function handleResize() {
  const w = Math.max(1, window.innerWidth);
  const h = Math.max(1, window.innerHeight);
  renderer.setSize(w, h, false);
  weatherOverlay.resize(w, h);
  camera.aspect = w / h;
  if (typeof playerShip !== "undefined" && camState.followPlayer && camState.autoZoom) updateGameplayCamera(0, true);
  updateCameraImmediate();
  const { lowW, lowH } = pixelPass.resize(w, h);
  const el = document.getElementById("info-res");
  if (el) el.textContent = `${lowW}×${lowH} (1/${pixelPass.pixelScale})`;
}
window.addEventListener("resize", handleResize);

// --- Match Result Modal ---
function getMatchStats() {
  const st = combat.state.stats;
  let sunk = battle.state.totalSunk;
  if (battle.state.status === "defeat") {
    sunk += battle.enemies.filter((e) => e.sinking || e.dead).length;
  }
  return {
    sunk,
    fired: st.fired,
    hits: st.hits,
    accuracy: st.fired > 0 ? (st.hits / st.fired) * 100 : 0,
    blocked: st.blocked,
    enemyBlocked: Math.max(0, st.totalBlocked - st.blocked),
    harpoonKills: battle.state.harpoonKills,
    time: matchTime,
    hp: playerShip.hp,
  };
}

function showResultModal(result) {
  pendingResult = { result, stats: getMatchStats() };
  pendingResultTime = 1.8;
  ui?.clearInput();
  keys.clear();
  audio.play(result);
}

function displayResultModal() {
  if (!pendingResult) return;
  const { result, stats } = pendingResult;
  pendingResult = null;
  const modal = document.getElementById("result-modal");
  document.getElementById("result-title").textContent = result === "victory" ? "胜利！征服全部 4 波敌舰" : "战败！旗舰沉没";
  const secs = Math.floor(stats.time);
  const time = Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
  document.getElementById("result-desc").textContent =
    (result === "victory" ? "完成全部 4 波战斗" : "止步第 " + (battle.state.waveIndex + 1) + " 波") + " · 用时 " + time;
  const entries = [
    ["命中率", stats.accuracy.toFixed(1) + "%"],
    ["巨浪吞弹", String(stats.blocked)],
    ["鱼叉撞击击沉", String(stats.harpoonKills)],
    ["击沉敌船", String(stats.sunk)],
    ["命中 / 发射", stats.hits + " / " + stats.fired],
    ["敌弹被浪吞掉", String(stats.enemyBlocked)],
  ];
  const grid = document.getElementById("result-stats");
  grid.replaceChildren();
  for (const [label, value] of entries) {
    const item = document.createElement("div");
    item.className = "result-stat";
    const name = document.createElement("span");
    name.textContent = label;
    const val = document.createElement("b");
    val.textContent = value;
    item.append(name, val);
    grid.appendChild(item);
  }
  modal.classList.remove("hidden");
}

function hideResultModal() {
  pendingResult = null;
  const modal = document.getElementById("result-modal");
  if (modal) modal.classList.add("hidden");
}

// --- Modes & Presets ---
let simTime = 0;
let paused = false;
let activeMode = "play";

function resetMatch(startWave = 0) {
  activeMode = "play";
  hideResultModal();
  playerShip.resetVisuals();
  battle.state.harpoonKills = 0;
  battle.state.lastImpactDamage = 0;
  matchTime = 0;
  shakeTrauma = 0;
  waveCameraOffset = 0;
  for (const f of floatingTexts) f.el.remove();
  floatingTexts.length = 0;
  keys.clear();
  ui?.clearInput();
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
  if (camState.followPlayer) updateGameplayCamera(0, true);
  inTitle = false;
  if (ui) refreshMenus();
}

function applyPreset(name) {
  activeMode = name;
  inTitle = false;
  if (name !== "play") {
    playerShip.resetVisuals();
    showcaseBrig.resetVisuals();
    shakeTrauma = 0;
  }
  combat.reset();
  harpoon.reset();
  hideResultModal();

  if (name === "play") {
    camState.followPlayer = true;
    camState.pitchDeg = 65;
    camState.distance = 58 * CAMERA_DISTANCE_SCALE;
    camState.autoZoom = true;
    resetMatch(0);
  } else if (name === "shallow") {
    battle.clearEnemies();
    setWeather("sunny");
    camState.followPlayer = false;
    simTime = 0.0;
    camState.targetX = -60.0;
    camState.targetZ = 1.0;
    camState.pitchDeg = 65;
    camState.distance = 56 * CAMERA_DISTANCE_SCALE;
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
    camState.distance = 80 * CAMERA_DISTANCE_SCALE;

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
  ui?.refresh({ title: inTitle, help: helpOpen, paused: false });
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

function isEnded() {
  return activeMode === "play" && (battle.state.status === "victory" || battle.state.status === "defeat");
}
function canPlay() {
  return activeMode === "play" && !paused && !inTitle && !helpOpen && !isEnded();
}
function refreshMenus() {
  ui?.refresh({ title: inTitle, help: helpOpen, paused: paused && pauseOverlay && !inTitle && !helpOpen });
}
function autoHarpoon() {
  let tx = playerShip.x - Math.sin(playerShip.heading) * 25;
  let tz = playerShip.z - Math.cos(playerShip.heading) * 25;
  let bestD = HARPOON_CFG.range;
  for (const en of battle.enemies) {
    if (en.sinking || en.dead) continue;
    const d = Math.hypot(en.x - playerShip.x, en.z - playerShip.z);
    if (d < bestD) { bestD = d; tx = en.x; tz = en.z; }
  }
  return harpoon.fire(playerShip, tx, tz);
}
function startGame() {
  resetWaveDirections();
  syncWaveDirection(simTime);
  audio.unlock();
  inTitle = false;
  helpOpen = false;
  paused = false;
  pauseOverlay = false;
  applyPreset("play");
  ui?.resetTutorial();
  refreshMenus();
}
function setHelp(open) {
  helpOpen = Boolean(open);
  keys.clear();
  ui?.clearInput();
  refreshMenus();
}
function setPausedState(value, overlay = false) {
  paused = Boolean(value);
  pauseOverlay = paused && overlay;
  if (paused) { keys.clear(); ui?.clearInput(); }
  refreshMenus();
}
function togglePause() {
  if (inTitle || isEnded()) return;
  if (helpOpen) { setHelp(false); return; }
  setPausedState(!paused, true);
}
function showTitle() {
  hideResultModal();
  applyPreset("play");
  inTitle = true;
  helpOpen = false;
  paused = false;
  pauseOverlay = false;
  keys.clear();
  ui?.clearInput();
  document.getElementById("r1-hud").classList.add("hidden");
  refreshMenus();
}

canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !canPlay()) return;
  updateCameraImmediate();
  const pt = screenToSeaWorld(e.clientX, e.clientY);
  harpoon.fire(playerShip, pt.x, pt.z);
});
canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (canPlay()) harpoon.release(false);
});

// --- Keyboard Controls ---
const keys = new Set();
window.addEventListener("keydown", (e) => {
  const code = e.code;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(code)) e.preventDefault();
  if (keys.has(code) || e.repeat) return;
  if (code === "KeyM") { audio.toggle(); return; }
  if (code === "KeyH") { setHelp(!helpOpen); return; }
  if (helpOpen) {
    if (code === "Escape" || code === "KeyP") setHelp(false);
    return;
  }
  if (inTitle) {
    if (code === "Enter") startGame();
    return;
  }
  if (code === "Escape" || code === "KeyP") { togglePause(); return; }
  if (isEnded()) {
    if (code === "Enter") startGame();
    return;
  }
  if (paused) return;
  if (code === "F2") {
    document.getElementById("r1-hud").classList.toggle("hidden");
    return;
  }

  if (code === "KeyW" || code === "ArrowUp") {
    playerShip.setSailLevel(playerShip.sailLevel + 1);
  } else if (code === "KeyS" || code === "ArrowDown") {
    playerShip.setSailLevel(playerShip.sailLevel - 1);
  } else if (code === "KeyQ") {
    combat.fireBroadside(playerShip, -1);
  } else if (code === "KeyE") {
    combat.fireBroadside(playerShip, +1);
  } else if (code === "KeyF") {
    harpoon.release(false);
  } else if (code === "Space" && activeMode === "play") {
    autoHarpoon();
  } else if (code === "KeyT") {
    const idx = (WEATHER_ORDER.indexOf(currentWeather.id) + 1) % WEATHER_ORDER.length;
    setWeather(WEATHER_ORDER[idx]);
  } else if (e.key === "1") {
    applyPreset("shallow");
  } else if (e.key === "2") {
    applyPreset("megawave");
  } else if (e.key === "3") {
    applyPreset("play");
  }
  keys.add(code);
});
window.addEventListener("keyup", (e) => keys.delete(e.code));
function clearAllInput() {
  keys.clear();
  ui?.clearInput();
}
window.addEventListener("blur", clearAllInput);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearAllInput();
    if (!inTitle && !isEnded() && activeMode === "play") setPausedState(true, true);
  }
});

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

const hpElements = new Map();
function updateEnemyHpBars() {
  const layer = document.getElementById("hp-layer");
  if (!layer) return;
  const seen = new Set();
  const w = window.innerWidth, h = window.innerHeight;
  if (activeMode === "play") {
    for (const tgt of battle.enemies) {
      if (!tgt.group.visible || tgt.dead || tgt.sinking) continue;
      tmpProj.set(tgt.x, tgt.group.position.y + 6.5, tgt.z);
      tmpProj.project(camera);
      if (tmpProj.z > 1 || tmpProj.x < -1.1 || tmpProj.x > 1.1 || tmpProj.y < -1.1 || tmpProj.y > 1.1) continue;
      let item = hpElements.get(tgt);
      if (!item) {
        const el = document.createElement("div");
        el.className = "tgt-hp";
        const name = document.createElement("div");
        name.className = "tgt-name";
        const bar = document.createElement("div");
        bar.className = "tgt-bar";
        const fill = document.createElement("div");
        fill.className = "tgt-fill";
        bar.appendChild(fill);
        el.append(name, bar);
        layer.appendChild(el);
        item = { el, name, fill, hp: -1 };
        hpElements.set(tgt, item);
      }
      seen.add(tgt);
      item.el.style.left = ((tmpProj.x * 0.5 + 0.5) * w).toFixed(1) + "px";
      item.el.style.top = ((-tmpProj.y * 0.5 + 0.5) * h).toFixed(1) + "px";
      if (item.hp !== tgt.hp) {
        item.hp = tgt.hp;
        item.name.textContent = tgt.name + " " + tgt.hp + "/" + tgt.maxHp;
        item.fill.style.width = Math.round(tgt.hp / tgt.maxHp * 100) + "%";
      }
    }
  }
  for (const [tgt, item] of hpElements) {
    if (!seen.has(tgt)) {
      item.el.remove();
      hpElements.delete(tgt);
    }
  }
}

const enemyIndicators = createEnemyIndicators(camera);

function updateLiveHud() {
  enemyIndicators.update(battle.enemies, playerShip, activeMode === "play" && !inTitle && !isEnded());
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
    else if (hs.status === "retracting") harpEl.textContent = "收回中";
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
if (restartBtn) restartBtn.addEventListener("click", () => startGame());

const pitchInput = document.getElementById("ctrl-pitch");
if (pitchInput) pitchInput.addEventListener("input", () => { camState.pitchDeg = Number(pitchInput.value); updateCameraImmediate(); syncUiValues(); });
const distInput = document.getElementById("ctrl-dist");
if (distInput) distInput.addEventListener("input", () => { camState.autoZoom = false; camState.distance = Number(distInput.value); updateCameraImmediate(); syncUiValues(); });

const verifyBtn = document.getElementById("btn-verify");
if (verifyBtn) verifyBtn.addEventListener("click", () => {
  const res = runGpuJsWaveConsistencyTest(renderer, simTime || 12.345, currentWeather.ampScale, currentWeather.speedScale);
  const out = document.getElementById("verify-out");
  if (out) out.textContent = `${res.passed ? "PASS" : "FAIL"} | maxErrY=${res.maxErrY.toExponential(2)}`;
});

// --- Main Simulation Step ---
function stepSimulation(dt, manualInput = null) {
  simTime += dt;
  syncWaveDirection(simTime);
  const touch = ui?.touchState;
  const input = manualInput || {
    left: keys.has("KeyA") || keys.has("ArrowLeft") || Boolean(touch?.left),
    right: keys.has("KeyD") || keys.has("ArrowRight") || Boolean(touch?.right),
    reel: keys.has("KeyR") || Boolean(touch?.reel),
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

    if (camState.followPlayer) updateGameplayCamera(dt);
  } else {
    playerShip.updateBuoyancy(simTime, currentWeather);
    playerShip.wake?.rebuildGeometry(simTime, currentWeather.ampScale, currentWeather.speedScale);
    if (showcaseBrig.group.visible) showcaseBrig.updateBuoyancy(simTime, currentWeather);
  }

  combat.update(dt, simTime, currentWeather, [playerShip, ...battle.enemies], islands.obstacles);
  playerShip.tickEffects(dt, simTime, currentWeather);
  for (const e of battle.enemies) e.tickEffects(dt, simTime, currentWeather);
  if (showcaseBrig.group.visible) showcaseBrig.tickEffects(dt, simTime, currentWeather);
  if (activeMode === "play" && !isEnded() && !inTitle) matchTime += dt;
  const ct = playerShip.attitude.crossingT;
  let waveTarget = 0;
  if (ct >= 0 && ct < 1.85 && !playerShip.sinking) {
    waveTarget = 0.30 * Math.sin(Math.PI * ct / 1.85);
  }
  if (!inTitle && activeMode === "play" && currentWeather.id === "storm" && !playerShip.sinking) {
    waveTarget += 0.10 * Math.sin(simTime * 4.1) + 0.055 * Math.sin(simTime * 6.7 + 1.2);
  }
  if (inTitle || activeMode !== "play") waveTarget = 0;
  waveCameraOffset += (waveTarget - waveCameraOffset) * (1 - Math.exp(-dt * 10));
  shakeClock += dt;
  shakeTrauma = Math.max(0, shakeTrauma - dt * 1.25);
  if (pendingResult) {
    pendingResultTime -= dt;
    if (pendingResultTime <= 0) displayResultModal();
  }
  audio.update(currentWeather, dt, simTime);

  const bi = playerShip.boundaryIntensity;
  sea.uniforms.uBoundaryDark.value = bi;
  const weatherFog = baseFogColor.clone().lerp(nightFogColor, currentWeather.ambientDark);
  // Preserve the fog previously seen with the 35-degree camera at the same framing.
  scene.fog.density = (0.0012 + currentWeather.ambientDark * 0.0022 + bi * 0.011) / CAMERA_DISTANCE_SCALE;
  scene.fog.color.copy(weatherFog).lerp(warnFogColor, bi * 0.85);
  renderer.setClearColor(scene.fog.color, 1);

  seabed.update(simTime);
  sea.update(simTime, camState.targetX, camState.targetZ);
  islands.update(simTime);
  weatherOverlay.update(dt, currentWeather);
  updateCameraImmediate();
  refreshAimPreview(dt);
  updateFloatingTexts(dt);
  updateLiveHud();
  ui?.update(dt, input, {
    fired: combat.state.stats.fired,
    hooked: harpoon.state.status === "hooked",
    portCd: playerShip.portCd,
    stbdCd: playerShip.stbdCd,
    harpoon: harpoon.state.status,
  });
}

pixelPass.beforeRender.push(
  () => {
    const d = syncWaveDirection(simTime);
    sea.uniforms.uWaveDir.value.set(d.x, d.z);
  },
  (cam) => sea.fitToCamera(cam),
  (cam) => seabed.cull(cam)
);

function renderFrame() {
  syncWaveDirection(simTime);
  if (ui && (inTitle || activeMode !== "play" || isEnded() || playerShip.dead || playerShip.sinking))
    aimPreview.lines.visible = false;
  pixelPass.render(scene, camera);
}

let lastNow = performance.now();
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.max(0, Math.min(0.05, (now - lastNow) / 1000));
  lastNow = now;
  if (!paused && !helpOpen) stepSimulation(dt);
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
  aimPreview,
  islands,
  seabed,
  sea,
  weatherOverlay,
  get currentWeather() { return currentWeather; },
  setWeather,
  snapCamera() { updateGameplayCamera(0, true); updateCameraImmediate(); },
  applyPreset,
  resetMatch,
  setPaused(v) { setPausedState(v, false); },
  audio,
  waterArt,
  setCameraWaveEnabled,
  get cameraWave() { return { enabled: cameraWaveEnabled, offset: cameraWaveEnabled ? waveCameraOffset : 0, cameraY: camera.position.y }; },
  get ui() { return ui; },
  startGame,
  showTitle,
  setHelp,
  getMatchStats,
  get viewState() { return { inTitle, helpOpen, paused, shakeTrauma, pendingResult: Boolean(pendingResult), simTime }; },
  setTime(t) { simTime = t; syncWaveDirection(t); },
  setHudVisible(visible) {
    const hud = document.getElementById("r1-hud");
    if (hud) hud.classList.toggle("hidden", !visible);
  },
  setPlayHudVisible(visible) {
    ["play-hud", "top-hud", "hp-layer", "float-layer", "utility-bar", "tutorial", "enemy-indicators"].forEach((id) => {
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
    refreshAimPreview(0, true);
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
      harpoon.effects.ready,
      harpoon.voxReadyPromise,
      waterArt.ready,
      islands.ready,
      ...battle.enemies.map((e) => e.voxReadyPromise),
    ]);
    return {
      playerVox: playerShip.voxLoaded,
      particlesVox: combat.voxParticlesLoaded,
      enemyVoxCount: battle.enemies.filter((e) => e.voxLoaded).length,
        harpoonFx: harpoon.effects.loaded,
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
window.__R5__ = api;

ui = createGameUI({
  start: startGame,
  getCameraWave: () => cameraWaveEnabled,
  setCameraWave: setCameraWaveEnabled,
  showTitle,
  setHelp,
  isHelp: () => helpOpen,
  isTitle: () => inTitle,
  isPlay: () => activeMode === "play",
  canPlay,
  togglePause,
  resume: () => setPausedState(false),
  changeSail(delta) { playerShip.setSailLevel(playerShip.sailLevel + delta); },
  touchAction(action) {
    if (action === "port") combat.fireBroadside(playerShip, -1);
    else if (action === "stbd") combat.fireBroadside(playerShip, +1);
    else if (action === "harpoon") autoHarpoon();
    else if (action === "release") harpoon.release(false);
    else if (action === "stop") playerShip.setSailLevel(playerShip.sailLevel === 0 ? 1 : 0);
  },
  onTouchEnabled() {
    pixelPass.setPixelScale(4, Math.max(1, window.innerWidth), Math.max(1, window.innerHeight));
    syncUiValues();
  },
});
document.getElementById("r1-hud").classList.add("hidden");
handleResize();
showTitle();
playerShip.voxReadyPromise.then(() => {
  if (camState.followPlayer && camState.autoZoom) {
    updateGameplayCamera(0, true);
    updateCameraImmediate();
  }
});
renderFrame();
requestAnimationFrame(animate);

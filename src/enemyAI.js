import { navigateEnemy } from "./enemyNavigation.js";
import { obstacleContains } from "./hullCollision.js";
import { hullContact } from "./hullCollision.js";
import { createVoxelShip } from "./ship.js";
import { audio } from "./audio.js";
import { WORLD_SCALE } from "./waves.js";
import {
  MAP_HALF,
  ENEMY_SHIP_CFGS,
  WAVE_BATTLES,
  WAVE_INTERMISSION_SEC,
  WAVE_HEAL_RATIO,
  BOUNDARY_CFG,
  COLLISION_CFG,
} from "./balance.js";

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function createBattleManager(scene, combat, callbacks = {}) {
  const enemies = [];
  const pairCooldowns = new Map();

  const state = {
    waveIndex: 0,           // 0..3 -> Wave 1..4
    status: "fighting",     // "fighting" | "intermission" | "victory" | "defeat"
    intermissionTimer: 0,
    totalSunk: 0,
    impactEvents: 0,
    lastImpactDamage: 0,
    harpoonKills: 0,
  };

  function clearEnemies() {
    while (enemies.length) {
      enemies.pop().dispose();
    }
    pairCooldowns.clear();
  }

  function spawnWave(waveIdx, playerShip, weatherCallback) {
    clearEnemies();
    state.waveIndex = waveIdx;
    state.status = "fighting";
    const def = WAVE_BATTLES[waveIdx];
    if (!def) return;

    if (weatherCallback) weatherCallback(def.weather);

    const list = [];
    for (let i = 0; i < def.sloop; i++) list.push("sloop");
    for (let i = 0; i < def.brig; i++) list.push("brig");
    for (let i = 0; i < def.warship; i++) list.push("warship");

    list.forEach((type, idx) => {
      const cfg = ENEMY_SHIP_CFGS[type];
      const ang = (idx / Math.max(1, list.length)) * Math.PI * 2 + 0.55;
      const dist = 34 + (idx % 2) * 14;
      const sx = Math.max(-MAP_HALF + 32, Math.min(MAP_HALF - 32, playerShip.x + Math.cos(ang) * dist));
      const sz = Math.max(-MAP_HALF + 32, Math.min(MAP_HALF - 32, playerShip.z + Math.sin(ang) * dist));

      const ship = createVoxelShip(scene, {
        team: "enemy",
        cfg,
        enableWake: true,
        enableSplash: false,
      });
      ship.id = `enemy_${waveIdx}_${idx}`;
      ship.x = sx;
      ship.z = sz;
      ship.heading = Math.atan2(-(playerShip.x - sx), -(playerShip.z - sz));
      ship.setSailLevel(1);
      ship.aiSidePref = idx % 2 === 0 ? 1 : -1;
      ship.turnAroundActive = false;
      enemies.push(ship);
    });
  }

  function applyImpactDamage(shipA, shipB, impactSpeedUnits, hitX, hitY, hitZ) {
    if (impactSpeedUnits < COLLISION_CFG.speedThreshold) return 0;
    const key = shipB
      ? (shipA.id < shipB.id ? `${shipA.id}|${shipB.id}` : `${shipB.id}|${shipA.id}`)
      : `${shipA.id}|island`;
    if ((pairCooldowns.get(key) || 0) > 0) return 0;
    pairCooldowns.set(key, COLLISION_CFG.pairCooldown);

    // Kinetic energy formula from docs/balance.csv & mvp-spec.md
    const vRelPx = impactSpeedUnits / WORLD_SCALE;
    const mEff = shipB
      ? (shipA.mass * shipB.mass) / (shipA.mass + shipB.mass)
      : shipA.mass;
    const energy = 0.5 * mEff * vRelPx * vRelPx;
    const baseDmg = COLLISION_CFG.damageK * (energy / COLLISION_CFG.energyDiv);

    const harpoonImpact = Boolean(shipA.isDragged || (shipB && shipB.isDragged));
    const dealTo = (s) => {
      if (s.sinking || s.dead) return 0;
      let mult = 1.0;
      if (s.isDragged) mult *= COLLISION_CFG.draggedMult;
      if (s.team === "player") mult *= COLLISION_CFG.playerTakenMult;
      const dmg = Math.max(1, Math.round(baseDmg * mult));
      s.takeDamage(dmg);
      if (harpoonImpact && s.team === "enemy" && s.sinking) state.harpoonKills++;
      if (callbacks.onFloatingText) {
        callbacks.onFloatingText(`撞击 -${dmg}`, s.x, s.group.position.y + 3.0, s.z, s.team === "player" ? "#ff6b6b" : "#ffae42");
      }
      return dmg;
    };

    const dA = dealTo(shipA);
    const dB = shipB ? dealTo(shipB) : 0;
    combat.spawnHitExplosion(hitX, hitY, hitZ, 1.45);
    audio.play("impact");
    callbacks.onFeedback?.(0.7);
    state.impactEvents++;
    state.lastImpactDamage = Math.max(dA, dB);
    return state.lastImpactDamage;
  }

  function stepEnemyAI(enemy, dt, playerShip, obstacles, t, weather) {
    if (enemy.sinking || enemy.dead) {
      enemy.stepPhysics(dt, { left: false, right: false }, obstacles, t, weather);
      return;
    }

    const turnMargin = BOUNDARY_CFG.enemyTurnMargin; // 20.0 u (200 world px)
    const innerEdge = MAP_HALF - turnMargin;
    let desiredHeading = enemy.heading;
    let sail = 1;

    // 1) Highest priority: active turnaround within 200 px of map boundary
    if (Math.abs(enemy.x) > innerEdge || Math.abs(enemy.z) > innerEdge) {
      enemy.turnAroundActive = true;
      desiredHeading = Math.atan2(enemy.x, enemy.z); // point back toward (0,0) since fwd = (-sinH, -cosH)
      sail = 2;
    } else {
      enemy.turnAroundActive = false;
      const dx = playerShip.x - enemy.x;
      const dz = playerShip.z - enemy.z;
      const dist = Math.hypot(dx, dz) || 1e-4;
      const toPlayerHeading = Math.atan2(-dx, -dz);

      const detectR = weather.aiDetectRadius ?? 110.0;
      if (dist > detectR) {
        // Patrol slowly toward center
        desiredHeading = Math.atan2(enemy.x, enemy.z);
        sail = 1;
      } else if (dist > 26.0) {
        // Chase player
        desiredHeading = toPlayerHeading;
        sail = 2;
      } else if (dist < 13.0) {
        // Too close: peel away to avoid ramming
        desiredHeading = toPlayerHeading + enemy.aiSidePref * 1.15;
        sail = 2;
      } else {
        // Broadside orbit range: align perpendicular to player
        desiredHeading = toPlayerHeading + enemy.aiSidePref * (Math.PI * 0.48);
        sail = 1;
      }

      // 3) Broadside firing when player is near port or starboard arc within range
      if (dist <= 31.0 && !playerShip.sinking && !playerShip.dead) {
        let landBetween = false;
        for (const o of obstacles) {
          const rx = playerShip.x - enemy.x, rz = playerShip.z - enemy.z;
          const len2 = rx * rx + rz * rz;
          const q = len2 > 0 ? Math.max(0, Math.min(1, ((o.x-enemy.x)*rx+(o.z-enemy.z)*rz)/len2)) : 0;
          if (Math.hypot(enemy.x+rx*q-o.x, enemy.z+rz*q-o.z) > o.radius) continue;
          for (let k=1; k<8; k++) {
            if (obstacleContains(o, enemy.x+rx*k/8, enemy.z+rz*k/8)) { landBetween=true; break; }
          }
          if (landBetween) break;
        }
        const rightX = Math.cos(enemy.heading);
        const rightZ = -Math.sin(enemy.heading);
        const nx = dx / dist;
        const nz = dz / dist;
        const sideDot = nx * rightX + nz * rightZ;
        if (!landBetween && sideDot > 0.72) {
          combat.fireBroadside(enemy, +1);
        } else if (!landBetween && sideDot < -0.72) {
          combat.fireBroadside(enemy, -1);
        }
      }
    }

    // Navigation also applies near map boundaries.
    const navDistance = enemy.turnAroundActive ? 40 :
      Math.max(26, Math.min(60, Math.hypot(playerShip.x - enemy.x, playerShip.z - enemy.z)));
    const targetX = enemy.x - Math.sin(desiredHeading) * navDistance;
    const targetZ = enemy.z - Math.cos(desiredHeading) * navDistance;
    const nav = navigateEnemy(enemy, dt, desiredHeading, sail, obstacles, targetX, targetZ);
    desiredHeading = nav.heading;
    sail = nav.sail;
    const diff = wrapAngle(desiredHeading - enemy.heading);
    const input = { left: diff > 0.10, right: diff < -0.10, reverse: nav.reverse, unstick: nav.reverse };
    enemy.setSailLevel(sail);
    enemy.stepPhysics(dt, input, obstacles, t, weather, {
      onIslandImpact: (s, obs, impactSpd, hx, hy, hz) => {
        applyImpactDamage(s, null, impactSpd, hx, hy, hz);
      },
    });
  }

  function resolveShipToShipCollisions(allShips) {
    for (let i = 0; i < allShips.length; i++) {
      const a = allShips[i];
      if (a.sinking || a.dead || !a.group.visible) continue;
      for (let j = i + 1; j < allShips.length; j++) {
        const b = allShips[j];
        if (b.sinking || b.dead || !b.group.visible) continue;

        const contact = hullContact(a, b);
        if (contact.overlap > 0) {
          const { nx, nz, overlap } = contact;
          const invA = 1 / a.mass;
          const invB = 1 / b.mass;
          const invSum = invA + invB;

          a.x -= nx * overlap * (invA / invSum);
          a.z -= nz * overlap * (invA / invSum);
          b.x += nx * overlap * (invB / invSum);
          b.z += nz * overlap * (invB / invSum);

          const rvx = b.vx - a.vx;
          const rvz = b.vz - a.vz;
          const vn = rvx * nx + rvz * nz;
          if (vn < 0) {
            const impactSpd = -vn;
            const impulse = -(1 + COLLISION_CFG.restitution) * vn / invSum;
            a.vx -= impulse * invA * nx;
            a.vz -= impulse * invA * nz;
            b.vx += impulse * invB * nx;
            b.vz += impulse * invB * nz;
            applyImpactDamage(
              a, b, impactSpd,
              (a.x + b.x) * 0.5,
              Math.max(a.group.position.y, b.group.position.y) + 0.6,
              (a.z + b.z) * 0.5
            );
          }
        }
      }
    }
  }

  function update(dt, t, playerShip, obstacles, weather, weatherCallback) {
    // Tick pair collision cooldowns
    for (const [k, v] of pairCooldowns.entries()) {
      if (v - dt <= 0) pairCooldowns.delete(k);
      else pairCooldowns.set(k, v - dt);
    }

    if (state.status === "victory" || state.status === "defeat") {
      for (const e of enemies) {
        if (e.sinking && !e.dead) e.stepPhysics(dt, { left: false, right: false }, obstacles, t, weather);
      }
      return;
    }

    if (playerShip.hp <= 0 || playerShip.dead) {
      state.status = "defeat";
      if (callbacks.onMatchEnd) callbacks.onMatchEnd("defeat");
      return;
    }

    for (const e of enemies) {
      stepEnemyAI(e, dt, playerShip, obstacles, t, weather);
    }

    resolveShipToShipCollisions([playerShip, ...enemies]);

    // Check wave completion
    let alive = 0;
    for (const e of enemies) {
      if (!e.sinking && !e.dead) alive++;
    }
    const sunkThisWave = enemies.length - alive;

    if (state.status === "fighting" && enemies.length > 0 && alive === 0) {
      state.totalSunk += sunkThisWave;
      if (state.waveIndex + 1 >= WAVE_BATTLES.length) {
        state.status = "victory";
        if (callbacks.onMatchEnd) callbacks.onMatchEnd("victory");
      } else {
        state.status = "intermission";
        state.intermissionTimer = WAVE_INTERMISSION_SEC;
        // Heal player 15% between waves
        const heal = Math.round(playerShip.maxHp * WAVE_HEAL_RATIO);
        playerShip.hp = Math.min(playerShip.maxHp, playerShip.hp + heal);
        if (callbacks.onFloatingText) {
          callbacks.onFloatingText(`波次清空！回复 +${heal} HP`, playerShip.x, playerShip.group.position.y + 3.5, playerShip.z, "#7fe8d8");
        }
      }
    } else if (state.status === "intermission") {
      state.intermissionTimer -= dt;
      if (state.intermissionTimer <= 0) {
        spawnWave(state.waveIndex + 1, playerShip, weatherCallback);
      }
    }
  }

  return {
    enemies,
    state,
    spawnWave,
    clearEnemies,
    applyImpactDamage,
    update,
    get aliveCount() {
      return enemies.filter((e) => !e.sinking && !e.dead).length;
    },
  };
}

(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function normAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  class Ship {
    constructor(typeKey, x, y, angle, isPlayer) {
      const spec = PV.SHIP_TYPES[typeKey];
      this.typeKey = typeKey;
      this.spec = spec;
      this.isPlayer = !!isPlayer;
      this.x = x;
      this.y = y;
      this.vx = 0;
      this.vy = 0;
      this.angle = angle || 0;
      this.angVel = 0;
      this.throttle = isPlayer ? 0.35 : 0.7;

      this.hp = spec.maxHp;
      this.maxHp = spec.maxHp;
      this.radius = spec.radius;
      this.mass = spec.mass;
      this.dead = false;
      this.sinking = false;
      this.sinkTimer = 0;
      this.hitFlash = 0;

      this.portCd = 0;
      this.starboardCd = 0;
      this.queuedShots = [];

      // Wave state
      this.z = 0;
      this.tiltX = 0;
      this.tiltY = 0;

      // Wake trail
      this.wakeTimer = 0;
      this.wakes = [];

      // Harpoon / slam tracking
      this.hookedBy = null;
      this.flungTimer = 0;
      this.slamCooldown = 0;

      // AI state
      this.aiState = 'patrol';
      this.aiTimer = 0;
      this.aiOrbitDir = Math.random() < 0.5 ? 1 : -1;
      this.patrolAngle = Math.random() * Math.PI * 2;
    }

    fireBroadside(side, game) {
      // side: -1 = port (left), +1 = starboard (right)
      if (this.sinking || this.dead) return false;
      if (side < 0 && this.portCd > 0) return false;
      if (side > 0 && this.starboardCd > 0) return false;

      if (side < 0) this.portCd = this.spec.cannonCooldown;
      else this.starboardCd = this.spec.cannonCooldown;

      const count = this.spec.cannonsPerSide;
      for (let i = 0; i < count; i++) {
        const frac = count > 1 ? i / (count - 1) - 0.5 : 0;
        this.queuedShots.push({
          delay: i * 0.032 + Math.random() * 0.015,
          side,
          alongOffset: frac * (this.radius * 1.45),
        });
      }

      // Slight recoil opposite to broadside
      const fireAngle = this.angle + side * Math.PI * 0.5;
      this.vx -= Math.cos(fireAngle) * 14;
      this.vy -= Math.sin(fireAngle) * 14;
      if (this.isPlayer) game.addShake(4.5);
      return true;
    }

    spawnSingleCannonball(shot, game) {
      const side = shot.side;
      const ca = Math.cos(this.angle);
      const sa = Math.sin(this.angle);
      const fireAngle = this.angle + side * Math.PI * 0.5 + (Math.random() - 0.5) * 0.13;

      const mx = this.x + ca * shot.alongOffset + Math.cos(fireAngle) * (this.radius * 0.6);
      const my = this.y + sa * shot.alongOffset + Math.sin(fireAngle) * (this.radius * 0.6);
      const mz = Math.max(4, this.z) + 12;

      const spd = this.spec.cannonSpeed * (0.93 + Math.random() * 0.15);
      const vx = this.vx * 0.35 + Math.cos(fireAngle) * spd;
      const vy = this.vy * 0.35 + Math.sin(fireAngle) * spd;
      // Low-to-mid arc so rolling wave walls genuinely intercept cannonballs!
      const vz = this.spec.cannonVz * (0.82 + Math.random() * 0.36);

      game.cannonballs.push({
        owner: this,
        isPlayer: this.isPlayer,
        x: mx,
        y: my,
        z: mz,
        vx,
        vy,
        vz,
        damage: this.spec.cannonDamage,
        age: 0,
        trail: [],
      });

      // Puffy white gunsmoke + muzzle flash
      for (let k = 0; k < 4; k++) {
        game.spawnParticle({
          x: mx + (Math.random() - 0.5) * 6,
          y: my + (Math.random() - 0.5) * 6,
          z: mz + (Math.random() - 0.5) * 3,
          vx: Math.cos(fireAngle) * (35 + Math.random() * 45) + this.vx * 0.3,
          vy: Math.sin(fireAngle) * (35 + Math.random() * 45) + this.vy * 0.3,
          vz: 8 + Math.random() * 14,
          size: 5 + Math.random() * 5,
          life: 0.45 + Math.random() * 0.3,
          color: k === 0 ? '#ffd166' : '#f1f5f9',
          type: 'smoke',
        });
      }

      if (this.isPlayer || Math.hypot(this.x - game.player.x, this.y - game.player.y) < 550) {
        PV.Audio.playCannon();
      }
    }

    damage(amount, game, reason) {
      if (this.sinking || this.dead) return;
      this.hp = Math.max(0, this.hp - amount);
      this.hitFlash = 0.16;

      // Wood splinters
      for (let i = 0; i < 6; i++) {
        const a = Math.random() * Math.PI * 2;
        const s = 30 + Math.random() * 75;
        game.spawnParticle({
          x: this.x,
          y: this.y,
          z: this.z + 10,
          vx: Math.cos(a) * s,
          vy: Math.sin(a) * s,
          vz: 35 + Math.random() * 50,
          size: 2.5 + Math.random() * 2,
          life: 0.55 + Math.random() * 0.35,
          color: i % 2 === 0 ? '#a86b3a' : '#ffd166',
          type: 'debris',
        });
      }

      if (this.hp <= 0) {
        this.sinking = true;
        this.sinkTimer = 0;
        if (!this.isPlayer) {
          game.stats.kills++;
          game.spawnText(this.x, this.y - 30, reason === 'slam' ? '撞沉敌舰!' : '击沉敌舰!', '#ffd166');
        }
        game.addShake(this.isPlayer ? 12 : 7);
        // Fiery explosion burst
        for (let i = 0; i < 18; i++) {
          const a = Math.random() * Math.PI * 2;
          const s = 25 + Math.random() * 110;
          game.spawnParticle({
            x: this.x + (Math.random() - 0.5) * 16,
            y: this.y + (Math.random() - 0.5) * 16,
            z: this.z + 12,
            vx: Math.cos(a) * s,
            vy: Math.sin(a) * s,
            vz: 40 + Math.random() * 75,
            size: 5 + Math.random() * 6,
            life: 0.55 + Math.random() * 0.55,
            color: i % 3 === 0 ? '#ff6b35' : i % 3 === 1 ? '#ffd166' : '#475569',
            type: 'fire',
          });
        }
        PV.Audio.playHit(true);
      }
    }

    update(dt, input, game) {
      if (this.dead) return;

      if (this.hitFlash > 0) this.hitFlash -= dt;
      if (this.portCd > 0) this.portCd = Math.max(0, this.portCd - dt);
      if (this.starboardCd > 0) this.starboardCd = Math.max(0, this.starboardCd - dt);
      if (this.slamCooldown > 0) this.slamCooldown = Math.max(0, this.slamCooldown - dt);
      if (this.hookedBy) this.flungTimer = 1.6;
      else if (this.flungTimer > 0) this.flungTimer = Math.max(0, this.flungTimer - dt);

      // Process staggered broadside queue
      for (let i = this.queuedShots.length - 1; i >= 0; i--) {
        this.queuedShots[i].delay -= dt;
        if (this.queuedShots[i].delay <= 0) {
          this.spawnSingleCannonball(this.queuedShots[i], game);
          this.queuedShots.splice(i, 1);
        }
      }

      if (this.sinking) {
        this.sinkTimer += dt;
        this.vx *= Math.pow(0.25, dt);
        this.vy *= Math.pow(0.25, dt);
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        this.z -= dt * 16;
        if (this.sinkTimer > 1.8) {
          this.dead = true;
        }
        return;
      }

      // Apply sailing controls (throttle & rudder)
      let steer = 0;
      if (input) {
        if (typeof input.throttleDelta === 'number' && input.throttleDelta !== 0) {
          this.throttle = clamp(this.throttle + input.throttleDelta * dt * 1.15, -0.35, 1.0);
        } else if (typeof input.targetThrottle === 'number') {
          this.throttle += (input.targetThrottle - this.throttle) * Math.min(1, dt * 3.5);
        }
        steer = clamp(input.steer || 0, -1, 1);
      }

      const ca = Math.cos(this.angle);
      const sa = Math.sin(this.angle);

      // Forward & lateral velocity decomposition (for realistic naval keel drag + drift!)
      const vForward = this.vx * ca + this.vy * sa;
      const vLateral = -this.vx * sa + this.vy * ca;

      // Speed-dependent rudder turn rate (plus small base authority so you never stall)
      const speedFactor = 0.28 + 0.72 * clamp(Math.abs(vForward) / 115, 0, 1);
      const turnDir = vForward < -20 ? -1 : 1;
      const targetAngVel = steer * this.spec.turnRate * speedFactor * turnDir;
      this.angVel += (targetAngVel - this.angVel) * Math.min(1, dt * 5.2);
      this.angle = normAngle(this.angle + this.angVel * dt);

      // Sail thrust with slight wind bonus (wind blows toward SE)
      const windDot = Math.cos(this.angle - game.windAngle);
      const windBonus = 1.0 + windDot * 0.14;
      const thrust =
        this.throttle >= 0
          ? this.throttle * this.spec.maxThrust * windBonus
          : this.throttle * this.spec.reverseThrust;

      // Recompute basis after turn
      const nca = Math.cos(this.angle);
      const nsa = Math.sin(this.angle);
      let nf = this.vx * nca + this.vy * nsa + thrust * dt;
      let nl = -this.vx * nsa + this.vy * nca;

      // Separate forward drag (low -> keeps momentum) and lateral keel drag (higher -> grippy yet driftable!)
      nf *= Math.exp(-this.spec.forwardDrag * dt);
      nl *= Math.exp(-this.spec.lateralDrag * dt);

      this.vx = nca * nf - nsa * nl;
      this.vy = nsa * nf + nca * nl;

      this.x += this.vx * dt;
      this.y += this.vy * dt;

      // Soft world boundary pushback
      const margin = 90;
      const W = PV.WORLD.width;
      const H = PV.WORLD.height;
      if (this.x < margin) { this.x = margin; this.vx = Math.abs(this.vx) * 0.5; }
      if (this.x > W - margin) { this.x = W - margin; this.vx = -Math.abs(this.vx) * 0.5; }
      if (this.y < margin) { this.y = margin; this.vy = Math.abs(this.vy) * 0.5; }
      if (this.y > H - margin) { this.y = H - margin; this.vy = -Math.abs(this.vy) * 0.5; }

      // Wave bobbing & tilt from ocean height field
      const slope = PV.Waves.getSlope(this.x, this.y, game.time, game.weather);
      const targetZ = slope.h * 0.55;
      this.z += (targetZ - this.z) * Math.min(1, dt * 8);
      this.tiltX += (clamp(-slope.dx * 14, -1.8, 1.8) - this.tiltX) * Math.min(1, dt * 6);
      this.tiltY += (clamp(-slope.dy * 14, -1.8, 1.8) - this.tiltY) * Math.min(1, dt * 6);

      // Wake trail foam
      const spd = Math.hypot(this.vx, this.vy);
      this.wakeTimer += dt;
      if (spd > 28 && this.wakeTimer >= 0.055) {
        this.wakeTimer = 0;
        const sternX = this.x - nca * (this.radius * 0.78);
        const sternY = this.y - nsa * (this.radius * 0.78);
        this.wakes.push({
          x: sternX,
          y: sternY,
          nx: -nsa,
          ny: nca,
          spread: this.radius * 0.42,
          age: 0,
          maxAge: 1.05,
        });
      }
      for (let i = this.wakes.length - 1; i >= 0; i--) {
        this.wakes[i].age += dt;
        this.wakes[i].spread += dt * 22;
        if (this.wakes[i].age >= this.wakes[i].maxAge) {
          this.wakes.splice(i, 1);
        }
      }
    }

    updateAI(dt, game) {
      const player = game.player;
      if (this.sinking || this.dead || !player || player.dead) return { steer: 0, targetThrottle: 0.3 };

      const dx = player.x - this.x;
      const dy = player.y - this.y;
      const dist = Math.hypot(dx, dy) || 1;
      const angToPlayer = Math.atan2(dy, dx);

      let desiredAngle = angToPlayer;
      let targetThrottle = 0.75;

      // 1. Island avoidance vector (highest priority unless hooked)
      let avoidX = 0;
      let avoidY = 0;
      for (let i = 0; i < game.islands.length; i++) {
        const isl = game.islands[i];
        const ix = this.x - isl.x;
        const iy = this.y - isl.y;
        const id = Math.hypot(ix, iy) || 1;
        const safe = isl.radius + this.radius + 95;
        if (id < safe) {
          const w = (safe - id) / safe;
          avoidX += (ix / id) * w * 2.4;
          avoidY += (iy / id) * w * 2.4;
        }
      }

      if (Math.hypot(avoidX, avoidY) > 0.35) {
        desiredAngle = Math.atan2(avoidY, avoidX);
        targetThrottle = 0.85;
      } else if (dist > 290) {
        // Approach player
        desiredAngle = angToPlayer;
        targetThrottle = 0.9;
      } else if (dist < 130) {
        // Too close: peel away into broadside orbit
        desiredAngle = angToPlayer + this.aiOrbitDir * Math.PI * 0.65;
        targetThrottle = 0.85;
      } else {
        // Broadside engagement zone! Orbit perpendicular to player to line up cannons
        desiredAngle = angToPlayer + this.aiOrbitDir * Math.PI * 0.5;
        targetThrottle = 0.72;
      }

      // Check if player is in port (-1) or starboard (+1) firing arc
      if (dist < 320 && !player.sinking) {
        const relAngle = normAngle(angToPlayer - this.angle);
        if (Math.abs(relAngle - Math.PI * 0.5) < 0.38 && this.starboardCd <= 0) {
          this.fireBroadside(1, game);
        } else if (Math.abs(relAngle + Math.PI * 0.5) < 0.38 && this.portCd <= 0) {
          this.fireBroadside(-1, game);
        }
      }

      const diff = normAngle(desiredAngle - this.angle);
      const steer = clamp(diff * 2.0, -1, 1);
      return { steer, targetThrottle };
    }
  }

  PV.Ship = Ship;
})(window);

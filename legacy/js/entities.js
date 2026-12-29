(function (global) {
  'use strict';
  const PV = (global.PV = global.PV || {});
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function normAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function closestOnSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
    return { x: ax + dx * t, y: ay + dy * t };
  }

  const G = PV.Geometry = {
    clamp, normAngle, closestOnSegment,
    capsule(s) {
      const half = Math.max(0, s.spec.length * 0.5 - s.spec.beam * 0.5);
      const cx = Math.cos(s.angle) * half, cy = Math.sin(s.angle) * half;
      return { ax: s.x - cx, ay: s.y - cy, bx: s.x + cx, by: s.y + cy, r: s.spec.beam * 0.5 };
    },
    pointDistance(s, x, y) {
      const c = this.capsule(s);
      const p = closestOnSegment(x, y, c.ax, c.ay, c.bx, c.by);
      return Math.hypot(x - p.x, y - p.y) - c.r;
    },
    // 返回从 a 指向 b 的法线和重叠量。b 为圆形障碍时传 island。
    contact(a, b, island) {
      const A = this.capsule(a);
      let p, q, rb;
      if (island) {
        q = { x: b.x, y: b.y };
        p = closestOnSegment(b.x, b.y, A.ax, A.ay, A.bx, A.by);
        rb = b.radius;
      } else {
        const B = this.capsule(b);
        rb = B.r;
        // 求两条线段间的最近距离，包含相交情况。
        const rx = A.bx - A.ax, ry = A.by - A.ay;
        const sx = B.bx - B.ax, sy = B.by - B.ay;
        const den = rx * sy - ry * sx;
        let best = Infinity;
        const candidates = [];
        if (Math.abs(den) > 1e-6) {
          const qx = B.ax - A.ax, qy = B.ay - A.ay;
          const t = (qx * sy - qy * sx) / den;
          const u = (qx * ry - qy * rx) / den;
          if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
            const hit = { x: A.ax + rx * t, y: A.ay + ry * t };
            candidates.push([hit, hit]);
          }
        }
        for (const pt of [{x:A.ax,y:A.ay},{x:A.bx,y:A.by}]) {
          candidates.push([pt, closestOnSegment(pt.x, pt.y, B.ax, B.ay, B.bx, B.by)]);
        }
        for (const pt of [{x:B.ax,y:B.ay},{x:B.bx,y:B.by}]) {
          candidates.push([closestOnSegment(pt.x, pt.y, A.ax, A.ay, A.bx, A.by), pt]);
        }
        for (const pair of candidates) {
          const d = Math.hypot(pair[1].x - pair[0].x, pair[1].y - pair[0].y);
          if (d < best) { best = d; p = pair[0]; q = pair[1]; }
        }
      }
      let dx = q.x - p.x, dy = q.y - p.y;
      let d = Math.hypot(dx, dy);
      const overlap = A.r + rb - d;
      if (overlap <= 0) return null;
      if (d < 1e-5) {
        dx = b.x - a.x; dy = b.y - a.y;
        d = Math.hypot(dx, dy);
        if (d < 1e-5) { dx = 1; dy = 0; d = 1; }
      }
      return { nx: dx / d, ny: dy / d, overlap, x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    },
  };

  let nextId = 1;
  class Ship {
    constructor(typeKey, x, y, angle, isPlayer) {
      const spec = PV.SHIP_TYPES[typeKey];
      this.id = nextId++;
      this.typeKey = typeKey;
      this.spec = spec;
      this.isPlayer = !!isPlayer;
      this.x = x; this.y = y;
      this.vx = 0; this.vy = 0;
      this.angle = angle || 0;
      this.angVel = 0;
      this.sail = isPlayer ? 1 : 0;
      this.power = 0.55;

      this.hp = spec.maxHp;
      this.maxHp = spec.maxHp;
      this.radius = spec.radius;
      this.mass = spec.mass;
      this.dead = false;
      this.sinking = false;
      this.sinkTimer = 0;
      this.hitFlash = 0;
      this.hpBarTimer = 0;
      this.invulnerable = 0;
      this.invulnerableSalvo = null;

      this.portCd = 0;
      this.starboardCd = 0;
      this.queuedShots = [];
      this.warning = null;

      this.z = 0;
      this.tiltX = 0;
      this.tiltY = 0;
      this.roll = 0;

      this.wakeTimer = 0;
      this.wakes = [];

      this.hookedBy = null;
      this.hookTimer = 0;
      this.flungTimer = 0;
      this.swingTimer = 0;

      this.aiState = 'patrol';
      this.previousState = 'approach';
      this.aiTimer = 0;
      this.repositionTimer = 0;
      this.reactionTimer = -1;
      this.escapeTimer = 0;
      this.aiOrbitDir = Math.random() < 0.5 ? 1 : -1;
      this.patrolAngle = Math.random() * Math.PI * 2;
      this.homeX = x;
      this.homeY = y;
      this.patrolTarget = null;
      this.attackToken = false;
    }

    changeSail(delta) {
      this.sail = clamp(this.sail + delta, -1, 2);
    }

    setState(state) {
      if (this.aiState === state) return;
      this.aiState = state;
      this.aiTimer = 0;
      if (state !== 'broadside' && state !== 'approach') {
        // 离开交战状态时释放攻击令牌；重新装填前的预警也要取消。
        if (state === 'flee' || state === 'hooked' || state === 'sinking') {
          this.warning = null;
          this.attackToken = false;
        }
      }
    }

    fireBroadside(side, game, lead = 0) {
      if (this.sinking || this.dead) return false;
      const cd = side < 0 ? this.portCd : this.starboardCd;
      if (cd > 0) {
        if (this.isPlayer) game.reloadDenied(side);
        return false;
      }
      if (side < 0) this.portCd = this.spec.cannonCooldown;
      else this.starboardCd = this.spec.cannonCooldown;

      const count = this.spec.cannonsPerSide;
      const salvo = this.id + ':' + (game.salvoId = (game.salvoId || 0) + 1);
      for (let i = 0; i < count; i++) {
        const frac = count > 1 ? i / (count - 1) - 0.5 : 0;
        this.queuedShots.push({
          delay: i * PV.CANNON.interval,
          side, frac, lead, salvo,
          alongOffset: frac * this.spec.length * 0.68,
        });
      }
      return true;
    }

    spawnSingleCannonball(shot, game) {
      const side = shot.side;
      const ca = Math.cos(this.angle), sa = Math.sin(this.angle);
      const rad = Math.PI / 180;
      const spread = (Math.random() * 2 - 1) * (PV.CANNON.spreadDeg - PV.CANNON.fanDeg);
      const fireAngle = this.angle + side * Math.PI * 0.5 +
        (shot.frac * 2 * PV.CANNON.fanDeg + spread) * rad + (shot.lead || 0);
      const sideAngle = this.angle + side * Math.PI * 0.5;
      const mx = this.x + ca * shot.alongOffset + Math.cos(sideAngle) * this.spec.beam * 0.55;
      const my = this.y + sa * shot.alongOffset + Math.sin(sideAngle) * this.spec.beam * 0.55;
      const mz = PV.CANNON.muzzleHeight;
      const spd = this.spec.cannonSpeed * (1 + (Math.random() * 2 - 1) * PV.CANNON.speedVariation);

      game.cannonballs.push({
        owner: this, isPlayer: this.isPlayer, salvo: shot.salvo,
        x: mx, y: my, z: mz,
        vx: this.vx + Math.cos(fireAngle) * spd,
        vy: this.vy + Math.sin(fireAngle) * spd,
        vz: this.spec.cannonVz,
        damage: this.spec.cannonDamage,
        age: 0, traveled: 0, trail: [],
      });
      if (this.isPlayer) game.stats.fired++;
      else game.stats.enemyFired++;

      game.spawnEffect('fx_muzzle_flash', mx, my, Math.max(mz, this.z + 6), { angle: fireAngle });
      game.spawnEffect('fx_cannon_smoke', mx, my, Math.max(mz, this.z + 6), {
        vx: Math.cos(fireAngle) * 35 + this.vx * 0.3,
        vy: Math.sin(fireAngle) * 35 + this.vy * 0.3,
        angle: 0,
      });

      if (this.isPlayer || Math.hypot(this.x - game.player.x, this.y - game.player.y) < 550) {
        PV.Audio.playCannon();
      }
    }

    damage(amount, game, reason, salvo) {
      if (this.sinking || this.dead || amount <= 0) return false;
      if (this.isPlayer && this.invulnerable > 0) {
        // 同一轮齐射的多发命中允许累加。
        if (!(salvo && salvo === this.invulnerableSalvo)) return false;
      }
      if (this.isPlayer) {
        this.invulnerable = PV.WAVE_RULES.playerInvulnerability;
        this.invulnerableSalvo = salvo || null;
      }
      this.hp = Math.max(0, this.hp - amount);
      this.hitFlash = 0.08;
      this.hpBarTimer = 3;

      for (let i = 0; i < 6; i++) {
        const a = Math.random() * Math.PI * 2;
        const s = 30 + Math.random() * 75;
        game.spawnParticle({
          x: this.x, y: this.y, z: this.z + 10,
          vx: Math.cos(a) * s, vy: Math.sin(a) * s,
          vz: 35 + Math.random() * 50,
          size: 2.5 + Math.random() * 2,
          life: 0.45 + Math.random() * 0.35,
          color: i < 3 ? '#a86b3a' : '#ffb347',
          type: 'debris',
        });
      }

      if (this.hp <= 0) {
        this.sinking = true;
        this.sinkTimer = 0;
        this.aiState = 'sinking';
        this.queuedShots = [];
        this.warning = null;
        this.attackToken = false;
        if (!this.isPlayer && !this.training) {
          game.stats.kills++;
          game.spawnText(this.x, this.y - 30, reason === 'slam' ? '撞沉敌舰!' : '击沉敌舰!', '#ffd166');
        } else if (this.training) {
          game.spawnText(this.x, this.y - 30, '靶船沉没', '#ffd166');
        }
        game.addShake(this.isPlayer ? 8 : 6, 0.2);
        if (!game.spawnEffect('fx_explosion', this.x, this.y, this.z + 12)) {
          for (let i = 0; i < 18; i++) {
            const a = Math.random() * Math.PI * 2;
            const s = 25 + Math.random() * 110;
            game.spawnParticle({
              x: this.x, y: this.y, z: this.z + 12,
              vx: Math.cos(a) * s, vy: Math.sin(a) * s,
              vz: 40 + Math.random() * 75,
              size: 5 + Math.random() * 6,
              life: 0.55 + Math.random() * 0.55,
              color: i % 3 === 0 ? '#ff6b35' : i % 3 === 1 ? '#ffd166' : '#475569',
              type: 'fire',
            });
          }
        }
        PV.Audio.playExplosion();
      }
      return true;
    }

    update(dt, input, game) {
      if (this.dead) return;
      const dec = (v) => Math.max(0, v - dt);
      this.hitFlash = dec(this.hitFlash);
      this.hpBarTimer = dec(this.hpBarTimer);
      this.invulnerable = dec(this.invulnerable);
      this.portCd = dec(this.portCd);
      this.starboardCd = dec(this.starboardCd);
      if (this.hookedBy) this.flungTimer = 1.6;
      else this.flungTimer = dec(this.flungTimer);
      this.swingTimer = dec(this.swingTimer);

      if (!this.sinking) {
        for (let i = 0; i < this.queuedShots.length;) {
          const q = this.queuedShots[i];
          q.delay -= dt;
          if (q.delay <= 1e-8) {
            this.spawnSingleCannonball(q, game);
            this.queuedShots.splice(i, 1);
          } else i++;
        }
      }

      const slope = PV.Waves.getSlope(this.x, this.y, game.time, game.weather);
      if (this.sinking) {
        this.sinkTimer += dt;
        const drag = Math.pow(0.25, dt);
        this.vx *= drag; this.vy *= drag;
        this.x += this.vx * dt; this.y += this.vy * dt;
        this.z = slope.h - (this.sinkTimer / PV.WAVE_RULES.sinkTime) * 110;
        this.updateWakes(dt, 0);
        if (this.sinkTimer >= PV.WAVE_RULES.sinkTime) this.dead = true;
        return;
      }

      const spec = this.spec;
      const control = game.weather.control || 1;
      let steer = 0;
      let power = 0;
      if (this.isPlayer) {
        if (input && typeof input.targetThrottle === 'number' && input.targetThrottle !== null) {
          const t = input.targetThrottle;
          this.sail = t < -0.15 ? -1 : t < 0.2 ? 0 : t < 0.75 ? 1 : 2;
        }
        power = this.sail === 1 ? spec.halfRatio : PV.SAILS[String(this.sail)].ratio;
      } else if (input) {
        power = input.power || 0;
      }
      if (input) steer = clamp(input.steer || 0, -1, 1);

      const ca = Math.cos(this.angle), sa = Math.sin(this.angle);
      const vForward = this.vx * ca + this.vy * sa;
      if (!this.training || this.isPlayer) {
        const speedFactor = 0.35 + 0.65 * clamp(Math.abs(vForward) / spec.maxSpeed, 0, 1);
        const full = power > 0.85 ? 0.85 : 1;
        const targetAngVel = steer * spec.turnRate * speedFactor * full * control;
        this.angVel += (targetAngVel - this.angVel) * (1 - Math.exp(-spec.kTurn * dt));
        this.angle = normAngle(this.angle + this.angVel * dt);

        const nca = Math.cos(this.angle), nsa = Math.sin(this.angle);
        let nf = this.vx * nca + this.vy * nsa;
        let nl = -this.vx * nsa + this.vy * nca;
        const target = spec.maxSpeed * power * PV.windEfficiency(this.angle, game.windAngle) * control;
        let accelerating;
        if (Math.sign(target) !== Math.sign(nf) && Math.abs(target) > 0 && Math.abs(nf) > 1) {
          // 反向改变帆向时先减速。
          accelerating = false;
        } else {
          accelerating = Math.abs(target) > Math.abs(nf);
        }
        const k = accelerating ? spec.kAcc * control : spec.kDec;
        nf += (target - nf) * (1 - Math.exp(-k * dt));
        nf -= (slope.dx * nca + slope.dy * nsa) * 12 * dt;
        nl *= Math.exp(-spec.lateralDrag * dt);

        this.vx = nca * nf - nsa * nl;
        this.vy = nsa * nf + nca * nl;
        this.roll = -this.angVel * nf * 0.004;
      } else {
        // 训练靶船可被鱼叉或碰撞推动，静止后恢复为固定靶。
        const drag = Math.exp(-1.5 * dt);
        this.vx *= drag; this.vy *= drag;
      }

      this.boundaryForceX = 0;
      this.boundaryForceY = 0;
      if (this.isPlayer) {
        const b = PV.boundaryAt(this.x, this.y);
        // 当前航行模型没有独立推力项：满帆启动时的加速度 = 最高速 × k_acc。
        const fullThrust = spec.maxSpeed * spec.kAcc;
        const force = fullThrust * PV.BOUNDARY.forceMultiplier;
        const bx = b.fx * force, by = b.fy * force;
        this.boundaryForceX = bx;
        this.boundaryForceY = by;
        this.vx += bx * dt;
        this.vy += by * dt;
      }

      this.x += this.vx * dt;
      this.y += this.vy * dt;

      const margin = PV.BOUNDARY.hardMargin;
      if (this.x < margin) { this.x = margin; this.vx = Math.max(0, this.vx); this.vx += 120 * dt; }
      if (this.x > PV.WORLD.width - margin) { this.x = PV.WORLD.width - margin; this.vx = Math.min(0, this.vx); }
      if (this.y < margin) { this.y = margin; this.vy = Math.max(0, this.vy); }
      if (this.y > PV.WORLD.height - margin) { this.y = PV.WORLD.height - margin; this.vy = Math.min(0, this.vy); }

      this.z += (slope.h - this.z) * (1 - Math.exp(-8 * dt));
      this.tiltX += (clamp(-slope.dx * 6, -2, 2) - this.tiltX) * (1 - Math.exp(-6 * dt));
      this.tiltY += (clamp(-slope.dy * 6, -2, 2) - this.tiltY) * (1 - Math.exp(-6 * dt));
      this.updateWakes(dt, Math.hypot(this.vx, this.vy));
    }

    updateWakes(dt, spd) {
      this.wakeTimer += dt;
      if (spd > 28 && this.wakeTimer >= 0.08) {
        this.wakeTimer = 0;
        const ca = Math.cos(this.angle), sa = Math.sin(this.angle);
        this.wakes.push({
          x: this.x - ca * this.spec.length * 0.46,
          y: this.y - sa * this.spec.length * 0.46,
          nx: -sa, ny: ca, angle: this.angle,
          spread: this.spec.beam * 0.35,
          age: 0,
          maxAge: clamp(spd / this.spec.maxSpeed, 0.3, 1.2) * 1.5,
        });
      }
      for (let i = this.wakes.length - 1; i >= 0; i--) {
        const w = this.wakes[i];
        w.age += dt;
        w.spread += dt * 14;
        if (w.age >= w.maxAge) this.wakes.splice(i, 1);
      }
    }

    choosePatrolTarget() {
      const spec = this.spec;
      this.patrolAngle += (0.6 + Math.random() * 0.8) * this.aiOrbitDir;
      const radius = spec.patrol * (0.65 + Math.random() * 0.35);
      this.patrolTarget = {
        x: this.homeX + Math.cos(this.patrolAngle) * radius,
        y: this.homeY + Math.sin(this.patrolAngle) * radius,
      };
      this.patrolChange = 0;
      this.patrolDuration = spec.patrolTime[0] + Math.random() * (spec.patrolTime[1] - spec.patrolTime[0]);
    }

    tryAcquireToken(game) {
      if (this.attackToken) return true;
      let count = 0;
      for (const e of game.enemies) {
        if (e !== this && !e.dead && !e.sinking && e.attackToken) count++;
      }
      if (count < PV.WAVE_RULES.maxAttackers) {
        this.attackToken = true;
        this.tokenTimer = 0;
        return true;
      }
      return false;
    }

    updateAI(dt, game) {
      const player = game.player;
      const spec = this.spec;
      if (this.sinking || this.dead || this.training) return { steer: 0, power: 0 };
      if (!player || player.dead || player.sinking) return { steer: 0, power: 0 };
      this.aiTimer += dt;

      const dx = player.x - this.x, dy = player.y - this.y;
      const dist = Math.hypot(dx, dy) || 1;
      const toPlayer = Math.atan2(dy, dx);
      const fleeing = spec.flee > 0 && this.hp / this.maxHp < spec.flee;

      if (this.hookedBy) {
        const before = this.hookTimer;
        this.hookTimer += dt;
        if (before === 0) {
          this.previousState = this.aiState;
          this.setState('hooked');
        }
        if (this.hookTimer < 2) {
          const diff = normAngle(toPlayer + Math.PI - this.angle);
          return { steer: clamp(diff * 2, -1, 1), power: 0.4 };
        }
        if (this.aiState === 'hooked') {
          this.setState(fleeing ? 'flee' : 'broadside');
        }
      }

      if (fleeing && this.aiState !== 'flee') {
        this.setState('flee');
        this.homeX = this.x; this.homeY = this.y;
      }

      if (this.aiState === 'patrol') {
        if (dist < game.weather.detection) {
          if (this.reactionTimer < 0) this.reactionTimer = 0;
          this.reactionTimer += dt;
          if (this.reactionTimer >= spec.reaction) this.setState('approach');
        } else this.reactionTimer = -1;
      }

      if (this.aiState === 'approach' && dist < 420) this.setState('broadside');
      if ((this.aiState === 'broadside' || this.aiState === 'reposition') && dist > 520) {
        this.setState('approach');
        this.attackToken = false;
        this.warning = null;
      }

      if (this.attackToken) {
        this.tokenTimer = (this.tokenTimer || 0) + dt;
        if (!this.warning && this.portCd > 0 && this.starboardCd > 0) {
          this.attackToken = false;
        } else if (this.tokenTimer > 5) {
          this.attackToken = false;
          this.warning = null;
          this.tokenRest = 1.0;
        }
      }
      this.tokenRest = Math.max(0, (this.tokenRest || 0) - dt);

      let desiredAngle = this.angle;
      let power = spec.halfRatio;

      if (this.aiState === 'flee') {
        desiredAngle = toPlayer + Math.PI;
        power = 1;
        if (dist > 900) {
          this.escapeTimer += dt;
          if (this.escapeTimer >= 6) {
            this.dead = true;
            this.escaped = true;
            game.spawnText(player.x, player.y - 60, spec.name + ' 已逃离', '#d6c5a3');
          }
        } else this.escapeTimer = 0;
      } else if (this.aiState === 'patrol') {
        this.patrolChange = (this.patrolChange || 0) + dt;
        if (!this.patrolTarget || this.patrolChange >= this.patrolDuration) this.choosePatrolTarget();
        desiredAngle = Math.atan2(this.patrolTarget.y - this.y, this.patrolTarget.x - this.x);
        power = spec.halfRatio;
      } else if (this.aiState === 'approach') {
        desiredAngle = Math.atan2(player.y + player.vy * 0.5 - this.y, player.x + player.vx * 0.5 - this.x);
        if (this.typeKey === 'sloop' && dist < 650) {
          // 快船绕向玩家侧后方。
          const px = player.x - Math.cos(player.angle) * 100 - Math.sin(player.angle) * 130 * this.aiOrbitDir;
          const py = player.y - Math.sin(player.angle) * 100 + Math.cos(player.angle) * 130 * this.aiOrbitDir;
          desiredAngle = Math.atan2(py - this.y, px - this.x);
        }
        power = 1;
      } else {
        const preferred = this.typeKey === 'warship' ? spec.range * 0.5 : spec.range * 0.65;
        if (this.aiState === 'broadside' && this.portCd > 0 && this.starboardCd > 0) {
          this.setState('reposition');
          this.repositionTimer = spec.cannonCooldown * 0.45;
        }
        if (this.aiState === 'reposition') {
          this.repositionTimer -= dt;
          if (this.repositionTimer <= 0 && (this.portCd <= 0 || this.starboardCd <= 0)) {
            this.setState('broadside');
          }
        }

        // 目标位置位于玩家侧面。
        const playerSide = Math.sign(-Math.sin(player.angle) * (this.x - player.x) + Math.cos(player.angle) * (this.y - player.y)) || this.aiOrbitDir;
        const sideDir = this.aiState === 'reposition' ? this.aiOrbitDir : playerSide;
        const tx = player.x - Math.sin(player.angle) * preferred * sideDir;
        const ty = player.y + Math.cos(player.angle) * preferred * sideDir;
        const moveToTarget = Math.atan2(ty - this.y, tx - this.x);

        // 选择能用舷侧对准玩家、且较接近玩家航向的方向。
        const c1 = toPlayer - Math.PI / 2; // 右舷朝向玩家
        const c2 = toPlayer + Math.PI / 2; // 左舷朝向玩家
        const cost = (a) => {
          const side = Math.abs(normAngle(a - c1)) < 0.01 ? 1 : -1;
          const cd = side < 0 ? this.portCd : this.starboardCd;
          const parallel = Math.min(Math.abs(normAngle(a - player.angle)), Math.abs(normAngle(a - player.angle - Math.PI)));
          return Math.abs(normAngle(a - this.angle)) + parallel * 0.25 + (cd > 0 ? 1.3 : 0);
        };
        const broadside = cost(c1) <= cost(c2) ? c1 : c2;

        if (this.aiState === 'reposition') {
          // 装填期间切向绕行，同时修正距离。
          const orbit = toPlayer + Math.PI / 2 * this.aiOrbitDir;
          const radial = clamp((preferred - dist) / preferred, -1, 1);
          desiredAngle = Math.atan2(
            Math.cos(orbit) * 0 + Math.sin(orbit) + Math.sin(toPlayer) * radial * 1.4,
            Math.cos(orbit) + Math.cos(toPlayer) * radial * 1.4
          );
          power = 0.7;
          if (this.aiTimer > 0 && Math.random() < dt * 0.08) this.aiOrbitDir *= -1;
        } else if (dist > spec.range * 0.92 || (this.typeKey === 'warship' && dist > preferred + 65)) {
          desiredAngle = this.typeKey === 'warship' ? toPlayer : moveToTarget;
          power = 1;
        } else if (dist < preferred * 0.55) {
          desiredAngle = toPlayer + this.aiOrbitDir * Math.PI * 0.7;
          power = 0.75;
        } else {
          // 外围敌船保持稍远距离，等待攻击令牌。
          desiredAngle = broadside;
          const radialErr = (dist - preferred) / preferred;
          desiredAngle += clamp(radialErr, -0.5, 0.5) * Math.sign(normAngle(toPlayer - broadside)) * 0.8;
          power = Math.abs(normAngle(desiredAngle - this.angle)) > 0.7 ? 0.55 : 0.42;
          if (!this.attackToken && !this.tokenRest && dist < preferred) power = 0.55;
        }
      }

      // 避障：探测前方 120 px，并加入其他船只的分离力。
      let ax = Math.cos(desiredAngle), ay = Math.sin(desiredAngle);
      let avoidX = 0, avoidY = 0;
      for (const isl of game.islands) {
        const ix = isl.x - this.x, iy = isl.y - this.y;
        const d = Math.hypot(ix, iy) || 1;
        const safe = isl.radius + this.spec.length * 0.45 + 24;
        const aheadX = this.x + Math.cos(this.angle) * 120;
        const aheadY = this.y + Math.sin(this.angle) * 120;
        const near = G.closestOnSegment(isl.x, isl.y, this.x, this.y, aheadX, aheadY);
        const aheadD = Math.hypot(isl.x - near.x, isl.y - near.y);
        const ahead2 = G.closestOnSegment(isl.x, isl.y, this.x, this.y, this.x + ax * 120, this.y + ay * 120);
        const desiredD = Math.hypot(isl.x - ahead2.x, isl.y - ahead2.y);
        if (d < safe + 12 || aheadD < safe || desiredD < safe) {
          // 沿远离障碍的一侧绕行。
          const cross = Math.cos(this.angle) * iy - Math.sin(this.angle) * ix;
          const turn = cross >= 0 ? -1 : 1;
          const tangent = Math.atan2(iy, ix) + turn * Math.PI * 0.62;
          const weight = 2.2 + clamp((safe - Math.min(d, aheadD)) / safe, 0, 1) * 2;
          avoidX += Math.cos(tangent) * weight - ix / d * 0.5;
          avoidY += Math.sin(tangent) * weight - iy / d * 0.5;
        }
      }
      for (const other of [player, ...game.enemies]) {
        if (other === this || other.dead || other.sinking) continue;
        const ox = this.x - other.x, oy = this.y - other.y;
        const d = Math.hypot(ox, oy) || 1;
        const safe = (this.spec.length + other.spec.length) * 0.42 + 20;
        if (d < safe) {
          const w = (safe - d) / safe * 2.5;
          avoidX += ox / d * w;
          avoidY += oy / d * w;
        }
      }
      if (avoidX || avoidY) desiredAngle = Math.atan2(ay + avoidY, ax + avoidX);

      // 边界优先：进入 200 px 后主动转向场内。
      const edge = PV.BOUNDARY.enemyDistance;
      let inX = 0, inY = 0;
      if (this.x < edge) inX += 1 - Math.max(0, this.x) / edge + 0.5;
      if (this.y < edge) inY += 1 - Math.max(0, this.y) / edge + 0.5;
      if (this.x > PV.WORLD.width - edge) inX -= 1 - Math.max(0, PV.WORLD.width - this.x) / edge + 0.5;
      if (this.y > PV.WORLD.height - edge) inY -= 1 - Math.max(0, PV.WORLD.height - this.y) / edge + 0.5;
      this.boundaryAvoid = inX !== 0 || inY !== 0;
      if (this.boundaryAvoid) {
        // 若已朝向场内，保留适度的横向分量，使转向平滑。
        const n = Math.hypot(inX, inY);
        inX /= n; inY /= n;
        const dx0 = Math.cos(desiredAngle), dy0 = Math.sin(desiredAngle);
        const inward = dx0 * inX + dy0 * inY;
        const tx = dx0 - inward * inX, ty = dy0 - inward * inY;
        desiredAngle = Math.atan2(inY + ty * 0.35, inX + tx * 0.35);
        const turn = Math.abs(normAngle(desiredAngle - this.angle));
        power = turn > 1.2 ? 0.45 : Math.max(power, 0.7);
      }

      // 开火预警及攻击令牌。
      const canAttack = (this.aiState === 'broadside' || this.aiState === 'reposition' ||
        (this.aiState === 'approach' && dist <= spec.range)) && !this.hookedBy;
      const flight = 0.7;
      const leadX = player.x + player.vx * flight - this.x;
      const leadY = player.y + player.vy * flight - this.y;
      const leadAngle = Math.atan2(leadY, leadX);
      const rel = normAngle(toPlayer - this.angle);
      const side = rel >= 0 ? 1 : -1;
      const aimAngle = this.angle + side * Math.PI / 2;
      const arc = spec.fireArc * Math.PI / 180;
      const aligned = Math.abs(normAngle(toPlayer - aimAngle)) <= arc;
      const ready = side < 0 ? this.portCd <= 0 : this.starboardCd <= 0;

      if (this.warning) {
        this.warning.timer -= dt;
        if (!canAttack || dist > spec.range * 1.15) {
          this.warning = null;
          this.attackToken = false;
        } else if (this.warning.timer <= 0) {
          const ws = this.warning.side;
          this.warning = null;
          const wAim = this.angle + ws * Math.PI / 2;
          if (Math.abs(normAngle(toPlayer - wAim)) <= arc + 0.12) {
            let lead = 0;
            if (Math.random() < spec.accuracy) {
              lead = clamp(normAngle(leadAngle - wAim), -0.22, 0.22);
            } else {
              lead = (Math.random() < 0.5 ? -1 : 1) * (0.10 + Math.random() * 0.16);
            }
            this.fireBroadside(ws, game, lead);
          }
          // 齐射期间保留令牌，直到装填状态释放或短暂保持。
          this.attackToken = false;
          this.tokenRest = 0.4;
        }
      } else if (canAttack && aligned && ready && dist <= spec.range && !this.tokenRest && this.tryAcquireToken(game)) {
        this.warning = { side, timer: 0.6 };
      }

      const diff = normAngle(desiredAngle - this.angle);
      return { steer: clamp(diff * 2.2, -1, 1), power };
    }
  }

  PV.windEfficiency = function (angle, wind) {
    const a = Math.abs(normAngle(angle - wind)) * 180 / Math.PI;
    const w = PV.WIND;
    const mix = (u, v, t) => u + (v - u) * clamp(t, 0, 1);
    if (a < 35) return w.tail;
    if (a < 55) return mix(w.tail, w.side, (a - 35) / 20);
    if (a < 110) return w.side;
    if (a < 130) return mix(w.side, w.head, (a - 110) / 20);
    return w.head;
  };
  PV.boundaryAt = function (x, y) {
    const d = PV.BOUNDARY.playerDistance;
    // 从 160 px 开始线性增强，到硬边界（60 px）达到最大推回力。
    const hard = PV.BOUNDARY.hardMargin;
    const level = (v) => clamp((d - v) / (d - hard), 0, 1);
    const left = level(x), right = level(PV.WORLD.width - x);
    const top = level(y), bottom = level(PV.WORLD.height - y);
    return {
      fx: left - right, fy: top - bottom,
      strength: Math.max(left, right, top, bottom),
    };
  };
  PV.Ship = Ship;
})(window);

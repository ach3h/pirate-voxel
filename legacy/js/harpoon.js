(function (global) {
  'use strict';
  const PV = global.PV = global.PV || {};
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  class ChainHarpoon {
    constructor(owner) {
      this.owner = owner;
      this.state = 'idle';
      this.tipX = owner.x; this.tipY = owner.y;
      this.tipVx = 0; this.tipVy = 0;
      this.target = null; this.targetType = null;
      this.localOffsetX = 0; this.localOffsetY = 0;
      this.restLength = 180;
      this.tension = 0;
      this.taut = false;
      this.slack = 0;
      this.cooldown = 0;
      this.stretchTime = 0;
      this.traveled = 0;
      this.reeling = false;
      this.initNodes(owner.x, owner.y);
    }

    initNodes(x, y) {
      this.nodes = [];
      for (let i = 0; i <= PV.HARPOON.segments; i++) {
        this.nodes.push({ x, y, z: 0, ox: x, oy: y, oz: 0 });
      }
    }

    getAnchor() {
      const o = this.owner;
      // 锁链从玩家船靠向目标的一侧甲板放出。
      let dx = Math.cos(o.angle), dy = Math.sin(o.angle);
      if (this.state !== 'idle') {
        const tx = this.tipX - o.x, ty = this.tipY - o.y;
        const d = Math.hypot(tx, ty);
        if (d > 1) { dx = tx / d; dy = ty / d; }
      }
      const reach = Math.min(o.spec.length * 0.32, o.radius);
      return { x: o.x + dx * reach, y: o.y + dy * reach };
    }

    getTargetPoint() {
      if (!this.target) return { x: this.tipX, y: this.tipY };
      if (this.targetType === 'ship') {
        const ca = Math.cos(this.target.angle), sa = Math.sin(this.target.angle);
        return {
          x: this.target.x + this.localOffsetX * ca - this.localOffsetY * sa,
          y: this.target.y + this.localOffsetX * sa + this.localOffsetY * ca,
        };
      }
      return { x: this.target.x + this.localOffsetX, y: this.target.y + this.localOffsetY };
    }

    fire(aimX, aimY) {
      if (this.owner.sinking || this.owner.dead) return false;
      if (this.state === 'hooked' || this.state === 'flying') {
        this.release();
        return false;
      }
      if (this.state !== 'idle' || this.cooldown > 0) return false;
      const o = this.owner;
      const ax = o.x + Math.cos(o.angle) * o.radius;
      const ay = o.y + Math.sin(o.angle) * o.radius;
      // 从靠近瞄准方向的船侧发射。
      const d0 = Math.hypot(aimX - o.x, aimY - o.y) || 1;
      this.tipX = o.x + (aimX - o.x) / d0 * Math.min(o.spec.length * 0.32, o.radius);
      this.tipY = o.y + (aimY - o.y) / d0 * Math.min(o.spec.length * 0.32, o.radius);
      const dx = aimX - this.tipX, dy = aimY - this.tipY;
      const len = Math.hypot(dx, dy);
      const ux = len > 0.001 ? dx / len : (aimX - o.x) / d0;
      const uy = len > 0.001 ? dy / len : (aimY - o.y) / d0;
      void ax; void ay;
      this.state = 'flying';
      this.tipVx = ux * PV.HARPOON.projectileSpeed;
      this.tipVy = uy * PV.HARPOON.projectileSpeed;
      this.target = null; this.targetType = null;
      this.tension = 0; this.taut = false;
      this.traveled = 0; this.stretchTime = 0;
      this.initNodes(this.tipX, this.tipY);
      if (this.game && this.owner) {
        this.game.spawnEffect('fx_harpoon_launch', this.tipX, this.tipY, this.owner.z + 6);
      }
      PV.Audio.playHarpoon(false);
      return true;
    }

    release() {
      if (this.state !== 'hooked' && this.state !== 'flying') return;
      const wasHooked = this.state === 'hooked';
      if (this.targetType === 'ship' && this.target) {
        const t = this.target;
        t.hookedBy = null;
        t.flungTimer = 1.6;
        if (!t.sinking && !t.dead && t.aiState === 'hooked') t.setState('approach');
      }
      if (wasHooked) this.owner.swingTimer = 1.0;
      this.target = null;
      this.targetType = null;
      this.state = 'retracting';
      this.tension = 0;
      this.taut = false;
      this.reeling = false;
      this.cooldown = wasHooked ? PV.HARPOON.cooldownHit : PV.HARPOON.cooldownMiss;
      this.maxCooldown = this.cooldown;
      // 松开时不修改速度，保留当前动量。
    }

    reelIn(dt) {
      if (this.state !== 'hooked') return;
      this.restLength = Math.max(PV.HARPOON.minLength, this.restLength - PV.HARPOON.reelSpeed * dt);
      this.reeling = true;
      PV.Audio.playChain();
    }

    reelOut(dt) {
      if (this.state !== 'hooked') return;
      this.restLength = Math.min(PV.HARPOON.maxLength, this.restLength + PV.HARPOON.reelSpeed * dt);
    }

    attach(target, type, x, y, spawnText) {
      this.state = 'hooked';
      this.target = target;
      this.targetType = type;
      this.tipX = x; this.tipY = y;
      if (type === 'ship') {
        target.hookedBy = this.owner;
        target.hookTimer = 0;
        const dx = x - target.x, dy = y - target.y;
        const ca = Math.cos(target.angle), sa = Math.sin(target.angle);
        this.localOffsetX = dx * ca + dy * sa;
        this.localOffsetY = -dx * sa + dy * ca;
        spawnText(x, y - 24, '钩住敌舰!', '#5eead4');
      } else {
        this.localOffsetX = x - target.x;
        this.localOffsetY = y - target.y;
        spawnText(x, y - 20, '借力绕甩!', '#fde047');
      }
      const a = this.getAnchor();
      this.restLength = clamp(Math.hypot(x - a.x, y - a.y), PV.HARPOON.minLength, PV.HARPOON.maxLength);
      if (this.game) this.game.spawnEffect('fx_harpoon_hit', x, y, (type === 'ship' ? target.z : 0) + 10);
      const start = this.getAnchor();
      this.nodes.forEach((q, i) => {
        const f = i / (this.nodes.length - 1);
        q.x = q.ox = start.x + (x - start.x) * f;
        q.y = q.oy = start.y + (y - start.y) * f;
      });
      PV.Audio.playHarpoon(true);
    }

    update(dt, enemies, islands, spawnSplash, spawnText, game) {
      if (game) this.game = game;
      if (game && this.state === 'hooked' && this.taut) {
        this.pullFxTimer = (this.pullFxTimer || 0) - dt;
        if (this.pullFxTimer <= 0) {
          this.pullFxTimer = .65;
          game.spawnEffect('fx_harpoon_pull_splash', this.tipX, this.tipY, 0,
            { ground: true, scale: this.reeling ? 1 : .7 });
        }
      }
      if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
      if (this.state === 'idle') return;
      const H = PV.HARPOON;
      const p = this.owner;
      if (p.sinking || p.dead) {
        this.release();
      }

      if (this.state === 'flying') {
        const distance = Math.min(H.projectileSpeed * dt, H.maxRange - this.traveled);
        const steps = Math.max(1, Math.ceil(distance / 6));
        for (let s = 0; s < steps && this.state === 'flying'; s++) {
          this.tipX += this.tipVx * dt / steps;
          this.tipY += this.tipVy * dt / steps;
          this.traveled += distance / steps;

          // 选择同一采样点上最先碰到的目标；导弹直线段足够短。
          let best = null, bestType = null, bestD = Infinity;
          for (const e of enemies) {
            if (e.dead || e.sinking) continue;
            const d = PV.Geometry.pointDistance(e, this.tipX, this.tipY);
            if (d <= 3 && d < bestD) { best = e; bestType = 'ship'; bestD = d; }
          }
          if (!best) {
            for (const isl of islands) {
              if (Math.hypot(this.tipX - isl.x, this.tipY - isl.y) <= isl.radius) {
                best = isl; bestType = 'island'; break;
              }
            }
          }
          if (best) {
            let x = this.tipX, y = this.tipY;
            if (bestType === 'island') {
              x = this.tipX; y = this.tipY;
            }
            this.attach(best, bestType, x, y, spawnText);
          }
        }
        if (this.state === 'flying' && this.traveled >= H.maxRange - 0.001) {
          spawnSplash(this.tipX, this.tipY, false);
          this.release();
        }
      } else if (this.state === 'retracting') {
        const a = this.getAnchor();
        const dx = a.x - this.tipX, dy = a.y - this.tipY;
        const dist = Math.hypot(dx, dy);
        const step = H.projectileSpeed * 1.6 * dt;
        if (dist <= Math.max(20, step)) {
          this.state = 'idle';
          return;
        }
        this.tipX += dx / dist * step;
        this.tipY += dy / dist * step;
      } else if (this.state === 'hooked') {
        const t = this.target;
        if (!t || (this.targetType === 'ship' && (t.dead || t.sinking))) {
          this.release();
          return;
        }
        const a = this.getAnchor();
        const tp = this.getTargetPoint();
        const dx = tp.x - a.x, dy = tp.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const delta = d - this.restLength;
        const nx = dx / d, ny = dy / d;
        this.slack = clamp(1 - d / this.restLength, 0, 1);

        if (d > this.restLength * H.breakStretch) {
          this.stretchTime += dt;
          if (this.stretchTime >= H.breakTime) {
            spawnText(p.x, p.y - 40, '锁链绷断', '#fca5a5');
            this.release();
            return;
          }
        } else this.stretchTime = 0;

        if (delta > 0) {
          this.taut = true;
          this.tension = clamp(delta / H.tensionDist, 0, 1);
          const wp = 1 / p.mass;
          const wt = this.targetType === 'ship' ? 1 / t.mass : 0;
          const sum = wp + wt;
          const cp = delta * wp / sum * H.stiffness;
          const ct = delta * wt / sum * H.stiffness;
          p.x += nx * cp; p.y += ny * cp;
          tIsShip(this, () => { t.x -= nx * ct; t.y -= ny * ct; });

          const rvx = tIsShipValue(this, t.vx) - p.vx;
          const rvy = tIsShipValue(this, t.vy) - p.vy;
          const separating = rvx * nx + rvy * ny;
          if (separating > 0) {
            const impulse = separating / sum;
            p.vx += nx * impulse * wp;
            p.vy += ny * impulse * wp;
            if (wt) {
              t.vx -= nx * impulse * wt;
              t.vy -= ny * impulse * wt;
            }
          }

          // 绕甩助力：只增加玩家的切向速度。
          const radial = p.vx * nx + p.vy * ny;
          let tx = p.vx - radial * nx, ty = p.vy - radial * ny;
          const tangentSpeed = Math.hypot(tx, ty);
          if (tangentSpeed > 1) {
            tx /= tangentSpeed; ty /= tangentSpeed;
            // tension 在小幅拉伸时较小；张紧时仍应提供持续助力。
            const boostTension = Math.max(this.tension, 0.35);
            const accel = H.swingAccel * boostTension * clamp(tangentSpeed / 80, 0, 1) +
              (this.reeling ? H.reelSwingAccel : 0);
            p.vx += tx * accel * dt;
            p.vy += ty * accel * dt;
          }
          const cap = p.spec.maxSpeed * H.swingCap;
          const speed = Math.hypot(p.vx, p.vy);
          if (speed > cap) { p.vx *= cap / speed; p.vy *= cap / speed; }
          p.swingTimer = 0.3;
        } else {
          this.taut = false;
          this.tension = 0;
        }
        const end = this.getTargetPoint();
        this.tipX = end.x; this.tipY = end.y;
      }
      this.reeling = false;
      this.updateChain(dt, game);
    }

    updateChain(dt, game) {
      const nodes = this.nodes;
      const n = nodes.length - 1;
      const a = this.getAnchor();
      const b = { x: this.tipX, y: this.tipY };
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const length = this.state === 'hooked' ? this.restLength : Math.max(d, 8);
      const seg = length / n;
      const damping = PV.HARPOON.damping;

      const heightAt = (x, y) => game ? PV.Waves.getHeight(x, y, game.time, game.weather) : 0;
      const az = heightAt(a.x, a.y) + 8;
      const bz = heightAt(b.x, b.y) + 8;

      for (let i = 1; i < n; i++) {
        const q = nodes[i];
        const f = i / n;
        const vx = (q.x - q.ox) * damping;
        const vy = (q.y - q.oy) * damping;
        const vz = (q.z - q.oz) * damping;
        q.ox = q.x; q.oy = q.y; q.oz = q.z;
        const slackFactor = this.taut ? 0 : 1;
        const wave = heightAt(q.x, q.y);
        // 松弛时向下垂，并随波浪上下浮动。
        const baseZ = az + (bz - az) * f;
        const desiredZ = this.taut ? baseZ :
          Math.max(wave + 1, baseZ - Math.sin(f * Math.PI) * (8 + this.slack * length * PV.HARPOON.slackFactor * 3));
        const ay = slackFactor * 160;
        const azAccel = (desiredZ - q.z) * 18;
        q.x += vx;
        q.y += vy + ay * dt * dt;
        q.z += vz + azAccel * dt * dt;
      }

      nodes[0].x = a.x; nodes[0].y = a.y; nodes[0].z = az;
      nodes[n].x = b.x; nodes[n].y = b.y; nodes[n].z = bz;

      for (let iter = 0; iter < PV.HARPOON.iterations; iter++) {
        for (let i = 0; i < n; i++) {
          const u = nodes[i], v = nodes[i + 1];
          const ex = v.x - u.x, ey = v.y - u.y;
          const dist = Math.hypot(ex, ey) || 0.0001;
          // 链条可略微压缩，但不能超过段长；松弛曲线由力自然形成。
          if (dist <= seg && !this.taut) continue;
          const diff = (dist - seg) / dist;
          if (i === 0) {
            v.x -= ex * diff; v.y -= ey * diff;
          } else if (i + 1 === n) {
            u.x += ex * diff; u.y += ey * diff;
          } else {
            u.x += ex * diff * 0.5; u.y += ey * diff * 0.5;
            v.x -= ex * diff * 0.5; v.y -= ey * diff * 0.5;
          }
        }
      }

      // 明显的松弛曲线：保留 Verlet 动态，同时把多余链长推成向侧下方的弧线。
      if (!this.taut && length > d + 1) {
        let px = -dy / d, py = dx / d;
        if (py < 0) { px = -px; py = -py; }
        // 若连线接近竖直，选择一个稳定的侧向。
        if (Math.abs(py) < 0.15 && px < 0) { /* 保持连续 */ }
        // 抛物线弧长近似：excess ≈ 8/3 * A² / L。
        const geometric = Math.sqrt(Math.max(0, 3 / 8 * length * (length - d)));
        const amplitude = Math.min(length * 0.32, Math.max(geometric, this.slack * length * PV.HARPOON.slackFactor));
        for (let i = 1; i < n; i++) {
          const q = nodes[i];
          const f = i / n;
          const bx = a.x + dx * f, by = a.y + dy * f;
          const targetX = bx + px * Math.sin(f * Math.PI) * amplitude;
          const targetY = by + py * Math.sin(f * Math.PI) * amplitude;
          const rate = 1 - Math.exp(-8 * dt);
          const mx = (targetX - q.x) * rate;
          const my = (targetY - q.y) * rate;
          // 仅在当前弯曲程度不足或偏离过大时校正，避免抵消全部惯性。
          // 整条链统一校正，避免相邻节点校正不一致而形成折角。
          q.x += mx * .65; q.y += my * .65;
        }
      } else if (this.taut) {
        for (let i = 1; i < n; i++) {
          const q = nodes[i], f = i / n;
          const rate = 1 - Math.exp(-35 * dt);
          q.x += (a.x + dx * f - q.x) * rate;
          q.y += (a.y + dy * f - q.y) * rate;
          q.z += (az + (bz - az) * f - q.z) * rate;
        }
      }
    }

    draw(ctx, camX, camY) {
      if (this.state === 'idle') return;
      const nodes = this.nodes;
      const V = PV.OCEAN.vertical;
      ctx.save();
      ctx.strokeStyle = 'rgba(5,16,28,0.35)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < nodes.length; i++) {
        const q = nodes[i];
        const x = q.x - camX + 2, y = q.y - camY - q.z * V + 7;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();

      const A = PV.Assets;
      const textureName = this.state !== 'hooked' ? 'normal' : this.taut ? 'taut' : 'slack';
      const texture = A && A.harpoon ? A.harpoon('chain_strip_' + textureName) : null;
      this.renderTexture = texture ? textureName : 'procedural';
      if (texture) {
        const k = PV.RENDER.displayScale;
        const period = texture.tile_period || 8;
        let distance = 0;
        ctx.imageSmoothingEnabled = false;
        for (let i = 0; i < nodes.length - 1; i++) {
          const a = nodes[i], b = nodes[i + 1];
          const ax = a.x - camX, ay = a.y - camY - a.z * V;
          const bx = b.x - camX, by = b.y - camY - b.z * V;
          const len = Math.hypot(bx - ax, by - ay) / k;
          if (len < .001) continue;
          ctx.save();
          ctx.translate(ax, ay);
          ctx.rotate(Math.atan2(by - ay, bx - ax));
          let used = 0;
          while (used < len - .0001) {
            const offset = distance % period;
            const part = Math.min(period - offset, len - used);
            // 最后不足一周期的片段按比例截取，保证相邻段纹理连续。
            ctx.drawImage(texture.image, offset, 0, part, texture.image.naturalHeight,
              used * k, -texture.image.naturalHeight * k / 2,
              part * k + .15, texture.image.naturalHeight * k);
            used += part;
            distance += part;
          }
          ctx.restore();
        }
      } else {
      let link = 0;
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i], b = nodes[i + 1];
        const ax = a.x - camX, ay = a.y - camY - a.z * V;
        const bx = b.x - camX, by = b.y - camY - b.z * V;
        const len = Math.hypot(bx - ax, by - ay);
        const count = Math.max(1, Math.ceil(len / 7));
        const angle = Math.atan2(by - ay, bx - ax);
        for (let j = 0; j < count; j++, link++) {
          const f = (j + 0.5) / count;
          const x = ax + (bx - ax) * f, y = ay + (by - ay) * f;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(angle);
          ctx.beginPath();
          ctx.ellipse(0, 0, 4.3, link % 2 ? 1.2 : 2.8, 0, 0, Math.PI * 2);
          ctx.strokeStyle = '#17212b';
          ctx.lineWidth = 3.2;
          ctx.stroke();
          ctx.strokeStyle = this.taut ? '#ffd166' : '#94a3b8';
          ctx.lineWidth = 1.6;
          ctx.stroke();
          ctx.restore();
        }
      }

      }

      const last = nodes[nodes.length - 1];
      const prev = nodes[nodes.length - 2];
      const tx = last.x - camX, ty = last.y - camY - last.z * V;
      let headFrom = prev;
      for (let i = nodes.length - 2; i >= 0; i--) {
        headFrom = nodes[i];
        if (Math.hypot(last.x - headFrom.x, last.y - headFrom.y) > 2) break;
      }
      const headAngle = Math.hypot(last.x - headFrom.x, last.y - headFrom.y) > .001 ?
        Math.atan2(last.y - headFrom.y, last.x - headFrom.x) : this.owner.angle;
      const heads = A && A.harpoon ? A.harpoon('harpoon_head_angles') : null;
      const singleHead = A && A.harpoon ? A.harpoon('harpoon_head') : null;
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      if (heads) {
        const n = heads.frames || 16;
        // 第 0 帧指向右，逆时针为正；物理角度顺时针为正。
        const frame = ((Math.round(-headAngle / (Math.PI * 2) * n) % n) + n) % n;
        const k = PV.RENDER.displayScale;
        this.headFrame = frame;
        ctx.drawImage(heads.image, frame * heads.frame_w, 0, heads.frame_w, heads.frame_h,
          Math.round(tx / k - heads.frame_w / 2) * k,
          Math.round(ty / k - heads.frame_h / 2) * k,
          heads.frame_w * k, heads.frame_h * k);
      } else if (singleHead) {
        const k = PV.RENDER.displayScale;
        ctx.translate(tx, ty); ctx.rotate(headAngle);
        ctx.drawImage(singleHead.image, -singleHead.size[0] * k / 2, -singleHead.size[1] * k / 2,
          singleHead.size[0] * k, singleHead.size[1] * k);
      } else {
      ctx.translate(tx, ty);
      ctx.rotate(Math.atan2(last.y - prev.y, last.x - prev.x));
      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.moveTo(7, 0); ctx.lineTo(-5, -5); ctx.lineTo(-2, 0); ctx.lineTo(-5, 5);
      ctx.closePath(); ctx.fill();
      }
      ctx.restore();

      if (this.state === 'hooked') {
        ctx.strokeStyle = this.targetType === 'ship' ? '#f87171' : '#fde047';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(tx, ty, 9, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  function tIsShip(h, fn) { if (h.targetType === 'ship') fn(); }
  function tIsShipValue(h, v) { return h.targetType === 'ship' ? v : 0; }

  PV.ChainHarpoon = ChainHarpoon;
})(window);

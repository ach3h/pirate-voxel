(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  class ChainHarpoon {
    constructor(owner) {
      this.owner = owner;
      this.state = 'idle'; // 'idle' | 'flying' | 'hooked' | 'retracting'
      this.tipX = 0;
      this.tipY = 0;
      this.tipVx = 0;
      this.tipVy = 0;
      this.target = null; // island or enemy ship
      this.targetType = null; // 'island' | 'ship'
      this.localOffsetX = 0;
      this.localOffsetY = 0;
      this.restLength = 180;
      this.tension = 0; // 0 = slack, 1 = taut
      this.nodes = [];
      this.initNodes(owner.x, owner.y);
    }

    initNodes(x, y) {
      this.nodes = [];
      const count = PV.HARPOON.segments + 1;
      for (let i = 0; i < count; i++) {
        this.nodes.push({ x, y, ox: x, oy: y });
      }
    }

    getAnchor() {
      const o = this.owner;
      // Attach to bow of player ship
      return {
        x: o.x + Math.cos(o.angle) * (o.radius * 0.85),
        y: o.y + Math.sin(o.angle) * (o.radius * 0.85),
      };
    }

    getTargetPoint() {
      if (!this.target) return { x: this.tipX, y: this.tipY };
      if (this.targetType === 'ship') {
        const ca = Math.cos(this.target.angle);
        const sa = Math.sin(this.target.angle);
        return {
          x: this.target.x + this.localOffsetX * ca - this.localOffsetY * sa,
          y: this.target.y + this.localOffsetX * sa + this.localOffsetY * ca,
        };
      }
      return {
        x: this.target.x + this.localOffsetX,
        y: this.target.y + this.localOffsetY,
      };
    }

    fire(aimX, aimY) {
      if (this.state === 'hooked' || this.state === 'flying') {
        this.release();
        return;
      }
      const a = this.getAnchor();
      const dx = aimX - a.x;
      const dy = aimY - a.y;
      const len = Math.hypot(dx, dy) || 1;
      this.state = 'flying';
      this.tipX = a.x;
      this.tipY = a.y;
      this.tipVx = (dx / len) * PV.HARPOON.projectileSpeed;
      this.tipVy = (dy / len) * PV.HARPOON.projectileSpeed;
      this.target = null;
      this.targetType = null;
      this.tension = 0;
      this.initNodes(a.x, a.y);
      PV.Audio.playHarpoon(false);
    }

    release() {
      if (this.state === 'idle') return;
      if (this.targetType === 'ship' && this.target) {
        this.target.hookedBy = null;
      }
      this.target = null;
      this.targetType = null;
      this.state = 'retracting';
      this.tension = 0;
    }

    reelIn(dt) {
      if (this.state !== 'hooked') return;
      this.restLength = Math.max(PV.HARPOON.minLength, this.restLength - PV.HARPOON.reelSpeed * dt);
    }

    reelOut(dt) {
      if (this.state !== 'hooked') return;
      this.restLength = Math.min(PV.HARPOON.maxRange, this.restLength + PV.HARPOON.reelSpeed * dt);
    }

    update(dt, enemies, islands, spawnSplash, spawnText) {
      if (this.state === 'idle') return;
      const anchor = this.getAnchor();

      if (this.state === 'flying') {
        this.tipX += this.tipVx * dt;
        this.tipY += this.tipVy * dt;

        // Check hit on enemy ships first
        for (let i = 0; i < enemies.length; i++) {
          const e = enemies[i];
          if (e.dead || e.sinking) continue;
          const d = Math.hypot(this.tipX - e.x, this.tipY - e.y);
          if (d <= e.radius + 10) {
            this.state = 'hooked';
            this.target = e;
            this.targetType = 'ship';
            e.hookedBy = this.owner;
            // Store local offset in ship's frame
            const ca = Math.cos(-e.angle);
            const sa = Math.sin(-e.angle);
            const rx = this.tipX - e.x;
            const ry = this.tipY - e.y;
            this.localOffsetX = (rx * ca - ry * sa) * 0.65;
            this.localOffsetY = (rx * sa + ry * ca) * 0.65;
            this.restLength = Math.max(PV.HARPOON.minLength, Math.hypot(this.tipX - anchor.x, this.tipY - anchor.y) * 1.04);
            PV.Audio.playHarpoon(true);
            spawnText(e.x, e.y - 24, '钩住敌舰!', '#5eead4');
            break;
          }
        }

        // Check hit on islands / rocks (for Spider-Man swing!)
        if (this.state === 'flying') {
          for (let i = 0; i < islands.length; i++) {
            const isl = islands[i];
            const d = Math.hypot(this.tipX - isl.x, this.tipY - isl.y);
            if (d <= isl.radius + 6) {
              this.state = 'hooked';
              this.target = isl;
              this.targetType = 'island';
              const ang = Math.atan2(this.tipY - isl.y, this.tipX - isl.x);
              this.localOffsetX = Math.cos(ang) * (isl.radius * 0.85);
              this.localOffsetY = Math.sin(ang) * (isl.radius * 0.85);
              this.restLength = Math.max(PV.HARPOON.minLength, Math.hypot(this.tipX - anchor.x, this.tipY - anchor.y) * 1.03);
              PV.Audio.playHarpoon(true);
              spawnText(this.tipX, this.tipY - 20, '借力绕甩!', '#fde047');
              break;
            }
          }
        }

        // Max range check
        if (this.state === 'flying') {
          const dist = Math.hypot(this.tipX - anchor.x, this.tipY - anchor.y);
          if (dist >= PV.HARPOON.maxRange) {
            spawnSplash(this.tipX, this.tipY, false);
            this.state = 'retracting';
          }
        }
      } else if (this.state === 'retracting') {
        const dx = anchor.x - this.tipX;
        const dy = anchor.y - this.tipY;
        const dist = Math.hypot(dx, dy);
        if (dist < 28) {
          this.state = 'idle';
          return;
        }
        const spd = PV.HARPOON.projectileSpeed * 1.15;
        this.tipX += (dx / dist) * spd * dt;
        this.tipY += (dy / dist) * spd * dt;
      } else if (this.state === 'hooked') {
        if (this.targetType === 'ship' && (!this.target || this.target.dead || this.target.sinking)) {
          this.release();
          return;
        }
        const tp = this.getTargetPoint();
        this.tipX = tp.x;
        this.tipY = tp.y;

        // Apply physical tension ONLY when stretched past restLength (slack when closer!)
        const dx = tp.x - anchor.x;
        const dy = tp.y - anchor.y;
        const dist = Math.hypot(dx, dy) || 1;
        const stretch = dist - this.restLength;

        if (stretch > 0) {
          this.tension = Math.min(1, stretch / 45);
          const nx = dx / dist;
          const ny = dy / dist;
          const force = Math.min(900, stretch * 14 + PV.HARPOON.pullForce * 0.45);

          if (this.targetType === 'island') {
            // Pivot swing! Pull player radially & preserve tangential velocity for awesome whip swings!
            this.owner.vx += (nx * force * dt) / this.owner.mass;
            this.owner.vy += (ny * force * dt) / this.owner.mass;
            // Cancel outward radial velocity so ship orbits cleanly around the rock
            const radialVel = this.owner.vx * -nx + this.owner.vy * -ny;
            if (radialVel > 0) {
              this.owner.vx += nx * radialVel * 0.68;
              this.owner.vy += ny * radialVel * 0.68;
            }
          } else if (this.targetType === 'ship') {
            // Both ships feel tension inversely proportional to mass (player is heavier, drags enemy!)
            const m1 = this.owner.mass;
            const m2 = this.target.mass;
            const total = m1 + m2;
            const share1 = m2 / total;
            const share2 = m1 / total;

            this.owner.vx += (nx * force * share1 * 0.7 * dt) / m1;
            this.owner.vy += (ny * force * share1 * 0.7 * dt) / m1;

            this.target.vx -= (nx * force * share2 * 1.45 * dt) / m2;
            this.target.vy -= (ny * force * share2 * 1.45 * dt) / m2;

            // Relative velocity damping along rope when taut
            const rvx = this.target.vx - this.owner.vx;
            const rvy = this.target.vy - this.owner.vy;
            const relAlong = rvx * nx + rvy * ny;
            if (relAlong > 0) {
              this.target.vx -= nx * relAlong * 0.45;
              this.target.vy -= ny * relAlong * 0.45;
            }
          }
        } else {
          this.tension = Math.max(0, this.tension - dt * 5);
        }
      }

      // === Verlet Chain Simulation (gives genuine slack & wave-dragged rope curve!) ===
      const nodes = this.nodes;
      const segCount = nodes.length - 1;
      const currentDist = Math.hypot(this.tipX - anchor.x, this.tipY - anchor.y);
      const chainLen = this.state === 'hooked' ? this.restLength : Math.max(currentDist, 24);
      const segLen = chainLen / segCount;

      // Pin endpoints
      nodes[0].x = anchor.x;
      nodes[0].y = anchor.y;
      nodes[segCount].x = this.tipX;
      nodes[segCount].y = this.tipY;

      // Verlet integration for interior nodes with water drag + slight lateral sag
      const drag = 0.92;
      for (let i = 1; i < segCount; i++) {
        const n = nodes[i];
        const vx = (n.x - n.ox) * drag;
        const vy = (n.y - n.oy) * drag;
        n.ox = n.x;
        n.oy = n.y;
        // Slight water current / gravity sag in screen-down (+Y) when slack so chain visibly drapes
        const sag = (1 - this.tension) * 28 * dt * dt;
        n.x += vx;
        n.y += vy + sag;
      }

      // Iterative distance constraints
      for (let iter = 0; iter < 8; iter++) {
        nodes[0].x = anchor.x;
        nodes[0].y = anchor.y;
        nodes[segCount].x = this.tipX;
        nodes[segCount].y = this.tipY;

        for (let i = 0; i < segCount; i++) {
          const a = nodes[i];
          const b = nodes[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 0.0001;
          const diff = (d - segLen) / d;
          if (i === 0) {
            b.x -= dx * diff;
            b.y -= dy * diff;
          } else if (i + 1 === segCount) {
            a.x += dx * diff;
            a.y += dy * diff;
          } else {
            a.x += dx * diff * 0.5;
            a.y += dy * diff * 0.5;
            b.x -= dx * diff * 0.5;
            b.y -= dy * diff * 0.5;
          }
        }
      }
    }

    draw(ctx, camX, camY, t, weather) {
      if (this.state === 'idle') return;
      const nodes = this.nodes;

      // Chain shadow on water
      ctx.save();
      ctx.strokeStyle = 'rgba(5, 16, 28, 0.35)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let i = 0; i < nodes.length; i++) {
        const sx = nodes[i].x - camX;
        const sy = nodes[i].y - camY + 5;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      // Draw iron chain links (elevated slightly by wave height + catenary sag)
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const frac = i / (nodes.length - 1);
        const sagZ = Math.sin(frac * Math.PI) * (1 - this.tension) * 7;
        const hA = PV.Waves.getHeight(a.x, a.y, t, weather) * 0.45 + 10 - sagZ;
        const hB = PV.Waves.getHeight(b.x, b.y, t, weather) * 0.45 + 10 - sagZ;

        const ax = a.x - camX;
        const ay = a.y - camY - hA;
        const bx = b.x - camX;
        const by = b.y - camY - hB;

        ctx.strokeStyle = i % 2 === 0 ? '#2b303a' : '#4a5568';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();

        // Metallic glint on alternate links
        ctx.fillStyle = this.tension > 0.4 ? '#ffd166' : '#94a3b8';
        ctx.fillRect((ax + bx) * 0.5 - 1, (ay + by) * 0.5 - 1, 2, 2);
      }

      // Draw harpoon barb tip & target reticle if hooked
      const last = nodes[nodes.length - 1];
      const hTip = PV.Waves.getHeight(last.x, last.y, t, weather) * 0.45 + 10;
      const tx = last.x - camX;
      const ty = last.y - camY - hTip;

      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.arc(tx, ty, 3.5, 0, Math.PI * 2);
      ctx.fill();

      if (this.state === 'hooked') {
        ctx.strokeStyle = this.targetType === 'ship' ? '#f87171' : '#fde047';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(tx, ty, 10 + Math.sin(t * 9) * 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  PV.ChainHarpoon = ChainHarpoon;
})(window);

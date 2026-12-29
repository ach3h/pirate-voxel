(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  class Game {
    constructor() {
      this.canvas = document.getElementById('game');
      this.ctx = this.canvas.getContext('2d');
      this.compassCanvas = document.getElementById('compass');
      this.compassCtx = this.compassCanvas.getContext('2d');

      // Low-res offscreen ocean buffer for authentic crisp pixel-art waves
      this.seaCanvas = document.createElement('canvas');
      this.seaCtx = this.seaCanvas.getContext('2d');
      this.seaImg = null;

      this.width = 1280;
      this.height = 720;
      this.camX = 0;
      this.camY = 0;
      this.shake = 0;

      this.time = 0;
      this.windAngle = Math.PI * 0.22;
      this.weatherIdx = 0;
      this.weather = PV.WEATHERS.sunny;
      this.lightningFlash = 0;
      this.lightningTimer = 4.5;
      this.lightningBolts = [];
      this.rainDrops = [];

      this.keys = {};
      this.mouse = { x: 640, y: 360, worldX: 1600, worldY: 1600, down: false };
      this.touch = { steer: 0, throttle: null, active: false, reel: false };

      this.islands = [];
      this.enemies = [];
      this.cannonballs = [];
      this.particles = [];
      this.floatingTexts = [];
      this.stats = { kills: 0, wavesBlocked: 0, slams: 0 };
      this.spawnTimer = 0;
      this.paused = false;

      PV.Sprites.init();
      this.initHUD();
      this.bindEvents();
      this.resize();
      this.reset();
    }

    initHUD() {
      const segWrap = document.getElementById('hp-segments');
      segWrap.innerHTML = '';
      this.hpSegEls = [];
      for (let i = 0; i < PV.SHIP_TYPES.player.hpSegments; i++) {
        const div = document.createElement('div');
        div.className = 'hp-seg filled';
        segWrap.appendChild(div);
        this.hpSegEls.push(div);
      }
    }

    reset() {
      this.time = 0;
      this.cannonballs = [];
      this.particles = [];
      this.floatingTexts = [];
      this.stats = { kills: 0, wavesBlocked: 0, slams: 0 };
      this.spawnTimer = 2.0;

      // Build tropical islands & sea rocks around the world (keeping center clear for spawn)
      this.islands = [];
      const cx = PV.WORLD.width * 0.5;
      const cy = PV.WORLD.height * 0.5;
      const presets = [
        { x: cx + 270, y: cy - 180, r: 44, palm: true, seed: 101 },
        { x: cx - 310, y: cy + 165, r: 52, palm: true, seed: 202 },
        { x: cx + 380, y: cy + 280, r: 34, palm: false, seed: 303 },
        { x: cx - 260, y: cy - 290, r: 36, palm: false, seed: 404 },
        { x: cx + 760, y: cy - 420, r: 58, palm: true, seed: 505 },
        { x: cx - 720, y: cy - 350, r: 46, palm: true, seed: 606 },
        { x: cx + 680, y: cy + 620, r: 48, palm: true, seed: 707 },
        { x: cx - 680, y: cy + 580, r: 42, palm: false, seed: 808 },
        { x: cx + 110, y: cy - 680, r: 40, palm: false, seed: 909 },
        { x: cx - 120, y: cy + 720, r: 54, palm: true, seed: 1010 },
        { x: cx + 1020, y: cy + 80, r: 44, palm: false, seed: 1111 },
        { x: cx - 1040, y: cy - 60, r: 50, palm: true, seed: 1212 },
      ];
      for (const p of presets) {
        this.islands.push({
          x: p.x,
          y: p.y,
          radius: p.r,
          reefRadius: p.r * 2.55,
          sprite: PV.Sprites.createIslandSprite(p.r, p.palm, p.seed),
        });
      }

      // Player ship in center
      this.player = new PV.Ship('player', cx, cy, -Math.PI * 0.25, true);
      this.harpoon = new PV.ChainHarpoon(this.player);

      // Initial enemy fleet around player (close enough for immediate action!)
      this.enemies = [];
      this.spawnEnemy('sloop', cx + 230, cy + 120, Math.PI);
      this.spawnEnemy('sloop', cx - 220, cy - 110, 0.3);
      this.spawnEnemy('frigate', cx + 80, cy - 280, Math.PI * 0.6);
      this.spawnEnemy('sloop', cx - 340, cy + 290, -0.5);

      this.camX = this.player.x - this.width * 0.5;
      this.camY = this.player.y - this.height * 0.5;

      document.getElementById('gameover-modal').classList.add('hidden');
      this.initRain();
      this.updateHUD();
    }

    spawnEnemy(typeKey, x, y, angle) {
      const ship = new PV.Ship(typeKey, x, y, angle, false);
      this.enemies.push(ship);
      return ship;
    }

    initRain() {
      this.rainDrops = [];
      for (let i = 0; i < 240; i++) {
        this.rainDrops.push({
          x: Math.random() * this.width,
          y: Math.random() * this.height,
          len: 10 + Math.random() * 14,
          spd: 460 + Math.random() * 240,
        });
      }
    }

    setWeather(id) {
      const idx = PV.WEATHER_ORDER.indexOf(id);
      if (idx >= 0) this.weatherIdx = idx;
      this.weather = PV.WEATHERS[PV.WEATHER_ORDER[this.weatherIdx]];
      document.getElementById('btn-weather').textContent = this.weather.label;
    }

    cycleWeather() {
      this.weatherIdx = (this.weatherIdx + 1) % PV.WEATHER_ORDER.length;
      this.setWeather(PV.WEATHER_ORDER[this.weatherIdx]);
    }

    addShake(amount) {
      this.shake = Math.min(18, this.shake + amount);
    }

    spawnParticle(p) {
      p.age = 0;
      this.particles.push(p);
    }

    spawnSplash(x, y, isWaveBlock) {
      const count = isWaveBlock ? 12 : 7;
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = (isWaveBlock ? 25 : 15) + Math.random() * (isWaveBlock ? 65 : 35);
        this.spawnParticle({
          x: x + (Math.random() - 0.5) * 8,
          y: y + (Math.random() - 0.5) * 8,
          z: isWaveBlock ? 14 : 4,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          vz: (isWaveBlock ? 80 : 42) + Math.random() * (isWaveBlock ? 65 : 35),
          size: isWaveBlock ? 4 + Math.random() * 4 : 2.5 + Math.random() * 2.5,
          life: isWaveBlock ? 0.65 + Math.random() * 0.35 : 0.4 + Math.random() * 0.25,
          color: i % 3 === 0 ? '#ffffff' : isWaveBlock ? '#bae6fd' : '#e0f2fe',
          type: 'splash',
        });
      }
      if (Math.hypot(x - this.player.x, y - this.player.y) < 620) {
        PV.Audio.playSplash(isWaveBlock);
      }
    }

    spawnText(x, y, text, color) {
      this.floatingTexts.push({ x, y, text, color: color || '#ffffff', age: 0, life: 1.25 });
    }

    fireHarpoonAtCursorOrNearest() {
      if (this.player.sinking || this.player.dead) return;
      if (this.harpoon.state === 'hooked' || this.harpoon.state === 'flying') {
        this.harpoon.release();
        return;
      }
      // If mouse moved recently, aim toward cursor; also snap slightly to nearby enemy/island under cursor
      let tx = this.mouse.worldX;
      let ty = this.mouse.worldY;

      // Auto-assist: if firing via Space without moving mouse (or on touch), aim at nearest enemy or island in range
      const cursorDist = Math.hypot(tx - this.player.x, ty - this.player.y);
      if (cursorDist < 15) {
        let best = null;
        let bestD = PV.HARPOON.maxRange;
        for (const e of this.enemies) {
          if (e.dead || e.sinking) continue;
          const d = Math.hypot(e.x - this.player.x, e.y - this.player.y);
          if (d < bestD) { bestD = d; best = e; }
        }
        if (!best) {
          for (const isl of this.islands) {
            const d = Math.hypot(isl.x - this.player.x, isl.y - this.player.y);
            if (d < bestD) { bestD = d; best = isl; }
          }
        }
        if (best) {
          tx = best.x;
          ty = best.y;
        } else {
          tx = this.player.x + Math.cos(this.player.angle) * 200;
          ty = this.player.y + Math.sin(this.player.angle) * 200;
        }
      }
      this.harpoon.fire(tx, ty);
    }

    bindEvents() {
      global.addEventListener('resize', () => this.resize());

      global.addEventListener('keydown', (e) => {
        const k = e.key.toLowerCase();
        this.keys[k] = true;
        if (k === 'q') this.player.fireBroadside(-1, this);
        else if (k === 'e') this.player.fireBroadside(1, this);
        else if (k === ' ') {
          e.preventDefault();
          this.fireHarpoonAtCursorOrNearest();
        } else if (k === 'f') {
          this.harpoon.release();
        } else if (k === 't') {
          this.cycleWeather();
        } else if (k === 'm') {
          const muted = PV.Audio.toggleMute();
          document.getElementById('btn-sound').textContent = muted ? '🔇' : '🔊';
        } else if (k === 'h') {
          this.toggleHelp();
        } else if (k === 'enter' && this.player.dead) {
          this.reset();
        }
      });

      global.addEventListener('keyup', (e) => {
        this.keys[e.key.toLowerCase()] = false;
      });

      this.canvas.addEventListener('mousemove', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.mouse.x = e.clientX - rect.left;
        this.mouse.y = e.clientY - rect.top;
      });

      this.canvas.addEventListener('mousedown', (e) => {
        const rect = this.canvas.getBoundingClientRect();
        this.mouse.x = e.clientX - rect.left;
        this.mouse.y = e.clientY - rect.top;
        this.mouse.worldX = this.mouse.x + this.camX;
        this.mouse.worldY = this.mouse.y + this.camY;
        if (e.button === 0) {
          this.fireHarpoonAtCursorOrNearest();
        } else if (e.button === 2) {
          this.harpoon.release();
        }
      });

      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

      this.canvas.addEventListener('wheel', (e) => {
        if (this.harpoon.state === 'hooked') {
          if (e.deltaY < 0) this.harpoon.reelIn(0.18);
          else this.harpoon.reelOut(0.18);
        }
      }, { passive: true });

      // HUD buttons
      document.getElementById('btn-weather').addEventListener('click', () => this.cycleWeather());
      document.getElementById('btn-sound').addEventListener('click', () => {
        const muted = PV.Audio.toggleMute();
        document.getElementById('btn-sound').textContent = muted ? '🔇' : '🔊';
      });
      document.getElementById('btn-help').addEventListener('click', () => this.toggleHelp());
      document.getElementById('btn-close-help').addEventListener('click', () => this.toggleHelp(false));
      document.getElementById('btn-restart').addEventListener('click', () => this.reset());

      // Mobile touch controls
      this.bindTouchControls();
    }

    bindTouchControls() {
      const zone = document.getElementById('joystick-zone');
      const knob = document.getElementById('joystick-knob');
      let touchId = null;

      const handleMove = (clientX, clientY) => {
        const rect = zone.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const maxR = 40;
        let dx = clientX - cx;
        let dy = clientY - cy;
        const d = Math.hypot(dx, dy);
        if (d > maxR) {
          dx = (dx / d) * maxR;
          dy = (dy / d) * maxR;
        }
        knob.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
        this.touch.steer = dx / maxR;
        this.touch.throttle = clamp(-dy / maxR, -0.35, 1.0);
      };

      zone.addEventListener('touchstart', (e) => {
        e.preventDefault();
        const t = e.changedTouches[0];
        touchId = t.identifier;
        this.touch.active = true;
        handleMove(t.clientX, t.clientY);
      }, { passive: false });

      zone.addEventListener('touchmove', (e) => {
        e.preventDefault();
        for (const t of e.changedTouches) {
          if (t.identifier === touchId) handleMove(t.clientX, t.clientY);
        }
      }, { passive: false });

      const endTouch = (e) => {
        for (const t of e.changedTouches) {
          if (t.identifier === touchId) {
            touchId = null;
            this.touch.active = false;
            this.touch.steer = 0;
            this.touch.throttle = null;
            knob.style.transform = 'translate(-50%, -50%)';
          }
        }
      };
      zone.addEventListener('touchend', endTouch);
      zone.addEventListener('touchcancel', endTouch);

      document.getElementById('touch-port').addEventListener('touchstart', (e) => {
        e.preventDefault();
        this.player.fireBroadside(-1, this);
      }, { passive: false });

      document.getElementById('touch-starboard').addEventListener('touchstart', (e) => {
        e.preventDefault();
        this.player.fireBroadside(1, this);
      }, { passive: false });

      document.getElementById('touch-harpoon').addEventListener('touchstart', (e) => {
        e.preventDefault();
        // Force auto-aim nearest on touch
        this.mouse.worldX = this.player.x;
        this.mouse.worldY = this.player.y;
        this.fireHarpoonAtCursorOrNearest();
      }, { passive: false });

      const reelBtn = document.getElementById('touch-reel');
      reelBtn.addEventListener('touchstart', (e) => { e.preventDefault(); this.touch.reel = true; }, { passive: false });
      reelBtn.addEventListener('touchend', () => { this.touch.reel = false; });
      reelBtn.addEventListener('touchcancel', () => { this.touch.reel = false; });
    }

    toggleHelp(force) {
      const modal = document.getElementById('help-modal');
      const show = typeof force === 'boolean' ? force : modal.classList.contains('hidden');
      modal.classList.toggle('hidden', !show);
      this.paused = show;
    }

    resize() {
      this.width = global.innerWidth;
      this.height = global.innerHeight;
      this.canvas.width = this.width;
      this.canvas.height = this.height;
      this.ctx.imageSmoothingEnabled = false;

      const s = PV.WORLD.seaBufferScale;
      this.seaCanvas.width = Math.max(64, Math.ceil(this.width / s));
      this.seaCanvas.height = Math.max(64, Math.ceil(this.height / s));
      this.seaImg = this.seaCtx.createImageData(this.seaCanvas.width, this.seaCanvas.height);
      this.initRain();
    }

    handleCollisions() {
      const allShips = [this.player, ...this.enemies].filter((s) => !s.dead && !s.sinking);

      // 1. Ship vs Island collisions (with harpoon SLAM damage!)
      for (const s of allShips) {
        for (const isl of this.islands) {
          const dx = s.x - isl.x;
          const dy = s.y - isl.y;
          const d = Math.hypot(dx, dy) || 1;
          const minD = s.radius + isl.radius;
          if (d < minD) {
            const nx = dx / d;
            const ny = dy / d;
            const overlap = minD - d;
            s.x += nx * overlap;
            s.y += ny * overlap;

            const impactSpeed = -(s.vx * nx + s.vy * ny);
            if (impactSpeed > 0) {
              s.vx += nx * impactSpeed * 1.45;
              s.vy += ny * impactSpeed * 1.45;

              if (impactSpeed >= PV.HARPOON.slamSpeedThreshold && s.slamCooldown <= 0) {
                const isHarpoonSlam = !s.isPlayer && (s.hookedBy || s.flungTimer > 0);
                const dmg = Math.round(impactSpeed * PV.HARPOON.slamDamageMultiplier * (isHarpoonSlam ? 1.55 : 0.7));
                s.slamCooldown = 0.7;
                s.damage(dmg, this, 'slam');
                if (isHarpoonSlam) this.stats.slams++;
                this.spawnText(s.x, s.y - 26, (isHarpoonSlam ? '甩撞礁石 -' : '触礁 -') + dmg, '#fb923c');
                this.addShake(isHarpoonSlam ? 9 : 5);
                PV.Audio.playHit(true);
              }
            }
          }
        }
      }

      // 2. Ship vs Ship collisions (drag enemy into another enemy for massive crash!)
      for (let i = 0; i < allShips.length; i++) {
        for (let j = i + 1; j < allShips.length; j++) {
          const a = allShips[i];
          const b = allShips[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 1;
          const minD = a.radius + b.radius;
          if (d < minD) {
            const nx = dx / d;
            const ny = dy / d;
            const overlap = (minD - d) * 0.5;
            a.x -= nx * overlap;
            a.y -= ny * overlap;
            b.x += nx * overlap;
            b.y += ny * overlap;

            const rvx = b.vx - a.vx;
            const rvy = b.vy - a.vy;
            const sepVel = rvx * nx + rvy * ny;
            if (sepVel < 0) {
              const impact = -sepVel;
              const impulse = (1.55 * impact) / (1 / a.mass + 1 / b.mass);
              a.vx -= (impulse / a.mass) * nx;
              a.vy -= (impulse / a.mass) * ny;
              b.vx += (impulse / b.mass) * nx;
              b.vy += (impulse / b.mass) * ny;

              if (impact >= PV.HARPOON.slamSpeedThreshold * 0.9) {
                const harpoonInvolved = a.hookedBy || b.hookedBy || a.flungTimer > 0 || b.flungTimer > 0;
                const dmg = Math.round(impact * PV.HARPOON.slamDamageMultiplier * (harpoonInvolved ? 1.5 : 0.65));
                if (!a.isPlayer && a.slamCooldown <= 0) {
                  a.slamCooldown = 0.65;
                  a.damage(dmg, this, 'slam');
                  this.spawnText(a.x, a.y - 24, '撞击 -' + dmg, '#fb923c');
                }
                if (!b.isPlayer && b.slamCooldown <= 0) {
                  b.slamCooldown = 0.65;
                  b.damage(dmg, this, 'slam');
                  this.spawnText(b.x, b.y - 24, '撞击 -' + dmg, '#fb923c');
                }
                if (harpoonInvolved) this.stats.slams++;
                this.addShake(harpoonInvolved ? 10 : 5);
                PV.Audio.playHit(true);
              }
            }
          }
        }
      }
    }

    updateCannonballs(dt) {
      for (let i = this.cannonballs.length - 1; i >= 0; i--) {
        const b = this.cannonballs[i];
        b.age += dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        b.vz -= PV.GRAVITY * dt;

        // Short tracer trail
        b.trail.push({ x: b.x, y: b.y, z: b.z });
        if (b.trail.length > 5) b.trail.shift();

        // 1. Check hit on ships
        let hit = false;
        const targets = b.isPlayer ? this.enemies : [this.player];
        for (const t of targets) {
          if (t.dead || t.sinking) continue;
          const d = Math.hypot(b.x - t.x, b.y - t.y);
          if (d <= t.radius + 5 && b.z <= t.z + 34 && b.z >= t.z - 8) {
            t.damage(b.damage, this, 'cannon');
            this.spawnText(b.x, b.y - 18, '-' + b.damage, b.isPlayer ? '#ffd166' : '#f87171');
            if (t.isPlayer) this.addShake(5);
            PV.Audio.playHit(false);
            hit = true;
            break;
          }
        }
        if (hit) {
          this.cannonballs.splice(i, 1);
          continue;
        }

        // 2. Check hit on islands
        for (const isl of this.islands) {
          if (Math.hypot(b.x - isl.x, b.y - isl.y) <= isl.radius && b.z < 30) {
            this.spawnSplash(b.x, b.y, false);
            hit = true;
            break;
          }
        }
        if (hit) {
          this.cannonballs.splice(i, 1);
          continue;
        }

        // 3. CORE MECHANIC: Check wave height field! Waves literally block & swallow cannonballs!
        const waveH = PV.Waves.getHeight(b.x, b.y, this.time, this.weather);
        if (b.z <= waveH) {
          // Was it swallowed mid-flight by a rising wave crest?
          const blockedByWave = waveH >= this.weather.blockThreshold && b.age < 1.15;
          if (blockedByWave) {
            this.stats.wavesBlocked++;
            this.spawnSplash(b.x, b.y, true);
            if (Math.hypot(b.x - this.player.x, b.y - this.player.y) < 520) {
              this.spawnText(b.x, b.y - 14, '巨浪吞弹!', '#7dd3fc');
            }
          } else {
            this.spawnSplash(b.x, b.y, false);
          }
          this.cannonballs.splice(i, 1);
          continue;
        }

        if (b.age > 3.5) {
          this.cannonballs.splice(i, 1);
        }
      }
    }

    updateWeather(dt) {
      // Rain drops
      const rc = this.weather.rainCount;
      for (let i = 0; i < rc; i++) {
        const d = this.rainDrops[i];
        d.x -= d.spd * 0.25 * dt;
        d.y += d.spd * dt;
        if (d.y > this.height + 20) {
          d.y = -20;
          d.x = Math.random() * (this.width + 200);
        }
        if (d.x < -40) d.x = this.width + 40;
      }

      // Lightning in storm weather
      if (this.lightningFlash > 0) {
        this.lightningFlash = Math.max(0, this.lightningFlash - dt * 2.6);
      }
      for (let i = this.lightningBolts.length - 1; i >= 0; i--) {
        this.lightningBolts[i].life -= dt;
        if (this.lightningBolts[i].life <= 0) this.lightningBolts.splice(i, 1);
      }

      if (this.weather.lightning) {
        this.lightningTimer -= dt;
        if (this.lightningTimer <= 0) {
          this.lightningTimer = 3.5 + Math.random() * 5.0;
          this.lightningFlash = 1.0;
          // Create jagged lightning bolt across upper screen
          const pts = [];
          let bx = this.width * (0.12 + Math.random() * 0.76);
          let by = 0;
          pts.push({ x: bx, y: by });
          for (let s = 0; s < 8; s++) {
            bx += (Math.random() - 0.5) * 65;
            by += this.height * (0.07 + Math.random() * 0.06);
            pts.push({ x: bx, y: by });
          }
          this.lightningBolts.push({ pts, life: 0.28 });
          this.addShake(4);
          PV.Audio.playThunder();
        }
      }
    }

    update(dt) {
      if (this.paused) return;
      this.time += dt;

      // Player input
      const pInput = { steer: 0, throttleDelta: 0 };
      if (this.touch.active) {
        pInput.steer = this.touch.steer;
        pInput.targetThrottle = this.touch.throttle;
      } else {
        if (this.keys['a'] || this.keys['arrowleft']) pInput.steer -= 1;
        if (this.keys['d'] || this.keys['arrowright']) pInput.steer += 1;
        if (this.keys['w'] || this.keys['arrowup']) pInput.throttleDelta += 1;
        if (this.keys['s'] || this.keys['arrowdown']) pInput.throttleDelta -= 1;
      }

      this.player.update(dt, pInput, this);

      // Harpoon reel & update
      if (this.keys['r'] || this.keys['shift'] || this.touch.reel) {
        this.harpoon.reelIn(dt);
      }
      this.harpoon.update(
        dt,
        this.enemies,
        this.islands,
        (x, y, big) => this.spawnSplash(x, y, big),
        (x, y, txt, col) => this.spawnText(x, y, txt, col)
      );

      // Update enemies & maintain active fleet
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (e.dead) {
          this.enemies.splice(i, 1);
          continue;
        }
        const ai = e.updateAI(dt, this);
        e.update(dt, ai, this);
      }

      // Respawn enemies to keep sea battles lively
      this.spawnTimer -= dt;
      if (this.enemies.length < 5 && this.spawnTimer <= 0 && !this.player.dead) {
        this.spawnTimer = 3.8;
        const ang = Math.random() * Math.PI * 2;
        const dist = 540 + Math.random() * 220;
        const sx = clamp(this.player.x + Math.cos(ang) * dist, 150, PV.WORLD.width - 150);
        const sy = clamp(this.player.y + Math.sin(ang) * dist, 150, PV.WORLD.height - 150);
        const type = Math.random() < 0.35 ? 'frigate' : 'sloop';
        this.spawnEnemy(type, sx, sy, ang + Math.PI);
      }

      this.handleCollisions();
      this.updateCannonballs(dt);
      this.updateWeather(dt);

      // Particles
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.age += dt;
        if (p.age >= p.life) {
          this.particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.type === 'splash' || p.type === 'debris') {
          p.vz -= PV.GRAVITY * 1.1 * dt;
        } else {
          p.vx *= 0.94;
          p.vy *= 0.94;
          p.size += dt * 4.5;
        }
      }

      // Floating texts
      for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
        const ft = this.floatingTexts[i];
        ft.age += dt;
        ft.y -= dt * 26;
        if (ft.age >= ft.life) this.floatingTexts.splice(i, 1);
      }

      // Smooth camera following player with velocity lead + screen shake
      const leadX = this.player.vx * 0.28;
      const leadY = this.player.vy * 0.28;
      const targetCamX = this.player.x + leadX - this.width * 0.5;
      const targetCamY = this.player.y + leadY - this.height * 0.5;
      this.camX += (targetCamX - this.camX) * Math.min(1, dt * 6.5);
      this.camY += (targetCamY - this.camY) * Math.min(1, dt * 6.5);

      if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 26);

      this.mouse.worldX = this.mouse.x + this.camX;
      this.mouse.worldY = this.mouse.y + this.camY;

      // Check Game Over
      if (this.player.dead) {
        const go = document.getElementById('gameover-modal');
        if (go.classList.contains('hidden')) {
          document.getElementById('go-kills').textContent = this.stats.kills;
          document.getElementById('go-blocks').textContent = this.stats.wavesBlocked;
          document.getElementById('go-slams').textContent = this.stats.slams;
          go.classList.remove('hidden');
        }
      }

      this.updateHUD();
    }

    renderOcean(camX, camY) {
      const sw = this.seaCanvas.width;
      const sh = this.seaCanvas.height;
      const scale = PV.WORLD.seaBufferScale;
      const data = this.seaImg.data;
      const w = this.weather;
      const t = this.time;
      const flash = this.lightningFlash * 75;

      // Pre-filter visible islands for shallow turquoise coral rendering
      const visIslands = [];
      for (let i = 0; i < this.islands.length; i++) {
        const isl = this.islands[i];
        const rx = isl.x - camX;
        const ry = isl.y - camY;
        const pad = isl.reefRadius + 40;
        if (rx > -pad && rx < this.width + pad && ry > -pad && ry < this.height + pad) {
          visIslands.push(isl);
        }
      }

      let ptr = 0;
      for (let py = 0; py < sh; py++) {
        const wy = camY + py * scale;
        for (let px = 0; px < sw; px++) {
          const wx = camX + px * scale;
          const h = PV.Waves.getHeight(wx, wy, t, w);
          const hNext = PV.Waves.getHeight(wx + 10, wy + 5, t, w);
          const slope = (h - hNext) * 0.14;

          // Base ocean depth gradient + shallow coral reefs around islands
          const shallow = visIslands.length > 0 ? PV.Waves.getShallowness(wx, wy, visIslands) : 0;
          const ht = clamp((h + 10) / (w.swellAmp + 14), 0, 1);

          let r = lerp(w.deepColor[0], w.midColor[0], ht);
          let g = lerp(w.deepColor[1], w.midColor[1], ht);
          let b = lerp(w.deepColor[2], w.midColor[2], ht);

          if (shallow > 0.02) {
            // Turquoise shallow water + dappled coral patches
            const coralNoise = Math.sin(wx * 0.055) * Math.cos(wy * 0.055);
            const st = clamp(shallow * 1.15, 0, 1);
            r = lerp(r, w.shallowColor[0], st);
            g = lerp(g, w.shallowColor[1], st);
            b = lerp(b, w.shallowColor[2], st);
            if (shallow > 0.55) {
              const sandT = (shallow - 0.55) / 0.45;
              r = lerp(r, w.sandColor[0], sandT * 0.65);
              g = lerp(g, w.sandColor[1], sandT * 0.65);
              b = lerp(b, w.sandColor[2], sandT * 0.65);
            } else if (coralNoise > 0.42 && shallow > 0.2) {
              // Subtle submerged coral reef texture
              r *= 0.86;
              g *= 0.92;
              b *= 0.88;
            }
          }

          // Wave slope lighting (bright sunward ridge, darker trough)
          const light = clamp(slope * 26, -24, 34);
          r += light;
          g += light * 1.05;
          b += light * 1.1;

          // Prominent organic foaming white wave crests (sweeping whitecap ridges!)
          if (h > w.crestThreshold - 1.5) {
            const foamNoise =
              Math.sin(wx * 0.055 + wy * 0.032 + t * 2.2) * 0.5 +
              Math.cos(wx * 0.095 - wy * 0.078 - t * 1.7) * 0.5;
            const effectiveH = h + foamNoise * 2.4;
            if (effectiveH > w.crestThreshold) {
              const foamT = clamp((effectiveH - w.crestThreshold) / 5.5, 0, 1);
              const ft = foamT > 0.55 ? 0.92 : foamT * 1.15;
              r = lerp(r, w.foamColor[0], clamp(ft, 0, 0.95));
              g = lerp(g, w.foamColor[1], clamp(ft, 0, 0.95));
              b = lerp(b, w.foamColor[2], clamp(ft, 0, 0.95));
            }
          }

          // Lightning illumination
          if (flash > 1) {
            r += flash * 0.8;
            g += flash * 0.9;
            b += flash;
          }

          data[ptr++] = clamp(r, 0, 255);
          data[ptr++] = clamp(g, 0, 255);
          data[ptr++] = clamp(b, 0, 255);
          data[ptr++] = 255;
        }
      }

      this.seaCtx.putImageData(this.seaImg, 0, 0);
      this.ctx.imageSmoothingEnabled = false;
      this.ctx.drawImage(this.seaCanvas, 0, 0, this.width, this.height);
    }

    renderBroadsideGuides(camX, camY) {
      const p = this.player;
      if (p.dead || p.sinking) return;
      const ctx = this.ctx;
      const px = p.x - camX;
      const py = p.y - camY - p.z * 0.5;

      // Subtle red aiming lines on port & starboard (signature look from @Kfowever's demo!)
      const drawArc = (side, ready) => {
        const base = p.angle + side * Math.PI * 0.5;
        const spread = 0.2;
        const range = 225;
        ctx.save();
        ctx.strokeStyle = ready ? 'rgba(248, 92, 92, 0.36)' : 'rgba(180, 120, 120, 0.14)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(base - spread) * range, py + Math.sin(base - spread) * range);
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(base + spread) * range, py + Math.sin(base + spread) * range);
        ctx.stroke();
        ctx.restore();
      };

      drawArc(-1, p.portCd <= 0);
      drawArc(1, p.starboardCd <= 0);
    }

    render() {
      const ctx = this.ctx;
      const sx = (Math.random() - 0.5) * this.shake;
      const sy = (Math.random() - 0.5) * this.shake;
      const camX = Math.round(this.camX + sx);
      const camY = Math.round(this.camY + sy);

      // 1. Pixelated wave height-field ocean
      this.renderOcean(camX, camY);

      // 2. Ship V-shaped foam wakes
      const allShips = [this.player, ...this.enemies];
      for (const ship of allShips) {
        for (const wk of ship.wakes) {
          const alpha = (1 - wk.age / wk.maxAge) * 0.52;
          const wx = wk.x - camX;
          const wy = wk.y - camY;
          ctx.fillStyle = 'rgba(232, 248, 255, ' + alpha.toFixed(2) + ')';
          const sz = 4 + (1 - wk.age / wk.maxAge) * 4;
          ctx.fillRect(wx + wk.nx * wk.spread - sz * 0.5, wy + wk.ny * wk.spread - sz * 0.5, sz, sz);
          ctx.fillRect(wx - wk.nx * wk.spread - sz * 0.5, wy - wk.ny * wk.spread - sz * 0.5, sz, sz);
        }
      }

      // 3. Broadside aiming lines
      this.renderBroadsideGuides(camX, camY);

      // 4. Depth-sorted world objects (Islands + Ships)
      const drawList = [];
      for (const isl of this.islands) {
        if (isl.x + 140 < camX || isl.x - 140 > camX + this.width || isl.y + 140 < camY || isl.y - 140 > camY + this.height) {
          continue;
        }
        drawList.push({ y: isl.y, kind: 'island', obj: isl });
      }
      for (const ship of allShips) {
        if (ship.dead) continue;
        drawList.push({ y: ship.y, kind: 'ship', obj: ship });
      }
      drawList.sort((a, b) => a.y - b.y);

      const lantern = this.weather.lanternGlow;

      for (const item of drawList) {
        if (item.kind === 'island') {
          const isl = item.obj;
          PV.Sprites.drawStack(ctx, isl.sprite, isl.x - camX, isl.y - camY, 0, 0, 0, 0, 2.0, 0);
        } else {
          const s = item.obj;
          const stack = PV.Sprites.get(s.spec.spriteKey);
          const screenX = s.x - camX;
          const screenY = s.y - camY;
          const zLift = s.sinking ? s.z : Math.max(-4, s.z);

          PV.Sprites.drawStack(
            ctx,
            stack,
            screenX,
            screenY,
            s.angle,
            zLift,
            s.tiltX,
            s.tiltY,
            s.spec.scale,
            lantern
          );

          // Hit flash ring
          if (s.hitFlash > 0) {
            ctx.strokeStyle = 'rgba(255, 220, 120, 0.85)';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(screenX, screenY - zLift - 12, s.radius * 1.05, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Enemy marker & compact HP bar (matching @Kfowever's red triangle + bar)
          if (!s.isPlayer && !s.sinking) {
            const barY = screenY - zLift - 48;
            const bw = 34;
            ctx.fillStyle = 'rgba(15, 20, 28, 0.8)';
            ctx.fillRect(screenX - bw * 0.5 - 1, barY - 1, bw + 2, 6);
            ctx.fillStyle = '#e03131';
            ctx.fillRect(screenX - bw * 0.5, barY, bw * (s.hp / s.maxHp), 4);
            // Red enemy triangle
            ctx.fillStyle = '#ff4d4d';
            ctx.beginPath();
            ctx.moveTo(screenX, barY - 3);
            ctx.lineTo(screenX - 4, barY - 9);
            ctx.lineTo(screenX + 4, barY - 9);
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // 5. Chain Harpoon (Verlet rope!)
      this.harpoon.draw(ctx, camX, camY, this.time, this.weather);

      // 6. 3D Cannonballs (water shadow + elevated ball + tracer)
      for (const b of this.cannonballs) {
        const bx = b.x - camX;
        const by = b.y - camY;
        const waveH = PV.Waves.getHeight(b.x, b.y, this.time, this.weather);

        // Shadow on water surface
        ctx.fillStyle = 'rgba(0, 10, 20, 0.35)';
        ctx.beginPath();
        ctx.ellipse(bx, by - waveH * 0.45, 4, 2.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // Orange tracer line
        if (b.trail.length > 1) {
          ctx.strokeStyle = b.isPlayer ? 'rgba(255, 209, 102, 0.6)' : 'rgba(255, 110, 90, 0.55)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let ti = 0; ti < b.trail.length; ti++) {
            const pt = b.trail[ti];
            const tx = pt.x - camX;
            const ty = pt.y - camY - pt.z * 0.72;
            if (ti === 0) ctx.moveTo(tx, ty);
            else ctx.lineTo(tx, ty);
          }
          ctx.stroke();
        }

        // Elevated cannonball
        const ballY = by - b.z * 0.72;
        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.arc(bx, ballY, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffd166';
        ctx.fillRect(bx - 1, ballY - 2, 2, 2);
      }

      // 7. Particles (smoke, splashes, fire, wood splinters)
      for (const p of this.particles) {
        const alpha = 1 - p.age / p.life;
        const px = p.x - camX;
        const py = p.y - camY - Math.max(0, p.z) * 0.7;
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.fillStyle = p.color;
        ctx.fillRect(px - p.size * 0.5, py - p.size * 0.5, p.size, p.size);
      }
      ctx.globalAlpha = 1;

      // 8. Weather overlay: Night tint, Rain streaks, Lightning bolts
      if (this.weather.ambientDark > 0) {
        const dark = Math.max(0, this.weather.ambientDark - this.lightningFlash * 0.45);
        ctx.fillStyle = 'rgba(4, 12, 26, ' + dark.toFixed(2) + ')';
        ctx.fillRect(0, 0, this.width, this.height);
      }

      if (this.weather.rainCount > 0) {
        ctx.strokeStyle = 'rgba(186, 218, 245, 0.38)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let i = 0; i < this.weather.rainCount; i++) {
          const d = this.rainDrops[i];
          ctx.moveTo(d.x, d.y);
          ctx.lineTo(d.x - d.len * 0.28, d.y + d.len);
        }
        ctx.stroke();
      }

      for (const bolt of this.lightningBolts) {
        ctx.save();
        ctx.strokeStyle = 'rgba(224, 242, 255, ' + clamp(bolt.life * 4, 0, 1).toFixed(2) + ')';
        ctx.lineWidth = 3;
        ctx.shadowColor = '#7dd3fc';
        ctx.shadowBlur = 16;
        ctx.beginPath();
        for (let i = 0; i < bolt.pts.length; i++) {
          const pt = bolt.pts[i];
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 9. Floating combat & wave-block callouts
      ctx.font = 'bold 13px ui-monospace, monospace';
      ctx.textAlign = 'center';
      for (const ft of this.floatingTexts) {
        const alpha = 1 - ft.age / ft.life;
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.fillStyle = '#08121c';
        ctx.fillText(ft.text, ft.x - camX + 1, ft.y - camY + 1);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, ft.x - camX, ft.y - camY);
      }
      ctx.globalAlpha = 1;

      // 10. Compass rose
      this.renderCompass();
    }

    renderCompass() {
      const ctx = this.compassCtx;
      const w = this.compassCanvas.width;
      const h = this.compassCanvas.height;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const r = 34;

      ctx.clearRect(0, 0, w, h);

      // Brass rim & dark face
      ctx.fillStyle = 'rgba(14, 24, 36, 0.85)';
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#c9974c';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Cardinal ticks
      ctx.fillStyle = '#f4ead5';
      ctx.font = 'bold 9px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('N', cx, cy - r + 8);
      ctx.fillText('S', cx, cy + r - 8);
      ctx.fillText('E', cx + r - 8, cy);
      ctx.fillText('W', cx - r + 8, cy);

      // Wind arrow (cyan)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.windAngle);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-14, 0);
      ctx.lineTo(14, 0);
      ctx.lineTo(9, -4);
      ctx.moveTo(14, 0);
      ctx.lineTo(9, 4);
      ctx.stroke();
      ctx.restore();

      // Ship heading needle (red/gold)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.player.angle);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.moveTo(20, 0);
      ctx.lineTo(-4, -4.5);
      ctx.lineTo(-4, 4.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.moveTo(-16, 0);
      ctx.lineTo(-4, -3.5);
      ctx.lineTo(-4, 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    updateHUD() {
      const p = this.player;
      const ratio = p.hp / p.maxHp;
      const filled = Math.ceil(ratio * this.hpSegEls.length);
      for (let i = 0; i < this.hpSegEls.length; i++) {
        this.hpSegEls[i].classList.toggle('filled', i < filled);
      }

      const portPct = (1 - p.portCd / p.spec.cannonCooldown) * 100;
      const starPct = (1 - p.starboardCd / p.spec.cannonCooldown) * 100;
      document.getElementById('port-cd').style.width = clamp(portPct, 0, 100) + '%';
      document.getElementById('starboard-cd').style.width = clamp(starPct, 0, 100) + '%';
      document.getElementById('port-badge').classList.toggle('ready', p.portCd <= 0);
      document.getElementById('starboard-badge').classList.toggle('ready', p.starboardCd <= 0);

      const hBadge = document.getElementById('harpoon-badge');
      const hLabel = document.getElementById('harpoon-label');
      if (this.harpoon.state === 'hooked') {
        hBadge.classList.add('hooked');
        hLabel.textContent = this.harpoon.targetType === 'ship' ? '已钩敌舰 (R收链)' : '已钩礁石 (绕甩)';
      } else if (this.harpoon.state === 'flying') {
        hBadge.classList.remove('hooked');
        hLabel.textContent = '发射中...';
      } else {
        hBadge.classList.remove('hooked');
        hLabel.textContent = '鱼叉就绪';
      }

      document.getElementById('kill-count').textContent = this.stats.kills;
      document.getElementById('wave-block-count').textContent = this.stats.wavesBlocked;

      const sailPct = clamp((p.throttle + 0.35) / 1.35, 0, 1) * 100;
      document.getElementById('sail-fill').style.height = sailPct.toFixed(0) + '%';
    }

    start() {
      let last = performance.now();
      const loop = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        this.update(dt);
        this.render();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    }
  }

  global.addEventListener('DOMContentLoaded', () => {
    const game = new Game();
    global.__GAME__ = game;
    game.start();
  });
})(window);

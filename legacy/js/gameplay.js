(function (global) {
  'use strict';
  const PV = global.PV;
  const Game = PV.Game;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const $ = (id) => document.getElementById(id);

  Object.assign(Game.prototype, {
    initHUD() {
      $('hp-segments').innerHTML = '';
      const frame = document.querySelector('.hp-frame');
      this.hpSegEls = [];
      const health = PV.Assets.ui('hud_health_bar');
      if (health) {
        frame.classList.add('art-health');
        $('hp-segments').style.display = 'none';
        this.hpArt = document.createElement('canvas');
        this.hpArt.width = 159; this.hpArt.height = 18;
        this.hpArt.id = 'hp-art';
        frame.appendChild(this.hpArt);
      } else {
        for (let i = 0; i < 3; i++) {
          const div = document.createElement('div');
          div.className = 'hp-seg filled';
          $('hp-segments').appendChild(div);
          this.hpSegEls.push(div);
        }
      }
      const row = document.createElement('div');
      row.className = 'hud-lower-left';
      const portrait = PV.Assets.uiPath('hud_portrait');
      if (portrait) {
        const img = document.createElement('img');
        img.src = portrait; img.alt = '玩家船';
        img.className = 'hud-portrait';
        row.appendChild(img);
      }
      const bars = document.querySelector('.sub-bars');
      bars.parentNode.insertBefore(row, bars);
      row.appendChild(bars);

      const mapIcon = PV.Assets.uiPath('hud_minimap_button');
      if (mapIcon) {
        const btn = $('btn-minimap');
        btn.innerHTML = '';
        const img = document.createElement('img');
        img.src = mapIcon; img.alt = '小地图';
        btn.appendChild(img);
        const label = document.createElement('span');
        label.className = 'map-label'; label.textContent = '地图';
        btn.appendChild(label);
      }
      this.bindExtraEvents();
    },

    bindExtraEvents() {
      $('btn-minimap').addEventListener('click', () => this.toggleMinimap());
      $('btn-resume').addEventListener('click', () => this.togglePause(false));
      $('btn-training').addEventListener('click', () => {
        this.training = !this.training;
        this.toggleHelp(false);
        this.reset();
      });
      $('btn-weapon').addEventListener('click', () => {
        this.aimMode = this.aimMode === 'cannon' ? 'harpoon' : 'cannon';
        this.updateWeaponButton();
      });
      global.addEventListener('blur', () => { this.keys = {}; this.touch.reel = false; });

      const unlock = () => PV.Audio.startAmbient(this.weather);
      global.addEventListener('pointerdown', unlock);
      global.addEventListener('keydown', unlock);

      const mobileRelease = $('touch-release');
      if (mobileRelease) mobileRelease.addEventListener('touchstart', (e) => {
        e.preventDefault(); this.harpoon.release();
      }, { passive: false });
    },

    reset(training) {
      if (typeof training === 'boolean') this.training = training;
      if (this.training === undefined) {
        this.training = new URLSearchParams(global.location.search).get('training') === '1';
      }
      this.time = 0;
      this.cannonballs = [];
      this.particles = [];
      this.effects = [];
      this.floatingTexts = [];
      this.collisionPairs = new Map();
      this.stats = { kills: 0, wavesBlocked: 0, enemyWavesBlocked: 0, slams: 0, fired: 0, enemyFired: 0, hits: 0 };
      this.outcome = null;
      this.endTimer = 0;
      this.betweenWaves = 0;
      this.hitstop = 0;
      this.waveNumber = 0;
      this.firstBlockShown = false;
      this.paused = false;
      this.lightningFlash = 0;
      this.lightningAge = -1;
      this.lightningBolts = [];
      this.lightningTimer = PV.WEATHER_RULES.lightningMin + Math.random() * (PV.WEATHER_RULES.lightningMax - PV.WEATHER_RULES.lightningMin);
      this.aimMode = this.aimMode || 'cannon';
      this.keys = this.keys || {};

      // 每局固定风向。
      this.windAngle = 53 * Math.PI / 180; // 美术角 −53°（逆时针为正），向右下方推进
      PV.windAngle = this.windAngle;

      this.islands = [];
      const cx = PV.WORLD.width / 2, cy = PV.WORLD.height / 2;
      const presets = [
        [270,-180,44,true],[ -310,165,52,true],[380,280,34,false],[-260,-290,36,false],
        [760,-420,58,true],[-720,-350,46,true],[680,620,48,true],[-680,580,42,false],
        [110,-680,40,false],[-120,720,54,true],[1020,80,44,false],[-1040,-60,50,true],
      ];
      presets.forEach((p, i) => {
        this.islands.push({
          x: cx + p[0], y: cy + p[1], radius: p[2], reefRadius: p[2] * 2.55,
          sprite: (() => {
            const name = p[3] ? 'island_palm' : 'island_rock';
            const art = PV.Assets.islands && (PV.Assets.islands[name] ||
              PV.Assets.islands[p[3] ? 'island_palm' : 'island_rock']);
            return art || PV.Sprites.createIslandSprite(p[2], p[3], 101 + i * 101);
          })(),
        });
      });

      // 沙洲与半沉船按美术原尺寸放置，碰撞范围与贴图一致。
      for (const [name, dx, dy] of [['island_sandbar', -850, 120], ['island_wreck', 850, -40]]) {
        const art = PV.Assets.islands && PV.Assets.islands[name];
        const radius = art ? Math.round(art.radius * 2) : 30;
        this.islands.push({
          x: cx + dx, y: cy + dy, radius, reefRadius: radius * 2.55,
          sprite: art || PV.Sprites.createIslandSprite(radius, false, 1500),
        });
      }

      // 装饰性珊瑚礁，不参与碰撞。
      this.reefs = [];
      let seed = 73;
      const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
      for (const isl of this.islands) {
        for (let j = 0; j < 3; j++) {
          const a = rand() * Math.PI * 2;
          const d = isl.radius + 55 + rand() * isl.radius * 1.4;
          this.reefs.push({ x: isl.x + Math.cos(a) * d, y: isl.y + Math.sin(a) * d, kind: Math.floor(rand() * 3) });
        }
      }
      for (let j = 0; j < 55; j++) {
        this.reefs.push({ x: 80 + rand() * 3040, y: 80 + rand() * 3040, kind: j % 3 });
      }
      this.reefs.push(
        { x: cx - 130, y: cy - 80, kind: 2 },
        { x: cx + 150, y: cy + 160, kind: 1 },
        { x: cx - 180, y: cy + 270, kind: 0 },
        { x: cx + 400, y: cy + 40, kind: 2 }
      );

      this.player = new PV.Ship('player', cx, cy, -Math.PI * 0.25, true);
      this.harpoon = new PV.ChainHarpoon(this.player);
      this.harpoon.game = this;
      this.enemies = [];
      this.camX = cx - this.width / 2;
      this.camY = cy - this.height / 2;

      $('gameover-modal').classList.add('hidden');
      $('pause-modal').classList.add('hidden');
      $('help-modal').classList.add('hidden');

      if (this.training) {
        this.setWeather('sunny', true);
        const target = this.spawnEnemy('brig', cx + Math.cos(this.player.angle + Math.PI / 2) * 170,
          cy + Math.sin(this.player.angle + Math.PI / 2) * 170, this.player.angle);
        target.training = true;
        target.hp = target.maxHp = 200;
        this.banner('训练模式', '右侧为静止靶船；按 H 可退出训练', 3);
      } else {
        this.startWave(1);
      }
      this.player.z = PV.Waves.getHeight(this.player.x, this.player.y, 0, this.weather);
      for (const e of this.enemies) e.z = PV.Waves.getHeight(e.x, e.y, 0, this.weather);
      this.initRain();
      this.updateWeaponButton();
      this.updateHUD();
    },

    banner(title, text, duration = 2.5) {
      this.message = { title, text, age: 0, duration };
    },

    startWave(n) {
      this.waveNumber = n;
      const def = PV.ENCOUNTERS[n - 1];
      this.setWeather(def.weather, n === 1);
      const base = Math.random() * Math.PI * 2;
      def.ships.forEach((type, i) => {
        const angle = base + i * Math.PI * 2 / def.ships.length;
        let x = 0, y = 0;
        for (let attempt = 0; attempt < 12; attempt++) {
          const a = angle + attempt * 0.37;
          const ca = Math.cos(a), sa = Math.sin(a);
          // 射线与画面矩形相交，再向外延伸 200 世界像素。
          const tx = Math.abs(ca) > 1e-5 ? (this.width / 2) / Math.abs(ca) : Infinity;
          const ty = Math.abs(sa) > 1e-5 ? (this.height / 2) / Math.abs(sa) : Infinity;
          const d = Math.min(tx, ty) + PV.WAVE_RULES.spawnOffset;
          x = clamp(this.player.x + ca * d, 80, PV.WORLD.width - 80);
          y = clamp(this.player.y + sa * d, 80, PV.WORLD.height - 80);
          const blocked = this.islands.some(isl => Math.hypot(isl.x - x, isl.y - y) < isl.radius + 80);
          const offscreen = Math.abs(x - (this.camX + this.width / 2)) > this.width / 2 ||
                            Math.abs(y - (this.camY + this.height / 2)) > this.height / 2;
          if (!blocked && offscreen) break;
        }
        const e = this.spawnEnemy(type, x, y, Math.atan2(this.player.y - y, this.player.x - x));
        e.z = PV.Waves.getHeight(x, y, this.time, this.weather);
      });
      this.banner('第 ' + n + ' / ' + PV.ENCOUNTERS.length + ' 波',
        this.weather.label + ' · ' + def.ships.length + ' 艘敌船逼近', 2.8);
    },

    activeEnemies() {
      return this.enemies.filter(e => !e.dead && !e.sinking && !e.training);
    },

    updateEncounter(dt) {
      if (this.outcome) {
        this.endTimer += dt;
        if (this.outcome === 'defeat' && this.endTimer >= 1.2) this.showResult();
        return;
      }
      if (this.player.hp <= 0) {
        this.finish('defeat');
        return;
      }
      if (this.training) {
        const old = this.enemies.find(e => e.training);
        if (!old || old.dead) {
          const p = this.player;
          const a = p.angle + Math.PI / 2;
          const t = this.spawnEnemy('brig', p.x + Math.cos(a) * 170, p.y + Math.sin(a) * 170, p.angle);
          t.training = true; t.hp = t.maxHp = 200;
        }
        return;
      }
      if (this.betweenWaves > 0) {
        this.betweenWaves -= dt;
        if (this.betweenWaves <= 0) {
          this.betweenWaves = 0;
          const p = this.player;
          p.hp = Math.min(p.maxHp, p.hp + p.maxHp * PV.WAVE_RULES.heal);
          this.startWave(this.waveNumber + 1);
        }
        return;
      }
      if (this.activeEnemies().length === 0) {
        if (this.waveNumber >= PV.ENCOUNTERS.length) {
          this.finish('victory');
        } else {
          this.betweenWaves = PV.WAVE_RULES.delay;
          this.banner('本波清场', PV.WAVE_RULES.delay + ' 秒后进入下一波，并恢复部分船体', this.betweenWaves);
        }
      }
    },

    finish(outcome) {
      if (this.outcome) return;
      this.outcome = outcome;
      this.finalTime = this.time;
      this.endTimer = 0;
      this.message = null;
      if (outcome === 'victory') {
        this.harpoon.release();
        this.showResult();
      }
    },

    showResult() {
      const modal = $('gameover-modal');
      const win = this.outcome === 'victory';
      $('go-title').textContent = win ? '海战胜利' : '舰船沉没';
      $('go-kills').textContent = this.stats.kills;
      $('go-blocks').textContent = this.stats.wavesBlocked;
      $('go-slams').textContent = this.stats.slams;
      const t = Math.round(this.finalTime || this.time);
      $('go-time').textContent = Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
      const hp = this.player.hp / this.player.maxHp;
      $('go-rank').textContent = !win ? '再接再厉' : hp >= 0.7 ? 'S' : hp >= 0.4 ? 'A' : 'B';
      modal.classList.remove('hidden');
    },

    togglePause(force) {
      if (this.outcome && !$('gameover-modal').classList.contains('hidden')) return;
      const show = typeof force === 'boolean' ? force : !this.paused;
      this.paused = show;
      $('pause-modal').classList.toggle('hidden', !show);
      if (show) $('help-modal').classList.add('hidden');
    },

    toggleHelp(force) {
      const modal = $('help-modal');
      const show = typeof force === 'boolean' ? force : modal.classList.contains('hidden');
      modal.classList.toggle('hidden', !show);
      $('pause-modal').classList.add('hidden');
      this.paused = show;
    },

    toggleMinimap() {
      this.showMinimap = !this.showMinimap;
      $('minimap').classList.toggle('hidden', !this.showMinimap);
    },

    updateWeaponButton() {
      const b = $('btn-weapon');
      b.textContent = this.aimMode === 'harpoon' ? '⚓ 鱼叉瞄准' : '● 火炮瞄准';
      b.title = '切换瞄准提示；左键仍可发射鱼叉，Q/E 开火';
    },

    reloadDenied(side) {
      PV.Audio.playClick();
      const el = $(side < 0 ? 'port-badge' : 'starboard-badge');
      el.classList.remove('denied');
      void el.offsetWidth;
      el.classList.add('denied');
    },

    weatherPreset(id) {
      const src = PV.WEATHERS[id];
      return { ...src, windAngle: this.windAngle };
    },

    setWeather(id, immediate = false) {
      let idx = PV.WEATHER_ORDER.indexOf(id);
      if (idx < 0) idx = 0;
      this.weatherIdx = idx;
      const target = this.weatherPreset(PV.WEATHER_ORDER[idx]);
      $('btn-weather').textContent = target.label;
      if (immediate || !this.weather || this.weather.from === undefined && !this.weatherTransitionInitialized) {
        this.weather = { ...target };
        this.weatherTransition = null;
      } else {
        // 从当前目标或当前混合中的主要天气开始过渡。
        let from;
        if (this.weatherTransition) {
          const tr = this.weatherTransition;
          from = tr.elapsed / PV.WEATHER_RULES.transition < 0.5 ? tr.from : tr.to;
          from = { ...from };
          for (const key of Object.keys(from)) {
            if (typeof from[key] === 'number' || Array.isArray(from[key])) {
              const val = this.weather[key];
              from[key] = Array.isArray(val) ? val.slice() : val;
            }
          }
        } else from = this.weatherPreset(this.weather.id);
        this.weatherTransition = { from, to: target, elapsed: 0 };
      }
      this.weatherTransitionInitialized = true;
      this.weatherTarget = target.id;
    },

    cycleWeather() {
      const current = this.weatherTarget || this.weather.id;
      const idx = PV.WEATHER_ORDER.indexOf(current);
      this.setWeather(PV.WEATHER_ORDER[(idx + 1) % PV.WEATHER_ORDER.length]);
    },

    blendWeather(dt) {
      const tr = this.weatherTransition;
      if (!tr) return;
      tr.elapsed += dt;
      const f = clamp(tr.elapsed / PV.WEATHER_RULES.transition, 0, 1);
      if (f >= 1) {
        this.weather = { ...tr.to };
        this.weatherTransition = null;
        return;
      }
      const w = { ...tr.to, from: tr.from, to: tr.to, blend: f };
      for (const key of Object.keys(tr.to)) {
        const a = tr.from[key], b = tr.to[key];
        if (typeof a === 'number' && typeof b === 'number') w[key] = a + (b - a) * f;
        else if (Array.isArray(a)) w[key] = a.map((v, i) => v + (b[i] - v) * f);
      }
      w.rainCount = Math.round(w.rainCount);
      w.id = f < 0.5 ? tr.from.id : tr.to.id;
      this.weather = w;
    },

    addShake(amount, duration = 0.15) {
      this.shake = Math.max(this.shake, amount);
      this.shakeTimer = Math.max(this.shakeTimer || 0, duration);
    },

    spawnEffect(name, x, y, z = 0, opts = {}) {
      if (!this.effects) this.effects = [];
      const f = PV.Assets.fx(name);
      if (!f) return false;
      const life = opts.life || f.frames / (f.fps || 10);
      this.effects.push({ name, x, y, z, age: 0, life, ...opts });
      return true;
    },

    spawnSplash(x, y, isWaveBlock) {
      const h = PV.Waves.getHeight(x, y, this.time, this.weather);
      const bigArt = isWaveBlock && PV.Assets.fx('fx_splash_big');
      const used = this.spawnEffect(bigArt ? 'fx_splash_big' : 'fx_splash', x, y, h, {
        scale: isWaveBlock ? (bigArt ? 1 : 1.65) : 0.9,
        ground: true,
      });
      if (isWaveBlock && !bigArt) {
        this.effects.push({ name: '_ring', x, y, z: h, age: 0, life: 0.7, ground: true });
      }
      // 保留少量飞溅碎片；没有纹理时完整回退到程序粒子。
      const count = used ? (isWaveBlock ? 5 : 2) : (isWaveBlock ? 12 : 7);
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const spd = 15 + Math.random() * (isWaveBlock ? 65 : 35);
        this.spawnParticle({
          x, y, z: 4,
          vx: Math.cos(a) * spd, vy: Math.sin(a) * spd,
          vz: (isWaveBlock ? 65 : 35) + Math.random() * 40,
          size: isWaveBlock ? 3 : 2,
          life: 0.35 + Math.random() * 0.25,
          color: '#e6fcff', type: 'splash',
        });
      }
      if (Math.hypot(x - this.player.x, y - this.player.y) < 650) PV.Audio.playSplash(isWaveBlock);
    },

    pointMouse(e) {
      const rect = this.canvas.getBoundingClientRect();
      this.mouse.x = (e.clientX - rect.left) * this.width / rect.width;
      this.mouse.y = (e.clientY - rect.top) * this.height / rect.height;
      this.mouse.worldX = this.mouse.x + this.camX;
      this.mouse.worldY = this.mouse.y + this.camY;
      this.mouse.active = true;
      this.mouse.inside = true;
    },

    resize() {
      const R = PV.RENDER;
      const vw = global.innerWidth, vh = global.innerHeight;
      const fit = Math.min(vw / R.logicalWidth, vh / R.logicalHeight);
      // 桌面按整数倍放大；小于 960×720 的窗口缩小以完整显示。
      let scale = fit >= 2 ? Math.floor(fit) : fit;
      // 竖屏手机上固定 4:3 画面过小，因此扩展逻辑视口；像素仍保持方形。
      let lw = R.logicalWidth, lh = R.logicalHeight;
      if (vw < vh) {
        // 手机竖屏：显示更窄的区域，并沿竖直方向延伸。
        scale = vw / 320;
        lw = 320;
        lh = Math.max(360, Math.round(vh / scale));
      }
      this.displayScale = scale;
      this.canvas.width = lw;
      this.canvas.height = lh;
      this.canvas.style.width = (lw * scale) + 'px';
      this.canvas.style.height = (lh * scale) + 'px';
      const left = Math.round((vw - lw * scale) / 2);
      const top = Math.round((vh - lh * scale) / 2);
      this.canvas.style.left = left + 'px';
      this.canvas.style.top = top + 'px';

      const oldW = this.width, oldH = this.height;
      this.width = lw * R.displayScale;
      this.height = lh * R.displayScale;
      this.camX += (oldW - this.width) / 2;
      this.camY += (oldH - this.height) / 2;
      this.ctx.imageSmoothingEnabled = false;

      // HUD 跟随游戏画面区域。
      const hud = $('hud');
      hud.style.left = left + 'px'; hud.style.top = top + 'px';
      hud.style.width = (lw * scale) + 'px'; hud.style.height = (lh * scale) + 'px';
      document.documentElement.style.setProperty('--ui-scale', String(scale <= 0 ? 1 : Math.max(1, scale) / 2));

      const s = PV.WORLD.seaBufferScale;
      this.seaCanvas.width = Math.ceil(this.width / s);
      this.seaCanvas.height = Math.ceil(this.height / s);
      this.seaImg = this.seaCtx.createImageData(this.seaCanvas.width, this.seaCanvas.height);
      this.initRain();
    },

    handleKeys(e) {
      const k = e.key.toLowerCase();
      if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
      this.keys[k] = true;
      if (e.repeat) return;

      if (k === 'escape') { this.togglePause(); return; }
      if (k === 'h') { this.toggleHelp(); return; }
      if (k === 'm') { this.toggleSound(); return; }
      if (k === 'f3' || k === String.fromCharCode(96)) {
        e.preventDefault();
        this.debug = !this.debug;
        $('debug-panel').classList.toggle('hidden', !this.debug);
        return;
      }
      if (k === 'enter' && this.outcome) { this.reset(); return; }
      if (this.paused || this.outcome) return;

      if (k === 'w' || k === 'arrowup') this.player.changeSail(1);
      else if (k === 's' || k === 'arrowdown') this.player.changeSail(-1);
      else if (k === 'q') this.player.fireBroadside(-1, this);
      else if (k === 'e') this.player.fireBroadside(1, this);
      else if (k === ' ') this.fireHarpoonAtCursorOrNearest(!this.mouse.active);
      else if (k === 'f') this.harpoon.release();
      else if (k === 't') this.cycleWeather();
      else if (k === 'tab') {
        e.preventDefault();
        this.aimMode = this.aimMode === 'cannon' ? 'harpoon' : 'cannon';
        this.updateWeaponButton();
      }
      this.updateHUD();
    },

    toggleSound() {
      const muted = PV.Audio.toggleMute();
      $('btn-sound').textContent = muted ? '🔇' : '🔊';
    },

    fireHarpoonAtCursorOrNearest(auto = false) {
      if (this.player.sinking || this.player.dead || this.paused || this.outcome) return;
      if (this.harpoon.state === 'hooked' || this.harpoon.state === 'flying') {
        this.harpoon.release();
        return;
      }
      if (this.harpoon.state !== 'idle' || this.harpoon.cooldown > 0) {
        PV.Audio.playClick();
        return;
      }
      let tx = this.mouse.worldX, ty = this.mouse.worldY;
      const p = this.player;
      if (auto || Math.hypot(tx - p.x, ty - p.y) < 15) {
        let best = null, bestD = PV.HARPOON.maxRange + 40;
        for (const e of this.enemies) {
          if (e.dead || e.sinking) continue;
          const d = Math.hypot(e.x - p.x, e.y - p.y);
          if (d < bestD) { bestD = d; best = e; }
        }
        if (!best) for (const isl of this.islands) {
          const d = Math.hypot(isl.x - p.x, isl.y - p.y);
          if (d < bestD) { bestD = d; best = isl; }
        }
        if (best) { tx = best.x; ty = best.y; }
        else { tx = p.x + Math.cos(p.angle) * 200; ty = p.y + Math.sin(p.angle) * 200; }
      }
      this.harpoon.fire(tx, ty);
    },

    pollGamepad(dt) {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      let pad = null;
      for (const p of pads || []) if (p && p.connected) { pad = p; break; }
      if (!pad) { this.gamepad = null; return; }
      const buttons = pad.buttons.map(b => !!(b && (b.pressed || b.value > 0.5)));
      const prev = this.padPrev || [];
      const pressed = (i) => buttons[i] && !prev[i];
      this.gamepad = { steer: 0, reel: false };
      if (pressed(9)) this.togglePause();
      if (this.outcome) {
        if (pressed(0)) this.reset();
      } else if (!this.paused) {
        const ax = pad.axes[0] || 0;
        this.gamepad.steer = Math.abs(ax) > 0.2 ? ax : (buttons[14] ? -1 : buttons[15] ? 1 : 0);
        if (pressed(7) || pressed(12)) this.player.changeSail(1);
        if (pressed(6) || pressed(13)) this.player.changeSail(-1);
        if (pressed(4)) this.player.fireBroadside(-1, this);
        if (pressed(5)) this.player.fireBroadside(1, this);
        if (pressed(0)) this.fireHarpoonAtCursorOrNearest(!this.padAimed);
        if (pressed(1)) this.harpoon.release();
        this.gamepad.reel = !!buttons[2];
        const rx = pad.axes[2] || 0, ry = pad.axes[3] || 0;
        if (Math.abs(rx) > 0.2 || Math.abs(ry) > 0.2) {
          this.padAimed = true;
          this.mouse.x = clamp(this.mouse.x + rx * 500 * dt, 0, this.width);
          this.mouse.y = clamp(this.mouse.y + ry * 500 * dt, 0, this.height);
          this.mouse.active = true;
        }
      }
      this.padPrev = buttons;
    },

    handleCollisions() {
      const ships = [this.player, ...this.enemies].filter(s => !s.dead && !s.sinking);
      const C = PV.COLLISION;
      const resolve = (a, b, island) => {
        // 快速排除远处物体。
        const reach = a.spec.length + (island ? b.radius : b.spec.length);
        if (Math.abs(a.x - b.x) > reach || Math.abs(a.y - b.y) > reach) return;
        const c = PV.Geometry.contact(a, b, island);
        if (!c) return;
        if (island) b.id = b.id || ('island-' + this.islands.indexOf(b));
        const wa = 1 / a.mass, wb = island ? 0 : 1 / b.mass;
        const sum = wa + wb;
        a.x -= c.nx * c.overlap * wa / sum;
        a.y -= c.ny * c.overlap * wa / sum;
        if (!island) {
          b.x += c.nx * c.overlap * wb / sum;
          b.y += c.ny * c.overlap * wb / sum;
        }
        const closing = -((a.vx - (island ? 0 : b.vx)) * -c.nx + (a.vy - (island ? 0 : b.vy)) * -c.ny);
        // n 从 a 指向 b；接近速度 = (v_a - v_b) · n。
        const vClose = (a.vx - (island ? 0 : b.vx)) * c.nx + (a.vy - (island ? 0 : b.vy)) * c.ny;
        void closing;
        if (vClose <= 0) return;
        const impulse = (1 + C.restitution) * vClose / sum;
        a.vx -= impulse * wa * c.nx;
        a.vy -= impulse * wa * c.ny;
        if (!island) {
          b.vx += impulse * wb * c.nx;
          b.vy += impulse * wb * c.ny;
        }
        if (vClose <= C.threshold) return;
        const key = [String(a.id), island ? String(b.id) : String(b.id)].sort().join(':');
        const last = this.collisionPairs.get(key);
        if (last !== undefined && this.time - last < C.cooldown) return;
        this.collisionPairs.set(key, this.time);

        const reduced = island ? a.mass : a.mass * b.mass / (a.mass + b.mass);
        const energy = 0.5 * reduced * Math.pow(vClose - C.threshold, 2) / C.divisor;
        let da = C.k * energy * (island ? 2 : 2 * b.mass / (a.mass + b.mass));
        let db = island ? 0 : C.k * energy * (2 * a.mass / (a.mass + b.mass));
        const dragged = (!a.isPlayer && (a.hookedBy || a.flungTimer > 0)) ||
                        (!island && !b.isPlayer && (b.hookedBy || b.flungTimer > 0));
        if (dragged) { da *= C.draggedMultiplier; db *= C.draggedMultiplier; }
        if (a.isPlayer) da *= C.playerMultiplier;
        if (!island && b.isPlayer) db *= C.playerMultiplier;
        da = Math.round(da * 10) / 10;
        db = Math.round(db * 10) / 10;
        if (da <= 0 && db <= 0) return;
        if (da > 0) {
          a.damage(da, this, 'slam');
          this.spawnText(a.x, a.y - 30, (island ? '触礁 -' : '撞击 -') + Math.ceil(da), '#fb923c');
        }
        if (db > 0) {
          b.damage(db, this, 'slam');
          this.spawnText(b.x, b.y - 30, '撞击 -' + Math.ceil(db), '#fb923c');
        }
        if (dragged) this.stats.slams++;
        this.spawnEffect('fx_muzzle_flash', c.x, c.y, Math.max(a.z, 0) + 8, { scale: 1.3 });
        this.addShake(4, 0.15);
        this.hitstop = C.hitstop;
        PV.Audio.playHit(true);
      };
      for (const s of ships) for (const isl of this.islands) resolve(s, isl, true);
      for (let i = 0; i < ships.length; i++) {
        for (let j = i + 1; j < ships.length; j++) {
          if (!ships[i].sinking && !ships[j].sinking) resolve(ships[i], ships[j], false);
        }
      }
    },

    collisionEnergy(ma, mb, speed) {
      const C = PV.COLLISION;
      if (speed <= C.threshold) return 0;
      const reduced = Number.isFinite(mb) ? ma * mb / (ma + mb) : ma;
      return 0.5 * reduced * (speed - C.threshold) ** 2 / C.divisor;
    },

    updateCannonballs(dt) {
      const C = PV.CANNON;
      for (let i = this.cannonballs.length - 1; i >= 0; i--) {
        const b = this.cannonballs[i];
        const step = Math.hypot(b.vx, b.vy) * dt;
        // 正常帧率 3 个子步；长时间步增加子步，仍沿同一弹道积分。
        const count = Math.max(C.substeps, Math.ceil(step / 12));
        const hdt = dt / count;
        const targets = b.isPlayer ? this.enemies : [this.player];
        let removed = false;
        for (let s = 0; s < count; s++) {
          b.age += hdt;
          b.x += b.vx * hdt;
          b.y += b.vy * hdt;
          b.vz -= PV.GRAVITY * hdt;
          b.z += b.vz * hdt;
          b.traveled += step / count;
          const ts = this.time - dt + hdt * (s + 1);
          const waveH = PV.Waves.getHeight(b.x, b.y, ts, this.weather);
          const blockH = PV.Waves.getBlockHeight(b.x, b.y, ts, this.weather);

          // 1. 船体优先。
          for (const t of targets) {
            if (t.dead || t.sinking) continue;
            const reach = t.spec.length * 0.5 + C.radius + 2;
            if (Math.abs(t.x - b.x) > reach || Math.abs(t.y - b.y) > reach) continue;
            if (b.z > waveH && b.z <= waveH + C.hitHeight &&
                PV.Geometry.pointDistance(t, b.x, b.y) <= C.radius) {
              const before = t.hp;
              const applied = t.damage(b.damage, this, 'cannon', b.salvo);
              if (applied) {
                if (b.isPlayer) this.stats.hits++;
                this.spawnText(b.x, b.y - 18, '-' + Math.round(before - t.hp), b.isPlayer ? '#ffd166' : '#f87171');
                this.addShake(2, 0.1);
                if (!this.spawnEffect('fx_hit_hull', b.x, b.y, b.z)) {
                  this.spawnEffect('fx_muzzle_flash', b.x, b.y, b.z, { scale: 0.65, additive: true });
                }
                PV.Audio.playHit(false);
              }
              removed = true;
              break;
            }
          }
          if (removed) break;

          // 2. 海浪挡弹：出膛保护距离之外才判定。
          if (b.traveled > C.safeDist && b.z - C.radius <= blockH + C.blockMargin) {
            const crest = PV.Waves.isBlockingCrest(blockH, this.weather);
            this.spawnSplash(b.x, b.y, crest);
            if (crest) {
              if (b.isPlayer) {
                this.stats.wavesBlocked++;
                if (!this.firstBlockShown) {
                  this.firstBlockShown = true;
                  this.banner('炮弹被海浪挡住了！', '等浪谷再开火', 2.5);
                }
                if (!this.lastBlockText || this.time - this.lastBlockText > 0.35) {
                  this.lastBlockText = this.time;
                  this.spawnText(b.x, b.y - 16, '巨浪吞弹!', '#bae6fd');
                }
              } else this.stats.enemyWavesBlocked++;
            }
            removed = true;
            break;
          }

          // 3. 岛屿阻挡。
          for (const isl of this.islands) {
            if (Math.abs(b.x - isl.x) < isl.radius && Math.abs(b.y - isl.y) < isl.radius &&
                Math.hypot(b.x - isl.x, b.y - isl.y) <= isl.radius && b.z < 30) {
              for (let k = 0; k < 3; k++) this.spawnParticle({
                x: b.x, y: b.y, z: b.z, vx: (Math.random() - .5) * 50,
                vy: (Math.random() - .5) * 50, vz: 40,
                size: 3, life: .4, color: '#b5aa92', type: 'debris',
              });
              removed = true;
              break;
            }
          }
          if (removed) break;
          if (b.age > C.maxFlight) { removed = true; break; }
        }
        if (removed) {
          this.cannonballs.splice(i, 1);
        } else {
          b.trail.push({ x: b.x, y: b.y, z: b.z });
          if (b.trail.length > 5) b.trail.shift();
        }
      }
    },

    updateWeather(dt) {
      this.blendWeather(dt);
      const w = this.weather;
      const angle = PV.WEATHER_RULES.rainAngle;
      for (let i = 0; i < this.rainDrops.length; i++) {
        const d = this.rainDrops[i];
        d.x -= Math.sin(angle) * d.spd * dt;
        d.y += Math.cos(angle) * d.spd * dt;
        if (d.y > this.height + 20) {
          d.y = -20;
          d.x = Math.random() * (this.width + 240);
        }
        if (d.x < -40) d.x += this.width + 80;
      }

      if (this.lightningAge >= 0) {
        this.lightningAge += dt;
        const a = this.lightningAge;
        // 0.05 预闪、0.12 全亮、0.08 暗、0.10 二次闪、0.6 衰减。
        if (a < 0.05) this.lightningFlash = 0.3;
        else if (a < 0.17) this.lightningFlash = 1;
        else if (a < 0.25) this.lightningFlash = 0.08;
        else if (a < 0.35) this.lightningFlash = 0.8;
        else if (a < 0.95) this.lightningFlash = 0.8 * (1 - (a - 0.35) / 0.6);
        else { this.lightningFlash = 0; this.lightningAge = -1; }
      } else this.lightningFlash = 0;

      for (let i = this.lightningBolts.length - 1; i >= 0; i--) {
        const bolt = this.lightningBolts[i];
        bolt.life -= dt;
        if (bolt.life <= 0) this.lightningBolts.splice(i, 1);
      }
      if (this.weatherTarget === 'storm' || (w.lightning && !this.weatherTarget)) {
        this.lightningTimer -= dt;
        if (this.lightningTimer <= 0) this.triggerLightning();
      }
    },

    triggerLightning() {
      this.lightningTimer = PV.WEATHER_RULES.lightningMin +
        Math.random() * (PV.WEATHER_RULES.lightningMax - PV.WEATHER_RULES.lightningMin);
      this.lightningAge = 0;
      this.lightningFlash = 0.3;
      const pts = [];
      let x = this.width * (0.15 + Math.random() * 0.7), y = 0;
      const end = this.height * (0.45 + Math.random() * 0.35);
      pts.push({ x, y });
      for (let i = 1; i <= 10; i++) {
        x += (Math.random() - 0.5) * 65;
        y = end * i / 10;
        pts.push({ x, y });
      }
      this.lightningBolts.push({ pts, life: 0.65, duration: 0.65 });
      this.addShake(3, 0.15);
      PV.Audio.playThunder();
    },

    update(dt) {
      if (this.paused) return;
      if (this.outcome && !$('gameover-modal').classList.contains('hidden')) {
        // 结算后冻结世界，保留最终画面。
        return;
      }
      if (this.hitstop > 0 && !this.ignoreHitstop) {
        this.hitstop = Math.max(0, this.hitstop - dt);
        return;
      }
      this.time += dt;

      const pInput = { steer: 0 };
      if (!this.outcome) {
        if (this.touch.active) {
          pInput.steer = this.touch.steer;
          pInput.targetThrottle = this.touch.throttle;
        } else {
          if (this.keys.a || this.keys.arrowleft) pInput.steer -= 1;
          if (this.keys.d || this.keys.arrowright) pInput.steer += 1;
          if (this.gamepad && this.gamepad.steer) pInput.steer = this.gamepad.steer;
        }
      }
      this.player.update(dt, pInput, this);

      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        if (e.dead) { this.enemies.splice(i, 1); continue; }
        const ai = this.outcome ? { steer: 0, power: 0.3 } : e.updateAI(dt, this);
        e.update(dt, ai, this);
      }

      if (!this.outcome) {
        const reel = this.keys.r;
        if (reel && (this.keys.shift)) this.harpoon.reelOut(dt);
        else if (reel || this.touch.reel || (this.gamepad && this.gamepad.reel)) this.harpoon.reelIn(dt);
      }
      this.harpoon.update(dt, this.enemies, this.islands,
        (x, y, big) => this.spawnSplash(x, y, big),
        (x, y, txt, col) => this.spawnText(x, y, txt, col), this);

      this.handleCollisions();
      this.updateCannonballs(dt);
      this.updateWeather(dt);
      PV.Audio.updateAmbient(this.weather, dt);

      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.age += dt;
        if (p.age >= p.life) { this.particles.splice(i, 1); continue; }
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.type === 'splash' || p.type === 'debris') p.vz -= PV.GRAVITY * dt;
        else { p.vx *= 0.94; p.vy *= 0.94; p.size += dt * 4; }
      }
      for (let i = this.effects.length - 1; i >= 0; i--) {
        const e = this.effects[i];
        e.age += dt;
        e.x += (e.vx || 0) * dt;
        e.y += (e.vy || 0) * dt;
        if (e.age >= e.life) this.effects.splice(i, 1);
      }
      for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
        const ft = this.floatingTexts[i];
        ft.age += dt; ft.y -= dt * 24;
        if (ft.age >= ft.life) this.floatingTexts.splice(i, 1);
      }
      if (this.message) {
        this.message.age += dt;
        if (this.message.age >= this.message.duration) this.message = null;
      }

      const targetX = this.player.x + this.player.vx * PV.CAMERA.lookahead - this.width / 2;
      const targetY = this.player.y + this.player.vy * PV.CAMERA.lookahead - this.height / 2;
      const f = 1 - Math.exp(-PV.CAMERA.smoothing * dt);
      this.camX += (targetX - this.camX) * f;
      this.camY += (targetY - this.camY) * f;
      if (this.shakeTimer > 0) {
        this.shakeTimer -= dt;
        if (this.shakeTimer <= 0) { this.shake = 0; this.shakeTimer = 0; }
      } else this.shake = 0;

      this.mouse.worldX = this.mouse.x + this.camX;
      this.mouse.worldY = this.mouse.y + this.camY;
      this.updateEncounter(dt);
      this.updateHUD();
    },

    start() {
      let last = performance.now();
      let acc = 0;
      const loop = (now) => {
        const elapsed = Math.min(0.1, Math.max(0, (now - last) / 1000));
        last = now;
        this.pollGamepad(elapsed);
        acc += elapsed;
        // 命中停顿按真实时间结束。
        if (this.hitstop > 0 && !this.paused) {
          this.hitstop = Math.max(0, this.hitstop - elapsed);
          acc = 0;
        }
        while (acc >= PV.FIXED_DT) {
          this.update(PV.FIXED_DT);
          acc -= PV.FIXED_DT;
        }
        if (this.paused) acc = 0;
        this.fps = this.fps ? this.fps * 0.95 + (elapsed > 0 ? 1 / elapsed : 60) * 0.05 : 60;
        this.render();
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    },
  });
})(window);

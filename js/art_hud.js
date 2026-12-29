(function (global) {
  'use strict';
  const PV = global.PV;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function make(tag, id, parent, cls) {
    const el = document.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    parent.appendChild(el);
    return el;
  }

  Object.assign(PV.Game.prototype, {
    updateArtHUD(label) {
      const hud = document.getElementById('hud');
      const p = this.player;
      if (!hud || !p || !this.harpoon) return;
      const A = PV.Assets;
      if (!this.artHud) {
        const tl = hud.querySelector('.hud-tl');
        const reloads = make('div', 'art-reloads', tl, 'hidden');
        const sides = {};
        for (const [key, badge] of [['Q', 'port-badge'], ['E', 'starboard-badge']]) {
          const row = make('div', 'art-reload-' + key, reloads, 'art-reload-row');
          const c = make('canvas', 'art-reload-canvas-' + key, row);
          c.width = 22; c.height = 12;
          c.setAttribute('aria-label', key === 'Q' ? '左舷装填' : '右舷装填');
          const text = document.createElement('span');
          text.textContent = key === 'Q' ? '左舷就绪' : '右舷就绪';
          row.appendChild(text);
          sides[key] = { row, c, text, badge: document.getElementById(badge), key: '' };
        }
        const harpoon = make('div', 'art-harpoon', hud, 'hidden');
        const icon = make('img', 'art-harpoon-icon', harpoon);
        icon.alt = '';
        const htext = make('span', 'art-harpoon-text', harpoon);
        const warning = make('div', 'boundary-warning', hud, 'hidden');
        warning.setAttribute('role', 'status');
        const title = document.createElement('b');
        title.textContent = '即将离开海域';
        const sub = document.createElement('span');
        sub.textContent = '前方水流会将船只推回海域，请转向';
        warning.append(title, sub);
        this.artHud = { reloads, sides, harpoon, icon, htext, warning };
      }
      const ui = this.artHud;
      for (const key of ['Q', 'E']) {
        const s = ui.sides[key];
        const cd = key === 'Q' ? p.portCd : p.starboardCd;
        const ready = cd <= 0;
        const progress = ready ? 1 : clamp(1 - cd / p.spec.cannonCooldown, 0, 1);
        const art = A.ui('hud_reload_' + key + '_' + (ready ? 'ready' : 'loading'));
        s.row.classList.toggle('hidden', !art);
        if (s.badge) s.badge.classList.toggle('replaced-by-art', !!art);
        if (!art) continue;
        const width = ready ? 10 : Math.round(progress * 10);
        const favorable = !!s.badge && s.badge.classList.contains('favorable');
        const cache = (ready ? 'r' : 'l') + width;
        if (cache !== s.key) {
          s.key = cache;
          const c = s.c.getContext('2d');
          c.clearRect(0, 0, 22, 12);
          c.drawImage(art.image, 0, 0);
          if (!ready) {
            // 原装填图带有 50% 示例，按真实进度重画 x=9..18。
            c.fillStyle = '#2a1410';
            c.fillRect(9, 4, 11, 4);
            if (width > 0) {
              c.fillStyle = '#f0b43c'; c.fillRect(9, 4, width, 4);
              c.fillStyle = '#a86e1c'; c.fillRect(9, 7, width, 1);
            }
          }
        }
        const text = (key === 'Q' ? '左舷' : '右舷') + (ready ? (favorable ? '就绪 · 低浪' : '就绪') : Math.floor(progress * 100) + '%');
        if (s.text.textContent !== text) s.text.textContent = text;
        s.row.classList.toggle('favorable', favorable);
        s.row.classList.toggle('denied', !!s.badge && s.badge.classList.contains('denied'));
        s.c.dataset.state = ready ? 'ready' : 'loading';
        s.c.dataset.fill = String(width);
      }
      ui.reloads.classList.toggle('hidden', !A.ui('hud_reload_Q_ready') && !A.ui('hud_reload_Q_loading') &&
        !A.ui('hud_reload_E_ready') && !A.ui('hud_reload_E_loading'));

      const h = this.harpoon;
      const state = h.state === 'hooked' ? (h.taut ? 'hooked_taut' : 'hooked_slack') :
        (h.state !== 'idle' || h.cooldown > 0 ? 'cooldown' : 'ready');
      const path = A.uiPath('hud_harpoon_' + state);
      ui.harpoon.classList.toggle('hidden', !path);
      const old = document.getElementById('harpoon-badge');
      if (old) old.classList.toggle('replaced-by-art', !!path);
      if (path) {
        if (ui.icon.getAttribute('src') !== path) ui.icon.setAttribute('src', path);
        ui.harpoon.dataset.state = state;
        ui.harpoon.title = label;
        if (ui.htext.textContent !== label) ui.htext.textContent = label;
      }
      const b = PV.boundaryAt(p.x, p.y);
      ui.warning.classList.toggle('hidden', b.strength <= 0);
    },

    renderBoundaryFog(camX, camY) {
      const ctx = this.ctx, p = this.player;
      const b = PV.boundaryAt(p.x, p.y);
      const f = b.strength;
      const W = this.width, H = this.height;
      ctx.save();
      // 边界附近的海面本身变暗，即使玩家还没进入软推回区域也能看到。
      const edges = [
        { d: p.x, x0: -camX, y0: 0, x1: -camX + 360, y1: 0 },
        { d: PV.WORLD.width - p.x, x0: PV.WORLD.width - camX, y0: 0, x1: PV.WORLD.width - camX - 360, y1: 0 },
        { d: p.y, x0: 0, y0: -camY, x1: 0, y1: -camY + 360 },
        { d: PV.WORLD.height - p.y, x0: 0, y0: PV.WORLD.height - camY, x1: 0, y1: PV.WORLD.height - camY - 360 },
      ];
      for (const e of edges) {
        const grad = ctx.createLinearGradient(e.x0, e.y0, e.x1, e.y1);
        grad.addColorStop(0, 'rgba(3,14,28,' + (0.25 + f * .35).toFixed(3) + ')');
        grad.addColorStop(1, 'rgba(3,14,28,0)');
        ctx.fillStyle = grad;
        if (e.y0 === 0 && e.y1 === 0) {
          const left = e.x1 > e.x0 ? 0 : Math.min(e.x0, e.x1);
          const right = e.x1 > e.x0 ? Math.max(e.x0, e.x1) : W;
          if (right > 0 && left < W) {
            ctx.fillStyle = grad;
            ctx.fillRect(Math.max(0, left), 0, Math.min(W, right) - Math.max(0, left), H);
          }
        } else {
          const top = e.y1 > e.y0 ? 0 : Math.min(e.y0, e.y1);
          const bottom = e.y1 > e.y0 ? Math.max(e.y0, e.y1) : H;
          if (bottom > 0 && top < H) {
            ctx.fillStyle = grad;
            ctx.fillRect(0, Math.max(0, top), W, Math.min(H, bottom) - Math.max(0, top));
          }
        }
      }
      if (f > 0) {
        ctx.fillStyle = 'rgba(3,12,24,' + (f * .32).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
        if (!this.boundaryFogSprite) {
          const c = document.createElement('canvas');
          c.width = c.height = 64;
          const fc = c.getContext('2d');
          const im = fc.createImageData(64, 64);
          for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
            const d = Math.hypot((x + .5 - 32) / 32, (y + .5 - 32) / 32);
            const i = (y * 64 + x) * 4;
            im.data[i] = 177; im.data[i + 1] = 194; im.data[i + 2] = 202;
            im.data[i + 3] = Math.round(255 * Math.pow(Math.max(0, 1 - d), 1.6));
          }
          fc.putImageData(im, 0, 0);
          this.boundaryFogSprite = c;
        }
        ctx.fillStyle = 'rgba(160,180,190,' + (f * .18).toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
        const size = 280;
        const drift = this.time * 12;
        const x0 = Math.floor((camX - drift) / size) - 1;
        const y0 = Math.floor(camY / size) - 1;
        for (let gy = y0; gy <= y0 + Math.ceil(H / size) + 2; gy++) {
          for (let gx = x0; gx <= x0 + Math.ceil(W / size) + 2; gx++) {
            const n = Math.sin(gx * 12.9898 + gy * 78.233) * 43758.5453;
            const r = n - Math.floor(n);
            const x = gx * size + r * 120 + drift - camX;
            const y = gy * size + (1 - r) * 140 - camY;
            ctx.globalAlpha = Math.min(.85, f * .95);
            ctx.drawImage(this.boundaryFogSprite, x - size, y - size * .6, size * 2.2, size * 1.3);
          }
        }
      }
      ctx.restore();
    },

    renderHarpoonLauncher(s, x, y, lift) {
      const h = this.harpoon;
      const l = PV.Assets.harpoon('harpoon_launcher');
      if (!l || !h || s.sinking || s.dead) return;
      const active = h.state !== 'idle';
      const a = h.getAnchor();
      const angle = active ? Math.atan2(h.tipY - s.y, h.tipX - s.x) : s.angle;
      const reach = Math.min(s.spec.length * .32, s.radius) * .65;
      const lx = active ? a.x - s.x : Math.cos(angle) * reach;
      const ly = active ? a.y - s.y : Math.sin(angle) * reach;
      const k = PV.RENDER.displayScale;
      const ctx = this.ctx;
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(Math.round((x + lx) / 2) * 2, Math.round((y + ly - lift - 12) / 2) * 2);
      ctx.rotate(angle);
      ctx.drawImage(l.image, (active || h.cooldown > 0 ? 1 : 0) * l.frame_w, 0, l.frame_w, l.frame_h,
        -l.frame_w * k / 2, -l.frame_h * k / 2, l.frame_w * k, l.frame_h * k);
      ctx.restore();
    },
  });
})(window);

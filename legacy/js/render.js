(function (global) {
  'use strict';
  const PV = global.PV;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  const mod = (v, n) => ((v % n) + n) % n;
  const $ = id => document.getElementById(id);

  function mirror(v, n) {
    const p = mod(v, n * 2);
    return p < n ? p : n * 2 - 1 - p;
  }

  // 光照：左上方。
  const LL = Math.hypot(0.6, 0.8);
  const LX = -0.6 / LL, LY = -0.8 / LL;

  const CREST_DISTANCE = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) CREST_DISTANCE[i] = Math.acos(2 * i / 1023 - 1) / Math.PI;

  Object.assign(PV.Game.prototype, {
    renderOcean(camX, camY) {
      const gw = this.seaCanvas.width, gh = this.seaCanvas.height;
      const step = PV.WORLD.seaBufferScale; // 采样网格间隔（世界像素）
      const w = this.weather, t = this.time;
      const A = PV.Assets;

      // 先采样共享波高场。边缘多留一圈，供插值和阴影偏移使用。
      const pad = 4;
      const W = gw + pad * 2 + 1, H = gh + pad * 2 + 1;
      const count = W * H;
      if (!this.waveGrid || this.waveGrid.length !== count) {
        this.waveGrid = new Float32Array(count);
        this.slopeX = new Float32Array(count);
        this.slopeY = new Float32Array(count);
        this.ridgeGrid = new Float32Array(count);
        this.ridgeDir = new Float32Array(count);
        this.colorR = new Float32Array(count);
        this.colorG = new Float32Array(count);
        this.colorB = new Float32Array(count);
      }
      const HG = this.waveGrid, XG = this.slopeX, YG = this.slopeY, RG = this.ridgeGrid;
      const DG = this.ridgeDir, CR = this.colorR, CG = this.colorG, CB = this.colorB;
      const sample = this._sample || (this._sample = {});
      for (let j = 0; j < H; j++) {
        const wy = camY + (j - pad) * step;
        for (let i = 0; i < W; i++) {
          const wx = camX + (i - pad) * step;
          PV.Waves.sample(wx, wy, t, w, sample);
          const k = j * W + i;
          HG[k] = sample.h; XG[k] = sample.dx; YG[k] = sample.dy;
          RG[k] = sample.ridge; DG[k] = sample.rd;
        }
      }

      const kpx = PV.RENDER.displayScale;
      const ow = this.canvas.width, oh = this.canvas.height;
      if (!this.oceanOut) this.oceanOut = document.createElement('canvas');
      const out = this.oceanOut;
      if (out.width !== ow || out.height !== oh || !this.oceanImg) {
        out.width = ow; out.height = oh;
        this.oceanCtx = out.getContext('2d');
        this.oceanImg = this.oceanCtx.createImageData(ow, oh);
      }
      const data = this.oceanImg.data;
      const packed = new Uint32Array(data.buffer);

      const sea = (A.meta && A.meta.sea) || {};
      const deep = A.pixel(sea.tiles && sea.tiles[1]);
      const shallowTex = A.pixel(sea.tiles && sea.tiles[0]);
      const depth = A.pixel(sea.depth);

      // 预计算细碎纹理；贴图边缘不是无缝的，边缘处不取差分。
      const detail = (tex) => {
        if (!tex) return null;
        if (!tex.detail) {
          tex.detail = new Float32Array(tex.w * tex.h);
          for (let yy = 0; yy < tex.h; yy++) for (let xx = 0; xx < tex.w; xx++) {
            const q = yy * tex.w + xx;
            if (xx === 0 || yy === 0 || xx === tex.w - 1 || yy === tex.h - 1) continue;
            const g0 = tex.data[q * 4 + 1];
            const ave = (tex.data[(q - 1) * 4 + 1] + tex.data[(q + 1) * 4 + 1] +
              tex.data[(q - tex.w) * 4 + 1] + tex.data[(q + tex.w) * 4 + 1]) * .25;
            tex.detail[q] = clamp((g0 - ave) * .45, -7, 10);
          }
        }
        return tex.detail;
      };
      const deepDetail = detail(deep), shallowDetail = detail(shallowTex);

      const visIslands = this.islands.filter(isl =>
        isl.x - camX > -isl.reefRadius - step && isl.x - camX < this.width + isl.reefRadius + step &&
        isl.y - camY > -isl.reefRadius - step && isl.y - camY < this.height + isl.reefRadius + step);

      const angle = this.windAngle;
      const windX = Math.cos(angle), windY = Math.sin(angle);
      const night = clamp(w.ambientDark / 0.44, 0, 1);
      const flash = this.lightningFlash || 0;
      const lightZ = 0.72;
      const lightN = Math.hypot(0.69, lightZ);
      const lx = LX * 0.69 / lightN, ly = LY * 0.69 / lightN, lz = lightZ / lightN;
      const wavelength = PV.OCEAN.wavelengths[w.id] || 250;
      const swellAmp = Math.max(1, w.swellAmp);
      const invAmp = 1 / swellAmp;

      // 低频的颜色和光照在 4 世界像素网格上计算，再插值；泡沫线逐逻辑像素绘制。
      const deepC = w.deepColor, midC = w.midColor, shC = w.shallowColor;
      const visualAt = (id) => ({
        sunny: { bright: 40, dark: -35, foam: .70, shadow: .55 },
        rain: { bright: 34, dark: -30, foam: .62, shadow: .60 },
        storm: { bright: 46, dark: -40, foam: .56, shadow: .70 },
      })[id] || { bright: 40, dark: -35, foam: .70, shadow: .55 };
      let visual = visualAt(w.id);
      if (w.from && w.to && w.blend < 1) {
        const va = visualAt(w.from.id), vb = visualAt(w.to.id);
        visual = {};
        for (const key of Object.keys(va)) visual[key] = lerp(va[key], vb[key], w.blend);
      }
      for (let j = pad; j <= gh + pad; j++) {
        const wy = camY + (j - pad) * step;
        const typ = Math.floor(wy / kpx);
        for (let i = pad; i <= gw + pad; i++) {
          const k = j * W + i;
          const wx = camX + (i - pad) * step;
          const txp = Math.floor(wx / kpx);
          const h = HG[k], dx = XG[k], dy = YG[k];
          let sh = 0, depthVal;
          if (depth) {
            depthVal = depth.data[(mirror(typ, depth.h) * depth.w + mirror(txp, depth.w)) * 4] / 255;
            sh = clamp((depthVal - .48) * 1.1, 0, .5);
          } else depthVal = .5 + .25 * Math.sin(wx * .003) * Math.cos(wy * .004);
          for (let q = 0; q < visIslands.length; q++) {
            const isl = visIslands[q];
            const ix = wx - isl.x, iy = wy - isl.y, rr = isl.reefRadius;
            if (ix > -rr && ix < rr && iy > -rr && iy < rr) {
              const d = Math.sqrt(ix * ix + iy * iy);
              const v = 1 - (d - isl.radius * .7) / (rr - isl.radius * .7);
              if (v > 0) {
                const irregular = v * (.72 + depthVal * .45);
                if (irregular > sh) sh = Math.min(1, irregular);
              }
            }
          }

          const level = .28 + clamp((h + 8) / (swellAmp + 10), 0, 1) * .32;
          let r = deepC[0] + (midC[0] - deepC[0]) * level + night * 3;
          let g = deepC[1] + (midC[1] - deepC[1]) * level + night * 25;
          let b = deepC[2] + (midC[2] - deepC[2]) * level + night * 34;
          if (sh > 0) {
            const f = sh * .8;
            r += (shC[0] - r) * f;
            g += (shC[1] + night * 20 - g) * f;
            b += (shC[2] + night * 25 - b) * f;
          }

          // 法线 (-dh/dx, -dh/dy, 1) 点乘固定光向。
          const ex = dx * 4.2, ey = dy * 4.2;
          const inv = 1 / Math.sqrt(ex * ex + ey * ey + 1);
          const diffuse = (-ex * lx - ey * ly + lz) * inv;
          const raw = (diffuse - lz) * 175;
          const shaped = raw > 0 ? clamp(raw / 24, 0, 1) * visual.bright :
            clamp(raw / 24, -1, 0) * -visual.dark;
          const trough = (1 - clamp(RG[k] * invAmp / .45, 0, 1)) * 10;
          const light = shaped - trough + 4 + flash * (12 + 16 * clamp(RG[k] * invAmp, 0, 1));
          CR[k] = r + light;
          CG[k] = g + light + (1 - night) * 10;
          CB[k] = b + light;
        }
      }

      let foamCount = 0, ptr = 0;
      const shadowX = LX * 8 / step, shadowY = LY * 8 / step;
      const texX = Math.floor(t * 5), texY = Math.floor(t * 3);
      if (!this.foamDistance || this.foamDistance.length !== ow * oh) {
        this.foamDistance = new Float32Array(ow * oh);
      }
      const FD = this.foamDistance;
      FD.fill(1000);

      for (let py = 0; py < oh; py++) {
        const y = py * kpx, fy = y / step;
        const j = Math.min(gh, Math.floor(fy)), ty = fy - j;
        const wy = camY + y, typ = Math.floor(wy / kpx);
        for (let px = 0; px < ow; px++) {
          const x = px * kpx, fx = x / step;
          const i = Math.min(gw, Math.floor(fx)), tx = fx - i;
          const k0 = (j + pad) * W + i + pad;
          const k2 = k0 + W;
          const a0 = (1 - tx) * (1 - ty), a1 = tx * (1 - ty);
          const a2 = (1 - tx) * ty, a3 = tx * ty;
          let r = CR[k0] * a0 + CR[k0 + 1] * a1 + CR[k2] * a2 + CR[k2 + 1] * a3;
          let g = CG[k0] * a0 + CG[k0 + 1] * a1 + CG[k2] * a2 + CG[k2 + 1] * a3;
          let b = CB[k0] * a0 + CB[k0 + 1] * a1 + CB[k2] * a2 + CB[k2 + 1] * a3;
          const wx = camX + x, txp = Math.floor(wx / kpx);

          let texture = 0;
          if (deepDetail) texture = deepDetail[((typ + texY) & 127) * 128 + ((txp + texX) & 127)];
          if (shallowDetail) {
            const sd = shallowDetail[((typ + texY) & 127) * 128 + ((txp - texX) & 127)];
            texture = texture * .7 + sd * .3;
          }
          r += texture * .7; g += texture; b += texture;

          const rr = (RG[k0] * a0 + RG[k0 + 1] * a1 + RG[k2] * a2 + RG[k2 + 1] * a3) * invAmp;
          if (rr > .55) {
            const rd = DG[k0] * a0 + DG[k0 + 1] * a1 + DG[k2] * a2 + DG[k2 + 1] * a3;
            const h = HG[k0] * a0 + HG[k0 + 1] * a1 + HG[k2] * a2 + HG[k2 + 1] * a3;
            const rn = rr > 1 ? 1 : rr;
            const u = CREST_DISTANCE[(rn * 1023) | 0];
            const front = rd < 0;
            const distance = u * (front ? .19 : .40) * wavelength;

            // 背光侧阴影带：向光源方向偏移 8 世界像素采样波高场。
            if (front && distance <= 8) {
              const sx = fx + shadowX, sy = fy + shadowY;
              const si = Math.floor(sx), sj = Math.floor(sy);
              const ax = sx - si, ay = sy - sj;
              const q0 = (sj + pad) * W + si + pad, q1 = q0 + W;
              const lh = (HG[q0] + (HG[q0 + 1] - HG[q0]) * ax) * (1 - ay) +
                         (HG[q1] + (HG[q1 + 1] - HG[q1]) * ax) * ay;
              if (lh > h) {
                const shadow = (1 - clamp((distance - 6.5) / 1.5, 0, 1) * .5) * (1 - flash * .45);
                const dark = 55 * visual.shadow * shadow;
                r -= dark; g -= dark; b -= dark;
              }
            }

            // 记录浪脊附近的有符号距离，稍后细化为 1 逻辑像素宽的白线。
            if (rn > visual.foam && distance < 5) FD[ptr] = front ? distance : -distance;
          }
          r = r < 0 ? 0 : r > 255 ? 255 : r;
          g = g < 0 ? 0 : g > 255 ? 255 : g;
          b = b < 0 ? 0 : b > 255 ? 255 : b;
          packed[ptr++] = (255 << 24) | (b << 16) | (g << 8) | r;
        }
      }
      // 沿波传播方向的主轴找出跨越浪脊的相邻像素，只选离浪脊最近的一个。
      const verticalScan = Math.abs(windY) >= Math.abs(windX);
      const stride = verticalScan ? ow : 1;
      for (let py = 0; py < oh - (verticalScan ? 1 : 0); py++) {
        for (let px = 0; px < ow - (verticalScan ? 0 : 1); px++) {
          const q = py * ow + px, q2 = q + stride;
          const d1 = FD[q], d2 = FD[q2];
          if (d1 === 1000 || d2 === 1000 || (d1 < 0) === (d2 < 0)) continue;
          const first = Math.abs(d1) <= Math.abs(d2);
          const f = first ? q : q2;
          const wx = camX + (f % ow) * kpx;
          const wy = camY + Math.floor(f / ow) * kpx;
          const along = -wx * windY + wy * windX;
          const progress = wx * windX + wy * windY - (PV.OCEAN.speeds[w.id] || 58) * t;
          const noise = Math.sin(along * .035 + Math.sin(along * .009 + progress * .013) * 1.8) * .8 +
                        Math.sin(along * .09 + progress * .021) * .2;
          if (noise <= -.30 - night * .30) continue;
          const o = f * 4;
          data[o] = night > .5 ? 196 : (noise > .4 ? 255 : 242);
          data[o + 1] = night > .5 ? 220 : 254;
          data[o + 2] = night > .5 ? 234 : 255;
          foamCount++;
        }
      }
      this.foamCoverage = foamCount / (ow * oh);
      this.oceanCtx.putImageData(this.oceanImg, 0, 0);
      this.ctx.imageSmoothingEnabled = false;
      this.ctx.drawImage(out, 0, 0, this.width, this.height);

      // 珊瑚礁贴片固定在世界坐标中。
      const reefs = sea.reefs || [];
      const ctx = this.ctx;
      for (const reef of this.reefs || []) {
        const x = reef.x - camX, y = reef.y - camY;
        if (x < -100 || y < -100 || x > this.width + 100 || y > this.height + 100) continue;
        const path = reefs[reef.kind % (reefs.length || 1)];
        const im = A.image(path);
        if (im) {
          const lift = PV.Waves.getHeight(reef.x, reef.y, t, w) * PV.OCEAN.vertical * 0.35;
          ctx.globalAlpha = 0.43;
          ctx.drawImage(im, Math.round((x - im.width) / 2) * 2, Math.round((y - im.height - lift) / 2) * 2,
            im.width * 2, im.height * 2);
          ctx.globalAlpha = 1;
        }
      }

      // 浪峰素材：断续散布在同一波高场的浪脊上。
      if (A.fx('fx_wave_crest')) {
        const spacing = 96;
        const startX = Math.floor((camX - spacing) / spacing) * spacing;
        const startY = Math.floor((camY - spacing) / spacing) * spacing;
        // 浪花装饰位置随风向一起移动。
        const speed = PV.OCEAN.speeds[w.id] || 58;
        const driftX = windX * speed * t, driftY = windY * speed * t;
        const ox = mod(driftX, spacing), oy = mod(driftY, spacing);
        for (let yy = startY; yy < camY + this.height + spacing; yy += spacing) {
          for (let xx = startX; xx < camX + this.width + spacing; xx += spacing) {
            const x0 = xx + ox, y0 = yy + oy;
            // 在当前风向附近寻找浪脊。
            let bestX = x0, bestY = y0, bestH = -Infinity;
            for (let q = -8; q <= 8; q++) {
              const xx2 = x0 + windX * q * 8, yy2 = y0 + windY * q * 8;
              const hh = PV.Waves.getHeight(xx2, yy2, t, w);
              if (hh > bestH) { bestH = hh; bestX = xx2; bestY = yy2; }
            }
            if (bestH <= w.crestThreshold + 2) continue;
            const hash = Math.abs(Math.sin((xx - ox * 0) * 0.013 + yy * 0.029) * 43758.5453) % 1;
            if (hash > 0.16) continue;
            A.drawFx(ctx, 'fx_wave_crest', bestX - camX, bestY - camY,
              t + hash, { loop: true, angle: angle + Math.PI / 2, alpha: 0.38, scale: 0.55 });
          }
        }
      }
    },

    predictBroadside(side) {
      const p = this.player;
      const angle = p.angle + side * Math.PI / 2;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      const spec = p.spec;
      const sx = p.x + ca * spec.beam * 0.55;
      const sy = p.y + sa * spec.beam * 0.55;
      const C = PV.CANNON;
      let blocked = null, hit = null;
      let end = spec.range;
      for (let d = 8; d <= spec.range; d += 8) {
        const time = d / spec.cannonSpeed;
        const x = sx + (ca * spec.cannonSpeed + p.vx) * time;
        const y = sy + (sa * spec.cannonSpeed + p.vy) * time;
        // 半隐式积分与实际炮弹一致；这里用解析式近似。
        const z = C.muzzleHeight + spec.cannonVz * time - 0.5 * PV.GRAVITY * time * time;
        const h = PV.Waves.getHeight(x, y, this.time + time, this.weather);
        const blockH = PV.Waves.getBlockHeight(x, y, this.time + time, this.weather);
        for (const e of this.enemies) {
          if (!e.dead && !e.sinking && z > h && z <= h + C.hitHeight &&
              PV.Geometry.pointDistance(e, x, y) <= C.radius) {
            hit = { x, y, d, ship: e };
            break;
          }
        }
        if (hit) break;
        if (d > C.safeDist && z - C.radius <= blockH + C.blockMargin) {
          blocked = { x, y, d };
          break;
        }
      }
      return { angle, sx, sy, blocked, hit, end };
    },

    drawAimSegment(ctx, x1, y1, x2, y2, blocked, alpha) {
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 1) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      const aim = PV.Assets.ui(blocked ? 'hud_aim_blocked_line' : 'hud_aim_line');
      if (aim) {
        ctx.translate(x1, y1);
        ctx.rotate(Math.atan2(y2 - y1, x2 - x1));
        for (let d = 0; d < len; d += 64) {
          const part = Math.min(64, len - d);
          ctx.drawImage(aim.image, 0, 0, aim.size[0] * part / 64, aim.size[1], d, -3, part, 6);
        }
      } else {
        ctx.strokeStyle = blocked ? '#d8f3ff' : '#e0302a';
        ctx.lineWidth = 2;
        if (blocked) ctx.setLineDash([6, 6]);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      ctx.restore();
    },

    renderBroadsideGuides(camX, camY) {
      const p = this.player;
      if (p.dead || p.sinking || this.outcome) return;
      const ctx = this.ctx;
      const V = PV.OCEAN.vertical;
      const side = (-Math.sin(p.angle) * (this.mouse.worldX - p.x) +
                    Math.cos(p.angle) * (this.mouse.worldY - p.y)) >= 0 ? 1 : -1;
      const ready = side < 0 ? p.portCd <= 0 : p.starboardCd <= 0;

      if (this.aimMode === 'harpoon' && this.mouse.active) {
        const dx = this.mouse.worldX - p.x, dy = this.mouse.worldY - p.y;
        const d = Math.hypot(dx, dy) || 1;
        const len = Math.min(d, PV.HARPOON.maxRange);
        this.drawAimSegment(ctx, p.x - camX, p.y - camY - p.z * V,
          p.x + dx / d * len - camX, p.y + dy / d * len - camY, false, 0.8);
      } else {
        const pred = this.predictBroadside(side);
        const spread = (PV.CANNON.spreadDeg + PV.CANNON.fanDeg) * Math.PI / 180;
        const py = -p.z * V;
        for (const sign of [-1, 1]) {
          const a = pred.angle + sign * spread;
          const mx = pred.sx, my = pred.sy;
          const stop = pred.blocked ? pred.blocked.d : pred.hit ? pred.hit.d : pred.end;
          const point = (d) => {
            const time = d / p.spec.cannonSpeed;
            return {
              x: mx + Math.cos(a) * d + p.vx * time - camX,
              y: my + Math.sin(a) * d + p.vy * time - camY,
            };
          };
          const p0 = { x: mx - camX, y: my - camY + py };
          const p1 = point(stop);
          this.drawAimSegment(ctx, p0.x, p0.y, p1.x, p1.y, false, ready ? 0.78 : 0.32);
          if (pred.blocked) {
            const p2 = point(pred.end);
            this.drawAimSegment(ctx, p1.x, p1.y, p2.x, p2.y, true, ready ? 0.85 : 0.4);
          }
        }
        const marker = pred.blocked || pred.hit || {
          x: pred.sx + Math.cos(pred.angle) * pred.end + p.vx * pred.end / p.spec.cannonSpeed,
          y: pred.sy + Math.sin(pred.angle) * pred.end + p.vy * pred.end / p.spec.cannonSpeed,
        };
        if (pred.blocked) {
          const x = Math.round(marker.x - camX), y = Math.round(marker.y - camY);
          if (!PV.Assets.drawUI(ctx, 'hud_aim_blocked_icon', x - 11, y - 9)) {
            ctx.save();
            ctx.strokeStyle = '#e6fcff'; ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x - 8, y + 2); ctx.quadraticCurveTo(x - 4, y - 5, x, y + 1);
            ctx.quadraticCurveTo(x + 4, y - 5, x + 8, y + 2);
            ctx.stroke(); ctx.restore();
          }
        }
        if (pred.hit) this.drawCrosshair(pred.hit.x - camX, pred.hit.y - camY, 1);
        // 普通落点标记。
        if (!pred.hit) {
          ctx.save();
          ctx.strokeStyle = pred.blocked ? 'rgba(220,245,255,.65)' : 'rgba(255,100,90,.65)';
          ctx.lineWidth = 1.5;
          const landing = {
            x: pred.sx + Math.cos(pred.angle) * pred.end + p.vx * pred.end / p.spec.cannonSpeed,
            y: pred.sy + Math.sin(pred.angle) * pred.end + p.vy * pred.end / p.spec.cannonSpeed,
          };
          ctx.beginPath();
          ctx.ellipse(landing.x - camX, landing.y - camY, 7, 4, 0, 0, Math.PI * 2);
          ctx.stroke(); ctx.restore();
        }
      }
      if (this.mouse.active && this.mouse.inside !== false) {
        this.drawCrosshair(this.mouse.x, this.mouse.y, 0.85);
      }
    },

    drawCrosshair(x, y, alpha) {
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = alpha;
      const u = PV.Assets.ui('hud_crosshair');
      if (u) PV.Assets.drawUI(ctx, 'hud_crosshair', x - u.size[0], y - u.size[1]);
      else {
        ctx.strokeStyle = '#ef4444'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    },

    shipPose(s) {
      const slope = PV.Waves.getSlope(s.x, s.y, this.time, this.weather);
      const ca = Math.cos(s.angle), sa = Math.sin(s.angle);
      const forward = slope.dx * ca + slope.dy * sa;
      const right = -slope.dx * sa + slope.dy * ca;
      const limit = 6 * Math.PI / 180;
      // 放大真实坡度，使横摇、纵摇清晰可见，限制在 ±6°。
      const pitch = clamp(Math.atan(forward) * 1.5, -limit, limit);
      const roll = clamp(Math.atan(right) * 1.5 - (s.roll || 0) * 0.015, -limit, limit);
      return { pitch, roll, h: slope.h };
    },

    render() {
      const ctx = this.ctx;
      const A = PV.Assets;
      const V = PV.OCEAN.vertical;
      const shake = this.shake || 0;
      const camX = Math.round((this.camX + (Math.random() - 0.5) * shake) / 2) * 2;
      const camY = Math.round((this.camY + (Math.random() - 0.5) * shake) / 2) * 2;
      this.renderCamX = camX; this.renderCamY = camY;
      ctx.setTransform(1 / PV.RENDER.displayScale, 0, 0, 1 / PV.RENDER.displayScale, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = false;

      this.renderOcean(camX, camY);

      const allShips = [this.player, ...this.enemies];
      const waveAt = (x, y) => PV.Waves.getHeight(x, y, this.time, this.weather);

      // 尾迹：保留航行路径，有美术资产时绘制尾迹贴图。
      for (const ship of allShips) {
        const wake = A.fx('fx_wake');
        for (let i = 0; i < ship.wakes.length; i++) {
          const wk = ship.wakes[i];
          const progress = wk.age / wk.maxAge;
          const alpha = (1 - progress) * 0.55;
          const x = wk.x - camX;
          const y = wk.y - camY - waveAt(wk.x, wk.y) * V;
          if (wake) {
            // 贴近当前船尾的一段用连续贴图绘制，较早路径用渐淡贴图连接成弧线。
            if (i % 3 !== 0) continue;
            A.drawFx(ctx, 'fx_wake', x, y, wk.age, {
              frame: Math.min(2, Math.floor(progress * 3)),
              angle: wk.angle + Math.PI / 2,
              anchor: [0.5, 0],
              scale: ship.spec.length / 150,
              alpha: alpha * 0.72,
            });
          } else {
            ctx.fillStyle = 'rgba(232,248,255,' + alpha.toFixed(2) + ')';
            ctx.fillRect(x + wk.nx * wk.spread - 2, y + wk.ny * wk.spread - 2, 4, 4);
            ctx.fillRect(x - wk.nx * wk.spread - 2, y - wk.ny * wk.spread - 2, 4, 4);
          }
        }
        if (wake && !ship.sinking && !ship.dead) {
          const speed = Math.hypot(ship.vx, ship.vy);
          if (speed > 28) {
            const x = ship.x - Math.cos(ship.angle) * ship.spec.length * 0.43;
            const y = ship.y - Math.sin(ship.angle) * ship.spec.length * 0.43;
            A.drawFx(ctx, 'fx_wake', x - camX, y - camY - ship.z * V, this.time + ship.id * .2, {
              loop: true, angle: ship.angle + Math.PI / 2, anchor: [.5, 0],
              scale: ship.spec.length / 72 * clamp(.55 + speed / ship.spec.maxSpeed * .6, .55, 1.25),
              alpha: .85,
            });
          }
        }
      }

      for (const e of this.effects) {
        if (e.name !== '_ring') continue;
        const f = e.age / e.life;
        ctx.save();
        ctx.strokeStyle = 'rgba(230,250,255,' + ((1 - f) * .75) + ')';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(e.x - camX, e.y - camY - waveAt(e.x, e.y) * V, 6 + f * 25, 4 + f * 15, 0, 0, Math.PI * 2);
        ctx.stroke(); ctx.restore();
      }

      this.renderBroadsideGuides(camX, camY);

      const drawList = [];
      for (const isl of this.islands) {
        if (isl.x + 160 < camX || isl.x - 160 > camX + this.width ||
            isl.y + 180 < camY || isl.y - 180 > camY + this.height) continue;
        drawList.push({ y: isl.y, kind: 'island', obj: isl });
      }
      for (const ship of allShips) if (!ship.dead) drawList.push({ y: ship.y, kind: 'ship', obj: ship });
      drawList.sort((a, b) => a.y - b.y);

      for (const item of drawList) {
        if (item.kind === 'island') {
          const isl = item.obj;
          const native = isl.sprite.name === 'island_sandbar' || isl.sprite.name === 'island_wreck';
          const islandScale = isl.sprite.islandArt ? (native ? 2 : isl.radius / isl.sprite.radius) : 2;
          PV.Sprites.drawStack(ctx, isl.sprite, isl.x - camX, isl.y - camY, 0, 0, 0, 0, islandScale, 0);
          continue;
        }
        const s = item.obj;
        const stack = PV.Sprites.get(s.spec.spriteKey);
        const x = s.x - camX, y = s.y - camY;
        const pose = this.shipPose(s);
        s.pitch = pose.pitch;
        s.rollVisual = pose.roll;
        let lift = s.z * V;
        let hiddenLayers = 0;
        if (s.sinking) {
          const progress = clamp(s.sinkTimer / PV.WAVE_RULES.sinkTime, 0, 1);
          lift = pose.h * V;
          hiddenLayers = Math.floor(progress * stack.layers.length);
        }
        ctx.save();
        if (s.sinking) ctx.globalAlpha = 1 - clamp((s.sinkTimer - 2.2) / .8, 0, 1);
        if (s.isPlayer && s.invulnerable > 0 && Math.floor(this.time * 30) % 2 === 0) ctx.globalAlpha = .72;
        PV.Sprites.drawStack(ctx, stack, x, y, s.angle,
          lift - hiddenLayers * PV.RENDER.layerStep * 2, 0, 0,
          stack.art ? 2 : (s.spec.length / Math.max(8, stack.w * .7)),
          0, { pitch: pose.pitch, roll: pose.roll, flash: s.hitFlash > 0, hiddenLayers });
        ctx.restore();

        if (s.isPlayer) this.renderHarpoonLauncher(s, x, y, lift);

        // 受损超过一半的船和沉船显示火焰。
        if ((s.hp < s.maxHp * .5 || s.sinking) && !s.dead) {
          const fx = x + Math.cos(s.angle) * s.spec.length * .18;
          const fy = y + Math.sin(s.angle) * s.spec.length * .18 - lift - 14;
          if (!A.drawFx(ctx, 'fx_fire', fx, fy, this.time + s.id, { loop: true, anchor: [.5, .85] })) {
            ctx.fillStyle = '#ff9f35';
            ctx.fillRect(fx - 4, fy - 10, 8, 10);
          }
        }

        // 敌船开火预警光。
        if (s.warning && !s.sinking) {
          const a = s.angle + s.warning.side * Math.PI / 2;
          const wx = x + Math.cos(a) * (s.spec.beam * .65);
          const wy = y + Math.sin(a) * (s.spec.beam * .65) - lift - 10;
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const grad = ctx.createRadialGradient(wx, wy, 1, wx, wy, 22);
          grad.addColorStop(0, 'rgba(255,70,45,.9)');
          grad.addColorStop(1, 'rgba(255,40,30,0)');
          ctx.fillStyle = grad;
          ctx.fillRect(wx - 22, wy - 22, 44, 44);
          ctx.fillStyle = '#ffcf70';
          ctx.fillRect(wx - 2, wy - 2, 4, 4);
          ctx.restore();
        }
      }

      this.harpoon.draw(ctx, camX, camY);

      for (const b of this.cannonballs) {
        const x = b.x - camX, y = b.y - camY;
        const h = waveAt(b.x, b.y);
        ctx.fillStyle = 'rgba(0,10,20,.38)';
        ctx.beginPath(); ctx.ellipse(x, y - h * V, 4, 2, 0, 0, Math.PI * 2); ctx.fill();
        if (b.trail.length > 1) {
          ctx.strokeStyle = b.isPlayer ? 'rgba(30,30,30,.42)' : 'rgba(255,110,90,.55)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          b.trail.forEach((pt, i) => {
            if (i === 0) ctx.moveTo(pt.x - camX, pt.y - camY - pt.z * V);
            else ctx.lineTo(pt.x - camX, pt.y - camY - pt.z * V);
          });
          ctx.stroke();
        }
        const by = y - b.z * V;
        if (!A.drawFx(ctx, 'fx_cannonball', x, by, 0, { frame: 0 })) {
          ctx.fillStyle = '#141a20';
          ctx.beginPath(); ctx.arc(x, by, 3.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = b.isPlayer ? '#d6d3c8' : '#ffb4a0';
          ctx.fillRect(x - 1, by - 2, 2, 2);
        }
      }

      for (const e of this.effects) {
        if (e.name === '_ring') continue;
        const h = e.ground ? waveAt(e.x, e.y) : e.z;
        A.drawFx(ctx, e.name, e.x - camX, e.y - camY - h * V, e.age, {
          angle: e.angle || 0,
          scale: e.scale || 1,
          additive: !!e.additive,
          anchor: e.name === 'fx_muzzle_flash' || e.name === 'fx_cannon_smoke' ? [0, .5] : [.5, .5],
          alpha: e.name === 'fx_cannon_smoke' ? .85 : 1,
          progress: e.age / e.life,
        });
      }

      for (const p of this.particles) {
        const alpha = 1 - p.age / p.life;
        const h = waveAt(p.x, p.y);
        // 粒子的 z：水花相对水面，木屑和其他粒子使用绝对高度。
        const z = p.type === 'splash' ? h + Math.max(0, p.z) :
          (Math.max(p.z, h));
        const x = p.x - camX, y = p.y - camY - z * V;
        ctx.globalAlpha = clamp(alpha, 0, 1);
        ctx.fillStyle = p.color;
        ctx.fillRect(Math.round(x / 2) * 2, Math.round(y / 2) * 2, Math.max(2, p.size), Math.max(2, p.size));
      }
      ctx.globalAlpha = 1;

      this.renderBoundaryFog(camX, camY);

      const w = this.weather;
      // 夜间压暗。
      if (w.ambientDark > 0.001) {
        ctx.fillStyle = 'rgba(4,12,26,' + (w.ambientDark * (1 - this.lightningFlash * .8)).toFixed(3) + ')';
        ctx.fillRect(0, 0, this.width, this.height);
      }
      if (w.visibility < .999) {
        const cx = this.player.x - camX, cy = this.player.y - camY;
        const radius = Math.max(this.width, this.height) * (.35 + .65 * w.visibility);
        const grad = ctx.createRadialGradient(cx, cy, radius * .35, cx, cy, radius * 1.1);
        grad.addColorStop(0, 'rgba(4,12,26,0)');
        grad.addColorStop(1, 'rgba(4,12,26,' + ((1 - w.visibility) * .65 * (1 - this.lightningFlash)) + ')');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, this.width, this.height);
      }

      // 船灯：在夜间遮罩之后使用加法混合。
      if (w.lanternGlow > .01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const s of allShips) {
          if (s.dead || s.sinking) continue;
          const stack = PV.Sprites.get(s.spec.spriteKey);
          const radius = clamp(stack.w * .62, 28, 46) * 2;
          const x = s.x - camX;
          const y = s.y - camY - s.z * V - 12;
          const flicker = .94 + Math.sin(this.time * 8 + s.id * 2.1) * .06;
          const a = w.lanternGlow * flicker;
          if (!this.lanternSprite) {
            const lc = document.createElement('canvas');
            lc.width = lc.height = 128;
            const lctx = lc.getContext('2d');
            const img = lctx.createImageData(128, 128);
            for (let yy = 0; yy < 128; yy++) for (let xx = 0; xx < 128; xx++) {
              const d = Math.hypot(xx + .5 - 64, yy + .5 - 64) / 64;
              const q = (yy * 128 + xx) * 4;
              img.data[q] = 150; img.data[q + 1] = 105; img.data[q + 2] = 30;
              img.data[q + 3] = d < 1 ? Math.round(255 * .65 * Math.pow(1 - d, 1.4)) : 0;
            }
            lctx.putImageData(img, 0, 0);
            this.lanternSprite = lc;
          }
          ctx.globalAlpha = a;
          ctx.drawImage(this.lanternSprite, x - radius, y - radius, radius * 2, radius * 2);
          ctx.globalAlpha = 1;

          ctx.fillStyle = 'rgba(255,226,150,' + a + ')';
          for (const f of [-.32, .12, .32]) {
            const lx = x + Math.cos(s.angle) * s.spec.length * f;
            const ly = y + Math.sin(s.angle) * s.spec.length * f;
            ctx.fillRect(Math.round(lx / 2) * 2, Math.round(ly / 2) * 2, 4, 4);
          }
          // 水面灯火倒影。
          ctx.fillStyle = 'rgba(150,95,25,' + (.35 * a) + ')';
          for (let q = 0; q < 5; q++) {
            ctx.fillRect(Math.round((x + Math.sin(this.time * 3 + q) * 3) / 2) * 2 - 6,
              Math.round((s.y - camY + 18 + q * 6) / 2) * 2, 12 - q, 2);
          }
        }
        ctx.restore();
      }

      if (w.rainCount > 0) {
        const rain = A.fx('fx_rain_tile');
        if (rain) {
          if (!this.rainPattern || this.rainPatternImage !== rain.image) {
            const c = document.createElement('canvas');
            c.width = c.height = 128;
            const rc = c.getContext('2d');
            rc.imageSmoothingEnabled = false;
            rc.drawImage(rain.image, 0, 0, 128, 128);
            this.rainPattern = rc.createPattern(c, 'repeat');
            this.rainPatternImage = rain.image;
          }
        }
        // 以规格中的雨粒子为主体，并叠加可平铺雨纹。
        if (rain && this.rainPattern) {
          ctx.save();
          ctx.globalAlpha = clamp(w.rainCount / 240, 0, 1) * .65;
          const ox = -mod(this.time * 120, 128);
          const oy = mod(this.time * 450, 128);
          ctx.translate(Math.round(ox / 2) * 2 - 128, Math.round(oy / 2) * 2 - 128);
          ctx.fillStyle = this.rainPattern;
          ctx.fillRect(0, 0, this.width + 256, this.height + 256);
          ctx.restore();
        }
        ctx.strokeStyle = 'rgba(186,218,245,.40)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        const angle = PV.WEATHER_RULES.rainAngle;
        for (let i = 0; i < Math.min(w.rainCount, this.rainDrops.length); i++) {
          const d = this.rainDrops[i];
          ctx.moveTo(d.x, d.y);
          ctx.lineTo(d.x - Math.sin(angle) * d.len, d.y + Math.cos(angle) * d.len);
        }
        ctx.stroke();
      }

      if (this.lightningFlash > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(150,190,255,' + (.13 * this.lightningFlash).toFixed(3) + ')';
        ctx.fillRect(0, 0, this.width, this.height);
        ctx.restore();
      }
      for (const bolt of this.lightningBolts) {
        const end = bolt.pts[bolt.pts.length - 1];
        const age = bolt.duration - bolt.life;
        ctx.save();
        const glow = ctx.createRadialGradient(end.x, end.y, 2, end.x, end.y, 100);
        glow.addColorStop(0, 'rgba(210,235,255,' + (.65 * bolt.life / bolt.duration) + ')');
        glow.addColorStop(1, 'rgba(150,200,255,0)');
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = glow;
        ctx.fillRect(end.x - 100, end.y - 100, 200, 200);
        ctx.restore();

        const lightning = A.fx('fx_lightning');
        if (lightning) {
          const height = Math.max(192, end.y);
          const width = Math.min(220, height * .45);
          const frame = Math.min(lightning.frames - 1, Math.floor(age / bolt.duration * lightning.frames));
          ctx.save();
          ctx.globalAlpha = .95;
          ctx.drawImage(lightning.image, frame * lightning.frame_w, 0, lightning.frame_w, lightning.frame_h,
            Math.round(end.x - width / 2), Math.round(end.y - height), width, height);
          ctx.restore();
        }
        ctx.save();
        ctx.globalAlpha = lightning ? 0 : clamp(bolt.life * 2, 0, 1);
        ctx.strokeStyle = '#e0f2ff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        bolt.pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        // 分叉
        const branch = bolt.pts[4];
        ctx.moveTo(branch.x, branch.y);
        ctx.lineTo(branch.x + 35, branch.y + 40);
        ctx.lineTo(branch.x + 52, branch.y + 90);
        ctx.stroke();
        ctx.restore();
      }

      // 敌船标记保持在天气遮罩上方，便于辨认。
      for (const s of this.enemies) {
        if (s.dead || s.sinking) continue;
        const stack = PV.Sprites.get(s.spec.spriteKey);
        const x = Math.round((s.x - camX) / 2) * 2;
        const top = Math.round((s.y - camY - s.z * V - (stack.height || stack.layers.length) * PV.RENDER.layerStep * 2 - 26) / 2) * 2;
        if (s.training) {
          ctx.fillStyle = '#fff3c4';
          ctx.font = 'bold 14px monospace';
          ctx.textAlign = 'center';
          ctx.fillText('训练靶船', x, top - 4);
        } else if (!A.drawUI(ctx, 'hud_skull_marker', x - 11, top - 24)) {
          ctx.fillStyle = '#ff4d4d';
          ctx.beginPath(); ctx.moveTo(x, top - 3); ctx.lineTo(x - 5, top - 11); ctx.lineTo(x + 5, top - 11); ctx.closePath(); ctx.fill();
        }
        if (s.hpBarTimer > 0 || s.hookedBy) {
          const bar = A.ui('hud_enemy_health');
          if (bar) {
            // 原图为 13/20 填充，逐列拉伸红色格以显示实际血量。
            ctx.drawImage(bar.image, 0, 0, 22, 5, x - 22, top, 44, 10);
            ctx.drawImage(bar.image, 20, 1, 1, 3, x - 20, top + 2, 40, 6);
            const fill = Math.round(20 * clamp(s.hp / s.maxHp, 0, 1)) * 2;
            if (fill > 0) {
              ctx.fillStyle = '#ef4d4d';
              ctx.fillRect(x - 20, top + 2, fill, 6);
              ctx.fillStyle = '#ff8a78';
              ctx.fillRect(x - 20, top + 2, fill, 2);
            }
          } else {
            ctx.fillStyle = '#23120c'; ctx.fillRect(x - 22, top, 44, 10);
            ctx.fillStyle = '#ef4d4d'; ctx.fillRect(x - 20, top + 2, 40 * s.hp / s.maxHp, 6);
          }
        }
      }

      ctx.font = 'bold 15px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      for (const ft of this.floatingTexts) {
        ctx.globalAlpha = clamp(1 - ft.age / ft.life, 0, 1);
        ctx.fillStyle = '#08121c';
        ctx.fillText(ft.text, ft.x - camX + 2, ft.y - camY + 2);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, ft.x - camX, ft.y - camY);
      }
      ctx.globalAlpha = 1;

      this.renderCompass();
      if (this.showMinimap) this.renderMinimap();
      if (this.debug) this.renderDebug();
    },

    renderCompass() {
      const ctx = this.compassCtx;
      const c = this.compassCanvas;
      // 统一使用 48×48 逻辑像素。
      if (c.width !== 48) { c.width = 48; c.height = 48; }
      ctx.clearRect(0, 0, 48, 48);
      ctx.imageSmoothingEnabled = false;
      const art = PV.Assets.ui('hud_compass');
      if (art && !this.compassLayers) {
        try {
          const base = document.createElement('canvas'), needle = document.createElement('canvas');
          base.width = base.height = needle.width = needle.height = 48;
          const bc = base.getContext('2d'), nc = needle.getContext('2d');
          bc.drawImage(art.image, 0, 0);
          const bd = bc.getImageData(0, 0, 48, 48);
          const nd = nc.createImageData(48, 48);
          for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
            const i = (y * 48 + x) * 4, d = bd.data;
            // 罗盘指针原图指向北；颜色为红、暗红和白色。
            const red = d[i] === 200 && d[i+1] === 64 && d[i+2] === 47;
            const d1 = d[i] === 122 && d[i+1] === 42 && d[i+2] === 32;
            const d2 = d[i] === 139 && d[i+1] === 45 && d[i+2] === 34;
            const white = d[i] === 232 && d[i+1] === 226 && d[i+2] === 208;
            const inside = Math.abs(x - 23.5) < 5 && Math.abs(y - 23.5) < 14;
            if (inside && (red || d1 || d2 || white || (y < 24 && Math.abs(x - 23.5) <= 2 && d[i] > 100 && d[i] < 220 && d[i+1] < 90))) {
              nd.data[i] = d[i]; nd.data[i+1] = d[i+1]; nd.data[i+2] = d[i+2]; nd.data[i+3] = 255;
              d[i] = 14; d[i+1] = 34; d[i+2] = 48; d[i+3] = 255;
            }
          }
          bc.putImageData(bd, 0, 0); nc.putImageData(nd, 0, 0);
          this.compassLayers = { base, needle };
        } catch (e) {
          this.compassLayers = { fallback: true };
        }
      }

      const pAngle = this.player.angle;
      if (art && this.compassLayers && !this.compassLayers.fallback) {
        ctx.drawImage(this.compassLayers.base, 0, 0);
        ctx.save();
        ctx.translate(24, 24);
        ctx.rotate(pAngle + Math.PI / 2);
        ctx.drawImage(this.compassLayers.needle, -24, -24);
        ctx.restore();
      } else {
        ctx.fillStyle = 'rgba(14,34,48,.9)';
        ctx.strokeStyle = '#d8a83c'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(24, 24, 21, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.save(); ctx.translate(24, 24); ctx.rotate(pAngle);
        ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.moveTo(13, 0); ctx.lineTo(0, -3); ctx.lineTo(0, 3); ctx.fill();
        ctx.fillStyle = '#e8e2d0'; ctx.beginPath(); ctx.moveTo(-13, 0); ctx.lineTo(0, -3); ctx.lineTo(0, 3); ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#fff'; ctx.font = '6px monospace'; ctx.textAlign = 'center'; ctx.fillText('N', 24, 9);
      }
      // 外圈风向箭头。
      ctx.save();
      ctx.translate(24, 24); ctx.rotate(this.windAngle);
      const wind = PV.Assets.ui('hud_wind_arrow');
      if (wind) ctx.drawImage(wind.image, 14.5, -4.5);
      else {
        ctx.fillStyle = '#67e8f9';
        ctx.beginPath();
        ctx.moveTo(23, 0); ctx.lineTo(17, -4); ctx.lineTo(17, 4); ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    },

    renderMinimap() {
      const c = $('minimap'), ctx = c.getContext('2d');
      const sx = c.width / PV.WORLD.width, sy = c.height / PV.WORLD.height;
      ctx.fillStyle = 'rgba(7,35,58,.9)'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#b7ac80';
      for (const i of this.islands) {
        ctx.beginPath(); ctx.arc(i.x * sx, i.y * sy, Math.max(2, i.radius * sx), 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = 'rgba(255,255,255,.35)';
      ctx.strokeRect(this.camX * sx, this.camY * sy, this.width * sx, this.height * sy);
      for (const e of this.enemies) if (!e.dead && !e.sinking) {
        ctx.fillStyle = '#ef5350'; ctx.fillRect(e.x * sx - 2, e.y * sy - 2, 4, 4);
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(this.player.x * sx - 2.5, this.player.y * sy - 2.5, 5, 5);
    },

    renderDebug() {
      const p = this.player;
      const h = PV.Waves.getHeight(p.x, p.y, this.time, this.weather);
      const rate = this.stats.fired ? this.stats.wavesBlocked / this.stats.fired * 100 : 0;
      $('debug-panel').textContent =
        ['FPS ' + Math.round(this.fps || 0),
        '波高 ' + h.toFixed(2),
        '发射 ' + this.stats.fired + ' / 浪挡 ' + this.stats.wavesBlocked + ' (' + rate.toFixed(1) + '%)',
        '泡沫 ' + ((this.foamCoverage || 0) * 100).toFixed(1) + '%',
        '船身俯仰 ' + ((p.pitch || 0) * 180 / Math.PI).toFixed(1) + '° 横摇 ' + ((p.rollVisual || 0) * 180 / Math.PI).toFixed(1) + '°',
        '锁链张力 ' + this.harpoon.tension.toFixed(2),
        this.enemies.map(e => e.spec.name + ': ' + e.aiState).join(', ')
        ].join(String.fromCharCode(10));
    },

    updateHUD() {
      const p = this.player;
      if (!p) return;
      const ratio = clamp(p.hp / p.maxHp, 0, 1);
      if (this.hpArt) {
        const key = Math.round(ratio * 1000);
        if (this._hpKey !== key) {
          this._hpKey = key;
          const ctx = this.hpArt.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          const full = PV.Assets.ui('hud_health_bar').image;
          ctx.clearRect(0, 0, 159, 18);
          ctx.drawImage(full, 0, 0);
          // 三段各 47 像素，与美术源图一致。
          const seg = 47;
          for (let i = 0; i < 3; i++) {
            const x = 6 + i * (seg + 3);
            const fill = Math.round(clamp(ratio * 3 - i, 0, 1) * seg);
            ctx.fillStyle = '#2a1410';
            ctx.fillRect(x + fill, 5, seg - fill, 8);
          }
        }
      } else {
        this.hpSegEls.forEach((el, i) => el.classList.toggle('filled', ratio > i / 3 + 0.001));
      }

      const counter = (side, id, badge) => {
        const cd = side < 0 ? p.portCd : p.starboardCd;
        const pct = clamp((1 - cd / p.spec.cannonCooldown) * 100, 0, 100);
        $(id).style.width = pct + '%';
        $(badge).classList.toggle('ready', cd <= 0);
        const a = p.angle + side * Math.PI / 2;
        let sum = 0, n = 0;
        for (let d = 80; d <= 260; d += 45) {
          sum += PV.Waves.getHeight(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, this.time, this.weather);
          n++;
        }
        $(badge).classList.toggle('favorable', cd <= 0 && sum / n < (this.weather.median || 3.2));
      };
      counter(-1, 'port-cd', 'port-badge');
      counter(1, 'starboard-cd', 'starboard-badge');

      const harpoon = this.harpoon;
      let label = '鱼叉就绪';
      if (harpoon.state === 'hooked') label = (harpoon.targetType === 'ship' ? '已钩住敌舰' : '已钩住礁石') + ' · ' + (harpoon.taut ? '张紧' : '松弛');
      else if (harpoon.state === 'flying') label = '鱼叉发射中';
      else if (harpoon.cooldown > 0) label = '鱼叉冷却 ' + harpoon.cooldown.toFixed(1) + 's';
      else if (harpoon.state === 'retracting') label = '鱼叉收回中';
      $('harpoon-badge').classList.toggle('hooked', harpoon.state === 'hooked');
      setText('harpoon-label', label);
      this.updateArtHUD(label);
      setText('kill-count', this.stats.kills);
      setText('wave-block-count', this.stats.wavesBlocked);
      setText('wave-count', this.training ? '训练' : '第 ' + this.waveNumber + '/' + PV.ENCOUNTERS.length + ' 波');
      setText('remaining-count', this.training ? '' : '剩余 ' + this.activeEnemies().length);

      const sail = PV.SAILS[String(p.sail)];
      setText('sail-name', sail.name);
      setText('sail-speed', Math.round(Math.hypot(p.vx, p.vy)) + ' px/s');
      for (let i = 0; i < 3; i++) {
        const el = $('sail-level-' + i);
        if (el) el.classList.toggle('active', p.sail >= 0 && i === p.sail);
      }
      const fill = $('sail-fill');
      if (fill) fill.style.height = (p.sail <= 0 ? 0 : p.sail === 1 ? 55 : 100) + '%';

      const banner = $('battle-banner');
      if (this.message) {
        banner.classList.remove('hidden');
        setText('banner-title', this.message.title);
        setText('banner-text', this.betweenWaves > 0 && this.message.title === '本波清场' ?
          Math.ceil(this.betweenWaves) + ' 秒后进入下一波，并恢复 15% 船体' : this.message.text);
      } else banner.classList.add('hidden');
      $('btn-training').textContent = this.training ? '退出训练，开始四波海战' : '进入训练模式（静止靶船）';
    },
  });

  function setText(id, value) {
    const el = $(id);
    if (el && el.textContent !== String(value)) el.textContent = String(value);
  }
})(window);

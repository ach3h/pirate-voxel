(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  function createCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // Helper to draw a ship hull shape (pointed bow on +X, tapered stern on -X)
  function fillHull(ctx, cx, cy, halfLen, halfWid, color, outline) {
    ctx.fillStyle = color;
    for (let x = -halfLen; x <= halfLen; x++) {
      const t = x / halfLen; // -1 stern .. +1 bow
      let w;
      if (t > 0.25) {
        // Pointed bow
        const bt = (t - 0.25) / 0.75;
        w = halfWid * Math.cos(bt * Math.PI * 0.5);
      } else if (t < -0.55) {
        // Slightly tapered stern
        const st = (-0.55 - t) / 0.45;
        w = halfWid * (1 - st * 0.28);
      } else {
        w = halfWid;
      }
      const iw = Math.max(0, Math.round(w));
      if (iw > 0) {
        ctx.fillRect(Math.round(cx + x), Math.round(cy - iw), 1, iw * 2 + 1);
      }
    }
    if (outline) {
      ctx.fillStyle = outline;
      for (let x = -halfLen; x <= halfLen; x++) {
        const t = x / halfLen;
        let w;
        if (t > 0.25) {
          const bt = (t - 0.25) / 0.75;
          w = halfWid * Math.cos(bt * Math.PI * 0.5);
        } else if (t < -0.55) {
          const st = (-0.55 - t) / 0.45;
          w = halfWid * (1 - st * 0.28);
        } else {
          w = halfWid;
        }
        const iw = Math.max(0, Math.round(w));
        if (iw > 0) {
          ctx.fillRect(Math.round(cx + x), Math.round(cy - iw), 1, 1);
          ctx.fillRect(Math.round(cx + x), Math.round(cy + iw), 1, 1);
        }
      }
    }
  }

  // Generate a multi-layer voxel ship sprite stack (oriented facing +X right)
  function buildShipStack(opts) {
    const W = opts.w || 36;
    const H = opts.h || 24;
    const cx = Math.floor(W / 2) - 1;
    const cy = Math.floor(H / 2);
    const layers = [];
    const totalLayers = opts.layers || 20;

    for (let z = 0; z < totalLayers; z++) {
      const c = createCanvas(W, H);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;

      // Layers 0..5: Hull
      if (z === 0) {
        fillHull(ctx, cx, cy, opts.len - 2, opts.wid - 2, opts.hullDark);
      } else if (z === 1) {
        fillHull(ctx, cx, cy, opts.len - 1, opts.wid - 1, opts.hullDark);
      } else if (z === 2) {
        fillHull(ctx, cx, cy, opts.len, opts.wid, opts.hullMid, opts.hullDark);
      } else if (z === 3) {
        // Gunport stripe layer
        fillHull(ctx, cx, cy, opts.len, opts.wid, opts.hullMid, opts.trimColor);
        // Dark gunports along both sides
        ctx.fillStyle = '#1a110b';
        for (let gx = -opts.len + 4; gx <= opts.len - 5; gx += 3) {
          ctx.fillRect(cx + gx, cy - opts.wid, 2, 1);
          ctx.fillRect(cx + gx, cy + opts.wid, 2, 1);
        }
      } else if (z === 4) {
        // Main wooden deck + railing
        fillHull(ctx, cx, cy, opts.len, opts.wid, opts.deckColor, opts.hullLight);
        // Deck plank stripes
        ctx.fillStyle = opts.deckDark;
        for (let px = -opts.len + 2; px <= opts.len - 3; px += 3) {
          ctx.fillRect(cx + px, cy - opts.wid + 2, 1, (opts.wid - 2) * 2);
        }
        // Bowsprit
        ctx.fillStyle = opts.hullLight;
        ctx.fillRect(cx + opts.len - 1, cy - 1, 5, 2);
      } else if (z === 5) {
        // Railings + raised quarterdeck / stern cabin + bowsprit tip
        fillHull(ctx, cx, cy, opts.len, opts.wid, 'rgba(0,0,0,0)', opts.hullLight);
        // Stern cabin
        ctx.fillStyle = opts.hullMid;
        ctx.fillRect(cx - opts.len, cy - opts.wid + 1, 6, (opts.wid - 1) * 2 + 1);
        // Stern golden windows
        ctx.fillStyle = '#ffd166';
        ctx.fillRect(cx - opts.len, cy - 2, 1, 1);
        ctx.fillRect(cx - opts.len, cy, 1, 1);
        ctx.fillRect(cx - opts.len, cy + 2, 1, 1);
        // Bowsprit extension
        ctx.fillStyle = opts.mastColor;
        ctx.fillRect(cx + opts.len + 2, cy, 5, 1);
      } else if (z === 6) {
        // Quarterdeck roof & stern lantern
        ctx.fillStyle = opts.deckColor;
        ctx.fillRect(cx - opts.len, cy - opts.wid + 2, 5, (opts.wid - 2) * 2 + 1);
        ctx.fillStyle = '#ffe58f';
        ctx.fillRect(cx - opts.len, cy, 1, 1);
      }

      // Masts from layer 5 upwards
      if (z >= 5 && z < totalLayers - 2) {
        ctx.fillStyle = opts.mastColor;
        for (const mx of opts.masts) {
          ctx.fillRect(cx + mx, cy, 2, 2);
        }
      }

      // Billowing Sails (layers 8 .. totalLayers - 4)
      if (z >= 7 && z <= totalLayers - 4) {
        const sailProgress = (z - 7) / Math.max(1, totalLayers - 11); // 0 bottom .. 1 top
        const curve = Math.sin(sailProgress * Math.PI); // biggest billow in middle
        const billow = Math.round(curve * 2.2);

        for (let mi = 0; mi < opts.masts.length; mi++) {
          const mx = opts.masts[mi];
          const isMain = mi === Math.floor(opts.masts.length / 2);
          const halfSail = Math.max(2, Math.round((isMain ? opts.wid + 2 : opts.wid) * (1 - sailProgress * 0.25)));
          // Yardarm at bottom & top of sail
          if (z === 7 || z === totalLayers - 4) {
            ctx.fillStyle = opts.mastColor;
            ctx.fillRect(cx + mx, cy - halfSail, 1, halfSail * 2 + 1);
          }
          // Sail cloth (slightly curved forward along +X)
          for (let sy = -halfSail; sy <= halfSail; sy++) {
            const yn = sy / Math.max(1, halfSail);
            const bowCurve = Math.round((1 - yn * yn) * (1.2 + billow * 0.6));
            let col = opts.sailColor;
            // Decorative emblem/stripe on main sail
            if (opts.sailAccent && Math.abs(sy) <= 1 && Math.abs(sailProgress - 0.5) < 0.22) {
              col = opts.sailAccent;
            } else if (opts.sailStripe && Math.abs(sy) === Math.floor(halfSail * 0.65)) {
              col = opts.sailAccent;
            } else if (Math.abs(yn) > 0.8) {
              col = opts.sailShadow;
            }
            ctx.fillStyle = col;
            ctx.fillRect(cx + mx + 1 + bowCurve, cy + sy, 2, 1);
          }
        }
      }

      // Crow's nest near top
      if (z === totalLayers - 3) {
        const mainX = opts.masts[Math.floor(opts.masts.length / 2)];
        ctx.fillStyle = opts.hullDark;
        ctx.fillRect(cx + mainX - 1, cy - 1, 4, 4);
        ctx.fillStyle = opts.deckColor;
        ctx.fillRect(cx + mainX, cy, 2, 2);
      }

      // Fluttering top flag!
      if (z >= totalLayers - 2) {
        const mainX = opts.masts[Math.floor(opts.masts.length / 2)];
        ctx.fillStyle = opts.flagColor;
        ctx.fillRect(cx + mainX - 4, cy, 5, 2);
        if (opts.flagAccent && z === totalLayers - 1) {
          ctx.fillStyle = opts.flagAccent;
          ctx.fillRect(cx + mainX - 2, cy, 2, 1);
        }
      }

      layers.push(c);
    }

    return { layers, w: W, h: H };
  }

  // Generate voxel rock / tropical island sprite stack
  function buildIslandStack(radius, hasPalms, seed) {
    const pad = 10;
    const size = Math.ceil(radius * 2 + pad * 2);
    const cx = size / 2;
    const cy = size / 2;
    const layers = [];
    const totalLayers = hasPalms ? 16 : 12;

    // Deterministic pseudo-random per island
    let s = seed || 1337;
    function rand() {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    }

    // Multi-harmonic organic rocky island silhouette
    const p1 = rand() * Math.PI * 2;
    const p2 = rand() * Math.PI * 2;
    const p3 = rand() * Math.PI * 2;
    const p4 = rand() * Math.PI * 2;

    function shapeRadius(ang, baseR) {
      const mod =
        1.0 +
        Math.cos(ang * 2 + p1) * 0.14 +
        Math.sin(ang * 3 + p2) * 0.15 +
        Math.cos(ang * 5 + p3) * 0.09 +
        Math.sin(ang * 7 + p4) * 0.05;
      return baseR * mod;
    }

    const palmOffsets = [];
    if (hasPalms) {
      const count = 2 + Math.floor(rand() * 2);
      for (let i = 0; i < count; i++) {
        const a = rand() * Math.PI * 2;
        const d = radius * (0.15 + rand() * 0.35);
        palmOffsets.push({ x: Math.cos(a) * d, y: Math.sin(a) * d });
      }
    }

    for (let z = 0; z < totalLayers; z++) {
      const c = createCanvas(size, size);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;

      if (z < 10) {
        const taper = 1 - Math.pow(z / 10.5, 1.35) * 0.72;
        const baseR = radius * taper;

        for (let py = 0; py < size; py++) {
          for (let px = 0; px < size; px++) {
            const dx = px - cx;
            const dy = py - cy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const ang = Math.atan2(dy, dx);
            const lim = shapeRadius(ang, baseR);
            if (dist <= lim) {
              let col;
              if (z === 0) {
                col = '#c8c094'; // wet sand / foam rim
              } else if (z <= 2 && hasPalms) {
                col = dist > lim - 2.5 ? '#e6d69d' : '#c9b477'; // beach
              } else if (hasPalms && z >= 6) {
                col = (px + py + z) % 3 === 0 ? '#2f7a3e' : '#3d9949'; // lush island grass
              } else {
                // Rocky cliff
                const shade = dx + dy < 0 ? 1 : 0;
                if (z < 4) col = shade ? '#4a5560' : '#353e47';
                else if (z < 7) col = shade ? '#63707c' : '#4a545e';
                else col = shade ? '#7c8a96' : '#5e6a75';
              }
              ctx.fillStyle = col;
              ctx.fillRect(px, py, 1, 1);
            }
          }
        }
      }

      // Palm trunks & voxel canopy
      if (hasPalms && z >= 7) {
        for (const p of palmOffsets) {
          const tx = Math.round(cx + p.x);
          const ty = Math.round(cy + p.y);
          if (z <= 12) {
            ctx.fillStyle = z % 2 === 0 ? '#7a5230' : '#634124';
            ctx.fillRect(tx - 1, ty - 1, 2, 2);
          }
          if (z >= 12) {
            const leafR = z === 13 || z === 14 ? 5 : 3;
            ctx.fillStyle = z >= 14 ? '#56bd59' : '#2e873c';
            ctx.fillRect(tx - leafR, ty - 1, leafR * 2 + 1, 2);
            ctx.fillRect(tx - 1, ty - leafR, 2, leafR * 2 + 1);
            ctx.fillRect(tx - 2, ty - 2, 5, 5);
          }
        }
      }

      layers.push(c);
    }

    return { layers, w: size, h: size };
  }

  const cache = {};

  PV.Sprites = {
    init() {
      cache.player_frigate = buildShipStack({
        w: 42,
        h: 26,
        len: 14,
        wid: 5,
        layers: 22,
        hullDark: '#382012',
        hullMid: '#6b3e22',
        hullLight: '#945b35',
        trimColor: '#c99344',
        deckColor: '#b38252',
        deckDark: '#8c6038',
        mastColor: '#4e2f1b',
        sailColor: '#f5efe0',
        sailShadow: '#d4cab4',
        sailAccent: '#c92a2a',
        sailStripe: true,
        flagColor: '#1b1d24',
        flagAccent: '#f5f5f5',
        masts: [-5, 1, 7],
      });

      cache.enemy_sloop = buildShipStack({
        w: 32,
        h: 22,
        len: 10,
        wid: 4,
        layers: 15,
        hullDark: '#2c1c16',
        hullMid: '#5c3828',
        hullLight: '#85533c',
        trimColor: '#b83232',
        deckColor: '#9c7450',
        deckDark: '#7a583a',
        mastColor: '#42291a',
        sailColor: '#e8e4dc',
        sailShadow: '#bfb9ad',
        sailAccent: '#b82525',
        sailStripe: false,
        flagColor: '#b82525',
        flagAccent: '#ffd166',
        masts: [-2, 4],
      });

      cache.enemy_frigate = buildShipStack({
        w: 40,
        h: 26,
        len: 13,
        wid: 5,
        layers: 20,
        hullDark: '#241b17',
        hullMid: '#4f3729',
        hullLight: '#75533d',
        trimColor: '#d9a441',
        deckColor: '#9e7852',
        deckDark: '#7a5a3c',
        mastColor: '#3d281b',
        sailColor: '#ede8dd',
        sailShadow: '#c7c0b0',
        sailAccent: '#9e2121',
        sailStripe: true,
        flagColor: '#c92a2a',
        flagAccent: '#ffffff',
        masts: [-5, 1, 6],
      });
    },

    get(key) {
      return (PV.Assets && PV.Assets.ships[key]) || cache[key] || cache[key === 'enemy_brig' || key === 'enemy_warship' ? 'enemy_frigate' : 'enemy_sloop'];
    },

    createIslandSprite(radius, hasPalms, seed) {
      return buildIslandStack(radius, hasPalms, seed);
    },

    // 物理航向：世界 y 向下，顺时针为正。美术航向：逆时针为正。
    artHeading(worldAngle) {
      return -worldAngle;
    },
    canvasRotation(worldAngle) {
      return -this.artHeading(worldAngle);
    },

    flashCanvas(stack) {
      return stack;
    },

    drawStack(ctx, stack, sx, sy, angle, zOffset, tiltX, tiltY, scale, lanternGlow, opts) {
      if (!stack) return;
      opts = opts || {};
      const sc = stack.art ? PV.RENDER.displayScale : (scale || PV.RENDER.displayScale);
      // 每层偏移 = 配置中的逻辑像素 × 显示缩放。
      const step = PV.RENDER.layerStep * PV.RENDER.displayScale;
      const layers = stack.layers;
      const ax = stack.anchor ? stack.anchor[0] : stack.w / 2;
      const ay = stack.anchor ? stack.anchor[1] : stack.h / 2;
      const rotation = this.canvasRotation(angle);
      const baseX = Math.round(sx / 2) * 2;
      const baseY = Math.round((sy - zOffset) / 2) * 2;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(baseX, baseY);
      ctx.rotate(rotation);

      if (stack.shadow) {
        ctx.drawImage(stack.shadow, -ax * sc + 2, -ay * sc + 2, stack.w * sc, stack.h * sc);
      } else if (!stack.islandArt) {
        ctx.fillStyle = 'rgba(4, 18, 32, 0.30)';
        ctx.beginPath();
        ctx.ellipse(2, 4, stack.w * sc * 0.34, stack.h * sc * (stack.art ? 0.14 : 0.28), 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (stack.foam) {
        ctx.drawImage(stack.foam, -ax * sc, -ay * sc, stack.w * sc, stack.h * sc);
      }

      // 横摇压扁船体宽度，纵摇压扁船长；同时让上层沿倾斜方向偏移。
      const pitch = opts.pitch || 0, roll = opts.roll || 0;
      const localX = Math.sin(pitch) * PV.RENDER.displayScale;
      const localY = Math.sin(roll) * PV.RENDER.displayScale;
      const ca = Math.cos(rotation), sa = Math.sin(rotation);
      const oxStep = ca * localX - sa * localY;
      const oyStep = sa * localX + ca * localY;
      ctx.restore();

      const count = layers.length;
      const sxScale = Math.cos(pitch), syScale = Math.cos(roll);
      // 保持每层纹理过滤为最近邻。
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      for (let i = 0; i < count; i++) {
        const layer = layers[i];
        if (!layer) continue;
        // 下沉时跳过已经没入水下的层。
        if (opts.hiddenLayers && i < opts.hiddenLayers) continue;
        // 倾斜总量限制在合理范围，单层相邻差小于 1 逻辑像素。
        const x = baseX + oxStep * i;
        const y = baseY - i * step + oyStep * i;
        const m = ctx.getTransform();
        const cos = ca, sin = sa;
        // 使用当前世界变换合成，避免每层 save/restore。
        ctx.setTransform(
          m.a * cos + m.c * sin,
          m.b * cos + m.d * sin,
          -m.a * sin + m.c * cos,
          -m.b * sin + m.d * cos,
          m.a * x + m.c * y + m.e,
          m.b * x + m.d * y + m.f
        );
        ctx.scale(sxScale, syScale);
        let img = layer;
        if (opts.flash) {
          if (!layer._flash) {
            const f = createCanvas(layer.width, layer.height);
            const fc = f.getContext('2d');
            fc.drawImage(layer, 0, 0);
            try {
              fc.globalCompositeOperation = 'source-atop';
              fc.fillStyle = 'rgba(255,255,255,0.78)';
              fc.fillRect(0, 0, f.width, f.height);
            } catch (e) {}
            layer._flash = f;
          }
          img = layer._flash;
        }
        ctx.drawImage(img, -ax * sc, -ay * sc, stack.w * sc, stack.h * sc);
        ctx.setTransform(m);
      }
      ctx.restore();
    },
  };
})(window);

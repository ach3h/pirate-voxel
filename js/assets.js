(function (global) {
  'use strict';
  const PV = (global.PV = global.PV || {});
  const images = new Map();
  const pixels = new Map();
  const mapping = {
    player_frigate: 'ship_player',
    enemy_sloop: 'ship_enemy_sloop',
    enemy_brig: 'ship_enemy_brig',
    enemy_frigate: 'ship_enemy_warship',
  };

  function loadImage(path) {
    if (!path) return Promise.resolve(null);
    return new Promise((resolve) => {
      const im = new Image();
      im.onload = () => {
        images.set(path, im);
        resolve(im);
      };
      im.onerror = () => resolve(null);
      im.src = 'assets/' + path;
    });
  }

  function readPixels(path) {
    const im = images.get(path);
    if (!im) return null;
    try {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(im, 0, 0);
      const data = { data: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
      pixels.set(path, data);
      return data;
    } catch (e) {
      // 某些浏览器禁止读取 file:// 画布像素；保留程序生成的海面。
      return null;
    }
  }

  PV.Assets = {
    meta: null,
    ships: {},
    loaded: 0,
    missing: [],
    ready: false,

    image(path) {
      return path ? images.get(path) || null : null;
    },
    pixel(path) {
      return path ? pixels.get(path) || null : null;
    },
    fx(name) {
      const m = this.meta && this.meta.fx && this.meta.fx[name];
      const image = m && images.get(m.file);
      if (!image) return null;
      return image ? {
        ...m, image,
        frames: m.frames || 1,
        frame_w: m.frame_w || (m.size && m.size[0]) || image.naturalWidth,
        frame_h: m.frame_h || (m.size && m.size[1]) || image.naturalHeight,
      } : null;
    },
    ui(name) {
      const m = this.meta && this.meta.ui && this.meta.ui[name];
      const image = m && images.get(m.file);
      return image ? { ...m, image } : null;
    },
    uiPath(name) {
      const m = this.meta && this.meta.ui && this.meta.ui[name];
      return m && images.has(m.file) ? 'assets/' + m.file : null;
    },

    async load() {
      let meta = null;
      if (global.location.protocol !== 'file:') {
        try {
          const r = await fetch('assets/assets.json', { cache: 'no-cache' });
          if (r.ok) meta = await r.json();
        } catch (e) { /* 使用随页面打包的元数据 */ }
      }
      meta = meta || global.PV_ASSET_MANIFEST || null;
      if (!meta) {
        this.ready = true;
        return;
      }
      // 新资产位于附加分组，合并后沿用原有的特效和 UI 接口。
      meta = {
        ...meta,
        fx: { ...(meta.fx || {}), ...(meta.fx_extra || {}) },
        ui: { ...(meta.ui || {}), ...(meta.ui_extra || {}) },
      };
      for (const [name, item] of Object.entries(meta.harpoon || {})) {
        if (name.startsWith('fx_')) meta.fx[name] = item;
      }
      this.meta = meta;
      this.islands = {};
      if (!meta) {
        this.ready = true;
        return;
      }

      const paths = new Set();
      const ships = meta.ships || {};
      for (const s of Object.values(ships)) {
        for (const k of ['strip', 'foam', 'shadow']) {
          if (s[k]) paths.add('ships/' + s[k]);
        }
      }
      const sea = meta.sea || {};
      for (const k of ['day', 'night', 'depth']) if (sea[k]) paths.add(sea[k]);
      for (const p of [...(sea.tiles || []), ...(sea.reefs || [])]) paths.add(p);
      for (const group of ['fx', 'ui']) {
        for (const item of Object.values(meta[group] || {})) paths.add(item.file);
      }
      for (const item of Object.values(meta.harpoon || {})) {
        if (item.file) paths.add(item.file);
      }
      for (const item of Object.values(meta.islands || {})) {
        const dir = item.dir || 'islands/';
        if (item.strip) paths.add(dir + item.strip);
        if (item.shore_foam) paths.add(dir + item.shore_foam);
      }
      await Promise.all([...paths].map(async (p) => {
        if (!(await loadImage(p))) this.missing.push(p);
      }));

      for (const [key, name] of Object.entries(mapping)) {
        const s = ships[name];
        if (!s) continue;
        const strip = images.get('ships/' + s.strip);
        if (!strip || strip.naturalWidth < s.slice_w * s.layers || strip.naturalHeight < s.slice_h) continue;
        const layers = [];
        for (let i = 0; i < s.layers; i++) {
          // 横向条带：第 0 层（水线）在最左侧。
          if (s.voxels_per_layer && s.voxels_per_layer[i] === 0) {
            layers.push(null);
            continue;
          }
          const c = document.createElement('canvas');
          c.width = s.slice_w;
          c.height = s.slice_h;
          const ctx = c.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(strip, i * s.slice_w, 0, s.slice_w, s.slice_h, 0, 0, s.slice_w, s.slice_h);
          layers.push(c);
        }
        this.ships[key] = {
          name, art: true, layers,
          w: s.slice_w, h: s.slice_h,
          anchor: s.anchor || [s.slice_w / 2, s.slice_h / 2],
          deck: s.deck_layer || 6,
          hullLength: s.hull_length_voxels || s.slice_w * 0.6,
          height: s.content_bbox ? s.content_bbox.z[1] + 1 : s.layers,
          foam: images.get('ships/' + s.foam) || null,
          shadow: images.get('ships/' + s.shadow) || null,
        };
      }
      for (const [name, item] of Object.entries(meta.islands || {})) {
        const dir = item.dir || 'islands/';
        const strip = images.get(dir + item.strip);
        if (!strip || strip.naturalWidth < item.slice_w * item.layers || strip.naturalHeight < item.slice_h) continue;
        const layers = [];
        let minX = item.slice_w, maxX = -1, minY = item.slice_h, maxY = -1;
        for (let i = 0; i < item.layers; i++) {
          if (item.voxels_per_layer && item.voxels_per_layer[i] === 0) {
            layers.push(null); continue;
          }
          const c = document.createElement('canvas');
          c.width = item.slice_w; c.height = item.slice_h;
          const cx = c.getContext('2d', { willReadFrequently: true });
          cx.drawImage(strip, i * item.slice_w, 0, item.slice_w, item.slice_h, 0, 0, item.slice_w, item.slice_h);
          layers.push(c);
        }
        // 根据低层切片估计水面轮廓，使绘制尺寸与碰撞半径接近。
        try {
          for (let i = 0; i < Math.min(3, layers.length); i++) {
            if (!layers[i]) continue;
            const d = layers[i].getContext('2d').getImageData(0, 0, item.slice_w, item.slice_h).data;
            for (let y = 0; y < item.slice_h; y++) for (let x = 0; x < item.slice_w; x++) {
              if (d[(y * item.slice_w + x) * 4 + 3] > 0) {
                minX = Math.min(minX, x); maxX = Math.max(maxX, x);
                minY = Math.min(minY, y); maxY = Math.max(maxY, y);
              }
            }
          }
        } catch (e) { /* file:// 下使用默认尺寸 */ }
        const ax = item.anchor ? item.anchor[0] : item.slice_w / 2;
        const ay = item.anchor ? item.anchor[1] : item.slice_h / 2;
        const radius = maxX >= 0 ? ((maxX - minX + 1) + (maxY - minY + 1)) / 4 : Math.min(item.slice_w, item.slice_h) * .38;
        this.islands[name] = {
          name, art: false, islandArt: true, layers,
          w: item.slice_w, h: item.slice_h, anchor: [ax, ay],
          radius, foam: item.shore_foam ? images.get(dir + item.shore_foam) || null : null,
          shadow: null,
        };
      }
      for (const p of [...(sea.tiles || []), sea.depth]) readPixels(p);
      this.loaded = images.size;
      this.ready = true;
    },

    // 在世界坐标画布上绘制特效；特效原始尺寸为逻辑像素。
    drawFx(ctx, name, x, y, age, opts = {}) {
      const f = this.fx(name);
      if (!f) return false;
      let frame = Math.floor(Math.max(0, age) * (f.fps || 10));
      if (opts.frame !== undefined) frame = opts.frame;
      else if (opts.progress !== undefined) frame = Math.floor(opts.progress * f.frames);
      else if (opts.loop) frame %= f.frames;
      frame = Math.max(0, Math.min(f.frames - 1, frame));
      const k = PV.WORLD.pixelScale;
      const scale = opts.scale || 1;
      const w = f.frame_w * k * scale;
      const h = f.frame_h * k * scale;
      const ax = opts.anchor ? opts.anchor[0] : 0.5;
      const ay = opts.anchor ? opts.anchor[1] : 0.5;
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(Math.round(x / k) * k, Math.round(y / k) * k);
      if (opts.angle) ctx.rotate(opts.angle);
      if (opts.alpha !== undefined) ctx.globalAlpha *= opts.alpha;
      if (opts.additive) ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(f.image, frame * f.frame_w, 0, f.frame_w, f.frame_h, -w * ax, -h * ay, w, h);
      ctx.restore();
      return true;
    },

    harpoon(name) {
      const m = this.meta && this.meta.harpoon && this.meta.harpoon[name];
      const image = m && images.get(m.file);
      return image ? { ...m, image } : null;
    },

    drawUI(ctx, name, x, y) {
      const u = this.ui(name);
      if (!u) return false;
      const k = PV.WORLD.pixelScale;
      ctx.drawImage(u.image,
        Math.round(x / k) * k, Math.round(y / k) * k,
        u.size[0] * k, u.size[1] * k);
      return true;
    },
  };
})(window);

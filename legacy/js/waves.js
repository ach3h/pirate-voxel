(function (global) {
  'use strict';
  const PV = (global.PV = global.PV || {});

  const COMPONENTS = [
    { dx: 0.86, dy: 0.51, freq: 0.0115, speed: 1.35, amp: 5.2 },
    { dx: -0.45, dy: 0.89, freq: 0.0165, speed: 1.85, amp: 3.6 },
    { dx: 0.28, dy: -0.96, freq: 0.0255, speed: 2.4, amp: 2.1 },
    { dx: -0.92, dy: -0.39, freq: 0.036, speed: 3.1, amp: 1.3 },
  ];

  // 附录 A：浪墙方向随风向；天气越坏，浪墙越密。
  // 这是渲染与炮弹判定共用的波高场；附录 B 规定挡弹只取其中的涌浪分量。
  const oceanDefaults = {
    light: [-0.6, -0.8],
    vertical: 0.45,
    speeds: { sunny: 58, rain: 70, storm: 90 },
    wavelengths: { sunny: 250, rain: 190, storm: 145 },
    originalWavelength: 460,
    // 附录 B：画面浪高不变，挡弹只计算涌浪墙并单独缩放。
    blockScale: { sunny: 0.8, rain: 0.85, storm: 0.7 },
  };

  const savedOcean = PV.OCEAN || {};
  for (const key of ['speeds', 'wavelengths', 'blockScale']) {
    if (savedOcean[key]) Object.assign(oceanDefaults[key], savedOcean[key]);
  }
  PV.OCEAN = Object.assign(savedOcean, oceanDefaults);

  const LUT_N = 1024;
  const ridge = new Float32Array(LUT_N + 1);
  const ridgeD = new Float32Array(LUT_N + 1);
  const cross = new Float32Array(LUT_N + 1);
  const crossD = new Float32Array(LUT_N + 1);
  for (let i = 0; i <= LUT_N; i++) {
    const p = i / LUT_N * Math.PI * 2;
    const s = (Math.sin(p) + 1) * 0.5;
    // 非对称浪墙：长的迎光后坡，短而陡的前坡。
    const u = i / LUT_N;
    const d = u < 0.5 ? u : u - 1;
    const width = d < 0 ? 0.40 : 0.19;
    ridge[i] = 0;
    ridgeD[i] = 0;
    if (Math.abs(d) < width) {
      ridge[i] = 0.5 + 0.5 * Math.cos(Math.PI * d / width);
      ridgeD[i] = -0.5 * Math.sin(Math.PI * d / width) / (2 * width);
    }
    cross[i] = Math.pow(s, 3.5);
    crossD[i] = 3.5 * Math.pow(s, 2.5) * 0.5 * Math.cos(p);
  }
  const INV = LUT_N / (Math.PI * 2);
  function li(p) {
    const u = p * INV;
    return Math.floor(u - Math.floor(u / LUT_N) * LUT_N) & 1023;
  }

  const sampleOut = { h: 0, dx: 0, dy: 0, ridge: 0 };
  const tmp = { h: 0, dx: 0, dy: 0, ridge: 0 };

  const SIN = new Float32Array(LUT_N);
  const COS = new Float32Array(LUT_N);
  for (let i = 0; i < LUT_N; i++) {
    SIN[i] = Math.sin(i / LUT_N * Math.PI * 2);
    COS[i] = Math.cos(i / LUT_N * Math.PI * 2);
  }

  function prepare(t, w) {
    const angle = w.windAngle !== undefined ? w.windAngle : (PV.windAngle !== undefined ? PV.windAngle : Math.PI * 0.22);
    const c = w._waveCache;
    if (c && c.t === t && c.angle === angle && c.amp === w.swellAmp && c.waveAmp === w.waveAmp && c.id === w.id) return c;
    const id = PV.OCEAN.speeds[w.id] !== undefined ? w.id : 'sunny';
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const speed = PV.OCEAN.speeds[id];
    const wavelength = PV.OCEAN.wavelengths[id];
    const rot = angle - Math.atan2(0.41, 0.91);
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const comps = COMPONENTS.map((c, i) => {
      const cx = c.dx * cr - c.dy * sr;
      const cy = c.dx * sr + c.dy * cr;
      const ps = Math.min(70, Math.max(40, c.speed / c.freq));
      const v = id === 'storm' ? 90 : Math.min(70, Math.max(40, ps * speed / 68));
      return { kx: cx * c.freq, ky: cy * c.freq, off: -t * v * c.freq, a: c.amp * w.waveAmp * 0.65 };
    });
    const k = Math.PI * 2 / wavelength;
    const crossAngle = angle + 0.52;
    const k2 = Math.PI * 2 / (wavelength * 620 / 460);
    const crossSpeed = id === 'storm' ? 90 : (id === 'rain' ? 60 : 44);
    const cache = {
      t, angle, id, amp: w.swellAmp, waveAmp: w.waveAmp, comps, dx, dy, k,
      off: -t * speed * k,
      qx: Math.cos(crossAngle) * k2, qy: Math.sin(crossAngle) * k2,
      off2: -t * crossSpeed * k2,
    };
    Object.defineProperty(w, '_waveCache', { value: cache, writable: true, configurable: true, enumerable: false });
    return cache;
  }

  function idxOf(p) {
    return (p * INV | 0) - (p < 0 ? 1 : 0);
  }
  // 快速取模：索引均为有限值。
  function lut(p) {
    const v = p * INV;
    return (v < 0 ? Math.ceil(v) - 1 : v | 0) & 1023;
  }

  function field(x, y, t, w, out, derivatives) {
    const c = prepare(t, w);
    let h = 0, gx = 0, gy = 0;
    const cs = c.comps;
    for (let i = 0; i < 4; i++) {
      const q = cs[i];
      const j = lut(x * q.kx + y * q.ky + q.off);
      h += SIN[j] * q.a;
      if (derivatives) {
        const d = COS[j] * q.a;
        gx += d * q.kx;
        gy += d * q.ky;
      }
    }
    const bp = lut((-x * c.dy + y * c.dx) * 0.0045 + t * 0.4);
    const amp = c.amp;
    const j = lut((x * c.dx + y * c.dy) * c.k + c.off + SIN[bp] * 1.15);
    const r = ridge[j] * amp;
    const j2 = lut(x * c.qx + y * c.qy + c.off2);
    h += r + cross[j2] * amp * 0.22 - amp * 0.22;
    if (derivatives) {
      const db = COS[bp] * 1.15 * 0.0045;
      const d1 = ridgeD[j] * amp;
      const d2 = crossD[j2] * amp * 0.22;
      gx += d1 * (c.dx * c.k - c.dy * db) + d2 * c.qx;
      gy += d1 * (c.dy * c.k + c.dx * db) + d2 * c.qy;
    }
    out.h = h; out.dx = gx; out.dy = gy; out.ridge = r; out.rd = derivatives ? ridgeD[j] * amp * c.k : 0;
    return out;
  }

  function blockField(x, y, t, w) {
    const c = prepare(t, w);
    const bp = lut((-x * c.dy + y * c.dx) * 0.0045 + t * 0.4);
    const j = lut((x * c.dx + y * c.dy) * c.k + c.off + SIN[bp] * 1.15);
    const scale = PV.OCEAN.blockScale[c.id];
    const j2 = lut(x * c.qx + y * c.qy + c.off2);
    const swell = ridge[j] + cross[j2] * 0.22 - 0.22;
    return swell * c.amp * (scale === undefined ? 1 : scale);
  }

  PV.Waves = {
    components: COMPONENTS,

    sample(x, y, t, weather, out) {
      out = out || {};
      const w = weather || PV.WEATHERS.sunny;
      if (w.from && w.to && w.blend < 1) {
        const a = field(x, y, t, w.from, { h: 0, dx: 0, dy: 0, ridge: 0 }, true);
        const b = field(x, y, t, w.to, tmp, true);
        const f = w.blend;
        out.h = a.h + (b.h - a.h) * f;
        out.dx = a.dx + (b.dx - a.dx) * f;
        out.dy = a.dy + (b.dy - a.dy) * f;
        out.ridge = a.ridge + (b.ridge - a.ridge) * f;
        out.rd = a.rd + (b.rd - a.rd) * f;
        return out;
      }
      return field(x, y, t, w.to && w.blend >= 1 ? w.to : w, out, true);
    },

    getHeight(x, y, t, weather) {
      const w = weather || PV.WEATHERS.sunny;
      if (w.from && w.to && w.blend < 1) {
        const a = field(x, y, t, w.from, sampleOut, false).h;
        const b = field(x, y, t, w.to, tmp, false).h;
        return a + (b - a) * w.blend;
      }
      return field(x, y, t, w.to && w.blend >= 1 ? w.to : w, sampleOut, false).h;
    },

    // 挡弹用的涌浪墙高度；碎浪仅参与显示和船体起伏。
    getBlockHeight(x, y, t, weather) {
      const w = weather || PV.WEATHERS.sunny;
      if (w.from && w.to && w.blend < 1) {
        const a = blockField(x, y, t, w.from);
        const b = blockField(x, y, t, w.to);
        return a + (b - a) * w.blend;
      }
      return blockField(x, y, t, w.to && w.blend >= 1 ? w.to : w);
    },

    // 按缩放前的涌浪高度区分浪峰吞弹与普通落水，和画面上的浪脊保持一致。
    isBlockingCrest(h, weather) {
      const w = weather || PV.WEATHERS.sunny;
      const scaleAt = (q) => {
        const v = PV.OCEAN.blockScale[q.id];
        return v === undefined ? 1 : v;
      };
      let scale = scaleAt(w);
      if (w.from && w.to) {
        const f = w.blend;
        scale = f < 1 ? scaleAt(w.from) + (scaleAt(w.to) - scaleAt(w.from)) * f : scaleAt(w.to);
      }
      return scale > 0 && h >= w.crestThreshold * scale;
    },

    getSlope(x, y, t, weather) {
      const s = this.sample(x, y, t, weather, {});
      return { h: s.h, dx: s.dx, dy: s.dy };
    },

    getShallowness(x, y, islands) {
      let s = 0;
      for (let i = 0; i < islands.length; i++) {
        const isl = islands[i];
        const dx = x - isl.x, dy = y - isl.y;
        const outer = isl.reefRadius;
        const d2 = dx * dx + dy * dy;
        if (d2 < outer * outer) {
          const d = Math.sqrt(d2);
          const v = 1 - Math.max(0, (d - isl.radius * 0.65) / (outer - isl.radius * 0.65));
          if (v > s) s = v;
        }
      }
      return Math.min(1, s);
    },
  };
})(window);

(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  // 4 directional wave components + 1 dramatic rolling swell wall (inspired by @Kfowever's video!)
  const COMPONENTS = [
    { dx: 0.86, dy: 0.51, freq: 0.0115, speed: 1.35, amp: 5.2 },
    { dx: -0.45, dy: 0.89, freq: 0.0165, speed: 1.85, amp: 3.6 },
    { dx: 0.28, dy: -0.96, freq: 0.0255, speed: 2.4, amp: 2.1 },
    { dx: -0.92, dy: -0.39, freq: 0.036, speed: 3.1, amp: 1.3 },
  ];

  // Primary sweeping swell wave crest that visibly rolls across the battlefield and swallows cannonballs
  const SWELL = {
    dx: 0.91,
    dy: 0.41,
    wavelength: 460,
    speed: 68,
  };

  PV.Waves = {
    // Returns wave height in world Z units (typically -10 .. +35 depending on weather)
    getHeight(x, y, t, weather) {
      const w = weather || PV.WEATHERS.sunny;
      let h = 0;

      // Multi-sine directional chop
      for (let i = 0; i < COMPONENTS.length; i++) {
        const c = COMPONENTS[i];
        const phase = (x * c.dx + y * c.dy) * c.freq - t * c.speed * w.waveSpeed;
        h += Math.sin(phase) * c.amp * w.waveAmp;
      }

      // Prominent sharp-crested Gerstner-like rolling swell wall (like @Kfowever's wave wall)
      const k = (Math.PI * 2) / SWELL.wavelength;
      const swellPhase =
        (x * SWELL.dx + y * SWELL.dy) * k -
        t * SWELL.speed * k * w.waveSpeed +
        Math.sin((x * -0.41 + y * 0.91) * 0.0045 + t * 0.4) * 1.1;

      // Sharp crest shaping: ((sin + 1)/2)^3.2 creates distinct rolling wave ridges separated by calmer troughs
      const s = (Math.sin(swellPhase) + 1) * 0.5;
      const ridge = Math.pow(s, 3.2) * w.swellAmp;

      // Secondary perpendicular cross-swell
      const k2 = (Math.PI * 2) / 620;
      const swellPhase2 = (x * -0.38 + y * 0.92) * k2 - t * 44 * k2 * w.waveSpeed;
      const s2 = (Math.sin(swellPhase2) + 1) * 0.5;
      const ridge2 = Math.pow(s2, 3.5) * (w.swellAmp * 0.48);

      return h + ridge + ridge2 - w.swellAmp * 0.22;
    },

    // Fast finite-difference slope for shading and ship pitch/roll
    getSlope(x, y, t, weather) {
      const eps = 8;
      const h0 = this.getHeight(x, y, t, weather);
      const hx = this.getHeight(x + eps, y, t, weather);
      const hy = this.getHeight(x, y + eps, t, weather);
      return {
        h: h0,
        dx: (hx - h0) / eps,
        dy: (hy - h0) / eps,
      };
    },

    // Compute water shallowness [0..1] near islands/reefs for gorgeous turquoise coral shallows
    getShallowness(x, y, islands) {
      let s = 0;
      for (let i = 0; i < islands.length; i++) {
        const isl = islands[i];
        const dx = x - isl.x;
        const dy = y - isl.y;
        const d2 = dx * dx + dy * dy;
        const outer = isl.reefRadius;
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

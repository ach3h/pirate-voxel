(function (global) {
  'use strict';

  const PV = (global.PV = global.PV || {});

  let ctx = null;
  let muted = false;

  function ensureCtx() {
    if (muted) return null;
    if (!ctx) {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function makeNoiseBuffer(ac, duration) {
    const len = Math.floor(ac.sampleRate * duration);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  PV.Audio = {
    isMuted() {
      return muted;
    },
    toggleMute() {
      muted = !muted;
      if (this._ambient && ctx) this._ambient.gain.gain.setTargetAtTime(muted ? 0 : .025, ctx.currentTime, .05);
      return muted;
    },
    playCannon() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = makeNoiseBuffer(ac, 0.28);
      const filter = ac.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(340, now);
      filter.frequency.exponentialRampToValueAtTime(65, now + 0.26);
      const gain = ac.createGain();
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
      src.connect(filter).connect(gain).connect(ac.destination);
      src.start(now);
    },
    playSplash(big) {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      const dur = big ? 0.32 : 0.18;
      const src = ac.createBufferSource();
      src.buffer = makeNoiseBuffer(ac, dur);
      const filter = ac.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(big ? 620 : 950, now);
      filter.Q.value = 0.8;
      const gain = ac.createGain();
      gain.gain.setValueAtTime(big ? 0.18 : 0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filter).connect(gain).connect(ac.destination);
      src.start(now);
    },
    playHit(heavy) {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      const osc = ac.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(heavy ? 120 : 190, now);
      osc.frequency.exponentialRampToValueAtTime(38, now + (heavy ? 0.24 : 0.13));
      const gain = ac.createGain();
      gain.gain.setValueAtTime(heavy ? 0.28 : 0.16, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (heavy ? 0.25 : 0.14));
      osc.connect(gain).connect(ac.destination);
      osc.start(now);
      osc.stop(now + (heavy ? 0.26 : 0.15));
    },
    playHarpoon(hooked) {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      const osc = ac.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hooked ? 460 : 280, now);
      osc.frequency.exponentialRampToValueAtTime(hooked ? 720 : 140, now + 0.11);
      const gain = ac.createGain();
      gain.gain.setValueAtTime(0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain).connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.13);
    },
    playClick() {
      const ac = ensureCtx();
      if (!ac) return;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'square'; o.frequency.value = 180;
      g.gain.setValueAtTime(.035, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(.001, ac.currentTime + .04);
      o.connect(g).connect(ac.destination);
      o.start(); o.stop(ac.currentTime + .045);
    },
    playChain() {
      const now = performance.now();
      if (this._chainAt && now - this._chainAt < 130) return;
      this._chainAt = now;
      const ac = ensureCtx();
      if (!ac) return;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'triangle'; o.frequency.value = 850 + Math.random() * 350;
      g.gain.setValueAtTime(.025, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(.001, ac.currentTime + .05);
      o.connect(g).connect(ac.destination);
      o.start(); o.stop(ac.currentTime + .055);
    },
    playExplosion() {
      this.playHit(true);
      this.playCannon();
    },
    startAmbient(weather) {
      const ac = ensureCtx();
      if (!ac || this._ambient) return;
      const src = ac.createBufferSource();
      src.buffer = makeNoiseBuffer(ac, 3);
      src.loop = true;
      const filter = ac.createBiquadFilter();
      filter.type = 'lowpass'; filter.frequency.value = 420;
      const gain = ac.createGain();
      gain.gain.value = .025;
      src.connect(filter).connect(gain).connect(ac.destination);
      src.start();
      this._ambient = { gain, src };
    },
    updateAmbient(weather, dt) {
      if (!ctx || !this._ambient) return;
      const wave = .65 + .35 * Math.sin(ctx.currentTime * .9);
      const target = muted ? 0 : (.018 + (weather.waveAmp - 1) * .018) * wave;
      this._ambient.gain.gain.setTargetAtTime(target, ctx.currentTime, .15);
    },
    playThunder() {
      const ac = ensureCtx();
      if (!ac) return;
      const now = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = makeNoiseBuffer(ac, 1.1);
      const filter = ac.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(160, now);
      filter.frequency.exponentialRampToValueAtTime(42, now + 1.05);
      const gain = ac.createGain();
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.08);
      src.connect(filter).connect(gain).connect(ac.destination);
      src.start(now);
    },
  };
})(window);

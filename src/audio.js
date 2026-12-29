// Procedural Web Audio. The context is created only after a user gesture.
let muted = false;
try { muted = localStorage.getItem("pirate-voxel-muted") === "1"; } catch (_) {}

let ctx = null, master = null, noiseBuffer = null;
let seaGain = null, rainGain = null;
const lastPlayed = new Map();
const active = new Set();
const counts = {};
const listeners = new Set();

function noise() {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  return src;
}

function finish(src, nodes) {
  src.onended = () => {
    active.delete(src);
    try { src.disconnect(); } catch (_) {}
    for (const n of nodes) { try { n.disconnect(); } catch (_) {} }
  };
}

function envelope(gain, start, duration, volume, attack = 0.005) {
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(Math.max(0.0002, volume), start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
}

function burst(duration, volume, frequency, endFrequency = frequency, type = "lowpass", delay = 0, attack = 0.005) {
  if (active.size > 64) return;
  const start = ctx.currentTime + delay;
  const src = noise();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  filter.type = type;
  filter.Q.value = 0.8;
  filter.frequency.setValueAtTime(frequency, start);
  filter.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), start + duration);
  envelope(gain, start, duration, volume, attack);
  src.connect(filter); filter.connect(gain); gain.connect(master);
  active.add(src);
  finish(src, [filter, gain]);
  src.start(start, Math.random() * 0.8);
  src.stop(start + duration + 0.03);
}

function tone(frequency, endFrequency, duration, volume, type = "sine", delay = 0) {
  if (active.size > 64) return;
  const start = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), start + duration);
  envelope(gain, start, duration, volume);
  osc.connect(gain); gain.connect(master);
  active.add(osc);
  finish(osc, [gain]);
  osc.start(start);
  osc.stop(start + duration + 0.03);
}

function ambient(frequency, type, offset) {
  const src = noise();
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  const gain = ctx.createGain();
  gain.gain.value = 0;
  src.connect(filter); filter.connect(gain); gain.connect(master);
  src.start(0, offset);
  return gain;
}

function applyMute() {
  if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.65, ctx.currentTime, 0.02);
  for (const cb of listeners) cb(muted);
}

const gaps = {
  cannon: 0.07, splash: 0.09, blocked: 0.12, hit: 0.06,
  impact: 0.1, reel: 0.18, bubble: 0.12, thunder: 0.4,
};

export const audio = {
  get muted() { return muted; },
  unlock() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      try {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = muted ? 0 : 0.65;
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 5;
        master.connect(comp); comp.connect(ctx.destination);
        noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        seaGain = ambient(480, "lowpass", 0);
        rainGain = ambient(1800, "bandpass", 0.7);
        seaGain.gain.value = 0.10;
      } catch (err) {
        console.warn("[audio] unavailable:", err);
        ctx = null;
        return;
      }
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
  },
  setMuted(value) {
    muted = Boolean(value);
    try { localStorage.setItem("pirate-voxel-muted", muted ? "1" : "0"); } catch (_) {}
    if (muted) {
      for (const src of active) { try { src.stop(); } catch (_) {} }
      active.clear();
    }
    applyMute();
  },
  toggle() {
    this.unlock();
    this.setMuted(!muted);
    return muted;
  },
  subscribe(cb) { listeners.add(cb); cb(muted); },
  update(weather, dt, t) {
    if (!ctx || !seaGain) return;
    const storm = weather.id === "storm";
    seaGain.gain.setTargetAtTime((storm ? 0.15 : 0.09) + Math.sin(t * 0.8) * 0.025, ctx.currentTime, 0.3);
    rainGain.gain.setTargetAtTime(storm ? 0.12 : weather.id === "rain" ? 0.065 : 0, ctx.currentTime, 0.3);
  },
  play(name, volume = 1) {
    if (!ctx || ctx.state !== "running" || muted) return false;
    const now = ctx.currentTime;
    const gap = gaps[name] ?? 0.04;
    if (now - (lastPlayed.get(name) ?? -10) < gap) return false;
    lastPlayed.set(name, now);
    counts[name] = (counts[name] || 0) + 1;
    const v = volume;
    switch (name) {
      case "cannon":
        burst(0.65, 0.55 * v, 1500, 120);
        tone(135, 38, 0.38, 0.38 * v);
        break;
      case "splash":
        burst(0.38, 0.16 * v, 2200, 450, "bandpass");
        break;
      case "blocked":
        burst(0.8, 0.42 * v, 900, 160);
        tone(110, 48, 0.35, 0.18 * v);
        break;
      case "hit":
        burst(0.28, 0.32 * v, 2800, 500);
        tone(190, 85, 0.16, 0.16 * v, "triangle");
        burst(0.16, 0.15 * v, 1400, 700, "bandpass", 0.07);
        break;
      case "impact":
        burst(0.6, 0.48 * v, 1200, 100);
        tone(100, 35, 0.45, 0.4 * v, "triangle");
        break;
      case "launch":
        burst(0.25, 0.25 * v, 900, 3200, "bandpass");
        tone(210, 120, 0.12, 0.1 * v, "square");
        break;
      case "hook":
        tone(720, 680, 0.28, 0.13 * v, "triangle");
        tone(1130, 1090, 0.22, 0.08 * v);
        burst(0.12, 0.2 * v, 3000, 1200, "highpass");
        break;
      case "reel":
        tone(480 + Math.random() * 120, 350, 0.07, 0.08 * v, "square");
        burst(0.06, 0.10 * v, 3200, 1800, "bandpass");
        break;
      case "release":
        tone(320, 100, 0.22, 0.10 * v, "triangle");
        burst(0.2, 0.12 * v, 1800, 600, "bandpass");
        break;
      case "sink":
        burst(1.1, 0.3 * v, 700, 100);
        tone(95, 30, 0.9, 0.2 * v);
        break;
      case "bubble": {
        const f = 180 + Math.random() * 260;
        tone(f, f * 1.8, 0.1, 0.06 * v);
        break;
      }
      case "thunder":
        burst(2.7, 0.55 * v, 850, 70, "lowpass", 0.18, 0.06);
        burst(1.8, 0.25 * v, 300, 60, "lowpass", 0.65, 0.12);
        break;
      case "victory":
        [392, 494, 587, 784].forEach((f, i) => tone(f, f, 0.38, 0.13, "triangle", i * 0.14));
        break;
      case "defeat":
        [330, 277, 220, 165].forEach((f, i) => tone(f, f * 0.98, 0.45, 0.13, "triangle", i * 0.18));
        break;
      default:
        break;
    }
    return true;
  },
  status() {
    return { supported: Boolean(window.AudioContext || window.webkitAudioContext), state: ctx ? ctx.state : "locked", muted, masterGain: master ? master.gain.value : 0, active: active.size, counts: { ...counts } };
  },
};

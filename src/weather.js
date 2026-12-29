import * as THREE from "three";
import { audio } from "./audio.js";

export function createWeatherOverlay(scene, canvasEl) {
  const ctx = canvasEl.getContext("2d");

  // Extra global ambient light that spikes during storm lightning bolts
  const lightningAmbient = new THREE.AmbientLight(0x9ecbff, 0.0);
  scene.add(lightningAmbient);

  // Rain particle pool (normalized screen coordinates)
  const MAX_RAIN = 200;
  const drops = [];
  for (let i = 0; i < MAX_RAIN; i++) {
    drops.push({
      x: Math.random(),
      y: Math.random(),
      len: 14 + Math.random() * 16,
      spd: 0.95 + Math.random() * 0.55,
      alpha: 0.28 + Math.random() * 0.32,
    });
  }

  for (const d of drops) d.bucket = Math.min(3, Math.floor((d.alpha - 0.28) / 0.32 * 4));
  const rainPaths = [[], [], [], []];

  let lightningTimer = 4.5;
  let flashAlpha = 0.0;
  let activeBolt = null;

  function buildBolt(w, h) {
    const startX = w * (0.18 + Math.random() * 0.64);
    const pts = [{ x: startX, y: 0 }];
    let cx = startX;
    let cy = 0;
    const steps = 9;
    for (let i = 1; i <= steps; i++) {
      cx += (Math.random() - 0.5) * 65 - 12;
      cy = (h * 0.72 * i) / steps;
      pts.push({ x: cx, y: cy });
    }
    // Branch fork
    const bi = 3 + Math.floor(Math.random() * 3);
    const branch = [{ ...pts[bi] }];
    let bx = pts[bi].x;
    let by = pts[bi].y;
    for (let j = 0; j < 4; j++) {
      bx += (Math.random() < 0.5 ? -1 : 1) * (18 + Math.random() * 24);
      by += 26 + Math.random() * 24;
      branch.push({ x: bx, y: by });
    }
    return { pts, branch };
  }

  function triggerLightning() {
    audio.play("thunder");
    flashAlpha = 1.0;
    activeBolt = buildBolt(canvasEl.width || 960, canvasEl.height || 720);
  }

  function resize(w, h) {
    canvasEl.width = w;
    canvasEl.height = h;
  }

  function update(dt, weather) {
    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);

    // Rain streaks (slanted toward bottom-left per art-spec 4.4)
    const count = Math.min(MAX_RAIN, weather.rainCount || 0);
    if (count > 0) {
      ctx.lineWidth = weather.id === "storm" ? 1.5 : 1.1;
      for (const path of rainPaths) path.length = 0;
      for (let i = 0; i < count; i++) {
        const d = drops[i];
        d.x -= dt * d.spd * 0.24;
        d.y += dt * d.spd * 1.15;
        if (d.y > 1.05) { d.y -= 1.1; d.x = Math.random(); }
        if (d.x < -0.05) d.x += 1.1;
        rainPaths[d.bucket].push(d);
      }
      // Batch streaks with similar opacity into four canvas strokes.
      for (let bucket = 0; bucket < rainPaths.length; bucket++) {
        const alpha = 0.28 + (bucket + 0.5) * 0.32 / rainPaths.length;
        ctx.strokeStyle = "rgba(175, 220, 245, " + (alpha * (weather.id === "storm" ? 1.2 : 0.9)).toFixed(2) + ")";
        ctx.beginPath();
        for (const d of rainPaths[bucket]) {
          const px = d.x * w, py = d.y * h;
          ctx.moveTo(px, py);
          ctx.lineTo(px - d.len * 0.26, py + d.len);
        }
        ctx.stroke();
      }
    }

    // Storm lightning timer & flash decay
    if (weather.id === "storm") {
      lightningTimer -= dt;
      if (lightningTimer <= 0) {
        triggerLightning();
        lightningTimer = 4.0 + Math.random() * 5.0;
      }
    } else {
      flashAlpha = 0;
      activeBolt = null;
    }

    if (flashAlpha > 0.01) {
      flashAlpha = Math.max(0, flashAlpha - dt * 3.2);
      // Global 3D scene fill light spike
      lightningAmbient.intensity = flashAlpha * 2.2;

      // Fullscreen blue-white wash (art-spec 4.4)
      ctx.fillStyle = `rgba(150, 200, 255, ${(flashAlpha * 0.16).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);

      // Draw forked lightning bolt
      if (activeBolt && flashAlpha > 0.35) {
        const drawPath = (pts, width, alpha) => {
          ctx.strokeStyle = `rgba(220, 242, 255, ${alpha.toFixed(2)})`;
          ctx.lineWidth = width;
          ctx.beginPath();
          pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          ctx.stroke();
        };
        drawPath(activeBolt.pts, 5, flashAlpha * 0.45);
        drawPath(activeBolt.pts, 2, flashAlpha);
        drawPath(activeBolt.branch, 2, flashAlpha * 0.8);
      }
    } else {
      lightningAmbient.intensity = 0.0;
    }
  }

  return {
    resize,
    update,
    triggerLightning,
    get flashAlpha() { return flashAlpha; },
  };
}

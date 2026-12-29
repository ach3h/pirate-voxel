import * as THREE from "three";

export function createEnemyIndicators(camera) {
  const layer = document.createElement("div");
  layer.id = "enemy-indicators";
  layer.setAttribute("aria-label", "屏幕外敌船方向");
  document.body.appendChild(layer);
  const items = new Map();
  const target = new THREE.Vector3();
  const origin = new THREE.Vector3();

  return {
    layer,
    update(enemies, player, enabled) {
      const active = new Set();
      const w = window.innerWidth, h = window.innerHeight;
      if (enabled) {
        origin.set(player.x, player.group.position.y + 2, player.z).project(camera);
        const left = Math.min(32, w * .1), right = w - left;
        const top = Math.min(100, h * .2);
        const bottom = h - Math.min(document.body.classList.contains("touch-playing") ? 190 : 95, h * .25);
        const cx = (left + right) / 2, cy = (top + bottom) / 2;
        const placed = [];
        const hudRects = [];
        let hudRectsLoaded = false;
        for (const enemy of enemies) {
          if (!enemy.group.visible || enemy.dead || enemy.sinking) continue;
          target.set(enemy.x, enemy.group.position.y + 2, enemy.z);
          const behind = target.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0;
          target.project(camera);
          if (behind) { target.x = -target.x; target.y = -target.y; }
          if (!behind && Math.abs(target.x) <= 1 && Math.abs(target.y) <= 1) continue;

          let dx = (target.x - origin.x) * w * .5;
          let dy = (-target.y + origin.y) * h * .5;
          if (behind) {
            dx = (enemy.x - player.x);
            dy = (enemy.z - player.z);
          }
          const len = Math.hypot(dx, dy);
          if (len < .001) { dx = 0; dy = -1; }
          else { dx /= len; dy /= len; }

          const sx = THREE.MathUtils.clamp((origin.x * .5 + .5) * w, left, right);
          const sy = THREE.MathUtils.clamp((-.5 * origin.y + .5) * h, top, bottom);
          const tx = dx > .00001 ? (right - sx) / dx : dx < -.00001 ? (left - sx) / dx : Infinity;
          const ty = dy > .00001 ? (bottom - sy) / dy : dy < -.00001 ? (top - sy) / dy : Infinity;
          const t = Math.max(0, Math.min(tx, ty));
          let x = sx + dx * t, y = sy + dy * t;

          // Offset overlapping markers along the same edge.
          for (let tries = 0; tries < 8 && placed.some(p => Math.hypot(p.x-x,p.y-y)<43); tries++) {
            if (Math.abs(t-tx)<.01) {
              const step = (tries % 2 === 0 ? 1 : -1) * 46 * (Math.floor(tries/2)+1);
              y = THREE.MathUtils.clamp(sy + dy*t + step, top, bottom);
            } else {
              const step = (tries % 2 === 0 ? 1 : -1) * 46 * (Math.floor(tries/2)+1);
              x = THREE.MathUtils.clamp(sx + dx*t + step, left, right);
            }
          }
          if (!hudRectsLoaded) {
            hudRectsLoaded = true;
            for (const id of ["play-hud", "top-hud", "utility-bar"]) {
              const hud = document.getElementById(id);
              if (hud) {
                const r = hud.getBoundingClientRect();
                if (r.width && r.height) hudRects.push(r);
              }
            }
          }
          for (const r of hudRects) {
            if (x + 24 > r.left && x - 24 < r.right && y + 40 > r.top && y - 24 < r.bottom) {
              if (r.top + r.height / 2 > h / 2) y = Math.max(top, r.top - 44);
              else y = Math.min(bottom, r.bottom + 28);
            }
          }
          placed.push({x,y});

          let item = items.get(enemy);
          if (!item) {
            const el = document.createElement("div");
            el.className = "enemy-indicator";
            const arrow = document.createElement("span");
            arrow.className = "enemy-indicator-arrow";
            const label = document.createElement("span");
            label.className = "enemy-indicator-distance";
            el.append(arrow,label);
            layer.appendChild(el);
            item={el,arrow,label};
            items.set(enemy,item);
          }
          active.add(enemy);
          item.el.style.left=x.toFixed(1)+"px";
          item.el.style.top=y.toFixed(1)+"px";
          item.arrow.style.transform="rotate("+(Math.atan2(dy,dx)*180/Math.PI).toFixed(1)+"deg)";
          const distance=String(Math.round(Math.hypot(enemy.x-player.x,enemy.z-player.z)));
          if(item.label.textContent!==distance) item.label.textContent=distance;
          item.el.title=enemy.name+" · "+distance+"u";
        }
      }
      for(const [enemy,item] of items) {
        if(!active.has(enemy)){item.el.remove();items.delete(enemy);}
      }
    }
  };
}

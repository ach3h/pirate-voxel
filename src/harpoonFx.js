import * as THREE from "three";

// Only the hit and dragging sprite sheets are used in 3D. Chain links remain voxels.
export function createHarpoonEffects(scene) {
  const loader = new THREE.TextureLoader();
  const defs = {
    hit: { url: "./assets/harpoon/fx_harpoon_hit.png", frames: 5, fps: 14, aspect: 1, size: 4.2 },
    drag: { url: "./assets/harpoon/fx_harpoon_pull_splash.png", frames: 6, fps: 12, aspect: 32 / 24, size: 3.0 },
  };
  const pool = [];
  const stats = { hit: 0, drag: 0 };
  let loaded = false;

  const ready = Promise.all(Object.values(defs).map(async (def) => {
    def.texture = await loader.loadAsync(def.url);
    def.texture.magFilter = THREE.NearestFilter;
    def.texture.minFilter = THREE.NearestFilter;
    def.texture.generateMipmaps = false;
    def.texture.colorSpace = THREE.SRGBColorSpace;
  })).then(() => {
    for (const [kind, count] of [["hit", 4], ["drag", 12]]) {
      const def = defs[kind];
      for (let i = 0; i < count; i++) {
        const tex = def.texture.clone();
        tex.repeat.set(1 / def.frames, 1);
        tex.needsUpdate = true;
        const material = new THREE.SpriteMaterial({
          map: tex, transparent: true, depthWrite: false, alphaTest: 0.08,
          // Keep the short-lived effect readable at the hull contact point.
          depthTest: false,
        });
        const sprite = new THREE.Sprite(material);
        sprite.visible = false;
        sprite.renderOrder = 8;
        sprite.scale.set(def.size * def.aspect, def.size, 1);
        scene.add(sprite);
        pool.push({ kind, sprite, tex, def, age: 0, active: false });
      }
    }
    loaded = true;
    return true;
  });

  function spawn(kind, x, y, z) {
    if (!loaded) return;
    let item = pool.find((p) => p.kind === kind && !p.active);
    if (!item) item = pool.filter((p) => p.kind === kind).sort((a, b) => b.age - a.age)[0];
    item.active = true;
    item.age = 0;
    item.tex.offset.x = 0;
    item.sprite.position.set(x, y, z);
    item.sprite.material.opacity = 1;
    item.sprite.visible = true;
    stats[kind]++;
  }

  function update(dt) {
    for (const p of pool) {
      if (!p.active) continue;
      p.age += dt;
      const frame = Math.floor(p.age * p.def.fps);
      if (frame >= p.def.frames) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      p.tex.offset.x = frame / p.def.frames;
      p.sprite.material.opacity = 1 - 0.35 * frame / p.def.frames;
    }
  }

  function clear(kind = null) {
    for (const p of pool) {
      if (!kind || p.kind === kind) {
        p.active = false;
        p.sprite.visible = false;
      }
    }
  }

  return {
    ready, pool, stats, spawn, update, clear,
    get loaded() { return loaded; },
  };
}

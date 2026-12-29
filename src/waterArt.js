import * as THREE from "three";

function dummyTexture() {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}
const dummy = dummyTexture();
const loader = new THREE.TextureLoader();
const cache = new Map();

export function createWaterUniforms() {
  return {
    uWaterLut: { value: dummy },
    uCaustics: { value: dummy },
    uWaterLutEnabled: { value: 0 },
    uCausticsEnabled: { value: 0 },
    uFoam: { value: new THREE.Color(0xf2feff) },
    uFoamMid: { value: new THREE.Color(0xc8f4f4) },
    uFoamEdge: { value: new THREE.Color(0x94e6ea) },
    uCausticTint: { value: new THREE.Color(0xbff6f2) },
  };
}

async function fetchJson(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error("HTTP " + r.status + ": " + url);
  return r.json();
}

function loadWeather(id) {
  if (!cache.has(id)) {
    cache.set(id, (async () => {
      const [lut, caustics, meta] = await Promise.allSettled([
        loader.loadAsync("./assets/sea3d/water_lut_" + id + ".png"),
        loader.loadAsync("./assets/sea3d/caustics_" + id + ".png"),
        fetchJson("./assets/sea3d/water_lut_" + id + ".json"),
      ]);
      const result = { lut: null, caustics: null, meta: null };
      if (lut.status === "fulfilled") {
        result.lut = lut.value;
        result.lut.wrapS = result.lut.wrapT = THREE.ClampToEdgeWrapping;
        result.lut.minFilter = result.lut.magFilter = THREE.LinearFilter;
        result.lut.generateMipmaps = false;
      }
      if (caustics.status === "fulfilled") {
        result.caustics = caustics.value;
        result.caustics.wrapS = result.caustics.wrapT = THREE.RepeatWrapping;
        result.caustics.minFilter = THREE.LinearMipmapLinearFilter;
        result.caustics.magFilter = THREE.LinearFilter;
      }
      if (meta.status === "fulfilled") result.meta = meta.value;
      return result;
    })());
  }
  return cache.get(id);
}

function srgb(color, hex) {
  // These shaders output the same direct color values as the rest of the scene.
  return color.setHex(parseInt(hex.replace("#", ""), 16), THREE.NoColorSpace);
}

export function createWaterArt(sea, seabed) {
  const water = createWaterUniforms();
  Object.assign(sea.uniforms, water);
  Object.assign(seabed.uniforms, water);
  let current = "sunny";

  function setWeather(id) {
    current = id;
    return loadWeather(id).then((a) => {
      if (current !== id) return a;
      water.uWaterLut.value = a.lut || dummy;
      water.uWaterLutEnabled.value = a.lut ? 1 : 0;
      water.uCaustics.value = a.caustics || dummy;
      water.uCausticsEnabled.value = a.caustics ? 1 : 0;
      const m = a.meta;
      srgb(water.uFoam.value, m?.foam?.foam || "#f2feff");
      srgb(water.uFoamMid.value, m?.foam?.foam_mid || "#c8f4f4");
      srgb(water.uFoamEdge.value, m?.foam?.foam_edge || "#94e6ea");
      srgb(water.uCausticTint.value, m?.caustic_tint || "#bff6f2");
      return a;
    });
  }

  const ready = Promise.all(["sunny", "rain", "storm"].map(loadWeather)).then(async (all) => {
    await setWeather(current);
    return all;
  });

  return {
    setWeather,
    ready,
    async status() {
      const all = await ready;
      return Object.fromEntries(["sunny", "rain", "storm"].map((id, i) => [id, {
        lut: Boolean(all[i].lut), caustics: Boolean(all[i].caustics), metadata: Boolean(all[i].meta),
      }]));
    },
  };
}

export const WATER_UNIFORM_GLSL = `
uniform sampler2D uWaterLut;
uniform sampler2D uCaustics;
uniform float uWaterLutEnabled;
uniform float uCausticsEnabled;
uniform vec3 uFoam;
uniform vec3 uFoamMid;
uniform vec3 uFoamEdge;
uniform vec3 uCausticTint;
`;

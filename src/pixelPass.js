import * as THREE from "three";

export function createPixelPipeline(renderer, initialScale = 3) {
  let pixelScale = initialScale;
  let quantizeLevels = 0;

  const rt = new THREE.WebGLRenderTarget(320, 240, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    generateMipmaps: false,
  });
  rt.texture.minFilter = THREE.NearestFilter;
  rt.texture.magFilter = THREE.NearestFilter;
  rt.texture.generateMipmaps = false;

  const postScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const uniforms = {
    tDiffuse: { value: rt.texture },
    uQuantize: { value: quantizeLevels },
    uLowResSize: { value: new THREE.Vector2(320, 240) },
  };

  const postMat = new THREE.ShaderMaterial({
    uniforms,
    depthTest: false,
    depthWrite: false,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform float uQuantize;
      uniform vec2 uLowResSize;
      varying vec2 vUv;

      void main() {
        vec2 texel = (floor(vUv * uLowResSize) + 0.5) / uLowResSize;
        vec4 col = texture2D(tDiffuse, texel);
        if (uQuantize > 1.0) {
          col.rgb = floor(col.rgb * uQuantize + 0.5) / uQuantize;
        }
        gl_FragColor = vec4(col.rgb, 1.0);
      }
    `,
  });

  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat);
  postScene.add(quad);

  function resize(width, height) {
    const lowW = Math.max(1, Math.round(width / pixelScale));
    const lowH = Math.max(1, Math.round(height / pixelScale));
    rt.setSize(lowW, lowH);
    uniforms.uLowResSize.value.set(lowW, lowH);
    return { lowW, lowH };
  }

  function setPixelScale(scale, width, height) {
    pixelScale = scale;
    return resize(width, height);
  }

  function setQuantize(levels) {
    quantizeLevels = levels;
    uniforms.uQuantize.value = levels;
  }

  const beforeRender = [];
  function render(scene, camera) {
    camera.updateMatrixWorld();
    for (const fn of beforeRender) fn(camera);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(postScene, postCam);
  }

  return {
    rt,
    beforeRender,
    resize,
    setPixelScale,
    setQuantize,
    render,
    get pixelScale() { return pixelScale; },
    get lowResSize() { return { w: uniforms.uLowResSize.value.x, h: uniforms.uLowResSize.value.y }; },
  };
}

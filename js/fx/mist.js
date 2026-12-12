// Layered drifting mist hugging the river. Large planes follow the camera while the noise is
// sampled in world space (period 128 m divides the 512 m re-base step, so it never jumps).
import * as THREE from 'three';
import { G } from '../world/atmosphere.js';
import { LAYER_WATER } from '../world/water.js';

const HEIGHTS = [0.7, 1.9, 3.6];

export class Mist {
  constructor(noiseTex) {
    this.group = new THREE.Group();
    this.uniforms = {
      uTime: G.uTime, uNoise: { value: noiseTex }, uColor: { value: new THREE.Color('#ffffff') },
      uSunFogColor: G.uSunFogColor, uSunDir: G.uSunDir, uDensity: { value: 0.4 },
    };
    this.meshes = HEIGHTS.map((h, i) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...this.uniforms, uLayer: { value: i }, uDensity: this.uniforms.uDensity },
        vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D uNoise; uniform vec3 uColor, uSunFogColor, uSunDir;
          uniform float uTime, uDensity, uLayer;
          varying vec3 vW;
          void main() {
            vec2 p = vW.xz / 128.0 + vec2(uLayer * 0.37, uLayer * 0.21);
            float n = texture2D(uNoise, p + vec2(uTime * 0.0035, -uTime * 0.008)).r;
            float n2 = texture2D(uNoise, p * 3.0 + vec2(-uTime * 0.006, uTime * 0.004)).g;
            float m = smoothstep(0.38, 0.86, n * 0.68 + n2 * 0.42);
            vec3 d = vW - cameraPosition;
            float dist = length(d);
            vec3 vd = d / max(dist, 1e-3);
            float nearF = smoothstep(6.0, 42.0, dist);
            float farF = 1.0 - smoothstep(170.0, 290.0, dist);
            float edge = mix(0.35, 1.0, smoothstep(0.02, 0.3, abs(vd.y)));
            float topDown = mix(1.0, 0.35, smoothstep(0.35, 0.95, abs(vd.y)));
            float a = m * uDensity * nearF * farF * edge * topDown * (1.0 - uLayer * 0.22);
            vec3 col = mix(uColor, uSunFogColor, pow(max(dot(vd, uSunDir), 0.0), 4.0) * 0.8);
            gl_FragColor = vec4(col, a);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(640, 640).rotateX(-Math.PI / 2), mat);
      m.position.y = h;
      m.renderOrder = 10 + i;
      m.frustumCulled = false;
      m.layers.set(LAYER_WATER);
      this.group.add(m);
      return m;
    });
  }

  setLevel(layers) { this.meshes.forEach((m, i) => { m.visible = i < layers; }); }

  setPalette(t) {
    this.uniforms.uColor.value.set(t.mistColor);
    this.uniforms.uDensity.value = t.mistDensity;
  }

  update(camera) {
    const x = Math.round(camera.position.x / 8) * 8, z = Math.round(camera.position.z / 8) * 8;
    this.group.position.set(x, 0, z);
  }
}

// Shared atmosphere: global uniforms, material patching (wind + height fog + sun haze),
// sky dome with drifting procedural clouds, aerial-perspective mountain rings and lights.
import * as THREE from 'three';
import { TIMES } from '../config.js';
import { mulberry32 } from '../utils/math.js';

export const G = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector2(0.8, 0.35) },
  uGust: { value: 0.3 },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uSunFogColor: { value: new THREE.Color(1, 1, 1) },
  uFogColor: { value: new THREE.Color(1, 1, 1) },
  uFogDensity: { value: 0.005 },
  uMist: { value: new THREE.Vector3(0.4, 0.3, 0.02) },
};

/** GLSL used by every shader to apply distance fog + low valley mist + sun-tinted haze. */
export const ATMO_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunFogColor;
uniform vec3 uMist;
vec3 applyAtmo(vec3 col, vec3 wp, vec3 fogCol, float density) {
  vec3 d = wp - cameraPosition;
  float dist = length(d);
  vec3 dir = d / max(dist, 1e-3);
  float f = 1.0 - exp(-density * density * dist * dist);
  float hm = uMist.x * exp(-max(wp.y, 0.0) * uMist.y) * (1.0 - exp(-dist * uMist.z));
  f = clamp(f + hm * (1.0 - f), 0.0, 1.0);
  float sa = pow(max(dot(dir, uSunDir), 0.0), 6.0);
  return mix(col, mix(fogCol, uSunFogColor, sa), f);
}
`;

/**
 * Inject wind sway and the atmosphere into a built-in material.
 * opts.wind: sway amplitude (needs aWind attribute), opts.flutter: leaf flutter, opts.softNormals: keep
 * authored normals on double-sided cards.
 */
export function patchMaterial(mat, opts = {}) {
  const wind = opts.wind || 0;
  const flutter = opts.flutter || 0;
  const soft = !!opts.softNormals;
  const translucency = opts.translucency || 0;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      uTime: G.uTime, uWind: G.uWind, uGust: G.uGust, uSunDir: G.uSunDir,
      uSunFogColor: G.uSunFogColor, uMist: G.uMist, uSunColor: G.uSunColor,
    });
    let vs = sh.vertexShader;
    vs = vs.replace('#include <common>', `#include <common>
      uniform float uTime; uniform vec2 uWind; uniform float uGust;
      varying vec3 vAtmoWorld;
      ${wind ? 'attribute float aWind;' : ''}`);
    if (wind) {
      vs = vs.replace('#include <begin_vertex>', `#include <begin_vertex>
      {
        vec3 ip = vec3(0.0); mat3 im = mat3(1.0);
        #ifdef USE_INSTANCING
          ip = instanceMatrix[3].xyz; im = mat3(instanceMatrix);
        #endif
        float ph = dot(ip, vec3(0.37, 0.0, 0.23));
        float sway = sin(uTime * 1.25 + ph) * 0.55 + sin(uTime * 0.63 + ph * 0.5) * 0.45;
        float amp = aWind * ${wind.toFixed(3)} * (0.35 + uGust);
        vec3 wv = vec3(uWind.x, 0.0, uWind.y) * amp * (0.55 + 0.45 * sway);
        ${flutter ? `wv += vec3(sin(uTime * 5.3 + position.x * 3.1 + ph), sin(uTime * 4.1 + position.y * 2.7), cos(uTime * 5.9 + position.z * 3.3 + ph)) * ${flutter.toFixed(3)} * aWind * (0.5 + uGust);` : ''}
        float s2 = max(dot(im[0], im[0]), 1e-4);
        transformed += (transpose(im) * wv) / s2;
      }`);
    }
    vs = vs.replace('#include <fog_vertex>', `#include <fog_vertex>
      {
        vec4 aWP = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          aWP = instanceMatrix * aWP;
        #endif
        vAtmoWorld = (modelMatrix * aWP).xyz;
      }`);
    sh.vertexShader = vs;

    let fs = sh.fragmentShader;
    fs = fs.replace('#include <common>', `#include <common>
      varying vec3 vAtmoWorld;
      uniform vec3 uSunColor;
      ${ATMO_GLSL}`);
    if (soft) {
      fs = fs.replace('#include <normal_fragment_begin>', `
        float faceDirection = gl_FrontFacing ? 1.0 : -1.0;
        vec3 normal = normalize(vNormal);
        vec3 nonPerturbedNormal = normal;`);
    }
    if (translucency) {
      fs = fs.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        {
          vec3 vdir = normalize(vAtmoWorld - cameraPosition);
          float back = pow(max(dot(vdir, uSunDir), 0.0), 3.0);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunColor * (0.06 + back * 0.45) * ${translucency.toFixed(3)};
        }`);
    }
    fs = fs.replace('#include <fog_fragment>', `#ifdef USE_FOG
        gl_FragColor.rgb = applyAtmo(gl_FragColor.rgb, vAtmoWorld, fogColor, fogDensity);
      #endif`);
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `atmo|${wind}|${flutter}|${soft}|${translucency}`;
  return mat;
}

/** Depth material for alpha-tested, wind-swayed shadow casters. */
export function makeWindDepthMaterial(map, wind, alphaTest = 0.4) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTime: G.uTime, uWind: G.uWind, uGust: G.uGust });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime; uniform vec2 uWind; uniform float uGust; attribute float aWind;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
      {
        vec3 ip = vec3(0.0); mat3 im = mat3(1.0);
        #ifdef USE_INSTANCING
          ip = instanceMatrix[3].xyz; im = mat3(instanceMatrix);
        #endif
        float ph = dot(ip, vec3(0.37, 0.0, 0.23));
        float sway = sin(uTime * 1.25 + ph) * 0.55 + sin(uTime * 0.63 + ph * 0.5) * 0.45;
        float amp = aWind * ${wind.toFixed(3)} * (0.35 + uGust);
        vec3 wv = vec3(uWind.x, 0.0, uWind.y) * amp * (0.55 + 0.45 * sway);
        float s2 = max(dot(im[0], im[0]), 1e-4);
        transformed += (transpose(im) * wv) / s2;
      }`);
  };
  m.customProgramCacheKey = () => `winddepth|${wind}`;
  return m;
}

// ---------------------------------------------------------------------------------------------
const SKY_FRAG = /* glsl */ `
uniform vec3 uZenith, uHorizon, uGround, uSunColor, uSunDir, uCloudColor, uCloudShade;
uniform float uTime, uCloudCover;
varying vec3 vDir;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < CLOUD_OCTAVES; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.2); a *= 0.5; }
  return s;
}
void main() {
  vec3 d = normalize(vDir);
  float y = d.y;
  vec3 col = mix(uHorizon, uZenith, pow(clamp(y, 0.0, 1.0), 0.5));
  col = mix(col, uGround, smoothstep(0.0, -0.2, y));
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSunColor * (pow(sd, 8.0) * 0.22 + pow(sd, 90.0) * 0.55);
  col += uSunColor * smoothstep(0.99955, 0.9998, sd) * 6.0;
  if (y > 0.0) {
    vec2 uv = d.xz / (y + 0.12) * 0.55 + vec2(uTime * 0.0045, uTime * 0.0016);
    float n = fbm(uv);
    float c = smoothstep(1.0 - uCloudCover, 1.0 - uCloudCover + 0.32, n);
    float n2 = fbm(uv + uSunDir.xz * 0.06);
    float lit = clamp((n - n2) * 4.0 + 0.55, 0.0, 1.0);
    vec3 cc = mix(uCloudShade, uCloudColor, lit) + uSunColor * pow(sd, 5.0) * 0.35;
    c *= smoothstep(0.0, 0.2, y);
    col = mix(col, cc, c * 0.92);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Sky {
  constructor(quality) {
    this.uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: G.uFogColor, uGround: { value: new THREE.Color() },
      uSunColor: G.uSunColor, uSunDir: G.uSunDir, uCloudColor: { value: new THREE.Color() },
      uCloudShade: { value: new THREE.Color() }, uTime: G.uTime, uCloudCover: { value: 0.45 },
    };
    this.material = this.makeMaterial(quality);
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(2600, 48, 24), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
  }

  makeMaterial(quality) {
    return new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: SKY_FRAG,
      defines: { CLOUD_OCTAVES: quality === 'low' ? 3 : 5 },
      side: THREE.BackSide, depthWrite: false, fog: false,
    });
  }

  setQuality(quality) {
    const old = this.material;
    this.material = this.makeMaterial(quality);
    this.mesh.material = this.material;
    old.dispose();
  }

  update(camera) { this.mesh.position.copy(camera.position); }
}

// ---------------------------------------------------------------------------------------------
export class Mountains {
  constructor() {
    this.group = new THREE.Group();
    this.layers = [];
    const radii = [1450, 1800, 2200];
    const rand = mulberry32(77);
    radii.forEach((R, li) => {
      const seg = 220, rows = 6;
      const amps = [], phases = [];
      for (let k = 1; k <= 14; k++) { amps.push((1 / Math.pow(k, 0.85)) * (0.6 + rand() * 0.8)); phases.push(rand() * 6.283); }
      const heightAt = (a) => {
        let s = 0;
        for (let k = 1; k <= 14; k++) s += amps[k - 1] * Math.sin(k * a * (li + 2) * 0.5 + phases[k - 1]);
        const ridge = 1 - Math.abs(Math.sin(a * (5 + li * 3) + phases[2]) * 0.35);
        return Math.max(0.1, (0.55 + s * 0.28) * ridge);
      };
      const pos = [], hAttr = [], idx = [];
      const peak = [150, 260, 380][li];
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        const H = heightAt(a) * peak;
        for (let r = 0; r <= rows; r++) {
          const t = r / rows;
          const y = -60 + (H + 60) * Math.pow(t, 0.85);
          const rad = R - t * R * 0.12;
          pos.push(Math.cos(a) * rad, y, Math.sin(a) * rad);
          hAttr.push(t * (H / peak));
        }
      }
      for (let i = 0; i < seg; i++) {
        for (let r = 0; r < rows; r++) {
          const a = i * (rows + 1) + r, b = a + rows + 1;
          idx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aH', new THREE.Float32BufferAttribute(hAttr, 1));
      g.setIndex(idx);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color() }, uHaze: G.uFogColor, uSunFog: G.uSunFogColor, uSunDir: G.uSunDir,
          uHazeAmount: { value: 0.25 + li * 0.2 }, uSnow: { value: li === 2 ? 1 : 0 },
        },
        vertexShader: `attribute float aH; varying float vH; varying vec3 vW;
          void main(){ vH = aH; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `uniform vec3 uColor, uHaze, uSunFog, uSunDir; uniform float uHazeAmount, uSnow;
          varying float vH; varying vec3 vW;
          void main(){
            vec3 c = uColor;
            c = mix(c, vec3(0.93,0.94,0.97), uSnow * smoothstep(0.78, 0.92, vH) * 0.75);
            float haze = clamp(uHazeAmount + (1.0 - vH) * 0.55, 0.0, 1.0);
            vec3 dir = normalize(vW - cameraPosition);
            vec3 hz = mix(uHaze, uSunFog, pow(max(dot(dir, uSunDir), 0.0), 6.0));
            gl_FragColor = vec4(mix(c, hz, haze), 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        fog: false,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -9;
      mesh.rotation.y = rand() * 6.28;
      this.group.add(mesh);
      this.layers.push(mat);
    });
  }

  setColors(cols) { this.layers.forEach((m, i) => m.uniforms.uColor.value.set(cols[i])); }

  update(camera) { this.group.position.set(camera.position.x, 0, camera.position.z); }
}

// ---------------------------------------------------------------------------------------------
export class Lighting {
  constructor(scene) {
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = -48; sc.right = 48; sc.top = 48; sc.bottom = -48; sc.near = 1; sc.far = 260;
    sc.layers.enable(1); // objects hidden from the reflection pass still cast shadows
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x445533, 1);
    scene.add(this.sun, this.sun.target, this.hemi);
    this._lv = new THREE.Vector3();
    this._q = new THREE.Quaternion();
    this._qi = new THREE.Quaternion();
  }

  setShadowMapSize(size) {
    if (this.sun.shadow.mapSize.x === size) return;
    this.sun.shadow.mapSize.set(size, size);
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
  }

  /** Keep the shadow box around the focus point, snapped to texels to avoid shimmering. */
  update(focus) {
    const dir = G.uSunDir.value;
    const m = new THREE.Matrix4().lookAt(new THREE.Vector3(), dir.clone().negate(), new THREE.Vector3(0, 1, 0));
    this._q.setFromRotationMatrix(m);
    this._qi.copy(this._q).invert();
    const texel = (this.sun.shadow.camera.right - this.sun.shadow.camera.left) / this.sun.shadow.mapSize.x;
    this._lv.copy(focus).applyQuaternion(this._qi);
    this._lv.x = Math.round(this._lv.x / texel) * texel;
    this._lv.y = Math.round(this._lv.y / texel) * texel;
    this._lv.applyQuaternion(this._q);
    this.sun.target.position.copy(this._lv);
    this.sun.position.copy(this._lv).addScaledVector(dir, 140);
    this.sun.target.updateMatrixWorld();
  }
}

export function sunDirection(elevationDeg, azimuthDeg) {
  const e = THREE.MathUtils.degToRad(elevationDeg), a = THREE.MathUtils.degToRad(azimuthDeg);
  // azimuth 0 = straight down the river (-Z), negative = to the left
  return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).normalize();
}

/** Apply a time-of-day palette to all shared uniforms, lights, fog, sky and mountains. */
export function applyTimeOfDay(key, { scene, renderer, sky, mountains, lighting }) {
  const t = TIMES[key] || TIMES.afternoon;
  G.uSunDir.value.copy(sunDirection(t.sunElevation, t.sunAzimuth));
  G.uSunColor.value.set(t.sunColor);
  G.uSunFogColor.value.set(t.sunFog);
  G.uFogColor.value.set(t.fog);
  G.uFogDensity.value = t.fogDensity;
  G.uMist.value.set(t.mist[0], t.mist[1], t.mist[2]);
  scene.fog.color.set(t.fog);
  scene.fog.density = t.fogDensity;
  sky.uniforms.uZenith.value.set(t.zenith);
  sky.uniforms.uGround.value.set(t.ground);
  sky.uniforms.uCloudColor.value.set(t.cloudColor);
  sky.uniforms.uCloudShade.value.set(t.cloudShade);
  sky.uniforms.uCloudCover.value = t.cloudCover;
  mountains.setColors(t.mountains);
  lighting.sun.color.set(t.sunColor);
  lighting.sun.intensity = t.sunIntensity;
  lighting.hemi.color.set(t.hemiSky);
  lighting.hemi.groundColor.set(t.hemiGround);
  lighting.hemi.intensity = t.hemiIntensity;
  renderer.toneMappingExposure = t.exposure;
  scene.environmentIntensity = t.envIntensity;
  return t;
}

/** Bake a small environment map from the sky (for PBR reflections on wood, lacquer, stone). */
export function bakeEnvironment(renderer, sky, scene) {
  const envScene = new THREE.Scene();
  const s = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), sky.material);
  envScene.add(s);
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(40, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: new THREE.Color('#4b5a38') }),
  );
  ground.position.y = -4;
  envScene.add(ground);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(envScene, 0.03, 0.1, 200);
  pm.dispose();
  ground.geometry.dispose(); ground.material.dispose(); s.geometry.dispose();
  if (scene.environment) scene.environment.dispose();
  scene.environment = rt.texture;
}

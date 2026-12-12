// River surface: analytic waves (periods divide 512 m so origin re-basing is seamless),
// scrolling normal maps, planar reflection, fresnel, sun glints, depth tint, shore foam,
// boat wake and expanding ripples from the boatman's pole.
import * as THREE from 'three';
import { G, ATMO_GLSL } from './atmosphere.js';

export const LAYER_NO_REFLECT = 1; // grass, petals: visible, not reflected
export const LAYER_WATER = 2;      // water, mist: never in the reflection pass

const MAX_RIPPLES = 6;

/**
 * Tile of fallen cherry petals (seamless). Channels are data, not colour:
 * r = shading, g = random id per petal (to thin the carpet), b = pink amount, a = coverage.
 */
function makePetalTexture() {
  const N = 512;   // one tile covers 6.4 m (and 5.12 m rotated): periods divide 512 m
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const ctx = cv.getContext('2d');
  let seed = 77;
  const rng = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  for (let i = 0; i < 1700; i++) {
    const x = rng() * N, y = rng() * N, ang = rng() * Math.PI * 2;
    const L = 5 + rng() * 6, W = L * (0.55 + rng() * 0.2);
    ctx.fillStyle = `rgb(${Math.round(150 + rng() * 105)},${Math.round(rng() * 255)},${Math.round(rng() * 255)})`;
    for (const ox of [-N, 0, N]) {
      for (const oy of [-N, 0, N]) {
        const px = x + ox, py = y + oy;
        if (px < -12 || px > N + 12 || py < -12 || py > N + 12) continue;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.beginPath();          // rounded petal with the notch of a sakura petal
        ctx.moveTo(-L * 0.5, 0);
        ctx.quadraticCurveTo(-L * 0.1, -W * 0.62, L * 0.5, -W * 0.28);
        ctx.lineTo(L * 0.36, 0);
        ctx.lineTo(L * 0.5, W * 0.28);
        ctx.quadraticCurveTo(-L * 0.1, W * 0.62, -L * 0.5, 0);
        ctx.fill();
        ctx.restore();
      }
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

const WAVES_GLSL = /* glsl */ `
const float TAU = 6.28318530718;
float addWave(vec2 p, vec2 mn, float amp, inout vec2 grad, float t) {
  vec2 k = TAU * mn / 512.0;
  float w = sqrt(9.81 * length(k));
  float ph = dot(k, p) - w * t;
  grad += amp * cos(ph) * k;
  return amp * sin(ph);
}
float waves(vec2 p, float t, float amp, out vec2 grad) {
  grad = vec2(0.0);
  float h = 0.0;
  h += addWave(p, vec2(37.0, -61.0), 0.034 * amp, grad, t);
  h += addWave(p, vec2(-52.0, -44.0), 0.024 * amp, grad, t);
  h += addWave(p, vec2(89.0, -23.0), 0.014 * amp, grad, t);
  h += addWave(p, vec2(-17.0, -103.0), 0.011 * amp, grad, t);
  return h;
}
`;

const VERT = /* glsl */ `
attribute float aDepth;
uniform float uTime;
uniform float uWaveAmp;
uniform mat4 uReflMatrix;
varying vec3 vWorld;
varying float vDepth;
varying vec4 vReflCoord;
${WAVES_GLSL}
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vReflCoord = uReflMatrix * vec4(wp.xyz, 1.0);
  vec2 g;
  float damp = smoothstep(0.0, 0.8, aDepth);
  wp.y += waves(wp.xz, uTime, uWaveAmp, g) * damp;
  vWorld = wp.xyz;
  vDepth = aDepth;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */ `
uniform sampler2D uNormalMap;
uniform sampler2D uNoise;
uniform sampler2D uReflection;
uniform vec3 uDeep, uShallow, uSunColor, uZenith, uHorizon, uBankTint, uFogColor;
uniform float uFogDensity, uTime, uWaveAmp, uNormalStrength;
uniform vec3 uBoatPos;
uniform vec2 uBoatFwd;
uniform float uBoatSpeed;
uniform vec4 uRipples[${MAX_RIPPLES}];
uniform sampler2D uPetals;
uniform float uPetalAmount;
varying vec3 vWorld;
varying float vDepth;
varying vec4 vReflCoord;
${ATMO_GLSL}
${WAVES_GLSL}

float hullHalfWidth(float tb) {
  return 0.8 * pow(smoothstep(0.0, 0.38, tb), 0.55) * (1.0 - 0.18 * smoothstep(0.8, 1.0, tb));
}

void main() {
  vec2 p = vWorld.xz;
  vec2 g;
  waves(p, uTime, uWaveAmp, g);
  vec2 slope = g * smoothstep(0.0, 0.8, vDepth);

  vec3 n1 = texture2D(uNormalMap, p / 16.0 + vec2(0.0, uTime * 0.03)).xyz * 2.0 - 1.0;
  vec3 n2 = texture2D(uNormalMap, p.yx / 6.4 + vec2(uTime * 0.012, uTime * 0.05)).xyz * 2.0 - 1.0;
  slope += (n1.xy * 0.32 + n2.xy * 0.2) * uNormalStrength;
  #if WATER_DETAIL > 1
    vec3 n3 = texture2D(uNormalMap, p / 2.56 + vec2(-uTime * 0.03, uTime * 0.08)).xyz * 2.0 - 1.0;
    slope += n3.xy * 0.1 * uNormalStrength;
  #endif

  float fn = texture2D(uNoise, p / 8.0 + vec2(0.0, uTime * 0.04)).r;
  float fn2 = texture2D(uNoise, p / 3.2 - vec2(uTime * 0.02, uTime * 0.07)).g;

  // ---- boat: hide water inside the hull, wake + bow waves
  vec2 rel = p - uBoatPos.xz;
  vec2 fwd = uBoatFwd;
  vec2 right = vec2(-fwd.y, fwd.x);
  float along = dot(rel, fwd);
  float side = dot(rel, right);
  float tb = (4.5 - along) / 9.0;
  float hw = hullHalfWidth(clamp(tb, 0.0, 1.0));
  float hwWater = hw * 0.7; // hull half-width at the waterline (sides flare outwards)
  if (tb > 0.1 && tb < 0.99 && abs(side) < hwWater - 0.03) discard;
  hw = hwWater;

  float foam = 0.0;
  float petalClear = 0.0;   // the hull and its wake push the floating petals aside
  float behind = -along - 4.4;
  if (behind > -9.5 && behind < 90.0) {
    float b = max(behind, 0.0);
    float spread = 0.75 + b * 0.36;
    float arm = exp(-pow((abs(side) - spread) / (0.16 + b * 0.022), 2.0));
    float fade = exp(-b * 0.055) * smoothstep(-0.5, 1.0, behind);
    float turb = exp(-pow(side / (0.45 + b * 0.04), 2.0)) * exp(-b * 0.2) * smoothstep(-1.0, 0.5, behind);
    float spd = clamp(uBoatSpeed, 0.0, 1.5);
    foam += (arm * fade * 0.5 + turb * 0.3) * spd * smoothstep(0.45, 0.85, fn * 0.7 + fn2 * 0.5);
    float lane = exp(-pow(side / (1.1 + b * 0.09), 2.0)) * exp(-b * 0.022) * smoothstep(-6.0, 0.0, behind);
    petalClear = max(petalClear, lane * 0.9 + arm * fade * 0.4);
    float wv = sin((abs(side) - spread) * 5.0 - uTime * 3.0);
    slope += right * sign(side) * wv * arm * fade * 0.22 * spd;
    slope += right * sign(side) * sin(b * 2.2 - uTime * 4.0) * turb * 0.1;
    // waves pushed off the hull sides
    if (tb > 0.12 && tb < 1.0) {
      float dHull = abs(side) - hw;
      float edge = exp(-pow(dHull / 0.16, 2.0)) * (0.3 + 0.7 * (1.0 - smoothstep(0.12, 0.4, tb)));
      foam += edge * 0.4 * spd * smoothstep(0.35, 0.65, fn2 + 0.2);
      slope += right * sign(side) * sin(dHull * 9.0 - uTime * 5.0) * exp(-dHull * 1.2) * 0.12 * step(0.0, dHull) * spd;
    }
  }

  // ---- ripple rings from the pole
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    vec4 r = uRipples[i];
    float age = uTime - r.z;
    if (r.w > 0.0 && age > 0.0 && age < 5.0) {
      vec2 d2 = p - r.xy;
      float d = length(d2) + 1e-4;
      float rad = 0.25 + age * 1.5;
      float life = 1.0 - age / 5.0;
      float ring = exp(-pow((d - rad) * 2.6, 2.0)) * life * life * r.w;
      slope += (d2 / d) * sin((d - rad) * 11.0) * ring * 0.6;
      foam += exp(-pow((d - rad) * 4.0, 2.0)) * smoothstep(1.4, 0.0, age) * 0.5 * r.w;
      foam += exp(-d * d * 6.0) * smoothstep(0.9, 0.0, age) * r.w * 0.8;
    }
  }

  vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 V = normalize(cameraPosition - vWorld);
  float NdV = clamp(dot(N, V), 0.0, 1.0);
  float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);

  vec3 R = reflect(-V, N);
  vec3 skyR = mix(uHorizon, uZenith, pow(clamp(R.y, 0.0, 1.0), 0.5));
  vec3 refl;
  #ifdef USE_REFLECTION
    vec2 ruv = vReflCoord.xy / vReflCoord.w + N.xz * 0.045;
    refl = texture2D(uReflection, ruv).rgb;
  #else
    float nearBank = 1.0 - smoothstep(0.3, 1.7, vDepth);
    refl = mix(skyR, uBankTint, (0.25 + 0.5 * nearBank) * smoothstep(0.55, 0.05, R.y));
  #endif

  float depthT = smoothstep(0.0, 1.9, vDepth);
  vec3 body = mix(uShallow, uDeep, depthT);
  float sunUp = clamp(uSunDir.y * 2.0, 0.25, 1.0);
  body *= 0.6 + 0.5 * sunUp;
  // light scattered through wave crests when looking towards the sun
  float scatter = pow(max(dot(-V, uSunDir), 0.0), 4.0) * smoothstep(0.0, 0.25, slope.x + slope.y + 0.1);
  body += uSunColor * vec3(0.2, 0.35, 0.3) * scatter * 0.35;

  vec3 col = mix(body, refl, fres);

  vec3 H = normalize(uSunDir + V);
  float nh = max(dot(N, H), 0.0);
  float glitter = smoothstep(0.72, 0.95, fn2 * 0.6 + fn * 0.6);
  float spec = pow(nh, 320.0) * 2.0 + pow(nh, 2200.0) * 9.0 * (0.3 + glitter);
  col += uSunColor * spec * smoothstep(-0.02, 0.1, uSunDir.y);

  float shore = (1.0 - smoothstep(0.02, 0.34, vDepth));
  float lap = 0.5 + 0.5 * sin(uTime * 1.3 + p.x * 0.7 + p.y * 0.5 + fn * 6.0);
  foam += shore * smoothstep(0.35, 0.75, fn * 0.6 + fn2 * 0.4 + lap * 0.25) * 0.7;
  foam = clamp(foam, 0.0, 1.0);
  vec3 foamCol = vec3(0.93, 0.95, 0.95) * (0.55 + 0.45 * uSunColor);
  col = mix(col, foamCol, foam * 0.85);

  // ---- fallen petals drifting with the current: two rotated layers, thicker near the banks,
  // in slow eddies and in drifting clumps; thinned where the boat has passed
  float flow = uTime * 0.22;
  vec2 pw = p + slope * 0.05;
  vec4 pa = texture2D(uPetals, pw / 6.4 + vec2(0.0, flow / 6.4));
  vec4 pb = texture2D(uPetals, vec2(pw.y + flow, -pw.x) / 5.12 + 0.37);
  float clump = texture2D(uNoise, p / 25.6 + vec2(0.0, flow / 25.6)).r;
  float bankBias = 1.0 - smoothstep(0.3, 1.8, vDepth);
  float amount = uPetalAmount * clamp(0.02 + 0.95 * bankBias * bankBias + (clump - 0.55) * 1.6, 0.0, 1.0);
  amount *= 1.0 - clamp(petalClear, 0.0, 1.0);
  float aA = pa.a * smoothstep(pa.g - 0.05, pa.g + 0.02, amount);
  float aB = pb.a * smoothstep(pb.g - 0.05, pb.g + 0.02, amount * 0.85);
  float petalA = clamp(aA + aB * (1.0 - aA), 0.0, 1.0);
  vec4 pt = aA >= aB ? pa : pb;
  vec3 petalCol = mix(vec3(1.0, 0.8, 0.86), vec3(0.93, 0.48, 0.62), pt.b) * (0.75 + 0.35 * pt.r);
  float sunLit = clamp(uSunDir.y * 2.5, 0.2, 1.0);
  petalCol *= (0.5 + 0.55 * sunLit) * mix(vec3(1.0), uSunColor, 0.45);
  col = mix(col, petalCol, petalA * 0.96);

  float alpha = mix(0.4, 1.0, smoothstep(0.0, 0.85, vDepth));
  alpha = max(alpha, max(max(foam, fres), petalA));

  col = applyAtmo(col, vWorld, uFogColor, uFogDensity);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class Water {
  constructor({ normalMap, noise }) {
    this.uniforms = {
      uTime: G.uTime,
      uSunDir: G.uSunDir, uSunColor: G.uSunColor, uSunFogColor: G.uSunFogColor, uMist: G.uMist,
      uFogColor: G.uFogColor, uFogDensity: G.uFogDensity,
      uZenith: { value: new THREE.Color() }, uHorizon: G.uFogColor,
      uDeep: { value: new THREE.Color() }, uShallow: { value: new THREE.Color() }, uBankTint: { value: new THREE.Color() },
      uNormalMap: { value: normalMap }, uNoise: { value: noise }, uReflection: { value: null },
      uReflMatrix: { value: new THREE.Matrix4() },
      uWaveAmp: { value: 1 }, uNormalStrength: { value: 1 },
      uBoatPos: { value: new THREE.Vector3() }, uBoatFwd: { value: new THREE.Vector2(0, -1) }, uBoatSpeed: { value: 1 },
      uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, -100, 0)) },
      uPetals: { value: makePetalTexture() }, uPetalAmount: { value: 0.62 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
      defines: { WATER_DETAIL: 2 },
      transparent: true, depthWrite: true, fog: false,
    });
    this.ripples = []; // path-space {x, z, t0, amp}
    this.rippleIndex = 0;
    this.reflScale = 0;
    this.rt = null;
    this.virtualCamera = new THREE.PerspectiveCamera();
    this.virtualCamera.layers.set(0);
    this._size = new THREE.Vector2(1, 1);
  }

  setPalette(t) {
    this.uniforms.uZenith.value.set(t.zenith);
    this.uniforms.uDeep.value.set(t.waterDeep);
    this.uniforms.uShallow.value.set(t.waterShallow);
    this.uniforms.uBankTint.value.set(t.bankTint);
  }

  setQuality(waterQuality, reflectionScale) {
    const detail = waterQuality === 'low' ? 1 : 2;
    this.uniforms.uWaveAmp.value = waterQuality === 'low' ? 0.7 : 1;
    this.uniforms.uNormalStrength.value = waterQuality === 'high' ? 1.0 : 0.85;
    const wantRefl = reflectionScale > 0;
    const defs = this.material.defines;
    const changed = defs.WATER_DETAIL !== detail || (!!defs.USE_REFLECTION) !== wantRefl;
    defs.WATER_DETAIL = detail;
    if (wantRefl) defs.USE_REFLECTION = ''; else delete defs.USE_REFLECTION;
    if (changed) this.material.needsUpdate = true;
    this.reflScale = reflectionScale;
    this.hdrReflection = reflectionScale >= 0.5;
    this.resizeTarget();
  }

  setSize(w, h) { this._size.set(w, h); this.resizeTarget(); }

  resizeTarget() {
    if (this.reflScale <= 0) {
      if (this.rt) { this.rt.dispose(); this.rt = null; }
      this.uniforms.uReflection.value = null;
      return;
    }
    const w = Math.max(64, Math.round(this._size.x * this.reflScale));
    const h = Math.max(64, Math.round(this._size.y * this.reflScale));
    const type = this.hdrReflection ? THREE.HalfFloatType : THREE.UnsignedByteType;
    if (this.rt && this.rt.texture.type !== type) { this.rt.dispose(); this.rt = null; }
    if (!this.rt) this.rt = new THREE.WebGLRenderTarget(w, h, { type, samples: 0 });
    else this.rt.setSize(w, h);
    this.uniforms.uReflection.value = this.rt.texture;
  }

  addRipple(pathX, pathZ, amp, time) {
    this.ripples[this.rippleIndex] = { x: pathX, z: pathZ, t0: time, amp };
    this.rippleIndex = (this.rippleIndex + 1) % MAX_RIPPLES;
  }

  /** Per-frame uniforms. rootZ converts path space to render space. */
  update(boatRenderPos, boatFwd, boatSpeed, rootZ) {
    this.uniforms.uBoatPos.value.copy(boatRenderPos);
    this.uniforms.uBoatFwd.value.set(boatFwd.x, boatFwd.z).normalize();
    this.uniforms.uBoatSpeed.value = boatSpeed;
    const arr = this.uniforms.uRipples.value;
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const r = this.ripples[i];
      if (r) arr[i].set(r.x, r.z + rootZ, r.t0, r.amp); else arr[i].set(0, 0, -100, 0);
    }
  }

  renderReflection(renderer, scene, camera) {
    if (!this.rt || this.reflScale <= 0) return;
    const cam = camera;
    if (cam.position.y < 0.08) return;
    const vc = this.virtualCamera;
    const rot = new THREE.Matrix4().extractRotation(cam.matrixWorld);
    const look = new THREE.Vector3(0, 0, -1).applyMatrix4(rot).add(cam.position);
    vc.position.set(cam.position.x, -cam.position.y, cam.position.z);
    vc.up.set(0, 1, 0).applyMatrix4(rot).reflect(new THREE.Vector3(0, 1, 0));
    vc.lookAt(look.x, -look.y, look.z);
    vc.near = cam.near; vc.far = cam.far;
    vc.updateMatrixWorld();
    vc.projectionMatrix.copy(cam.projectionMatrix);

    const tm = this.uniforms.uReflMatrix.value;
    tm.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    tm.multiply(vc.projectionMatrix);
    tm.multiply(vc.matrixWorldInverse);

    // oblique near plane = water plane, so nothing below the surface is reflected
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.02);
    plane.applyMatrix4(vc.matrixWorldInverse);
    const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pm = vc.projectionMatrix.elements;
    const q = new THREE.Vector4(
      (Math.sign(clip.x) + pm[8]) / pm[0],
      (Math.sign(clip.y) + pm[9]) / pm[5],
      -1.0,
      (1.0 + pm[10]) / pm[14],
    );
    clip.multiplyScalar(2.0 / clip.dot(q));
    pm[2] = clip.x; pm[6] = clip.y; pm[10] = clip.z + 1.0; pm[14] = clip.w;
    vc.projectionMatrixInverse.copy(vc.projectionMatrix).invert();

    const prevRT = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(scene, vc);
    renderer.setRenderTarget(prevRT);
  }
}

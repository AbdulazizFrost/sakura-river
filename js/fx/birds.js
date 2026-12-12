// Distant flocks gliding across the valley; wings flap in the vertex shader.
import * as THREE from 'three';
import { G, ATMO_GLSL } from '../world/atmosphere.js';

const MAX = 32;

function birdGeometry() {
  // body diamond, two wings (aWing = 1 at the tips), tail
  const P = [
    0, 0, -0.28, 0.045, 0, 0, 0, 0, 0.22, -0.045, 0, 0,
    -0.04, 0, -0.08, -0.04, 0, 0.09, -0.62, 0.04, 0.06,
    0.04, 0, -0.08, 0.04, 0, 0.09, 0.62, 0.04, 0.06,
    0, 0, 0.18, -0.09, 0, 0.36, 0.09, 0, 0.36,
  ];
  const W = [0, 0, 0, 0, 0.15, 0.15, 1, 0.15, 0.15, 1, 0, 0, 0];
  const I = [0, 1, 2, 0, 2, 3, 4, 5, 6, 7, 9, 8, 10, 11, 12];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(W, 1));
  g.setIndex(I);
  g.scale(1.3, 1.3, 1.3);
  return g;
}

export class Birds {
  constructor() {
    this.flap = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
    this.flap.setUsage(THREE.DynamicDrawUsage);
    const geo = birdGeometry();
    geo.setAttribute('aFlap', this.flap);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: G.uTime, uFogColor: G.uFogColor, uFogDensity: G.uFogDensity,
        uSunDir: G.uSunDir, uSunFogColor: G.uSunFogColor, uMist: G.uMist,
        uColor: { value: new THREE.Color('#3a3638') },
      },
      vertexShader: /* glsl */ `
        attribute float aWing; attribute vec2 aFlap;
        uniform float uTime; varying vec3 vW;
        void main() {
          vec3 p = position;
          float f = sin(uTime * 8.5 + aFlap.x);
          p.y += f * aWing * 0.55 * aFlap.y;
          p.x *= 1.0 - abs(f) * aWing * 0.12 * aFlap.y;
          vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0);
          vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor, uFogColor; uniform float uFogDensity; varying vec3 vW;
        ${ATMO_GLSL}
        void main() {
          vec3 c = applyAtmo(uColor, vW, uFogColor, uFogDensity * 0.6);
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.DoubleSide, fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.flocks = [];
    this.limit = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(0, 0, 0, 'YXZ');
    this._p = new THREE.Vector3(); this._s = new THREE.Vector3(1, 1, 1);
  }

  setCount(n) {
    this.limit = Math.min(MAX, n);
    this.flocks = [];
    this.mesh.visible = n > 0;
  }

  newFlock(center, initial) {
    const size = 3 + Math.floor(Math.random() * 6);
    const ang = Math.random() * Math.PI * 2;
    const dist = initial ? 60 + Math.random() * 120 : 170 + Math.random() * 80;
    const pos = new THREE.Vector3(center.x + Math.cos(ang) * dist, 22 + Math.random() * 35, center.z + Math.sin(ang) * dist);
    const heading = Math.atan2(center.x - pos.x, center.z - pos.z) + (Math.random() - 0.5) * 1.4;
    const members = [];
    for (let i = 0; i < size; i++) {
      const row = Math.ceil(i / 2), side = i % 2 ? 1 : -1;
      members.push({
        off: new THREE.Vector3(side * row * (1.6 + Math.random() * 0.6), (Math.random() - 0.5) * 0.8, row * (1.4 + Math.random() * 0.5)),
        phase: Math.random() * 6.28, bob: Math.random() * 6.28, flapAmt: 1,
      });
    }
    return { pos, heading, speed: 7 + Math.random() * 4, members, glide: 0, turn: (Math.random() - 0.5) * 0.06 };
  }

  update(dt, time, center) {
    if (!this.limit) return;
    let used = this.flocks.reduce((a, f) => a + f.members.length, 0);
    if (used < this.limit - 3 && this.flocks.length < 4 && Math.random() < dt * 0.25) {
      const f = this.newFlock(center, this.flocks.length === 0 && time < 5);
      if (used + f.members.length <= this.limit) { this.flocks.push(f); used += f.members.length; }
    }
    let n = 0;
    const arr = this.flap.array;
    for (let k = this.flocks.length - 1; k >= 0; k--) {
      const f = this.flocks[k];
      f.heading += f.turn * dt;
      f.glide -= dt;
      if (f.glide < -3 - Math.random() * 3) f.glide = 2 + Math.random() * 4;
      const flapping = f.glide <= 0;
      f.pos.x += Math.sin(f.heading) * f.speed * dt;
      f.pos.z += Math.cos(f.heading) * f.speed * dt;
      const dx = f.pos.x - center.x, dz = f.pos.z - center.z;
      if (dx * dx + dz * dz > 330 * 330) { this.flocks.splice(k, 1); continue; }
      const c = Math.cos(f.heading), s = Math.sin(f.heading);
      for (const m of f.members) {
        m.flapAmt += ((flapping ? 1 : 0.06) - m.flapAmt) * Math.min(1, dt * 2);
        const ox = m.off.x * c + m.off.z * s, oz = -m.off.x * s + m.off.z * c;
        this._p.set(f.pos.x + ox, f.pos.y + m.off.y + Math.sin(time * 0.8 + m.bob) * 0.4, f.pos.z + oz);
        this._e.set(0, f.heading + Math.PI, Math.sin(time * 0.6 + m.bob) * 0.12);
        this._q.setFromEuler(this._e);
        this._m.compose(this._p, this._q, this._s);
        this.mesh.setMatrixAt(n, this._m);
        arr[n * 2] = m.phase; arr[n * 2 + 1] = m.flapAmt;
        n++;
      }
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.flap.needsUpdate = true;
  }

  /** Returns 0..1 roughly how close/many birds are, used by the audio mix. */
  presence(center) {
    let p = 0;
    for (const f of this.flocks) {
      const d = Math.hypot(f.pos.x - center.x, f.pos.z - center.z);
      p += f.members.length * Math.max(0, 1 - d / 250);
    }
    return Math.min(1, p / 8);
  }
}

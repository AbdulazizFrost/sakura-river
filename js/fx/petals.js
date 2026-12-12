// Sakura petals: fall from nearby blossoming trees, flutter in the wind, land on the water and
// drift downstream (or rest on the grass) before fading. One InstancedMesh, pooled particles.
import * as THREE from 'three';
import { patchMaterial } from '../world/atmosphere.js';
import { LAYER_NO_REFLECT } from '../world/water.js';
import { heightAt, shoreDistance } from '../world/terrain.js';
import { flowDir } from '../world/riverPath.js';

const MAX = 2000;

function petalGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(-0.55, 0.25, -0.6, 0.85, -0.18, 1.0);
  s.lineTo(0, 0.86);
  s.lineTo(0.18, 1.0);
  s.bezierCurveTo(0.6, 0.85, 0.55, 0.25, 0, 0);
  const g = new THREE.ShapeGeometry(s, 5);
  g.translate(0, -0.5, 0);
  const p = g.attributes.position;
  const colors = new Float32Array(p.count * 3);
  const deep = new THREE.Color('#f2a7bf'), light = new THREE.Color('#fff1f5');
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    p.setZ(i, x * x * 0.35 + (y + 0.5) * 0.08);
    c.copy(deep).lerp(light, Math.min(1, (y + 0.5) * 1.3));
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.scale(0.075, 0.085, 0.075);
  g.computeVertexNormals();
  return g;
}

export class Petals {
  constructor() {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.65, metalness: 0 });
    patchMaterial(mat, { translucency: 1.0 });
    this.mesh = new THREE.InstancedMesh(petalGeometry(), mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(LAYER_NO_REFLECT);
    this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const f = (n = 1) => new Float32Array(MAX * n);
    this.p = f(3); this.v = f(3); this.rot = f(3); this.spin = f(3);
    this.state = new Uint8Array(MAX); this.age = f(); this.life = f(); this.scale = f(); this.phase = f();
    this.groundY = f(); this.checkT = f();
    this.active = 0;
    this.sources = [];
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler();
    this._v = new THREE.Vector3(); this._s = new THREE.Vector3(); this._flow = new THREE.Vector3();
    this.ready = false;
  }

  setCount(n) {
    n = Math.min(MAX, n);
    for (let i = this.active; i < n; i++) this.state[i] = 255; // needs spawn
    this.active = n;
    this.mesh.count = n;
    this.mesh.visible = n > 0;
  }

  spawn(i, center, prewarm) {
    const src = this.sources.length && Math.random() < 0.85 ? this.sources[(Math.random() * this.sources.length) | 0] : null;
    const p = this.p, o = i * 3;
    if (src) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * src.r;
      p[o] = src.x + Math.cos(a) * r;
      p[o + 1] = src.y + (Math.random() - 0.5) * src.r * 0.6;
      p[o + 2] = src.z + Math.sin(a) * r;
    } else {
      p[o] = center.x + (Math.random() - 0.5) * 50;
      p[o + 1] = 6 + Math.random() * 10;
      p[o + 2] = center.z - 10 - Math.random() * 60;
    }
    if (prewarm) p[o + 1] = 0.5 + Math.random() * (p[o + 1] - 0.5);
    this.v[o] = 0; this.v[o + 1] = -(0.45 + Math.random() * 0.35); this.v[o + 2] = 0;
    for (let k = 0; k < 3; k++) { this.rot[o + k] = Math.random() * 6.28; this.spin[o + k] = (Math.random() - 0.5) * 5; }
    this.state[i] = 0;
    this.age[i] = 0;
    this.life[i] = 25 + Math.random() * 25;
    this.scale[i] = 0.75 + Math.random() * 0.5;
    this.phase[i] = Math.random() * 100;
    this.checkT[i] = 0;
    this.groundY[i] = -99;
  }

  /** center: boat position in path space; wind: Vector2; gust: number. */
  update(dt, time, center, wind, gust) {
    if (!this.active) return;
    const p = this.p, v = this.v, rot = this.rot;
    flowDir(-center.z, this._flow);
    const fx = this._flow.x * 0.55, fz = this._flow.z * 0.55;
    const windX = wind.x * (0.5 + gust * 1.6), windZ = wind.y * (0.5 + gust * 1.6);
    for (let i = 0; i < this.active; i++) {
      const o = i * 3;
      if (this.state[i] === 255) this.spawn(i, center, !this.ready);
      const st = this.state[i];
      this.age[i] += dt;
      const ph = this.phase[i];
      if (st === 0) {
        const fl = Math.sin(time * 2.1 + ph) * 0.55, fl2 = Math.cos(time * 1.7 + ph * 1.3) * 0.45;
        v[o] += ((windX + fl) - v[o]) * Math.min(1, dt * 1.5);
        v[o + 2] += ((windZ + fl2) - v[o + 2]) * Math.min(1, dt * 1.5);
        v[o + 1] = -(0.42 + 0.25 * (Math.sin(time * 3.1 + ph) * 0.5 + 0.5));
        p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt;
        rot[o] += this.spin[o] * dt; rot[o + 1] += this.spin[o + 1] * dt; rot[o + 2] += this.spin[o + 2] * dt;
        if (p[o + 1] < 3) {
          this.checkT[i] -= dt;
          if (this.checkT[i] <= 0) {
            const sd = shoreDistance(p[o], p[o + 2]);
            this.groundY[i] = sd < 0 ? 0.0 : heightAt(p[o], p[o + 2]);
            this.checkT[i] = 0.25;
          }
          if (p[o + 1] <= this.groundY[i] + 0.03) {
            const onWater = this.groundY[i] <= 0.001;
            this.state[i] = onWater ? 1 : 2;
            this.age[i] = 0;
            this.life[i] = onWater ? 30 + Math.random() * 30 : 10 + Math.random() * 10;
            rot[o] = -Math.PI / 2 + (Math.random() - 0.5) * 0.4; rot[o + 2] = (Math.random() - 0.5) * 0.4;
            v[o] = fx + (Math.random() - 0.5) * 0.15; v[o + 2] = fz + (Math.random() - 0.5) * 0.15;
          }
        }
      } else if (st === 1) {
        v[o] += (fx - v[o]) * dt * 0.3; v[o + 2] += (fz - v[o + 2]) * dt * 0.3;
        p[o] += v[o] * dt + Math.sin(time * 0.6 + ph) * 0.02 * dt;
        p[o + 2] += v[o + 2] * dt;
        p[o + 1] = 0.025 + 0.025 * Math.sin(time * 1.1 + p[o] * 0.6 + p[o + 2] * 0.4);
        rot[o + 1] += Math.sin(time * 0.3 + ph) * 0.15 * dt;
        this.checkT[i] -= dt;
        if (this.checkT[i] <= 0) {
          this.checkT[i] = 1.2;
          if (shoreDistance(p[o], p[o + 2]) > 0.2) { v[o] *= -0.3; v[o + 2] *= 0.5; }
        }
        if (this.age[i] > this.life[i]) this.state[i] = 255;
      } else {
        if (this.age[i] > this.life[i]) this.state[i] = 255;
      }
      const dx = p[o] - center.x, dz = p[o + 2] - center.z;
      if (dx * dx + dz * dz > 95 * 95 || p[o + 1] < -1) this.state[i] = 255;

      let sc = this.scale[i];
      if (st !== 0) sc *= Math.min(1, Math.max(0, (this.life[i] - this.age[i]) / 3));
      this._e.set(rot[o], rot[o + 1], rot[o + 2]);
      this._q.setFromEuler(this._e);
      this._m.compose(this._v.set(p[o], p[o + 1], p[o + 2]), this._q, this._s.set(sc, sc, sc));
      this.mesh.setMatrixAt(i, this._m);
    }
    this.ready = true;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

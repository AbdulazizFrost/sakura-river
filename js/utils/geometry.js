// Geometry helpers: a builder that merges many primitives into one BufferGeometry
// (one draw call per material) plus tube / limb utilities.
import * as THREE from 'three';

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

/** Triangle wave in [0,1] with period 2, used for seamless UVs inside atlas regions. */
export const triWave = (x) => Math.abs((((x % 2) + 2) % 2) - 1);

export class GeoBuilder {
  constructor() {
    this.pos = []; this.nor = []; this.uv = []; this.col = []; this.wind = []; this.idx = [];
  }

  get vertexCount() { return this.pos.length / 3; }

  vertex(x, y, z, nx, ny, nz, u, v, color, wind = 0) {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.uv.push(u, v);
    this.col.push(color.r, color.g, color.b);
    this.wind.push(wind);
    return this.vertexCount - 1;
  }

  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }

  /**
   * Append a geometry transformed by `matrix`.
   * color: THREE.Color | (pos, normal) => THREE.Color ; wind: number | (pos) => number
   * uvTransform: optional [offU, offV, scaleU, scaleV]
   */
  addGeometry(geo, matrix, color, wind = 0, uvTransform = null) {
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    const uv = geo.attributes.uv;
    const base = this.vertexCount;
    _nm.getNormalMatrix(matrix);
    for (let i = 0; i < p.count; i++) {
      _v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      if (n) _n.fromBufferAttribute(n, i).applyMatrix3(_nm).normalize(); else _n.set(0, 1, 0);
      let u = uv ? uv.getX(i) : 0, vv = uv ? uv.getY(i) : 0;
      if (uvTransform) { u = uvTransform[0] + u * uvTransform[2]; vv = uvTransform[1] + vv * uvTransform[3]; }
      const col = typeof color === 'function' ? color(_v, _n) : color;
      const w = typeof wind === 'function' ? wind(_v) : wind;
      this.vertex(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, u, vv, col, w);
    }
    if (geo.index) {
      const ix = geo.index.array;
      for (let i = 0; i < ix.length; i++) this.idx.push(base + ix[i]);
    } else {
      for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    }
    return this;
  }

  /**
   * Tube along a polyline with per-point radii (parallel-transport frames, no twisting).
   * opts.uv = [u0, v0, u1, v1] atlas region; opts.vScale = texture repeats per metre.
   */
  addTube(points, radii, radial, color, opts = {}) {
    const { uv = [0, 0, 1, 1], vScale = 0.5, wind = 0, uWraps = 1 } = opts;
    const n = points.length;
    const T = new THREE.Vector3(), N = new THREE.Vector3(), B = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    T.subVectors(points[1], points[0]).normalize();
    tmp.copy(Math.abs(T.y) < 0.95 ? _up : new THREE.Vector3(1, 0, 0));
    N.crossVectors(T, tmp).normalize();
    let len = 0;
    const base = this.vertexCount;
    for (let i = 0; i < n; i++) {
      if (i > 0) len += points[i].distanceTo(points[i - 1]);
      const a = points[Math.max(0, i - 1)], b = points[Math.min(n - 1, i + 1)];
      T.subVectors(b, a).normalize();
      N.addScaledVector(T, -N.dot(T)).normalize();
      B.crossVectors(T, N);
      const r = radii[i];
      const vCoord = uv[1] + (uv[3] - uv[1]) * triWave(len * vScale);
      const w = typeof wind === 'function' ? wind(points[i], i / (n - 1)) : wind;
      const col = typeof color === 'function' ? color(i / (n - 1)) : color;
      for (let j = 0; j <= radial; j++) {
        const ang = (j / radial) * Math.PI * 2;
        const cx = Math.cos(ang), sx = Math.sin(ang);
        const nx = N.x * cx + B.x * sx, ny = N.y * cx + B.y * sx, nz = N.z * cx + B.z * sx;
        const uCoord = uv[0] + (uv[2] - uv[0]) * triWave((j / radial) * 2 * uWraps);
        this.vertex(points[i].x + nx * r, points[i].y + ny * r, points[i].z + nz * r, nx, ny, nz, uCoord, vCoord, col, w);
      }
    }
    const stride = radial + 1;
    for (let i = 0; i < n - 1; i++) {
      for (let j = 0; j < radial; j++) {
        const a = base + i * stride + j, b = a + stride;
        this.idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    return this;
  }

  build({ wind = false, color = true } = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (color) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    if (wind) g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.wind, 1));
    const IndexArray = this.vertexCount > 65535 ? Uint32Array : Uint16Array;
    g.setIndex(new THREE.BufferAttribute(new IndexArray(this.idx), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export const color = (hex) => new THREE.Color(hex);
export const tint = (hex, f) => _c.set(hex).multiplyScalar(f).clone();

/** Unit-length cylinder along +Y from 0 to 1, for limbs placed with placeBetween(). */
export function limbGeometry(rStart, rEnd, radial = 8) {
  const g = new THREE.CylinderGeometry(rEnd, rStart, 1, radial, 1, false);
  g.translate(0, 0.5, 0);
  return g;
}

const _dir = new THREE.Vector3();
export function placeBetween(obj, a, b) {
  _dir.subVectors(b, a);
  const len = _dir.length();
  obj.position.copy(a);
  if (len > 1e-6) obj.quaternion.setFromUnitVectors(_up, _dir.multiplyScalar(1 / len));
  obj.scale.set(1, len, 1);
}

export function makeMatrix(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz));
  return m;
}

// Valley height / colour field and per-chunk terrain + water strip geometry.
// Height is a pure function of path-space (x, z), so neighbouring chunks share edges exactly.
import * as THREE from 'three';
import { createNoise2D, smoothstep, fbm } from '../utils/math.js';
import { centerX, halfWidth } from './riverPath.js';
import { CHUNK_LENGTH } from '../config.js';

const nA = createNoise2D(101);
const nB = createNoise2D(202);
const nC = createNoise2D(303);
const nD = createNoise2D(404);

/** Signed distance from the (noisy) shoreline: negative = under water. */
export function shoreDistance(x, z) {
  const s = -z;
  const d = Math.abs(x - centerX(s));
  const jitter = nA(x * 0.09, z * 0.09) * 1.1 + nB(x * 0.31, z * 0.31) * 0.35;
  return d - halfWidth(s) - jitter;
}

export function heightFromShore(x, z, dd) {
  if (dd < 0) {
    const t = -dd;
    const w = halfWidth(-z);
    return -1.9 * smoothstep(0, Math.max(4, w * 0.55), t) - 0.05 * t + nB(x * 0.4, z * 0.4) * 0.1 * smoothstep(0, 1.5, t);
  }
  const bank = 0.85 * smoothstep(0, 3.2, dd) + 0.035 * dd;
  const rough = nB(x * 0.22, z * 0.22) * 0.28 * smoothstep(0.5, 4, dd);
  const meadow = fbm(nC, x * 0.025, z * 0.025, 3) * 1.8 * smoothstep(6, 30, dd);
  const hillMask = smoothstep(38, 150, dd);
  const hills = hillMask * (10 + 24 * (0.5 + 0.5 * nC(x * 0.006, z * 0.006)) + 7 * nA(x * 0.02, z * 0.02));
  return bank + rough + meadow + hills;
}

export function heightAt(x, z) {
  return heightFromShore(x, z, shoreDistance(x, z));
}

// ---------------------------------------------------------------------------------------------
const C = (hex) => new THREE.Color(hex);
const PAL = {
  bedDeep: C('#33352c'), bedShallow: C('#77694f'), wet: C('#4a4033'), moss: C('#4c6a2b'),
  grassA: C('#668a35'), grassB: C('#86a043'), grassDry: C('#a09d58'), forest: C('#38542a'),
  rock: C('#7a756a'), petal: C('#efc3d1'), dirt: C('#7d6447'),
};
const _col = new THREE.Color();

function terrainColor(x, z, h, dd, ny, out) {
  if (dd < 0) {
    out.copy(PAL.bedShallow).lerp(PAL.bedDeep, smoothstep(0, 3.5, -dd));
    return out;
  }
  const n1 = nD(x * 0.05, z * 0.05) * 0.5 + 0.5;
  const n2 = nA(x * 0.013 + 7, z * 0.013) * 0.5 + 0.5;
  out.copy(PAL.grassA).lerp(PAL.grassB, n1);
  out.lerp(PAL.grassDry, smoothstep(0.55, 0.9, n2) * 0.6);
  out.lerp(PAL.forest, smoothstep(28, 80, dd) * 0.85);
  // patches of fallen petals under the trees along the banks
  const petals = smoothstep(0.35, 0.85, nB(x * 0.07 + 3, z * 0.07)) * (1 - smoothstep(6, 26, dd));
  out.lerp(PAL.petal, petals * 0.55);
  out.lerp(PAL.moss, 1 - smoothstep(0.6, 3.2, dd));
  out.lerp(PAL.wet, 1 - smoothstep(0.0, 0.9, dd));
  out.lerp(PAL.rock, smoothstep(0.82, 0.6, ny) * 0.8);
  return out;
}

// ---------------------------------------------------------------------------------------------
export function makeTerrainLayout(quality) {
  const fine = quality !== 'low';
  const step = fine ? 0.85 : 1.3;
  const half = [0];
  let u = 0;
  while (u < 26) { u += step; half.push(u); }
  let st = step;
  while (u < 250) { st *= 1.17; u = Math.min(250, u + st); half.push(u); }
  const cols = [];
  for (let i = half.length - 1; i > 0; i--) cols.push(-half[i]);
  for (const h of half) cols.push(h);
  const rows = fine ? 64 : 40;
  const waterCols = fine ? 36 : 22;
  return { cols, rows, waterCols, quality };
}

function gridIndex(rows, cols) {
  const idx = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, cc = a + cols, d = cc + 1;
      idx.push(a, b, cc, b, d, cc);
    }
  }
  const Arr = rows * cols > 65535 ? Uint32Array : Uint16Array;
  return new THREE.BufferAttribute(new Arr(idx), 1);
}

const indexCache = new Map();
function cachedIndex(rows, cols) {
  const key = rows + 'x' + cols;
  if (!indexCache.has(key)) indexCache.set(key, gridIndex(rows, cols));
  return indexCache.get(key);
}

export function createTerrainGeometry(layout) {
  const nc = layout.cols.length, nr = layout.rows + 1;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nr * nc * 3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nr * nc * 3), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nr * nc * 3), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(nr * nc * 2), 2));
  g.setIndex(cachedIndex(nr, nc));
  g.userData.scratch = new Float32Array((nr + 2) * nc * 3);
  return g;
}

/** Fill terrain for chunk starting at s0. Returns chunk origin (path space). */
export function fillTerrainGeometry(g, layout, s0, origin) {
  const { cols, rows } = layout;
  const nc = cols.length, nr = rows + 1;
  const dz = CHUNK_LENGTH / rows;
  const P = g.userData.scratch; // rows -1 .. rows+1
  for (let r = -1; r <= rows + 1; r++) {
    const s = s0 + r * dz, z = -s, cx = centerX(s);
    for (let c = 0; c < nc; c++) {
      const x = cx + cols[c];
      const i = ((r + 1) * nc + c) * 3;
      P[i] = x; P[i + 1] = heightAt(x, z); P[i + 2] = z;
    }
  }
  const pos = g.attributes.position.array, nor = g.attributes.normal.array;
  const col = g.attributes.color.array, uv = g.attributes.uv.array;
  const tx = new THREE.Vector3(), tz = new THREE.Vector3(), n = new THREE.Vector3();
  for (let r = 0; r < nr; r++) {
    for (let c = 0; c < nc; c++) {
      const i = ((r + 1) * nc + c) * 3;
      const l = ((r + 1) * nc + Math.max(0, c - 1)) * 3, rr = ((r + 1) * nc + Math.min(nc - 1, c + 1)) * 3;
      const u = (r * nc + c) * 3, d = ((r + 2) * nc + c) * 3;
      tx.set(P[rr] - P[l], P[rr + 1] - P[l + 1], P[rr + 2] - P[l + 2]);
      tz.set(P[d] - P[u], P[d + 1] - P[u + 1], P[d + 2] - P[u + 2]);
      n.crossVectors(tx, tz).normalize();
      const o = (r * nc + c) * 3;
      const x = P[i], y = P[i + 1], z = P[i + 2];
      pos[o] = x - origin.x; pos[o + 1] = y; pos[o + 2] = z - origin.z;
      nor[o] = n.x; nor[o + 1] = n.y; nor[o + 2] = n.z;
      terrainColor(x, z, y, shoreDistance(x, z), n.y, _col);
      col[o] = _col.r; col[o + 1] = _col.g; col[o + 2] = _col.b;
      const o2 = (r * nc + c) * 2;
      uv[o2] = x / 8; uv[o2 + 1] = (z - origin.z) / 8;
    }
  }
  g.attributes.position.needsUpdate = true;
  g.attributes.normal.needsUpdate = true;
  g.attributes.color.needsUpdate = true;
  g.attributes.uv.needsUpdate = true;
  g.computeBoundingSphere();
}

export function createWaterGeometry(layout) {
  const nc = layout.waterCols + 1, nr = layout.rows + 1;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nr * nc * 3), 3));
  g.setAttribute('aDepth', new THREE.BufferAttribute(new Float32Array(nr * nc), 1));
  g.setIndex(cachedIndex(nr, nc));
  return g;
}

export function fillWaterGeometry(g, layout, s0, origin) {
  const nc = layout.waterCols + 1, rows = layout.rows;
  const dz = CHUNK_LENGTH / rows;
  const pos = g.attributes.position.array, dep = g.attributes.aDepth.array;
  for (let r = 0; r <= rows; r++) {
    const s = s0 + r * dz, z = -s, cx = centerX(s), w = halfWidth(s) + 5;
    for (let c = 0; c < nc; c++) {
      const x = cx - w + (2 * w * c) / (nc - 1);
      const o = r * nc + c;
      pos[o * 3] = x - origin.x; pos[o * 3 + 1] = 0; pos[o * 3 + 2] = z - origin.z;
      dep[o] = -heightAt(x, z);
    }
  }
  g.attributes.position.needsUpdate = true;
  g.attributes.aDepth.needsUpdate = true;
  g.computeBoundingSphere();
}

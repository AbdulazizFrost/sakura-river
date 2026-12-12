// Procedural vegetation: branching trees (3 sakura kinds, pine, green deciduous) in two LODs,
// grass / reed clumps and moss-covered rocks. One material for all trees (foliage atlas).
import * as THREE from 'three';
import { GeoBuilder } from '../utils/geometry.js';
import { mulberry32, createNoise2D, randRange } from '../utils/math.js';
import { ATLAS } from '../utils/textures.js';
import { patchMaterial, makeWindDepthMaterial } from './atmosphere.js';

const UP = new THREE.Vector3(0, 1, 0);

export const TREE_TYPES = {
  sakuraLarge: {
    trunkLen: 2.8, trunkRad: 0.34, depth: 4, kids: [4, 3, 3, 2], spread: [0.72, 0.78, 0.72, 0.7],
    lenF: [0.85, 0.74, 0.68, 0.62], childT: [0.62, 0.3, 0.3, 0.35], upBias: 0.1, gravity: [0, -0.03, -0.07, -0.1],
    lean: 0.1, curl: 0.22, foliage: 'blossom', folFrom: 2, cards: [0, 0, 3, 5, 6], card: 1.55,
    bark: '#8a7670', tints: ['#ffffff', '#fff3f6', '#ffe8ee', '#f7dbe4'],
  },
  sakuraWeep: {
    trunkLen: 2.6, trunkRad: 0.3, depth: 4, kids: [3, 3, 3, 2], spread: [0.85, 0.8, 0.68, 0.55],
    lenF: [1.0, 0.82, 0.72, 0.66], childT: [0.55, 0.3, 0.3, 0.3], upBias: 0.02, gravity: [0, -0.12, -0.3, -0.42],
    lean: 0.55, curl: 0.2, foliage: 'blossom', folFrom: 2, cards: [0, 0, 4, 6, 6], card: 1.45, alongBranch: true,
    bark: '#7f6b66', tints: ['#ffffff', '#ffeef3', '#ffe2ea', '#f9d3df'],
  },
  // old riverside cherry: trunk leaning over the water, long spreading limbs, dense bloom;
  // planted along both banks these meet over the stream as a blossom tunnel
  sakuraArch: {
    trunkLen: 5.0, trunkRad: 0.5, depth: 4, kids: [5, 3, 3, 2], spread: [0.85, 0.8, 0.74, 0.7],
    lenF: [0.95, 0.74, 0.64, 0.58], childT: [0.52, 0.3, 0.3, 0.35], upBias: 0.1, gravity: [0, -0.03, -0.1, -0.15],
    lean: 0.3, curl: 0.22, foliage: 'blossom', folFrom: 1, cards: [0, 3, 6, 8, 8], card: 2.1, reachX: 0.6, alongBranch: true, hideTwigs: true,
    // keep the space over the stream open (the boat and the camera pass under the arch):
    // over the water (+X) the blossom stays above a line rising toward mid-river
    clearance: (p) => p.x > 1.5 && p.y < 4.6 + (p.x - 1.5) * 0.45,
    bark: '#5f4c49', tints: ['#ffffff', '#fff1f5', '#ffe4ec', '#f8d6e2', '#ffeef0'],
  },
  sakuraSmall: {
    trunkLen: 1.4, trunkRad: 0.13, depth: 3, kids: [4, 3, 3], spread: [0.75, 0.8, 0.7],
    lenF: [0.9, 0.72, 0.65], childT: [0.55, 0.35, 0.35], upBias: 0.14, gravity: [0, -0.04, -0.08],
    lean: 0.15, curl: 0.25, foliage: 'blossom', folFrom: 1, cards: [0, 2, 5, 5], card: 1.05,
    bark: '#8d7a74', tints: ['#ffffff', '#fff0f4', '#ffe0e9', '#fce9ef'],
  },
  green: {
    trunkLen: 2.6, trunkRad: 0.27, depth: 3, kids: [5, 3, 3], spread: [0.7, 0.8, 0.75],
    lenF: [0.85, 0.7, 0.62], childT: [0.55, 0.3, 0.3], upBias: 0.16, gravity: [0, -0.03, -0.06],
    lean: 0.06, curl: 0.2, foliage: 'leaf', folFrom: 1, cards: [0, 3, 7, 8], card: 2.0,
    bark: '#6e6058', tints: ['#ffffff', '#f2f7e8', '#e9f2dc', '#fbfff0'],
  },
  pine: { pine: true, bark: '#7a675a', tints: ['#ffffff', '#eef4ea', '#e2ecdc', '#f6faf0'] },
};

function randomPerp(dir, rng, out) {
  const a = Math.abs(dir.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0);
  const p = new THREE.Vector3().crossVectors(dir, a).normalize();
  const q = new THREE.Vector3().crossVectors(dir, p);
  const ang = rng() * Math.PI * 2;
  return out.copy(p).multiplyScalar(Math.cos(ang)).addScaledVector(q, Math.sin(ang));
}

/** Build the branch skeleton once; both LODs mesh the same skeleton so they match. */
function buildSkeleton(P, rng) {
  const branches = [];
  const grow = (start, dir, len, rad, depth) => {
    const segs = depth === 0 ? 6 : 4;
    const pts = [start.clone()];
    const d = dir.clone();
    const tmp = new THREE.Vector3();
    for (let i = 1; i <= segs; i++) {
      tmp.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(P.curl);
      d.add(tmp);
      d.y += P.upBias + (P.gravity[depth] || 0);
      d.normalize();
      pts.push(pts[i - 1].clone().addScaledVector(d, len / segs));
    }
    const radii = pts.map((_, i) => {
      const t = i / segs;
      let r = rad * (1 - 0.55 * t);
      if (depth === 0 && i === 0) r *= 1.35;
      return Math.max(0.012, r);
    });
    const br = { pts, radii, depth, len };
    branches.push(br);
    if (depth < P.depth - 1) {
      const n = P.kids[depth];
      let az = rng() * Math.PI * 2;
      for (let k = 0; k < n; k++) {
        const t = k === 0 && depth > 0 ? 1 : P.childT[depth] + (1 - P.childT[depth]) * ((k + rng() * 0.8) / n);
        const fi = Math.min(segs, t * segs);
        const i0 = Math.floor(fi), i1 = Math.min(segs, i0 + 1), f = fi - i0;
        const at = pts[i0].clone().lerp(pts[i1], f);
        const i0a = Math.min(i0, segs - 1);
        const pDir = pts[i0a + 1].clone().sub(pts[i0a]).normalize();
        az += 2.39996 + (rng() - 0.5) * 0.6;
        const a = UP.clone();
        const perp = Math.abs(pDir.y) < 0.9 ? new THREE.Vector3().crossVectors(pDir, a).normalize() : new THREE.Vector3(1, 0, 0);
        const perp2 = new THREE.Vector3().crossVectors(pDir, perp);
        const side = perp.multiplyScalar(Math.cos(az)).addScaledVector(perp2, Math.sin(az));
        const spread = P.spread[depth] * (0.75 + rng() * 0.5) * (k === 0 && depth > 0 ? 0.35 : 1);
        const cdir = pDir.clone().multiplyScalar(Math.cos(spread)).addScaledVector(side, Math.sin(spread)).normalize();
        if (P.reachX && depth < 2) { cdir.x += P.reachX * (1 - depth * 0.4); cdir.normalize(); }
        const clen = len * P.lenF[depth] * (0.8 + rng() * 0.35) * (depth === 0 ? 1 : 1 - t * 0.25);
        const crad = radii[i0] * (0.55 + rng() * 0.12);
        grow(at, cdir, clen, crad, depth + 1);
      }
    }
  };
  const dir = new THREE.Vector3(P.lean, 1, (rng() - 0.5) * 0.1).normalize();
  grow(new THREE.Vector3(0, -0.4, 0), dir, P.trunkLen, P.trunkRad, 0);
  return branches;
}

function addCard(b, center, size, region, color, wind, rng, normalUp = 0) {
  const n = new THREE.Vector3(rng() - 0.5, rng() - 0.5 + normalUp, rng() - 0.5).normalize();
  const t1 = randomPerp(n, rng, new THREE.Vector3());
  const t2 = new THREE.Vector3().crossVectors(n, t1);
  const h = size * 0.5;
  const [u0, v0, u1, v1] = region;
  const flip = rng() < 0.5;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const base = b.vertexCount;
  for (const [cx, cy] of corners) {
    const p = center.clone().addScaledVector(t1, cx * h).addScaledVector(t2, cy * h);
    const u = (flip ? -cx : cx) > 0 ? u1 : u0;
    const v = cy > 0 ? v1 : v0;
    b.vertex(p.x, p.y, p.z, n.x, n.y, n.z, u, v, color, wind);
  }
  b.quad(base, base + 1, base + 2, base + 3);
  return base;
}

function finishFoliageNormals(b, foliageStarts, canopyCenter, outward = 0.75) {
  const tmp = new THREE.Vector3(), cn = new THREE.Vector3();
  for (const s of foliageStarts) {
    for (let k = 0; k < 4; k++) {
      const i = s + k;
      tmp.set(b.pos[i * 3] - canopyCenter.x, (b.pos[i * 3 + 1] - canopyCenter.y) * 1.2, b.pos[i * 3 + 2] - canopyCenter.z).normalize();
      cn.set(b.nor[i * 3], b.nor[i * 3 + 1], b.nor[i * 3 + 2]);
      if (cn.dot(tmp) < 0) cn.negate();
      tmp.multiplyScalar(outward).addScaledVector(cn, 1 - outward).normalize();
      tmp.y = tmp.y * 0.85 + 0.15;
      tmp.normalize();
      b.nor[i * 3] = tmp.x; b.nor[i * 3 + 1] = tmp.y; b.nor[i * 3 + 2] = tmp.z;
    }
  }
}

function meshTree(P, branches, lod, seed) {
  const rng = mulberry32(seed * 31 + lod * 7);
  const b = new GeoBuilder();
  const barkCol = new THREE.Color(P.bark);
  const tints = P.tints.map((h) => new THREE.Color(h));
  let height = 0;
  for (const br of branches) for (const p of br.pts) height = Math.max(height, p.y);
  const windOf = (p) => Math.pow(Math.max(0, p.y) / height, 1.6) * 0.9 + Math.hypot(p.x, p.z) / (height * 2.5);
  const region = ATLAS[P.foliage];
  const foliage = [];
  const canopy = new THREE.Vector3();
  let canopyN = 0;
  for (const br of branches) {
    const tipPt = br.pts[br.pts.length - 1];
    // the finest twigs of the riverside cherries are hidden in the bloom (drawn, they read as scratches)
    const skip = ((lod === 1 || P.hideTwigs) && br.depth >= 3) || (P.clearance && br.depth >= 2 && P.clearance(tipPt));
    if (!skip) {
      const radial = lod === 0 ? [9, 6, 5, 4][br.depth] : [6, 4, 3, 3][br.depth];
      let pts = br.pts, radii = br.radii;
      if (lod === 1 && pts.length > 3) {
        const keep = pts.map((_, i) => i).filter((i) => i % 2 === 0 || i === pts.length - 1);
        pts = keep.map((i) => br.pts[i]); radii = keep.map((i) => br.radii[i]);
      }
      b.addTube(pts, radii, radial, barkCol, { uv: ATLAS.bark, vScale: 0.6, wind: (p) => windOf(p) * 0.6 });
    }
    const nCards = P.cards[br.depth] || 0;
    if (br.depth >= P.folFrom && nCards > 0) {
      const tip = br.pts[br.pts.length - 1];
      const spots = [tip];
      if (P.alongBranch || br.depth === P.depth - 1) spots.push(br.pts[Math.floor(br.pts.length / 2)]);
      for (const sp of spots) {
        const count = lod === 0 ? nCards : Math.max(1, Math.round(nCards / 2.6));
        const size = P.card * (lod === 0 ? 1 : 1.45) * (br.depth === P.depth - 1 ? 1 : 1.15);
        for (let k = 0; k < count; k++) {
          const c = sp.clone().add(new THREE.Vector3(rng() - 0.5, (rng() - 0.5) * 0.8, rng() - 0.5).multiplyScalar(size * 0.75));
          if (P.alongBranch) c.y -= rng() * size * 0.5;
          if (P.clearance && P.clearance(c)) continue;
          const col = tints[Math.floor(rng() * tints.length)];
          foliage.push(addCard(b, c, size * (0.8 + rng() * 0.4), region, col, windOf(c) + 0.25, rng));
          canopy.add(c); canopyN++;
        }
      }
    }
  }
  if (canopyN) canopy.multiplyScalar(1 / canopyN);
  finishFoliageNormals(b, foliage, canopy);
  const g = b.build({ wind: true });
  g.userData.height = height;
  return g;
}

function meshPine(P, lod, seed) {
  const rng = mulberry32(seed);
  const b = new GeoBuilder();
  const barkCol = new THREE.Color(P.bark);
  const tints = P.tints.map((h) => new THREE.Color(h));
  const H = 7.5;
  const trunk = [];
  const radii = [];
  const segs = lod === 0 ? 9 : 5;
  const bend = new THREE.Vector3(rng() - 0.5, 0, rng() - 0.5).multiplyScalar(1.6);
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    trunk.push(new THREE.Vector3(bend.x * Math.sin(t * 2.4), -0.4 + t * H, bend.z * Math.sin(t * 2.4) + Math.sin(t * 5) * 0.15));
    radii.push(0.3 * (1 - t * 0.8) * (i === 0 ? 1.3 : 1));
  }
  const windOf = (p) => Math.pow(Math.max(0, p.y) / H, 1.8) * 0.6;
  b.addTube(trunk, radii, lod === 0 ? 8 : 5, barkCol, { uv: ATLAS.bark, vScale: 0.5, wind: windOf });
  const foliage = [];
  const nBranches = lod === 0 ? 11 : 8;
  for (let k = 0; k < nBranches; k++) {
    const t = 0.38 + (k / nBranches) * 0.6;
    const at = trunk[Math.floor(t * segs)].clone().lerp(trunk[Math.min(segs, Math.floor(t * segs) + 1)], (t * segs) % 1);
    const ang = k * 2.39996 + rng() * 0.5;
    const len = (1 - t) * 3.6 + 0.8 + rng() * 0.8;
    const dir = new THREE.Vector3(Math.cos(ang), 0.15 + rng() * 0.2, Math.sin(ang)).normalize();
    const end = at.clone().addScaledVector(dir, len);
    const mid = at.clone().lerp(end, 0.5); mid.y += 0.25;
    if (lod === 0 || k % 2 === 0) b.addTube([at, mid, end], [0.09 * (1 - t * 0.5), 0.06, 0.03], lod === 0 ? 5 : 3, barkCol, { uv: ATLAS.bark, wind: windOf });
    const padN = lod === 0 ? 7 : 3;
    for (let j = 0; j < padN; j++) {
      const c = end.clone().add(new THREE.Vector3((rng() - 0.5) * 1.6, rng() * 0.45, (rng() - 0.5) * 1.6));
      c.addScaledVector(dir, -rng() * len * 0.35);
      const col = tints[Math.floor(rng() * tints.length)];
      foliage.push(addCard(b, c, (lod === 0 ? 1.6 : 2.3) * (0.8 + rng() * 0.4), ATLAS.pine, col, windOf(c) + 0.15, rng, 2.5));
    }
  }
  const crown = trunk[segs];
  for (let j = 0; j < (lod === 0 ? 8 : 4); j++) {
    const c = crown.clone().add(new THREE.Vector3((rng() - 0.5) * 1.6, rng() * 0.6, (rng() - 0.5) * 1.6));
    foliage.push(addCard(b, c, lod === 0 ? 1.8 : 2.4, ATLAS.pine, tints[0], windOf(c) + 0.15, rng, 2.5));
  }
  finishFoliageNormals(b, foliage, new THREE.Vector3(0, H * 0.6, 0), 0.4);
  const g = b.build({ wind: true });
  g.userData.height = H;
  return g;
}

export function createTreeGeometries() {
  const out = {};
  let seed = 11;
  for (const [name, P] of Object.entries(TREE_TYPES)) {
    seed += 13;
    if (P.pine) {
      out[name] = [meshPine(P, 0, seed), meshPine(P, 1, seed)];
    } else {
      const skel = buildSkeleton(P, mulberry32(seed));
      out[name] = [meshTree(P, skel, 0, seed), meshTree(P, skel, 1, seed)];
    }
  }
  return out;
}

/** A single blossom-laden branch used as foreground framing in the cinematic camera. */
export function createForegroundBranch() {
  const P = { ...TREE_TYPES.sakuraWeep, depth: 3, kids: [4, 3, 2], trunkRad: 0.05, trunkLen: 1.6, lean: 3.5, cards: [0, 4, 6], folFrom: 1, card: 0.6, gravity: [0, -0.15, -0.25], upBias: 0 };
  const skel = buildSkeleton(P, mulberry32(99));
  return meshTree(P, skel, 0, 99);
}

export function createTreeMaterial(atlas) {
  const mat = new THREE.MeshStandardMaterial({
    map: atlas, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide,
    roughness: 0.82, metalness: 0,
  });
  patchMaterial(mat, { wind: 0.22, flutter: 0.035, softNormals: true, translucency: 0.8 });
  const depth = makeWindDepthMaterial(atlas, 0.22, 0.42);
  return { mat, depth };
}

// ---------------------------------------------------------------------------------------------
export function createGrassGeometry() {
  const rng = mulberry32(5);
  const b = new GeoBuilder();
  const baseC = new THREE.Color('#2f4a1c'), tipC = new THREE.Color('#a4bf5a');
  const col = new THREE.Color();
  for (let i = 0; i < 11; i++) {
    const h = 0.35 + rng() * 0.4;
    const w = 0.035 + rng() * 0.025;
    const ox = (rng() - 0.5) * 0.45, oz = (rng() - 0.5) * 0.45;
    const ang = rng() * Math.PI;
    const ax = Math.cos(ang), az = Math.sin(ang);
    const lean = new THREE.Vector2(rng() - 0.5, rng() - 0.5).multiplyScalar(0.35);
    const rows = 4;
    const base = b.vertexCount;
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      const y = t * h;
      const bendX = lean.x * t * t, bendZ = lean.y * t * t;
      const ww = w * (1 - t * 0.92);
      col.copy(baseC).lerp(tipC, Math.pow(t, 0.8));
      const wind = t * t;
      b.vertex(ox + bendX - ax * ww, y, oz + bendZ - az * ww, 0, 1, 0, 0, t, col, wind);
      b.vertex(ox + bendX + ax * ww, y, oz + bendZ + az * ww, 0, 1, 0, 1, t, col, wind);
    }
    for (let r = 0; r < rows; r++) {
      const a = base + r * 2;
      b.quad(a, a + 1, a + 3, a + 2);
    }
  }
  return b.build({ wind: true });
}

export function createGrassMaterial() {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
  patchMaterial(mat, { wind: 0.28, translucency: 0.5 });
  return mat;
}

const rockNoise = createNoise2D(61);
export function createRockGeometry(seed) {
  const g = new THREE.SphereGeometry(1, 16, 11);
  const p = g.attributes.position;
  const rng = mulberry32(seed);
  const ox = rng() * 100, oy = rng() * 100;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n = rockNoise(v.x * 1.3 + ox, v.z * 1.3 + v.y * 0.7 + oy) * 0.22 + rockNoise(v.x * 3.1 + oy, v.y * 3.1 + ox) * 0.08;
    v.multiplyScalar(1 + n);
    v.y = v.y > -0.25 ? v.y * 0.68 : -0.25 * 0.68 + (v.y + 0.25) * 0.2;
    p.setXYZ(i, v.x * (1 + rng() * 0.02), v.y, v.z);
  }
  g.computeVertexNormals();
  const nrm = g.attributes.normal;
  const colors = new Float32Array(p.count * 3);
  const stone = new THREE.Color('#8a857b'), moss = new THREE.Color('#56702f'), wet = new THREE.Color('#4a463f');
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const ny = nrm.getY(i), y = p.getY(i);
    c.copy(stone).lerp(wet, THREE.MathUtils.smoothstep(-y, -0.1, 0.25));
    c.lerp(moss, THREE.MathUtils.smoothstep(ny, 0.45, 0.85) * 0.85);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.computeBoundingSphere();
  return g;
}

export function createRockMaterial(stoneTex) {
  const mat = new THREE.MeshStandardMaterial({ map: stoneTex, vertexColors: true, roughness: 0.88, metalness: 0 });
  patchMaterial(mat);
  return mat;
}

export { randRange };

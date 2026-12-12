// Infinite river: pooled 64 m chunks built ahead of the boat in time-sliced steps,
// recycled behind it. Each chunk = terrain + water strip + instanced trees/grass/rocks + props.
import * as THREE from 'three';
import { CHUNK_LENGTH } from '../config.js';
import { mulberry32, hashInt, createNoise2D, fbm, randRange, pickWeighted } from '../utils/math.js';
import { centerX, centerDX, halfWidth } from './riverPath.js';
import {
  heightAt, shoreDistance, heightFromShore,
  makeTerrainLayout, createTerrainGeometry, fillTerrainGeometry, createWaterGeometry, fillWaterGeometry,
} from './terrain.js';
import { LAYER_WATER, LAYER_NO_REFLECT } from './water.js';

const TREE_NAMES = ['sakuraArch', 'sakuraLarge', 'sakuraWeep', 'sakuraSmall', 'green', 'pine'];
const BANK_CAP = 26, FIELD_CAP = 150, GRASS_CAP = 1900, ROCK_CAP = 48, LANTERN_CAP = 16;
const clusterNoise = createNoise2D(515);
const fieldNoise = createNoise2D(616);

// second row, behind the riverside cherries that form the tunnel
const BANK_RULES = {
  sakuraWeep: { dd: [3.0, 6.0], scale: [0.85, 1.2], yawJitter: 0.35, river: true },
  sakuraLarge: { dd: [3.5, 9.0], scale: [0.85, 1.25], yawJitter: Math.PI, river: false },
  sakuraSmall: { dd: [3.0, 12], scale: [0.8, 1.3], yawJitter: Math.PI, river: false },
  pine: { dd: [6, 16], scale: [0.8, 1.15], yawJitter: Math.PI, river: false },
  green: { dd: [7, 18], scale: [0.8, 1.2], yawJitter: Math.PI, river: false },
};

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function setInstance(im, i, x, y, z, yaw, sx, sy, sz, tiltX = 0, tiltZ = 0) {
  _e.set(tiltX, yaw, tiltZ);
  _q.setFromEuler(_e);
  _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
  im.setMatrixAt(i, _m);
}

class Chunk {
  constructor(mgr) {
    this.mgr = mgr;
    this.index = -1;
    this.ready = false;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.origin = new THREE.Vector3();

    this.terrainGeo = createTerrainGeometry(mgr.layout);
    this.terrain = new THREE.Mesh(this.terrainGeo, mgr.assets.terrainMat);
    this.terrain.receiveShadow = true;
    this.waterGeo = createWaterGeometry(mgr.layout);
    this.water = new THREE.Mesh(this.waterGeo, mgr.assets.water.material);
    this.water.layers.set(LAYER_WATER);
    this.water.renderOrder = 2;
    this.group.add(this.terrain, this.water);

    const A = mgr.assets;
    const mk = (geo, cap, mat) => {
      const im = new THREE.InstancedMesh(geo, mat, cap);
      im.count = 0;
      im.castShadow = true; im.receiveShadow = true;
      this.group.add(im);
      return im;
    };
    this.trees = {};
    for (const name of TREE_NAMES) {
      const [hi, lo] = A.treeGeos[name];
      const t = {
        bankHi: mk(hi, BANK_CAP, A.treeMat), bankLo: mk(lo, BANK_CAP, A.treeMat), field: mk(lo, FIELD_CAP, A.treeMat),
      };
      for (const im of Object.values(t)) im.customDepthMaterial = A.treeDepth;
      t.field.layers.set(LAYER_NO_REFLECT); // meadow / hill trees are too far to matter in reflections
      this.trees[name] = t;
    }
    this.grass = mk(A.grassGeo, GRASS_CAP, A.grassMat);
    this.grass.castShadow = false;
    this.grass.layers.set(LAYER_NO_REFLECT);
    for (let i = 0; i < GRASS_CAP; i++) this.grass.setColorAt(i, _c.setRGB(1, 1, 1));
    this.rocks = A.rockGeos.map((g) => mk(g, ROCK_CAP, A.rockMat));
    for (const r of this.rocks) for (let i = 0; i < ROCK_CAP; i++) r.setColorAt(i, _c.setRGB(1, 1, 1));

    // riverside paper lanterns: all of a chunk's lanterns in three draws
    const LP = A.structures.postLanternParts();
    this.lanternFrame = mk(LP.frame, LANTERN_CAP, LP.frameMat);
    this.lanternPaper = mk(LP.paper, LANTERN_CAP, LP.paperMat);
    this.lanternPaper.castShadow = false;
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(LANTERN_CAP * 3), 3));
    this.lanternHalo = new THREE.Points(hg, LP.haloMat);
    this.lanternHalo.renderOrder = 3;
    this.group.add(this.lanternHalo);

    this.props = {};
    this.propUse = {};
    this.bridge = null;
    this.petalSources = [];
    this.exclusions = [];
    this.near = true;
  }

  getProp(name) {
    const list = (this.props[name] ||= []);
    const i = (this.propUse[name] ||= 0);
    if (!list[i]) {
      const g = this.mgr.assets.structures.instance(name);
      list[i] = g;
      this.group.add(g);
    }
    this.propUse[name] = i + 1;
    list[i].visible = true;
    return list[i];
  }

  resetProps() {
    for (const list of Object.values(this.props)) for (const g of list) g.visible = false;
    this.propUse = {};
    if (this.bridge) { this.group.remove(this.bridge); this.bridge = null; }
  }

  excluded(x, z, r) {
    for (const e of this.exclusions) if ((x - e.x) ** 2 + (z - e.z) ** 2 < (e.r + r) ** 2) return true;
    return false;
  }

  local(x, y, z) { return [x - this.origin.x, y, z - this.origin.z]; }

  /** Yaw that turns local -Z towards (dx, dz). */
  static faceYaw(dx, dz) { return Math.atan2(-dx, -dz); }

  *build(index) {
    this.ready = false;
    this.group.visible = false;
    this.index = index;
    const L = CHUNK_LENGTH;
    const s0 = index * L;
    this.origin.set(centerX(s0), 0, -s0);
    this.group.position.copy(this.origin);
    const rng = mulberry32(hashInt(index, 9173));
    const S = this.mgr.settings;

    fillTerrainGeometry(this.terrainGeo, this.mgr.layout, s0, this.origin);
    yield;
    fillWaterGeometry(this.waterGeo, this.mgr.layout, s0, this.origin);
    yield;

    // ---- props (decided first so vegetation can avoid them)
    this.resetProps();
    this.exclusions.length = 0;
    this.petalSources.length = 0;
    const A = this.mgr.assets;
    if (((index % 9) + 9) % 9 === 4) {
      const s = s0 + 30, z = -s, c = centerX(s), w = halfWidth(s);
      const span = 2 * (w + 4.5);
      const br = A.structures.bridge(span);
      const fx = centerDX(s), fz = -1;
      br.rotation.y = Chunk.faceYaw(fx, fz); // local -Z downstream, so the span (local X) crosses the river
      br.position.set(...this.local(c, 0, z));
      this.group.add(br);
      this.bridge = br;
      this.exclusions.push({ x: c - w - 4, z, r: 6 }, { x: c + w + 4, z, r: 6 });
    }
    if (rng() < 0.45) {
      const side = rng() < 0.5 ? -1 : 1;
      const s = s0 + 10 + rng() * 44, z = -s, c = centerX(s), w = halfWidth(s);
      const kind = rng() < 0.7 ? 'minka' : 'kura';
      const x = c + side * (w + 10 + rng() * 5);
      if (!this.excluded(x, z, 6)) {
        const house = this.getProp(kind);
        const yaw = Chunk.faceYaw(-side, 0) + (rng() - 0.5) * 0.3;
        house.position.set(...this.local(x, heightAt(x, z) - 0.15, z));
        house.rotation.set(0, yaw, 0);
        this.exclusions.push({ x, z, r: 6.5 });
        if (rng() < 0.75) {
          const jx = c + side * (w + 2.2);
          const jetty = this.getProp('jetty');
          jetty.position.set(...this.local(jx, 0, z + (rng() - 0.5) * 4));
          jetty.rotation.set(0, Chunk.faceYaw(-side, 0), 0);
          this.exclusions.push({ x: jx, z, r: 3 });
        }
        const lx = c + side * (w + 5), lz = z + 5;
        const lan = this.getProp('lantern');
        lan.position.set(...this.local(lx, heightAt(lx, lz) - 0.05, lz));
        lan.rotation.set(0, rng() * 6, 0);
        this.exclusions.push({ x: lx, z: lz, r: 1.2 });
      }
    }
    if (rng() < 0.2) {
      const side = rng() < 0.5 ? -1 : 1;
      const s = s0 + 8 + rng() * 48, z = -s, c = centerX(s), w = halfWidth(s);
      const x = c + side * (w + 5 + rng() * 3);
      if (!this.excluded(x, z, 5)) {
        const t = this.getProp('torii');
        t.position.set(...this.local(x, heightAt(x, z) - 0.1, z));
        t.rotation.set(0, Chunk.faceYaw(-side, 0), 0);
        for (const dz of [-3.2, 3.2]) {
          const lan = this.getProp('lantern');
          lan.position.set(...this.local(x - side * 1.5, heightAt(x - side * 1.5, z + dz) - 0.05, z + dz));
        }
        this.exclusions.push({ x, z, r: 5 });
      }
    }
    if (rng() < 0.3) {
      const side = rng() < 0.5 ? -1 : 1;
      const s = s0 + rng() * L, z = -s, x = centerX(s) + side * (halfWidth(s) + 2.5 + rng() * 2);
      if (!this.excluded(x, z, 1.5)) {
        const lan = this.getProp('lantern');
        lan.position.set(...this.local(x, heightAt(x, z) - 0.05, z));
        lan.rotation.set(0, rng() * 6, 0);
        this.exclusions.push({ x, z, r: 1.2 });
      }
    }
    // paper lanterns on posts along both banks, staggered
    let li = 0;
    const haloPos = this.lanternHalo.geometry.attributes.position;
    const haloY = A.structures.postLanternParts().haloY;
    for (const side of [-1, 1]) {
      for (let s = s0 + (side > 0 ? 4 : 12) + rng() * 3; s < s0 + L && li < LANTERN_CAP; s += 15 + rng() * 5) {
        const z = -s, x = centerX(s) + side * (halfWidth(s) + 1.3 + rng() * 0.6);
        if (shoreDistance(x, z) < 0.4 || this.excluded(x, z, 1.5)) continue;
        const lp = this.local(x, heightAt(x, z) - 0.08, z);
        setInstance(this.lanternFrame, li, lp[0], lp[1], lp[2], rng() * 0.6 - 0.3 + (side > 0 ? Math.PI : 0), 1, 1, 1);
        this.lanternPaper.setMatrixAt(li, _m);
        haloPos.setXYZ(li, lp[0], lp[1] + haloY, lp[2]);
        li++;
        this.exclusions.push({ x, z, r: 0.9 });
      }
    }
    for (const im of [this.lanternFrame, this.lanternPaper]) {
      im.count = li;
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
    }
    haloPos.needsUpdate = true;
    this.lanternHalo.geometry.setDrawRange(0, li);
    this.lanternHalo.geometry.computeBoundingSphere();
    this.lanternHalo.visible = li > 0;
    yield;

    // ---- the blossom tunnel: old cherries at the water's edge leaning over the stream
    const bank = {}, field = {};
    for (const n of TREE_NAMES) { bank[n] = 0; field[n] = 0; }
    const density = S.treeDensity;
    for (const side of [-1, 1]) {
      let s = s0 + rng() * 4;
      while (s < s0 + L) {
        const z = -s, c = centerX(s), w = halfWidth(s);
        let x = c + side * (w + randRange(rng, 0.2, 1.4));
        let sd = shoreDistance(x, z);
        for (let k = 0; k < 5 && sd < 0.15; k++) { x += side * 0.5; sd = shoreDistance(x, z); }
        if (bank.sakuraArch < BANK_CAP && !this.excluded(x, z, 2.2)) {
          const h = heightFromShore(x, z, sd);
          const sc = randRange(rng, 1.05, 1.4) * (w > 8 ? 1.12 : 1);
          const yaw = (side > 0 ? Math.PI : 0) + (rng() - 0.5) * 0.8;
          const lp = this.local(x, h - 0.2, z);
          const t = this.trees.sakuraArch;
          setInstance(t.bankHi, bank.sakuraArch, lp[0], lp[1], lp[2], yaw, sc * (0.9 + rng() * 0.2), sc, sc * (0.9 + rng() * 0.2));
          t.bankLo.setMatrixAt(bank.sakuraArch, _m);
          bank.sakuraArch++;
          const ht = A.treeGeos.sakuraArch[0].userData.height * sc;
          this.petalSources.push({ x: x - side * 3.5 * sc, y: h + ht * 0.75, z, r: ht * 0.5 });
        }
        s += (5.2 + rng() * 3.2) / Math.max(0.5, density);
      }
    }
    yield;

    // ---- trees along both banks
    for (const side of [-1, 1]) {
      let s = s0 + rng() * 5;
      while (s < s0 + L) {
        const cl = clusterNoise(s * 0.017, side * 13.3);
        const step = (3.2 + rng() * 5) / Math.max(0.4, density) + (cl < 0 ? 4 : 0);
        if (cl < -0.38) { s += step; continue; }
        const type = pickWeighted(rng, [['sakuraWeep', 2.4], ['sakuraLarge', 3.6], ['sakuraSmall', 2.4], ['pine', 0.8], ['green', 0.7]]);
        const R = BANK_RULES[type];
        const z = -s, c = centerX(s), w = halfWidth(s);
        let x = c + side * (w + randRange(rng, R.dd[0], R.dd[1]));
        let sd = shoreDistance(x, z);
        for (let k = 0; k < 5 && sd < 0.3; k++) { x += side * 0.8; sd = shoreDistance(x, z); }
        if (bank[type] < BANK_CAP && !this.excluded(x, z, 3)) {
          const h = heightFromShore(x, z, sd);
          const towardRiver = side > 0 ? Math.PI : 0;
          const yaw = R.river ? towardRiver + (rng() - 0.5) * 2 * R.yawJitter : rng() * Math.PI * 2;
          const sc = randRange(rng, R.scale[0], R.scale[1]);
          const lp = this.local(x, h - 0.15, z);
          const t = this.trees[type];
          const sx = sc * (0.9 + rng() * 0.2);
          setInstance(t.bankHi, bank[type], lp[0], lp[1], lp[2], yaw, sx, sc, sc * (0.9 + rng() * 0.2));
          t.bankLo.setMatrixAt(bank[type], _m);
          bank[type]++;
          if (type.startsWith('sakura')) {
            const ht = A.treeGeos[type][0].userData.height * sc;
            const lean = type === 'sakuraWeep' ? -side * 2.5 * sc : 0;
            this.petalSources.push({ x: x + lean, y: h + ht * 0.65, z, r: ht * 0.45 });
          }
        }
        s += step;
      }
    }
    yield;

    // ---- trees spread over the meadows and hills
    const fieldTarget = Math.round(70 * density);
    let placed = 0;
    for (let a = 0; a < fieldTarget * 4 && placed < fieldTarget; a++) {
      const s = s0 + rng() * L, z = -s, c = centerX(s), w = halfWidth(s);
      const side = rng() < 0.5 ? -1 : 1;
      const dd = 9 + Math.pow(rng(), 1.35) * 175;
      const x = c + side * (w + dd);
      const dens = fbm(fieldNoise, x * 0.012, z * 0.012, 3);
      if (dens + rng() * 0.55 < 0.18) continue;
      if (this.excluded(x, z, 4)) continue;
      const type = pickWeighted(rng, dd > 60
        ? [['green', 3], ['pine', 3.5], ['sakuraLarge', 1.4], ['sakuraSmall', 0.6]]
        : [['green', 2.5], ['pine', 2], ['sakuraLarge', 2.2], ['sakuraSmall', 1.6]]);
      if (field[type] >= FIELD_CAP) continue;
      const sc = randRange(rng, 0.85, 1.35) * (dd > 60 ? 1.25 : 1);
      const lp = this.local(x, heightAt(x, z) - 0.25, z);
      setInstance(this.trees[type].field, field[type]++, lp[0], lp[1], lp[2], rng() * 6.283, sc, sc * randRange(rng, 0.9, 1.1), sc);
      placed++;
    }
    for (const n of TREE_NAMES) {
      const t = this.trees[n];
      t.bankHi.count = t.bankLo.count = bank[n];
      t.field.count = field[n];
      for (const im of [t.bankHi, t.bankLo, t.field]) {
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
      }
    }
    yield;

    // ---- grass, reeds and wild meadow tufts
    const gTarget = Math.min(GRASS_CAP, Math.round(1150 * S.grassDensity));
    let gi = 0;
    for (let a = 0; a < gTarget * 1.6 && gi < gTarget; a++) {
      const s = s0 + rng() * L, z = -s, c = centerX(s), w = halfWidth(s);
      const side = rng() < 0.5 ? -1 : 1;
      const reed = rng() < 0.16;
      const dd = reed ? -0.4 + rng() * 2.2 : 0.2 + Math.pow(rng(), 1.8) * 48;
      const x = c + side * (w + dd);
      const sd = shoreDistance(x, z);
      if (sd < (reed ? -0.8 : 0.2)) continue;
      if (this.excluded(x, z, 0.5)) continue;
      const h = heightFromShore(x, z, sd);
      const lp = this.local(x, h - 0.03, z);
      if (reed) {
        setInstance(this.grass, gi, lp[0], lp[1], lp[2], rng() * 6.28, 0.55, randRange(rng, 2.2, 3.4), 0.55);
        this.grass.setColorAt(gi, _c.setRGB(1.05, 1.0, 0.62));
      } else {
        const sc = randRange(rng, 0.8, 1.45);
        setInstance(this.grass, gi, lp[0], lp[1], lp[2], rng() * 6.28, sc, sc * randRange(rng, 0.8, 1.3), sc);
        const v = 0.8 + rng() * 0.35;
        this.grass.setColorAt(gi, _c.setRGB(v * (0.95 + rng() * 0.15), v, v * 0.85));
      }
      gi++;
    }
    this.grass.count = gi;
    this.grass.instanceMatrix.needsUpdate = true;
    if (this.grass.instanceColor) this.grass.instanceColor.needsUpdate = true;
    this.grass.computeBoundingSphere();
    yield;

    // ---- rocks along the shore, a few boulders in the stream
    const rc = [0, 0];
    const addRock = (x, y, z, sc) => {
      const k = rng() < 0.5 ? 0 : 1;
      if (rc[k] >= ROCK_CAP) return;
      const lp = this.local(x, y, z);
      setInstance(this.rocks[k], rc[k], lp[0], lp[1], lp[2], rng() * 6.28, sc * randRange(rng, 0.8, 1.3), sc * randRange(rng, 0.7, 1.1), sc * randRange(rng, 0.8, 1.3), (rng() - 0.5) * 0.3, (rng() - 0.5) * 0.3);
      const g = 0.85 + rng() * 0.25;
      this.rocks[k].setColorAt(rc[k], _c.setRGB(g, g * (0.97 + rng() * 0.05), g * 0.95));
      rc[k]++;
    };
    const shoreRocks = 16 + Math.floor(rng() * 14);
    for (let i = 0; i < shoreRocks; i++) {
      const s = s0 + rng() * L, z = -s, c = centerX(s), w = halfWidth(s);
      const side = rng() < 0.5 ? -1 : 1;
      const x = c + side * (w + randRange(rng, -1.0, 1.6));
      const sc = randRange(rng, 0.25, 0.85) * (rng() < 0.15 ? 1.8 : 1);
      if (this.excluded(x, z, sc)) continue;
      addRock(x, heightAt(x, z) - sc * 0.15, z, sc);
    }
    const boulders = Math.floor(rng() * 3);
    for (let i = 0; i < boulders; i++) {
      const s = s0 + rng() * L, z = -s, c = centerX(s), w = halfWidth(s);
      const side = rng() < 0.5 ? -1 : 1;
      const x = c + side * (w - randRange(rng, 1.5, 4.2));
      addRock(x, heightAt(x, z) + 0.1, z, randRange(rng, 0.8, 1.4));
    }
    for (let i = 0; i < 6; i++) {
      const s = s0 + rng() * L, z = -s, c = centerX(s), w = halfWidth(s);
      const side = rng() < 0.5 ? -1 : 1;
      const x = c + side * (w + randRange(rng, 6, 40));
      if (this.excluded(x, z, 1)) continue;
      addRock(x, heightAt(x, z) - 0.2, z, randRange(rng, 0.4, 1.2));
    }
    this.rocks.forEach((r, k) => {
      r.count = rc[k];
      r.instanceMatrix.needsUpdate = true;
      if (r.instanceColor) r.instanceColor.needsUpdate = true;
      r.computeBoundingSphere();
    });

    this.ready = true;
    this.group.visible = true;
    this.applyLOD(this.near, true);
  }

  applyLOD(near, force = false) {
    if (!force && near === this.near) return;
    this.near = near;
    for (const n of TREE_NAMES) {
      const t = this.trees[n];
      t.bankHi.visible = near && t.bankHi.count > 0;
      t.bankLo.visible = !near && t.bankLo.count > 0;
      t.field.visible = t.field.count > 0;
    }
  }

  setGrassVisible(v) { this.grass.visible = v && this.grass.count > 0; }

  dispose() {
    this.terrainGeo.dispose();
    this.waterGeo.dispose();
    this.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); });
    this.group.removeFromParent();
  }
}

export class ChunkManager {
  constructor(assets, settings) {
    this.assets = assets;
    this.settings = settings;
    this.root = new THREE.Group();
    this.chunks = new Map();
    this.pool = [];
    this.jobs = [];
    this.layout = makeTerrainLayout(settings.water === 'low' ? 'low' : 'high');
  }

  range(boatS) {
    const ib = Math.floor(boatS / CHUNK_LENGTH);
    const ahead = this.settings.viewDistance;
    const behind = ahead >= 7 ? 4 : 3;
    return [ib - behind, ib + ahead, ib];
  }

  acquire() {
    const c = this.pool.pop() || new Chunk(this);
    this.root.add(c.group);
    return c;
  }

  /** Recycle chunks out of range and queue missing ones (nearest first). */
  plan(boatS) {
    const [a, b, ib] = this.range(boatS);
    for (const [i, c] of this.chunks) {
      if (i < a - 1 || i > b + 1) {
        this.chunks.delete(i);
        this.jobs = this.jobs.filter((j) => j.chunk !== c);
        c.group.visible = false;
        c.ready = false;
        this.pool.push(c);
      }
    }
    const missing = [];
    for (let i = a; i <= b; i++) if (!this.chunks.has(i)) missing.push(i);
    missing.sort((x, y) => Math.abs(x - ib) - Math.abs(y - ib));
    for (const i of missing) {
      const c = this.acquire();
      this.chunks.set(i, c);
      this.jobs.push({ chunk: c, gen: c.build(i) });
    }
    const grassRange = this.settings.viewDistance >= 7 ? 2 : 1;
    for (const [i, c] of this.chunks) {
      c.applyLOD(Math.abs(i - ib) <= 1);
      c.setGrassVisible(Math.abs(i - ib) <= grassRange);
    }
  }

  /** Advance pending builds within a time budget (ms). */
  update(boatS, budgetMs = 4) {
    this.plan(boatS);
    const t0 = performance.now();
    while (this.jobs.length && performance.now() - t0 < budgetMs) {
      const job = this.jobs[0];
      if (job.gen.next().done) this.jobs.shift();
    }
  }

  buildAllSync(boatS, onProgress) {
    this.plan(boatS);
    const total = this.jobs.length;
    let done = 0;
    while (this.jobs.length) {
      const job = this.jobs.shift();
      while (!job.gen.next().done) { /* build fully */ }
      done++;
      if (onProgress) onProgress(done / total);
    }
  }

  isReady(i) { const c = this.chunks.get(i); return !!(c && c.ready); }

  /** Rebuild everything (quality / density change). */
  rebuild(settings, boatS) {
    this.settings = settings;
    const layout = makeTerrainLayout(settings.water === 'low' ? 'low' : 'high');
    const layoutChanged = layout.rows !== this.layout.rows || layout.cols.length !== this.layout.cols.length;
    const all = [...this.chunks.values(), ...this.pool];
    this.chunks.clear();
    this.jobs = [];
    if (layoutChanged) {
      for (const c of all) c.dispose();
      this.pool = [];
      this.layout = layout;
    } else {
      for (const c of all) { c.group.visible = false; c.ready = false; }
      this.pool = all;
    }
    this.buildAllSync(boatS);
  }

  petalSources(out, px, pz, radius) {
    out.length = 0;
    for (const c of this.chunks.values()) {
      if (!c.ready) continue;
      for (const p of c.petalSources) if ((p.x - px) ** 2 + (p.z - pz) ** 2 < radius * radius) out.push(p);
    }
    return out;
  }
}

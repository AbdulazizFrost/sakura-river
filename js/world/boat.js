// Traditional wooden river boat and its boatman, both modelled procedurally.
// The boatman pushes the boat with a long bamboo pole; arms follow the pole via 2-bone IK.
import * as THREE from 'three';
import { GeoBuilder, limbGeometry, placeBetween, makeMatrix } from '../utils/geometry.js';
import { smoothstep, damp, clamp, createNoise1D } from '../utils/math.js';
import { patchMaterial } from './atmosphere.js';
import { centerX, boatOffset } from './riverPath.js';

const WHITE = new THREE.Color(1, 1, 1);
const L = 9;            // hull length
const STAND_T = 0.88;   // where the boatman stands (0 bow .. 1 stern)
const STAND_Z = -L / 2 + STAND_T * L;
const STAND_Y = 0.24;
// pole stroke: phase u in [0,1); the tip is planted in the riverbed for PUSH0 <= u < PUSH1
const STROKE = 5.0;     // seconds per stroke at normal speed
const PUSH0 = 0.14, PUSH1 = 0.5;
const PUSH_FORCE = 1.15; // peak acceleration from the push (m/s^2)
const DRAG = 0.16;      // water drag (1/s): the boat glides between pushes
const TIP_X = 1.6;      // how far out to the side the pole works
const TIP_DEPTH = -1.4; // riverbed under the pole
const PLANT = new THREE.Vector3(TIP_X, TIP_DEPTH, STAND_Z - 0.3);
// the imported boatman stands a little to the pole side, turned toward it
const MAN_POS = new THREE.Vector3(0.25, STAND_Y, STAND_Z);
const GUNWALE = { y: 0.63, x: 0.87 };   // the pole must pass outside the rail (pole radius included)
const MAN_YAW = -1.35;

function section(t) {
  const wTop = 0.82 * Math.pow(smoothstep(0, 0.38, t), 0.55) * (1 - 0.18 * smoothstep(0.8, 1, t));
  const wBot = wTop * 0.62;
  const yTop = 0.62 + 0.55 * Math.pow(1 - smoothstep(0, 0.32, t), 2) + 0.1 * smoothstep(0.85, 1, t);
  const yBot = -0.16 + 0.5 * Math.pow(1 - smoothstep(0, 0.25, t), 2) + 0.05 * smoothstep(0.9, 1, t);
  return { wTop, wBot, yTop, yBot };
}

function sectionPoints(t) {
  const { wTop, wBot, yTop, yBot } = section(t);
  const x1 = wBot + (wTop - wBot) * 0.45, y1 = yBot + (yTop - yBot) * 0.3;
  return [[-wTop, yTop], [-x1, y1], [-wBot, yBot + 0.03], [0, yBot], [wBot, yBot + 0.03], [x1, y1], [wTop, yTop]];
}

function halfWidthAt(t, y) {
  const pts = sectionPoints(t);
  for (let k = 3; k < pts.length - 1; k++) {
    const [xa, ya] = pts[k], [xb, yb] = pts[k + 1];
    if (y >= ya && y <= yb) return xa + (xb - xa) * ((y - ya) / Math.max(1e-5, yb - ya));
  }
  return pts[pts.length - 1][0];
}

const zAt = (t) => -L / 2 + t * L;

function hullGeometry() {
  const N = 56, K = 7;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const pts = sectionPoints(t);
    let arc = 0;
    for (let k = 0; k < K; k++) {
      if (k > 0) arc += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      pos.push(pts[k][0], pts[k][1], zAt(t));
      uv.push(t * L / 2.4, arc / 0.55);
    }
  }
  for (let i = 0; i < N; i++) {
    for (let k = 0; k < K - 1; k++) {
      const a = i * K + k, b = a + 1, c = a + K, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  // transom
  const base = pos.length / 3;
  const pts = sectionPoints(1);
  const sec = section(1);
  pos.push(0, (sec.yTop + sec.yBot) / 2, L / 2); uv.push(0.5, 0.5);
  for (const [x, y] of pts) { pos.push(x, y, L / 2); uv.push(x + 0.5, y); }
  for (let k = 0; k < K - 1; k++) idx.push(base, base + 1 + k, base + 2 + k);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function stripGeometry(t0, t1, y, n = 30, inset = 0.03) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + ((t1 - t0) * i) / n;
    const w = Math.max(0.02, halfWidthAt(t, y) - inset);
    pos.push(-w, y, zAt(t), w, y, zAt(t));
    uv.push(0, (t * L) / 2, 1.6 * w, (t * L) / 2);
  }
  for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function solveIK(S, H, a, b, hint, outE, outH) {
  const d = new THREE.Vector3().subVectors(H, S);
  let dist = d.length();
  const dir = d.multiplyScalar(1 / Math.max(dist, 1e-5));
  dist = clamp(dist, 0.08, a + b - 0.002);
  outH.copy(S).addScaledVector(dir, dist);
  const cosA = clamp((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  const perp = hint.clone().addScaledVector(dir, -hint.dot(dir)).normalize();
  outE.copy(S).addScaledVector(dir, a * cosA).addScaledVector(perp, a * sinA);
}

export class Boat {
  constructor(tex) {
    const std = (o) => patchMaterial(new THREE.MeshStandardMaterial({ metalness: 0, ...o }));
    this.mats = {
      hull: std({ map: tex.hullWood, roughness: 0.7, side: THREE.DoubleSide }),
      floor: std({ map: tex.deckWood, roughness: 0.8 }),
      dark: std({ map: tex.woodDark, roughness: 0.65, color: '#8c7766' }),
      straw: std({ map: tex.straw, roughness: 0.95, side: THREE.DoubleSide }),
      bamboo: std({ color: '#b39a5c', roughness: 0.45 }),
      rope: std({ color: '#7a6446', roughness: 0.95 }),
      lantern: new THREE.MeshStandardMaterial({ map: tex.lantern, emissive: new THREE.Color('#ffb46a'), emissiveIntensity: 0.55, roughness: 0.8, side: THREE.DoubleSide }),
      skin: std({ color: '#d7a185', roughness: 0.62 }),
      fabric: std({ map: tex.fabric, roughness: 0.9, side: THREE.DoubleSide }),
      under: std({ color: '#e6dfd1', roughness: 0.9 }),
      obi: std({ color: '#7b3b2b', roughness: 0.8 }),
      legs: std({ color: '#3b3733', roughness: 0.9 }),
      tabi: std({ color: '#e9e3d6', roughness: 0.9 }),
      hair: std({ color: '#1d1916', roughness: 0.7 }),
      eye: std({ color: '#141010', roughness: 0.3 }),
      lip: std({ color: '#a8665a', roughness: 0.6 }),
      cord: std({ color: '#3a2c22', roughness: 0.9 }),
    };
    patchMaterial(this.mats.lantern);

    this.group = new THREE.Group();   // path-space position + heading
    this.body = new THREE.Group();    // bobbing
    this.group.add(this.body);
    this.buildHull();
    this.buildBoatman();

    this.s = 30;
    this.speed = 1.5;
    this.accel = 0;
    this.phase = 0.0;
    this.tip = PLANT.clone().add(new THREE.Vector3(0, 1.6, -0.3));
    this.tipPrev = this.tip.clone();
    this.tipVel = new THREE.Vector3(0, 0, 1.5);
    this._inv = new THREE.Matrix4();
    this.anchor = null;
    this.returnPath = null;
    this.yaw = 0;
    this.time = 0;
    this.forward = new THREE.Vector3(0, 0, -1);
    this.pushPulse = 0;
    this.prevTipY = -1;
    this.events = [];
    this.noise = createNoise1D(321);
    this.placeOnPath(true);
  }

  add(mesh, shadow = true) {
    mesh.castShadow = shadow; mesh.receiveShadow = true;
    this.body.add(mesh);
    return mesh;
  }

  buildHull() {
    const M = this.mats;
    this.add(new THREE.Mesh(hullGeometry(), M.hull));
    this.add(new THREE.Mesh(stripGeometry(0.1, 0.985, 0.08), M.floor));
    this.add(new THREE.Mesh(stripGeometry(0.83, 0.985, STAND_Y, 8, 0.05), M.floor));
    const dark = new GeoBuilder();
    // gunwales
    for (const side of [-1, 1]) {
      const pts = [], radii = [];
      for (let i = 0; i <= 40; i++) {
        const t = 0.015 + (i / 40) * 0.985;
        const s = section(t);
        pts.push(new THREE.Vector3(side * s.wTop, s.yTop + 0.02, zAt(t)));
        radii.push(0.045);
      }
      dark.addTube(pts, radii, 6, WHITE, { vScale: 0.4 });
    }
    // thwarts and stern platform edge
    for (const t of [0.3, 0.7]) {
      const s = section(t);
      const y = s.yTop - 0.1;
      const w = halfWidthAt(t, y) * 2;
      dark.addGeometry(new THREE.BoxGeometry(w, 0.06, 0.26), makeMatrix(0, y, zAt(t)), WHITE);
    }
    {
      const t = 0.83, w = halfWidthAt(t, STAND_Y) * 2;
      dark.addGeometry(new THREE.BoxGeometry(w, 0.16, 0.08), makeMatrix(0, STAND_Y - 0.08, zAt(t)), WHITE);
    }
    // bow stem
    dark.addGeometry(new THREE.BoxGeometry(0.09, 0.75, 0.12), makeMatrix(0, 1.05, zAt(0.01) + 0.04, -0.35), WHITE);
    // ribs visible inside
    for (let i = 1; i < 9; i++) {
      const t = 0.12 + i * 0.095;
      const s = section(t);
      const pts = [];
      for (const y of [s.yTop - 0.03, (s.yTop + 0.08) / 2, 0.09]) pts.push(new THREE.Vector3(-halfWidthAt(t, y) + 0.03, y, zAt(t)));
      pts.push(new THREE.Vector3(0, 0.085, zAt(t)));
      for (const y of [0.09, (s.yTop + 0.08) / 2, s.yTop - 0.03]) pts.push(new THREE.Vector3(halfWidthAt(t, y) - 0.03, y, zAt(t)));
      dark.addTube(pts, pts.map(() => 0.025), 4, WHITE);
    }
    this.add(new THREE.Mesh(dark.build(), M.dark));

    // woven canopy (tomaya) over the middle of the boat
    const straw = new GeoBuilder();
    {
      const t0 = 0.4, t1 = 0.6, n = 10, m = 14;
      const pos = [], uv = [], idx = [];
      for (let i = 0; i <= n; i++) {
        const t = t0 + ((t1 - t0) * i) / n;
        const s = section(t);
        const R = s.wTop + 0.03;
        for (let j = 0; j <= m; j++) {
          const a = (j / m) * Math.PI;
          pos.push(Math.cos(a) * R, s.yTop + Math.sin(a) * 0.95, zAt(t));
          uv.push(j / m * 2, i / n * 2);
        }
      }
      for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
        const a = i * (m + 1) + j, b = a + 1, c = a + m + 1, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      straw.addGeometry(g, new THREE.Matrix4(), WHITE);
      // rice bales
      for (const [t, x] of [[0.22, -0.18], [0.24, 0.22], [0.29, 0.0]]) {
        const bale = new THREE.CylinderGeometry(0.22, 0.22, 0.62, 14);
        straw.addGeometry(bale, makeMatrix(x, 0.3 + (t === 0.29 ? 0.3 : 0), zAt(t), 0, 0, Math.PI / 2), WHITE);
      }
    }
    this.add(new THREE.Mesh(straw.build(), M.straw));

    const bamboo = new GeoBuilder();
    for (const t of [0.4, 0.5, 0.6]) {
      const s = section(t);
      const R = s.wTop + 0.05;
      const pts = [];
      for (let j = 0; j <= 12; j++) { const a = (j / 12) * Math.PI; pts.push(new THREE.Vector3(Math.cos(a) * R, s.yTop + Math.sin(a) * 0.97, zAt(t))); }
      bamboo.addTube(pts, pts.map(() => 0.025), 5, WHITE);
    }
    // lantern pole at the bow
    const lp = [new THREE.Vector3(0, 0.9, zAt(0.06)), new THREE.Vector3(0, 1.6, zAt(0.0) - 0.1), new THREE.Vector3(0, 2.05, zAt(0) - 0.55)];
    bamboo.addTube(lp, [0.03, 0.025, 0.02], 6, WHITE);
    this.add(new THREE.Mesh(bamboo.build(), M.bamboo));

    const rope = new GeoBuilder();
    for (const [t, x] of [[0.22, -0.18], [0.24, 0.22], [0.29, 0.0]]) {
      for (const off of [-0.2, 0.2]) {
        const tor = new THREE.TorusGeometry(0.225, 0.015, 6, 18);
        rope.addGeometry(tor, makeMatrix(x + off, 0.3 + (t === 0.29 ? 0.3 : 0), zAt(t), 0, Math.PI / 2, 0), WHITE);
      }
    }
    const coil = new THREE.TorusGeometry(0.16, 0.035, 6, 20);
    rope.addGeometry(coil, makeMatrix(0.1, 0.14, zAt(0.13), Math.PI / 2), WHITE);
    rope.addGeometry(coil, makeMatrix(0.1, 0.2, zAt(0.13), Math.PI / 2, 0, 0, 0.85), WHITE);
    this.add(new THREE.Mesh(rope.build(), M.rope));

    // wooden box near the stern
    const crate = this.add(new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.34, 0.42), M.dark));
    crate.position.set(-0.15, 0.25, zAt(0.74));
    crate.rotation.y = 0.15;

    // swinging paper lantern
    this.lanternPivot = new THREE.Group();
    this.lanternPivot.position.copy(lp[2]);
    this.body.add(this.lanternPivot);
    const cord = new THREE.Mesh(limbGeometry(0.006, 0.006, 4), M.cord);
    cord.scale.y = 0.22; cord.position.y = -0.22;
    const lantern = new THREE.Mesh(new THREE.SphereGeometry(0.16, 18, 12), M.lantern);
    lantern.scale.set(1, 1.35, 1);
    lantern.position.y = -0.42;
    const capT = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.05, 12), M.cord);
    capT.position.y = -0.22;
    const capB = capT.clone(); capB.position.y = -0.63;
    this.lanternPivot.add(cord, lantern, capT, capB);
    for (const m of this.lanternPivot.children) m.castShadow = true;
    this.lanternLight = new THREE.PointLight('#ffb066', 0.9, 6, 2);
    this.lanternLight.position.y = -0.42;
    this.lanternPivot.add(this.lanternLight);
  }

  buildBoatman() {
    const M = this.mats;
    const root = (this.man = new THREE.Group());
    root.position.set(0, STAND_Y, STAND_Z);
    this.body.add(root);
    const part = (geo, mat, parent, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    // legs + feet (fixed stance: left foot forward, right foot back)
    this.feet = [];
    for (const [sx, fz] of [[-1, -0.13], [1, 0.15]]) {
      const leg = part(limbGeometry(0.058, 0.05, 10), M.legs, root);
      placeBetween(leg, new THREE.Vector3(sx * 0.11, 0.5, fz * 0.6), new THREE.Vector3(sx * 0.125, 0.07, fz));
      const foot = part(new THREE.BoxGeometry(0.095, 0.07, 0.25), M.tabi, root, sx * 0.125, 0.035, fz - 0.06);
      foot.rotation.y = sx * 0.12;
      const sole = part(new THREE.BoxGeometry(0.11, 0.02, 0.27), M.straw, root, sx * 0.125, 0.0, fz - 0.06);
      sole.rotation.y = sx * 0.12;
    }

    // pelvis + hakama-like lower garment
    this.pelvis = new THREE.Group();
    this.pelvis.position.y = 0.92;
    root.add(this.pelvis);
    const skirtPts = [[0.16, 0.07], [0.172, 0.0], [0.2, -0.18], [0.225, -0.38], [0.235, -0.5]].map(([r, y]) => new THREE.Vector2(r, y));
    const skirt = part(new THREE.LatheGeometry(skirtPts, 22), M.fabric, this.pelvis);
    skirt.scale.z = 0.8;

    // torso
    this.torso = new THREE.Group();
    this.torso.position.y = 0.03;
    this.pelvis.add(this.torso);
    const torsoPts = [[0.165, 0.0], [0.178, 0.12], [0.198, 0.3], [0.192, 0.42], [0.15, 0.5], [0.06, 0.545]].map(([r, y]) => new THREE.Vector2(r, y));
    const chest = part(new THREE.LatheGeometry(torsoPts, 22), M.fabric, this.torso);
    chest.scale.z = 0.72;
    const obi = part(new THREE.CylinderGeometry(0.181, 0.181, 0.13, 22, 1, true), M.obi, this.torso, 0, 0.04, 0);
    obi.scale.z = 0.75;
    part(new THREE.BoxGeometry(0.12, 0.08, 0.06), M.obi, this.torso, 0, 0.05, 0.14);
    for (const sx of [-1, 1]) {
      const lap = part(new THREE.BoxGeometry(0.035, 0.3, 0.012), M.under, this.torso, sx * 0.045, 0.38, -0.128);
      lap.rotation.set(-0.25, 0, sx * 0.42);
    }
    this.shoulders = [new THREE.Object3D(), new THREE.Object3D()];
    this.shoulders[0].position.set(-0.2, 0.455, 0.0);
    this.shoulders[1].position.set(0.2, 0.455, 0.0);
    this.torso.add(...this.shoulders);
    for (const s of this.shoulders) part(new THREE.SphereGeometry(0.085, 12, 10), M.fabric, s);

    // neck + head
    part(limbGeometry(0.048, 0.044, 10), M.skin, this.torso, 0, 0.5, 0).scale.y = 0.12;
    this.head = new THREE.Group();
    this.head.position.y = 0.6;
    this.torso.add(this.head);
    const skull = part(new THREE.SphereGeometry(0.104, 24, 18), M.skin, this.head, 0, 0.11, 0);
    skull.scale.set(0.9, 1.1, 1.0);
    const jaw = part(new THREE.SphereGeometry(0.07, 16, 12), M.skin, this.head, 0, 0.055, -0.03);
    jaw.scale.set(1, 0.8, 1.05);
    for (const sx of [-1, 1]) {
      const eye = part(new THREE.SphereGeometry(0.014, 10, 8), M.eye, this.head, sx * 0.035, 0.122, -0.091);
      eye.scale.set(1.6, 0.6, 0.6);
      const brow = part(new THREE.BoxGeometry(0.04, 0.009, 0.012), M.hair, this.head, sx * 0.036, 0.146, -0.094);
      brow.rotation.z = sx * -0.15;
      const ear = part(new THREE.SphereGeometry(0.022, 10, 8), M.skin, this.head, sx * 0.093, 0.112, 0.005);
      ear.scale.set(0.45, 1, 0.75);
    }
    const nose = part(new THREE.SphereGeometry(0.017, 10, 8), M.skin, this.head, 0, 0.1, -0.104);
    nose.scale.set(0.9, 1.1, 1.1);
    part(new THREE.BoxGeometry(0.032, 0.006, 0.006), M.lip, this.head, 0, 0.068, -0.094);
    const hair = part(new THREE.SphereGeometry(0.11, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.6), M.hair, this.head, 0, 0.12, 0.014);
    hair.scale.set(0.95, 1.08, 1.02);
    hair.rotation.x = 0.62; // hairline sits high on the forehead, hair covers the back of the head
    part(new THREE.SphereGeometry(0.034, 12, 10), M.hair, this.head, 0, 0.13, 0.11);
    // beard shadow / short beard
    const beard = part(new THREE.SphereGeometry(0.05, 12, 10, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5), M.hair, this.head, 0, 0.06, -0.05);
    beard.scale.set(1, 0.7, 0.9);
    // sugegasa straw hat with chin cord
    const hat = part(new THREE.ConeGeometry(0.37, 0.17, 30, 1, true), M.straw, this.head, 0, 0.27, 0);
    hat.rotation.x = 0.05;
    part(new THREE.TorusGeometry(0.1, 0.012, 6, 16), M.cord, this.head, 0, 0.205, 0).rotation.x = Math.PI / 2;
    for (const sx of [-1, 1]) {
      const c = part(limbGeometry(0.004, 0.004, 4), M.cord, this.head);
      placeBetween(c, new THREE.Vector3(sx * 0.085, 0.2, 0.0), new THREE.Vector3(sx * 0.03, 0.03, -0.05));
    }

    // arms (placed every frame by IK) and hands
    this.arms = [0, 1].map(() => ({
      upper: part(limbGeometry(0.075, 0.1, 10), M.fabric, this.body),
      fore: part(limbGeometry(0.042, 0.033, 10), M.skin, this.body),
      cuff: part(limbGeometry(0.06, 0.06, 10), M.under, this.body),
      hand: part(new THREE.SphereGeometry(0.043, 12, 10), M.skin, this.body),
    }));
    for (const a of this.arms) a.hand.scale.set(0.85, 0.75, 1.25);

    // bamboo pole
    this.pole = part(limbGeometry(0.026, 0.031, 12), M.bamboo, this.body);
  }

  /** Swaps the procedural boatman for the imported, skinned character. */
  useModel(model) {
    this.model = model;
    this.modelRoot = new THREE.Group();
    this.modelRoot.position.copy(MAN_POS);
    this.modelRoot.rotation.y = MAN_YAW;
    this.manYaw = MAN_YAW;
    this.modelRoot.add(model.mesh);
    this.body.add(this.modelRoot);
    this.man.visible = false;
    for (const a of this.arms) for (const k in a) a[k].visible = false;
  }

  placeOnPath(snap = false) {
    const s = this.s;
    const x = centerX(s) + boatOffset(s);
    const s2 = s + 4;
    const x2 = centerX(s2) + boatOffset(s2);
    const dx = x2 - x, dz = -4;
    const target = Math.atan2(-dx, -dz);
    if (snap) this.yaw = target;
    else {
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * (1 - Math.exp(-2.0 * this._dt));
    }
    this.group.position.set(x, 0, -s);
    this.group.rotation.y = this.yaw;
    this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  /** Body-space matrix of the boat (group * body), current frame. */
  bodyMatrix(out) {
    this.group.updateMatrix(); this.body.updateMatrix();
    return out.multiplyMatrices(this.group.matrix, this.body.matrix);
  }

  /**
   * Pole tip in body space. During the push it is planted: fixed in path space, so the boat
   * really slides past it. Otherwise it follows a smooth Hermite path: lift out behind,
   * swing forward just above the water, dip in ahead and sink to the riverbed.
   */
  updateTip(u, dt, speedMul) {
    const inPush = u >= PUSH0 && u < PUSH1;
    const M = this.bodyMatrix(this._mat || (this._mat = new THREE.Matrix4()));
    if (inPush) {
      if (!this.anchor) this.anchor = this.tip.clone().applyMatrix4(M);
      this.tipPrev.copy(this.tip);
      this.tip.copy(this.anchor).applyMatrix4(this._inv.copy(M).invert());
      this.tipVel.subVectors(this.tip, this.tipPrev).multiplyScalar(1 / Math.max(dt, 1e-3));
      this.returnPath = null;
      return;
    }
    this.anchor = null;
    if (!this.returnPath) {
      // build the return path from where the push ended (with its velocity, per unit phase)
      const perU = STROKE / Math.max(0.2, speedMul);
      const start = this.tip.clone();
      const v0 = this.tipVel.clone().multiplyScalar(perU);
      const vEnd = new THREE.Vector3(0, 0, this.speed * perU);
      const pts = [
        [PUSH1, start],
        [0.66, new THREE.Vector3(TIP_X + 0.05, 0.24, start.z - 0.5)],
        [0.85, new THREE.Vector3(TIP_X - 0.05, 0.36, STAND_Z + 0.2)],
        [1.02, new THREE.Vector3(TIP_X, -0.05, STAND_Z - 0.45)],
        [1 + PUSH0, PLANT.clone()],
      ];
      this.returnPath = { pts, v0, vEnd };
    }
    const { pts, v0, vEnd } = this.returnPath;
    const uu = u < PUSH0 ? u + 1 : u;
    let i = 0;
    while (i < pts.length - 2 && uu > pts[i + 1][0]) i++;
    const [u0, p0] = pts[i], [u1, p1] = pts[i + 1];
    const tan = (k) => {
      if (k === 0) return v0;
      if (k === pts.length - 1) return vEnd;
      return pts[k + 1][1].clone().sub(pts[k - 1][1]).multiplyScalar(1 / (pts[k + 1][0] - pts[k - 1][0]));
    };
    const h = u1 - u0, t = clamp((uu - u0) / h, 0, 1);
    const t2 = t * t, t3 = t2 * t;
    this.tipPrev.copy(this.tip);
    this.tip.copy(p0).multiplyScalar(2 * t3 - 3 * t2 + 1)
      .addScaledVector(tan(i), (t3 - 2 * t2 + t) * h)
      .addScaledVector(p1, -2 * t3 + 3 * t2)
      .addScaledVector(tan(i + 1), (t3 - t2) * h);
    this.tipVel.subVectors(this.tip, this.tipPrev).multiplyScalar(1 / Math.max(dt, 1e-3));
  }

  update(dt, speedMul = 1) {
    this._dt = dt;
    this.time += dt;
    const t = this.time;
    this.events.length = 0;
    this.phase = (this.phase + dt * speedMul / STROKE) % 1;
    const u = this.phase;

    // boat dynamics: the push accelerates, drag lets it glide
    const k = (u - PUSH0) / (PUSH1 - PUSH0);
    const push = k > 0 && k < 1 ? Math.pow(Math.sin(Math.PI * k), 1.3) : 0;
    this.pushPulse = push;
    const prevSpeed = this.speed;
    this.speed += (PUSH_FORCE * speedMul * push - DRAG * this.speed) * dt;
    this.accel = (this.speed - prevSpeed) / Math.max(dt, 1e-3);
    this.s += this.speed * dt;
    this.placeOnPath();

    // bobbing; the push rolls the boat a little toward the pole and lifts the bow
    const b = this.body;
    b.position.y = 0.03 * Math.sin(t * 1.1) + 0.018 * Math.sin(t * 1.73 + 1) - 0.012 * push;
    b.rotation.x = 0.009 * Math.sin(t * 0.9) + 0.01 * push;
    b.rotation.z = 0.013 * Math.sin(t * 0.7 + 0.5) + 0.006 * Math.sin(t * 1.9) - 0.012 * push;
    b.rotation.y = 0.012 * Math.sin(u * Math.PI * 2);

    this.updateTip(u, dt, speedMul);
    const T = this.tip;
    let D;
    if (this.model) D = this.poseModel(u, push, dt);
    else D = this.poseProcedural(u, push, T, t);
    placeBetween(this.pole, T, T.clone().addScaledVector(D, 5.3));

    this.group.updateMatrixWorld(true);
    // small waves where the planted pole cuts the surface
    if (push > 0.05) {
      this.stirTimer = (this.stirTimer || 0) - dt;
      if (this.stirTimer <= 0 && D.y > 0.05) {
        const q = T.clone().addScaledVector(D, -T.y / D.y);
        this.events.push({ type: 'stir', pos: b.localToWorld(q), strength: 0.18 + 0.2 * push });
        this.stirTimer = 0.45;
      }
    }

    // splash events when the pole tip crosses the surface
    const tipWorld = b.localToWorld(T.clone());
    const tipY = tipWorld.y;
    if (this.prevTipY > 0 && tipY <= 0) this.events.push({ type: 'plant', pos: tipWorld.clone(), strength: 1 });
    if (this.prevTipY < 0 && tipY >= 0) this.events.push({ type: 'lift', pos: tipWorld.clone(), strength: 0.55 });
    this.prevTipY = tipY;

    // lantern sways with the boat
    this.lanternPivot.rotation.z = -b.rotation.z * 3 + 0.06 * Math.sin(t * 1.3);
    this.lanternPivot.rotation.x = -b.rotation.x * 3 + 0.05 * Math.sin(t * 0.9 + 1) - 0.05 * push;
  }

  /** Drives the imported boatman's rig; returns the pole direction in body space. */
  poseModel(u, push, dt) {
    const root = this.modelRoot, b = this.body;
    const cy = Math.cos(MAN_YAW), sy = Math.sin(MAN_YAW);
    // body -> man space (translate, then undo the man's yaw)
    const rel = this.tip.clone().sub(root.position);
    const tipLocal = new THREE.Vector3(rel.x * cy - rel.z * sy, rel.y, rel.x * sy + rel.z * cy);
    // keeps the pole outside the gunwale: returns how to move the upper grip (man space)
    const poleClear = (T, D, Gu) => {
      const Tb = new THREE.Vector3(T.x * cy + T.z * sy, T.y, -T.x * sy + T.z * cy).add(root.position);
      const Db = new THREE.Vector3(D.x * cy + D.z * sy, D.y, -D.x * sy + D.z * cy);
      if (Db.y < 0.05 || Tb.y > GUNWALE.y) return null;
      const k = (GUNWALE.y - Tb.y) / Db.y;
      const x = Tb.x + Db.x * k;
      if (x >= GUNWALE.x) return null;
      const lever = Gu.distanceTo(T) / Math.max(0.3, k);
      const dx = (GUNWALE.x - x) * lever;
      return new THREE.Vector3(dx * cy, 0, dx * sy);
    };
    const pole = this.model.update(dt, {
      u, push, tip: tipLocal, accel: this.accel || 0, poleClear,
      tilt: { pitch: b.rotation.x * cy + b.rotation.z * sy, roll: b.rotation.z * cy - b.rotation.x * sy },
    });
    const d = pole.D;
    return new THREE.Vector3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
  }

  /** Fallback boatman made of primitives (used when the model files are missing). */
  poseProcedural(u, push, T, t) {
    const b = this.body;
    const lean = u < PUSH1 ? -0.25 + 0.3 * smoothstep(0, PUSH1, u) : 0.05 - 0.3 * smoothstep(PUSH1, 1, u);
    this.torso.rotation.set(lean, -0.22 - 0.12 * push, 0.04 * push);
    this.pelvis.position.z = -0.03 * push;
    this.pelvis.rotation.y = -0.08 * push;
    this.head.rotation.set(-lean * 0.7 + 0.04 * this.noise(t * 0.13), 0.22 + 0.3 * this.noise(t * 0.07 + 5), 0.03 * this.noise(t * 0.2 + 9));
    this.group.updateMatrixWorld(true);
    const S = this.shoulders.map((s) => b.worldToLocal(s.getWorldPosition(new THREE.Vector3())));
    const C = S[0].clone().add(S[1]).multiplyScalar(0.5);
    C.y -= 0.2;
    // the pole passes 0.3 m in front of the chest; both hands grip it there
    let D = new THREE.Vector3(0, 1, 0);
    const Q = T.clone().addScaledVector(D, C.clone().sub(T).dot(D));
    const away = Q.clone().sub(C).setY(0);
    if (away.lengthSq() < 1e-6) away.set(1, 0, 0);
    Q.copy(C).addScaledVector(away.normalize(), 0.3);
    D = Q.clone().sub(T).normalize();
    const along = Q.clone().sub(T).length();
    const grips = [T.clone().addScaledVector(D, along - 0.24), T.clone().addScaledVector(D, along + 0.1)];
    const hints = [new THREE.Vector3(-0.7, -1, 0.3), new THREE.Vector3(0.9, -0.8, 0.4)];
    const E = new THREE.Vector3(), H = new THREE.Vector3();
    for (let i = 0; i < 2; i++) {
      solveIK(S[i], grips[i], 0.29, 0.27, hints[i], E, H);
      const a = this.arms[i];
      placeBetween(a.upper, S[i], E);
      placeBetween(a.fore, E, H);
      placeBetween(a.cuff, E.clone().lerp(H, -0.05), E.clone().lerp(H, 0.18));
      a.hand.position.copy(H);
      a.hand.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), D);
    }
    return D;
  }

  headWorld(out) {
    if (this.model) return this.model.headWorld(out);
    return this.head.localToWorld(out.set(0, 0.11, -0.02));
  }
}

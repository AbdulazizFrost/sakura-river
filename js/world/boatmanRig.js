// Procedural animation rig for the imported boatman (a SkinnedMesh with a flat bone list).
//
// Per frame the boat supplies the stroke phase u and the pole tip (planted in the riverbed
// during the push), and the rig builds the whole pose:
//   trunk   pelvis -> spine -> chest -> head from keyed channels (periodic spline), with the
//           twist spread over the spine, counter-tilt against the boat's rocking and a small
//           inertial lean when the boat surges
//   legs    2-bone IK keeps both feet planted on the deck while the pelvis shifts weight
//   pole    a line through the planted tip and the upper hand; the line is pushed away from
//           the hat, head and body, and the upper hand is kept within reach
//   hands   the lower hand searches the pole for a grip it can reach without touching the body;
//           each hand is rotated so its knuckle line follows the pole, the wrist is derived from
//           the grip, and two finger segments curl around the bamboo
//   arms    clavicles follow the reach, then 2-bone IK whose elbow swivel is chosen to keep the
//           upper arm and forearm outside the body's collision profile (from the converter)
//   cloth   the wide kimono sleeves hang as damped pendulums and are kept out of the body
import * as THREE from 'three';
import { clamp, damp } from '../utils/math.js';

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const FRONT = new THREE.Vector3(0, 0, -1);
const POLE_R = 0.03;
const POLE_GRIP_R = 0.031;   // bamboo radius at the hands (0.029) plus skin clearance

// ------------------------------------------------------------------ keyed stroke cycle
// u: 0 prepare (pole raised ahead) .. 0.14 plant .. 0.50 end of push .. 0.66 lift .. 0.86 return.
// Angles in radians (pitch < 0 leans forward, yaw < 0 turns right toward the pole),
// hand position relative to the chest bone in the chest's frame, metres.
// The trunk also turns automatically to face the pole (see update), these yaws are only style.
const KEYS = [
  { u: 0.00, pelvis: [-0.020, -0.055, -0.02], pelvisYaw: 0.00, pelvisRoll: 0.015, spine: [-0.06, 0.02], chest: [-0.12, 0.03, -0.03], head: [0.12, 0.10], hand: [-0.07, 0.22, -0.29], lowerGap: 0.32 },
  { u: 0.14, pelvis: [-0.025, -0.070, -0.03], pelvisYaw: 0.00, pelvisRoll: 0.020, spine: [-0.09, 0.02], chest: [-0.15, 0.03, -0.04], head: [0.16, 0.12], hand: [-0.07, 0.15, -0.29], lowerGap: 0.34 },
  { u: 0.32, pelvis: [0.000, -0.080, 0.00], pelvisYaw: 0.00, pelvisRoll: 0.000, spine: [-0.07, 0.00], chest: [-0.10, 0.00, -0.02], head: [0.10, 0.25], hand: [-0.06, 0.09, -0.28], lowerGap: 0.34 },
  { u: 0.50, pelvis: [0.030, -0.070, 0.02], pelvisYaw: 0.00, pelvisRoll: -0.020, spine: [-0.04, -0.02], chest: [-0.05, -0.03, 0.0], head: [0.05, 0.35], hand: [-0.05, 0.05, -0.27], lowerGap: 0.32 },
  { u: 0.66, pelvis: [0.020, -0.050, 0.01], pelvisYaw: 0.00, pelvisRoll: -0.010, spine: [-0.03, -0.01], chest: [-0.03, -0.02, 0.0], head: [0.03, 0.30], hand: [-0.06, 0.18, -0.28], lowerGap: 0.30 },
  { u: 0.86, pelvis: [-0.010, -0.045, -0.01], pelvisYaw: 0.00, pelvisRoll: 0.010, spine: [-0.04, 0.01], chest: [-0.08, 0.02, -0.02], head: [0.07, 0.18], hand: [-0.07, 0.28, -0.29], lowerGap: 0.30 },
];

/** Periodic Catmull-Rom spline over the keyed channels. */
class Track {
  constructor(keys) {
    this.u = keys.map((k) => k.u);
    this.names = Object.keys(keys[0]).filter((n) => n !== 'u');
    this.offset = {};
    let o = 0;
    for (const n of this.names) { const v = [].concat(keys[0][n]); this.offset[n] = [o, v.length]; o += v.length; }
    this.vals = keys.map((k) => this.names.flatMap((n) => [].concat(k[n])));
    this.out = new Float32Array(o);
  }

  sample(u) {
    const n = this.u.length, U = this.u, P = this.vals;
    u = ((u % 1) + 1) % 1;
    let i = n - 1;
    for (let k = 0; k < n; k++) if (U[k] <= u) i = k;
    const j = (i + 1) % n, ip = (i - 1 + n) % n, jn = (j + 1) % n;
    const u0 = U[i];
    const u1 = U[j] > u0 ? U[j] : U[j] + 1;
    const uu = u >= u0 ? u : u + 1;
    const tPrev = u0 - (((u0 - U[ip]) % 1 + 1) % 1 || 1);
    const tNext = u1 + (((U[jn] - U[j]) % 1 + 1) % 1 || 1);
    const h = u1 - u0, t = (uu - u0) / h;
    const t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    for (let d = 0; d < this.out.length; d++) {
      const mi = (P[j][d] - P[ip][d]) / (u1 - tPrev);
      const mj = (P[jn][d] - P[i][d]) / (tNext - u0);
      this.out[d] = h00 * P[i][d] + h10 * h * mi + h01 * P[j][d] + h11 * h * mj;
    }
    return this;
  }

  get(name, i = 0) { return this.out[this.offset[name][0] + i]; }
}

const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _m0 = new THREE.Matrix4(), _m1 = new THREE.Matrix4();
const _v0 = new THREE.Vector3(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
// helpers own their scratch vectors so callers' temporaries are never clobbered
const _fr0 = new THREE.Vector3(), _fr1 = new THREE.Vector3();
const _ea = new THREE.Vector3(), _eb = new THREE.Vector3(), _ec = new THREE.Vector3();
const _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _pc = new THREE.Vector3(), _pd = new THREE.Vector3();
const _hr = new THREE.Vector3();

/** Rotation that maps the orthonormal pair (a0, b0) onto (a1, b1). */
function frameRotation(a0, b0, a1, b1, out) {
  _m0.makeBasis(a0, b0, _fr0.crossVectors(a0, b0));
  _m1.makeBasis(a1, b1, _fr1.crossVectors(a1, b1));
  _m1.multiply(_m0.transpose());
  return out.setFromRotationMatrix(_m1);
}

/** 2-bone IK: elbow on the circle around the shoulder->wrist axis at swivel angle phi from the hint. */
function elbowAt(S, W, a, b, hint, phi, out) {
  const n = _ea.subVectors(W, S);
  const d = clamp(n.length(), 0.05, a + b - 1e-4);
  n.normalize();
  const cosA = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
  const r = a * Math.sqrt(1 - cosA * cosA);
  const u = _eb.copy(hint).addScaledVector(n, -hint.dot(n));
  if (u.lengthSq() < 1e-8) u.set(0, -1, 0).addScaledVector(n, n.y);
  u.normalize();
  const v = _ec.crossVectors(n, u);
  return out.copy(S).addScaledVector(n, a * cosA)
    .addScaledVector(u, r * Math.cos(phi)).addScaledVector(v, r * Math.sin(phi));
}

export class BoatmanRig {
  constructor(mesh, bones, meta) {
    this.mesh = mesh;
    this.B = Object.fromEntries(bones.map((b) => [b.name, b]));
    this.bind = (n) => this.B[n].userData.bind;
    this.track = new Track(KEYS);
    this.time = 0;

    // trunk rotations (man space) kept for the collision queries
    this.q = { pelvis: new THREE.Quaternion(), spine: new THREE.Quaternion(), chest: new THREE.Quaternion(), head: new THREE.Quaternion() };
    this.qInv = { pelvis: new THREE.Quaternion(), spine: new THREE.Quaternion(), chest: new THREE.Quaternion() };

    // collision profile: slices grouped by the trunk bone that carries them
    const col = meta.collision;
    this.slices = { pelvis: [], spine: [], chest: [] };
    for (const s of col.slices) this.slices[s.bone].push(s);
    this.headCenter = new THREE.Vector3().fromArray(col.head.center).sub(this.bind('head'));
    this.headRadius = col.head.radius * 0.92;
    this.hatCenter = new THREE.Vector3().fromArray(col.hat.center).sub(this.bind('head'));
    this.hatHeight = col.hat.top - col.hat.center[1];
    this.hatRadius = col.hat.radius;

    this.arms = {};
    for (const s of ['L', 'R']) {
      const sign = s === 'L' ? -1 : 1;
      const up = this.bind('upperArm' + s), fore = this.bind('foreArm' + s), hand = this.bind('hand' + s);
      const dir0 = new THREE.Vector3().subVectors(fore, up).normalize();
      const finger0 = new THREE.Vector3(sign, 0, 0);
      this.arms[s] = {
        s, sign,
        clav: this.B['clav' + s], upper: this.B['upperArm' + s], fore: this.B['foreArm' + s], hand: this.B['hand' + s],
        f1: this.B['finger1' + s], f2: this.B['finger2' + s], thumb: this.B['thumb' + s] || null, sleeve: this.B['sleeve' + s],
        qThumb: new THREE.Quaternion(),
        a: up.distanceTo(fore), b: fore.distanceTo(hand),
        dir0, axis0: new THREE.Vector3().crossVectors(dir0, FRONT).normalize(),
        finger0, thumb0: FRONT.clone(), curlAxis: new THREE.Vector3().crossVectors(finger0, DOWN).normalize(),
        grip0: new THREE.Vector3().fromArray(meta.grip[s]).sub(hand),   // grip centre relative to the wrist, bind frame (refined by fitGrip)
        curl1: 0.62, curl2: 1.62, wrap: 0,
        phi: 0, hint: new THREE.Vector3(sign * 0.8, -1, 0.35).normalize(),
        S: new THREE.Vector3(), E: new THREE.Vector3(), W: new THREE.Vector3(), G: new THREE.Vector3(),
        qHand: new THREE.Quaternion(), qFore: new THREE.Quaternion(),
        tip: null, tipOld: null,
      };
    }
    for (const s of ['L', 'R']) this.fitGrip(this.arms[s], POLE_GRIP_R);
    this.legs = {};
    for (const s of ['L', 'R']) {
      const sign = s === 'L' ? -1 : 1;
      const hip = this.bind('thigh' + s), knee = this.bind('shin' + s), ankle = this.bind('foot' + s);
      this.legs[s] = {
        thigh: this.B['thigh' + s], shin: this.B['shin' + s], foot: this.B['foot' + s],
        a: hip.distanceTo(knee), b: knee.distanceTo(ankle),
        dir0: new THREE.Vector3().subVectors(knee, hip).normalize(),
        // planted stance: feet a little wider than the hips, left foot forward, toes turned out
        ankle: new THREE.Vector3(sign * 0.185, ankle.y, s === 'L' ? -0.07 : 0.09),
        toe: s === 'L' ? 0.14 : -0.38,
        hint: new THREE.Vector3(sign * 0.25, 0, -1).normalize(),
      };
    }
    this.lowerS = 0.4;      // grip distance of the lower hand along the pole (smoothed)
    this.fingerCurl = 1;
    this.pole = { T: new THREE.Vector3(), D: new THREE.Vector3(0, 1, 0) };
    this.debug = { reach: [0, 0], penetration: 0, polePenetration: 0, gripError: 0, wrist: [0, 0] };
  }

  // ------------------------------------------------------------------ helpers
  setBone(name, pos, quat) {
    const b = this.B[name];
    b.position.copy(pos);
    b.quaternion.copy(quat);
  }

  /** Child position: parent position + parent rotation * (bind offset). */
  chain(parentName, parentPos, parentQ, childName, out) {
    return out.copy(this.bind(childName)).sub(this.bind(parentName)).applyQuaternion(parentQ).add(parentPos);
  }

  /** Penetration depth of point p (man space) into the body/head/hat inflated by margin; dir gets the outward push. */
  penetration(p, margin, dir, withHat = true) {
    let best = 0;
    for (const bone of ['pelvis', 'spine', 'chest']) {
      const b = this.B[bone];
      const loc = _pd.subVectors(p, b.position).applyQuaternion(this.qInv[bone]).add(this.bind(bone));
      const list = this.slices[bone];
      let sl = null, dy = 0.03;
      for (const s of list) { const d = Math.abs(loc.y - s.y); if (d < dy) { dy = d; sl = s; } }
      if (!sl) continue;
      const cx = (sl.x[0] + sl.x[1]) / 2, cz = (sl.z[0] + sl.z[1]) / 2;
      const dx = loc.x - cx, dz = loc.z - cz;
      const ax = (dx >= 0 ? sl.x[1] - cx : cx - sl.x[0]) + margin;
      const az = (dz >= 0 ? sl.z[1] - cz : cz - sl.z[0]) + margin;
      const rho = Math.pow(Math.pow(Math.abs(dx) / ax, 2.5) + Math.pow(Math.abs(dz) / az, 2.5), 0.4);
      if (rho < 1) {
        const depth = (1 - rho) * Math.min(ax, az);
        if (depth > best) {
          best = depth;
          if (dir) dir.set(dx / (ax * ax), 0, dz / (az * az)).normalize().applyQuaternion(b.quaternion);
        }
      }
    }
    // head sphere
    const H = this.B.head;
    const hc = _pd.copy(this.headCenter).applyQuaternion(this.q.head).add(H.position);
    const hd = p.distanceTo(hc);
    const hdep = this.headRadius + margin - hd;
    if (hdep > best) { best = hdep; if (dir) dir.subVectors(p, hc).normalize(); }
    if (withHat) {
      // hat: cone from the brim (radius R) up to the top
      const c = _pd.copy(this.hatCenter).applyQuaternion(this.q.head).add(H.position);
      const ax = _pa.copy(UP).applyQuaternion(this.q.head);
      const rel = _pb.subVectors(p, c);
      const h = rel.dot(ax);
      if (h > -margin && h < this.hatHeight + margin) {
        const radial = _pc.copy(rel).addScaledVector(ax, -h);
        const rr = radial.length();
        const R = this.hatRadius * (1 - clamp(h, 0, this.hatHeight) / this.hatHeight) + margin;
        if (rr < R) {
          // push out radially near the brim, upward near the crown
          const depth = Math.min(R - rr, this.hatHeight + margin - h);
          if (depth > best) { best = depth; if (dir) dir.copy(rr > 1e-4 ? radial.multiplyScalar(1 / rr) : ax); }
        }
      }
    }
    return best;
  }

  // ------------------------------------------------------------------ main update
  /**
   * s: { u, tip (man space), tilt: {pitch, roll} of the boat, accel (m/s^2), push (0..1), dt }
   * Returns the pole line in man space: { T, D } (D points from the tip toward the upper end).
   */
  update(dt, s) {
    this.time += dt;
    const k = this.track.sample(s.u);
    const t = this.time;

    // ---- trunk
    const sway = 0.012 * Math.sin(t * 0.7), breathe = Math.sin(t * 1.5);
    const counterPitch = -s.tilt.pitch, counterRoll = -s.tilt.roll;
    const inertia = clamp(s.accel, -1.5, 1.5) * 0.025;   // surge pushes the upper body back
    const P = this.B.pelvis;
    const pp = _v0.copy(this.bind('pelvis')).add({ x: k.get('pelvis', 0) + sway, y: k.get('pelvis', 1), z: k.get('pelvis', 2) });
    // aim: turn the trunk toward where the pole passes at chest height (last frame's pole line),
    // spread over pelvis / spine / chest; lean forward when the pole is far
    const chestY = this.bind('chest').y + k.get('pelvis', 1) - 0.12;   // between the two grips
    const pd = this.pole.D;
    const kk = (chestY - s.tip.y) / Math.max(0.2, pd.y);
    const px = s.tip.x + pd.x * kk - pp.x, pz = s.tip.z + pd.z * kk - pp.z;
    const aimTarget = clamp(Math.atan2(-px, -pz), -0.9, 0.9);
    this.aim = this.aim === undefined ? aimTarget : damp(this.aim, aimTarget, 3.5, dt);
    const reachLean = -clamp((Math.hypot(px, pz) - 0.36) * 0.7, 0, 0.22);
    this.lean = this.lean === undefined ? reachLean : damp(this.lean, reachLean, 3, dt);
    // reach assist: if a hand works near the end of its reach, the chest turns toward that
    // side and bends forward a little more (integrating, so it settles where both hands reach)
    const [rL, rR] = this.debug.reach;
    const over = Math.max(rL, rR) - 0.97;
    this.assistYaw = this.assistYaw || 0;
    this.assistPitch = this.assistPitch || 0;
    if (over > 0) {
      this.assistYaw = clamp(this.assistYaw + (rR - rL) * 1.6 * dt, -0.3, 0.3);
      this.assistPitch = clamp(this.assistPitch - over * 1.4 * dt, -0.15, 0);
    } else {
      this.assistYaw = damp(this.assistYaw, 0, 0.6, dt);
      this.assistPitch = damp(this.assistPitch, 0, 0.6, dt);
    }
    const aim = this.aim + this.assistYaw, lean = this.lean + this.assistPitch;
    this.q.pelvis.setFromEuler(_e.set(counterPitch * 0.3, k.get('pelvisYaw') + 0.2 * aim, k.get('pelvisRoll') + counterRoll * 0.3));
    this.setBone('pelvis', pp, this.q.pelvis);

    const spinePos = this.chain('pelvis', P.position, this.q.pelvis, 'spine', new THREE.Vector3());
    this.q.spine.copy(this.q.pelvis).multiply(_q.setFromEuler(_e.set(k.get('spine', 0) + 0.4 * lean + counterPitch * 0.35 + inertia * 0.5, k.get('spine', 1) + 0.35 * aim, counterRoll * 0.35)));
    this.setBone('spine', spinePos, this.q.spine);

    const chestPos = this.chain('spine', spinePos, this.q.spine, 'chest', new THREE.Vector3());
    this.q.chest.copy(this.q.spine).multiply(_q.setFromEuler(_e.set(k.get('chest', 0) + 0.6 * lean + counterPitch * 0.25 + inertia + 0.012 * breathe, k.get('chest', 1) + 0.45 * aim, k.get('chest', 2) + counterRoll * 0.25)));
    this.setBone('chest', chestPos, this.q.chest);

    const headPos = this.chain('chest', chestPos, this.q.chest, 'head', new THREE.Vector3());
    const look = 0.05 * Math.sin(t * 0.23) + 0.04 * Math.sin(t * 0.61 + 1.3);
    this.q.head.copy(this.q.chest).multiply(_q.setFromEuler(_e.set(k.get('head', 0) - counterPitch * 0.2, k.get('head', 1) - 0.35 * aim + look, -counterRoll * 0.4)));
    this.setBone('head', headPos, this.q.head);
    for (const n of ['pelvis', 'spine', 'chest']) this.qInv[n].copy(this.q[n]).invert();

    // ---- legs: feet planted on the deck
    for (const leg of Object.values(this.legs)) this.solveLeg(leg);

    // ---- pole through the planted tip and the upper (left) hand
    const L = this.arms.L, R = this.arms.R;
    const Gu = L.G.set(k.get('hand', 0), k.get('hand', 1), k.get('hand', 2)).applyQuaternion(this.q.chest).add(chestPos);
    const T = this.pole.T.copy(s.tip);
    this.placeClavicle(L, Gu);
    this.placeClavicle(R, this.hasLower ? R.G : Gu);
    this.hasLower = true;
    const D = this.pole.D;
    // The pole is a line through the planted tip T and the control point Gu. Constraints move
    // the line (rotating it about T); the hands then take their grips on the final line.
    const reachL = (L.a + L.b) * 0.9 + L.grip0.length() * 0.75;   // elbow stays softly bent
    const reachR = (R.a + R.b) * 0.93 + R.grip0.length() * 0.75;
    // moves the line toward shoulder S if no point of [t0, t1] (distance from T) is within rmax
    const reachLine = (S, rmax, t0, t1) => {
      const len = Gu.distanceTo(T);
      D.subVectors(Gu, T).normalize();
      const t = clamp(_v0.subVectors(S, T).dot(D), len + t0, len + t1);
      const c = _v1.copy(T).addScaledVector(D, t);
      const off = _v2.subVectors(S, c);
      const d = off.length();
      if (d <= rmax) return 0;
      Gu.addScaledVector(off.normalize(), (d - rmax) * len / Math.max(0.3, t));
      return d - rmax;
    };
    for (let it = 0; it < 5; it++) {
      let moved = reachLine(L.S, reachL, -0.3, 0.3);
      moved += reachLine(R.S, reachR, -0.8, -0.2);
      if (s.poleClear) {
        D.subVectors(Gu, T).normalize();
        const pv = s.poleClear(T, D, Gu);
        if (pv) { Gu.add(pv); moved += pv.length(); }
      }
      // push the pole line away from the hat, head and torso
      D.subVectors(Gu, T).normalize();
      const push = new THREE.Vector3();
      let worst = 0;
      const dir = new THREE.Vector3();
      const len = Gu.distanceTo(T);
      for (let q = -0.9; q <= 1.6; q += 0.1) {
        const pt = _v1.copy(Gu).addScaledVector(D, q);
        const dep = this.penetration(pt, POLE_R + 0.015, dir);
        if (dep > worst) {
          worst = dep;
          // moving the upper grip by x moves this point by x * (len + q) / len
          push.copy(dir).multiplyScalar(dep * len / Math.max(0.3, len + q));
        }
      }
      if (worst > 1e-4) Gu.add(push);
      if (moved + worst < 1e-4) break;
    }
    D.subVectors(Gu, T).normalize();
    {
      // upper hand: stay at the keyed point if reachable, else slide along the pole
      const len = Gu.distanceTo(T);
      const tc = _v0.subVectors(L.S, T).dot(D);
      const dPerp = _v1.copy(T).addScaledVector(D, tc).distanceTo(L.S);
      const h = Math.sqrt(Math.max(0, reachL * reachL - dPerp * dPerp));
      const t = clamp(len, tc - h, tc + h);
      Gu.copy(T).addScaledVector(D, t);
    }
    D.subVectors(Gu, T).normalize();

    // ---- lower (right) hand: best reachable grip on the pole below the upper hand
    const gap = k.get('lowerGap');
    let bestS = this.lowerS, bestCost = Infinity;
    for (let q = 0.2; q <= 0.8; q += 0.02) {
      const g = _v1.copy(Gu).addScaledVector(D, -q);
      const wr = this.wristFor(R, g, _v2.subVectors(g, R.S).normalize(), D, _v3);
      const over = Math.max(0, wr.distanceTo(R.S) - (R.a + R.b) * 0.93);
      const pen = this.penetration(g, 0.045, null, false);
      const cost = (q - gap) * (q - gap) + over * over * 400 + pen * pen * 900 + (q - this.lowerS) * (q - this.lowerS) * 0.5;
      if (cost < bestCost) { bestCost = cost; bestS = q; }
    }
    this.lowerS = damp(this.lowerS, bestS, 8, dt);
    R.G.copy(Gu).addScaledVector(D, -this.lowerS);

    // ---- arms
    const grip = 0.94 + 0.06 * s.push;   // the grip relaxes a touch while the pole is carried
    this.fingerCurl = damp(this.fingerCurl, grip, 6, dt);
    this.debug.armPen = [L, R].map((A) => this.solveArm(A, D, dt));
    this.debug.penetration = Math.max(...this.debug.armPen);
    this.debug.reach = [L, R].map((A) => A.W.distanceTo(A.S) / (A.a + A.b));
    let pp2 = 0;
    for (let q = -0.9; q <= 1.6; q += 0.1) pp2 = Math.max(pp2, this.penetration(_v1.copy(Gu).addScaledVector(D, q), POLE_R, null));
    this.debug.polePenetration = pp2;
    return this.pole;
  }

  solveLeg(leg) {
    const P = this.B.pelvis;
    const name = leg.thigh.name;
    const hip = this.chain('pelvis', P.position, this.q.pelvis, name, new THREE.Vector3());
    const ankle = leg.ankle;
    const E = elbowAt(hip, ankle, leg.a, leg.b, leg.hint, 0, new THREE.Vector3());
    const end = new THREE.Vector3().subVectors(ankle, hip);
    const reached = hip.clone().addScaledVector(end.normalize(), Math.min(hip.distanceTo(ankle), leg.a + leg.b - 1e-4));
    const thighDir = _v0.subVectors(E, hip).normalize();
    const shinDir = _v1.subVectors(reached, E).normalize();
    // bend axis: knee hinge, roughly the pelvis' left-right axis
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(this.q.pelvis);
    const ax0 = new THREE.Vector3(1, 0, 0);
    const ax1 = side.clone().addScaledVector(thighDir, -side.dot(thighDir)).normalize();
    const shinDir0 = new THREE.Vector3().subVectors(this.bind(leg.foot.name), this.bind(leg.shin.name)).normalize();
    const ax1s = side.clone().addScaledVector(shinDir, -side.dot(shinDir)).normalize();
    const ax0t = ax0.clone().addScaledVector(leg.dir0, -ax0.dot(leg.dir0)).normalize();
    const ax0s = ax0.clone().addScaledVector(shinDir0, -ax0.dot(shinDir0)).normalize();
    frameRotation(leg.dir0, ax0t, thighDir, ax1, _q);
    this.setBone(name, hip, _q);
    frameRotation(shinDir0, ax0s, shinDir, ax1s, _q);
    this.setBone(leg.shin.name, E, _q);
    _q2.setFromAxisAngle(UP, leg.toe);
    this.setBone(leg.foot.name, reached, _q2);
  }

  /**
   * Fits the grip to the real hand mesh (once, at load). In the hand's bind frame the pole runs
   * along the thumb axis (Z); the axis is placed as close under the palm as the palm and thumb
   * allow, then each finger segment curls until it touches the bamboo (contact, not a guess).
   * The axis position along the fingers is chosen for the widest wrap.
   */
  fitGrip(A, r) {
    const geo = this.mesh.geometry;
    const pos = geo.attributes.position, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
    const bones = this.mesh.skeleton.bones;
    const ih = bones.indexOf(A.hand), i1 = bones.indexOf(A.f1), i2 = bones.indexOf(A.f2);
    const it = A.thumb ? bones.indexOf(A.thumb) : -2;
    const H = this.bind(A.hand.name), F1 = this.bind(A.f1.name), F2 = this.bind(A.f2.name);
    // canonical 2D frame: x along the fingers, y up (the pole is perpendicular to this plane)
    const palm = [], f1 = [], f2 = [], thumb = [];
    for (let i = 0; i < pos.count; i++) {
      let wh = 0, w1 = 0, w2 = 0, wt = 0;
      for (let k = 0; k < 4; k++) {
        const b = si.getComponent(i, k), w = sw.getComponent(i, k);
        if (b === ih) wh += w; else if (b === i1) w1 += w; else if (b === i2) w2 += w; else if (b === it) wt += w;
      }
      const x = A.sign * (pos.getX(i) - H.x), y = pos.getY(i) - H.y;
      if (wt > 0.5) thumb.push(x, y, pos.getZ(i) - H.z);
      else if (w1 + w2 > 0.5) (w2 > w1 ? f2 : f1).push(x, y);
      else if (wh + wt > 0.3) palm.push(x, y);
    }
    const j1 = [A.sign * (F1.x - H.x), F1.y - H.y], j2 = [A.sign * (F2.x - H.x), F2.y - H.y];
    const rot = (x, y, cx, cy, t, ox, oy) => {   // rotate (x,y) about (cx,cy) by -t, then translate
      const dx = x - cx, dy = y - cy, c = Math.cos(t), s = Math.sin(t);
      return [dx * c + dy * s + ox, -dx * s + dy * c + oy];
    };
    const clear = (arr, ax, ay, map) => {
      for (let i = 0; i < arr.length; i += 2) {
        const [x, y] = map(arr[i], arr[i + 1]);
        if (Math.hypot(x - ax, y - ay) < r) return false;
      }
      return true;
    };
    let best = null;
    // power grip: the bamboo lies across the base of the fingers
    const ax0 = j1[0] - 0.008;
    for (let ax = j1[0] - 0.03; ax <= j1[0] + 0.015; ax += 0.0025) {
      // highest axis under the palm
      let ay = 0;
      for (let i = 0; i < palm.length; i += 2) {
        const dx = palm[i] - ax;
        if (Math.abs(dx) < r) ay = Math.min(ay, palm[i + 1] - Math.sqrt(r * r - dx * dx));
      }
      // first segment: curl until contact (finger tips ride along rigidly)
      const m1 = (t) => (x, y) => rot(x, y, j1[0], j1[1], t, j1[0], j1[1]);
      if (!clear(f1, ax, ay, m1(0))) continue;
      let t1 = 0;
      while (t1 < 1.6 && clear(f1, ax, ay, m1(t1 + 0.02)) && clear(f2, ax, ay, m1(t1 + 0.02))) t1 += 0.02;
      // second segment: from the first segment's angle on, until contact
      const p2 = rot(j2[0], j2[1], j1[0], j1[1], t1, j1[0], j1[1]);
      const m2 = (t) => (x, y) => rot(x, y, j2[0], j2[1], t, p2[0], p2[1]);
      let t2 = t1;
      while (t2 < t1 + 1.9 && clear(f2, ax, ay, m2(t2 + 0.02))) t2 += 0.02;
      // wrap: angular span of the hand surface lying on the bamboo
      const angles = [];
      const touch = (arr, map) => {
        for (let i = 0; i < arr.length; i += 2) {
          const [x, y] = map(arr[i], arr[i + 1]);
          if (Math.hypot(x - ax, y - ay) < r + 0.007) angles.push(Math.atan2(y - ay, x - ax));
        }
      };
      touch(palm, (x, y) => [x, y]);
      touch(f1, m1(t1));
      touch(f2, m2(t2));
      if (angles.length < 8) continue;
      // wrap = full circle minus the largest uncovered gap
      const a = angles.sort((p, q) => p - q);
      let gapMax = a[0] + 2 * Math.PI - a[a.length - 1];
      for (let i = 1; i < a.length; i++) gapMax = Math.max(gapMax, a[i] - a[i - 1]);
      const span = 2 * Math.PI - gapMax;
      const score = span - 25 * Math.abs(ax - ax0) + (t1 < 1.6 ? 0 : -1) + (t2 < t1 + 1.9 ? 0 : -1);
      if (!best || score > best.score) best = { score, ax, ay, t1, t2, span };
    }
    if (!best) return;
    A.grip0.set(A.sign * best.ax, best.ay, A.grip0.z);
    A.curl1 = best.t1;
    A.curl2 = best.t2;
    A.wrap = best.span;
    if (A.thumb && thumb.length) this.fitThumb(A, thumb, best.ax, best.ay, r);
  }

  /**
   * Thumb: swings toward the front (up the pole) and flexes about the bamboo axis until it lies
   * on the bamboo without entering it; small rotations are preferred.
   */
  fitThumb(A, pts, ax, ay, r) {
    const H = this.bind(A.hand.name), TP = this.bind(A.thumb.name);
    const P = [A.sign * (TP.x - H.x), TP.y - H.y, TP.z - H.z];
    const n = pts.length / 3;
    let bt = null;
    for (let al = 0; al <= 1.6; al += 0.05) {
      for (let be = -0.2; be <= 1.2; be += 0.05) {
        const ca = Math.cos(al), sa = Math.sin(al), cb = Math.cos(be), sb = Math.sin(be);
        let minD = Infinity, touch = 0;
        for (let i = 0; i < pts.length; i += 3) {
          const dx = pts[i] - P[0], dy = pts[i + 1] - P[1], dz = pts[i + 2] - P[2];
          const x1 = dx * ca + dz * sa;                    // swing about the palm normal, toward the front
          const x2 = x1 * cb + dy * sb, y2 = -x1 * sb + dy * cb;   // flex about the bamboo axis
          const d = Math.hypot(x2 + P[0] - ax, y2 + P[1] - ay);
          if (d < minD) minD = d;
          if (d < r + 0.008) touch++;
        }
        if (minD < r) continue;
        const score = touch / n - 0.12 * (al * al + be * be);
        if (!bt || score > bt.score) bt = { score, al, be, touch: touch / n };
      }
    }
    if (!bt) return;
    const ca = Math.cos(bt.al), sa = Math.sin(bt.al), cb = Math.cos(bt.be), sb = Math.sin(bt.be);
    // canonical rotation M = Curl * Swing, mirrored back for the left hand (F M F, F = diag(sign,1,1))
    const Sw = [[ca, 0, sa], [0, 1, 0], [-sa, 0, ca]];
    const Cu = [[cb, sb, 0], [-sb, cb, 0], [0, 0, 1]];
    const M = [0, 1, 2].map((i) => [0, 1, 2].map((j) => Cu[i][0] * Sw[0][j] + Cu[i][1] * Sw[1][j] + Cu[i][2] * Sw[2][j]));
    const f = [A.sign, 1, 1];
    const e = (i, j) => f[i] * M[i][j] * f[j];
    const m4 = new THREE.Matrix4().set(e(0, 0), e(0, 1), e(0, 2), 0, e(1, 0), e(1, 1), e(1, 2), 0, e(2, 0), e(2, 1), e(2, 2), 0, 0, 0, 0, 1);
    A.qThumb.setFromRotationMatrix(m4);
    A.thumbFit = bt;
  }

  placeClavicle(A, target) {
    const C = this.B.chest;
    const clavPos = this.chain('chest', C.position, this.q.chest, A.clav.name, new THREE.Vector3());
    const restS = this.chain(A.clav.name, clavPos, this.q.chest, A.upper.name, new THREE.Vector3());
    // arm direction in the chest frame; downward reach hardly moves the shoulder girdle
    const d = _v0.subVectors(target, restS).applyQuaternion(this.qInv.chest).normalize();
    d.y = Math.max(d.y, -0.15);
    d.normalize();
    _q.setFromUnitVectors(A.dir0, d);
    const qLocal = new THREE.Quaternion().slerp(_q, 0.4);
    const ang = 2 * Math.acos(clamp(qLocal.w, -1, 1));
    if (ang > 0.6) qLocal.slerpQuaternions(new THREE.Quaternion(), qLocal, 0.6 / ang);
    const qW = this.q.chest.clone().multiply(qLocal);
    this.setBone(A.clav.name, clavPos, qW);
    this.chain(A.clav.name, clavPos, qW, A.upper.name, A.S);
  }

  /** Hand rotation for a grip: knuckle line (thumb side) along the pole, fingers as close to the forearm as possible. */
  handRotation(A, f, D, out) {
    const fd = _hr.copy(f).addScaledVector(D, -f.dot(D));
    if (fd.lengthSq() < 1e-4) fd.set(A.sign, 0, 0).addScaledVector(D, -D.x * A.sign);
    fd.normalize();
    return frameRotation(A.finger0, A.thumb0, fd, D, out);
  }

  wristFor(A, G, f, D, out) {
    this.handRotation(A, f, D, _q2);
    return out.copy(A.grip0).applyQuaternion(_q2).negate().add(G);
  }

  solveArm(A, D, dt) {
    const S = A.S, G = A.G;
    let f = new THREE.Vector3().subVectors(G, S).normalize();
    const hint = A.hint.clone().applyQuaternion(this.q.chest);
    const E = A.E, W = A.W;
    let worstPen = 0;
    for (let it = 0; it < 2; it++) {
      this.handRotation(A, f, D, A.qHand);
      W.copy(A.grip0).applyQuaternion(A.qHand).negate().add(G);
      // choose the elbow swivel that keeps the arm out of the body (and close to the natural hint)
      let best = A.phi, bestCost = Infinity, bestPen = 0;
      for (let phi = -1.6; phi <= 1.61; phi += 0.16) {
        const cand = elbowAt(S, W, A.a, A.b, hint, phi, _v3.clone());
        let p = 0;
        for (const tt of [0.55, 0.8, 1]) p = Math.max(p, this.penetration(_v1.copy(S).lerp(cand, tt), 0.045, null, false));
        for (const tt of [0.3, 0.6, 0.9]) p = Math.max(p, this.penetration(_v1.copy(cand).lerp(W, tt), 0.04, null, false));
        const fc = _v2.subVectors(W, cand).normalize();
        const wristBend = Math.abs(fc.dot(D));      // forearm along the pole = bent wrist
        const cost = p * p * 4000 + phi * phi * 0.08 + wristBend * wristBend * 0.6 + (phi - A.phi) * (phi - A.phi) * 0.05;
        if (cost < bestCost) { bestCost = cost; best = phi; bestPen = p; }
      }
      A.phi = it === 0 ? damp(A.phi, best, 10, dt) : A.phi;
      worstPen = bestPen;
      elbowAt(S, W, A.a, A.b, hint, A.phi, E);
      f = new THREE.Vector3().subVectors(W, E).normalize();
    }
    this.handRotation(A, f, D, A.qHand);
    W.copy(A.grip0).applyQuaternion(A.qHand).negate().add(G);
    // if the wrist cannot be reached the hand stays on the pole and the arm straightens toward it
    const d1 = new THREE.Vector3().subVectors(E, S).normalize();
    const bend = new THREE.Vector3().crossVectors(d1, f);
    if (bend.lengthSq() < 1e-6) bend.copy(A.axis0).applyQuaternion(this.q.chest);
    bend.normalize();
    frameRotation(A.dir0, A.axis0, d1, bend, _q);
    this.setBone(A.upper.name, S, _q);
    // forearm takes half of the wrist twist so the wrist does not candy-wrap
    frameRotation(A.dir0, A.axis0, f, bend, A.qFore);
    const rel = _q.copy(A.qFore).invert().multiply(A.qHand);
    const twistAxis = A.dir0;
    const proj = _v0.set(rel.x, rel.y, rel.z);
    const pr = twistAxis.clone().multiplyScalar(proj.dot(twistAxis));
    const twist = new THREE.Quaternion(pr.x, pr.y, pr.z, rel.w).normalize();
    const half = new THREE.Quaternion().slerp(twist, 0.5);
    A.qFore.multiply(half);
    this.setBone(A.fore.name, E, A.qFore);
    this.setBone(A.hand.name, W, A.qHand);
    // fingers curl around the bamboo
    const c = this.fingerCurl;
    const q1 = A.qHand.clone().multiply(_q.setFromAxisAngle(A.curlAxis, A.curl1 * c));
    const p1 = this.chain(A.hand.name, W, A.qHand, A.f1.name, new THREE.Vector3());
    this.setBone(A.f1.name, p1, q1);
    const q2 = A.qHand.clone().multiply(_q.setFromAxisAngle(A.curlAxis, A.curl2 * c));
    this.setBone(A.f2.name, this.chain(A.f1.name, p1, q1, A.f2.name, new THREE.Vector3()), q2);
    if (A.thumb) {
      const qt = A.qHand.clone().multiply(_q.copy(A.qThumb));
      this.setBone(A.thumb.name, this.chain(A.hand.name, W, A.qHand, A.thumb.name, new THREE.Vector3()), qt);
    }
    this.simulateSleeve(A, E, d1, f, dt);
    this.debug.wrist[A.s === 'L' ? 0 : 1] = Math.asin(clamp(Math.abs(f.dot(D)), 0, 1));
    return worstPen;
  }

  /** Sleeve cloth: damped pendulum from the elbow, kept out of the body. */
  simulateSleeve(A, E, d1, f, dt) {
    const LEN = 0.26;
    dt = clamp(dt, 1e-3, 0.05);
    if (!A.tip) { A.tip = E.clone().add(new THREE.Vector3(0, -LEN, 0)); A.tipOld = A.tip.clone(); }
    const vel = new THREE.Vector3().subVectors(A.tip, A.tipOld).multiplyScalar(Math.pow(0.9, dt * 60));
    A.tipOld.copy(A.tip);
    const fl = 0.6 * Math.sin(this.time * 1.55 + A.sign) + 0.4 * Math.sin(this.time * 2.65);
    A.tip.add(vel).add(new THREE.Vector3(0.25 * fl, -9.8, 0.5 + 0.35 * fl).multiplyScalar(dt * dt));
    const down = new THREE.Vector3().subVectors(A.tip, E);
    if (down.y > -0.35 * LEN) down.y = -0.35 * LEN;
    down.normalize();
    A.tip.copy(E).addScaledVector(down, LEN);
    // keep the cloth outside the body (checked at its middle and hem)
    const dir = new THREE.Vector3();
    for (const tt of [0.5, 1]) {
      const pt = E.clone().addScaledVector(down, LEN * tt);
      const dep = this.penetration(pt, 0.05, dir, false);
      if (dep > 0) { A.tip.addScaledVector(dir, dep / tt); }
    }
    down.subVectors(A.tip, E).normalize();
    A.tip.copy(E).addScaledVector(down, LEN);
    const along = new THREE.Vector3().addVectors(d1, f);
    along.addScaledVector(down, -along.dot(down));
    if (along.lengthSq() < 1e-4) along.copy(A.dir0).addScaledVector(down, -down.dot(A.dir0));
    along.normalize();
    frameRotation(A.dir0, DOWN, along, down, _q);
    this.setBone(A.sleeve.name, E, _q);
  }

  headWorld(out) {
    return this.B.head.localToWorld(out.set(0, 0.12, -0.03));
  }
}

// Camera rig: third-person follow, free orbit (mouse + touch) and a cinematic director that
// cross-fades between seven kinds of shots.
import * as THREE from 'three';
import { clamp, damp, smootherstep } from '../utils/math.js';

const UP = new THREE.Vector3(0, 1, 0);
const SHOT_ORDER = ['behind', 'side', 'closeup', 'wide', 'front', 'branches', 'top', 'side', 'behind', 'closeup', 'wide', 'branches', 'front', 'top'];
export const SHOT_NAMES = {
  behind: 'Behind the boat', side: 'Tracking side', closeup: 'Boatman close-up', wide: 'Wide river',
  front: 'Ahead of the bow', branches: 'Through the blossoms', top: 'Blossom tunnel',
};

export class CameraRig {
  constructor(camera, dom, branchMesh) {
    this.camera = camera;
    this.mode = 'follow';
    this.pos = new THREE.Vector3(0, 6, 20);
    this.look = new THREE.Vector3();
    this.fov = 50;
    this.orbit = { yaw: 0, pitch: 0.32, dist: 13, tYaw: 0, tPitch: 0.32, tDist: 13 };
    this.shotIndex = 0;
    this.shotTime = 0;
    this.blend = 1;
    this.cur = null;
    this.prev = null;
    this.shotDuration = 12;
    this.onModeChange = null;
    this.portrait = false;
    this.initialized = false;

    this.branch = branchMesh;
    if (branchMesh) {
      branchMesh.visible = false;
      branchMesh.frustumCulled = false;
      camera.add(branchMesh);
    }

    this.pointers = new Map();
    this.pinchDist = 0;
    this.bindInput(dom);
    this._tmp = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 50 };
    this._tmp2 = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 50 };
  }

  bindInput(dom) {
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
      dom.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, travel: 0 });
      if (this.pointers.size === 2) this.pinchDist = this.pinchDistance();
    });
    const end = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchDist = 0;
    };
    dom.addEventListener('pointerup', end);
    dom.addEventListener('pointercancel', end);
    dom.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (this.pointers.size >= 2) {
        const d = this.pinchDistance();
        if (this.pinchDist > 0 && d > 0) this.zoom(this.pinchDist / d);
        this.pinchDist = d;
        return;
      }
      p.travel += Math.abs(dx) + Math.abs(dy);
      if (p.travel < 5 && this.mode !== 'orbit') return;
      this.ensureOrbit();
      const k = e.pointerType === 'mouse' ? 1 : 1.4;
      this.orbit.tYaw -= dx * 0.0055 * k;
      this.orbit.tPitch = clamp(this.orbit.tPitch + dy * 0.0045 * k, 0.04, 1.45);
    });
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom(Math.exp(e.deltaY * 0.0011));
    }, { passive: false });
  }

  pinchDistance() {
    const pts = [...this.pointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  zoom(f) {
    this.ensureOrbit();
    this.orbit.tDist = clamp(this.orbit.tDist * f, 3.2, 75);
  }

  /** Switch to orbit from whatever the camera shows now, without a jump. */
  ensureOrbit() {
    if (this.mode === 'orbit') return;
    const c = this.lastCtx;
    if (c) {
      const rel = this.pos.clone().sub(c.target);
      const dist = Math.max(3.2, rel.length());
      const back = c.forward.clone().negate();
      const right = new THREE.Vector3(-c.forward.z, 0, c.forward.x);
      const yaw = Math.atan2(rel.dot(right), rel.dot(back));
      const pitch = clamp(Math.asin(clamp(rel.y / dist, -1, 1)), 0.04, 1.45);
      Object.assign(this.orbit, { yaw, pitch, dist, tYaw: yaw, tPitch: pitch, tDist: Math.min(75, dist) });
    }
    this.setMode('orbit');
  }

  setMode(mode) {
    if (mode === this.mode) return;
    if (mode === 'orbit' && this.mode !== 'orbit' && !this.lastCtx) {
      Object.assign(this.orbit, { yaw: 0, pitch: 0.32, dist: 13, tYaw: 0, tPitch: 0.32, tDist: 13 });
    }
    if (mode === 'cinematic') {
      this.shotTime = 0;
      this.prev = null;
      this.blend = 1;
      this.cur = this.makeShot(SHOT_ORDER[this.shotIndex % SHOT_ORDER.length]);
      this.cinematicEntry = { pos: this.pos.clone(), look: this.look.clone(), fov: this.fov, t: 0 };
    }
    this.mode = mode;
    if (this.onModeChange) this.onModeChange(mode);
  }

  resetOrbit() { Object.assign(this.orbit, { tYaw: 0, tPitch: 0.32, tDist: 13 }); }

  makeShot(name) {
    return { name, side: Math.random() < 0.5 ? -1 : 1, anchor: null, t0: 0 };
  }

  evalShot(shot, u, c, out) {
    const T = c.target, F = c.forward, R = c.right;
    const side = shot.side;
    out.fov = 50;
    switch (shot.name) {
      case 'behind':
        out.pos.copy(T).addScaledVector(F, -13).addScaledVector(UP, 4.6).addScaledVector(R, Math.sin(u * 0.12) * 2.4);
        out.look.copy(T).addScaledVector(F, 7).addScaledVector(UP, 0.6);
        out.fov = 48;
        break;
      case 'side': {
        const k = u / this.shotDuration;
        out.pos.copy(T).addScaledVector(R, side * 5.2).addScaledVector(UP, 1.5).addScaledVector(F, 5 - 10 * k);
        out.look.copy(T).addScaledVector(UP, 1.1);
        out.fov = 44;
        break;
      }
      case 'front':
        out.pos.copy(T).addScaledVector(F, 12.5 + u * 0.12).addScaledVector(UP, 2.1).addScaledVector(R, side * 1.6);
        out.look.copy(T).addScaledVector(UP, 1.3);
        out.fov = 42;
        break;
      case 'top':
        // high behind the boat, just under the blossom arch, looking down the tunnel
        out.pos.copy(T).addScaledVector(F, -15 + u * 0.15).addScaledVector(UP, 5.6).addScaledVector(R, side * Math.sin(u * 0.08) * 0.8);
        out.look.copy(T).addScaledVector(F, 14).addScaledVector(UP, 0.2);
        out.fov = 56;
        break;
      case 'wide': {
        if (!shot.anchor) shot.anchor = c.makeAnchor(48, side);
        out.pos.copy(shot.anchor);
        out.pos.z += c.rootZ;
        out.look.copy(T).addScaledVector(UP, 1.0);
        out.fov = 36;
        break;
      }
      case 'closeup': {
        const H = c.head;
        out.pos.copy(H).addScaledVector(F, 1.85).addScaledVector(R, side * (0.85 + Math.sin(u * 0.06) * 0.25)).addScaledVector(UP, -0.12);
        out.look.copy(H).addScaledVector(UP, -0.06).addScaledVector(R, -side * 0.05);
        out.fov = 34;
        break;
      }
      case 'branches':
        out.pos.copy(T).addScaledVector(R, side * 6.0).addScaledVector(UP, 2.1).addScaledVector(F, 4 - u * 0.3);
        out.look.copy(T).addScaledVector(UP, 1.1);
        out.fov = 46;
        break;
    }
    return out;
  }

  /**
   * ctx: { target, forward, right, head, time, rootZ, groundAt(x, zRender), makeAnchor(ahead, side) }
   */
  update(dt, ctx) {
    this.lastCtx = ctx;
    const T = ctx.target, F = ctx.forward, R = ctx.right;
    const pf = this.portrait ? 1.06 : 1;
    const desired = this._tmp;
    let lambda = 3;
    let branchW = 0;

    if (this.mode === 'follow') {
      desired.pos.copy(T).addScaledVector(F, -11 * pf).addScaledVector(UP, 4.4 * pf).addScaledVector(R, Math.sin(ctx.time * 0.07) * 1.3);
      desired.look.copy(T).addScaledVector(F, 6).addScaledVector(UP, 0.9);
      desired.fov = 50;
      lambda = 2.6;
    } else if (this.mode === 'orbit') {
      const o = this.orbit;
      o.yaw = damp(o.yaw, o.tYaw, 9, dt);
      o.pitch = damp(o.pitch, o.tPitch, 9, dt);
      o.dist = damp(o.dist, o.tDist, 7, dt);
      const back = F.clone().negate();
      const dirH = back.multiplyScalar(Math.cos(o.yaw)).addScaledVector(R, Math.sin(o.yaw));
      const tgt = T.clone().addScaledVector(UP, 1.3);
      desired.pos.copy(tgt).addScaledVector(dirH, Math.cos(o.pitch) * o.dist).addScaledVector(UP, Math.sin(o.pitch) * o.dist);
      desired.look.copy(tgt);
      desired.fov = 50;
      lambda = 14;
    } else {
      this.shotTime += dt;
      if (this.shotTime > this.shotDuration) {
        this.shotIndex++;
        this.prev = this.cur;
        this.prevTime = this.shotTime;
        this.cur = this.makeShot(SHOT_ORDER[this.shotIndex % SHOT_ORDER.length]);
        this.shotTime = 0;
        this.blend = 0;
      }
      this.evalShot(this.cur, this.shotTime, ctx, desired);
      if (this.prev && this.blend < 1) {
        this.blend = Math.min(1, this.blend + dt / 3.5);
        this.prevTime += dt;
        const p = this.evalShot(this.prev, this.prevTime, ctx, this._tmp2);
        const w = smootherstep(this.blend);
        desired.pos.lerpVectors(p.pos, desired.pos, w);
        desired.look.lerpVectors(p.look, desired.look, w);
        desired.fov = p.fov + (desired.fov - p.fov) * w;
        branchW = (this.cur.name === 'branches' ? w : 0) + (this.prev.name === 'branches' ? 1 - w : 0);
      } else {
        branchW = this.cur.name === 'branches' ? 1 : 0;
      }
      if (this.cinematicEntry && this.cinematicEntry.t < 1) {
        const e = this.cinematicEntry;
        e.t = Math.min(1, e.t + dt / 3);
        const w = smootherstep(e.t);
        desired.pos.lerpVectors(e.pos, desired.pos, w);
        desired.look.lerpVectors(e.look, desired.look, w);
        desired.fov = e.fov + (desired.fov - e.fov) * w;
      }
      lambda = 6;
    }

    if (!this.initialized) {
      this.pos.copy(desired.pos); this.look.copy(desired.look); this.fov = desired.fov;
      this.initialized = true;
    }
    this.pos.x = damp(this.pos.x, desired.pos.x, lambda, dt);
    this.pos.y = damp(this.pos.y, desired.pos.y, lambda, dt);
    this.pos.z = damp(this.pos.z, desired.pos.z, lambda, dt);
    this.look.x = damp(this.look.x, desired.look.x, lambda * 1.3, dt);
    this.look.y = damp(this.look.y, desired.look.y, lambda * 1.3, dt);
    this.look.z = damp(this.look.z, desired.look.z, lambda * 1.3, dt);
    // keep roughly the same horizontal coverage on narrow / vertical screens
    const widen = clamp(Math.pow(1.7 / Math.max(0.3, this.camera.aspect), 0.55), 1, 1.75);
    const vfov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(desired.fov) / 2) * widen));
    this.fov = damp(this.fov, Math.min(95, vfov), 3, dt);

    const ground = ctx.groundAt(this.pos.x, this.pos.z);
    const minY = Math.max(ground + 0.7, 0.45);
    if (this.pos.y < minY) this.pos.y = minY;

    const cam = this.camera;
    cam.position.copy(this.pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.look);
    if (Math.abs(cam.fov - this.fov) > 0.01) { cam.fov = this.fov; cam.updateProjectionMatrix(); }

    if (this.branch) {
      this.branch.visible = branchW > 0.01;
      if (this.branch.visible) {
        const k = 1 - branchW;
        const aspect = this.camera.aspect;
        const sx = Math.min(1.25, 0.62 * aspect + 0.2);
        this.branch.position.set(sx + k * 1.6, 0.78 + k * 1.3, -1.8);
        this.branch.rotation.set(0.2 + Math.sin(ctx.time * 0.9) * 0.03, -0.35, 2.75 + Math.sin(ctx.time * 0.7) * 0.04);
      }
    }
  }

  /** Shift internal render-space state when the world origin is re-based. */
  rebase(dz) {
    this.pos.z += dz;
    this.look.z += dz;
    if (this.cinematicEntry) { this.cinematicEntry.pos.z += dz; this.cinematicEntry.look.z += dz; }
  }

  currentShotName() { return this.mode === 'cinematic' && this.cur ? SHOT_NAMES[this.cur.name] : ''; }
}

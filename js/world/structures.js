// Small traditional buildings and props, modelled procedurally and merged per material.
import * as THREE from 'three';
import { GeoBuilder, makeMatrix } from '../utils/geometry.js';
import { patchMaterial } from './atmosphere.js';

const WHITE = new THREE.Color(1, 1, 1);

function box(b, w, h, d, x, y, z, ry = 0, rx = 0, rz = 0, uvScale = 1) {
  const g = new THREE.BoxGeometry(w, h, d);
  b.addGeometry(g, makeMatrix(x, y, z, rx, ry, rz), WHITE, 0, [0, 0, Math.max(w, d) * uvScale, h * uvScale]);
  g.dispose();
}
function cyl(b, rt, rb, h, x, y, z, seg = 10, rx = 0, rz = 0, ry = 0) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  b.addGeometry(g, makeMatrix(x, y, z, rx, ry, rz), WHITE, 0, [0, 0, 1, h]);
  g.dispose();
}

export class Structures {
  constructor(tex) {
    const std = (opts) => patchMaterial(new THREE.MeshStandardMaterial({ metalness: 0, ...opts }));
    this.mats = {
      woodDark: std({ map: tex.woodDark, roughness: 0.78, color: '#a08a7a' }),
      woodLight: std({ map: tex.woodLight, roughness: 0.75 }),
      plaster: std({ map: tex.plaster, roughness: 0.95 }),
      roof: std({ map: tex.roof, roughness: 0.6, side: THREE.DoubleSide }),
      shoji: std({ map: tex.shoji, roughness: 0.9, emissive: new THREE.Color('#ffcf8a'), emissiveIntensity: 0.06 }),
      stone: std({ map: tex.stone, roughness: 0.92, color: '#c9c4b8' }),
      lacquer: std({ color: '#c0391f', roughness: 0.42 }),
      black: std({ color: '#1f1b19', roughness: 0.55 }),
      bronze: std({ color: '#5a4a2a', roughness: 0.35, metalness: 0.7 }),
      glow: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffc979').multiplyScalar(2.2) }),
      paper: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffb56a').multiplyScalar(2.0), side: THREE.DoubleSide }),
      plank: std({ map: tex.woodLight, roughness: 0.8, color: '#b9a48e' }),
    };
    this.protos = {
      minka: this.buildHouse('minka'),
      kura: this.buildHouse('kura'),
      torii: this.buildTorii(),
      lantern: this.buildLantern(),
      jetty: this.buildJetty(),
    };
    this.bridgeCache = new Map();
  }

  toGroup(builders) {
    const grp = new THREE.Group();
    for (const [mat, b] of Object.entries(builders)) {
      if (!b.vertexCount) continue;
      const m = new THREE.Mesh(b.build(), this.mats[mat]);
      m.castShadow = true; m.receiveShadow = true;
      grp.add(m);
    }
    return grp;
  }

  instance(name) {
    const src = this.protos[name];
    const g = new THREE.Group();
    for (const m of src.children) {
      if (m.isSprite) {
        const sp = new THREE.Sprite(m.material);
        sp.position.copy(m.position); sp.scale.copy(m.scale); sp.renderOrder = m.renderOrder;
        g.add(sp);
        continue;
      }
      const c = new THREE.Mesh(m.geometry, m.material);
      c.castShadow = m.castShadow; c.receiveShadow = m.receiveShadow;
      g.add(c);
    }
    return g;
  }

  roof(b, halfX, ridgeY, eaveY, eaveZ, sag, upturn) {
    const nx = 14, ny = 8;
    const pos = [], uv = [], idx = [];
    for (const sgn of [-1, 1]) {
      const base = pos.length / 3;
      for (let j = 0; j <= ny; j++) {
        const t = j / ny;
        for (let i = 0; i <= nx; i++) {
          const x = -halfX + (2 * halfX * i) / nx;
          const ex = Math.pow(Math.abs(x) / halfX, 6);
          const y = ridgeY + (eaveY - ridgeY) * t - sag * Math.sin(Math.PI * t) + upturn * ex * t * t;
          pos.push(x, y, sgn * t * eaveZ * (1 + ex * 0.04));
          uv.push(x / 4.8, t * Math.hypot(eaveZ, ridgeY - eaveY) / 2.4);
        }
      }
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const a = base + j * (nx + 1) + i, bb = a + 1, c = a + nx + 1, d = c + 1;
          if (sgn > 0) idx.push(a, c, bb, bb, c, d); else idx.push(a, bb, c, bb, d, c);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    b.addGeometry(g, new THREE.Matrix4(), WHITE);
    g.dispose();
  }

  gable(b, x, baseY, peakY, halfZ) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([x, baseY, -halfZ, x, baseY, halfZ, x, peakY, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([Math.sign(x), 0, 0, Math.sign(x), 0, 0, Math.sign(x), 0, 0], 3));
    g.setIndex(x > 0 ? [0, 2, 1] : [0, 1, 2]);
    b.addGeometry(g, new THREE.Matrix4(), WHITE);
    g.dispose();
  }

  /** Houses face -Z (the river side after placement). */
  buildHouse(kind) {
    const B = { woodDark: new GeoBuilder(), woodLight: new GeoBuilder(), plaster: new GeoBuilder(), roof: new GeoBuilder(), shoji: new GeoBuilder(), stone: new GeoBuilder(), black: new GeoBuilder() };
    if (kind === 'minka') {
      const W = 7, D = 5, fy = 0.55, wallTop = 2.95;
      const hx = W / 2, hz = D / 2;
      box(B.stone, W + 0.4, 0.3, D + 0.4, 0, 0.05, 0);
      box(B.woodLight, W, 0.16, D, 0, fy, 0);
      for (const x of [-hx + 0.1, -1.15, 1.15, hx - 0.1]) for (const z of [-hz + 0.1, hz - 0.1]) box(B.woodDark, 0.18, wallTop, 0.18, x, wallTop / 2, z);
      for (const z of [-hz + 0.1, 0, hz - 0.1]) for (const x of [-hx + 0.1, hx - 0.1]) box(B.woodDark, 0.18, wallTop, 0.18, x, wallTop / 2, z);
      // back + side walls: wooden lower panel, plaster upper
      box(B.woodDark, W - 0.2, 0.75, 0.08, 0, fy + 0.45, hz - 0.1, 0, 0, 0, 0.5);
      box(B.plaster, W - 0.2, wallTop - fy - 0.85, 0.08, 0, (wallTop + fy + 0.85) / 2, hz - 0.1);
      for (const sx of [-1, 1]) {
        box(B.woodDark, 0.08, 0.75, D - 0.2, sx * (hx - 0.1), fy + 0.45, 0, 0, 0, 0, 0.5);
        box(B.plaster, 0.08, wallTop - fy - 0.85, D - 0.2, sx * (hx - 0.1), (wallTop + fy + 0.85) / 2, 0);
      }
      // front: shoji screens between posts + plaster transom
      const bays = [[-hx + 0.1, -1.15], [-1.15, 1.15], [1.15, hx - 0.1]];
      for (const [a, c] of bays) {
        const w = c - a - 0.18;
        for (const k of [0, 1]) box(B.shoji, w / 2, 1.9, 0.05, a + 0.09 + w / 4 + (k * w) / 2, fy + 0.1 + 0.95, -hz + 0.12);
      }
      box(B.plaster, W - 0.2, wallTop - (fy + 2.05), 0.08, 0, (wallTop + fy + 2.05) / 2, -hz + 0.1);
      // beams
      box(B.woodDark, W + 0.2, 0.2, 0.22, 0, wallTop, -hz + 0.1); box(B.woodDark, W + 0.2, 0.2, 0.22, 0, wallTop, hz - 0.1);
      box(B.woodDark, 0.22, 0.2, D, -hx + 0.1, wallTop, 0); box(B.woodDark, 0.22, 0.2, D, hx - 0.1, wallTop, 0);
      // engawa veranda + stepping stone
      box(B.woodLight, W + 0.4, 0.1, 1.1, 0, fy - 0.04, -hz - 0.55);
      for (const x of [-hx, 0, hx]) box(B.woodDark, 0.14, fy, 0.14, x, fy / 2 - 0.05, -hz - 1.0);
      box(B.stone, 1.0, 0.25, 0.6, 0.6, 0.12, -hz - 1.5);
      // roof
      this.roof(B.roof, hx + 0.95, wallTop + 2.0, wallTop - 0.1, hz + 1.15, 0.28, 0.35);
      box(B.black, W + 2.1, 0.22, 0.34, 0, wallTop + 2.02, 0);
      for (const sx of [-1, 1]) this.gable(B.plaster, sx * (hx - 0.06), wallTop + 0.1, wallTop + 1.85, hz - 0.05);
      box(B.woodDark, 0.12, 0.12, D + 0.3, 0, wallTop + 0.55, 0);
    } else {
      // kura storehouse: thick white walls, dark base band, small window, heavy roof
      const W = 4.4, D = 3.6, H = 3.5;
      box(B.stone, W + 0.3, 0.35, D + 0.3, 0, 0.1, 0);
      box(B.black, W, 0.9, D, 0, 0.7, 0);
      box(B.plaster, W - 0.04, H - 1.1, D - 0.04, 0, 1.15 + (H - 1.15) / 2, 0);
      box(B.woodDark, 0.9, 1.5, 0.12, -0.6, 1.4, -D / 2 - 0.02);
      box(B.black, 0.7, 0.55, 0.1, 0.9, 2.6, -D / 2 - 0.03);
      box(B.woodDark, W + 0.3, 0.18, D + 0.3, 0, H + 0.02, 0);
      this.roof(B.roof, W / 2 + 0.7, H + 1.5, H - 0.05, D / 2 + 0.8, 0.15, 0.2);
      box(B.black, W + 1.5, 0.25, 0.36, 0, H + 1.52, 0);
      for (const sx of [-1, 1]) this.gable(B.plaster, sx * (W / 2 - 0.02), H + 0.1, H + 1.4, D / 2);
    }
    return this.toGroup(B);
  }

  buildTorii() {
    const B = { lacquer: new GeoBuilder(), black: new GeoBuilder() };
    for (const sx of [-1, 1]) {
      cyl(B.lacquer, 0.17, 0.21, 4.4, sx * 1.9, 2.2, 0, 14, 0, sx * 0.035);
      cyl(B.black, 0.25, 0.27, 0.45, sx * 1.98, 0.2, 0, 14);
    }
    box(B.lacquer, 5.0, 0.26, 0.2, 0, 3.4, 0);
    box(B.lacquer, 0.22, 0.75, 0.16, 0, 3.92, 0);
    box(B.black, 0.6, 0.7, 0.06, 0, 3.92, -0.1);
    const seg = 12, half = 3.3;
    for (let i = 0; i < seg; i++) {
      const x0 = -half + (2 * half * i) / seg, x1 = -half + (2 * half * (i + 1)) / seg;
      const yf = (x) => 4.38 + 0.32 * Math.pow(Math.abs(x) / half, 2.4);
      const xm = (x0 + x1) / 2, y0 = yf(x0), y1 = yf(x1);
      const ang = Math.atan2(y1 - y0, x1 - x0);
      const len = Math.hypot(x1 - x0, y1 - y0) + 0.02;
      box(B.lacquer, len, 0.22, 0.34, xm, (y0 + y1) / 2, 0, 0, 0, ang);
      box(B.black, len, 0.16, 0.42, xm, (y0 + y1) / 2 + 0.19, 0, 0, 0, ang);
    }
    return this.toGroup(B);
  }

  buildLantern() {
    const B = { stone: new GeoBuilder(), glow: new GeoBuilder() };
    cyl(B.stone, 0.34, 0.4, 0.22, 0, 0.11, 0, 6);
    cyl(B.stone, 0.1, 0.13, 0.75, 0, 0.6, 0, 10);
    cyl(B.stone, 0.32, 0.24, 0.16, 0, 1.05, 0, 6);
    box(B.stone, 0.08, 0.36, 0.38, -0.17, 1.31, 0); box(B.stone, 0.08, 0.36, 0.38, 0.17, 1.31, 0);
    box(B.glow, 0.27, 0.3, 0.3, 0, 1.31, 0);
    const roof = new THREE.ConeGeometry(0.5, 0.34, 6);
    B.stone.addGeometry(roof, makeMatrix(0, 1.66, 0), WHITE); roof.dispose();
    const jewel = new THREE.SphereGeometry(0.09, 10, 8);
    B.stone.addGeometry(jewel, makeMatrix(0, 1.88, 0, 0, 0, 0, 1, 1.3, 1), WHITE); jewel.dispose();
    const g = this.toGroup(B);
    for (const m of g.children) if (m.material === this.mats.glow) m.castShadow = false;
    const halo = new THREE.Sprite(this.haloMaterial());
    halo.position.set(0, 1.31, 0);
    halo.scale.set(1.4, 1.4, 1);
    halo.renderOrder = 3;
    g.add(halo);
    return g;
  }

  haloTexture() {
    if (this._haloTex) return this._haloTex;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const ctx = cv.getContext('2d');
    const gr = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,220,170,1)');
    gr.addColorStop(0.25, 'rgba(255,180,110,0.45)');
    gr.addColorStop(1, 'rgba(255,150,80,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, 64, 64);
    this._haloTex = new THREE.CanvasTexture(cv);
    this._haloTex.colorSpace = THREE.SRGBColorSpace;
    return this._haloTex;
  }

  /** Soft additive halo so lit lanterns read as glowing at dusk. */
  haloMaterial() {
    this._halo ||= new THREE.SpriteMaterial({ map: this.haloTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.8 });
    return this._halo;
  }

  /**
   * Wooden post with a small paper lantern (andon). Returned as parts so each chunk can draw all
   * of its lanterns with three instanced draws (frame, lit paper, halo points).
   */
  postLanternParts() {
    if (this._postLantern) return this._postLantern;
    const frame = new GeoBuilder(), paper = new GeoBuilder();
    box(frame, 0.09, 1.75, 0.09, 0, 0.875, 0);
    box(frame, 0.32, 0.05, 0.32, 0, 1.36, 0);
    box(paper, 0.22, 0.3, 0.22, 0, 1.54, 0);
    for (const [x, z] of [[-0.11, -0.11], [0.11, -0.11], [-0.11, 0.11], [0.11, 0.11]]) box(frame, 0.025, 0.32, 0.025, x, 1.54, z);
    const cap = new THREE.ConeGeometry(0.22, 0.14, 4);
    frame.addGeometry(cap, makeMatrix(0, 1.76, 0, 0, Math.PI / 4, 0), WHITE); cap.dispose();
    this._postLantern = {
      frame: frame.build(), paper: paper.build(), frameMat: this.mats.woodDark, paperMat: this.mats.paper,
      haloY: 1.54,
      haloMat: new THREE.PointsMaterial({
        map: this.haloTexture(), size: 1.5, sizeAttenuation: true, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, opacity: 0.85,
      }),
    };
    return this._postLantern;
  }

  buildJetty() {
    const B = { plank: new GeoBuilder(), woodDark: new GeoBuilder() };
    const L = 6.5;
    for (let i = 0; i < 26; i++) box(B.plank, 1.7, 0.06, 0.23, 0, 0.55, -i * 0.25, 0, 0, (i % 3 - 1) * 0.01);
    box(B.woodDark, 0.12, 0.14, L, -0.75, 0.46, -L / 2 + 0.2); box(B.woodDark, 0.12, 0.14, L, 0.75, 0.46, -L / 2 + 0.2);
    for (let k = 0; k < 4; k++) for (const sx of [-0.8, 0.8]) cyl(B.woodDark, 0.08, 0.09, 2.8, sx, -0.75, -0.4 - k * 2.0, 8);
    cyl(B.woodDark, 0.07, 0.07, 1.2, 0.8, 1.0, -L + 0.4, 8);
    return this.toGroup(B);
  }

  /** Arched bridge spanning `span` metres along local X. Cached by span. */
  bridge(span) {
    const key = Math.round(span * 2) / 2;
    if (!this.bridgeCache.has(key)) this.bridgeCache.set(key, this.buildBridge(key));
    const src = this.bridgeCache.get(key);
    const g = new THREE.Group();
    for (const m of src.children) {
      const c = new THREE.Mesh(m.geometry, m.material);
      c.castShadow = true; c.receiveShadow = true;
      g.add(c);
    }
    return g;
  }

  buildBridge(span) {
    const B = { plank: new GeoBuilder(), lacquer: new GeoBuilder(), bronze: new GeoBuilder(), woodDark: new GeoBuilder() };
    const h = span / 2, rise = 3.4, base = 1.0, W = 2.6, N = 44;
    const yAt = (x) => base + rise * (1 - Math.pow(x / h, 2));
    const col = WHITE;
    // deck top, underside and fascia boards as one strip
    for (let i = 0; i < N; i++) {
      const x0 = -h + (2 * h * i) / N, x1 = -h + (2 * h * (i + 1)) / N;
      const y0 = yAt(x0), y1 = yAt(x1);
      const ang = Math.atan2(y1 - y0, x1 - x0);
      const len = Math.hypot(x1 - x0, y1 - y0) + 0.01;
      box(B.plank, len, 0.12, W, (x0 + x1) / 2, (y0 + y1) / 2, 0, 0, 0, ang, 0.6);
      box(B.lacquer, len, 0.34, 0.08, (x0 + x1) / 2, (y0 + y1) / 2 - 0.18, -W / 2, 0, 0, ang);
      box(B.lacquer, len, 0.34, 0.08, (x0 + x1) / 2, (y0 + y1) / 2 - 0.18, W / 2, 0, 0, ang);
      if (i % 2 === 0) box(B.woodDark, 0.18, 0.22, W - 0.1, (x0 + x1) / 2, (y0 + y1) / 2 - 0.2, 0, 0, 0, ang);
    }
    // railings
    const posts = Math.round(span / 1.7);
    for (const sz of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= posts; i++) {
        const x = -h + 0.3 + ((2 * h - 0.6) * i) / posts;
        const y = yAt(x);
        box(B.lacquer, 0.14, 1.0, 0.14, x, y + 0.5, sz * (W / 2 - 0.07));
        pts.push(new THREE.Vector3(x, y + 0.95, sz * (W / 2 - 0.07)));
        if (i === 0 || i === posts) {
          const cap = new THREE.SphereGeometry(0.13, 10, 8);
          B.bronze.addGeometry(cap, makeMatrix(x, y + 1.1, sz * (W / 2 - 0.07), 0, 0, 0, 1, 1.25, 1), col); cap.dispose();
          const tip = new THREE.ConeGeometry(0.05, 0.2, 8);
          B.bronze.addGeometry(tip, makeMatrix(x, y + 1.33, sz * (W / 2 - 0.07)), col); tip.dispose();
        }
      }
      B.lacquer.addTube(pts, pts.map(() => 0.06), 6, col, { vScale: 0.3 });
      const mid = pts.map((p) => p.clone().setY(p.y - 0.45));
      B.lacquer.addTube(mid, mid.map(() => 0.035), 5, col, { vScale: 0.3 });
    }
    // piers near both banks
    for (const sx of [-1, 1]) {
      const x = sx * (h - 3.2);
      const y = yAt(x);
      for (const sz of [-1, 1]) cyl(B.woodDark, 0.16, 0.18, y + 2.2, x, (y - 2.2) / 2, sz * 0.95, 10);
      box(B.woodDark, 0.3, 0.25, W + 0.4, x, y - 0.4, 0);
    }
    return this.toGroup(B);
  }
}

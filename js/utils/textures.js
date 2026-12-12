// All textures are painted procedurally on canvases / typed arrays at start-up.
import * as THREE from 'three';
import { mulberry32 } from './math.js';

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}

function colorTexture(c, { repeat = true, aniso = 8, srgb = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

/** Tileable value noise (period in lattice cells). */
function tileNoise(period, rand) {
  const g = new Float32Array(period * period);
  for (let i = 0; i < g.length; i++) g[i] = rand();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
    const x0 = ((xi % period) + period) % period, y0 = ((yi % period) + period) % period;
    const x1 = (x0 + 1) % period, y1 = (y0 + 1) % period;
    const a = g[y0 * period + x0], b = g[y0 * period + x1], c = g[y1 * period + x0], d = g[y1 * period + x1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

/** Tileable fbm field of size×size samples, values ~[0,1]. */
function fbmField(size, basePeriod, octaves, seed, gain = 0.5) {
  const rand = mulberry32(seed);
  const layers = [];
  for (let o = 0; o < octaves; o++) layers.push(tileNoise(basePeriod << o, rand));
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let s = 0, amp = 1, norm = 0;
      for (let o = 0; o < octaves; o++) {
        const p = basePeriod << o;
        s += layers[o]((x / size) * p, (y / size) * p) * amp;
        norm += amp; amp *= gain;
      }
      out[y * size + x] = s / norm;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Foliage atlas: [blossom | pine]  over  [leaves | bark]   (canvas top = v 1)
export const ATLAS = {
  blossom: [0.0, 0.5, 0.5, 1.0],
  pine: [0.5, 0.5, 1.0, 1.0],
  leaf: [0.0, 0.0, 0.5, 0.5],
  bark: [0.53, 0.03, 0.97, 0.47],
};

function drawSakuraFlower(ctx, x, y, r, rot, light, deep, rand) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const grad = ctx.createRadialGradient(0, 0, r * 0.05, 0, 0, r);
  grad.addColorStop(0, deep);
  grad.addColorStop(0.45, light);
  grad.addColorStop(1, light);
  ctx.fillStyle = grad;
  for (let i = 0; i < 5; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI * 2) / 5 + (rand() - 0.5) * 0.25);
    const pr = r * (0.88 + rand() * 0.2);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-pr * 0.6, -pr * 0.2, -pr * 0.62, -pr * 0.92, -pr * 0.2, -pr);
    ctx.lineTo(0, -pr * 0.83);
    ctx.lineTo(pr * 0.2, -pr);
    ctx.bezierCurveTo(pr * 0.62, -pr * 0.92, pr * 0.6, -pr * 0.2, 0, 0);
    ctx.fill();
    ctx.restore();
  }
  ctx.strokeStyle = 'rgba(196, 70, 104, 0.85)';
  ctx.lineWidth = Math.max(0.7, r * 0.045);
  for (let k = 0; k < 9; k++) {
    const a = rand() * Math.PI * 2, l = r * (0.28 + rand() * 0.14);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(a) * l, Math.sin(a) * l); ctx.stroke();
    ctx.fillStyle = 'rgba(244, 214, 120, 0.95)';
    ctx.beginPath(); ctx.arc(Math.cos(a) * l, Math.sin(a) * l, Math.max(0.8, r * 0.05), 0, 7); ctx.fill();
  }
  ctx.fillStyle = 'rgba(205, 74, 108, 0.9)';
  ctx.beginPath(); ctx.arc(0, 0, r * 0.12, 0, 7); ctx.fill();
  ctx.restore();
}

function blobPoints(rand, count, cx, cy, radius, subCenters) {
  const centers = [];
  for (let i = 0; i < subCenters; i++) {
    const a = rand() * Math.PI * 2, d = rand() * radius * 0.5;
    centers.push([cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.85]);
  }
  const pts = [];
  let guard = 0;
  while (pts.length < count && guard++ < count * 20) {
    const c = centers[Math.floor(rand() * centers.length)];
    const g1 = (rand() + rand() + rand() - 1.5) * 0.9, g2 = (rand() + rand() + rand() - 1.5) * 0.9;
    const x = c[0] + g1 * radius * 0.55, y = c[1] + g2 * radius * 0.5;
    const dd = Math.hypot(x - cx, y - cy);
    if (dd < radius) pts.push([x, y, dd / radius]);
  }
  return pts;
}

export function makeFoliageAtlas() {
  const S = 1024, H = 512;
  const [c, ctx] = canvas(S);
  const rand = mulberry32(7);

  // tiny-alpha background tints keep mip-maps from bleeding black into the cards
  ctx.fillStyle = 'rgba(244,190,208,0.012)'; ctx.fillRect(0, 0, H, H);
  ctx.fillStyle = 'rgba(70,96,60,0.012)'; ctx.fillRect(H, 0, H, H);
  ctx.fillStyle = 'rgba(96,140,70,0.012)'; ctx.fillRect(0, H, H, H);

  // --- blossoms (top-left)
  {
    const pts = blobPoints(rand, 240, 256, 262, 236, 6);
    pts.sort((a, b) => a[1] - b[1]);
    // a few faint twigs behind (dark, they read as scratches across a dense canopy)
    ctx.strokeStyle = 'rgba(122, 82, 80, 0.32)';
    for (let i = 0; i < 3; i++) {
      ctx.lineWidth = 1.5 + rand() * 1.5;
      ctx.beginPath();
      ctx.moveTo(256 + (rand() - 0.5) * 60, 470);
      ctx.quadraticCurveTo(256 + (rand() - 0.5) * 300, 300, 256 + (rand() - 0.5) * 380, 80 + rand() * 180);
      ctx.stroke();
    }
    for (const [x, y, e] of pts) {
      const r = (13 + rand() * 11) * (1 - e * 0.35);
      const shade = 0.82 + 0.18 * (1 - y / 512) + (rand() - 0.5) * 0.08;
      const pick = rand();
      const base = pick < 0.35 ? [255, 236, 242] : pick < 0.75 ? [252, 208, 222] : [246, 178, 200];
      const light = `rgb(${Math.min(255, base[0] * shade) | 0},${Math.min(255, base[1] * shade) | 0},${Math.min(255, base[2] * shade) | 0})`;
      const deep = `rgb(${(236 * shade) | 0},${(132 * shade) | 0},${(160 * shade) | 0})`;
      if (rand() < 0.08) {
        ctx.fillStyle = 'rgba(225, 98, 136, 0.95)';
        ctx.beginPath(); ctx.ellipse(x, y, r * 0.35, r * 0.5, rand() * 3, 0, 7); ctx.fill();
      } else {
        drawSakuraFlower(ctx, x, y, r, rand() * 6.28, light, deep, rand);
      }
      if (rand() < 0.06) {
        ctx.fillStyle = 'rgba(126, 140, 70, 0.9)';
        ctx.beginPath(); ctx.ellipse(x + r, y + r * 0.6, r * 0.55, r * 0.22, rand() * 3, 0, 7); ctx.fill();
      }
    }
  }

  // --- pine needles (top-right)
  {
    ctx.save();
    ctx.beginPath(); ctx.rect(H, 0, H, H); ctx.clip();
    const clumps = blobPoints(rand, 34, H + 256, 256, 220, 4);
    clumps.sort((a, b) => a[1] - b[1]);
    for (const [cx, cy, e] of clumps) {
      const len = 55 + rand() * 40 * (1 - e * 0.4);
      for (let k = 0; k < 85; k++) {
        const a = -Math.PI / 2 + (rand() - 0.5) * 2.7;
        const l = len * (0.6 + rand() * 0.4);
        const g = 0.65 + rand() * 0.45;
        ctx.strokeStyle = `rgba(${(46 * g) | 0},${(78 * g) | 0},${(44 * g) | 0},0.95)`;
        ctx.lineWidth = 1.2 + rand() * 1.4;
        ctx.beginPath(); ctx.moveTo(cx, cy + 18);
        ctx.lineTo(cx + Math.cos(a) * l, cy + 18 + Math.sin(a) * l * 0.8);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // --- broad leaves (bottom-left)
  {
    const pts = blobPoints(rand, 190, 256, H + 256, 232, 5);
    for (const [x, y, e] of pts) {
      const r = (16 + rand() * 12) * (1 - e * 0.3);
      const g = 0.75 + rand() * 0.4 - (y - H) / 512 * 0.15;
      const a = rand() * Math.PI * 2;
      ctx.save(); ctx.translate(x, y); ctx.rotate(a);
      ctx.fillStyle = `rgb(${(84 * g) | 0},${(128 * g) | 0},${(56 * g) | 0})`;
      ctx.beginPath();
      ctx.moveTo(-r, 0); ctx.quadraticCurveTo(0, -r * 0.55, r, 0); ctx.quadraticCurveTo(0, r * 0.55, -r, 0);
      ctx.fill();
      ctx.strokeStyle = 'rgba(200, 220, 150, 0.35)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-r * 0.9, 0); ctx.lineTo(r * 0.9, 0); ctx.stroke();
      ctx.restore();
    }
  }

  // --- bark (bottom-right): grey-brown with the horizontal lenticels typical of cherry trees
  {
    ctx.fillStyle = '#5b4843'; ctx.fillRect(H, H, H, H);
    for (let i = 0; i < 2600; i++) {
      const x = H + rand() * H, y = H + rand() * H;
      const g = 60 + rand() * 50;
      ctx.fillStyle = `rgba(${g + 20},${g},${g - 6},${0.25 + rand() * 0.3})`;
      ctx.fillRect(x, y, 1 + rand() * 2, 6 + rand() * 26);
    }
    for (let i = 0; i < 340; i++) {
      const x = H + rand() * H, y = H + rand() * H;
      ctx.fillStyle = rand() < 0.6 ? 'rgba(40,28,26,0.75)' : 'rgba(150,128,116,0.55)';
      ctx.fillRect(x, y, 8 + rand() * 26, 1.5 + rand() * 2);
    }
  }

  const tex = colorTexture(c, { repeat: false, aniso: 8 });
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

// ---------------------------------------------------------------------------------------------
export function makeWoodTexture({ base = '#8a6446', dark = '#4a3022', planks = 8, seed = 3, size = 512 } = {}) {
  const [c, ctx] = canvas(size);
  const rand = mulberry32(seed);
  ctx.fillStyle = base; ctx.fillRect(0, 0, size, size);
  const ph = size / planks;
  for (let p = 0; p < planks; p++) {
    const v = 0.85 + rand() * 0.3;
    ctx.fillStyle = `rgba(${v > 1 ? 255 : 0},${v > 1 ? 230 : 0},${v > 1 ? 200 : 0},${Math.abs(v - 1) * 0.5})`;
    ctx.fillRect(0, p * ph, size, ph);
    for (let k = 0; k < 26; k++) {
      const y0 = p * ph + rand() * ph;
      const amp = 1 + rand() * 3, freq = 0.01 + rand() * 0.02, phase = rand() * 6;
      ctx.strokeStyle = `rgba(40,24,14,${0.08 + rand() * 0.18})`;
      ctx.lineWidth = 0.6 + rand() * 1.2;
      ctx.beginPath();
      for (let x = 0; x <= size; x += 8) {
        const y = y0 + Math.sin(x * freq + phase) * amp;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = dark; ctx.globalAlpha = 0.8;
    ctx.fillRect(0, p * ph, size, 2);
    ctx.globalAlpha = 1;
    const joint = rand() * size;
    ctx.fillStyle = 'rgba(30,18,10,0.6)'; ctx.fillRect(joint, p * ph, 2, ph);
  }
  return colorTexture(c);
}

export function makeStrawTexture(seed = 5) {
  const S = 256;
  const [c, ctx] = canvas(S);
  const rand = mulberry32(seed);
  ctx.fillStyle = '#b89a5e'; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 2400; i++) {
    const x = rand() * S, y = rand() * S, l = 10 + rand() * 30;
    const g = rand();
    ctx.strokeStyle = g < 0.5 ? `rgba(120,92,48,${0.3 + rand() * 0.4})` : `rgba(232,208,150,${0.3 + rand() * 0.4})`;
    ctx.lineWidth = 0.6 + rand();
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rand() - 0.5) * 3, y + l); ctx.stroke();
  }
  return colorTexture(c);
}

export function makeRoofTileTexture() {
  const S = 512;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#3d424b'; ctx.fillRect(0, 0, S, S);
  const cw = 32, rh = 64;
  for (let x = 0; x < S; x += cw) {
    const g = ctx.createLinearGradient(x, 0, x + cw, 0);
    g.addColorStop(0, '#2b2f36'); g.addColorStop(0.45, '#6a717d'); g.addColorStop(0.6, '#59606b'); g.addColorStop(1, '#2a2e35');
    ctx.fillStyle = g; ctx.fillRect(x + 2, 0, cw - 4, S);
  }
  for (let y = 0; y < S; y += rh) {
    ctx.fillStyle = 'rgba(15,17,22,0.75)'; ctx.fillRect(0, y, S, 4);
    for (let x = 0; x < S; x += cw) {
      ctx.fillStyle = 'rgba(110,118,130,0.6)';
      ctx.beginPath(); ctx.arc(x + cw / 2, y + 6, cw * 0.38, 0, Math.PI); ctx.fill();
    }
  }
  const rand = mulberry32(9);
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = `rgba(${rand() < 0.5 ? '20,22,26' : '150,150,140'},${rand() * 0.15})`;
    ctx.fillRect(rand() * S, rand() * S, 2 + rand() * 6, 2 + rand() * 6);
  }
  return colorTexture(c);
}

export function makePlasterTexture() {
  const S = 256;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#ebe5d8'; ctx.fillRect(0, 0, S, S);
  const rand = mulberry32(11);
  for (let i = 0; i < 4000; i++) {
    ctx.fillStyle = rand() < 0.5 ? 'rgba(120,110,95,0.07)' : 'rgba(255,255,250,0.1)';
    ctx.fillRect(rand() * S, rand() * S, 1 + rand() * 4, 1 + rand() * 4);
  }
  return colorTexture(c);
}

export function makeShojiTexture() {
  const W = 256, H = 256;
  const [c, ctx] = canvas(W, H);
  ctx.fillStyle = '#f3ead6'; ctx.fillRect(0, 0, W, H);
  const rand = mulberry32(13);
  for (let i = 0; i < 1500; i++) {
    ctx.fillStyle = `rgba(200,180,140,${rand() * 0.08})`;
    ctx.fillRect(rand() * W, rand() * H, 2, 2);
  }
  ctx.fillStyle = '#3b2a20';
  for (let i = 0; i <= 4; i++) ctx.fillRect((i * W) / 4 - 3, 0, 6, H);
  for (let j = 0; j <= 6; j++) ctx.fillRect(0, (j * H) / 6 - 3, W, 6);
  ctx.fillRect(0, 0, 10, H); ctx.fillRect(W - 10, 0, 10, H);
  return colorTexture(c);
}

export function makeFabricTexture() {
  const S = 256;
  const [c, ctx] = canvas(S);
  ctx.fillStyle = '#263a5a'; ctx.fillRect(0, 0, S, S);
  const rand = mulberry32(17);
  for (let x = 0; x < S; x += 4) {
    ctx.fillStyle = `rgba(${rand() < 0.5 ? '10,20,40' : '70,90,130'},${0.12 + rand() * 0.1})`;
    ctx.fillRect(x, 0, 2, S);
  }
  // an original stitched "running wave" motif
  ctx.strokeStyle = 'rgba(214, 224, 240, 0.32)';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([3, 3]);
  for (let y = 16; y < S; y += 32) {
    ctx.beginPath();
    for (let x = 0; x <= S; x += 4) {
      const yy = y + Math.sin((x / S) * Math.PI * 8) * 5;
      if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
  return colorTexture(c);
}

export function makeStoneTexture(seed = 19) {
  const S = 256;
  const f = fbmField(S, 8, 4, seed);
  const [c, ctx] = canvas(S);
  const img = ctx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    const v = 120 + (f[i] - 0.5) * 120;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v * 0.98; img.data[i * 4 + 2] = v * 0.94; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return colorTexture(c);
}

/** Linear (non-colour) detail map multiplied onto vertex-coloured terrain. */
export function makeGroundDetailTexture() {
  const S = 256;
  const f = fbmField(S, 8, 5, 23, 0.55);
  const rand = mulberry32(29);
  const data = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    let v = 0.78 + (f[i] - 0.5) * 0.45 + (rand() - 0.5) * 0.1;
    v = Math.max(0.45, Math.min(1, v));
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v * 255;
    data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Tileable normal map for the water surface (tangent space, +Z up). */
export function makeWaterNormalTexture() {
  const S = 256;
  const h = fbmField(S, 4, 5, 31, 0.52);
  const h2 = fbmField(S, 16, 2, 37, 0.5);
  const data = new Uint8Array(S * S * 4);
  const H = (x, y) => {
    const i = (((y % S) + S) % S) * S + (((x % S) + S) % S);
    return h[i] + h2[i] * 0.35;
  };
  const strength = 7.0;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const l = Math.hypot(dx, dy, 1);
      const i = (y * S + x) * 4;
      data[i] = ((-dx / l) * 0.5 + 0.5) * 255;
      data[i + 1] = ((-dy / l) * 0.5 + 0.5) * 255;
      data[i + 2] = ((1 / l) * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

/** Two independent tileable fbm fields in R and G (mist, foam). */
export function makeNoiseTexture() {
  const S = 256;
  const a = fbmField(S, 4, 5, 41, 0.55);
  const b = fbmField(S, 8, 4, 43, 0.5);
  const data = new Uint8Array(S * S * 4);
  for (let i = 0; i < S * S; i++) {
    data[i * 4] = a[i] * 255; data[i * 4 + 1] = b[i] * 255; data[i * 4 + 2] = 0; data[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

export function makeLanternTexture() {
  const W = 256, H = 256;
  const [c, ctx] = canvas(W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#3a1c14'); g.addColorStop(0.1, '#c8432e'); g.addColorStop(0.5, '#f0e2c8');
  g.addColorStop(0.9, '#c8432e'); g.addColorStop(1, '#3a1c14');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(80,40,30,0.35)'; ctx.lineWidth = 2;
  for (let y = 20; y < H; y += 18) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  return colorTexture(c);
}

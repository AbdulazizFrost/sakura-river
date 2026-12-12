// SAKURA — A Japanese River Journey. Application bootstrap, frame loop and settings.
import * as THREE from 'three';
import {
  loadSettings, saveSettings, hasSavedSettings, QUALITY_PRESETS, REFLECTION_SCALE, AMBIENT_LEVELS, REBASE_STEP, REBASE_DISTANCE, TIMES,
} from './config.js';
import { createNoise1D, clamp } from './utils/math.js';
import * as TX from './utils/textures.js';
import { G, Sky, Mountains, Lighting, applyTimeOfDay, bakeEnvironment, patchMaterial } from './world/atmosphere.js';
import { Water, LAYER_NO_REFLECT, LAYER_WATER } from './world/water.js';
import { createTreeGeometries, createTreeMaterial, createGrassGeometry, createGrassMaterial, createRockGeometry, createRockMaterial, createForegroundBranch } from './world/flora.js';
import { Structures } from './world/structures.js';
import { ChunkManager } from './world/chunks.js';
import { Boat } from './world/boat.js';
import { loadBoatmanModel } from './world/boatmanModel.js';
import { heightAt, shoreDistance } from './world/terrain.js';
import { centerX, halfWidth } from './world/riverPath.js';
import { Petals } from './fx/petals.js';
import { Birds } from './fx/birds.js';
import { Mist } from './fx/mist.js';
import { CameraRig, SHOT_NAMES } from './camera/cameraRig.js';
import { Soundscape } from './audio/soundscape.js';
import { UI } from './ui/ui.js';

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

class App {
  constructor() {
    // first visit: measure the frame rate on the title screen and step the preset down if needed
    this.autoTune = hasSavedSettings() ? null : { frames: 0, time: 0, warm: 1.5 };
    this.settings = loadSettings();
    this.stage = document.getElementById('stage');
    this.ui = new UI(this);
    this.audio = new Soundscape();
    this.time = 0;
    this.started = false;
    this.gustNoise = createNoise1D(77);
    this.dirNoise = createNoise1D(91);
    this.fpsFrames = 0;
    this.fpsTime = performance.now();
    this.petalSources = [];
    this.petalSourceTimer = 0;
    this._v = new THREE.Vector3();
    this._target = new THREE.Vector3();
    this._head = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._boatPath = new THREE.Vector3();
    this.init().catch((err) => {
      console.error(err);
      this.ui.progress(1, 'Could not start WebGL: ' + err.message);
    });
  }

  async init() {
    const S = this.settings;
    this.ui.progress(0.04, 'Painting textures…');
    await nextFrame();
    this.tex = {
      atlas: TX.makeFoliageAtlas(),
      woodDark: TX.makeWoodTexture({ base: '#5e4434', dark: '#2a1a12', seed: 3 }),
      woodLight: TX.makeWoodTexture({ base: '#a7865f', dark: '#5a4028', seed: 5 }),
      hullWood: TX.makeWoodTexture({ base: '#7d5a3e', dark: '#3a2617', planks: 6, seed: 8 }),
      deckWood: TX.makeWoodTexture({ base: '#9b7a56', dark: '#4d3620', planks: 10, seed: 12 }),
      straw: TX.makeStrawTexture(),
      roof: TX.makeRoofTileTexture(),
      plaster: TX.makePlasterTexture(),
      shoji: TX.makeShojiTexture(),
      fabric: TX.makeFabricTexture(),
      stone: TX.makeStoneTexture(),
      ground: TX.makeGroundDetailTexture(),
      waterNormal: TX.makeWaterNormalTexture(),
      noise: TX.makeNoiseTexture(),
      lantern: TX.makeLanternTexture(),
    };

    this.ui.progress(0.16, 'Growing sakura trees…');
    await nextFrame();
    const treeGeos = createTreeGeometries();
    const { mat: treeMat, depth: treeDepth } = createTreeMaterial(this.tex.atlas);

    this.ui.progress(0.3, 'Building the village…');
    await nextFrame();
    const structures = new Structures(this.tex);
    const terrainMat = patchMaterial(new THREE.MeshStandardMaterial({ vertexColors: true, map: this.tex.ground, roughness: 0.95, metalness: 0 }));

    // ---- renderer, scene, camera
    this.createRenderer();
    const scene = (this.scene = new THREE.Scene());
    scene.fog = new THREE.FogExp2(0xdddddd, 0.005);
    this.camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 6000);
    this.camera.layers.enable(LAYER_NO_REFLECT);
    this.camera.layers.enable(LAYER_WATER);
    scene.add(this.camera);

    this.sky = new Sky(S.water === 'low' ? 'low' : 'high');
    this.mountains = new Mountains();
    this.lighting = new Lighting(scene);
    this.water = new Water({ normalMap: this.tex.waterNormal, noise: this.tex.noise });
    this.mist = new Mist(this.tex.noise);
    scene.add(this.sky.mesh, this.mountains.group, this.mist.group);

    this.worldRoot = new THREE.Group();
    scene.add(this.worldRoot);

    this.ui.progress(0.38, 'Carving the river…');
    await nextFrame();
    this.chunks = new ChunkManager({
      structures, water: this.water, treeGeos, treeMat, treeDepth, terrainMat,
      grassGeo: createGrassGeometry(), grassMat: createGrassMaterial(),
      rockGeos: [createRockGeometry(3), createRockGeometry(8)], rockMat: createRockMaterial(this.tex.stone),
    }, S);
    this.worldRoot.add(this.chunks.root);

    this.boat = new Boat(this.tex);
    this.worldRoot.add(this.boat.group);
    const boatmanLoad = loadBoatmanModel('assets/boatman/', Math.min(8, this.renderer.capabilities.getMaxAnisotropy()));
    this.petals = new Petals();
    this.birds = new Birds();
    this.worldRoot.add(this.petals.mesh, this.birds.mesh);

    const branchGeo = createForegroundBranch();
    // the foreground branch is often back-lit, so it gets a gentle emissive lift from its own texture
    const branchMat = patchMaterial(new THREE.MeshStandardMaterial({
      map: this.tex.atlas, emissiveMap: this.tex.atlas, emissive: new THREE.Color('#8a6470'), vertexColors: true,
      alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.85, metalness: 0,
    }), { wind: 0.12, flutter: 0.02, softNormals: true, translucency: 0.8 });
    const branch = new THREE.Mesh(branchGeo, branchMat);
    branch.scale.setScalar(0.62);
    this.rig = new CameraRig(this.camera, this.stage, branch);
    this.rig.onModeChange = (m) => {
      if (this.started) this.ui.toast({ follow: 'Follow camera', orbit: 'Free orbit — drag to rotate, wheel to zoom', cinematic: 'Cinematic camera' }[m]);
      this.ui.refreshHud();
    };
    this.rig.shotDuration = S.shotDuration;

    this.applyAll();

    // ---- build the first stretch of river with a progress bar
    this.chunks.plan(this.boat.s);
    const total = Math.max(1, this.chunks.jobs.length);
    while (this.chunks.jobs.length) {
      this.chunks.update(this.boat.s, 30);
      this.ui.progress(0.42 + 0.5 * (1 - this.chunks.jobs.length / total), 'Carving the river…');
      await nextFrame();
    }
    this.ui.progress(0.93, 'Waking the boatman…');
    const boatman = await boatmanLoad;
    if (boatman) this.boat.useModel(boatman);
    this.ui.progress(0.95, 'Warming up shaders…');
    await nextFrame();
    this.rig.setMode('cinematic');
    this.update(0.016);
    this.renderer.compile(scene, this.camera);
    this.render();

    window.addEventListener('resize', () => this.resize());
    document.addEventListener('fullscreenchange', () => this.resize());
    this.resize();
    this.ui.progress(1, 'Ready');
    this.ui.showTitle();
    this.last = performance.now();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  createRenderer() {
    const S = this.settings;
    if (this.renderer) {
      this.renderer.setAnimationLoop(null);
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer.domElement.remove();
    }
    const canvas = document.createElement('canvas');
    this.stage.prepend(canvas);
    const r = new THREE.WebGLRenderer({ canvas, antialias: S.antialias, powerPreference: 'high-performance', alpha: false, stencil: false });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.shadowMap.autoUpdate = false;
    this.renderer = r;
    this.currentAA = S.antialias;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.ui.toast('Graphics context lost — restoring…'); });
  }

  recreateRenderer() {
    const wasLooping = !!this.last;
    this.createRenderer();
    if (this.water.rt) { this.water.rt.dispose(); this.water.rt = null; }
    const sh = this.lighting.sun.shadow;
    if (sh.map) { sh.map.dispose(); sh.map = null; }
    applyTimeOfDay(this.settings.timeOfDay, this.envTargets());
    bakeEnvironment(this.renderer, this.sky, this.scene);
    this.resize();
    if (wasLooping) this.renderer.setAnimationLoop(() => this.frame());
  }

  envTargets() {
    return { scene: this.scene, renderer: this.renderer, sky: this.sky, mountains: this.mountains, lighting: this.lighting };
  }

  // ------------------------------------------------------------------ settings
  applyAll() {
    const S = this.settings;
    const t = applyTimeOfDay(S.timeOfDay, this.envTargets());
    this.water.setPalette(t);
    this.mist.setPalette(t);
    bakeEnvironment(this.renderer, this.sky, this.scene);
    this.lighting.sun.castShadow = S.shadows;
    this.lighting.setShadowMapSize(S.shadowMapSize || 2048);
    this.water.setQuality(S.water, REFLECTION_SCALE[S.reflection] ?? 0);
    const amb = AMBIENT_LEVELS[S.ambient] || AMBIENT_LEVELS.high;
    this.petals.setCount(amb.petals);
    this.birds.setCount(amb.birds);
    this.mist.setLevel(amb.mist);
    this.rig.shotDuration = S.shotDuration;
    this.audio.setVolumes(S.volumes, S.muted);
    this.applyFraming();
  }

  updateSettings(patch) {
    const S = this.settings;
    const prev = { ...S };
    Object.assign(S, patch);
    if (patch.quality && patch.quality !== 'custom' && QUALITY_PRESETS[patch.quality]) Object.assign(S, QUALITY_PRESETS[patch.quality]);
    saveSettings(S);
    const changed = (k) => JSON.stringify(prev[k]) !== JSON.stringify(S[k]);

    if (changed('antialias') && S.antialias !== this.currentAA) this.recreateRenderer();
    if (changed('timeOfDay')) {
      const t = applyTimeOfDay(S.timeOfDay, this.envTargets());
      this.water.setPalette(t);
      this.mist.setPalette(t);
      bakeEnvironment(this.renderer, this.sky, this.scene);
      this.ui.toast(TIMES[S.timeOfDay].label);
    }
    if (changed('shadows')) this.lighting.sun.castShadow = S.shadows;
    if (changed('shadowMapSize')) this.lighting.setShadowMapSize(S.shadowMapSize);
    if (changed('reflection') || changed('water')) {
      this.water.setQuality(S.water, REFLECTION_SCALE[S.reflection] ?? 0);
      this.sky.setQuality(S.water === 'low' ? 'low' : 'high');
      this.resize();
    }
    if (changed('ambient')) {
      const amb = AMBIENT_LEVELS[S.ambient];
      this.petals.setCount(amb.petals);
      this.birds.setCount(amb.birds);
      this.mist.setLevel(amb.mist);
    }
    if (changed('resolution')) this.resize();
    if (['viewDistance', 'grassDensity', 'treeDensity', 'water'].some(changed)) {
      this.chunks.rebuild(S, this.boat.s);
      this.petalSources.length = 0;
    }
    if (changed('volumes') || changed('muted')) this.audio.setVolumes(S.volumes, S.muted);
    if (changed('shotDuration')) this.rig.shotDuration = S.shotDuration;
    if (changed('framing')) this.applyFraming();
    this.ui.refreshHud();
  }

  // ------------------------------------------------------------------ actions
  start() {
    this.started = true;
    this.audio.start(this.settings.volumes, this.settings.muted);
    this.rig.setMode(this.settings.cameraMode || 'follow');
    if (this.rig.mode !== 'cinematic') this.rig.cinematicEntry = null;
  }

  setCameraMode(mode) {
    this.rig.setMode(mode);
    this.settings.cameraMode = mode;
    saveSettings(this.settings);
    this.ui.refreshHud();
  }

  cycleCamera() {
    const order = ['follow', 'orbit', 'cinematic'];
    this.setCameraMode(order[(order.indexOf(this.rig.mode) + 1) % order.length]);
  }

  setFraming(f) { this.updateSettings({ framing: f }); this.ui.toast({ full: 'Full-window framing', landscape: '16:9 landscape framing', portrait: '9:16 vertical framing (Reels)' }[f]); }
  cycleFraming() {
    const order = ['full', 'landscape', 'portrait'];
    this.setFraming(order[(order.indexOf(this.settings.framing) + 1) % order.length]);
  }

  applyFraming() {
    document.body.classList.toggle('portrait', this.settings.framing === 'portrait');
    this.resize();
  }

  toggleMute() {
    this.updateSettings({ muted: !this.settings.muted });
    this.ui.toast(this.settings.muted ? 'Sound muted' : 'Sound on');
  }

  toggleUiHidden() {
    document.body.classList.toggle('ui-hidden');
  }

  setRecording(on) {
    document.body.classList.toggle('recording', on);
    if (on) this.ui.closeSettings();
    else this.ui.toast('Recording mode off');
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => this.ui.toast('Fullscreen is not available here'));
    else document.exitFullscreen?.();
  }

  screenshot() {
    this.render();
    const canvas = this.renderer.domElement;
    canvas.toBlob((blob) => {
      if (!blob) { this.ui.toast('Screenshot failed'); return; }
      const a = document.createElement('a');
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      a.download = `sakura-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
      a.href = URL.createObjectURL(blob);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      if (!document.body.classList.contains('recording')) this.ui.toast(`Screenshot saved (${canvas.width}×${canvas.height})`);
    }, 'image/png');
  }

  resize() {
    if (!this.renderer) return;
    const W = window.innerWidth, H = window.innerHeight;
    let w = W, h = H;
    const f = this.settings.framing;
    if (f === 'portrait') { h = H; w = Math.round((H * 9) / 16); if (w > W) { w = W; h = Math.round((W * 16) / 9); } }
    else if (f === 'landscape') { w = W; h = Math.round((W * 9) / 16); if (h > H) { h = H; w = Math.round((H * 16) / 9); } }
    this.stage.style.width = `${w}px`;
    this.stage.style.height = `${h}px`;
    const pr = clamp(Math.min(window.devicePixelRatio || 1, 2) * this.settings.resolution, 0.4, 3);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.rig.portrait = w / h < 0.8;
    this.water.setSize(w * pr, h * pr);
  }

  // ------------------------------------------------------------------ frame
  frame() {
    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.0001, (now - this.last) / 1000));
    this.last = now;
    this.update(dt);
    this.render();
    if (this.autoTune) this.tuneQuality(dt);
    this.fpsFrames++;
    if (now - this.fpsTime > 1000) {
      if (this.settings.showFps) {
        const info = this.renderer.info.render;
        this.ui.updateFps(Math.round((this.fpsFrames * 1000) / (now - this.fpsTime)), `${info.calls} draws · ${(info.triangles / 1000).toFixed(0)}k tris${this.rig.currentShotName() ? ' · ' + this.rig.currentShotName() : ''}`);
      }
      this.fpsFrames = 0;
      this.fpsTime = now;
    }
  }

  tuneQuality(dt) {
    const a = this.autoTune;
    if (a.warm > 0) { a.warm -= dt; return; }
    a.frames++; a.time += dt;
    if (a.time < 3) return;
    const fps = a.frames / a.time;
    const order = ['low', 'medium', 'high', 'ultra'];
    const i = order.indexOf(this.settings.quality);
    if (fps < 40 && i > 0) {
      const q = order[fps < 24 && i > 1 ? i - 2 : i - 1];
      this.updateSettings({ quality: q });
      this.ui.toast(`Quality set to ${q[0].toUpperCase() + q.slice(1)} for smooth playback`, 3200);
      Object.assign(a, { frames: 0, time: 0, warm: 1.5 });
      if (q !== 'low') return;
    }
    this.autoTune = null;
  }

  update(dt) {
    this.time += dt;
    const t = this.time;
    G.uTime.value = t;
    const gust = clamp(0.35 + 0.65 * this.gustNoise(t * 0.09) + 0.25 * this.gustNoise(t * 0.31 + 40), 0, 1);
    G.uGust.value = gust * 0.85;
    const wa = 0.5 + this.dirNoise(t * 0.012) * 0.9;
    G.uWind.value.set(Math.cos(wa), Math.sin(wa));

    // boat + world origin re-basing
    this.boat.update(dt, this.settings.boatSpeed);
    const bz = this.boat.group.position.z;
    if (Math.abs(bz + this.worldRoot.position.z) > REBASE_DISTANCE) {
      const newRoot = Math.round(-bz / REBASE_STEP) * REBASE_STEP;
      const delta = newRoot - this.worldRoot.position.z;
      this.worldRoot.position.z = newRoot;
      this.camera.position.z += delta;
      this.rig.rebase(delta);
    }
    const rootZ = this.worldRoot.position.z;
    this.worldRoot.updateMatrixWorld(true);

    this.chunks.update(this.boat.s, this.started ? 3 : 5);

    const target = this.boat.group.getWorldPosition(this._target);
    const fwd = this.boat.forward;
    this._right.set(-fwd.z, 0, fwd.x);
    this.boat.headWorld(this._head);
    this.rig.update(dt, {
      target, forward: fwd, right: this._right, head: this._head, time: t, rootZ,
      groundAt: (x, z) => heightAt(x, z - rootZ),
      makeAnchor: (ahead, side) => {
        const s = this.boat.s + ahead;
        // over the water near the bank, under the blossom arch
        const x = centerX(s) + side * (halfWidth(s) - 1.8);
        return new THREE.Vector3(x, 3.2, -s);
      },
    });

    // effects in path space
    const bp = this._boatPath.copy(this.boat.group.position);
    this.petalSourceTimer -= dt;
    if (this.petalSourceTimer <= 0) {
      this.chunks.petalSources(this.petalSources, bp.x, bp.z, 75);
      this.petals.sources = this.petalSources;
      this.petalSourceTimer = 0.5;
    }
    this.petals.update(dt, t, bp, G.uWind.value, gust);
    this.birds.update(dt, t, bp);
    this.sky.update(this.camera);
    this.mountains.update(this.camera);
    this.mist.update(this.camera);
    this.lighting.update(target);
    this.water.update(target, fwd, this.boat.speed / 2.2, rootZ);

    const cam = this.camera.position;
    for (const ev of this.boat.events) {
      const path = this._v.copy(ev.pos);
      path.z -= rootZ;
      this.water.addRipple(path.x, path.z, ev.strength, t);
      const dir = ev.pos.clone().sub(cam);
      const dist = dir.length();
      const camRight = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
      if (ev.type !== 'stir') this.audio.splash(ev.strength * (ev.type === 'plant' ? 1 : 0.6), dir.normalize().dot(camRight), dist);
    }
    if (this.started) {
      const sd = shoreDistance(cam.x, cam.z - rootZ);
      this.audio.update({
        camHeight: cam.y,
        bank: clamp(1 - Math.max(0, -sd) / 16, 0.25, 1),
        gust,
        boatDistance: cam.distanceTo(target),
        birdActivity: this.birds.presence(bp),
      });
    }
  }

  render() {
    const r = this.renderer;
    this.water.renderReflection(r, this.scene, this.camera);
    // on lighter presets the shadow map is refreshed every other frame
    this.frameNo = (this.frameNo || 0) + 1;
    const everyFrame = this.settings.shadowMapSize >= 2048;
    r.shadowMap.needsUpdate = this.settings.shadows && (everyFrame || this.frameNo % 2 === 0);
    r.render(this.scene, this.camera);
  }
}

window.addEventListener('DOMContentLoaded', () => { window.sakura = new App(); });
export { SHOT_NAMES };

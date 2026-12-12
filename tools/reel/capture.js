// Frame-exact recording of the game for the reel (loaded from the browser console while
// tools/reel/capture_server.py serves the game):
//
//   const cap = await import('/tools/reel/capture.js');
//   cap.captureVideo({ segments: [...] });   // runs in the background, see window.reelProgress
//   cap.captureAudio();                      // after the video: renders the soundscape offline
//
// The simulation advances by exactly 1/fps per frame, so the footage is smooth whatever the
// real frame rate is. Frames go to <out>/frames/00000.jpg, a timeline to <out>/meta.json.
import * as THREE from 'three';
import { G } from '/js/world/atmosphere.js';
import { Soundscape } from '/js/audio/soundscape.js';

const post = (name, body) => fetch(`/save?name=${encodeURIComponent(name)}`, { method: 'POST', body });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Hard cut to a cinematic shot (no blend from the previous one). */
function cutTo(rig, name, side) {
  rig.cur = rig.makeShot(name);
  rig.cur.side = side;
  rig.shotTime = 0;
  rig.prev = null;
  rig.blend = 1;
  rig.cinematicEntry = null;
  rig.initialized = false;
}

export async function captureVideo({
  width = 1620, height = 1755, fps = 30, quality = 'ultra', timeOfDay = 'sunset', warmup = 4,
  segments = [{ shot: 'top', dur: 6, side: 1 }], jpeg = 0.93,
} = {}) {
  const progress = (window.reelProgress = { frame: 0, total: 0, done: false, error: null });
  try {
    for (let i = 0; i < 200 && !window.sakura; i++) await sleep(100);
    const a = window.sakura;
    for (let i = 0; i < 200 && !(a.boat && a.boat.model && document.getElementById('btn-start')?.offsetParent); i++) await sleep(250);
    a.audio.start = () => {};          // the reel's sound is rendered offline (captureAudio)
    if (!a.started) document.getElementById('btn-start').click();
    await sleep(500);
    a.updateSettings({ quality, timeOfDay, cameraMode: 'cinematic', showFps: false });
    a.rig.setMode('cinematic');
    a.rig.shotDuration = 1e6;          // shots are cut by the segment list, not the director
    a.renderer.setAnimationLoop(null);
    a.autoTune = null;
    a.resize = () => {};               // a pane resize must not change the capture size

    const r = a.renderer;
    r.setPixelRatio(1);
    r.setSize(width, height, false);
    a.camera.aspect = width / height;
    a.camera.updateProjectionMatrix();
    a.water.setSize(width, height);
    a.rig.portrait = false;

    const dt = 1 / fps;
    a.chunks.buildAllSync(a.boat.s);
    cutTo(a.rig, segments[0].shot, segments[0].side ?? 1);
    for (let i = 0; i < warmup * fps; i++) a.update(dt);   // boat mid-stroke, petals in the air
    a.chunks.buildAllSync(a.boat.s);

    const total = segments.reduce((n, s) => n + Math.round(s.dur * fps), 0);
    progress.total = total;
    const meta = { fps, width, height, frames: total, segments: [], events: [], mix: [], tris: [], calls: [] };
    const canvas = r.domElement;
    const camRight = new THREE.Vector3();
    let f = 0;
    for (const seg of segments) {
      cutTo(a.rig, seg.shot, seg.side ?? 1);
      const n = Math.round(seg.dur * fps);
      meta.segments.push({ shot: seg.shot, file: seg.file, start: f, frames: n });
      for (let k = 0; k < n; k++, f++) {
        a.update(dt);
        a.render();
        const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', jpeg));
        const cam = a.camera.position;
        camRight.setFromMatrixColumn(a.camera.matrixWorld, 0);
        for (const ev of a.boat.events) {
          if (ev.type === 'stir') continue;
          const d = ev.pos.clone().sub(cam);
          const dist = d.length();
          meta.events.push({ t: f / fps, strength: ev.strength * (ev.type === 'plant' ? 1 : 0.6), pan: d.normalize().dot(camRight), dist });
        }
        const target = a.boat.group.getWorldPosition(new THREE.Vector3());
        meta.mix.push([+cam.y.toFixed(2), +cam.distanceTo(target).toFixed(2), +(G.uGust.value / 0.85).toFixed(3)]);
        meta.tris.push(r.info.render.triangles);
        meta.calls.push(r.info.render.calls);
        await post(`frames/${String(f).padStart(5, '0')}.jpg`, blob);
        progress.frame = f + 1;
      }
    }
    await post('meta.json', JSON.stringify(meta));
    window.reelMeta = meta;
    progress.done = true;
  } catch (e) {
    progress.error = String(e && e.stack || e);
  }
  return progress;
}

function wav(buffer) {
  const ch = buffer.numberOfChannels, len = buffer.length, sr = buffer.sampleRate;
  const out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
  str(36, 'data'); out.setUint32(40, len * ch * 2, true);
  const data = [];
  for (let c = 0; c < ch; c++) data.push(buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([out.buffer], { type: 'audio/wav' });
}

/**
 * Renders the game's own soundscape (same synthesis code) into a WAV, offline and faster than
 * real time, with the pole splashes placed at the frames where they happened in the video.
 */
export async function captureAudio({ meta = window.reelMeta, sampleRate = 48000, tail = 0.5 } = {}) {
  const progress = (window.reelAudio = { done: false, error: null });
  try {
    const dur = meta.frames / meta.fps + tail;
    const off = new OfflineAudioContext(2, Math.ceil(dur * sampleRate), sampleRate);
    Object.defineProperty(off, 'state', { get: () => 'running' });   // the soundscape only updates a running context
    const realResume = off.resume.bind(off);
    off.resume = () => Promise.resolve();
    const AC = window.AudioContext;
    window.AudioContext = function () { return off; };
    const s = new Soundscape();
    s.start(window.sakura.settings.volumes, false);
    window.AudioContext = AC;

    const step = 1536 / sampleRate;    // 12 render quanta: every suspend lands on its own boundary
    let ei = 0;
    const events = [...meta.events].sort((x, y) => x.t - y.t);
    for (let t = 0; t < dur - step; t += step) {
      const t0 = t;
      off.suspend(t0).then(() => {
        while (ei < events.length && events[ei].t < t0 + step) {
          const ev = events[ei++];
          s.splash(ev.strength, ev.pan, ev.dist);
        }
        const fi = Math.min(meta.mix.length - 1, Math.floor(t0 * meta.fps));
        const [camHeight, boatDistance, gust] = meta.mix[Math.max(0, fi)];
        s.update({ camHeight, bank: 0.85, gust, boatDistance, birdActivity: 0.6 });
        realResume();
      });
    }
    const buf = await off.startRendering();
    await post('audio.wav', wav(buf));
    progress.done = true;
  } catch (e) {
    progress.error = String(e && e.stack || e);
  }
  return progress;
}

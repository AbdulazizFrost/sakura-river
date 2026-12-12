// Procedural nature soundscape (Web Audio API only, no samples):
// calm music (pad + koto-like plucks), soft stream, lapping waves, wind, leaves, birdsong, pole splashes.
// Everything is kept low-passed and slow-moving: no bright hiss, so it stays relaxing.
// Each category has a user volume (bus) and a dynamic gain driven by camera / scene state.

const CATS = ['music', 'water', 'waves', 'birds', 'leaves', 'wind', 'splash'];

// yo pentatonic around D (D E G A B): calm, open, Japanese colour
const SCALE = [62, 64, 67, 69, 71, 74, 76, 79];
const CHORDS = [[50, 57, 64, 69], [43, 55, 62, 69], [52, 59, 62, 67], [45, 57, 64, 71]];
const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);

function noiseBuffer(ctx, kind, seconds = 6) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'white') d[i] = w * 0.5;
      else if (kind === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      } else {
        last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5;
      }
    }
    // crossfade the loop point
    const fade = Math.floor(ctx.sampleRate * 0.05);
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      d[i] = d[i] * t + d[len - fade + i] * (1 - t);
    }
  }
  return buf;
}

/** Slow random control signal (0..1) used to modulate gains at audio rate. */
function flutterBuffer(ctx, seconds = 12, rate = 9) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  const steps = Math.floor(seconds * rate);
  const pts = Array.from({ length: steps + 1 }, () => Math.random());
  pts[steps] = pts[0];
  for (let i = 0; i < len; i++) {
    const x = (i / len) * steps, k = Math.floor(x), f = x - k;
    const u = f * f * (3 - 2 * f);
    d[i] = pts[k] + (pts[Math.min(steps, k + 1)] - pts[k]) * u;
  }
  return buf;
}

function impulse(ctx, seconds = 2.2, decay = 3) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

export class Soundscape {
  constructor() {
    this.ctx = null;
    this.started = false;
    this.volumes = null;
    this.muted = false;
    this.nextBird = 0;
    this.nextLap = 0;
  }

  start(volumes, muted) {
    if (this.started) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC({ latencyHint: 'playback' }));
    this.started = true;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.3;
    this.master.connect(comp).connect(ctx.destination);
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = impulse(ctx);
    this.reverbGain = ctx.createGain();
    this.reverbGain.gain.value = 0.22;
    this.reverb.connect(this.reverbGain).connect(this.master);

    this.bus = {}; this.dyn = {};
    for (const c of CATS) {
      this.bus[c] = ctx.createGain();
      this.dyn[c] = ctx.createGain();
      this.bus[c].connect(this.dyn[c]).connect(this.master);
    }
    this.buffers = { pink: noiseBuffer(ctx, 'pink'), brown: noiseBuffer(ctx, 'brown', 8) };

    const loop = (buf, rate = 1) => {
      const s = ctx.createBufferSource();
      s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
      s.start(0, Math.random() * buf.duration);
      return s;
    };
    const filt = (type, f, q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };

    // long, soft hall for the music and distant birds
    this.hall = ctx.createConvolver();
    this.hall.buffer = impulse(ctx, 4.5, 2.6);
    this.hall.connect(gain(0.5)).connect(this.master);

    // stream: deep, soft flow with a slow swell (no high-frequency hiss)
    loop(this.buffers.brown).connect(filt('lowpass', 420)).connect(gain(0.5)).connect(this.bus.water);
    const flow = gain(0.1);
    loop(this.buffers.pink, 0.9).connect(filt('highpass', 160)).connect(filt('lowpass', 720)).connect(flow).connect(this.bus.water);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.07;
    lfo.connect(gain(0.045)).connect(flow.gain); lfo.start();

    // lapping waves against the hull: low swells (envelope scheduled in update)
    this.lapGain = gain(0.0);
    loop(this.buffers.brown, 0.85).connect(filt('lowpass', 340, 0.6)).connect(this.lapGain).connect(this.bus.waves);

    // wind: low, breathy and slow
    this.windFilter = filt('bandpass', 330, 0.5);
    loop(this.buffers.pink, 0.8).connect(filt('lowpass', 900)).connect(this.windFilter).connect(gain(0.1)).connect(this.bus.wind);
    loop(this.buffers.brown, 0.6).connect(filt('lowpass', 240)).connect(gain(0.2)).connect(this.bus.wind);

    // leaves: a soft, band-limited whisper that swells with gusts
    for (const pan of [-0.6, 0.6]) {
      const am = gain(0.0);
      loop(flutterBuffer(ctx, 14, 2.5)).connect(gain(0.35)).connect(am.gain);
      const p = ctx.createStereoPanner(); p.pan.value = pan;
      loop(this.buffers.pink, 0.9).connect(filt('highpass', 500)).connect(filt('lowpass', 2000)).connect(am).connect(p).connect(this.bus.leaves);
    }
    this.bus.leaves.gain.value = 0;

    // music: warm pad bus and plucks
    this.padOut = gain(1.0);
    this.padFilter = filt('lowpass', 850, 0.4);
    this.padOut.connect(this.padFilter).connect(this.bus.music);
    this.padFilter.connect(gain(0.6)).connect(this.hall);
    this.nextChord = ctx.currentTime + 0.5;
    this.chordIndex = 0;
    this.nextPluck = ctx.currentTime + 3;
    this.nextDrop = ctx.currentTime + 2;

    this.nextBird = ctx.currentTime + 4;
    this.nextLap = ctx.currentTime + 0.5;
    this.setVolumes(volumes, muted);
    ctx.resume();
  }

  setVolumes(volumes, muted) {
    this.volumes = volumes;
    this.muted = muted;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(muted ? 0 : volumes.master, t, 0.08);
    for (const c of CATS) this.bus[c].gain.setTargetAtTime(volumes[c] ?? 0.6, t, 0.08);
  }

  suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend(); }
  resume() { if (this.ctx && this.ctx.state !== 'running') this.ctx.resume(); }

  // ------------------------------------------------------------------------- synth voices
  voice(pan, level, toReverb = 0.6, bus = 'birds') {
    const ctx = this.ctx;
    const g = ctx.createGain(); g.gain.value = level;
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    g.connect(p).connect(this.bus[bus]);
    if (toReverb) { const s = ctx.createGain(); s.gain.value = toReverb; p.connect(s).connect(this.reverb); }
    return g;
  }

  tone(out, t, dur, f0, f1, peak, type = 'sine', vibrato = 0) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    if (vibrato) {
      const v = ctx.createOscillator(); v.frequency.value = 6 + Math.random() * 3;
      const vg = ctx.createGain(); vg.gain.value = vibrato;
      v.connect(vg).connect(o.frequency); v.start(t); v.stop(t + dur + 0.05);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + Math.min(0.04, dur * 0.3));
    g.gain.setValueAtTime(peak, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dur + 0.02);
  }

  /** Long whistle followed by a quick three-note flourish (bush-warbler style). */
  warbler(t, pan, lvl) {
    const out = this.voice(pan, lvl);
    const base = 950 + Math.random() * 200;
    this.tone(out, t, 1.05, base, base * 1.08, 0.32, 'sine', 6);
    this.tone(out, t, 1.05, base * 2, base * 2.16, 0.03, 'sine');
    let k = t + 1.3;
    this.tone(out, k, 0.1, base * 2.2, base * 2.05, 0.28); k += 0.16;
    this.tone(out, k, 0.12, base * 1.75, base * 1.65, 0.26); k += 0.18;
    this.tone(out, k, 0.42, base * 2.7, base * 2.2, 0.3, 'sine', 12);
  }

  chirps(t, pan, lvl) {
    const out = this.voice(pan, lvl);
    const n = 3 + Math.floor(Math.random() * 5);
    const f = 2100 + Math.random() * 800;
    const up = Math.random() < 0.5;
    for (let i = 0; i < n; i++) {
      const d = 0.05 + Math.random() * 0.04;
      this.tone(out, t + i * (0.13 + Math.random() * 0.06), d + 0.03, up ? f : f * 1.25, up ? f * 1.25 : f * 0.85, 0.1);
    }
  }

  trill(t, pan, lvl) {
    const out = this.voice(pan, lvl);
    const n = 6 + Math.floor(Math.random() * 6);
    const fa = 2400 + Math.random() * 400, fb = fa * 1.12;
    for (let i = 0; i < n; i++) {
      const a = 0.08 * (1 - (i / n) * 0.6);
      this.tone(out, t + i * 0.075, 0.06, i % 2 ? fa : fb, i % 2 ? fa * 0.95 : fb * 1.03, a);
    }
  }

  /** An occasional soft water droplet ("plip"), mostly heard through the reverb. */
  droplet(t, lvl) {
    const ctx = this.ctx;
    const f = 420 + Math.random() * 520;
    const d = 0.09 + Math.random() * 0.08;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * 1.5, t + d);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(lvl, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    const p = ctx.createStereoPanner(); p.pan.value = Math.random() * 1.4 - 0.7;
    o.connect(g).connect(p).connect(this.bus.water);
    const wet = ctx.createGain(); wet.gain.value = 0.8;
    p.connect(wet).connect(this.reverb);
    o.start(t); o.stop(t + d + 0.02);
  }

  /** Slow pad chord: detuned sine/triangle voices with long attack and release. */
  padChord(t, notes, dur) {
    const ctx = this.ctx;
    for (const m of notes) {
      for (const [type, det, lvl] of [['sine', -4, 0.07], ['triangle', 5, 0.035]]) {
        const o = ctx.createOscillator(); o.type = type;
        o.frequency.value = midi(m); o.detune.value = det;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(lvl, t + dur * 0.35);
        g.gain.setValueAtTime(lvl, t + dur * 0.65);
        g.gain.linearRampToValueAtTime(0.0001, t + dur * 1.15);
        o.connect(g).connect(this.padOut);
        o.start(t); o.stop(t + dur * 1.2);
      }
    }
  }

  /** Koto-like pluck: soft attack, gentle decay, low-passed. */
  pluck(t, m, lvl) {
    const ctx = this.ctx;
    const out = ctx.createGain(); out.gain.value = lvl;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.5;
    lp.frequency.setValueAtTime(2400, t); lp.frequency.exponentialRampToValueAtTime(700, t + 1.6);
    out.connect(lp);
    lp.connect(this.bus.music);
    const wet = ctx.createGain(); wet.gain.value = 0.7; lp.connect(wet).connect(this.hall);
    const f = midi(m);
    for (const [type, mul, a] of [['triangle', 1, 0.5], ['sine', 2, 0.12], ['sine', 1, 0.35]]) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f * mul;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(a, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
      o.connect(g).connect(out);
      o.start(t); o.stop(t + 2.7);
    }
  }

  /** Pole entering / leaving the water. */
  splash(strength, pan, distance) {
    if (!this.started || this.ctx.state !== 'running') return;
    const ctx = this.ctx, t = ctx.currentTime + 0.01;
    const lvl = Math.min(1, 1 / (1 + distance * 0.09)) * strength;
    if (lvl < 0.02) return;
    const out = this.voice(Math.max(-1, Math.min(1, pan)), lvl, 0.4, 'splash');
    const src = ctx.createBufferSource(); src.buffer = this.buffers.pink;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 520 + Math.random() * 300; bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.32, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6 + Math.random() * 0.25);
    src.connect(bp).connect(g).connect(out);
    src.start(t, Math.random() * 4, 0.7);
    this.tone(out, t, 0.2, 130, 65, 0.22);
    const drips = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < drips; i++) {
      const dt = 0.25 + Math.random() * 0.8;
      const f = 420 + Math.random() * 450;
      this.tone(out, t + dt, 0.08 + Math.random() * 0.05, f, f * 1.5, 0.035 + Math.random() * 0.03);
    }
  }

  /** mix: { camHeight, bank (0..1), gust, boatDistance, birdActivity } */
  update(mix) {
    if (!this.started || this.ctx.state !== 'running') return;
    const ctx = this.ctx, now = ctx.currentTime;
    const h = Math.max(0, mix.camHeight);
    const nearWater = Math.max(0.35, Math.min(1, 1 - (h - 2) / 34));
    const high = Math.min(1, h / 30);
    const tc = 0.6;
    this.dyn.water.gain.setTargetAtTime(0.5 + 0.4 * nearWater, now, tc);
    this.dyn.waves.gain.setTargetAtTime(Math.max(0.15, Math.min(1, 1.2 - mix.boatDistance / 22)), now, tc);
    this.dyn.wind.gain.setTargetAtTime((0.5 + 0.6 * high) * (0.4 + mix.gust * 0.6), now, tc);
    this.dyn.music.gain.setTargetAtTime(1, now, tc);
    this.dyn.leaves.gain.setTargetAtTime((0.3 + 0.5 * mix.bank) * (0.15 + mix.gust * 0.6) * (1 - high * 0.5), now, tc);
    this.dyn.birds.gain.setTargetAtTime(0.65 + 0.35 * mix.bank, now, tc);
    this.dyn.splash.gain.setTargetAtTime(1, now, tc);
    this.bus.leaves.gain.setTargetAtTime(this.volumes.leaves, now, tc);
    this.windFilter.frequency.setTargetAtTime(260 + mix.gust * 200 + high * 80, now, 2.5);

    // music: a slow chord every ~14 s and sparse plucked phrases over it
    if (now > this.nextChord - 0.1) {
      const t = Math.max(now, this.nextChord);
      const dur = 13 + Math.random() * 4;
      this.padChord(t, CHORDS[this.chordIndex % CHORDS.length], dur);
      this.chordIndex++;
      this.nextChord = t + dur * 0.85;
    }
    if (now > this.nextPluck - 0.1) {
      const t = Math.max(now, this.nextPluck);
      const n = Math.random() < 0.35 ? 1 : 2 + Math.floor(Math.random() * 2);
      let k = Math.floor(Math.random() * SCALE.length);
      for (let i = 0; i < n; i++) {
        this.pluck(t + i * (0.45 + Math.random() * 0.35), SCALE[k], 0.11 + Math.random() * 0.05);
        k = Math.max(0, Math.min(SCALE.length - 1, k + (Math.random() < 0.5 ? -1 : 1) * (1 + Math.floor(Math.random() * 2))));
      }
      this.nextPluck = t + 4 + Math.random() * 6;
    }

    // rare soft droplets
    if (now > this.nextDrop) {
      this.droplet(now + 0.02, 0.025 + Math.random() * 0.03);
      this.nextDrop = now + 1.2 + Math.random() * 3.5;
    }

    // lapping against the boat: smooth swells
    if (now > this.nextLap) {
      const g = this.lapGain.gain;
      const peak = 0.3 + Math.random() * 0.25;
      g.cancelScheduledValues(now);
      g.setTargetAtTime(peak, now, 0.5);
      g.setTargetAtTime(0.06, now + 1.4 + Math.random() * 0.5, 0.9);
      this.nextLap = now + 3.2 + Math.random() * 2.4;
    }

    // birdsong
    if (now > this.nextBird - 0.05) {
      const pan = Math.random() * 1.8 - 0.9;
      const lvl = (0.18 + Math.random() * 0.3) * (0.6 + 0.4 * mix.bank);
      const r = Math.random();
      const t = Math.max(now, this.nextBird);
      if (r < 0.5) this.warbler(t, pan, lvl * 0.8);
      else if (r < 0.85) this.chirps(t, pan, lvl);
      else this.trill(t, pan, lvl * 0.8);
      this.nextBird = t + 5 + Math.random() * 9 / (0.6 + mix.birdActivity * 0.6 + mix.bank * 0.4);
    }
  }
}

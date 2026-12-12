// Minimal translucent UI: loading, title screen, HUD, settings panel, toasts, shortcuts,
// hidden-UI and recording modes.
import { QUALITY_PRESETS, TIMES } from '../config.js';

const $ = (id) => document.getElementById(id);
const CAMERA_LABELS = { follow: 'Follow', orbit: 'Orbit', cinematic: 'Cinematic' };
const FRAMING_LABELS = { full: 'Full', landscape: '16:9', portrait: '9:16' };

const TIME_LABELS = { morning: 'Morning', afternoon: 'Afternoon', golden: 'Golden hour', sunset: 'Sakura sunset' };
const GRAPHICS_KEYS = ['shadows', 'reflection', 'water', 'ambient', 'antialias', 'resolution', 'viewDistance', 'grassDensity', 'treeDensity'];

export class UI {
  constructor(app) {
    this.app = app;
    this.tab = 'graphics';
    this.toastTimer = 0;
    this.idleTimer = 0;
    this.inGame = false;
    this.bind();
  }

  // ------------------------------------------------------------------ loading / title
  progress(p, text) {
    $('loading-fill').style.width = `${Math.round(p * 100)}%`;
    if (text) $('loading-text').textContent = text;
  }

  showTitle() {
    $('loading').classList.add('fade');
    setTimeout(() => $('loading').classList.add('hidden'), 1300);
    $('title').classList.remove('hidden');
    document.body.classList.add('title-open');
  }

  startJourney() {
    if (this.inGame) return;
    this.inGame = true;
    this.closeSettings();
    $('title').classList.add('fade');
    document.body.classList.remove('title-open');
    setTimeout(() => $('title').classList.add('hidden'), 1700);
    $('hud').classList.remove('hidden');
    this.app.start();
    this.refreshHud();
    this.poke();
  }

  // ------------------------------------------------------------------ HUD
  bind() {
    $('btn-start').addEventListener('click', () => this.startJourney());
    $('btn-title-settings').addEventListener('click', () => this.toggleSettings());
    $('settings-close').addEventListener('click', () => this.closeSettings());
    $('hud-settings').addEventListener('click', () => this.toggleSettings());
    $('hud-camera').addEventListener('click', () => this.app.cycleCamera());
    $('hud-framing').addEventListener('click', () => this.app.cycleFraming());
    $('hud-record').addEventListener('click', () => this.app.setRecording(true));
    $('hud-sound').addEventListener('click', () => this.app.toggleMute());

    window.addEventListener('pointermove', () => this.poke());
    window.addEventListener('pointerdown', () => this.poke());
    window.addEventListener('keydown', (e) => this.onKey(e));
    setInterval(() => {
      if (!this.inGame) return;
      if (performance.now() - this.idleTimer > 3200 && $('settings').classList.contains('hidden')) $('hud').classList.add('idle');
    }, 500);
  }

  poke() {
    this.idleTimer = performance.now();
    $('hud').classList.remove('idle');
  }

  refreshHud() {
    const s = this.app.settings;
    $('hud-camera-label').textContent = CAMERA_LABELS[this.app.rig.mode] || 'Follow';
    $('hud-framing-label').textContent = FRAMING_LABELS[s.framing];
    $('hud-sound-icon').textContent = s.muted ? '✕' : '♪';
    $('hud-sound').title = s.muted ? 'Unmute (M)' : 'Mute (M)';
    $('fps').classList.toggle('hidden', !s.showFps);
    if (!$('settings').classList.contains('hidden')) this.renderSettings();
  }

  onKey(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) {
      if (e.key !== 'Escape') return;
    }
    const k = e.key.toLowerCase();
    if (k === 'escape') {
      if (document.body.classList.contains('recording')) this.app.setRecording(false);
      else if (!$('settings').classList.contains('hidden')) this.closeSettings();
      else if (this.inGame) this.openSettings();
      return;
    }
    if (!this.inGame) {
      if (k === 'enter' || k === ' ') { e.preventDefault(); this.startJourney(); }
      return;
    }
    switch (k) {
      case 'h': this.app.toggleUiHidden(); break;
      case 'r': this.app.setRecording(!document.body.classList.contains('recording')); break;
      case 'c': this.app.cycleCamera(); break;
      case '1': this.app.setCameraMode('follow'); break;
      case '2': this.app.setCameraMode('orbit'); break;
      case '3': this.app.setCameraMode('cinematic'); break;
      case 'v': this.app.cycleFraming(); break;
      case 'm': this.app.toggleMute(); break;
      case 'p': this.app.screenshot(); break;
      case 'f': this.app.toggleFullscreen(); break;
      default: return;
    }
    e.preventDefault();
  }

  toast(text, ms = 2200) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  // ------------------------------------------------------------------ settings panel
  toggleSettings() {
    if ($('settings').classList.contains('hidden')) this.openSettings(); else this.closeSettings();
  }

  openSettings() {
    document.body.classList.remove('ui-hidden');
    $('settings').classList.remove('hidden');
    this.renderSettings();
    this.poke();
  }

  closeSettings() { $('settings').classList.add('hidden'); }

  renderSettings() {
    const tabs = [['graphics', 'Graphics'], ['audio', 'Audio'], ['camera', 'Camera'], ['controls', 'Controls']];
    const tabEl = $('settings-tabs');
    tabEl.innerHTML = '';
    for (const [id, label] of tabs) {
      const b = document.createElement('button');
      b.className = 'tab' + (this.tab === id ? ' active' : '');
      b.textContent = label;
      b.addEventListener('click', () => { this.tab = id; this.renderSettings(); });
      tabEl.appendChild(b);
    }
    const body = $('settings-body');
    body.innerHTML = '';
    const s = this.app.settings;
    const A = this.app;

    const row = (label, hint, control) => {
      const r = document.createElement('div');
      r.className = 'row';
      const l = document.createElement('label');
      l.textContent = label;
      if (hint) { const h = document.createElement('span'); h.className = 'hint'; h.textContent = hint; l.appendChild(h); }
      r.append(l, control);
      body.appendChild(r);
    };
    const seg = (options, value, onPick) => {
      const d = document.createElement('div');
      d.className = 'seg';
      for (const [v, label] of options) {
        const b = document.createElement('button');
        b.textContent = label;
        if (v === value) b.className = 'on';
        b.addEventListener('click', () => onPick(v));
        d.appendChild(b);
      }
      return d;
    };
    const toggle = (value, onSet) => {
      const b = document.createElement('button');
      b.className = 'toggle' + (value ? ' on' : '');
      b.setAttribute('aria-pressed', String(!!value));
      b.addEventListener('click', () => onSet(!value));
      return b;
    };
    const slider = (min, max, step, value, fmt, onInput, onChange) => {
      const d = document.createElement('div');
      d.className = 'slider';
      const i = document.createElement('input');
      i.type = 'range'; i.min = min; i.max = max; i.step = step; i.value = value;
      const v = document.createElement('span');
      v.className = 'val'; v.textContent = fmt(value);
      i.addEventListener('input', () => { v.textContent = fmt(+i.value); if (onInput) onInput(+i.value); });
      if (onChange) i.addEventListener('change', () => onChange(+i.value));
      d.append(i, v);
      return d;
    };
    const setG = (key, value) => {
      A.updateSettings({ [key]: value, quality: 'custom' });
      this.renderSettings();
    };
    const pct = (v) => `${Math.round(v * 100)}%`;

    if (this.tab === 'graphics') {
      const qOpts = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
      row('Quality preset', s.quality === 'custom' ? 'Custom' : null, seg(qOpts, s.quality, (q) => {
        A.updateSettings({ quality: q, ...QUALITY_PRESETS[q] });
        this.renderSettings();
      }));
      row('Time of day', null, seg(Object.keys(TIMES).map((k) => [k, TIME_LABELS[k]]), s.timeOfDay, (v) => { A.updateSettings({ timeOfDay: v }); this.renderSettings(); }));
      row('Shadows', null, toggle(s.shadows, (v) => setG('shadows', v)));
      row('Reflections', null, seg([['off', 'Off'], ['low', 'Low'], ['high', 'High'], ['ultra', 'Ultra']], s.reflection, (v) => setG('reflection', v)));
      row('Water quality', null, seg([['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], s.water, (v) => setG('water', v)));
      row('Ambient effects', 'Petals, birds, mist', seg([['off', 'Off'], ['low', 'Low'], ['medium', 'Med'], ['high', 'High'], ['ultra', 'Ultra']], s.ambient, (v) => setG('ambient', v)));
      row('Anti-aliasing', null, toggle(s.antialias, (v) => setG('antialias', v)));
      row('Render resolution', 'Image quality for recordings', slider(0.5, 1.5, 0.05, s.resolution, pct, null, (v) => setG('resolution', v)));
      row('View distance', null, slider(4, 9, 1, s.viewDistance, (v) => `${v * 64} m`, null, (v) => setG('viewDistance', v)));
      row('Grass density', null, slider(0, 1.6, 0.05, s.grassDensity, pct, null, (v) => setG('grassDensity', v)));
      row('Tree density', null, slider(0.4, 1.3, 0.05, s.treeDensity, pct, null, (v) => setG('treeDensity', v)));
      row('Show FPS', null, toggle(s.showFps, (v) => { A.updateSettings({ showFps: v }); this.renderSettings(); }));
    } else if (this.tab === 'audio') {
      row('Sound', s.muted ? 'Muted' : 'Nature only, no music', toggle(!s.muted, () => A.toggleMute()));
      const names = [['master', 'Master'], ['music', 'Calm music'], ['water', 'Flowing water'], ['waves', 'Soft waves'], ['birds', 'Birdsong'], ['leaves', 'Rustling leaves'], ['wind', 'Wind'], ['splash', 'Pole splashes']];
      for (const [k, label] of names) {
        row(label, null, slider(0, 1, 0.01, s.volumes[k], pct, (v) => A.updateSettings({ volumes: { ...A.settings.volumes, [k]: v } })));
      }
    } else if (this.tab === 'camera') {
      row('Camera', null, seg([['follow', 'Follow'], ['orbit', 'Orbit'], ['cinematic', 'Cinematic']], A.rig.mode, (v) => { A.setCameraMode(v); this.renderSettings(); }));
      row('Framing', 'For Reels choose 9:16', seg([['full', 'Full'], ['landscape', '16:9'], ['portrait', '9:16']], s.framing, (v) => { A.setFraming(v); this.renderSettings(); }));
      row('Cinematic shot length', null, slider(6, 24, 1, s.shotDuration, (v) => `${v} s`, (v) => A.updateSettings({ shotDuration: v })));
      row('Boat speed', null, slider(0.4, 1.8, 0.05, s.boatSpeed, (v) => `${v.toFixed(2)}×`, (v) => A.updateSettings({ boatSpeed: v })));
      const rec = document.createElement('button');
      rec.className = 'action-btn';
      rec.textContent = '● ENTER RECORDING MODE  (R / Esc to exit)';
      rec.addEventListener('click', () => { this.closeSettings(); A.setRecording(true); });
      body.appendChild(rec);
      const shot = document.createElement('button');
      shot.className = 'action-btn';
      shot.textContent = 'SAVE SCREENSHOT  (P)';
      shot.addEventListener('click', () => A.screenshot());
      body.appendChild(shot);
      const reset = document.createElement('button');
      reset.className = 'action-btn';
      reset.textContent = 'RESET ORBIT VIEW';
      reset.addEventListener('click', () => { A.rig.resetOrbit(); A.setCameraMode('orbit'); this.renderSettings(); });
      body.appendChild(reset);
    } else {
      const d = document.createElement('div');
      d.className = 'keys';
      d.innerHTML = [
        ['Drag', 'Orbit the camera (left or right mouse button)'],
        ['Wheel', 'Zoom in / out'],
        ['Touch', 'One finger orbits, two fingers pinch-zoom'],
        ['C / 1 2 3', 'Cycle camera / Follow · Orbit · Cinematic'],
        ['V', 'Framing: full screen · 16:9 · 9:16'],
        ['H', 'Hide / show all interface'],
        ['R', 'Recording mode (no UI, no cursor)'],
        ['P', 'Save a screenshot (PNG)'],
        ['M', 'Mute / unmute'],
        ['F', 'Fullscreen'],
        ['Esc', 'Settings / leave recording mode'],
      ].map(([k, t]) => `<div><b>${k}</b>${t}</div>`).join('');
      body.appendChild(d);
    }
  }

  updateFps(fps, extra) {
    $('fps').textContent = `${fps} fps${extra ? ' · ' + extra : ''}`;
  }

  isGraphicsKey(k) { return GRAPHICS_KEYS.includes(k); }
}

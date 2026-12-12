// Quality presets, time-of-day palettes and persisted user settings.

export const CHUNK_LENGTH = 64;
export const REBASE_STEP = 512;      // every tiling period in shaders divides this
export const REBASE_DISTANCE = 1024;

export const QUALITY_PRESETS = {
  low: {
    shadows: false, shadowMapSize: 1024, reflection: 'off', water: 'low', ambient: 'low',
    antialias: false, resolution: 0.7, viewDistance: 5, grassDensity: 0.35, treeDensity: 0.65,
  },
  medium: {
    shadows: true, shadowMapSize: 1024, reflection: 'low', water: 'medium', ambient: 'medium',
    antialias: true, resolution: 0.85, viewDistance: 6, grassDensity: 0.65, treeDensity: 0.85,
  },
  high: {
    shadows: true, shadowMapSize: 2048, reflection: 'high', water: 'high', ambient: 'high',
    antialias: true, resolution: 1.0, viewDistance: 7, grassDensity: 1.0, treeDensity: 1.0,
  },
  ultra: {
    shadows: true, shadowMapSize: 4096, reflection: 'ultra', water: 'high', ambient: 'ultra',
    antialias: true, resolution: 1.25, viewDistance: 8, grassDensity: 1.5, treeDensity: 1.2,
  },
};

export const REFLECTION_SCALE = { off: 0, low: 0.3, high: 0.5, ultra: 0.75 };
export const AMBIENT_LEVELS = {
  off:    { petals: 0,    birds: 0,  mist: 0 },
  low:    { petals: 360,  birds: 8,  mist: 1 },
  medium: { petals: 850,  birds: 14, mist: 2 },
  high:   { petals: 1500, birds: 20, mist: 3 },
  ultra:  { petals: 2000, birds: 26, mist: 3 },
};

// Colours are sRGB hex; directions are given as elevation / azimuth in degrees.
export const TIMES = {
  morning: {
    label: 'Misty morning',
    sunElevation: 13, sunAzimuth: -38, sunColor: '#ffd8b8', sunIntensity: 2.3,
    zenith: '#7d9fc6', horizon: '#e4dde0', ground: '#b9b6b4', fog: '#dcd8dc', sunFog: '#ffe1c8',
    fogDensity: 0.0066, mist: [0.62, 0.32, 0.018], mistColor: '#eee9ec', mistDensity: 0.55,
    hemiSky: '#d6dcea', hemiGround: '#6a6f4e', hemiIntensity: 1.05, exposure: 0.95, envIntensity: 0.55,
    cloudColor: '#fff6f2', cloudShade: '#b9b4bf', cloudCover: 0.42,
    mountains: ['#8d97a8', '#a7aebb', '#c3c6ce'],
    waterDeep: '#1f3c3c', waterShallow: '#5c7a63', bankTint: '#4d5b44',
  },
  afternoon: {
    label: 'Spring afternoon',
    sunElevation: 34, sunAzimuth: -52, sunColor: '#fff0dc', sunIntensity: 3.0,
    zenith: '#4f88cc', horizon: '#d2e0ec', ground: '#a7aa9c', fog: '#cfdbe5', sunFog: '#fff0dc',
    fogDensity: 0.0044, mist: [0.24, 0.4, 0.014], mistColor: '#f1f3f5', mistDensity: 0.28,
    hemiSky: '#cfe0f2', hemiGround: '#5f6b40', hemiIntensity: 1.0, exposure: 1.0, envIntensity: 0.6,
    cloudColor: '#ffffff', cloudShade: '#b7c2d1', cloudCover: 0.48,
    mountains: ['#6f84a0', '#8ea0b8', '#b2bfcf'],
    waterDeep: '#183c40', waterShallow: '#4f7a68', bankTint: '#44573a',
  },
  golden: {
    label: 'Golden hour',
    sunElevation: 8, sunAzimuth: -28, sunColor: '#ffbf80', sunIntensity: 2.6,
    zenith: '#6a84b8', horizon: '#f6c79c', ground: '#b59a86', fog: '#efc6a4', sunFog: '#ffb874',
    fogDensity: 0.0058, mist: [0.45, 0.3, 0.018], mistColor: '#f7dccb', mistDensity: 0.45,
    hemiSky: '#e7cfc8', hemiGround: '#5f5838', hemiIntensity: 0.95, exposure: 1.0, envIntensity: 0.5,
    cloudColor: '#ffe3cc', cloudShade: '#c39a9c', cloudCover: 0.5,
    mountains: ['#8c7f96', '#a896a5', '#c8b0b0'],
    waterDeep: '#243b42', waterShallow: '#6b7560', bankTint: '#4b4a34',
  },
  sunset: {
    label: 'Sakura sunset',
    sunElevation: 6, sunAzimuth: 16, sunColor: '#ffb26e', sunIntensity: 2.9,
    zenith: '#a9a6c4', horizon: '#f6cdb4', ground: '#b4928a', fog: '#f1c7b6', sunFog: '#ffc480',
    fogDensity: 0.0072, mist: [0.5, 0.3, 0.02], mistColor: '#f9d9cf', mistDensity: 0.5,
    hemiSky: '#f2d2d0', hemiGround: '#5e4f34', hemiIntensity: 1.05, exposure: 1.08, envIntensity: 0.55,
    cloudColor: '#ffe2c6', cloudShade: '#c99aa3', cloudCover: 0.3,
    mountains: ['#9a7f92', '#b693a0', '#d4aeab'],
    waterDeep: '#2b2a31', waterShallow: '#5d5046', bankTint: '#4d3f33',
  },
};

const isMobile = typeof matchMedia !== 'undefined' &&
  (matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));

export const DEFAULT_SETTINGS = {
  quality: isMobile ? 'low' : 'high',
  ...QUALITY_PRESETS[isMobile ? 'low' : 'high'],
  timeOfDay: 'sunset',
  cameraMode: 'follow',
  framing: 'full',
  shotDuration: 12,
  boatSpeed: 1.0,
  showFps: false,
  muted: false,
  volumes: { master: 0.8, music: 0.55, water: 0.75, waves: 0.6, birds: 0.5, leaves: 0.35, wind: 0.35, splash: 0.5 },
};

const STORE_KEY = 'sakura.settings.v1';

export function loadSettings() {
  const base = structuredClone(DEFAULT_SETTINGS);
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw);
    const merged = { ...base, ...saved, volumes: { ...base.volumes, ...(saved.volumes || {}) } };
    if (!QUALITY_PRESETS[merged.quality] && merged.quality !== 'custom') merged.quality = base.quality;
    if (!TIMES[merged.timeOfDay]) merged.timeOfDay = base.timeOfDay;
    return merged;
  } catch {
    return base;
  }
}

export function hasSavedSettings() {
  try { return !!localStorage.getItem(STORE_KEY); } catch { return false; }
}

export function saveSettings(settings) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* storage unavailable */ }
}

export const IS_MOBILE = isMobile;

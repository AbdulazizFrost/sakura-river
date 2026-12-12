// Analytic, infinite river centre line in path space. Distance travelled s = -z.
import * as THREE from 'three';

export function centerX(s) {
  return 24 * Math.sin(s * 0.0083 + 0.4) + 10 * Math.sin(s * 0.0187 + 1.3) + 4.2 * Math.sin(s * 0.039 + 0.7);
}

export function centerDX(s) {
  return 24 * 0.0083 * Math.cos(s * 0.0083 + 0.4) + 10 * 0.0187 * Math.cos(s * 0.0187 + 1.3) + 4.2 * 0.039 * Math.cos(s * 0.039 + 0.7);
}

export function halfWidth(s) {
  // a narrow stream, so the blossoming trees on both banks can arch over it
  return 7.4 + 1.5 * Math.sin(s * 0.0123 + 2.0) + 0.8 * Math.sin(s * 0.0291 + 0.5);
}

/** Lateral drift of the boat from the centre line (kept well inside the banks). */
export function boatOffset(s) {
  return 0.9 * Math.sin(s * 0.011 + 0.8) + 0.4 * Math.sin(s * 0.027 + 2.1);
}

export function centerPoint(s, out = new THREE.Vector3()) {
  return out.set(centerX(s), 0, -s);
}

/** Unit downstream direction (the direction of travel). */
export function flowDir(s, out = new THREE.Vector3()) {
  return out.set(centerDX(s), 0, -1).normalize();
}

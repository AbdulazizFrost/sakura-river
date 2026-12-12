// Loads the imported boatman character (assets/boatman, produced by tools/convert_boatman.py)
// as a SkinnedMesh with a flat set of bones; BoatmanRig (boatmanRig.js) animates it.
import * as THREE from 'three';
import { patchMaterial } from './atmosphere.js';
import { BoatmanRig } from './boatmanRig.js';

const TYPES = { '<f4': Float32Array, '<i2': Int16Array, '|u1': Uint8Array, '<u2': Uint16Array, '<u4': Uint32Array };

function view(buf, l) {
  return new TYPES[l.type](buf, l.offset, l.count);
}

/** Loads the model; resolves to null when it is missing (the procedural boatman stays). */
export async function loadBoatmanModel(base = 'assets/boatman/', maxAnisotropy = 4) {
  try {
    const meta = await (await fetch(base + 'boatman.json')).json();
    const res = await fetch(base + 'boatman.bin');
    if (!res.ok) throw new Error(res.status);
    const buf = await res.arrayBuffer();
    const L = meta.layout;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(view(buf, L.position), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(view(buf, L.normal), 3, true));
    g.setAttribute('uv', new THREE.BufferAttribute(view(buf, L.uv), 2));
    g.setAttribute('skinIndex', new THREE.BufferAttribute(view(buf, L.skinIndex), 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(view(buf, L.skinWeight), 4, true));
    g.setIndex(new THREE.BufferAttribute(view(buf, L.index), 1));
    g.computeBoundingSphere();

    const loader = new THREE.TextureLoader();
    const tex = (name, srgb) => new Promise((ok, fail) => loader.load(base + name, (t) => {
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = maxAnisotropy;
      ok(t);
    }, undefined, fail));
    const T = meta.textures;
    const [map, normalMap, roughnessMap] = await Promise.all([
      tex(T.color, true), T.normal ? tex(T.normal) : null, T.roughness ? tex(T.roughness) : null,
    ]);
    const mat = patchMaterial(new THREE.MeshStandardMaterial({
      map, normalMap, roughnessMap, roughness: 1, metalness: T.metalness || 0, side: THREE.DoubleSide,
    }));

    const bones = meta.bones.map((b) => {
      const bone = new THREE.Bone();
      bone.name = b.name;
      bone.position.fromArray(b.pos);
      bone.userData.bind = new THREE.Vector3().fromArray(b.pos);
      return bone;
    });
    const mesh = new THREE.SkinnedMesh(g, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // bones move the arms outside the bind-pose bounds
    for (const b of bones) mesh.add(b);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
    return new BoatmanRig(mesh, bones, meta);
  } catch (err) {
    console.warn('Boatman model not loaded, using the procedural one:', err);
    return null;
  }
}

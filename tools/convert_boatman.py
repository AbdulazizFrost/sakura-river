"""Convert a static T-pose character FBX (binary, one mesh, embedded PBR textures)
into the compact boatman format the game loads: assets/boatman/boatman.bin + .json + textures.

The model has no skeleton, so this script also auto-rigs it: it places bones from
body landmarks and computes smooth skin weights (pelvis/legs, torso, head,
upper arm / forearm / hand on both sides).

Usage:  python tools/convert_boatman.py path/to/model.fbx
Needs:  numpy, Pillow
"""
import io
import json
import os
import struct
import sys
import zlib

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'assets', 'boatman')

# ---------------------------------------------------------------- FBX reader
def read_fbx(path):
    data = open(path, 'rb').read()
    if not data.startswith(b'Kaydara FBX Binary'):
        raise SystemExit('Only binary FBX is supported')
    ver = struct.unpack_from('<I', data, 23)[0]
    big = ver >= 7500

    def node(o):
        if big:
            end, n_props, _ = struct.unpack_from('<QQQ', data, o); o += 24
        else:
            end, n_props, _ = struct.unpack_from('<III', data, o); o += 12
        name_len = data[o]; o += 1
        if end == 0:
            return None, o
        name = data[o:o + name_len].decode('latin1'); o += name_len
        props = []
        for _ in range(n_props):
            t = chr(data[o]); o += 1
            if t in 'YCIFDL':
                fmt = {'Y': '<h', 'C': '<?', 'I': '<i', 'F': '<f', 'D': '<d', 'L': '<q'}[t]
                props.append(struct.unpack_from(fmt, data, o)[0]); o += struct.calcsize(fmt)
            elif t in 'fdlib':
                n, enc, clen = struct.unpack_from('<III', data, o); o += 12
                raw = data[o:o + clen]; o += clen
                if enc:
                    raw = zlib.decompress(raw)
                dt = {'f': '<f4', 'd': '<f8', 'l': '<i8', 'i': '<i4', 'b': '<i1'}[t]
                props.append(np.frombuffer(raw, dtype=dt, count=n))
            elif t in 'SR':
                n = struct.unpack_from('<I', data, o)[0]; o += 4
                raw = data[o:o + n]; o += n
                props.append(raw.decode('utf8', 'replace') if t == 'S' else raw)
        kids = []
        while o < end:
            k, o = node(o)
            if k is None:
                break
            kids.append(k)
        return {'name': name, 'props': props, 'kids': kids}, end

    o, top = 27, []
    while o < len(data) - 200:
        n, o = node(o)
        if n is None:
            break
        top.append(n)
    return top


def child(n, name):
    for k in n['kids']:
        if k['name'] == name:
            return k
    return None


def layer_values(geo, layer, values_name, index_name, poly_index, n_cp):
    """Expand a LayerElement to one value per polygon-vertex."""
    el = child(geo, layer)
    vals = child(el, values_name)['props'][0]
    mapping = child(el, 'MappingInformationType')['props'][0]
    ref = child(el, 'ReferenceInformationType')['props'][0]
    idx_node = child(el, index_name)
    if mapping == 'ByPolygonVertex':
        idx = idx_node['props'][0] if ref == 'IndexToDirect' else np.arange(len(poly_index))
    elif mapping in ('ByVertice', 'ByVertex', 'ByControlPoint'):
        cp = poly_index
        idx = idx_node['props'][0][cp] if ref == 'IndexToDirect' else cp
    else:
        raise SystemExit(f'Unsupported mapping {mapping} for {layer}')
    return idx


# ---------------------------------------------------------------- landmarks
# Measured on the supplied model (units: model space, Y up, height ~1.155).
# Bones are expressed after the game transform below (metres, boatman space:
# feet at y=0, facing -Z).
TARGET_SHOULDER_Y = 1.405


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    top = read_fbx(sys.argv[1])
    objects = next(n for n in top if n['name'] == 'Objects')
    geo = next(k for k in objects['kids'] if k['name'] == 'Geometry')
    cp = child(geo, 'Vertices')['props'][0].reshape(-1, 3).astype(np.float64)
    pvi = child(geo, 'PolygonVertexIndex')['props'][0].astype(np.int64)

    # drop loose edges (2-vertex "polygons"): layer elements do not include them
    ends = np.where(pvi < 0)[0]
    sizes = np.diff(np.r_[-1, ends])
    keep = np.repeat(sizes >= 3, sizes)
    pvi = pvi[keep]
    # polygon starts/ends; triangulate as fans
    ends = np.where(pvi < 0)[0]
    cp_idx = np.where(pvi < 0, -pvi - 1, pvi)
    tris = []
    start = 0
    for e in ends:
        for k in range(start + 1, e):
            tris.append((start, k, k + 1))
        start = e + 1
    tris = np.array(tris, dtype=np.int64)          # indices into polygon-vertex list

    normals = child(child(geo, 'LayerElementNormal'), 'Normals')['props'][0].reshape(-1, 3)
    n_map = child(child(geo, 'LayerElementNormal'), 'MappingInformationType')['props'][0]
    n_ref = child(child(geo, 'LayerElementNormal'), 'ReferenceInformationType')['props'][0]
    if n_map == 'ByPolygonVertex':
        n_idx = child(child(geo, 'LayerElementNormal'), 'NormalsIndex')['props'][0] if n_ref == 'IndexToDirect' else np.arange(len(pvi))
    else:
        n_idx = child(child(geo, 'LayerElementNormal'), 'NormalsIndex')['props'][0][cp_idx] if n_ref == 'IndexToDirect' else cp_idx
    uvs = child(child(geo, 'LayerElementUV'), 'UV')['props'][0].reshape(-1, 2)
    uv_idx = layer_values(geo, 'LayerElementUV', 'UV', 'UVIndex', cp_idx, len(cp))

    # unique (control point, uv, normal) combos -> render vertices
    pn = np.round(normals[n_idx] * 1000).astype(np.int64)
    key = np.stack([cp_idx, uv_idx, pn[:, 0], pn[:, 1], pn[:, 2]], 1)
    uniq, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.reshape(-1)
    first = np.zeros(len(uniq), np.int64)
    first[inv[::-1]] = np.arange(len(inv))[::-1]
    pos = cp[cp_idx[first]]
    nor = normals[n_idx[first]].astype(np.float64)
    uv = uvs[uv_idx[first]].astype(np.float64)
    index = inv[tris].reshape(-1)
    print(f'{len(cp)} control points -> {len(pos)} vertices, {len(index) // 3} triangles')

    # ---- game transform: scale so the shoulders match, turn to face -Z
    # The model's face points to +Z, so rotate 180 degrees about Y.
    scale = TARGET_SHOULDER_Y / 0.87
    pos = pos * scale
    pos[:, 0] *= -1; pos[:, 2] *= -1
    nor[:, 0] *= -1; nor[:, 2] *= -1
    nor /= np.linalg.norm(nor, axis=1, keepdims=True) + 1e-9

    # ---- skeleton (boatman space: feet at y=0, facing -Z, +X is the character's right).
    # Landmarks were measured on the supplied model in its own units (see the README);
    # m(x, y, z, side) converts them: the model faced +Z, so x and z flip.
    S = scale

    def m(x, y, z=0.0, side=1):
        return [side * x * S, y * S, -z * S]

    bones = {
        'root': m(0, 0), 'pelvis': m(0, 0.56), 'spine': m(0, 0.66), 'chest': m(0, 0.79), 'head': m(0, 0.975),
    }
    for s_name, sd in (('L', -1), ('R', 1)):
        bones['clav' + s_name] = m(0.035, 0.90, 0, sd)
        bones['upperArm' + s_name] = m(0.13, 0.865, 0, sd)
        bones['foreArm' + s_name] = m(0.265, 0.855, 0, sd)
        bones['hand' + s_name] = m(0.388, 0.850, 0.018, sd)
        bones['finger1' + s_name] = m(0.420, 0.845, 0.022, sd)
        bones['finger2' + s_name] = m(0.444, 0.840, 0.024, sd)
        bones['thumb' + s_name] = m(0.392, 0.840, 0.034, sd)     # thumb base (CMC joint)
        bones['sleeve' + s_name] = m(0.265, 0.845, 0, sd)
        bones['thigh' + s_name] = m(0.062, 0.52, 0, sd)
        bones['shin' + s_name] = m(0.085, 0.29, 0.0, sd)
        bones['foot' + s_name] = m(0.098, 0.068, -0.025, sd)
    names = list(bones)
    bi = {n: i for i, n in enumerate(names)}

    # ---- skin weights from smooth region functions (in model units)
    def ss(e0, e1, v):
        t = np.clip((v - e0) / (e1 - e0), 0, 1)
        return t * t * (3 - 2 * t)

    x, y, zm = pos[:, 0] / S, pos[:, 1] / S, -pos[:, 2] / S     # model units, model z (front = +)
    ax = np.abs(x)
    side = np.where(x < 0, 'L', 'R')
    W = np.zeros((len(pos), len(names)))

    # arms: along |x| beyond the shoulder, above the waist, below the neck
    arm = ss(0.11, 0.17, ax) * ss(0.62, 0.70, y) * (1 - ss(0.93, 0.96, y))
    # shoulder girdle between the sternum and the shoulder joint
    clav = (1 - arm) * ss(0.045, 0.11, ax) * ss(0.80, 0.88, y) * (1 - ss(0.95, 1.0, y))
    rest = 1 - arm - clav

    # trunk: smooth vertical partition of unity
    head = ss(0.95, 1.0, y)
    chest = ss(0.72, 0.80, y) * (1 - head)
    spine = ss(0.60, 0.68, y) * (1 - ss(0.72, 0.80, y))
    pelvis = ss(0.46, 0.56, y) * (1 - ss(0.60, 0.68, y))
    legs = 1 - ss(0.46, 0.56, y)
    W[:, bi['head']] = rest * head
    W[:, bi['chest']] = rest * chest
    W[:, bi['spine']] = rest * spine
    W[:, bi['pelvis']] = rest * pelvis
    # legs (hakama): thigh / shin / foot, left-right blend across the centre seam
    right = ss(-0.02, 0.02, x)
    knee = ss(0.25, 0.33, y)          # 1 = thigh, 0 = shin
    ankle = ss(0.06, 0.11, y)         # 0 = foot
    for s_name, share in (('L', 1 - right), ('R', right)):
        lw = rest * legs * share
        W[:, bi['thigh' + s_name]] += lw * knee
        W[:, bi['shin' + s_name]] += lw * (1 - knee) * ankle
        W[:, bi['foot' + s_name]] += lw * (1 - knee) * (1 - ankle)

    # arm chain: upper arm / forearm / hand / two finger segments / thumb (with the thenar pad)
    fore = ss(0.24, 0.29, ax)
    hand = ss(0.372, 0.395, ax)
    thumb = ss(0.036, 0.048, zm) * (1 - ss(0.428, 0.437, ax))
    f1 = ss(0.412, 0.426, ax) * (1 - thumb)
    f2 = ss(0.437, 0.451, ax) * (1 - thumb)
    # hanging sleeve: cloth below the arm line, free at the bottom, attached at the top
    sleeve = (1 - ss(0.755, 0.835, y)) * ss(0.155, 0.2, ax) * (1 - hand)
    for s_name in 'LR':
        k = side == s_name
        a = arm[k] * (1 - sleeve[k])
        W[k, bi['clav' + s_name]] = clav[k]
        W[k, bi['upperArm' + s_name]] = a * (1 - fore[k])
        W[k, bi['foreArm' + s_name]] = a * fore[k] * (1 - hand[k])
        W[k, bi['hand' + s_name]] = a * fore[k] * hand[k] * (1 - f1[k] - thumb[k])
        W[k, bi['thumb' + s_name]] = a * fore[k] * hand[k] * thumb[k]
        W[k, bi['finger1' + s_name]] = a * fore[k] * hand[k] * f1[k] * (1 - f2[k])
        W[k, bi['finger2' + s_name]] = a * fore[k] * hand[k] * f1[k] * f2[k]
        W[k, bi['sleeve' + s_name]] = arm[k] * sleeve[k]

    # ---- collision profile of the body (used by the runtime IK to keep arms, pole and cloth outside)
    body_only = (arm < 0.03) & (rest * head < 0.03)
    slices = []
    for yy in np.arange(0.30, 0.951, 0.025):
        k = body_only & (np.abs(y - yy) < 0.015)
        if k.sum() < 12:
            continue
        px, pz = pos[k, 0], pos[k, 2]
        bone = 'pelvis' if yy < 0.6 else ('spine' if yy < 0.72 else 'chest')
        slices.append({'y': round(float(yy * S), 4), 'bone': bone,
                       'x': [round(float(np.percentile(px, 2)), 4), round(float(np.percentile(px, 98)), 4)],
                       'z': [round(float(np.percentile(pz, 2)), 4), round(float(np.percentile(pz, 98)), 4)]})
    hk = (y > 0.95) & (y < 1.03) & (ax < 0.09)
    hat = y > 1.02
    hc = [(pos[hat, 0].min() + pos[hat, 0].max()) / 2, (pos[hat, 2].min() + pos[hat, 2].max()) / 2]
    collision = {
        'slices': slices,
        'head': {'center': pos[hk].mean(0).round(4).tolist(), 'radius': round(float(np.max(np.abs(pos[hk] - pos[hk].mean(0)))), 4)},
        'hat': {'center': [round(hc[0], 4), round(float(pos[hat, 1].min()), 4), round(hc[1], 4)],
                'top': round(float(pos[hat, 1].max()), 4),
                'radius': round(float(np.max(np.hypot(pos[hat, 0] - hc[0], pos[hat, 2] - hc[1]))), 4)},
    }
    grip = {'L': m(0.418, 0.815, 0.022, -1), 'R': m(0.418, 0.815, 0.022, 1)}

    # keep the 4 strongest influences
    order = np.argsort(-W, axis=1)[:, :4]
    wts = np.take_along_axis(W, order, 1)
    wts /= wts.sum(1, keepdims=True) + 1e-9
    skin_idx = order.astype(np.uint8)
    skin_w = np.round(wts * 255).astype(np.int32)
    skin_w[:, 0] += 255 - skin_w.sum(1)
    skin_w = skin_w.astype(np.uint8)

    # ---- write binary: positions f32, normals i16 (normalised), uv f32, skinIndex u8x4, skinWeight u8x4, index u16/u32
    os.makedirs(OUT, exist_ok=True)
    big_index = len(pos) > 65535
    parts = [
        ('position', pos.astype('<f4')),
        ('normal', np.round(nor * 32767).astype('<i2')),
        ('uv', uv.astype('<f4')),
        ('skinIndex', skin_idx),
        ('skinWeight', skin_w),
        ('index', index.astype('<u4' if big_index else '<u2')),
    ]
    layout, blob = {}, io.BytesIO()
    for name, arr in parts:
        while blob.tell() % 4:
            blob.write(b'\0')
        layout[name] = {'offset': blob.tell(), 'count': int(arr.size), 'type': arr.dtype.str}
        blob.write(arr.tobytes())
    open(os.path.join(OUT, 'boatman.bin'), 'wb').write(blob.getvalue())

    # ---- textures (embedded in the FBX as Video/Content)
    tex_files = {}
    for v in objects['kids']:
        if v['name'] != 'Video':
            continue
        content = child(v, 'Content')
        fname = child(v, 'RelativeFilename')['props'][0].replace('\\', '/').split('/')[-1]
        if content is None or not isinstance(content['props'][0], bytes):
            continue
        img = Image.open(io.BytesIO(content['props'][0])).convert('RGB')
        if 'normal' in fname:
            kind, size = 'normal', 2048
        elif 'rough' in fname:
            kind, size = 'roughness', 1024
        elif 'metal' in fname:
            arr = np.asarray(img.convert('L'), dtype=np.float32) / 255
            print(f'metallic map mean {arr.mean():.3f}, max {arr.max():.3f} (baked as a constant)')
            tex_files['metalness'] = float(arr.mean())
            continue
        else:
            kind, size = 'color', 2048
        img = img.resize((size, size), Image.LANCZOS)
        out = f'{kind}.jpg'
        img.save(os.path.join(OUT, out), quality=90, optimize=True)
        tex_files[kind] = out

    meta = {
        'source': os.path.basename(sys.argv[1]),
        'vertices': len(pos),
        'layout': layout,
        'bones': [{'name': n, 'pos': [round(c, 5) for c in bones[n]]} for n in names],
        'grip': {k: [round(c, 5) for c in v] for k, v in grip.items()},
        'collision': collision,
        'textures': tex_files,
        'bounds': {'min': pos.min(0).round(4).tolist(), 'max': pos.max(0).round(4).tolist()},
    }
    json.dump(meta, open(os.path.join(OUT, 'boatman.json'), 'w'), indent=1)
    print('written to', OUT)


if __name__ == '__main__':
    main()

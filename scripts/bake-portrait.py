"""Build the clothed Studio avatar's head from local MakeHuman CC0 data.
See docs/AVATAR.md for inputs. Runs offline, outside the web build.
"""
import gzip
import io
import json
from pathlib import Path
import re
import struct
import subprocess
import zipfile
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'build/portrait'
DEST = ROOT / 'apps/web/public/studio-head.glb'
system = zipfile.ZipFile(SRC / 'system.zip')
units = zipfile.ZipFile(SRC / 'face.zip')


def parse(obj):
    vertices, tex, groups = [], [], {}
    group = ''
    for line in obj.splitlines():
        a = line.split()
        if not a:
            continue
        if a[0] == 'v':
            vertices.append([float(x) for x in a[1:4]])
        if a[0] == 'vt':
            tex.append([float(x) for x in a[1:3]])
        if a[0] == 'g':
            group = a[1]
        if a[0] == 'f':
            groups.setdefault(group, []).append([tuple(int(i)-1 for i in x.split('/')[:2]) for x in a[1:]])
    return np.array(vertices), np.array(tex), groups


base, uv, groups = parse((SRC / 'base.obj').read_text())


def delta(data):
    rows = np.loadtxt(io.BytesIO(data)).reshape(-1, 4)
    result = np.zeros_like(base)
    result[rows[:, 0].astype(int)] = rows[:, 1:]
    return result


points = base + delta(gzip.open(SRC / 'man.gz').read())
manifest = json.loads(units.read('packs/faceunits01.json'))
changes = {k: delta(units.read('targets/faceunits/' + k + '.target'))
           for k in sorted(manifest) if k != 'tongueOut' and manifest[k]['license'] == 'CC0'}
assert len(changes) == 51
# Mirror X once at bake time so a person's left brow moves on screen left.
center = [0, 8.15, .63]
scale = np.array([-.638, .622, .593])
glb = {k: [] for k in ('meshes', 'nodes', 'accessors', 'bufferViews', 'images', 'materials', 'textures')}
glb['asset'] = {'version': '2.0', 'generator': 'MyTurn Studio', 'copyright': 'MakeHuman Community, Mika Suominen, CC0'}
binary = bytearray()


def view(data):
    binary.extend(bytes(-len(binary) % 4))
    glb['bufferViews'].append(dict(buffer=0, byteOffset=len(binary), byteLength=len(data)))
    binary.extend(data)
    return len(glb['bufferViews'])-1


def accessor(values, indices=False, bounds=False, sparse=False):
    a = np.array(values, dtype='<u2' if indices else '<f4')
    item = dict(count=len(a), componentType=5123 if indices else 5126,
                type='SCALAR' if indices else 'VEC' + str(a.shape[1]))
    if bounds:
        item.update(min=a.min(axis=0).tolist(), max=a.max(axis=0).tolist())
    if sparse:
        ids = np.where(np.any(a != 0, axis=1))[0]
        if len(ids):
            item['sparse'] = dict(count=len(ids), indices=dict(componentType=5123, bufferView=view(ids.astype('<u2').tobytes())),
                                  values=dict(bufferView=view(a[ids].tobytes())))
    else:
        item['bufferView'] = view(a.tobytes())
    glb['accessors'].append(item)
    return len(glb['accessors'])-1


def texture(name, source, size, mask=None):
    # Transcode the material for GLB. Only texels belonging to the head UVs
    # are exported from the MakeHuman atlas. All other islands are discarded.
    cmd = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0']
    alpha = name in ('Hair', 'Brows', 'Lashes', 'Eyes')
    if mask is not None:
        path = SRC / 'head-uv.pgm'
        path.write_bytes(b'P5\n2048 2048\n255\n' + mask.tobytes())
        cmd += ['-i', str(path), '-filter_complex',
                '[0:v]scale=2048:2048,format=rgb24[skin];[skin][1:v]alphamerge,format=rgba[face];color=black:s=2048x2048[bg];[bg][face]overlay=shortest=1']
    else:
        cmd += ['-vf', f'scale={size}:-1:flags=lanczos']
    cmd += ['-frames:v', '1', '-f', 'image2pipe']
    cmd += ['-c:v', 'png', '-pix_fmt', 'rgba'] if alpha else ['-c:v', 'mjpeg', '-q:v', '2']
    img = subprocess.run(cmd + ['pipe:1'], input=system.read(source), stdout=subprocess.PIPE, check=True).stdout
    glb['images'].append(dict(bufferView=view(img), mimeType='image/png' if alpha else 'image/jpeg'))
    i = len(glb['textures'])
    glb['textures'].append(dict(source=i))
    mat = dict(name=name, pbrMetallicRoughness=dict(baseColorTexture=dict(index=i), metallicFactor=0,
                roughnessFactor=.37 if name == 'Eyes' else .76))
    if alpha:
        mat.update(alphaMode='MASK', alphaCutoff=.32 if name == 'Hair' else .17, doubleSided=True)
    glb['materials'].append(mat)
    return i


def normals(p, tris):
    a, b, c = tris.T
    normals = np.zeros_like(p)
    crosses = np.cross(p[b]-p[a], p[c]-p[a])
    for i in (a, b, c):
        np.add.at(normals, i, crosses)
    return normals / np.maximum(1e-10, np.linalg.norm(normals, axis=1, keepdims=True))


def export(name, verts, coords, faces, morphs, image, size, joints=None, material=None):
    pairs, indices = {}, []
    # Reverse winding after reflection. Accumulate normals before splitting UV seams.
    for polygon in faces:
        ids = [pairs.setdefault(pair, len(pairs)) for pair in polygon]
        for j in range(2, len(ids)):
            indices.append((ids[0], ids[j], ids[j-1]))
    ix, it = np.array(list(pairs.keys())).T
    tri = ix[np.array(indices)]
    tex = coords[it] * [1, -1] + [0, 1]
    mask = None
    if name == 'Face':
        mask = np.zeros((2048, 2048), dtype=np.uint8)
        for polygons in [faces, *[h[0] for h in hands]]:
          for polygon in polygons:
            poly = np.int32(uv[[t for i,t in polygon]]*[2048,-2048]+[0,2048])
            cv2.fillConvexPoly(mask, poly, 255)
        mask = cv2.dilate(mask, np.ones((19, 19), np.uint8))
    pos = (verts-center)*scale
    normal = normals(pos, tri)
    if material is None:
        material = texture(name, image, size, mask)
    attrs = dict(POSITION=accessor(pos[ix], bounds=True), TEXCOORD_0=accessor(tex), NORMAL=accessor(normal[ix]))
    primitive = dict(attributes=attrs, material=material, indices=accessor(np.array(indices).ravel(), indices=True))
    mesh = dict(name=name, primitives=[primitive])
    targets, names = [], []
    for key, values in morphs.items():
        d = values*scale
        if abs(d[ix]).max() < .0002:
            continue
        nd = normals(pos+d, tri)-normal
        nd[abs(nd) < .00001] = 0
        targets.append(dict(POSITION=accessor(d[ix], bounds=True, sparse=True), NORMAL=accessor(nd[ix], sparse=True)))
        names.append(key)
    if names:
        mesh.update(extras=dict(targetNames=names), weights=[0]*len(names))
        primitive['targets'] = targets
    if name == 'Face':
        assert len(names) == 51
    glb['nodes'].append(dict(mesh=len(glb['meshes']), name=name))
    if joints is not None:
        glb['nodes'][-1]['extras'] = dict(joints=((np.array(joints)-center)*scale).tolist())
    glb['meshes'].append(mesh)
    print(name, len(indices), 'tris', len(names), 'controls')


def attachment(name, part, image, size):
    folder = part + '/' + part.split('/')[-1]
    obj, tex, faces = parse(system.read(folder+'.obj').decode())
    meta, mapping = system.read(folder+'.mhclo').decode().split('verts 0', 1)
    offsets = np.ones(3)
    for j, axis in enumerate('xyz'):
        line = re.search(rf'{axis}_scale (\d+) (\d+) ([\d.]+)', meta)
        if line:
            a, b, length = line.groups()
            offsets[j] = abs(points[int(a), j]-points[int(b), j])/float(length)
    # Each associated piece follows the barycentric bindings of the original mesh.
    inds, weights, shift = [], [], []
    for row in mapping.strip().splitlines()[:len(obj)]:
        data = [float(w) for w in row.split()]
        if len(data) == 1:
            data += [0, 0, 1, 0, 0, 0, 0, 0]
        inds.append(data[:3])
        weights.append(data[3:6])
        shift.append(data[6:9])
    def fit(v):
        return (v[np.array(inds, dtype=int)] * np.array(weights)[:, :, None]).sum(axis=1)
    xyz = fit(points) + np.array(shift)*offsets
    morphs = {} if name == 'Hair' else {k: fit(v) for k, v in changes.items()}
    polygons = sum(faces.values(), [])
    if name == 'Suit':
        polygons = [p for p in polygons if max(xyz[i,1] for i,t in p) > 2.0]
        joints = [joint(side, k) for side in ('l','r') for k in ('shoulder','elbow','hand')]
        export(name, xyz, tex, polygons, {}, image, size, joints)
    else:
        export(name, xyz, tex, polygons, morphs, image, size)


def joint(side, name):
    key = 'joint-' + side + '-' + name
    return points[[i for row in groups[key] for i,t in row]].mean(axis=0)


def hand(side):
    chain = [joint(side, 'hand')] + [joint(side, f'finger-{i}-{j}') for i in range(1,6) for j in range(1,5)]
    axis = chain[9] - chain[0]
    along = (points - chain[0]) @ axis / np.dot(axis, axis)
    mesh = [p for p in groups['body'] if all(along[i]>-.12 and abs(points[i,0])>3.6 for i,t in p)]
    return mesh,chain


surface = [p for p in groups['body'] if all(points[i,1] > 5.96 and
           (points[i,1] > 6.94 or abs(points[i,0]) < .87) for i,t in p)]
hands = [hand('l'), hand('r')]
export('Face', points, uv, surface, changes, 'skins/young_caucasian_male/young_lightskinned_male_diffuse.png', 2048)
for label, (polygons, joints) in zip(('LeftHand', 'RightHand'), hands):
    export(label, points, uv, polygons, {}, '', 0, joints, 0)
attachment('Suit', 'clothes/male_elegantsuit01', 'clothes/male_elegantsuit01/male_elegantsuit01_diffuse.png', 1024)
attachment('Eyes', 'eyes/high-poly', 'eyes/materials/brown_eye.png', 512)
attachment('Brows', 'eyebrows/eyebrow005', 'eyebrows/eyebrow005/eyebrow005.png', 512)
attachment('Lashes', 'eyelashes/eyelashes01', 'eyelashes/eyelashes01/eyelashes01.png', 256)
attachment('Teeth', 'teeth/teeth_base', 'teeth/teeth_base/teeth.png', 512)
attachment('Tongue', 'tongue/tongue01', 'tongue/tongue01/tongue01_diffuse.png', 256)
attachment('Hair', 'hair/short02', 'hair/short02/short02_diffuse.png', 1024)
glb.update(scene=0, scenes=[dict(nodes=list(range(len(glb['nodes']))))], buffers=[dict(byteLength=len(binary))])
header = json.dumps(glb, separators=(',', ':')).encode()
header += b' ' * (-len(header) % 4)
binary.extend(bytes(-len(binary) % 4))
DEST.write_bytes(struct.pack('<4sIII4s', b'glTF', 2, 28+len(header)+len(binary), len(header), b'JSON') +
                 header + struct.pack('<I4s', len(binary), b'BIN\x00') + binary)
print(DEST.name, DEST.stat().st_size)

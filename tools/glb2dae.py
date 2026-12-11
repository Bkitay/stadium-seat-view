import json, struct, sys, os, base64
import numpy as np
from xml.sax.saxutils import escape

glb_path, out_dir = sys.argv[1], sys.argv[2]
d = open(glb_path, 'rb').read()
assert d[:4] == b'glTF'
jl = struct.unpack('<I', d[12:16])[0]
gj = json.loads(d[20:20 + jl])
boff = 20 + jl
bl = struct.unpack('<I', d[boff:boff + 4])[0]
binc = d[boff + 8: boff + 8 + bl]
CT = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

def acc(i):
    a = gj['accessors'][i]; bv = gj['bufferViews'][a['bufferView']]
    o = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    n = a['count'] * NC[a['type']]
    arr = np.frombuffer(binc, dtype=CT[a['componentType']], count=n, offset=o)
    return arr.reshape(a['count'], NC[a['type']]) if NC[a['type']] > 1 else arr

def trs(n):
    if 'matrix' in n: return np.array(n['matrix']).reshape(4, 4).T
    M = np.eye(4)
    t = n.get('translation', [0, 0, 0]); q = n.get('rotation', [0, 0, 0, 1]); s = n.get('scale', [1, 1, 1])
    x, y, z, w = q
    R = np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)], [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)], [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])
    M[:3, :3] = R * np.array(s); M[:3, 3] = t
    return M

# görüntüler
os.makedirs(out_dir, exist_ok=True)
img_files = {}
for i, im in enumerate(gj.get('images', [])):
    bv = gj['bufferViews'][im['bufferView']]
    data = binc[bv.get('byteOffset', 0): bv.get('byteOffset', 0) + bv['byteLength']]
    ext = '.png' if im.get('mimeType', '').endswith('png') else '.jpg'
    fn = f'doku_{i}{ext}'; open(os.path.join(out_dir, fn), 'wb').write(data); img_files[i] = fn

mats = []
for i, m in enumerate(gj.get('materials', [])):
    pbr = m.get('pbrMetallicRoughness', {})
    col = pbr.get('baseColorFactor', [1, 1, 1, 1])
    tex = pbr.get('baseColorTexture')
    img = gj['textures'][tex['index']]['source'] if tex else None
    mats.append({'name': (m.get('name') or f'mat{i}').replace(' ', '_'), 'color': col, 'img': img})

geoms, nodes_xml = [], []
def walk(ni, parentM):
    n = gj['nodes'][ni]; M = parentM @ trs(n)
    if 'mesh' in n:
        for pi, prim in enumerate(gj['meshes'][n['mesh']]['primitives']):
            pos = acc(prim['attributes']['POSITION']).astype(np.float64)
            pos = (np.c_[pos, np.ones(len(pos))] @ M.T)[:, :3]
            nor = acc(prim['attributes']['NORMAL']).astype(np.float64) if 'NORMAL' in prim['attributes'] else np.zeros_like(pos)
            nor = nor @ M[:3, :3].T; ln = np.linalg.norm(nor, axis=1, keepdims=True); ln[ln == 0] = 1; nor /= ln
            uv = acc(prim['attributes']['TEXCOORD_0']) if 'TEXCOORD_0' in prim['attributes'] else None
            idx = acc(prim['indices']).astype(np.int64) if 'indices' in prim else np.arange(len(pos))
            name = (n.get('name') or f'mesh{ni}').replace(' ', '_') + (f'_{pi}' if pi else '')
            geoms.append((f'g{len(geoms)}', name, pos, nor, uv, idx, prim.get('material', 0)))
    for c in n.get('children', []): walk(c, M)
for r in gj['scenes'][gj.get('scene', 0)]['nodes']: walk(r, np.eye(4))

f = lambda a: ' '.join(f'{v:.4f}'.rstrip('0').rstrip('.') if v != 0 else '0' for v in a.ravel())
out = []
w = out.append
w('<?xml version="1.0" encoding="utf-8"?>\n<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">')
w('<asset><contributor><authoring_tool>saracoglu-ic generator</authoring_tool></contributor><unit name="meter" meter="1"/><up_axis>Y_UP</up_axis></asset>')
w('<library_images>' + ''.join(f'<image id="img{i}"><init_from>{fn}</init_from></image>' for i, fn in img_files.items()) + '</library_images>')
w('<library_effects>')
for i, m in enumerate(mats):
    c = m['color']
    if m['img'] is not None:
        diff = f'<texture texture="s{i}" texcoord="UV"/>'
        params = f'<newparam sid="f{i}"><surface type="2D"><init_from>img{m["img"]}</init_from></surface></newparam><newparam sid="s{i}"><sampler2D><source>f{i}</source></sampler2D></newparam>'
    else:
        diff = f'<color>{c[0]:.4f} {c[1]:.4f} {c[2]:.4f} 1</color>'; params = ''
    tr = f'<transparent opaque="A_ONE"><color>0 0 0 {c[3]:.3f}</color></transparent><transparency><float>1</float></transparency>' if c[3] < 1 else ''
    w(f'<effect id="e{i}"><profile_COMMON>{params}<technique sid="common"><lambert><diffuse>{diff}</diffuse>{tr}</lambert></technique></profile_COMMON><extra><technique profile="GOOGLEEARTH"><double_sided>1</double_sided></technique></extra></effect>')
w('</library_effects><library_materials>' + ''.join(f'<material id="m{i}" name="{escape(m["name"])}"><instance_effect url="#e{i}"/></material>' for i, m in enumerate(mats)) + '</library_materials>')
w('<library_geometries>')
for gid, name, pos, nor, uv, idx, mi in geoms:
    n = len(pos)
    w(f'<geometry id="{gid}" name="{escape(name)}"><mesh>')
    w(f'<source id="{gid}p"><float_array id="{gid}pa" count="{n*3}">{f(pos)}</float_array><technique_common><accessor source="#{gid}pa" count="{n}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>')
    w(f'<source id="{gid}n"><float_array id="{gid}na" count="{n*3}">{f(nor)}</float_array><technique_common><accessor source="#{gid}na" count="{n}" stride="3"><param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source>')
    if uv is not None:
        uvf = np.c_[uv[:, 0], 1 - uv[:, 1]]
        w(f'<source id="{gid}t"><float_array id="{gid}ta" count="{n*2}">{f(uvf)}</float_array><technique_common><accessor source="#{gid}ta" count="{n}" stride="2"><param name="S" type="float"/><param name="T" type="float"/></accessor></technique_common></source>')
    w(f'<vertices id="{gid}v"><input semantic="POSITION" source="#{gid}p"/><input semantic="NORMAL" source="#{gid}n"/></vertices>')
    tex_in = f'<input semantic="TEXCOORD" source="#{gid}t" offset="0" set="0"/>' if uv is not None else ''
    w(f'<triangles material="mat" count="{len(idx)//3}"><input semantic="VERTEX" source="#{gid}v" offset="0"/>{tex_in}<p>{" ".join(map(str, idx.tolist()))}</p></triangles>')
    w('</mesh></geometry>')
w('</library_geometries><library_visual_scenes><visual_scene id="scene">')
w('<node id="Stadyum_Ic" name="Stadyum_Ic">')
for gid, name, pos, nor, uv, idx, mi in geoms:
    bind = f'<bind_vertex_input semantic="UV" input_semantic="TEXCOORD" input_set="0"/>' if uv is not None else ''
    w(f'<node id="n{gid}" name="{escape(name)}"><instance_geometry url="#{gid}"><bind_material><technique_common><instance_material symbol="mat" target="#m{mi}">{bind}</instance_material></technique_common></bind_material></instance_geometry></node>')
w('</node></visual_scene></library_visual_scenes><scene><instance_visual_scene url="#scene"/></scene></COLLADA>')
open(os.path.join(out_dir, os.path.splitext(os.path.basename(glb_path))[0] + '.dae'), 'w').write('\n'.join(out))
print('geoms', len(geoms), 'tris', sum(len(g[5]) // 3 for g in geoms), 'images', img_files)
for g in geoms: print(' ', g[1], len(g[5]) // 3)

"""Chobani Stadyumu — Blender (Cycles) ile fotogerçekçi render.

Hazır GLB modelini (models/) açar, gökyüzü + gerçek yönde güneş kurar, malzemeleri
PBR'a çevirir ve seçilen kameradan render alır. Koordinatlar canlı 3D ile aynıdır,
yani her koltuğun görüşü birebir aynı açıdan çıkar.

Kullanım (Blender 4.2+ / 5.x). macOS'ta `blender` komutu yoktur; tam yolu kullanın:
  /Applications/Blender.app/Contents/MacOS/Blender -b -P tools/blender/render.py -- --view seat --gpu
Diğer sistemlerde:
  blender -b -P tools/blender/render.py -- --view overview --out out/genel.png
  blender -b -P tools/blender/render.py -- --view stand --stand MAR --out out/maraton.png
  blender -b -P tools/blender/render.py -- --view seat --seat MAR-ALT-E-12-08 --out out/koltuk.png
  blender -b -P tools/blender/render.py -- --view seat --seat MAR-ALT-E-12-08 --env --samples 256 --gpu
Ekransız Python ile de çalışır:  python3 tools/blender/render.py --view seat ...  (pip install bpy)

Seçenekler:
  --view overview|stand|seat   kamera   --stand MAR|FEN|KUZ|STO   --seat KOLTUK_ID (data/chobani_koltuklar.csv)
  --res 1920x1080   --samples 128   --gpu   --env (Kadıköy çevresini de yükle, ağır)
  --date 2026-11-22 --time 16:00   maç tarihi ve saati (İstanbul, UTC+3): güneş o anki gerçek konuma konur
  --sun-elev 25 --sun-az 220   ya da güneşi elle ver (derece, azimut kuzeyden saat yönünde)
  --save sahne.blend   sahneyi Blender dosyası olarak da kaydet (elle düzenlemek için)
"""
import sys, argparse, csv, math, pathlib
import bpy
from mathutils import Vector

ROOT = pathlib.Path(__file__).resolve().parents[2]
GUI = not bpy.app.background   # Blender penceresinde (Python konsolu / Text Editor) çalışıyorsa
PHI = -2.01748          # stadyum ekseninin coğrafi çerçeveye dönüşü (src/osm_data.mjs: OSM.phi)
# canlı 3D'deki yerleşimden (src/core.mjs computeLayout) sabitler, metre
INNER_A, INNER_B, BOX_FRONT, H_WALK = 61.0, 42.0, 22.1, 10.79

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
ap = argparse.ArgumentParser()
ap.add_argument('--view', default='seat', choices=['overview', 'stand', 'seat'])
ap.add_argument('--stand', default='MAR', choices=['MAR', 'FEN', 'KUZ', 'STO'])
ap.add_argument('--seat', default='MAR-ALT-E-12-08')
ap.add_argument('--res', default='1920x1080')
ap.add_argument('--samples', type=int, default=128)
ap.add_argument('--gpu', action='store_true')
ap.add_argument('--env', action='store_true')
ap.add_argument('--date', default='')
ap.add_argument('--time', default='16:00')
ap.add_argument('--sun-elev', type=float, default=25.0)
ap.add_argument('--sun-az', type=float, default=220.0)
ap.add_argument('--out', default=str(ROOT / 'out' / 'render.png'))
ap.add_argument('--save', default='')
ap.add_argument('--render', action='store_true', help='pencere modunda da render alıp dosyaya yaz')
a, _ = ap.parse_known_args(argv)
a.out = str(pathlib.Path(a.out).expanduser().resolve())   # Blender göreli yolları farklı yorumlayabilir

LAT, LON, TZ = 40.9876, 29.0369, 3


def sun_position(date_str, hhmm):
    """NOAA'nın sadeleştirilmiş formülü; web sürümündeki sunPos ile aynı. -> (azimut, yükseklik) derece"""
    import datetime
    h, m = (int(v) for v in hhmm.split(':'))
    t = datetime.datetime.fromisoformat(date_str).replace(tzinfo=datetime.timezone.utc) + datetime.timedelta(hours=h - TZ, minutes=m)
    n = t.timestamp() / 86400 + 2440587.5 - 2451545.0
    r = math.radians
    L = (280.460 + 0.9856474 * n) % 360; g = r((357.528 + 0.9856003 * n) % 360)
    lam = r(L + 1.915 * math.sin(g) + 0.020 * math.sin(2 * g)); eps = r(23.439 - 0.0000004 * n)
    ra = math.atan2(math.cos(eps) * math.sin(lam), math.cos(lam)); dec = math.asin(math.sin(eps) * math.sin(lam))
    gmst = (18.697374558 + 24.06570982441908 * n) % 24
    ha = r(gmst * 15 + LON) - ra; la = r(LAT)
    el = math.asin(math.sin(la) * math.sin(dec) + math.cos(la) * math.cos(dec) * math.cos(ha))
    az = math.atan2(-math.sin(ha), math.tan(dec) * math.cos(la) - math.sin(la) * math.cos(ha))
    return (math.degrees(az) + 360) % 360, math.degrees(el)


if a.date:
    a.sun_az, a.sun_elev = sun_position(a.date, a.time)
    print(f'güneş {a.date} {a.time}: azimut {a.sun_az:.1f}°, yükseklik {a.sun_elev:.1f}°')
NIGHT = a.sun_elev < -2


def three_to_blender(x, y, z):
    """three.js (Y yukarı) -> Blender (Z yukarı); glTF içe aktarıcısıyla aynı dönüşüm."""
    return Vector((x, -z, y))


def geo_dir_to_blender(az_deg, elev_deg):
    """coğrafi azimut/yükseklik -> Blender'da güneşe doğru birim vektör."""
    az, el = math.radians(az_deg), math.radians(elev_deg)
    gx, gz = math.sin(az), -math.cos(az)                 # coğrafi yerel: x doğu, z güney
    mx = gx * math.cos(PHI) + gz * math.sin(PHI)         # stadyum çerçevesine döndür (three)
    mz = -gx * math.sin(PHI) + gz * math.cos(PHI)
    h = math.cos(el)
    return three_to_blender(mx * h, math.sin(el), mz * h).normalized()


# ---------- sahne ----------
if GUI:   # açık Blender'ın arayüzünü sıfırlamadan sahneyi boşalt
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.cameras, bpy.data.lights):
        for d in list(coll):
            if d.users == 0:
                coll.remove(d)
else:
    bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
models = ROOT / 'models'
bpy.ops.import_scene.gltf(filepath=str(models / 'chobani_stadyum.glb'))
if a.env:
    bpy.ops.import_scene.gltf(filepath=str(models / 'chobani_cevre_kadikoy.glb'))


def bsdf_of(mat):
    if not mat or not mat.use_nodes:
        return None
    return next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)


def setin(node, name, val):
    if name in node.inputs:
        node.inputs[name].default_value = val


# malzemeler: koltuk plastiği parlak, cam şeffaf, membran yarı geçirgen, çim mat
for mat in bpy.data.materials:
    b = bsdf_of(mat)
    if not b:
        continue
    n = mat.name.lower()
    setin(b, 'Metallic', 0.0)
    setin(b, 'Roughness', 0.85)
    if 'koltuk' in n:
        setin(b, 'Roughness', 0.38)
        setin(b, 'Coat Weight', 0.25); setin(b, 'Coat Roughness', 0.2)
    elif 'cam' in n:
        setin(b, 'Roughness', 0.05)
    elif 'membran' in n or 'cati' in n:
        setin(b, 'Roughness', 0.6)
        setin(b, 'Transmission Weight', 0.25)
    elif 'saha' in n or 'cim' in n or 'pitch' in n:
        setin(b, 'Roughness', 0.95); setin(b, 'Sheen Weight', 0.3)
    elif 'celik' in n or 'steel' in n or 'makas' in n:
        setin(b, 'Metallic', 0.6); setin(b, 'Roughness', 0.45)

# dünya: fiziksel gökyüzü (güneş diski kapalı; doğrudan ışığı güneş lambası verir)
world = bpy.data.worlds.get('Gokyuzu') or bpy.data.worlds.new('Gokyuzu')   # pencerede tekrar çalıştırınca birikmesin
sc.world = world; world.use_nodes = True
world.node_tree.nodes.clear()
wn = world.node_tree.nodes; wl = world.node_tree.links
bg = wn.get('Background') or wn.new('ShaderNodeBackground')
sky = wn.new('ShaderNodeTexSky')
for t in ('MULTIPLE_SCATTERING', 'SINGLE_SCATTERING', 'NISHITA', 'HOSEK_WILKIE'):
    try:
        sky.sky_type = t; break
    except TypeError:
        continue
if hasattr(sky, 'sun_disc'):
    sky.sun_disc = False
if hasattr(sky, 'sun_elevation'):
    sky.sun_elevation = math.radians(max(a.sun_elev, -5))
if hasattr(sky, 'air_density'):
    sky.air_density = 1.2
if hasattr(sky, 'dust_density'):
    sky.dust_density = 2.0          # İstanbul ikindi pusu
wl.new(sky.outputs[0], bg.inputs[0]); bg.inputs[1].default_value = 0.02 if NIGHT else 0.35
out = next((n for n in wn if n.type == 'OUTPUT_WORLD'), None) or wn.new('ShaderNodeOutputWorld')
wl.new(bg.outputs[0], out.inputs[0])

# güneş: gerçek yönelim (Kasım ikindisi varsayılan: güneybatı, 25°)
sun_dir = geo_dir_to_blender(a.sun_az, a.sun_elev)
sun = bpy.data.objects.new('Gunes', bpy.data.lights.new('Gunes', 'SUN')); sc.collection.objects.link(sun)
kk = max(0.0, min(1.0, (a.sun_elev + 2) / 14)); kk = kk * kk * (3 - 2 * kk)   # gün doğumu/batımında yumuşak geçiş
sun.data.energy = 4.2 * kk; sun.data.angle = math.radians(0.53)
k = max(0.0, min(1.0, a.sun_elev / 45))
sun.data.color = (1.0, 0.80 + 0.15 * k, 0.62 + 0.3 * k)
sun.rotation_euler = sun_dir.to_track_quat('Z', 'Y').to_euler()

# gece: çatı ön kenarından sahaya bakan projektörler
if NIGHT:
    for j in range(12):
        ang = 2 * math.pi * j / 12
        px, pz = math.cos(ang) * (INNER_A + 4), math.sin(ang) * (INNER_B + 4)
        lamp = bpy.data.objects.new(f'Projektor_{j}', bpy.data.lights.new(f'Projektor_{j}', 'SPOT'))
        sc.collection.objects.link(lamp)
        lamp.data.energy = 30000; lamp.data.spot_size = math.radians(75); lamp.data.color = (0.95, 0.97, 1.0)
        pos = three_to_blender(px, 38.5, pz); lamp.location = pos
        lamp.rotation_euler = (Vector((0, 0, 0)) - pos).to_track_quat('-Z', 'Y').to_euler()

# ---------- kamera ----------
cam = bpy.data.objects.new('Kamera', bpy.data.cameras.new('Kamera')); sc.collection.objects.link(cam); sc.camera = cam
cam.data.sensor_fit = 'VERTICAL'; cam.data.clip_start = 0.05; cam.data.clip_end = 20000
w, h = (int(v) for v in a.res.lower().split('x'))
sc.render.resolution_x, sc.render.resolution_y = w, h


def aim(pos, target, vfov_deg):
    cam.location = pos
    cam.rotation_euler = (target - pos).to_track_quat('-Z', 'Y').to_euler()
    cam.data.angle_y = math.radians(vfov_deg)


if a.view == 'overview':
    aim(three_to_blender(-120, 240, -410), three_to_blender(25, 0, 70), 42)
elif a.view == 'stand':
    # tribün ortası, saha tarafından (canlı 3D'deki standView ile aynı mantık)
    nrm = {'FEN': (0, 1), 'KUZ': (-1, 0), 'MAR': (0, -1), 'STO': (1, 0)}[a.stand]
    front = {'FEN': (0, -INNER_B), 'KUZ': (INNER_A, 0), 'MAR': (0, INNER_B), 'STO': (-INNER_A, 0)}[a.stand]
    tx, tz = front[0] - nrm[0] * BOX_FRONT, front[1] - nrm[1] * BOX_FRONT
    long_ = a.stand in ('FEN', 'MAR'); D, H = (92, 30) if long_ else (78, 27)
    aim(three_to_blender(tx + nrm[0] * D, H_WALK + 1 + H, tz + nrm[1] * D), three_to_blender(tx, H_WALK + 1, tz), 50)
else:
    row = next((r for r in csv.DictReader(open(ROOT / 'data' / 'chobani_koltuklar.csv', encoding='utf-8-sig')) if r['koltuk_id'] == a.seat), None)
    if not row:
        sys.exit(f'koltuk bulunamadı: {a.seat}  (biçim: MAR-ALT-E-12-08, bkz. data/chobani_koltuklar.csv)')
    eye = Vector((float(row['goz_x_m']), float(row['goz_y_m']), float(row['goz_z_m'])))
    aim(eye, Vector((0, 0, 0)), 52)

# ---------- render ayarları ----------
sc.render.engine = 'CYCLES'
cy = sc.cycles
cy.samples = a.samples
cy.use_denoising = True
cy.max_bounces = 6; cy.diffuse_bounces = 3; cy.glossy_bounces = 3; cy.transmission_bounces = 6
if a.gpu:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for backend in ('OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI'):
        try:
            prefs.compute_device_type = backend; prefs.get_devices()
            if any(d.type != 'CPU' for d in prefs.devices):
                for d in prefs.devices: d.use = True
                cy.device = 'GPU'; print('GPU:', backend); break
        except TypeError:
            continue
try:
    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'AgX - Medium High Contrast'
except TypeError:
    sc.view_settings.view_transform = 'Filmic'
sc.view_settings.exposure = 0.0
sc.render.image_settings.file_format = 'PNG'
sc.render.filepath = a.out
pathlib.Path(a.out).parent.mkdir(parents=True, exist_ok=True)
if a.save:
    bpy.ops.wm.save_as_mainfile(filepath=a.save)
if GUI:
    # pencerede: Layout çalışma alanında kameradan, Cycles önizlemesiyle göster
    cy.preview_samples = 32
    if hasattr(cy, 'use_preview_denoising'):
        cy.use_preview_denoising = True
    for ws in bpy.data.workspaces:
        for screen in ws.screens:
            for area in screen.areas:
                if area.type == 'VIEW_3D':
                    sp = area.spaces.active
                    sp.region_3d.view_perspective = 'CAMERA'
                    sp.shading.type = 'RENDERED'
                    sp.overlay.show_overlays = False
    if 'Layout' in bpy.data.workspaces:
        bpy.context.window.workspace = bpy.data.workspaces['Layout']
if not GUI or a.render:
    bpy.ops.render.render(write_still=True)
print('render yazıldı:', a.out)

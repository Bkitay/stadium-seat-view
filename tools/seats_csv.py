"""out/seats.json -> data/chobani_koltuklar.csv (Z yukarı: SketchUp/Blender eksenleri)"""
import json, math, csv, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
rows = json.load(open(root / 'out' / 'seats.json'))
tcode = {'Alt': 'ALT', 'Loca': 'LOCA', 'Üst': 'UST'}
dest = root / 'data' / 'chobani_koltuklar.csv'
with open(dest, 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.writer(f)
    w.writerow(['koltuk_id', 'tribun', 'kat', 'blok', 'sira', 'koltuk_no', 'renk', 'x_m', 'y_m', 'z_m', 'goz_x_m', 'goz_y_m', 'goz_z_m', 'bakis_yonu_derece'])
    for short, name, tier, letter, row, num, x, y, z, ex, ey, ez, yaw, color in rows:
        ang = math.degrees(math.atan2(-math.cos(yaw), math.sin(yaw))) % 360
        w.writerow([f'{short}-{tcode[tier]}-{letter}-{row:02d}-{num:02d}', name, tier, letter, row, num, color,
                    f'{x:.3f}', f'{-z:.3f}', f'{y:.3f}', f'{ex:.3f}', f'{-ez:.3f}', f'{ey:.3f}', f'{ang:.1f}'])
print('yazıldı:', dest, len(rows), 'koltuk')

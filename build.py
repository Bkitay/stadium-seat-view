"""Tek dosyalık demo sayfasını üretir: src/ + stadiums/<stat>.json -> dist/index.html

python3 build.py [çıktı.html] [--stadium stadiums/ornek.json] [--min]
  --stadium  hangi stat tanımı (varsayılan: stadiums/chobani.json)
  --min      dışarıya paylaşılacak demo: yorumsuz, küçültülmüş (esbuild gerekir)
Ayrıca analitik rapor sayfası çıktının yanına <ad>_rapor.html olarak yazılır.
"""
import json, re, sys, pathlib
root = pathlib.Path(__file__).parent
src = root / 'src'
argv = sys.argv[1:]
def opt(name):
    if name in argv:
        i = argv.index(name)
        if i + 1 >= len(argv) or argv[i + 1].startswith('--'):
            sys.exit(f'Hata: {name} bir dosya yolu ister (ör. {name} stadiums/ornek.json)')
        v = argv[i + 1]; del argv[i:i + 2]; return v
    return None
stadium_path = pathlib.Path(opt('--stadium') or root / 'stadiums' / 'chobani.json')
minify = '--min' in argv
args = [a for a in argv if not a.startswith('--')]
dest = pathlib.Path(args[0]) if args else root / 'dist' / 'index.html'

chobani = json.loads((root / 'stadiums' / 'chobani.json').read_text())
stadium = json.loads(stadium_path.read_text())
js_json = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')   # betik içinde </script> ya da <!-- olamaz
config = f'const CHOBANI = {js_json(chobani)};\nconst STADIUM_CONFIG = {js_json(stadium)};'
core = (src / 'osm_data.mjs').read_text() + '\n' + (src / 'core.mjs').read_text()
core = '\n'.join(l for l in core.splitlines() if not l.startswith('import '))
core = re.sub(r'^export ', '', core, flags=re.M)
title = re.sub(r'[<>&]', '', stadium.get('name', 'Stadyum')) + ' · Koltuk Görünümü'
out = ((src / 'template.html').read_text().replace('/*TITLE*/', title).replace('/*CONFIG*/', config)
       .replace('/*CORE*/', core).replace('/*I18N*/', (src / 'i18n.js').read_text()).replace('/*APP*/', (src / 'app.js').read_text()))

def minify_page(out):
    import os, shutil, subprocess
    local = root / 'node_modules' / '.bin' / 'esbuild'
    esb = os.environ.get('ESBUILD') or (str(local) if local.exists() else shutil.which('esbuild'))
    if not esb:
        sys.exit('Hata: --min için esbuild gerekir (npm install)')
    a = out.index('<script type="module">') + len('<script type="module">'); b = out.index('</script>', a)
    js = subprocess.run([esb, '--minify', '--format=esm', '--loader=js', '--legal-comments=none', '--target=es2020', '--charset=utf8'],
                        input=out[a:b], capture_output=True, text=True, check=True).stdout
    js = re.sub(r'(?<=\s)// [^\n`]*', '', js)   # gölgelendirici metinlerindeki yorumlar
    out = out[:a] + '\n' + js + out[b:]
    return re.sub(r'/\*.*?\*/', '', out[:a], flags=re.S) + out[a:]   # stil yorumları

if minify:
    out = minify_page(out)
# tam belge: doctype + karakter seti + mobil görünüm (yoksa tarayıcı uyumluluk kipine düşer, telefonda 980 px çizer)
lang = 'tr'
out = (f'<!doctype html>\n<html lang="{lang}">\n<head>\n<meta charset="utf-8">\n'
       '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
       + out.replace('<div id="app">', '</head>\n<body>\n<div id="app">', 1) + '\n</body>\n</html>\n')
dest.parent.mkdir(parents=True, exist_ok=True)
dest.write_text(out)
print('yazıldı:', dest, len(out), 'bayt')

# analitik rapor sayfası (örnek veriyle)
rep_src = src / 'report.html'
if rep_src.exists():
    sample = root / 'data' / 'ornek_analitik.json'
    data = json.loads(sample.read_text()) if sample.exists() else None
    # örnek veri yalnızca aynı statın raporuna konur (başka statta yanlış bloklar görünmesin)
    data = data if data and data.get('stadium') == stadium.get('id') else {'sample': True, 'events': []}
    rep = rep_src.read_text().replace('/*SAMPLE*/', js_json(data))
    if minify:
        rep = re.sub(r'^\s*//[^\n]*\n', '', rep, flags=re.M)
        rep = re.sub(r'(?<=[;,{}()])[ \t]+//[^\n]*', '', rep)
        rep = re.sub(r'/\*.*?\*/', '', rep, flags=re.S)
        rep = re.sub(r'<!--.*?-->', '', rep, flags=re.S)
    rdest = dest.with_name(dest.stem + '_rapor.html') if dest.name != 'index.html' else dest.with_name('rapor.html')
    rdest.write_text(rep)
    print('yazıldı:', rdest, len(rep), 'bayt')

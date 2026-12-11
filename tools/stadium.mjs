// Hızlı stat kurulumu: oturma planından yazılan JSON tanımını denetler, koltuk listesini çıkarır, sayfayı derler.
//
//   node tools/stadium.mjs yeni <id> "<Stat adı>"         stadiums/<id>.json şablonunu oluşturur
//   node tools/stadium.mjs kontrol stadiums/<id>.json     tanımı denetler; tribün/kat/blok/koltuk sayılarını yazar
//   node tools/stadium.mjs koltuklar stadiums/<id>.json [çıktı.csv]   bilet sistemiyle eşleşecek koltuk listesi
//   node tools/stadium.mjs derle stadiums/<id>.json [çıktı.html] [--min]
//
// Alanların anlamı: stadiums/README.md
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, ...args] = process.argv.slice(2);
const die = (m) => { console.error('Hata: ' + m); process.exit(1); };
const readCfg = (f) => { if (!f || !fs.existsSync(f)) die(`tanım dosyası bulunamadı: ${f || '(yok)'}`); try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { die(`${f} geçerli JSON değil: ${e.message}`); } };
async function loadCore(cfg) {
  globalThis.STADIUM_CONFIG = cfg;
  try { return await import(path.join(ROOT, 'src', 'core.mjs')); } catch (e) { die(e.message); }
}
const TIER = ['ALT', 'LOCA', 'UST'];
const pad2 = (n) => String(n).padStart(2, '0');

if (cmd === 'yeni') {
  const [id, name] = args;
  if (!/^[a-z0-9-]{2,40}$/.test(id || '')) die('kimlik küçük harf, rakam ve tire olmalı: node tools/stadium.mjs yeni ornek-arena "Örnek Arena"');
  const dest = path.join(ROOT, 'stadiums', id + '.json');
  if (fs.existsSync(dest)) die(`${dest} zaten var`);
  const tpl = JSON.parse(fs.readFileSync(path.join(ROOT, 'stadiums', 'ornek.json'), 'utf8'));
  tpl.id = id; tpl.name = name || id; tpl.subtitle = { tr: '', en: '' }; tpl.seatTexts = []; tpl.categories = {}; tpl.decor = { pylons: false, boardText: 'SEAT VIEW' };
  fs.writeFileSync(dest, JSON.stringify(tpl, null, 2) + '\n');
  console.log('yazıldı:', dest, '\nŞimdi oturma planına göre tribün adlarını, blok sayılarını, sıra sayılarını ve konumu doldurun; sonra: node tools/stadium.mjs kontrol', path.relative(ROOT, dest));
} else if (cmd === 'kontrol' || cmd === 'koltuklar') {
  const file = args[0];
  const core = await loadCore(readCfg(file));
  const { CFG, STANDS, buildSeats } = core;
  const { seats, blocks } = buildSeats();
  if (cmd === 'kontrol') {
    console.log(`${CFG.name} (${CFG.id}) · ${CFG.geo.lat}, ${CFG.geo.lon} · çevre: ${CFG.surroundings === 'kadikoy' ? 'Kadıköy (OSM)' : 'sade'} · para birimi: ${CFG.currency}`);
    STANDS.forEach((st, si) => {
      const parts = [0, 1, 2].map((tier) => {
        const bl = blocks.filter((b) => b.si === si && b.tier === tier); if (!bl.length) return null;
        const n = bl.reduce((a, b) => a + b.seatEnd - b.seatStart, 0);
        return `${TIER[tier]} ${bl[0].letter}–${bl[bl.length - 1].letter} (${bl.length} blok, ${n} koltuk)`;
      }).filter(Boolean);
      console.log(`  ${st.short}  ${st.name.padEnd(18)} ${parts.join(' · ')}`);
    });
    const empty = blocks.filter((b) => b.seatEnd === b.seatStart);
    console.log(`Toplam: ${blocks.length} blok, ${seats.length} koltuk`);
    if (empty.length) console.log('Uyarı: koltuğu olmayan bloklar:', empty.map((b) => `${b.code}-${TIER[b.tier]}-${b.letter}`).join(', '));
    const known = new Set(blocks.map((b) => `${b.code}-${b.tier}-${b.letter}`));
    const bad = Object.keys(CFG.categories).filter((k) => !known.has(k));
    if (bad.length) console.log('Uyarı: categories içinde olmayan bloklar:', bad.join(', '));
    console.log('Tanım geçerli.');
  } else {
    const out = args[1] || path.join(ROOT, 'out', `${CFG.id}_koltuklar.csv`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const rows = ['koltuk_id,tribun,kat,blok,sira,koltuk_no,x_m,y_m,z_m,goz_x_m,goz_y_m,goz_z_m'];
    const q = (v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    seats.forEach((s) => {
      const b = blocks[s.block];
      rows.push([`${b.code}-${TIER[b.tier]}-${b.letter}-${pad2(s.row + 1)}-${pad2(s.num)}`, q(b.stand), TIER[b.tier], b.letter, s.row + 1, s.num,
        s.x.toFixed(3), (-s.z).toFixed(3), s.y.toFixed(3), s.ex.toFixed(3), (-s.ez).toFixed(3), s.ey.toFixed(3)].join(','));
    });
    fs.writeFileSync(out, '﻿' + rows.join('\n') + '\n');
    console.log('yazıldı:', out, seats.length, 'koltuk');
  }
} else if (cmd === 'derle') {
  const [file, outArg] = args.filter((a) => !a.startsWith('--'));
  const cfg = readCfg(file); await loadCore(cfg);   // önce denetle
  const out = outArg && !outArg.startsWith('--') ? outArg : path.join(ROOT, 'out', `${cfg.id}.html`);
  const r = spawnSync('python3', [path.join(ROOT, 'build.py'), out, '--stadium', file, ...(args.includes('--min') ? ['--min'] : [])], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(0, 8).join('\n'));
  process.exit(cmd ? 1 : 0);
}

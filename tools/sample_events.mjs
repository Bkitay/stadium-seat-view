// Analitik rapor için ÖRNEK olay verisi üretir (gerçek kullanıcı verisi değildir): data/ornek_analitik.json
//   node tools/sample_events.mjs [stadiums/chobani.json] [oturum sayısı]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] || path.join(ROOT, 'stadiums', 'chobani.json');
const N = +(process.argv[3] || 400);
globalThis.STADIUM_CONFIG = JSON.parse(fs.readFileSync(file, 'utf8'));
const { CFG, STANDS, buildSeats } = await import(path.join(ROOT, 'src', 'core.mjs'));
const { blocks } = buildSeats();
let s = 20261203; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (arr, w) => { const tot = w.reduce((a, b) => a + b, 0); let r = rnd() * tot; for (let i = 0; i < arr.length; i++) { r -= w[i]; if (r <= 0) return arr[i]; } return arr[arr.length - 1]; };
const TIER = ['ALT', 'LOCA', 'UST'];
const key = (b) => `${b.code}-${TIER[b.tier]}-${b.letter}`;
// ilgi: ortadaki bloklar ve uzun kenarlar daha çok bakılır; alım isteği fiyatla ters orantılı
const sale = blocks.filter((b) => b.cat !== 'basin');
const mid = (b) => { const same = sale.filter((x) => x.si === b.si && x.tier === b.tier); const k = same.indexOf(b), n = same.length; return n > 1 ? 1 - Math.abs(2 * k / (n - 1) - 1) : 1; };
const priceOf = (b) => { if (CFG.categoryPrices[b.cat] != null) return CFG.categoryPrices[b.cat]; const p = STANDS[b.si].price[b.tier] * (0.8 + 0.32 * mid(b)); const st = p >= 1000 ? 50 : p >= 100 ? 5 : 1; return Math.round(p / st) * st; };
sale.forEach((b) => (b.price = priceOf(b)));
const interest = sale.map((b) => (b.si % 2 === 0 ? 1.6 : 0.9) * (0.5 + mid(b)) * (b.tier === 1 ? 0.6 : 1) * (b.cat === 'vip' ? 1.4 : 1));
const buyBias = sale.map((b) => (b.tier === 2 ? 1.2 : 1) * (b.cat.startsWith('misafir') ? 0.5 : 1) * (b.si === 2 && b.tier === 0 ? 0.55 : 1) * (0.6 + 0.8 * rnd()));
const events = [];
let t = Date.parse('2026-11-01T10:00:00Z');
for (let n = 0; n < N; n++) {
  const sid = 's' + n.toString(36), lang = pick(['tr', 'en', 'it', 'es'], [70, 18, 7, 5]), device = rnd() < 0.62 ? 'touch' : 'desktop';
  t += Math.round(rnd() * 3.6e6);
  let ts = t; const ev = (type, d = {}) => { ts += 4000 + Math.round(rnd() * 30000); events.push({ type, ts, sid, stadium: CFG.id, lang, ...d }); };
  ev('open', { embed: rnd() < 0.5, device, linked: rnd() < 0.12 });
  const nb = 1 + Math.floor(rnd() * 3);
  for (let k = 0; k < nb; k++) {
    const i = pick([...sale.keys()], interest), b = sale[i];
    ev('stand', { stand: b.code }); ev('block', { block: key(b) });
    const ns = 1 + Math.floor(rnd() * 4);
    for (let j = 0; j < ns; j++) {
      const row = 1 + Math.floor(rnd() * b.rows.length), num = 1 + Math.floor(rnd() * 20);
      const id = `${key(b)}-${String(row).padStart(2, '0')}-${String(num).padStart(2, '0')}`;
      ev('seat', { seat: id, block: key(b), price: b.price, free: rnd() < 0.7 });
      if (rnd() < 0.55) ev('seat_view', { seat: id });
      if (rnd() < 0.09 * buyBias[i]) { ev('checkout', { seat: id, price: b.price }); break; }
    }
    if (rnd() < 0.08) ev('loca_view', { stand: b.code });
  }
  if (rnd() < 0.05) ev('link_copy', { seat: events[events.length - 1].seat || null });
}
const out = path.join(ROOT, 'data', 'ornek_analitik.json');
fs.writeFileSync(out, JSON.stringify({ sample: true, note: 'ÖRNEK VERİ — gerçek kullanıcı verisi değildir', stadium: CFG.id, currency: CFG.currency, events }));
console.log('yazıldı:', out, events.length, 'olay', N, 'oturum');

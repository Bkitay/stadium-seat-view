import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { OSM } from './osm_data.mjs';
import CHOBANI from '../stadiums/chobani.json' with { type: 'json' };

// ------------------------------------------------------------------
// Parametrik stadyum kasesi + çevre. Birim: metre. Y yukarı. Orijin = santra.
// Saha uzun ekseni X (gerçekte KKB–GGD, kuzeyden 25,6° sapmalı). +X = Kuzey tribünü,
// -X = Spor Toto, -Z = Fenerium (batı, yedek kulübeleri), +Z = Maraton (doğu, Bağdat Cd).
// Çevre, OSM'den gelen açıyla bu çerçeveye döndürülür.
// Kase, köşeleri yuvarlatılmış dikdörtgen bir yolun dışa doğru
// ötelenmesiyle (offset d) kurulur. Tüm katlar aynı yolu paylaşır.
// ------------------------------------------------------------------

// ---------------- stat tanımı ----------------
// Her stat tek bir JSON tanımından kurulur (stadiums/*.json). Derlemede STADIUM_CONFIG olarak gömülür;
// tanım yoksa Chobani kullanılır. Ayrıntılar: stadiums/README.md
const DEFAULT_PARAMS = {
  pitch: { L: 105, W: 68 },
  inner: { a: 61, b: 42, r: 6 },          // alt kat ön duvarının yarı-boyutları
  focal: 8,
  seatW: 0.5, aisle: 1.2, blockLen: 13,
  lower: { rows: 22, tread: 0.8, h0: 1.6, C: 0.09, maxR: 0.55 },
  band:  { walk: 1.6, logeRows: 3, logeTread: 0.9, logeRise: 0.22, boxH: 3.2, slab: 1.7 },
  upper: { rows: 27, tread: 0.76, C: 0.08, maxR: 0.66 },
  roof:  { front: 2.0, riseFront: 6.5, riseBack: 4.0, overhang: 5 },
  eye:   { back: 0.5, up: 1.2 },
};
const DEFAULT_PALETTE = ['#f2c21a', '#1d2a5e', '#2c48a6', '#151c36', '#6b7280'];
function deepMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const k of Object.keys(over || {})) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || !(k in base)) continue;   // yalnızca bilinen alanlar
    const v = over[k];
    if (v == null) continue;   // boş değer varsayılanı silmesin
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? deepMerge(base[k], v) : v;
  }
  return out;
}
// Tanımı denetler, eksikleri varsayılanla doldurur; hatada ne eksik olduğunu söyleyen bir hata atar.
export function normalizeStadium(c) {
  const err = (m) => { throw new Error('Stat tanımı: ' + m); };
  const num = (v, name, lo, hi) => { if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) err(`${name} ${lo}–${hi} arasında bir sayı olmalı`); return v; };
  const int = (v, name, lo, hi) => { if (!Number.isInteger(v) || v < lo || v > hi) err(`${name} ${lo}–${hi} arasında bir tam sayı olmalı`); return v; };
  const obj = (v, name) => { if (v != null && (typeof v !== 'object' || Array.isArray(v))) err(`${name} bir nesne olmalı`); return v || {}; };
  const arr = (v, name) => { if (v != null && !Array.isArray(v)) err(`${name} bir liste olmalı`); return v || []; };
  const letter = (v, name) => { if (v != null && !/^[A-Z]$/.test(v)) err(`${name} tek büyük harf olmalı`); return v || 'A'; };
  if (!c || typeof c !== 'object') err('boş ya da geçersiz');
  if (!/^[a-z0-9-]{2,40}$/.test(c.id || '')) err('"id" küçük harf, rakam ve tire olmalı (ör. "ornek-arena")');
  if (typeof c.name !== 'string' || !c.name.trim()) err('"name" eksik');
  if (!c.geo) err('"geo" eksik (lat, lon, tz)');
  obj(c.geo, 'geo');
  const geo = { lat: num(c.geo.lat, 'geo.lat', -90, 90), lon: num(c.geo.lon, 'geo.lon', -180, 180), tz: num(c.geo.tz, 'geo.tz', -12, 14) };
  if (!Array.isArray(c.stands) || c.stands.length !== 4) err('"stands" tam 4 tribün olmalı: [uzun kenar (-Z), kale arkası (+X), uzun kenar (+Z), kale arkası (-X)]');
  const shorts = new Set();
  const stands = c.stands.map((st, i) => {
    const w = `stands[${i}]`;
    if (!st || typeof st !== 'object' || Array.isArray(st)) err(`${w} bir nesne olmalı`);
    if (typeof st.name !== 'string' || !st.name.trim()) err(`${w}.name eksik`);
    if (!/^[A-Z]{2,4}$/.test(st.short || '')) err(`${w}.short 2–4 büyük harf olmalı`);
    if (shorts.has(st.short)) err(`${w}.short "${st.short}" iki kez kullanılmış`); shorts.add(st.short);
    const lb = int(st.lowerBlocks, `${w}.lowerBlocks`, 1, 20), ub = int(st.upperBlocks, `${w}.upperBlocks`, 1, 20);
    const lf = letter(st.lowerFirst, `${w}.lowerFirst`), uf = letter(st.upperFirst, `${w}.upperFirst`);
    if (lf.charCodeAt(0) + lb - 1 > 90 || uf.charCodeAt(0) + ub - 1 > 90) err(`${w}: blok harfleri Z'yi geçiyor`);
    if (st.colors != null && (!Array.isArray(st.colors) || st.colors.length !== 3)) err(`${w}.colors 3 renk sırası olmalı (alt, loca, üst)`);
    const colors = st.colors ? st.colors.map((k) => int(k, `${w}.colors`, 0, 15)) : [1, 1, 1];
    if (st.price != null && (!Array.isArray(st.price) || st.price.length !== 3)) err(`${w}.price 3 fiyat olmalı (alt, loca, üst)`);
    const price = st.price ? st.price.map((k) => num(k, `${w}.price`, 0, 1e7)) : [1000, 0, 800];
    return { name: st.name, short: st.short, seg: 2 * i, nb: [lb, 0, ub], first: [lf, 'A', uf], colors, price };
  });
  // ölçüler: her alanın türü ve makul aralığı denetlenir (sıfır ya da metin değerler sonsuz döngü/çökme yapmasın)
  const pIn = obj(c.params, 'params');
  for (const k of ['pitch', 'inner', 'lower', 'band', 'upper', 'roof', 'eye']) obj(pIn[k], `params.${k}`);
  const params = deepMerge(DEFAULT_PARAMS, pIn);
  const P_RANGES = { 'pitch.L': [60, 130], 'pitch.W': [40, 100], 'inner.r': [0.5, 30], focal: [0, 30], seatW: [0.4, 0.7], aisle: [0.8, 3], blockLen: [5, 40],
    'lower.tread': [0.6, 1.2], 'lower.h0': [0.3, 6], 'lower.C': [0.03, 0.15], 'lower.maxR': [0.2, 1],
    'band.walk': [0.8, 6], 'band.logeTread': [0.6, 1.5], 'band.logeRise': [0, 0.6], 'band.boxH': [2.2, 6], 'band.slab': [0.5, 4],
    'upper.tread': [0.6, 1.2], 'upper.C': [0.03, 0.15], 'upper.maxR': [0.2, 1],
    'roof.front': [-20, 40], 'roof.riseFront': [0, 30], 'roof.riseBack': [0, 30], 'roof.overhang': [0, 20], 'eye.back': [0.2, 1], 'eye.up': [0.8, 1.6] };
  for (const [k, [lo, hi]] of Object.entries(P_RANGES)) { const [a, b] = k.split('.'); num(b ? params[a][b] : params[a], `params.${k}`, lo, hi); }
  num(params.inner.a, 'params.inner.a', params.pitch.L / 2 + 2, 90); num(params.inner.b, 'params.inner.b', params.pitch.W / 2 + 2, 70);
  int(params.lower.rows, 'params.lower.rows', 3, 60); int(params.upper.rows, 'params.upper.rows', 3, 60); int(params.band.logeRows, 'params.band.logeRows', 1, 6);
  const lg = obj(c.loge, 'loge');
  const logeStands = [...new Set(arr(lg.stands, 'loge.stands').map((k) => int(k, 'loge.stands', 0, 3)))];
  const span = lg.span == null ? [0.12, 0.88] : arr(lg.span, 'loge.span');
  if (span.length !== 2 || !(span[0] >= 0 && span[1] <= 1 && span[1] - span[0] >= 0.1)) err('loge.span [başlangıç, bitiş] olmalı, 0–1 arası ve bitiş > başlangıç');
  const loge = { stands: logeStands, span, blocks: lg.blocks == null ? 7 : int(lg.blocks, 'loge.blocks', 1, 20), price: lg.price == null ? 0 : num(lg.price, 'loge.price', 0, 1e7) };
  const pal = arr(c.seatPalette, 'seatPalette').length ? c.seatPalette : DEFAULT_PALETTE;
  const palI = pal.map((h, i) => { if (typeof h !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(h)) err(`seatPalette[${i}] #rrggbb olmalı`); return parseInt(h.slice(1), 16); });
  if (palI.length < 5) err('seatPalette en az 5 renk olmalı (5. renk basın koltukları içindir)');
  stands.forEach((st, i) => st.colors.forEach((k) => { if (k >= palI.length) err(`stands[${i}].colors: ${k} numaralı renk seatPalette içinde yok`); }));
  const texts = arr(c.seatTexts, 'seatTexts').map((t, i) => {
    const w = `seatTexts[${i}]`;
    if (!t || typeof t !== 'object') err(`${w} bir nesne olmalı`);
    if (typeof t.text !== 'string' || !t.text.trim() || t.text.length > 24) err(`${w}.text 1–24 karakter olmalı`);
    const rng2 = (v, name, d) => { if (v == null) return d; if (!Array.isArray(v) || v.length !== 2 || !(v[0] >= 0 && v[1] <= 1 && v[1] > v[0])) err(`${w}.${name} [0–1 arası başlangıç, bitiş] olmalı`); return v; };
    const on = t.on == null ? 0 : int(t.on, `${w}.on`, 0, palI.length - 1), off = t.off == null ? 1 : int(t.off, `${w}.off`, 0, palI.length - 1);
    return { stand: int(t.stand, `${w}.stand`, 0, 3), tier: int(t.tier, `${w}.tier`, 0, 2), text: t.text, u: rng2(t.u, 'u', [0.1, 0.9]), v: rng2(t.v, 'v', [0.2, 0.85]), on, off };
  });
  const CATS = ['vip', 'basin', 'misafir', 'misafir-kismen'];
  const cats = {};
  for (const [k, v] of Object.entries(obj(c.categories, 'categories'))) {
    if (!/^[A-Z]{2,4}-[012]-[A-Z]$/.test(k)) err(`categories: "${k}" KOD-kat-harf biçiminde olmalı (ör. MAR-0-E)`);
    if (!CATS.includes(v)) err(`categories.${k}: "${v}" yerine ${CATS.join(' | ')} olmalı`);
    cats[k] = v;
  }
  const catPrices = {};
  for (const [k, v] of Object.entries(obj(c.categoryPrices, 'categoryPrices'))) { if (!CATS.includes(k)) err(`categoryPrices: "${k}" bilinmeyen sınıf`); catPrices[k] = num(v, `categoryPrices.${k}`, 0, 1e7); }
  let north = c.north ?? 'osm';
  if (north !== 'osm') north = (num(north, 'north (+X tribününün pusula yönü, derece)', 0, 360) - 90) * Math.PI / 180;
  const surroundings = c.surroundings === 'kadikoy' ? 'kadikoy' : 'plain';
  if (north === 'osm' && surroundings !== 'kadikoy') err('"north": "osm" yalnızca Kadıköy çevresiyle kullanılır; sayı verin');
  const decor = obj(c.decor, 'decor');
  if (decor.roofTexts != null) arr(decor.roofTexts, 'decor.roofTexts');
  for (const k of ['boardText', 'pitchText', 'fasciaText']) if (decor[k] != null && (typeof decor[k] !== 'string' || decor[k].length > 40)) err(`decor.${k} en fazla 40 karakterlik metin olmalı`);
  for (const k of ['cornerSign', 'pylonBoard']) if (decor[k] != null) obj(decor[k], `decor.${k}`);
  const start = obj(c.start, 'start');
  if (start.stand != null && !stands.some((st) => st.short === start.stand)) err(`start.stand "${start.stand}" tribünlerde yok`);
  if (start.tier != null) int(start.tier, 'start.tier', 0, 2);
  if (start.block != null && !/^[A-Z]$/.test(start.block)) err('start.block tek büyük harf olmalı');
  return {
    id: c.id, name: c.name.trim(), subtitle: c.subtitle || '', geo, north, surroundings,
    currency: /^[A-Z]{3}$/.test(c.currency || '') ? c.currency : 'EUR',
    params, stands, loge, seatPalette: palI, seatColorNames: Array.isArray(c.seatColorNames) ? c.seatColorNames.map(String) : pal.slice(),
    seatTexts: texts, categories: cats, categoryPrices: catPrices,
    tunnel: c.tunnel !== false, decor,
    start: { stand: start.stand || stands[0].short, tier: start.tier ?? 0, block: start.block || null },
    embed: { allowedOrigins: arr(obj(c.embed, 'embed').allowedOrigins, 'embed.allowedOrigins').filter((o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o)) },
    analytics: { endpoint: typeof obj(c.analytics, 'analytics').endpoint === 'string' && /^https:\/\/[^\s]+$/.test(c.analytics.endpoint) ? c.analytics.endpoint : '' },
  };
}
/* global STADIUM_CONFIG */
export const CFG = normalizeStadium(typeof STADIUM_CONFIG !== 'undefined' ? STADIUM_CONFIG : CHOBANI);
export const PARAMS = CFG.params;

export const COLORS = {
  tread: 0xb7b4ad, riser: 0x8f8d89, wall: 0xf2f2ef,
  steel: 0x4f555d, steelWhite: 0xeef0f2, membrane: 0xf7f8f9, stair: 0xf2b705,
};
export const SEAT_PALETTE = CFG.seatPalette;
export const SEAT_COLOR_NAMES = CFG.seatColorNames;

// Tribünler sırayla: uzun kenar (-Z), kale arkası (+X), uzun kenar (+Z), kale arkası (-X). Her tribün kendi
// düz kenarı ile iki yanındaki köşelerin yarılarını kapsar. Harfler sahadan bakınca soldan sağa artar.
export const STANDS = CFG.stands;
const cornerName = (a, b) => `${a}–${b} Köşe`;
export const SEGMENTS = STANDS.flatMap((st, i) => [{ name: st.name, short: st.short },
  { name: cornerName(st.name, STANDS[(i + 1) % 4].name), short: st.short[0] + STANDS[(i + 1) % 4].short[0] }]);
export const TIER_NAMES = ['Alt', 'Loca', 'Üst'];
// localar: tanımdaki tribünlerin düz kenarında [segment, başlangıç, bitiş]
export const LOGE_SPANS = CFG.loge.stands.map((si) => [STANDS[si].seg, CFG.loge.span[0], CFG.loge.span[1]]);
// köşe kolonları (ekran/pano taşıyan pilonlar): genişlik ve üst kattaki derinlik (m)
export const PYLON = { w: 9, depth: 5.2 };

// ---------------- yol geometrisi ----------------
export function pathPoint(P, d, seg, u) {
  const sx = P.inner.a - P.inner.r, sz = P.inner.b - P.inner.r;
  const a = P.inner.a + d, b = P.inner.b + d, r = P.inner.r + d;
  switch (seg) {
    case 0: return { x: -sx + 2 * sx * u, z: -b, nx: 0, nz: 1 };
    case 2: return { x: a, z: -sz + 2 * sz * u, nx: -1, nz: 0 };
    case 4: return { x: sx - 2 * sx * u, z: b, nx: 0, nz: -1 };
    case 6: return { x: -a, z: sz - 2 * sz * u, nx: 1, nz: 0 };
    default: {
      const k = (seg - 1) / 2;
      const cx = [sx, sx, -sx, -sx][k], cz = [-sz, sz, sz, -sz][k];
      const th = -Math.PI / 2 + k * Math.PI / 2 + u * Math.PI / 2;
      const c = Math.cos(th), s = Math.sin(th);
      return { x: cx + r * c, z: cz + r * s, nx: -c, nz: -s };
    }
  }
}
export function segLength(P, seg, d) {
  if (seg === 0 || seg === 4) return 2 * (P.inner.a - P.inner.r);
  if (seg === 2 || seg === 6) return 2 * (P.inner.b - P.inner.r);
  return Math.PI / 2 * Math.max(0.01, P.inner.r + d);
}
function segLens(P, d) { const L = []; for (let i = 0; i < 8; i++) L.push(segLength(P, i, d)); return L; }
export function sOf(P, d, seg, u) { const L = segLens(P, d); let s = 0; for (let i = 0; i < seg; i++) s += L[i]; return s + u * L[seg]; }
export function pathAtS(P, d, s) {
  const L = segLens(P, d), tot = L.reduce((x, y) => x + y, 0);
  s = ((s % tot) + tot) % tot; let seg = 0;
  while (seg < 7 && s > L[seg]) { s -= L[seg]; seg++; }
  return pathPoint(P, d, seg, Math.min(1, s / L[seg]));
}
function ringSamples(CN = 12) {
  const s = [];
  for (let seg = 0; seg < 8; seg++) {
    if (seg % 2 === 0) s.push([seg, 0]);
    else for (let j = 0; j < CN; j++) s.push([seg, j / CN]);
  }
  return s;
}

// ---------------- kademe profili (C-değeri) ----------------
function profile(rows, T, d0, h0, focal, C, maxR, eye) {
  const out = [];
  let d = d0, h = h0;
  for (let i = 0; i < rows; i++) {
    const D = focal + d + eye.back, N = h + eye.up;
    let R = (D + T) * (N + C) / D - N;
    R = Math.min(maxR, Math.max(0.14, R));
    out.push({ d, h, D, N, R, T });
    h += R; d += T;
  }
  for (let i = 0; i < out.length; i++) {
    if (i === 0) { out[i].c = null; continue; }
    const p = out[i - 1], q = out[i];
    out[i].c = q.N * p.D / q.D - p.N;
  }
  return out;
}

export function computeLayout(P = PARAMS) {
  const L = P.lower, U = P.upper, B = P.band;
  const lower = profile(L.rows, L.tread, 0, L.h0, P.focal, L.C, L.maxR, P.eye);
  const lastL = lower[lower.length - 1];
  const lowerEnd = lastL.d + L.tread;
  const hWalk = lastL.h + lastL.R;
  // loca önü sıraları (yürüme yolunun arkasında, üst katın altında)
  const loge = [];
  for (let i = 0; i < B.logeRows; i++) {
    const d = lowerEnd + B.walk + i * B.logeTread, h = hWalk + 0.25 + i * B.logeRise;
    loge.push({ d, h, D: P.focal + d + P.eye.back, N: h + P.eye.up, R: B.logeRise, T: B.logeTread, c: null });
  }
  for (let i = 1; i < loge.length; i++) { const p = loge[i - 1], q = loge[i]; q.c = q.N * p.D / q.D - p.N; }
  const lastG = loge[loge.length - 1];
  const boxFront = lastG.d + B.logeTread + 0.2;
  const hBoxFloor = lastG.h + B.logeRise;
  const d0U = lowerEnd + B.walk + 0.4;
  const ySoffit = hBoxFloor + B.boxH + 0.3;
  const h0U = ySoffit + B.slab;
  const upper = profile(U.rows, U.tread, d0U, h0U, P.focal, U.C, U.maxR, P.eye);
  const lastU = upper[upper.length - 1];
  const upperEnd = lastU.d + U.tread;
  const hTop = lastU.h + lastU.R;
  const roof = {
    d0: P.roof.front, y0: hTop + P.roof.riseFront,
    d1: upperEnd + P.roof.overhang, y1: hTop + P.roof.riseBack,
  };
  const facadeD = upperEnd + 1.5;
  return { lower, loge, upper, tiers: [lower, loge, upper], lowerEnd, hWalk, boxFront, hBoxFloor, ySoffit, d0U, h0U, upperEnd, hTop, roof, facadeD };
}

// ---------------- koltuklar ----------------
function makeLetterMask(text, W = 1600, H = 240, weight = 900) {
  if (typeof document === 'undefined') return () => false;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  let fs = H * 0.95; g.font = `${weight} ${fs}px "Arial Black", Arial, sans-serif`;
  const w = g.measureText(text).width; fs = Math.min(fs, fs * (W * 0.98) / w);
  g.font = `${weight} ${fs}px "Arial Black", Arial, sans-serif`;
  g.fillText(text, W / 2, H / 2 + fs * 0.05);
  const data = g.getImageData(0, 0, W, H).data;
  return (u, v) => {
    if (u < 0 || u > 1 || v < 0 || v > 1) return false;
    const x = Math.min(W - 1, Math.floor(u * W)), y = Math.min(H - 1, Math.floor((1 - v) * H));
    return data[(y * W + x) * 4] > 110;
  };
}

// ---- tribün boyunca konum (t, metre): önceki köşenin yarısı + düz kenar + sonraki köşenin yarısı
function halfCorner(P, d) { return Math.PI / 4 * Math.max(0.01, P.inner.r + d); }
export function standLen(P, si, d) { return 2 * halfCorner(P, d) + segLength(P, STANDS[si].seg, 0); }
export function standPoint(P, si, d, t) {
  const s = STANDS[si].seg, h = halfCorner(P, d), L = segLength(P, s, 0);
  let seg, u;
  if (t < h) { seg = (s + 7) % 8; u = 0.5 + 0.5 * Math.max(0, t) / h; }
  else if (t < h + L) { seg = s; u = (t - h) / L; }
  else { seg = s + 1; u = Math.min(1, 0.5 * (t - h - L) / h); }
  const p = pathPoint(P, d, seg, u); p.seg = seg; p.u = u; return p;
}
export function standT(P, si, d, seg, u) {
  const s = STANDS[si].seg, h = halfCorner(P, d), L = segLength(P, s, 0);
  if (seg === (s + 7) % 8) return (u - 0.5) * 2 * h;
  if (seg === s) return h + u * L;
  return h + L + u * 2 * h;
}

const CATEGORY = CFG.categories;   // blok sınıfları: 'KOD-kat-harf' → vip | basin | misafir | misafir-kismen
export const CATEGORY_LABEL = { vip: 'VIP', basin: 'Basın', misafir: 'Misafir', 'misafir-kismen': 'Kısmen misafir' };

function seatColor(si, tier, row, rows, p, masks) {
  const v = rows > 1 ? row / (rows - 1) : 0;
  for (const m of masks) {   // koltuklarla yazılmış yazılar (yalnızca tribünün düz kenarında)
    if (m.stand !== si || m.tier !== tier || p.seg !== STANDS[si].seg) continue;
    return m.fn((p.u - m.u[0]) / (m.u[1] - m.u[0]), (v - m.v[0]) / (m.v[1] - m.v[0])) ? m.on : m.off;
  }
  return STANDS[si].colors[tier];
}

export function buildSeats(P = PARAMS, layout = computeLayout(P)) {
  const masks = CFG.seatTexts.map((t) => ({ ...t, fn: makeLetterMask(t.text) }));
  const blocks = [], seats = [], aisles = [], vomitories = [], press = [];
  layout.tiers.forEach((rows, tier) => {
    const dRef = rows[Math.floor(rows.length / 2)].d + 0.4;
    STANDS.forEach((st, si) => {
      if (tier === 1 && !CFG.loge.stands.includes(si)) return;        // loca yalnızca tanımdaki tribünlerde
      const nb = tier === 1 ? CFG.loge.blocks : st.nb[tier], Lref = standLen(P, si, dRef);
      let tA = 0, tB = Lref;
      if (tier === 1) { const h = halfCorner(P, dRef), L = segLength(P, st.seg, 0); tA = h + CFG.loge.span[0] * L; tB = h + CFG.loge.span[1] * L; }
      const bounds = [];
      for (let j = 0; j <= nb; j++) { const p = standPoint(P, si, dRef, tA + (tB - tA) * j / nb); bounds.push([p.seg, p.u]); }
      for (let k = 0; k < nb; k++) {
        const letter = String.fromCharCode(st.first[tier].charCodeAt(0) + k);
        const cat = CATEGORY[`${st.short}-${tier}-${letter}`] || '';
        const blk = { id: blocks.length, si, tier, letter, B0: bounds[k], B1: bounds[k + 1], stand: st.name, code: st.short, cat, rows: [], seatStart: seats.length };
        aisles.push({ tier, seg: bounds[k][0], u: bounds[k][1] });
        const vom = tier === 2;
        if (vom) vomitories.push({ seg: bounds[k][0], u: bounds[k][1] });
        const isPress = cat === 'basin', pressFrom = Math.floor(rows.length * 0.5);
        rows.forEach((rw, ri) => {
          const dSeat = rw.d + 0.40;
          const t0 = standT(P, si, dSeat, ...blk.B0), t1 = standT(P, si, dSeat, ...blk.B1);
          const blen = t1 - t0;
          const n = Math.floor((blen - P.aisle) / P.seatW);
          const pad = (blen - n * P.seatW) / 2;
          const rowStart = seats.length;
          let num = 0;
          if (isPress && ri >= pressFrom) press.push({ si, d: rw.d, h: rw.h, t0: t0 + pad, t1: t1 - pad });
          for (let s = 0; s < n; s++) {
            const t = t0 + pad + (s + 0.5) * P.seatW;
            if (vom && ri < 3 && t - t0 < P.aisle / 2 + 2.6) continue;           // vomitori ağzı
            const p = standPoint(P, si, dSeat, t);
            if (CFG.tunnel && si === 0 && tier === 0 && ri < 2 && Math.abs(p.x) < 1.9) continue;  // oyuncu tüneli ağzı
            if (CFG.decor.pylons && tier === 2 && p.seg % 2 === 1 && rw.d < layout.d0U - 0.8 + PYLON.depth &&
                Math.abs(p.u - 0.5) * Math.PI / 2 * (P.inner.r + dSeat) < PYLON.w / 2 + 0.3) continue;  // köşe kolonu
            let color = seatColor(si, tier, ri, rows.length, p, masks);
            if (isPress && ri >= pressFrom) color = 4;
            seats.push({
              x: p.x, y: rw.h, z: p.z, yaw: Math.atan2(p.nx, p.nz),
              ex: p.x - p.nx * 0.1, ey: rw.h + P.eye.up, ez: p.z - p.nz * 0.1,
              block: blk.id, row: ri, num: ++num, color,
            });
          }
          blk.rows.push({ start: rowStart, count: seats.length - rowStart });
        });
        blk.seatEnd = seats.length;
        blocks.push(blk);
      }
    });
  });
  return { blocks, seats, aisles, vomitories, press };
}

// ---------------- yardımcılar ----------------
function stripBuilder() {
  const pos = [];
  return {
    pos,
    quad(a, b, c, d) { pos.push(...a, ...b, ...c, ...a, ...c, ...d); },
    geometry() {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      return g;
    },
  };
}
function ring(P, sb, samples, d1, y1, d2, y2) {
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i], s1 = samples[(i + 1) % n];
    const a0 = pathPoint(P, d1, s0[0], s0[1]), a1 = pathPoint(P, d1, s1[0], s1[1]);
    const b0 = pathPoint(P, d2, s0[0], s0[1]), b1 = pathPoint(P, d2, s1[0], s1[1]);
    sb.quad([a0.x, y1, a0.z], [b0.x, y2, b0.z], [b1.x, y2, b1.z], [a1.x, y1, a1.z]);
  }
}
function ringUV(P, samples, d1, y1, d2, y2, repeatM) {
  const pos = [], uv = [];
  const n = samples.length;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const s0 = samples[i], s1 = samples[(i + 1) % n];
    const a0 = pathPoint(P, d1, s0[0], s0[1]), a1 = pathPoint(P, d1, s1[0], s1[1]);
    const b0 = pathPoint(P, d2, s0[0], s0[1]), b1 = pathPoint(P, d2, s1[0], s1[1]);
    const len = Math.hypot(a1.x - a0.x, a1.z - a0.z);
    const u0 = acc / repeatM, u1 = (acc + len) / repeatM; acc += len;
    pos.push(a0.x, y1, a0.z, b0.x, y2, b0.z, b1.x, y2, b1.z, a0.x, y1, a0.z, b1.x, y2, b1.z, a1.x, y1, a1.z);
    uv.push(u0, 0, u0, 1, u1, 1, u0, 0, u1, 1, u1, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}
const _unitBox = new THREE.BoxGeometry(1, 1, 1);
function memberGeo(p, q, t, tz = t) {
  const a = new THREE.Vector3(...p), b = new THREE.Vector3(...q);
  const len = a.distanceTo(b); if (len < 1e-3) return null;
  const dir = b.clone().sub(a).normalize();
  const m = new THREE.Matrix4();
  const up = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const xA = new THREE.Vector3().crossVectors(up, dir).normalize();
  const yA = new THREE.Vector3().crossVectors(dir, xA).normalize();
  m.makeBasis(xA.multiplyScalar(t), yA.multiplyScalar(tz), dir.multiplyScalar(len));
  m.setPosition(a.add(b).multiplyScalar(0.5));
  const g = _unitBox.clone(); g.deleteAttribute('uv'); g.applyMatrix4(m); return g;
}
function canvasTex(w, h, draw, repeat = false) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (repeat) t.wrapS = THREE.RepeatWrapping;
  return t;
}

// ---------------- dokular ----------------
function pitchTexture(P) {
  const ppm = 20, A = P.inner.a, Bz = P.inner.b;
  const W = Math.round(2 * A * ppm), H = Math.round(2 * Bz * ppm);
  return canvasTex(W, H, (g) => {
    const X = (x) => (x + A) * ppm, Z = (z) => (z + Bz) * ppm;
    g.fillStyle = '#2f7d3a'; g.fillRect(0, 0, W, H);
    const L = P.pitch.L, sw = L / 18;
    for (let i = -3; i < 22; i++) { g.fillStyle = i % 2 ? '#3a8a3f' : '#2f7a36'; g.fillRect(X(-L / 2 + i * sw), 0, sw * ppm + 1, H); }
    for (let i = 0; i < 26000; i++) { g.fillStyle = `rgba(${Math.random() < .5 ? '255,255,255' : '0,0,0'},0.03)`; g.fillRect(Math.random() * W, Math.random() * H, 2, 2); }
    return;   // çizgiler artık geometri (pitchLines)
    g.strokeStyle = 'rgba(250,250,245,0.95)'; g.lineWidth = 0.12 * ppm;
    const line = (pts) => { g.beginPath(); pts.forEach(([x, z], i) => i ? g.lineTo(X(x), Z(z)) : g.moveTo(X(x), Z(z))); g.stroke(); };
    const hl = L / 2, hw = P.pitch.W / 2;
    line([[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw], [-hl, -hw]]);
    line([[0, -hw], [0, hw]]);
    g.beginPath(); g.arc(X(0), Z(0), 9.15 * ppm, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(250,250,245,0.95)';
    const spot = (x, z) => { g.beginPath(); g.arc(X(x), Z(z), 0.2 * ppm, 0, Math.PI * 2); g.fill(); };
    spot(0, 0);
    [-1, 1].forEach((s) => {
      const gx = s * hl;
      line([[gx, -20.16], [gx - s * 16.5, -20.16], [gx - s * 16.5, 20.16], [gx, 20.16]]);
      line([[gx, -9.16], [gx - s * 5.5, -9.16], [gx - s * 5.5, 9.16], [gx, 9.16]]);
      const px = gx - s * 11; spot(px, 0);
      const ang = Math.acos(5.5 / 9.15);
      g.beginPath();
      if (s > 0) g.arc(X(px), Z(0), 9.15 * ppm, Math.PI - ang, Math.PI + ang); else g.arc(X(px), Z(0), 9.15 * ppm, -ang, ang);
      g.stroke();
      [-1, 1].forEach((t) => {
        g.beginPath();
        const st = s > 0 ? (t > 0 ? Math.PI : Math.PI / 2) : (t > 0 ? -Math.PI / 2 : 0);
        g.arc(X(gx), Z(t * hw), 1 * ppm, st, st + Math.PI / 2); g.stroke();
      });
    });
    // teknik alan (Fenerium önü, iki kulübe): kesikli çizgi, yan çizgiye 1 m
    g.setLineDash([0.5 * ppm, 0.5 * ppm]); g.lineWidth = 0.1 * ppm;
    [-1, 1].forEach((s) => {
      const xa = s * 2.6, xb = s * 14.2, zf = -hw - 1, zb = -hw - 4.6;
      line([[xa, zb], [xa, zf], [xb, zf], [xb, zb]]);
    });
    g.setLineDash([]);
  });
}
function boardTexture() {
  return canvasTex(2048, 64, (g) => {
    g.fillStyle = '#f7f7f5'; g.fillRect(0, 0, 2048, 64);
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i % 2 ? '#1d2a5e' : '#d6202a';
      g.font = '800 34px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(CFG.decor.boardText || 'SEAT VIEW', i * 512 + 256, 34, 480);
      g.fillRect(i * 512 + 2, 4, 2, 56);
    }
  }, true);
}
function boxTexture() {   // loca cephesi: altta şerit pano, üstte camlı localar
  return canvasTex(512, 128, (g) => {
    g.fillStyle = '#1b2129'; g.fillRect(0, 0, 512, 128);
    for (let i = 0; i < 4; i++) {
      const gr = g.createLinearGradient(0, 0, 0, 92); gr.addColorStop(0, '#647384'); gr.addColorStop(1, '#2c3642');
      g.fillStyle = gr; g.fillRect(i * 128 + 4, 6, 120, 86);
      g.fillStyle = 'rgba(255,226,170,0.22)'; g.fillRect(i * 128 + 16, 52, 96, 36);
      g.fillStyle = '#9aa3ad'; g.fillRect(i * 128 + 62, 6, 3, 86);
    }
    g.fillStyle = '#f4f6f8'; g.fillRect(0, 96, 512, 32);
    g.fillStyle = '#2350e6'; for (let i = 0; i < 4; i++) g.fillRect(i * 128 + 18, 104, 92, 16);
  }, true);
}
function endBandTexture() {   // kale arkalarında katlar arası bant: küçük pencereler + şerit pano
  return canvasTex(512, 128, (g) => {
    g.fillStyle = '#8f8d89'; g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#f2f3f5'; g.fillRect(0, 0, 512, 26);
    g.fillStyle = '#1d2a5e'; for (let i = 0; i < 4; i++) g.fillRect(i * 128 + 20, 6, 88, 14);
    g.fillStyle = '#2b323b'; for (let i = 0; i < 2; i++) g.fillRect(i * 256 + 108, 52, 40, 34);
    g.fillStyle = '#6d6b67'; g.fillRect(0, 110, 512, 18);
  }, true);
}
function endPanelTexture() {  // kale arkası üst kat arkasındaki büyük pano sırası (markasız)
  return canvasTex(1024, 128, (g) => {
    g.fillStyle = '#e9ecef'; g.fillRect(0, 0, 1024, 128);
    const cols = ['#1d2a5e', '#c8202a', '#2350e6', '#1d2a5e', '#f2c21a', '#1d2a5e', '#2b2f36', '#2350e6'];
    for (let i = 0; i < 8; i++) { g.fillStyle = '#c9ced4'; g.fillRect(i * 128, 0, 3, 128); g.fillStyle = cols[i]; g.beginPath(); g.arc(i * 128 + 64, 64, 34, 0, Math.PI * 2); g.fill(); }
  }, true);
}
function fasciaTexture() {   // üst kat alnı: lacivert şerit pano + mavi LED bant
  return canvasTex(1024, 128, (g) => {
    g.fillStyle = '#121a33'; g.fillRect(0, 0, 1024, 128);
    g.fillStyle = '#2350e6'; g.fillRect(0, 0, 1024, 46);
    g.fillStyle = '#5b82ff'; g.fillRect(0, 40, 1024, 4);
    g.fillStyle = '#1b2650'; g.fillRect(0, 64, 1024, 40);
    g.fillStyle = 'rgba(242,194,26,.85)'; g.font = '700 22px Arial, sans-serif'; g.textBaseline = 'middle';
    if (CFG.decor.fasciaText) for (let i = 0; i < 4; i++) g.fillText(CFG.decor.fasciaText, i * 256 + 30, 85, 220);
  }, true);
}
function facadeTexture() {
  return canvasTex(512, 512, (g) => {
    g.fillStyle = '#4a5463'; g.fillRect(0, 0, 512, 512);
    for (let f = 0; f < 8; f++) {
      const y = f * 64;
      g.fillStyle = '#d9dcdf'; g.fillRect(0, y, 512, 9);
      const gr = g.createLinearGradient(0, y + 9, 0, y + 64); gr.addColorStop(0, '#6f8090'); gr.addColorStop(1, '#3a4553');
      g.fillStyle = gr; g.fillRect(0, y + 9, 512, 55);
      g.fillStyle = 'rgba(30,36,44,.8)';
      for (let x = 0; x < 512; x += 64) g.fillRect(x, y + 9, 3, 55);
    }
  }, true);
}
function scoreboardTexture() {
  return canvasTex(512, 256, (g) => {
    g.fillStyle = '#05070c'; g.fillRect(0, 0, 512, 256);
    g.fillStyle = '#1d2a5e'; g.fillRect(0, 0, 512, 56);
    g.fillStyle = '#f2c21a'; g.font = '700 30px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('EV SAHİBİ   –   KONUK', 256, 29);
    g.fillStyle = '#ffffff'; g.font = '800 120px Arial, sans-serif'; g.fillText('0 – 0', 256, 150);
    g.fillStyle = '#9fb3ff'; g.font = '600 30px Arial, sans-serif'; g.fillText("00:00", 256, 228);
  });
}
function roofTextTexture(text) {
  return canvasTex(2048, 256, (g, W, H) => {
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#23262b'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const letters = [...text]; let fs = 210;
    g.font = `700 ${fs}px "Arial Narrow", Arial, sans-serif`;
    const gap = W * 0.92 / letters.length;
    letters.forEach((ch, i) => g.fillText(ch, W * 0.04 + gap * (i + 0.5), H / 2 + 8));
  });
}

// ---- saha çizgileri: geometri olarak (FIFA Oyun Kuralları, Kural 1). Çizgi genişliği 12 cm,
// çizgiler sınırladıkları alanın içindedir (dış kenar ölçü çizgisinde).
export function pitchLines(P, opts = {}) {
  const w = 0.12, hw = w / 2, y = 0.015;
  const L = P.pitch.L / 2, W = P.pitch.W / 2;
  const pos = [];
  const quad = (a, b, c, d) => pos.push(a[0], y, a[1], b[0], y, b[1], c[0], y, c[1], a[0], y, a[1], c[0], y, c[1], d[0], y, d[1]);
  const seg = (x0, z0, x1, z1, ww = w) => { const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz) || 1, nx = -dz / l * ww / 2, nz = dx / l * ww / 2; quad([x0 + nx, z0 + nz], [x1 + nx, z1 + nz], [x1 - nx, z1 - nz], [x0 - nx, z0 - nz]); };
  const arc = (cx, cz, r, a0, a1, n = 48) => { for (let i = 0; i < n; i++) { const t0 = a0 + (a1 - a0) * i / n, t1 = a0 + (a1 - a0) * (i + 1) / n; const ro = r, ri = r - w; quad([cx + Math.cos(t0) * ri, cz + Math.sin(t0) * ri], [cx + Math.cos(t0) * ro, cz + Math.sin(t0) * ro], [cx + Math.cos(t1) * ro, cz + Math.sin(t1) * ro], [cx + Math.cos(t1) * ri, cz + Math.sin(t1) * ri]); } };
  const disc = (cx, cz, r, n = 20) => { for (let i = 0; i < n; i++) { const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2; pos.push(cx, y, cz, cx + Math.cos(a1) * r, y, cz + Math.sin(a1) * r, cx + Math.cos(a0) * r, y, cz + Math.sin(a0) * r); } };
  // dış sınır (yan çizgiler + kale çizgileri)
  seg(-L, -W + hw, L, -W + hw); seg(-L, W - hw, L, W - hw);
  seg(-L + hw, -W, -L + hw, W); seg(L - hw, -W, L - hw, W);
  // orta çizgi, orta yuvarlak, santra noktası
  seg(0, -W + w, 0, W - w);
  arc(0, 0, 9.15, 0, Math.PI * 2, 96); disc(0, 0, 0.11);
  [-1, 1].forEach((s) => {
    const gx = s * L, inX = -s;            // sahanın içine doğru
    const box = (depth, half) => {
      const xi = gx + inX * depth;
      seg(gx + inX * w, -half + hw, xi + s * hw * 0, -half + hw);
      seg(gx + inX * w, half - hw, xi, half - hw);
      seg(xi - inX * hw, -half, xi - inX * hw, half);
    };
    box(16.5, 20.16); box(5.5, 9.16);
    const px = gx + inX * 11; disc(px, 0, 0.11);
    // ceza yayı: noktadan 9,15 m, ceza alanı dışında kalan kısım
    const ang = Math.acos((16.5 - 11) / 9.15);
    if (s > 0) arc(px, 0, 9.15, Math.PI - ang, Math.PI + ang, 32); else arc(px, 0, 9.15, -ang, ang, 32);
    // korner yayları (1 m)
    [-1, 1].forEach((t) => {
      const cz = t * W, st = s > 0 ? (t > 0 ? Math.PI : Math.PI / 2) : (t > 0 ? -Math.PI / 2 : 0);
      arc(gx, cz, 1.0, st, st + Math.PI / 2, 12);
      // isteğe bağlı 9,15 m işaretleri (saha dışında, korner yayından 9,15 m)
      const zm = t * (W - 10.15); seg(gx + s * 0.05, zm, gx + s * 0.55, zm);
      const xm = s * (L - 10.15); seg(xm, cz + t * 0.05, xm, cz + t * 0.55);
    });
  });
  // teknik alan (Fenerium önü, iki kulübe): kesikli, yan çizgiye 1 m kalana kadar
  const dashed = (x0, z0, x1, z1, on = 0.5, off = 0.5) => { const l = Math.hypot(x1 - x0, z1 - z0), dx = (x1 - x0) / l, dz = (z1 - z0) / l; for (let t = 0; t < l; t += on + off) { const e = Math.min(l, t + on); seg(x0 + dx * t, z0 + dz * t, x0 + dx * e, z0 + dz * e, 0.1); } };
  [-1, 1].forEach((s) => {
    const xa = s * 2.6, xb = s * 14.2, zf = -W - 1, zb = -W - 4.6;
    dashed(xa, zb, xa, zf); dashed(xa, zf, xb, zf); dashed(xb, zf, xb, zb);
  });
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
  const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0xf4f6f2, emissive: 0x2a2a2a, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.name = 'Saha_Cizgileri'; m.receiveShadow = true;
  return m;
}
function runoffText(text) {   // kenar boşluğuna boyanmış yazı (saha fotoğraflarındaki gibi)
  const tex = canvasTex(1024, 192, (g, W, H) => {
    g.clearRect(0, 0, W, H); g.fillStyle = 'rgba(255,255,255,0.92)';
    g.font = 'italic 700 120px Georgia, "Times New Roman", serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, W / 2, H / 2 + 6);
  });
  const geo = new THREE.PlaneGeometry(13, 2.4); geo.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.name = 'Kenar_Yazisi'; return m;
}

// ---------------- koltuk geometrileri ----------------
export function seatGeometryHigh() {
  const pan = new THREE.BoxGeometry(0.44, 0.07, 0.40); pan.translate(0, 0.43, 0.04);
  const back = new THREE.BoxGeometry(0.44, 0.40, 0.05); back.rotateX(-0.18); back.translate(0, 0.70, -0.17);
  return mergeGeometries([pan, back]);
}
export function seatGeometryLow() {
  const pan = new THREE.PlaneGeometry(0.44, 0.40); pan.rotateX(-Math.PI / 2); pan.translate(0, 0.46, 0.04);
  const back = new THREE.PlaneGeometry(0.44, 0.42); back.rotateX(-0.18); back.translate(0, 0.70, -0.17);
  const g = mergeGeometries([pan, back]); g.deleteAttribute('uv'); return g;
}

// ---------------- stadyum yapısı ----------------
export function buildStructure(P, layout, seatData) {
  const S = ringSamples();
  const group = new THREE.Group(); group.name = 'Stadyum';
  const DS = THREE.DoubleSide;
  const mats = {
    tread: new THREE.MeshLambertMaterial({ color: COLORS.tread, side: DS }),
    riser: new THREE.MeshLambertMaterial({ color: COLORS.riser, side: DS }),
    wall: new THREE.MeshLambertMaterial({ color: COLORS.wall, side: DS }),
    stair: new THREE.MeshLambertMaterial({ color: COLORS.stair, side: DS }),
    steel: new THREE.MeshLambertMaterial({ color: COLORS.steel }),
    steelWhite: new THREE.MeshLambertMaterial({ color: COLORS.steelWhite }),
    roof: new THREE.MeshLambertMaterial({ color: COLORS.membrane, emissive: 0x9a9da2, side: DS, transparent: true, opacity: 1 }),
    rail: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: DS, depthWrite: false }),
    lamp: new THREE.MeshBasicMaterial({ color: 0x9ea6b0 }),
  };
  const add = (geo, mat, name, opts = {}) => {
    const m = new THREE.Mesh(geo, mat); m.name = name;
    m.receiveShadow = opts.receive !== false; m.castShadow = !!opts.cast;
    group.add(m); return m;
  };

  // basamak + rıht
  const span = (sb, d1, y1, d2, y2) => LOGE_SPANS.forEach(([seg, u0, u1]) => {
    const a0 = pathPoint(P, d1, seg, u0), a1 = pathPoint(P, d1, seg, u1), b0 = pathPoint(P, d2, seg, u0), b1 = pathPoint(P, d2, seg, u1);
    sb.quad([a0.x, y1, a0.z], [b0.x, y2, b0.z], [b1.x, y2, b1.z], [a1.x, y1, a1.z]);
  });
  [['Alt', layout.lower], ['Loca', layout.loge], ['Ust', layout.upper]].forEach(([name, rows]) => {
    const tr = stripBuilder(), rs = stripBuilder();
    const rf = name === 'Loca' ? (sb, ...a) => span(sb, ...a) : (sb, ...a) => ring(P, sb, S, ...a);
    rows.forEach((rw, i) => {
      rf(tr, rw.d, rw.h, rw.d + rw.T, rw.h);
      const nextH = i < rows.length - 1 ? rows[i + 1].h : rw.h + rw.R;
      rf(rs, rw.d + rw.T, rw.h, rw.d + rw.T, nextH);
    });
    add(tr.geometry(), mats.tread, `Tribun_${name}_Basamak`);
    add(rs.geometry(), mats.riser, `Tribun_${name}_Riht`);
  });

  // sarı merdivenler
  const st = stripBuilder();
  const stairHalf = 0.55;
  seatData.aisles.forEach((a) => {
    const rows = layout.tiers[a.tier];
    rows.forEach((rw, i) => {
      const nextH = i < rows.length - 1 ? rows[i + 1].h : rw.h + rw.R;
      const yT = rw.h + 0.012;
      const pts = (d) => { const s = sOf(P, d, a.seg, a.u); return [pathAtS(P, d, s - stairHalf), pathAtS(P, d, s + stairHalf)]; };
      const [f0, f1] = pts(rw.d), [b0, b1] = pts(rw.d + rw.T);
      st.quad([f0.x, yT, f0.z], [b0.x, yT, b0.z], [b1.x, yT, b1.z], [f1.x, yT, f1.z]);
      const [r0, r1] = [b0, b1].map((p) => ({ x: p.x - p.nx * 0.012, z: p.z - p.nz * 0.012 }));
      if (nextH > rw.h + 0.01) st.quad([r0.x, rw.h, r0.z], [r0.x, nextH, r0.z], [r1.x, nextH, r1.z], [r1.x, rw.h, r1.z]);
    });
  });
  add(st.geometry(), mats.stair, 'Merdivenler');

  // vomitoriler (üst katta tribün içi giriş ağızları): koyu eğimli taban + sarı yan duvarlar
  const vomFloor = stripBuilder(), vomWalls = [];
  seatData.vomitories.forEach((v) => {
    const rows = layout.upper; const r0 = rows[0], r3 = rows[3];
    const s0 = sOf(P, r0.d, v.seg, v.u) + P.aisle / 2 + 0.05, s1 = s0 + 2.4;
    const fL = pathAtS(P, r0.d, s0), fR = pathAtS(P, r0.d, s1), bL = pathAtS(P, r3.d, s0), bR = pathAtS(P, r3.d, s1);
    const yF = r0.h - 0.9, yB = r3.h + 0.02;
    vomFloor.quad([fL.x, yF, fL.z], [bL.x, yB, bL.z], [bR.x, yB, bR.z], [fR.x, yF, fR.z]);
    vomWalls.push(memberGeo([fL.x, r0.h + 0.3, fL.z], [bL.x, r3.h + 0.3, bL.z], 0.18, 0.6));
    vomWalls.push(memberGeo([fR.x, r0.h + 0.3, fR.z], [bR.x, r3.h + 0.3, bR.z], 0.18, 0.6));
    vomWalls.push(memberGeo([bL.x, r3.h + 0.25, bL.z], [bR.x, r3.h + 0.25, bR.z], 0.18, 0.5));
  });
  if (vomWalls.length) {
    add(vomFloor.geometry(), new THREE.MeshLambertMaterial({ color: 0x1e2229, side: DS }), 'Vomitori');
    add(mergeGeometries(vomWalls.filter(Boolean)), mats.stair, 'Vomitori_Duvar');
  }

  const L0 = layout.lower[0], U0 = layout.upper[0];
  const misc = stripBuilder();
  ring(P, misc, S, layout.lowerEnd, layout.hWalk, layout.boxFront, layout.hWalk);              // yürüme yolu (tam çevre)
  span(misc, layout.loge[0].d, layout.hWalk, layout.loge[0].d, layout.loge[0].h);              // loca önü ilk rıht
  ring(P, misc, S, layout.boxFront, layout.hWalk, layout.boxFront, layout.ySoffit);            // arka duvar (kale arkalarında düz)
  LOGE_SPANS.forEach(([seg, u0, u1]) => [u0, u1].forEach((u) => {                              // loca alanının yan duvarları
    const a = pathPoint(P, layout.loge[0].d, seg, u), b = pathPoint(P, layout.boxFront, seg, u);
    misc.quad([a.x, layout.hWalk, a.z], [b.x, layout.hWalk, b.z], [b.x, layout.hBoxFloor + 1.1, b.z], [a.x, layout.hWalk + 1.1, a.z]);
  }));
  ring(P, misc, S, layout.boxFront, layout.ySoffit, layout.d0U, layout.ySoffit);               // saçak altı
  ring(P, misc, S, layout.upperEnd, layout.hTop, layout.upperEnd, layout.roof.y1 - 2);          // üst arka duvar
  ring(P, misc, S, layout.upperEnd, layout.hTop, layout.facadeD, layout.hTop);
  add(misc.geometry(), mats.riser, 'Duvarlar');
  const wall = stripBuilder();
  ring(P, wall, S, 0, 0, 0, L0.h + 0.1);                                                         // ön duvar
  add(wall.geometry(), mats.wall, 'On_Duvar');
  add(ringUV(P, S, -0.05, L0.h + 0.1, -0.05, L0.h + 1.1, 4), mats.rail, 'Korkuluk', { receive: false });
  add(ringUV(P, S, layout.d0U - 0.02, U0.h - 0.05, layout.d0U - 0.02, U0.h + 0.85, 4), mats.rail, 'Ust_Korkuluk', { receive: false });

  // loca camları ve üst kat alnı (LED bandı)
  {
    const pos = [], uv = [];
    LOGE_SPANS.forEach(([seg, u0, u1]) => {
      const d = layout.boxFront - 0.03, y0 = layout.hBoxFloor, y1 = y0 + P.band.boxH;
      const a = pathPoint(P, d, seg, u0), b = pathPoint(P, d, seg, u1), L = Math.hypot(b.x - a.x, b.z - a.z) / 4.2;
      pos.push(a.x, y0, a.z, b.x, y0, b.z, b.x, y1, b.z, a.x, y0, a.z, b.x, y1, b.z, a.x, y1, a.z);
      uv.push(0, 0, L, 0, L, 1, 0, 0, L, 1, 0, 1);
    });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals();
    add(g, new THREE.MeshLambertMaterial({ map: boxTexture(), side: DS }), 'Localar');
  }
  const fascia = add(ringUV(P, S, layout.d0U, layout.ySoffit, layout.d0U, U0.h + 0.02, 30),
    new THREE.MeshBasicMaterial({ map: fasciaTexture(), side: DS }), 'LED_Bant', { receive: false });

  // kale arkaları: katlar arası bant ve üst kat arkasındaki pano sırası
  {
    const quadUV = (seg, u0, u1, d, y0, y1, rep) => { const a = pathPoint(P, d, seg, u0), b = pathPoint(P, d, seg, u1), L = Math.hypot(b.x - a.x, b.z - a.z) / rep; return { pos: [a.x, y0, a.z, b.x, y0, b.z, b.x, y1, b.z, a.x, y0, a.z, b.x, y1, b.z, a.x, y1, a.z], uv: [0, 0, L, 0, L, 1, 0, 0, L, 1, 0, 1] }; };
    const mk = (parts, tex, name) => { const pos = [], uv = []; parts.forEach((p) => { pos.push(...p.pos); uv.push(...p.uv); }); const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals(); add(g, new THREE.MeshLambertMaterial({ map: tex, side: DS }), name); };
    mk([2, 6].map((s) => quadUV(s, 0, 1, layout.boxFront - 0.03, layout.hWalk, layout.ySoffit, 12)), endBandTexture(), 'Kale_Arkasi_Bant');
    mk([2, 6].map((s) => quadUV(s, 0.04, 0.96, layout.upperEnd - 0.05, layout.hTop, layout.hTop + 3.6, 28)), endPanelTexture(), 'Kale_Arkasi_Panolar');
  }

  // dış cephe
  // ---- dış cephe (2026 hava fotoğrafları): podyum + uzun kenarlarda bantlı cephe,
  // kale arkaları ve köşelerde açık galeriler + eğik dikmeler, köşelerde çekirdek kuleler ----
  {
    const F = layout.facadeD, yR = layout.roof.y1 - 1.5, yP = 9.0, PD = 3.0;
    const segsOf = (list) => S.filter((s) => list.includes(s[0]));
    // seçili segmentler boyunca uv'li bant (köşelerde örnekleri takip eder)
    const band = (segs, d, y0, y1, repeatM) => {
      const pos = [], uv = []; let acc = 0;
      S.forEach((s0, i) => {
        if (!segs.includes(s0[0])) return;
        const s1 = S[(i + 1) % S.length];
        const a = pathPoint(P, d, s0[0], s0[1]), b = pathPoint(P, d, s1[0], s1[1]);
        const len = Math.hypot(b.x - a.x, b.z - a.z), u0 = acc / repeatM, u1 = (acc + len) / repeatM; acc += len;
        pos.push(a.x, y0, a.z, b.x, y0, b.z, b.x, y1, b.z, a.x, y0, a.z, b.x, y1, b.z, a.x, y1, a.z);
        uv.push(u0, 0, u1, 0, u1, 1, u0, 0, u1, 1, u0, 1);
      });
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.computeVertexNormals(); return g;
    };
    const tm = (draw, w = 512, h = 512) => new THREE.MeshLambertMaterial({ map: canvasTex(w, h, draw, true), side: DS });
    const ALL = [0, 1, 2, 3, 4, 5, 6, 7], LONG = [0, 4], ENDS = [1, 2, 3, 5, 6, 7];

    // podyum (zemin + 1. kat): açık gri, vitrin ve kapılar
    add(band(ALL, F + PD, 0, yP, 16), tm((g, W, H) => {
      g.fillStyle = '#c9cbcd'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#e4e5e6'; g.fillRect(0, 0, W, 46); g.fillRect(0, H * 0.5 - 14, W, 22);
      for (let i = 0; i < 4; i++) { g.fillStyle = '#39424c'; g.fillRect(i * 128 + 14, 70, 100, 150); g.fillStyle = 'rgba(160,190,215,.35)'; g.fillRect(i * 128 + 18, 74, 44, 142); }
      for (let i = 0; i < 4; i++) { g.fillStyle = '#2d343c'; g.fillRect(i * 128 + 10, 300, 108, 212); g.fillStyle = 'rgba(255,236,200,.18)'; g.fillRect(i * 128 + 16, 320, 96, 150); g.fillStyle = '#9da3a9'; g.fillRect(i * 128 + 62, 300, 4, 212); }
    }), 'Cephe_Podyum');
    const roofP = stripBuilder(); ring(P, roofP, S, F, yP, F + PD, yP); ring(P, roofP, S, F + PD, yP, F + PD, yP + 1.1);
    add(roofP.geometry(), new THREE.MeshLambertMaterial({ color: 0xdcdedf, side: DS }), 'Cephe_Podyum_Teras');

    // uzun kenarlar: yatay döşeme bantları, pencereler, lacivert LED reklam bandı, üstte beyaz panolar
    add(band(LONG, F, yP, yR, 24), tm((g, W, H) => {
      const Y = (m) => H - (m / (yR - yP)) * H;  // metre -> piksel (alttan)
      g.fillStyle = '#bfc2c5'; g.fillRect(0, 0, W, H);
      const span = yR - yP;
      // pencereli ofis katları (alt)
      g.fillStyle = '#e6e7e8'; g.fillRect(0, Y(0.8), W, Y(0) - Y(0.8)); g.fillRect(0, Y(6), W, Y(5.2) - Y(6));
      for (let i = 0; i < 8; i++) { g.fillStyle = '#323a44'; g.fillRect(i * 64 + 12, Y(4.6), 40, Y(1.6) - Y(4.6)); }
      // LED bandı
      g.fillStyle = '#16204a'; g.fillRect(0, Y(span * 0.62), W, Y(6.2) - Y(span * 0.62));
      g.fillStyle = '#2350e6'; g.fillRect(0, Y(span * 0.62) + 4, W, 5);
      g.fillStyle = '#f2c21a'; g.font = '700 italic 34px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('Sarı · Lacivert', W * 0.3, (Y(span * 0.62) + Y(6.2)) / 2 - 14);
      for (let i = 0; i < 3; i++) { g.fillStyle = '#0f5f4f'; g.fillRect(W * 0.58 + i * 66, (Y(span * 0.62) + Y(6.2)) / 2 - 6, 46, 34); g.fillStyle = '#2bd08a'; g.fillRect(W * 0.58 + i * 66 + 10, (Y(span * 0.62) + Y(6.2)) / 2 + 4, 26, 14); }
      // döşeme + gölgede kalan galeri
      g.fillStyle = '#e8e9ea'; g.fillRect(0, Y(span * 0.72), W, Y(span * 0.62) - Y(span * 0.72));
      g.fillStyle = '#5b6168'; g.fillRect(0, Y(span * 0.84), W, Y(span * 0.72) - Y(span * 0.84));
      for (let i = 0; i < 4; i++) { g.fillStyle = '#d7d9db'; g.fillRect(i * 128 + 60, Y(span * 0.84), 10, Y(span * 0.72) - Y(span * 0.84)); }
      // beyaz pano sırası
      g.fillStyle = '#f5f6f7'; g.fillRect(0, 0, W, Y(span * 0.84));
      for (let i = 0; i < 4; i++) { g.fillStyle = '#cfd3d7'; g.fillRect(i * 128, 0, 3, Y(span * 0.84)); g.fillStyle = ['#1d2a5e', '#2350e6', '#1d2a5e', '#c8202a'][i]; g.fillRect(i * 128 + 34, Y(span * 0.84) * 0.3, 60, Y(span * 0.84) * 0.4); }
    }), 'Cephe_Uzun');

    // kale arkaları + köşeler: açık galeri katları (gölgeli iç, yatay beyaz döşemeler)
    const gal = band(ENDS, F - 1.2, yP, yR, 12);
    add(gal, tm((g, W, H) => {
      g.fillStyle = '#4c5259'; g.fillRect(0, 0, W, H);
      const floors = 5; for (let f = 0; f < floors; f++) {
        const yy = H - (f + 1) * H / floors; g.fillStyle = '#e7e8e9'; g.fillRect(0, yy, W, 16);
        g.fillStyle = '#c6c9cc'; g.fillRect(0, yy + 16, W, 6);
        g.fillStyle = 'rgba(255,240,210,.10)'; g.fillRect(0, yy + 22, W, H / floors - 30);
        for (let i = 0; i < 4; i++) { g.fillStyle = '#a7acb1'; g.fillRect(i * 128 + 40, yy + 22, 6, H / floors - 22); }
      }
      g.fillStyle = '#f5f6f7'; g.fillRect(0, 0, W, H * 0.14);
    }), 'Cephe_Galeri');
    // galeri döşeme kenarları (gerçek çıkıntılar, yatay)
    const slabs = stripBuilder();
    for (let f = 1; f <= 4; f++) { const y = yP + f * (yR - yP) / 5; const ss = segsOf(ENDS); ss.forEach((s0) => { const i = S.indexOf(s0), s1 = S[(i + 1) % S.length]; const a0 = pathPoint(P, F - 1.2, s0[0], s0[1]), a1 = pathPoint(P, F - 1.2, s1[0], s1[1]), b0 = pathPoint(P, F + 0.6, s0[0], s0[1]), b1 = pathPoint(P, F + 0.6, s1[0], s1[1]); slabs.quad([a0.x, y, a0.z], [b0.x, y, b0.z], [b1.x, y, b1.z], [a1.x, y, a1.z]); }); }
    add(slabs.geometry(), new THREE.MeshLambertMaterial({ color: 0xe9eaeb, side: DS }), 'Cephe_Doseme');
    // eğik dikmeler (üst tribünü taşıyan, dışa yatık)
    const struts = [];
    [2, 6].forEach((seg) => { const L = segLength(P, seg, 0), n = Math.round(L / 8.5); for (let k = 0; k <= n; k++) { const u = k / n; const a = pathPoint(P, F - 2.5, seg, u), b = pathPoint(P, F + 0.9, seg, u); struts.push(memberGeo([a.x, yP + 0.5, a.z], [b.x, yR - 3, b.z], 0.85, 0.85)); } });
    [1, 3, 5, 7].forEach((seg) => [0.2, 0.5, 0.8].forEach((u) => { const a = pathPoint(P, F - 2.5, seg, u), b = pathPoint(P, F + 0.9, seg, u); struts.push(memberGeo([a.x, yP + 0.5, a.z], [b.x, yR - 3, b.z], 0.85, 0.85)); }));
    add(mergeGeometries(struts.filter(Boolean)), new THREE.MeshLambertMaterial({ color: 0xd9dbdd }), 'Cephe_Egik_Dikmeler', { cast: true });

    // köşe çekirdek kuleleri (merdiven/asansör) + güneybatı köşede tabela
    const coreMat = tm((g, W, H) => { g.fillStyle = '#9aa0a6'; g.fillRect(0, 0, W, H); for (let i = 0; i < 6; i++) { g.fillStyle = '#5d646c'; g.fillRect(40 + i * 76, 30, 14, H - 60); } g.fillStyle = '#b4b9be'; for (let f = 0; f < 7; f++) g.fillRect(0, f * H / 7, W, 6); }, 512, 512);
    coreMat.map.wrapS = THREE.ClampToEdgeWrapping;
    [1, 3, 5, 7].forEach((seg) => {
      const p = pathPoint(P, F + 3.5, seg, 0.5), h = yR - 4;
      const m = new THREE.Mesh(new THREE.BoxGeometry(15, h, 12), coreMat); m.position.set(p.x, h / 2, p.z); m.rotation.y = Math.atan2(p.nx, p.nz); m.name = 'Cephe_Kose_Kulesi'; m.castShadow = true; group.add(m);
      const cs = CFG.decor.cornerSign;
      if (seg === 7 && cs) {   // köşe kulesinde stat tabelası (Chobani: Spor Toto–Fenerium köşesi, fotoğraf)
        const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 11), new THREE.MeshBasicMaterial({ side: DS, map: canvasTex(512, 512, (g, W, H) => {
          g.fillStyle = '#121b3d'; g.fillRect(0, 0, W, H); g.strokeStyle = '#2b3a78'; g.lineWidth = 10; g.strokeRect(5, 5, W - 10, H - 10);
          g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.font = '700 108px Georgia, serif'; g.fillText(cs.line1 || '', W / 2, 130, W - 40);
          g.font = '700 58px Arial, sans-serif'; g.fillText(cs.line2 || '', W / 2, 230, W - 40);
          g.strokeStyle = '#f2c21a'; g.lineWidth = 8; g.beginPath(); g.arc(W / 2, 380, 78, 0, Math.PI * 2); g.stroke();
          g.fillStyle = '#f2c21a'; g.font = '700 54px Arial, sans-serif'; g.fillText(cs.badge || '', W / 2, 384, 140);
        }) }));
        const out = { x: -p.nx, z: -p.nz };
        sign.position.set(p.x + out.x * 6.1, h - 7, p.z + out.z * 6.1); sign.rotation.y = Math.atan2(out.x, out.z); sign.name = 'Stat_Tabela'; group.add(sign);
      }
    });
  }


  // ---- çatı: radyal tepeli membran + koyu çelik kafes ----
  const R = layout.roof;
  const dm = (R.d0 + R.d1) / 2;
  const rs = [];   // [seg,u,isRidge]
  for (let seg = 0; seg < 8; seg++) {
    const len = segLength(P, seg, dm);
    const n = Math.max(2, Math.round(len / 6.6));
    for (let k = 0; k < n; k++) rs.push([seg, k / n]);
  }
  if (rs.length % 2) rs.pop();
  const stations = [[R.d0, R.y0, 0.15], [R.d0 + (R.d1 - R.d0) * 0.18, R.y0 - (R.y0 - R.y1) * 0.18, 1.6], [dm, (R.y0 + R.y1) / 2, 2.8], [R.d1 - 3, R.y1 + 0.5, 1.4], [R.d1, R.y1, 0.2]];
  const roofPos = [];
  const pt = (si, k) => { const [d, y, bump] = stations[si]; const s = rs[k % rs.length]; const p = pathPoint(P, d, s[0], s[1]); return [p.x, y + ((k % 2) ? bump : 0), p.z]; };
  for (let si = 0; si < stations.length - 1; si++) {
    for (let k = 0; k < rs.length; k++) {
      const a = pt(si, k), b = pt(si + 1, k), c = pt(si + 1, k + 1), d = pt(si, k + 1);
      roofPos.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  }
  const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(roofPos, 3)); rg.computeVertexNormals();
  const roofMesh = add(rg, mats.roof, 'Cati_Membran', { cast: true });
  roofMesh.renderOrder = 2;

  // kafes kirişler
  const steel = [], white = [], lamps = [];
  const yAt = (t) => R.y0 + (R.y1 - R.y0) * t;
  const dAt = (t) => R.d0 + (R.d1 - R.d0) * t;
  const depthAt = (t) => 6.0 * (1 - t) + 1.6 * t;
  const NP = 9;
  for (let k = 0; k < rs.length; k += 2) {
    const [seg, u] = rs[k];
    const T = [], B = [];
    for (let i = 0; i <= NP; i++) {
      const t = i / NP, p = pathPoint(P, dAt(t), seg, u);
      T.push([p.x, yAt(t) - 0.3, p.z]); B.push([p.x, yAt(t) - depthAt(t), p.z]);
    }
    for (let i = 0; i < NP; i++) {
      steel.push(memberGeo(T[i], T[i + 1], 0.45), memberGeo(B[i], B[i + 1], 0.4), memberGeo(T[i], B[i], 0.22), memberGeo(T[i], B[i + 1], 0.2));
    }
  }
  // ön ve ara halka kirişler
  const ringTruss = (t, depth, list, top = false, filter = null, warren = false) => {
    const pts = rs.map(([seg, u]) => { const p = pathPoint(P, dAt(t), seg, u); return { x: p.x, z: p.z, seg }; });
    const yT = yAt(t) - 0.3 + (top ? depth + 0.6 : 0), yB = yT - depth;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length];
      if (filter && !filter(a.seg)) continue;
      const diag = warren && k % 2 ? memberGeo([a.x, yB, a.z], [b.x, yT, b.z], 0.3) : memberGeo([a.x, yT, a.z], [b.x, yB, b.z], warren ? 0.3 : 0.2);
      list.push(memberGeo([a.x, yT, a.z], [b.x, yT, b.z], warren ? 0.6 : 0.45), memberGeo([a.x, yB, a.z], [b.x, yB, b.z], warren ? 0.6 : 0.45),
        memberGeo([a.x, yT, a.z], [a.x, yB, a.z], 0.25), diag);
    }
  };
  // ön kiriş: uzun kenarlar ve köşeler koyu; kale arkalarında büyük beyaz Warren kiriş (fotoğraf referansı)
  ringTruss(0, 6.0, steel, false, (s) => s !== 2 && s !== 6);
  ringTruss(0, 8.5, white, false, (s) => s === 2 || s === 6, true);
  ringTruss(0.5, 3.8, steel);
  ringTruss(0.62, 4.2, white, true);   // membran üstünde görünen beyaz ana kiriş
  add(mergeGeometries(steel.filter(Boolean)), mats.steel, 'Cati_Kafes', { cast: true });
  add(mergeGeometries(white.filter(Boolean)), mats.steelWhite, 'Cati_Ust_Kiris', { cast: true });

  // projektörler (ön kiriş altında)
  const lampGeo = new THREE.BoxGeometry(0.9, 0.5, 0.6);
  const totalS = sOf(P, R.d0 + 1, 8 - 1, 1);
  const nL = Math.floor(totalS / 2.6);
  const lampMesh = new THREE.InstancedMesh(lampGeo, mats.lamp, nL); lampMesh.name = 'Projektorler';
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < nL; i++) {
    const p = pathAtS(P, R.d0 + 0.6, i * 2.6);
    e.set(-0.7, Math.atan2(p.nx, p.nz), 0, 'YXZ'); q.setFromEuler(e);
    m4.compose(new THREE.Vector3(p.x, R.y0 - 6.4, p.z), q, new THREE.Vector3(1, 1, 1));
    lampMesh.setMatrixAt(i, m4);
  }
  group.add(lampMesh);

  // çatı yazıları (Mustafa Kemal güney, Atatürk kuzey; güney yukarıda okunur)
  const roofText = (text, south) => {
    const t0 = 0.30, t1 = 0.72, X0 = P.inner.a - P.inner.r + 8;
    const dF = dAt(t0), dB = dAt(t1), yF = yAt(t0) + 2.4, yB = yAt(t1) + 3.0;
    const zs = south ? 1 : -1;
    const zF = zs * (P.inner.b + dF), zB = zs * (P.inner.b + dB);
    // alt kenar = daha küçük z, okuma yönü = -X
    const [zLo, yLo, zHi, yHi] = south ? [zF, yF, zB, yB] : [zB, yB, zF, yF];
    const pos = [X0, yLo, zLo, -X0, yLo, zLo, -X0, yHi, zHi, X0, yLo, zLo, -X0, yHi, zHi, X0, yHi, zHi];
    const uv = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: roofTextTexture(text), transparent: true, depthWrite: false, side: DS }));
    m.name = 'Cati_Yazi'; m.renderOrder = 3; group.add(m);
  };
  const rt = CFG.decor.roofTexts || [];
  if (rt[0]) roofText(rt[0], true);
  if (rt[1]) roofText(rt[1], false);

  // köşe kolonları: alt katın arka yürüme yolundan çatı altına yükselen pilon; üstte ekran
  // (Chobani: Fenerium–Kuzey köşesinde Atatürk panosu), altında tabela bandı ve korkuluklu platform katları
  if (CFG.decor.pylons) {
    const pb = CFG.decor.pylonBoard;
    const y0 = layout.hWalk, y1 = layout.hTop + 1, H = y1 - y0, Wp = PYLON.w, D = PYLON.depth;
    const sideMat = new THREE.MeshLambertMaterial({ color: 0x3b4148 });
    const front = (kind) => canvasTex(384, Math.round(384 * H / Wp), (g, W, Hp) => {
      g.fillStyle = '#2f343a'; g.fillRect(0, 0, W, Hp);
      const sH = Hp * 0.235, s0 = Hp * 0.02;
      g.fillStyle = '#0b0d12'; g.fillRect(8, s0, W - 16, sH);
      if (kind === 'ataturk') {
        g.fillStyle = '#1b2236'; g.fillRect(16, s0 + 8, W - 32, sH - 16);
        g.fillStyle = '#c9ccd2'; g.beginPath(); g.arc(W * 0.36, s0 + sH * 0.42, sH * 0.17, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.ellipse(W * 0.36, s0 + sH * 0.92, sH * 0.32, sH * 0.3, 0, Math.PI, 0); g.fill();
        g.fillStyle = '#ffffff'; g.font = '700 26px Georgia, serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillText(pb.line1 || '', W * 0.56, s0 + sH * 0.42, W * 0.42); g.font = '700 30px Georgia, serif'; g.fillText(pb.line2 || '', W * 0.56, s0 + sH * 0.58, W * 0.42);
      } else {
        const grd = g.createLinearGradient(0, s0, 0, s0 + sH); grd.addColorStop(0, '#2340c8'); grd.addColorStop(1, '#14206e');
        g.fillStyle = grd; g.fillRect(16, s0 + 8, W - 32, sH - 16);
        g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.font = '800 64px Arial, sans-serif'; g.fillText('0 – 0', W / 2, s0 + sH * 0.45);
        g.font = '700 34px Arial, sans-serif'; g.fillText('00:00', W / 2, s0 + sH * 0.72);
        g.fillStyle = '#d11a7a'; g.fillRect(16, s0 + sH - 34, W - 32, 26);
      }
      g.fillStyle = '#f4f5f6'; g.fillRect(14, s0 + sH + 10, W - 28, Hp * 0.055);   // tabela bandı (markasız)
      g.fillStyle = '#c8202a'; g.fillRect(W * 0.3, s0 + sH + 18, W * 0.4, Hp * 0.055 - 16);
      for (let f = 0; f < 5; f++) {                                                     // platform katları + korkuluklar
        const yy = s0 + sH + Hp * 0.09 + f * Hp * 0.13;
        g.fillStyle = '#d5d8db'; g.fillRect(0, yy, W, 6);
        g.strokeStyle = 'rgba(220,224,228,.8)'; g.lineWidth = 2; for (let x = 6; x < W; x += 14) { g.beginPath(); g.moveTo(x, yy - 22); g.lineTo(x, yy); g.stroke(); }
        g.fillRect(0, yy - 24, W, 3);
        g.fillStyle = 'rgba(255,230,190,.12)'; g.fillRect(20, yy + 10, W - 40, Hp * 0.09);
      }
    });
    [1, 3, 5, 7].forEach((seg) => {
      const p = pathPoint(P, layout.d0U - 0.8 + D / 2, seg, 0.5);
      const kind = seg === 1 && pb ? 'ataturk' : 'screen';
      const g = new THREE.BoxGeometry(Wp, H, D);
      const fm = new THREE.MeshBasicMaterial({ map: front(kind) });
      const m = new THREE.Mesh(g, [sideMat, sideMat, sideMat, sideMat, fm, sideMat]);
      m.position.set(p.x, y0 + H / 2, p.z); m.rotation.y = Math.atan2(p.nx, p.nz);
      m.name = kind === 'ataturk' ? 'Kose_Kolonu_Ataturk' : 'Kose_Kolonu_Ekran'; m.castShadow = true; group.add(m);
    });
  }

  // saha
  const pg = new THREE.PlaneGeometry(2 * P.inner.a, 2 * P.inner.b); pg.rotateX(-Math.PI / 2);
  const pitch = add(pg, new THREE.MeshLambertMaterial({ map: pitchTexture(P) }), 'Saha');
  group.add(pitchLines(P));
  if (CFG.decor.pitchText) { const t = runoffText(CFG.decor.pitchText); t.position.set(-27, 0.02, -P.pitch.W / 2 - 2.4); t.rotation.y = Math.PI; group.add(t); }

  // kaleler
  const goalMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const netMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, side: DS, depthWrite: false });
  [-1, 1].forEach((s) => {
    const gx = s * P.pitch.L / 2;
    const post = new THREE.CylinderGeometry(0.06, 0.06, 2.44, 10);
    [-3.66, 3.66].forEach((z) => { const m = new THREE.Mesh(post, goalMat); m.position.set(gx, 1.22, z); m.name = 'Kale'; group.add(m); });
    const bar = new THREE.CylinderGeometry(0.06, 0.06, 7.44, 10); bar.rotateX(Math.PI / 2);
    const mb = new THREE.Mesh(bar, goalMat); mb.position.set(gx, 2.44, 0); mb.name = 'Kale'; group.add(mb);
    const back = new THREE.PlaneGeometry(7.32, 2.44); back.rotateY(Math.PI / 2); back.translate(gx + s * 2, 1.22, 0);
    const top = new THREE.PlaneGeometry(2, 7.32); top.rotateX(-Math.PI / 2); top.translate(gx + s * 1, 2.44, 0);
    const side1 = new THREE.PlaneGeometry(2, 2.44); side1.translate(gx + s * 1, 1.22, 3.66);
    const side2 = side1.clone(); side2.translate(0, 0, -7.32);
    const net = new THREE.Mesh(mergeGeometries([back, top, side1, side2]), netMat); net.name = 'Kale_Ag'; group.add(net);
  });

  // reklam panoları
  const bmat = new THREE.MeshLambertMaterial({ map: boardTexture(), emissive: 0x222222 });
  const board = (len, x, z, rotY) => {
    const g = new THREE.BoxGeometry(len, 0.9, 0.12);
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * len / 40);
    const m = new THREE.Mesh(g, bmat); m.position.set(x, 0.45, z); m.rotation.y = rotY; m.name = 'Pano'; group.add(m);
  };
  // Fenerium önünde yedek kulübeleri ve tünel olduğu için o taraftaki pano ortada kesilir
  board(33, -33.5, -(P.pitch.W / 2 + 4.5), 0); board(33, 33.5, -(P.pitch.W / 2 + 4.5), 0);
  board(100, 0, P.pitch.W / 2 + 4.5, Math.PI);
  board(60, -(P.pitch.L / 2 + 5), 0, Math.PI / 2); board(60, P.pitch.L / 2 + 5, 0, -Math.PI / 2);

  if (CFG.tunnel) {   // ana tribün (-Z) önü: yedek kulübeleri ve oyuncu tüneli
  // ---- Fenerium önü: iki yedek kulübesi + aradaki körüklü oyuncu tüneli (saha fotoğrafı) ----
  const zWall = -P.inner.b;                       // alt kat ön duvarı
  const shellMat = new THREE.MeshLambertMaterial({ color: 0xf3f4f6, side: DS });
  const trimMat = new THREE.MeshLambertMaterial({ color: 0x1d2a5e, side: DS });
  const floorMat = new THREE.MeshLambertMaterial({ color: 0x55595f });
  const benchSeatMat = new THREE.MeshLambertMaterial({ color: 0x1d2a5e });
  const DUG = { len: 10.5, depth: 2.6, gapFromWall: 0.9, xc: 8.4 };
  const shellProfile = () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(0, 1.6);
    s.quadraticCurveTo(0.15, 2.42, 1.3, 2.42); s.quadraticCurveTo(2.62, 2.42, 2.62, 1.85);
    s.lineTo(2.5, 1.85); s.quadraticCurveTo(2.5, 2.3, 1.3, 2.3); s.quadraticCurveTo(0.12, 2.3, 0.12, 1.6);
    s.lineTo(0.12, 0); s.lineTo(0, 0);
    return s;
  };
  const capProfile = () => {
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(0, 1.6); s.quadraticCurveTo(0.15, 2.42, 1.3, 2.42); s.quadraticCurveTo(2.62, 2.42, 2.62, 1.85);
    s.lineTo(2.62, 1.0); s.quadraticCurveTo(1.2, 0.9, 1.0, 0); s.lineTo(0, 0);
    return s;
  };
  // profil (sx: sahaya doğru, sy: yukarı), ekstrüzyon ekseni -> dünya X
  const place = (g, x0, zBack) => { const m = new THREE.Matrix4().set(0, 0, 1, x0, 0, 1, 0, 0, 1, 0, 0, zBack, 0, 0, 0, 1); g.applyMatrix4(m); return g; };
  const seatGeo = seatGeometryHigh();
  [-1, 1].forEach((side) => {
    const xc = side * DUG.xc, x0 = xc - DUG.len / 2, zBack = zWall + DUG.gapFromWall;
    const shell = place(new THREE.ExtrudeGeometry(shellProfile(), { depth: DUG.len, bevelEnabled: false, curveSegments: 10 }), x0, zBack);
    const capA = place(new THREE.ExtrudeGeometry(capProfile(), { depth: 0.08, bevelEnabled: false, curveSegments: 10 }), x0 - 0.08, zBack);
    const capB = place(new THREE.ExtrudeGeometry(capProfile(), { depth: 0.08, bevelEnabled: false, curveSegments: 10 }), x0 + DUG.len, zBack);
    const m = new THREE.Mesh(mergeGeometries([shell, capA, capB].map((g) => { g.deleteAttribute('uv'); return g.toNonIndexed(); })), shellMat);
    m.name = 'Yedek_Kulubesi'; m.castShadow = true; m.receiveShadow = true; group.add(m);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(DUG.len + 0.2, 0.28, 0.06), trimMat); trim.position.set(xc, 1.95, zBack + 2.64); trim.name = 'Yedek_Kulubesi'; group.add(trim);
    const fl = new THREE.Mesh(new THREE.BoxGeometry(DUG.len, 0.18, DUG.depth), floorMat); fl.position.set(xc, 0.09, zBack + DUG.depth / 2); fl.name = 'Yedek_Kulubesi'; group.add(fl);
    // iki sıra koltuk (arka sıra yükseltilmiş)
    const gs = [];
    [[0.75, 0.32], [1.6, 0.05]].forEach(([dz, dy]) => {
      for (let i = 0; i < 19; i++) { const g = seatGeo.clone(); g.translate(x0 + 0.55 + i * 0.52, 0.18 + dy, zBack + dz); gs.push(g); }
    });
    const step = new THREE.BoxGeometry(DUG.len - 0.2, 0.32, 0.9); step.translate(xc, 0.18 + 0.16, zBack + 0.75); gs.push(step);
    const sm = new THREE.Mesh(mergeGeometries(gs.map((g) => { if (g.attributes.uv) g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; })), benchSeatMat);
    sm.name = 'Yedek_Kulubesi_Koltuk'; group.add(sm);
  });
  // tünel: tribün altından çıkan ağız + mavi körüklü teleskopik kılıf
  const portal = new THREE.Mesh(new THREE.BoxGeometry(4.0, 2.9, 1.4), new THREE.MeshLambertMaterial({ color: 0x1a2140 }));
  portal.position.set(0, 1.45, zWall + 0.6); portal.name = 'Tunel_Agzi'; group.add(portal);
  {
    const sign = new THREE.Mesh(new THREE.BoxGeometry(8, 1.0, 0.12), [trimMat, trimMat, trimMat, trimMat, new THREE.MeshBasicMaterial({ map: canvasTex(1024, 96, (g) => {
      g.fillStyle = '#141a33'; g.fillRect(0, 0, 1024, 96); g.fillStyle = '#ffffff'; g.font = '700 46px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(CFG.name.toUpperCase(), 512, 50, 980); }) }), trimMat]);
    sign.position.set(0, layout.lower[3].h + 1.6, zWall + layout.lower[3].d + 0.2); sign.name = 'Tunel_Tabelasi'; group.add(sign);
  }
  {
    const pos = [], W = 3.3, H = 2.65, NA = 18, z0 = zWall + 1.3, z1 = -P.pitch.W / 2 - 2.2, seg = 0.42;
    const nS = Math.max(2, Math.round((z1 - z0) / seg));
    const ringPt = (k, sc) => { const a = Math.PI * k / NA; return [Math.cos(a) * W / 2 * sc, Math.sin(a) * H * sc]; };
    for (let i = 0; i < nS; i++) {
      const za = z0 + (z1 - z0) * i / nS, zb = z0 + (z1 - z0) * (i + 1) / nS;
      const sa = i % 2 ? 1.04 : 1.0, sb = (i + 1) % 2 ? 1.04 : 1.0;
      for (let k = 0; k < NA; k++) {
        const [x0a, y0a] = ringPt(k, sa), [x1a, y1a] = ringPt(k + 1, sa), [x0b, y0b] = ringPt(k, sb), [x1b, y1b] = ringPt(k + 1, sb);
        pos.push(x0a, y0a, za, x0b, y0b, zb, x1b, y1b, zb, x0a, y0a, za, x1b, y1b, zb, x1a, y1a, za);
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals();
    const t = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x2061cf, side: DS })); t.name = 'Oyuncu_Tuneli'; t.castShadow = true; group.add(t);
  }
  }
  // dördüncü hakem masası
  const desk = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.75, 0.6), new THREE.MeshLambertMaterial({ color: 0xe9ebee }));
  desk.position.set(4.2, 0.375, -P.pitch.W / 2 - 1.6); desk.name = 'Dorduncu_Hakem'; group.add(desk);
  // korner bayrakları
  const flagPole = new THREE.CylinderGeometry(0.02, 0.02, 1.5, 6); flagPole.translate(0, 0.75, 0);
  const flag = new THREE.PlaneGeometry(0.45, 0.32); flag.translate(0.23, 1.33, 0);
  [-1, 1].forEach((sx) => [-1, 1].forEach((sz) => {
    const p = new THREE.Mesh(flagPole, goalMat); p.position.set(sx * P.pitch.L / 2, 0, sz * P.pitch.W / 2); p.name = 'Korner'; group.add(p);
    const f = new THREE.Mesh(flag, new THREE.MeshLambertMaterial({ color: 0xf2c21a, side: DS })); f.position.copy(p.position); f.name = 'Korner'; group.add(f);
  }));

  // ---- misafir tribünü (Kuzey, Maraton tarafı) ayırma fileleri ----
  const netMat2 = new THREE.MeshBasicMaterial({ color: 0x20242b, transparent: true, opacity: 0.22, side: DS, depthWrite: false });
  const netPos = [];
  const netAt = (tier, si, seg, u) => {
    const rows = layout.tiers[tier];
    for (let i = 0; i < rows.length - 1; i++) {
      const a = pathPoint(P, rows[i].d, seg, u), b = pathPoint(P, rows[i + 1].d, seg, u);
      netPos.push(a.x, rows[i].h, a.z, b.x, rows[i + 1].h, b.z, b.x, rows[i + 1].h + 2.8, b.z, a.x, rows[i].h, a.z, b.x, rows[i + 1].h + 2.8, b.z, a.x, rows[i].h + 2.8, a.z);
    }
  };
  seatData.blocks.filter((b) => b.cat === 'misafir-kismen').forEach((b) => {
    const rows = layout.tiers[b.tier], dRef = rows[Math.floor(rows.length / 2)].d + 0.4;
    const tm = (standT(P, b.si, dRef, ...b.B0) + standT(P, b.si, dRef, ...b.B1)) / 2;
    const p = standPoint(P, b.si, dRef, tm); netAt(b.tier, b.si, p.seg, p.u);
    const last = seatData.blocks.filter((x) => x.si === b.si && x.tier === b.tier).pop();
    netAt(b.tier, b.si, ...last.B1);
  });
  if (netPos.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(netPos, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, netMat2); m.name = 'Misafir_Filesi'; m.renderOrder = 4; group.add(m); }

  // ---- basın tribünü masaları (Fenerium üst, orta blok arka yarısı) ----
  const deskGs = [];
  seatData.press.forEach((r) => {
    const a = standPoint(P, r.si, r.d - 0.05, r.t0), b = standPoint(P, r.si, r.d - 0.05, r.t1);
    const g = memberGeo([a.x, r.h + 0.74, a.z], [b.x, r.h + 0.74, b.z], 0.45, 0.05); if (g) deskGs.push(g);
  });
  if (deskGs.length) add(mergeGeometries(deskGs), new THREE.MeshLambertMaterial({ color: 0xe6e8eb }), 'Basin_Masalari');

  return { group, mats, pitch, lampMesh, fascia };
}

export function buildSeatMesh(seatsData, highPoly = true) {
  const { seats } = seatsData;
  const geo = highPoly ? seatGeometryHigh() : seatGeometryLow();
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const mesh = new THREE.InstancedMesh(geo, mat, seats.length);
  mesh.name = 'Koltuklar';
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
  const cols = SEAT_PALETTE.map((c) => new THREE.Color(c));
  seats.forEach((s, i) => {
    q.setFromAxisAngle(up, s.yaw); v.set(s.x, s.y, s.z);
    m4.compose(v, q, one); mesh.setMatrixAt(i, m4);
    mesh.setColorAt(i, cols[s.color]);
  });
  mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// ---------------- örnek VIP loca içi ----------------
// Maraton ve Fenerium'un ortasındaki birer loca, içi döşenmiş olarak kurulur (temsili).
// Yerel eksenler: x yanal, y yukarı, z dışarı (cam önde z=0, arka duvar z=D).
// Dönen `hole`, ön duvarda açılacak boşluğun dünya koordinatındaki kutusudur.
export function buildLocaInterior(P, layout, seg, label = '') {
  const W = 6.4, D = 5.6, H = P.band.boxH, DS = THREE.DoubleSide;
  const p = pathPoint(P, layout.boxFront, seg, 0.5);
  const g = new THREE.Group(); g.name = 'VIP_Loca_' + label;
  g.position.set(p.x, layout.hBoxFloor, p.z);
  g.rotation.y = Math.atan2(-p.nx, -p.nz);
  // iç ışık nokta lamba yerine hafif öz-ışımayla verilir (tüm sahnenin gölgelendiricisini ağırlaştırmasın)
  const L = (c) => new THREE.MeshLambertMaterial({ color: c, emissive: c, emissiveIntensity: 0.28 });
  const floorM = L(0x6b4a33), carpet = L(0x2a2d35), wood = L(0x9a7150), wall = L(0xe8e3da), dark = L(0x15171c), ceil = L(0xf3f0ea);
  const leather = new THREE.MeshStandardMaterial({ color: 0x2b1b13, roughness: 0.36, metalness: 0, emissive: 0x2b1b13, emissiveIntensity: 0.3 });
  const leatherBase = L(0x17110d);
  const marble = new THREE.MeshStandardMaterial({ color: 0xefece6, roughness: 0.22 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8d949c, roughness: 0.3, metalness: 0.85 });
  const glow = new THREE.MeshBasicMaterial({ color: 0xfff1d6 });
  const box = (w, h, d, x, y, z, mat, name = 'VIP_Loca') => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.name = name; m.receiveShadow = true; g.add(m); return m;
  };
  const z2 = 2.15, rise = 0.32;
  box(W, 0.06, D, 0, 0.03, D / 2, floorM);                                     // parke
  box(W, rise, D - z2, 0, rise / 2, z2 + (D - z2) / 2, carpet);                // arka sıra platformu
  box(W, 0.06, D, 0, H - 0.03, D / 2, ceil);                                    // tavan
  [-1, 1].forEach((sx) => box(0.1, H, D, sx * (W / 2 - 0.05), H / 2, D / 2, wood)); // ahşap yan duvarlar
  box(W, H, 0.1, 0, H / 2, D - 0.05, wall);                                     // arka duvar
  [-1.7, 0, 1.7].forEach((x) => box(0.14, 0.02, D - 1.2, x, H - 0.07, D / 2 + 0.3, glow, 'VIP_Loca_Isik'));
  box(2.0, 1.15, 0.06, 0.9, 2.05, D - 0.13, dark, 'VIP_Loca_TV');               // ekran
  box(1.86, 1.02, 0.01, 0.9, 2.05, D - 0.168, new THREE.MeshBasicMaterial({ color: 0x2f7a43 }), 'VIP_Loca_TV');
  box(2.3, 1.02, 0.62, -1.8, rise + 0.51, D - 0.5, wood, 'VIP_Loca_Bar');       // bar tezgâhı
  box(2.4, 0.05, 0.72, -1.8, rise + 1.045, D - 0.5, marble, 'VIP_Loca_Bar');
  box(W - 0.4, 0.05, 0.34, 0, rise + 0.78, z2 - 0.12, L(0x3a2a20), 'VIP_Loca_Tezgah');   // arka sıra önü içki tezgâhı
  box(W - 0.4, 0.74, 0.08, 0, rise / 2 + 0.37, z2 - 0.06, wood, 'VIP_Loca_Tezgah');
  // deri koltuklar: önde 4, arkada 4 (sahaya, -z yönüne bakar)
  const chair = (x, y0, z) => {
    box(0.66, 0.26, 0.62, x, y0 + 0.13, z, leatherBase, 'VIP_Loca_Koltuk');
    box(0.6, 0.16, 0.56, x, y0 + 0.34, z - 0.02, leather, 'VIP_Loca_Koltuk');
    const back = box(0.62, 0.62, 0.14, x, y0 + 0.72, z + 0.26, leather, 'VIP_Loca_Koltuk'); back.rotation.x = -0.14;
    [-1, 1].forEach((s) => box(0.09, 0.24, 0.6, x + s * 0.32, y0 + 0.5, z, leather, 'VIP_Loca_Koltuk'));
  };
  [-2.1, -0.7, 0.7, 2.1].forEach((x) => { chair(x, 0.06, 1.05); chair(x, rise, z2 + 0.75); });
  // cam cephe: ince doğramalar, korkuluk bandı
  const glass = new THREE.MeshStandardMaterial({ color: 0xd4e6f0, transparent: true, opacity: 0.1, roughness: 0.04, metalness: 0, depthWrite: false, side: DS });
  const gp = new THREE.Mesh(new THREE.PlaneGeometry(W, H), glass); gp.position.set(0, H / 2, 0.02); gp.name = 'VIP_Loca_Cam'; gp.renderOrder = 3; g.add(gp);
  [-W / 2, -W / 6, W / 6, W / 2].forEach((x) => box(0.06, H, 0.08, x, H / 2, 0.02, metal, 'VIP_Loca_Dograma'));
  box(W, 0.06, 0.08, 0, 1.02, 0.02, metal, 'VIP_Loca_Dograma');
  box(W, 0.14, 0.12, 0, H - 0.07, 0.02, metal, 'VIP_Loca_Dograma');
  g.updateMatrixWorld(true);
  const toW = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(g.matrixWorld);
  const hole = new THREE.Box3().setFromPoints([toW(-W / 2 + 0.07, 0.02, -0.25), toW(W / 2 - 0.07, H - 0.02, 0.25)]);
  const eye = toW(0.35, rise + 1.62, D - 1.05);        // arka, bar önünde ayakta: oda + cam + saha birlikte
  return { group: g, hole, eye, front: toW(0, 1.2, -9), label };
}

// ------------------------------------------------------------------
// Çevre: Kadıköy. Tüm çevre "coğrafi yerel" çerçevede kurulur (x doğu, z güney,
// metre, orijin 40.9876 K / 29.0369 D) ve en sonda stadyum çerçevesine döndürülür.
// Stadyum yakını OpenStreetMap verisidir (© OpenStreetMap katkıcıları, ODbL);
// dışı, bilinen noktalara (Haydarpaşa, Kadıköy iskelesi, Moda Burnu, Kalamış,
// Fenerbahçe Feneri, Adalar) oturtulmuş temsili bir dokudur.
// ------------------------------------------------------------------
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
export const LAND = [
  [-1750, -4200], [-1750, -1650], [-1640, -1180], [-1500, -1060], [-1330, -880], [-1220, -720], [-1150, -580],
  [-1185, -420], [-1230, -150], [-1290, 120], [-1320, 380], [-1290, 650], [-1230, 860], [-1170, 940], [-1060, 1000],
  [-880, 1040], [-640, 1060], [-380, 1110], [-120, 1170], [110, 1170], [300, 1120], [360, 1180], [400, 1400],
  [380, 1750], [400, 2100], [450, 2380], [530, 2490], [640, 2430], [740, 2150], [790, 1850], [860, 1620],
  [1100, 1500], [1600, 1490], [2300, 1560], [3200, 1760], [4600, 2150], [4600, -4200],
];
function inPolyPts(x, z, pts) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
}
export function onLandPt(x, z) { return inPolyPts(x, z, LAND); }
function distSeg(px, pz, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1]; const l2 = dx * dx + dz * dz || 1;
  let t = ((px - a[0]) * dx + (pz - a[1]) * dz) / l2; t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz));
}
function distPoly(px, pz, pts) { let m = 1e9; for (let i = 0; i < pts.length - 1; i++) m = Math.min(m, distSeg(px, pz, pts[i], pts[i + 1])); return m; }
const LAND_LOOP = LAND.concat([LAND[0]]);
function distToCoast(x, z) { return distPoly(x, z, LAND_LOOP); }

// coğrafi yerel (x doğu, z güney) -> stadyum çerçevesi
export function geoToModel(x, z) {
  const c = Math.cos(OSM.phi), s = Math.sin(OSM.phi), dx = x - OSM.C[0], dz = z - OSM.C[1];
  return [dx * c + dz * s, -dx * s + dz * c];
}

// Apartman cepheleri için dünya-koordinatlı pencere deseni (ölçekten bağımsız, uzakta söner)
export function windowMaterial(vertexColors = false) {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors });
  mat.userData.uNight = { value: 0 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = mat.userData.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 wp = vec4(transformed, 1.0);
        vec3 wn = objectNormal;
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp; wn = mat3(instanceMatrix) * wn;
        #endif
        wp = modelMatrix * wp; vWPos = wp.xyz; vWNrm = normalize(mat3(modelMatrix) * wn);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm; uniform float uNight;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float side = 1.0 - step(0.5, abs(vWNrm.y));
        vec2 tg = normalize(vec2(-vWNrm.z, vWNrm.x) + 1e-5);
        float uu = dot(vWPos.xz, tg);
        float fx = fract(uu / 3.3), fy = fract(vWPos.y / 3.0);
        float win = step(0.2, fx) * step(fx, 0.78) * step(0.3, fy) * step(fy, 0.84) * step(3.1, vWPos.y);
        float camD = length(vWPos - cameraPosition);
        float fade = 1.0 - smoothstep(900.0, 2200.0, camD);
        float shop = (1.0 - step(3.0, vWPos.y)) * side;
        // düz çatılar: gri beton/izolasyon (cephe renginden bağımsız), kat döşemeleri ve taban kiri
        float roofTop = step(0.5, vWNrm.y);
        float rn = fract(sin(dot(floor(vWPos.xz / 7.0), vec2(41.3, 289.1))) * 15731.7);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.45, 0.43) * (0.82 + 0.3 * rn) * diffuse, roofTop * 0.78);   // diffuse: gece karartması da uygulanır
        float slab = (1.0 - smoothstep(0.0, 0.07, fy)) * step(3.1, vWPos.y) * side * fade;
        diffuseColor.rgb *= 1.0 - 0.13 * slab;
        diffuseColor.rgb *= mix(0.74, 1.0, smoothstep(0.0, 7.0, vWPos.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.21, 0.25, 0.30), win * side * fade * 0.78);
        diffuseColor.rgb *= 1.0 - shop * 0.38 - side * (1.0 - fade) * 0.08;
        float hsh = fract(sin(dot(floor(vec2(uu / 3.3, vWPos.y / 3.0)), vec2(12.9898, 78.233))) * 43758.5453);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += uNight * side * (win * step(0.58, hsh) * fade + (1.0 - fade) * 0.12) * vec3(1.0, 0.76, 0.42);`);
  };
  return mat;
}

// basit uzamsal karma (yol parçaları ve bina kutuları için hızlı yakınlık sorgusu)
function spatialHash(cell = 40) {
  const m = new Map();
  const key = (i, j) => i * 100003 + j;
  return {
    add(item, x0, z0, x1, z1) {
      for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++)
        for (let j = Math.floor(z0 / cell); j <= Math.floor(z1 / cell); j++) { const k = key(i, j); (m.get(k) || m.set(k, []).get(k)).push(item); }
    },
    at(x, z) { return m.get(key(Math.floor(x / cell), Math.floor(z / cell))) || []; },
  };
}

// Kadıköy dışındaki statlar için sade çevre: zemin, stat meydanı, çevre yolu, otopark ve ağaçlar.
// (Gerçek bina ve yol verisi isteniyorsa OpenStreetMap'ten Kadıköy'deki gibi ayrıca üretilir.)
export function buildPlainSurroundings(P, layout) {
  const root = new THREE.Group(); root.name = 'Cevre';
  const DS = THREE.DoubleSide;
  const flat = (geo, color, y, name) => {
    geo.rotateX(-Math.PI / 2); geo.translate(0, y, 0);
    const m = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color, side: DS, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    m.name = name; m.receiveShadow = true; root.add(m); return m;
  };
  const rr = (a, b, r) => { const sh = new THREE.Shape(); sh.moveTo(-a + r, -b); sh.lineTo(a - r, -b); sh.quadraticCurveTo(a, -b, a, -b + r); sh.lineTo(a, b - r);
    sh.quadraticCurveTo(a, b, a - r, b); sh.lineTo(-a + r, b); sh.quadraticCurveTo(-a, b, -a, b - r); sh.lineTo(-a, -b + r); sh.quadraticCurveTo(-a, -b, -a + r, -b); return sh; };
  const A = P.inner.a + layout.facadeD, B = P.inner.b + layout.facadeD;
  flat(new THREE.CircleGeometry(7000, 64), 0x8c9a6c, -0.3, 'Zemin');
  flat(new THREE.ShapeGeometry(rr(A + 38, B + 38, 30)), 0xb9b6ae, -0.12, 'Stat_Meydani');
  const ring = rr(A + 62, B + 62, 52); ring.holes.push(new THREE.Path(rr(A + 50, B + 50, 42).getPoints(48).reverse()));
  flat(new THREE.ShapeGeometry(ring, 24), 0x45484d, -0.06, 'Cevre_Yolu');
  [-1, 1].forEach((sx) => {
    const g = new THREE.PlaneGeometry(90, 60); g.translate(sx * (A + 130), 0, 0);
    flat(g, 0x55585d, -0.08, 'Otopark');
    const st = [];
    for (let i = 0; i < 16; i++) { const l = new THREE.PlaneGeometry(0.15, 5); l.translate(sx * (A + 130) - 42 + i * 5.6, 0, -12); st.push(l); const l2 = l.clone(); l2.translate(0, 24, 0); st.push(l2); }
    flat(mergeGeometries(st), 0xe8e8e2, -0.05, 'Otopark_Cizgi');
  });
  // meydan kenarında ağaçlar
  const trunk = new THREE.CylinderGeometry(0.25, 0.35, 3, 6); trunk.translate(0, 1.5, 0);
  const crown = new THREE.IcosahedronGeometry(3.2, 0); crown.translate(0, 5.6, 0);
  const pts = rr(A + 44, B + 44, 36).getSpacedPoints(90);
  const tm = new THREE.InstancedMesh(trunk, new THREE.MeshLambertMaterial({ color: 0x5b4636 }), pts.length);
  const cm = new THREE.InstancedMesh(crown, new THREE.MeshLambertMaterial({ color: 0x4f6b3a, flatShading: true }), pts.length);
  const m4 = new THREE.Matrix4(), rnd = rng(77);
  pts.forEach((p, i) => { const k = 0.8 + 0.5 * rnd(); m4.makeScale(k, k, k).setPosition(p.x, 0, p.y); tm.setMatrixAt(i, m4); cm.setMatrixAt(i, m4); });
  tm.name = 'Agac_Govde'; cm.name = 'Agac'; tm.castShadow = cm.castShadow = true; root.add(tm, cm);
  return { group: root, windowMats: [] };
}

export function buildSurroundings(P, layout, opts = {}) {
  const BND = opts.bounds || 9000;
  const root = new THREE.Group(); root.name = 'Cevre';
  const group = new THREE.Group(); group.name = 'Cevre_Kadikoy';   // coğrafi çerçeve
  root.add(group);
  group.rotation.y = OSM.phi;
  const [px, pz] = (() => { const c = Math.cos(OSM.phi), s = Math.sin(OSM.phi); return [-(OSM.C[0] * c + OSM.C[1] * s), -(-OSM.C[0] * s + OSM.C[1] * c)]; })();
  group.position.set(px, 0, pz);

  const rand = rng(20261103);
  const DS = THREE.DoubleSide;
  const Y = { land: -0.3, plaza: -0.12, area: 0.02, grid: 0.12, foot: 0.14, road: 0.22, line: 0.34, rail: 0.28, water: 0.0 };
  const groundMat = (color) => new THREE.MeshLambertMaterial({ color, side: DS, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
  const strip = (pts, w, y, out) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
      const dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz) || 1, nx = -dz / l * w / 2, nz = dx / l * w / 2;
      out.push(x0 + nx, y, z0 + nz, x1 + nx, y, z1 + nz, x1 - nx, y, z1 - nz, x0 + nx, y, z0 + nz, x1 - nx, y, z1 - nz, x0 - nx, y, z0 - nz);
    }
  };
  const mkMesh = (pos, mat, name, parent = group) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, mat); m.name = name; m.receiveShadow = true; parent.add(m); return m; };
  const polyGeo = (pts, y) => { const s = new THREE.Shape(); pts.forEach(([x, z], i) => i ? s.lineTo(x, z) : s.moveTo(x, z)); const g = new THREE.ShapeGeometry(s); g.rotateX(Math.PI / 2); g.translate(0, y, 0); return g; };

  // ---- OSM kapsamı ----
  const bb = OSM.bbox, OB = { x0: bb[0] - 12, z0: bb[1] - 12, x1: bb[2] + 12, z1: bb[3] + 12 };
  const inOSM = (x, z, pad = 0) => x > OB.x0 - pad && x < OB.x1 + pad && z > OB.z0 - pad && z < OB.z1 + pad;
  const stadiumArea = OSM.areas.find((a) => a.k === 'stadium');

  // ---- temsili ana hatlar (OSM dışı uzantılar) ----
  const osmStream = OSM.streams[0];
  const creek = [[120, -1800], [60, -1100], [-20, -650], ...osmStream, [-262, 820], [-300, 1090]];
  const railExt = [
    [[178, -196], [110, -330], [-60, -560], [-500, -800], [-1000, -960], [-1480, -1020]],
    [[471, 404], [560, 760], [760, 1050], [1200, 1250], [2000, 1380], [3200, 1560]],
  ];
  const roads = [
    { w: 22, pts: [[405, 707], [560, 860], [900, 1000], [1500, 1100], [2400, 1230], [3600, 1450]] },       // Bağdat Cd (devamı)
    { w: 16, pts: [[-369, -190], [-560, -340], [-850, -490], [-1080, -570]] },                              // Kuşdili Cd (devamı)
    { w: 16, pts: [[-79, -212], [-350, -470], [-700, -680], [-1150, -760]] },                               // Söğütlüçeşme Cd
    { w: 24, pts: [[261, -290], [330, -700], [420, -1300], [520, -2000]] },                                 // kuzeye bağlantı
    { w: 14, pts: [[300, 560], [340, 800], [380, 1100], [420, 1600], [520, 2100]] },                        // Fenerbahçe yönü
    { w: 14, pts: [[-1050, -450], [-1000, 0], [-1050, 500], [-1100, 800]] },                                // Moda Cd
    { w: 18, pts: [[-1120, -760], [-1100, -560], [-1140, -300], [-1190, 0]] },                              // Kadıköy sahil
    { w: 14, pts: [[-600, 990], [-300, 1040], [0, 1095], [300, 1060]] },                                    // Kalamış sahil
  ];
  const parks = [
    { kind: 'poly', pts: [[405, 2120], [450, 2380], [530, 2490], [640, 2430], [735, 2120]] },                // Fenerbahçe parkı (burun)
    { kind: 'poly', pts: [[-270, 1060], [-120, 1100], [110, 1110], [290, 1070], [280, 990], [100, 1015], [-120, 1005], [-260, 985]] }, // Kalamış Atatürk Parkı
    { kind: 'circle', x: -1060, z: 820, r: 150 },                                                            // Moda parkı
  ];
  const inParks = (x, z, pad = 0) => parks.some((p) => p.kind === 'circle' ? Math.hypot(x - p.x, z - p.z) < p.r + pad : inPolyPts(x, z, p.pts));

  // yakınlık karması: tüm yol/ray/dere parçaları + OSM bina kutuları
  const H = spatialHash(40);
  const addLine = (pts, half) => { for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1]; H.add({ a, b, half }, Math.min(a[0], b[0]) - half - 10, Math.min(a[1], b[1]) - half - 10, Math.max(a[0], b[0]) + half + 10, Math.max(a[1], b[1]) + half + 10); } };
  roads.forEach((r) => addLine(r.pts, r.w / 2));
  OSM.roads.forEach((r) => { if (r.w >= 6) addLine(r.p, r.w / 2); });
  OSM.rails.forEach((r) => addLine(r, 9)); railExt.forEach((r) => addLine(r, 12));
  addLine(creek, 12);
  const bH = spatialHash(40);
  OSM.buildings.forEach((b) => { const xs = b.p.map((q) => q[0]), zs = b.p.map((q) => q[1]); const box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) }; bH.add(box, box.x0 - 6, box.z0 - 6, box.x1 + 6, box.z1 + 6); });
  const nearLine = (x, z, pad) => H.at(x, z).some((s) => distSeg(x, z, s.a, s.b) < s.half + pad);
  const nearOSMBld = (x, z, pad) => bH.at(x, z).some((b) => x > b.x0 - pad && x < b.x1 + pad && z > b.z0 - pad && z < b.z1 + pad);
  const blocked = (x, z, pad) => inOSM(x, z, pad) || inParks(x, z, pad) || !onLandPt(x, z) || distToCoast(x, z) < 45 + pad || nearLine(x, z, pad + 4) || nearOSMBld(x, z, pad + 2);

  // ---- kara, deniz, meydan ----
  const shape = new THREE.Shape();
  LAND.forEach(([x, z], i) => { const cx = Math.max(-BND, Math.min(BND, x)), cz = Math.max(-BND, Math.min(BND, z)); i ? shape.lineTo(cx, cz) : shape.moveTo(cx, cz); });
  const landG = new THREE.ShapeGeometry(shape); landG.rotateX(Math.PI / 2);
  const land = new THREE.Mesh(landG, groundMat(0xb8ada2)); land.position.y = Y.land; land.name = 'Kara'; land.receiveShadow = true; group.add(land);
  const seaMat = new THREE.MeshStandardMaterial({ color: 0x2c5878, roughness: 0.16, metalness: 0.0, envMapIntensity: 1.0 });
  seaMat.onBeforeCompile = (sh) => {   // dünya koordinatlı iki katmanlı dalga normali (UV gerekmez)
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSeaW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vSeaW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSeaW;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec2 p = vSeaW.xz;
          float d = length(vSeaW - cameraPosition);
          float a = 0.05 * (1.0 - smoothstep(400.0, 4000.0, d));
          vec2 w = p + 18.0 * vec2(sin(p.y * 0.0047), cos(p.x * 0.0053));   // yönleri bükerek düz şeritleri kır
          vec2 g = vec2(sin(w.x * 0.031 + w.y * 0.017) + 0.6 * sin(w.x * 0.083 - w.y * 0.061) + 0.35 * sin(w.x * 0.17 + w.y * 0.13),
                        cos(w.y * 0.029 - w.x * 0.013) + 0.6 * cos(w.y * 0.071 + w.x * 0.052) + 0.35 * cos(w.y * 0.19 - w.x * 0.11));
          normal = normalize(normal + (viewMatrix * vec4(g.x * a, 0.0, g.y * a, 0.0)).xyz); }`);
  };
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(BND * 4, BND * 4).rotateX(-Math.PI / 2), seaMat);
  sea.position.y = -1.5; sea.name = 'Deniz'; group.add(sea);

  // ---- OSM alanları ----
  const areaCol = { park: 0x6b9450, water: 0x4f7f95, parking: 0x5a5d62, pitch: 0x4f9a4c, construction: 0xb59f80, stadium: 0xc8c4bb };
  const areaY = { stadium: Y.plaza, construction: Y.area, parking: Y.area + 0.02, park: Y.area + 0.03, pitch: Y.area + 0.05, water: Y.area + 0.06 };
  const byKind = {};
  OSM.areas.forEach((a) => {
    // stadyumun içindeki alanlar (ana saha vb.) atlanır: çim ve çizgiler stadyum modelinden gelir
    if (a.k !== 'stadium' && stadiumArea) { const cx = a.p.reduce((s, q) => s + q[0], 0) / a.p.length, cz = a.p.reduce((s, q) => s + q[1], 0) / a.p.length; if (inPolyPts(cx, cz, stadiumArea.p)) return; }
    (byKind[a.k] ||= []).push(polyGeo(a.p, areaY[a.k]));
  });
  parks.forEach((p) => { if (p.kind === 'poly') (byKind.park ||= []).push(polyGeo(p.pts, areaY.park)); else (byKind.park ||= []).push(new THREE.CircleGeometry(p.r, 48).rotateX(-Math.PI / 2).translate(p.x, areaY.park, p.z)); });
  Object.entries(byKind).forEach(([k, gs]) => { const m = new THREE.Mesh(mergeGeometries(gs.map((g) => { g.deleteAttribute('uv'); return g; })), groundMat(areaCol[k])); m.name = `Alan_${k}`; m.receiveShadow = true; group.add(m); });

  // ---- yollar (OSM + temsili) ----
  const roadPos = [], footPos = [], bridgePos = [], linePos = [], gridPos = [];
  OSM.roads.forEach((r) => {
    const foot = r.c === 'footway' || r.c === 'cycleway' || r.c === 'path' || r.c === 'pedestrian';
    if (r.b) strip(r.p, r.w, Y.road + 6.5 * r.b, bridgePos);
    else strip(r.p, r.w, foot ? Y.foot : Y.road, foot ? footPos : roadPos);
    if (!r.b && r.w >= 10) strip(r.p, 0.35, Y.line, linePos);
  });
  roads.forEach((r) => { strip(r.pts, r.w, Y.road, roadPos); if (r.w >= 16) strip(r.pts, 0.5, Y.line, linePos); });
  // mahalle ızgaraları: dere batısında Moda/Osmanağa, doğusunda Bağdat Cd yönünde
  const creekX = (z) => { for (let i = 0; i < creek.length - 1; i++) { const [x0, z0] = creek[i], [x1, z1] = creek[i + 1]; if ((z >= z0 && z <= z1) || (z <= z0 && z >= z1)) return x0 + (x1 - x0) * (z - z0) / ((z1 - z0) || 1); } return z < 0 ? creek[0][0] : creek[creek.length - 1][0]; };
  const zones = [
    { ang: 0.14, test: (x, z) => x < creekX(z) },
    { ang: -0.38, test: (x, z) => x >= creekX(z) },
  ];
  const GX = 78, GZ = 62, EXT = 2300;
  const toWf = (ang) => { const ca = Math.cos(ang), sa = Math.sin(ang); return (u, v) => [u * ca - v * sa, u * sa + v * ca]; };
  zones.forEach((zone) => {
    const toW = toWf(zone.ang);
    const ok = (x, z) => zone.test(x, z) && !inOSM(x, z, 0) && !inParks(x, z) && onLandPt(x, z) && distToCoast(x, z) > 30 && !H.at(x, z).some((s) => s.half >= 9 && distSeg(x, z, s.a, s.b) < s.half) && Math.hypot(x, z) < EXT;
    for (let u = -EXT; u <= EXT; u += GX) for (let v = -EXT; v < EXT; v += 16) { const a = toW(u, v), b = toW(u, v + 16); if (ok(...a) && ok(...b)) strip([a, b], 8, Y.grid, gridPos); }
    for (let v = -EXT; v <= EXT; v += GZ) for (let u = -EXT; u < EXT; u += 16) { const a = toW(u, v), b = toW(u + 16, v); if (ok(...a) && ok(...b)) strip([a, b], 8, Y.grid, gridPos); }
  });
  mkMesh(gridPos, groundMat(0x7a7b7c), 'Sokaklar');
  mkMesh(roadPos, groundMat(0x4b4e53), 'Caddeler');
  mkMesh(footPos, groundMat(0xd3cdbf), 'Yaya_Yollari');
  mkMesh(linePos, new THREE.MeshBasicMaterial({ color: 0xd8d4c8 }), 'Yol_Cizgi');
  if (bridgePos.length) { const bm = mkMesh(bridgePos, new THREE.MeshLambertMaterial({ color: 0x8c8f94, side: DS }), 'Kopruler'); bm.castShadow = true; }

  // ---- demiryolu (OSM + uzantılar) ----
  const ballast = [], railLines = [];
  const offsetLine = (pts, o) => pts.map(([x, z], i) => { const j = Math.min(i, pts.length - 2); const dx = pts[j + 1][0] - pts[j][0], dz = pts[j + 1][1] - pts[j][1], l = Math.hypot(dx, dz) || 1; return [x - dz / l * o, z + dx / l * o]; });
  OSM.rails.forEach((r) => { strip(r, 4.6, Y.rail, ballast); [-0.72, 0.72].forEach((o) => strip(offsetLine(r, o), 0.12, Y.rail + 0.1, railLines)); });
  railExt.forEach((r) => { strip(r, 24, Y.rail, ballast); [-7.5, -3, 3, 7.5].forEach((t) => [-0.72, 0.72].forEach((o) => strip(offsetLine(r, t + o), 0.12, Y.rail + 0.1, railLines))); });
  mkMesh(ballast, groundMat(0x8a8276), 'Demiryolu');
  mkMesh(railLines, new THREE.MeshLambertMaterial({ color: 0x3a3a3a }), 'Raylar');

  // ---- dere ----
  const cr = []; strip(creek, 16, Y.area + 0.07, cr);
  mkMesh(cr, groundMat(0x4f7f95), 'Kurbagalidere');

  // ---- OSM binaları (gerçek izdüşüm, kat bilgisi varsa gerçek yükseklik) ----
  // Kadıköy cepheleri: krem, kum, hardal, somon, açık gri-mavi, eskimiş sıva (eski paletten biraz koyu ve çeşitli)
  const bPalette = [0xe6dccb, 0xd9cbb5, 0xcdbfa9, 0xc9b79c, 0xdcc5a4, 0xbfb6aa, 0xeae3d7, 0xc9a98a, 0xb9c0c6, 0xd7c1b6, 0xb9c7c0, 0xdccfa6, 0xc7a184, 0xa9b3bb, 0xd9b48f];
  const shade = (c, k) => col.set(c).multiplyScalar(k);
  const rcol = rng(4242);   // renk farkı ayrı tohumdan: yerleşim (rand sırası) değişmesin
  const osmGeos = [], col = new THREE.Color();
  const extras = [];
  OSM.buildings.forEach((b, bi) => {
    const s = new THREE.Shape(); b.p.forEach(([x, z], i) => i ? s.lineTo(x, -z) : s.moveTo(x, -z));
    const depth = b.k === 'roof' ? 0.5 : b.h;
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false });
    g.rotateX(-Math.PI / 2); g.translate(0, (b.k === 'roof' ? 4 : 0) + Y.land, 0); g.deleteAttribute('uv');
    const c = b.k === 'mosque' ? 0xeee8dc : b.n.startsWith('Fenerium') ? 0xb8bcc2 : bPalette[(bi * 7) % bPalette.length];
    shade(c, 0.9 + 0.14 * rcol()); const n = g.attributes.position.count, ca = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { ca[i * 3] = col.r; ca[i * 3 + 1] = col.g; ca[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
    osmGeos.push(g.index ? g.toNonIndexed() : g);
    if (b.k === 'mosque') {
      const cx = b.p.reduce((a, q) => a + q[0], 0) / b.p.length, cz = b.p.reduce((a, q) => a + q[1], 0) / b.p.length;
      extras.push({ cx, cz, p: b.p });
    }
  });
  const osmWin = windowMaterial(true);
  const osmMesh = new THREE.Mesh(mergeGeometries(osmGeos), osmWin); osmMesh.name = 'Binalar_OSM'; osmMesh.castShadow = true; osmMesh.receiveShadow = true; group.add(osmMesh);
  // Zühtüpaşa Camii: kubbe + minare
  const stoneW = new THREE.MeshLambertMaterial({ color: 0xeee8dc }), lead = new THREE.MeshLambertMaterial({ color: 0x7d8288 });
  extras.forEach(({ cx, cz, p }) => {
    const dome = new THREE.Mesh(new THREE.SphereGeometry(6, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), lead); dome.position.set(cx, Y.land + 11, cz);
    const far = p.reduce((m, q) => (Math.hypot(q[0] - cx, q[1] - cz) > Math.hypot(m[0] - cx, m[1] - cz) ? q : m), p[0]);
    const mx = cx + (far[0] - cx) * 0.8, mz = cz + (far[1] - cz) * 0.8;
    const mn = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.3, 28, 12), stoneW); mn.position.set(mx, Y.land + 14, mz);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3, 5, 12), lead); cone.position.set(mx, Y.land + 30.5, mz);
    [dome, mn, cone].forEach((m) => { m.name = 'Zuhtupasa_Camii'; m.castShadow = true; group.add(m); });
  });
  // heykeller (Yoğurtçu Parkı)
  const statueMat = new THREE.MeshLambertMaterial({ color: 0x6b6862 });
  OSM.statues.forEach(([x, z]) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.1, 3.5, 10), statueMat); m.position.set(x, Y.land + 1.75, z); m.name = 'Heykel'; group.add(m); });

  // ---- temsili apartman adaları (bitişik nizam) ----
  const roofPalette = [0xb35a3a, 0xa64f33, 0xbf6a47, 0x9c4a30];
  const blds = [], roofs = [];
  zones.forEach((zone) => {
    const toW = toWf(zone.ang);
    for (let u = -EXT; u < EXT; u += GX) for (let v = -EXT; v < EXT; v += GZ) {
      const [wx, wz] = toW(u + GX / 2, v + GZ / 2);
      if (!zone.test(wx, wz) || Math.hypot(wx, wz) > EXT) continue;
      const iw = GX - 13, id = GZ - 13, dep = 12 + rand() * 3;
      const edges = [
        { u0: u + 6.5, v0: v + 6.5, du: 1, dv: 0, len: iw, nu: 0, nv: 1 },
        { u0: u + 6.5, v0: v + 6.5 + id, du: 1, dv: 0, len: iw, nu: 0, nv: -1 },
        { u0: u + 6.5, v0: v + 6.5 + dep, du: 0, dv: 1, len: id - 2 * dep, nu: 1, nv: 0 },
        { u0: u + 6.5 + iw, v0: v + 6.5 + dep, du: 0, dv: 1, len: id - 2 * dep, nu: -1, nv: 0 },
      ];
      const tall = Math.hypot(wx, wz) < 900 ? 1 : 0.85;
      edges.forEach((e) => {
        let t = 0;
        while (t < e.len - 4) {
          const seg = Math.min(e.len - t, 9 + rand() * 9);
          const [x, z] = toW(e.u0 + e.du * (t + seg / 2) + e.nu * dep / 2, e.v0 + e.dv * (t + seg / 2) + e.nv * dep / 2);
          t += seg;
          if (blocked(x, z, 3) || rand() < 0.04) continue;
          const floors = Math.round((5 + rand() * 4) * tall) + (rand() < 0.05 ? 4 : 0);
          const h = floors * 3.0 + 1;
          const w = e.du ? seg - 0.2 : dep, d = e.du ? dep : seg - 0.2;
          blds.push({ x, z, w, d, h, ang: zone.ang, c: bPalette[Math.floor(rand() * bPalette.length)] });
          if (rand() < 0.22) roofs.push({ x, z, w, d, h, ang: zone.ang, c: roofPalette[Math.floor(rand() * roofPalette.length)] });
          else if (rand() < 0.35) roofs.push({ x, z, w: w * 0.4, d: d * 0.35, h, ang: zone.ang, box: true });
        }
      });
    }
  });
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v3 = new THREE.Vector3(), sc = new THREE.Vector3(), Yax = new THREE.Vector3(0, 1, 0);
  const boxG = new THREE.BoxGeometry(1, 1, 1); boxG.translate(0, 0.5, 0);
  const wmat = windowMaterial(false);
  const bMesh = new THREE.InstancedMesh(boxG, wmat, blds.length); bMesh.name = 'Binalar';
  blds.forEach((b, i) => { q.setFromAxisAngle(Yax, -b.ang); m4.compose(v3.set(b.x, Y.land, b.z), q, sc.set(b.w, b.h, b.d)); bMesh.setMatrixAt(i, m4); bMesh.setColorAt(i, shade(b.c, 0.88 + 0.16 * rcol())); });
  group.add(bMesh);
  const hips = roofs.filter((r) => !r.box), tops = roofs.filter((r) => r.box);
  const roofG = new THREE.ConeGeometry(0.7071, 1, 4, 1); roofG.rotateY(Math.PI / 4); roofG.translate(0, 0.5, 0);
  const rMesh = new THREE.InstancedMesh(roofG, new THREE.MeshLambertMaterial({ color: 0xffffff }), hips.length); rMesh.name = 'Kiremit_Catilar';
  hips.forEach((b, i) => { q.setFromAxisAngle(Yax, -b.ang); m4.compose(v3.set(b.x, Y.land + b.h, b.z), q, sc.set(b.w, 2.6, b.d)); rMesh.setMatrixAt(i, m4); rMesh.setColorAt(i, col.set(b.c)); });
  group.add(rMesh);
  const tMeshTop = new THREE.InstancedMesh(boxG, new THREE.MeshLambertMaterial({ color: 0xd4d5d6 }), tops.length); tMeshTop.name = 'Cati_Kat';
  tops.forEach((b, i) => { q.setFromAxisAngle(Yax, -b.ang); m4.compose(v3.set(b.x, Y.land + b.h, b.z), q, sc.set(b.w, 2.6, b.d)); tMeshTop.setMatrixAt(i, m4); });
  group.add(tMeshTop);

  // ---- simge yapılar ----
  const pierMat = new THREE.MeshLambertMaterial({ color: 0xe4e1da });
  const piers = [];
  for (let i = 0; i < 8; i++) { const x = 70 + i * 36; const g = new THREE.BoxGeometry(3, 1.2, 150); g.translate(x, -0.9, 1240); piers.push(g); }
  const bw = new THREE.BoxGeometry(10, 2.6, 300); bw.rotateY(0.25); bw.translate(20, -0.4, 1330); piers.push(bw);
  const ferryPier = new THREE.BoxGeometry(90, 2, 26); ferryPier.translate(-1205, -0.6, -580); piers.push(ferryPier);
  const pm = new THREE.Mesh(mergeGeometries(piers), pierMat); pm.name = 'Iskeleler'; group.add(pm);
  const boatG = new THREE.BoxGeometry(4, 1.6, 12); boatG.translate(0, 0.2, 0);
  const nB = 230, boats = new THREE.InstancedMesh(boatG, new THREE.MeshLambertMaterial({ color: 0xffffff }), nB); boats.name = 'Tekneler';
  for (let i = 0; i < nB; i++) {
    const pi = Math.floor(rand() * 7), side = rand() < .5 ? -1 : 1;
    sc.set(0.8 + rand() * 0.6, 1, 0.7 + rand() * 0.8); q.identity();
    m4.compose(v3.set(70 + pi * 36 + side * 8.5, -0.9, 1175 + rand() * 135), q, sc); boats.setMatrixAt(i, m4);
  }
  group.add(boats);
  const ferryMat = [new THREE.MeshLambertMaterial({ color: 0xf4f4f2 }), new THREE.MeshLambertMaterial({ color: 0x24324f })];
  [[-1520, -260, 0.6], [-1700, 420, -0.9], [-1450, -900, 1.4]].forEach(([x, z, r]) => {
    const f = new THREE.Group(); f.name = 'Vapur';
    const hull = new THREE.Mesh(new THREE.BoxGeometry(12, 3, 62), ferryMat[0]); hull.position.y = 0.5;
    const band = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.8, 62.2), ferryMat[1]); band.position.y = -0.6;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(10, 2.6, 44), ferryMat[0]); deck.position.y = 3.3;
    const chim = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 3, 12), ferryMat[1]); chim.position.y = 6;
    f.add(hull, band, deck, chim); f.position.set(x, -1, z); f.rotation.y = r; group.add(f);
  });
  const hp = new THREE.Group(); hp.name = 'Haydarpasa_Gari';
  const stone = new THREE.MeshLambertMaterial({ color: 0xcdbfa5 }), tile = new THREE.MeshLambertMaterial({ color: 0xa54e33 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(36, 24, 110), stone); body.position.y = 12; hp.add(body);
  [-46, 46].forEach((z) => { const t = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 34, 6), stone); t.position.set(0, 17, z); const r = new THREE.Mesh(new THREE.ConeGeometry(10.5, 12, 6), tile); r.position.set(0, 40, z); hp.add(t, r); });
  const hr = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 4), tile); hr.scale.set(30, 9, 78); hr.rotation.y = Math.PI / 4; hr.position.y = 28.5; hp.add(hr);
  hp.position.set(-1560, 0, -1010); hp.rotation.y = 0.5; group.add(hp);
  const white = new THREE.MeshLambertMaterial({ color: 0xf1efe9 });
  const lh = new THREE.Group(); lh.name = 'Fenerbahce_Feneri';
  const lhs = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 2.6, 20, 20), white); lhs.position.y = 10;
  const lht = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.0, 3, 20), new THREE.MeshLambertMaterial({ color: 0xc8352b })); lht.position.y = 21.5;
  lh.add(lhs, lht); lh.position.set(525, 0, 2455); group.add(lh);

  // ---- ağaçlar ----
  const trees = [];
  const okTree = (x, z) => onLandPt(x, z) && !(stadiumArea && inPolyPts(x, z, stadiumArea.p)) && !nearLine(x, z, 1.5) && !nearOSMBld(x, z, 1);
  OSM.areas.filter((a) => a.k === 'park').forEach((a) => {
    const xs = a.p.map((p) => p[0]), zs = a.p.map((p) => p[1]); const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const n = Math.min(400, Math.round((x1 - x0) * (z1 - z0) / 90));
    for (let i = 0; i < n; i++) { const x = x0 + rand() * (x1 - x0), z = z0 + rand() * (z1 - z0); if (inPolyPts(x, z, a.p) && okTree(x, z)) trees.push([x, z]); }
  });
  parks.forEach((p) => {
    for (let i = 0; i < 450; i++) {
      let x, z;
      if (p.kind === 'circle') { const a = rand() * Math.PI * 2, r = Math.sqrt(rand()) * p.r; x = p.x + Math.cos(a) * r; z = p.z + Math.sin(a) * r; }
      else { const xs = p.pts.map((t) => t[0]), zs = p.pts.map((t) => t[1]); x = Math.min(...xs) + rand() * (Math.max(...xs) - Math.min(...xs)); z = Math.min(...zs) + rand() * (Math.max(...zs) - Math.min(...zs)); if (!inPolyPts(x, z, p.pts)) continue; }
      if (rand() < 0.6 && onLandPt(x, z)) trees.push([x, z]);
    }
  });
  const lineTrees = (pts, off, step) => { for (let i = 0; i < pts.length - 1; i++) { const [x0, z0] = pts[i], [x1, z1] = pts[i + 1]; const l = Math.hypot(x1 - x0, z1 - z0) || 1; const nx = -(z1 - z0) / l, nz = (x1 - x0) / l; for (let t = 0; t < l; t += step) [-1, 1].forEach((s) => { const x = x0 + (x1 - x0) * t / l + nx * s * off, z = z0 + (z1 - z0) * t / l + nz * s * off; if (okTree(x, z)) trees.push([x, z]); }); } };
  roads.forEach((r) => lineTrees(r.pts, r.w / 2 + 3.5, 11));
  OSM.roads.forEach((r) => { if (r.w >= 10 && !r.b) lineTrees(r.p, r.w / 2 + 2.5, 12); });
  lineTrees(creek, 13, 9);
  const treeG = new THREE.IcosahedronGeometry(1, 0); treeG.translate(0, 1.2, 0);
  const tMesh = new THREE.InstancedMesh(treeG, new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), trees.length); tMesh.name = 'Agaclar';
  const tcols = [0x4f7a3a, 0x5d8a42, 0x466d33, 0x6b934c];
  trees.forEach(([x, z], i) => { const s = 2.6 + rand() * 3; q.identity(); m4.compose(v3.set(x, Y.land, z), q, sc.set(s, s * 1.1, s)); tMesh.setMatrixAt(i, m4); tMesh.setColorAt(i, col.set(tcols[i % 4])); });
  group.add(tMesh);

  // ---- araçlar (bol sarı taksi) ----
  const cars = [];
  const addCars = (pts, w, y, oneway) => {
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1]; const l = Math.hypot(x1 - x0, z1 - z0); if (l < 8) continue; const dx = (x1 - x0) / l, dz = (z1 - z0) / l;
      const lanes = Math.max(1, Math.floor(w / 3.3));
      for (let t = 4; t < l - 4; t += 8 + rand() * 22) {
        const lane = (Math.floor(rand() * lanes) - (lanes - 1) / 2) * 3.2;
        cars.push([x0 + dx * t - dz * lane, z0 + dz * t + dx * lane, Math.atan2(dx, dz), y]);
      }
    }
  };
  roads.forEach((r) => addCars(r.pts, r.w, Y.road));
  OSM.roads.forEach((r) => { if (r.w >= 7) addCars(r.p, r.w, Y.road + 6.5 * r.b); });
  OSM.areas.filter((a) => a.k === 'parking').forEach((a) => {
    const xs = a.p.map((p) => p[0]), zs = a.p.map((p) => p[1]);
    for (let x = Math.min(...xs) + 3; x < Math.max(...xs) - 3; x += 2.7) for (let z = Math.min(...zs) + 3; z < Math.max(...zs) - 3; z += 5.6) if (rand() < 0.7 && inPolyPts(x, z, a.p)) cars.push([x, z, 0, areaY.parking]);
  });
  const carG = new THREE.BoxGeometry(1.9, 1.45, 4.4); carG.translate(0, 0.72, 0);
  const cMesh = new THREE.InstancedMesh(carG, new THREE.MeshLambertMaterial({ color: 0xffffff }), cars.length); cMesh.name = 'Araclar';
  const ccols = [0xf2c21a, 0xf2c21a, 0xffffff, 0xd9dcdf, 0x2a2d33, 0x8d939b, 0xffffff, 0x3a4f78, 0x9b2a2a];
  cars.forEach(([x, z, yaw, y], i) => { q.setFromAxisAngle(Yax, yaw); m4.compose(v3.set(x, y, z), q, sc.set(1, 1, 1)); cMesh.setMatrixAt(i, m4); cMesh.setColorAt(i, col.set(ccols[Math.floor(rand() * ccols.length)])); });
  group.add(cMesh);

  // ---- ufuk: Adalar (gerçek uzaklıklarda) ve tarihi yarımada ----
  if (!opts.noHorizon) {
    const hazeMat = new THREE.MeshLambertMaterial({ color: 0x9fb0ab, fog: false }), cityHaze = new THREE.MeshLambertMaterial({ color: 0xb4b6b8, fog: false });
    const hill = (x, z, sx, sy, sz, name, mat = hazeMat) => { const g = new THREE.SphereGeometry(1, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2); const m = new THREE.Mesh(g, mat); m.scale.set(sx, sy, sz); m.position.set(x, -1.5, z); m.name = name; group.add(m); };
    hill(1100, 8700, 700, 115, 520, 'Kinaliada'); hill(2800, 11800, 800, 165, 650, 'Burgazada');
    hill(4600, 12600, 1300, 136, 900, 'Heybeliada'); hill(7200, 14200, 1800, 200, 1300, 'Buyukada');
    hill(-5200, -1800, 1500, 60, 2600, 'Tarihi_Yarimada', cityHaze);
  }
  return { group: root, windowMats: [wmat, osmWin] };
}

// Gökyüzü: tepe–ufuk geçişi + güneş yönünde hale ve ufuk ışıması (gün batımı) + güneş diski.
// Renkler uygulamada güneşin yüksekliğine göre ayarlanır (skyState).
export function skyDome() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    uniforms: {
      top: { value: new THREE.Color(0x6f9fd6) }, bottom: { value: new THREE.Color(0xdfe8ef) }, ground: { value: new THREE.Color(0x8a8f96) },
      sunDir: { value: new THREE.Vector3(0, 1, 0) }, sunCol: { value: new THREE.Color(0xffffff) }, glow: { value: 0 }, disc: { value: 0 },
    },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform vec3 ground; uniform vec3 sunDir; uniform vec3 sunCol; uniform float glow; uniform float disc;
      varying vec3 vP;
      void main(){
        vec3 d = normalize(vP);
        float h = d.y;
        vec3 c = mix(bottom, top, pow(clamp(h * 1.6, 0.0, 1.0), 0.62));
        c = mix(c, ground, smoothstep(0.0, -0.06, h));
        float mu = max(dot(d, sunDir), 0.0);
        float band = exp(-abs(h - 0.02) * 10.0) * pow(mu, 3.0);
        c += sunCol * glow * (0.28 * pow(mu, 6.0) + 0.55 * pow(mu, 48.0) + 0.75 * band);
        c += sunCol * disc * smoothstep(0.99955, 0.99975, mu);
        c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
        gl_FragColor = vec4(max(c, 0.0), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(30000, 32, 16), mat); m.name = 'Gokyuzu'; m.renderOrder = -10; m.frustumCulled = false;
  return m;
}

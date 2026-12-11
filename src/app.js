// ---------------- Uygulama ----------------
// Akış: stadyum → tribün → blok → koltuk (→ loca). Her geçiş kesintisiz kamera uçuşudur.
const $ = (id) => document.getElementById(id);
const QS = (() => { try { return new URLSearchParams(location.search); } catch (e) { return new URLSearchParams(); } })();
let LANG = pickLang(QS);
const t = (k, ...a) => { const d = I18N[LANG], v = d && d[k] !== undefined ? d[k] : I18N.tr[k]; return typeof v === 'function' ? v(...a) : v; };
const loc = () => LANGS[LANG];
const P = PARAMS;
const NORTH_PHI = CFG.north === 'osm' ? OSM.phi : CFG.north;   // stat ekseninin coğrafi yönü
const layout = computeLayout(P);
const data = buildSeats(P, layout);
const { seats, blocks } = data;
const V3 = THREE.Vector3;
const coarse = matchMedia('(pointer: coarse)').matches;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

const canvas = $('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;   // gölge haritası yalnızca güneş değişince yeniden hesaplanır

const scene = new THREE.Scene();
const sky = skyDome(); scene.add(sky);
scene.fog = new THREE.Fog(0xe9dfd0, 1400, 11000);
// Gökyüzü ve ışık paleti güneşin yüksekliğine (derece) göre: gece → mavi saat → gün batımı → altın saat → öğle.
// Değerler ekranda görünen renklerdir; aralarında doğrusal geçilir.
const SKY_KEYS = [
  { el: -14, top: 0x03060e, bottom: 0x0a1222, sun: 0x000000, glow: 0, fog: 0x0a1222 },
  { el: -7, top: 0x0b1730, bottom: 0x26304a, sun: 0x5a4a78, glow: 0.18, fog: 0x1f2840 },
  { el: -2.5, top: 0x1d3361, bottom: 0x9c6a62, sun: 0xff6a3a, glow: 0.55, fog: 0x6b5560 },
  { el: 1.5, top: 0x35588f, bottom: 0xef9a5c, sun: 0xff8a3c, glow: 0.95, fog: 0xd99a72 },
  { el: 8, top: 0x4b7cbd, bottom: 0xf0c89c, sun: 0xffbd78, glow: 0.6, fog: 0xe8cdb0 },
  { el: 20, top: 0x4984c9, bottom: 0xe2e3dc, sun: 0xffe8c8, glow: 0.32, fog: 0xe2ddd2 },
  { el: 50, top: 0x3d7cc9, bottom: 0xd3e2ee, sun: 0xffffff, glow: 0.22, fog: 0xd8e1e8 },
];
const _ca = new THREE.Color(), _cb = new THREE.Color();
function skyState(elDeg) {
  let i = 0; while (i < SKY_KEYS.length - 2 && elDeg > SKY_KEYS[i + 1].el) i++;
  const a = SKY_KEYS[i], b = SKY_KEYS[i + 1], t = THREE.MathUtils.clamp((elDeg - a.el) / (b.el - a.el), 0, 1);
  const mix = (k) => _ca.set(a[k]).lerp(_cb.set(b[k]), t).clone();
  return { top: mix('top'), bottom: mix('bottom'), sun: mix('sun'), fog: mix('fog'), glow: a.glow + (b.glow - a.glow) * t };
}
// yansımalar için ortam haritası gökyüzünün kendisinden üretilir (saat değişince yenilenir)
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene(); envScene.add(new THREE.Mesh(sky.geometry, sky.material));
let envRT = null;
function rebuildEnv() { const rt = pmrem.fromScene(envScene, 0.035, 1, 40000);scene.environment = rt.texture; if (envRT) envRT.dispose(); envRT = rt; }

const struct = buildStructure(P, layout, data);
scene.add(struct.group);
const env = CFG.surroundings === 'kadikoy' ? buildSurroundings(P, layout) : buildPlainSurroundings(P, layout);
scene.add(env.group);

// ---------- görünüm: PBR malzeme, prosedürel ayrıntı, önceden hesaplanmış ortam gölgesi ----------
// Ayrıntılar dünya koordinatlı gürültüyle üretilir (UV gerekmez) ve uzaklaştıkça söner (titreşim olmasın).
const NOISE_GLSL = `
float vh3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vn3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(vh3(i), vh3(i + vec3(1,0,0)), f.x), mix(vh3(i + vec3(0,1,0)), vh3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(vh3(i + vec3(0,0,1)), vh3(i + vec3(1,0,1)), f.x), mix(vh3(i + vec3(0,1,1)), vh3(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm3(vec3 p){ return 0.5 * vn3(p) + 0.25 * vn3(p * 2.03) + 0.125 * vn3(p * 4.01) + 0.0625 * vn3(p * 8.05); }`;
// opts: detay (ölçek m⁻¹, renk genliği, pürüz genliği, sönme mesafesi), ao (aAO özniteliği ortam ışığını kısar), grass (saha çimi)
// gece tribün aydınlatması (çatı altı lambaları, projektör saçılımı): yalnızca tribün betonu, merdivenler ve koltuklara
// eklenen sabit bir ışık; sahneye ışık eklemez, böylece çatı, şehir ve deniz etkilenmez
const STAND_FILL = { value: 0 };
function lookShader(mat, opts) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vLkW;${opts.ao ? '\nattribute float aAO; varying float vLkAO;' : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 lw = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            lw = instanceMatrix * lw;
          #endif
          vLkW = (modelMatrix * lw).xyz; }${opts.ao ? '\n        vLkAO = aAO;' : ''}`);
    let f = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vLkW;${opts.ao ? ' varying float vLkAO; uniform float uStandFill;' : ''}\n${NOISE_GLSL}`);
    const det = opts.detail;
    f = f.replace('#include <color_fragment>', `#include <color_fragment>
      float lkD = length(vLkW - cameraPosition);
      float lkN = 0.5;
      ${det ? `lkN = fbm3(vLkW * ${det.scale.toFixed(3)});
      float lkF = 1.0 - smoothstep(${(det.fade * 0.35).toFixed(1)}, ${det.fade.toFixed(1)}, lkD);
      diffuseColor.rgb *= 1.0 + ${det.amp.toFixed(3)} * (lkN - 0.5) * 2.0 * lkF;` : ''}
      ${opts.grass ? `{ float gf = 1.0 - smoothstep(18.0, 95.0, lkD);
        float blades = vn3(vec3(vLkW.x * 11.0, 0.0, vLkW.z * 2.6)) * 0.6 + vn3(vec3(vLkW.x * 23.0, 1.7, vLkW.z * 23.0)) * 0.4;
        float clump = fbm3(vec3(vLkW.x * 0.35, 0.0, vLkW.z * 0.35));
        diffuseColor.rgb *= 1.0 + (0.20 * (blades - 0.5) + 0.12 * (clump - 0.5)) * gf + 0.05 * (clump - 0.5); }` : ''}`);
    if (det && det.rough) f = f.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor + ${det.rough.toFixed(3)} * (lkN - 0.5), 0.04, 1.0);`);
    if (opts.ao) f = f.replace('#include <aomap_fragment>', `#include <aomap_fragment>
      reflectedLight.indirectDiffuse *= vLkAO; reflectedLight.indirectSpecular *= vLkAO;
      reflectedLight.indirectDiffuse += diffuseColor.rgb * uStandFill * (0.6 + 0.4 * vLkAO);`);
    if (opts.ao) sh.uniforms.uStandFill = STAND_FILL;
    sh.fragmentShader = f;
  };
  const prevKey = mat.customProgramCacheKey ? mat.customProgramCacheKey.bind(mat) : () => '';
  const key = JSON.stringify(opts);
  mat.customProgramCacheKey = () => prevKey() + '|look' + key;
  mat.needsUpdate = true;
  return mat;
}
// Lambert → Standard (renk, doku, yüz, saydamlık ve kendinden ışıma korunur)
function toStandard(m, roughness, metalness = 0, extra = {}) {
  const n = new THREE.MeshStandardMaterial({
    color: m.color, map: m.map || null, side: m.side, transparent: m.transparent, opacity: m.opacity,
    emissive: m.emissive || new THREE.Color(0), vertexColors: m.vertexColors, roughness, metalness, envMapIntensity: 0.5, ...extra,
  });
  n.name = m.name; return n;
}
// Gökyüzü görünürlüğü (ortam gölgesi): çatı ve üst kat tabanı modeline karşı yarımküre örneklemesi.
// Aynı model güneş/gölge hesabında da kullanılıyor (litAt); burada güneş yerine gökyüzünün her yönü sorulur.
const AO_DIRS = (() => {   // kosinüs ağırlıklı, sabit (her açılışta aynı) 28 yön
  const out = []; const N = 28, ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) { const u = (i + 0.5) / N, r = Math.sqrt(u), th = i * ga; out.push(new V3(r * Math.cos(th), Math.sqrt(1 - u), r * Math.sin(th))); }
  return out;
})();
function skyVis(x, y, z, tier) { let c = 0; for (const d of AO_DIRS) if (litAt(x, y, z, tier, d)) c++; return c / AO_DIRS.length; }
const aoCurve = (v) => 0.38 + 0.62 * Math.pow(v, 0.8);
function bakeAO(mesh, tier, lift = 0.25) {
  const pos = mesh.geometry.attributes.position, n = pos.count, ao = new Float32Array(n);
  const tierAt = typeof tier === 'function' ? tier : () => tier;
  for (let i = 0; i < n; i++) { const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i); ao[i] = aoCurve(skyVis(x, y + lift, z, tierAt(y))); }
  mesh.geometry.setAttribute('aAO', new THREE.BufferAttribute(ao, 1));
}
function upgradeLook() {
  const t0 = performance.now();
  const M = struct.mats;
  const swap = new Map();
  const concrete = (m, r) => lookShader(toStandard(m, r), { detail: { scale: 1.1, amp: 0.07, rough: 0.12, fade: 140 }, ao: true });
  swap.set(M.tread, concrete(M.tread, 0.9));
  swap.set(M.riser, concrete(M.riser, 0.86));
  swap.set(M.stair, lookShader(toStandard(M.stair, 0.62), { detail: { scale: 1.6, amp: 0.05, rough: 0.1, fade: 120 }, ao: true }));
  swap.set(M.wall, lookShader(toStandard(M.wall, 0.82), { detail: { scale: 0.7, amp: 0.06, rough: 0.1, fade: 220 } }));
  swap.set(M.steel, lookShader(toStandard(M.steel, 0.45, 0.55), { detail: { scale: 2.2, amp: 0.04, rough: 0.12, fade: 90 } }));
  swap.set(M.steelWhite, lookShader(toStandard(M.steelWhite, 0.38, 0.35), { detail: { scale: 2.2, amp: 0.03, rough: 0.1, fade: 90 } }));
  const aoTier = (name) => (/_Alt_/.test(name) ? 0 : /_Loca_/.test(name) ? 1 : 2);
  struct.group.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    const nm = swap.get(o.material); if (!nm) return;
    if (nm === swap.get(M.tread) || nm === swap.get(M.riser) || nm === swap.get(M.stair)) {
      // her mesh kendi AO özniteliğini taşır; merdivenler basamakların AO'sundan değil, kendi konumundan hesaplanır
      if (/^Tribun_/.test(o.name)) bakeAO(o, aoTier(o.name));
      else if (o.name === 'Merdivenler') bakeAO(o, (y) => (y < layout.hWalk + 0.5 ? 0 : 2));
      else if (o.name === 'Vomitori_Duvar') bakeAO(o, 2);
      else { o.material = toStandard(o.material, 0.85); return; }
    }
    o.material = nm;
  });
  // saha: mat çim, yakından çim dokusu
  const pitch = struct.group.getObjectByName('Saha');
  if (pitch) pitch.material = lookShader(toStandard(pitch.material, 0.96, 0, { envMapIntensity: 0.25 }), { grass: true });
  // koltuklar: göz noktasından gökyüzü görünürlüğü (renk değil ortam ışığı kısılır; renk/seçim boyaması bozulmaz)
  const sao = new Float32Array(seats.length);
  seats.forEach((s, i) => (sao[i] = aoCurve(skyVis(s.ex, s.ey - 0.5, s.ez, blocks[s.block].tier))));
  [seatMesh, seatMeshLow].forEach((m) => { m.geometry.setAttribute('aAO', new THREE.InstancedBufferAttribute(sao, 1)); lookShader(m.material, { ao: true }); });
  // loca boşluğu açılmış duvar ve loca cephesi de PBR (boşluk kesme kancası yeniden uygulanır)
  ['Duvarlar', 'Localar'].forEach((n) => { const o = struct.group.getObjectByName(n); if (o && o.material.isMeshLambertMaterial) { o.material = toStandard(o.material, 0.8); cutHoles(o); } });
  console.info('görünüm hazır', Math.round(performance.now() - t0), 'ms');
}
const roofMembrane = struct.group.getObjectByName('Cati_Membran');
const envMats = [];
env.group.traverse((o) => { if (!o.material) return; (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (m.color && !envMats.includes(m)) { m.userData.base = m.color.clone(); envMats.push(m); } }); });

// örnek VIP localar (tanımdaki loca tribünlerinin ortası) + ön duvarda cam boşluğu
const locas = CFG.loge.stands.map((si) => buildLocaInterior(P, layout, STANDS[si].seg, STANDS[si].name));
locas.forEach((l) => scene.add(l.group));
function cutHoles(mesh) {
  if (!mesh || !locas.length) return;
  const m = mesh.material.clone(), N = locas.length;
  const mins = locas.map((l) => l.hole.min), maxs = locas.map((l) => l.hole.max);
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uHoleMin = { value: mins }; sh.uniforms.uHoleMax = { value: maxs };
    sh.vertexShader = 'varying vec3 vHoleW;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vHoleW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = `varying vec3 vHoleW;\nuniform vec3 uHoleMin[${N}];\nuniform vec3 uHoleMax[${N}];\n` + sh.fragmentShader.replace('void main() {',
      `void main() {\n  for (int i = 0; i < ${N}; i++) { if (all(greaterThan(vHoleW, uHoleMin[i])) && all(lessThan(vHoleW, uHoleMax[i]))) discard; }`);
  };
  m.customProgramCacheKey = () => 'loca-hole-' + N;
  mesh.material = m;
}
cutHoles(struct.group.getObjectByName('Duvarlar'));
cutHoles(struct.group.getObjectByName('Localar'));

// koltuklar: parlak polipropilen (PBR) + genel görünüm için düşük poligonlu ikiz
const seatMesh = buildSeatMesh(data, true);
seatMesh.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0, envMapIntensity: 0.55 });
scene.add(seatMesh);
const seatMeshLow = new THREE.InstancedMesh(seatGeometryLow(), seatMesh.material, seats.length);
seatMeshLow.instanceMatrix = seatMesh.instanceMatrix; seatMeshLow.instanceColor = seatMesh.instanceColor;
seatMeshLow.boundingSphere = seatMesh.boundingSphere; seatMeshLow.receiveShadow = true; seatMeshLow.material = seatMesh.material.clone(); seatMeshLow.material.side = THREE.DoubleSide;
scene.add(seatMeshLow);
function seatLOD(high) { seatMesh.visible = high; seatMeshLow.visible = !high; }
const liveColors = seatMesh.instanceColor;
const baseArr = new Float32Array(liveColors.array);
const baseColors = new THREE.InstancedBufferAttribute(baseArr, 3);

// ışıklar: güneşin yönü ve gücü applySunLight() ile seçilen tarih/saate göre kurulur
const hemi = new THREE.HemisphereLight(0xe6efff, 0x6e6456, 1.9);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffdcb0, 3.4);
sun.position.set(-82, 118, -228);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -190, right: 190, top: 190, bottom: -190, near: 10, far: 700 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.5;
scene.add(sun);
// projektör ışığı: menzili stadyumla sınırlı spot ışıklar (yönlü ışık tüm şehri de aydınlatırdı)
const nightLights = [];
[[0, 1], [0, -1], [1, 0], [-1, 0]].forEach(([sx, sz]) => {
  const l = new THREE.SpotLight(0xf3f7ff, 0, 230, 1.15, 0.55, 0);
  l.position.set(sx * 64, layout.roof.y0 - 6, sz * 46); l.target.position.set(-sx * 10, 0, -sz * 8);
  scene.add(l, l.target); nightLights.push(l);
});

// seçili koltuk işaretçisi
const marker = new THREE.Group();
const pin = new THREE.Mesh(new THREE.ConeGeometry(0.9, 2.4, 20), new THREE.MeshBasicMaterial({ color: 0xff5a00 }));
pin.rotation.x = Math.PI; pin.position.y = 4.2;
const halo = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.4, 32), new THREE.MeshBasicMaterial({ color: 0xff5a00, side: THREE.DoubleSide, transparent: true, opacity: .85 }));
halo.rotation.x = -Math.PI / 2; halo.position.y = 0.9;
marker.add(pin, halo); scene.add(marker);

const camera = new THREE.PerspectiveCamera(50, 1, 0.08, 40000);
// genel görünüm: Fenerium (batı) tarafından, ikindi güneşini alan Maraton'a bakar
const HOME = { pos: new V3(-120, 240, -410), target: new V3(25, 0, 70) };
const homeScale = () => (camera.aspect < 0.8 ? 1.75 : 1);
camera.position.copy(HOME.pos);
const controls = new OrbitControls(camera, canvas);
controls.target.copy(HOME.target);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.maxPolarAngle = 1.48; controls.minDistance = 6; controls.maxDistance = 4200;
controls.update();

// ---------- örnek envanter (gerçek satış verisi değil; tohumlu, her açılışta aynı) ----------
const hash = (n) => { n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); n ^= n >>> 16; return (n >>> 0) / 4294967296; };
const BASE = Object.fromEntries(STANDS.map((st) => [st.short, st.price]));
const LOCA_PRICE = CFG.loge.price;
let LIVE = false;   // bilet sisteminden gerçek veri geldi mi (gömülü kullanımda)
const byTier = {};
blocks.forEach((b) => (byTier[b.si + '-' + b.tier] ||= []).push(b));
blocks.forEach((b) => {
  const list = byTier[b.si + '-' + b.tier], k = list.indexOf(b), n = list.length;
  const c = n > 1 ? 1 - Math.abs(2 * k / (n - 1) - 1) : 1;
  let price = BASE[b.code][b.tier] * (0.8 + 0.32 * c);
  if (CFG.categoryPrices[b.cat] != null) price = CFG.categoryPrices[b.cat];
  const step = price >= 1000 ? 50 : price >= 100 ? 5 : 1;   // para birimine göre yuvarlama
  b.price = Math.round(price / step) * step;
  b.forSale = b.cat !== 'basin';
  b.occ = !b.forSale ? 1 : hash(b.id * 7919 + 17) < 0.07 ? 1 : 0.4 + 0.5 * hash(b.id * 31 + 5);
  b.free = 0;
});
const sold = new Uint8Array(seats.length);
seats.forEach((s, i) => {
  const b = blocks[s.block];
  const front = 1 - s.row / Math.max(1, b.rows.length - 1);
  const p = b.occ >= 1 ? 1.01 : Math.min(0.97, b.occ * (0.8 + 0.4 * front));
  sold[i] = hash(s.block * 100003 + s.row * 509 + (s.num >> 1)) < p ? 1 : 0;   // ikili gruplar halinde satılmış
  if (!sold[i]) b.free++;
});
let standInfo = [];
function computeStandInfo() {
  standInfo = STANDS.map((st, si) => {
    const bl = blocks.filter((b) => b.si === si && b.forSale && b.free > 0);
    return { free: bl.reduce((a, b) => a + b.free, 0), min: bl.length ? Math.min(...bl.map((b) => b.price)) : 0 };
  });
}
computeStandInfo();
let money = null;
function setMoney() {
  try { money = new Intl.NumberFormat(loc(), { style: 'currency', currency: CFG.currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0, minimumFractionDigits: 0 }); }
  catch (e) { money = new Intl.NumberFormat(loc(), { style: 'currency', currency: CFG.currency, maximumFractionDigits: 0, minimumFractionDigits: 0 }); }
}
setMoney();
const tl = (v) => money.format(Math.round(v));
const nf = (n) => n.toLocaleString(loc());

// ---------- güneş: statın gerçek konumu ve koltuk bazında güneş/gölge ----------
// Güneş konumu NOAA'nın sadeleştirilmiş formülüyle hesaplanır (±0,5° yeterli).
// Gölge yaklaşık bir modeldir: koltuğun göz noktasından güneşe giden ışın, çatının ön kenarı
// yüksekliğinde stadın açık ortasından geçiyorsa (ve üst kat tabanına çarpmıyorsa) koltuk güneştedir.
const GEO = CFG.geo;
function sunPos(ms) {
  const rad = Math.PI / 180, n = ms / 86400000 + 2440587.5 - 2451545.0;
  const L = (280.460 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * rad;
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad, eps = (23.439 - 0.0000004 * n) * rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = ((18.697374558 + 24.06570982441908 * n) % 24 + 24) % 24;
  const ha = (gmst * 15 + GEO.lon) * rad - ra, la = GEO.lat * rad;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { el, az: (az + 2 * Math.PI) % (2 * Math.PI) };
}
const localMs = (dateStr, min) => Date.parse(dateStr + 'T00:00:00Z') + (min - GEO.tz * 60) * 60000;
// coğrafi azimut/yükseklik -> stat (three) koordinatlarında güneşe doğru birim vektör
function sunDir(az, el) {
  const gx = Math.sin(az), gz = -Math.cos(az), c = Math.cos(NORTH_PHI), s = Math.sin(NORTH_PHI), h = Math.cos(el);
  return new V3((gx * c + gz * s) * h, Math.sin(el), (-gx * s + gz * c) * h);
}
// iç dikdörtgenden (alt kat ön duvarı) işaretli uzaklık: kase yolundaki d ile aynı ölçü
function sdRim(x, z) {
  const qx = Math.abs(x) - (P.inner.a - P.inner.r), qz = Math.abs(z) - (P.inner.b - P.inner.r);
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - P.inner.r;
}
const ROOF_Y = layout.roof.y0, ROOF_D0 = layout.roof.d0;
function litAt(ex, ey, ez, tier, d) {
  if (d.y <= 0.02) return false;
  if (tier < 2) {   // alt kat ve loca: üst kat tabanı (saçak) ışını kesiyor mu
    const t = (layout.ySoffit - ey) / d.y;
    if (t > 0) { const r = sdRim(ex + d.x * t, ez + d.z * t); if (r > layout.d0U - 0.6 && r < layout.upperEnd + 3) return false; }
  }
  const t = (ROOF_Y - ey) / d.y;
  return t > 0 && sdRim(ex + d.x * t, ez + d.z * t) < ROOF_D0;
}
const seatLit = (i, d) => { const s = seats[i]; return litAt(s.ex, s.ey, s.ez, blocks[s.block].tier, d); };
// göz kamaşması: güneş alçakta ve koltuğun baktığı yönün ±45° içinde
function glare(i, d, el) {
  if (el > 0.61) return false;
  const s = seats[i], fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), h = Math.hypot(d.x, d.z) || 1;
  return (fx * d.x + fz * d.z) / h > 0.707;
}
const MATCH_SAMPLES = 8;   // başlama + 105 dk boyunca 15 dakikada bir
const sunFrac = new Float32Array(seats.length), sunStart = new Uint8Array(seats.length);
const today = new Date(Date.now() + GEO.tz * 3600000).toISOString().slice(0, 10);
const SUN = { date: today, min: 960, map: false, el: 0, az: 0, dirs: [], els: [] };
function computeSun() {
  SUN.dirs = []; SUN.els = [];
  for (let k = 0; k < MATCH_SAMPLES; k++) { const sp = sunPos(localMs(SUN.date, SUN.min + 15 * k)); SUN.dirs.push(sunDir(sp.az, sp.el)); SUN.els.push(sp.el); if (!k) { SUN.el = sp.el; SUN.az = sp.az; } }
  for (let i = 0, n = seats.length; i < n; i++) {
    let c = 0;
    for (let k = 0; k < MATCH_SAMPLES; k++) if (SUN.els[k] > 0 && seatLit(i, SUN.dirs[k])) { c++; if (!k) sunStart[i] = 1; } else if (!k) sunStart[i] = 0;
    sunFrac[i] = c / MATCH_SAMPLES;
  }
  blocks.forEach((b) => { let a = 0; for (let i = b.seatStart; i < b.seatEnd; i++) a += sunFrac[i]; b.sun = a / Math.max(1, b.seatEnd - b.seatStart); });
}

upgradeLook();

// ---------- durum ----------
let mode = 'orbit';          // kamera: 'orbit' | 'seat' | 'anim'
let stage = 'stadium';       // akış: 'stadium' | 'stand' | 'block' | 'seat' | 'loca'
let focusSi = -1, focusBlk = -1;
let current = -1, locaIdx = -1;
const hov = { si: -1, blk: -1, seat: -1 };
let yaw = 0, pitch = 0, baseFov = 62;
let dirty = true;
let roofSeeThrough = false, roofTarget = 1;
const roofMat = struct.mats.roof;
const COL = { sold: new THREE.Color(0xb4b7bd), hov: new THREE.Color(0xff7a1a), hovSold: new THREE.Color(0xc79a7c), sel: new THREE.Color(0xff4d00) };

const SUN_C = [new THREE.Color(0x8fb6e0), new THREE.Color(0xf2e6c2), new THREE.Color(0xff9a1a)], _sc = new THREE.Color();
function sunColor(f, out) { return f <= 0.5 ? out.lerpColors(SUN_C[0], SUN_C[1], f * 2) : out.lerpColors(SUN_C[1], SUN_C[2], (f - 0.5) * 2); }
function recolor() {
  // dolu koltuklar (gri) yalnızca blok seçiliyken ve sadece o blokta; stat başka her yerde gerçek renklerinde
  const a = liveColors.array, sunMap = SUN.map && stage !== 'seat' && stage !== 'loca';
  for (let i = 0, n = seats.length; i < n; i++) {
    const s = seats[i], b = blocks[s.block];
    let c = null;
    if (sunMap) { sunColor(sunFrac[i], _sc); c = _sc; }
    if (stage === 'stadium' && b.si === hov.si) c = COL.hov;
    else if (stage === 'stand' && b.id === hov.blk) c = COL.hov;
    else if (stage === 'block' && b.id === focusBlk) {
      if (sold[i] || !b.forSale) c = COL.sold;
      if (i === hov.seat) c = sold[i] || !b.forSale ? COL.hovSold : COL.hov;
    }
    if (i === current && stage !== 'stadium') c = COL.sel;
    const j = i * 3;
    if (c) { a[j] = c.r; a[j + 1] = c.g; a[j + 2] = c.b; } else { a[j] = baseArr[j]; a[j + 1] = baseArr[j + 1]; a[j + 2] = baseArr[j + 2]; }
  }
  liveColors.needsUpdate = true; dirty = true;
}

function lookAngles(from, to) {
  const d = new V3().subVectors(to, from);
  return { yaw: Math.atan2(d.x, d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
}
function quatFrom(yawV, pitchV) {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(pitchV, yawV + Math.PI, 0, 'YXZ'));
}

// ---------- kamera uçuşları ----------
let anim = null;
function currentLook() {
  if (mode === 'orbit') return controls.target.clone();
  const dir = new V3(0, 0, -1).applyQuaternion(camera.quaternion);
  return camera.position.clone().addScaledVector(dir, 60);
}
// pos'a uçar ve look noktasına bakar; via: ara noktalar (Catmull-Rom), yoksa hafif kavisli Bezier
function fly(pos, look, { fov = 50, dur = 1900, via = null, lift = null } = {}) {
  return new Promise((resolve) => {
    const p0 = camera.position.clone(), dist = p0.distanceTo(pos);
    let path;
    if (via && via.length) path = new THREE.CatmullRomCurve3([p0, ...via, pos.clone()], false, 'centripetal');
    else {
      const c = p0.clone().lerp(pos, 0.5); c.y += lift ?? Math.min(70, dist * 0.16);
      path = new THREE.QuadraticBezierCurve3(p0, c, pos.clone());
    }
    if (anim && anim.resolve) anim.resolve(false);
    anim = { t0: performance.now(), dur: reduced ? 1 : dur, path, l0: currentLook(), l1: look.clone(), f0: camera.fov, f1: fov, resolve };
    mode = 'anim'; controls.enabled = false; hideTip();
  });
}
const _look = new V3();
function stepAnim(now) {
  // rAF zaman damgası, uçuşun başladığı andan biraz önce olabilir: negatif t Catmull-Rom'u bozar
  const k = Math.min(1, Math.max(0, (now - anim.t0) / anim.dur));
  const e = k * k * k * (k * (k * 6 - 15) + 10);                 // smootherstep: yumuşak kalkış ve iniş
  const el = Math.min(1, e * 1.15);                              // bakış hedefi biraz önden gider
  camera.position.copy(anim.path.getPoint(e));
  _look.lerpVectors(anim.l0, anim.l1, el);
  camera.lookAt(_look);
  camera.fov = anim.f0 + (anim.f1 - anim.f0) * e; camera.updateProjectionMatrix();
  if (k >= 1) { const r = anim.resolve; anim = null; r(true); }
}
function settleOrbit(target) {
  controls.target.copy(target); controls.enabled = true; mode = 'orbit'; controls.update(); dirty = true;
}
function settleSeat(eye, look) {
  const a = lookAngles(eye, look); yaw = a.yaw; pitch = a.pitch;
  camera.position.copy(eye); camera.quaternion.copy(quatFrom(yaw, pitch));
  mode = 'seat'; controls.enabled = false; dirty = true;
}
// koltuk/loca içinden çıkarken önce sahaya doğru açılan ara nokta (çatı ve tavandan geçmemek için)
function exitVia() {
  if (stage !== 'seat' && stage !== 'loca') return null;
  const p = camera.position, n = new V3(-p.x, 0, -p.z).normalize();
  return [p.clone().addScaledVector(n, stage === 'loca' ? 9 : 14).add(new V3(0, stage === 'loca' ? 1 : 6, 0))];
}

const wideFov = () => (camera.aspect < 0.8 ? 64 : 50);
function standView(si) {
  const L0 = standLen(P, si, 0), f = standPoint(P, si, 0, L0 / 2);
  const n = new V3(f.nx, 0, f.nz);
  const tgt = new V3(f.x, layout.hWalk + 1, f.z).addScaledVector(n, -layout.boxFront);
  const long = si % 2 === 0, k = Math.min(1.5, Math.max(1, 1.25 / camera.aspect));
  // dar (dikey) ekranda geri çekil ama karşı tribünün içine girme; bunun yerine yüksel
  const D = Math.min((long ? 92 : 78) * k, layout.boxFront + (long ? 2 * P.inner.b : 2 * P.inner.a) - 8);
  const pos = tgt.clone().addScaledVector(n, D).add(new V3(0, (long ? 30 : 27) + (k - 1) * 60, 0));
  return { pos, tgt };
}
function blockView(b) {
  const rows = layout.tiers[b.tier], rm = rows[Math.floor(rows.length / 2)];
  const tm = (standT(P, b.si, rm.d, ...b.B0) + standT(P, b.si, rm.d, ...b.B1)) / 2;
  const c = standPoint(P, b.si, rm.d, tm), n = new V3(c.nx, 0, c.nz);
  const tgt = new V3(c.x, rm.h + 0.6, c.z);
  const k = Math.min(1.4, Math.max(1, 1.1 / camera.aspect));
  const D = (b.tier === 2 ? 50 : b.tier === 1 ? 34 : 44) * k, H = b.tier === 2 ? 8 : b.tier === 1 ? 7 : 14;
  return { pos: tgt.clone().addScaledVector(n, D).add(new V3(0, H, 0)), tgt };
}

async function goStadium() {
  const via = exitVia();
  stage = 'stadium'; focusSi = -1; focusBlk = -1; hov.si = hov.blk = hov.seat = -1;
  seatLOD(false); recolor(); ui();
  marker.visible = false;   // uçuş sırasında koltuk işareti kameranın önüne düşmesin
  const k = homeScale();
  const pos = HOME.pos.clone().sub(HOME.target).multiplyScalar(k).add(HOME.target);
  if (await fly(pos, HOME.target, { fov: 50, dur: 2200, via })) { settleOrbit(HOME.target); marker.visible = current >= 0; }
}
async function goStand(si) {
  const via = exitVia();
  stage = 'stand'; focusSi = si; focusBlk = -1; hov.si = hov.blk = hov.seat = -1;
  seatLOD(false); recolor(); ui(); track('stand', { stand: STANDS[si].short });
  const v = standView(si);
  if (await fly(v.pos, v.tgt, { fov: wideFov(), dur: 2300, via })) settleOrbit(v.tgt);
}
async function goBlock(b, { select = false, seat = -1 } = {}) {
  const via = exitVia();
  stage = 'block'; focusSi = b.si; focusBlk = b.id; hov.si = hov.blk = hov.seat = -1;
  if (seat >= 0) setCurrent(seat); else if (select) setCurrent(bestSeat(b));
  seatLOD(true); recolor(); ui(); track('block', { block: blockKey(b) });
  const v = blockView(b);
  if (await fly(v.pos, v.tgt, { fov: wideFov(), dur: 1900, via })) settleOrbit(v.tgt);
}
async function enterSeat(i, dur = 1700) {
  if (!(i >= 0)) return;
  if (i !== current) setCurrent(i);
  const s = seats[i], eye = new V3(s.ex, s.ey, s.ez), look = new V3(0, 0, 0);
  const via = stage === 'loca' ? exitVia() : null;
  stage = 'seat'; focusSi = blocks[s.block].si; focusBlk = s.block; hov.seat = hov.blk = -1;
  seatLOD(true); recolor(); ui(); marker.visible = false;   // yaklaşırken işaret halkası görüşü kapatmasın
  track('seat_view', { seat: seatId(i) });
  if (await fly(eye, look, { fov: baseFov, dur, via, lift: mode === 'seat' ? 2 : null })) { settleSeat(eye, look); marker.visible = false; ui(); }
}
async function enterLoca(li) {
  const L = locas[li], look = new V3(0, 0, 0);
  const via = stage === 'seat' || stage === 'loca' ? exitVia() : [];
  if (stage === 'stadium') via.push(L.front.clone().multiplyScalar(0.25).setY(70));   // çatı açıklığının üstü
  via.push(L.front.clone().add(new V3(0, 2, 0)));
  locaIdx = li; stage = 'loca'; marker.visible = false; seatLOD(true); recolor(); ui();
  track('loca_view', { stand: STANDS[CFG.loge.stands[li]].short });
  thumbPending = true;
  if (await fly(L.eye, look, { fov: baseFov, dur: 2600, via })) settleSeat(L.eye, look);
}
function nearestLoca(i) {   // koltuğa en yakın örnek loca
  if (i < 0 || !locas.length) return 0;
  const s = seats[i]; let best = 0, bd = Infinity;
  locas.forEach((L, k) => { const d = Math.hypot(L.front.x - s.x, L.front.z - s.z); if (d < bd) { bd = d; best = k; } });
  return best;
}
const logeStandOf = (li) => CFG.loge.stands[li];

// ---------- seçim ve bilet ----------
function bestSeat(b) {
  const r0 = Math.floor(b.rows.length * 0.45);
  for (let dr = 0; dr < b.rows.length; dr++) {
    for (const r of [r0 + dr, r0 - dr]) {
      if (r < 0 || r >= b.rows.length) continue;
      const row = b.rows[r], mid = row.start + (row.count >> 1);
      for (let k = 0; k < row.count; k++) { const i = mid + (k % 2 ? -1 : 1) * Math.ceil(k / 2); if (i >= row.start && i < row.start + row.count && !sold[i]) return i; }
    }
  }
  return b.rows[r0].start + (b.rows[r0].count >> 1);
}
function setCurrent(i) {
  current = i; locaIdx = -1;
  const s = seats[i];
  marker.position.set(s.x, s.y, s.z);
  thumbPending = true;
  syncUrl(); post('seatview:seat', seatPayload(i));
}
function markerScale() {
  const k = stage === 'block' ? 0.45 : stage === 'stand' ? 0.8 : 1;
  marker.scale.setScalar(k); dirty = true;
}
function selectSeat(i, { fly: doFly = false, dur } = {}) {
  setCurrent(i); track('seat', { seat: seatId(i), block: blockKey(blocks[seats[i].block]), price: blocks[seats[i].block].price, free: !sold[i] });
  focusBlk = seats[i].block; focusSi = blocks[focusBlk].si;
  recolor(); ui();
  if (doFly) enterSeat(i, dur ?? (mode === 'seat' ? 800 : 1700));
}
function findSeat(blk, row, num) {
  const r = blk.rows[Math.max(0, Math.min(blk.rows.length - 1, row))];
  const n = Math.max(1, Math.min(r.count, num));
  return r.start + n - 1;
}

const fmt = (v, d = 1) => v.toLocaleString(loc(), { minimumFractionDigits: d, maximumFractionDigits: d });
function setQ(el, cls, txt) { el.className = 'q ' + cls; el.textContent = txt; }
function ui() { updatePanel(); updateCrumbs(); updateHint(); markerScale(); }
function updatePanel() {
  // locada koltuğa özgü ölçüler, yıl takvimi ve sıra/koltuk düğmeleri gizlenir (koltuğun değerleri yanıltıcı olur)
  const inLoca = stage === 'loca' && locaIdx >= 0;
  document.querySelectorAll('.ticket .metrics, .ticket .yearsun, .ticket .steppers').forEach((el) => { el.hidden = inLoca; });
  $('lPrice').textContent = LIVE ? t('price') : t('priceSample');
  $('btnUp').hidden = !locas.length;
  $('btnLink').hidden = inLoca;
  if (inLoca) {
    const L = locas[locaIdx], st = STANDS[logeStandOf(locaIdx)];
    $('sStand').textContent = t('lHead', L.label);
    $('lBlock').textContent = t('lType'); $('sBlock').textContent = t('lTypeV');
    $('lRow').textContent = t('lNo'); $('sRow').textContent = st.short[0] + '12';
    $('lSeat').textContent = t('lPeople'); $('sSeat').textContent = '8';
    $('sPrice').textContent = tl(LOCA_PRICE) + t('perPerson'); setQ($('sStatus'), 'ok', t('available'));
    $('thumbCap').textContent = t('thumbLoca');
    $('btnSeat').textContent = t('viewFromLoca'); $('btnUp').textContent = t('backToSeat'); $('btnUp').disabled = current < 0;
    drawYearSun();
    return;
  }
  if (current < 0) return;
  const s = seats[current], blk = blocks[s.block];
  const rw = layout.tiers[blk.tier][s.row];
  $('sStand').textContent = `${blk.stand} · ${t('tierLong')[blk.tier]}${blk.cat ? ' · ' + t('cat')[blk.cat] : ''}`;
  $('lBlock').textContent = t('block'); $('lRow').textContent = t('row'); $('lSeat').textContent = t('seat');
  $('sBlock').textContent = blk.letter; $('sRow').textContent = s.row + 1; $('sSeat').textContent = s.num;
  $('thumbCap').textContent = t('thumbSeat');
  if (!blk.forSale) { $('sPrice').textContent = '—'; setQ($('sStatus'), 'warn', t('closedView')); }
  else { $('sPrice').textContent = tl(blk.price); sold[current] ? setQ($('sStatus'), 'bad', t('soldView')) : setQ($('sStatus'), 'ok', t('free')); }
  $('btnSeat').textContent = stage === 'seat' ? t('viewFromSeat') + ' ✓' : t('viewFromSeat');
  const up = locas.length && blk.tier !== 1 && blk.forSale && !sold[current];
  $('btnUp').disabled = !up;
  if (up) { $('btnUp').textContent = t('upgrade'); const sm = document.createElement('small'); sm.textContent = '+' + tl(Math.max(0, LOCA_PRICE - blk.price)); $('btnUp').appendChild(sm); }
  else $('btnUp').textContent = blk.tier === 1 ? t('onLoge') : t('notForSale');
  $('btnCheckout').disabled = !blk.forSale || !!sold[current];
  const dist = Math.hypot(s.ex, s.ey, s.ez);
  $('mDist').textContent = `${fmt(dist, 0)} m`;
  $('mH').textContent = `${fmt(s.ey)} m`;
  if (rw.c == null) $('mC').innerHTML = `${t('cFront')} <span class="q ok">${t('cOpen')}</span>`;
  else {
    const cm = rw.c * 100, q = t('cQ');
    const [cls, txt] = cm >= 9 ? ['ok', q[0]] : cm >= 6 ? ['ok', q[1]] : cm >= 4 ? ['warn', q[2]] : ['bad', q[3]];
    $('mC').innerHTML = `${fmt(cm, 0)} cm <span class="q ${cls}">${txt}</span>`;
  }
  const covered = rw.d + P.eye.back >= layout.roof.d0;
  $('mRoof').innerHTML = covered ? t('yes') : `${t('no')} <span class="q warn">${t('openAir')}</span>`;
  $('mSunT').textContent = t('sunFrom', hhmm(SUN.min));
  if (SUN.el <= 0) $('mSun').innerHTML = `${t('sunSet')} <span class="q ok">${t('night')}</span>`;
  else {
    const pct = Math.round(sunFrac[current] * 100), g = sunStart[current] && glare(current, SUN.dirs[0], SUN.el);
    $('mSun').innerHTML = `${sunStart[current] ? t('sunStartIn') : t('sunStartOut')} · ${t('sunPct', pct)}` +
      (g ? ` <span class="chip-sun">${t('glare')}</span>` : pct >= 50 ? ` <span class="chip-sun">${t('sunny')}</span>` : ` <span class="q ok">${t('shade')}</span>`);
  }
  drawYearSun();
  const rowR = $('rowR'), seatR = $('seatR');
  rowR.max = blk.rows.length; rowR.value = s.row + 1;
  seatR.max = blk.rows[s.row].count; seatR.value = s.num;
  document.querySelectorAll('#map .blk.sel').forEach((e) => e.classList.remove('sel'));
  const el = document.querySelector(`#map .blk[data-b="${blk.id}"]`); el && el.classList.add('sel');
  const dot = $('seatDot');
  if (dot) { dot.setAttribute('cx', -s.x); dot.setAttribute('cy', -s.z); }
}

function updateCrumbs() {
  const nav = $('crumbs'); nav.textContent = '';
  const items = [[t('stadium'), () => goStadium(), stage === 'stadium']];
  const si = stage === 'loca' ? logeStandOf(locaIdx) : focusSi;
  if (stage !== 'stadium' && si >= 0) items.push([STANDS[si].name, () => goStand(si), stage === 'stand']);
  if (stage === 'loca') items.push([t('vipLoge'), () => {}, true]);
  else if ((stage === 'block' || stage === 'seat') && focusBlk >= 0) {
    const b = blocks[focusBlk];
    items.push([`${t('tierShort')[b.tier]} · ${b.letter}`, () => goBlock(b), stage === 'block']);
    if (stage === 'seat' && current >= 0) items.push([t('rowSeat', seats[current].row + 1, seats[current].num), () => {}, true]);
  }
  items.forEach(([label, fn, cur], k) => {
    if (k) { const sp = document.createElement('span'); sp.className = 'sep'; sp.textContent = '›'; sp.setAttribute('aria-hidden', 'true'); nav.appendChild(sp); }
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
    if (cur) b.setAttribute('aria-current', 'step'); else b.onclick = () => { stopTour(); fn(); };
    nav.appendChild(b);
  });
}

function updateHint() {
  const h = t('hint');
  $('hint').textContent = stage === 'stadium' && coarse ? h.stadiumTouch : h[stage];
}

// ---------- koltuktan görüş küçük resmi (aynı ışık ve ton eşlemesiyle) ----------
const thumbCv = $('thumb'), thumbCtx = thumbCv.getContext('2d');
const thumbCam = new THREE.PerspectiveCamera(50, 1, 0.08, 40000);
let thumbPending = false;
function renderThumb() {
  thumbPending = false;
  let eye, look = new V3(0, 0, 0);
  if (stage === 'loca' && locaIdx >= 0) eye = locas[locaIdx].eye;
  else if (current >= 0) { const s = seats[current]; eye = new V3(s.ex, s.ey, s.ez); }
  else return;
  const cv = renderer.domElement, W = cv.width, H = cv.height, ta = 16 / 9, A = W / H;
  const sw = A >= ta ? H * ta : W, sh = A >= ta ? H : W / ta;
  thumbCam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(27)) / (sh / H)));
  thumbCam.aspect = A; thumbCam.updateProjectionMatrix();
  thumbCam.position.copy(eye); thumbCam.lookAt(look);
  const vis = [marker.visible, seatMesh.visible, seatMeshLow.visible], ro = roofMat.opacity;
  marker.visible = false; seatLOD(true); roofMat.opacity = 1; roofMat.depthWrite = true;
  seatMesh.instanceColor = baseColors; seatMeshLow.instanceColor = baseColors;
  renderer.render(scene, thumbCam);
  thumbCtx.drawImage(cv, (W - sw) / 2, (H - sh) / 2, sw, sh, 0, 0, thumbCv.width, thumbCv.height);
  seatMesh.instanceColor = liveColors; seatMeshLow.instanceColor = liveColors;
  [marker.visible, seatMesh.visible, seatMeshLow.visible] = vis; roofMat.opacity = ro; roofMat.depthWrite = ro > 0.99;
  dirty = true;
}

// ---------- ipucu balonu ----------
const tip = $('tip');
let tipTimer = 0;
function showTip(x, y, html, ms = 0) {
  tip.innerHTML = html; tip.classList.add('on');
  const r = $('app').getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  let tx = x - r.left + 16, ty = y - r.top + 16;
  if (tx + w > r.width - 8) tx = x - r.left - w - 16;
  if (ty + h > r.height - 8) ty = y - r.top - h - 16;
  tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
  clearTimeout(tipTimer); if (ms) tipTimer = setTimeout(hideTip, ms);
}
function hideTip() { tip.classList.remove('on'); }
const sampleTag = () => (LIVE ? '' : `<div class="x">${t('sample')}</div>`);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const tipStand = (si) => {
  const st = STANDS[si], inf = standInfo[si], tl3 = t('tierLong');
  const tiers = [tl3[0], CFG.loge.stands.includes(si) ? t('lgLoge') : null, tl3[2]].filter(Boolean).join(' · ');
  return `<div class="t">${esc(t('standTitle', st.name))}</div><div class="s">${esc(tiers)}</div><div class="r">${inf.free ? `<span class="p">${esc(t('from', tl(inf.min)))}</span><span class="n">${esc(t('freeSeats', nf(inf.free)))}</span>` : `<span class="n bad">${esc(t('soldOut'))}</span>`}</div>${sampleTag()}`;
};
const tipBlock = (b) => `<div class="t">${esc(t('blockTitle', b.letter))}${SUN.map && SUN.el > 0 ? ` · ${esc(t('sunPctShort', Math.round(b.sun * 100)))}` : ''}</div><div class="s">${esc(b.stand)} · ${esc(t('tierLong')[b.tier])}${b.cat ? ' · ' + esc(t('cat')[b.cat]) : ''}</div><div class="r">${!b.forSale ? `<span class="n bad">${esc(t('closed'))}</span>` : b.free ? `<span class="p">${esc(tl(b.price))}</span><span class="n">${esc(t('freeN', nf(b.free)))}</span>` : `<span class="n bad">${esc(t('soldOut'))}</span>`}</div>${sampleTag()}`;
const tipSeat = (i) => { const s = seats[i], b = blocks[s.block]; return `<div class="t">${esc(t('seatTitle', s.row + 1, s.num))}</div><div class="s">${esc(b.stand)} · ${esc(t('blockTitle', b.letter))}</div><div class="r">${sold[i] || !b.forSale ? `<span class="n bad">${esc(t('sold'))}</span><span class="n">${esc(t('viewable'))}</span>` : `<span class="p">${esc(tl(b.price))}</span><span class="n">${esc(t('free'))}</span>`}</div>`; };

// ---------- seçim ışını (blok kutuları + koltuk küreleri: 47 bin örnekte hızlı) ----------
const blkBoxes = blocks.map((b) => {
  const box = new THREE.Box3(), v = new V3();
  for (let i = b.seatStart; i < b.seatEnd; i++) { const s = seats[i]; box.expandByPoint(v.set(s.x, s.y, s.z)); box.expandByPoint(v.set(s.x, s.y + 0.95, s.z)); }
  return box.expandByScalar(0.6);
});
const ray = new THREE.Raycaster(), _hit = new V3(), _c = new V3();
function rayAt(cx, cy) {
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
  return ray.ray;
}
function pickSeat(rr, coarsePick) {
  const cands = [];
  blkBoxes.forEach((bx, k) => { if (rr.intersectBox(bx, _hit)) cands.push([rr.origin.distanceTo(_hit), k]); });
  cands.sort((a, b) => a[0] - b[0]);
  let best = -1, bestT = Infinity;
  for (const [tIn, k] of cands) {
    if (tIn > bestT + 1) break;
    const b = blocks[k];
    for (let i = b.seatStart; i < b.seatEnd; i++) {
      const s = seats[i];
      _c.set(s.x - rr.origin.x, s.y + 0.55 - rr.origin.y, s.z - rr.origin.z);
      const t = _c.dot(rr.direction);
      if (t <= 0 || t >= bestT) continue;
      const rad = coarsePick ? Math.max(0.32, t * 0.006) : 0.3;
      if (_c.lengthSq() - t * t < rad * rad) { bestT = t; best = i; }
    }
  }
  return best;
}

// genel görünümde tribün: ışın yukarıdan aşağı birkaç yatay düzlemle (çatı, üst kat, alt kat, zemin)
// kesilir; ilk isabet edilen tribün bölgesi alınır. Görünen yüzeyi izler, koltuk aralarında yanıp sönmez.
const standPlanes = [layout.roof.y0, layout.hTop * 0.62, layout.hWalk, 1.5].map((h) => new THREE.Plane(new V3(0, 1, 0), -h));
function standAt(x, y) {
  const rr = rayAt(x, y), p = new V3(), out = layout.roof.d1 + 4;
  for (const pl of standPlanes) {
    if (!rr.intersectPlane(pl, p)) continue;
    const ex = Math.abs(p.x) - P.inner.a, ez = Math.abs(p.z) - P.inner.b;
    if (ex > out || ez > out) continue;                            // stadın dışı
    if (ex < 0 && ez < 0) continue;                                // saha üstü: bir alttaki düzleme bak
    return ez > ex ? (p.z > 0 ? 2 : 0) : (p.x > 0 ? 1 : 3);       // Maraton/Fenerium ya da Kuzey/Spor Toto
  }
  return -1;
}
let hoverReq = null;
function doHover(x, y) {
  if (mode === 'anim' || stage === 'seat' || stage === 'loca') { hideTip(); return; }
  let changed = false;
  if (stage === 'stadium') {
    const si = standAt(x, y);
    if (si !== hov.si) { hov.si = si; changed = true; }
    si >= 0 ? showTip(x, y, tipStand(si)) : hideTip();
    canvas.style.cursor = si >= 0 ? 'pointer' : '';
    if (changed) recolor();
    return;
  }
  const i = pickSeat(rayAt(x, y), stage !== 'block');
  if (stage === 'stand') {
    const bi = i >= 0 ? seats[i].block : -1;
    if (bi !== hov.blk) { hov.blk = bi; changed = true; }
    bi >= 0 ? showTip(x, y, tipBlock(blocks[bi])) : hideTip();
  } else if (stage === 'block') {
    if (i !== hov.seat) { hov.seat = i; changed = true; }
    i >= 0 ? showTip(x, y, tipSeat(i)) : hideTip();
  }
  canvas.style.cursor = i >= 0 ? 'pointer' : '';
  if (changed) recolor();
}
function clearHover() { hideTip(); if (hov.si >= 0 || hov.blk >= 0 || hov.seat >= 0) { hov.si = hov.blk = hov.seat = -1; recolor(); } }

let lastClick = { i: -1, t: 0 };
function clickAt(x, y) {
  if (mode === 'anim') return;
  if (stage === 'stadium') { const si = standAt(x, y); if (si >= 0) goStand(si); return; }
  const rr = rayAt(x, y);
  let i = pickSeat(rr, false);                      // önce tam isabet (tıklanan koltuk)
  if (i < 0 && stage === 'stand') i = pickSeat(rr, true);   // uzaktan: en yakın koltuk
  if (i < 0) return;
  const s = seats[i], b = blocks[s.block];
  if (stage === 'stand') { goBlock(b, { seat: i }); return; }   // tıklanan koltuk doğrudan seçilir
  if (stage === 'block') {
    const now = performance.now();
    if (lastClick.i === i && now - lastClick.t < 450) { enterSeat(i); return; }
    lastClick = { i, t: now };
    if (b.id !== focusBlk) { focusBlk = b.id; }
    selectSeat(i);
    if (coarse) showTip(x, y, tipSeat(i), 1400);
    return;
  }
  if (stage === 'seat') {
    selectSeat(i, { fly: true });
  }
}

// ---------- düğmeler ----------
function nudge(dRow, dSeat) {
  if (current < 0) return;
  const s = seats[current], blk = blocks[s.block];
  const row = Math.max(0, Math.min(blk.rows.length - 1, s.row + dRow));
  selectSeat(findSeat(blk, row, s.num + dSeat), { fly: stage === 'seat' || stage === 'loca', dur: 600 });
}
$('rowM').onclick = () => nudge(-1, 0); $('rowP').onclick = () => nudge(1, 0);
$('seatM').onclick = () => nudge(0, -1); $('seatP').onclick = () => nudge(0, 1);
$('rowR').oninput = (e) => { const blk = blocks[seats[current].block]; selectSeat(findSeat(blk, +e.target.value - 1, seats[current].num), { fly: stage === 'seat' || stage === 'loca', dur: 500 }); };
$('seatR').oninput = (e) => { const blk = blocks[seats[current].block]; selectSeat(findSeat(blk, seats[current].row, +e.target.value), { fly: stage === 'seat' || stage === 'loca', dur: 500 }); };
const lookFromHere = () => { stopTour(); if (stage === 'loca') enterLoca(locaIdx); else if (current >= 0) enterSeat(current, stage === 'seat' ? 500 : 1700); };
$('btnSeat').onclick = lookFromHere;
$('viewFig').onclick = lookFromHere;
$('viewFig').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); lookFromHere(); } };
$('btnUp').onclick = () => { stopTour(); if (stage === 'loca') { if (current >= 0) enterSeat(current, 2200); } else enterLoca(nearestLoca(current)); };
$('btnOrbit').onclick = () => { stopTour(); goStadium(); };
function back() {
  if (mode === 'anim') return;
  if (stage === 'seat') { const b = blocks[seats[current].block]; goBlock(b); }
  else if (stage === 'loca') goStand(logeStandOf(locaIdx));
  else if (stage === 'block') goStand(focusSi);
  else if (stage === 'stand') goStadium();
}
addEventListener('keydown', (e) => { if (e.key === 'Escape') { stopTour(); back(); } });

// Projektör haleleri: her lamba kafasına sahnede çizilen toplamalı bir ışık lekesi (son işleme yok;
// saydam yüzeyler, gökyüzü ve önizleme karesi aynı boru hattında kalır, mobilde de çalışır).
const lampGlow = (() => {
  const lm = struct.group.getObjectByName('Projektorler');
  if (!lm) return null;
  const n = lm.count, pos = new Float32Array(n * 3), m = new THREE.Matrix4(), v = new V3();
  for (let i = 0; i < n; i++) { lm.getMatrixAt(i, m); v.setFromMatrixPosition(m); v.y -= 0.35; v.toArray(pos, i * 3); }
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.18, 'rgba(255,250,235,0.75)'); gr.addColorStop(0.5, 'rgba(255,240,215,0.16)'); gr.addColorStop(1, 'rgba(255,240,215,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({ map: new THREE.CanvasTexture(cv), size: 7, sizeAttenuation: true, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false, color: 0xfff4e2 });
  const pts = new THREE.Points(geo, mat); pts.name = 'Projektor_Haleleri'; pts.visible = false; pts.renderOrder = 5;
  scene.add(pts); return pts;
})();
// gece parlayan malzemeler (LED bant, köşe ekranları, panolar): onLightChange ilk çağrıda toplar
let glowMats = null;
let night = false;
// Sahne ışığı seçilen tarih ve saatteki güneşe göre kurulur. Geçişler süreklidir:
// gökyüzü, sis, ortam ışığı, güneşin rengi/gücü, projektörler, pencereler ve yansımalar aynı yükseklikten türetilir.
const SS = THREE.MathUtils.smoothstep;
function applySunLight() {
  const elDeg = SUN.el * 180 / Math.PI;
  night = elDeg < -2;
  $('btnNight').textContent = night ? t('dayBtn') : t('nightBtn');
  const st = skyState(elDeg);
  const k = SS(elDeg, -2, 12);                         // gün ışığı (0 gece, 1 öğleden önce/sonra)
  const lamps = 1 - SS(elDeg, 1, 9);                   // projektörler gün batımından önce yanar
  const dark = SS(elDeg, -9, 3);                       // şehrin aydınlığı (gece ~0)
  const d = sunDir(SUN.az, Math.max(SUN.el, 0.02));
  // gökyüzü
  const U = sky.material.uniforms;
  U.top.value.copy(st.top); U.bottom.value.copy(st.bottom); U.ground.value.copy(st.bottom).multiplyScalar(0.55);
  U.sunDir.value.copy(sunDir(SUN.az, SUN.el)); U.sunCol.value.copy(st.sun); U.glow.value = st.glow;
  U.disc.value = SS(elDeg, -1, 1.5) * (1.6 + 2.4 * (1 - SS(elDeg, 2, 25)));
  scene.fog.color.copy(st.fog);
  scene.fog.near = 1100 + 300 * k; scene.fog.far = 7500 + 3500 * k;
  // güneş ve ortam ışığı
  sun.position.copy(d).multiplyScalar(260); sun.target.position.set(0, 0, 0); sun.target.updateMatrixWorld();
  sun.color.copy(st.sun).lerp(_cb.set(0xffffff), 0.25);
  sun.intensity = 3.4 * k * (0.75 + 0.25 * SS(elDeg, 2, 20)); sun.castShadow = elDeg > -0.5;
  hemi.color.copy(st.top).lerp(_cb.set(0xffffff), 0.55); hemi.groundColor.set(0x6e6456).lerp(st.fog, 0.25);
  hemi.intensity = 0.28 + 1.62 * k;
  renderer.toneMappingExposure = 1.0 + 0.08 * k;
  // gece aydınlatması ve şehir
  env.windowMats.forEach((m) => (m.userData.uNight.value = 1 - SS(elDeg, -5, 5)));
  envMats.forEach((m) => m.color.copy(m.userData.base).multiplyScalar(0.07 + 0.93 * dark));
  nightLights.forEach((l) => { l.intensity = 0.95 * lamps; l.visible = lamps > 0; });   // gündüz gölgelendiriciye girmez
  STAND_FILL.value = 0.45 * lamps * (1 - k);   // gece tribün ve koltuklara çatı altı lambalarının ışığı
  struct.mats.lamp.color.set(0x9ea6b0).lerp(_cb.set(0xffffff), lamps);
  roofMat.emissive.set(0x14171d).lerp(_cb.set(0x9a9da2), k);
  [seatMesh.material, seatMeshLow.material].forEach((m) => (m.envMapIntensity = 0.12 + 0.43 * k));
  onLightChange(elDeg, k, lamps);
  rebuildEnv();
  renderer.shadowMap.needsUpdate = true; thumbPending = true; dirty = true;
}
// "Gece maçı" düğmesi saati 20:45'e, "Gündüz maçı" 16:00'ya alır
$('btnNight').onclick = () => {
  if (night) { setSunTime(960); return; }
  let m = 1245;                                                   // 20:45; yazın güneş hâlâ ufuktaysa daha geç
  while (m < 1290 && sunPos(localMs(SUN.date, m)).el > -0.06) m += 15;
  setSunTime(m);
};

// ---------- güneş arayüzü ----------
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
let sunTimer = 0;
function refreshSun() {
  computeSun(); applySunLight(); updateSunInfo();
  $('sunTimeOut').textContent = hhmm(SUN.min);
  paintMapSun(); recolor(); updatePanel();
}
function updateSunInfo() {
  const elDeg = SUN.el * 180 / Math.PI, dirs = t('dirs'), azDeg = SUN.az * 180 / Math.PI;
  $('sunInfo').textContent = elDeg < 0 ? t('ysSet') : t('sunInfo', dirs[Math.round(azDeg / 45) % 8], Math.round(azDeg), Math.round(elDeg));
}
function setSunTime(min) { SUN.min = min; $('sunTime').value = min; refreshSun(); }
$('sunDate').onchange = (e) => { if (e.target.value) { SUN.date = e.target.value; refreshSun(); } };
$('sunTime').oninput = (e) => { SUN.min = +e.target.value; $('sunTimeOut').textContent = hhmm(SUN.min); clearTimeout(sunTimer); sunTimer = setTimeout(refreshSun, 60); };
$('sunMap').onchange = (e) => { SUN.map = e.target.checked; $('sunLegend').hidden = !SUN.map; paintMapSun(); recolor(); };
function paintMapSun() {
  document.querySelectorAll('#map .blk').forEach((el) => {
    const b = blocks[+el.dataset.b];
    el.style.fill = SUN.map ? '#' + sunColor(b.sun, _sc).getHexString(THREE.SRGBColorSpace) : '';
  });
}
// seçili koltuk için yıl boyu güneş takvimi: 12 ay × 09:00–21:00 (yarım saatlik)
function drawYearSun() {
  const svg = $('yearSun'); if (!svg) return;
  const i = stage === 'loca' ? -1 : current;
  svg.textContent = '';
  if (i < 0) return;
  const NS = 'http://www.w3.org/2000/svg', H0 = 540, H1 = 1260, step = 30, cols = (H1 - H0) / step, cw = 8, ch = 7, lx = 18, ty = 9;
  svg.setAttribute('viewBox', `0 0 ${lx + cols * cw + 2} ${ty + 12 * ch + 2}`);
  const year = SUN.date.slice(0, 4), months = t('months');
  const s = seats[i], tier = blocks[s.block].tier;
  for (let h = 0; h <= cols; h += 4) { const tx = document.createElementNS(NS, 'text'); tx.setAttribute('x', lx + h * cw); tx.setAttribute('y', 6); tx.textContent = hhmm(H0 + h * step).slice(0, 2); svg.appendChild(tx); }
  for (let m = 0; m < 12; m++) {
    const date = `${year}-${String(m + 1).padStart(2, '0')}-15`;
    const tx = document.createElementNS(NS, 'text'); tx.setAttribute('x', 0); tx.setAttribute('y', ty + m * ch + 5.5); tx.textContent = months[m]; svg.appendChild(tx);
    for (let c = 0; c < cols; c++) {
      const min = H0 + c * step + step / 2, sp = sunPos(localMs(date, min));
      const cls = sp.el <= 0 ? 'night' : litAt(s.ex, s.ey, s.ez, tier, sunDir(sp.az, sp.el)) ? 'lit' : 'shade';
      const r = document.createElementNS(NS, 'rect');
      Object.entries({ x: lx + c * cw, y: ty + m * ch, width: cw - 1, height: ch - 1, rx: 1, class: cls }).forEach(([k, v]) => r.setAttribute(k, v));
      const title = document.createElementNS(NS, 'title'); title.textContent = `${months[m]} 15 · ${hhmm(H0 + c * step)} · ${cls === 'lit' ? t('ysSun') : cls === 'shade' ? t('ysShade') : t('ysSet')}`; r.appendChild(title);
      r.addEventListener('click', () => { SUN.date = date; $('sunDate').value = date; setSunTime(H0 + c * step); });
      svg.appendChild(r);
    }
  }
  const sm = +SUN.date.slice(5, 7) - 1, sc = Math.floor((SUN.min - H0) / step);
  if (sc >= 0 && sc < cols) { const r = document.createElementNS(NS, 'rect'); Object.entries({ x: lx + sc * cw - 0.5, y: ty + sm * ch - 0.5, width: cw, height: ch, rx: 1.5, class: 'now' }).forEach(([k, v]) => r.setAttribute(k, v)); svg.appendChild(r); }
}
const roofLabel = () => { $('btnRoof').textContent = roofSeeThrough ? t('roofShow') : t('roofSee'); };
$('btnRoof').onclick = () => { roofSeeThrough = !roofSeeThrough; roofLabel(); dirty = true; };

// ---------- otomatik tur ----------
let touring = false;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function tour() {
  touring = true; $('btnTour').textContent = t('tourStop');
  const b = startBlk, mar = b.si;
  const steps = [
    async () => { await goStadium(); await wait(1200); },
    async () => { hov.si = mar; recolor(); const p = standView(mar).tgt.clone().project(camera); const r = canvas.getBoundingClientRect(); showTip(r.left + (p.x + 1) / 2 * r.width, r.top + (1 - p.y) / 2 * r.height, tipStand(mar)); await wait(1600); hideTip(); },
    async () => { await goStand(mar); await wait(1100); },
    async () => { hov.blk = b.id; recolor(); await wait(1100); },
    async () => { await goBlock(b, { select: true }); await wait(1500); },
    async () => { await enterSeat(current); await wait(2600); },
    async () => { if (locas.length) { await enterLoca(nearestLoca(current)); await wait(2800); } },
    async () => { await goStadium(); },
  ];
  for (const st of steps) { if (!touring) break; await st(); }
  stopTour();
}
function stopTour() { if (!touring) return; touring = false; $('btnTour').textContent = t('tour'); }
$('btnTour').onclick = () => (touring ? stopTour() : tour());

// ---------- harita ----------
function buildMap() {
  const svg = $('map'); svg.textContent = '';
  const ext = P.inner.a + layout.roof.d1 + 9, extZ = P.inner.b + layout.roof.d1 + 9;
  svg.setAttribute('viewBox', `${-ext} ${-extZ} ${2 * ext} ${2 * extZ}`);
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.appendChild(e); return e; };
  const loop = (d) => {
    const pts = [];
    for (let seg = 0; seg < 8; seg++) {
      const n = seg % 2 ? 10 : 1;
      for (let j = 0; j < n; j++) { const p = pathPoint(P, d, seg, j / n); pts.push(`${(-p.x).toFixed(2)},${(-p.z).toFixed(2)}`); }
    }
    return pts.join(' ');
  };
  el('polygon', { points: loop(layout.roof.d1), fill: 'var(--map-roof)' });
  el('rect', { x: -P.inner.a, y: -P.inner.b, width: 2 * P.inner.a, height: 2 * P.inner.b, rx: P.inner.r, fill: 'var(--map-pitch)' });
  const g = el('g', { fill: 'none', stroke: 'rgba(255,255,255,.75)', 'stroke-width': .5 });
  el('rect', { x: -52.5, y: -34, width: 105, height: 68 }, g);
  el('line', { x1: 0, y1: -34, x2: 0, y2: 34 }, g);
  el('circle', { cx: 0, cy: 0, r: 9.15 }, g);
  el('rect', { x: -52.5, y: -20.16, width: 16.5, height: 40.32 }, g);
  el('rect', { x: 36, y: -20.16, width: 16.5, height: 40.32 }, g);

  blocks.forEach((b) => {
    const rows = layout.tiers[b.tier];
    const d0 = rows[0].d, d1 = rows[rows.length - 1].d + rows[rows.length - 1].T;
    const n = 8, pts = [];
    const edge = (d, rev) => { const t0 = standT(P, b.si, d, ...b.B0), t1 = standT(P, b.si, d, ...b.B1); for (let j = 0; j <= n; j++) { const k = rev ? n - j : j; const p = standPoint(P, b.si, d, t0 + (t1 - t0) * k / n); pts.push([-p.x, -p.z]); } };
    edge(d0, false); edge(d1, true);
    const full = !b.forSale || !b.free, closedTxt = !b.forSale ? t('closed') : t('soldOut');
    const poly = el('polygon', {
      points: pts.map((p) => p.map((v) => v.toFixed(2)).join(',')).join(' '),
      class: `blk t${b.tier}${b.cat ? ' c-' + b.cat : ''}${full ? ' full' : ''}`, 'data-b': b.id, tabindex: 0, role: 'button',
      'aria-label': t('mapAria', b.stand, t('tierLong')[b.tier], b.letter, (full ? closedTxt : `${tl(b.price)}, ${t('freeSeats', nf(b.free))}`) + (LIVE ? '' : ` (${t('sample')})`)),
    });
    const dm = (d0 + d1) / 2, c = standPoint(P, b.si, dm, (standT(P, b.si, dm, ...b.B0) + standT(P, b.si, dm, ...b.B1)) / 2);
    el('text', { x: (-c.x).toFixed(2), y: (-c.z).toFixed(2), class: 'bl' }).textContent = b.letter;
    const pick = () => { stopTour(); goBlock(b, { select: true }); };
    poly.addEventListener('click', pick);
    poly.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    poly.addEventListener('mouseenter', () => { if (mode === 'anim' || stage === 'seat' || stage === 'loca') return; if (stage === 'stadium') hov.si = b.si; else hov.blk = b.id; recolor(); });
    poly.addEventListener('mouseleave', () => { if (hov.si >= 0 || hov.blk >= 0) { hov.si = hov.blk = -1; recolor(); } });
  });
  const R1 = layout.roof.d1 + 5;
  // bilet haritalarındaki yön: 3. tribün (+Z) üstte, 1. (-Z) altta, 2. (+X) solda, 4. (-X) sağda
  const up = (i) => STANDS[i].name.toLocaleUpperCase(loc());
  const labels = [[up(2), 0, -(P.inner.b + R1), 0], [up(0), 0, P.inner.b + R1 + 2.2, 0],
    [up(1), -(P.inner.a + R1), 0, -90], [up(3), P.inner.a + R1, 0, 90]];
  labels.forEach(([t, x, y, r]) => {
    const tx = el('text', { x, y, class: 'lbl', 'dominant-baseline': 'central', transform: `rotate(${r} ${x} ${y})` }); tx.textContent = t;
  });
  const nx = P.inner.a + layout.roof.d1 - 4, ny = P.inner.b + layout.roof.d1 - 3;
  const na = el('g', { transform: `translate(${nx} ${ny}) rotate(${(-NORTH_PHI * 180 / Math.PI).toFixed(1)})`, 'aria-hidden': 'true' });
  el('line', { x1: 0, y1: -5, x2: 0, y2: 2, stroke: 'var(--muted)', 'stroke-width': 0.9 }, na);
  el('path', { d: 'M0 6 L-2.2 1.2 L2.2 1.2 Z', fill: 'var(--muted)' }, na);
  el('text', { x: 0, y: 10, class: 'lbl', style: 'font-size:4.5px', 'dominant-baseline': 'central', transform: `rotate(${(NORTH_PHI * 180 / Math.PI).toFixed(1)} 0 10)` }, na).textContent = t('northLetter');
  el('circle', { id: 'seatDot', cx: 0, cy: 0, r: 1.6, fill: 'var(--hot)', stroke: 'var(--surface)', 'stroke-width': .6, 'pointer-events': 'none' });
}

// ---------- etkileşim ----------
let down = null;
const touches = new Map(); let pinch0 = null;
canvas.addEventListener('pointerdown', (e) => {
  stopTour();
  touches.set(e.pointerId, [e.clientX, e.clientY]);
  if (touches.size === 2 && mode === 'seat') { const [p, q] = [...touches.values()]; pinch0 = { d: Math.hypot(p[0] - q[0], p[1] - q[1]), fov: camera.fov }; }
  if (touches.size > 1) { if (down) down.moved = true; return; }
  down = { x: e.clientX, y: e.clientY, yaw, pitch, moved: false };
  canvas.setPointerCapture(e.pointerId); canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', (e) => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY]);
  if (pinch0 && touches.size === 2) {
    const [p, q] = [...touches.values()]; const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    camera.fov = Math.max(18, Math.min(85, pinch0.fov * pinch0.d / Math.max(1, d))); camera.updateProjectionMatrix(); dirty = true; return;
  }
  if (!down) { if (e.pointerType === 'mouse') hoverReq = [e.clientX, e.clientY]; return; }
  const dx = e.clientX - down.x, dy = e.clientY - down.y;
  if (Math.hypot(dx, dy) > 5) { if (!down.moved) clearHover(); down.moved = true; }
  if (mode === 'seat') {
    const k = (camera.fov / 62) * 0.0042;
    yaw = down.yaw + dx * k; pitch = Math.max(-1.2, Math.min(1.1, down.pitch + dy * k));
    camera.quaternion.copy(quatFrom(yaw, pitch)); dirty = true;
  }
});
canvas.addEventListener('pointerleave', () => { if (!down) clearHover(); });
const endTouch = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch0 = null; };
canvas.addEventListener('pointercancel', (e) => { endTouch(e); down = null; canvas.classList.remove('dragging'); });
canvas.addEventListener('pointerup', (e) => {
  endTouch(e);
  canvas.classList.remove('dragging');
  if (down && !down.moved) clickAt(e.clientX, e.clientY);
  down = null;
});
canvas.addEventListener('wheel', (e) => {
  if (mode !== 'seat') return;
  e.preventDefault();
  camera.fov = Math.max(18, Math.min(85, camera.fov * (1 + e.deltaY * 0.001)));
  camera.updateProjectionMatrix(); dirty = true;
}, { passive: false });

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false); refined = false;
  camera.aspect = w / h;
  // paneli hesaba katarak sahneyi boş alana ortala
  const pr = $('panel').getBoundingClientRect();
  if (w > 760) camera.setViewOffset(w, h, -Math.round((pr.right + 0) / 2) * 0.9, 0, w, h);
  else camera.setViewOffset(w, h, 0, Math.round((h - pr.top) / 2) * 0.85, w, h);
  baseFov = camera.aspect < 0.8 ? 74 : 62;
  camera.updateProjectionMatrix(); dirty = true;
  if (w !== lastW || h !== lastH) { lastW = w; lastH = h; thumbPending = current >= 0; }   // yalnızca tuval boyutu değişince
}
let lastW = 0, lastH = 0;
const ro = new ResizeObserver(resize); ro.observe(canvas); ro.observe($('panel'));

function loop(now) {
  requestAnimationFrame(loop);
  if (anim) { stepAnim(now); dirty = true; }
  if (mode === 'orbit' && controls.update()) dirty = true;
  if (hoverReq) { const [x, y] = hoverReq; hoverReq = null; doHover(x, y); }
  // çatı: genel görünümde tribün seçilirken yarı saydamlaşır
  roofTarget = stage === 'stadium' ? (hov.si >= 0 || SUN.map ? 0.2 : roofSeeThrough ? 0.28 : 1) : (stage === 'seat' || stage === 'loca' || !roofSeeThrough ? 1 : 0.28);
  if (Math.abs(roofMat.opacity - roofTarget) > 0.004) {
    roofMat.opacity += (roofTarget - roofMat.opacity) * (reduced ? 1 : 0.12);
    if (Math.abs(roofMat.opacity - roofTarget) <= 0.004) roofMat.opacity = roofTarget;
    roofMat.depthWrite = roofMat.opacity > 0.99; dirty = true;
  }
  if (thumbPending && !anim) renderThumb();
  if (dirty) { renderFrame(now); dirty = false; }
  else refineIfIdle(now);
}

// ---------- çizim: uyarlanabilir çözünürlük ----------
// Kamera hareket ederken düşük piksel oranı (akıcılık); kamera durunca bir kez yüksek oranda çizilir:
// ince çatı kafeslerindeki titreşim durağan karede süper örneklemeyle kaybolur. Yalnızca kamera hareketi
// oranı düşürür; imleç/renk değişimleri o anki oranda çizilir (tuval sürekli yeniden boyutlanmasın).
const DPR = window.devicePixelRatio || 1;
const PR_LOW = Math.min(DPR, 1.25), PR_HIGH = coarse ? Math.min(DPR, 2) : Math.min(Math.max(DPR, 1) * 1.4, 2);
let prNow = 0, lastMove = 0, refined = true;
const _lastCam = new THREE.Matrix4(), _lastProj = new THREE.Matrix4();
function setPR(pr) {
  if (pr === prNow) return;
  prNow = pr; renderer.setPixelRatio(pr); renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
}
function renderFrame(now) {
  camera.updateMatrixWorld();
  if (anim || !_lastCam.equals(camera.matrixWorld) || !_lastProj.equals(camera.projectionMatrix)) {
    _lastCam.copy(camera.matrixWorld); _lastProj.copy(camera.projectionMatrix);
    lastMove = now; refined = false; setPR(PR_LOW);
  }
  renderer.render(scene, camera);
}
function refineIfIdle(now) {
  if (refined || anim || now - lastMove < 260) return;
  refined = true; if (PR_HIGH > PR_LOW) { setPR(PR_HIGH); renderer.render(scene, camera); }
}
// ışık değiştikçe çağrılır: projektör haleleri, LED bant, köşe ekranları ve panolar
function onLightChange(elDeg, k, lamps) {
  if (lampGlow) { lampGlow.visible = lamps > 0.02; lampGlow.material.opacity = 0.85 * lamps; }
  if (!glowMats) {   // LED bant, köşe ekranları ve saha kenarı panoları: gece kendi ışığıyla parlar
    glowMats = { basic: [], pano: null };
    struct.group.traverse((o) => {
      if (!o.isMesh) return;
      if (o.name === 'LED_Bant') glowMats.basic.push([o.material, 0.6]);
      if (o.name === 'Kose_Kolonu_Ekran' && Array.isArray(o.material) && !glowMats.basic.some(([m]) => m === o.material[4])) glowMats.basic.push([o.material[4], 0.4]);
      if (o.name === 'Pano' && !glowMats.pano) glowMats.pano = o.material;
    });
    glowMats.basic.forEach(([m]) => (m.userData.base = m.color.clone()));
    if (glowMats.pano) { glowMats.pano.emissiveMap = glowMats.pano.map; glowMats.pano.emissive.set(0xffffff); glowMats.pano.needsUpdate = true; }
  }
  glowMats.basic.forEach(([m, g]) => m.color.copy(m.userData.base).multiplyScalar(1 + g * lamps));
  if (glowMats.pano) glowMats.pano.emissiveIntensity = 0.02 + 0.2 * lamps;   // gündüz eski 0x222222 düzeyi, gece hafif aydınlık
}

// ---------- koltuk kimliği, bağlantı, gömme ve analitik ----------
// Koltuk kimliği bilet sistemindeki gibi: TRİBÜN-KAT-BLOK-SIRA-NO (ör. MAR-ALT-E-12-08)
const TIER_CODE = ['ALT', 'LOCA', 'UST'];
const pad2 = (n) => String(n).padStart(2, '0');
const blockKey = (b) => `${b.code}-${TIER_CODE[b.tier]}-${b.letter}`;
const seatId = (i) => { const s = seats[i], b = blocks[s.block]; return `${blockKey(b)}-${pad2(s.row + 1)}-${pad2(s.num)}`; };
const blockIndex = new Map(blocks.map((b) => [blockKey(b), b]));
function blockByKey(k) { return typeof k === 'string' && k.length < 16 ? blockIndex.get(k) || null : null; }
function seatById(id) {
  const m = typeof id === 'string' && id.length < 24 && /^([A-Z]{2,4})-(ALT|LOCA|UST)-([A-Z])-(\d{2,3})-(\d{2,3})$/.exec(id);
  if (!m) return -1;
  const b = blockIndex.get(`${m[1]}-${m[2]}-${m[3]}`), r = +m[4] - 1, n = +m[5];
  if (!b || r < 0 || r >= b.rows.length || n < 1 || n > b.rows[r].count) return -1;
  const i = b.rows[r].start + n - 1;
  return seatId(i) === id ? i : -1;   // yalnızca bilet sistemindeki biçim (sıfırla doldurulmuş)
}
function seatPayload(i) {
  const s = seats[i], b = blocks[s.block];
  return { seat: seatId(i), stand: b.stand, standCode: b.code, tier: TIER_CODE[b.tier], block: b.letter, row: s.row + 1, number: s.num,
    price: b.forSale ? b.price : null, currency: CFG.currency, available: b.forSale && !sold[i], live: LIVE };
}
let ready = false;   // başlangıç seçimi adres çubuğunu ve dinleyiciyi tetiklemesin
function shareUrl(i) {
  const u = new URL(location.href); u.search = ''; u.hash = '';
  u.searchParams.set('seat', seatId(i)); u.searchParams.set('lang', LANG);
  u.searchParams.set('date', SUN.date); u.searchParams.set('time', hhmm(SUN.min));
  if (stage === 'seat') u.searchParams.set('view', 'seat');
  return u.toString();
}
let urlTimer = 0;
function syncUrl() {
  if (!ready || EMBED || touring || current < 0) return;
  clearTimeout(urlTimer);
  urlTimer = setTimeout(() => { try { const u = new URL(location.href); u.searchParams.set('seat', seatId(current)); history.replaceState(null, '', u); } catch (e) { /* çerçeve içinde izin olmayabilir */ } }, 250);
}
async function copyLink() {
  if (current < 0) return;
  const url = shareUrl(current), btn = $('btnLink');
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch (e) {
    try { const ta = document.createElement('textarea'); ta.value = url; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove(); } catch (e2) { ok = false; }
  }
  if (ok) { btn.textContent = t('copied'); setTimeout(() => (btn.textContent = t('copyLink')), 1600); }
  else { const r = btn.getBoundingClientRect(); showTip(r.left, r.top - 60, `<div class="s">${esc(t('copyFail'))}</div><div class="x">${esc(url)}</div>`, 6000); }
  track('link_copy', { seat: seatId(current) });
}
$('btnLink').onclick = copyLink;

// Gömülü kullanım (bilet sitesinde iframe): ?embed=1. Mesajlar yalnızca üst pencereden ve izinli kökenden kabul edilir;
// izinli kökenler stat tanımındaki embed.allowedOrigins, yoksa sayfayı açan sitenin kökenidir.
const EMBED = QS.get('embed') === '1' && window.parent !== window;
const PARENT_ORIGIN = (() => { try { return document.referrer ? new URL(document.referrer).origin : null; } catch (e) { return null; } })();
const ALLOWED = CFG.embed.allowedOrigins.length ? CFG.embed.allowedOrigins : PARENT_ORIGIN ? [PARENT_ORIGIN] : [];
// Canlı fiyat/doluluk (ve "örnek veri" etiketlerinin kalkması) yalnızca güvenilen kökenden: tanımdaki izin listesi
// ya da görünümle aynı site. İzin listesi boşsa başka bir site görünümü gömebilir ama gerçek veri gibi gösteremez.
const TRUSTED = (o) => CFG.embed.allowedOrigins.includes(o) || o === location.origin;
function post(type, data = {}) {
  if (!EMBED || !ready) return;
  const target = PARENT_ORIGIN && ALLOWED.includes(PARENT_ORIGIN) ? PARENT_ORIGIN : ALLOWED.length === 1 ? ALLOWED[0] : null;
  if (!target) return;
  try { window.parent.postMessage({ source: 'seatview', version: 1, type, ...data }, target); } catch (e) { /* yok say */ }
}
// Bilet sisteminden gelen envanter: blok fiyatı/satış durumu ve koltuk bazında dolu/boş
function applyInventory(m) {
  let n = 0;
  if (m.reset === 'free' || m.reset === 'sold') { sold.fill(m.reset === 'sold' ? 1 : 0); n++; }
  if (m.blocks && typeof m.blocks === 'object') {
    for (const [k, v] of Object.entries(m.blocks).slice(0, 2000)) {
      const b = blockByKey(k); if (!b || !v || typeof v !== 'object') continue;
      if (typeof v.price === 'number' && isFinite(v.price) && v.price >= 0 && v.price < 1e7) b.price = v.price;
      if (typeof v.forSale === 'boolean') b.forSale = v.forSale;
      n++;
    }
  }
  [['sold', 1], ['free', 0]].forEach(([key, val]) => {
    if (!Array.isArray(m[key])) return;
    for (const id of m[key].slice(0, 200000)) { const i = seatById(id); if (i >= 0) { sold[i] = val; n++; } }
  });
  if (typeof m.currency === 'string' && /^[A-Z]{3}$/.test(m.currency)) { CFG.currency = m.currency; setMoney(); n++; }
  if (!n) return false;
  blocks.forEach((b) => { b.free = 0; for (let i = b.seatStart; i < b.seatEnd; i++) if (!sold[i]) b.free++; });
  LIVE = true; computeStandInfo(); buildMap(); paintMapSun(); applyStatic(); recolor(); ui();
  if (current >= 0) post('seatview:seat', seatPayload(current));   // seçili koltuğun fiyatı/durumu değişmiş olabilir
  return true;
}
function onMessage(e) {
  if (!EMBED || e.source !== window.parent || !ALLOWED.includes(e.origin)) return;
  const m = e.data; if (!m || typeof m !== 'object' || typeof m.type !== 'string') return;
  if (m.type === 'seatview:select') {
    const i = seatById(m.seat); if (i < 0) return;
    if (m.view === 'seat') enterSeat(i); else goBlock(blocks[seats[i].block], { seat: i });
  } else if (m.type === 'seatview:inventory') { if (TRUSTED(e.origin)) applyInventory(m); }
  else if (m.type === 'seatview:lang' && hasLang(m.lang)) setLang(m.lang);
  else if (m.type === 'seatview:time') {
    if (validDate(m.date)) { SUN.date = m.date; $('sunDate').value = m.date; }
    if (typeof m.time === 'string') { const mm = parseHHMM(m.time); if (mm != null) SUN.min = mm; }
    setSunTime(SUN.min);
  }
}
window.addEventListener('message', onMessage);
$('btnCheckout').onclick = () => { if (current < 0) return; track('checkout', { seat: seatId(current), price: blocks[seats[current].block].price }); post('seatview:checkout', seatPayload(current)); };

// Analitik: kişisel veri yok. Sayfa her açılışta rastgele bir oturum kimliği üretir (kaydedilmez, çerez yok).
// Olaylar gömülüyse üst sayfaya iletilir (kulübün kendi analitiğine), tanımda adres varsa toplu gönderilir.
// Tarayıcıda "izlenme" kapalıysa (Do Not Track) hiçbir olay üretilmez.
const AN = {
  sid: (() => { try { const a = new Uint32Array(2); crypto.getRandomValues(a); return a[0].toString(36) + a[1].toString(36); } catch (e) { return Math.random().toString(36).slice(2); } })(),
  off: navigator.doNotTrack === '1' || window.doNotTrack === '1', events: [], queue: [],
};
function track(type, data = {}) {
  if (AN.off || !ready || touring) return;
  const e = { type, ts: Date.now(), sid: AN.sid, stadium: CFG.id, lang: LANG, ...data };
  AN.events.push(e); if (AN.events.length > 5000) AN.events.shift();
  post('seatview:event', { event: e });
  if (CFG.analytics.endpoint) { AN.queue.push(e); if (AN.queue.length >= 20) flushAnalytics(); }
}
function flushAnalytics() {
  if (!AN.queue.length || !CFG.analytics.endpoint) return;
  const body = JSON.stringify(AN.queue.splice(0, AN.queue.length));
  try { navigator.sendBeacon(CFG.analytics.endpoint, new Blob([body], { type: 'application/json' })); } catch (e) { /* yok say */ }
}
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAnalytics(); });
addEventListener('pagehide', flushAnalytics);

// ---------- dil ----------
function applyStatic() {
  document.documentElement.lang = LANG;
  document.title = `${CFG.name} · ${t('eyebrow')}`;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
  $('stName').textContent = CFG.name;
  const sub = CFG.subtitle; $('stSub').textContent = typeof sub === 'string' ? sub : sub[LANG] || sub.en || sub.tr || '';
  $('langSel').value = LANG;
  $('lgSold').textContent = LIVE ? t('lgSoldLive') : t('lgSold');
  $('lgLogeItem').hidden = !CFG.loge.stands.length;
  $('lgAwayItem').hidden = !Object.values(CFG.categories).some((c) => String(c).startsWith('misafir'));
  const foot = $('foot'); foot.textContent = (LIVE ? t('footLive') : t('foot')) + (CFG.surroundings === 'kadikoy' ? ' ' + t('footOsm') : '');
  if (CFG.surroundings === 'kadikoy') {
    foot.appendChild(document.createElement('br')); foot.appendChild(document.createTextNode('© '));
    const a = document.createElement('a'); a.href = 'https://www.openstreetmap.org/copyright'; a.target = '_blank'; a.rel = 'noopener'; a.textContent = t('osmCredit');
    foot.appendChild(a); foot.appendChild(document.createTextNode(' (ODbL)'));
  }
  $('total').textContent = t('seats', nf(seats.length));
  $('btnTour').textContent = touring ? t('tourStop') : t('tour');
  $('btnNight').textContent = night ? t('dayBtn') : t('nightBtn');
  roofLabel();
}
function setLang(l) {
  if (!hasLang(l) || l === LANG) return;
  LANG = l; setMoney();
  try { localStorage.setItem('seatview.lang', l); } catch (e) { /* yok say */ }
  try { if (!EMBED) { const u = new URL(location.href); u.searchParams.set('lang', l); history.replaceState(null, '', u); } } catch (e) { /* yok say */ }
  hideTip(); applyStatic(); buildMap(); paintMapSun(); updateSunInfo(); ui();
  track('lang', { to: l });
}
$('langSel').onchange = (e) => setLang(e.target.value);
const hasLang = (l) => typeof l === 'string' && Object.prototype.hasOwnProperty.call(LANGS, l);
// takvimde gerçekten var olan bir gün mü (2026-02-31 gibi değerler reddedilir)
function validDate(d) { if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false; const x = new Date(d + 'T00:00:00Z'); return !isNaN(x) && x.toISOString().slice(0, 10) === d; }
const parseHHMM = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(v || ''); if (!m) return null; const x = +m[1] * 60 + +m[2]; return x >= 540 && x <= 1290 ? Math.round(x / 15) * 15 : null; };

// ---------- başlat ----------
if (EMBED) { $('app').classList.add('embed'); $('btnCheckout').hidden = false; }
applyStatic();
buildMap();
resize();
camera.position.copy(HOME.pos.clone().sub(HOME.target).multiplyScalar(homeScale()).add(HOME.target)); controls.update();
// başlangıç: bağlantıdaki koltuk, yoksa tanımdaki başlangıç bloğunda boş bir koltuk (bilet ve görüş hazır gelir)
const startBlk = blocks.find((b) => b.code === CFG.start.stand && b.tier === CFG.start.tier && (!CFG.start.block || b.letter === CFG.start.block)) || blocks[0];
const linkSeat = seatById(QS.get('seat'));
function startSeat() {   // başlangıç bloğu tükenmişse aynı tribün ve kattaki en yakın bloktan boş bir koltuk
  const same = blocks.filter((b) => b.si === startBlk.si && b.tier === startBlk.tier && b.forSale).sort((x, y) => Math.abs(x.id - startBlk.id) - Math.abs(y.id - startBlk.id));
  for (const b of [startBlk, ...same]) { const i = bestSeat(b); if (b.forSale && !sold[i]) return i; }
  return bestSeat(startBlk);
}
setCurrent(linkSeat >= 0 ? linkSeat : startSeat()); focusBlk = seats[current].block;
marker.visible = true;
$('loading').hidden = true;
seatLOD(false); renderer.shadowMap.needsUpdate = true;
controls.addEventListener('change', () => (dirty = true));
{ const d = QS.get('date'); if (validDate(d)) SUN.date = d; }
{ const m = parseHHMM(QS.get('time')); if (m != null) SUN.min = m; }
$('sunDate').value = SUN.date;
$('sunTime').value = SUN.min;
refreshSun(); ui();
requestAnimationFrame(loop);
ready = true;
track('open', { embed: EMBED, device: coarse ? 'touch' : 'desktop', linked: linkSeat >= 0 });
post('seatview:ready', { stadium: CFG.id, seats: seats.length, languages: Object.keys(LANGS) });
if (linkSeat >= 0) { if (QS.get('view') === 'seat') enterSeat(linkSeat, 2400); else goBlock(blocks[seats[linkSeat].block], { seat: linkSeat }); }
window.__stadium = {
  redraw: () => { dirty = true; }, camera, controls, seats, blocks, layout, sold, locas, CFG,
  seatId, seatById, setLang, applyInventory, get lang() { return LANG; },
  analytics: { events: () => AN.events.slice(), export: () => JSON.stringify(AN.events) },
  selectSeat, enterSeat, enterLoca, goStadium, goStand, goBlock, goOrbit: goStadium, tour, renderThumb,
  hoverAt: (x, y) => doHover(x, y),
  // sunum/kayıt yardımcıları: bir koltuğun ya da tribünün ekrandaki yeri, koltukta bakış yönünü kaydırma
  seatScreen: (i) => { const s = seats[i], v = new V3(s.x, s.y + 0.5, s.z).project(camera), r = canvas.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  standScreen: (si) => { const v = standView(si).tgt.clone().project(camera), r = canvas.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; },
  look: (dy, dp = 0) => { if (mode !== 'seat') return; yaw += dy; pitch = Math.max(-1.2, Math.min(1.1, pitch + dp)); camera.quaternion.copy(quatFrom(yaw, pitch)); dirty = true; }, SUN, refreshSun, setSunTime, sunFrac, pickAt: (x, y, c) => pickSeat(rayAt(x, y), !!c), get hov() { return hov; }, get mode() { return mode; }, get stage() { return stage; }, get current() { return current; },
};

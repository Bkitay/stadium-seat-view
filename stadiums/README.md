# Stat tanımları

Her stat tek bir JSON dosyasıdır. Oturma planındaki bilgiler (tribün adları, blok harfleri, sıra sayıları) ve
birkaç ölçü girilir; model, koltuklar, oturma planı, güneş hesabı ve arayüz bu dosyadan kurulur.

```bash
node tools/stadium.mjs yeni ornek-arena "Örnek Arena"      # stadiums/ornek-arena.json şablonu
node tools/stadium.mjs kontrol stadiums/ornek-arena.json   # denetim + tribün/kat/blok/koltuk sayıları
node tools/stadium.mjs koltuklar stadiums/ornek-arena.json # bilet sistemiyle eşleşecek koltuk listesi (CSV)
node tools/stadium.mjs derle stadiums/ornek-arena.json     # out/ornek-arena.html
```

Kontrol çıktısındaki koltuk sayılarını kulübün resmi kapasitesiyle karşılaştırın; tutmuyorsa sıra sayısını
(`params.lower.rows`, `params.upper.rows`) ya da blok sayılarını düzeltin.

## Alanlar

| Alan | Zorunlu | Anlamı |
|---|---|---|
| `id` | ✓ | Küçük harf, rakam, tire. Dosya ve analitik kimliği. |
| `name` | ✓ | Stadın adı (sayfa başlığı). |
| `subtitle` | | Alt başlık; dile göre nesne (`{"tr": "...", "en": "..."}`) ya da düz metin. |
| `geo` | ✓ | `lat`, `lon`, `tz` (UTC farkı, saat). Güneş hesabı için. |
| `north` | ✓* | +X tribününün (2. tribün) pusula yönü, derece. Haritadan ölçülür. Chobani'de `"osm"`. |
| `surroundings` | | `"plain"` (sade zemin, meydan, yol, ağaç) ya da `"kadikoy"` (yalnızca Chobani). |
| `currency` | | `TRY`, `EUR`, `GBP`… (fiyat gösterimi). |
| `params` | | Ölçüler; verilmeyenler varsayılan. `pitch` (saha L×W), `inner` (alt kat ön duvarının yarı boyları `a`, `b` ve köşe yarıçapı `r`), `lower.rows`, `upper.rows`, basamak derinlikleri. |
| `stands` | ✓ | Tam 4 tribün, sırayla: uzun kenar (-Z), kale arkası (+X), uzun kenar (+Z), kale arkası (-X). Her biri: `name`, `short` (2–4 büyük harf, koltuk kimliğinin başı), `lowerBlocks`, `upperBlocks`, `lowerFirst`/`upperFirst` (ilk blok harfi), `colors` (alt/loca/üst kat koltuk rengi, `seatPalette` sırası), `price` (alt/loca/üst örnek fiyat). |
| `loge` | | Loca katı: `stands` (hangi tribünlerde, sıra no), `span` (düz kenarın hangi kısmı, 0–1), `blocks`, `price` (kişi başı). Locasız stat için `"stands": []`. |
| `seatPalette` | | Koltuk renkleri (`#rrggbb`), en az 5; 5. renk basın koltukları içindir. |
| `seatTexts` | | Koltuklarla yazılmış yazılar: `stand`, `tier` (0 alt, 2 üst), `text`, `u`/`v` (yazının tribündeki yatay/dikey aralığı), `on`/`off` (renk sırası). |
| `categories` | | Blok sınıfları: `"KOD-kat-harf": "vip" \| "basin" \| "misafir" \| "misafir-kismen"` (kat: 0 alt, 1 loca, 2 üst). |
| `categoryPrices` | | Sınıfa göre sabit örnek fiyat. |
| `tunnel` | | Ana tribün (-Z) önünde yedek kulübeleri ve oyuncu tüneli. |
| `decor` | | `boardText` (saha kenarı panoları), `pitchText`, `roofTexts` ([güney, kuzey]), `cornerSign`, `pylons`, `pylonBoard`, `fasciaText`. |
| `start` | | Açılıştaki koltuk: `stand` (kısa kod), `tier`, `block`. |
| `embed.allowedOrigins` | | Canlı fiyat/doluluk gönderebilecek bilet siteleri (`https://...`). Boşsa yalnızca aynı site; diğer siteler gömebilir ama veriyi değiştiremez. |
| `analytics.endpoint` | | Olayların toplu gönderileceği `https://` adres. Boşsa olaylar yalnızca gömen sayfaya iletilir. |

\* `"osm"` yalnızca Kadıköy çevresiyle geçerlidir.

## Kısıtlar

Geometri köşeleri yuvarlatılmış dikdörtgen bir kase varsayar (Avrupa futbol statlarının çoğu): iki kat, isteğe bağlı
loca bandı, dört tribün. Oval atletizm pistli statlar ya da tek katlı tribünler için geometri modülünün
genişletilmesi gerekir.

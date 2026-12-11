# Seat View

**See the pitch from your seat before you buy the ticket.** A browser-based 3D "view from seat" layer for stadium
ticketing, prototyped on Chobani Stadium (Fenerbahçe Şükrü Saraçoğlu, Istanbul): every one of its 47,122 seats is
modelled, and clicking a seat puts the camera at that seat's eye height.

**Live demo:** https://bkitay.github.io/stadium-seat-view/ · [example of a second stadium built from one JSON file](https://bkitay.github.io/stadium-seat-view/dist/ornek-arena.html) ·
[analytics report (sample data)](https://bkitay.github.io/stadium-seat-view/dist/rapor.html) ·
[ticketing-site embed example](https://bkitay.github.io/stadium-seat-view/examples/embed.html)

> Prototype. Not an official ticketing system and not affiliated with any club, sponsor or ticketing platform.
> Prices and availability are **sample data**.

## What it does

- **Stadium → stand → block → seat.** Hover to see price and free seats; each click flies the camera one level down.
- **Ticket card.** Live view from the seat, block/row/seat, price, distance to the centre spot, eye height, sightline
  quality, and whether the seat is under the roof.
- **View from the seat.** Look around and zoom from the exact seat; upgrade into a furnished VIP box.
- **Sun and shade.** Pick the match date and kick-off time: the sun is placed where it really is over the stadium.
  Each seat shows how much of the match it spends in the sun and whether the sun is in your eyes; a sun map colours
  the whole bowl; the ticket shows the seat's sun calendar for the year.
- **Day and night.** Sky, light and reflections change continuously with the time; floodlights, stand lights, LED
  ribbon and screens come on at night.
- **Four languages.** Turkish, English, Italian, Spanish (`?lang=it`), picked from the browser language.
- **Seat links.** Every seat has a ticketing-style ID (`MAR-ALT-E-12-08`); "Copy link" opens that exact seat:
  `?seat=MAR-ALT-E-12-08&view=seat&date=2026-10-04&time=20:45&lang=en`.
- **Embed in a ticketing site.** `?embed=1` runs inside an iframe with a small `postMessage` API: the ticketing site
  sends live prices and availability, the view reports the selected seat and the "continue with this seat" click.
  See `examples/embed.html`.
- **Anonymous analytics.** Counts which stands, blocks and seats are looked at and which ones lead to a purchase
  click. No cookies, no personal data, Do Not Track respected. `dist/rapor.html` shows interest, conversion and
  "viewed a lot, bought little" blocks.
- **New stadiums from one file.** A stadium is a single JSON definition filled in from its seating plan
  (`stadiums/`); the model, seats, seat map, sun model and UI are built from it.
- **Desktop and mobile**, no install.

## Quick start

```bash
npm install
npm run build                      # dist/index.html + dist/rapor.html
npm run pages                      # also builds the example stadium for GitHub Pages
python3 build.py out/demo.html --min                  # minified single file
```

`dist/index.html` opens directly in a browser (three.js 0.160 loads from jsDelivr).

### A new stadium

```bash
node tools/stadium.mjs yeni my-arena "My Arena"        # template: stadiums/my-arena.json
node tools/stadium.mjs kontrol stadiums/my-arena.json  # validate; prints blocks and seats per stand
node tools/stadium.mjs koltuklar stadiums/my-arena.json   # seat list (CSV) to match ticketing IDs
node tools/stadium.mjs derle stadiums/my-arena.json    # out/my-arena.html
```

Field reference: `stadiums/README.md`. The geometry assumes a rounded-rectangle, two-tier football bowl with an
optional box level; oval athletics bowls would need the geometry module extended.

### Embedding

```js
frame.contentWindow.postMessage({ type: 'seatview:inventory', reset: 'free',
  blocks: { 'MAR-ALT-E': { price: 3100, forSale: true } }, sold: ['MAR-ALT-E-10-12'] }, viewOrigin);
// replies: seatview:ready · seatview:seat · seatview:checkout · seatview:event
```

Live inventory is accepted only from origins listed in the stadium's `embed.allowedOrigins` (or the same site), so
another site can embed the view but cannot present fake prices as live data. Details: `SECURITY.md`.

## Contents

| Path | What |
|---|---|
| `src/core.mjs` | Stadium geometry: bowl, tiers, seats, roof, facade, pitch markings, surroundings |
| `src/app.js` | UI, camera, sun and lighting, seat links, embedding, analytics |
| `src/i18n.js` | UI strings (TR, EN, IT, ES) |
| `src/report.html` | Analytics report page |
| `src/osm_data.mjs` | OpenStreetMap data around the stadium (local metres) |
| `stadiums/` | Stadium definitions (`chobani.json`, fictional `ornek.json`) and field reference |
| `build.py` | `src/` + a stadium definition → one self-contained HTML file |
| `examples/embed.html` | Ticketing-site embed example |
| `tools/stadium.mjs` | New stadium: template, validation, seat list, build |
| `tools/shot.cjs` | Development screenshots |
| `tools/blender/render.py` | Photorealistic renders from any seat with Blender Cycles |
| `export.html`, `export.cjs` | GLB/COLLADA export: `npx playwright install chromium` once, `npm run serve` in one terminal, then `npm run export`; results go to `out/` |
| `models/` | Stadium and surroundings models (GLB) |
| `data/chobani_koltuklar.csv` | All 47,122 seats: ID, stand, tier, block, row, number, position, eye point, view direction |
| `data/ornek_analitik.json` | Sample analytics events (not real user data) |

## Photorealistic renders (Blender)

Same coordinates as the web view, so a seat's render matches its live view exactly.

```bash
blender -b -P tools/blender/render.py -- --view seat --seat MAR-ALT-E-12-08 --samples 256 --gpu --out out/seat.png
blender -b -P tools/blender/render.py -- --view stand --stand MAR --date 2026-06-21 --time 18:30
```

## About the model

- **Coordinates:** metres, Y up, origin at the centre spot. +X North stand, −X Spor Toto, −Z Fenerium, +Z Maraton.
- **Stands and blocks** follow the club's public seating plan: Maraton and Fenerium A–I; North and Spor Toto lower
  tier I–P, upper tier A–H. Boxes in the middle of Maraton and Fenerium.
- **Pitch** 105×68 m. Tier rakes come from a sightline (C-value) calculation.
- **Dimensions** are estimated from public sources and photos; some are approximate.
- **Brands:** no club crest or sponsor logo is modelled; pitch-side boards are unbranded.

## Credits and licences

- Code: MIT (`LICENSE`). Third-party data, components and names: `NOTICE`.
- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL 1.0 — `src/osm_data.mjs`
  and the surroundings models derived from it.
- [three.js](https://threejs.org), MIT.
- Block layout cross-checked against the fan project [saracoglu3d](https://github.com/oksuzdogukan/saracoglu3d).

---

**Türkçe:** Bilet almadan önce oturacağın koltuktan sahayı gösteren, tarayıcıda çalışan 3D koltuk görünümü.
Chobani Stadyumu'nun 47.122 koltuğu modellendi. Arayüz Türkçe, İngilizce, İtalyanca ve İspanyolca. Prototiptir;
fiyatlar ve doluluk örnek veridir, hiçbir kulüp ya da bilet platformuyla resmi bağlantısı yoktur.

const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const w = +process.env.W || 1440, h = +process.env.H || 900;
  const p = await b.newPage({ viewport: { width: w, height: h } });
  p.on('console', m => console.log('console:', m.type(), m.text().slice(0, 300)));
  p.on('pageerror', e => console.log('pageerror:', e.message));
  await p.route('**/*', r => {
    const u = r.request().url();
    const m = u.match(/cdn\.jsdelivr\.net\/npm\/three@0\.160\.0\/(.*)$/);
    if (m) return r.fulfill({ path: path.join(__dirname, '..', 'node_modules/three', m[1]), contentType: 'text/javascript' });
    if (u.startsWith('file://')) return r.continue();
    return r.abort();
  });
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light}body{margin:0;font:14px system-ui}[hidden]{display:none!important}</style></head><body>' + fs.readFileSync(process.argv[2], 'utf8') + '</body></html>';
  fs.writeFileSync('' + require('path').join(require('os').tmpdir(), 'koltuk-test.html') + '', html);
  await p.goto('file://' + require('path').join(require('os').tmpdir(), 'koltuk-test.html') + '');
  await p.waitForFunction(() => window.__stadium, null, { timeout: 120000 });
  await p.waitForTimeout(1500);
  const info = await p.evaluate(() => { const s = window.__stadium; const L = s.layout;
    const byTier = [0,0]; s.seats.forEach(x => byTier[s.blocks[x.block].tier]++);
    return { seats: s.seats.length, byTier, blocks: s.blocks.length, lowerTop: L.hWalk, h0U: L.h0U, hTop: L.hTop, lowerEnd: L.lowerEnd, upperEnd: L.upperEnd, roof: L.roof,
      cL: L.lower.map(r => r.c && +(r.c*100).toFixed(1)), cU: L.upper.map(r => r.c && +(r.c*100).toFixed(1)) }; });
  console.log(JSON.stringify(info));
  await p.screenshot({ path: process.env.OUT1 || 'shot_overview.png', timeout: 240000 });
  const steps = (process.env.STEPS || '').split('|').filter(Boolean);
  let k = 0;
  for (const st of steps) { await p.evaluate(st); await p.waitForTimeout(+process.env.WAIT||2600); await p.screenshot({ path: `shot_${k++}.png`, timeout: 240000 }); }
  await b.close();
})();

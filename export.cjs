// GLB ve koltuk verisini dışa aktarır. Önce kökte bir HTTP sunucusu açın:
//   python3 -m http.server 8765 --bind 127.0.0.1
// sonra: node export.cjs   -> out/saracoglu_ic.glb, out/saracoglu_cevre.glb, out/seats.json
const { chromium } = require('playwright'); const fs = require('fs');
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage();
  p.on('pageerror', (e) => console.log('pageerror', e.message));
  await p.goto(process.env.EXPORT_URL || 'http://127.0.0.1:8765/export.html');
  await p.waitForFunction(() => window.__out, null, { timeout: 300000 });
  const o = await p.evaluate(() => window.__out);
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync('out/saracoglu_ic.glb', Buffer.from(o.glb, 'base64'));
  fs.writeFileSync('out/saracoglu_cevre.glb', Buffer.from(o.env, 'base64'));
  fs.writeFileSync('out/seats.json', o.seats);
  await b.close(); console.log('tamam');
})();

// Renders Penpot boards to PNG through Penpot's own render page (the page its exporter uses).
// Same picture as export_shape, in seconds instead of minutes.
// Usage: node render-boards.mjs <file-id> <page-id> <out-dir> <scale> <board-id>[:name] ... [--no-wait]
// Before rendering it waits until the Penpot workspace open in the same Chrome has saved its edits (render.html
// only shows saved data); --no-wait skips that.
// Chrome and Penpot settings: see penpot-cdp.mjs (PENPOT_URL, PENPOT_CDP or PENPOT_CHROME_PROFILE).

import fs from 'node:fs';
import { connect, openRenderPage, waitForSaved } from './penpot-cdp.mjs';

const argv = process.argv.slice(2);
const noWait = argv.includes('--no-wait');
const [fileId, pageId, outDir, scaleArg, ...boards] = argv.filter((a) => a !== '--no-wait');
if (!fileId || !pageId || !outDir || !boards.length) {
  console.error('usage: node render-boards.mjs <file-id> <page-id> <out-dir> <scale> <board-id>[:name] ...');
  process.exit(1);
}
const scale = Number(scaleArg || 1);
const items = boards.map((b) => {
  const [id, name] = b.split(':');
  return { id, name: name || id };
});

const started = Date.now();
let session;
try {
  session = await connect();
  const { tab, penpot, cdp } = session;
  if (!noWait) {
    const waited = await waitForSaved(cdp, penpot);
    if (waited !== null) console.log(`workspace saved (waited ${waited} ms)`);
  }
  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: scale, mobile: false });
  await openRenderPage(tab, penpot, fileId, pageId, items.map((i) => i.id));
  fs.mkdirSync(outDir, { recursive: true });
  for (const { id, name } of items) {
    const rect = await tab.evaluate(
      `(() => { const r = document.getElementById('screenshot-${id}').getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }; })()`,
    );
    if (!(rect.width >= 1 && rect.height >= 1)) throw new Error(`object ${id} (${name}) rendered empty; check the board id and page id`);
    const shot = await tab.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...rect, scale: 1 } });
    fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(shot.data, 'base64'));
    console.log(`${name}.png ${Math.round(rect.width * scale)}x${Math.round(rect.height * scale)}`);
  }
  console.log(`done in ${Date.now() - started} ms`);
} catch (err) {
  console.error(`render-boards: ${err.message}`);
  process.exitCode = 1;
} finally {
  await session?.close();
}

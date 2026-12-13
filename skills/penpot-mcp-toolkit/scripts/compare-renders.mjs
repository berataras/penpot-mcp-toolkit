// Compares two folders of PNG renders (e.g. render-boards.mjs output before and after a bulk change)
// and writes a diff image per changed file: the "after" picture dimmed, changed pixels in red,
// the changed area boxed. Needs Chrome (any, no Penpot session); it starts a throwaway headless one.
// Usage: node compare-renders.mjs <before-dir> <after-dir> [diff-dir] [--threshold 24]
// Output: one line per file name; exit code 0 if nothing changed, 2 if something did.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChrome, openTab } from './penpot-cdp.mjs';

const args = process.argv.slice(2);
const ti = args.indexOf('--threshold');
const threshold = ti === -1 ? 24 : Number(args.splice(ti, 2)[1]);
const [beforeDir, afterDir, diffDir = join(afterDir ?? '.', '..', 'diff')] = args;
if (!beforeDir || !afterDir) {
  console.error('usage: node compare-renders.mjs <before-dir> <after-dir> [diff-dir] [--threshold 24]');
  process.exit(1);
}

const pngs = (dir) => new Set(readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')));
const before = pngs(beforeDir);
const after = pngs(afterDir);
const names = [...new Set([...before, ...after])].sort();

const profile = mkdtempSync(join(tmpdir(), 'penpot-compare-'));
let chrome;
let tab;
let changed = 0;
try {
  chrome = await launchChrome(profile);
  tab = await openTab(chrome.cdp);
  mkdirSync(diffDir, { recursive: true });
  for (const name of names) {
    if (!before.has(name)) { console.log(`${name}: new`); changed++; continue; }
    if (!after.has(name)) { console.log(`${name}: missing after`); changed++; continue; }
    const a = readFileSync(join(beforeDir, name)).toString('base64');
    const b = readFileSync(join(afterDir, name)).toString('base64');
    const r = await tab.evaluate(`(async () => {
      const load = (src) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
      const [A, B] = await Promise.all([load('data:image/png;base64,${a}'), load('data:image/png;base64,${b}')]);
      if (A.width !== B.width || A.height !== B.height) return { size: [A.width, A.height, B.width, B.height] };
      const w = A.width, h = A.height;
      const ctx = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x; };
      const da = ctx(A).getImageData(0, 0, w, h).data, db = ctx(B).getImageData(0, 0, w, h).data;
      const out = new OffscreenCanvas(w, h), ox = out.getContext('2d');
      ox.globalAlpha = 0.35; ox.drawImage(B, 0, 0); ox.globalAlpha = 1;
      const od = ox.getImageData(0, 0, w, h), o = od.data;
      let n = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
        if (d > ${threshold}) {
          n++; o[i] = 255; o[i + 1] = 0; o[i + 2] = 0; o[i + 3] = 255;
          const p = i / 4, x = p % w, y = (p - x) / w;
          if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
        }
      }
      if (!n) return { n: 0, total: w * h };
      ox.putImageData(od, 0, 0);
      ox.strokeStyle = '#FF0000'; ox.lineWidth = 2; ox.strokeRect(x0 - 3, y0 - 3, x1 - x0 + 7, y1 - y0 + 7);
      const blob = await out.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return { n, total: w * h, box: [x0, y0, x1 - x0 + 1, y1 - y0 + 1], png: btoa(s) };
    })()`);
    if (r.size) {
      console.log(`${name}: size changed ${r.size[0]}x${r.size[1]} -> ${r.size[2]}x${r.size[3]}`);
      changed++;
    } else if (!r.n) {
      console.log(`${name}: same`);
    } else {
      writeFileSync(join(diffDir, name), Buffer.from(r.png, 'base64'));
      const pct = ((r.n / r.total) * 100).toFixed(2);
      console.log(`${name}: ${pct}% changed, area ${r.box.join(',')} (x,y,w,h) -> ${join(diffDir, name)}`);
      changed++;
    }
  }
  console.log(`${changed} of ${names.length} changed`);
  if (changed) process.exitCode = 2;
} catch (err) {
  console.error(`compare-renders: ${err.message}`);
  process.exitCode = 1;
} finally {
  await tab?.close();
  await chrome?.stop();
  rmSync(profile, { recursive: true, force: true });
}

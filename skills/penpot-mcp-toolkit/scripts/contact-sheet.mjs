// Puts many PNG renders (e.g. render-boards.mjs output) on one or more contact sheets, each picture
// with its file name above it, so dozens of boards can be reviewed in a few image reads.
// Needs Chrome (any, no Penpot session); it starts a throwaway headless one.
// Usage: node contact-sheet.mjs <png-dir> <out.png> [--cols 3] [--width 600] [--per-sheet 9] [--match <regex>]
// With more pictures than --per-sheet it writes out-1.png, out-2.png, ...

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChrome, openTab } from './penpot-cdp.mjs';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i === -1 ? def : args.splice(i, 2)[1];
};
const cols = Number(opt('--cols', 3));
const width = Number(opt('--width', 600));
const perSheet = Number(opt('--per-sheet', 9));
const match = opt('--match', null);
const [dir, out] = args;
if (!dir || !out) {
  console.error('usage: node contact-sheet.mjs <png-dir> <out.png> [--cols 3] [--width 600] [--per-sheet 9] [--match <regex>]');
  process.exit(1);
}

const files = readdirSync(dir)
  .filter((f) => f.toLowerCase().endsWith('.png') && (!match || new RegExp(match).test(f)))
  .sort();
if (!files.length) {
  console.error('contact-sheet: no matching PNG files');
  process.exit(1);
}

const groups = [];
for (let i = 0; i < files.length; i += perSheet) groups.push(files.slice(i, i + perSheet));
const outName = (n) => (groups.length === 1 ? out : out.replace(/(\.png)?$/i, `-${n + 1}.png`));

const profile = mkdtempSync(join(tmpdir(), 'penpot-sheet-'));
let chrome;
let tab;
try {
  chrome = await launchChrome(profile);
  tab = await openTab(chrome.cdp);
  for (const [n, group] of groups.entries()) {
    const items = group.map((f) => ({ name: f, src: `data:image/png;base64,${readFileSync(join(dir, f)).toString('base64')}` }));
    const r = await tab.evaluate(`(async () => {
      const items = ${JSON.stringify(items)};
      const load = (src) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });
      const imgs = await Promise.all(items.map((it) => load(it.src)));
      const W = ${width}, C = ${cols}, gap = 8, label = 18;
      const hs = imgs.map((im) => Math.round(im.height * W / im.width));
      const rows = [];
      for (let i = 0; i < imgs.length; i += C) rows.push(Math.max(...hs.slice(i, i + C)));
      const cw = C * W + (C + 1) * gap, ch = rows.reduce((s, h) => s + h + label + gap, gap);
      const c = new OffscreenCanvas(cw, ch), x = c.getContext('2d');
      x.fillStyle = '#888888'; x.fillRect(0, 0, cw, ch);
      x.font = '13px sans-serif'; x.textBaseline = 'middle';
      let y = gap;
      rows.forEach((rh, r) => {
        for (let k = 0; k < C; k++) {
          const i = r * C + k; if (i >= imgs.length) break;
          const px = gap + k * (W + gap);
          x.fillStyle = '#FFFFFF'; x.fillRect(px, y, W, label);
          x.fillStyle = '#000000'; x.fillText(items[i].name.replace(/\\.png$/i, ''), px + 4, y + label / 2, W - 8);
          x.drawImage(imgs[i], px, y + label, W, hs[i]);
        }
        y += rh + label + gap;
      });
      const blob = await c.convertToBlob({ type: 'image/png' });
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return { w: cw, h: ch, png: btoa(s) };
    })()`);
    const file = outName(n);
    writeFileSync(file, Buffer.from(r.png, 'base64'));
    console.log(`${file} ${r.w}x${r.h} (${group.length} pictures)`);
  }
} catch (err) {
  console.error(`contact-sheet: ${err.message}`);
  process.exitCode = 1;
} finally {
  await tab?.close();
  await chrome?.stop();
  rmSync(profile, { recursive: true, force: true });
}

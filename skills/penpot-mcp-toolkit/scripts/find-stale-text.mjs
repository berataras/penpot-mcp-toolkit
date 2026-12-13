// Lists text shapes whose stored glyph positions (position-data) lie outside their own box,
// so they render blank or misplaced (seen after swapping or copying component instances).
// Usage: node find-stale-text.mjs <file-id> <page-id> <board-id> ...
//   Pass 00000000-0000-0000-0000-000000000000 as the board id to scan the whole page.
// Chrome and Penpot settings: see penpot-cdp.mjs (PENPOT_URL, PENPOT_CDP or PENPOT_CHROME_PROFILE).
// Output: JSON { <board-id>: { stale: [{ id, text }], overflow: [{ id, text }] } }; {} means nothing found.
// stale = drawn outside the box (fix with the growType toggle); overflow = runs past the bottom of a fixed box.

import { connect, openRenderPage } from './penpot-cdp.mjs';

const [fileId, pageId, ...boards] = process.argv.slice(2);
if (!fileId || !pageId || !boards.length) {
  console.error('usage: node find-stale-text.mjs <file-id> <page-id> <board-id> ...');
  process.exit(1);
}

let session;
try {
  session = await connect();
  const { tab, penpot } = session;
  await openRenderPage(tab, penpot, fileId, pageId, boards, { timeoutMs: 120000 });
  const result = await tab.evaluate(`(() => {
    const out = {};
    for (const bid of ${JSON.stringify(boards)}) {
      const root = document.getElementById('screenshot-' + bid);
      const stale = [];
      const overflow = [];
      for (const c of root.querySelectorAll('.text-container')) {
        const x = +c.getAttribute('x'), y = +c.getAttribute('y'), w = +c.getAttribute('width'), h = +c.getAttribute('height');
        const texts = [...c.querySelectorAll('text')];
        if (!texts.length) continue;
        const inX = (t) => { const tx = +t.getAttribute('x'); return tx >= x - 4 && tx <= x + w + 4; };
        const inBox = (t) => { const ty = +t.getAttribute('y'); return inX(t) && ty >= y - 4 && ty <= y + h + 8; };
        if (texts.every(inBox)) continue;
        const g = c.closest('[id^="shape-"]');
        const item = { id: g ? g.id.slice(6) : null, text: texts.map((t) => t.textContent).join(' ').slice(0, 30) };
        // Overflow: the text starts in its box and only runs past the bottom (a fixed box that is too short).
        // Stale: glyphs are drawn somewhere else (old position-data), so the box itself looks empty.
        const top = texts.reduce((a, t) => (+t.getAttribute('y') < +a.getAttribute('y') ? t : a));
        if (inBox(top) && texts.every(inX)) overflow.push(item);
        else stale.push(item);
      }
      if (stale.length || overflow.length) out[bid] = { stale, overflow };
    }
    return out;
  })()`);
  console.log(JSON.stringify(result));
} catch (err) {
  console.error(`find-stale-text: ${err.message}`);
  process.exitCode = 1;
} finally {
  await session?.close();
}

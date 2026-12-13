// Lists text shapes whose stored glyph positions (position-data) lie outside their own box,
// so they render blank or misplaced (seen after swapping or copying component instances).
// Usage: node find-stale-text.mjs <file-id> <page-id> <board-id> ...
//   Pass 00000000-0000-0000-0000-000000000000 as the board id to scan the whole page.
// Chrome and Penpot settings: see penpot-cdp.mjs (PENPOT_URL, PENPOT_CDP or PENPOT_CHROME_PROFILE).
// Output: JSON { <board-id>: [{ id, text }] }; {} means nothing stale.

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
      for (const c of root.querySelectorAll('.text-container')) {
        const x = +c.getAttribute('x'), y = +c.getAttribute('y'), w = +c.getAttribute('width'), h = +c.getAttribute('height');
        const texts = [...c.querySelectorAll('text')];
        const bad = texts.some((t) => {
          const tx = +t.getAttribute('x'), ty = +t.getAttribute('y');
          return tx < x - 4 || tx > x + w + 4 || ty < y - 4 || ty > y + h + 8;
        });
        if (bad) {
          const g = c.closest('[id^="shape-"]');
          stale.push({ id: g ? g.id.slice(6) : null, text: texts.map((t) => t.textContent).join(' ').slice(0, 30) });
        }
      }
      if (stale.length) out[bid] = stale;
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

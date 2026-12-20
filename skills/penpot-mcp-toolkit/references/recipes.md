# execute_code recipes

Tested on self-hosted Penpot 2.19.5. Each block is one `execute_code` call. Switch pages in a call of its own.

## Fix texts that render blank (stale position-data)

Get the ids from `scripts/find-stale-text.mjs` (the `stale` list, not `overflow`). Open the page first.

```javascript
// Fix 1 (page active): switch each text to another grow type so Penpot lays it out again.
storage.staleIds = ["<text-id>", "<text-id>"];
const page = penpot.currentPage;
storage.staleFix = [];
for (const id of storage.staleIds ?? []) {
  const text = page.getShapeById(id);
  if (!text || text.type !== "text") continue;
  storage.staleFix.push({ id, growType: text.growType, width: text.width, height: text.height });
  text.growType = text.growType === "fixed" ? "auto-height" : "fixed";
}
return storage.staleFix;
```

```javascript
// Fix 2 (same page, separate call): restore the grow type, and the size of fixed texts.
const page = penpot.currentPage;
const restored = [];
for (const e of storage.staleFix ?? []) {
  const text = page.getShapeById(e.id);
  if (!text) continue;
  text.growType = e.growType;
  if (e.growType === "fixed") text.resize(e.width, e.height);
  restored.push(e.id);
}
await penpot.waitForLayoutUpdate();
return restored.map((id) => {
  const t = page.getShapeById(id);
  return { id, growType: t.growType, w: t.width, h: t.height };
});
```

Wait about 10 seconds (the render page reads the saved file), then run `find-stale-text.mjs` again; the texts should be gone from `stale`. Texts in `overflow` are a different problem: a fixed box that is too short for its text. Make the box taller, or set `growType = "auto-height"`, if the user agrees.

## Lay out screens in rows

One row per journey, its states left to right, each state's screens (device versions) side by side, a label above each state, a heading above the row, each screen's note right under it and as wide as the screen. Positions are absolute at the page root.

```javascript
// Layout 1: define the helper once per session (kept in storage).
// row = { heading, states: [{ label, screens: [{ boardId, noteId? }] }] }
storage.layoutRow = async (row, top, opts = {}) => {
  const o = { x: 0, gap: 80, stateGap: 200, headingGap: 40, labelGap: 24, noteGap: 24, headingSize: "64", labelSize: "32", color: "#3A3A3C", prefix: "Layout · ", ...opts };
  const page = penpot.currentPage;
  const text = (chars, size, weight) => {
    const t = penpot.createText(chars);
    if (!t) throw new Error("createText returned null");
    t.name = o.prefix + chars;
    t.fontSize = size;
    t.fontWeight = weight;
    if (o.fontFamily) t.fontFamily = o.fontFamily;
    t.fills = [{ fillColor: o.color, fillOpacity: 1 }];
    t.growType = "auto-width";
    penpot.root.appendChild(t);
    return t;
  };
  const heading = text(row.heading, o.headingSize, "700");
  await heading.waitForLayoutUpdate();
  heading.x = o.x;
  heading.y = top;
  let x = o.x;
  let bottom = top + heading.height;
  const labelTop = top + heading.height + o.headingGap;
  const labels = row.states.map((s) => (s.label ? text(s.label, o.labelSize, "600") : null));
  await penpot.waitForLayoutUpdate();
  const labelHeight = Math.max(0, ...labels.filter(Boolean).map((l) => l.height));
  const screenTop = labelTop + (labelHeight ? labelHeight + o.labelGap : 0);
  row.states.forEach((state, i) => {
    if (labels[i]) { labels[i].x = x; labels[i].y = labelTop; }
    for (const screen of state.screens) {
      const board = page.getShapeById(screen.boardId);
      if (!board) continue;
      board.x = x;
      board.y = screenTop;
      let screenBottom = screenTop + board.height;
      const note = screen.noteId ? page.getShapeById(screen.noteId) : null;
      if (note) {
        note.resize(board.width, note.height);
        note.growType = "auto-height"; // resize() switches texts to fixed
        note.x = x;
        note.y = screenBottom + o.noteGap;
        screen._note = note;
      }
      bottom = Math.max(bottom, screenBottom);
      x += board.width + o.gap;
    }
    x += o.stateGap - o.gap;
  });
  await penpot.waitForLayoutUpdate();
  for (const s of row.states.flatMap((st) => st.screens)) if (s._note) bottom = Math.max(bottom, s._note.y + s._note.height);
  return bottom; // the next row starts below this
};
// Before a re-layout, remove the old headings and labels:
storage.removeLayoutTexts = (prefix = "Layout · ") =>
  penpot.root.children.filter((c) => c.type === "text" && c.name.startsWith(prefix)).map((c) => (c.remove(), c.name));
return "defined";
```

```javascript
// Layout 2: a few rows per call. Build the rows from parsed board names (see SKILL.md section 2).
storage.removeLayoutTexts();
const rows = [
  { heading: "Login", states: [
    { label: "Empty", screens: [{ boardId: "<tablet-id>" }, { boardId: "<phone-id>", noteId: "<note-id>" }] },
    { label: "Error", screens: [{ boardId: "<phone-id>", noteId: "<note-id>" }] },
  ] },
];
let y = 0;
for (const row of rows) y = (await storage.layoutRow(row, y)) + 240;
return y;
```

Then run the check below.

## Check for leftovers and overlaps

Read-only, current page. Run it after moves, layouts and previews.

```javascript
const page = penpot.currentPage;
const tempName = /^__|__preview|__transfer/;
const roots = page.root.children;
const leftovers = roots.filter((s) => tempName.test(s.name)).map((s) => `${s.type}|${s.name}|${s.id}`);
const tempComponents = penpot.library.local.components
  .filter((c) => tempName.test(c.name))
  .map((c) => `${c.name}|${c.id}`);
const box = (s) => ({ x0: s.x, y0: s.y, x1: s.x + s.width, y1: s.y + s.height });
const overlaps = [];
for (let i = 0; i < roots.length; i++) {
  const a = box(roots[i]);
  for (let j = i + 1; j < roots.length; j++) {
    const b = box(roots[j]);
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (w > 1 && h > 1) overlaps.push(`${roots[i].name} x ${roots[j].name} (${Math.round(w)}x${Math.round(h)})`);
  }
}
return { leftovers, tempComponents, overlaps, validate: penpot.currentFile.validate() };
```

Name temporary shapes and components with a `__` prefix (`__preview`, `__transfer …`) so this check finds them. A temporary component's main instance takes the component's name.

## Check screens without rendering

Read-only, current page: about 9 seconds for 60 boards. Use it while working; render only to confirm the final look. Per screen board it reports whether the screen is built from a component copy (`copy`) or is a full flat copy (`FLAT`), texts that overlap another text (direct children and one level into child boards; deeper walks with `penpotUtils.findShapes` over every board timed out and suspended the plugin), and top-level shapes that stick out of the board.

```javascript
const boards = penpot.root.children.filter((b) => b.type === 'board' && !/^Note/.test(b.name));
const box = (s) => ({ x0: s.x, y0: s.y, x1: s.x + s.width, y1: s.y + s.height });
const hit = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 2 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 2;
const textsOf = (parent, depth) => parent.children.flatMap((k) => k.type === 'text' ? (k.visible ? [k] : []) : (depth > 0 && k.children && k.visible ? textsOf(k, depth - 1) : []));
return boards.map((b) => {
  const kids = b.children;
  const fromCopy = b.isComponentMainInstance() || kids.some((k) => k.isComponentInstance() && k.width >= b.width * 0.9 && k.height >= b.height * 0.9);
  const groups = [kids.filter((k) => k.type === 'text' && k.visible), ...kids.filter((k) => k.children && k.visible).map((k) => textsOf(k, 1))];
  const overlaps = [];
  for (const g of groups) { const bx = g.map(box); for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (hit(bx[i], bx[j])) overlaps.push(`${g[i].name} x ${g[j].name}`); }
  const B = box(b);
  const outside = kids.filter((k) => { const a = box(k); return a.x1 > B.x1 + 1 || a.y1 > B.y1 + 1 || a.x0 < B.x0 - 1 || a.y0 < B.y0 - 1; }).map((k) => k.name);
  return `${b.name} | ${fromCopy ? 'copy' : 'FLAT'} | overlaps: ${overlaps.slice(0, 4).join('; ')} | outside: ${outside.slice(0, 4).join(', ')}`;
}).join('\n');
```

Overlapping texts are what the eye reads as "shifted": two list rows on top of each other, or a value overridden in a copy that is now wider than its box (a 3-digit BPM running into the "BPM" label next to it). A right-aligned counter whose wide box covers its label is a false positive. `FLAT` boards do not follow changes to the main screen and drift over time. Shapes "outside" are often intended (content clipped by the screen edge); check those in a render.

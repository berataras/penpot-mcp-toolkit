---
name: penpot-mcp-toolkit
description: Field-tested rules and scripts for changing a Penpot file through the official Penpot MCP server (execute_code) without losing or breaking shapes, plus fast visual checks. Covers safe checkpoints, reading big pages within the output limit, moving shapes between pages (no direct API), laying out boards, rendering boards to PNG in seconds instead of export_shape, before/after visual diffs, finding texts that render blank after component swaps, checking for leftovers and overlaps, and keeping the MCP plugin connected from a headless Chrome. Use whenever an agent edits or reviews a Penpot file through MCP, e.g. "split the screens into pages", "reorganize the boards", "render these boards", "why are these buttons blank".
---

# Penpot MCP toolkit

Lessons from real work on large Penpot files (300+ shapes on a page, 145 screens split into four pages, bulk component swaps) through the official Penpot MCP server and plugin. Read the server's `high_level_overview` once per session first; this skill covers what the overview does not. Tested on self-hosted Penpot 2.19.5.

## 1. Before changing anything

- Save a checkpoint: `await penpot.currentFile.saveVersion("Before <change>")`. Penpot can restore it from the version history if a bulk change goes wrong. Tell the user the label.
- `penpot.currentFile.validate()` returns file errors; run it before and after big changes (expect `[]`).
- If the grouping is not obvious (screens that fit none of the names the user gave, device order, what to do with leftover headings), ask once with concrete options before moving anything.

## 2. Reading big pages without blowing the output limit

- Never return full objects for a whole page. Start with counts per page:
  `penpotUtils.getPages().map(p => ({name: p.name, count: penpotUtils.getPageById(p.id).root.children.length}))`
- Then return one compact line per shape: `` `${c.type[0]}|${c.name}|${Math.round(c.x)},${Math.round(c.y)}|${Math.round(c.width)}x${Math.round(c.height)}` `` joined with `\n`.
- Names usually encode the structure (`Tablet · Editor / Main · portrait`, `Note · <board name>`). Parse names into keys (area, state, device) and keep the parsed map in `storage` instead of re-reading.
- `page.getShapeById(undefined)` throws `Value not valid. Code: :getShapeById`; guard optional ids (`id ? page.getShapeById(id) : null`).

## 3. Moving shapes to another page (there is no direct API)

The plugin API can only change shapes on the active page and has no "move to page". `targetPage.root.appendChild(shape)` throws `Cannot modify a page that is not currently active. Code: :appendChild` on Penpot 2.19.5, both with the source page open and with the target page open. Transfer through a temporary local component instead; it keeps every property, and nested component copies stay linked to their library components. Keep page switches in their own `execute_code` calls and pass ids through `storage`. Move about two shapes per batch.

1. Source page active: check that no shape being moved is or contains a main component (`isComponentMainInstance()` on the shape and its descendants); removing the temporary component later would delete that main. Then `penpot.library.local.createComponent([shape])` per top-level shape and store `{sourceId, name, wrapped: shape.type !== "board", componentId}` in `storage.transfer`.
2. Separate call: `await penpot.openPage(targetPage)`.
3. Target page active, for each entry (skip entries whose `newId` already exists on this page, so the call can be re-run after a partial failure):
   - `const copy = component.instance();` then **immediately** `penpot.root.appendChild(copy);`. A copy created over an existing board silently becomes that board's child and looks "lost" (it leaves `root.children` but `getShapeById` still finds it).
   - `copy.detach();`
   - Non-board shapes (texts, notes) come wrapped in a board: move `copy.children[0]` to `penpot.root` and `copy.remove()` the wrapper.
   - Set the name back and store `newId`.
4. Verify on the target page (read-only call): every new shape exists, `shape.parent.id === penpot.root.id`, `!shape.isComponentInstance()`, counts match.
5. Separate call: open the source page again.
6. Source page active: `component.remove()` for each temporary component. This deletes the component and its main instance, the original shape, which completes the move.

Recovery: removed components sit in `penpot.library.local.deletedComponents`; `c.restore()` brings the original back on the source page.

Copies keep the original page coordinates. Park them far away (e.g. `x = 100000 + i * 1500, y = -50000`) until the layout step if the target page is busy.

## 4. Layout

- Shapes at the root have no layout system; set `x`/`y` directly.
- Notes under screens: `note.resize(board.width, note.height); note.growType = "auto-height";` then `await note.waitForLayoutUpdate()` before reading its new height. `resize()` always switches a text to fixed, so set `growType` again.
- Headings: `penpot.createText(txt)`, `fontFamily`, `fontSize` and `fontWeight` as strings, `fills = [{fillColor: "#3A3A3C", fillOpacity: 1}]`, `growType = "auto-width"`, then `penpot.root.appendChild(t)`. Name them with a prefix (`Journey · `, `State · `) so a re-layout can remove the old ones first.
- After layout, check for overlaps between root children with a simple bounding-box test, and compare shape counts with the expected total.
- New pages from `penpot.createPage()` go to the end of the list and cannot be reordered through the API; ask the user to drag them. `page.remove()` deletes a page.
- A layout that works well for app screens: one page per app area, one horizontal row per journey, the states of a journey side by side, device versions of a state next to each other (large screen, tablet, phone), each screen's note right under it and as wide as the screen. `references/recipes.md` → "Lay out screens in rows" does this from a list of rows.
- After moves, layouts and previews, run `references/recipes.md` → "Check for leftovers and overlaps" (temporary `__` shapes and components, overlapping top-level shapes, `validate()`).

## 5. Checking visually

- Prefer `scripts/render-boards.mjs` (section 7). `export_shape` with `"page"` or a board over ~10,000 px times out, and each call is slow.
- For bulk changes, render the affected boards before and after, then `node scripts/compare-renders.mjs <before-dir> <after-dir> [diff-dir]`: it lists every board as same / changed (percent and area) / size changed / new / missing, and writes a diff image with the changed pixels in red.
- If you must use `export_shape` for a region, build a temporary white preview board (< ~8,500 px wide), `appendChild(shape.clone())` for the shapes in it, export it, then remove the preview board.
- Do not review through screenshots of the workspace tab itself. Its canvas stays on the frame drawn at load: neither `penpot.viewport` changes, nor selection, nor shortcuts sent over CDP repaint it.
- Always remove temporary boards and components afterwards and confirm nothing named `__preview` / `__transfer` is left.

## 6. Tool behaviour and speed

- `execute_code` times out on long batches (around 100+ component operations) but the work usually finishes. After a timeout, do not retry blindly: query the state (counts, leftover temporary components, positions) and continue from there.
- `storage` keeps functions between calls. Redefining a stored function through `eval(fn.toString())` loses access to `penpotUtils`; write the full function again instead.
- Every `openPage` call is slow; group work per page instead of switching pages per shape.
- Find shapes with `penpot.currentPage.getShapeById(id)` (about 2 ms) after `openPage`. `penpotUtils.findShapeById` walks every page and takes seconds per call; ten of them in one `execute_code` can time out and leave the tab hanging until the browser is restarted.
- The MCP plugin needs an open Penpot tab that is never throttled or suspended, or long builds stop half way and unsaved edits are lost. `scripts/mcp-browser.mjs start` keeps it in a headless Chrome with the right flags, opens the file and presses MCP → "Connect" ("Connect here" before Penpot 2.20; see section 7). Restarting that Chrome interrupts any agent working in the file; only one tab per Penpot user can hold the MCP connection.
- Keep pages light: delete replaced boards and stray helper shapes once the new version is approved (checkpoint first, list what was removed), downscale embedded photos to at most 2× their shown size, split very large pages.
- Build repeated designs as components (one main per frame layout, language and device versions as copies with overrides), so a fix to the main reaches every set.
- Build every state screen (sheet, dialog, menu, popover open) as a copy of the screen's main component with the layer on top, never as a full flat copy of the screen: flat copies miss every later change to the main screen and are what makes a page look "shifted" over time. To turn flat copies into copies: make the main screen a component, put a copy at index 0 of each state board, override what differs (title, values, hidden parts), then delete the old screen shapes. Decide what to delete by layer order (everything below the first overlay shape such as `backdrop` belongs to the screen), not by shape names: overlays reuse names like `icon x`, and a name list deletes them too.
- Never `clone()` a large group (hundreds of shapes, e.g. a grid) out of a main component: it timed out after 120 s twice and left the plugin tab suspended, which needs the MCP service and the headless Chrome restarted. To reuse parts of a main screen: `component.instance()`, append it to the target, `detach()`, move the needed children with `appendChild` (restore their absolute `x`/`y` after the move), then remove the rest. That took 4 s for the same grid.
- Changes to a main component made through the plugin API do not always reach copies that carry overrides, and never reached copies nested inside another copy (a toolbar copy inside a screen copy on a state board): a resized child, a new child or a moved child stayed old there, even after saving. After changing a main, check its copies in data (for example the new child's name and the changed width), not only the main. To bring stale copies up to date: record each copy's overrides (texts, hidden children, token overrides), call `copy.resetOverrides()` on the outer copy, then apply the recorded overrides again. Moving a child inside a copy with `setParentXY` works too, but it is a new override that keeps the copy from following later changes.
- Tell the user up front which steps are slow (exports, page switches, image uploads).

## 7. Scripts

All scripts are in `scripts/`, need Node 22+ and no packages, and never write to the file. `render-boards.mjs` and `find-stale-text.mjs` talk to a Chrome that is signed in to Penpot over the Chrome DevTools Protocol and open Penpot's own render page (`render.html?file-id&page-id&route=objects&object-id=…`, the page the Penpot exporter uses) in a new tab. `render.html` is an internal page, and `mcp-browser.mjs` presses buttons in the workspace UI, so a Penpot update may change either.

Settings (environment variables, shared helpers in `scripts/penpot-cdp.mjs`):

- `PENPOT_URL`: Penpot origin. Default `http://localhost:9001`.
- `PENPOT_CDP`: DevTools endpoint of a running Chrome started with `--remote-debugging-port`, for example the headless Chrome that keeps the MCP plugin connected. Default `http://127.0.0.1:9222`.
- `PENPOT_CHROME_PROFILE`: when `PENPOT_CDP` is not set, start a headless Chrome on this profile folder and close it afterwards (a set `PENPOT_CDP` always attaches). Sign in once with `node scripts/penpot-login.mjs` (opens a visible window and waits for the sign-in; the Penpot session cookie lasts about 7 days). `CHROME_PATH` overrides the Chrome binary.

Before rendering, the scripts check the session through `/api/rpc/command/get-profile` and stop with a clear message if it is anonymous. Get `penpot.currentFile.id`, `penpot.currentPage.id` and board ids with `execute_code`.

The render page draws the file as saved on the server, and the workspace saves edits a few seconds later (pending → saving → saved, about 8–15 seconds on a server; longer after bulk changes). `render-boards.mjs` therefore first waits for the save indicator of the workspace open in the same Chrome to show "Saved" (it prints how long it waited); `--no-wait` skips that. Without a workspace tab in that Chrome, wait yourself until the edit is saved, or the picture can still show the old state. Do not sleep for a fixed time instead.

`penpot.generateMarkup([board], {type: "svg"})` returns the live, unsaved SVG in under a second and could skip the save wait, but it is not a reliable final check: in boards built from component copies it ignores hidden overrides and mixes up layer order (status bars that are hidden appear, sheets land under the grid). Use render.html for the final look.

**Keep the MCP plugin connected headless:** `node scripts/mcp-browser.mjs start [file-url] | stop | status | login`

- Settings: `PENPOT_CHROME_PROFILE` (its own profile folder), `PENPOT_FILE_URL` (workspace URL of the file; optional, see below), `PENPOT_CDP_PORT` (default 9222), `PENPOT_URL`, `PENPOT_WAIT` (seconds to wait for Penpot on start, default 600, useful when started at login).
- `login` opens the profile in a visible window once for the sign-in. `start` closes a previous instance, starts headless Chrome, opens the file and connects the MCP; `status` reports whether the MCP is connected.
- Which file `start` opens: the `file-url` argument, else `PENPOT_FILE_URL`, else the last file the MCP was connected to (saved as `mcp-last-file-url` in the profile folder by `start` and by a connected `status`). To move the MCP to another file, run `start '<workspace URL>'`; a watchdog that later restarts it reopens that file, so it never needs a fixed file. The render scripts can then attach to it with `PENPOT_CDP=http://127.0.0.1:<port>`.

**Compare renders:** `node scripts/compare-renders.mjs <before-dir> <after-dir> [diff-dir] [--threshold 24]` (exit code 2 when something changed). It starts a throwaway headless Chrome; no Penpot session needed.

**Render boards:** `node scripts/render-boards.mjs <file-id> <page-id> <out-dir> <scale> <board-id>[:name] ...`

- Five 1320×2868 boards take about 4 s at scale 1; one `export_shape` round for the same boards took about 7 minutes. Use scale 0.33–0.5 for reviews and scale 1 only for final files, once the user approved the look.
- A wrong board or page id stops with "rendered empty".

**Contact sheets:** `node scripts/contact-sheet.mjs <png-dir> <out.png> [--cols 3] [--width 600] [--per-sheet 9] [--match <regex>]` puts many renders on a few labelled sheets (out-1.png, out-2.png …), so 50 boards take 6 image reads instead of 50. Starts a throwaway headless Chrome; no ImageMagick or Python packages needed.

**Check without rendering first:** most layout problems (overlapping texts, values overridden wider than their box, shapes outside the board, flat copies) show up in data in seconds: `references/recipes.md` → "Check screens without rendering". Render only to confirm the final look.

**Find texts that render blank:** `node scripts/find-stale-text.mjs <file-id> <page-id> <board-id> ...` (pass `00000000-0000-0000-0000-000000000000` to scan the whole page).

- Texts in swapped or copied component instances can keep the glyph positions (position-data) of the shape they came from. The data looks right (`characters`, fills, layout), but the canvas and every export draw the text far outside its box, so buttons look blank. In one file a component consolidation left 256 such labels.
- The script prints `{ "<board-id>": { "stale": [{ "id", "text" }], "overflow": [...] } }`; `{}` means nothing found. `stale` texts are drawn outside their box; `overflow` texts start in their box but run past the bottom of a fixed box that is too short. Run it per page after any bulk swap.
- Fix stale texts with `references/recipes.md` → "Fix texts that render blank": switch `growType` to another value, then in a second call set it back (for fixed texts also `resize(w, h)` to the old size). Penpot lays the text out again; a rescan about 10 seconds later shows it persisted. Changing `characters` also works but marks the text as overridden. Overflow is a design decision: ask before making the box taller.

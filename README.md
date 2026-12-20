# penpot-mcp-toolkit

An agent skill and a few small scripts for working on Penpot files through the official [Penpot MCP server](https://help.penpot.app/mcp/), learned on real, large files.

- **Safe bulk edits:** checkpoints, reading big pages within the tool output limit, timeouts, speed rules.
- **Moving shapes between pages:** there is no direct API (`appendChild` into another page throws); a tested transfer through a temporary component that keeps nested component copies linked.
- **Fast visual checks:** render boards to PNG through Penpot's own render page in seconds instead of minutes with `export_shape`.
- **Before/after diffs:** compare two sets of renders and get a diff image per changed board.
- **Contact sheets:** put dozens of renders on a few labelled sheets to review a whole page at once.
- **Checks without rendering:** find flat screen copies, overlapping texts and shapes outside their board from data in seconds.
- **Blank text detection:** find texts that render empty after component swaps (stale glyph positions), tell them apart from texts that overflow their box, and fix them.
- **Headless MCP connection:** keep the MCP plugin connected from a headless Chrome, so no browser tab has to stay open and awake.
- **Recipes:** tested `execute_code` snippets to lay out screens in rows with notes and headings, to check for leftovers and overlaps, and to check screens without rendering.

Tested on self-hosted Penpot 2.19.5 with Claude Code. It complements, not replaces, the general Penpot MCP skills such as [ar27111994/penpot-mcp](https://github.com/ar27111994/penpot-mcp).

## Install

With the [skills CLI](https://skills.sh):

```bash
npx skills add berataras/penpot-mcp-toolkit
```

Or copy `skills/penpot-mcp-toolkit/` into your agent's skills folder (for Claude Code: `~/.claude/skills/` or `.claude/skills/` in a project).

## Scripts

The scripts need Node 22+ and nothing else. They open Penpot's render page in a Chrome that is signed in to Penpot, over the Chrome DevTools Protocol, and only read the file.

Choose how they reach Chrome:

```bash
# A) Attach to a running Chrome (e.g. the one that keeps the MCP plugin connected)
#    started with --remote-debugging-port=9222
export PENPOT_URL=http://localhost:9001
export PENPOT_CDP=http://127.0.0.1:9222

# B) Let the scripts start their own headless Chrome on a separate profile
export PENPOT_URL=https://your-penpot.example.com
export PENPOT_CHROME_PROFILE=~/.penpot-render-profile
node skills/penpot-mcp-toolkit/scripts/penpot-login.mjs   # once: sign in in the window that opens
```

Render boards (ids from `execute_code`: `penpot.currentFile.id`, `penpot.currentPage.id`, board ids):

```bash
node skills/penpot-mcp-toolkit/scripts/render-boards.mjs <file-id> <page-id> ./renders 0.5 <board-id>:home <board-id>:settings
```

Find texts that render blank, for a whole page:

```bash
node skills/penpot-mcp-toolkit/scripts/find-stale-text.mjs <file-id> <page-id> 00000000-0000-0000-0000-000000000000
```

Compare renders before and after a change (the script first waits until the workspace open in the same Chrome has saved its edits, because the render page reads the saved file):

```bash
node skills/penpot-mcp-toolkit/scripts/compare-renders.mjs ./before ./after ./diff
```

Put many renders on a few contact sheets (no Penpot session needed):

```bash
node skills/penpot-mcp-toolkit/scripts/contact-sheet.mjs ./renders ./sheet.png --cols 3 --width 600 --per-sheet 9
```

Keep the MCP plugin connected from a headless Chrome:

```bash
export PENPOT_CHROME_PROFILE=~/.penpot-mcp-profile
node skills/penpot-mcp-toolkit/scripts/mcp-browser.mjs login   # once
node skills/penpot-mcp-toolkit/scripts/mcp-browser.mjs start 'http://localhost:9001/#/workspace?team-id=...&file-id=...'
node skills/penpot-mcp-toolkit/scripts/mcp-browser.mjs start   # later: reopens the last connected file; also status, stop
# the render scripts can attach to it: PENPOT_CDP=http://127.0.0.1:9222
```

Before doing anything, the scripts check that the Chrome is signed in to `PENPOT_URL` and stop with a clear message if not.

### Caveats

- `render.html` is an internal Penpot page, not a documented API, and `mcp-browser.mjs` clicks the workspace's MCP menu. A Penpot update may change either.
- Only tested on self-hosted Penpot. It should work with design.penpot.app in mode B, but that is not verified yet; reports are welcome.

## License

MIT

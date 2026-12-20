// Shared Chrome DevTools Protocol helpers for the Penpot render scripts. Node 22+ (global WebSocket).
//
// Two ways to reach a Chrome that is signed in to Penpot:
//   attach (default): connect to a running Chrome started with --remote-debugging-port.
//     PENPOT_CDP=http://127.0.0.1:9222
//   launch: start a headless Chrome on its own profile, used only by these scripts
//     (only when PENPOT_CDP is not set).
//     PENPOT_CHROME_PROFILE=~/.penpot-render-profile   (sign in once: node penpot-login.mjs)
//     CHROME_PATH=/path/to/chrome                      (optional)
// PENPOT_URL is the Penpot origin, e.g. http://localhost:9001 or https://design.penpot.app.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const ANONYMOUS_ID = '00000000-0000-0000-0000-000000000000';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const config = () => {
  const profile = process.env.PENPOT_CHROME_PROFILE;
  return {
    penpot: (process.env.PENPOT_URL || 'http://localhost:9001').replace(/\/+$/, ''),
    cdp: (process.env.PENPOT_CDP || 'http://127.0.0.1:9222').replace(/\/+$/, ''),
    profile: profile ? resolve(profile.replace(/^~(?=\/|$)/, homedir())) : null,
  };
};

const chromePath = () => {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
    win32: [
      join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    ],
  }[process.platform] ?? [];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome not found; set CHROME_PATH');
  return found;
};

/** Starts Chrome on `profile` and returns its DevTools HTTP endpoint and a stop function. */
export const launchChrome = async (profile, { headless = true, url = 'about:blank', port = 0, detached = false, extraArgs = [] } = {}) => {
  mkdirSync(profile, { recursive: true });
  const portFile = join(profile, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
  ];
  if (headless) args.push('--headless=new');
  args.push(...extraArgs, url);
  // detached: Chrome keeps running after this process exits (used by mcp-browser.mjs).
  const proc = spawn(chromePath(), args, { stdio: 'ignore', detached });
  if (detached) proc.unref();
  let exited = false;
  proc.on('exit', () => { exited = true; });
  // With port 0 Chrome picks a port and writes it to DevToolsActivePort; with a fixed port it may not.
  const readPort = async () => {
    if (port) {
      try {
        return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok ? String(port) : null;
      } catch {
        return null;
      }
    }
    return existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n')[0].trim() || null : null;
  };
  for (let i = 0; i < 100; i++) {
    {
      const activePort = await readPort();
      if (activePort) {
        const cdp = `http://127.0.0.1:${activePort}`;
        return {
          cdp,
          process: proc,
          stop: async () => {
            if (exited) return;
            // Close through DevTools so Chrome writes cookies (the Penpot session) to the profile.
            try {
              const { webSocketDebuggerUrl } = await (await fetch(`${cdp}/json/version`)).json();
              const ws = new WebSocket(webSocketDebuggerUrl);
              await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
              ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
            } catch {
              proc.kill();
            }
            for (let j = 0; j < 100 && !exited; j++) await sleep(100);
            if (!exited) proc.kill();
          },
        };
      }
    }
    if (exited) throw new Error(`Chrome exited at start; is profile ${profile} already open in another Chrome?`);
    await sleep(100);
  }
  proc.kill();
  throw new Error('Chrome did not open its DevTools port');
};

/** Closes the Chrome behind a DevTools endpoint gracefully (Browser.close), so cookies are saved. */
export const closeBrowser = async (cdp) => {
  const { webSocketDebuggerUrl } = await (await fetch(`${cdp}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    try {
      await fetch(`${cdp}/json/version`);
    } catch {
      return true;
    }
  }
  return false;
};

const devtools = async (cdp, path, init) => {
  try {
    return await (await fetch(`${cdp}${path}`, init)).json();
  } catch {
    throw new Error(`No Chrome DevTools endpoint at ${cdp}; start Chrome with --remote-debugging-port or set PENPOT_CHROME_PROFILE`);
  }
};

/** Opens a new tab on a DevTools endpoint and returns small helpers bound to it. */
export const openTab = async (cdp) => bindTab(cdp, await devtools(cdp, '/json/new?about:blank', { method: 'PUT' }), true);

/** Attaches to an existing page whose URL starts with `urlPrefix`, without navigating it. */
export const attachTab = async (cdp, urlPrefix) => {
  for (let i = 0; i < 50; i++) {
    const page = (await devtools(cdp, '/json/list')).find((t) => t.type === 'page' && t.url.startsWith(urlPrefix));
    if (page) return bindTab(cdp, page, false);
    await sleep(200);
  }
  throw new Error(`No open tab at ${urlPrefix}`);
};

const bindTab = async (cdp, tab, owned) => {
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const r = JSON.parse(m.data);
    if (r.id && pending.has(r.id)) {
      pending.get(r.id)(r);
      pending.delete(r.id);
    }
  };
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      const id = ++seq;
      pending.set(id, (r) => (r.error ? fail(new Error(`${method}: ${r.error.message}`)) : ok(r.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value;
  const close = async () => {
    ws.close();
    if (owned) await fetch(`${cdp}/json/close/${tab.id}`).catch(() => null);
  };
  await send('Page.enable');
  return { send, evaluate, close };
};

/**
 * Returns the signed-in Penpot profile in this tab's browser, or null when the session is anonymous.
 * With navigate: false the tab must already be on the Penpot origin and is left where it is.
 */
export const penpotProfile = async (tab, penpot, { navigate = true } = {}) => {
  // Any page on the Penpot origin gives a same-origin context for the API call.
  if (navigate) await tab.send('Page.navigate', { url: `${penpot}/api/rpc/command/get-profile` });
  for (let i = 0; i < 40; i++) {
    if ((await tab.evaluate('location.origin')) === new URL(penpot).origin) break;
    await sleep(100);
  }
  const body = await tab.evaluate(
    `fetch('/api/rpc/command/get-profile', { credentials: 'include', headers: { accept: 'application/json' } })
       .then(async (r) => ({ status: r.status, text: await r.text() }))
       .catch((e) => ({ status: 0, text: String(e) }))`,
  );
  if (!body || body.status !== 200) throw new Error(`Penpot did not answer at ${penpot} (${body?.status}: ${body?.text?.slice(0, 120)})`);
  let profile;
  try {
    profile = JSON.parse(body.text);
  } catch {
    throw new Error(`Unexpected profile response from ${penpot}: ${body.text.slice(0, 120)}`);
  }
  return profile.id && profile.id !== ANONYMOUS_ID ? profile : null;
};

/**
 * Connects to Chrome (attach or launch), opens a tab and checks the Penpot session.
 * Returns { tab, penpot, profile, close }.
 */
export const connect = async () => {
  const cfg = config();
  let chrome = null;
  let cdp = cfg.cdp;
  // An explicit PENPOT_CDP always attaches; the profile only launches a Chrome when no endpoint is given.
  if (cfg.profile && !process.env.PENPOT_CDP) {
    chrome = await launchChrome(cfg.profile);
    cdp = chrome.cdp;
  }
  let tab;
  try {
    tab = await openTab(cdp);
    const profile = await penpotProfile(tab, cfg.penpot);
    if (!profile) {
      const how = cfg.profile
        ? `sign in once with: PENPOT_URL=${cfg.penpot} PENPOT_CHROME_PROFILE=${cfg.profile} node penpot-login.mjs`
        : `sign in to Penpot in the Chrome at ${cdp}`;
      throw new Error(`Not signed in to ${cfg.penpot}; ${how}`);
    }
    return {
      tab,
      penpot: cfg.penpot,
      cdp,
      profile,
      close: async () => {
        await tab.close();
        if (chrome) await chrome.stop();
      },
    };
  } catch (err) {
    if (tab) await tab.close();
    if (chrome) await chrome.stop();
    throw err;
  }
};

/** Opens Penpot's render page (the one its exporter uses) for the given objects and waits until they are drawn. */
export const openRenderPage = async (tab, penpot, fileId, pageId, objectIds, { timeoutMs = 60000 } = {}) => {
  const qs = new URLSearchParams({ 'file-id': fileId, 'page-id': pageId, route: 'objects' });
  for (const id of objectIds) qs.append('object-id', id);
  await tab.send('Page.navigate', { url: `${penpot}/render.html?${qs}` });
  const ids = JSON.stringify(objectIds);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await tab.evaluate(`${ids}.every((id) => document.getElementById('screenshot-' + id))`)) {
      await tab.evaluate('document.fonts.ready.then(() => true)');
      await tab.evaluate('Promise.all([...document.images].map((img) => img.decode().catch(() => null))).then(() => true)');
      await sleep(400);
      return;
    }
    await sleep(250);
  }
  const text = await tab.evaluate("document.getElementById('app')?.innerText?.slice(0, 200) || document.title");
  throw new Error(`Render page did not show the objects within ${timeoutMs / 1000}s (wrong file/page/object id?): ${text}`);
};

/**
 * Waits until the open Penpot workspace (in the Chrome at `cdp`) has saved its pending changes, read from the
 * save indicator in the workspace header (pending -> saving -> saved). Edits made through the MCP plugin reach
 * the server a few seconds later, and render.html only shows saved data. Gives a change `graceMs` to show up as
 * pending first. Returns the milliseconds waited, or null when no workspace tab is open there.
 */
export const waitForSaved = async (cdp, penpot, { graceMs = 2500, timeoutMs = 120000 } = {}) => {
  const page = (await devtools(cdp, '/json/list')).find((t) => t.type === 'page' && t.url.startsWith(penpot) && t.url.includes('workspace'));
  if (!page) return null;
  const tab = await bindTab(cdp, page, false);
  const started = Date.now();
  try {
    const state = () => tab.evaluate(`(document.querySelector('[class*=status-notification]') || {}).className || ''`);
    let seenUnsaved = false;
    while (Date.now() - started < timeoutMs) {
      const saved = /saved-status/.test(await state());
      if (!saved) seenUnsaved = true;
      if (saved && (seenUnsaved || Date.now() - started > graceMs)) return Date.now() - started;
      await sleep(150);
    }
    throw new Error(`Penpot workspace did not finish saving within ${timeoutMs / 1000}s`);
  } finally {
    await tab.close();
  }
};

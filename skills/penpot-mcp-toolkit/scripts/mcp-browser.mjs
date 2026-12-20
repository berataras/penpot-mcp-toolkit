// Keeps the Penpot MCP plugin connected from a headless Chrome, so no visible browser tab has to stay awake.
// Usage: node mcp-browser.mjs start [file-url] | stop | status | login
//
// Settings (environment):
//   PENPOT_URL             Penpot origin (default http://localhost:9001)
//   PENPOT_FILE_URL        workspace URL of the file the MCP should work on,
//                          e.g. http://localhost:9001/#/workspace?team-id=...&file-id=...
//                          A file-url argument to start wins over it. Without either, start reopens the
//                          last file it connected (saved in the profile folder), so a watchdog that calls
//                          start needs no fixed file.
//   PENPOT_CHROME_PROFILE  Chrome profile folder used only by this headless Chrome (required)
//   PENPOT_CDP_PORT        DevTools port to keep open (default 9222); the render scripts attach to it
//   PENPOT_WAIT            seconds to wait for Penpot to answer on start (default 600, useful at login)
//   CHROME_PATH            Chrome binary (optional)
//
// start: closes a previous instance, starts headless Chrome on the profile, opens the file and presses
// MCP -> "Connect" ("Connect here" before Penpot 2.20). Only one tab per Penpot user can hold the MCP connection, so this takes it
// over from any other browser. status also remembers the file the connected tab shows, so a file opened
// in that tab by other means is the one a later start reopens.
// login: opens the same profile in a visible window for the one-time sign-in.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachTab, closeBrowser, config, launchChrome, penpotProfile } from './penpot-cdp.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cfg = config();
const port = Number(process.env.PENPOT_CDP_PORT || 9222);
const cdp = `http://127.0.0.1:${port}`;
const lastFilePath = () => join(cfg.profile, 'mcp-last-file-url');
const readLastFile = () => {
  try {
    return readFileSync(lastFilePath(), 'utf8').trim() || null;
  } catch {
    return null;
  }
};
const isWorkspaceUrl = (url) => typeof url === 'string' && url.startsWith(cfg.penpot) && /[?&]file-id=/.test(url);
const saveLastFile = (url) => {
  if (isWorkspaceUrl(url)) writeFileSync(lastFilePath(), `${url}\n`);
};
const keepAwake = [
  '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion',
  '--window-size=1600,1000',
  '--force-device-scale-factor=2',
];

const running = async () => {
  try {
    return (await fetch(`${cdp}/json/version`)).ok;
  } catch {
    return false;
  }
};

const stop = async () => {
  if (!(await running())) return false;
  if (!(await closeBrowser(cdp))) throw new Error(`Chrome on port ${port} did not close`);
  return true;
};

const waitForPenpot = async () => {
  const deadline = Date.now() + Number(process.env.PENPOT_WAIT || 600) * 1000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(cfg.penpot)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(5000);
  }
  throw new Error(`Penpot did not answer at ${cfg.penpot}`);
};

/** Text of the MCP menu after opening it, or null when the MCP button is not on the page. */
const mcpMenu = async (tab) => {
  const clicked = await tab.evaluate(
    `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === 'MCP'); if (!b) return false; b.click(); return true; })()`,
  );
  if (!clicked) return null;
  await sleep(800);
  return tab.evaluate(
    `[...document.querySelectorAll('[role=menuitem], [role=presentation], li')].filter((e) => e.offsetParent).map((e) => e.innerText.trim()).join(' | ')`,
  );
};

const escape = async (tab) => {
  for (const type of ['keyDown', 'keyUp']) {
    await tab.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  }
};

const connectMcp = async (fileUrl) => {
  const tab = await attachTab(cdp, cfg.penpot);
  try {
    if (!(await penpotProfile(tab, cfg.penpot))) {
      throw new Error('Not signed in to Penpot in this profile; run: node mcp-browser.mjs login');
    }
    await tab.send('Page.navigate', { url: fileUrl });
    let menu = null;
    for (let i = 0; i < 30 && menu === null; i++) {
      await sleep(1000);
      menu = await mcpMenu(tab);
    }
    if (menu === null) throw new Error('The workspace did not show the MCP button (wrong PENPOT_FILE_URL, or MCP not enabled on this Penpot?)');
    if (!/MCP connected/i.test(menu)) {
      const pressed = await tab.evaluate(
        `(() => { const m = [...document.querySelectorAll('[role=menuitem], li, button')].find((e) => e.offsetParent && ['Connect here', 'Connect'].includes(e.innerText.trim())); if (!m) return false; m.click(); return true; })()`,
      );
      if (!pressed) throw new Error(`No "Connect" / "Connect here" in the MCP menu: ${menu}`);
      await sleep(1500);
      await escape(tab);
      menu = await mcpMenu(tab);
    }
    await escape(tab);
    if (!/MCP connected/i.test(menu ?? '')) throw new Error(`MCP did not connect: ${menu}`);
    saveLastFile(fileUrl);
  } finally {
    await tab.close();
  }
};

const status = async () => {
  if (!(await running())) return 'not running';
  let tab;
  try {
    tab = await attachTab(cdp, cfg.penpot);
    const menu = await mcpMenu(tab);
    await escape(tab);
    if (!menu || !/MCP connected/i.test(menu)) return 'running, MCP not connected';
    saveLastFile(await tab.evaluate('location.href'));
    return 'running, MCP connected';
  } catch {
    return 'running, no Penpot tab';
  } finally {
    await tab?.close();
  }
};

const main = async (cmd) => {
  if (!cfg.profile) throw new Error('Set PENPOT_CHROME_PROFILE to the profile folder for this headless Chrome');
  switch (cmd) {
    case 'start': {
      const fileUrl = process.argv[3] || process.env.PENPOT_FILE_URL || readLastFile();
      if (!fileUrl) throw new Error('No file to open: pass the workspace URL (start <file-url>) or set PENPOT_FILE_URL');
      await stop();
      await waitForPenpot();
      await launchChrome(cfg.profile, { port, detached: true, extraArgs: keepAwake, url: cfg.penpot });
      await connectMcp(fileUrl);
      return `started on port ${port}, MCP connected to ${fileUrl}`;
    }
    case 'stop':
      return (await stop()) ? 'stopped' : 'not running';
    case 'status':
      return status();
    case 'login': {
      await stop();
      const chrome = await launchChrome(cfg.profile, { headless: false, port, url: cfg.penpot });
      const tab = await attachTab(chrome.cdp, cfg.penpot);
      try {
        const deadline = Date.now() + 10 * 60 * 1000;
        const check = () => penpotProfile(tab, cfg.penpot, { navigate: false }).catch(() => null);
        let profile = await check();
        if (!profile) console.log(`Sign in to ${cfg.penpot} in the Chrome window that just opened...`);
        while (!profile && Date.now() < deadline) {
          await sleep(3000);
          profile = await check();
        }
        if (!profile) throw new Error('Not signed in after 10 minutes');
        return `signed in as ${profile.fullname}; now run: node mcp-browser.mjs start`;
      } finally {
        await tab.close();
        await chrome.stop();
      }
    }
    default:
      throw new Error('usage: node mcp-browser.mjs start [file-url] | stop | status | login');
  }
};

try {
  console.log(await main(process.argv[2]));
} catch (err) {
  console.error(`mcp-browser: ${err.message}`);
  process.exitCode = 1;
}

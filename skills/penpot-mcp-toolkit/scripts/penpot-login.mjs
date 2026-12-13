// One-time sign-in for launch mode: opens a visible Chrome on PENPOT_CHROME_PROFILE at PENPOT_URL,
// waits until you have signed in to Penpot, then closes it. The render scripts then reuse the session.
// Usage: PENPOT_URL=https://design.penpot.app PENPOT_CHROME_PROFILE=~/.penpot-render-profile node penpot-login.mjs

import { attachTab, config, launchChrome, penpotProfile } from './penpot-cdp.mjs';

const cfg = config();
if (!cfg.profile) {
  console.error('Set PENPOT_CHROME_PROFILE to the profile folder the render scripts should use.');
  process.exit(1);
}

const chrome = await launchChrome(cfg.profile, { headless: false, url: cfg.penpot });
let tab;
try {
  // Watch the sign-in tab itself; never navigate it, so the login page stays in front.
  tab = await attachTab(chrome.cdp, new URL(cfg.penpot).origin);
  const deadline = Date.now() + 10 * 60 * 1000;
  const check = () => penpotProfile(tab, cfg.penpot, { navigate: false }).catch(() => null);
  let profile = await check();
  if (!profile) console.log(`Sign in to ${cfg.penpot} in the Chrome window that just opened...`);
  while (!profile && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    profile = await check();
  }
  if (!profile) throw new Error('Not signed in after 10 minutes');
  console.log(`Signed in as ${profile.fullname}. Profile: ${cfg.profile}`);
} catch (err) {
  console.error(`penpot-login: ${err.message}`);
  process.exitCode = 1;
} finally {
  await tab?.close();
  await chrome.stop();
}

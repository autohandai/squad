// A plain browser pairs with Squad (ADR-0305 step d), in headless Chrome
// against a hermetic bridge started the daemon's way (owner keys on stdin).
// The page has no Tauri, so no owner key: it can read but not write until the
// person approves the code it shows; then its cookie saves.
import assert from 'node:assert/strict';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';

const bridge = await startBridge({ prepare: prepareModelRoutingFixture, ownerKeys: true });
const browser = await startBrowser();
let failed = false;
const write = () => browser.evaluate(`(async () => { const context = (await (await fetch('/api/ownership/context')).json()).data.generation; const response = await fetch('/api/status/snapshot', { method: 'POST', headers: { 'content-type': 'application/json', 'x-squad-context': context }, body: JSON.stringify({ members: [] }) }); return response.status; })()`);
const notice = () => browser.evaluate(`document.querySelector('[data-testid="owner-access-notice"]')?.innerText || ''`);
try {
  await browser.navigate(`${bridge.origin}/squad`);
  await until(async () => /can look around but can't change anything/.test(await notice()), 'the unpaired notice', 60000);
  assert.equal(await write(), 401, 'an unpaired browser writes');
  await browser.click('Pair this browser');
  const code = (await until(async () => (await notice()).match(/Code (\d{3}) (\d{3})/), 'the pairing code', 20000)).slice(1).join('');
  assert.match(await notice(), /Settings › Access/);
  const approved = await bridge.api('/api/ownership/pair/approve', 'POST', { code });
  assert.equal(approved.success, true, approved.error);
  await until(async () => !(await notice()) && await browser.evaluate('document.readyState') === 'complete', 'the page reloads paired', 30000);
  assert.equal(await write(), 200, 'the paired browser writes');
  console.log('PASS owner pairing in a browser: notice, code, approval, cookie, save. Fixture engines only; no model was called.');
} catch (error) {
  failed = true;
  console.error(`FAIL owner pairing in a browser: ${error.message}\n${browser.errors.slice(-5).join('\n')}`);
} finally { await browser.close(); await bridge.close(); }
if (failed) process.exit(1);

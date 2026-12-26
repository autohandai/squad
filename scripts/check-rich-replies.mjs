import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { initialAgents } from '../src/data.js';
import { fluidKey, readFluidState, saveFluidState } from '../src/lib/fluid-state.js';
import { typedText } from '../src/lib/dreaming.js';
import { productPreview } from '../server/artifacts/product-preview.mjs';
import { startBridge, startBrowser } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const member = { ...initialAgents[0], id: 'pippa-research', name: 'Pippa', role: 'Grocery researcher', workspace: process.cwd(), skills: [] };
const photo = 'https://a.fsimg.co.nz/product/retail/fan/image/200x200/5201479.png';
const milk = { name: 'Pams Value Standard Milk', store: 'PAK’nSAVE Albany', price: 'NZ$4.68', size: '2 L', unitPrice: 'NZ$2.34/L', image: photo, url: 'https://www.paknsave.co.nz/shop/product/5201479_ea_000pns' };
const product = { title: 'Auckland groceries', items: [milk] };
const fence = (language, code) => ['```' + language, code, '```'].join('\n');
const body = [
  'The milk is NZ$4.68 at Albany in this saved comparison.',
  fence('products', JSON.stringify(product)),
  'Can I build a store lookup tool for your next list?',
  fence('fluid-ui', '<h1>Store lookup</h1><label><input type="checkbox" name="oats" value="yes"> Oats</label><input name="note" aria-label="Note"><button onclick="Fluid.followUp(\'Build a store lookup tool\')">Propose tool</button>'),
  '---', '### Recap', '- **Request/result:** I compared the milk.\n- **Memory:** No write.',
].join('\n\n');
const comparison = productPreview('| Store | Product | Pack | Price | Unit price | Source |\n|---|---|---|---|---|---|\n| Albany | Milk | 2 L | $4.68 | $2.34/L | [link](https://example.com/milk) |');
assert.equal(comparison.items[0].name, 'Milk');
assert.equal(comparison.items[0].image, undefined);
assert.equal(productPreview('A report without prices.'), null);
const packs = [
  '## Oats', '| Store | Product | Pack | Price | Source |', '|---|---|---|---|---|',
  '| A | Bulk oats | 2 kg | $5 | [link](https://example.com/bulk) |',
  '| B | Rolled oats | 1 kg | $3 | [link](https://example.com/rolled) |',
  '', '**Cheapest like-for-like (1 kg):** Rolled oats - $3 at B', '',
  '| Item | Store | Product | Price | Source |', '|---|---|---|---|---|',
  '| Oats | A | Bulk oats | $5 | [link](https://example.com/bulk) |'
].join('\n');
assert.deepEqual(productPreview(packs).items.map(item => item.name), ['Rolled oats']);
const kept = new Map(), disk = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
for (let index = 0; index < 70; index += 1) saveFluidState(disk, `k${index}`, { index });
assert.deepEqual([readFluidState(disk, 'k69'), readFluidState(disk, 'k0')], [{ index: 69 }, {}], 'the newest sixty stay');
assert.equal(saveFluidState(disk, 'big', { text: 'x'.repeat(20000) }), false); assert.deepEqual(readFluidState({ getItem: () => 'broken' }, 'a'), {}); assert.notEqual(fluidKey('<p>a</p>'), fluidKey('<p>b</p>'));
const bridge = await startBridge({ development: false });
let browser;
try {
  browser = await startBrowser();
  const client = await chromium.connectOverCDP(browser.debugOrigin);
  const page = client.contexts()[0].pages()[0]; page.setDefaultTimeout(process.env.CI ? 45000 : 15000);
  // The live check can exercise the retailer. CI uses a same-sized image fixture.
  if (!process.env.RICH_LIVE_IMAGE) await page.route(photo, route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="white"/></svg>' }));
  await seedOwnedBrowserFixture(bridge, browser, { members: [member], messages: { [member.id]: [{ id: 'reply-rich', role: 'agent', body, status: 'complete', createdAt: new Date().toISOString() }] } });
  await page.goto(bridge.origin + '/conversations/new?member=' + member.id);
  const reply = page.locator('[data-message-id="reply-rich"]');
  await reply.getByText(milk.name, { exact: true }).waitFor({ timeout: 45000 });
  await reply.scrollIntoViewIfNeeded();
  const image = reply.locator('img[alt="Pams Value Standard Milk"]');
  await image.scrollIntoViewIfNeeded();
  await image.evaluate(img => img.decode());
  assert.ok(await image.evaluate(img => img.naturalWidth > 0));
  await reply.getByRole('button', { name: 'Enlarge ' + milk.name }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await reply.getByText('No write.', { exact: false }).isVisible(), false);
  await reply.getByRole('checkbox', { name: 'Select ' + milk.name }).check();
  await reply.getByRole('button', { name: 'Draft shopping list (1)' }).click();
  const input = page.locator('[data-file-drop-target=member] textarea').last();
  assert.ok((await input.inputValue()).includes(milk.name));
  await reply.frameLocator('iframe').getByRole('button', { name: 'Propose tool' }).click();
  await reply.getByRole('button', { name: 'Use in reply' }).click();
  assert.equal(await reply.frameLocator('iframe').locator('body').evaluate(() => {
    try { return window.parent.document.body.innerText; } catch { return 'isolated'; }
  }), 'isolated', 'preview code cannot read the Squad window');
  assert.ok((await input.inputValue()).includes('Build a store lookup tool'));
  assert.ok((await input.inputValue()).includes(milk.name));
  assert.equal(await page.locator('[data-message-role=user]').count(), 0);
  // What was ticked and typed is there after a reload and in the larger view,
  // and the theme reaches the answer without losing it (ADR-0363).
  const answer = () => page.locator('[data-message-id="reply-rich"]').frameLocator('iframe');
  await answer().getByRole('checkbox', { name: 'Oats' }).check(); await answer().getByRole('textbox', { name: 'Note' }).fill('</script><b>two packs');
  await page.waitForFunction(() => Object.keys(localStorage).some(key => key.includes('fluidState') && localStorage.getItem(key).includes('two packs')));
  const themed = () => answer().locator('html').evaluate(node => node.dataset.theme), before = await themed();
  await page.evaluate(() => document.documentElement.classList.toggle('dark')); await page.waitForTimeout(200);
  assert.notEqual(await themed(), before, 'a theme change reaches the answer'); assert.equal(await answer().getByRole('checkbox', { name: 'Oats' }).isChecked(), true, 'without reloading it');
  await page.evaluate(() => document.documentElement.classList.toggle('dark'));
  await reply.getByRole('button', { name: 'Open larger: Interactive answer' }).click();
  const larger = page.getByRole('dialog').frameLocator('iframe'); assert.equal(await larger.getByRole('textbox', { name: 'Note' }).inputValue(), '</script><b>two packs');
  // The frame moves with the opening dialog; a click inside it can't tell.
  await page.getByRole('dialog').evaluate(node => Promise.all(node.getAnimations().map(item => item.finished)));
  await larger.getByRole('checkbox', { name: 'Oats' }).uncheck(); await page.waitForTimeout(250); await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await answer().getByRole('checkbox', { name: 'Oats' }).isChecked(), false, 'one answer, two sizes');
  if (process.env.RICH_SCREENSHOT) await page.screenshot({ path: resolve(process.env.RICH_SCREENSHOT) });
  // Capture the ordinary Send request without starting an engine. Neither
  // preview action speaks for the person in Dreaming's memory record.
  await page.route('**/api/chat/stream', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"fixture complete"}' }));
  await input.press('End');
  await input.press('Shift+Enter');
  await input.pressSequentially('I prefer apples.');
  const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/api/chat/stream');
  await input.press('Enter');
  const payload = (await sent).postDataJSON();
  assert.equal(typedText(payload.personTyped, payload.personPasted).trim(), 'I prefer apples.');
  console.log('Comparison, image enlargement, collapsed recap, Fluid control and two unsent composer drafts passed.');
} finally { await browser?.close(); await bridge.close(); }

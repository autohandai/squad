// The small things in a chat (ADR-0364), each used the way a person would, in a
// real window on a real bridge. No engine: nothing here needs a reply.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { waitingFor } from '../src/lib/conversation-preview.js';
import { appsNamed, connectorForRequest } from '../src/lib/connector-intent.js';
import { timeZoneOffset } from '../src/lib/routines.js';
import { secretToAskAbout } from '../src/lib/secret-scan.js';
import { startBridge, startBrowser } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const KEY = `sk-ant-${'a1b2c3d4'.repeat(4)}`;
for (const [text, kind] of [[`use ${KEY}`, 'API key'], ['password: hunter2hunter2', 'password or key'], ['postgres is at https://me:pa55word@db.example', 'password']]) assert.equal(secretToAskAbout(text), kind, text);
for (const text of ['token: optional', 'the password: must be long', 'revert 3f786850e387550fdab836ed7e6dc881de23001b', 'api_key = process.env.KEY1234', 'auth: required123()', 'secret: tomorrow']) assert.equal(secretToAskAbout(text), '', text);
assert.deepEqual([appsNamed('gm').map(app => app.id), appsNamed('g'), appsNamed('cal').map(app => app.id)], [['gmail'], [], ['google-calendar']]);
assert.equal(connectorForRequest('@gmail anything from Ana?')?.id, 'gmail'); assert.equal(connectorForRequest('ask @gmailer'), null); assert.equal(connectorForRequest('write to me@gmail.com'), null);
assert.equal(timeZoneOffset('Pacific/Auckland', new Date('2026-01-10')), 'GMT+13'); assert.equal(timeZoneOffset('Pacific/Auckland', new Date('2026-07-10')), 'GMT+12'); assert.equal(timeZoneOffset('Not/AZone'), '');
const asking = { status: 'loading', streamEvents: [{ type: 'permission_request', requestId: 'a', tool: 'run_command' }] };
assert.equal(waitingFor([asking]), 'Needs your OK: run command'); assert.equal(waitingFor([{ ...asking, permissionDecisions: { a: 'allow_once' } }]), ''); assert.equal(waitingFor([{ status: 'loading', streamEvents: [{ type: 'question_request', requestId: 'q' }] }]), 'Asked you a question'); assert.equal(waitingFor([{ ...asking, status: 'complete' }]), '');

const shots = '.codex-artifacts/chat-comforts'; await mkdir(shots, { recursive: true });
const bridge = await startBridge({}); let browser;
try {
  const long = `curl ${'--header value '.repeat(20)}`, now = new Date().toISOString(), pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const ana = { id: 'ana', name: 'Ana', role: 'Researcher', status: 'online', workspace: bridge.project, projects: [{ path: bridge.project }], harness: { id: 'autohand' }, permissions: {} };
  const messages = { ana: [
    { id: 'm-ask', role: 'user', body: 'How do the ferries run?', status: 'complete', createdAt: now, attachments: [{ id: 'pic', name: 'harbour.png', mime: 'image/png', kind: 'image', size: 70, url: '/api/attachments/pic' }] },
    { id: 'm-answer', role: 'agent', body: `The morning ferry leaves at seven. The evening ferry leaves at nine.\n\n\`\`\`sh\n${long}\n\`\`\``, status: 'complete', createdAt: now },
  ] };
  browser = await startBrowser(); await seedOwnedBrowserFixture(bridge, browser, { members: [ana], messages });
  const client = await chromium.connectOverCDP(browser.debugOrigin), context = client.contexts()[0], page = context.pages()[0]; page.setDefaultTimeout(process.env.CI ? 45000 : 10000); // CI's machines are several times slower
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: bridge.origin });
  let served = 0; await page.route('**/api/attachments/pic*', route => (served += 1) === 1 ? route.fulfill({ status: 500, body: '' }) : route.fulfill({ contentType: 'image/png', body: pixel }));
  let sends = 0; await page.route('**/api/chat/stream', route => { sends += 1; return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"fixture"}' }); });
  await page.goto(`${bridge.origin}/ana`);
  const answer = page.locator('[data-message-id="m-answer"]'), composer = page.locator('.chat-writing-surface textarea'), mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await answer.waitFor({ timeout: 45000 });

  // Images: one that failed can be tried again, opens large and copies as a picture.
  const asked = page.locator('[data-message-id="m-ask"]'); await asked.getByRole('button', { name: 'Try loading harbour.png again' }).click(); await asked.getByRole('button', { name: 'Open harbour.png' }).click();
  await page.getByRole('button', { name: 'Copy image' }).click(); await page.getByRole('button', { name: 'Copied' }).waitFor();
  assert.deepEqual(await page.evaluate(async () => (await navigator.clipboard.read())[0].types), ['image/png']); await page.keyboard.press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' });

  // Code: wrapped, and still wrapped after a reload.
  const code = answer.locator('pre'), wide = () => code.evaluate(node => node.scrollWidth > node.clientWidth + 1);
  assert.equal(await wide(), true); await code.hover(); await answer.getByRole('button', { name: 'Wrap long lines' }).click(); assert.equal(await wide(), false);
  await page.reload(); await answer.waitFor({ timeout: 45000 }); assert.equal(await wide(), false, 'remembered');

  // Highlight: Copy takes the part, Quote and the shortcut put it in the message box.
  const highlight = words => answer.locator('p').first().evaluate((node, words) => { const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); for (let text = walker.nextNode(); text; text = walker.nextNode()) { const at = text.data.indexOf(words); if (at < 0) continue; const range = document.createRange(); range.setStart(text, at); range.setEnd(text, at + words.length); getSelection().removeAllRanges(); getSelection().addRange(range); document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); return; } throw new Error('not found'); }, words);
  await highlight('leaves at seven'); await answer.getByRole('button', { name: 'Copy reply' }).click(); assert.equal(await clipboard(), 'leaves at seven');
  await page.evaluate(() => getSelection().removeAllRanges()); await page.waitForTimeout(1600); await answer.getByRole('button', { name: 'Copy reply' }).click(); assert.match(await clipboard(), /evening ferry[\s\S]*curl/, 'nothing highlighted copies the whole reply');
  await highlight('evening ferry'); await page.screenshot({ path: `${shots}/quote.png` }); await page.getByRole('button', { name: 'Quote', exact: true }).click(); assert.equal(await composer.inputValue(), '> evening ferry\n\n');
  await highlight('morning ferry'); await page.keyboard.press(`${mod}+l`); assert.equal(await composer.inputValue(), '> evening ferry\n\n> morning ferry\n\n'); assert.equal(await composer.evaluate(node => node === document.activeElement), true);

  // A long message gets a taller box; it goes back once emptied.
  await composer.fill('A line.\n'.repeat(12)); const before = (await composer.boundingBox()).height; await page.getByRole('button', { name: 'Make the message box taller' }).click(); assert.ok((await composer.boundingBox()).height > before + 80); await page.screenshot({ path: `${shots}/tall.png` });
  await composer.fill(''); await page.waitForFunction(() => document.querySelector('.chat-writing-surface textarea').offsetHeight < 120);

  // The same in a channel.
  const channels = (await bridge.api('/api/channels')).data;
  assert.equal((await bridge.api('/api/channels', 'PUT', { ...channels, channels: [...(channels.channels || []), { id: 'harbour', name: 'harbour', memberIds: ['ana'], createdAt: now }], messages: [...(channels.messages || []), { id: 'c-1', channelId: 'harbour', role: 'user', body: 'The harbour closes at ten.', status: 'complete', createdAt: now }] })).success, true);
  await page.goto(`${bridge.origin}/channels/harbour`); const said = page.locator('[data-channel-message-id="c-1"]'), box = page.getByPlaceholder('Message #harbour'); await said.waitFor();
  const pick = () => said.getByText('The harbour closes at ten.').evaluate(node => { getSelection().selectAllChildren(node); document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
  await pick(); await page.getByRole('button', { name: 'Quote', exact: true }).click(); assert.equal(await box.inputValue(), '> The harbour closes at ten.\n\n');
  // Quote gives the box the focus a frame later; highlighting before that would lose the highlight.
  await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  await pick(); await page.keyboard.press(`${mod}+l`); assert.equal((await box.inputValue()).split('> The harbour').length, 3); await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
  await box.fill('A line.\n'.repeat(12)); const low = (await box.boundingBox()).height; await page.getByRole('button', { name: 'Make the message box taller' }).click(); assert.ok((await box.boundingBox()).height > low + 80); await page.screenshot({ path: `${shots}/channel.png` });
  await box.fill(''); await page.waitForFunction(() => document.querySelector('textarea[placeholder="Message #harbour"]').offsetHeight < 80);
  await page.goto(`${bridge.origin}/ana`); await answer.waitFor({ timeout: 45000 });

  // Find: newest first, wraps round, Escape puts everything back.
  await page.keyboard.press(`${mod}+f`); const find = page.getByRole('search', { name: 'Find in this chat' }); await find.getByRole('textbox').fill('FERR');
  await find.getByText('3 of 3').waitFor(); await page.keyboard.press('Enter'); await find.getByText('2 of 3').waitFor(); await page.screenshot({ path: `${shots}/find.png` }); assert.equal(await page.evaluate(() => CSS.highlights.get('squad-find').size), 3);
  await find.getByRole('textbox').fill('submarine'); await find.getByText('None').waitFor(); await page.keyboard.press('Escape'); await find.waitFor({ state: 'detached' }); assert.equal(await page.evaluate(() => CSS.highlights.has('squad-find')), false);

  // A key waits for a decision: taken out, or sent on purpose, once.
  await composer.fill(`deploy with ${KEY}`); await composer.press('Enter'); const question = page.getByTestId('secret-check'); await question.waitFor(); await page.screenshot({ path: `${shots}/secret.png` }); assert.equal(sends, 0, 'nothing left');
  await question.getByRole('button', { name: 'Take it out' }).click(); assert.equal(await composer.inputValue(), 'deploy with [removed: looked like a secret]'); await question.waitFor({ state: 'detached' });
  await composer.fill(`deploy with ${KEY}`); await composer.press('Enter'); const sent = page.waitForRequest('**/api/chat/stream'); await question.getByRole('button', { name: 'Send anyway' }).click(); assert.ok((await sent).postData().includes(KEY));

  // @app is in the picker beside members and files.
  await page.waitForTimeout(400); await composer.fill(''); await composer.pressSequentially('@gma'); await page.getByRole('button', { name: /@Gmail/ }).waitFor(); await page.screenshot({ path: `${shots}/app.png` }); await composer.press('Enter'); assert.match(await composer.inputValue(), /^@gmail /); await composer.fill('');

  await page.getByRole('button', { name: /account menu/i }).first().click(); await page.getByRole('menuitem', { name: 'What’s new' }).click(); await page.waitForURL('**/app-info/changelog**');

  // An automation: zone by offset, and the app it needs before it's saved.
  await page.goto(`${bridge.origin}/conversations/new?member=ana&panel=automations`); await page.getByTestId("execution-new-automation").first().click(); const dialog = page.getByTestId('automation-dialog'); await dialog.waitFor();
  await page.getByTestId('automation-manual').click(); await dialog.locator('#automation-description').fill('Check my email and summarise it');
  const offer = dialog.getByTestId('connector-offer'); await offer.waitFor(); assert.equal(await offer.getAttribute('data-app'), 'gmail'); assert.doesNotMatch(await offer.innerText(), /goes on with/);
  await page.screenshot({ path: `${shots}/automation.png` }); await dialog.getByRole('button', { name: 'Weekdays at 8:00' }).click(); await dialog.getByRole('combobox', { name: 'Time zone' }).click(); await page.getByPlaceholder('City or offset, like +13').fill('auckl'); await page.screenshot({ path: `${shots}/zone.png` }); await page.getByRole('option', { name: /Pacific\/Auckland/ }).click(); assert.match(await dialog.getByRole('combobox', { name: 'Time zone' }).innerText(), /Auckland[\s\S]*GMT\+1[23]/);

  await page.setViewportSize({ width: 480, height: 800 }); await page.goto(`${bridge.origin}/settings`); await page.getByRole('searchbox', { name: 'Find a setting' }).fill('voice'); await page.screenshot({ path: `${shots}/settings.png` });
  assert.ok(await page.getByTestId('settings-sections').getByRole('link').count() < 6);
  console.log('PASS chat comforts: images, wrap, copy part, quote, shortcut, tall box, find, secrets, @app, what’s new, automation app and time zone, narrow settings search.');
} catch (error) { await browser?.screenshot(`${shots}/failure.png`).catch(() => {}); throw error; } finally { await browser?.close(); await bridge.close(); }

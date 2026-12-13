import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { prepareModelRoutingFixture } from './lib/model-routing-fixtures.mjs';

const shots = '.codex-artifacts/channel-handover';
const bridge = await startBridge({ development: false, prepare: prepareModelRoutingFixture });
let browser;
try {
  await mkdir(shots, { recursive: true });
  const workspace = join(bridge.project, 'roster');
  await mkdir(workspace);
  const members = [['tui', 'Tūī', 'Developer', 'tui'], ['kea', 'Kea', 'Reviewer', 'kea'], ['mara', 'Mara', 'Coordinator', 'kakapo']]
    .map(([id, name, role, bird]) => ({
      id, name, role, avatar: '/avatars/birds/' + bird + '.webp', workspace, projects: [{ path: workspace }],
      harness: { id: 'autohand' }, permissions: { permissionMode: 'restricted' },
      skills: [{ id: 'skill-1', name: 'testing-strategies', source: 'self-improvement' }],
    }));
  browser = await startBrowser();
  const client = await chromium.connectOverCDP(browser.debugOrigin);
  const page = client.contexts()[0].pages()[0];
  await page.setViewportSize({ width: 1280, height: 820 });
  const at = n => new Date(Date.now() - (9 - n) * 60000).toISOString();
  await seedOwnedBrowserFixture(bridge, browser, { members, messages: { tui: [
    { id: 'intro-tui', role: 'agent', status: 'complete', introduction: true, body: 'The wrong folder', createdAt: at(0) },
  ] } });
  const projects = [{ name: 'Website', path: bridge.project }, { name: 'Roster', path: workspace }];
  const channel = { id: 'handover', name: 'roster-handover', projects, memberIds: members.map(member => member.id) };
  const created = await bridge.api('/api/channels', 'POST', channel);
  assert.ok(created.success, created.error);
  const messages = [
    ['root', '', 'Check the roster import before we ship it.', 0, 0],
    ['summary', 'mara', 'The import is ready. The updated test covers missing shifts and duplicate entries.', 1, 5],
    ['brief', 'mara', '@Kea please verify the two edge cases in the import.', 2, 2],
    ['review', 'kea', 'Both cases passed. A missing shift stays empty and the duplicate is skipped.', 3, 3],
  ].map(([id, agentId, body, start, finish]) => ({
    id, channelId: channel.id, role: agentId ? 'agent' : 'user', agentId, body, status: 'complete', threadId: 'handover-a',
    parentMessageId: agentId ? 'root' : '', createdAt: at(start), completedAt: at(finish), updatedAt: at(finish),
  }));
  const saved = await bridge.api('/api/channels/sync', 'PUT', { messages });
  assert.ok(saved.success, saved.error);
  const path = bridge.origin + '/channels/' + channel.id;
  await page.goto(path);
  await page.locator('[data-channel-message-id=summary]').waitFor();
  const order = () => page.locator('[data-channel-message-id]').evaluateAll(nodes => nodes.map(node => node.dataset.channelMessageId));
  assert.deepEqual(await order(), ['root', 'brief', 'review', 'summary']);
  const input = page.locator('main textarea').last();
  await input.fill('@Tui');
  await page.getByRole('option', { name: /@Tūī/ }).waitFor();
  await page.screenshot({ path: join(shots, 'mentions.png') });
  await input.press('Enter');
  assert.equal((await input.inputValue()).trim(), '@Tūī');
  await input.fill('@Unknown review');
  await input.press('Enter');
  assert.equal(await input.inputValue(), '@Unknown review');
  let dispatches = 0;
  page.on('request', request => { if (/\/api\/(chat|runs|queues|responders)(\/|$)/.test(new URL(request.url()).pathname) && request.method() === 'POST') dispatches++; });
  await input.fill('!@Roster pwd');
  await page.getByRole('button', { name: 'Run command' }).waitFor();
  await input.press('Enter');
  await page.locator('main pre').filter({ hasText: '/roster' }).waitFor({ timeout: 12000 });
  assert.match(await page.locator('main').innerText(), /Exit 0/);
  assert.equal(dispatches, 0);
  await until(async () => (await bridge.api('/api/channels')).data.messages.some(item => item.shell && item.body.includes('/roster')), 'command output saved');
  await page.reload();
  await page.locator('main pre').filter({ hasText: '/roster' }).waitFor();
  await input.fill('!printf "All checks passed"');
  await page.screenshot({ path: join(shots, 'channel.png') });
  assert.deepEqual((await order()).slice(0, 4), ['root', 'brief', 'review', 'summary']);
  const viewport = page.locator('.channel-history [data-radix-scroll-area-viewport]').first();
  const gap = () => viewport.evaluate(el => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));
  const afterLayout = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  // Let the opening jump settle before resizing a channel already in use.
  await page.waitForTimeout(300);
  await page.setViewportSize({ width: 390, height: 820 });
  await afterLayout();
  await page.screenshot({ path: join(shots, 'narrow.png') });
  const narrowGap = await gap();
  assert.ok(narrowGap <= 16, `resizing should keep the last result visible, gap ${narrowGap}px`);
  await page.setViewportSize({ width: 390, height: 550 });
  await afterLayout();
  const shortGap = await gap();
  assert.ok(shortGap <= 16, `a shorter window keeps the last result visible, gap ${shortGap}px`);
  await viewport.evaluate(el => { el.scrollTop = 0; });
  await afterLayout();
  await page.setViewportSize({ width: 390, height: 590 });
  await afterLayout();
  assert.equal(await viewport.evaluate(el => el.scrollTop), 0, 'resizing leaves someone reading the start in place');
  await page.setViewportSize({ width: 390, height: 820 });
  await afterLayout();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.ok(await page.locator('[data-channel-message-id]').evaluateAll(rows =>
    rows.every(row => row.getBoundingClientRect().right <= window.innerWidth)), 'long output must not widen the stream');
  await page.evaluate(() => localStorage.setItem('autohandSquad.v1.theme', 'dark'));
  await page.reload();
  await page.locator('main pre').filter({ hasText: '/roster' }).waitFor();
  await page.screenshot({ path: join(shots, 'dark.png') });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto(bridge.origin + '/conversations/new?member=tui');
  await page.locator('[data-message-id=intro-tui]').waitFor();
  assert.match(await page.locator('[data-message-id=intro-tui]').innerText(), /Developer on roster/);
  await page.goto(bridge.origin + '/squad-members/tui/skill');
  await page.locator('main').getByText(/testing strategies|testing-strategies/i).first().waitFor({ timeout: 10000 });
  assert.doesNotMatch(await page.locator('body').innerText(), /\[object Object\]|could not render/);
  assert.deepEqual(browser.errors, []);
  console.log(`Channel end after resize: ${narrowGap}px narrow, ${shortGap}px short. Reader position preserved.`);
  console.log('Browser verified the updated greeting, skill objects, chronological review, macron picker and a saved project command without any member dispatch.');
} catch (error) {
  console.error(await browser?.evaluate('document.body.innerText.slice(-600)'));
  throw error;
} finally {
  await browser?.close();
  await bridge.close();
}

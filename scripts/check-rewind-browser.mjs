#!/usr/bin/env node
// Rewind (ADR-0350) as a person does it, in light and dark: send two
// messages, rewind to the second with its files, change it and send, and in
// the other theme undo. Real bridge; only the member's engine is controlled.
// Screenshots land in .codex-artifacts/rewind/.
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { initialAgents } from '../src/data.js';

const shots = join(process.cwd(), '.codex-artifacts/rewind');
await mkdir(shots, { recursive: true });

async function run(theme) {
  const bridge = await startBridge({ prepare: async directory => {
    const entry = join(directory, 'member.mjs');
    await writeFile(entry, `import { writeFileSync, appendFileSync } from 'node:fs'; import { join } from 'node:path';
    export class AutohandSDK { constructor(options) { this.options = options; } async start() {} async interrupt() {} async close() {}
      async *streamPrompt({ message }) {
        appendFileSync(${JSON.stringify(join(directory, 'prompts.jsonl'))}, JSON.stringify(message) + '\\n');
        const words = String(message).split('</squad_conversation_replay>').at(-1), write = /save (\\w+) to (\\w+\\.md)/.exec(words);
        if (write) writeFileSync(join(${JSON.stringify(directory)}, 'folder', write[2]), write[1]);
        yield { type: 'message_start' }; yield { type: 'message_end', content: write ? 'Saved ' + write[1] + '.' : 'Understood.' };
      } }`);
    return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory };
  } });
  let browser;
  try {
    const workspace = join(await realpath(bridge.directory), 'folder'); await mkdir(workspace, { recursive: true });
    const member = { id: `rewind-${theme}`, name: 'Eva', role: 'Writer', workspace, projects: [{ path: workspace }], harness: { id: 'autohand' }, status: 'online', memory: [], skills: [], stats: {}, permissions: {}, modelAssignment: { mode: 'inherit' }, avatar: '/avatars/birds/kiwi.webp' };
    browser = await startBrowser();
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    const fixtures = { removedAgents: initialAgents.map(agent => agent.id), automations: [], tasks: [], channels: [], channelMessages: {}, channelThreads: {}, onboarding: { version: 1, status: 'skipped', lastStep: 'skipped' }, sidebarCollapsed: false };
    await seedOwnedBrowserFixture(bridge, browser, { members: [member], messages: {}, storage: Object.fromEntries(Object.entries(fixtures).map(([key, value]) => [`autohandSquad.v1.${key}`, JSON.stringify(value)])) });
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('autohandSquad.v1.theme',${JSON.stringify(JSON.stringify({ mode: theme, lightTheme: 'autohand-light', darkTheme: 'autohand-dark' }))});` });
    const composer = '.chat-writing-surface textarea', dialog = '[data-testid="rewind-dialog"]', notice = '[data-testid="rewind-notice"]';
    const text = selector => browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText || ''`);
    const value = () => browser.evaluate(`document.querySelector(${JSON.stringify(composer)})?.value`);
    const bubbles = () => browser.evaluate(`[...document.querySelectorAll('[data-message-role]')].map(item => item.querySelector('.chat-user-bubble, .chat-agent-answer')?.innerText.trim()).filter(Boolean)`);
    const onDisk = name => readFile(join(workspace, name), 'utf8').catch(() => null);
    const shoot = async name => { await new Promise(resolve => setTimeout(resolve, 400)); await browser.screenshot(join(shots, `${name}-${theme}.png`)); };
    const send = async (words, reply, total) => {
      await browser.fill(composer, words);
      await browser.evaluate(`document.querySelector(${JSON.stringify(composer)}).form.requestSubmit()`);
      await until(async () => { const shown = await bubbles(); return shown.length === total && shown.at(-1) === reply; }, `${theme}: reply to "${words}"`, 30000);
    };
    const rewindLast = async () => {
      await until(() => browser.evaluate(`!!document.querySelector('[aria-label="Rewind to before this message"]')`), `${theme}: Rewind on a message`);
      await browser.evaluate(`[...document.querySelectorAll('[aria-label="Rewind to before this message"]')].at(-1).click()`);
      await until(async () => (await text(dialog)).includes('changed during those replies'), `${theme}: the dialog lists the files`);
    };

    await browser.navigate(`${bridge.origin}/conversations/new?member=${member.id}`);
    await until(() => browser.evaluate(`!!document.querySelector(${JSON.stringify(composer)})`), `${theme}: chat`, 30000);
    await send('Please save one to plan.md', 'Saved one.', 2);
    await send('Now save two to plan.md', 'Saved two.', 4);
    await rewindLast();
    const words = await text(dialog);
    assert.match(words, /Your message and the message after it leave this chat, and Eva no longer has them in mind/);
    assert.match(words, /Also put back 1 file changed/); assert.match(words, /plan\.md goes back/);
    await shoot('dialog');
    await browser.fill(composer, 'half a thought');
    await browser.evaluate(`document.querySelector('${dialog} [role="checkbox"]').click()`);
    await browser.evaluate(`[...document.querySelectorAll('${dialog} button')].find(item => item.innerText.trim() === 'Rewind').click()`);
    await until(async () => (await text(notice)).includes('1 file put back'), `${theme}: the notice`);
    assert.deepEqual(await bubbles(), ['Please save one to plan.md', 'Saved one.']);
    assert.equal(await value(), 'Now save two to plan.md\n\nhalf a thought', 'the words are back, and the draft kept');
    assert.equal(await onDisk('plan.md'), 'one');
    await shoot('rewound');

    if (theme === 'light') {
      await send('Now save three to plan.md', 'Saved three.', 4);
      assert.equal(await text(notice), '', 'the notice leaves with the next message');
      const prompt = JSON.parse((await readFile(join(bridge.directory, 'prompts.jsonl'), 'utf8')).trim().split('\n').at(-1));
      assert.match(prompt, /save one to plan/); assert.doesNotMatch(prompt, /save two/, 'the engine never hears what was rewound');
      // The rewound turns must not come back from the bridge's own record.
      await browser.navigate(`${bridge.origin}/conversations/new?member=${member.id}`);
      await until(async () => (await bubbles()).length >= 4, 'chat after a reload', 30000);
      await new Promise(resolve => setTimeout(resolve, 1500));
      assert.deepEqual(await bubbles(), ['Please save one to plan.md', 'Saved one.', 'Now save three to plan.md', 'Saved three.']);
      assert.equal((await bridge.api(`/api/members/${member.id}/chats`)).data.chats.length, 1, 'the whole chat is in History');
      // New chat had the same fault: its old turns returned when the window was opened again.
      await browser.evaluate(`[...document.querySelectorAll('button')].find(item => /New chat/.test(item.textContent || '')).click()`);
      await until(async () => (await bubbles()).length === 0, 'New chat');
      await until(async () => (await bridge.api(`/api/members/${member.id}/chats`)).data.chats.length === 2, 'New chat puts the chat away');
      await new Promise(resolve => setTimeout(resolve, 1000));
      await browser.navigate(`${bridge.origin}/conversations/new?member=${member.id}`);
      await until(() => browser.evaluate(`!!document.querySelector(${JSON.stringify(composer)})`), 'chat after New chat and a reload', 30000);
      await new Promise(resolve => setTimeout(resolve, 2000));
      assert.deepEqual(await bubbles(), [], 'a new chat stays new');
    } else {
      await browser.click('Undo');
      await until(async () => (await bubbles()).length === 4, 'Undo returns the chat');
      assert.deepEqual(await bubbles(), ['Please save one to plan.md', 'Saved one.', 'Now save two to plan.md', 'Saved two.']);
      assert.equal(await onDisk('plan.md'), 'two'); assert.equal(await text(notice), '');
      assert.equal((await bridge.api(`/api/members/${member.id}/chats`)).data.chats.length, 0);
    }
    assert.deepEqual(browser.errors, []);
  } catch (error) {
    await browser?.screenshot(join(shots, `failed-${theme}.png`)).catch(() => {});
    console.error(bridge.logs.slice(-1500)); throw error;
  } finally { await browser?.close(); await bridge.close(); }
}
await Promise.all(['light', 'dark'].map(run));
console.log('PASS rewind in the browser: the dialog names the files, the words return to the box, the engine forgets, a reload keeps it so, and Undo restores the chat and files.');

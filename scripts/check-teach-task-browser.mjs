#!/usr/bin/env node
// Teach a task (ADR-0351) as a person does it: the dialog in Squad, the task in
// a real browser window, the review, and the member using the skill. The guard
// lets no check bridge start Chrome, so the "browser" Squad starts is a relay
// to one this check starts. Screenshots land in .codex-artifacts/teach-task/.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { join } from 'node:path';
import { startBridge, startBrowser, stop, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { initialAgents } from '../src/data.js';
import { findBrowser } from '../server/teach/browser.mjs';

const shots = join(process.cwd(), '.codex-artifacts/teach-task');
await mkdir(shots, { recursive: true });
const chrome = process.env.CHROME_PATH || findBrowser()?.path;
assert.ok(chrome, 'Chrome is required for this check. Set CHROME_PATH.');

const site = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<title>Bills</title><style>*{font:16px sans-serif}input,button{display:block;margin:12px;padding:6px}</style><input id="supplier" aria-label="Supplier"><input id="folder" aria-label="Folder"><button id="save">Save bill</button>`); });
await new Promise(done => site.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${site.address().port}`;

/** The window Squad opened, and a hand in it. */
async function relay() {
  const windows = [];
  const server = createSocket(socket => {
    let head = '', child = null, back = '', id = 1e9;
    const waiting = new Map(), pages = [];
    const view = { send: (method, params = {}, sessionId) => new Promise(done => { waiting.set(id += 1, done); child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`); }), get page() { return pages.at(-1); }, stop: () => stop(child) };
    socket.on('error', () => {}); socket.on('close', () => child?.kill());
    socket.on('data', data => {
      if (child) { child.stdio[3].write(data); return; }
      head += data; const cut = head.indexOf('\n'); if (cut < 0) return;
      child = spawn(chrome, [...JSON.parse(head.slice(0, cut)), '--headless=new'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
      if (head.length > cut + 1) child.stdio[3].write(head.slice(cut + 1));
      child.stdio[3].on('error', () => {}); child.stdio[4].setEncoding('utf8');
      child.stdio[4].on('data', chunk => { back += chunk; for (let at; (at = back.indexOf('\0')) >= 0; back = back.slice(at + 1)) { const text = back.slice(0, at), message = JSON.parse(text); if (waiting.has(message.id)) { waiting.get(message.id)(message.result); continue; } if (message.method === 'Target.attachedToTarget') pages.push(message.params.sessionId); socket.write(`${text}\0`); } });
      child.once('exit', () => socket.end());
      windows.push(view);
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { port: server.address().port, windows, close: () => { for (const item of windows) void item.stop(); server.close(); } };
}

async function run(theme) {
  const hand = await relay();
  let browser, bridge;
  try {
    bridge = await startBridge({ prepare: async directory => {
      const entry = join(directory, 'member.mjs'), standIn = join(directory, 'browser');
      await writeFile(entry, `import { appendFileSync } from 'node:fs';
      export class AutohandSDK { constructor(options) { this.options = options; } async start() {} async interrupt() {} async close() {}
        async *streamPrompt({ message }) { appendFileSync(${JSON.stringify(join(directory, 'prompts.jsonl'))}, JSON.stringify(message) + '\\n'); yield { type: 'message_start' }; yield { type: 'message_end', content: 'Which supplier?' }; } }`);
      await writeFile(standIn, `#!${process.execPath}
const net = require('node:net'), fs = require('node:fs');
const socket = net.connect(${hand.port}, '127.0.0.1', () => { socket.write(JSON.stringify(process.argv.slice(2)) + '\\n'); fs.createReadStream(null, { fd: 3 }).on('data', data => socket.write(data)).on('close', () => socket.end()); });
const out = fs.createWriteStream(null, { fd: 4 }); socket.on('data', data => out.write(data)); socket.on('close', () => process.exit(0)); socket.on('error', () => process.exit(1));`);
      await chmod(standIn, 0o755);
      return { AUTOHAND_AGENT_SDK_ENTRY: entry, AUTOHAND_AGENT_SDK_DIR: directory, AUTOHAND_SQUAD_TEACH_BROWSER: standIn, AUTOHAND_SQUAD_TEACH_HEADLESS: '1' };
    } });
    const workspace = join(await realpath(bridge.directory), 'folder'); await mkdir(workspace, { recursive: true });
    const member = { id: `teach-${theme}`, name: 'Eva', role: 'Bookkeeper', workspace, projects: [{ path: workspace }], harness: { id: 'autohand' }, status: 'online', memory: [], skills: [], stats: {}, permissions: {}, modelAssignment: { mode: 'inherit' }, avatar: '/avatars/birds/kiwi.webp' };
    browser = await startBrowser();
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    const fixtures = { removedAgents: initialAgents.map(agent => agent.id), automations: [], tasks: [], channels: [], channelMessages: {}, channelThreads: {}, onboarding: { version: 1, status: 'skipped', lastStep: 'skipped' }, sidebarCollapsed: false };
    await seedOwnedBrowserFixture(bridge, browser, { members: [member], messages: {}, storage: Object.fromEntries(Object.entries(fixtures).map(([key, value]) => [`autohandSquad.v1.${key}`, JSON.stringify(value)])) });
    await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('autohandSquad.v1.theme',${JSON.stringify(JSON.stringify({ mode: theme, lightTheme: 'autohand-light', darkTheme: 'autohand-dark' }))});` });
    const composer = '.chat-writing-surface textarea', dialog = '[data-testid="teach-dialog"]';
    const text = selector => browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText || ''`);
    const shows = (words, timeout) => until(async () => (await text(dialog)).includes(words), `${theme}: “${words}”`, timeout);
    const shoot = async name => { await new Promise(done => setTimeout(done, 400)); await browser.screenshot(join(shots, `${name}-${theme}.png`)); };
    // As a person would: once the button is there and can be pressed.
    const click = words => until(() => browser.evaluate(`(() => { const item = [...document.querySelectorAll('${dialog} button')].find(item => item.innerText.trim() === ${JSON.stringify(words)}); if (!item || item.disabled) return false; item.click(); return true; })()`), `${theme}: the ${words} button`);
    const openTeach = async (words = 'Teach Eva a task') => {
      // A Radix popover opens on a real press.
      const [x, y] = await until(() => browser.evaluate(`(()=>{const b=document.querySelector('.voice-toolbar .lucide-sliders-horizontal')?.closest('button')?.getBoundingClientRect();return b&&[b.x+b.width/2,b.y+b.height/2]})()`), 'launch options');
      for (const type of ['mousePressed', 'mouseReleased']) await browser.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      await until(() => browser.evaluate(`!!(window.teachButton=[...document.querySelectorAll('button')].find(item => item.innerText.trim() === 'Teach a task'))`), 'Teach a task');
      await browser.evaluate('window.teachButton.click()');
      await shows(words);
    };
    await browser.navigate(`${bridge.origin}/conversations/new?member=${member.id}`);
    await until(() => browser.evaluate(`!!document.querySelector(${JSON.stringify(composer)})`), `${theme}: chat`, 30000);

    await openTeach(); await shoot('start');
    await browser.fill('#teach-address', 'not an address'); await click('Start recording'); await shows('Enter a web address');
    await browser.fill('#teach-address', `${origin}/bills`); await click('Start recording'); await shows('Do the task once', 30000);
    const tab = await until(() => hand.windows.at(-1)?.page, 'the window');
    const at = async id => { const [x, y] = await until(async () => (await hand.windows.at(-1).send('Runtime.evaluate', { expression: `(()=>{const b=document.getElementById('${id}')?.getBoundingClientRect();return b&&[b.x+9,b.y+9]})()`, returnByValue: true }, tab))?.result?.value, id); for (const type of ['mousePressed', 'mouseReleased']) await hand.windows.at(-1).send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, tab); };
    await at('supplier'); await hand.windows.at(-1).send('Input.insertText', { text: 'Acme Ltd' }, tab);
    await at('folder'); await hand.windows.at(-1).send('Input.insertText', { text: 'June' }, tab);
    await at('save');
    await shows('Click “Save bill” (button)'); await shows('4 steps so far'); await shoot('recording');

    if (theme === 'dark') { // A reload in the middle: the recording is picked up again.
      await browser.navigate(`${bridge.origin}/conversations/new?member=${member.id}`);
      await until(() => browser.evaluate(`!!document.querySelector(${JSON.stringify(composer)})`), 'chat after a reload', 30000);
      await openTeach('Do the task once'); await shows('4 steps so far');
    }
    // A slip of Escape asks first.
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await shows('Discard this recording?'); await click('Keep it');
    if (theme === 'light') await click('Finish');
    else await hand.windows.at(-1).send('Browser.close'); // the person closes the window
    await shows('Check the steps', 15000);
    await browser.fill('#teach-name', 'Save a bill'); await browser.fill('#teach-when', 'When I forward a bill');
    await browser.evaluate(`document.querySelector('[aria-label="Folder changes each time"]').click()`);
    await shows('Type “June” in “Folder”'); await shows('You typed “Acme Ltd”, which is not saved');
    await shoot('review');
    await click('Save skill'); await shows('Eva can do this now'); await shoot('done');
    const skill = await readFile(join(bridge.dataRoot || join(bridge.directory, 'squad'), 'skills', 'save-a-bill', 'SKILL.md'), 'utf8').catch(async () => (await bridge.api('/api/skills/catalog?q=save-a-bill')).data.skills.length ? 'elsewhere' : '');
    assert.ok(skill, 'the skill is on disk');
    const saved = await until(async () => { const { data } = await bridge.api(`/api/members/${member.id}/channel-access`).catch(() => ({})); return JSON.stringify(data || {}).includes('save-a-bill') && data; }, 'the skill is on for the member');
    assert.ok(saved);
    await click('Try it now');
    await until(async () => (await browser.evaluate(`document.querySelector(${JSON.stringify(composer)}).value`)) === '$save-a-bill ', 'the skill is named in the box');
    await browser.evaluate(`document.querySelector(${JSON.stringify(composer)}).form.requestSubmit()`);
    const prompt = await until(async () => { const all = await readFile(join(bridge.directory, 'prompts.jsonl'), 'utf8').catch(() => ''); return all.includes('Fill in “Supplier” with the value for this run') && all; }, 'the member is given the steps', 30000);
    assert.ok(prompt.includes('Type “June” in “Folder”')); assert.ok(!prompt.includes('Acme'), 'what was typed that once is not');
    assert.deepEqual(browser.errors, []);

    if (theme === 'light') {
      // Leaving in the middle closes the window and keeps nothing.
      await openTeach(); await click('Start recording'); await shows('Do the task once', 30000);
      const count = hand.windows.length;
      await browser.navigate(`${bridge.origin}/squad`);
      const old = await bridge.api('/api/teach/start', 'POST', { address: '' }, 30000);
      if (old.success) { assert.equal(hand.windows.length, count + 1); await bridge.api('/api/teach/cancel', 'POST', { id: old.data.id }); }
      else assert.match(old.error, /already running/);
    }
  } catch (error) {
    await browser?.screenshot(join(shots, `failed-${theme}.png`)).catch(() => {});
    console.error(bridge?.logs.slice(-1500)); console.error(`${theme} dialog:`, await browser?.evaluate(`document.querySelector('[data-testid="teach-dialog"]')?.innerText`).catch(() => '')); throw error;
  } finally { await browser?.close(); await bridge?.close(); hand.close(); }
}
try { await Promise.all(['light', 'dark'].map(run)); } finally { site.closeAllConnections(); site.close(); }
console.log('PASS teach a task in the browser: recorded in a real window, checked, saved, switched on for the member and given to it when named.');

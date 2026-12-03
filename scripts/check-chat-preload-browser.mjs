// Opening a chat (ADR-0328). The owner's report: selecting a member showed a
// blank page before the conversation appeared. Conversations are already in
// the window's memory, so nothing was being waited for: the transcript was
// mounted at the old scroll position and then glided to its end, a second and
// a half across the whole history, and the compositor had nothing rastered
// for most of it. This check opens chats against a real bridge whose every
// reply is held back, samples each animation frame after the click, and
// reads the frames Chrome actually presented:
//   - the first frame of the new chat has its header, its composer and its
//     newest message in view, and no later frame is away from the end;
//   - a long conversation mounts its newest messages first, and the whole
//     of it is there afterwards;
//   - no presented frame has an empty transcript;
//   - no skeleton and no "Jump to latest" flash, because nothing is loading;
//   - an empty chat still opens on its greeting;
//   - a reader who scrolls up is left alone, and a search hit on an old
//     message is brought into view and stays there.
// CHAT_PRELOAD_REPORT=1 prints the per-frame timeline and never fails, to
// measure a build; CHAT_PRELOAD_SHOTS names the screenshot folder.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { initialAgents } from '../src/data.js';
import { delay, startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const REPORT = process.env.CHAT_PRELOAD_REPORT === '1';
const shots = resolve(process.env.CHAT_PRELOAD_SHOTS || '.codex-artifacts/chat-preload');
const BRIDGE_DELAY = Number(process.env.CHAT_PRELOAD_DELAY) || 1500;
const LONG = Number(process.env.CHAT_PRELOAD_LONG) || 300;
await mkdir(shots, { recursive: true });

const root = process.cwd();
const member = (id, name, role, avatar) => ({ ...initialAgents[0], id, name, role, avatar, workspace: root, projects: [{ path: root }], skills: [] });
const members = [member('pre-ana', 'Ana', 'Engineer', '/avatars/birds/kiwi.webp'), member('pre-ben', 'Ben', 'Designer', '/avatars/birds/tui.webp'), member('pre-cy', 'Cy', 'Researcher', '/avatars/birds/kea.webp'), member('pre-dee', 'Dee', 'Writer', '/avatars/birds/ruru.webp')];
const now = Date.now();
const reply = (who, i) => `## Answer ${i} from ${who}\n\nA longer reply with a list:\n\n- first point about the release\n- second point with \`code\`\n- third point\n\n\`\`\`js\nconst x = ${i};\nconsole.log(x);\n\`\`\`\n\nAnd a closing paragraph that runs on for a while so the row has real height.`;
const conversation = (id, count) => Array.from({ length: count }, (_, i) => {
  const at = new Date(now - (count - i) * 60000).toISOString();
  return i % 2 === 0
    ? { id: `${id}-u${i}`, role: 'user', body: `Question ${i} for ${id}: what changed in the release?`, time: '10:00 AM', createdAt: at }
    : { id: `${id}-a${i}`, role: 'agent', status: 'complete', body: reply(id, i), time: '10:01 AM', startedAt: at, completedAt: at };
});
const messages = { 'pre-ana': conversation('pre-ana', LONG), 'pre-ben': conversation('pre-ben', 12), 'pre-cy': conversation('pre-cy', 40) };
const channelMessages = (channelId, count) => Array.from({ length: count }, (_, i) => {
  const at = new Date(now - (count - i) * 60000).toISOString();
  const agent = i % 2 === 1;
  return { id: `${channelId}-m${i}`, channelId, role: agent ? 'assistant' : 'user', agentId: agent ? 'pre-ana' : undefined, authorName: agent ? 'Ana' : 'You', body: agent ? reply(channelId, i) : `Channel question ${i}: what changed?`, status: 'complete', createdAt: at, updatedAt: at };
});

// Runs in the page: one sample per animation frame of what the chat pane holds.
const PAGE = `
  window.__preload = { ms: 0 };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const path = new URL(typeof input === 'string' ? input : input.url, location.origin).pathname;
    if (path === '/api/chat/warm') return new Response('{"success":true,"data":{}}', { headers: { 'content-type': 'application/json' } });
    if (window.__preload.ms && path.startsWith('/api/')) await new Promise(done => setTimeout(done, window.__preload.ms));
    return realFetch(input, options);
  };
  window.__preloadSample = () => {
    const pane = document.querySelector('[data-file-drop-target="member"],[data-file-drop-target="channel"]');
    const viewport = pane?.querySelector('[data-slot="scroll-area-viewport"]');
    const box = viewport?.getBoundingClientRect();
    const rows = viewport ? [...viewport.querySelectorAll('article')] : [];
    const inView = row => { const r = row.getBoundingClientRect(); return r.height > 0 && r.bottom > box.top + 4 && r.top < box.bottom - 4; };
    return {
      route: location.pathname + location.search,
      header: (pane?.querySelector('header')?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
      composer: Boolean(pane?.querySelector('textarea')),
      rows: rows.length,
      rowsInView: box ? rows.filter(inView).length : 0,
      newestInView: Boolean(box && rows.length && inView(rows[rows.length - 1])),
      newestId: rows.length ? (rows[rows.length - 1].dataset.messageId || rows[rows.length - 1].querySelector('[data-message-id]')?.dataset.messageId || '') : '',
      fromEnd: viewport ? Math.round(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight) : -1,
      greeting: Boolean(viewport?.querySelector('h1')),
      skeletons: pane ? pane.querySelectorAll('[data-slot=skeleton]').length : 0,
      jump: [...document.querySelectorAll('button')].some(button => /^Jump to latest$|^\\d+ new$/.test(button.innerText.trim())),
      box: box ? [box.x, box.y, box.width, box.height, innerWidth] : null,
    };
  };
  window.__preloadRecord = (ms, act) => new Promise(resolve => {
    const frames = []; const start = performance.now(); const clickedAt = Date.now();
    const tick = () => { const sample = window.__preloadSample(); sample.dt = Math.round(performance.now() - start); frames.push(sample); if (performance.now() - start < ms) requestAnimationFrame(tick); else resolve({ clickedAt, frames }); };
    act(); tick();
  });
  // How much of a presented frame's transcript column is drawn: the share of
  // pixels that differ from the column's commonest shade.
  window.__preloadInk = async (data, box) => {
    const image = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + data)).blob());
    const scale = image.width / box[4];
    const x = Math.round((box[0] + box[2] * 0.25) * scale), y = Math.round((box[1] + 12) * scale), w = Math.round(box[2] * 0.5 * scale), h = Math.round(box[3] * 0.62 * scale);
    const canvas = new OffscreenCanvas(w, h); const context = canvas.getContext('2d'); context.drawImage(image, x, y, w, h, 0, 0, w, h);
    const pixels = context.getImageData(0, 0, w, h).data; const shades = new Uint32Array(256);
    for (let i = 0; i < pixels.length; i += 4) shades[Math.round((pixels[i] * 2 + pixels[i + 1] * 5 + pixels[i + 2]) / 8)]++;
    let common = 0; for (let i = 1; i < 256; i++) if (shades[i] > shades[common]) common = i;
    let ink = 0; for (let i = 0; i < 256; i++) if (Math.abs(i - common) > 40) ink += shades[i];
    return ink / (w * h);
  };
`;

const bridge = await startBridge({ development: false });
let browser; let cast;
const failures = [];
const results = [];
try {
  browser = await startBrowser();
  await seedOwnedBrowserFixture(bridge, browser, { members, messages, storage: { 'autohandSquad.v1.removedAgents': JSON.stringify(initialAgents.map(agent => agent.id)), 'autohandSquad.v1.theme': JSON.stringify({ mode: 'light', lightTheme: 'autohand-light', darkTheme: 'autohand-dark' }) } });
  for (const [id, count] of [['preload-long', 160], ['preload-short', 8]]) {
    const created = await bridge.api('/api/channels', 'POST', { id, name: id, memberIds: ['pre-ana', 'pre-ben'] });
    assert.equal(created.success, true, created.error);
    const rows = channelMessages(id, count);
    for (let i = 0; i < rows.length; i += 40) assert.equal((await bridge.api('/api/channels/sync', 'PUT', { messages: rows.slice(i, i + 40) })).status, 200);
  }
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });
  await browser.navigate(`${bridge.origin}/conversations/new?member=pre-ben`);
  await until(() => browser.evaluate("!!document.querySelector('[data-file-drop-target=member] textarea') && !document.getElementById('boot')"), 'the first chat', 60000).catch(async error => { console.error((await browser.evaluate('document.body.innerText')).slice(0, 600), browser.errors); throw error; });
  await until(() => browser.evaluate("window.__preloadSample().rows === 12"), 'the seeded conversation');
  await delay(1500);

  // The frames Chrome presented, on a second DevTools connection.
  const target = (await (await fetch(`${browser.debugOrigin}/json`)).json()).find(item => item.type === 'page');
  cast = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { cast.addEventListener('open', done, { once: true }); cast.addEventListener('error', fail, { once: true }); });
  let presented = null; let castId = 0;
  cast.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method !== 'Page.screencastFrame') return;
    cast.send(JSON.stringify({ id: ++castId, method: 'Page.screencastFrameAck', params: { sessionId: message.params.sessionId } }));
    presented?.push({ at: Math.round((message.params.metadata?.timestamp || 0) * 1000), data: message.params.data });
  });
  cast.send(JSON.stringify({ id: ++castId, method: 'Page.startScreencast', params: { format: 'jpeg', quality: 70, everyNthFrame: 1 } }));

  const sidebarClick = name => `(() => { const row = [...document.querySelectorAll('button,a')].find(item => { const label = item.getAttribute('aria-label') || ''; const text = item.innerText.trim(); return item.getBoundingClientRect().width && !item.closest('[data-file-drop-target]') && (label.startsWith(${JSON.stringify(name + ',')}) || text === ${JSON.stringify(name)} || text.split('\\n')[0].trim() === ${JSON.stringify(name)}); }); if (!row) throw new Error('No sidebar row for ' + ${JSON.stringify(name)}); row.click(); })`;

  async function open(label, name, expect) {
    presented = [];
    await browser.evaluate(`window.__preload.ms = ${BRIDGE_DELAY}; void 0`);
    const { clickedAt, frames } = await browser.evaluate(`window.__preloadRecord(2600, ${sidebarClick(name)})`);
    const cast = presented; presented = null;
    await browser.evaluate('window.__preload.ms = 0; void 0');
    const opened = frames.findIndex(frame => frame.header.startsWith(expect.header));
    const after = opened < 0 ? [] : frames.slice(opened);
    const first = after[0];
    // Where the chat comes to rest is its end (the composer's clearance sits
    // below the last message); each frame is measured against that.
    const rest = frames.at(-1).fromEnd;
    for (const frame of after) frame.fromEnd -= rest;
    const result = { label, frames: frames.length, openedMs: first?.dt ?? null };
    if (!first) { failures.push(`${label}: the chat never opened (${frames.at(-1)?.header})`); results.push(result); return; }
    Object.assign(result, {
      firstFrame: { header: first.header, composer: first.composer, rows: first.rows, rowsInView: first.rowsInView, newestInView: first.newestInView, fromEnd: first.fromEnd, greeting: first.greeting },
      newestInViewMs: after.find(frame => frame.newestInView)?.dt ?? null,
      settledMs: (() => { let last = after[0].dt; for (let i = 1; i < after.length; i++) if (after[i].fromEnd !== after[i - 1].fromEnd) last = after[i].dt; return last; })(),
      framesAwayFromEnd: after.filter(frame => frame.fromEnd > 8).length,
      farthestFromEnd: Math.max(...after.map(frame => frame.fromEnd)),
      emptyFrames: after.filter(frame => !frame.composer || !(frame.rowsInView || frame.greeting)).length,
      skeletonFrames: after.filter(frame => frame.skeletons).length,
      jumpFrames: after.filter(frame => frame.jump).length,
      rowsAtEnd: after.at(-1).rows,
      longestFrameMs: Math.max(...frames.slice(1).map((frame, i) => frame.dt - frames[i].dt)),
    });
    // Presented frames from the moment the new chat was in the DOM.
    const shown = cast.filter(frame => frame.at >= clickedAt + first.dt + 40);
    const inks = [];
    for (const frame of shown) inks.push(await browser.evaluate(`window.__preloadInk(${JSON.stringify(frame.data)}, ${JSON.stringify(first.box)})`));
    Object.assign(result, { presented: shown.length, blankPresented: inks.filter(ink => ink < 0.004).length, leastInk: inks.length ? Number(Math.min(...inks).toFixed(4)) : null });
    const blankAt = inks.findIndex(ink => ink < 0.004);
    const pick = blankAt >= 0 ? shown[blankAt] : shown[Math.min(shown.length - 1, Math.max(0, Math.floor(shown.length / 3)))];
    if (pick) { await writeFile(join(shots, `${label}-${pick.at - clickedAt}ms.jpg`), Buffer.from(pick.data, 'base64')); result.shot = `${label}-${pick.at - clickedAt}ms.jpg`; }
    results.push(result);
    if (REPORT) {
      let previous = '';
      for (const frame of frames) { const { dt, box, route, ...rest } = frame; const key = JSON.stringify({ ...rest, fromEnd: undefined }); if (key !== previous) console.log(`  ${String(dt).padStart(5)} ms  fromEnd=${frame.fromEnd} ${key}`); previous = key; }
    }
    const fail = message => failures.push(`${label}: ${message}`);
    if (!first.composer) fail('no composer in the first frame');
    if (after.some(frame => !frame.composer || !frame.header.startsWith(expect.header))) fail('the header or composer went missing after opening');
    if (result.skeletonFrames) fail(`a skeleton was shown for ${result.skeletonFrames} frames although the conversation was in memory`);
    if (expect.greeting) {
      if (!first.greeting || first.rows) fail('an empty chat did not open on its greeting');
    } else {
      if (!first.newestInView) fail(`the first frame did not show the newest message (it was ${first.fromEnd}px from the end; the newest came into view after ${result.newestInViewMs ?? 'never'} ms)`);
      if (result.framesAwayFromEnd) fail(`${result.framesAwayFromEnd} frames were away from the end of the conversation (up to ${result.farthestFromEnd}px)`);
      if (result.emptyFrames) fail(`${result.emptyFrames} frames had no message in view`);
      if (result.jumpFrames) fail(`"Jump to latest" flashed for ${result.jumpFrames} frames`);
      if (result.blankPresented) fail(`${result.blankPresented} of ${result.presented} presented frames had an empty transcript (least ink ${result.leastInk})`);
      if (expect.newestFirst && !(first.rows < expect.rows)) fail(`the first frame waited for all ${first.rows} messages instead of mounting the newest first`);
      if (result.rowsAtEnd !== expect.rows) fail(`the whole conversation was not mounted afterwards (${result.rowsAtEnd} of ${expect.rows} messages)`);
    }
    await delay(600);
  }

  await open('member-long-first-open', 'Ana', { header: 'Ana', rows: LONG, newestFirst: true });
  await open('member-empty', 'Dee', { header: 'Dee', greeting: true });
  await open('member-medium', 'Cy', { header: 'Cy', rows: 40 });
  await open('member-long-return', 'Ana', { header: 'Ana', rows: LONG, newestFirst: true });
  await open('member-short-return', 'Ben', { header: 'Ben', rows: 12 });
  // From a page that is not a chat, so the conversation mounts fresh.
  await browser.evaluate(`${sidebarClick('Squad')}()`);
  await until(() => browser.evaluate("!document.querySelector('[data-file-drop-target=member]')"), 'the Squad page');
  await delay(600);
  await open('member-long-from-squad-page', 'Ana', { header: 'Ana', rows: LONG, newestFirst: true });
  await open('channel-long-from-member', 'preload-long', { header: 'preload-long', rows: 160 });
  await open('channel-short', 'preload-short', { header: 'preload-short', rows: 8 });
  await open('channel-long-return', 'preload-long', { header: 'preload-long', rows: 160 });

  // The same opening with motion reduced, and the scrolled-up reader is left alone.
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await open('member-long-reduced-motion', 'Ana', { header: 'Ana', rows: LONG, newestFirst: true });
  await browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await browser.evaluate(`(() => { const viewport = document.querySelector('[data-file-drop-target=member] [data-slot=scroll-area-viewport]'); viewport.scrollTop -= 4000; })()`);
  await delay(900);
  const reading = await browser.evaluate('window.__preloadSample()');
  if (!(reading.fromEnd > 3000)) failures.push(`reader: scrolling up to read was undone (now ${reading.fromEnd}px from the end)`);
  if (!reading.jump) failures.push('reader: "Jump to latest" is missing a screen above the end');

  // A search hit on an old message is still brought into view and left
  // there, although the newest messages mount first and are jumped to.
  await browser.navigate(`${bridge.origin}/conversations/new?member=pre-ana&message=pre-ana-a5`);
  const hitInView = `(() => { const row = document.querySelector('[data-message-id="pre-ana-a5"]'); const viewport = row?.closest('[data-slot=scroll-area-viewport]'); if (!row || !viewport) return false; const r = row.getBoundingClientRect(), b = viewport.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; })()`;
  await until(() => browser.evaluate(hitInView), 'a search hit on an old message is scrolled into view', 20000).catch(error => { failures.push(`search hit: ${error.message}`); });
  await delay(700);
  if (!(await browser.evaluate(hitInView))) failures.push('search hit: the old message was scrolled into view and then lost to the jump to the end');

  assert.deepEqual(browser.errors, [], 'no page errors');
  await writeFile(join(shots, 'results.json'), JSON.stringify(results, null, 2));
  console.log('scenario                         opened  newest-in-view  settled  away-frames  farthest  blank/presented  least-ink  longest-frame');
  for (const r of results) console.log(`${r.label.padEnd(32)} ${String(r.openedMs).padStart(4)} ms ${String(r.newestInViewMs ?? '-').padStart(11)} ms ${String(r.settledMs ?? '-').padStart(5)} ms ${String(r.framesAwayFromEnd ?? '-').padStart(10)} ${String(r.farthestFromEnd ?? '-').padStart(8)}px ${`${r.blankPresented ?? '-'}/${r.presented ?? '-'}`.padStart(13)} ${String(r.leastInk ?? '-').padStart(10)} ${String(r.longestFrameMs ?? '-').padStart(10)} ms`);
  if (failures.length && !REPORT) throw new Error(`Opening a chat:\n- ${failures.join('\n- ')}`);
  if (failures.length) console.log(`REPORT (not failing):\n- ${failures.join('\n- ')}`);
  else console.log(`PASS opening a chat: with every bridge reply held ${BRIDGE_DELAY} ms, each member and channel chat opened on its header, composer and newest message in its first frame, stayed at the end, presented no empty transcript, and showed no skeleton or "Jump to latest"; an empty chat opened on its greeting; a reader who scrolled up was left alone; a search hit on an old message stayed in view. Screenshots in ${shots}.`);
} finally {
  try { cast?.close(); } catch {}
  await browser?.close?.();
  await bridge.close();
}

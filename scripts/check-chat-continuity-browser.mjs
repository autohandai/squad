// Handoff between Mac and iPhone (ADR-0327), in the real app on a real
// bridge with its own temporary state directory.
//
// The page runs with the Mac shell's user agent and a stand-in for the
// shell's `invoke`, which records what the app tells it to advertise. An
// arriving chat is delivered the way the shell does it: `history.pushState`
// to `/continue?…` and a popstate (warm), or the first page (cold start).
// `/api/mobile/status` is the bridge's own answer with one paired phone added,
// since pairing a phone is not what this checks.
//
// What this proves: the app advertises the chat on screen and the turn being
// read, stops when no chat is on screen, and lands an arriving chat on the
// right chat and message, or says why it cannot. What it does not: the
// NSUserActivity itself (cargo test chat_continuity) and the system carrying
// it between two devices (ADR-0327, the device check).
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';

const shots = process.env.SQUAD_CONTINUITY_SHOTS || '';
if (shots) await mkdir(shots, { recursive: true });
const bridge = await startBridge();
let browser;
try {
  const member = (id, name) => ({ id, name, role: 'Assistant', workspace: process.cwd(), projects: [{ path: process.cwd() }], permissions: { permissionMode: 'unrestricted' }, harness: { id: 'autohand' } });
  const abner = member('continuity-abner', 'Abner');
  const eva = member('continuity-eva', 'Eva');
  for (const row of [abner, eva]) assert.equal((await bridge.api('/api/agents/provision', 'POST', { agentId: row.id, agent: row, workspace: process.cwd() })).success, true);
  const at = minutes => new Date(Date.now() - minutes * 60_000).toISOString();
  const filler = 'This line pads the fixture reply so each turn fills a good part of the window. '.repeat(6);
  // Fourteen finished turns each. The drawn ids differ from the request ids
  // on purpose: that is what a turn sent from the phone looks like here.
  const turns = prefix => Array.from({ length: 14 }, (_, index) => {
    const n = index + 1, started = at(200 - n * 10);
    return [
      { id: `${prefix}-row-${n}-u`, requestId: `${prefix}-req-${n}`, role: 'user', body: `Fixture question ${n}`, status: 'complete', startedAt: started, createdAt: started },
      { id: `${prefix}-row-${n}-a`, requestId: `${prefix}-req-${n}`, role: 'agent', body: `Fixture answer ${n}. ${filler}`, status: 'complete', startedAt: started, createdAt: started, completedAt: started, durationMs: 1200 },
    ];
  }).flat();
  browser = await startBrowser();
  await seedOwnedBrowserFixture(bridge, browser, { members: [abner, eva], messages: { [abner.id]: turns('abner'), [eva.id]: turns('eva') } });
  const computerID = (await bridge.api('/api/mobile/status')).data.computerID;
  assert.match(computerID, /^[0-9a-f-]{36}$/, 'the bridge has a phone-pairing id');
  const group = (await bridge.api('/api/group-chats', 'POST', { name: 'Launch crew', memberIds: [abner.id, eva.id], requestId: 'continuity-group-1' })).data;
  assert.ok(group?.id, 'a group chat exists');

  await browser.send('Emulation.setUserAgentOverride', { userAgent: 'AutohandSquadDesktop/0.1.26 (macos; aarch64)' });
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.continuityCalls = [];
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      if (command === 'squad_set_chat_continuity') { window.continuityCalls.push(args.activity); return { supported: true, advertising: Boolean(args.activity) }; }
      if (command === 'squad_set_attention_badge') return { supported: true, count: args.count };
      throw new Error('The shell stand-in has no ' + command);
    } };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, options) => {
      const path = new URL(typeof input === 'string' ? input : input.url, location.origin).pathname;
      const response = await originalFetch(input, options);
      if (path !== '/api/mobile/status') return response;
      const body = await response.json();
      if (body?.data) body.data.devices = [...(body.data.devices || []), { id: 'fixture-phone', name: 'Fixture iPhone', pairedAt: new Date().toISOString() }];
      return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } });
    };
  ` });
  const last = () => browser.evaluate('JSON.stringify(window.continuityCalls.length ? window.continuityCalls.at(-1) : "none")').then(JSON.parse);
  const advertised = (label, test) => until(async () => { const activity = await last(); return test(activity) ? activity : null; }, label, 20000);
  // In view means inside the chat's own scroller (not under the composer),
  // once the scroll has come to rest: a chat opens with a glide to its latest
  // message, and a row passes through the window on the way.
  const measure = id => browser.evaluate(`(() => {
    const node = document.querySelector('[data-message-id="${id}"]');
    let scroller = node?.parentElement;
    while (scroller && !(['auto', 'scroll'].includes(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
    if (!node || !scroller) return null;
    const box = node.getBoundingClientRect(), frame = scroller.getBoundingClientRect();
    return { scrollTop: Math.round(scroller.scrollTop), inside: box.top >= frame.top - 1 && box.top < frame.bottom - 40 };
  })()`);
  const inView = async id => {
    const first = await measure(id);
    await new Promise(resolve => setTimeout(resolve, 500));
    const second = await measure(id);
    return Boolean(first && second && first.scrollTop === second.scrollTop && second.inside);
  };
  const shellNavigate = route => browser.evaluate(`history.pushState({}, '', ${JSON.stringify(route)}); window.dispatchEvent(new PopStateEvent('popstate')); true`);
  const location = () => browser.evaluate('location.pathname + location.search');
  const notice = () => browser.evaluate(`document.querySelector('[data-testid="chat-continuity-notice"]')?.innerText || ''`);
  const shot = async name => { if (shots) await browser.screenshot(`${shots}/${name}.png`); };

  // 1. Mac to iPhone: the chat on screen is advertised at the turn being read.
  await browser.navigate(`${bridge.origin}/conversations/new?member=${abner.id}`);
  const latest = await advertised('Abner advertised at the latest turn', activity => activity?.chat === abner.id && activity.message === 'abner-req-14');
  assert.deepEqual(latest, { v: 1, computer: computerID, kind: 'member', chat: abner.id, message: 'abner-req-14', computerName: latest.computerName, title: 'Chat with Abner' });
  assert.ok(latest.computerName, 'the computer is named');
  assert.equal(JSON.stringify(latest).includes('Fixture'), latest.computerName.includes('Fixture'), 'no text of the chat travels');
  await shot('mac-1-advertising-latest');
  // Scroll up: the turn being read changes, by its request id, not the drawn id.
  await browser.evaluate(`(() => { const node = document.querySelector('[data-message-id="abner-row-3-u"]'); node.scrollIntoView({ block: 'start' }); return true; })()`);
  const earlier = await advertised('an earlier turn advertised after scrolling', activity => activity?.chat === abner.id && /^abner-req-[3-6]$/.test(activity.message || ''));
  assert.ok(await browser.evaluate(`(() => { const box = document.querySelector('[data-message-id="abner-row-${earlier.message.split('-').pop()}-a"]').getBoundingClientRect(); return box.bottom > 0 && box.top < window.innerHeight; })()`), 'the advertised turn is on screen');
  await shot('mac-2-advertising-earlier-turn');
  // The group chat is advertised as a group; a page that is no chat advertises nothing.
  await shellNavigate(`/channels/${encodeURIComponent(group.id)}`);
  const asGroup = await advertised('the group chat advertised', activity => activity?.kind === 'group' && activity.chat === group.id);
  assert.equal(asGroup.title, 'Launch crew');
  await shellNavigate('/settings');
  await until(async () => (await last()) === null, 'Settings advertises nothing', 20000);

  // 2. iPhone to Mac, Squad already open: the shell routes to /continue.
  await shellNavigate(`/continue?v=1&computer=${computerID}&kind=member&chat=${eva.id}&turn=eva-req-4&computerName=Fixture%20Mac`);
  await until(async () => (await location()) === `/conversations/new?member=${eva.id}`, 'landed in Eva\'s chat', 20000);
  await until(() => inView('eva-row-4-u'), 'scrolled to the turn the iPhone was showing', 20000);
  assert.equal(await inView('eva-row-14-a'), false, 'not at the latest message');
  assert.equal(await notice(), '');
  await advertised('Eva advertised in turn', activity => activity?.chat === eva.id);
  await shot('mac-3-continued-at-turn-4');

  // A turn this window does not hold: the chat opens at its latest message.
  await shellNavigate(`/continue?v=1&computer=${computerID}&kind=member&chat=${abner.id}&turn=turn-from-last-month`);
  await until(async () => (await location()) === `/conversations/new?member=${abner.id}`, 'landed in Abner\'s chat', 20000);
  await until(async () => { const at = await measure('abner-row-14-a'); await new Promise(resolve => setTimeout(resolve, 500)); const later = await measure('abner-row-14-a'); return at && later && at.scrollTop === later.scrollTop && await browser.evaluate(`(() => { const box = document.querySelector('[data-message-id="abner-row-14-a"]').getBoundingClientRect(); return box.bottom > 0 && box.bottom <= window.innerHeight; })()`); }, 'at the latest message', 20000);
  // A group chat.
  await shellNavigate(`/continue?v=1&computer=${computerID}&kind=group&chat=${encodeURIComponent(group.id)}`);
  await until(async () => (await location()) === `/channels/${encodeURIComponent(group.id)}`, 'landed in the group chat', 20000);

  // 3. Stale ids say why and leave the person on a chat.
  await shellNavigate(`/continue?v=1&computer=0f0f0f0f-0000-4000-8000-000000000000&kind=member&chat=${eva.id}&turn=eva-req-4&computerName=Studio%20Mac`);
  await until(async () => (await notice()) === 'That chat is in Squad on “Studio Mac”. Open Squad there to continue it.', 'another computer is named', 20000);
  assert.equal(await location(), '/conversations/new');
  await new Promise(resolve => setTimeout(resolve, 1500));
  await shot('mac-4-another-computer');
  await shellNavigate(`/continue?v=1&computer=${computerID}&kind=member&chat=deleted-member&turn=m1`);
  await until(async () => (await notice()) === 'That member is no longer in this Squad.', 'a removed member is said', 20000);
  assert.equal(await location(), '/conversations/new');
  await shot('mac-5-removed-member');
  await shellNavigate(`/continue?v=1&computer=${computerID}&kind=group&chat=group-that-is-gone`);
  await until(async () => (await notice()) === 'That group chat is no longer in this Squad.', 'a missing group is said', 20000);
  await shellNavigate('/continue?v=7&nonsense=1');
  await until(async () => (await location()) === '/conversations/new', 'an unreadable link opens nothing', 20000);

  // 4. Cold start: Squad was not running; the first page is the /continue route.
  await browser.navigate(`${bridge.origin}/continue?v=1&computer=${computerID}&kind=member&chat=${eva.id}&turn=eva-req-6`);
  await until(async () => (await location()) === `/conversations/new?member=${eva.id}`, 'cold start landed in Eva\'s chat', 40000);
  await until(() => inView('eva-row-6-u'), 'cold start scrolled to the turn', 20000);
  await shot('mac-6-cold-start-at-turn-6');

  const unexpected = browser.errors.filter(error => !/The shell stand-in has no/.test(error));
  assert.deepEqual(unexpected, [], 'no page errors');
  console.log(`Chat continuity (browser) passed on ${bridge.origin} with its own state directory: advertises the chat and the turn in view (request ids), the group chat, and nothing off a chat; /continue lands on the chat and message warm and cold; a turn not held opens the latest; another computer, a removed member and a missing group each say why. The shell's invoke and the paired phone are stand-ins.`);
} catch (error) {
  if (browser) console.error('At failure:', await browser.evaluate(`JSON.stringify({ at: location.pathname + location.search, notice: document.querySelector('[data-testid="chat-continuity-notice"]')?.innerText || '', opening: Boolean(document.querySelector('[data-testid="chat-continuity-opening"]')), calls: window.continuityCalls?.slice(-3) })`).catch(() => 'page gone'), browser.errors.slice(-3));
  throw error;
} finally {
  await browser?.close();
  await bridge.close();
}

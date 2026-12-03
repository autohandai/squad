// Handoff between Mac and iPhone (ADR-0327): the payload, where an arriving
// chat lands, which message is advertised, and the client that tells the Mac
// shell. The "shared" cases are the ones Squad for iPhone's HandoffTests and
// src-tauri/src/chat_continuity.rs use. Native commands are mocked here; the
// NSUserActivity itself is exercised by `cargo test chat_continuity`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CHAT_ACTIVITY_TYPE, CONTINUE_ROUTE, activeChatForRoute, chatContinuityPayload, continuityDestination, continuityFromRoute,
  continuityRoute, getChatContinuityClient, isContinuityId, messageElementIds, messageInView, parseChatContinuity, turnIdForMessage,
} from '../src/lib/chat-continuity.js';
import { activateOwnedStorage } from '../src/lib/owned-storage.js';

const computer = '5b0e7a52-6c0e-4c61-9d3b-0a4f3c1d2e9f';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// One activity type, declared where each side reads it.
assert.equal(CHAT_ACTIVITY_TYPE, 'ai.autohand.squad.chat');
assert.match(read('src-tauri/Info.plist'), /<key>NSUserActivityTypes<\/key>\s*<array>\s*<string>ai\.autohand\.squad\.chat<\/string>\s*<\/array>/);
assert.match(read('src-tauri/src/chat_continuity.rs'), /ACTIVITY_TYPE: &str = "ai\.autohand\.squad\.chat"/);
assert.match(read('src-tauri/build.rs'), /"squad_set_chat_continuity"/);
assert.match(read('src-tauri/capabilities/chat-continuity.json'), /"allow-squad-set-chat-continuity"/);
assert.match(read('src-tauri/src/main.rs'), /chat_continuity::squad_set_chat_continuity/);

// Shared: the member payload.
const member = chatContinuityPayload({ computerId: computer, computerName: 'Studio Mac', kind: 'member', chatId: 'abner', messageId: 'chat-1764812345678-ab12' });
assert.deepEqual(member, { v: 1, computer, kind: 'member', chat: 'abner', message: 'chat-1764812345678-ab12', computerName: 'Studio Mac' });
assert.deepEqual(parseChatContinuity(member), member);
// Shared: a group without a message.
const group = parseChatContinuity({ v: 1, computer, kind: 'group', chat: 'group-launch-crew' });
assert.deepEqual(group, { v: 1, computer, kind: 'group', chat: 'group-launch-crew' });

// Shared: refusals.
const good = { v: 1, computer, kind: 'member', chat: 'abner' };
assert.ok(parseChatContinuity(good));
for (const bad of [null, undefined, [], {}, 'text', { ...good, v: 2 }, { ...good, v: undefined }, { ...good, v: '1' }, { ...good, v: true }, { ...good, v: 1.5 },
  { ...good, kind: 'channel' }, { ...good, computer: '' }, { ...good, chat: undefined }, { ...good, chat: 'two words' }, { ...good, chat: 'line\nbreak' },
  { ...good, chat: 'a'.repeat(201) }, { ...good, chat: 7 }, { ...good, chat: 'café' }]) {
  assert.equal(parseChatContinuity(bad), null, JSON.stringify(bad));
}
// Shared: leniency.
const odd = parseChatContinuity({ ...good, message: 'has space', computerName: '  Studio\u0007 Mac \n', later: { anything: 1 } });
assert.deepEqual(odd, { ...good, computerName: 'Studio Mac' }, 'an unusable message id opens the chat at its latest message');
assert.equal(parseChatContinuity({ ...good, computerName: 'n'.repeat(101) }).computerName, undefined);
assert.ok(isContinuityId('a'.repeat(200)));
assert.ok(isContinuityId('chat-1764812345678-ab12:#@._'));

// The route the Mac shell navigates to (the same string chat_continuity.rs builds).
assert.equal(CONTINUE_ROUTE, '/continue');
assert.equal(continuityRoute(member).replace(/\+/g, '%20'), `/continue?v=1&computer=${computer}&kind=member&chat=abner&turn=chat-1764812345678-ab12&computerName=Studio%20Mac`);
assert.deepEqual(continuityFromRoute(`/continue?v=1&computer=${computer}&kind=member&chat=abner&turn=chat-1764812345678-ab12&computerName=Studio%20Mac`), member, 'what Rust writes');
assert.deepEqual(continuityFromRoute(continuityRoute(member)), member);
assert.deepEqual(continuityFromRoute(`/continue?v=1&computer=${computer}&kind=member&chat=a%26b%3Dc%23d%3Fe%2Ff&turn=m%251&computerName=Igor%E2%80%99s%20Mac%20%26%20co`),
  { v: 1, computer, kind: 'member', chat: 'a&b=c#d?e/f', message: 'm%1', computerName: 'Igor’s Mac & co' });
assert.deepEqual(continuityFromRoute(continuityRoute(group)), group);
for (const bad of ['/continue', '/continue?v=2&computer=c&kind=member&chat=a', '/continue?computer=c&kind=member&chat=a', `/continue?v=1&computer=${computer}&kind=member`,
  `/continue?v=1&computer=${computer}&kind=member&chat=a&chat=b`, `/conversations/new?v=1&computer=${computer}&kind=member&chat=a`, '']) {
  assert.equal(continuityFromRoute(bad), null, bad);
}
assert.equal(continuityRoute({ ...good, kind: 'channel' }), '');

// Where an arriving chat lands.
const agents = [{ id: 'abner', name: 'Abner' }, { id: 'eva', name: 'Eva' }, { id: 'gone', name: 'Gone', removed: true }];
const channels = [{ id: 'group-launch-crew', name: 'Launch crew', kind: 'group' }, { id: 'general', name: 'general', kind: 'channel' }];
const here = { computerId: computer, agents, channels };
assert.deepEqual(continuityDestination(member, here), { route: '/conversations/new?member=abner&message=chat-1764812345678-ab12', notice: '' });
assert.deepEqual(continuityDestination(good, here), { route: '/conversations/new?member=abner', notice: '' });
assert.deepEqual(continuityDestination(group, here), { route: '/channels/group-launch-crew', notice: '' });
assert.deepEqual(continuityDestination({ ...group, message: 'm-9' }, here), { route: '/channels/group-launch-crew?message=m-9', notice: '' });
// Another computer's chat: named, not opened.
assert.deepEqual(continuityDestination(member, { ...here, computerId: 'other' }), { route: '', notice: 'That chat is in Squad on “Studio Mac”. Open Squad there to continue it.' });
assert.match(continuityDestination(good, { ...here, computerId: '' }).notice, /on another computer\./);
// A member or group that is gone.
assert.deepEqual(continuityDestination({ ...good, chat: 'gone' }, here), { route: '', notice: 'That member is no longer in this Squad.' });
assert.deepEqual(continuityDestination({ ...good, chat: 'never' }, here), { route: '', notice: 'That member is no longer in this Squad.' });
assert.deepEqual(continuityDestination({ ...group, chat: 'general' }, here), { route: '', notice: 'That group chat is no longer in this Squad.' }, 'a channel is not a group chat');
assert.deepEqual(continuityDestination({ v: 2 }, here), { route: '', notice: '' });

// Which chat a route shows.
const roster = { agents, channels, activeAgentId: 'eva' };
assert.deepEqual(activeChatForRoute('/conversations/new?member=abner', roster), { kind: 'member', chatId: 'abner', title: 'Chat with Abner' });
assert.deepEqual(activeChatForRoute('/conversations/new', roster), { kind: 'member', chatId: 'eva', title: 'Chat with Eva' });
assert.equal(activeChatForRoute('/conversations/new?member=gone', roster), null);
assert.equal(activeChatForRoute('/conversations/new?member=never', roster), null);
assert.deepEqual(activeChatForRoute('/channels/group-launch-crew?canvas=1', roster), { kind: 'group', chatId: 'group-launch-crew', title: 'Launch crew' });
assert.equal(activeChatForRoute('/channels/general', roster), null, 'channels are not on the phone');
for (const route of ['/settings', '/work', '/squad-members/abner', '/marketplace', '/continue?v=1', '/channels', '/channels/%E0%A4%A']) assert.equal(activeChatForRoute(route, roster), null, route);

// The message being read, and its id on the phone.
const rows = [{ id: 'a-u', top: -300, bottom: -100 }, { id: 'a-a', top: -90, bottom: 200 }, { id: 'b-u', top: 220, bottom: 300 }, { id: 'b-a', top: 320, bottom: 900 }, { id: 'c-u', top: 920, bottom: 1000 }];
assert.equal(messageInView(rows, { top: 0, bottom: 700 }), 'b-a', 'the lowest row in view');
assert.equal(messageInView(rows, { top: 0, bottom: 210 }), 'a-a');
assert.equal(messageInView(rows, { top: 2000, bottom: 2600 }), 'c-u', 'nothing in view: the newest');
assert.equal(messageInView([], { top: 0, bottom: 700 }), '');
assert.equal(turnIdForMessage({ id: 'chat-1-u', requestId: 'chat-1' }), 'chat-1');
assert.equal(turnIdForMessage({ id: 'mobile-77-a', requestId: 'req-phone-77' }), 'req-phone-77', 'the request id wins over the drawn id');
assert.equal(turnIdForMessage({ id: 'chat-2-a' }), 'chat-2');
assert.equal(turnIdForMessage({ id: 'note-3' }), 'note-3');
assert.equal(turnIdForMessage(null), '');

// Finding a continued message among the rows this window drew.
const drawn = [{ id: 'x1-u', role: 'user', requestId: 'req-9' }, { id: 'x1-a', role: 'agent', requestId: 'req-9' }, { id: 'y-u', role: 'user', requestId: 'req-10' }];
assert.deepEqual(messageElementIds('req-9', drawn), ['req-9', 'x1-u', 'x1-a', 'req-9-u', 'req-9-a']);
assert.deepEqual(messageElementIds('chat-5', drawn), ['chat-5', 'chat-5-u', 'chat-5-a']);
assert.deepEqual(messageElementIds('has space', drawn), []);
assert.deepEqual(messageElementIds('m-1'), ['m-1', 'm-1-u', 'm-1-a']);

// The client: main window on macOS only, latest wins, null stops advertising.
const generation = '12345678-1234-1234-1234-123456789012';
activateOwnedStorage({ state: 'ready', storageKey: 'chat-continuity-fixture', generation, actor: { id: 'fixture-alice' }, owner: { kind: 'user', id: 'fixture-alice' } });
const userAgent = 'AutohandSquadDesktop/0.1.26 (macos; aarch64)';
for (const other of ['Mozilla/5.0', 'AutohandSquadQuickChat/0.1.26 (macos)', 'AutohandSquadDesktop/0.1.26 (windows; x64)']) {
  assert.equal(getChatContinuityClient({ userAgent: other, invoke: async () => { throw Error('must not run'); } }), null, other);
}
assert.equal(getChatContinuityClient({ userAgent, invoke: undefined }), null);
const calls = [];
let finish;
const client = getChatContinuityClient({ userAgent, invoke: (command, args) => { calls.push({ command, ...args }); return new Promise(resolve => { finish = () => resolve({ supported: true }); }); } });
const first = client.set({ ...member, title: 'Chat with Abner' });
client.set({ ...member, message: 'chat-2', title: 'Chat with Abner' });
client.set({ ...group, title: 'Launch crew' });
assert.equal(calls.length, 1);
finish(); await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(calls.length, 2, 'the scroll in between was never sent');
finish(); await first;
assert.deepEqual(calls.map(call => call.activity?.chat), ['abner', 'group-launch-crew']);
assert.deepEqual(calls[0].activity, { ...member, title: 'Chat with Abner' });
assert.ok(calls.every(call => call.command === 'squad_set_chat_continuity' && call.contextGeneration === generation));
await client.set({ ...group, title: 'Launch crew' });
assert.equal(calls.length, 2, 'the same chat at the same message is not sent twice');
const stop = client.set(null); finish(); await stop;
assert.equal(calls.at(-1).activity, null, 'leaving the chat stops advertising');
const invalid = client.set({ ...good, kind: 'channel', title: 'x' }); await invalid;
assert.equal(calls.length, 3, 'an unusable chat is the same as none');
const untitled = client.set({ ...good }); finish(); await untitled;
assert.equal(calls.at(-1).activity.title, 'Squad chat');
let failed = true;
const retry = getChatContinuityClient({ userAgent, invoke: async () => { if (failed) { failed = false; throw Error('native failure'); } return { supported: true }; } });
await assert.rejects(retry.set({ ...member, title: 'Chat with Abner' }));
await retry.set({ ...member, title: 'Chat with Abner' });
await assert.rejects(getChatContinuityClient({ userAgent, invoke: async () => ({ supported: false }) }).set({ ...member, title: 'x' }));

// The app wires it: the route, the notice and the advertised message.
const app = read('src/App.jsx');
for (const piece of ['getChatContinuityClient()', 'continuityDestination(request', 'data-testid="chat-continuity-notice"', 'routePath === CONTINUE_ROUTE', 'messageElementIds(requestedMessageId']) {
  assert.ok(app.includes(piece), piece);
}

console.log('Chat continuity passed: payload build and parse (shared cases with Squad for iPhone), /continue route, landing for another computer, a removed member and a missing group, the message in view and its turn id, and the main-window-only client with latest-wins coalescing, stop and retry. Native commands mocked.');

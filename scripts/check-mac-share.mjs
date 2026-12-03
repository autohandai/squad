// Share to Squad on the Mac (ADR-0323): the bridge side the share extension
// and the Services item call. A real owner-bound bridge with an offline
// fixture engine; the extension's own logic is tested by `swift test` in
// native/share-extension.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startMobileFixture } from './lib/mobile-fixture.mjs';
import { until } from './lib/reliability-browser.mjs';
import { shareFailure, shareTargets, SHARE_PICTURE_BYTES } from '../server/routes/share.route.mjs';

// Ordering: newest first, then by name; groups and members interleave.
const ordered = shareTargets({
  members: [
    { id: 'm-old', name: 'Zed', role: 'QA', lastMessageAt: '2026-12-01T00:00:00Z', avatar: '/avatars/birds/kiwi.webp' },
    { id: 'm-none-b', name: 'bea', role: '' },
    { id: 'm-none-a', name: 'Ada', role: 'Engineer', avatar: 'picture:abc' },
    { id: 'm-new', name: 'Noah', role: 'Lead', lastMessageAt: '2026-12-03T00:00:00Z', executionMode: 'remoteComputer' },
  ],
  groups: [{ id: 'g1', name: 'Launch crew', memberIDs: ['m-old', 'm-new'], createdAt: '2026-12-02T00:00:00Z', lastMessageAt: null }],
}, new Map([['m-none-a', `data:image/png;base64,${'A'.repeat(100)}`]]));
assert.deepEqual(ordered.map(row => row.id), ['m-new', 'g1', 'm-old', 'm-none-a', 'm-none-b']);
assert.equal(ordered[1].detail, '2 members');
assert.equal(ordered[0].remote, true, 'a member on another computer is marked');
assert.equal(ordered[2].avatar, '/avatars/birds/kiwi.webp', 'a bird is a bridge path');
assert.match(ordered[3].avatar, /^data:image\/png;base64,/, 'a small uploaded picture travels inline');
const big = shareTargets({ members: [{ id: 'x', name: 'X', avatar: 'picture:x' }] }, new Map([['x', `data:image/png;base64,${'A'.repeat(SHARE_PICTURE_BYTES)}`]]));
assert.equal(big[0].avatar, undefined, 'a large picture shows initials instead');
assert.match(shareFailure('This member runs on another computer. Pair that computer to send work there from your phone.'), /Squad on that computer/);
assert.doesNotMatch(shareFailure('This member runs on another computer. Pair that computer to send work there from your phone.'), /phone/);

const { bridge, member } = await startMobileFixture();
// The extension's own steps: read the public ownership context, then send
// its generation, as the webview and the MCP client do. No account token.
const generation = async () => (await (await fetch(`${bridge.origin}/api/ownership/context`)).json()).data.generation;
const raw = async (path, init = {}) => fetch(bridge.origin + path, { ...init, headers: { ...init.headers, 'x-squad-context': await generation() } })
  .then(async response => ({ status: response.status, ...await response.json() }));
const post = (body, headers = {}) => raw('/api/share', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
try {
  const stale = await fetch(`${bridge.origin}/api/share/targets`).then(response => response.json());
  assert.equal(stale.success, false, 'without the current context the bridge refuses');
  const started = Date.now();
  const listed = await raw('/api/share/targets');
  const listMs = Date.now() - started;
  assert.equal(listed.success, true, listed.error);
  const eva = listed.data.targets.find(row => row.id === member.id);
  assert.ok(eva, `the member is listed: ${JSON.stringify(listed.data)}`);
  assert.equal(eva.kind, 'member'); assert.equal(eva.name, 'Eva'); assert.equal(eva.detail, 'QA Engineer');
  assert.equal(JSON.stringify(listed).includes('token'), false, 'no credential leaves the bridge');

  const noah = { ...member, id: 'fixture-noah', name: 'Noah', role: 'Engineer' };
  assert.equal((await bridge.api(`/api/members/${noah.id}/channel-access`, 'PUT', { agent: noah, profile: '', profilePatch: {} })).success, true);
  const group = await bridge.api('/api/group-chats', 'POST', { name: 'Launch crew', memberIds: [member.id, noah.id], requestId: 'share-group' });
  assert.equal(group.success, true, group.error);
  const warm = Date.now();
  const withGroup = await raw('/api/share/targets');
  const warmMs = Date.now() - warm;
  assert.ok(withGroup.data.targets.some(row => row.kind === 'group' && row.id === group.data.id), 'group chats are listed');

  // A member: the note and the link arrive in the member's chat as one message.
  const text = 'Read this before the review\n\nhttps://example.com/spec';
  const requestId = randomUUID();
  const sent = await post({ kind: 'member', id: member.id, text, requestId });
  assert.equal(sent.success, true, sent.error);
  assert.ok(sent.data.messageId, 'a receipt names the queued message');
  const again = await post({ kind: 'member', id: member.id, text, requestId });
  assert.deepEqual(again.data, sent.data, 'Send retried with the same request id is one message');
  assert.equal((await post({ kind: 'member', id: member.id, text: `${text}!`, requestId })).status, 409, 'the same request id with other text is refused');
  const transcript = await until(async () => {
    const conversation = await bridge.api(`/api/queues/${member.id}`);
    const items = conversation.data?.items || conversation.data || [];
    return (Array.isArray(items) ? items : []).filter(item => item.text === text).length ? items : null;
  }, 'the shared message in the member queue', 30000);
  assert.equal(transcript.filter(item => item.text === text).length, 1, 'posted once');

  // A group: the group's responder rules decide who answers.
  const groupSent = await post({ kind: 'group', id: group.data.id, text: '@Eva have a look https://example.com/a', requestId: randomUUID() });
  assert.equal(groupSent.success, true, groupSent.error);
  assert.deepEqual(groupSent.data.deliveries.map(row => row.memberID), [member.id], 'a mention picks who answers');

  // Refusals in the person's words.
  assert.equal((await post({ kind: 'member', id: member.id, text: 'x'.repeat(20_001), requestId: randomUUID() })).error, 'This is too long for one message.');
  assert.equal((await post({ kind: 'member', id: member.id, text: '   ', requestId: randomUUID() })).status, 400);
  assert.equal((await post({ kind: 'member', id: member.id, text: 'hi', requestId: 'not-a-uuid' })).status, 400);
  assert.equal((await post({ kind: 'member', id: member.id, text: 'hi', requestId: randomUUID(), extra: 1 })).status, 400);
  const gone = await post({ kind: 'member', id: 'nobody', text: 'hi', requestId: randomUUID() });
  assert.equal(gone.status, 422); assert.match(gone.error, /no longer in this Squad/);
  // A web page cannot post a share: the bridge's same-origin guard.
  const page = await post({ kind: 'member', id: member.id, text: 'from a page', requestId: randomUUID() }, { origin: 'https://evil.example' });
  assert.equal(page.status, 403);
  console.log(`Mac share route ok (targets listed in ${listMs} ms cold, ${warmMs} ms warm; member send, retry receipt, group send, refusals, origin guard).`);
} finally {
  await bridge.close();
}

// A conversation draft that the bridge doesn't have is never dropped from disk
// by a full window cache (ADR-0309). Two "windows" are two storages over one
// disk, as two windows of one browser profile are; closing a window is
// throwing its storage (its memory) away. Every case runs even when an earlier
// one fails.
import assert from 'node:assert/strict';
import * as owned from '../src/lib/owned-storage.js';

const { activateOwnedStorage, createOwnedStorage, physicalStorageKey } = owned;
const drafts = await import('../src/lib/conversation-drafts.js').catch(() => ({})); // absent before ADR-0309
const MESSAGES = 'autohandSquad.v1.messages', RECOVERY = 'autohandSquad.v1.browserDraftRecovery', REVISION = 'autohandSquad.v1.browserRevision', AGENTS = 'autohandSquad.v1.agents', CHANNELS = 'autohandSquad.v1.channelMessages';
const LIMIT = 100_000;
let failed = 0, passed = 0;
const check = async (name, run) => {
  try { await run(); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 3).join('\n     ').slice(0, 300)}`); }
};
function disk(limit = LIMIT) {
  const values = new Map();
  const size = map => [...map].reduce((sum, [name, text]) => sum + name.length + text.length, 0);
  return {
    values,
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    removeItem: key => { values.delete(key); },
    setItem(key, value) {
      const next = new Map(values); next.set(key, value);
      if (size(next) > limit) throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError', code: 22 });
      values.set(key, value);
    },
  };
}
activateOwnedStorage({ storageKey: 'fixture-owner', generation: 'g1', state: 'ready', actor: { id: 'a' }, owner: { id: 'o' } });
const at = (backing, key) => backing.values.get(physicalStorageKey(key)) ?? null;
const window = backing => createOwnedStorage(() => backing);
const chat = (label, length) => JSON.stringify({ eva: [{ id: label, body: label.repeat(Math.ceil(length / label.length)).slice(0, length) }] });
const unsaved = (storage, id = 'window-b') => drafts.markUnsaved?.(storage, id);

await check('a preserved draft stays on disk when another write needs room', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(RECOVERY, chat('kept draft ', 40_000));
  storage.setItem(AGENTS, 'r'.repeat(80_000)); // does not fit beside it
  assert.equal(at(backing, RECOVERY), chat('kept draft ', 40_000), 'the only copy of the draft left the disk');
  assert.equal(window(backing).getItem(RECOVERY), chat('kept draft ', 40_000), 'the next launch still finds it');
});
await check('a preserved draft that can’t be rewritten keeps the copy it had', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(RECOVERY, chat('older draft ', 30_000));
  storage.setItem(RECOVERY, chat('newer draft ', 200_000));
  assert.equal(at(backing, RECOVERY), chat('older draft ', 30_000), 'the disk copy was deleted');
  assert.equal(storage.getItem(RECOVERY), chat('newer draft ', 200_000), 'this window offers the newer one');
});
await check('one window: a failed save keeps the conversation on disk when the roster needs room', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(MESSAGES, chat('unsaved words ', 60_000));
  unsaved(storage, 'window-a');
  storage.setItem(AGENTS, 'r'.repeat(70_000));
  assert.equal(at(backing, MESSAGES), chat('unsaved words ', 60_000), 'quitting now loses it');
  assert.equal(storage.getItem(AGENTS), 'r'.repeat(70_000), 'the roster is still readable here');
});
await check('two windows: A hitting the quota never drops the draft B could not save', () => {
  const backing = disk(), a = window(backing), b = window(backing);
  b.setItem(MESSAGES, chat('B could not save this ', 60_000));
  unsaved(b);
  a.setItem(AGENTS, 'r'.repeat(70_000));
  assert.equal(at(backing, MESSAGES), chat('B could not save this ', 60_000), 'A dropped B’s draft');
});
await check('a conversation too big to write again leaves the last one that fitted', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(MESSAGES, chat('unsaved words ', 60_000));
  unsaved(storage, 'window-a');
  storage.setItem(MESSAGES, chat('unsaved words and more ', 150_000));
  assert.equal(at(backing, MESSAGES), chat('unsaved words ', 60_000));
  assert.equal(storage.getItem(MESSAGES), chat('unsaved words and more ', 150_000));
});
await check('with every save working, history still gives way and Squad still opens (ADR-0286)', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(MESSAGES, chat('saved words ', 60_000));
  storage.setItem(AGENTS, 'r'.repeat(70_000));
  assert.equal(at(backing, AGENTS), 'r'.repeat(70_000));
  assert.equal(at(backing, MESSAGES), null);
  assert.equal(storage.getItem(MESSAGES), chat('saved words ', 60_000));
});
await check('the flag reaches disk on a full cache, making room with other history only', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(CHANNELS, 'c'.repeat(35_000));
  storage.setItem(MESSAGES, chat('unsaved words ', 64_700));
  unsaved(storage, 'window-a');
  assert.equal(drafts.anyUnsaved?.(window(backing)), true, 'another window sees it');
  assert.equal(at(backing, MESSAGES), chat('unsaved words ', 64_700));
});
await check('the window knows whether its draft is on disk or only here', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(MESSAGES, chat('unsaved words ', 60_000));
  assert.equal(drafts.draftOnDisk?.(storage), true);
  unsaved(storage, 'window-a');
  storage.setItem(MESSAGES, chat('unsaved words and more ', 150_000));
  assert.equal(drafts.draftOnDisk?.(storage), false);
  const said = drafts.saveFailedSentence?.('Saved conversations changed in another window. Reopen this Squad before saving a backup; your local draft is kept.', false);
  assert.match(String(said), /only in this window/);
  assert.doesNotMatch(String(said), /draft is kept|Reopen this Squad/);
  assert.match(String(drafts.saveFailedSentence?.('Saved conversations changed in another window; your local draft is kept.', true)), /your local draft is kept/);
});

await check('making room later never swaps the newer conversation for the older disk copy', () => {
  const backing = disk(), storage = window(backing);
  storage.setItem(MESSAGES, chat('older words ', 60_000));
  unsaved(storage, 'window-a');
  storage.setItem(MESSAGES, chat('newer words ', 150_000));
  for (const key of [...backing.values.keys()]) if (key.includes('unsavedConversations')) backing.values.delete(key); // another window's launch cleared it
  storage.setItem(AGENTS, 'r'.repeat(70_000));
  assert.equal(storage.getItem(MESSAGES), chat('newer words ', 150_000));
});

// --- The next launch ---------------------------------------------------------------
const boot = async (storage, { messages = {}, revision = 5, saves = [] } = {}) => {
  assert.equal(typeof drafts.reconcileConversations, 'function', 'the next launch has no rule for a kept draft');
  return drafts.reconcileConversations(storage, { browser: { messagesByAgent: messages, revision }, memberIds: ['eva'], save: async body => { saves.push(body); return { revision: revision + 1 }; } });
};
const canonical = JSON.parse(chat('what the bridge has ', 2_000));
await check('launch: a reload that beat the debounced save still saves it', async () => {
  const backing = disk(), storage = window(backing), saves = [];
  storage.setItem(MESSAGES, chat('typed just now ', 3_000)); storage.setItem(REVISION, '5');
  await boot(storage, { messages: canonical, saves });
  assert.equal(saves.length, 1);
  assert.equal(at(backing, MESSAGES), null, 'a saved chat has no disk cache');
  const kept = saves[0].messagesByAgent.eva.map(message => message.id);
  assert.deepEqual(kept, ['what the bridge has ', 'typed just now '], 'added to what the bridge has (ADR-0310)');
});
await check('launch: the disk copy of a window that knew less never removes what the bridge has', async () => {
  const backing = disk(), storage = window(backing), saves = [];
  const onBridge = { eva: [{ id: '1', body: 'one', updatedAt: '2026-12-01T00:00:02.000Z' }, { id: '2', body: 'two' }] };
  storage.setItem(MESSAGES, JSON.stringify({ eva: [{ id: '1', body: 'one, older', updatedAt: '2026-12-01T00:00:01.000Z' }] })); storage.setItem(REVISION, '5');
  await boot(storage, { messages: onBridge, saves });
  assert.equal(saves.length, 0, 'an older copy was saved over the bridge’s');
  assert.equal(at(backing, MESSAGES), null);
});
await check('launch: after a failed save the kept draft is preserved, never sent over newer conversations', async () => {
  const backing = disk(), dead = window(backing), saves = [];
  dead.setItem(MESSAGES, chat('the dead window’s draft ', 3_000)); dead.setItem(REVISION, '5');
  unsaved(dead, 'window-that-died');
  const next = window(backing); // the other window kept saving: same revision on disk, newer conversations there
  await boot(next, { messages: canonical, saves });
  assert.equal(saves.length, 0, 'an old draft was sent over what the bridge has');
  assert.equal(at(backing, RECOVERY), chat('the dead window’s draft ', 3_000));
  assert.equal(at(backing, MESSAGES), null);
  assert.equal(drafts.anyUnsaved(next), false, 'the dead window’s flag is cleared once its draft is safe');
});
await check('launch: preserving a draft nearly as big as the cache still works', async () => {
  const backing = disk(), dead = window(backing);
  dead.setItem(MESSAGES, chat('big draft ', 90_000)); dead.setItem(REVISION, '5');
  unsaved(dead, 'window-that-died');
  await boot(window(backing), { messages: JSON.parse(chat('big canonical ', 60_000)) });
  assert.equal(at(backing, RECOVERY), chat('big draft ', 90_000), 'the draft is on disk');
  assert.equal(window(backing).getItem(RECOVERY), chat('big draft ', 90_000));
});
await check('launch: a draft that can’t be preserved stays where it is, and the flag with it', async () => {
  const backing = disk(), dead = window(backing);
  dead.setItem(MESSAGES, chat('huge draft ', 90_000)); dead.setItem(REVISION, '5');
  unsaved(dead, 'window-that-died');
  backing.values.set('device.other', 'x'.repeat(LIMIT - [...backing.values].reduce((sum, [k, v]) => sum + k.length + v.length, 0) - 'device.other'.length)); // not one byte left, and nothing of Squad’s to move
  const next = window(backing);
  const loaded = await boot(next, { messages: canonical });
  assert.equal(at(backing, MESSAGES), chat('huge draft ', 90_000), 'the only copy was overwritten');
  assert.deepEqual(loaded.messagesByAgent, canonical, 'this window opens the bridge copy without touching the only draft');
  next.setItem(MESSAGES, chat('new words ', 500));
  assert.equal(at(backing, MESSAGES), chat('huge draft ', 90_000), 'the next message overwrote it');
  assert.equal(drafts.anyUnsaved(next), true);
});
await check('launch: a flag with nothing to keep is cleared', async () => {
  const backing = disk(), dead = window(backing);
  dead.setItem(MESSAGES, JSON.stringify(canonical)); dead.setItem(REVISION, '5');
  unsaved(dead, 'window-that-died');
  await boot(window(backing), { messages: canonical });
  assert.equal(drafts.anyUnsaved(window(backing)), false);
  assert.equal(at(backing, RECOVERY), null);
});
await check('a window still running after another’s launch puts its flag back', async () => {
  const backing = disk(), live = window(backing);
  live.setItem(MESSAGES, chat('still running ', 3_000)); live.setItem(REVISION, '5');
  unsaved(live, 'window-live');
  await boot(window(backing), { messages: canonical });
  drafts.reassertUnsaved(live, 'window-live', { key: physicalStorageKey(drafts.unsavedKey('window-live')), newValue: null });
  assert.equal(drafts.anyUnsaved(window(backing)), true);
});
console.log(`${failed ? 'FAIL' : 'PASS'} draft safety: ${passed} passed, ${failed} failed.`);
if (failed) process.exit(1);

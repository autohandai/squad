// One window saves the conversations; the others hand theirs over (ADR-0310).
// Windows here are the real saver and election over a fake lock manager,
// BroadcastChannel and disk; the bridge is the real owned data route on a
// temporary folder, so every 409 is a real one. Node only.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOwnedDataService } from '../server/ownership/data-service.mjs';

const saver = await import('../src/lib/conversation-saver.js').catch(() => null); // absent before ADR-0310
let failed = 0, passed = 0;
const check = async (name, run) => {
  try { await Promise.race([run(), new Promise((_, reject) => setTimeout(() => reject(Error('took longer than 8 s')), 8000))]); passed += 1; console.log(`ok   ${name}`); }
  catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).split('\n').slice(0, 4).join('\n     ').slice(0, 340)}`); }
};
const pause = ms => new Promise(done => setTimeout(done, ms));
const until = async (fn, label) => { const end = Date.now() + 4000; while (Date.now() < end) { if (await fn()) return; await pause(5); } throw Error(`${label} never happened`); };

const root = await realpath(await mkdtemp(join(tmpdir(), 'squad-one-saver-')));
let bridges = 0;
async function bridge(messages = { eva: [] }) {
  const dataRoot = join(root, `state-${bridges += 1}`);
  await mkdir(dataRoot, { mode: 0o700 });
  const put = (name, value) => writeFile(join(dataRoot, name), JSON.stringify(value), { mode: 0o600 });
  await put('channels.json', { version: 1, channels: [], threads: [], messages: [], agentChannelAccess: { eva: { agent: { id: 'eva', name: 'Eva' }, removed: false }, noah: { agent: { id: 'noah', name: 'Noah' }, removed: false } } });
  await put('browser-state.json', { version: 1, revision: 1, messagesByAgent: messages });
  const service = createOwnedDataService({ context: { dataRoot, appRoot: root, workspaceRoot: root, serviceRoot: root, state: 'ready', canRead: true, canWrite: true, actor: { issuer: 'https://identity.example.test', id: 'a' }, generation: 'g', owner: { kind: 'user', issuer: 'https://identity.example.test', id: 'a' }, datasetId: 'd' }, assertCurrent() {}, readBody: async req => req.body, json: (res, status, value) => { res.status = status; res.value = value; } });
  const call = async (method, body) => {
    const res = {};
    try { await service.handle({ method, body }, res, new URL('http://local/api/owned/browser-state')); }
    catch (error) { stats.refused += 1; throw Object.assign(Error(error.message), { status: error.status || 400, code: error.code }); }
    return res.value.data;
  };
  const stats = { refused: 0, saves: 0 };
  return { stats, read: () => call('GET'), save: async body => { stats.saves += 1; return call('PUT', structuredClone(body)); } };
}

/** navigator.locks for several windows of one profile, with queueing, steal and abort. */
function lockManager() {
  const queue = new Map();
  const list = name => { if (!queue.has(name)) queue.set(name, []); return queue.get(name); };
  const run = async (name, entry) => { try { entry.resolve(await entry.callback({ name })); } catch (error) { entry.reject(error); } finally { const all = list(name), index = all.indexOf(entry); if (index >= 0) { all.splice(index, 1); if (index === 0 && all[0]) void run(name, all[0]); } } };
  return {
    forWindow() {
      const mine = new Set();
      return {
        request(name, options, callback) {
          if (typeof options === 'function') { callback = options; options = {}; }
          return new Promise((resolve, reject) => {
            const entry = { callback, resolve, reject }, all = list(name);
            mine.add([name, entry]);
            options.signal?.addEventListener('abort', () => { const index = list(name).indexOf(entry); if (index > 0) { list(name).splice(index, 1); reject(Object.assign(Error('aborted'), { name: 'AbortError' })); } });
            if (options.steal) { const held = all.shift(); all.unshift(entry); if (held) held.reject(Object.assign(Error('stolen'), { name: 'AbortError' })); void run(name, entry); }
            else { all.push(entry); if (all.length === 1) void run(name, entry); }
          });
        },
        /** The browser releases everything a closed window held. */
        close() { for (const [name, entry] of mine) { const all = list(name), index = all.indexOf(entry); if (index >= 0) { all.splice(index, 1); if (index === 0 && all[0]) void run(name, all[0]); } } },
      };
    },
  };
}
/** BroadcastChannel; a sleeping window's messages wait until it wakes. */
function hub() {
  const ports = new Set();
  return () => {
    const port = { onmessage: null, asleep: false, held: [], postMessage(data) { if (port.asleep) return; const copy = structuredClone(data); for (const other of ports) if (other !== port) setTimeout(() => (other.asleep ? other.held.push(copy) : other.onmessage?.({ data: copy })), 1); }, close() { ports.delete(port); }, wake() { port.asleep = false; for (const data of port.held.splice(0)) port.onmessage?.({ data }); } };
    ports.add(port); return port;
  };
}
function sharedDisk() { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => void values.set(key, String(value)), removeItem: key => void values.delete(key) }; }

/** A profile: what windows of one browser share. */
function profile({ locks = true } = {}) { return { locks: locks ? lockManager() : null, channel: hub(), disk: sharedDisk() }; }
let windows = 0;
async function openWindow(shared, server, { share = true, hidden = false, name = `w${windows += 1}` } = {}) {
  assert.ok(saver, 'there is no one-saver rule: every window saves the whole history itself');
  const start = await server.read();
  const locks = shared.locks?.forWindow();
  const channel = shared.channel();
  const win = { name, state: structuredClone(start.messagesByAgent), closed: false, hidden };
  const election = saver.createElection({ id: name, locks, storage: shared.disk, name: 'saver', lease: { term: 120, beat: 30 }, hidden: () => win.hidden });
  win.saver = saver.createConversationSaver({
    id: name, election, channel: share ? channel : null, ackMs: 120, read: server.read, save: async body => { while (win.asleep) await pause(5); return server.save(body); },
    state: () => win.state, merge: update => { win.state = update(win.state); }, members: () => new Set(['eva', 'noah']), onFailed: error => { win.failure = error; }, base: win.state, revision: start.revision || 0,
  });
  Object.assign(win, {
    election,
    say: (text, member = 'eva', id = `${name}-${text}`) => { win.state = { ...win.state, [member]: [...(win.state[member] || []), { id, role: 'user', body: text, startedAt: new Date().toISOString() }] }; },
    drop: (id, member = 'eva') => { win.state = { ...win.state, [member]: win.state[member].filter(message => message.id !== id) }; },
    edit: (id, patch, member = 'eva') => { win.state = { ...win.state, [member]: win.state[member].map(message => (message.id === id ? { ...message, ...patch } : message)) }; },
    flush: () => win.saver.flush(),
    close: () => { win.closed = true; win.saver.close(); locks?.close(); channel.close(); },
    sleep: () => { win.asleep = true; channel.asleep = true; election.suspend?.(true); },
    wake: () => { win.asleep = false; election.suspend?.(false); channel.wake(); },
  });
  election.start();
  return win;
}
const bodies = async (server, member = 'eva') => ((await server.read()).messagesByAgent[member] || []).map(message => message.body);
const leader = async (...all) => { let found; await until(() => { found = all.filter(win => !win.closed && win.election.isLeader()); return found.length === 1; }, 'one elected window'); return found[0]; };

await check('today, for the record: two windows saving from one revision get a real 409', async () => {
  const server = await bridge(), { revision } = await server.read();
  await server.save({ baseRevision: revision, messagesByAgent: { eva: [{ id: 'a' }] } });
  await assert.rejects(server.save({ baseRevision: revision, messagesByAgent: { eva: [{ id: 'b' }] } }), error => error.status === 409 && error.code === 'browser_revision_conflict');
});
for (const locks of [true, false]) {
  const how = locks ? 'Web Locks' : 'no Web Locks';
  await check(`${how}: both loading at once elect one, and both windows’ messages are saved without a 409`, async () => {
    const server = await bridge(), shared = profile({ locks });
    const [a, b] = await Promise.all([openWindow(shared, server), openWindow(shared, server)]);
    a.say('from A'); b.say('from B');
    await Promise.all([a.flush(), b.flush()]);
    assert.deepEqual((await bodies(server)).sort(), ['from A', 'from B']);
    assert.equal(server.stats.refused, 0);
    await leader(a, b);
    a.close(); b.close();
  });
  await check(`${how}: the same message shared to both windows is saved once, and neither stops saving`, async () => {
    const server = await bridge(), shared = profile({ locks });
    const a = await openWindow(shared, server), b = await openWindow(shared, server);
    for (let n = 0; n < 4; n += 1) { a.say(`shared ${n}`, 'eva', `m${n}`); b.say(`shared ${n}`, 'eva', `m${n}`); await Promise.all([a.flush(), b.flush()]); }
    assert.deepEqual(await bodies(server), ['shared 0', 'shared 1', 'shared 2', 'shared 3']);
    assert.equal(server.stats.refused, 0);
    a.close(); b.close();
  });
  await check(`${how}: the elected window closes; the other takes over with everything`, async () => {
    const server = await bridge(), shared = profile({ locks });
    const a = await openWindow(shared, server); await leader(a);
    const b = await openWindow(shared, server);
    a.say('before closing'); await a.flush(); a.close();
    b.say('after it closed'); await b.flush();
    assert.deepEqual(await bodies(server), ['before closing', 'after it closed'], 'the new saver dropped what it never saw');
    assert.equal(b.state.eva.length, 2, 'and the window shows it');
    b.close();
  });
  await check(`${how}: the elected window sleeps; the other saves, and the sleeper’s late words are handed over`, async () => {
    const server = await bridge(), shared = profile({ locks });
    const a = await openWindow(shared, server); await leader(a);
    const b = await openWindow(shared, server);
    a.say('A, before sleeping'); await a.flush();
    a.say('A, not saved yet'); a.sleep(); const late = a.flush();
    b.say('B, while A slept'); await b.flush();
    assert.ok((await bodies(server)).includes('B, while A slept'));
    a.wake(); await late;
    assert.deepEqual((await bodies(server)).sort(), ['A, before sleeping', 'A, not saved yet', 'B, while A slept']);
    a.close(); b.close();
  });
  await check(`${how}: the window that was waiting on a closed saver still gets its words saved`, async () => {
    const server = await bridge(), shared = profile({ locks });
    const a = await openWindow(shared, server); await leader(a);
    const b = await openWindow(shared, server);
    b.say('handed over'); const flushing = b.flush(); a.close(); await flushing;
    assert.ok((await bodies(server)).includes('handed over'));
    b.close();
  });
}
await check('Quick Chat hidden: the visible window saves', async () => {
  const server = await bridge(), shared = profile();
  const quick = await openWindow(shared, server, { name: 'quick' }); await leader(quick);
  const main = await openWindow(shared, server, { name: 'main' });
  quick.hidden = true; quick.election.visibilityChanged();
  await until(() => main.election.isLeader() && !quick.election.isLeader(), 'the visible window being elected');
  quick.say('typed, then hidden'); await quick.flush();
  assert.deepEqual(await bodies(server), ['typed, then hidden']);
  quick.close(); main.close();
});
await check('Quick Chat hidden and alone (main closed): it saves', async () => {
  const server = await bridge(), shared = profile();
  const quick = await openWindow(shared, server, { name: 'quick' });
  quick.hidden = true; quick.election.visibilityChanged();
  quick.say('only me'); await quick.flush();
  assert.deepEqual(await bodies(server), ['only me']);
  quick.close();
});
await check('Quick Chat closed: main goes on', async () => {
  const server = await bridge(), shared = profile();
  const main = await openWindow(shared, server, { name: 'main' }); await leader(main);
  const quick = await openWindow(shared, server, { name: 'quick' });
  quick.say('quick words'); await quick.flush(); quick.close();
  main.say('main words'); await main.flush();
  assert.deepEqual(await bodies(server), ['quick words', 'main words']);
  main.close();
});
await check('a handed-over edit and a deletion reach the bridge', async () => {
  const server = await bridge({ eva: [{ id: '1', body: 'one', role: 'user' }, { id: '2', body: 'two', role: 'user' }] }), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  b.edit('1', { body: 'one, finished', updatedAt: new Date().toISOString() }); b.drop('2'); await b.flush();
  assert.deepEqual(await bodies(server), ['one, finished']);
  assert.deepEqual(a.state.eva.map(message => message.body), ['one, finished']);
  a.close(); b.close();
});
await check('a deletion never removes a message the saver changed since', async () => {
  const server = await bridge({ eva: [{ id: '1', body: 'one', role: 'user' }] }), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  a.edit('1', { body: 'one, changed here', updatedAt: new Date().toISOString() });
  b.drop('1'); await b.flush();
  assert.deepEqual(await bodies(server), ['one, changed here']);
  a.close(); b.close();
});
await check('a finished reply never goes back to loading', async () => {
  const server = await bridge({ eva: [{ id: 'r', body: '', role: 'agent', status: 'loading' }] }), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  a.edit('r', { body: 'Done.', status: 'complete', updatedAt: '2026-12-01T00:00:01.000Z' });
  b.edit('r', { body: 'Do', status: 'loading', updatedAt: '2026-12-01T00:00:02.000Z' }); await b.flush();
  assert.deepEqual(await bodies(server), ['Done.']);
  a.close(); b.close();
});
await check('messages without an id are handed over too', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  a.say('from A'); await a.flush();
  b.state = { ...b.state, eva: [...b.state.eva, { role: 'user', body: 'no id' }] }; await b.flush();
  assert.deepEqual((await bodies(server)).sort(), ['from A', 'no id']);
  a.close(); b.close();
});
await check('a save the bridge refuses tells the window that handed it over too', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server, { name: 'a' }); await leader(a);
  const b = await openWindow(shared, server);
  const real = server.save; server.save = async () => { throw Object.assign(Error('Body too large.'), { status: 413 }); };
  b.say('too much'); await assert.rejects(b.flush(), /Body too large/);
  server.save = real; a.close(); b.close();
});
await check('a window that isn’t the same profile (another browser, another origin) is caught up with when it starts saving; a later conflict is today’s 409, and nothing is overwritten', async () => {
  const server = await bridge();
  const a = await openWindow(profile(), server), b = await openWindow(profile(), server);
  await leader(a); await leader(b);
  a.say('desktop'); await a.flush();
  b.say('browser'); await b.flush();
  assert.deepEqual(await bodies(server), ['desktop', 'browser']);
  a.say('desktop again'); await assert.rejects(a.flush(), error => error.status === 409 && /another window/.test(error.message));
  assert.deepEqual(await bodies(server), ['desktop', 'browser'], 'nothing was overwritten');
  assert.deepEqual(a.state.eva.map(message => message.body), ['desktop', 'desktop again'], 'its own words stay in the window');
  a.close(); b.close();
});
await check('no BroadcastChannel: a window never waits on the other for long', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server, { share: false }); await leader(a);
  const b = await openWindow(shared, server, { share: false });
  a.say('from A'); await a.flush(); b.say('from B'); await b.flush();
  assert.deepEqual((await bodies(server)).sort(), ['from A', 'from B']);
  a.close(); b.close();
});
await check('the slept window’s save lands just as the new one takes over: nobody stops saving', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  a.say('first'); await a.flush();
  const read = server.read; let race = false;
  const b2 = await openWindow(shared, { ...server, read: async () => { const now = await read(); if (race) { race = false; await server.save({ baseRevision: now.revision, messagesByAgent: { eva: [...now.messagesByAgent.eva, { id: 'late', role: 'user', body: 'landed between' }] } }); } return now; } });
  a.close(); race = true;
  b2.say('B, taking over'); await b2.flush();
  const all = await bodies(server);
  for (const text of ['first', 'landed between', 'B, taking over']) assert.ok(all.includes(text), `${text} is missing from ${all}`);
  b2.close();
});
await check('a saver stopped by an outside conflict steps aside: the other window goes on saving', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  a.say('A, first'); await a.flush();
  const now = await server.read(); await server.save({ baseRevision: now.revision, messagesByAgent: { eva: [...now.messagesByAgent.eva, { id: 'out', role: 'user', body: 'from outside' }] } });
  a.say('A, conflicting'); await assert.rejects(a.flush(), error => error.status === 409);
  b.say('B goes on'); await b.flush();
  const all = await bodies(server);
  for (const text of ['A, first', 'from outside', 'B goes on']) assert.ok(all.includes(text), `${text} missing from ${all}`);
  b.say('and again'); await b.flush();
  assert.ok((await bodies(server)).includes('and again'));
  a.close(); b.close();
});
await check('a saver that fails while saving for another is told, and steps aside', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  a.say('A, first'); await a.flush();
  const now = await server.read(); await server.save({ baseRevision: now.revision, messagesByAgent: { eva: [...now.messagesByAgent.eva, { id: 'out', role: 'user', body: 'from outside' }] } });
  a.say('A, unsaved');
  b.say('B, handed over'); await b.flush();
  assert.equal(a.failure?.status, 409, 'A was not told its words are unsaved');
  for (const text of ['from outside', 'B, handed over']) assert.ok((await bodies(server)).includes(text), `${text} missing`);
  a.close(); b.close();
});
await check('a saver that is only slow is not replaced', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  const save = server.save; server.save = async body => { await pause(300); return save(body); };
  b.say('slow'); await b.flush();
  assert.equal(a.election.isLeader(), true, 'it was taken for dead');
  assert.deepEqual(await bodies(server), ['slow']);
  a.close(); b.close();
});
await check('a conversation put away in the saving window doesn’t come back', async () => {
  const server = await bridge({ eva: [{ id: '1', body: 'old', role: 'user', startedAt: '2026-12-01T00:00:00.000Z' }] }), shared = profile();
  const { SHARED_CONVERSATION_STATE } = await import('../src/lib/shared-conversations.js');
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  a.state = { eva: [], [SHARED_CONVERSATION_STATE]: { cutoffs: { eva: Date.parse('2026-12-01T01:00:00.000Z') }, clocks: {} } }; await a.flush();
  b.edit('1', { body: 'old, touched', updatedAt: '2026-12-01T00:30:00.000Z' }); await b.flush();
  assert.deepEqual(await bodies(server), []);
  a.close(); b.close();
});
await check('nothing changed: nothing is sent', async () => {
  const server = await bridge(), shared = profile();
  const a = await openWindow(shared, server); await leader(a);
  const b = await openWindow(shared, server);
  await b.flush();
  assert.equal(server.stats.saves, 0);
  a.close(); b.close();
});
await rm(root, { recursive: true, force: true });
console.log(`${failed ? 'FAIL' : 'PASS'} one saver: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

// Messages written on the phone while the computer is off are delivered and
// run exactly once, in order (ADR-0300, squad-mobile ADR-0031), with the
// phone's real Swift outbox and client against the real encrypted host, queue
// store and dispatcher. The turn is a fixture: no engine runs. Each phone step
// is its own process (an app killed and opened again), and the computer dies
// twice: before its first answer is saved, and before the queue has run.
//   node scripts/check-mobile-offline.mjs <squad-mobile directory>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMobileService } from '../server/mobile/service.mjs';
import { createMobileHTTP } from '../server/mobile/http.mjs';
import { pairingURL } from '../server/mobile/protocol.mjs';
import { QueueDispatcher } from '../server/queues/dispatcher.mjs';
import { QueueStore } from '../server/queues/store.mjs';

if (!process.argv[2]) throw Error('Pass the Squad Mobile project directory.');
const mobile = resolve(process.argv[2]), directory = await mkdtemp(join(tmpdir(), 'squad-mobile-offline-'));
const phone = join(directory, 'phone'), offerFile = join(directory, 'offer.txt');
await mkdir(phone);
const ran = [];
let host, port = 0, approval;
const swift = (...args) => new Promise((done, fail) => {
  const child = spawn('swift', ['run', '--skip-build', '--package-path', mobile, 'SquadMobileProbe', '--outbox', ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', data => { out += data; });
  child.once('exit', code => code === 0 ? done(out) : fail(Error(`phone ${args[0]} exited ${code}`)));
});
/** One life of the computer: everything it knows comes from disk. */
async function start({ dieAfterAccept = false, runs = true } = {}) {
  const queue = new QueueStore({ squadStateDir: directory });
  await queue.ready;
  const dispatcher = new QueueDispatcher({ store: queue, isMemberBusy: async () => false, executeTurn: async ({ prompt }) => { ran.push(prompt); return { reply: 'done' }; } });
  let dead = false;
  const service = await createMobileService({ directory, computerName: 'Offline Mac', assertCurrent: async () => {}, execute: async (command, parameters, { deviceID, requestID }) => {
    const item = await queue.enqueue({ agentId: parameters.memberID, text: parameters.text, workspace: '/fixture', typedBy: 'person', clientRequestId: `mobile_${deviceID}_${requestID}` });
    if (dieAfterAccept) { dead = true; await new Promise(() => {}); }
    if (runs) dispatcher.schedule();
    return { messageID: item.id, status: item.status };
  } });
  const server = createMobileHTTP(service);
  await new Promise(done => server.listen(port, '127.0.0.1', done));
  port = server.address().port;
  if (runs) dispatcher.schedule();
  return { service, queue, dispatcher, get dead() { return dead; }, stop: async () => { dispatcher.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); } };
}
const settled = async () => { const until = Date.now() + 5000; while (Date.now() < until && host.queue.itemsFor('eva').some(item => ['queued', 'running'].includes(item.status))) await new Promise(done => setTimeout(done, 50)); };
try {
  await new Promise((done, fail) => spawn('swift', ['build', '--package-path', mobile, '--product', 'SquadMobileProbe'], { stdio: 'inherit' }).once('exit', code => code === 0 ? done() : fail(Error('the Swift probe did not build'))));
  host = await start();
  const offer = await host.service.createOffer(`http://127.0.0.1:${port}`);
  await writeFile(offerFile, pairingURL(offer), { mode: 0o600 });
  approval = setInterval(async () => {
    const code = await readFile(`${offerFile}.approve`, 'utf8').catch(() => '');
    if (code && host.service.status().pending) await host.service.approve(offer.pairingID, code).catch(() => {});
  }, 50);
  await swift('pair', offerFile, phone);
  clearInterval(approval);
  await host.stop();

  // The computer is off. Three messages, then the app is gone.
  await swift('write', phone, 'one', 'two', 'three');
  assert.match(await swift('drain', phone), /WAITING 3/, 'nothing leaves while nothing answers');

  // It takes the first message and dies before saying so.
  host = await start({ dieAfterAccept: true, runs: false });
  const cut = setInterval(() => { if (host.dead) { clearInterval(cut); void host.stop(); } }, 20);
  assert.match(await swift('drain', phone), /WAITING 3/, 'a lost answer keeps the message on the phone');
  clearInterval(cut);
  await host.stop().catch(() => {});

  // Back, it accepts everything, and dies again before running any of it.
  host = await start({ runs: false });
  assert.match(await swift('drain', phone), /WAITING 0/, 'the same message is answered from its first attempt and the rest follow');
  assert.deepEqual(host.queue.itemsFor('eva').map(item => item.text), ['one', 'two', 'three'], 'each is in the queue once, in order');
  await host.stop();
  assert.deepEqual(ran, []);

  // Back for good: no phone, no window, no Resume.
  host = await start();
  await settled();
  assert.deepEqual(ran, ['one', 'two', 'three'], 'each ran once, in order, after the restart');
  assert.match(await swift('drain', phone), /WAITING 0/);
  await settled();
  assert.equal(ran.length, 3, 'and nothing repeats');
  console.log('PASS phone offline queue: three messages written with the computer off survive the app being killed, a computer that dies before answering and one that restarts before running them; each runs once, in order. Real Swift outbox and CryptoKit client, real encrypted host, queue and dispatcher; fixture turn.');
} finally {
  clearInterval(approval);
  await host?.stop().catch(() => {});
  await rm(directory, { recursive: true, force: true });
}

// Photos and files from the phone (ADR-0325): validation and assembly of
// chunked uploads, the packet size on the wire, and the whole path on a real
// bridge: a paired phone uploads a PNG and a PDF in sealed chunks, sends them
// to a member, and the member's engine receives the image at a path whose
// bytes hash to what the phone sent.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { sealPacket, openPacket } from '../server/mobile/protocol.mjs';
import { CHUNK_BYTES, FILE_BYTES, OPEN_UPLOADS, createUploadStore, isUTF8Text, precheck, sniff, stagedBytes, storedName } from '../server/mobile/uploads.mjs';
import { startMobileFixture } from './lib/mobile-fixture.mjs';
import { until } from './lib/reliability-browser.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const refusal = async (promise, pattern) => { await assert.rejects(promise, error => pattern.test(error.message), String(pattern)); };

// A real PNG with random pixels, so it is several chunks long and not compressible.
function png(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), randomBytes(width * 3)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

// --- Sniffing and the allowlist -------------------------------------------
assert.equal(sniff(png(2, 2), 'a.png').mime, 'image/png');
assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), 'IMG_1.HEIC').mime, 'image/jpeg', 'the bytes decide, not the name');
assert.equal(sniff(Buffer.from('GIF89a......'), 'x').kind, 'image');
assert.equal(sniff(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]), 'x').mime, 'image/webp');
assert.equal(sniff(pdf, 'report').mime, 'application/pdf');
assert.throws(() => sniff(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0'), 'IMG.HEIC'), /JPEG/, 'HEIC is refused: the phone converts it');
assert.throws(() => sniff(Buffer.from('\0\0\0\x18ftypqt  '), 'clip.mov'), /Videos/);
assert.throws(() => sniff(Buffer.from('PK\u0003\u0004rest'), 'notes.md', { isText: () => true }), /Zip/, 'a zip named .md is still a zip');
assert.throws(() => sniff(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]), 'tool'), /can’t be sent/, 'a Mach-O binary is refused');
assert.equal(sniff(Buffer.from('# Notes'), 'notes.md', { isText: () => true }).mime, 'text/markdown');
assert.equal(sniff(Buffer.from('let a = 1'), 'main.swift', { isText: () => true }).ext, 'swift');
assert.equal(isUTF8Text(Buffer.from('héllo — 👋')), true);
assert.equal(isUTF8Text(Buffer.from([0x68, 0x00, 0x69])), false, 'NUL bytes are not text');
assert.equal(isUTF8Text(Buffer.from([0xc3, 0x28])), false, 'invalid UTF-8 is not text');
assert.throws(() => precheck('archive.zip', 'application/zip'), /Zip/, 'a zip is refused before any byte travels');
assert.throws(() => precheck('clip.MOV', 'video/quicktime'), /Videos/);
assert.doesNotThrow(() => precheck('scan.pdf', 'application/pdf'));
assert.equal(storedName('IMG_0001.HEIC', { kind: 'image', ext: 'jpg' }), 'IMG_0001.jpg', 'a converted photo keeps its name with the right extension');
assert.equal(storedName('photo.jpeg', { kind: 'image', ext: 'jpg' }), 'photo.jpeg');
assert.equal(storedName('../../etc/passwd', { kind: 'text', ext: 'txt' }), 'passwd.txt', 'no folders in a stored name');
assert.equal(storedName('Makefile', { kind: 'text', ext: 'txt' }), 'Makefile.txt');

// --- Assembly ---------------------------------------------------------------
const directory = await mkdtemp(join(tmpdir(), 'squad-uploads-'));
try {
  const stored = [];
  const store = createUploadStore({ directory, store: async (bytes, name, mime) => { stored.push({ bytes, name, mime }); return { id: `att${stored.length}${'0'.repeat(12)}`, name, mime, size: bytes.length }; } });
  const phone = 'device-a', other = 'device-b';
  const image = png(300, 200), begin = { uploadID: 'u-image-0001', name: 'IMG_0001.HEIC', contentType: 'image/jpeg', size: image.length, sha256: sha(image) };
  assert.ok(image.length > 2 * CHUNK_BYTES, `the image spans several chunks (${image.length} bytes)`);
  let state = await store.begin(phone, begin);
  assert.deepEqual([state.received, state.chunkBytes], [0, CHUNK_BYTES]);
  assert.deepEqual(await store.begin(phone, begin), state, 'begin twice resumes the same upload');
  await refusal(store.begin(phone, { ...begin, sha256: sha(Buffer.from('x')) }), /different file/);
  await refusal(store.finish(phone, { uploadID: begin.uploadID }), /fully arrived/, 'finish before the last byte is refused');
  const slice = offset => ({ uploadID: begin.uploadID, offset, data: image.subarray(offset, offset + CHUNK_BYTES).toString('base64') });
  state = await store.chunk(phone, slice(0));
  assert.equal(state.received, CHUNK_BYTES);
  assert.equal((await store.chunk(phone, slice(0))).received, CHUNK_BYTES, 'a retried chunk is not written twice');
  assert.equal((await store.chunk(phone, slice(2 * CHUNK_BYTES))).received, CHUNK_BYTES, 'a chunk past the gap is ignored; the phone resumes from `received`');
  await refusal(store.chunk(other, slice(CHUNK_BYTES)), /no longer on the computer/, 'another phone cannot add to this upload');
  await refusal(store.chunk(phone, { ...slice(CHUNK_BYTES), data: 'not base64!!' }), /unreadable/);
  for (let offset = CHUNK_BYTES; offset < image.length; offset += CHUNK_BYTES) state = await store.chunk(phone, slice(offset));
  assert.equal(state.received, image.length);
  assert.equal(await stagedBytes(directory, phone, begin.uploadID), image.length);
  const finished = await store.finish(phone, { uploadID: begin.uploadID });
  assert.equal(finished.attachment.kind, 'image');
  assert.equal(finished.attachment.mime, 'image/png', 'the type comes from the bytes');
  assert.equal(finished.attachment.name, 'IMG_0001.png');
  assert.ok(stored[0].bytes.equals(image), 'the stored bytes are the phone’s bytes');
  assert.deepEqual(await store.finish(phone, { uploadID: begin.uploadID }), finished, 'finish twice answers with the same attachment');
  assert.deepEqual(await store.begin(phone, begin), finished, 'begin after finish answers with the attachment');
  assert.equal(stored.length, 1, 'retries store one copy');
  assert.equal(await stagedBytes(directory, phone, begin.uploadID), null, 'the staged part is removed once stored');
  assert.deepEqual((await store.owned(phone, [finished.attachment.id])).map(row => row.id), [finished.attachment.id]);
  await refusal(store.owned(other, [finished.attachment.id]), /no longer on the computer/, 'a message may only name its own phone’s uploads');

  // A file that changed on the way is dropped, not stored.
  const text = Buffer.from('# Plan\n\n- ship it\n'), bad = { uploadID: 'u-text-0001', name: 'plan.md', contentType: 'text/markdown', size: text.length, sha256: sha(Buffer.from('other')) };
  await store.begin(phone, bad);
  await store.chunk(phone, { uploadID: bad.uploadID, offset: 0, data: text.toString('base64') });
  await refusal(store.finish(phone, { uploadID: bad.uploadID }), /changed on the way/);
  await refusal(store.finish(phone, { uploadID: bad.uploadID }), /no longer on the computer/);
  // Too large for what it announced.
  await store.begin(phone, { ...bad, uploadID: 'u-text-0002', sha256: sha(text), size: 4 });
  await refusal(store.chunk(phone, { uploadID: 'u-text-0002', offset: 0, data: text.toString('base64') }), /larger than it said/);
  // A zip is refused at begin, a binary at finish.
  await refusal(store.begin(phone, { ...bad, uploadID: 'u-zip-00001', name: 'a.zip', contentType: 'application/zip' }), /Zip/);
  const binary = randomBytes(1000); binary[0] = 0xcf; binary[1] = 0;
  await store.begin(phone, { uploadID: 'u-bin-00001', name: 'notes.txt', contentType: 'text/plain', size: binary.length, sha256: sha(binary) });
  await store.chunk(phone, { uploadID: 'u-bin-00001', offset: 0, data: binary.toString('base64') });
  await refusal(store.finish(phone, { uploadID: 'u-bin-00001' }), /can’t be sent/, 'bytes that are not text are refused even when named .txt');
  await assert.rejects(store.begin(phone, { ...bad, uploadID: 'u-big-00002', size: FILE_BYTES + 1 }), 'a file over 25 MB is refused at begin');
  // At most OPEN_UPLOADS unfinished uploads per phone.
  for (let index = 0; index < OPEN_UPLOADS; index++) await store.begin(other, { ...bad, uploadID: `u-open-${String(index).padStart(4, '0')}`, sha256: sha(text) });
  await refusal(store.begin(other, { ...bad, uploadID: 'u-open-toomany', sha256: sha(text) }), /already on their way/);
} finally { await rm(directory, { recursive: true, force: true }); }

// --- The packet on the wire --------------------------------------------------
// The largest chunk, sealed and wrapped for the relay, with every '/' escaped
// as Swift's JSONEncoder does by default, must fit the 128 KiB body limit of
// both the local host (http.mjs) and the relay Worker (http.ts `body`).
{
  const key = randomBytes(32), data = randomBytes(CHUNK_BYTES).toString('base64');
  const packet = sealPacket({ issuedAt: Date.now() / 1000, command: 'attachment.chunk', parameters: { uploadID: randomUUID(), offset: FILE_BYTES - CHUNK_BYTES, data } }, key,
    { kind: 'device', computerID: randomUUID(), peerID: randomUUID(), requestID: randomUUID() }, 'request');
  const relayBody = JSON.stringify({ relayToken: 'a'.repeat(64), packet }).replaceAll('/', '\\/');
  const worst = Math.ceil(relayBody.length * 1.016); // the inner JSON's escaped slashes too (~1/64 of base64)
  console.log(`largest chunk packet: ${relayBody.length} bytes (${worst} with inner escapes) of ${128 * 1024}`);
  assert.ok(worst < 128 * 1024, 'a full chunk fits one packet on the local network and the relay');
  assert.deepEqual(openPacket(packet, key, 'request').parameters.data.length, data.length);
}

// --- A real bridge ------------------------------------------------------------
const { bridge, member, counter } = await startMobileFixture();
try {
  const configured = await bridge.api('/api/mobile/config', 'PUT', { enabled: true, local: true, relay: false, tunnel: false, endpoint: '', port: 0 });
  assert.equal(configured.success, true, configured.error);
  const created = await bridge.api('/api/mobile/pair', 'POST', {});
  const offer = JSON.parse(Buffer.from(new URL(created.data.link).searchParams.get('data'), 'base64url').toString());
  const endpoint = `http://127.0.0.1:${new URL(offer.endpoint).port}/v1/mobile`;
  const deviceID = randomUUID(), key = randomBytes(32), pairKey = Buffer.from(offer.secret, 'base64');
  let largest = 0;
  async function request(command, parameters = {}, { pair = false, id = randomUUID() } = {}) {
    const secret = pair ? pairKey : key;
    const packet = sealPacket({ issuedAt: Date.now() / 1000, command, parameters }, secret,
      { kind: pair ? 'pair' : 'device', computerID: offer.computerID, peerID: pair ? offer.pairingID : deviceID, requestID: id }, 'request');
    const body = JSON.stringify(packet); largest = Math.max(largest, body.length);
    const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    assert.equal(response.ok, true, `HTTP ${response.status} for ${command} (${body.length} bytes)`);
    return openPacket(await response.json(), secret, 'response');
  }
  await request('pair.claim', { deviceID, deviceName: 'Attachments iPhone', deviceKey: key.toString('base64') }, { pair: true });
  const code = (await bridge.api('/api/mobile/status')).data.pending.code;
  assert.equal((await bridge.api('/api/mobile/approve', 'POST', { pairingID: offer.pairingID, code })).success, true);
  const snapshot = (await request('snapshot')).data;
  assert.ok(snapshot.capabilities.includes('attachments'), 'the host advertises attachments');
  assert.deepEqual(snapshot.attachmentLimits, { maxBytes: FILE_BYTES, maxFiles: 10, chunkBytes: CHUNK_BYTES, kinds: ['image', 'pdf', 'text'] });

  async function upload(name, contentType, bytes) {
    const uploadID = randomUUID();
    let state = await request('attachment.begin', { uploadID, name, contentType, size: bytes.length, sha256: sha(bytes) });
    assert.equal(state.ok, true, state.error);
    while (state.data.received < bytes.length) {
      const offset = state.data.received;
      state = await request('attachment.chunk', { uploadID, offset, data: bytes.subarray(offset, offset + CHUNK_BYTES).toString('base64') });
      assert.equal(state.ok, true, state.error);
    }
    const done = await request('attachment.finish', { uploadID });
    assert.equal(done.ok, true, done.error);
    assert.deepEqual((await request('attachment.finish', { uploadID })).data, done.data, 'finish is idempotent over the wire');
    return done.data.attachment;
  }
  const image = png(320, 240), photo = await upload('IMG_0420.HEIC', 'image/jpeg', image), report = await upload('report.pdf', 'application/pdf', pdf);
  console.log(`uploaded ${image.length} + ${pdf.length} bytes; largest packet ${largest} bytes`);
  assert.ok(largest < 128 * 1024);
  assert.equal(photo.mime, 'image/png'); assert.equal(report.mime, 'application/pdf'); assert.equal(report.kind, 'file');
  // Throughput on the local route: a 4 MB photo-sized file, chunk after chunk.
  const large = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(4 * 1024 * 1024 - 4)]);
  const started = performance.now(), big = await upload('large.jpg', 'image/jpeg', large), seconds = (performance.now() - started) / 1000;
  console.log(`4 MB upload over the local route: ${Math.ceil(large.length / CHUNK_BYTES)} chunks in ${seconds.toFixed(2)} s (${(large.length / 1048576 / seconds).toFixed(1)} MB/s)`);
  assert.equal(big.size, large.length);
  const zip = await request('attachment.begin', { uploadID: randomUUID(), name: 'site.zip', contentType: 'application/zip', size: 10, sha256: sha(Buffer.from('x')) });
  assert.equal(zip.ok, false); assert.match(zip.error, /Zip/);

  const text = `Look at these ${randomUUID().slice(0, 6)}`, messageID = randomUUID();
  const sent = await request('message', { memberID: member.id, text, attachments: [photo.id, report.id] }, { id: messageID });
  assert.equal(sent.ok, true, sent.error);
  assert.deepEqual((await request('message', { memberID: member.id, text, attachments: [photo.id, report.id] }, { id: messageID })).data, sent.data, 'a retried message is the same message');
  assert.equal((await request('message', { memberID: member.id, text: 'x', attachments: ['zzzzzzzzzzzzzzzz'] })).ok, false, 'an id this phone did not upload is refused');
  let turn;
  await until(async () => { turn = (await request('conversation', { memberID: member.id })).data.turns.find(row => row.prompt.includes(text) && row.status === 'complete'); return Boolean(turn); }, 'the member answers the message with attachments', 45000);
  assert.deepEqual(turn.attachments.map(file => [file.name, file.kind, file.size]), [[photo.name, 'image', image.length], ['report.pdf', 'file', pdf.length]], 'the conversation names what was attached');
  assert.equal(JSON.stringify(turn).includes('/attachments/'), false, 'no path on the computer reaches the phone');
  const args = (await readFile(`${counter}.args`, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).find(list => list.join(' ').includes(text));
  assert.ok(args, 'the engine ran the message');
  const imagePath = args[args.indexOf('--image') + 1];
  assert.ok(args.includes('--image') && imagePath.endsWith('.png'), `the member's engine got the image as an image: ${args.join(' ').slice(0, 400)}`);
  assert.equal(sha(await readFile(imagePath)), sha(image), 'the image the member reads is byte for byte the phone’s');
  const prompt = args.join(' ');
  const pdfPath = /"path":"([^"]+\.pdf)"/.exec(prompt)?.[1];
  assert.ok(pdfPath, 'the PDF is named at a path the member can open');
  assert.equal(sha(await readFile(pdfPath)), sha(pdf));
  console.log(`member got image ${imagePath} (sha256 ${sha(image).slice(0, 12)}…) and PDF ${pdfPath}`);

  // Only attachments: the desktop's own words for the prompt.
  const only = await request('message', { memberID: member.id, attachments: [photo.id] });
  assert.equal(only.ok, true, only.error);
  await until(async () => (await request('conversation', { memberID: member.id })).data.turns.some(row => row.prompt.startsWith('Please review the attached file')), 'an attachment-only message is sent with the desktop’s prompt');

  // A group post carries the files to every member who answers.
  const noah = { ...member, id: 'fixture-noah', name: 'Noah', role: 'Engineer' };
  assert.equal((await bridge.api(`/api/members/${noah.id}/channel-access`, 'PUT', { agent: noah, profile: '', profilePatch: {} })).success, true);
  const group = await bridge.api('/api/group-chats', 'POST', { name: 'Files crew', memberIds: [member.id, noah.id], requestId: 'files' });
  assert.equal(group.success, true, group.error);
  const posted = await request('group.message', { groupID: group.data.id, text: 'For the group', attachments: [report.id] });
  assert.equal(posted.ok, true, posted.error);
  const deliveries = posted.data.deliveries.filter(delivery => ['queued', 'running'].includes(delivery.status));
  assert.deepEqual(deliveries.map(row => row.memberID).sort(), [member.id, noah.id].sort());
  await until(async () => {
    const invocations = (await readFile(`${counter}.args`, 'utf8')).trim().split('\n').map(line => JSON.parse(line).join(' '));
    const replies = invocations.filter(prompt => prompt.includes('For the group'));
    return replies.length === 2 && replies.every(prompt => prompt.includes('report.pdf'));
  }, 'both group engine invocations receive the PDF', 45000);
  const groupMessages = (await request('group.conversation', { groupID: group.data.id })).data.messages;
  assert.deepEqual(groupMessages[0].attachments?.map(file => file.name), ['report.pdf'], 'the group shows the attachment on the post');
  console.log('check-mobile-attachments: ok');
} finally { await bridge.close(); }

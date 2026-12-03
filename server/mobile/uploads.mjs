// Photos and files from the phone (Squad ADR-0325, squad-mobile ADR-0043).
//
// A phone packet is at most 128 KiB on the wire, on the local network
// (server/mobile/http.mjs) and through the relay (services/squad-api, the
// default `body` limit), so a file travels in sealed chunks of 64 KiB:
// `attachment.begin`, `attachment.chunk` for each slice in order, then
// `attachment.finish`, which checks the size and SHA-256, sniffs the bytes,
// refuses anything outside the allowlist, and stores the file in the same
// attachment store the desktop's chat uses (`POST /api/attachments`). The
// message then names the stored id, exactly as the desktop's composer does.
//
// Every step is idempotent by the phone's upload id, so a retry after a lost
// answer resumes instead of storing a second copy, and a finish asked twice
// answers with the same attachment.

import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, rm, stat, writeFile, rename } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { z } from 'zod';
import { ATTACHMENT_ID } from '../../src/lib/attachments.js';

/** Raw bytes per chunk. 64 KiB base64 inside a sealed, base64 packet is ~117 KB. */
export const CHUNK_BYTES = 64 * 1024;
/** The desktop's own per-file limit (src/lib/attachments.js). */
export const FILE_BYTES = 25 * 1024 * 1024;
/** Files per message from the phone. The desktop allows 20; a share sheet needs fewer. */
export const FILES_PER_MESSAGE = 10;
/** Unfinished uploads one phone may hold at a time, and their bytes. */
export const OPEN_UPLOADS = 12;
export const OPEN_BYTES = 120 * 1024 * 1024;
/** An unfinished upload is dropped after this; a finished one is remembered this long. */
const STALE_MS = 24 * 3600_000;
const KEEP_DONE_MS = 14 * 24 * 3600_000;

export const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
/** Text the member can open with its file tools: prose, data and source code. */
export const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'log', 'html', 'css', 'js', 'mjs', 'cjs', 'jsx',
  'ts', 'tsx', 'swift', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cc', 'cpp', 'hpp', 'm', 'mm', 'cs', 'php', 'sh', 'zsh', 'bash', 'sql', 'graphql', 'vue', 'svelte', 'lua', 'r', 'dart', 'scala', 'ex', 'exs', 'diff', 'patch']);
export const LIMITS = { maxBytes: FILE_BYTES, maxFiles: FILES_PER_MESSAGE, chunkBytes: CHUNK_BYTES, kinds: ['image', 'pdf', 'text'] };

const uploadID = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
export const beginSchema = z.object({ uploadID, name: z.string().trim().min(1).max(180), contentType: z.string().max(120).default(''),
  size: z.number().int().min(1).max(FILE_BYTES), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const chunkSchema = z.object({ uploadID, offset: z.number().int().min(0).max(FILE_BYTES), data: z.string().min(4).max(Math.ceil(CHUNK_BYTES / 3) * 4) }).strict();
export const finishSchema = z.object({ uploadID }).strict();

const refuse = message => Object.assign(Error(message), { refused: true });
const LIMIT_LABEL = '25 MB';

/** A file name the Mac can store: no folders, no control characters. */
export function cleanName(raw) {
  const base = String(raw || '').replace(/\\/g, '/').split('/').at(-1).replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim();
  return base.slice(0, 180) || 'file';
}
const extensionOf = name => extname(name).slice(1).toLowerCase();

/**
 * What the bytes are, from their first bytes, never the phone's word for it.
 * Returns `{ kind, mime, ext }` or throws a sentence the person can act on.
 */
export function sniff(head, name, { isText = () => false } = {}) {
  const bytes = Buffer.from(head);
  const ascii = (start, text) => bytes.subarray(start, start + text.length).toString('latin1') === text;
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { kind: 'image', mime: 'image/png', ext: 'png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { kind: 'image', mime: 'image/jpeg', ext: 'jpg' };
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return { kind: 'image', mime: 'image/gif', ext: 'gif' };
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { kind: 'image', mime: 'image/webp', ext: 'webp' };
  if (ascii(0, '%PDF-')) return { kind: 'pdf', mime: 'application/pdf', ext: 'pdf' };
  if (ascii(4, 'ftyp')) {
    const brand = bytes.subarray(8, 12).toString('latin1');
    if (['heic', 'heix', 'hevc', 'mif1', 'msf1', 'avif'].includes(brand)) throw refuse('Squad takes HEIC photos as JPEG. Update Squad on your iPhone and send the photo again.');
    throw refuse('Videos can’t be sent from the phone yet. Send a photo, a PDF or a text file.');
  }
  if (ascii(0, 'PK\u0003\u0004') || ascii(0, 'PK\u0005\u0006')) throw refuse('Zip archives and Office files can’t be sent from the phone. Send a PDF, a photo or a text file.');
  if (isText()) {
    const ext = extensionOf(name);
    return { kind: 'text', mime: ext === 'md' || ext === 'markdown' ? 'text/markdown' : ext === 'json' ? 'application/json' : ext === 'csv' ? 'text/csv' : 'text/plain', ext: TEXT_EXTENSIONS.has(ext) ? ext : 'txt' };
  }
  throw refuse('This kind of file can’t be sent from the phone. Send a photo, a PDF or a text file.');
}

/** UTF-8 without NUL bytes: what the member's file tools can read as text. */
export function isUTF8Text(buffer) {
  if (buffer.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(buffer); return true; } catch { return false; }
}

/** Whether a name and type the phone announced could be allowed at all, before any byte travels. */
export function precheck(name, contentType) {
  const ext = extensionOf(name), type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (['zip', 'ipa', 'app', 'exe', 'dmg', 'pkg', 'docx', 'xlsx', 'pptx', 'key', 'pages', 'numbers'].includes(ext) || type === 'application/zip') throw refuse('Zip archives and Office files can’t be sent from the phone. Send a PDF, a photo or a text file.');
  if (type.startsWith('video/') || ['mov', 'mp4', 'm4v'].includes(ext)) throw refuse('Videos can’t be sent from the phone yet. Send a photo, a PDF or a text file.');
}

/** The stored name: what the person called it, with the extension the bytes deserve. */
export function storedName(name, sniffed) {
  const clean = cleanName(name), ext = extensionOf(clean);
  if (sniffed.kind === 'text') return TEXT_EXTENSIONS.has(ext) ? clean : `${clean}.txt`;
  const same = sniffed.ext === ext || (sniffed.ext === 'jpg' && ext === 'jpeg');
  if (same) return clean;
  const stem = ext ? clean.slice(0, -(ext.length + 1)) : clean;
  return `${stem || 'file'}.${sniffed.ext}`;
}

/**
 * Upload staging for one phone host. `store(bytes, name, mime)` keeps the
 * finished file (the bridge's attachment store) and returns its record.
 */
export function createUploadStore({ directory, store, now = Date.now }) {
  const root = join(directory, 'uploads');
  const folder = deviceID => join(root, createHash('sha256').update(String(deviceID)).digest('hex').slice(0, 32));
  const paths = (deviceID, id) => ({ meta: join(folder(deviceID), `${id}.json`), part: join(folder(deviceID), `${id}.part`) });
  const readMeta = async file => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };
  async function writeMeta(file, value) {
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await rename(temporary, file);
  }
  async function entries(deviceID) {
    const names = await readdir(folder(deviceID)).catch(() => []);
    return (await Promise.all(names.filter(name => name.endsWith('.json')).map(async name => [name, await readMeta(join(folder(deviceID), name))]))).filter(([, meta]) => meta);
  }
  /** Drops unfinished uploads older than a day and finished records older than two weeks. */
  async function prune(deviceID) {
    for (const [name, meta] of await entries(deviceID)) {
      const age = now() - Date.parse(meta.updatedAt || meta.createdAt || 0);
      if ((meta.attachment && age > KEEP_DONE_MS) || (!meta.attachment && age > STALE_MS)) {
        const id = name.slice(0, -'.json'.length);
        await rm(paths(deviceID, id).part, { force: true });
        await rm(paths(deviceID, id).meta, { force: true });
      }
    }
  }

  async function begin(deviceID, input) {
    const request = beginSchema.parse(input);
    const name = cleanName(request.name);
    precheck(name, request.contentType);
    const { meta: metaFile, part } = paths(deviceID, request.uploadID);
    const existing = await readMeta(metaFile);
    if (existing) {
      if (existing.size !== request.size || existing.sha256 !== request.sha256) throw refuse('This upload belongs to a different file. Send the file again.');
      return reply(existing);
    }
    await mkdir(folder(deviceID), { recursive: true, mode: 0o700 });
    await prune(deviceID);
    const open_ = (await entries(deviceID)).map(([, meta]) => meta).filter(meta => !meta.attachment);
    if (open_.length >= OPEN_UPLOADS) throw refuse(`${OPEN_UPLOADS} files are already on their way from this phone. Wait for them before sending more.`);
    if (open_.reduce((total, meta) => total + meta.size, 0) + request.size > OPEN_BYTES) throw refuse('Too many large files are on their way from this phone. Wait for them before sending more.');
    const meta = { uploadID: request.uploadID, name, contentType: request.contentType, size: request.size, sha256: request.sha256, received: 0, createdAt: new Date(now()).toISOString(), updatedAt: new Date(now()).toISOString() };
    await writeFile(part, Buffer.alloc(0), { mode: 0o600 });
    await writeMeta(metaFile, meta);
    return reply(meta);
  }

  async function chunk(deviceID, input) {
    const request = chunkSchema.parse(input);
    const { meta: metaFile, part } = paths(deviceID, request.uploadID);
    const meta = await readMeta(metaFile);
    if (!meta) throw refuse('This upload is no longer on the computer. Send the file again.');
    if (meta.attachment) return reply(meta);
    const data = Buffer.from(request.data, 'base64');
    if (!data.length || data.length > CHUNK_BYTES || data.toString('base64') !== request.data.replace(/\s/g, '')) throw refuse('This part of the file is unreadable. Send the file again.');
    // A retry of a part the computer already has answers with what it has.
    if (request.offset + data.length <= meta.received) return reply(meta);
    if (request.offset > meta.received) return reply(meta);
    if (request.offset + data.length > meta.size) throw refuse(`This file is larger than it said. Send it again (at most ${LIMIT_LABEL}).`);
    const handle = await open(part, 'r+');
    try { await handle.write(data, 0, data.length, request.offset); } finally { await handle.close(); }
    const next = { ...meta, received: request.offset + data.length, updatedAt: new Date(now()).toISOString() };
    await writeMeta(metaFile, next);
    return reply(next);
  }

  async function finish(deviceID, input) {
    const request = finishSchema.parse(input);
    const { meta: metaFile, part } = paths(deviceID, request.uploadID);
    const meta = await readMeta(metaFile);
    if (!meta) throw refuse('This upload is no longer on the computer. Send the file again.');
    if (meta.attachment) return reply(meta);
    if (meta.received !== meta.size) throw refuse('The file hasn’t fully arrived yet. Keep Squad open while it sends.');
    const bytes = await readFile(part);
    const discard = async message => { await rm(part, { force: true }); await rm(metaFile, { force: true }); throw refuse(message); };
    if (bytes.length !== meta.size || createHash('sha256').update(bytes).digest('hex') !== meta.sha256) return discard('The file changed on the way. Send it again.');
    let sniffed;
    try { sniffed = sniff(bytes.subarray(0, 64), meta.name, { isText: () => isUTF8Text(bytes) }); }
    catch (failure) { return discard(failure.message); }
    const name = storedName(meta.name, sniffed);
    const stored = await store(bytes, name, sniffed.mime);
    if (!ATTACHMENT_ID.test(stored?.id || '')) throw Error('The computer could not keep this file. Try again.');
    const attachment = { id: stored.id, name: stored.name || name, mime: stored.mime || sniffed.mime, kind: sniffed.kind === 'image' ? 'image' : 'file', size: bytes.length,
      ...(Number(stored.width) > 0 ? { width: Number(stored.width) } : {}), ...(Number(stored.height) > 0 ? { height: Number(stored.height) } : {}) };
    const done = { ...meta, received: meta.size, attachment, updatedAt: new Date(now()).toISOString() };
    await writeMeta(metaFile, done);
    await rm(part, { force: true });
    return reply(done);
  }

  /** The attachments this phone uploaded, by id: a message may only name its own. */
  async function owned(deviceID, ids) {
    const mine = new Map((await entries(deviceID)).map(([, meta]) => meta.attachment).filter(Boolean).map(attachment => [attachment.id, attachment]));
    return ids.map(id => {
      const found = mine.get(id);
      if (!found) throw refuse('A photo or file in this message is no longer on the computer. Attach it again.');
      return found;
    });
  }

  const reply = meta => ({ uploadID: meta.uploadID, received: meta.received, size: meta.size, chunkBytes: CHUNK_BYTES, ...(meta.attachment ? { attachment: meta.attachment } : {}) });
  return { begin, chunk, finish, owned, prune };
}

/** Whether a staged part exists, for tests. */
export async function stagedBytes(directory, deviceID, id) {
  const folder = join(directory, 'uploads', createHash('sha256').update(String(deviceID)).digest('hex').slice(0, 32));
  return stat(join(folder, `${id}.part`)).then(info => info.size).catch(() => null);
}

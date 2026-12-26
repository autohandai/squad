// Tokens for callers other than Squad's own window (ADR-0305 decision 6).
// An MCP client (Claude Desktop, Cursor, Autohand Code) gets one the person
// creates in Settings; it is shown once and kept here only as a SHA-256 hash,
// so reading this file gives a member nothing it can send.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { normalizeScope } from './mcp-scope.mjs';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';

export const INTERNAL_HEADER = 'x-squad-internal';
export const MCP_TOKEN_HEADER = 'x-squad-mcp-token';
/** Set by the broker on every request it passes to the worker; never taken from a caller. */
export const CALLER_KIND_HEADER = 'x-squad-caller-kind';
const PREFIX = { mcp: 'ahm_' };

const hash = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const same = (left, right) => left.length === right.length && timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));

export function createScopedTokens(file) {
  let cache = null, writing = Promise.resolve();
  const read = async () => (cache ||= await readPersistentJson(file, { version: 1, tokens: [] }));
  const save = next => (writing = writing.then(async () => { cache = next; await writePersistentJson(file, next); }));
  return {
    async list() {
      return (await read()).tokens.map(({ id, kind, label, createdAt, scope }) => ({ id, kind, label, createdAt, scope: normalizeScope(scope) }));
    },
    /** A new token; the clear value leaves only in this answer. */
    async mint({ kind, label, ...scope }) {
      const token = `${PREFIX[kind]}${randomBytes(32).toString('base64url')}`;
      const record = { id: randomUUID(), kind, label, hash: hash(token), scope: normalizeScope(scope), createdAt: new Date().toISOString() };
      const current = await read();
      await save({ ...current, tokens: [...current.tokens, record] });
      return { id: record.id, kind, label, createdAt: record.createdAt, scope: record.scope, token };
    },
    async revoke(id) {
      const current = await read();
      const tokens = current.tokens.filter(token => token.id !== id);
      if (tokens.length === current.tokens.length) return false;
      await save({ ...current, tokens });
      return true;
    },
    /** The token's record without its hash, or null. A token from before scopes may do what it always could. */
    async find(kind, presented) {
      if (!presented || !String(presented).startsWith(PREFIX[kind] || '\0')) return null;
      const digest = hash(presented);
      const found = (await read()).tokens.find(token => token.kind === kind && same(token.hash, digest));
      return found ? { id: found.id, label: found.label, scope: normalizeScope(found.scope) } : null;
    },
    async verify(kind, presented) { return Boolean(await this.find(kind, presented)); },
  };
}

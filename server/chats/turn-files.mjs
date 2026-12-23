// The files a chat turn changed, so rewinding the chat can put them back
// (ADR-0350).
//
// The folder is saved before a person's message and again after the reply.
// What differs is what changed during that turn, whichever engine or tool did
// it. A rewind puts back only those files, and only the ones still exactly as
// the turn left them: anything the person, a teammate or an automation has
// changed since is left alone.
//
// Folders inside a git repository are not recorded (git and Zit keep their
// history), nor are large ones, so saving never holds a message for long.
// Each member has a private repository in Squad's data that watches the
// folder from outside: nothing is written into the folder, and the person's
// git settings, hooks and filters are not used.
//
//   <stateDir>/turn-files/<memberId>/{git,turns.json}
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, opendir, readFile, readdir, readlink, realpath, rename, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { devNull, homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readPersistentJson, writePersistentJson } from '../persistent-json.mjs';

export const TURN_FILE_LIMITS = Object.freeze({ turns: 40, files: 1000, bytes: 10 * 1024 * 1024, walkMs: 300, gitMs: 1500, recheckMs: 10 * 60_000, listed: 200 });
// Rebuilt by tools, or secrets: neither saved nor changed by a rewind.
export const LEFT_ALONE = Object.freeze(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.cache', '.turbo', '.next', 'Pods', 'DerivedData', '.autohand', '.DS_Store', '.env', '.env.*']);
const leftAlone = name => LEFT_ALONE.includes(name) || name.startsWith('.env.');
const CONFIG = [`core.hooksPath=${devNull}`, `core.excludesFile=${devNull}`, 'core.fsmonitor=false', 'core.autocrlf=false', 'core.safecrlf=false', 'core.quotePath=false', 'core.compression=1', 'gc.auto=0', 'maintenance.auto=false', 'advice.addEmbeddedRepo=false'].flatMap(value => ['-c', value]);
const ABSENT = '000000 0000000000000000000000000000000000000000';
const problem = (message, status = 409) => Object.assign(new Error(message), { status });

async function insideRepository(folder) {
  for (let path = folder; ; path = dirname(path)) {
    if (await lstat(join(path, '.git')).catch(() => null)) return true;
    if (dirname(path) === path) return false;
  }
}

/** Small enough to save around every turn without anyone noticing. */
async function smallEnough(root, limits) {
  const deadline = Date.now() + limits.walkMs;
  let files = 0, bytes = 0;
  const queue = [root];
  while (queue.length) {
    const directory = queue.pop();
    for await (const entry of await opendir(directory)) {
      if (Date.now() > deadline) return false;
      if (leftAlone(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { queue.push(path); continue; }
      if (!entry.isFile()) continue;
      files += 1; bytes += (await lstat(path)).size;
      if (files > limits.files || bytes > limits.bytes) return false;
    }
  }
  return true;
}

/**
 * Pure. `turns` is what each turn changed, oldest first: Map(path → { from, to })
 * with git's "mode id". Returns the files that go back, and those changed by
 * someone else in between or since, which stay. `now(path)` is the file today.
 */
export function filesToPutBack(turns, now) {
  const files = new Map(), stay = new Set();
  for (const turn of turns) for (const [path, { from, to }] of turn) {
    const known = files.get(path);
    if (known && known.to !== from) stay.add(path);
    files.set(path, { from: known ? known.from : from, to });
  }
  const back = new Map();
  for (const [path, { from, to }] of files) {
    const today = now(path);
    if (today === from) { stay.delete(path); continue; }
    if (stay.has(path) || today !== to) stay.add(path);
    else back.set(path, { from: today, to: from });
  }
  return { back, stay: [...stay] };
}

// --- the person's folder, as it really is -------------------------------------
// git's picture leaves out ignored files, secrets and, on most Macs and on
// Windows, that Readme.md and README.md are one file. So whether a place is
// free is asked of the disk, and git never writes there.
const missing = error => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; };
const look = path => lstat(path).catch(missing);
const sameName = name => name.normalize('NFC').toLowerCase();

/** Everything in a folder, by path from `folder`; a link counts as one thing. */
async function* contents(folder, path) {
  for (const entry of await readdir(join(folder, path), { withFileTypes: true })) {
    const inner = `${path}/${entry.name}`;
    if (entry.isDirectory()) yield* contents(folder, inner); else yield inner;
  }
}

/** May a file be made at `path`, once everything `leaving` accepts has gone? */
async function placeIsFree(folder, path, leaving) {
  const parts = path.split('/');
  for (let depth = 1; depth < parts.length; depth += 1) {
    const parent = parts.slice(0, depth).join('/'), found = await look(join(folder, parent));
    if (!found) return true;
    if (!found.isDirectory()) return leaving(parent);
  }
  const found = await look(join(folder, path));
  if (!found) return true;
  if (found.isDirectory()) {
    for await (const inner of contents(folder, path)) if (!leaving(inner)) return false;
    return true;
  }
  // The same file under another spelling is fine only if it is one that goes.
  const parent = dirname(path), names = await readdir(join(folder, parent));
  const actual = names.includes(basename(path)) ? basename(path) : names.find(name => sameName(name) === sameName(basename(path)));
  return Boolean(actual) && leaving(parent === '.' ? actual : `${parent}/${actual}`);
}

/** git's "mode id" of what is on disk now, or ABSENT. */
async function onDisk(path) {
  const found = await look(path);
  if (!found) return ABSENT;
  if (!found.isFile() && !found.isSymbolicLink()) return 'other';
  const bytes = found.isFile() ? await readFile(path) : Buffer.from(await readlink(path));
  return { mode: found.isFile() ? found.mode : 0, link: !found.isFile(), id: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') };
}
const isStill = (found, entry) => typeof found === 'object' && found.id === entry.slice(7) && found.link === entry.startsWith('120000');

/** Change one file, only if it is still what `from` says. True when it was done. */
async function applyOne(folder, path, { from, to }, blobs) {
  const place = join(folder, path);
  if (from === ABSENT) { if (!await placeIsFree(folder, path, () => false)) return false; }
  // Never through a link: what is behind it was not saved here.
  else for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) if (!(await look(join(folder, parent)))?.isDirectory()) return false;
  const found = await onDisk(place);
  if (from === ABSENT ? found !== ABSENT && found !== 'other' : !isStill(found, from)) return false;
  if (to === ABSENT) {
    await unlink(place);
    // Folders left empty go too; rmdir refuses one that isn't.
    for (let parent = dirname(path); parent !== '.'; parent = dirname(parent)) if (!await rmdir(join(folder, parent)).then(() => true, () => false)) break;
    return true;
  }
  const bytes = blobs.get(to.slice(7));
  if (!bytes) throw new Error(`the saved copy of ${path} is missing`);
  if (found === 'other') await clearEmpty(place);
  await mkdir(dirname(place), { recursive: true });
  const link = to.startsWith('120000'), run = to.startsWith('100755');
  if (from === ABSENT) {
    // 'wx' and symlink both refuse a place that was taken a moment ago.
    if (link) await symlink(bytes.toString(), place); else await writeFile(place, bytes, { flag: 'wx', mode: run ? 0o777 : 0o666 });
    return true;
  }
  const beside = join(dirname(place), `.squad-${randomUUID()}`);
  try {
    if (link) await symlink(bytes.toString(), beside);
    else { await writeFile(beside, bytes, { flag: 'wx' }); const mode = found.mode ? found.mode & 0o777 : 0o644; await chmod(beside, run ? mode | 0o100 | ((mode & 0o044) >> 2) : mode & ~0o111); }
    await rename(beside, place);
  } finally { await rm(beside, { force: true }); }
  return true;
}
/** Remove a folder that holds nothing but empty folders. */
async function clearEmpty(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) if (entry.isDirectory()) await clearEmpty(join(folder, entry.name));
  await rmdir(folder);
}

export function createTurnFiles({ stateDir, home = homedir(), limits: overrides = {}, log = () => {} }) {
  const limits = { ...TURN_FILE_LIMITS, ...overrides };
  const chains = new Map();
  const tooLarge = new Map();
  const serial = (memberId, action) => {
    const next = (chains.get(memberId) || Promise.resolve()).then(action);
    const settled = next.catch(() => {});
    chains.set(memberId, settled);
    void settled.then(() => { if (chains.get(memberId) === settled) chains.delete(memberId); });
    return next;
  };
  const place = memberId => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(String(memberId || ''))) throw problem('Choose a member.', 400);
    return join(stateDir, 'turn-files', memberId);
  };
  const ledgerFile = memberId => join(place(memberId), 'turns.json');
  async function read(memberId) {
    const saved = await readPersistentJson(ledgerFile(memberId), null);
    return saved?.version === 1 && Array.isArray(saved.turns) ? saved : { version: 1, count: 0, turns: [] };
  }

  function git(memberId, folder, args, { timeout = 60_000, index = '', input, binary = false } = {}) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
    Object.assign(env, { LC_ALL: 'C', GIT_DIR: join(place(memberId), 'git'), GIT_WORK_TREE: folder, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(index ? { GIT_INDEX_FILE: index } : {}) });
    return new Promise((done, failed) => {
      const child = execFile('git', ['--no-optional-locks', ...CONFIG, ...args], { cwd: folder, env, timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true, encoding: binary ? 'buffer' : 'utf8' }, (error, stdout, stderr) => error
        ? failed(new Error(String(stderr || error.message).trim().split('\n').slice(-2).join(' ').slice(0, 300)))
        : done(binary ? stdout : String(stdout)));
      child.stdin?.on('error', () => {});
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  async function snapshot(memberId, folder, timeout) {
    const directory = join(place(memberId), 'git');
    // One git at a time runs here, so a lock is what a stopped one left behind.
    await rm(join(directory, 'index.lock'), { force: true });
    if (!await lstat(join(directory, 'info', 'attributes')).catch(() => null)) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await git(memberId, folder, ['init', '--quiet']);
      await mkdir(join(directory, 'info'), { recursive: true });
      await writeFile(join(directory, 'info', 'exclude'), `${LEFT_ALONE.join('\n')}\n`);
      // Bytes as they are, whatever a .gitattributes in the folder asks for.
      await writeFile(join(directory, 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding\n');
    }
    await git(memberId, folder, ['add', '--all', '--', '.'], { timeout });
    return (await git(memberId, folder, ['write-tree'], { timeout })).trim();
  }

  async function changes(memberId, folder, from, to) {
    const result = new Map();
    if (from === to) return result;
    const parts = (await git(memberId, folder, ['diff-tree', '-r', '-z', '--no-renames', '--no-abbrev', from, to])).split('\0');
    for (let index = 0; index + 1 < parts.length; index += 2) {
      const [oldMode, newMode, oldId, newId] = parts[index].slice(1).split(' ');
      // A repository inside the folder is only a pointer here; it stays as it is.
      if (oldMode === '160000' || newMode === '160000') continue;
      result.set(parts[index + 1], { from: `${oldMode} ${oldId}`, to: `${newMode} ${newId}` });
    }
    return result;
  }

  async function record(memberId, turn) {
    const ledger = await read(memberId);
    const saved = { id: randomUUID(), at: new Date().toISOString(), ...turn };
    // Refs keep the two trees from being tidied away while the turn is listed.
    if (!turn.unknown) for (const side of ['before', 'after']) await git(memberId, turn.folder, ['update-ref', `refs/squad/${saved.id}-${side}`, saved[side]]);
    const turns = [...ledger.turns, saved];
    const dropped = turns.splice(0, Math.max(0, turns.length - limits.turns));
    const count = (Number(ledger.count) || 0) + 1;
    await writePersistentJson(ledgerFile(memberId), { version: 1, count, turns });
    for (const old of dropped) for (const side of ['before', 'after']) await git(memberId, turn.folder, ['update-ref', '-d', `refs/squad/${old.id}-${side}`]).catch(() => {});
    if (dropped.length && count % limits.turns === 0) void serial(memberId, () => git(memberId, turn.folder, ['gc', '--quiet', '--prune=now'])).catch(error => log(`turn files not tidied for ${memberId}: ${error.message}`));
    return saved.id;
  }

  async function usable(folder) {
    if (typeof folder !== 'string' || !folder) return '';
    const root = await realpath(folder).catch(() => '');
    if (!root || root === await realpath(home).catch(() => home) || dirname(root) === root) return '';
    if ((tooLarge.get(root) || 0) > Date.now() || await insideRepository(root)) return '';
    if (await smallEnough(root, limits)) { tooLarge.delete(root); return root; }
    tooLarge.set(root, Date.now() + limits.recheckMs);
    return '';
  }

  /** A turn nobody could look at: no rewind may quietly skip over it. */
  async function unknownTurn(memberId, folder, requestId, always) {
    const root = await realpath(folder).catch(() => '');
    if (!root || !always && !(await read(memberId)).turns.some(turn => turn.folder === root)) return;
    await record(memberId, { requestId, folder: root, before: '', after: '', unknown: true });
  }

  async function blobsOf(memberId, folder, ids) {
    const found = new Map(), wanted = [...new Set(ids)];
    if (!wanted.length) return found;
    const out = await git(memberId, folder, ['cat-file', '--batch'], { input: `${wanted.join('\n')}\n`, binary: true });
    for (let at = 0; at < out.length;) {
      const end = out.indexOf(10, at), [id, type, size] = out.toString('utf8', at, end).split(' ');
      if (type !== 'blob') { at = end + 1; continue; }
      found.set(id, out.subarray(end + 1, end + 1 + Number(size)));
      at = end + 2 + Number(size);
    }
    return found;
  }

  /**
   * Save the folder before a person's message. Returns what to call once the
   * reply has ended; never throws, and gives up rather than hold the message.
   */
  async function begin({ memberId, folder, requestId }) {
    const nothing = async () => false;
    const failed = error => { log(`files not recorded for a message to ${memberId}: ${error.message}`); return false; };
    if (!requestId) return nothing;
    try {
      place(memberId);
      const root = await usable(folder);
      if (!root) { if (typeof folder === 'string' && folder) void serial(memberId, () => unknownTurn(memberId, folder, requestId, false)).catch(failed); return nothing; }
      let before;
      try { before = await serial(memberId, () => snapshot(memberId, root, limits.gitMs)); }
      catch (error) { failed(error); void serial(memberId, () => unknownTurn(memberId, root, requestId, true)).catch(failed); return nothing; }
      return () => serial(memberId, async () => {
        const after = await snapshot(memberId, root);
        await record(memberId, { requestId, folder: root, before, after });
        return true;
      }).catch(error => {
        // The changes of this turn are unknown, so no rewind may skip over it.
        return serial(memberId, () => unknownTurn(memberId, root, requestId, true)).then(() => failed(error), failed);
      });
    } catch (error) { failed(error); return nothing; }
  }

  async function plan(memberId, match) {
    const { turns } = await read(memberId);
    const start = turns.findIndex(match);
    if (start < 0) return null;
    const { folder } = turns[start];
    // Undoing a put-back reverses that alone; a message reverses everything after it.
    const span = (turns[start].rewind ? [turns[start]] : turns.slice(start)).filter(turn => turn.folder === folder);
    if (span.some(turn => turn.unknown) || await realpath(folder).catch(() => '') !== folder || await insideRepository(folder)) return null;
    const diffs = [];
    for (const turn of span) diffs.push(await changes(memberId, folder, turn.before, turn.after));
    const current = await snapshot(memberId, folder);
    const entries = new Map();
    for (const row of (await git(memberId, folder, ['ls-tree', '-r', '-z', current])).split('\0')) {
      const tab = row.indexOf('\t');
      if (tab > 0) { const [mode, , id] = row.slice(0, tab).split(' '); entries.set(row.slice(tab + 1), `${mode} ${id}`); }
    }
    const { back, stay } = filesToPutBack(diffs, path => entries.get(path) || ABSENT);
    // What git calls absent may still be taken. A file that can't return keeps
    // what stands in its place too, and that can block another: until it settles.
    for (let settled = false; !settled;) {
      settled = true;
      for (const [path, { from }] of [...back]) {
        if (from !== ABSENT || !back.has(path) || await placeIsFree(folder, path, inner => back.get(inner)?.to === ABSENT)) continue;
        for (const other of [...back.keys()]) if (other === path || other.startsWith(`${path}/`)) { back.delete(other); stay.push(other); }
        settled = false;
      }
    }
    return { folder, current, back, stay };
  }

  const summary = found => ({
    folder: found.folder, total: found.back.size, stay: found.stay.slice(0, limits.listed),
    files: [...found.back].slice(0, limits.listed).map(([path, { from, to }]) => ({ path, change: to === ABSENT ? 'removed' : from === ABSENT ? 'returns' : 'restored' })),
  });

  /** What rewinding to before this message would do to files; null when that is not known. */
  const preview = async (memberId, requestId) => requestId
    ? serial(memberId, async () => { const found = await plan(memberId, turn => turn.requestId === requestId); return found && summary(found); })
    : null;

  /**
   * Put the files back, from a message (`requestId`) or an earlier put-back
   * (`id`, to undo it). It is recorded like a turn, which is what makes it
   * undoable. A file that moved on meanwhile stays, and is named.
   */
  const putBack = (memberId, { requestId = '', id = '' }) => serial(memberId, async () => {
    const found = requestId || id ? await plan(memberId, turn => id ? turn.id === id && turn.rewind : turn.requestId === requestId) : null;
    if (!found) throw problem('What changed since that message is no longer known. No files were changed.', 404);
    if (!found.back.size) return { ...summary(found), id: '' };
    const { folder, current, back } = found;
    const blobs = await blobsOf(memberId, folder, [...back.values()].filter(({ to }) => to !== ABSENT).map(({ to }) => to.slice(7)));
    const done = new Map();
    // What goes first, so what returns finds its place free.
    for (const [path, change] of [...back].sort(([, a], [, b]) => (b.to === ABSENT) - (a.to === ABSENT))) {
      const changed = await applyOne(folder, path, change, blobs).catch(error => { log(`${path} was not put back for ${memberId}: ${error.message}`); return false; });
      if (changed) done.set(path, change); else found.stay.push(path);
    }
    found.back = done;
    if (!done.size) return { ...summary(found), id: '' };
    // Exactly what was done, so Undo reverses that and nothing else.
    const index = join(place(memberId), 'git', `rewind-${process.pid}`);
    let target;
    try {
      await git(memberId, folder, ['read-tree', current], { index });
      await git(memberId, folder, ['update-index', '-z', '--index-info'], { index, input: [...done].map(([path, { to }]) => `${to === ABSENT ? ABSENT.replace('000000', '0') : to}\t${path}\0`).join('') });
      target = (await git(memberId, folder, ['write-tree'], { index })).trim();
    } finally { await rm(index, { force: true }); }
    return { ...summary(found), id: await record(memberId, { requestId: '', folder, before: current, after: target, rewind: true }) };
  });

  return { begin, preview, putBack };
}

// A reply thread's own copy of the project (ADR-0346).
//
// A thread's member used to edit the project folder itself, so two threads
// working at once wrote over each other. Each thread now gets a copy of the
// folder exactly as it is, uncommitted edits included, and its changes reach
// the folder when the person accepts them, as ordinary uncommitted edits.
//
// Zit (getzit.org) makes the copy; `git worktree` does where Zit can't run.
// Both are plain git underneath, so everything after "make a copy" is shared:
//   base  a commit of the folder as it was when the copy last matched it
//   work  a commit of the copy as the member left it
//   accept = three-way merge of base..work into the folder as it is now
//
// Nothing here moves the person's branch, HEAD, index or stash. Snapshots go
// through a temporary index; the only refs written are refs/squad/threads/*
// (which keep the snapshots from being garbage-collected) and Zit's own.
import { execFile } from 'node:child_process';
import { constants, realpathSync } from 'node:fs';
import { access, copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { devNull, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MiB = 1024 * 1024;
const LIMITS = { untrackedBytes: 256 * MiB, untrackedFiles: 20_000, freeBytes: 1024 * MiB, patchBytes: 400_000, listedFiles: 200 };
const GIT_TIMEOUT_MS = 120_000;
// Dependencies are cloned where the disk can share blocks; small local
// settings files are copied. Other ignored files (builds, caches) are not.
const DEPENDENCY_FOLDERS = new Set(['node_modules', '.venv', 'venv']);
const LOCAL_SETTINGS = /^(\.env(\..+)?|\.envrc|\.npmrc)$/;
const ENGINE_FOLDER = '.autohand';
const CONFIG = [`core.hooksPath=${devNull}`, 'core.fsmonitor=false', 'core.safecrlf=false', 'core.quotePath=false', 'core.splitIndex=false', 'gc.auto=0', 'maintenance.auto=false', 'advice.detachedHead=false'].flatMap(value => ['-c', value]);
const PATCH = ['--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--src-prefix=a/', '--dst-prefix=b/', '-U3'];

const problem = (message, extra = {}) => Object.assign(new Error(message), { status: 409, ...extra });
const real = path => { try { return realpathSync(path); } catch { return resolve(path); } };
const inside = (path, root) => { const diff = relative(root, path); return diff === '' || (diff !== '..' && !diff.startsWith(`..${sep}`) && !isAbsolute(diff)); };
const exists = path => lstat(path).then(() => true, () => false);

function environment(extra = {}) {
  const env = { ...process.env };
  // A bridge started from a git hook must not have its repository taken for this one.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_EXTERNAL_DIFF', 'GIT_DIFF_OPTS', 'ZIT_WORKSPACE', 'ZIT_AGENT']) delete env[key];
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_AUTHOR_NAME: 'Autohand Squad', GIT_AUTHOR_EMAIL: 'squad@localhost', GIT_COMMITTER_NAME: 'Autohand Squad', GIT_COMMITTER_EMAIL: 'squad@localhost', ...extra };
}

function run(command, args, { cwd, env, ok = [0], timeout = GIT_TIMEOUT_MS } = {}) {
  return new Promise((done, failed) => {
    execFile(command, args, { cwd, env: environment(env), timeout, maxBuffer: 64 * MiB, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
      if (ok.includes(code)) done({ code, stdout, stderr });
      else failed(Object.assign(new Error(String(stderr || error?.message || 'git failed').trim().split('\n').slice(-3).join(' ').slice(0, 400)), { code }));
    });
  });
}
const git = (cwd, args, options = {}) => run('git', ['--no-optional-locks', ...CONFIG, ...args], { cwd, ...options });
const gitText = async (cwd, args, options) => (await git(cwd, args, options)).stdout.trim();
const fields = text => text.split('\0').filter(Boolean);

async function withScratch(work) {
  const directory = await mkdtemp(join(tmpdir(), 'squad-thread-'));
  try { return await work(directory); } finally { await rm(directory, { recursive: true, force: true }).catch(() => {}); }
}

/** Untracked files git would add, and folders that are repositories of their own (git lists those as `name/`). */
async function untracked(root) {
  const all = fields((await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout)
    .filter(path => !path.split('/').includes(ENGINE_FOLDER));
  return { files: all.filter(path => !path.endsWith('/')), nested: all.filter(path => path.endsWith('/')).map(path => path.slice(0, -1)) };
}

/** The folder's present content as a git tree. Reads the index; writes only objects. */
async function snapshot(root) {
  const { files, nested } = await untracked(root);
  const tree = await withScratch(async scratch => {
    const env = { GIT_INDEX_FILE: join(scratch, 'index') };
    const index = resolve(root, await gitText(root, ['rev-parse', '--git-path', 'index']));
    // The person's index carries file times, so only changed files are read.
    await copyFile(index, env.GIT_INDEX_FILE).catch(() => git(root, ['read-tree', 'HEAD'], { env }));
    await git(root, ['add', '-A', '--', '.', `:(exclude,glob)**/${ENGINE_FOLDER}/**`, ...nested.map(path => `:(exclude,literal)${path}`)], { env });
    return gitText(root, ['write-tree'], { env });
  });
  return { tree, files, nested };
}

const commit = (root, tree, parent, message) => gitText(root, ['commit-tree', tree, '-p', parent, '-m', message]);
const treeOf = (root, rev) => gitText(root, ['rev-parse', '--verify', `${rev}^{tree}`]);

/** Write the difference between two trees into a folder's files. All or nothing: git checks every file first. */
async function applyDifference(repository, folder, from, to) {
  if (from === to) return false;
  return withScratch(async scratch => {
    const patch = join(scratch, 'changes.patch');
    await git(repository, ['diff', ...PATCH, `--output=${patch}`, from, to]);
    if (!(await lstat(patch)).size) return false;
    await git(folder, ['apply', '--whitespace=nowarn', patch]);
    return true;
  });
}

/** Three-way merge of two trees over a base. `files` are the ones both sides changed differently. */
async function merge(root, base, ours, theirs) {
  // Commits over the same parent, so git finds `base` itself (merge-tree's --merge-base needs 2.40).
  const [left, right] = await Promise.all([commit(root, ours, base, 'project folder'), commit(root, theirs, base, 'thread')]);
  const result = await git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', left, right], { ok: [0, 1] });
  const [tree, ...files] = fields(result.stdout);
  return { tree, conflicts: result.code === 1 ? [...new Set(files)] : [] };
}

/** Why this folder can't have a copy, in words the person reads; '' when it can. */
async function refusal(workspace, home) {
  let root;
  try { root = await gitText(workspace, ['rev-parse', '--show-toplevel']); } catch (error) { return { reason: error.code === -1 ? 'Git is not available' : 'the folder is not a Git project' }; }
  if (!root) return { reason: 'the folder is not a Git project' };
  root = real(root);
  // A home folder kept in git (dotfiles) would copy everything the person has.
  if (inside(real(home), root)) return { reason: 'the Git project is your whole home folder' };
  const version = (await gitText(root, ['version'])).match(/(\d+)\.(\d+)/) || [];
  if (Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 38)) return { reason: 'Git 2.38 or later is needed' };
  let head;
  try { head = await gitText(root, ['rev-parse', '--verify', 'HEAD^{commit}']); } catch { return { reason: 'the project has no commits yet' }; }
  if (workspace !== root && (await git(root, ['check-ignore', '-q', '--', workspace], { ok: [0, 1] })).code === 0) return { reason: 'the folder is ignored by its Git project' };
  if (await exists(join(root, '.gitmodules'))) return { reason: 'the project uses Git submodules' };
  if ((await git(root, ['config', '--bool', 'core.sparseCheckout'], { ok: [0, 1] })).stdout.trim() === 'true') return { reason: 'the project is a sparse checkout' };
  if ((await git(root, ['ls-files', '--unmerged', '-z'])).stdout) return { reason: 'a merge is unfinished in the project' };
  const { files } = await untracked(root);
  let bytes = 0;
  if (files.length <= LIMITS.untrackedFiles) for (const file of files) { bytes += (await lstat(join(root, file)).catch(() => ({ size: 0 }))).size; if (bytes > LIMITS.untrackedBytes) break; }
  if (files.length > LIMITS.untrackedFiles || bytes > LIMITS.untrackedBytes) return { reason: 'the project has too many large files that Git does not track' };
  const disk = await statfs(home).catch(() => null);
  if (disk && disk.bavail * disk.bsize < LIMITS.freeBytes) return { reason: 'less than 1 GB of disk space is free' };
  const lfs = (await readFile(join(root, '.gitattributes'), 'utf8').catch(() => '')).includes('filter=lfs');
  return { reason: '', root, head, lfs };
}

/** Keep the engine's own folder out of git status in the project and every copy, as Squad does for a plain checkout. */
async function excludeEngineFolder(root) {
  const path = resolve(root, await gitText(root, ['rev-parse', '--git-path', 'info/exclude']));
  const current = await readFile(path, 'utf8').catch(() => '');
  if (current.split(/\r?\n/).some(line => [ENGINE_FOLDER, `${ENGINE_FOLDER}/`].includes(line.trim()))) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${current}${current && !current.endsWith('\n') ? '\n' : ''}# Autohand Squad: the engine's project-local folder\n${ENGINE_FOLDER}/\n`);
}

/** Whether a file here can share its blocks with a copy there (APFS, btrfs, XFS on one volume). */
async function sharesBlocks(from, to) {
  if (process.platform === 'win32') return false;
  // Node has no forced clone on macOS (ENOSYS): one APFS volume is the test. 26 is APFS in statfs.
  if (process.platform === 'darwin') { const [left, right, disk] = await Promise.all([lstat(from), lstat(to), statfs(to)]); return left.dev === right.dev && disk.type === 26; }
  const source = join(from, `.squad-probe-${randomUUID()}`), target = join(to, `.squad-probe-${randomUUID()}`);
  try { await writeFile(source, 'x'); await copyFile(source, target, constants.COPYFILE_FICLONE_FORCE); return true; }
  catch { return false; }
  finally { await Promise.all([rm(source, { force: true }), rm(target, { force: true })]); }
}

// macOS clones a whole folder in one call, which neither Node nor `cp` makes:
// 25,000 files took 0.7 s that way and 3.7 s with `cp -c` (ADR-0346).
const CLONE = 'function run(argv) { ObjC.bindFunction("clonefile", ["int", ["char *", "char *", "int"]]); if ($.clonefile(argv[0], argv[1], 0) !== 0) throw new Error("not cloned"); }';
async function cloneFolder(source, target) {
  if (process.platform !== 'darwin') { await run('cp', ['-a', '--reflink=always', source, target], { timeout: 60_000 }); return; }
  try { await run('osascript', ['-l', 'JavaScript', '-e', CLONE, source, target], { timeout: 60_000 }); }
  catch { await rm(target, { recursive: true, force: true }); await run('cp', ['-cR', source, target], { timeout: 60_000 }); }
}

/** Dependencies and local settings git ignores. Returns the dependency folders that were left out. */
async function copyIgnored(root, path) {
  const ignored = fields((await git(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).stdout).map(item => item.replace(/\/$/, ''));
  const settings = ignored.filter(item => LOCAL_SETTINGS.test(basename(item)));
  const dependencies = ignored.filter(item => DEPENDENCY_FOLDERS.has(basename(item)));
  for (const item of settings) {
    const info = await lstat(join(root, item)).catch(() => null);
    if (!info?.isFile() || info.size > MiB || await exists(join(path, item))) continue;
    await mkdir(dirname(join(path, item)), { recursive: true });
    await copyFile(join(root, item), join(path, item), constants.COPYFILE_EXCL).catch(() => {});
  }
  // Probe beside the copy's git folder's parent, never inside the project's tracked files.
  const probe = resolve(root, await gitText(root, ['rev-parse', '--git-common-dir']));
  const clone = dependencies.length > 0 && await sharesBlocks(probe, path);
  const missing = [];
  for (const item of dependencies) {
    const source = join(root, item), target = join(path, item);
    if (await exists(target)) continue; // zit.toml's [prepare] already installed them
    if (!clone || !(await lstat(source)).isDirectory()) { missing.push(item); continue; }
    try {
      await mkdir(dirname(target), { recursive: true });
      await cloneFolder(source, target);
    } catch { await rm(target, { recursive: true, force: true }).catch(() => {}); missing.push(item); }
  }
  return missing;
}

/** The folder a path inside the project has in the copy; other paths unchanged. */
export function pathInCopy(folder, path) {
  if (!folder?.path || !path) return path;
  const located = real(path);
  return inside(located, folder.root) ? join(folder.path, relative(folder.root, located)) : path;
}

/** Text a member wrote about its copy, naming the project's own paths. */
export function pathsInProject(folder, text) {
  return folder?.path ? String(text || '').replaceAll(folder.path, folder.root) : String(text || '');
}

/**
 * Copies for reply threads. `folder` records are plain JSON the caller saves;
 * every method returns the next record rather than changing the one it is given.
 * `zitPath` finds the installed Zit; without one, copies are git worktrees.
 */
export function createThreadFolders({ home, zitPath = () => '', log = () => {} }) {
  const queues = new Map();
  // One project folder is read and written by one operation at a time, so two
  // threads accepted together merge one after the other.
  const serial = (root, work) => {
    const next = (queues.get(root) || Promise.resolve()).catch(() => {}).then(work);
    queues.set(root, next);
    return next.finally(() => { if (queues.get(root) === next) queues.delete(root); });
  };
  const zit = (root, args, options) => run(zitPath(), args, { cwd: root, ...options });
  const refName = (folder, name) => `refs/squad/threads/${folder.id}/${name}`;
  const keep = (folder, name, rev) => git(folder.root, ['update-ref', refName(folder, name), rev]);
  const forget = (folder, name) => git(folder.root, ['update-ref', '-d', refName(folder, name)]).catch(() => {});

  async function zitCopy(root, base, { intent, session }) {
    if ((await git(root, ['rev-parse', '--verify', '--quiet', 'refs/zit/current'], { ok: [0, 1] })).code) await zit(root, ['init', '--json']);
    const made = JSON.parse((await zit(root, ['materialise', '--json', '--agent', 'squad', `--session=${session}`, `--intent=${intent}`, '--from', base])).stdout);
    if (!made?.id || !made?.path) throw new Error('zit did not name the workspace it made');
    return { engine: 'zit', workspaceId: String(made.id), path: real(made.path) };
  }

  async function worktreeCopy(root, base, id) {
    const path = join(home, '.autohand', 'worktrees', 'squad', `${id}-${randomUUID().slice(0, 8)}`);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    try { await git(root, ['worktree', 'add', '--quiet', '--detach', path, base]); }
    catch (error) { await removeCopy({ engine: 'worktree', root, path }); throw error; }
    return { engine: 'worktree', workspaceId: '', path: real(path) };
  }

  /** Remove a copy only. The project folder and every recorded change stay. */
  async function removeCopy(folder) {
    if (folder.engine === 'zit') { await zit(folder.root, ['dispose', '--json', folder.workspaceId]).catch(error => log(`zit workspace ${folder.workspaceId} was not removed: ${error.message}`)); return; }
    await git(folder.root, ['worktree', 'remove', '--force', folder.path]).catch(error => log(`thread worktree was not removed: ${error.message}`));
  }

  /**
   * Point the copy's HEAD at the person's own commit, leaving its files. The
   * copy then reads like their folder: the same uncommitted edits, and a push
   * from it can never carry Squad's or Zit's snapshot of them.
   */
  const settleHead = async (path, head, branch = '') => {
    if (branch) await git(path, ['symbolic-ref', 'HEAD', branch]); else await git(path, ['update-ref', '--no-deref', 'HEAD', head]);
    await git(path, ['reset', '--quiet', '--mixed']);
  };

  async function make({ id, root, base, head, lfs, intent }) {
    let copy;
    // Zit has not been tried with Git LFS (getzit.org/limits); git's own worktrees have.
    if (!lfs && zitPath()) {
      try {
        copy = await zitCopy(root, base, { intent, session: id });
        await settleHead(copy.path, head);
      } catch (error) {
        log(`zit could not make a copy, using a git worktree: ${error.message}`);
        if (copy) await removeCopy({ ...copy, root });
        copy = null;
      }
    }
    if (!copy) {
      copy = await worktreeCopy(root, base, id);
      try { await settleHead(copy.path, head); } catch (error) { await removeCopy({ ...copy, root }); throw error; }
    }
    return copy;
  }

  /** Record the copy's state in Zit, so `zit status`, `zit diff` and other agents see it. Optional, never fatal. */
  async function recordInZit(folder, summary, intent = '') {
    // Putting HEAD back would end a merge or rebase the member left open.
    if (folder.engine !== 'zit' || (await git(folder.path, ['ls-files', '--unmerged', '-z'])).stdout || await exists(resolve(folder.path, await gitText(folder.path, ['rev-parse', '--git-path', 'MERGE_HEAD']))) || await exists(resolve(folder.path, await gitText(folder.path, ['rev-parse', '--git-path', 'rebase-merge'])))) return folder;
    const branch = (await git(folder.path, ['symbolic-ref', '--quiet', 'HEAD'], { ok: [0, 1] })).stdout.trim();
    const head = await gitText(folder.path, ['rev-parse', 'HEAD']);
    let next = folder;
    try {
      const result = JSON.parse((await zit(folder.root, ['record', '--json', '--workspace', folder.workspaceId, `--summary=${String(summary || '').slice(-4000)}`, ...(intent ? [`--intent=${intent}`] : [])])).stdout);
      if (result?.change?.id) next = { ...folder, zitChanges: [...folder.zitChanges, result.change.id] };
    } catch (error) { log(`zit did not record the thread's changes: ${error.message}`); }
    // `zit record` leaves HEAD on its own commit, whose history includes the
    // person's uncommitted edits. Put it back where the member had it.
    if (await gitText(folder.path, ['rev-parse', 'HEAD']) !== head || next !== folder) await settleHead(folder.path, head, branch);
    return next;
  }
  const discardInZit = async folder => {
    // Newest first: discarding a change also forgets the ones built on it.
    for (const id of [...folder.zitChanges].reverse()) {
      if ((await git(folder.root, ['rev-parse', '--verify', '--quiet', `refs/zit/changes/${id}`], { ok: [0, 1] })).code) continue;
      await zit(folder.root, ['discard', '--json', id]).catch(error => log(`zit change ${id} was not discarded: ${error.message}`));
    }
    return { ...folder, zitChanges: [] };
  };

  /** What the member changed: names and counts, saved as `work`. */
  async function measure(folder) {
    const now = await snapshot(folder.path);
    const baseTree = await treeOf(folder.root, folder.base);
    const nested = now.nested.filter(path => !folder.nested.includes(path));
    if (now.tree === baseTree && !nested.length) { await forget(folder, 'work'); return { ...folder, work: '', changes: null, conflicts: [] }; }
    const work = await commit(folder.root, now.tree, folder.base, 'Squad thread');
    await keep(folder, 'work', work);
    const range = ['--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '-z', folder.base, work];
    const [names, counts] = await Promise.all([git(folder.root, ['diff', '--name-status', ...range]), git(folder.root, ['diff', '--numstat', ...range])]);
    const parts = fields(names.stdout), numbers = new Map(fields(counts.stdout).map(row => { const [added, removed, ...path] = row.split('\t'); return [path.join('\t'), [Number(added) || 0, Number(removed) || 0]]; }));
    const files = [];
    for (let index = 0; index + 1 < parts.length; index += 2) {
      const [additions, deletions] = numbers.get(parts[index + 1]) || [0, 0];
      files.push({ path: parts[index + 1], status: { A: 'added', D: 'deleted' }[parts[index][0]] || 'changed', additions, deletions });
    }
    for (const path of nested) files.push({ path, status: 'repository', additions: 0, deletions: 0 });
    return { ...folder, work, changes: { total: files.length, additions: files.reduce((sum, file) => sum + file.additions, 0), deletions: files.reduce((sum, file) => sum + file.deletions, 0), files: files.slice(0, LIMITS.listedFiles), nested } };
  }

  /** Files that still hold conflict markers after "Bring in the latest". */
  async function unresolved(folder) {
    const left = [];
    for (const path of folder.conflicts) {
      const text = await readFile(join(folder.path, path), 'utf8').catch(() => '');
      if (/^<{7} /m.test(text) && /^>{7} /m.test(text)) left.push(path);
    }
    return left;
  }

  /** Bring the project folder's newer edits into the copy. With `mark`, conflicts are written as markers to resolve. */
  async function update(folder, { mark = false } = {}) {
    folder = await measure(folder);
    const project = await snapshot(folder.root);
    if (project.tree === await treeOf(folder.root, folder.base)) return { folder, conflicts: [] };
    const mine = folder.work ? await treeOf(folder.root, folder.work) : await treeOf(folder.root, folder.base);
    const merged = await merge(folder.root, folder.base, project.tree, mine);
    if (merged.conflicts.length && !mark) return { folder, conflicts: merged.conflicts };
    const head = await gitText(folder.root, ['rev-parse', 'HEAD']);
    const base = await commit(folder.root, project.tree, head, 'Squad thread base');
    await applyDifference(folder.root, folder.path, mine, merged.tree);
    await keep(folder, 'base', base);
    // Follow the person's new commit unless the member made commits of its own.
    if (head !== folder.head && await gitText(folder.path, ['rev-parse', 'HEAD']) === folder.head && (await git(folder.path, ['symbolic-ref', '--quiet', 'HEAD'], { ok: [0, 1] })).code) await settleHead(folder.path, head);
    folder = await recordInZit({ ...folder, base, head, nested: project.nested, conflicts: merged.conflicts }, '', 'Update from the project folder');
    const measured = await measure(folder);
    return { folder: { ...measured, conflicts: merged.conflicts }, conflicts: merged.conflicts };
  }

  return {
    /**
     * The copy this turn works in. Returns { folder } or, when the project
     * can't have one, { reason } and the turn uses the project folder.
     */
    async prepare({ id, workspace, folder = null, intent = '' }) {
      workspace = await realpath(workspace);
      if (folder && !inside(workspace, folder.root)) {
        if (folder.changes) throw problem(`This thread has changes to ${basename(folder.root)} you haven't accepted. Accept or discard them before it works in another folder.`);
        await this.remove(folder);
        folder = null;
      }
      if (folder) return serial(folder.root, async () => {
        if (!await exists(folder.path)) folder = await restore(folder);
        const { folder: next } = await update(folder);
        await mkdir(pathInCopy(next, workspace), { recursive: true });
        return { folder: next };
      });
      const able = await refusal(workspace, home);
      if (able.reason) return { reason: able.reason };
      const { root, head, lfs } = able;
      const made = await serial(root, async () => {
        await excludeEngineFolder(root);
        const project = await snapshot(root);
        const base = await commit(root, project.tree, head, 'Squad thread base');
        const record = { id, root, head, base, work: '', zitChanges: [], nested: project.nested, changes: null, conflicts: [], missing: [] };
        await keep(record, 'base', base);
        let copy;
        try { copy = await make({ id, root, base, head, lfs, intent: intent.split('\n')[0].trim().slice(0, 200) || 'Squad thread' }); }
        catch (error) { await forget(record, 'base'); throw error; }
        return { ...record, ...copy, createdAt: new Date().toISOString() };
      });
      // Outside the queue: copying dependencies takes seconds in a large
      // project and must not hold up another thread.
      try {
        await mkdir(pathInCopy(made, workspace), { recursive: true });
        return { folder: { ...made, missing: await copyIgnored(root, made.path) } };
      } catch (error) { await this.remove(made); throw error; }
    },

    /** After a turn: what changed, recorded in Zit. */
    async inspect(folder, summary = '') {
      return serial(folder.root, async () => {
        if (!await exists(folder.path)) return folder;
        const measured = await measure(folder);
        const next = { ...measured, conflicts: await unresolved(measured) };
        return next.work && next.work !== folder.work ? recordInZit(next, summary) : next;
      });
    },

    /** The changes as a patch, cut at a size a window can show. */
    async patch(folder) {
      if (!folder.work) return { patch: '', truncated: false };
      return withScratch(async scratch => {
        const file = join(scratch, 'changes.patch');
        await git(folder.root, ['diff', ...PATCH.filter(flag => flag !== '--binary' && flag !== '--full-index'), `--output=${file}`, folder.base, folder.work]);
        const text = await readFile(file, 'utf8');
        return { patch: text.slice(0, LIMITS.patchBytes), truncated: text.length > LIMITS.patchBytes };
      });
    },

    /** Put the member's changes in the project folder as uncommitted edits. Refuses, changing nothing, on a conflict. */
    async accept(folder) {
      return serial(folder.root, async () => {
        if (await exists(folder.path)) folder = await measure(folder);
        if (!folder.work) return { folder, files: [] };
        const left = await unresolved(folder);
        if (left.length) throw problem(`${left.slice(0, 3).join(', ')} still ${left.length === 1 ? 'has' : 'have'} conflicts to resolve in this thread.`, { conflicts: left });
        const project = await snapshot(folder.root), mine = await treeOf(folder.root, folder.work);
        const merged = await merge(folder.root, folder.base, project.tree, mine);
        if (merged.conflicts.length) throw problem(`${merged.conflicts.slice(0, 3).join(', ')} changed in the project folder too. Nothing was changed.`, { conflicts: merged.conflicts, clash: merged.conflicts });
        for (const path of folder.changes?.nested || []) if (await exists(join(folder.root, path))) throw problem(`${path} already exists in the project folder. Nothing was changed.`);
        try { await applyDifference(folder.root, folder.root, project.tree, merged.tree); }
        catch (error) { throw problem(`The project folder could not take these changes: ${error.message}. Nothing was changed.`); }
        // A repository the member created is copied whole; git can't carry it in a patch.
        for (const path of folder.changes?.nested || []) {
          const target = join(folder.root, path), partial = `${target}.squad-${randomUUID().slice(0, 8)}`;
          try { await mkdir(dirname(target), { recursive: true }); await cp(join(folder.path, path), partial, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true }); await rename(partial, target); }
          catch (error) { await rm(partial, { recursive: true, force: true }).catch(() => {}); throw problem(`${path} could not be copied to the project folder: ${error.message}`); }
        }
        const files = (folder.changes?.files || []).map(file => file.path);
        await keep(folder, 'base', folder.work);
        await forget(folder, 'work');
        const next = await discardInZit({ ...folder, base: folder.work, work: '', nested: [...new Set([...folder.nested, ...(folder.changes?.nested || [])])], changes: null, conflicts: [] });
        return { folder: next, files };
      });
    },

    /** Bring the project's newer edits into the copy, marking conflicts for the member to resolve. */
    update: folder => serial(folder.root, () => update(folder, { mark: true })),

    /** Forget the copy and whatever it holds. The project folder is not touched. */
    async remove(folder) {
      if (!await exists(folder.root)) return;
      await removeCopy(folder);
      await discardInZit(folder);
      await Promise.all([forget(folder, 'base'), forget(folder, 'work')]);
    },
  };

  // `zit clean` or a disk cleaner may delete a copy; its saved work rebuilds it.
  async function restore(folder) {
    const copy = await make({ id: folder.id, root: folder.root, base: folder.base, head: folder.head, lfs: folder.engine !== 'zit', intent: 'Restore a Squad thread' });
    const next = { ...folder, ...copy };
    if (folder.work) await applyDifference(folder.root, copy.path, folder.base, folder.work);
    return { ...next, missing: await copyIgnored(folder.root, copy.path) };
  }
}

#!/usr/bin/env node
// A reply thread's copy of the project (ADR-0346), against real git and, when
// it is installed, real Zit. Everything lives in a temporary HOME.
//   node scripts/check-thread-folders.mjs [--engine=zit|worktree]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Not the bridge's own lookup: a check outside the guard loads no engine code (ADR-0302).
const findZit = () => process.platform === 'win32' ? '' : process.env.ZIT_BIN || String(process.env.PATH).split(delimiter).map(folder => join(folder, 'zit')).find(existsSync) || '';
const installed = findZit();
const asked = process.argv.find(arg => arg.startsWith('--engine='))?.slice(9);
if (asked === 'zit' && !installed) throw new Error('Zit is not installed: https://getzit.org');
const engines = asked ? [asked] : installed ? ['zit', 'worktree'] : ['worktree'];
if (!asked && !installed) console.log('Zit is not installed; only git worktrees were checked.');

const home = await realpath(await mkdtemp(join(tmpdir(), 'squad-thread-folders-')));
process.env.HOME = home; process.env.USERPROFILE = home; process.env.GIT_CONFIG_NOSYSTEM = '1';
const { createThreadFolders, pathInCopy, pathsInProject } = await import('../server/thread-folders.mjs');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Person', '-c', 'user.email=person@example.test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
const text = (...path) => readFile(join(...path), 'utf8');
const many = (label, count = 30) => Array.from({ length: count }, (_, index) => `${label} ${index}`).join('\n') + '\n';
// Everything of the person's that a copy must never move.
const state = root => ({ head: git(root, 'rev-parse', 'HEAD'), branch: git(root, 'symbolic-ref', 'HEAD'), heads: git(root, 'for-each-ref', 'refs/heads', 'refs/remotes', 'refs/tags', 'refs/stash'), staged: git(root, 'diff', '--cached'), status: git(root, 'status', '--porcelain') });
let made = 0;
async function project() {
  const root = join(home, `project-${++made}`);
  await mkdir(join(root, 'packages/app'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'a.txt'), many('a')); await writeFile(join(root, 'b.txt'), many('b')); await writeFile(join(root, 'gone.txt'), 'gone\n');
  await writeFile(join(root, 'packages/app/index.js'), 'export function one() {\n  return 1;\n}\n');
  await writeFile(join(root, '.gitignore'), 'node_modules/\n.env\ndist/\n');
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'first');
  return root;
}

async function engineChecks(engine) {
  const logs = [];
  const folders = createThreadFolders({ home, zitPath: () => engine === 'zit' ? installed : '', log: line => logs.push(line) });
  const root = await project();
  await mkdir(join(root, 'node_modules/dep'), { recursive: true }); await writeFile(join(root, 'node_modules/dep/index.js'), 'dep'); await writeFile(join(root, '.env'), 'LOCAL=1\n');
  await mkdir(join(root, 'dist')); await writeFile(join(root, 'dist/out.js'), 'built');
  // Uncommitted, staged and untracked work the person has open.
  await appendFile(join(root, 'a.txt'), 'uncommitted\n'); await writeFile(join(root, 'staged.txt'), 'staged\n'); git(root, 'add', 'staged.txt'); await writeFile(join(root, 'new file ü.txt'), 'untracked\n');
  const before = state(root);
  const workspace = join(root, 'packages/app');

  let { folder, reason } = await folders.prepare({ id: 'dm-one', workspace, intent: '--json is a flag, not an intent' });
  assert.equal(reason, undefined); assert.equal(folder.engine, engine, logs.join('\n'));
  assert.deepEqual(state(root), before, 'making a copy changes nothing of the person\'s');
  assert.equal(await text(folder.path, 'a.txt'), await text(root, 'a.txt'), 'uncommitted edits are in the copy');
  assert.equal(await text(folder.path, 'new file ü.txt'), 'untracked\n');
  assert.equal(await text(folder.path, '.env'), 'LOCAL=1\n');
  assert.equal(existsSync(join(folder.path, 'dist')), false, 'build output is not copied');
  if (process.platform === 'darwin') { assert.equal(await text(folder.path, 'node_modules/dep/index.js'), 'dep'); await writeFile(join(folder.path, 'node_modules/dep/index.js'), 'changed'); assert.equal(await text(root, 'node_modules/dep/index.js'), 'dep', 'dependencies are copies, not links'); }
  assert.equal(git(folder.path, 'rev-parse', 'HEAD'), before.head, 'the copy is on the person\'s own commit');
  assert.equal(pathInCopy(folder, workspace), join(folder.path, 'packages/app'));
  assert.equal(pathInCopy(folder, home), home, 'other folders are left alone');
  assert.equal(pathsInProject(folder, `See ${folder.path}/a.txt`), `See ${root}/a.txt`);

  assert.equal((await folders.inspect(folder)).changes, null, 'a thread that changed nothing has nothing to accept');
  // The member edits, adds, deletes, and leaves engine files.
  await writeFile(join(folder.path, 'b.txt'), (await text(folder.path, 'b.txt')).replace('b 3\n', 'b three\n'));
  await writeFile(join(folder.path, 'added.sh'), '#!/bin/sh\n'); await chmod(join(folder.path, 'added.sh'), 0o755);
  await writeFile(join(folder.path, 'image.bin'), Buffer.from([0, 1, 2, 255, 0])); await rm(join(folder.path, 'gone.txt'));
  await mkdir(join(folder.path, '.autohand')); await writeFile(join(folder.path, '.autohand/memory.json'), '{}');
  folder = await folders.inspect(folder, '- Edited b\n- Added a script');
  assert.deepEqual(folder.changes.files.map(file => [file.path, file.status]), [['added.sh', 'added'], ['b.txt', 'changed'], ['gone.txt', 'deleted'], ['image.bin', 'added']]);
  assert.deepEqual(state(root), before, 'the project is untouched until Accept');
  assert.equal(git(folder.path, 'rev-parse', 'HEAD'), before.head, 'a push from the copy cannot carry a snapshot of uncommitted edits');
  assert.match((await folders.patch(folder)).patch, /\+b three/);
  if (engine === 'zit') {
    assert.equal(folder.zitChanges.length, 1, logs.join('\n'));
    const written = JSON.parse(execFileSync(installed, ['show', '--json', folder.zitChanges[0]], { cwd: root, encoding: 'utf8' }));
    assert.match(JSON.stringify(written), /b\.txt/); assert.doesNotMatch(JSON.stringify(written.writes || ''), /a\.txt|\.autohand/, 'Zit holds only the member\'s own changes');
  }
  // A second look finds the same work and records nothing twice.
  folder = await folders.inspect(folder); assert.equal(folder.zitChanges.length, engine === 'zit' ? 1 : 0);

  // The person keeps working: another part of b.txt, a commit, another file.
  await writeFile(join(root, 'b.txt'), (await text(root, 'b.txt')).replace('b 25\n', 'b twenty-five\n'));
  git(root, 'commit', '-qm', 'person', '--only', 'a.txt');
  const later = state(root);
  ({ folder } = await folders.prepare({ id: 'dm-one', workspace, folder }));
  assert.match(await text(folder.path, 'b.txt'), /b three[\s\S]*b twenty-five/, 'the next turn sees the person\'s newer edits and its own');
  assert.equal(git(folder.path, 'rev-parse', 'HEAD'), later.head); assert.equal(folder.changes.total, 4, 'the person\'s edits are not counted as the member\'s');
  await appendFile(join(folder.path, 'added.sh'), 'echo two\n');
  folder = await folders.inspect(folder);

  // A second thread takes the same project at the same time.
  let other = (await folders.prepare({ id: 'dm-two', workspace: root, intent: 'Second' })).folder;
  await writeFile(join(other.path, 'b.txt'), (await text(other.path, 'b.txt')).replace('b 15\n', 'b fifteen\n')); await writeFile(join(other.path, 'a.txt'), (await text(other.path, 'a.txt')).replace('a 9\n', 'a nine\n'));
  other = await folders.inspect(other);

  const accepted = await folders.accept(folder); folder = accepted.folder;
  assert.deepEqual(accepted.files, ['added.sh', 'b.txt', 'gone.txt', 'image.bin']);
  assert.match(await text(root, 'b.txt'), /b three[\s\S]*b twenty-five/);
  assert.equal(existsSync(join(root, 'gone.txt')), false); assert.deepEqual([...await readFile(join(root, 'image.bin'))], [0, 1, 2, 255, 0]);
  assert.equal((await stat(join(root, 'added.sh'))).mode & 0o111, 0o111, 'executable files stay executable');
  const landed = state(root); for (const key of ['head', 'branch', 'heads', 'staged']) assert.equal(landed[key], later[key], `Accept leaves ${key} alone`);
  assert.equal(folder.changes, null); assert.deepEqual((await folders.accept(folder)).files, [], 'accepting twice does nothing');
  await folders.accept(other); assert.match(await text(root, 'b.txt'), /b three[\s\S]*b fifteen[\s\S]*b twenty-five/, 'both threads\' edits are kept'); assert.match(await text(root, 'a.txt'), /a nine/);

  // The thread carries on in the same copy after an Accept, then conflicts.
  ({ folder } = await folders.prepare({ id: 'dm-one', workspace, folder })); assert.equal(folder.changes, null);
  await writeFile(join(folder.path, 'b.txt'), (await text(folder.path, 'b.txt')).replace('b 7\n', 'b seven (thread)\n')); folder = await folders.inspect(folder);
  await writeFile(join(root, 'b.txt'), (await text(root, 'b.txt')).replace('b 7\n', 'b seven (person)\n'));
  const conflicted = state(root), mine = await text(root, 'b.txt');
  await assert.rejects(folders.accept(folder), error => error.status === 409 && error.conflicts[0] === 'b.txt');
  assert.deepEqual(state(root), conflicted); assert.equal(await text(root, 'b.txt'), mine, 'a conflict changes nothing');
  ({ folder } = await folders.prepare({ id: 'dm-one', workspace, folder })); assert.doesNotMatch(await text(folder.path, 'b.txt'), /<<<<<<</, 'a turn never starts with surprise markers');
  folder = (await folders.update(folder)).folder; assert.deepEqual(folder.conflicts, ['b.txt']); assert.match(await text(folder.path, 'b.txt'), /<<<<<<<[\s\S]*person[\s\S]*thread[\s\S]*>>>>>>>/);
  await assert.rejects(folders.accept(folder), /conflicts to resolve/);
  await writeFile(join(folder.path, 'b.txt'), (await text(folder.path, 'b.txt')).replace(/<{7}[\s\S]*>{7}[^\n]*\n/, 'b seven (both)\n')); folder = await folders.inspect(folder); assert.deepEqual(folder.conflicts, []);
  folder = (await folders.accept(folder)).folder; assert.match(await text(root, 'b.txt'), /b seven \(both\)/); assert.doesNotMatch(await text(root, 'b.txt'), /<<<<<<<|person\)/);

  // A copy something else deleted comes back with the member's work.
  await writeFile(join(folder.path, 'kept.txt'), 'kept\n'); folder = await folders.inspect(folder);
  await rm(folder.path, { recursive: true, force: true }); if (engine === 'worktree') git(root, 'worktree', 'prune');
  ({ folder } = await folders.prepare({ id: 'dm-one', workspace, folder })); assert.equal(await text(folder.path, 'kept.txt'), 'kept\n');
  // A repository the member created, and a commit on a branch of its own.
  await mkdir(join(folder.path, 'site')); git(join(folder.path, 'site'), 'init', '-q'); await writeFile(join(folder.path, 'site/page.html'), 'page');
  git(folder.path, 'switch', '-q', '-c', `member/${engine}`); git(folder.path, 'add', 'kept.txt'); git(folder.path, 'commit', '-qm', 'member'); const tip = git(root, 'rev-parse', `member/${engine}`);
  folder = await folders.inspect(folder); assert.ok(folder.changes.files.some(file => file.path === 'site' && file.status === 'repository'));
  assert.equal(git(folder.path, 'symbolic-ref', 'HEAD'), `refs/heads/member/${engine}`, 'the member stays on its branch'); assert.equal(git(root, 'rev-parse', `member/${engine}`), tip);
  assert.equal(git(root, 'log', '--format=%s', `main..member/${engine}`), 'member', 'its branch holds only its own commit');
  folder = (await folders.accept(folder)).folder; assert.equal(await text(root, 'site/page.html'), 'page'); assert.ok(existsSync(join(root, 'site/.git')));

  // Discard: the copy, its refs and Zit's changes go; the project stays.
  await writeFile(join(folder.path, 'unwanted.txt'), 'no\n'); folder = await folders.inspect(folder); const kept = state(root);
  await folders.remove(folder); await folders.remove(other); assert.equal(existsSync(folder.path), false); assert.equal(existsSync(join(root, 'unwanted.txt')), false); assert.deepEqual(state(root), kept);
  assert.equal(git(root, 'for-each-ref', 'refs/squad', 'refs/zit/changes'), '', 'nothing is left behind'); assert.equal(git(root, 'worktree', 'list').split('\n').length, 1);
  // Zit can't record a repository with no commits; Squad copies it whole on Accept.
  assert.deepEqual(logs.filter(line => !/site\/.*does not have a commit/.test(line)), []);
  console.log(`${engine}: copy, turns, two threads, Accept, conflict, restore and Discard passed.`);
}

async function refusals() {
  const folders = createThreadFolders({ home, zitPath: () => '' });
  const why = async workspace => (await folders.prepare({ id: 'dm-refused', workspace })).reason;
  const plain = join(home, 'plain'); await mkdir(plain); assert.match(await why(plain), /not a Git project/);
  const unborn = join(home, 'unborn'); await mkdir(unborn); git(unborn, 'init', '-q'); assert.match(await why(unborn), /no commits/);
  const root = await project(); await mkdir(join(root, 'dist')); assert.match(await why(join(root, 'dist')), /ignored/);
  await writeFile(join(root, '.gitmodules'), ''); assert.match(await why(root), /submodules/); await rm(join(root, '.gitmodules'));
  git(root, 'switch', '-qc', 'side'); await writeFile(join(root, 'gone.txt'), 'side\n'); git(root, 'commit', '-qam', 'side'); git(root, 'switch', '-q', 'main'); await writeFile(join(root, 'gone.txt'), 'main\n'); git(root, 'commit', '-qam', 'main');
  assert.throws(() => git(root, 'merge', 'side')); assert.match(await why(root), /merge is unfinished/); git(root, 'merge', '--abort');
  // Through a link, and with a broken Zit: a worktree is used.
  const alias = join(home, 'alias'); await symlink(root, alias); const lines = [];
  const broken = join(home, 'broken-zit'); await writeFile(broken, '#!/bin/sh\necho no >&2\nexit 1\n'); await chmod(broken, 0o755);
  const fallback = createThreadFolders({ home, zitPath: () => broken, log: line => lines.push(line) });
  const { folder } = await fallback.prepare({ id: 'dm-alias', workspace: alias }); assert.equal(folder.engine, 'worktree'); assert.match(lines[0], /using a git worktree/); assert.equal(pathInCopy(folder, alias), folder.path);
  const other = await project(); await writeFile(join(folder.path, 'x.txt'), 'x'); const waiting = await fallback.inspect(folder);
  await assert.rejects(fallback.prepare({ id: 'dm-alias', workspace: other, folder: waiting }), /haven't accepted/);
  await fallback.remove(waiting);
  const dotfiles = await realpath(await mkdtemp(join(tmpdir(), 'squad-thread-home-')));
  try { git(dotfiles, 'init', '-q'); git(dotfiles, 'commit', '-qm', 'x', '--allow-empty'); await mkdir(join(dotfiles, 'work')); assert.match((await createThreadFolders({ home: dotfiles, zitPath: () => '' }).prepare({ id: 'dm-home', workspace: join(dotfiles, 'work') })).reason, /home folder/); }
  finally { await rm(dotfiles, { recursive: true, force: true }); }
  console.log('Folders that can\'t have a copy say why; a failing Zit falls back to a git worktree.');
}

try { for (const engine of engines) await engineChecks(engine); await refusals(); }
finally { await rm(home, { recursive: true, force: true }); }

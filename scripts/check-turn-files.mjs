#!/usr/bin/env node
// Rewinding a chat puts back the files its turns changed, and only those
// (ADR-0350). Real git, real folders, no engine.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTurnFiles, filesToPutBack } from '../server/chats/turn-files.mjs';

const root = await realpath(await mkdtemp(join(tmpdir(), 'squad-turn-files-')));
const logs = [];
const make = (limits = {}) => createTurnFiles({ stateDir: join(root, 'state'), home: join(root, 'home'), limits, log: line => logs.push(line) });
const folder = async name => { const path = join(root, 'home', name); await mkdir(path, { recursive: true }); return path; };
const text = path => readFile(path, 'utf8').catch(() => null);
const turn = async (files, memberId, path, requestId, work) => { const end = await files.begin({ memberId, folder: path, requestId }); await work(); return end(); };
try {
  // The rule on its own.
  const step = rows => new Map(Object.entries(rows).map(([path, [from, to]]) => [path, { from, to }]));
  const today = rows => path => rows[path];
  let result = filesToPutBack([step({ a: ['1', '2'] }), step({ a: ['2', '3'], b: ['0', '1'] })], today({ a: '3', b: '1' }));
  assert.deepEqual([...result.back], [['a', { from: '3', to: '1' }], ['b', { from: '1', to: '0' }]]); assert.deepEqual(result.stay, []);
  assert.deepEqual(filesToPutBack([step({ a: ['1', '2'] })], today({ a: '9' })).stay, ['a'], 'changed since: stays');
  assert.deepEqual(filesToPutBack([step({ a: ['1', '2'] }), step({ a: ['7', '8'] })], today({ a: '8' })).stay, ['a'], 'changed by someone else between two turns: stays');
  assert.equal(filesToPutBack([step({ a: ['1', '2'] }), step({ a: ['2', '1'] })], today({ a: '1' })).back.size, 0, 'back where it was: nothing to do');

  const files = make(), work = await folder('work'), at = name => join(work, name);
  await writeFile(at('notes.md'), 'one\r\n'); await writeFile(at('mine.md'), 'mine'); await writeFile(at('gone.md'), 'keep me');
  await writeFile(at('.env'), 'SECRET=1'); await writeFile(at('.gitattributes'), '* text=auto eol=lf\n'); await writeFile(at('run.sh'), 'x'); await chmod(at('run.sh'), 0o755);
  assert.equal(await turn(files, 'ana', work, 'q1', async () => { await writeFile(at('notes.md'), 'two'); await mkdir(at('new dir')); await writeFile(at('new dir/é "x".txt'), 'new'); await rm(at('gone.md')); await chmod(at('run.sh'), 0o644); await writeFile(at('.env'), 'SECRET=2'); }), true);
  await turn(files, 'ana', work, 'q2', async () => { await writeFile(at('notes.md'), 'three'); await writeFile(at('mine.md'), 'member'); await writeFile(at('late.md'), 'late'); });
  await writeFile(at('mine.md'), 'the person'); await writeFile(at('person.md'), 'person');

  const second = await files.preview('ana', 'q2');
  assert.deepEqual(second.files.sort((a, b) => a.path < b.path ? -1 : 1), [{ path: 'late.md', change: 'removed' }, { path: 'notes.md', change: 'restored' }]);
  assert.deepEqual(second.stay, ['mine.md'], 'the person edited it after the turn');
  assert.equal(await text(at('notes.md')), 'three', 'looking changes nothing');
  assert.equal(await files.preview('ana', 'nobody'), null); assert.equal(await files.preview('ben', 'q2'), null); assert.equal(await files.preview('ana', ''), null);

  const first = await files.putBack('ana', { requestId: 'q1' });
  assert.equal(first.total, 5);
  assert.equal(await text(at('notes.md')), 'one\r\n', 'exact bytes, whatever .gitattributes says');
  assert.equal(await text(at('gone.md')), 'keep me'); assert.equal(await text(at('new dir/é "x".txt')), null); assert.equal(await text(at('late.md')), null);
  assert.ok((await stat(at('run.sh'))).mode & 0o100, 'executable again');
  assert.equal(await text(at('mine.md')), 'the person'); assert.equal(await text(at('person.md')), 'person'); assert.equal(await text(at('.env')), 'SECRET=2', 'secrets are left alone');
  assert.equal(await lstat(at('.git')).catch(() => null), null, 'nothing of ours in the folder');
  assert.ok(!execFileSync('git', ['--git-dir', join(root, 'state/turn-files/ana/git'), 'log', '--all', '--format=%H'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());

  // Undo, except where someone wrote meanwhile.
  await writeFile(at('gone.md'), 'edited after the rewind');
  const undone = await files.putBack('ana', { id: first.id });
  assert.deepEqual(undone.stay, ['gone.md']); assert.equal(await text(at('notes.md')), 'three'); assert.equal(await text(at('new dir/é "x".txt')), 'new'); assert.equal(await text(at('gone.md')), 'edited after the rewind');
  // And the same message can be rewound to again after an undo.
  assert.equal((await files.putBack('ana', { requestId: 'q2' })).files.find(item => item.path === 'notes.md').change, 'restored'); assert.equal(await text(at('notes.md')), 'two');
  await assert.rejects(files.putBack('ana', { requestId: 'nope' }), /no longer known/);

  // Never recorded: a git project, the home folder, a large folder.
  const project = await folder('project/app'); execFileSync('git', ['init', '-q', join(root, 'home/project')]);
  assert.equal(await turn(files, 'ana', project, 'p1', () => writeFile(join(project, 'a'), 'a')), false); assert.equal(await files.preview('ana', 'p1'), null);
  assert.equal(await turn(files, 'ana', join(root, 'home'), 'h1', () => {}), false);
  const big = await folder('big'); await Promise.all(Array.from({ length: 30 }, (_, index) => writeFile(join(big, `${index}`), 'x')));
  const small = make({ files: 20 }); assert.equal(await turn(small, 'big', big, 'b1', () => {}), false);
  assert.equal(await turn(files, 'ana', join(root, 'home/missing'), 'm1', () => {}), false);
  await symlink(work, join(root, 'home/link')); assert.equal(await turn(files, 'ana', join(root, 'home/link'), 'l1', () => writeFile(at('via-link'), 'x')), true);
  assert.equal((await files.preview('ana', 'l1')).folder, work);

  // A turn whose changes could not be read makes the rewind unknown, not partial.
  const fragile = await folder('fragile'), end = await files.begin({ memberId: 'cai', folder: fragile, requestId: 'f1' });
  await writeFile(join(fragile, 'secret'), 'x'); await chmod(join(fragile, 'secret'), 0o000);
  if (process.getuid?.() !== 0) { assert.equal(await end(), false); await chmod(join(fragile, 'secret'), 0o600); assert.equal(await files.preview('cai', 'f1'), null); }

  // Old turns go, and their saved copies with them.
  const few = make({ turns: 3 }), loop = await folder('loop');
  for (let index = 0; index < 7; index += 1) await turn(few, 'dan', loop, `t${index}`, () => writeFile(join(loop, 'n'), String(index)));
  assert.equal(await few.preview('dan', 't3'), null); assert.equal((await few.preview('dan', 't4')).total, 1);
  assert.equal(execFileSync('git', ['--git-dir', join(root, 'state/turn-files/dan/git'), 'for-each-ref'], { encoding: 'utf8' }).trim().split('\n').length, 6);

  // What it costs a message, in a folder at the size limit.
  const full = await folder('full'); await Promise.all(Array.from({ length: 950 }, (_, index) => writeFile(join(full, `${index}.txt`), `${index}`.repeat(3000))));
  const times = [];
  for (let index = 0; index < 4; index += 1) { const started = performance.now(); const finish = await files.begin({ memberId: 'eve', folder: full, requestId: `c${index}` }); times.push(Math.round(performance.now() - started)); assert.equal(await finish(), true); }
  console.log(`PASS turn files: only the turns' own files go back, edits by others stay, undo works, git and large folders are skipped. 950 files: first message ${times[0]} ms, then ${times.slice(1).join(', ')} ms.`);
} catch (error) { console.error(logs.join('\n')); throw error; }
finally { await rm(root, { recursive: true, force: true }); }

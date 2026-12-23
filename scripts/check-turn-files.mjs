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
// A busy machine can pass the real time limits, and Squad is then right to give up; these cases are not about speed.
const make = (limits = {}) => createTurnFiles({ stateDir: join(root, 'state'), home: join(root, 'home'), limits: { walkMs: 30_000, gitMs: 30_000, ...limits }, log: line => logs.push(line) });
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

  // What stands in a deleted file's place is the person's, and is never touched:
  // git can't see ignored files, other spellings or what is in a new folder.
  const nameless = await folder('case'); await writeFile(join(nameless, 'a'), ''); const oneCase = Boolean(await lstat(join(nameless, 'A')).catch(() => null));
  const inTheWay = {
    ignored: [d => rm(d('report.txt')).then(() => writeFile(d('.gitignore'), 'report.txt\n')), d => writeFile(d('report.txt'), 'mine'), ['report.txt'], { 'report.txt': 'mine', '.gitignore': null }],
    spelling: [d => rm(d('Readme.md')), d => writeFile(d('README.md'), 'mine'), oneCase ? ['Readme.md'] : [], { 'README.md': 'mine' }],
    'folder now a file': [d => rm(d('docs'), { recursive: true }), d => writeFile(d('docs'), 'mine'), ['docs/a.txt'], { docs: 'mine' }],
    'file now a folder': [d => rm(d('notes')), d => mkdir(d('notes')).then(() => writeFile(d('notes/p1.txt'), 'mine')).then(() => writeFile(d('notes/.env'), 'mine')), ['notes'], { 'notes/p1.txt': 'mine', 'notes/.env': 'mine' }],
    'folder now a link': [d => rm(d('docs'), { recursive: true }), d => symlink(nameless, d('docs')), ['docs/a.txt'], { 'docs/a': '' }],
    'secrets in a new folder': [d => rm(d('config')).then(() => mkdir(d('config'))).then(() => writeFile(d('config/a.json'), '{}')).then(() => writeFile(d('config/.env'), 'KEY=1')), () => {}, ['config', 'config/a.json'], { 'config/.env': 'KEY=1', 'config/a.json': '{}' }],
  };
  for (const [name, [byTurn, byPerson, stay, after]] of Object.entries(inTheWay)) {
    const place = await folder(`way ${name}`), d = item => join(place, item), member = `way-${Object.keys(inTheWay).indexOf(name)}`;
    await mkdir(d('docs')); for (const item of ['report.txt', 'Readme.md', 'docs/a.txt', 'notes', 'config']) await writeFile(d(item), 'old');
    assert.equal(await turn(files, member, place, 'w', () => byTurn(d)), true, name); await byPerson(d);
    assert.deepEqual((await files.preview(member, 'w')).stay.sort(), stay, `${name}: named before anything happens`);
    const result = await files.putBack(member, { requestId: 'w' });
    for (const [item, body] of Object.entries(after)) assert.equal(await text(d(item)), body, `${name}: ${item}`);
    if (result.id) await files.putBack(member, { id: result.id });
    for (const [item, body] of Object.entries(after)) if (body !== null) assert.equal(await text(d(item)), body, `${name}: ${item} after Undo`);
  }
  // The turn's own swaps do go back: a folder for a file, a new spelling, a link.
  const swap = await folder('swap'), sw = item => join(swap, item);
  await writeFile(sw('Plan.md'), 'old'); await writeFile(sw('data'), 'old'); await symlink('Plan.md', sw('link'));
  await turn(files, 'swap', swap, 's', async () => { await rm(sw('Plan.md')); await writeFile(sw('PLAN.md'), 'new'); await rm(sw('data')); await mkdir(sw('data/deep'), { recursive: true }); await writeFile(sw('data/deep/x'), 'new'); await rm(sw('link')); await writeFile(sw('link'), 'new'); });
  const swapped = await files.putBack('swap', { requestId: 's' }); assert.deepEqual(swapped.stay, []);
  assert.equal(await text(sw('data')), 'old'); assert.equal(await text(sw('Plan.md')), 'old'); assert.ok((await lstat(sw('link'))).isSymbolicLink());
  await files.putBack('swap', { id: swapped.id }); assert.equal(await text(sw('data/deep/x')), 'new'); assert.equal(await text(sw('PLAN.md')), 'new'); assert.equal(await text(sw('link')), 'new');
  // A folder that couldn't be saved first is unknown, not partly right.
  // A folder where git's lock goes makes the saving fail; a tiny time limit did not always.
  const late = await folder('late'), blocked = join(root, 'state/turn-files/fay/git/index.lock');
  await turn(files, 'fay', late, 'k1', () => writeFile(join(late, 'a'), '1')); assert.equal((await files.preview('fay', 'k1')).total, 1);
  await mkdir(blocked); const failures = logs.length; await files.begin({ memberId: 'fay', folder: late, requestId: 'k2' });
  assert.equal(logs.length, failures + 1, 'the folder was not saved'); await rm(blocked, { recursive: true });
  assert.equal(await files.preview('fay', 'k1'), null);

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

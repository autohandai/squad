// Squad never leaves a git lock in a repository it only reads.
//
// `git status` (and diff, which refreshes the index the same way) takes
// index.lock to save a refreshed index. Killed mid-call, by a timeout or by
// Squad quitting, it leaves that lock behind and the person's next commit
// fails. Twice on 2026-12-01 a check bridge's 5 s `git status` of its own
// checkout did exactly that under load. `--no-optional-locks` (or
// GIT_OPTIONAL_LOCKS=0) tells git not to write that optional refresh.
//
//   1. Guard: every git call in server/, server.mjs, daemon/ and src-tauri/
//      carries the flag or the variable; the guard is shown to catch a call
//      without it.
//   2. Kill: a repository whose index wants refreshing, `git status` killed
//      at many points, with and without the flag; with it no lock is left and
//      the index is never rewritten.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SAFE = /no-optional-locks|GIT_OPTIONAL_LOCKS/;
const CALL = /(?:spawnSync|spawn|execFileSync|execFile|exec|run)\(\s*["']git["']|Command::new\(\s*"git"\s*\)/g;

export function unguardedGitCalls(text) {
  const found = [];
  for (const match of text.matchAll(CALL)) {
    const window = text.slice(match.index, match.index + 400);
    if (!SAFE.test(window)) found.push(text.slice(0, match.index).split('\n').length);
  }
  return found;
}

const files = [];
const walk = directory => {
  for (const name of readdirSync(directory)) {
    if (['node_modules', 'target', 'gen', 'dist'].includes(name)) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(mjs|js|rs)$/.test(name)) files.push(path);
  }
};
walk(join(root, 'server')); walk(join(root, 'daemon', 'src')); walk(join(root, 'src-tauri', 'src'));
files.push(join(root, 'server.mjs'));

// 1. The guard, and its positive control.
assert.deepEqual(unguardedGitCalls(`const x = spawnSync("git", ["-C", dir, "status"], {});`), [1], 'the guard catches an unflagged call');
assert.deepEqual(unguardedGitCalls(`spawnSync("git", ["--no-optional-locks", "-C", dir, "status"]);`), []);
const offenders = files.flatMap(path => unguardedGitCalls(readFileSync(path, 'utf8')).map(line => `${relative(root, path)}:${line}`));
assert.deepEqual(offenders, [], `git calls without --no-optional-locks or GIT_OPTIONAL_LOCKS=0:\n${offenders.join('\n')}`);
console.log(`ok   guard: ${files.length} files, every git call reads without optional locks`);

// 2. Killed mid-status.
const repo = await mkdtemp(join(tmpdir(), 'squad-git-locks-'));
const env = { PATH: process.env.PATH, HOME: repo, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'F', GIT_AUTHOR_EMAIL: 'f@example.test', GIT_COMMITTER_NAME: 'F', GIT_COMMITTER_EMAIL: 'f@example.test' };
const git = args => spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
try {
  for (let folder = 0; folder < 20; folder++) {
    await mkdir(join(repo, `d${folder}`));
    await Promise.all(Array.from({ length: 300 }, (_, index) => writeFile(join(repo, `d${folder}`, `f${index}.txt`), `${folder}-${index}\n`)));
  }
  assert.equal(git(['init', '-q']).status, 0);
  assert.equal(git(['add', '-A']).status, 0);
  assert.equal(git(['commit', '-qm', 'fixture']).status, 0);
  const lock = join(repo, '.git', 'index.lock'), index = join(repo, '.git', 'index');
  // Every file looks changed to git's stat cache, so a status wants to save a refreshed index.
  // An older time each round, so the cached stat differs and isn't "racy".
  let round = 0;
  const stale = async () => { round += 1; spawnSync('find', ['.', '-path', './.git', '-prune', '-o', '-type', 'f', '-exec', 'touch', '-t', `20200101${String(round % 24).padStart(2, '0')}${String(round % 60).padStart(2, '0')}`, '{}', '+'], { cwd: repo }); };
  const killed = async (args, delay) => {
    await stale();
    const before = statSync(index).mtimeMs;
    const child = spawn('git', args, { cwd: repo, env, stdio: 'ignore' });
    const exited = new Promise(done => child.once('exit', done));
    await new Promise(done => setTimeout(done, delay));
    child.kill('SIGKILL');
    await exited;
    const left = existsSync(lock);
    if (left) await rm(lock);
    return { left, rewritten: statSync(index).mtimeMs !== before };
  };
  const delays = Array.from({ length: 24 }, (_, step) => 2 + step * 6);
  const plain = [], flagged = [];
  for (const delay of delays) plain.push(await killed(['status', '--porcelain'], delay));
  for (const delay of delays) flagged.push(await killed(['--no-optional-locks', 'status', '--porcelain'], delay));
  const count = (rows, key) => rows.filter(row => row[key]).length;
  console.log(`     plain status, killed at ${delays[0]}–${delays.at(-1)} ms: ${count(plain, 'left')} of ${delays.length} left index.lock, ${count(plain, 'rewritten')} rewrote the index`);
  console.log(`     --no-optional-locks status, killed the same way: ${count(flagged, 'left')} left index.lock, ${count(flagged, 'rewritten')} rewrote the index`);
  // Whether a kill lands in the lock's window is chance; the watch below is the positive control.
  assert.equal(count(flagged, 'left'), 0, 'a flagged status left index.lock');
  assert.equal(count(flagged, 'rewritten'), 0, 'a flagged status wrote the index');
  console.log('ok   killed: with the flag, no lock is left and the index is never written');
  // The kill rarely lands inside the lock's short window, so also watch for
  // the lock itself: a plain status takes it (what a kill can strand), a
  // flagged one never does.
  const { watch } = await import('node:fs');
  const takesLock = async args => {
    await stale();
    let seen = false;
    const watcher = watch(join(repo, '.git'), (event, name) => { if (name === 'index.lock') seen = true; });
    spawnSync('git', args, { cwd: repo, env, stdio: 'ignore' });
    await new Promise(done => setTimeout(done, 100));
    watcher.close();
    return seen;
  };
  const plainLocks = [], flaggedLocks = [];
  for (let attempt = 0; attempt < 5; attempt++) { plainLocks.push(await takesLock(['status', '--porcelain'])); flaggedLocks.push(await takesLock(['--no-optional-locks', 'status', '--porcelain'])); }
  console.log(`     watched: a plain status took index.lock ${plainLocks.filter(Boolean).length} of 5 times, a flagged one ${flaggedLocks.filter(Boolean).length} of 5`);
  assert.ok(plainLocks.some(Boolean), 'positive control: a plain status takes index.lock');
  assert.ok(!flaggedLocks.some(Boolean), 'a flagged status took index.lock');
  console.log('ok   watched: only a plain status takes the lock a kill could leave behind');
} finally { await rm(repo, { recursive: true, force: true }); }
console.log('PASS git read locks');

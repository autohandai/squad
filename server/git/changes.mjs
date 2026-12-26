// What is uncommitted in a folder, as a patch another agent can review
// (ADR-0359). Reads only: no index, branch or file is touched.
import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { isPrivateFile } from './private-files.mjs';

const FILES = 200, UNTRACKED_SHOWN = 40, UNTRACKED_BYTES = 200_000;
export const PATCH_CHARS = 120_000;

function git(cwd, args, ok = [0]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  return new Promise((done, failed) => execFile('git', ['--no-optional-locks', '-c', `core.hooksPath=${devNull}`, '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args],
    { cwd, env: { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }, timeout: 20_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
    (error, stdout, stderr) => (!error || ok.includes(error.code) ? done(stdout) : failed(new Error(String(stderr || error.message).trim().split('\n').at(-1).slice(0, 300))))));
}
const names = (text) => text.split('\0').filter(Boolean);
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all'];

/** `file` limits it to one path. Everything is relative to `folder`. */
export async function folderChanges(folder, { file = '', limit = PATCH_CHARS } = {}) {
  let head = 'HEAD';
  try { await git(folder, ['rev-parse', '--is-inside-work-tree']); } catch { throw Object.assign(new Error('This folder is not a Git project, so its changes can\'t be listed.'), { status: 409 }); }
  try { await git(folder, ['rev-parse', '--verify', 'HEAD^{commit}']); } catch { head = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; }
  const only = ['--', file ? `:(literal)${file}` : '.'];
  const [stats, untracked, branch] = await Promise.all([
    git(folder, ['diff', '--relative', '--numstat', '-z', ...DIFF, head, ...only]).then(names),
    git(folder, ['ls-files', '--others', '--exclude-standard', '-z', ...only]).then(names),
    git(folder, ['branch', '--show-current']).then((text) => text.trim()),
  ]);
  const files = [
    ...stats.map((row) => { const [additions, deletions, ...path] = row.split('\t'); return { path: path.join('\t'), status: 'changed', additions: Number(additions) || 0, deletions: Number(deletions) || 0, ...(additions === '-' ? { binary: true } : {}) }; }),
    ...untracked.map((path) => ({ path, status: 'new' })),
  ].map((row) => (isPrivateFile(row.path) ? { ...row, withheld: 'May hold secrets' } : row));
  const shown = files.filter((row) => row.status === 'changed' && !row.withheld).map((row) => `:(literal)${row.path}`).slice(0, FILES);
  let patch = shown.length ? await git(folder, ['diff', '--relative', ...DIFF, head, '--', ...shown]) : '';
  for (const row of files.filter((item) => item.status === 'new' && !item.withheld).slice(0, UNTRACKED_SHOWN)) {
    if (patch.length > limit) break;
    // Exit code 1 only says the two differ.
    const added = await git(folder, ['diff', '--no-index', ...DIFF, '--', devNull, row.path], [0, 1]).catch(() => '');
    if (added.length <= UNTRACKED_BYTES) patch += added; else row.note = 'Too large to show';
  }
  const truncated = patch.length > limit || files.length > FILES;
  return { branch, files: files.slice(0, FILES), total: files.length, patch: patch.slice(0, limit), truncated };
}

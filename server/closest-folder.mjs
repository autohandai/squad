// A mistyped folder (ADR-0362): "~/code/dar-web-cli" when only "dark-web-cli"
// is there. Only one name may be close, and everything else in the path must
// exist, so a guess is never a choice between two folders.
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';

/** Letters to add, drop, change or swap to turn one name into the other. */
export function typos(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) {
    rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
  }
  return rows[a.length][b.length];
}

const isFolder = async (path) => (await stat(path).catch(() => null))?.isDirectory() === true;

/** The one folder this missing path most likely means, or "". Never looks outside `home`. */
export async function closestFolder(path, home) {
  const root = resolve(home), wanted = resolve(path);
  if (!wanted.startsWith(root + sep) || await isFolder(wanted)) return '';
  let missing = wanted;
  while (!(await isFolder(dirname(missing)))) { missing = dirname(missing); if (!missing.startsWith(root + sep)) return ''; }
  const name = basename(missing).toLowerCase(), allowed = name.length < 4 ? 0 : name.length < 8 ? 1 : 2;
  const near = (await readdir(dirname(missing), { withFileTypes: true }).catch(() => [])).filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, off: typos(name, entry.name.toLowerCase()) })).filter((entry) => entry.off <= allowed).sort((a, b) => a.off - b.off);
  if (!near.length || near[1]?.off === near[0].off) return '';
  const found = join(dirname(missing), near[0].name, wanted.slice(missing.length));
  return await isFolder(found) ? found : '';
}

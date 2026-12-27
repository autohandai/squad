// What's new, once after each update (ADR-0366). The words are the
// "### Highlights" of this version in the changelog the app ships with, so it
// works offline and nobody has to publish anything. It is one more item in
// the announcements feed and opens in the same dialog.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const PREFIX = 'whats-new-';
const MOST = 5;

/** The body of one `## [version]` section of a changelog. */
export function changelogSection(text, heading) {
  if (!text) return '';
  const wanted = heading.toLowerCase(), body = [];
  let collecting = false;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^## \[?([^\]]+?)\]?(?:\s+-\s+.*)?$/);
    if (match) {
      if (collecting) break;
      collecting = match[1].trim().toLowerCase() === wanted;
    } else if (collecting) body.push(line);
  }
  return body.join('\n').trim();
}

const plain = text => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim();

/** `- **Title.** The rest` as { title, description }; a bullet without a bold sentence first is only a description. */
function bullets(section, name) {
  const lines = section.split('\n'), found = [];
  const start = lines.findIndex(line => line.trim().toLowerCase() === `### ${name}`);
  if (start < 0) return found;
  for (const line of lines.slice(start + 1)) {
    if (/^###? /.test(line)) break;
    if (/^- /.test(line)) found.push(line.slice(2));
    else if (found.length && line.trim()) found[found.length - 1] += ` ${line.trim()}`;
  }
  return found.map(text => {
    const lead = text.match(/^\*\*([^*]+[.?!])\*\*\s*(.*)$/s);
    return lead ? { title: plain(lead[1]).replace(/\.$/, ''), description: plain(lead[2]).slice(0, 400) } : { title: '', description: plain(text).slice(0, 400) };
  });
}

/** What the dialog lists: the written highlights, or the first changes when a version has none. */
export function highlightsOf(changelog, version) {
  const section = changelogSection(changelog, version);
  const written = bullets(section, 'highlights');
  return (written.length ? written : ['added', 'changed', 'fixed'].flatMap(name => bullets(section, name))).slice(0, MOST);
}

const RELEASE = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/;
/** Is `version` a finished release newer than `seen`? A nightly never is: it would ask every day. */
export function newerRelease(version, seen) {
  const now = RELEASE.exec(version), before = RELEASE.exec(seen || '');
  if (!now || now[4]) return false;
  if (!before) return true;
  for (const part of [1, 2, 3]) if (now[part] !== before[part]) return Number(now[part]) > Number(before[part]);
  return Boolean(before[4]);
}

/**
 * Read once, when Squad starts: a Squad that has no data yet is a new
 * install, and nothing is new to it. Only an installed build has
 * APP_INFO.json, so a checkout never announces itself.
 */
export function createWhatsNew({ file, hasSquad, version, rootDir }) {
  let seen = '', highlights = [];
  const save = () => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${JSON.stringify({ seen })}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  try { seen = String(JSON.parse(readFileSync(file, 'utf8')).seen || ''); } catch { /* the first start with this file */ }
  const info = join(rootDir, 'APP_INFO.json');
  if (existsSync(info)) {
    try {
      if (!seen && !hasSquad) { seen = version; save(); }
      if (newerRelease(version, seen)) highlights = highlightsOf(JSON.parse(readFileSync(info, 'utf8')).changelog, version);
    } catch { highlights = []; /* never in the way of starting */ }
  }
  const id = `${PREFIX}${version.replace(/[^\w-]/g, '-')}`;
  return {
    item: () => highlights.length && newerRelease(version, seen)
      ? { id, title: `What’s new in Squad ${version}`, description: 'Squad was updated. Here is what you can do now.', placement: 'modal', ctaLabel: '', ctaUrl: '', steps: [], highlights } : null,
    owns: value => value.startsWith(PREFIX),
    dismiss() { seen = version; save(); },
  };
}

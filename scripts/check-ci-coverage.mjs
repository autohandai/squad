#!/usr/bin/env node
// What CI runs, from ci.yml and from `bun run ci`, and how much of it is inside
// the guard (ADR-0302). Reads files only.
//   --list            prints the gate
//   --write-baseline  records today's unguarded scripts as "unread"
// It reports the baseline and fails only on an entry that isn't in it.
// "unread" means nobody has read what the script starts: it isn't cleared.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const read = (path) => readFileSync(path, 'utf8');
const scripts = JSON.parse(read('package.json')).scripts, workflow = read('.github/workflows/ci.yml');

// { "<script>": { "why": ["<finding>"], "status": "unread" | "<reason, after reading it>" } }
const BASELINE = 'scripts/ci-coverage-baseline.json';
const baseline = existsSync(BASELINE) ? JSON.parse(read(BASELINE)) : {};

const named = new Set([...workflow.matchAll(/bun run ([\w:.-]+)/g)].map((match) => match[1]));
const unknown = [...named].filter((name) => !scripts[name]);
assert.deepEqual(unknown, [], 'ci.yml names package scripts that do not exist');
const commands = new Map();
function expand(command, from, seen = new Set()) {
  for (const [, name] of command.matchAll(/bun run ([\w:.-]+)/g)) if (scripts[name] && !seen.has(name)) { seen.add(name); expand(scripts[name], name, seen); }
  for (const [, wrapper, file] of command.matchAll(/node (?:--[\w=./-]+ )*(scripts\/hermetic-run\.mjs )?(scripts\/[\w./-]+\.mjs)/g)) add(file, Boolean(wrapper), from);
  for (const [, config] of command.matchAll(/--config[ =](\S+)/g)) for (const [, spec] of read(config).matchAll(/['"]([\w-]+\.spec\.mjs)['"]/g)) add(`e2e/${spec}`, false, from);
}
function add(file, wrapped, from) { const row = commands.get(file) || { wrapped: true, from: new Set() }; row.wrapped &&= wrapped; row.from.add(from); commands.set(file, row); }
for (const name of named) expand(scripts[name], name, new Set([name]));
expand(workflow.replace(/bun run [\w:.-]+/g, ''), 'ci.yml'); expand(scripts.ci, 'ci', new Set(['ci']));
const missing = [...commands.keys()].filter((file) => !existsSync(file));
assert.deepEqual(missing, [], 'CI runs files that do not exist');

function closure(start) {
  const seen = new Set(), open = [start];
  while (open.length) {
    const file = open.pop(); if (seen.has(file)) continue; seen.add(file);
    for (const [, target] of read(file).matchAll(/(?:from\s*|import\s*\(\s*|import\s+|new URL\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const path = normalize(join(dirname(file), target)); if (existsSync(path) && statSync(path).isFile()) open.push(path);
    }
  }
  return [...seen];
}
// Guarded: the script takes a starting function from the helper, by import,
// and calls it. Taking something else from the same file (`until`), naming a
// function of its own `startBridge`, or mentioning one in a comment is not.
const HELPER = /(?:^|\/)lib\/(?:hermetic|reliability-browser|mobile-fixture|dream-browser-fixture|supervised-bridge)\.mjs$/;
const STARTERS = ['spawnBridge', 'startBridge', 'startMobileFixture', 'startDreamBridge', 'startSupervisedBridge', 'runHermetic'];
export function usesGuard(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    // Code inside a string is a fixture's, not this script's.
    .replace(/`(?:[^`\\]|\\[\s\S])*`/g, '``');
  const taken = new Map();
  const take = (names, from) => { if (HELPER.test(from)) for (const part of names.split(',')) { const [name, alias] = part.trim().split(/\s+as\s+|\s*:\s*/); if (STARTERS.includes(name)) taken.set(alias || name, name); } };
  for (const [, names, from] of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) take(names, from);
  for (const [, names, from] of code.matchAll(/\{([^{}]*)\}\s*=\s*await\s+import\(\s*['"]([^'"]+)['"]/g)) take(names, from);
  const body = code.replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"]/g, '');
  return [...taken.keys()].some((name) => new RegExp(`(?<![\\w.])${name}\\(`).test(body) && !new RegExp(`function\\s+${name}\\(`).test(body));
}
// In a data file: sample code in this one would count as this script's own.
for (const { guarded, source } of JSON.parse(read('scripts/ci-coverage-samples.json'))) assert.equal(usesGuard(source), guarded, `usesGuard: ${source.slice(0, 90)}`);

const found = {}, gate = [];
for (const [file, { wrapped, from }] of [...commands].sort()) {
  const sources = closure(file).filter((path) => !/lib\/hermetic/.test(path)).map((path) => [path, read(path)]);
  const guarded = wrapped || sources.some(([path, source]) => /^(scripts|e2e)\//.test(path) && !HELPER.test(path) && usesGuard(source));
  const starts = sources.filter(([, source]) => /child_process|@anthropic-ai\/claude-agent-sdk|@autohandai\/agent-sdk/.test(source)).map(([path]) => path);
  // Engine modules count even when they start nothing themselves.
  const engine = sources.some(([path]) => /^server\/(harness\/|sdk-sessions|ownership\/(engine-child|broker)|project-observer-review)/.test(path));
  const callerEnv = !wrapped && sources.some(([path, source]) => /^(scripts|e2e)\//.test(path) && /\.\.\.process\.env/.test(source));
  const why = [!guarded && engine && 'loads engine code in its own process', !guarded && !engine && starts.length && 'starts programs outside the guard', callerEnv && 'gives a program the caller environment'].filter(Boolean);
  gate.push(`${guarded ? 'guarded' : starts.length ? 'starts programs' : 'no programs'}  ${file}  [${[...from].join(', ')}]${why.length ? `  ${why.join('; ')}` : ''}`);
  if (why.length) found[file] = why;
}
if (process.argv.includes('--list')) console.log(gate.join('\n'));
if (process.argv.includes('--write-baseline')) {
  writeFileSync(BASELINE, `${JSON.stringify(Object.fromEntries(Object.entries(found).map(([file, why]) => [file, { why, status: baseline[file]?.status || 'unread' }])), null, 2)}\n`);
  console.log(`wrote ${BASELINE}: ${Object.keys(found).length}`); process.exit(0);
}
const fresh = Object.entries(found).flatMap(([file, why]) => why.filter((one) => !baseline[file]?.why?.includes(one)).map((one) => `${file}: ${one}`));
const stale = Object.entries(baseline).flatMap(([file, { why }]) => why.filter((one) => !found[file]?.includes(one)).map((one) => `${file}: ${one}`));
const unread = Object.entries(baseline).filter(([, { status }]) => status === 'unread').map(([file]) => file);
if (unread.length) console.log(`check-ci-coverage: ${unread.length} scripts outside the guard are UNREAD, not cleared: ${unread.join(', ')}`);
assert.deepEqual(fresh, [], 'new scripts outside the guard: use scripts/lib/hermetic.mjs or scripts/hermetic-run.mjs');
assert.deepEqual(stale, [], `fixed or gone: remove from ${BASELINE} so it can't come back unseen`);
console.log(`check-ci-coverage: ok (${commands.size} scripts CI runs, ${Object.keys(found).length} in the baseline, none new)`);

#!/usr/bin/env node
// The macOS publication gate (ADR-0307). Checks the exact files a release
// uploads, and writes what it accepted, by SHA-256, to a trust record the
// publish job requires.
//
//   verify-macos-release.mjs desktop  --dmg <file> --arch <arch> --team <id> --record <json>
//   verify-macos-release.mjs portable --dir <release dir> --version <v> --os darwin --arch <arch> --team <id> --record <json>
//   verify-macos-release.mjs publish  --dir <release/publish>
//
// Nothing here can be told to accept an ad-hoc or unnotarized file.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCodesignDisplay } from './lib/macos-signing.mjs';
import { APP_IDENTIFIER, APP_NAME, APP_EXECUTABLES, APP_POLICY, SHARE_EXECUTABLE, LOOSE_BINARIES, PORTABLE_POLICY, machOFiles, tool } from './lib/macos-release-policy.mjs';

const lastLine = (result) => `${result.stdout}${result.stderr}`.trim().split('\n').at(-1) || `exit ${result.status}`;

export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function entitlementsOf(path, run) {
  const result = run('/usr/bin/codesign', ['-d', '--entitlements', ':-', path]);
  if (result.status !== 0) return null;
  // A key set to false grants nothing; every other value counts.
  return [...result.stdout.matchAll(/<key>([^<]+)<\/key>(?!\s*<false\s*\/>)/g)].map((match) => match[1]).sort();
}

/** Signature problems of one Mach-O, against its rule. `null` rule = undecided. */
export function checkExecutable(path, label, rule, team, run) {
  if (!rule) return [`${label} is not in the macOS release policy (scripts/lib/macos-release-policy.mjs).`];
  const problems = [];
  const strict = run('/usr/bin/codesign', ['--verify', '--strict', path]);
  if (strict.status !== 0) problems.push(`${label} fails strict verification: ${lastLine(strict)}`);
  const display = run('/usr/bin/codesign', ['-dvvv', path]);
  const signature = parseCodesignDisplay(`${display.stdout}${display.stderr}`);
  if (signature.adhoc || !signature.teamId) problems.push(`${label} is ad-hoc or unsigned.`);
  else if (signature.teamId !== team) problems.push(`${label} is signed by team ${signature.teamId}, not ${team}.`);
  if (!signature.developerId) problems.push(`${label} is not signed with a Developer ID Application certificate.`);
  if (!signature.hardenedRuntime) problems.push(`${label} is missing the hardened runtime.`);
  if (!signature.timestamped) problems.push(`${label} has no secure timestamp.`);
  if (rule.identifier && signature.identifier !== rule.identifier) problems.push(`${label} has identifier ${signature.identifier || 'none'}, not ${rule.identifier}.`);
  const entitlements = entitlementsOf(path, run);
  if (!entitlements) problems.push(`${label}: entitlements could not be read.`);
  else for (const key of entitlements) if (!rule.entitlements.includes(key)) problems.push(`${label} carries ${key}, which its policy does not allow.`);
  if (label === SHARE_EXECUTABLE && entitlements) {
    for (const key of rule.entitlements) if (!entitlements.includes(key)) problems.push(`${label} is missing ${key}.`);
  }
  return problems;
}

async function checkTree(root, policy, team, run, required) {
  const problems = [];
  const found = await machOFiles(root);
  for (const path of found) problems.push(...checkExecutable(join(root, path), path, policy[path], team, run));
  for (const path of required) if (!found.includes(path)) problems.push(`${path} is missing.`);
  return { problems, found };
}

// An "accepted" that came from Gatekeeper being off, or from a local rule, has
// a different source line.
function gatekeeper(label, args, run) {
  const result = run('/usr/sbin/spctl', ['--assess', '--verbose=4', ...args]);
  const text = `${result.stdout}${result.stderr}`;
  if (result.status === 0 && /: accepted$/m.test(text) && /^source=Notarized Developer ID$/m.test(text) && !/override=/.test(text)) return [];
  return [`Gatekeeper does not accept ${label} as "Notarized Developer ID": ${text.trim().replace(/\n/g, '; ') || `exit ${result.status}`}`];
}

function stapled(label, path, run) {
  const result = run('/usr/bin/xcrun', ['stapler', 'validate', path]);
  return result.status === 0 ? [] : [`${label} has no valid stapled notarization ticket: ${lastLine(result)}`];
}

export async function verifyApp(app, { team, run = tool }) {
  const problems = [];
  const strict = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  if (strict.status !== 0) problems.push(`The app fails deep strict verification: ${lastLine(strict)}`);
  const display = run('/usr/bin/codesign', ['-dvvv', app]);
  const identifier = parseCodesignDisplay(`${display.stdout}${display.stderr}`).identifier;
  if (identifier !== APP_IDENTIFIER) problems.push(`The app identifier is ${identifier || 'missing'}, not ${APP_IDENTIFIER}.`);
  const tree = await checkTree(app, APP_POLICY, team, run, [...Object.keys(APP_EXECUTABLES), SHARE_EXECUTABLE]);
  problems.push(...tree.problems, ...gatekeeper('the app', ['--type', 'execute', app], run), ...stapled('The app', app, run));
  return { problems, checked: tree.found.length };
}

export async function verifyDmg(dmg, { team, run = tool }) {
  const problems = [];
  const strict = run('/usr/bin/codesign', ['--verify', '--strict', dmg]);
  if (strict.status !== 0) problems.push(`The disk image fails strict verification: ${lastLine(strict)}`);
  const display = run('/usr/bin/codesign', ['-dvvv', dmg]);
  const signature = parseCodesignDisplay(`${display.stdout}${display.stderr}`);
  if (signature.adhoc || signature.teamId !== team || !signature.developerId) problems.push(`The disk image is not signed by team ${team} with Developer ID.`);
  if (!signature.timestamped) problems.push('The disk image has no secure timestamp.');
  problems.push(...gatekeeper('the disk image', ['--type', 'open', '--context', 'context:primary-signature', dmg], run), ...stapled('The disk image', dmg, run));
  const mount = await mkdtemp(join(tmpdir(), 'squad-gate-'));
  let checked = 0;
  const attached = run('/usr/bin/hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount]);
  try {
    if (attached.status !== 0) problems.push(`The disk image does not mount: ${lastLine(attached)}`);
    else {
      const extra = (await readdir(mount)).filter((name) => !name.startsWith('.') && ![APP_NAME, 'Applications'].includes(name));
      if (extra.length) problems.push(`The disk image holds unexpected files: ${extra.join(', ')}.`);
      const app = join(mount, APP_NAME);
      if (!(await lstat(app).catch(() => null))?.isDirectory()) problems.push(`The disk image does not hold ${APP_NAME}.`);
      else {
        const result = await verifyApp(app, { team, run });
        problems.push(...result.problems);
        checked = result.checked;
      }
    }
  } finally {
    if (attached.status === 0) run('/usr/bin/hdiutil', ['detach', mount, '-force']);
    await rm(mount, { recursive: true, force: true });
  }
  return { problems, checked };
}

// A bare executable or a .tar.gz cannot be stapled; Apple's ticket for its
// code hash is looked up online instead.
function notarizedOnline(path, label, run) {
  const result = run('/usr/bin/codesign', ['--verify', '--strict', '--check-notarization', '-R=notarized', path]);
  return result.status === 0 ? [] : [`${label} is not notarized: ${lastLine(result)}`];
}

export async function verifyPortable({ dir, archive, version, os, arch, team, run = tool }) {
  const problems = [];
  let checked = 0;
  for (const name of LOOSE_BINARIES) {
    const label = `${name}-${version}-${os}-${arch}`;
    const path = join(dir, label);
    if (!(await lstat(path).catch(() => null))?.isFile()) { problems.push(`${label} is missing.`); continue; }
    problems.push(...checkExecutable(path, label, PORTABLE_POLICY[`bin/${name}`], team, run), ...notarizedOnline(path, label, run));
    checked += 1;
  }
  const scratch = await mkdtemp(join(tmpdir(), 'squad-gate-portable-'));
  try {
    const extracted = run('/usr/bin/tar', ['-xzf', archive, '-C', scratch]);
    const root = join(scratch, `autohand-squad-${version}-${os}-${arch}`);
    if (extracted.status !== 0 || !(await lstat(root).catch(() => null))?.isDirectory()) problems.push(`The portable archive does not hold ${basename(root)}: ${lastLine(extracted)}`);
    else {
      const tree = await checkTree(root, PORTABLE_POLICY, team, run, LOOSE_BINARIES.map((name) => `bin/${name}`));
      problems.push(...tree.problems);
      for (const path of tree.found) problems.push(...notarizedOnline(join(root, path), path, run));
      checked += tree.found.length;
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
  return { problems, checked };
}

async function writeRecord(path, { os, arch, team, kind, files, checked }) {
  const assets = [];
  for (const file of files) assets.push({ name: basename(file), sha256: await sha256(file) });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ os, arch, kind, trust: 'notarized', team, executablesChecked: checked, assets }, null, 2)}\n`);
}

const isMacAsset = (name) => /\.dmg$/i.test(name) || (/(?:^|-)(?:darwin|macos)-/.test(name) && !/\.(?:txt|json|md)$/.test(name));

/** Every macOS file about to be published must be one the gate accepted, byte for byte. */
export async function verifyPublishSet(dir, { arches = ['arm64', 'x64'] } = {}) {
  const names = (await readdir(dir)).sort();
  const accepted = new Map();
  const problems = [];
  const kinds = new Set();
  for (const name of names.filter((item) => /^trust-.*\.json$/.test(item))) {
    const record = JSON.parse(await readFile(join(dir, name), 'utf8'));
    if (record.os !== 'darwin') continue;
    if (record.trust !== 'notarized') { problems.push(`${name} does not record a notarized build.`); continue; }
    kinds.add(`${record.kind}/${record.arch}`);
    for (const asset of record.assets || []) accepted.set(asset.name, asset.sha256);
  }
  for (const arch of arches) for (const kind of ['desktop', 'portable']) if (!kinds.has(`${kind}/${arch}`)) problems.push(`There is no macOS ${kind} trust record for ${arch}.`);
  const assets = names.filter(isMacAsset);
  for (const name of assets) {
    if (!accepted.has(name)) problems.push(`${name} was never accepted by the macOS release gate.`);
    else if (accepted.get(name) !== await sha256(join(dir, name))) problems.push(`${name} changed after the macOS release gate accepted it.`);
  }
  for (const name of accepted.keys()) if (!names.includes(name)) problems.push(`${name} passed the gate but is not in the publish set.`);
  return { problems, assets };
}

function finish(problems, message) {
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(message);
}

async function main([mode, ...rest]) {
  const option = (name) => { const index = rest.indexOf(`--${name}`); const value = index >= 0 ? rest[index + 1] : ''; if (!value) throw new Error(`--${name} is required.`); return value; };
  if (mode === 'publish') {
    const { problems, assets } = await verifyPublishSet(resolve(option('dir')));
    return finish(problems, `OK: all ${assets.length} macOS assets are the exact files the release gate accepted as notarized.`);
  }
  if (process.platform !== 'darwin') throw new Error('The macOS release gate needs a Mac.');
  const team = option('team');
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error('--team must be a 10-character Apple team id.');
  const record = resolve(option('record'));
  await rm(record, { force: true });
  if (mode === 'desktop') {
    const dmg = resolve(option('dmg'));
    const arch = option('arch');
    const { problems, checked } = await verifyDmg(dmg, { team });
    if (!problems.length) await writeRecord(record, { os: 'darwin', arch, team, kind: 'desktop', files: [dmg], checked });
    return finish(problems, `OK: ${basename(dmg)} and the app in it are notarized and stapled; ${checked} executables checked.`);
  }
  if (mode === 'portable') {
    const dir = resolve(option('dir')), version = option('version'), os = option('os'), arch = option('arch');
    const archive = join(dir, `autohand-squad-${version}-${os}-${arch}.tar.gz`);
    const { problems, checked } = await verifyPortable({ dir, archive, version, os, arch, team });
    if (!problems.length) await writeRecord(record, { os, arch, team, kind: 'portable', files: [archive, ...LOOSE_BINARIES.map((name) => join(dir, `${name}-${version}-${os}-${arch}`))], checked });
    return finish(problems, `OK: the portable archive and five commands are signed and notarized; ${checked} executables checked.`);
  }
  throw new Error('Usage: verify-macos-release.mjs desktop|portable|publish …');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.error(`::error::${error.message.split('\n').join('\n::error::')}`); process.exitCode = 1; }
}

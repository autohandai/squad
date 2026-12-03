#!/usr/bin/env node
// Verifies Squad Share.appex inside a built Squad (ADR-0323):
//
//   node scripts/verify-share-extension.mjs "<Autohand Squad.app>" [--team ABCDE12345] [--allow-adhoc]
//
// The extension must be in Contents/PlugIns, named <app id>.share, a
// com.apple.share-services extension, and still carry its sandbox and
// network entitlements after Tauri signed the outer app (an extension
// without App Sandbox is never loaded). A release build must also carry the
// release team, a Developer ID certificate, the hardened runtime and a
// secure timestamp, the same terms notarization holds the app to.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCodesignDisplay } from './lib/macos-signing.mjs';
import { SHARE_EXTENSION } from './build-share-extension.mjs';

const REQUIRED_ENTITLEMENTS = ['com.apple.security.app-sandbox', 'com.apple.security.network.client'];

function tool(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return { ok: result.status === 0, output: `${result.stdout || ''}${result.stderr || ''}`.trim(), stdout: result.stdout || '' };
}

const plistValue = (path, key) => tool('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path]).stdout.trim();

export function verifyShareExtension(app, { team = '', allowAdhoc = false, log = console.log } = {}) {
  if (process.platform !== 'darwin') throw new Error('Share extension verification needs macOS codesign.');
  const appex = join(resolve(app), 'Contents', 'PlugIns', SHARE_EXTENSION.bundleName);
  const problems = [];
  if (!existsSync(appex)) throw new Error(`${SHARE_EXTENSION.bundleName} is missing from ${app}/Contents/PlugIns.`);
  const appId = plistValue(join(resolve(app), 'Contents', 'Info.plist'), 'CFBundleIdentifier');
  const info = join(appex, 'Contents', 'Info.plist');
  if (plistValue(info, 'CFBundleIdentifier') !== `${appId}.share`) problems.push(`The extension is ${plistValue(info, 'CFBundleIdentifier') || 'unnamed'}, not ${appId}.share.`);
  if (plistValue(info, 'NSExtension:NSExtensionPointIdentifier') !== SHARE_EXTENSION.pointIdentifier) problems.push('The extension is not a share-services extension.');
  if (plistValue(info, 'SquadBridgeURL')) problems.push('A development bridge URL is baked into the extension.');
  const strict = tool('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', appex]);
  if (!strict.ok) problems.push(`The extension fails strict verification: ${strict.output.split('\n').at(-1)}`);
  const entitlements = tool('/usr/bin/codesign', ['-d', '--entitlements', ':-', appex]).stdout;
  for (const key of REQUIRED_ENTITLEMENTS) if (!entitlements.includes(key)) problems.push(`The extension lost ${key} when the app was signed.`);
  const signature = parseCodesignDisplay(tool('/usr/bin/codesign', ['-dvvv', appex]).output);
  if (!signature.hardenedRuntime) problems.push('The extension is missing the hardened runtime.');
  if (team) {
    if (signature.adhoc || signature.teamId !== team) problems.push(`The extension is signed by ${signature.adhoc ? 'nobody (ad-hoc)' : `team ${signature.teamId || 'unknown'}`}, not ${team}.`);
    if (!signature.developerId) problems.push('The extension is not signed with a Developer ID Application certificate.');
    if (!signature.timestamped) problems.push('The extension has no secure timestamp.');
  } else if (!signature.adhoc && signature.teamId) {
    problems.push(`The extension is signed by team ${signature.teamId} but no release team was given to check it against (--team).`);
  } else if (!allowAdhoc) {
    problems.push('Local build: the extension is signed ad-hoc. Pass --team for a release build or --allow-adhoc to accept it.');
  }
  if (problems.length) throw new Error(problems.join('\n'));
  log(`OK: ${SHARE_EXTENSION.bundleName} (${appId}.share) is sandboxed${team ? `, signed by ${team} with a timestamp` : ', ad-hoc (local)'} and carries the hardened runtime.`);
  return { appex, bundleId: `${appId}.share` };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  try { verifyShareExtension(args[0] || '', { team: option('--team') || '', allowAdhoc: args.includes('--allow-adhoc') }); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

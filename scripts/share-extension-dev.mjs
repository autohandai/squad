#!/usr/bin/env node
// A development build of the share extension inside a small harness app
// (ADR-0323), so the extension can be tried against a bridge running from a
// checkout, on its own port and state directory, without touching the
// installed Squad:
//
//   node scripts/share-extension-dev.mjs --bridge-url http://127.0.0.1:<port> [--out <dir>]
//   node scripts/share-extension-dev.mjs ... --auto-send member:<id> [--note <text>]
//   node scripts/share-extension-dev.mjs --remove [--out <dir>]
//
// --auto-send makes the sheet choose that chat, type the note and press Send
// two seconds after it lists the chats: proof without hands on the keyboard.
//
// Builds "<out>/Squad Share Dev.app" (ai.autohand.squad.devshare) with
// PlugIns/Squad Share.appex (ai.autohand.squad.devshare.share), signs both
// ad-hoc, registers the extension with pluginkit and enables it. --remove
// unregisters both and deletes the app. Never use it with a release identity.
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildShareExtension, SHARE_EXTENSION, shareExtensionId } from './build-share-extension.mjs';
import { signMacCode } from './lib/macos-signing.mjs';

export const DEV_APP = Object.freeze({ bundleId: 'ai.autohand.squad.devshare', bundleName: 'Squad Share Dev.app', executable: 'Squad Share Dev' });
const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args[0] || ''} failed: ${result.stderr?.trim() || result.stdout?.trim() || result.status}`);
  return result.stdout.trim();
}

async function remove(out) {
  const app = join(out, DEV_APP.bundleName), appex = join(app, 'Contents', 'PlugIns', SHARE_EXTENSION.bundleName);
  if (existsSync(appex)) spawnSync('/usr/bin/pluginkit', ['-r', appex]);
  if (existsSync(app)) spawnSync(lsregister, ['-u', app]);
  await rm(app, { recursive: true, force: true });
  console.log(`Removed ${app}.`);
}

async function build(out, bridgeUrl, autoSend) {
  const app = join(out, DEV_APP.bundleName), contents = join(app, 'Contents');
  await rm(app, { recursive: true, force: true });
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await mkdir(join(contents, 'PlugIns'), { recursive: true });
  await mkdir(join(contents, 'Resources'), { recursive: true });
  const arch = process.arch === 'x64' ? 'x86_64' : 'arm64';
  run('/usr/bin/xcrun', ['swiftc', '-target', `${arch}-apple-macos13.0`, '-swift-version', '6', '-O', '-framework', 'AppKit',
    '-o', join(contents, 'MacOS', DEV_APP.executable), join(rootDir, 'native', 'share-extension', 'Harness', 'main.swift')]);
  await chmod(join(contents, 'MacOS', DEV_APP.executable), 0o755);
  await copyFile(join(rootDir, 'src-tauri', 'icons', 'icon.icns'), join(contents, 'Resources', 'icon.icns'));
  await writeFile(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${DEV_APP.bundleId}</string>
  <key>CFBundleName</key><string>Squad Share Dev</string>
  <key>CFBundleExecutable</key><string>${DEV_APP.executable}</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.0.1</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
`);
  const built = await buildShareExtension({ outputDir: join(contents, 'PlugIns'), appId: DEV_APP.bundleId, bridgeUrl, autoSend, signIdentity: '-' });
  await rm(join(contents, 'PlugIns', 'SHARE_EXTENSION.json'), { force: true });
  signMacCode(app, { identity: '-' });
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  run(lsregister, ['-f', app]);
  const appex = join(contents, 'PlugIns', SHARE_EXTENSION.bundleName);
  run('/usr/bin/pluginkit', ['-a', appex]);
  run('/usr/bin/pluginkit', ['-e', 'use', '-i', shareExtensionId(DEV_APP.bundleId)]);
  console.log(`Built ${app} (${built.bundleId} → ${bridgeUrl}).`);
  console.log(run('/usr/bin/pluginkit', ['-m', '-v', '-i', shareExtensionId(DEV_APP.bundleId)]) || 'pluginkit does not list the extension yet.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  const out = resolve(option('--out') || join(rootDir, 'src-tauri', 'target', 'share-dev'));
  (args.includes('--remove') ? remove(out) : build(out, option('--bridge-url') || 'http://127.0.0.1:19821', option('--auto-send') ? { target: option('--auto-send'), note: option('--note') || '' } : null))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

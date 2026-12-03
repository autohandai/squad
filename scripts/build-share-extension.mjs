#!/usr/bin/env node
// Builds Squad Share.appex (ADR-0323): the macOS share extension that sends
// a link, text or files to a member or group chat. Output:
// src-tauri/plugins/Squad Share.appex, signed (sandboxed, hardened runtime)
// before Tauri copies it to Contents/PlugIns and signs the outer app, the
// order the nested helpers use (ADR-0248, ADR-0255).
//
//   node scripts/build-share-extension.mjs [--arch arm64|x86_64] [--out <dir>]
//     [--app-id <bundle id>] [--bridge-url http://127.0.0.1:<port>]
//
// --app-id names the containing app (default: tauri.conf.json identifier);
// the extension is <app-id>.share. --bridge-url is for development builds
// only: it bakes the bridge to use into the extension instead of the record
// Squad writes on start (~/.autohand/squad/web-server.json).
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReleaseSignature, readMacSignature, releaseSigningIdentity, signMacCode } from './lib/macos-signing.mjs';

export const SHARE_EXTENSION = Object.freeze({
  bundleName: 'Squad Share.appex',
  executable: 'Squad Share',
  displayName: 'Squad',
  pointIdentifier: 'com.apple.share-services',
  principalClass: 'ShareViewController',
  minimumSystemVersion: '13.0',
});

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = join(rootDir, 'native', 'share-extension');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed while building the share extension: ${result.error?.message || result.stderr?.trim() || result.stdout?.trim() || result.status}`);
  return result.stdout;
}

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function encode(value, indent = '  ') {
  if (Array.isArray(value)) return `<array>${value.map(item => encode(item, indent)).join('')}</array>`;
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') return `<integer>${value}</integer>`;
  if (value && typeof value === 'object') return `<dict>\n${Object.entries(value).map(([key, item]) => `${indent}  <key>${xml(key)}</key>${encode(item, `${indent}  `)}`).join('\n')}\n${indent}</dict>`;
  return `<string>${xml(value)}</string>`;
}
const plist = entries => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${encode(entries, '')}</plist>\n`;

export const shareExtensionId = appId => `${appId}.share`;

/** The extension's Info.plist. Activation matches what a message can carry. */
export function shareExtensionInfoPlist({ appId, version, bridgeUrl = '', autoSend = null }) {
  return plist({
    CFBundleDevelopmentRegion: 'en',
    CFBundleDisplayName: SHARE_EXTENSION.displayName,
    CFBundleExecutable: SHARE_EXTENSION.executable,
    CFBundleIconFile: 'icon',
    CFBundleIdentifier: shareExtensionId(appId),
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleName: SHARE_EXTENSION.displayName,
    CFBundlePackageType: 'XPC!',
    CFBundleShortVersionString: version,
    CFBundleSupportedPlatforms: ['MacOSX'],
    CFBundleVersion: version,
    LSMinimumSystemVersion: SHARE_EXTENSION.minimumSystemVersion,
    // The bridge is http on loopback only (BridgeLocator refuses anything else).
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    NSExtension: {
      NSExtensionPointIdentifier: SHARE_EXTENSION.pointIdentifier,
      NSExtensionPrincipalClass: SHARE_EXTENSION.principalClass,
      NSExtensionAttributes: {
        NSExtensionActivationRule: {
          NSExtensionActivationSupportsWebURLWithMaxCount: 1,
          NSExtensionActivationSupportsText: true,
          NSExtensionActivationSupportsFileWithMaxCount: 10,
        },
      },
    },
    ...(bridgeUrl ? { SquadBridgeURL: bridgeUrl } : {}),
    // Development proof only; the extension ignores it without SquadBridgeURL.
    ...(bridgeUrl && autoSend ? { SquadAutoSend: autoSend } : {}),
  });
}

const swiftFiles = async dir => (await readdir(dir)).filter(name => name.endsWith('.swift')).sort().map(name => join(dir, name));

export async function buildShareExtension({
  outputDir = join(rootDir, 'src-tauri', 'plugins'),
  arch = process.env.AUTOHAND_SQUAD_SHARE_ARCH || (process.arch === 'x64' ? 'x86_64' : 'arm64'),
  appId,
  bridgeUrl = '',
  autoSend = null,
  signIdentity = releaseSigningIdentity(process.env),
} = {}) {
  if (process.platform !== 'darwin') throw new Error('The share extension is macOS only.');
  if (bridgeUrl && !/^http:\/\/(127\.0\.0\.1|localhost):\d{1,5}$/.test(bridgeUrl)) throw new Error('--bridge-url must be http://127.0.0.1:<port>.');
  if (bridgeUrl && signIdentity !== '-') throw new Error('--bridge-url is for local development builds only, never a signed release.');
  const tauri = JSON.parse(await readFile(join(rootDir, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  appId ||= tauri.identifier;
  const version = JSON.parse(await readFile(join(rootDir, 'package.json'), 'utf8')).version;
  const target = `${arch}-apple-macos${SHARE_EXTENSION.minimumSystemVersion}`;
  const scratch = await mkdtemp(join(tmpdir(), 'squad-share-'));
  try {
    // SquadShareCore as a static library and module (the code `swift test`
    // covers), then the extension linked against it with NSExtensionMain as
    // its entry point, the way Xcode links an app extension.
    const common = ['-target', target, '-swift-version', '6', '-O', '-whole-module-optimization'];
    run('/usr/bin/xcrun', ['swiftc', ...common, '-parse-as-library', '-module-name', 'SquadShareCore', '-emit-library', '-static',
      '-emit-module', '-emit-module-path', join(scratch, 'SquadShareCore.swiftmodule'), '-o', join(scratch, 'libSquadShareCore.a'),
      ...await swiftFiles(join(packageDir, 'Sources', 'SquadShareCore'))]);
    const executable = join(scratch, SHARE_EXTENSION.executable);
    run('/usr/bin/xcrun', ['swiftc', ...common, '-parse-as-library', '-module-name', 'SquadShare', '-I', scratch, '-L', scratch, '-lSquadShareCore',
      '-framework', 'AppKit', '-framework', 'SwiftUI', '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain',
      '-o', executable, ...await swiftFiles(join(packageDir, 'Extension'))]);

    const bundle = join(outputDir, SHARE_EXTENSION.bundleName);
    await rm(bundle, { recursive: true, force: true });
    await mkdir(join(bundle, 'Contents', 'MacOS'), { recursive: true });
    await mkdir(join(bundle, 'Contents', 'Resources'), { recursive: true });
    await copyFile(executable, join(bundle, 'Contents', 'MacOS', SHARE_EXTENSION.executable));
    await copyFile(join(rootDir, 'src-tauri', 'icons', 'icon.icns'), join(bundle, 'Contents', 'Resources', 'icon.icns'));
    await writeFile(join(bundle, 'Contents', 'Info.plist'), shareExtensionInfoPlist({ appId, version, bridgeUrl, autoSend }));
    signMacCode(bundle, { identity: signIdentity, entitlements: join(packageDir, 'Extension', 'SquadShare.entitlements') });
    assertReleaseSignature(readMacSignature(bundle), signIdentity, 'The Squad share extension');
    const result = { bundle, bundleId: shareExtensionId(appId), version, arch, signing: signIdentity === '-' ? 'ad-hoc' : signIdentity, ...(bridgeUrl ? { bridgeUrl } : {}) };
    await writeFile(join(outputDir, 'SHARE_EXTENSION.json'), `${JSON.stringify({ ...result, bundle: SHARE_EXTENSION.bundleName }, null, 2)}\n`);
    return result;
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  buildShareExtension({
    ...(option('--arch') ? { arch: option('--arch') } : {}),
    ...(option('--out') ? { outputDir: resolve(option('--out')) } : {}),
    ...(option('--app-id') ? { appId: option('--app-id') } : {}),
    ...(option('--bridge-url') ? { bridgeUrl: option('--bridge-url') } : {}),
  })
    .then(result => console.log(`Built ${result.bundle} (${result.bundleId}, ${result.arch}, ${result.signing}${result.bridgeUrl ? `, bridge ${result.bridgeUrl}` : ''}).`))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}

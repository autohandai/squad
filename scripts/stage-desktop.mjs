#!/usr/bin/env node
// Stage everything the Tauri desktop shell bundles:
//
//   src-tauri/runtime/   server.mjs, package.json, dist/, server/, the Agent
//                        SDK and its two dependencies, the vendored Autohand CLI
//   src-tauri/binaries/  Tauri sidecars named <name>-<target-triple>: the Node
//                        runtime, autohand-squad-daemon, autohand-squad-analytics, squad
//
// Prerequisites: `bun run build` (dist), `bun run cli:fetch` (vendored CLI),
// and a Node runtime (NODE_RUNTIME_PATH or the current process).

import { createHash } from 'node:crypto';
import { chmod, copyFile, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { stageAppInfo } from './stage-app-info.mjs';
import { stageProductTelemetry } from './stage-product-telemetry.mjs';
import { stageConnectorClients } from './stage-connector-clients.mjs';
import { stageComputerUse } from './stage-computer-use.mjs';
import { stageVoiceHelper } from './stage-voice-helper.mjs';
import { buildShareExtension } from './build-share-extension.mjs';
import { stageClaudeSdk } from './stage-claude-sdk.mjs';
import { stageRuntimeSources } from './lib/stage-runtime-sources.mjs';
import { releaseSigningIdentity, signMacCode } from './lib/macos-signing.mjs';
import { cargoReleaseDirectory } from './lib/cargo-output.mjs';

const rootDir = process.cwd();
const tauriDir = join(rootDir, 'src-tauri');
const runtimeDir = join(tauriDir, 'runtime');
const binariesDir = join(tauriDir, 'binaries');
const appPackage = JSON.parse(await readFile(join(rootDir, 'package.json'), 'utf8'));

const triple = rustTargetTriple();
const isWindows = process.platform === 'win32';
const exe = (name) => (isWindows ? `${name}.exe` : name);

function rustTargetTriple() {
  const explicit = String(process.env.TAURI_TARGET_TRIPLE || '').trim();
  if (explicit) return explicit;
  const result = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  const match = String(result.stdout || '').match(/^host:\s*(\S+)/m);
  if (!match) throw new Error('rustc -vV did not report a host triple; install the Rust toolchain');
  return match[1];
}

async function assertFile(path) {
  const info = await stat(path).catch(() => null);
  if (!info || !info.isFile()) throw new Error(`Required file is missing: ${path}`);
}

async function stageRuntime() {
  await rm(runtimeDir, { recursive: true, force: true });
  await mkdir(runtimeDir, { recursive: true });
  for (const name of ['server.mjs', 'package.json']) {
    await assertFile(join(rootDir, name));
    await copyFile(join(rootDir, name), join(runtimeDir, name));
  }
  await assertFile(join(rootDir, 'dist', 'index.html'));
  await cp(join(rootDir, 'dist'), join(runtimeDir, 'dist'), { recursive: true });
  await stageRuntimeSources(join(rootDir, 'server'), join(runtimeDir, 'server'), 'server');
  await assertFile(join(runtimeDir, 'server', 'harness', 'index.mjs'));
  // `squad mcp` runs this entry from the staged runtime (ADR-0109).
  await assertFile(join(runtimeDir, 'server', 'control-plane', 'mcp-server.mjs'));
  // The built-in Web research connector is a child process the bridge spawns
  // by path (ADR-0107); the runtime must carry it.
  await assertFile(join(runtimeDir, 'server', 'connectors', 'web-research-mcp.mjs'));
  // Every connector launches through the runtime proxy; Squad's Google
  // connectors and the offline catalogue ship beside it (ADR-0244).
  for (const name of ['runtime-proxy.mjs', 'google-workspace-mcp.mjs', 'catalog-snapshot.json']) await assertFile(join(runtimeDir, 'server', 'connectors', name));
  // The vault's managed MCP server is spawned by path at runtime (ADR-0104).
  await assertFile(join(runtimeDir, 'server', 'vault', 'mcp-server.mjs'));
  // Every engine launches the first-party Squad tools by path (ADR-0134).
  await assertFile(join(runtimeDir, 'server', 'team', 'mcp-server.mjs'));
  // Route plug-ins share pure logic with the web app (src/lib/*.js, no React,
  // no DOM); they import it relatively, so it ships beside server/.
  await stageRuntimeSources(join(rootDir, 'src', 'lib'), join(runtimeDir, 'src', 'lib'), 'lib');
  // The relay client (server/relay/sync.mjs) uses the relay's WebSocket framer.
  await stageRuntimeSources(join(rootDir, 'relay'), join(runtimeDir, 'relay'), 'relay');

  const modulesRoot = join(rootDir, 'node_modules');
  const sdkSource = join(modulesRoot, '@autohandai', 'agent-sdk');
  const sdkDestination = join(runtimeDir, 'node_modules', '@autohandai', 'agent-sdk');
  await mkdir(sdkDestination, { recursive: true });
  await copyFile(join(sdkSource, 'package.json'), join(sdkDestination, 'package.json'));
  await cp(join(sdkSource, 'dist'), join(sdkDestination, 'dist'), { recursive: true });
  for (const dependency of ['toml', 'yaml', 'zod']) {
    await cp(join(modulesRoot, dependency), join(runtimeDir, 'node_modules', dependency), { recursive: true, dereference: true });
  }
  await cp(join(rootDir, 'packages', 'squad-portable'), join(runtimeDir, 'node_modules', '@autohand', 'squad-portable'), { recursive: true, dereference: true });
  await stageClaudeSdk(modulesRoot, runtimeDir);

  // Vendored Autohand CLI for this platform, verified against BUILD_INFO.
  const cliNames = {
    'darwin/arm64': 'autohand-macos-arm64',
    'darwin/x64': 'autohand-macos-x64',
    'linux/x64': 'autohand-linux-x64',
    'linux/arm64': 'autohand-linux-arm64',
    'win32/x64': 'autohand-windows-x64.exe',
  };
  const cliName = cliNames[`${process.platform}/${process.arch}`];
  if (!cliName) throw new Error(`No Autohand CLI target for ${process.platform}/${process.arch}`);
  const vendorDir = process.env.AUTOHAND_SQUAD_CLI_DIR ? resolve(process.env.AUTOHAND_SQUAD_CLI_DIR) : join(rootDir, 'vendor', 'autohand-cli');
  const info = JSON.parse(await readFile(join(vendorDir, 'BUILD_INFO.json'), 'utf8').catch(() => {
    throw new Error(`Vendored Autohand CLI is missing (${vendorDir}); run bun run cli:fetch`);
  }));
  const pinned = String(appPackage.autohand?.cliVersion || '');
  if (info.version !== pinned) throw new Error(`Vendored Autohand CLI is ${info.version}, package.json pins ${pinned}`);
  const cliSource = join(vendorDir, cliName);
  const digest = createHash('sha256').update(await readFile(cliSource)).digest('hex');
  if (digest !== info.sha256?.[cliName]) throw new Error(`Vendored Autohand CLI ${cliName} does not match its recorded sha256`);
  const cliDestination = join(runtimeDir, 'vendor', 'autohand-cli');
  await mkdir(cliDestination, { recursive: true });
  await copyFile(cliSource, join(cliDestination, cliName));
  if (!isWindows) await chmod(join(cliDestination, cliName), 0o755);
  if (process.platform === 'darwin') {
    const identity = releaseSigningIdentity(process.env);
    signMacCode(join(cliDestination, cliName), { identity, entitlements: join(tauriDir, 'signing', 'autohand-cli.plist') });
    const signedDigest = createHash('sha256').update(await readFile(join(cliDestination, cliName))).digest('hex');
    info.upstreamSha256 = { ...info.sha256 };
    info.sha256 = { ...info.sha256, [cliName]: signedDigest };
    info.signing = { identity: identity === '-' ? 'ad-hoc' : identity, hardenedRuntime: true, secureTimestamp: identity !== '-' };
  }
  await writeFile(join(cliDestination, 'BUILD_INFO.json'), `${JSON.stringify(info, null, 2)}\n`);
  const selectedNode = process.env.NODE_RUNTIME_PATH ? resolve(process.env.NODE_RUNTIME_PATH) : process.execPath;
  const nodeProbe = spawnSync(selectedNode, ['--version'], { encoding: 'utf8' });
  if (nodeProbe.status !== 0 || !/^v\d+\.\d+\.\d+$/.test(nodeProbe.stdout.trim())) throw new Error('The selected desktop Node runtime did not report its version.');
  const selectedNodeVersion = nodeProbe.stdout.trim();
  await writeFile(join(runtimeDir, 'DESKTOP_RUNTIME.json'), `${JSON.stringify({ stagedAt: new Date().toISOString(), triple, appVersion: appPackage.version, cliVersion: info.version, node: selectedNodeVersion }, null, 2)}\n`);
  await stageKaleTts(rootDir, runtimeDir);
  await stageComputerUse({ rootDir, runtimeDir, hostPath: process.env.AUTOHAND_SQUAD_COMPUTER_USE_HOST || join(rootDir, 'vendor', 'computer-use', 'Autohand Computer Use.app') });
  await stageVoiceHelper({ rootDir, runtimeDir });
  if (process.platform === 'darwin') {
    // Squad Share.appex (ADR-0323), signed here; tauri.conf.json copies it to
    // Contents/PlugIns before Tauri signs the outer app.
    const share = await buildShareExtension();
    console.log(`Built the share extension ${share.bundleId} (${share.arch}, ${share.signing}).`);
  }
  await stageAppInfo({ rootDir, runtimeDir, nodeVersion: selectedNodeVersion });
  await stageProductTelemetry({ rootDir, runtimeDir });
  await stageConnectorClients({ runtimeDir, envFile: join(rootDir, '.env') });
  console.log(`Staged runtime for ${triple} (CLI ${info.version}).`);
}

async function stageSidecars({ buildRust = true } = {}) {
  await mkdir(binariesDir, { recursive: true });

  // Node runtime: the release workflow provides NODE_RUNTIME_PATH; locally the
  // current Node is used.
  const nodeSource = process.env.NODE_RUNTIME_PATH ? resolve(process.env.NODE_RUNTIME_PATH) : process.execPath;
  await assertFile(nodeSource);
  const version = spawnSync(nodeSource, ['--version'], { encoding: 'utf8' }).stdout.trim();
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  if (!((major === 22 && minor >= 13) || major >= 24)) throw new Error(`Node runtime must be 22.13 LTS or 24+ with built-in SQLite; found ${version}`);
  const sqlite = spawnSync(nodeSource, ['--input-type=module', '-e', "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(':memory:'); db.exec('BEGIN EXCLUSIVE; ROLLBACK;'); db.close();"], { encoding:'utf8', timeout:10_000 });
  if (sqlite.status !== 0) throw new Error('The selected Node runtime cannot provide the built-in SQLite writer lease. Choose Node 22.13 LTS or 24+ with SQLite enabled.');
  const nodeTarget = join(binariesDir, `${exe(`node-${triple}`)}`.replace(`-${triple}.exe`, `-${triple}.exe`));
  await copyFile(nodeSource, nodeTarget);
  if (!isWindows) await chmod(nodeTarget, 0o755);
  // The sidecar must run on its own: a Node linked against a shared libnode
  // (Homebrew's, for example) breaks as soon as it is copied out of its
  // prefix, and the installed app then fails preflight with a dyld error.
  const standalone = spawnSync(nodeTarget, ['-e', 'process.stdout.write(process.version)'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  if (standalone.status !== 0 || !String(standalone.stdout || '').startsWith('v')) {
    await rm(nodeTarget, { force: true });
    throw new Error(
      `${nodeSource} does not run as a standalone binary (${String(standalone.stderr || '').split('\n').find(Boolean) || 'no output'}). ` +
        'Point NODE_RUNTIME_PATH at an official Node build (for example an fnm or nvm install), not a Homebrew one.'
    );
  }

  if (buildRust) {
    const result = spawnSync(
      'cargo',
      ['build', '--locked', '--release', '--manifest-path', join(rootDir, 'daemon', 'Cargo.toml'), '--bin', 'autohand-squad-daemon', '--bin', 'autohand-squad-analytics', '--bin', 'squad'],
      { stdio: 'inherit', env: { ...process.env, CARGO_INCREMENTAL: '0' } },
    );
    if (result.status !== 0) throw new Error('cargo build of the runtime binaries failed');
  }
  // Cargo may use CARGO_TARGET_DIR or a local target-dir config. Copy exactly
  // the directory just built; a hardcoded path can silently ship stale code.
  const targetDir = cargoReleaseDirectory(rootDir);
  for (const name of ['autohand-squad-daemon', 'autohand-squad-analytics', 'squad']) {
    const source = join(targetDir, exe(name));
    await assertFile(source);
    const destination = join(binariesDir, exe(`${name}-${triple}`));
    await copyFile(source, destination);
    if (!isWindows) await chmod(destination, 0o755);
  }
  console.log(`Staged sidecars for ${triple}: node ${version}, daemon, analytics, squad.`);
}

const args = new Set(process.argv.slice(2));
if (!args.has('--sidecars-only')) await stageRuntime();
if (!args.has('--runtime-only')) await stageSidecars({ buildRust: !args.has('--no-cargo') });
if (!existsSync(join(tauriDir, 'icons', 'icon.icns'))) console.warn('Icons are missing: run `npx tauri icon public/icon-1024.png -o src-tauri/icons`.');

// The reading voice (ADR-0276): kale-tts-1, every file checked against
// kale-tts.lock.json before it ships in runtime/vendor/kale-tts.
async function stageKaleTts(rootDir, runtimeDir) {
  const { KALE_FILES, kaleDir } = await import('./fetch-kale-tts.mjs');
  const lock = JSON.parse(await readFile(join(rootDir, 'kale-tts.lock.json'), 'utf8'));
  const source = kaleDir(rootDir);
  const destination = join(runtimeDir, 'vendor', 'kale-tts');
  for (const file of KALE_FILES) {
    const bytes = await readFile(join(source, file)).catch(() => { throw new Error(`The reading voice is missing ${file} (${source}); run bun run voice:fetch`); });
    if (createHash('sha256').update(bytes).digest('hex') !== lock.files?.[file]) throw new Error(`The reading voice file ${file} does not match kale-tts.lock.json; run bun run voice:fetch`);
    await mkdir(dirname(join(destination, file)), { recursive: true });
    await copyFile(join(source, file), join(destination, file));
  }
  await copyFile(join(source, 'BUILD_INFO.json'), join(destination, 'BUILD_INFO.json')).catch(() => {});
}

#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
const appPackageForCli = createRequire(import.meta.url)('../package.json');
import { tarCreateArgs } from './release-archive.mjs';
import { stageComputerUse } from './stage-computer-use.mjs';
import { stageClaudeSdk } from './stage-claude-sdk.mjs';
import { releaseSigningIdentity } from './lib/macos-signing.mjs';
import { signLooseBinary } from './lib/macos-loose-binaries.mjs';
import { COMPUTER_USE_HOST } from './computer-use-host.mjs';
import { fileURLToPath } from 'node:url';

const nativeComponents = [
  'squad',
  'autohand-squad-daemon',
  'autohand-squad-analytics',
  'autohand-squad-tray',
  'autohand-squad-ui',
];

export async function packageSquadPortable(options = {}) {
  const rootDir = resolve(options.rootDir || process.cwd());
  const releaseVersion = options.releaseVersion || requiredEnv('RELEASE_VERSION');
  const releaseOs = options.releaseOs || env('RELEASE_OS', process.platform);
  const releaseArch = options.releaseArch || env('RELEASE_ARCH', process.arch);
  const buildProfile = options.buildProfile || env('BUILD_PROFILE', 'release');
  const outDir = resolve(rootDir, options.outDir || env('RELEASE_OUT_DIR', join('release', `${releaseOs}-${releaseArch}`)));
  const webRuntimeDir = resolve(rootDir, options.webRuntimeDir || env('WEB_RUNTIME_DIR', join('release', 'web-input', 'runtime')));

  assertNativeTarget('RELEASE_OS', releaseOs, process.platform);
  assertNativeTarget('RELEASE_ARCH', releaseArch, process.arch);
  assertSafeVersion(releaseVersion);

  const bundleName = `autohand-squad-${releaseVersion}-${releaseOs}-${releaseArch}`;
  const archiveName = `${bundleName}.tar.gz`;
  const archivePath = join(outDir, archiveName);
  const scratchDir = await mkdtemp(join(tmpdir(), 'autohand-squad-portable-'));
  const bundleRoot = join(scratchDir, bundleName);

  try {
    await mkdir(join(bundleRoot, 'bin'), { recursive: true });
    await stageNativeRuntime();
    await stageWebRuntime();
    await stageProductionModules();
    await createArchive();
    await recordChecksum();
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }

  console.log(`Portable application: ${archivePath}`);
  return { archivePath, bundleName };

  async function stageNativeRuntime() {
    const targetDir = resolve(rootDir, 'daemon', 'target', buildProfile);
    for (const binary of nativeComponents) {
      const fileName = executableName(binary, releaseOs);
      const source = join(targetDir, fileName);
      const destination = join(bundleRoot, 'bin', fileName);
      await assertFile(source);
      await copyFile(source, destination);
      if (releaseOs !== 'win32') await chmod(destination, 0o755);
      if (releaseOs === 'darwin') signLooseBinary(destination, binary, { identity: releaseSigningIdentity(process.env) });
    }
  }

  async function stageWebRuntime() {
    for (const fileName of ['server.mjs', 'package.json', 'bun.lock', 'README.md']) {
      const source = join(webRuntimeDir, fileName);
      await assertFile(source);
      await copyFile(source, join(bundleRoot, fileName));
    }
    // Sign-in apps the release staged into the web runtime (ADR-0248). Optional:
    // a build without them ships Connectors with sign-in "not set up".
    const connectorClients = join(webRuntimeDir, 'CONNECTOR_CLIENTS.json');
    if (await stat(connectorClients).then((info) => info.isFile(), () => false)) await copyFile(connectorClients, join(bundleRoot, 'CONNECTOR_CLIENTS.json'));

    const distSource = join(webRuntimeDir, 'dist');
    await assertDirectory(distSource);
    await cp(distSource, join(bundleRoot, 'dist'), {
      recursive: true,
      dereference: true,
      preserveTimestamps: true,
    });
    await assertFile(join(bundleRoot, 'dist', 'index.html'));

    const serverModules = join(webRuntimeDir, 'server');
    await assertDirectory(serverModules);
    await cp(serverModules, join(bundleRoot, 'server'), { recursive: true, dereference: true, preserveTimestamps: true });
    await assertFile(join(bundleRoot, 'server', 'harness', 'index.mjs'));
    await assertFile(join(bundleRoot, 'server', 'control-plane', 'mcp-server.mjs'));
    await assertFile(join(bundleRoot, 'server', 'connectors', 'web-research-mcp.mjs'));
    for (const name of ['runtime-proxy.mjs', 'google-workspace-mcp.mjs', 'catalog-snapshot.json']) await assertFile(join(bundleRoot, 'server', 'connectors', name));
    await assertFile(join(bundleRoot, 'server', 'vault', 'mcp-server.mjs'));
    const sharedRuntime = join(webRuntimeDir, 'src', 'lib');
    await assertDirectory(sharedRuntime);
    await cp(sharedRuntime, join(bundleRoot, 'src', 'lib'), { recursive: true, dereference: true, preserveTimestamps: true });
    await assertFile(join(bundleRoot, 'src', 'lib', 'workflows.js'));
    await assertFile(join(bundleRoot, 'src', 'lib', 'member-profiles.js'));
  }

  async function stageProductionModules() {
    const modulesRoot = resolve(rootDir, 'node_modules');
    const sdkSource = join(modulesRoot, '@autohandai', 'agent-sdk');
    const sdkDestination = join(bundleRoot, 'node_modules', '@autohandai', 'agent-sdk');
    const sdkCli = sdkCliName(releaseOs, releaseArch);

    await copyRequiredFile(join(sdkSource, 'package.json'), join(sdkDestination, 'package.json'));
    await copyRequiredDirectory(join(sdkSource, 'dist'), join(sdkDestination, 'dist'));
    await stageClaudeSdk(modulesRoot, bundleRoot);
    await stageVendoredAutohandCli(sdkCli, join(bundleRoot, 'vendor', 'autohand-cli'));
    // Native components must be present and verified before recording the archive
    // checksum. The portable download never retrieves an engine at runtime.
    const stageComponent = options.stageComputerComponent || stageComputerUse;
    await stageComponent({ rootDir, runtimeDir: bundleRoot, platform: releaseOs, arch: releaseArch, hostPath: process.env.AUTOHAND_SQUAD_COMPUTER_USE_HOST || join(process.env.AUTOHAND_SQUAD_COMPUTER_USE_DIR || join(rootDir, 'vendor', 'computer-use'), COMPUTER_USE_HOST.bundleName) });
    await assertFile(join(bundleRoot, 'vendor', 'computer-use', 'BUILD_INFO.json'));
    await assertFile(join(bundleRoot, 'vendor', 'computer-use', executableName('cua-driver', releaseOs)));

    for (const dependency of ['toml', 'yaml', 'zod']) {
      await copyRequiredDirectory(
        join(modulesRoot, dependency),
        join(bundleRoot, 'node_modules', dependency),
      );
    }
    await copyRequiredDirectory(join(rootDir, 'packages', 'squad-portable'), join(bundleRoot, 'node_modules', '@autohand', 'squad-portable'));
  }

  async function createArchive() {
    await mkdir(outDir, { recursive: true });
    await rm(archivePath, { force: true });
    const result = spawnSync('tar', tarCreateArgs(archiveName, scratchDir, bundleName, releaseOs), {
      cwd: outDir,
      encoding: 'utf8',
    });
    if (result.status !== 0) {
      const detail = String(result.stderr || result.stdout || '').trim();
      throw new Error(`Unable to create ${archiveName}${detail ? `: ${detail}` : ''}`);
    }
    const info = await stat(archivePath);
    if (!info.isFile() || info.size === 0) {
      throw new Error(`Portable archive is empty: ${archivePath}`);
    }
  }

  async function recordChecksum() {
    const checksum = await hashFile(archivePath);
    const checksumPath = join(outDir, `checksums-${releaseOs}-${releaseArch}.txt`);
    let lines = [];
    try {
      lines = (await readFile(checksumPath, 'utf8'))
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => !line.endsWith(`  ${archiveName}`));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    lines.push(`${checksum}  ${archiveName}`);
    await writeFile(checksumPath, `${lines.join('\n')}\n`);
  }

  async function copyRequiredFile(source, destination) {
    await assertFile(source);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
  }

  async function copyRequiredDirectory(source, destination) {
    await assertDirectory(source);
    await cp(source, destination, {
      recursive: true,
      dereference: true,
      preserveTimestamps: true,
    });
  }

  async function assertFile(filePath) {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new Error(`Required release file is missing: ${filePath}`);
    }
    if (!info.isFile()) throw new Error(`Required release path is not a file: ${filePath}`);
  }

  async function assertDirectory(directoryPath) {
    let info;
    try {
      info = await stat(directoryPath);
    } catch {
      throw new Error(`Required release directory is missing: ${directoryPath}`);
    }
    if (!info.isDirectory()) {
      throw new Error(`Required release path is not a directory: ${directoryPath}`);
    }
  }

  async function hashFile(filePath) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) hash.update(chunk);
    return hash.digest('hex');
  }

  // The app ships the Autohand Code release pinned in package.json
  // (`autohand.cliVersion`), vendored by scripts/fetch-autohand-cli.mjs. A
  // release must never fall back to the Agent SDK's older bundled build, so a
  // missing or mismatched vendored binary fails packaging.
  async function stageVendoredAutohandCli(cliName, destinationDir) {
    const pinned = String(appPackageForCli.autohand?.cliVersion || '').trim();
    const vendorDir = process.env.AUTOHAND_SQUAD_CLI_DIR ? resolve(process.env.AUTOHAND_SQUAD_CLI_DIR) : resolve(rootDir, 'vendor', 'autohand-cli');
    const infoPath = join(vendorDir, 'BUILD_INFO.json');
    let info;
    try {
      info = JSON.parse(await readFile(infoPath, 'utf8'));
    } catch {
      throw new Error(`Vendored Autohand CLI is missing (${infoPath}); run \`bun run cli:fetch\` first`);
    }
    if (!pinned || info.version !== pinned) {
      throw new Error(`Vendored Autohand CLI is ${info.version || 'unknown'}, package.json pins ${pinned || 'nothing'}`);
    }
    const source = join(vendorDir, cliName);
    const digest = info.sha256?.[cliName];
    if (!digest) throw new Error(`Vendored Autohand CLI ${cliName} has no recorded sha256 in ${infoPath}`);
    const actual = createHash('sha256').update(await readFile(source)).digest('hex');
    if (actual !== digest) throw new Error(`Vendored Autohand CLI ${cliName} sha256 ${actual} does not match ${digest}`);
    await mkdir(destinationDir, { recursive: true });
    await copyRequiredFile(source, join(destinationDir, cliName));
    if (!cliName.endsWith('.exe')) await chmod(join(destinationDir, cliName), 0o755);
    await copyRequiredFile(infoPath, join(destinationDir, 'BUILD_INFO.json'));
    return { version: info.version, sha256: digest };
  }

  function sdkCliName(osName, archName) {
    const names = {
      'linux/x64': 'autohand-linux-x64',
      'linux/arm64': 'autohand-linux-arm64',
      'darwin/arm64': 'autohand-macos-arm64',
      'darwin/x64': 'autohand-macos-x64',
      'win32/x64': 'autohand-windows-x64.exe',
    };
    const name = names[`${osName}/${archName}`];
    if (!name) throw new Error(`Unsupported portable release target: ${osName}/${archName}`);
    return name;
  }

  function executableName(binaryName, osName) {
    return `${binaryName}${osName === 'win32' ? '.exe' : ''}`;
  }

  function assertNativeTarget(name, requested, actual) {
    if (requested !== actual) {
      throw new Error(`${name} is ${requested}, but this native build runner is ${actual}`);
    }
  }

  function assertSafeVersion(version) {
    if (!/^[0-9A-Za-z.-]+$/.test(version) || version.includes('..')) {
      throw new Error(`Unsafe release version for portable archive: ${version}`);
    }
  }

  function requiredEnv(name) {
    const value = process.env[name];
    if (!value || !value.trim()) throw new Error(`${name} is required`);
    return value.trim();
  }

  function env(name, fallback) {
    const value = process.env[name];
    return value && value.trim() ? value.trim() : fallback;
  }

}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await packageSquadPortable();

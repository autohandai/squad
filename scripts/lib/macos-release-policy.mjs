// What a published macOS Squad may contain and how each executable is signed
// (ADR-0307). The signer and the publication gate read the same table, so an
// executable nobody decided about fails the release instead of shipping with
// whatever signature it happened to have.
import { open, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, relative } from 'node:path';

export const APP_NAME = 'Autohand Squad.app';
export const APP_IDENTIFIER = 'ai.autohand.squad';

const JIT = 'com.apple.security.cs.allow-jit';
const EXECUTABLE_MEMORY = 'com.apple.security.cs.allow-unsigned-executable-memory';
const OTHER_LIBRARIES = 'com.apple.security.cs.disable-library-validation';
const MICROPHONE = 'com.apple.security.device.audio-input';

// `plist: null` means no entitlements at all.
// - The microphone entitlement is on every process macOS can hold responsible
//   for the voice helper's request: the app while it is open, and the daemon,
//   the `squad` command or node when they outlive it.
// - JIT, executable memory: V8 (node) and JavaScriptCore (the Bun-built CLI).
// - disable-library-validation: kept on node and the CLI. Squad itself loads no
//   native add-on, but node can run code that does, and the CLI's own release
//   carries it. The shell must not have it: ADR-0305 trusts the shell's code.
// The Rust executables and the shell link only system libraries. That they
// need no code-generation exception is read from source, not yet run signed.
export const APP_EXECUTABLES = Object.freeze({
  'Contents/MacOS/autohand-squad': { identifier: APP_IDENTIFIER, plist: 'microphone.plist', entitlements: [MICROPHONE] },
  'Contents/MacOS/autohand-squad-daemon': { identifier: 'autohand-squad-daemon', plist: 'microphone.plist', entitlements: [MICROPHONE] },
  'Contents/MacOS/autohand-squad-analytics': { identifier: 'autohand-squad-analytics', plist: null, entitlements: [] },
  'Contents/MacOS/squad': { identifier: 'squad', plist: 'microphone.plist', entitlements: [MICROPHONE] },
  'Contents/MacOS/node': { identifier: 'node', plist: 'node.plist', entitlements: [JIT, EXECUTABLE_MEMORY, OTHER_LIBRARIES, MICROPHONE] },
});

// Signed when staged, because their BUILD_INFO.json records the signed bytes.
// The app signer leaves them alone; the gate still checks each one.
const VENDOR = 'vendor/computer-use';
const HOST = `${VENDOR}/Autohand Computer Use.app/Contents/MacOS/AutohandComputerUse`;
const cli = (arch) => [`vendor/autohand-cli/autohand-macos-${arch}`, { identifier: null, entitlements: [JIT, EXECUTABLE_MEMORY, OTHER_LIBRARIES] }];
const STAGED = Object.freeze(Object.fromEntries([
  cli('arm64'),
  cli('x64'),
  [HOST, { identifier: 'ai.autohand.computer-use', entitlements: [] }],
  ...['cua-driver', 'cua-cursor-theme', 'cua_driver_node_runtime.node', 'libcua_driver_sdk.dylib'].map((name) => [`${VENDOR}/${name}`, { identifier: null, entitlements: [] }]),
  ['vendor/squad-voice/squad-voice', { identifier: 'squad-voice', entitlements: [JIT, MICROPHONE] }],
]));
// The extension is signed while staging, before sealing the parent app.
export const SHARE_EXECUTABLE = 'Contents/PlugIns/Squad Share.appex/Contents/MacOS/Squad Share';
export const APP_POLICY = Object.freeze({
  [SHARE_EXECUTABLE]: {
    identifier: `${APP_IDENTIFIER}.share`,
    entitlements: [
      'com.apple.security.app-sandbox',
      'com.apple.security.network.client',
      'com.apple.security.temporary-exception.files.home-relative-path.read-only',
    ],
  },
  ...APP_EXECUTABLES,
  ...Object.fromEntries(Object.entries(STAGED).map(([path, rule]) => [`Contents/Resources/runtime/${path}`, rule])),
});

// The five commands published alone and inside the portable archive. Node is
// not among them: the portable runs on the person's own.
export const LOOSE_BINARIES = Object.freeze(['squad', 'autohand-squad-daemon', 'autohand-squad-analytics', 'autohand-squad-tray', 'autohand-squad-ui']);
export const PORTABLE_POLICY = Object.freeze({
  ...Object.fromEntries(LOOSE_BINARIES.map((name) => [`bin/${name}`, { identifier: name, entitlements: [] }])),
  ...STAGED,
});

const MAGICS = new Set(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca']);

async function isMachO(path) {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(8), 0, 8, 0);
    if (bytesRead < 8 || !MAGICS.has(buffer.toString('hex', 0, 4))) return false;
    // Java class files share cafebabe; a universal binary lists a few slices.
    return buffer.toString('hex', 0, 4) !== 'cafebabe' || buffer.readUInt32BE(4) < 30;
  } finally { await file.close(); }
}

/** Every Mach-O below `root`, as sorted relative paths, whatever its name or mode. */
export async function machOFiles(root) {
  const found = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && await isMachO(path)) found.push(relative(root, path));
    }
  }
  await walk(root);
  return found.sort();
}

/** Run a tool; never throws on a non-zero exit, so a caller can report it. */
export function tool(command, args, { timeout = 10 * 60_000 } = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || result.error?.message || '' };
}

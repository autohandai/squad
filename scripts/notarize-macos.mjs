#!/usr/bin/env node
// Sign, notarize and staple what a macOS release publishes (ADR-0307).
//
//   notarize-macos.mjs desktop  --app "<Autohand Squad.app>" --dmg <file.dmg>
//   notarize-macos.mjs portable --dir <release dir> --version <v> --os darwin --arch <arch>
//
// desktop: sign the app inside out, notarize and staple it, put the stapled
// app back into the disk image Tauri laid out, then sign, notarize and staple
// the disk image. portable: submit the commands and the unpacked archive that
// release:package and release:portable signed. Apple's answer must be
// Accepted or this fails; there is no unsigned or ad-hoc path.
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_EXECUTABLES, APP_IDENTIFIER, APP_NAME, APP_POLICY, LOOSE_BINARIES, machOFiles, tool } from './lib/macos-release-policy.mjs';
import { assertReleaseSignature, identityTeam, parseCodesignDisplay, signMacCode } from './lib/macos-signing.mjs';
import { notarize, staple, withNotaryCredentials } from './lib/notarytool.mjs';

const plists = fileURLToPath(new URL('../src-tauri/signing/', import.meta.url));

function must(run, command, args) {
  const result = run(command, args);
  if (result.status !== 0) throw new Error(`${basename(command)} ${args[0]} failed: ${`${result.stdout}${result.stderr}`.trim().split('\n').at(-1)}`);
  return result;
}

function releaseIdentity(env) {
  const identity = String(env.APPLE_SIGNING_IDENTITY || '').trim();
  if (!identity.startsWith('Developer ID Application: ') || identityTeam(identity) !== env.APPLE_TEAM_ID) throw new Error('A Developer ID Application identity for APPLE_TEAM_ID is required. Publication is blocked.');
  return identity;
}

/**
 * Sign inside out: every executable under Contents/MacOS with its own
 * entitlements, then the bundle. Code below Contents/Resources was signed when
 * it was staged (its manifests record those bytes), so it must already carry
 * the same identity. Anything undecided is refused before anything is signed.
 */
export async function signApp(app, { identity, run = tool }) {
  const found = await machOFiles(app);
  const undecided = found.filter((path) => !APP_POLICY[path]);
  if (undecided.length) throw new Error(`Not in the macOS release policy: ${undecided.join(', ')}.`);
  const missing = Object.keys(APP_EXECUTABLES).filter((path) => !found.includes(path));
  if (missing.length) throw new Error(`Missing from the app: ${missing.join(', ')}.`);
  const runCommand = (command, args) => must(run, command, args).stdout;
  for (const path of found.filter((item) => !APP_EXECUTABLES[item])) {
    must(run, '/usr/bin/codesign', ['--verify', '--strict', join(app, path)]);
    const display = must(run, '/usr/bin/codesign', ['-dvvv', join(app, path)]);
    assertReleaseSignature(parseCodesignDisplay(`${display.stdout}${display.stderr}`), identity, path);
  }
  const main = Object.keys(APP_EXECUTABLES).find((path) => APP_EXECUTABLES[path].identifier === APP_IDENTIFIER);
  const order = [...Object.keys(APP_EXECUTABLES).filter((path) => path !== main), main];
  for (const path of order) {
    const { identifier, plist } = APP_EXECUTABLES[path];
    // Signing the bundle signs its main executable.
    const target = path === main ? app : join(app, path);
    signMacCode(target, { identity, identifier, entitlements: plist ? join(plists, plist) : undefined, runCommand });
    const display = must(run, '/usr/bin/codesign', ['-dvvv', target]);
    assertReleaseSignature(parseCodesignDisplay(`${display.stdout}${display.stderr}`), identity, path);
  }
  must(run, '/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  return order;
}

// A failed conversion can leave a partial destination. Remove only the
// scratch output so the next try cannot reuse it or touch the input.
async function convert(run, wait, source, format, output) {
  for (let attempt = 1; ; attempt++) {
    try {
      return must(run, '/usr/bin/hdiutil', ['convert', source, '-format', format,
        ...(format === 'UDZO' ? ['-imagekey', 'zlib-level=9'] : []), '-o', output]);
    } catch (error) {
      if (attempt >= 3 || !/convert failed - (internal error|resource busy)/i.test(error.message)) {
        throw new Error(`Disk image conversion to ${format} failed on attempt ${attempt}. ${error.message}`, { cause: error });
      }
      await rm(output, { force: true });
      await wait(2000 * attempt);
    }
  }
}

/** Replace the app inside a disk image, keeping the window layout and icon Tauri gave it. */
export async function replaceAppInDmg(dmg, app, { run = tool, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const scratch = await mkdtemp(join(dirname(dirname(dmg)), '.squad-dmg-'));
  const writable = join(scratch, 'rw.dmg'), mount = join(scratch, 'mount'), packed = join(scratch, 'packed.dmg');
  try {
    await convert(run, wait, dmg, 'UDRW', writable);
    // Stapling adds a file and signatures change size; leave room for both.
    const kilobytes = Number(must(run, '/usr/bin/du', ['-sk', app]).stdout.trim().split(/\s+/)[0]);
    must(run, '/usr/bin/hdiutil', ['resize', '-size', `${Math.ceil(kilobytes / 1024) * 2 + 64}m`, writable]);
    await mkdir(mount);
    must(run, '/usr/bin/hdiutil', ['attach', writable, '-readwrite', '-nobrowse', '-noautoopen', '-mountpoint', mount]);
    try {
      await rm(join(mount, APP_NAME), { recursive: true });
      must(run, '/usr/bin/ditto', [app, join(mount, APP_NAME)]);
    } finally {
      // Spotlight can hold a fresh volume for a moment.
      let detached;
      for (let attempt = 0; attempt < 5 && detached?.status !== 0; attempt += 1) {
        if (attempt) await new Promise((done) => setTimeout(done, 2_000));
        detached = run('/usr/bin/hdiutil', ['detach', mount, ...(attempt >= 3 ? ['-force'] : [])]);
      }
      if (detached.status !== 0) throw new Error(`The disk image did not detach: ${detached.stderr.trim()}`);
    }
    await convert(run, wait, writable, 'UDZO', packed);
    await rename(packed, dmg);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

export async function notarizeDesktop({ app, dmg, env = process.env, run = tool, wait }) {
  const identity = releaseIdentity(env);
  // Refuse before signing or uploading anything when Apple's credentials are incomplete.
  await withNotaryCredentials(env, () => {});
  await signApp(app, { identity, run });
  const scratch = await mkdtemp(join(env.RUNNER_TEMP || tmpdir(), 'squad-notarize-'));
  try {
    const zip = join(scratch, 'Autohand Squad.zip');
    must(run, '/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
    await notarize(zip, { env, run });
  } finally { await rm(scratch, { recursive: true, force: true }); }
  await staple(app, { run, wait });
  await replaceAppInDmg(dmg, app, { run, wait });
  must(run, '/usr/bin/codesign', ['--force', '--sign', identity, '--timestamp', '--identifier', `${APP_IDENTIFIER}.dmg`, dmg]);
  await notarize(dmg, { env, run });
  await staple(dmg, { run, wait });
}

export async function notarizePortable({ dir, version, os, arch, env = process.env, run = tool }) {
  releaseIdentity(env);
  await withNotaryCredentials(env, () => {});
  const scratch = await mkdtemp(join(env.RUNNER_TEMP || tmpdir(), 'squad-notarize-'));
  try {
    // notarytool does not look inside a .tar.gz: submit what is in it.
    const root = join(scratch, 'submission');
    await mkdir(join(root, 'commands'), { recursive: true });
    for (const name of LOOSE_BINARIES) await cp(join(dir, `${name}-${version}-${os}-${arch}`), join(root, 'commands', name));
    must(run, '/usr/bin/tar', ['-xzf', join(dir, `autohand-squad-${version}-${os}-${arch}.tar.gz`), '-C', root]);
    const zip = join(scratch, 'squad-portable.zip');
    must(run, '/usr/bin/ditto', ['-c', '-k', root, zip]);
    await notarize(zip, { env, run });
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

async function main([mode, ...rest]) {
  const option = (name) => { const index = rest.indexOf(`--${name}`); const value = index >= 0 ? rest[index + 1] : ''; if (!value) throw new Error(`--${name} is required.`); return value; };
  if (mode === 'desktop') return notarizeDesktop({ app: resolve(option('app')), dmg: resolve(option('dmg')) });
  if (mode === 'portable') return notarizePortable({ dir: resolve(option('dir')), version: option('version'), os: option('os'), arch: option('arch') });
  throw new Error('Usage: notarize-macos.mjs desktop|portable …');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.platform !== 'darwin') throw new Error('Notarization needs a Mac.');
    await main(process.argv.slice(2));
  } catch (error) { console.error(`::error::${error.message.split('\n').join('\n::error::')}`); process.exitCode = 1; }
}

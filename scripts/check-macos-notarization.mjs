#!/usr/bin/env node
// ADR-0307: nothing macOS is published unless it is signed, notarized and,
// where a file can hold a ticket, stapled. Apple's answers are scripted here;
// on a Mac the signing order, the entitlements, the disk image rebuild and the
// gate's refusals also run against real, ad-hoc signed fixtures. No keychain
// identity, no notary submission, no secret.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { appendFile, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_EXECUTABLES, APP_NAME, APP_POLICY, SHARE_EXECUTABLE, LOOSE_BINARIES, PORTABLE_POLICY, machOFiles, tool } from './lib/macos-release-policy.mjs';
import { signLooseBinary } from './lib/macos-loose-binaries.mjs';
import { notarize, staple } from './lib/notarytool.mjs';
import { notarizeDesktop, notarizePortable, replaceAppInDmg, signApp, signDmg } from './notarize-macos.mjs';
import { checkExecutable, sha256, verifyApp, verifyDmg, verifyPublishSet } from './verify-macos-release.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const TEAM = 'ABCDE12345';
const KEY = '-----BEGIN PRIVATE KEY-----\nfixture-only\n-----END PRIVATE KEY-----';
const env = { APPLE_SIGNING_IDENTITY: `Developer ID Application: Fixture Ltd (${TEAM})`, APPLE_TEAM_ID: TEAM, APPLE_API_KEY: KEY, APPLE_API_KEY_ID: 'T678YJKXZ2', APPLE_API_ISSUER: '8bee8102-92b0-4657-aa5c-641420a8830f' };
const root = await mkdtemp(join(tmpdir(), 'squad-notarization-'));
const ok = { status: 0, stdout: '', stderr: '' };
const never = () => { throw new Error('a tool ran'); };
const onMac = process.platform === 'darwin';

try {
  // The failing nightly did not distinguish unpacking from repacking.
  // Exercise both, including a partial file and the permanent failure path.
  const imageDir = join(root, 'images');
  await mkdir(imageDir);
  const original = join(imageDir, 'original.dmg');
  for (const [reason, failures, expected, damaged] of [['internal error', 1, 2], ['Resource temporarily unavailable', 1, 2], ['internal error', 3, 3], ['no space left', 1, 1], ['', 0, 1, true]]) {
    await writeFile(original, 'original');
    const calls = { UDRW: 0, UDZO: 0 };
    let released = 0, attached = 0;
    function convertFixture(command, args) {
      // `hdiutil resize` damaged the volume on macOS 26.7.3 (ADR-0307).
      assert.notEqual(args[0], 'resize', 'the image is never resized');
      if (command.endsWith('/fsck_hfs')) {
        assert.deepEqual(args, ['-fn', '/dev/rdisk9s1']);
        return damaged ? { ...ok, status: 8, stdout: '** Checking HFS Plus Volume.\n   Invalid number of allocation blocks\n' } : ok;
      }
      if (args.includes('-nomount')) return ++attached === 1 ? { ...ok, status: 1, stderr: 'hdiutil: attach failed - Resource temporarily unavailable' } : { ...ok, stdout: '/dev/disk9 \tGUID_partition_scheme\n/dev/disk9s1 \tApple_HFS\n' };
      if (args[0] === 'detach') {
        // Intel runners: the volume unmounts, the drive times out. Only its device can be retried.
        assert.match(args[1], /^\/dev\/disk[89]$/, 'detach names the device, never the mount point');
        assert.equal(args.includes('-force'), released % 2 === 1, 'only a retry forces');
        return ++released % 2 ? { ...ok, status: 1, stderr: 'hdiutil: detach: timeout for DiskArbitration expired' } : ok;
      }
      if (args[0] === 'attach') { mkdirSync(join(args.at(-1), APP_NAME)); return { ...ok, stdout: '/dev/disk8 \tGUID_partition_scheme\n/dev/disk8s1 \tApple_HFS\t/mount\n' }; }
      if (args[0] !== 'convert') return ok;
      const format = args[3], output = args.at(-1);
      assert.equal(existsSync(output), false, 'remove partial images before a retry');
      if (++calls[format] <= failures) {
        writeFileSync(output, 'partial');
        return { ...ok, status: 1, stderr: 'hdiutil: convert failed - ' + reason };
      }
      writeFileSync(output, format);
      return ok;
    }
    const replace = replaceAppInDmg(original, 'Fixture.app', { run: convertFixture, wait: async () => {} });
    if (damaged) {
      await assert.rejects(replace, /volume is damaged: .*Invalid number of allocation blocks/);
      assert.equal(calls.UDZO, 0, 'a damaged volume is never packed');
      assert.equal(released, 4, 'both devices are released, on a second try');
      assert.equal(await readFile(original, 'utf8'), 'original');
    } else if (expected === 2) {
      await replace;
      assert.equal(released, 4);
      assert.equal(calls.UDZO, 2);
      assert.equal(await readFile(original, 'utf8'), 'UDZO');
    } else {
      await assert.rejects(replace, new RegExp('UDRW failed on attempt ' + expected));
      assert.equal(await readFile(original, 'utf8'), 'original');
    }
    assert.equal(calls.UDRW, expected);
  }

  // The disk image's signature waits for Apple's timestamp too, and only for that.
  let tries = 0;
  const signing = (failure, failures) => (_command, args) => { assert.ok(args.includes('--timestamp')); return ++tries <= failures ? { ...ok, status: 1, stderr: failure } : ok; };
  const patience = { identity: env.APPLE_SIGNING_IDENTITY, wait() {} };
  signDmg('/x/a.dmg', { ...patience, run: signing('/x/a.dmg: A timestamp was expected but was not found.', 2) });
  assert.equal(tries, 3);
  tries = 0;
  assert.throws(() => signDmg('/x/a.dmg', { ...patience, run: signing('/x/a.dmg: no identity found', 9) }), /no identity found/);
  assert.equal(tries, 1);

  // Missing credentials stop the release before anything is signed or sent.
  for (const name of Object.keys(env)) {
    const partial = { ...env, [name]: '' };
    await assert.rejects(notarizeDesktop({ app: '/none', dmg: '/none', env: partial, run: never }), (error) => /blocked|APPLE_/.test(error.message) && !error.message.includes('fixture-only'), name);
    await assert.rejects(notarizePortable({ dir: '/none', version: '1.0.0', os: 'darwin', arch: 'arm64', env: partial, run: never }), /blocked|APPLE_/, name);
  }
  for (const identity of ['-', 'Apple Development: Someone (ABCDE12345)', 'Developer ID Application: Other (ZZZZZ99999)', 'Developer ID Installer: Fixture (ABCDE12345)']) {
    await assert.rejects(notarizeDesktop({ app: '/none', dmg: '/none', env: { ...env, APPLE_SIGNING_IDENTITY: identity }, run: never }), /Developer ID Application identity/);
  }
  const bare = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('APPLE_')));
  const child = spawnSync(process.execPath, [here('./notarize-macos.mjs'), 'desktop', '--app', '/none', '--dmg', '/none'], { env: bare, encoding: 'utf8' });
  assert.equal(child.status, 1, 'the notarize step fails the job without secrets');
  assert.match(child.stderr, onMac ? /Publication is blocked/ : /needs a Mac/);

  // Apple's answer: only Accepted passes; a refusal prints Apple's log, never the key.
  const asked = [];
  let keyPath;
  const apple = (answer, status = 0) => (command, args) => {
    asked.push(args);
    if (args[1] === 'submit') { keyPath = args[args.indexOf('--key') + 1]; return { status, stdout: answer ? JSON.stringify(answer) : '', stderr: `noise ${KEY}` }; }
    if (args[1] === 'log') return { status: 0, stdout: '{"issues":[{"path":"squad","message":"not signed"}]}', stderr: '' };
    return ok;
  };
  const quiet = () => {};
  assert.equal(await notarize('/x/a.zip', { env, run: apple({ id: 'one', status: 'Accepted' }), log: quiet }), 'one');
  assert.ok(asked[0].includes('--wait'));
  await assert.rejects(stat(keyPath), { code: 'ENOENT' }, 'the private key file is gone after the call');
  asked.length = 0;
  await assert.rejects(notarize('/x/a.zip', { env, run: apple({ id: 'two', status: 'Invalid' }, 1), log: quiet }), (error) => /Invalid \(two\)/.test(error.message) && /not signed/.test(error.message) && !error.message.includes('fixture-only'));
  assert.deepEqual(asked[1].slice(0, 3), ['notarytool', 'log', 'two'], "a refusal fetches Apple's log");
  await assert.rejects(stat(keyPath), { code: 'ENOENT' });
  for (const answer of [{ id: 'three', status: 'In Progress' }, { status: 'Accepted' }, null]) await assert.rejects(notarize('/x/a.zip', { env, run: apple(answer), log: quiet }), /did not accept/);
  await assert.rejects(notarize('/x/a.zip', { env, run: apple({ id: 'four', status: 'Accepted' }, 1), log: quiet }), /did not accept/, 'an exit code is never ignored');

  // Stapling waits for the ticket, then gives up.
  let attempts = 0;
  const waits = [];
  await staple('/x/a.dmg', { run: (_c, args) => (args[1] === 'staple' && (attempts += 1) < 3 ? { status: 65, stdout: '', stderr: 'Record not found' } : ok), wait: async (ms) => waits.push(ms), log: quiet });
  assert.deepEqual(waits, [5000, 15000]);
  await assert.rejects(staple('/x/a.dmg', { run: () => ({ status: 65, stdout: '', stderr: 'Record not found' }), wait: async () => {}, log: quiet }), /could not be stapled/);
  await assert.rejects(staple('/x/a.dmg', { run: (_c, args) => (args[1] === 'validate' ? { status: 65, stdout: '', stderr: '' } : ok), log: quiet }), /does not validate/);

  // Loose commands: signed with a fixed identifier, or untouched without an identity.
  const display = (overrides = {}) => {
    const value = { identifier: 'squad', flags: '0x10000(runtime)', authority: 'Developer ID Application: Fixture Ltd', team: TEAM, timestamp: true, ...overrides };
    return `Identifier=${value.identifier}\nCodeDirectory v=20500 size=1 flags=${value.flags} hashes=1+1\n${value.authority ? `Authority=${value.authority} (${TEAM})\n` : 'Signature=adhoc\n'}${value.timestamp ? 'Timestamp=1 Dec 2026\n' : ''}TeamIdentifier=${value.team}\n`;
  };
  assert.equal(signLooseBinary('/x/squad', 'squad', { identity: '-', runCommand: never }), false);
  const signed = [];
  signLooseBinary('/x/squad-0.1.26-darwin-arm64', 'squad', { identity: env.APPLE_SIGNING_IDENTITY, runCommand: (_c, args) => { signed.push(args); return display(); } });
  assert.equal(signed[0][signed[0].indexOf('--identifier') + 1], 'squad', "the asset's file name never becomes its identity");
  assert.ok(signed[0].includes('--timestamp') && signed[0].includes('runtime') && !signed[0].includes('--entitlements'));
  assert.throws(() => signLooseBinary('/x/squad', 'squad', { identity: env.APPLE_SIGNING_IDENTITY, runCommand: () => display({ timestamp: false }) }), /timestamp/);

  // One executable against its rule.
  const rule = { identifier: 'squad', entitlements: ['com.apple.security.device.audio-input'] };
  const answers = (overrides = {}) => (_command, args) => {
    if (args[0] === '--verify') return overrides.verify || ok;
    if (args.includes('--entitlements')) return overrides.entitlements || { status: 0, stdout: '<key>com.apple.security.device.audio-input</key><true/>', stderr: '' };
    return { status: 0, stdout: '', stderr: display(overrides) };
  };
  const one = (overrides) => checkExecutable('/x/squad', 'squad', rule, TEAM, answers(overrides));
  assert.deepEqual(one(), []);
  assert.match(checkExecutable('/x/new', 'new', undefined, TEAM, never)[0], /not in the macOS release policy/);
  assert.match(one({ verify: { status: 1, stdout: '', stderr: 'a sealed resource is missing or invalid' } }).join(), /strict verification/);
  assert.match(one({ authority: '', team: 'not set', flags: '0x2(adhoc)', timestamp: false }).join(), /ad-hoc/);
  assert.match(one({ team: 'ZZZZZ99999' }).join(), /not ABCDE12345/);
  assert.match(one({ authority: 'Apple Development: Someone' }).join(), /Developer ID Application/);
  assert.match(one({ flags: '0x0(none)' }).join(), /hardened runtime/);
  assert.match(one({ timestamp: false }).join(), /timestamp/);
  assert.match(one({ identifier: 'squad-0.1.26-darwin-arm64' }).join(), /not squad/, 'ADR-0305 trusts the identifier');
  assert.match(one({ entitlements: { status: 0, stdout: '<key>com.apple.security.get-task-allow</key><true/>', stderr: '' } }).join(), /get-task-allow/);
  assert.match(one({ entitlements: { status: 0, stdout: '<key>com.apple.application-identifier</key><string>x</string>', stderr: '' } }).join(), /application-identifier/, 'an entitlement with a value counts too');
  assert.deepEqual(one({ entitlements: { status: 0, stdout: '<key>com.apple.security.get-task-allow</key><false/>', stderr: '' } }), []);

  // The table and the plists say the same, and the trusted identifiers hold.
  for (const [path, { plist, entitlements }] of Object.entries(APP_EXECUTABLES)) {
    const keys = plist ? [...(await readFile(here(`../src-tauri/signing/${plist}`), 'utf8')).matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((match) => match[1]) : [];
    assert.deepEqual(keys.sort(), [...entitlements].sort(), path);
  }
  const cliPlist = await readFile(here('../src-tauri/signing/autohand-cli.plist'), 'utf8');
  for (const key of APP_POLICY['Contents/Resources/runtime/vendor/autohand-cli/autohand-macos-arm64'].entitlements) assert.ok(cliPlist.includes(key));
  assert.equal(APP_EXECUTABLES['Contents/MacOS/autohand-squad'].identifier, 'ai.autohand.squad');
  assert.equal(APP_EXECUTABLES['Contents/MacOS/squad'].identifier, 'squad');
  assert.equal(PORTABLE_POLICY['bin/squad'].identifier, 'squad');
  assert.equal(JSON.parse(await readFile(here('../src-tauri/tauri.conf.json'), 'utf8')).identifier, 'ai.autohand.squad');

  // A whole app and disk image, with Gatekeeper's and the stapler's answers scripted.
  const app = join(root, 'scripted', APP_NAME);
  const magic = Buffer.from('cffaedfe0c00000100000000', 'hex');
  for (const path of [...Object.keys(APP_EXECUTABLES), SHARE_EXECUTABLE]) { await mkdir(dirname(join(app, path)), { recursive: true }); await writeFile(join(app, path), magic); }
  const system = (overrides = {}) => (command, args) => {
    const target = args.at(-1);
    if (command.endsWith('spctl')) return overrides.spctl || { status: 0, stdout: '', stderr: `${target}: accepted\nsource=Notarized Developer ID\n` };
    if (command.endsWith('xcrun')) return overrides.stapler || ok;
    if (args.includes('--entitlements')) {
      const keys = target.endsWith(SHARE_EXECUTABLE) ? overrides.shareKeys || APP_POLICY[SHARE_EXECUTABLE].entitlements : [];
      return { status: 0, stdout: keys.map(key => `<key>${key}</key><true/>`).join(''), stderr: '' };
    }
    if (command.endsWith('codesign') && args[0] === '-dvvv') {
      const relative = Object.keys(APP_POLICY).find((path) => target.endsWith(path));
      return { status: 0, stdout: '', stderr: display({ identifier: relative ? APP_POLICY[relative].identifier : 'ai.autohand.squad', ...overrides.display }) };
    }
    if (command.endsWith('hdiutil') && args[0] === 'attach') { spawnSync('cp', ['-R', app, args.at(-1)]); return ok; }
    return ok;
  };
  const gate = async (overrides) => (await verifyApp(app, { team: TEAM, run: system(overrides) })).problems;
  assert.deepEqual(await gate(), []);
  assert.match((await gate({ shareKeys: [] })).join(), /missing com.apple.security.app-sandbox/);
  await rm(join(app, SHARE_EXECUTABLE));
  assert.match((await gate()).join(), /Squad Share is missing/);
  await writeFile(join(app, SHARE_EXECUTABLE), magic);
  const image = async (overrides) => (await verifyDmg('/x/squad.dmg', { team: TEAM, run: system(overrides) })).problems;
  assert.deepEqual(await image(), []);
  for (const check of [gate, image]) {
    assert.match((await check({ stapler: { status: 65, stdout: 'does not have a ticket stapled to it.', stderr: '' } })).join(), /no valid stapled notarization ticket/);
    // What spctl said about the published 0.1.26 disk image (1 Dec 2026).
    assert.match((await check({ spctl: { status: 3, stdout: '', stderr: 'x: rejected\nsource=Unnotarized Developer ID\n' } })).join(), /Gatekeeper does not accept/);
    for (const text of ['x: accepted\nsource=Developer ID\n', 'x: accepted\nsource=No Matching Rule\noverride=security disabled\n', 'x: accepted\nsource=Notarized Developer ID\noverride=security disabled\n', '']) {
      assert.match((await check({ spctl: { status: 0, stdout: '', stderr: text } })).join(), /Gatekeeper does not accept/, 'a disabled or local Gatekeeper rule is not acceptance');
    }
    assert.match((await check({ display: { team: 'ZZZZZ99999' } })).join(), /ZZZZZ99999|not signed by team/);
  }
  await rm(join(app, 'Contents/MacOS/node'));
  assert.match((await gate()).join(), /Contents\/MacOS\/node is missing/);
  await writeFile(join(app, 'Contents/MacOS/node'), magic);
  await mkdir(join(app, 'Contents/Resources'));
  await writeFile(join(app, 'Contents/Resources/.hidden.txt'), magic);
  assert.match((await gate()).join(), /\.hidden\.txt is not in the macOS release policy/, 'code is found by its bytes, not its name');

  // The publish set: every macOS file, byte for byte, from a notarized record.
  const publish = join(root, 'publish');
  await mkdir(publish);
  const put = async (name, body = name) => { await writeFile(join(publish, name), body); return { name, sha256: await sha256(join(publish, name)) }; };
  for (const arch of ['arm64', 'x64']) {
    const portable = [];
    for (const name of LOOSE_BINARIES) portable.push(await put(`${name}-1.0.0-darwin-${arch}`));
    portable.push(await put(`autohand-squad-1.0.0-darwin-${arch}.tar.gz`));
    await put(`trust-darwin-${arch}.json`, JSON.stringify({ os: 'darwin', arch, kind: 'portable', trust: 'notarized', assets: portable }));
    await put(`trust-desktop-darwin-${arch}.json`, JSON.stringify({ os: 'darwin', arch, kind: 'desktop', trust: 'notarized', assets: [await put(`autohand-squad-1.0.0-macos-${arch}.dmg`)] }));
  }
  for (const name of ['autohand-squad-1.0.0-linux-x64.deb', 'autohand-squad-1.0.0-windows-x64-setup.exe', 'squad-1.0.0-win32-x64.exe', 'autohand-squad-web-1.0.0.tar.gz', 'checksums-darwin-arm64.txt', 'manifest-stable.json']) await put(name);
  const set = async () => (await verifyPublishSet(publish)).problems;
  assert.deepEqual(await set(), [], 'Linux, Windows and the web bundle need no macOS record');
  assert.equal((await verifyPublishSet(publish)).assets.length, 14);
  await appendFile(join(publish, 'autohand-squad-1.0.0-macos-arm64.dmg'), 'x');
  assert.match((await set()).join(), /macos-arm64\.dmg changed after/);
  await put('autohand-squad-1.0.0-macos-arm64.dmg');
  await put('autohand-squad-1.0.0-macos-universal.dmg');
  assert.match((await set()).join(), /universal\.dmg was never accepted/);
  await rm(join(publish, 'autohand-squad-1.0.0-macos-universal.dmg'));
  await rm(join(publish, 'trust-darwin-x64.json'));
  assert.match((await set()).join(), /no macOS portable trust record for x64/);
  const refused = spawnSync(process.execPath, [here('./verify-macos-release.mjs'), 'publish', '--dir', publish], { encoding: 'utf8' });
  assert.equal(refused.status, 1, 'the publish job stops');
  await put('trust-darwin-x64.json', JSON.stringify({ os: 'darwin', arch: 'x64', kind: 'portable', trust: 'ad-hoc', assets: [] }));
  assert.match((await set()).join(), /does not record a notarized build/);

  // The workflows.
  const release = await readFile(here('../.github/workflows/release.yml'), 'utf8');
  const jobs = Object.fromEntries(release.split('\njobs:\n')[1].split(/\n(?=  [\w-]+:\n)/).map((body) => [body.match(/^ {2}([\w-]+):/)[1], body]));
  const order = (job, names) => { let last = -1; for (const name of names) { const at = jobs[job].indexOf(`- name: ${name}\n`); assert.ok(at > last, `${job}: "${name}" is present and in order`); last = at; } };
  order('runtime-artifacts', ['Run runtime tests', 'Build release binaries', 'Prepare macOS code signing', 'Package release assets', 'Notarize the macOS commands and portable archive', 'Remove temporary Apple credentials', 'Verify the macOS files to publish', 'Smoke test portable application', 'Upload runtime artifacts']);
  order('desktop', ['Compile the macOS executables', 'Prepare macOS code signing', 'Stage runtime and sidecars', 'Build desktop bundles', 'Sign, notarize and staple the macOS app and disk image', 'Remove temporary Apple credentials', 'Package desktop release assets', 'Verify the macOS files to publish', 'Mount and smoke test the macOS app', 'Upload desktop artifacts']);
  order('publish', ['Merge installer manifest', 'Require notarized macOS files', 'Publish GitHub release']);
  for (const [name, body] of Object.entries(jobs)) {
    assert.ok(!body.includes('continue-on-error'), `${name} cannot ignore a failure`);
    for (const step of body.split(/\n(?= {6}- )/).slice(1)) {
      if (!/secrets\.APPLE_/.test(step)) continue;
      assert.match(step, /run: node scripts\/(?:prepare-apple-signing|notarize-macos)\.mjs|node scripts\/notarize-macos\.mjs desktop/, `${name}: Apple secrets reach only the steps that sign in or notarize`);
    }
    assert.ok(!/secrets\.APPLE_/.test(body.split('\n    steps:')[0]), `${name}: no Apple secret at job level`);
  }
  assert.ok(!/secrets\.APPLE_/.test(release.split('\njobs:\n')[0]));
  assert.ok(!/pull_request/.test(release.split('\njobs:\n')[0]), 'a pull request never runs the release workflow');
  for (const name of await readdir(here('../.github/workflows/'))) {
    if (name === 'release.yml') continue;
    const other = await readFile(here(`../.github/workflows/${name}`), 'utf8');
    assert.ok(!/secrets\.APPLE_|notarize-macos|gh release (?:create|upload)/.test(other), `${name} neither holds Apple secrets nor publishes macOS files`);
  }
  assert.match(await readFile(here('../.github/workflows/nightly.yml'), 'utf8'), /gh workflow run release\.yml/, 'a canary is published by the same workflow and gate');
  const preparer = await readFile(here('./prepare-apple-signing.mjs'), 'utf8');
  assert.ok(!/Object\.assign\(settings/.test(preparer), 'no notary credential enters GITHUB_ENV');

  if (onMac) {
    const real = join(root, 'real', APP_NAME);
    const cc = (path, args = []) => { const result = spawnSync('xcrun', ['clang', '-x', 'c', ...args, '-', '-o', path], { input: args.includes('-dynamiclib') ? 'int f(void){return 0;}' : 'int main(void){return 0;}', encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); };
    const build = async () => {
      await rm(join(root, 'real'), { recursive: true, force: true });
      const plain = join(root, 'plain');
      cc(plain);
      for (const path of [...Object.keys(APP_EXECUTABLES), 'Contents/Resources/runtime/vendor/autohand-cli/autohand-macos-arm64']) { await mkdir(dirname(join(real, path)), { recursive: true }); await copyFile(plain, join(real, path)); }
      cc(join(real, 'Contents/Resources/runtime/vendor/computer-use-lib.tmp'), ['-dynamiclib']);
      await mkdir(join(real, 'Contents/Resources/runtime/vendor/computer-use'), { recursive: true });
      await cp(join(real, 'Contents/Resources/runtime/vendor/computer-use-lib.tmp'), join(real, 'Contents/Resources/runtime/vendor/computer-use/libcua_driver_sdk.dylib'));
      await rm(join(real, 'Contents/Resources/runtime/vendor/computer-use-lib.tmp'));
      for (const path of ['autohand-cli/autohand-macos-arm64', 'computer-use/libcua_driver_sdk.dylib']) assert.equal(tool('/usr/bin/codesign', ['--force', '--options', 'runtime', '--sign', '-', join(real, 'Contents/Resources/runtime/vendor', path)]).status, 0);
      await writeFile(join(real, 'Contents/Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>ai.autohand.squad</string><key>CFBundleExecutable</key><string>autohand-squad</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
      await writeFile(join(real, 'Contents/Resources/runtime/server.mjs'), '// bridge\n');
    };
    await build();
    assert.equal((await machOFiles(real)).length, 7);
    const signedOrder = await signApp(real, { identity: '-' });
    assert.equal(signedOrder.at(-1), 'Contents/MacOS/autohand-squad', 'the bundle is sealed last');
    assert.equal(tool('/usr/bin/codesign', ['--verify', '--deep', '--strict', real]).status, 0);
    for (const [path, expected] of Object.entries(APP_EXECUTABLES)) {
      const shown = tool('/usr/bin/codesign', ['-dvvv', join(real, path)]).stderr;
      assert.ok(shown.includes(`Identifier=${expected.identifier}\n`), `${path} keeps ${expected.identifier}`);
      assert.match(shown, /flags=0x10002\(adhoc,runtime\)/);
      const keys = [...tool('/usr/bin/codesign', ['-d', '--entitlements', ':-', join(real, path)]).stdout.matchAll(/<key>([^<]+)/g)].map((match) => match[1]).sort();
      assert.deepEqual(keys, [...expected.entitlements].sort(), `${path} has only its own entitlements`);
    }
    const adhoc = (await verifyApp(real, { team: TEAM })).problems.join('\n');
    for (const reason of [/squad is ad-hoc/, /autohand-macos-arm64 is ad-hoc/, /Gatekeeper does not accept/, /no valid stapled/]) assert.match(adhoc, reason);
    assert.ok(!/strict verification|identifier|policy/.test(adhoc), 'the fixture is refused only for what it lacks');
    await writeFile(join(real, 'Contents/Resources/runtime/server.mjs'), '// changed\n');
    assert.match((await verifyApp(real, { team: TEAM })).problems.join('\n'), /fails deep strict verification/, 'a tampered file is refused');

    await build();
    await mkdir(join(real, 'Contents/Resources/runtime/node_modules/extra'), { recursive: true });
    cc(join(real, 'Contents/Resources/runtime/node_modules/extra/addon.node'), ['-dynamiclib']);
    const before = await sha256(join(real, 'Contents/MacOS/node'));
    await assert.rejects(signApp(real, { identity: '-' }), /Not in the macOS release policy: .*addon\.node/);
    assert.equal(await sha256(join(real, 'Contents/MacOS/node')), before, 'refused before anything was signed');
    await build();
    tool('/usr/bin/codesign', ['--remove-signature', join(real, 'Contents/Resources/runtime/vendor/autohand-cli/autohand-macos-arm64')]);
    await assert.rejects(signApp(real, { identity: '-' }), /codesign --verify failed/, 'an unsigned nested executable is refused');
    await build();
    const releaseRun = (command, args) => (args.includes('--sign') ? never() : tool(command, args));
    await assert.rejects(signApp(real, { identity: env.APPLE_SIGNING_IDENTITY, run: releaseRun }), /signed ad-hoc although team ABCDE12345/, 'an ad-hoc nested executable is refused in a release');

    // The disk image keeps its layout and gets the new app.
    await signApp(real, { identity: '-' });
    const source = join(root, 'layout'), dmg = join(root, 'bundle', 'dmg', 'Squad.dmg');
    await mkdir(join(source, APP_NAME), { recursive: true });
    await mkdir(dirname(dmg), { recursive: true });
    // The old app is as large as the new one, as in a release: its space is reused.
    await writeFile(join(source, APP_NAME, 'old'), Buffer.alloc(4 * 1024 * 1024, 7));
    await writeFile(join(source, '.VolumeIcon.icns'), 'layout');
    spawnSync('ln', ['-s', '/Applications', join(source, 'Applications')]);
    assert.equal(tool('/usr/bin/hdiutil', ['create', '-quiet', '-volname', 'Squad', '-srcfolder', source, '-fs', 'HFS+', '-format', 'UDZO', dmg]).status, 0);
    const previous = await sha256(dmg);
    await replaceAppInDmg(dmg, real);
    assert.notEqual(await sha256(dmg), previous);
    assert.deepEqual(await readdir(join(root, 'bundle')), ['dmg'], 'no scratch image is left beside the release');
    const mount = join(root, 'mount');
    await mkdir(mount);
    assert.equal(tool('/usr/bin/hdiutil', ['attach', dmg, '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount]).status, 0);
    try {
      assert.equal(await readFile(join(mount, '.VolumeIcon.icns'), 'utf8'), 'layout');
      assert.deepEqual((await readdir(mount)).filter((name) => !name.startsWith('.')).sort(), ['Applications', APP_NAME]);
      assert.ok(!(await readdir(join(mount, APP_NAME))).includes('old'));
      assert.equal(tool('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(mount, APP_NAME)]).status, 0, 'the copied app keeps its seal');
    } finally { tool('/usr/bin/hdiutil', ['detach', mount, '-force']); }
    tool('/usr/bin/codesign', ['--force', '--sign', '-', dmg]);
    const record = join(root, 'trust.json');
    await writeFile(record, '{"trust":"notarized"}');
    const blocked = spawnSync(process.execPath, [here('./verify-macos-release.mjs'), 'desktop', '--dmg', dmg, '--arch', 'arm64', '--team', TEAM, '--record', record], { encoding: 'utf8' });
    assert.equal(blocked.status, 1, 'the gate fails the job');
    for (const reason of [/disk image is not signed by team/, /Gatekeeper does not accept the disk image/, /The disk image has no valid stapled/]) assert.match(blocked.stderr, reason);
    await assert.rejects(stat(record), { code: 'ENOENT' }, 'a refused file leaves no trust record behind');
  }
} finally { await rm(root, { recursive: true, force: true }); }

console.log(`PASS macOS notarization: missing credentials, refused submissions, unstapled, tampered, ad-hoc, undecided and unrecorded files all block publication${onMac ? '; signing order, entitlements and the disk image rebuild ran for real' : ' (real codesign checks need a Mac)'}.`);

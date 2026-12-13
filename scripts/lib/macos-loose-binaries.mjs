// The commands a release publishes outside an app bundle (ADR-0307). With a
// release identity each is signed with the hardened runtime, a timestamp, no
// entitlements and its own name as identifier; an asset file's name carries
// the version, so codesign must not derive the identifier from it. Without an
// identity (local and pull-request builds) the linker's signature stays.
import { assertReleaseSignature, readMacSignature, signMacCode } from './macos-signing.mjs';

export function signLooseBinary(path, name, { identity, runCommand } = {}) {
  if (!identity || identity === '-') return false;
  signMacCode(path, { identity, identifier: name, ...(runCommand ? { runCommand } : {}) });
  assertReleaseSignature(readMacSignature(path, { runCommand }), identity, name);
  return true;
}

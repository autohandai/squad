// A live check uses the real Autohand account and the engines and providers
// configured on this machine, so it can cost money and act on real services
// (ADR-0302). It runs only when asked for by name with SQUAD_LIVE_CHECKS=1,
// and says so first; otherwise it skips and exits 0.
export const LIVE_OPT_IN = 'SQUAD_LIVE_CHECKS';

export function liveChecksAllowed(env = process.env) { return env[LIVE_OPT_IN] === '1'; }

export function requireLiveOptIn(name) {
  if (!liveChecksAllowed()) {
    console.log(`SKIP ${name}: a live check uses your real Autohand account and engines. Run it with ${LIVE_OPT_IN}=1 if you mean to.`);
    process.exit(0);
  }
  console.log(`LIVE ${name}: this uses your real Autohand account and the engines and providers configured on this machine.`);
}

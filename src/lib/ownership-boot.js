// What OwnershipBootstrap does with each event (ADR-0297). `mounted` is the
// ownership context the app was opened with (null before it opens).
//
// Events: `answer` (a context from /api/ownership/context or the event
// stream), `failure` (the poll could not get one), `stream-error` (the event
// stream dropped), `malformed` (an event that isn't a context), and
// `invalidated` (another part of Squad says ownership changed).
//
// Steps: `apply` (take the answer), `leave` (unmount and reload for the new
// ownership), `stay` (keep the app as it is and wait for the next answer),
// `show-error`, `poll`, `ignore`.
//
// A failure or a dropped stream while the app is open is a passing outage,
// not a change: the app's own reachability line covers it (ADR-0123). Before
// this, one failed poll unmounted the app and the next answer reloaded it to
// /squad, dropping the route and every stream in flight.
export function ownershipChanged(mounted, next) {
  return next?.generation !== mounted.generation || next?.state !== "ready" || next?.storageKey !== mounted.storageKey;
}

export function ownershipStep(mounted, event, { leaving = false } = {}) {
  const type = event?.type;
  if (!mounted) {
    if (type === "answer") return "apply";
    if (type === "failure") return "show-error";
    if (type === "stream-error") return "poll";
    return "ignore";
  }
  if (type === "failure" || type === "stream-error") return "stay";
  if (type === "malformed" || type === "invalidated") return "leave";
  if (type === "answer") return leaving || ownershipChanged(mounted, event.next) ? "leave" : "apply";
  return "ignore";
}

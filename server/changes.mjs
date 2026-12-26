// "Something changed" for open windows (ADR-0322), sent as `state.changed` on
// the window's existing owned event stream (GET /api/owned/events), so it
// costs no extra HTTP/1 connection slot.
//
// An open Squad window used to ask the bridge for runs, goals, queues, breaks,
// remote turns, work, routines and workflows every one to five seconds whether
// or not anything had happened: about 260 requests a minute with nobody using
// the app. The window now asks at those rates only while something is in
// flight, and otherwise waits for this signal (with a slow safety poll).
//
// A change is noted when
//   - any bridge event fires (chat started or finished, run finished, channels
//     changed, connectors changed, ...),
//   - any request that can change state succeeds (every method except GET,
//     HEAD and OPTIONS, from any client: this window, another window, the
//     phone host, the CLI, MCP, a remote bridge), except the window's own
//     status reports, which change nothing a window shows,
//   - a run is added to or removed from the run table (routines, mail,
//     workflows and handoffs start runs without a request).
// Topics are only hints for logs and checks: a window refreshes everything it
// polls on any change, so a missing topic can never hide an update.

import { EventEmitter } from "node:events";
import { bridgeEvents } from "./events.mjs";

export const bridgeChanges = new EventEmitter();
bridgeChanges.setMaxListeners(0);

export function noteChange(topic = "state") {
  bridgeChanges.emit("change", String(topic));
}
bridgeEvents.on("*", (event) => noteChange(event?.name || "event"));

const REPORTS = new Set(["/api/notifications/focus", "/api/status/snapshot", "/api/window-approvals"]);

/** Whether a finished request should be announced as a change. */
export function requestChanges(method, pathname) {
  if (["GET", "HEAD", "OPTIONS"].includes(String(method).toUpperCase())) return false;
  if (!String(pathname).startsWith("/api/")) return false;
  if (REPORTS.has(pathname)) return false;
  // POST /api/members/:id/activity appends to a log no poller shows.
  if (/^\/api\/members\/[^/]+\/activity$/.test(pathname)) return false;
  return true;
}

/**
 * Calls `send(topics)` at most once per `coalesceMs` while changes arrive, so
 * a burst (a chat finishing writes runs, queues and channels) costs a window
 * one refresh. Returns the unsubscribe function.
 */
export function subscribeChanges(send, { coalesceMs = 100 } = {}) {
  const topics = new Set();
  let timer = null;
  const flush = () => { timer = null; const list = [...topics]; topics.clear(); send(list); };
  const changed = (topic) => { topics.add(topic); timer ||= setTimeout(flush, coalesceMs); };
  bridgeChanges.on("change", changed);
  return () => { bridgeChanges.off("change", changed); clearTimeout(timer); timer = null; };
}

/** A Map that notes a change whenever an entry is added or removed. */
export class ChangeNotingMap extends Map {
  constructor(topic, entries) {
    super(entries);
    this.topic = topic;
  }
  set(key, value) {
    super.set(key, value);
    if (this.topic) noteChange(this.topic);
    return this;
  }
  delete(key) {
    const removed = super.delete(key);
    if (removed) noteChange(this.topic);
    return removed;
  }
  clear() {
    const had = this.size > 0;
    super.clear();
    if (had) noteChange(this.topic);
  }
}

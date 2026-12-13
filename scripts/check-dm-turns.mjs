#!/usr/bin/env node
// Direct-message turns in flight belong to the window, not to the open
// conversation (ADR-0298). Pure: the registry and the stream ceiling.
//
// Proves: a turn begun in one conversation is still sending, and can still
// be stopped, after that conversation unmounts and another mounts; a stale
// end (an older turn finishing late) doesn't clear a newer one; listeners
// hear every change; the stream ceiling aborts a turn and says it was the
// ceiling, not the person.
import assert from "node:assert/strict";
import { anySignal, createTurnRegistry, withCeiling } from "../src/lib/dm-turns.js";

const turns = createTurnRegistry();
let heard = 0;
const unsubscribe = turns.subscribe(() => { heard++; });

// A turn outlives the view that started it.
const first = turns.begin("eva");
assert.equal(turns.isSending("eva"), true);
assert.equal(turns.isSending("noah"), false);
assert.deepEqual(turns.sending(), { eva: true });
assert.equal(heard, 1);
// ...the conversation unmounts and a new one mounts: it reads the registry.
assert.equal(turns.isSending("eva"), true, "back in the chat, Stop is still there and Enter queues");
assert.equal(turns.abort("eva"), true, "and Stop still reaches the stream");
assert.equal(first.signal.aborted, true);
assert.equal(turns.abort("noah"), false);

// An older turn ending late doesn't clear a newer one.
const second = turns.begin("eva");
assert.equal(turns.end("eva", first), false, "a stale end is ignored");
assert.equal(turns.isSending("eva"), true);
assert.equal(turns.end("eva", second), true);
assert.equal(turns.isSending("eva"), false);
assert.equal(heard, 3, "begin, begin, end");
const version = turns.version();
turns.end("eva", second);
assert.equal(turns.version(), version, "a no-op end notifies nobody");
unsubscribe();

// anySignal: either aborts it.
{
  const person = new AbortController(), other = new AbortController();
  const both = anySignal([person.signal, other.signal, undefined]);
  assert.equal(both.aborted, false);
  other.abort();
  assert.equal(both.aborted, true);
  assert.equal(anySignal([AbortSignal.abort()]).aborted, true, "an already aborted signal aborts it at once");
}

// The ceiling: a timeout aborts and is reported as the ceiling.
{
  const person = new AbortController();
  const ceiling = withCeiling(person.signal, 10);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(ceiling.signal.aborted, true);
  assert.equal(ceiling.timedOut(), true, "it ran past the ceiling");
  ceiling.clear();
  const stopped = new AbortController();
  const bounded = withCeiling(stopped.signal, 1000);
  stopped.abort();
  assert.equal(bounded.signal.aborted, true);
  assert.equal(bounded.timedOut(), false, "a Stop is a Stop, not a timeout");
  bounded.clear();
  const none = withCeiling(person.signal, 0);
  assert.equal(none.signal, person.signal, "no ceiling (a goal) keeps the person's signal");
  assert.equal(none.timedOut(), false);
}

console.log("check-dm-turns: ok (a turn outlives its conversation view, Stop still reaches it, stale ends are ignored, the stream ceiling aborts and says so)");

// What each member is doing right now, for a paired phone's lock screen and
// widgets (host contract 0.19, ADR-0329).
//
// A turn's own stream is the only source: the stage comes from the tool the
// engine just started, step counts from the checklist the member reported
// (server/work-progress.mjs), "waiting" from a permission or a question sent
// to the person, and the result from how the turn ended. Nothing is
// estimated: a turn with no checklist has no step counts, and a stage is one
// of a fixed list of words, never text the member wrote, because the phone
// shows it on a locked screen and Apple carries it in clear (ADR-0324).
import { EventEmitter } from 'node:events';

/** The fixed stage words a phone may show. Keep in step with squad-mobile `ActivityStage`. */
export const STAGES = Object.freeze(['thinking', 'reading', 'editing', 'running', 'testing', 'searching', 'computer', 'planning', 'delegating', 'writing']);
export const STATES = Object.freeze(['working', 'waiting', 'done', 'failed', 'stopped']);

const TESTS = /\b(jest|vitest|pytest|rspec|mocha|playwright|cypress|xcodebuild\s+test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\S*|(?:cargo|go|swift|dotnet|mix|flutter|deno|gradle\S*|mvn)\s+test)\b/i;

const WORDS = [
  ['planning', ['todowrite', 'todo', 'todos', 'plan']],
  ['computer', ['computer', 'screen', 'screenshot', 'click', 'mouse', 'keyboard', 'browser']],
  ['searching', ['fetch', 'web', 'http', 'websearch', 'webfetch']],
  ['delegating', ['assign', 'delegate', 'handoff']],
  ['editing', ['write', 'edit', 'multiedit', 'patch', 'create', 'delete', 'move', 'rename', 'replace']],
  ['reading', ['read', 'grep', 'glob', 'list', 'find', 'search', 'view', 'cat', 'ls']],
];
const COMMANDS = ['shell', 'bash', 'command', 'exec', 'terminal', 'run'];

/** The stage a tool call stands for, or '' when the tool says nothing about it. */
export function stageOfTool(name, args = {}) {
  // `run_command`, `mcp__shell__exec`, `TodoWrite`: the last part, in words.
  const tool = String(name || '').split(/__|\.|\//).filter(Boolean).at(-1) || '';
  const words = new Set([tool.toLowerCase(), ...tool.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean)]);
  if (!tool) return '';
  if (COMMANDS.some(word => words.has(word))) {
    const command = typeof args?.command === 'string' ? args.command : Array.isArray(args?.command) ? args.command.join(' ') : String(args?.cmd || args?.script || '');
    return TESTS.test(command) ? 'testing' : 'running';
  }
  return WORDS.find(([, list]) => list.some(word => words.has(word)))?.[0] || '';
}

/** Steps done and in all, from a reported checklist; null when there is none worth counting. */
export function stepsOf(items) {
  const list = (Array.isArray(items) ? items : []).filter(item => item && item.status !== 'cancelled');
  if (list.length < 2) return null;
  return { stepsDone: list.filter(item => item.status === 'completed').length, stepsTotal: Math.min(list.length, 99) };
}

/**
 * `keepMs`: how long a finished turn's result stays readable, so a phone that
 * was away learns how it ended. `expectMs`: how long a phone's message may
 * wait for its turn to start.
 */
export function createMemberActivity({ now = Date.now, keepMs = 10 * 60_000, expectMs = 60 * 60_000 } = {}) {
  const records = new Map(), expected = new Map(), events = new EventEmitter();
  events.setMaxListeners(32);
  let sequence = 0;
  const changed = record => { record.revision += 1; events.emit('change', view(record)); };
  const view = record => ({
    id: record.id, memberID: record.memberID, state: record.state, stage: record.stage,
    ...(record.steps && record.state !== 'failed' && record.state !== 'stopped' ? record.steps : {}),
    startedAt: new Date(record.startedAt).toISOString(), ...(record.endedAt ? { endedAt: new Date(record.endedAt).toISOString() } : {}),
    askedBy: [...record.askedBy],
  });
  function prune() {
    for (const [id, record] of records) if (record.endedAt && now() - record.endedAt > keepMs) records.delete(id);
    for (const [id, devices] of expected) {
      for (const [device, at] of devices) if (now() - at > expectMs) devices.delete(device);
      if (!devices.size) expected.delete(id);
    }
  }
  return {
    /** A phone sent this member a message: the turn that answers it is that phone's. */
    expect(memberID, deviceID) {
      if (!memberID || !deviceID) return;
      const devices = expected.get(memberID) || new Map(); devices.set(deviceID, now()); expected.set(memberID, devices);
    },
    /** The message was refused: no turn will answer it. */
    unexpect(memberID, deviceID) { expected.get(memberID)?.delete(deviceID); },
    /** A turn starts. Returns its handle; every method is a no-op once another turn replaced it. */
    begin(memberID, { quiet = false } = {}) {
      prune();
      const id = String(memberID || '');
      const idle = { observe: stream => stream, finish() {} };
      if (!id || quiet) return idle;
      const live = records.get(id);
      // A second turn for a member already at work (a channel mention during a
      // reply) does not take the lock screen from the first.
      if (live && !live.endedAt) return idle;
      sequence += 1;
      const record = { id: `${now().toString(36)}-${sequence}`, memberID: id, state: 'working', stage: 'thinking', steps: null, startedAt: now(), endedAt: 0, askedBy: new Set(expected.get(id)?.keys() || []), revision: 0 };
      expected.delete(id);
      records.set(id, record);
      changed(record);
      const current = () => records.get(id) === record && !record.endedAt;
      const set = patch => {
        if (!current()) return;
        let different = false;
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined || JSON.stringify(record[key]) === JSON.stringify(value)) continue;
          record[key] = value; different = true;
        }
        if (different) changed(record);
      };
      function finish(state = 'done') {
        if (!current()) return;
        record.state = STATES.includes(state) ? state : 'failed'; record.endedAt = now();
        changed(record);
      }
      function note(event, data) {
        if (event === 'progress') { const steps = stepsOf(data?.items); if (steps) set({ steps }); return; }
        if (event === 'done') { finish(data?.declined ? 'failed' : 'done'); return; }
        if (event === 'error') { finish('failed'); return; }
        if (event !== 'sdk' || !data) return;
        if (data.type === 'permission_request' || data.type === 'question_request') { set({ state: 'waiting' }); return; }
        if (data.type === 'tool_start') { set({ state: 'working', stage: stageOfTool(data.tool?.name || data.toolName, data.tool?.args || data.args) || undefined }); return; }
        if (data.type === 'tool_end' || data.type === 'tool_update') { set({ state: 'working' }); return; }
        if (data.type === 'message_delta' && data.delta && !data.thought) set({ state: 'working', stage: 'writing' });
      }
      return {
        /** Wraps the turn's stream; what passes through is untouched. */
        observe: stream => ({ ...stream, send(event, data) { try { note(event, data); } catch { /* Reporting never breaks a reply. */ } return stream.send(event, data); } }),
        finish,
      };
    },
    /** The member's current or just-finished turn as one phone sees it, or null. */
    forPhone(memberID, deviceID) {
      prune();
      const record = records.get(String(memberID || ''));
      if (!record) return null;
      const { askedBy, memberID: _member, ...rest } = view(record);
      return { ...rest, asked: askedBy.includes(deviceID) };
    },
    all: () => { prune(); return [...records.values()].map(view); },
    on(listener) { events.on('change', listener); return () => events.off('change', listener); },
  };
}

/** The bridge's one tracker: turns report to it, the phone host reads it. */
export const memberActivity = createMemberActivity();

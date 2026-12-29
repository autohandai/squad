#!/usr/bin/env node
// What a member may be told about other members (ADR-0316): turns in channels
// and groups it is in now, and member-to-member messages it sent or answered.
// Never the owner's one-to-one chats with another member, and nothing whose
// origin can't be proven. In process, fixture runs: no bridge, no engine, no
// browser.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildRecall, collectRecallSources } from '../server/chats/recall.mjs';
import { historyRecord, runFromRecord } from '../server/runs/history.mjs';
import { transcriptFromRuns } from '../server/chats/transcript.mjs';
import { typedByOwner } from '../server/memory/owner-turn.mjs';
import { attachmentReferences } from '../src/lib/attachments.js';
import { teamMessagePrompt } from '../server/team/service.mjs';

const at = '2026-12-02T00:00:00.000Z';
const channels = [
  { id: 'private', name: 'board', visibility: 'private', memberIds: ['noah', 'eva'] },
  { id: 'group', name: 'trio', kind: 'group', visibility: 'private', memberIds: ['noah', 'eva'] },
  { id: 'public', name: 'ops', visibility: 'public', memberIds: ['noah'] },
];
const base = { mode: 'chat', kind: 'chat', status: 'completed', agentId: 'noah', logs: [], startedAt: at, finishedAt: at };
const turn = (id, channel, extra = {}) => ({ ...base, id, title: `TEXT_${id}`, reply: `TEXT_${id}`, ...(channel === undefined ? {} : { channel }), ...extra });
const restart = (run) => runFromRecord(JSON.parse(JSON.stringify(historyRecord(run))));
async function told(memberId, run, { state = { channels, messages: [] }, chats = [] } = {}) {
  const sources = await collectRecallSources({ memberId, runs: new Map(run ? [[run.id, run]] : []), store: { listAll: async () => chats }, readChannelsState: async () => { if (state instanceof Error) throw state; return state; } });
  return buildRecall(sources, { now: Date.parse(at) }).text;
}

// Noah asks Eva from a private channel's thread. server.mjs starts a bridge
// when imported, so its own functions are taken from its source and run with
// stand-ins; the engine's turn is not real, its record is.
const source = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
const take = (name) => { const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm')); assert.ok(start >= 0, `server.mjs has ${name}`); return source.slice(start, source.indexOf('\n}', start) + 2); };
async function teamMessageRun() {
  let payload;
  const runs = new Map();
  const stand = {
    agentTelemetry: { start() {} }, typedByOwner, attachmentReferences,
    readChannelsState: async () => ({ agentChannelAccess: { eva: { agent: { id: 'eva', name: 'Eva', workspace: '/fixture' } } } }),
    memberAvailability: { assertCanWork: async () => {} }, normalizeAgentProjects: () => [], mutateChannelsState: async () => {},
    chatOnce: async (input) => { payload = input; return { reply: 'TEXT_team' }; }, teamMessagePrompt, emitBridgeEvent: () => {},
    assertTaskNotDeleted: () => {}, harnessAssignmentFromAgent: () => ({ id: 'autohand' }), ownerTaskId: () => '', isExternalHarness: () => false,
    join: (...parts) => parts.join('/'), runLogsDir: '/fixture', retryLaunch: () => null, runs, runHistory: { persist() {} },
  };
  const names = ['boundedPasted', 'deliverTeamMessage', 'beginChatRun', 'isPersonTurn', 'answersTeammate', 'channelContextFromPayload', 'normalizeChannelVisibility', 'normalizeChannelMemberIds'];
  const api = new Function(...Object.keys(stand), `${names.map(take).join('\n')}\nreturn { deliverTeamMessage, beginChatRun };`)(...Object.values(stand));
  await api.deliverTeamMessage({ from: { id: 'noah', name: 'Noah' }, to: { id: 'eva', name: 'Eva' }, message: 'TEXT_team', depth: 1, deliveryId: 'delivery-1', channel: { channelId: 'private', threadId: 't1', parentMessageId: 'm1' } });
  const run = api.beginChatRun(payload, 'team', Date.parse(at));
  return { ...run, status: 'completed', finishedAt: at, reply: 'TEXT_team' };
}
const team = await teamMessageRun();
const oneToOne = [{ memberId: 'noah', id: 'c1', title: 'TEXT_saved', turns: 2, endedAt: at, digest: { lastReply: 'TEXT_saved' } }];

const cases = [
  // Channels and groups.
  ['a private channel turn stays from a non-member', 'alex', turn('private', { channelId: 'private' }), false],
  ['a private channel turn reaches a member', 'eva', turn('private', { channelId: 'private' }), true],
  ['a group turn stays from a non-member', 'alex', turn('group', { channelId: 'group' }), false],
  ['a group turn reaches a member', 'eva', turn('group', { channelId: 'group' }), true],
  ['a public channel the member is not in stays out', 'alex', turn('public', { channelId: 'public' }), false],
  ['a turn in a channel that no longer exists stays out', 'alex', turn('gone', { channelId: 'gone', memberIds: ['alex'] }), false],
  ['membership is the channel\'s now, not the turn\'s then', 'alex', turn('then', { channelId: 'private', memberIds: ['noah', 'alex'] }), false],
  ['a channel turn stays out when channels cannot be read', 'eva', turn('unreadable', { channelId: 'group' }), false, { state: new Error('unreadable') }],
  ['a channel turn survives a restart for a member', 'eva', restart(turn('restarted', { channelId: 'private' })), true],
  ['and still not for anyone else', 'alex', restart(turn('restarted', { channelId: 'private' })), false],
  // The owner's one-to-one chats.
  ['the owner\'s one-to-one turn with another member stays out', 'alex', turn('dm', null, { person: true }), false],
  ['and after a restart', 'alex', restart(turn('dm', null, { person: true })), false],
  ['the owner\'s saved chats with another member stay out', 'alex', null, false, { chats: oneToOne, id: 'saved' }],
  // Origin unknown.
  ['a turn with no channel recorded stays out', 'alex', turn('unrecorded', undefined), false],
  ['a channel turn saved without its channel stays out', 'eva', restart(turn('lost', undefined)), false],
  // Member-to-member.
  ['a message between two members stays from a third, even one in the thread\'s channel list then', 'alex', team, false],
  ['the sender is told of its own message', 'noah', team, true],
  ['the sender is told after a restart', 'noah', restart(team), true],
  ['a third member is not told after a restart', 'alex', restart(team), false],
];
const failures = [];
for (const [label, memberId, run, expected, options = {}] of cases) {
  const got = (await told(memberId, run, options)).includes(`TEXT_${options.id || run.id}`);
  console.log(`${got === expected ? 'PASS' : 'FAIL'} ${label}`);
  if (got !== expected) failures.push(label);
}
// A member's own saved chats are its own.
assert.ok((await told('noah', null, { chats: oneToOne })).includes('TEXT_saved'), 'a member is told of its own chats');
// A teammate's message is not what the person typed: it isn't a bubble of
// theirs in the owner's chat with the member that answered it.
for (const [label, run] of [['live', team], ['after a restart', restart(team)]]) {
  const shown = transcriptFromRuns(new Map([[run.id, run]]), { memberId: 'eva' }).messages ?? transcriptFromRuns(new Map([[run.id, run]]), { memberId: 'eva' });
  const got = JSON.stringify(shown).includes('TEXT_team');
  console.log(`${got ? 'FAIL' : 'PASS'} the owner's chat with Eva doesn't show Noah's message as the owner's, ${label}`);
  if (got) failures.push(`transcript ${label}`);
}
const typed = turn('typed', null, { person: true, agentId: 'eva', personPrompt: 'TEXT_typed' });
assert.ok(JSON.stringify(transcriptFromRuns(new Map([['typed', typed]]), { memberId: 'eva' })).includes('TEXT_typed'), 'what the person typed is still shown');
// Nor is it the person being active (ADR-0125) or asking again (ADR-0124). The
// statement and functions are server.mjs's own.
const started = source.match(/^  emitBridgeEvent\("chat\.started", .*\);$/m)?.[0];
assert.ok(started, 'server.mjs emits chat.started');
const signals = (payload, { pending = false } = {}) => {
  const events = [], runs = new Map([['old', { ...base, id: 'old', agentId: 'eva', prompt: 'PROMPT_old', startedAt: new Date().toISOString(), channel: null, teamMessage: payload.teamMessage ? { fromId: 'noah' } : null }]]);
  const stand = { runs, emitBridgeEvent: (type, data) => events.push({ type, ...data }), replyProposedSchedule: () => false, AUTOMATION_NUDGE_TTL_MS: 1e9, SEVERITY: {}, logEvent() {}, repeatedWorkSignal: (prompt, earlier) => ({ kind: 'repeat', phrase: earlier.join() }), automationNudges: new Map(pending ? [['eva', { at: Date.now() }]] : []), memberId: 'eva', payload };
  const names = ['isPersonTurn', 'answersTeammate', 'previousPersonPrompts', 'noteAutomationNudge', 'takeAutomationNudge', 'channelContextFromPayload', 'normalizeChannelVisibility', 'normalizeChannelMemberIds'];
  const api = new Function(...Object.keys(stand), `${names.map(take).join('\n')}\n${started}\nreturn { previousPersonPrompts, noteAutomationNudge, takeAutomationNudge };`)(...Object.values(stand));
  const taken = Boolean(api.takeAutomationNudge(payload));
  const earlier = api.previousPersonPrompts('eva', 'now');
  api.noteAutomationNudge(payload, { channelActions: [] }, 'now');
  return { person: events[0].person, taken, earlier: earlier.length, noted: stand.automationNudges.has('eva') };
};
const fromNoah = { agentId: 'eva', prompt: 'x', requestId: 'd1', ephemeralSession: true, teamMessage: { deliveryId: 'd1', fromId: 'noah' } };
const fromOwner = { agentId: 'eva', prompt: 'x', requestId: 'chat-1' };
for (const [label, got, expected] of [
  ['a teammate\'s message is not the person being active and sets no nudge', signals(fromNoah), { person: false, taken: false, earlier: 0, noted: false }],
  ['a teammate\'s message doesn\'t use up the person\'s nudge', { taken: signals(fromNoah, { pending: true }).taken }, { taken: false }],
  ['the person\'s message still does all of it', signals(fromOwner), { person: true, taken: false, earlier: 1, noted: true }],
  ['and takes a waiting nudge', { taken: signals(fromOwner, { pending: true }).taken }, { taken: true }],
  ['a task a teammate assigned is unchanged', { person: signals({ agentId: 'eva', prompt: 'x', requestId: 'queue-1', teamMessage: { ancestorIds: ['noah'] } }).person }, { person: true }],
]) {
  const same = JSON.stringify(got) === JSON.stringify(expected);
  console.log(`${same ? 'PASS' : 'FAIL'} ${label}${same ? '' : `: ${JSON.stringify(got)}`}`);
  if (!same) failures.push(label);
}
assert.deepEqual(failures, []);
console.log(`Recall membership passed: ${cases.length + 9} cases.`);

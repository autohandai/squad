import assert from 'node:assert/strict';
import { createTeamChannels, savedChannelContext } from '../server/team/channels.mjs';
import { channelShellLine } from '../src/lib/composer-syntax.js';
import { channelMessageTime } from '../src/lib/channel-replies.js';
import { channelRelayTargets, channelRelayPrompt } from '../src/lib/channel-mentions.js';

const roster = [{ id: 't', name: 'Tūī' }, { id: 'k', name: 'Kea' }, { id: 'm', name: 'Mara' }];
const channel = { id: 'chan1', name: 'roster-handover', memberIds: ['t', 'k', 'm'], projects: [
  { name: 'Website', path: '/web' }, { name: 'Mobile', path: '/app' },
] };
const at = n => new Date(1700000000000 + n * 1000).toISOString();
const answer = { id: 'answer', channelId: 'chan1', threadId: 'a', role: 'agent', agentId: 'm', body: 'All tests passed.', createdAt: at(1), completedAt: at(4), updatedAt: at(5), status: 'complete' };
const messages = [
  answer,
  { ...answer, id: 'brief', body: 'Check the exit code.', completedAt: at(2) },
  { ...answer, id: 'review', body: 'The exit code must be zero.', agentId: 'k', completedAt: at(3), trace: { toolCalls: [{ name: 'private_tool' }] } },
  { ...answer, id: 'secret', channelId: 'other', body: 'other conversation' },
  { ...answer, id: 'work', status: 'loading', body: 'incomplete work' },
  { ...answer, id: 'prompt', threadId: 'b', role: 'user', body: 'Do it now.' },
];
const state = { messages, agentChannelAccess: Object.fromEntries(roster.map(agent => [agent.id, { agent }])), channels: [channel], threads: [{ id: 'a', channelId: 'chan1' }] };
const api = createTeamChannels({ read: async () => state });
for (const channel_id of [channel.id, channel.name, '#Roster-handover']) {
  const rows = await api.read('k', { channel_id, thread_id: 'a' });
  assert.equal(rows.channelId, channel.id);
  assert.deepEqual(rows.messages.filter(m => m.status === 'complete').map(m => m.id), ['brief', 'review', 'answer']);
}
assert.equal(channelMessageTime(answer), at(4));
assert.equal(channelMessageTime(messages[4]), at(1));
const context = savedChannelContext(state, channel, { threadId: 'b', parentMessageId: 'prompt' }, 'Do it now.');
assert.match(context, /chan1/);
assert.match(context, /The exit code must be zero/);
assert.doesNotMatch(context, /other conversation|incomplete work|private_tool|Do it now/);
state.channels.push({ ...channel, id: 'other', memberIds: ['m'] });
assert.equal((await api.read('k', { channel_id: channel.name })).channelId, 'chan1');
await assert.rejects(api.read('m', { channel_id: channel.name }), { status: 403 });
await assert.rejects(api.read('k', { channel_id: 'other' }), { status: 403 });
await assert.rejects(api.read('k', { channel_id: channel.id, thread_id: 'foreign' }), { status: 404 });
assert.deepEqual(channelRelayTargets('@Tūī @here @Kea', channel, roster, 'k', 1), [roster[0]]);
assert.deepEqual(channelRelayTargets('@Tui', channel, roster, 'k', 3), []);
assert.deepEqual(channelRelayTargets('Finished.', channel, roster, 'k', 1), []);
assert.match(channelRelayPrompt(roster[0], roster[1], 'Review', channel, roster), /@Tūī/);
for (const [line, workspace] of [['!pwd', '/web'], ['@Mobile !pwd', '/app'], ['!@mobile pwd', '/app'], ['! @Mobile pwd', '/app']]) {
  const result = channelShellLine(line, channel.projects);
  assert.equal(result.command, 'pwd');
  assert.equal(result.workspace, workspace);
}
assert.equal(channelShellLine('@Tūī check !pwd', channel.projects), null);
assert.equal(channelShellLine('!echo @Mobile', channel.projects).command, 'echo @Mobile');
assert.ok(channelShellLine('!pwd', []).error);
assert.ok(channelShellLine('!@unknown pwd', channel.projects).error);
assert.ok(channelShellLine('!@Website pwd', [...channel.projects, channel.projects[0]]).error);
console.log('Channel handover passed for project commands, chronological replies, scoped history, names and return mentions.');

// MCP resources and prompts (ADR-0359): what a person picks from their app's
// own attach or slash menu, without a model deciding to call a tool.
//
//   squad://members/<id>    who they are, what they run on, their latest messages
//   squad://channels/<id>   a channel's newest messages
//   squad://artifacts/<id>  a published artifact, its text when it has any
//   squad://approvals       what waits for the person
//   squad://tasks           unfinished tasks
//
// A client may subscribe to approvals and tasks and is told when they change.
import { isPrivateFile } from '../git/private-files.mjs';

const NEWEST = 30, ARTIFACT_CHARS = 200_000;
const fail = (message) => Object.assign(new Error(message), { rpc: -32602 });
const line = (value, limit = 300) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
const uriOf = (kind, id) => `squad://${kind}/${encodeURIComponent(id)}`;

export const SUBSCRIBABLE = ['squad://approvals', 'squad://tasks'];
export const RESOURCE_TEMPLATES = [
  { uriTemplate: 'squad://members/{member_id}', name: 'member', title: 'Squad member', description: 'A member\'s profile and latest messages', mimeType: 'text/markdown' },
  { uriTemplate: 'squad://channels/{channel_id}', name: 'channel', title: 'Squad channel', description: 'A channel\'s newest messages', mimeType: 'text/markdown' },
  { uriTemplate: 'squad://artifacts/{artifact_id}', name: 'artifact', title: 'Squad artifact', description: 'A published artifact', mimeType: 'text/markdown' },
];

const PROMPTS = [
  { name: 'ask_member', title: 'Ask a Squad member', description: 'Send a question to a member and bring back the answer.', arguments: [{ name: 'member', description: 'Name of the member', required: true }, { name: 'question', description: 'What to ask', required: true }],
    text: ({ member, question }) => `Ask ${member} in my Autohand Squad this, and tell me the answer:\n\n${question}\n\nFind them with list_members, send it with message_member, and wait with wait_for_reply.` },
  { name: 'give_task', title: 'Give a task to the Squad', description: 'Choose the member who can finish it and assign it.', arguments: [{ name: 'task', description: 'What should be done', required: true }],
    text: ({ task }) => `Give this to the best member of my Autohand Squad:\n\n${task}\n\nLook at list_members for who fits and get_usage for whose engine has room. Tell me who you chose and why, then use assign_task.` },
  { name: 'review_changes', title: 'Review a member\'s changes', description: 'Read a member\'s file changes and say what to fix.', arguments: [{ name: 'member', description: 'Name of the member', required: true }],
    text: ({ member }) => `Review the file changes of ${member} in my Autohand Squad. Read them with get_changes. List real problems first, with the file and line, then anything minor. Don't change files.` },
  { name: 'squad_status', title: 'What is my Squad doing?', description: 'Work under way, what finished, and what waits for you.', arguments: [],
    text: () => 'Tell me how my Autohand Squad is doing: unfinished work from list_tasks, and what waits for me from list_pending_approvals. Put what needs me first. Keep it short.' },
];

export function createResources(bridge, tools) {
  const markdown = (uri, text, mimeType = 'text/markdown') => ({ contents: [{ uri, mimeType, text }] });
  return {
    async list() {
      const [members, channels, artifacts] = await Promise.all([
        tools.list_members().then((data) => data.members), tools.list_channels().then((data) => data.channels).catch(() => []), tools.list_artifacts({ limit: 50 }).then((data) => data.artifacts).catch(() => []),
      ]);
      return { resources: [
        { uri: 'squad://approvals', name: 'approvals', title: 'Waiting for you', description: 'Requests only you can answer, in Squad', mimeType: 'text/markdown' },
        { uri: 'squad://tasks', name: 'tasks', title: 'Unfinished tasks', description: 'What members have on their plate', mimeType: 'text/markdown' },
        ...members.map((row) => ({ uri: uriOf('members', row.id), name: row.name, title: row.name, description: `Squad member${row.role ? `, ${row.role}` : ''}`, mimeType: 'text/markdown' })),
        ...channels.map((row) => ({ uri: uriOf('channels', row.id), name: `#${row.name}`, title: `#${row.name}`, description: 'Squad channel', mimeType: 'text/markdown' })),
        ...artifacts.map((row) => ({ uri: uriOf('artifacts', row.id), name: row.title || row.id, title: row.title || row.id, description: 'Squad artifact', mimeType: 'text/markdown' })),
      ] };
    },
    async read(uri) {
      const [, kind, encoded] = /^squad:\/\/([a-z]+)(?:\/([^/]+))?$/.exec(String(uri || '')) || [];
      let id; try { id = encoded ? decodeURIComponent(encoded) : ''; } catch { throw fail(`Unknown resource ${uri}`); }
      if (kind === 'approvals' && !id) {
        const { pending, could_not_read: unread } = await tools.list_pending_approvals();
        return markdown(uri, [`# Waiting for you (${pending.length})`, ...pending.map((row) => `- ${row.kind}: ${line(row.summary)}`), pending.length ? 'Answer these in Autohand Squad.' : 'Nothing waits for you.', ...(unread ? [`Could not read: ${unread.join(', ')}`] : [])].join('\n'));
      }
      if (kind === 'tasks' && !id) {
        const [{ tasks, total }, { members }] = await Promise.all([tools.list_tasks({ limit: 100 }), tools.list_members()]);
        const names = new Map(members.map((row) => [row.id, row.name]));
        return markdown(uri, [`# Unfinished tasks (${total})`, ...tasks.map((row) => `- ${line(row.title, 160)} (${row.status}, ${names.get(row.memberId || row.member_id) || 'a member'}, task ${row.id})`)].join('\n'));
      }
      if (kind === 'members' && id) {
        const [profile, talk] = await Promise.all([tools.get_member_profile({ member_id: id }), tools.get_conversation({ member_id: id, limit: 10 }).catch(() => null)]);
        const turns = (talk?.messages || []).filter((turn) => turn.body);
        return markdown(uri, [`# ${profile.name}`, [profile.role, profile.harness?.id && `runs on ${profile.harness.id}`].filter(Boolean).join(', '), `Member id: ${id}`, profile.description || '', ...(turns.length ? ['', '## Latest messages', ...turns.map((turn) => `**${turn.role === 'user' ? 'You' : profile.name}:** ${line(turn.body, 2000)}`)] : [])].join('\n'));
      }
      if (kind === 'channels' && id) {
        const { channel, messages, total } = await tools.get_messages({ channel_id: id, limit: NEWEST });
        return markdown(uri, [`# #${channel.name}`, `Newest ${messages.length} of ${total} messages.`, '', ...messages.map((row) => `**${row.authorName || row.role}:** ${line(row.body, 2000)}`)].join('\n'));
      }
      if (kind === 'artifacts' && id) {
        const artifact = await tools.get_artifact({ artifact_id: id });
        const mime = String(artifact.mediaType || artifact.mimeType || artifact.mime || '');
        const readable = /^text\/|json|xml|javascript/.test(mime) && !isPrivateFile(artifact.filename || artifact.name || '');
        const text = readable ? await bridge.text(`/api/artifacts/${encodeURIComponent(id)}/content`, { limit: ARTIFACT_CHARS }) : '';
        return text ? markdown(uri, text, mime.split(';')[0]) : markdown(uri, `# ${artifact.title || id}\n${artifact.description || ''}\nType: ${mime || 'unknown'}. Open it in Autohand Squad.`);
      }
      throw fail(`Unknown resource ${uri}`);
    },
    async prompts() {
      const { recipes } = await tools.list_recipes().catch(() => ({ recipes: [] }));
      return { prompts: [...PROMPTS.map(({ text: _text, ...row }) => row), ...recipes.map((row) => ({ name: `recipe:${row.recipe_id}`, title: row.name, description: row.description || 'A saved Squad recipe', arguments: [{ name: 'details', description: 'What is different this time', required: false }] }))] };
    },
    async prompt(name, args = {}) {
      const say = (description, text) => ({ description, messages: [{ role: 'user', content: { type: 'text', text } }] });
      const own = PROMPTS.find((row) => row.name === name);
      if (own) {
        const missing = own.arguments.filter((row) => row.required && !String(args[row.name] || '').trim()).map((row) => row.name);
        if (missing.length) throw fail(`Missing: ${missing.join(', ')}`);
        return say(own.description, own.text(args));
      }
      const recipe = String(name).startsWith('recipe:') && (await tools.list_recipes()).recipes.find((row) => `recipe:${row.recipe_id}` === name);
      if (!recipe) throw fail(`Unknown prompt ${name}`);
      return say(recipe.name, `Run the Squad recipe "${recipe.name}" with run_recipe (recipe_id ${recipe.recipe_id})${args.details ? `, adding these details:\n\n${args.details}` : '.'}`);
    },
  };
}

/** One wait shared by every subscription of a connection, running only while there is one. */
export function createSubscriptions(tools, { retryMs = 5000 } = {}) {
  const wanted = new Map();
  let running = null;
  async function run(signal) {
    let cursor = '';
    while (!signal.aborted) {
      try {
        const answer = await tools.wait_for_events({ cursor, timeout_ms: 60_000 }, { signal });
        cursor = answer.cursor;
        const changed = new Set(answer.missed ? SUBSCRIBABLE : answer.events.flatMap((row) => (row.kind === 'needs_you' ? ['squad://approvals'] : ['squad://tasks'])));
        for (const uri of changed) wanted.get(uri)?.({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } });
      } catch { if (!signal.aborted) await new Promise((done) => { const timer = setTimeout(done, retryMs); timer.unref?.(); signal.addEventListener('abort', () => { clearTimeout(timer); done(); }, { once: true }); }); }
    }
  }
  const stop = () => { running?.abort(); running = null; wanted.clear(); };
  return {
    subscribe(uri, notify) {
      if (!SUBSCRIBABLE.includes(uri)) throw fail(`Only ${SUBSCRIBABLE.join(' and ')} can be subscribed to.`);
      if (!notify) throw fail('This connection can\'t receive updates.');
      wanted.set(uri, notify);
      if (!running) { running = new AbortController(); void run(running.signal); }
      return {};
    },
    unsubscribe(uri) { wanted.delete(uri); if (!wanted.size) stop(); return {}; },
    stop,
  };
}

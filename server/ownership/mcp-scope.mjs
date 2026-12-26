// What one connected app may do (ADR-0359), decided when its token is made and
// enforced here, in the broker, whatever the app or its MCP server says.
//
//   access     full  everything an app's token may do (owner-gate.mjs)
//              work  talk to members and give them work; no settings, no removal
//              read  change nothing
//   memberIds  only these members; empty means all
export const ACCESS = ['full', 'work', 'read'];
const ID = '[^/]+';
const rules = (rows) => rows.map(([method, path]) => [method, new RegExp(`^${path}$`)]);
const matches = (list, method, path) => list.some(([allowed, pattern]) => allowed === method && pattern.test(path));

const WORK = rules([
  ['POST', '/api/chat'], ['POST', '/api/runs'], ['POST', `/api/runs/${ID}/stop`], ['POST', `/api/goals/${ID}/(pause|resume|cancel)`], ['POST', '/api/attachments'],
  ['POST', `/api/queues/${ID}/items`], ['POST', `/api/members/${ID}/stop`], ['POST', '/api/work/assign'], ['POST', `/api/work/${ID}/(revise|reassign|cancel)`],
  ['PUT', '/api/channels/sync'], ['POST', `/api/channels/${ID}/workflows/${ID}/run`], ['POST', `/api/routines/${ID}/run`], ['POST', '/api/routines/preview'],
  ['POST', '/api/memory'], ['POST', '/api/feedback/agent'],
]);

// Where a request names its member: in the path, in the body, or only in the
// record it points at. A write in none of these lists reaches more than one
// member, so a connection limited to some is refused it.
const IN_PATH = [/^\/api\/(?:queues|members)\/([^/]+)\//, /^\/api\/control-plane\/members\/([^/]+)(?:\/|$)/, /^\/api\/mail\/members\/([^/]+)$/];
const IN_BODY = { '/api/chat': 'agentId', '/api/runs': 'agentId', '/api/work/assign': 'memberId', '/api/routines': 'memberId', '/api/memory': 'memberId' };
const IN_RECORD = [[/^\/api\/(runs|goals)\/([^/]+)\//, 'agentId'], [/^\/api\/(work|routines)\/([^/]+)(?:\/|$)/, 'memberId']];
const NO_MEMBER = new Set(['/api/attachments', '/api/feedback/agent', '/api/routines/preview']);

export const normalizeScope = (input = {}) => ({
  access: ACCESS.includes(input.access) ? input.access : 'full',
  memberIds: [...new Set((Array.isArray(input.memberIds) ? input.memberIds : []).map(String).filter(Boolean))].slice(0, 100),
  groups: [...new Set((Array.isArray(input.groups) ? input.groups : []).map(String))].slice(0, 10),
});
export const isLimited = (scope) => scope.access !== 'full' || scope.memberIds.length > 0;

/** Whether the body has to be read to decide. */
export const needsBody = (scope, method, path) => scope.memberIds.length > 0 && method === 'POST' && (path in IN_BODY || /^\/api\/work\/[^/]+\/reassign$/.test(path));

/**
 * Why this write is refused, or "". `record` reads what a path points at.
 */
export async function scopeRefusal(scope, { method, path, body = {}, record = async () => null }) {
  if (scope.access === 'read') return 'This connection may only read. The person can connect the app again with more access in Squad Settings › Access.';
  if (scope.access === 'work' && !matches(WORK, method, path)) return 'This connection may give members work, but not change or remove anything in the Squad.';
  if (!scope.memberIds.length || NO_MEMBER.has(path)) return '';
  const decode = (value) => { try { return decodeURIComponent(value); } catch { return ''; } };
  const allowed = (id) => scope.memberIds.includes(String(id || ''));
  const no = 'This connection may only work with the members the person chose for it.';
  for (const pattern of IN_PATH) { const found = pattern.exec(path); if (found) return allowed(decode(found[1])) ? '' : no; }
  // A shared memory reaches every member; one for a chosen member is fine.
  if (path in IN_BODY && method === 'POST') return allowed(body?.[IN_BODY[path]]) && (path !== '/api/memory' || body.scope === 'member') ? '' : no;
  for (const [pattern, key] of IN_RECORD) {
    const found = pattern.exec(path);
    if (!found) continue;
    const owner = (await record(`/api/${found[1]}/${found[2]}`))?.[key];
    if (!allowed(owner) || (path.endsWith('/reassign') && !allowed(body?.memberId))) return no;
    return '';
  }
  return no;
}

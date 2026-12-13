// Which process is calling the local API (ADR-0301). Loopback and the context
// id prove "this computer", not "the person": a member's shell tool is on this
// computer too. Engines, and everything they start, descend from Squad's
// service process; the person's window and browser don't. So a call that would
// change a member's settings is traced to its process.
//
// Not a wall against a member that sets out to break it: a process that leaves
// its parent, group and session, or edits Squad's files, isn't seen here. And
// it answers "unknown" where the tools are missing (Windows), which callers
// treat as the person so nobody is locked out.
import { execFile } from 'node:child_process';

const run = (file, args) => new Promise(done => {
  // Node throws at once for some refusals (EPERM); that is "can't tell" too.
  try { execFile(file, args, { timeout: 4000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout) => done(String(stdout || ''))); }
  catch { done(''); }
});

let tool = '';
async function lsof(args) {
  if (process.platform === 'win32') return '';
  for (const file of tool ? [tool] : ['/usr/sbin/lsof', '/usr/bin/lsof', 'lsof']) {
    const out = await run(file, ['-nP', ...args]);
    if (out) { tool = file; return out; }
  }
  return '';
}

/** The pid holding the client end of a loopback connection from `port`, or 0. */
async function clientPid(port) {
  let pid = 0;
  for (const line of (await lsof(['-a', `-iTCP:${port}`, '-sTCP:ESTABLISHED', '-Fpn'])).split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && line.includes(`:${port}->`)) return pid;
  }
  return 0;
}

/**
 * 'member' when the caller was started by an engine, 'person' otherwise,
 * 'unknown' when it can't be told. `own` are Squad's own processes: the bridge
 * calling itself on a tool's behalf has already applied that tool's rules.
 */
export async function callerOf(port, { root = process.pid, own = [] } = {}) {
  const pid = Number.isInteger(port) && port > 0 ? await clientPid(port) : 0;
  if (!pid) return 'unknown';
  if (pid === root || own.includes(pid)) return 'person';
  // Parent and group of one process at a time, from the same tool.
  const familyOf = async id => {
    const out = await lsof(['-a', '-p', String(id), '-d', 'cwd', '-FpgR']);
    const value = letter => Number(out.match(new RegExp(`^${letter}(\\d+)$`, 'm'))?.[1] || 0);
    return { parent: value('R'), group: value('g') };
  };
  const rootGroup = (await familyOf(root)).group;
  const seen = new Set(), queue = [pid];
  while (queue.length) {
    const id = queue.pop();
    if (!id || id === 1 || seen.has(id)) continue;
    // Reached through a parent or a group leader: started by Squad's service.
    if (id === root || own.includes(id)) return 'member';
    seen.add(id);
    const { parent, group } = await familyOf(id);
    // A group leader counts only as a parent does: when it is itself started
    // by the service. Squad's own group is the person's, not an engine's.
    queue.push(parent);
    if (group !== id && group !== rootGroup) queue.push(group);
  }
  return 'person';
}

// The broker owns the connection, the worker knows what the call would change,
// so the broker passes the connection on and the worker looks only when it
// matters: tracing every profile save slowed the window's own background ones
// enough to make a person's next choice stale.
export const CALLER_HEADER = 'x-squad-caller';
export const callerConnection = (req, pid = process.pid) => `${Number(req.socket.remotePort) || 0}:${pid}`;

/** In the worker: did an engine's process make this request? */
export async function calledByMember(req) {
  const [port, root] = String(req.headers[CALLER_HEADER] || '').split(':').map(Number);
  return Number.isInteger(port) && port > 0 && Number.isInteger(root) && root > 1
    ? await callerOf(port, { root, own: [process.pid] }) === 'member' : false;
}

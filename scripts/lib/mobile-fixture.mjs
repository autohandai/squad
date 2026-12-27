import { mkdir, chmod, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startBridge } from './reliability-browser.mjs';
import { createServer } from 'node:http';

/** Real owner-bound bridge/queue, isolated home and an offline fixture engine. */
export async function startMobileFixture({ announcements = [], relayApiUrl, env = {}, background = [] } = {}) {
  let member, counter;
  const announcementCalls = [];
  const upstream = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    announcementCalls.push({ url: request.url, body, authorization: request.headers.authorization || '' });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.method === 'GET' ? { success: true, announcements } : { success: true }));
  });
  await new Promise((resolve, reject) => { upstream.once('error', reject); upstream.listen(0, '127.0.0.1', resolve); });
  let bridge;
  try {
  bridge = await startBridge({ background, cwd: fileURLToPath(new URL('../../', import.meta.url)), development: false, prepare: async directory => {
    await mkdir(join(directory, 'home'), { recursive: true });
    // macOS exposes its temporary directory through /var -> /private/var.
    // The fake home and repository analysis must share one physical spelling.
    const home = await realpath(join(directory, 'home')), workspace = join(home, 'project');
    await mkdir(workspace, { recursive: true });
    const preload = join(directory, 'home.mjs');
    await writeFile(preload, `import os from 'node:os';import{syncBuiltinESMExports}from'node:module';os.homedir=()=>${JSON.stringify(home)};syncBuiltinESMExports();`);
    const engine = join(directory, 'fixture-codex'); counter = join(directory, 'turns.txt');
    await writeFile(engine, `#!${process.execPath}
const args=process.argv.slice(2);if(args[0]==='--version'){console.log('codex 1.0.0');process.exit(0)}if(args[0]==='login'){console.log('Logged in using fixture');process.exit(0)}
require('node:fs').appendFileSync(${JSON.stringify(counter)},'turn\\n');
require('node:fs').appendFileSync(${JSON.stringify(counter + '.args')},JSON.stringify(args)+'\\n');
console.log(JSON.stringify({type:'thread.started',thread_id:'mobile-fixture-thread'}));
const prompt=args.join(' ');let text='Message received on this computer.';
if (prompt.includes('CHECK_PHONE_VOICE')) {
  const voice = args.at(-1);
  text = voice.includes('Speak in short ship logs.') ? 'Ship log.' :
    voice.includes('Speak in numbered field notes.') ? 'Field note.' : 'No voice instruction.';
}
if (prompt.includes('WAIT_FOR_PHONE')) {
  const gate = ${JSON.stringify(join(directory, 'phone-turn-release'))};
  const deadline = Date.now() + 20000;
  while (!require('node:fs').existsSync(gate)) {
    if (Date.now() > deadline) throw Error('The phone did not observe the running turn.');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  }
}
if(prompt.includes('PROPOSE_TEAM'))text+='\\nSQUAD_ACTION: '+JSON.stringify({type:'team',name:'Launch crew',objective:'Ship the launch page.',members:[{name:'Ada',role:'Frontend Developer',purpose:'Owns the pages.'},{name:'Lin',role:'QA Engineer',purpose:'Tests every flow.'}]});
// A scheduled job's run (ADR-0326): its reply, and whether the prompt said it started late.
if(prompt.includes('is due now'))text='Overnight summary: 2 new issues, none urgent.'+(/starting .* late, because/.test(prompt)?' (This ran late.)':'');
// An app and a folder the member asks for in its own words (ADR-0367).
if(prompt.includes('ASK_NOTION'))text='I need your workspace first.\\n\\n\`\`\`connect\\n{"app":"notion","reason":"The roadmap is in Notion."}\\n\`\`\`';
if(prompt.includes('ASK_FOLDER'))text='\`\`\`folder\\n{"path":"~/notes","reason":"Your notes are there."}\\n\`\`\`';
if(prompt.includes('is connected now')||prompt.includes('You now have access to'))text='Going on.';
if(prompt.includes('PROPOSE_SCHEDULE'))text+='\\nSQUAD_ACTION: '+JSON.stringify({type:'schedule',mode:'propose',title:'Morning check',instructions:'Check the build.',timezone:'Europe/London',schedule:{kind:'daily',time:'09:00'}});
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
console.log(JSON.stringify({type:'turn.completed'}));
`);
    await chmod(engine, 0o755);
    member = { id: 'fixture-eva', name: 'Eva', role: 'QA Engineer', status: 'online', workspace, projects: [{ path: workspace }],
      harness: { id: 'codex', executablePath: engine }, permissions: { permissionMode: 'restricted' }, memory: [] };
    return { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, OPENAI_API_KEY: 'fixture-no-provider', AUTOHAND_API_URL: `http://127.0.0.1:${upstream.address().port}`, AUTOHAND_SITE_URL: `http://127.0.0.1:${upstream.address().port}`, ...(relayApiUrl ? { AUTOHAND_SQUAD_API_URL: relayApiUrl } : {}), ...env };
  } });
    const closeBridge = bridge.close;
    bridge.close = async () => { try { await closeBridge(); } finally { await new Promise(resolve => upstream.close(resolve)); } };
    const saved = await bridge.api(`/api/members/${member.id}/channel-access`, 'PUT', { agent: member, profile: '', profilePatch: {} });
    if (!saved.success) throw Error(saved.error);
    const setup = await bridge.api('/api/mobile/config', 'PUT', { enabled: false, mode: 'local', endpoint: '', port: 0 });
    if (!setup.success) throw Error(setup.error);
    return { bridge, member, counter, announcementCalls };
  } catch (error) { if (bridge) await bridge.close(); else await new Promise(resolve => upstream.close(resolve)); throw error; }
}

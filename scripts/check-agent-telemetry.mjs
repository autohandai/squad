#!/usr/bin/env node
// Every agent turn as OpenTelemetry (ADR-0354): the export queue, then the real
// bridge with a stand-in Codex and a local collector.
//   node scripts/check-agent-telemetry.mjs [--browser]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createExternalSessions } from '../server/hooks/sessions.mjs';
import { OtelLogger, attributesToObject, traceIdFor } from '../server/otel-logs.mjs';
import { AgentTelemetry, tokenUsage } from '../server/telemetry/agent-turns.mjs';
import { Histogram, OtlpQueue, exportersFor, exportersFromEnv } from '../server/telemetry/otlp.mjs';
import { safeToolName, withoutContent } from '../server/telemetry/privacy.mjs';
import { normalizeEndpoint, normalizeHeaders } from '../server/telemetry/settings.mjs';
import { seedOwnedBrowserFixture } from './lib/owned-bridge-fixture.mjs';
import { startBridge, startBrowser, until } from './lib/reliability-browser.mjs';

const received = []; let answer = () => ({ status: 200 });
const collector = createServer((req, res) => {
  let text = ''; req.setEncoding('utf8'); req.on('data', chunk => { text += chunk; });
  req.on('end', () => { const { status, headers = {}, body = '{}' } = answer(req); received.push({ path: req.url, headers: req.headers, status, text, body: JSON.parse(text) }); res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(body); });
});
await new Promise(done => collector.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${collector.address().port}`;
const accepted = path => received.filter(row => row.path === path && row.status === 200);
const spansIn = rows => rows.flatMap(row => row.body.resourceSpans.flatMap(item => item.scopeSpans.flatMap(scope => scope.spans)));
const logsIn = rows => rows.flatMap(row => row.body.resourceLogs.flatMap(item => item.scopeLogs.flatMap(scope => scope.logRecords.map(record => ({ ...record, scope: scope.scope.name, at: attributesToObject(record.attributes) })))));
const reset = () => { received.length = 0; answer = () => ({ status: 200 }); };

// Destinations.
const env = exportersFromEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318/', OTEL_TRACES_EXPORTER: 'none', OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://m/x' });
assert.deepEqual([env.logs.endpoint, env.traces.endpoint, env.metrics.endpoint], ['http://c:4318/v1/logs', '', 'http://m/x']);
assert.equal(exportersFromEnv({ OTEL_SDK_DISABLED: 'true', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c' }).logs.endpoint, '');
assert.equal(normalizeEndpoint(' https://otlp.example.test/otlp/v1/traces '), 'https://otlp.example.test/otlp');
for (const bad of ['localhost:4318', 'file:///etc/passwd', 'https://user:key@host', 'https://host/?key=1']) assert.throws(() => normalizeEndpoint(bad), undefined, bad);
assert.deepEqual(normalizeHeaders([{ name: 'X-Key' }], { 'x-key': 'old' }), { 'X-Key': 'old' });
assert.throws(() => normalizeHeaders([{ name: 'X-Key' }], { 'x-key': 'old' }, false), /again/, 'a saved key never follows to another server');
assert.throws(() => normalizeHeaders([{ name: 'a\nb', value: 'x' }]), /valid header/);

// The queue: retry what may be retried, drop what never will be, stay bounded.
const queue = new OtlpQueue({ build: items => ({ items }), exporter: exportersFor({ endpoint: origin }).logs, flushIntervalMs: 20 });
let tries = 0; answer = () => (++tries === 1 ? { status: 503 } : { status: 200 });
queue.push(1); await until(() => queue.sent === 1, 'a busy collector is tried again');
assert.equal(received.length, 2); assert.equal(queue.lastError, '');
answer = () => ({ status: 401 }); queue.push(2); await until(() => queue.dropped === 1, 'a refused key is not retried'); assert.match(queue.lastError, /401/);
answer = () => ({ status: 302, headers: { location: `${origin}/stolen` } }); queue.push(3); await until(() => queue.dropped === 2, 'a redirect is not followed');
assert.equal(received.some(row => row.path === '/stolen'), false);
answer = () => ({ status: 200, body: JSON.stringify({ partialSuccess: { rejectedLogRecords: 1, errorMessage: 'too old' } }) }); queue.push(4);
await until(() => queue.dropped === 3, 'a partial refusal is counted'); assert.match(queue.lastError, /too old/);
const stuck = new OtlpQueue({ build: items => items, exporter: { endpoint: 'http://127.0.0.1:9/v1/logs' }, maxQueued: 5, flushIntervalMs: 60_000 });
for (let index = 0; index < 9; index += 1) stuck.push(index);
assert.deepEqual([stuck.pending, stuck.dropped], [[4, 5, 6, 7, 8], 4]); stuck.configure({}); assert.equal(stuck.pending.length, 0, 'a new destination does not get the old queue');
reset();

// Privacy, tokens, histograms.
assert.equal(withoutContent({ attributes: [{ key: 'log.source', value: { stringValue: 'stdout' } }], body: { stringValue: 'secret' } }), null);
assert.deepEqual([safeToolName('mcp__github__search'), safeToolName('fs/read_text_file'), safeToolName('Read /Users/me/secret.txt'), safeToolName('rm -rf x')], ['mcp__github__search', 'fs/read_text_file', 'tool', 'tool']);
assert.equal(tokenUsage({ input_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 10, output_tokens: 7 }).input, 105);
assert.equal(tokenUsage({ input_tokens: 100, cached_input_tokens: 90 }).input, 100, 'Codex already counts cached tokens');
const histogram = new Histogram({ name: 'h', unit: 's', bounds: [1, 2], maxSeries: 2 });
for (const value of [1, 1.5, 9]) histogram.record(value, { a: 1 });
histogram.record(1, { a: 2 }); histogram.record(1, { a: 3 }); histogram.record(1, { a: 4 });
const [first, , overflow] = histogram.encode().histogram.dataPoints;
assert.deepEqual([first.bucketCounts, first.count, first.sum], [['1', '1', '1'], '3', 11.5]); assert.equal(overflow.count, '2'); assert.equal(overflow.attributes[0].key, 'otel.metric.overflow');

// A turn whose tools overlap, never end, or end without starting.
const unit = new AgentTelemetry({ logger: new OtelLogger({ resource: {}, scope: { name: 't', version: '' }, exporter: {} }), exporters: { traces: { endpoint: 'http://127.0.0.1:9' } }, classify: text => (text.includes('limit') ? 'quota' : '') });
const run = { id: '11111111-2222-3333-4444-555555555555', status: 'running', startedAt: new Date(Date.now() - 1000).toISOString(), harness: 'claude', agentId: 'm', logs: [] };
unit.start(run, { agentName: 'Eva' });
unit.event(run, { type: 'tool_start', toolId: 'a', toolName: 'Bash' }); unit.event(run, { type: 'tool_start', tool: { id: 'b', name: 'Read' } });
unit.event(run, { type: 'tool_end', toolId: 'a', toolName: 'Bash', success: false }); unit.event(run, { type: 'tool_end', toolId: 'zz', toolName: 'Late' });
run.status = 'failed'; unit.finish(run); run.logs.push({ source: 'stderr', line: 'usage limit reached' }); unit.finish(run); await Promise.resolve();
const made = unit.traces.pending.splice(0);
assert.deepEqual(made.map(span => span.name), ['invoke_agent Eva', 'execute_tool Bash', 'execute_tool Late', 'execute_tool Read']);
assert.equal(new Set(made.map(span => span.spanId)).size, 4, 'span ids are unique');
assert(made.slice(1).every(span => span.parentSpanId === made[0].spanId && span.traceId === made[0].traceId));
assert.equal(attributesToObject(made[0].attributes)['error.type'], 'quota', 'the error logged just after the end is still read');
assert.equal(attributesToObject(made[3].attributes)['autohand.tool.unfinished'], true);

// Work that is no run of a member's own: a background review, and a session started outside Squad.
const next = async () => { await Promise.resolve(); return unit.traces.pending.splice(0); };
assert.equal(await unit.around({ id: 'r1', kind: 'dreaming', harness: 'claude' }, 'Eva', async () => 'done'), 'done');
assert.equal(attributesToObject((await next())[0].attributes)['autohand.run.kind'], 'dreaming');
await assert.rejects(unit.around({ id: 'r2', kind: 'dreaming' }, 'Eva', async () => { throw new Error('usage limit'); }), /usage limit/);
assert.equal(attributesToObject((await next())[0].attributes)['error.type'], 'quota');
const outside = createExternalSessions({ runs: new Map(), telemetry: unit }), sessionId = '99999999-2222-3333-4444-555555555555', seen = [];
for (const prompt of ['one', 'two']) {
  await outside.ingest('claude', { sessionId, event: 'UserPromptSubmit', prompt });
  await outside.ingest('claude', { sessionId, event: 'PostToolUse', toolName: 'Bash' });
  await outside.ingest('claude', { sessionId, event: 'Stop', lastAssistantMessage: 'ok' });
  seen.push(await next());
}
assert.deepEqual(seen.map(spans => spans.map(span => span.name)), [['invoke_agent', 'execute_tool Bash'], ['invoke_agent', 'execute_tool Bash']]);
assert.notEqual(seen[0][0].traceId, seen[1][0].traceId, 'each prompt of a session is its own trace');
assert.equal(traceIdFor(sessionId), sessionId.replaceAll('-', ''));
unit.traces.configure({}); unit.metrics.configure({});

// The real bridge.
const bridge = await startBridge({ development: !process.env.AUTOHAND_CHECK_PRODUCTION, prepare: async directory => {
  const bin = join(directory, 'bin'); await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'codex'), `#!${process.execPath}
    const args=process.argv.slice(2),say=value=>console.log(JSON.stringify(value));
    if(args[0]==='--version')console.log('codex 0.179.0');
    else if(args[0]==='login')console.log('Logged in using ChatGPT');
    else if(args.includes('exec')){
      require('node:fs').appendFileSync(${JSON.stringify(join(directory, 'traceparents'))},(process.env.TRACEPARENT||'none')+'\\n');
      say({type:'thread.started',thread_id:'thread-1'});
      if(require('node:fs').existsSync(${JSON.stringify(join(directory, 'fail'))})){say({type:'error',message:'You have reached your usage limit for private-reason.'});process.exitCode=1;}
      else{
        say({type:'item.started',item:{id:'c1',type:'command_execution',command:'cat private-file.txt'}});
        setTimeout(()=>{say({type:'item.completed',item:{id:'c1',type:'command_execution',command:'cat private-file.txt',aggregated_output:'private-output',exit_code:0,status:'completed'}});
        say({type:'item.completed',item:{id:'a',type:'agent_message',text:'private-reply'}});say({type:'turn.completed',usage:{input_tokens:1200,cached_input_tokens:200,output_tokens:34}});},150);
      }
    }`);
  await chmod(join(bin, 'codex'), 0o755);
  await mkdir(join(directory, 'own-codex')); await writeFile(join(directory, 'own-codex', 'auth.json'), '{}');
  return { PATH: bin, CODEX_HOME: join(directory, 'own-codex'), OTEL_METRIC_EXPORT_INTERVAL: '200' };
} });
let browser;
try {
  const { api, project } = bridge;
  const good = result => { assert.equal(result.success, true, `${JSON.stringify(result)}\n${bridge.logs.slice(-1500)}`); return result.data; };
  const agent = { id: 'eva', name: 'Eva', role: 'Engineer', workspace: project, projects: [{ path: project }], harness: { id: 'codex' }, permissions: {}, modelRouting: { fallbacks: [] } };
  good(await api('/api/members/eva/channel-access', 'PUT', { agent, profile: '', profilePatch: { harness: agent.harness } }));
  const chat = prompt => api('/api/chat', 'POST', { agentId: 'eva', agent, workspace: project, prompt }, 60000);

  // Off by default: a turn sends nothing, but its trace is on disk.
  assert.equal(good(await api('/api/telemetry')).enabled, false);
  good(await chat('private-question zero'));
  assert.equal(received.length, 0, 'nothing leaves until it is turned on');
  const files = async folder => (await readdir(folder, { recursive: true })).filter(name => name.endsWith('traces.otlp.jsonl')).map(name => join(folder, name));
  // An append creates the file before its text lands, so wait for the whole line, not the name.
  const written = await until(async () => { const file = (await files(bridge.directory))[0], text = file && await readFile(file, 'utf8'); return text?.endsWith('\n') && text; }, 'a local trace file');
  assert.match(written, /invoke_agent Eva/);

  // The test button sends what is typed and saves nothing.
  const typed = { enabled: true, endpoint: origin, headers: [{ name: 'x-api-key', value: 'collector-secret' }], includeContent: false };
  assert.deepEqual(Object.values(good(await api('/api/telemetry/test', 'POST', typed))).map(row => row.state), ['ok', 'ok', 'ok']);
  assert.equal(good(await api('/api/telemetry')).endpoint, ''); reset();
  assert.equal((await api('/api/telemetry', 'PUT', { enabled: true })).success, false, 'it needs an address');

  const saved = good(await api('/api/telemetry', 'PUT', typed));
  assert.deepEqual(saved.headerNames, ['x-api-key']); assert(!JSON.stringify(saved).includes('collector-secret'));
  const file = join(bridge.dataRoot, 'telemetry-export.json');
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await api('/api/telemetry', 'PUT', { endpoint: 'https://other.example.test' })).success, false, 'the saved key stays with its server');

  // A good turn: trace, tool, tokens, metrics, linked logs, and no text.
  good(await chat('private-question one'));
  const turn = await until(() => spansIn(accepted('/v1/traces')).find(span => span.name === 'invoke_agent Eva'), 'the turn arrives as a trace', 20000);
  const at = attributesToObject(turn.attributes);
  assert.deepEqual([at['gen_ai.operation.name'], at['gen_ai.provider.name'], at['gen_ai.agent.id'], at['autohand.harness'], at['autohand.run.status'], at['autohand.run.tool_calls']], ['invoke_agent', 'openai', 'eva', 'codex', 'completed', 1]);
  assert.deepEqual([at['gen_ai.usage.input_tokens'], at['gen_ai.usage.output_tokens'], at['gen_ai.conversation.id']], [1200, 34, 'thread-1']);
  const tool = spansIn(accepted('/v1/traces')).find(span => span.parentSpanId === turn.spanId);
  assert.match(tool.name, /^execute_tool \w+/); assert(BigInt(tool.endTimeUnixNano) - BigInt(tool.startTimeUnixNano) >= 100_000_000n, 'the tool span has the command’s duration');
  assert.equal((await readFile(join(bridge.directory, 'traceparents'), 'utf8')).trim().split('\n').at(-1), `00-${turn.traceId}-${turn.spanId}-01`, 'the engine can join the trace');
  const finished = await until(() => logsIn(accepted('/v1/logs')).find(row => row.at['event.name'] === 'agent.turn.finished'), 'the finished log');
  assert.equal(finished.traceId, turn.traceId);
  await until(() => logsIn(accepted('/v1/logs')).some(row => row.scope === 'autohand.squad.activity'), 'the member’s activity trail');
  const metrics = await until(() => { const names = accepted('/v1/metrics').at(-1)?.body.resourceMetrics[0].scopeMetrics[0].metrics; return names?.length === 2 && names; }, 'both metrics');
  assert.deepEqual(metrics.map(metric => metric.name), ['gen_ai.client.operation.duration', 'gen_ai.client.token.usage']);
  assert(received.every(row => row.headers['x-api-key'] === 'collector-secret'));

  // A failed turn.
  await writeFile(join(bridge.directory, 'fail'), ''); assert.equal((await chat('private-question two')).success, false); await rm(join(bridge.directory, 'fail'));
  const failure = await until(() => spansIn(accepted('/v1/traces')).find(span => span.status.code === 2), 'the failed turn arrives', 20000);
  assert.equal(attributesToObject(failure.attributes)['error.type'], 'quota'); assert.equal(failure.status.message, undefined);
  await until(() => logsIn(accepted('/v1/logs')).some(row => row.at['event.name'] === 'agent.turn.finished' && row.severityText === 'ERROR'), 'the failed log');
  const everything = received.map(row => row.text).join('\n');
  for (const secret of ['private-', project, bridge.directory]) assert(!everything.includes(secret), `“${secret}” left the computer: ${everything.slice(Math.max(0, everything.indexOf(secret) - 300), everything.indexOf(secret) + 80)}`);

  // With message text on, the lines come too, linked to the turn and its tool.
  reset(); good(await api('/api/telemetry', 'PUT', { includeContent: true })); good(await chat('private-question three'));
  const line = await until(() => logsIn(accepted('/v1/logs')).find(row => row.body.stringValue === 'private-output'), 'tool output', 20000);
  const parent = await until(() => spansIn(accepted('/v1/traces')).find(span => span.spanId === line.spanId), 'the tool the line belongs to');
  assert.match(parent.name, /^execute_tool/);

  // Off again.
  good(await api('/api/telemetry', 'PUT', { enabled: false })); reset(); good(await chat('private-question four'));
  await new Promise(done => setTimeout(done, 2500)); assert.equal(received.length, 0, 'off means off');

  if (process.argv.includes('--browser')) {
    browser = await startBrowser();
    await seedOwnedBrowserFixture(bridge, browser, { members: [agent] });
    await browser.navigate(`${bridge.origin}/settings/telemetry`);
    const text = () => browser.evaluate(`document.querySelector('[data-testid="telemetry-settings"]')?.innerText || ''`);
    await until(async () => (await text()).includes('Collector address'), 'the OpenTelemetry page');
    assert.equal(await browser.evaluate(`document.querySelector('#telemetry-endpoint').value`), origin);
    assert.equal(await browser.evaluate(`document.querySelector('[aria-label="Header 1 value"]').value`), '', 'the saved key is not shown');
    await browser.click('Send a test'); await until(async () => (await text()).match(/received/g)?.length === 3, 'three signals received');
    await browser.evaluate(`document.querySelector('#telemetry-enabled').click()`);
    await until(async () => good(await api('/api/telemetry')).enabled, 'the switch saves');
    // The page locks its fields until the save is back; the server knows first.
    await until(() => browser.evaluate(`document.querySelector('#telemetry-endpoint')?.disabled === false && document.querySelector('#telemetry-enabled')?.getAttribute('aria-checked') === 'true'`), 'the page is ready to edit again');
    await browser.fill('#telemetry-endpoint', 'not an address');
    await browser.evaluate(`document.querySelector('[data-testid="telemetry-settings"] form').noValidate = true`);
    await browser.click('Save'); await until(async () => (await text()).includes('Enter a full address'), 'a wrong address says what to enter');
    assert.equal(good(await api('/api/telemetry')).endpoint, origin);
    await browser.screenshot('.codex-artifacts/telemetry/settings.png');
    await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await until(() => browser.evaluate('window.innerWidth === 390'), 'phone width');
    assert.equal(await browser.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, 'fits a phone');
    await browser.screenshot('.codex-artifacts/telemetry/settings-phone.png');
    assert.deepEqual(browser.errors, []);
  }
  console.log(`PASS agent telemetry: turns, tools, tokens, failures and activity reach a collector; no text unless asked; keys stay on their server; off means off${browser ? '; Settings page' : ''}.`);
} finally { await browser?.close(); await bridge.close(); collector.close(); }

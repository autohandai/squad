import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stop, until } from "./reliability-browser.mjs";
import { assertBridgeIsolated, hermeticEnv, runHermetic, spawnBridge } from "./hermetic.mjs";
import { createOwnedBridgeFixture, ownedFixtureHeaders } from "./owned-bridge-fixture.mjs";
import { writeSystemSettings } from "../../server/system/settings.mjs";

export async function startSupervisedBridge() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "squad-reset-supervisor-")));
  const home = join(directory, "home");
  const state = join(directory, "squad");
  const app = join(directory, "app");
  const config = join(directory, "config.json");
  await Promise.all([mkdir(home), mkdir(state, { recursive: true }), mkdir(app)]);
  await writeFile(config, JSON.stringify({ provider: "autohandai", auth: { token: "fixture-only-no-provider", email: "reset@example.test", expiresAt: "2099-01-01T00:00:00Z" } }));
  await writeSystemSettings(state, { autoCheckUpdates: false, autoDownloadUpdates: false });
  const ownership=await createOwnedBridgeFixture({serviceRoot:state,appRoot:app});
  const preload = join(directory, "isolate-home.mjs");
  await writeFile(preload, `import os from 'node:os'; import {syncBuiltinESMExports} from 'node:module'; os.homedir=()=>${JSON.stringify(home)}; syncBuiltinESMExports();\n`);
  const binaries = process.env.AUTOHAND_SQUAD_TEST_BIN_DIR || resolve("daemon/target/debug");
  const suffix = process.platform === "win32" ? ".exe" : "";
  // Private copies in the check's folder: the guard runs nothing from outside
  // it, and the daemon starts the bridge, so it runs inside the guard (ADR-0302).
  const bin = join(directory, "bin");
  await mkdir(bin);
  const copy = async (name) => { const from = join(binaries, `${name}${suffix}`), to = join(bin, `${name}${suffix}`); if (!existsSync(from)) return from; await copyFile(from, to); await chmod(to, 0o755); return to; };
  const [cli, daemonPath] = [await copy("squad"), await copy("autohand-squad-daemon"), await copy("autohand-squad-analytics")];
  assert.ok(existsSync(cli) && existsSync(daemonPath), "Build the runtime binaries before the supervised reset check.");
  const env = await hermeticEnv(directory, { ...ownership.env, AUTOHAND_SQUAD_HOME: state, AUTOHAND_SQUAD_APP_STATE_DIR: app, AUTOHAND_HOME: join(directory, "autohand"), AUTOHAND_USER_CONFIG_PATH: config, AUTOHAND_SQUAD_NODE: process.execPath, AUTOHAND_SQUAD_API_BASE_URL: "mock://offline", AUTOHAND_SQUAD_TELEMETRY_POLICY: "disabled", AUTOHAND_SQUAD_COMPUTER_USE: "bundled", AUTOHAND_SQUAD_COMPUTER_USE_RUNTIME_DIR: directory, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` });
  const daemon = await spawnBridge(directory, ["--host", "127.0.0.1", "--port", "0", "--api-base-url", "mock://offline", "--telemetry-policy", "disabled"], { command: daemonPath, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  daemon.stdout.on("data", bytes => { logs += bytes; });
  daemon.stderr.on("data", bytes => { logs += bytes; });
  const children = new Set();
  let origin;
  const request = async (path, method = "GET", body) => {
    const response = await fetch(origin + path, { method, headers: await ownedFixtureHeaders(origin), ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000) });
    return { status: response.status, ...await response.json() };
  };
  const remember = async root => {
    try { const record = JSON.parse(await readFile(join(root, "web-server.json"), "utf8")); if (record.pid) children.add(record.pid); } catch {}
  };
  const close = async () => {
    if(origin) await runHermetic(directory,cli,["--host","127.0.0.1","serve","--stop","--web-port",new URL(origin).port],{env,timeout:70000}).catch(()=>{});
    await stop(daemon);
    await remember(state);
    for (const item of await readdir(directory)) if (item.startsWith("squad.reset-")) await remember(join(directory, item));
    for (const pid of children) { try { process.kill(pid, "SIGTERM"); } catch {} }
    await ownership.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    await until(async () => JSON.parse(await readFile(join(state, "daemon.json"), "utf8")).pid === daemon.pid, "isolated daemon ready", 15000);
    const listener = createServer();
    await new Promise((done, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", done); });
    const port = listener.address().port;
    await new Promise(done => listener.close(done));
    origin = `http://127.0.0.1:${port}`;
    await runHermetic(directory, cli, ["--host", "127.0.0.1", "serve", "--server-path", resolve("server.mjs"), "--dev", "--web-port", String(port)], { env, timeout: 30000 });
    await until(async () => (await request("/api/health")).success, "supervised bridge ready", 30000);
    await assertBridgeIsolated(origin, directory, daemon);
    await remember(state);
    const runtime = (await request("/api/runtime")).data;
    assert.equal(runtime.squadWorkspaceRoot, ownership.paths.workspaceRoot, "Refuse reset unless the child managed workspace root is isolated.");
    return { directory, home, state, app:ownership.paths.appRoot, dataRoot:ownership.paths.dataRoot, workspaceRoot:ownership.paths.workspaceRoot, config, origin, request, daemon, close, get logs() { return logs; } };
  } catch (error) {
    await close();
    throw new Error(`${error.message}\n${logs}`);
  }
}

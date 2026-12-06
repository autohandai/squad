import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { startBridge } from './reliability-browser.mjs';

// The packaged UI needs no build tools. Allow the fixture engine, Node and
// Git inside this isolated bridge, and limit connections to loopback.
export function startDreamBridge() {
  return startBridge({ development: false, prepare: async directory => {
    const home = await realpath(directory);
    await mkdir(join(home, 'project'), { recursive: true });
    return {
      HOME: home, PATH: [home, '/usr/bin', '/bin'].join(':'),
      CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
      AUTOHAND_HERMETIC_DIR: home,
      AUTOHAND_HERMETIC_TOOLS: JSON.stringify([await realpath(process.execPath), '/usr/bin/git']),
      NODE_OPTIONS: '--import=' + new URL('./hermetic-preload.mjs', import.meta.url).href,
    };
  } });
}

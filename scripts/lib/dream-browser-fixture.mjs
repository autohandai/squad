import { copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startBridge } from './reliability-browser.mjs';

// startBridge owns the isolated HOME, PATH and preload. Supplying a partial
// hermetic environment here skipped its check marker and engine discovery fence.
export function startDreamBridge() {
  return startBridge({ background: ['dreaming'], development: false, prepare: async directory => {
    const binary = join(directory, 'fixture-memory-index');
    try {
      await copyFile(resolve('daemon/target/debug/autohand-squad-daemon'), binary);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return { AUTOHAND_SQUAD_MEMORY_INDEX_BINARY: binary };
  } });
}

// One recording at a time (ADR-0351). Everything stays in memory until the
// person saves; stopping, closing Squad or an hour without saving drops it.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanLabel, createStepList, skillFile, skillSlug, startAddress, typed } from '../../src/lib/teach-task.js';
import { clearLeftProfiles, findBrowser, openBrowser } from './browser.mjs';
import { BINDING, RECORDER_SOURCE, WORLD } from './recorder-page.mjs';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
/** While Chrome swaps one page for the next it has no history to give for a moment. */
async function historyOf(browser, tab, wanted) {
  for (let left = 40; ; left -= 1) {
    try { return await browser.send('Page.getNavigationHistory', {}, tab); }
    catch (error) { if (!left || !wanted()) throw error; await new Promise(done => setTimeout(done, 50)); }
  }
}
const TYPED = new Set(['typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated', 'start_page']);

export function createTeaching({ skillsDir, headless = false, find = findBrowser, open = openBrowser, maxMs = 60 * 60_000, keepMs = 60 * 60_000, env = process.env, platform = process.platform }) {
  let current = null, starting = false;
  void clearLeftProfiles();

  const view = session => ({ id: session.id, state: session.state, browser: session.browserName, steps: session.steps.list(), full: session.steps.full });
  const need = id => { if (!current || current.id !== id) throw fail('That recording is gone. Squad keeps one only until it is saved or Squad restarts.', 404); return current; };

  function onEvent(session, method, params, from) {
    const { browser, tabs, steps } = session;
    const quiet = (name, args, to) => browser().send(name, args, to).catch(() => {});
    if (method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = params;
      // A frame counts as the tab it is in.
      const tab = targetInfo.type === 'page' ? targetInfo.targetId : tabs.get(from)?.tab || '';
      tabs.set(sessionId, { tab, page: targetInfo.type === 'page', entries: null, index: 0 });
      quiet('Page.enable', {}, sessionId);
      quiet('Runtime.enable', {}, sessionId);
      quiet('Runtime.addBinding', { name: BINDING, executionContextName: WORLD }, sessionId);
      quiet('Page.addScriptToEvaluateOnNewDocument', { source: RECORDER_SOURCE, worldName: WORLD, runImmediately: true }, sessionId);
      quiet('Target.setAutoAttach', ATTACH, sessionId);
      quiet('Runtime.runIfWaitingForDebugger', {}, sessionId);
    } else if (method === 'Target.detachedFromTarget') {
      const closed = tabs.get(params.sessionId);
      tabs.delete(params.sessionId);
      // The last tab closed: the person is done, even where the app keeps running.
      if (closed?.page && session.state === 'recording' && ![...tabs.values()].some(tab => tab.page)) void finish(session);
    } else if (session.state !== 'recording') return;
    else if (method === 'Runtime.bindingCalled' && params.name === BINDING) {
      const tab = tabs.get(from);
      let action; try { action = JSON.parse(params.payload); } catch { return; }
      if (!tab || !action || typeof action !== 'object') return;
      // In a frame, the address is the one the person sees.
      steps.add({ ...action, url: action.framed ? session.addresses.get(tab.tab) || action.url : action.url, tab: tab.tab });
    } else if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      const tab = tabs.get(from);
      if (!tab?.page) return;
      session.addresses.set(tab.tab, params.frame.url);
      // In order, so a quick second page can't be written before the first.
      session.history = session.history.then(async () => {
        const { currentIndex, entries } = await historyOf(browser(), from, () => tabs.has(from) && session.state === 'recording');
        // A new page is always the last entry. Standing before the last one,
        // further back than before or with a last one never seen, is going back.
        const entry = entries[currentIndex], final = entries.length - 1, known = tab.entries?.has(entry.id);
        const wentBack = currentIndex < final && (currentIndex < tab.index || !tab.entries?.has(entries[final].id));
        if (session.state === 'recording') {
          if (wentBack) steps.add({ kind: 'back', url: entry.url, tab: tab.tab });
          else if (!known && TYPED.has(entry.transitionType)) steps.add({ kind: 'open', url: entry.url, tab: tab.tab });
        }
        tab.entries = new Set(entries.map(item => item.id)); tab.index = currentIndex;
      }).catch(() => {});
    }
  }

  async function start({ address = '', replace = false } = {}) {
    if (starting || (current?.state === 'recording' && !replace)) throw Object.assign(fail('A recording is already running, perhaps from another Squad window.', 409), { code: 'teach_running' });
    const url = startAddress(address);
    if (url === null) throw fail('Enter a web address, for example github.com.');
    const found = find({ env });
    if (!found) throw fail('Teaching a task needs Google Chrome, Microsoft Edge, Brave or Chromium on this computer.', 409);
    if (platform === 'linux' && !headless && !env.DISPLAY && !env.WAYLAND_DISPLAY) throw fail('Squad runs on a computer without a screen here, so it can’t open a browser window.', 409);
    starting = true;
    try {
      await drop();
      let browser;
      const session = { id: randomBytes(16).toString('hex'), state: 'recording', browserName: found.name, steps: createStepList(), tabs: new Map(), addresses: new Map(), history: Promise.resolve(), browser: () => browser, timer: null };
      browser = await open({ path: found.path, headless, env, onEvent: (...event) => onEvent(session, ...event), onExit: () => { if (session.state === 'recording') void finish(session); } });
      try {
        await browser.send('Target.setAutoAttach', ATTACH);
        const end = Date.now() + 15_000;
        let tab;
        while (!(tab = [...session.tabs].find(([, item]) => item.page)?.[0])) {
          if (Date.now() > end) throw fail(`${found.name} opened, but Squad couldn’t reach it. Try again.`, 502);
          await new Promise(done => setTimeout(done, 50));
        }
        if (url) await browser.send('Page.navigate', { url }, tab);
      } catch (error) {
        session.state = 'gone'; await browser.close().catch(() => {});
        throw error.status ? error : fail(`${found.name} could not be started. Try again.`, 502);
      }
      current = session;
      session.timer = setTimeout(() => void finish(session), maxMs); session.timer.unref?.();
      return view(session);
    } finally { starting = false; }
  }

  async function finish(session) {
    if (session.state !== 'recording') return;
    await Promise.race([session.history, new Promise(done => setTimeout(done, 500))]);
    if (session.state !== 'recording') return;
    session.state = 'review';
    clearTimeout(session.timer);
    session.timer = setTimeout(() => { if (current === session) current = null; }, keepMs); session.timer.unref?.();
    await session.browser().close().catch(() => {});
  }
  async function drop() {
    const session = current;
    if (!session) return;
    current = null; session.state = 'gone'; clearTimeout(session.timer);
    await session.browser().close().catch(() => {});
  }

  /** `keep`: `{ id, ask }` for each step that stays, as the person left them. */
  async function save(id, { name, when, notes, keep } = {}) {
    const session = need(id);
    if (session.state !== 'review') throw fail('Finish recording first.', 409);
    if (session.saving) throw fail('This task is already being saved.', 409);
    // A name in another alphabet is a good name; only its folder needs letters like these.
    const slug = skillSlug(name) || `task-${session.id.slice(0, 6)}`;
    if (cleanLabel(name).length < 2 || !/[\p{L}\p{N}]/u.test(name)) throw fail('Give the task a short name.');
    const choices = new Map((Array.isArray(keep) ? keep : []).map(item => [item?.id, item]));
    const steps = session.steps.list().filter(step => choices.has(step.id)).map(step => typed(step) ? { ...step, ask: step.hidden || step.kind === 'file' || choices.get(step.id).ask !== false } : step);
    if (!steps.length) throw fail('Keep at least one step.');
    session.saving = true;
    try {
      await mkdir(skillsDir, { recursive: true });
      const taken = new Set((await readdir(skillsDir)).map(item => item.toLowerCase()));
      let folder = slug;
      for (let count = 2; taken.has(folder); count += 1) folder = `${slug}-${count}`;
      // Whole or not there: a member could look while it is being written.
      const stage = join(skillsDir, `.${folder}-${session.id.slice(0, 8)}`);
      try {
        await mkdir(stage);
        await writeFile(join(stage, 'SKILL.md'), skillFile({ name, when, notes, steps }).replace(/^name: .*$/m, `name: ${folder}`), 'utf8');
        await rename(stage, join(skillsDir, folder));
      } catch (error) { await rm(stage, { recursive: true, force: true }); throw error; }
      if (current === session) current = null;
      clearTimeout(session.timer);
      return { skill: folder, name: cleanLabel(name), steps: steps.length };
    } finally { session.saving = false; }
  }

  return {
    available: () => ({ browser: find({ env })?.name || '' }),
    start,
    status: id => view(need(id)),
    finish: async id => { const session = need(id); await finish(session); return view(session); },
    cancel: async id => { need(id); await drop(); return { cancelled: true }; },
    save,
    stop: () => { current?.browser().kill(); },
  };
}
const ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }, { type: 'iframe' }, { exclude: true }] };

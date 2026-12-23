// Two switches exist only so this repo's checks can't reach a real engine
// (ADR-0302): AUTOHAND_SQUAD_ENGINE_PATH_ONLY and
// AUTOHAND_SQUAD_BACKGROUND_WORK. A stray value in a person's environment
// must never hide their engines or stop their routines, so both are ignored
// unless this process is plainly a check's own isolated bridge:
//   - AUTOHAND_HERMETIC_DIR names a folder holding a marker that names it;
//   - HOME is that folder, and Squad's state is inside it;
//   - the identity service, when set, is on this machine.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export const CHECK_MARKER = ".squad-check.json";
const real = (path) => { if (!path) return ""; try { return realpathSync(path); } catch { return ""; } };

function isolated(env) {
  const base = real(env.AUTOHAND_HERMETIC_DIR || "");
  if (!base || real(env.HOME || "") !== base) return false;
  try { if (JSON.parse(readFileSync(join(base, CHECK_MARKER), "utf8")).directory !== base) return false; } catch { return false; }
  const state = [env.AUTOHAND_SQUAD_SERVICE_HOME, env.AUTOHAND_SQUAD_HOME].filter(Boolean).map(real);
  if (!state.length || state.some((path) => !path.startsWith(`${base}${sep}`))) return false;
  const origin = String(env.AUTOHAND_SQUAD_IDENTITY_ORIGIN || "");
  return !origin || /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(origin);
}

/** A switch's value, or "" when this isn't a check's isolated bridge. */
export function checkSwitch(name, env = process.env) {
  const value = String(env[name] || "");
  return value && isolated(env) ? value : "";
}

/** Whether `kind` (observer, scheduler, agenda, mail, hooks) may run by itself. */
export function backgroundWorkAllowed(kind, env = process.env) {
  const [mode, kept = ""] = checkSwitch("AUTOHAND_SQUAD_BACKGROUND_WORK", env).split(":");
  return mode !== "off" || kept.split(",").includes(kind);
}

/**
 * The repository a check runs from, which its members may use as their folder
 * although it is outside the check's HOME (ADR-0302). "" in the app.
 */
export function checkWorkspaceRoot(env = process.env) {
  return real(checkSwitch("AUTOHAND_SQUAD_CHECK_WORKSPACE_ROOT", env));
}

/** Whether `path` is the check's repository or a folder inside it. */
export function insideCheckWorkspace(path, env = process.env) {
  const root = checkWorkspaceRoot(env), target = real(path) || String(path || "");
  return Boolean(root) && (target === root || target.startsWith(`${root}${sep}`));
}

/**
 * Whether the Agent SDK in use is a check's own fake: inside the check's
 * folder and bundling no CLI. Any other SDK starts the CLI it bundles when it
 * is given none, so a check must not use it without one.
 */
export function isCheckFakeSdk(entry, env = process.env) {
  const base = real(env.AUTOHAND_HERMETIC_DIR || ""), path = real(entry);
  if (!base || !path.startsWith(`${base}${sep}`)) return false;
  return ![dirname(path), dirname(dirname(path))].some((folder) => existsSync(join(folder, "cli")));
}

/** Whether `path` is a file inside the check's own folder; a link out of it isn't. */
export function insideCheckFolder(path, env = process.env) {
  const base = real(env.AUTOHAND_HERMETIC_DIR || "");
  return Boolean(base) && real(path).startsWith(`${base}${sep}`);
}

/** One line for the boot log, or "" in the app. */
export function checkSwitchNotice(env = process.env) {
  const work = checkSwitch("AUTOHAND_SQUAD_BACKGROUND_WORK", env), engines = checkSwitch("AUTOHAND_SQUAD_ENGINE_PATH_ONLY", env);
  const workspace = checkWorkspaceRoot(env);
  return work || engines || workspace ? `check switches on (isolated check state ${env.AUTOHAND_HERMETIC_DIR}): ${[work && `background work ${work}`, engines && "engines from PATH only", workspace && `member folders also inside ${workspace}`].filter(Boolean).join(", ")}` : "";
}

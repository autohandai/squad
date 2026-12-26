import { folderIsCovered, mentionedPaths, projectsWithFolder } from '../src/lib/folder-access.js';
import { closestFolder } from './closest-folder.mjs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, matchesGlob, relative, resolve, sep } from 'node:path';

const fail = message => Object.assign(new Error(message), { status: 400 });

/** Validate the whole replacement before publishing one revision-checked edit. */
export async function memberWithWorkspaces(ctx, agent, { workspace, directories }) {
  if (typeof workspace !== 'string' || !workspace.trim() || workspace.length > 1000
    || !Array.isArray(directories) || directories.some(path => typeof path !== 'string' || !path.trim() || path.length > 1000)) {
    throw fail('Choose a primary workspace and an explicit list of additional folders (empty clears additional grants).');
  }
  const limit = ctx.getRuntime().limits?.maxProjectsPerMember || 32;
  if (directories.length + 1 > limit) throw fail(`Choose at most ${limit} work folders.`);
  const previousProjects = agent.projects || [];
  const previousRoots = await Promise.all(previousProjects.map(project => realpath(project.path).catch(() => '')));
  const primaryRoot = agent.workspace ? await realpath(agent.workspace).catch(() => '') : '';
  const projects = [], roots = new Set();
  for (const raw of [workspace, ...directories]) {
    const value = raw.trim();
    const path = value.startsWith('~/') ? resolve(ctx.homeDir, value.slice(2)) : value;
    if (!isAbsolute(path)) throw fail('Work folders must be absolute local paths.');
    // Do not let a managed-workspace helper create a missing directory. Folder
    // creation has its own explicit person-owned consent flow.
    const requestedRoot = await realpath(path).catch(() => { throw fail(`Work folder does not exist: ${value}`); });
    if (!(await stat(requestedRoot)).isDirectory()) throw fail(`Choose a directory: ${value}`);
    const clean = await ctx.cleanWorkspace(path, { createManagedWorkspace: false });
    const root = await realpath(clean);
    if (roots.has(root)) continue;
    roots.add(root);
    const previous = previousProjects[previousRoots.indexOf(root)];
    // Permissions are keyed by the saved locator. A physically equivalent
    // alias must not replace that locator and drop a restrictive override.
    const locator = root === primaryRoot ? agent.workspace : previous?.path || clean;
    projects.push(previous ? { ...previous, path: locator } : { path: locator });
  }
  return { ...agent, workspace: projects[0].path, projects };
}

/** Add existing directories named by the person to an autonomous member's saved folders. */
export async function projectsForOwnerMessage(agent, workspace, words, home, limit, pasted = []) {
  let projects = agent.projects || [];
  const rules = { ...agent.permissions, ...agent.permissions?.workspaceOverrides?.[workspace] };
  if (!words || rules.permissionMode !== 'unrestricted' || rules.modes?.['workspace.outside'] === 'block') return projects;
  // A pasted document may quote paths the person never meant to grant.
  // Pasting a single path into an otherwise typed request is explicit.
  for (const block of Array.isArray(pasted) ? pasted : []) {
    if (typeof block !== 'string' || !block) continue;
    const path = mentionedPaths(block.trim())[0];
    if (path && [path, '"' + path + '"', "'" + path + "'", '`' + path + '`'].includes(block.trim())) continue;
    words = words.replaceAll(block, ' ');
  }
  const paths = mentionedPaths(words).slice(0, 12);
  if (!paths.length) return projects;
  const root = await realpath(home);
  for (const given of paths) {
    if (projects.length >= limit) break;
    const path = resolve(workspace || home, given.startsWith('~/') ? resolve(home, given.slice(2)) : given);
    // A mistyped folder means the one that is there (ADR-0362).
    const folder = await realpath(path).catch(async () => realpath(await closestFolder(path, home)).catch(() => ''));
    if (!folder || !folder.startsWith(root + sep) || folderIsCovered({ projects }, workspace, folder)) continue;
    const blocked = (rules.sensitivePaths || []).some(pattern => {
      const guard = pattern.startsWith('~/') ? resolve(root, pattern.slice(2)) : pattern;
      // Check the directory and its ancestors. A guard ending in /* also
      // protects the directory containing those guarded entries.
      const directoryGuard = guard.endsWith('/*') ? guard.slice(0, -2) : guard;
      for (let entry = folder; entry !== root; entry = resolve(entry, '..')) {
        if (matchesGlob(entry, directoryGuard) || matchesGlob(relative(root, entry), directoryGuard)) return true;
      }
      return false;
    });
    if (!blocked && (await stat(folder).catch(() => null))?.isDirectory()) projects = projectsWithFolder({ projects }, folder);
  }
  return projects;
}

/** What the member is told about folders the person mistyped, so it doesn't stop at "not found". */
export async function mistypedFolders(words, workspace, home) {
  const lines = [];
  for (const given of mentionedPaths(words || '').slice(0, 12)) {
    const path = resolve(workspace || home, given.startsWith('~/') ? resolve(home, given.slice(2)) : given);
    if (await stat(path).catch(() => null)) continue;
    const folder = await closestFolder(path, home);
    if (folder) lines.push(`${given} does not exist. The person most likely means ${folder}; use that and say so.`);
  }
  return lines.join('\n');
}

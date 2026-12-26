import { assignmentLabel, harnessLabel, normalizeHarnessAssignment, normalizeHarnessId, readinessFor } from './harness.js';
import { removedEngineName } from './removed-engines.js';
import { memberModelSecurity, modelSecurityFor } from './model-security.js';

export function fallbackLabel(routing, { model = true } = {}) {
  if (!routing?.fallback || !routing.used?.harness) return '';
  return `fallback via ${harnessLabel(routing.used.harness)}${routing.used.account ? ` (${routing.used.account})` : ''}${model && routing.used.model ? ` · ${routing.used.model}` : ''}`;
}

export const MAX_FALLBACKS = 4;

export function connectedHarnesses(catalog) {
  return (Array.isArray(catalog) ? catalog : []).filter(engine => engine.status === 'ready' && (!engine.fetchOnUse || engine.installed));
}

/** One value per place a turn can run: an engine, or one account of it (ADR-0348). */
export function engineChoiceValue(harness) { return harness?.account ? `${harness.id}@${harness.account}` : String(harness?.id || ''); }

/** Every ready engine, then every ready extra account, for the fallback pickers. */
export function engineChoices(catalog) {
  const row = (engine, account = '') => ({ value: engineChoiceValue({ id: engine.id, account }), id: engine.id, account, engine, label: account ? assignmentLabel({ id: engine.id, account }, catalog) : engine.label });
  const accounts = (Array.isArray(catalog) ? catalog : []).flatMap(engine => (engine.accounts || []).filter(item => item.status === 'ready').map(item => row(readinessFor(catalog, engine.id, item.accountId), item.accountId)));
  return [...connectedHarnesses(catalog).map(engine => row(engine)), ...accounts];
}

/** The company behind an engine: "Autohand" and "Autohand AI" are one. */
export function engineCompany(engine) {
  const raw = String(engine?.vendor || engine?.id || '').toLowerCase().replace(/[<(].*$/, '');
  return raw.replace(/\b(ai|inc|llc|ltd|team)\b\.?/g, '').replace(/[^a-z0-9]/g, '') || String(engine?.id || '');
}
const isAdapter = engine => String(engine?.id || '').startsWith('acp:') || String(engine?.id || '').endsWith('-acp');

/**
 * Automatic fallbacks: one per company, never the primary's own company (its
 * quota and sign-in usually fail together), first-party CLIs before ACP
 * adapters, each with a concrete model when the engine lists one.
 */
export function automaticFallbacks(ready, primary, primaryId) {
  const taken = new Set([engineCompany(primary || { id: primaryId })]);
  const ordered = [...ready.filter(engine => !isAdapter(engine)), ...ready.filter(isAdapter)];
  const routes = [];
  for (const engine of ordered) {
    if (engine.id === primaryId || routes.length >= MAX_FALLBACKS) continue;
    const company = engineCompany(engine);
    if (taken.has(company)) continue;
    taken.add(company);
    const models = Array.isArray(engine.models) ? engine.models.map(item => typeof item === 'string' ? item : item?.id).filter(Boolean) : [];
    routes.push({ harness: normalizeHarnessAssignment({ id: engine.id, model: engine.defaults?.model || models[0] || '', effort: engine.defaults?.effort }) });
  }
  return routes;
}

/** Creation only. Saved/editable routing is never recomputed on later turns. */
export function initialMemberExecution(catalog, { harness, modelRouting } = {}) {
  const engines = Array.isArray(catalog) ? catalog : [];
  const ready = connectedHarnesses(engines);
  const requested = typeof harness === 'string' ? { id: harness } : harness;
  const primaryId = requested?.id || ready.find(engine => engine.isDefault)?.id || ready[0]?.id || 'autohand';
  const primary = engines.find(engine => engine.id === primaryId);
  const assignment = engine => normalizeHarnessAssignment({ id: engine.id, model: engine.defaults?.model, effort: engine.defaults?.effort });
  return {
    harness: normalizeHarnessAssignment({ ...assignment(primary || { id: primaryId }), ...requested,
      model: requested?.model || primary?.defaults?.model || '',
      effort: requested?.effort || primary?.defaults?.effort || '',
    }),
    // An explicit empty list is a user choice, including imported presets.
    modelRouting: modelRouting === undefined
      ? normalizeModelRouting({ fallbacks: automaticFallbacks(ready, primary, primaryId), allowAgentChanges: false })
      : normalizeModelRouting(modelRouting, { strict: true }),
  };
}

export function routeKey(route) { return JSON.stringify([route.harness.id, route.harness.executablePath || '', route.provider || '', route.harness.model || '', ...(route.harness.account ? [route.harness.account] : [])]); }
export function normalizeModelRouting(value, { strict = false } = {}) {
  const source = value && typeof value === 'object' ? value : {};
  const rows = Array.isArray(source.fallbacks) ? source.fallbacks : [];
  if (strict && (!Array.isArray(source.fallbacks) || rows.length > MAX_FALLBACKS)) throw new Error(`Choose up to ${MAX_FALLBACKS} fallbacks.`);
  const seen = new Set();
  const fallbacks = [];
  for (const row of rows.slice(0, MAX_FALLBACKS)) {
    const raw = String(row?.harness?.id || row?.id || '').trim().toLowerCase();
    const id = normalizeHarnessId(raw);
    if (!raw || (id === 'autohand' && !['autohand', 'autohand-code', 'autohandai'].includes(raw))) { if (strict) throw new Error('Choose a known coding engine.'); continue; }
    // Dropped in strict mode too: an older window must still be able to save the rest (ADR-0358).
    if (removedEngineName(id)) continue;
    const normalized = normalizeHarnessAssignment({ ...row.harness, id });
    // A fallback selects an engine/model, never a broader permission mode.
    const { access: _access, ...harness } = normalized;
    const route = { harness, ...(id === 'autohand' && row.provider ? { provider: String(row.provider).trim().slice(0, 100) } : {}) };
    const key = routeKey(route);
    if (seen.has(key)) { if (strict) throw new Error('This engine, account and model is already a fallback.'); continue; }
    seen.add(key); fallbacks.push(route);
  }
  return { version: 1, fallbacks, allowAgentChanges: source.allowAgentChanges === true };
}

/**
 * The fallbacks one turn may use. Model Security holds a turn to one model, so
 * none may answer it (ADR-0299); the saved list is kept for when it is off.
 */
export function turnFallbacks(payload) {
  if (modelSecurityFor(payload?.agent, payload?.workspace || payload?.agent?.workspace)) return [];
  return normalizeModelRouting(payload?.agent?.modelRouting).fallbacks;
}

export function primaryRoute(payload) {
  const harness = normalizeHarnessAssignment(payload.agent?.harness);
  return { harness: { ...harness, model: String(payload.model || harness.model || (harness.id === 'autohand' && payload.agent?.modelAssignment?.mode === 'override' ? payload.agent.modelAssignment.model : '') || ''), effort: String(payload.effort || harness.effort || '') }, ...(harness.id === 'autohand' && payload.agent?.modelAssignment?.mode === 'override' ? { provider: payload.agent.modelAssignment.provider } : {}) };
}

const ENGINE_REASONS = {
  quota: 'has reached its usage limit', 'sign-in': 'needs sign-in', overload: 'is overloaded',
  startup: 'could not start', timeout: 'did not respond', runtime: 'kept failing',
  // Readiness, not a failed turn (ADR-0291): the engine is not usable on this
  // computer at all, so there is no retry time.
  'not-installed': "isn't installed", setup: 'needs setup', unsupported: 'is an unsupported version',
  model: "can't use that model",
};

/** Why a primary that is not ready can't answer, as an engine reason id. */
export function readinessReason(status) {
  switch (String(status || '')) {
    case 'ready': case 'checking': case 'unknown': case '': return '';
    case 'not-detected': return 'not-installed';
    case 'setup-required': return 'setup';
    case 'unsupported': return 'unsupported';
    default: return 'setup';
  }
}

/**
 * The fallbacks to save when the person changes a member's engine from the
 * phone (ADR-0291). The phone has no fallback editor, so a member left with
 * none would simply wait when its new engine can't start. An empty list gets
 * the automatic ones the desktop gives a new member (one per other company,
 * ready engines only); a fallback on the new primary's own engine is swapped
 * for the old primary, so switching Codex ⇄ Autohand keeps the other one as
 * the stand-in instead of trying the same engine twice.
 */
export function runtimeRouting(routing, { previous, next, catalog = [] } = {}) {
  const current = normalizeModelRouting(routing);
  const nextId = normalizeHarnessId(next?.id);
  if (!current.fallbacks.length) {
    const ready = connectedHarnesses(catalog);
    const primary = (Array.isArray(catalog) ? catalog : []).find(engine => engine.id === nextId) || { id: nextId };
    const fallbacks = automaticFallbacks(ready, primary, nextId);
    return { modelRouting: normalizeModelRouting({ ...current, fallbacks }), seeded: fallbacks.length > 0, swapped: false };
  }
  const previousId = normalizeHarnessId(previous?.id);
  const same = engineChoiceValue({ id: previousId, account: previous?.account }) === engineChoiceValue({ id: nextId, account: next?.account });
  const hasPrevious = !same && current.fallbacks.some(route => engineChoiceValue(route.harness) === engineChoiceValue({ id: previousId, account: previous?.account }));
  let swapped = false;
  const fallbacks = current.fallbacks.flatMap(route => {
    // Another account on the same engine is a stand-in of its own (ADR-0348).
    if (route.harness.id !== nextId || (route.harness.account || '') !== (next?.account || '')) return [route];
    if (swapped || hasPrevious || same) return [];
    swapped = true;
    return [{ harness: normalizeHarnessAssignment({ id: previousId, account: previous?.account, model: previous?.model || '', effort: previous?.effort || '' }), ...(previousId === 'autohand' && previous?.provider ? { provider: previous.provider } : {}) }];
  });
  return { modelRouting: normalizeModelRouting({ ...current, fallbacks }), seeded: false, swapped };
}

/**
 * Which engine answers this member right now, from the router's saved health
 * (GET /api/members/:id/model-routing). `fallback` is false while the primary
 * answers. The chat header uses this so it never names the primary while a
 * fallback is replying (ADR-0231).
 */
export function engineInUse({ agent, routing, health = {}, harnesses = [], now = Date.now() }) {
  const primary = primaryRoute({ agent });
  const blocked = route => { const entry = health[routeKey(route)]; return entry && Number(entry.blockedUntil) > now ? entry : null; };
  const ready = route => { const engine = readinessFor(harnesses, route.harness.id, route.harness.account); return !engine || engine.status === 'ready'; };
  // A primary that is not ready on this computer (not installed, needs
  // setup) is down too, with no retry time (ADR-0291). A member pinned to its
  // own executable is not judged by the catalog's default path.
  const primaryEngine = primary.harness.executablePath ? null : readinessFor(harnesses, primary.harness.id, primary.harness.account);
  const unready = primaryEngine ? readinessReason(primaryEngine.status) : '';
  const cooling = blocked(primary) || (unready ? { reason: unready, blockedUntil: 0 } : null);
  const primaryLabel = assignmentLabel(primary.harness, harnesses);
  if (!cooling) return { fallback: false, route: primary, label: primaryLabel, model: primary.harness.model || '', primaryLabel, sentence: '' };
  const rows = normalizeModelRouting(routing ?? agent?.modelRouting).fallbacks;
  // Fallbacks don't answer for a member Model Security holds (ADR-0299).
  const held = memberModelSecurity(agent);
  const index = held ? -1 : rows.findIndex(row => !blocked(row) && ready(row));
  const phrase = ENGINE_REASONS[cooling.reason] || "can't answer";
  const retryAt = Number(cooling.blockedUntil) || null;
  if (index < 0) return { fallback: true, route: null, label: '', model: '', primaryLabel, reason: cooling.reason, retryAt, sentence: `${primaryLabel} ${phrase} and ${held ? 'Model Security allows no fallback' : 'no fallback can answer right now'}` };
  const route = rows[index];
  const label = assignmentLabel(route.harness, harnesses);
  return { fallback: true, index, route, label, model: route.harness.model || '', primaryLabel, reason: cooling.reason, retryAt, sentence: `Using ${label} while ${primaryLabel} ${phrase}` };
}

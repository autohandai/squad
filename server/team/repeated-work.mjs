// The server can recognise these assignments without sending chat history to
// a model. Each rule pairs an action with an object and a recognisable role.
// Only the counts, dates and authored job descriptions leave this module.
import { typedInRun } from '../memory/owner-turn.mjs';

export const DAY = 86_400_000;
const assignmentWindow = 14 * DAY;
const minimumRequests = 3;

const jobs = [
  {
    role: 'Code reviewer', name: 'Alder', activity: 'code reviews',
    description: 'Review changes for regressions, missing tests and unclear behaviour. Return a short list of findings with file references.',
    titles: /\b(code review(er)?|pr reviewer|pull request reviewer)\b/,
    action: /\b(review|check|inspect|audit|revisar?|revise)\b/, subject: /\b(prs?|pull requests?|diffs?|merge requests?|code changes?|code (?:for|in|quality|review|on|from)|source code|review (?:this |the |my |our )?code|codigo)\b/,
  },
  {
    role: 'Test automation engineer', name: 'Vera', activity: 'test writing',
    description: 'Turn reported problems into repeatable tests. Cover the failing case and a normal case, then report exactly what passed.',
    titles: /\b(qa|sdet|quality assurance|test automation|test engineer|test writer)\b/,
    action: /\b(write|add|build|create|automate|cover|extend|escreva|crie)\b/, subject: /\b(tests?|test cases?|testes|specs? for|regression coverage)\b/,
  },
  {
    role: 'Release notes editor', name: 'Lina', activity: 'release summaries',
    description: 'Compare shipped changes with the previous release and write verified notes for users, including upgrade steps and known limitations.',
    titles: /\b(release notes|changelog|release manager|release editor)\b/,
    action: /\b(draft|write|prepare|update|generate|compile|create|summari[sz]e|escreva|atualize)\b/, subject: /\b(release notes?|changelog|change log|notas de versao)\b/,
  },
  {
    role: 'CI troubleshooter', name: 'Kai', activity: 'build investigations',
    description: 'Find the first failing build step, reproduce it on the right revision and propose a focused fix with a verification plan.',
    titles: /\b(ci engineer|ci troubleshooter|build engineer|ci pipeline|continuous integration)\b/,
    action: /\b(debug|diagnose|investigate|fix|repair|triage|failing|failed|broken)\b/, subject: /\b(ci|github actions|builds?|pipelines?)\b/,
  },
  {
    role: 'Technical writer', name: 'Iris', activity: 'documentation updates',
    description: 'Maintain documentation and examples. Check each step against the current product and call out any instructions that could not be verified.',
    titles: /\b(technical writ(er|ing)|documentation|docs writer)\b/,
    action: /\b(write|update|document|revise|draft|refresh|create|atualize|escreva)\b/, subject: /\b(readme|documentation|docs|setup guide|user guide|documentacao)\b/,
  },
  {
    role: 'Meeting notes coordinator', name: 'Cora', activity: 'meeting follow-ups',
    description: 'Turn meeting notes into a concise recap, confirmed decisions and open actions with owners and dates where known.',
    titles: /\b(meeting notes|meeting recap|meeting assistant|minutes taker)\b/,
    action: /\b(summari[sz]e|recap|extract|draft|prepare|turn|resuma|organize)\b/, subject: /\b(meetings?|calls?|standups?|transcripts?|reuniao|reunioes)\b/,
  },
  {
    role: 'Support reply specialist', name: 'Noor', activity: 'support replies',
    description: 'Review incoming support questions, check the product documentation and prepare accurate reply drafts for a person to review.',
    titles: /\b(customer support|support (reply|agent|specialist|desk|engineer|rep))\b/,
    action: /\b(draft|answer|respond|reply|triage|responda)\b/, subject: /\b(support|tickets?|customer emails?|customer requests?|chamados?)\b/,
  },
  {
    role: 'Competitor researcher', name: 'Remi', activity: 'competitor research',
    description: 'Compare public product changes and pricing with earlier evidence. Deliver a dated brief with links, uncertainties and implications.',
    titles: /\b(competitor|competitive intelligence|competitive research|competitive analys(is|t))\b/,
    action: /\b(check|research|compare|track|monitor|review|investigate|anal[yi][sz]e|pesquise)\b/, subject: /\b(competitors?|rivals?|competing products?|concorrentes?)\b/,
  },
  {
    role: 'Reporting analyst', name: 'Anika', activity: 'recurring reports',
    description: 'Prepare recurring reports from approved figures. Compare periods, explain meaningful changes and flag missing or inconsistent data.',
    titles: /\b(reporting analyst|data analyst|business intelligence|metrics analyst)\b/,
    action: /\b(prepare|build|compile|generate|update|pull|create|summari[sz]e|write|crie|gere)\b/, subject: /\b(daily|weekly|monthly|quarterly|sales|performance|revenue|metrics|analytics) reports?\b|\brelatorio (semanal|mensal|diario)\b/,
  },
  {
    role: 'Invoice reconciler', name: 'Nina', activity: 'invoice checks',
    description: 'Compare invoices with the approved records and flag discrepancies, duplicate references and missing documents for review. Leave payment decisions with the owner.',
    titles: /\b(accounts payable|invoice|bookkeeper|bookkeeping)\b/,
    action: /\b(check|reconcile|match|review|compare|verify|confira)\b/, subject: /\b(invoices?|faturas?|notas fiscais)\b/,
  },
  {
    role: 'Localization editor', name: 'Sol', activity: 'translation reviews',
    description: 'Translate product copy, preserve terms and placeholders, and check that the result reads naturally in the requested locale.',
    titles: /\b(translator|locali[sz]ation|translation editor)\b/,
    action: /\b(translate|locali[sz]e|traduza|traduzir)\b/, subject: /\b(strings?|copy|page|app|ui|website|article|docs|site|into|para)\b/,
  },
];

const words = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function roleKey(role) {
  const title = words(role).replace(/^(?:senior |junior |lead |staff |principal |distinguished )+/, '');
  return jobs.find(job => job.titles.test(title))?.role || title;
}

export function repeatedWork(runs, activeIds, now) {
  const byJob = new Map();
  const seen = new Set();
  // The same window is available after a restart (ADR-0113).
  for (const run of runs) {
    const at = Date.parse(run?.finishedAt);
    if (!Number.isFinite(at) || at > now || now - at >= assignmentWindow ||
        run.status !== 'completed' || run.kind !== 'chat' || run.routineId || run.teamMessage ||
        run.dryRun || run.interrupted || !activeIds.has(run.agentId)) continue;
    const id = run.requestId || run.id;
    if (!id || seen.has(id)) continue;
    let text = typedInRun(run);
    if (!text) continue;
    // Remove before truncating, so a long paste cannot leave its first line.
    for (const part of run.personPasted || []) if (part) text = text.replaceAll(part, ' ');
    text = words(text.slice(0, 4000).replace(/```[\s\S]*?(?:```|$)/g, ' '));
    if (!text || /\b(do not|don t|never|skip|avoid|stop|no need to|how do i|how to|nao)\b/.test(text)) continue;
    const job = jobs.find(rule => rule.action.test(text) && rule.subject.test(text));
    if (!job) continue;
    seen.add(id);
    const group = byJob.get(job) || { count: 0, firstAt: at, lastAt: at };
    group.count++;
    group.firstAt = Math.min(group.firstAt, at);
    group.lastAt = Math.max(group.lastAt, at);
    byJob.set(job, group);
  }
  return [...byJob].filter(([, stats]) => stats.count >= minimumRequests)
    .sort(([, a], [, b]) => b.count - a.count || b.lastAt - a.lastAt)
    .map(([{ role, name, activity, description }, { count, firstAt, lastAt }]) => ({
      name, role, description, count, firstAt: new Date(firstAt).toISOString(), lastAt: new Date(lastAt).toISOString(),
      reason: `Your squad completed ${count} requests for ${activity} in the last 14 days.`,
    }));
}

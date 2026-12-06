// Dreaming (ADR-0293): the fixed checks that decide what a member may save
// when it tidies its own memory between chats. The model proposes; these
// rules dispose. Pure: no I/O, so the bridge and the browser share them and
// scripts/check-dreaming.mjs can test them from Node.
//
// A proposal is { add, remove, pastTense, move, note }:
//   add       [{ text }]          a new memory line: a verbatim quote of the person's typed words
//   remove    [{ id, because }]   a line gone out of date: `because` quotes the person saying so
//   pastTense [{ id, text }]      a line whose date has passed, with only the tense changed
//   move      [{ id, topic }]     a line moved word for word into the note for a topic
//   note      [{ topic, text }]   a quoted line added to a note
import { containsSecret, looksLikeCredential } from "./secret-scan.js";

export const DREAM_MODES = Object.freeze(["off", "turn", "idle"]);
export const DEFAULT_DREAMING = Object.freeze({ mode: "idle", idleMinutes: 15 });
/** Memory this full (of the store's limit) starts a dream at the end of a turn. */
export const NEARLY_FULL_SHARE = 0.9;
export const MAX_DREAM_CHANGES = 30;
export const MAX_NOTE_TOPICS = 30;
export const MAX_NOTE_LINES = 100;
const MIN_QUOTE_WORDS = 3;
// Words that carry no fact on their own: courtesies, acknowledgements and the
// little words around them. A quote made only of these is not a memory.
const FILLER = new Set(("a ah all alright am an and are as awesome bye cheers cool do done fine go ahead good great got ha hello hey hi how i im is it its just k lgtm lol looks m me much my nice no nope now of oh ok okay one perfect please really right s so sounds sure thank thanks that the then there this to too ty u very welcome well what works wow yeah yep yes you your").split(" "));

export function normalizeDreamSettings(value, fallback = DEFAULT_DREAMING) {
  const source = value && typeof value === "object" ? value : {};
  const mode = DREAM_MODES.includes(source.mode) ? source.mode : DREAM_MODES.includes(fallback?.mode) ? fallback.mode : DEFAULT_DREAMING.mode;
  const minutes = Number(source.idleMinutes ?? fallback?.idleMinutes ?? DEFAULT_DREAMING.idleMinutes);
  return { mode, idleMinutes: Number.isFinite(minutes) ? Math.min(1440, Math.max(1, Math.round(minutes))) : DEFAULT_DREAMING.idleMinutes };
}

export const memoryNearlyFull = (count, limit) => Number(count) >= Math.ceil(Number(limit) * NEARLY_FULL_SHARE);

export const minutesLabel = (count, kind = "") => `${count} ${kind ? `${kind} ` : ""}minute${Number(count) === 1 ? "" : "s"}`;

/** Who a memory line is by; a line a dream put in the past tense says so. */
export function memoryAuthor(entry) {
  const author = String(entry?.authorName || "");
  if (entry?.editedBy?.via !== "dream") return author;
  return [author, `edited by ${entry.editedBy.name ? `${entry.editedBy.name}’s` : "a"} dream`].filter(Boolean).join(", ");
}

/** What the person typed: the message with everything they pasted taken out. */
export function typedText(prompt, pasted = []) {
  let text = String(prompt || "");
  for (const block of (Array.isArray(pasted) ? pasted : []).map(String).filter(item => item.trim()).sort((a, b) => b.length - a.length)) text = text.split(block).join("\n");
  return text;
}

/** A note's topic: a few plain words. */
export function noteTopic(value) {
  return String(value || "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ").slice(0, 40).trim();
}

/** The one line per topic that stays in memory and points to its note. */
export const notePointer = topic => `${topic}: see the note “${topic}”.`;

const squash = value => String(value || "").replace(/\s+/g, " ").trim();
const words = value => squash(value).split(" ").filter(Boolean);
const lineKey = value => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A verbatim quote of one typed message; a trailing full stop may be added. */
function quotes(text, typed) {
  const needle = squash(text).replace(/[.!]+$/, "");
  return Boolean(needle) && typed.some(message => squash(message).includes(needle));
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const month = name => MONTHS.findIndex(item => item.startsWith(String(name).toLowerCase().slice(0, 3)) && String(name).length >= 3);
const iso = (y, m, d) => `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** Every full date (with a year) a line names, as YYYY-MM-DD. */
export function datesIn(text) {
  const value = String(text || "");
  const found = [];
  for (const match of value.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) found.push(`${match[1]}-${match[2]}-${match[3]}`);
  for (const match of value.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/g)) if (month(match[2]) >= 0) found.push(iso(match[3], month(match[2]), Number(match[1])));
  for (const match of value.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) if (month(match[1]) >= 0) found.push(iso(match[3], month(match[1]), Number(match[2])));
  return found;
}

// The only words a tense change may touch, old → new. Everything else in the
// line must be identical, so a "tense change" cannot carry a rewrite.
const TENSE_RULES = [
  [["will", "be"], ["was"]], [["will", "be"], ["were"]],
  [["is", "going", "to"], ["was", "going", "to"]], [["are", "going", "to"], ["were", "going", "to"]],
  [["am"], ["was"]], [["is"], ["was"]], [["are"], ["were"]], [["has"], ["had"]], [["have"], ["had"]], [["will"], ["would"]],
];
function onlyTenseChanged(from, to) {
  const a = words(from), b = words(to);
  let i = 0, j = 0, changed = 0;
  const same = (x, y) => x === y;
  const lower = list => list.map(item => item.toLowerCase());
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i], b[j])) { i++; j++; continue; }
    const rule = TENSE_RULES.find(([old, next]) => lower(a.slice(i, i + old.length)).join(" ") === old.join(" ") && lower(b.slice(j, j + next.length)).join(" ") === next.join(" "));
    if (!rule) return false;
    i += rule[0].length; j += rule[1].length; changed++;
  }
  return changed > 0;
}

/** Says something: at least one word that is not filler. */
const saysSomething = text => lineKey(text).split(" ").some(word => word && !FILLER.has(word));
/** One or two words must be a whole sentence of the person's, so a cut cannot drop a "not". */
const wholeSentence = (text, typed) => typed.some(message => String(message).split(/[.!?;\n]+/).some(sentence => lineKey(sentence) === lineKey(text)));

const secretLike = text => containsSecret(text) || looksLikeCredential(text);
const list = value => (Array.isArray(value) ? value : []).filter(item => item && typeof item === "object");

/**
 * Checks a proposal against the member's own memory and the person's typed
 * words. Returns what may be applied and every rejection with its reason.
 *
 *   memory  [{ id, text }]          the member's private memory
 *   notes   { topic: [line text] }  its notes
 *   typed   [string]                the person's typed messages since the last run
 *   today   "YYYY-MM-DD"
 */
export function validateDream({ proposal, memory = [], notes = {}, typed = [], today, lineLimit = 500 } = {}) {
  const source = proposal && typeof proposal === "object" && !Array.isArray(proposal) ? proposal : {};
  const out = { add: [], remove: [], tense: [], move: [], note: [], rejected: [] };
  const byId = new Map(memory.map(entry => [entry.id, entry]));
  const touched = new Set();
  const known = new Set(memory.map(entry => lineKey(entry.text)));
  const topics = new Map(Object.entries(notes || {}).map(([topic, lines]) => [topic, (lines || []).map(line => typeof line === "string" ? line : line?.text)]));
  const pointers = new Set([...topics.keys()].map(topic => lineKey(notePointer(topic))));
  let changes = 0;
  const reject = (kind, text, reason) => out.rejected.push({ kind, text: squash(text).slice(0, lineLimit), reason });
  const budget = (kind, text) => { if (++changes > MAX_DREAM_CHANGES) { reject(kind, text, "too many changes in one run"); return false; } return true; };
  // A quoted line: the person's words, saying something, whole when short, within a memory line, never a secret.
  const quoteProblem = text => !quotes(text, typed) ? "not the person's own words" : !saysSomething(text) ? "nothing to remember" : words(text).length < MIN_QUOTE_WORDS && !wholeSentence(text, typed) ? "part of a sentence" : squash(text).length > lineLimit ? "longer than a memory line" : secretLike(text) ? "looks like a secret" : "";
  const target = (kind, id, text) => {
    const entry = byId.get(String(id || ""));
    if (!entry) { reject(kind, text || id, "no such memory"); return null; }
    if (touched.has(entry.id)) { reject(kind, entry.text, "already changed in this run"); return null; }
    return entry;
  };
  const topicFor = (kind, raw, text) => {
    const topic = noteTopic(raw);
    if (!topic) { reject(kind, text, "no topic"); return ""; }
    if (!topics.has(topic) && topics.size >= MAX_NOTE_TOPICS) { reject(kind, text, "too many notes"); return ""; }
    if ((topics.get(topic) || []).length >= MAX_NOTE_LINES) { reject(kind, text, "the note is full"); return ""; }
    return topic;
  };

  for (const item of list(source.pastTense)) {
    if (!budget("pastTense", item.text)) continue;
    const entry = target("pastTense", item.id, item.text);
    if (!entry) continue;
    const to = squash(item.text);
    if (!datesIn(entry.text).some(date => today && date < today)) { reject("pastTense", to, "the date has not passed"); continue; }
    if (!onlyTenseChanged(entry.text, to)) { reject("pastTense", to, "changes more than the tense"); continue; }
    touched.add(entry.id); out.tense.push({ id: entry.id, from: entry.text, to });
  }
  for (const item of list(source.remove)) {
    if (!budget("remove", item.id)) continue;
    const entry = target("remove", item.id);
    if (!entry) continue;
    if (pointers.has(lineKey(entry.text))) { reject("remove", entry.text, "points to a note"); continue; }
    const problem = quotes(item.because, typed) && words(item.because).length >= MIN_QUOTE_WORDS ? "" : "not the person's own words";
    if (problem) { reject("remove", entry.text, problem); continue; }
    touched.add(entry.id); out.remove.push({ id: entry.id, text: entry.text, because: squash(item.because) });
  }
  for (const item of list(source.add)) {
    if (!budget("add", item.text)) continue;
    const text = squash(item.text);
    const problem = quoteProblem(text) || (known.has(lineKey(text)) ? "already remembered" : "");
    if (problem) { reject("add", text, problem); continue; }
    known.add(lineKey(text)); out.add.push({ text });
  }
  for (const item of list(source.move)) {
    if (!budget("move", item.id)) continue;
    const entry = target("move", item.id);
    if (!entry) continue;
    if (pointers.has(lineKey(entry.text))) { reject("move", entry.text, "points to a note"); continue; }
    const topic = topicFor("move", item.topic, entry.text);
    if (!topic) continue;
    touched.add(entry.id); topics.set(topic, [...(topics.get(topic) || []), entry.text]);
    out.move.push({ id: entry.id, topic, text: entry.text });
  }
  for (const item of list(source.note)) {
    if (!budget("note", item.text)) continue;
    const text = squash(item.text);
    const problem = quoteProblem(text);
    if (problem) { reject("note", text, problem); continue; }
    const topic = topicFor("note", item.topic, text);
    if (!topic) continue;
    if ((topics.get(topic) || []).some(line => lineKey(line) === lineKey(text))) { reject("note", text, "already in the note"); continue; }
    topics.set(topic, [...(topics.get(topic) || []), text]);
    out.note.push({ topic, text });
  }
  return out;
}

// What the person ticked, picked and typed in an interactive answer
// (ADR-0363), kept on this computer so it is there after a reload, in Quick
// Chat and in the larger view. Keyed by the answer itself: the same answer is
// the same answer wherever it is shown.
const KEY = "autohandSquad.v1.fluidState";
const KEEP = 60, MOST_CHARS = 16_000;

export function fluidKey(code) {
  let a = 5381, b = 52711;
  for (let index = 0; index < code.length; index += 1) { const c = code.charCodeAt(index); a = ((a * 33) ^ c) >>> 0; b = ((b * 31) ^ c) >>> 0; }
  return `${a.toString(36)}${b.toString(36)}${code.length.toString(36)}`;
}
const read = (storage) => { try { const saved = JSON.parse(storage.getItem(KEY) || "[]"); return Array.isArray(saved) ? saved.filter((row) => Array.isArray(row) && typeof row[0] === "string") : []; } catch { return []; } };
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

export function readFluidState(storage, key) {
  const found = read(storage).find(([id]) => id === key)?.[1];
  return plain(found) ? found : {};
}
/** Newest first; an answer too large to keep, or a full disk, only means it starts fresh. */
export function saveFluidState(storage, key, state) {
  if (!plain(state)) return false;
  let text = "";
  try { text = JSON.stringify(state); } catch { return false; }
  if (text.length > MOST_CHARS) return false;
  try { storage.setItem(KEY, JSON.stringify([[key, JSON.parse(text)], ...read(storage).filter(([id]) => id !== key)].slice(0, KEEP))); return true; } catch { return false; }
}

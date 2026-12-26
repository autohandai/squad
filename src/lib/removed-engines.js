// Engines Squad no longer offers (ADR-0358). They stay out of every list, can
// never be started, and leave a member's saved fallbacks. A member whose main
// engine was one keeps the name, so nobody is moved to another engine and its
// bill without choosing it; its fallbacks answer until the person picks.
export const REMOVED_ENGINES = Object.freeze({ "acp:cline": "Cline", "acp:auggie": "Auggie CLI", "acp:cursor": "Cursor" });

export const removedEngineName = (id) => REMOVED_ENGINES[String(id || "").trim().toLowerCase()] || "";
export const removedEngineMessage = (id) => `${removedEngineName(id)} is no longer available in Squad. Choose another engine in Runs with.`;

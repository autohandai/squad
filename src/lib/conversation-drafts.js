// What becomes of conversations the bridge doesn't have yet (ADR-0309). The
// window cache is "only a copy" (ADR-0286) until a save fails: from then on it
// is the one place the newer messages are kept. Pure: the window, the boot and
// scripts/check-draft-safety.mjs share it.
import { applyChanges, diffConversations } from './conversation-saver.js';
import { MESSAGES_KEY, REVISION_KEY, UNSAVED_PREFIX, physicalStorageKey } from './owned-storage.js';

export const unsavedKey = windowId => `${UNSAVED_PREFIX}${windowId}`;
/** This window's save failed: no window may drop the conversations from disk. */
export function markUnsaved(storage, windowId) { storage.setItem(unsavedKey(windowId), '1'); }
const unsavedKeys = storage => Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(key => key?.startsWith(UNSAVED_PREFIX));
export const anyUnsaved = storage => unsavedKeys(storage).length > 0;
/** Another window's launch clears every flag once the draft it found is safe; one still running puts its own back. */
export function reassertUnsaved(storage, windowId, event) {
  if (event?.newValue === null && event.key === physicalStorageKey(unsavedKey(windowId))) markUnsaved(storage, windowId);
}
/** Whether this window's newest conversations are on disk, or only in its memory. */
export const draftOnDisk = storage => storage.onDisk(MESSAGES_KEY);

export const MEMORY_ONLY = 'Your newer messages are only in this window: Squad’s window cache has no room for them. Download them before you close or reload it.';
/** The failed save in words that are true now. */
export function saveFailedSentence(message, onDisk) {
  const text = String(message || 'Current conversations could not be saved; your local draft is kept.');
  if (onDisk) return text;
  const reason = text.split(/(?<=[.!?])\s+/)[0].replace(/[;,.]?\s*your local draft is kept\.?$/i, '').replace(/[.!?]$/, '');
  return `${reason}. ${MEMORY_ONLY}`;
}

export function downloadDraft(value, name = 'squad-conversation-draft.json') {
  const url = URL.createObjectURL(new Blob([value || '{}'], { type: 'application/json' })), link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The launch: the bridge's conversations replace the cached ones, after
 * anything the bridge doesn't have has somewhere to be. A draft is sent as the
 * newer state only when no save had failed and nobody saved since; a flag left
 * by a window that died means the cached text may be older than the bridge's,
 * whatever revision another window recorded beside it.
 */
export async function reconcileConversations(storage, { browser, memberIds = [], save, stopped = () => false }) {
  const cached = storage.getItem(MESSAGES_KEY), revision = storage.getItem(REVISION_KEY);
  const failedBefore = anyUnsaved(storage);
  const text = () => JSON.stringify(browser.messagesByAgent || {});
  const differs = () => Boolean(cached) && cached !== '{}' && cached !== text();
  let merged = false;
  // Reload can beat the current conversation's debounced save. Recover that
  // exact owner/dataset draft only if its last verified revision still matches.
  if (differs() && !failedBefore && revision !== null && /^\d+$/.test(revision) && Number(revision) === (browser.revision || 0)) {
    try {
      const draft = JSON.parse(cached), known = new Set(memberIds);
      if (draft && typeof draft === 'object' && !Array.isArray(draft) && Object.keys(draft).every(id => known.has(id))) {
        // Added to what the bridge has, never instead of it: the disk holds the
        // conversations of whichever window wrote last, and the revision beside
        // it can come from another that knew more (ADR-0310).
        const onBridge = browser.messagesByAgent || {}, { upserts } = diffConversations(onBridge, draft);
        const messagesByAgent = applyChanges(onBridge, { upserts: upserts.map(({ was: _was, ...change }) => change), removed: [] });
        if (messagesByAgent !== onBridge) {
          const saved = await save({ baseRevision: browser.revision || 0, messagesByAgent });
          browser = { ...browser, messagesByAgent, revision: saved.revision };
        }
        merged = true;
      }
    } catch { /* A conflict or failed save preserves the draft below. */ }
    if (stopped()) return null;
  }
  const safe = merged || !differs() || storage.preserveDraft(cached);
  if (safe) for (const key of unsavedKeys(storage)) storage.removeItem(key);
  else storage.keepDiskCopy(MESSAGES_KEY); // the draft's only copy
  // Only an unacknowledged draft belongs on disk. Another window may
  // have written newer words while we awaited the bridge.
  if (safe && cached !== null && storage.getItem(MESSAGES_KEY) === cached) storage.removeItem(MESSAGES_KEY);
  storage.setItem(REVISION_KEY, String(browser.revision || 0));
  return browser;
}

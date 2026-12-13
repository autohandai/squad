// Apple Watch (host contract 0.20, ADR-0330, squad-mobile ADR-0048).
//
// The Watch is not a second paired device. It speaks as the phone it belongs
// to (same device id, same relay route, same receipts) but seals its packets
// with a narrower key the phone derives from its own pairing key and hands to
// the Watch. The computer derives the same key and accepts it for a short
// list of commands only: see who needs you, answer a permission or a
// question, read a chat and reply. Everything else needs the phone's own key.
import { hkdfSync } from 'node:crypto';

/** The Watch key of a paired phone: HKDF-SHA256 of its device key. */
export function watchKey(deviceKey) {
  const ikm = Buffer.isBuffer(deviceKey) ? deviceKey : Buffer.from(String(deviceKey), 'base64');
  if (ikm.length !== 32) throw Error('Invalid mobile key.');
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from('autohand-squad.mobile/1/watch'), 32));
}

export const WATCH_COMMANDS = Object.freeze(['snapshot', 'inbox', 'conversation', 'message', 'card.act', 'question.answer']);
/** A permission question, answered once. Nothing that outlives the question. */
const WATCH_CARD_ACTIONS = Object.freeze(['allow_once', 'deny_once']);
export const WATCH_UNAVAILABLE = 'This action is unavailable from Apple Watch. Use Squad on your iPhone.';

/** Throws unless a packet sealed with the Watch key may run this command. */
export function assertWatchAllows(command, parameters = {}) {
  if (!WATCH_COMMANDS.includes(command)) throw Error(WATCH_UNAVAILABLE);
  // Wrist replies are text only. The phone and watch share a device ID,
  // so ownership of a previously uploaded file cannot distinguish them.
  if (command === 'message' && 'attachments' in parameters) throw Error(WATCH_UNAVAILABLE);
  if (command === 'card.act' && !(typeof parameters.cardID === 'string' && parameters.cardID.startsWith('permission:') && WATCH_CARD_ACTIONS.includes(parameters.action))) throw Error(WATCH_UNAVAILABLE);
  // Incremental refresh is the phone's: the Watch always gets whole replies,
  // so it can never disturb what the computer remembers the phone holds.
  if ('since' in parameters) throw Error(WATCH_UNAVAILABLE);
}

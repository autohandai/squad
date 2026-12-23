// Runs inside every page of the teaching window (ADR-0351), in a world of its
// own: the page can neither see it nor call it. It reports what the person did
// and never what they typed into a password, card or one-time-code field.
export const BINDING = 'squadTeachStep';
export const WORLD = 'squad-teach';

/* c8 ignore start: this function is sent to the browser as text */
function recorder(report) {
  if (globalThis.squadTeaching) return;
  globalThis.squadTeaching = true;
  const PRIVATE = /passw|passcode|passphrase|secret|api key|token|\b(pin|otp|totp|2fa|mfa|cvv2?|cvc2?|cvn|csc|ssn|iban)\b|one time|\bdigit \d\b|\b(credit|debit) card\b|\bcard (number|num|no)\b|\bcc (number|num|no|csc|exp)|\bccn(umber)?\b|\bccnum|(routing|account) number|social security|tax file|\bird\b/i;
  // "Code" is private unless it is plainly another kind of code.
  const CODE = /\bcode\b/i, PLAIN_CODE = /\b(post|postal|zip|country|area|promo|promotion|discount|coupon|voucher|product|currency|item|source|colou?r|project|cost|account|department|booking|airport|language|bar|qr) ?code\b/i;
  const CARD = /\b(credit|debit) card\b|\bcard (number|num|no)\b|\bcc (number|num|no)\b|\bcc ?num/i;
  const wasPassword = new WeakSet(), fields = new WeakMap();
  let count = 0;
  const text = value => String(value || '').replace(/\s+/g, ' ').trim();
  const send = step => { try { report(JSON.stringify({ at: Date.now(), url: location.href, framed: window !== window.top, ...step })); } catch { /* the window is closing */ } };
  const byId = (node, ids) => text(ids.split(/\s+/).map(id => node.getRootNode().getElementById?.(id)?.textContent || '').join(' '));
  function nameOf(node) {
    const given = text(node.getAttribute('aria-label')) || (node.getAttribute('aria-labelledby') ? byId(node, node.getAttribute('aria-labelledby')) : '');
    if (given) return given;
    if (node.labels?.length) { const label = node.labels[0].cloneNode(true); for (const inner of label.querySelectorAll('input,select,textarea,button')) inner.remove(); if (text(label.textContent)) return text(label.textContent); }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)) return text((/^(submit|button|reset)$/.test(node.type) && node.value) || node.placeholder || node.title || node.alt || node.name);
    return text(node.innerText || node.textContent) || text(node.title) || text(node.querySelector('[aria-label]')?.getAttribute('aria-label')) || text(node.querySelector('img[alt]')?.alt) || text(node.querySelector('svg title')?.textContent);
  }
  const start = event => { const node = event.composedPath()[0]; return node?.nodeType === 1 ? node : node?.parentElement || null; };
  // closest() stops at a shadow root; the path an event took doesn't.
  const within = (event, selector) => event.composedPath().find(node => node?.nodeType === 1 && node.matches(selector)) || null;
  const isPassword = node => { if (node?.type === 'password') wasPassword.add(node); return wasPassword.has(node); };
  // "otp_code", "cardNo" and "digit-1" in words.
  const words = value => String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([a-z])(\d)/gi, '$1 $2').replace(/[_\-.:[\]]+/g, ' ');
  const hints = node => [node.name, node.id, node.getAttribute?.('autocomplete'), node.placeholder, nameOf(node)].map(words).join(' | ');
  const said = new WeakSet();
  function secret(node) {
    if (said.has(node)) return true;
    const names = hints(node);
    const card = () => [...(node.form || node.closest?.('form') || document.createElement('form')).querySelectorAll('input')].some(input => CARD.test(hints(input)) || /\bcc-number/.test(input.autocomplete || ''));
    const found = isPassword(node) || /password|one-time-code|\bcc-/.test(node.autocomplete || '') || PRIVATE.test(names)
      || (node.tagName === 'INPUT' && (node.maxLength === 1 || (CODE.test(names) && !PLAIN_CODE.test(names))))
      || (/\b(exp|expiry|expiration|expires|month|year|security)\b/i.test(names) && card())
      || /^\d{12,19}$/.test(String(node.tagName === 'INPUT' ? node.value : '').replace(/[\s-]/g, ''));
    if (found) said.add(node);
    return found;
  }
  // Everything on a sign-in form is part of signing in, the name and the button too.
  function signingIn(node) {
    if (!node) return false;
    if (isPassword(node) || /username|one-time-code|webauthn|current-password|new-password/.test(node.autocomplete || '')) return true;
    const form = node.form || node.closest?.('form');
    return Boolean(form && [...form.querySelectorAll('input')].some(input => isPassword(input) || /username|one-time-code/.test(input.autocomplete || '')));
  }
  const TEXT = 'textarea,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],input:not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden])';
  const watch = (type, listener) => addEventListener(type, event => { if (event.isTrusted) { try { listener(event); } catch { /* never disturb the page */ } } }, { capture: true, passive: true });

  send({ kind: 'page' });
  watch('focusin', event => { isPassword(start(event)); });
  watch('input', event => {
    const node = within(event, TEXT);
    if (!node) return;
    if (!fields.has(node)) fields.set(node, `${Date.now()}-${count += 1}`);
    if (signingIn(node)) return send({ kind: 'type', signin: true });
    const label = nameOf(node.isContentEditable && !node.getAttribute('aria-label') ? node.closest('[aria-label]') || document.createElement('i') : node);
    // A private field is a step to ask about; its words never leave the page.
    if (secret(node)) return send({ kind: 'type', private: true, label, field: fields.get(node) });
    send({ kind: 'type', label, value: (node.isContentEditable ? node.innerText : node.value).slice(0, 2000), field: fields.get(node) });
  });
  watch('change', event => {
    const node = start(event);
    if (node?.tagName === 'SELECT' && !signingIn(node) && secret(node)) send({ kind: 'choose', private: true, label: nameOf(node) });
    else if (node?.tagName === 'SELECT') send({ kind: 'choose', signin: signingIn(node), label: nameOf(node), value: [...node.selectedOptions].map(option => text(option.label)).join(', ') });
    else if (node?.type === 'checkbox') send({ kind: 'check', signin: signingIn(node), label: nameOf(node), on: node.checked });
    else if (node?.type === 'radio') { const group = node.closest('fieldset,[role=radiogroup]'); send({ kind: 'choose', signin: signingIn(node), label: group ? text(group.querySelector('legend')?.textContent) || text(group.getAttribute('aria-label')) : '', value: nameOf(node) }); }
    else if (node?.type === 'file') send({ kind: 'file', label: nameOf(node) });
  });
  watch('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    const node = within(event, TEXT);
    if (!node) return;
    const step = { kind: 'enter', signin: signingIn(node) };
    // In a box with many lines Enter is a new line, unless the page took it to send.
    if (node.tagName === 'INPUT') send(step);
    else setTimeout(() => { if (event.defaultPrevented) send(step); }, 0);
  });
  const CONTROL = 'a[href],button,summary,input[type=button],input[type=submit],input[type=reset],input[type=image],[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=switch],[role=checkbox],[role=radio],[role=treeitem],[role=gridcell],[role=row],[onclick]';
  watch('click', event => {
    if (within(event, TEXT) || within(event, 'select,option')) return;
    const control = within(event, CONTROL);
    // Ticking a box is told by its change, not by the click on its label.
    if (!control && within(event, 'label,input')) return;
    const node = control || start(event);
    const label = nameOf(node);
    if (!control && (!label || label.length > 80 || getComputedStyle(node).cursor !== 'pointer')) return; // a click on nothing in particular
    const role = node.getAttribute('role') || (node.tagName === 'A' ? 'link' : /^(BUTTON|INPUT|SUMMARY)$/.test(node.tagName) ? 'button' : '');
    send({ kind: 'click', signin: signingIn(node), label, role, count: event.detail, synthetic: event.detail === 0 });
  });
}
/* c8 ignore stop */

export const RECORDER_SOURCE = `(${recorder})(${BINDING});`;

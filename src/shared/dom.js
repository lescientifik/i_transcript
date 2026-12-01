/* ============================================================ *
 * DOM helpers shared by the main app and the upload app
 * ============================================================ */

export function isTypingTarget(el) {
  if (!el) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

/* Returns showToast(msg, kind) bound to `el`, hidden after `durationMs`. */
export function createToast(el, durationMs) {
  let handle = null;
  return function showToast(msg, kind = 'info') {
    el.textContent = msg;
    el.className = 'toast show ' + kind;
    clearTimeout(handle);
    handle = setTimeout(() => el.classList.remove('show'), durationMs);
  };
}

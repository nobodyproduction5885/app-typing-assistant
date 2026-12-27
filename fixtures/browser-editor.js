'use strict';
// Independent fixture sentinels, installed before extension document_idle scripts.
// Counters contain no editor values. The form is a tripwire, never a destination.
const counts = { enters: 0, submissions: 0, undoInputs: 0, keyEvents: 0 };
window.addEventListener('keydown', event => {
  counts.keyEvents++;
  if (event.key === 'Enter') counts.enters++;
}, true);
window.addEventListener('submit', event => { counts.submissions++; event.preventDefault(); }, true);
window.addEventListener('input', event => { if (event.inputType === 'historyUndo') counts.undoInputs++; }, true);
Object.defineProperty(globalThis, '__typingFixture', { value: Object.freeze({
  version: 1, documentId: crypto.randomUUID(), read: () => ({ ...counts }),
}) });

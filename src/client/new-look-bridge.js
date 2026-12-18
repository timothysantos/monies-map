// What the new look's shell (rendered by App) hands to the new look's Home
// (rendered inside the Summary route): the shell's own ways in (Ask's new
// entry card, a page by its word) and the refresh after a save. One small
// holder in the new look's chunk, set while the shell is on screen.

/**
 * @typedef {{
 *   openIPaid?: () => void,
 *   openSplit?: () => void,
 *   goToPage?: (page: string) => void,
 *   navigateTo?: (target: { pathname: string, search?: string }) => void,
 *   onEntryMutation?: (payload: { month: string, invalidateEntries?: boolean, invalidateMonth?: boolean, invalidateSummary?: boolean }) => void,
 *   onSplitMutation?: (payload: { month: string, invalidateEntries?: boolean, invalidateMonth?: boolean, invalidateSummary?: boolean }) => void
 * }} NewLookActions
 */

/** @type {NewLookActions} */
let actions = {};

/** @param {NewLookActions} next */
export function setNewLookActions(next) {
  actions = next ?? {};
}

/** @returns {NewLookActions} */
export function newLookActions() {
  return actions;
}

// The page Ask was opened over (route, month and view), for the Ask threads
// work merged after this branch to keep with a thread (owner plan,
// 2026-12-18). Recorded each time the layer opens; nothing is stored here.
/** @typedef {{ pathname: string, search: string, tabId: string, month: string, viewId: string, openedAt: string }} NewLookAskOrigin */
/** @type {NewLookAskOrigin | null} */
let askOrigin = null;
const askOriginListeners = new Set();

/** @param {NewLookAskOrigin | null} origin */
export function setNewLookAskOrigin(origin) {
  askOrigin = origin;
  for (const listener of [...askOriginListeners]) listener(origin);
}

/** @returns {NewLookAskOrigin | null} */
export function newLookAskOrigin() {
  return askOrigin;
}

/** @param {(origin: NewLookAskOrigin | null) => void} listener */
export function onNewLookAskOrigin(listener) {
  askOriginListeners.add(listener);
  return () => askOriginListeners.delete(listener);
}

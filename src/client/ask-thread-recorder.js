// The bridge between today's Ask conversation and Ask threads
// (ask-threads.js). With the new look on, a chat is kept as a thread on this
// device, tied to the page it started on; with it off nothing is recorded
// and Ask behaves as before. Ships with the Ask route only.

import { useEffect } from "react";

import { askConversationKey, getAskConversationStore } from "./ask-conversation-store";
import { getAskDockStore } from "./ask-dock-state";
import { askThreadPageFrom, askThreadsOnDevice } from "./ask-threads";
import { deviceStorage } from "./device-storage";
import { newLookAskOrigin } from "./new-look-bridge";
import { isNewLook } from "./new-look-switch";

const CHAT_INTENT = Object.freeze({ mode: "chat", from: "", savedEntryId: "", splitGroupId: "" });

export { askThreadPageFrom };

/** This device's Ask threads (ask-threads.js), made on first use. */
export function getAskThreads() {
  return askThreadsOnDevice(deviceStorage());
}

/**
 * The page a new thread is tied to. In the new look's Ask layer it is the
 * page underneath, as the shell recorded it when the layer opened
 * (newLookAskOrigin), so a thread started over Entries belongs to Entries
 * with the month and view the shell showed; elsewhere (the Ask page) it is
 * where Ask itself is.
 * @param {{ pathname: string, search?: string, month?: string, viewId?: string }} here
 */
export function askThreadPageNow(here, origin = newLookAskOrigin()) {
  return askThreadPageFrom(origin
    ? { pathname: origin.pathname, search: origin.search, month: origin.month, viewId: origin.viewId }
    : here);
}

/**
 * Records the chat as its thread whenever its messages change. The thread's
 * id rides on the conversation, so New chat (a new conversation) starts a
 * new thread on its first message.
 */
export function useAskThreadRecorder({ enabled, conversation, updateConversation, pathname, search, month, viewId }) {
  const thread = conversation.thread;
  const threadId = conversation.threadId ?? "";
  useEffect(() => {
    if (!enabled || !isNewLook()) return;
    const id = getAskThreads().record({ threadId, page: askThreadPageNow({ pathname, search, month, viewId }), items: thread });
    if (id && id !== threadId) updateConversation((current) => ({ ...current, threadId: id }));
    // The page is read when the thread starts; moving later does not move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, thread, threadId, updateConversation]);
}

/**
 * Opens a thread in Ask: it counts as opened (an archived one comes back)
 * and becomes the chat conversation. Returns the path of the page it started
 * on, for the caller to go to, or null when the thread is gone.
 * @returns {string | null}
 */
export function resumeAskThread(id, { store = getAskConversationStore(), threads = getAskThreads() } = {}) {
  const thread = threads.openThread(id);
  if (!thread) return null;
  const key = askConversationKey(CHAT_INTENT);
  // Already the chat (a thread put away and opened again): kept as it is,
  // with any reply that landed after the layer closed.
  if (store.read(key)?.threadId === thread.id) return thread.page.path;
  store.clear(key);
  store.begin(key, () => ({
    intent: { ...CHAT_INTENT },
    threadId: thread.id,
    thread: thread.items,
    card: null,
    cardSlot: thread.items.length,
    composerText: "",
    pending: null,
    scrollFromBottom: 0
  }));
  return thread.page.path;
}

/**
 * A message typed in a page's insights (the new look's temporary thread,
 * DOMAIN.md "Temporary Thread"): the chat starts afresh with one opener
 * line, "From this page's insights", and the message is asked as if typed
 * when the conversation mounts, so it goes through the normal Ask turn and
 * is recorded as a thread of the page underneath. The insights themselves
 * are not kept in the thread: a kept line would show its amounts later even
 * with money hidden. An unsaved card in the chat is put aside, as New chat
 * does. Nothing is written until the person sends: closing the temporary
 * thread never reaches here. Returns whether the message was handed over.
 * @param {{ text: string, opener: string }} message
 */
export function startAskFromInsights({ text, opener }, { store = getAskConversationStore(), dock = getAskDockStore(), now = Date.now } = {}) {
  const words = String(text ?? "").trim();
  if (!words) return false;
  const key = askConversationKey(CHAT_INTENT);
  const before = store.read(key);
  const card = before?.card;
  const unsaved = card && card.status === "draft" && (card.touched || card.origin) ? card : before?.asideCard ?? null;
  store.clear(key);
  store.begin(key, () => ({
    intent: { ...CHAT_INTENT },
    thread: [{ id: `ask-insights-${Math.max(0, Math.floor(now())).toString(36)}`, kind: "note", text: String(opener ?? "") }],
    card: null,
    cardSlot: 1,
    composerText: "",
    pending: null,
    ...(unsaved ? { asideCard: unsaved } : {}),
    scrollFromBottom: 0
  }));
  dock.askNext(words);
  return true;
}

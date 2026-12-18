// The bridge between today's Ask conversation and Ask threads
// (ask-threads.js). With the new look on, a chat is kept as a thread on this
// device, tied to the page it started on; with it off nothing is recorded
// and Ask behaves as before. Ships with the Ask route only.

import { useEffect } from "react";

import { askConversationKey, getAskConversationStore } from "./ask-conversation-store";
import { getAskThreads } from "./ask-threads";
import { newLookAskOrigin } from "./new-look-bridge";
import { isNewLook } from "./new-look-switch";

const CHAT_INTENT = Object.freeze({ mode: "chat", from: "", savedEntryId: "", splitGroupId: "" });

/**
 * The page a conversation is on, as a thread keeps it: the route (the
 * path's first part, "summary" for "/"), the month and person view, and the
 * path to open again.
 * @param {{ pathname: string, search?: string, month?: string, viewId?: string }} location
 * @returns {import("./ask-threads").AskThreadPage}
 */
export function askThreadPageFrom({ pathname, search = "", month = "", viewId = "" }) {
  const route = (pathname.split("/")[1] ?? "").toLowerCase() || "summary";
  return {
    route: /^[a-z-]{1,24}$/.test(route) ? route : "",
    month: /^\d{4}-\d{2}$/.test(month) ? month : "",
    viewId: String(viewId ?? "").slice(0, 80),
    path: `${pathname}${search}`
  };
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

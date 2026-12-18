// Ask threads (owner decision, 2026-12-18; DOMAIN.md "Ask Thread"): each
// Ask conversation is kept as a thread tied to the page it started on (route,
// month, person view), listed Today / This week / Earlier, newest first. A
// thread not opened for 7 days archives itself; archiving never deletes, and
// opening an archived thread brings it back. A thread put away when the
// person moves to another page waits as a chip on that page's ask field.
//
// Storage: this device only (localStorage through deviceStorage(), handed in
// by getAskThreads in ask-thread-recorder.js or by the new look's shell, so
// this module stays free of first-screen imports; versioned
// key, every access in try/catch), never the server and never sent anywhere
// (AGENTS.md "AI in Ask"; docs/audits/ask-threads.md). Items are kept with the
// Ask conversation store's own rules (no photo, audio, blob: or data: value,
// no status line). Over the size or count cap the oldest archived threads go
// first. When storage is blocked or full, threads live in memory for the
// page's life. Ships with the Ask route only.

import { isoDateInAppTimeZone } from "../lib/app-calendar";
import { readStoredThreadItems, storableThreadItems } from "./ask-conversation-store";

export const ASK_THREADS_STORAGE_KEY = "monies.askThreads.v1";
const VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A thread not opened for this long archives itself. */
export const ARCHIVE_AFTER_MS = 7 * DAY_MS;
const DEFAULT_MAX_THREADS = 40;
const DEFAULT_MAX_STORED_CHARS = 200_000;
const MAX_TITLE = 120;
const CHIP_WORDS = 4;
const CHIP_CHARS = 28;
const HIDDEN = "••••";
// Amounts as people type them: "$12.50", "SGD 40", "12.50", "1,200", "3k".
const NUMBER_IN_TEXT = /(?:[$€£¥]\s?|\b[A-Z]{3}\s?)?\d[\d,]*(?:\.\d+)?k?\b/gi;

/**
 * @typedef {{ route: string, month: string, viewId: string, path: string }} AskThreadPage
 * @typedef {{
 *   id: string, pageKey: string, page: AskThreadPage, title: string, hiddenTitle: string,
 *   items: any[], createdAt: number, updatedAt: number, lastOpenedAt: number,
 *   archivedAt: number | null, archivedBy: "auto" | "hand" | null, parked: boolean
 * }} AskThread
 * @typedef {"today" | "thisWeek" | "earlier"} AskThreadBucket
 */

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finite(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * The page a conversation is on, as a thread keeps it: the route (the
 * path's first part, "summary" for "/"), the month and person view, and the
 * path to open again.
 * @param {{ pathname: string, search?: string, month?: string, viewId?: string }} location
 * @returns {AskThreadPage}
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

/** The key a page's threads share: route, month and person view. */
export function askThreadPageKey(page) {
  return `${page?.route ?? ""}|${page?.month ?? ""}|${page?.viewId ?? ""}`;
}

// A page as kept, checked: the path stays inside the app (one leading slash,
// never "//" or a scheme), so opening a thread can only go to an app page.
/** @returns {AskThreadPage | null} */
export function readAskThreadPage(value) {
  if (!isObject(value)) return null;
  const route = typeof value.route === "string" && /^[a-z-]{0,24}$/.test(value.route) ? value.route : null;
  const month = typeof value.month === "string" && /^(\d{4}-\d{2})?$/.test(value.month) ? value.month : null;
  const viewId = typeof value.viewId === "string" && value.viewId.length <= 80 ? value.viewId : null;
  const path = typeof value.path === "string" && /^\/(?![/\\])[^\s]*$/.test(value.path) && value.path.length <= 500 ? value.path : null;
  if (route === null || month === null || viewId === null || path === null) return null;
  return { route, month, viewId, path };
}

function collapse(text) {
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
}

function firstQuestion(items) {
  return items.find((item) => item?.kind === "me" && collapse(item.text));
}

/** @returns {AskThread | null} */
function readThread(value) {
  if (!isObject(value) || typeof value.id !== "string" || !/^thr-[a-z0-9-]{1,40}$/.test(value.id)) return null;
  const page = readAskThreadPage(value.page);
  if (!page) return null;
  const items = readStoredThreadItems(value.items);
  const archivedAt = Number.isFinite(value.archivedAt) ? value.archivedAt : null;
  const createdAt = finite(value.createdAt);
  return {
    id: value.id,
    pageKey: askThreadPageKey(page),
    page,
    title: collapse(value.title).slice(0, MAX_TITLE),
    hiddenTitle: collapse(value.hiddenTitle).slice(0, MAX_TITLE),
    items,
    createdAt,
    updatedAt: finite(value.updatedAt, createdAt),
    lastOpenedAt: finite(value.lastOpenedAt, createdAt),
    archivedAt,
    archivedBy: archivedAt === null ? null : value.archivedBy === "hand" ? "hand" : "auto",
    parked: archivedAt === null && value.parked === true
  };
}

/** The stored threads, or [] when the text cannot be read. */
export function parseStoredThreads(text) {
  try {
    const data = JSON.parse(text);
    if (!isObject(data) || data.v !== VERSION || !Array.isArray(data.threads)) return [];
    const seen = new Set();
    return data.threads.map(readThread).filter((thread) => thread && !seen.has(thread.id) && seen.add(thread.id));
  } catch {
    return [];
  }
}

/**
 * A thread's title as shown: the first question, or with money hidden the
 * words the page showed in its place, else the question with every number
 * covered (an amount must not show while money is hidden).
 * @param {AskThread} thread
 * @param {{ moneyHidden?: boolean }} [options]
 */
export function askThreadTitle(thread, { moneyHidden = false } = {}) {
  if (!moneyHidden) return thread.title;
  return thread.hiddenTitle || thread.title.replace(NUMBER_IN_TEXT, HIDDEN);
}

/** The put-away chip's words: "↩ " and the title's first words. */
export function askThreadChipLabel(thread, options = {}) {
  const title = askThreadTitle(thread, options);
  const words = title.split(" ").slice(0, CHIP_WORDS).join(" ");
  const short = words.length > CHIP_CHARS ? words.slice(0, CHIP_CHARS - 1).trimEnd() : words;
  return `↩ ${short}${short === title ? "" : "…"}`;
}

/** How many messages a thread holds: the person's and Ask's replies. */
export function askThreadMessageCount(thread) {
  return thread.items.length;
}

/**
 * Which list a thread sits in, by its last message in the household's time
 * zone: today, the 6 days before, or earlier.
 * @returns {AskThreadBucket}
 */
export function askThreadBucket(updatedAt, now) {
  const day = Date.parse(isoDateInAppTimeZone(new Date(updatedAt)));
  const today = Date.parse(isoDateInAppTimeZone(new Date(now)));
  if (!Number.isFinite(day) || !Number.isFinite(today)) return "earlier";
  const daysAgo = Math.round((today - day) / DAY_MS);
  if (daysAgo <= 0) return "today";
  return daysAgo < 7 ? "thisWeek" : "earlier";
}

function newId(now) {
  return `thr-${Math.max(0, Math.floor(now)).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * @param {{ storage?: Storage | null, now?: () => number, maxThreads?: number, maxStoredChars?: number }} [options]
 */
export function createAskThreads({ storage = null, now = Date.now, maxThreads = DEFAULT_MAX_THREADS, maxStoredChars = DEFAULT_MAX_STORED_CHARS } = {}) {
  /** @type {AskThread[]} */
  let threads = [];
  // The last write did not reach storage (blocked or full): memory is newer
  // than what is stored, so it is not read back over.
  let unsaved = false;
  let version = 0;
  const listeners = new Set();

  function load() {
    if (unsaved) return;
    try {
      const text = storage?.getItem(ASK_THREADS_STORAGE_KEY);
      if (text === null || text === undefined) {
        threads = storage ? [] : threads;
        return;
      }
      threads = parseStoredThreads(text);
      if (!threads.length) storage?.removeItem(ASK_THREADS_STORAGE_KEY);
    } catch {
      // Blocked: what is in memory stands.
    }
  }

  function serialize(list) {
    return JSON.stringify({ v: VERSION, threads: list });
  }

  // Over the count or size cap: the oldest archived thread goes first, then
  // the oldest by last message; the thread just written stays, losing its
  // oldest messages only when it alone is over the size cap.
  function prune(keepId) {
    let text = serialize(threads);
    while (threads.length > maxThreads || text.length > maxStoredChars) {
      const archived = threads.filter((thread) => thread.archivedAt !== null && thread.id !== keepId)
        .sort((a, b) => a.archivedAt - b.archivedAt);
      const active = threads.filter((thread) => thread.archivedAt === null && thread.id !== keepId)
        .sort((a, b) => a.updatedAt - b.updatedAt);
      const drop = archived[0] ?? active[0];
      if (drop) {
        threads = threads.filter((thread) => thread.id !== drop.id);
      } else {
        const kept = threads[0];
        if (!kept || kept.items.length <= 1) break;
        threads = [{ ...kept, items: kept.items.slice(1) }];
      }
      text = serialize(threads);
    }
    return text;
  }

  function notify() {
    version += 1;
    for (const listener of [...listeners]) listener();
  }

  function persist({ keepId = "", deferNotify = false } = {}) {
    const text = prune(keepId);
    try {
      if (!storage) throw new Error("no storage");
      if (threads.length) storage.setItem(ASK_THREADS_STORAGE_KEY, text);
      else storage.removeItem(ASK_THREADS_STORAGE_KEY);
      unsaved = false;
    } catch {
      unsaved = true;
    }
    // A read (list, current thread) can archive; its readers hear of it
    // after their render, never during it.
    if (deferNotify) queueMicrotask(notify);
    else notify();
  }

  // Every thread not opened for 7 days is archived by itself (never deleted).
  function sweep() {
    const at = now();
    let changed = false;
    threads = threads.map((thread) => {
      if (thread.archivedAt !== null || at - thread.lastOpenedAt < ARCHIVE_AFTER_MS) return thread;
      changed = true;
      return { ...thread, archivedAt: at, archivedBy: "auto", parked: false };
    });
    if (changed) persist({ deferNotify: true });
  }

  function read() {
    load();
    sweep();
  }

  function change(id, updater) {
    load();
    const index = threads.findIndex((thread) => thread.id === id);
    if (index < 0) return null;
    const next = updater(threads[index]);
    threads = threads.map((thread, at) => (at === index ? next : thread));
    persist({ keepId: id });
    return next;
  }

  function newestFor(pageKey) {
    return threads
      .filter((thread) => thread.archivedAt === null && thread.pageKey === pageKey)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Changes on every write, for useSyncExternalStore. */
    getVersion: () => version,

    /**
     * Threads not archived, grouped Today / This week / Earlier, newest
     * first; groups with no thread are left out.
     * @returns {{ bucket: AskThreadBucket, threads: AskThread[] }[]}
     */
    listThreads() {
      read();
      const at = now();
      const groups = { today: [], thisWeek: [], earlier: [] };
      [...threads]
        .filter((thread) => thread.archivedAt === null)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .forEach((thread) => groups[askThreadBucket(thread.updatedAt, at)].push(thread));
      return /** @type {AskThreadBucket[]} */ (["today", "thisWeek", "earlier"])
        .filter((bucket) => groups[bucket].length)
        .map((bucket) => ({ bucket, threads: groups[bucket] }));
    },

    /** Archived threads, the most recently archived first. */
    listArchived() {
      read();
      return threads.filter((thread) => thread.archivedAt !== null).sort((a, b) => b.archivedAt - a.archivedAt);
    },

    getThread(id) {
      read();
      return threads.find((thread) => thread.id === id) ?? null;
    },

    /** Opens a thread: it counts as opened now, and an archived one comes back. */
    openThread(id) {
      return change(id, (thread) => ({ ...thread, lastOpenedAt: now(), archivedAt: null, archivedBy: null, parked: false }));
    },

    /** The page's newest thread that is not archived, or null. */
    currentThreadFor(pageKey) {
      read();
      return newestFor(pageKey);
    },

    /**
     * The person moved away from a page: its current thread is put away and
     * waits as a chip on that page's ask field. Returns the thread, or null.
     */
    parkThread(pageKey) {
      read();
      const thread = newestFor(pageKey);
      return thread ? change(thread.id, (current) => ({ ...current, parked: true })) : null;
    },

    archive(id) {
      return Boolean(change(id, (thread) => (thread.archivedAt !== null ? thread : { ...thread, archivedAt: now(), archivedBy: "hand", parked: false })));
    },

    unarchive(id) {
      return Boolean(change(id, (thread) => ({ ...thread, archivedAt: null, archivedBy: null, lastOpenedAt: now() })));
    },

    /**
     * Keeps a conversation as a thread: the thread it already is, or a new
     * one for `page` once the person has said something. Being written to
     * counts as being opened. Returns the thread's id, or "" when there is
     * nothing to keep yet.
     * @param {{ threadId?: string, page: AskThreadPage, items: any[] }} conversation
     */
    record({ threadId = "", page, items }) {
      load();
      const stored = storableThreadItems(items);
      const first = firstQuestion(stored);
      if (!first) return threadId && threads.some((thread) => thread.id === threadId) ? threadId : "";
      const at = now();
      const existing = threadId ? threads.find((thread) => thread.id === threadId) : null;
      if (existing && JSON.stringify(existing.items) === JSON.stringify(stored)) {
        // Shown again with nothing new: it counts as opened (at most once a
        // minute, so a rerender does not rewrite the store).
        if (existing.archivedAt !== null || at - existing.lastOpenedAt > 60_000) {
          change(existing.id, (thread) => ({ ...thread, lastOpenedAt: at, archivedAt: null, archivedBy: null }));
        }
        return existing.id;
      }
      if (existing) {
        // A reply that lands as the thread is put away keeps it put away:
        // only opening it again takes the chip off.
        change(existing.id, (thread) => ({ ...thread, items: stored, updatedAt: at, lastOpenedAt: at, archivedAt: null, archivedBy: null }));
        return existing.id;
      }
      const checkedPage = readAskThreadPage(page);
      if (!checkedPage) return "";
      const thread = {
        id: newId(at),
        pageKey: askThreadPageKey(checkedPage),
        page: checkedPage,
        title: collapse(first.text).slice(0, MAX_TITLE),
        hiddenTitle: collapse(first.hiddenText).slice(0, MAX_TITLE),
        items: stored,
        createdAt: at,
        updatedAt: at,
        lastOpenedAt: at,
        archivedAt: null,
        archivedBy: null,
        parked: false
      };
      threads = [...threads, thread];
      persist({ keepId: thread.id });
      return thread.id;
    }
  };
}

/** @type {ReturnType<typeof createAskThreads> | null} */
let defaultThreads = null;

/**
 * This device's Ask threads, made on first use with this device's storage
 * (deviceStorage()): one store for Ask and the new look's shell alike.
 * @param {Storage | null} storage
 */
export function askThreadsOnDevice(storage) {
  defaultThreads ??= createAskThreads({ storage });
  return defaultThreads;
}

// Ask threads (src/client/ask-threads.js; DOMAIN.md "Ask Thread"): each
// conversation kept on this device as a thread tied to the page it started
// on, grouped Today / This week / Earlier, archived by itself after 7 days
// unopened, never deleted by archiving, pruned oldest archived first, and
// still working for the session when storage is blocked.
import assert from "node:assert/strict";
import test from "node:test";

import {
  ARCHIVE_AFTER_MS,
  ASK_THREADS_STORAGE_KEY,
  askThreadBucket,
  askThreadChipLabel,
  askThreadPageKey,
  askThreadTitle,
  createAskThreads,
  parseStoredThreads,
  readAskThreadPage
} from "../src/client/ask-threads.js";
import { askThreadPageFrom, askThreadPageNow, resumeAskThread } from "../src/client/ask-thread-recorder.js";
import { createAskConversationStore } from "../src/client/ask-conversation-store.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key)
  };
}

function blockedStorage() {
  const fail = () => { throw new Error("SecurityError"); };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

function clock(start) {
  let at = start;
  return { now: () => at, advance: (ms) => { at += ms; }, set: (ms) => { at = ms; } };
}

// 18 Dec 2026, 10:00 in Singapore.
const T0 = Date.parse("2026-12-18T02:00:00Z");
const ENTRIES = { route: "entries", month: "2026-12", viewId: "person-tim", path: "/entries?month=2026-12&view=person-tim" };
const SPLITS = { route: "splits", month: "2026-12", viewId: "household", path: "/splits?month=2026-12" };

function items(question, reply = "Here it is.") {
  return [
    { id: `ask-x-${question.length}-1`, kind: "me", text: question },
    { id: `ask-x-${question.length}-2`, kind: "note", text: reply },
    { id: "ask-x-status", kind: "status", text: "Reading…" },
    { id: "ask-x-photo", kind: "photo", url: "blob:https://app/1" }
  ];
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a conversation becomes a thread for the page it started on, once the person has said something", () => {
  const storage = memoryStorage();
  const time = clock(T0);
  const threads = createAskThreads({ storage, now: time.now });

  assert.equal(threads.record({ page: ENTRIES, items: [{ id: "n1", kind: "note", text: "Hello" }] }), "", "no thread before a message");
  const id = threads.record({ page: ENTRIES, items: items("grab rides in december?") });
  assert.match(id, /^thr-/);

  const thread = threads.getThread(id);
  assert.equal(thread.title, "grab rides in december?");
  assert.deepEqual(thread.page, ENTRIES);
  assert.equal(thread.pageKey, "entries|2026-12|person-tim");
  // Status lines and photos never kept.
  assert.deepEqual(thread.items.map((item) => item.kind), ["me", "note"]);
  assert.ok(!storage.values.get(ASK_THREADS_STORAGE_KEY).includes("blob:"));
  assert.equal(threads.currentThreadFor(askThreadPageKey(ENTRIES)).id, id);
  assert.equal(threads.currentThreadFor(askThreadPageKey(SPLITS)), null, "another page has no thread");

  // Moving later does not move the thread; a new message updates it.
  time.advance(60_000);
  assert.equal(threads.record({ threadId: id, page: SPLITS, items: [...items("grab rides in december?"), { id: "m2", kind: "me", text: "and taxis" }] }), id);
  assert.equal(threads.getThread(id).page.route, "entries");
  assert.equal(threads.getThread(id).items.length, 3);
  assert.equal(threads.getThread(id).updatedAt, T0 + 60_000);
});

test("threads list Today / This week / Earlier by their last message, newest first", () => {
  const time = clock(T0 - 9 * 24 * 3600_000);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now });
  const old = threads.record({ page: ENTRIES, items: items("nine days ago") });
  time.set(T0 - 3 * 24 * 3600_000);
  const week = threads.record({ page: SPLITS, items: items("three days ago") });
  time.set(T0 - 3600_000);
  const today1 = threads.record({ page: ENTRIES, items: items("this morning") });
  time.set(T0);
  const today2 = threads.record({ page: SPLITS, items: items("just now") });
  // The old one was opened yesterday, so it is not archived but sits in Earlier.
  time.set(T0 - 24 * 3600_000);
  threads.openThread(old);
  time.set(T0);

  const groups = threads.listThreads();
  assert.deepEqual(groups.map((group) => group.bucket), ["today", "thisWeek", "earlier"]);
  assert.deepEqual(groups[0].threads.map((thread) => thread.id), [today2, today1]);
  assert.deepEqual(groups[1].threads.map((thread) => thread.id), [week]);
  assert.deepEqual(groups[2].threads.map((thread) => thread.id), [old]);
});

test("the day buckets use Singapore's calendar day, not UTC", () => {
  // 00:30 on 18 Dec in Singapore is still 17 Dec in UTC.
  const now = Date.parse("2026-12-17T16:30:00Z");
  assert.equal(askThreadBucket(Date.parse("2026-12-17T16:05:00Z"), now), "today");
  assert.equal(askThreadBucket(Date.parse("2026-12-17T15:55:00Z"), now), "thisWeek", "23:55 on the 17th in Singapore is yesterday");
  assert.equal(askThreadBucket(Date.parse("2026-12-11T17:00:00Z"), now), "thisWeek", "6 days ago");
  assert.equal(askThreadBucket(Date.parse("2026-12-10T17:00:00Z"), now), "earlier", "7 days ago");
});

test("a thread not opened for 7 days archives itself, not a moment before", () => {
  const storage = memoryStorage();
  const time = clock(T0);
  const threads = createAskThreads({ storage, now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("bills this month") });

  time.set(T0 + ARCHIVE_AFTER_MS - 1);
  assert.equal(threads.getThread(id).archivedAt, null, "one millisecond short of 7 days");
  assert.equal(threads.listThreads().length, 1);

  time.set(T0 + ARCHIVE_AFTER_MS);
  assert.equal(threads.listThreads().length, 0, "gone from the list at 7 days");
  const [archived] = threads.listArchived();
  assert.equal(archived.id, id);
  assert.equal(archived.archivedBy, "auto");
  assert.equal(threads.currentThreadFor(askThreadPageKey(ENTRIES)), null, "an archived thread is no page's current thread");
  // Written down: another tab reads it archived too.
  assert.equal(parseStoredThreads(storage.values.get(ASK_THREADS_STORAGE_KEY))[0].archivedAt, T0 + ARCHIVE_AFTER_MS);
});

test("a new message counts as opening: a thread in use never archives", () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("bills") });
  time.advance(ARCHIVE_AFTER_MS - 1000);
  threads.record({ threadId: id, page: ENTRIES, items: [...items("bills"), { id: "m2", kind: "me", text: "and water" }] });
  time.advance(ARCHIVE_AFTER_MS - 1000);
  assert.equal(threads.getThread(id).archivedAt, null);
});

test("archiving never deletes: by hand or by itself, the messages stay and Unarchive brings them back", () => {
  const storage = memoryStorage();
  const time = clock(T0);
  const threads = createAskThreads({ storage, now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("grab rides") });
  const before = threads.getThread(id).items;

  assert.equal(threads.archive(id), true);
  const archived = threads.getThread(id);
  assert.equal(archived.archivedBy, "hand");
  assert.deepEqual(archived.items, before);
  assert.equal(threads.listThreads().length, 0);
  assert.equal(threads.listArchived().length, 1);
  // A fresh read of the device's store still has it, whole.
  const reread = createAskThreads({ storage, now: time.now });
  assert.deepEqual(reread.getThread(id).items, before);

  assert.equal(threads.unarchive(id), true);
  assert.equal(threads.getThread(id).archivedAt, null);
  assert.deepEqual(threads.getThread(id).items, before);
  assert.equal(threads.archive("thr-missing-1"), false, "an unknown thread is refused");
});

test("opening an archived thread brings it back and counts as opened now", () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("bills") });
  time.advance(ARCHIVE_AFTER_MS + 5);
  assert.equal(threads.listArchived().length, 1);

  const opened = threads.openThread(id);
  assert.equal(opened.archivedAt, null);
  assert.equal(opened.lastOpenedAt, T0 + ARCHIVE_AFTER_MS + 5);
  assert.equal(threads.listArchived().length, 0);
  assert.equal(threads.listThreads()[0].threads[0].id, id);
  // Then another 7 days unopened archives it again.
  time.advance(ARCHIVE_AFTER_MS);
  assert.equal(threads.listArchived().length, 1);
  assert.equal(threads.openThread("thr-missing-1"), null);
});

test("a thread put away waits as a chip with its first words, and opening it clears that", () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("how much did we spend on grab rides in december") });
  assert.equal(threads.parkThread(askThreadPageKey(SPLITS)), null, "a page with no thread has no chip");

  const parked = threads.parkThread(askThreadPageKey(ENTRIES));
  assert.equal(parked.id, id);
  assert.equal(threads.currentThreadFor(askThreadPageKey(ENTRIES)).parked, true);
  assert.equal(askThreadChipLabel(parked), "↩ how much did we…");
  assert.equal(askThreadChipLabel({ ...parked, title: "bills" }), "↩ bills");
  // The reply that lands as the person swipes away keeps the thread put away.
  threads.record({ threadId: id, page: ENTRIES, items: [...items("how much did we spend on grab rides in december"), { id: "late", kind: "note", text: "S$84." }] });
  assert.equal(threads.currentThreadFor(askThreadPageKey(ENTRIES)).parked, true);
  assert.equal(threads.openThread(id).parked, false);
});

test("with money hidden, titles and chips show no amount", () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("Koufu lunch $12.50 and SGD 1,200 rent 3k") });
  const thread = threads.getThread(id);
  assert.equal(askThreadTitle(thread), "Koufu lunch $12.50 and SGD 1,200 rent 3k");
  const hidden = askThreadTitle(thread, { moneyHidden: true });
  assert.equal(hidden, "Koufu lunch •••• and •••• rent ••••");
  assert.doesNotMatch(hidden, /\d/);
  assert.doesNotMatch(askThreadChipLabel({ ...thread, title: "12.50 at koufu today" }, { moneyHidden: true }), /\d/);

  // A question the page showed in other words while money was hidden keeps them.
  const insight = threads.record({ page: SPLITS, items: [{ id: "q", kind: "me", text: "Why is food up $240?", hiddenText: "Why is food up?" }] });
  assert.equal(askThreadTitle(threads.getThread(insight), { moneyHidden: true }), "Why is food up?");
});

test("over the cap, the oldest archived threads go first, then the oldest by last message", () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now, maxThreads: 3 });
  const a = threads.record({ page: ENTRIES, items: items("first") });
  time.advance(1000);
  const b = threads.record({ page: ENTRIES, items: items("second") });
  time.advance(1000);
  const c = threads.record({ page: ENTRIES, items: items("third") });
  // The newest archived and the oldest archived; the active `a` is older than both.
  time.advance(1000);
  threads.archive(c);
  time.advance(1000);
  threads.archive(b);

  time.advance(1000);
  const d = threads.record({ page: ENTRIES, items: items("fourth") });
  assert.deepEqual(new Set([a, b, d]), new Set([...threads.listThreads().flatMap((group) => group.threads), ...threads.listArchived()].map((thread) => thread.id)), "the oldest archived (c) went, not the older active a");

  time.advance(1000);
  const e = threads.record({ page: ENTRIES, items: items("fifth") });
  const left = [...threads.listThreads().flatMap((group) => group.threads), ...threads.listArchived()].map((thread) => thread.id);
  assert.deepEqual(new Set(left), new Set([a, d, e]), "then the last archived (b)");

  time.advance(1000);
  const f = threads.record({ page: ENTRIES, items: items("sixth") });
  const after = threads.listThreads().flatMap((group) => group.threads).map((thread) => thread.id);
  assert.deepEqual(new Set(after), new Set([d, e, f]), "with none archived, the oldest by last message");
});

test("over the size cap, a thread alone keeps its newest messages", () => {
  const storage = memoryStorage();
  const threads = createAskThreads({ storage, now: () => T0, maxStoredChars: 1500 });
  const long = Array.from({ length: 40 }, (_, index) => ({ id: `m${index}`, kind: index % 2 ? "note" : "me", text: `message number ${index} with some words` }));
  const id = threads.record({ page: ENTRIES, items: long });
  const kept = threads.getThread(id);
  assert.ok(storage.values.get(ASK_THREADS_STORAGE_KEY).length <= 1500);
  assert.ok(kept.items.length < 40 && kept.items.length > 0);
  assert.equal(kept.items.at(-1).id, "m39", "the newest message stays");
});

test("with storage blocked, threads still work for the session", () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: blockedStorage(), now: time.now });
  const id = threads.record({ page: ENTRIES, items: items("bills") });
  assert.match(id, /^thr-/);
  assert.equal(threads.listThreads()[0].threads[0].id, id);
  assert.equal(threads.archive(id), true);
  assert.equal(threads.listArchived()[0].id, id);
  assert.equal(threads.openThread(id).archivedAt, null);

  // No storage at all: the same.
  const none = createAskThreads({ storage: null, now: time.now });
  const other = none.record({ page: SPLITS, items: items("splits") });
  assert.equal(none.currentThreadFor(askThreadPageKey(SPLITS)).id, other);
});

test("a full store keeps the newer threads in memory instead of reading the old ones back", () => {
  const storage = memoryStorage();
  const threads = createAskThreads({ storage, now: () => T0 });
  const first = threads.record({ page: ENTRIES, items: items("first") });
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  const second = threads.record({ page: SPLITS, items: items("second") });
  const ids = threads.listThreads().flatMap((group) => group.threads).map((thread) => thread.id);
  assert.deepEqual(new Set(ids), new Set([first, second]));
});

test("what cannot be read is dropped: another version, a bad page, a path outside the app", () => {
  assert.deepEqual(parseStoredThreads("not json"), []);
  assert.deepEqual(parseStoredThreads(JSON.stringify({ v: 2, threads: [] })), []);
  const good = { id: "thr-a-1", page: ENTRIES, title: "ok", items: [{ id: "m", kind: "me", text: "ok" }], createdAt: T0, updatedAt: T0, lastOpenedAt: T0, archivedAt: null };
  const text = JSON.stringify({
    v: 1,
    threads: [
      good,
      { ...good, id: "thr-b-1", page: { ...ENTRIES, path: "//evil.example/x" } },
      { ...good, id: "thr-c-1", page: { ...ENTRIES, path: "https://evil.example" } },
      { ...good, id: "bad id" },
      { ...good, id: "thr-d-1", items: [{ id: "p", kind: "photo", url: "blob:x" }, { id: "m", kind: "me", text: "kept" }] },
      good
    ]
  });
  const read = parseStoredThreads(text);
  assert.deepEqual(read.map((thread) => thread.id), ["thr-a-1", "thr-d-1"]);
  assert.deepEqual(read[1].items.map((item) => item.kind), ["me"]);

  const storage = memoryStorage({ [ASK_THREADS_STORAGE_KEY]: "{broken" });
  const threads = createAskThreads({ storage, now: () => T0 });
  assert.deepEqual(threads.listThreads(), []);
  assert.equal(storage.values.has(ASK_THREADS_STORAGE_KEY), false, "unreadable data is cleared");

  assert.equal(readAskThreadPage({ ...ENTRIES, path: "/\\evil" }), null);
  assert.equal(readAskThreadPage({ ...ENTRIES, month: "December" }), null);
});

test("the page a conversation is on comes from the URL, month and view", () => {
  assert.deepEqual(askThreadPageFrom({ pathname: "/entries", search: "?month=2026-12", month: "2026-12", viewId: "person-tim" }), {
    route: "entries", month: "2026-12", viewId: "person-tim", path: "/entries?month=2026-12"
  });
  assert.equal(askThreadPageFrom({ pathname: "/", month: "2026-12", viewId: "household" }).route, "summary");
  assert.equal(askThreadPageFrom({ pathname: "/entries", month: "not a month", viewId: "x" }).month, "");
});

test("in the new look's Ask layer a thread belongs to the page underneath, not to Ask", () => {
  const here = { pathname: "/entries", search: "?month=2026-05", month: "2026-12", viewId: "household" };
  const origin = { pathname: "/splits", search: "?view=person-tim", tabId: "splits", month: "2026-05", viewId: "person-tim", openedAt: "2026-12-18T00:00:00.000Z" };
  assert.deepEqual(askThreadPageNow(here, origin), {
    route: "splits", month: "2026-05", viewId: "person-tim", path: "/splits?view=person-tim"
  });
  // With no layer open (the Ask page, or the new look off) Ask's own place is kept.
  assert.deepEqual(askThreadPageNow({ pathname: "/ask", search: "?month=2026-05", month: "2026-05", viewId: "household" }, null), {
    route: "ask", month: "2026-05", viewId: "household", path: "/ask?month=2026-05"
  });
});

test("an auto-archive found while listing tells listeners after the read, not during it", async () => {
  const time = clock(T0);
  const threads = createAskThreads({ storage: memoryStorage(), now: time.now });
  threads.record({ page: ENTRIES, items: items("bills") });
  let heard = 0;
  threads.subscribe(() => { heard += 1; });
  time.advance(ARCHIVE_AFTER_MS);
  threads.listThreads();
  assert.equal(heard, 0);
  await flush();
  assert.equal(heard, 1);
});

test("opening a thread makes it the chat; one that already is the chat keeps a reply that came after", () => {
  const threads = createAskThreads({ storage: memoryStorage(), now: clock(T0).now });
  const store = createAskConversationStore();
  const bills = threads.record({ page: ENTRIES, items: items("bills") });
  const food = threads.record({ page: SPLITS, items: items("food") });
  const key = "chat|||";

  assert.equal(resumeAskThread(bills, { store, threads }), ENTRIES.path);
  assert.equal(store.read(key).threadId, bills);
  assert.deepEqual(store.read(key).thread.map((item) => item.text), ["bills", "Here it is."]);

  // A reply lands in the conversation after the layer closed; opening the same thread keeps it.
  store.update(key, (current) => ({ ...current, thread: [...current.thread, { id: "late", kind: "note", text: "A late reply." }] }));
  assert.equal(resumeAskThread(bills, { store, threads }), ENTRIES.path);
  assert.equal(store.read(key).thread.at(-1).text, "A late reply.");

  // Another thread replaces the chat with its own messages.
  assert.equal(resumeAskThread(food, { store, threads }), SPLITS.path);
  assert.equal(store.read(key).threadId, food);
  assert.deepEqual(store.read(key).thread.map((item) => item.text), ["food", "Here it is."]);
  assert.equal(resumeAskThread("thr-gone", { store, threads }), null, "a thread that is gone opens nothing");
});

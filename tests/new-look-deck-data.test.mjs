import assert from "node:assert/strict";
import test from "node:test";

import { householdEntriesPageKey, loadDeckSources, readClearPairRows, readWaitingFiles, runCardYes } from "../src/client/new-look-deck-data.js";
import { queryKeys } from "../src/client/query-keys.js";

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (path, init = {}) => {
    calls.push({ path, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    const answer = routes(path, init);
    if (answer instanceof Error) throw answer;
    const { status = 200, body } = answer ?? { status: 404, body: {} };
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}

const otherEntry = { id: "e1", date: "2026-12-16", description: "Cold Storage", categoryName: "Other", entryType: "expense", amountMinor: 4_210, ownerName: "Serene", ownershipType: "direct", accountName: "UOB One" };

test("the cards read the household's data, whoever is looking", async () => {
  const { fetchImpl, calls } = fakeFetch((path) => {
    if (path.startsWith("/api/entries-page")) return { body: { monthPage: { entries: [otherEntry] } } };
    if (path === "/api/ledger-checkup/clear-pairs") return { body: { ok: true, rows: [{ fromEntryId: "a", toEntryId: "b", date: "2026-12-01", amountMinor: 100 }], pairs: [] } };
    if (path === "/api/splits/usually-shared") return { body: { ok: true, groups: [{ key: "g", entries: [] }] } };
    if (path.startsWith("/api/reminders")) return { body: { today: "2026-12-18", reminders: [{ kind: "waiting_files", count: 2, newestDate: "2026-12-18" }] } };
    if (path === "/api/entries/category-guess") return { body: { ok: true, guess: { categoryName: "Groceries" } } };
    return null;
  });
  const sources = await loadDeckSources({ month: "2026-12", fetchImpl });
  assert.ok(calls.some((call) => call.path === "/api/entries-page?view=household&month=2026-12"));
  assert.ok(calls.some((call) => call.path === "/api/reminders?view=household"));
  assert.deepEqual(sources.otherEntries.map((item) => [item.entry.id, item.guess]), [["e1", "Groceries"]]);
  assert.equal(sources.clearPairs[0].currency, "SGD");
  assert.equal(sources.sharedGroups.length, 1);
  assert.deepEqual(sources.waitingFiles, { count: 2, newestDate: "2026-12-18" });
  assert.ok(calls.every((call) => !/view=person/.test(call.path)), "never one person's view");
});

test("a source that fails leaves the others' cards", async () => {
  const { fetchImpl } = fakeFetch((path) => {
    if (path.startsWith("/api/entries-page")) return { status: 500, body: {} };
    if (path === "/api/ledger-checkup/clear-pairs") return new Error("offline");
    if (path === "/api/splits/usually-shared") return { body: { ok: true, groups: [{ key: "g", entries: [] }] } };
    if (path.startsWith("/api/reminders")) return { body: { reminders: [] } };
    return null;
  });
  const sources = await loadDeckSources({ month: "2026-12", fetchImpl });
  assert.deepEqual(sources.otherEntries, []);
  assert.deepEqual(sources.clearPairs, []);
  assert.equal(sources.sharedGroups.length, 1);
  assert.equal(sources.waitingFiles, null);
});

test("the readers keep only what they understand", () => {
  assert.deepEqual(readClearPairRows({ ok: false, rows: [{}] }), []);
  assert.deepEqual(readClearPairRows({ ok: true, rows: [{ fromEntryId: "a", toEntryId: "b", date: "2026-12-01", amountMinor: "100" }] }), [], "a text amount is not a row");
  assert.equal(readWaitingFiles({ reminders: [{ kind: "waiting_files", count: 0 }] }), null);
  assert.equal(readWaitingFiles(null), null);
});

test("yes on an Other card files it through the category command, and Undo puts Other back", async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: { ok: true } }));
  const { undo, done } = await runCardYes({ kind: "category", entryId: "e1", categoryName: "Groceries", month: "2026-12" }, { fetchImpl });
  assert.equal(done, 1);
  assert.deepEqual(calls[0], {
    path: "/api/entries/update-category",
    method: "POST",
    body: { changes: [{ entryId: "e1", fromCategoryName: "Other", categoryName: "Groceries" }], confirmedCount: 1, learn: true }
  }, "only from Other: a category set since is refused, never overwritten; the choice is learned");
  await undo.run();
  assert.deepEqual(calls[1].body, { changes: [{ entryId: "e1", fromCategoryName: "Groceries", categoryName: "Other" }], confirmedCount: 1, undo: true }, "Undo puts back Other, which the yes replaced, and counts against the habit");
});

test("yes on a group of Other files each by its guess in one request, and one Undo puts them all back", async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ body: { ok: true } }));
  const changes = [{ entryId: "a", categoryName: "Food" }, { entryId: "b", categoryName: "Groceries" }];
  const { undo, done } = await runCardYes({ kind: "category", changes, month: "2026-12" }, { fetchImpl });
  assert.equal(done, 2);
  assert.equal(calls.length, 1, "one all-or-nothing request");
  assert.deepEqual(calls[0].body, {
    changes: [{ entryId: "a", fromCategoryName: "Other", categoryName: "Food" }, { entryId: "b", fromCategoryName: "Other", categoryName: "Groceries" }],
    confirmedCount: 2
  });
  await undo.run();
  assert.deepEqual(calls[1].body.changes, [{ entryId: "a", fromCategoryName: "Food", categoryName: "Other" }, { entryId: "b", fromCategoryName: "Groceries", categoryName: "Other" }]);
});

test("yes on a usually shared card adds it with the usual split, and Undo takes it back off", async () => {
  const { fetchImpl, calls } = fakeFetch((path) => (path.endsWith("add-usual") ? { body: { ok: true, undoSplitExpenseIds: ["sx1"] } } : { body: { ok: true } }));
  const { undo } = await runCardYes({ kind: "split", entryId: "s1", splitGroupId: "split-group-none", payerShareBasisPoints: 5000 }, { fetchImpl });
  assert.deepEqual(calls[0].body, { groups: [{ splitGroupId: "split-group-none", payerShareBasisPoints: 5000, entryIds: ["s1"] }], confirmedCount: 1 });
  await undo.run();
  assert.deepEqual(calls[1], { path: "/api/splits/expenses/remove-added", method: "POST", body: { splitExpenseIds: ["sx1"] } });
});

test("yes on a transfer links the one pair; a refused or skipped link is an error, not a success", async () => {
  const linked = fakeFetch(() => ({ body: { ok: true, linked: [{}], skipped: [] } }));
  assert.deepEqual(await runCardYes({ kind: "link", fromEntryId: "a", toEntryId: "b" }, { fetchImpl: linked.fetchImpl }), { done: 1, skipped: 0, undo: null }, "no unlink command here: no Undo");
  assert.deepEqual(linked.calls[0].body, { pairs: [{ fromEntryId: "a", toEntryId: "b" }] });
  const skipped = fakeFetch(() => ({ body: { ok: true, linked: [], skipped: [{}] } }));
  await assert.rejects(runCardYes({ kind: "link", fromEntryId: "a", toEntryId: "b" }, { fetchImpl: skipped.fetchImpl }));
  const refused = fakeFetch(() => ({ status: 400, body: { ok: false, error: "No." } }));
  await assert.rejects(runCardYes({ kind: "category", entryId: "e1", categoryName: "Food" }, { fetchImpl: refused.fetchImpl }), /No\./);
  await assert.rejects(runCardYes({ kind: "delete" }, { fetchImpl: refused.fetchImpl }), /Unknown card action/);
});

test("yes on a group of usually shared adds them all in one request with one Undo; two pairs link together", async () => {
  const shared = fakeFetch((path) => (path.endsWith("add-usual") ? { body: { ok: true, undoSplitExpenseIds: ["x1", "x2"] } } : { body: { ok: true } }));
  const items = [{ entryId: "s1", splitGroupId: "g", payerShareBasisPoints: 5000 }, { entryId: "s2", splitGroupId: "g", payerShareBasisPoints: 5000 }];
  const { undo, done } = await runCardYes({ kind: "split", items }, { fetchImpl: shared.fetchImpl });
  assert.equal(done, 2);
  assert.equal(shared.calls[0].body.confirmedCount, 2);
  assert.deepEqual(shared.calls[0].body.groups.map((group) => group.entryIds[0]), ["s1", "s2"]);
  await undo.run();
  assert.deepEqual(shared.calls[1].body, { splitExpenseIds: ["x1", "x2"] });
  const pairs = fakeFetch(() => ({ body: { ok: true, linked: [{}], skipped: [{}] } }));
  const result = await runCardYes({ kind: "link", pairs: [{ fromEntryId: "a", toEntryId: "b" }, { fromEntryId: "c", toEntryId: "d" }] }, { fetchImpl: pairs.fetchImpl });
  assert.equal(result.done, 1, "one changed since and was left");
  assert.equal(result.skipped, 1, "and it is counted, so the line can say so");
  assert.equal(pairs.calls[0].body.pairs.length, 2);
});

test("Home reads the household's Entries page under Entries' own cache key", () => {
  assert.deepEqual(householdEntriesPageKey("2026-12"), queryKeys.entriesPage(new URLSearchParams({ view: "household", month: "2026-12" })));
});

test("the best guess is asked once per shop, for at most eight entries, through the injected Entries read", async () => {
  const entries = Array.from({ length: 11 }, (_, index) => ({ ...otherEntry, id: `e${index}`, date: `2026-12-${String(10 + index).padStart(2, "0")}`, description: index % 2 ? "FairPrice" : "Cold Storage" }));
  const guessed = [];
  const pages = [];
  const { fetchImpl, calls } = fakeFetch(() => ({ body: { ok: true, rows: [], groups: [], reminders: [] } }));
  const sources = await loadDeckSources({
    month: "2026-12",
    fetchImpl,
    readEntriesPage: async ({ month }) => { pages.push(month); return { monthPage: { entries } }; },
    guess: async (shop) => { guessed.push(shop); return "Groceries"; }
  });
  assert.deepEqual(pages, ["2026-12"]);
  assert.ok(calls.every((call) => !call.path.startsWith("/api/entries-page")), "no second copy of the Entries page");
  assert.equal(sources.otherEntries.length, 8);
  assert.deepEqual(guessed.sort(), ["Cold Storage", "FairPrice"], "two shops, two reads, not eight");
  assert.ok(sources.otherEntries.every((item) => item.guess === "Groceries"));
});

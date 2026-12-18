// The new look's cards: their reads and their "yes" (design.md "New look",
// "Cards waiting"). Only existing endpoints, read for the household (either
// person decides any card), and only while the new look's Home is on screen
// and the page is usable:
//
//   GET  /api/entries-page?view=household&month=…   entries left in Other
//   GET  /api/ledger-checkup/clear-pairs            clear transfer pairs
//   GET  /api/splits/usually-shared                 usually shared entries
//   GET  /api/reminders?view=household              waiting bank files (To do)
//   POST /api/entries/category-guess                the best guess, for the newest five in Other
//
// The four reads go together; the guesses follow (two steps). Every write
// is an existing command with its own Undo where the command has one:
//
//   category  POST /api/entries/update-category, Undo puts Other back
//   split     POST /api/splits/expenses/add-usual, Undo POST …/remove-added
//   link      POST /api/ledger-checkup/clear-pairs (no unlink command: no Undo)
// The answers are read here with small readers of their own rather than the
// pages' API modules: those are shared with the first screen's chunks, and a
// module this lazy chunk shares with them is split into a first-screen file
// of its own (scripts/check-initial-bundle.mjs).
import { DECK_GUESS_MAX, OTHER_CATEGORY, entriesLeftInOther } from "./new-look-deck-model";

const JSON_HEADERS = { "Content-Type": "application/json" };

// The clear pairs preview's rows (check-api.js readClearPairsPreview's shape).
export function readClearPairRows(body) {
  if (!body || body.ok !== true || !Array.isArray(body.rows)) return [];
  return body.rows
    .filter((row) => row && typeof row.fromEntryId === "string" && typeof row.toEntryId === "string" && typeof row.date === "string" && Number.isFinite(row.amountMinor))
    .map((row) => ({
      fromEntryId: row.fromEntryId,
      toEntryId: row.toEntryId,
      date: row.date,
      amountMinor: row.amountMinor,
      currency: typeof row.currency === "string" ? row.currency : "SGD",
      fromAccountName: typeof row.fromAccountName === "string" ? row.fromAccountName : "",
      toAccountName: typeof row.toAccountName === "string" ? row.toAccountName : ""
    }));
}

// The waiting files reminder in GET /api/reminders (reminders-api.js).
export function readWaitingFiles(body) {
  const files = Array.isArray(body?.reminders) ? body.reminders.find((item) => item?.kind === "waiting_files") : null;
  const count = Number(files?.count);
  return files && Number.isFinite(count) && count > 0 ? { count: Math.trunc(count), newestDate: String(files.newestDate ?? "") } : null;
}

// The best guess for a description (POST /api/entries/category-guess, as
// category-guess-api.js asks it): read only, and any failure is no guess.
export async function requestCategoryGuess(description, { signal = undefined, fetchImpl = fetch } = {}) {
  const text = String(description ?? "").trim();
  if (!text || text.length > 240) return null;
  try {
    const response = await fetchImpl("/api/entries/category-guess", { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ description: text }), signal });
    if (!response.ok) return null;
    const body = await response.json();
    const name = body?.ok === true ? body.guess?.categoryName : null;
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}

export function deckQueryKey(month) {
  return ["new-look-deck", month || ""];
}

async function readJson(fetchImpl, path, signal) {
  const response = await fetchImpl(path, { cache: "no-store", signal, headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`${path} failed (${response.status}).`);
  }
  return response.json();
}

// One source failing leaves the others' cards: a source is optional.
async function optional(read) {
  try {
    return await read();
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    return null;
  }
}

/**
 * The Entries page's own cache key for the household's month (query-keys.js
 * queryKeys.entriesPage, its params sorted), written out so this lazy chunk
 * imports no first-screen module; tests/new-look-deck-data.test.mjs holds
 * the two equal. Reading through it joins Entries: one copy, not two.
 */
export function householdEntriesPageKey(month) {
  return ["entries-page", { month, view: "household" }];
}

export function entriesPagePath(month) {
  return `/api/entries-page?${new URLSearchParams({ view: "household", month })}`;
}

/**
 * The deck's sources for a month, as buildDeck reads them. `readEntriesPage`
 * reads the household's Entries page (through the Entries cache in the app);
 * the best guess is asked once per distinct shop, for at most
 * DECK_GUESS_MAX entries.
 * @param {{ month: string, signal?: AbortSignal, fetchImpl?: typeof fetch, guess?: typeof requestCategoryGuess, readEntriesPage?: (input: { month: string, signal?: AbortSignal }) => Promise<any> }} options
 */
export async function loadDeckSources({ month, signal = undefined, fetchImpl = fetch, guess = requestCategoryGuess, readEntriesPage = undefined }) {
  const [entriesPage, pairs, shared, reminders] = await Promise.all([
    optional(() => (readEntriesPage ? readEntriesPage({ month, signal }) : readJson(fetchImpl, entriesPagePath(month), signal))),
    optional(async () => readClearPairRows(await readJson(fetchImpl, "/api/ledger-checkup/clear-pairs", signal))),
    optional(() => readJson(fetchImpl, "/api/splits/usually-shared", signal)),
    optional(async () => readWaitingFiles(await readJson(fetchImpl, "/api/reminders?view=household", signal)))
  ]);
  const others = entriesLeftInOther(entriesPage?.monthPage?.entries, DECK_GUESS_MAX);
  const shops = [...new Set(others.map((entry) => String(entry.description ?? "").trim()))];
  const answers = await Promise.all(shops.map((shop) => guess(shop, { signal, fetchImpl })));
  const byShop = new Map(shops.map((shop, index) => [shop, answers[index]]));
  const guesses = others.map((entry) => byShop.get(String(entry.description ?? "").trim()) ?? null);
  return {
    otherEntries: others.map((entry, index) => ({ entry, guess: guesses[index] })),
    clearPairs: pairs ?? [],
    sharedGroups: Array.isArray(shared?.groups) ? shared.groups : [],
    waitingFiles: reminders ?? null
  };
}

async function postJson(fetchImpl, path, body) {
  const response = await fetchImpl(path, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.ok !== true) {
    throw new Error(data?.error || "That could not be saved.");
  }
  return data;
}

/**
 * Runs a card's yes through its existing command: one decision, or a group
 * of like ones in the same one all-or-nothing request. Resolves with the
 * Undo to offer (null when the command has none) and how many were done.
 * @returns {Promise<{ undo: null | { run: () => Promise<void> }, done: number, skipped: number }>}
 */
export async function runCardYes(yes, { fetchImpl = fetch } = {}) {
  if (yes.kind === "category") {
    const changes = yes.changes ?? [{ entryId: yes.entryId, categoryName: yes.categoryName }];
    const single = !yes.changes;
    // Always Ask's change form with "from Other": an entry that someone
    // filed since (the other person, or "other" here) is refused, never
    // overwritten. One entry is the person's own choice, so it is learned
    // as a habit, as Ask's change card does; a group is not.
    await postJson(fetchImpl, "/api/entries/update-category", {
      changes: changes.map((change) => ({ entryId: change.entryId, fromCategoryName: OTHER_CATEGORY, categoryName: change.categoryName })),
      confirmedCount: changes.length,
      ...(single ? { learn: true } : {})
    });
    return {
      done: changes.length,
      skipped: 0,
      undo: {
        run: async () => {
          // Back to Other, which is what the yes replaced; refused for an
          // entry changed since. Undoing a learned choice counts against
          // the habit (`undo`), so yes-then-Undo never builds one.
          await postJson(fetchImpl, "/api/entries/update-category", {
            changes: changes.map((change) => ({ entryId: change.entryId, fromCategoryName: change.categoryName, categoryName: OTHER_CATEGORY })),
            confirmedCount: changes.length,
            ...(single ? { undo: true } : {})
          });
        }
      }
    };
  }
  if (yes.kind === "split") {
    const items = yes.items ?? [{ entryId: yes.entryId, splitGroupId: yes.splitGroupId, payerShareBasisPoints: yes.payerShareBasisPoints }];
    const result = await postJson(fetchImpl, "/api/splits/expenses/add-usual", {
      groups: items.map((item) => ({ splitGroupId: item.splitGroupId, payerShareBasisPoints: item.payerShareBasisPoints, entryIds: [item.entryId] })),
      confirmedCount: items.length
    });
    const ids = Array.isArray(result.undoSplitExpenseIds) ? result.undoSplitExpenseIds : [];
    return {
      done: ids.length || items.length,
      skipped: 0,
      undo: ids.length ? { run: async () => { await postJson(fetchImpl, "/api/splits/expenses/remove-added", { splitExpenseIds: ids }); } } : null
    };
  }
  if (yes.kind === "link") {
    const pairs = yes.pairs ?? [{ fromEntryId: yes.fromEntryId, toEntryId: yes.toEntryId }];
    const result = await postJson(fetchImpl, "/api/ledger-checkup/clear-pairs", { pairs });
    if (!Array.isArray(result.linked) || !result.linked.length) {
      throw new Error("Those changed since, so they were left as they were.");
    }
    // Pairs that changed since are left as they were and counted.
    return { done: result.linked.length, skipped: Array.isArray(result.skipped) ? result.skipped.length : 0, undo: null };
  }
  throw new Error(`Unknown card action ${yes.kind}.`);
}

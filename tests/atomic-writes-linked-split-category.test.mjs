// An entry's new category carries over to its linked split expense while the
// split still has the entry's previous category (owner decision, 2 Dec 2026;
// DOMAIN.md "split-owned" paragraph): in the same batch as the entry, for the
// single and bulk category commands, the Entries editor save and the other
// commands that change an entry's category. A split whose category was set
// separately keeps it, and Entries' explicit "Save only this" keeps it too.
// Runs against a real local D1 (Miniflare) seeded with the demo household.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createEntry,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const MONTH = "2026-05";
const DATE = "2026-05-16";

async function createLinkedEntry(api, description, categoryName = "Groceries") {
  const entryId = await createEntry(api, { date: DATE, description, amountMinor: 6_000, categoryName });
  const split = await api("/api/splits/expenses/from-entry", { entryId, splitGroupId: null });
  assert.equal(split.status, 200, JSON.stringify(split.payload));
  return { entryId, splitExpenseId: split.payload.splitExpenseId };
}

async function categoryOf(db, table, id) {
  const [row] = await rows(db, `SELECT categories.name FROM ${table} LEFT JOIN categories ON categories.id = ${table}.category_id WHERE ${table}.id = ?`, id);
  return row?.name ?? null;
}

async function entryCategory(db, entryId) {
  return categoryOf(db, "transactions", entryId);
}

async function splitCategory(db, splitExpenseId) {
  return categoryOf(db, "split_expenses", splitExpenseId);
}

async function setSplitCategory(api, splitExpenseId, categoryName) {
  const result = await api("/api/splits/expenses/update-category", { splitExpenseId, categoryName });
  assert.equal(result.status, 200, JSON.stringify(result.payload));
}

// The payload the Entries editor sends: every loaded entry is direct.
function entryEdit(entryId, fields) {
  return {
    entryId,
    date: DATE,
    accountName: "UOB One",
    categoryName: "Groceries",
    amountMinor: 6_000,
    entryType: "expense",
    ownershipType: "direct",
    ownerName: "Tim",
    note: "",
    ...fields
  };
}

test("a single category change carries over to the linked split that still has the old category", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await createLinkedEntry(api, "Category follow single");

  const result = await api("/api/entries/update-category", { entryId, categoryName: "Baby & Kids" });

  assert.equal(result.status, 200, JSON.stringify(result.payload));
  assert.equal(await entryCategory(db, entryId), "Baby & Kids");
  assert.equal(await splitCategory(db, splitExpenseId), "Baby & Kids");
  const page = await api(`/api/entries-page?view=household&month=${MONTH}`);
  const row = page.payload.monthPage.entries.find((entry) => entry.id === entryId);
  assert.equal(row.categoryName, "Baby & Kids");
  assert.equal(row.linkedSplitCategoryName, "Baby & Kids");
});

test("a bulk category change carries over to each split that still has the old category, and its Undo puts both back", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const following = await createLinkedEntry(api, "Category follow bulk one");
  const second = await createLinkedEntry(api, "Category follow bulk two");
  // Set separately in Splits: the split keeps its own category.
  const own = await createLinkedEntry(api, "Category follow bulk own");
  await setSplitCategory(api, own.splitExpenseId, "Food & Drinks");
  // No split at all.
  const plain = await createEntry(api, { date: DATE, description: "Category follow bulk plain", amountMinor: 1_000 });
  const changes = [following.entryId, second.entryId, own.entryId, plain].map((entryId) => ({ entryId, fromCategoryName: "Groceries", categoryName: "Baby & Kids" }));

  const save = await api("/api/entries/update-category", { changes });

  assert.equal(save.status, 200, JSON.stringify(save.payload));
  assert.equal(save.payload.updatedCount, 4);
  for (const entryId of [following.entryId, second.entryId, own.entryId, plain]) {
    assert.equal(await entryCategory(db, entryId), "Baby & Kids");
  }
  assert.equal(await splitCategory(db, following.splitExpenseId), "Baby & Kids");
  assert.equal(await splitCategory(db, second.splitExpenseId), "Baby & Kids");
  assert.equal(await splitCategory(db, own.splitExpenseId), "Food & Drinks");

  // Ask's Undo: the same command with every change reversed.
  const undo = await api("/api/entries/update-category", {
    changes: changes.map((change) => ({ entryId: change.entryId, fromCategoryName: change.categoryName, categoryName: change.fromCategoryName }))
  });

  assert.equal(undo.status, 200, JSON.stringify(undo.payload));
  for (const entryId of [following.entryId, second.entryId, own.entryId, plain]) {
    assert.equal(await entryCategory(db, entryId), "Groceries");
  }
  assert.equal(await splitCategory(db, following.splitExpenseId), "Groceries");
  assert.equal(await splitCategory(db, second.splitExpenseId), "Groceries");
  assert.equal(await splitCategory(db, own.splitExpenseId), "Food & Drinks");
});

test("negative: a split whose category was set separately keeps it on a single change", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await createLinkedEntry(api, "Category follow own");
  await setSplitCategory(api, splitExpenseId, "Food & Drinks");

  const result = await api("/api/entries/update-category", { entryId, categoryName: "Baby & Kids" });

  assert.equal(result.status, 200, JSON.stringify(result.payload));
  assert.equal(await entryCategory(db, entryId), "Baby & Kids");
  assert.equal(await splitCategory(db, splitExpenseId), "Food & Drinks");
});

test("negative: a deleted (archived) split keeps its category", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await createLinkedEntry(api, "Category follow archived");
  await db.prepare("UPDATE split_expenses SET deleted_at = CURRENT_TIMESTAMP WHERE id = ?").bind(splitExpenseId).run();

  const result = await api("/api/entries/update-category", { entryId, categoryName: "Baby & Kids" });

  assert.equal(result.status, 200, JSON.stringify(result.payload));
  assert.equal(await splitCategory(db, splitExpenseId), "Groceries");
});

test("a statement-certified entry's category change carries over to its split too", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await createLinkedEntry(api, "Category follow certified");
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE id = ?").bind(entryId).run();

  const single = await api("/api/entries/update-category", { entryId, categoryName: "Baby & Kids" });
  assert.equal(single.status, 200, JSON.stringify(single.payload));
  assert.equal(await splitCategory(db, splitExpenseId), "Baby & Kids");

  const bulk = await api("/api/entries/update-category", { changes: [{ entryId, fromCategoryName: "Baby & Kids", categoryName: "Home" }] });
  assert.equal(bulk.status, 200, JSON.stringify(bulk.payload));
  assert.equal(await entryCategory(db, entryId), "Home");
  assert.equal(await splitCategory(db, splitExpenseId), "Home");
  const [entry] = await rows(db, "SELECT bank_certification_status FROM transactions WHERE id = ?", entryId);
  assert.equal(entry.bank_certification_status, "statement_certified");
});

test("an Entries editor save carries the category over, and its explicit Save only this keeps the split's", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const follows = await createLinkedEntry(api, "Category follow editor");
  const kept = await createLinkedEntry(api, "Category follow editor kept");

  const save = await api("/api/entries/update", entryEdit(follows.entryId, { description: "Category follow editor", categoryName: "Baby & Kids" }));
  assert.equal(save.status, 200, JSON.stringify(save.payload));
  assert.equal(await splitCategory(db, follows.splitExpenseId), "Baby & Kids");

  // "Save only this" in the Update connected split category? prompt.
  const saveOnly = await api("/api/entries/update", entryEdit(kept.entryId, {
    description: "Category follow editor kept",
    categoryName: "Baby & Kids",
    keepLinkedSplitCategory: true
  }));
  assert.equal(saveOnly.status, 200, JSON.stringify(saveOnly.payload));
  assert.equal(await entryCategory(db, kept.entryId), "Baby & Kids");
  assert.equal(await splitCategory(db, kept.splitExpenseId), "Groceries");
});

test("a Shared owner save follows the same rule: Save only this and a separately set split keep their category", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const follows = await createLinkedEntry(api, "Category follow shared");
  const kept = await createLinkedEntry(api, "Category follow shared kept");
  const own = await createLinkedEntry(api, "Category follow shared own");
  await setSplitCategory(api, own.splitExpenseId, "Food & Drinks");
  const shared = (entryId, description, fields = {}) => entryEdit(entryId, { description, categoryName: "Baby & Kids", ownershipType: "shared", ownerName: undefined, splitBasisPoints: 5_000, ...fields });

  assert.equal((await api("/api/entries/update", shared(follows.entryId, "Category follow shared"))).status, 200);
  assert.equal((await api("/api/entries/update", shared(kept.entryId, "Category follow shared kept", { keepLinkedSplitCategory: true }))).status, 200);
  assert.equal((await api("/api/entries/update", shared(own.entryId, "Category follow shared own"))).status, 200);

  assert.equal(await splitCategory(db, follows.splitExpenseId), "Baby & Kids");
  assert.equal(await splitCategory(db, kept.splitExpenseId), "Groceries");
  assert.equal(await splitCategory(db, own.splitExpenseId), "Food & Drinks");
});

test("applying a category rule to past entries carries the category over to their splits", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const { entryId, splitExpenseId } = await createLinkedEntry(api, "ZZFOLLOW RULE SHOP", "Other");
  const [{ id: categoryId }] = await rows(db, "SELECT id FROM categories WHERE name = 'Baby & Kids'");
  const rule = await api("/api/category-match-rules/save", { pattern: "ZZFOLLOW RULE", categoryId, priority: 5 });
  assert.equal(rule.status, 200, JSON.stringify(rule.payload));

  const apply = await api("/api/category-match-rules/apply-to-past", { ruleId: rule.payload.ruleId });

  assert.equal(apply.status, 200, JSON.stringify(apply.payload));
  assert.equal(await entryCategory(db, entryId), "Baby & Kids");
  assert.equal(await splitCategory(db, splitExpenseId), "Baby & Kids");
});

test("a category change that fails while carrying over to the split changes nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const one = await createLinkedEntry(api, "Category follow atomic one");
  const two = await createLinkedEntry(api, "Category follow atomic two");
  const before = await dumpDatabase(db);

  const steps = [
    ["/api/entries/update-category", { entryId: one.entryId, categoryName: "Baby & Kids" }],
    ["/api/entries/update-category", { changes: [one.entryId, two.entryId].map((entryId) => ({ entryId, fromCategoryName: "Groceries", categoryName: "Baby & Kids" })) }],
    ["/api/entries/update", entryEdit(two.entryId, { description: "Category follow atomic two", categoryName: "Baby & Kids" })]
  ];
  for (const [path, body] of steps) {
    const faulty = failingStatement(db, /UPDATE split_expenses SET category_id/);
    const result = await api(path, body, { database: faulty.db });
    assert.equal(faulty.state.fired, true, path);
    assert.notEqual(result.status, 200, path);
    assertSameDatabase(await dumpDatabase(db), before);
  }
});

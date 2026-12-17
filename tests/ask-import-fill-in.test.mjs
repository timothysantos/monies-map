// Habits fill in a bank file's new entries (owner decision 2026-12-17;
// AGENTS.md "Habits fill in imports"). A real import commit through the
// Worker, then the page's own fill-in request, what was filled in, what was
// left alone, the Done for you log and Undo all. Real local D1, demo
// household.
import assert from "node:assert/strict";
import test from "node:test";

import {
  createEntry,
  createSeededTemplate,
  openSeededDatabase,
  rows,
  statementSql
} from "./support/d1-workspace.mjs";
import { commitFile, FILE_LINES, groupLines, MONTH, seedHabits, sharePeople } from "./support/import-fill-in-fixture.mjs";
import { FILL_IN_MAX_STATEMENTS } from "../src/server/ask-import-fill-in.ts";

function countingBatches(db) {
  const batches = [];
  const proxy = new Proxy(db, {
    get(target, property) {
      if (property === "batch") return (statements) => { batches.push(statements.map(statementSql)); return target.batch(statements); };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  return { db: proxy, batches };
}

// The most Kopi Corner entries (a category and a split each) one batch takes.
const FITS_AT_CAP = 73;

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

async function importedEntries(db, importId) {
  return rows(db, `
    SELECT transactions.id, transactions.description, transactions.amount_minor, transactions.transaction_date,
      transactions.entry_type, categories.name AS category,
      (SELECT COUNT(*) FROM split_expenses WHERE linked_transaction_id = transactions.id AND deleted_at IS NULL) AS splits
    FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id
    WHERE transactions.import_id = ?
    ORDER BY transactions.transaction_date
  `, importId);
}

test("a saved file's new entries get their confirmed habits, and nothing else changes", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);

  const { commit, fill } = await commitFile(api, FILE_LINES);

  assert.equal(commit.created, true);
  assert.equal("habitFillIns" in commit, false, "the commit itself fills in nothing");
  assert.deepEqual({ ...fill.habitFillIns, groupId: typeof fill.habitFillIns.groupId }, {
    groupId: "string",
    entryCount: 2,
    categoryCount: 2,
    splitCount: 1
  });
  assert.deepEqual((await importedEntries(db, commit.importId)).map(({ id, ...entry }) => entry), [
    { description: "KOPI CORNER", amount_minor: 1200, transaction_date: `${MONTH}-10`, entry_type: "expense", category: "Groceries", splits: 1 },
    { description: "QUOLL KIOSK", amount_minor: 450, transaction_date: `${MONTH}-11`, entry_type: "expense", category: "Taxi", splits: 0 },
    { description: "WOMBAT DEPOT", amount_minor: 800, transaction_date: `${MONTH}-12`, entry_type: "expense", category: "Other", splits: 0 },
    { description: "KOPI CORNER", amount_minor: 3000, transaction_date: `${MONTH}-13`, entry_type: "expense", category: "Food & Drinks", splits: 0 },
    { description: "KOPI CORNER", amount_minor: 1500, transaction_date: `${MONTH}-14`, entry_type: "income", category: "Other - Income", splits: 0 }
  ]);
  // The split has the habit's share (Tim paid, 70% his) and follows its
  // entry to Groceries.
  const { tim, other } = await sharePeople(db);
  const split = await rows(db, `
    SELECT categories.name AS category, split_expenses.split_group_id, split_expenses.payer_person_id,
      split_expense_shares.person_id, split_expense_shares.ratio_basis_points, split_expense_shares.amount_minor
    FROM split_expenses
    INNER JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
    INNER JOIN split_expense_shares ON split_expense_shares.split_expense_id = split_expenses.id
    LEFT JOIN categories ON categories.id = split_expenses.category_id
    WHERE transactions.import_id = ? AND split_expenses.deleted_at IS NULL
    ORDER BY split_expense_shares.ratio_basis_points DESC
  `, commit.importId);
  assert.deepEqual(split, [
    { category: "Groceries", split_group_id: null, payer_person_id: tim.id, person_id: tim.id, ratio_basis_points: 7000, amount_minor: 840 },
    { category: "Groceries", split_group_id: null, payer_person_id: tim.id, person_id: other.id, ratio_basis_points: 3000, amount_minor: 360 }
  ]);

  // The Done for you log: one group for the import; its lines come when it opens.
  const done = await api("/api/ask/done");
  assert.equal(done.status, 200);
  assert.deepEqual(done.payload.items, [], "an import's lines are listed under its group, not loose");
  assert.equal(done.payload.groups.length, 1);
  const [group] = done.payload.groups;
  assert.deepEqual(group, { ...group, label: "UOB activity", importId: commit.importId, entryCount: 2, categoryCount: 2, splitCount: 1, undone: false, lineCount: 3 });
  assert.equal("items" in group, false, "lines are not sent until the row opens");
  assert.deepEqual((await groupLines(api, group.id)).map((item) => [item.kind, item.entryDescription, item.summary, item.groupId === group.id]).sort(), [
    ["category", "KOPI CORNER", "Category set to Groceries", true],
    ["category", "QUOLL KIOSK", "Category set to Taxi", true],
    ["split", "KOPI CORNER", `Added to splits 70/30 with ${other.display_name}`, true]
  ]);
});

test("the fill-in runs once per import: a second request does nothing", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const { commit, fill } = await commitFile(api, FILE_LINES);
  assert.equal(fill.habitFillIns.entryCount, 2);
  // Undo it all, so a second fill-in would have something to do again.
  assert.equal((await api("/api/ask/done/undo-all", { id: fill.habitFillIns.groupId })).status, 200);
  await seedHabits(db);

  const again = await api("/api/ask/done/fill-import", { importId: commit.importId });

  assert.deepEqual(again, { status: 200, payload: { ok: true } });
  assert.deepEqual((await importedEntries(db, commit.importId)).map((entry) => entry.category).slice(0, 2), ["Other", "Other"]);
  assert.equal((await api("/api/ask/done")).payload.groups.length, 1);
  const missing = await api("/api/ask/done/fill-import", { importId: "import-not-ours" });
  assert.equal(missing.status, 404);
});

test("a category the person chose in review, even Other, is never filled in", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);

  const { commit, fill } = await commitFile(api, [
    `${MONTH}-10,KOPI CORNER,-12.00,UOB One,Other,`,
    `${MONTH}-11,QUOLL KIOSK,-4.50,UOB One,Other,`,
    `${MONTH}-12,QUOLL KIOSK,-6.50,UOB One,Other,`
  ], "UOB activity", {
    // The review picked Other for the Kopi Corner row (the page's flag), and
    // the 6.50 row carries the flag in its raw row from a refreshed preview.
    editRows: (previewRows) => previewRows.map((row) => (
      row.description === "KOPI CORNER" ? { ...row, categoryName: "Other", categoryChosen: true }
        : row.amountMinor === 650 ? { ...row, rawRow: { ...row.rawRow, categoryChosen: "1" } }
          : row
    ))
  });

  assert.deepEqual((await importedEntries(db, commit.importId)).map((entry) => [entry.description, entry.amount_minor, entry.category, entry.splits]), [
    ["KOPI CORNER", 1200, "Other", 0],
    ["QUOLL KIOSK", 450, "Taxi", 0],
    ["QUOLL KIOSK", 650, "Other", 0]
  ]);
  assert.equal(fill.habitFillIns.entryCount, 1);
});

test("an entry the file only matched is left alone; the file's own new entry is filled in", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  // A hand-made Kopi Corner entry in Other, the same purchase as the file's
  // row, made before the habits (so its own hands-off step had none).
  const manualId = await createEntry(api, { date: `${MONTH}-10`, description: "KOPI CORNER", categoryName: "Other", amountMinor: 1200 });
  await seedHabits(db);

  const { preview, commit, fill } = await commitFile(api, [
    `${MONTH}-10,KOPI CORNER,-12.00,UOB One,Other,`,
    `${MONTH}-20,KOPI CORNER,-9.00,UOB One,Other,`
  ]);

  assert.equal(preview.previewRows.find((row) => row.amountMinor === 1200)?.reconciliationTargetTransactionId, manualId, "the preview matched the hand-made entry");
  const [manual] = await rows(db, `
    SELECT categories.name AS category, transactions.import_id,
      (SELECT COUNT(*) FROM split_expenses WHERE linked_transaction_id = transactions.id AND deleted_at IS NULL) AS splits
    FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id WHERE transactions.id = ?
  `, manualId);
  assert.deepEqual(manual, { category: "Other", import_id: commit.importId, splits: 0 }, "matched, not created: untouched");
  const created = (await importedEntries(db, commit.importId)).filter((entry) => entry.id !== manualId);
  assert.deepEqual(created.map((entry) => [entry.transaction_date, entry.category, entry.splits]), [[`${MONTH}-20`, "Groceries", 1]]);
  assert.equal(fill.habitFillIns.entryCount, 1);
});

test("with the setting off, or no confirmed habit, nothing is filled in and the reply has no fill-ins", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  assert.equal((await api("/api/ask/habits/setting", { enabled: false })).status, 200);

  const off = await commitFile(api, FILE_LINES);
  assert.deepEqual(off.fill, { ok: true });
  assert.deepEqual((await importedEntries(db, off.commit.importId)).map((entry) => entry.category), ["Other", "Other", "Other", "Food & Drinks", "Other - Income"]);

  assert.equal((await api("/api/ask/habits/setting", { enabled: true })).status, 200);
  await db.prepare("UPDATE ask_habits SET times_confirmed = 2").run();
  const low = await commitFile(api, [`${MONTH}-21,KOPI CORNER,-7.00,UOB One,Other,`], "Second file");
  assert.deepEqual(low.fill, { ok: true });
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE entity_type = 'ask_auto' AND action IN ('ask_auto_applied', 'ask_auto_import_applied')"))[0].n, 0);
});

test("over 200 entries that could be filled in: none are", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const lines = Array.from({ length: 201 }, (_, index) => `${MONTH}-${String(1 + (index % 28)).padStart(2, "0")},QUOLL KIOSK,-${(1 + index / 100).toFixed(2)},UOB One,Other,`);

  const { commit, fill } = await commitFile(api, lines);

  assert.equal(commit.importedRows, 201);
  assert.deepEqual(fill, { ok: true });
  assert.deepEqual(await rows(db, "SELECT DISTINCT categories.name AS category FROM transactions JOIN categories ON categories.id = transactions.category_id WHERE import_id = ?", commit.importId), [{ category: "Other" }]);
});

// Each Kopi Corner entry takes a category and a split: the most statements
// per entry. Under the cap all of a file's fill-ins are one batch of at most
// FILL_IN_MAX_STATEMENTS; one entry more than fits, and none are.
const kopiLines = (count, dollars = 1) => Array.from({ length: count }, (_, index) => `${MONTH}-${String(1 + (index % 28)).padStart(2, "0")},KOPI CORNER,-${(dollars + index / 100).toFixed(2)},UOB One,Other,`);

test(`one file's fill-ins stay within ${FILL_IN_MAX_STATEMENTS} statements in one batch; past that, none`, async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const atCap = await commitFile(api, kopiLines(FITS_AT_CAP), "At the cap", { fill: false });
  const counting = countingBatches(db);

  const filled = await api("/api/ask/done/fill-import", { importId: atCap.commit.importId }, { database: counting.db });

  assert.equal(filled.payload.habitFillIns.entryCount, FITS_AT_CAP);
  const writes = counting.batches.filter((sql) => sql.some((statement) => /INSERT INTO audit_events/.test(statement)));
  assert.equal(writes.length, 1, "one batch");
  assert.ok(writes[0].length <= FILL_IN_MAX_STATEMENTS, `${writes[0].length} statements`);
  assert.ok(writes[0].length > FILL_IN_MAX_STATEMENTS - 12, `${writes[0].length} statements: the cap is reached, not far off`);

  const over = await commitFile(api, kopiLines(FITS_AT_CAP + 1, 50), "Over the cap");
  assert.deepEqual(over.fill, { ok: true });
  assert.deepEqual(await rows(db, "SELECT DISTINCT categories.name AS category FROM transactions JOIN categories ON categories.id = transactions.category_id WHERE import_id = ?", over.commit.importId), [{ category: "Other" }]);
});

test("Undo all puts every fill-in back in one go and counts as an override; a single Undo still works", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const { commit, fill } = await commitFile(api, FILE_LINES);
  const groupId = fill.habitFillIns.groupId;

  // One line first, on its own.
  const teaLine = (await groupLines(api, groupId)).find((item) => item.entryDescription === "QUOLL KIOSK");
  assert.equal((await api("/api/ask/done/undo", { id: teaLine.id })).status, 200);

  const counting = countingBatches(db);
  const undone = await api("/api/ask/done/undo-all", { id: groupId }, { database: counting.db });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal(undone.payload.undoneCount, 2, "the Kopi Corner category and split; Quoll Kiosk was already undone");
  // Every write is in one batch (the month totals refresh after it).
  const writes = counting.batches.filter((sql) => sql.some((statement) => /UPDATE transactions|UPDATE split_expenses|INSERT INTO audit_events/.test(statement))).map((sql) => sql.join("\n"));
  assert.equal(writes.length, 1, "one batch");
  for (const pattern of [/UPDATE split_expenses SET deleted_at/, /UPDATE transactions SET category_id/, /INSERT INTO audit_events/, /monthly_snapshot_refreshes/]) {
    assert.match(writes[0], pattern);
  }

  assert.deepEqual((await importedEntries(db, commit.importId)).map((entry) => [entry.category, entry.splits]), [
    ["Other", 0], ["Other", 0], ["Other", 0], ["Food & Drinks", 0], ["Other - Income", 0]
  ]);
  assert.deepEqual(await rows(db, "SELECT kind, key, times_confirmed, times_overridden FROM ask_habits WHERE key IN ('kopi corner', 'quoll kiosk') ORDER BY kind, key"), [
    { kind: "category", key: "kopi corner", times_confirmed: 0, times_overridden: 1 },
    { kind: "category", key: "quoll kiosk", times_confirmed: 0, times_overridden: 1 },
    { kind: "split", key: "kopi corner", times_confirmed: 0, times_overridden: 1 }
  ]);
  const [after] = (await api("/api/ask/done")).payload.groups;
  assert.equal(after.undone, true);
  assert.ok((await groupLines(api, groupId)).every((item) => item.undone));

  // Nothing left: refused, and nothing changes.
  const again = await api("/api/ask/done/undo-all", { id: groupId });
  assert.equal(again.status, 409);
  assert.match(again.payload.error, /already undone/);
  const missing = await api("/api/ask/done/undo-all", { id: "done-group-nope" });
  assert.equal(missing.status, 409);
});

test("Undo all leaves what changed since (a category, a settled split, a split's share) with its own Undo, and the group reads undone", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  // Two Kopi Corner purchases: both get Groceries and a split.
  const { commit, fill } = await commitFile(api, [
    `${MONTH}-10,KOPI CORNER,-12.00,UOB One,Other,`,
    `${MONTH}-11,QUOLL KIOSK,-4.50,UOB One,Other,`,
    `${MONTH}-12,KOPI CORNER,-20.00,UOB One,Other,`
  ]);
  const groupId = fill.habitFillIns.groupId;
  const entries = await importedEntries(db, commit.importId);
  const quoll = entries.find((entry) => entry.description === "QUOLL KIOSK");
  const [first, second] = entries.filter((entry) => entry.description === "KOPI CORNER");
  // The person moved Quoll Kiosk on; the first split's period was settled;
  // the second split's share was changed.
  assert.equal((await api("/api/entries/update-category", { entryId: quoll.id, categoryName: "Food & Drinks" })).status, 200);
  await db.prepare("UPDATE split_batches SET closed_on = '2026-05-31' WHERE id = (SELECT split_batch_id FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL)").bind(first.id).run();
  const [secondSplit] = await rows(db, "SELECT id, payer_person_id FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL", second.id);
  await db.prepare("UPDATE split_expense_shares SET ratio_basis_points = CASE WHEN person_id = ? THEN 5000 ELSE 5000 END WHERE split_expense_id = ?").bind(secondSplit.payer_person_id, secondSplit.id).run();

  const undone = await api("/api/ask/done/undo-all", { id: groupId });

  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal(undone.payload.undoneCount, 2, "the two Kopi Corner categories only");
  assert.deepEqual((await importedEntries(db, commit.importId)).map((entry) => [entry.description, entry.category, entry.splits]), [
    ["KOPI CORNER", "Other", 1],
    ["QUOLL KIOSK", "Food & Drinks", 0],
    ["KOPI CORNER", "Other", 1]
  ]);
  const [group] = (await api("/api/ask/done")).payload.groups;
  assert.equal(group.undone, true, "nothing left to Undo all");
  const left = (await groupLines(api, groupId)).filter((item) => !item.undone).map((item) => [item.kind, item.entryDescription]).sort();
  assert.deepEqual(left, [["category", "QUOLL KIOSK"], ["split", "KOPI CORNER"], ["split", "KOPI CORNER"]], "skipped lines keep their own Undo");
  const again = await api("/api/ask/done/undo-all", { id: groupId });
  assert.equal(again.status, 409);
});

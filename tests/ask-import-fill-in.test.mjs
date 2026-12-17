// Habits fill in a bank file's new entries (owner decision 2026-12-17;
// AGENTS.md "Hands-off for safe things"). A real import commit through the
// Worker, then what was filled in, what was left alone, the Done for you log
// and Undo all. Real local D1, demo household.
import assert from "node:assert/strict";
import test from "node:test";

import { todayInAppTimeZone } from "../src/lib/app-calendar.ts";
import {
  createEntry,
  createSeededTemplate,
  openSeededDatabase,
  rows,
  statementSql
} from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const MONTH = "2026-05";

export async function seedHabit(db, kind, key, value, timesConfirmed = 3) {
  await db
    .prepare(`
      INSERT INTO ask_habits (household_id, kind, key, value_json, times_confirmed, times_overridden, last_used, source)
      VALUES ('household-1', ?, ?, ?, ?, 0, ?, 'entries')
      ON CONFLICT(household_id, kind, key) DO UPDATE SET value_json = excluded.value_json, times_confirmed = excluded.times_confirmed
    `)
    .bind(kind, key, JSON.stringify(value), timesConfirmed, todayInAppTimeZone())
    .run();
}

// The person who pays for a direct Tim expense on UOB One, and the other.
export async function sharePeople(db) {
  const people = await rows(db, `
    SELECT id, display_name FROM people WHERE household_id = 'household-1'
    ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, created_at, id LIMIT 2
  `);
  const tim = people.find((person) => person.display_name === "Tim");
  const other = people.find((person) => person.display_name !== "Tim");
  return { tim, other };
}

// Confirmed habits: Kopi Corner is Groceries and split 70/30 with Tim paying;
// Wombat Depot is only suggested (2 confirmations); Quoll Kiosk is Taxi.
export async function seedHabits(db) {
  const { tim } = await sharePeople(db);
  await seedHabit(db, "category", "kopi corner", { categoryName: "Groceries" });
  await seedHabit(db, "split", "kopi corner", { groupId: null, payerPersonId: tim.id, payerShareBasisPoints: 7000 });
  await seedHabit(db, "category", "wombat depot", { categoryName: "Groceries" }, 2);
  await seedHabit(db, "category", "quoll kiosk", { categoryName: "Taxi" });
}

export function csvFor(lines) {
  return ["date,description,amount,account,category,note", ...lines].join("\n");
}

export const FILE_LINES = [
  `${MONTH}-10,KOPI CORNER,-12.00,UOB One,Other,`,
  `${MONTH}-11,QUOLL KIOSK,-4.50,UOB One,Other,`,
  `${MONTH}-12,WOMBAT DEPOT,-8.00,UOB One,Other,`,
  // A category the rules or the person chose is kept.
  `${MONTH}-13,KOPI CORNER,-30.00,UOB One,Food & Drinks,`,
  // Money in is never filled in.
  `${MONTH}-14,KOPI CORNER,15.00,UOB One,Other - Income,`
];

export async function commitFile(api, lines, sourceLabel = "UOB activity") {
  const preview = await api("/api/imports/preview", {
    sourceLabel,
    sourceType: "csv",
    csv: csvFor(lines),
    ownershipType: "direct",
    ownerName: "Tim"
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const commit = await api("/api/imports/commit", {
    sourceLabel,
    sourceType: "csv",
    parserKey: "generic_csv",
    rows: preview.payload.preview.previewRows
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  return { preview: preview.payload.preview, commit: commit.payload };
}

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

  const { commit } = await commitFile(api, FILE_LINES);

  assert.equal(commit.created, true);
  assert.equal("createdEntryIds" in commit, false, "the entry ids stay on the server");
  assert.deepEqual({ ...commit.habitFillIns, groupId: typeof commit.habitFillIns.groupId }, {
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

  // The Done for you log: one group for the import with its three lines.
  const done = await api("/api/ask/done");
  assert.equal(done.status, 200);
  assert.deepEqual(done.payload.items, [], "an import's lines are listed under its group, not loose");
  assert.equal(done.payload.groups.length, 1);
  const [group] = done.payload.groups;
  assert.deepEqual(
    { label: group.label, importId: group.importId, entryCount: group.entryCount, categoryCount: group.categoryCount, splitCount: group.splitCount, undone: group.undone },
    { label: "UOB activity", importId: commit.importId, entryCount: 2, categoryCount: 2, splitCount: 1, undone: false }
  );
  assert.deepEqual(group.items.map((item) => [item.kind, item.entryDescription, item.summary, item.groupId === group.id]).sort(), [
    ["category", "KOPI CORNER", "Category set to Groceries", true],
    ["category", "QUOLL KIOSK", "Category set to Taxi", true],
    ["split", "KOPI CORNER", `Added to splits 70/30 with ${other.display_name}`, true]
  ]);
});

test("an entry the file only matched is left alone; the file's own new entry is filled in", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  // A hand-made Kopi Corner entry in Other, the same purchase as the file's
  // row, made before the habits (so its own hands-off step had none).
  const manualId = await createEntry(api, { date: `${MONTH}-10`, description: "KOPI CORNER", categoryName: "Other", amountMinor: 1200 });
  await seedHabits(db);

  const { preview, commit } = await commitFile(api, [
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
  assert.equal(commit.habitFillIns.entryCount, 1);
});

test("with the setting off, or no confirmed habit, nothing is filled in and the reply has no fill-ins", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  assert.equal((await api("/api/ask/habits/setting", { enabled: false })).status, 200);

  const off = await commitFile(api, FILE_LINES);
  assert.equal(off.commit.habitFillIns, undefined);
  assert.deepEqual((await importedEntries(db, off.commit.importId)).map((entry) => entry.category), ["Other", "Other", "Other", "Food & Drinks", "Other - Income"]);

  assert.equal((await api("/api/ask/habits/setting", { enabled: true })).status, 200);
  await db.prepare("UPDATE ask_habits SET times_confirmed = 2").run();
  const low = await commitFile(api, [`${MONTH}-21,KOPI CORNER,-7.00,UOB One,Other,`], "Second file");
  assert.equal(low.commit.habitFillIns, undefined);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM audit_events WHERE entity_type = 'ask_auto'"))[0].n, 0);
});

test("over 200 entries that could be filled in: none are", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const lines = Array.from({ length: 201 }, (_, index) => `${MONTH}-${String(1 + (index % 28)).padStart(2, "0")},QUOLL KIOSK,-${(1 + index / 100).toFixed(2)},UOB One,Other,`);

  const { commit } = await commitFile(api, lines);

  assert.equal(commit.importedRows, 201);
  assert.equal(commit.habitFillIns, undefined);
  assert.deepEqual(await rows(db, "SELECT DISTINCT categories.name AS category FROM transactions JOIN categories ON categories.id = transactions.category_id WHERE import_id = ?", commit.importId), [{ category: "Other" }]);
});

test("Undo all puts every fill-in back in one go and counts as an override; a single Undo still works", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const { commit } = await commitFile(api, FILE_LINES);
  const [group] = (await api("/api/ask/done")).payload.groups;

  // One line first, on its own.
  const teaLine = group.items.find((item) => item.entryDescription === "QUOLL KIOSK");
  assert.equal((await api("/api/ask/done/undo", { id: teaLine.id })).status, 200);

  const batches = [];
  const counting = new Proxy(db, {
    get(target, property) {
      if (property === "batch") return (statements) => { batches.push(statements.map(statementSql).join("\n")); return target.batch(statements); };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  const undone = await api("/api/ask/done/undo-all", { id: group.id }, { database: counting });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal(undone.payload.undoneCount, 2, "the Kopi Corner category and split; Quoll Kiosk was already undone");
  // Every write is in one batch (the month totals refresh after it).
  const writes = batches.filter((sql) => /UPDATE transactions|UPDATE split_expenses|INSERT INTO audit_events/.test(sql));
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
  assert.ok(after.items.every((item) => item.undone));

  // Nothing left: refused, and nothing changes.
  const again = await api("/api/ask/done/undo-all", { id: group.id });
  assert.equal(again.status, 409);
  assert.match(again.payload.error, /already undone/);
  const missing = await api("/api/ask/done/undo-all", { id: "done-group-nope" });
  assert.equal(missing.status, 409);
});

test("Undo all leaves a category the person changed since", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  await seedHabits(db);
  const { commit } = await commitFile(api, FILE_LINES);
  const [group] = (await api("/api/ask/done")).payload.groups;
  const tea = (await importedEntries(db, commit.importId)).find((entry) => entry.description === "QUOLL KIOSK");
  const changed = await api("/api/entries/update-category", { entryId: tea.id, categoryName: "Food & Drinks" });
  assert.equal(changed.status, 200, JSON.stringify(changed.payload));

  const undone = await api("/api/ask/done/undo-all", { id: group.id });

  assert.equal(undone.status, 200);
  assert.equal(undone.payload.undoneCount, 2);
  assert.deepEqual((await importedEntries(db, commit.importId)).slice(0, 2).map((entry) => entry.category), ["Other", "Food & Drinks"]);
});

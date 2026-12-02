// Abandoned draft imports: a staged commit that never reached its final
// batch leaves an import with status 'draft' and its rows, hidden from every
// ledger read. Drafts older than a day are removed after a later import
// commit (src/domain/import-draft-cleanup.ts), each in one all-or-nothing
// batch, and never a draft that may still be in flight or a completed import.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";
import { discardAbandonedDraftImports } from "../src/domain/import-draft-cleanup.ts";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const OLD_DRAFT_AT = "2026-05-02 10:00:00";

function sqliteTimestamp(date) {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

// Saves a small CSV import, then turns it back into a draft from `importedAt`,
// as an interrupted commit would have left it: the import, its import rows
// and its entries, with no visible change made.
async function commitImport(api, label, descriptions) {
  const csv = [
    "date,description,amount,account,category,note",
    ...descriptions.map((description, index) => `2026-05-${String(18 + index).padStart(2, "0")},${description},-${index + 1}2.34,UOB One,Groceries,draft test`)
  ].join("\n");
  const preview = await api("/api/imports/preview", {
    sourceLabel: label,
    sourceType: "csv",
    csv,
    ownershipType: "direct",
    ownerName: "Tim"
  });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const commit = await api("/api/imports/commit", {
    sourceLabel: label,
    sourceType: "csv",
    parserKey: "generic_csv",
    rows: preview.payload.preview.previewRows
  });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  return commit.payload.importId;
}

async function makeDraft(db, importId, importedAt) {
  await db.prepare("UPDATE imports SET status = 'draft', imported_at = ? WHERE id = ?").bind(importedAt, importId).run();
}

async function importState(db, importId) {
  const [entries] = await rows(db, "SELECT COUNT(*) AS count FROM transactions WHERE import_id = ?", importId);
  const [importRows] = await rows(db, "SELECT COUNT(*) AS count FROM import_rows WHERE import_id = ?", importId);
  const [imported] = await rows(db, "SELECT status, imported_at FROM imports WHERE id = ?", importId);
  return { entries: entries.count, importRows: importRows.count, status: imported?.status ?? null, importedAt: imported?.imported_at ?? null };
}

test("an abandoned draft is removed with its import rows and entries, with an audit line", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const draftId = await commitImport(api, "Abandoned draft", ["DRAFT LEFT ONE", "DRAFT LEFT TWO", "DRAFT LEFT THREE"]);
  await makeDraft(db, draftId, OLD_DRAFT_AT);
  assert.deepEqual(await importState(db, draftId), { entries: 3, importRows: 3, status: "draft", importedAt: OLD_DRAFT_AT });
  const [{ count: entriesBefore }] = await rows(db, "SELECT COUNT(*) AS count FROM transactions");

  const result = await discardAbandonedDraftImports(db, { now: new Date("2026-12-02T09:00:00Z") });

  assert.deepEqual(result, { discarded: [draftId], failed: [] });
  assert.deepEqual(await importState(db, draftId), { entries: 0, importRows: 0, status: null, importedAt: null });
  const [{ count: entriesAfter }] = await rows(db, "SELECT COUNT(*) AS count FROM transactions");
  assert.equal(entriesAfter, entriesBefore - 3);
  assert.deepEqual(
    await rows(db, "SELECT entity_type, entity_id, action, detail FROM audit_events WHERE action = 'draft_import_discarded'"),
    [{ entity_type: "import", entity_id: draftId, action: "draft_import_discarded", detail: `Removed an unfinished import from ${OLD_DRAFT_AT} with 3 rows.` }]
  );
});

test("a later import commit removes an abandoned draft", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const draftId = await commitImport(api, "Abandoned draft", ["DRAFT LEFT ONE", "DRAFT LEFT TWO"]);
  await makeDraft(db, draftId, OLD_DRAFT_AT);

  const laterId = await commitImport(api, "Later file", ["LATER FILE ROW"]);

  assert.deepEqual(await importState(db, draftId), { entries: 0, importRows: 0, status: null, importedAt: null });
  assert.equal((await importState(db, laterId)).status, "completed");
  assert.equal((await importState(db, laterId)).entries, 1);
});

test("negative: a fresh draft (a commit in flight) and a completed import are never touched", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const now = new Date();
  const freshAt = sqliteTimestamp(new Date(now.getTime() - 60 * 60 * 1000));
  const freshId = await commitImport(api, "Fresh draft", ["IN FLIGHT ONE", "IN FLIGHT TWO"]);
  await makeDraft(db, freshId, freshAt);
  // A completed import as old as the abandoned drafts.
  const completedId = await commitImport(api, "Old completed", ["OLD COMPLETED ONE"]);
  await db.prepare("UPDATE imports SET imported_at = ? WHERE id = ?").bind(OLD_DRAFT_AT, completedId).run();
  // A rolled-back import is not a draft either.
  const rolledBackId = await commitImport(api, "Old rolled back", ["OLD ROLLED BACK ONE"]);
  const rollback = await api("/api/imports/rollback", { importId: rolledBackId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
  await db.prepare("UPDATE imports SET imported_at = ? WHERE id = ?").bind(OLD_DRAFT_AT, rolledBackId).run();
  const before = await dumpDatabase(db);

  const result = await discardAbandonedDraftImports(db, { now });

  assert.deepEqual(result, { discarded: [], failed: [] });
  assertSameDatabase(await dumpDatabase(db), before);
  assert.deepEqual(await importState(db, freshId), { entries: 2, importRows: 2, status: "draft", importedAt: freshAt });
  assert.equal((await importState(db, completedId)).status, "completed");
  assert.equal((await importState(db, rolledBackId)).status, "rolled_back");
});

test("negative: a draft replaced by a new attempt after it was read is not removed", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const draftId = await commitImport(api, "Raced draft", ["RACED ONE", "RACED TWO"]);
  await makeDraft(db, draftId, OLD_DRAFT_AT);
  // Between the cleanup's read and its batch, a new attempt of the same file
  // replaces the draft (fresh imported_at).
  const racing = new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return async (statements) => {
          await target.prepare("UPDATE imports SET imported_at = CURRENT_TIMESTAMP WHERE id = ?").bind(draftId).run();
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });

  await discardAbandonedDraftImports(racing, { now: new Date() });

  assert.equal((await importState(db, draftId)).entries, 2);
  assert.equal((await importState(db, draftId)).importRows, 2);
  assert.equal((await importState(db, draftId)).status, "draft");
  assert.deepEqual(await rows(db, "SELECT id FROM audit_events WHERE action = 'draft_import_discarded'"), []);
});

test("removing an abandoned draft that fails partway leaves nothing changed", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const draftId = await commitImport(api, "Abandoned draft", ["DRAFT LEFT ONE", "DRAFT LEFT TWO"]);
  await makeDraft(db, draftId, OLD_DRAFT_AT);
  const before = await dumpDatabase(db);

  for (const pattern of [/DELETE FROM import_rows/, /DELETE FROM imports WHERE/]) {
    const faulty = failingStatement(db, pattern);
    const result = await discardAbandonedDraftImports(faulty.db, { now: new Date() });
    assert.equal(faulty.state.fired, true, String(pattern));
    assert.deepEqual(result, { discarded: [], failed: [draftId] });
    assertSameDatabase(await dumpDatabase(db), before);
  }
});

test("a failing draft cleanup never fails or changes the person's import commit", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const draftId = await commitImport(api, "Abandoned draft", ["DRAFT LEFT ONE"]);
  await makeDraft(db, draftId, OLD_DRAFT_AT);
  const preview = await api("/api/imports/preview", {
    sourceLabel: "Later file",
    sourceType: "csv",
    csv: "date,description,amount,account,category,note\n2026-05-25,LATER FILE ROW,-9.99,UOB One,Groceries,",
    ownershipType: "direct",
    ownerName: "Tim"
  });
  const faulty = failingStatement(db, /DELETE FROM import_rows WHERE import_id = \? AND EXISTS/);

  const commit = await api("/api/imports/commit", {
    sourceLabel: "Later file",
    sourceType: "csv",
    parserKey: "generic_csv",
    rows: preview.payload.preview.previewRows
  }, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.equal((await importState(db, commit.payload.importId)).status, "completed");
  assert.deepEqual(await importState(db, draftId), { entries: 1, importRows: 1, status: "draft", importedAt: OLD_DRAFT_AT });
});

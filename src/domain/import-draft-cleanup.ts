// Draft imports: a staged import commit (commitImportStatements in
// app-repository-import-commit.ts) writes its import as 'draft' with its own
// new rows first, and marks it 'completed' in its final batch. Every ledger
// read ignores a draft's rows. A commit that fails after its draft landed
// discards it in the same request; one that could not (the request died, or
// a commit from before the staged design) leaves the draft behind. These
// helpers remove such a draft, its import rows and its entries.

import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";

// A draft older than this is abandoned. A staged commit runs within one
// request (seconds), so a day is far past any commit still in flight, and
// any draft older than that can only be a leftover.
export const ABANDONED_DRAFT_IMPORT_AGE_HOURS = 24;
// At most this many drafts are removed per cleanup, so one call stays small
// however many leftovers there are; the rest go on later calls.
export const ABANDONED_DRAFT_IMPORT_LIMIT = 5;

// Removes one draft import, its import rows and its entries. Every delete is
// guarded by the import still being a draft (and, for an abandoned draft,
// still older than the cutoff), so a commit that completed meanwhile, or a
// new attempt of the same file that replaced it, is never touched.
export function buildDraftImportDiscardStatements(
  db: D1Database,
  importId: string,
  options: { importedBefore?: string; auditDetail?: string } = {}
) {
  const olderThan = options.importedBefore ? " AND imported_at < ?" : "";
  const guardBinds = options.importedBefore ? [options.importedBefore] : [];
  const stillDraft = `EXISTS (SELECT 1 FROM imports WHERE household_id = ? AND id = ? AND status = 'draft'${olderThan})`;
  const stillDraftBinds = [DEFAULT_HOUSEHOLD_ID, importId, ...guardBinds];
  return [
    // The audit line is written only when the draft is really there to go,
    // so it comes before the deletes it describes.
    ...(options.auditDetail
      ? [db
        .prepare(`
          INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail)
          SELECT ?, ?, 'import', ?, 'draft_import_discarded', ?
          WHERE ${stillDraft}
        `)
        .bind(`audit-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, importId, options.auditDetail, ...stillDraftBinds)]
      : []),
    db
      .prepare(`DELETE FROM transactions WHERE household_id = ? AND import_id = ? AND ${stillDraft}`)
      .bind(DEFAULT_HOUSEHOLD_ID, importId, ...stillDraftBinds),
    db
      .prepare(`DELETE FROM import_rows WHERE import_id = ? AND ${stillDraft}`)
      .bind(importId, ...stillDraftBinds),
    db
      .prepare(`DELETE FROM imports WHERE household_id = ? AND id = ? AND status = 'draft'${olderThan}`)
      .bind(DEFAULT_HOUSEHOLD_ID, importId, ...guardBinds)
  ];
}

// Removes drafts older than ABANDONED_DRAFT_IMPORT_AGE_HOURS, a few at a
// time. Each draft goes in one all-or-nothing batch with its audit line; a
// draft whose batch fails (for example an entry elsewhere still points at
// it) stays as it was and the others still go. Runs after an import commit,
// never on a page read, so it adds nothing to a cold start.
export async function discardAbandonedDraftImports(db: D1Database, options: { now?: Date } = {}) {
  const now = options.now ?? new Date();
  const importedBefore = toSqliteTimestamp(new Date(now.getTime() - ABANDONED_DRAFT_IMPORT_AGE_HOURS * 60 * 60 * 1000));
  const drafts = await db
    .prepare(`
      SELECT imports.id, imports.imported_at,
        (SELECT COUNT(*) FROM import_rows WHERE import_rows.import_id = imports.id) AS row_count
      FROM imports
      WHERE imports.household_id = ? AND imports.status = 'draft' AND imports.imported_at < ?
      ORDER BY imports.imported_at
      LIMIT ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importedBefore, ABANDONED_DRAFT_IMPORT_LIMIT)
    .all<{ id: string; imported_at: string; row_count: number }>();

  const discarded: string[] = [];
  const failed: string[] = [];
  for (const draft of drafts.results) {
    try {
      await db.batch(buildDraftImportDiscardStatements(db, draft.id, {
        importedBefore,
        auditDetail: `Removed an unfinished import from ${draft.imported_at} with ${draft.row_count} ${draft.row_count === 1 ? "row" : "rows"}.`
      }));
      discarded.push(draft.id);
    } catch (error) {
      console.error("Removing an unfinished draft import failed; it stays hidden", draft.id, error);
      failed.push(draft.id);
    }
  }
  return { discarded, failed };
}

// CURRENT_TIMESTAMP's own form (UTC "YYYY-MM-DD HH:MM:SS"), so the cutoff
// compares as text with imports.imported_at.
function toSqliteTimestamp(date: Date) {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

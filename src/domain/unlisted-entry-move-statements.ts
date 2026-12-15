// The statements that put an entry moved by "Move to {account}" (DOMAIN.md
// "Not In Any Bank File") back, for that move's Undo
// (app-repository-unlisted-entry-move.ts) and for an import rollback that
// removes the bank row it was moved onto (app-repository-import-commit.ts).
// Statements only, for the caller's own batch; command modules never import
// each other.
import { buildAuditEventStatement } from "./app-repository-audit";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildIntakeFollowBackStatements } from "./app-repository-assistant-intake-follow";

type Row = Record<string, unknown>;

// What moved with the entry, so its Undo moves exactly that back.
export interface Carried {
  splitExpenseIds: string[];
  planLinkIds: string[];
  // Plan links the bank row already had for the same plan line: they go with
  // the removed entry and come back with it.
  droppedPlanLinks?: Array<{ id: string; planRowId: string }>;
  // The entry's trip, and whether the bank row took it (it had none).
  trip: { id: string; addedBy: string; bankTook: boolean } | null;
}

export interface BankBefore {
  categoryId: string | null;
  note: string | null;
}

export type MoveRecord = { id: string; entry_id: string; bank_entry_id: string; entry_snapshot_json: string; bank_before_json: string; carried_json: string };

// The statements that put a moved entry back whole, with everything that went
// to the bank row (split, plan links, trip, a sent purchase), and close the
// move. Its Undo also gives the bank row its category and note back; an
// import rollback that removes the bank row leaves that to the removal.
// Every statement carries "unlisted move rollback: ..." or its Undo's own SQL.
export async function buildMoveRestoreStatements(db: D1Database, move: MoveRecord, mode: "undo" | "rollback") {
  const household = DEFAULT_HOUSEHOLD_ID;
  const snapshot = JSON.parse(move.entry_snapshot_json) as Row;
  const before = JSON.parse(move.bank_before_json) as BankBefore;
  const carried = JSON.parse(move.carried_json) as Carried;
  const tag = (what: string) => (mode === "rollback" ? `/* unlisted move rollback: ${what} */ ` : "");
  // The columns come from the saved row itself, never from a request.
  const columns = Object.keys(snapshot).filter((column) => /^[a-z][a-z0-9_]*$/.test(column));
  const entryId = move.entry_id;
  const bankEntryId = move.bank_entry_id;
  const followBack = await buildIntakeFollowBackStatements(db, [entryId]);
  return [
    db.prepare(`${tag("entry")}INSERT INTO transactions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...columns.map((column) => snapshot[column] ?? null)),
    ...carried.splitExpenseIds.map((id) => db
      .prepare(`${tag("split")}UPDATE split_expenses SET linked_transaction_id = ? WHERE household_id = ? AND id = ? AND linked_transaction_id = ?`)
      .bind(entryId, household, id, bankEntryId)),
    ...carried.planLinkIds.map((id) => db.prepare(`${tag("plan link")}UPDATE monthly_plan_entry_links SET transaction_id = ? WHERE id = ? AND transaction_id = ?`).bind(entryId, id, bankEntryId)),
    ...(carried.droppedPlanLinks ?? []).map((link) => db
      .prepare(`${tag("plan link")}INSERT OR IGNORE INTO monthly_plan_entry_links (id, monthly_plan_row_id, transaction_id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM monthly_plan_rows WHERE id = ?)`)
      .bind(link.id, link.planRowId, entryId, link.planRowId)),
    ...(carried.trip?.bankTook
      ? [db.prepare(`${tag("trip")}DELETE FROM trip_event_entries WHERE household_id = ? AND transaction_id = ? AND trip_event_id = ?`).bind(household, bankEntryId, carried.trip.id)]
      : []),
    ...(carried.trip
      ? [db.prepare(`${tag("trip")}
          INSERT INTO trip_event_entries (transaction_id, trip_event_id, household_id, added_by)
          SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM trip_events WHERE id = ?)
          ON CONFLICT (transaction_id) DO NOTHING
        `).bind(entryId, carried.trip.id, household, carried.trip.addedBy, carried.trip.id)]
      : []),
    ...(mode === "undo"
      ? [db.prepare("UPDATE transactions SET category_id = ?, note = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
        .bind(before.categoryId, before.note, household, bankEntryId)]
      : []),
    ...followBack,
    db.prepare(`${tag("closed")}UPDATE unlisted_entry_moves SET undone_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ? AND undone_at IS NULL`).bind(household, move.id),
    mode === "undo"
      ? buildAuditEventStatement(db, {
        entityType: "transaction",
        entityId: entryId,
        action: "entry_move_to_bank_row_undone",
        detail: `Put ${String(snapshot.description)} back on its own account, as before the move.`
      })
      : buildAuditEventStatement(db, {
        entityType: "transaction",
        entityId: entryId,
        action: "entry_restored_by_import_rollback",
        detail: `Restored ${String(snapshot.description)}, which had been moved onto a row of the import being rolled back.`
      })
  ];
}

/**
 * For an import rollback (rollbackImportBatch): every open move into a row of
 * that import is put back before the rollback removes the row, in the
 * rollback's own batch, so the purchase is never lost. A move whose entry is
 * somehow back in the ledger already needs nothing. Reads tolerate the table
 * missing (nothing was ever moved).
 */
export async function buildUnlistedMoveRollbackRestore(db: D1Database, importId: string) {
  const statements: D1PreparedStatement[] = [];
  const months = new Set<string>();
  let moves: MoveRecord[];
  try {
    moves = (await db
      .prepare(`
        SELECT m.id, m.entry_id, m.bank_entry_id, m.entry_snapshot_json, m.bank_before_json, m.carried_json
        FROM unlisted_entry_moves AS m
        INNER JOIN transactions AS bank ON bank.id = m.bank_entry_id AND bank.household_id = m.household_id
        WHERE m.household_id = ? AND m.undone_at IS NULL AND bank.import_id = ?
          AND NOT EXISTS (SELECT 1 FROM transactions AS back WHERE back.id = m.entry_id)
        ORDER BY m.created_at, m.id
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, importId)
      .all<MoveRecord>()).results;
  } catch {
    return { statements, months };
  }
  for (const move of moves) {
    statements.push(...await buildMoveRestoreStatements(db, move, "rollback"));
    const date = (JSON.parse(move.entry_snapshot_json) as Row).transaction_date;
    if (typeof date === "string") months.add(date.slice(0, 7));
  }
  return { statements, months };
}

// "Move to {account}" for an entry not in any bank file (DOMAIN.md "Not In
// Any Bank File", Check my books). The entry a statement of its own account
// did not list is merged into the bank's own row of the same purchase on
// another account: the bank row takes the entry's category, note (when it
// has none), trip, split and plan link, and the entry is removed. Its Undo
// puts both back as they were.
//
// All-or-nothing (docs/code-spec.md "Persistence Atomicity Contract"): the
// entry is judged again by the check's own rule (the same one bank row, still
// clear) and every link is read first; then the move record, the carries, the
// bank row's update, the removal, the audit event and the month refresh
// markers commit in one db.batch(). A split's settled facts never change: the
// amounts are equal, so only its link moves (a bank link stays editable on a
// settled split, split-settlement-lock.ts), and the lock check refuses
// anything else in its own words before any write.
import { buildAuditEventStatement } from "./app-repository-audit";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildIntakeFollowBackStatements, buildIntakeFollowStatements } from "./app-repository-assistant-intake-follow";
import { buildMonthlySnapshotRefreshMarkers, refreshMonthlySnapshotsAfterWrite } from "./app-repository-snapshots";
import { buildTripEventCarryStatements } from "./app-repository-trip-events";
import { loadUnlistedEntryAssessment } from "./ledger-checkup/loader";
import { assertSplitSettlementUnchanged } from "./split-settlement-lock";

export class UnlistedEntryMoveError extends Error {}

const STALE = "This entry has changed since the check. Check again.";
const ID_PATTERN = /^[A-Za-z0-9_:.-]{1,120}$/;

const ensuredDatabases = new WeakSet<D1Database>();
async function ensureMovesTable(db: D1Database) {
  if (ensuredDatabases.has(db)) return;
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS unlisted_entry_moves (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      bank_entry_id TEXT NOT NULL,
      entry_snapshot_json TEXT NOT NULL,
      bank_before_json TEXT NOT NULL,
      carried_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      undone_at TEXT
    )
  `).run();
  ensuredDatabases.add(db);
}

// What moved with the entry, so its Undo moves exactly that back.
interface Carried {
  splitExpenseIds: string[];
  planLinkIds: string[];
  // Plan links the bank row already had for the same plan line: they go with
  // the removed entry and come back with it.
  droppedPlanLinks?: Array<{ id: string; planRowId: string }>;
  // The entry's trip, and whether the bank row took it (it had none).
  trip: { id: string; addedBy: string; bankTook: boolean } | null;
}

interface BankBefore {
  categoryId: string | null;
  note: string | null;
}

type Row = Record<string, unknown>;

function readId(value: unknown) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new UnlistedEntryMoveError(STALE);
  }
  return value;
}

export async function moveUnlistedEntry(db: D1Database, input: { entryId: unknown; bankEntryId: unknown }) {
  const entryId = readId(input.entryId);
  const bankEntryId = readId(input.bankEntryId);
  const household = DEFAULT_HOUSEHOLD_ID;

  // ---- Read and check -----------------------------------------------------
  const { assessment, accountNames } = await loadUnlistedEntryAssessment(db, entryId);
  if (!assessment?.candidate || assessment.candidate.id !== bankEntryId) {
    throw new UnlistedEntryMoveError(STALE);
  }
  const [entryRows, bankRows, splitRows, bankSplitRows, planRows, bankPlanRows, tripRows, heldRows] = await db.batch([
    db.prepare("SELECT * FROM transactions WHERE household_id = ? AND id = ?").bind(household, entryId),
    db.prepare("SELECT id, account_id, transaction_date, description, category_id, note FROM transactions WHERE household_id = ? AND id = ?").bind(household, bankEntryId),
    db.prepare("SELECT id FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ? AND deleted_at IS NULL").bind(household, entryId),
    db.prepare("SELECT id FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ? AND deleted_at IS NULL").bind(household, bankEntryId),
    db.prepare("SELECT id, monthly_plan_row_id FROM monthly_plan_entry_links WHERE transaction_id = ?").bind(entryId),
    db.prepare("SELECT monthly_plan_row_id FROM monthly_plan_entry_links WHERE transaction_id = ?").bind(bankEntryId),
    db.prepare("SELECT transaction_id, trip_event_id, added_by FROM trip_event_entries WHERE household_id = ? AND transaction_id IN (?, ?)").bind(household, entryId, bankEntryId),
    // A settle-up payment, a settlement check or a transfer link holds the
    // entry as money moved, not as a purchase: never merged.
    db.prepare(`
      SELECT 1 AS held FROM split_settlements WHERE linked_transaction_id = ?1 AND deleted_at IS NULL
      UNION ALL SELECT 1 FROM split_settlement_checkpoints WHERE matched_transaction_id = ?1
      UNION ALL SELECT 1 FROM split_settlement_checkpoint_matches WHERE transaction_id = ?1
      UNION ALL SELECT 1 FROM import_transfer_links WHERE transaction_id = ?1 OR counterpart_transaction_id = ?1
      LIMIT 1`).bind(entryId)
  ]).then((results) => results.map((result) => (result.results ?? []) as Row[]));
  const snapshot = entryRows[0];
  const bank = bankRows[0];
  // The bank row's own split stays its own: two splits would count it twice.
  if (!snapshot || !bank || heldRows.length || (splitRows.length && bankSplitRows.length)) {
    throw new UnlistedEntryMoveError(STALE);
  }
  for (const split of splitRows) {
    // Equal amounts: only the link moves. The lock check refuses anything else.
    await assertSplitSettlementUnchanged(db, { recordKind: "expense", recordId: String(split.id), next: (current) => current, subject: "linked entry" });
  }
  const bankPlanRowIds = new Set(bankPlanRows.map((row) => String(row.monthly_plan_row_id)));
  const planLinkIds = planRows.filter((row) => !bankPlanRowIds.has(String(row.monthly_plan_row_id))).map((row) => String(row.id));
  const entryTrip = tripRows.find((row) => row.transaction_id === entryId);
  const bankTrip = tripRows.find((row) => row.transaction_id === bankEntryId);
  const carried: Carried = {
    splitExpenseIds: splitRows.map((row) => String(row.id)),
    planLinkIds,
    droppedPlanLinks: planRows.filter((row) => bankPlanRowIds.has(String(row.monthly_plan_row_id))).map((row) => ({ id: String(row.id), planRowId: String(row.monthly_plan_row_id) })),
    trip: entryTrip ? { id: String(entryTrip.trip_event_id), addedBy: String(entryTrip.added_by ?? "person"), bankTook: !bankTrip } : null
  };
  const before: BankBefore = { categoryId: (bank.category_id as string | null) ?? null, note: (bank.note as string | null) ?? null };
  const entryDate = String(snapshot.transaction_date);
  const bankDate = String(bank.transaction_date);
  const bankAccount = accountNames.get(String(bank.account_id)) ?? "another account";
  const entryAccount = accountNames.get(String(snapshot.account_id)) ?? "its account";
  const pair = [{ removedEntryId: entryId, survivorEntryId: bankEntryId }];
  const [tripCarry, intakeFollow] = await Promise.all([buildTripEventCarryStatements(db, pair), buildIntakeFollowStatements(db, pair)]);
  await ensureMovesTable(db);

  // ---- Write, all or nothing ----------------------------------------------
  const moveId = `move-${crypto.randomUUID()}`;
  const months = [entryDate.slice(0, 7), bankDate.slice(0, 7)];
  await db.batch([
    db.prepare(`
      INSERT INTO unlisted_entry_moves (id, household_id, entry_id, bank_entry_id, entry_snapshot_json, bank_before_json, carried_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(moveId, household, entryId, bankEntryId, JSON.stringify(snapshot), JSON.stringify(before), JSON.stringify(carried)),
    ...carried.splitExpenseIds.map((id) => db
      .prepare("UPDATE split_expenses SET linked_transaction_id = ? WHERE household_id = ? AND id = ? AND linked_transaction_id = ?")
      .bind(bankEntryId, household, id, entryId)),
    ...planLinkIds.map((id) => db.prepare("UPDATE monthly_plan_entry_links SET transaction_id = ? WHERE id = ? AND transaction_id = ?").bind(bankEntryId, id, entryId)),
    ...tripCarry,
    db.prepare(`
      UPDATE transactions
      SET category_id = COALESCE(?, category_id),
          note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note END,
          updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ? AND id = ?
    `).bind(snapshot.category_id ?? null, snapshot.note ?? null, household, bankEntryId),
    db.prepare(`
      DELETE FROM transactions
      WHERE household_id = ? AND id = ? AND import_id IS NULL AND bank_certification_status = 'provisional' AND transfer_group_id IS NULL
    `).bind(household, entryId),
    // After the removal: a sent purchase follows its entry to the bank row.
    ...intakeFollow,
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: entryId,
      action: "entry_moved_to_bank_row",
      detail: `Moved ${String(snapshot.description)} from ${entryAccount} to ${bankAccount}'s row ${String(bank.description)}: ${entryAccount}'s statement did not list it. Its category, note, trip and split went with it.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { moveId, entryId, bankEntryId, accountName: bankAccount };
}

export async function undoUnlistedEntryMove(db: D1Database, input: { moveId: unknown }) {
  const moveId = readId(input.moveId);
  const household = DEFAULT_HOUSEHOLD_ID;
  await ensureMovesTable(db);
  const move = await db
    .prepare("SELECT entry_id, bank_entry_id, entry_snapshot_json, bank_before_json, carried_json FROM unlisted_entry_moves WHERE household_id = ? AND id = ? AND undone_at IS NULL")
    .bind(household, moveId)
    .first<{ entry_id: string; bank_entry_id: string; entry_snapshot_json: string; bank_before_json: string; carried_json: string }>();
  const nothing = "There is nothing to undo here any more.";
  if (!move) {
    throw new UnlistedEntryMoveError(nothing);
  }
  const [present, bank] = await Promise.all([
    db.prepare("SELECT id FROM transactions WHERE id = ?").bind(move.entry_id).first(),
    db.prepare("SELECT transaction_date FROM transactions WHERE household_id = ? AND id = ?").bind(household, move.bank_entry_id).first<{ transaction_date: string }>()
  ]);
  if (present || !bank) {
    throw new UnlistedEntryMoveError(nothing);
  }
  const snapshot = JSON.parse(move.entry_snapshot_json) as Row;
  const before = JSON.parse(move.bank_before_json) as BankBefore;
  const carried = JSON.parse(move.carried_json) as Carried;
  // The columns come from the saved row itself, never from a request.
  const columns = Object.keys(snapshot).filter((column) => /^[a-z][a-z0-9_]*$/.test(column));
  const entryId = move.entry_id;
  const bankEntryId = move.bank_entry_id;
  const months = [String(snapshot.transaction_date).slice(0, 7), bank.transaction_date.slice(0, 7)];
  const followBack = await buildIntakeFollowBackStatements(db, [entryId]);
  await db.batch([
    db.prepare(`INSERT INTO transactions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...columns.map((column) => snapshot[column] ?? null)),
    ...carried.splitExpenseIds.map((id) => db
      .prepare("UPDATE split_expenses SET linked_transaction_id = ? WHERE household_id = ? AND id = ? AND linked_transaction_id = ?")
      .bind(entryId, household, id, bankEntryId)),
    ...carried.planLinkIds.map((id) => db.prepare("UPDATE monthly_plan_entry_links SET transaction_id = ? WHERE id = ? AND transaction_id = ?").bind(entryId, id, bankEntryId)),
    ...(carried.droppedPlanLinks ?? []).map((link) => db
      .prepare("INSERT OR IGNORE INTO monthly_plan_entry_links (id, monthly_plan_row_id, transaction_id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM monthly_plan_rows WHERE id = ?)")
      .bind(link.id, link.planRowId, entryId, link.planRowId)),
    ...(carried.trip?.bankTook
      ? [db.prepare("DELETE FROM trip_event_entries WHERE household_id = ? AND transaction_id = ? AND trip_event_id = ?").bind(household, bankEntryId, carried.trip.id)]
      : []),
    ...(carried.trip
      ? [db.prepare(`
          INSERT INTO trip_event_entries (transaction_id, trip_event_id, household_id, added_by)
          SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM trip_events WHERE id = ?)
          ON CONFLICT (transaction_id) DO NOTHING
        `).bind(entryId, carried.trip.id, household, carried.trip.addedBy, carried.trip.id)]
      : []),
    db.prepare("UPDATE transactions SET category_id = ?, note = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
      .bind(before.categoryId, before.note, household, bankEntryId),
    ...followBack,
    db.prepare("UPDATE unlisted_entry_moves SET undone_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ? AND undone_at IS NULL").bind(household, moveId),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: entryId,
      action: "entry_move_to_bank_row_undone",
      detail: `Put ${String(snapshot.description)} back on its own account, as before the move.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { moveId, entryId, bankEntryId };
}

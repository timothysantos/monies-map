// Habits fill in a bank file's new entries (owner decision, 2026-12-17;
// AGENTS.md "Habits fill in imports"; DOMAIN.md "Done for you"). After an
// import is saved, the page asks once (POST /api/ask/done/fill-import). Each
// entry that commit CREATED and recorded as a candidate
// (import-fill-in-candidates.ts: an expense in a catch-all category the
// person did not choose) gets its shop's confirmed category habit and, when
// it is not on Splits, its confirmed split habit (importFillInRefusal in
// ask-habits.ts). No AI: the same counted habits Settings lists, behind the
// same "Let Ask handle safe things" switch.
//
// It runs as its own request, never inside the commit's: D1 allows a Worker
// invocation about 1,000 queries, and the commit may already use hundreds.
// One import's fill-ins, their "Done for you" lines, the import's own line,
// the commands' audit events and the month refresh markers commit in ONE
// db.batch() of at most FILL_IN_MAX_STATEMENTS statements; a file that would
// need more (or has more than IMPORT_FILL_IN_MAX eligible entries) gets none.
// A failure fills in nothing and leaves the saved import as it was. The
// request is idempotent: the batch records that the import was checked, and
// a second request for it does nothing.
//
// Undo all (undoImportFillIns) is one batch too, bounded the same way: every
// line still as it was filled in is put back. A line changed since (a
// category the person picked, a split taken off, moved to another group,
// given another share, or in a settled period) is skipped and keeps its own
// Undo. Each habit followed counts an override, once. Afterwards the group
// reads as undone.

import {
  habitConfidence,
  importFillInRefusal,
  importFillInTooMany
} from "../domain/ask-habits";
import { planEntryHabits, shareLabel, type HabitPlan } from "../domain/ask-habit-plan";
import { DEFAULT_HOUSEHOLD_ID } from "../domain/app-repository-constants";
import { buildAuditEventStatement } from "../domain/app-repository-audit";
import { buildEntryCategoryChangeStatements } from "../domain/app-repository-entry-commands";
import {
  buildSplitExpenseArchiveWrites,
  planEntriesToSplits
} from "../domain/app-repository-splits";
import {
  buildMonthlySnapshotRefreshMarkers,
  refreshMonthlySnapshotsAfterWrite
} from "../domain/app-repository-snapshots";
import {
  loadAskHabits,
  loadAskHandlesSafeThings,
  recordHabitOverride
} from "../domain/app-repository-ask-habits";
import { FILL_IN_CANDIDATES_ACTION, fillInCandidatesEntityId } from "../domain/import-fill-in-candidates";
import { loadSharePeople } from "../domain/pages/split-suggestion";
import { splitPayerForEntry } from "../domain/split-payer";
import { todayInAppTimeZone } from "../lib/app-calendar";
import {
  DONE_LOG_ACTIONS,
  DONE_LOG_ENTITY,
  UndoRefused
} from "./ask-auto-apply";

// One batch stays well under D1's ~1,000 queries per Worker invocation, with
// room for the request's reads.
export const FILL_IN_MAX_STATEMENTS = 450;
const CHECKED_ACTION = "ask_auto_import_checked";

// D1 binds at most 100 values per statement.
const ID_CHUNK = 90;

function chunked<T>(items: T[], size = ID_CHUNK) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

export class FillInRefused extends Error {}

interface CandidateRow {
  id: string;
  description: string;
  entry_type: string;
  currency: string;
  external_reference: string | null;
  transaction_date: string;
  category_name: string | null;
  entry_owner_id: string | null;
  wallet_owner_id: string | null;
  wallet_is_joint: number | null;
  on_splits: number;
}

async function loadCandidates(db: D1Database, importId: string, entryIds: string[]) {
  const found: CandidateRow[] = [];
  for (const chunk of chunked(entryIds)) {
    const result = await db
      .prepare(`
        SELECT
          transactions.id, transactions.description, transactions.entry_type, transactions.currency,
          transactions.external_reference, transactions.transaction_date,
          categories.name AS category_name,
          transactions.owner_person_id AS entry_owner_id,
          accounts.owner_person_id AS wallet_owner_id,
          accounts.is_joint AS wallet_is_joint,
          EXISTS (
            SELECT 1 FROM split_expenses
            WHERE split_expenses.household_id = transactions.household_id
              AND split_expenses.linked_transaction_id = transactions.id
              AND split_expenses.deleted_at IS NULL
          ) AS on_splits
        FROM transactions
        INNER JOIN accounts ON accounts.id = transactions.account_id
        LEFT JOIN categories ON categories.id = transactions.category_id
        WHERE transactions.household_id = ? AND transactions.import_id = ?
          AND transactions.id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, importId, ...chunk)
      .all<CandidateRow>();
    found.push(...result.results);
  }
  return found;
}

export interface ImportFillInSummary {
  groupId: string;
  entryCount: number;
  categoryCount: number;
  splitCount: number;
}

interface PlannedEntry {
  row: CandidateRow;
  payerPersonId: string | null;
  plan: HabitPlan;
}

// The batch's first statement: it fails the whole batch (malformed JSON)
// when the import was already checked, so two racing requests fill in once.
function notCheckedGuard(db: D1Database, importId: string) {
  return db
    .prepare(`
      SELECT json('{' || id) AS checked FROM audit_events
      WHERE household_id = ? AND entity_type = ? AND action = ? AND entity_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, CHECKED_ACTION, importId);
}

function checkedEvent(db: D1Database, importId: string, filled: number) {
  return buildAuditEventStatement(db, {
    entityType: DONE_LOG_ENTITY,
    entityId: importId,
    action: CHECKED_ACTION,
    detail: JSON.stringify({ importId, filled })
  });
}

// Fills in what the habits say about one saved import's new entries.
// Returns what was filled in, or null when nothing was (the switch is off,
// nothing eligible, too many, already checked, or the batch failed).
// Throws FillInRefused only for an import that is not this household's
// saved one.
export async function applyHabitsToImport(db: D1Database, importId: string): Promise<ImportFillInSummary | null> {
  const [importRow, candidatesRow, checked] = await Promise.all([
    db.prepare("SELECT source_label FROM imports WHERE household_id = ? AND id = ? AND status = 'completed'")
      .bind(DEFAULT_HOUSEHOLD_ID, importId)
      .first<{ source_label: string }>(),
    db.prepare("SELECT detail FROM audit_events WHERE household_id = ? AND entity_type = ? AND action = ? AND entity_id = ? LIMIT 1")
      .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, FILL_IN_CANDIDATES_ACTION, fillInCandidatesEntityId(importId))
      .first<{ detail: string }>(),
    db.prepare("SELECT 1 AS found FROM audit_events WHERE household_id = ? AND entity_type = ? AND action = ? AND entity_id = ? LIMIT 1")
      .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, CHECKED_ACTION, importId)
      .first()
  ]);
  if (!importRow) throw new FillInRefused("That import was not found.");
  if (checked || !candidatesRow) return null;

  try {
    let entryIds: string[] = [];
    try {
      const detail = JSON.parse(candidatesRow.detail) as { entryIds?: unknown };
      entryIds = Array.isArray(detail.entryIds) ? detail.entryIds.filter((id): id is string => typeof id === "string") : [];
    } catch {
      entryIds = [];
    }
    const planned = entryIds.length ? await planImportFillIns(db, importId, entryIds) : null;
    const built = planned?.length && !importFillInTooMany(planned.length)
      ? await buildFillInStatements(db, importId, importRow.source_label, planned)
      : null;
    if (!built || built.statements.length + 2 > FILL_IN_MAX_STATEMENTS) {
      // Nothing to fill in, or too much for one batch: none, and checked.
      await db.batch([notCheckedGuard(db, importId), checkedEvent(db, importId, 0)]);
      return null;
    }
    await db.batch([notCheckedGuard(db, importId), ...built.statements, checkedEvent(db, importId, built.summary.entryCount)]);
    await refreshMonthlySnapshotsAfterWrite(db, built.months);
    return built.summary;
  } catch (error) {
    // Nothing was filled in; the import is saved as it was. No entry text.
    console.error("Habits could not fill in the import", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

async function planImportFillIns(db: D1Database, importId: string, entryIds: string[]): Promise<PlannedEntry[] | null> {
  const today = todayInAppTimeZone();
  // One trip: the switch and the habits together.
  const [settingOn, { available, habits }] = await Promise.all([loadAskHandlesSafeThings(db), loadAskHabits(db)]);
  if (!settingOn || !available || !habits.some((habit) => habit.kind !== "alias" && habitConfidence(habit, today) === "high")) return null;
  const [candidates, categories, groups, sharePeople] = await Promise.all([
    loadCandidates(db, importId, entryIds),
    db.prepare("SELECT name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ name: string }>(),
    db.prepare("SELECT id, group_name, currency FROM split_groups WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; group_name: string; currency: string | null }>(),
    loadSharePeople(db)
  ]);
  const categoryNames = categories.results.map((category) => category.name);
  const planGroups = groups.results.map((group) => ({ id: group.id, name: group.group_name, currency: (group.currency || "SGD").toUpperCase() }));
  const planned: PlannedEntry[] = [];
  for (const row of candidates) {
    const payerPersonId = splitPayerForEntry({
      entryOwnerPersonId: row.entry_owner_id,
      walletOwnerPersonId: row.wallet_owner_id,
      walletIsJoint: Boolean(row.wallet_is_joint)
    }).payerPersonId;
    const plan = planEntryHabits({
      entry: {
        id: row.id,
        description: row.description,
        entryType: row.entry_type,
        currency: (row.currency || "SGD").toUpperCase(),
        categoryName: row.category_name,
        payerPersonId,
        onSplits: Boolean(row.on_splits)
      },
      habits,
      categoryNames,
      sharePeople,
      groups: planGroups,
      today
    });
    const allowed = (confidence: "high" | "suggest") => importFillInRefusal({
      settingOn: true,
      entry: { createdByImport: true, externalReference: row.external_reference, entryType: row.entry_type, categoryName: row.category_name },
      confidence
    }) === null;
    const category = plan.category && allowed(plan.category.confidence) ? plan.category : null;
    const split = plan.split && allowed(plan.split.confidence) ? plan.split : null;
    if (category || split) planned.push({ row, payerPersonId, plan: { category, split } });
  }
  return planned;
}

async function buildFillInStatements(db: D1Database, importId: string, label: string, planned: PlannedEntry[]) {
  const categories = await db.prepare("SELECT id, name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; name: string }>();
  const categoryIdByName = new Map(categories.results.map((category) => [category.name, category.id]));
  // Splits first, then the categories: each new split is written with the
  // entry's Other and follows the entry to its new category by the same
  // rule an entry's category change always uses.
  const splitPlan = await planEntriesToSplits(db, planned.flatMap(({ row, plan }) => plan.split ? [{
    entryId: row.id,
    splitGroupId: plan.split.groupId,
    payerShareBasisPoints: plan.split.payerShareBasisPoints
  }] : []));
  const splitByEntry = new Map(splitPlan.added.map((added) => [added.entryId, added.splitExpenseId]));
  const categoryChanges = planned.flatMap(({ row, plan }) => plan.category && row.category_name ? [{
    entryId: row.id,
    fromCategoryName: row.category_name,
    categoryName: plan.category.to
  }] : []);

  const groupId = `done-group-${crypto.randomUUID()}`;
  const lines: Array<Record<string, unknown>> = [];
  const filledEntries = new Set<string>();
  for (const { row, payerPersonId, plan } of planned) {
    if (plan.category && row.category_name) {
      filledEntries.add(row.id);
      lines.push({ doneId: `done-${crypto.randomUUID()}`, kind: "category", entryId: row.id, description: row.description, summary: `Category set to ${plan.category.to}`, from: plan.category.from, to: plan.category.to, habitId: plan.category.habitId, groupId });
    }
    const splitExpenseId = splitByEntry.get(row.id);
    if (plan.split && splitExpenseId) {
      filledEntries.add(row.id);
      const where = plan.split.groupName ? ` in ${plan.split.groupName}` : "";
      lines.push({
        doneId: `done-${crypto.randomUUID()}`, kind: "split", entryId: row.id, description: row.description,
        summary: `Added to splits ${shareLabel(plan.split.payerShareBasisPoints)} with ${plan.split.otherPersonName}${where}`,
        splitExpenseId, habitId: plan.split.habitId, groupId,
        // What was written, so Undo all leaves a split changed since.
        splitGroupId: plan.split.groupId, payerPersonId, payerShareBasisPoints: plan.split.payerShareBasisPoints
      });
    }
  }
  if (!lines.length) return null;
  const summary: ImportFillInSummary = {
    groupId,
    entryCount: filledEntries.size,
    categoryCount: categoryChanges.length,
    splitCount: splitPlan.added.length
  };
  const months = [...new Set([
    ...splitPlan.months,
    ...planned.filter(({ row }) => filledEntries.has(row.id)).map(({ row }) => row.transaction_date.slice(0, 7))
  ])].sort();
  const statements = [
    ...splitPlan.statements,
    ...(categoryChanges.length ? buildEntryCategoryChangeStatements(db, categoryChanges, categoryIdByName) : []),
    ...(splitPlan.added.length ? [buildAuditEventStatement(db, {
      entityType: "split_expense",
      entityId: splitPlan.added[0].splitExpenseId,
      action: "split_expenses_added_habit",
      detail: `Added ${splitPlan.added.length} ${splitPlan.added.length === 1 ? "entry" : "entries"} from an import to Splits with their usual split.`
    })] : []),
    ...(categoryChanges.length ? [buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: categoryChanges[0].entryId,
      action: "entries_category_updated",
      detail: `Filled in the usual category of ${categoryChanges.length} ${categoryChanges.length === 1 ? "entry" : "entries"} from an import.`
    })] : []),
    // The Done for you log: the import's own line, then each change.
    buildAuditEventStatement(db, {
      entityType: DONE_LOG_ENTITY,
      entityId: importId,
      action: DONE_LOG_ACTIONS.importApplied,
      detail: JSON.stringify({ importId, label, ...summary })
    }),
    ...lines.map((line) => buildAuditEventStatement(db, {
      entityType: DONE_LOG_ENTITY,
      entityId: String(line.entryId),
      action: DONE_LOG_ACTIONS.applied,
      detail: JSON.stringify(line)
    })),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ];
  return { statements, months, summary };
}

interface LineDetail {
  doneId: string;
  kind: "category" | "split";
  entryId: string;
  from?: string | null;
  to?: string | null;
  splitExpenseId?: string;
  habitId?: string;
  groupId?: string;
  splitGroupId?: string | null;
  payerPersonId?: string | null;
  payerShareBasisPoints?: number;
}

// Undo all for one import's fill-ins (see the top of this file).
export async function undoImportFillIns(db: D1Database, groupId: string): Promise<{ undone: true; id: string; undoneCount: number }> {
  const [group, groupUndone, applied, undone] = await Promise.all([
    db.prepare(`
        SELECT entity_id FROM audit_events
        WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.groupId') = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, DONE_LOG_ACTIONS.importApplied, groupId)
      .first<{ entity_id: string }>(),
    db.prepare(`
        SELECT 1 AS found FROM audit_events
        WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.groupId') = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, DONE_LOG_ACTIONS.importUndone, groupId)
      .first(),
    db.prepare(`
        SELECT detail FROM audit_events
        WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.groupId') = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, DONE_LOG_ACTIONS.applied, groupId)
      .all<{ detail: string }>(),
    db.prepare(`
        SELECT json_extract(detail, '$.doneId') AS done_id FROM audit_events
        WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.groupId') = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, DONE_LOG_ACTIONS.undone, groupId)
      .all<{ done_id: string }>()
  ]);
  if (!group) throw new UndoRefused("That action was not found.");
  const undoneIds = new Set(undone.results.map((row) => row.done_id));
  const live = applied.results
    .map((row) => JSON.parse(row.detail) as LineDetail)
    .filter((line) => !undoneIds.has(line.doneId));
  if (groupUndone || !live.length) throw new UndoRefused("That was already undone.");

  const categoryLines = live.filter((line) => line.kind === "category" && line.from && line.to);
  const splitLines = live.filter((line) => line.kind === "split" && line.splitExpenseId);
  const [categories, entries, splits] = await Promise.all([
    db.prepare("SELECT id, name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; name: string }>(),
    loadEntryCategories(db, categoryLines.map((line) => line.entryId)),
    loadSplitsForUndo(db, splitLines.map((line) => line.splitExpenseId as string))
  ]);
  const categoryIdByName = new Map(categories.results.map((category) => [category.name, category.id]));
  const revertCategories = categoryLines.filter((line) => {
    const entry = entries.get(line.entryId);
    return entry && entry.category_name === line.to && categoryIdByName.has(line.from as string);
  });
  const removeSplits = splitLines.filter((line) => {
    const split = splits.get(line.splitExpenseId as string);
    return split && splitUnchangedSince(split, line);
  });
  const reverted = [...revertCategories, ...removeSplits];

  const removal = buildSplitExpenseArchiveWrites(db, removeSplits.map((line) => splits.get(line.splitExpenseId as string)!));
  const months = [...new Set([
    ...removal.months,
    ...revertCategories.map((line) => entries.get(line.entryId)!.transaction_date.slice(0, 7))
  ])].sort();
  const statements = [
    ...removal.statements,
    ...(revertCategories.length ? buildEntryCategoryChangeStatements(db, revertCategories.map((line) => ({
      entryId: line.entryId,
      fromCategoryName: line.to as string,
      categoryName: line.from as string
    })), categoryIdByName) : []),
    // The group reads as undone from now on; lines left keep their Undo.
    buildAuditEventStatement(db, {
      entityType: DONE_LOG_ENTITY,
      entityId: group.entity_id,
      action: DONE_LOG_ACTIONS.importUndone,
      detail: JSON.stringify({ groupId, undoneCount: reverted.length })
    }),
    ...reverted.map((line) => buildAuditEventStatement(db, {
      entityType: DONE_LOG_ENTITY,
      entityId: line.entryId,
      action: DONE_LOG_ACTIONS.undone,
      detail: JSON.stringify({ doneId: line.doneId, kind: line.kind, entryId: line.entryId, groupId })
    })),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ];
  // The fill-in's own batch was capped, and putting it back takes no more
  // statements; this only guards against a log that was not.
  if (statements.length > FILL_IN_MAX_STATEMENTS) throw new UndoRefused("That could not be undone.");
  await db.batch(statements);
  await refreshMonthlySnapshotsAfterWrite(db, months);
  for (const habitId of new Set(reverted.map((line) => line.habitId).filter((id): id is string => Boolean(id)))) {
    const separator = habitId.indexOf(":");
    await recordHabitOverride(db, habitId.slice(0, separator) as "category" | "split", habitId.slice(separator + 1));
  }
  return { undone: true, id: groupId, undoneCount: reverted.length };
}

async function loadEntryCategories(db: D1Database, entryIds: string[]) {
  const found = new Map<string, { category_name: string | null; transaction_date: string }>();
  for (const chunk of chunked(entryIds)) {
    const result = await db
      .prepare(`
        SELECT transactions.id, transactions.transaction_date, categories.name AS category_name
        FROM transactions LEFT JOIN categories ON categories.id = transactions.category_id
        WHERE transactions.household_id = ? AND transactions.id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<{ id: string; category_name: string | null; transaction_date: string }>();
    for (const row of result.results) found.set(row.id, row);
  }
  return found;
}

type UndoSplit = {
  id: string;
  split_group_id: string | null;
  group_name: string | null;
  description: string;
  total_amount_minor: number;
  currency: string | null;
  linked_date: string | null;
  payer_person_id: string;
  payer_share_basis_points: number | null;
  // In an active simplified settlement or a closed group batch: deleting it
  // would change a settled amount (split-settlement-lock.ts).
  locked: number;
};

// Every active split with its payer's share and whether a settlement holds
// it, in one read per 90 splits (never one lock check per split).
async function loadSplitsForUndo(db: D1Database, splitIds: string[]) {
  const found = new Map<string, UndoSplit>();
  for (const chunk of chunked(splitIds)) {
    const result = await db
      .prepare(`
        SELECT split_expenses.id, split_expenses.split_group_id, split_groups.group_name, split_expenses.description,
          split_expenses.total_amount_minor, split_expenses.currency, transactions.transaction_date AS linked_date,
          split_expenses.payer_person_id,
          (SELECT shares.ratio_basis_points FROM split_expense_shares AS shares
            WHERE shares.split_expense_id = split_expenses.id AND shares.person_id = split_expenses.payer_person_id) AS payer_share_basis_points,
          (
            EXISTS (
              SELECT 1 FROM split_settlement_checkpoint_items AS items
              INNER JOIN split_settlement_checkpoints AS checkpoints ON checkpoints.id = items.checkpoint_id
              WHERE checkpoints.household_id = split_expenses.household_id
                AND items.record_kind = 'expense' AND items.record_id = split_expenses.id
                AND checkpoints.status NOT IN ('reopened', 'voided')
            )
            OR EXISTS (
              SELECT 1 FROM split_batches AS batches
              WHERE batches.id = split_expenses.split_batch_id AND batches.closed_on IS NOT NULL
            )
          ) AS locked
        FROM split_expenses
        LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
        LEFT JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
        WHERE split_expenses.household_id = ? AND split_expenses.deleted_at IS NULL
          AND split_expenses.id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<UndoSplit>();
    for (const row of result.results) found.set(row.id, row);
  }
  return found;
}

// Still the split that was filled in: not settled, in the same group, with
// the same payer and payer's share.
function splitUnchangedSince(split: UndoSplit, line: LineDetail) {
  if (split.locked) return false;
  if (line.splitGroupId !== undefined && (split.split_group_id ?? null) !== (line.splitGroupId ?? null)) return false;
  if (line.payerPersonId && split.payer_person_id !== line.payerPersonId) return false;
  if (line.payerShareBasisPoints !== undefined && split.payer_share_basis_points !== line.payerShareBasisPoints) return false;
  return true;
}

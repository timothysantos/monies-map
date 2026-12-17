// Habits fill in a bank file's new entries (owner decision, 2026-12-17;
// AGENTS.md "Hands-off for safe things"; DOMAIN.md "Done for you"). After an
// import is saved, each entry that commit CREATED, an expense sitting in
// Other, gets its shop's confirmed category habit and, when it is not on
// Splits, its confirmed split habit (importFillInRefusal in ask-habits.ts
// holds the rules). No AI: the same counted habits Settings lists, behind the
// same "Let Ask handle safe things" switch.
//
// All of one import's fill-ins, their "Done for you" lines, one line for the
// import as a whole, the commands' own audit events and the month refresh
// markers commit in ONE db.batch() after the import's own commit. If that
// batch fails nothing is filled in, the import stays exactly as it was, and
// the person sees nothing beyond no fill-ins. More than IMPORT_FILL_IN_MAX
// eligible entries in one file and none are filled in.
//
// Undo all (undoImportFillIns) is one batch too: every line still in place
// is put back through the same statement builders, and each habit it
// followed counts an override, as a single Undo does.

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
  buildSplitExpenseRemovalStatements,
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
import { loadSharePeople } from "../domain/pages/split-suggestion";
import { splitPayerForEntry } from "../domain/split-payer";
import { todayInAppTimeZone } from "../lib/app-calendar";
import {
  DONE_LOG_ACTIONS,
  DONE_LOG_ENTITY,
  UndoRefused,
  type DoneForYouGroup
} from "./ask-auto-apply";

// D1 binds at most 100 values per statement.
const ID_CHUNK = 90;

function chunked<T>(items: T[], size = ID_CHUNK) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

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

async function loadCandidates(db: D1Database, entryIds: string[]) {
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
        WHERE transactions.household_id = ? AND transactions.id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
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
  plan: HabitPlan;
}

// Fills in what the habits say about an import's new entries. `entryIds` are
// the entries the commit's own inserts created (commitImportBatch's
// createdEntryIds). Returns what was filled in, or null when nothing was
// (refused, nothing eligible, too many, or the batch failed). Never throws.
export async function applyHabitsToImport(
  db: D1Database,
  input: { importId: string; sourceLabel: string; entryIds: string[] }
): Promise<ImportFillInSummary | null> {
  try {
    if (!input.entryIds.length) return null;
    const today = todayInAppTimeZone();
    // One trip: the switch and the habits together.
    const [settingOn, { available, habits }] = await Promise.all([loadAskHandlesSafeThings(db), loadAskHabits(db)]);
    if (!settingOn || !available || !habits.some((habit) => habit.kind !== "alias" && habitConfidence(habit, today) === "high")) return null;

    const [candidates, categories, groups, sharePeople] = await Promise.all([
      loadCandidates(db, input.entryIds),
      db.prepare("SELECT id, name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; name: string }>(),
      db.prepare("SELECT id, group_name, currency FROM split_groups WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; group_name: string; currency: string | null }>(),
      loadSharePeople(db)
    ]);
    const categoryIdByName = new Map(categories.results.map((category) => [category.name, category.id]));
    const planGroups = groups.results.map((group) => ({ id: group.id, name: group.group_name, currency: (group.currency || "SGD").toUpperCase() }));

    const planned: PlannedEntry[] = [];
    for (const row of candidates) {
      const plan = planEntryHabits({
        entry: {
          id: row.id,
          description: row.description,
          entryType: row.entry_type,
          currency: (row.currency || "SGD").toUpperCase(),
          categoryName: row.category_name,
          payerPersonId: splitPayerForEntry({
            entryOwnerPersonId: row.entry_owner_id,
            walletOwnerPersonId: row.wallet_owner_id,
            walletIsJoint: Boolean(row.wallet_is_joint)
          }).payerPersonId,
          onSplits: Boolean(row.on_splits)
        },
        habits,
        categoryNames: [...categoryIdByName.keys()],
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
      if (category || split) planned.push({ row, plan: { category, split } });
    }
    if (!planned.length || importFillInTooMany(planned.length)) return null;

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
    for (const { row, plan } of planned) {
      if (plan.category && row.category_name) {
        filledEntries.add(row.id);
        lines.push({ doneId: `done-${crypto.randomUUID()}`, kind: "category", entryId: row.id, description: row.description, summary: `Category set to ${plan.category.to}`, from: plan.category.from, to: plan.category.to, habitId: plan.category.habitId, groupId });
      }
      const splitExpenseId = splitByEntry.get(row.id);
      if (plan.split && splitExpenseId) {
        filledEntries.add(row.id);
        const where = plan.split.groupName ? ` in ${plan.split.groupName}` : "";
        lines.push({ doneId: `done-${crypto.randomUUID()}`, kind: "split", entryId: row.id, description: row.description, summary: `Added to splits ${shareLabel(plan.split.payerShareBasisPoints)} with ${plan.split.otherPersonName}${where}`, splitExpenseId, habitId: plan.split.habitId, groupId });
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
        entityId: input.importId,
        action: DONE_LOG_ACTIONS.importApplied,
        detail: JSON.stringify({ importId: input.importId, label: input.sourceLabel, ...summary })
      }),
      ...lines.map((line) => buildAuditEventStatement(db, {
        entityType: DONE_LOG_ENTITY,
        entityId: String(line.entryId),
        action: DONE_LOG_ACTIONS.applied,
        detail: JSON.stringify(line)
      })),
      ...buildMonthlySnapshotRefreshMarkers(db, months)
    ];
    await db.batch(statements);
    await refreshMonthlySnapshotsAfterWrite(db, months);
    return summary;
  } catch (error) {
    // Nothing was filled in; the import is saved as it was. No entry text.
    console.error("Habits could not fill in the import", error instanceof Error ? error.name : "unknown");
    return null;
  }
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
}

// Undo all for one import's fill-ins: every line not yet undone whose change
// is still in place goes back (a category the person has changed since, or
// a split already taken off, is theirs and stays). All of it, the undone
// lines and the month refresh markers commit in one batch; each habit
// followed then counts an override, once.
export async function undoImportFillIns(db: D1Database, groupId: string): Promise<{ undone: true; id: string; undoneCount: number }> {
  const group = await db
    .prepare(`
      SELECT entity_id FROM audit_events
      WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.groupId') = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, DONE_LOG_ENTITY, DONE_LOG_ACTIONS.importApplied, groupId)
    .first<{ entity_id: string }>();
  if (!group) throw new UndoRefused("That action was not found.");
  const [applied, undone] = await Promise.all([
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
  const undoneIds = new Set(undone.results.map((row) => row.done_id));
  const live = applied.results
    .map((row) => JSON.parse(row.detail) as LineDetail)
    .filter((line) => !undoneIds.has(line.doneId));
  if (!live.length) throw new UndoRefused("That was already undone.");

  const categoryLines = live.filter((line) => line.kind === "category" && line.from && line.to);
  const splitLines = live.filter((line) => line.kind === "split" && line.splitExpenseId);
  const [categories, entries, splits] = await Promise.all([
    db.prepare("SELECT id, name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; name: string }>(),
    loadEntryCategories(db, categoryLines.map((line) => line.entryId)),
    loadActiveSplits(db, splitLines.map((line) => line.splitExpenseId as string))
  ]);
  const categoryIdByName = new Map(categories.results.map((category) => [category.name, category.id]));
  const revertCategories = categoryLines.filter((line) => {
    const entry = entries.get(line.entryId);
    return entry && entry.category_name === line.to && categoryIdByName.has(line.from as string);
  });
  const removeSplits = splitLines.filter((line) => splits.has(line.splitExpenseId as string));
  const reverted = [...revertCategories, ...removeSplits];
  if (!reverted.length) throw new UndoRefused("These were changed since, so there is nothing to undo.");

  const removal = await buildSplitExpenseRemovalStatements(db, removeSplits.map((line) => splits.get(line.splitExpenseId as string)!));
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
    buildAuditEventStatement(db, {
      entityType: DONE_LOG_ENTITY,
      entityId: group.entity_id,
      action: "ask_auto_import_undone",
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

type ActiveSplit = { id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null; linked_date: string | null };

async function loadActiveSplits(db: D1Database, splitIds: string[]) {
  const found = new Map<string, ActiveSplit>();
  for (const chunk of chunked(splitIds)) {
    const result = await db
      .prepare(`
        SELECT split_expenses.id, split_expenses.split_group_id, split_groups.group_name, split_expenses.description,
          split_expenses.total_amount_minor, split_expenses.currency, transactions.transaction_date AS linked_date
        FROM split_expenses
        LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
        LEFT JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
        WHERE split_expenses.household_id = ? AND split_expenses.deleted_at IS NULL
          AND split_expenses.id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<ActiveSplit>();
    for (const row of result.results) found.set(row.id, row);
  }
  return found;
}

export type { DoneForYouGroup };

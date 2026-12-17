// What Ask does by itself, and the "Done for you" log (DOMAIN.md "Done for
// you"; AGENTS.md "AI in Ask"; docs/flows/ask-flow.md "Hands-off").
//
// Ask may apply only the safe set without the person's Save: set a new
// entry's category to the habitual one, add a note from the person's own
// words, add a new entry to Splits with the habitual split. Every one is
// gated by autoApplyRefusal (the setting is on, the entry is new, hand-made
// or from Apple Pay, not imported, not certified, one entry, a
// high-confidence habit), runs through the existing command, and is written
// to the log (an audit event, entity "ask_auto") that Ask lists for 30 days
// with Undo. Undo uses the existing commands too, and counts as an override
// of the habit.
//
// Nothing here throws to its caller: a refused or failed auto action is
// simply not done, and the entry is left as it was.
//
// A saved file's fill-ins (ask-import-fill-in.ts, owner decision 2026-12-17)
// share this log: each line carries its import's groupId, and one
// `ask_auto_import_applied` line stands for the import (loadDoneForYou lists
// it as a group with its lines).

import { autoApplyRefusal, type AskSafeAction } from "../domain/ask-habits";
import {
  planEntryHabits,
  shareLabel,
  type HabitEntryFacts,
  type HabitPlan
} from "../domain/ask-habit-plan";
import { DEFAULT_HOUSEHOLD_ID } from "../domain/app-repository-constants";
import { splitPayerForEntry } from "../domain/split-payer";
import { recordAuditEvent } from "../domain/app-repository-audit";
import { updateEntryCategoryRecord, updateEntryNoteRecord } from "../domain/app-repository-entry-commands";
import { createSplitExpenseFromEntryRecord, deleteSplitExpenseRecord } from "../domain/app-repository-splits";
import {
  loadAskHabits,
  loadAskHandlesSafeThings,
  recordHabitOverride
} from "../domain/app-repository-ask-habits";
import { loadSharePeople } from "../domain/pages/split-suggestion";
import { todayInAppTimeZone } from "../lib/app-calendar";

export const DONE_FOR_YOU_DAYS = 30;
const APPLIED_ACTION = "ask_auto_applied";
const UNDONE_ACTION = "ask_auto_undone";
const LOG_ENTITY = "ask_auto";
// An import's fill-ins (ask-import-fill-in.ts) are lines like any other,
// each carrying its import's groupId, plus one line for the import.
const IMPORT_APPLIED_ACTION = "ask_auto_import_applied";
const IMPORT_UNDONE_ACTION = "ask_auto_import_undone";
export const DONE_LOG_ENTITY = LOG_ENTITY;
export const DONE_LOG_ACTIONS = Object.freeze({ applied: APPLIED_ACTION, undone: UNDONE_ACTION, importApplied: IMPORT_APPLIED_ACTION, importUndone: IMPORT_UNDONE_ACTION });
// Imports listed at most. Their lines are sent only when one is opened
// (loadDoneForYouGroupLines).
const DONE_GROUPS_LIMIT = 10;

export type DoneKind = "category" | "split" | "note";

export interface DoneForYouItem {
  id: string;
  kind: DoneKind;
  entryId: string;
  entryDescription: string;
  // "Food & Drinks", "Added to splits 50/50 with Joyce", "Note added".
  summary: string;
  // The habit this followed ("" for a note): "Stop doing this" deletes it.
  habitId: string;
  // What changed, for the page to patch its card: a category's before and
  // after, the split an add to splits created.
  from: string | null;
  to: string | null;
  splitExpenseId: string | null;
  at: string;
  undone: boolean;
  // The import whose fill-ins this line is part of (null for one entry's).
  groupId: string | null;
}

// One import's fill-ins: "18 entries from UOB activity", "14 categories, 4
// added to Splits", with Undo all, and its lines, each with its own Undo.
export interface DoneForYouGroup {
  id: string;
  importId: string;
  label: string;
  entryCount: number;
  categoryCount: number;
  splitCount: number;
  at: string;
  // Undo all ran, or every line is undone: nothing to Undo all. A line Undo
  // all left (changed since) keeps its own Undo.
  undone: boolean;
  lineCount: number;
}

interface LogDetail {
  doneId: string;
  kind: DoneKind;
  entryId: string;
  description: string;
  summary: string;
  from?: string | null;
  to?: string | null;
  splitExpenseId?: string;
  habitId?: string;
  groupId?: string;
}

interface EntryRow {
  id: string;
  description: string;
  entry_type: string;
  currency: string;
  import_id: string | null;
  bank_certification_status: string;
  created_at: string;
  external_reference: string | null;
  note: string | null;
  category_name: string | null;
  entry_owner_id: string | null;
  wallet_owner_id: string | null;
  wallet_is_joint: number | null;
  on_splits: number;
}

async function loadEntry(db: D1Database, entryId: string) {
  return db
    .prepare(`
      SELECT
        transactions.id, transactions.description, transactions.entry_type, transactions.currency,
        transactions.import_id, transactions.bank_certification_status, transactions.created_at,
        transactions.external_reference, transactions.note,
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
      WHERE transactions.household_id = ? AND transactions.id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, entryId)
    .first<EntryRow>();
}

function toFacts(row: EntryRow): HabitEntryFacts {
  return {
    id: row.id,
    description: row.description,
    entryType: row.entry_type,
    currency: (row.currency || "SGD").toUpperCase(),
    categoryName: row.category_name,
    // Who paid on Splits (split-payer.ts), the same one the add command picks,
    // so the habit's payer and share are the ones that get written.
    payerPersonId: splitPayerForEntry({
      entryOwnerPersonId: row.entry_owner_id,
      walletOwnerPersonId: row.wallet_owner_id,
      walletIsJoint: Boolean(row.wallet_is_joint)
    }).payerPersonId,
    onSplits: Boolean(row.on_splits)
  };
}

// The habits' plan for one entry, or null when habits are unavailable or
// the entry is not found. Read only.
export async function loadEntryHabitPlan(db: D1Database, entryId: string): Promise<{ plan: HabitPlan; row: EntryRow } | null> {
  const row = await loadEntry(db, entryId);
  if (!row) return null;
  const { available, habits } = await loadAskHabits(db);
  if (!available || !habits.length) return { plan: { category: null, split: null }, row };
  const [categories, groups, sharePeople] = await Promise.all([
    db.prepare("SELECT name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ name: string }>(),
    db.prepare("SELECT id, group_name, currency FROM split_groups WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; group_name: string; currency: string | null }>(),
    loadSharePeople(db)
  ]);
  return {
    row,
    plan: planEntryHabits({
      entry: toFacts(row),
      habits,
      categoryNames: categories.results.map((category) => category.name),
      sharePeople,
      groups: groups.results.map((group) => ({ id: group.id, name: group.group_name, currency: (group.currency || "SGD").toUpperCase() })),
      today: todayInAppTimeZone()
    })
  };
}

// Whether the log already holds an auto action of this kind for this entry,
// done or undone: Ask never does the same thing to an entry twice, so an
// Undo is final.
async function alreadyHandled(db: D1Database, entryId: string, kind: DoneKind) {
  const row = await db
    .prepare(`
      SELECT 1 AS found FROM audit_events
      WHERE household_id = ? AND entity_type = ? AND action = ? AND entity_id = ?
        AND json_valid(detail) AND json_extract(detail, '$.kind') = ?
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, LOG_ENTITY, APPLIED_ACTION, entryId, kind)
    .first();
  return Boolean(row);
}

function toItem(row: { entity_id: string; detail: string; created_at: string }, undoneIds: Set<string>): DoneForYouItem | null {
  try {
    const detail = JSON.parse(row.detail) as LogDetail;
    if (!detail.doneId || !["category", "split", "note"].includes(detail.kind)) return null;
    return {
      id: detail.doneId,
      kind: detail.kind,
      entryId: detail.entryId,
      entryDescription: detail.description,
      summary: detail.summary,
      habitId: detail.habitId ?? "",
      from: detail.kind === "note" ? null : detail.from ?? null,
      to: detail.kind === "note" ? null : detail.to ?? null,
      splitExpenseId: detail.splitExpenseId ?? null,
      at: `${row.created_at.replace(" ", "T")}Z`,
      undone: undoneIds.has(detail.doneId),
      groupId: typeof detail.groupId === "string" ? detail.groupId : null
    };
  } catch {
    return null;
  }
}

// The log for the last 30 days, newest first: one entry's lines, and each
// import's fill-ins as one group (its lines come when it is opened). Reads
// run together.
export async function loadDoneForYou(db: D1Database): Promise<{ items: DoneForYouItem[]; groups: DoneForYouGroup[] }> {
  try {
    type EventRow = { action: string; entity_id: string; detail: string; created_at: string };
    const since = `-${DONE_FOR_YOU_DAYS} days`;
    const recent = `household_id = ? AND entity_type = ? AND action = ? AND created_at >= datetime('now', ?) AND json_valid(detail)`;
    const select = (action: string, extra: string, limit: number) => db
      .prepare(`SELECT action, entity_id, detail, created_at FROM audit_events WHERE ${recent} ${extra} ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`)
      .bind(DEFAULT_HOUSEHOLD_ID, LOG_ENTITY, action, since)
      .all<EventRow>();
    const countByGroup = (action: string) => db
      .prepare(`
        SELECT json_extract(detail, '$.groupId') AS group_id, COUNT(*) AS n FROM audit_events
        WHERE ${recent} AND json_extract(detail, '$.groupId') IS NOT NULL
        GROUP BY group_id
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, LOG_ENTITY, action, since)
      .all<{ group_id: string; n: number }>();
    const single = "AND json_extract(detail, '$.groupId') IS NULL";
    const [singles, undoneSingles, groupRows, appliedCounts, undoneCounts, groupsUndone] = await Promise.all([
      select(APPLIED_ACTION, single, 100),
      select(UNDONE_ACTION, single, 200),
      select(IMPORT_APPLIED_ACTION, "", DONE_GROUPS_LIMIT),
      countByGroup(APPLIED_ACTION),
      countByGroup(UNDONE_ACTION),
      select(IMPORT_UNDONE_ACTION, "", 100)
    ]);
    const undoneIds = new Set<string>();
    for (const event of undoneSingles.results) {
      try { undoneIds.add((JSON.parse(event.detail) as { doneId: string }).doneId); } catch { /* skip */ }
    }
    const items = singles.results
      .map((event) => toItem(event, undoneIds))
      .filter((item): item is DoneForYouItem => item !== null);
    const applied = new Map(appliedCounts.results.map((row) => [row.group_id, Number(row.n)]));
    const undone = new Map(undoneCounts.results.map((row) => [row.group_id, Number(row.n)]));
    const undoneAll = new Set(groupsUndone.results.flatMap((event) => {
      try { return [(JSON.parse(event.detail) as { groupId: string }).groupId]; } catch { return []; }
    }));
    const groups = groupRows.results.flatMap((event): DoneForYouGroup[] => {
      try {
        const detail = JSON.parse(event.detail) as { groupId: string; importId: string; label: string; entryCount: number; categoryCount: number; splitCount: number };
        const lineCount = applied.get(detail.groupId) ?? 0;
        if (!lineCount) return [];
        return [{
          id: detail.groupId,
          importId: detail.importId,
          label: String(detail.label ?? ""),
          entryCount: Number(detail.entryCount) || 0,
          categoryCount: Number(detail.categoryCount) || 0,
          splitCount: Number(detail.splitCount) || 0,
          at: `${event.created_at.replace(" ", "T")}Z`,
          undone: undoneAll.has(detail.groupId) || (undone.get(detail.groupId) ?? 0) >= lineCount,
          lineCount
        }];
      } catch {
        return [];
      }
    });
    return { items, groups };
  } catch {
    return { items: [], groups: [] };
  }
}

// One import's lines, for its opened group in Done for you (at most 400:
// 200 entries, a category and a split each).
export async function loadDoneForYouGroupLines(db: D1Database, groupId: string): Promise<DoneForYouItem[]> {
  try {
    type EventRow = { action: string; entity_id: string; detail: string; created_at: string };
    const query = (action: string) => db
      .prepare(`
        SELECT action, entity_id, detail, created_at FROM audit_events
        WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.groupId') = ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT 500
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, LOG_ENTITY, action, groupId)
      .all<EventRow>();
    const [lines, undone] = await Promise.all([query(APPLIED_ACTION), query(UNDONE_ACTION)]);
    const undoneIds = new Set<string>();
    for (const event of undone.results) {
      try { undoneIds.add((JSON.parse(event.detail) as { doneId: string }).doneId); } catch { /* skip */ }
    }
    return lines.results.map((event) => toItem(event, undoneIds)).filter((item): item is DoneForYouItem => item !== null);
  } catch {
    return [];
  }
}

function newDoneId() {
  return `done-${crypto.randomUUID()}`;
}

async function writeLog(db: D1Database, detail: LogDetail) {
  await recordAuditEvent(db, { entityType: LOG_ENTITY, entityId: detail.entryId, action: APPLIED_ACTION, detail: JSON.stringify(detail) });
}

// Applies what the habits say about a new entry, within the safe set and
// only when every gate holds. Returns what was done (empty when nothing).
export async function applyHabitsToNewEntry(
  db: D1Database,
  entryId: string,
  options: { applePay?: boolean; now?: Date } = {}
): Promise<DoneForYouItem[]> {
  const now = options.now ?? new Date();
  const done: DoneForYouItem[] = [];
  try {
    if (!(await loadAskHandlesSafeThings(db))) return done;
    const loaded = await loadEntryHabitPlan(db, entryId);
    if (!loaded || (!loaded.plan.category && !loaded.plan.split)) return done;
    const { plan, row } = loaded;
    // A purchase another app sent (DOMAIN.md "Assistant Intake") came with
    // its category and split as read off the receipt: habits never change
    // them by themselves. The safe set is for Apple Pay and manual adds.
    if ((row.external_reference ?? "").startsWith("receipt")) return done;
    const entry = {
      importId: row.import_id,
      bankCertificationStatus: row.bank_certification_status,
      createdAt: row.created_at,
      entryType: row.entry_type
    };
    const gate = (action: AskSafeAction, confidence: "high" | "suggest") => autoApplyRefusal({ settingOn: true, action, entryCount: 1, entry, confidence, now }) === null;

    // The category is the Apple Pay entry's default (from the rules): a
    // hand-made entry's category is the person's own choice, never replaced.
    const fromApplePay = options.applePay === true || (row.external_reference ?? "").startsWith("shortcut:");
    if (plan.category && fromApplePay && gate("set_category", plan.category.confidence) && !(await alreadyHandled(db, entryId, "category"))) {
      const part = plan.category;
      await updateEntryCategoryRecord(db, { entryId, categoryName: part.to });
      const detail: LogDetail = { doneId: newDoneId(), kind: "category", entryId, description: row.description, summary: `Category set to ${part.to}`, from: part.from, to: part.to, habitId: part.habitId };
      done.push(await logOrRevert(db, detail, async () => {
        if (part.from) await updateEntryCategoryRecord(db, { entryId, categoryName: part.from });
      }));
    }

    if (plan.split && gate("add_to_splits", plan.split.confidence) && !(await alreadyHandled(db, entryId, "split"))) {
      const part = plan.split;
      const result = await createSplitExpenseFromEntryRecord(db, {
        entryId,
        splitGroupId: part.groupId,
        splitBasisPoints: part.firstPersonBasisPoints
      });
      const where = part.groupName ? ` in ${part.groupName}` : "";
      const detail: LogDetail = {
        doneId: newDoneId(), kind: "split", entryId, description: row.description,
        summary: `Added to splits ${shareLabel(part.payerShareBasisPoints)} with ${part.otherPersonName}${where}`,
        splitExpenseId: result.splitExpenseId, habitId: part.habitId
      };
      done.push(await logOrRevert(db, detail, async () => { await deleteSplitExpenseRecord(db, { splitExpenseId: result.splitExpenseId }); }));
    }
  } catch {
    // A refused or failed auto action is simply not done.
  }
  return done.filter(Boolean);
}

// The log row commits after the change. If it cannot be written the change
// is reversed at once: Ask never changes data it cannot list and undo.
async function logOrRevert(db: D1Database, detail: LogDetail, revert: () => Promise<void>): Promise<DoneForYouItem> {
  try {
    await writeLog(db, detail);
  } catch (error) {
    await revert().catch(() => undefined);
    throw error;
  }
  return { id: detail.doneId, kind: detail.kind, entryId: detail.entryId, entryDescription: detail.description, summary: detail.summary, habitId: detail.habitId ?? "", from: detail.kind === "note" ? null : detail.from ?? null, to: detail.kind === "note" ? null : detail.to ?? null, splitExpenseId: detail.splitExpenseId ?? null, at: new Date().toISOString(), undone: false, groupId: null };
}

// A note from the person's own words, on a new entry (the one auto action
// that is not a habit). The caller has already checked the note is theirs.
export async function applyNoteToNewEntry(
  db: D1Database,
  input: { entryId: string; note: string; now?: Date }
): Promise<DoneForYouItem | null> {
  try {
    if (!(await loadAskHandlesSafeThings(db))) return null;
    const row = await loadEntry(db, input.entryId);
    const note = input.note.trim();
    if (!row || !note) return null;
    const refusal = autoApplyRefusal({
      settingOn: true,
      action: "add_note",
      entryCount: 1,
      entry: { importId: row.import_id, bankCertificationStatus: row.bank_certification_status, createdAt: row.created_at, entryType: row.entry_type },
      confidence: "none",
      now: input.now ?? new Date()
    });
    if (refusal) return null;
    const previous = row.note ?? "";
    await updateEntryNoteRecord(db, { entryId: input.entryId, note });
    const detail: LogDetail = { doneId: newDoneId(), kind: "note", entryId: input.entryId, description: row.description, summary: "Note added", from: previous, to: note };
    return await logOrRevert(db, detail, async () => { await updateEntryNoteRecord(db, { entryId: input.entryId, note: previous }); });
  } catch {
    return null;
  }
}

export class UndoRefused extends Error {}

// Undo for one "Done for you" line, through the existing commands. It
// counts as an override: the habit it followed starts again from nothing.
export async function undoDoneForYou(db: D1Database, doneId: string): Promise<{ undone: true; id: string }> {
  const applied = await db
    .prepare(`
      SELECT entity_id, detail FROM audit_events
      WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.doneId') = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, LOG_ENTITY, APPLIED_ACTION, doneId)
    .first<{ entity_id: string; detail: string }>();
  if (!applied) throw new UndoRefused("That action was not found.");
  const alreadyUndone = await db
    .prepare(`
      SELECT 1 AS found FROM audit_events
      WHERE household_id = ? AND entity_type = ? AND action = ? AND json_valid(detail) AND json_extract(detail, '$.doneId') = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, LOG_ENTITY, UNDONE_ACTION, doneId)
    .first();
  if (alreadyUndone) throw new UndoRefused("That was already undone.");

  const detail = JSON.parse(applied.detail) as LogDetail;
  const entry = await loadEntry(db, detail.entryId);
  if (detail.kind === "category") {
    if (!entry) throw new UndoRefused("That entry no longer exists.");
    if (entry.category_name !== detail.to) throw new UndoRefused("This entry's category was changed since, so there is nothing to undo.");
    if (!detail.from) throw new UndoRefused("The earlier category is not known, so change it on the entry instead.");
    await updateEntryCategoryRecord(db, { entryId: detail.entryId, categoryName: detail.from });
  } else if (detail.kind === "split") {
    const split = detail.splitExpenseId
      ? await db.prepare("SELECT deleted_at FROM split_expenses WHERE household_id = ? AND id = ?").bind(DEFAULT_HOUSEHOLD_ID, detail.splitExpenseId).first<{ deleted_at: string | null }>()
      : null;
    if (split && !split.deleted_at) {
      await deleteSplitExpenseRecord(db, { splitExpenseId: detail.splitExpenseId as string });
    }
  } else {
    if (!entry) throw new UndoRefused("That entry no longer exists.");
    if ((entry.note ?? "") !== (detail.to ?? "")) throw new UndoRefused("This entry's note was changed since, so there is nothing to undo.");
    await updateEntryNoteRecord(db, { entryId: detail.entryId, note: detail.from ?? "" });
  }
  // An import's line keeps its groupId, so Undo all knows it is done.
  await recordAuditEvent(db, { entityType: LOG_ENTITY, entityId: detail.entryId, action: UNDONE_ACTION, detail: JSON.stringify({ doneId, kind: detail.kind, entryId: detail.entryId, ...(detail.groupId ? { groupId: detail.groupId } : {}) }) });
  if (detail.habitId) {
    const separator = detail.habitId.indexOf(":");
    await recordHabitOverride(db, detail.habitId.slice(0, separator) as "category" | "split" | "alias", detail.habitId.slice(separator + 1));
  }
  return { undone: true, id: doneId };
}

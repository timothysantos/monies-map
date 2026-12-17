// Entry commands (H15b): create, update (every edit path), delete, deep-link
// lookup, and transfer linking and settling. Each write keeps its original
// SQL order, idempotency check and bank-fact lock. Reads and checks run
// first; the ledger change, its audit event and the month refresh markers
// then commit as one db.batch(), and the affected months' snapshots are
// refreshed after it (see app-repository-snapshots.ts).

import { buildStalePurposeClearStatement, buildTransferPurposeLinkStatements } from "./transfer-purpose-links";
import { buildTransferLinkStatements } from "./transfer-link-statements";
import {
  buildMonthlySnapshotRefreshMarkers,
  recalculateMonthlySnapshots,
  refreshMonthlySnapshotsAfterWrite
} from "./app-repository-snapshots";
import { getSignedLedgerAmountMinor, normalizeStatementDate } from "./app-repository-helpers";
import { recordCategoryMatchSuggestion } from "./app-repository-category-match-rules";
import { buildAuditEventStatement } from "./app-repository-audit";
import { resolveAccountId, resolveCategoryId, resolvePersonId } from "./app-repository-lookups";
import { assertLinkedSplitSettlementUnchanged, buildLinkedSplitAmountStatements, buildLinkedSplitArchiveStatements, buildLinkedSplitMirrorStatements, buildLinkedSplitUpsertStatements, isActiveSplitLinkConflict } from "./app-repository-splits";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { defaultEntryTime, parseEntryTime } from "../lib/entry-time";
import { BULK_RECATEGORISE_CONFIRM_ABOVE, BULK_RECATEGORISE_MAX } from "./entry-category-bulk";
import { buildLinkedSplitCategoryFollowStatements } from "./linked-split-category";

async function assertUnlockedBankFactsForEntryUpdate(
  db: D1Database,
  input: {
    transactionId: string;
    current: {
      account_id: string;
      transaction_date: string;
      post_date: string | null;
      description: string;
      amount_minor: number;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
      bank_certification_status: "provisional" | "statement_certified";
    };
    next: {
      accountId: string;
      date: string;
      postDate: string | null;
      description: string;
      amountMinor: number;
      entryType: "expense" | "income" | "transfer";
      transferDirection: "in" | "out" | null;
    };
  }
) {
  if (input.current.bank_certification_status !== "statement_certified") {
    return;
  }

  // The statement certifies which way the money moved, not how the app files
  // it: income and transfer in both add to the balance, expense and transfer
  // out both take from it. Refiling within one direction changes no
  // certified balance, so only the signed amount is compared.
  const bankFactsChanged = input.current.account_id !== input.next.accountId
    || input.current.transaction_date !== input.next.date
    || (input.current.post_date ?? null) !== (input.next.postDate ?? null)
    || input.current.description !== input.next.description
    || getSignedLedgerAmountMinor(input.current) !== getSignedLedgerAmountMinor({
      entry_type: input.next.entryType,
      transfer_direction: input.next.transferDirection,
      amount_minor: input.next.amountMinor
    });

  if (!bankFactsChanged) {
    return;
  }

  const lockedCheckpoint = await findClosedStatementCheckpointForTransaction(db, {
    accountId: input.current.account_id,
    transactionDate: input.current.transaction_date
  });

  if (!lockedCheckpoint) {
    return;
  }

  throw new Error(
    `This entry's bank facts are locked by the ${lockedCheckpoint.checkpoint_month} statement certificate. Change category, note, ownership, or splits here; use a replacement statement or adjustment for bank-fact corrections.`
  );
}

// Read only; Ask's turn context reads it too, to say a certified entry's
// bank facts are locked before the person asks to change them.
export async function findClosedStatementCheckpointForTransaction(
  db: D1Database,
  input: {
    accountId: string;
    transactionDate: string;
  }
) {
  return db
    .prepare(`
      SELECT checkpoint_month, statement_start_date, statement_end_date
      FROM account_balance_checkpoints
      WHERE household_id = ?
        AND account_id = ?
        AND COALESCE(statement_start_date, checkpoint_month || '-01') <= ?
        AND COALESCE(statement_end_date, date(checkpoint_month || '-01', '+1 month', '-1 day')) >= ?
      ORDER BY statement_end_date DESC, checkpoint_month DESC
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId, input.transactionDate, input.transactionDate)
    .first<{ checkpoint_month: string; statement_start_date: string | null; statement_end_date: string | null }>();
}

// Unlinks both halves of a transfer pair and removes the pair's group.
function buildTransferGroupDissolveStatements(db: D1Database, transferGroupId: string) {
  return [
    db
      .prepare("UPDATE transactions SET transfer_group_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND transfer_group_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, transferGroupId),
    db
      .prepare("DELETE FROM transfer_groups WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, transferGroupId)
  ];
}

export async function updateEntryRecord(
  db: D1Database,
  input: {
    entryId: string;
    date: string;
    description: string;
    accountId?: string;
    accountName?: string;
    categoryName: string;
    amountMinor?: number;
    entryType?: "expense" | "income" | "transfer";
    transferDirection?: "in" | "out";
    ownershipType: "direct" | "shared";
    ownerName?: string;
    offsetsCategory?: boolean;
    note?: string;
    splitBasisPoints?: number;
    postDate?: string | null;
    // The time of day: left out keeps the stored time, null clears it.
    time?: string | null;
    // Entries' explicit "Save only this" for the connected split's category:
    // the linked split keeps its category even when it would follow.
    keepLinkedSplitCategory?: boolean;
  }
) {
  // An update may leave the amount out to keep the stored one, but an amount
  // it sends must be a real one: the editor reads a cleared or unreadable
  // field as 0, and keeping the stored amount then would lose the edit
  // without a word.
  if (input.amountMinor !== undefined) {
    assertPositiveAmount(input.amountMinor);
  }
  const resolvedTime = input.time === undefined ? null : parseEntryTime(input.time);

  type EntryAccount = { id: string; account_name: string; owner_person_id: string | null; account_kind: LinkedAccountKind };
  const account = input.accountId
    ? await db
      .prepare("SELECT id, account_name, owner_person_id, account_kind FROM accounts WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.accountId)
      .first<EntryAccount>()
    : await db
      .prepare("SELECT id, account_name, owner_person_id, account_kind FROM accounts WHERE household_id = ? AND account_name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.accountName ?? "")
      .first<EntryAccount>();

  if (!account) {
    throw new Error(`Unknown account: ${input.accountName ?? input.accountId ?? "Unassigned"}`);
  }

  const category = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.categoryName)
    .first<{ id: string }>();

  if (!category) {
    throw new Error(`Unknown category: ${input.categoryName}`);
  }

  let ownerPersonId = account.owner_person_id;
  if (input.ownerName) {
    const owner = await db
      .prepare("SELECT id FROM people WHERE household_id = ? AND display_name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.ownerName)
      .first<{ id: string }>();

    if (!owner) {
      throw new Error(`Unknown owner: ${input.ownerName}`);
    }

    ownerPersonId = owner.id;
  }

  const transaction = await db
    .prepare(`
      SELECT
        transactions.amount_minor,
        transactions.currency,
        transactions.account_id,
        transactions.transaction_date,
        transactions.post_date,
        transactions.transfer_group_id,
        transactions.transfer_direction,
        transactions.entry_type,
        transactions.description,
        transactions.bank_certification_status,
        transactions.owner_person_id,
        accounts.owner_person_id AS account_owner_person_id,
        transactions.category_id,
        categories.name AS category_name
      FROM transactions
      LEFT JOIN accounts ON accounts.id = transactions.account_id
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.id = ? AND transactions.household_id = ?
    `)
    .bind(input.entryId, DEFAULT_HOUSEHOLD_ID)
    .first<{
      amount_minor: number;
      currency: string;
      account_id: string;
      transaction_date: string;
      post_date: string | null;
      transfer_group_id: string | null;
      transfer_direction: "in" | "out" | null;
      entry_type: "expense" | "income" | "transfer";
      description: string;
      bank_certification_status: "provisional" | "statement_certified";
      owner_person_id: string | null;
      account_owner_person_id: string | null;
      category_id: string | null;
      category_name: string | null;
    }>();

  if (!transaction) {
    throw new Error(`Unknown entry: ${input.entryId}`);
  }

  const resolvedAmountMinor = input.amountMinor ?? Number(transaction.amount_minor);
  const resolvedEntryType = input.entryType ?? transaction.entry_type;
  const resolvedTransferDirection = resolvedEntryType === "transfer"
    ? (input.transferDirection ?? transaction.transfer_direction ?? "out")
    : null;
  const resolvedPostDate = input.postDate === undefined ? transaction.post_date : input.postDate;

  await assertUnlockedBankFactsForEntryUpdate(db, {
    transactionId: input.entryId,
    current: transaction,
    next: {
      accountId: account.id,
      date: input.date,
      postDate: resolvedPostDate ?? null,
      description: input.description,
      amountMinor: resolvedAmountMinor,
      entryType: resolvedEntryType,
      transferDirection: resolvedTransferDirection
    }
  });

  const followsLinkedSplitAmount = resolvedEntryType === "expense" && resolvedAmountMinor !== Number(transaction.amount_minor);
  const syncsLinkedSplit = input.ownershipType === "shared" && resolvedEntryType === "expense";

  // A linked split in a simplified settlement keeps its settled facts, so a
  // save that would move them is refused here, before anything is written.
  await assertLinkedSplitSettlementUnchanged(db, {
    entryId: input.entryId,
    entryCurrency: transaction.currency,
    followAmountMinor: followsLinkedSplitAmount ? resolvedAmountMinor : undefined,
    sharedSync: syncsLinkedSplit
      ? { date: input.date, payerPersonId: ownerPersonId, amountMinor: resolvedAmountMinor, splitBasisPoints: input.splitBasisPoints }
      : undefined,
    mirror: resolvedEntryType === "expense"
      ? {
          previous: {
            date: transaction.transaction_date,
            payerPersonId: transaction.owner_person_id ?? transaction.account_owner_person_id
          },
          next: { date: input.date, payerPersonId: ownerPersonId }
        }
      : undefined
  });

  // A linked split expense mirrors the ledger amount, so an amount change
  // moves the split total and shares in the same batch as the entry. Its
  // event date, description and payer follow too while the split still
  // mirrors them (the payer is the entry owner, else the account owner).
  const linkedSplitStatements = resolvedEntryType === "expense"
    ? [
        ...(followsLinkedSplitAmount
          ? await buildLinkedSplitAmountStatements(db, {
              entryId: input.entryId,
              entryCurrency: transaction.currency,
              amountMinor: resolvedAmountMinor
            })
          : []),
        ...await buildLinkedSplitMirrorStatements(db, {
          entryId: input.entryId,
          previous: {
            date: transaction.transaction_date,
            description: transaction.description,
            payerPersonId: transaction.owner_person_id ?? transaction.account_owner_person_id
          },
          next: { date: input.date, description: input.description, payerPersonId: ownerPersonId }
        })
      ]
    : [];

  // A Shared owner save rewrites the entry's split (or links a new one) in
  // the same batch, before the month refresh markers, so the stored person
  // month totals are refreshed with the new shares.
  const sharedSplit = syncsLinkedSplit
    ? await buildLinkedSplitUpsertStatements(db, {
        entryId: input.entryId,
        entry: {
          date: input.date,
          description: input.description,
          amountMinor: resolvedAmountMinor,
          currency: transaction.currency,
          payerPersonId: ownerPersonId,
          categoryId: category.id,
          note: input.note ?? null,
          accountKind: account.account_kind
        },
        splitBasisPoints: input.splitBasisPoints,
        // An existing split's category follows by the same rule as below.
        categoryFollow: { previousCategoryId: transaction.category_id, keep: input.keepLinkedSplitCategory === true }
      })
    : null;
  // The linked split takes the new category while it still has the entry's
  // previous one, unless the person chose "Save only this". A transfer is
  // never on Splits, so its category never carries over.
  const linkedSplitCategoryFollow = !input.keepLinkedSplitCategory && resolvedEntryType !== "transfer" && category.id !== transaction.category_id
    ? buildLinkedSplitCategoryFollowStatements(db, [{ entryId: input.entryId, categoryId: category.id }])
    : [];

  const previousMonth = transaction.transaction_date.slice(0, 7);
  const nextMonth = input.date.slice(0, 7);
  const previousClearedDate = transaction.post_date ?? transaction.transaction_date;
  const nextClearedDate = resolvedPostDate ?? input.date;
  const monthsToRecalculate = new Set([
    previousMonth,
    nextMonth,
    previousClearedDate.slice(0, 7),
    nextClearedDate.slice(0, 7)
  ]);

  const statements = [
    // Before the entry's write, which the follow compares against.
    ...linkedSplitCategoryFollow,
    db
    .prepare(`
      UPDATE transactions
      SET
        transaction_date = ?,
        description = ?,
        account_id = ?,
        amount_minor = ?,
        entry_type = ?,
        transfer_direction = ?,
        post_date = ?,
        transfer_group_id = ?,
        category_id = ?,
        owner_person_id = ?,
        offsets_category = ?,
        note = ?,
        transaction_time = CASE WHEN ? = 1 THEN ? ELSE transaction_time END,
        -- Saved by the person: an entry from an assistant's receipt is now
        -- checked (DOMAIN.md "Assistant Intake"; entry-source.ts).
        external_reference = CASE WHEN external_reference LIKE 'receipt:_%' THEN 'receipt-checked:' || substr(external_reference, 9) ELSE external_reference END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND household_id = ?
    `)
    .bind(
      input.date,
      input.description,
      account.id,
      resolvedAmountMinor,
      resolvedEntryType,
      resolvedTransferDirection,
      resolvedPostDate ?? null,
      resolvedEntryType === "transfer" ? transaction.transfer_group_id : null,
      category.id,
      ownerPersonId,
      input.offsetsCategory ? 1 : 0,
      input.note ?? null,
      // Only an update that names a time (or null to clear it) writes one.
      input.time === undefined ? 0 : 1,
      resolvedTime,
      input.entryId,
      DEFAULT_HOUSEHOLD_ID
    )
  ];

  if (resolvedEntryType !== "transfer" && transaction.transfer_group_id) {
    statements.push(...buildTransferGroupDissolveStatements(db, transaction.transfer_group_id));
  }
  statements.push(buildStalePurposeClearStatement(db, input.entryId));

  statements.push(
    ...linkedSplitStatements,
    ...(sharedSplit?.statements ?? []),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: input.entryId,
      action: "entry_updated",
      detail: `Updated entry ${input.description} on ${input.date} in ${account.account_name}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, monthsToRecalculate)
  );
  await runEntryBatch(db, statements);
  await refreshMonthlySnapshotsAfterWrite(db, monthsToRecalculate);

  if (transaction.category_name && transaction.category_name !== input.categoryName) {
    await recordCategoryMatchSuggestion(db, {
      description: input.description || transaction.description,
      categoryName: input.categoryName
    });
  }

  return { entryId: input.entryId, updated: true };
}

function assertPositiveAmount(amountMinor: unknown): asserts amountMinor is number {
  if (typeof amountMinor !== "number" || !(amountMinor > 0)) {
    throw new Error("Amount must be greater than zero");
  }
}

type LinkedAccountKind = "bank" | "credit_card" | "loan" | "cash" | "investment";

// An entry batch that links a new split can lose a race for the entry to
// another split write (the one-active-split index turns it away as a whole).
async function runEntryBatch(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    return await db.batch(statements);
  } catch (error) {
    if (isActiveSplitLinkConflict(error)) {
      throw new Error("This entry was just linked to a split expense by another change. Refresh and save again.");
    }
    throw error;
  }
}

export async function updateEntryNoteRecord(
  db: D1Database,
  input: {
    entryId: string;
    note?: string;
  }
) {
  const transaction = await db
    .prepare("SELECT id FROM transactions WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .first<{ id: string }>();
  if (!transaction) {
    throw new Error("Entry not found.");
  }

  await db.batch([
    db
      .prepare("UPDATE transactions SET note = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
      .bind(input.note ?? null, DEFAULT_HOUSEHOLD_ID, input.entryId),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: input.entryId,
      action: "entry_note_updated",
      // One command for every note change (Entries, Ask, a linked split's
      // note), so the line names none of them.
      detail: "Updated entry note."
    })
  ]);

  return { entryId: input.entryId, updated: true };
}

export async function updateEntryCategoryRecord(
  db: D1Database,
  input: {
    entryId: string;
    categoryName: string;
  }
) {
  const category = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.categoryName)
    .first<{ id: string }>();

  if (!category) {
    throw new Error(`Unknown category: ${input.categoryName}`);
  }

  const transaction = await db
    .prepare(`
      SELECT
        transactions.id,
        transactions.description,
        transactions.transaction_date,
        categories.name AS category_name
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.household_id = ? AND transactions.id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .first<{
      id: string;
      description: string;
      transaction_date: string;
      category_name: string | null;
    }>();

  if (!transaction) {
    throw new Error("Entry not found.");
  }

  const months = [transaction.transaction_date.slice(0, 7)];
  await db.batch([
    // Before the entry's own write: the split follows while it still has
    // the entry's previous category.
    ...buildLinkedSplitCategoryFollowStatements(db, [{ entryId: input.entryId, categoryId: category.id }]),
    db
      .prepare("UPDATE transactions SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
      .bind(category.id, DEFAULT_HOUSEHOLD_ID, input.entryId),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: input.entryId,
      action: "entry_category_updated",
      detail: `Updated entry category from linked split category sync to ${input.categoryName}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  if (transaction.category_name && transaction.category_name !== input.categoryName) {
    await recordCategoryMatchSuggestion(db, {
      description: transaction.description,
      categoryName: input.categoryName
    });
  }

  return { entryId: input.entryId, updated: true };
}

// Many entries' categories at once (Ask's "make all Grab rides Transport",
// and its Undo): each change names the category the entry was in when the
// person saw it (fromCategoryName) and the one it moves to. All checks run
// first; every move, one audit event and the month refresh markers then
// commit in one batch, behind guards that fail the whole batch when an
// entry was moved meanwhile. More than BULK_RECATEGORISE_CONFIRM_ABOVE rows
// need confirmedCount equal to the number of rows (the person tapped
// "Change all N"); more than BULK_RECATEGORISE_MAX are refused. Transfers
// keep their Transfer category and are refused.
export async function updateEntryCategoriesRecord(
  db: D1Database,
  input: {
    changes: Array<{ entryId: string; fromCategoryName: string; categoryName: string }>;
    confirmedCount?: number;
  }
) {
  const changes = Array.isArray(input.changes) ? input.changes : [];
  if (!changes.length) {
    throw new Error("Choose at least one entry to change.");
  }
  if (changes.length > BULK_RECATEGORISE_MAX) {
    throw new Error(`At most ${BULK_RECATEGORISE_MAX} entries can change category at once. Use Entries for more.`);
  }
  if (changes.length > BULK_RECATEGORISE_CONFIRM_ABOVE && input.confirmedCount !== changes.length) {
    throw new Error(`Confirm changing all ${changes.length} entries first.`);
  }
  const ids = changes.map((change) => String(change?.entryId ?? ""));
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length) {
    throw new Error("Each entry can change only once.");
  }

  const categories = await db
    .prepare("SELECT id, name FROM categories WHERE household_id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{ id: string; name: string }>();
  const categoryIdByName = new Map(categories.results.map((category) => [category.name, category.id]));
  for (const change of changes) {
    if (!categoryIdByName.has(change.categoryName) || !categoryIdByName.has(change.fromCategoryName)) {
      throw new Error(`Unknown category: ${categoryIdByName.has(change.categoryName) ? change.fromCategoryName : change.categoryName}`);
    }
    if (change.categoryName === "Transfer") {
      throw new Error("Link a transfer to move an entry to Transfer.");
    }
  }

  type BulkEntry = { id: string; transaction_date: string; post_date: string | null; entry_type: string; category_name: string | null };
  const entries: BulkEntry[] = [];
  for (const chunk of chunked(ids, BULK_ID_CHUNK)) {
    const result = await db
      .prepare(`
        SELECT transactions.id, transactions.transaction_date, transactions.post_date, transactions.entry_type, categories.name AS category_name
        FROM transactions
        LEFT JOIN categories ON categories.id = transactions.category_id
        WHERE transactions.household_id = ? AND transactions.id IN (${chunk.map(() => "?").join(", ")})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<BulkEntry>();
    entries.push(...result.results);
  }
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  for (const change of changes) {
    const entry = entryById.get(change.entryId);
    if (!entry) {
      throw new Error("Entry not found.");
    }
    if (entry.entry_type === "transfer") {
      throw new Error("A transfer keeps its Transfer category.");
    }
    if (entry.category_name !== change.fromCategoryName) {
      throw new Error(BULK_STALE_MESSAGE);
    }
  }

  const months = [...new Set(entries.flatMap((entry) => [entry.transaction_date, entry.post_date ?? entry.transaction_date].map((date) => date.slice(0, 7))))].sort();
  const moving = changes.filter((change) => change.categoryName !== change.fromCategoryName);
  const targets = [...new Set(changes.map((change) => change.categoryName))];
  const statements = [
    ...buildEntryCategoryChangeStatements(db, changes, categoryIdByName),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: ids[0],
      action: "entries_category_updated",
      detail: targets.length === 1
        ? `Moved ${moving.length} ${moving.length === 1 ? "entry" : "entries"} to ${targets[0]}.`
        : `Changed the category of ${moving.length} ${moving.length === 1 ? "entry" : "entries"}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    if (await anyCategoryChanged(db, changes, categoryIdByName)) {
      throw new Error(BULK_STALE_MESSAGE);
    }
    throw error;
  }
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return { updatedCount: moving.length, months };
}

// The writes of a category change for many entries, for a caller's own
// batch (updateEntryCategoriesRecord here; habits filling in an import's new
// entries, ask-import-fill-in.ts): guards that fail the whole batch when an
// entry left the category it was read in, each linked split following its
// entry, then the moves. The caller has checked the changes and adds its
// audit event and month refresh markers.
export function buildEntryCategoryChangeStatements(
  db: D1Database,
  changes: Array<{ entryId: string; fromCategoryName: string; categoryName: string }>,
  categoryIdByName: Map<string, string>
): D1PreparedStatement[] {
  const moving = changes.filter((change) => change.categoryName !== change.fromCategoryName);
  return [
    ...buildCategoryGuards(db, changes, categoryIdByName),
    // After the guards and before the moves: each split follows while it
    // still has its entry's previous category, so the Undo (the same
    // changes reversed) puts it back by the same rule.
    ...buildLinkedSplitCategoryFollowStatements(db, moving.map((change) => ({ entryId: change.entryId, categoryId: categoryIdByName.get(change.categoryName) ?? "" }))),
    ...moving.map((change) => db
      .prepare("UPDATE transactions SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
      .bind(categoryIdByName.get(change.categoryName), DEFAULT_HOUSEHOLD_ID, change.entryId))
  ];
}

const BULK_STALE_MESSAGE = "Some of these entries were changed meanwhile. Ask again to see them as they are now.";
// D1 binds at most 100 values per statement.
const BULK_ID_CHUNK = 90;

function chunked<T>(items: T[], size: number) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

// The entries among `count` ids that are no longer in one expected category.
function staleCategorySql(count: number) {
  return `
    SELECT id FROM transactions
    WHERE household_id = ? AND id IN (${Array(count).fill("?").join(", ")})
      AND (category_id IS NULL OR category_id != ?)
  `;
}

// The batch's first statements: each fails the whole batch (malformed JSON
// for any stale row) when an entry left the category it was read in.
function buildCategoryGuards(db: D1Database, changes: Array<{ entryId: string; fromCategoryName: string }>, categoryIdByName: Map<string, string>) {
  const byFrom = new Map<string, string[]>();
  for (const change of changes) {
    byFrom.set(change.fromCategoryName, [...(byFrom.get(change.fromCategoryName) ?? []), change.entryId]);
  }
  return [...byFrom].flatMap(([fromName, entryIds]) => chunked(entryIds, BULK_ID_CHUNK).map((chunk) => db
    .prepare(`SELECT json('{' || id) AS stale FROM (${staleCategorySql(chunk.length)})`)
    .bind(DEFAULT_HOUSEHOLD_ID, ...chunk, categoryIdByName.get(fromName))));
}

async function anyCategoryChanged(db: D1Database, changes: Array<{ entryId: string; fromCategoryName: string }>, categoryIdByName: Map<string, string>) {
  for (const change of changes) {
    const stale = await db.prepare(staleCategorySql(1)).bind(DEFAULT_HOUSEHOLD_ID, change.entryId, categoryIdByName.get(change.fromCategoryName)).first();
    if (stale) {
      return true;
    }
  }
  return false;
}

export async function updateEntryPostDateRecord(
  db: D1Database,
  input: {
    entryId: string;
    postDate: string;
  }
) {
  const transaction = await db
    .prepare(`
      SELECT
        transactions.account_id,
        transactions.transaction_date,
        transactions.post_date,
        transactions.description,
        transactions.bank_certification_status
      FROM transactions
      WHERE transactions.id = ? AND transactions.household_id = ?
    `)
    .bind(input.entryId, DEFAULT_HOUSEHOLD_ID)
    .first<{
      account_id: string;
      transaction_date: string;
      post_date: string | null;
      description: string;
      bank_certification_status: "provisional" | "statement_certified";
    }>();

  if (!transaction) {
    throw new Error(`Unknown entry: ${input.entryId}`);
  }

  if (transaction.bank_certification_status === "statement_certified") {
    throw new Error("This entry is already statement-certified. Posted date changes need a replacement statement or adjustment.");
  }

  const normalizedPostDate = normalizeStatementDate(input.postDate);
  if (!normalizedPostDate) {
    throw new Error("Posted date must use YYYY-MM-DD.");
  }

  const months = [transaction.transaction_date.slice(0, 7)];
  await db.batch([
    db
      .prepare(`
        UPDATE transactions
        SET
          post_date = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND household_id = ?
      `)
      .bind(normalizedPostDate, input.entryId, DEFAULT_HOUSEHOLD_ID),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: input.entryId,
      action: "entry_post_date_updated",
      detail: `Updated posted date for ${transaction.description} from ${transaction.post_date ?? "unset"} to ${normalizedPostDate}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return { entryId: input.entryId, postDate: normalizedPostDate, updated: true };
}

export async function updateEntryClassificationRecord(
  db: D1Database,
  input: {
    entryId: string;
    entryType: "expense" | "income" | "transfer";
    transferDirection?: "in" | "out";
    categoryName: string;
  }
) {
  const transaction = await db
    .prepare(`
      SELECT
        transactions.account_id,
        transactions.amount_minor,
        transactions.transfer_group_id,
        transactions.entry_type,
        transactions.transfer_direction,
        transactions.post_date,
        transactions.description,
        transactions.transaction_date,
        transactions.bank_certification_status,
        categories.name AS category_name
      FROM transactions
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.id = ? AND transactions.household_id = ?
    `)
    .bind(input.entryId, DEFAULT_HOUSEHOLD_ID)
    .first<{
      account_id: string;
      amount_minor: number;
      transfer_group_id: string | null;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
      post_date: string | null;
      description: string;
      transaction_date: string;
      bank_certification_status: "provisional" | "statement_certified";
      category_name: string | null;
    }>();

  if (!transaction) {
    throw new Error(`Unknown entry: ${input.entryId}`);
  }

  const category = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.categoryName)
    .first<{ id: string }>();

  if (!category) {
    throw new Error(`Unknown category: ${input.categoryName}`);
  }

  const nextTransferDirection = input.entryType === "transfer" ? (input.transferDirection ?? "out") : null;
  const nextTransferGroupId = input.entryType === "transfer" ? transaction.transfer_group_id : null;

  await assertUnlockedBankFactsForEntryUpdate(db, {
    transactionId: input.entryId,
    current: transaction,
    next: {
      accountId: transaction.account_id,
      date: transaction.transaction_date,
      postDate: transaction.post_date ?? null,
      description: transaction.description,
      amountMinor: Number(transaction.amount_minor),
      entryType: input.entryType,
      transferDirection: nextTransferDirection
    }
  });

  const statements = [
    // The linked split follows the new category while it still has the
    // previous one (before the entry's write); never for a transfer.
    ...(input.entryType === "transfer" ? [] : buildLinkedSplitCategoryFollowStatements(db, [{ entryId: input.entryId, categoryId: category.id }])),
    db
      .prepare(`
        UPDATE transactions
        SET
          entry_type = ?,
          transfer_direction = ?,
          transfer_group_id = ?,
          category_id = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND household_id = ?
      `)
      .bind(input.entryType, nextTransferDirection, nextTransferGroupId, category.id, input.entryId, DEFAULT_HOUSEHOLD_ID)
  ];

  if (input.entryType !== "transfer" && transaction.transfer_group_id) {
    statements.push(...buildTransferGroupDissolveStatements(db, transaction.transfer_group_id));
  }
  statements.push(buildStalePurposeClearStatement(db, input.entryId));

  const months = [transaction.transaction_date.slice(0, 7)];
  statements.push(
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: input.entryId,
      action: "entry_classification_updated",
      detail: `Updated entry classification for ${transaction.description} on ${transaction.transaction_date}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  );
  await db.batch(statements);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  if (transaction.category_name && transaction.category_name !== input.categoryName) {
    await recordCategoryMatchSuggestion(db, {
      description: transaction.description,
      categoryName: input.categoryName
    });
  }

  return { entryId: input.entryId, updated: true };
}

// An Ask entry card's stable client id, sent to /api/entries/create as
// the entry's external reference ("ask:" and a UUID). The Apple Pay
// Shortcut's references ("shortcut:<request id>") are written only by its
// own route.
const ASK_ENTRY_REFERENCE = /^ask:[A-Za-z0-9-]{8,64}$/;

export function isAskEntryReference(value: unknown): value is string {
  return typeof value === "string" && ASK_ENTRY_REFERENCE.test(value);
}

// A repeat create whose reference matches an entry with other details.
const SHORTCUT_REFERENCE_REUSED = "Shortcut request ID was already used for a different entry.";
const ASK_REFERENCE_REUSED = "This entry was already saved with different details. Check Entries before saving it again.";

export async function createEntryRecord(
  db: D1Database,
  input: {
    date: string;
    postDate?: string | null;
    description: string;
    accountId?: string;
    accountName?: string;
    categoryName: string;
    amountMinor: number;
    entryType: "expense" | "income" | "transfer";
    transferDirection?: "in" | "out";
    ownershipType: "direct" | "shared";
    ownerName?: string;
    offsetsCategory?: boolean;
    note?: string;
    splitBasisPoints?: number;
    // A Shared expense's split: the first person's exact share (wins over
    // splitBasisPoints, so a stated "her share is 30" is kept to the cent)
    // and the split group (absent or null: no group).
    splitAmountMinor?: number;
    splitGroupId?: string | null;
    externalReference?: string;
    // A Wallet amount in another currency behind an estimated amountMinor.
    originalAmountMinor?: number;
    originalCurrency?: string;
    // Local "HH:MM". Left out: now, when the entry is dated today. null: none.
    time?: string | null;
  },
  // Writes that belong to this entry's creation and must land with it or not
  // at all (a waiting tap the entry completes, waiting-tap-statements.ts).
  // Not run when the reference already saved an entry.
  withEntry?: (entryId: string) => D1PreparedStatement[]
) {
  assertPositiveAmount(input.amountMinor);
  const entryTime = input.time === undefined ? defaultEntryTime(input.date) : parseEntryTime(input.time);

  const accountId = input.accountId ?? await resolveAccountId(db, input.accountName);
  if (!accountId) {
    throw new Error(`Unknown account: ${input.accountName ?? "Unassigned"}`);
  }
  const account = await db
    .prepare(`
      SELECT account_name, owner_person_id, currency, account_kind
      FROM accounts
      WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, accountId)
    .first<{ account_name: string; owner_person_id: string | null; currency: string; account_kind: LinkedAccountKind }>();
  if (!account) {
    throw new Error(`Unknown account: ${input.accountName ?? accountId}`);
  }
  const accountName = account.account_name;
  const currency = account.currency.toUpperCase();
  const categoryName = input.entryType === "transfer" ? "Transfer" : input.categoryName;
  const categoryId = await resolveCategoryId(db, categoryName);
  const ownerPersonId = input.ownerName
    ? await resolvePersonId(db, input.ownerName)
    : account.owner_person_id ?? null;
  const transferDirection = input.entryType === "transfer" ? (input.transferDirection ?? "out") : null;
  const externalReference = input.externalReference?.trim() || null;

  const reusedMessage = externalReference?.startsWith("shortcut:") ? SHORTCUT_REFERENCE_REUSED : ASK_REFERENCE_REUSED;

  if (externalReference) {
    const existing = await loadEntryByExternalReference(db, externalReference);
    if (existing) {
      assertIdempotentEntryMatches(existing, {
        accountId,
        date: input.date,
        postDate: input.postDate ?? null,
        description: input.description,
        amountMinor: input.amountMinor,
        currency,
        entryType: input.entryType,
        transferDirection,
        categoryId,
        ownerPersonId,
        offsetsCategory: input.offsetsCategory ? 1 : 0,
        note: input.note ?? null
      }, reusedMessage);
      // A replay writes nothing, so it recalculates the months directly.
      await recalculateEntryMonths(db, input.date, input.postDate);
      return replayedEntry(existing, { accountId, accountName, currency });
    }
  }
  const entryId = `txn-${crypto.randomUUID()}`;
  const monthsToRecalculate = new Set([
    input.date.slice(0, 7),
    (input.postDate ?? input.date).slice(0, 7)
  ]);
  // A Shared entry is created with its split expense in the same batch.
  const sharedSplit = input.ownershipType === "shared" && input.entryType === "expense"
    ? await buildLinkedSplitUpsertStatements(db, {
        entryId,
        entry: {
          date: input.date,
          description: input.description,
          amountMinor: input.amountMinor,
          currency,
          payerPersonId: ownerPersonId,
          categoryId,
          note: input.note ?? null,
          accountKind: account.account_kind
        },
        splitBasisPoints: input.splitBasisPoints,
        splitAmountMinor: input.splitAmountMinor,
        splitGroupId: input.splitGroupId ?? null
      })
    : null;

  try {
    await db.batch([
      db
      .prepare(`
        INSERT INTO transactions (
          id, household_id, account_id, transaction_date, post_date,
          description, amount_minor, currency, entry_type, transfer_direction,
          category_id, owner_person_id, offsets_category, note, external_reference,
          original_amount_minor, original_currency, transaction_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        entryId,
        DEFAULT_HOUSEHOLD_ID,
        accountId,
        input.date,
        input.postDate ?? null,
        input.description,
        input.amountMinor,
        currency,
        input.entryType,
        transferDirection,
        categoryId,
        ownerPersonId,
        input.offsetsCategory ? 1 : 0,
        input.note ?? null,
        externalReference,
        input.originalAmountMinor ?? null,
        input.originalCurrency ?? null,
        entryTime
      ),
      ...(sharedSplit?.statements ?? []),
      buildAuditEventStatement(db, {
        entityType: "transaction",
        entityId: entryId,
        action: "entry_created",
        detail: `Created ${input.entryType} entry ${input.description} on ${input.date} in ${accountName}.`
      }),
      ...(withEntry?.(entryId) ?? []),
      ...buildMonthlySnapshotRefreshMarkers(db, monthsToRecalculate)
    ]);
  } catch (error) {
    const existing = externalReference
      ? await loadEntryByExternalReference(db, externalReference)
      : null;
    if (!existing) {
      throw error;
    }
    assertIdempotentEntryMatches(existing, {
      accountId,
      date: input.date,
      postDate: input.postDate ?? null,
      description: input.description,
      amountMinor: input.amountMinor,
      currency,
      entryType: input.entryType,
      transferDirection,
      categoryId,
      ownerPersonId,
      offsetsCategory: input.offsetsCategory ? 1 : 0,
      note: input.note ?? null
    }, reusedMessage);
    await recalculateEntryMonths(db, input.date, input.postDate);
    return replayedEntry(existing, { accountId, accountName, currency });
  }

  await refreshMonthlySnapshotsAfterWrite(db, monthsToRecalculate);

  // The split a Shared expense was created with, so the caller never adds
  // the entry to Splits a second time and its Undo removes both.
  return {
    entryId,
    created: true,
    accountId,
    accountName,
    currency,
    ...(entryTime ? { time: entryTime } : {}),
    ...(sharedSplit ? { linkedSplitExpenseId: sharedSplit.splitExpenseId, linkedSplitExpenseMonth: input.date.slice(0, 7) } : {})
  };
}

// A repeat create returns the entry it already made, with the split
// expense linked to it (if any), so a client that lost the first answer can
// show, and undo, exactly what was saved.
function replayedEntry(
  existing: IdempotentEntryRow,
  saved: { accountId: string; accountName: string; currency: string }
) {
  return {
    entryId: existing.id,
    created: false,
    ...saved,
    linkedSplitExpenseId: existing.linked_split_expense_id ?? null,
    linkedSplitExpenseMonth: existing.linked_split_expense_date ? existing.linked_split_expense_date.slice(0, 7) : null
  };
}

async function recalculateEntryMonths(db: D1Database, date: string, postDate?: string | null) {
  for (const month of new Set([date.slice(0, 7), (postDate ?? date).slice(0, 7)])) {
    await recalculateMonthlySnapshots(db, month);
  }
}

interface IdempotentEntryRow {
  id: string;
  account_id: string;
  transaction_date: string;
  post_date: string | null;
  description: string;
  amount_minor: number;
  currency: string;
  entry_type: string;
  transfer_direction: string | null;
  category_id: string | null;
  owner_person_id: string | null;
  offsets_category: number;
  note: string | null;
  linked_split_expense_id: string | null;
  linked_split_expense_date: string | null;
}

interface IdempotentEntryExpected {
  accountId: string;
  date: string;
  postDate: string | null;
  description: string;
  amountMinor: number;
  currency: string;
  entryType: "expense" | "income" | "transfer";
  transferDirection: "in" | "out" | null;
  categoryId: string | null;
  ownerPersonId: string | null;
  offsetsCategory: number;
  note: string | null;
}

async function loadEntryByExternalReference(db: D1Database, externalReference: string) {
  return db
    .prepare(`
      SELECT
        id,
        account_id,
        transaction_date,
        post_date,
        description,
        amount_minor,
        currency,
        entry_type,
        transfer_direction,
        category_id,
        owner_person_id,
        offsets_category,
        note,
        (
          SELECT split_expenses.id FROM split_expenses
          WHERE split_expenses.linked_transaction_id = transactions.id AND split_expenses.deleted_at IS NULL
          LIMIT 1
        ) AS linked_split_expense_id,
        (
          SELECT split_expenses.expense_date FROM split_expenses
          WHERE split_expenses.linked_transaction_id = transactions.id AND split_expenses.deleted_at IS NULL
          LIMIT 1
        ) AS linked_split_expense_date
      FROM transactions
      WHERE household_id = ? AND external_reference = ?
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, externalReference)
    .first<IdempotentEntryRow>();
}

function assertIdempotentEntryMatches(
  existing: IdempotentEntryRow,
  expected: IdempotentEntryExpected,
  reusedMessage: string
) {
  const matches = existing.account_id === expected.accountId
    && existing.transaction_date === expected.date
    && (existing.post_date ?? null) === (expected.postDate ?? null)
    && existing.description === expected.description
    && Number(existing.amount_minor) === expected.amountMinor
    && existing.currency === expected.currency
    && existing.entry_type === expected.entryType
    && existing.transfer_direction === expected.transferDirection
    && existing.category_id === expected.categoryId
    && existing.owner_person_id === expected.ownerPersonId
    && Number(existing.offsets_category) === expected.offsetsCategory
    && existing.note === expected.note;
  if (!matches) {
    throw new Error(reusedMessage);
  }
}

export async function deleteEntryRecord(
  db: D1Database,
  input: {
    entryId: string;
    // The entry's split goes in the same batch, so nobody is left owing for
    // it: Ask's Undo of an entry it just saved, and the Entries delete
    // dialog's "Remove from both". A settled split is refused as a whole
    // (buildLinkedSplitArchiveStatements). Without it ("Keep it in Splits")
    // a split recorded on Splits keeps its own life and only loses its link
    // to the entry.
    withLinkedSplit?: boolean;
  },
  // Writes that belong to this delete and must land with it or not at all
  // (Undo of a purchase an assistant sent: its record, its tap back to
  // waiting, its source link).
  withDelete?: () => D1PreparedStatement[]
) {
  const transaction = await db
    .prepare(`
      SELECT
        id,
        transaction_date,
        description,
        transfer_group_id,
        bank_certification_status
      FROM transactions
      WHERE household_id = ?
        AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .first<{
      id: string;
      transaction_date: string;
      description: string;
      transfer_group_id: string | null;
      bank_certification_status: "provisional" | "statement_certified";
    }>();

  if (!transaction) {
    throw new Error("Entry not found.");
  }

  // A statement certificate counts this entry. Removing it alone would
  // leave a certified statement that no longer adds up; rolling back the
  // statement import removes or restores it with everything it certified.
  if (transaction.bank_certification_status === "statement_certified") {
    throw new Error("This entry is certified by a bank statement, so it can't be deleted on its own. Roll back that statement import to remove it.");
  }

  const months = [transaction.transaction_date.slice(0, 7)];
  const splitArchive = input.withLinkedSplit ? await buildLinkedSplitArchiveStatements(db, input.entryId) : [];
  await db.batch([
    ...(transaction.transfer_group_id ? buildTransferGroupDissolveStatements(db, transaction.transfer_group_id) : []),
    ...splitArchive,
    db
      .prepare("DELETE FROM monthly_plan_entry_links WHERE transaction_id = ?")
      .bind(input.entryId),
    db
      .prepare("UPDATE split_expenses SET linked_transaction_id = NULL WHERE linked_transaction_id = ?")
      .bind(input.entryId),
    db
      .prepare("UPDATE split_settlements SET linked_transaction_id = NULL WHERE linked_transaction_id = ?")
      .bind(input.entryId),
    db
      .prepare("DELETE FROM transactions WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.entryId),
    buildAuditEventStatement(db, {
      entityType: "transaction",
      entityId: input.entryId,
      action: "entry_deleted",
      detail: `Deleted entry ${transaction.description} on ${transaction.transaction_date}.`
    }),
    ...(withDelete?.() ?? []),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return {
    entryId: input.entryId,
    deleted: true,
    ...(splitArchive.length ? { splitRemoved: true } : {})
  };
}

export async function linkTransferPair(
  db: D1Database,
  input: {
    fromEntryId: string;
    toEntryId: string;
  }
) {
  if (input.fromEntryId === input.toEntryId) {
    throw new Error("Transfer pair requires two different entries");
  }

  const [fromEntry, toEntry] = await Promise.all([
    db
      .prepare(`
        SELECT id, household_id, amount_minor, transfer_group_id, transaction_date
        FROM transactions
        WHERE id = ? AND household_id = ?
      `)
      .bind(input.fromEntryId, DEFAULT_HOUSEHOLD_ID)
      .first<{ id: string; household_id: string; amount_minor: number; transfer_group_id: string | null; transaction_date: string }>(),
    db
      .prepare(`
        SELECT id, household_id, amount_minor, transfer_group_id, transaction_date
        FROM transactions
        WHERE id = ? AND household_id = ?
      `)
      .bind(input.toEntryId, DEFAULT_HOUSEHOLD_ID)
      .first<{ id: string; household_id: string; amount_minor: number; transfer_group_id: string | null; transaction_date: string }>()
  ]);

  if (!fromEntry || !toEntry) {
    throw new Error("Transfer entries not found");
  }

  if (fromEntry.amount_minor !== toEntry.amount_minor) {
    throw new Error("Transfer matches require an exact amount match");
  }

  const transferCategory = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, "Transfer")
    .first<{ id: string }>();

  if (!transferCategory) {
    throw new Error("Transfer category not found");
  }

  const staleGroupIds = [fromEntry.transfer_group_id, toEntry.transfer_group_id].filter((id): id is string => Boolean(id));
  const groupId = `tg-${crypto.randomUUID()}`;
  const months = new Set([fromEntry.transaction_date.slice(0, 7), toEntry.transaction_date.slice(0, 7)]);
  const statements = [
    ...buildTransferLinkStatements(db, {
      groupId,
      fromEntryId: input.fromEntryId,
      toEntryId: input.toEntryId,
      transferCategoryId: transferCategory.id,
      note: "Linked from entries editor",
      staleGroupIds,
      purposeStatements: await buildTransferPurposeLinkStatements(db, input)
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ];
  await db.batch(statements);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return { groupId, linked: true };
}

export async function settleTransferPair(
  db: D1Database,
  input: {
    entryId: string;
    counterpartEntryId?: string;
    currentCategoryName: string;
    counterpartCategoryName?: string;
  }
) {
  const [currentEntry, counterpartFromInput] = await Promise.all([
    db
      .prepare(`
        SELECT id, household_id, transfer_group_id, transfer_direction, transaction_date
        FROM transactions
        WHERE id = ? AND household_id = ?
      `)
      .bind(input.entryId, DEFAULT_HOUSEHOLD_ID)
      .first<{ id: string; household_id: string; transfer_group_id: string | null; transfer_direction: "in" | "out" | null; transaction_date: string }>(),
    input.counterpartEntryId
      ? db
          .prepare(`
            SELECT id, household_id, transfer_group_id, transfer_direction, transaction_date
            FROM transactions
            WHERE id = ? AND household_id = ?
          `)
          .bind(input.counterpartEntryId, DEFAULT_HOUSEHOLD_ID)
          .first<{ id: string; household_id: string; transfer_group_id: string | null; transfer_direction: "in" | "out" | null; transaction_date: string }>()
      : Promise.resolve(null)
  ]);

  if (!currentEntry) {
    throw new Error("Transfer entry not found");
  }

  let counterpartEntry = counterpartFromInput;
  if (!counterpartEntry && currentEntry.transfer_group_id) {
    counterpartEntry = await db
      .prepare(`
        SELECT id, household_id, transfer_group_id, transfer_direction, transaction_date
        FROM transactions
        WHERE household_id = ? AND transfer_group_id = ? AND id != ?
        LIMIT 1
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, currentEntry.transfer_group_id, currentEntry.id)
      .first<{ id: string; household_id: string; transfer_group_id: string | null; transfer_direction: "in" | "out" | null; transaction_date: string }>();
  }

  const currentCategory = await db
    .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.currentCategoryName)
    .first<{ id: string }>();

  if (!currentCategory) {
    throw new Error(`Unknown category: ${input.currentCategoryName}`);
  }

  let counterpartCategoryId: string | null = null;
  if (counterpartEntry) {
    const counterpartCategory = await db
      .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.counterpartCategoryName ?? "Other")
      .first<{ id: string }>();

    if (!counterpartCategory) {
      throw new Error(`Unknown counterpart category: ${input.counterpartCategoryName ?? "Other"}`);
    }

    counterpartCategoryId = counterpartCategory.id;
  }

  const statements = [
    db
      .prepare(`
        UPDATE transactions
        SET
          entry_type = ?,
          transfer_direction = NULL,
          transfer_group_id = NULL,
          category_id = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND household_id = ?
      `)
      .bind(
        currentEntry.transfer_direction === "in" ? "income" : "expense",
        currentCategory.id,
        currentEntry.id,
        DEFAULT_HOUSEHOLD_ID
      )
  ];

  if (counterpartEntry && counterpartCategoryId) {
    statements.push(db
      .prepare(`
        UPDATE transactions
        SET
          entry_type = ?,
          transfer_direction = NULL,
          transfer_group_id = NULL,
          category_id = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND household_id = ?
      `)
      .bind(
        counterpartEntry.transfer_direction === "in" ? "income" : "expense",
        counterpartCategoryId,
        counterpartEntry.id,
        DEFAULT_HOUSEHOLD_ID
      ));
  }

  // Neither side is a transfer now, so neither keeps a purpose.
  statements.push(buildStalePurposeClearStatement(db, currentEntry.id));
  if (counterpartEntry) {
    statements.push(buildStalePurposeClearStatement(db, counterpartEntry.id));
  }

  const groupIds = new Set([currentEntry.transfer_group_id, counterpartEntry?.transfer_group_id].filter(Boolean));
  for (const groupId of groupIds) {
    statements.push(db
      .prepare("DELETE FROM transfer_groups WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, groupId));
  }

  const months = new Set(
    [currentEntry.transaction_date.slice(0, 7), counterpartEntry?.transaction_date?.slice(0, 7)]
      .filter((month): month is string => Boolean(month))
  );
  statements.push(
    buildAuditEventStatement(db, {
      entityType: "transfer_group",
      entityId: currentEntry.transfer_group_id ?? currentEntry.id,
      action: "transfer_settled",
      detail: `Broke transfer pair and converted ${currentEntry.id}${counterpartEntry ? ` and ${counterpartEntry.id}` : ""} into regular categories.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  );
  await db.batch(statements);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return { settled: true };
}

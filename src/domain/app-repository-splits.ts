import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { readSourceLink } from "./source-link";
import { transferPurposeSettleUpRefusal } from "./transfer-purpose-links";
import { buildAuditEventStatement } from "./app-repository-audit";
import { splitPayerForEntry } from "./split-payer";
import {
  groupSplits,
  newSplitRecordId,
  slugify
} from "./app-repository-helpers";
import { buildCloseSplitBatchStatement, buildReopenSplitBatchStatement, findActiveSplitBatchId, planActiveSplitBatch, resolveActiveSplitBatch } from "./app-repository-split-batches";
import { buildMonthlySnapshotRefreshMarkers, refreshMonthlySnapshotsAfterWrite } from "./app-repository-snapshots";
import { assertSplitSettlementUnchanged, SplitSettlementLockedError, type SplitSettlementFacts } from "./split-settlement-lock";
import { USUALLY_SHARED_CONFIRM_ABOVE, USUALLY_SHARED_POLICY } from "./usually-shared";
import { SPLIT_CORRECTION_DELETE_REFUSAL, SPLIT_CORRECTION_EDIT_REFUSAL, SPLIT_CORRECTION_RESTORE_REFUSAL, assertNotSplitCorrection } from "./app-repository-split-corrections";
import {
  findBestCrossCurrencySplitSettlementLedgerCandidate,
  findBestSplitExpenseMatch,
  findBestSplitSettlementLedgerCandidate
} from "./split-matching";
import { rebalanceSplitSharesForTotal, splitAmountMinorWithRoundedRemainder } from "./split-allocation";
import { calculateNetSettlement } from "./split-settlement-policy";
import { calculateFxRateBasisPoints, convertMinorAmount, normalizeSplitCurrency } from "./split-currency";
import { truncateReviewDescription } from "./review-description";
import { planSplitRefund } from "./split-refund";
import { getCurrentMonthKey } from "../lib/month";
import type {
  SplitExpenseDto,
  SplitGroupDto,
  SplitMatchCandidateDto,
  SplitSettlementDto,
  SplitSettlementCheckpointDto,
  SplitActivityHistoryDto,
  SplitSettlementCheckpointTransferDto
} from "../types/dto";

const SPLIT_MATCH_DESCRIPTION_MAX_LENGTH = 240;

async function assertSplitGroupCurrency(db: D1Database, groupId: string | null | undefined, currency: unknown) {
  if (!groupId) return normalizeSplitCurrency(currency);
  const group = await db.prepare("SELECT currency FROM split_groups WHERE id = ? AND household_id = ?")
    .bind(groupId, DEFAULT_HOUSEHOLD_ID).first<{ currency: string | null }>();
  if (!group) throw new Error("Split group not found.");
  const groupCurrency = normalizeSplitCurrency(group.currency);
  const recordCurrency = normalizeSplitCurrency(currency);
  if (groupCurrency !== recordCurrency) {
    throw new Error(`This group uses ${groupCurrency}. Split records in the group must use the same currency.`);
  }
  return groupCurrency;
}

export function paymentMethodForLinkedAccount(
  accountKind: "bank" | "credit_card" | "loan" | "cash" | "investment" | null | undefined,
  fallback: SplitExpenseDto["paymentMethod"]
): SplitExpenseDto["paymentMethod"] {
  if (accountKind === "credit_card") return "card";
  if (accountKind === "bank") return "bank";
  if (accountKind === "cash") return "cash";
  if (accountKind === "loan" || accountKind === "investment") return "other";
  return fallback;
}

async function assertSplitGroupExpenseSource(
  db: D1Database,
  groupId: string | null | undefined,
  paymentMethod: SplitExpenseDto["paymentMethod"]
) {
  if (!groupId) return;
  const group = await db.prepare("SELECT expense_source FROM split_groups WHERE id = ? AND household_id = ?")
    .bind(groupId, DEFAULT_HOUSEHOLD_ID)
    .first<{ expense_source: SplitGroupDto["expenseSource"] | null }>();
  if (!group) throw new Error("Split group not found.");
  const source = group.expense_source ?? "mixed";
  if (source === "cash" && paymentMethod !== "cash") {
    throw new Error("This group is Cash only. Record bank or card purchases in a Bank/card group.");
  }
  if (source === "ledger" && !["bank", "card"].includes(paymentMethod)) {
    throw new Error("This group is for Bank/card purchases. Record cash purchases in a Cash-only group.");
  }
}

export async function loadSplitGroups(db: D1Database): Promise<SplitGroupDto[]> {
  const groups = await db
    .prepare(`
      SELECT id, group_name, icon_key, sort_order, currency, expense_source
      FROM split_groups
      WHERE household_id = ?
      ORDER BY sort_order, group_name
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{
      id: string;
      group_name: string;
      icon_key: string | null;
      sort_order: number;
      currency: string | null;
      expense_source: SplitGroupDto["expenseSource"] | null;
    }>();

  return groups.results.map((group) => ({
    id: group.id,
    name: group.group_name,
    iconKey: group.icon_key ?? undefined,
    sortOrder: group.sort_order
    ,currency: normalizeSplitCurrency(group.currency)
    ,expenseSource: group.expense_source ?? "mixed"
  }));
}

// Which split records a load reads (docs/flows/splits-flow.md, "Settled
// sections load on demand"). A record is in a settled section when an
// active settlement checkpoint (not reopened or voided) covers it and its
// batch is not closed: the open period's own rule
// (partitionActivityBySettlement, split-open-period.ts). A closed batch's
// records stay with the page (the archive sheet shows them).
//   outside-settled-sections: everything the Splits page sends
//   settled-section: one checkpoint's records in one group (the lazy rows)
//   settled-in-group: every settled-section record of one group (search)
//   awaiting-match: records with no ledger link that no active settlement
//     checkpoint covers, the only ones the bank-match suggestions are for. A
//     covered record is settled and locked (a collapsed settled section), so
//     it is never suggested a bank row; reopening or voiding the checkpoint
//     brings it back. A closed batch's records stay in: Settle group puts
//     its own settle-up record in the batch it closes, and that record still
//     waits for its bank transfer.
export type SplitRecordScope =
  | { kind: "outside-settled-sections" }
  | { kind: "settled-section"; checkpointId: string; groupId: string }
  | { kind: "settled-in-group"; groupId: string }
  | { kind: "awaiting-match" };

// The most rows one settled load returns; a section beyond it is reported as
// truncated (production's largest is 287).
export const SPLIT_SETTLED_LOAD_LIMIT = 2000;

function splitRecordScopeSql(table: "split_expenses" | "split_settlements", scope: SplitRecordScope | undefined) {
  if (!scope) {
    return { sql: "", limit: "", binds: [] as string[] };
  }
  const recordKind = table === "split_expenses" ? "expense" : "settlement";
  // A non-correlated IN list: SQLite builds it once from the checkpoint's
  // own index instead of probing the items table per row.
  const covered = (checkpointFilter: string) => `${table}.id IN (
        SELECT checkpoint_items.record_id
        FROM split_settlement_checkpoint_items AS checkpoint_items
        INNER JOIN split_settlement_checkpoints AS covering ON covering.id = checkpoint_items.checkpoint_id
        WHERE covering.household_id = ? AND covering.status NOT IN ('reopened', 'voided')
          AND checkpoint_items.record_kind = '${recordKind}'${checkpointFilter}
      )`;
  if (scope.kind === "awaiting-match") {
    return {
      // A correction is not a payment, so no bank row can be its match.
      sql: `${table === "split_settlements" ? ` AND ${table}.correction_source_id IS NULL` : ""} AND ${table}.linked_transaction_id IS NULL AND NOT ${covered("")}`,
      limit: "",
      binds: [DEFAULT_HOUSEHOLD_ID]
    };
  }
  if (scope.kind === "outside-settled-sections") {
    return { sql: ` AND (split_batches.closed_on IS NOT NULL OR NOT ${covered("")})`, limit: "", binds: [DEFAULT_HOUSEHOLD_ID] };
  }
  const groupSql = ` AND COALESCE(${table}.split_group_id, 'split-group-none') = ?`;
  const limit = ` LIMIT ${SPLIT_SETTLED_LOAD_LIMIT}`;
  if (scope.kind === "settled-section") {
    return {
      sql: ` AND split_batches.closed_on IS NULL AND ${covered(" AND covering.id = ?")}${groupSql}`,
      limit,
      binds: [DEFAULT_HOUSEHOLD_ID, scope.checkpointId, scope.groupId]
    };
  }
  return { sql: ` AND split_batches.closed_on IS NULL AND ${covered("")}${groupSql}`, limit, binds: [DEFAULT_HOUSEHOLD_ID, scope.groupId] };
}

export async function loadSplitExpenses(db: D1Database, month = getCurrentMonthKey(), scope?: SplitRecordScope): Promise<SplitExpenseDto[]> {
  const scoped = splitRecordScopeSql("split_expenses", scope);
  // The expenses and their shares are read together: the shares' read
  // carries the same filter, so it needs nothing from the first.
  const [expenses, shares] = await Promise.all([db
    .prepare(`
      SELECT
        split_expenses.id,
        split_expenses.split_group_id,
        split_expenses.split_batch_id,
        split_expenses.expense_date,
        split_expenses.description,
        split_expenses.total_amount_minor,
        split_expenses.currency,
        split_expenses.home_amount_minor,
        split_expenses.fx_rate_basis_points,
        split_expenses.payment_method,
        split_expenses.payment_status,
        split_expenses.note,
        split_expenses.linked_transaction_id,
        split_expenses.refunds_split_expense_id,
        refunded.description AS refunds_description,
        refunded.expense_date AS refunds_date,
        split_groups.group_name,
        split_batches.batch_name,
        split_batches.closed_on,
        payer.id AS payer_person_id,
        payer.display_name AS payer_person_name,
        categories.name AS category_name,
        transactions.description AS linked_transaction_description,
        transactions.note AS linked_transaction_note,
        linked_categories.name AS linked_transaction_category_name,
        linked_accounts.account_kind AS linked_transaction_account_kind,
        COALESCE((SELECT json_object('label', source_links.label, 'url', source_links.url) FROM source_links WHERE source_links.household_id = split_expenses.household_id AND source_links.entity_kind = 'split_expense' AND source_links.entity_id = split_expenses.id), (SELECT json_object('label', source_links.label, 'url', source_links.url) FROM source_links WHERE source_links.household_id = split_expenses.household_id AND source_links.entity_kind = 'entry' AND source_links.entity_id = split_expenses.linked_transaction_id)) AS source_link
      FROM split_expenses
      LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
      LEFT JOIN split_batches ON split_batches.id = split_expenses.split_batch_id
      INNER JOIN people AS payer ON payer.id = split_expenses.payer_person_id
      LEFT JOIN categories ON categories.id = split_expenses.category_id
      LEFT JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
      LEFT JOIN accounts AS linked_accounts ON linked_accounts.id = transactions.account_id
      LEFT JOIN categories AS linked_categories ON linked_categories.id = transactions.category_id
      LEFT JOIN split_expenses AS refunded ON refunded.id = split_expenses.refunds_split_expense_id
      WHERE split_expenses.household_id = ? AND split_expenses.deleted_at IS NULL${scoped.sql}
      ORDER BY split_expenses.expense_date DESC, split_expenses.created_at DESC${scoped.limit}
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...scoped.binds)
    .all<{
      id: string;
      split_group_id: string | null;
      split_batch_id: string | null;
      expense_date: string;
      description: string;
      total_amount_minor: number;
      currency: string | null;
      home_amount_minor: number | null;
      fx_rate_basis_points: number | null;
      payment_method: SplitExpenseDto["paymentMethod"];
      payment_status: SplitExpenseDto["paymentStatus"];
      note: string | null;
      linked_transaction_id: string | null;
      refunds_split_expense_id: string | null;
      refunds_description: string | null;
      refunds_date: string | null;
      group_name: string | null;
      batch_name: string | null;
      closed_on: string | null;
      payer_person_id: string;
      payer_person_name: string;
      category_name: string | null;
      linked_transaction_description: string | null;
      linked_transaction_note: string | null;
      linked_transaction_category_name: string | null;
      linked_transaction_account_kind: "bank" | "credit_card" | "loan" | "cash" | "investment" | null;
      source_link: string | null;
    }>(), db
    .prepare(`
      SELECT
        split_expense_shares.split_expense_id,
        split_expense_shares.person_id,
        split_expense_shares.ratio_basis_points,
        split_expense_shares.amount_minor,
        people.display_name
      FROM split_expense_shares
      INNER JOIN split_expenses ON split_expenses.id = split_expense_shares.split_expense_id
      INNER JOIN people ON people.id = split_expense_shares.person_id
      ${scope ? "LEFT JOIN split_batches ON split_batches.id = split_expenses.split_batch_id" : ""}
      WHERE split_expenses.household_id = ?${scope ? ` AND split_expenses.deleted_at IS NULL${scoped.sql}` : ""}
      ORDER BY split_expense_shares.created_at
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...scoped.binds)
    .all<{
      split_expense_id: string;
      person_id: string;
      ratio_basis_points: number;
      amount_minor: number;
      display_name: string;
    }>()]);

  const shareMap = groupSplits(
    shares.results.map((row) => ({
      entry_id: row.split_expense_id,
      person_id: row.person_id,
      ratio_basis_points: row.ratio_basis_points,
      amount_minor: row.amount_minor,
      display_name: row.display_name
    })),
    "entry_id"
  );

  return expenses.results.map((row) => ({
    id: row.id,
    groupId: row.split_group_id ?? undefined,
    groupName: row.group_name ?? "Non-group expenses",
    batchId: row.split_batch_id ?? undefined,
    batchLabel: row.batch_name ?? undefined,
    batchClosedAt: row.closed_on ?? undefined,
    date: row.expense_date,
    description: row.description,
    categoryName: row.category_name ?? "Other",
    payerPersonId: row.payer_person_id,
    payerPersonName: row.payer_person_name,
    totalAmountMinor: row.total_amount_minor,
    currency: normalizeSplitCurrency(row.currency),
    homeAmountMinor: row.home_amount_minor ?? undefined,
    fxRateBasisPoints: row.fx_rate_basis_points ?? undefined,
    paymentMethod: paymentMethodForLinkedAccount(row.linked_transaction_account_kind, row.payment_method ?? "cash"),
    paymentStatus: row.payment_status ?? "recorded",
    note: row.note ?? undefined,
    linkedTransactionId: row.linked_transaction_id ?? undefined,
    linkedTransactionDescription: row.linked_transaction_description ?? undefined,
    linkedTransactionNote: row.linked_transaction_note ?? undefined,
    linkedTransactionCategoryName: row.linked_transaction_category_name ?? undefined,
    ...readSourceLink(row.source_link),
    // Only on a refund (DOMAIN.md "Split Refund"), so other rows do not grow.
    ...(row.refunds_split_expense_id
      ? { refundOf: { splitExpenseId: row.refunds_split_expense_id, description: row.refunds_description ?? "", date: row.refunds_date ?? "" } }
      : {}),
    shares: shareMap.get(row.id) ?? []
  }));
}

export async function loadSplitSettlements(db: D1Database, month = getCurrentMonthKey(), scope?: SplitRecordScope): Promise<SplitSettlementDto[]> {
  const scoped = splitRecordScopeSql("split_settlements", scope);
  const settlements = await db
    .prepare(`
      SELECT
        split_settlements.id,
        split_settlements.split_group_id,
        split_settlements.split_batch_id,
        split_settlements.settlement_date,
        split_settlements.amount_minor,
        split_settlements.currency,
        split_settlements.fx_rate_basis_points,
        split_settlements.payment_method,
        split_settlements.payment_status,
        split_settlements.note,
        split_settlements.linked_transaction_id,
        split_settlements.correction_source_id,
        split_settlements.correction_reason,
        split_groups.group_name,
        split_batches.batch_name,
        split_batches.closed_on,
        from_person.id AS from_person_id,
        from_person.display_name AS from_person_name,
        to_person.id AS to_person_id,
        to_person.display_name AS to_person_name,
        transactions.description AS linked_transaction_description,
        transactions.note AS linked_transaction_note,
        linked_categories.name AS linked_transaction_category_name,
        linked_accounts.account_kind AS linked_transaction_account_kind
      FROM split_settlements
      LEFT JOIN split_groups ON split_groups.id = split_settlements.split_group_id
      LEFT JOIN split_batches ON split_batches.id = split_settlements.split_batch_id
      INNER JOIN people AS from_person ON from_person.id = split_settlements.from_person_id
      INNER JOIN people AS to_person ON to_person.id = split_settlements.to_person_id
      LEFT JOIN transactions ON transactions.id = split_settlements.linked_transaction_id
      LEFT JOIN accounts AS linked_accounts ON linked_accounts.id = transactions.account_id
      LEFT JOIN categories AS linked_categories ON linked_categories.id = transactions.category_id
      WHERE split_settlements.household_id = ? AND split_settlements.deleted_at IS NULL${scoped.sql}
      ORDER BY split_settlements.settlement_date DESC, split_settlements.created_at DESC${scoped.limit}
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...scoped.binds)
    .all<{
      id: string;
      split_group_id: string | null;
      split_batch_id: string | null;
      settlement_date: string;
      amount_minor: number;
      currency: string | null;
      fx_rate_basis_points: number | null;
      payment_method: SplitSettlementDto["paymentMethod"];
      payment_status: SplitSettlementDto["paymentStatus"];
      note: string | null;
      linked_transaction_id: string | null;
      correction_source_id: string | null;
      correction_reason: string | null;
      group_name: string | null;
      batch_name: string | null;
      closed_on: string | null;
      from_person_id: string;
      from_person_name: string;
      to_person_id: string;
      to_person_name: string;
      linked_transaction_description: string | null;
      linked_transaction_note: string | null;
      linked_transaction_category_name: string | null;
      linked_transaction_account_kind: "bank" | "credit_card" | "loan" | "cash" | "investment" | null;
    }>();

  return settlements.results.map((row) => ({
    id: row.id,
    groupId: row.split_group_id ?? undefined,
    groupName: row.group_name ?? "Non-group expenses",
    batchId: row.split_batch_id ?? undefined,
    batchLabel: row.batch_name ?? undefined,
    batchClosedAt: row.closed_on ?? undefined,
    date: row.settlement_date,
    fromPersonId: row.from_person_id,
    fromPersonName: row.from_person_name,
    toPersonId: row.to_person_id,
    toPersonName: row.to_person_name,
    amountMinor: row.amount_minor,
    currency: normalizeSplitCurrency(row.currency),
    fxRateBasisPoints: row.fx_rate_basis_points ?? undefined,
    paymentMethod: paymentMethodForLinkedAccount(row.linked_transaction_account_kind, row.payment_method ?? "cash"),
    paymentStatus: row.payment_status ?? "recorded",
    note: row.note ?? undefined,
    linkedTransactionId: row.linked_transaction_id ?? undefined,
    linkedTransactionDescription: row.linked_transaction_description ?? undefined,
    linkedTransactionNote: row.linked_transaction_note ?? undefined,
    linkedTransactionCategoryName: row.linked_transaction_category_name ?? undefined,
    ...(row.correction_source_id ? { correction: { sourceRecordId: row.correction_source_id, reason: row.correction_reason ?? "" } } : {})
  }));
}

export async function loadSplitSettlementCheckpoints(db: D1Database): Promise<SplitSettlementCheckpointDto[]> {
  // The checkpoints, their records and their matched transfers are read
  // together (each read filters by the household on its own); only the
  // payment candidates wait for them.
  const [rows, items, matches, legacyMatches] = await Promise.all([db.prepare(`
    SELECT
      checkpoints.id, checkpoints.from_person_id, checkpoints.to_person_id,
      checkpoints.amount_minor, checkpoints.currency, checkpoints.settlement_date, checkpoints.settled_at, checkpoints.status,
      checkpoints.matched_transaction_id, checkpoints.matched_amount_minor,
      checkpoints.note, from_person.display_name AS from_person_name,
      to_person.display_name AS to_person_name
    FROM split_settlement_checkpoints AS checkpoints
    LEFT JOIN people AS from_person ON from_person.id = checkpoints.from_person_id
    LEFT JOIN people AS to_person ON to_person.id = checkpoints.to_person_id
    WHERE checkpoints.household_id = ?
    ORDER BY checkpoints.settlement_date DESC, checkpoints.created_at DESC
  `).bind(DEFAULT_HOUSEHOLD_ID).all<{
    id: string; from_person_id: string | null; from_person_name: string | null;
    to_person_id: string | null; to_person_name: string | null; amount_minor: number; currency: string | null;
    settlement_date: string; settled_at: string | null; status: SplitSettlementCheckpointDto["status"];
    matched_transaction_id: string | null; matched_amount_minor: number;
    note: string | null;
  }>(), db.prepare(`
    SELECT checkpoint_id, record_id
    FROM split_settlement_checkpoint_items
    WHERE checkpoint_id IN (SELECT id FROM split_settlement_checkpoints WHERE household_id = ?)
  `).bind(DEFAULT_HOUSEHOLD_ID).all<{ checkpoint_id: string; record_id: string }>(), db.prepare(`
    SELECT matches.checkpoint_id, matches.transaction_id, matches.amount_minor,
      matches.ledger_amount_minor, matches.fx_rate_basis_points, transactions.currency,
      transactions.transaction_date, transactions.description
    FROM split_settlement_checkpoint_matches AS matches
    INNER JOIN split_settlement_checkpoints AS checkpoints ON checkpoints.id = matches.checkpoint_id
    INNER JOIN transactions ON transactions.id = matches.transaction_id
    WHERE checkpoints.household_id = ?
    ORDER BY matches.created_at, matches.id
  `).bind(DEFAULT_HOUSEHOLD_ID).all<{ checkpoint_id: string; transaction_id: string; amount_minor: number; ledger_amount_minor: number | null; fx_rate_basis_points: number | null; currency: string; transaction_date: string; description: string }>(), db.prepare(`
    SELECT checkpoints.id AS checkpoint_id, checkpoints.matched_transaction_id AS transaction_id,
      checkpoints.matched_amount_minor AS amount_minor, transactions.amount_minor AS ledger_amount_minor,
      NULL AS fx_rate_basis_points, transactions.currency, transactions.transaction_date,
      transactions.description
    FROM split_settlement_checkpoints AS checkpoints
    INNER JOIN transactions ON transactions.id = checkpoints.matched_transaction_id
    WHERE checkpoints.household_id = ? AND checkpoints.matched_transaction_id IS NOT NULL
  `).bind(DEFAULT_HOUSEHOLD_ID).all<{ checkpoint_id: string; transaction_id: string; amount_minor: number; ledger_amount_minor: number | null; fx_rate_basis_points: number | null; currency: string; transaction_date: string; description: string }>()]);
  const itemMap = new Map<string, string[]>();
  for (const item of items.results) itemMap.set(item.checkpoint_id, [...(itemMap.get(item.checkpoint_id) ?? []), item.record_id]);
  const matchMap = new Map<string, SplitSettlementCheckpointTransferDto[]>();
  for (const match of [...legacyMatches.results, ...matches.results]) {
    const transfers = matchMap.get(match.checkpoint_id) ?? [];
    if (!transfers.some((transfer) => transfer.transactionId === match.transaction_id)) {
      transfers.push({ transactionId: match.transaction_id, transactionDate: match.transaction_date, description: match.description, amountMinor: match.amount_minor, currency: normalizeSplitCurrency(match.currency), ledgerAmountMinor: match.ledger_amount_minor ?? undefined, fxRateBasisPoints: match.fx_rate_basis_points ?? undefined });
    }
    matchMap.set(match.checkpoint_id, transfers);
  }
  const checkpoints: SplitSettlementCheckpointDto[] = rows.results.map((row) => ({
    id: row.id,
    fromPersonId: row.from_person_id ?? undefined,
    fromPersonName: row.from_person_name ?? undefined,
    toPersonId: row.to_person_id ?? undefined,
    toPersonName: row.to_person_name ?? undefined,
    amountMinor: row.amount_minor,
    currency: normalizeSplitCurrency(row.currency),
    settlementDate: row.settlement_date,
    settledAt: row.settled_at ?? undefined,
    status: row.status,
    matchedTransactionId: row.matched_transaction_id ?? undefined,
    matchedAmountMinor: matchMap.get(row.id)?.reduce((total, transfer) => total + transfer.amountMinor, 0) ?? row.matched_amount_minor,
    matchedTransfers: matchMap.get(row.id) ?? [],
    includedRecordCount: itemMap.get(row.id)?.length ?? 0,
    includedRecordIds: itemMap.get(row.id) ?? [],
    note: row.note ?? undefined
  }));
  return Promise.all(checkpoints.map(async (checkpoint) => {
    const paymentCandidate = await findCheckpointPaymentCandidate(db, checkpoint);
    return paymentCandidate ? { ...checkpoint, paymentCandidate } : checkpoint;
  }));
}

// A payment between the two people for exactly what an open settlement still
// needs, within two weeks after it, that is not yet a matched transfer: the
// settlement paid, waiting to be matched (the Splits check-in reads it).
async function findCheckpointPaymentCandidate(db: D1Database, checkpoint: SplitSettlementCheckpointDto) {
  const remainingMinor = checkpoint.amountMinor - checkpoint.matchedAmountMinor;
  if (!["open", "partially_matched"].includes(checkpoint.status) || remainingMinor <= 0 || !checkpoint.fromPersonId || !checkpoint.toPersonId) {
    return undefined;
  }
  const rows = await db.prepare(`
    SELECT id, transaction_date, entry_type, transfer_direction, owner_person_id
    FROM transactions
    WHERE household_id = ?
      AND ABS(amount_minor) = ?
      AND transaction_date BETWEEN ? AND date(?, '+14 days')
      AND transfer_group_id IS NULL
      AND owner_person_id IN (?, ?)
      AND id NOT IN (SELECT transaction_id FROM split_settlement_checkpoint_matches)
    ORDER BY transaction_date, id
    LIMIT 6
  `).bind(DEFAULT_HOUSEHOLD_ID, remainingMinor, checkpoint.settlementDate, checkpoint.settlementDate, checkpoint.fromPersonId, checkpoint.toPersonId)
    .all<{ id: string; transaction_date: string; entry_type: string; transfer_direction: string | null; owner_person_id: string }>();
  const payer = rows.results.find((row) => row.owner_person_id === checkpoint.fromPersonId && (row.entry_type === "expense" || (row.entry_type === "transfer" && row.transfer_direction === "out")));
  const payee = rows.results.find((row) => row.owner_person_id === checkpoint.toPersonId && (row.entry_type === "income" || (row.entry_type === "transfer" && row.transfer_direction === "in")));
  const first = payer ?? payee;
  if (!first) {
    return undefined;
  }
  return {
    date: first.transaction_date,
    amountMinor: remainingMinor,
    entryIds: [payer?.id, payee?.id].filter((id): id is string => Boolean(id)),
    countedAsSpending: payer?.entry_type === "expense" || payee?.entry_type === "income"
  };
}

async function loadCheckpointedRecordIds(db: D1Database) {
  const rows = await db.prepare(`
    SELECT items.record_kind, items.record_id
    FROM split_settlement_checkpoint_items AS items
    INNER JOIN split_settlement_checkpoints AS checkpoints ON checkpoints.id = items.checkpoint_id
    WHERE checkpoints.household_id = ? AND checkpoints.status NOT IN ('reopened', 'voided')
  `).bind(DEFAULT_HOUSEHOLD_ID).all<{ record_kind: "expense" | "settlement"; record_id: string }>();
  return new Set(rows.results.map((row) => `${row.record_kind}:${row.record_id}`));
}

// What Simplify would record, read only: the open records it would cover
// and the one payment they net to (Ask's Simplify card shows exactly this
// before the person saves). Throws what the command would refuse.
export async function planSplitSettlementCheckpoint(
  db: D1Database,
  input: { viewerPersonId: string; currency?: string }
) {
  const people = await db.prepare("SELECT id, display_name FROM people WHERE household_id = ? ORDER BY created_at, id LIMIT 2")
    .bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; display_name: string }>();
  const viewer = people.results.find((person) => person.id === input.viewerPersonId);
  const other = people.results.find((person) => person.id !== input.viewerPersonId);
  if (!viewer || !other) throw new Error("Settlement simplification requires two household people.");
  const [expenses, settlements, checkpointed] = await Promise.all([
    loadSplitExpenses(db), loadSplitSettlements(db), loadCheckpointedRecordIds(db)
  ]);
  const requestedCurrency = input.currency ? normalizeSplitCurrency(input.currency) : undefined;
  const allOpenExpenses = expenses.filter((row) => !row.batchClosedAt && !checkpointed.has(`expense:${row.id}`));
  const allOpenSettlements = settlements.filter((row) => !row.batchClosedAt && !checkpointed.has(`settlement:${row.id}`));
  const currencies = new Set([...allOpenExpenses, ...allOpenSettlements].map((row) => row.currency));
  if (requestedCurrency && !currencies.has(requestedCurrency) && currencies.size > 0) {
    throw new Error(`No open split records are available in ${requestedCurrency}.`);
  }
  if (!requestedCurrency && currencies.size > 1) throw new Error("Simplify settlement requires one currency. Select a currency-specific group before simplifying.");
  const currency = requestedCurrency ?? [...currencies][0] ?? "SGD";
  const existingCheckpoint = await db.prepare("SELECT id FROM split_settlement_checkpoints WHERE household_id = ? AND currency = ? AND settled_at IS NULL AND status IN ('open', 'partially_matched') LIMIT 1")
    .bind(DEFAULT_HOUSEHOLD_ID, currency).first<{ id: string }>();
  if (existingCheckpoint) throw new Error(`An active ${currency} settlement checkpoint already exists. Reopen it before creating another.`);
  const openExpenses = allOpenExpenses.filter((row) => row.currency === currency);
  const openSettlements = allOpenSettlements.filter((row) => row.currency === currency);
  const balances = new Map<string, number>();
  for (const row of openExpenses) {
    const primary = row.shares[0];
    const secondary = row.shares[1];
    const raw = row.payerPersonId === primary?.personId ? (secondary?.amountMinor ?? 0) : -(primary?.amountMinor ?? 0);
    const amount = input.viewerPersonId === secondary?.personId ? -raw : raw;
    const groupId = row.groupId ?? "split-group-none";
    balances.set(groupId, (balances.get(groupId) ?? 0) + amount);
  }
  for (const row of openSettlements) {
    // Positive = the other person owes the viewer (the expenses above). A payment
    // to the viewer settles some of that, so it counts against it, as the Splits
    // balance does (splitSettlementBalanceForView).
    const amount = row.toPersonId === input.viewerPersonId ? -row.amountMinor : row.amountMinor;
    const groupId = row.groupId ?? "split-group-none";
    balances.set(groupId, (balances.get(groupId) ?? 0) + amount);
  }
  const net = calculateNetSettlement([...balances].map(([groupId, amountMinor]) => ({ groupId, amountMinor })), viewer.display_name, other.display_name);
  return { viewer, other, currency, openExpenses, openSettlements, net };
}

export async function createSplitSettlementCheckpoint(
  db: D1Database,
  input: { viewerPersonId: string; date: string; note?: string; currency?: string }
) {
  const { viewer, other, currency, openExpenses, openSettlements, net } = await planSplitSettlementCheckpoint(db, input);
  const id = newSplitRecordId("split-checkpoint");
  const status = net.amountMinor === 0 ? "internally_offset" : "open";
  // The checkpoint, every record it covers and its audit event commit
  // together (Persistence Atomicity Contract): a failure part way leaves no
  // checkpoint covering only some of the open records.
  await db.batch([
    db.prepare(`
      INSERT INTO split_settlement_checkpoints
        (id, household_id, from_person_id, to_person_id, amount_minor, currency, settlement_date, status, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, DEFAULT_HOUSEHOLD_ID, net.fromPersonName ? (net.fromPersonName === viewer.display_name ? viewer.id : other.id) : null,
      net.toPersonName ? (net.toPersonName === viewer.display_name ? viewer.id : other.id) : null,
      net.amountMinor, currency, input.date, status, input.note ?? null),
    ...openExpenses.map((row) => db.prepare("INSERT INTO split_settlement_checkpoint_items (id, checkpoint_id, record_kind, record_id) VALUES (?, ?, 'expense', ?)").bind(`${id}-expense-${row.id}`, id, row.id)),
    ...openSettlements.map((row) => db.prepare("INSERT INTO split_settlement_checkpoint_items (id, checkpoint_id, record_kind, record_id) VALUES (?, ?, 'settlement', ?)").bind(`${id}-settlement-${row.id}`, id, row.id)),
    buildAuditEventStatement(db, {
      entityType: "split_settlement_checkpoint",
      entityId: id,
      action: "split_checkpoint_created",
      detail: `Simplified ${openExpenses.length + openSettlements.length} open split records in ${currency} into one settlement.`
    })
  ]);
  return { checkpointId: id, amountMinor: net.amountMinor, currency, status };
}

export async function reopenSplitSettlementCheckpoint(db: D1Database, checkpointId: string) {
  const existing = await db.prepare("SELECT id FROM split_settlement_checkpoints WHERE id = ? AND household_id = ?")
    .bind(checkpointId, DEFAULT_HOUSEHOLD_ID).first<{ id: string }>();
  if (!existing) throw new Error("Settlement checkpoint not found.");
  await db.prepare("UPDATE split_settlement_checkpoints SET status = 'reopened', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ?").bind(checkpointId, DEFAULT_HOUSEHOLD_ID).run();
  return { checkpointId, status: "reopened" as const };
}

// A household can confirm the real-world repayment before the bank transaction
// is available. This deliberately does not change reconciliation status.
export async function markSplitSettlementCheckpointPaid(db: D1Database, checkpointId: string) {
  const checkpoint = await db.prepare("SELECT id, status, settled_at FROM split_settlement_checkpoints WHERE id = ? AND household_id = ?")
    .bind(checkpointId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string; status: SplitSettlementCheckpointDto["status"]; settled_at: string | null }>();
  if (!checkpoint) throw new Error("Settlement checkpoint not found.");
  if (["reopened", "voided", "internally_offset", "matched"].includes(checkpoint.status)) {
    throw new Error("Only an unmatched settlement can be marked paid.");
  }
  if (checkpoint.settled_at) return { checkpointId, settledAt: checkpoint.settled_at };
  await db.prepare("UPDATE split_settlement_checkpoints SET settled_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ?")
    .bind(checkpointId, DEFAULT_HOUSEHOLD_ID).run();
  const marked = await db.prepare("SELECT settled_at FROM split_settlement_checkpoints WHERE id = ? AND household_id = ?")
    .bind(checkpointId, DEFAULT_HOUSEHOLD_ID).first<{ settled_at: string | null }>();
  return { checkpointId, settledAt: marked?.settled_at ?? undefined };
}

export async function undoSplitSettlementCheckpointPaid(db: D1Database, checkpointId: string) {
  const checkpoint = await db.prepare("SELECT id, status, settled_at FROM split_settlement_checkpoints WHERE id = ? AND household_id = ?")
    .bind(checkpointId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string; status: SplitSettlementCheckpointDto["status"]; settled_at: string | null }>();
  if (!checkpoint) throw new Error("Settlement checkpoint not found.");
  if (!checkpoint.settled_at) throw new Error("This settlement is not marked paid.");
  if (checkpoint.status === "matched") throw new Error("Remove the bank match before undoing a paid settlement.");
  await db.prepare("UPDATE split_settlement_checkpoints SET settled_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ?")
    .bind(checkpointId, DEFAULT_HOUSEHOLD_ID).run();
  return { checkpointId };
}

export async function matchSplitSettlementCheckpoint(db: D1Database, input: { checkpointId: string; transactionId: string; fxRateBasisPoints?: number }) {
  const checkpoint = await db.prepare("SELECT amount_minor, currency, status, matched_transaction_id, matched_amount_minor FROM split_settlement_checkpoints WHERE id = ? AND household_id = ?")
    .bind(input.checkpointId, DEFAULT_HOUSEHOLD_ID).first<{ amount_minor: number; currency: string; status: SplitSettlementCheckpointDto["status"]; matched_transaction_id: string | null; matched_amount_minor: number }>();
  if (!checkpoint) throw new Error("Settlement checkpoint not found.");
  if (["reopened", "voided", "internally_offset"].includes(checkpoint.status)) throw new Error("This settlement checkpoint is not open for matching.");
  const alreadyUsed = await db.prepare(`
    SELECT checkpoint_id FROM split_settlement_checkpoint_matches WHERE transaction_id = ?
    UNION ALL
    SELECT id FROM split_settlement_checkpoints WHERE matched_transaction_id = ? AND id != ?
    LIMIT 1
  `).bind(input.transactionId, input.transactionId, input.checkpointId).first<{ checkpoint_id: string }>();
  if (alreadyUsed) throw new Error("This transfer is already matched to another settlement checkpoint.");
  const alreadyMatched = await db.prepare("SELECT transaction_id FROM split_settlement_checkpoint_matches WHERE checkpoint_id = ? AND transaction_id = ?")
    .bind(input.checkpointId, input.transactionId).first<{ transaction_id: string }>();
  if (alreadyMatched || checkpoint.matched_transaction_id === input.transactionId) throw new Error("This transfer is already matched to this settlement checkpoint.");
  const row = await db.prepare("SELECT amount_minor, currency, entry_type FROM transactions WHERE id = ? AND household_id = ?")
    .bind(input.transactionId, DEFAULT_HOUSEHOLD_ID).first<{ amount_minor: number; currency: string; entry_type: string }>();
  if (!row || row.entry_type !== "transfer") throw new Error("Checkpoint matches require a transfer entry.");
  // A transfer that says what it pays for is not a settle-up (transfer-purpose.ts).
  const purposeRefusal = await transferPurposeSettleUpRefusal(db, input.transactionId);
  if (purposeRefusal) throw new Error(purposeRefusal);
  const ledgerAmountMinor = Math.abs(row.amount_minor);
  const ledgerCurrency = normalizeSplitCurrency(row.currency);
  const checkpointCurrency = normalizeSplitCurrency(checkpoint.currency);
  const fxRateBasisPoints = ledgerCurrency === checkpointCurrency ? 10000 : Number(input.fxRateBasisPoints ?? 0);
  if (fxRateBasisPoints <= 0) throw new Error(`This transfer is ${ledgerCurrency}, but the checkpoint is ${checkpointCurrency}. Enter the agreed FX rate before matching.`);
  const amountMinor = ledgerCurrency === checkpointCurrency ? ledgerAmountMinor : convertMinorAmount(ledgerAmountMinor, fxRateBasisPoints);
  const totalMatchedMinor = checkpoint.matched_amount_minor + amountMinor;
  const status = totalMatchedMinor === checkpoint.amount_minor ? "matched" : totalMatchedMinor < checkpoint.amount_minor ? "partially_matched" : "open";
  await db.prepare("INSERT INTO split_settlement_checkpoint_matches (id, checkpoint_id, transaction_id, amount_minor, ledger_amount_minor, fx_rate_basis_points) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(`${input.checkpointId}-match-${input.transactionId}`, input.checkpointId, input.transactionId, amountMinor, ledgerAmountMinor, fxRateBasisPoints).run();
  await db.prepare("UPDATE split_settlement_checkpoints SET matched_transaction_id = COALESCE(matched_transaction_id, ?), matched_amount_minor = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ?")
    .bind(input.transactionId, totalMatchedMinor, status, input.checkpointId, DEFAULT_HOUSEHOLD_ID).run();
  return { checkpointId: input.checkpointId, status, matchedAmountMinor: totalMatchedMinor, remainingMinor: Math.max(0, checkpoint.amount_minor - totalMatchedMinor) };
}

export async function unmatchSplitSettlementCheckpoint(db: D1Database, input: { checkpointId: string; transactionId: string }) {
  const checkpoint = await db.prepare("SELECT amount_minor, status, matched_transaction_id, matched_amount_minor FROM split_settlement_checkpoints WHERE id = ? AND household_id = ?")
    .bind(input.checkpointId, DEFAULT_HOUSEHOLD_ID).first<{ amount_minor: number; status: SplitSettlementCheckpointDto["status"]; matched_transaction_id: string | null; matched_amount_minor: number }>();
  if (!checkpoint) throw new Error("Settlement checkpoint not found.");
  if (["reopened", "voided", "internally_offset"].includes(checkpoint.status)) throw new Error("This settlement checkpoint cannot be changed.");
  const match = await db.prepare("SELECT amount_minor FROM split_settlement_checkpoint_matches WHERE checkpoint_id = ? AND transaction_id = ?")
    .bind(input.checkpointId, input.transactionId).first<{ amount_minor: number }>();
  if (!match) throw new Error("This transfer is not matched to the settlement checkpoint.");
  const totalMatchedMinor = Math.max(0, checkpoint.matched_amount_minor - match.amount_minor);
  const status = totalMatchedMinor === checkpoint.amount_minor ? "matched" : totalMatchedMinor > 0 ? "partially_matched" : "open";
  await db.prepare("DELETE FROM split_settlement_checkpoint_matches WHERE checkpoint_id = ? AND transaction_id = ?").bind(input.checkpointId, input.transactionId).run();
  const nextLegacyTransactionId = await db.prepare("SELECT transaction_id FROM split_settlement_checkpoint_matches WHERE checkpoint_id = ? ORDER BY created_at, id LIMIT 1")
    .bind(input.checkpointId).first<{ transaction_id: string }>();
  await db.prepare("UPDATE split_settlement_checkpoints SET matched_transaction_id = ?, matched_amount_minor = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ?")
    .bind(nextLegacyTransactionId?.transaction_id ?? null, totalMatchedMinor, status, input.checkpointId, DEFAULT_HOUSEHOLD_ID).run();
  return { checkpointId: input.checkpointId, status, matchedAmountMinor: totalMatchedMinor, remainingMinor: Math.max(0, checkpoint.amount_minor - totalMatchedMinor) };
}

// The widest date gap split-matching.ts accepts (settle-ups: 7 days), plus a
// day of margin so a window edge never drops a real candidate.
const SPLIT_MATCH_WINDOW_DAYS = 8;
const SPLIT_MATCH_MAX_WINDOWS = 40;

function shiftIsoDate(date: string, days: number) {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

// The imported rows within one record's own date window, in the query's
// order. Every rule in split-matching.ts drops a row further away, so the
// result is the same, but a record never tokenises the descriptions of rows
// that only another record's window brought in.
function rowsNearDate<T extends { transaction_date: string }>(rows: T[], date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return rows;
  }
  const from = shiftIsoDate(date, -SPLIT_MATCH_WINDOW_DAYS);
  const to = shiftIsoDate(date, SPLIT_MATCH_WINDOW_DAYS);
  return rows.filter((row) => row.transaction_date >= from && row.transaction_date <= to);
}

// Merges the unlinked records' dates into the fewest date ranges that cover
// every possible candidate. Past a cap, one range spans them all.
export function buildSplitMatchDateWindows(dates: string[]): { from: string; to: string }[] {
  const shift = shiftIsoDate;
  const sorted = Array.from(new Set(dates.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))).sort();
  const windows: { from: string; to: string }[] = [];
  for (const date of sorted) {
    const from = shift(date, -SPLIT_MATCH_WINDOW_DAYS);
    const to = shift(date, SPLIT_MATCH_WINDOW_DAYS);
    const last = windows[windows.length - 1];
    if (last && from <= last.to) {
      last.to = to;
    } else {
      windows.push({ from, to });
    }
  }
  if (windows.length > SPLIT_MATCH_MAX_WINDOWS) {
    return [{ from: windows[0].from, to: windows[windows.length - 1].to }];
  }
  return windows;
}

export type SplitMatchRow = {
  id: string;
  transaction_date: string;
  description: string;
  amount_minor: number;
  currency: string;
  entry_type: "expense" | "income" | "transfer";
  owner_person_id: string | null;
  import_id: string;
};

const SPLIT_MATCH_ROW_COLUMNS = `
        transactions.id,
        transactions.transaction_date,
        SUBSTR(transactions.description, 1, ${SPLIT_MATCH_DESCRIPTION_MAX_LENGTH + 1}) AS description,
        transactions.amount_minor,
        transactions.currency,
        transactions.entry_type,
        transactions.owner_person_id,
        transactions.import_id`;

// A row another split record already holds is refused at link time
// (linkSplitExpenseMatch), so it is never suggested. The checkpoint matches
// are a non-correlated list, built once (they have no transaction_id index,
// so a correlated probe would scan them for every row).
const SPLIT_MATCH_ROW_FREE = `NOT EXISTS (SELECT 1 FROM split_expenses WHERE split_expenses.linked_transaction_id = transactions.id AND split_expenses.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM split_settlements WHERE split_settlements.linked_transaction_id = transactions.id AND split_settlements.deleted_at IS NULL)
        AND transactions.id NOT IN (SELECT split_settlement_checkpoint_matches.transaction_id FROM split_settlement_checkpoint_matches)`;

// The ids of the records waiting for a match (scope "awaiting-match"), for a
// reader that already holds the records (Ask's To do reads every split record).
function awaitingMatchWhere(table: "split_expenses" | "split_settlements") {
  const scoped = splitRecordScopeSql(table, { kind: "awaiting-match" });
  return { where: `${table}.household_id = ? AND ${table}.deleted_at IS NULL${scoped.sql}`, binds: [DEFAULT_HOUSEHOLD_ID, ...scoped.binds] };
}

export function awaitingMatchIdsSql(table: "split_expenses" | "split_settlements") {
  const { where, binds } = awaitingMatchWhere(table);
  return { sql: `SELECT ${table}.id FROM ${table} WHERE ${where}`, binds };
}

// The imported rows near any record waiting for a match, in ONE read that
// needs nothing read first (Ask's To do sends it beside its other reads).
// The waiting records' days are merged in SQL into runs no more than
// 2 x SPLIT_MATCH_WINDOW_DAYS apart, and each run is one range on
// idx_transactions_household_date (CROSS JOIN keeps the runs the outer loop,
// so the date index is used), so a row is read once whatever the overlap.
export function splitMatchRowsForWaitingSql() {
  const expenses = awaitingMatchWhere("split_expenses");
  const settlements = awaitingMatchWhere("split_settlements");
  return {
    sql: `
      WITH waiting(day) AS (
        SELECT split_expenses.expense_date FROM split_expenses WHERE ${expenses.where}
        UNION
        SELECT split_settlements.settlement_date FROM split_settlements WHERE ${settlements.where}
      ),
      marked AS (
        SELECT day, CASE WHEN julianday(day) - julianday(LAG(day) OVER (ORDER BY day)) <= ${SPLIT_MATCH_WINDOW_DAYS * 2} THEN 0 ELSE 1 END AS starts
        FROM waiting WHERE day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      ),
      runs AS (SELECT day, SUM(starts) OVER (ORDER BY day) AS run FROM marked),
      spans AS (SELECT date(MIN(day), '-${SPLIT_MATCH_WINDOW_DAYS} days') AS from_date, date(MAX(day), '+${SPLIT_MATCH_WINDOW_DAYS} days') AS to_date FROM runs GROUP BY run)
      SELECT ${SPLIT_MATCH_ROW_COLUMNS}
      FROM spans
      CROSS JOIN transactions ON transactions.household_id = ? AND transactions.transaction_date BETWEEN spans.from_date AND spans.to_date
      INNER JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.import_id IS NOT NULL
        AND imports.status = 'completed'
        AND ${SPLIT_MATCH_ROW_FREE}
      ORDER BY transactions.transaction_date DESC, transactions.created_at DESC`,
    binds: [...expenses.binds, ...settlements.binds, DEFAULT_HOUSEHOLD_ID]
  };
}

export async function loadSplitMatchCandidates(db: D1Database, month = getCurrentMonthKey()): Promise<SplitMatchCandidateDto[]> {
  return (await loadSplitMatchCandidatesWithRecords(db, month)).matches;
}

// The bank-match suggestions and the records they were found for: the
// unlinked ones no settlement checkpoint covers (scope "awaiting-match"). A
// covered record is locked and folded into a settled section, so it is never
// offered a bank row, and its date never widens the imported rows read. The
// Splits page checks a suggestion's record against the person view with
// these records.
export async function loadSplitMatchCandidatesWithRecords(db: D1Database, month = getCurrentMonthKey()): Promise<{
  matches: SplitMatchCandidateDto[];
  expenses: SplitExpenseDto[];
  settlements: SplitSettlementDto[];
}> {
  const [expenses, settlements] = await Promise.all([
    loadSplitExpenses(db, month, { kind: "awaiting-match" }),
    loadSplitSettlements(db, month, { kind: "awaiting-match" })
  ]);
  return { matches: await buildSplitMatchCandidates(db, expenses, settlements), expenses, settlements };
}

async function buildSplitMatchCandidates(db: D1Database, expenses: SplitExpenseDto[], settlements: SplitSettlementDto[]): Promise<SplitMatchCandidateDto[]> {
  // A settled-period correction is not a payment: no bank row can be its match.
  settlements = settlements.filter((item) => !item.correction);
  const unlinkedDates = [
    ...expenses.filter((item) => !item.linkedTransactionId).map((item) => item.date),
    ...settlements.filter((item) => !item.linkedTransactionId).map((item) => item.date)
  ];
  // Nothing waits for a match, so no imported row can be a candidate: skip
  // reading the whole imported ledger (every page that counts matches paid
  // for it).
  if (!unlinkedDates.length) {
    return [];
  }
  // A candidate lies within a week of an unlinked record's date
  // (split-matching.ts), so only those date windows are read: one query,
  // each window a range on idx_transactions_household_date (a multi-index
  // OR), with the unsettled records' dates only.
  const windows = buildSplitMatchDateWindows(unlinkedDates);
  if (!windows.length) {
    return [];
  }
  const windowPredicate = windows.map(() => "transactions.transaction_date BETWEEN ? AND ?").join(" OR ");
  const transactionRows = await db
    .prepare(`
      SELECT ${SPLIT_MATCH_ROW_COLUMNS}
      FROM transactions
      INNER JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.household_id = ?
        AND transactions.import_id IS NOT NULL
        AND imports.status = 'completed'
        AND (${windowPredicate})
        AND ${SPLIT_MATCH_ROW_FREE}
      ORDER BY transactions.transaction_date DESC, transactions.created_at DESC
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...windows.flatMap((window) => [window.from, window.to]))
    .all<SplitMatchRow>();

  return matchSplitRecordsToRows(expenses, settlements, transactionRows.results);
}

// The suggestions for the records waiting for a match, from the imported rows
// read for them. Pure: the Splits page and Ask's To do (pages/reminders.ts)
// both judge with it.
export function matchSplitRecordsToRows(expenses: SplitExpenseDto[], settlements: SplitSettlementDto[], rows: SplitMatchRow[]): SplitMatchCandidateDto[] {
  settlements = settlements.filter((item) => !item.correction);
  const transactionRows = { results: rows };
  const matches: SplitMatchCandidateDto[] = [];

  for (const expense of expenses.filter((item) => !item.linkedTransactionId)) {
    const candidate = findBestSplitExpenseMatch(expense, rowsNearDate(transactionRows.results, expense.date));

    if (!candidate) {
      continue;
    }

    matches.push({
      id: `expense-match-${expense.id}-${candidate.row.id}`,
      kind: "expense",
      groupId: expense.groupId ?? "split-group-none",
      groupName: expense.groupName,
      splitRecordId: expense.id,
      splitDate: expense.date,
      splitDescription: expense.description,
      splitAmountMinor: expense.totalAmountMinor,
      splitCurrency: normalizeSplitCurrency(expense.currency),
      transactionId: candidate.row.id,
      transactionDate: candidate.row.transaction_date,
      transactionDescription: truncateReviewDescription(candidate.row.description, SPLIT_MATCH_DESCRIPTION_MAX_LENGTH),
      amountMinor: candidate.row.amount_minor,
      transactionCurrency: normalizeSplitCurrency(candidate.row.currency),
      amountDeltaMinor: candidate.amountDelta,
      dateDeltaDays: candidate.dateDelta,
      confidenceLabel: normalizeSplitCurrency(candidate.row.currency) === normalizeSplitCurrency(expense.currency) && candidate.amountDelta === 0 && candidate.dateDelta <= 1 ? "High" : "Medium",
      reviewLabel: candidate.reason === "exact-amount-and-date"
        ? "Same amount and date as this split expense"
        : "Imported transaction could match this split expense",
      requiresFxReview: normalizeSplitCurrency(candidate.row.currency) !== normalizeSplitCurrency(expense.currency),
      fxRateBasisPoints: normalizeSplitCurrency(candidate.row.currency) !== normalizeSplitCurrency(expense.currency)
        ? calculateFxRateBasisPoints(Math.abs(expense.totalAmountMinor), Math.abs(candidate.row.amount_minor))
        : undefined
    });
  }

  for (const settlement of settlements.filter((item) => !item.linkedTransactionId)) {
    const nearRows = rowsNearDate(transactionRows.results, settlement.date);
    const sameCurrencyRows = nearRows.filter((row) => normalizeSplitCurrency(row.currency) === normalizeSplitCurrency(settlement.currency));
    const crossCurrencyRows = nearRows.filter((row) => normalizeSplitCurrency(row.currency) !== normalizeSplitCurrency(settlement.currency));
    const candidate = findBestSplitSettlementLedgerCandidate(
      settlement,
      sameCurrencyRows
    ) ?? findBestCrossCurrencySplitSettlementLedgerCandidate(settlement, crossCurrencyRows);

    if (!candidate) {
      continue;
    }

    matches.push({
      id: `settlement-match-${settlement.id}-${candidate.row.id}`,
      kind: "settlement",
      groupId: settlement.groupId ?? "split-group-none",
      groupName: settlement.groupName,
      splitRecordId: settlement.id,
      splitDate: settlement.date,
      splitDescription: `${settlement.fromPersonName} to ${settlement.toPersonName}`,
      splitAmountMinor: settlement.amountMinor,
      splitCurrency: normalizeSplitCurrency(settlement.currency),
      transactionId: candidate.row.id,
      transactionDate: candidate.row.transaction_date,
      transactionDescription: truncateReviewDescription(candidate.row.description, SPLIT_MATCH_DESCRIPTION_MAX_LENGTH),
      amountMinor: candidate.row.amount_minor,
      transactionCurrency: normalizeSplitCurrency(candidate.row.currency),
      amountDeltaMinor: candidate.amountDelta,
      dateDeltaDays: candidate.dateDelta,
      confidenceLabel: normalizeSplitCurrency(candidate.row.currency) === normalizeSplitCurrency(settlement.currency) && candidate.amountDelta === 0 && candidate.dateDelta <= 1 ? "High" : "Medium",
      reviewLabel: "Imported transfer could match this settle-up",
      requiresFxReview: normalizeSplitCurrency(candidate.row.currency) !== normalizeSplitCurrency(settlement.currency),
      fxRateBasisPoints: normalizeSplitCurrency(candidate.row.currency) !== normalizeSplitCurrency(settlement.currency)
        ? calculateFxRateBasisPoints(Math.abs(settlement.amountMinor), Math.abs(candidate.row.amount_minor))
        : undefined
    });
  }

  return matches;
}

export async function createSplitGroupRecord(
  db: D1Database,
  input: { name: string; currency?: string; expenseSource?: SplitGroupDto["expenseSource"] }
) {
  const { id, statement } = buildSplitGroupInsertStatement(db, input);
  await statement.run();

  return { groupId: id };
}

// A new Splits group's row, for createSplitGroupRecord or another command's
// own batch (a trip made with its own group, saveTripEvent).
export function buildSplitGroupInsertStatement(
  db: D1Database,
  input: { name: string; currency?: string; expenseSource?: SplitGroupDto["expenseSource"] }
) {
  const id = newSplitRecordId(`split-group-${slugify(input.name)}`);
  const statement = db
    .prepare(`
      INSERT INTO split_groups (
        id, household_id, group_name, currency, expense_source, sort_order
      ) VALUES (?, ?, ?, ?, ?, ?)
    `)
    .bind(id, DEFAULT_HOUSEHOLD_ID, input.name.trim(), normalizeSplitCurrency(input.currency), input.expenseSource ?? "mixed", Date.now());
  return { id, statement };
}

export async function createSplitExpenseRecord(
  db: D1Database,
  input: {
    groupId?: string | null;
    date: string;
    description: string;
    categoryName: string;
    payerPersonName: string;
    amountMinor: number;
    note?: string;
    currency?: string;
    homeAmountMinor?: number;
    fxRateBasisPoints?: number | null;
    paymentMethod?: SplitExpenseDto["paymentMethod"];
    paymentStatus?: SplitExpenseDto["paymentStatus"];
    splitBasisPoints?: number;
    splitAmountMinor?: number;
  },
  // Writes that belong to this expense and must land with it or not at all
  // (a purchase an assistant sent: its record and source link).
  withExpense?: (splitExpenseId: string) => D1PreparedStatement[]
) {
  const currency = await assertSplitGroupCurrency(db, input.groupId, input.currency);
  await assertSplitGroupExpenseSource(db, input.groupId, input.paymentMethod ?? "cash");
  const { categoryId, payerPersonId, sharePeople } = await resolveSplitExpenseRefs(
    db,
    input.categoryName,
    input.payerPersonName
  );

  const id = newSplitRecordId("split-expense");
  // All-or-nothing (docs/code-spec.md "Persistence Atomicity Contract"): a
  // new current batch, the expense and both shares commit together.
  const { id: batchId, statements: batchStatements } = await resolveActiveSplitBatch(db, {
    groupId: input.groupId || null,
    date: input.date
  });
  const { firstBasisPoints, secondBasisPoints, firstAmount, secondAmount } = buildSplitShareAmounts(input.amountMinor, input.splitBasisPoints, input.splitAmountMinor);
  const shares = [
    { personId: sharePeople[0].id, ratioBasisPoints: firstBasisPoints, amountMinor: firstAmount },
    { personId: sharePeople[1].id, ratioBasisPoints: secondBasisPoints, amountMinor: secondAmount }
  ];

  const expenseStatement = db
    .prepare(`
      INSERT INTO split_expenses (
        id, household_id, split_group_id, split_batch_id, payer_person_id, expense_date,
        description, category_id, total_amount_minor, currency, home_amount_minor,
        fx_rate_basis_points, payment_method, payment_status, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      id,
      DEFAULT_HOUSEHOLD_ID,
      input.groupId || null,
      batchId,
      payerPersonId,
      input.date,
      input.description.trim(),
      categoryId,
      input.amountMinor,
      currency,
      input.homeAmountMinor ?? null,
      input.fxRateBasisPoints ?? null,
      input.paymentMethod ?? "cash",
      input.paymentStatus ?? "recorded",
      input.note ?? null
    );

  await db.batch([
    ...batchStatements,
    expenseStatement,
    ...shares.map((share) => db
      .prepare(`
        INSERT INTO split_expense_shares (
          id, split_expense_id, person_id, ratio_basis_points, amount_minor
        ) VALUES (?, ?, ?, ?, ?)
      `)
      .bind(`${id}-${share.personId}`, id, share.personId, share.ratioBasisPoints, share.amountMinor)),
    ...(withExpense?.(id) ?? [])
  ]);

  return { splitExpenseId: id };
}

async function resolveSplitExpenseRefs(db: D1Database, categoryName: string, payerPersonName: string) {
  // Resolve form labels against current DB rows, not seed fixtures, so renamed people and real categories stay authoritative.
  const [category, payer, people] = await Promise.all([
    db
      .prepare("SELECT id FROM categories WHERE household_id = ? AND name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, categoryName)
      .first<{ id: string }>(),
    db
      .prepare("SELECT id FROM people WHERE household_id = ? AND display_name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, payerPersonName)
      .first<{ id: string }>(),
    loadSplitSharePeople(db)
  ]);

  if (!category?.id) {
    throw new Error("Unknown split expense category.");
  }

  if (!payer?.id) {
    throw new Error("Unknown split expense payer.");
  }

  return { categoryId: category.id, payerPersonId: payer.id, sharePeople: people };
}

async function resolveSplitSettlementRefs(db: D1Database, fromPersonName: string, toPersonName: string) {
  const [fromPerson, toPerson] = await Promise.all([
    db
      .prepare("SELECT id FROM people WHERE household_id = ? AND display_name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, fromPersonName)
      .first<{ id: string }>(),
    db
      .prepare("SELECT id FROM people WHERE household_id = ? AND display_name = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, toPersonName)
      .first<{ id: string }>()
  ]);

  if (!fromPerson?.id || !toPerson?.id || fromPerson.id === toPerson.id) {
    throw new Error("Settlement requires two different people.");
  }

  return { fromPersonId: fromPerson.id, toPersonId: toPerson.id };
}

async function loadSplitSharePeople(db: D1Database) {
  const people = await db
    .prepare(`
      SELECT id
      FROM people
      WHERE household_id = ?
      ORDER BY
        CASE role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END,
        created_at,
        id
      LIMIT 2
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{ id: string }>();

  if (people.results.length < 2) {
    throw new Error("Split expenses require two people.");
  }

  return people.results;
}

// What one person owes the other on Splits right now, per group: the open
// records only (a batch not settled, nothing a settle-up checkpoint covers),
// the same rule as the Splits page's balance. Positive: `debtorId` owes
// `creditorId`; negative: the other way. In each group's own currency. With
// `batchId`, that batch only. Read only, one statement.
export async function loadOpenSplitOwed(
  db: D1Database,
  input: { debtorId: string; creditorId: string; batchId?: string }
): Promise<Array<{ groupId: string | null; groupName: string; currency: string; owedMinor: number }>> {
  const { debtorId, creditorId } = input;
  const batchFilter = input.batchId ? "AND records.batch_id = ?" : "";
  const result = await db
    .prepare(`
      WITH covered AS (
        SELECT checkpoint_items.record_kind, checkpoint_items.record_id
        FROM split_settlement_checkpoint_items AS checkpoint_items
        INNER JOIN split_settlement_checkpoints AS covering ON covering.id = checkpoint_items.checkpoint_id
        WHERE covering.household_id = ? AND covering.status NOT IN ('reopened', 'voided')
      ),
      records AS (
        SELECT split_expenses.split_group_id AS group_id, split_expenses.split_batch_id AS batch_id,
          CASE
            WHEN split_expenses.payer_person_id = ? THEN COALESCE((SELECT amount_minor FROM split_expense_shares WHERE split_expense_id = split_expenses.id AND person_id = ?), 0)
            WHEN split_expenses.payer_person_id = ? THEN -COALESCE((SELECT amount_minor FROM split_expense_shares WHERE split_expense_id = split_expenses.id AND person_id = ?), 0)
            ELSE 0
          END AS owed_minor
        FROM split_expenses
        LEFT JOIN split_batches ON split_batches.id = split_expenses.split_batch_id
        WHERE split_expenses.household_id = ? AND split_expenses.deleted_at IS NULL
          AND split_batches.closed_on IS NULL
          AND split_expenses.id NOT IN (SELECT record_id FROM covered WHERE record_kind = 'expense')
        UNION ALL
        SELECT split_settlements.split_group_id, split_settlements.split_batch_id,
          CASE
            WHEN split_settlements.from_person_id = ? AND split_settlements.to_person_id = ? THEN -split_settlements.amount_minor
            WHEN split_settlements.from_person_id = ? AND split_settlements.to_person_id = ? THEN split_settlements.amount_minor
            ELSE 0
          END
        FROM split_settlements
        LEFT JOIN split_batches ON split_batches.id = split_settlements.split_batch_id
        WHERE split_settlements.household_id = ? AND split_settlements.deleted_at IS NULL
          AND split_batches.closed_on IS NULL
          AND split_settlements.id NOT IN (SELECT record_id FROM covered WHERE record_kind = 'settlement')
      )
      SELECT records.group_id, COALESCE(split_groups.group_name, '') AS group_name,
        COALESCE(split_groups.currency, 'SGD') AS currency, SUM(records.owed_minor) AS owed_minor
      FROM records
      LEFT JOIN split_groups ON split_groups.id = records.group_id
      WHERE 1 = 1 ${batchFilter}
      GROUP BY records.group_id
      ORDER BY group_name
    `)
    .bind(
      DEFAULT_HOUSEHOLD_ID,
      creditorId, debtorId, debtorId, creditorId,
      DEFAULT_HOUSEHOLD_ID,
      debtorId, creditorId, creditorId, debtorId,
      DEFAULT_HOUSEHOLD_ID,
      ...(input.batchId ? [input.batchId] : [])
    )
    .all<{ group_id: string | null; group_name: string; currency: string | null; owed_minor: number }>();
  return result.results.map((row) => ({
    groupId: row.group_id ?? null,
    groupName: row.group_name,
    currency: normalizeSplitCurrency(row.currency),
    owedMinor: Number(row.owed_minor ?? 0)
  }));
}

export async function createSplitSettlementRecord(
  db: D1Database,
  input: {
    groupId?: string | null;
    date: string;
    fromPersonName: string;
    toPersonName: string;
    amountMinor: number;
    note?: string;
    currency?: string;
    fxRateBasisPoints?: number | null;
    paymentMethod?: SplitSettlementDto["paymentMethod"];
    paymentStatus?: SplitSettlementDto["paymentStatus"];
    // The caller's retry key (Ask's Record payment, Ask audit B26). The
    // payment's id is made from it, so the same request twice finds the row
    // already recorded (the primary key also stops two at once) and answers
    // with it: a retry after a lost answer never records it twice.
    requestId?: string;
  }
) {
  if (input.requestId !== undefined && !SETTLEMENT_REQUEST_ID.test(input.requestId)) {
    throw new Error("Missing or invalid requestId. Nothing was recorded.");
  }
  const currency = await assertSplitGroupCurrency(db, input.groupId, input.currency);
  const { fromPersonId, toPersonId } = await resolveSplitSettlementRefs(db, input.fromPersonName, input.toPersonName);

  const groupId = input.groupId || null;
  const id = input.requestId ? `split-settlement-request-${input.requestId}` : newSplitRecordId("split-settlement");
  const replay = () => input.requestId
    ? findSettlementReplay(db, id, { groupId, date: input.date, fromPersonId, toPersonId, amountMinor: input.amountMinor, currency })
    : Promise.resolve(null);
  const replayed = await replay();
  if (replayed) return replayed;
  const batch = await resolveActiveSplitBatch(db, { groupId, date: input.date });
  // A payment settles the group only when nothing is owed either way after
  // it. Paying more or less than is owed leaves the rest open, owed the
  // right way round (Ask audit B9: $50 paid on $48 owed is $2 owed back,
  // never a group closed as settled with $2 gone).
  const [owedBefore] = batch.statements.length
    ? [{ owedMinor: 0 }]
    : await loadOpenSplitOwed(db, { debtorId: fromPersonId, creditorId: toPersonId, batchId: batch.id });
  const owedAfter = (owedBefore?.owedMinor ?? 0) - input.amountMinor;
  const closeStatement = owedAfter === 0
    ? await buildCloseSplitBatchStatement(db, { batchId: batch.id, groupId, closedOn: input.date })
    : null;

  try {
    await db.batch([
      ...batch.statements,
      db
        .prepare(`
          INSERT INTO split_settlements (
            id, household_id, split_group_id, split_batch_id, from_person_id, to_person_id,
            settlement_date, amount_minor, currency, fx_rate_basis_points, payment_method, payment_status, note
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(
          id,
          DEFAULT_HOUSEHOLD_ID,
          groupId,
          batch.id,
          fromPersonId,
          toPersonId,
          input.date,
          input.amountMinor,
          currency,
          input.fxRateBasisPoints ?? null,
          input.paymentMethod ?? "cash",
          input.paymentStatus ?? "recorded",
          input.note ?? null
        ),
      ...(closeStatement ? [closeStatement] : []),
      // Its history line commits with it (Ask audit B27).
      buildAuditEventStatement(db, {
        entityType: "split_settlement",
        entityId: id,
        action: "split_settlement_created",
        detail: `Recorded a ${currency} settle-up payment on Splits.`
      })
    ]);
  } catch (error) {
    // The same request at the same moment: the first one recorded it.
    const raced = await replay();
    if (raced) return raced;
    throw error;
  }

  return { settlementId: id, owedBeforeMinor: owedBefore?.owedMinor ?? 0, owedAfterMinor: owedAfter, settled: owedAfter === 0 };
}

const SETTLEMENT_REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

// A payment already recorded under this request id: the same payment
// answers with its id; different facts under the same id are refused.
async function findSettlementReplay(
  db: D1Database,
  id: string,
  expected: { groupId: string | null; date: string; fromPersonId: string; toPersonId: string; amountMinor: number; currency: string }
) {
  const row = await db
    .prepare("SELECT split_group_id, settlement_date, from_person_id, to_person_id, amount_minor, currency FROM split_settlements WHERE id = ? AND household_id = ?")
    .bind(id, DEFAULT_HOUSEHOLD_ID)
    .first<{ split_group_id: string | null; settlement_date: string; from_person_id: string; to_person_id: string; amount_minor: number; currency: string }>();
  if (!row) return null;
  const same = (row.split_group_id ?? null) === expected.groupId
    && row.settlement_date === expected.date
    && row.from_person_id === expected.fromPersonId
    && row.to_person_id === expected.toPersonId
    && Number(row.amount_minor) === expected.amountMinor
    && row.currency === expected.currency;
  if (!same) {
    throw new Error("This request already recorded a different payment. Nothing was recorded.");
  }
  return { settlementId: id, replayed: true as const };
}

export async function updateSplitExpenseRecord(
  db: D1Database,
  input: {
    splitExpenseId: string;
    groupId?: string | null;
    date: string;
    description: string;
    categoryName: string;
    payerPersonName: string;
    amountMinor: number;
    note?: string;
    splitBasisPoints?: number;
    splitAmountMinor?: number;
    currency?: string;
    homeAmountMinor?: number;
    fxRateBasisPoints?: number | null;
    paymentMethod?: SplitExpenseDto["paymentMethod"];
    paymentStatus?: SplitExpenseDto["paymentStatus"];
  }
) {
  const currency = await assertSplitGroupCurrency(db, input.groupId, input.currency);
  await assertSplitGroupExpenseSource(db, input.groupId, input.paymentMethod ?? "cash");
  const { categoryId, payerPersonId, sharePeople } = await resolveSplitExpenseRefs(
    db,
    input.categoryName,
    input.payerPersonName
  );

  const existing = await db
    .prepare(`
      SELECT split_group_id, split_batch_id, linked_transaction_id, refunds_split_expense_id
      FROM split_expenses
      WHERE id = ? AND household_id = ?
    `)
    .bind(input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .first<{ split_group_id: string | null; split_batch_id: string | null; linked_transaction_id: string | null; refunds_split_expense_id: string | null }>();
  if (!existing) {
    throw new Error("Split expense not found.");
  }

  const nextGroupId = input.groupId || null;
  // A refund (DOMAIN.md "Split Refund") is edited by its size, like any
  // split, and stays a credit: its total and shares are stored negative.
  const sign = existing.refunds_split_expense_id ? -1 : 1;
  const sized = buildSplitShareAmounts(Math.abs(input.amountMinor), input.splitBasisPoints, input.splitAmountMinor === undefined ? undefined : Math.abs(input.splitAmountMinor));
  const { firstBasisPoints, secondBasisPoints } = sized;
  const firstAmount = sign * sized.firstAmount;
  const secondAmount = sign * sized.secondAmount;
  const totalAmountMinor = sign < 0 ? -Math.abs(input.amountMinor) : input.amountMinor;
  const homeAmountMinor = input.homeAmountMinor === undefined ? undefined : sign * Math.abs(input.homeAmountMinor);
  await assertSplitSettlementUnchanged(db, {
    recordKind: "expense",
    recordId: input.splitExpenseId,
    next: () => ({
      date: input.date,
      groupId: nextGroupId,
      currency,
      amountMinor: totalAmountMinor,
      partyIds: [payerPersonId],
      shares: [
        { personId: sharePeople[0].id, amountMinor: firstAmount },
        { personId: sharePeople[1].id, amountMinor: secondAmount }
      ]
    })
  });

  const batch = existing.split_group_id === nextGroupId
    ? { batchId: existing.split_batch_id, statements: [] }
    : await planActiveSplitBatch(db, { groupId: nextGroupId, date: input.date });
  // A linked entry counts by its split shares in person views, so a share
  // (or payer) change moves the stored month totals of the entry's month.
  const months = existing.linked_transaction_id ? await linkedEntryMonths(db, input.splitExpenseId) : [];

  await db.batch([
    ...batch.statements,
    db
      .prepare(`
        UPDATE split_expenses
        SET split_group_id = ?, split_batch_id = ?, payer_person_id = ?, expense_date = ?, description = ?,
            category_id = ?, total_amount_minor = ?, currency = ?, home_amount_minor = ?,
            fx_rate_basis_points = ?, payment_method = ?, payment_status = ?, note = ?
        WHERE id = ? AND household_id = ?
      `)
      .bind(
        nextGroupId,
        batch.batchId ?? null,
        payerPersonId,
        input.date,
        input.description.trim(),
        categoryId,
        totalAmountMinor,
        currency,
        homeAmountMinor ?? null,
        input.fxRateBasisPoints ?? null,
        input.paymentMethod ?? "cash",
        input.paymentStatus ?? "recorded",
        input.note ?? null,
        input.splitExpenseId,
        DEFAULT_HOUSEHOLD_ID
      ),
    db.prepare("DELETE FROM split_expense_shares WHERE split_expense_id = ?").bind(input.splitExpenseId),
    db
      .prepare(`
        INSERT INTO split_expense_shares (
          id, split_expense_id, person_id, ratio_basis_points, amount_minor
        ) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)
      `)
      .bind(
        `${input.splitExpenseId}-${sharePeople[0].id}`,
        input.splitExpenseId,
        sharePeople[0].id,
        firstBasisPoints,
        firstAmount,
        `${input.splitExpenseId}-${sharePeople[1].id}`,
        input.splitExpenseId,
        sharePeople[1].id,
        secondBasisPoints,
        secondAmount
      ),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  if (existing.linked_transaction_id) {
    await syncLinkedTransactionToSplitExpense(db, {
      transactionId: existing.linked_transaction_id,
      splitBasisPoints: firstBasisPoints
    });
  }

  return { splitExpenseId: input.splitExpenseId };
}

export async function updateSplitExpenseNoteRecord(
  db: D1Database,
  input: {
    splitExpenseId: string;
    note?: string;
  }
) {
  const existing = await db
    .prepare("SELECT id FROM split_expenses WHERE id = ? AND household_id = ?")
    .bind(input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string }>();
  if (!existing) {
    throw new Error("Split expense not found.");
  }

  await db
    .prepare("UPDATE split_expenses SET note = ? WHERE id = ? AND household_id = ?")
    .bind(input.note ?? null, input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .run();

  return { splitExpenseId: input.splitExpenseId, updated: true };
}

export async function updateSplitExpenseCategoryRecord(
  db: D1Database,
  input: {
    splitExpenseId: string;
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

  const existing = await db
    .prepare("SELECT id FROM split_expenses WHERE id = ? AND household_id = ?")
    .bind(input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string }>();
  if (!existing) {
    throw new Error("Split expense not found.");
  }

  await db
    .prepare("UPDATE split_expenses SET category_id = ? WHERE id = ? AND household_id = ?")
    .bind(category.id, input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .run();

  return { splitExpenseId: input.splitExpenseId, updated: true };
}

function buildSplitShareAmounts(amountMinor: number, splitBasisPoints = 5000, splitAmountMinor?: number) {
  const safeAmountMinor = Math.max(0, Number(amountMinor ?? 0));
  const safeBasisPoints = Math.max(0, Math.min(10000, splitBasisPoints));
  const hasExactAmount = typeof splitAmountMinor === "number" && Number.isFinite(splitAmountMinor);
  const firstAmount = hasExactAmount
    ? Math.min(safeAmountMinor, Math.max(0, Math.round(splitAmountMinor)))
    : splitAmountMinorWithRoundedRemainder(safeAmountMinor, safeBasisPoints).firstAmount;
  const secondAmount = safeAmountMinor - firstAmount;
  const firstBasisPoints = safeAmountMinor > 0
    ? Math.max(0, Math.min(10000, Math.round((firstAmount / safeAmountMinor) * 10000)))
    : 0;

  return {
    firstBasisPoints,
    secondBasisPoints: 10000 - firstBasisPoints,
    firstAmount,
    secondAmount
  };
}

async function syncLinkedTransactionToSplitExpense(
  _db: D1Database,
  input: { transactionId: string; splitBasisPoints: number }
) {
  // Split allocation is owned by split_expense_shares. Linking a split expense
  // must not rewrite the ledger entry owner.
  void input.transactionId;
  void input.splitBasisPoints;
}

export async function updateSplitSettlementRecord(
  db: D1Database,
  input: {
    settlementId: string;
    groupId?: string | null;
    date: string;
    fromPersonName: string;
    toPersonName: string;
    amountMinor: number;
    note?: string;
    currency?: string;
    fxRateBasisPoints?: number | null;
    paymentMethod?: SplitSettlementDto["paymentMethod"];
    paymentStatus?: SplitSettlementDto["paymentStatus"];
  }
) {
  await assertNotSplitCorrection(db, input.settlementId, SPLIT_CORRECTION_EDIT_REFUSAL);
  const currency = await assertSplitGroupCurrency(db, input.groupId, input.currency);
  const { fromPersonId, toPersonId } = await resolveSplitSettlementRefs(db, input.fromPersonName, input.toPersonName);

  const existing = await db
    .prepare(`
      SELECT split_group_id, split_batch_id
      FROM split_settlements
      WHERE id = ? AND household_id = ?
    `)
    .bind(input.settlementId, DEFAULT_HOUSEHOLD_ID)
    .first<{ split_group_id: string | null; split_batch_id: string | null }>();
  if (!existing) {
    throw new Error("Split settlement not found.");
  }

  const nextGroupId = input.groupId || null;
  await assertSplitSettlementUnchanged(db, {
    recordKind: "settlement",
    recordId: input.settlementId,
    next: () => ({
      date: input.date,
      groupId: nextGroupId,
      currency,
      amountMinor: input.amountMinor,
      partyIds: [fromPersonId, toPersonId],
      shares: []
    })
  });

  const movesGroup = existing.split_group_id !== nextGroupId;
  const batch = movesGroup
    ? await planActiveSplitBatch(db, { groupId: nextGroupId, date: input.date })
    : { batchId: existing.split_batch_id, statements: [] };
  // A settle-up moved to another group settles that group's current batch.
  // One that stays keeps its batch as it is: closed, or open again after
  // Undo settle-up, where editing it must not settle the group again.
  const closeBatchStatement = movesGroup && batch.batchId
    ? await buildCloseSplitBatchStatement(db, { batchId: batch.batchId, groupId: nextGroupId, closedOn: input.date })
    : null;

  await db.batch([
    ...batch.statements,
    db
      .prepare(`
        UPDATE split_settlements
        SET split_group_id = ?, split_batch_id = ?, from_person_id = ?, to_person_id = ?,
            settlement_date = ?, amount_minor = ?, currency = ?, fx_rate_basis_points = ?,
            payment_method = ?, payment_status = ?, note = ?
        WHERE id = ? AND household_id = ?
      `)
      .bind(
        nextGroupId,
        batch.batchId ?? null,
        fromPersonId,
        toPersonId,
        input.date,
        input.amountMinor,
        currency,
        input.fxRateBasisPoints ?? null,
        input.paymentMethod ?? "cash",
        input.paymentStatus ?? "recorded",
        input.note ?? null,
        input.settlementId,
        DEFAULT_HOUSEHOLD_ID
      ),
    ...(closeBatchStatement ? [closeBatchStatement] : [])
  ]);

  return { settlementId: input.settlementId };
}

export async function updateSplitSettlementNoteRecord(
  db: D1Database,
  input: {
    settlementId: string;
    note?: string;
  }
) {
  await assertNotSplitCorrection(db, input.settlementId, SPLIT_CORRECTION_EDIT_REFUSAL);
  const existing = await db
    .prepare("SELECT id FROM split_settlements WHERE id = ? AND household_id = ?")
    .bind(input.settlementId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string }>();
  if (!existing) {
    throw new Error("Split settlement not found.");
  }

  await db
    .prepare("UPDATE split_settlements SET note = ? WHERE id = ? AND household_id = ?")
    .bind(input.note ?? null, input.settlementId, DEFAULT_HOUSEHOLD_ID)
    .run();

  return { settlementId: input.settlementId, updated: true };
}

export async function deleteSplitExpenseRecord(
  db: D1Database,
  input: { splitExpenseId: string }
) {
  const existing = await db
    .prepare(`SELECT split_expenses.id, split_expenses.split_group_id, split_groups.group_name,
        split_expenses.description, split_expenses.total_amount_minor, split_expenses.currency,
        split_expenses.deleted_at
      FROM split_expenses LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
      WHERE split_expenses.id = ? AND split_expenses.household_id = ?`)
    .bind(input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null; deleted_at: string | null }>();
  if (!existing) {
    throw new Error("Split expense not found.");
  }
  if (existing.deleted_at) throw new Error("This split is already in activity history.");
  await assertSplitSettlementUnchanged(db, { recordKind: "expense", recordId: existing.id, next: () => "deleted" });

  // The archived split keeps its ledger link so a restore can bring it back,
  // but it stops counting as the entry's split, so the entry's month totals
  // go back to the full ledger amount.
  const months = await linkedEntryMonths(db, input.splitExpenseId);
  // A second delete that passed the check before the first committed
  // archives nothing, so it records no history either.
  await runGuardedBatch(db, archiveStatePrecondition(db, "split_expenses", existing.id, false, "This split is already in activity history."), [
    db
      .prepare("UPDATE split_expenses SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ? AND deleted_at IS NULL")
      .bind(input.splitExpenseId, DEFAULT_HOUSEHOLD_ID),
    buildSplitHistoryStatement(db, { recordKind: "expense", recordId: existing.id, action: "deleted", groupId: existing.split_group_id, groupName: existing.group_name, description: existing.description, amountMinor: existing.total_amount_minor, currency: existing.currency }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return { splitExpenseId: input.splitExpenseId, deleted: true };
}

// The statements that archive the split an entry is on, for the entry
// delete's own batch (Ask's Undo of a saved shared entry): the same archive
// and history row as deleteSplitExpenseRecord, so the split goes with its
// entry and no one is left owing for something that no longer exists. Reads
// and checks first (a split a settle-up checkpoint holds is refused); no
// active split, no statements.
export async function buildLinkedSplitArchiveStatements(db: D1Database, entryId: string): Promise<D1PreparedStatement[]> {
  const split = await db
    .prepare(`SELECT split_expenses.id, split_expenses.split_group_id, split_groups.group_name,
        split_expenses.description, split_expenses.total_amount_minor, split_expenses.currency
      FROM split_expenses LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
      WHERE split_expenses.household_id = ? AND split_expenses.linked_transaction_id = ? AND split_expenses.deleted_at IS NULL
      ORDER BY split_expenses.rowid`)
    .bind(DEFAULT_HOUSEHOLD_ID, entryId)
    .first<{ id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null }>();
  if (!split) {
    return [];
  }
  await assertSplitSettlementUnchanged(db, { recordKind: "expense", recordId: split.id, next: () => "deleted" });
  return [
    db
      .prepare("UPDATE split_expenses SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ? AND deleted_at IS NULL")
      .bind(split.id, DEFAULT_HOUSEHOLD_ID),
    buildSplitHistoryStatement(db, { recordKind: "expense", recordId: split.id, action: "deleted", groupId: split.split_group_id, groupName: split.group_name, description: split.description, amountMinor: split.total_amount_minor, currency: split.currency })
  ];
}

// The statements that archive one Splits expense (to Splits activity
// history), for another command's batch: the same archive and history row as
// deleteSplitExpenseRecord. Checks first (a split a settle-up holds is
// refused); one already archived gives no statements.
export async function buildSplitExpenseArchiveStatements(db: D1Database, splitExpenseId: string): Promise<D1PreparedStatement[]> {
  const split = await db
    .prepare(`SELECT split_expenses.id, split_expenses.split_group_id, split_groups.group_name,
        split_expenses.description, split_expenses.total_amount_minor, split_expenses.currency
      FROM split_expenses LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
      WHERE split_expenses.household_id = ? AND split_expenses.id = ? AND split_expenses.deleted_at IS NULL`)
    .bind(DEFAULT_HOUSEHOLD_ID, splitExpenseId)
    .first<{ id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null }>();
  if (!split) {
    return [];
  }
  await assertSplitSettlementUnchanged(db, { recordKind: "expense", recordId: split.id, next: () => "deleted" });
  return [
    db
      .prepare("UPDATE split_expenses SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ? AND deleted_at IS NULL")
      .bind(split.id, DEFAULT_HOUSEHOLD_ID),
    buildSplitHistoryStatement(db, { recordKind: "expense", recordId: split.id, action: "deleted", groupId: split.split_group_id, groupName: split.group_name, description: split.description, amountMinor: split.total_amount_minor, currency: split.currency })
  ];
}

// The event month of the ledger entry a split expense is linked to: the only
// month whose totals read that split's shares.
async function linkedEntryMonths(db: D1Database, splitExpenseId: string) {
  const entry = await db
    .prepare(`
      SELECT transactions.transaction_date
      FROM split_expenses
      INNER JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
      WHERE split_expenses.id = ? AND split_expenses.household_id = ?
    `)
    .bind(splitExpenseId, DEFAULT_HOUSEHOLD_ID)
    .first<{ transaction_date: string }>();
  return entry ? [entry.transaction_date.slice(0, 7)] : [];
}

export async function deleteSplitSettlementRecord(
  db: D1Database,
  input: { settlementId: string }
) {
  await assertNotSplitCorrection(db, input.settlementId, SPLIT_CORRECTION_DELETE_REFUSAL);
  const existing = await db
    .prepare(`SELECT split_settlements.id, split_settlements.split_group_id, split_groups.group_name,
        split_settlements.amount_minor, split_settlements.currency, split_settlements.deleted_at,
        'Settlement' AS description
      FROM split_settlements LEFT JOIN split_groups ON split_groups.id = split_settlements.split_group_id
      WHERE split_settlements.id = ? AND split_settlements.household_id = ?`)
    .bind(input.settlementId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string; split_group_id: string | null; group_name: string | null; amount_minor: number; currency: string | null; deleted_at: string | null; description: string }>();
  if (!existing) {
    throw new Error("Split settlement not found.");
  }
  if (existing.deleted_at) throw new Error("This settlement is already in activity history.");
  await assertSplitSettlementUnchanged(db, { recordKind: "settlement", recordId: existing.id, next: () => "deleted" });

  await runGuardedBatch(db, archiveStatePrecondition(db, "split_settlements", existing.id, false, "This settlement is already in activity history."), [
    db
      .prepare("UPDATE split_settlements SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ? AND deleted_at IS NULL")
      .bind(input.settlementId, DEFAULT_HOUSEHOLD_ID),
    buildSplitHistoryStatement(db, { recordKind: "settlement", recordId: existing.id, action: "deleted", groupId: existing.split_group_id, groupName: existing.group_name, description: existing.description, amountMinor: existing.amount_minor, currency: existing.currency })
  ]);

  return { settlementId: input.settlementId, deleted: true };
}

// Undo settle-up: reopens a group batch that a settle-up closed, so its
// activity, the settle-up included, counts in the group balance again and
// can be corrected (the settlement lock releases it). The settle-up is kept,
// since it records a real payment that may be bank linked, and gets a history
// event. A group keeps one open batch: when a newer batch is already open the
// reopened activity (archived records too, so a restore lands there) joins
// it, and the next settle-up closes all of it together.
export async function reopenSplitBatchRecord(db: D1Database, input: { batchId: string }) {
  const batch = await db
    .prepare("SELECT id, split_group_id, closed_on FROM split_batches WHERE id = ? AND household_id = ?")
    .bind(input.batchId, DEFAULT_HOUSEHOLD_ID)
    .first<{ id: string; split_group_id: string | null; closed_on: string | null }>();
  if (!batch) throw new Error("Settled batch not found.");
  if (!batch.closed_on) throw new Error("This batch is not settled, so there is no settle-up to undo.");
  // A batch whose activity was moved into the open batch by an earlier undo
  // stays closed and empty.
  const records = await db
    .prepare("SELECT (SELECT COUNT(*) FROM split_expenses WHERE split_batch_id = ?1) + (SELECT COUNT(*) FROM split_settlements WHERE split_batch_id = ?1) AS count")
    .bind(batch.id)
    .first<{ count: number }>();
  if (!records?.count) throw new Error("This settle-up was already undone.");

  const [openBatchId, settlements] = await Promise.all([
    findActiveSplitBatchId(db, batch.split_group_id),
    db
      .prepare(`
        SELECT split_settlements.id, split_settlements.amount_minor, split_settlements.currency, split_groups.group_name
        FROM split_settlements
        LEFT JOIN split_groups ON split_groups.id = split_settlements.split_group_id
        WHERE split_settlements.split_batch_id = ? AND split_settlements.household_id = ? AND split_settlements.deleted_at IS NULL
        ORDER BY split_settlements.settlement_date, split_settlements.id
      `)
      .bind(batch.id, DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; amount_minor: number; currency: string | null; group_name: string | null }>()
  ]);
  const reopen = openBatchId
    ? [
        db.prepare("UPDATE split_expenses SET split_batch_id = ? WHERE split_batch_id = ? AND household_id = ?").bind(openBatchId, batch.id, DEFAULT_HOUSEHOLD_ID),
        db.prepare("UPDATE split_settlements SET split_batch_id = ? WHERE split_batch_id = ? AND household_id = ?").bind(openBatchId, batch.id, DEFAULT_HOUSEHOLD_ID)
      ]
    : [await buildReopenSplitBatchStatement(db, { batchId: batch.id, groupId: batch.split_group_id })];

  await db.batch([
    ...reopen,
    ...settlements.results.map((settlement) => buildSplitHistoryStatement(db, {
      recordKind: "settlement",
      recordId: settlement.id,
      action: "updated",
      groupId: batch.split_group_id,
      groupName: settlement.group_name,
      description: "Settlement",
      amountMinor: settlement.amount_minor,
      currency: settlement.currency,
      detail: "Settle-up undone; its activity is open again."
    }))
  ]);

  return { batchId: input.batchId, reopened: true };
}

type SplitHistoryInput = { recordKind: "expense" | "settlement"; recordId: string; action: "created" | "updated" | "deleted" | "restored"; groupId?: string | null; groupName?: string | null; description: string; amountMinor: number; currency?: string | null; detail?: string };

function buildSplitHistoryStatement(db: D1Database, input: SplitHistoryInput) {
  return db.prepare(`INSERT INTO split_activity_history
    (id, household_id, record_kind, record_id, action, group_id, group_name, description, amount_minor, currency, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(newSplitRecordId("split-history"), DEFAULT_HOUSEHOLD_ID, input.recordKind, input.recordId, input.action, input.groupId ?? null, input.groupName ?? null, input.description, input.amountMinor, normalizeSplitCurrency(input.currency), input.detail ?? null);
}

async function recordSplitHistory(db: D1Database, input: SplitHistoryInput) {
  await buildSplitHistoryStatement(db, input).run();
}

export async function loadSplitActivityHistory(db: D1Database): Promise<SplitActivityHistoryDto[]> {
  const rowsRead = db.prepare(`SELECT id, record_kind, record_id, action, group_id, group_name,
      description, amount_minor, currency, occurred_at, detail
    FROM split_activity_history WHERE household_id = ? ORDER BY occurred_at DESC, id DESC LIMIT 200`)
    .bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; record_kind: "expense" | "settlement"; record_id: string; action: SplitActivityHistoryDto["action"]; group_id: string | null; group_name: string | null; description: string; amount_minor: number; currency: string | null; occurred_at: string; detail: string | null }>();
  const liveRead = db.prepare(`SELECT id FROM split_expenses WHERE household_id = ? AND deleted_at IS NULL UNION ALL SELECT id FROM split_settlements WHERE household_id = ? AND deleted_at IS NULL`).bind(DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID).all<{ id: string }>();
  // The history and the live records are read together.
  const [rows, live] = await Promise.all([rowsRead, liveRead]);
  const liveIds = new Set(live.results.map((row) => row.id));
  return rows.results.map((row) => ({ id: row.id, recordKind: row.record_kind, recordId: row.record_id, action: row.action, groupId: row.group_id ?? undefined, groupName: row.group_name ?? undefined, description: row.description, amountMinor: row.amount_minor, currency: normalizeSplitCurrency(row.currency), occurredAt: row.occurred_at, detail: row.detail ?? undefined, canRestore: row.action === "deleted" && !liveIds.has(row.record_id) && !row.detail?.startsWith("correction") }));
}

export async function restoreSplitRecord(db: D1Database, input: { recordKind: "expense" | "settlement"; recordId: string }) {
  if (input.recordKind === "settlement") {
    await assertNotSplitCorrection(db, input.recordId, SPLIT_CORRECTION_RESTORE_REFUSAL);
  }
  const table = input.recordKind === "expense" ? "split_expenses" : "split_settlements";
  // A settle-up has no description column; its history events read "Settlement".
  const existing = await db.prepare(`SELECT id, split_group_id, ${input.recordKind === "expense" ? "description" : "'Settlement' AS description"}, ${input.recordKind === "expense" ? "total_amount_minor" : "amount_minor"} AS amount_minor, ${input.recordKind === "expense" ? "expense_date" : "settlement_date"} AS activity_date, currency, deleted_at, linked_transaction_id FROM ${table} WHERE id = ? AND household_id = ?`).bind(input.recordId, DEFAULT_HOUSEHOLD_ID).first<{ id: string; split_group_id: string | null; description: string; amount_minor: number; activity_date: string; currency: string | null; deleted_at: string | null; linked_transaction_id: string | null }>();
  if (!existing) throw new Error("Split record not found.");
  if (!existing.deleted_at) throw new Error("This split is already active.");
  if (existing.linked_transaction_id) {
    await assertLedgerRowFreeForRestore(db, { recordId: input.recordId, transactionId: existing.linked_transaction_id });
  }
  const group = existing.split_group_id ? await db.prepare("SELECT group_name FROM split_groups WHERE id = ?").bind(existing.split_group_id).first<{ group_name: string }>() : null;
  // A record archived before its batch was settled was not paid by that
  // settle-up, so it comes back as open activity in the group's open batch
  // instead of hiding in the settled one.
  const settledBatch = await db
    .prepare(`SELECT split_batches.id FROM ${table} INNER JOIN split_batches ON split_batches.id = ${table}.split_batch_id WHERE ${table}.id = ? AND split_batches.closed_on IS NOT NULL`)
    .bind(input.recordId)
    .first<{ id: string }>();
  const openBatch = settledBatch
    ? await planActiveSplitBatch(db, { groupId: existing.split_group_id, date: existing.activity_date })
    : null;
  // A restored expense counts as its entry's split again.
  const months = input.recordKind === "expense" ? await linkedEntryMonths(db, input.recordId) : [];
  const linkedTransactionId = existing.linked_transaction_id;
  const holder = linkedTransactionId
    ? () => findActiveLedgerRowHolder(db, linkedTransactionId, input.recordId)
    : async () => null;
  await runLinkingBatch(db, RESTORE_LEDGER_ROW_TAKEN, holder, [
    ...(openBatch?.statements ?? []),
    openBatch
      ? db.prepare(`UPDATE ${table} SET deleted_at = NULL, split_batch_id = ? WHERE id = ? AND household_id = ? AND deleted_at IS NOT NULL`).bind(openBatch.batchId, input.recordId, DEFAULT_HOUSEHOLD_ID)
      : db.prepare(`UPDATE ${table} SET deleted_at = NULL WHERE id = ? AND household_id = ? AND deleted_at IS NOT NULL`).bind(input.recordId, DEFAULT_HOUSEHOLD_ID),
    buildSplitHistoryStatement(db, { recordKind: input.recordKind, recordId: existing.id, action: "restored", groupId: existing.split_group_id, groupName: group?.group_name, description: existing.description, amountMinor: existing.amount_minor, currency: existing.currency }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  // A second restore of the same record that passed the check before the
  // first committed restores nothing, so it records no history either.
  ], archiveStatePrecondition(db, table, input.recordId, true, "This split is already active."));
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { recordId: input.recordId, restored: true };
}

// An archived split record keeps its ledger link but no longer holds that
// ledger row, which another split record may since have taken. Restoring
// would give the row two active split records, so it is refused.
async function assertLedgerRowFreeForRestore(db: D1Database, input: { recordId: string; transactionId: string }) {
  if (await findActiveLedgerRowHolder(db, input.transactionId, input.recordId)) {
    throw new Error(RESTORE_LEDGER_ROW_TAKEN);
  }
}

const SPLIT_SHARE_OUT_OF_RANGE = "A split share must be between 0% and 100% of the amount.";
const ENTRY_ALREADY_LINKED = "This entry is already linked to a split expense.";
const LEDGER_ROW_ALREADY_LINKED = "This ledger row is already linked to another split record.";
const RESTORE_LEDGER_ROW_TAKEN = "Its entry is now linked to another split. Delete that split first to restore this one.";

async function findActiveLinkedSplitExpenseId(db: D1Database, transactionId: string) {
  const split = await db
    .prepare("SELECT id FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ? AND deleted_at IS NULL")
    .bind(DEFAULT_HOUSEHOLD_ID, transactionId)
    .first<{ id: string }>();
  return split?.id ?? null;
}

// The active split record (or settlement checkpoint match) that holds a
// ledger row, other than `exceptRecordId`.
async function findActiveLedgerRowHolder(db: D1Database, transactionId: string, exceptRecordId = "") {
  const holder = await db
    .prepare(`
      SELECT id FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ? AND deleted_at IS NULL AND id <> ?
      UNION ALL SELECT id FROM split_settlements WHERE household_id = ? AND linked_transaction_id = ? AND deleted_at IS NULL AND id <> ?
      UNION ALL SELECT checkpoint_id AS id FROM split_settlement_checkpoint_matches WHERE transaction_id = ?
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, transactionId, exceptRecordId, DEFAULT_HOUSEHOLD_ID, transactionId, exceptRecordId, transactionId)
    .first<{ id: string }>();
  return holder?.id ?? null;
}

// Whether a failed write lost the race for a ledger row to another split
// record: the one-active-split index (schema.sql) rejected its batch.
export function isActiveSplitLinkConflict(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed: split_(expenses|settlements)\.linked_transaction_id/.test(message);
}

// A check a command made before its batch, which another request can make
// stale by committing in between (two restores of one record, a split
// matched to two entries at once). `guard` runs first in the batch and fails
// it as a whole when the checked state no longer holds, so the later
// request changes nothing (no second history event, month marker or batch);
// `stillHolds` re-reads that state after a failure, and `message` is what
// the check itself says.
type BatchPrecondition = {
  guard: D1PreparedStatement;
  stillHolds: () => Promise<boolean>;
  message: string;
};

// A batch guard statement that fails when `staleSql` (a SELECT of an `id`
// column) finds a row. SQLite can raise an error only inside a trigger, so
// the guard parses each found id as JSON text that is never valid
// ('{' || id): one row fails the statement, and D1 rolls the batch back.
function buildBatchGuard(db: D1Database, staleSql: string, ...params: unknown[]) {
  return db.prepare(`SELECT json('{' || id) AS stale FROM (${staleSql})`).bind(...params);
}

// Runs a command's batch behind its precondition guard; a failure after
// which the precondition no longer holds gets the check's own message.
// (runLinkingBatch below does the same for batches that link a ledger row.)
async function runGuardedBatch(db: D1Database, precondition: BatchPrecondition, statements: D1PreparedStatement[]) {
  try {
    return await db.batch([precondition.guard, ...statements]);
  } catch (error) {
    if (!(await precondition.stillHolds())) {
      throw new Error(precondition.message);
    }
    throw error;
  }
}

// Runs a batch that links a split record to a ledger row. The checks before
// it cannot see a write that commits in between, so when the batch fails
// and another split record now holds the row (the index turned the second
// write away as a whole), the person gets the same "already linked" message
// as the check gives. A precondition on the record itself (still archived,
// still unlinked) is guarded first.
async function runLinkingBatch(
  db: D1Database,
  alreadyLinkedMessage: string,
  findHolder: () => Promise<string | null>,
  statements: D1PreparedStatement[],
  precondition?: BatchPrecondition
) {
  try {
    return await db.batch(precondition ? [precondition.guard, ...statements] : statements);
  } catch (error) {
    if (precondition && !(await precondition.stillHolds())) {
      throw new Error(precondition.message);
    }
    if (isActiveSplitLinkConflict(error) || await findHolder()) {
      throw new Error(alreadyLinkedMessage);
    }
    throw error;
  }
}

// The precondition of a match: the split record is still unlinked.
function unlinkedRecordPrecondition(db: D1Database, table: "split_expenses" | "split_settlements", recordId: string, message: string): BatchPrecondition {
  return {
    guard: buildBatchGuard(db, `SELECT id FROM ${table} WHERE id = ? AND household_id = ? AND linked_transaction_id IS NOT NULL`, recordId, DEFAULT_HOUSEHOLD_ID),
    stillHolds: async () => Boolean(await db
      .prepare(`SELECT id FROM ${table} WHERE id = ? AND household_id = ? AND linked_transaction_id IS NULL`)
      .bind(recordId, DEFAULT_HOUSEHOLD_ID)
      .first()),
    message
  };
}

// The precondition of a delete (`archived: false`) or restore (`archived:
// true`): the record is still in the state the check saw.
function archiveStatePrecondition(db: D1Database, table: "split_expenses" | "split_settlements", recordId: string, archived: boolean, message: string): BatchPrecondition {
  return {
    guard: buildBatchGuard(db, `SELECT id FROM ${table} WHERE id = ? AND household_id = ? AND deleted_at IS ${archived ? "NULL" : "NOT NULL"}`, recordId, DEFAULT_HOUSEHOLD_ID),
    stillHolds: async () => Boolean(await db
      .prepare(`SELECT id FROM ${table} WHERE id = ? AND household_id = ? AND deleted_at IS ${archived ? "NOT NULL" : "NULL"}`)
      .bind(recordId, DEFAULT_HOUSEHOLD_ID)
      .first()),
    message
  };
}

export async function linkSplitExpenseMatch(
  db: D1Database,
  input: { splitExpenseId: string; transactionId: string }
) {
  const [expense, transaction, alreadyUsed] = await Promise.all([
    db.prepare("SELECT total_amount_minor, currency, payment_method, payment_status FROM split_expenses WHERE id = ? AND household_id = ? AND linked_transaction_id IS NULL")
      .bind(input.splitExpenseId, DEFAULT_HOUSEHOLD_ID)
      .first<{ total_amount_minor: number; currency: string; payment_method: SplitExpenseDto["paymentMethod"]; payment_status: SplitExpenseDto["paymentStatus"] }>(),
    db.prepare(`SELECT transactions.amount_minor, transactions.currency, transactions.entry_type, transactions.transaction_date
      FROM transactions INNER JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.id = ? AND transactions.household_id = ? AND imports.status = 'completed'`)
      .bind(input.transactionId, DEFAULT_HOUSEHOLD_ID)
      .first<{ amount_minor: number; currency: string; entry_type: string; transaction_date: string }>(),
    db.prepare(`SELECT id FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL
      UNION ALL SELECT id FROM split_settlements WHERE linked_transaction_id = ? AND deleted_at IS NULL
      UNION ALL SELECT checkpoint_id AS id FROM split_settlement_checkpoint_matches WHERE transaction_id = ?
      LIMIT 1`).bind(input.transactionId, input.transactionId, input.transactionId).first<{ id: string }>()
  ]);
  if (!expense) throw new Error("This split expense is unavailable or already linked.");
  if (!transaction || transaction.entry_type !== "expense") throw new Error("Split expense matches require an imported expense.");
  if (alreadyUsed) throw new Error(LEDGER_ROW_ALREADY_LINKED);
  const splitCurrency = normalizeSplitCurrency(expense.currency);
  const transactionCurrency = normalizeSplitCurrency(transaction.currency);
  if (splitCurrency !== transactionCurrency && (!["card", "bank"].includes(expense.payment_method) || expense.payment_status !== "awaiting_statement")) {
    throw new Error("Cross-currency matching requires a card or bank expense awaiting its statement.");
  }
  const homeAmountMinor = Math.abs(transaction.amount_minor);
  const fxRateBasisPoints = splitCurrency === transactionCurrency
    ? 10000
    : calculateFxRateBasisPoints(Math.abs(expense.total_amount_minor), homeAmountMinor);
  // The entry now counts by its split shares, so its month totals change.
  const months = [transaction.transaction_date.slice(0, 7)];
  // A match of the same split to another entry that committed after the
  // check above refuses this one as a whole: no link, no month marker.
  await runLinkingBatch(db, LEDGER_ROW_ALREADY_LINKED, () => findActiveLedgerRowHolder(db, input.transactionId), [
    db
      .prepare("UPDATE split_expenses SET linked_transaction_id = ?, home_amount_minor = ?, fx_rate_basis_points = ?, payment_status = 'certified' WHERE id = ? AND household_id = ? AND linked_transaction_id IS NULL")
      .bind(input.transactionId, homeAmountMinor, fxRateBasisPoints, input.splitExpenseId, DEFAULT_HOUSEHOLD_ID),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ], unlinkedRecordPrecondition(db, "split_expenses", input.splitExpenseId, "This split expense is unavailable or already linked."));
  await refreshMonthlySnapshotsAfterWrite(db, months);

  const primaryShare = await db
    .prepare(`
      SELECT ratio_basis_points
      FROM split_expense_shares
      WHERE split_expense_id = ?
      ORDER BY created_at
      LIMIT 1
    `)
    .bind(input.splitExpenseId)
    .first<{ ratio_basis_points: number }>();

  await syncLinkedTransactionToSplitExpense(db, {
    transactionId: input.transactionId,
    splitBasisPoints: primaryShare?.ratio_basis_points ?? 5000
  });

  return { ok: true };
}

export async function linkSplitSettlementMatch(
  db: D1Database,
  input: { settlementId: string; transactionId: string }
) {
  await assertNotSplitCorrection(db, input.settlementId, SPLIT_CORRECTION_EDIT_REFUSAL);
  const [settlement, transaction, alreadyUsed] = await Promise.all([
    db.prepare("SELECT amount_minor, currency, payment_method, payment_status FROM split_settlements WHERE id = ? AND household_id = ? AND linked_transaction_id IS NULL")
      .bind(input.settlementId, DEFAULT_HOUSEHOLD_ID)
      .first<{ amount_minor: number; currency: string; payment_method: SplitSettlementDto["paymentMethod"]; payment_status: SplitSettlementDto["paymentStatus"] }>(),
    db.prepare(`SELECT transactions.amount_minor, transactions.currency, transactions.entry_type
      FROM transactions INNER JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.id = ? AND transactions.household_id = ? AND imports.status = 'completed'`)
      .bind(input.transactionId, DEFAULT_HOUSEHOLD_ID)
      .first<{ amount_minor: number; currency: string; entry_type: string }>(),
    db.prepare(`SELECT id FROM split_expenses WHERE linked_transaction_id = ? AND deleted_at IS NULL
      UNION ALL SELECT id FROM split_settlements WHERE linked_transaction_id = ? AND deleted_at IS NULL
      UNION ALL SELECT checkpoint_id AS id FROM split_settlement_checkpoint_matches WHERE transaction_id = ?
      LIMIT 1`).bind(input.transactionId, input.transactionId, input.transactionId).first<{ id: string }>()
  ]);
  if (!settlement) throw new Error("This settle-up is unavailable or already linked.");
  if (!transaction || transaction.entry_type !== "transfer") throw new Error("Settle-up matches require an imported transfer.");
  if (alreadyUsed) throw new Error(LEDGER_ROW_ALREADY_LINKED);
  const purposeRefusal = await transferPurposeSettleUpRefusal(db, input.transactionId);
  if (purposeRefusal) throw new Error(purposeRefusal);
  const splitCurrency = normalizeSplitCurrency(settlement.currency);
  const transactionCurrency = normalizeSplitCurrency(transaction.currency);
  if (splitCurrency !== transactionCurrency && (settlement.payment_method !== "bank" || settlement.payment_status !== "awaiting_statement")) {
    throw new Error("Cross-currency matching requires a bank settle-up awaiting its statement.");
  }
  const fxRateBasisPoints = splitCurrency === transactionCurrency
    ? 10000
    : calculateFxRateBasisPoints(Math.abs(settlement.amount_minor), Math.abs(transaction.amount_minor));
  await runLinkingBatch(db, LEDGER_ROW_ALREADY_LINKED, () => findActiveLedgerRowHolder(db, input.transactionId), [
    db
      .prepare("UPDATE split_settlements SET linked_transaction_id = ?, fx_rate_basis_points = ?, payment_status = 'certified' WHERE id = ? AND household_id = ? AND linked_transaction_id IS NULL")
      .bind(input.transactionId, fxRateBasisPoints, input.settlementId, DEFAULT_HOUSEHOLD_ID)
  ], unlinkedRecordPrecondition(db, "split_settlements", input.settlementId, "This settle-up is unavailable or already linked."));

  return { ok: true };
}

interface LinkableEntryRow {
  id: string;
  transaction_date: string;
  description: string;
  amount_minor: number;
  currency: string;
  note: string | null;
  category_id: string | null;
  account_kind: "bank" | "credit_card" | "loan" | "cash" | "investment";
}

// The two inserts that put a ledger entry on Splits: the split expense and
// its two shares. One place for them, so adding one entry and adding many
// (addEntriesToSplitsRecord) write the same rows.
function buildSplitExpenseFromEntryStatements(
  db: D1Database,
  input: {
    id: string;
    entry: LinkableEntryRow;
    payerPersonId: string;
    splitGroupId: string | null;
    batchId: string;
    currency: string;
    sharePeople: Array<{ id: string }>;
    splitBasisPoints: number;
    splitAmountMinor?: number;
  }
) {
  const { entry } = input;
  const { firstBasisPoints, secondBasisPoints, firstAmount, secondAmount } = buildSplitShareAmounts(entry.amount_minor, input.splitBasisPoints, input.splitAmountMinor);
  const shares = [
    { personId: input.sharePeople[0].id, ratioBasisPoints: firstBasisPoints, amountMinor: firstAmount },
    { personId: input.sharePeople[1].id, ratioBasisPoints: secondBasisPoints, amountMinor: secondAmount }
  ];
  return [
    db
      .prepare(`
        INSERT INTO split_expenses (
          id, household_id, split_group_id, split_batch_id, payer_person_id, expense_date,
          description, category_id, total_amount_minor, currency, home_amount_minor,
          payment_method, payment_status, note, linked_transaction_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        input.id,
        DEFAULT_HOUSEHOLD_ID,
        input.splitGroupId,
        input.batchId,
        input.payerPersonId,
        entry.transaction_date,
        entry.description,
        entry.category_id,
        entry.amount_minor,
        input.currency,
        Math.abs(entry.amount_minor),
        paymentMethodForLinkedAccount(entry.account_kind, "other"),
        "certified",
        entry.note,
        entry.id
      ),
    ...shares.map((split) => db
      .prepare(`
        INSERT INTO split_expense_shares (
          id, split_expense_id, person_id, ratio_basis_points, amount_minor
        ) VALUES (?, ?, ?, ?, ?)
      `)
      .bind(`${input.id}-${split.personId}`, input.id, split.personId, split.ratioBasisPoints, split.amountMinor))
  ];
}

export async function createSplitExpenseFromEntryRecord(
  db: D1Database,
  // splitBasisPoints / splitAmountMinor: the household's first person's
  // share (as splitBasisPoints means everywhere), from Ask's "add to splits,
  // all Joyce" (0). Absent: an even split, as the Entries action has always
  // done. splitAmountMinor wins when both are sent.
  // payerPersonId: who paid, as the Ask card showed it (one of the two on
  // Splits). Absent: the wallet's one owner, else the entry's owner
  // (split-payer.ts, Ask audit B28).
  input: { entryId: string; splitGroupId?: string | null; splitBasisPoints?: number; splitAmountMinor?: number; payerPersonId?: string }
) {
  if (input.splitBasisPoints !== undefined && !(Number.isInteger(input.splitBasisPoints) && input.splitBasisPoints >= 0 && input.splitBasisPoints <= 10_000)) {
    throw new Error(SPLIT_SHARE_OUT_OF_RANGE);
  }
  if (input.splitAmountMinor !== undefined && !(Number.isInteger(input.splitAmountMinor) && input.splitAmountMinor >= 0)) {
    throw new Error(SPLIT_SHARE_OUT_OF_RANGE);
  }
  const entry = await db
    .prepare(`
      SELECT
        transactions.id,
        transactions.transaction_date,
        transactions.description,
        transactions.amount_minor,
        transactions.currency,
        transactions.owner_person_id,
        transactions.note,
        transactions.category_id,
        transactions.entry_type,
        accounts.owner_person_id AS account_owner_person_id,
        accounts.is_joint AS account_is_joint,
        accounts.account_kind
      FROM transactions
      INNER JOIN accounts ON accounts.id = transactions.account_id
      WHERE transactions.household_id = ?
        AND transactions.id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .first<{
      id: string;
      transaction_date: string;
      description: string;
      amount_minor: number;
      currency: string;
      owner_person_id: string | null;
      note: string | null;
      category_id: string | null;
      entry_type: "expense" | "income" | "transfer";
      account_owner_person_id: string | null;
      account_is_joint: number | null;
      account_kind: "bank" | "credit_card" | "loan" | "cash" | "investment";
    }>();

  if (!entry) {
    throw new Error("Entry not found.");
  }

  if (entry.entry_type !== "expense") {
    throw new Error("Only expense entries can be added to splits.");
  }

  // An archived split keeps its link for a restore but no longer holds the
  // entry, so the entry can be added to a new split.
  if (await findActiveLinkedSplitExpenseId(db, input.entryId)) {
    throw new Error(ENTRY_ALREADY_LINKED);
  }

  const sharePeople = await loadSplitSharePeople(db);
  if (input.payerPersonId !== undefined && !sharePeople.some((person) => person.id === input.payerPersonId)) {
    throw new Error("Who paid must be one of the two people on Splits.");
  }
  const payerPersonId = input.payerPersonId ?? splitPayerForEntry({
    entryOwnerPersonId: entry.owner_person_id,
    walletOwnerPersonId: entry.account_owner_person_id,
    walletIsJoint: Boolean(entry.account_is_joint)
  }).payerPersonId;
  if (!payerPersonId) {
    throw new Error("This entry does not have a clear payer. Assign an owner first.");
  }

  const id = newSplitRecordId("split-expense");
  const currency = await assertSplitGroupCurrency(db, input.splitGroupId, entry.currency);
  const batch = await resolveActiveSplitBatch(db, {
    groupId: input.splitGroupId || null,
    date: entry.transaction_date
  });
  if (input.splitAmountMinor !== undefined && input.splitAmountMinor > Math.abs(entry.amount_minor)) {
    throw new Error(SPLIT_SHARE_OUT_OF_RANGE);
  }
  // The entry now counts by its split shares, so its month totals change.
  const months = [entry.transaction_date.slice(0, 7)];

  await runLinkingBatch(db, ENTRY_ALREADY_LINKED, () => findActiveLinkedSplitExpenseId(db, input.entryId), [
    ...batch.statements,
    ...buildSplitExpenseFromEntryStatements(db, {
      id,
      entry,
      payerPersonId,
      splitGroupId: input.splitGroupId || null,
      batchId: batch.id,
      currency,
      sharePeople,
      splitBasisPoints: input.splitBasisPoints ?? 5000,
      splitAmountMinor: input.splitAmountMinor
    }),
    // Its history line commits with it (Ask audit B27).
    buildAuditEventStatement(db, {
      entityType: "split_expense",
      entityId: id,
      action: "split_expense_added_from_entry",
      detail: "Added an entry to Splits."
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return {
    splitExpenseId: id,
    splitExpenseDate: entry.transaction_date,
    splitExpenseMonth: entry.transaction_date.slice(0, 7),
    splitGroupId: input.splitGroupId || "split-group-none"
  };
}

// ---- Split refunds: a refund of a shared purchase -------------------------

// Puts a refund on Splits as a credit against the purchase it refunds
// (DOMAIN.md "Split Refund", split-refund.ts). The refund is an entry of
// money in; its split row copies the purchase's payer, group, category and
// proportion, with a negative total and negative shares, so every balance and
// settle-up that adds shares up gives each person back their part. It goes in
// the group's open batch: a closed settle-up (or a simplified settlement) is
// never reopened or changed, the refund is simply counted from now on.
// All checks first (the entry is money in, on no split; the purchase is an
// active shared purchase in the same currency; the refund is no larger than
// what is left of it), then the split row, its shares, the audit event and
// the month refresh markers commit in ONE batch. Undo is Remove from Splits
// (removeSplitExpensesRecord), as for any added entry.
export async function addRefundToSplitsRecord(db: D1Database, input: { entryId: string; splitExpenseId: string }) {
  const entryId = String(input.entryId ?? "");
  const purchaseId = String(input.splitExpenseId ?? "");
  if (!entryId || !purchaseId) throw new Error("Choose the refund and the purchase it refunds.");

  const [entry, purchase, shares, refunded, holder, sharePeople] = await Promise.all([
    db
      .prepare(`
        SELECT transactions.id, transactions.transaction_date, transactions.description, transactions.amount_minor,
          transactions.currency, transactions.note, transactions.entry_type, accounts.account_kind
        FROM transactions
        INNER JOIN accounts ON accounts.id = transactions.account_id
        WHERE transactions.household_id = ? AND transactions.id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, entryId)
      .first<{ id: string; transaction_date: string; description: string; amount_minor: number; currency: string; note: string | null; entry_type: string; account_kind: LinkableEntryRow["account_kind"] }>(),
    db
      .prepare(`
        SELECT id, split_group_id, payer_person_id, expense_date, description, category_id, total_amount_minor, currency, refunds_split_expense_id, deleted_at
        FROM split_expenses
        WHERE id = ? AND household_id = ?
      `)
      .bind(purchaseId, DEFAULT_HOUSEHOLD_ID)
      .first<{ id: string; split_group_id: string | null; payer_person_id: string; expense_date: string; description: string; category_id: string | null; total_amount_minor: number; currency: string; refunds_split_expense_id: string | null; deleted_at: string | null }>(),
    db
      .prepare(`
        SELECT split_expense_shares.person_id, split_expense_shares.ratio_basis_points, split_expense_shares.amount_minor
        FROM split_expense_shares
        INNER JOIN people ON people.id = split_expense_shares.person_id
        WHERE split_expense_shares.split_expense_id = ?
        ORDER BY CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, people.created_at, people.id
      `)
      .bind(purchaseId)
      .all<{ person_id: string; ratio_basis_points: number; amount_minor: number }>(),
    db
      .prepare(`
        SELECT COALESCE(SUM(-total_amount_minor), 0) AS refunded_minor
        FROM split_expenses
        WHERE household_id = ? AND refunds_split_expense_id = ? AND deleted_at IS NULL
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, purchaseId)
      .first<{ refunded_minor: number }>(),
    findActiveLinkedSplitExpenseId(db, entryId),
    loadSplitSharePeople(db)
  ]);

  if (!entry) throw new Error("Entry not found.");
  if (entry.entry_type !== "income" || !(entry.amount_minor > 0)) throw new Error("Only money in, such as a refund, can be added to Splits as a refund.");
  if (holder) throw new Error(ENTRY_ALREADY_LINKED);
  if (!purchase || purchase.deleted_at) throw new Error("The purchase this refunds is no longer on Splits.");
  if (purchase.refunds_split_expense_id) throw new Error("Choose the purchase itself, not another refund of it.");
  if (entry.transaction_date < purchase.expense_date) throw new Error("A refund comes after the purchase it refunds.");
  const plan = planSplitRefund({
    purchase: {
      totalAmountMinor: purchase.total_amount_minor,
      currency: purchase.currency,
      shares: shares.results.map((share) => ({ ratioBasisPoints: share.ratio_basis_points, amountMinor: share.amount_minor })),
      refundedMinor: Number(refunded?.refunded_minor ?? 0)
    },
    refundAmountMinor: entry.amount_minor,
    refundCurrency: entry.currency
  });
  if (!plan.ok) throw new Error(plan.reason);
  if (shares.results.some((share) => !sharePeople.some((person) => person.id === share.person_id))) {
    throw new Error("Splits are shared between two people, and this purchase is shared with someone else.");
  }

  const id = newSplitRecordId("split-expense");
  const batch = await resolveActiveSplitBatch(db, { groupId: purchase.split_group_id, date: entry.transaction_date });
  // The refund entry now counts by its split shares, so its month totals change.
  const months = [entry.transaction_date.slice(0, 7)];
  await runLinkingBatch(db, ENTRY_ALREADY_LINKED, () => findActiveLinkedSplitExpenseId(db, entryId), [
    ...batch.statements,
    db
      .prepare(`
        INSERT INTO split_expenses (
          id, household_id, split_group_id, split_batch_id, payer_person_id, expense_date,
          description, category_id, total_amount_minor, currency, home_amount_minor,
          payment_method, payment_status, note, linked_transaction_id, refunds_split_expense_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        id,
        DEFAULT_HOUSEHOLD_ID,
        purchase.split_group_id,
        batch.id,
        purchase.payer_person_id,
        entry.transaction_date,
        entry.description,
        purchase.category_id,
        plan.totalAmountMinor,
        normalizeSplitCurrency(purchase.currency),
        plan.totalAmountMinor,
        paymentMethodForLinkedAccount(entry.account_kind, "other"),
        "certified",
        entry.note,
        entry.id,
        purchase.id
      ),
    ...shares.results.map((share, index) => db
      .prepare("INSERT INTO split_expense_shares (id, split_expense_id, person_id, ratio_basis_points, amount_minor) VALUES (?, ?, ?, ?, ?)")
      .bind(`${id}-${share.person_id}`, id, share.person_id, plan.shares[index].ratioBasisPoints, plan.shares[index].amountMinor)),
    buildAuditEventStatement(db, {
      entityType: "split_expense",
      entityId: id,
      action: "split_refund_added",
      detail: `Added a refund to Splits against ${truncateReviewDescription(purchase.description, 80)}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ], archiveStatePrecondition(db, "split_expenses", purchase.id, false, "The purchase this refunds is no longer on Splits."));
  await refreshMonthlySnapshotsAfterWrite(db, months);

  return {
    splitExpenseId: id,
    refundsSplitExpenseId: purchase.id,
    splitGroupId: purchase.split_group_id ?? "split-group-none",
    totalAmountMinor: plan.totalAmountMinor,
    months
  };
}

// ---- Usually shared: many entries on Splits at once ------------------------

export interface AddEntriesToSplitsItem {
  entryId: string;
  splitGroupId: string | null;
  // The payer's own share; the other person has the rest. The payer is the
  // one split-payer.ts picks for each entry, so a caller whose share belongs
  // to a named person (Usually shared) sends that person's share converted to
  // the payer's. The command works out the first person's share.
  payerShareBasisPoints: number;
}

export interface AddEntriesToSplitsResult {
  added: Array<{ entryId: string; splitExpenseId: string; splitGroupId: string }>;
  refused: Array<{ entryId: string; reason: string }>;
  addedCount: number;
  months: string[];
}

const BULK_SPLIT_ID_CHUNK = 90;

function chunkIds<T>(items: T[], size = BULK_SPLIT_ID_CHUNK) {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

type BulkEntryRow = LinkableEntryRow & { entry_type: string; owner_person_id: string | null; account_owner_person_id: string | null; account_is_joint: number | null };

// Puts many past entries on Splits, each with its own group and share
// (Usually shared, DOMAIN.md; Ask's change card). Every row is the same one
// "Add to splits" writes for a single entry (buildSplitExpenseFromEntryStatements).
// All checks run first: an entry that cannot be added (gone, not an expense,
// already on Splits, no clear payer, a group in another currency, a settled
// period) is refused with its reason and left alone. The rest, one audit
// event and the month refresh markers commit in ONE batch, so an Add is all
// or nothing. A statement-certified entry keeps its bank facts: only the
// split is added. More than USUALLY_SHARED_POLICY.maxEntriesPerAdd are
// refused; more than USUALLY_SHARED_CONFIRM_ABOVE need confirmedCount equal
// to the number of entries (the person tapped "Yes, add all N").
// `source` says who chose the split, for the audit event only: "usual" is
// Usually shared (each shop's habit), "chosen" is the picked rows' bar on
// Entries ("Add to Splits": one group and share the person chose for all).
// Both write the same rows through this one command.
export type AddEntriesToSplitsSource = "usual" | "chosen";

export async function addEntriesToSplitsRecord(
  db: D1Database,
  input: { items: AddEntriesToSplitsItem[]; confirmedCount?: number; source?: AddEntriesToSplitsSource }
): Promise<AddEntriesToSplitsResult> {
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) throw new Error("Choose at least one entry to add to Splits.");
  if (items.length > USUALLY_SHARED_POLICY.maxEntriesPerAdd) {
    throw new Error(`At most ${USUALLY_SHARED_POLICY.maxEntriesPerAdd} entries can be added to Splits at once.`);
  }
  if (items.length > USUALLY_SHARED_CONFIRM_ABOVE && input.confirmedCount !== items.length) {
    throw new Error(`Confirm adding all ${items.length} entries first.`);
  }
  const ids = items.map((item) => String(item?.entryId ?? ""));
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length) throw new Error("Each entry can be added only once.");
  for (const item of items) {
    if (!(Number.isInteger(item.payerShareBasisPoints) && item.payerShareBasisPoints >= 0 && item.payerShareBasisPoints <= 10_000)) {
      throw new Error(SPLIT_SHARE_OUT_OF_RANGE);
    }
  }

  const plan = await planEntriesToSplits(db, items);
  const { refused, months } = plan;
  if (!plan.added.length) return { added: [], refused, addedCount: 0, months: [] };
  const statements = [
    ...plan.statements,
    buildAuditEventStatement(db, {
      entityType: "split_expense",
      entityId: plan.added[0].splitExpenseId,
      action: input.source === "chosen" ? "split_expenses_added_chosen" : "split_expenses_added_usual",
      detail: input.source === "chosen"
        ? `Added ${plan.added.length} picked ${plan.added.length === 1 ? "entry" : "entries"} to Splits with the split chosen in Entries.`
        : `Added ${plan.added.length} ${plan.added.length === 1 ? "entry" : "entries"} to Splits with their usual split.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    if (isActiveSplitLinkConflict(error)) {
      throw new Error("Some of these entries were added to Splits meanwhile. Open the list again to see what is left.");
    }
    throw error;
  }
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { added: plan.added, refused, addedCount: plan.added.length, months };
}

// The reads, checks and split rows of an add to Splits for many entries, for
// a caller's own batch (addEntriesToSplitsRecord above; habits filling in an
// import's new entries, ask-import-fill-in.ts). Items are already validated
// (unique ids, shares in range). An entry that cannot be added is refused
// with its reason. `statements` holds each group's open-batch writes and the
// split rows; the caller adds its audit event and month refresh markers and
// treats an active-link conflict as "added meanwhile".
export async function planEntriesToSplits(db: D1Database, items: AddEntriesToSplitsItem[]): Promise<{
  added: AddEntriesToSplitsResult["added"];
  refused: AddEntriesToSplitsResult["refused"];
  statements: D1PreparedStatement[];
  months: string[];
}> {
  const ids = items.map((item) => item.entryId);
  const sharePeople = await loadSplitSharePeople(db);
  const entries = new Map<string, BulkEntryRow>();
  const linked = new Set<string>();
  for (const chunk of chunkIds(ids)) {
    const marks = chunk.map(() => "?").join(", ");
    const found = await db
      .prepare(`
        SELECT transactions.id, transactions.transaction_date, transactions.description, transactions.amount_minor,
          transactions.currency, transactions.owner_person_id, transactions.note, transactions.category_id,
          transactions.entry_type, accounts.owner_person_id AS account_owner_person_id, accounts.is_joint AS account_is_joint, accounts.account_kind
        FROM transactions
        INNER JOIN accounts ON accounts.id = transactions.account_id
        WHERE transactions.household_id = ? AND transactions.id IN (${marks})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<BulkEntryRow>();
    for (const row of found.results) entries.set(row.id, row);
    const holders = await db
      .prepare(`SELECT linked_transaction_id FROM split_expenses WHERE household_id = ? AND deleted_at IS NULL AND linked_transaction_id IN (${marks})`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<{ linked_transaction_id: string }>();
    for (const row of holders.results) linked.add(row.linked_transaction_id);
  }

  const refused: AddEntriesToSplitsResult["refused"] = [];
  const groupCurrency = new Map<string, string | Error>();
  const batches = new Map<string, { id: string; statements: D1PreparedStatement[] }>();
  const accepted: Array<{ item: AddEntriesToSplitsItem; entry: BulkEntryRow; payerPersonId: string; currency: string; id: string }> = [];
  for (const item of items) {
    const entry = entries.get(item.entryId);
    const refuse = (reason: string) => { refused.push({ entryId: item.entryId, reason }); };
    if (!entry) { refuse("Entry not found."); continue; }
    if (entry.entry_type !== "expense") { refuse("Only expense entries can be added to splits."); continue; }
    if (linked.has(entry.id)) { refuse(ENTRY_ALREADY_LINKED); continue; }
    // Each row has its own payer: the same rule as Add to Splits for one entry.
    const payerPersonId = splitPayerForEntry({
      entryOwnerPersonId: entry.owner_person_id,
      walletOwnerPersonId: entry.account_owner_person_id,
      walletIsJoint: Boolean(entry.account_is_joint)
    }).payerPersonId;
    if (!payerPersonId) { refuse("This entry does not have a clear payer. Assign an owner first."); continue; }
    if (!sharePeople.some((person) => person.id === payerPersonId)) { refuse("Splits are shared between two people, and this entry was paid by someone else."); continue; }
    try {
      const currencyKey = `${item.splitGroupId ?? ""}|${entry.currency}`;
      if (!groupCurrency.has(currencyKey)) {
        groupCurrency.set(currencyKey, await assertSplitGroupCurrency(db, item.splitGroupId, entry.currency).catch((error: Error) => error));
      }
      const currency = groupCurrency.get(currencyKey)!;
      if (currency instanceof Error) { refuse(currency.message); continue; }
      const batchKey = item.splitGroupId ?? "";
      if (!batches.has(batchKey)) {
        const earliest = items
          .filter((other) => (other.splitGroupId ?? "") === batchKey)
          .map((other) => entries.get(other.entryId)?.transaction_date ?? entry.transaction_date)
          .sort()[0];
        batches.set(batchKey, await resolveActiveSplitBatch(db, { groupId: item.splitGroupId, date: earliest }));
      }
      accepted.push({ item, entry, payerPersonId, currency, id: newSplitRecordId("split-expense") });
    } catch (error) {
      // A settled period refuses its entry and says why; the rest still go.
      if (error instanceof SplitSettlementLockedError) { refuse(error.message); continue; }
      throw error;
    }
  }
  if (!accepted.length) return { added: [], refused, statements: [], months: [] };

  const usedBatches = new Set(accepted.map(({ item }) => item.splitGroupId ?? ""));
  const months = [...new Set(accepted.map(({ entry }) => entry.transaction_date.slice(0, 7)))].sort();
  const statements = [
    ...[...usedBatches].flatMap((key) => batches.get(key)?.statements ?? []),
    ...accepted.flatMap(({ item, entry, payerPersonId, currency, id }) => buildSplitExpenseFromEntryStatements(db, {
      id,
      entry,
      payerPersonId,
      splitGroupId: item.splitGroupId || null,
      batchId: batches.get(item.splitGroupId ?? "")!.id,
      currency,
      sharePeople,
      // splitBasisPoints is the first person's share.
      splitBasisPoints: payerPersonId === sharePeople[0].id ? item.payerShareBasisPoints : 10_000 - item.payerShareBasisPoints
    }))
  ];
  return {
    added: accepted.map(({ item, entry, id }) => ({ entryId: entry.id, splitExpenseId: id, splitGroupId: item.splitGroupId || "split-group-none" })),
    refused,
    statements,
    months
  };
}

// Undo for addEntriesToSplitsRecord: archives every named split in one batch
// (each as Delete split does, with its history event), behind guards that
// fail the whole batch when one was already removed. A split in a settled
// period is refused as a whole, with the reason.
export async function removeSplitExpensesRecord(db: D1Database, input: { splitExpenseIds: string[]; source?: AddEntriesToSplitsSource }) {
  const ids = Array.isArray(input.splitExpenseIds) ? input.splitExpenseIds.map((id) => String(id ?? "")) : [];
  if (!ids.length || ids.some((id) => !id) || new Set(ids).size !== ids.length) throw new Error("Choose the splits to remove.");
  if (ids.length > USUALLY_SHARED_POLICY.maxEntriesPerAdd) {
    throw new Error(`At most ${USUALLY_SHARED_POLICY.maxEntriesPerAdd} splits can be removed at once.`);
  }
  type Row = { id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null; deleted_at: string | null; linked_date: string | null };
  const rows: Row[] = [];
  for (const chunk of chunkIds(ids)) {
    const found = await db
      .prepare(`SELECT split_expenses.id, split_expenses.split_group_id, split_groups.group_name, split_expenses.description,
          split_expenses.total_amount_minor, split_expenses.currency, split_expenses.deleted_at,
          transactions.transaction_date AS linked_date
        FROM split_expenses
        LEFT JOIN split_groups ON split_groups.id = split_expenses.split_group_id
        LEFT JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
        WHERE split_expenses.household_id = ? AND split_expenses.id IN (${chunk.map(() => "?").join(", ")})`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk)
      .all<Row>();
    rows.push(...found.results);
  }
  if (rows.length !== ids.length) throw new Error("Split expense not found.");
  if (rows.some((row) => row.deleted_at)) throw new Error("Some of these splits are already in activity history.");
  const { statements: removals, months } = await buildSplitExpenseRemovalStatements(db, rows);
  const statements = [
    ...removals,
    buildAuditEventStatement(db, {
      entityType: "split_expense",
      entityId: rows[0].id,
      action: input.source === "chosen" ? "split_expenses_removed_chosen" : "split_expenses_removed_usual",
      detail: `Took ${rows.length} ${rows.length === 1 ? "entry" : "entries"} back off Splits (undo of ${input.source === "chosen" ? "Add to Splits from the picked rows" : "Usually shared"}).`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, months)
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    const stillActive = await db
      .prepare(`SELECT COUNT(*) AS n FROM split_expenses WHERE household_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(", ")})`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...ids)
      .first<{ n: number }>();
    if ((stillActive?.n ?? 0) !== ids.length) throw new Error("Some of these splits are already in activity history.");
    throw error;
  }
  await refreshMonthlySnapshotsAfterWrite(db, months);
  return { removedCount: rows.length, months };
}

// The writes that take active splits off Splits (each as Delete split does,
// with its history line), for a caller's own batch (removeSplitExpensesRecord
// above; Undo all for an import's fill-ins, ask-import-fill-in.ts). A split in
// a settled period refuses the whole removal with the reason; guards fail the
// batch when one was removed meanwhile. The caller adds its audit event and
// month refresh markers.
export async function buildSplitExpenseRemovalStatements(
  db: D1Database,
  rows: Array<{ id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null; linked_date: string | null }>
) {
  for (const row of rows) {
    await assertSplitSettlementUnchanged(db, { recordKind: "expense", recordId: row.id, next: () => "deleted" });
  }
  return buildSplitExpenseArchiveWrites(db, rows);
}

// The same writes for splits the caller has already checked are in no
// settled period (Undo all reads every lock in one query, ask-import-fill-in.ts).
export function buildSplitExpenseArchiveWrites(
  db: D1Database,
  rows: Array<{ id: string; split_group_id: string | null; group_name: string | null; description: string; total_amount_minor: number; currency: string | null; linked_date: string | null }>
) {
  const months = [...new Set(rows.flatMap((row) => row.linked_date ? [row.linked_date.slice(0, 7)] : []))].sort();
  const statements = [
    ...rows.map((row) => archiveStatePrecondition(db, "split_expenses", row.id, false, "Some of these splits are already in activity history.").guard),
    ...rows.map((row) => db
      .prepare("UPDATE split_expenses SET deleted_at = CURRENT_TIMESTAMP WHERE id = ? AND household_id = ? AND deleted_at IS NULL")
      .bind(row.id, DEFAULT_HOUSEHOLD_ID)),
    ...rows.map((row) => buildSplitHistoryStatement(db, { recordKind: "expense", recordId: row.id, action: "deleted", groupId: row.split_group_id, groupName: row.group_name, description: row.description, amountMinor: row.total_amount_minor, currency: row.currency }))
  ];
  return { statements, months };
}

// Statements that move the split expense linked to a ledger entry onto the
// entry's new amount, for the entry update's own batch. Reads happen here,
// before that batch. A same-currency split takes the new amount as its total
// and rebalances its shares by the stored basis; a cross-currency split keeps
// its own total and shares and only updates the home amount and FX rate.
export async function buildLinkedSplitAmountStatements(
  db: D1Database,
  input: { entryId: string; entryCurrency: string; amountMinor: number }
) {
  const linkedSplits = await db
    .prepare(`
      SELECT id, total_amount_minor, currency, refunds_split_expense_id
      FROM split_expenses
      WHERE household_id = ? AND linked_transaction_id = ?
      ORDER BY id
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .all<{ id: string; total_amount_minor: number; currency: string; refunds_split_expense_id: string | null }>();
  return buildSplitAmountFollowStatements(db, { splits: linkedSplits.results, entryCurrency: input.entryCurrency, amountMinor: input.amountMinor });
}

// The amount follow-up above for the given split expenses.
// A condition a statement adds to its WHERE clause, with its binds.
export interface SqlCondition {
  sql: string;
  binds: unknown[];
}

async function buildSplitAmountFollowStatements(
  db: D1Database,
  input: { splits: Array<{ id: string; total_amount_minor: number; currency: string | null; refunds_split_expense_id?: string | null }>; entryCurrency: string; amountMinor: number; onlyIf?: SqlCondition }
) {
  const statements: D1PreparedStatement[] = [];
  const guard = input.onlyIf ? ` AND ${input.onlyIf.sql}` : "";
  const guardBinds = input.onlyIf?.binds ?? [];

  for (const split of input.splits) {
    // A refund's split row (DOMAIN.md "Split Refund") is a credit: it follows
    // its entry's amount as a negative total and negative shares.
    const sign = split.refunds_split_expense_id ? -1 : 1;
    const homeAmountMinor = sign * Math.abs(input.amountMinor);
    if (normalizeSplitCurrency(split.currency) !== normalizeSplitCurrency(input.entryCurrency)) {
      statements.push(
        db
          .prepare(`UPDATE split_expenses SET home_amount_minor = ?, fx_rate_basis_points = ? WHERE id = ? AND household_id = ?${guard}`)
          .bind(homeAmountMinor, calculateFxRateBasisPoints(Math.abs(split.total_amount_minor), Math.abs(homeAmountMinor)), split.id, DEFAULT_HOUSEHOLD_ID, ...guardBinds)
      );
      continue;
    }

    // Shares in split-share people order, so the remainder lands on the same
    // person as when the split was created.
    const shares = await db
      .prepare(`
        SELECT split_expense_shares.id, split_expense_shares.ratio_basis_points, split_expense_shares.amount_minor
        FROM split_expense_shares
        INNER JOIN people ON people.id = split_expense_shares.person_id
        WHERE split_expense_shares.split_expense_id = ?
        ORDER BY
          CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END,
          people.created_at,
          people.id
      `)
      .bind(split.id)
      .all<{ id: string; ratio_basis_points: number; amount_minor: number }>();
    const nextShares = rebalanceSplitSharesForTotal(
      shares.results.map((share) => ({ ratioBasisPoints: share.ratio_basis_points, amountMinor: Math.abs(share.amount_minor) })),
      sign < 0 ? Math.abs(input.amountMinor) : input.amountMinor
    );

    statements.push(
      db
        .prepare(`UPDATE split_expenses SET total_amount_minor = ?, home_amount_minor = ? WHERE id = ? AND household_id = ?${guard}`)
        .bind(sign < 0 ? -Math.abs(input.amountMinor) : input.amountMinor, homeAmountMinor, split.id, DEFAULT_HOUSEHOLD_ID, ...guardBinds),
      ...shares.results.map((share, index) => db
        .prepare(`UPDATE split_expense_shares SET ratio_basis_points = ?, amount_minor = ? WHERE id = ?${guard}`)
        .bind(nextShares[index].ratioBasisPoints, sign * nextShares[index].amountMinor, share.id, ...guardBinds))
    );
  }

  return statements;
}

type MirroredEntryFields = { date: string; description: string; payerPersonId: string | null };

// Statements that copy an entry edit's event date, description and payer to
// the split expenses linked to it, for the entry update's own batch. A split
// field follows only while it still holds the entry's previous value: a
// split whose description or date was set in Splits (or recorded there
// before a bank match) keeps its own. Note, category, group, shares and
// travel-currency amounts are split-owned and never touched here. Archived
// links follow too, so a restore matches the ledger.
export async function buildLinkedSplitMirrorStatements(
  db: D1Database,
  input: { entryId: string; previous: MirroredEntryFields; next: MirroredEntryFields }
) {
  const { previous, next } = input;
  if (previous.date === next.date && previous.description === next.description && previous.payerPersonId === next.payerPersonId) {
    return [];
  }

  const linkedSplits = await db
    .prepare(`
      SELECT id, expense_date, description, payer_person_id
      FROM split_expenses
      WHERE household_id = ? AND linked_transaction_id = ?
      ORDER BY id
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .all<{ id: string; expense_date: string; description: string; payer_person_id: string }>();

  const follows = (splitValue: string, previousValue: string | null, nextValue: string | null) => (
    nextValue !== null && splitValue === previousValue ? nextValue : splitValue
  );
  const statements: D1PreparedStatement[] = [];
  for (const split of linkedSplits.results) {
    const expenseDate = follows(split.expense_date, previous.date, next.date);
    const description = follows(split.description, previous.description, next.description);
    const payerPersonId = follows(split.payer_person_id, previous.payerPersonId, next.payerPersonId);
    if (expenseDate === split.expense_date && description === split.description && payerPersonId === split.payer_person_id) {
      continue;
    }
    statements.push(db
      .prepare("UPDATE split_expenses SET expense_date = ?, description = ?, payer_person_id = ? WHERE id = ? AND household_id = ?")
      .bind(expenseDate, description, payerPersonId, split.id, DEFAULT_HOUSEHOLD_ID));
  }
  return statements;
}

// Statements that link split expenses back to a ledger entry a statement
// rollback re-creates (the statement superseded, i.e. deleted, the entry and
// unlinked them), for the rollback's own batch. Reads and the settlement lock
// check happen here, before that batch.
// - a split the person has since matched to another ledger row keeps that
//   link (a row of the statement being rolled back does not count: the
//   rollback removes it and would unlink the split anyway)
// - a linked split follows its entry's amount (DOMAIN.md): an expense split
//   whose amount was changed while it was unlinked moves back to the entry's
//   amount by the same rule as an entry amount edit, and a split in a settled
//   simplification or group batch refuses the whole rollback instead
export async function buildSplitRelinkStatements(
  db: D1Database,
  input: {
    entry: { id: string; amountMinor: number; currency: string; entryType: string };
    splitExpenseIds: string[];
    rolledBackImportId: string;
    // A statement commit moving a superseded entry's split to its final row
    // speaks as a save of the linked entry; a rollback as itself.
    subject?: "linked entry" | "import rollback";
    // The entry the same batch removes: a split still linked to it is free
    // to move (a person's own entry has no import for rolledBackImportId).
    freedFromEntryId?: string;
    // Every statement runs only while this holds (the removal it follows
    // really happened in the same batch).
    onlyIf?: SqlCondition;
  }
) {
  if (!input.splitExpenseIds.length) return [];
  const splits = await db
    .prepare(`
      SELECT split_expenses.id, split_expenses.total_amount_minor, split_expenses.home_amount_minor, split_expenses.currency,
        split_expenses.linked_transaction_id, transactions.id AS linked_row_id, transactions.import_id AS linked_import_id
      FROM split_expenses
      LEFT JOIN transactions ON transactions.id = split_expenses.linked_transaction_id
      WHERE split_expenses.household_id = ? AND split_expenses.id IN (${input.splitExpenseIds.map(() => "?").join(", ")})
      ORDER BY split_expenses.rowid
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...input.splitExpenseIds)
    .all<{ id: string; total_amount_minor: number; home_amount_minor: number | null; currency: string | null; linked_transaction_id: string | null; linked_row_id: string | null; linked_import_id: string | null }>();
  const relinked = splits.results.filter((split) => (
    !split.linked_transaction_id
    || split.linked_transaction_id === input.entry.id
    || !split.linked_row_id
    || split.linked_import_id === input.rolledBackImportId
    || (input.freedFromEntryId !== undefined && split.linked_transaction_id === input.freedFromEntryId)
  ));
  const entryCurrency = normalizeSplitCurrency(input.entry.currency);
  const homeAmountMinor = Math.abs(input.entry.amountMinor);
  const following = input.entry.entryType === "expense"
    ? relinked.filter((split) => (normalizeSplitCurrency(split.currency) === entryCurrency
      ? split.total_amount_minor !== input.entry.amountMinor
      : split.home_amount_minor !== homeAmountMinor))
    : [];
  await assertLinkedSplitSettlementUnchanged(db, {
    entryId: input.entry.id,
    entryCurrency: input.entry.currency,
    followAmountMinor: input.entry.amountMinor,
    subject: input.subject ?? "import rollback",
    splitIds: following.map((split) => split.id)
  });
  return [
    ...relinked.map((split) => db
      .prepare(`UPDATE split_expenses SET linked_transaction_id = ? WHERE household_id = ? AND id = ?${input.onlyIf ? ` AND ${input.onlyIf.sql}` : ""}`)
      .bind(input.entry.id, DEFAULT_HOUSEHOLD_ID, split.id, ...(input.onlyIf?.binds ?? []))),
    ...await buildSplitAmountFollowStatements(db, { splits: following, entryCurrency: input.entry.currency, amountMinor: input.entry.amountMinor, onlyIf: input.onlyIf })
  ];
}

// Refuses an entry save when its linked split expense is in an active
// simplified settlement and the save would change that split's settlement
// facts: the amount follow-up above (same currency only) and, for a shared
// save, the upsert below, which rewrites date, payer, amount, currency and
// shares (a travel split keeps its own currency and total, so only its date,
// payer and shares can move), and the date and payer mirror
// (buildLinkedSplitMirrorStatements), which moves them while the split still
// holds the entry's previous values. `splitIds` checks those split expenses
// instead of the ones linked to the entry (a statement rollback re-links
// splits to an entry it re-creates). Runs before the entry's batch, so a
// refused save writes nothing.
export async function assertLinkedSplitSettlementUnchanged(
  db: D1Database,
  input: {
    entryId: string;
    entryCurrency: string;
    followAmountMinor?: number;
    sharedSync?: { date: string; payerPersonId: string | null; amountMinor: number; splitBasisPoints?: number };
    mirror?: {
      previous: { date: string; payerPersonId: string | null };
      next: { date: string; payerPersonId: string | null };
    };
    subject?: "linked entry" | "import rollback";
    splitIds?: string[];
  }
) {
  const mirror = input.mirror
    && (input.mirror.previous.date !== input.mirror.next.date || input.mirror.previous.payerPersonId !== input.mirror.next.payerPersonId)
    ? input.mirror
    : undefined;
  if (input.followAmountMinor === undefined && !input.sharedSync && !mirror) return;
  if (input.splitIds && !input.splitIds.length) return;
  // Archived links follow the amount and mirror too, so all are checked.
  const linkedSplits = input.splitIds
    ? await db
      .prepare(`SELECT id, deleted_at FROM split_expenses WHERE household_id = ? AND id IN (${input.splitIds.map(() => "?").join(", ")}) ORDER BY rowid`)
      .bind(DEFAULT_HOUSEHOLD_ID, ...input.splitIds)
      .all<{ id: string; deleted_at: string | null }>()
    : await db
      .prepare("SELECT id, deleted_at FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ? ORDER BY rowid")
      .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
      .all<{ id: string; deleted_at: string | null }>();
  const entryCurrency = normalizeSplitCurrency(input.entryCurrency);
  // The shared-save upsert rewrites the live linked split only, the same
  // row buildLinkedSplitUpsertStatements picks.
  const sharedSyncSplitId = linkedSplits.results.find((split) => !split.deleted_at)?.id;

  for (const split of linkedSplits.results) {
    const sharedSync = split.id === sharedSyncSplitId ? input.sharedSync : undefined;
    const followAmountMinor = input.followAmountMinor;
    await assertSplitSettlementUnchanged(db, {
      recordKind: "expense",
      recordId: split.id,
      subject: input.subject ?? "linked entry",
      next: async (current): Promise<SplitSettlementFacts> => {
        const withMirror = (facts: SplitSettlementFacts): SplitSettlementFacts => {
          if (!mirror) return facts;
          // Same rule as buildLinkedSplitMirrorStatements: a field follows only
          // while the split still holds the entry's previous value.
          const date = current.date === mirror.previous.date ? mirror.next.date : facts.date;
          const payer = current.partyIds[0] === mirror.previous.payerPersonId && mirror.next.payerPersonId !== null
            ? mirror.next.payerPersonId
            : facts.partyIds[0];
          return { ...facts, date, partyIds: [payer, ...facts.partyIds.slice(1)] };
        };
        if (sharedSync) {
          // A travel split keeps its currency and total (sharedSaveSplitAmount),
          // so those are what an unchanged save is compared on.
          const amount = sharedSaveSplitAmount(
            { amountMinor: current.amountMinor, currency: current.currency },
            { amountMinor: sharedSync.amountMinor, currency: entryCurrency }
          );
          const shares = await planSharedSaveShares(db, {
            splitExpenseId: split.id,
            stored: { amountMinor: current.amountMinor, currency: current.currency },
            amountMinor: amount.amountMinor,
            currency: amount.currency,
            splitBasisPoints: sharedSync.splitBasisPoints
          });
          return {
            date: sharedSync.date,
            groupId: current.groupId,
            currency: amount.currency,
            amountMinor: amount.amountMinor,
            partyIds: [sharedSync.payerPersonId ?? current.partyIds[0]],
            shares: shares.map((share) => ({ personId: share.personId, amountMinor: share.amountMinor }))
          };
        }
        if (followAmountMinor === undefined || current.currency !== entryCurrency) {
          return withMirror(current);
        }
        const shares = await loadOrderedSplitShares(db, split.id);
        if (shares.length !== 2) return withMirror({ ...current, amountMinor: followAmountMinor });
        const nextShares = rebalanceSplitSharesForTotal(shares, followAmountMinor);
        return withMirror({
          ...current,
          amountMinor: followAmountMinor,
          shares: shares.map((share, shareIndex) => ({ personId: share.personId, amountMinor: nextShares[shareIndex].amountMinor }))
        });
      }
    });
  }
}

// A split expense's shares in split-share people order, as the amount
// follow-up rebalances them.
async function loadOrderedSplitShares(db: D1Database, splitExpenseId: string) {
  const shares = await db
    .prepare(`
      SELECT split_expense_shares.person_id, split_expense_shares.ratio_basis_points, split_expense_shares.amount_minor
      FROM split_expense_shares
      INNER JOIN people ON people.id = split_expense_shares.person_id
      WHERE split_expense_shares.split_expense_id = ?
      ORDER BY
        CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END,
        people.created_at,
        people.id
    `)
    .bind(splitExpenseId)
    .all<{ person_id: string; ratio_basis_points: number; amount_minor: number }>();
  return shares.results.map((share) => ({ personId: share.person_id, ratioBasisPoints: share.ratio_basis_points, amountMinor: share.amount_minor }));
}

// The shares a shared entry save writes to its linked split, in split-share
// people order; the settlement lock predicts the same. The editor sends the
// split's stored first-share ratio back as the basis, and that ratio is
// rounded (10.01 split 5.00/5.01 is stored as 4995, which floors back to
// 4.99), so a save that keeps the amount, currency and stored basis keeps the
// stored shares to the cent. Any other save builds them from the basis.
async function planSharedSaveShares(
  db: D1Database,
  input: {
    splitExpenseId: string | null;
    stored: { amountMinor: number; currency: string | null } | null;
    amountMinor: number;
    currency: string;
    splitBasisPoints?: number;
    // The first person's exact share, when it was stated as an amount.
    splitAmountMinor?: number;
  }
): Promise<Array<{ personId: string; ratioBasisPoints: number; amountMinor: number }>> {
  const sharePeople = await loadSplitSharePeople(db);
  const keepsAmountAndBasis = input.splitExpenseId
    && input.stored
    && input.stored.amountMinor === input.amountMinor
    && normalizeSplitCurrency(input.stored.currency) === normalizeSplitCurrency(input.currency)
    && input.splitBasisPoints !== undefined;
  if (keepsAmountAndBasis && input.splitExpenseId) {
    const stored = await loadOrderedSplitShares(db, input.splitExpenseId);
    if (
      stored.length === 2
      && stored[0].personId === sharePeople[0].id
      && stored[1].personId === sharePeople[1].id
      && stored[0].ratioBasisPoints === input.splitBasisPoints
    ) {
      return stored;
    }
  }
  const { firstBasisPoints, secondBasisPoints, firstAmount, secondAmount } = buildSplitShareAmounts(input.amountMinor, input.splitBasisPoints, input.splitAmountMinor);
  return [
    { personId: sharePeople[0].id, ratioBasisPoints: firstBasisPoints, amountMinor: firstAmount },
    { personId: sharePeople[1].id, ratioBasisPoints: secondBasisPoints, amountMinor: secondAmount }
  ];
}

// The amount a Shared owner save writes to the entry's split. A split in the
// entry's currency takes the entry amount as its total and home amount. A
// travel split (recorded in its own currency, such as JPY, and matched to a
// home-currency card or bank row) keeps its currency and total, and only its
// home amount and FX rate follow the entry, the same rule as an entry amount
// edit (buildLinkedSplitAmountStatements). `fxRateBasisPoints` is null when
// the save leaves the stored rate alone.
function sharedSaveSplitAmount(
  stored: { amountMinor: number; currency: string | null } | null,
  entry: { amountMinor: number; currency: string }
) {
  if (stored && normalizeSplitCurrency(stored.currency) !== normalizeSplitCurrency(entry.currency)) {
    const homeAmountMinor = Math.abs(entry.amountMinor);
    return {
      amountMinor: stored.amountMinor,
      currency: normalizeSplitCurrency(stored.currency),
      homeAmountMinor,
      fxRateBasisPoints: calculateFxRateBasisPoints(Math.abs(stored.amountMinor), homeAmountMinor) as number | null
    };
  }
  return { amountMinor: entry.amountMinor, currency: entry.currency, homeAmountMinor: entry.amountMinor, fxRateBasisPoints: null as number | null };
}

// The statements a Shared owner save (entry create or update with
// ownershipType "shared") uses to rewrite the entry's active split expense,
// or to link a new one, for the entry command's own batch: the split takes
// the entry's date, description, payer, category (by `categoryFollow` when
// given), amount and note (a travel
// split keeps its own currency and total, see sharedSaveSplitAmount), and its
// shares are replaced by the given basis. Reads and checks run here, before
// that batch, so a refused save (no clear payer, wrong group currency)
// writes nothing, and the entry, its split and the month refresh markers
// commit together. An archived split is left alone (a restore brings it
// back); a later batch that loses a race for the entry fails on the
// one-active-split index.
export async function buildLinkedSplitUpsertStatements(
  db: D1Database,
  input: {
    entryId: string;
    entry: {
      date: string;
      description: string;
      amountMinor: number;
      currency: string;
      payerPersonId: string | null;
      categoryId: string | null;
      note: string | null;
      accountKind: "bank" | "credit_card" | "loan" | "cash" | "investment";
    };
    splitBasisPoints?: number;
    splitAmountMinor?: number;
    splitGroupId?: string | null;
    // An entry update's category rule for an existing split (DOMAIN.md, the
    // split-owned paragraph): it takes the entry's category only while it
    // still has the entry's previous one, and never with `keep` (Entries'
    // "Save only this"). Left out, the split takes the entry's category.
    categoryFollow?: { previousCategoryId: string | null; keep: boolean };
  }
) {
  const { entry } = input;
  if (input.splitAmountMinor !== undefined && !(Number.isInteger(input.splitAmountMinor) && input.splitAmountMinor >= 0 && input.splitAmountMinor <= Math.abs(entry.amountMinor))) {
    throw new Error(SPLIT_SHARE_OUT_OF_RANGE);
  }
  if (!entry.payerPersonId) {
    throw new Error("This entry does not have a clear payer. Assign an owner first.");
  }

  const existingSplit = await db
    .prepare("SELECT id, split_group_id, split_batch_id, total_amount_minor, currency, fx_rate_basis_points FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ? AND deleted_at IS NULL ORDER BY rowid")
    .bind(DEFAULT_HOUSEHOLD_ID, input.entryId)
    .first<{ id: string; split_group_id: string | null; split_batch_id: string | null; total_amount_minor: number; currency: string | null; fx_rate_basis_points: number | null }>();
  const splitExpenseId = existingSplit?.id ?? newSplitRecordId("split-expense");
  const splitGroupId = input.splitGroupId === undefined ? existingSplit?.split_group_id ?? null : input.splitGroupId || null;
  const amount = sharedSaveSplitAmount(
    existingSplit ? { amountMinor: existingSplit.total_amount_minor, currency: existingSplit.currency } : null,
    entry
  );
  // The group's currency is the split's own: a travel split in its JPY group
  // stays valid when saved from its SGD card entry.
  await assertSplitGroupCurrency(db, splitGroupId, amount.currency);
  // A split that stays in its group stays in its batch: one in a settled
  // (closed) batch must not slip back into the open balance on a save the
  // settlement lock allowed.
  const batch = existingSplit?.split_batch_id && existingSplit.split_group_id === splitGroupId
    ? { batchId: existingSplit.split_batch_id, statements: [] as D1PreparedStatement[] }
    : await planActiveSplitBatch(db, { groupId: splitGroupId, date: entry.date });
  // Planned from the stored split, before this save's batch replaces it; the
  // settlement lock predicts the same shares.
  const shares = await planSharedSaveShares(db, {
    splitExpenseId: existingSplit?.id ?? null,
    stored: existingSplit ? { amountMinor: existingSplit.total_amount_minor, currency: existingSplit.currency } : null,
    amountMinor: amount.amountMinor,
    currency: amount.currency,
    splitBasisPoints: input.splitBasisPoints,
    splitAmountMinor: input.splitAmountMinor
  });
  const paymentMethod = paymentMethodForLinkedAccount(entry.accountKind, "other");

  const splitStatement = existingSplit
    ? db
      .prepare(`
        UPDATE split_expenses
        SET split_group_id = ?, split_batch_id = ?, payer_person_id = ?, expense_date = ?, description = ?,
            category_id = CASE WHEN ? = 1 OR (? = 1 AND category_id IS ?) THEN ? ELSE category_id END,
            total_amount_minor = ?, currency = ?, home_amount_minor = ?, fx_rate_basis_points = ?,
            payment_method = ?, payment_status = ?, note = ?
        WHERE id = ? AND household_id = ?
      `)
      .bind(
        splitGroupId,
        batch.batchId,
        entry.payerPersonId,
        entry.date,
        entry.description,
        input.categoryFollow ? 0 : 1,
        input.categoryFollow && !input.categoryFollow.keep ? 1 : 0,
        input.categoryFollow?.previousCategoryId ?? null,
        entry.categoryId,
        amount.amountMinor,
        amount.currency,
        amount.homeAmountMinor,
        amount.fxRateBasisPoints ?? existingSplit.fx_rate_basis_points,
        paymentMethod,
        "certified",
        entry.note,
        splitExpenseId,
        DEFAULT_HOUSEHOLD_ID
      )
    : db
      .prepare(`
        INSERT INTO split_expenses (
          id, household_id, split_group_id, split_batch_id, payer_person_id, expense_date,
          description, category_id, total_amount_minor, currency, home_amount_minor,
          payment_method, payment_status, note, linked_transaction_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        splitExpenseId,
        DEFAULT_HOUSEHOLD_ID,
        splitGroupId,
        batch.batchId,
        entry.payerPersonId,
        entry.date,
        entry.description,
        entry.categoryId,
        entry.amountMinor,
        entry.currency,
        entry.amountMinor,
        paymentMethod,
        "certified",
        entry.note,
        input.entryId
      );

  const statements = [
    ...batch.statements,
    splitStatement,
    db.prepare("DELETE FROM split_expense_shares WHERE split_expense_id = ?").bind(splitExpenseId),
    ...shares.map((share) => db
      .prepare(`
        INSERT INTO split_expense_shares (
          id, split_expense_id, person_id, ratio_basis_points, amount_minor
        ) VALUES (?, ?, ?, ?, ?)
      `)
      .bind(`${splitExpenseId}-${share.personId}`, splitExpenseId, share.personId, share.ratioBasisPoints, share.amountMinor))
  ];
  return { splitExpenseId, statements };
}

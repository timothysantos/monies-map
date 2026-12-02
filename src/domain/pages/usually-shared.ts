import { DEFAULT_HOUSEHOLD_ID } from "../app-repository-constants";
import { loadSplitGroups } from "../app-repository-splits";
import { normalizeSplitCurrency } from "../split-currency";
import { splitPayerForEntry } from "../split-payer";
import { SPLIT_SUGGESTION_POLICY, NON_GROUP_SPLIT_ID } from "../split-suggestion";
import { suggestUsuallyShared, USUALLY_SHARED_POLICY, type UsuallySharedCandidate } from "../usually-shared";
import { HISTORY_ROWS_SQL, loadSharePeople, toHistoryEntry, type HistoryRow } from "./split-suggestion";
import { findSplitRefundSuggestions, SPLIT_REFUND_POLICY, type SplitRefundPairRow, type SplitRefundSuggestion } from "../split-refund";
import type { UsuallySharedGroupDto } from "../../types/dto";

// The "Usually shared, not on Splits yet" list (GET /api/splits/usually-shared,
// DOMAIN.md "Usually Shared"). Not a page DTO: the Splits page asks for it
// from its own lazy section. It reads the two people Splits shares between,
// the split groups, the expenses of the last `days` days that are on no
// split, and the same two people's expense history of the 12 months before
// them, then leaves every judgement to the pure sweep (usually-shared.ts),
// which asks the single-entry rule (split-suggestion.ts). It also reads the
// refunds of shared purchases (REFUND_PAIRS_SQL). Every entry read is bounded
// by a date window and a LIMIT, never a whole table.

export interface UsuallySharedDto {
  groups: UsuallySharedGroupDto[];
  entryCount: number;
  shopCount: number;
  // Refunds of shared purchases that are not on Splits yet (DOMAIN.md
  // "Split Refund"): the Splits page's "Things to check" line offers each.
  refunds: SplitRefundSuggestion[];
}

// Each refund (money in on no split, last refundDays days) with every shared
// purchase on Splits it could refund: same currency, on or before it within
// purchaseWindowDays, with room left for it (its total less the refunds
// already on Splits against it). The shop is matched in split-refund.ts.
// Bounded by both date windows and a LIMIT.
const REFUND_PAIRS_SQL = `
  SELECT
    refund.id AS refund_entry_id,
    refund.transaction_date AS refund_date,
    refund.description AS refund_description,
    refund.amount_minor AS refund_amount_minor,
    purchase.currency,
    purchase.id AS purchase_split_expense_id,
    purchase.expense_date AS purchase_date,
    purchase.description AS purchase_description,
    purchase.total_amount_minor AS purchase_total_minor,
    COALESCE((
      SELECT SUM(-credit.total_amount_minor) FROM split_expenses AS credit
      WHERE credit.household_id = purchase.household_id AND credit.refunds_split_expense_id = purchase.id AND credit.deleted_at IS NULL
    ), 0) AS purchase_refunded_minor,
    purchase.split_group_id AS group_id,
    split_groups.group_name AS group_name,
    COALESCE((
      SELECT share.ratio_basis_points FROM split_expense_shares AS share
      INNER JOIN people ON people.id = share.person_id
      WHERE share.split_expense_id = purchase.id
      ORDER BY CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, people.created_at, people.id
      LIMIT 1
    ), 5000) AS first_basis_points,
    (
      SELECT people.display_name FROM split_expense_shares AS share
      INNER JOIN people ON people.id = share.person_id
      WHERE share.split_expense_id = purchase.id
      ORDER BY CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, people.created_at, people.id
      LIMIT 1
    ) AS first_person_name,
    (
      SELECT people.display_name FROM split_expense_shares AS share
      INNER JOIN people ON people.id = share.person_id
      WHERE share.split_expense_id = purchase.id
      ORDER BY CASE people.role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, people.created_at, people.id
      LIMIT 1 OFFSET 1
    ) AS second_person_name
  FROM transactions AS refund
  INNER JOIN split_expenses AS purchase
    ON purchase.household_id = refund.household_id
    AND purchase.deleted_at IS NULL
    AND purchase.refunds_split_expense_id IS NULL
    AND purchase.total_amount_minor >= refund.amount_minor
    AND UPPER(purchase.currency) = UPPER(refund.currency)
    AND purchase.expense_date BETWEEN date(refund.transaction_date, ?) AND refund.transaction_date
  LEFT JOIN split_groups ON split_groups.id = purchase.split_group_id
  WHERE refund.household_id = ?
    AND refund.entry_type = 'income'
    AND refund.amount_minor > 0
    AND refund.transaction_date BETWEEN date(?, ?) AND ?
    AND NOT EXISTS (
      SELECT 1 FROM split_expenses AS held
      WHERE held.household_id = refund.household_id
        AND held.linked_transaction_id = refund.id
        AND held.deleted_at IS NULL
    )
  ORDER BY refund.transaction_date DESC, refund.id, purchase.expense_date DESC
  LIMIT ?
`;

interface RefundPairRow {
  refund_entry_id: string;
  refund_date: string;
  refund_description: string;
  refund_amount_minor: number;
  currency: string;
  purchase_split_expense_id: string;
  purchase_date: string;
  purchase_description: string;
  purchase_total_minor: number;
  purchase_refunded_minor: number;
  group_id: string | null;
  group_name: string | null;
  first_basis_points: number;
  first_person_name: string | null;
  second_person_name: string | null;
}

export async function loadSplitRefundSuggestions(db: D1Database, today: string): Promise<SplitRefundSuggestion[]> {
  const rows = await db
    .prepare(REFUND_PAIRS_SQL)
    .bind(`-${SPLIT_REFUND_POLICY.purchaseWindowDays} days`, DEFAULT_HOUSEHOLD_ID, today, `-${SPLIT_REFUND_POLICY.refundDays} days`, today, SPLIT_REFUND_POLICY.maxPairs)
    .all<RefundPairRow>();
  return findSplitRefundSuggestions(rows.results.map((row): SplitRefundPairRow => ({
    refundEntryId: row.refund_entry_id,
    refundDate: row.refund_date,
    refundDescription: row.refund_description,
    refundAmountMinor: row.refund_amount_minor,
    currency: row.currency,
    purchaseSplitExpenseId: row.purchase_split_expense_id,
    purchaseDate: row.purchase_date,
    purchaseDescription: row.purchase_description,
    purchaseTotalMinor: row.purchase_total_minor,
    purchaseRefundedMinor: row.purchase_refunded_minor,
    groupId: row.group_id,
    groupName: row.group_name,
    firstBasisPoints: row.first_basis_points,
    firstPersonName: row.first_person_name ?? "",
    secondPersonName: row.second_person_name ?? ""
  })));
}

interface CandidateRow {
  id: string;
  transaction_date: string;
  entry_type: string;
  description: string;
  category_name: string | null;
  owner_person_id: string | null;
  entry_owner_person_id: string | null;
  account_owner_person_id: string | null;
  account_is_joint: number | null;
  currency: string;
  amount_minor: number;
}

export async function buildUsuallySharedDto(
  db: D1Database,
  input: { today: string; days?: number }
): Promise<UsuallySharedDto> {
  const days = Math.max(1, Math.min(input.days ?? USUALLY_SHARED_POLICY.candidateDays, USUALLY_SHARED_POLICY.candidateDays));
  // The refunds read needs nothing else, so it runs beside the first read.
  const refundsRead = loadSplitRefundSuggestions(db, input.today);
  const sharePeople = await loadSharePeople(db);
  if (sharePeople.length !== 2) {
    return { groups: [], entryCount: 0, shopCount: 0, refunds: await refundsRead };
  }
  const [first, second] = sharePeople;
  const owners = [first.id, second.id];

  // Candidates first: with none, the larger history read is skipped.
  const candidateRows = await db
    .prepare(`
      SELECT
        transactions.id,
        transactions.transaction_date,
        transactions.entry_type,
        transactions.description,
        categories.name AS category_name,
        COALESCE(transactions.owner_person_id, accounts.owner_person_id) AS owner_person_id,
        transactions.owner_person_id AS entry_owner_person_id,
        accounts.owner_person_id AS account_owner_person_id,
        accounts.is_joint AS account_is_joint,
        transactions.currency,
        transactions.amount_minor
      FROM transactions
      INNER JOIN accounts ON accounts.id = transactions.account_id
      LEFT JOIN categories ON categories.id = transactions.category_id
      WHERE transactions.household_id = ?
        AND transactions.entry_type = 'expense'
        AND transactions.amount_minor > 0
        AND transactions.transaction_date BETWEEN date(?, ?) AND ?
        AND COALESCE(transactions.owner_person_id, accounts.owner_person_id) IN (?, ?)
        AND NOT EXISTS (
          SELECT 1 FROM split_expenses
          WHERE split_expenses.household_id = transactions.household_id
            AND split_expenses.linked_transaction_id = transactions.id
            AND split_expenses.deleted_at IS NULL
        )
      ORDER BY transactions.transaction_date DESC, transactions.id
      LIMIT ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.today, `-${days} days`, input.today, first.id, second.id, USUALLY_SHARED_POLICY.maxCandidates)
    .all<CandidateRow>();
  if (!candidateRows.results.length) {
    return { groups: [], entryCount: 0, shopCount: 0, refunds: await refundsRead };
  }

  const [groups, historyRows, refunds] = await Promise.all([
    loadSplitGroups(db),
    db
      .prepare(`${HISTORY_ROWS_SQL}
        WHERE transactions.household_id = ?
          AND transactions.entry_type = 'expense'
          AND transactions.transaction_date BETWEEN date(?, ?) AND ?
          AND COALESCE(transactions.owner_person_id, accounts.owner_person_id) IN (?, ?)
        ORDER BY transactions.transaction_date DESC, transactions.id
        LIMIT ?
      `)
      .bind(
        DEFAULT_HOUSEHOLD_ID,
        input.today,
        `-${SPLIT_SUGGESTION_POLICY.lookbackDays + days} days`,
        input.today,
        owners[0],
        owners[1],
        USUALLY_SHARED_POLICY.maxHistory
      )
      .all<HistoryRow>(),
    refundsRead
  ]);

  const candidates: UsuallySharedCandidate[] = candidateRows.results.map((row) => ({
    entryId: row.id,
    date: row.transaction_date,
    entryType: row.entry_type,
    description: row.description,
    categoryName: row.category_name,
    ownerPersonId: row.owner_person_id,
    payerPersonId: splitPayerForEntry({
      entryOwnerPersonId: row.entry_owner_person_id,
      walletOwnerPersonId: row.account_owner_person_id,
      walletIsJoint: Boolean(row.account_is_joint)
    }).payerPersonId,
    currency: normalizeSplitCurrency(row.currency),
    amountMinor: row.amount_minor
  }));
  const found = suggestUsuallyShared({
    candidates,
    history: historyRows.results.map(toHistoryEntry),
    groups: [
      // Non-group expenses take any currency; the sweep sets it per entry.
      { id: NON_GROUP_SPLIT_ID, name: "Non-group expenses", currency: "SGD" },
      ...groups.map((group) => ({ id: group.id, name: group.name, currency: group.currency }))
    ],
    sharePeople
  });
  return {
    groups: found,
    entryCount: found.reduce((sum, group) => sum + group.entries.length, 0),
    shopCount: found.length,
    refunds
  };
}

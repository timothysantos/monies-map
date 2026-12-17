// Import commit and rollback (H15d): writing an import batch (rows,
// statement checkpoints, reconciliation certificates and superseded-row
// snapshots) and rolling it back, restoring certified and superseded statement
// rows and linked splits and transfers. SQL order and idempotency are
// unchanged.
//
// Both commands are all-or-nothing: every read and check runs first, then
// the whole write (with its audit event and month refresh markers) commits
// as one db.batch(), which D1 runs as a single transaction. Only an import
// too large for one batch is staged (see commitImportStatements).

import {
  buildMonthlySnapshotRefreshMarkers,
  refreshMonthlySnapshotsAfterWrite
} from "./app-repository-snapshots";
import {
  buildImportRowHash,
  computeCheckpointLedgerBalanceMinor,
  extractTransactionDateHint,
  getSignedLedgerAmountMinor,
  getMonthEndDate,
  daysBetween,
  normalizeAccountOpeningBalanceMinor,
  normalizeDateString,
  normalizeDescriptionForMatch,
  normalizeStatementBalanceInputMinor,
  normalizeStatementDate
} from "./app-repository-helpers";
import { buildAuditEventStatement } from "./app-repository-audit";
import { buildImportFillInCandidatesStatement, isHabitFillInCandidateRow } from "./import-fill-in-candidates";
import {
  buildImportAccountMemoryStatements,
  hasImportAccountMemoryTable,
  type ImportAccountMemoryWrite
} from "./app-repository-import-account-memory";
import { buildDraftImportDiscardStatements, discardAbandonedDraftImports } from "./import-draft-cleanup";
import { buildWaitingFileImportedStatements } from "./waiting-file-statements";
import { buildImportWaitingTapClearStatements, buildWaitingTapRollbackStatements, fallbackStatementStart } from "./waiting-tap-statements";
import { getPreviewRowDateContext } from "./statement-row-matching";
import type { WaitingFileKind } from "./waiting-files";
import { assertLinkedSplitSettlementUnchanged, buildLinkedSplitAmountStatements, buildSplitRelinkStatements, type SqlCondition } from "./app-repository-splits";
import { assertImportDescriptionQuality } from "./import-description-quality";
import { loadClosedStatementPeriods, resolveActivityPostDate } from "./closed-statement-periods";
import {
  buildInvestmentValueCleanupStatement,
  buildInvestmentValueRollbackStatements,
  buildInvestmentValueSaveStatements,
  isInvestmentValueCheckpoint,
  readInvestmentValueSave
} from "./import-investment-values";
import {
  buildTransferLinkCleanupStatement,
  buildTransferLinkRollbackStatements,
  buildTransferLinkStatements,
  loadTransferLinkPlan,
  type TransferLinkPlan
} from "./import-transfer-links";
import { buildTripEventCarryStatements } from "./app-repository-trip-events";
import { buildUnlistedMoveRollbackRestore } from "./unlisted-entry-move-statements";
import { SplitSettlementLockedError } from "./split-settlement-lock";
import { buildIntakeFollowBackStatements, buildIntakeFollowStatements } from "./app-repository-assistant-intake-follow";
import { buildEstimateReopen, buildNoLongerListedEntryRemoval, buildNoLongerListedEntryRestore, findLaterNoLongerListedChange } from "./import-no-longer-listed-entries";
import { buildWrongCardDuplicateRemoval, buildWrongCardDuplicateRestore, hasLaterWrongCardRemovalCovering, hasLaterWrongCardTwinChange, type WrongCardRemovalRequest } from "./import-wrong-card-duplicates";
import { buildChargedAgainRemoval, buildChargedAgainRestore, hasLaterChargedAgainSurvivorChange, type ChargedAgainReplacementRequest } from "./import-charged-again";
import {
  assertStatementFixesMatchCertification,
  buildStatementFixCleanupStatement,
  buildStatementFixCommitStatements,
  buildStatementFixRollbackStatements,
  getCertificationLookupAccountId,
  loadRecordedStatementFixes,
  loadStatementFixPlan
} from "./import-statement-fixes";
import type {
  ImportPreviewRowDto,
  ImportPreviewStatementReconciliationDto,
  StatementCheckpointDraftDto,
  StatementFixDto
} from "../types/dto";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { classifyBankCharge } from "./bank-charges";
import { statementNoticesToJson } from "./statement-notices";
import { payNowEntryTime } from "../lib/paynow-reference";

// D1 applies its per-query limits (100 bound parameters, 100 KB of SQL,
// 30 s) to each statement in a batch and documents no statement-count limit,
// but Workers cap queries per invocation (1,000 on the paid plan). Commits up
// to this many statements run as one batch, which stays under that cap even
// if every statement in a batch counted separately.
const IMPORT_COMMIT_SINGLE_BATCH_STATEMENT_LIMIT = 500;
// Larger commits stage their new rows in chunks of this size, the size the
// April 2026 chunked commits proved on Cloudflare.
const IMPORT_COMMIT_STAGING_CHUNK_SIZE = 90;

type ImportCommitStatement = {
  statement: D1PreparedStatement;
  // "draft" creates the draft import (replacing an earlier attempt);
  // "staged" inserts a row that belongs only to the new import (an import row
  // or a new ledger entry), which ledger reads ignore while the import is a
  // draft; "final" is every change a reader can see. Only a staged commit
  // (commitImportStatements) runs the phases as separate batches.
  phase: "draft" | "staged" | "final";
};

// Ledger rows as the certificate check reads them, keyed by id so the
// commit's own pending changes can be applied before anything is written.
type CertificateLedgerRow = {
  id: string;
  import_id: string | null;
  bank_certification_status: string;
  account_id: string;
  cleared_date: string;
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  amount_minor: number;
};

// What a removed entry carries to the file row that replaces it:
// its split expenses and settle-ups (a split follows its entry's amount, so
// it moves to the final amount; one in a settled simplification or batch
// keeps its amount and is left unlinked for the person, as before, rather
// than refuse the whole statement), its category and its note (kept only
// when the statement row has none). Reads happen here, before the batch.
async function buildReplacedEntryCarryStatements(
  db: D1Database,
  // A person's own entry replaced by the bank's charge has no import, and
  // its carry runs only while its guarded removal did (`onlyIf`).
  replacements: Array<{ removedEntryId: string; removedImportId: string | null; survivorEntryId: string; row: ImportPreviewRowDto; onlyIf?: SqlCondition }>
) {
  const statements: D1PreparedStatement[] = [];
  for (const { removedEntryId, removedImportId, survivorEntryId, row, onlyIf } of replacements) {
    const guard = onlyIf ? ` AND ${onlyIf.sql}` : "";
    const guardBinds = onlyIf?.binds ?? [];
    const removed = await db
      .prepare("SELECT category_id, note FROM transactions WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, removedEntryId)
      .first<{ category_id: string | null; note: string | null }>();
    if (!removed) {
      continue;
    }
    const [splitExpenses, splitSettlements] = await Promise.all([
      db.prepare("SELECT id FROM split_expenses WHERE household_id = ? AND linked_transaction_id = ?").bind(DEFAULT_HOUSEHOLD_ID, removedEntryId).all<{ id: string }>(),
      db.prepare("SELECT id FROM split_settlements WHERE household_id = ? AND linked_transaction_id = ?").bind(DEFAULT_HOUSEHOLD_ID, removedEntryId).all<{ id: string }>()
    ]);
    try {
      // The links still point at the removed entry, a row of the earlier
      // export, which the relink treats as free to move.
      statements.push(...await buildSplitRelinkStatements(db, {
        entry: { id: survivorEntryId, amountMinor: row.amountMinor, currency: "SGD", entryType: row.entryType },
        splitExpenseIds: splitExpenses.results.map((split) => split.id),
        rolledBackImportId: removedImportId ?? "",
        subject: "linked entry",
        freedFromEntryId: removedEntryId,
        onlyIf
      }));
    } catch (error) {
      if (!(error instanceof SplitSettlementLockedError)) {
        throw error;
      }
    }
    for (const settlement of splitSettlements.results) {
      statements.push(db
        .prepare(`UPDATE split_settlements SET linked_transaction_id = ? WHERE household_id = ? AND id = ?${guard}`)
        .bind(survivorEntryId, DEFAULT_HOUSEHOLD_ID, settlement.id, ...guardBinds));
    }
    statements.push(db
      .prepare(`
        UPDATE transactions
        SET category_id = COALESCE(?, category_id),
            note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note END,
            updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ? AND id = ?${guard}
      `)
      .bind(removed.category_id, removed.note, DEFAULT_HOUSEHOLD_ID, survivorEntryId, ...guardBinds));
  }
  return statements;
}

function collectStatementSupersededLedgerRows(statementReconciliations: ImportPreviewStatementReconciliationDto[]) {
  const rowsById = new Map<string, {
    transactionId: string;
    importId: string;
    date: string;
    postedDate?: string;
    replacedByRowId?: string;
  }>();

  for (const reconciliation of statementReconciliations) {
    if (reconciliation.status !== "matched") {
      continue;
    }

    for (const row of reconciliation.supersededLedgerRows ?? []) {
      if (!row.transactionId || !row.importId || !row.date) {
        continue;
      }
      rowsById.set(row.transactionId, {
        transactionId: row.transactionId,
        importId: row.importId,
        date: row.date,
        ...(row.postedDate ? { postedDate: row.postedDate } : {}),
        ...(row.replacedByRowId ? { replacedByRowId: row.replacedByRowId } : {})
      });
    }
  }

  return Array.from(rowsById.values());
}

type SupersededLedgerRowSnapshot = {
  transaction: {
    id: string;
    import_id: string | null;
    import_row_id: string | null;
    account_id: string;
    transaction_date: string;
    post_date: string | null;
    description: string;
    amount_minor: number;
    currency: string;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    category_id: string | null;
    owner_person_id: string | null;
    offsets_category: number;
    note: string | null;
    transfer_group_id: string | null;
  };
  splitExpenseLinks: Array<{
    id: string;
  }>;
  splitSettlementLinks: Array<{
    id: string;
  }>;
};

// The bank facts a current-activity promotion overwrites on a manual entry,
// as they were before it. Stored on the promoting import row so rolling back
// the import puts the manual entry back.
type PromotedEntrySnapshot = {
  transaction: {
    id: string;
    import_id: string | null;
    import_row_id: string | null;
    post_date: string | null;
    description: string;
    amount_minor: number;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    updated_at: string;
  };
};

type CertifiedLedgerRowSnapshot = {
  transaction: {
    id: string;
    import_id: string | null;
    import_row_id: string | null;
    account_id: string;
    transaction_date: string;
    post_date: string | null;
    description: string;
    amount_minor: number;
    currency: string;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
  };
};

async function buildSupersededLedgerRowSnapshots(
  db: D1Database,
  supersededLedgerRows: Array<{
    transactionId: string;
    importId: string;
    date: string;
    postedDate?: string;
    description: string;
    amountMinor: number;
    signedAmountMinor: number;
    accountName: string;
  }>
) {
  if (!supersededLedgerRows.length) {
    return [];
  }

  const transactionIds = [...new Set(supersededLedgerRows.map((row) => row.transactionId))];
  const importIds = [...new Set(supersededLedgerRows.map((row) => row.importId))];
  const placeholders = transactionIds.map(() => "?").join(", ");
  const importPlaceholders = importIds.map(() => "?").join(", ");
  const [transactions, splitExpenses, splitSettlements, importRows, accountRows, categoryRows] = await Promise.all([
    db
      .prepare(`
        SELECT
          id,
          import_id,
          import_row_id,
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
          transfer_group_id
        FROM transactions
        WHERE household_id = ?
          AND id IN (${placeholders})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...transactionIds)
      .all<SupersededLedgerRowSnapshot["transaction"]>(),
    db
      .prepare(`
        SELECT id, linked_transaction_id
        FROM split_expenses
        WHERE household_id = ?
          AND linked_transaction_id IN (${placeholders})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...transactionIds)
      .all<{ id: string; linked_transaction_id: string | null }>(),
    db
      .prepare(`
        SELECT id, linked_transaction_id
        FROM split_settlements
        WHERE household_id = ?
          AND linked_transaction_id IN (${placeholders})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...transactionIds)
      .all<{ id: string; linked_transaction_id: string | null }>(),
    db
      .prepare(`
        SELECT
          id,
          import_id,
          assigned_account_id,
          raw_row_json
        FROM import_rows
        WHERE import_id IN (${importPlaceholders})
      `)
      .bind(...importIds)
      .all<{
        id: string;
        import_id: string;
        assigned_account_id: string | null;
        raw_row_json: string;
      }>(),
    db
      .prepare(`
        SELECT id, account_name, owner_person_id
        FROM accounts
        WHERE household_id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; account_name: string; owner_person_id: string | null }>(),
    db
      .prepare(`
        SELECT id, name
        FROM categories
        WHERE household_id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; name: string }>()
  ]);

  const accountById = new Map(accountRows.results.map((account) => [account.id, account]));
  const categoryIdByName = new Map(categoryRows.results.map((category) => [category.name, category.id]));
  const importRowsByImportId = new Map<string, Array<{
    id: string;
    import_id: string;
    assigned_account_id: string | null;
    raw_row_json: string;
  }>>();
  for (const row of importRows.results) {
    const current = importRowsByImportId.get(row.import_id) ?? [];
    current.push(row);
    importRowsByImportId.set(row.import_id, current);
  }

  const transactionSnapshotById = new Map<string, SupersededLedgerRowSnapshot>();
  for (const transaction of transactions.results) {
    transactionSnapshotById.set(transaction.id, {
      transaction,
      splitExpenseLinks: [],
      splitSettlementLinks: []
    });
  }

  const splitExpenseLinksByTransactionId = new Map<string, SupersededLedgerRowSnapshot["splitExpenseLinks"]>();
  for (const row of splitExpenses.results) {
    if (!row.linked_transaction_id) {
      continue;
    }
    const current = splitExpenseLinksByTransactionId.get(row.linked_transaction_id) ?? [];
    current.push({ id: row.id });
    splitExpenseLinksByTransactionId.set(row.linked_transaction_id, current);
  }

  const splitSettlementLinksByTransactionId = new Map<string, SupersededLedgerRowSnapshot["splitSettlementLinks"]>();
  for (const row of splitSettlements.results) {
    if (!row.linked_transaction_id) {
      continue;
    }
    const current = splitSettlementLinksByTransactionId.get(row.linked_transaction_id) ?? [];
    current.push({ id: row.id });
    splitSettlementLinksByTransactionId.set(row.linked_transaction_id, current);
  }

  const snapshots = supersededLedgerRows
    .map((row) => {
      const directSnapshot = transactionSnapshotById.get(row.transactionId);
      if (directSnapshot) {
        return {
          ...directSnapshot,
          splitExpenseLinks: splitExpenseLinksByTransactionId.get(row.transactionId) ?? [],
          splitSettlementLinks: splitSettlementLinksByTransactionId.get(row.transactionId) ?? []
        };
      }

      const candidates = importRowsByImportId.get(row.importId) ?? [];
      const candidate = candidates.find((item) => {
        try {
          const rawRow = JSON.parse(item.raw_row_json) as Record<string, unknown>;
          const rawDescription = typeof rawRow.description === "string" ? rawRow.description : "";
          const rawAmountMinor = readSignedMinorFromRawImportRow(rawRow);
          const rawDate = normalizeDateString(
            typeof rawRow.date === "string"
              ? rawRow.date
              : typeof rawRow.transactionDate === "string"
                ? rawRow.transactionDate
                : ""
          );
          return Boolean(
            rawDescription
            && rawAmountMinor != null
            && rawDate
            && normalizeDescriptionForMatch(rawDescription) === normalizeDescriptionForMatch(row.description)
            && rawAmountMinor === row.signedAmountMinor
            && rawDate === row.date
          );
        } catch {
          return false;
        }
      });

      if (!candidate) {
        return null;
      }

      let rawRow: Record<string, unknown> = {};
      try {
        rawRow = JSON.parse(candidate.raw_row_json) as Record<string, unknown>;
      } catch {
        rawRow = {};
      }

      const rawDescription = typeof rawRow.description === "string" ? rawRow.description : row.description;
      const rawAmountMinor = readSignedMinorFromRawImportRow(rawRow);
      const normalizedDate = normalizeDateString(
        typeof rawRow.date === "string"
          ? rawRow.date
          : typeof rawRow.transactionDate === "string"
            ? rawRow.transactionDate
            : row.date
      ) ?? row.date;
      const rawEntryType = typeof rawRow.type === "string" ? rawRow.type.toLowerCase() : undefined;
      const rawTransferDirection = typeof rawRow.transferDirection === "string"
        ? rawRow.transferDirection.toLowerCase()
        : typeof rawRow.transfer_direction === "string"
          ? rawRow.transfer_direction.toLowerCase()
          : undefined;
      const account = candidate.assigned_account_id ? accountById.get(candidate.assigned_account_id) : undefined;
      const categoryName = typeof rawRow.category === "string"
        ? rawRow.category
        : typeof rawRow.categoryName === "string"
          ? rawRow.categoryName
          : undefined;

      return {
        transaction: {
          id: row.transactionId,
          import_id: candidate.import_id,
          import_row_id: candidate.id,
          account_id: candidate.assigned_account_id ?? account?.id ?? accountById.values().next().value?.id ?? "",
          transaction_date: normalizedDate,
          post_date: normalizedDate,
          description: rawDescription,
          amount_minor: rawAmountMinor == null ? Math.abs(row.signedAmountMinor) : Math.abs(rawAmountMinor),
          currency: "SGD",
          entry_type: (rawEntryType === "income" || rawEntryType === "transfer" ? rawEntryType : "expense") as "expense" | "income" | "transfer",
          transfer_direction: rawTransferDirection === "in" || rawTransferDirection === "out" ? rawTransferDirection : null,
          category_id: categoryName ? (categoryIdByName.get(categoryName) ?? null) : null,
          owner_person_id: account?.owner_person_id ?? null,
          offsets_category: 0,
          note: typeof rawRow.note === "string" ? rawRow.note : null,
          transfer_group_id: null
        },
        splitExpenseLinks: [],
        splitSettlementLinks: []
      };
    })
    .filter((item): item is SupersededLedgerRowSnapshot => Boolean(item))
    .map((snapshot) => ({
      ...snapshot,
      splitExpenseLinks: splitExpenseLinksByTransactionId.get(snapshot.transaction.id) ?? [],
      splitSettlementLinks: splitSettlementLinksByTransactionId.get(snapshot.transaction.id) ?? []
    }));
  return snapshots;
}

export async function commitImportBatch(
  db: D1Database,
  input: {
    sourceLabel: string;
    sourceType?: "csv" | "pdf" | "manual";
    parserKey?: string;
    rows: ImportPreviewRowDto[];
    statementControlRows?: ImportPreviewRowDto[];
    statementReconciliations?: ImportPreviewStatementReconciliationDto[];
    statementCheckpoints?: StatementCheckpointDraftDto[];
    // Fixes the user approved in the statement check; written in this batch.
    statementFixes?: StatementFixDto[];
    // Activity exports: the entries the bank no longer lists that the user
    // did not keep (preview's noLongerListedEntries).
    noLongerListedEntries?: Array<{ transactionId: string; importId: string; replacedByRowId?: string }>;
    // Activity exports: the estimates whose row the bank no longer lists that
    // the user did not link to a row (preview's unlistedEstimates).
    reopenedEstimates?: Array<{ transactionId: string; importId: string }>;
    // Activity exports: the Apple Pay entries the user confirmed removing
    // because the same purchase is a bank row on another card (preview's
    // wrongCardDuplicates), with every row of the file as previewed so the
    // checks run again on the same facts.
    wrongCardDuplicates?: WrongCardRemovalRequest[];
    reviewedRows?: ImportPreviewRowDto[];
    // Activity exports and statements: the person's own entries they chose
    // to replace with the bank's charge (preview's chargedAgainEntries).
    chargedAgainReplacements?: ChargedAgainReplacementRequest[];
    note?: string;
    // The waiting file the rows were read from (DOMAIN.md "Waiting File"),
    // already read by the caller: it is deleted in this commit's batch.
    waitingFile?: { id: string; fileKind: WaitingFileKind };
    // Which account each kind of file in this import went to (DOMAIN.md
    // "Remembered Account"), already checked by readImportAccountMemoryWrites.
    accountMemory?: ImportAccountMemoryWrite[];
  }
) {
  const importId = await buildImportCommitId(input);
  const monthsToRecalculate = new Set<string>();
  const isOfficialStatementImport = input.sourceType === "pdf";

  const existingImport = await db
    .prepare("SELECT status FROM imports WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .first<{ status: string }>();

  if (existingImport?.status === "completed") {
    return { importId, created: false, importedRows: input.rows.length };
  }

  const commitStatements: ImportCommitStatement[] = [];
  const draft = (statement: D1PreparedStatement) => commitStatements.push({ statement, phase: "draft" });
  const stage = (statement: D1PreparedStatement) => commitStatements.push({ statement, phase: "staged" });
  const write = (statement: D1PreparedStatement) => commitStatements.push({ statement, phase: "final" });

  // A draft (an interrupted staged commit) or a rolled-back attempt of the
  // same file is replaced by this commit.
  const replacesEarlierAttempt = existingImport?.status === "draft" || existingImport?.status === "rolled_back";
  if (replacesEarlierAttempt) {
    for (const statement of await buildImportBatchCleanupStatements(db, importId)) {
      draft(statement);
    }
    draft(db
      .prepare("DELETE FROM imports WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, importId));
  }

  draft(db
    .prepare(`
      INSERT INTO imports (
        id, household_id, source_type, source_label, parser_key, imported_at, status, note
      ) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 'draft', ?)
    `)
    .bind(importId, DEFAULT_HOUSEHOLD_ID, input.sourceType ?? "csv", input.sourceLabel, input.parserKey ?? "generic_csv", input.note ?? null));

  const accountMemory = input.accountMemory ?? [];
  const [accountRows, categoryRows, personRows, canRememberAccounts] = await Promise.all([
    db
      .prepare("SELECT id, account_name, account_kind, owner_person_id, opening_balance_minor, is_active FROM accounts WHERE household_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; account_name: string; account_kind: string; owner_person_id: string | null; opening_balance_minor: number; is_active: number }>(),
    db
      .prepare("SELECT id, name FROM categories WHERE household_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; name: string }>(),
    db
      .prepare("SELECT id, display_name FROM people WHERE household_id = ? ORDER BY created_at")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; display_name: string }>(),
    accountMemory.length ? hasImportAccountMemoryTable(db) : Promise.resolve(false)
  ]);
  const accountsById = new Map(accountRows.results.map((account) => [account.id, account]));
  const accountRowsByName = new Map<string, typeof accountRows.results>();
  for (const account of accountRows.results) {
    const current = accountRowsByName.get(account.account_name) ?? [];
    current.push(account);
    accountRowsByName.set(account.account_name, current);
  }
  const categoryIdsByName = new Map(categoryRows.results.map((category) => [category.name, category.id]));
  // An investment statement's value is saved apart from the bank balance
  // checkpoints: it is never certified, reconciled or part of the statement
  // chain, so everything below that reads checkpoints sees only the others.
  const valueCheckpoints = (input.statementCheckpoints ?? []).filter(isInvestmentValueCheckpoint);
  const balanceCheckpoints = (input.statementCheckpoints ?? []).filter((checkpoint) => !isInvestmentValueCheckpoint(checkpoint));
  const statementFixPlan = await loadStatementFixPlan(db, {
    fixes: input.statementFixes ?? [],
    sourceType: input.sourceType ?? "csv",
    statementCards: balanceCheckpoints.flatMap((checkpoint) => {
      const account = resolveImportCheckpointAccount(accountsById, accountRowsByName, checkpoint, input.statementControlRows ?? input.rows);
      return account ? [{
        accountId: account.id,
        checkpointMonth: checkpoint.checkpointMonth,
        endDate: normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth)
      }] : [];
    })
  });
  // An activity row inside a confirmed statement's cycle posts after it.
  const closedStatementPeriods = isOfficialStatementImport ? [] : await loadClosedStatementPeriods(db);
  const certifiedEntryIds = new Set<string>();
  const personIdsByName = new Map(personRows.results.map((person) => [person.display_name, person.id]));
  const supersededLedgerRows = collectStatementSupersededLedgerRows(input.statementReconciliations ?? []);
  const certifiedLedgerRowsByAccountId = new Map<string, CertifiedLedgerRowSnapshot[]>();
  // What this commit will do to the ledger, so the statement certificate can
  // be computed before anything is written.
  const pendingLedger = {
    deletedIds: new Set<string>(),
    upserts: new Map<string, Omit<CertificateLedgerRow, "import_id" | "bank_certification_status">>()
  };
  const savesCertificates = isOfficialStatementImport && balanceCheckpoints.length > 0;
  // Statement rows paired with a bank entry already in the ledger, checked
  // now against the ledger as it is.
  const transferLinkPlans = new Map<string, TransferLinkPlan>();
  // A clear pair (a card payment and the bank payment it came from) is linked
  // only while its row is ticked; an investment statement's pair always is.
  for (const row of input.rows) {
    if (!row.transferMatch || row.transferMatchDeclined || row.commitStatus === "skipped" || row.commitStatus === "needs_review") {
      continue;
    }
    const isClearPair = row.transferMatch.basis === "clear_pair";
    const account = resolveImportAccount(accountsById, accountRowsByName, row.accountId, row.accountName);
    if (!account || row.entryType !== "transfer" || !row.transferDirection || (isClearPair ? account.account_kind === "investment" : account.account_kind !== "investment")) {
      throw new Error(isClearPair
        ? "A clear pair can only link a transfer between two of your own accounts."
        : "A statement row can only be paired with a bank entry when it moves money in or out of an investment account.");
    }
    transferLinkPlans.set(row.rowId, await loadTransferLinkPlan(db, {
      match: row.transferMatch,
      rowAccountId: account.id,
      rowAmountMinor: row.amountMinor,
      rowDirection: row.transferDirection,
      rowDate: row.date
    }));
  }
  // The values to save, checked before anything is written.
  const investmentValueSaves = valueCheckpoints.map((checkpoint) => {
    const account = resolveImportCheckpointAccount(accountsById, accountRowsByName, checkpoint, input.statementControlRows ?? input.rows);
    if (!account) {
      throw new Error(`Unknown checkpoint account: ${checkpoint.accountName}`);
    }
    if (account.account_kind !== "investment") {
      throw new Error(`${account.account_name} is not an investment account, so it cannot take an investment statement. Choose or create an investment account.`);
    }
    return readInvestmentValueSave(account.id, checkpoint);
  });
  // Snapshots of the rows a statement supersedes, taken before the commit
  // deletes them so a rollback can restore them as they were.
  const supersededSnapshotsByReconciliation = new Map<ImportPreviewStatementReconciliationDto, SupersededLedgerRowSnapshot[]>();
  if (savesCertificates) {
    for (const reconciliation of input.statementReconciliations ?? []) {
      if (reconciliation.supersededLedgerRows?.length) {
        supersededSnapshotsByReconciliation.set(reconciliation, await buildSupersededLedgerRowSnapshots(db, reconciliation.supersededLedgerRows));
      }
    }
  }
  // An earlier attempt's rows are removed by this commit, so they are not
  // part of the ledger the certificate checks.
  const certificateLedgerRows = savesCertificates
    ? (await loadCertificateLedgerRows(db)).filter((row) => !replacesEarlierAttempt || row.import_id !== importId)
    : [];
  const certificateLedgerRowsById = new Map(certificateLedgerRows.map((row) => [row.id, row]));

  for (const row of supersededLedgerRows) {
    write(db
      .prepare("UPDATE split_expenses SET linked_transaction_id = NULL WHERE household_id = ? AND linked_transaction_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, row.transactionId));
    write(db
      .prepare("UPDATE split_settlements SET linked_transaction_id = NULL WHERE household_id = ? AND linked_transaction_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, row.transactionId));
    write(db
      .prepare(`
        DELETE FROM transactions
        WHERE household_id = ?
          AND id = ?
          AND import_id = ?
          AND bank_certification_status = 'provisional'
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, row.transactionId, row.importId));
    const ledgerRow = certificateLedgerRowsById.get(row.transactionId);
    if (ledgerRow?.import_id === row.importId && ledgerRow.bank_certification_status === "provisional") {
      pendingLedger.deletedIds.add(row.transactionId);
    }
    monthsToRecalculate.add(row.date.slice(0, 7));
    if (row.postedDate) {
      monthsToRecalculate.add(row.postedDate.slice(0, 7));
    }
  }

  if (!isOfficialStatementImport && input.noLongerListedEntries?.length) {
    const removal = await buildNoLongerListedEntryRemoval(db, importId, input.noLongerListedEntries);
    removal.statements.forEach(write);
    removal.months.forEach((month) => monthsToRecalculate.add(month));
  }
  // A wrong-card twin that is a row of this file gets its entry's id now,
  // so the removal can keep it for the rollback's check.
  const plannedTwinTransactionIdByRowId = new Map<string, string>();
  if (!isOfficialStatementImport && input.wrongCardDuplicates?.length) {
    for (const request of input.wrongCardDuplicates) {
      if (request.twinKind === "this_file" && !plannedTwinTransactionIdByRowId.has(request.twinId)) {
        plannedTwinTransactionIdByRowId.set(request.twinId, `txn-${crypto.randomUUID()}`);
      }
    }
    const removal = await buildWrongCardDuplicateRemoval(db, importId, {
      requests: input.wrongCardDuplicates,
      reviewedRows: input.reviewedRows ?? input.rows,
      committedRows: input.rows,
      sourceLabel: input.sourceLabel,
      twinTransactionIdFor: (request) => request.twinKind === "ledger" ? request.twinId : plannedTwinTransactionIdByRowId.get(request.twinId)!
    });
    removal.statements.forEach(write);
    removal.months.forEach((month) => monthsToRecalculate.add(month));
  }
  if (!isOfficialStatementImport && input.reopenedEstimates?.length) {
    const reopen = await buildEstimateReopen(db, importId, {
      estimates: input.reopenedEstimates,
      linkedTransactionIds: new Set(input.rows.flatMap((row) => row.reconciliationTargetTransactionId ? [row.reconciliationTargetTransactionId] : []))
    });
    reopen.statements.forEach(write);
    reopen.months.forEach((month) => monthsToRecalculate.add(month));
  }

  // Before the rows: a moved entry must be on its statement card when its
  // certification (guarded by account) runs later in this batch.
  const statementFixWrites = buildStatementFixCommitStatements(db, {
    plan: statementFixPlan,
    importId,
    sourceLabel: input.sourceLabel,
    accountNamesById: new Map(accountRows.results.map((account) => [account.id, account.account_name]))
  });
  for (const statement of statementFixWrites.statements) {
    write(statement);
  }
  for (const month of statementFixWrites.months) {
    monthsToRecalculate.add(month);
  }
  for (const fix of statementFixPlan.defersByEntryId.values()) {
    const entry = statementFixPlan.entriesById.get(fix.entryId)!;
    pendingLedger.upserts.set(entry.id, {
      id: entry.id,
      account_id: entry.account_id,
      cleared_date: fix.postDate,
      entry_type: entry.entry_type,
      transfer_direction: entry.transfer_direction,
      amount_minor: Number(entry.amount_minor)
    });
  }

  // The transaction each new row becomes, for a wrong-card twin's trip below.
  const insertedTransactionIdByRowId = new Map<string, string>();
  // The entries this commit's own inserts create that habits may fill in
  // after it is saved (ask-import-fill-in.ts): expenses filed in a catch-all
  // category the person did not choose. An entry that takes over what the
  // person added to an entry it replaces is not one. Recorded in this
  // commit's batch; the fill-in runs as its own request.
  const habitFillInCandidateIds = new Set<string>();
  const usedPlannedRowIds = new Set<string>();
  for (const row of input.rows) {
    assertImportDescriptionQuality(row.description, row.rowIndex);

    const rowId = `import-row-${crypto.randomUUID()}`;
    // A planned id is used once: a second row with the same row id gets its own.
    const plannedTransactionId = usedPlannedRowIds.has(row.rowId) ? undefined : plannedTwinTransactionIdByRowId.get(row.rowId);
    usedPlannedRowIds.add(row.rowId);
    const transactionId = plannedTransactionId ?? `txn-${crypto.randomUUID()}`;
    const account = resolveImportAccount(accountsById, accountRowsByName, row.accountId, row.accountName);
    const accountId = account?.id ?? null;

    if (!account || !accountId) {
      throw new Error(`Unknown account: ${row.accountName ?? "Unassigned"}`);
    }

    const categoryName = row.entryType === "transfer" ? "Transfer" : row.categoryName;
    const categoryId = categoryName ? categoryIdsByName.get(categoryName) : null;
    if (!categoryId) {
      throw new Error(`Unknown category: ${categoryName ?? "Unassigned"}`);
    }

    const directOwnerId = row.ownerName
      ? personIdsByName.get(row.ownerName)
      : account.owner_person_id;
    if (row.ownerName && !directOwnerId) {
      throw new Error(`Unknown owner: ${row.ownerName ?? "Unassigned"}`);
    }

    const targetLookupAccountId = getCertificationLookupAccountId(statementFixPlan, row.reconciliationTargetTransactionId, accountId);
    const reconciliationTarget = row.reconciliationTargetTransactionId
      ? await db
        .prepare(`
          SELECT id, transaction_date, import_id, import_row_id, post_date, description,
            amount_minor, entry_type, transfer_direction, updated_at, original_currency
          FROM transactions
          WHERE household_id = ?
            AND id = ?
            AND account_id = ?
            AND bank_certification_status = 'provisional'
        `)
        .bind(DEFAULT_HOUSEHOLD_ID, row.reconciliationTargetTransactionId, targetLookupAccountId)
        .first<PromotedEntrySnapshot["transaction"] & { transaction_date: string; original_currency: string | null }>()
      : null;

    if (row.reconciliationTargetTransactionId && !reconciliationTarget) {
      throw new Error("Reconciliation target is no longer available. Refresh the import preview and try again.");
    }

    const promotedEntrySnapshot: PromotedEntrySnapshot | null = reconciliationTarget && !isOfficialStatementImport
      ? {
        transaction: {
          id: reconciliationTarget.id,
          import_id: reconciliationTarget.import_id,
          import_row_id: reconciliationTarget.import_row_id,
          post_date: reconciliationTarget.post_date,
          description: reconciliationTarget.description,
          amount_minor: reconciliationTarget.amount_minor,
          entry_type: reconciliationTarget.entry_type,
          transfer_direction: reconciliationTarget.transfer_direction,
          updated_at: reconciliationTarget.updated_at
        }
      }
      : null;

    stage(db
      .prepare(`
        INSERT INTO import_rows (
          id, import_id, row_index, assigned_account_id, raw_row_json, normalized_hash, status,
          promoted_entry_snapshot_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'imported', ?)
      `)
      .bind(
        rowId,
        importId,
        row.rowIndex,
        accountId,
        JSON.stringify(row.rawRow),
        buildImportRowHash(row),
        promotedEntrySnapshot ? JSON.stringify(promotedEntrySnapshot) : null
      ));

    if (reconciliationTarget && !isOfficialStatementImport) {
      // A foreign currency estimate stays open until its statement: a later
      // export updates the interim amount an earlier export set, and the
      // snapshot keeps that export's link for the rollback.
      if (reconciliationTarget.import_id && !reconciliationTarget.original_currency) {
        throw new Error("Current-activity reconciliation target is no longer manual. Refresh the import preview and try again.");
      }

      // Promotion fills the bank-cleared lane only. The ledger event date
      // stays pinned to the original manual or split-entered intent date.
      const promotedPostDate = resolveActivityPostDate(closedStatementPeriods, accountId, row.date);

      write(db
        .prepare(`
          UPDATE transactions
          SET import_id = ?,
            import_row_id = ?,
            post_date = ?,
            description = ?,
            amount_minor = ?,
            entry_type = ?,
            transfer_direction = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE household_id = ?
            AND id = ?
            AND account_id = ?
            AND COALESCE(import_id, '') = ?
            AND bank_certification_status = 'provisional'
        `)
        .bind(
          importId,
          rowId,
          promotedPostDate,
          row.description,
          row.amountMinor,
          row.entryType,
          row.transferDirection ?? null,
          DEFAULT_HOUSEHOLD_ID,
          reconciliationTarget.id,
          accountId,
          reconciliationTarget.import_id ?? ""
        ));
      monthsToRecalculate.add(reconciliationTarget.transaction_date.slice(0, 7));
      continue;
    }

    if (reconciliationTarget) {
      // Official statements own bank facts. Preserve user annotations by not
      // touching category, note, ownership, splits, or transfer links here.
      const promotedPostDate = row.date;
      const promotedEventDate = resolveImportPreviewEventDate(row);
      const certifiedRowSnapshot = await db
        .prepare(`
          SELECT
            id,
            import_id,
            import_row_id,
            account_id,
            transaction_date,
            post_date,
            description,
            amount_minor,
            currency,
            entry_type,
            transfer_direction
          FROM transactions
          WHERE household_id = ?
            AND id = ?
            AND account_id = ?
        `)
        .bind(DEFAULT_HOUSEHOLD_ID, reconciliationTarget.id, targetLookupAccountId)
        .first<CertifiedLedgerRowSnapshot["transaction"]>();
      certifiedEntryIds.add(reconciliationTarget.id);

      if (certifiedRowSnapshot) {
        const currentSnapshots = certifiedLedgerRowsByAccountId.get(accountId) ?? [];
        currentSnapshots.push({ transaction: certifiedRowSnapshot });
        certifiedLedgerRowsByAccountId.set(accountId, currentSnapshots);
      }

      write(db
        .prepare(`
          UPDATE transactions
          SET transaction_date = ?,
            post_date = ?,
            description = ?,
            amount_minor = ?,
            entry_type = ?,
            transfer_direction = ?,
            bank_certification_status = 'statement_certified',
            statement_certified_import_id = ?,
            statement_certified_import_row_id = ?,
            statement_certified_at = CURRENT_TIMESTAMP,
            statement_certified_previous_import_id = import_id,
            statement_certified_previous_import_row_id = import_row_id,
            statement_certified_previous_transaction_date = transaction_date,
            statement_certified_previous_post_date = post_date,
            statement_certified_previous_description = description,
            statement_certified_previous_amount_minor = amount_minor,
            statement_certified_previous_entry_type = entry_type,
            statement_certified_previous_transfer_direction = transfer_direction,
            updated_at = CURRENT_TIMESTAMP
          WHERE household_id = ?
            AND id = ?
            AND account_id = ?
            AND bank_certification_status = 'provisional'
        `)
        .bind(
          promotedEventDate,
          promotedPostDate,
          row.description,
          row.amountMinor,
          row.entryType,
          row.transferDirection ?? null,
          importId,
          rowId,
          DEFAULT_HOUSEHOLD_ID,
          reconciliationTarget.id,
          accountId
        ));
      pendingLedger.upserts.set(reconciliationTarget.id, {
        id: reconciliationTarget.id,
        account_id: accountId,
        cleared_date: promotedPostDate,
        entry_type: row.entryType,
        transfer_direction: row.transferDirection ?? null,
        amount_minor: row.amountMinor
      });
      monthsToRecalculate.add(reconciliationTarget.transaction_date.slice(0, 7));
      monthsToRecalculate.add(promotedEventDate.slice(0, 7));
      continue;
    }

    // Imported rows can carry both lanes: a true event date hint plus the
    // bank's posted date. When no hint exists, both lanes collapse to the
    // same day.
    const importedEventDate = resolveImportPreviewEventDate(row);
    const storedPostDate = resolveActivityPostDate(closedStatementPeriods, accountId, row.date);

    insertedTransactionIdByRowId.set(row.rowId, transactionId);
    // A row the person filed "as before", or whose category they chose in
    // review, carries their own answer.
    if (isHabitFillInCandidateRow(row, categoryName)) {
      habitFillInCandidateIds.add(transactionId);
    }
    stage(db
      .prepare(`
        INSERT INTO transactions (
          id, household_id, import_id, import_row_id, account_id, transaction_date,
          post_date,
          description, amount_minor, currency, entry_type, transfer_direction,
          category_id, owner_person_id, offsets_category, note,
          bank_certification_status, statement_certified_import_id, statement_certified_import_row_id, statement_certified_at,
          transaction_time
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SGD', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        transactionId,
        DEFAULT_HOUSEHOLD_ID,
        importId,
        rowId,
        accountId,
        importedEventDate,
        storedPostDate,
        row.description,
        row.amountMinor,
        row.entryType,
        row.transferDirection ?? null,
        categoryId,
        directOwnerId ?? null,
        offsetsFeesCategory(row) ? 1 : 0,
        row.note ?? null,
        isOfficialStatementImport ? "statement_certified" : "provisional",
        isOfficialStatementImport ? importId : null,
        isOfficialStatementImport ? rowId : null,
        isOfficialStatementImport ? new Date().toISOString() : null,
        // A UOB PayNow-FAST line names the moment of the purchase; any other
        // bank row has no time of day (paynow-reference.ts).
        payNowEntryTime(row.description, importedEventDate)
      ));
    pendingLedger.upserts.set(transactionId, {
      id: transactionId,
      account_id: accountId,
      cleared_date: storedPostDate,
      entry_type: row.entryType,
      transfer_direction: row.transferDirection ?? null,
      amount_minor: row.amountMinor
    });

    monthsToRecalculate.add(row.date.slice(0, 7));
    monthsToRecalculate.add(storedPostDate.slice(0, 7));

    // A statement row paired with its bank entry becomes one transfer with it.
    const linkPlan = transferLinkPlans.get(row.rowId);
    if (linkPlan) {
      const transferCategoryId = categoryIdsByName.get("Transfer");
      if (!transferCategoryId) {
        throw new Error("Transfer category not found");
      }
      for (const statement of buildTransferLinkStatements(db, {
        importId,
        plan: linkPlan,
        rowTransactionId: transactionId,
        rowDirection: row.transferDirection!,
        transferCategoryId,
        sourceLabel: input.sourceLabel
      })) {
        write(statement);
      }
      monthsToRecalculate.add(linkPlan.counterpart.transaction_date.slice(0, 7));
    }
  }
  assertStatementFixesMatchCertification(statementFixPlan, certifiedEntryIds);

  // A removed wrong-card Apple Pay copy's trip or event moves to its twin
  // (the bank's row in the ledger or in this file), after the twin's insert.
  if (!isOfficialStatementImport && input.wrongCardDuplicates?.length) {
    // A twin row of this file must have become the entry the removal kept.
    if ([...plannedTwinTransactionIdByRowId].some(([rowId, transactionId]) => insertedTransactionIdByRowId.get(rowId) !== transactionId)) {
      throw new Error("A purchase you chose to remove has changed since the preview. Refresh the import preview and try again.");
    }
    const survivors = input.wrongCardDuplicates.flatMap((request) => {
      const survivorEntryId = request.twinKind === "ledger" ? request.twinId : insertedTransactionIdByRowId.get(request.twinId);
      return survivorEntryId ? [{ removedEntryId: request.transactionId, survivorEntryId }] : [];
    });
    survivors.forEach(({ survivorEntryId }) => habitFillInCandidateIds.delete(survivorEntryId));
    const carry = await buildTripEventCarryStatements(db, survivors);
    carry.forEach(write);
    // A purchase another app sent for a removed copy follows it to its twin,
    // after the trip carry and the removal, in this same batch.
    (await buildIntakeFollowStatements(db, survivors)).forEach(write);
  }

  // The person's own entries replaced by the bank's charge (charged again
  // at a different amount): removed after the row's insert, and handed to
  // the carry below with the removed export entries.
  const chargedAgain = await buildChargedAgainRemoval(db, importId, {
    requests: input.chargedAgainReplacements ?? [],
    committedRows: input.rows,
    survivorIdByRowId: insertedTransactionIdByRowId,
    sourceLabel: input.sourceLabel
  });
  chargedAgain.statements.forEach(write);
  chargedAgain.months.forEach((month) => monthsToRecalculate.add(month));
  for (const pair of chargedAgain.pairs) {
    if (certificateLedgerRowsById.has(pair.removedEntryId)) {
      pendingLedger.deletedIds.add(pair.removedEntryId);
    }
  }

  // An entry this import removes (one a statement supersedes, or one an
  // export no longer lists) that is the same purchase as a new row of this
  // file (the preview's replacedByRowId: a charge at its final amount) hands
  // that row what the person added to it, after the row's insert and the
  // entry's removal, in this same batch (import-replacement-rows.ts).
  {
    const rowsById = new Map(input.rows.map((row) => [row.rowId, row]));
    const removedEntries = isOfficialStatementImport ? supersededLedgerRows : (input.noLongerListedEntries ?? []);
    const replacements: Array<{ removedEntryId: string; removedImportId: string | null; survivorEntryId: string; row: ImportPreviewRowDto }> = removedEntries.flatMap((removed) => {
      const row = removed.replacedByRowId ? rowsById.get(removed.replacedByRowId) : undefined;
      const survivorEntryId = removed.replacedByRowId ? insertedTransactionIdByRowId.get(removed.replacedByRowId) : undefined;
      return row && survivorEntryId ? [{ removedEntryId: removed.transactionId, removedImportId: removed.importId, survivorEntryId, row }] : [];
    });
    // Each carry runs only while its entry's guarded removal did.
    const chargedAgainReplacements = chargedAgain.pairs.flatMap((pair) => {
      const survivorEntryId = insertedTransactionIdByRowId.get(pair.row.rowId);
      return survivorEntryId ? [{ removedEntryId: pair.removedEntryId, removedImportId: null, survivorEntryId, row: pair.row, onlyIf: pair.onlyIf }] : [];
    });
    if (chargedAgainReplacements.length !== chargedAgain.pairs.length) {
      throw new Error("An entry you chose to replace with the bank's charge has changed since the preview. Refresh the import preview and try again.");
    }
    [...replacements, ...chargedAgainReplacements].forEach(({ survivorEntryId }) => habitFillInCandidateIds.delete(survivorEntryId));
    for (const statement of await buildReplacedEntryCarryStatements(db, [...replacements, ...chargedAgainReplacements])) {
      write(statement);
    }
    (await buildTripEventCarryStatements(db, [...replacements, ...chargedAgainReplacements])).forEach(write);
    // A purchase another app sent for a replaced entry follows it to the
    // bank's charge, after the removal, in this same batch.
    (await buildIntakeFollowStatements(db, chargedAgainReplacements)).forEach(write);
  }

  for (const statement of await buildInvestmentValueSaveStatements(db, importId, investmentValueSaves)) {
    write(statement);
  }
  // The last four characters of an investment account's number identify it for
  // the next statement, as a card's last four digits do. iFAST numbers end in
  // digits; a StashAway reference code ("00 XYZ00X") ends in letters too.
  for (const checkpoint of valueCheckpoints) {
    const account = resolveImportCheckpointAccount(accountsById, accountRowsByName, checkpoint, input.statementControlRows ?? input.rows);
    if (account && isOfficialStatementImport && checkpoint.accountLast4 && /^[0-9A-Z]{4}$/.test(checkpoint.accountLast4)) {
      write(db
        .prepare(`
          UPDATE accounts
          SET last4 = ?
          WHERE household_id = ? AND id = ? AND last4 IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM accounts AS other
              WHERE other.household_id = accounts.household_id AND other.last4 = ? AND other.id != accounts.id
            )
        `)
        .bind(checkpoint.accountLast4, DEFAULT_HOUSEHOLD_ID, account.id, checkpoint.accountLast4));
    }
  }

  for (const checkpoint of balanceCheckpoints) {
    const account = resolveImportCheckpointAccount(accountsById, accountRowsByName, checkpoint, input.statementControlRows ?? input.rows);
    if (!account) {
      throw new Error(`Unknown checkpoint account: ${checkpoint.accountName}`);
    }
    if (!checkpoint.checkpointMonth || !Number.isFinite(checkpoint.statementBalanceMinor)) {
      throw new Error(`Invalid statement checkpoint for ${checkpoint.accountName}`);
    }

    write(db
      .prepare(`
        INSERT INTO account_balance_checkpoints (
          id, household_id, account_id, checkpoint_month, statement_start_date, statement_end_date, statement_balance_minor,
          payment_due_date, minimum_payment_minor, statement_notices_json, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id, checkpoint_month) DO UPDATE SET
          statement_start_date = excluded.statement_start_date,
          statement_end_date = excluded.statement_end_date,
          statement_balance_minor = excluded.statement_balance_minor,
          payment_due_date = excluded.payment_due_date,
          minimum_payment_minor = excluded.minimum_payment_minor,
          statement_notices_json = excluded.statement_notices_json,
          note = excluded.note,
          updated_at = CURRENT_TIMESTAMP
      `)
      .bind(
        `checkpoint-${crypto.randomUUID()}`,
        DEFAULT_HOUSEHOLD_ID,
        account.id,
        checkpoint.checkpointMonth,
        normalizeStatementDate(checkpoint.statementStartDate),
        normalizeStatementDate(checkpoint.statementEndDate),
        normalizeStatementBalanceInputMinor(
          Math.round(checkpoint.statementBalanceMinor),
          account.account_kind
        ),
        normalizeStatementDate(checkpoint.paymentDueDate),
        normalizeMinimumPaymentMinor(checkpoint.minimumPaymentMinor),
        statementNoticesToJson(checkpoint.notices),
        checkpoint.note ?? null
      ));

    // Remember the card's last four digits on its account, so the next
    // statement finds the account even when the bank renames the card.
    // Never overwrites, and never gives two accounts the same digits.
    if (isOfficialStatementImport && checkpoint.accountLast4 && /^\d{4}$/.test(checkpoint.accountLast4)) {
      write(db
        .prepare(`
          UPDATE accounts
          SET last4 = ?
          WHERE household_id = ? AND id = ? AND last4 IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM accounts AS other
              WHERE other.household_id = accounts.household_id AND other.last4 = ? AND other.id != accounts.id
            )
        `)
        .bind(checkpoint.accountLast4, DEFAULT_HOUSEHOLD_ID, account.id, checkpoint.accountLast4));
    }
  }

  if (savesCertificates) {
    const ledgerRowsAfterCommit = [
      ...certificateLedgerRows.filter((row) => !pendingLedger.deletedIds.has(row.id) && !pendingLedger.upserts.has(row.id)),
      ...pendingLedger.upserts.values()
    ];
    for (const statement of buildStatementReconciliationCertificateStatements(db, {
      importId,
      checkpoints: balanceCheckpoints,
      committedRows: input.rows,
      statementControlRows: input.statementControlRows ?? input.rows,
      statementReconciliations: input.statementReconciliations ?? [],
      accountsById,
      accountRowsByName,
      certifiedLedgerRowsByAccountId,
      supersededSnapshotsByReconciliation,
      ledgerRows: ledgerRowsAfterCommit
    })) {
      write(statement);
    }
    for (const statement of buildStatementChainBreakClearStatements(db, {
      checkpoints: balanceCheckpoints,
      statementControlRows: input.statementControlRows ?? input.rows,
      accountsById,
      accountRowsByName
    })) {
      write(statement);
    }
  }

  const fillInCandidate = buildImportFillInCandidatesStatement(db, importId, [...habitFillInCandidateIds]);
  if (fillInCandidate) {
    write(fillInCandidate);
  }
  write(db
    .prepare("UPDATE imports SET status = 'completed' WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, importId));
  write(buildAuditEventStatement(db, {
    entityType: "import",
    entityId: importId,
    action: "import_committed",
    detail: `Committed import ${input.sourceLabel} with ${input.rows.length} row${input.rows.length === 1 ? "" : "s"}.`
  }));
  for (const statement of buildMonthlySnapshotRefreshMarkers(db, monthsToRecalculate)) {
    write(statement);
  }
  if (canRememberAccounts) {
    const activeAccountIds = new Set(accountRows.results.filter((account) => account.is_active).map((account) => account.id));
    for (const statement of buildImportAccountMemoryStatements(db, accountMemory, activeAccountIds)) {
      write(statement);
    }
  }
  if (input.waitingFile) {
    for (const statement of buildWaitingFileImportedStatements(db, input.waitingFile, importId)) {
      write(statement);
    }
  }
  // Apple Pay taps that came with no amount (DOMAIN.md "Waiting Tap"): the
  // bank's row for one, or a certified statement covering its day without
  // one, clears it in this batch.
  const clearRows = new Map<string, ImportPreviewRowDto>();
  for (const row of [...input.rows, ...(input.statementControlRows ?? [])]) {
    clearRows.set(`${row.rowId}:${row.rowIndex}`, row);
  }
  for (const statement of await buildImportWaitingTapClearStatements(db, {
    importId,
    rows: [...clearRows.values()].flatMap((row) => {
      const account = resolveImportAccount(accountsById, accountRowsByName, row.accountId, row.accountName);
      if (!account || row.entryType !== "expense") {
        return [];
      }
      const dates = getPreviewRowDateContext(row);
      return [{ accountId: account.id, dates: [...new Set([dates.eventDate, dates.postedDate])], description: row.description }];
    }),
    certifiedStatements: isOfficialStatementImport
      ? (input.statementReconciliations ?? []).flatMap((reconciliation) => {
          const account = resolveImportAccount(accountsById, accountRowsByName, reconciliation.accountId, reconciliation.accountName);
          const endDate = normalizeStatementDate(reconciliation.statementEndDate) ?? getMonthEndDate(reconciliation.checkpointMonth);
          if (!account || reconciliation.status !== "matched" || reconciliation.deltaMinor !== 0) {
            return [];
          }
          return [{
            accountId: account.id,
            startDate: normalizeStatementDate(reconciliation.statementStartDate) ?? fallbackStatementStart(endDate),
            endDate
          }];
        })
      : []
  })) {
    write(statement);
  }

  await commitImportStatements(db, importId, commitStatements);
  await refreshMonthlySnapshotsAfterWrite(db, monthsToRecalculate);
  // Housekeeping after the person's import is saved: drafts left by earlier
  // commits that never finished. It never fails or changes this commit.
  await discardAbandonedDraftImports(db).catch((error) => {
    console.error("Removing unfinished draft imports failed", error);
  });

  return { importId, created: true, importedRows: input.rows.length };
}

// Runs a commit's statements. Normally that is one batch, so a failure at
// any statement leaves nothing behind. A commit too large for one batch
// first writes the draft import and its own new rows (invisible to ledger
// reads while the import is a draft) in chunks, then makes every visible
// change (edits to existing entries, checkpoints, certificates, the completed
// status, audit and refresh markers) in one final batch. If a later step fails
// after this request wrote its draft, the staged rows and the draft are
// discarded, but only while the import is still a draft; if even that cannot
// run, the leftover draft stays hidden until the next commit of the same file
// replaces it or, once it is a day old, any later commit removes it
// (discardAbandonedDraftImports, import-draft-cleanup.ts).
async function commitImportStatements(db: D1Database, importId: string, commitStatements: ImportCommitStatement[]) {
  if (commitStatements.length <= IMPORT_COMMIT_SINGLE_BATCH_STATEMENT_LIMIT) {
    await db.batch(commitStatements.map((item) => item.statement));
    return;
  }

  const inPhase = (phase: ImportCommitStatement["phase"]) => commitStatements
    .filter((item) => item.phase === phase)
    .map((item) => item.statement);
  const staged = inPhase("staged");
  const chunks = [inPhase("draft")];
  for (let index = 0; index < staged.length; index += IMPORT_COMMIT_STAGING_CHUNK_SIZE) {
    chunks.push(staged.slice(index, index + IMPORT_COMMIT_STAGING_CHUNK_SIZE));
  }
  // A draft batch that fails (for example because a concurrent commit of the
  // same file already created this import) wrote nothing, so there is
  // nothing of this request's to discard.
  await db.batch(chunks[0]);
  try {
    for (const chunk of chunks.slice(1)) {
      await db.batch(chunk);
    }
    await db.batch(inPhase("final"));
  } catch (error) {
    await discardStagedImport(db, importId).catch((cleanupError) => {
      console.error("Discarding a staged import failed; the draft stays hidden until the next commit", cleanupError);
    });
    throw error;
  }
}

// Every delete is guarded by the import still being a draft, so a final
// batch that did commit (the call failed only after it landed) is never
// undone here.
async function discardStagedImport(db: D1Database, importId: string) {
  await db.batch(buildDraftImportDiscardStatements(db, importId));
}

async function buildImportCommitId(input: {
  sourceLabel: string;
  sourceType?: "csv" | "pdf" | "manual";
  parserKey?: string;
  rows: ImportPreviewRowDto[];
  statementControlRows?: ImportPreviewRowDto[];
  statementReconciliations?: ImportPreviewStatementReconciliationDto[];
  statementCheckpoints?: StatementCheckpointDraftDto[];
  wrongCardDuplicates?: WrongCardRemovalRequest[];
  note?: string;
}) {
  const signature = JSON.stringify({
    sourceLabel: input.sourceLabel,
    sourceType: input.sourceType ?? "csv",
    parserKey: input.parserKey ?? "generic_csv",
    note: input.note ?? null,
    rows: input.rows.map((row) => buildImportRowHash(row)),
    statementControlRows: input.statementControlRows?.map((row) => buildImportRowHash(row)) ?? [],
    statementReconciliations: input.statementReconciliations ?? [],
    statementCheckpoints: input.statementCheckpoints ?? [],
    // Only when there are any, so every other import keeps its id.
    ...(input.wrongCardDuplicates?.length ? { wrongCardDuplicates: input.wrongCardDuplicates.map((request) => request.transactionId).sort() } : {})
  });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `import-${hash.slice(0, 24)}`;
}

function resolveImportPreviewEventDate(row: ImportPreviewRowDto) {
  const candidates = [
    extractTransactionDateHint(row.note ?? undefined),
    extractTransactionDateHint(row.rawRow?.note),
    extractTransactionDateHint(row.rawRow?.notes),
    extractTransactionDateHint(row.rawRow?.remarks),
    row.rawRow?.transactionDate,
    row.rawRow?.["transaction date"]
  ]
    .map((value) => typeof value === "string" ? normalizeDateString(value) ?? normalizeStatementDate(value) : undefined)
    .filter((value): value is string => Boolean(value) && value !== row.date);

  return candidates[0] ?? row.date;
}

async function loadCertificateLedgerRows(db: D1Database) {
  const ledgerRows = await db
    .prepare(`
      SELECT
        id,
        import_id,
        bank_certification_status,
        account_id,
        COALESCE(post_date, transaction_date) AS cleared_date,
        entry_type,
        transfer_direction,
        amount_minor
      FROM transactions
      WHERE household_id = ?
        AND (import_id IS NULL OR EXISTS (
          SELECT 1 FROM imports WHERE imports.id = transactions.import_id AND imports.status = 'completed'
        ))
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<CertificateLedgerRow>();
  return ledgerRows.results;
}

// The certificate rows for a statement import. `ledgerRows` is the ledger as
// it will be once the commit lands (read before it, with the commit's own
// changes applied), so the certificate can go in the commit's batch.
function buildStatementReconciliationCertificateStatements(
  db: D1Database,
  input: {
    importId: string;
    checkpoints: StatementCheckpointDraftDto[];
    committedRows: ImportPreviewRowDto[];
    statementControlRows: ImportPreviewRowDto[];
    statementReconciliations: ImportPreviewStatementReconciliationDto[];
    accountsById: Map<string, { id: string; account_name: string; account_kind: string; opening_balance_minor: number }>;
    accountRowsByName: Map<string, { id: string; account_name: string; account_kind: string; opening_balance_minor: number }[]>;
    certifiedLedgerRowsByAccountId: Map<string, CertifiedLedgerRowSnapshot[]>;
    supersededSnapshotsByReconciliation: Map<ImportPreviewStatementReconciliationDto, SupersededLedgerRowSnapshot[]>;
    ledgerRows: Array<Pick<CertificateLedgerRow, "account_id" | "cleared_date" | "entry_type" | "transfer_direction" | "amount_minor">>;
  }
) {
  const statements: D1PreparedStatement[] = [];
  for (const checkpoint of input.checkpoints) {
    const account = resolveImportCheckpointAccount(input.accountsById, input.accountRowsByName, checkpoint, input.statementControlRows);
    if (!account) {
      throw new Error(`Unknown checkpoint account: ${checkpoint.accountName}`);
    }

    const statementStartDate = normalizeStatementDate(checkpoint.statementStartDate);
    const statementEndDate = normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth);
    const statementBalanceMinor = normalizeStatementBalanceInputMinor(
      Math.round(checkpoint.statementBalanceMinor),
      account.account_kind
    );
    const controlRows = input.statementControlRows.filter((row) => {
      const rowAccount = resolveImportAccount(input.accountsById, input.accountRowsByName, row.accountId, row.accountName);
      return rowAccount?.id === account.id
        && (!statementStartDate || row.date >= statementStartDate)
        && row.date <= statementEndDate;
    });
    const committedRows = input.committedRows.filter((row) => {
      const rowAccount = resolveImportAccount(input.accountsById, input.accountRowsByName, row.accountId, row.accountName);
      return rowAccount?.id === account.id
        && (!statementStartDate || row.date >= statementStartDate)
        && row.date <= statementEndDate;
    });
    const totals = controlRows.reduce((summary, row) => {
      const signedMinor = getSignedLedgerAmountMinor({
        entry_type: row.entryType,
        transfer_direction: row.transferDirection ?? null,
        amount_minor: row.amountMinor
      });
      if (signedMinor < 0) {
        summary.debitTotalMinor += Math.abs(signedMinor);
      } else {
        summary.creditTotalMinor += signedMinor;
      }
      summary.netTotalMinor += signedMinor;
      return summary;
    }, { debitTotalMinor: 0, creditTotalMinor: 0, netTotalMinor: 0 });

    const previewReconciliation = input.statementReconciliations.find((item) => (
      item.checkpointMonth === checkpoint.checkpointMonth
      && (
        (item.accountId && item.accountId === account.id)
        || (!item.accountId && item.accountName === account.account_name)
      )
    ));
    const supersededLedgerRowsJson = previewReconciliation?.supersededLedgerRows?.length
      ? JSON.stringify(input.supersededSnapshotsByReconciliation.get(previewReconciliation) ?? [])
      : null;
    const certifiedLedgerRowsJson = input.certifiedLedgerRowsByAccountId.get(account.id)?.length
      ? JSON.stringify(input.certifiedLedgerRowsByAccountId.get(account.id))
      : null;
    // The server works the balance out from the ledger as this commit leaves
    // it, and never takes the preview's numbers on trust.
    const projectedLedgerBalanceMinor = computeCheckpointLedgerBalanceMinor({
      openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(account.opening_balance_minor ?? 0), account.account_kind),
      checkpoint: {
        account_id: account.id,
        checkpoint_month: checkpoint.checkpointMonth,
        statement_start_date: statementStartDate,
        statement_end_date: statementEndDate
      },
      rows: input.ledgerRows
    });
    const deltaMinor = projectedLedgerBalanceMinor - statementBalanceMinor;
    const needsReviewRowCount = controlRows.filter((row) => row.commitStatus === "needs_review").length;
    // An unconfirmed account identity or a missing earlier statement is an
    // exception even when the balance closes.
    const hasStatementIdentityException = previewReconciliation?.status === "identity_unconfirmed"
      || previewReconciliation?.status === "missing_prior_statement"
      || previewReconciliation?.status === "unknown_account";
    const reconciliationExceptionCount = deltaMinor !== 0 || hasStatementIdentityException ? 1 : 0;
    const exceptionCount = needsReviewRowCount + reconciliationExceptionCount;

    statements.push(
      db
        .prepare(`
          INSERT INTO statement_reconciliation_certificates (
            id, household_id, import_id, account_id, checkpoint_month,
            statement_start_date, statement_end_date, statement_row_count,
            imported_row_count, certified_existing_row_count, already_covered_row_count,
            needs_review_row_count, debit_total_minor, credit_total_minor,
            net_total_minor, statement_balance_minor, projected_ledger_balance_minor,
            delta_minor, exception_count, status, superseded_ledger_rows_json,
            certified_ledger_rows_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(
          `statement-cert-${crypto.randomUUID()}`,
          DEFAULT_HOUSEHOLD_ID,
          input.importId,
          account.id,
          checkpoint.checkpointMonth,
          statementStartDate,
          statementEndDate,
          controlRows.length,
          committedRows.filter((row) => !row.reconciliationTargetTransactionId).length,
          committedRows.filter((row) => row.reconciliationTargetTransactionId).length,
          controlRows.filter((row) => row.commitStatus === "skipped").length,
          needsReviewRowCount,
          totals.debitTotalMinor,
          totals.creditTotalMinor,
          totals.netTotalMinor,
          statementBalanceMinor,
          projectedLedgerBalanceMinor,
          deltaMinor,
          exceptionCount,
          exceptionCount === 0 ? "certified" : "exception",
          supersededLedgerRowsJson,
          certifiedLedgerRowsJson
        )
    );
  }

  return statements;
}

function resolveImportAccount(
  accountsById: Map<string, { id: string; account_name: string; account_kind: string; owner_person_id?: string | null; opening_balance_minor?: number }>,
  accountRowsByName: Map<string, { id: string; account_name: string; account_kind: string; owner_person_id?: string | null; opening_balance_minor?: number }[]>,
  accountId?: string,
  accountName?: string
) {
  if (accountId) {
    return accountsById.get(accountId);
  }

  if (!accountName) {
    return undefined;
  }

  const nameMatches = accountRowsByName.get(accountName) ?? [];
  return nameMatches.length === 1 ? nameMatches[0] : undefined;
}

function resolveImportCheckpointAccount(
  accountsById: Map<string, { id: string; account_name: string; account_kind: string; owner_person_id?: string | null; opening_balance_minor?: number }>,
  accountRowsByName: Map<string, { id: string; account_name: string; account_kind: string; owner_person_id?: string | null; opening_balance_minor?: number }[]>,
  checkpoint: StatementCheckpointDraftDto,
  statementControlRows: ImportPreviewRowDto[] = []
) {
  const directAccount = resolveImportAccount(accountsById, accountRowsByName, checkpoint.accountId, checkpoint.accountName);
  if (directAccount) {
    return directAccount;
  }

  const detectedAccountName = checkpoint.detectedAccountName ?? checkpoint.accountName;
  const rowAccounts = new Map<string, { id: string; account_name: string; account_kind: string; owner_person_id?: string | null; opening_balance_minor?: number }>();
  for (const row of statementControlRows) {
    const rowStatementAccountName = getImportPreviewStatementAccountName(row);
    if (rowStatementAccountName !== detectedAccountName) {
      continue;
    }

    const rowAccount = resolveImportAccount(accountsById, accountRowsByName, row.accountId, row.accountName);
    if (rowAccount) {
      rowAccounts.set(rowAccount.id, rowAccount);
    }
  }

  return rowAccounts.size === 1 ? Array.from(rowAccounts.values())[0] : undefined;
}

function getImportPreviewStatementAccountName(row: ImportPreviewRowDto) {
  return row.statementAccountName
    ?? row.rawRow?.statementAccountName
    ?? row.rawRow?.statementAccount
    ?? row.rawRow?.account
    ?? row.accountName;
}

export async function rollbackImportBatch(
  db: D1Database,
  input: {
    importId: string;
  }
) {
  const importRecord = await db
    .prepare(`
      SELECT source_type, status
      FROM imports
      WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.importId)
    .first<{ source_type: "csv" | "pdf" | "manual"; status: string }>();

  if (!importRecord) {
    throw new Error("Import batch not found.");
  }

  if (importRecord.status === "rolled_back") {
    throw new Error("This import has already been rolled back, so it cannot be rolled back again.");
  }

  const laterStatementRows = await db
    .prepare(`
      SELECT COUNT(*) AS row_count
      FROM statement_reconciliation_certificates current_certificate
      WHERE current_certificate.household_id = ?
        AND current_certificate.import_id = ?
        AND EXISTS (
          SELECT 1
          FROM statement_reconciliation_certificates later_certificate
          WHERE later_certificate.household_id = current_certificate.household_id
            AND later_certificate.account_id = current_certificate.account_id
            AND later_certificate.checkpoint_month > current_certificate.checkpoint_month
        )
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.importId)
    .first<{ row_count: number }>();

  if (importRecord.source_type === "pdf" && Number(laterStatementRows?.row_count ?? 0) > 0) {
    throw new Error("This PDF statement import has a later statement for the same account. Roll back newer statements first, or use a replacement statement or manual adjustment.");
  }

  // Moving an entry back changes its original account's balance from that
  // date on, so a later statement on that account forbids it too.
  const recordedFixes = await loadRecordedStatementFixes(db, input.importId);
  const movedFromAccountIds = Array.from(new Set(recordedFixes
    .filter((fix) => fix.fix_kind === "move_to_statement_account")
    .map((fix) => fix.from_account_id)));
  if (movedFromAccountIds.length) {
    const laterSourceStatement = await db
      .prepare(`
        SELECT 1 AS found
        FROM statement_reconciliation_certificates later_certificate
        WHERE later_certificate.household_id = ?
          AND later_certificate.import_id != ?
          AND later_certificate.account_id IN (${movedFromAccountIds.map(() => "?").join(", ")})
          AND later_certificate.checkpoint_month > (
            SELECT MIN(checkpoint_month) FROM statement_reconciliation_certificates
            WHERE household_id = ? AND import_id = ?
          )
        LIMIT 1
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, input.importId, ...movedFromAccountIds, DEFAULT_HOUSEHOLD_ID, input.importId)
      .first<{ found: number }>();
    if (laterSourceStatement) {
      throw new Error("This statement cannot be rolled back yet: it moved entries off an account that has a later statement. Roll back newer statements for that account first.");
    }
  }
  // An estimate this export updated was updated again by a later export,
  // which now holds it; this rollback would undo the later export's amount.
  const laterHolder = await db
    .prepare(`
      SELECT 1 AS found
      FROM import_rows
      INNER JOIN imports ON imports.id = import_rows.import_id
      WHERE imports.household_id = ?
        AND imports.status = 'completed'
        AND import_rows.import_id != ?
        AND json_extract(import_rows.promoted_entry_snapshot_json, '$.transaction.import_id') = ?
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.importId, input.importId)
    .first<{ found: number }>();
  if (laterHolder) {
    throw new Error("This import cannot be rolled back yet: a later import updated one of its entries. Roll back the later import first.");
  }
  const laterChange = await findLaterNoLongerListedChange(db, input.importId)
    ?? (await hasLaterChargedAgainSurvivorChange(db, input.importId) ? "updated" : undefined)
    ?? (await hasLaterWrongCardTwinChange(db, input.importId) ? "updated" : undefined);
  if (laterChange) {
    throw new Error(laterChange === "removed"
      ? "This import cannot be rolled back yet: a later import removed one of its entries. Roll back the later import first."
      : "This import cannot be rolled back yet: a later import updated one of its entries. Roll back the later import first.");
  }
  // A second copy was removed because this import's entry covers it; rolling
  // back would remove both copies.
  const coveredRemoval = await db
    .prepare(`
      SELECT 1 AS found
      FROM statement_corrections
      INNER JOIN transactions ON transactions.id = statement_corrections.covered_by_transaction_id
      WHERE statement_corrections.household_id = ?
        AND statement_corrections.correction_kind = 'remove_duplicate_entry'
        AND statement_corrections.undone_at IS NULL
        AND transactions.import_id = ?
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.importId)
    .first<{ found: number }>();
  if (coveredRemoval) {
    throw new Error("This import cannot be rolled back yet: a statement comparison removed a second copy of one of its entries. Undo that correction in Settings first.");
  }
  // A later import removed an Apple Pay entry because a bank row of this
  // one holds the same purchase; rolling this back first would lose both.
  if (await hasLaterWrongCardRemovalCovering(db, input.importId)) {
    throw new Error("This import cannot be rolled back yet: a later import removed an Apple Pay entry that one of its rows covers. Roll back the later import first.");
  }
  const fixRestore = buildStatementFixRollbackStatements(db, { importId: input.importId, fixes: recordedFixes });

  // Every read happens here, before the single batch below.
  const certifiedRestore = await buildStatementCertifiedRowRestore(db, input.importId, new Map(recordedFixes
    .filter((fix) => fix.fix_kind === "move_to_statement_account")
    .map((fix) => [fix.transaction_id, fix.from_account_id])));
  const supersededRestore = await buildSupersededStatementRowRestore(db, input.importId);
  const noLongerListedRestore = await buildNoLongerListedEntryRestore(db, input.importId);
  const wrongCardRestore = await buildWrongCardDuplicateRestore(db, input.importId);
  const wrongCardIntakeFollowBack = await buildIntakeFollowBackStatements(db, wrongCardRestore.entryIds);
  // The person's entries this import replaced with the bank's charge come
  // back whole, with their split on their own amount.
  const chargedAgainRestore = await buildChargedAgainRestore(db, input.importId);
  const chargedAgainIntakeFollowBack = await buildIntakeFollowBackStatements(db, chargedAgainRestore.entryIds);
  // An entry Check my books moved onto a row of this import goes back
  // (DOMAIN.md "Not In Any Bank File"), so the purchase is not lost with the row.
  const unlistedMoveRestore = await buildUnlistedMoveRollbackRestore(db, input.importId);
  // Bank entries this import paired with a statement row go back as they were;
  // a value it replaced is put back.
  const transferLinkRestore = await buildTransferLinkRollbackStatements(db, input.importId);
  const investmentValueRestore = await buildInvestmentValueRollbackStatements(db, input.importId);
  const promotedRestore = importRecord.source_type === "pdf"
    ? { statements: [], months: new Set<string>(), amountChanges: [] }
    : await buildPromotedEntryRestore(db, input.importId);
  // A linked split follows its entry's amount (DOMAIN.md), so a promoted
  // entry whose amount the rollback restores takes its split along in the
  // same batch. A split in an active settlement keeps its settled amount:
  // then the rollback is refused as a whole, before anything is written,
  // until the simplification is undone.
  const linkedSplitStatements: D1PreparedStatement[] = [];
  for (const change of promotedRestore.amountChanges) {
    await assertLinkedSplitSettlementUnchanged(db, {
      entryId: change.entryId,
      entryCurrency: change.currency,
      followAmountMinor: change.amountMinor,
      subject: "import rollback"
    });
    linkedSplitStatements.push(...await buildLinkedSplitAmountStatements(db, {
      entryId: change.entryId,
      entryCurrency: change.currency,
      amountMinor: change.amountMinor
    }));
  }
  // The months of the entries this rollback removes (or restores) change too.
  const removedEntryMonths = await db
    .prepare(`
      SELECT DISTINCT
        substr(transaction_date, 1, 7) AS event_month,
        substr(COALESCE(post_date, transaction_date), 1, 7) AS cleared_month
      FROM transactions
      WHERE household_id = ? AND import_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.importId)
    .all<{ event_month: string; cleared_month: string }>();
  const transactionMonths = new Set([
    ...fixRestore.months,
    ...certifiedRestore.months,
    ...supersededRestore.months,
    ...noLongerListedRestore.months,
    ...wrongCardRestore.months,
    ...chargedAgainRestore.months,
    ...unlistedMoveRestore.months,
    ...transferLinkRestore.months,
    ...promotedRestore.months,
    ...removedEntryMonths.results.flatMap((row) => [row.event_month, row.cleared_month])
  ]);
  const chainBreakStatements = importRecord.source_type === "pdf"
    ? await buildStatementChainBreakStatementsForRollback(db, input.importId)
    : [];

  await db.batch([
    ...certifiedRestore.statements,
    // After the certification restore: a moved entry is provisional again
    // and goes back to the account it was on.
    ...fixRestore.statements,
    ...supersededRestore.statements,
    ...noLongerListedRestore.statements,
    ...wrongCardRestore.statements,
    // A purchase another app sent that followed a restored copy goes back to it.
    ...wrongCardIntakeFollowBack,
    ...chargedAgainRestore.statements,
    ...chargedAgainIntakeFollowBack,
    // Before the cleanup: the moved entry takes its split back before the
    // cleanup unlinks splits from this import's rows and removes them.
    ...unlistedMoveRestore.statements,
    ...transferLinkRestore.statements,
    ...investmentValueRestore,
    // Before the cleanup: a restored entry no longer carries this import's
    // id, so the cleanup neither unlinks its splits nor deletes it.
    ...promotedRestore.statements,
    ...linkedSplitStatements,
    ...chainBreakStatements,
    // Taps waiting for their amount that this import cleared wait again.
    ...await buildWaitingTapRollbackStatements(db, input.importId),
    ...await buildImportBatchCleanupStatements(db, input.importId),
    db
      .prepare("UPDATE imports SET status = 'rolled_back' WHERE household_id = ? AND id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, input.importId),
    buildAuditEventStatement(db, {
      entityType: "import",
      entityId: input.importId,
      action: "import_rolled_back",
      detail: `Rolled back import ${input.importId}.`
    }),
    ...buildMonthlySnapshotRefreshMarkers(db, transactionMonths)
  ]);
  await refreshMonthlySnapshotsAfterWrite(db, transactionMonths);

  return { importId: input.importId, rolledBack: true };
}

// Puts the manual entries this current-activity import promoted back as
// Manual provisional entries: the bank facts the promotion overwrote come
// from the import row's snapshot, and annotations made since (category,
// note, owner, splits, transfer links) are kept. An entry the user deleted
// has nothing to restore.
//
// An entry linked as a transfer since keeps its transfer entry type and
// direction, which the kept link needs.
//
// An entry a later statement certified keeps the statement's bank facts and
// its certification; only what lies underneath changes, so rolling that
// statement back afterwards gives the manual entry, not this import's row.
// An entry a later statement superseded (deleted) is not in the ledger, so
// that statement's snapshot is rewritten to re-create the manual entry, and
// the rows this import created are dropped from it: rolling the statement
// back must not re-create rows of a rolled-back import.
//
// Imports committed before snapshots existed have none. An entry created
// before such an import can only have been promoted by it, so it stays as a
// manual entry with its current bank facts (the originals are unknown)
// instead of being deleted.
//
// `amountChanges` lists the expense entries whose amount the restore changes
// (a user amount edit after the promotion), so their linked split can follow.
async function buildPromotedEntryRestore(db: D1Database, importId: string) {
  const promotedEntries = await db
    .prepare(`
      SELECT
        transactions.id,
        transactions.account_id,
        transactions.amount_minor,
        transactions.currency,
        transactions.transaction_date,
        transactions.post_date,
        transactions.entry_type,
        transactions.transfer_direction,
        transactions.transfer_group_id,
        transactions.bank_certification_status,
        transactions.statement_certified_import_id,
        transactions.statement_certified_previous_import_id,
        transactions.statement_certified_previous_entry_type,
        transactions.statement_certified_previous_transfer_direction,
        import_rows.promoted_entry_snapshot_json
      FROM transactions
      INNER JOIN import_rows
        ON import_rows.id = transactions.import_row_id
        AND import_rows.import_id = transactions.import_id
      INNER JOIN imports ON imports.id = transactions.import_id
      WHERE transactions.household_id = ?
        AND transactions.import_id = ?
        AND (
          import_rows.promoted_entry_snapshot_json IS NOT NULL
          OR transactions.created_at < imports.imported_at
        )
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .all<{
      id: string;
      account_id: string;
      amount_minor: number;
      currency: string;
      transaction_date: string;
      post_date: string | null;
      entry_type: PromotedEntrySnapshot["transaction"]["entry_type"];
      transfer_direction: PromotedEntrySnapshot["transaction"]["transfer_direction"];
      transfer_group_id: string | null;
      bank_certification_status: "provisional" | "statement_certified";
      statement_certified_import_id: string | null;
      statement_certified_previous_import_id: string | null;
      statement_certified_previous_entry_type: PromotedEntrySnapshot["transaction"]["entry_type"] | null;
      statement_certified_previous_transfer_direction: PromotedEntrySnapshot["transaction"]["transfer_direction"];
      promoted_entry_snapshot_json: string | null;
    }>();

  const statements: D1PreparedStatement[] = [];
  const months = new Set<string>();
  const amountChanges: Array<{ entryId: string; currency: string; amountMinor: number }> = [];
  // Certificate snapshots to rewrite, by certificate id.
  const certificateRewrites = new Map<string, CertifiedLedgerRowSnapshot[]>();

  for (const entry of promotedEntries.results) {
    const parsedSnapshot = parsePromotedEntrySnapshot(entry.promoted_entry_snapshot_json, entry.id);
    const snapshot = parsedSnapshot && entry.transfer_group_id
      ? {
        transaction: {
          ...parsedSnapshot.transaction,
          entry_type: entry.bank_certification_status === "provisional"
            ? entry.entry_type
            : entry.statement_certified_previous_entry_type ?? entry.entry_type,
          transfer_direction: entry.bank_certification_status === "provisional"
            ? entry.transfer_direction
            : entry.statement_certified_previous_transfer_direction
        }
      }
      : parsedSnapshot;
    months.add(entry.transaction_date.slice(0, 7));
    months.add((entry.post_date ?? entry.transaction_date).slice(0, 7));
    if (snapshot) {
      months.add((snapshot.transaction.post_date ?? entry.transaction_date).slice(0, 7));
    }

    if (entry.bank_certification_status === "provisional") {
      if (snapshot && snapshot.transaction.entry_type === "expense" && snapshot.transaction.amount_minor !== Number(entry.amount_minor)) {
        amountChanges.push({ entryId: entry.id, currency: entry.currency, amountMinor: snapshot.transaction.amount_minor });
      }
      statements.push(snapshot
        ? db
          .prepare(`
            UPDATE transactions
            SET import_id = ?,
              import_row_id = ?,
              post_date = ?,
              description = ?,
              amount_minor = ?,
              entry_type = ?,
              transfer_direction = ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE household_id = ?
              AND id = ?
              AND import_id = ?
              AND bank_certification_status = 'provisional'
          `)
          .bind(
            // An estimate an earlier export updated goes back to that export.
            snapshot.transaction.import_id ?? null,
            snapshot.transaction.import_row_id ?? null,
            snapshot.transaction.post_date,
            snapshot.transaction.description,
            snapshot.transaction.amount_minor,
            snapshot.transaction.entry_type,
            snapshot.transaction.transfer_direction,
            DEFAULT_HOUSEHOLD_ID,
            entry.id,
            importId
          )
        : db
          .prepare(`
            UPDATE transactions
            SET import_id = NULL,
              import_row_id = NULL,
              updated_at = CURRENT_TIMESTAMP
            WHERE household_id = ?
              AND id = ?
              AND import_id = ?
              AND bank_certification_status = 'provisional'
          `)
          .bind(DEFAULT_HOUSEHOLD_ID, entry.id, importId));
      continue;
    }

    if (entry.statement_certified_previous_import_id !== importId || !entry.statement_certified_import_id) {
      // Not a state this import's promotion produces; left to the cleanup.
      continue;
    }

    statements.push(snapshot
      ? db
        .prepare(`
          UPDATE transactions
          SET import_id = NULL,
            import_row_id = NULL,
            statement_certified_previous_import_id = NULL,
            statement_certified_previous_import_row_id = NULL,
            statement_certified_previous_post_date = ?,
            statement_certified_previous_description = ?,
            statement_certified_previous_amount_minor = ?,
            statement_certified_previous_entry_type = ?,
            statement_certified_previous_transfer_direction = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE household_id = ?
            AND id = ?
            AND import_id = ?
            AND statement_certified_previous_import_id = ?
        `)
        .bind(
          snapshot.transaction.post_date,
          snapshot.transaction.description,
          snapshot.transaction.amount_minor,
          snapshot.transaction.entry_type,
          snapshot.transaction.transfer_direction,
          DEFAULT_HOUSEHOLD_ID,
          entry.id,
          importId,
          importId
        )
      : db
        .prepare(`
          UPDATE transactions
          SET import_id = NULL,
            import_row_id = NULL,
            statement_certified_previous_import_id = NULL,
            statement_certified_previous_import_row_id = NULL,
            updated_at = CURRENT_TIMESTAMP
          WHERE household_id = ?
            AND id = ?
            AND import_id = ?
            AND statement_certified_previous_import_id = ?
        `)
        .bind(DEFAULT_HOUSEHOLD_ID, entry.id, importId, importId));

    // The statement's rollback restores from its certificate snapshot first,
    // so that snapshot must describe the manual entry too.
    const certificates = await db
      .prepare(`
        SELECT id, certified_ledger_rows_json
        FROM statement_reconciliation_certificates
        WHERE household_id = ?
          AND import_id = ?
          AND account_id = ?
          AND certified_ledger_rows_json IS NOT NULL
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, entry.statement_certified_import_id, entry.account_id)
      .all<{ id: string; certified_ledger_rows_json: string }>();
    for (const certificate of certificates.results) {
      let certifiedRows = certificateRewrites.get(certificate.id);
      if (!certifiedRows) {
        try {
          certifiedRows = JSON.parse(certificate.certified_ledger_rows_json) as CertifiedLedgerRowSnapshot[];
        } catch {
          continue;
        }
      }
      let changed = false;
      certifiedRows = certifiedRows.map((certifiedRow) => {
        if (certifiedRow.transaction.id !== entry.id || certifiedRow.transaction.import_id !== importId) {
          return certifiedRow;
        }
        changed = true;
        return {
          ...certifiedRow,
          transaction: {
            ...certifiedRow.transaction,
            import_id: null,
            import_row_id: null,
            ...(snapshot
              ? {
                post_date: snapshot.transaction.post_date,
                description: snapshot.transaction.description,
                amount_minor: snapshot.transaction.amount_minor,
                entry_type: snapshot.transaction.entry_type,
                transfer_direction: snapshot.transaction.transfer_direction
              }
              : {})
          }
        };
      });
      if (changed) {
        certificateRewrites.set(certificate.id, certifiedRows);
      }
    }
  }

  const superseded = await buildSupersededPromotionRewrites(db, importId);
  for (const month of superseded.months) {
    months.add(month);
  }
  statements.push(...superseded.statements);

  for (const [certificateId, certifiedRows] of certificateRewrites) {
    statements.push(db
      .prepare(`
        UPDATE statement_reconciliation_certificates
        SET certified_ledger_rows_json = ?
        WHERE household_id = ? AND id = ?
      `)
      .bind(JSON.stringify(certifiedRows), DEFAULT_HOUSEHOLD_ID, certificateId));
  }

  return { statements, months, amountChanges };
}

// Rewrites statement certificates that superseded rows of this import (see
// buildPromotedEntryRestore).
async function buildSupersededPromotionRewrites(db: D1Database, importId: string) {
  const statements: D1PreparedStatement[] = [];
  const months = new Set<string>();
  const certificates = await db
    .prepare(`
      SELECT id, superseded_ledger_rows_json
      FROM statement_reconciliation_certificates
      WHERE household_id = ?
        AND superseded_ledger_rows_json IS NOT NULL
        AND instr(superseded_ledger_rows_json, ?) > 0
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .all<{ id: string; superseded_ledger_rows_json: string }>();
  if (!certificates.results.length) {
    return { statements, months };
  }

  const promotionSnapshots = await db
    .prepare(`
      SELECT promoted_entry_snapshot_json
      FROM import_rows
      WHERE import_id = ?
        AND promoted_entry_snapshot_json IS NOT NULL
    `)
    .bind(importId)
    .all<{ promoted_entry_snapshot_json: string }>();
  const promotionSnapshotsByEntryId = new Map<string, PromotedEntrySnapshot>();
  for (const row of promotionSnapshots.results) {
    try {
      const snapshot = JSON.parse(row.promoted_entry_snapshot_json) as PromotedEntrySnapshot;
      if (snapshot?.transaction?.id) {
        promotionSnapshotsByEntryId.set(snapshot.transaction.id, snapshot);
      }
    } catch {
      // An unreadable snapshot is treated like a legacy import's.
    }
  }

  for (const certificate of certificates.results) {
    let supersededRows: SupersededLedgerRowSnapshot[];
    try {
      supersededRows = JSON.parse(certificate.superseded_ledger_rows_json) as SupersededLedgerRowSnapshot[];
    } catch {
      continue;
    }
    if (!supersededRows.some((row) => row.transaction.import_id === importId)) {
      continue;
    }

    const rewritten = supersededRows.flatMap((row) => {
      if (row.transaction.import_id !== importId) {
        return [row];
      }
      const promotion = promotionSnapshotsByEntryId.get(row.transaction.id);
      if (!promotion) {
        return [];
      }
      const keepsTransferClassification = Boolean(row.transaction.transfer_group_id);
      return [{
        ...row,
        transaction: {
          ...row.transaction,
          import_id: null,
          import_row_id: null,
          post_date: promotion.transaction.post_date,
          description: promotion.transaction.description,
          amount_minor: promotion.transaction.amount_minor,
          entry_type: keepsTransferClassification ? row.transaction.entry_type : promotion.transaction.entry_type,
          transfer_direction: keepsTransferClassification ? row.transaction.transfer_direction : promotion.transaction.transfer_direction
        }
      }];
    });
    for (const row of supersededRows) {
      if (row.transaction.import_id === importId) {
        months.add(row.transaction.transaction_date.slice(0, 7));
      }
    }
    statements.push(db
      .prepare(`
        UPDATE statement_reconciliation_certificates
        SET superseded_ledger_rows_json = ?
        WHERE household_id = ? AND id = ?
      `)
      .bind(rewritten.length ? JSON.stringify(rewritten) : null, DEFAULT_HOUSEHOLD_ID, certificate.id));
  }

  return { statements, months };
}

function parsePromotedEntrySnapshot(value: string | null, entryId: string) {
  if (!value) {
    return null;
  }
  try {
    const snapshot = JSON.parse(value) as PromotedEntrySnapshot;
    return snapshot?.transaction?.id === entryId ? snapshot : null;
  } catch {
    return null;
  }
}

// Puts entries certified by this import back to their pre-certification bank
// facts. Returns the statements and the months they touch.
// An entry linked as a transfer since keeps its transfer entry type and
// direction, which the kept link needs (as in buildPromotedEntryRestore).
// `movedFromAccountIds` maps an entry this statement moved to the account it
// came from, where the import rows it may return to were assigned.
async function buildStatementCertifiedRowRestore(db: D1Database, importId: string, movedFromAccountIds = new Map<string, string>()) {
  const certifiedRows = await db
    .prepare(`
      SELECT
        id,
        account_id,
        import_id,
        import_row_id,
        transaction_date,
        post_date,
        description,
        amount_minor,
        entry_type,
        transfer_direction,
        transfer_group_id,
        statement_certified_previous_import_id,
        statement_certified_previous_import_row_id,
        statement_certified_previous_transaction_date,
        statement_certified_previous_post_date,
        statement_certified_previous_description,
        statement_certified_previous_amount_minor,
        statement_certified_previous_entry_type,
        statement_certified_previous_transfer_direction,
        (
          SELECT certified_ledger_rows_json
          FROM statement_reconciliation_certificates
          WHERE statement_reconciliation_certificates.household_id = transactions.household_id
            AND statement_reconciliation_certificates.import_id = transactions.statement_certified_import_id
            AND statement_reconciliation_certificates.account_id = transactions.account_id
          ORDER BY statement_reconciliation_certificates.created_at DESC
          LIMIT 1
        ) AS certified_ledger_rows_json
      FROM transactions
      WHERE household_id = ?
        AND statement_certified_import_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .all<{
      id: string;
      account_id: string;
      import_id: string | null;
      import_row_id: string | null;
      transaction_date: string;
      post_date: string | null;
      description: string;
      amount_minor: number;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
      transfer_group_id: string | null;
      statement_certified_previous_import_id: string | null;
      statement_certified_previous_import_row_id: string | null;
      statement_certified_previous_transaction_date: string | null;
      statement_certified_previous_post_date: string | null;
      statement_certified_previous_description: string | null;
      statement_certified_previous_amount_minor: number | null;
      statement_certified_previous_entry_type: "expense" | "income" | "transfer" | null;
      statement_certified_previous_transfer_direction: "in" | "out" | null;
      certified_ledger_rows_json: string | null;
    }>();

  const monthsToRecalculate = new Set<string>();
  const statements: D1PreparedStatement[] = [];
  if (!certifiedRows.results.length) {
    return { statements, months: monthsToRecalculate };
  }

  const candidateRowsByAccount = new Map<string, Array<{
    import_row_id: string;
    import_id: string;
    raw_row_json: string;
    imported_at: string;
  }>>();
  const accountIds = Array.from(new Set(certifiedRows.results.map((row) => movedFromAccountIds.get(row.id) ?? row.account_id)));
  for (const accountId of accountIds) {
    const candidates = await db
      .prepare(`
        SELECT
          import_rows.id AS import_row_id,
          import_rows.import_id AS import_id,
          import_rows.raw_row_json AS raw_row_json,
          imports.imported_at AS imported_at
        FROM import_rows
        INNER JOIN imports ON imports.id = import_rows.import_id
        WHERE import_rows.assigned_account_id = ?
          AND imports.household_id = ?
          AND imports.id != ?
          AND imports.status = 'completed'
      `)
      .bind(accountId, DEFAULT_HOUSEHOLD_ID, importId)
      .all<{
        import_row_id: string;
        import_id: string;
        raw_row_json: string;
        imported_at: string;
      }>();
    candidateRowsByAccount.set(accountId, candidates.results);
  }

  for (const row of certifiedRows.results) {
    monthsToRecalculate.add(row.transaction_date.slice(0, 7));
    if (row.certified_ledger_rows_json) {
      try {
        const snapshots = JSON.parse(row.certified_ledger_rows_json) as CertifiedLedgerRowSnapshot[];
        const certifiedSnapshot = snapshots.find((snapshot) => snapshot.transaction.id === row.id);
        if (certifiedSnapshot) {
          monthsToRecalculate.add(certifiedSnapshot.transaction.transaction_date.slice(0, 7));
          if (certifiedSnapshot.transaction.post_date) {
            monthsToRecalculate.add(certifiedSnapshot.transaction.post_date.slice(0, 7));
          }

          statements.push(db
            .prepare(`
              UPDATE transactions
              SET transaction_date = ?,
                post_date = ?,
                description = ?,
                amount_minor = ?,
                entry_type = ?,
                transfer_direction = ?,
                import_id = ?,
                import_row_id = ?,
                bank_certification_status = 'provisional',
                statement_certified_import_id = NULL,
                statement_certified_import_row_id = NULL,
                statement_certified_at = NULL,
                statement_certified_previous_import_id = NULL,
                statement_certified_previous_import_row_id = NULL,
                statement_certified_previous_transaction_date = NULL,
                statement_certified_previous_post_date = NULL,
                statement_certified_previous_description = NULL,
                statement_certified_previous_amount_minor = NULL,
                statement_certified_previous_entry_type = NULL,
                statement_certified_previous_transfer_direction = NULL,
                updated_at = CURRENT_TIMESTAMP
              WHERE household_id = ?
                AND id = ?
                AND statement_certified_import_id = ?
            `)
            .bind(
              certifiedSnapshot.transaction.transaction_date,
              certifiedSnapshot.transaction.post_date,
              certifiedSnapshot.transaction.description,
              certifiedSnapshot.transaction.amount_minor,
              row.transfer_group_id ? row.entry_type : certifiedSnapshot.transaction.entry_type,
              row.transfer_group_id ? row.transfer_direction : certifiedSnapshot.transaction.transfer_direction,
              certifiedSnapshot.transaction.import_id,
              certifiedSnapshot.transaction.import_row_id,
              DEFAULT_HOUSEHOLD_ID,
              row.id,
              importId
            ));
          continue;
        }
      } catch {
        // Fall through to the legacy restore logic when the snapshot cannot be parsed.
      }
    }

    const restored = await resolveRolledBackStatementRowState(row, candidateRowsByAccount.get(movedFromAccountIds.get(row.id) ?? row.account_id) ?? []);
    if (!restored) {
      continue;
    }

    monthsToRecalculate.add(restored.transactionDate.slice(0, 7));

    statements.push(db
      .prepare(`
        UPDATE transactions
        SET transaction_date = ?,
          post_date = ?,
          import_id = ?,
          import_row_id = ?,
          bank_certification_status = 'provisional',
          statement_certified_import_id = NULL,
          statement_certified_import_row_id = NULL,
          statement_certified_at = NULL,
          statement_certified_previous_import_id = NULL,
          statement_certified_previous_import_row_id = NULL,
          statement_certified_previous_transaction_date = NULL,
          statement_certified_previous_post_date = NULL,
          statement_certified_previous_description = NULL,
          statement_certified_previous_amount_minor = NULL,
          statement_certified_previous_entry_type = NULL,
          statement_certified_previous_transfer_direction = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ?
        AND id = ?
        AND statement_certified_import_id = ?
      `)
      .bind(
        restored.transactionDate,
        restored.postDate,
        restored.importId,
        restored.importRowId,
        DEFAULT_HOUSEHOLD_ID,
        row.id,
        importId
      ));
  }

  return { statements, months: monthsToRecalculate };
}

// Re-creates the entries this statement import superseded, with their split
// links (buildSplitRelinkStatements: on the entry's amount, and never taking
// a split matched to another row since). Returns the statements and the
// months they touch.
async function buildSupersededStatementRowRestore(db: D1Database, importId: string) {
  const certificates = await db
    .prepare(`
      SELECT
        checkpoint_month,
        superseded_ledger_rows_json
      FROM statement_reconciliation_certificates
      WHERE household_id = ?
        AND import_id = ?
        AND superseded_ledger_rows_json IS NOT NULL
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .all<{
      checkpoint_month: string;
      superseded_ledger_rows_json: string | null;
    }>();

  const monthsToRecalculate = new Set<string>();
  const statements: D1PreparedStatement[] = [];
  // A row listed by two certificates is re-created once.
  const restoredTransactionIds = new Set<string>();
  for (const certificate of certificates.results) {
    if (!certificate.superseded_ledger_rows_json) {
      continue;
    }

    let snapshots: SupersededLedgerRowSnapshot[];
    try {
      snapshots = JSON.parse(certificate.superseded_ledger_rows_json) as SupersededLedgerRowSnapshot[];
    } catch {
      continue;
    }

    for (const snapshot of snapshots) {
      monthsToRecalculate.add(snapshot.transaction.transaction_date.slice(0, 7));
      if (snapshot.transaction.post_date) {
        monthsToRecalculate.add(snapshot.transaction.post_date.slice(0, 7));
      }

      const existingTransaction = await db
        .prepare(`
          SELECT id
          FROM transactions
          WHERE household_id = ?
            AND id = ?
        `)
        .bind(DEFAULT_HOUSEHOLD_ID, snapshot.transaction.id)
        .first<{ id: string }>();

      if (!existingTransaction && !restoredTransactionIds.has(snapshot.transaction.id)) {
        restoredTransactionIds.add(snapshot.transaction.id);
        statements.push(db
          .prepare(`
            INSERT INTO transactions (
              id, household_id, import_id, import_row_id, account_id, transfer_group_id,
              transaction_date, post_date, description, amount_minor, currency,
              entry_type, transfer_direction, category_id, owner_person_id,
              offsets_category, note, bank_certification_status, statement_certified_import_id,
              statement_certified_import_row_id, statement_certified_at,
              statement_certified_previous_import_id, statement_certified_previous_import_row_id,
              statement_certified_previous_transaction_date, statement_certified_previous_post_date,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'provisional', NULL, NULL, NULL, NULL, NULL, NULL, NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          `)
          .bind(
            snapshot.transaction.id,
            DEFAULT_HOUSEHOLD_ID,
            snapshot.transaction.import_id,
            snapshot.transaction.import_row_id,
            snapshot.transaction.account_id,
            snapshot.transaction.transfer_group_id,
            snapshot.transaction.transaction_date,
            snapshot.transaction.post_date,
            snapshot.transaction.description,
            snapshot.transaction.amount_minor,
            snapshot.transaction.currency,
            snapshot.transaction.entry_type,
            snapshot.transaction.transfer_direction,
            snapshot.transaction.category_id,
            snapshot.transaction.owner_person_id,
            snapshot.transaction.offsets_category,
            snapshot.transaction.note
          ));
      }

      // The split expenses go back on the entry, on its amount (a settled one
      // that would have to move refuses the rollback before any write).
      statements.push(...await buildSplitRelinkStatements(db, {
        entry: {
          id: snapshot.transaction.id,
          amountMinor: snapshot.transaction.amount_minor,
          currency: snapshot.transaction.currency,
          entryType: snapshot.transaction.entry_type
        },
        splitExpenseIds: snapshot.splitExpenseLinks.map((link) => link.id),
        rolledBackImportId: importId
      }));

      if (snapshot.splitSettlementLinks.length) {
        for (const splitSettlementLink of snapshot.splitSettlementLinks) {
          statements.push(db
            .prepare(`
              UPDATE split_settlements
              SET linked_transaction_id = ?
              WHERE household_id = ? AND id = ?
            `)
            .bind(snapshot.transaction.id, DEFAULT_HOUSEHOLD_ID, splitSettlementLink.id));
        }
      }
    }
  }

  return { statements, months: monthsToRecalculate };
}

async function resolveRolledBackStatementRowState(
  row: {
    id: string;
    account_id: string;
    import_id: string | null;
    import_row_id: string | null;
    transaction_date: string;
    post_date: string | null;
    description: string;
    amount_minor: number;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    statement_certified_previous_import_id: string | null;
    statement_certified_previous_import_row_id: string | null;
    statement_certified_previous_transaction_date: string | null;
    statement_certified_previous_post_date: string | null;
    statement_certified_previous_description: string | null;
    statement_certified_previous_amount_minor: number | null;
    statement_certified_previous_entry_type: "expense" | "income" | "transfer" | null;
    statement_certified_previous_transfer_direction: "in" | "out" | null;
  },
  candidates: Array<{
    import_row_id: string;
    import_id: string;
    raw_row_json: string;
    imported_at: string;
  }>
) {
  if (row.statement_certified_previous_import_row_id) {
    const exactPreviousImportRow = candidates.find((candidate) => candidate.import_row_id === row.statement_certified_previous_import_row_id);
    if (exactPreviousImportRow) {
      try {
        const rawRow = JSON.parse(exactPreviousImportRow.raw_row_json) as Record<string, unknown>;
        const rawDescription = typeof rawRow.description === "string" ? rawRow.description : row.description;
        const rawAmountMinor = readSignedMinorFromRawImportRow(rawRow);
        const rawEntryType = typeof rawRow.type === "string" ? rawRow.type.toLowerCase() : undefined;
        const rawTransferDirection = typeof rawRow.transferDirection === "string"
          ? rawRow.transferDirection.toLowerCase()
          : typeof rawRow.transfer_direction === "string"
            ? rawRow.transfer_direction.toLowerCase()
            : undefined;
        const rawDate = normalizeDateString(
          typeof rawRow.date === "string"
            ? rawRow.date
            : typeof rawRow.transactionDate === "string"
              ? rawRow.transactionDate
              : typeof rawRow["transaction date"] === "string"
                ? rawRow["transaction date"]
                : ""
        );

        return {
          transactionDate: row.statement_certified_previous_transaction_date ?? rawDate ?? row.transaction_date,
          postDate: row.statement_certified_previous_post_date ?? rawDate ?? row.post_date ?? row.transaction_date,
          description: rawDescription,
          amountMinor: rawAmountMinor == null ? row.amount_minor : Math.abs(rawAmountMinor),
          entryType: (rawEntryType === "income" || rawEntryType === "transfer" ? rawEntryType : row.entry_type) as "expense" | "income" | "transfer",
          transferDirection: rawTransferDirection === "in" || rawTransferDirection === "out" ? rawTransferDirection : row.transfer_direction,
          importId: row.statement_certified_previous_import_id ?? exactPreviousImportRow.import_id,
          importRowId: row.statement_certified_previous_import_row_id ?? exactPreviousImportRow.import_row_id
        };
      } catch {
        // Fall through to the broader matching logic below.
      }
    }
  }

  if (
    row.statement_certified_previous_transaction_date
    || row.statement_certified_previous_import_id
    || row.statement_certified_previous_import_row_id
    || row.statement_certified_previous_post_date
  ) {
    const previousRowCandidate = row.statement_certified_previous_import_row_id
      ? candidates.find((candidate) => candidate.import_row_id === row.statement_certified_previous_import_row_id)
      : row.statement_certified_previous_import_id
        ? candidates.find((candidate) => {
          try {
            const rawRow = JSON.parse(candidate.raw_row_json) as Record<string, unknown>;
            const rawDescription = typeof rawRow.description === "string" ? rawRow.description : "";
            const rawDate = normalizeDateString(
              typeof rawRow.date === "string"
                ? rawRow.date
                : typeof rawRow.transactionDate === "string"
                  ? rawRow.transactionDate
                  : typeof rawRow["transaction date"] === "string"
                    ? rawRow["transaction date"]
                    : ""
            );
            return candidate.import_id === row.statement_certified_previous_import_id
              && Boolean(rawDescription)
              && rawDate === row.statement_certified_previous_transaction_date
              && normalizeDescriptionForMatch(rawDescription) === normalizeDescriptionForMatch(row.description);
          } catch {
            return false;
          }
        })
        : undefined;

    if (previousRowCandidate) {
      try {
        const rawRow = JSON.parse(previousRowCandidate.raw_row_json) as Record<string, unknown>;
        const rawDescription = typeof rawRow.description === "string" ? rawRow.description : row.description;
        const rawAmountMinor = readSignedMinorFromRawImportRow(rawRow);
        const rawEntryType = typeof rawRow.type === "string" ? rawRow.type.toLowerCase() : undefined;
        const rawTransferDirection = typeof rawRow.transferDirection === "string"
          ? rawRow.transferDirection.toLowerCase()
          : typeof rawRow.transfer_direction === "string"
            ? rawRow.transfer_direction.toLowerCase()
            : undefined;
        const rawDate = normalizeDateString(
          typeof rawRow.date === "string"
            ? rawRow.date
            : typeof rawRow.transactionDate === "string"
              ? rawRow.transactionDate
              : typeof rawRow["transaction date"] === "string"
                ? rawRow["transaction date"]
                : ""
        );

        return {
          transactionDate: row.statement_certified_previous_transaction_date ?? rawDate ?? row.transaction_date,
          postDate: row.statement_certified_previous_post_date ?? rawDate ?? row.post_date ?? row.transaction_date,
          description: rawDescription,
          amountMinor: rawAmountMinor == null ? row.amount_minor : Math.abs(rawAmountMinor),
          entryType: (rawEntryType === "income" || rawEntryType === "transfer" ? rawEntryType : row.entry_type) as "expense" | "income" | "transfer",
          transferDirection: rawTransferDirection === "in" || rawTransferDirection === "out" ? rawTransferDirection : row.transfer_direction,
          importId: row.statement_certified_previous_import_id ?? previousRowCandidate.import_id,
          importRowId: row.statement_certified_previous_import_row_id ?? previousRowCandidate.import_row_id
        };
      } catch {
        // Fall through to the legacy previous-column fallback.
      }
    }

    return {
      transactionDate: row.statement_certified_previous_transaction_date ?? row.transaction_date,
      postDate: row.statement_certified_previous_post_date ?? row.post_date ?? row.transaction_date,
      description: row.statement_certified_previous_description ?? row.description,
        amountMinor: row.statement_certified_previous_amount_minor ?? row.amount_minor,
        entryType: row.statement_certified_previous_entry_type ?? row.entry_type,
        transferDirection: row.statement_certified_previous_transfer_direction ?? row.transfer_direction,
        importId: row.statement_certified_previous_import_id,
        importRowId: row.statement_certified_previous_import_row_id
      };
  }

  const matchingCandidates = candidates
    .map((candidate) => {
      try {
        const rawRow = JSON.parse(candidate.raw_row_json) as Record<string, unknown>;
        const rawDescription = typeof rawRow.description === "string" ? rawRow.description : "";
        const rawAmountMinor = readSignedMinorFromRawImportRow(rawRow);
        const rawEntryType = typeof rawRow.type === "string" ? rawRow.type.toLowerCase() : undefined;
        const rawTransferDirection = typeof rawRow.transferDirection === "string"
          ? rawRow.transferDirection.toLowerCase()
          : typeof rawRow.transfer_direction === "string"
            ? rawRow.transfer_direction.toLowerCase()
            : undefined;
        const rawDate = normalizeDateString(
          typeof rawRow.date === "string"
            ? rawRow.date
            : typeof rawRow.transactionDate === "string"
              ? rawRow.transactionDate
              : typeof rawRow["transaction date"] === "string"
                ? rawRow["transaction date"]
                : ""
        );

        if (!rawDescription || rawAmountMinor == null || !rawDate) {
          return null;
        }

        if (normalizeDescriptionForMatch(rawDescription) !== normalizeDescriptionForMatch(row.description)) {
          return null;
        }

        if (rawAmountMinor !== row.amount_minor) {
          return null;
        }

        if (rawEntryType && rawEntryType !== row.entry_type) {
          return null;
        }

        if (rawTransferDirection && row.transfer_direction && rawTransferDirection !== row.transfer_direction) {
          return null;
        }

        return {
          candidate,
          rawDate,
          dayDistance: Math.abs(daysBetween(rawDate, row.transaction_date))
        };
      } catch {
        return null;
      }
    })
    .filter((item): item is { candidate: { import_row_id: string; import_id: string; raw_row_json: string; imported_at: string }; rawDate: string; dayDistance: number } => Boolean(item))
    .sort((left, right) => (
      left.dayDistance - right.dayDistance
      || right.candidate.imported_at.localeCompare(left.candidate.imported_at)
    ));

  const bestCandidate = matchingCandidates[0];
  if (!bestCandidate) {
    return null;
  }

  const tiedCandidates = matchingCandidates.filter((item) => item.dayDistance === bestCandidate.dayDistance);
  if (tiedCandidates.length > 1) {
    return null;
  }

  return {
    transactionDate: bestCandidate.rawDate,
    postDate: bestCandidate.rawDate,
    description: (() => {
      try {
        const rawRow = JSON.parse(bestCandidate.candidate.raw_row_json) as Record<string, unknown>;
        return typeof rawRow.description === "string" ? rawRow.description : row.description;
      } catch {
        return row.description;
      }
    })(),
    amountMinor: (() => {
      try {
        const rawRow = JSON.parse(bestCandidate.candidate.raw_row_json) as Record<string, unknown>;
        const rawAmountMinor = readSignedMinorFromRawImportRow(rawRow);
        return rawAmountMinor == null ? row.amount_minor : Math.abs(rawAmountMinor);
      } catch {
        return row.amount_minor;
      }
    })(),
    entryType: (() => {
      try {
        const rawRow = JSON.parse(bestCandidate.candidate.raw_row_json) as Record<string, unknown>;
        const rawEntryType = typeof rawRow.type === "string" ? rawRow.type.toLowerCase() : undefined;
        return (rawEntryType === "income" || rawEntryType === "transfer" ? rawEntryType : row.entry_type) as "expense" | "income" | "transfer";
      } catch {
        return row.entry_type;
      }
    })(),
    transferDirection: (() => {
      try {
        const rawRow = JSON.parse(bestCandidate.candidate.raw_row_json) as Record<string, unknown>;
        const rawTransferDirection = typeof rawRow.transferDirection === "string"
          ? rawRow.transferDirection.toLowerCase()
          : typeof rawRow.transfer_direction === "string"
            ? rawRow.transfer_direction.toLowerCase()
            : undefined;
        return rawTransferDirection === "in" || rawTransferDirection === "out" ? rawTransferDirection : row.transfer_direction;
      } catch {
        return row.transfer_direction;
      }
    })(),
    importId: bestCandidate.candidate.import_id,
    importRowId: bestCandidate.candidate.import_row_id
  };
}

function readSignedMinorFromRawImportRow(rawRow: Record<string, unknown>) {
  const isString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
  const parseAmount = (value: unknown) => {
    if (typeof value === "number") {
      return Number.isFinite(value) ? Math.round(value * 100) : null;
    }
    if (!isString(value)) {
      return null;
    }
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
  };

  const amount = parseAmount(rawRow.amount ?? rawRow.expense ?? rawRow.income);
  if (amount == null) {
    return null;
  }

  const rawType = isString(rawRow.type) ? rawRow.type.toLowerCase() : "";
  const hasIncomeField = isString(rawRow.income);
  const hasExpenseField = isString(rawRow.expense);

  if (rawType === "income" || hasIncomeField) {
    return Math.abs(amount);
  }

  if (rawType === "expense" || hasExpenseField) {
    return -Math.abs(amount);
  }

  return amount;
}

// Another completed import has a certificate for this account and month,
// so the month's checkpoint is still saved. Binds household, account,
// month and the import being rolled back.
const OTHER_IMPORT_SAVES_CHECKPOINT_SQL = `EXISTS (
  SELECT 1
  FROM statement_reconciliation_certificates other_certificate
  JOIN imports other_import ON other_import.id = other_certificate.import_id
  WHERE other_certificate.household_id = ?
    AND other_certificate.account_id = ?
    AND other_certificate.checkpoint_month = ?
    AND other_certificate.import_id != ?
    AND other_import.status = 'completed'
)`;

// Records the statement-chain gaps a PDF rollback opens (a later month that
// now lacks its earlier statement).
async function buildStatementChainBreakStatementsForRollback(db: D1Database, importId: string) {
  const certificates = await db
    .prepare(`
      SELECT account_id, checkpoint_month
      FROM statement_reconciliation_certificates
      WHERE household_id = ? AND import_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .all<{
      account_id: string;
      checkpoint_month: string;
    }>();

  if (!certificates.results.length) {
    return [];
  }

  const blockers: D1PreparedStatement[] = [];
  for (const certificate of certificates.results) {
    // Another import still saves this month: no gap opens.
    const stillSaved = await db
      .prepare(`SELECT ${OTHER_IMPORT_SAVES_CHECKPOINT_SQL} AS saved`)
      .bind(DEFAULT_HOUSEHOLD_ID, certificate.account_id, certificate.checkpoint_month, importId)
      .first<{ saved: number }>();
    if (stillSaved?.saved) {
      continue;
    }
    const earlierCheckpoint = await db
      .prepare(`
        SELECT 1
        FROM account_balance_checkpoints
        WHERE household_id = ?
          AND account_id = ?
          AND checkpoint_month < ?
        LIMIT 1
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, certificate.account_id, certificate.checkpoint_month)
      .first<{ 1: number }>();

    if (!earlierCheckpoint) {
      continue;
    }

    blockers.push(
      db
        .prepare(`
          INSERT INTO statement_chain_breaks (
            id, household_id, account_id, missing_checkpoint_month
          ) VALUES (?, ?, ?, ?)
          ON CONFLICT(household_id, account_id, missing_checkpoint_month) DO NOTHING
        `)
        .bind(
          `statement-chain-break-${crypto.randomUUID()}`,
          DEFAULT_HOUSEHOLD_ID,
          certificate.account_id,
          certificate.checkpoint_month
        )
    );
  }

  return blockers;
}

function buildStatementChainBreakClearStatements(
  db: D1Database,
  input: {
    checkpoints: StatementCheckpointDraftDto[];
    statementControlRows: ImportPreviewRowDto[];
    accountsById: Map<string, { id: string; account_name: string; account_kind: string; opening_balance_minor?: number }>;
    accountRowsByName: Map<string, { id: string; account_name: string; account_kind: string; opening_balance_minor?: number }[]>;
  }
) {
  const statements: D1PreparedStatement[] = [];
  for (const checkpoint of input.checkpoints) {
    const account = resolveImportCheckpointAccount(
      input.accountsById,
      input.accountRowsByName,
      checkpoint,
      input.statementControlRows
    );
    if (!account) {
      continue;
    }

    statements.push(
      db
        .prepare(`
          DELETE FROM statement_chain_breaks
          WHERE household_id = ?
            AND account_id = ?
            AND missing_checkpoint_month = ?
        `)
        .bind(DEFAULT_HOUSEHOLD_ID, account.id, checkpoint.checkpointMonth)
    );
  }

  return statements;
}

// Removes an import's own rows and statement metadata: its checkpoints and
// certificates, its certification of existing entries, split links to its
// entries, its entries and its import rows. Reads the certificates now.
async function buildImportBatchCleanupStatements(db: D1Database, importId: string) {
  return [
    ...await buildStatementImportMetadataCleanupStatements(db, importId),
    buildStatementFixCleanupStatement(db, importId),
    buildTransferLinkCleanupStatement(db, importId),
    buildInvestmentValueCleanupStatement(db, importId),
    buildStatementCertificationResetStatement(db, importId),
    db
      .prepare(`
        UPDATE split_expenses
        SET linked_transaction_id = NULL
        WHERE household_id = ?
          AND linked_transaction_id IN (
            SELECT id FROM transactions WHERE household_id = ? AND import_id = ?
          )
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID, importId),
    db
      .prepare(`
        UPDATE split_settlements
        SET linked_transaction_id = NULL
        WHERE household_id = ?
          AND linked_transaction_id IN (
            SELECT id FROM transactions WHERE household_id = ? AND import_id = ?
          )
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID, importId),
    db
      .prepare("DELETE FROM transactions WHERE household_id = ? AND import_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, importId),
    db
      .prepare(`
        DELETE FROM import_rows
        WHERE import_id IN (
          SELECT id FROM imports WHERE household_id = ? AND id = ?
        )
        `)
      .bind(DEFAULT_HOUSEHOLD_ID, importId)
  ];
}

function buildStatementCertificationResetStatement(db: D1Database, importId: string) {
  return db
    .prepare(`
      UPDATE transactions
      SET bank_certification_status = 'provisional',
        statement_certified_import_id = NULL,
        statement_certified_import_row_id = NULL,
        statement_certified_at = NULL,
        statement_certified_previous_import_id = NULL,
        statement_certified_previous_import_row_id = NULL,
        statement_certified_previous_transaction_date = NULL,
        statement_certified_previous_post_date = NULL,
        statement_certified_previous_description = NULL,
        statement_certified_previous_amount_minor = NULL,
        statement_certified_previous_entry_type = NULL,
        statement_certified_previous_transfer_direction = NULL,
        updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ?
        AND statement_certified_import_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId);
}

async function buildStatementImportMetadataCleanupStatements(db: D1Database, importId: string) {
  const certificates = await db
    .prepare(`
      SELECT
        account_id,
        checkpoint_month,
        statement_start_date,
        statement_end_date,
        statement_balance_minor
      FROM statement_reconciliation_certificates
      WHERE household_id = ? AND import_id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, importId)
    .all<{
      account_id: string;
      checkpoint_month: string;
      statement_start_date: string | null;
      statement_end_date: string | null;
      statement_balance_minor: number;
    }>();

  // A statement saved twice (uploaded again and saved anyway) has one
  // checkpoint that both imports claim: it goes only with the last of them.
  const statements = certificates.results.map((certificate) => db
    .prepare(`
      DELETE FROM account_balance_checkpoints
      WHERE household_id = ?
        AND account_id = ?
        AND checkpoint_month = ?
        AND COALESCE(statement_start_date, '') = COALESCE(?, '')
        AND COALESCE(statement_end_date, '') = COALESCE(?, '')
        AND statement_balance_minor = ?
        AND NOT ${OTHER_IMPORT_SAVES_CHECKPOINT_SQL}
    `)
    .bind(
      DEFAULT_HOUSEHOLD_ID,
      certificate.account_id,
      certificate.checkpoint_month,
      certificate.statement_start_date,
      certificate.statement_end_date,
      certificate.statement_balance_minor,
      DEFAULT_HOUSEHOLD_ID,
      certificate.account_id,
      certificate.checkpoint_month,
      importId
    ));

  statements.push(db
    .prepare("DELETE FROM statement_reconciliation_certificates WHERE household_id = ? AND import_id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, importId));
  return statements;
}

// A bank's reversal of its own charge ("CR LATE CHARGE") kept in Fees takes
// the charge back out of Fees, the way a refund offsets its category.
function offsetsFeesCategory(row: { entryType: string; categoryName?: string | null; description: string }) {
  return row.entryType === "income"
    && row.categoryName === "Fees"
    && Boolean(classifyBankCharge(row.description)?.isReversal);
}

// A statement's minimum payment in cents, or nothing when it is missing or
// not a positive whole amount.
function normalizeMinimumPaymentMinor(value: unknown) {
  const amount = Math.round(Number(value));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

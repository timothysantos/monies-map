import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import {
  buildImportRowHash,
  compareDescriptionSimilarity,
  countSharedTokens,
  computeCheckpointLedgerBalanceMinor,
  daysBetween,
  extractTransactionDateHint,
  getMonthEndDate,
  getSignedLedgerAmountMinor,
  hasCompactMerchantContainment,
  normalizeAccountOpeningBalanceMinor,
  normalizeDescriptionForMatch,
  normalizeDateString,
  normalizeImportRow,
  normalizeStatementBalanceInputMinor,
  normalizeStatementDate
} from "./app-repository-helpers";
import { loadCategories } from "./app-repository-categories";
import { loadCategoryMatchRules, matchCategoryRule } from "./app-repository-category-match-rules";
import { loadAccounts } from "./app-repository-settings";
import { getImportDescriptionQualityIssue } from "./import-description-quality";
import { loadClosedStatementPeriods, type ClosedStatementPeriod } from "./closed-statement-periods";
import { formatForeignAmount } from "./foreign-currency";
import { entryAddedByFromReference } from "./entry-source";
import { findNoLongerListedEntries, loadUnlistedEstimates } from "./import-no-longer-listed-entries";
import { findReplacementRows } from "./import-replacement-rows";
import { findChargedAgainPairs, loadChargedAgainEntries } from "./import-charged-again";
import { loadWrongCardEvidence, readWrongCardEntries, toWrongCardDuplicateDtos } from "./import-wrong-card-duplicates";
import {
  diagnoseStatementMismatches,
  getFixKey,
  getStatementFixRejection,
  toDiagnosisAccount
} from "./statement-mismatch-diagnosis";
import {
  canSuppressCertifiedStatementDuplicate,
  getDuplicateCandidateMaxDayDistance,
  isRowBeforeLateUnpostedEntry
} from "./import-preview-match-policy";
import {
  createRepetitionIndex,
  hasCardPaymentAppPrefix,
  isCardMerchantPrefixMatch,
  readCardForeignAmountMinor,
  getDuplicateCandidateDayDistance,
  getDuplicateMatchKind,
  getExistingTransactionDateContext,
  getPreviewRowDateContext,
  getTokenSimilarity
} from "./statement-row-matching";
import type {
  AccountDto,
  ImportOverlapDto,
  ImportPreviewDto,
  ImportPreviewRowDto,
  ImportPreviewStatementReconciliationDto,
  StatementCheckpointDraftDto,
  StatementDiagnosisDto,
  StatementFixDto
} from "../types/dto";
import { cleanStatementNotices } from "./statement-notices";
import { attachInvestmentTransferMatches } from "./import-investment-statement";
import { applyPayeeRulesToPreviewRows } from "./import-payee-rules";
import { loadPayeeRules } from "./app-repository-payee-rules";
import { attachClearPairTransferMatches } from "./import-clear-pairs";
import { buildImportPreviewInvestmentValues, isInvestmentValueCheckpoint } from "./import-investment-values";

// The ledger read is the preview's largest (10k rows on a large household).
// As arrays with one header row it is a fraction of the bytes of one object
// per row, each repeating every column name, and decoding that reply was
// most of the preview's CPU time.
function rowsFromRaw<Row>(table: unknown[][]): Row[] {
  const [columns = [], ...values] = table as [string[], ...unknown[][]];
  return values.map((value) => {
    const row: Record<string, unknown> = {};
    for (let index = 0; index < columns.length; index += 1) {
      row[columns[index]] = value[index];
    }
    return row as Row;
  });
}

export async function buildImportPreview(
  db: D1Database,
  input: {
    sourceLabel: string;
    rows: Record<string, string>[];
    defaultAccountName?: string;
    ownershipType: "direct" | "shared";
    ownerName?: string;
    splitBasisPoints?: number;
    sourceType?: "csv" | "pdf" | "manual";
    statementCheckpoints?: StatementCheckpointDraftDto[];
    // Statement fixes the user approved. They are applied to the ledger this
    // preview sees, so the check shows the result; the commit writes them.
    statementFixes?: StatementFixDto[];
    // Entries charged again at a different amount that the person chose to
    // replace with the bank's charge: a statement's check leaves them out.
    chargedAgainReplacedIds?: string[];
  }
): Promise<ImportPreviewDto> {
  // The whole counted ledger is read once: the matching below needs it, and
  // the accounts' balances and statement history are folded from the same
  // rows instead of two more full reads (loadAccounts' ledgerRows). Every
  // read here is independent, so they go together.
  const ledgerRead = db
    .prepare(`
      SELECT
        imports.id AS import_id,
        COALESCE(imports.source_type, 'manual') AS source_type,
        transactions.id AS transaction_id,
        transactions.account_id,
        transactions.transaction_date,
        transactions.post_date,
        transactions.description,
        transactions.note,
        transactions.external_reference,
        transactions.amount_minor,
        transactions.entry_type,
        transactions.transfer_direction,
        transactions.bank_certification_status,
        transactions.transfer_group_id,
        transactions.currency,
        transactions.original_amount_minor,
        transactions.original_currency,
        accounts.account_name,
        imports.imported_at,
        COALESCE(statement_import_rows.normalized_hash, import_rows.normalized_hash) AS normalized_hash,
        import_rows.promoted_entry_snapshot_json IS NOT NULL AS promotes_manual_entry
      FROM transactions
      LEFT JOIN imports ON imports.id = transactions.import_id
      LEFT JOIN import_rows ON import_rows.id = transactions.import_row_id
      LEFT JOIN import_rows AS statement_import_rows ON statement_import_rows.id = transactions.statement_certified_import_row_id
      INNER JOIN accounts ON accounts.id = transactions.account_id
      WHERE transactions.household_id = ?
        AND (transactions.import_id IS NULL OR imports.status = 'completed')
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .raw({ columnNames: true })
    .then((table) => rowsFromRaw<{
      import_id: string | null;
      source_type: "csv" | "pdf" | "manual";
      transaction_id: string;
      account_id: string;
      transaction_date: string;
      post_date: string | null;
      description: string;
      note: string | null;
      external_reference: string | null;
      amount_minor: number;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
      bank_certification_status: "provisional" | "statement_certified";
      transfer_group_id: string | null;
      currency: string;
      original_amount_minor: number | null;
      original_currency: string | null;
      account_name: string;
      imported_at: string | null;
      normalized_hash: string | null;
      promotes_manual_entry: number;
    }>(table));
  // The reads that need nothing from the file go with them: the payee
  // rules, the confirmed statement periods (not for a statement) and, when
  // a statement section names its card's last four digits, the accounts
  // that remember theirs (used only for a section no name matches).
  const [accounts, categories, categoryMatchRules, ledgerResults, payeeRules, certifiedStatementPeriods, accountsWithLast4] = await Promise.all([
    loadAccounts(db, { ledgerRows: ledgerRead }),
    loadCategories(db),
    loadCategoryMatchRules(db),
    ledgerRead,
    loadPayeeRules(db),
    input.sourceType === "pdf" ? Promise.resolve([]) : loadClosedStatementPeriods(db),
    (input.statementCheckpoints ?? []).some((checkpoint) => checkpoint.accountLast4) ? loadAccountsWithLast4(db) : Promise.resolve([])
  ]);
  const existingTransactions = { results: ledgerResults };
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const accountsByName = groupAccountsByName(accounts);
  // A statement section whose name matches no account is matched by the
  // card's last four digits, remembered from an earlier statement commit.
  const statementAccountMatches = matchStatementAccountsByCardLast4(accountsWithLast4, {
    checkpoints: input.statementCheckpoints ?? [],
    resolveByName: (checkpoint) => resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName),
    accountsById
  });
  const accountByStatementName = new Map(statementAccountMatches.map((match) => [match.detectedAccountName, accountsById.get(match.accountId)!]));
  const resolvedCheckpoints = (input.statementCheckpoints ?? []).map((checkpoint) => {
    const match = accountByStatementName.get(checkpoint.detectedAccountName ?? checkpoint.accountName);
    return match && !checkpoint.accountId
      ? { ...checkpoint, accountId: match.id, accountName: match.name, detectedAccountName: checkpoint.detectedAccountName ?? checkpoint.accountName }
      : checkpoint;
  });
  // An investment statement's value is not a bank balance: it is shown and
  // saved apart and never reaches the statement reconciliation below.
  const valueCheckpoints = resolvedCheckpoints.filter(isInvestmentValueCheckpoint).map((checkpoint) => {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    return account && !checkpoint.accountId
      ? { ...checkpoint, accountId: account.id, accountName: account.name, detectedAccountName: checkpoint.detectedAccountName ?? checkpoint.accountName }
      : checkpoint;
  });
  const statementCheckpoints = resolvedCheckpoints.filter((checkpoint) => !isInvestmentValueCheckpoint(checkpoint));
  const statementCards = statementCheckpoints.flatMap((checkpoint) => {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    return account ? [{
      accountId: account.id,
      checkpointMonth: checkpoint.checkpointMonth,
      endDate: normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth)
    }] : [];
  });
  const { ledgerRows, appliedFixes, rejectedFixes } = applyStatementFixesToLedgerRows({
    fixes: input.statementFixes ?? [],
    sourceType: input.sourceType ?? "csv",
    ledgerRows: existingTransactions.results,
    accountsById,
    statementCards
  });
  const movedEntryIdsByStatementRowIndex = new Map(appliedFixes.flatMap((fix) => (
    fix.kind === "move_to_statement_account" ? [[fix.statementRowIndex, fix.entryId] as const] : []
  )));
  const accountNames = new Set(accounts.map((account) => account.name));
  const categoryNames = new Set(categories.map((category) => category.name));
  const unknownAccounts = new Set<string>();
  const unknownCategories = new Set<string>();
  const previewRows: ImportPreviewRowDto[] = [];
  const validationErrors: string[] = [];
  const claimedReconciliationTargetIds = new Set<string>();
  // Confirmed statement periods per account. A mid-cycle row dated inside one
  // must already be on that statement (see applyCertifiedStatementCoverage).
  const claimedStatementCoverIds = new Set<string>();
  const matchContext = buildPreviewMatchContext(input.rows, ledgerRows, input.defaultAccountName);
  for (const [index, rawRow] of input.rows.entries()) {
    const normalized = normalizeImportRow(rawRow);
    if (normalized.errors.length) {
      validationErrors.push(`Row ${index + 1}: ${normalized.errors.join(", ")}`);
      continue;
    }
    const normalizedDescription = normalized.description!;
    const descriptionQualityIssue = getImportDescriptionQualityIssue(normalizedDescription);
    if (descriptionQualityIssue) {
      validationErrors.push(`Row ${index + 1}: ${descriptionQualityIssue}`);
      continue;
    }
    const inferredAccountName = normalized.accountName ?? input.defaultAccountName;
    let inferredEntryType = normalized.entryType;
    let inferredTransferDirection = normalized.transferDirection;
    let inferredCategoryName = normalized.categoryName ?? "Other";

    // User-maintained match rules are the correction layer above parser guesses.
    // This lets a rule like "NETS Debit-Consumer -> Food & Drinks" fix an import
    // row even when a bank-specific parser made a broader first guess.
    const matchedCategoryName = matchCategoryRule(normalizedDescription, categoryMatchRules);
    if (matchedCategoryName) {
      inferredCategoryName = matchedCategoryName;
    }

    if (inferredCategoryName === "Transfer") {
      inferredEntryType = "transfer";
      inferredTransferDirection = normalized.transferDirection ?? (normalized.entryType === "income" ? "in" : "out");
    }

    if (inferredEntryType === "transfer") {
      inferredCategoryName = "Transfer";
    }


    if (inferredCategoryName && !categoryNames.has(inferredCategoryName)) {
      unknownCategories.add(inferredCategoryName);
      inferredCategoryName = "Other";
    }

    const statementAccountName = rawRow.statementAccountName || rawRow.statementAccount || rawRow.account;
    const inferredAccount = resolvePreviewAccount(accountsById, accountsByName, normalized.accountId, inferredAccountName)
      ?? (normalized.accountId ? undefined : accountByStatementName.get(statementAccountName ?? inferredAccountName ?? ""));
    if (inferredAccountName && !accountNames.has(inferredAccountName) && !inferredAccount) {
      unknownAccounts.add(inferredAccountName);
    }
    const inferredOwnerName = input.ownershipType === "direct"
      ? getDirectOwnerNameForAccount(inferredAccount, input.ownerName)
      : undefined;

    const previewRow: ImportPreviewRowDto = {
      rowId: `preview-${index + 1}`,
      rowIndex: index + 1,
      date: normalized.date!,
      description: normalizedDescription,
      amountMinor: normalized.amountMinor!,
      entryType: inferredEntryType,
      transferDirection: inferredTransferDirection,
      accountId: inferredAccount?.id,
      accountName: inferredAccount?.name ?? inferredAccountName,
      statementAccountName,
      categoryName: inferredCategoryName,
      ownershipType: input.ownershipType,
      ownerName: inferredOwnerName,
      splitBasisPoints: input.ownershipType === "shared" ? Math.max(0, Math.min(10000, input.splitBasisPoints ?? 5000)) : 10000,
      note: normalized.note,
      rawRow
    };
    const requestedCommitStatus = getRequestedCommitStatus(rawRow);
    // An approved move names the statement row that certifies the moved entry.
    const requestedReconciliationTargetTransactionId = getRequestedReconciliationTargetTransactionId(rawRow)
      ?? movedEntryIdsByStatementRowIndex.get(index + 1);
    const previewRowDateContext = getPreviewRowDateContext(previewRow);
    let exactDuplicateMatch = findExactDuplicateSuppressionMatch({
      previewRow,
      previewRowDateContext,
      existingRows: ledgerRows,
      incomingSourceType: input.sourceType,
      excludedTransactionIds: claimedReconciliationTargetIds,
      matchContext
    });
    const reconciliationMatches = exactDuplicateMatch
      ? []
      : findReconciliationMatches({
        previewRow,
        previewRowDateContext,
        existingRows: ledgerRows,
        incomingSourceType: input.sourceType,
        excludedTransactionIds: claimedReconciliationTargetIds,
        statementEndDate: statementCards.find((card) => card.accountId === previewRow.accountId)?.endDate,
        matchContext
      });

    // Exact duplicate suppression is the raw identity lane. It must run before
    // promotion and reconciliation guards so overlapping bank files can auto-skip
    // rows that are already in the ledger, even when those rows are otherwise
    // isolated from reconciliation.
    if (exactDuplicateMatch) {
      previewRow.reconciliationMatch = exactDuplicateMatch;
      previewRow.reconciliationMatchCount = 1;
    } else {
      previewRow.reconciliationMatches = reconciliationMatches;
    }

    const strongestMatch = previewRow.reconciliationMatches?.[0]?.matchKind ?? previewRow.reconciliationMatch?.matchKind;
    previewRow.commitStatus = requestedCommitStatus ?? getDefaultCommitStatus(strongestMatch);
    previewRow.commitStatusExplicit = Boolean(requestedCommitStatus);
    previewRow.commitStatusReason = getCommitStatusReason(previewRow.commitStatus, strongestMatch);
    applyExactDuplicateSuppressionReason(previewRow, input.sourceType);
    applySourceAuthorityToPreviewRow(previewRow, input.sourceType);
    applyRequestedReconciliationTargetToPreviewRow(
      previewRow,
      input.sourceType,
      requestedReconciliationTargetTransactionId
    );
    if (previewRow.reconciliationTargetTransactionId) {
      claimedReconciliationTargetIds.add(previewRow.reconciliationTargetTransactionId);
    }
    // One ledger entry absorbs at most one file row. Genuine repeats (three
    // S$6.35 charges on one day, each with its own bank reference) are
    // identical rows, so without this every one of them was skipped against
    // the single entry an earlier export had already added.
    if (exactDuplicateMatch) {
      claimedReconciliationTargetIds.add(exactDuplicateMatch.existingTransactionId);
    }
    applyCertifiedStatementCoverage({
      previewRow,
      previewRowDateContext,
      ledgerRows,
      certifiedStatementPeriods,
      claimedStatementCoverIds,
      requestedCommitStatus,
      matchContext
    });
    previewRows.push(previewRow);

  }

  if (validationErrors.length) {
    throw new Error(`Import validation failed. ${validationErrors.join(" | ")}`);
  }

  // Investment statements: pair each contribution with the bank entry that
  // paid it, and say what value the statement will save. An account that
  // cannot be found yet joins the unknown accounts, so the statement can be
  // mapped or the account created, as for a bank statement.
  attachInvestmentTransferMatches({ previewRows, valueCheckpoints, ledgerRows, accountsById });
  // The reads below need only what the rows already say (their dates and
  // accounts, which nothing after this changes) or the statement sections,
  // so they start together, beside the clear pairs' read; each is still
  // used where it was.
  const investmentValuesRead = settleLater(buildImportPreviewInvestmentValues(db, valueCheckpoints, new Map(accounts.map((account) => [account.id, account]))));
  const overlapImportsRead = settleLater(findOverlappingImports(db, previewRows));
  const statementChainBreaksRead = settleLater(loadStatementChainBreaks(db, statementCheckpoints));
  const wrongCardEntriesRead = readWrongCardEntries(db, { sourceType: input.sourceType, previewRows });
  if (wrongCardEntriesRead) settleLater(wrongCardEntriesRead);
  // Card payments and the bank payments they came from: Check's clear pairs,
  // with this file's rows added, offered ticked for the commit to link.
  await attachClearPairTransferMatches(db, { previewRows, ledgerRows, accountsById });
  // Payments the person said what they are before ("Who you pay").
  applyPayeeRulesToPreviewRows(previewRows, payeeRules.rules, categoryNames);
  const investmentValues = await investmentValuesRead;
  for (const value of investmentValues) {
    if (!value.accountId) {
      unknownAccounts.add(value.detectedAccountName);
    }
  }

  const overlapImports = await overlapImportsRead;
  const statementChainBreaks = await statementChainBreaksRead;
  autoIncludeDuplicateMatchesExplainedByStatementBalance({
    accounts,
    existingRows: ledgerRows,
    previewRows,
    statementCheckpoints: statementCheckpoints
  });
  autoIncludeCurrentPeriodStatementRowsReplacingPriorCertifiedMatches({
    accounts,
    existingRows: ledgerRows,
    previewRows,
    sourceType: input.sourceType,
    statementCheckpoints: statementCheckpoints
  });
  prioritizeCertifiedRowsExplainingStatementMismatch({
    accounts,
    existingRows: ledgerRows,
    previewRows,
    statementCheckpoints: statementCheckpoints
  });
  const visibleReconciliationRows = previewRows.filter((row) => row.reconciliationMatches?.length);
  const reconciliationCandidates = visibleReconciliationRows.flatMap((row) => row.reconciliationMatches ?? []).slice(0, 8);
  // The person's entries the shop charged again at another amount. On a
  // statement, the ones the person replaced with the bank's charge are left
  // out of the balance the check works out, as the commit will remove them.
  const chargedAgainPairs = findChargedAgainPairs({
    previewRows,
    ledgerRows,
    periods: input.sourceType === "pdf" ? buildStatementPeriods(statementCheckpoints, accountsById, accountsByName) : undefined
  });
  const chargedAgainReplacedIds = new Set((input.chargedAgainReplacedIds ?? []).filter((id) => (
    chargedAgainPairs.some((pair) => pair.entry.transaction_id === id)
  )));
  const checkedLedgerRows = input.sourceType === "pdf" && chargedAgainReplacedIds.size
    ? ledgerRows.filter((row) => !chargedAgainReplacedIds.has(row.transaction_id))
    : ledgerRows;
  const statementReconciliations = buildImportPreviewStatementReconciliations({
    accounts,
    existingRows: checkedLedgerRows,
    previewRows,
    sourceType: input.sourceType,
    statementCheckpoints: statementCheckpoints,
    statementChainBreaks,
    matchContext
  });
  await attachPreviousStatementImports(db, statementReconciliations);
  markResolvedCertifiedRowsForMatchedStatements(previewRows, statementReconciliations);
  markCertifiedConflictRows(previewRows, statementReconciliations);
  const statementDiagnosis = buildStatementDiagnosis({
    sourceType: input.sourceType ?? "csv",
    accounts,
    statementCheckpoints: statementCheckpoints,
    statementReconciliations,
    previewRows,
    ledgerRows: checkedLedgerRows,
    appliedFixes,
    rejectedFixes
  });
  const wrongCardDuplicates = toWrongCardDuplicateDtos(await loadWrongCardEvidence(db, { sourceType: input.sourceType, previewRows, accounts, entriesRead: wrongCardEntriesRead }));
  // A wrong-card copy is offered there, never here as well; neither is an
  // entry an export removes or a statement supersedes (those are the bank's
  // own rows, never the person's).
  const wrongCardIds = new Set(wrongCardDuplicates.map((item) => item.transactionId));
  const chargedAgainEntries = await loadChargedAgainEntries(db, {
    pairs: chargedAgainPairs.filter((pair) => !wrongCardIds.has(pair.entry.transaction_id)),
    replacedIds: chargedAgainReplacedIds
  });
  const exceptionSummary = buildImportPreviewExceptionSummary({
    unknownAccountCount: unknownAccounts.size,
    unknownCategoryCount: unknownCategories.size,
    reconciliationCandidateCount: visibleReconciliationRows.length,
    overlappingImportCount: overlapImports.length,
    previewRows,
    statementReconciliations
  });

  return {
    sourceLabel: input.sourceLabel,
    parserKey: "generic_csv",
    importedRows: previewRows.length,
    previewRows,
    unknownAccounts: Array.from(unknownAccounts).sort(),
    unknownCategories: Array.from(unknownCategories).sort(),
    reconciliationCandidateCount: visibleReconciliationRows.length,
    overlappingImportCount: overlapImports.length,
    overlapImports,
    startDate: previewRows.length ? previewRows.map((row) => row.date).sort()[0] : undefined,
    endDate: previewRows.length ? previewRows.map((row) => row.date).sort().at(-1) : undefined,
    accountNames: Array.from(new Set(previewRows.map((row) => row.accountName).filter((accountName): accountName is string => Boolean(accountName)))).sort(),
    reconciliationCandidates,
    statementReconciliations,
    ...(investmentValues.length ? { investmentValues } : {}),
    exceptionSummary,
    ...(statementDiagnosis ? { statementDiagnosis } : {}),
    ...(statementAccountMatches.length ? { statementAccountMatches } : {}),
    ...(chargedAgainEntries.length ? { chargedAgainEntries } : {}),
    ...(input.sourceType !== "pdf" ? {
      noLongerListedEntries: findNoLongerListedEntries({ sourceType: input.sourceType, previewRows, ledgerRows }),
      unlistedEstimates: await loadUnlistedEstimates(db, { sourceType: input.sourceType, previewRows, ledgerRows }),
      ...(wrongCardDuplicates.length ? { wrongCardDuplicates } : {})
    } : {})
  };
}

// Each statement card's period by account, for the charged-again check.
function buildStatementPeriods(
  checkpoints: StatementCheckpointDraftDto[],
  accountsById: Map<string, AccountDto>,
  accountsByName: ReturnType<typeof groupAccountsByName>
) {
  const periods = new Map<string, { first: string; last: string }>();
  for (const checkpoint of checkpoints) {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    const first = normalizeStatementDate(checkpoint.statementStartDate);
    const last = normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth);
    if (account && first) {
      periods.set(account.id, { first, last });
    }
  }
  return periods;
}

// A started read handed to an await further down: a failure still fails
// that await, never as an unhandled rejection before it.
function settleLater<T>(read: Promise<T>) {
  read.catch(() => undefined);
  return read;
}

async function loadAccountsWithLast4(db: D1Database) {
  const result = await db
    .prepare("SELECT id, last4 FROM accounts WHERE household_id = ? AND last4 IS NOT NULL")
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{ id: string; last4: string }>();
  return result.results;
}

function matchStatementAccountsByCardLast4(accountsWithLast4: Array<{ id: string; last4: string }>, input: {
  checkpoints: StatementCheckpointDraftDto[];
  resolveByName: (checkpoint: StatementCheckpointDraftDto) => AccountDto | undefined;
  accountsById: Map<string, AccountDto>;
}): NonNullable<ImportPreviewDto["statementAccountMatches"]> {
  const unmatched = input.checkpoints.filter((checkpoint) => checkpoint.accountLast4 && !input.resolveByName(checkpoint));
  if (!unmatched.length) {
    return [];
  }
  return unmatched.flatMap((checkpoint) => {
    const candidates = accountsWithLast4.filter((row) => row.last4 === checkpoint.accountLast4);
    const account = candidates.length === 1 ? input.accountsById.get(candidates[0].id) : undefined;
    return account ? [{
      detectedAccountName: checkpoint.detectedAccountName ?? checkpoint.accountName,
      accountId: account.id,
      accountName: account.name,
      matchedBy: "card_last4" as const
    }] : [];
  });
}

// A confirmed statement is the complete record for its period. A mid-cycle
// row (CSV/XLS/manual) whose posted date falls inside one for its account is
// therefore either on that statement or not a real charge on that card:
// - one of the statement's certified entries with the same signed amount,
//   inside the velocity window and not taken by another row, covers it: the
//   row is skipped as already on the statement, however the export words it;
// - nothing covers it: it was bought before the cut-off and billed on the
//   next statement. It is included and the commit posts it the day after the
//   statement closed (closed-statement-periods.ts), so it never unbalances
//   the closed statement.
// Rows the earlier lanes already handled (an exact duplicate, a promotion of
// a manual entry, an explicit user choice) are only labelled.
function applyCertifiedStatementCoverage(input: {
  previewRow: ImportPreviewRowDto;
  previewRowDateContext: ReturnType<typeof getPreviewRowDateContext>;
  ledgerRows: PreviewLedgerRow[];
  certifiedStatementPeriods: ClosedStatementPeriod[];
  claimedStatementCoverIds: Set<string>;
  requestedCommitStatus?: "included" | "skipped" | "needs_review";
  matchContext: PreviewMatchContext;
}) {
  const { previewRow } = input;
  const period = previewRow.accountId
    ? input.certifiedStatementPeriods.find((item) => (
      item.accountId === previewRow.accountId
      && isDateWithinRange(previewRow.date, item.startDate ?? undefined, item.endDate)
    ))
    : undefined;
  if (!period) {
    return;
  }

  const exactCover = previewRow.reconciliationMatch?.existingBankCertificationStatus === "statement_certified"
    ? previewRow.reconciliationMatch.existingTransactionId
    : undefined;
  if (exactCover && previewRow.commitStatus === "skipped") {
    input.claimedStatementCoverIds.add(exactCover);
    previewRow.certifiedStatement = { checkpointMonth: period.checkpointMonth, covered: true };
    return;
  }
  if (input.requestedCommitStatus || previewRow.reconciliationTargetTransactionId || previewRow.commitStatus !== "included") {
    previewRow.certifiedStatement = { checkpointMonth: period.checkpointMonth, covered: false };
    return;
  }

  const rowSignedAmountMinor = getSignedLedgerAmountMinor({
    entry_type: previewRow.entryType,
    transfer_direction: previewRow.transferDirection ?? null,
    amount_minor: previewRow.amountMinor
  });
  const cover = input.ledgerRows
    .filter((row) => (
      row.account_id === previewRow.accountId
      && row.bank_certification_status === "statement_certified"
      && !input.claimedStatementCoverIds.has(row.transaction_id)
      && getExistingRowSignedAmountMinor(row) === rowSignedAmountMinor
    ))
    .map((row) => ({
      row,
      dayDistance: getDuplicateCandidateDayDistance({
        previewRow: input.previewRowDateContext,
        candidate: getExistingTransactionDateContext(row)
      }),
      similarity: compareDescriptionSimilarity(previewRow.description, row.description)
    }))
    .filter((candidate) => candidate.dayDistance <= getDuplicateCandidateMaxDayDistance({
      repeats: input.matchContext.repeats(previewRow.rowIndex, candidate.row.transaction_id)
    }))
    .sort((left, right) => left.dayDistance - right.dayDistance || right.similarity - left.similarity)[0];

  const monthLabel = formatCheckpointMonthForReason(period.checkpointMonth);
  if (cover) {
    input.claimedStatementCoverIds.add(cover.row.transaction_id);
    previewRow.reconciliationMatch = mapCandidateToReconciliationMatch(cover.row, cover.dayDistance === 0 && cover.similarity >= 0.8 ? "exact" : "probable");
    previewRow.reconciliationMatchCount = 1;
    previewRow.reconciliationMatches = undefined;
    previewRow.commitStatus = "skipped";
    previewRow.commitStatusReason = `Already on the confirmed ${monthLabel} statement as ${cover.row.description}.`;
    previewRow.certifiedStatement = { checkpointMonth: period.checkpointMonth, covered: true };
    return;
  }

  // The statement's certified rows are its complete record, so a row it
  // does not have was billed on the next one. The commit posts it the day
  // after this statement closed.
  previewRow.commitStatusReason = `Not on the confirmed ${monthLabel} statement, so it counts toward the next statement.`;
  previewRow.certifiedStatement = { checkpointMonth: period.checkpointMonth, covered: false };
}

function formatCheckpointMonthForReason(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[monthNumber - 1] ?? month} ${year}`;
}

type PreviewLedgerRow = {
  import_id: string | null;
  source_type: "csv" | "pdf" | "manual";
  transaction_id: string;
  account_id: string;
  transaction_date: string;
  post_date: string | null;
  description: string;
  note: string | null;
  amount_minor: number;
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  bank_certification_status: "provisional" | "statement_certified";
  transfer_group_id: string | null;
  currency: string;
  // A foreign currency estimate (foreign-currency.ts): the Wallet amount
  // behind an amount_minor saved at the day's rate.
  original_amount_minor: number | null;
  original_currency: string | null;
  account_name: string;
  normalized_hash: string | null;
  // A manual entry an export promoted rather than created.
  promotes_manual_entry: number;
};

// The velocity rule's repetition test for this preview (DOMAIN.md,
// "Velocity Rule"): a file row and a ledger entry are matched with the tight
// window when either repeats on its own side, the row among the file's rows
// for its account, the entry among the ledger's.
interface PreviewMatchContext {
  repeats(rowIndex: number, transactionId?: string): boolean;
  // The foreign currency estimate a file row stands for, settled across the
  // whole file (pairForeignCurrencyEstimates), or undefined.
  pairedEstimateId(rowIndex: number): string | undefined;
  isEstimatePairedWithAnotherRow(rowIndex: number, transactionId: string): boolean;
}

type PreviewFileCharge = {
  rowIndex: number;
  charge: { accountId: string | undefined; signedAmountMinor: number; description: string } & ReturnType<typeof getPreviewRowDateContext>;
};

function buildPreviewMatchContext(rows: Record<string, string>[], ledgerRows: PreviewLedgerRow[], defaultAccountName?: string): PreviewMatchContext {
  const fileCharges: PreviewFileCharge[] = rows.flatMap((rawRow, index) => {
    const normalized = normalizeImportRow(rawRow);
    if (normalized.errors.length || !normalized.date || !normalized.amountMinor) {
      return [];
    }
    const dateContext = getPreviewRowDateContext({ date: normalized.date, note: normalized.note, rawRow } as ImportPreviewRowDto);
    return [{
      rowIndex: index + 1,
      charge: {
        accountId: normalized.accountId ?? normalized.accountName ?? rawRow.statementAccountName ?? rawRow.statementAccount ?? rawRow.account ?? defaultAccountName,
        signedAmountMinor: getSignedLedgerAmountMinor({
          entry_type: normalized.entryType,
          transfer_direction: normalized.transferDirection ?? null,
          amount_minor: normalized.amountMinor
        }),
        description: normalized.description ?? "",
        ...dateContext
      }
    }];
  });
  const fileRepeats = createRepetitionIndex(fileCharges, (item) => item.charge);
  const fileByRowIndex = new Map(fileCharges.map((item) => [item.rowIndex, item]));
  const ledgerRepeats = createRepetitionIndex(ledgerRows, (row) => ({
    accountId: row.account_id,
    signedAmountMinor: getExistingRowSignedAmountMinor(row),
    description: row.description,
    ...getExistingTransactionDateContext(row)
  }));
  const ledgerById = new Map(ledgerRows.map((row) => [row.transaction_id, row]));
  const repeats = (rowIndex: number, transactionId?: string) => {
    const fileRow = fileByRowIndex.get(rowIndex);
    const ledgerRow = transactionId ? ledgerById.get(transactionId) : undefined;
    return Boolean((fileRow && fileRepeats(fileRow)) || (ledgerRow && ledgerRepeats(ledgerRow)));
  };
  const isOnAccount = (accountKey: string | undefined, row: PreviewLedgerRow) => accountKey === row.account_id || accountKey === row.account_name;
  const fitsEstimate = (fileRow: PreviewFileCharge, row: PreviewLedgerRow) => isOnAccount(fileRow.charge.accountId, row)
    && Math.sign(fileRow.charge.signedAmountMinor) === Math.sign(getExistingRowSignedAmountMinor(row))
    && isEstimateAmountFit(row, Math.abs(fileRow.charge.signedAmountMinor), fileRow.charge.description)
    && getDuplicateCandidateDayDistance({ previewRow: fileRow.charge, candidate: getExistingTransactionDateContext(row) })
      <= getDuplicateCandidateMaxDayDistance({ repeats: repeats(fileRow.rowIndex, row.transaction_id) });
  const estimatePairs = pairForeignCurrencyEstimates(fileCharges, ledgerRows.filter(isForeignCurrencyEstimate), fitsEstimate);
  const pairedRowIndexByEstimateId = new Map([...estimatePairs].map(([rowIndex, transactionId]) => [transactionId, rowIndex]));
  return {
    repeats,
    pairedEstimateId: (rowIndex) => estimatePairs.get(rowIndex),
    isEstimatePairedWithAnotherRow(rowIndex, transactionId) {
      const pairedRowIndex = pairedRowIndexByEstimateId.get(transactionId);
      return pairedRowIndex !== undefined && pairedRowIndex !== rowIndex;
    }
  };
}

// Pairs each foreign currency estimate with the card's row for it, looking
// at the whole file at once so a row that surely belongs to one estimate is
// not counted as a rival for another. In order of certainty:
//   1. the row prints the purchase's own foreign amount ("IDR 166,600");
//   2. the row names the shop ("AMAZE* NAUGHTY NURI"); several purchases at
//      one shop on one day pair by size, as one day's rate keeps the larger
//      purchase the larger charge;
//   3. a payment-app row naming no shop ("AMAZE* GOPAYID") stands for the
//      one estimate left that it fits, when no other row left fits it.
// Anything else stays for review. Returns estimate ids by file row index.
function pairForeignCurrencyEstimates(
  fileCharges: PreviewFileCharge[],
  estimates: PreviewLedgerRow[],
  fits: (fileRow: PreviewFileCharge, estimate: PreviewLedgerRow) => boolean
) {
  type Link = { fileRow: PreviewFileCharge; estimate: PreviewLedgerRow };
  const pairs = new Map<number, string>();
  const pairedEstimateIds = new Set<string>();
  const pair = ({ fileRow, estimate }: Link) => {
    pairs.set(fileRow.rowIndex, estimate.transaction_id);
    pairedEstimateIds.add(estimate.transaction_id);
  };
  const isOpen = ({ fileRow, estimate }: Link) => !pairs.has(fileRow.rowIndex) && !pairedEstimateIds.has(estimate.transaction_id);
  const isOnlyLinkOfBoth = (link: Link, links: Link[]) => links.filter((other) => other.fileRow === link.fileRow || other.estimate === link.estimate).length === 1;
  const links: Link[] = fileCharges.flatMap((fileRow) => estimates.filter((estimate) => fits(fileRow, estimate)).map((estimate) => ({ fileRow, estimate })));

  const byForeignAmount = links.filter(({ fileRow, estimate }) => (
    readCardForeignAmountMinor(fileRow.charge.description, estimate.original_currency ?? "") === Number(estimate.original_amount_minor)
  ));
  byForeignAmount.filter((link) => isOnlyLinkOfBoth(link, byForeignAmount)).forEach(pair);

  const byName = links.filter((link) => isOpen(link) && isCardMerchantPrefixMatch(link.fileRow.charge.description, link.estimate.description));
  for (const group of groupCompleteLinks(byName)) {
    const bySize = (amounts: number[]) => amounts.map((amount, index) => [amount, index]).sort((left, right) => right[0] - left[0]).map(([, index]) => index);
    const fileOrder = bySize(group.fileRows.map((fileRow) => Math.abs(fileRow.charge.signedAmountMinor)));
    const estimateOrder = bySize(group.estimates.map((estimate) => Number(estimate.amount_minor)));
    fileOrder.forEach((fileIndex, rank) => pair({ fileRow: group.fileRows[fileIndex], estimate: group.estimates[estimateOrder[rank]] }));
  }

  const linkedRowIndexes = new Set([...byForeignAmount, ...byName].map((link) => link.fileRow.rowIndex));
  const linkedEstimateIds = new Set([...byForeignAmount, ...byName].map((link) => link.estimate.transaction_id));
  const left = links.filter((link) => isOpen(link)
    && !linkedRowIndexes.has(link.fileRow.rowIndex)
    && !linkedEstimateIds.has(link.estimate.transaction_id));
  left
    .filter((link) => hasCardPaymentAppPrefix(link.fileRow.charge.description) && isOnlyLinkOfBoth(link, left))
    .forEach(pair);
  return pairs;
}

// Groups of file rows and estimates in which every row is linked to every
// estimate and to nothing outside the group, with as many rows as estimates.
function groupCompleteLinks<FileRow, Estimate>(links: Array<{ fileRow: FileRow; estimate: Estimate }>) {
  const estimatesByRow = new Map<FileRow, Set<Estimate>>();
  const rowsByEstimate = new Map<Estimate, Set<FileRow>>();
  for (const { fileRow, estimate } of links) {
    estimatesByRow.set(fileRow, (estimatesByRow.get(fileRow) ?? new Set()).add(estimate));
    rowsByEstimate.set(estimate, (rowsByEstimate.get(estimate) ?? new Set()).add(fileRow));
  }
  const sameMembers = <T>(left: Set<T> | undefined, right: T[]) => left?.size === right.length && right.every((item) => left.has(item));
  const groups: Array<{ fileRows: FileRow[]; estimates: Estimate[] }> = [];
  const grouped = new Set<FileRow>();
  for (const [fileRow, estimateSet] of estimatesByRow) {
    if (grouped.has(fileRow)) {
      continue;
    }
    const estimates = [...estimateSet];
    const fileRows = [...(rowsByEstimate.get(estimates[0]) ?? [])];
    fileRows.forEach((member) => grouped.add(member));
    if (
      fileRows.length === estimates.length
      && estimates.every((estimate) => sameMembers(rowsByEstimate.get(estimate), fileRows))
      && fileRows.every((member) => sameMembers(estimatesByRow.get(member), estimates))
    ) {
      groups.push({ fileRows, estimates });
    }
  }
  return groups;
}

// The card's amount for a purchase saved as a foreign currency estimate
// differs by the card's own rate and fees (an Amaze conversion runs a few
// percent above the day's reference rate). The fees only ever add, so a
// fresh estimate allows less room under it than over it; once an export has
// set the card's amount, the next one may move it either way.
const FOREIGN_ESTIMATE_OVER_TOLERANCE = 0.05;
const FOREIGN_ESTIMATE_UNDER_TOLERANCE = 0.02;
const FOREIGN_ESTIMATE_MIN_TOLERANCE_MINOR = 10;

function isForeignCurrencyEstimate(row: { original_currency: string | null; bank_certification_status: string }) {
  return Boolean(row.original_currency) && row.bank_certification_status === "provisional";
}

// Whether a card row's amount can be this estimate's purchase. A row that
// prints a different amount in the purchase's currency is another purchase,
// however close its own amount.
function isEstimateAmountFit(
  estimate: { amount_minor: number; import_id: string | null; original_amount_minor: number | null; original_currency: string | null },
  bankMinor: number,
  bankDescription: string
) {
  const printedForeignMinor = readCardForeignAmountMinor(bankDescription, estimate.original_currency ?? "");
  if (printedForeignMinor !== undefined && printedForeignMinor !== Number(estimate.original_amount_minor)) {
    return false;
  }
  const estimateMinor = Number(estimate.amount_minor);
  const room = (share: number) => Math.max(Math.round(estimateMinor * share), FOREIGN_ESTIMATE_MIN_TOLERANCE_MINOR);
  const overMinor = bankMinor - estimateMinor;
  return overMinor <= room(FOREIGN_ESTIMATE_OVER_TOLERANCE)
    && -overMinor <= room(estimate.import_id ? FOREIGN_ESTIMATE_OVER_TOLERANCE : FOREIGN_ESTIMATE_UNDER_TOLERANCE);
}

// Applies the approved statement fixes to the ledger rows the preview
// matches against: a moved entry sits on its statement card, a deferred one
// posts the day after the statement. A fix that no longer holds is reported
// and left out, never forced.
function applyStatementFixesToLedgerRows(input: {
  fixes: StatementFixDto[];
  sourceType: "csv" | "pdf" | "manual";
  ledgerRows: PreviewLedgerRow[];
  accountsById: Map<string, AccountDto>;
  statementCards: { accountId: string; checkpointMonth: string; endDate: string }[];
}) {
  const appliedFixes: StatementFixDto[] = [];
  const rejectedFixes: StatementDiagnosisDto["rejectedFixes"] = [];
  const seenEntryIds = new Set<string>();
  const rowsById = new Map(input.ledgerRows.map((row) => [row.transaction_id, row]));
  const overrides = new Map<string, Partial<PreviewLedgerRow>>();
  for (const fix of input.fixes) {
    const row = rowsById.get(fix.entryId);
    const sourceAccountId = fix.kind === "move_to_statement_account" ? fix.fromAccountId : fix.accountId;
    const rejection = seenEntryIds.has(fix.entryId)
      ? "Only one fix can change an entry."
      : getStatementFixRejection({
        fix,
        sourceType: input.sourceType,
        entry: row ? {
          accountId: row.account_id,
          bankCertificationStatus: row.bank_certification_status,
          postDate: row.post_date,
          transactionDate: row.transaction_date,
          transferGroupId: row.transfer_group_id
        } : undefined,
        statementCards: input.statementCards,
        sourceAccount: toDiagnosisAccount(input.accountsById.get(sourceAccountId))
      });
    if (rejection) {
      rejectedFixes.push({ fix, reason: rejection });
      continue;
    }
    seenEntryIds.add(fix.entryId);
    appliedFixes.push(fix);
    overrides.set(fix.entryId, fix.kind === "move_to_statement_account"
      ? { account_id: fix.toAccountId, account_name: input.accountsById.get(fix.toAccountId)?.name ?? row!.account_name }
      : fix.kind === "defer_to_next_statement" ? { post_date: fix.postDate } : {});
  }
  return {
    ledgerRows: overrides.size
      ? input.ledgerRows.map((row) => overrides.has(row.transaction_id) ? { ...row, ...overrides.get(row.transaction_id) } : row)
      : input.ledgerRows,
    appliedFixes,
    rejectedFixes
  };
}

function buildStatementDiagnosis(input: {
  sourceType: "csv" | "pdf" | "manual";
  accounts: AccountDto[];
  statementCheckpoints: StatementCheckpointDraftDto[];
  statementReconciliations: ImportPreviewDto["statementReconciliations"];
  previewRows: ImportPreviewRowDto[];
  ledgerRows: PreviewLedgerRow[];
  appliedFixes: StatementFixDto[];
  rejectedFixes: StatementDiagnosisDto["rejectedFixes"];
}): StatementDiagnosisDto | undefined {
  const accountsById = new Map(input.accounts.map((account) => [account.id, account]));
  const cards = input.statementReconciliations.flatMap((reconciliation) => {
    const account = reconciliation.accountId ? accountsById.get(reconciliation.accountId) : undefined;
    if (!account || typeof reconciliation.deltaMinor !== "number" || reconciliation.status === "unknown_account") {
      return [];
    }
    const checkpoint = input.statementCheckpoints.find((item) => (
      item.checkpointMonth === reconciliation.checkpointMonth
      && (item.accountId === account.id || item.accountName === account.name || item.accountName === reconciliation.accountName)
    ));
    return [{
      accountId: account.id,
      accountName: account.name,
      checkpointMonth: reconciliation.checkpointMonth,
      ...(reconciliation.statementStartDate ? { startDate: reconciliation.statementStartDate } : {}),
      endDate: reconciliation.statementEndDate ?? getMonthEndDate(reconciliation.checkpointMonth),
      deltaMinor: reconciliation.deltaMinor,
      ...(reconciliation.reconciliationBreakdown ? { priorLedgerBalanceMinor: reconciliation.reconciliationBreakdown.priorLedgerBalanceMinor } : {}),
      ...(checkpoint?.previousBalanceMinor != null && Number.isFinite(Number(checkpoint.previousBalanceMinor))
        ? { previousStatementBalanceMinor: normalizeStatementBalanceInputMinor(Math.round(Number(checkpoint.previousBalanceMinor)), account.kind) }
        : {}),
      supersededEntryIds: (reconciliation.supersededLedgerRows ?? []).map((row) => row.transactionId)
    }];
  });
  if (!cards.length) {
    return undefined;
  }

  const appliedFixKeys = new Set(input.appliedFixes.map(getFixKey));
  return diagnoseStatementMismatches({
    sourceType: input.sourceType,
    accounts: input.accounts.map((account) => toDiagnosisAccount(account)!),
    cards,
    statementRows: input.previewRows.map((row) => {
      const dateContext = getPreviewRowDateContext(row);
      return {
        rowIndex: row.rowIndex,
        ...(row.accountId ? { accountId: row.accountId } : {}),
        postedDate: dateContext.postedDate,
        ...(dateContext.hasEventDateHint ? { eventDate: dateContext.eventDate } : {}),
        description: row.description,
        amountMinor: row.amountMinor,
        entryType: row.entryType,
        ...(row.transferDirection ? { transferDirection: row.transferDirection } : {}),
        commitStatus: row.commitStatus ?? "included",
        commitStatusExplicit: Boolean(row.commitStatusExplicit),
        ...(row.reconciliationTargetTransactionId ? { targetEntryId: row.reconciliationTargetTransactionId } : {}),
        ...(row.commitStatus === "skipped" && row.reconciliationMatch?.existingTransactionId
          ? { coveredByEntryId: row.reconciliationMatch.existingTransactionId }
          : {}),
        reviewCandidateEntryIds: row.commitStatus === "needs_review"
          ? (row.reconciliationMatches ?? []).map((match) => match.existingTransactionId).filter((id): id is string => Boolean(id))
          : []
      };
    }),
    ledgerEntries: input.ledgerRows.map((row) => ({
      id: row.transaction_id,
      accountId: row.account_id,
      transactionDate: row.transaction_date,
      postDate: row.post_date,
      note: row.note,
      description: row.description,
      amountMinor: Number(row.amount_minor),
      entryType: row.entry_type,
      transferDirection: row.transfer_direction,
      bankCertificationStatus: row.bank_certification_status,
      sourceType: row.source_type,
      transferGroupId: row.transfer_group_id
    })),
    appliedFixes: input.appliedFixes.filter((fix) => appliedFixKeys.has(getFixKey(fix))),
    rejectedFixes: input.rejectedFixes
  });
}

function buildImportPreviewExceptionSummary(input: {
  unknownAccountCount: number;
  unknownCategoryCount: number;
  reconciliationCandidateCount: number;
  overlappingImportCount: number;
  previewRows: ImportPreviewRowDto[];
  statementReconciliations: ImportPreviewDto["statementReconciliations"];
}): ImportPreviewDto["exceptionSummary"] {
  const needsReviewCount = input.previewRows.filter((row) => row.commitStatus === "needs_review").length;
  const statementMismatchCount = input.statementReconciliations.filter((item) => item.status === "mismatch").length;
  const identityUnconfirmedCount = input.statementReconciliations.filter((item) => item.status === "identity_unconfirmed").length;
  const missingPriorStatementCount = input.statementReconciliations.filter((item) => item.status === "missing_prior_statement").length;

  return [
    { kind: "unknown_account" as const, count: input.unknownAccountCount, tone: "blocking" as const },
    { kind: "unknown_category" as const, count: input.unknownCategoryCount, tone: "blocking" as const },
    { kind: "statement_mismatch" as const, count: statementMismatchCount, tone: "blocking" as const },
    { kind: "account_identity" as const, count: identityUnconfirmedCount, tone: "blocking" as const },
    { kind: "statement_chain_gap" as const, count: missingPriorStatementCount, tone: "blocking" as const },
    { kind: "review_rows" as const, count: needsReviewCount, tone: "review" as const },
    { kind: "entry_reconciliation" as const, count: input.reconciliationCandidateCount, tone: "review" as const },
    { kind: "prior_import_context" as const, count: input.overlappingImportCount, tone: "context" as const }
  ].filter((item) => item.count > 0);
}

function findExactDuplicateSuppressionMatch(input: {
  previewRow: ImportPreviewRowDto;
  previewRowDateContext: ReturnType<typeof getPreviewRowDateContext>;
  existingRows: Array<{
    import_id: string | null;
    source_type: "csv" | "pdf" | "manual";
    transaction_id: string;
    account_id: string;
    transaction_date: string;
    post_date: string | null;
    description: string;
    note: string | null;
    amount_minor: number;
    bank_certification_status: "provisional" | "statement_certified";
    account_name: string;
    normalized_hash: string | null;
  }>;
  incomingSourceType?: "csv" | "pdf" | "manual";
  excludedTransactionIds?: Set<string>;
  matchContext: PreviewMatchContext;
}) {
  const previewRowHash = buildImportRowHash(input.previewRow);

  const exactMatches = input.existingRows
    .map((candidate) => {
      if (input.excludedTransactionIds?.has(candidate.transaction_id)) {
        return undefined;
      }

      if (!isSameAmountAndAccountCandidate(input.previewRow, candidate)) {
        return undefined;
      }

      const candidateDateContext = getExistingTransactionDateContext(candidate);
      const dayDistance = getDuplicateCandidateDayDistance({
        previewRow: input.previewRowDateContext,
        candidate: candidateDateContext
      });
      const hasMatchingHash = Boolean(candidate.normalized_hash)
        && candidate.normalized_hash === previewRowHash
        && (
          candidate.source_type !== "pdf"
          || candidate.bank_certification_status !== "statement_certified"
          || dayDistance === 0
          || canSuppressCertifiedStatementDuplicate({
            candidateSourceType: candidate.source_type,
            candidateBankCertificationStatus: candidate.bank_certification_status,
            incomingSourceType: input.incomingSourceType,
            dayDistance,
            repeats: input.matchContext.repeats(input.previewRow.rowIndex, candidate.transaction_id)
          })
        );
      const canUseCertifiedStatementDateWindow = canSuppressCertifiedStatementDuplicate({
        candidateSourceType: candidate.source_type,
        candidateBankCertificationStatus: candidate.bank_certification_status,
        incomingSourceType: input.incomingSourceType,
        dayDistance,
        repeats: input.matchContext.repeats(input.previewRow.rowIndex, candidate.transaction_id)
      });
      const hasPerfectDescriptionMatch = (dayDistance === 0 || canUseCertifiedStatementDateWindow)
        && normalizeDescriptionForMatch(candidate.description) === normalizeDescriptionForMatch(input.previewRow.description);
      const hasCompactDescriptionMatch = (dayDistance === 0 || canUseCertifiedStatementDateWindow)
        && compareDescriptionSimilarity(candidate.description, input.previewRow.description) >= 0.9;
      const hasTokenReorderedCertifiedMatch = canUseCertifiedStatementDateWindow
        && countSharedTokens(candidate.description, input.previewRow.description) >= 5
        && getTokenSimilarity(candidate.description, input.previewRow.description) >= 0.7;

      if (!hasMatchingHash && !hasPerfectDescriptionMatch && !hasCompactDescriptionMatch && !hasTokenReorderedCertifiedMatch) {
        return undefined;
      }

      return {
        candidate,
        dayDistance,
        usedHashMatch: hasMatchingHash
      };
    })
    .filter((match): match is {
      candidate: typeof input.existingRows[number];
      dayDistance: number;
      usedHashMatch: boolean;
    } => Boolean(match))
    .sort((left, right) => (
      Number(right.usedHashMatch) - Number(left.usedHashMatch)
      || left.dayDistance - right.dayDistance
    ));

  return exactMatches[0] ? mapCandidateToReconciliationMatch(exactMatches[0].candidate, "exact") : undefined;
}

function findReconciliationMatches(input: {
  previewRow: ImportPreviewRowDto;
  previewRowDateContext: ReturnType<typeof getPreviewRowDateContext>;
  existingRows: Array<{
    import_id: string | null;
    source_type: "csv" | "pdf" | "manual";
    transaction_id: string;
    account_id: string;
    transaction_date: string;
    post_date: string | null;
    description: string;
    note: string | null;
    amount_minor: number;
    entry_type: "expense" | "income" | "transfer";
    bank_certification_status: "provisional" | "statement_certified";
    account_name: string;
    currency: string;
    original_amount_minor: number | null;
    original_currency: string | null;
  }>;
  incomingSourceType?: "csv" | "pdf" | "manual";
  excludedTransactionIds?: Set<string>;
  // The statement period's last day for this row's card (official
  // statements only).
  statementEndDate?: string;
  matchContext: PreviewMatchContext;
}) {
  return input.existingRows
    .map((candidate) => {
      if (input.excludedTransactionIds?.has(candidate.transaction_id)) {
        return undefined;
      }

      // A foreign currency estimate stays open until the statement: a later
      // activity export may update the interim amount an earlier one set.
      // Every other entry an export brought in keeps the mid-cycle isolation.
      if (!isReconciliationCandidateEligibleForSource(candidate, input.incomingSourceType) && !isForeignCurrencyEstimate(candidate)) {
        return undefined;
      }

      // A foreign currency estimate meets the card's own amount within a few
      // percent; every other entry needs the exact amount.
      if (isForeignCurrencyEstimate(candidate) && input.matchContext.isEstimatePairedWithAnotherRow(input.previewRow.rowIndex, candidate.transaction_id)) {
        return undefined;
      }
      const pairedEstimateId = input.matchContext.pairedEstimateId(input.previewRow.rowIndex);
      if (pairedEstimateId && isForeignCurrencyEstimate(candidate) && candidate.transaction_id !== pairedEstimateId) {
        return undefined;
      }
      const isEstimate = isForeignCurrencyEstimate(candidate)
        && candidate.entry_type === input.previewRow.entryType
        && isEstimateAmountFit(candidate, Number(input.previewRow.amountMinor), input.previewRow.description);
      if (!isEstimate && !isSameAmountAndAccountCandidate(input.previewRow, candidate)) {
        return undefined;
      }
      if (isEstimate && !isSameAccountCandidate(input.previewRow, candidate)) {
        return undefined;
      }

      const candidateDateContext = getExistingTransactionDateContext(candidate);
      const dayDistance = getDuplicateCandidateDayDistance({
        previewRow: input.previewRowDateContext,
        candidate: candidateDateContext
      });
      const repeats = input.matchContext.repeats(input.previewRow.rowIndex, candidate.transaction_id);

      // The velocity rule: a charge that repeats (daily fares, coffees,
      // top-ups at one price) is matched only within two days, so separate
      // purchases are never taken for one another.
      if (dayDistance > getDuplicateCandidateMaxDayDistance({ repeats })) {
        return undefined;
      }
      // A repeating entry from the statement's last days that has not
      // posted yet may be the next statement's: never an earlier row's.
      if (isRowBeforeLateUnpostedEntry({
        repeats,
        entryDate: candidate.transaction_date,
        entryPostDate: candidate.post_date,
        statementEndDate: input.statementEndDate,
        rowPurchaseDate: input.previewRowDateContext.eventDate
      })) {
        return undefined;
      }

      const isCardPaymentAlias = isCardPaymentAliasReconciliationCandidate({
        previewRow: input.previewRow,
        incomingSourceType: input.incomingSourceType,
        candidateSourceType: candidate.source_type,
        candidateBankCertificationStatus: candidate.bank_certification_status,
        candidateDescription: candidate.description,
        dayDistance
      });
      const sharedTokenCount = countSharedTokens(input.previewRow.description, candidate.description);
      const tokenSimilarity = getTokenSimilarity(input.previewRow.description, candidate.description);
      const baseDescriptionSimilarity = compareDescriptionSimilarity(input.previewRow.description, candidate.description);
      const hasCompactMerchantMatch = hasCompactMerchantContainment(input.previewRow.description, candidate.description);
      const descriptionSimilarity = boostDescriptionSimilarityForReconciliationCandidate({
        previewRow: input.previewRow,
        baseSimilarity: baseDescriptionSimilarity,
        incomingSourceType: input.incomingSourceType,
        candidateSourceType: candidate.source_type,
        candidateBankCertificationStatus: candidate.bank_certification_status,
        candidateDescription: candidate.description,
        dayDistance,
        sharedTokenCount,
        hasCompactMerchantMatch
      });
      const wordingMatchKind = isCardPaymentAlias ? "probable" : getDuplicateMatchKind({
        dayDistance,
        descriptionSimilarity,
        tokenSimilarity
      });
      // An estimate pairs with the card's row by the foreign amount the row
      // prints, the shop it names, or the payment app alone when nothing
      // else fits (pairForeignCurrencyEstimates). A shop named in a group
      // the file cannot tell apart still shows as a probable match.
      const isEstimateFit = isEstimate && wordingMatchKind !== "exact" && wordingMatchKind !== "probable" && (
        candidate.transaction_id === pairedEstimateId
        || isCardMerchantPrefixMatch(input.previewRow.description, candidate.description)
      );
      const matchKind = isEstimateFit ? "probable" : wordingMatchKind;
      if (!matchKind) {
        return undefined;
      }

      return {
        candidate,
        dayDistance,
        descriptionSimilarity,
        matchKind,
        // Similarly priced purchases pair with the closest estimate.
        amountGapMinor: Math.abs(Number(candidate.amount_minor) - Number(input.previewRow.amountMinor))
      };
    })
    .filter((match): match is {
      candidate: typeof input.existingRows[number];
      dayDistance: number;
      descriptionSimilarity: number;
      matchKind: "exact" | "probable" | "near";
      amountGapMinor: number;
    } => Boolean(match))
    .sort((left, right) => (
      getDuplicateMatchRank(left.matchKind) - getDuplicateMatchRank(right.matchKind)
      || left.dayDistance - right.dayDistance
      || left.amountGapMinor - right.amountGapMinor
      || right.descriptionSimilarity - left.descriptionSimilarity
    ))
    .slice(0, 3)
    .map(({ candidate, matchKind }) => mapCandidateToReconciliationMatch(candidate, matchKind));
}

function isSameAccountCandidate(
  previewRow: ImportPreviewRowDto,
  candidate: { account_id: string; account_name: string }
) {
  return previewRow.accountId
    ? candidate.account_id === previewRow.accountId
    : !previewRow.accountName || candidate.account_name === previewRow.accountName;
}

function isSameAmountAndAccountCandidate(
  previewRow: ImportPreviewRowDto,
  candidate: {
    account_id: string;
    account_name: string;
    amount_minor: number;
  }
) {
  const sameAmount = Number(candidate.amount_minor) === Number(previewRow.amountMinor);
  if (!sameAmount) {
    return false;
  }

  return previewRow.accountId
    ? candidate.account_id === previewRow.accountId
    : !previewRow.accountName || candidate.account_name === previewRow.accountName;
}

function mapCandidateToReconciliationMatch(
  candidate: {
    import_id: string | null;
    source_type: "csv" | "pdf" | "manual";
    transaction_id: string;
    account_id: string;
    transaction_date: string;
    post_date: string | null;
    description: string;
    external_reference?: string | null;
    amount_minor: number;
    bank_certification_status: "provisional" | "statement_certified";
    account_name: string;
    currency?: string;
    original_amount_minor?: number | null;
    original_currency?: string | null;
  },
  matchKind: "exact" | "probable" | "near"
) {
  const addedBy = entryAddedByFromReference(candidate.external_reference);
  return {
    ...(candidate.original_currency && candidate.original_amount_minor != null
      ? { originalAmount: formatForeignAmount(Number(candidate.original_amount_minor), candidate.original_currency), currency: candidate.currency }
      : {}),
    ...(candidate.import_id ? { existingImportId: candidate.import_id } : {}),
    existingTransactionId: candidate.transaction_id,
    existingAccountId: candidate.account_id,
    existingSourceType: candidate.source_type,
    ...(addedBy ? { existingAddedBy: addedBy } : {}),
    existingBankCertificationStatus: candidate.bank_certification_status,
    date: candidate.transaction_date,
    ...(candidate.post_date ? { postedDate: candidate.post_date } : {}),
    description: candidate.description,
    amountMinor: Number(candidate.amount_minor),
    accountName: candidate.account_name,
    matchKind
  };
}

function boostDescriptionSimilarityForReconciliationCandidate(input: {
  previewRow: ImportPreviewRowDto;
  baseSimilarity: number;
  incomingSourceType?: "csv" | "pdf" | "manual";
  candidateSourceType: "csv" | "pdf" | "manual";
  candidateBankCertificationStatus: "provisional" | "statement_certified";
  candidateDescription: string;
  dayDistance: number;
  sharedTokenCount: number;
  hasCompactMerchantMatch: boolean;
}) {
  if (
    input.candidateSourceType === "manual"
    && input.candidateBankCertificationStatus === "provisional"
    && input.dayDistance === 0
    && (input.sharedTokenCount >= 1 || input.hasCompactMerchantMatch)
  ) {
    return Math.max(input.baseSimilarity, 0.7);
  }

  if (isCardPaymentAliasReconciliationCandidate(input)) {
    return Math.max(input.baseSimilarity, 0.75);
  }

  return input.baseSimilarity;
}

function isCardPaymentAliasReconciliationCandidate(input: {
  previewRow: ImportPreviewRowDto;
  incomingSourceType?: "csv" | "pdf" | "manual";
  candidateSourceType: "csv" | "pdf" | "manual";
  candidateBankCertificationStatus: "provisional" | "statement_certified";
  candidateDescription: string;
  dayDistance: number;
}) {
  if (
    input.incomingSourceType !== "pdf"
    || input.candidateSourceType !== "csv"
    || input.candidateBankCertificationStatus !== "provisional"
    || input.dayDistance > 3
    || input.previewRow.entryType !== "transfer"
    || input.previewRow.transferDirection !== "in"
  ) {
    return false;
  }

  const statementDescription = normalizeDescriptionForMatch(input.previewRow.description);
  const candidateDescription = normalizeDescriptionForMatch(input.candidateDescription);
  const statementLooksLikeMoneySend = statementDescription.startsWith("moneysend");
  const candidateLooksLikeCardPayment = candidateDescription.includes("payment") && candidateDescription.includes("via");

  return statementLooksLikeMoneySend && candidateLooksLikeCardPayment;
}

function isReconciliationCandidateEligibleForSource(
  candidate: {
    import_id: string | null;
    source_type: "csv" | "pdf" | "manual";
    bank_certification_status: "provisional" | "statement_certified";
  },
  incomingSourceType?: "csv" | "pdf" | "manual"
) {
  // These guards belong only to the promotion/reconciliation lane. Exact
  // duplicate suppression is allowed to see the full ledger so repeated bank
  // files can auto-skip rows before any source-isolation policy applies.
  const isLockedStatementEntry = candidate.bank_certification_status === "statement_certified";
  if (isLockedStatementEntry) {
    return false;
  }

  const isRestrictedMidCycleMatch = candidate.bank_certification_status === "provisional"
    && candidate.import_id != null
    && incomingSourceType !== "pdf";

  // Only final PDF statements are allowed to reconcile against an imported
  // provisional row. Mid-cycle sources stay isolated so a new CSV/XLS charge
  // cannot latch onto an older bank-imported row that merely looks similar.
  if (isRestrictedMidCycleMatch) {
    return false;
  }

  return true;
}

function applySourceAuthorityToPreviewRow(
  previewRow: ImportPreviewRowDto,
  sourceType?: "csv" | "pdf" | "manual"
) {
  const strongestMatch = previewRow.reconciliationMatches?.[0] ?? previewRow.reconciliationMatch;
  if (!strongestMatch?.existingTransactionId) {
    return;
  }

  previewRow.reconciliationMatch = strongestMatch;
  previewRow.reconciliationMatchCount = previewRow.reconciliationMatchCount
    ?? previewRow.reconciliationMatches?.length
    ?? 1;

  if (sourceType === "csv" && canPromoteManualReconciliationMatch(previewRow, strongestMatch)) {
    previewRow.commitStatus = "included";
    previewRow.commitStatusReason = strongestMatch.originalAmount
      ? describeEstimateInterimUpdate(previewRow, strongestMatch)
      : buildCurrentActivityManualPromotionReason(previewRow);
    previewRow.reconciliationTargetTransactionId = strongestMatch.existingTransactionId;
    previewRow.reconciliationMatches = undefined;
    return;
  }

  if (sourceType !== "pdf") {
    return;
  }

  const isAlreadyStatementCertified = strongestMatch.existingSourceType === "pdf"
    || strongestMatch.existingBankCertificationStatus === "statement_certified";

  if (isAlreadyStatementCertified) {
    if (previewRow.commitStatusExplicit && previewRow.commitStatus === "included") {
      previewRow.commitStatusReason = "Official statement row will import even though a certified ledger row already exists. Review the ledger match before committing.";
      previewRow.reconciliationTargetTransactionId = undefined;
      previewRow.reconciliationMatches = undefined;
      return;
    }

    previewRow.commitStatus = "skipped";
    previewRow.commitStatusReason = "Official statement row is already certified in the ledger.";
    previewRow.reconciliationMatches = undefined;
    return;
  }

  previewRow.commitStatus = "included";
  previewRow.commitStatusReason = strongestMatch.originalAmount
    ? describeEstimateReplacement(previewRow, strongestMatch)
    : "Official statement will certify the existing mid-cycle ledger row while preserving user edits.";
  previewRow.reconciliationTargetTransactionId = strongestMatch.existingTransactionId;
  previewRow.reconciliationMatches = undefined;
}

function applyExactDuplicateSuppressionReason(
  previewRow: ImportPreviewRowDto,
  sourceType?: "csv" | "pdf" | "manual"
) {
  if (
    previewRow.commitStatus === "skipped"
    && previewRow.reconciliationMatch?.matchKind === "exact"
    && (
      previewRow.reconciliationMatch.existingSourceType === "pdf"
      || previewRow.reconciliationMatch.existingBankCertificationStatus === "statement_certified"
    )
  ) {
    previewRow.commitStatusReason = "Official statement row is already certified in the ledger.";
  }
}

function canPromoteManualReconciliationMatch(
  previewRow: ImportPreviewRowDto,
  strongestMatch: NonNullable<ImportPreviewRowDto["reconciliationMatch"]>
) {
  // A foreign currency estimate an earlier export already updated is still
  // open: a newer interim amount replaces the older one. The same amount
  // again is the same row, skipped like any exact duplicate.
  const isOpenEstimateWithNewAmount = Boolean(strongestMatch.originalAmount)
    && (!strongestMatch.existingImportId || strongestMatch.amountMinor !== previewRow.amountMinor);
  return (strongestMatch.existingSourceType === "manual" || isOpenEstimateWithNewAmount)
    && strongestMatch.existingBankCertificationStatus === "provisional"
    && (previewRow.reconciliationMatchCount ?? 0) === 1
    && strongestMatch.matchKind !== "near";
}

// "Official statement will replace the estimate for IDR 159,000 (about SGD
// 11.34) with the card's SGD 11.61."
function describeEstimateReplacement(
  previewRow: ImportPreviewRowDto,
  match: NonNullable<ImportPreviewRowDto["reconciliationMatch"]>
) {
  const currency = match.currency ?? "SGD";
  return `Official statement will replace the estimate for ${match.originalAmount} (about ${formatForeignAmount(match.amountMinor, currency, 2)}) with the card's ${formatForeignAmount(previewRow.amountMinor, currency, 2)}.`;
}

// "Updates your estimate for IDR 159,000 from SGD 11.50 to the card's SGD
// 11.58."
function describeEstimateInterimUpdate(
  previewRow: ImportPreviewRowDto,
  match: NonNullable<ImportPreviewRowDto["reconciliationMatch"]>
) {
  const currency = match.currency ?? "SGD";
  return `Updates your estimate for ${match.originalAmount} from ${formatForeignAmount(match.amountMinor, currency, 2)} to the card's ${formatForeignAmount(previewRow.amountMinor, currency, 2)}.`;
}

function buildCurrentActivityManualPromotionReason(previewRow: ImportPreviewRowDto) {
  const dateContext = getPreviewRowDateContext(previewRow);
  // The commit keeps the entry's own date and adds the card's as its posted
  // date; with one date on each side they are the same day.
  return dateContext.eventDate !== dateContext.postedDate
    ? `Matches the entry you added. Keeps your date, category, notes and splits, and adds the card's posted date, ${dateContext.postedDate}.`
    : "Matches the entry you added. Keeps your category, notes and splits, and takes the card's date.";
}

function getDirectOwnerNameForAccount(account?: AccountDto, fallbackOwnerName?: string) {
  if (account && !account.isJoint && account.ownerLabel && account.ownerLabel !== "Shared") {
    return account.ownerLabel;
  }

  return fallbackOwnerName;
}

function groupAccountsByName(accounts: AccountDto[]) {
  const accountsByName = new Map<string, AccountDto[]>();
  for (const account of accounts) {
    const current = accountsByName.get(account.name) ?? [];
    current.push(account);
    accountsByName.set(account.name, current);
  }
  return accountsByName;
}

function resolvePreviewAccount(
  accountsById: Map<string, AccountDto>,
  accountsByName: Map<string, AccountDto[]>,
  accountId?: string,
  accountName?: string
) {
  if (accountId) {
    return accountsById.get(accountId);
  }

  if (!accountName) {
    return undefined;
  }

  const nameMatches = accountsByName.get(accountName) ?? [];
  return nameMatches.length === 1 ? nameMatches[0] : undefined;
}

function buildPreviewLedgerRows(previewRows: ImportPreviewRowDto[]) {
  return previewRows
    .filter((row) => (
      row.accountId
      && row.commitStatus !== "skipped"
      && row.commitStatus !== "needs_review"
    ))
    .map((row) => ({
      account_id: row.accountId!,
      cleared_date: row.date,
      entry_type: row.entryType,
      transfer_direction: row.transferDirection ?? null,
      amount_minor: row.amountMinor
    }));
}

function buildProjectedLedgerRows(
  existingRows: {
    transaction_id?: string;
    account_id: string;
    cleared_date?: string;
    transaction_date: string;
    post_date?: string | null;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
  }[],
  previewRows: ImportPreviewRowDto[],
  options: { excludedTransactionIds?: Set<string> } = {}
) {
  const certificationTargetIds = new Set(
    previewRows
      .map((row) => row.reconciliationTargetTransactionId)
      .filter((id): id is string => Boolean(id))
  );
  return [
    ...existingRows
      .filter((row) => (
        !row.transaction_id
        || (
          !certificationTargetIds.has(row.transaction_id)
          && !options.excludedTransactionIds?.has(row.transaction_id)
        )
      ))
      .map((row) => ({
        ...row,
        cleared_date: row.cleared_date ?? row.post_date ?? row.transaction_date
      })),
    ...buildPreviewLedgerRows(previewRows)
  ];
}

function getStatementConfirmableDuplicateRowsForAccount(previewRows: ImportPreviewRowDto[], accountId: string, statementEndDate: string) {
  return previewRows.filter((row) => (
    row.accountId === accountId
    && row.date <= statementEndDate
    && Boolean(row.reconciliationMatches?.length)
    && (
      row.commitStatus === "needs_review"
      || (row.commitStatus === "skipped" && !getRequestedCommitStatus(row.rawRow))
    )
  ));
}

function sumSignedPreviewRows(previewRows: ImportPreviewRowDto[]) {
  return previewRows.reduce((total, row) => (
    total + getSignedLedgerAmountMinor({
      entry_type: row.entryType,
      transfer_direction: row.transferDirection ?? null,
      amount_minor: row.amountMinor
    })
  ), 0);
}

function getExistingRowSignedAmountMinor(row: {
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  amount_minor: number;
}) {
  return getSignedLedgerAmountMinor({
    entry_type: row.entry_type,
    transfer_direction: row.transfer_direction,
    amount_minor: row.amount_minor
  });
}

function getExistingRowClearedDate(row: {
  transaction_date: string;
  post_date?: string | null;
  cleared_date?: string;
}) {
  return row.cleared_date ?? row.post_date ?? row.transaction_date;
}

function findOfficialStatementSupersededLedgerRows(input: {
  account: AccountDto;
  existingRows: Array<{
    import_id?: string | null;
    source_type?: "csv" | "pdf" | "manual";
    transaction_id?: string;
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    description?: string;
    amount_minor: number;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    bank_certification_status?: "provisional" | "statement_certified";
    account_name?: string;
  }>;
  previewRows: ImportPreviewRowDto[];
  statementStartDate?: string;
  statementEndDate: string;
  deltaMinor: number;
  matchContext: PreviewMatchContext;
}) {
  if (input.deltaMinor === 0) {
    return [];
  }

  const reconciliationTargetIds = new Set(
    input.previewRows
      .map((row) => row.reconciliationTargetTransactionId)
      .filter((id): id is string => Boolean(id))
  );

  const candidates = input.existingRows
    .filter((row) => (
      row.transaction_id
      && row.import_id
      && row.source_type === "csv"
      && row.bank_certification_status === "provisional"
      && row.account_id === input.account.id
      && !reconciliationTargetIds.has(row.transaction_id)
      && isDateWithinRange(getExistingRowClearedDate(row), input.statementStartDate, input.statementEndDate)
      && !hasPotentialOfficialStatementRowForExistingCandidate(row, input.previewRows, input.matchContext)
    ))
    .map((row) => {
      const transactionId = row.transaction_id;
      const importId = row.import_id;
      if (!transactionId || !importId) {
        return undefined;
      }
      return {
        row: {
          ...row,
          transaction_id: transactionId,
          import_id: importId
        },
        signedAmountMinor: getExistingRowSignedAmountMinor(row)
      };
    })
    .filter((item): item is {
      row: typeof input.existingRows[number] & { transaction_id: string; import_id: string };
      signedAmountMinor: number;
    } => Boolean(item))
    .filter((item) => item.signedAmountMinor !== 0);

  const subset = findUniqueSignedSubset(candidates, input.deltaMinor);
  if (!subset) {
    return [];
  }

  const replacements = findReplacementRows(subset.map((item) => ({
    transactionId: item.row.transaction_id,
    accountId: item.row.account_id,
    date: getExistingRowClearedDate(item.row),
    description: item.row.description ?? "",
    signedAmountMinor: item.signedAmountMinor
  })), input.previewRows);
  return subset.map((item) => ({
    transactionId: item.row.transaction_id,
    importId: item.row.import_id,
    date: item.row.transaction_date,
    ...(item.row.post_date ? { postedDate: item.row.post_date } : {}),
    description: item.row.description ?? "",
    amountMinor: Number(item.row.amount_minor),
    signedAmountMinor: item.signedAmountMinor,
    accountName: item.row.account_name ?? input.account.name,
    ...(replacements.has(item.row.transaction_id) ? { replacedByRowId: replacements.get(item.row.transaction_id) } : {})
  }));
}

function hasPotentialOfficialStatementRowForExistingCandidate(
  candidate: {
    transaction_id?: string;
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    description?: string;
    amount_minor: number;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
  },
  previewRows: ImportPreviewRowDto[],
  matchContext: PreviewMatchContext
) {
  const candidateClearedDate = getExistingRowClearedDate(candidate);
  const candidateSignedAmountMinor = getExistingRowSignedAmountMinor(candidate);

  return previewRows.some((row) => {
    if (!row.accountId || row.accountId !== candidate.account_id) {
      return false;
    }

    const rowSignedAmountMinor = getSignedLedgerAmountMinor({
      entry_type: row.entryType,
      transfer_direction: row.transferDirection ?? null,
      amount_minor: row.amountMinor
    });
    if (rowSignedAmountMinor !== candidateSignedAmountMinor) {
      return false;
    }

    const dayDistance = Math.abs(daysBetween(row.date, candidateClearedDate));
    if (dayDistance > getDuplicateCandidateMaxDayDistance({ repeats: matchContext.repeats(row.rowIndex, candidate.transaction_id) })) {
      return false;
    }

    const description = candidate.description ?? "";
    const similarity = compareDescriptionSimilarity(row.description, description);
    const tokenSimilarity = getTokenSimilarity(row.description, description);
    return Boolean(getDuplicateMatchKind({ dayDistance, descriptionSimilarity: similarity, tokenSimilarity }))
      || isCardPaymentAliasReconciliationCandidate({
        previewRow: row,
        incomingSourceType: "pdf",
        candidateSourceType: "csv",
        candidateBankCertificationStatus: "provisional",
        candidateDescription: description,
        dayDistance
      });
  });
}

function findUniqueSignedSubset<T extends { signedAmountMinor: number }>(items: T[], targetMinor: number) {
  const states = new Map<number, { items: T[]; count: number }>();
  states.set(0, { items: [], count: 1 });

  for (const item of items) {
    const snapshot = Array.from(states.entries());
    for (const [sum, state] of snapshot) {
      const nextSum = sum + item.signedAmountMinor;
      const existing = states.get(nextSum);
      if (existing) {
        existing.count = Math.min(2, existing.count + state.count);
        continue;
      }
      states.set(nextSum, { items: [...state.items, item], count: state.count });
    }
  }

  const match = states.get(targetMinor);
  return match?.count === 1 ? match.items : undefined;
}

function autoIncludeDuplicateMatchesExplainedByStatementBalance(input: {
  accounts: AccountDto[];
  existingRows: {
    import_id?: string | null;
    source_type?: "csv" | "pdf" | "manual";
    transaction_id?: string;
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    description?: string;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
    bank_certification_status?: "provisional" | "statement_certified";
    account_name?: string;
  }[];
  previewRows: ImportPreviewRowDto[];
  statementCheckpoints: StatementCheckpointDraftDto[];
}) {
  if (!input.statementCheckpoints.length) {
    return;
  }

  const accountsById = new Map(input.accounts.map((account) => [account.id, account]));
  const accountsByName = groupAccountsByName(input.accounts);

  for (const checkpoint of input.statementCheckpoints) {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    if (!account) {
      continue;
    }

    const statementStartDate = normalizeStatementDate(checkpoint.statementStartDate) ?? undefined;
    const statementEndDate = normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth);
    const statementBalanceMinor = normalizeStatementBalanceInputMinor(Math.round(Number(checkpoint.statementBalanceMinor ?? 0)), account.kind);
    const projectedLedgerBalanceMinor = computeCheckpointLedgerBalanceMinor({
      openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(account.openingBalanceMinor ?? 0), account.kind),
      checkpoint: {
        account_id: account.id,
        checkpoint_month: checkpoint.checkpointMonth,
        statement_start_date: statementStartDate ?? null,
        statement_end_date: statementEndDate
      },
      rows: buildProjectedLedgerRows(input.existingRows, input.previewRows)
    });
    const deltaMinor = projectedLedgerBalanceMinor - statementBalanceMinor;
    const confirmableDuplicateRows = getStatementConfirmableDuplicateRowsForAccount(input.previewRows, account.id, statementEndDate);
    const confirmableDuplicateTotalMinor = sumSignedPreviewRows(confirmableDuplicateRows);

    // Reconciliation matches are intentionally cautious because bank posting dates
    // can differ across mid-cycle exports and final statements. If adding the
    // app-skipped or still-unresolved matched rows removes the exact
    // account-level statement delta, the statement has confirmed those rows
    // belong in this import. User-excluded rows keep their explicit decision.
    if (deltaMinor !== 0 && confirmableDuplicateRows.length > 0 && deltaMinor + confirmableDuplicateTotalMinor === 0) {
      for (const row of confirmableDuplicateRows) {
        row.commitStatus = "included";
        row.commitStatusReason = "Statement certification check confirmed this row belongs in the import.";
        row.reconciliationMatches = undefined;
      }
    }
  }
}

function autoIncludeCurrentPeriodStatementRowsReplacingPriorCertifiedMatches(input: {
  accounts: AccountDto[];
  existingRows: {
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
  }[];
  previewRows: ImportPreviewRowDto[];
  sourceType?: "csv" | "pdf" | "manual";
  statementCheckpoints: StatementCheckpointDraftDto[];
}) {
  if (input.sourceType !== "pdf" || !input.statementCheckpoints.length) {
    return;
  }

  const accountsById = new Map(input.accounts.map((account) => [account.id, account]));
  const accountsByName = groupAccountsByName(input.accounts);

  for (const checkpoint of input.statementCheckpoints) {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    if (!account) {
      continue;
    }

    const previousCheckpoint = getImmediatePreviousMatchedCheckpoint(account, checkpoint.checkpointMonth);
    if (!previousCheckpoint) {
      continue;
    }

    const statementStartDate = normalizeStatementDate(checkpoint.statementStartDate) ?? undefined;
    const statementEndDate = normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth);
    const statementBalanceMinor = normalizeStatementBalanceInputMinor(Math.round(Number(checkpoint.statementBalanceMinor ?? 0)), account.kind);
    const projectedLedgerBalanceMinor = computeCheckpointLedgerBalanceMinor({
      openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(account.openingBalanceMinor ?? 0), account.kind),
      checkpoint: {
        account_id: account.id,
        checkpoint_month: checkpoint.checkpointMonth,
        statement_start_date: statementStartDate ?? null,
        statement_end_date: statementEndDate
      },
      rows: buildProjectedLedgerRows(input.existingRows, input.previewRows)
    });
    const deltaMinor = projectedLedgerBalanceMinor - statementBalanceMinor;
    if (deltaMinor === 0) {
      continue;
    }

    const promotableRows = input.previewRows.filter((row) => {
      const signedMinor = getSignedLedgerAmountMinor({
        entry_type: row.entryType,
        transfer_direction: row.transferDirection ?? null,
        amount_minor: row.amountMinor
      });
      const matchedLedgerDate = row.reconciliationMatch?.date;
      return (
        row.accountId === account.id
        && row.date >= (statementStartDate ?? "0000-00-00")
        && row.date <= statementEndDate
        && row.commitStatus === "skipped"
        && Boolean(row.reconciliationMatch?.existingTransactionId)
        && (row.reconciliationMatchCount ?? 0) === 1
        && Boolean(matchedLedgerDate)
        && isDateWithinCheckpoint(matchedLedgerDate!, previousCheckpoint)
        && !isDateWithinRange(matchedLedgerDate!, statementStartDate, statementEndDate)
        && deltaMinor + signedMinor === 0
      );
    });

    if (promotableRows.length !== 1) {
      continue;
    }

    const row = promotableRows[0];
    row.commitStatus = "included";
    row.commitStatusReason = "Official statement row belongs to this statement period and will import. The prior certified match belongs to the previous matched statement.";
    row.reconciliationTargetTransactionId = undefined;
    row.reconciliationMatches = undefined;
    row.isCertifiedConflict = false;
    row.isStatementMatchResolved = false;
  }
}

function prioritizeCertifiedRowsExplainingStatementMismatch(input: {
  accounts: AccountDto[];
  existingRows: {
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
  }[];
  previewRows: ImportPreviewRowDto[];
  statementCheckpoints: StatementCheckpointDraftDto[];
}) {
  if (!input.statementCheckpoints.length) {
    return;
  }

  const accountsById = new Map(input.accounts.map((account) => [account.id, account]));
  const accountsByName = groupAccountsByName(input.accounts);

  for (const checkpoint of input.statementCheckpoints) {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    if (!account) {
      continue;
    }

    const statementStartDate = normalizeStatementDate(checkpoint.statementStartDate) ?? undefined;
    const statementEndDate = normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth);
    const statementBalanceMinor = normalizeStatementBalanceInputMinor(Math.round(Number(checkpoint.statementBalanceMinor ?? 0)), account.kind);
    const projectedLedgerBalanceMinor = computeCheckpointLedgerBalanceMinor({
      openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(account.openingBalanceMinor ?? 0), account.kind),
      checkpoint: {
        account_id: account.id,
        checkpoint_month: checkpoint.checkpointMonth,
        statement_start_date: statementStartDate ?? null,
        statement_end_date: statementEndDate
      },
      rows: buildProjectedLedgerRows(input.existingRows, input.previewRows)
    });
    const deltaMinor = projectedLedgerBalanceMinor - statementBalanceMinor;
    if (deltaMinor === 0) {
      continue;
    }

    const explainingRows = input.previewRows.filter((row) => (
      row.accountId === account.id
      && row.date <= statementEndDate
      && row.commitStatus === "skipped"
      && Boolean(row.reconciliationMatch?.existingTransactionId)
      && (row.reconciliationMatchCount ?? 0) === 1
      && Math.abs(getSignedLedgerAmountMinor({
        entry_type: row.entryType,
        transfer_direction: row.transferDirection ?? null,
        amount_minor: row.amountMinor
      })) === Math.abs(deltaMinor)
    ));

    if (explainingRows.length !== 1) {
      continue;
    }

    explainingRows[0].commitStatusReason = `Official statement row is already certified in the ledger. This row matches the current statement mismatch difference of ${formatMinorForReason(Math.abs(deltaMinor))}.`;
  }
}

function formatMinorForReason(amountMinor: number) {
  return (amountMinor / 100).toFixed(2);
}

function getImmediatePreviousMatchedCheckpoint(account: AccountDto, checkpointMonth: string) {
  const previous = (account.checkpointHistory ?? [])
    .filter((item) => item.month < checkpointMonth)
    .sort((left, right) => right.month.localeCompare(left.month))[0];

  if (!previous || previous.deltaMinor !== 0) {
    return undefined;
  }

  return {
    checkpoint_month: previous.month,
    statement_start_date: previous.statementStartDate ?? null,
    statement_end_date: previous.statementEndDate ?? null
  };
}

async function loadStatementChainBreaks(
  db: D1Database,
  checkpoints: StatementCheckpointDraftDto[]
) {
  const accountIds = Array.from(new Set(checkpoints.map((checkpoint) => checkpoint.accountId).filter((id): id is string => Boolean(id))));
  if (!accountIds.length) {
    return [];
  }

  const placeholders = accountIds.map(() => "?").join(", ");
  const rows = await db
    .prepare(`
      SELECT account_id, missing_checkpoint_month
      FROM statement_chain_breaks
      WHERE household_id = ?
        AND account_id IN (${placeholders})
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...accountIds)
    .all<{
      account_id: string;
      missing_checkpoint_month: string;
    }>();

  return rows.results;
}

// A statement uploaded again: the latest completed import that already
// saved a statement for the same account and month, so the review can say
// so instead of looking empty. A rolled-back import no longer counts.
async function attachPreviousStatementImports(
  db: D1Database,
  statementReconciliations: ImportPreviewStatementReconciliationDto[]
) {
  const accountIds = Array.from(new Set(statementReconciliations.map((item) => item.accountId).filter((id): id is string => Boolean(id))));
  if (!accountIds.length) {
    return;
  }

  const placeholders = accountIds.map(() => "?").join(", ");
  const rows = await db
    .prepare(`
      SELECT certificates.account_id, certificates.checkpoint_month,
        imports.id AS import_id, imports.source_label, imports.imported_at
      FROM statement_reconciliation_certificates AS certificates
      INNER JOIN imports ON imports.id = certificates.import_id AND imports.status = 'completed'
      WHERE certificates.household_id = ?
        AND certificates.account_id IN (${placeholders})
      ORDER BY imports.imported_at DESC
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...accountIds)
    .all<{ account_id: string; checkpoint_month: string; import_id: string; source_label: string; imported_at: string }>();

  for (const reconciliation of statementReconciliations) {
    const previous = rows.results.find((row) => (
      row.account_id === reconciliation.accountId && row.checkpoint_month === reconciliation.checkpointMonth
    ));
    if (previous) {
      reconciliation.previousStatementImport = {
        importId: previous.import_id,
        sourceLabel: previous.source_label,
        importedAt: previous.imported_at
      };
    }
  }
}

function isDateWithinRange(value: string, startDate?: string, endDate?: string) {
  return value >= (startDate ?? "0000-00-00") && value <= (endDate ?? "9999-12-31");
}

function isDateWithinCheckpoint(
  value: string,
  checkpoint: { checkpoint_month: string; statement_start_date: string | null; statement_end_date: string | null }
) {
  return isDateWithinRange(
    value,
    checkpoint.statement_start_date ?? undefined,
    checkpoint.statement_end_date ?? getMonthEndDate(checkpoint.checkpoint_month)
  );
}

function markResolvedCertifiedRowsForMatchedStatements(
  previewRows: ImportPreviewRowDto[],
  statementReconciliations: ImportPreviewDto["statementReconciliations"]
) {
  const matchedCheckpoints = statementReconciliations.filter((item) => item.status === "matched" && item.accountId && item.statementEndDate);
  if (!matchedCheckpoints.length) {
    return;
  }

  for (const row of previewRows) {
    row.isStatementMatchResolved = false;
  }

  for (const checkpoint of matchedCheckpoints) {
    for (const row of previewRows) {
      row.isCertifiedConflict = false;
      if (
        row.accountId === checkpoint.accountId
        && row.date <= checkpoint.statementEndDate!
        && (
          row.commitStatus === "skipped"
          || (row.commitStatus === "included" && Boolean(row.reconciliationTargetTransactionId))
        )
        && Boolean(row.reconciliationMatch?.existingTransactionId)
      ) {
        row.isStatementMatchResolved = true;
      }
    }
  }
}

function markCertifiedConflictRows(
  previewRows: ImportPreviewRowDto[],
  statementReconciliations: ImportPreviewDto["statementReconciliations"]
) {
  const checkpointsByAccountId = new Map(
    statementReconciliations
      .filter((item) => item.accountId)
      .map((item) => [item.accountId!, item])
  );

  for (const row of previewRows) {
    if (row.isStatementMatchResolved) {
      row.isCertifiedConflict = false;
      continue;
    }

    const checkpoint = row.accountId ? checkpointsByAccountId.get(row.accountId) : undefined;
    const hasCertifiedComparison = row.commitStatus === "skipped" && Boolean(row.reconciliationMatch?.existingTransactionId);
    row.isCertifiedConflict = Boolean(hasCertifiedComparison && checkpoint && checkpoint.status !== "matched");

    if (!row.isCertifiedConflict || !checkpoint) {
      continue;
    }

    const ledgerMatchDate = row.reconciliationMatch?.date;
    const isOutsidePeriod = Boolean(
      ledgerMatchDate
      && (
        (checkpoint.statementStartDate && ledgerMatchDate < checkpoint.statementStartDate)
        || (checkpoint.statementEndDate && ledgerMatchDate > checkpoint.statementEndDate)
      )
    );

    if (isOutsidePeriod && row.commitStatusReason) {
      row.commitStatusReason = `${row.commitStatusReason} The matched certified ledger row is outside this statement period.`;
    }
  }
}

function buildImportPreviewStatementReconciliations(input: {
  accounts: AccountDto[];
  existingRows: {
    import_id?: string | null;
    source_type?: "csv" | "pdf" | "manual";
    transaction_id?: string;
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    description?: string;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
    bank_certification_status?: "provisional" | "statement_certified";
    account_name?: string;
  }[];
  previewRows: ImportPreviewRowDto[];
  sourceType?: "csv" | "pdf" | "manual";
  statementCheckpoints: StatementCheckpointDraftDto[];
  statementChainBreaks: {
    account_id: string;
    missing_checkpoint_month: string;
  }[];
  matchContext: PreviewMatchContext;
}) {
  if (!input.statementCheckpoints.length) {
    return [];
  }

  const accountsById = new Map(input.accounts.map((account) => [account.id, account]));
  const accountsByName = groupAccountsByName(input.accounts);

  return input.statementCheckpoints.map((checkpoint) => {
    const account = resolvePreviewAccount(accountsById, accountsByName, checkpoint.accountId, checkpoint.accountName);
    const statementStartDate = normalizeStatementDate(checkpoint.statementStartDate) ?? undefined;
    const statementEndDate = normalizeStatementDate(checkpoint.statementEndDate) ?? getMonthEndDate(checkpoint.checkpointMonth);
    const statementBalanceMinor = account
      ? normalizeStatementBalanceInputMinor(Math.round(Number(checkpoint.statementBalanceMinor ?? 0)), account.kind)
      : Math.round(Number(checkpoint.statementBalanceMinor ?? 0));

    if (!account) {
      return {
        accountName: checkpoint.accountName,
        checkpointMonth: checkpoint.checkpointMonth,
        statementStartDate,
        statementEndDate,
        statementBalanceMinor,
        status: "unknown_account" as const
      };
    }

    const initialLedgerRows = buildProjectedLedgerRows(input.existingRows, input.previewRows);
    let projectedLedgerBalanceMinor = computeCheckpointLedgerBalanceMinor({
      openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(account.openingBalanceMinor ?? 0), account.kind),
      checkpoint: {
        account_id: account.id,
        checkpoint_month: checkpoint.checkpointMonth,
        statement_start_date: statementStartDate ?? null,
        statement_end_date: statementEndDate
      },
      rows: initialLedgerRows
    });
    let deltaMinor = projectedLedgerBalanceMinor - statementBalanceMinor;
    const supersededLedgerRows = input.sourceType === "pdf"
      ? findOfficialStatementSupersededLedgerRows({
        account,
        existingRows: input.existingRows,
        previewRows: input.previewRows,
        statementStartDate,
        statementEndDate,
        deltaMinor,
        matchContext: input.matchContext
      })
      : [];
    if (supersededLedgerRows.length) {
      const supersededIds = new Set(supersededLedgerRows.map((row) => row.transactionId));
      projectedLedgerBalanceMinor = computeCheckpointLedgerBalanceMinor({
        openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(account.openingBalanceMinor ?? 0), account.kind),
        checkpoint: {
          account_id: account.id,
          checkpoint_month: checkpoint.checkpointMonth,
          statement_start_date: statementStartDate ?? null,
          statement_end_date: statementEndDate
        },
        rows: buildProjectedLedgerRows(input.existingRows, input.previewRows, { excludedTransactionIds: supersededIds })
      });
      deltaMinor = projectedLedgerBalanceMinor - statementBalanceMinor;
    }
    const openingBalanceMinor = normalizeAccountOpeningBalanceMinor(Number(account.openingBalanceMinor ?? 0), account.kind);
    const reconciliationBreakdown = buildStatementReconciliationBreakdown({
      account,
      existingRows: input.existingRows,
      previewRows: input.previewRows,
      statementStartDate,
      statementEndDate,
      openingBalanceMinor,
      statementBalanceMinor,
      projectedLedgerBalanceMinor,
      deltaMinor,
      supersededLedgerRows
    });
    // What the statement says about the card itself: its number, what to
    // pay by when, and the bank's notices.
    const statementCardFacts = {
      ...(checkpoint.accountLast4 ? { accountLast4: checkpoint.accountLast4 } : {}),
      ...(normalizeStatementDate(checkpoint.paymentDueDate) ? { paymentDueDate: normalizeStatementDate(checkpoint.paymentDueDate)! } : {}),
      ...(Number(checkpoint.minimumPaymentMinor) > 0 ? { minimumPaymentMinor: Math.round(Number(checkpoint.minimumPaymentMinor)) } : {}),
      ...(cleanStatementNotices(checkpoint.notices).length ? { notices: cleanStatementNotices(checkpoint.notices) } : {})
    };
    const missingPriorCheckpoint = input.statementChainBreaks.find((breakItem) => (
      breakItem.account_id === account.id
      && breakItem.missing_checkpoint_month < checkpoint.checkpointMonth
    ));
    if (missingPriorCheckpoint) {
      return {
        accountName: account.name,
        accountId: account.id,
        accountKind: account.kind,
        ...statementCardFacts,
        checkpointMonth: checkpoint.checkpointMonth,
        statementStartDate,
        statementEndDate,
        statementBalanceMinor,
        projectedLedgerBalanceMinor,
        deltaMinor,
        ...(supersededLedgerRows.length ? { supersededLedgerRows } : {}),
        reconciliationBreakdown,
        status: "missing_prior_statement" as const
      };
    }
    const hasIdentityConfidence = hasStatementAccountIdentityConfidence({
      sourceType: input.sourceType,
      checkpoint,
      account
    });
    return {
      accountName: account.name,
      accountId: account.id,
      accountKind: account.kind,
      ...statementCardFacts,
      checkpointMonth: checkpoint.checkpointMonth,
      statementStartDate,
      statementEndDate,
      statementBalanceMinor,
      projectedLedgerBalanceMinor,
      deltaMinor,
      ...(supersededLedgerRows.length ? { supersededLedgerRows } : {}),
      reconciliationBreakdown,
      status: deltaMinor === 0
        ? hasIdentityConfidence ? "matched" as const : "identity_unconfirmed" as const
        : "mismatch" as const
    };
  });
}

function buildStatementReconciliationBreakdown(input: {
  account: AccountDto;
  existingRows: {
    transaction_id?: string;
    import_id?: string | null;
    source_type?: "csv" | "pdf" | "manual";
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    description?: string;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
    bank_certification_status?: "provisional" | "statement_certified";
    account_name?: string;
  }[];
  previewRows: ImportPreviewRowDto[];
  statementStartDate?: string;
  statementEndDate: string;
  openingBalanceMinor: number;
  statementBalanceMinor: number;
  projectedLedgerBalanceMinor: number;
  deltaMinor: number;
  supersededLedgerRows: NonNullable<ImportPreviewDto["statementReconciliations"][number]["supersededLedgerRows"]>;
}) {
  const reconciliationTargetIds = new Set(
    input.previewRows
      .map((row) => row.reconciliationTargetTransactionId)
      .filter((id): id is string => Boolean(id))
  );
  const supersededIds = new Set(input.supersededLedgerRows.map((row) => row.transactionId));
  const projectedRows = buildProjectedLedgerRows(input.existingRows, input.previewRows, {
    excludedTransactionIds: supersededIds
  });
  const priorLedgerRows = input.statementStartDate
    ? projectedRows.filter((row) => row.account_id === input.account.id && row.cleared_date < input.statementStartDate!)
    : [];
  const periodExistingRows = input.existingRows.filter((row) => (
    row.account_id === input.account.id
    && (!row.transaction_id || (!reconciliationTargetIds.has(row.transaction_id) && !supersededIds.has(row.transaction_id)))
    && isDateWithinRange(getExistingRowClearedDate(row), input.statementStartDate, input.statementEndDate)
  ));
  const includedStatementRows = input.previewRows.filter((row) => (
    row.accountId === input.account.id
    && row.commitStatus !== "skipped"
    && row.commitStatus !== "needs_review"
    && isDateWithinRange(row.date, input.statementStartDate, input.statementEndDate)
  ));
  const matchedStatementRows = includedStatementRows.filter((row) => row.reconciliationTargetTransactionId);
  const skippedStatementRows = input.previewRows.filter((row) => (
    row.accountId === input.account.id
    && (row.commitStatus === "skipped" || row.commitStatus === "needs_review")
    && isDateWithinRange(row.date, input.statementStartDate, input.statementEndDate)
  ));
  const priorLedgerBalanceMinor = input.openingBalanceMinor + sumSignedProjectedRows(priorLedgerRows);
  const periodExistingLedgerRowsMinor = sumSignedExistingRows(periodExistingRows);
  const includedStatementRowsMinor = sumSignedPreviewRows(includedStatementRows);
  const matchedStatementRowsMinor = sumSignedPreviewRows(matchedStatementRows);
  const skippedStatementRowsMinor = sumSignedPreviewRows(skippedStatementRows);
  const supersededLedgerRowsMinor = input.supersededLedgerRows.reduce((total, row) => total + row.signedAmountMinor, 0);

  return {
    openingBalanceMinor: input.openingBalanceMinor,
    priorLedgerBalanceMinor,
    statementPeriodExistingRowsMinor: periodExistingLedgerRowsMinor,
    includedStatementRowsMinor,
    matchedStatementRowsMinor,
    skippedStatementRowsMinor,
    supersededLedgerRowsMinor,
    projectedLedgerBalanceMinor: input.projectedLedgerBalanceMinor,
    statementBalanceMinor: input.statementBalanceMinor,
    deltaMinor: input.deltaMinor,
    periodExistingLedgerRowCount: periodExistingRows.length,
    skippedStatementRowCount: skippedStatementRows.length,
    matchedStatementRowCount: matchedStatementRows.length,
    periodExistingLedgerRows: periodExistingRows
      .sort((left, right) => Math.abs(getExistingRowSignedAmountMinor(right)) - Math.abs(getExistingRowSignedAmountMinor(left)))
      .map((row) => mapExistingRowToDiagnosticRow(row, input.account.name)),
    skippedStatementRows: skippedStatementRows
      .sort((left, right) => Math.abs(right.amountMinor) - Math.abs(left.amountMinor))
      .map(mapPreviewRowToDiagnosticRow),
    matchedStatementRows: matchedStatementRows
      .sort((left, right) => Math.abs(right.amountMinor) - Math.abs(left.amountMinor))
      .map(mapPreviewRowToDiagnosticRow),
    suspectedCauses: buildStatementReconciliationSuspectedCauses({
      deltaMinor: input.deltaMinor,
      periodExistingLedgerRowsMinor,
      skippedStatementRowsMinor,
      matchedStatementRowCount: matchedStatementRows.length,
      supersededLedgerRowCount: input.supersededLedgerRows.length
    })
  };
}

function sumSignedProjectedRows(rows: {
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  amount_minor: number;
}[]) {
  return rows.reduce((total, row) => total + getExistingRowSignedAmountMinor(row), 0);
}

function sumSignedExistingRows(rows: {
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  amount_minor: number;
}[]) {
  return rows.reduce((total, row) => total + getExistingRowSignedAmountMinor(row), 0);
}

function mapExistingRowToDiagnosticRow(
  row: {
    transaction_id?: string;
    account_id: string;
    transaction_date: string;
    post_date?: string | null;
    description?: string;
    entry_type: "expense" | "income" | "transfer";
    transfer_direction: "in" | "out" | null;
    amount_minor: number;
    account_name?: string;
    source_type?: "csv" | "pdf" | "manual";
    bank_certification_status?: "provisional" | "statement_certified";
  },
  fallbackAccountName: string
) {
  return {
    id: row.transaction_id ?? `${row.transaction_date}-${row.description ?? ""}-${row.amount_minor}`,
    accountId: row.account_id,
    date: row.transaction_date,
    ...(row.post_date ? { postedDate: row.post_date } : {}),
    dateRole: "transaction" as const,
    description: row.description ?? "",
    signedAmountMinor: getExistingRowSignedAmountMinor(row),
    accountName: row.account_name ?? fallbackAccountName,
    source: "ledger" as const,
    status: [row.source_type, row.bank_certification_status].filter(Boolean).join(" / ")
  };
}

function mapPreviewRowToDiagnosticRow(row: ImportPreviewRowDto) {
  const dateContext = getPreviewRowDateContext(row);
  return {
    id: row.rowId,
    ...(row.accountId ? { accountId: row.accountId } : {}),
    date: dateContext.postedDate,
    ...(dateContext.hasEventDateHint ? { eventDate: dateContext.eventDate } : {}),
    postedDate: dateContext.postedDate,
    dateRole: "posted" as const,
    description: row.description,
    signedAmountMinor: getSignedLedgerAmountMinor({
      entry_type: row.entryType,
      transfer_direction: row.transferDirection ?? null,
      amount_minor: row.amountMinor
    }),
    accountName: row.accountName ?? row.statementAccountName ?? "",
    source: "statement" as const,
    status: row.commitStatus
  };
}

function buildStatementReconciliationSuspectedCauses(input: {
  deltaMinor: number;
  periodExistingLedgerRowsMinor: number;
  skippedStatementRowsMinor: number;
  matchedStatementRowCount: number;
  supersededLedgerRowCount: number;
}) {
  if (input.deltaMinor === 0) {
    return ["The projected ledger balance now equals the statement balance."];
  }

  const causes: string[] = [];
  if (input.skippedStatementRowsMinor !== 0 && input.deltaMinor + input.skippedStatementRowsMinor === 0) {
    causes.push(`Skipped or needs-review statement rows total ${formatMinorForReason(Math.abs(input.skippedStatementRowsMinor))}, which exactly explains the difference.`);
  }
  if (input.periodExistingLedgerRowsMinor !== 0 && Math.abs(input.periodExistingLedgerRowsMinor) === Math.abs(input.deltaMinor)) {
    causes.push(`Existing ledger rows inside this statement period total ${formatMinorForReason(Math.abs(input.periodExistingLedgerRowsMinor))}, matching the difference. Check whether they belong to this account or should be replaced by the PDF.`);
  }
  if (input.matchedStatementRowCount > 0) {
    causes.push(`${input.matchedStatementRowCount} statement row${input.matchedStatementRowCount === 1 ? "" : "s"} will certify existing ledger rows. Check event dates versus posted dates if a row appears in the wrong period.`);
  }
  if (input.supersededLedgerRowCount > 0) {
    causes.push(`${input.supersededLedgerRowCount} provisional ledger row${input.supersededLedgerRowCount === 1 ? "" : "s"} can be removed because the official PDF does not contain them.`);
  }
  if (!causes.length) {
    causes.push("No single skipped statement row or existing ledger total explains the difference. Review account mapping, row direction, and unmatched rows.");
  }
  return causes;
}

function hasStatementAccountIdentityConfidence(input: {
  sourceType?: "csv" | "pdf" | "manual";
  checkpoint: StatementCheckpointDraftDto;
  account: AccountDto;
}) {
  if (input.sourceType !== "pdf") {
    return true;
  }

  if (
    (input.account.checkpointHistory?.length ?? 0) > 0
    || input.account.latestTransactionDate
    || Number(input.account.openingBalanceMinor ?? 0) !== 0
  ) {
    return true;
  }

  const detectedName = normalizeAccountIdentityName(input.checkpoint.detectedAccountName ?? input.checkpoint.accountName);
  const accountName = normalizeAccountIdentityName(input.account.name);
  if (!detectedName || !accountName) {
    return false;
  }

  return detectedName === accountName
    || detectedName.includes(accountName)
    || accountName.includes(detectedName);
}

function normalizeAccountIdentityName(value?: string) {
  return value?.toLowerCase().replace(/[^a-z0-9]+/g, "") ?? "";
}

function getRequestedCommitStatus(rawRow: Record<string, string>) {
  const value = rawRow.commitStatus ?? rawRow.previewCommitStatus;
  return value === "included" || value === "skipped" || value === "needs_review" ? value : undefined;
}

function getRequestedReconciliationTargetTransactionId(rawRow: Record<string, string>) {
  const value = rawRow.previewReconciliationTargetTransactionId ?? rawRow.reconciliationTargetTransactionId;
  return value?.trim() || undefined;
}

function applyRequestedReconciliationTargetToPreviewRow(
  previewRow: ImportPreviewRowDto,
  sourceType: "csv" | "pdf" | "manual" | undefined,
  requestedTransactionId?: string
) {
  if (!requestedTransactionId) {
    return;
  }

  const availableMatches = [
    ...(previewRow.reconciliationMatches ?? []),
    ...(previewRow.reconciliationMatch ? [previewRow.reconciliationMatch] : [])
  ];
  const requestedMatch = availableMatches.find((match) => match.existingTransactionId === requestedTransactionId);
  if (!requestedMatch?.existingTransactionId) {
    return;
  }

  previewRow.reconciliationMatch = requestedMatch;
  previewRow.reconciliationMatchCount = availableMatches.length;
  previewRow.reconciliationTargetTransactionId = requestedMatch.existingTransactionId;
  previewRow.reconciliationMatches = undefined;
  previewRow.commitStatus = "included";
  previewRow.commitStatusReason = sourceType === "pdf"
    ? "Official statement will certify the selected existing ledger row while preserving user edits."
    : requestedMatch.existingSourceType === "manual"
      ? "This import will promote the selected manual ledger row while preserving user edits and split links."
      : "This import will reconcile against the selected existing ledger row instead of creating a new one.";
}

function getDuplicateMatchRank(matchKind: "exact" | "probable" | "near") {
  if (matchKind === "exact") {
    return 0;
  }

  if (matchKind === "probable") {
    return 1;
  }

  return 2;
}

function getDefaultCommitStatus(matchKind?: "exact" | "probable" | "near") {
  if (matchKind === "exact" || matchKind === "probable") {
    return "skipped" as const;
  }

  if (matchKind === "near") {
    return "needs_review" as const;
  }

  return "included" as const;
}

function getCommitStatusReason(commitStatus: "included" | "skipped" | "needs_review", matchKind?: "exact" | "probable" | "near") {
  if (commitStatus === "skipped" && matchKind === "exact") {
    return "An exact reconciliation match already exists in the ledger.";
  }

  if (commitStatus === "skipped" && matchKind === "probable") {
    return "A probable reconciliation match already exists in the ledger.";
  }

  if (commitStatus === "needs_review") {
    return "A possible reconciliation match needs a user decision before commit.";
  }

  return undefined;
}

async function findOverlappingImports(db: D1Database, rows: ImportPreviewRowDto[]) {
  if (!rows.length) {
    return [];
  }

  const dates = rows.map((row) => row.date).sort();
  const accountIds = Array.from(new Set(rows.map((row) => row.accountId).filter(Boolean)));
  if (!accountIds.length) {
    return [];
  }

  const placeholders = accountIds.map(() => "?").join(", ");
  const overlapRows = await db
    .prepare(`
      SELECT
        imports.id,
        imports.source_label,
        imports.source_type,
        imports.imported_at,
        imports.status,
        accounts.account_name,
        CASE
          WHEN accounts.is_joint = 1 THEN 'Shared'
          ELSE people.display_name
        END AS owner_name,
        transactions.id AS transaction_id,
        transactions.transaction_date,
        transactions.description,
        transactions.amount_minor,
        transactions.entry_type,
        transactions.transfer_direction
      FROM imports
      INNER JOIN transactions ON transactions.import_id = imports.id
      INNER JOIN accounts ON accounts.id = transactions.account_id
      LEFT JOIN people ON people.id = accounts.owner_person_id
      WHERE imports.household_id = ?
        AND imports.status = 'completed'
        AND accounts.id IN (${placeholders})
        AND transactions.transaction_date BETWEEN ? AND ?
      ORDER BY imports.imported_at DESC, transactions.transaction_date ASC, transactions.id ASC
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, ...accountIds, dates[0], dates[dates.length - 1])
    .all<{
      id: string;
      source_label: string;
      source_type: "csv" | "pdf" | "manual";
      imported_at: string;
      status: "draft" | "completed" | "rolled_back";
      account_name: string;
      owner_name: string | null;
      transaction_id: string;
      transaction_date: string;
      description: string;
      amount_minor: number;
      entry_type: "expense" | "income" | "transfer";
      transfer_direction: "in" | "out" | null;
    }>();

  const importsById = new Map<string, ImportOverlapDto>();
  for (const row of overlapRows.results) {
    const overlap = importsById.get(row.id) ?? {
      id: row.id,
      sourceLabel: row.source_label,
      sourceType: row.source_type,
      importedAt: row.imported_at,
      status: row.status,
      transactionCount: 0,
      startDate: undefined,
      endDate: undefined,
      accountNames: [],
      overlapEntries: []
    };
    const accountLabel = `${row.account_name} - ${row.owner_name ?? "Shared"}`;
    const accountNames = new Set(overlap.accountNames);
    accountNames.add(accountLabel);
    overlap.accountNames = Array.from(accountNames).sort();
    overlap.transactionCount += 1;
    overlap.startDate = overlap.startDate && overlap.startDate < row.transaction_date ? overlap.startDate : row.transaction_date;
    overlap.endDate = overlap.endDate && overlap.endDate > row.transaction_date ? overlap.endDate : row.transaction_date;
    overlap.overlapEntries?.push({
      id: row.transaction_id,
      date: row.transaction_date,
      description: row.description,
      amountMinor: Number(row.amount_minor),
      accountName: accountLabel,
      entryType: row.entry_type,
      transferDirection: row.transfer_direction ?? undefined
    });
    importsById.set(row.id, overlap);
  }

  return Array.from(importsById.values());
}


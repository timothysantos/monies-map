import { statementNoticesFromJson } from "./statement-notices";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import {
  buildAccountHealth,
  computeCheckpointLedgerBalanceMinor,
  formatMoneyMinor,
  normalizeAccountOpeningBalanceMinor,
  normalizeStoredStatementBalanceMinor,
  slugify
} from "./app-repository-helpers";
import { recordAuditEvent } from "./app-repository-audit";
import { truncateReviewDescription } from "./review-description";
import type { AccountDto, HouseholdDto } from "../types/dto";

const TRANSFER_REVIEW_DESCRIPTION_MAX_LENGTH = 240;
export const TRANSFER_REVIEW_PAGE_LIMIT = 500;

type LoadUnresolvedTransfersOptions = {
  limit?: number;
  descriptionMaxLength?: number;
};

export async function loadHousehold(db: D1Database): Promise<HouseholdDto> {
  // Both reads at once: every page waits on this, and each sequential D1
  // round trip is a network trip in production.
  const [row, people] = await Promise.all([
    db
      .prepare("SELECT id, name, base_currency FROM households WHERE id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .first<{ id: string; name: string; base_currency: string }>(),
    db
      .prepare("SELECT id, display_name FROM people WHERE household_id = ? ORDER BY created_at")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; display_name: string }>()
  ]);

  return {
    id: row?.id ?? DEFAULT_HOUSEHOLD_ID,
    name: row?.name ?? "Household",
    baseCurrency: row?.base_currency ?? "SGD",
    people: people.results.map((person) => ({ id: person.id, name: person.display_name }))
  };
}

// A ledger row as a caller that already read the whole counted ledger holds
// it (the import preview): enough to fold it the way the two ledger reads
// in loadAccounts do, so that caller skips them.
export interface AccountLedgerRow {
  account_id: string;
  transaction_date: string;
  post_date: string | null;
  amount_minor: number;
  entry_type: "expense" | "income" | "transfer";
  transfer_direction: "in" | "out" | null;
  transfer_group_id: string | null;
  imported_at: string | null;
}

/**
 * loadAccounts' two ledger reads, folded in the Worker from rows already
 * read: the same per-account balance, latest dates and unresolved transfer
 * count, and the same net per account and cleared day. Rows must be the
 * counted ledger (manual, or from a completed import).
 */
export function summarizeAccountLedger(rows: AccountLedgerRow[]) {
  const signed = (row: AccountLedgerRow) => (
    row.entry_type === "income" || (row.entry_type === "transfer" && row.transfer_direction === "in")
      ? Number(row.amount_minor)
      : -Number(row.amount_minor)
  );
  const groupSizes = new Map<string, number>();
  for (const row of rows) {
    if (row.transfer_group_id) {
      groupSizes.set(row.transfer_group_id, (groupSizes.get(row.transfer_group_id) ?? 0) + 1);
    }
  }
  const byAccount = new Map<string, { account_id: string; balance_minor: number; latest_transaction_date: string; latest_imported_at: string | null; unresolved_transfer_count: number }>();
  const byDay = new Map<string, { account_id: string; cleared_date: string; net_minor: number }>();
  for (const row of rows) {
    const amount = signed(row);
    const account = byAccount.get(row.account_id);
    const unresolved = row.entry_type === "transfer" && (!row.transfer_group_id || (groupSizes.get(row.transfer_group_id) ?? 0) < 2) ? 1 : 0;
    if (account) {
      account.balance_minor += amount;
      if (row.transaction_date > account.latest_transaction_date) account.latest_transaction_date = row.transaction_date;
      if (row.imported_at && (!account.latest_imported_at || row.imported_at > account.latest_imported_at)) account.latest_imported_at = row.imported_at;
      account.unresolved_transfer_count += unresolved;
    } else {
      byAccount.set(row.account_id, { account_id: row.account_id, balance_minor: amount, latest_transaction_date: row.transaction_date, latest_imported_at: row.imported_at ?? null, unresolved_transfer_count: unresolved });
    }
    const clearedDate = row.post_date ?? row.transaction_date;
    const key = `${row.account_id}\u0000${clearedDate}`;
    const day = byDay.get(key);
    if (day) {
      day.net_minor += amount;
    } else {
      byDay.set(key, { account_id: row.account_id, cleared_date: clearedDate, net_minor: amount });
    }
  }
  return [{ results: [...byAccount.values()] }, { results: [...byDay.values()] }] as const;
}

/**
 * Every account with its balance, health and statement history.
 * `ledgerRows` (or a promise of them) is the counted ledger a caller has
 * already read; given it, the two ledger reads are folded from it instead
 * (summarizeAccountLedger), with the same result.
 */
export async function loadAccounts(db: D1Database, options: {
  ledgerRows?: AccountLedgerRow[] | Promise<AccountLedgerRow[]>;
  // Also total each account up to this day (YYYY-MM-DD) as
  // `balanceOnDateMinor`, from the per-day fold already read (the Imports
  // page's "Today, against your bank app" check).
  balanceOn?: string;
} = {}): Promise<AccountDto[]> {
  // The five reads below are independent and are sent together (awaited at
  // the end): each sequential D1 round trip is a network trip in production.
  const accountsRead = db
    .prepare(`
      SELECT
        accounts.id,
        accounts.institution_id,
        institutions.name AS institution_name,
        accounts.owner_person_id,
        people.display_name AS owner_name,
        accounts.account_name,
        accounts.account_kind,
        accounts.currency,
        accounts.opening_balance_minor,
        accounts.is_joint,
        accounts.is_active
      FROM accounts
      INNER JOIN institutions ON institutions.id = accounts.institution_id
      LEFT JOIN people ON people.id = accounts.owner_person_id
      WHERE accounts.household_id = ?
      ORDER BY lower(institutions.name), lower(accounts.account_name)
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{
      id: string;
      institution_id: string;
      institution_name: string;
      owner_person_id: string | null;
      owner_name: string | null;
      account_name: string;
      account_kind: "bank" | "credit_card" | "cash" | "investment";
      currency: string;
      opening_balance_minor: number;
      is_joint: number;
      is_active: number;
    }>();

  // The ledger is folded in D1, not in the Worker: the per-row read this
  // replaced moved every transaction (7,000+ rows, 1.7 MB in production) on
  // each Imports, Settings and Summary-pills load. Rows count when they are
  // manual or belong to a completed import. A signed amount is money in
  // (income, or a transfer in) as plus, everything else as minus.
  const ledgerReads = options.ledgerRows ? Promise.resolve(options.ledgerRows).then(summarizeAccountLedger) : Promise.all([
    db
      .prepare(`
        WITH counted AS (
          SELECT
            transactions.account_id,
            transactions.transaction_date,
            transactions.entry_type,
            transactions.transfer_group_id,
            CASE
              WHEN transactions.entry_type = 'income'
                OR (transactions.entry_type = 'transfer' AND transactions.transfer_direction = 'in')
              THEN transactions.amount_minor
              ELSE -transactions.amount_minor
            END AS signed_amount_minor,
            imports.imported_at
          FROM transactions
          LEFT JOIN imports ON imports.id = transactions.import_id
          WHERE transactions.household_id = ?
            AND (transactions.import_id IS NULL OR imports.status = 'completed')
        ),
        transfer_group_sizes AS (
          SELECT transfer_group_id, COUNT(*) AS group_size
          FROM counted
          WHERE transfer_group_id IS NOT NULL
          GROUP BY transfer_group_id
        )
        SELECT
          counted.account_id,
          SUM(counted.signed_amount_minor) AS balance_minor,
          MAX(counted.transaction_date) AS latest_transaction_date,
          MAX(counted.imported_at) AS latest_imported_at,
          SUM(
            CASE
              WHEN counted.entry_type = 'transfer'
                AND (counted.transfer_group_id IS NULL OR COALESCE(transfer_group_sizes.group_size, 0) < 2)
              THEN 1 ELSE 0
            END
          ) AS unresolved_transfer_count
        FROM counted
        LEFT JOIN transfer_group_sizes ON transfer_group_sizes.transfer_group_id = counted.transfer_group_id
        GROUP BY counted.account_id
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{
        account_id: string;
        balance_minor: number;
        latest_transaction_date: string;
        latest_imported_at: string | null;
        unresolved_transfer_count: number;
      }>(),
    // Net movement per account and cleared day: all a statement checkpoint
    // needs to total an account up to its statement end date.
    db
      .prepare(`
        SELECT
          transactions.account_id,
          COALESCE(transactions.post_date, transactions.transaction_date) AS cleared_date,
          SUM(
            CASE
              WHEN transactions.entry_type = 'income'
                OR (transactions.entry_type = 'transfer' AND transactions.transfer_direction = 'in')
              THEN transactions.amount_minor
              ELSE -transactions.amount_minor
            END
          ) AS net_minor
        FROM transactions
        LEFT JOIN imports ON imports.id = transactions.import_id
        WHERE transactions.household_id = ?
          AND (transactions.import_id IS NULL OR imports.status = 'completed')
        GROUP BY transactions.account_id, cleared_date
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ account_id: string; cleared_date: string; net_minor: number }>()
  ]);

  const latestCheckpointRead = db
    .prepare(`
      SELECT
        account_id,
        checkpoint_month,
        statement_start_date,
        statement_end_date,
        statement_balance_minor,
        note
      FROM account_balance_checkpoints
      WHERE household_id = ?
        AND checkpoint_month = (
          SELECT MAX(inner_checkpoint.checkpoint_month)
          FROM account_balance_checkpoints AS inner_checkpoint
          WHERE inner_checkpoint.household_id = account_balance_checkpoints.household_id
            AND inner_checkpoint.account_id = account_balance_checkpoints.account_id
        )
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{
      account_id: string;
      checkpoint_month: string;
      statement_start_date: string | null;
      statement_end_date: string | null;
      statement_balance_minor: number;
      note: string | null;
    }>();

  const checkpointHistoryRead = db
    .prepare(`
      SELECT
        account_id,
        checkpoint_month,
        statement_start_date,
        statement_end_date,
        statement_balance_minor,
        payment_due_date,
        minimum_payment_minor,
        statement_notices_json,
        note
      FROM account_balance_checkpoints
      WHERE household_id = ?
      ORDER BY checkpoint_month DESC, created_at DESC
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{
      account_id: string;
      checkpoint_month: string;
      statement_start_date: string | null;
      statement_end_date: string | null;
      statement_balance_minor: number;
      payment_due_date: string | null;
      minimum_payment_minor: number | null;
      statement_notices_json: string | null;
      note: string | null;
    }>();
  const [result, [accountLedgerRows, clearedDayRows], latestCheckpointRows, checkpointHistoryRows] = await Promise.all([
    accountsRead,
    ledgerReads,
    latestCheckpointRead,
    checkpointHistoryRead
  ]);

  const checkpointByAccountId = new Map(
    latestCheckpointRows.results.map((row) => [row.account_id, row])
  );

  const balanceByAccountId = new Map<string, number>();
  const latestTransactionDateByAccountId = new Map<string, string>();
  const latestImportAtByAccountId = new Map<string, string>();
  const unresolvedTransferCountByAccountId = new Map<string, number>();
  const checkpointLedgerNetByAccountId = new Map<string, number>();
  const checkpointHistoryByAccountId = new Map<string, AccountDto["checkpointHistory"]>();
  const openingBalanceByAccountId = new Map(
    result.results.map((account) => [
      account.id,
      normalizeAccountOpeningBalanceMinor(Number(account.opening_balance_minor ?? 0), account.account_kind)
    ])
  );
  const accountKindByAccountId = new Map(
    result.results.map((account) => [account.id, account.account_kind])
  );

  for (const row of accountLedgerRows.results) {
    balanceByAccountId.set(row.account_id, Number(row.balance_minor ?? 0));
    latestTransactionDateByAccountId.set(row.account_id, row.latest_transaction_date);
    if (row.latest_imported_at) {
      latestImportAtByAccountId.set(row.account_id, row.latest_imported_at);
    }
    unresolvedTransferCountByAccountId.set(row.account_id, Number(row.unresolved_transfer_count ?? 0));
  }

  // Each checkpoint totals only its own account's days. A day's net is
  // carried as one signed "income" row, which the balance helper adds as is.
  const transactionRowsByAccountId = new Map<string, {
    account_id: string;
    cleared_date: string;
    entry_type: "income";
    transfer_direction: null;
    amount_minor: number;
  }[]>();
  for (const row of clearedDayRows.results) {
    const dayRow = {
      account_id: row.account_id,
      cleared_date: row.cleared_date,
      entry_type: "income" as const,
      transfer_direction: null,
      amount_minor: Number(row.net_minor ?? 0)
    };
    const accountRows = transactionRowsByAccountId.get(row.account_id);
    if (accountRows) {
      accountRows.push(dayRow);
    } else {
      transactionRowsByAccountId.set(row.account_id, [dayRow]);
    }
  }

  // The opening plus every day cleared up to `balanceOn`: the statement
  // check's sum with today as its end date.
  const balanceOnDateByAccountId = new Map<string, number>();
  if (options.balanceOn) {
    for (const row of clearedDayRows.results) {
      if (row.cleared_date <= options.balanceOn) {
        balanceOnDateByAccountId.set(row.account_id, (balanceOnDateByAccountId.get(row.account_id) ?? 0) + Number(row.net_minor ?? 0));
      }
    }
  }

  for (const checkpoint of latestCheckpointRows.results) {
    checkpointLedgerNetByAccountId.set(
      checkpoint.account_id,
      computeCheckpointLedgerBalanceMinor({
        openingBalanceMinor: openingBalanceByAccountId.get(checkpoint.account_id) ?? 0,
        checkpoint,
        rows: transactionRowsByAccountId.get(checkpoint.account_id) ?? []
      })
    );
  }

  for (const checkpoint of checkpointHistoryRows.results) {
    const computedBalanceMinor = computeCheckpointLedgerBalanceMinor({
      openingBalanceMinor: openingBalanceByAccountId.get(checkpoint.account_id) ?? 0,
      checkpoint,
      rows: transactionRowsByAccountId.get(checkpoint.account_id) ?? []
    });
    const statementBalanceMinor = normalizeStoredStatementBalanceMinor(
      Number(checkpoint.statement_balance_minor ?? 0),
      accountKindByAccountId.get(checkpoint.account_id),
      computedBalanceMinor
    );
    const currentHistory = checkpointHistoryByAccountId.get(checkpoint.account_id) ?? [];
    currentHistory.push({
      month: checkpoint.checkpoint_month,
      statementStartDate: checkpoint.statement_start_date ?? undefined,
      statementEndDate: checkpoint.statement_end_date ?? undefined,
      statementBalanceMinor,
      computedBalanceMinor,
      deltaMinor: computedBalanceMinor - statementBalanceMinor,
      ...(checkpoint.payment_due_date ? { paymentDueDate: checkpoint.payment_due_date } : {}),
      // A minimum of 0 is a value (the statement asks for nothing), not "none".
      ...(checkpoint.minimum_payment_minor != null ? { minimumPaymentMinor: Number(checkpoint.minimum_payment_minor) } : {}),
      ...(statementNoticesFromJson(checkpoint.statement_notices_json).length ? { notices: statementNoticesFromJson(checkpoint.statement_notices_json) } : {}),
      note: checkpoint.note ?? undefined
    });
    checkpointHistoryByAccountId.set(checkpoint.account_id, currentHistory);
  }

  return result.results.map((row) => ({
    ...buildAccountHealth({
      accountId: row.id,
      openingBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(row.opening_balance_minor ?? 0), row.account_kind),
      latestTransactionDate: latestTransactionDateByAccountId.get(row.id),
      latestImportAt: latestImportAtByAccountId.get(row.id),
      unresolvedTransferCount: unresolvedTransferCountByAccountId.get(row.id) ?? 0,
      currentLedgerBalanceMinor: normalizeAccountOpeningBalanceMinor(Number(row.opening_balance_minor ?? 0), row.account_kind) + (balanceByAccountId.get(row.id) ?? 0),
      checkpoint: checkpointByAccountId.get(row.id),
      accountKind: row.account_kind,
      checkpointLedgerNetMinor: checkpointLedgerNetByAccountId.get(row.id),
      checkpointHistory: checkpointHistoryByAccountId.get(row.id) ?? []
    }),
    id: row.id,
    institutionId: row.institution_id,
    ownerPersonId: row.owner_person_id ?? undefined,
    name: row.account_name,
    institution: row.institution_name,
    kind: row.account_kind,
    ownerLabel: row.owner_name ?? "Shared",
    currency: row.currency,
    isJoint: Boolean(row.is_joint),
    isActive: Boolean(row.is_active),
    openingBalanceMinor: Number(row.opening_balance_minor ?? 0),
    ...(options.balanceOn ? {
      balanceOnDateMinor: (openingBalanceByAccountId.get(row.id) ?? 0) + (balanceOnDateByAccountId.get(row.id) ?? 0)
    } : {})
  }));
}

export async function loadAccountReferences(db: D1Database): Promise<AccountDto[]> {
  const result = await db
    .prepare(`
      SELECT
        accounts.id,
        accounts.institution_id,
        institutions.name AS institution_name,
        accounts.owner_person_id,
        people.display_name AS owner_name,
        accounts.account_name,
        accounts.account_kind,
        accounts.currency,
        accounts.opening_balance_minor,
        accounts.is_joint,
        accounts.is_active
      FROM accounts
      INNER JOIN institutions ON institutions.id = accounts.institution_id
      LEFT JOIN people ON people.id = accounts.owner_person_id
      WHERE accounts.household_id = ?
      ORDER BY lower(institutions.name), lower(accounts.account_name)
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{
      id: string;
      institution_id: string;
      institution_name: string;
      owner_person_id: string | null;
      owner_name: string | null;
      account_name: string;
      account_kind: "bank" | "credit_card" | "cash" | "investment";
      currency: string;
      opening_balance_minor: number;
      is_joint: number;
      is_active: number;
    }>();

  return result.results.map((row) => ({
    id: row.id,
    institutionId: row.institution_id,
    ownerPersonId: row.owner_person_id ?? undefined,
    name: row.account_name,
    institution: row.institution_name,
    kind: row.account_kind,
    ownerLabel: row.owner_name ?? "Shared",
    currency: row.currency,
    isJoint: Boolean(row.is_joint),
    isActive: Boolean(row.is_active),
    openingBalanceMinor: Number(row.opening_balance_minor ?? 0)
  }));
}

async function findOrCreateInstitution(db: D1Database, name: string) {
  const trimmed = name.trim();
  const existing = await db
    .prepare(`
      SELECT id
      FROM institutions
      WHERE household_id = ? AND lower(name) = lower(?)
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, trimmed)
    .first<{ id: string }>();

  if (existing) {
    return existing.id;
  }

  const id = `inst-${slugify(trimmed)}-${crypto.randomUUID().slice(0, 8)}`;
  await db
    .prepare(`
      INSERT INTO institutions (id, household_id, name)
      VALUES (?, ?, ?)
    `)
    .bind(id, DEFAULT_HOUSEHOLD_ID, trimmed)
    .run();

  return id;
}

export async function createAccountRecord(
  db: D1Database,
  input: {
    name: string;
    institution: string;
    kind: string;
    currency: string;
    openingBalanceMinor?: number;
    ownerPersonId?: string | null;
    isJoint?: boolean;
  }
) {
  const institutionId = await findOrCreateInstitution(db, input.institution);
  const accountId = `account-${slugify(input.name)}-${crypto.randomUUID().slice(0, 8)}`;
  const ownerPersonId = input.ownerPersonId?.trim() ? input.ownerPersonId : null;
  const isJoint = input.isJoint ?? !ownerPersonId;

  await db
    .prepare(`
      INSERT INTO accounts (
        id, household_id, institution_id, owner_person_id,
        account_name, account_kind, currency, opening_balance_minor, is_joint, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `)
    .bind(
      accountId,
      DEFAULT_HOUSEHOLD_ID,
      institutionId,
      ownerPersonId,
      input.name.trim(),
      input.kind,
      input.currency.trim() || "SGD",
      Math.round(input.openingBalanceMinor ?? 0),
      isJoint ? 1 : 0
    )
    .run();

  await recordAuditEvent(db, {
    entityType: "account",
    entityId: accountId,
    action: "account_created",
    detail: `Created account ${input.name.trim()} with opening balance ${formatMoneyMinor(input.openingBalanceMinor ?? 0)}.`
  });

  return { accountId, created: true };
}

export async function updateAccountRecord(
  db: D1Database,
  input: {
    accountId: string;
    name: string;
    institution: string;
    kind: string;
    currency: string;
    openingBalanceMinor?: number;
    ownerPersonId?: string | null;
    isJoint?: boolean;
  }
) {
  const existing = await db
    .prepare(`
      SELECT id, account_name, opening_balance_minor
      FROM accounts
      WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId)
    .first<{ id: string; account_name: string; opening_balance_minor: number }>();

  if (!existing) {
    throw new Error(`Unknown account: ${input.accountId}`);
  }

  const institutionId = await findOrCreateInstitution(db, input.institution);
  const ownerPersonId = input.ownerPersonId?.trim() ? input.ownerPersonId : null;
  const isJoint = input.isJoint ?? !ownerPersonId;

  await db
    .prepare(`
      UPDATE accounts
      SET institution_id = ?, owner_person_id = ?, account_name = ?, account_kind = ?, currency = ?, opening_balance_minor = ?, is_joint = ?
      WHERE household_id = ? AND id = ?
    `)
    .bind(
      institutionId,
      ownerPersonId,
      input.name.trim(),
      input.kind,
      input.currency.trim() || "SGD",
      Math.round(input.openingBalanceMinor ?? 0),
      isJoint ? 1 : 0,
      DEFAULT_HOUSEHOLD_ID,
      input.accountId
    )
    .run();

  await recordAuditEvent(db, {
    entityType: "account",
    entityId: input.accountId,
    action: "account_updated",
    detail: `Updated ${existing.account_name} -> ${input.name.trim()}; opening balance ${formatMoneyMinor(existing.opening_balance_minor)} -> ${formatMoneyMinor(input.openingBalanceMinor ?? 0)}.`
  });

  return { accountId: input.accountId, updated: true };
}

export async function updatePersonRecord(
  db: D1Database,
  input: {
    personId: string;
    name: string;
  }
) {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error("Person name is required.");
  }

  const existing = await db
    .prepare("SELECT id, display_name FROM people WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.personId)
    .first<{ id: string; display_name: string }>();

  if (!existing) {
    throw new Error(`Unknown person: ${input.personId}`);
  }

  await db
    .prepare(`
      UPDATE people
      SET display_name = ?
      WHERE household_id = ? AND id = ?
    `)
    .bind(trimmedName, DEFAULT_HOUSEHOLD_ID, input.personId)
    .run();

  await recordAuditEvent(db, {
    entityType: "person",
    entityId: input.personId,
    action: "person_updated",
    detail: `Updated person ${existing.display_name} -> ${trimmedName}.`
  });

  return { personId: input.personId, updated: true };
}

export async function archiveAccountRecord(
  db: D1Database,
  input: {
    accountId: string;
  }
) {
  const existing = await db
    .prepare("SELECT account_name FROM accounts WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId)
    .first<{ account_name: string }>();

  await db
    .prepare(`
      UPDATE accounts
      SET is_active = 0
      WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, input.accountId)
    .run();

  await recordAuditEvent(db, {
    entityType: "account",
    entityId: input.accountId,
    action: "account_archived",
    detail: `Archived account ${existing?.account_name ?? input.accountId}.`
  });

  return { accountId: input.accountId, archived: true };
}

export async function loadUnresolvedTransfers(db: D1Database, options: LoadUnresolvedTransfersOptions = {}) {
  const limit = options.limit ? Math.max(1, Math.min(500, Math.trunc(options.limit))) : null;
  const descriptionMaxLength = Math.max(
    40,
    Math.min(1000, Math.trunc(options.descriptionMaxLength ?? TRANSFER_REVIEW_DESCRIPTION_MAX_LENGTH))
  );
  const limitClause = limit ? "LIMIT ?" : "";
  const result = await db
    .prepare(`
      SELECT
        transactions.id,
        transactions.transaction_date,
        SUBSTR(transactions.description, 1, ?) AS description,
        LENGTH(transactions.description) AS description_length,
        transactions.amount_minor,
        transactions.transfer_direction,
        accounts.account_name
      FROM transactions
      INNER JOIN accounts ON accounts.id = transactions.account_id
      LEFT JOIN imports ON imports.id = transactions.import_id
      LEFT JOIN (
        SELECT transfer_group_id, COUNT(*) AS pair_count
        FROM transactions
        WHERE household_id = ? AND transfer_group_id IS NOT NULL
        GROUP BY transfer_group_id
      ) AS grouped ON grouped.transfer_group_id = transactions.transfer_group_id
      WHERE transactions.household_id = ?
        AND transactions.entry_type = 'transfer'
        AND transactions.transfer_review_dismissed_at IS NULL
        AND (transactions.import_id IS NULL OR imports.status = 'completed')
        AND (
          transactions.transfer_group_id IS NULL
          OR COALESCE(grouped.pair_count, 0) < 2
        )
      ORDER BY transactions.transaction_date DESC, transactions.created_at DESC
      ${limitClause}
    `)
    .bind(descriptionMaxLength + 1, DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID, ...(limit ? [limit] : []))
    .all<{
      id: string;
      transaction_date: string;
      description: string;
      description_length: number;
      amount_minor: number;
      transfer_direction: "in" | "out" | null;
      account_name: string;
    }>();

  return result.results.map((row) => ({
    entryId: row.id,
    date: row.transaction_date,
    description: truncateReviewDescription(row.description, descriptionMaxLength),
    accountName: row.account_name,
    amountMinor: Number(row.amount_minor),
    transferDirection: row.transfer_direction ?? undefined,
    descriptionTruncated: Number(row.description_length ?? 0) > descriptionMaxLength
  }));
}

export async function dismissUnresolvedTransfer(db: D1Database, entryId: string) {
  const transfer = await db
    .prepare(`
      SELECT id, description
      FROM transactions
      WHERE household_id = ?
        AND id = ?
        AND entry_type = 'transfer'
        AND transfer_review_dismissed_at IS NULL
      LIMIT 1
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, entryId)
    .first<{ id: string; description: string }>();

  if (!transfer) {
    throw new Error("Unknown unresolved transfer.");
  }

  await db
    .prepare(`
      UPDATE transactions
      SET transfer_review_dismissed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE household_id = ? AND id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, entryId)
    .run();

  await recordAuditEvent(db, {
    entityType: "transaction",
    entityId: entryId,
    action: "transfer_review_dismissed",
    detail: `Cleared unresolved transfer review for ${transfer.description}.`
  });

  return { dismissedCount: 1 };
}

export async function dismissAllUnresolvedTransfers(db: D1Database) {
  const transfers = await loadUnresolvedTransfers(db);
  if (!transfers.length) {
    return { dismissedCount: 0 };
  }

  for (let index = 0; index < transfers.length; index += 50) {
    const chunk = transfers.slice(index, index + 50);
    const placeholders = chunk.map(() => "?").join(", ");
    await db
      .prepare(`
        UPDATE transactions
        SET transfer_review_dismissed_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE household_id = ?
          AND id IN (${placeholders})
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, ...chunk.map((transfer) => transfer.entryId))
      .run();
  }

  await recordAuditEvent(db, {
    entityType: "transaction",
    entityId: "unresolved-transfers",
    action: "transfer_review_dismissed_all",
    detail: `Cleared ${transfers.length} unresolved transfer reviews.`
  });

  return { dismissedCount: transfers.length };
}

export async function loadAuditEvents(db: D1Database) {
  const result = await db
    .prepare(`
      SELECT id, entity_type, entity_id, action, detail, created_at
      FROM audit_events
      WHERE household_id = ?
        AND entity_type <> 'ask_auto'
      ORDER BY created_at DESC
      LIMIT 12
    `)
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{ id: string; entity_type: string; entity_id: string; action: string; detail: string; created_at: string }>();

  return result.results.map((row) => ({
    id: row.id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    action: row.action,
    detail: row.detail,
    createdAt: row.created_at
  }));
}

// Runtime schema initialization (H15a). Brings existing databases up to the
// current schema with additive, idempotent repairs, once per D1 binding per
// isolate. Seeding lives in app-repository-seed.ts; optimizing this path is a
// separate decision.

import { backfillSplitBatches } from "./app-repository-split-batches";
import { repairLegacyOcbcValueDatePostDates } from "./app-repository-post-date-repairs";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";

// A Worker isolate can serve concurrent first requests. Keep additive schema
// checks single-filed so two requests cannot attempt the same D1 migration.
const schemaInitializationByDatabase = new WeakMap<D1Database, Promise<void>>();

// The production and demo migration for transfer purposes runs these same
// statements (docs/proposals/transfer-purpose.md, "Storage and migration").
export const TRANSFER_PURPOSE_COLUMN_STATEMENTS = [
  "ALTER TABLE transactions ADD COLUMN transfer_purpose_category_id TEXT",
  "ALTER TABLE transactions ADD COLUMN transfer_purpose_person_id TEXT",
  "ALTER TABLE transactions ADD COLUMN transfer_purpose_source TEXT"
] as const;

// A settled-period correction is a split_settlements row that carries which
// expense it corrects and why (docs/proposals/settled-correction.md,
// "Storage and migration"). Production and demo run these same statements
// before the code is deployed.
export const SPLIT_CORRECTION_COLUMN_STATEMENTS = [
  "ALTER TABLE split_settlements ADD COLUMN correction_source_id TEXT",
  "ALTER TABLE split_settlements ADD COLUMN correction_reason TEXT"
] as const;

export async function ensureDemoSchema(db: D1Database) {
  const pending = schemaInitializationByDatabase.get(db);
  if (pending) {
    return pending;
  }

  const initialization = ensureDemoSchemaOnce(db);
  schemaInitializationByDatabase.set(db, initialization);

  try {
    await initialization;
  } catch (error) {
    // A transient D1 error must be retryable on the next request.
    schemaInitializationByDatabase.delete(db);
    throw error;
  }
}

// Same as ensureDemoSchema, and reports whether this call started the
// initialization (cold) or found it already done or in flight (warm).
export async function ensureDemoSchemaTimed(db: D1Database) {
  const cold = !schemaInitializationByDatabase.has(db);
  await ensureDemoSchema(db);
  return { cold };
}

async function ensureDemoSchemaOnce(rawDb: D1Database) {
  // One read replaces ~35 "CREATE ... IF NOT EXISTS" round trips on a
  // database that already has them: each is a sequential D1 call, and this
  // runs on every cold isolate.
  const db = await skipExistingSchemaObjects(rawDb);
  let shouldBackfillImportedPostDates = false;
  let shouldResetRolledBackStatementCertifications = false;

  // Legacy repairs below record audit events, so the table must exist before
  // any of them run. schema.sql does not create it.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id)
      )
    `)
    .run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS monthly_snapshot_refreshes (
      household_id TEXT NOT NULL,
      month_key TEXT NOT NULL,
      refresh_token TEXT NOT NULL,
      requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (household_id, month_key),
      FOREIGN KEY (household_id) REFERENCES households(id)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS monthly_plan_row_splits (
      id TEXT PRIMARY KEY,
      monthly_plan_row_id TEXT NOT NULL,
      person_id TEXT NOT NULL,
      ratio_basis_points INTEGER NOT NULL CHECK (
        ratio_basis_points BETWEEN 0 AND 10000
      ),
      amount_minor INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (monthly_plan_row_id) REFERENCES monthly_plan_rows(id) ON DELETE CASCADE,
      FOREIGN KEY (person_id) REFERENCES people(id)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS monthly_plan_entry_links (
      id TEXT PRIMARY KEY,
      monthly_plan_row_id TEXT NOT NULL,
      transaction_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (monthly_plan_row_id) REFERENCES monthly_plan_rows(id) ON DELETE CASCADE,
      FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
      UNIQUE (monthly_plan_row_id, transaction_id)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS monthly_plan_match_hints (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      person_id TEXT,
      category_id TEXT,
      account_id TEXT,
      label_normalized TEXT NOT NULL,
      description_pattern TEXT NOT NULL,
      amount_minor INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (household_id) REFERENCES households(id),
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (category_id) REFERENCES categories(id),
      FOREIGN KEY (account_id) REFERENCES accounts(id),
      UNIQUE (household_id, person_id, category_id, account_id, label_normalized, description_pattern)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS category_match_rules (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      pattern TEXT NOT NULL,
      category_id TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 100,
      is_active INTEGER NOT NULL DEFAULT 1,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (household_id) REFERENCES households(id),
      FOREIGN KEY (category_id) REFERENCES categories(id),
      UNIQUE (household_id, pattern)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS category_match_rule_suggestions (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      pattern TEXT NOT NULL,
      category_id TEXT NOT NULL,
      source_count INTEGER NOT NULL DEFAULT 1,
      sample_descriptions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'ignored')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (household_id) REFERENCES households(id),
      FOREIGN KEY (category_id) REFERENCES categories(id),
      UNIQUE (household_id, pattern, category_id)
    )
  `).run();

  // These counters enforce the optional Workers AI allowance without retaining
  // prompts, statement text, model output, or financial records.
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS ai_assist_daily_usage (
      household_id TEXT NOT NULL,
      usage_day TEXT NOT NULL,
      used_units INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (household_id, usage_day)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS ai_provider_status (
      provider TEXT PRIMARY KEY CHECK (provider = 'claude'),
      last_failure_category TEXT CHECK (last_failure_category IN ('credit_exhausted', 'spend_capped', 'auth', 'other')),
      last_failure_at TEXT,
      last_success_at TEXT,
      estimated_spend_micro_usd INTEGER NOT NULL DEFAULT 0,
      topped_up_at TEXT,
      topped_up_credit_micro_usd INTEGER,
      spend_month TEXT,
      month_spend_micro_usd INTEGER NOT NULL DEFAULT 0
    )
  `).run();

  // Auto-balance columns, added to a status table that predates them.
  const providerStatusColumns = await db.prepare("PRAGMA table_info(ai_provider_status)").all<{ name: string }>();
  if (!providerStatusColumns.results.some((column) => column.name === "spend_month")) {
    await db.prepare("ALTER TABLE ai_provider_status ADD COLUMN spend_month TEXT").run();
    await db.prepare("ALTER TABLE ai_provider_status ADD COLUMN month_spend_micro_usd INTEGER NOT NULL DEFAULT 0").run();
  }

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS category_match_rule_issue_ignores (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      issue_key TEXT NOT NULL,
      rule_ids_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (household_id) REFERENCES households(id),
      UNIQUE (household_id, issue_key)
    )
  `).run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS login_identities (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE,
      person_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (household_id) REFERENCES households(id),
      FOREIGN KEY (person_id) REFERENCES people(id),
      UNIQUE (household_id, provider, email)
    )
  `).run();

  const categoryColumns = await db
    .prepare("PRAGMA table_info(categories)")
    .all<{ name: string }>();

  const hasSlug = categoryColumns.results.some((column) => column.name === "slug");
  if (!hasSlug && categoryColumns.results.length > 0) {
    await db.prepare("ALTER TABLE categories ADD COLUMN slug TEXT").run();
  }

  const hasSortOrder = categoryColumns.results.some((column) => column.name === "sort_order");
  if (!hasSortOrder && categoryColumns.results.length > 0) {
    await db.prepare("ALTER TABLE categories ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0").run();
  }

  const hasIsSystem = categoryColumns.results.some((column) => column.name === "is_system");
  if (!hasIsSystem && categoryColumns.results.length > 0) {
    await db.prepare("ALTER TABLE categories ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0").run();
  }

  const hasReportingGroup = categoryColumns.results.some((column) => column.name === "reporting_group");
  if (!hasReportingGroup && categoryColumns.results.length > 0) {
    await db.prepare("ALTER TABLE categories ADD COLUMN reporting_group TEXT NOT NULL DEFAULT 'general'").run();
  }

  const hasIconKey = categoryColumns.results.some((column) => column.name === "icon_key");
  if (!hasIconKey && categoryColumns.results.length > 0) {
    await db.prepare("ALTER TABLE categories ADD COLUMN icon_key TEXT NOT NULL DEFAULT 'circle'").run();
  }

  const hasColorHex = categoryColumns.results.some((column) => column.name === "color_hex");
  if (!hasColorHex && categoryColumns.results.length > 0) {
    await db.prepare("ALTER TABLE categories ADD COLUMN color_hex TEXT NOT NULL DEFAULT '#6A7A73'").run();
  }

  const accountColumns = await db
    .prepare("PRAGMA table_info(accounts)")
    .all<{ name: string }>();

  const hasOpeningBalanceMinor = accountColumns.results.some((column) => column.name === "opening_balance_minor");
  if (!hasOpeningBalanceMinor && accountColumns.results.length > 0) {
    await db.prepare("ALTER TABLE accounts ADD COLUMN opening_balance_minor INTEGER NOT NULL DEFAULT 0").run();
  }

  const transactionColumns = await db
    .prepare("PRAGMA table_info(transactions)")
    .all<{ name: string }>();

  if (transactionColumns.results.some((column) => column.name === "external_reference")) {
    await db.prepare(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_household_external_reference
      ON transactions(household_id, external_reference)
      WHERE external_reference IS NOT NULL
    `).run();
  }

  await dropLegacyLedgerOwnershipStorage(db, transactionColumns.results);

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "bank_certification_status")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN bank_certification_status TEXT NOT NULL DEFAULT 'provisional'").run();
  }

  const hasLegacyOriginalTransactionDate = transactionColumns.results.some((column) => column.name === "original_transaction_date");
  const hasPostDate = transactionColumns.results.some((column) => column.name === "post_date");
  // Migration safety:
  // - legacy-only databases rename the old column in place, which preserves the
  //   stored values without a copy step
  // - mixed schemas copy any stranded legacy values into post_date
  // - brand new schemas just add post_date
  if (transactionColumns.results.length > 0 && !hasPostDate && hasLegacyOriginalTransactionDate) {
    await db.prepare("ALTER TABLE transactions RENAME COLUMN original_transaction_date TO post_date").run();
    shouldBackfillImportedPostDates = true;
  } else if (transactionColumns.results.length > 0 && !hasPostDate) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN post_date TEXT").run();
    shouldBackfillImportedPostDates = true;
  }

  if (shouldBackfillImportedPostDates && hasLegacyOriginalTransactionDate && hasPostDate) {
    await db.prepare(`
      UPDATE transactions
      SET post_date = COALESCE(post_date, original_transaction_date)
      WHERE original_transaction_date IS NOT NULL
    `).run();
  }

  if (shouldBackfillImportedPostDates) {
    await db.prepare(`
      UPDATE transactions
      SET post_date = transaction_date
      WHERE import_id IS NOT NULL
        AND post_date IS NULL
    `).run();
  }

  // Older OCBC 360 activity imports saved the bank value date only in notes.
  // Repair those rows so statement checkpoints use the cleared date lane.
  await repairLegacyOcbcValueDatePostDates(db);

  // A Wallet amount in another currency, kept beside the estimate in the
  // account's currency (foreign-currency.ts).
  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "original_amount_minor")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN original_amount_minor INTEGER").run();
  }
  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "original_currency")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN original_currency TEXT").run();
  }

  // The local clock time an Apple Pay or hand-made entry was made
  // (src/lib/entry-time.ts). Nullable and additive.
  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "transaction_time")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN transaction_time TEXT").run();
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_import_id")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_import_id TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_import_row_id")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_import_row_id TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_at")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_at TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_import_id")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_import_id TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_import_row_id")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_import_row_id TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_transaction_date")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_transaction_date TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_post_date")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_post_date TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_description")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_description TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_amount_minor")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_amount_minor INTEGER").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_entry_type")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_entry_type TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "statement_certified_previous_transfer_direction")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN statement_certified_previous_transfer_direction TEXT").run();
    shouldResetRolledBackStatementCertifications = true;
  }

  if (shouldResetRolledBackStatementCertifications) {
    await resetRolledBackStatementCertifications(db);
  }

  if (transactionColumns.results.length > 0 && !transactionColumns.results.some((column) => column.name === "transfer_review_dismissed_at")) {
    await db.prepare("ALTER TABLE transactions ADD COLUMN transfer_review_dismissed_at TEXT").run();
  }

  // A transfer's purpose (DOMAIN.md "Transfer Purpose"): nullable and
  // additive, read from the column list above, so no extra round trip.
  // Each column on its own, so a half-applied migration is finished.
  for (const statement of TRANSFER_PURPOSE_COLUMN_STATEMENTS) {
    const column = statement.split(" ADD COLUMN ")[1].split(" ")[0];
    if (transactionColumns.results.length > 0 && !transactionColumns.results.some((existing) => existing.name === column)) {
      await db.prepare(statement).run();
    }
  }

  const peopleColumns = await db
    .prepare("PRAGMA table_info(people)")
    .all<{ name: string }>();

  const hasPeopleUpdatedAt = peopleColumns.results.some((column) => column.name === "updated_at");
  if (!hasPeopleUpdatedAt && peopleColumns.results.length > 0) {
    await db.prepare("ALTER TABLE people ADD COLUMN updated_at TEXT").run();
  }

  const loginIdentityColumns = await db
    .prepare("PRAGMA table_info(login_identities)")
    .all<{ name: string }>();

  const hasLoginIdentityUpdatedAt = loginIdentityColumns.results.some((column) => column.name === "updated_at");
  if (!hasLoginIdentityUpdatedAt && loginIdentityColumns.results.length > 0) {
    await db.prepare("ALTER TABLE login_identities ADD COLUMN updated_at TEXT").run();
  }

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS account_balance_checkpoints (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        checkpoint_month TEXT NOT NULL,
        statement_start_date TEXT,
        statement_end_date TEXT,
        statement_balance_minor INTEGER NOT NULL,
        payment_due_date TEXT,
        minimum_payment_minor INTEGER,
        statement_notices_json TEXT,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
        UNIQUE (account_id, checkpoint_month)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS statement_reconciliation_certificates (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        import_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        checkpoint_month TEXT NOT NULL,
        statement_start_date TEXT,
        statement_end_date TEXT,
        statement_row_count INTEGER NOT NULL DEFAULT 0,
        imported_row_count INTEGER NOT NULL DEFAULT 0,
        certified_existing_row_count INTEGER NOT NULL DEFAULT 0,
        already_covered_row_count INTEGER NOT NULL DEFAULT 0,
        needs_review_row_count INTEGER NOT NULL DEFAULT 0,
        debit_total_minor INTEGER NOT NULL DEFAULT 0,
        credit_total_minor INTEGER NOT NULL DEFAULT 0,
        net_total_minor INTEGER NOT NULL DEFAULT 0,
        statement_balance_minor INTEGER NOT NULL,
        projected_ledger_balance_minor INTEGER NOT NULL,
        delta_minor INTEGER NOT NULL,
        exception_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('certified', 'exception')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE,
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
      )
    `)
    .run();

  // Statement fixes an import commit applied, for its rollback.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS import_statement_fixes (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        import_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        fix_kind TEXT NOT NULL CHECK (fix_kind IN ('move_to_statement_account', 'defer_to_next_statement')),
        from_account_id TEXT NOT NULL,
        to_account_id TEXT NOT NULL,
        previous_post_date TEXT,
        new_post_date TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
      )
    `)
    .run();

  // What an investment statement says an account was worth (never a bank
  // balance), and the transfer links an import made, for its rollback.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS investment_statement_values (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        value_month TEXT NOT NULL,
        as_of_date TEXT NOT NULL,
        total_assets_minor INTEGER NOT NULL,
        market_value_minor INTEGER NOT NULL,
        cash_minor INTEGER NOT NULL DEFAULT 0,
        income_minor INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'SGD',
        account_reference TEXT,
        import_id TEXT NOT NULL,
        previous_value_json TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
        FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE,
        UNIQUE (account_id, value_month)
      )
    `)
    .run();
  await db
    .prepare(`
      CREATE INDEX IF NOT EXISTS idx_investment_statement_values_account_date
      ON investment_statement_values (household_id, account_id, as_of_date)
    `)
    .run();
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS import_transfer_links (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        import_id TEXT NOT NULL,
        transfer_group_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        counterpart_transaction_id TEXT NOT NULL,
        previous_entry_type TEXT NOT NULL,
        previous_transfer_direction TEXT,
        previous_category_id TEXT,
        previous_offsets_category INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
      )
    `)
    .run();
  await db
    .prepare(`
      CREATE INDEX IF NOT EXISTS idx_import_transfer_links_import
      ON import_transfer_links (household_id, import_id)
    `)
    .run();

  // Entries an activity export removed because the bank no longer lists
  // them, for the export's rollback.
  await db
    .prepare(`
        CREATE TABLE IF NOT EXISTS import_no_longer_listed_entries (
          id TEXT PRIMARY KEY,
          household_id TEXT NOT NULL,
          import_id TEXT NOT NULL,
          transaction_id TEXT NOT NULL,
          -- The entry's import, kept apart so a rollback of that import can see a
          -- later export removed one of its entries.
          entry_import_id TEXT NOT NULL,
          entry_snapshot_json TEXT NOT NULL,
          -- 'removed': the entry was deleted; 'estimate_reopened': a foreign
          -- currency estimate went back to its own saved amount.
          kind TEXT NOT NULL DEFAULT 'removed' CHECK (kind IN ('removed', 'estimate_reopened')),
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (household_id) REFERENCES households(id),
          FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
        )
    `)
    .run();
  const noLongerListedColumns = await db.prepare("PRAGMA table_info(import_no_longer_listed_entries)").all<{ name: string }>();
  if (!noLongerListedColumns.results.some((column) => column.name === "kind")) {
    await db.prepare("ALTER TABLE import_no_longer_listed_entries ADD COLUMN kind TEXT NOT NULL DEFAULT 'removed' CHECK (kind IN ('removed', 'estimate_reopened'))").run();
  }

  // Apple Pay entries an activity export removed as wrong-card duplicates
  // (the same purchase is a bank row on another card), saved whole for the
  // export's rollback.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS import_wrong_card_duplicates (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        import_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        twin_kind TEXT NOT NULL CHECK (twin_kind IN ('ledger', 'this_file')),
        twin_id TEXT NOT NULL,
        -- The twin's own entry: twin_id itself for a ledger twin, the entry
        -- the file's row became for a this_file twin. NULL on removals
        -- saved before it was kept.
        twin_transaction_id TEXT,
        entry_snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
      )
    `)
    .run();
  const wrongCardColumns = await db.prepare("PRAGMA table_info(import_wrong_card_duplicates)").all<{ name: string }>();
  if (!wrongCardColumns.results.some((column) => column.name === "twin_transaction_id")) {
    await db.prepare("ALTER TABLE import_wrong_card_duplicates ADD COLUMN twin_transaction_id TEXT").run();
  }
  await db
    .prepare(`
      CREATE INDEX IF NOT EXISTS idx_import_wrong_card_duplicates_import
      ON import_wrong_card_duplicates (household_id, import_id)
    `)
    .run();

  // The person's own entries an import replaced with the bank's charge
  // (charged again at a different amount), saved whole for its rollback.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS import_charged_again_entries (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        import_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        row_id TEXT NOT NULL,
        entry_snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
      )
    `)
    .run();
  await db
    .prepare(`
      CREATE INDEX IF NOT EXISTS idx_import_charged_again_entries_import
      ON import_charged_again_entries (household_id, import_id)
    `)
    .run();

  // Corrections applied from a Settings statement comparison after the
  // statement was saved, for their undo. A removed entry keeps its row here.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS statement_corrections (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        correction_kind TEXT NOT NULL CHECK (correction_kind IN ('move_to_statement_account', 'remove_duplicate_entry')),
        account_id TEXT NOT NULL,
        checkpoint_month TEXT NOT NULL,
        from_account_id TEXT NOT NULL,
        to_account_id TEXT NOT NULL,
        covered_by_transaction_id TEXT,
        entry_snapshot_json TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        undone_at TEXT,
        FOREIGN KEY (household_id) REFERENCES households(id)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS statement_chain_breaks (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        missing_checkpoint_month TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
        UNIQUE (household_id, account_id, missing_checkpoint_month)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS reconciliation_exceptions (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        account_id TEXT,
        transaction_id TEXT,
        checkpoint_month TEXT,
        kind TEXT NOT NULL CHECK (
          kind IN ('missing_bank_row', 'extra_ledger_row', 'duplicate', 'direction_mismatch', 'wrong_account', 'timing_difference', 'manual_review', 'adjustment_needed')
        ),
        severity TEXT NOT NULL DEFAULT 'review' CHECK (severity IN ('info', 'review', 'blocking')),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
        title TEXT NOT NULL,
        note TEXT,
        resolution_note TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL,
        FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS shortcut_request_nonces (
        nonce TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `)
    .run();

  // Source links (DOMAIN.md "Source Link"): the entries and Splits reads
  // join it, so it exists before any page read; empty until the person lists
  // an address in Settings and an assistant sends a link.
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS source_links (
        household_id TEXT NOT NULL,
        entity_kind TEXT NOT NULL CHECK (entity_kind IN ('entry', 'split_expense', 'trip')),
        entity_id TEXT NOT NULL,
        label TEXT NOT NULL CHECK (length(label) <= 40),
        url TEXT NOT NULL CHECK (length(url) <= 300 AND substr(url, 1, 8) = 'https://'),
        intake_purchase_id TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (household_id, entity_kind, entity_id)
      )
    `)
    .run();

  const checkpointColumns = await db
    .prepare("PRAGMA table_info(account_balance_checkpoints)")
    .all<{ name: string }>();

  const hasStatementStartDate = checkpointColumns.results.some((column) => column.name === "statement_start_date");
  if (!hasStatementStartDate && checkpointColumns.results.length > 0) {
    await db.prepare("ALTER TABLE account_balance_checkpoints ADD COLUMN statement_start_date TEXT").run();
  }

  const hasStatementEndDate = checkpointColumns.results.some((column) => column.name === "statement_end_date");
  if (!hasStatementEndDate && checkpointColumns.results.length > 0) {
    await db.prepare("ALTER TABLE account_balance_checkpoints ADD COLUMN statement_end_date TEXT").run();
  }

  const hasPaymentDueDate = checkpointColumns.results.some((column) => column.name === "payment_due_date");
  if (!hasPaymentDueDate && checkpointColumns.results.length > 0) {
    await db.prepare("ALTER TABLE account_balance_checkpoints ADD COLUMN payment_due_date TEXT").run();
  }

  const hasMinimumPayment = checkpointColumns.results.some((column) => column.name === "minimum_payment_minor");
  if (!hasMinimumPayment && checkpointColumns.results.length > 0) {
    await db.prepare("ALTER TABLE account_balance_checkpoints ADD COLUMN minimum_payment_minor INTEGER").run();
  }

  const hasStatementNotices = checkpointColumns.results.some((column) => column.name === "statement_notices_json");
  if (!hasStatementNotices && checkpointColumns.results.length > 0) {
    await db.prepare("ALTER TABLE account_balance_checkpoints ADD COLUMN statement_notices_json TEXT").run();
  }

  const statementCertificateColumns = await db
    .prepare("PRAGMA table_info(statement_reconciliation_certificates)")
    .all<{ name: string }>();
  if (
    statementCertificateColumns.results.length > 0
    && !statementCertificateColumns.results.some((column) => column.name === "superseded_ledger_rows_json")
  ) {
    await db.prepare("ALTER TABLE statement_reconciliation_certificates ADD COLUMN superseded_ledger_rows_json TEXT").run();
  }

  if (
    statementCertificateColumns.results.length > 0
    && !statementCertificateColumns.results.some((column) => column.name === "certified_ledger_rows_json")
  ) {
    await db.prepare("ALTER TABLE statement_reconciliation_certificates ADD COLUMN certified_ledger_rows_json TEXT").run();
  }

  const importRowColumns = await db
    .prepare("PRAGMA table_info(import_rows)")
    .all<{ name: string }>();
  if (
    importRowColumns.results.length > 0
    && !importRowColumns.results.some((column) => column.name === "promoted_entry_snapshot_json")
  ) {
    await db.prepare("ALTER TABLE import_rows ADD COLUMN promoted_entry_snapshot_json TEXT").run();
  }

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS app_error_diagnostics (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        source TEXT NOT NULL,
        action TEXT NOT NULL,
        previous_action TEXT,
        method TEXT,
        route TEXT,
        status INTEGER,
        status_text TEXT,
        content_type TEXT,
        error_message TEXT NOT NULL,
        possible_reason TEXT,
        request_context_json TEXT,
        response_excerpt TEXT,
        response_body TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE INDEX IF NOT EXISTS idx_app_error_diagnostics_household_created
      ON app_error_diagnostics (household_id, created_at DESC)
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_groups (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        group_name TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'SGD',
        expense_source TEXT NOT NULL DEFAULT 'mixed' CHECK (expense_source IN ('cash', 'ledger', 'mixed')),
        icon_key TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id)
      )
    `)
    .run();

  const splitGroupColumns = await db.prepare("PRAGMA table_info(split_groups)").all<{ name: string }>();
  if (splitGroupColumns.results.length > 0 && !splitGroupColumns.results.some((column) => column.name === "currency")) {
    await db.prepare("ALTER TABLE split_groups ADD COLUMN currency TEXT NOT NULL DEFAULT 'SGD'").run();
  }
  if (splitGroupColumns.results.length > 0 && !splitGroupColumns.results.some((column) => column.name === "expense_source")) {
    await db.prepare("ALTER TABLE split_groups ADD COLUMN expense_source TEXT NOT NULL DEFAULT 'mixed'").run();
  }

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_batches (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        split_group_id TEXT,
        batch_name TEXT NOT NULL,
        opened_on TEXT NOT NULL,
        closed_on TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (split_group_id) REFERENCES split_groups(id)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_expenses (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        split_group_id TEXT,
        split_batch_id TEXT,
        payer_person_id TEXT NOT NULL,
        expense_date TEXT NOT NULL,
        description TEXT NOT NULL,
        category_id TEXT,
        total_amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'SGD',
        home_amount_minor INTEGER,
        fx_rate_basis_points INTEGER,
        payment_method TEXT NOT NULL DEFAULT 'cash',
        payment_status TEXT NOT NULL DEFAULT 'recorded',
        note TEXT,
        linked_transaction_id TEXT,
        refunds_split_expense_id TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (split_group_id) REFERENCES split_groups(id),
        FOREIGN KEY (split_batch_id) REFERENCES split_batches(id),
        FOREIGN KEY (payer_person_id) REFERENCES people(id),
        FOREIGN KEY (category_id) REFERENCES categories(id),
        FOREIGN KEY (linked_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_expense_shares (
        id TEXT PRIMARY KEY,
        split_expense_id TEXT NOT NULL,
        person_id TEXT NOT NULL,
        ratio_basis_points INTEGER NOT NULL CHECK (
          ratio_basis_points BETWEEN 0 AND 10000
        ),
        amount_minor INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (split_expense_id) REFERENCES split_expenses(id) ON DELETE CASCADE,
        FOREIGN KEY (person_id) REFERENCES people(id)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_settlements (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        split_group_id TEXT,
        split_batch_id TEXT,
        from_person_id TEXT NOT NULL,
        to_person_id TEXT NOT NULL,
        settlement_date TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'SGD',
        fx_rate_basis_points INTEGER,
        payment_method TEXT NOT NULL DEFAULT 'cash',
        payment_status TEXT NOT NULL DEFAULT 'recorded',
        note TEXT,
        linked_transaction_id TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (split_group_id) REFERENCES split_groups(id),
        FOREIGN KEY (split_batch_id) REFERENCES split_batches(id),
        FOREIGN KEY (from_person_id) REFERENCES people(id),
        FOREIGN KEY (to_person_id) REFERENCES people(id),
        FOREIGN KEY (linked_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_settlement_checkpoints (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL,
        from_person_id TEXT,
        to_person_id TEXT,
        amount_minor INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'SGD',
        settlement_date TEXT NOT NULL,
        settled_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('open', 'matched', 'partially_matched', 'internally_offset', 'reopened', 'voided')),
        matched_transaction_id TEXT,
        matched_amount_minor INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (household_id) REFERENCES households(id),
        FOREIGN KEY (from_person_id) REFERENCES people(id),
        FOREIGN KEY (to_person_id) REFERENCES people(id),
        FOREIGN KEY (matched_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_settlement_checkpoint_items (
        id TEXT PRIMARY KEY,
        checkpoint_id TEXT NOT NULL,
        record_kind TEXT NOT NULL CHECK (record_kind IN ('expense', 'settlement')),
        record_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (checkpoint_id) REFERENCES split_settlement_checkpoints(id) ON DELETE CASCADE,
        UNIQUE (checkpoint_id, record_kind, record_id)
      )
    `)
    .run();

  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS split_settlement_checkpoint_matches (
        id TEXT PRIMARY KEY,
        checkpoint_id TEXT NOT NULL,
        transaction_id TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        ledger_amount_minor INTEGER,
        fx_rate_basis_points INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (checkpoint_id) REFERENCES split_settlement_checkpoints(id) ON DELETE CASCADE,
        FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
        UNIQUE (checkpoint_id, transaction_id)
      )
    `)
    .run();

  await db.prepare(`
    CREATE TABLE IF NOT EXISTS split_activity_history (
      id TEXT PRIMARY KEY,
      household_id TEXT NOT NULL,
      record_kind TEXT NOT NULL CHECK (record_kind IN ('expense', 'settlement')),
      record_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'deleted', 'restored')),
      group_id TEXT,
      group_name TEXT,
      description TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'SGD',
      occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      detail TEXT,
      FOREIGN KEY (household_id) REFERENCES households(id)
    )
  `).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_split_activity_history_household_time ON split_activity_history (household_id, occurred_at DESC, id DESC)").run();

  const snapshotColumns = await db
    .prepare("PRAGMA table_info(monthly_snapshots)")
    .all<{ name: string }>();

  const hasEstimatedExpense = snapshotColumns.results.some((column) => column.name === "estimated_expense_minor");
  if (!hasEstimatedExpense && snapshotColumns.results.length > 0) {
    await db.prepare("ALTER TABLE monthly_snapshots ADD COLUMN estimated_expense_minor INTEGER NOT NULL DEFAULT 0").run();
  }

  const hasSavingsGoal = snapshotColumns.results.some((column) => column.name === "savings_goal_minor");
  if (!hasSavingsGoal && snapshotColumns.results.length > 0) {
    await db.prepare("ALTER TABLE monthly_snapshots ADD COLUMN savings_goal_minor INTEGER NOT NULL DEFAULT 0").run();
  }

  const splitExpenseColumns = await db.prepare("PRAGMA table_info(split_expenses)").all<{ name: string }>();
  if (splitExpenseColumns.results.length > 0 && !splitExpenseColumns.results.some((column) => column.name === "split_batch_id")) {
    await db.prepare("ALTER TABLE split_expenses ADD COLUMN split_batch_id TEXT").run();
  }
  for (const column of [
    ["currency", "TEXT NOT NULL DEFAULT 'SGD'"],
    ["home_amount_minor", "INTEGER"],
    ["fx_rate_basis_points", "INTEGER"],
    ["payment_method", "TEXT NOT NULL DEFAULT 'cash'"],
    ["payment_status", "TEXT NOT NULL DEFAULT 'recorded'"],
    // A refund on Splits names the purchase it credits (DOMAIN.md "Split Refund").
    ["refunds_split_expense_id", "TEXT"]
  ]) {
    if (splitExpenseColumns.results.length > 0 && !splitExpenseColumns.results.some((item) => item.name === column[0])) {
      await db.prepare(`ALTER TABLE split_expenses ADD COLUMN ${column[0]} ${column[1]}`).run();
    }
  }
  if (splitExpenseColumns.results.length > 0 && !splitExpenseColumns.results.some((item) => item.name === "deleted_at")) {
    await db.prepare("ALTER TABLE split_expenses ADD COLUMN deleted_at TEXT").run();
  }

  const splitSettlementColumns = await db.prepare("PRAGMA table_info(split_settlements)").all<{ name: string }>();
  if (splitSettlementColumns.results.length > 0 && !splitSettlementColumns.results.some((column) => column.name === "split_batch_id")) {
    await db.prepare("ALTER TABLE split_settlements ADD COLUMN split_batch_id TEXT").run();
  }
  for (const column of [
    ["currency", "TEXT NOT NULL DEFAULT 'SGD'"],
    ["fx_rate_basis_points", "INTEGER"],
    ["payment_method", "TEXT NOT NULL DEFAULT 'cash'"],
    ["payment_status", "TEXT NOT NULL DEFAULT 'recorded'"]
  ]) {
    if (splitSettlementColumns.results.length > 0 && !splitSettlementColumns.results.some((item) => item.name === column[0])) {
      await db.prepare(`ALTER TABLE split_settlements ADD COLUMN ${column[0]} ${column[1]}`).run();
    }
  }
  if (splitSettlementColumns.results.length > 0 && !splitSettlementColumns.results.some((item) => item.name === "deleted_at")) {
    await db.prepare("ALTER TABLE split_settlements ADD COLUMN deleted_at TEXT").run();
  }
  // Each column on its own, from the column list above (no extra round trip),
  // so a half-applied migration is finished.
  for (const statement of SPLIT_CORRECTION_COLUMN_STATEMENTS) {
    const column = statement.split(" ADD COLUMN ")[1].split(" ")[0];
    if (splitSettlementColumns.results.length > 0 && !splitSettlementColumns.results.some((existing) => existing.name === column)) {
      await db.prepare(statement).run();
    }
  }

  const splitSettlementCheckpointColumns = await db.prepare("PRAGMA table_info(split_settlement_checkpoints)").all<{ name: string }>();
  for (const column of [
    ["currency", "TEXT NOT NULL DEFAULT 'SGD'"],
    ["settled_at", "TEXT"]
  ]) {
    if (splitSettlementCheckpointColumns.results.length > 0 && !splitSettlementCheckpointColumns.results.some((item) => item.name === column[0])) {
      await db.prepare(`ALTER TABLE split_settlement_checkpoints ADD COLUMN ${column[0]} ${column[1]}`).run();
    }
  }

  const checkpointMatchColumns = await db.prepare("PRAGMA table_info(split_settlement_checkpoint_matches)").all<{ name: string }>();
  for (const column of [
    ["ledger_amount_minor", "INTEGER"],
    ["fx_rate_basis_points", "INTEGER"]
  ]) {
    if (checkpointMatchColumns.results.length > 0 && !checkpointMatchColumns.results.some((item) => item.name === column[0])) {
      await db.prepare(`ALTER TABLE split_settlement_checkpoint_matches ADD COLUMN ${column[0]} ${column[1]}`).run();
    }
  }

  await ensureHotReadIndexes(db);
  await ensureActiveSplitLinkIndexes(db);
  await backfillSplitBatches(db);
}

// One active split record per ledger row (see schema.sql). The unique index
// is what makes add to splits, match and restore safe when two of them race:
// the later batch fails as a whole instead of linking the entry twice. A
// database that already holds a duplicate cannot take the index, so it is
// skipped with a warning rather than failing every request; the checks
// before each write still refuse a new duplicate there, only the race stays
// open until the duplicate is removed.
const ACTIVE_SPLIT_LINK_INDEXES = [
  { table: "split_expenses", index: "idx_split_expenses_active_linked_transaction" },
  { table: "split_settlements", index: "idx_split_settlements_active_linked_transaction" }
] as const;

const CREATE_IF_MISSING_PATTERN = /^\s*CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+("?)([A-Za-z0-9_]+)\2/i;
const DROP_IF_EXISTS_PATTERN = /^\s*DROP\s+(TABLE|INDEX)\s+IF\s+EXISTS\s+("?)([A-Za-z0-9_]+)\2\s*$/i;
const TABLE_INFO_PATTERN = /^\s*PRAGMA\s+table_info\(\s*([A-Za-z0-9_]+)\s*\)\s*$/i;
// A statement that can change a table's columns: its cached columns are
// dropped and the next PRAGMA table_info for it is read for real.
const TABLE_CHANGE_PATTERN = /^\s*(?:ALTER\s+TABLE|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+("?)([A-Za-z0-9_]+)\1/i;

// The tables whose columns the initialization checks (PRAGMA table_info
// below). Their columns are read up front in one statement; a table not in
// this list is still checked with its own PRAGMA.
const COLUMN_CHECKED_TABLES = [
  "ai_provider_status", "categories", "accounts", "transactions", "people", "login_identities",
  "import_no_longer_listed_entries", "import_wrong_card_duplicates", "account_balance_checkpoints", "statement_reconciliation_certificates",
  "import_rows", "split_groups", "monthly_snapshots", "split_expenses", "split_settlements",
  "split_settlement_checkpoints", "split_settlement_checkpoint_matches"
] as const;

// The schema objects present when the initialization began, per wrapped
// binding (ensureActiveSplitLinkIndexes reads it).
const startingObjectsByDatabase = new WeakMap<D1Database, Set<string>>();

// Wraps db so the cold-start checks of an up-to-date database cost two reads
// sent together instead of a sequential D1 round trip each (~24 steps):
// - "CREATE TABLE/INDEX IF NOT EXISTS x" for an object that was already in
//   the database resolves without a round trip (one missing then is still
//   created for real);
// - "DROP TABLE/INDEX IF EXISTS x" for an object that was not there does too;
// - "PRAGMA table_info(x)" for a table read up front answers from that read,
//   until a statement that can change x's columns goes through.
// Everything else passes straight through.
async function skipExistingSchemaObjects(db: D1Database): Promise<D1Database> {
  // A failure here propagates: initialization is retried on the next request.
  const [result, columns] = await Promise.all([
    db
      .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
      .all<{ type: string; name: string }>(),
    // D1 allows pragma_table_info joined to a list of names (not to
    // sqlite_master, and not a long UNION of them).
    db
      .prepare(`
        SELECT tables.value AS table_name, columns.cid, columns.name, columns.type, columns."notnull", columns.dflt_value, columns.pk
        FROM json_each(?) AS tables
        JOIN pragma_table_info(tables.value) AS columns
        ORDER BY table_name, columns.cid
      `)
      .bind(JSON.stringify(COLUMN_CHECKED_TABLES))
      .all<{ table_name: string; cid: number; name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>()
  ]);
  const existing = new Set(
    (result?.results ?? []).map((row) => `${row.type}:${String(row.name).toLowerCase()}`)
  );
  const columnsByTable = new Map<string, Array<Record<string, unknown>>>(COLUMN_CHECKED_TABLES.map((table) => [table, []]));
  for (const { table_name: table, ...column } of columns?.results ?? []) {
    columnsByTable.get(table)?.push(column);
  }

  const alreadyApplied = (sql: string) => {
    const match = CREATE_IF_MISSING_PATTERN.exec(sql);
    return Boolean(match) && existing.has(`${match![1].toLowerCase()}:${match![3].toLowerCase()}`);
  };
  const nothingToDrop = (sql: string) => {
    const match = DROP_IF_EXISTS_PATTERN.exec(sql);
    return Boolean(match) && !existing.has(`${match![1].toLowerCase()}:${match![3].toLowerCase()}`);
  };
  const resolved = (results: unknown[]) => {
    const statement = {
      bind: () => statement,
      run: async () => ({ success: true, results, meta: {} }),
      all: async () => ({ success: true, results, meta: {} }),
      first: async () => results[0] ?? null
    } as unknown as D1PreparedStatement;
    return statement;
  };
  const noop = resolved([]);
  const answered = new WeakSet<D1PreparedStatement>([noop]);

  const proxy = new Proxy(db, {
    get(target, property) {
      if (property === "prepare") {
        return (sql: string) => {
          if (alreadyApplied(sql) || nothingToDrop(sql)) {
            return noop;
          }
          const tableInfo = TABLE_INFO_PATTERN.exec(sql);
          const cached = tableInfo ? columnsByTable.get(tableInfo[1].toLowerCase()) : undefined;
          if (cached) {
            const statement = resolved(cached.map((column) => ({ ...column })));
            answered.add(statement);
            return statement;
          }
          const change = TABLE_CHANGE_PATTERN.exec(sql);
          if (change) {
            columnsByTable.delete(change[2].toLowerCase());
          }
          return target.prepare(sql);
        };
      }
      if (property === "batch") {
        // Answered statements are not real D1 statements; leave them out.
        return async (statements: D1PreparedStatement[]) => {
          const real = statements.filter((statement) => !answered.has(statement));
          return real.length ? target.batch(real) : [];
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
  startingObjectsByDatabase.set(proxy, existing);
  return proxy;
}

async function ensureActiveSplitLinkIndexes(db: D1Database) {
  for (const { table, index } of ACTIVE_SPLIT_LINK_INDEXES) {
    // An index present when the initialization began is still there.
    if (startingObjectsByDatabase.get(db)?.has(`index:${index.toLowerCase()}`)) continue;
    const existing = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
      .bind(index)
      .first<{ name: string }>();
    if (existing) continue;
    const duplicate = await db
      .prepare(`
        SELECT linked_transaction_id
        FROM ${table}
        WHERE linked_transaction_id IS NOT NULL AND deleted_at IS NULL
        GROUP BY linked_transaction_id
        HAVING COUNT(*) > 1
        LIMIT 1
      `)
      .first<{ linked_transaction_id: string }>();
    if (duplicate) {
      console.warn(`Skipped ${index}: ledger row ${duplicate.linked_transaction_id} has more than one active ${table} record.`);
      continue;
    }
    await db
      .prepare(`
        CREATE UNIQUE INDEX IF NOT EXISTS ${index}
        ON ${table} (linked_transaction_id)
        WHERE linked_transaction_id IS NOT NULL AND deleted_at IS NULL
      `)
      .run();
  }
}

async function dropLegacyLedgerOwnershipStorage(
  db: D1Database,
  transactionColumns: Array<{ name: string }>
) {
  const hasTransactionsTable = transactionColumns.length > 0;
  const hasLegacyOwnershipColumn = transactionColumns.some((column) => column.name === "ownership_type");

  if (hasTransactionsTable && hasLegacyOwnershipColumn) {
    await db.prepare(`
      UPDATE transactions
      SET owner_person_id = (
        SELECT owner_person_id
        FROM accounts
        WHERE accounts.id = transactions.account_id
      )
      WHERE household_id = ?
        AND owner_person_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM accounts
          WHERE accounts.id = transactions.account_id
            AND accounts.owner_person_id IS NOT NULL
        )
    `).bind(DEFAULT_HOUSEHOLD_ID).run();

    await db.prepare(`
      UPDATE transactions
      SET ownership_type = 'direct',
        owner_person_id = (
          SELECT owner_person_id
          FROM accounts
          WHERE accounts.id = transactions.account_id
        )
      WHERE household_id = ?
        AND ownership_type = 'shared'
        AND EXISTS (
          SELECT 1
          FROM accounts
          WHERE accounts.id = transactions.account_id
            AND accounts.owner_person_id IS NOT NULL
        )
    `).bind(DEFAULT_HOUSEHOLD_ID).run();

    const unresolvedShared = await db
      .prepare("SELECT COUNT(*) AS count FROM transactions WHERE household_id = ? AND ownership_type = 'shared'")
      .bind(DEFAULT_HOUSEHOLD_ID)
      .first<{ count: number }>();

    if (Number(unresolvedShared?.count ?? 0) > 0) {
      throw new Error("Legacy shared ledger rows still exist without an account owner. Repair or delete those rows before deploying the storage removal migration.");
    }
  }

  await db.prepare("DROP INDEX IF EXISTS idx_transaction_splits_transaction").run();
  await db.prepare("DROP TABLE IF EXISTS transaction_splits").run();

  if (hasTransactionsTable && hasLegacyOwnershipColumn) {
    await db.prepare("ALTER TABLE transactions DROP COLUMN ownership_type").run();
  }
}

async function ensureHotReadIndexes(db: D1Database) {
  const indexStatements = [
    "CREATE INDEX IF NOT EXISTS idx_imports_household_imported_at ON imports (household_id, imported_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_import_rows_import ON import_rows (import_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_household_date ON transactions (household_id, transaction_date)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_account_date ON transactions (account_id, transaction_date)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_import ON transactions (import_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_statement_certified_import ON transactions (statement_certified_import_id)",
    "CREATE INDEX IF NOT EXISTS idx_statement_reconciliation_certificates_import ON statement_reconciliation_certificates (import_id)",
    "CREATE INDEX IF NOT EXISTS idx_statement_reconciliation_certificates_account_period ON statement_reconciliation_certificates (account_id, statement_start_date, statement_end_date)",
    "CREATE INDEX IF NOT EXISTS idx_reconciliation_exceptions_household_status ON reconciliation_exceptions (household_id, status, updated_at DESC)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_transfer_group ON transactions (transfer_group_id)",
    // The account folds (loadAccounts): ledger order without a sort, and the
    // transfer rows alone (schema.sql; docs/audits/speed-pass-2026-10.md).
    "CREATE INDEX IF NOT EXISTS idx_transactions_household_account_cleared ON transactions (household_id, account_id, COALESCE(post_date, transaction_date), entry_type, transfer_direction, amount_minor, import_id, transaction_date, post_date, transfer_group_id)",
    "CREATE INDEX IF NOT EXISTS idx_transactions_household_transfer_group ON transactions (household_id, transfer_group_id) WHERE transfer_group_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_monthly_snapshots_household_month ON monthly_snapshots (household_id, year, month, person_scope)",
    "CREATE INDEX IF NOT EXISTS idx_monthly_snapshots_household_scope_month ON monthly_snapshots (household_id, person_scope, year, month)",
    "CREATE INDEX IF NOT EXISTS idx_monthly_plan_rows_household_month ON monthly_plan_rows (household_id, year, month, section_key)",
    "CREATE INDEX IF NOT EXISTS idx_split_expenses_household_date ON split_expenses (household_id, expense_date)",
    "CREATE INDEX IF NOT EXISTS idx_split_settlements_household_date ON split_settlements (household_id, settlement_date)",
    "CREATE INDEX IF NOT EXISTS idx_category_match_rules_household_active ON category_match_rules (household_id, is_active, priority)",
    "CREATE INDEX IF NOT EXISTS idx_category_match_rule_issue_ignores_household ON category_match_rule_issue_ignores (household_id, issue_key)"
  ];

  await db.batch(indexStatements.map((statement) => db.prepare(statement)));
}

async function resetRolledBackStatementCertifications(db: D1Database) {
  await db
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
        AND statement_certified_import_id IN (
          SELECT id
          FROM imports
          WHERE household_id = ?
            AND status = 'rolled_back'
        )
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID)
    .run();
}

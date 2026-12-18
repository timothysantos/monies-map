PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_currency TEXT NOT NULL DEFAULT 'SGD',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'partner')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE TABLE IF NOT EXISTS institutions (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  country_code TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  owner_person_id TEXT,
  account_name TEXT NOT NULL,
  account_kind TEXT NOT NULL CHECK (
    account_kind IN ('bank', 'credit_card', 'loan', 'cash', 'investment')
  ),
  currency TEXT NOT NULL DEFAULT 'SGD',
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  last4 TEXT,
  is_joint INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (institution_id) REFERENCES institutions(id),
  FOREIGN KEY (owner_person_id) REFERENCES people(id)
);

CREATE TABLE IF NOT EXISTS account_balance_checkpoints (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  checkpoint_month TEXT NOT NULL,
  statement_start_date TEXT,
  statement_end_date TEXT,
  statement_balance_minor INTEGER NOT NULL,
  -- What the statement asked for: pay by this date, at least this much.
  payment_due_date TEXT,
  minimum_payment_minor INTEGER,
  -- The bank's notices on the statement (past due, penalty interest), JSON.
  statement_notices_json TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
  UNIQUE (account_id, checkpoint_month)
);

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
  superseded_ledger_rows_json TEXT,
  certified_ledger_rows_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

-- Statement fixes the user approved and an import commit applied, so a
-- rollback can undo them (DOMAIN.md, Statement Fix).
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
);

-- What an investment statement says an account was worth at its period end
-- (DOMAIN.md, Investment Statement Value). Not a bank balance: it is never
-- reconciled against ledger activity and never feeds the certify logic, so it
-- lives apart from account_balance_checkpoints. One row per account and
-- month; a revised statement replaces it and keeps the replaced values in
-- previous_value_json for the import's rollback.
-- Migration (additive, safe to run again): CREATE TABLE/INDEX IF NOT EXISTS only.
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
);

CREATE INDEX IF NOT EXISTS idx_investment_statement_values_account_date
  ON investment_statement_values (household_id, account_id, as_of_date);

-- The transfer links an import commit made between a statement row and an
-- entry already in the ledger (an iFAST contribution and the bank's GIRO
-- row), with the bank entry's earlier classification so a rollback puts it
-- back as it was.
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
);

CREATE INDEX IF NOT EXISTS idx_import_transfer_links_import
  ON import_transfer_links (household_id, import_id);

-- Entries an activity export removed because the bank no longer lists them
-- (a pending hold it released), for the export's rollback.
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
);

-- Apple Pay entries an activity export removed because the same purchase
-- is a bank row on another card (wrong-card Apple Pay duplicates), saved
-- whole for the export's rollback.
CREATE TABLE IF NOT EXISTS import_wrong_card_duplicates (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  -- The other card's bank row: a ledger entry, or a row of this same import
  -- (then its preview row id).
  twin_kind TEXT NOT NULL CHECK (twin_kind IN ('ledger', 'this_file')),
  twin_id TEXT NOT NULL,
  -- The twin's own entry: twin_id itself for a ledger twin, the entry the
  -- file's row became for a this_file twin. NULL on removals saved before it
  -- was kept (added in place by ensureDemoSchema on older databases).
  twin_transaction_id TEXT,
  entry_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_import_wrong_card_duplicates_import
  ON import_wrong_card_duplicates (household_id, import_id);

-- The person's own entries an import replaced with the bank's charge (the
-- shop charged again at a different amount, DOMAIN.md "Charged Again"),
-- saved whole with their split links for the import's rollback.
CREATE TABLE IF NOT EXISTS import_charged_again_entries (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  import_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  -- The preview row of this import that is the bank's charge.
  row_id TEXT NOT NULL,
  entry_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_import_charged_again_entries_import
  ON import_charged_again_entries (household_id, import_id);

-- Corrections applied from a Settings statement comparison after the
-- statement was saved, for their undo. A removed entry keeps its row here.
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
);

-- The last exchange rate per currency pair, for Wallet amounts in another
-- currency when the rate sources are unreachable (foreign-currency.ts).
CREATE TABLE IF NOT EXISTS fx_rates (
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  quote_per_base REAL NOT NULL,
  rate_date TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (base_currency, quote_currency)
);

CREATE TABLE IF NOT EXISTS statement_chain_breaks (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  missing_checkpoint_month TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
  UNIQUE (household_id, account_id, missing_checkpoint_month)
);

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
);

CREATE TABLE IF NOT EXISTS shortcut_request_nonces (
  nonce TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  parent_category_id TEXT,
  reporting_group TEXT NOT NULL,
  icon_key TEXT NOT NULL DEFAULT 'circle',
  color_hex TEXT NOT NULL DEFAULT '#6A7A73',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (parent_category_id) REFERENCES categories(id),
  UNIQUE (household_id, slug)
);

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
);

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
);

CREATE TABLE IF NOT EXISTS ai_assist_daily_usage (
  household_id TEXT NOT NULL,
  usage_day TEXT NOT NULL,
  used_units INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, usage_day)
);

-- One aggregate row about the optional Claude provider (DOMAIN.md
-- "AI Provider Status"): last failure category and time, last success time,
-- estimated spend since the last top-up mark, and that mark. Never prompts,
-- images, responses or error text.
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
);

CREATE TABLE IF NOT EXISTS category_match_rule_issue_ignores (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  issue_key TEXT NOT NULL,
  rule_ids_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  UNIQUE (household_id, issue_key)
);

CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('csv', 'pdf', 'manual')),
  source_label TEXT NOT NULL,
  parser_key TEXT,
  imported_by_person_id TEXT,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  raw_sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (
    status IN ('draft', 'completed', 'rolled_back')
  ),
  note TEXT,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (imported_by_person_id) REFERENCES people(id)
);

CREATE TABLE IF NOT EXISTS import_rows (
  id TEXT PRIMARY KEY,
  import_id TEXT NOT NULL,
  row_index INTEGER NOT NULL,
  assigned_account_id TEXT,
  raw_row_json TEXT NOT NULL,
  normalized_hash TEXT,
  status TEXT NOT NULL DEFAULT 'imported' CHECK (
    status IN ('preview', 'imported', 'skipped', 'error')
  ),
  error_message TEXT,
  -- The bank facts of the manual entry this row promoted, as they were
  -- before the promotion, so a rollback can restore the manual entry.
  promoted_entry_snapshot_json TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_account_id) REFERENCES accounts(id)
);

CREATE TABLE IF NOT EXISTS transfer_groups (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  note TEXT,
  matched_confidence REAL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  import_id TEXT,
  import_row_id TEXT,
  account_id TEXT NOT NULL,
  transfer_group_id TEXT,
  transaction_date TEXT NOT NULL,
  posted_date TEXT,
  description TEXT NOT NULL,
  original_description TEXT,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'SGD',
  entry_type TEXT NOT NULL CHECK (entry_type IN ('expense', 'income', 'transfer')),
  transfer_direction TEXT CHECK (transfer_direction IN ('in', 'out')),
  merchant TEXT,
  category_id TEXT,
  owner_person_id TEXT,
  -- Legacy: no longer read. Whether money in lowers its category's spending
  -- is decided by the category (src/domain/category-offset.ts).
  offsets_category INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  external_reference TEXT,
  -- A Wallet amount in another currency, kept when the entry is saved in
  -- the account's currency at an estimated rate (foreign-currency.ts).
  original_amount_minor INTEGER,
  original_currency TEXT,
  -- The household's local clock time ("HH:MM", Asia/Singapore) an Apple Pay
  -- or hand-made entry was made on its own day. NULL for bank rows and
  -- backdated entries. A label only (src/lib/entry-time.ts); no matching,
  -- totals or dedupe read it.
  transaction_time TEXT,
  bank_certification_status TEXT NOT NULL DEFAULT 'provisional' CHECK (
    bank_certification_status IN ('provisional', 'statement_certified')
  ),
  statement_certified_import_id TEXT,
  statement_certified_import_row_id TEXT,
  statement_certified_at TEXT,
  statement_certified_previous_import_id TEXT,
  statement_certified_previous_import_row_id TEXT,
  statement_certified_previous_transaction_date TEXT,
  statement_certified_previous_post_date TEXT,
  statement_certified_previous_description TEXT,
  statement_certified_previous_amount_minor INTEGER,
  statement_certified_previous_entry_type TEXT,
  statement_certified_previous_transfer_direction TEXT,
  transfer_review_dismissed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- A transfer out to another person of the household can carry what it
  -- pays for (DOMAIN.md "Transfer Purpose"): the category, the person the
  -- money went to, and 'person' or 'remembered'. NULL for every other row.
  transfer_purpose_category_id TEXT,
  transfer_purpose_person_id TEXT,
  transfer_purpose_source TEXT,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (import_id) REFERENCES imports(id),
  FOREIGN KEY (import_row_id) REFERENCES import_rows(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (transfer_group_id) REFERENCES transfer_groups(id),
  FOREIGN KEY (category_id) REFERENCES categories(id),
  FOREIGN KEY (owner_person_id) REFERENCES people(id),
  FOREIGN KEY (statement_certified_import_id) REFERENCES imports(id),
  FOREIGN KEY (statement_certified_import_row_id) REFERENCES import_rows(id),
  FOREIGN KEY (statement_certified_previous_import_id) REFERENCES imports(id),
  FOREIGN KEY (statement_certified_previous_import_row_id) REFERENCES import_rows(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_household_external_reference
  ON transactions(household_id, external_reference)
  WHERE external_reference IS NOT NULL;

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
);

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
);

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
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'bank', 'other')),
  payment_status TEXT NOT NULL DEFAULT 'recorded' CHECK (payment_status IN ('recorded', 'awaiting_statement', 'certified')),
  deleted_at TEXT,
  note TEXT,
  linked_transaction_id TEXT,
  -- A refund on Splits (DOMAIN.md "Split Refund"): the purchase it credits.
  -- Its total and shares are negative, copied from that purchase's shares.
  refunds_split_expense_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (split_group_id) REFERENCES split_groups(id),
  FOREIGN KEY (split_batch_id) REFERENCES split_batches(id),
  FOREIGN KEY (payer_person_id) REFERENCES people(id),
  FOREIGN KEY (category_id) REFERENCES categories(id),
  FOREIGN KEY (linked_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
);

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
);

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
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'bank', 'other')),
  payment_status TEXT NOT NULL DEFAULT 'recorded' CHECK (payment_status IN ('recorded', 'awaiting_statement', 'certified')),
  deleted_at TEXT,
  note TEXT,
  linked_transaction_id TEXT,
  -- A settled-period correction (DOMAIN.md "Split Correction"): a payment
  -- record that is not a payment. correction_source_id is the split expense
  -- whose settled effect it corrects, correction_reason its plain-words label.
  -- Both NULL for an ordinary settle-up. Added with ALTER TABLE on a database
  -- that predates them (app-repository-schema.ts), no foreign key.
  correction_source_id TEXT,
  correction_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (split_group_id) REFERENCES split_groups(id),
  FOREIGN KEY (split_batch_id) REFERENCES split_batches(id),
  FOREIGN KEY (from_person_id) REFERENCES people(id),
  FOREIGN KEY (to_person_id) REFERENCES people(id),
  FOREIGN KEY (linked_transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
);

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
);

CREATE TABLE IF NOT EXISTS split_settlement_checkpoint_items (
  id TEXT PRIMARY KEY,
  checkpoint_id TEXT NOT NULL,
  record_kind TEXT NOT NULL CHECK (record_kind IN ('expense', 'settlement')),
  record_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (checkpoint_id) REFERENCES split_settlement_checkpoints(id) ON DELETE CASCADE,
  UNIQUE (checkpoint_id, record_kind, record_id)
);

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
);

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
);

CREATE INDEX IF NOT EXISTS idx_split_activity_history_household_time
  ON split_activity_history (household_id, occurred_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS monthly_notes (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  scope TEXT NOT NULL DEFAULT 'month' CHECK (scope IN ('summary', 'month')),
  note TEXT NOT NULL,
  created_by_person_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (created_by_person_id) REFERENCES people(id)
);

CREATE TABLE IF NOT EXISTS monthly_budgets (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  person_id TEXT,
  category_id TEXT,
  planned_amount_minor INTEGER NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (person_id) REFERENCES people(id),
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE IF NOT EXISTS monthly_plan_rows (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  person_id TEXT,
  ownership_type TEXT NOT NULL DEFAULT 'direct' CHECK (
    ownership_type IN ('direct', 'shared')
  ),
  section_key TEXT NOT NULL CHECK (
    section_key IN ('income', 'planned_items', 'budget_buckets')
  ),
  category_id TEXT,
  label TEXT NOT NULL,
  plan_date TEXT,
  account_id TEXT,
  planned_amount_minor INTEGER NOT NULL DEFAULT 0,
  actual_amount_minor INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (person_id) REFERENCES people(id),
  FOREIGN KEY (category_id) REFERENCES categories(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id)
);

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
);

CREATE TABLE IF NOT EXISTS monthly_plan_entry_links (
  id TEXT PRIMARY KEY,
  monthly_plan_row_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (monthly_plan_row_id) REFERENCES monthly_plan_rows(id) ON DELETE CASCADE,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
  UNIQUE (monthly_plan_row_id, transaction_id)
);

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
);

-- What a month can spend (DOMAIN.md "Month Spend Plan", owner decision
-- 2026-12-18): the funding basis a person chose for a calendar month and its
-- amount, per view ('household' or a person id). Migration (additive, safe to
-- run again); every reader takes a missing table as "no funding chosen" and
-- falls back to the month's planned income rows.
CREATE TABLE IF NOT EXISTS month_plan_funding (
  household_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  view_id TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('salaries', 'usual', 'last_month', 'typed')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  -- The scope the amount was worked out in (additive; older rows have none).
  scope TEXT CHECK (scope IS NULL OR scope IN ('direct', 'shared', 'direct_plus_shared')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, year, month, view_id),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE TABLE IF NOT EXISTS monthly_snapshots (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  person_scope TEXT NOT NULL,
  total_income_minor INTEGER NOT NULL DEFAULT 0,
  estimated_expense_minor INTEGER NOT NULL DEFAULT 0,
  total_expense_minor INTEGER NOT NULL DEFAULT 0,
  savings_goal_minor INTEGER NOT NULL DEFAULT 0,
  total_net_minor INTEGER NOT NULL DEFAULT 0,
  total_shared_minor INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (household_id, year, month, person_scope),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

-- Months whose monthly_snapshots are stale because a committed write's
-- follow-up refresh has not finished. Written in the same batch as the write
-- (each write sets a new refresh_token), cleared in the same batch as a
-- refresh that read that token, repaired on the next Summary or Month read.
CREATE TABLE IF NOT EXISTS monthly_snapshot_refreshes (
  household_id TEXT NOT NULL,
  month_key TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, month_key),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE TABLE IF NOT EXISTS demo_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Ask habits (DOMAIN.md "Ask Habit"): structured facts learned from what
-- the household confirms (shop -> category, shop -> usual split, nickname ->
-- person). Never message text. Additive: code that reads it tolerates the
-- table missing (the feature is simply off), so this ships before the code.
CREATE TABLE IF NOT EXISTS ask_habits (
  household_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('category', 'split', 'alias')),
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  times_confirmed INTEGER NOT NULL DEFAULT 0,
  times_overridden INTEGER NOT NULL DEFAULT 0,
  last_used TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, kind, key),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

-- Payee rules (DOMAIN.md "Payee Rule"; on screen "Who you pay"): what the
-- person said payments from one account with the same bank words are, so a
-- later import files them the same way. `match_key` is the bank words with
-- numbers removed (payee-rules.ts), `bank_words` the line the person saw.
-- Additive: every reader tolerates the table missing (the feature is simply
-- off), so this ships before the code.
CREATE TABLE IF NOT EXISTS payee_rules (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  match_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  bank_words TEXT NOT NULL,
  answer TEXT NOT NULL CHECK (answer IN ('spending', 'investing', 'own_account')),
  category_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (household_id, account_id, match_key),
  FOREIGN KEY (household_id) REFERENCES households(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

-- Trips and events (DOMAIN.md "Trip or Event"): a named set of entries such
-- as "Seoul trip" or "Mum's 70th", across categories, people and months.
-- Not the same as a split group (who owes whom). Dates and currency only
-- help suggest entries; only entries put on it count. Additive: every
-- reader tolerates the tables missing (the feature is simply off), so this
-- ships before the code.
CREATE TABLE IF NOT EXISTS trip_events (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  icon_key TEXT NOT NULL DEFAULT 'star',
  start_date TEXT,
  end_date TEXT,
  currency TEXT,
  split_group_id TEXT,
  put_away_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id)
);

-- One row per entry: an entry is on at most one trip or event (the primary
-- key keeps it so). Deleting an entry or rolling back its import takes the
-- link with it.
CREATE TABLE IF NOT EXISTS trip_event_entries (
  transaction_id TEXT PRIMARY KEY,
  trip_event_id TEXT NOT NULL,
  household_id TEXT NOT NULL,
  added_by TEXT NOT NULL DEFAULT 'person' CHECK (added_by IN ('person', 'ask', 'ask_auto', 'suggestion')),
  added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
  FOREIGN KEY (trip_event_id) REFERENCES trip_events(id) ON DELETE CASCADE,
  FOREIGN KEY (household_id) REFERENCES households(id)
);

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
);

CREATE INDEX IF NOT EXISTS idx_imports_household_imported_at
  ON imports (household_id, imported_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_household_date
  ON transactions (household_id, transaction_date);

CREATE INDEX IF NOT EXISTS idx_transactions_account_date
  ON transactions (account_id, transaction_date);

CREATE INDEX IF NOT EXISTS idx_transactions_import
  ON transactions (import_id);

CREATE INDEX IF NOT EXISTS idx_transactions_statement_certified_import
  ON transactions (statement_certified_import_id);

CREATE INDEX IF NOT EXISTS idx_statement_reconciliation_certificates_import
  ON statement_reconciliation_certificates (import_id);

CREATE INDEX IF NOT EXISTS idx_statement_reconciliation_certificates_account_period
  ON statement_reconciliation_certificates (account_id, statement_start_date, statement_end_date);

CREATE INDEX IF NOT EXISTS idx_reconciliation_exceptions_household_status
  ON reconciliation_exceptions (household_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_app_error_diagnostics_household_created
  ON app_error_diagnostics (household_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_transfer_group
  ON transactions (transfer_group_id);

CREATE INDEX IF NOT EXISTS idx_import_rows_import
  ON import_rows (import_id);

-- The account folds (loadAccounts) count transfer groups from only the few
-- transfer rows. Their other index, idx_transactions_household_account_cleared,
-- names transactions.post_date, which ensureDemoSchema adds, so it is
-- created there (ensureHotReadIndexes), not here.
CREATE INDEX IF NOT EXISTS idx_transactions_household_transfer_group
  ON transactions (household_id, transfer_group_id)
  WHERE transfer_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_monthly_snapshots_household_month
  ON monthly_snapshots (household_id, year, month, person_scope);

CREATE INDEX IF NOT EXISTS idx_monthly_plan_rows_household_month
  ON monthly_plan_rows (household_id, year, month, section_key);

CREATE INDEX IF NOT EXISTS idx_monthly_notes_household_month
  ON monthly_notes (household_id, year, month, scope);

CREATE INDEX IF NOT EXISTS idx_split_expenses_household_date
  ON split_expenses (household_id, expense_date);

CREATE INDEX IF NOT EXISTS idx_split_settlements_household_date
  ON split_settlements (household_id, settlement_date);

-- One active split record per ledger row. An archived (deleted) record keeps
-- its link so a restore can bring it back, but it does not hold the row, so
-- only records with deleted_at IS NULL count. Two racing writes (add to
-- splits, match, restore) therefore cannot both link the same entry.
CREATE UNIQUE INDEX IF NOT EXISTS idx_split_expenses_active_linked_transaction
  ON split_expenses (linked_transaction_id)
  WHERE linked_transaction_id IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_split_settlements_active_linked_transaction
  ON split_settlements (linked_transaction_id)
  WHERE linked_transaction_id IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_category_match_rules_household_active
  ON category_match_rules (household_id, is_active, priority);

CREATE INDEX IF NOT EXISTS idx_category_match_rule_issue_ignores_household
  ON category_match_rule_issue_ignores (household_id, issue_key);

CREATE INDEX IF NOT EXISTS idx_ask_habits_household_kind
  ON ask_habits (household_id, kind, last_used DESC);

CREATE INDEX IF NOT EXISTS idx_trip_events_household
  ON trip_events (household_id, put_away_at, start_date);

CREATE INDEX IF NOT EXISTS idx_trip_event_entries_trip
  ON trip_event_entries (trip_event_id, household_id);

-- Subscriptions and bills' choices (DOMAIN.md "Repeating Charge"): keep a
-- charge on the list, take it off ("Not a subscription or bill") or rename
-- it, for the whole household. series_key is the payee key and its period
-- ("NETFLIX COM|monthly"). Additive; a reader treats a missing table as no
-- choices.
CREATE TABLE IF NOT EXISTS repeating_charge_choices (
  household_id TEXT NOT NULL,
  series_key TEXT NOT NULL,
  choice TEXT CHECK (choice IN ('kept', 'not_repeating')),
  display_name TEXT CHECK (display_name IS NULL OR length(display_name) <= 40),
  updated_by_person_id TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, series_key)
);

-- Said by hand on an entry (DOMAIN.md "Repeating Charge", "said by hand"):
-- this payee's charges repeat every month, 3 months, 6 months or year,
-- until ends_month when given. amount_minor 0 is every charge of the payee;
-- a number is a payee charged several times a month, for its charges of
-- about that amount. For the whole household. Additive; a reader treats a
-- missing table as no marks.
CREATE TABLE IF NOT EXISTS repeating_charge_marks (
  household_id TEXT NOT NULL,
  payee_key TEXT NOT NULL CHECK (length(payee_key) BETWEEN 1 AND 120),
  amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  period TEXT NOT NULL CHECK (period IN ('monthly', 'quarterly', 'half_yearly', 'yearly')),
  ends_month TEXT CHECK (ends_month IS NULL OR length(ends_month) = 7),
  entry_id TEXT,
  updated_by_person_id TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, payee_key, amount_minor)
);

-- Card reward rules (DOMAIN.md "Card reward rule"): what each credit card
-- pays back, in miles or cashback, as one JSON object per card (the unit,
-- the usual rate, bonus rules with their caps and resets, the categories
-- that earn nothing and a cashback card's monthly minimum; checked by
-- readCardRewardRules in src/domain/card-rewards.ts). Copied from the
-- presets (card-reward-presets.ts) the first time a card is read, then
-- editable in Settings > Cards and rewards. Additive; a reader treats a
-- missing table as the presets.
CREATE TABLE IF NOT EXISTS card_reward_rules (
  household_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  preset_key TEXT,
  rules_json TEXT NOT NULL CHECK (length(rules_json) <= 8000),
  updated_by_person_id TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, account_id)
);

-- Waiting files (DOMAIN.md "Waiting File"): statement and activity files
-- sent from a phone or Mac share sheet, kept unread until Imports opens them
-- for the normal review. One row per file; the bytes are split across
-- waiting_file_chunks. A file's rows are deleted for good when its import
-- commits, when it is removed, or 30 days after it arrived
-- (src/domain/waiting-files-config.ts). arrived_via is plain text
-- ('shortcut' today) so another way in needs no migration. Additive: every
-- reader tolerates the tables missing (the feature is simply off).
CREATE TABLE IF NOT EXISTS waiting_files (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  file_name TEXT NOT NULL CHECK (length(file_name) <= 200),
  file_kind TEXT NOT NULL CHECK (file_kind IN ('pdf', 'csv', 'tsv', 'xls')),
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  chunk_count INTEGER NOT NULL,
  arrived_via TEXT NOT NULL,
  sender_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting',
  received_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE (household_id, sha256),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE TABLE IF NOT EXISTS waiting_file_chunks (
  file_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY (file_id, chunk_index),
  FOREIGN KEY (file_id) REFERENCES waiting_files(id) ON DELETE CASCADE
);

-- Files received per household per day, for the daily limit. Never holds
-- a name or a byte.
CREATE TABLE IF NOT EXISTS waiting_file_daily_counts (
  household_id TEXT NOT NULL,
  day TEXT NOT NULL,
  received_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (household_id, day)
);

-- Waiting taps (DOMAIN.md "Waiting Tap"): an Apple Pay Shortcut run that
-- arrived with the merchant and card but no amount (an overseas terminal
-- that asks which currency to pay in). It is not an entry: entries refuse
-- an amount of 0. The row waits until a second Shortcut run with the amount
-- completes it (in the same batch as the entry), the person types the amount
-- (Shortcut or Entries), says it was not a payment, or an import clears it.
-- Rows stay after they are resolved so the Shortcut can ask for a tap's
-- status and so second_run_* records whether the second tap ever ran.
-- request_id is the Shortcut's own id for the tap (idempotent). Additive:
-- every reader tolerates the table missing (the Shortcut then keeps the
-- older needsAmount answer).
CREATE TABLE IF NOT EXISTS waiting_taps (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  -- The person's card for other currencies when the tap's own card is not
  -- it: an amount typed in another currency goes there, and its bank row can
  -- clear the tap.
  other_currency_account_id TEXT NOT NULL DEFAULT '',
  merchant TEXT NOT NULL DEFAULT '' CHECK (length(merchant) <= 500),
  wallet_name TEXT NOT NULL DEFAULT '' CHECK (length(wallet_name) <= 200),
  tap_date TEXT NOT NULL,
  received_at TEXT NOT NULL,
  client_version TEXT NOT NULL DEFAULT '' CHECK (length(client_version) <= 80),
  status TEXT NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'completed', 'not_a_payment', 'bank_row', 'statement_no_match', 'expired')),
  completed_by TEXT CHECK (completed_by IS NULL OR completed_by IN ('second_tap', 'shortcut_answer', 'app', 'bank_alert')),
  entry_id TEXT,
  -- The import whose bank row or statement cleared it: rolling that import
  -- back puts the tap back to waiting.
  cleared_by_import_id TEXT,
  resolved_at TEXT,
  second_run_at TEXT,
  second_run_seconds INTEGER,
  second_run_had_amount INTEGER,
  UNIQUE (household_id, request_id),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

CREATE INDEX IF NOT EXISTS idx_waiting_taps_household_status
  ON waiting_taps (household_id, status, received_at);

-- Purchases from another app (DOMAIN.md "Assistant Key", "Assistant
-- Intake"; docs/audits/assistant-intake.md). An outside assistant the person
-- runs reads receipt photos and sends the purchases to POST
-- /api/intake/purchases with that person's key. Only a SHA-256 of the key is
-- kept (it is shown once, when made); key_hint is its last 4 characters so
-- Settings can tell keys apart. Additive and created on first use as well
-- (src/domain/app-repository-assistant-intake.ts), so no page read depends on
-- them.
CREATE TABLE IF NOT EXISTS assistant_keys (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) <= 40),
  key_hash TEXT NOT NULL UNIQUE,
  key_hint TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_assistant_keys_household_person
  ON assistant_keys (household_id, person_id, revoked_at);

-- One row per purchase an assistant sent and the app kept an answer for:
-- what was done (outcome), the entry, split or tap it touched, the answer
-- given (so the same client id again returns it and changes nothing), and
-- what Undo reverses. A refused purchase has no row, so a corrected one can
-- be sent again with the same id. Never a photo, never a card number.
CREATE TABLE IF NOT EXISTS assistant_intake_purchases (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  client_id TEXT NOT NULL CHECK (length(client_id) <= 80),
  content_hash TEXT NOT NULL,
  purchase_date TEXT NOT NULL,
  merchant TEXT NOT NULL CHECK (length(merchant) <= 120),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'created', 'updated', 'unchanged', 'completed_tap', 'split_only', 'nothing_to_record', 'needs_look'
  )),
  entry_id TEXT,
  split_expense_id TEXT,
  trip_event_id TEXT,
  result_json TEXT NOT NULL,
  undo_json TEXT NOT NULL DEFAULT '{}',
    written_json TEXT NOT NULL DEFAULT '{}',
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  undone_at TEXT,
  UNIQUE (household_id, person_id, client_id)
);

CREATE INDEX IF NOT EXISTS idx_assistant_intake_purchases_key_time
  ON assistant_intake_purchases (key_id, received_at);

CREATE INDEX IF NOT EXISTS idx_assistant_intake_purchases_trip
  ON assistant_intake_purchases (household_id, trip_event_id, outcome);

-- Source links (DOMAIN.md "Source Link"): where an entry, a Splits expense or
-- a trip came from (the page or app the receipt was read in), sent with the
-- purchase by an assistant. A pointer only: Monies Map never follows,
-- fetches or previews it, and keeps it only when its origin is on the
-- household's list in Settings. Written in the purchase's own batch and
-- removed by its Undo; keyed by what it points from, so certification (which
-- keeps the entry's id) never drops it.
CREATE TABLE IF NOT EXISTS source_links (
  household_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('entry', 'split_expense', 'trip')),
  entity_id TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(label) <= 40),
  url TEXT NOT NULL CHECK (length(url) <= 300 AND substr(url, 1, 8) = 'https://'),
  intake_purchase_id TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, entity_kind, entity_id)
);

-- Trips a sender links by its own stable id (DOMAIN.md "Sender Trip"): the
-- sending app names a trip by sender_trip_id, never by its name, so a rename
-- can never make a second trip. written_name is the name Monies Map last set
-- from the sender, so a rename in Monies Map is kept. group_made: the Splits
-- group was made for this trip (it follows the trip's renames while it still
-- carries the sender's name). Additive; every reader tolerates it missing.
CREATE TABLE IF NOT EXISTS intake_trip_links (
  household_id TEXT NOT NULL,
  sender_trip_id TEXT NOT NULL CHECK (length(sender_trip_id) <= 80),
  trip_event_id TEXT NOT NULL,
  split_group_id TEXT,
  group_made INTEGER NOT NULL DEFAULT 0,
  written_name TEXT NOT NULL,
  key_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, sender_trip_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_intake_trip_links_trip
  ON intake_trip_links (household_id, trip_event_id);

-- Friction fix 3: "Not in any bank file" (DOMAIN.md "Not In Any Bank File").
-- "Move to {account}" in Check my books merges an entry a statement did not
-- list into the bank's own row of the same purchase on another account; this
-- keeps the removed entry whole and what moved, for its Undo. Additive; the
-- command creates it on first use (app-repository-unlisted-entry-move.ts).
CREATE TABLE IF NOT EXISTS unlisted_entry_moves (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  bank_entry_id TEXT NOT NULL,
  entry_snapshot_json TEXT NOT NULL,
  bank_before_json TEXT NOT NULL,
  carried_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  undone_at TEXT
);

-- Remembered accounts for import files (DOMAIN.md "Remembered Account";
-- friction fix 1): which account a kind of bank file went to when one was
-- last saved. memory_key is the parser and the account identity the file
-- carries ("ocbc_360_activity_csv|last4:0001", "uob_credit_card_pdf|name:uob
-- lady s card"), never a full number and never a file name. Written in the
-- import commit's own batch; additive, every reader tolerates it missing,
-- and reads join accounts so an archived or deleted account is never offered.
CREATE TABLE IF NOT EXISTS import_account_memory (
  household_id TEXT NOT NULL,
  memory_key TEXT NOT NULL CHECK (length(memory_key) <= 140),
  account_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, memory_key),
  FOREIGN KEY (household_id) REFERENCES households(id)
);

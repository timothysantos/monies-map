# Domain Glossary

This file is the canonical vocabulary for Monies Map.

Its purpose is to prevent synonym debt. When adding features, schemas, DTOs,
copy, or docs:

- reuse the canonical terms in this file
- only use aliases when referring to an existing table, field, DTO, or route
- prefer extending an existing entity before inventing a near-duplicate concept
- update this file in the same change if the domain model meaningfully evolves
- consult [`design.md`](/Users/tim/22m/ai-projects/monies_map/design.md) when a
  change depends on client implementation boundaries such as the deep module
  service

## Naming Rules

- Use `household` for the top-level container for all data.
- Use `person` for a household member inside the finance model.
- Use `account` for a tracked bank, card, cash, loan, or investment container.
- Use `ledger entry` as the canonical term for a normalized money movement row.
  In UI and DTOs this is usually shortened to `entry`. In storage it currently
  lives in `transactions`.
- Use `import batch` for one import operation and `import row` for one raw row
  inside that batch.
- Use `entry reconciliation` for the app task of deciding whether multiple
  source observations belong to one existing ledger entry or should create a
  new one. In accounting terms, this is the transaction-matching part of `bank
  reconciliation`.
- Use `transfer` for money moved between tracked accounts. Do not model it as
  fake income or fake expense.
- Use `split workspace` for the separate shared-expense settle-up layer.
- Use `month plan row` for a planned line item in the monthly planning model.
- Use `savings target` for the explicit monthly amount the user intends to save.
  It is a first-class monthly planning field, not something inferred from a
  row label and not something that must match a ledger entry.
- Use `month snapshot` for a generated monthly rollup, never for editable plan
  input.
- Use `statement checkpoint` as the product term for an account balance anchor.
  The storage table is `account_balance_checkpoints`.
- Use `bank certification status` for the trust state of a ledger entry's
  bank-facing facts across manual capture, working imports, and final statement
  proof.
- Use `split currency` for the designated currency of a split group and the
  original currency of its expenses and settlements. Preserve the original
  amount; home-currency estimates are evidence only.
- Use `expense source` for the optional purchase-recording guard on a split
  group: `Cash only`, `Bank/card`, or `Mixed`. It applies to purchases, not to
  repayments, because a card-funded expense may later be repaid in cash.
- Use `payment evidence` for the method and trust state of a split payment.
  Cash may remain unlinked, while a card expense may await statement
  certification.
- Use `FX evidence` for an explicit rate used to compare different currencies.
  Never net currencies without it. For the same reason the Splits category
  donut charts each split currency on its own ("Split currency in charts" under
  Split Expense Share), never summing yen and dollars.
- Use `group settlement` for payment that closes only one split group's
  current batch. Use `simplified settlement checkpoint` for the optional
  netting of open groups in one currency; these are separate workflows.
- Use `paid confirmation` for a household's statement that a simplified
  settlement happened outside the ledger. It is not `bank match`: paid
  confirmation may hide an obligation from the active workspace, while a bank
  match still requires a distinct transfer entry as evidence.
- Use `split activity history` for the household-scoped, chronological record of
  reversible split changes. Deleted split records are archived rather than
  destroyed so users can restore the original record and relationships.
- Use `skew candidate` for a read-only flag on unlinked entries that are most
  likely money moving inside the household (a split settlement or a move
  between one person's own accounts) yet still counted as spending or income.
  It is never a link itself; linking stays an explicit existing action.

### Names people read (owner decision, 2026-10-15)

The canonical and storage terms in this file stay as written (`money job`,
`planned_items`, `budget_buckets`, route and test ids). What a person reads on
screen uses these plain names instead, and the retired ones never return in a
visible string (`src/domain/retired-names.ts`, linted in
`tests/retired-names.test.mjs`, the Money insights copy lint, the Plan Studio
copy lint and `tests/guide-content.test.mjs`):

| Canonical or storage term | What people read |
| --- | --- |
| `money job` (list and line) | Where your money goes; "3 of 4 things on track" |
| remaining budget, positive / negative | Not planned yet / Planned more than you earn |
| `planned_items` section, `planned item` | Bills and dated payments; a bill or dated payment |
| `budget_buckets` section, `budget bucket` | Monthly budget |
| Summary "wallets" row group | Accounts |
| investment statement figure | "$X on <date>, as the statement says" |

## Core Entities

### Household

The top-level finance container. A household owns people, institutions,
accounts, categories, imports, ledger entries, split workspace records, month
plans, notes, and snapshots.

Storage:
- `households`

Relationships:
- has many `people`
- has many `institutions`
- has many `accounts`
- has many `categories`
- has many `imports`
- has many `ledger entries`
- has many `split groups`, `split batches`, `split expenses`, and `split settlements`
- has many `monthly notes`, `month plan rows`, `month snapshots`, and reconciliation records

### Person

A household member who can own accounts, own direct entries, participate in
shared splits, pay split expenses, send or receive settlements, author notes,
and import data.

Storage:
- `people`

Relationships:
- belongs to one `household`
- can own many `accounts`
- can own many direct `ledger entries`
- can participate in many `entry splits`
- can pay many `split expenses`
- can participate in many `split expense shares`
- can send or receive many `split settlements`
- can own many `month plan rows`

### Institution

A financial institution such as UOB, Citi, or OCBC. Institutions are metadata
used to group accounts and drive import parsing context.

Storage:
- `institutions`

Relationships:
- belongs to one `household`
- has many `accounts`

### Account

A tracked financial container such as a bank account, credit card, cash wallet,
loan, or investment account.

Storage:
- `accounts`

Relationships:
- belongs to one `household`
- belongs to one `institution`
- may belong to one `person` as owner
- has many `ledger entries`
- has many `statement checkpoints`
- has many statement reconciliation records
- may be referenced by many `month plan rows` and `month plan match hints`

Important distinctions:
- A card account may remember its card's last four digits (`accounts.last4`).
  The first statement commit that maps a statement section to the account
  stores them (never overwriting, never giving two accounts the same digits),
  and later statements match a section whose printed name matches no account
  by those digits. Rolling the statement back keeps them: they identify the
  card, they are not a ledger fact. An investment account (kind `investment`)
  remembers the digits of its provider account number the same way, and its
  statements save an `investment statement value`, never a statement
  checkpoint.

### Savings Target

An explicit monthly planning field representing how much the user intends to
save in that month.

Canonical term:
- `savings target`

Important distinctions:
- A savings target is an intent, not a ledger fact.
- A savings target does not need to match a ledger entry.
- A savings target is not the same thing as a planned savings transfer or
  planned investment movement.
- A savings target should not be inferred from a free-text row label such as
  `Savings`.
- `Realized savings` is the outcome measure calculated from actual ledger
  activity.

Recommended relationship:
- `savings target` is a first-class month-level planning input
- `realized savings` is a derived month-level outcome
- `savings variance` is `realized savings - savings target`
- the `savings bar` (Summary and Month lead) draws actual income as 100%,
  with spent, invested and kept as its parts. Money filed under the
  `Investments` category is invested and money filed under `Savings` is
  kept: both were moved, not spent, so they come out of the spend. Money
  moved into an investment account is invested too (see "Money job"). The
  lead's Spent figure and its Saved figure use the same split (see "Money
  job"); the stored realized savings still counts them as spend.
  When more went out than came in, spending past the income is shown as
  money that "came out of savings".

Optional related concept:
- a `planned savings allocation` may exist as one or more `month plan rows`
  when the user wants to track a specific savings movement, but that is not the
  same domain concept as the top-level `savings target`

### Money Job

What one line of a month plan is for, and whether it was done
(`src/domain/money-jobs.ts`, `src/domain/money-job-plan.ts`,
`src/client/money-jobs-model.js`). Each plan line has one of four jobs:

- spend within the budget: every planned row except the savings target
  rows and the Investments rows, against spending (expense entries outside
  the `Investments` and `Savings` categories);
- save the `savings target` (rows labelled `Savings`), against what was kept:
  income minus that spending minus what was invested, so money moved under
  `Savings` counts as saved;
- invest the investment goal (planned rows in the `Investments` category,
  not labelled `Savings`), against what was invested: expense entries in
  `Investments`, plus transfers into investment accounts, less transfers out
  of them back to cash accounts;
- planned income, against actual income.

Canonical term:
- `money job`

Important distinctions:
- A money job is retrospective: done, or short or over by an amount, from
  recorded entries and the household's own plan. While the month is still
  going it says "so far"; it never forecasts.
- A job exists only when its plan line is more than zero.
- Invested (owner decision d34, `src/domain/investment-moves.ts`) is money
  filed under the `Investments` category (by name, as category offsets
  are), plus transfers into an account of kind `investment`, less transfers
  out of one back to a cash account (a withdrawal). The investment
  account's own entry decides, so a linked pair counts once:
  - a transfer in on an investment account is `moved into investments`,
    and a transfer out on one is `taken out of investments`;
  - a pair between two investment accounts moves nothing;
  - a transfer in whose linked other side is an expense filed under
    `Investments` is already counted as that expense (a GIRO filed under
    Investments and linked to the investment account counts once);
  - the cash side of a pair, and transfers between cash accounts, stay
    neutral; an expense or income on an investment account (a fee, a
    dividend) is spending or income as before.
  An entry's other side is known only when the pair is linked and both are
  in the loaded range; an unlinked transfer out of a bank account says
  nothing about where the money went, so it stays neutral.
- Invested never goes below zero. A period that took more out of
  investments than it put in shows invested as zero and the difference as
  its own line, "Took out of investments $x" (the savings bar's legend, the
  invested answer on Ask). That money is not income and not kept: kept is
  still income minus spending minus invested.
- The Month and Summary page DTOs carry the period's two totals as
  `investmentMoves` (`{ intoMinor, outOfMinor }`, left out when both are
  zero) for the view's own entries; the client nets them in
  `splitMoneyUse`. The Summary range nets its months' totals.
- The Summary and Month lead are one split of the period's money
  (`splitMoneyUse`): the lead's "Spent" is the spend job's spending, its
  plan ("of $x plan", "% of plan", "under / over plan") is the spend job's
  plan, and its Saved figure is the save job's kept. So the lead never says
  "under plan" beside a spend job that is over.
- The stored `realized savings` (`income - spend`, the snapshot and month
  rollup field, and Plan vs actual's per-month detail) is unchanged and
  still counts money filed under `Savings` and `Investments` as spend.
- The Summary page's `Planned investments` metric card carries the range's
  investment goal; the Month page derives it from its plan rows. The only
  other fields are `investmentMoves` (above) and, on the Summary page,
  `investmentMovesByMonth` (the same totals per month, only for the months
  where something moved), so "Earned vs spent" splits each month
  the way its Month lead does.

### Day Range

A run of days, both ends included, said as words ("last week", "this
weekend", "since monday", "between 3 and 10 nov") or picked as **From**
and **To** on Entries. Weeks start on Monday: "last week" is the Monday to
Sunday before this week; "this week" is this Monday to today; "this
weekend" is this week's Saturday and Sunday once it has started, else the
one just gone. A day with no year is the latest one not after today.

Canonical term:
- `day range` (UI: **From**, **To**; the answer says "Last week: 9 to 15
  Nov")

Code:
- `src/domain/ask-day-range.ts` (`readDayRange`, `findDayRangeIn`,
  `formatDayRange`; pure, shared by the turn route and the rules reader)
- `entry_day_from`, `entry_day_to` in `src/client/entry-filter-params.js`;
  `AskTurnFilter.dayFrom`/`dayTo`; `search.days` in the turn schema
- `dayRangeSpentMinor` in `src/domain/money-figures.ts`

Rules:
- A day range replaces the month: the month is the last day's, and the
  months back to the first day's are read (at most 24).
- The model only reports the words; the server works out the dates. Words
  that cannot be read are asked back, never guessed.
- Its Spent total in Ask equals the Entries Spent total for the same days
  to the cent.

### Money Figure

A figure a card shows, named by the rule that produces it, so the entries
behind it can be listed and add up to it exactly
(`src/domain/money-figures.ts`; design.md "Openable figures"). The Entries
filter `entry_figure` names one, and Entries then leads with its total.

The money jobs' figures (through `splitMoneyUse`, as the leads, the
savings bar, Simple and "Earned vs spent" show them):
- `spending`: expenses less paybacks, without money filed under
  `Investments` or `Savings` (the lead's "Spent");
- `invested`: the `Investments` category plus transfers into investment
  accounts, less transfers out of them, never below zero;
- `kept`: income less spending less invested (the lead's "Saved");
- `earned`: income (paybacks lower spending instead);
- `from_savings`: spending past what came in;
- `took_out`: more taken out of investments than put in;
- `spent`: every expense less paybacks at the view's amounts (the Month
  "Actual spend", Plan vs actual, a category's spending, a plan row's
  actual).

The Entries page's own figures (as entry-totals counts them, whole amounts
with a person's share beside):
- `expenses`: every expense less paybacks (the Entries "Spent" lead);
- `transfers`: transfers out;
- `outflow`: spent plus transfers out;
- `difference`: income less spent (the stored `realized savings`).

Canonical term:
- `money figure`

Important distinctions:
- A row belongs to a figure when it adds to it or takes from it, so leaving
  the other rows out never changes the figure; the total is worked out from
  the rows by the card's own calculation.
- A figure has a period: one month, or a Summary range, which Entries then
  lists in full (`entry_from`, `entry_to`; at most 24 months).
- A Month budget line's actual never goes below zero; when its refunds are
  more than its spending, its entries add up to less than the zero it
  shows. Daily spend is an average, not a figure with rows of its own.

### Statement Checkpoint

An explicit balance anchor for an account and statement month, optionally with
statement-period dates. This is the trusted reference point used to reconcile
ledger activity against a statement balance.

Canonical term:
- `statement checkpoint`

Aliases:
- storage table `account_balance_checkpoints`
- DTO `AccountCheckpointDto`

Relationships:
- belongs to one `household`
- belongs to one `account`

Important distinctions:
- A card statement prints its closing (statement) date but not the day the
  cycle opened. The statement period opens the day after the same date a
  month earlier (clamped to that month's length), or on the earliest printed
  row if that is older. It does not start on the first printed row, so a
  provisional entry between the cycle start and the first row is inside the
  period.
- One checkpoint per account and month, even when two imports saved the same
  statement (uploaded again and saved anyway). Rolling back one of them
  keeps the checkpoint while another completed import still has a
  certificate for that account and month; the last rollback removes it.
- A card statement checkpoint may keep what the statement asked for: its
  `payment due date` (`payment_due_date`) and `minimum payment`
  (`minimum_payment_minor`). OCBC prints "IMMEDIATE" for an account already
  past due; the due date is then the statement date. A Settings save that
  does not send them leaves them as they were.
- A person corrects a term the import read wrongly in Settings › Accounts ›
  Reconcile › Edit checkpoint (shown for a card, or any checkpoint that
  already has either value). A minimum of 0 is a value (the statement asks
  for nothing by the due date); a cleared field is no value. Each save is
  one batch with its `checkpoint_saved` audit event, and its Undo
  (`checkpoint_restored`) puts back the whole checkpoint as the save found
  it, or takes away one the save made (`src/domain/checkpoint-edit.ts`),
  only while the row still holds exactly what that save wrote (its fields
  and its millisecond `updated_at` marker). After an import of that month,
  another save, or an Undo already run, Undo is refused and changes nothing.
- A statement's `notices` (OCBC's "past due" reminder and its "penalty
  interest rate") are saved with it (`statement_notices_json`), keeping only
  the notices the app knows how to say (`src/domain/statement-notices.ts`).
  The check-in reads the latest statement's notices while it closed within
  62 days; a later statement without the notice ends it.

### Investment Statement Value

What an investment provider's statement says an investment account was worth at
the end of its period (`src/lib/statement-import/ifast.ts`, `stashaway.ts`,
`src/domain/import-investment-values.ts`). Two sources today: the iFAST "Wrap"
monthly statement PDF (its Total Assets, market value plus cash solutions, on
the statement's last day) and the StashAway "Statement of Account" PDF (its
closing balance in the SGD reporting currency on the period's last day).

Storage:
- `investment_statement_values` (one row per account and month; a revised
  statement replaces it and keeps the replaced values in `previous_value_json`
  for the import's rollback)
- DTO `StatementInvestmentValueDto` on the statement's checkpoint draft,
  `ImportPreviewInvestmentValueDto` in the import preview, and
  `SummaryAccountPillDto.investmentValue` on Summary

Canonical term:
- `investment statement value`; in the UI "worth" ("Worth $x on 30 Sep, from
  its statement"). Never "balance", "checkpoint" or "cash".

Important distinctions:
- It is not a `statement checkpoint`. A checkpoint is a bank balance the ledger
  must reconcile to; a market value includes gains and losses, so it is never
  compared with ledger activity, never certified, never part of the statement
  chain and never touches `account_balance_checkpoints`. It lives in its own
  table so no balance reader can mistake it for one.
- It is a reading of the statement, not a forecast, not spendable cash and not
  the money put in: the account's ledger balance is still what was moved into
  it, and the value is shown beside it with its date. Hidden money shows
  neither the figure nor the sentence.
- The statement's rows are only its plan-level cash movements ("INVESTMENT
  TRANSACTION": a contribution paid by eGIRO, RSP or cash, or a redemption
  back to the bank). Switches between funds, unit-level buys and reinvested
  dividends move no cash across the bank, so they are never rows. The income
  summary is kept on the value (`income_minor`) and is never a row.
- A contribution lands on the investment account as a transfer in (a
  redemption as a transfer out), certified by the statement. When the bank's
  own row for it is already in the ledger, the import links the two as one
  `transfer group` in the same batch (`src/domain/import-investment-statement.ts`
  and `import-transfer-links.ts`), using the one transfer-candidate ranking
  with the statement's account number as the strong signal: the bank row names
  the number ("IBG GIRO COLL P0000194 IFAST FINANCIAL PL-"), and a bank row
  naming a different number is never offered. Without the number only a lone
  same-amount row within ten days is offered; two plausible rows are never
  guessed between. The bank row becomes a transfer and its earlier
  classification is kept (`import_transfer_links`) so a rollback restores it.
  An investment account's own transfer in is what Invested counts, so the
  pair counts once.
- The statement's last four digits of its account number are kept on the
  account (`accounts.last4`, never overwriting) so the next statement finds the
  account even when it was renamed. A statement for an account the app does not
  know is created through the same account dialog as a bank statement's (kind
  Investment, no opening balance).
- Only Singapore dollar statements are imported; another currency is refused
  with its currency named.
- StashAway: the value is the account summary's closing balance (the portfolios'
  USD funds, cash and dividends are already inside it, converted at the
  statement's own closing rate, which is not stored). Its summary row also
  gives opening, cashflow (deposits less withdrawals), total returns and fees;
  they ride on the parsed value for the preview and are not saved. Fees and
  returns are inside the portfolio, so they are never rows. A deposit or
  withdrawal is a transfer in or out on the investment account (the dated rows
  of the TRANSACTIONS page when they add up to the cashflow, otherwise one
  entry for the net amount dated the period's last day, and the import says
  so). Every real statement so far has a cashflow of $0.00, so a month is
  normally only a value. The reference code ("00 XYZ00X") is the account
  number: its last four characters (letters allowed) are kept in
  `accounts.last4` for the next statement, and the bank row that paid in
  names it or is the lone same-amount row within ten days. When a statement
  opens more than a cent away from the saved value of the month before, the
  preview says a statement may be missing and does not block.

### Bank Charge

A card statement row the bank charges itself: a late charge, interest, an
annual (membership) fee, a currency conversion or DCC fee, or another bank
fee (over limit, cash advance). Its `reversal` is the credit the bank posts
when it waives one ("CR LATE CHARGE", "AUTOLATEFEEREVERSAL",
"ANNUALMEMBERFEEREV", "INTEREST REVERSAL").

Canonical term:
- `bank charge`, `bank charge reversal`

Aliases:
- `classifyBankCharge`, `findUnreversedBankCharges` (`src/domain/bank-charges.ts`)

Important distinctions:
- Recognised by the description's leading words with spaces and punctuation
  removed, never by a word inside a shop's name ("AMAZE*FEES", "Cabcharge").
- Statement parsers file a bank charge and its reversal under `Fees`.
  Money in that is not a reversal ("INTEREST CREDIT" on savings) stays
  income. A reversal kept in Fees is money in under a spending category, so
  it lowers Fees (`category offset`) and a waived charge nets to nothing.
- An `unreversed bank charge` is one no reversal of the same kind and amount
  on the same account, dated on or after it, has cancelled. Each reversal
  cancels one charge. Currency fees are the price of foreign purchases, so
  they are never listed as unreversed.
- `fees this year` (`src/domain/bank-fees-year.ts`, the Summary DTO's
  `bankFeesYear`, the Money insights line `feesThisYear`): the bank charges
  and bank account charges (`account charge`) of the view from 1 January
  to the range's last month, by kind, where each refund (money in under a
  spending category, usually Fees) cancels one charge of the same kind and
  amount on the same account dated on or before it; a paired charge leaves
  the total and is named in the "charged and then refunded" sentence.
  Foreign currency fees are counted and named apart (owner decision D4),
  never called refundable, and never the only reason the line shows. Its
  figure (`bank_fees`) is every fee and refund row of the year.

### Card Bill

What a card account's latest statement checkpoint asks for (amount owed, due
date, minimum) and what the ledger shows paid to the card since the
statement closed (transfers into the card dated after the statement date).

Canonical term:
- `card bill`

Aliases:
- DTO `CardBillDto` on `SummaryAccountPillDto.cardBill`
  (`src/domain/card-bill-projection.ts`)

Important distinctions:
- Only for a statement that owes money and has a due date, and only until
  45 days after the due date.
- A payment from a bank account not imported yet is not seen; the check-in
  says so instead of claiming the bill is unpaid.

### Account Routine

What a bank account does every month and what changed, read from its own
entries and statements over about seven months
(`src/domain/account-routines.ts`). The account pills carry it for the
Summary and Month check-in.

Canonical terms:
- `regular payment`: money that leaves one bank account to the same payee
  at the same amount in consecutive months (a GIRO, a standing PayNow). A
  payee is named from the description without payment-rail words and codes
  ("IBG GIRO COLL P0000192 IFAST FINANCIAL PL-" is "Ifast Financial").
- `regular income`: income of at least $500 from the same payer into one
  account in consecutive months, matched across banks by the payer's name.
- `account charge`: a bank account's own charge, either for a payment the
  bank could not make ("IBG SVC CHARGE ...") or the account's monthly fee
  ("SERVICE CHARGE", "FALL BELOW FEE"). Card charges stay `bank charges`.
- `missed payment`: a regular payment (3 months in a row) that did not leave
  the next month, where the account was charged for a failed payment to the
  same payee within 5 days of its usual day. A payment that just stops,
  with no such charge, is never called missed.
- `moved income`: regular income (3 months in a row into one account) that
  now arrives in another of the owner's accounts, while regular payments
  are still scheduled on the old one.
- `own-account transfer counted as income`: income into one of a person's
  bank accounts while the same amount left another of their bank accounts
  as an unlinked transfer within 3 days.
- `scheduled check`: the latest statement balance of a bank account (no
  older than 40 days), plus what is recorded since, against the regular
  payments still scheduled on it and the regular income still arriving in
  it, due within the next 31 days. It speaks only when a payment cannot fit.

Important distinctions:
- A regular payment is still scheduled while it came in the latest month
  the data covers for it, or the bank tried and failed to make it. One that
  was due within the data and did not come has stopped, and is not counted.
- The scheduled check and the pace (see "Pace") are the only looks ahead. It never
  guesses spending, never gives a month-end balance or a safe-to-spend
  figure, and never says an account is fine.
- Insights are only as fresh as imports: a statement imported late moves
  the scheduled check and the missed payment late too.

### Investments Over Time

Summary's "Investments" card (owner-approved design, 2026-11-10): what the
investment accounts were worth on their statements and what the household put
in this calendar year. Built only from `investment_statement_values` and the
ledger's transfers; read-only, no AI, no forecast.

Canonical terms:
- `worth`: the latest statement value (`total_assets_minor`) of each
  investment account, added up, "Worth on the latest statements, <date>".
  It opens the statement (Imports, that account's imports).
- `put in`: this year's transfers into the investment accounts less the
  transfers out, as the Invested money job counts them
  (`findInvestmentMoves`). It opens as `invested` (or `took_out` when more
  came out) narrowed to those moves, so Entries' total equals it to the cent
  (`investmentPutInFigureMinor`).
- `grew by`: worth less the account's starting worth less what was put in
  after the start. The start is the last statement before 1 January, or for an
  account whose first statement is this year, that statement ("from Jun").
  Market moves are included, so it can be below zero (mint when up, brick red
  when down).
- `paid out`: the statements' dividends and interest (`income_minor`) dated
  this year.
- The chart has a worth point only in a month every started account has a
  statement for, no line across months without one, and a stepped line for
  money put in. An account is a row in its person's colour. No statement, no
  card.

### Tax Relief

Summary's "Tax reliefs" card and the December To do (owner-approved design,
2026-11-10): for each person, what was put into the reliefs that lower next
year's Singapore income tax, against each yearly limit. Read-only, no AI. It
never shows the tax saved (the app does not know anyone's income) and never
advises.

Canonical terms:
- `relief`: `SRS top-ups`, `CPF cash top-up, for yourself` and `CPF cash
  top-up, for family` (each with a limit), and `charity gifts` (no limit,
  deducted at 2.5 times the gift: "counted 2½ times").
- Three categories mark an entry: `SRS top-up`, `CPF top-up` and `Charity
  gift`, seeded additively (`seedEmptyStateReferenceData`; a household's own
  same-named category is kept). The marker is an expense's category, or a
  transfer out's purpose (`transfer_purpose_category_id`) or own category. A
  CPF top-up is "for family" when `transfer_purpose_person_id` is someone
  other than the owner. It counts for the entry's owner, at its whole amount,
  in the calendar year of its date; money in is never counted.
- `limits`: one dated list (`src/domain/sg-tax-relief-limits.ts`: SRS
  $15,300, CPF self $8,000, CPF family $8,000, charity 2.5), checked against
  IRAS every year. A year with no entry uses the latest known year and the
  footnote says so. No Settings screen.
- `room left`: limit less used. The card shows bars, "N days left, until
  31 Dec" and a footnote on the IRAS limits and that income is unknown.
- `tax relief reminder`: from 1 to 31 December, one dismissible To do
  (a Reminder, kind `tax_relief`, key `tax_relief:<year>`) while a relief the
  person has started is below its limit. A relief nobody started and charity
  gifts are never named; the words state the room and never say "should".
  Each used amount opens as `outflow` narrowed to its entries
  (`taxReliefFigureMinor`).

### Card Reward Rule

What a credit card pays back, kept per card account so Summary's "Miles and
cashback" card can show what was earned and suggest the best card
(owner-approved design, 2026-11-10; no AI, deterministic, an estimate:
"your card statement's points are the final word").

Canonical terms:
- `card reward rules` (table `card_reward_rules`, one JSON row per credit card
  account, additive): the `unit` (`miles` or `cashback`; they are counted
  apart and never converted into dollars), the `usual rate` (miles a dollar,
  or percent back), `bonus rules`, `excluded categories` (earn nothing) and,
  for cashback, a `monthly minimum` (spending and a number of payments).
- `bonus rule`: categories and/or a `channel` (`online`, `contactless`,
  `foreign` currency; `match` both or either), a rate, a `cap` (eligible
  spending per `cycle`) and the cycle (a calendar month, or a statement month
  from the card's statement day).
- `channel` is an estimate from the entry: an Apple Pay Shortcut entry
  (`external_reference` starting `shortcut:`) is contactless, a non-SGD
  `original_currency` is foreign, and AMAZE*, "WWW" and ".COM" in the name
  are online.
- `usual rules` (presets): `src/domain/card-reward-presets.ts`, one config
  module, each with its source and a "check yearly" note, matched to an
  account by name, copied into the card's rules the first time it is read and
  editable afterwards; "Reset to the usual rules" copies it again.
- `bonus room left`: cap less eligible spending so far this cycle.
  `best card now` per top category uses it. `cap notice`: "bonus used up
  until 1 Dec" / "$620 of bonus room left". `looking back`: the last 3 whole
  months replayed in date order with the caps ("about N more miles", top 3
  changes).
- `Suggest cards from` (setting `card_rewards_suggest_from`): `household`
  (default: any household card may be suggested for anyone's spending, caps
  shared per card, miles one household total with a per-card breakdown) or
  `own` (each person's own cards only; never another person's card).
- Rewards are on the whole card amount (a bank pays on the charge), so a
  figure opens in the household view as `spent` narrowed to its entries
  (`cardRewardSpendFigureMinor`).
- Changes: `card_reward_rules_seeded` (the first copy-in, once),
  `card_reward_rules_changed` (a save, a reset or an Undo) and
  `card_rewards_suggest_from_updated` audit events; every edit has Undo.

### Repeating Charge

A charge that comes back every month, every 3 or 6 months, or every year
(streaming, phone, broadband, S&CC, insurance, utilities), found in
recorded entries by fixed rules (`src/domain/repeating-charges.ts`), never
by AI, or said by hand on an entry. One engine serves Summary's
"Subscriptions and bills" card, its Coming up list, Entries' repeat mark
and the `subscription price change` reminder, so they never disagree.

Owner decision, 2026-12-02: "Category says what the money is for.
Repeating says how it behaves. Only categories get a budget." Repeating is
never read from a category's name: the engine works in any category.

Canonical terms:
- `repeating charge` (a `series`): the charges of one payee (`payeeKey`,
  the Account routine rule that drops codes and reference numbers), kept
  across a change of card. Its `series key` is the payee key plus its
  period (`|monthly`, `|quarterly`, `|half_yearly` or `|yearly`), and, for
  a series of one amount inside a busy payee, `|` and that amount in cents
  ("APPLE COM BILL ITUNES COM SG|monthly|448").
- `monthly series`: one charge in each of 3 or more months in a row, 25 to
  35 days apart. A payee charged twice in one month is not a whole-payee
  series (groceries, Grab), unless the household kept it.
- `every 3 months` / `every 6 months` (`quarterly`, `half_yearly` in code):
  3 or more charges that many months apart, each within 7 days of the same
  day, with nothing else from the payee between them or in the period
  before the first.
- `yearly series`: 2 or more charges 11 to 13 months apart, on the same day
  of the year within 5 days, with nothing else from the payee between them
  or in the 11 months before the first. Two that are 11 to 13 months apart
  without the same day "might repeat" at most; a payee charged in between
  (a shop, a trip's convenience store, a cash machine) is never yearly. A
  kept one is listed on the 11-to-13-months rule alone.
- `one amount inside a busy payee`: a payee charged several times a month
  (APPLE.COM/BILL, Google Play, Grab) is looked at amount by amount: the
  same amount (within $1 or 5%) on about the same day (within 4 days), once
  a month, 3 or more months in a row is its own series, named with the
  payee and the amount ("Apple Itunes $4.48") so two can be told apart.
  Two of one amount in one month never line up; rides and groceries change
  amount and day, so they never list.
- `fixed` or `changes each month`: a fixed charge stays within $1 or 5% of
  its amount (10% when charged in another currency), with at most one step
  to a new amount at a time; one that changes each month stays within half
  to double its middle amount. It is counted only in Bills or Insurance or
  once kept; anywhere else (a usage bill such as Cloudflare, charged in
  another currency) it "might repeat".
- `price step` (added 2026-12-03, from a real ledger): a change of amount is
  believed only beside 3 or more charges that held one amount. Two charges at
  two amounts, or three at three, are visits to a shop, not a price change:
  not listed, and not "might repeat" outside Bills and Insurance. A yearly
  pair or three may still differ by up to 25% of the middle amount (a price
  rise, an anniversary dinner).
- `drop-in shop`: a payee the household pays at will (a café, a ride app, a
  food stall). A monthly run the rules found there is not a repeating charge
  when the payee was paid as often outside the run as inside it, from the
  run's first charge on. Two charges a month apart also need the same day of
  the month, give or take one, and beside them only other amounts count (the
  same amount earlier is the same charge after a missed month). Never asked
  of a series said by hand or kept, nor of 3 or more charges at one amount (a
  membership inside a busy shop).
- `reworded payee`: when a bank changes a payee's wording part way through
  ("www.anywheel." to "www.anywheel.sg", a PayNow line with its words moved),
  the two wordings are one payee if the keys are alike (one starts the other
  with the spaces out, or one's words are all in the other) and a charge
  under one is followed 25 to 35 days later, from the same account at the
  same amount, by a charge under the other. The series takes the newest
  wording's key. A payee with a choice or a hand mark is never joined.
- `moved charge`: a charge that moved to another card, or was renamed past
  the reworded payee test ("shopee singapore mp" on one card, "shopee sg mp"
  on the next). Two wordings that share their first word (never a payment
  word such as PayNow) are one payee when one's last charge at an amount,
  which it also charged the month before, is followed the very next month,
  on the same day give or take one, by the other's first charge at exactly
  that amount. Two plans that both keep charging are never joined.
- `might repeat`: two months in a row that pass every other test, a yearly
  pair without the same day, or an amount that changes outside Bills and
  Insurance. Listed apart and never counted until kept.
- `said by hand` (a `mark`, `repeating_charge_marks`, the whole
  household's): on an expense's card, "Repeats" says how often it comes
  (every month, 3 months, 6 months or year) and, if known, the last month
  ("Ends"). It beats the rules: the payee (or, for a busy payee, its
  charges of about that amount) is listed with that period even from one
  charge, counted, and kept (a missed charge leaves it "not seen since",
  never "stopped"). With an end month it is never "not seen since" or
  "stopped", Coming up stops after that month, and after it the series
  leaves the list quietly (not listed, not counted, not "might repeat").
  "It doesn't repeat" takes the mark back (the rules decide again). Each
  change writes a `repeating_charge_marked` audit event and has Undo.
- `usual day`: the middle day of the month of the last 3 charges (every 3,
  6 or 12 months: the last date that many months on).
- `went up`: the price change rule (3 charges at one amount for a monthly
  one, 2 for any longer period, then a new amount at least $1 and 5%
  different), shown on the row for 90 days; the reminder keeps its own 45.
  Read only on a series of one fixed amount whose charges are each in this
  currency and on their own.
- `not seen since`: a series whose usual day plus 10 days has passed with no
  charge, while the account it came from has later entries. Two missed
  charges (every month or every 3 months) make it `stopped` (in the fold).
  It never says "cancelled".
- Expenses only: never a transfer, and never Investments or Savings.
- `coming up`: the next 30 days of the listed series on their usual days
  (`upcomingCharges`): a monthly one once a month after the month of its
  last charge, a longer one on its next date, at its last amount (one that
  changes each month: the lowest and highest of its last 3), never after
  the month it was said to end. Never a series not seen lately, stopped,
  taken off or only found twice. Dates and recorded amounts only.
- `totals`: a month's total counts a charge only in the month it falls; the
  12 months' total counts what was charged in them.
- `of this repeats` (stage 2): on a plan line, how much of a month's plan
  is listed repeating charges in the line's category
  (`planRepeatingCharges`, `plan-repeats-model.js`): each charge recorded in
  the month under its own category, and, for a series coming as usual with
  none recorded there yet, the one Coming up places in the month (never
  further than its 30 days), at its latest recorded charge. A category's
  only line shows all of it; lines sharing a category show only the
  recorded charges each matched. Information only: never a budget, never a
  change to the planned amount. A person view counts their share. Worded
  "All of this repeats" when it equals the line's planned amount to the cent.
- Money insights' "Subscriptions and bills" (owner decision, 2026-12-02,
  one answer): a month's figure is what the listed series were charged
  that month (`repeatingMonthTotal`), the same figure the card shows for its
  focus month, in the same view and scope; never "might repeat" or taken
  off; never a category's name, so it is the same before and after the
  move below. Its words say "subscriptions and bills" because the list holds
  bills too.
- Moving the old subscription categories (stage 3, owner decision,
  2026-12-02): the monthly and yearly subscription categories named a
  rhythm, which Repeats now says, so they are retired. New installs have
  "Apps and software" instead and file each charge where its money is for
  (streaming in Entertainment, a sermon subscription in Church, bike share
  in Public Transport, Amazon Prime in Shopping, apps and cloud services in
  Apps and software). A household that still has either sees a proposal in
  Settings > Categories: payee by payee where each charge would go (a
  payee with no home goes to Apps and software), changeable, and what
  happens to the plan (a matched line follows its charges; any other line
  follows how its month's charges move; a month with a line and no charges
  goes to Apps and software). Nothing moves until the person confirms; then
  everything moves at once and both categories are removed. Month totals do
  not change, only which category money is in. A statement-certified or
  imported entry keeps its bank facts (its category is not one). It cannot
  be undone in one tap; each entry's category can still be changed by hand.
  A payee whose home is not one of the household's categories goes to Apps
  and software, never a nearby guess. A card's reward rules name a category
  as a whole, so a reward rule naming an old category names Apps and
  software instead, and the proposal says so card by card.
- `choice` (`repeating_charge_choices`, one per series key, the whole
  household's, owner decision D3): `kept` ("Keep it on the list": stays
  even when a month is missed, and counts from two in a row; a kept bill may
  change each month in any category), `not_repeating` ("Not a subscription
  or bill": listed under "taken off the list", never counted, and the price
  change reminder for that series goes quiet), and a `display name`
  (Rename, at most 40 characters; changes only the name shown). "Show
  again" clears the choice. Every choice writes a `repeating_charge_chosen`
  audit event and has Undo (restore the state before). A series said by
  hand is listed even when taken off before.

Important distinctions:
- A statement not imported yet is not a stopped subscription: "not seen
  since" waits for the account's later entries.
- Amounts are the view's (a person view counts each charge at their share,
  the rule every figure uses), so "View entries" from any of its figures
  adds up to the figure.

### Pace

"If this keeps up" (owner decision, 2026-11-10): where this month's
spending, and what is left of what comes in, end up if the month keeps
going as it has (`src/domain/pace.ts`). Shown on Summary, drawn into the
month-by-month chart itself (the current month's column carries the range)
with its sentence directly under the chart, and on Month under the lead
(owner decisions D6 and 2026-11-10).

Canonical terms:
- `pace`: a range, low to high, rounded outward ($10 under $1,000, $50 under
  $10,000, then $100; the low end down, the high end up), always labelled
  "If this keeps up" and drawn in the plan (sky) tone, dotted or hatched: on
  Summary a dotted block up to the low end and a hatched block to the high
  end above the current month's Spent column; on Month a bar.
- `spent so far`: the month's recorded spending, the figure the page shows.
- `lumpy parts`: charges in a repeating series and one-offs (a single entry
  of at least $300, or at least 3 times the month's middle entry, not in a
  series), counted once as recorded, never scaled up.
- `everyday pace`: what is left per day gone (this month's rate) and the
  middle of the last 3 complete months' everyday daily rates (the usual
  rate). Low and high are the days left at the lower and the higher rate;
  rates within 10% of each other widen to 10% either side of their middle
  (owner decision D8).
- `bills still to come`: each monthly series whose usual day is after today
  and still this month, at its last amount (one that changes: the lowest and
  highest of its last 3); a yearly one only when its date falls in the month.
- `money in`: what came in so far plus regular income (at least $500 from
  the same payer each of the last 2 months) still due this month on its
  usual day. Nothing else is assumed.
- `year-end pace` (Summary only, from April; owner decision D7,
  `yearEndKept`): what is kept so far this year (money in less spending,
  each complete month), plus this month's left range, plus each month still
  to come at the second-lowest to second-highest kept amount of the last 6
  complete months (the middle four, so one bonus or one costly month never
  sets it): "If this keeps up, about $82,300 to $83,800 kept in 2026 by 31
  Dec." Quiet unless every month from January and each of the last 6 is in
  Summary's range, or when nothing comes in this month.
- `quiet`: days 1 to 5, fewer than 3 complete months with entries, a past
  month, imports behind (below), or money hidden (no shape either). It is
  never silent: Summary shows one plain line under the chart saying why
  (`quiet note`, `src/domain/pace-quiet.ts`, shared with Ask): "No pace yet:
  it's too early in November." / "No pace yet: it needs 3 complete months of
  entries." / "No pace yet: Citi Rewards has nothing after 15 Oct. Import its
  statement to see it." (the last part opens Imports; up to 2 accounts are
  named, the rest counted: "and 2 more accounts are behind too"). No
  amounts, no alarm words; a month that has ended has no note.
- `imports behind` (`paceAccountsBehind`): an account whose statement is
  missing in a way that would make the pace wrong. An account is behind when
  its latest entry (any kind) is older than its own cadence allows: twice the
  usual gap between its charge days in the last 3 months, never sooner than
  10 days (`PACE_IMPORTS_BEHIND_DAYS`) and never later than 21
  (`PACE_BEHIND_MAX_DAYS`). A behind account counts only when it matters this
  month: it carries at least 25% of the last 3 months' spending
  (`PACE_BEHIND_MAIN_SHARE`), is the account spending the most, or has
  charges this month. Several smaller accounts count together: when the
  accounts behind carry 25% between them, each with at least 5%
  (`PACE_BEHIND_MINOR_SHARE`) counts too. A minor account that stopped long
  ago with nothing this month is ignored. The rule leans towards quiet: a
  pace built on missing statements is worse than none. (It replaced "the
  account with the most charges is more than 10 days behind", which let a
  household with most of its cards weeks behind show a pace.)

Important distinctions:
- A pace is never a safe-to-spend figure, an account balance, a savings
  target or a View entries figure; its words never reassure. It is a figure
  (`data-fig="pace"`) whose menu says how it is worked out and offers Ask
  about this, never View entries.
- The month plan's `per day` and `days left` (see "Month Spend Plan") are
  the one owner exception (2026-12-18): shown beside the pace, never part
  of it. They divide what is left of the person's own plan by the days
  left; plan arithmetic, not a forecast, and never worded as safe to spend.
- Subscriptions and bills' Coming up may total its next 30 days under the
  same rule ("About $500 to $540 by 10 Dec, if they come as usual").

### Category

The spending or income taxonomy used to classify ledger entries, split
expenses, and month planning rows.

Storage:
- `categories`

Relationships:
- belongs to one `household`
- may have one parent `category`
- has many `category match rules`
- has many `ledger entries`
- has many `split expenses`
- has many `month plan rows`
- has many `month plan match hints`

### Category Offset

Money in under a spending category corrects what was spent there: a refund, or
a friend paying back their share of a court booking or a dinner. It lowers that
category's spending everywhere (Summary, Month budget buckets and totals,
Entries totals and breakdown, check-ins and insight facts) and is not counted
as income, so net is unchanged.

The category decides, not the entry (`src/domain/category-offset.ts`). Income
categories (`Income`, `Salary`, `Extra Income`, `Other - Income`, any name
containing "Income"), money that is not spending (`Transfer`, `Savings`,
`Investments`, `Loans`) and the uncategorised `Other` never offset; money in
there is income. A gift received belongs in `Extra Income`, not `Gifts`.

A category's spending may reach zero but is never shown below zero. Totals are
not clamped, so income minus spending stays the real net.

A person's reading of a `transfer purpose` sent to them is a payback in its
category in that person's view, Loans included (see "Transfer Purpose").

Storage:
- derived from `transactions.entry_type` and the entry's category. The old
  per-entry `transactions.offsets_category` column is still written by some
  paths but no longer read.

### Category Match Rule

A persistent household rule that maps a description pattern to a category during
import and classification workflows. The first active rule by priority wins and
overrides the parser's own guess. Default rules live in
`src/domain/category-match-defaults.ts`; a retired default id goes in
`deprecatedDefaultCategoryMatchRuleIds` so it is removed from existing
households. No two default rules may duplicate or overlap, except the few
listed in `tests/category-match-defaults.test.mjs` where a narrower rule runs
first on purpose.

A pattern matches the bank text ignoring spaces and punctuation; comma-separated
parts must all appear, and `#` stands for one digit. The default
`GRAB* #-C8` files a card row like `Grab* 6-C8…` (a GrabFood or GrabMart
order, every time in a receipt review) as Food & Drinks before `GRAB` files
it as Taxi; `Grab* A-…` codes, which are rides and some food, stay with
`GRAB` and the household's own corrections.

A rule files new imports. Past entries still in `Other` or `Other - Income`
that a rule now matches (it is the first active rule to match them) are listed
in Settings as a `category rule backfill` and can be moved to the rule's
category in one go (`app-repository-category-rule-backfill.ts`). Entries in
any other category are never changed.

Storage:
- `category_match_rules`

Relationships:
- belongs to one `household`
- belongs to one `category`

### Payee Rule

What the person said a payment with no other side is, kept so later payments
from the same account with the same bank words are filed the same way. On
screen it is never "payee" (bank jargon): the sheet is **Say what this is**
(Check my books) and the remembered list is **Who you pay** (Settings,
Category matching). Owner decision 2026-12-02 (PROPOSAL 1).

The bank files every PayNow and bill payment as a transfer, so a PayNow to a
shop, a monthly PayNow to a parent or a bill payment to a card the household
does not track waits on Check my books for an other side that never comes.
The person answers once:

- `spending`: the payments become expenses in a category from the one
  category list;
- `investing`: expenses in Investments (counted as invested, not spent,
  `money-jobs.ts`);
- `own_account` ("Another card or account of yours"): they stay transfers
  out in Transfer, leave the unresolved-transfer review
  (`transfer_review_dismissed_at`), and later ones that match are skipped by
  the unmatched-transfer check.

A rule is tied to the sending account and a match key: the bank words the
way an Ask habit keys a shop (`habitMerchantKey`: a PayNow company code when
the bank gives one, else the words with numbers removed). Its name is every
name word with the bank's rail words dropped (`payeeDisplayName`). A name the
bank hides part of (asterisks) or leaves under 3 letters is never remembered;
one first name only is remembered only when the person turns the switch on.

Rules apply in the import preview only (`import-payee-rules.ts`): a transfer
out of the same account with the same key arrives filed that way and says
"as before"; nothing is saved until the person commits, a row with an other
side already in the books (`transferMatch`) is left alone, and a row the
person changes is theirs. Changing or forgetting a rule never changes an
entry. Deterministic: no AI, no allowance. Not Ask's hands-off set and not an
Ask Habit.

Storage:
- `payee_rules` (additive; every reader tolerates it missing, and the feature
  is then off)

Relationships:
- belongs to one `household`
- belongs to one sending `account`
- may name one `category` (Spending only)

### Category Match Rule Suggestion

A proposed category rule inferred from repeated corrections. Suggestions are
reviewable metadata, not active rules.

Storage:
- `category_match_rule_suggestions`

Relationships:
- belongs to one `household`
- points to one `category`

### Import Batch

One ingestion operation from a CSV, PDF statement, manual flow, or current
transaction export. It is the audit and rollback boundary for imported data.

Storage:
- `imports`

Relationships:
- belongs to one `household`
- may be created by one `person`
- has many `import rows`
- may create or certify many `ledger entries`
- may create many statement reconciliation records

### Import Inbox

A guided planning surface for manual bank importing. It derives stale account
work from statement checkpoints, recent import activity, and split cleanup
state, then groups expected downloads by bank login session while keeping
statement review ordered by accounting chronology.

Storage:
- no direct storage for original files
- may write local browser snooze markers for expected files that are not
  available yet

Relationships:
- belongs to one `household`
- summarizes many active bank/card `accounts`
- references expected statement or activity files
- keeps split cleanup as a separate after-bank-files lane

Rules:
- do not require filename conventions
- do not persist original PDFs, CSVs, XLS files, OCR images, or raw bank files
  the person drops or selects in Imports; the one stored original is a
  `waiting file` the person sent to the app themselves (below)
- multi-file intake may keep parsed rows, checkpoints, and generic CSV text in
  browser memory only until cleared, reloaded, or loaded into review
- the statements it asks for come from each account's `statement schedule`
  (below); an account with no statement saved is asked for last month's

### Remembered Account

Which account a kind of bank file went to when one was last saved, so the
next file of the same kind goes there by itself (owner decision,
2026-12-15: remembered for the household on the server, not per browser).
On screen: "✓ remembered" with Change on the file's line in the queue; a
file of a kind not seen before says "Which account is this? We'll
remember."

Storage:
- `import_account_memory` (household, key, account), additive

Rules:
- the key is the file's parser (bank and kind of file) and the account
  identity the file itself carries: a card or account number's last four
  digits, or a statement's own name for a card section
  (`src/domain/import-account-memory.ts`); never a full number and never the
  file's name. A plain CSV, and an activity export that names no number,
  are not remembered
- order, for each account a file names: the exact name of one active
  account, then the account it went to last time, then a statement's card
  number already tied to one account (`accounts.last4`); a guess from the
  file's name or the account chosen for the upload never counts as a name
- written only by the import commit, in its own all-or-nothing batch under
  its `import_committed` audit event; choosing again (Change) and saving
  replaces it. Rolling the import back leaves it: it is still the account
  the person chose
- an archived or deleted account is never offered
- read once per visit to Imports (`GET /api/imports/account-memory`), not
  with the page

### Visit Summary

The one card that ends a visit to Imports in which two or more files were
saved (friction fix 2): how many files, entries added and the person's own
entries confirmed by the bank, a line per account (added, confirmed, and
"✓ Adds up to" a date, "Off by" an amount, or "Activity only, no
statement"), and what is left, each item with the file it came from and a
"Look at it" that goes where it is fixed. Built in the browser from what the
visit's commits returned and the "Check my books" report already read after
a save (`import-visit-model.js`, `listAfterImportItems`); nothing is stored.
One file in the visit keeps the per-file Done card.

### Ready File

A queued bank file whose review would have nothing for the person to look
at, so it can be saved with the other ready files under one tap (lever 3,
built 2026-12-18 on the owner's standing go-ahead; flow:
`docs/flows/imports-flow.md`, "Files that look right"). On screen: "These
N files look right" with "Save all N" above the files to look at one by
one. Not stored: decided in the browser each visit.

Rules (`assessReadyFile`, `src/client/import-ready-files-model.js`):
- the file is previewed in the background with the exact preview request its
  review sends, one file at a time, and the answer is read through the
  review's own rules (`buildImportPreviewModel`, `buildImportBlockers`): any
  blocker, any commit question (a statement that does not match or was
  saved before) means not ready
- on top of them, not ready when any of these hold: the file is locked,
  unreadable, a copy in the queue, put off with Skip for now, a plain CSV,
  read by AI or from an image, the reader warned or its rows did not add up;
  an account is not certain (only an exact name the file itself gives, or
  the account the person chose for that kind of file last time, count; a
  guess, a card-number match or an account still to choose do not); a row
  needs a choice or looks like a possible duplicate; a statement card is not
  "matched" (balance and chain) or the check suggests a fix; unknown
  categories or accounts; Apple Pay entries on the wrong card, a charge made
  again, entries no longer listed or estimates to reopen; a row inside an
  already confirmed statement, a row left out by hand, a transfer other than
  a clear card-payment pair; an earlier import over the same days (on an
  activity export); look-alike rows; a row on a joint account or with no
  owner; a statement saved before, or any investment value (also beside a
  bank section that matches)
- when unsure, not ready: a failed preview, or one with no answer in 45
  seconds, is not ready. The answers are dropped and checked again after
  any commit, Save all, and a change to the household's accounts
- Save all saves each ready file in review order through the review's own
  commit request (`buildImportCommitRequest`) and then its fill-in request,
  checking it again first; the first file not ready any more, or whose save
  fails, stops the run. Files saved before it stay saved, it and the rest
  stay in the queue, and the card says which. A save with no answer (a
  network error, a timeout, a platform error page) is reported as "may or
  may not have been saved", never as not saved. While a run goes its files
  cannot be opened, opened next after a commit or removed. Each file is its
  own import, undone on its own in Recent imports
- nothing is saved without the person's tap

### Statement Schedule

Which of an account's statements are missing and when the next is expected,
read from its own saved `statement checkpoints` (no storage of its own;
`src/domain/statement-schedule.ts`, config in
`statement-schedule-config.ts`). Shown in the Imports page's account check
as dates only, never money, so hiding money changes nothing.

- A statement's month is its `checkpoint_month`, the month the app already
  names it by. For most banks that is the month its period ends in; a card
  named by the month before its closing day (an October statement that
  closes on 4 November) keeps that naming, because expected months are
  counted from the latest saved statement's own month-to-closing offset.
- `usual closing day`: the middle of the end days of the latest 3 saved
  statements; an end date on the last day of its month means month end
  (the 31st, kept inside shorter months, so February closes on the 28th or
  29th). With no end date saved, month end.
- `expected day` (shown as "around"): the closing day plus a publish lag of
  about 3 days (`publishLagDays`, an estimate).
- `gap`: a month with no saved statement between the first and latest saved
  ones.
- `overdue`: a month after the latest saved statement whose expected day has
  come (Singapore time, `src/lib/app-calendar.ts`). A statement whose period
  has closed but whose expected day has not come is "not out yet" and is
  not missing.
- The month wrap-up's month in progress still asks, as on the 1st of the
  next month, for every statement of that month (`statementDue:
  "month_after"`); a past month uses the expected day, like the inbox.

### Waiting Tap

An Apple Pay Shortcut run that arrived with the merchant and card but no
amount, kept until the amount comes. Overseas terminals that ask which
currency to pay in are the known cause; a declined tap, a transit gate or a
card check can look the same. In the app it reads "Periplus Bali, today
14:02, UOB One. The amount didn't come through." at the top of Entries, and
is counted in Ask's To do as one muted line, "Waiting on the bank" (since
2026-12-18 it is not a To do card: the bank file fills it in). It is not an entry: entries refuse an amount of 0.

Storage:
- `waiting_taps` (additive; every reader tolerates it missing): person,
  card (`account_id`), the person's card for other currencies
  (`other_currency_account_id`), merchant and Wallet card name as sent, day,
  received time, the Shortcut's request id (unique per household), client
  version, status, who completed it (`completed_by`), the entry it became,
  the import that cleared it, and `second_run_*` (whether and how many
  seconds later a second Shortcut run for it arrived)
- status: `waiting`, `completed`, `not_a_payment`, `bank_row`,
  `statement_no_match`, `expired`; rows stay after they are resolved

Relationships:
- belongs to one `household` and one `person`; becomes one `transaction`
  when completed (in the entry's own batch)

Rules (`src/domain/waiting-taps.ts`, timings in `waiting-taps-config.ts`):
- every released Shortcut that sends a request id (v2 and later) gets one;
  each release's reply is shaped for what it shows: v8 a quiet `notice`
  (`held`), v7 its own "How much was it?" (`needsAmount`, the tap kept too),
  v2 to v6 "Not saved <shop> • Kept on Entries until its amount comes in."
  v1 (no request id) and a run with no version keep `needsAmount` and keep
  nothing
- the Shortcut ends at once; v8 asks inside the run only when the server
  sends `askAfterSeconds` (default: never)
- completed by the amount from the person (Entries' card, or the Shortcut's
  own question with the same request id), or as a backstop by a second run
  of the same person on the same card within 10 minutes with merchants that
  agree, or by the bank's own payment alert (`Bank Alert`); completion takes
  one path whatever the source (`completed_by`: `second_tap`,
  `shortcut_answer`, `app`, `bank_alert`), so it behaves as any Apple Pay
  entry
- cleared by an import's bank row for it (same card or the card for other
  currencies, within 7 days, same shop), or by a certified statement that
  covers its day on every card it could be on without such a row; a rollback
  of that import makes it wait again
- **Not a payment** removes it; after 7 days unfinished it is put away
  (`expired`) with an audit line
- no AI anywhere

### Bare Tap

A `Waiting Tap` with no shop (`merchant` is ""): Wallet ran the automation
before it had the payment's details, so only the card came through, and
often no amount (seen in Japan, November 2026, and on some home taps since
iOS 27.2). A run with an amount but no shop is one too: its amount is said
once in the Shortcut's notice and never stored. In the app it reads
"Payment on Citi Rewards, today 6:54 pm. No details came through." at the
top of Entries, with a Shop field above the amount; counted in Ask's
"Waiting on the bank" line; on a trip's Needs a
look as "Apple Pay payment" with "No details came through."

Rules (`waiting-taps.ts`, `BARE_TAP*` in `waiting-taps-config.ts`):
- kept from any released Shortcut with a request id (v2 and later) when it
  names the card or carries an amount; a run with nothing at all (no shop,
  no amount, no card name) is refused as before. The card is the one the
  existing rules pick (Wallet name, else the card for other currencies for
  an amount in another currency, else the person's first card); an unknown
  Wallet name is kept as sent
- Wallet's card `name` is never used as the shop for these releases
- at most `BARE_TAPS_PER_PERSON_PER_DAY` (20) a person a day (by the
  phone's day); past it the run is refused (429) in words the Shortcut shows
- never merged with another tap: two bare taps the same hour stay two
- finished by: Entries' card (shop and amount typed); the bank's alert
  (exactly one of the person's bare taps in the alert's window, and only
  when no tap whose shop agrees fits; the entry takes the alert's shop); a
  receipt in Ask (the person's chip: bare taps on the receipt's own day are
  always asked, one chip each, never chosen silently); a later Shortcut
  run with the details on the same card, same person, within
  `BARE_TAP_SECOND_RUN_SECONDS` (2 minutes), when exactly one bare tap
  fits; or cleared by a certified statement covering its day on every card
  it could be on (a bank row alone never clears it: there is no shop to
  compare)
- never offered on the quick pad (it finishes a tap with an amount only)
- quiet at home (owner decision, 2026-12-17): a bare tap shows on Entries'
  card and in Ask's waiting line only abroad (its day is in a trip with a
  currency, or the person paid in another currency in the last 60 days);
  at home, mostly transit gates, it stays waiting for the above to finish
  it and expires after 7 days without a card

### Bank Alert

The real-time alert a card issuer sends for each card payment (an app
notification, a text message or an email) with the amount and its currency,
the time and the shop's name, which Singapore issuers must send (MAS E-Payments
User Protection Guidelines, para 4.10). The "Bank alert to Monies Map"
Shortcut, run by a personal automation on the person's iPhone, posts its
text so the amount can finish a `Waiting Tap`. It is not an entry and never
becomes one by itself.

Storage:
- none: the text is read in memory and dropped; no row, field or log keeps
  it. Only the completed tap's entry (the tap's own shop, day and card, the
  alert's amount) and the tap's usual audit line are written

Rules (`src/domain/bank-alerts.ts`, every pattern and window in
`bank-alerts-config.ts`):
- deterministic reader, never AI; a new bank's wording is one config entry
- a text that looks like a one-time code is dropped before anything is read;
  card, account and phone digits are scrubbed first
- money in, refunds, sign-ins, declined payments, transfers, promotions, two
  different amounts, no currency or an unknown wording read as nothing
- completes a tap only when exactly one of the key's person's waiting taps
  fits: from 10 minutes before to 30 minutes after the tap, at a shop that
  agrees (`merchantsAgree`, a payment app prefix such as `AMAZE*` dropped
  first); none or several change nothing
- completes through the one save path (`completed_by` `bank_alert`), all or
  nothing; never changes an entry that already has an amount
- the wordings are unverified guesses until a real alert confirms them; the
  first real one is Amaze's app notification ("You have just paid JPY 440
  to FAMILYMART. Your total wallet balance is running low at SGD 3.41. Top
  up now ..."), `amaze-just-paid`: the foreign figure is the payment, the
  wallet balance never is, and a wallet top-up reads as nothing
- an alert never adds an entry by itself: a purchase the Apple Pay Shortcut
  already saved has no waiting tap, so its alert changes nothing (one
  purchase, one entry)

### Waiting File

A bank file (a statement PDF or a CSV, TSV or XLS activity export) the
household sent to Monies Map from the Share button on a phone or Mac, with
the "Send to Monies Map" Shortcut, kept until Imports opens it for the normal
review. In the app it reads "Sent from your phone, 12 Nov". It is not an
import: nothing is parsed, imported, certified or matched until the person
reviews and commits it in Imports, exactly like a dropped file.

Storage:
- `waiting_files` (one row: sanitised file name, kind, content type, size,
  SHA-256, how it arrived (`arrived_via`, `shortcut` today; plain text so a
  later way in such as a mailbox needs no migration), sender label, status,
  received and expiry times) and `waiting_file_chunks` (the original bytes,
  in BLOB chunks of at most 512 KiB), both in the household's D1 database;
  `waiting_file_daily_counts` holds only a per-day count for the daily limit
- the bytes are stored exactly as sent, so a locked PDF stays locked; its
  password is typed on the device at review (see `Locked Statement`) and is
  never sent or stored
- deleted for good, row and bytes, when its import commits (in the commit's
  own batch), when the person selects **Remove**, or 30 days after it
  arrived, whichever comes first (`src/domain/waiting-files-config.ts`)
- the key the Shortcut sends is the `file_intake` row of `app_settings`
  (else the Worker secret `FILE_INTAKE_KEY`); it is not the Apple Pay
  Shortcut's key

Relationships:
- belongs to one `household`; every read and delete is scoped to it
- becomes one `import batch` when the person commits it, and is deleted then

Rules:
- the server never parses, renders, logs or sends the bytes to AI; it reads
  only the first bytes to tell the kind of file, and the browser reads the
  file at review like a dropped one
- accepted only through the one public send path (POST, its own key,
  limited-body, 10 MiB a file, 25 MiB a request, 10 files a request, 40 a
  day, 40 waiting); zip and `.xlsx`, images, web pages and anything that is
  not a PDF, CSV, TSV or XLS by its bytes is refused
- the same bytes (SHA-256) sent again while waiting are kept once ("Already
  received"); a file imported before is recognised by the import's own
  duplicate checks at review
- order never matters: Imports pulls every waiting file into the intake
  queue, which reviews statements before activity, older months first, and
  ties by name
- see `docs/audits/waiting-files.md`

### Locked Statement

A statement PDF that needs a password to open (banks lock the PDF with part of
the card number or ID). The app asks for the password in an in-app dialog,
"This statement is locked", before it reads the file, and the password is
typed on this device only. It is a transient fact about one file's read, never
a record.

Storage:
- none. The password lives in memory (a closure per file, plus an optional
  batch keeper the person asks for with "Use this password for my other locked
  files in this import") and is forgotten when the file's read ends, the
  batch ends or the page is left. It is never in state that is saved, a query
  key, a URL, a request, storage, a log line, an error message or an error
  diagnostic (`memory-secrets.js` redacts it from both reports).

Rules:
- detected from pdf.js's password refusal before any text reading, OCR or AI
  step; a corrupt file is not a locked statement
- a wrong password is said inline and asked again; after 5 wrong tries only
  skipping is offered (a courtesy stop, not a security control)
- skipping (button, Escape, tap outside, swipe down) ends that file only; the
  other files of the drop carry on and the file shows as "Skipped: locked"
- a file locked only against printing or copying opens without a question
- AI never receives a password or a file that was not opened first
- see `docs/audits/locked-statements.md`

### Error Diagnostic

A bounded support record created when a browser request fails in a way the app
can still observe. It stores the previous action, failed action, route/status,
possible reason, request context summary, and saved response body so production
failures such as Cloudflare resource-limit pages can be reviewed from Settings
without exposing raw HTML in the workflow panel.

Storage:
- `app_error_diagnostics`

Relationships:
- belongs to one `household`

### Import Row

One raw source row inside an import batch. Import rows preserve traceability
from normalized ledger facts back to source data.

Storage:
- `import_rows`

Relationships:
- belongs to one `import batch`
- may be assigned to one `account`
- may map to one committed `ledger entry`

Important distinctions:
- Multiple import rows across time can refer to the same real-world card or
  bank event. Later sources should usually enrich or certify the existing
  `ledger entry`, not create a second one.
- A manual provisional entry, a mid-cycle activity row, and a final statement
  row can all be separate source observations of one underlying ledger fact.

### Entry Reconciliation

The app workflow that matches source observations against existing ledger
entries so one economic event stays represented by one ledger entry across
manual capture, mid-cycle activity imports, and final statement imports.

Canonical term:
- `entry reconciliation`

Accounting analogue:
- `bank reconciliation` at the account level
- `transaction matching` at the row level

Important distinctions:
- Entry reconciliation is broader than duplicate detection. It decides whether a
  later source should create a new ledger entry, promote an existing provisional
  one, or certify an already-matched entry.
- Entry reconciliation now starts with a stricter `exact duplicate suppression`
  lane before it evaluates the guarded `promotion and reconciliation` lane.
- Entry reconciliation is not limited to PDF statements. The same system should
  govern manual entries, CSV/XLS activity imports, and statement imports with a
  source-authority ladder.
- `Exact duplicate suppression` is a raw identity check. If the incoming row has
  the same amount, the same mapped account, and either the same normalized
  import hash or a perfect normalized description match on the same date, the
  preview auto-skips it as already covered.
- `Promotion and reconciliation` is the status-guarded lane. It handles manual
  row promotion and statement certification after duplicate suppression has
  already removed truly identical bank rows.
- The `Velocity Rule` prevents commuter false positives: a charge that
  repeats on its account (another charge of the same signed amount with
  lookalike wording within 7 days, ignoring reference numbers such as a
  BUS/MRT trip number) is matched only within `day_distance <= 2`; a one-off
  charge can use `day_distance <= 7` to tolerate delayed posting, whatever
  its amount. A file row and a ledger entry get the tight window when either
  repeats on its own side.
- Under that rule, identical recurring transactions such as BUS/MRT fares,
  coffee or same-priced top-ups are separate economic events by default
  unless they occur close together in time. Until 2026-10-03 the test was
  the amount (`abs(amount_minor) < 500`); `docs/audits/velocity-rule.md`
  measured repetition as the better test on real bank files.
- Close to a statement's closing day the rule tightens: a repeating entry
  with no posted date, dated in the period's last two days, may post on the
  next statement, so it only answers a statement row from its own purchase
  day or later (`isRowBeforeLateUnpostedEntry`). A ride recorded on 12 May is
  never taken for the statement's 11 May ride; it is offered as "next
  statement" instead. The import preview, the statement mismatch diagnosis
  and Settings "Compare statement" share this rule.
- Date evidence should stay lane-aware. Compare original transaction dates to
  other original transaction dates when both exist; otherwise compare posted
  dates, so imported commuter rows do not become false matches through a mixed
  original-versus-posted comparison.
- Bank and deposit account activity exports that provide both a transaction
  date and a value, cleared, or posted date should import the value/cleared date
  as the bank-facing ledger date and preserve the transaction date as event
  evidence. Statement checkpoint math uses the bank-facing date, not the event
  date.
- A final PDF statement is the source of truth for bank date lanes. When it
  carries both an event or transaction date and a posted date, certification
  sets `transaction_date` from the PDF event date and `post_date` from the PDF
  posted date.
- When the official statement carries only one row date, that date is the only
  bank evidence available for the event. Certification sets both
  `transaction_date` and `post_date` to the statement date.
- Statement certification preserves user annotations such as category, note,
  ownership, splits, and links; it does not preserve provisional bank facts that
  conflict with the final PDF.
- A current-activity (CSV/XLS) import that reconciles with a manual
  provisional entry promotes it in place: the entry takes the import's bank
  facts (posted date, description, amount, entry type, transfer direction) and
  joins the import batch. The promoting import row keeps a snapshot of the
  facts it replaced. Rolling the import back restores those facts and removes
  the entry from the batch, so it is `Manual provisional` again exactly as
  before the promotion; annotations made since (category, note, owner, splits,
  transfer links) are kept. A bank fact the user edited after the promotion
  is still restored, except that an entry linked as a transfer keeps the
  transfer entry type and direction its link needs. Rows the import created
  are removed as before. An entry deleted after the promotion has nothing to
  restore. When the restored amount differs (the user corrected it after the
  promotion), the entry's linked split follows it in the rollback's own
  write, by the same rule as an entry amount edit (see `split expense
  share`); if that split is in an active settlement checkpoint the rollback
  is refused as a whole instead (settlement lock under Settlement
  Checkpoint). A promoted entry's amount can only change through such a
  correction: matching requires equal amounts, and a certified entry's amount
  is locked, so a statement rollback never restores a different amount.
- If a later statement certified a promoted entry, a rollback of the
  current-activity import keeps the entry `Statement certified` with the
  statement's bank facts, and replaces the import-provisional state underneath
  it (the state a statement rollback returns to) with the manual entry.
  If a later statement superseded the promoted entry, the statement's
  snapshot is rewritten the same way, and the rows the rolled-back import
  created are dropped from it, so rolling the statement back re-creates the
  manual entry and nothing of the rolled-back import.
- Imports committed before promotion snapshots existed (before 2026-09-25)
  have none. Their rollback keeps an entry created before the import as a
  manual entry with its current bank facts rather than deleting it.
- The newest PDF statement for an account remains rollbackable even when it
  certified existing provisional rows. Rollback restores those rows to their
  prior working state and removes the statement certificate metadata; an
  entry linked as a transfer since keeps the transfer entry type and
  direction its link needs, as in the current-activity rollback above. Older PDF
  statements stay locked once a later statement certificate exists for the same
  account.
- Rows a statement superseded (deleted) are re-created by its rollback with
  their split links. Superseding unlinked the splits, so one may have been
  edited or matched meanwhile: a re-linked split goes back on the re-created
  entry's amount by the same rule as an entry amount edit (see `split expense
  share`; a settled split refuses the rollback instead, see the settlement
  lock under Settlement Checkpoint), and a split matched to another ledger row
  since keeps that link, so the entry comes back without a split.
- A confirmed statement (one with a statement reconciliation certificate) is
  the complete record for its period. A mid-cycle row (CSV, XLS or manual
  import) posted inside that period for the same account is either on the
  statement or not a charge on that card: when a certified entry with the
  same signed amount inside the velocity window (and not taken by another
  row) covers it, the row is skipped as already on the statement, however
  the export words it; when nothing covers it, the row was bought before
  the cut-off and billed on the next statement. It is included and keeps its purchase day as `transaction_date` and posts
  the day after the statement closed, so a later activity export never
  unbalances a closed statement. The preview row carries
  `certifiedStatement: { checkpointMonth, covered }`.
- A statement uploaded again for an account and month that a completed
  import already confirmed names that import on its statement
  reconciliation (`previousStatementImport`: import id, source label,
  imported at). Its rows are already certified, so it is a covered
  statement, never an empty one: an empty statement is one with no rows at
  all.
- If an official statement balance is mismatched only because one or more
  provisional CSV rows in the statement period are absent from the PDF, those
  rows may be superseded by the statement only when their signed total uniquely
  and exactly explains the statement delta.

### Ledger Entry

A normalized money movement row in the household ledger. This is the main
financial fact record used across entries, months, summaries, transfers, and
reconciliation.

Canonical term:
- `ledger entry`

Accepted shorthands:
- `entry` in product, UI, and DTO contexts

Storage alias:
- `transaction` / `transactions`

Subtypes:
- `expense`
- `income`
- `transfer`

Relationships:
- belongs to one `household`
- belongs to one `account`
- may come from one `import batch`
- may come from one `import row`
- may belong to one `category`
- may belong to one `person` as direct owner
- may participate in one `transfer group`
- may have many `entry splits`
- may link to many `month plan rows` through plan-entry links
- may link to one `split expense`
- may link to one `split settlement`
- may be referenced by reconciliation records
- may have one external request reference for idempotent direct creation

An external request reference identifies a caller's create attempt, not a bank
transaction. It is unique within a household. Repeating the same reference with
the same normalized ledger facts returns the existing entry; reusing it for
different facts is a conflict. Bank imports continue to use import-row and
reconciliation evidence rather than this API retry identity.

### Added By

Which in-app tool created a ledger entry, derived from its external request
reference: `shortcut:<request id>` is the Apple Pay Shortcut and
`ask:<card id>` is the Ask card. Anything else (a manual entry, an import)
has no recorded source.

Canonical term:
- `added by`

DTO field:
- `addedBy`: `apple_pay_shortcut` | `ask`, left out when unknown

UI labels:
- `Added by` row: `Apple Pay shortcut`, `Ask`
- bank state chip while provisional: `Apple Pay · provisional`,
  `Ask · provisional` on the Edit entry card; on Ask's saved card, in plain
  words (2026-12-18): `Apple Pay · not checked yet`, `Ask · not checked
  yet`, else `Not checked by the bank yet`
- Entries row glyph: `Added with Apple Pay`, `Added in Ask`

Important distinctions:
- It is derived on the server (`src/domain/entry-source.ts`); the reference
  itself (a Shortcut request id, an Ask card id) never reaches a page.
- It is provenance, not trust: a statement can still certify the entry, and
  the bank state chip then says `Statement certified` while `Added by` stays.
- It is not the `import batch` source: an imported row has none.

### Entry Draft

One typed sentence ("Koufu lunch $12.50 yesterday, Citi") read into the
fields a new ledger entry needs, for the user to confirm. It is not a ledger
entry and is never stored: it becomes one only when the user confirms and
the client posts its create body to `/api/entries/create`.

Canonical term:
- `entry draft`

Code:
- `src/domain/entry-draft.ts` (`parseEntrySentence`, deterministic and pure)
- `src/domain/entry-draft-context.ts` (read-only reference data)
- `EntryDraftDto` in `src/types/dto.ts`
- `POST /api/ai-assist/entry-draft`

Field sources. Every field carries its value and where it came from:
- `sentence`: read from the words typed (an amount, a date word, an account
  name, a person, "with Serene", "came into").
- `rule`: a category from the household's category match rules on the
  description, as the Shortcut does.
- `rule`: also the account a payment word means (see "Payment Way" below).
- `default`: filled because the sentence did not say: today's date, the
  account from Default account priority (the card for other currencies for a
  foreign amount, the first bank account for income, the payer's first
  account for a shared expense someone else paid), the account's owner, an
  even split, `Other` or `Other - Income`, `expense`, `direct`.
- `ai`: filled by the optional AI gap-filler, only for an amount or
  description the sentence left out, after validation (the amount stated in
  the sentence, the description in its words). A `sentence`, `rule` or
  `default` value always wins over AI. When AI reads the amount from number
  words ("Koufu lunch twelve fifty"), only the words that spell that amount
  leave the description ("Koufu lunch"); other words, number words that
  spell something else ("Seven Eleven") included, stay.

Important distinctions:
- `missing` lists the create fields still unknown; `questions` are
  structured follow-ups (field, reason, options) the client words. The draft
  never guesses: two amounts, an account name matching several accounts, an
  uneven split ("70/30"), "she paid" with no one named, an impossible or
  conflicting date and an amount in another currency than the account's are
  asked. A future date is kept but flagged and asked. A name that matches
  only an inactive account ("DBS Altitude") is never moved to another
  account of the same bank: the account is asked (`invalid`), offering only
  active accounts the sentence also named.
- A foreign amount ("IDR 159,000") is kept as `foreignAmount`; the account
  amount stays missing until confirmed, unlike a Shortcut `foreign currency
  estimate`, which converts at the day's rate.
- A shared hint is a suggestion of `shared ownership` with a share basis,
  not a split write: the split expense is created by the normal create route
  when the user saves.
- A transfer draft records the outgoing side on the account money left; the
  other account is `transferAccount`, for the normal transfer match later.
  With no description typed it is "Transfer to <account>" (owner-approved
  copy, 2026-10-11).

### Payment Way

How one person pays when no card or account is named: the account their
PayNow and bank transfers come from, and their cash wallet. Chosen per
person in Settings -> Payment ways; used by the entry draft when a sentence
says how it was paid ("lunch at nasi lemak bmv 7.20, paynow, mine").

Canonical term:
- `payment way` (the two kinds: `PayNow and bank transfers`, `Cash`)

Code:
- `src/domain/payment-ways.ts` (pure: which accounts count, defaults)
- `src/domain/app-repository-payment-ways.ts` (`loadPaymentWays`,
  `savePaymentWay`)
- `PaymentWayDto` in `src/types/dto.ts`; `settingsPage.paymentWays`
- `POST /api/settings/payment-ways/save` with
  `{ personId, bankTransferAccountId, cashAccountId }` ("" = none), or
  `{ personId, cashAccountId, only: "cash" }` for "Remember this for cash"
  (the cash wallet alone)

Rules:
- Payment words: PayNow ("paynow", "pay now"), FAST, GIRO, NETS (a debit
  card network, so the bank account) and "bank transfer" mean the PayNow and
  bank transfers account; "cash" means the cash wallet. FAST, NETS and cash
  are also ordinary words, so they count only in capitals (FAST, NETS),
  after "by", "via", "with", "using", "in" or "through", after "paid"/"pay"
  (cash), or closing a clause ("taxi 15 cash"). "Cash back" is a card name.
  The words always leave the description; two different ways in one
  sentence use neither.
- Whose payment way: the payer or owner the sentence names, "mine" or "I"
  the viewer, else the viewer, else the owner of the account Default
  account priority gives. An unclear payer ("she paid", no one named) uses
  none.
- A named account always wins. A payment way never applies to a transfer.
  Another person's payment way is never used.
- Nothing chosen for that person and that kind (or an unclear payer):
  cash is never recorded on a card or another default account; the account
  is left out and asked (`accountId`, reason `missing`), offering that
  person's active accounts with cash accounts first. PayNow, FAST, GIRO,
  NETS and a bank transfer keep the Default account priority fallback,
  unless it is a credit card: PayNow never comes from a card, so that is
  asked too, offering that person's active accounts that are not cards,
  bank accounts first. (Owner-approved, 2026-10-11.)
- PayNow and bank transfers may be any active bank account, a joint one or
  another person's included (people do pay from a shared or a partner's
  account). Cash must be an active `cash` account. A save naming anything
  else (a card, an archived or unknown account, a person outside the
  household) is refused before anything is written.
- Remember this for cash: after the person picks the wallet a cash payment
  came from (the Just paid pad's question, or Ask's for "kopi 2.40 cash"),
  one tap sets it as their cash wallet through the same command with
  `only: "cash"`. Only the cash wallet is written; a stored entry with no
  PayNow choice keeps the PayNow default. The wallet must be an active
  `cash` account the person owns or a joint one (another person's wallet,
  another household's, a bank account or an archived wallet is refused).
  It is offered, never applied by itself; "" with it is its Undo.
- Default: a person who has never chosen gets their own first bank account
  in Default account priority (never a joint one), else none, and no cash
  wallet. A choice is kept as made, none included. A chosen account that is
  archived or no longer of its kind counts as not chosen.
- Stored household-wide in `app_settings` under `payment_ways`
  (`{"people":{"<personId>":{"bankTransferAccountId","cashAccountId"}}}`);
  a demo reseed clears it, because it names the people and accounts the
  reseed replaces. The Shortcut settings in the same table stay.

### Quick Entry

A payment logged at the till with only its amount, on the quick pad (the
cash pad, labelled **Just paid**) or by the Log cash Shortcut, and described
later in a few words (owner brief, 2026-11-17, "amount now, words later"). Since
2026-12-18 the pad also offers an optional shop and category before Save
(one box and the one category list), so a payment can be named at the till
and found by search; an empty shop still saves the pad's own name.
It is a Cash Entry paid in cash or by one of the person's own cards.

Canonical terms:
- `quick entry`: an entry the pad or Log cash saved (external reference
  `cash:<request id>`, for card payments too)
- `paid with`: Cash, or one of the person's own active credit cards
  (`owner_person_id` is the person), most recently used first (this trip's
  days, else the last 7 days, `CARD_RECENT_DAYS`); the choice is kept on the
  device for the rest of the day (`monies.padWay.v1`), never on the server
- `words box`: the one text line after Save (and in the list below) whose
  few words become a change card through Ask's turn route
- `need a few words`: a quick entry still undescribed (below)

Code:
- `src/domain/quick-pad-config.ts` (every window and limit)
- `src/domain/cash-entry.ts` (`orderPadCards`, `isUndescribedQuickEntry`,
  `waitingTapForCard`), `src/domain/app-repository-cash-entries.ts`
  (`loadUndescribedQuickEntries`, the card way and the tap offer in
  `createCashEntry`), `src/server/cash-entry-route.ts` (`tapId`)
- `src/domain/ask-describe-entry.ts` (the `describe_entry` Ask action and
  its rules reader), `src/domain/reminders/quick-words-reminder.ts`
- `src/client/cash-pad-sheet.jsx`, `quick-pad-words.jsx`

Rules:
- A card payment in the card's own currency is a plain entry on the card.
  In another currency (the trip's) it is a Foreign Currency Estimate exactly
  like an Apple Pay one: the card's currency at the day's rate,
  `original_amount_minor` and `original_currency` kept, the note "Paid IDR
  85,000. Saved as about SGD 6.30 ... Your card's SGD amount may differ.",
  provisional. Its default name is "Card payment". The statement pairing
  rule already pairs it: a row that prints the purchase's own foreign amount,
  or a payment-app row ("AMAZE* KULA PADI") when it and the estimate are each
  other's only fit; an ordinary row ("SHOPEE SG MP") is never taken for it
  (`tests/quick-pad-api.test.mjs`, near-real Citi Bali rows). No rule change.
- Another person's card, a card put away, or an account that is not a card
  is refused (`wallet`); nothing is saved.
- A waiting tap from the pad: the person's own taps (DOMAIN.md "Waiting
  Tap") show above Again as "Periplus Bali, 14:02". One tap takes its shop
  and card; Save sends `tapId` and the pad's amount, and the route finishes
  the tap through `completeWaitingTapWithAmount` (`completed_by` `app`, the
  tap's day, time, card, the card for other currencies, the estimate). A
  retry or a second Save answers with the same entry, never a second one;
  another person's tap is refused.
- The tap offer: a card payment while one of the person's taps on that card
  (or whose card for other currencies is that card) waits, received in the
  last `TAP_OFFER_WINDOW_MINUTES` (60), saves nothing and answers 409
  `offerTap`; the pad asks "Is this the Periplus Bali payment from 14:02?"
  with **Yes, that one** (finishes the tap) and **No, a new payment**
  (`newPayment: true`). Cash never asks.
- Need a few words: a quick entry still has the pad's own name ("Cash" or
  "Card payment"), is in Other (or no category), has no note of the
  person's, and is from the last `QUICK_WORDS_DAYS` (3) days counting today
  (`isUndescribedQuickEntry`). A category, a name or a note counts as
  described.
- Words later (`describe_entry`, Ask): the person's words become the name
  while it still has the pad's own (else its note), the category the one
  they named or the one the words point at (the household's rules, then the
  everyday words), and "split with NAME" puts it on Splits with that person:
  the share they stated, else the usual one for that kind of payment
  (`suggestSplitForEntry`), else half each, said as assumed. One change
  card, saved through `/api/entries/update` and
  `/api/splits/expenses/add-usual`, Undo through `remove-added` and the
  entry as it was. Never applied without Save (the hands-off safe set at
  creation is unchanged).
- Ask's reminder "3 payments from today need a few words" (kind
  `quick_words`): one per person in view, keyed by the newest such entry so
  a new one brings it back after Later; it opens the pad's list (amount,
  time, card; no figure while money is hidden), each row with the words box.
  No AI builds it, nothing is pushed.

### Cash Entry

A cash payment logged with just an amount (owner brief, 2026-11-17): from
the cash pad (Entries +, then **Just paid** on Ask's new entry card, called
**Cash** until 17 Nov 2026) or the "Log cash" Shortcut. The same pad pays by
card too (Quick Entry, above). It is an ordinary expense entry on the person's cash
wallet; only how its fields are chosen is new. Everything is decided
before the person types, so Save works with an amount alone.

Canonical terms:
- `cash entry`: the expense the cash command saves (external reference
  `cash:<request id>`; not an Added by source, so it shows like a hand-made
  entry)
- `cash pad`: the in-app number pad (design.md "Cash pad"), shown as
  **Just paid** (the quick pad)
- `Log cash`: the second Apple-signed Shortcut (`shortcuts/log-cash/`)
- `waiting to send`: a cash payment kept on the device because its Save
  could not reach the server; it is not an entry until the server confirms.
  The same list keeps an Ask card's plain expense saved with no connection
  (its `/api/entries/create` body, keyed by its `ask:<id>` reference, so it
  lands once); Splits, transfers and income never wait
- `Again chip`: one of up to 4 recent cash payments to repeat

Code:
- `src/domain/cash-entry.ts` (pure: currency choice, zero-decimal list,
  pad keys, the Shortcut's words, Again chips, wording)
- `src/domain/app-repository-cash-entries.ts` (`loadCashEntryDefaults`,
  `createCashEntry`, which saves through `createEntryRecord`)
- `src/server/cash-entry-route.ts`: `GET /api/cash-entries/defaults`,
  `POST /api/cash-entries/create`, `POST /api/shortcuts/cash/create`
- `src/client/cash-pad-sheet.jsx`, `cash-pad-model.js`, `cash-queue.js`

Rules:
- Wallet: the person's cash wallet (Payment Way). None: nothing is saved;
  the pad asks which wallet, offering the person's own and joint active
  accounts, cash first (the Payment Way rule "cash is never recorded on a
  card"), and remembers the choice on that device only. The Shortcut says
  where to set one.
- Currency: the trip or event on today that has a currency (dated, not put
  away; with two, the one that started last), else the currency of the
  person's last cash payment in the last 7 days, else the wallet's own.
- Zero-decimal currencies (one list, `ZERO_DECIMAL_CURRENCIES`: IDR, JPY,
  KRW, VND and the ISO zero-decimal codes): the pad has "000" and no
  decimal key, and an amount with cents is refused. Minor units stay x100
  everywhere (35,000 rupiah is 3,500,000).
- Day: today (the pad may say Yesterday). Person: the view's person, else
  the last person used on this device, else the household's first; the
  Shortcut's key always decides its person.
- Description "Cash" unless an Again chip or the Shortcut's words give one;
  category from the Category Guess for that description, else Other. Ask's
  safe set then runs as for an Apple Pay entry (its category was the
  rules', not the person's) unless an Again chip chose it.
- Foreign cash is saved like a Foreign Currency Estimate: the wallet's
  currency at the day's rate, `original_amount_minor` and
  `original_currency` kept, and the note "Paid IDR 35,000 cash. Saved as
  about SGD 2.80 at 1 SGD = 12,500 IDR (17 Nov 2026)." No rate (none saved
  in the last 14 days and the sources down): nothing is saved (HTTP 503,
  the existing behaviour); the pad keeps it waiting and sends it later, at
  the rate of the day it is sent.
- One request id per Save: a retry with the same id returns the entry
  already saved and never recomputes it, even if the rate or the habits
  changed. One person's id never answers for another.
- Trips: a cash entry is offered the trip's dashed chip like an Apple Pay
  entry; nothing puts it on a trip by itself.
- Again chips: this trip's (or the last 7 days') cash payments by this
  person, newest first, each shop and amount once, at most 4; a plain
  "Cash" in Other is left out. Money hidden: names only.

### Transaction Date & Reconciliation
The system uses an event-first date model so planning and split workflows do
not drift when the bank clears later:

* **Event Date (`transaction_date`):** The date the economic event happened.
  This drives ledger sorting, monthly planning, summary grouping, and split
  workspace calculations. It is provisional until an official statement
  certifies the row.
* **Posted Date (`post_date`):** The bank-cleared date used for statement
  verification, balance checkpoints, and other reconciliation-only workflows.

* **Transaction Time (`transaction_time`):** The household's local clock time
  ("HH:MM", 24 hours, Asia/Singapore, stored as written so showing it needs no
  conversion) an Apple Pay or hand-made entry was made, on its own day. It is a
  label for telling one day's purchases apart and matching them to the bank or
  the phone, never an input to matching, duplicate checks, month totals or
  planning. Null for a bank-imported row, except a UOB PayNow-FAST row whose
  line carries a valid PayNow Reference (below), for an
  entry dated another day than the day it was made (a backdated entry has no
  honest time) and for every entry that predates the column. Source: the
  Apple Pay Shortcut gets the time the server received the request, converted
  to Singapore time (the Shortcut runs when the Wallet transaction happens;
  the installed Shortcut sends only a date); an entry typed in the form gets
  the time in its Time field, which starts at now when the date is today; an
  Ask-saved entry gets now when it is dated today. Both only when the entry's
  date is today in Singapore. An edit keeps the time (also when the date
  changes) unless the Time field is changed or cleared; a statement that
  certifies the entry keeps it. The Entries page is the only page that sends
  it (`EntryDto.time`, absent when none); the Entries list orders a day's
  timed entries first, latest on top, then the rest in their usual order.
  Code: `src/lib/entry-time.ts`.

* **PayNow Reference:** What a UOB PayNow-FAST bank line carries, read at
  import and at read time by one pure function (`readPayNowReference`,
  `src/lib/paynow-reference.ts`; no lookup, no AI):
  `PAYNOW-FAST OTHR SBA-202627699C PIB26100120520761 86 SLEEK TECH PTE LTD`.
  - `PIB<YYMMDD><HHMMSS>...` is the date and Singapore clock time of the
    purchase. When it is a real date and time and within 3 days of the row's
    own date, an imported row stores it as its Transaction Time (`HH:MM`; the
    date stays the file's). A matched Apple Pay or hand-made entry keeps the
    time it already has; the bank row never overwrites it. Anything else
    (impossible date or time, further than 3 days, truncated) gives no time.
  - `<letters>-<UEN>` gives the company code (`merchantCode`): the UEN, in the
    documented shapes only (`YYYYNNNNNC` local company, `NNNNNNNNC` business,
    `T/S/R YY LL NNNN C`). It is the stable shop key for PayNow lines, since the
    payee text after the timestamp varies: an Ask habit key is
    `paynow <code>`, and the Category Guess counts entries with the same code
    as the same shop. Descriptions are never rewritten.
  Only this UOB format is supported: OCBC PayNow lines ("FAST PAYMENT ... via
  PayNow-Mobile / PayNow-UEN") carry no timestamp or code. A registry lookup of
  the UEN is deliberately not built. Rows imported before this existed stay
  untimed; nothing rewrites them (a row already in the ledger is not imported
  again, so a re-import does not add a time to it).

**Why this matters:**
An April 30 expense must stay in April for budgets and split math even if the
bank posts it on May 3. Reconciliation still needs the May 3 date, but it must
not push the event into a different planning month.

Important distinctions:
- A ledger entry is not the same thing as an import row.
- A ledger entry should represent one economic event even when that event is
  observed through multiple source paths such as manual entry, current-activity
  import, and final statement import.
- During entry reconciliation, non-statement bank sources should fill or update
  `post_date` without rewriting `transaction_date`. Final PDF statements own
  both date lanes when they certify a provisional row.
- For bank and deposit activity imports with a `value date`, the imported row's
  statement/checkpoint date is the value date. The original transaction date
  remains visible as event-date context so budgeting and reconciliation can be
  checked without moving a later-cleared row into an already closed statement.
- A transfer ledger entry is still one ledger entry; a full transfer usually
  needs a matched pair of entries linked by a transfer group.
- The ledger owner is the person attached to the bank/account-side record. A
  row is shared in Entries only when it is linked to a `split expense`.

### Bank Certification Status

The trust state of a ledger entry's bank-facing facts. This status explains
whether the row is still provisional working data or has been proven by a final
statement.

Canonical term:
- `bank certification status`

UI states:
- `Manual provisional`
- `Import provisional`
- `Statement certified`

A provisional entry the Apple Pay Shortcut or Ask saved names the tool in
its bank state chip instead (`Apple Pay · provisional`, `Ask · provisional`;
see `Added By`).

Storage states:
- `provisional`
- `statement_certified`

Important distinctions:
- `Manual provisional` means the row is provisional and has no import batch.
- `Import provisional` means the row is provisional and came from a working
  import such as CSV or XLS.
- `Statement certified` means a supported final statement is the authority for
  the row's bank-facing facts, including statement-owned date lanes.
- The UI shows three states, but storage only needs two raw values because
  `Manual provisional` versus `Import provisional` is derived from whether the
  provisional row has an `import batch`.
- Entry reconciliation uses a status-based match isolation guard. No incoming
  bank row can reconcile against an existing `statement_certified` ledger entry
  in the promotion/reconciliation lane.
- Mid-cycle imports such as CSV or XLS can only reconcile against
  `Manual provisional` ledger entries.
- To prevent cross-bank false positives on high-velocity recurring charges,
  mid-cycle imports only match pending manual entries. However, official PDF
  statement imports can match against mid-cycle provisional entries to elevate
  them to certified status.
- Official PDF statements can also supersede import-provisional rows that are
  not present on the statement, but only when the statement reconciliation math
  identifies the superseded rows exactly. Manual provisional and
  statement-certified rows are not removed by this path.
- Those status guards do not block exact duplicate suppression. Repeated bank
  files should still auto-skip a row that is already present in the ledger,
  even if that ledger row is import provisional or statement certified.
- Matching is one to one: each ledger entry absorbs at most one file row,
  whether it is promoted, certified or skipped as an exact duplicate.
  Genuine repeats (three S$6.35 charges on one day, each with its own bank
  reference) are identical rows, so a later export listing three against
  one entry already in the ledger skips one and adds two.
- A `statement_certified` entry cannot be deleted on its own: a statement
  certificate counts it. Rolling back the statement import is the way to
  remove or restore it.
- Inside a saved statement period (a `statement checkpoint` covers its
  account and date), a `statement_certified` entry's bank facts are locked:
  account, transaction date, posted date, description, amount, and the
  direction the money moved. The lock compares the signed amount
  (`getSignedLedgerAmountMinor`): `income` and transfer `in` add to the
  balance, `expense` and transfer `out` take from it. Refiling within one
  direction (income <-> transfer in, expense <-> transfer out) changes no
  certified balance, so it is the app's reading of the row, not a bank fact,
  and stays editable like category, note, ownership and splits. A change of
  direction (expense <-> income, transfer in <-> transfer out) is refused.
  The refile leaves the certificate and the `statement_certified_previous_*`
  state underneath it unchanged, and a later copy of the same statement still
  finds the row already certified, because certified cover matches on the
  signed amount.

### Entry Share

The per-person projection used to decide which person can see a ledger entry in
their direct view. For ordinary ledger entries this is a 100% direct owner
projection.

Important distinction:

- an entry share is not the source of truth for shared-expense settlement
- new ledger rows should use direct ownership and a real owner
- direct entry projection is derived from `transactions.owner_person_id`
- new shared-expense allocation should live on `split expense shares`

Canonical term:
- `entry share`

Relationships:
- belongs to one `ledger entry`
- belongs to one `person`

### Split-Linked Ledger Entry

A ledger entry that is connected to a split expense through
`split_expenses.linked_transaction_id`.

Important distinction:

- this is the Entries-page meaning of `Shared`
- the ledger owner and bank-facing facts remain on the ledger entry
- the split allocation and group live on the split expense and its shares
- deleting or unlinking the split expense removes the shared Entries attribute
  without rewriting the ledger owner. A deleted (archived) split keeps its
  `linked_transaction_id` only so a restore can bring the link back; it does
  not count as the entry's split in any projection (Entries, Month, Summary,
  month totals), and the entry can be added to or matched with a new split
- deleting the entry from Entries asks about its split (owner decision,
  2026-12-02): "This entry is also in Splits (Okaeri, half each). Remove it
  from Splits too?" with **Remove from both** (the entry delete archives the
  split to Splits activity history in the same batch, `withLinkedSplit`),
  **Keep it in Splits** (the split stays, no longer linked) and Cancel. The
  dialog reads the split first (`POST /api/entries/linked-split`,
  `src/domain/entry-linked-split.ts`). A split held by a settlement (an
  active simplified settlement or a closed group settle-up, the same
  settlement lock every Splits write checks) is never removed with its
  entry: the dialog says it is settled and offers only Keep it in Splits,
  and the delete refuses `withLinkedSplit` for it as a whole (409
  `split_settlement_locked`). Deletes made by an import and Ask's paths keep
  their own behaviour
- a ledger entry has at most one active split expense (and a transfer at most
  one active settle-up). The database holds this with a partial unique index
  on `linked_transaction_id` where `deleted_at IS NULL`, so when two writes
  race (add to splits, match, restore, a Shared owner save) the later one is
  refused as a whole with the same "already linked" message the check before
  it gives
- adding an entry to splits, matching a split to it, deleting or restoring
  its split, editing the split's shares or payer in Splits, and a Shared owner
  entry save change how person views count the entry (share versus full
  amount, or which share), so each of those writes puts the entry's event
  month refresh marker in its own batch and refreshes the stored month totals
  after it. A Shared owner save writes the entry and its split in one batch
- changing the entry's amount moves the linked split expense with it in the
  same write: the split total becomes the new ledger amount and the shares are
  rebalanced by the split's stored basis (see `split expense share`). A
  cross-currency split keeps its own total and shares and only updates its home
  amount and FX rate
- every home-currency projection of a linked entry (the viewer share on
  Entries, Month actuals and charts, Summary, the stored person month totals)
  counts each person's share of the ledger amount. For a same-currency split
  that is the stored share. For a travel split it is the person's home share
  (see `split expense share`), never the split-currency share read as SGD: a
  JPY 10,000 split 50/50 on an SGD 93.01 row counts 46.50 for Tim and 46.51
  for Joyce, not 5,000.00
- a Shared owner save that rewrites the split follows the same currency rule:
  a travel split (recorded in its own currency, such as JPY, and matched to a
  home-currency card or bank row) keeps its currency and total, only its home
  amount and FX rate take the entry's amount, its group is checked against
  the split's own currency, and a new share basis divides the split's own
  total
- a split record links to one ledger row at a time: when the same split is
  matched to two rows at once, the later match is refused as a whole ("This
  split expense is unavailable or already linked.") and writes nothing, not
  even a month refresh
- the split mirrors the entry's event date (`transaction_date`, never the
  posted date), description and payer (the entry owner, else the account
  owner): these are copied when the entry is added to splits, and an entry edit
  copies a change to them in the same write while the split still holds the
  entry's previous value. A split value that already differs (edited in Splits,
  or recorded there before a bank match) is the split's own and is kept
- the split's category follows the entry by the same rule (owner decision,
  2 Dec 2026): when the entry's category changes (Entries, Ask's change or
  bulk recategorise and their Undo, a receipt match, a category rule applied
  to past entries, a purchase from another app) and its active split still
  has the entry's previous category, the split takes the new one in the
  same write. A split whose category was set separately keeps it, an
  archived split is left alone, and a statement-certified entry's split
  follows like any other (category is not a bank fact). In Entries the
  "Update connected split category?" question still asks: "Save only this"
  keeps the split's category, "Update both" sets it. Ask's change cards
  list the split's category (the Splits row) when it will move
- the split's note, group, share basis and travel-currency conversion are
  split-owned: an entry edit never changes them. The note is copied at
  creation and afterwards only through the explicit "update both" sync
  prompt. Changing the category in Splits changes only the split, unless
  the person chooses "Update both" there

Related but separate concepts:

- `ledger entry`
- `entry share`
- `split expense`
- `split expense share`

### Entries Totals Strip

The compact metrics row at the top of the Entries page. These labels are page
summary terms and should keep stable meanings across UI copy, docs, and
scenario tests.

Canonical terms:
- `entries totals strip`
- `spend`
- `transfer-out total`
- `outflow`

Definitions:
- `spend` means the total of expense rows less any `category offset`
  (paybacks and refunds under a spending category). It excludes transfer
  entries.
- `transfer-out total` means the gross sum of ledger entries where
  `entry_type = 'transfer'` and the transfer direction is out of the current
  account.
- `outflow` means `spend + transfer-out total` for the current filtered view.
  It exists so transfer-outs are visible without mixing them into category
  spending.

Person-view rule:
- when a person view weights shared entries to that person's ownership share,
  the Entries totals strip may show both the gross ledger amount and the
  weighted visible amount in parentheses, but the definition of each metric
  stays the same.

### Summary Range And Month Choice

What the `Summary` tab shows. It is one tab for two pages: the Summary page
and the Month page.

Canonical terms:
- `summary range`
- `month choice`
- `All months`

Definitions:
- `summary range` means the run of months the header picks (route params
  `summary_start` and `summary_end`, DTO `rangeMonths`). Without both
  bounds the Worker ends it at the route's `month`.
- `month choice` means either `All months` or one month of the summary
  range. `All months` is the Summary page (`/summary`); one month is the
  Month page for that month (`/month?month=YYYY-MM`). A month choice pins
  the summary range into the URL so it stays fixed while months change.
- `All months` is the UI label for the whole summary range (it replaced
  Spending mix's "Range overall" chip). The old `summary focus`
  (`summary_focus`) is retired.

### Lead View

How the Summary and Month lead reads a period: against the plan, or plainly
as money in and money out. A display preference, never data.

Canonical terms:
- `lead view`
- `Plan` (UI label; code `plan`)
- `Simple` (UI label; code `simple`)
- `earned`

Definitions:
- `Plan` is the lead as it was: the `money job` spend against its plan, the
  savings bar with its plan bar, the money jobs line, and the Income and
  Saved figures with their plan and target; on Summary, Plan vs actual.
- `Simple` is for a household that keeps no plan: `earned` (the period's
  income) and spent (the spend job's spending, the same figure as Plan's
  "Spent"), the same savings bar without its plan bar, and nothing about a
  plan; on Summary, "Earned vs spent" replaces Plan vs actual.
- The `month chart` is the column + line chart that opens Summary's
  month-by-month card (Simple's "Earned vs spent" and Plan's Intent
  vs Outcome) when a range has two or more months: per month an Earned and a
  Spent column, and a line that is Kept in Simple and Planned spending in
  Plan. It draws only recorded figures the card's list already shows and is
  never a forecast; with money hidden it is not drawn.
  Both views read one split of the period's money (`splitMoneyUse`), so
  they always agree. Month's plan tables stay in both views.
- `earned` is the UI word for the period's recorded income in the Simple
  view and the savings bar ("All you earned"). It is recorded money, never
  a forecast.
- The view is the whole page's mode on Summary and Month, not only the lead.
  In `Simple`, Summary keeps Spending mix, Accounts and Money insights
  (without the insights about the plan, `plan-signals.ts`); Month keeps its
  Spending mix, notes and accounts and shows `Money in` (what came in, one
  row per source) where the plan tables are, with "Plan this month" to go
  back to Plan. Entries, Splits and Ask do not change.
- The default is `Simple` for anyone who has never chosen, whether or not
  the period has a plan. A person's choice wins over the default and is one
  choice for both pages, set from the switch on the page or from Settings >
  Summary view (the same preference). It belongs to the signed-in
  login (the verified Cloudflare Access email): stored in `app_settings`
  under `viewer_preferences:` and a SHA-256 of the email (never the email),
  read back on the app shell (`leadView`). Without a login (the demo, local
  development) it is kept on the device (`monies-map:lead-view`), which is
  otherwise only a first-paint cache.

### Summary Card

One block of Summary under the top summary that a person can move or hide:
a display preference, never data (design.md "Arrange Summary").

Canonical terms:
- `summary card` (code: an id in `SUMMARY_CARD_IDS`)
- `Arrange cards` (desktop) and `Edit cards` (phone), the UI labels

Definitions:
- The registered summary cards are `insights` (Money insights), `subs`
  (Subscriptions and bills, which holds Coming up and Bank fees),
  `investments` (Investments), `taxreliefs` (Tax reliefs), `mix`
  (Spending mix), `plan` (Plan vs actual, or Earned vs spent in
  Simple) and `accounts` (Accounts). The top summary is not a
  summary card and always stays first.
- A person's order is one string ("insights,mix,subs,plan,-accounts", a
  leading "-" hides), kept per login in the viewer preferences and on the
  device without a login. An id it does not know is dropped; a card it does
  not name (one added later) shows in its usual place. Money insights can be
  moved but never hidden.
- Every card Summary draws must be registered
  (`tests/summary-card-registry.test.mjs`).

### Ask Page

The one page where a person adds an entry by hand, from a typed sentence or
from a receipt photo, and sees what changed since they last looked
(`/ask`; flow in `docs/flows/ask-flow.md`). Reached from the `Ask` tab (chat
mode), the Entries + button and the Splits receipt button (add mode) and the
Apple Pay Shortcut's link (a saved entry's card).

Canonical terms:
- `Ask page` (user-facing tab: `Ask`)
- `chat mode`: opened from the tab, with the `since you last looked` card
- `add mode`: opened to add one entry, with an `entry card` from the start
- `since you last looked`: the Summary check-in's headline for the view,
  read from data already loaded; never a fetch or AI call on open
- `To do` (was `reminders`): up to two (phone) or three (docked panel) short
  cards above `since you last looked` in chat mode, then `N more`, the
  muted waiting line, or `Nothing needs you`; see "Reminder"
- `chip row`: the one row of suggestion buttons above the composer
- `composer`: the message field, holding a `+` (take or choose a photo,
  or paste) and the mic, with the send (or Save) button beside it
- `voice input`: words spoken through the composer's mic, put in the
  message field for the person to check and send; never sent by itself.
  The browser's own speech recognition first; a `voice clip` (at most 30 s,
  written down by the transcribe route) only in a browser without one
- `conversation`: what has been said on Ask (the person's messages, the
  page's notes, answers, the entry card and the words typed but not sent),
  one per way in. Kept for the browser tab (`Ask conversation store`,
  sessionStorage, never photos or audio) until `New chat`
- `filter request`: a typed request such as "serene's shared groceries last
  month", read by the deterministic `filter reader` into an `Entries filter`
  (month, view, scope, search words, categories, wallets, entry type and an
  optional amount limit). Never a guess: what could mean two things becomes
  a `follow-up question` with chips
- `answer card`: an Ask answer to a filter request. Its total and count come
  from the Entries page DTO through the Entries page's own filtering, so
  `Open in Entries` shows the same rows and total
- `From Ask chip`: the chip on Entries naming the filters an answer set; it
  goes back to the conversation, and its ✕ clears those filters
- `money question`, `money answer` and `check before an answer`: see
  "Money Question"

### Ask Turn

One message in the Ask conversation read into exactly one `turn action`
(`POST /api/ask/turn`; `src/domain/ask-turn.ts`; `docs/flows/ask-flow.md`
"AI first"). AI understands, the app validates, rules are the offline
backup.

Canonical terms:
- `turn action`: what the model chose, one of `draft_entry`, `edit_draft`,
  `add_entry_to_splits`, `draft_split_expense`, `draft_settlement`,
  `plan_change`, `answer_question`, `search_entries`, `open_page`,
  `ask_clarification`, `cannot_help`, and Phase 2's changes to saved data:
  `edit_saved_entry`, `recategorise`, `edit_note`, `link_transfer`,
  `split_group`, `review_matches`, `set_payment_way`, `edit_category`,
  `link_plan`, `set_trip_event`, `add_usually_shared`, `describe_entry` (a
  few words about a quick payment, DOMAIN.md "Quick Entry"); and `look_up`,
  a read-only lookup (see "Ask Habit") the route runs before the real action
- `change card` (`AskChange`, `src/domain/ask-turn-actions.ts`): a Phase 2
  change as the page shows it: each row that changes before and after, the
  entries it touches (count and first rows), the existing commands it saves
  through (`ASK_CHANGE_PATHS` only) and its Undo where the command can take
  it back; a change over 10 entries needs the person's "Yes, change all N"
- `blocked`: what Ask never does (deleting entries, months or imports,
  importing or undoing an import, reconciling, accounts, people); the model
  can only name it, and Ask says why and opens the page that does it
- `turn context`: what the model reads with the message: the page, view,
  scope and month, the people in household order, wallet, category, split
  group and plan line names, and the `focus`. Names only: no account, card,
  phone or ID number and no amount from the household's records
- `focus`: what the message is about: the saved entry (the Apple Pay card,
  a card saved in this conversation, or a quick payment in the pad's words
  box, `words: true`; loaded by id from the household's own rows), the card
  being filled, the split group Ask was opened for, a
  Money insights line, or the Entries answer Ask showed last (its month,
  words and categories)
- `turn reply`: the validated action as the page shows it: an `Entry
  Draft`, a change to the card, a `split proposal`, a `settlement draft`, a
  `Plan Draft`, a `Money Question` (as one sentence the answer reader
  reads), an Entries filter, a page to open, a question back with at most
  4 chips, or a note
- `split proposal`: a saved expense onto Splits with its payer (the
  entry's own) and each person's share (percent, amount or all), every
  figure from the entry's amount; saved only by Add to Splits through
  `POST /api/splits/expenses/from-entry`
- `settlement draft`: a settle-up payment from one person to the other
  with the amount the person wrote; saved only by Record payment through
  `POST /api/splits/settlements/create`
- `rules backup`: AI off, over its allowance, failing or unusable: the
  page reads the message with the rule readers (plan request, money
  question, filter, entry draft), with a one-line note once per
  conversation

### Money Question

A free-form question about the household's money that is not a filter
request, answered on the Ask page from the figures the screens already
show (`POST /api/ai-assist/answer`; `docs/flows/ask-flow.md` "Money
questions"). Example: "why was August so expensive?" answers with
August's Actual spend against its plan, the change from July, the largest
categories and the biggest single costs, and chips to Entries and Month.

Canonical terms:
- `money question`: read by rules (`src/domain/ask-answer-intent.ts`) into
  one of nine `answer intents`: `spending` (why, or where the money went),
  `plan` (intent against outcome: how a month, or a period's months, went
  against the plan, "how did September go?", "did we stick to the plan in
  Q3?"), `compare` (two months),
  `biggest` (the largest expenses), `income`, `owed` (who owes whom on
  Splits), and the three `money job` answers: `invested`, `saved` (what
  was kept) and `spentVsEarned` (spending against what came in). Anything  was kept) and `spentVsEarned` (spending against what came in), and
  `usual` (see "Usual Level"). Anything
  else is unsupported and gets the "not answered" note; a question with an
  amount, or a biggest or income question naming a category or wallet,
  stays a filter request
- `period`: a quarter ("Q3") or a range of months ("from Oct 2025 to Sep
  2026", at most 12) that the plan, spending, income and money-job answers
  add up month by month
- `money answer`: the answer card. Lead (the figure asked about, with the
  plan bar when there is a plan), Support chips (the plan, the other month,
  the largest shares), the `wording` (one to three sentences) and Detail
  lines, plus `links` to Entries (an Entries filter), Month or Splits
- `facts`: the figures behind an answer, pure reads of the Month page DTO
  (Actual spend and Planned spend cards, the summary month's income, the
  Spending mix donut, the view's entries and plan rows) and the Splits page
  DTO seen by one person (open group balances and open settlement
  checkpoints)
- `check before an answer`: a high-confidence `skew candidate` that would
  change the facts, shown first with `Mark as settlement` (a settlement) or
  `Link as transfer` (an own-account move), and `It's real spending` (or
  income); the answer follows the person's choice
- `computed wording` and `AI wording`: the computed wording is always built;
  AI may phrase it from the facts only, and its text is shown only when
  every number and name in it is in the facts

Rules:
- the figures always come from the facts, never from AI
- skew first: spending, plan, compare, biggest and invested answers check
  spending skew, income answers income skew, saved and spentVsEarned
  either, and who owes whom any settlement candidate, for every month the
  answer covers
- a month with no entries is answered as such, never with another month
- resolving a check runs the candidate's suggested routes in order, from the
  person's tap; It's real spending writes nothing and is kept only in the
  conversation
- nothing about a question, its facts or its answer is stored on the server
- the plan answer speaks in the spend job's figures, as the Month and
  Summary lead do: spend without money moved to Investments or Savings,
  against the plan without the Savings target and the Investments rows
  (`splitMoneyUse`, `src/domain/money-jobs.ts`); the money-job answers
  read invested, kept, spending and each job's plan from the same split,
  with the Month page's `investmentMoves`. The invested answer lists the
  transfers into investment accounts with the entries filed under
  Investments, and says "Took out of investments" as its own line in a
  period that took more out than it put in
- the plan answer also carries its `outcome`: income received, Actual
  spend, Planned spend, the Savings target, money moved to Investments and
  Savings, the Investments plan rows and the transfers into and out of
  investment accounts (when there were any), the figures the Month and
  Summary savings bar splits and draws

### Usual Level

What a shop, a category, a person's spending or a whole month usually comes
to: the middle (median) of the 6 complete months before, within the months
the household tracks (`src/domain/ask-usual.ts`). Asked in Ask ("is Grab
more than usual?", the `usual` answer intent and turn topic).

Canonical terms:
- `usual level` ("usual"): an empty month counts as $0 for a category, a
  person or a month, and is left out for a shop. A shop seen in fewer than 3
  of the 6 months is `not a regular`: the size of a charge is compared.
- `verdict`: within 15% or $20 of usual is "about usual"; otherwise "more"
  or "less than usual by $X".
- `drivers`: what made the difference: a shop's largest charges above its
  usual charge; for a category or a month, the 3 shops or categories that
  rose most against their own usual (one not seen in the 6 months is "new
  this month").

Important distinctions:
- The model says only what was asked about, as written (`question.subject`,
  kept only when the person wrote it); the server resolves it (a category or
  person name first, then a shop by `payeeKey` among the view's entries of
  the last 7 months, then the month's spending) and works out every number.
  With an entry in focus, "is that more than usual?" is about its shop;
  with nothing named and nothing in focus Ask asks "More than usual for
  what?". A shop nobody paid is not answered.
- One range read of 7 months (two parallel statements), never a page build
  per month. With AI off the rules reader reads the same questions.

### What Changed

A month's spending against the month before, or (when the person says
"usual") against each category's usual month, by category and then by the
shops behind each category's difference (`src/domain/ask-changed.ts`; owner
approval 2026-11-10). The biggest increases first, then the biggest
decreases, at most 5 of each. Asked in Ask ("what changed this month?",
"why did we spend more in October?"; answer intent `changed`, turn topic
`what_changed` with the month as a word). The month in progress is compared
up to the same day of the month. Each row's amount is that month's entries
of its category, an openable figure (`changed` in `money-figures.ts`). It
looks back only.

### More Than Usual So Far

A month in progress compared like for like (`src/domain/usual-so-far.ts`):
spending up to today's day of the month against the same day-of-month point
of the last 6 months that have data (the 10th with earlier 10ths, never
whole months), averaged. A category is "more than usual" only when it is
more than 20% and more than $50 above that usual, with at least 2 months of
history. Summary's What Changed Card carries the "more than usual" mark for
such a category (it replaced the two Money insights lines, 2026-11-10), and
Ask's "Is Food more than usual this month?" uses the same engine and names
the shops behind it. It reports what has happened and never predicts.

### What Changed Card

Summary's "What changed" card (`src/domain/summary-changed.ts`;
owner decision 2026-11-10, built and released ahead of review, its wording
logged for review): the month so far against the same point last month (the
10th with the 10th, never a whole month), by category, from the same
same-day engine Ask's What Changed uses. Rows: the 3 categories that went up
most, then the 3 that went down most (a move is more than $20 and more than
15% of last month's point), each with the dollar difference ("Food, up
$240"); a category more than usual (above) carries a "more than usual" mark
and is added even outside those 3 (at most 2), so the card says everything
the retired Money insights lines said. Tapping a row opens the shops behind
the change (the 2 that moved the same way). Savings and Investments are
money put aside, not spending, and are left out. A quiet month has one line
and no rows. Shown only when the Summary range ends in the month in
progress; it follows the Summary scope (person and range end). Hidden money:
names only, A to Z, no amounts, no up or down, no mark. Every amount
(this month so far, last month at the same point, each shop's so far) is an
openable figure (`changed` in `money-figures.ts`) whose Entries total equals
it to the cent. Read after the first screen from `GET /api/summary-changed`;
no AI, no write. It never predicts and never says "safe to spend".

### Month Wrap-up

The Month page's "Wrap up" card (owner go-ahead 2026-11-14, built without a
mockup; `src/domain/month-wrap-up.ts`, `month-wrap-up-projection.ts`): a
checklist that helps close a month. Nothing is written, no AI, nothing
predicted. It shows for a month that has ended, or the month in progress in
its last 3 days (`MONTH_WRAP_UP_CONFIG.lastDaysOfMonth`), never for a future
month or a month with no entries, and follows the view and scope in force.
Every check reads an existing projection and adds no money rule of its own:
- What changed (information, not a check): the 3 biggest rows of the What
  Changed Card for the month (the whole month against the month before);
  "See all" opens that card for the month.
- Left in Other (blocker): the month's expenses in Other (no category).
- Foreign currency estimates (blocker): the month's estimates no statement
  has confirmed (`original_currency` set, still provisional).
- Statements imported (blocker): every active statement account in the view
  whose first statement is for this month or before has the month's (an
  account whose statements start later says nothing about the month; left
  out when no account counts, never "All N" for accounts never imported). A
  gap, where a later statement is in but this month's never was, is named
  as not brought in yet with Open Imports. The
  Import Inbox's expected statements are named with Open Imports; for a month
  that has ended, a statement the bank has not put out yet is named as "Not
  out from the bank yet" with no action (nothing to do but wait).
- Splits to settle (blocker): open settle-ups and group balances from
  records on or before the month's last day (read as To do reads them); the
  lines name what is owed right now (the Splits tile's balances). The
  month's entries the Usually Shared rule would put on Splits are a line
  under the row, never a blocker.
- Over plan (information): the category budgets over plan
  (`budgetLinesOverPlan`, the rule the "category over plan" insight reads;
  left out with no plan).
- Monthly note (information): written or not.
A blocker shows as a tick or a dashed circle; information has no mark and is
never counted ("October: 2 of 4 checks done" counts blockers only). Once the
month is done (see "Done Month") the card is one line, "October is wrapped
up", with no visit needed, and under it only the information still worth
saying (over plan, a note not written). Read from `GET /api/month-wrap-up`;
the plan and the note come from the Month page itself. Its Other and
estimates amounts are openable figures (`monthWrapUpFigureMinor`).

### Done Month

When a month is done (owner lever "the month closes itself", 2026-12-18;
`src/domain/month-done.ts`, `monthDoneState`): the one rule the Month
page's wrap-up and To do both read, so they can never disagree. A month is
done once it has ended and every blocker passes: statements imported, nothing
left in Other, no unconfirmed foreign currency estimate, nothing on Splits to
settle from the month. The month in progress is never done.

Other and estimates always count Direct + Shared, whatever scope the Month
page shows (To do has no scope), so a shared expense in Other keeps a
person's month open on both surfaces. The wrap-up's Other and estimates
rows keep the page's scope for their figure and Open in Entries (an
openable figure equals what View entries lists there, to the cent); when
the rule's Direct + Shared count differs, the row adds one line, "1 entry
with Direct + Shared" (estimates: "2 with Direct + Shared"), with no figure
or action of its own.

Why these are blockers and the rest are not: a blocker is something that
leaves the month's records unfinished (the bank's word is not in, an expense
has no category, an amount may still change, money between the two people
is still open). The monthly note is optional, spending over plan is a fact
about the month rather than something to fix, and "Usually shared, not on
Splits yet" is a suggestion the person may ignore, so none of them holds a
month open.

Derived, never stored: there is no "closed" flag or table. Nothing records
a month as closed, so an entry added to it later (a late refund in Other)
simply makes the month not done again until that check passes, and there is
nothing to reopen. "Marked done without a visit" is the wrap-up card's line
and To do's silence, both read from the data each time.

### Words Used

Fixed plain explanations of the bank and app words Ask's answers use
(`src/domain/ask-terms.ts`, approved 2026-11-10): usual, interest (finance
charge), annual fee (membership fee), foreign currency fee (FX fee,
conversion fee, DCC), late fee (late charge), fall-below fee and S&CC.

Canonical terms:
- `term`: one of them, found by its name or the words that mean it, never
  by a word inside a shop's name.
- `explain_term` (turn topic) and the `term` answer intent: "what's an
  annual fee?" answers with the explanation as written and, for a bank fee
  or S&CC, what the view paid for it this year (bank fees this year, after
  refunds, with the refunded amount named). No AI phrasing: the words are
  fixed.
- `Words used`: the explanation added under an answer that uses the term
  (the usual answer ends with what "usual" means). "Usual" is not answered
  on its own.

### Insight Question

"Ask about this" on a Money insights line: Ask is asked "Explain: <the
line>" and answers with the insight's own facts (`docs/flows/ask-flow.md`
"Insight questions"; `src/client/ask-insight-answer.js`).

Canonical terms:
- `basis` (`SignalBasis`, `src/domain/money-signals/types.ts`): what a
  signal is based on, given by its builder: `lines` (a plain label with an
  amount the signal already worked out, or a short text value such as a
  wallet, a month or a date), the `entries` behind it (their ids, or a
  month with a category, a wallet or an entry type), and the `month` or
  Splits `groupId` it is about. Every signal that can lead the check-in or
  sit under Also has one; trivia and the long view do not
- `insight question`: the line as it was shown, its think line, the
  signal's primary figure and its basis, with the view, scope and month
  the page was showing
- `insight answer`: the card built from that alone (no request): the line,
  the figure it is about, the think line, the basis lines, the entries
  (through the Entries page's own filter) and `links`: Open in Entries,
  then the kind's follow-ups
- `insight explanation`: optional AI words (`POST
  /api/ai-assist/insight-explain`), one to three sentences from the
  insight's own facts only, shown only when they pass the Ask answer check

Rules:
- a basis line is a figure the signal already computed, never a new one;
  the card never shows a figure the line's page could not
- no forecast and no safe-to-spend: the follow-ups are pages and the money
  questions Ask already answers (with their check before an answer)
- AI only on the person's tap; personal numbers (six or more digits,
  NRIC / FIN shapes) are removed before the prompt; nothing is stored but
  the allowance counter

### Plan Draft

A typed change to one month's plan, made on the Ask page and not saved
until the person taps Save plan (`POST /api/ai-assist/plan-draft`, saved
through `POST /api/month-plan/apply-changes`; `docs/flows/ask-flow.md`
"Planning by chat"). Example: "move $50 from Shopping to Groceries in
October" drafts both month plan rows before and after and the view's plan
totals.

Canonical terms:
- `plan request`: the typed text read by rules
  (`src/domain/plan-draft-reader.ts`) into a month, an optional month to
  copy, and operations: `set` a line, `change` a line by an amount, `move`
  an amount between two lines, `add` a line. A plan request the rules
  cannot read may be read by the optional AI into the same structure,
  kept only when its names, amounts and months are the request's own
- `plan line`: a `month plan row` the view can change (the rows Month
  shows for the view), named by its label; the user-facing word for one
  row of a month's plan
- `plan draft`: the request resolved against the month's rows
  (`src/domain/plan-draft.ts`): each changed line before and after, the
  view's `plan totals` (Planned income, Planned spend, Remaining budget, as
  the Month cards add them) before and after, the plan-balance warning, and
  the `plan changes` Save posts
- `plan changes`: updates (with the amount the line held when drafted),
  new lines and deletes for one month, written all or nothing
  (`applyMonthPlanChanges`); the save returns the changes that undo it
- `plan question`: which month, which line (a name that fits two lines) or
  whose new line; asked with chips, answered by sending the same request
  again with the answer

Rules:
- nothing is written until Save plan; Discard writes nothing; AI never
  writes and never supplies a figure
- a plan draft is saved with the Month editor's own row and split
  statements, all its lines in one batch; a line changed since the draft
  refuses the whole save
- no month named means a question, never a guess; a line never goes below
  zero
- copying a month copies the view's lines; a line the target month already
  has takes the copied amount, the target month's other lines stay
- nothing about a plan request or draft is stored on the server

### Entry Card

One new ledger entry being put together on the Ask page before it is saved
(`src/client/ask-card-model.js`). It is not a ledger entry until the person
taps Save, which posts it through the same create path as the Entries
composer; an `entry draft` read from a sentence and a `receipt read` from a
photo only fill it in.

Canonical terms:
- `entry card`, with a `variant`: `expense`, `income` or `transfer`
- `filled in`: a field the sentence, a category rule, AI or the receipt
  supplied (marked with a dot until edited by hand)
- `question`: a structured follow-up a reader asked (which card, which day,
  how much in the card's currency); the client words it as chips
- `Splits switch`: share an expense with the other person on Splits, the
  composer's `Add to Splits` step
- `saved card`: the card after Save, with `Undo` (the existing delete
  routes)
- `client id`: the card's stable id, sent as the entry's external
  reference (`ask:<id>`), so saving the same card twice makes one entry

Rules:
- A transfer card posts one transfer entry (its From side, or its To side
  when turned round); the other wallet is shown for the later transfer
  match, not posted.
- Nothing about the conversation, sentence, photo, voice clip or spoken
  words is stored.
- A card saved again with the same client id (after a reload during its
  save) resolves to the entry already made; a new card, and the card Undo
  gives back, get a new id.
- What the card shows is what is saved (Ask audit 2): an expense is on
  Splits exactly when the Splits switch is on, and owner Shared turns it
  on. On Splits it is saved as one Shared entry with its split, in the
  chosen split group, with each person's share as the card lists it, in one
  batch. Undo removes the entry and that split together.

### Money Tone

How a displayed amount reads by its direction or outcome, decided in
`src/domain/money-tone.ts` and carried as `tone` on metric cards,
`balanceTone` on split group pills and `viewerTone` on split activity.

Canonical terms:
- `money tone`: one of `in`, `short`, `plan`, `caution`, `out`, `neutral`

Definitions:
- `in` means money in or a good outcome (income, a refund, received, owed to
  you, on or under plan, savings made, a matched statement).
- `short` means a deficit, over plan, income still to come, a debt you owe,
  or a statement that is off.
- `plan` means an intention: planned income, planned spend, a savings target.
- `caution` means something needs a check.
- `out` means an ordinary outflow; spending is not `short` by itself.
- `neutral` means transfers, zero and counts.

A money tone is presentation of a figure, never a figure itself: it does not
change totals, and hidden money shows every tone as `neutral`.

A category's `colorHex` is shown through the category palette
(`src/domain/category-palette.ts`): a stored former colour appears as its
calm counterpart; the stored value is not rewritten.

### Transfer Group

A linkage record that pairs related transfer ledger entries across accounts.
The group models the relationship; the money movement facts still live on the
entries themselves.

Storage:
- `transfer_groups`

Relationships:
- belongs to one `household`
- has many `ledger entries`, usually two matched transfer entries

An investment statement import can create a group itself: its contribution
and the bank's GIRO row that paid it, in the import's own batch, recorded in
`import_transfer_links` so the import's rollback dissolves the group and puts
the bank row back as it was (see "Investment Statement Value").

Any import can also link a `clear transfer pair` (see "Ledger Check-up") with
one side in its file and the other already in the ledger: a card statement's
payment received and the bank's bill payment, or the other way round (owner
approval, 2026-12-02; user-facing "card payments", "N pairs will link"). The
preview runs Check my books' own rule (`findClearTransferPairs`) over the
check-up's transfer read with the file's rows added (every row the commit
saves is a possible match, and so is every unlinked ledger entry of the same
amount within the week of a file row), and sets `transferMatch` with basis
`clear_pair` on the row (`src/domain/import-clear-pairs.ts`). The pairs are
offered ticked; an unticked one (`transferMatchDeclined`, raw row key
`leaveUnlinked` on a refreshed preview) is left as it is. The person's Commit
is the Save: the ticked pairs are linked in the import's own batch with the
same `import_transfer_links` record, so the rollback unlinks them. The commit
checks each one again (the other side still an unlinked transfer of the same
amount on the opposite side and another account, within 7 days) and refuses
the whole import before writing if one changed. Two rows of the same file are
never linked here (both are new); they wait for Check my books.

### Transfer Purpose

What a transfer from one person of the household to another pays for: a
spending category, such as Home for Tim's monthly $450 to Joyce's account,
from which the bank takes the house loan (owner decision, 2026-10-20,
"option 2"; `docs/proposals/transfer-purpose.md`).

Canonical term:
- `transfer purpose` (UI: "What is this for?")

Storage:
- on the sending `transfer entry` (direction `out`):
  `transactions.transfer_purpose_category_id`,
  `transfer_purpose_person_id` (the person the money went to) and
  `transfer_purpose_source` (`person`, or `remembered` when set like last
  month). NULL on every other row. It is on the entry, not the `transfer
  group`, so both people's figures are dated by the sending entry and still
  add up when the other side lands in another month or is never imported.

Rules (`src/domain/transfer-purpose.ts`, `readEntryForPerson`):
- The household view is unchanged: the entry stays a transfer and adds
  nothing to spending or income.
- In the sender's view the entry reads as their expense in the purpose
  category at its full amount: Spent, category totals, Spending mix, the
  spend money job, budget lines, and a dated plan line it is linked to (a
  `plan-entry link` may name a transfer out that has a purpose).
- In the receiver's view the same entry reads as a payback in that category
  (a `category offset`, also under Loans): it lowers their spending there
  by the amount and is never income. A category may show $0 when the
  contribution is more than that month's spending there; totals are not
  clamped.
- Both readings are direct money (Direct and Direct + Shared,
  never Shared). For each category and month the people's views add up to
  the household's to the cent; the stored person month totals follow.
- A purpose counts only on a transfer out with an owner, to another person,
  not on Splits. It is refused (plain words) for a move between one
  person's own accounts, a receiving side with no owner, an unlinked
  transfer with no receiver, an investment account on either side, two
  currencies, an entry on Splits, and a settle-up (either side linked to a
  split settlement or matched to a settlement checkpoint). A settle-up
  match is refused while a purpose is set. Purpose categories are spending
  categories and Loans, never Transfer, Savings, Investments, Other or
  income.
- Linking the pair makes the receiver the other side's owner; a link to the
  sender's own account clears it. A write that makes the entry stop being a
  transfer out to someone else clears it in the same batch.
- Learning (owner decision, 2026-10-26, "same receiver, ignore the bank's
  wording"): a repeat transfer is the same sending account, the same
  receiving person (and receiving account when both sides know it), the same
  amount to the cent and the same currency within 100 days; the description
  is ignored. A new transfer out (import commit, manual add, Shortcut) whose
  receiver is known (its pair is matched) gets the purpose of the newest
  earlier repeat that has one, marked `remembered` ("Set like last month",
  with Undo). When earlier purposes disagree the newest wins. An earlier
  repeat the person cleared by hand (Undo, "Just a transfer"; an
  `transfer_purpose_cleared` audit event) stops the chain, and that
  transfer is never given a purpose again; one that was merely never tagged
  is skipped. A different amount, receiver or currency never carries over.
  Until the receiver is known the old rule applies (same account, amount and
  description, digits ignored), and it is tried again the moment the pair is
  first matched (the link route, and an import that matches an earlier
  entry). It is applied at those moments only, never when an entry opens, and
  existing rows are not changed. Deterministic, no AI. Linking many clear
  pairs at once ("Link these N clear pairs", see "Ledger Check-up") is the
  same moment: the pairs' purposes are learned after the batch in date order
  (oldest sending side first, ties by id), and each pair that earns one counts
  as an earlier repeat for the pairs after it, exactly as if they had been
  linked one at a time.

Code:
- `src/domain/transfer-purpose.ts` (reading, refusals; shared with the
  browser), `src/domain/app-repository-transfer-purpose.ts` (commands,
  learning), `src/domain/transfer-purpose-links.ts` (statements other
  commands put in their own batch)
- `POST /api/transfers/purpose` `{ entryId, categoryName | null }`
- `EntryDto.transferPurpose` (`TransferPurposeDto`), only on such entries
- `src/client/entry-transfer-purpose-row.jsx`

### Split Workspace

The shared-expense settle-up subsystem. It is intentionally separate from the
household ledger so collaborative expense tracking does not distort imported
bank facts.

This is a conceptual subsystem, not a single table.

Core records:
- `split groups`
- `split batches`
- `split expenses`
- `split settlements`

Record ids: new split workspace records (groups, batches, expenses,
settle-ups, settlement checkpoints, history events) get
`<kind>-<creation time in ms>-<uuid>`, so two made in the same millisecond
never collide and ids of one kind still sort by creation time. Older
`<kind>-<ms>` ids and seeded names stay valid.

### Split Group

A named shared-expense context such as a trip, event, or household bucket.
Not the same as a Trip or Event: a split group says who owes whom; a trip or
event says what something cost (see Trip or Event).

Storage:
- `split_groups`

Relationships:
- belongs to one `household`
- has many `split batches`
- has many `split expenses`
- has many `split settlements`

### Trip or Event

A named set of entries such as "Seoul trip", "Mum's 70th" or "New flat",
across categories, people and months, so the household can see what it
cost (owner decision, 2026-11-10; `src/domain/trip-events.ts`). The list is
"Trips & events"; a row's chip shows only the trip's name, never the words
"Trip or event".

Not the same as a Split Group: a split group is about who owes whom (its
expenses can be cash that never reaches Entries, and many groups are
ongoing), while a trip or event is about what something cost the household,
including spending nobody splits. The two can be linked (`split_group_id`):
adding an entry to the linked split group's splits also puts it on the trip
(owner decision 3 = A, "Follow it"), unless the entry is already on another
trip (it is never moved) or the trip is put away. That is a second
all-or-nothing command run after the split command saved
(`followSplitGroupTripEvent`): if it cannot run, the split stays saved and the
entry is on no trip; the Entries page says "Also put on Seoul trip" with Undo.
The linked group's cash expenses (no entry) are not entries, so a trip's
Spent leaves them out; its trip view names them in one line ("Also ₩96,000
cash on Seoul trip splits, not in Entries").

A trip made in the New sheet can be given "Its own Splits group" (on by
default for a new trip in a household of two people): the trip and a group of
its name, in the home currency, are made in one all-or-nothing batch through
the same save command the assistant intake uses (`ownSplitsGroup`; refused
when an existing group is also chosen), and the Trips & events list names the
group a trip follows ("Splits: Japan trip"). When a group already has the
typed name the sheet is never a dead end: the chooser switches to that group
and says so ("There is already a Splits group called {name}, so this trip
will use it."), with "Make a separate one", which makes a group named with
the trip's month and year (`ownSplitsGroup: "separate"`; the save answers 409
`group_exists` with the group when the list had not shown it).

A second one of the same name (`distinctTripEventName`, src/domain/
trip-events.ts): "Spring trip (Mar 2031)", then "Spring trip (Mar 2031) 2".
Used for a second trip a sending app makes deliberately (`allowSecond`) and
for a trip's own Splits group when a group of its name is already there.

Canonical terms:
- `trip or event`: a name, an icon and optional dates and currency. Dates and
  currency only help suggest entries ("Now" in the picker, the dashed
  suggestion chip, the review list) and never decide what is counted: only
  the entries put on it count, so flights booked months before belong too
- `on a trip`: an entry is on at most one trip or event, so the trips'
  totals never count the same dollar twice
- `put away`: hidden from the picker and the list, nothing deleted
- `delete`: the links come off and the entries stay as they are; Undo brings
  the trip and its entries back
- `Spent` (on a trip): the Entries Spent rule over the trip's entries in the
  page's view and scope (Money Figure, `tripEventFigures`); the person pills,
  While away + Before you went, the category bars and the days are slices of
  it and add up to it
- `trip view`: Entries with `entry_trip`, every entry on the trip across its
  months

Rules:
- one change puts at most 200 entries on (or off), all or nothing, with one
  audit event holding each entry's trip before and after; Undo reads it back
- a statement-certified entry can still be put on a trip: nothing about its
  bank facts changes
- an entry replaced by a correction (a wrong-card Apple Pay copy, a
  statement's second copy) hands its trip to the entry that stays; an
  estimate paired with its bank row keeps its id and so its trip
- nothing joins a trip by itself; a suggestion needs a tap (the one
  exception is the linked split group's follow rule above, which runs on the
  person's own Add to splits)
- Ask (`set_trip_event`, docs/flows/ask-flow.md "Trips and events"): the
  model names the trip as written and which entries as said; the app finds
  both and shows a change card, each entry before and after, saved with
  the person's Save as `added_by` `ask`, with Undo ("Yes, put all N" over
  ten, refused over 200). "How much was the Seoul trip?" is answered from
  the trip view's own Spent. Not part of Ask's safe set

Suggestions (`src/domain/trip-event-suggestions.ts`; owner decision 4 = A):
- `review list` ("Everything from these dates"): a trip's likely entries,
  grouped and ticked by the server. `Paid in won` (the trip's currency):
  entries in its dates whose kept Wallet amount is in that currency
  (`original_currency`, a Foreign Currency Estimate) or whose bank line
  prints it ("KRW 142,000"), ticked. `On <group> splits`: entries linked to
  the trip's split group, whatever their date (a deposit paid before), ticked.
  `Also in these dates, in dollars` (or "In these dates" for a trip with no
  currency): the rest of its days, not ticked. Each entry is in one group,
  in that order. Home bills (an entry in a Home, Rent, Bills, Utilities,
  Loans, Insurance or Subscriptions category) are never ticked and named
  in one line. Entries already on this trip or on another trip are left
  out. Only expenses are listed. The person ticks and taps "Add N entries"
  (saved as `suggestion`, one change, Undo); over 200 is refused.
- `Booked before you went?`: a search by words (description or note) over
  the 12 months before the first day, skipping the trip's own days.
- The New sheet's preview reads the same list for the draft before it is
  saved ("37 entries look like part of it. ...").
- `dashed chip` ("Seoul trip?"): an Apple Pay or Shortcut entry on no trip
  gets it when all hold: a trip with a currency (not the home SGD), not put
  away, is on today, the entry's date is in its dates, and the entry was
  paid in that currency or its wallet's last 3 other entries are on that
  trip. One tap puts it on (`suggestion`), with Undo. It never applies by
  itself; Ask's safe set does not change.

Trip page (owner approved 2026-11-14, built without a mockup; design.md
"Trip page"): one trip or event on a page of its own, `/trips/<id>`, what it
cost the household. Read-only, no AI.
- `trip page`: the household's money, whole amounts, every entry on the
  trip, whatever view the app is in. Its figures are one rule
  (`tripPageFigures`, money-figures.ts) over the trip's entries grouped in
  SQL by day, category, kind and who paid: `Spent` is the Entries Spent rule
  (an expense adds, a payback in a spending category takes away; transfers
  and other money in count nothing), and the days, the categories and the
  people who paid are each slices that add up to it. Each figure's View
  entries opens the trip view in the household view, whose Spent lead is
  the figure to the cent
- dates: the trip's own first and last day; a trip without dates shows its
  entries' first and last day
- `who paid`: each entry's owner (`transactions.owner_person_id`), the
  person whose card or account it came from; an entry with no owner is
  "Shared". Not the same as a person's share (the trip view's person pills)
- `readable name`: an entry shows the first line of its note when it has
  one (the owner writes "what and where" there), else its description
- `still owed`: shown only when the trip follows a split group or any of its
  entries is on Splits. Each of the trip's entries on Splits whose split is
  not settled (its batch is open and no active settle-up covers it); every
  share someone other than the split's payer carries is owed to the payer,
  in the ledger's money (the same conversion every projection uses), and
  two people's debts to each other cancel. Cash on the linked group (no
  entry) and settle-ups not yet closing a batch are not counted: it is the
  trip's entries only
- an entry still a Foreign Currency Estimate (a Wallet amount in another
  currency, no statement yet) wears the butter "Estimate" chip and shows its
  Wallet amount; the header counts them
- `biggest spending`: the five largest expenses
- `how firm the total is` (owner approved 2026-11-22): Spent in up to three
  parts by what the app knows about each entry (`TripFirmness`,
  `tripPageFigures` byFirmness): `confirmed` ("Confirmed by the bank") is
  statement-certified (Bank Certification Status); `estimate` ("Estimated")
  is still a Foreign Currency Estimate; `waiting` ("Not on a statement
  yet") is every other entry, recorded in its account's own money (Apple
  Pay, a bank alert, an activity export, a cash or hand-made entry). Only
  parts with entries show; a payback takes from its own part, so the parts
  add up to Spent to the cent, and each is a trip figure (View entries opens
  the household's trip view narrowed by `entry_id`). Whole amounts: a
  person's share of an entry on Splits is as firm as the entry, so shares
  never move money between parts (the trip view in a person's view counts
  shares; the page does not). `payments with no amount yet`: waiting taps
  (Waiting Tap) still waiting, not yet put away, whose day is in the trip's
  own dates (a trip without dates has none). They are not entries, so they
  are a count beside the parts, never a zero inside a sum
- `needs a look` (owner approved 2026-11-22; `tripNeedsLook`, thresholds in
  `trip-needs-look-config.ts`): a short list of the trip's real doubts, one
  line each, by fixed rules, no AI: a payment with no amount yet once the
  10-minute second-tap window has passed; a foreign currency estimate more
  than 40 days old that no statement confirmed; an expense nobody owns
  ("Shared") from an account that is not joint and not on Splits; an entry
  on Splits with no group when the trip follows one; an expense in Other;
  two expenses on the same day for the same amount at a similar shop
  (`isSimilarShop`: the same words, or the wrong-card duplicate's strong
  merchant match), unless the bank confirmed both. One line an entry (the
  first reason in that order), at most 50; not shown at all when empty.
  Nothing to dismiss: a line goes when its cause is fixed
- a trip that is not this household's, or gone, reads as gone (no figure)

Storage:
- `trip_events` (additive; every reader tolerates it missing)
- `trip_event_entries` (one row per entry, `transaction_id` primary key;
  `added_by` is `person`, `ask`, `ask_auto` or `suggestion`)

Code:
- `src/domain/trip-events.ts` (rules), `src/domain/app-repository-trip-events.ts`
  (storage, all-or-nothing commands, Undo, the carry through corrections)
- `src/server/trip-events-route.ts` (`/api/trip-events`, `/save`,
  `/entries/set`, `/put-away`, `/delete`, `/undo`; the reads
  `/suggestions`, `/search`, `/new-defaults`)
- `src/domain/trip-event-suggestions.ts` (the review list's groups and
  ticks, home bills, the dashed chip rule, a New sheet's defaults)
- `src/domain/trip-page.ts` (readable name, open estimate, still owed),
  `src/domain/trip-page-projection.ts` (the page's grouped read, a day's
  entries) behind `GET /api/trip-page?trip=<id>[&day=YYYY-MM-DD]`

### Split Batch

An optional archival or time-boxing container inside a split group. It allows
split activity to be grouped into open and closed periods.

Storage:
- `split_batches`

Relationships:
- belongs to one `household`
- may belong to one `split group`
- has many `split expenses`
- has many `split settlements`

A group settlement closes only the selected group's current batch. It does not
create a simplified settlement checkpoint or change another group's balance.

Rules:
- a closed batch is settled group activity: its expenses and settle-ups, the
  closing settle-up included, left the group balance because the settle-up
  paid them off. The settlement lock (under Settlement Checkpoint) applies to
  them while the batch stays closed, the same way as to a record in an active
  simplified settlement: amount, currency, shares, payer, date and group are
  kept, and the record cannot be deleted. A refusal names the batch
  (`split_settlement_locked` with `batchId`, HTTP 409)
- `Undo settle-up` (reopen the batch) is the one way to release them, offered
  next to the refusal and in the archived batch view. It keeps the settle-up
  (a real payment, maybe bank linked) as open activity and records a history
  event on it; the batch's records count in the group balance again. A group
  keeps one open batch, so when a newer batch is already open the reopened
  records join it and the next settle-up closes them together. Deleting the
  settle-up, or correcting it, is then an ordinary edit: editing a settle-up
  that stays in its group never closes its batch again; only moving it to
  another group settles that group's current batch
- a shared entry save that the lock allows keeps its linked split in its
  batch; it never moves a settled split back into the open balance

### Split Expense

A shared-expense record in the split workspace. It represents who paid, what
was paid, and how the cost should be shared. It may optionally link back to a
ledger entry, but it is not itself a ledger entry.

Storage:
- `split_expenses`

Relationships:
- belongs to one `household`
- may belong to one `split group`
- may belong to one `split batch`
- belongs to one `person` as payer
- may belong to one `category`
- has many `split expense shares`
- may link to one `ledger entry`

### Split Payer

Who paid a ledger entry when it is put on Splits (owner decision
2026-11-18, Ask audit B28; `src/domain/split-payer.ts`). A wallet that
belongs to one person means that person paid, whoever the entry is for: a
dinner of Joyce's on Tim's card was paid by Tim. A joint wallet, or one with
no owner, keeps the entry's owner. A payer the person names on Ask's card
wins. Used by Add to Splits from Ask and from Entries
(`createSplitExpenseFromEntryRecord`), by Ask's focus, and, one entry at a
time, by the picked-rows bar and Usually shared (`addEntriesToSplitsRecord`),
by the picked-rows bar's wording (`splitsPlanFor` names the payer by the same
function; rows with different payers name no one: "The one who didn't pay owes it all", "All on the one who paid"),
and by Ask's habits (a habit holds the payer's own share, learned and applied
with the payer this rule picks, so a habit learned from Tim paying does not
speak for an entry on Joyce's own card). Usually shared keeps the usual split
as the owner's habit ("Tim 70% and Joyce 30%") and converts it to the payer's
share for the command; its shop card names who paid. A split already saved
keeps its payer.

### Split Expense Share

An allocation of a split expense across participating people. This is the split
workspace equivalent of an entry split.

Storage:
- `split_expense_shares`

Rounding rule:
- percentage-based shares are stored as exact minor-unit amounts
- when the ideal split contains a half-cent, the app uses a deterministic
  balancing remainder by default, and the split editor can explicitly assign the
  odd cent to either person when matching an external split record
- the stored share amounts must always add exactly to the split expense total
- when the linked ledger entry's amount changes, the shares follow the new
  total by their stored `ratio_basis_points` with the same floor and balancing
  remainder. The split does not store whether a share was entered as a
  percentage or an exact amount, so an exact-amount share becomes the same
  proportion of the new total. An even split whose odd cent was assigned to one
  person (a stored 4999/5001 ratio) stays an even 5000/5000 split. An edit that
  keeps the amount leaves the shares, including an assigned odd cent, alone.
  When the split is settled (an active settlement checkpoint or a closed
  group batch) the amount edit is refused instead (see the settlement lock
  under Settlement Checkpoint)
- a shared entry save sends the split's stored first-share ratio back as its
  basis. That ratio is rounded (a 10.01 split 5.00/5.01 is stored as 4995,
  which floors back to 4.99), so a shared save that keeps the amount,
  currency and stored basis keeps the stored shares to the cent; only a
  different basis (or amount) rebuilds them. The settlement lock compares the
  same plan, so an unchanged shared save of a settled split is allowed and a
  real share change is still refused. For a travel split the plan is in the
  split's own currency and total, so an unchanged shared save of a settled
  travel split is allowed too

Home share of a travel split:
- a travel split's shares are in its own currency; its linked ledger entry is
  in the home currency (SGD). A person's `home share` is what that person's
  share would be if the split's total followed the ledger amount, exactly as a
  same-currency split's shares do: the stored basis applied to the ledger
  amount with the same floor and balancing remainder, in split-share people
  order (`homeCurrencyShareAmounts`, built on `rebalanceSplitSharesForTotal`).
  An even split stays even and the home shares always add up to the ledger
  amount
- the ledger amount, not the stored FX rate, is the source: the rate is
  rounded to basis points and would not add back up to the ledger row, while
  the ledger amount is the bank fact the home amount already follows
- the home share is a projection only. It is computed when the entry is
  read (`app-repository-entries.ts`), shared by every projection through the
  entry's `linkedSplitShares`, and never stored. The split keeps its own
  currency, total and shares, and its balances and settlements stay in the
  split currency
- an unlinked travel split has no ledger amount and no home share; it counts
  only in Splits, in its own currency

Split currency in charts:
- the Splits category donut charts one group's open expenses (see "Group
  Spend (open period)"), in that group's own currency. It is built on the
  page from the page's activity, so a yen group never charts dollars and a
  group never charts another group's expenses. Converting per group to SGD
  is not possible, because a cash travel expense has no FX evidence

Relationships:
- belongs to one `split expense`
- belongs to one `person`

### Split Settlement

A record that one person settled an amount with another person inside the split
workspace. It may optionally link to a ledger entry that carried the payment.

Storage:
- `split_settlements`

Relationships:
- belongs to one `household`
- may belong to one `split group`
- may belong to one `split batch`
- has one `from person`
- has one `to person`
- may link to one `ledger entry`

Rules:
- a settle-up payment closes its group's current batch only when nothing is
  owed either way after it (Ask audit B9). A payment more or less than what
  is owed is recorded and the rest stays open, owed the right way round
  ($50 paid on $48 owed leaves $2 owed back), never a group shown as
  settled with money gone. The payment and the close are one batch.
- a payment sent with a request id (Ask's Record payment, audit B26) takes
  its id from it (`split-settlement-request-<id>`), so the same request
  twice records one payment; the same id with other facts is refused. Its
  history line (`split_settlement_created`) is in the same batch.

### Group Spend (open period)

The spend a group's lead card shows is the spend of its open period, not of
everything ever recorded: the group's live expenses that no settle-up has
covered. An expense is covered when it is in a closed batch (Settle up) or
in a settlement checkpoint whose status is not `reopened` or `voided`
(`open`, `partially_matched`, `matched` and `internally_offset` all cover
their items, the same rule as the settlement lock below). It is the same open
set the entry count under the group's name and the group balance describe
(`settlementStatus` of the activity item; `splits-projection.ts`). The amount
is the expense total in the group's own currency, never converted. Deleted
expenses are never counted. A reopened or voided checkpoint puts its
expenses back into the open period. The chip says "Spent since last
settle-up" once any record of the group was ever settled and "Group spend"
while the group never was.

Every Splits figure for a group reads this one set
(`src/domain/split-open-period.ts`; `summariseOpenPeriod`):

- the lead chip, the entry count, the balance and the household lead figure
  (named by the chip's words: "Spent since last settle-up" or "Group spend");
- the category donut, built from the same activity the chip adds up (search
  narrows both). Everyone's view charts the full expense amounts, so its
  centre equals the chip ("Since last settle-up" or "Group spend"). A person
  view charts that person's own share of each expense, whoever paid, and says
  so: "Your share since last settle-up" or "Your share" while never settled,
  so its centre cannot be read as the chip's figure. A person's donut has two
  modes, chosen with a switch on the card and kept per device: **Your share**
  (the default, as above) and **Whole group**, each category's full amount of
  the same open expenses, whose centre equals the chip to the cent and uses
  the chip's words ("Since last settle-up" or "Group spend"). For each
  category, the people's own shares add up to the Whole group amount. The
  everyone reading has only the whole-group chart and no switch;
- the money insight "You paid for N% of shared costs": only open expenses
  count, over the last 3 months of the open period, or "since the last
  settle-up" (a group never settled: "in this group"), so its total is the
  chip's figure or a stated slice of it;
- Ask's group balances (`get_split_balances`, who owes whom) are open
  balances already;
- the Splits activity list shows only the open set. The records a settlement
  checkpoint covers sit in one collapsed section per checkpoint at the end of
  the list (`partitionActivityBySettlement`), headed "Settled up on 27 Aug ·
  287 entries · $28,823.06": this group's covered records and their expense
  total in the group's currency ("Simplified on <date>" while an `open` or
  `partially_matched` checkpoint is not marked paid). A closed batch's
  records stay in Archived batches, which lists the settlements too.
  The Splits page sends each such section as a **settled section summary**
  (checkpoint, group, settlement date, paid or not, entry count, expense
  total, currency) and never its records: the rows load when the section is
  opened, a search looks inside the sections on the server with the page's
  own search rule, and a link to a settled expense reads its section first
  (`/api/splits/settled-rows`, `/api/splits/settled-search`;
  docs/flows/splits-flow.md, "Settled sections load on demand").

The Just for fun lines about a group (the trip in numbers, what shared costs
add up to, the busiest day and the rest) are deliberately about the whole
group, settled or not. Once anything in the group was settled each says so:
"... (settled or not, since 2 Apr)", with the day of the first cost (and
its year when that is not this year). A group
never settled has one set and says nothing extra. These lines are never
forecasts and never promise anything. Because the page no longer holds a
settled section's records, a group with one comes with its **group facts**
(`src/domain/split-group-facts.ts`): the whole group's counts the lines read
(how many expenses, their total in the group's currency, the busiest day,
weekday and month, the priciest, smallest named, first and latest cost, the
repeated name, the categories, payment ways, currencies and settle-ups),
counted in SQL on the server (`split-settled-history.ts`) by the same rules
the lines always used. A group with nothing settled is counted on the page
from its records.

### Split Match Suggestion

For an unlinked split expense, the Splits match review suggests at most one
imported bank row (`findBestSplitExpenseMatch`, `split-matching.ts`; read by
`loadSplitMatchCandidates`). Best first:

1. a row with the exact amount, within a day of the date, that also shares a
   description word (confidence High);
2. a row with the exact amount within a day of the date and no shared word,
   only when it is the one such row (two equal rows are a tie and suggest
   nothing). The card reads "Same amount and date as this split expense". A
   foreign-currency expense compares its home amount with a home-currency row
   and, like the linker, needs a card or bank expense awaiting its statement;
   the row must be on the payer's own account or a shared one (an owner on
   another person's account is not offered by amount and date alone);
3. a word match a few cents or days off, as before.

Only expense rows are candidates (never a transfer or income row). A row any
other split expense, settlement or settlement checkpoint already holds is
never offered, because linking it is refused ("already linked"). A suggestion
never links by itself: the person confirms with Match, as before.

A settled record gets no suggestion (owner approved, 2026-10-20). A record
an active settlement checkpoint covers (any status but reopened or voided)
is locked in a collapsed settled section and is never suggested a bank row,
in the Matches review, its count, the Imports count or Ask. Reopening or
voiding the checkpoint brings its records back. A closed batch's records
are still suggested: Settle up files its own settle-up record in the
batch it closes, and that record waits for the transfer that pays it.

### Settlement Checkpoint

A person-level snapshot that simplifies open balances across multiple split
groups. It records the exact split records included in the simplification and
can be internally offset, matched to one real transfer, partially matched, or
reopened. A paid confirmation records that the people completed the repayment,
but it does not create, certify, or match a ledger transfer. Its membership is
record-based, not date-based, so a late or backdated split remains part of the
next open batch.

Storage:
- `split_settlement_checkpoints`
- `split_settlement_checkpoint_items`

Rules:
- a `settlement payment candidate` is the recorded payment between the two
  people for exactly what an open checkpoint still needs, within 14 days
  after it and not yet matched (the payer's entry, then the receiver's).
  The Splits check-in offers it as a To do; matching it is still the user's
  step (`paymentCandidate` on the checkpoint DTO)
- a paid confirmation moves an unmatched checkpoint to follow-up, not to a
  bank-matched state
- a later bank match remains required before the payment has ledger evidence
- undoing paid confirmation returns the same checkpoint to the active workspace
  without releasing its included rows
- settlement lock: while a checkpoint is active (any status except `reopened`
  or `voided`, paid or not), each included expense or settle-up keeps the
  facts the settled amount was computed from: amount, currency, shares, payer
  (from and to for a settle-up), date and group, and it cannot be deleted. A
  command that would change one is refused before its first write, as a
  whole, with `split_settlement_locked` (HTTP 409) naming the checkpoint:
  Splits edit and delete, and a ledger entry save whose linked split would
  follow (the amount follow-up, or a shared save that rewrites the split).
  Description, category, note, payment method and bank links stay editable.
  The same lock holds the records of a closed group batch (see Split Batch),
  released by `Undo settle-up`; a record in both is named by its checkpoint,
  the later step
- the only way to release locked rows is an explicit `Undo simplification`
  (reopen), offered next to the refusal. An edit never reopens a checkpoint by
  itself and a checkpoint is never left out of step with its rows: reopening
  releases every included row and may undo a paid or bank-matched
  settlement, which is too consequential to happen as a side effect of
  editing one row (the same reason paid confirmation and bank matching are
  explicit steps, and undoing paid refuses while a bank match exists)
- import rollback does not change a locked row's facts (checkpoint or closed
  batch): removing a linked entry only clears the split's ledger link, and a
  rollback that would restore a linked entry to a different amount (so its
  split would follow) is refused as a whole with `split_settlement_locked`
  until the simplification (or settle-up) is undone. A rollback that leaves
  the linked entry's amount alone is never blocked. The same holds for a
  statement rollback that re-creates an entry the statement superseded and
  re-links its split: a split whose amount was changed while it was unlinked
  would follow the entry, so a settled one refuses the rollback

### Split Correction

A record in a split group's current (open) period that carries the exact
amount a settled period over- or under-charged, so a mistake found inside a
settle-up is fixed without undoing the settle-up. It moves the group's
balance (who owes whom) and is not spending. Offered only for a settled-period
error the Ledger check-up reports (docs/proposals/settled-correction.md).

Storage: a `split_settlements` row with `correction_source_id` (the split
expense whose settled effect it corrects) and `correction_reason` (its
plain-words label, "Correction: ..."); both NULL on an ordinary payment.
Code: `src/domain/app-repository-split-corrections.ts` (commands),
`planSettledCorrections` in `src/domain/ledger-checkup/split-duplicates.ts`
(what a correction would record), `src/server/split-corrections-route.ts`.
DTO: `SplitSettlementDto.correction` and `SplitActivityDto.correction`
(`SplitCorrectionDto`: `sourceRecordId`, `reason`).

Rules:
- the amount and the two people are worked out on the server and never typed:
  the person charged too much pays the person paid too much, for exactly that
  person's stored share of the extra copy, in the group's own currency, so the
  balance moves by the settled over-charge and by nothing else
- it joins the group's open batch and is open activity until a simplification
  or Settle up covers it; then it is locked like any settled record, and
  the next settle-up's amount includes it
- it is not an expense: the lead chip ("Spent since last settle-up"), the
  donut, the entry count of costs, the money insight and the fun facts never
  count it, and it is not a settle-up in the "settle-ups" fun-fact count
- it is not a payment: no bank row is ever offered for it, it is not edited,
  matched, deleted or restored; its one undo is `Undo correction` while it is
  open. History reads "Correction added" and "Correction undone"
- one live correction per extra copy (a second is refused, `correction_exists`);
  refused too: a cost that is not flagged by the check-up, a cost no settle-up
  covers, a cost whose extra share is more than one person's
- with `alsoRemoveDuplicate` the live extra copy is archived in the same
  all-or-nothing request (it stays in the settle-up's fixed list of records)
- undoing a correction brings the check-up's finding back

### Split Activity History

A chronological audit trail for consequential split changes. Deleting a split
expense or settlement archives it and records an event; restoring it reactivates
the same record ID, shares, currency, group, and ledger link when present.

Storage:
- `split_activity_history`
- `split_expenses.deleted_at`
- `split_settlements.deleted_at`

Rules:
- active split projections exclude archived records
- history is household-scoped and ordered newest first
- restore is allowed only for an archived record and never creates a duplicate
- a delete or restore takes effect once: when two requests for the same
  record pass their checks together, the later one is refused as a whole
  ("This split is already in activity history." / "This split is already
  active.") and records no second history event
- an archived record does not hold its ledger row; restoring it is refused
  while another active split record (or a settlement checkpoint match) holds
  that row
- checkpoint snapshots remain unchanged when a record is deleted or restored;
  a record in an active checkpoint or a closed group batch cannot be deleted
  (settlement lock above)
- `Undo settle-up` records an `updated` event on each settle-up of the
  reopened batch
- a record archived before its batch was settled was not paid by that
  settle-up: restoring it brings it back into the group's open batch

### Skew Candidate

A read-only flag on ledger entries that are most likely money moving inside
the household, yet are still counted as spending or income, so a month's
figures are off by that amount until someone links them. Example: a
simplified settlement says Ethan pays Serene $182.45; days later that PayNow
is imported as an expense in `Other` on Ethan's account and as income in
`Other - Income` on Serene's, and the month's spending and income are both
$182.45 too high until the pair is linked as a transfer and matched to the
checkpoint.

Skew candidates are found deterministically (`src/domain/skew-candidates.ts`),
never by AI, and nothing is written: resolving one is always an existing,
explicit action. Anything that explains a month's figures (such as a future
chat) should check them first, so it does not explain skewed data.

Canonical term:
- `skew candidate`

Kinds:
- `settlement`: an unlinked outflow from the payer's own account and/or an
  unlinked inflow into the payee's own account for exactly the remaining
  amount of an open `settlement checkpoint` (status open or partially
  matched), dated within 5 days of its settlement date; or for exactly an
  open split group balance, dated on or after the group's last open activity
  and within 14 days of it. Payer and payee come from the checkpoint or the
  balance (as the Splits page computes it). Checkpoints are tried before
  group balances. One side alone is still a candidate (the other person's
  account may not be tracked or imported yet)
- `own_transfer`: an unlinked outflow and an unlinked inflow of the same
  amount between two different accounts owned by the same person, at most
  3 days apart

Rules:
- exact amount and the same account currency, with no minimum amount (the
  same as linking a transfer pair and matching a checkpoint)
- only accounts owned by one person take part; a joint account never does
- an entry in a `transfer group`, linked to a split expense or a split
  settlement, or matched to a settlement checkpoint is never a candidate
- each entry is in at most one candidate, paired by nearest date then id, so
  the same data always gives the same candidates
- the candidate's `skew` is what its entries dated in the month add to the
  view's spending and income now, by the category offset rules (a person
  view counts that person's entries in the scope, as Summary does). A
  candidate that skews nothing in that view and month is left out: two
  unlinked transfer entries count nowhere and stay with the Settings
  transfer review, and a settlement filed under the same spending category
  on both sides nets to zero for the household while still skewing each
  person's view
- `confidence` is `high` when both sides are found or the one side's
  description names the other person, otherwise `medium`; an own transfer
  with two equally close receiving entries is `medium`. A `medium`
  settlement (one side, naming nobody) is left out of the response and its
  totals unless the caller asks with `include=medium` (for a later review
  screen); it still holds its entry, so pairing is the same either way
- each candidate lists its reasons (same amount, days from the settlement or
  apart, whose accounts, names in the description, how each entry is
  counted) and the existing routes that resolve it, in order: link as a
  transfer (`/api/transfers/link`) or refile a single side as a transfer
  (`/api/entries/update-classification`), then match the checkpoint
  (`/api/splits/checkpoints/match`) or record the group settle-up
  (`/api/splits/settlements/create`, then link it with
  `/api/splits/matches/link-settlement`)

Storage:
- none: a projection served by
  `GET /api/skew-candidates?view=&month=&scope=&include=medium`
  (`SkewCandidatesDto`, `include` optional), never part of a page DTO

### Plan Studio

The Month page's Plan view as money jobs (owner decision, 2026-10-15;
design.md "Plan Studio"): one place to see where planned money in goes, to
move money between jobs and to resize every plan row with a slider or an
exact amount, saved together. It reads only the Month page DTO (planned
income rows, planned items, budget buckets) and the lead's figures; it adds
no table and no request except the save. On phones the island's Undo uses the
same held-change history as the plan toolbar; it does not undo saved list edits.
Sliders/List switching preserves those held changes.

Canonical terms:
- `job`: a money job (see Money Job) as the studio draws it: `Money in`,
  `Spend`, `Save` (the `Savings` plan row), `Invest` (rows in the Investments
  category). `Left over` is planned money in less everything planned out,
  the same number as the lead's Not planned yet
- `plan balance`: left over below zero is `The plan doesn't add up`: the
  bar spills past its `Planned in` line, and a one-tap fix lowers the
  flexible category with the most room by what is over (rounded up to $10,
  never past the row's plan; a locked row is never chosen), or, with money
  left over, adds it to savings
- `pace`: what the plan usually expects spent by today: all of a row once
  its due date has passed (bills, rent: a planned item with a date), none
  before; a row with no date follows a straight line across the month. The
  `Usual by today` mark and the verdict (`On track`, `A bit ahead of pace`,
  `Over plan`) only compare recorded spending with the plan; nothing is
  predicted. A past month expects all of it, a future month none
- `held changes`: edits made in the studio are held in the page until
  `Save plan` (one Undo stack, `Reset to saved`); the held plan is the saved
  plan plus the rows changed, so a refresh reaches every row nobody touched
- `take from`: where the money for a change comes from. Default `Left over`
  (only the changed row moves); or another category (the two rows trade, the
  total holds, and a category with less than asked gives what it has and
  says so). A locked row never changes, and income never takes from a category
- `fine control`: a row's slider steps by an amount that grows with the
  row ($5, $10, $50, $100); Shift or Alt while dragging, or a press-and-hold
  on a touch screen, moves a tenth as far in $1 steps; keys: arrows one
  step, Shift five, Alt one dollar, Page keys ten, Home and End the ends. The
  amount is also a button: a popover (a bottom sheet on a phone) takes an
  exact amount in dollars and cents
- `what if`: "What if I save more?" previews a new savings target (left
  over pays first, then the flexible categories in proportion or the one the
  person picks; a lower target gives money back) and applies it as ordinary
  held changes. It changes the plan only and is never a forecast or a
  safe-to-spend figure
- shared rows are edited as a whole and show each person's part from their
  own split. The combined household view is read only, as its plan tables
  are: the studio shows the same picture with no sliders, Save plan or What
  if, and says to switch to a person view to edit

Saving: `POST /api/month-plan/apply-changes` (the same all-or-nothing
command Ask's plan draft uses, `applyMonthPlanChanges`): every changed row
with the amount it must still hold on the server, one `db.batch()` with the
month's refresh marker; 409 when a row changed underneath, and nothing is
written.

Plan Studio v2 (owner decision, 2026-10-15; docs/audits/plan-studio.md "v2"):
- `one list`: the plan lines are one list grouped by what the money does:
  `Money in` (income rows), `Spend` (budget buckets and dated spending
  planned items such as House loan, dated lines first, by date, each with a
  small `due 2 Oct` tag), `Save` (every Savings row, whichever section it
  is stored in) and `Invest` (Investments rows). The group is the
  `job` above, from the one rule the lead uses (`planJob`,
  `src/domain/money-job-plan.ts`); the stored section (`planned_items`,
  `budget_buckets`, `income`) is a storage term that never appears as a
  heading in Studio. A line added from Studio defaults to Spend with an
  optional due date and is stored by it: dated is a planned item, undated a
  budget bucket (an Investments category or the label `Savings` lands in
  Invest or Save by the same rule); existing data and the add-row commands
  are unchanged
- `plan view`: how the Month plan reads, shown to people as `Sliders` (the
  one list of sliders, the default; stored as `studio`) or `List` (the plan
  tables: notes, accounts, matching entries, adding and removing lines;
  stored as `tables`). The switch is named "How to show the plan" and sits in
  the toolbar's row beside Undo and Discard changes. The stored values never
  changed, so a saved choice keeps working. Held changes are kept while List
  shows (a dot on Sliders says so). The choice is remembered per login
  on the app shell like the lead view (`planMode`,
  `POST /api/viewer-preferences/plan-mode`, a device cache without a login).
  A month with nothing planned shows only the tables
- `plan history`: what a row's slider popover knows of its past, one
  `history` tuple on a plan or income row of the Month page DTO: last
  month's plan, last month's actual, the average actual of the previous three
  months that had the row, and how many months that counts. A row is matched
  to a past row by category and name; a past month is read with the rules of
  its own Month page, so last month's figures equal what that page shows;
  untracked months are never read; the Savings line carries only its plan
  (its actual is money kept, not entries). The popover also says what has
  been spent (or received, kept, moved) and what is left or over, the row's
  pace (`ahead`, `on pace`, `behind`; due date for a dated line, a straight
  line otherwise; none for income, saving or a month that is not the current
  one) and, while a change is pending, its effect on `Left over`
  (`+$40 → Left over $X`). It is shown on hover or focus (wide screens), by
  the info button (phones) and while a slider moves; never while money is
  hidden
- `planned in by source`: the Planned in line is drawn as one segment per
  income row (a stripe on the bar and a legend), in each person's colour
- `extra income`: money that arrived beyond the plan, the month's actual
  income less planned money in. A quiet line, `You got $X that isn't in the
  plan`, with `Add to Savings`, which asks ("Add $X to Savings?": it adds the
  amount to Savings and counts it as extra money in, so the plan still adds
  up; any other held changes are saved with it) and then does both in the
  one Save plan request: the Savings line rises by $X (a Savings line is
  created when the person has none) and the person's `Extra income` line
  (income, category Income) rises by $X, or is created at $X when there is
  none, never a second one. Planned in and Savings both rise by $X, Left over
  does not move, and the line goes away because the amount is worked out
  from totals, not labels (actual income less planned money in). Never a
  forecast; absent when nothing arrived beyond the plan or money is hidden

### Month Spend Plan

The plan as one calendar month (owner decisions, 2026-12-18;
`src/domain/month-spend-plan.ts`, read by `GET /api/month-plan/spend`,
`src/domain/pages/month-spend-plan.ts`). A plan runs from the 1st to the
last day of the month, in the household's day (Asia/Singapore). There is no
payday anchor: paydays can be anything, and money that came in during a
month funds the NEXT month ("December spends what came in during
November"), so a month never starts short because pay came late.

Canonical terms:
- `funding` (what the month can spend): the amount the plan starts from,
  with its `funding basis`, chosen in the plan's first step and stored per
  month and view (`month_plan_funding`, additive):
  - `salaries`: each person's salary that came in during last month
    (`detected salary`, below), added up;
  - `usual`: what usually comes in, the average income of the last 3
    complete months: only months recorded from their first day (an entry
    before it began) with entries count, `months` names them, and with
    none there is no usual option;
  - `last_month`: last month's income, offered only once last month has
    ended and was recorded from its first day (an entry before it began);
  - `typed`: an amount the person typed.
  The scope the amount was worked out in is stored with it; read in
  another scope, a saved basis shows as typed at its saved amount (the
  amounts differ by scope). A month with no funding chosen reads its planned income rows instead
  (source `plan_income`, the plan as it was before this step); with neither
  it has no plan to measure (no rails, no kept).
- `detected salary`: per person, from that person's own direct income
  that is not a payback, in payments of at least $500 (smaller ones, such
  as expense claims, are never salary), from one payer (matched across
  banks by its word, `payerWord`): payments in the `Salary` category, or
  the `regular income` the account routines recognise (a payment with one
  within 5% in the month before or after). Money from inside the household
  is never a salary: a transfer linked to another of its accounts, or money
  naming one of its people ("PAYNOW TRANSFER FROM TIM"), so the household
  view never counts pay twice. A payer with nothing in the latest two
  complete months up to the funding month has stopped paying (a job
  change) and drops out. A month's salary from a payer is its payments
  within 5% of the payer's usual amount, as many as it usually pays in a
  month (pay twice a month is added up); anything else from that payer
  that month is `extra` (a bonus, a 13th month). It says the day it
  arrived and whether it `matched the last 3 months` (within 1% in each of
  the 3 months before). `arrived`, `due` (the month that funds the plan is
  still going and the usual day has not passed), `missing` (it did not
  come) or `none` (no salary in the last 4 months). Only what arrived is
  added up.
- `set aside`: what comes out first: bills and dated payments (planned
  items), saving (the `Savings` line) and investing (rows in the
  Investments category), as the money jobs classify plan rows.
- `left to spend`: funding less set aside. It is the plan the month's
  everyday spending is measured against.
- `left to split`: left to spend less what the everyday categories got
  (budget lines); below zero when the categories got more than there is.
- `usual` (a category's): its average spending over the same complete
  months as what usually comes in (paybacks lower it; Investments and
  Savings are moved money, not spending), leaving out the entries shaped
  like this month's dated bills (the bill's category, within 10% of its
  plan, within 7 days of its due day).
- `bill paid`: a bill is paid by its linked entries, or with none linked
  by the one entry of the month that matches it (its category, within 10%
  of its plan, within 7 days of its due day; bills in date order, an entry
  pays one bill). Until then it reads `not_paid_yet`. Ordinary spending in
  a bill's category never pays it (a $250 dinner on the 10th is not the
  $200 anniversary dinner due on the 28th) and stays everyday spending.
  `covered` is what was paid up to the plan; what it cost over the plan is
  the bill's `over`, added up as `billsOverMinor`.
- `everyday spent`: the spend money job's spending less what the bills
  covered. The category lines, the other categories and `billsOverMinor`
  add up to it; a category line with no bill entry in it spends what the
  Month page's line for that category does.
- `left` (during the month): left to spend less everyday spent; below zero
  when over plan. `share left` is left over left to spend between 0 and 1.
- `days left`: the days of the month still to come, today included (31 on
  the 1st of December, 1 on the 31st, 0 once it ended). `days gone` are the
  days before today.
- `per day`: left (never below 0) divided by the days left, rounded down to
  the cent; a future month divides its whole left to spend by its days; none
  once the month ended. Owner exception to "a pace is never a safe-to-spend
  figure" (see "Pace"): it is plan arithmetic over the person's own plan,
  not a forecast, and its words never reassure.
- `money vs month`: the share of the month gone (days gone over the days in
  the month) against the share of left to spend already spent, and their
  difference in points (above 0: the money is going faster than the month).
- `kept` (month end): left to spend plus the bills set aside, less
  everything spent (everyday and bills): what was kept when positive, what
  went over otherwise, with each category under or over its line. A bill
  that never came stays kept.
- `cash timing`: the scheduled check's shortfall (see "Account Routine"),
  for the month in progress, in this view, due this month: the account, its
  balance, the payments, the first short day and the amount short. The same
  pick as To do (`pickScheduledShortfall`); no rule of its own.
- The month in progress also carries the pace ("If this keeps up",
  `pace-facts.ts`) unchanged.

Saving: the plan's lines save through the existing plan commands
(`/api/month-plan/save`, `/api/month-plan/apply-changes`). Only the funding
is new: `POST /api/month-plan/funding` (`{ month, viewId, basis,
amountMinor, scope? }`, `saveMonthPlanFunding`), one `db.batch()` with a
`month_plan_funding_set` audit event. A basis other than `typed` must carry
the amount the server works out now in the saved scope, else 409 and
nothing is written; while the database lacks the funding table it answers
503 with a plain message. A
month can be read and funded up to next month. The funding is not part of a
month's stored totals, so it writes no month refresh marker.

Storage:
- `month_plan_funding` (household, year, month, view, basis, amount);
  additive: a missing table reads as no funding chosen.

### Monthly Note

A note attached either to a summary scope or a specific month. Notes preserve
human context for later review and analysis.

Storage:
- `monthly_notes`

Relationships:
- belongs to one `household`
- may belong to one `person` as author

### Month Plan Row

An editable planning row for a specific month. This is the canonical planning
entity for incomes, planned items, and budget buckets.

Canonical term:
- `month plan row`

Storage:
- `monthly_plan_rows`

Sections:
- `income`
- `planned_items`
- `budget_buckets`

Relationships:
- belongs to one `household`
- may belong to one `person`
- may belong to one `category`
- may belong to one `account`
- has many `month plan row splits`
- may link to many `ledger entries`
- may have many `month plan match hints`

Important distinctions:
- A month plan row is an input or planning record, not a derived rollup.
- `planned item` and `budget bucket` are section types, not separate top-level
  entities.

### Month Plan Row Split

An allocation of a shared month plan row across people.

Canonical term:
- `month plan row split`

Storage:
- `monthly_plan_row_splits`

Relationships:
- belongs to one `month plan row`
- belongs to one `person`
- Shared month plan allocation still exists internally in storage and
  calculations, but it is not currently an actively supported first-class
  user-controlled Month UI feature.
- If this model was introduced earlier, the current product no longer exposes a
  clear dedicated control for users to manage those split ratios directly.
- Treat shared month plan allocation as retained internal behavior for now, not
  as a prominent product-facing workflow.

### Plan-Entry Link

An explicit link between a month plan row and one ledger entry. These links are
how planned-item actuals are resolved against real activity. The entry is an
expense, or a transfer out with a `transfer purpose`, which pays the line in
the sender's view only (the household's line counts expenses, as before).

Canonical term:
- `plan-entry link`

Storage:
- `monthly_plan_entry_links`

Relationships:
- belongs to one `month plan row`
- belongs to one `ledger entry`

### Month Plan Match Hint

A reusable matching hint for connecting similar future ledger entries to a
month plan row pattern.

Storage:
- `monthly_plan_match_hints`

Relationships:
- belongs to one `household`
- may point to one `person`
- may point to one `category`
- may point to one `account`

### Month Snapshot

A generated monthly rollup used by dashboards and summaries. Snapshots are
derived state, not user-authored planning state.

Storage:
- `monthly_snapshots`

Relationships:
- belongs to one `household`
- keyed by `year`, `month`, and `person_scope`

Person month total and person views:
- a person's stored month total (`total_expense_minor` for `person_scope` =
  the person) is that person's own spend: every expense they own that is not
  linked to a split, at its full amount, plus their share of every
  split-linked expense (a travel split's home share, see `split expense
  share`). An entry that is someone else's direct expense never counts. A
  transfer with a `transfer purpose` adds to the sender's total and takes
  from the receiver's in the sending entry's month; the household's total
  does not change
- a person view counts entries by the same rule
  (`personEntryAmountMinor`, `person-entry-amount.ts`) in Summary months,
  metric cards and category charts, in the Month lead's spent figure,
  plan actuals and category chart, and in the Summary and Month Money
  check-ins (`filterEntriesForView`, `person-view-scope.ts`). The view's
  scope narrows it:
  `Direct` (`direct`) keeps entries not linked to a split,
  `Shared` (`shared`) keeps split shares, `Direct + Shared`
  (`direct_plus_shared`) keeps both. Direct plus Shared always adds up to
  Direct + Shared, and a person's Direct + Shared actual spend equals their
  stored month total
- the household view counts every entry at its full amount whatever scope
  the route carries; it has one `Combined` scope
- a person has a stored month total for a month when they have a plan row,
  an income row, a month note, or an entry of their own there, a share of a
  split-linked entry included. The refresh removes the row once none is left

### Month Snapshot Refresh

A pending recalculation of one month's `month snapshots`. A write records it
in the same transaction as its ledger change, and the refresh that rewrites
the month's snapshots removes it in that same transaction. A refresh left
pending (for example after an interrupted request) is completed before the
next Summary or Month read. It carries no user data.

Storage:
- `monthly_snapshot_refreshes`

Relationships:
- belongs to one `household`
- keyed by `month_key` (`YYYY-MM`)

### Monthly Budget Record

A compatibility-level planning table that still exists in storage but is not
the preferred planning abstraction for new work. New product features should
anchor on `month plan rows` unless there is a deliberate migration or cleanup
reason to touch this older shape.

Storage:
- `monthly_budgets`

Relationships:
- belongs to one `household`
- may point to one `person`
- may point to one `category`

### Statement Reconciliation Certificate

A proof record that a statement import reconciled a specific account and period.
Certificates are evidence of successful certification, not the ledger facts
themselves.

Storage:
- `statement_reconciliation_certificates`
- `statement_chain_breaks` records a missing certified month after a middle
  statement rollback so later statements cannot silently skip the gap.

Relationships:
- belongs to one `household`
- belongs to one `import batch`
- belongs to one `account`

### Statement Difference

Why a saved `statement checkpoint` and the entries up to its last day
differ, read from the ledger alone (no statement file). Two causes can be
named, and only when the sums fit exactly:

- `billed next`: entries dated on or before the statement's last day that a
  LATER statement confirmed (through its `statement reconciliation
  certificate`). The bank billed them on the next statement, so the
  difference is timing. When they explain the whole difference the statement
  reads as matched.
- `not on statement`: unconfirmed entries dated inside the statement's
  period whose amounts add up to what is left: one entry, several entries of
  that same amount ("one of these"), or the only small group that fits.

Anything else stays as an unexplained remainder with no entry named.

Canonical term:
- `statement difference`

Code:
- `src/domain/statement-difference.ts` (pure rule)
- `src/domain/statement-difference-projection.ts` (one bounded read, none
  while every statement matches)
- DTO `StatementDifferenceDto` on `AccountCheckpointDto.difference`

Rules:
- it never writes and never uses AI
- it is distinct from the `statement mismatch diagnosis`, which explains a
  difference in the import preview against the statement's own rows
- shown in Settings' statement history (every statement that is off) and in
  the Imports page's account check (the latest statement only)

### Account Check

The Imports page's line per active bank or card account, inside the
`import inbox`, in three columns: the account; whether the latest saved
statement adds up to its last day (with its `statement difference` when it
does not); and `today's balance` against the figure the person types from
their bank app. Below them, the statement months still to bring in.

Canonical term:
- `account check`

Code:
- `buildImportInbox` (`src/domain/import-inbox.ts`), DTO
  `ImportInboxAccountCheckDto`

### Today's Balance

An account's balance as of today (the household's day in Singapore): the
opening balance plus every counted entry cleared up to today, the same sum a
`statement checkpoint` makes with today as its end date. It is separate from
the statement: "Adds up" checks the statement period only, "Matches" checks
today.

Rules:
- compare only (owner decision, 2026-12-15): the figure the person types
  from their bank app is never saved, sent to the server, kept on the
  device or put in a URL, and changes no entry
- read as the bank app shows it: a card's amount owed is plus there and
  minus inside the app (the opening and statement balances' convention)
- a match is to the cent; when off, the account check says what the
  entries since the latest statement come to (or the opening balance and
  entries, with no statement) and links to Entries for that account from
  the day after the statement to today
- it costs no read: `loadAccounts`' `balanceOn` totals the per-day ledger
  fold it already reads

Code:
- `loadAccounts(db, { balanceOn })` (`src/domain/app-repository-settings.ts`),
  `AccountDto.balanceOnDateMinor`, `ImportInboxAccountCheckDto.todayBalanceMinor`
- `compareTodayBalance` (`src/client/import-today-balance-model.js`),
  `TodayBalanceCell` (`src/client/import-today-balance.jsx`)

### Statement Mismatch Diagnosis

The deterministic explanation of a statement card's difference in the import
preview, with the actual rows behind it. It never writes and never uses AI.

Canonical term:
- `statement mismatch diagnosis`

Code:
- `src/domain/statement-mismatch-diagnosis.ts` (pure)
- DTO `StatementDiagnosisDto` on `ImportPreviewDto.statementDiagnosis`

Important distinctions:
- A statement gives the complete row list, so a card's difference is fully
  accounted for: `difference = opening gap + ledger entries in the period no
  statement row matched - statement rows in the period left out`. Each
  finding explains one part, and its `effectMinor` is the change to the
  difference once it is resolved.
- Finding kinds: `wrong_account` (a provisional entry on another account is
  the same purchase as a row in this section), `next_statement` (an entry
  with no posted date, dated in the last week of the period, not on the
  statement), `duplicate_entry`, `amount_differs`, `excluded_statement_row`,
  `opening_balance_gap` and `not_on_statement`.
- An `opening_balance_gap` carries a `missing_statements` fact when no
  statement is saved for the months between the account's last saved
  statement and this one. The fact names those months, the last saved
  statement's end date and balance, and this statement's previous balance,
  so the review says which statements to import first instead of "an earlier
  statement may be missing". It is only a fact: the gap stays the same
  finding, with the same effect and no fix.
- The search for a wrong-account entry covers the other cards on the same
  statement and the same owner's accounts at the same institution. It uses
  the preview's own matching rules (date lanes, the velocity rule, merchant
  similarity), so a moved entry is certified by the row that found it.
- Confidence is fixed by rules. `high`: strong evidence on one clear
  candidate, owners match, and the fixes together close every card they
  touch. `medium`: a near match, several candidates, an owner difference, or
  fixes that improve but do not close the card. `low`: weak evidence, or the
  entry is protected (statement certified, inside a saved statement on its
  current account, or linked as a transfer); never offered as a fix.
- A card's outcome is `resolved`, `partially_resolved`, `still_mismatched` or
  `needs_manual_review`, read from its difference after the suggested fixes.
- Entries dated after the statement closes stay provisional for a later
  statement. They are listed with the card, never counted in its difference.
- A mid-cycle (CSV/XLS) import gets findings without fixes: it has no
  statement balance to prove a fix against.
- After commit (Settings, "Compare statement") the same diagnosis runs in
  `committed` mode against saved statements: every card section of the
  uploaded statement is matched to that card's ledger, a move closes both
  cards' saved statements (`relatedEffectMinor` is the change on the
  destination), and a provisional second copy of a purchase the statement
  matched to another entry gets a `remove_duplicate_entry` fix. A fix that
  would unbalance a saved statement that matches now is dropped, with the
  fact `unbalances_saved_statement`.

### Statement Fix

A correction the statement mismatch diagnosis proposes and the user
approves. Approving it applies it to the preview at once; the import commit
writes it in its own batch; rolling the import back undoes it.

Canonical term:
- `statement fix`

Storage:
- `import_statement_fixes` (one row per applied fix, for the rollback)
- audit events `entry_moved_by_statement`, `entry_deferred_by_statement` and
  `entry_moved_back_by_rollback`

Kinds:
- `move_to_statement_account`: the commit moves the entry to the statement
  card that lists it, and that card's statement row certifies it. A move the
  statement would not certify is refused.
- `defer_to_next_statement`: the commit sets the entry's posted date to the
  day after the statement closes.

Important distinctions:
- Only an official statement (PDF) can apply fixes, and only to provisional
  entries that are not linked as transfers. The preview and the commit both
  check every fix against the ledger as it is then; a fix that no longer
  holds is refused, never forced.
- Rolling back a statement that moved entries off an account is refused
  while that account has a later statement, because moving them back would
  change it.

### Foreign Currency Estimate

An entry saved from an Apple Pay Wallet amount in another currency than its
account's, for example IDR 159,000 paid in Bali with an Amaze card that
charges a linked SGD card. Its `amount_minor` is an estimate in the account's
currency at the day's exchange rate; the Wallet amount is kept.

Canonical term:
- `foreign currency estimate`

Code and storage:
- `src/domain/foreign-currency.ts`
- `transactions.original_amount_minor`, `transactions.original_currency`
- `fx_rates` (the last rate per currency pair, a cache, not household data)
- `src/domain/wallet-currency-config.ts` (the currency signs a Wallet amount
  carries: `JP¥965`, `¥965`, `€12.50`; a three-letter code reads as itself)
- `src/domain/wallet-pass-through-config.ts` (`passThroughWalletNames`:
  Wallet card names that are a Pass-through Card)

Important distinctions:
- A Pass-through Card (Amaze) holds no money of its own: every payment on it is
  charged to the card behind it. A Wallet card name in `passThroughWalletNames`
  (case-insensitive, with a suffix like "Amaze Card" allowed) saves to the
  person's existing "card for other currencies" setting in every currency,
  including a bare `$` (the card's own currency). That setting is the card
  behind it (assumption: no new setting). Without that setting, or with a card
  no longer active, the tap goes where it did before; any other name that is
  not one of the household's cards keeps today's rule (the first card, or the
  card for other currencies when the amount is in another currency).
- The account's currency stays the ledger's currency; an entry is never saved
  in a currency its account does not use.
- The Wallet amount's currency is read from its sign or code. A sign the
  server does not know is refused, never read as the card's currency; only a
  bare `$` (or no sign) is the card's own currency.
- A typed or spoken amount in another currency ("coffee 35000 IDR cash", in
  Ask or the entry reader) is a Foreign Currency Estimate too:
  `applyForeignEstimate` (`src/domain/entry-draft-foreign.ts`) turns it into
  the wallet's currency at the day's rate for the draft, the card keeps what
  was paid and its note, and `/api/entries/create` stores
  `original_amount_minor` and `original_currency` with the entry. The
  amount or wallet edited by hand drops the estimate. With no rate (none
  saved in the last 14 days and the sources down) the draft has no amount
  and one `foreign_currency` question that names the figure, with no chip:
  the foreign number is never shown or saved as the account's currency.
  The same holds for the AI turn, whose own figure is never used for it.
  In a conflicting-amount question a figure in another currency than the
  wallet's is not offered as a choice.
- The estimate is provisional like any manual entry. The card's statement
  carries the exact amount: a statement or activity-export row on the same
  account can be the estimate's purchase when its amount is at most 5% over
  it and at most 2% under it (at least 10 cents either way; the card's fees
  only add, and once an export has set the card's amount the next may move
  it 5% either way), and the day fits the velocity rule. A row that prints a
  different amount in the purchase's currency is never that purchase. The
  whole file is paired at once, surest first: a row that prints the
  purchase's own foreign amount ("Grab* ... IDR 166,600"); a row whose
  wording matches or whose cut-off shop name starts the Wallet name (Citi
  prints "AMAZE*E-MARTYONGS" for "E-MART Yongsan"; a payment gateway such
  as "AMAZE*EXIMBAYCO.," never counts as a shop), several purchases at one
  shop on one day pairing by size; then a payment-app row naming no shop
  ("AMAZE* GOPAYID") when it and the estimate are each other's only fit
  among the rows and estimates left. An ordinary card row ("SHOPEESGMP")
  near an estimate's amount is never taken for it without the shop's name.
- An estimate stays open until its statement: each activity export may
  update it to the card's latest interim amount (the same amount again is
  skipped as the same row), keeping the earlier link and amount for the
  rollback. Exports roll back latest first: an export whose estimate a later
  export updated is refused until the later one is rolled back. Entries an
  export brought in that are not estimates keep the mid-cycle isolation. Similarly priced estimates pair one to
  one, each with the closest amount; two estimates that both fit a row whose
  wording names neither are left for review. On commit the card's amount
  replaces the estimate (the statement keeps the estimate for rollback);
  the Wallet amount stays.
- No rate, no entry: when no usable rate exists the Shortcut is told to run
  again and nothing is saved.

### Receipt Read

The validated draft of what one shop receipt says: merchant, purchase date,
total and currency, the printed card's last four digits, bounded line items,
a confidence per field, and questions for the fields the user should check.
It is read either by the optional AI provider from an image the user
explicitly pasted, dropped, scanned or shared, or by in-browser OCR when AI
is off. It is never saved: it only pre-fills the normal entry editor.

Canonical term:
- `receipt read`

Code:
- `src/domain/receipt-read.ts` (validation, `receiptReadToDraftFields`)
- `src/domain/receipt-ocr-text.ts` (the no-AI reader of OCR text)
- `ReceiptReadDto` in `src/types/dto.ts`
- `POST /api/ai-assist/receipt-read` (`src/server/receipt-read-route.ts`)

Important distinctions:
- The app, never the model, decides what is a valid date (not more than a
  day in the future), a positive total, an allowed currency code and a card
  ending (only ever four digits). A question carries a reason and validated
  candidates; the model writes no wording.
- The image is discarded after reading: not stored, logged or cached
  anywhere, and the AI provider is called with gateway logging and caching
  off.
- A card ending pre-selects an account only when exactly one active account
  has that `last4`; otherwise Default account priority applies. A total in
  another currency than that account's is a currency hint, not an amount.

### Receipt Batch

Several receipt photos sent to Ask in one go (at most `RECEIPT_BATCH_MAX`,
10), read one after another and reviewed one at a time on the usual entry
card or change card (`docs/flows/ask-flow.md` "Many receipts at once").

Canonical term:
- `receipt batch` (in the page's words, "Receipts sent")

Code and storage:
- `src/client/ask-receipt-queue.js` (states: waiting, reading, ready, open,
  failed, saved, updated, skipped, duplicate), `src/client/ask-receipt-batch.js`
- limits in `src/domain/receipt-batch-config.ts`
- kept only in the tab's Ask conversation store (`sessionStorage`): each
  receipt's validated read, its match and its outcome; never the photo

Important distinctions:
- Each photo is its own Receipt Read: one model call when the reader reads
  it, which costs `AI_ASSIST_VISION_UNITS` allowance units (2 by default),
  and none when it is read on the device. The match costs nothing.
- Nothing is saved without the person's Save on that receipt's card.
- The same photo twice, or a receipt whose entry this conversation already
  saved or updated from a receipt, is left out, not drafted twice.

### Receipt Match

The entry already in the ledger, or the Apple Pay tap still waiting for its
amount, that is probably the purchase a receipt shows. Found before a new
entry is drafted from a receipt, so a purchase is never recorded twice.

Canonical term:
- `receipt match`

Code:
- `src/domain/receipt-match.ts` (the rule and the change card),
  `src/domain/receipt-match-projection.ts` (the rows),
  `POST /api/ask/receipt-match` (`src/server/receipt-match-route.ts`)

Important distinctions:
- Deterministic, no AI. Household rows only, from 1 day before to 3 days
  after the receipt's date, bounded in SQL.
- The same purchase: the shop names agree, and the amount is the total in
  the same currency, the kept Wallet amount of a Foreign Currency Estimate,
  or within that estimate's tolerance at the saved day rate. When the
  sender saw what the card was charged (the intake's `charged`), a row in
  that currency with exactly that figure is the same purchase too, so a
  statement row that keeps no foreign amount (Amaze, many card exports) is
  found even with no saved rate. The intake saves the day rate before it
  matches, so a foreign receipt is never compared without one.
- Two or more fits are asked about with chips, never guessed.
- Saving a match changes only the entry's note (the receipt's lines) and a
  catch-all category (to the shop's sure habit), through the existing
  commands with Undo; bank facts never change, so a statement-certified
  entry keeps them. A waiting tap is finished with the receipt's total
  through the waiting tap's own command.

### Receipt Items

The lines a receipt lists (each item, and its tax, service, discount and
rounding lines), shown on its Ask card only when they add up to the
receipt's total within rounding, and, for a purchase shared on Splits,
whose each item is: one person's, the other's, or shared.

Canonical term:
- `receipt items` (on the card, "Items on the receipt")

Code and storage:
- `src/domain/receipt-items.ts` (`readReceiptItems`, `receiptItemShares`,
  `receiptItemNoteLines`), `src/client/ask-receipt-items-card.js`
- kept in the entry's note ("Receipt items:" then one line each), never in
  a table of their own; the photo is never kept

Important distinctions:
- Amounts come only from the receipt read; the app classifies the lines by
  their words and sign and checks them against the total. Tax already in
  the prices (内消費税, "GST incl.") is shown, not added.
- A share from items is each person's own items plus half of each shared
  item, with the other lines spread in proportion; the first person in
  household order is rounded down to the cent and the second has the rest.
  It is saved as the existing exact split share, so Splits and the Split
  Payer rule are unchanged.
- Untouched items (all Shared) keep the card's split: half each, or the
  shop's habitual split. A share set by hand wins over the items.

### Receipt, Purchase, Sender

Three words for the assistant intake, used the same way in its strings,
docs and the pack a sender reads:

- `receipt`: the paper or its photo. It stays with the person or the app
  that read it; the intake never receives one.
- `purchase`: the facts read from a receipt (shop, day, total, items, who
  paid, whose is whose). This is what is sent.
- `sender` (on screen, "another app"): the app or assistant that sends
  purchases.

### Assistant Intake

Purchases an outside assistant (or app) has read from receipts, sent by the
person to `POST /api/intake/purchases` with their own Assistant Key. The
assistant does the reading; Monies Map checks, matches and saves,
deterministically, with no AI call and no allowance. Owner decision
2026-11-28: a purchase sent this way is saved straight away, marked as from
a receipt and not yet checked, with Undo, on the same footing as an Apple
Pay tap (`docs/audits/assistant-intake.md`; the pack an assistant reads is
`assistant-intake/README.md`).

Canonical terms:
- `assistant intake` (in Settings, "Purchases from another app")
- `intake purchase`: one purchase as sent, with the sender's `clientId`
- `needs a look`: a purchase not saved because it could be more than one
  entry, may be one entry but not surely, may be a waiting Apple Pay payment,
  was marked unsure, or has no cash wallet to go on (its `why`; kept in the
  record's `written_json.look` with the count and entries that could be it);
  shown on its trip's Needs a look with one action where it is fixed
- `From {label} · not checked`: the marker on an entry it saved, until the
  person saves the entry or its statement certifies it

Code and storage:
- `src/server/assistant-intake-route.ts`, `src/domain/assistant-intake.ts`,
  `src/domain/app-repository-assistant-intake.ts`,
  `src/domain/assistant-intake-config.ts`
- `assistant_intake_purchases` (one row per purchase kept: what was done,
  the answer, what Undo reverses, what the intake wrote); a new entry's
  `external_reference` is `receipt:<row id>`, `receipt-checked:<row id>` once
  the person saves it (`entry-source.ts`, added by `receipt`)

Important distinctions:
- Not Ask and not the app's AI: the person's own explicit action outside the
  app; the server validates every field against the household's data.
- The schema carries what was printed or said, never a figure the server
  can work out: shares (Receipt Items' rule), the home-currency estimate
  (Foreign Currency Estimate), the category (habit, then the word, else
  Other), the wallet (the Apple Pay Shortcut's card rules), the trip (by
  name, else the one open trip covering the day).
- Matched first (Receipt Match): one sure match is updated without its bank
  facts; two candidates or a weak match are never guessed (needs a look).
- Never a card number (more than the last 4 digits refuses it), a photo, a
  balance or a settle-up: Splits owns who owes whom.
- A resend under the same id changes only fields still exactly as the
  intake last wrote them; what the person changed is kept and named.
- `preview` (`POST /api/intake/purchases/preview`): the same answers and
  `balances` (who owes whom now and after, per Splits group and trip),
  nothing saved.
- `trip and group`: a trip named on a purchase is used only if it exists
  (else "Trip not found"); `createTrip` makes one, with its own Splits group
  when asked, only when no trip has the name and no open trip covers its
  days.
- `contract`: in every reply; an unknown field is refused, never ignored;
  amounts are decimal numbers as printed with their currency.
- An entry a purchase made or changed that a clean-up replaces with its twin
  (a wrong-card Apple Pay copy; a statement's second copy) hands the
  purchase over: its record, source link, "not checked" marker and trip move
  to the twin in the clean-up's own batch (status then reads the twin, a
  resend updates it, Undo and take back never delete it). A removal with no
  twin leaves the record reading `removed`
  (`docs/audits/assistant-intake.md`, "When an entry the intake points at is
  removed or replaced").

### Sender Trip

A trip named by the sending app's own stable id (`senderTripId`), paired
once with one Monies Map trip (`intake_trip_links`), so the app is where a
trip is made, renamed, put away and deleted and Monies Map follows: a rename
can never make a second trip. Operations through `POST /api/intake/trips`
(start, rename, dates, put away, bring back, delete as unlink or take back,
list, status, bookings, add entries); listed and unlinkable in Settings,
"Trips linked to another app". Each reply names the trip's page in Monies
Map (`/trips/<id>`) and its Splits group's (`/splits?split_group=<id>`).
A pairing belongs to the sender that made it (the household's own app
through the binding, or one person's keys): another sender cannot see its
id, change it or take back what it sent. `start` with `allowSecond` makes a
second trip of a name or days already there; a purchase naming no trip on a
day two open trips cover goes on neither (flag `trip_unclear`).

Canonical term:
- `sender trip` (on screen, "linked to another app")

### Trusted Caller

Another Worker on the same Cloudflare account that calls the intake through
a service binding to the named entrypoint `IntakeEntrypoint`, with no key:
it passes the person's Access-verified email, which Monies Map maps through
`login_identities`. Same code path, limits and audit as the keyed route
(`src/intake-entrypoint.ts`, `src/server/intake-binding.ts`,
`assistant-intake/WORKER.md`).

Canonical term:
- `trusted caller`

### Assistant Key

One person's key for the Assistant Intake, made in Settings ("Purchases from
another app"), named, shown once, kept only as its SHA-256, with its last
use; stopping it takes effect at once. A request with it is that person's,
in that household, and also carries a one-time nonce and its time.

Canonical term:
- `assistant key`

Code and storage:
- `assistant_keys`; `src/domain/app-repository-assistant-intake.ts`
- `src/client/settings-assistant-keys-section.jsx`

### Source Link

A pointer from an entry, a Splits expense or a trip to the page where its
receipt (or trip) is kept elsewhere, sent with an intake purchase as
`source` / `tripSource` `{ label, url }`. Kept only when its origin is on the
household's list in Settings ("Apps that may link back", empty by default);
https only, no credentials, no secret-looking query key, no long query
value. Monies Map never follows, fetches or previews it; pages show it as a
quiet link ("Open receipt in {label}") that opens in a new tab with
`rel="noopener noreferrer"`.

Canonical term:
- `source link`

Code and storage:
- `source_links` (keyed by what it points from, so certification, which
  keeps the entry's id, never drops it); `src/domain/source-link.ts`,
  `src/client/source-link-note.jsx`
- `sourceLink` on `EntryDto`, the Splits activity row, `TripEventDto` and the
  trip page's `tripEvent` and its `receipt_unsure` Needs a look lines

### Ask Thread

One Ask conversation kept as a thread, tied to the page it started on
(route, month and person view), like a list of past chats (owner decision,
2026-12-18; `docs/flows/ask-flow.md` "Threads"). Behind the new look only:
with it off Ask keeps its one conversation per way in for the tab, as before.

Canonical terms:
- `Ask thread` (user-facing: a conversation in "Your conversations"): its
  title is the first question; it shows the page it started on and its
  message count, and sits under Today, This week or Earlier by its last
  message (Singapore's calendar day), newest first
- `archived thread` (user-facing: "Archived"): a thread not opened for 7
  days, archived by itself, or one archived by hand. Archiving never deletes;
  Unarchive, or opening it, brings it back
- `put away` thread: the person moved to another page; the thread waits as
  a chip on that page's ask field, "↩ <first words>"

Code and storage:
- `src/client/ask-threads.js` (`listThreads`, `listArchived`, `openThread`,
  `currentThreadFor`, `parkThread`, `archive`, `unarchive`, `record`;
  `askThreadsOnDevice`, the one store Ask and the new look's shell share),
  `src/client/ask-thread-recorder.js` (`getAskThreads`, records the chat,
  `resumeAskThread`),
  `src/client/ask-threads-list.jsx` (the two lists, Ask chunk only)
- this device only: localStorage `monies.askThreads.v1`, never the server
  and never sent anywhere (`docs/audits/ask-threads.md`)

Important distinctions:
- Not a `conversation` store: the tab's Ask conversation store still holds
  what is on screen; a thread is its kept copy, with the same item rules
  (no photo, audio, blob: or data: value, status line, card or typed words).
- Being opened (shown, written to, or opened from the list) is what keeps a
  thread out of the archive, not its last message.
- With money hidden a title covers every number, or uses the words the page
  showed in its place.
- Size cap: at most 40 threads and 200,000 characters; over it the oldest
  archived thread goes first, then the oldest by last message. This is the
  one way a thread is ever removed.

### Temporary Thread

A page's Money insights shown in the new look's Ask layer as app messages,
opened from the ask field's left icon (owner decision, 2026-12-18;
design.md "New look", "Page insights"; `docs/flows/ask-flow.md` "Page
insights"). It is not an `Ask thread` until the person types: closed
without typing it leaves nothing (no thread, no count, no chip); a typed
message starts a normal Ask thread of that page, opened by the one line
"From this page's insights".

Canonical terms:
- `temporary thread` (user-facing: the page's insights in Ask, "Money
  insights for this page"): computed words only, no AI call, no allowance
- `page insights`: what the page on screen would have shown in its Money
  insights block, for its view, month and scope (`pageInsightsKey`:
  the check-in's memory key and context key)

Code and storage:
- `src/client/page-insights-registry.js` (`pageInsights`,
  `pageInsightsEntry`, `insightsFingerprint`, `hasNewInsights`,
  `markInsightsSeen`), `src/client/financial-insight-thread.jsx`
  (`InsightsThread`), `startAskFromInsights` in
  `src/client/ask-thread-recorder.js`
- which page's insights this device has opened: localStorage
  `monies.pageInsightsSeen.v1` (page key to a short hash of its signals,
  at most 60 pages), never the server

Important distinctions:
- The insight lines themselves are never kept in the thread: a kept line
  would show its amounts later with money hidden. Only the opener is.
- The dot follows the page's signals and their numbers, not the words a
  visit rotates; with money hidden there is no dot and nothing counts as
  seen.

### Ask Habit

A small structured fact about what the household actually does and confirms,
kept so Ask can suggest, and for the safe set apply, the same thing next time
(`ask_habits`; `src/domain/ask-habits.ts`; `docs/flows/ask-flow.md`
"Hands-off"). Never learned from chat text: only from commands the person ran
(a category change, a new entry's category, Add to Splits) and confirmed
clarifications. Deterministic: no AI call.

Canonical terms:
- `habit`: kind `category` (shop to category), `split` (shop to the usual
  split: payer, the payer's share, group) or `alias` (a nickname to a
  person); keyed by the shop's normalised name with long digit runs removed
- `confidence`: counted since the last override. 3 or more consistent
  confirmations is `high` (Ask may apply a safe action), 2 `suggest` (a quiet
  row only), fewer or idle for a year `none`. An override (the person did
  something different, declined the suggestion, or undid what Ask did) resets
  the count to 0
- `safe set`: set a new entry's category, add a note the person asked for,
  add a new entry to Splits with the habitual split. Nothing else is ever
  applied without a Save
- `fill-in` (owner decision, 2026-12-17): after an import is saved, a `high`
  category or split habit also fills in an entry that import CREATED, when it
  is an expense that would otherwise sit in Other (a catch-all category).
  Never an entry the file only matched or confirmed, a category the rules or
  the person chose, money in, a transfer, or a purchase another app sent.
  Amount, date, description, account and owner are bank facts and never
  change; category and split are not, so a statement-confirmed entry the
  import created can get them. A category the person picked in review, even
  Other, is theirs and never filled in. The commit records its candidates;
  the fill-in is the page's own request after it, once per import. One
  import's fill-ins, their log and the month markers are one batch of at most
  450 statements; a failure fills in nothing and leaves the import as it
  was. More than 200 eligible entries, or more than fits one batch: none. No
  AI (`importFillInRefusal`, `import-fill-in-candidates.ts`,
  `src/server/ask-import-fill-in.ts`)
- `Let Ask handle safe things`: the Settings switch (default on)
- `suggestion row`: the one quiet line under a saved entry in Ask, "Food &
  Drinks · Add to splits half each with Joyce, as you usually do", with a tick
  and a cross
- `nickname`: an `alias` habit; reaches the model as a fact

Rules (Ask audit B13):
- only the person's own choice counts: a category picked on the card or
  named in their words, a split saved with the Splits switch on, a one-entry
  change card they saved ("make it food"). A category the household's
  rules, the word list, a habit, AI or a receipt filled in counts as
  nothing, so it can never wear a habit down.
- Undo of an Ask save takes back the confirmations that save counted.
- a new draft's category is the shop's habit (confidence `suggest` or
  `high`) before the household's rules and the everyday words.

Code:
- `src/domain/ask-habits.ts` (rules, `autoApplyRefusal`), `ask-habit-plan.ts`
- `src/domain/app-repository-ask-habits.ts` (storage, all-or-nothing commands)
- `src/server/ask-habits-routes.ts`, `ask-auto-apply.ts`, `ask-import-fill-in.ts`
- `src/client/use-ask-habits.js`, `ask-habits-ui.jsx`,
  `settings-ask-remembers-section.jsx`

### Done for you

The log of what Ask did by itself (the safe set), last 30 days, listed at the
end of the Ask conversation: what, which entry, when, Undo, and Stop doing
this for the habit behind it. Each line is an audit event (entity `ask_auto`)
written after the command; Undo uses the existing commands and counts as an
override. An entry changed since cannot be undone from here.

An import's fill-ins are one group ("18 entries from UOB activity", "14
categories, 4 added to Splits") with **Undo all**, opening to its lines, each
with its own Undo. The group is an `ask_auto_import_applied` event; its lines
carry its `groupId`; the lines are sent only when the row opens
(`GET /api/ask/done/group`). Undo all puts back, in one batch, every line not
yet undone whose change is still in place (a category the person changed
since, a split in a settled period or with another group or share, stays and
keeps its own Undo), and each habit it followed counts one override. After
Undo all, or once every line is undone, the group reads "Undone". The Imports done card
shows the same counts with **See them** (Ask, opened on that group:
`/ask?done=<groupId>`) and **Undo all**.

### Split Suggestion

The group and share Ask offers for a new expense that looks like the ones its
payer usually puts on Splits, asked as "You usually split this with {name}.
Add it to {group}?". Deterministic and read-only: a pure rule over the
owner's own expenses of the last 12 months, no AI, and it never writes; the
person answers it and the ordinary Splits switch (or Add to Splits on the
Apple Pay card) does the writing.

Canonical term:
- `split suggestion`

Code:
- `src/domain/split-suggestion.ts` (the rule, `SPLIT_SUGGESTION_POLICY`)
- `src/domain/pages/split-suggestion.ts` (loads the history)
- `SplitSuggestionDto` in `src/types/dto.ts`
- `POST /api/splits/suggestion` (src/index.ts)
- `src/client/ask-split-suggestion.js` (the card's side)

Important distinctions:
- The shop's own history decides (same normalised description, at least 2
  matching entries and 60% of them split in one group at one share). Only a
  shop with fewer than 2 entries falls back to the same category (at least 4
  entries, 75%), never Other or the income and transfer categories.
- A habit counts only when the owner paid and the split was shared between
  the owner and the other person only; mixed groups, tied habits, income,
  transfers, an entry already on Splits and other people's purchases give no
  suggestion.
- Ask offers only an even share, since the Splits switch saves an even split (shown as "half each", never "50/50").
- "Not this time" is kept on the card only; nothing is learned from it.

### Usually Shared

Past expenses that look like the ones their payer usually puts on Splits but
are not on Splits yet, listed on the Splits page as "Usually shared, not on
Splits yet" and, when asked, as an Ask change card. It is a sweep over the
same rule as the split suggestion: every expense of the last 90 days that is
on no split and whose owner is one of the two people Splits shares between is
judged by `suggestSplitForEntry` against the owner's own 12 months of history,
and one the rule would not suggest is left out. Entries are grouped by shop
(normalised description), owner, payer (the Split Payer rule), usual group,
usual share and currency. A
group says its shop, the usual split ("half each with Joyce in Baby River")
and its evidence ("Shared 8 of 9 times"; "similar purchases" when only the
category decided). Deterministic and read-only: no AI, and it never adds
anything by itself. The person ticks entries and taps "Add N" (over 10 asks
"Yes, add all N"; at most 200); the Add is one all-or-nothing command that
writes the same split rows as Add to Splits and an audit event, with Undo.
Nothing is learned from an Add (it only repeats a habit the rule already
found), and a statement-certified entry keeps its bank facts.

Canonical term:
- `usually shared`

The picked rows' "Add to Splits" on Entries is the manual route to the same
command: the person chooses one group and one share for every picked entry
(the payer's half each, 0% or 100%, the payer being whoever each row's wallet
says paid) instead of each shop's habit, so it
needs no history and also covers shops never shared before. It sends only
expenses not on Splits, the command refuses the rest by name (already on
Splits, income or transfers, an owner who is not one of the two people, a
group in another currency), the audit action is `split_expenses_added_chosen`
and its Undo `split_expenses_removed_chosen`. No new term: it is "Add to
Splits" for many entries (`POST /api/splits/expenses/add-chosen`).

Code:
- `src/domain/usually-shared.ts` (the sweep, `USUALLY_SHARED_POLICY`)
- `src/domain/pages/usually-shared.ts` (loads the bounded candidates and history)
- `UsuallySharedGroupDto` in `src/types/dto.ts`
- `GET /api/splits/usually-shared`, `POST /api/splits/expenses/add-usual` and
  `POST /api/splits/expenses/remove-added` (`src/server/usually-shared-route.ts`;
  commands `addEntriesToSplitsRecord` and `removeSplitExpensesRecord` in
  `src/domain/app-repository-splits.ts`)
- `src/client/splits-usually-shared.jsx` (the lazy section),
  `src/domain/ask-usually-shared.ts` (the Ask card)

Important distinctions:
- It never forks the split suggestion's policy: change a threshold there and
  this list follows (`tests/usually-shared.test.mjs` pins it entry by entry).
- Unsplit visits count against a shop's habit (the rule's 60%), so a shop
  split only now and then is never listed.
- The reads are bounded: candidates are the newest 500 within 90 days, history
  the newest 6,000 of the 455 days before.
- A group is one payer: Tim's and Joyce's purchases at one shop are two groups.
- Its figure ("View entries") opens `spent` narrowed to the group's entry ids,
  so Entries' Spent total equals the group's amount to the cent.

### Split Refund

A refund of a shared purchase, on Splits as a credit against that purchase.
The refund is an entry of money in; its split row copies the purchase's payer,
group and category, and its shares are the purchase's own proportion applied
to the refund amount (half each for a half-each purchase), stored negative.
So every balance, settle-up and spend that adds split shares up gives each
person back the part of the refund their share paid for, with no special
case. The row names the purchase it refunds (`refunds_split_expense_id`) and
is linked to the refund entry like any added entry.

Rules (owner decision, 2026-12-02):
- Always linked to the purchase it refunds. The app suggests the link: a
  refund from the same shop (the first words of the line, without refund
  words such as "REFUND", "CR" or "REVERSAL" and long numbers), on or after
  the purchase and within 180 days, no larger than what is left of it.
- Partial refunds are fine; a refund larger than what is left of the
  purchase (its total less refunds already on Splits) is refused, as is a
  refund in another currency, a refund of another refund, and an expense.
- No new share picker: the shares are copied, and the refund stays editable
  like any split (by its size; it stays a credit).
- A refund after a settle-up goes in the group's open batch. It never
  reopens or changes a closed settle-up or a simplified settlement.
- Never automatic: the person taps Add to Splits on the Splits page's
  "Things to check" line ("Refunds not on Splits yet", refunds of the last
  120 days). One all-or-nothing batch with a `split_refund_added` audit
  event; Undo is Remove from Splits (`remove-added`).

On the refund's entry each person's part reads as a positive amount (its
part of the money in), so person views count the refund at their share. On
Splits the payer reads "you owe back" and the other person "you get back",
each at the other person's part.

Canonical term:
- `split refund`

Code:
- `src/domain/split-refund.ts` (the shop match, `planSplitRefund`,
  `findSplitRefundSuggestions`, `SPLIT_REFUND_POLICY`)
- `loadSplitRefundSuggestions` in `src/domain/pages/usually-shared.ts` (one
  bounded join, date windows and a LIMIT), served as `refunds` by
  `GET /api/splits/usually-shared`
- `POST /api/splits/expenses/add-refund` (`src/server/usually-shared-route.ts`;
  command `addRefundToSplitsRecord` in `src/domain/app-repository-splits.ts`)
- `refundOf` on `SplitExpenseDto` and `SplitActivityDto`

### Card Suggestion

The card Ask asks about for a new expense at a shop the household has mostly
paid for on another card: "Past {shop} entries were on {card}. Was this on that
card too?", with "Yes, {card}" and "No, keep {current card}". Deterministic
and read-only (no AI): a pure rule over the household's own expense entries of
the last 12 months. It asks only; the card changes only on the person's Yes.

Canonical term:
- `card suggestion`

Code:
- `src/domain/card-history-suggestion.ts` (the rule, `CARD_HISTORY_POLICY`)
- `src/domain/pages/card-suggestion.ts` (the three reads)
- `POST /api/entries/card-suggestion`; Yes on a saved entry is
  `POST /api/entries/update-account` (`src/domain/app-repository-entry-account.ts`)
- `src/client/ask-card-suggestion.js` (the card's side)

Important distinctions:
- At least 3 entries at the same shop (same normalised description) and at
  least 70% of all of them on one other card. The entry itself, transfers,
  settle-ups, estimates (an original amount in another currency), entries
  older than 12 months and later entries are not history.
- The suggested card must be active and in the chosen card's currency; the
  move changes only the card (never the amount, date, note, owner or Splits).
- A statement-confirmed entry and an entry on Splits are never offered.
- "No" is kept on the card only; nothing is learned from it. It is a separate
  term from `ask habit` and `split suggestion`.

### Category Guess

The one category the category list puts first for an entry, tagged "Best
guess": the pick most likely to be right for that description. Deterministic
and read-only (no AI): it only orders the list, and the category changes only on
the person's pick, through the ordinary category change.

Canonical terms:
- `category guess` (the answer: a category name and where it came from)
- `category list` (the search, the best guess, then every other category
  alphabetically; one component wherever a category is chosen)

Code:
- `src/domain/category-guess.ts` (the rule, `CATEGORY_GUESS_POLICY`)
- `src/domain/pages/category-guess.ts` (one batched read: categories, rules,
  the shop's Ask habit, a bounded history read)
- `POST /api/entries/category-guess`
- `src/domain/category-everyday-words.ts` (the everyday-word map, also the
  aliases the list's search matches)
- `src/client/category-pick-model.js`, `category-pick-list.jsx`,
  `category-picker-host.jsx`

Important distinctions:
- The first layer with an answer wins: the household's category rules (first
  active match by priority), then an Ask habit for the shop (high or suggest
  confidence), then the household's own entries at the same shop over the last
  12 months (the most used category, at least 2 entries, the newest wins a
  tie; for a UOB PayNow line the entries with the same company code count
  first, whatever their payee text, see PayNow Reference), then the
  everyday-word map. No answer means no tag.
- Other, Other - Income and Transfer are never a guess, and a rule that files
  into Other is skipped. A category the household does not have is skipped.
- It is asked for once when a list opens, and only where an entry or its
  description is in hand (an Entries row, the entry forms, Ask drafts, import
  rows, a split expense). A list with no description (a category rule, a
  filter, a plan line) is just the search and the alphabetical categories.
- It is a separate term from `ask habit` (what Ask applies by itself) and
  `card suggestion`: it never writes anything.

### Shortcut Connection

One person's Apple Pay Shortcut connection: its own private key, Default
account order, default params and card for other currencies. The first
person's (the household owner's) is the household's original connection, so a
key installed before connections keeps working. An entry saved through a
connection always belongs to that connection's person, whatever the request
or the default params name; two people cannot hold the same key.

Canonical terms:
- `shortcut connection` (user wording: "this phone", "who is this phone for")
- `revoke` a connection (user wording: "Stop this phone")

Code:
- `src/domain/shortcut-connections.ts` (storage keys, parsing, default order)
- `src/domain/app-repository-shortcuts.ts` (load, save, revoke)
- `ShortcutConnectionDto` in `src/types/dto.ts`
- `POST /api/settings/shortcuts/save` (with `personId`) and
  `POST /api/settings/shortcuts/revoke`
- `findShortcutConnectionByKey` in `src/server/shortcut-gateway.ts`

Important distinctions:
- Stored in `app_settings`: `shortcut_api` is the first person's,
  `shortcut_api_person_<personId>` anyone else's. No table changed.
- A person with no saved list starts with their own cards first.
- The card for other currencies falls back to the household's (the first
  person's) when the person has not chosen one.
- A Worker secret (`SHORTCUT_INGEST_TOKEN`) answers for the first person only
  until that connection is stopped.

### AI Provider Status

One aggregate row about the optional Claude provider, kept so the app can
tell the household when Claude credits are running low or used up and ask
for a top-up in the Claude Console. The app cannot buy credits. Who sees it
is `AI_ALERT_EMAILS`: a list of Access emails, or `"*"` for everyone (what
`wrangler.jsonc` ships).

Canonical term:
- `AI provider status` (the row); `credit state` (its derived `ok`, `low`,
  `exhausted`, `capped` or `unknown`)
- `auto-balance` (the monthly pacing that orders the providers); `spend mode`
  (`claude_all`, `ask_only` or `basic_first`); `ask tier` (receipt read,
  entry draft, Ask answer wording) and `background tier` (monthly note, import
  explanation, category rules, statement fallback)

Code and storage:
- `src/domain/ai-provider-status.ts` (failure categories, spend estimate,
  state, viewer check, the three single-statement writes)
- `ai_provider_status` (one row, `provider = 'claude'`): last failure
  category (`credit_exhausted`, `spend_capped`, `auth`, `other`) and time,
  last success time, `estimated_spend_micro_usd` since the last top-up mark,
  and that mark's time and credit (`topped_up_credit_micro_usd`), plus
  `spend_month` (`YYYY-MM`, Asia/Singapore) and `month_spend_micro_usd`, the
  estimated Claude spend in that month, replaced by the next success of a
  new month (aggregates only)
- `GET /api/ai-assist/provider-status`,
  `POST /api/ai-assist/provider-status/topped-up`
  (`src/server/ai-provider-status-route.ts`); `AiProviderStatusResponseDto`

Important distinctions:
- Estimated spend is token counts from Claude's responses times configured
  prices (`AI_CLAUDE_PRICE_IN_PER_MTOK`, `AI_CLAUDE_PRICE_OUT_PER_MTOK`), not
  the Console balance. `low` means the estimate reached the warn amount;
  `exhausted` and `capped` come only from Claude's or the gateway's actual
  refusal (`credit balance is too low` / 402, or the gateway's 429), and a
  later Claude success returns the state to `ok`.
- A top-up mark is the owner saying how much credit they bought; it restarts
  the estimate and clears a `credit_exhausted` failure, not a gateway spend
  cap.
- Auto-balance is deterministic and uses no AI. The month's spend is
  compared with a pace line (`AI_CLAUDE_MONTHLY_TARGET_USD`, default 8,
  times day over days in the month): at or under it `claude_all` asks Claude
  first for everything; over it `ask_only` asks the basic model (Workers AI)
  first for background features and still Claude first for ask features; at
  90% of the target `basic_first` asks the basic model first for everything.
  The other provider is always the fallback, so a mode only changes the
  order. It also shows as `monthSpendUsd`, `monthTargetUsd` and `mode` on the
  status route and as one Settings line.
- Only owners listed in `AI_ALERT_EMAILS` (Cloudflare Access emails) see it.
  It is not household data: no prompt, image, response, error text or
  request id is stored, and it is not part of any page DTO.
- Shown in the app as the Claude credit notice on Ask (`low`, `exhausted`,
  `capped`) and the Ask and AI section in Settings
  (`src/client/claude-credit-model.js`, `claude-credit-status.js`,
  `claude-credit-notice.jsx`); "I've topped up" there is the top-up mark.

### No Longer Listed Entry

An entry an earlier activity export created that a later export of the same
account no longer lists, although the later export covers its date. An
activity export lists every charge the bank holds over its dates, pending
ones included, so the bank dropped it: usually a pending hold it released
(a Grab order held at IDR 502,200 before its discount, posted at IDR
375,500), or a charge it posted again at another amount, which then comes in
as the later export's own row.

Canonical term:
- `no longer listed entry`

Code and storage:
- `src/domain/import-no-longer-listed-entries.ts` (find, remove, restore)
- `ImportPreviewDto.noLongerListedEntries`; the commit takes the ones to
  remove as `noLongerListedEntries`
- `import_no_longer_listed_entries` (one row per removed entry, with the
  whole entry and its split links in `entry_snapshot_json`)

Important distinctions:
- The dates a file covers are, per account, its first to its last row's
  date. An entry dated before a later export's first row is not in question.
- Only an entry an export created and nothing else vouches for: provisional,
  not a foreign currency estimate, not a manual entry an export promoted,
  not a transfer. A purchase the user saved stays even when the bank row
  that updated it is gone.
- A foreign currency estimate an export updated from a row a later export
  no longer lists (Apple Pay saved a hold's amount, IDR 502,200; the card
  then charged IDR 375,500) is an unlisted estimate
  (`ImportPreviewDto.unlistedEstimates`). Its final charge prints another
  foreign amount, so it never pairs by itself: the preview offers the new
  rows of the same card within three days that print an amount in that
  currency, come from a payment app or name the shop. A row the user links
  updates the estimate as any export row does; left unlinked, the commit
  puts the estimate back on the bank facts it had before that export
  (usually its own saved amount; `kind = 'estimate_reopened'`, undone by
  the export's rollback).
- An entry any row of the file matched, skipped as a duplicate or left for
  review is still listed.
- The commit removes them unless the user keeps them (one choice for all),
  in the import's own batch. Rolling the import back re-creates them with
  their split links.
- A removed entry that is clearly the same charge as one new row of the
  file (the charge posted again: same account and direction, at most 7
  days apart, the same shop, within a tenth of the amount, and no other
  removed entry or new row fits either) names it as `replacedByRowId`. The
  commit moves the entry's split expenses (which follow the new amount, as
  a linked split does) and settle-ups, its trip or event, its category and
  its note (only when the row has none) to that row, in the same batch. A
  split in a settled simplification or batch is left unlinked rather than
  refuse the import. Anything less clear names no replacement and the
  split is left for the person. `src/domain/import-replacement-rows.ts`. An earlier export whose entry a later export removed is
  rolled back only after the later one.
- An official statement does the same at statement time through the
  statement reconciliation (superseded rows): a provisional export row the
  PDF does not contain is removed when the rows' total exactly explains the
  statement's difference. The export check catches it weeks earlier and
  does not depend on the totals. A superseded row hands its split, trip or
  event, category and note to its replacement by the same rule (a
  foreign-currency charge the export listed at an interim amount and the
  statement at its final one).

### Charged Again

An entry the person made (an Apple Pay tap, an Ask entry, one made by hand,
a purchase sent from another app) that a bank file covers and does not list,
while exactly one new row of the file is the same purchase at a different
amount: the shop cancelled the first charge and charged again (a Babes N Tots
tap of 48.20 on 3 Dec; the card lists BABES N TOTS at 52.70 on 4 Dec). Before
this, the import added the row beside the entry and the purchase counted
twice.

Canonical term:
- `charged again` (the review says "Charged again at a different amount")

Code and storage:
- `src/domain/import-charged-again.ts` (find, the preview's details, the
  commit's removal, the rollback's restore); `src/client/import-charged-again.jsx`
  and `import-charged-again-model.js` (`selectChargedAgainEntries` lists them
  with the choice that will be committed)
- `ImportPreviewDto.chargedAgainEntries` (`ImportChargedAgainEntryDto`,
  present only when there is one), for activity exports and statements; the
  preview takes `chargedAgainReplacedIds` (a statement's check leaves those
  entries out of its balance) and the commit `chargedAgainReplacements`
  (`{ transactionId, rowId }`)
- `import_charged_again_entries` (one row per replaced entry: the whole
  `transactions` row, its split and settle-up ids and its trip)
- audit events `entry_replaced_by_bank_charge` (commit) and
  `entry_restored_by_import_rollback` (rollback)

Important distinctions:
- The pairing is the replacement rule of a no longer listed entry
  (`import-replacement-rows.ts`: same account and direction, at most 7 days
  apart, the same shop, within a tenth of the amount, unique both ways,
  weighed together with the export entries the bank could also have
  dropped), at a different amount only: the same amount is an ordinary
  match and pairs as before.
- Only the person's own entry: provisional, no bank row yet (no import), not
  a transfer, not a foreign currency estimate (those keep their unlisted
  estimate path), with no plan link, settle-up check or transfer link the
  replacement cannot carry, and not offered as a wrong-card Apple Pay
  duplicate. A statement-confirmed entry is never offered.
- The file covers the entry: its date is on or after the file's first row
  for the account (a statement: its period's first day) and at least 3 days
  before its last, so the entry's own charge had time to post.
- The person chooses per entry. **Keep both** is the default (what an import
  did before: nothing of the person's is removed unless they ask), and the
  row imports as a new entry. **Use the bank's charge** removes the entry
  in the commit's batch, after checking every fact again, and its split
  (following the new amount), settle-ups, trip, category and note (when the
  row has none) move to the row, as for a replaced export entry. A purchase
  from another app follows it too. On a statement the pick re-runs the
  check, which then balances without the entry.
- Rolling the import back puts the entry back whole, with its split on its
  own amount, its settle-ups and its trip. A later statement that
  superseded the bank's charge (and took the split) is rolled back first;
  until then the import's rollback is refused, so the purchase never counts
  twice. What moves with the entry at commit runs only if its guarded
  removal did: an entry edited since the preview keeps everything.

### Wrong-Card Apple Pay Duplicate

An Apple Pay entry (saved by the Shortcut) on a card whose own activity file
should list it and does not, while the same purchase is a bank row on another
card of the household. The purchase was paid with the other card; the entry is
counted twice until it is removed. Real case: three entries dated 11 Oct on
UOB Lady's Card (Cold Storage 1.80, CS Fresh 9.70, FairPrice 7.84) for
purchases made with UOB One Card, whose 14 Oct export holds the same three
rows; the Lady's Card export covering 11 Oct does not list them, so the card
was overstated by 19.34.

Canonical term:
- `wrong-card Apple Pay duplicate`

Code and storage:
- `src/domain/wrong-card-apple-pay-duplicate.ts` (the confidence rules, pure)
- `src/domain/import-wrong-card-duplicates.ts` (the bounded reads, the DTOs,
  the commit's removal, the rollback's restore)
- `ImportPreviewDto.wrongCardDuplicates` (`ImportWrongCardDuplicateDto`,
  present only when there is one to mention); the commit takes the confirmed
  ones as `wrongCardDuplicates` with every previewed row as `reviewedRows`
- `import_wrong_card_duplicates` (one row per removed entry, the whole
  `transactions` row in `entry_snapshot_json`, the twin's entry in
  `twin_transaction_id`)
- audit events `entry_removed_as_wrong_card_duplicate` (at commit) and
  `entry_restored_by_import_rollback` (at rollback)

Confidence rule (fixed, never learned). The Apple Pay entry is a candidate
when it is an expense the Shortcut saved (its reference starts `shortcut:`),
still provisional, never matched to a bank row (no import), not a transfer,
and no row of the file claims it. The twin is a bank row of another card (an
export or statement row nothing else vouches for: not a promoted manual entry,
not an Apple Pay or Ask entry, not an estimate, not a transfer) with the same
amount and currency, a date within three days (the purchase day or the posted
day), and a shop word in common (a word counts when it is the same or one cut
short of the other, four letters at least: `Cold Storage-Star Vist` and
`COLD STORAGE-STAR VISTA`). The twin is a row already in the ledger or a new
row of the file being imported, so the check runs when the second of the two
files lands, in either order.
- `high` (offered for removal) needs all of: the card's file covers the entry's
  day (this file's first to last row, or an earlier import's own rows); the
  day is at least the card's posting lag behind (three days, longer when the
  card's own Apple Pay entries took longer to post, never over seven); no
  row of the same amount within three days on the entry's own card, in the
  ledger or the file; exactly one twin; no other open Apple Pay entry that
  could claim the twin (one-to-one); the dates at most two days apart; a strong
  shop-name match (two shop words, or the only word of at least five letters);
  no split, settlement or plan link; not a foreign currency estimate; the two
  cards' owners compatible (the same person, or either card shared).
- `medium` (a note, no removal) is only a near miss on a soft rule: dates
  three days apart, a partial shop name, a link, an estimate, or another
  person's card.
- `low` (never shown) is any failure of the premise: the file lists the entry,
  does not cover its day, the entry is newer than the posting lag, a
  same-amount row sits on its own card, several twins (a daily repeat), a
  contested twin, or no twin.
- The score (0 to 100) and the reason codes are for tests and the audit event;
  the tier decides. `high` never scores under 75.

Important distinctions:
- It is never automatic. The preview offers; "Remove from <card>" asks in a
  dialog; only a confirmed removal is sent, and the commit judges every one
  again from the ledger as it is then and the file as it is being committed.
  Anything short of `high`, a different twin, an entry the same commit would
  pair with a row, or a repeated entry stops the whole commit before anything
  is written. There is no "do this for me next time".
- Only activity files (CSV/XLS). A statement PDF is reviewed card by card
  against its balance (statement mismatch diagnosis, `wrong_account` and
  `not_on_statement`), and the Settings statement comparison removes a
  provisional second copy it matched to another entry
  (`remove_duplicate_entry`); neither reads these rules.
- An entry saved without the Shortcut's request id carries no Apple Pay
  marker and is never offered.
- Rolling the import back restores each entry whole (same id, dates, note,
  category, owner and reference). Rolling back the import whose bank row was
  the twin is refused while the removal stands. Rolling back the removing
  import is refused ("a later import updated one of its entries") while a
  later import replaced the twin (a statement superseded it, or an export
  removed it as no longer listed): the entry would come back beside the
  bank's newer row and the purchase would count twice. Each removal keeps
  its twin's entry for this (`twin_transaction_id`).

### Statement Correction

A statement fix for data that is already saved, applied from the Settings
statement comparison. It is written at once, never automatically, and can
be undone. Not part of any import, so an import rollback never undoes it.

Canonical term:
- `statement correction`

Code and storage:
- `src/domain/statement-compare-projection.ts` (the diagnosis after commit,
  read only) and `src/domain/app-repository-statement-corrections.ts`
  (apply and undo)
- `statement_corrections` (one row per correction; a removed entry keeps its
  whole row in `entry_snapshot_json` for the undo)
- audit events `entry_moved_by_statement_compare`,
  `entry_removed_as_statement_duplicate` and `statement_correction_undone`

Kinds:
- `move_to_statement_account`: the entry moves to the card the statement
  lists it under. That card needs a saved statement for the month.
- `remove_duplicate_entry`: a provisional second copy of a purchase is
  removed because the statement matched the purchase to another entry with
  the same signed amount.

Important distinctions:
- Only provisional entries that are not linked as transfers; a removal is
  also refused for an entry linked to a plan, a split or a settlement.
- All corrections in one request together must not unbalance a saved
  statement that matches now.
- Undo moves an entry back only if it is still where the correction put it,
  and restores a removed entry only if its import is still in place.
- Rolling back an import is refused while a removal it covers is in place:
  both copies would be gone.

### Reconciliation Exception

A persisted balance-trust issue that remains open or resolved outside a single
import preview. It records problems that block or weaken confidence in a fully
trusted account balance.

Storage:
- `reconciliation_exceptions`

Relationships:
- belongs to one `household`
- may point to one `account`
- may point to one `ledger entry`

### Ledger Check-up

One explicit, read-only report that lists problems in the household's own data
in plain words, each with the evidence behind it, how sure the app is, who it
touches and, where the app already has a fix, a link to that fix (owner
decision, 2026-10-27; `docs/proposals/ledger-checkup.md`,
`docs/audits/ledger-checkup.md`). User-facing name "Check my books". Phase 1
is the engine and the API; phase 2 is the page (`/check`,
`docs/flows/check-flow.md`); phase 3 is the correction of a settled period.

Canonical terms:
- `ledger check-up` (the report), `finding` (one problem in it)
- `tier`: `high` ("Needs fixing"), `check` ("Worth checking"), `note`
  ("Good to know")
- `kind`: `wrong_card_duplicate`, `duplicate_split`, `duplicate_entry`,
  `unmatched_transfer`, `statement_gap`, `statement_join`, `stale_estimate`,
  `balance_mismatch`, `plan_overspent`, `plan_line_unpaid`,
  `plan_line_no_category`, `settled_period_error`, `other_category`,
  `odd_entry`, `quiet_account`, `sent_purchase_look` (a purchase another app
  sent that needs a look and is on no trip, or on a trip since deleted: the
  trip page's own line and action, `src/domain/intake-look.ts`; one on a trip
  shows on that trip's page), `unlisted_entry` (an entry not in any bank file,
  "Not In Any Bank File" below)
- `evidence key`: the hash of the facts that make a finding true
- `dismissal` ("This is fine")
- `clear transfer pair`: two unlinked transfer entries that can be linked with
  no doubt (rules below; user-facing "clear pairs", "Link these N clear
  pairs")

What the page calls them (user-facing names; the canonical terms above never
reach the screen, `src/client/copy/check-copy.js`): a `finding` is "a problem"
or "a thing"; `high`, `check` and `note` are the three sections "Needs fixing",
"Worth checking" and "Good to know"; the seventeen `kind`s sit under eleven
headings, one group each: "Purchases that may be on the wrong card"
(`wrong_card_duplicate`), "Possible duplicates" (`duplicate_entry`,
`duplicate_split`), "Transfers waiting for their other side"
(`unmatched_transfer`), "Missing statements" (`statement_gap`), "Estimates the
bank never confirmed" (`stale_estimate`), "Balances that don't match"
(`balance_mismatch`, `statement_join`), "Plan problems" (`plan_overspent`,
`plan_line_unpaid`, `plan_line_no_category`), "Settle-up mistakes"
(`settled_period_error`), "Tidy-ups" (`other_category`, `odd_entry`,
`quiet_account`) and "Purchases from another app that need a look"
(`sent_purchase_look`, in Worth checking) and "Not in any bank file"
(`unlisted_entry`, in Good to know); a dismissal is "This is fine" (hidden, with "Undo" and "Show
again"); the evidence is "the entries or statements behind it".

Fixing from the page (2026-10-29; `docs/flows/check-flow.md`, "Fixing and
coming back"): a `fix in place` is a problem fixed over the page by a dialog
the app already has ("Link these two", "Open transfer details", "Correct
this"); a `return marker` is what Check leaves before it sends the person to
another page, so that page offers "‹ Check my books" and Check puts itself back
("Fixed. N things left." / "Nothing changed."). Neither adds a record, a table
or a write path.

Code and storage:
- `src/domain/ledger-checkup/` (one module per detector, `registry.ts`,
  `loader.ts`, `runner.ts`), `src/domain/pages/ledger-checkup.ts`,
  `src/server/ledger-checkup-route.ts`
- the page: `src/client/check-panel.jsx` (lazy route `/check`),
  `check-model.js` (view-model), `check-data-owner.js` (the one owner of the
  report), `check-api.js`, `copy/check-copy.js`, `check-route.css`
- `GET /api/ledger-checkup[?view=&dismissed=1]`,
  `POST /api/ledger-checkup/dismiss`, `POST /api/ledger-checkup/undo-dismiss`,
  `POST /api/ledger-checkup/move-entry` and `/undo-move-entry` ("Not In Any
  Bank File")
- clear pairs: `src/domain/ledger-checkup/clear-transfer-pairs.ts` (the pure
  rule), `src/domain/pages/ledger-checkup-clear-pairs.ts` (preview),
  `src/domain/app-repository-transfer-bulk-link.ts` (the command),
  `src/domain/transfer-link-statements.ts` (the writes it shares with the
  single link), `GET /api/ledger-checkup/clear-pairs[?view=]` (preview) and
  `POST /api/ledger-checkup/clear-pairs` (link), the report's
  `clearTransferPairCount`; client `check-link-pairs-dialog.jsx`
- a dismissal is one `app_settings` row `ledger_checkup:dismissed:<finding id>`
  (`{ evidenceKey, kind, dismissedAt }`) and an audit event; no new table

Important distinctions:
- A finding is shown only when its rule can be proven from the household's
  records. False positives are worse than misses, so a near miss is a lower
  tier, never a louder one. `high`: every gate of the rule holds, the records
  themselves prove it. `check`: the premise holds but a soft gate failed, or the
  rule can say "this does not add up" and not why. `note`: a tidy-up.
- The report never changes data. The one write is the person's "This is fine"
  (and its undo): all-or-nothing with its audit event. A dismissed finding stays
  hidden for the same evidence and comes back when the evidence changes.
- The full report runs only when the person opens it: no schedule, no
  background job, no cache, no AI. One exception (owner decision,
  2026-12-18, changing the earlier "only when asked"): the cheap Needs fixing
  check, today the unlinked transfer pairs (`unmatched_transfer`, tier
  `high`), runs with Ask's To do (`GET /api/reminders`, "Reminder" below),
  with the check-up's own read, detector, dismissals and clear pair rule.
  Worth checking and Good to know stay on `/check`, and the other Needs
  fixing kinds stay there too until their reads fit the reminders' budget
  (`duplicate_entry` reads ~43k rows on the 10k household; `wrong_card_duplicate`
  needs a second round trip). It reuses the matchers the app already trusts (the wrong-card
  rules, the transfer candidate ranking, the Splits matcher, the open-period and
  settle-up coverage rules, the statement balance functions, the Month link
  dialog's reasons) and never defines a second meaning of "the same purchase".
- A finding names the existing fix (a link into Entries, Splits, Imports,
  Settings or Month) or says "No fix yet" (a settled-period error gets
  "Correct this settled mistake", a Split Correction, where one can be recorded).
- A `settled_period_error` is a settle-up that counted something twice, or a cost
  that was removed after it counted it. Its effect is stated per person: each
  person who owed the payer a share of the extra copy was charged that much too
  much, and the payer was paid that much too much. The finding is silent while a
  live Split Correction names the extra copy, and is reported again when the
  correction is undone.
- Money moving between the household's own accounts misstates no total, so an
  unlinked transfer pair is `high` for confidence and carries no money at stake;
  the report counts findings per kind so a screen can set many of them apart.
- A `clear transfer pair` (owner approval, 2026-10-27) is the one fix the
  check-up can make in bulk, and only for zero doubt. Both sides are unlinked
  transfers the check-up's own read weighed (not held by a settle-up or a
  settlement check, not dismissed in the transfer review, at least 7 days old,
  on a known account that is not an investment account), one out and one in,
  on different accounts, the same amount to the cent in the same currency, at
  most 7 days apart, and the finding for the pair is not marked "This is
  fine". Each side must have exactly one possible match on another account and
  it must be the other side: the possible matches are every unlinked entry of
  the same amount and currency within 7 days on another account, of any type
  (stricter than the check-up's own "plausible partner", so a lookalike is
  never argued away). Fourteen monthly $450 transfers are therefore fourteen
  clear pairs (a month apart is no rival), and a same-amount entry a few days
  away keeps both pairs out. The one exception (owner approval, 2026-12-02):
  an ordinary entry on the other side's own account that moves money the same
  way as this side (a purchase on the card being paid, or money in on the
  account that paid) is never a rival, since that account's side is already
  the other transfer. Every clear pair is also a `high` finding. The same rule
  offers card payments at import (see "Transfer Group").
- Check my books shows the clear pairs as one grouped line in "Transfers
  waiting for their other side" (the newest three, "and N more" with their
  months, and "Link these N clear pairs") instead of one card each: the
  report still counts their findings (`kindCounts`, `tierCounts`) but leaves
  them out of `findings` (`listedApartIds`), and sends `clearTransferPairs`
  (the newest three and the month range).
- "Link these N clear pairs" links the pairs the person was shown that are
  still clear when they confirm: the server recomputes the clear pairs, refuses
  any id that no longer qualifies (named in the result as changed since they
  looked, never guessed at) and links at most 100 per request. The writes are
  the single link's own (`buildTransferLinkStatements`: one transfer group per
  pair, sender a transfer out and receiver a transfer in, Transfer category, a
  `transfer_linked` audit event per pair) in one `db.batch()` with one refresh
  marker per affected month: all-or-nothing for the whole request. There is no
  bulk undo; each pair is unlinked from its details like any other. Linking is
  the moment a pair's transfer purpose is learned (see "Transfer Purpose").


### Not In Any Bank File

An entry the person or one of their tools made (Apple Pay, Ask, a manual add,
a purchase another app sent; no import), still provisional and not a
transfer, on an account with a saved statement whose period covers the
entry's day and the 7 days the bank takes to post it, that the statement did
not certify or list (friction fix 3, owner approval 2026-12-15). User-facing
heading "Not in any bank file", in Check my books' Good to know; finding kind
`unlisted_entry` (`src/domain/ledger-checkup/unlisted-entries.ts`). An Apple
Pay copy the wrong-card check already names is left to it. It says only that:
usually the tap was on another card, or the shop cancelled it.

Canonical terms:
- `unlisted entry`: the entry above
- `bank row candidate`: the one imported row (a statement or export row, or
  one a statement certified; never a hand-made entry) on another account of
  the household with the same amount, currency and direction, dated at most 3
  days apart, that has not already taken in a hand-made or tool-made entry and
  that no other open entry could also be. Two or more, or a contested one,
  means no candidate.
- `entry move` ("Move to {account}"): the unlisted entry merged into its bank
  row candidate in one all-or-nothing command
  (`src/domain/app-repository-unlisted-entry-move.ts`): the bank row takes its
  category, its note (when it has none), its trip, its split and its plan
  link, the entry is removed, with an `entry_moved_to_bank_row` audit event.
  The command judges the entry again by the same rule first. A split's
  settled facts never change (the amounts are equal; only its bank link
  moves, which the settlement lock allows); a lock refusal is shown in its
  own words. Undo (`entry_move_to_bank_row_undone`) puts the entry back whole
  and the bank row as it was, from the move's record in
  `unlisted_entry_moves`. Rolling back the import the bank row came from
  puts the entry back the same way in the rollback's own batch (before the
  row is removed) and closes the move (`entry_restored_by_import_rollback`,
  `src/domain/unlisted-entry-move-statements.ts`). The move's batch starts
  with its record, written only while the entry is still as read; otherwise
  the whole batch is refused and nothing moves.

Other actions use what exists: "Move to another card" opens the entry, where
its Wallet is changed; "Remove" is the Entries delete with its split question;
"This is fine" is the check-up's dismissal.
### Reminder

What is coming up or waiting for the person, shown as a short card in the
"To do" list at the top of Ask (chat mode; the section was "Reminders" until
2026-12-18) and as a dot on the Ask tab. To do is the one place that asks the
person for something (owner decision, 2026-12-18): Check my books' Needs
fixing, bank files sent from the phone, possible split links and category
suggestions joined it, and the Settings tab's number went. Computed by fixed rules from
data the app already holds (`src/domain/reminders/`, one function per kind),
never by AI, never pushed, emailed or sent anywhere. Read through
`GET /api/reminders[?view=]` (read-only; at most 20; kinds, dates, minor
amounts and names only; the words are fixed templates in
`src/client/copy/reminders-copy.js`). Flow: `docs/flows/reminders-flow.md`;
rules, false-positive analysis and budgets: `docs/audits/reminders.md`.

Canonical terms:
- `reminder`: one occurrence of one kind for one subject, with a stable key
  (`card_bill:<account>:<statement month>`, `statement:<account>:<month>`,
  `splits:settle_up:<checkpoint>` or `splits:group:<group>:<oldest open
  date>`, `price:<period>|<payee>:<first new charge date>`,
  `month_close:<month>`, `quick_words:<person>:<newest entry>`,
  `scheduled_check:<account>:<first short day>`,
  `needs_fixing:transfers:<hash of the findings>`, `waiting_files:<newest
  file>`, `split_links:<hash of the links>`, `category_suggestions:<hash of
  the suggestions>`). Next month's statement is a new reminder; a new problem,
  file, link or suggestion is a new key, so it lights the dot again.
- kinds: `card bill due`, `statement not imported yet`, `Splits balance
  waiting`, `subscription price change`, `month leftovers` (the
  `month_close` kind), `tax relief
  room`, `need a few words` (quick payments of the last 3 days with only
  their amount, DOMAIN.md "Quick Entry"; it opens the quick pad's list in
  Ask), and the To do kinds (2026-12-18): `scheduled check` (Money insights'
  warning that a bank account's statement balance can't cover payments due,
  "Account Routine"; opens Summary), `needs fixing` (the unlinked transfer
  pairs Check my books calls Needs fixing; "Link both" opens the check page's
  clear pairs dialog, "This is fine" is its dismissal), `waiting files` (bank
  files sent from the share sheet, "Waiting File"; opens Imports), `split
  links` (the Splits page's possible split links for the view; opens Splits'
  review) and `category suggestions` (the Settings list; opens Settings at
  it)
- `waiting on the bank`: Apple Pay payments in the view still waiting for
  their amount or shop ("Waiting Tap"). Since 2026-12-18 not a reminder: the
  bank file fills them in, so Ask only counts them (`waitingOnBankCount`) in
  one muted line after the cards, which never lights the dot, never counts
  in To do's number and never makes the list non-empty. Entries' card for
  them is unchanged
- `Nothing needs you`: the one mint line To do shows when nothing is on it
  (the phone page and the docked panel only; never the popup, never after a
  failed read, and never when the answer says a To do read failed,
  `todoIncomplete`)
- `Later`: put one reminder away until a day (Tomorrow, In 3 days, Next week
  (the coming Monday)), or for good with the kind's own words ("Not for this
  bill / statement / balance / month", "Paid from another account" on a card
  bill, "Got it" on a price change). The scheduled check, waiting files,
  split links and category suggestions have only the dated choices; Needs
  fixing has "This is fine" (the check-up's own dismissal, on the server)
  instead of Later. Kept on this device only
  (`localStorage` `monies.reminders.v1`, versioned, pruned after 90 days,
  every access in `try/catch`); never the server, never the other person's
  device
- `month leftovers`: the `month_close` card, for a month that has ended once
  every statement account has its statement for it: only the blockers of the
  "Done Month" rule still left (expenses in Other, unconfirmed foreign
  currency estimates, Splits to settle), each a row with the one action that
  settles it (Entries filtered to Other for the month; the Month page's
  wrap-up, whose row opens exactly the estimates; Splits). Never a checklist
  of what passed and never the note. A done month shows nothing, except the
  one mint "September is all in" line once on a device that showed its card
  open. Derived: nothing records a month as closed
- `new reminder`: one this device has not shown in Ask yet, or one back from
  Later; the only thing that lights the Ask dot (the `conversation in
  progress` dot, one dot for both)

Important distinctions:
- A reminder is what is coming up or what to do next; the Ledger check-up
  ("Check my books") is the full report of what looks wrong. Only its cheap
  Needs fixing check is a To do (the `needs fixing` kind, the same findings
  and dismissals); otherwise a reminder never repeats a finding: the
  missing-statement reminder is the next statement not yet in, the
  check-up's `statement_gap` is a month between two statements.
- Reminders clear themselves when the thing is done (the statement imported,
  the payment recorded, the settle-up paid, the entry categorised); there is no
  manual "done".
- `Card bill due` is the `card bill` rule (see "Card Bill"): from 7 days
  before the due date, and for 30 days after it while less than the minimum
  is paid. A payment from a bank not imported yet is not seen; "Paid from
  another account" hides that bill on this device.
- While a `card bill due` or `scheduled check` card is shown, "Since you
  last looked" leaves out the same headline. One card per subject: a
  month's leftovers leave out only the Splits balance (the settle-up or the
  group) a `Splits balance waiting` reminder in the list says, and then do
  not say "Everything else checks out" ("…and Splits has its own card");
  any other open balance stays a row. On a device that put that Splits
  reminder away, the month's card shows the balance again ("1 to settle").
  A month whose only leftover is a balance its reminder says shows no card
  of its own. A late statement is always its own `statement not imported
  yet` card, never a leftover row (the month's card waits until every
  statement is in).
- With money hidden the cards show `••••`, no tone and no words that say
  who owes whom.

## Relationship Map

At a high level:

- a `household` contains the full graph
- `people`, `institutions`, `accounts`, `categories`, and rules are reference data
- `import batches` and `import rows` capture source traceability
- `ledger entries` are the normalized financial facts
- `entry splits` and `transfer groups` refine ledger-entry meaning
- the `split workspace` is a separate shared-expense workflow that can link back
  to ledger entries without replacing them
- `month plan rows` capture intent
- `plan-entry links` connect intent to actual ledger facts
- `month snapshots` summarize derived results
- `statement checkpoints`, `reconciliation certificates`, and
  `reconciliation exceptions` model balance trust and proof

## Synonym Guardrails

Use these terms consistently in future work:

- Say `ledger entry` or `entry`, not `transaction`, unless you are explicitly
  talking about the `transactions` table or compatibility code.
- Say `statement checkpoint`, not `balance snapshot`, for
  `account_balance_checkpoints`.
- Say `investment statement value` (UI: "worth") for what an investment
  statement says an account was worth, never `balance` or `checkpoint`.
- Say `import batch`, not just `import`, when the batch boundary matters.
- Say `import row`, not `raw transaction`, for source rows before normalization.
- Say `entry reconciliation`, not only `duplicate detection`, when the task is
  to decide whether two source rows refer to the same economic event.
- Say `transfer group` for the link record and `transfer entry` for each ledger
  row inside the pair.
- Say `split expense` for the Splitwise-style record and `shared ledger entry`
  for a shared row in the ledger. They are related but not interchangeable.
- Say `shared ownership` when you mean the ledger-entry ownership state.
- Do not describe `shared` as a person or virtual household user.
- Say `month plan row`, not `budget row`, unless you specifically mean the
  `budget_buckets` section. `plan line` is the user-facing word for one in
  Ask's plan drafts, not a separate entity.
- Say `month snapshot`, not `monthly plan summary`, for generated dashboard
  rollups.
- Say `statement fix` for an approved correction from the statement check,
  not `auto-fix` or `auto-correction`: nothing is applied without approval.
- Say `finding` for one problem the ledger check-up lists, not `alert`,
  `warning` or `issue`; say `dismissal` ("This is fine"), not `ignore` (the
  category rule `ignore` is another thing).

## Current Canonical Boundaries

These boundaries are important enough to preserve explicitly:

- Source data vs normalized data:
  `import row` -> `ledger entry`
- Matching workflow vs proof workflow:
  `entry reconciliation` != `statement reconciliation certificate`
- Ledger ownership vs split workspace:
  `entry split` != `split expense share`
- Ownership type vs person identity:
  `shared ownership` != a third `person`
- Transfer linkage vs transfer facts:
  `transfer group` links transfer entries but does not replace them
- Transfer purpose vs settle-up:
  a `transfer purpose` says what a transfer between two people pays for and
  moves spending between their views only; a settle-up clears a Splits
  balance. One transfer is never both
- Skew candidate vs transfer group:
  a `skew candidate` only flags entries that look like an unlinked transfer
  or settlement; it never links, refiles or matches anything itself
- Ledger check-up vs repair:
  a `finding` only says what is wrong and how sure the app is; it never changes
  a ledger, split, plan or statement row. The fix is an existing, explicit
  action the finding links to, or "No fix yet"
- Planning vs actuals:
  `month plan row` != `ledger entry`
- Proof vs balance anchor:
  `statement reconciliation certificate` != `statement checkpoint`
- Balance anchor vs market value:
  `statement checkpoint` != `investment statement value`: the first is
  reconciled to ledger activity, the second never is
- AI assistance vs financial fact:
  an `AI suggestion` is an optional, non-authoritative draft or ranking. It is
  never a ledger entry, category rule, statement checkpoint, reconciliation
  certificate, or transfer group until the user completes the existing review
  workflow.
- Entry draft vs ledger entry:
  an `entry draft` is a transient reading of a typed sentence with a source
  per field. It is never stored, and only the user's confirmation, through
  `/api/entries/create`, makes it a `ledger entry`.
- Money answer vs financial fact:
  a `money answer` restates figures the screens already show; its wording
  may be AI-phrased, but it never computes, certifies or changes a figure,
  and a `check before an answer` changes nothing until the person taps
  Mark as settlement or Link as transfer.
- Entry card vs ledger entry:
  an `entry card` (Ask page) is a draft on screen. It becomes a ledger entry
  only when the person saves it through the normal create route; a typed
  sentence, a receipt or AI only fill it in.
- Financial insight vs monthly note:
  a `Financial insight` is a transient explanation of the already-visible
  Summary, Month, Entries, or Splits figures. It updates with that view's
  filters and uses computed wording only (no AI rewording: the headline is
  the bold fact and its think line as written). It is not saved as a Monthly
  Note, does not recalculate totals, and never changes the ledger or plan. A
  financial insight speaks only of what its page counts: full cash flow on
  Summary and Month, the month's whole list on Entries (whatever filter is
  on), and settlement obligations on Splits. It never predicts spending and
  is never a safe-to-spend figure, a month-end balance or a savings target;
  its one look ahead is the `scheduled check` (see "Account Routine"). Its
  user-facing name
  is `Money insights` ("Household money insights", "Ethan's money
  insights"); code calls it the check-in (`money-signals/checkin.ts`,
  `FinancialInsight`).
- Money insights, check-in signal and signal kind:
  `Money insights` show one `check-in signal` as its headline: a small,
  deterministic rule over data the page already loaded that either fires
  with its numbers or stays silent (`src/domain/money-signals/`). Each
  signal has a `signal kind` (code name in brackets), shown as a chip in
  plain words: `To do` (`quick_fix`: makes the numbers right or settles an
  obligation: a statement gap, a card bill due within a week or overdue
  with no payment yet, a planned bill with no payment linked, a month's
  plan that spends more than its planned income (savings rows are part of
  its planned spend, never added again; month in progress or ahead only), a split
  balance, entries in Other, a trip still in Other, a settlement payment
  waiting to be matched, and the account routine's moved income, missed
  payment, own-account transfer counted as income and scheduled check),
  `Something to think about`
  (`bigger_question`: a pattern worth a decision; at most one at a time),
  `Worth knowing` (`worth_a_look`: may be fine but easy to miss, such as a
  card's bank charge with no reversal or a bank account's charges), `Going well` (`going_well`), `Fun fact`
  (`just_for_fun`: trivia from the user's own data, shown only when the
  headline is not a `bigger_question`) and `Big picture` (`long_view`: a
  quieter zoomed-out line: keep rate,
  cushion, fixed costs, same season, share of costs). A signal carries 3 to
  5 approved phrasings with the same numbers and one or more `ways to think
  about it` (think lines); each phrasing with each think line it may pair
  with is a `wording`. `Headline order` is kind, then money involved, then
  not recently seen; a `moment` (payday, a bonus, bills coming up, pace)
  comes right after the bigger question.
- Notability, steady signal and turn:
  a signal that is true almost every month (the five largest entries'
  share, the subscriptions total, months under plan, plan left, savings on
  plan) has a `notability` test for when its numbers are unusual. When they
  are not, it is a `steady signal`: it never leads, and is listed under
  "Also" only beside something notable. A steady signal may have a `turn`,
  one month of each quarter by the period, in which it may still lead. A
  period with nothing notable leads with a Going well that fires, otherwise
  the calm line.
- Period, year rule and trivia type:
  the `period` is the month a check-in is about: Month's and Entries'
  month, the last month of Summary's range, the current month on Splits.
  The `year rule`: for one page and view, nothing that rotates (the Just
  for fun line, a recurring signal's wording, which long view leads, the
  quote, the calm line) is shown for a period and again in the eleven
  periods before or after it. It is chosen from the period itself
  (`money-signals/rotation.ts`), never from visit time or browser memory.
  A `trivia type` is one kind of Just for fun line (`smallest`,
  `longest-run`, `payer`); each page places its types in twelve month
  columns, and a period reads only its own column (the type whose turn it
  is, then its reserves). Month and Entries share no trivia type.
- Cushion:
  the `cushion` is the Summary long view "bank balances would cover about N
  months of your usual spending": bank accounts only (never cards), against
  the range's average monthly actual spend. It is perspective, not a target.
- Visit memory, rest, quiet visit and sorted:
  `visit memory` is what one browser remembers about a page and view (and
  group on Splits): which signals were present and shown, when, and the
  numbers last seen. It only adds to the year rule (rests, what changed,
  sorted, quiet visits) and is never needed for it. It lives only in localStorage and is
  never sent to the server or AI. A shown headline `rests` for three days
  unless its numbers move by 10% or $50 (then it leads with the change); a
  `quiet visit` is a visit soon after the last one with nothing new, shown
  as one short line; `sorted` is the one-time Going well line when a quick
  fix clears.
- Money consequence map (retired):
  the `Money consequence map` was a row of cards under "See all insights"
  (money left so far, plan position, a same-season comparison, snapshot
  confidence and a one-repeat scenario). It was removed from every page in
  September 2026 because it repeated what the check-in signals already say;
  the one-repeat scenario went with it because it bordered on a forecast.
  Plan variance, the same-season comparison and bank-proof gaps are now
  only check-in signals (a Worth a look or Bigger question about the plan,
  the same-season Long view, the statement-gap Quick fix). Do not reuse the
  name.

### New Look

- `new look` (owner decision, 2026-12-18): a per-device way of showing the
  same app, switched on in Settings ("Try the new look", off by default,
  `monies.newLook.v1` in localStorage). It changes how pages are reached
  and drawn, never what is recorded: the same routes, URLs, scopes and
  commands. Code: `src/client/new-look*.js(x)`, loaded only while it is on.
- `decision card`: one thing the household's own data asks of either
  person, shown on the new look's Home with a yes that runs an existing
  command (a clear transfer pair to link, bank files waiting, a usually
  shared entry to add to Splits, an entry in Other with a best guess to
  file). Two or more of a kind are one card with one yes and one Undo.
  Cards are the household's: either person may decide any card. `fold`:
  the cards put away to one line on this device until the next day or
  until a decision arrives that was not there when they were folded.
  Not a Reminder (Ask's To do): the cards answer on Home, through the same
  commands To do and the pages use.

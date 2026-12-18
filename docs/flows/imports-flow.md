# Imports Flow

This doc describes the Imports page flow in three parts:

- route flow
- state flow
- data flow

## Route Flow

Route entry:

- `/imports`

The route state carries the active view, month, and any import-context
parameters. The browser URL is the source of truth.

## State Flow

Imports state is split between:

- route state for the current view and month
- server state for the imports page DTO
- workflow state for upload, preview, mapping, certification, and rollback
- transient UI state for the staged import UI

The page should preserve preview and mapping state while the user is in the
workflow, and it should not rely on decorative chrome as a readiness contract.

## Data Flow

Imports data comes from:

- `GET /api/imports-page`

Import mutations may also refresh:

- `entries`
- `month`
- `summary`
- `summary-account-pills`

when the import changes shared ledger evidence or reference data.

A UOB PayNow-FAST row takes its time of day from the line's own `PIB`
reference (`src/lib/paynow-reference.ts`, DOMAIN.md "PayNow Reference") when it
is a real moment within 3 days of the row's date: commit stores it as the new
entry's `transaction_time`. The row's date comes from the file; a row that
matches an Apple Pay or hand-made entry never changes that entry's time; no
valid reference means no time. No preview or review control changes.

## Ownership Notes

Imports owns:

- the owner a preview names. A direct account's rows carry that account's
  owner (the server sets it from the account the rows land on, whoever the
  form's default owner is); a joint or unknown account keeps the form's owner
  and a person's own pick on a row wins. The file card's owner chip reads the
  previewed rows (`getImportRowsOwnerName`): one owner when every added row
  has the same one, no chip when they differ. When no row would be added
  (every row is already in the ledger or only updates an entry there), all
  the file's rows decide it, so a re-imported file on a direct account still
  names that account's owner.
- the three import steps (Bring files, Review, Done; design.md, "Import Page
  Stages"). A statement is reviewed card by card under one header (a card
  whose account and month a completed import already confirmed reads
  "Already imported on {date} from {file}"); the
  commit bar stays in view. While another file waits the commit reads
  "Commit and open next" ("Save statement balance and open next" for a
  statement whose rows are all covered and never saved; "Save it again
  anyway", which asks first, keeps its own words for one saved before; "Certify and open next" for one
  whose rows all match uncertified ledger entries; "Save empty statement
  checkpoint", only for a statement with no rows at all, keeps its own
  words): a successful commit opens that file and keeps a
  compact Done card (what changed, with rollback) above its review; rolling
  back from it leaves that review as it is and takes the rolled-back file
  off the file chips ("File i of n" follows). The last file commits with its
  own words and shows the full Done card (what changed per card, with
  rollback). A recognised bank activity CSV, including HSBC's headerless
  mid-cycle Transaction History export, is parsed before review; a plain CSV,
  opened from the queue or dropped on its own, is
  named by its file name (its summary reads "{file} saved"), unless the user
  typed a source label or took one from the inbox. A failed commit opens nothing; the refresh after a commit runs
  through `runBackgroundRefresh`, so a failure keeps the commit and raises the
  refresh notice. "Skip for now" (shown while another file waits) sends the
  file in review to the end of the queue, still parsed, and opens the next;
  it asks first when the review has changes it would drop. The intake queue keeps
  the rest of a multi-file drop, reviews statements before activity (older
  months first) and says how many activity rows a queued statement covers.
  A mid-cycle row posted inside an already confirmed statement period is
  skipped when that statement covers it and left out with a reason when it
  does not (DOMAIN.md, Entry Reconciliation)
- the Bring files layout: the drop zone first, then the intake queue, then
  the import inbox. Once a file is queued (or Bring files is opened again
  over a file in review) the Select file card shrinks to one line, "Drop
  more files, or Select file", with the upload status on one line beside it
  and the AI fallback consent under it; the OCR/XLS note, the trust hint and
  the rollback note move behind "Paste rows or set defaults". At 1280x800
  after a three-file drop the queue's first Review button is on the first
  screen. Files added to the queue are not done: the status box says
  "Waiting for review" in the pending (butter) tone and is a button that
  scrolls to the queue (below the pinned bar) and focuses the first Review
  button; with nothing left waiting it is not shown. Reading, a file ready
  to map or preview and an error keep their tones
  (`describeUploadStatus`, `import-upload-status.js`). A file dropped on
  its own opens straight away and frees the
  queued file that was in review (it waits again). No preview card shows
  until a preview exists. The inbox folds to one line, "Still missing: N of M"
  (`buildInboxChecklistProgress`, `import-inbox-model.js`), open by default
  only while the queue is empty and no file is in review (a plain CSV in
  column mapping counts as in review); the user's Show/Hide holds until that
  default changes. Expanded, each bank session is its own collapsible row. A
  queued file the intake model matched (`buildIntakeMatch`, status
  "matched", not a duplicate) ticks off its checklist line and lowers the
  count; there is no second matcher. A line's actions ("Use with import
  form" fills the import defaults from that expected file and opens them;
  "Not available" snoozes it for three days in browser storage) show on
  hover or focus, and a tap focuses the line on touch screens. Pasted rows
  and the defaults (source label, default account, default owner, batch
  note) sit behind "Paste rows or set defaults", closed by default and
  opened when a plain CSV needs mapping or by "Use with import form"; it
  never closes by itself while open, and Start over closes it. The upload
  status and the AI fallback consent stay outside it. Any file in review
  folds Bring files (the stepper's Change/Hide files toggles it); a plain
  CSV keeps its column mapping visible beside the preview. Recent imports
  starts closed (not remembered); its commit and refresh status shows
  whether or not it is open. Driven in `import-bring-files.spec.js`
- page-wide file drop: while Imports is mounted, a file dropped anywhere on
  the page goes to the drop zone's handler (`usePageFileDrop`,
  `import-page-drop.js`) and a fixed highlight says so while dragging. A
  file dropped on the file in review (`data-page-drop="off"` on the preview
  card), a dialog or a popover is refused: no intake, and the browser does
  not open the file. Non-file drags (text, elements) are left alone
- the import bar (`ImportBatchBar`): the steps, a "Your files:" row with
  one chip per file of this session's batch, and "Before you can commit:"
  chips for the file in review. A finished step and a done file are mint
  with a tick; the file in review is outlined, bold, with a file icon and
  "· reviewing"; a waiting file has a neutral outline, a clock and
  "· waiting". It is sticky on desktop and tablet while a batch is in progress,
  not on a phone. The blocker list (`import-blockers-model.js`) is the one
  source for the chips, the commit bar's "{n} things left · Jump to
  next", whether the commit is disabled and whether it asks first; a chip
  scrolls to and focuses the control that fixes it. A card with no account
  yet is named once, by "Map {n} accounts", not also "{card} doesn't
  match"; the commit question still names it. A statement whose parsed
  rows don't add up to its printed totals (`ParsedStatementImport.reconciliation`,
  today from HSBC OCR) adds a "Make the rows add up to the statement" chip
  that disables the commit with no "Commit anyway" question; the recovery
  card (`import-statement-recovery.jsx`) and the chip read the live check in
  `import-statement-recovery-model.js`, so they clear only when the current
  rows add up. Opening a waiting file from
  its chip or from the queue's Review button asks first (`ImportAskFirst`)
  when the file in review has changes it would drop; the Done card's Review
  next does not ask (the Done card has nothing in review). Stuck to the top
  (an IntersectionObserver on a sentinel above the bar), the bar's solid
  surface spreads to the window's edges, a soft shadow fades in and the
  step descriptions fold away (Change stays on the Bring files step's first
  line; an upload or check-refresh error on that line stays in view), over
  200 ms and without animation under reduced motion. The bar
  keeps its height in the page while stuck, so nothing below moves, and jump
  targets land below the stuck height. J and K step to the next
  and previous blocker (not while typing, with a modifier, under a popover,
  dialog or sheet, or without a preview); "Jump to next" names them in its
  title. Below 768 px the commit bar's "{n} things left" opens the import
  progress sheet (the shared mobile sheet) with the file chips and blocker
  chips; a chip closes it and then acts. On a phone the statement header and
  the commit bar wrap inside the review card (the commit button on its own
  line), never past the right edge. Driven in `import-stepper.spec.js`
  and `import-commit-next.spec.js`
- import inbox planning. The inbox groups expected
  downloads by bank session so a user can log into one bank and collect every
  missing statement/activity file for that institution, and inside a bank by
  owner, then account (one box per account listing its missing months), while the review queue
  remains ordered by statement chronology and trust level. This planning must
  not depend on local filename conventions, and split cleanup remains a separate
  post-bank-files lane. Multi-file intake is browser-only: it may keep parsed
  rows, checkpoints, and generic CSV text in transient UI state, but it must not
  persist original PDFs, CSVs, XLS files, OCR images, or raw bank files. The
  one exception is a waiting file (below): the person sent it to the app
  from the share sheet, the server keeps its bytes until its import commits,
  it is removed or 30 days pass, and the intake itself stays browser-only.
  The missing months come from each account's statement schedule (DOMAIN.md
  "Statement Schedule", `src/domain/statement-schedule.ts`): months missing
  between saved statements and months since the latest whose expected day
  (usual closing day plus about 3 days, Singapore time) has come; a
  statement not out yet is not asked for. The account check
  (`import-account-check.jsx`, lines from `import-account-check-model.js`)
  shows, per account with a statement saved, a "N missing" chip (butter for
  a gap, rose for overdue), the gap and overdue lines and the
  `expectedStatement` line (came out / not out yet / next), and the heading
  adds "· N statements missing". Dates only: `ImportInboxAccountCheckDto`
  gains one small `expectedStatement` object; no new query (the schedule
  reads the checkpoint history `loadAccounts` already returns). Driven in
  `import-inbox-navigation.spec.js` (desktop and 390 px)
- investment statements (an iFAST "Wrap" PDF, `parserKey` `ifast_wrap_pdf`, or
  a StashAway "Statement of Account" PDF, `parserKey` `stashaway_pdf`):
  read by the same browser pipeline as a bank PDF, but its checkpoint carries
  an `investmentValue`, so the preview keeps it out of the statement balance
  check (no reconciliation card, no certificate) and shows an "Investment
  statement" box instead: what the account was worth on its last day (a
  statement figure, never a balance), the value it replaces when the month
  was saved before, and for each contribution whether it is the same money as
  a bank payment already in the ledger. Each contribution row lands on the
  investment account as a transfer in (`transferMatch` names the bank entry,
  chosen by `pickReferencedTransferCandidate` with the statement's account
  number as the strong signal); the commit links the pair as one transfer in
  its own batch and the rollback restores the bank entry. The account is
  mapped or created exactly as a bank statement's is (kind Investment, no
  opening balance). With nothing new to add the commit reads "Save statement
  value" ("and open next" while another file waits). A StashAway statement
  is the same flow with its closing balance as the value, its deposits and
  withdrawals as the rows (none in most months, so any import order works and
  no bank file is needed first), and, when its opening balance differs from
  the saved statement of the month before by more than a cent, one plain
  notice in the box ("A statement may be missing in between"; never a
  blocker). Driven in `ifast-statement-import.spec.js` and
  `stashaway-statement-import.spec.js`. An investment statement often saves
  only a value, so no transaction names its account: `loadImportBatches`
  also reads `investment_statement_values` (by `import_id`) at read time, so
  the batch's `accountNames` carry the account ("Account - Owner"), its
  `startDate`/`endDate` fall back to the value's as-of date when the batch has
  no rows, and `investmentValueCount` says how many values it saved. Older
  imports need no backfill and no migration; overlap checks keep to ledger
  rows. The Done card then reads "Saved <account>'s value: <amount> on <date>"
  (amount hidden with money) plus "N payments added and paired with bank
  transfers" when it has rows; Recent imports shows "1 statement value saved"
  for a batch with no rows; the commit notice and "Imported before it" lines
  name the account and date as for any import. Driven in
  `investment-import-labels.spec.js`; rollback removes the value and the
  payments as before (`tests/investment-import-labels.test.mjs`)
- file upload and preview
- account mapping
- commit and rollback
- certification and duplicate review
- statement fixes: each card of the statement check shows the deterministic
  statement mismatch diagnosis (DOMAIN.md, "Statement Mismatch Diagnosis")
  with the rows and amounts behind it. Approving a fix (a move to the card
  the statement lists the entry under, or a deferral to the next statement)
  re-runs the preview with `statementFixes`; Undo removes it; Keep as is
  hides it for this preview. The commit sends the preview's `appliedFixes`
  and writes them in its batch; nothing is written before the commit.
  Committing while a card is not Matched, or after a row edit the check has
  not seen, asks first in a popover on the commit button
- statement mismatch diagnostics, including balance breakdown rows that explain
  likely account, row direction, skipped-row, or unmatched-ledger causes and
  expose hover/focus explanations with the exact statement date window; ledger
  diagnostic rows link back to Entries in a new tab with row-specific month and
  wallet filters and can be deleted inline after confirmation. Ledger diagnostic
  lists with multiple rows also expose a confirmed "Delete all" action for cases
  where the whole unresolved set is known to be absent, duplicated, or on another
  account. Unmatched ledger rows mean the preview did not certify a unique PDF
  match, not that the rows are definitely absent from the PDF. Diagnostic lists
  return the full row list, and row date labels distinguish ledger transaction
  dates from PDF posted dates and event dates. When an unresolved list exactly
  matches the statement difference, the preview says whether correcting those
  ledger matches or including skipped PDF rows should reconcile the statement.
  Already-matched PDF rows are collapsed by default when a statement closes
  because they are audit context, not required user action. UOB card PDF
  matching normalizes foreign-currency description suffixes such as `USD 5.58`,
  so a ledger row like `OPENAI OPENAI.COM US` can certify against
  `OPENAI OPENAI.COM USD 5.58` when the account, amount, and
  date evidence align. When a real ledger row falls inside the transaction-date
  period but the bank PDF omits it because it posted after the statement cutoff,
  diagnostics expose two non-delete corrections: set the exact posted date when
  the bank app shows it, or defer the row to the next statement by setting a
  provisional posted date to the day after the current statement end. The
  diagnostic list shows the exact ledger rows, highlights rows whose posted date
  is after the statement end, and gives direct links back to Entries so the user
  can inspect and fix only the rows that matter. Both actions keep the event
  transaction date intact for spending history while moving statement
  reconciliation to the cleared/post date. Deferral is provisional only: a
  later official PDF remains the source of truth and can certify the row in
  place, replacing both event and posted dates with the statement dates while
  preserving user-owned annotations
- preview API failures preserve server detail. JSON errors are shown verbatim,
  while non-JSON failures such as edge 503s include HTTP status and a short
  cleaned response snippet instead of only a generic fallback
- non-destructive statement preview auto-refresh; transient refresh failures
  must keep the current reviewed preview visible. It runs when the tab
  regains focus, only for a statement (PDF or OCR) preview that has settled
  for 2 s and has no unsaved row edits; the page run is driven in
  `imports-statement-auto-refresh.spec.js`
- the post-commit split clean-up card. A commit shows it again for its own
  possible split links once the commit's refresh settles, but a "Later"
  clicked after the commit was saved is never undone by that refresh, which
  can take several attempts while the refreshed page is already on screen
  (`import-split-cleanup-model.js`; the race is driven in
  `import-ledger-flow.spec.js` by holding the new import out of the refreshed
  page until after the click)

- the wrong-card Apple Pay cards (DOMAIN.md, "Wrong-Card Apple Pay
  Duplicate"). On an activity file the preview may carry
  `wrongCardDuplicates`: Apple Pay entries the card's own file does not list
  whose purchase is a bank row on another card. A card per pair of cards
  (same visual family as the statement fixes) names each entry with the other
  card's row as proof. "Remove from {card}" opens an in-app dialog; Confirm
  only marks the entries (`wrongCardChoices` in `imports-panel.jsx`: nothing
  is sent, the commit bar counts "N entries will be removed", Undo takes it
  back); "Keep as is" hides the card. The commit sends the confirmed ones as
  `wrongCardDuplicates` with every previewed row as `reviewedRows`, and the
  server judges them again before removing them in the import's batch. A
  doubtful match is a quiet "Also check" note with no button. Statements do
  not show these cards. Evidence:
  `docs/audits/wrong-card-apple-pay-duplicate.md`,
  `tests/e2e/wrong-card-apple-pay-duplicate.spec.js`.

## Card payments at import

Owner approval, 2026-12-02 (Proposal 2). A row of the file that is the other
side of a transfer already in the books (a card statement's "PAYMENT
RECEIVED" and the bank's bill payment, or a bank statement's bill payment and
the card's payment received) gets `transferMatch` with basis `clear_pair` in
the preview (`attachClearPairTransferMatches`, `src/domain/import-clear-pairs.ts`),
by Check my books' own clear-pair rule with the file's rows added, so import
and Check never disagree. Only new rows the commit saves are offered, never
an investment account, never two rows of the same file; with no transfer row
the preview makes no extra read (otherwise one batch: the check-up's
`loadTransferPairFacts`).

- Review: one strip line, "N card payments match payments from your bank
  account" ("N payments match payments from your other accounts" when they
  are not all bank-to-card; "1 card payment matches a payment from your bank
  account"), a button with `aria-expanded`. In a statement it sits under the
  card sections, above "More checks"; in an activity file in the summary
  strip. It opens the box "Card payments from your bank account" ("Payments
  from your other accounts"): "Each one left <account> and arrived on <card>:
  the same amount, a day apart at most, with no other entry it could be.
  Ticked pairs are linked when you commit, so each counts once, as a move
  between your accounts." (several accounts: "Each one left one of your
  accounts and arrived in another"; pairs further apart: "N days apart at
  most"), one tick per pair (amount, then "<date> → <date> · <from> → <to>";
  •••• while money is hidden) and "Only pairs with exactly one possible match
  on each side. Untick one to leave it as it is." Words and list:
  `import-clear-pairs-model.js`; drawing: `import-clear-pairs.jsx`.
- All pairs start ticked. Unticking sets `transferMatchDeclined` on the row
  (kept on a refreshed preview through the raw row's `leaveUnlinked`).
  Editing a row's date, amount, type or account drops its pair.
- The commit bar adds "N pairs will link" ("1 pair will link") after "N rows
  will import"; the phone's row list says "links to <account>" in place of the
  row's type on a row that will link (the desktop preview table is unchanged).
- Commit: the ticked pairs are linked in the import's one `db.batch()`
  (`buildTransferLinkStatements`, an `import_transfer_links` row each, an
  audit event each). `loadTransferLinkPlan` checks each again first and
  refuses the whole commit before writing if the bank entry changed.
- Done card: "N linked to payments from <account>" per card ("… into
  <account>" for a bank file's bill payments). Roll back this import unlinks
  them and puts the other side back as it was.
- Proved by `tests/import-clear-pairs.test.mjs` (near-real UOB card and UOB
  One savings statements; purchase on the card, ambiguous pair, unticked
  pair, stale entry, rollback), `tests/atomic-writes-import-clear-pairs.test.mjs`,
  `tests/import-clear-pairs-model.test.mjs` and
  `tests/e2e/import-card-payment-pairs.spec.js` (desktop and 390px).

## Waiting Files

"Send to Monies Map" (DOMAIN.md "Waiting File"; security review:
`docs/audits/waiting-files.md`). A share-sheet Shortcut on the owner's phone
or Mac posts bank files to `POST /api/shortcuts/files/send` with its own key.
The server checks each file by its first bytes, hashes it, and keeps it in D1
(`waiting_files`, `waiting_file_chunks`) without reading it.

- data: `GET /api/imports-page` carries `waitingFiles` (id, file name, kind,
  size, `arrivedVia`, `receivedAt`), never bytes. Each file's bytes come from
  `GET /api/waiting-files/file?id=` (behind Access), one file at a time.
- state: on opening Imports, and whenever a refresh lists a new one, every
  waiting file not yet pulled this visit (`selectWaitingFilesToPull`, by name
  then id) is fetched, wrapped in a `File` and sent through the same
  multi-file intake as a drop (`processImportFiles(files, { waitingByFile })`;
  even one file joins the queue rather than opening). Each queue item keeps
  its `waitingFile`. A file that cannot be fetched stays waiting and the
  status line says so; a file the browser cannot read gets a row with
  Remove and no Review.
- order: the intake queue orders files as for a drop (statements before
  activity, older months first), then by name and content, so the order in
  which files arrived, in one share or several, never matters
  (`tests/waiting-files-order.test.mjs`).
- the queue row adds "Sent from your phone, 12 Nov"
  (`describeWaitingFileArrival`). **Remove** deletes the stored file first
  (`POST /api/waiting-files/remove`) and keeps the row when that fails.
  **Clear queue** only clears the queue; the files wait for the next visit.
- commit: the commit request carries `waitingFileId`; the route reads the
  file first and `commitImportBatch` deletes it (row, chunks, audit line) in
  the commit's own batch. A commit of a file already imported
  (`created: false`) deletes the waiting copy after. Rollback does not bring
  a file back.
- a locked PDF stays locked in the store; reading it asks for its password
  on the device (Locked Statements, below), as for a drop.
- with the tables missing, no key or a failing read, Imports works as before:
  `waitingFiles` is `[]` and the send path answers a plain refusal.
- driven in `tests/e2e/send-files-to-monies-map.spec.js`.

## Files that look right

Lever 3 (DOMAIN.md "Ready File"), so a burst of statements needs one tap.

- state: whenever files wait in the queue, `useReadyFileChecks`
  (`src/client/import-ready-files.js`) checks each one not yet checked, one
  at a time in review order: `checkReadyFile` resolves its accounts as the
  review does (`resolveImportAccounts`, `applyRememberedAccounts`), sends the
  review's preview request (`previewImportBatch`, no statement fixes) and
  keeps only the answer (`{ isReady, reasons }`), never the preview. A file
  that cannot be ready on its own facts (locked, a plain CSV, an uncertain
  account) is never sent. The browser already read every file at intake, one
  at a time; nothing new is read. A check with no answer in 45 seconds
  (`READY_CHECK_TIMEOUT_MS`) marks its file as needing a look and the next
  starts. Every answer is dropped and checked again after a commit (the
  ledger and maybe a remembered account changed), after Save all, and when
  the accounts change (`resetKey`). A PDF read tags its queue item `locked`
  (it needed its password) or `readByAi` (`import-pdf-intake.js`); either
  keeps it from being ready.
- view: `ImportReadyFilesSection` lists the ready files above the queue,
  which then lists only the rest under "N files to look at one by one"
  ("Clear" there clears only those, keeps the file in review, and resets
  the folder's name and left-out notes). Each ready file keeps Review and
  Remove, as in the queue. Shown in Bring files only.
- Save all (`handleSaveReadyFiles`, `saveReadyFiles`; a ref ignores a
  second tap): while it runs, its files are left out of
  `findNextIntakeItem` and the import bar, and `handleLoadIntakeItem`
  refuses them, so no review can start from a preview made before the run
  saved the file. For each ready file in
  review order, check it again (an earlier save can change what a later
  file matches), commit it with `buildImportCommitRequest` (the same request
  the commit button builds, so the same audit event, waiting-file delete
  and account memory, all in one batch per file), then
  `POST /api/ask/done/fill-import`. It stops at the first file no longer
  ready or whose commit fails: the card says "Saved 2 of 5. {file} was not
  saved: {why}. It and 2 other files are still waiting.", with the error
  diagnostics link and the Recent imports error a failed commit shows. A
  commit with no answer (`isCommitOutcomeUnknown`: a network error, a
  timeout, a platform error page) says it may or may not have been saved
  and to check Recent imports. Saved files become done chips and visit
  records; the last one's Done card (with its rollback) shows; then the
  commit's own follow-up: one refresh, the split clean-up card and month,
  the "File imported" line with the earlier imports (and, for one file,
  its fill-in line with Undo all; with several, each is in Ask's Done for
  you), and one "Check my books" read. Every file left is checked again.
- driven in `tests/e2e/import-ready-files.spec.js` (Save all and its lock,
  a failure mid-batch, a save with no answer, Save all's request equal to
  the Commit button's, Remove, the phone fit check),
  `tests/import-ready-files.test.mjs` (the rule and its negatives, Save
  all's stop, the timeout, the next-file lock) and
  `tests/import-ready-files-tags.test.mjs` (locked and AI-read PDFs through
  the real read).

## Locked Statements

A PDF that needs a password is detected in its first read (`openPdfDocument`
in `import-helpers.js` catches pdf.js's `PasswordException`), before any text
extraction, OCR or AI step. The lazy `pdf-unlock.js` then asks through
`LockedStatementDialog` (the shared `SheetDialog`; a sheet above the keyboard
on a phone):

- state: the panel holds only the question (`lockedPrompt`: file name, wrong
  or not, tries) and the names of skipped files (`skippedLockedFiles`, shown
  as "Skipped: locked" chips); never a password. Questions queue
  (`askLockedStatementPassword`), so dialogs never stack.
- one unlocker per file read (`createLockedStatementUnlocker`, attached to
  the `File` in a WeakMap while it is read and released in `finally`); the
  OCR passes that reopen the file reuse its password without asking.
- a password kept for "my other locked files in this import" lives in
  `batchPasswordRef` (a `createBatchPasswordKeeper`) and is cleared when the
  batch ends (no file in review, queued, committed or being read) and on
  unmount.
- skipping (button, Escape, backdrop, swipe) throws `LockedStatementSkipped`:
  in a multi-file drop that file is passed over and the rest carry on; a
  single file gets the error-toned status "{file} is locked, so it was
  skipped."
- no request, storage or URL carries the password; the AI statement fallback
  never runs for a locked file; a dropped file is still never uploaded or
  stored (a waiting file is stored as it was sent, still locked). Details and the threat model: `docs/audits/locked-statements.md`.

## Audit Status

Current status: aligned with tests and runtime behavior.

Watch area:

- keep readiness checks tied to actual page controls and API response state

## Known Exceptions / Watch Areas

- explicit shell refresh remains a named exception when imports create shared
  reference data such as a new account
- imports readiness should stay tied to actual controls, not decorative chrome

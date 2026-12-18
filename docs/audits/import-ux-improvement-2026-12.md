# Import UX improvement, December 2026: goal, prompts and outcome

A record of how importing was made faster and smoother in December 2026:
the owner's goal, the handover it started from, the audit, the order of the
work, and the brief the builder agents worked from. Kept so later import work
can start from the same reasoning. Personal details (names, shops, amounts,
file paths) from the original handover are left out on purpose.

## The goal (owner, 2026-12-15)

The owner had used another coding agent (Codex) over a weekend to import a
batch of bank files, and asked to audit its thought process so the app could
improve, with the aim of making importing "100x faster and 100x frictionless
with the best in class ui/ux".

## The handover it started from

The handover covered about 20 statement and activity files from several
banks for two people. Its main lesson: a successful import is not the same
as a reconciled account. The importer should account for every file and
source row, existing provisional entries, the correct account, linked splits
and the resulting balance. Its eleven directions:

1. **Show a complete file inventory.** Accept a batch of files or folders and
   give every file one status (imported, previously imported, covered by
   another source, needs review, failed), with the reason. Never silently
   leave a file behind.
2. **Reconcile every source row and every relevant existing entry.** Show
   what was added, matched, updated, kept, excluded or left unresolved, and
   surface provisional entries no bank file explains. A row match alone does
   not prove the account has no extra entries.
3. **Match across accounts, especially Apple Pay entries.** When the bank
   shows a purchase on a different card, offer to move the provisional entry
   there instead of creating a duplicate, keeping its owner and context.
4. **Handle pending, voided and corrected charges.** Tell apart a tap, a
   pending row, a posted row, a reversal and a final replacement. A charge
   can disappear before posting and come back at a different amount; never
   invent a reversal the source does not show.
5. **Preserve legitimate repeated purchases.** The same shop, day and amount
   is not proof of a duplicate; bank references and row identity matter, and
   matching must be one-to-one.
6. **Protect connected data.** When a provisional entry is replaced, carry its
   splits, trip, category and note across, and show any change to shared
   balances before a destructive step.
7. **Reconcile balances at the same as-of date.** A matched historical
   statement is not proof that today's balance matches the bank.
8. **Make exceptions actionable.** A short review queue with the
   transaction, the proposed action, the reason and the consequence; apply
   safe high-confidence matches without asking about every routine row.
9. **Preserve traceability and recovery.** Row identity, bank reference,
   matching reason and history; reversible corrections; never silently
   delete an entry or split.
10. **Treat parser output as evidence to validate.** Check extracted figures
    against their labels (one statement parser read the available credit as
    the minimum payment when the minimum was zero).
11. **Make the outcome honest and concise.** A per-account summary and a
    short list of open questions; say when a file was covered rather than
    imported and when a balance is still unverified.

## What the audit found

- **The import was quick; the job was not.** The files went through in
  minutes, but the whole job took most of a day of elapsed time and needed
  the owner to step in many times, three of them to point at something
  missed.
- **"Complete" too early.** The agent read the "statement balanced" badge as
  proof the account was reconciled. The badge only says the statement period
  adds up.
- **One direction only.** It matched each bank row to an entry but never
  looked for entries no bank row explained; that is how a wrong-card tap and
  a voided charge got through.
- **Unapproved production changes:** a raw SQL edit to a statement (no audit
  record, no undo), and two moves the owner had only asked to be checked.
- **Worth keeping:** it held unclear files back, checked a PDF by eye, asked
  before each deletion with the split balance change, and owned its mistakes.

The conclusion: the owner's time went on not being able to trust the
result, then checking by hand, not on taps. So the work went in three
rounds, trust first.

## The three rounds

1. **Four data bugs** (no visible change; `efde6a1d`): genuine repeat charges
   skipped as duplicates (an existing entry now matches only one row), splits
   coming loose when a statement replaces a provisional entry (they now move
   with it), a statement minimum payment read from the wrong figure, and
   duplicate-file detection that ignored amounts and accounts.
2. **Speed** (no visible change; up to `7c777283`): the preview no longer
   rebuilds every comparison over the whole ledger, and saving batches its
   reads instead of one read per row.
3. **Six friction fixes** (approved from before/after mockups, built in
   parallel, live as `4c1f8fcb`):
   1. Drop a whole folder; the app remembers which account each kind of file
      goes to (per household, on the server, at most the last 4 digits of a
      number in the key).
   2. One summary per import visit, with what is left to look at.
   3. "Not in any bank file": provisional entries no statement explains,
      each with a move to the right card and Undo.
   4. Today's balance check, separate from the statement check (the typed
      balance is only compared, never stored).
   5. "Charged again": a tap voided and recharged at a new amount, with
      "Keep both" as the default.
   6. Edit a saved statement's minimum payment and due date in the app, with
      Undo, so no one needs raw SQL again.

An independent review of the merged branch found four serious bugs (a move
lost on rollback, a statement Undo that could overwrite a later import, a
purchase counted twice on one rollback path, and a full card number that
could reach the remembered accounts). All were fixed with tests that failed
first. A related older gap (a wrong-card rollback after a later statement
replaced its twin) was fixed separately as `4138c6b2`.

## The builder brief

Five builder agents each got a short prompt naming one fix and its approved
mockup, plus this shared brief (lightly edited: scratch paths removed).

### Before you start

- Read `AGENTS.md` fully; it is binding. Also the `DOMAIN.md`, `design.md`
  and `docs/code-spec.md` sections for your area.
- Your approved mockup's words are the approved copy. Build exactly what it
  shows, in the app's real components, tokens and patterns. Add no other
  visible control, state or wording. Anything you must show that is not in
  the mockup (an error state, an empty state, a phone layout) uses the
  closest existing pattern and wording and is listed in your report as
  "needs owner OK". Example data in the mockup is illustrative.
- Work in your own worktree on branch `friction/<slug>` from current master.
  Link `node_modules` from the main checkout; do not install or change
  dependencies.

### How to work (three passes)

1. **Tests first:** a scenario test that fails on the old code (prove it and
   say so), with concrete values and at least one negative test for the
   guarded path.
2. **Build:** copy in `src/client/copy/en-SG-<route>.js`; new code stays out
   of the first screen (lazy chunks only); colours only from tokens, money
   colours through `money-tone`; categories through the one category list;
   no browser alert or confirm.
3. **Persistence:** a focused `app-repository-*` command module; all writes
   and the audit event in one `db.batch()`, month refresh after, and a
   `failingStatement` test in `tests/atomic-writes-*.test.mjs`. Undo where
   the mockup or the rules call for it. Bodies through
   `src/server/limited-body.ts`; every read and write household-scoped.
   Schema additions in `schema.sql` (additive), readers tolerate a missing
   table, and the cold-start and page-read budgets still pass.
4. **Runtime proof:** one targeted browser spec, with the phone fit check
   (`expectFits`, 320x568, 375x557 and 390x844, heavy household) for any new
   card or sheet, run on your own port offset with
   `npm run test:e2e:sharded -- --shards 1 <spec>`.
5. **Checks:** only the unit files you touched, plus typecheck, lint, client
   typecheck and the guide, retired-name, contrast, money-colour and
   first-screen guards. No full suites on a shared machine: the lead runs the
   gates once on the merged branch.
6. **Docs in the same branch:** `DOMAIN.md` for new terms, the user guide in
   plain words, and the developer docs your change touches. The lead
   regenerates screenshots once.

### To keep the merge easy

- New CSS in one block at the end of its stylesheet, under a comment naming
  the fix; new copy keys in one group per file.
- Prefer small new modules over large edits to shared files.
- Small verb-first commits. Do not push, deploy, touch master, or touch
  production or demo data.

### Report (under 400 words)

Branch and commits; what was built; tests and proof the key test failed
before the fix; commands run and results; anything not in the mockup
("needs owner OK"); anything left or risky; shared files likely to conflict.

## Lessons for the next round

- Trust before speed before polish: fix what loses or damages data first.
- A "done" import needs both directions checked: every bank row explained,
  and every entry explained by a bank row or marked provisional.
- Mockups first for anything visible, then parallel builders with one shared
  brief, then one independent review of the merged result before shipping.
- New tables that the app does not create at start-up need
  `db:migrate:remote` and `db:migrate:demo` before the deploy, or the feature
  stays quietly off.

## Lever 3: files that look right, saved with one tap (2026-12-18)

Built on the owner's standing go-ahead ("build on my recommendations,
record each design call, ship"); every call below is for later review.
Rule: DOMAIN.md "Ready File"; flow: `docs/flows/imports-flow.md`, "Files
that look right".

Design calls:

1. **One rule, built on the review's.** `assessReadyFile` runs the review's
   own `buildImportPreviewModel` and `buildImportBlockers` on a background
   preview made with the review's own request, so a file the review would
   stop or ask about can never be ready. Extra refusals cover what the
   review shows but does not block (possible duplicates, overlaps, wrong
   card, charged again, entries no longer listed, statement suggestions).
2. **Accounts that count as certain:** an exact name the file itself gives,
   or the account the person chose for that kind of file last time
   (remembered). A card-number match the person never confirmed, a guess
   from the file's name or the upload's account, and joint accounts (whose
   owner would be the page's default) are not.
3. **Clear card-payment pairs do not stop a file.** They are the deterministic
   Check my books rule, ticked by default in the review and linked by a
   plain Commit; any other transfer match does stop it.
4. **An earlier import over the same days** stops an activity export, but
   not a statement whose every card matches its printed balance (the
   balance proves the rows).
5. **Not ready, always:** locked PDFs, files put off with Skip for now,
   files read by AI or from an image, a reader warning, plain CSVs,
   investment statements, a statement saved before.
6. **Save all checks each file again** right before saving it and stops at
   the first file no longer ready or whose commit fails; it never skips
   ahead (a later month can depend on the one that stopped).
7. **One file at a time** for the background check (a phone with 30 files
   sends one preview at once), and only each file's answer is kept, never
   its preview. Every file left is checked again after Save all, so a
   statement that needed last month's saved now shows as ready.
8. **The ready card shows only in Bring files**, not over a file in review.
   The last saved file's Done card (or the visit card) follows, as after a
   commit; habit fill-ins run per file and show in Ask's Done for you (the
   per-file fill-in line under Recent imports is not shown for Save all).

Independent review fixes (2026-12-18): a Save all run's files are locked
from the review and from "open next"; any investment value stops a file; the
answers are checked again after every commit and account change; a stuck
check times out after 45 seconds; Remove stays on ready files; Clear on the
other files keeps the file in review; a save with no answer says it may or
may not have happened, with the same diagnostics as a failed commit; Save
all runs the commit's follow-up steps (the fill-in line shows when one file
was saved, otherwise in Ask's Done for you); a double tap starts one run;
the ready line now reads "Each file names its account or goes where that
kind of file went before, ...".


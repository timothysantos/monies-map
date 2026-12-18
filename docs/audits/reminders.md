# Reminders in Ask audit (To do)

Status: built and shipped 2026-10-28 on the owner's instruction to complete
the proposal (no further review round). The proposal and its mockups are in
[`docs/proposals/reminders/`](../proposals/reminders/README.md); the flow is
[`docs/flows/reminders-flow.md`](../flows/reminders-flow.md); DOMAIN.md
"Reminder" is the vocabulary.

## What shipped

`GET /api/reminders[?view=<person id|household>]` (read-only, at most 20,
about 0.6 KB on the demo household, 2 KB on the 10k household) and a section
at the top of Ask's chat mode that shows them: up to 2 cards on a phone, 3 in
the docked panel, "N more reminders", Later and Got it kept on the device,
the month checklist, and the Ask tab's dot. No AI anywhere, no write, no
table, no schema change.

| Piece | File |
| --- | --- |
| the thresholds, in one place | `src/domain/reminders/thresholds.ts` |
| facts the rules read | `src/domain/reminders/facts.ts` |
| card bill, statement not imported yet | `src/domain/reminders/account-reminders.ts` |
| Splits balance waiting | `src/domain/reminders/splits-reminders.ts` |
| subscription price change | `src/domain/reminders/price-change-reminders.ts` |
| month ready to close | `src/domain/reminders/month-close-reminder.ts` |
| order, "no duplicates", cap | `src/domain/reminders/build-reminders.ts` |
| the loader and the route's answer | `src/domain/pages/reminders.ts`, `src/index.ts` |
| the words | `src/client/copy/reminders-copy.js` |
| cards as data (pure) | `src/client/reminders-model.js` |
| the cards, Later, the checklist | `src/client/reminders-block.jsx`, `reminders.css` |
| what the device remembers | `src/client/reminders-device-state.js`, `reminders-actions.js` |
| the Ask tab's dot | `src/client/reminders-cue.js` (first screen), `app-shell-navigation.jsx`, `ask-dock-field.jsx` |

## To do (2026-12-18)

Owner decision, 2026-12-18 ("To do, one list for what needs the person"):
the section is labelled **To do**, card payments waiting for their amount
leave it (counted in one muted line, `waitingOnBankCount`), five kinds join
it, the Settings tab's number for category suggestions goes, and an empty
list says "Nothing needs you" (phone page and docked panel only, never on a
failed read). Branch `sweep/todo-inbox`.

| Kind | Shipped | Rule | Read (10k household) |
| --- | --- | --- | --- |
| `scheduled_check` | yes | account-routines.ts `findUpcomingShortfall` for each active bank account in the view, from the statements the reminders already read; the largest gap; key `scheduled_check:<account>:<first short day>` (the insight's own key, so "Since you last looked" leaves it out) | `ROUTINE_BANK_ENTRIES_SQL`, in the batch: bank accounts' entries over the 200-day routine window, only for accounts with a statement in the last 40 days (no other account can speak); ~2.3k rows on the guard's fixture, ~5.5k when every bank account has a recent statement |
| `needs_fixing` (transfers) | yes | the check-up's own `detectUnmatchedTransfers` and `runLedgerCheckup` (dismissals, the per-kind cap of 50), tier `high` only, in the view; the clear pairs among them from `findClearTransferPairs` | `UNMATCHED_TRANSFERS_SQL` (the check-up's own, 800-day window) and its "This is fine" list, in the batch: ~10.3k rows |
| `needs_fixing` (duplicate entries) | no | — | `DUPLICATE_ENTRIES_SQL` alone reads ~43.5k rows on the 10k household: over the ~30k line, so left on `/check` |
| `needs_fixing` (wrong card) | no | — | the wrong-card check needs its candidates first, then the nearby entries, import windows and posting lags: a second round trip, so left on `/check` |
| `waiting_files` | yes | `waiting_files` with status waiting and not expired, household-scoped; count, newest id and its household day; never the bytes | `WAITING_FILES_TODO_SQL`, its own statement (the table is additive: missing means none) |
| `split_links` | yes | the Splits page's own matcher (`matchSplitRecordsToRows`, refactored out of `buildSplitMatchCandidates`) over the records waiting for a match, filtered to the view (`splitMatchMatchesView`) | the waiting records' ids and `splitMatchRowsForWaitingSql` in the batch: the waiting days merged into runs in SQL (window functions), one range on `idx_transactions_household_date` per run (CROSS JOIN keeps the runs outer; without it the planner walked the whole household, 130k to 390k rows), ~1.7k rows |
| `category_suggestions` | yes | the Settings list (`pendingCategorySuggestions`: pending, seen twice, not covered by an active rule) | the suggestions and rules reads, in the batch: a few rows |

Measured with `tests/page-load-scale-guard.test.mjs` (10k household, 20
October 2026, 30 ms per round trip): before, 16 round trips in 1 wave,
51,471 rows read; after, 18 round trips in 1 wave, 66,810 rows read (bound
raised from 16 / 65,000 to 18 / 80,000). With `tests/reminders-budget.test.mjs`
(10k household plus production's settled split history and statements
seeded): before 19 round trips, 19 statements, 59,766 rows, 426,502 row
bytes, ~100 ms CPU; after 21 round trips, 28 statements, 82,192 rows,
888,322 row bytes (the split rows ~213 kB and the bank entries ~240 kB, the
same reads the Splits page and Summary's account pills make), ~145 ms CPU
(bounds raised to 22 round trips, 30 statements and 1,000,000 row bytes;
rows, CPU and response bounds unchanged). `scripts/measure-page-reads.mjs`
on today's date: 18 to 20 trips, 68,066 to 89,102 rows, still 1 wave.
Response on the demo household: 581 to 672 bytes (the demo has 2 possible
split links; payload budget raised to 672). First screen: entry plus Summary
148,575 to 148,447 B gzip and styles 23,998 to 23,935 B (the Settings badge
code and CSS went); the Ask chunk 96,383 to 98,091 B gzip; the clear pairs
dialog stays in its own lazy chunk (`todo-link-pairs.jsx`, loaded on
"Link both").

Writes: only the existing commands, only on a tap: the clear pairs link
(`POST /api/ledger-checkup/clear-pairs`, through the check page's own dialog)
and "This is fine" (`POST /api/ledger-checkup/dismiss`, once per problem on
the card). The reminders read writes only what it already wrote before To
do: the waiting taps read marks taps older than a week expired (with their
audit line), as the Entries read does. The To do reads write nothing (no
waiting-file sweep). A To do read that fails (the batch, or the waiting
files for any reason but a missing table) is logged and leaves its kinds
out; the answer then carries `todoIncomplete: true`, and the screen shows
no "Nothing needs you" for it (the other reminders still show).

## The month closes itself (2026-12-18)

Owner lever 4 of the app-wide sweep: "Wrap-up already knows its checks. When
they pass, the month is marked done without a visit, and only the leftover
exception goes into the inbox." Branch `sweep/month-closes-itself`.

- One rule, `monthDoneState` in `src/domain/month-done.ts`, read by the Month
  page's wrap-up (server side, sent as `wrapUp.done`) and by the `month_close`
  reminder. Blockers: statements, Other, unconfirmed estimates, Splits from
  the month. Information only: the monthly note, Over plan, "Usually shared".
  The month in progress is never done. No stored state: derived each read.
- The two read the same facts the same way: Other is expenses in Other
  (`isLeftInOther`, before To do also counted money in under "Other -
  Income"), estimates are `MONTH_ESTIMATES_SQL` among the view's entries,
  statements are "every statement account with statements has the month's",
  and Splits is `openSplitsAsOf` at the month's last day over
  `loadSplitRecords` (the wrap-up now reads Splits as To do does). Proved in
  `tests/month-wrap-up-api.test.mjs` ("agree on whether last month is done").
  Scope: To do reads `direct_plus_shared`; the Month page follows the scope
  in force, so a person view on "direct" only can differ (the default agrees).
- To do: the card lists only the leftovers (no progress dots, no ticked
  rows, no note row). Its read swaps the note read for the estimates read:
  same statement count. The months are read together (they were one after
  the other early in a month).
- Reads, `tests/reminders-budget.test.mjs` (10k household, statements seeded):
  21 round trips, 28 statements, 82,192 rows and 888,322 row bytes before;
  21, 28, 82,193 and 888,324 after (no bound changed). The response grew
  1,100 to 1,889 bytes there: the four Splits reminders the month's card used
  to hide now show (bound 8,000). `tests/page-load-scale-guard.test.mjs`:
  reminders 18 round trips in 1 wave, 66,810 rows, before and after.
  `scripts/measure-page-reads.mjs --only reminders` (real day, 18 Dec):
  20 trips in 1 wave, 87,215 rows before and after. The wrap-up (not a
  reminders read): 18 to 26 round trips in the same 4 steps, 110,337 to
  110,418 rows; its guard bound raised from 24 to 28 for the Splits records.

## The rules as built

Every reminder has a stable key (kind, subject, occurrence), so Later and
"seen" are about one occurrence. `today` is the household's day
(`todayInAppTimeZone`).

| Kind | Shows when | Goes away when |
| --- | --- | --- |
| `card_bill` | a card's latest statement owes money and has a due date; from 7 days before the due date, and up to 30 days after it while less than the minimum (the whole bill when no minimum is printed) is paid. The `card bill` rule of the check-in (`buildCardBillFacts`). One per card, in the viewer's accounts | paid in full or, overdue, the minimum (transfers into the card dated after the statement); 30 days past due; "Paid from another account" or "Not for this bill" on the device |
| `statement_missing` | an active bank or credit card account with at least 2 dated statements: the usual closing day is the median day of the last 3 statement end dates (the lower one for two), kept inside short months; the next statement is expected on that day a month after the latest one; shows from 5 days after that | a checkpoint for that month exists, the account is archived, "Not for this statement" |
| `splits_waiting`, settle-up | an open settle-up (status open, not marked paid) dated more than 14 days ago; whole weeks | paid, matched, settled another way, "Not for this balance" |
| `splits_waiting`, balance | otherwise a group's open balance of at least $20 (a foreign group through its latest rate; none, quiet) whose oldest open record is 28 days old or more | settled, under the floor |
| `price_change` | a listed series of Subscriptions and bills (the repeating charge engine's, `findHouseholdRepeating` → `seriesCharges`; any category, expenses only, owner decision 2026-12-02) charged one amount for 3 or more months in a row (2 charges for one every 3, 6 or 12 months), then a new amount that differs by at least $1 and 5%; shown for 45 days from the first new charge; only a series of one fixed amount, never a foreign-currency charge, never a month of several charges, never "might repeat" or a series taken off the list. Its rhythm is the engine's (or the household's "Repeats"), never a category's name | 45 days, Got it; a later change is a new reminder |
| `month_close` | for the last complete month, and for the month before it while that ended no more than 45 days ago: every active statement account that has any statement also has that month's; then only the leftovers of the done rule (`month-done.ts`, DOMAIN.md "Done Month"): expenses in Other, unconfirmed foreign currency estimates, Splits to settle as of the month's end (left out while a Splits reminder is listed); never the note; done when none is left | one "September is all in" line the next visit, once, and only on a device that showed it open; "Not for this month" |

View scope: a person view reads that person's accounts plus joint ones and
Splits from that person's side; the household view reads every account and
Splits between the two. Order: overdue bills, bills due soonest, month
checklists (oldest month first), statements (oldest first), Splits (longest
waiting first), price changes; ties, more money first, then key. One card
per subject (2026-12-18): a Splits reminder stands, and a month's leftovers
leave out only the balance it says (matched by settle-up or group;
`coveredBy` names that reminder). Another open balance stays a row, the
sentence then says "…and Splits has its own card", and a device that put
the Splits reminder away shows that balance on the month's card again
(before, the month's Splits row hid every Splits reminder). "Since you last looked" leaves out the card bill
a visible reminder says (`coveredSignalKeys`; the signal's own key is
`card-bill:<account>:<month>`).

## Against Check my books

Reminders are what is coming up or what to do next; the Ledger check-up is what
looks wrong. They read different facts and do not overlap: the check-up's
`statement_gap` is a month between two statements with entries (a hole), the
missing-statement reminder is the next statement not yet imported (the
future); the check-up has no card bill, settle-up age, price change or month
checklist. The reminders read their own handful of small queries instead of the
check-up's loader (3 round trips, about two dozen statements, built for a
full-ledger audit); `card-bill-projection.ts`, `payeeKey`, the Splits
projection and the Import inbox's month arithmetic are reused rather than
re-derived.

## False-positive analysis

| Risk | Guard |
| --- | --- |
| A bill paid from a bank that is not imported yet looks unpaid | the sentence says "since the statement" (what the records show); "Paid from another account" hides that one bill on the device; the bill goes at the due date plus 30 days |
| A bill paid by an entry not marked a transfer | same; named in the flow's watch areas |
| A statement that is late because the account is dormant | needs 2 statements; only from 5 days after the usual closing day; archived accounts stay quiet; a gap of two months shows one reminder (the next statement) |
| An irregular closing day | the median of the last 3 end dates, not the last one |
| Accounts that never had a statement | quiet (that is Import inbox setup); never hold a month open |
| A settle-up recorded but paid by cash | "Not for this balance"; a matched or marked-paid settle-up is no longer open |
| A tiny or foreign balance | $20 floor in home currency; no rate, quiet |
| A price that moves with rates | foreign-currency charges and any entry with an original currency are never read |
| Two charges in one month from one payee (several items on a bill) | not one series, quiet |
| A one-off or a changed plan | needs 3 monthly (2 yearly) charges at one amount in consecutive periods; a missed month breaks the run |
| A restaurant visited once a year on the same date at a similar bill (an anniversary dinner) | a known weakness, left on purpose: it passes the yearly rule and lists as yearly (a tighter rule would also drop true yearly charges). "Not a subscription or bill" on its sheet takes it off for good: the choice is kept by its series, so next year's dinner stays off the list and raises no price change (`tests/repeating-charges-periods.test.mjs`, "anniversary dinner") |
| A checklist for a month nobody tracks | needs every statement account to have that month's statement |
| Reminders returning when nothing changed | the dot counts only unseen ones; seen is per device and per key |

Residual: a household whose banks publish statements irregularly gets the
missing-statement reminder a few days early now and then; Later and "Not for
this statement" are there for that.

## Measured budgets

On the 10k-transaction household with production's settled split history and
a card bill, a late statement and last month's statements seeded
(`tests/reminders-budget.test.mjs`):

| Measure | Result | Bound |
| --- | --- | --- |
| D1 statements | 16 (13 when no month checklist is possible) | 20 |
| rows read | about 29,600 with a month checklist, about 21,000 without (the 26-month window of yearly subscriptions walks the date index: no index on category) | 250,000 |
| response | 2.0 KB (0.6 KB on the demo household) | 8 KB; payload budget key `reminders` 581 B +10% |
| CPU in the Worker's code (node) | 80 to 110 ms median | 150 ms target; the test bound is 250 ms so a busy machine does not trip it |
| reads | every one from an index (EXPLAIN pinned) | no scan of the ledger |

Since the price change reminder reads the repeating charge engine (stage 1,
2026-12-02) its read covers every category for 26 months. Measured on this
machine under load (10 cores, 1-minute load 7 to 10): before narrowing,
19 round trips, 49,576 rows read, 590,371 row bytes, 327 ms median CPU
(over the 250 ms bound). The read now returns months only for descriptions
charged in the last 45 days (no price change can show for any other payee:
`REPEATING_REMINDER_SQL`, grouped and windowed in SQL), every other
description as one bare row, and fetches an older description's months
only when its payee is a recent one worded differently
(`REPEATING_REMINDER_MORE_SQL`, rare; one more round trip then). After: 19
round trips, 59,766 rows read (the window pass), 426,502 row bytes, 228 ms
median CPU at a load of 6 to 10; the reminder still agrees with the card
(`tests/reminder-repeating-read.test.mjs`).

The app shell's context (categories and every tracked month) is not loaded:
that alone was 3 statements and 30,000 rows. The one read that grows with the
ledger is the subscription charges (about 13 months for monthly series, 26 for
yearly); a `(household_id, category_id, transaction_date)` index would cut it
to the few matching rows, but it is a schema change and the read is cheap
enough at this size, so it is left as the follow-up if ledgers grow. First screen
(`npm run check:bundle`): entry chunk plus Summary route 161,709 B to 162,266 B
gzip (+557 B, within the +5% tolerance; no budget raised), styles 23,707 B to
23,734 B (+27 B). All card code, copy and CSS are in the Ask route's lazy
chunks. Cold start: nothing runs at cold start; the cold-start statement
budget test is untouched and passes.

## The dot

Decision: the dot is derived from the same lazy read that runs when Ask
opens; there is no request for it on the first screen and none through the
warmup scheduler.

Why not a read of its own: Mobile speculative data is admitted only with a
measured row (gzip bytes and handler p95 on the 10k fixture), a reported 4g
connection or an unknown one with a recent required request of 500 ms or
less, and within the visit's data budget. Mobile gets one data read per visit
and the Summary and Month visits (where the app starts) spend it on the
Entries page, so a reminders read could not run where it is wanted most
without taking that read from Entries or raising the mobile budget, and
desktop's two reads per visit go to Entries and Imports. The reminders
read is small (2 KB, 80 to 110 ms), so it would be admitted on its numbers;
the budget is the obstacle, and changing the warmup policy is a larger,
separately measured decision (`docs/audits/macro-loading-baseline.md`). The
rule "never a slower first screen" is kept.

What the person gets: the dot appears for a reminder this device has not
shown yet when the app has the answer, that is after Ask has read it in this
visit: a reminder that comes back from Later (the day arrives while the app
is open), or a new one a refresh found. Opening Ask with it on show clears it.
A reminder that arose while the app was closed is on the cards the next time
Ask is opened; it does not light the dot first. This is stated in the user
guide.

Follow-up if the dot should also work on a cold start: admit one reminders read
per visit on desktop (no admission rule there) and, on mobile, a measured row
in `route-warmup-admissions.js` plus a second data read in the visit budget.
Measured inputs are above.

## Decisions on the proposal's open questions

| Question | Decision and why |
| --- | --- |
| D1. The five kinds and their thresholds | Approved as proposed (7 days before a bill, 30 after; statement 5 days after the closing day; settle-up 14 days; group balance 28 days and $20; price change $1, 5% and 45 days; month close 45 days). One thing the proposal says and an earlier draft dropped is built: a month's checklist stays for 45 days after the month ended, so on 1 to 14 November September's checklist can still show beside October's. |
| D2. Snooze per device or per person | Per device (`localStorage`), as proposed: no new table, no writes, no sync problems, and the card clears itself when the thing is done anyway. The note under Later says so. |
| D3. Month close: guidance or a recorded close | Guidance only: a recorded close needs a new domain term and rules for later edits; the four checks are derived from the books and stay true after an edit. |
| D4. Phone shows 2 or all | 2 and "N more reminders" (3 in the docked panel, 2 in the popup), so the brief still peeks above the chips. |
| D5. The dot: reuse or something new | Reuse the conversation dot (one dot for both, the label says why); no new pattern. Its limit is in "The dot". |
| D6. Card bill amount: plain until overdue or rose | Plain ink until it is overdue, then rose (a debt in arrears); a bill that is due soon is a scheduled payment, not yet a debt, and a list where every figure is rose says nothing. Splits "you owe" is rose, "owed to you" mint, "between" plain, as proposed. |
| D7. Copy | Shipped, with these changes from the mockups: the statement card says "should be out" (the app only infers it from the closing day), "Back on Thu 15 Oct" instead of "Snoozed until" ("snooze" is not a word a person uses), names instead of "him" in the settle-up sentence (it is read for either person), and wording for each hidden-money case. The words are in one file under the jargon lint. |
| Own: what "seen" means | Opening Ask with any reminder on show marks every active reminder seen (the "N more" line says the rest exist), so a third reminder behind "N more" does not keep the dot lit forever. |
| Own: card bill link | "Open card" opens the card's entries (`entry_wallet`); there is no card page, and the payment is recorded as an entry. |
| Own: month checklist tone | The Splits row's amount stays plain ink: the check does not say which way the money goes, and a wrong colour would be worse than none. |

## AI, privacy, cost and write boundaries

No AI: no provider call, no prompt, no allowance unit; the words are fixed
templates over computed facts. Privacy: the route returns names of the
household's own accounts, people and groups and amounts for the signed-in
household only, behind the same access gate as every `/api` route (the Worker
refuses a cross-site write; this route has none); no number from a ledger
description is returned (`payeeName` is the payee's name without codes). The
device memory holds keys (account ids, months) and days, never an amount or a
sentence. Cost: one read of a few small queries when Ask opens and when a save
invalidates a page, nothing scheduled, no allowance. Writes: none on the
server; the device writes its own `monies.reminders.v1`.

## Before and after

Showcase household (Ethan, Serene), the real route and the built app. "Before"
is the app with no reminders (the route answered an empty list), which is what
`origin/master` shows; "after" is the app as shipped. The showcase has no
statement after August, so today's reminders are its late September
statements. The dot pictures use a Later whose day has come (the cache has the
answer, one reminder is new again).

| | Before | After |
| --- | --- | --- |
| Phone: Ask opens | ![](reminders-screenshots/phone-ask-before.webp) | ![](reminders-screenshots/phone-ask-after.webp) |
| Phone: Later, then the folded line | | ![](reminders-screenshots/phone-later-after.webp) ![](reminders-screenshots/phone-folded-after.webp) |
| Phone: the Ask tab | ![](reminders-screenshots/phone-tab-before-dot.webp) | ![](reminders-screenshots/phone-tab-after-dot.webp) |
| Computer: docked Ask | ![](reminders-screenshots/desktop-dock-before.webp) | ![](reminders-screenshots/desktop-dock-after.webp) |
| Computer: Later menu | | ![](reminders-screenshots/desktop-later-after.webp) |
| Computer: the Ask field | ![](reminders-screenshots/desktop-field-before-dot.webp) | ![](reminders-screenshots/desktop-field-after-dot.webp) |

## Tests

| Test | Proves |
| --- | --- |
| `tests/reminders-rules.test.mjs` (24) | each kind with a concrete scenario and its negatives: a paid, partly paid, overdue, minimum-paid, far-off bill; an account with fewer than 2 statements, an archived or other person's account, a joint account, a cash wallet; the closing-day median and short months; settle-ups paid, matched, young, zero or between others; groups under the floor, young, settled or foreign with no rate; a price step too small, too old, in another currency, after a missed month, twice in a month, a yearly series; the checklist's four checks, the 45-day tail, a missing statement, no statement accounts; order, ties, determinism, duplicates replaced, empty |
| `tests/reminders-api.test.mjs` (4) | the real Worker and D1: only GET, nothing for a quiet household, each view's list in order with the exact bill, the database identical after reading, a payment and an imported statement clearing their reminders, the checklist counting Other and the note per person |
| `tests/reminders-budget.test.mjs` (3) | statements, rows, bytes, CPU and payload on the 10k household, an empty household, every read from an index |
| `tests/reminders-client-model.test.mjs` (17) | card limits and "N more", words and money on every card, the tones, hidden money, Later and its dates, targets, the folded line, the checklist's one finished line, device memory across a reload, pruning, blocked storage, the dot's count, the headline leaving out a covered card bill |
| `tests/reminders-copy-lint.test.mjs` (4) | no engine term ("rule", "snooze", "occurrence", "key"), no app jargon, no retired name, no sign word in hidden money |
| `tests/e2e/reminders-in-ask.spec.js` (16) | on a phone and in the 1440 docked panel: cards above the brief, 2 or 3 and "N more", Later's sheet or menu and what it remembers, undo, the skips, each action's page, the checklist, hidden money, nothing and no shift when empty, a failed read, add mode and the first screen make no request, the dot appears for a returning reminder and clears when seen, blocked storage, nothing reaching under the panel |
| `tests/e2e/api-performance.spec.js` | the route's timing and its payload budget |

Every one fails on `origin/master` (no rules module, no route, no cards); they
pass here.

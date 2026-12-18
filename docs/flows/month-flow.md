# Month Flow

This doc describes the Month page flow in three parts:

- route flow
- state flow
- data flow

## What changed on Month (2026-11-14)

For the month in progress only, Month shows Summary's "What changed" card
unchanged between Money insights and Spending mix (`data-month-card="changed"`),
a lazy import that reads its own `/api/summary-changed` once the page is usable.
Other months leave an empty slot with no height.

## Month wrap-up (2026-11-14)

For a month that has ended (or the month in progress in its last 3 days),
with entries, Month shows the "Wrap up" card after Money insights
(`data-month-card="wrapUp"`; design.md "Month wrap-up"). It reads its own
`GET /api/month-wrap-up?view=&scope=&month=` once the page is usable
(`useSummaryCardQuery`, `fetchRequiredQuery`, key
`queryKeys.monthWrapUp`); the plan and the monthly note come from the Month
page state, so the Month page response is unchanged. Actions: Left in Other
opens Entries (`entry_category=Other`, `entry_type=expense`), estimates open
Entries on their ids, statements open Imports, Splits opens `/splits` for
the month, Over plan switches to Plan if needed and goes to `#month-plan`,
the note opens the month note dialog. "See all" mounts the What changed card
for that month (`/api/summary-changed?month=`) and scrolls to it. A month
with no entries or still under way makes no request.

Since 2026-12-18 the answer carries `done` (`src/domain/month-done.ts`, the
rule To do reads too; DOMAIN.md "Done Month"): once the month has ended and
its four blockers pass (statements, Other, estimates, Splits from the month)
the card is the one line "October is wrapped up" with no visit needed, and
under it only the information still worth saying (Over plan, a note not
written), each with its action and no mark. Over plan and the note never
hold a month open and are never counted in the head's "N of 4 checks done".
A statement account whose statement for an ended month is not out from the
bank yet is named on the Statements row with no action
(`statements.waiting`). The Splits blocker reads Splits as To do does
(`loadSplitRecords`, `openSplitsAsOf` at the month's last day), so the two
never disagree; "Usually shared" stays a line under the Splits row.

## Of this repeats on the plan (2026-12-02)

Once the page is usable (`cardsUsable`), `useRepeatingMonth` (`use-repeating-charges.js`) reads
`GET /api/repeating-charges/month?month=&view=&scope=` for the page's month
(any month) through `fetchRequiredQuery`. `plan-repeats-model.js` turns its
`planCharges` into a figure per plan line (`repeatsByPlanLine`), handed to
Plan Studio's rows and the plan tables as `repeatsFor(rowId)`. A failed or
missing read shows nothing. The figure opens as `spent` narrowed to its
entry ids (`planRepeatsFigureMinor`); it never changes a planned amount.
`repeatsWords` words it "All of this repeats" when it equals the row's
planned amount (as shown) to the cent, else "$48 of this repeats".

## New look Month (2026-12-18)

With Settings' "Try the new look" on, `MonthPanel` (`month-panel.jsx`)
renders `NewLookMonth` (`new-look-month.jsx`, a lazy chunk) instead of the
panel; off, the panel is unchanged (`ClassicMonthPanel`). design.md "New
Look", "Month" has the screens.

- Route flow: the URL is the Month page's (`/month?view=&month=&scope=`).
  The screen (month, setup, month end) is chosen once the plan is first
  read for that view, month and scope and then follows the person's taps
  (component state, not the URL). "the full plan" shows the panel as it
  was for the rest of the visit to that view and month.
- State flow: the plan read lives in the query cache under
  `["new-look-month-plan", view, month, scope]` (`useSpendPlan`,
  `new-look-plan-data.js`), read through `fetchRequiredQuery` (the
  required-read lease), never copied into App. A query observer that never
  fetches keeps it while the page shows it. It is read again when the
  Month page DTO under it is a new read, when `query-mutations.js` marked
  the family stale (entries, imports, month changes), and when the page is
  shown again more than 30 s after the last read. Only a failed first read
  shows the error; later reads are background refreshes. The setup holds its own
  draft: the chosen basis, the typed text and each line's typed amount;
  nothing is saved until Next or Done.
- Data flow: step 1 posts `POST /api/month-plan/funding` (`{ month,
  viewId, basis, amountMinor, scope }`); steps 2 and 3 post only the
  changed lines to `POST /api/month-plan/apply-changes` (`update` with the
  line's stored amount as `expectedMinor`, or `create` for a new budget
  line in a person's own view). After a save the plan read runs again
  through `runBackgroundRefresh`, and after a line save the Month page
  read too (`buildMonthMutationRefreshPlan({ kind: "plan-row-edit" })`).
  Until that read lands, the saved amounts stand in for the read ones, so
  Back then Next sends nothing again.
  A 409 (the salaries or a line changed since) reads the plan again and
  says so; a 503 (the funding table is missing) shows the server's plain
  message; nothing moves on.

## Month spend plan (2026-12-18, data layer only)

The calendar month plan (DOMAIN.md "Month Spend Plan") has its own
read-only route, `GET /api/month-plan/spend?view=&month=&scope=`
(`src/server/month-spend-plan-route.ts`,
`src/domain/pages/month-spend-plan.ts`, rules in
`src/domain/month-spend-plan.ts`); the Month page response is unchanged.
The month defaults to this one in the household's day, and can be at most
next month (400 otherwise). With the new look off nothing on the client reads
it; with it on, the new look's Month page does (below).

What it answers:

- `clock`: the stage (`past`, `current`, `future`), days in the month,
  days gone, days left (today included) and the share of the month gone.
- `funding` (the chosen basis and amount, or `plan_income` from the
  month's income rows, or null) and `fundingOptions`: `fundedBy` (last
  month), `salaries` (each person's detected salary: status, amount, day,
  matched the last 3 months, extra, payers), `usual` (the last 3 complete
  months' average income) and `lastMonth`.
- `setAside` (bills, saving, investing and their rows, each bill paid or
  not paid yet, with what covered it and what it cost over its plan),
  `billsOverMinor` (the bills' overage, so the lines add up to spent), `leftToSpendMinor`, `leftToSplitMinor`, `categories` (each
  everyday line's plan, spent, left, over and usual), `otherCategories`
  (spending or a usual with no line) and `usualMonths`.
- `rails` (null with no funding and no income rows): plan, spent, left,
  share left, days left, `perDayMinor` and `moneyVsMonth` (days gone share,
  spent share, difference in points).
- `monthEnd` (an ended month only): kept or over, each category under or
  over.
- `pace` (the month in progress only, `pace-facts.ts` unchanged) and
  `cashTiming` (the scheduled check's shortfall due this month in the view,
  or null).

Example (household, 18 December, typed funding of $10,000):

```json
{
  "viewId": "household", "scope": "direct_plus_shared", "today": "2026-12-18", "month": "2026-12",
  "clock": { "month": "2026-12", "stage": "current", "daysInMonth": 31, "daysGone": 17, "daysLeft": 14, "daysGoneShare": 0.5484 },
  "funding": { "source": "typed", "amountMinor": 1000000 },
  "setAside": { "billsMinor": 200000, "savingMinor": 150000, "investingMinor": 50000, "totalMinor": 400000,
    "rows": [{ "id": "rent", "label": "Rent", "categoryName": "Housing", "job": "bill", "plannedMinor": 200000, "dueDate": "2026-12-01", "coveredMinor": 200000, "status": "paid", "overMinor": 0 }] },
  "leftToSpendMinor": 600000, "leftToSplitMinor": 500000,
  "categories": [{ "name": "Groceries", "rowIds": ["groceries"], "plannedMinor": 60000, "spentMinor": 30000, "leftMinor": 30000, "overMinor": 0, "usualMinor": 55000 }],
  "otherCategories": [{ "name": "Transport", "spentMinor": 20000, "usualMinor": 18000 }],
  "billsOverMinor": 0,
  "rails": { "planMinor": 600000, "spentMinor": 100000, "leftMinor": 500000, "shareLeft": 0.8333, "daysInMonth": 31, "daysLeft": 14,
    "perDayMinor": 35714, "moneyVsMonth": { "daysGoneShare": 0.5484, "spentShare": 0.1667, "differencePoints": -38 } },
  "monthEnd": null,
  "fundingOptions": { "fundedBy": "2026-11",
    "salaries": { "fundedBy": "2026-11", "amountMinor": 1000000, "people": [
      { "personId": "person-tim", "name": "Tim", "status": "arrived", "amountMinor": 600000, "date": "2026-11-25", "matchedLastThree": true, "extraMinor": 0, "payers": ["Harbourline Logistics"] }] },
    "usual": { "amountMinor": 1010000, "months": ["2026-09", "2026-10", "2026-11"] },
    "lastMonth": { "amountMinor": 1000000, "month": "2026-11" } },
  "usualMonths": ["2026-09", "2026-10", "2026-11"],
  "pace": { "month": "2026-12", "range": { "...": "pace-facts.ts" } },
  "cashTiming": null
}
```

What the month can spend is saved with `POST /api/month-plan/funding`
(`{ month, viewId, basis, amountMinor, scope? }`): one batch with its audit
event, the scope stored with it; a basis other than `typed` must carry the
amount the read offered in that scope (409 when the entries changed since);
503 with a plain message while the database lacks the funding table. The plan's lines keep saving through
`/api/month-plan/save` and `/api/month-plan/apply-changes`.

## Route Flow

Route entry:

- `/month`

The route state carries the selected view, month, and scope. The browser URL
remains the source of truth.

Month has no tab of its own: it is the `Summary` tab with one month of the
header's range picked (`summary-flow.md`). `/month?month=YYYY-MM` deep links
(bookmarks, the Shortcut, guide links) open the Summary tab, marked active,
with that month picked. The header keeps the range (start and end pickers,
arrows that move the range); a range change moves a month the new range no
longer has to the nearest month it has. The month is changed in the phone's
floating island (`Sep 2026 ▾` opens the "Pick a month" sheet, whose All
months card returns to `/summary`; the step arrows show on the desktop
floating bar only since 2026-12-18) or in the desktop month row. Every month
choice keeps the range pinned in the URL (`summary_start`, `summary_end`).
The Summary tab link opens All months.

## State Flow

Month state is split between:

- route state for month and scope
- server state for the month page DTO
- workflow state for plan-row editing, notes, and drilldown return
- transient UI state for sheets and dialogs

The page must preserve active edits while background freshness catches up.

The top of the page is one lead card (`MonthLead` in `month-overview.jsx`,
design.md "Lead · Support · Detail"): "Spent · May 2026", the month's actual
spend "of" its planned spend, the bar, the percent of plan and how far under
or over plan. Income (received, with "plan $x"), Saved (with "target $x") and
Remaining budget are one row of three equal columns inside the card, under
the bar, split by hairlines, in text colour only (no tinted boxes); the card
is at most 270 px tall on an iPhone 13 (the groups have room between them,
design.md "Lead rhythm") so Money insights still start above the fold. The
figures are the month page DTO's metric cards plus the month's Summary row
(`buildMonthLeadModel`), so they equal what the six tiles showed; the
Remaining budget column (labelled "Not planned yet" or "Planned more than you earn", "Remaining budget" when money is hidden) opens its explanation. Nothing scrolls sideways at
390 px (`tests/e2e/summary-month-lsd.spec.js`).

The card's Plan | Simple switch (`lead-view.js`, DOMAIN.md "Lead View")
shares Summary's remembered choice (per login, from the app shell) and sets
the page's mode. Simple is "Earned $x · Spent $y" over the savings bar
without its plan bar, with the plan-free facts and no plan line, money jobs
or columns; the insights leave out the plan ones; and "Money in" (income
entries by source, from the month page's own entries) with "Plan this
month" replaces the plan tables, which Plan keeps for editing. Month
opens in Simple, with a plan or without, until a choice is made
(`tests/e2e/lead-simple-view.spec.js`).

Plan view opens with Plan Studio (`plan-studio.jsx`, design.md "Plan
Studio", DOMAIN.md "Plan Studio") in place of the plan tables: a Sliders | List
switch in the toolbar's row (`plan-mode-switch.jsx`, "How to show the plan",
remembered per login, Sliders by default; stored values `studio` and
`tables`) shows one or the other. The sliders stay mounted while List shows, so
held changes survive the switch; a month with nothing planned shows only the
tables. A row's menu reaches the note, the details sheet, matching entries and
removing; "Add a line" and "Add income" open the plan-row sheet (a line with a
due date is stored as a planned item, any other as a budget bucket).
Add to Savings on extra income is one Save plan request (`/api/month-plan/apply-changes`):
it raises the Savings line and raises or creates the person's Extra income
line by the same amount, so Planned in and Savings both rise and Left over does not move. The Month
page DTO carries a small `history` tuple per plan and income row (last month's
plan and actual, the three-month average actual; DOMAIN.md "Plan history") for
the slider popover. It reads the page's income
rows, plan sections and the lead's figures, holds its changes locally (one
Undo stack, Reset to saved) and saves them with one request,
`POST /api/month-plan/apply-changes`, naming each changed row and the amount
it must still hold: all or nothing, 409 when a row changed underneath (the
studio keeps the edits and says so), a failed save keeps them and offers Try
again. After a save the page shows the saved amounts (`isPendingDerived`)
while `runBackgroundRefresh` reloads the month, exactly as after a row edit.
The combined household view is read only (no sliders, Save plan or What
if). Above the plan, in Studio and the tables alike, one line says why and
offers each person's plan ("Edit Ethan's plan", `month-household-plan-hint.jsx`):
it sets `view` to that person, keeps the month and lands on `#month-plan`.
The line is plain ink with real buttons, never a rose underline.
Saving words (owner sweep, 2026-12-18): the amount sheet and What if both say
"Apply to plan" (each holds a number in the plan), "Save plan" keeps them,
and a plan-row sheet, a row note and the month note say "Save" (each saves at
once); "Set amount" and "Done" are gone from the plan. Simple view does not load the studio. Proof:
`tests/e2e/plan-studio.spec.js`, `tests/e2e/plan-studio-v2.spec.js`,
`tests/e2e/plan-studio-layout.spec.js`.

The plan tables (Income, Monthly budget, Bills and dated payments) keep their table
markup on every layout and add hierarchy: the item leads, the money columns
are right-aligned, and a thin bar under each actual shows actual against
plan. On the sheet layout each row is a compact card (bubble, item and
category, actual of planned, the bar, the note and the variance) and the
tables never scroll sideways; a tap opens the plan card sheet as before.

Opening a plan row (income, planned items, budget buckets) starts the same
edit on both layouts: inline editing on desktop, the edit sheet on mobile. A
row opens from a click anywhere on the row outside its own controls, or from
the "Edit <label> row" button in the item cell, which is the keyboard path
(Tab, then Enter or Space). One click opens the row once; only the `<tr>`
carries the click handler. The scope pills and match filter chips are toggle
buttons and expose their state with `aria-pressed`.

On the sheet layout the plan-row add and edit sheets are a plan card
(`month-plan-sheet.jsx`, design.md "Lead · Support · Detail"): the planned
amount is the editable lead (decimal keypad), actual against it is a bar
with what is left or over (income: what is still to come), month, owner and
entry count are chips, and Actual ("See the N entries", the same drilldown),
Item name, Category, Date, Account and Note are rows that edit in place.
Cancel and Save are in the bottom bar; the ✕ is a 44px target. Every field,
the draft, the save request and the error handling are the ones the sheet
had; `tests/e2e/lead-support-detail.spec.js` checks the save, Cancel, the
tap targets (44px or more), hidden money and a failed save on an iPhone 13
profile (tagged `@webkit`). There is no client check of the planned amount:
text that is not a number saves as its digits, or $0.00, as before. The
sheet swipes down to close (design.md "Mobile Sheet"): unchanged it closes,
and with a changed planned amount, name, category, day, account or note it
springs back and asks "Discard changes?"; the match sheet counts only the
ticked entries as its draft, not the filters. Like every bottom sheet with a bottom bar
it lifts itself above the iPhone keyboard (`EntryMobileSheet` uses
`use-keyboard-inset.js`), so Save and the focused field stay in sight;
`tests/keyboard-inset.test.mjs` pins the wiring and the hook's behaviour
with a stand-in visual viewport, because a browser test cannot open the
iPhone keyboard.

The mobile edit, add and match sheets are modal dialogs (`EntryMobileSheet`).
Focus moves into the sheet on open and stays inside it. Escape or a backdrop
tap closes it and discards the draft, as the desktop dialogs do. Focus then
returns to the row button or "+ Add bill or dated payment". While a save is in flight,
Escape is ignored, so a failed save keeps the sheet and its draft.

"Mobile" here means the Month sheet layout (`MONTH_SHEET_LAYOUT_QUERY`): a
phone, or a portrait tablet up to 1024 px wide. On a portrait tablet the
rest of the page keeps its desktop layout, and the sheet still opens as a
bottom sheet over a dimmed backdrop, inside the visible viewport, with its
Save and Cancel buttons in reach. Saving a new item keeps the sheet open
with a fresh item. `tests/e2e/mobile-sheet-focus.spec.js` ("Month sheet on a
portrait tablet") checks this at 900×1200 and 820×1180 with touch, and that
Entries keeps its desktop editor at those sizes.

From 761 to 1,099 px wide (tablets in either orientation, small laptops)
the Month page fits the screen and never scrolls sideways. The plan tables
fit whole from about 900 px (notes wrap to two lines); narrower than that,
the Account and Note columns scroll inside the table while Category, Item,
Planned, Actual and Variance stay on screen. "+ Add bill or dated payment", the row
open buttons, the header tabs and the period controls stay on screen and
uncovered, and inline Save and Cancel stay at the visible edge of the table.
From 1,100 to 1,199 px the plan tables tighten a
little (narrower cell padding, notes cut off earlier on one line) so the
full tables fit whole, also with wider fonts, and every note's edit icon
stays on screen. The phone layout and 1,200 px and wider are unchanged.
`tests/e2e/month-mid-width-layout.spec.js` checks 820×1180 (full mobile
emulation, sheet layout) and 1024×768 (inline editing).

"Save matches" in the match dialog (desktop) or sheet (mobile) shows
"Saving...", takes one submit, and ignores Escape and Cancel until the save
settles. A failed save keeps the dialog or sheet open with the draft and an
inline error. Only a successful save closes it and refreshes the month.
Saving a category from inside a Month sheet saves only the category.

Every other Month write also waits for the server. Deleting a plan or income
row, saving a row note or the month note, and duplicating, resetting or
deleting the month each show that they are working, send one request, and on
failure keep the row, draft, popover or dialog open with an inline error.
Totals and the table never show a change the server did not accept. Reset
month and delete month open their confirmation dialogs from the Actions menu
(before this fix the dialogs closed with the menu and could not be used).
Delete month stands apart from Duplicate and Reset: a rule above it in the
desktop popover, its own group with a gap in the phone sheet, in the danger
ink, and still behind the typed "delete month" confirmation.

After a plan row save (the mobile edit sheet, desktop inline editing, or a row
note) the row shows the saved values while the month reloads in the
background. Reopening the row before that reload lands opens its editor on
the amount and note just saved, not the values from before the save
(`buildSavedMonthPlanFields` in `month-state.js` writes both the shown and the
source fields). `month-save-checks.spec.js` holds the reload to check this on
both layouts.

If the Month page fails to load after navigation, it shows the page error
panel with "Try loading again" instead of the previous page. An empty
match picker says "No matching expense entries fit the current filters."

## Data Flow

Month data comes from:

- `GET /api/month-page`
- `GET /api/summary-account-pills` for the view, fetched beside it: the
  Accounts section's balances and statement health and the money check-in's
  statement-gap Quick fix (a statement that does not match). The query and
  its cache are shared with Summary's "Accounts".
- `GET /api/summary-page` for the range, through the Summary owner
  (`loadSummaryRangeContext` in `App.jsx`): the header's range, the month
  arrows and the month sheet's figures. Coming from All months it is
  already cached under the pinned range, so no request is made; a `/month`
  deep link fetches it once. It is optional for this page: its failure
  never shows the Month error screen, and until it lands the header shows
  the URL's range and the month controls wait. After a Month save clears
  the Summary cache, opening the month sheet reads it again.

The Month lead's savings bar and money jobs read the month's transfers
into and out of investment accounts from `monthPage.investmentMoves`
(optional, left out when both are zero; DOMAIN.md "Money job").

Spending mix for the picked month (below the money insights, above the
plan tables) reads `monthPage.categoryShareChart` from this DTO
(`selectMonthSpendingMix` in `month-spending-mix.js`): no request of its
own, also on a deep link before the range's Summary page lands. It is the
same projection as the Summary page's `categoryShareByMonth` entry for the
month (`buildDonutChart` over the view's entries in the scope);
`tests/month-spending-mix.test.mjs` holds the two equal for every view and
scope. A category row's arrow opens Entries for that category in this
month and scope (`handleOpenEntriesForActual`, as the tables' Actual
drilldowns). `tests/e2e/month-spending-mix.spec.js` proves it on a phone
and a desktop.

Its change note (design.md "Month cards") compares this month's
`summaryPage.months[0].realExpensesMinor` with the month before's stored
total in the range's Summary page, which App.jsx already holds beside the
Month page (`loadSummaryRangeContext`) and hands down as
`rangeSummaryMonths`. `selectMonthSpendChange` (`month-spending-mix.js`)
runs Summary's own rule (`buildSpendChange`): complete months only, the
month before must be in the range, a base of at least $100. No request and
no payload change: a month in progress or the range's first month has no
note, and while the range page is on its way the note's line is held so
the donut does not move. `tests/month-spend-change.test.mjs` and
`tests/e2e/month-cards.spec.js`.

Month mutations may also cause targeted refreshes in:

- `entries`
- `summary`
- `splits`

when the mutation semantics require it.

## Ownership Notes

Month owns:

- month planning and budgeting
- note editing
- plan-link editing
- drilldown return behavior

A transfer with a purpose (DOMAIN.md "Transfer Purpose") reaches Month
already read for the view (`adjustEntriesForView`): in the sender's view it
is an expense in its category, so it counts in the lead, Spending mix and
budget lines, and the plan-link picker offers it for a dated line such as
"House loan" (the link command accepts a transfer out with a purpose). In the
receiver's view it is a payback in that category. The household view is
unchanged, and its plan lines count expenses only, as before.

## Audit Status

Current status: aligned with tests and runtime behavior.

Watch area:

- keep route returns settled but non-destructive

## Known Exceptions / Watch Areas

- drilldown return behavior intentionally preserves the active workflow instead
  of hard-resetting the page
- month refresh may still fan out to dependent slices when the mutation touches
  real ledger evidence

On phones, a picked month other than the current month offers Back to this month
when the current month is in the displayed range. It uses the same month-choice
navigation, keeping person, scope and range. Default scope text makes room on
the island row; non-default scope stays visible with a separate context row.

The phone island puts the same Sliders | List segmented switch between the
person chip and the month navigator, and while editable sliders hold changes,
Undo from that same draft history. List mode does not invent an undo for
already-saved row edits. Switching mode preserves held slider changes.
A non-default scope remains visible. Pinned information and interactive menus
consume dismissal presses, so the first outside tap cannot edit a slider.

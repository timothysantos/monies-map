# Entries Flow

This doc describes the Entries page flow in three parts:

- route flow
- state flow
- data flow

## Route Flow

Route entry:

- `/entries`

The route state carries the active view, month, and entry filters. The browser
location is the source of truth for the current filter contract, read and
written in one module (`entry-filter-params.js`, shared with the Ask page's
answers):

- `entry_search` (words every row must contain), `entry_wallet` (account
  ids, repeated), `entry_category` (names, repeated), `entry_type`,
  `entry_id` (the check-in's links), `entries_scope`;
- `entry_min` / `entry_max`: an amount limit in dollars, compared with the
  amount the row shows for the view. Only an Ask answer sets them; the
  filters' Reset clears them;
- `entry_day_from` / `entry_day_to`: a run of days (YYYY-MM-DD, both ends
  included) from the filters' **From** and **To** or an Ask answer ("last
  week"). It replaces the month scope (owner-approved batch, 2026-11-18):
  `month` is the last day's month, the months back to the first day's are
  read with the same `from` request a period of months makes, and the list
  keeps only rows dated inside the days (`entry-filtering.js`). Picking one
  end alone sets a one-day run; picking a day on the far side of the other
  end moves that end with it; clearing either end clears both
  (`applyEntriesDayRange`). Another month picked in the header drops it
  (the last day must be in `month`, `readEntriesDayRange`), as do Reset,
  the chip's ✕ and a trip view; setting it drops `entry_from`/`entry_to`
  and `entry_trip`. On a wide screen the two fields wrap onto a row of their
  own under the other filters; the older filters keep the widths they had before
  them (`tests/e2e/entries-filter-bar-fit.spec.js`). At most 24 months long. The lead's eyebrow and the chip
  at the top of the list say the days ("Spent · 9 to 15 Nov"; the year
  only when the days are not all this year);
- `from_ask=1`: the filters came from an Ask answer's `Open in Entries`.

None of these ride along to another tab (`sanitizeTabParams`).

The From Ask chip (`entries-ask-chip.jsx`, design.md "From Ask chip") shows
while `from_ask=1` and a list filter are in the URL: "From Ask · Groceries ·
over $50.00 ✕". It names the filters as the URL now has them. Its main
button goes back to `/ask` (view, month and scope), where the conversation
is as it was; ✕ removes the list filters and `from_ask` and keeps the view,
month and scope. On a phone it floats just above the View and scope bar
(the + sits beside the bar); on a wide screen it sits at the top of the list.

On phones, the floating island names the effective filters and row count,
except while the From Ask chip shows: the chip names them then, so one
filter shows once (2026-12-18). The bar has no month arrows on a phone (the
header has them), and the + sits beside the bar.
Tapping that summary opens the existing View and scope sheet at its filters;
Clear resets every Entries filter (also figure/range bounds and `from_ask`),
keeping view, month and scope. Default scope wording makes room on the same
row; a non-default scope stays visible with a separate context row. A live
status announces changes. The island remains fixed, without changing list
padding or scroll position. On a wide screen, the same compact control returns
above Ask after the header scrolls away: its left side carries the primary tabs
and its right side carries the view, scope and month controls. A translucent
directional page button appears briefly in the middle while a long list is
moving: scrolling down offers the bottom, and scrolling up offers the top. No
request or server-state owner is added.

`editing_entry=<entryId>` links one entry's editor (from Splits, Settings,
import review, a reload, or Add to splits keeping the open entry in the
URL). The param is the only source of the linked entry; the panel keeps no
copy of it. It acts on each param value once (`linked-entry-request.js`):
The editor's **Copy link** button creates this exact URL, including the
entry's month and current view.
it opens that entry when this month's rows have it, or treats the link as
handled when that editor is already open. A handled link never reopens the
editor while the param is still in the URL, so saving (which closes the
editor, waits for its refresh, then removes the param) or closing cannot
bounce the editor back open. A new param value, including the same entry
linked again after the param was removed, opens it again. Closing or
saving the editor removes the param with a replace navigation.

## State Flow

Entries state is split between:

- route state for view, month, and filters
- server state for the entries page DTO
- workflow state for quick-entry, inline editing, add-to-splits, and delete
- transient UI state for mobile sheets and dialogs

The page should keep rows visible while draft edits are in progress and only
apply the final contract on save.

Empty views use the shared `EmptyState` ("No entries match this view.", or
the wallet-view mismatch block with its two view buttons). The mobile add
and edit sheets are modal dialogs. Escape closes them, except while a save
or delete is in flight, and focus returns to the opener. Sheet errors are
announced as alerts. Both swipe down to close (design.md "Mobile Sheet"):
the edit sheet reads `hasEditingEntryChanges` and the add sheet compares
the draft with the one it opened with (`useDraftChanged`), so a changed
draft springs back and asks "Discard changes?" instead of closing;
`sheet-swipe-dismiss.spec.js` proves it on an iPhone 13 profile and in
Chromium.

The edit sheet (phone) and the inline editor (wide screen) both render
`EntryEditCard` (`entry-edit-card.jsx`, design.md "Lead · Support ·
Detail"): a lead card with what it was and the amount, Support chips, and
Detail rows. It patches the same draft through the same `updateEntry`,
`updateEntryAmount` and owner handlers the grid editor used, so the saved
payload is unchanged; the Splits row runs the same Add to splits / View
split actions, Delete entry goes through the in-app confirmation (for an
entry on Splits it first reads the split, `POST /api/entries/linked-split`,
and asks "Remove it from Splits too?" with Remove from both, Keep it in
Splits and Cancel; a settled split offers only Keep it in Splits;
`entry-delete-split-model.js`, `entries-delete-linked-split.spec.js`), and a
statement-certified entry keeps its bank facts read-only (description,
amount, date, wallet, posted date; type within its direction). Its line
under the card is the short "Bank details are locked to the statement.
Category, owner, note and splits stay editable."; the full rule
(`getBankFactsLockMessage`) is the Statement certified chip's `title` and
accessible description. The phone
sheet's bottom bar is one row: Delete entry (its one destructive action),
Cancel or Close, and Save. Once the entry is on Splits its Splits row
("View split ›", named "Splits: View split or Remove from Splits") opens a
small menu: View split, and Remove from Splits, which asks with the
"Remove from Splits?" dialog (button **Remove**), removes only the split and keeps the entry; a
refusal shows in that dialog (`entries-split-row-menu.spec.js`). Add to splits presents its groups as a list, then
0%, 50% and 100% share choices and an explicit confirmation. On a phone,
choosing the group closes that list and shows the share choices in the edit
sheet before anything is added. The add sheet
(composer) still uses the grid form (`EntryEditorFields`).

On a phone the card's date, wallet and owner chips open the same picker as
their Detail row (the wallet's unfolds More details). On a wide screen the
inline editor has no Date, Wallet or Owner row (a row would repeat its
chip), so those chips are the fields: a date field over the date chip, a
native list over the wallet and owner chips, patching the same draft through
the same handlers, so the saved request is the one the rows sent
(`entries-lsd.spec.js`). A certified entry's date and wallet chips show a
lock and open nothing (the owner chip still edits), and the bank state chip
is never an editor (design.md "Tappable chips"). The bank state chip names the tool that saved
an entry the bank has not checked ("Apple Pay · not checked yet", "Ask · not
checked yet"; others "Not checked by the bank yet" or "Imported · not
checked yet", `copy/bank-state-copy.js`, the same words as Ask), More
details adds a read-only "Added by" row when the entry's `addedBy` is known
(and its folded hint ends "added by", `moreDetailsSummary`),
and a list row shows a small muted glyph inside its amount's line ("Added
with Apple Pay", "Added in Ask"). `addedBy` is derived on the server from
the entry's external reference, which never reaches the page (DOMAIN.md
"Added By"). Every phone picker scrolls its own options list, so a long
Wallet or Category list reaches its last option by touch
(`tests/e2e/picker-scroll.spec.js`).

The top of the page is a lead and four pills (`EntriesTotals`,
`entries-totals-model.js`): "Spent · month" in plain ink with the person's
share as its aside, then Income, Difference, Transfers and Outflow. The
figures are the filtered view's totals (`entry-totals.js`, unchanged); the
model only picks tones (`entryTotalsTones`: income and the difference carry
their direction, the rest is plain ink) and shows a person's share where it
differs from the whole. Two Detail rows sit with the lead: "Spending by
category" (its value the top three shares, "Travel 43% · Other 23% ·
Church 10%") opens the breakdown, folded by default and kept open or folded
on the device (`monies-map:entries-breakdown`); the breakdown is Spending
Mix's compact donut and lean list (`EntriesBreakdownPanel`, top five or
three on a phone, then "Show all N"), whose row tap toggles the row's
category in the `entry_category` filter and whose eye hides the slice; a
slice's View entries sets `entry_figure=spent` and `entry_category` to its
category (`figure-menu-model.js`). It reads the filtered entries as the
view does, so a transfer with a purpose counts under its category in a
person view. On a phone only, "Filters"
opens the View and scope sheet (`onOpenMobileContext` in `App.jsx`; the
row says "All entries" or "N filters on"). The inline "+ Add entry" is gone:
the round + opens Ask's new entry card and its "Edit in form" opens the
form. List rows show a quiet category line, the wallet as a quiet line and a
right-aligned amount, with the person's colour edge; the day header is a
hairline divider with the daily net (design.md "Entries list"). Scrolling a
day, its header pins at the top of the screen (just below the demo or local
banner where there is one) while its rows pass under it, until the next
day's header pushes it up; pinned, its background is a page-coloured band
the full width of the window with a hairline at its foot, while the date and
daily net stay on the content column. A row reached by keyboard stops below
it (`tests/e2e/entries-sticky-date.spec.js`; frames in
`docs/audits/entries-sticky-date/`).

## Category list

The category label on a row is a button that opens the shared category list
(design.md "Category list"): a popover on a wide screen, the picker sheet on a
phone, with a search, the best guess first and the other categories
alphabetically. Picking saves through `changeEntryCategory`
(`entry-actions.js`), which is `persistExistingEntry` with the row as it was as
the previous state, so the refresh plan, the audit event and the habit and
rule-suggestion learning are the Edit entry card's. A refused save keeps the
list open with the message; a row linked to Splits opens its editor with the
new category so the connected split's question is asked first. The best guess
is `POST /api/entries/category-guess`, asked once when the list opens
(DOMAIN.md "Category Guess"). The Category row of the Edit entry card and the
form, and the Entries category filter, open the same list.

## Data Flow

Entries data comes from:

- `GET /api/entries-page` (`view`, `month`, and `from` for a period of
  months: a card's View entries over a Summary range sets `entry_from` and
  `entry_to`, and the page lists every month from `from` to `month`, at
  most 24; `monthPage.rangeStartMonth` names the first)

A card's View entries also sets `entry_figure` (design.md "Openable
figures", `src/domain/money-figures.ts`): the list keeps only the rows
behind that figure, the lead shows its total ("Invested · Jun 2025 – May
2026"), and a chip at the top of the list names it; its ✕ drops
`entry_figure`, `entry_from` and `entry_to`. The money check-in keeps
reading the page's own month.

Each row of that page carries the entry's `time` ("HH:MM", the household's
local clock time) only when one was recorded: an Apple Pay entry (the time the
server received the Shortcut's request), a hand-made entry (its Time field,
now by default when dated today) or an Ask-saved one. Bank-imported and
backdated entries have none. The row shows it beside the wallet line ("2:32
pm"), the Edit entry card on its date chip ("Today · 2:32 pm") and in a Time
row under More details (clearable), and a day lists its timed entries latest
first, then the rest in their usual order. `/api/entries/create` and
`/api/entries/update` take an optional `time`: left out keeps the stored time
(on a create: now when the date is today), null or empty clears it, anything
that is not `HH:MM` is refused (400). No other page's entries carry it.

Entries mutations may also refresh:

- `month`
- `summary`
- `splits`

depending on the kind of change and whether the row change affects ledger
evidence.

### Waiting taps

`GET /api/entries-page` adds `waitingTaps` (DOMAIN.md "Waiting Tap";
`src/domain/waiting-taps-projection.ts`) only when an Apple Pay tap is
waiting for its amount in the view (household: everyone's; a person: their
own). One read in the same wave as the entries; a tap past 7 days is put away
on that read. A bare tap at home (no shop, nothing paid in another currency,
no trip that day) is left out, so a transit gate adds no card (it stays a
match candidate for the bank's alert and statement). The lazy `WaitingTapCards` posts `/api/waiting-taps/complete`
or `/api/waiting-taps/remove`; on success Entries invalidates the tap's month
(entries, month, summary) and refreshes the page through
`runBackgroundRefresh`. `?waiting_tap=<id>` focuses that card. Not shown on
the trip view (`entry_trip`).

### Repeats

Once the list is on screen, `useRepeatingMonth` (`use-repeating-charges.js`) reads `GET
/api/repeating-charges/month?month=&view=&scope=` (DOMAIN.md "Repeating
Charge") through `fetchQueryWithLease` into the query cache: the listed
series with a charge in the page's month and `entries: { entryId:
seriesKey }`. A row in one gets the quiet repeat mark (`.entry-chip-repeat`,
no words, named "Netflix repeats: details"); an expense's card gets the
"Repeats" row (`repeatsRow`, "No" or "Every 3 months, until Jun 2027").
Both open the Subscriptions and bills details sheet (`RepeatsSheet`, from
Spending mix's chunk) for that entry, with How often and Ends; Save posts
`/api/repeating-charges/mark`, invalidates `repeating-charges`,
`repeating-charges-month` and `reminders`, and leaves the trip note's line
("Repeats every 3 months") with Undo (`restore` with the state before). A
failed read shows no mark and "No"; nothing errors. The read is not part of
`/api/entries-page`, so the page payload is unchanged.

## Trip page

A trip or event's own page (DOMAIN.md "Trip page", design.md "Trip page")
sits under Entries: route `/trips/<id>`, tab id `trip`
(`getSelectedTabId`), the Entries tab lit (`routeIds`), a lazy route module
(`route-modules.js` `trip`, never warmed automatically:
`NO_AUTOMATIC_MODULE_ROUTES`). It has no shell page request: the panel
(`trip-panel.jsx`) owns its data through `trip-page-owner.js`.

- Ways in: a trip figure's menu ("Open Seoul trip", figure-menu-model.js,
  anywhere but the page itself), the trip view lead's "Open Seoul trip", and
  each Trips & events row's arrow (`TripEventsSheet` `onOpen`). Each keeps
  the URL's view, month and scope (`tripPageLocation`,
  trip-figure-search.js).
- Reads: `GET /api/trip-page?trip=<id>` once when the page opens (required,
  through the shell's `fetchRequiredQuery`, bypassing the kept answer, so a
  change made on Entries shows when the page opens again), and
  `GET /api/trip-page?trip=<id>&day=YYYY-MM-DD` once per day the person
  opens. A superseded read never lands (generation). `{ tripPage: null }` is
  "This trip or event is gone."; a failed read shows "Try again".
- Server: `src/domain/trip-page-projection.ts`, one step of six reads (the
  trip, the figures grouped by day, category, kind, payer and how firm, the
  five biggest, the shares on Splits, the expenses that may need a look (one
  windowed pass, LIMIT 200) and the waiting taps in the trip's dates), all
  bounded by the trip's link rows (tests/page-load-scale-guard.test.mjs;
  `trip-page` in the API payload budget). `firmness.parts` sends the part
  with the most entries without its ids; `trip-page-model.js`
  (`firmnessParts`) works them out from the days'. `needsLook` is left out
  when empty.
- Needs a look's actions (`needsLookTarget`): a payment with no amount opens
  Entries with `waiting_tap` (its card; the trip view does not show it); an
  entry opens its editor (`editing_entry`) in the household's trip view,
  whose lead's "Open Seoul trip" is the way back; two that may be one
  purchase open the trip view with both `entry_id`s.
- Purchases another app sent that were not saved (`receipt_unsure`, DOMAIN.md
  "Assistant Intake"): the server keeps why (`why`: `several`, `weak`,
  `waiting_tap`, `unsure`, `no_wallet`, in the record's `written_json.look`),
  how many payments could be it (`count`) and the entries (`entryIds`, at
  most 6) or waiting payment (`tapId`) among them; a line kept before this
  has none and reads as "no payment matches it surely". Each line starts
  "A purchase was sent from {the link's label, else another app}, but …"
  (a receipt is the paper; the purchase is what was sent). One line each
  (`needsLookLine`, trip-page-model.js): `several` "See them" and `weak`
  "See it" open Entries with just those `entry_id`s (household view, the
  line's month, no trip filter, since they may be off the trip);
  `waiting_tap` "Add the details" opens Entries with `waiting_tap`;
  `no_wallet` "Choose a cash wallet" opens Settings with
  `settings_section=paymentWays`; `unsure` has no action in the app (the
  fix is to send it again); a line with no reason or no entries falls back
  to "Open Entries" at its month. A line with a source link adds "Open
  receipt in {label}". Any reason the page has no words for, or a known one
  missing what its action needs, is read as `unknown` and shown as "This
  needs a look." with "Open Entries" (`readLookItem`, trip-page-api.js),
  never dropped (tests/trip-intake-look.test.mjs).
- The trip's own link (`tripEvent.sourceLink`): a quiet "Open in {label}" under
  the header's dates, and the same wording on the Trips & events list (new
  tab, `rel="noopener noreferrer"`; copy in `copy/source-link-copy.js`).
- Figures: the household's whole amounts (`data-fig-view="household"`);
  each opens the trip view on Entries narrowed (a day or payer by
  `entry_id`, a category by `entry_category`), whose Spent lead is the
  figure to the cent (tests/openable-figures.test.mjs, "trip page").
- Writes: none. Nothing on the page changes data; it is read again when it
  opens.

## Ownership Notes

Entries owns:

- route filter parsing (through `entry-filter-params.js`) and the list
  filtering and totals (`entry-filtering.js`), which the Ask page's answers
  run too, so an answer and this page always agree
- row editing
- quick-entry persistence
- add-to-splits behavior
- delete behavior
- a transfer's purpose ("What is this for?", DOMAIN.md "Transfer Purpose"):
  the page DTO lists ledger rows (`adjustEntriesForList`), and
  `entry-filtering.js` reads them for the view (`readEntriesForList`) before
  filtering, totals and figures, so in a person view the transfer counts as
  the sender's spending or the receiver's payback in its category. A read
  row keeps `ledgerEntry`; the inline editor, the edit sheet and
  `beginEntryEdit` use the ledger row, so it is saved as the transfer it is.
  The "What is this for?" row (`entry-transfer-purpose-row.jsx`) saves at
  once through `POST /api/transfers/purpose`, like the row's category list,
  and a person view's row category list sets the purpose

## Audit Status

Current status: aligned with tests and runtime behavior
(`tests/ask-filter-answer.test.mjs` proves an Ask answer equals this page
for the same filter; `tests/e2e/ask-search.spec.js` the From Ask chip).

Watch area:

- keep filtered rows visible while edits are still draft-only

## Known Exceptions / Watch Areas

- draft-only row edits should remain visible until the user saves
- add-to-splits and transfer-link behavior may fan out to month and summary
  refreshes when ledger evidence changes
- a save that would move a linked split held by an active simplified
  settlement is refused whole (409 `split_settlement_locked`); the editor and
  phone sheet show the reason with `Undo simplification`, which reopens the
  settlement and invalidates Splits, and the draft is kept for a second save.
  A linked split in a closed group batch is refused the same way, naming the
  `batchId`, with `Undo settle-up` (`POST /api/splits/batches/reopen`)
- the editor reads a cleared or unreadable amount as 0. `POST
  /api/entries/update` refuses an `amountMinor` it is sent that is not
  greater than zero (400 "Amount must be greater than zero", the create
  rule) before any read or write, so the editor and phone sheet keep the
  draft and show the reason. An update that leaves `amountMinor` out
  keeps the stored amount (`tests/entry-update-amount.test.mjs`,
  `tests/e2e/entries-zero-amount.spec.js`)
- When the route-level page load fails, the shell shows the page error panel.
  When only the Entries owner (`entries-data-owner.js`) learns that the
  month failed, the panel shows the same `ErrorPanel` with "Try loading
  again" in place of its figures and rows. This happens when a cross-tab
  save during a month switch cancels the shell's load. The previous month's
  rows are never shown, and the month is never called empty. A failed
  reload over this month's own rows shows the refresh notice instead.
- A deep-linked editor that bounced back open after Save was proven on
  2026-09-26 (the link stayed pending while the save waited for its
  refresh). `entries-deep-link-editor.spec.js` holds that refresh to prove
  the editor stays closed, for a deep link and after Add to splits.
- The category dialog opened from a sheet, the composer or a row stops its
  submit, click and key events, so saving it never saves or opens the
  surrounding entry.
- `lead-support-detail-sheets.spec.js` proves the edit card in WebKit on an
  iPhone 13 and in Chromium: the saved fields, the certified lock, the
  in-app delete confirmation, tap targets of 44 px or more with 8 px apart,
  hidden money, and Tab order in the wide-screen editor.
- An amount that is not a number still reads as zero in the card, as in
  the grid form; the update endpoint refuses it (see the zero-amount entry
  above), so the card keeps the draft and shows the reason.

The one search (`entry_search`) is the full-width row at the top of the
page, above the totals, on a phone and a desktop (owner decision,
2026-12-18, "every screen opens on its answer"; `.entries-search-row`,
`SearchFilterInput`); the filter bar and the phone's View and scope sheet
leave it out (`hideSearch`), so there is never a second search
(`tests/e2e/open-on-answer.spec.js`). On a wide screen it sits in the title
row between the title and the scope switch; a phone puts it under the
title. While money is hidden Entries leaves out its Money insights block
(it could only say "Reveal money totals"), and the wide filter bar's
switch that starts picking rows reads "Pick several". A new entry typed by
hand leaves out Posted date (the statement's) unless the draft carries one.

A filter-summary tap opens its relevant control: a summary of the search
alone ("Searching “coffee”") focuses the page's search in the tap, so a
phone keyboard opens, and opens no sheet (`openMobileFilters` in App.jsx);
category/account/type opens its existing picker.
A summary of more than two filters opens the general filter area. The intent
is fixed until the sheet closes, so typing or clearing inside it never opens
another picker. The person chip always opens the plain View and scope sheet.

## New look (2026-12-18)

With Settings' "Try the new look" on, the "Spending by category" row and
its breakdown panel give way to the strip (`NewLookStrip`, lazy from
`new-look.jsx`). It reads the list's own expense breakdown without its
category filter, so every category stays in view while one is picked, and
a tap sets the existing `entry_category` filter (a second tap clears it).


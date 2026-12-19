# Design Notes

This file captures design-level implementation boundaries that are more
specific than the domain glossary and more tactical than the architecture
overview.

## Client Deep Module Strategy

The current canonical client deep module service is
[`src/client/monies-client-service.js`](/Users/tim/22m/ai-projects/monies_map/src/client/monies-client-service.js),
but the long-term target is not one giant helper barrel. The target is a small
set of feature-level deep modules with narrow public APIs.

Purpose:

- expose stable utility and workflow surfaces for client components
- hide leaf helper layout behind a small number of intentional import boundaries
- keep feature code from reaching into many low-level helper files directly
- let each vertical slice own its own query keys, selectors, formatters, and
  workflow helpers without leaking them app-wide

Rules:

- client components should prefer slice-level deep modules over direct imports
  from many leaf helpers
- new shared helpers should not be promoted globally by default; first ask
  whether they belong inside one slice deep module
- the target slices are `summary`, `months`, `entries`, `imports`, `splits`,
  and `settings`
- each slice deep module may expose a small surface such as:
  - query option builders
  - selectors and derived-view helpers
  - display formatting tied to that slice
  - mutation orchestration helpers
- do not put raw transport details or route wiring directly into display
  components
- do not create cross-slice helper tangles. If two slices need the same logic,
  either move it into a truly shared domain/helper module or duplicate the
  simplest form until the right abstraction is clear
- a deep module should be easy to use and hard to misuse. Its public API should
  be shorter than the internal work it hides
- the global app shell must not import a broad deep-module facade when it only
  needs a small shared formatter or normalizer. Import that leaf directly, and
  keep route-only components in their owning lazy route chunk.

How this relates to other docs:

- [`DOMAIN.md`](/Users/tim/22m/ai-projects/monies_map/DOMAIN.md) defines the
  business vocabulary
- [`docs/architecture.md`](/Users/tim/22m/ai-projects/monies_map/docs/architecture.md)
  defines system-wide structure, staged refactor order, and data flow
- this file defines practical implementation boundaries for client-side code

## Splits Visual Contract

The splits page owns a complete color contract for every new or updated
surface. Keep section backgrounds, headings, body text, muted text, primary
buttons, secondary buttons, link buttons, controls, focus states, status
states, and disabled states scoped under `.panel-splits` (or a splits-owned
component token). Every action must retain readable contrast against its
actual background on desktop and mobile. New splits UI must be placed in the
page hierarchy where the next user action is discoverable; long chronological
lists must not hide status, archive access, or navigation actions below the
fold.

Travel split records use the same splits-owned visual tokens for currency,
payment method, pending statement evidence, and FX review. Foreign amounts are
shown as entered, with any home-currency estimate or converted ledger amount
secondary and explicitly labeled.

### Splits group strip

The strip under the person switcher (`splits-group-strip.jsx`, rules in
`splits-group-strip-model.js`, styles in `splits-group-strip.css`) is in the
page flow, never floating over rows. On a phone it is two siblings in one
row: the New/All control (a solid cream chrome-surface tile, about 56 px wide,
a hairline between two 44 px+ buttons "New" with aria-label "Create group" and
"All" with "All groups") and, to its right, the tile scroller. The control is
not inside the scroller and is not sticky, so no tile ever slides under it;
the scroller fades its left edge (only once scrolled) and its right edge (only
while more tiles follow) with a CSS mask, and scroll-snaps tiles to its start.
The open group is the first tile: white, about 60% wide, terracotta outline
and tick, its balance in words and its entry count; the others are
translucent group tiles with one balance line. Order: owed to you, you owe,
Non-group expenses (its own balance, "No balance" at zero, never "Settled"),
then settled real groups, muted. Hidden money: "Balance hidden" on every tile
and a stable by-name order with no settled styling. The open group is kept per
viewer in localStorage (`monies-map:splits-last-group:<view>`, try/catch) and
used when the address has no `split_group`. All opens the All groups sheet
(same order, a folded "N settled groups" row, Create group, Done, swipe down to
close). Once the strip has scrolled out above the viewport (IntersectionObserver)
a floating bar shows the open group and opens the same sheet; it hides under
any dialog. Desktop is one row with the control first; tiles that do not fit
are dropped (never wrapped or scrolled) and the All half reads "All · N more".
Group tiles carry no money tone (the Splits orange).

### Entries split shortcut

An expense editor shows the normal **Add to splits** row with a compact
one-tap shortcut for the viewer's last real split group: beside the row on a
wide screen, on its own 44 px line under it on a phone (beside it, it cut the
row's own words to "Add to s…"), 8 px clear of the row so the two targets
never crowd. Tab reaches it right after the row, as the eye reads them
(`phone-tap-targets.spec.js`, `lead-support-detail-sheets.spec.js`). The shortcut names the group and its even
default in plain words (for example, "Add to Okaeri · Half each"; an even
split is "half each" wherever the app names it, never "50/50"). Its words
and the share hint live in `copy/split-share-copy.js`. It
uses the same atomic entry-to-split command as the full picker. The full picker
remains available for a different group or a 0%, 50% or 100% share; linked
entries show **View split** instead, so the shortcut cannot create a duplicate.
The last group is the existing per-view local preference and is only a default,
never an automatic write without the user's tap.

The editor's **Copy link** (`entry-link-copy.jsx`, words in
`copy/entry-link-copy.js`) says **Link copied** when the clipboard takes the
link. When the browser refuses, it says so in the editor ("Couldn't copy.
Select the link and copy it instead.", or "Press and hold the link…" on a
phone) and shows the link in a read-only box, selected; never a browser
alert, never silence (`tests/e2e/entry-link-copy.spec.js`).
The desktop floating bar keeps groups with open entries, labels each with its
entry count, and leaves empty or archived-only groups in All groups. If none
has open entries, it says "No open splits" and links to the selected group's
settled batches when there are any. The page's Archived batches row remains
the single entry to the dated batch list and individual batch details.

### Splits page: lead card, search, activity list

The open group is a Lead · Support · Detail lead card
(`splits-lead-card.jsx`, words in `copy/splits-lead-copy.js`, what it says
decided by `splits-lead-model.js`, styles in `splits-lead.css`): the group
bubble (its icon, the Splits terracotta), the name, "JPY · 10 entries" and the
balance as the one figure with the plain words under it ("Serene owes you",
"You owe Serene", "Settled up"; hidden: "Balance with Serene" and dots). Support
chips: the other person in their colour and "Spent since last settle-up
<amount>" (the open period: expenses no settle-up has covered; "Group spend
<amount>" while the group was never settled; DOMAIN.md, "Group Spend (open
period)"), which is the old summary strip's category breakdown toggle (it keeps the name "Toggle
split donut" and `aria-expanded`). The donut it opens carries a "Your share |
Whole group" switch (`splits-donut-mode-switch.jsx`): the Plan | Simple
segmented control (`lead-view-switch`, radio group "What the chart adds up",
44 px targets, arrow keys from the browser), right-aligned above the chart,
default Your share, remembered per device (`splits-donut-mode.js`), kept when
the group changes, absent in the everyone reading. Whole group's centre equals
the chip. The slices are not openable figures in either mode. History (the `lsd-quiet` action, named
"Activity history") and Settle up (the one `lsd-primary`; off at zero) share
the bottom row; a wide screen adds "+ Add expense" between them, in a column
at the card's right. Simplify settlement stays in the page head on a wide
screen (with "Review matches (n)") and is a Detail row on the card on a phone,
where the head is hidden and the receipt button adds expenses. On a phone
the floating chrome is the bottom dock only (the person bar and "Add
expense" in one row above Splits' group bar; 2026-12-18), so the card keeps
its whole width (`tests/e2e/splits-floating-clear.spec.js`). A group a trip
or event names (`splitGroupId`) adds a Support chip with the trip's glyph
and name that opens the trip page (`use-split-group-trip.js` reads the
household's trip list through its shared lease once Splits has painted;
accessible name "Open {trip}"), the way back from the trip's Open Splits.
A household
view has no balance, so the spend is the figure and only History shows. In the
bank-match review the card steps aside for the review's own lead. The search
box is its own field under the card, its label kept for assistive tech and its
placeholder naming the group.

The activity list stays flat (design.md, Lead · Support · Detail: lists are not
cards): each date is a quiet divider (small mono caps, a hairline, the count
and refresh at the right; it stays sticky, painting the page's own flat
colour), and that day's rows share one rounded white group with hairlines. A
day reads as one unit, the same shape as an Entries day (an unboxed label over
its rounded group): the Splits panel, the page behind it on a phone and the
sticky date label all paint `--splits-surface` (`:root`, halfway between the
two Splits colours), so no band shows behind the label. Pinned, it is the
same full-width band as an Entries day ("Entries list"; the same
`stuck-date-row.js` measuring and the same rule in
`splits-activity-list.css`): just below the environment banner, a
`::before` in `--splits-surface` at 92% with a blur (solid without blur
support) reaching both window edges, a hairline at its foot, the text,
padding and height unchanged. Its date, count and refresh mark go to full
on-strong while pinned, because at 88% they miss AA over the white rows under
the band (`tests/colour-contrast.test.mjs`). Rows keep clear of it when
focused (`scroll-margin-top`). `tests/e2e/splits-sticky-date.spec.js` and
`tests/e2e/date-row-flat.spec.js`; frames in
`docs/audits/splits-sticky-date/`.
`tests/e2e/splits-day-unit.spec.js` measures the label's geometry and type
against Entries' and that no band shows. The viewer's words and
figure sit at the row's right in their money tone as text only. An open inline
split card fills its group as the row opened up. Archived batches is a dashed
outline row.

The list shows only open records. What a settlement checkpoint covers (the
open period's rule, `partitionActivityBySettlement` in
`src/domain/split-open-period.ts`) sits in one collapsed section per
settlement at the end of the list (`splits-settled-sections.js`,
`SplitSettledSection`): a dashed outline row like Archived batches reading
"Settled up on 27 Aug · 287 entries · $28,823.06" ("Simplified on …" while the
payment is not made; the year only when it is not this year; the amount is
dots while money is hidden). The figure is not openable: it adds split
expense totals, which no Entries list totals to the cent (cash splits have no
entry), so it has no View entries. Its rows are drawn only while it is open,
and they are not in the page at all: the page sends the heading's numbers,
and opening the section reads its rows (`splits-settled-rows.js`,
`useSettledSplitRows`; one TanStack Query entry per section, read through the
shell's `fetchRequiredQuery`, and on a wide screen read ahead on hover or
focus through `startOptionalQuery`). While they load the section shows the
app spinner and "Loading..." on a row-tall line; a failed read shows
"We couldn't reach your data just now." with Try again (both existing
strings). A search also asks the server for the group's settled matches
(after a 250 ms pause in typing).
A search opens every section it found something in; an open inline card and
View included activity open theirs. The Archived batches sheet lists each
settlement above the closed batches ("Settled up" / "Simplified, not paid
yet", who paid whom for every group, this group's entry count); choosing it
closes the sheet and opens the section in place, so there is one place to
find everything settled without a second copy of the rows.

The Splits dialogs and panels use the same blocks (no behaviour change):
Settle up (`split-settlement-card.jsx`, in the phone sheet, the wide
dialog and inline in the list, sharing the split expense card's layout:
lead with the amount typed in place, the date and payment chips, then Group,
Paid by, Received by, Date, Note, Paid using, Currency, Evidence and a Linked
entry row), Create group (`split-group-card.jsx`: the name typed in the lead,
Group currency and Purchase source rows), Split activity history and Archived
batches (`splits-list-sheets.css`: a head, one rounded group of rows, Close in
the bottom bar), the simplified settlement (`splits-checkpoint-panel.jsx`: lead
with who pays whom, Detail rows for View included activity, the matched
transfers and the transfer to match, Mark settled up as the one primary) and the
bank-match review (`splits-matches.jsx`: a lead, then a white card per candidate
with the two records as rows and the confidence as a chip). The old Edit linked
entry dialog (`splits-linked-entry-dialog.jsx`) is never rendered and was left
as it is.

Split activity history is an action-oriented recovery surface opened from the
group card. It uses the splits color contract, stays compact and
newest-first, labels archived actions clearly, and places Restore beside a
recoverable record without exposing destructive controls in the history list.

Simplified settlement uses two distinct user facts: `Mark settled up` records the
people's confirmation and collapses the checkpoint into a follow-up queue;
`Match bank transfer` records the independent ledger evidence. The queue is
collapsed by default, retains the included-record manifest, supports `Undo
paid`, and shows paid follow-ups across currencies so changing split groups
cannot hide one. The user can expand one item to match a transfer from the
currently selected ledger month. It must never style a paid confirmation as a
bank match.

Financial insight (user-facing: Money insights; the check-in in code) is deliberately compact by default.
It shows one ranked signal: its kind chip, the bold fact, one think line and
at most one action that reuses a navigation the page already has, then a
Just for fun line (never beside a bigger question) and the Long view line.
`See all insights` reveals up to three more signals and at most one quote
(never beside a bigger question); on Splits also the bank-match review link,
which its Quick fix owns. Expanding is local presentation state; it loads the
quote library chunk on demand. The headline is always the computed fact
(bold) and its think line as written: Money insights use no AI rewording and
send no wording request.
Summary's signals and copy pools are a chunk of their own
(`money-insights-loader.js`, started by the Summary route loader): until
it arrives `checkIn` is null and the component renders its frame (the
label and one empty line, `data-checkin-mode="loading"`, `aria-busy`), with
no words of its own. The
component (`financial-insight.jsx`) composes the check-in with
`composeCheckIn` from the page's signals, the page and period (what rotates
follows the period: `money-signals/rotation.ts`), the page's trivia schedule
and calm lines, and the visit memory as it was when
the page mounted (`checkin-visit-memory.js`, localStorage only), so
recording the visit never changes what is on screen; the visit's clock is
fixed at mount (`useCheckInClock`). Its styles live in `money-checkin.css`,
which ships with the routes, not the first-screen stylesheet. On a phone
the insights reserve the right-hand column the floating money-privacy
button covers (`tests/e2e/money-insights-phone.spec.js`).

Money insights fold (`tests/e2e/money-insights-fold.spec.js`). Folded, a
block is its eyebrow over a teaser card that is one button, the full width
of the block (`aria-expanded`, `aria-controls`, at most about 96px). Row 1: the
top insight's own kind chip, then "+N more" (when more wait behind it) and the
chevron. Row 2: its bold headline, one line. Row 3: the start of its think line
in muted ink, one line. Both lines end in an ellipsis when cut. On a phone the
card keeps its whole width (no floating eye since 2026-12-18). The card takes the pastel surface of the headline's
kind (butter To do, lavender Something to think about, sky Worth knowing, mint
Going well, neutral otherwise; ink text), and two thin offset edges under it
(`data-more`) read as a deck when more than one insight exists. On Splits the
card is a light wash on the orange with no pastel fill. With money hidden the
card says only "N insights · tap to see": no headline, chip, pill or amounts
(hidden mode never shows a headline today). Open, the same button is a plain
row at the top (eyebrow and chevron) that folds the block again. Phone (760px
and below) starts folded, desktop starts open; the choice is kept per layout
in localStorage (`monies-map:money-insights-phone`, `...-desktop`), every read
and write guarded so the block renders without storage. The fold costs
first-screen bytes (Summary ships it), so `initial-bundle-budget.json` stays
as is and the code is kept small (`composeCheckInHeadline` moved to
`check-in-headline.js` for that); its CSS is in `money-checkin.css` and
`splits-panel.css`.

Insight questions: "Ask about this" (docs/flows/ask-flow.md "Insight
questions"). There is no visible link. Each line is itself one real button
(`InsightLine`, `data-fig="insight"`): its text stays as written, with a
faint dotted underline in the accent that firms on hover, focus and while
its menu is open, at least 44px tall on a phone by padding (an equal
negative margin keeps the layout), and its text stays selectable. A click
(never a press) opens the shared figure menu (`figure-menu.js`, no new
popover) with one item, "Ask about this"; Escape or a tap outside closes it
and the line takes the focus back. Only a line with a signal behind it is a
button (not the calm, quiet or Sorted line; the Fun fact and the Big
picture have no figures of their own, the Big picture with its three basis
lines), and none is while money is hidden. The folded teaser is only the
fold's tap. Choosing the item sends a window
event (`insight-ask-event.js`, `monies:ask-insight`) with the line, its
think line and the signal's `basis`; the shell (`use-insight-ask-launcher.js`)
opens the Ask page on a phone (the insight rides in history state) or the
Ask panel on a wider screen, so no Ask code is in the first screen.

The Splits workspace uses a dark surface but paid-settlement follow-ups use a
light proof card. Controls on that card must use an explicit light-card theme:
readable dark secondary actions, a distinct caution treatment for `Undo paid`,
and a high-contrast primary treatment for the later bank-transfer match.

## Ask Page

The Ask page (`/ask`, `src/client/ask-panel.jsx`, lazy) is one full page,
never a sheet: the tab bar stays visible and there is no close button. Flow
and data contract: [`docs/flows/ask-flow.md`](docs/flows/ask-flow.md).

Hands-off parts (owner decision 2026-10-14; `docs/flows/ask-flow.md`
"Hands-off"): under a saved entry's card, at most one quiet line in the
neutral card tone (`.ask-habit-row`): the habits' suggestion, or what Ask
did by itself with an Undo. While the card owns the chips, the suggestion's
"Do this" is the filled first chip and "Not this time" the second (Ask
audit A12), and the row is the sentence alone; its tick and cross (44 px
targets) show only when something newer owns the chips. At the top of the
thread, with the reminders, a folded "Done for you" list (`.ask-done`) of
the last 30 days (never the last line above the chips, A24). Settings has "What Ask remembers" as a normal list-row section (the
switch, one row per habit with change and forget, Forget everything); its
code stays in the lazy Settings route and the habits' client code in the Ask
chunk (`use-ask-habits.js`, `ask-habits-ui.jsx`, `ask-habits-api.js`; copy in
`copy/ask-habits-copy.js`). Nothing here is a notification.

Layout, top to bottom:

- Header: "Ask" (chat mode) or "New entry" / "New income" / "New transfer" /
  "Saved" (add mode) with a context line: person · scope · month in chat,
  person · month beside the title in add mode. In chat mode, once there is
  something to start over from, a quiet "New chat" text button (accent
  text with a pen glyph, 44 px tall) sits at the header's right. On a
  phone, after the Entries + or the Splits receipt button opened the card,
  a "‹ Entries" / "‹ Splits" back link (accent text, bold, a 44 px target
  in a short row) sits at the top left above the title, the standard Back
  place, far from Save. Its way back is "Ask origin" below.
- Conversation (`role="log"`, polite live region), which scrolls: first,
  only while Claude credits are low, used up or capped, the Claude credit
  notice (see "Claude credit notice"), in every mode; then in chat
  mode a "since you last looked" card (`ask-brief-card.jsx`: the
  Summary check-in's headline and kind chip, its action when it is
  Imports or a category, and the month's spend against its plan with a sky
  plan and a bar that turns rose only over plan), then the person's messages
  (right, accent tint), receipt thumbnails, the page's notes (muted, left),
  answer cards, and the entry card. The card sits under the message that
  filled it and above what happened to it since. Coming back to a kept
  conversation opens it near the bottom, as it was, with no arrival motion
  for what was already there.
- Bottom stack above the tab bar: one horizontally scrolling row of chips
  (buttons; the main way on first and filled; a back chip in accent text),
  then the composer (below). When a card is open and nothing is typed the
  send arrow becomes Save, disabled until the card is valid.

### Composer

One rounded white field (`.ask-field`, 22 px radius, a 1 px inset outline)
holds `[ + ] message [ mic ]`; Send (the accent arrow) or Save sits outside
it and is the composer's only filled button. The + and the mic are plain
20 px glyphs in muted ink with no border or fill, each in a 44 × 44 px hit
area. The field is 44 px tall, grows with the message to three lines, then
scrolls (`field-sizing: content`, `max-height: 3lh` plus padding); the
glyphs stay on its bottom line. The field shows the accent focus ring when
the message box has keyboard focus.

Placeholders, each fitting one line at 375 px (`tests/e2e/ask-composer.spec.js`):
"Ask, or paste a receipt" (chat), "Type or say it…" (a new card),
"Anything to change?" (a filled card), "Ask, or add another" (saved),
"Listening…" while the mic listens.

- The + opens a small in-app popover above it (Radix Popover, as the "More
  pages" menu uses): Take a photo (the camera picker), Choose a photo (the
  photo picker) and Paste (the paste reader), each a 44 px row with an
  accent icon. It opens focused on itself, not on an option, so a tap marks
  nothing as chosen; Tab reaches the options and Escape returns to the +.
  The Scan receipt and Paste chips stay in the chip row as the one-tap
  suggestions.
- The mic (`ask-voice.js`, flow in `docs/flows/ask-flow.md` "Voice input")
  is always in the same place (not swapped in on focus, so it can be held
  without first opening the phone's keyboard). Hold to talk, or tap to
  start and tap to stop; the words fill the message box, which is read-only
  while listening, and the person sends. Listening turns the glyph accent
  with a subtle accent ring around it (a 10% accent disc with a 2 px ring),
  which pulses only under `prefers-reduced-motion: no-preference`. The
  label switches between "Start voice input" and "Stop voice input", and a
  polite live region announces the change. The mic captures the pointer, so
  a hold ends on release even when Save turns into the narrower Send arrow
  and the field widens. It is hidden when the browser has neither speech
  recognition nor the recorded fallback; failures are calm notes in the
  conversation.

On a phone the page is `position: fixed` above the tab bar (`ask-route.css`)
with its own scrolling conversation; the shell's header bar is underneath
it. On a wide screen `/ask` renders in the main area like any panel, with
the bottom stack sticky; its tab is hidden there (`phoneOnly`), because the
Ask field and the panel it opens are the wide-screen way in ("Desktop Ask"
below).

### Entry card

`ask-entry-card.jsx` renders the card on the shared blocks ("Lead ·
Support · Detail" below); `ask-card-model.js` is its pure state machine
(`draft` → `saving` → `saved`, back to `draft` on failure or Undo).

- Hero card: a 56 px category bubble (the category's palette colour at 20%
  over white, glyph at 70% with the ink, the app's category icon; a neutral
  bubble with the transfer arrows for a transfer), what it was (an inline
  field that wraps; for a transfer the From → To wallets), the category name
  in the category ink, and the amount, the largest text: rose with a minus
  for an expense, mint with a plus for income, plain ink for a transfer
  (`entryAmountTone` through `moneyToneClass`; `money-out` is rose text).
  An empty amount is muted with an accent underline. Meta chips: date,
  wallet (not for a transfer) and the person in their colour
  (`getPersonColourVars`).
- Tag above the hero: butter "Filled in from your message" or "Read from
  your receipt"; mint "Saved" once saved.
- Coax line under a dashed rule while the card is empty.
- Quiet detail rows: Date, Category, Wallet, Type (transfer: From, To, Date,
  Type), then "More details" folding Posted date, Owner (a split share when
  Shared) and Note. Each row opens the app's own picker: the mobile picker
  sheet (`ResponsiveSelect`) on a phone, a native select or date field over
  the row on a wide screen. A field a sentence or receipt filled carries a
  butter dot until it is edited by hand.
- Splits switch (expense, two people): "Share with <partner> on Splits"
  (`role="switch"`) with the group name; a Split group row appears when more
  than one group can take it.
- A saved card keeps the hero only, plus "Also on Splits: <group>".

Hidden money masks the typed amount (`-webkit-text-security`), shows the
saved amount as `••••` and drops every tone. Arrival motion and the switch
slide run only under `prefers-reduced-motion: no-preference`.

### Answer card

`ask-answer-card.jsx`, built on the shared `LeadCard` and `MetaChip`
("Lead · Support · Detail"), laid out like the entry card beside it:

- Head: the 56 px bubble (the category's palette colour at 20% with its
  icon for one category; a neutral bubble with a card or search glyph for a
  wallet, searched words or a type) and the subject in bold ("Public
  Transport", "Citi Rewards", “grab”, "Income", "All entries").
- Under the subject, in muted text: "Spent · 6 entries", plus "Serene's
  share $30.00" when the view's share differs from the whole amount.
- Lead: the total on the right, the lead amount size. Spending stays plain
  ink (spending is not bad for being spending; there is no plan here),
  income is mint, transfers ink; hidden money masks it and drops the tone.
- Support: the filters as `MetaChip`s (month, person and scope, category,
  wallet, type, amount, search).

While it adds up it says "Adding it up…"; a month with no entries says so.
"Open in Entries" is the first chip of the row (filled) while the answer is
the newest thing in the conversation.

### Money answer

`ask-money-answer-card.jsx`, the same `LeadCard` for an answer to a money
question (docs/flows/ask-flow.md "Money questions"):

- Head: a neutral bubble with the intent's glyph (a pie for spending, a
  target for the plan, scales for a comparison, a receipt for the biggest
  expenses, people for Splits, a banknote for income), the title ("August
  spending", "August against plan", "July and June", "Biggest in August",
  "Splits with Serene", "August income") and, muted under it, what the
  figure counts ("Spent · 51 expenses", "Came in · 2 entries", "Balance").
- Lead: the figure on the right. Spending is rose only over plan, income
  mint, a Splits balance mint when owed to you and rose when you owe;
  the actual-vs-plan bar with "of $7,263.09 plan" in sky when there is a
  plan.
- Support: the plan, the other month, the largest shares ("Home 54%") or
  the Splits groups, as `MetaChip`s with masked amounts when money is
  hidden (labels never say over, under or who owes).
- Tag: words the optional AI phrased carry the entry card's butter tag
  ("Worded by AI", with the sparkle) above the head line; the computed
  wording has none, and hidden money hides it with the words.
- Detail: the answer in one to three sentences, then quiet rows (label and
  a short detail on the left; the amount on the right in its tone, with the
  plan or the other month small under it). Hidden money replaces the words
  and rows with "The amounts are hidden." and, beside it, a quiet accent
  "Show money totals" button with the eye (`ask-hidden-totals.jsx`): the
  app's own show/hide money control, since the Ask page has no header eye
  (Ask audit A14). "Since you last looked" keeps "Reveal money totals to
  read these insights." with the same button.

The plan answer is Plan vs actual (round-2 mockups `chat-intent-*`):
its lead reads the Month lead's "Spent" and "of $X plan" (the spend job:
the shared `splitMoneyUse`, `src/domain/money-jobs.ts`), and under its lead
bar it draws the Month and Summary lead's `SavingsBar` (ui/savings-bar.jsx)
from the answer's `outcome` (income received, Actual spend, Planned spend,
Savings target, money moved to Investments and Savings, the Investments
plan rows) through the same split, so the card and Month show one
picture. A quarter's answer ("did we stick to the plan in Q3?") is titled
"July to September against plan" and lists each month against its plan
before the plan rows.

The money jobs' answers (the lead's "Ask about this" on invested, kept and
"came out of savings", or the same questions typed) use the same card and
the same `SavingsBar` under the lead: "May investing" (a trending-up
glyph; lead "Invested" against the invest plan, more being fine; the
Investments entries as plain-ink rows), "May savings" (a piggy bank; lead
"Saved", the lead's kept, against the savings target, its plan bar empty
when below zero; chips Income, Spent, Invested) and "May spending and
income" (a wallet; lead "Spent", chips Income and Invested, rows "Came
out of savings" or "Kept" and the spending categories). A Summary range
is titled "October 2025 to September …". Their titles, labels and chips
never say which side of a plan or of income the money fell.

The check before an answer is the same card with the butter "Check this
first" tag over the head ("Serene → Ethan" or the two accounts, the bank
description muted, the amount in plain ink) and one plain paragraph; its
chips are Mark as settlement or Link as transfer (filled) and It's real
spending. Once answered it stays in the thread, faded.

### Insight answer

`ask-insight-answer-card.jsx`, the same `LeadCard` for an insight question
("Explain: <the line>", from a Money insights line's "Ask about this"):

- Tag row: the line's own kind chip (`CheckInChip`: To do, Something to
  think about, Worth knowing, Going well) and, when the optional AI added
  words, the butter "Worded by AI" tag.
- Head: a neutral bubble with a lightbulb, the label of the figure the line
  is about and that figure on the right in plain ink (the basis line
  holding the signal's primary amount). A line about a count has no figure:
  the line itself is the head.
- Detail: the line as the page showed it, bold and wrapping (so a long line
  never squeezes the head), the line's think line in muted ink, the AI's words (only when
  they passed the check), "What it's based on" with the signal's basis
  lines as quiet rows (label left, amount or value right, plain ink), and,
  when entries are behind it, "The entries": at most five rows, largest
  first, from the Entries page DTO through the Entries page's own filter
  (expense rows rose text, income mint, transfers plain), then "N more in
  Entries".
- Chips: Open in Entries first and filled when entries are behind it,
  then the kind's follow-ups (Compare with the statement, Open Month, Open
  Splits, or a money question Ask already answers), then the usual chips.
- Hidden money: the title reads "A money insight", the question "Explain
  this money insight", amounts are masked and the Detail gives way to
  "The amounts are hidden." with Show money totals.

### Plan draft

`ask-plan-draft-card.jsx` (round-2 mockups `chat-plan*`; docs/flows/
ask-flow.md "Planning by chat"): a draft of a change to a month's plan, on
the shared blocks, with its own actions under it rather than in the chip
row (the composer stays free for the next request):

- Tag: butter "Draft" (mint "Saved" once saved); "Read by AI" with the
  sparkle beside it when the optional AI read the request.
- Lead: the category's bubble and "Groceries plan" with the month in the
  category colour, the new amount in sky and "was $650.00" (or "New
  line") under it; a move is a neutral arrows bubble, "Move $50.00" and
  "Shopping to Groceries"; a copy a neutral copy bubble, "November 2026
  plan", "Like September 2026" and the planned spend.
- Support: the view's person chip (or Household) and the month; a move
  that keeps planned spend says so in a sky chip.
- Detail: read-only rows, each changed line "$650.00 → $700.00" (the old
  figure muted, the new one sky; six rows, then "N more lines" folding the
  rest), then Planned income, Planned spend and Remaining budget the same
  way, Remaining rose below zero. The plan-balance warning, when there is
  one, is a rose attention line under the rows.
- Actions: `BottomActions` with Discard (quiet) and Save plan (primary).
  Saved, the rows become See it on Month and Undo this change.
- Hidden money: dots for every amount, no "was" figure, no warning, no
  tones.

Its logic lives in plain modules: `plan-draft-reader.ts` (rules, shared
with the route), `plan-draft.ts` (resolution, server), `ask-api.js`
(`requestPlanDraft`, `applyPlanChanges`, `readPlanDraftResponse`),
`ask-chips.js` (`buildPlanQuestionChips` for its questions) and
`copy/ask-plan-copy.js` (its words, kept out of `ask-copy.js`, which
Entries and Splits also load). The draft lives in the Ask conversation
store as a `plan-draft` thread item.

### Bottom chips

The row and the composer's primary button belong to the newest thing in
the conversation (`findActiveItem`): an open follow-up or view change, an
answer below the card, or the card while nothing has been said since it.
`buildChipRow` then picks the row; the card's chips (`buildAskChips`) show
only while the card is active. An unsaved card further up is never lost:
the row offers "Back to the unsaved entry", which moves the card below
what was said since, so its chips and Save come back. Save shows only
while the card is active.

`buildAskChips` derives the card's row from the mode and the card:

- chat, no card: Scan receipt, Add entry, Split a cost (a Splits
  expense, named by what it does, 2026-12-18; Paste is in the + menu); with
  no conversation yet, three example questions sit under the greeting
  (`askCopy.examples`: "Where did my money go this month?", "Am I on
  track?", "Who owes who?"), fixed and answered by the rules with AI off, a
  tap sends one;
- add mode: `‹ Entries` / `‹ Splits` / `‹ Ask` first (with the header's
  back link, the phone's Ask page after the + or the receipt button, only
  while the card is untouched: `headerBack`); then a pending
  question's answers (the readers send structured questions; the client
  words them and shows the question as a line above the row), or Scan
  receipt, Paste, Transfer, Income on an empty expense; Split with
  <partner> (or Not shared), Add a note, Different card once it has content;
  Swap direction and Add a note for a transfer; Add a note and Different
  wallet for income; Edit in form last;
- saved: Back to Entries (or Splits, filled), Open this entry, Open on
  Splits when shared, Undo; the Apple Pay Shortcut's saved card offers Open
  this entry (filled), category chips and Choose category when it landed in
  Other, and Splits;
- after an answer (`buildFilterChips`): Open in Entries (filled), then
  "Back to the unsaved entry" when an unsaved card is further up, else the
  chat chips; a follow-up question: only its options (one per wallet,
  category, month or person, then "All of them"), with the question as the
  line above the row; a view change: "Switch to Serene · Shared" (filled),
  then the same as after an answer, under "Change the view?";
- after a money answer (`buildMoneyChips`): its links (Open in Entries,
  Open Month or Open Splits, the first filled), then the same as after an
  answer; an open check before an answer: only Mark as settlement (or Link
  as transfer, filled) and It's real spending;
- while a plan draft asks something (`buildPlanQuestionChips`): only its
  options (months as "November 2026", lines by name, with whose when two
  share a name, or the people and Shared), with the question above the
  row. A plan draft itself leaves the usual chips.

### Ask origin

Where Ask's back link goes on a phone (`ask-origin.js`, pure, unit tested;
`use-ask-origin.js`, the Entries and Splits hooks; both ship with those
routes, never the first screen). The shell's + and receipt handlers
(`openAskFromPage` in App.jsx, a few lines inline to stay out of the
module) build the origin (an id, the way in, the page's path with its
query, the window's scroll), fire `monies:ask-origin` so the page can add
an open sheet with its draft (`useAskOriginSheet`: Entries adds its edit
sheet's edited entry, or its add sheet's draft), replace the page's own
history entry with the origin as `state.askReturn`, then push `/ask` with
it as `state.askOrigin`. The Ask page keeps it in sessionStorage
(`monies.askOrigin.v1`, one per way in, versioned) and plans its way back
with `planAskBack`: history.back while its history entry has the origin
(so the link and the phone's back gesture are one way), else the kept
place (opened with `state.askReturn`), else the plain page for the view
and month. The page puts the place back once (`useAskReturn`): the sheet,
then the scroll, set each frame until it holds (rows render over a few
frames), never after the person scrolls; and it keeps its URL and scroll
as the kept place whenever it is left another way, for a card the Ask tab
reopens. Paths are checked against the way in's page, so a kept origin
never leads outside the app.

### Check origin

"Check my books" is the second source of a way back (the first is "Ask
origin"; `return-to-check.js`, pure and unit tested, in the first screen
because the shell reads it; the words stay in the lazy route). A problem whose
fix is another page (Entries, Splits, Imports, Month, Settings) writes a
marker to sessionStorage (`monies.returnToCheck.v1`: an id, the destination's
path, Check's own address with its view, the window's scroll, the problem
count, the groups opened with "Show more", the history index) and then
navigates. It is sessionStorage and not only the history entry's state because
the shell and the pages rewrite their own address while they open an entry or a
split, which drops a history entry's state. The shell shows "‹ Check my books"
(`messages.returnToCheck`, accent text, a 44 px target in a short row above the
page, the standard Back place) only while the marker is for the page on screen
(`useReturnToCheck`, `renderedTabId`), so people who did not come from Check never see it. The
hop ends when the person goes to any other page (the marker is forgotten) or
arrives at Check, which reads it once and forgets it: the link goes back one
history step when the page is the very next entry (the same way as the phone's
back gesture), else opens Check's own address; Check, on opening, reads the
list again (one request), puts the scroll back once the rows are there (never
after the person scrolls) and says "Fixed. N things left." or "Nothing
changed." in the place of its "Checking ..." line for a few seconds. While an
entry's own sheet is open on Entries it covers the page (and the link): closing
it, or the back gesture, leaves the way back. Fixes that have a dialog the app
already owns open it over Check instead (`Link these two`, the Transfer
details dialog through `EntryTransferTools`, the settled-correction dialog),
with no marker.

### Ask conversation store

`ask-conversation-store.js` owns the conversation, like the other `*-owner`
modules own their data: a module-level store (`subscribe`, `getSnapshot`,
`read`, `begin`, `update`, `leave`, `clear`) made once per browser tab
(`getAskConversationStore`), outliving the page. The page binds it with
`useSyncExternalStore` (`useAskConversation` in `ask-panel.jsx`) and writes
only through it, so an async reader result or save lands even after the
page has gone; App keeps no copy. One conversation per way in (the intent
key), at most three, the oldest finished one going first; `begin` restores
the kept one or makes a new one (a saved add-mode card is finished, so the
next + starts fresh); `leave` drops photo thumbnails and status lines and
keeps the scroll offset; `clear` is New chat.

It ships with the Ask route. The shell reads only
`ask-conversation-presence.js` (in the entry chunk, a few hundred bytes):
whether a conversation is in progress and which add-mode way in to reopen,
published by the store on every change and kept in sessionStorage so a
reload shows the Ask tab's dot without loading Ask. The dot is a 7 px
accent disc at the tab label's top right (`.tab-dot`); the link's label
reads "Ask, conversation in progress".

Mirror: sessionStorage `monies.askConversation.v1` (versioned, at most
60,000 characters with the oldest messages dropped first, unreadable data
dropped and cleared; text, the card's fields and filters only, never a
blob: or data: value, photo, audio or status line). Never localStorage or
the server. The card keeps its `clientId` there, so a card that was saving
when the tab reloaded (it comes back as a draft) sends the same
`externalReference` when saved again and resolves to the entry already
made (`createEntryRecord` returns it, `created: false`, with its linked
split). New chat keeps an unsaved card as the new conversation's
`asideCard` (stored too), offered back by the filled "Bring it back" chip
while no other card is on screen (Ask audit A10). With the new look a chat
also carries its `threadId`: the Ask thread (`ask-threads.js`, kept on the
device in localStorage, DOMAIN.md "Ask Thread") that
`useAskThreadRecorder` writes it to; the conversation itself stays in
sessionStorage.

### Ask conversation scroll

`ask-thread-scroll.js` places the conversation when something new arrives
(Ask audit A1). The person's own message goes to the top as before; a
money answer's question too. Other news goes to the bottom so the newest
line sits on the chip row, unless that would cut the top of the item to
read: the card a reply just made or changed (its name and amount), else
the first new element with content (not a "Reply from …" line or a status
line). Then that item's top goes 8 px under the header instead
(`threadScrollTarget`: the end, or the focus top less the gap, whichever
is higher up), so the amount is in view while Save is in reach. The box
scrolls on a phone and in the dock; on a wide page the window does, with
the same rule.

Reading back: once the person scrolls the conversation up themselves (a
touch, the wheel or a scroll key) to more than 160 px from its end, a reply
that arrives leaves it where it is (`watchReadingBack`). Their own next
message, or scrolling back near the end, clears it. The app's own scrolls
never count as reading back.

### Ask with no connection

A turn that never reached the server (`requestAskTurn` `network: true`)
takes back its bubble, puts the words back in the message box and shows
"No connection. Your message is kept." with a filled Try again chip. A
card's Save with no connection keeps a plain expense in the quick pad's
"Waiting to send" list (`cash-queue.js` items may name
`ENTRY_CREATE_ENDPOINT`; `ask-waiting.js` builds the exact create body,
keyed by its `ask:<id>` reference), shown at the end of the conversation
by `ask-waiting-list.jsx` in the pad's own words with Remove and Send now
(`.cash-pad-waiting`, butter). App.jsx's existing flush sends it when the
connection returns. Splits, transfers and income never wait; their card
stays with one line saying so. See docs/flows/ask-flow.md "No connection".

## Cash Pad

The fastest way to log a payment just made, in cash or by card: amount now,
words later (DOMAIN.md "Cash Entry", "Quick Entry";
`docs/flows/cash-entry-flow.md`). No new floating control: the Entries +
opens Ask's new entry card as before (on a phone with the pad already
open, below), and the first chip of an empty card is **Just paid** (`ask-chips.js`, `actions.cash`; called **Cash** until the
pad took cards too, when "Cash" no longer said what it does). Its sheet is
titled **Just paid**. It opens `cash-pad-sheet.jsx`, a lazy chunk of
its own with `cash-pad.css` (2026-12-19): Ask loads it with a dynamic
import that starts with Ask's own chunk, and the new look's + loads only
it (below). Its copy's Close is en-SG's own word, which also keeps the
first screen's shared code in one file (without it Rolldown split
`copy/en-SG.js` into a tenth first-screen file; `npm run check:bundle`).

The new look's add screen (owner-approved mock "add · i paid",
2026-12-19; `useNewLook()` in the pad, rules in `new-look-undo.css` under
`.cash-pad.is-type-first`): on a phone the Entries + opens the pad
straight over Entries (App's `NewLookPadHost`, a small store so opening it
re-renders only the host, and the chunk loaded before it renders, not
through Suspense, whose reveal React holds back up to 300 ms; the load
starts on the +'s pointer down). Ask's code is not loaded. **Type it
instead** opens Ask's new entry with `newEntryPadShown` already set, so
the pad does not open again there. The pad starts on the wallet this
person last paid from (owner decision, 2026-12-19): a save remembers the
wallet it used on this device, per person (`monies.cashWallet.v1`, as a
wallet picked in the change panel already was), and the pad shows it on
the quiet line, one tap from the wallet choices. Only the person's own or
a joint active wallet is ever taken (a remembered id that is anyone
else's falls back to the Payment ways wallet or "Choose a wallet"); with
no history it stays "Choose a wallet". Close is at the thumb on a phone
(owner decision, 2026-12-19): a plain "close" word left of save in the
bottom bar; the head's close is hidden there (a wide screen keeps it),
and **Type it instead** stays in the head. The screen: the quiet line top
right (never rose when no wallet is chosen); the
amount at `--nl-amount-big`, heavy, with an accent caret; **where** as a
label over an underline (the shop box; Enter saves) with the recent shops
under it as teal words (`recentShopWords`: the shops of the pad's own Again
chips, so no request of its own; a word sets the shop and its last
category, never the amount); **category** and **who** as hairline rows
with › (who opens the change panel); the keys flat under a hairline; and
one accent **save $84.20** naming the amount (`padSaveLabel`; the plain
"save" with nothing typed or money hidden). The Again chips are not shown
there (the shop words take their place). On a short phone (height up to
700) the keys are 42 px and save 48 px; with the phone keyboard up the
keys and the quiet line step aside. Measured (built app, CPU 4x, 390x844,
5 runs, median, tap to the first key drawn): + to the pad 326 ms → 185 ms
on the first open, 279 ms → 116 ms on a later visit, 15 → 6 requests
(`tests/e2e/new-look-undo.spec.js` keeps a loose ceiling).

Amount first (17 Nov 2026; `new-entry-pad.js`, each part a switch in
`quick-pad-config.ts` `NEW_ENTRY_PAD`, a test override
`window.__MONIES_MAP_NEW_ENTRY_PAD__` outside production):

- `openPadOnNewEntry`, phone: Ask knows the plain + by the place it kept
  (`askOrigin` with `from: "entries"` on the history entry; only the
  phone's Entries + hands one from Entries), opens the pad from its first
  paint, then marks the entry (`newEntryPadShown`) so a reload or a way
  back shows the entry. A link to `/ask?mode=add`, Ask's Add entry, the
  Splits receipt button, a receipt, an Apple Pay entry and a desktop never
  open it. App.jsx and the first screen are unchanged; the + already loads
  Ask's chunk.
- The pad from a new entry has one quiet way out beside Close, **Type it
  instead** (accent text link, 44 px): it closes the pad and focuses the
  message box in the same tap (`flushSync`, and the dialog does not hand
  focus back), so a phone's keyboard comes up; the receipt and paste chips
  are there too. Not after Save, not on the words list.
- `amountOpensPad`, phone: on an empty new expense (no words, no amount,
  not filled from a message, receipt or saved entry; not the Splits
  receipt button's expense) the card's $0.00 is a button
  ("Amount, opens Just paid") drawn as the empty field, opening the pad.
  With content, on income or a transfer, or on a desktop it is the field.
- `justPaidFirst`: on an empty new entry **Just paid** is the first chip,
  filled (`is-primary`, the accent), ahead of "‹ Entries".
- `emptyEntryLow`, phone: the empty new entry's card sits just above the
  chips (`is-entry-low`, an auto top margin inside the scrolling thread,
  so an open keyboard only shortens the space above) and its detail rows
  are left out; with content, once anything on it changes (a date chip), or
  when a chip opens its row's picker, it is back at the top with its rows.

- Phone: a sheet over the whole screen (above the floating bars at 80/81,
  below the category list at 90/91 it can open). From the top: the title
  and close; one quiet line, everything already decided ("Tim's cash · IDR
  · Today · Tim", or the card's name when paid by card), a 44 px button that
  opens the change panel (Paid with: Cash then the person's cards; Cash
  from (only for cash); currency; day; who paid, as chips); the amount,
  large, with the currency's sign; a chosen tap's or Again chip's line under
  it; (2026-12-18) the shop box ("Shop or what it was (optional)", an Again
  chip's name as its placeholder) with a **Category** chip beside it that
  opens the one category list, both optional, hidden while a tap is chosen
  (the tap knows its shop), so a payment saves with a name search finds;
  "Apple Pay missed the amount" with one chip per waiting tap ("Periplus
  Bali, 14:02", no figure); the Again chips (hidden while a tap is chosen);
  then, anchored at the bottom under the
  thumb, a 3x4 pad (keys at least 56 px, 60 px on a normal phone) and a
  60 px Save across the width. A zero-decimal currency's pad has "000"
  where the decimal key is.
- Wide screen: the same sheet as a centred 420 px dialog; the keyboard's
  digits, Backspace, "." and Enter work.
- The tap offer: a card payment while a tap on that card waits shows a
  butter panel above the pad, "Is this the Periplus Bali payment from 14:02?
  Apple Pay didn't send its amount.", with **Yes, that one** (accent tint)
  and **No, a new payment**; the pad and Save stay where they are.
- After Save: the pad gives way to the saved line on a mint wash
  ("Saved: Cash, Rp 35,000"; the name only while money is hidden), the
  chips (up to 3 categories in the guess order, More categories for the
  one shared category list, Shared), one words box ("What was it?", the
  placeholder "Like: dinner, split with Joyce", Add) that replaced Add a
  note, and Undo, Done and Add another (filled) at the bottom. A chip that
  saved turns mint with a tick and stays in place. The words box's answer is
  Ask's own change card (`AskChangeCard`, `quick-pad-words.jsx`) in place,
  with Save and Not now; a question back shows its chips; a saved change
  updates the saved line.
- Need a few words: Ask's reminder opens the same sheet on a list (no quiet
  line, no pad): an eyebrow "2 payments need a few words", one row per
  payment ("Rp 85,000 · 14:02 · UOB One", the time and card only while money
  is hidden) with "Add words" in accent; a row opens its words box; a saved
  one shows "Has its words" in mint. At the bottom Done and Type a payment.
- The details panel takes the keys' place (18 Nov 2026, `.is-details`):
  while it is open (Save's wallet question, or a tap on the quiet line) the
  number keys, the Again chips and the waiting taps step aside; the panel
  is as tall as its choices and scrolls inside itself only when the screen
  is shorter, with Done sticky at its foot; the amount stays one compact
  line ("$80") just above Save, sticky, never under anything. Save's wallet
  question ("Which wallet did the cash come from?", rose) sits inside the
  panel right above the wallets, then the hint, then Paid with. A wallet
  picked for that question saves the payment (Undo follows); a panel
  opened from the line never saves on a pick (`nextCashDetails`). The
  middle area scrolls from its top (a first child's auto margin, not
  `align-content: end`, whose top could not be scrolled to), and a long
  amount steps its figure down (`is-long`, `is-longer`) to stay on one
  line. The sheet keeps clear of the safe-area insets.
  `tests/e2e/cash-pad-fit.spec.js` checks every state by geometry on
  three phone sizes and each 110 px shorter.
- Waiting to send: a butter panel above the pad lists payments kept on the
  device, each with Remove, and Send now. Messages and errors are one line
  above it (errors on rose).
- Colours only from the tokens: `--page`, `--card`, `--chip`, the accent for
  Save, mint for done, butter for waiting, rose for an error; the scrim is
  the only raw colour.
- Data: the defaults come from `GET /api/cash-entries/defaults` each time the
  pad opens (and after a send); the last ones read are kept per person on
  the device (no amounts) so the pad opens with no signal. Saves and
  follow-ups go through their commands and then `onEntryMutation`, so the
  pages refresh through their owners; the pad keeps no copy of server data
  beyond what it shows.

## From Ask Chip

`entries-ask-chip.jsx`, on Entries while `from_ask=1` and a list filter are
in the URL: one white pill like the View and scope bar (14 px radius, the
bar's shadow) with two 44 px targets: "✦ From Ask · Groceries · over
$50.00" (accent "From Ask", the filters in ink, cut with an ellipsis when
long) goes back to Ask; "✕" (muted, behind a hairline) clears the filters
Ask set. On a phone it floats just above the View and scope bar (bottom
132 px; the + sits beside the bar, so the chip may take the width): in the
thumb zone and in view while the list scrolls, so the person can always see
the list is narrowed and undo it with one tap; the list gets 56 px more
bottom padding, and the chip hides under a sheet or dialog as the bar does.
While it shows and names every filter, the bar's island line does not
repeat them (2026-12-18: one filter showed in the chip, the island and the
filter bar at once): the island context is marked `covered`, the chip adds
the row count ("12 entries"), and the bar's polite status still announces
the filters. The chip does not name a trip, a figure, a period of months or
investment moves, so with any of those the island keeps its line. The
page's own search field and Filters tile still show their state. On a wide
screen it sits at the top of the list, under the page title.

## Desktop Ask

Owner-approved desktop design. Flow: [`docs/flows/ask-flow.md`](docs/flows/ask-flow.md)
"Desktop". Code: `ask-dock.jsx` (field, `/` key and loading frame: the only part in
the first screen, with `ask-dock-field.jsx` and `ask-dock-entry.js`),
`ask-dock-panel.jsx` (the panel, loaded with the Ask page's chunk on the
first way in), `ask-dock-layout.js` (pure layout rules), `ask-dock-state.js`
(session state), and the Ask page itself inside (`AskPanel` with
`placement`).

- The field: one white pill, 340 × 48 px, 24 px radius, the inset hairline
  and a soft shadow, fixed 22 px from the right and 29 px from the bottom
  (on the vertical centre of the 58 px + button, 12 px to its left on
  Entries and Splits). An accent ✦ glyph (`--accent`), the placeholder "Ask,
  or drop a receipt…" in muted ink, and a muted paperclip in a 44 px hit area
  ("Add a receipt photo"). The pill's edge is accent-tinted
  (`--ask-dock-edge`, 38% `--accent-strong` over the hairline) and the accent
  focus ring shows on it while it has focus. This is the desktop twin of the
  phone's accent Ask tab (see "Phone Chrome"); the wide header has no Ask tab. It hides under a dialog or an inline editor (as the + does), while
  any menu or popover is open (one near the bottom right, such as Confirm
  rollback, would otherwise sit under it), and once the panel's
  conversation is showing. Page content gets 96 px of
  bottom room on a wide screen so nothing ends under it.
- Docked (1,280 px and wider): a full-height panel at the right,
  `clamp(360px, 27vw, 400px)` wide, on the pastel neutral with a hairline
  left edge. It pushes the page: the body gets the panel's width as right
  padding, so the shell (still at most 1,200 px) centres in what is left,
  and the + and receipt buttons, the loading badge and the environment
  banner move beside it. Nothing is ever under it.
- Popup (761 to 1,279 px): 410 × 560 px (less on a short window), 22 px
  radius, a hairline border and a deep soft shadow, 22 px from the right
  and 24 px from the bottom, over the page; on Entries and Splits it sits
  94 px from the bottom, above the round + or receipt button, which open
  their new entry card in it (and in the docked panel) on a wide screen.
- Inside both: the Ask page with 16 px gutters. The header is the page's
  ("Ask" at 1.7 rem with the person · scope · month line), with New chat,
  the expand control (popup on a window wide enough to dock: an accent
  ⤢ glyph, "Dock Ask beside the page") and "Close" (accent text, bold,
  44 px tall, "Close Ask") at its right. The conversation scrolls inside
  the panel; the chips and composer sit at its bottom, as on the phone.
- The header and Month read the page's width, so the page narrowed by
  the panel lays out like a window of that width ("Layout Breakpoint
  Boundary"): at 1,280 px the page is 920 px and the header keeps one row
  with Imports, Settings and FAQ behind More pages.

## Claude Credit Notice

`claude-credit-notice.jsx` (its own `claude-credit-notice.css`, so it ships
with Ask and Settings only), words and rules in `claude-credit-model.js`,
data in `claude-credit-status.js`. Flow:
[`docs/flows/ask-flow.md`](docs/flows/ask-flow.md) "Claude credits".

- Placement: on Ask, the first thing in the conversation (above the "since
  you last looked" card), inline and scrolling with it: never a modal, a
  banner over the page or a browser alert. It shows only for `low`,
  `exhausted` and `capped`; there is at most one.
- Look: a rounded card (16 px) in the state tone at full pastel strength,
  text in that hue's ink: butter for low (Ask still works), rose for used
  up and capped (Ask is on the basic model). The sentence first, a 44 px ✕
  ("Hide this notice") at its right, then the two actions as 44 px pills
  in the same ink on a light white wash: "Top up in the Claude Console"
  (a link with an external-link glyph, new tab) and "I've topped up".
- Hidden money: the sentence drops its dollar figures ("Claude credits are
  running low. Ask still works."); the actions stay.
- Dismiss: hidden for this browser tab's session; it comes back when the
  state gets worse and after the credits were fine again.
- "I've topped up": the app's own form, never `prompt()`. On a phone an
  `EntryMobileSheet` (it lifts above the keyboard) with one field, "Credit
  bought (US$)" (`inputMode="decimal"`), and Cancel and Save in its
  `BottomActions` bar under the thumb; on a wide screen a small Radix
  dialog with the same field and Cancel and Save at its bottom right. Save
  stays disabled while the field is empty; a refused amount or a failed
  save shows an inline error and keeps the form open.
- Settings: the Ask and AI section (collapsible like the others, after the
  Apple Pay shortcut) shows the same sentence as text in the tone's ink
  (plain ink when fine), the two actions as neutral pills, and "Last
  checked …" muted; with Claude not set up, only the calm line "Claude
  isn't set up, so Ask uses the basic model."; set up but not answered yet
  (state unknown, no failure recorded), only "Claude hasn't been used
  yet."

## Reminders In Ask

Labelled **To do** since 2026-12-18 (owner decision: one list for what needs
the person). `reminders-block.jsx` (its own `reminders.css`, so it ships with Ask only),
words in `copy/reminders-copy.js`, the cards as data in `reminders-model.js`,
what the device remembers in `reminders-device-state.js` and
`reminders-actions.js`, data in `use-reminders.js`. Flow:
[`docs/flows/reminders-flow.md`](docs/flows/reminders-flow.md); rules and
decisions: `docs/audits/reminders.md`; the approved mockups are in
`docs/proposals/reminders/`.

- Placement: the first thing in Ask's chat conversation after the Claude credit
  notice and before "Since you last looked", under a "To do" eyebrow with
  the number of cards at its right. Inline and scrolling with the thread: never a modal,
  a banner over a page or a browser alert; none in add mode.
- Cards: the brief card's paper, edge and shadow, a 40 px round bubble in a
  pastel pair (butter for a card bill, sky for a statement and a month, the
  person's own colour (`getPersonColourVars`) for Splits, lavender for a price
  change), a bold title, one muted sentence, the amount at the right in plain
  ink (rose for a late bill or what you owe, mint for what is owed to you:
  text only), then the main action (accent text and a chevron) and Later
  (muted, a clock), both 44 px high. At most 2 cards on a phone, 3 in the
  docked panel, then a 44 px accent text button "N more". The To do kinds use
  the same card: sky for transfers, waiting files and split links, lavender
  (a tag) for category suggestions, butter for the scheduled check, whose gap
  is rose text. The transfers card's main action, "Link both", has no chevron
  (it opens Check my books' clear pairs dialog over Ask, lazily loaded through
  `todo-link-pairs.jsx`) and its quiet action is "This is fine" in place of
  Later.
- After the cards, card payments the bank will fill in are one muted line
  (`.reminders-waiting`, no action, never counted). An empty list is the
  month checklist's mint line, "Nothing needs you", on the phone page and in
  the docked panel; the popup shows nothing.
- Month checklist: a progress bar of four segments (mint ink for done, sky for
  open) and four rows (a check or a dashed circle, the label, its value, a
  chevron where the row opens a page); an open row is a button.
- Later: on a phone the shared `SheetDialog` (bottom sheet, grab handle, swipe
  down): "Remind me later", the card's name, the three days with their dates,
  the kind's "not for this one" in its own group, a note that it only hides the
  card on this device, Cancel. On a wide screen a small popover above the
  button with the same choices. A choice folds the card into one dashed line,
  "Back on Thu 15 Oct", with Undo (44 px), for the visit.
- Hidden money: `••••` for every amount, no tone, no words that say who owes
  whom. Reduced motion: nothing here animates.
- The cue: the `.tab-dot` on the phone's Ask tab and, on desktop, the same dot
  on the Ask field's sparkle (`.ask-dock-field-dot`) while the panel is closed;
  no count badge, no new colour. The link's label names why ("Ask, 3 things
  to do"). The Settings tab has no badge (category suggestions are a To do).

## Lead · Support · Detail

The owner-approved design language for sheets, dialogs and screen tops
(not lists: Entries rows, Splits activity and Imports tables stay flat).
Each has **one thing you look at first** (Lead), **a few facts that explain
it** (Support) and **quiet rows you tap to change things** (Detail), with
the main action at the bottom where the thumb is.

Blocks: one implementation, `src/client/ui/lead-support-detail.jsx`, and
one stylesheet, `lead-support-detail.css`, which the module imports itself
(class prefix `lsd-`). Small props; callers pass copy, controls and
handlers. `ui-components.jsx` re-exports the blocks so they share its
chunk: the Summary lead is on the first screen, and on their own the blocks
were two more first-screen files for `check:bundle` (which counts JS files
and measures `public/styles.css`; the blocks' CSS rides with that chunk, so
it never grows `styles.css`). Two branches first built these blocks
separately (the Month and Summary slice and the Entries and Splits slice);
the props below are their union, so both sets of call sites use the same
components.

- `LeadCard`: the one white card with the strong shadow (`0 14px 32px`,
  radius 22px). With a `title` it is a head line: the 56 px bubble (a
  `bubble` node such as the category editor button, else one built from
  `category` `{colorHex, iconKey, icon, bubble}`: the colour at 20% over
  white, the glyph at 70% with the ink; a neutral grey without either), the
  title (a string is the strong title; a node, such as an inline field, is
  used as given), a `subtitle` in the category colour (`accentColor`
  overrides it) mixed 62% with the ink, and the `amount` on the right,
  optionally with an `amountCaption` under it ("planned"). Without a title
  the `eyebrow` and the amount stack, with `amountAside` after it (the
  Summary lead). A string `amount` goes through `PrivateMoney`; `tone` is a
  money tone rendered with `moneyToneClass` (text only). `editable` marks an
  amount the person types: a thin terracotta underline (on the caller's
  `.lsd-amount-field`, or on the amount itself around a plain input), and
  with a caption the amount column is a `<label>`. `progress`
  (`{ valueMinor, planMinor, overIsShort }`) draws the actual-vs-plan bar:
  sky track, grey fill, rose past the plan (`leadProgress`, the `spendTone`
  rule, so spending with no plan is over); `progressStart` and
  `progressEnd` are the line under it, `hiddenProgressStart` its
  hidden-money form. `tag` sits above the head line (the Ask tag); then the
  bar, the `chips` row (an array or a fragment), then `children`.
- `MetaChip {icon, person, tone, className}`: a Support pill (neutral fill,
  optional 14 px icon). `person` gives that person's chip from
  `getPersonColourVars` (tint, border, `--person-ink`, a dot); `tone` a
  status in its pastel pair at the soft strength (`mint`, `rose`, `sky`,
  `butter`, `lavender`; an unknown tone is ignored), such as the mint
  "Statement certified" chip with a lock. At most four per card. A chip is
  read-only unless it names a field you can change (see "Tappable chips"
  below): `onClick` or a laid-over `control` (`ChipDateField`), with
  `actionLabel`, makes it open that field's picker; `locked` (with
  `lockedLabel`) shows a lock and opens nothing.
- `DetailRows {label}` and `DetailRow {label, value, emptyLabel, state,
  action, locked, disabled, hint, labelId, onClick, children}`: rows of
  48 px or more in one rounded group, label left (muted), value right (600)
  and a `›`. Without `children` a row is a button; with `children` (the
  field's own control: an inline input, a `ResponsiveSelect`, a date input,
  a one-line textarea, or a native select or date field laid over the row
  with `lsd-row-native`) it is a `<label>` around it, so the control keeps
  the row's name, edits in place and Tab order stays the field order. A
  control that is itself a button (the phone `ResponsiveSelect` trigger)
  takes the row's `labelId`, so it is named by the label and its value
  ("Category Savings"). States: `state` `empty` (muted, or an empty `value`
  with its `emptyLabel`, "Add a note"), `action` (terracotta, "Add to
  splits", "See the 10 entries"; also the `action` flag) and `locked`
  (muted with a lock instead of the `›`, never clickable; also the `locked`
  flag). `disabled` mutes a button row and drops its `›`. `readOnly` is a
  plain line with no icon, for a fact nobody changes on that screen (Added
  by).
- `MoreDetails {summary, open, onOpenChange, defaultOpen, forceOpen, label,
  openLabel}`: the folding row inside the group; it lists what it holds
  while closed, and its rows follow it in the same group when open.
  Controlled (`open`, `onOpenChange`) or on its own (`defaultOpen`).
  `forceOpen` keeps it open: required fields and anything with an error
  never fold. A field folds when most people never change it on that
  screen; on a wide screen nothing folds.
- `BottomActions`: the action bar. A destructive or quiet action sits on
  its own at the start; the secondary action and the primary action are at
  the end, primary last, under the right thumb. Pass ready buttons
  (`destructive`, `secondary`, `primary`, with the `lsd-quiet`,
  `lsd-quiet is-danger` and `lsd-primary` classes; a destructive action
  asks in the app before it acts) or let the bar build them from
  `primaryLabel` (submits the form unless `onPrimary`), `primaryDisabled`,
  and `quietLabel` with `onQuiet` (`quietTone="danger"` for Delete).
  `className="is-sheet-bar"` makes it a sheet's own sticky footer, 50 px
  buttons inside the safe-area insets; a sheet with side padding sets
  `--bottom-actions-bleed` (the mobile sheet does) so the bar spans it.

`src/client/detail-field-rows.jsx` adds the field rows the edit sheets
share: `PickerRow` (the phone picker sheet, `ResponsiveSelect`, in a sheet; a
native select laid over the row on a wide screen), `DateRow` (a date field
over the row in a sheet; a visible inline date field on a wide screen) and
`GrowingTextarea` (what it was, a note).

Tappable chips: a Support chip that names a field you can change opens
the same picker or editor as that field's Detail row, so the fact you look
at is also the way to change it. Edit entry card: date (the date picker),
wallet (the wallet picker, unfolding More details) and owner; on a wide
screen the inline editor's three chips are the fields themselves. Ask draft
card: date, wallet and owner. New split expense card: date, paid by,
shares (the share editor) and paid using. The Month plan card's chips are
not fields there, and a saved Ask card's chips are not editors.

- Calm, not loud: the pill keeps its size and colours and adds only a small
  muted chevron and the rows' press state; no new colour.
- 44 × 44 px: the pill sits inside a transparent button (or under a date
  field laid over it) at least 44 px each way; the chips row pulls in 4 px
  top and bottom so the taller targets add little height.
- Named for what it does: "Change date, Yesterday", "Change wallet, UOB
  One", "Change paid by, Tim", "Change shares, 50 / 50".
- Locked: a field the statement certified (date, wallet), or a payment way
  the linked entry set, shows a small lock and opens nothing; assistive
  tech hears ", locked by the statement" (or ", set by the linked entry").
- State chips (Manual provisional, Statement certified) are never editors.
- On a wide screen the Entries inline editor has no row for date, wallet or
  owner, so those chips are the fields (a date field, a native list); the
  Splits inline card does the same for date, paid by and paid using.

Source chip: the bank state chip names the tool that saved a provisional
entry, "Apple Pay · provisional" (the Apple Pay Shortcut) or "Ask ·
provisional", on the Edit entry card ("Apple Pay · not checked yet", "Ask ·
not checked yet" or "Not checked by the bank yet" on Ask's saved card,
2026-12-18); a certified
entry says "Statement certified" and other entries keep "Manual
provisional" or "Import provisional". More details then has a read-only
"Added by" row (Apple Pay shortcut, Ask), and its folded hint names it
("Date, wallet, time, posted date, type, added by"; certified: "Time, posted
date, type, added by"; `moreDetailsSummary`), and an Entries row shows a small
muted glyph inside its amount's line (a contactless mark, "Added with Apple
Pay"; a sparkle, "Added in Ask") that keeps the row's height and is the
same with money hidden. The words come from `entry-source.js`, from the
entry's `addedBy`.

The phone picker sheet (`ResponsiveSelect`, and the Entries filter
multi-select) keeps its title in place and scrolls its options list, so the
last of many wallets or categories is a swipe away; a centred phone dialog
taller than the screen (Transfer details) scrolls inside itself. An open
picker or dialog locks the page's scroll and cancels any swipe that has
nothing inside it to scroll, so every list that can outgrow the screen must
be a scroll container of its own (`tests/e2e/picker-scroll.spec.js`).

Rules:

- Exactly one lead per sheet, card or screen top. Money in it uses the
  money tones only: a plan sky, an expense rose, income mint, over plan
  rose, transfers and totals plain; text only, never a fill. Summary's
  Support figures are soft-tint pills (mint when good), their plan a quiet
  line in the pill's ink.
- Hidden money: the lead amount is dots in plain ink with no sign (an
  editable amount masks its digits), the bar keeps only its empty track,
  side-of-zero words go ("left", "over", "to come", "under plan", "% of
  plan"), pills lose their tint, share rows show `••••` for the amount but
  keep the percent, and chips without money stay.
- Thumb zone (phone): the primary action (Done, Save) is in a bottom bar
  that stays at the bottom of the sheet, with Cancel or Close beside it or
  at the start and a destructive action apart on the left; the top ✕ (a
  44 px round target) is never the only way out. Every tappable is
  44 × 44 px or more with at least 8 px to its neighbours (Detail rows are
  one list, stacked 48 px rows; `tests/e2e/lead-support-detail.spec.js` and
  `tests/e2e/lead-support-detail-sheets.spec.js` measure the boxes, the
  latter in WebKit on an iPhone 13 and in Chromium). Money fields use
  `inputMode="decimal"`. Nothing depends on hover.
- Keyboard: every bottom sheet with a bottom bar lifts itself above the
  phone keyboard (`use-keyboard-inset.js` sets `--keyboard-inset`; see
  "Mobile Sheet"), so the bar and the focused field stay in sight, and the
  bar keeps the safe-area inset. A real iPhone shrinks `innerHeight` with the
  keyboard in some states, scrolls the page to the field, and after a scroll
  collapses its address bar and places fixed elements in a taller box than
  `documentElement.clientHeight` reports. So the layout height is measured
  with an invisible fixed probe, the keyboard is told by how much the visual
  viewport shrank against it (never by where Safari scrolled it), and a sheet
  is never taller than `--keyboard-visible-height`. The Ask page on a phone then fills
  exactly the visible area, resting on the keyboard, and covers the tab
  strip Safari's scroll leaves in sight. The quick pad does the same while
  its words box (or any field in it) is typed in: it fills the visible area,
  its middle scrolls, its title and buttons stay in sight. A phone text box
  has text of at least 16px (smaller, and iPhone zooms the page in and keeps
  it zoomed; the fit check fails on it). A field an editor focuses for the
  person is focused during the opening tap (in the effect, or after
  `flushSync`), never after a timer or frame: an iPhone opens its keyboard
  only for a field focused during the tap.
- Safe areas: `index.html` asks for the whole screen (`viewport-fit=cover`),
  so a notched iPhone reports real `env(safe-area-inset-*)` values. Every
  bottom bar, floating button and sheet bar is "its own gap + the bottom
  inset", which keeps it above the home indicator (34 px on a Face ID phone
  in the home-screen app, or in Safari once its bar hides). On its side the
  page pads by the left and right insets, and the floating +, the Ask field
  and the docked Ask move in by them, so nothing sits under the notch. With
  no insets (a desktop, an older iPhone) every inset is 0 and nothing moves.
  `tests/e2e/safe-area.spec.js` sets an iPhone's insets in Chromium.
- Swipe down to close is supported only
  through `sheet-swipe.jsx`, which closes an unchanged sheet and asks
  before discarding a changed one (see "Swipe down to close" under "Mobile
  Sheet").
- No AI tag outside the Ask flow; a bank- or rule-filled value is not AI.

Where it is used:

- Summary top (`summary-lead.jsx`, `summary-lead-model.js`): "Spent ·
  range", the range's spending "of" its spend plan, then one text line
  (no bar) with the percent of plan and how far under (mint) or over (rose)
  plan, then the savings bar and the money jobs (below); Income and
  Saved with planned income and the savings target. The figures are
  the Summary DTO's own metric cards (one card was added, "Planned
  investments") and its category share, through one split
  (`splitMoneyUse`, "Money jobs" below): the spend leaves out money filed
  under Investments or Savings, the plan leaves out the savings target and
  the Investments plan rows, so the "under / over plan" line always agrees
  with the spend job, and Saved is the bar's kept (realized savings plus
  money moved to Savings). The tones follow (`spendTone`, `signTone`).
  Over plan (owner decision, 2026-12-18, "every screen opens on its
  answer"): when the lead shows one month (a default Summary's focus month,
  or a one-month range) in Plan, one quiet
  line under the lead names the (at most 3) category budgets over plan,
  furthest over first: "Over plan: Shopping $474.96 Groceries $102.51 Food
  $63.19" (`data-summary-over-plan`, `.summary-over-plan`). The rows are
  the DTO's `overPlan` (`summary-over-plan.ts`: `budgetLinesOverPlan` on
  the Month page's own plan rows and actuals, the rule the "category over
  plan" insight and the Month wrap-up read). Each amount is rose text
  (`short`, never a fill) and an openable `plan` figure: Open plan and Ask
  about this, never View entries, since an over-plan amount is no entries
  total. No line with nothing over plan, no plan, a named range of several
  months, in Simple, or with money hidden ("over plan" tells which side of
  the plan the money fell). Long category names wrap; the amount does not
  (`tests/e2e/open-on-answer.spec.js`, phone fit check).
  Summary lead layout (owner decision, 2026-10-20: the Plan view wasted
  space beside two tall, mostly empty Income and Saved cards that repeated
  the lead; before/after in `docs/audits/summary-plan-layout/`). Wider than
  a phone the lead card takes the Summary's full width under the title row
  (`.summary-head` is a column: the title, "Viewing • Tim" and the scope
  switch on one row, then the lead), and Income and Saved are the card's
  stat strip, the Month lead's (`SpendLeadGroup` `inline`, `LeadColumn`:
  label, figure in its money tone as text, "plan $x" / "target $x"; the
  same `data-fig` and menus the cards had), two equal cells. The money jobs
  and the strip share `.lead-aside`, which is no box of its own
  (`display: contents`) until the card is at least 960 px wide (a container
  query on the group, about a 1,200 px window; the page is capped at
  1,164 px, so the card is 1,122 px at 1,280, 1,440 and 1,920): then the
  card is two columns, the eyebrow, headline, progress line, bar, legend
  and sentence on the left, and on the right, after a hairline, the money
  jobs line level with the eyebrow (the Plan | Simple switch at its end,
  above the line's reach), the jobs as the person left them, and the strip,
  whose cells drop their bottom padding as the card's padding ends it. The
  left column's last row takes any extra height. At 1,440 px the card went
  from 383 to 276 px on the showcase demo and from 331 to 243 px on the
  test seed (`tests/e2e/summary-plan-layout.spec.js` holds it under 75%).
  Below 960 px it stacks as before with the strip under the money jobs. A
  phone keeps the old layout: the stacked lead and Income and Saved as
  soft-tint pills under it (`.summary-support-pill`), with the floating View
  and scope bar. Simple shares the title row and the full-width card; its
  lead is unchanged. The loading skeleton's Summary lead is 250 px on a
  desktop to match (`ui/states.css`). The group is `SpendLeadGroup` (`ui/spend-lead-group.jsx`,
  re-exported by `ui-components.jsx` so the Month top shares its chunk and
  the first screen keeps its file count); its CSS is `summary-lead.css`
  (it sits in `.panel-head`, whose `span` rule mutes spans, so its money
  spans take their tone back at a higher specificity). Until the metric
  cards arrive the top shows nothing (the old tile row scrolled sideways on
  a phone).
- Month top (`MonthLead` in `month-overview.jsx`, `month-lead-model.js`): the
  same `SpendLeadGroup` for one month, eyebrow "Spent · May 2026". The lead
  is the spend job's spending against its plan (the same split as Summary)
  with one text line (no bar), "x% of
  plan" and "$y under plan" (mint) or "$y over plan" (rose, the old Spend
  gap), then the savings bar and the money jobs line (below); Income
  (received, with "plan $x"), Saved (kept, with "target $x") and
  Remaining budget are one row of three equal columns inside the lead
  card under the savings bar (`SpendLeadGroup` `inline`, `LeadColumn`; hairlines, text
  colour only, at least 56 px tall, at most 270 px for the whole card on an iPhone 13
  with the savings bar and its legend (the card's gaps follow "Lead rhythm"
  below; it was 215 px before the owner asked for room between the groups),
  the same row on desktop; Summary uses the same strip wider than a phone). Income is the month's own
  Summary rollup (`summaryPage.months[0]`, already on the Month page);
  spend, plan and savings target start from the Month metric cards and go
  through the split with the month's plan rows and category share, Saved
  is the split's kept, and remaining budget (planned income minus the whole
  plan) is the card's own figure. Remaining budget is an openable figure
  (see "Openable figures"): the whole column opens its menu, whose first line
  is the explanation the old popover held, then Open plan and Ask about this;
  its label is "Not planned yet" or "Planned more than you earn", and "Remaining budget" with the money hidden. The six sideways
  tiles are gone; nothing scrolls sideways at 390 px.
- Savings bar (`ui/savings-bar.jsx`, `savings-bar-model.js`, CSS in
  `summary-lead.css`; inside `SpendLeadGroup`, so on both the Summary top and
  the Month top, under the spend line and above the Income / Saved pills or
  columns). The old spend-against-plan bar was removed (three bars were too
  many; its text line stays), so this is the lead's only bar: it says what the
  period left you with. All money earned in the period
  (income) is one 10 px bar, income = 100%: rose is spent, faded plum is
  invested and mint is kept. The split is `splitMoneyUse`
  (`money-jobs-model.js`, see "Money jobs" below): money filed under the
  Investments category is invested and money filed under Savings is kept,
  both out of the lead's spend. Transfers into investment accounts are
  invested too, less transfers out of them (the page's `investmentMoves`,
  worked out on the server by `investment-moves.ts`; DOMAIN.md "Money
  job"). Invested never goes below zero: a period that took more out of
  investments than it put in adds one legend line with no swatch and no
  part on the bar, "Took out of investments $x" (`data-legend="taken-out"`),
  left out when money is hidden. If more went out than came in there is no
  mint: the bar is as long as what went out (spent, then invested), with a
  small dark tick where the income ends. The tick has no label on the bar
  (a label there covered the parts, the owner's screenshot of "All you earned
  $138,761" over the plum): the legend names it with a swatch drawn like the
  tick, "All you earned $247,007" from 761 px and "Earned" on a phone, where
  the legend must stay one line (the figure is the Income column's and the
  sentence's; `data-legend="earned"`, `tickLegend`, `tickLegendShort`);
  spending past the tick is rose stripes ("came out of savings"). No income but some spending is all
  stripes with no tick; no income and nothing out draws nothing. A 3 px sky
  plan bar sits directly under it on the same scale (the spend job's plan,
  then the investment goal, then the savings goal, each a lighter sky; a
  plan longer than the bar is cut at its end in that order; the planned
  spend no longer counts the savings target twice). Under the bars: one
  plain line ("You kept $38,000 of the $247,000 you earned (15%)", "You kept
  $12,000 and invested $8,000 of the $247,000 you earned", "You spent
  $54,871 more than you earned" or "You invested $500, $300 of it from
  savings"), then the money jobs line. Kept once (2026-12-18, owner's
  audit: the hero said it twice and Saved a third time): in the Plan view,
  which shows the Saved figure with its target beside the card on Summary
  and Month, the bar takes `keptShownApart`, so the Kept legend line keeps
  its name and share without the amount and the sentence leaves the kept
  amount out: none at all for a plain saving, "You invested $8,000 of the
  $247,000 you earned" (phone "Invested $8,000 of $247,000") with
  investing; spending past the income keeps its sentence. Simple (no Saved
  figure) and Ask's answer card say it as before. Then which took the old muted "Plan: spend
  $x and save $y." line's place. Amounts here are whole dollars. Every figure
  is one the lead already has (income, spend, planned spend, savings target,
  the category share, the page's `investmentMoves`) plus the Summary's
  "Planned investments" card. It
  never forecasts and never says what to spend: only what happened and the
  household's own plan. Under the bars is an always-visible legend (`<ul data-savings-legend>`, no
  popover, hover or tap needed): a swatch in the part's own colour (the stripes
  for the part that came out of savings, the neutral greys when money is
  hidden), its short name and its figure, "Spent $209,000", "Invested
  $8,000", "Kept $38,000", "From savings $54,871", in bar order, then the
  thin plan bar's name with a sky swatch. On a phone it is one line
  (11.2 px; it wraps only if it must): amounts without the share, and the
  plan item is just "Plan". From 761 px each part adds its share of income in
  muted text ("Spent $209,000 · 85%") and the plan item reads "Plan: spend
  $247,673 · keep $41,300" (the plan's own figures, not cut to the bar, only
  the goals that exist). Each segment is a `button` (aria-label "Spent",
  "Invested", "Kept" or "Came out of savings") whose `aria-describedby`
  points at its legend item. Every part, legend line and the sentence is an
  openable figure (see "Openable figures"): spent is `spending`, invested
  `invested`, kept `kept`, the striped part `from_savings`, the tick's line
  `earned`, the plan line `plan` and "Took out of investments" `took_out`;
  the sentence opens the figure it is about (`sentenceFig`: kept, invested
  past income, or from savings). A click, a tap, Enter or Space opens the
  menu under the part; a second press on the same part, a press on another
  figure (which moves the menu), Escape or a press outside closes it. The
  legend lines and the sentence sit over the parts' 44 px reach (`z-index`),
  so a tap on "Earned" or "Plan" opens their own menu. Without a period (an
  Ask answer's bar) nothing opens and the parts are plain `role="img"`
  spans. The bar is 10 px tall and its hit area reaches 17 px above and
  below, so a segment is a 44 px target. No chart
  library: plain flex boxes with percentage widths. Hidden money: the shape
  stays, the colours go neutral grey (three greys when invested is there),
  the legend has the names and percentages only on a phone too ("Spent ·
  85%", "Kept · 15%"; no percentages when they are left out, see "Lead
  rhythm"), with no plan item (the plan bar is not drawn), the
  tick's legend line reads "All you earned" ("Earned" on a phone) without an
  amount, the sentence is "Spent and
  kept, as a share of what you earned" (or "Spent, invested and kept, as
  shares of income"), and the plan bar is not drawn. The bar's colours are the money tones (rose spent, mint
  kept, sky plan) plus faded plum (`--pastel-lavender-ink`) for invested:
  money put to work, a good outcome like kept (its model tone is `in`), but
  a part of its own, and never sky, which is a plan.
- Lead rhythm (owner decision, 2026-10-15: "rethink the spacings, like line
  spacing"; `summary-lead.css`, "The lead's vertical rhythm"; proof:
  `expectLeadRhythm` in `tests/e2e/savings-bar.spec.js`). The Summary lead,
  the Month lead and the Ask bar share one vertical scale, set as three
  custom properties on `.lsd-card`, `.savings-bar` and `.lead-column` (there
  are no spacing tokens in `:root`, and `styles.css` stays unchanged for the
  first-screen budget): `--lead-gap-line` 4 px between lines of one group,
  `--lead-gap-item` 8 px from an item to what it names, `--lead-gap-group`
  12 px between groups and 16 px from 761 px wide. The groups are the head
  (eyebrow, figure, progress line, 4 px apart), the bar (track, 4 px, plan
  bar, 8 px, legend), the sentence with its money jobs line (4 px apart) and
  the stat strip; a group gap separates them (a card's padding is 16 px on
  desktop, 12 px by 16 px on a phone). In the wide two-column Summary card
  the money jobs and the strip are the right column, still a group gap
  apart, and its money jobs line is level with the eyebrow. Every text role has a line-height
  (eyebrow 1.3, figure 1.15, progress line, legend and sentence 1.35, money
  jobs line 1.4, stat label, figure and plan line 1.25 to 1.3), so no line
  is glued to the next, and the legend wraps in rows a 4 px gap apart with
  12 px between items. The legend's share of income is shown only when
  everything that went out fits inside what was earned (spent plus
  invested at most the income, so the shares add to 100); with no income,
  or more out than in (for example a month whose salary has not landed),
  no share shows, in any view, because "26347%" says nothing the amounts
  and the bar do not. The lead's old compact gaps (2 px) made the card
  215 px on a phone; this is 270 px at most.
- Money jobs, named "Where your money goes" on screen (`ui/money-jobs.jsx`, `money-jobs-model.js`, CSS in
  `summary-lead.css`; inside `SpendLeadGroup` under the savings bar, DOMAIN.md
  "Money job"): a `<details>` Detail whose summary is one muted line, "3 of
  4 things on track" ("… so far" while the period's last month is the
  current month), folded on a phone (it takes the old plan line's place and
  height, a 4 px line gap under the sentence, so the Month card stays at most 270 px;
  a phone shows the sentences that name investing in a one-line form, "Kept
  $12,000 · invested $8,000 of $247,000" or "Spent $300 over income ·
  invested $200", so the card stays at most 270 px with investments too;
  wider screens keep the full sentence) and open from 761 px. The line's tap target is 44 px: its
  padding reaches into the gaps above and below and a negative margin gives
  the space back; the bar's segments sit above it where the two reach
  overlap (a pseudo-element target covered the bar in Chrome). Open, it
  lists one quiet row per job, in the owner's order: "Spend within $x",
  "Save $x", "Invest $x", "Income $x", each with "✓ done" in mint or "short
  by $n" / "over by $n" in rose, text only ("✓ so far" and "… so far" for a
  month in progress). A job is listed only when its plan line is more than
  zero; a gap under 50 cents (which would read "$0") is done. Each row is a
  button and an openable figure (`MONEY_JOB_FIGURES` in
  `money-jobs-detail.js`): the spend job is `spending`, save `kept`, invest
  `invested` and income `earned`, each with Open plan (income opens the
  plan's income part), and the spend job over its plan asks why. Hidden money: the
  labels drop their amounts ("Spend within plan", "Save"), a done job is
  "✓" and any other the share of its plan reached ("80%"), all in plain ink.
  Only the folded line is in the first screen (the jobs' numbers,
  `listMoneyJobs`, and its one string). The rows and their words
  (`copy/money-jobs-copy.js`) are `money-jobs-detail.js`, loaded by
  `money-jobs-loader.js` on the first open of the jobs (at once where they
  start open, from 761 px), the way Money insights load. It draws the rows
  with the caller's `createElement` and keeps no state: a lazy chunk that
  imports React from the shared chunk made the bundler split that chunk
  into one more first-screen file.
- The menu a bar part, a job and every other figure opens is the one
  described under "Openable figures" below (`figure-menu.js`).
- Month plan tables (`month-plan-tables.jsx`, `month-plan-rows.css`, in the
  Month route chunk): Income, Monthly budget and Bills and dated payments keep their
  `<table>` markup (inline editing, sorting, row opening and the tests'
  hooks are unchanged); only the hierarchy changes. Every layout: the item
  is the heavy lead, Planned, Actual and Variance are right-aligned and
  tabular, Category, Date, Account and Note are quiet, and a 4 px bar under
  each actual (`PlanRowBar`, the lead card's fill rule: rose only past the
  plan, mint for income received, track only when money is hidden). Phone
  and portrait tablet (the sheet layout) draw each row as a compact card:
  the category bubble, the item and its category on the left, the actual
  with "of $planned" on the right, the bar, then the note and "Variance
  $x"; the date and account are on the plan card sheet a tap opens, the
  column names are a strip of small chips (the active sort shows its arrow),
  the category line is dropped when it equals the item's name, an empty note
  shows nothing, the total is one line, and
  nothing scrolls sideways (`tests/e2e/summary-month-lsd.spec.js`).
- Summary Plan vs actual (`summary-intent-outcome.jsx`,
  `summary-intent-outcome-model.js`, `summary-intent-outcome.css` in the
  Summary route chunk): newest month first, each a compact `LeadCard`. The
  month name (a 44 px link) opens the month; Lead: that month's spent
  against planned spend with the bar and "x% of plan · $y under/over plan"
  (the old row's variance); Support: Planned income and Actual income chips;
  Detail: a `MoreDetails` row named "Details" holds the old table's three
  rows (Income, Expected spend, Savings goal: planned, actual, variance) and
  the month note row, which edits the note. Every figure is openable (see
  "Openable figures"; the card carries its month as the period): the spent
  lead and its line open `spent` (every expense less paybacks, as the card
  counts it) with Open plan, the plan aside and planned figures `plan`, the
  income chips `earned`, and the Details' actuals `earned`, `spent` and
  `difference` (realized savings, income less spending). The section is a
  `React.lazy` chunk beside the first screen (it sits under Spending mix),
  which made room in the first-screen budget for the lead's figures. The latest month starts open,
  the others fold. From 1,024 px the cards are a grid, 2 across (3 from 1,440
  px), latest first; a card with its Details open spans the whole row so no gap sits beside it, and the section takes the full row under Spending mix. Hidden money: dots in plain ink, the bar's track only, no
  percent and no under/over words, the variance dots too.
  `tests/e2e/summary-month-lsd.spec.js` compares every figure with the page
  DTO on a phone (WebKit-tagged) and a desktop, and checks 390 px for
  sideways scroll.
- Plan or Simple (`lead-view.js`, DOMAIN.md "Lead View"): one switch sets
  the whole Summary and Month page's mode. It sits on the right of the
  lead's eyebrow, "Plan" | "Simple" (`LeadViewSwitch` in
  `ui/spend-lead-group.jsx`): a `role="radiogroup"` named "Show this
  period" of two native radio inputs (`name="lead-view"`), so the browser
  gives the arrow keys and the tab order. It is drawn 30 px tall as a pill
  on `--chip` with the chosen option on `--card`; negative margins keep the
  eyebrow line's height (the Month card stays at most 270 px on a phone),
  and each invisible input covers its label and 9 px above and below, a
  44 px target. Plan is the pages as they were. Without a choice
  a page opens in Simple, with a plan or without, and while the figures
  load (a constant in `chooseLeadView`, so the first screen does not grow;
  `hasPlan` no longer picks the default).
  Settings > Summary view (`settings-lead-view-section.jsx`, a row in the
  Settings list like Colours: label, the status word "Simple" or "Plan", a
  chevron) unfolds to the same two choices as a segmented control
  (`settings-colour-mode` buttons, `aria-pressed`) with one line: "How
  Summary and Month open. You can still switch on the page." It reads and
  writes `leadViewStore` through `useLeadView`, so it is the same per-login
  preference as the page's switch, not a second setting; Settings is a lazy
  route, so the row adds nothing to the first screen.
  The choice belongs to the signed-in login: the app shell carries it
  (`leadView`, `app-repository-viewer-preferences.ts`, keyed by a SHA-256
  of the Access email) and a switch is shown at once, then saved with
  `POST /api/viewer-preferences/lead-view` (`viewer-preferences-route.ts`:
  1 KB body cap, 401 without a login, 400 for anything but plan or simple,
  the cross-site guard in front). One store (`leadViewStore`,
  `useSyncExternalStore`) serves both pages; App applies each shell to it.
  The device's `monies-map:lead-view` is a first-paint cache that a signed-in
  shell replaces (a login that never chose clears it); a switch also
  patches the app shell kept for a fast start (`app-shell-query.js`), so a
  reload does not bring the old choice back. A save on its way is not
  undone by a shell that lands meanwhile; a failed save keeps the choice
  for the visit and on the device. Without a login (demo, local dev) the
  device's storage is where it lives (read and written in try/catch:
  blocked storage means the default and a switch that works for the visit).
  The lead in Simple (`SpendLeadGroup view="simple"`): the eyebrow is the
  period alone ("Jun 2025 – May 2026", "May 2026"); the lead is "Earned $x ·
  Spent $y" at 1.5 rem, wrapping to two lines when the figures are long
  (earned is mint, spent plain ink, rose only when more went out than came
  in, `spendTone` against income); then the savings bar with
  `withPlan={false}` (no plan bar, no plan legend item; its plain line, "You
  kept $x of the $y you earned (15%)" or "You spent $x more than you
  earned", is Simple's one line of words); no "of $x plan", no percent of
  plan, no money jobs, and no Income / Saved pills or Income / Saved /
  Remaining budget columns (each a plan figure or a repeat of the lead).
  Under the bar, Simple's facts (`simple-metrics-model.js`, rendered by
  `simple-detail.js`): small pills that wrap, "Daily spend $56" (the spending over the period's
  days; "Daily spend so far" up to today while it is going), then "Top
  spending" with the three biggest spending categories and their share of
  spending as chips (44 px reach), each an openable figure (`category`: View
  entries is that category's spending over the period, Ask asks how much
  was spent on it). Daily spend opens the spending it is worked out from
  (`spending`; a daily average is not a filter, so Entries shows the
  period's spending, the figure it divides). Money
  filed under Investments or Savings is not spending here either. Chosen
  over the other candidates: what was kept and its share of income (the
  savings rate), or how much more went out than came in, is already the
  bar's plain line just above (a "Kept $x · 79%" pill repeated it word for
  word, so it was dropped); invested and taken out of investments are
  already the bar's legend lines; a change against the previous period and
  a splits balance need data neither page loads, so they are left out. All
  whole dollars, every figure from the lead's `splitMoneyUse` and the page's
  category share. Hidden money keeps only the categories' shares.
  The figures are the lead model's `simple` (`buildSummaryLeadModel`), from
  the same split as Plan's.
  Summary in Simple: the lead, Money insights without the insights about
  the plan (`withoutPlanSignals`, `money-signals/plan-signals.ts`: months
  under plan, plan short or left, over plan, planned bills, savings on
  plan, plan pace, fixed costs; the check-in's context key gains "|simple"
  so its memory is per mode), Spending mix, "Earned vs spent" in
  Plan vs actual's place, and Accounts. "Earned vs spent"
  (`summary-earned-spent.js`, model `summary-earned-spent-model.js`): flat
  rows split by hairlines, newest first; the month name (44 px) opens the
  month, beside it "Kept $x" (mint) or "Overspent $x" (rose), under it
  "Earned $x  Spent $y" (and "Invested $z" when there is any) and a 6 px bar
  on the month's own scale in the savings bar's colours (spent, the part
  past the income striped, invested, kept). Each month goes through
  `splitMoneyUse` with its own category share and its own investment moves
  (the Summary page's `investmentMovesByMonth`, only the months where
  something moved), so its spent, invested and kept are the Month lead's.
  **The month chart.** Above the rows (and above Plan vs actual's cards in
  Plan), when the range has two or more months, a column + line chart
  (`earned-spent-chart.js`, hand-drawn SVG, its own lazy chunk behind an
  invisible `.earned-spent-chart-reserve`, so the cards under it do not move).
  Simple: Earned (mint) and Spent (rose) columns, in the savings bar's
  colours, and a Kept line (mint ink; a point below zero is rose ink), with
  the zero line marked. Plan: the same columns, a Planned spending line (sky
  ink) that breaks where a month has no plan, and two running totals read
  on their own axis on the right (so the columns keep their height on the
  left axis): Spent so far (rose ink, dashes 6/4) and Planned so far (sky
  ink, dashes 2/4), each 2 px, added up from the first month shown. They
  count as the Plan lead does (`splitMoneyUse`): money filed under
  Investments or Savings is not spending, and the savings target and the
  Investments plan rows (the page's `plannedInvestByMonth`) are not spending
  plan, so the gap between the two in the last month is the lead's "under /
  over plan" for the range, and in any month how far ahead of or behind the
  plan the household was by then (`tests/openable-figures.test.mjs`,
  `tests/e2e/earned-spent-chart.spec.js`). A running point's figure is
  `spending` from the first month shown to its own (View entries totals
  Spent so far) with Open plan, and its quick facts give both totals and the
  gap. (Owner, 2026-10-20: one "Spent so far, adding up" line alone said
  nothing about the plan; an earlier Actual spending line repeated each
  Spent column's figure, 087b4637.)
  Months run oldest to
  newest with short labels and the year on the first and each January; 12
  months fit a phone by narrowing the columns, and only past 12 does the
  plot scroll sideways while the y axis stays put. A few gridlines carry
  compact labels ($8k). The legend chips (Earned, Spent, Kept, Planned
  spending, Spent so far, Planned so far) show and hide a series; the last
  one showing stays, the left scale is of every month series and the right
  one of both running totals, so hiding one never rescales the rest (the
  right axis shows only with one of its lines). Each
  column and point is an openable figure whose menu is titled with the series
  and the month ("Spent · Oct 2026"), with quick facts first, then View
  entries (that month's money behind the figure), Open plan on the plan
  figures and Ask about this. Pointing, focus or the menu marks the month's
  row in the list. Motion is under "Motion" below. Hidden money draws no chart at all. The chunk imports neither React
  nor money-privacy (the panel hands it React): either would split a shared
  module out of the first screen's chunks (`npm run check:bundle`).
  Each row carries its month as the period, and Earned, Spent, Invested and
  Kept / Overspent are openable figures (`earned`, `spending`, `invested`,
  `kept`; with money hidden the "Spent · 85% of earned" line opens
  `spending`).
  Month in Simple: the lead, the insights without the plan ones, Spending
  Mix (where the money went: each category with its amount, share and bar,
  opening its entries), then "Money in" (`MonthMoneyIn` in
  `month-overview.jsx`, `month-money-in-model.js`, words
  `copy/month-simple-copy.js`) where the plan tables are: one row per income
  source (the entry's description; repeated sources add up, "Salary · 2
  entries"), mint amounts, each opening its entries, then a quiet "Plan this
  month" that switches the page to Plan, where the plan is edited; then the
  notes and accounts. The lead's model and the view are the panel's
  (`useMonthLead`).
  Loading: the lead's Simple parts are in the first screen (the switch, the
  store, the Simple lead). The facts and the month list are
  `simple-detail.js` (with `simple-view.css` and `copy/simple-view-copy.js`),
  loaded by `SimpleDetail` (a `React.lazy` in `ui/spend-lead-group.jsx`)
  only when Simple shows. It imports no React (it is handed `createElement`
  and the chevron), like `money-jobs-detail.js`: a lazy chunk importing
  React made the bundler split a shared chunk into one more first-screen
  file. Month's parts are in the Month route's chunk. Hidden money: the
  Simple lead's figures are dots in plain ink; the bar is in greys with its
  hidden sentence; the facts keep only the categories' shares; the month
  list keeps each bar and says only "Spent · 85% of earned" (nothing for a
  month with no income), with no amount and no kept or overspent word;
  Money in shows dots. (`tests/e2e/lead-simple-view.spec.js`,
  `tests/lead-view.test.mjs`, `tests/simple-metrics-model.test.mjs`,
  `tests/simple-page.test.mjs`, `tests/viewer-preferences.test.mjs`.)
- Summary body, under the lead (`spending-mix-section.jsx`,
  `summary-panel.jsx`, `summary-body.css`; the ranked list and the slices'
  CSS are `SpendingMixList` (`category-visuals.jsx`) and `spending-mix-list.css`, shared with
  the Entries breakdown; in the Spending mix and Summary
  chunks; no `styles.css` growth; Spending mix is a `React.lazy` chunk beside
  the first screen, list, slice menus and words included). The Spending mix donut labels only the
  slices with room for a label (`SpendingMixChart sliceLabels`, laid out by
  `donut-label-layout.js` in the lazy Recharts chunk; the old percent labels
  and category badges collided when many categories had thin slices;
  Splits keeps those, Entries uses these since 2026-10-20). Biggest slice first, a slice whose ring
  edge is at least 18 px long gets "Name 32.1%" just outside the ring, or
  the name over the share on two lines when one line does not fit, or
  nothing (owner, 2026-10-14: a bare "4.3%" cannot be told apart, so a share
  never shows without its name): each label must stay
  inside the chart, off the ring and 4 px clear of every label already
  placed (text measured on a canvas). Small slices have no label; the ranked
  list names every category. Labels are plain page ink (`--text`), so they
  read in every colour preset, are `aria-hidden` (the list is what assistive
  tech reads), show shares of all spending (as the list does) and never an
  amount, so hidden money keeps them. The chart is 260 px tall on a phone and
  380 px wider, with label room around the ring. Under it, or beside it when
  the card itself is at least 700 px wide (a container query; the donut
  then takes 58% of the card), a lean ranked list in one `DetailRows` group,
  biggest first, one 44 px line per category: a small dot in the category's
  colour (a 44 px target that edits the category, as the bubble did), the
  name (one line, an ellipsis), the amount and the share to one decimal; the
  `›` (44 × 44) opens the category's figure
  menu (`category`, over the page's period: the Summary's whole range, or
  the Month's month), whose View entries total is the row's amount.
  The main tap still hides or shows the slice in the donut (`aria-pressed`);
  a hidden category stays listed, dimmed, with the existing "Hidden" word,
  and the donut's total follows the shown ones while the shares stay of all
  spending. It shows the top five on a phone too (2026-12-18: three rows
  left two of the five bubbles named by an icon and a share only, and a
  heavy household's new categories share one icon), one row per bubble
  (`MAX_BUBBLES`), so every slice a bubble points at is named under the
  donut; a bubble and the pill say "<1%" for a slice too small to round to
  1% (`shareText`, never "0%"); a last row, "Show all N" / "Show fewer"
  (`aria-expanded`), lists the rest. "Hide list" / "Show list" in the
  card's head (a quiet text button, `aria-expanded`) folds the list away:
  the donut then takes the whole card, bigger (340 px on a phone, 440 px
  wider), with every label that fits; the choice is kept on the device
  (`monies-map:spending-mix-list`, read and written in try/catch). Each
  slice is an openable figure (`category`): a clear sector over it in the
  labels' layer takes the tap, the focus (`tabIndex` 0, the arrow keys move
  between slices in ring order) and on a desktop a resting pointer (a
  quarter of a second, the menu at the pointer, the focus left where it
  is; a click then keeps it open). Its menu starts with the slice's facts:
  amount and share of spending ("$7,638.77 · 44.5% of spending"; the share
  alone with money hidden), entries, and on the Month page what it already
  holds (`month-slice-facts.js`): "$250 of $300 planned" when a plan line
  has the category (then Open plan) and the two biggest merchants. A change
  against the previous period is left out: neither page loads it. The
  coloured sectors take no pointer events, so Recharts never swaps a sector
  for its "active" copy under the pointer.
  Accounts is one group of `DetailRow`s (a `DetailRows` group, from
  1,024 px the heading on the left and the group on the right): the wallet
  name with its statement freshness under it ("Reconciled to Sep 2026
  statement", in the money tone's ink: mint when matched, rose when off,
  plain when no checkpoint) and the balance with a `›`, 60 px or more. It
  replaces the wrapping tone-filled pills, so a wallet that is off no longer
  fills a whole rose card; a tap opens Entries for that wallet. Month's
  Accounts section still uses the pills. The note rows of Intent vs
  Outcome are Detail rows (48 px). Hidden money: dots for every amount,
  the donut's centre and the bars and shares kept (a share is not an
  amount), and no wallet freshness line (it says which side of the
  statement the wallet is on). `tests/e2e/summary-body-lsd.spec.js` checks no
  two labels or badges overlap, the top 5 and Show all, the three taps,
  every wallet against `/api/summary-account-pills`, targets of at least
  44 px, no sideways scroll, and hidden money, on a phone and a desktop.
- Month plan-row sheet (`month-plan-sheet.jsx`, phone and portrait tablet,
  add and edit for income, planned items and budget buckets): the planned
  amount is the editable lead under the row's name, kind and category
  bubble (the existing `CategoryAppearancePopover`); actual against it is
  the bar, with "$x spent" and "$y left" or "$y over" (income: "received"
  and "to come"); a new row has no bar. Chips: month, owner (person colour;
  "Shared" for a shared row) and entry count. Rows: Actual (See the N
  entries, the existing drilldown), Item name, Category, Date and Account
  (planned items) and Note. The sheet's sub-line is "Person · Month", and
  Done and Cancel are its `is-sheet-bar`. MonthPanel keeps the draft and
  every handler; desktop inline editing is unchanged.
- The Ask entry card (`ask-entry-card.jsx`) and the Ask answer card
  (`ask-answer-card.jsx`: the subject's bubble and title, what the total
  counts under it, the total on the right, the filters as chips).
- The Entries edit sheet and inline editor (`entry-edit-card.jsx`). Lead:
  the category bubble (opens the category editor), what it was and the
  amount, typed in place unless a statement certified them (then read-only,
  with the short lock line under the card, "Bank details are locked to the
  statement. Category, owner, note and splits stay editable."; the full rule,
  with the type choice, is the Statement certified chip's `title` and
  accessible description). The amount field shows
  money with two decimals ("64.20") until it is focused and the raw text
  while it is typed in (`leadAmountFieldValue`). Support: date, wallet,
  owner, bank state. Detail: Category, Owner, Splits ("Add to splits" or
  "View split"), the transfer match for a transfer, Note, then Date, Wallet,
  Posted date, Type (and Transfer direction); on a phone those last ones fold
  into More details, and a certified entry lists only Posted date (locked)
  and Type. On a wide screen (the inline editor) the lead card spans the
  top and the rows sit under it in two balanced columns. No row repeats a
  lead chip there, as on the Splits inline card: Owner, Date and Wallet have
  no row, and their chips are the fields (a date field over the date chip, a
  native list over the wallet and owner chips; the wallet chip shows even
  with no wallet set). A certified entry's date and wallet chips stay
  locked, the owner chip still edits. The rows that remain (Category,
  Splits, Note, Posted date, Type) keep an inline field, so Tab walks
  description, amount, the eye, the three chips, then the rows in order, and
  the card is about 40 px shorter (the stated cap at 1,280 px is 380 px for
  the editor, `entries-lsd.spec.js`). The saved request is the one the rows
  sent. Delete entry, Cancel and Save are in the bottom bar, one row with
  one destructive action. Deleting an entry that is in Splits asks about its
  split (`EntryAndSplitDeleteDialog`; wording in `entry-delete-split-model.js`;
  the split is read with `POST /api/entries/linked-split`, only for a linked
  entry): Remove from both, Keep it in Splits, Cancel; a settled split can
  only be kept, and the server refuses its removal (409). Removing the entry from Splits is in its Splits
  row's menu (View split, Remove from Splits; `EntrySplitsMenuRow`, a Radix
  popover rendered in place so the phone sheet's focus trap keeps it). Its
  confirmation uses the menu's words: "Remove from Splits?", "The entry
  stays in Entries. Only its split on Splits is removed." and a **Remove**
  button (the full words wrapped to two lines at 320 px;
  `docs/audits/remove-from-splits/`).
- The Entries top (`entries-overview.jsx` `EntriesTotals`,
  `entries-totals-model.js`, its CSS in `entries-route.css`, in the lazy
  Entries route). Lead: "Spent · Aug 2026", the filtered view's gross spend
  in plain ink (spending is not bad for being spending), the person's share
  as its aside ("Ethan's share $1,369.25", only where it differs). Support:
  four pills, Income, Difference, Transfers and Outflow, the same figures the
  old sideways strip showed (a tint only where money has a direction: mint
  income, a mint surplus, a rose deficit; transfers and outflow plain, with
  the person's share as a small line where it differs). Detail: "Spending by
  category" with the top three whole shares as its value ("Travel 43% ·
  Other 23% · Church 10%", shares only, so hidden money keeps it), which
  opens the breakdown (`aria-expanded`; folded by default, the list of
  entries being the page's job, and the choice kept on the device in
  `monies-map:entries-breakdown`, read and written in try/catch, like
  Spending mix's "Hide list"). The breakdown (`EntriesBreakdownPanel`,
  owner 2026-10-20, `docs/audits/entries-donut-compact/`) is Spending mix
  made compact: a card with the donut (300 px tall on a wide screen, 260 on
  a phone) labelled like Spending mix ("Name 32.1%" only where it fits, no
  icon bubbles, tiny slices unlabelled, every slice an openable figure whose
  quick facts and menu name the category; on Entries its View entries
  narrows this list to that category), and Spending mix's lean ranked list
  (`SpendingMixList`) beside it once the card is 700 px wide (under it on a
  phone): the top five, then "Show all N" / "Show
  fewer". A row is one 44 px line: a colour dot, the name, "N entries" (wide
  only; the slice's menu says it on a phone), the amount and the share to
  one decimal. The row's tap is the old "Filter": it adds or removes the
  category from the list's category filter (`aria-pressed`, "Filtered"
  beside the name); a 44 px eye at its end is the old "Shown": it hides or
  shows the slice ("Show Travel in the chart", `aria-pressed`; a hidden row
  is dimmed with "Hidden", and "Show N hidden categories" brings them
  back). Both stay one tap away and the row keeps a single trailing icon,
  which is less than Spending mix's dot-edit plus arrow. Open, with the
  list at its top five, the card is about the donut's height (1,440 px wide, twenty
  categories: 322 px, was 2,583 px). The figures are the list's own reading
  (`getExpenseBreakdown` over the filtered entries as the view reads them),
  so a transfer with a purpose is its sender's spending in that category
  and lowers the receiver's, as in the list. Detail also has, on a phone
  "Filters" with "All entries" or "2 filters on" (opens the View and
  scope sheet, which holds the filters; `onOpenMobileContext`). A wide
  screen puts the pills 2 x 2 beside the lead and its row (as Summary) and
  keeps the filter bar on the page; a phone stacks lead, pills, rows,
  compact (owner, 2026-12-02: the entries are why the person came): a tight
  lead, each pill one line with its label left and figure right, and 44 px
  rows, so the first entries show on the first screen. The
  inline "+ Add entry" is gone (the round + opens Ask's new entry card,
  whose "Edit in form" opens the Entries form). Hidden money: dots in plain
  ink, no sign, pills lose their tint. Nothing scrolls sideways or is cut
  off at 390, 1,024 or 1,280 px (`tests/e2e/entries-lsd.spec.js`). The lead
  and every pill are openable figures (`spent`, `earned`, `difference`,
  `transfers`, `outflow`): View entries narrows this same list to the rows
  behind the figure (`entry_figure`, the other filters kept), and the figure
  does not change. A figure opened from another card leads instead of
  Spent: "Invested · Jun 2025 – May 2026" and its total (a money job's total
  through `splitMoneyUse` at the view's amounts; an Entries figure the
  pill's own, with its share aside), with a chip at the top of the list in
  the From Ask chip's style naming the figure and period, whose ✕ goes back
  to the month's whole list (`EntriesFigureChip`). A Summary range lists all
  its months (`entry_from`, `entry_to`; the page asks
  `/api/entries-page?from=`); the money check-in still reads the page's own
  month. Entries search (owner decision, 2026-12-18, "every screen opens
  on its answer"): the one search sits in the title row between the title
  and the scope switch on a wide screen (up to 560 px) and is a full-width
  row under the title on a phone, above the lead (`.entries-search-row`,
  the Splits search's look: 46 px, its label for screen readers, ✕ beside
  the words rather than over the field, placeholder "Shop, note or
  amount"). The filter bar and the phone's View and scope sheet no longer
  carry one (`hideSearch`).
- Entries list rows and day headers (`entries-list.jsx`, `entries-route.css`).
  The hierarchy is spacing, not weight: the category is a quiet line above
  the merchant (regular weight; a bolder merchant was declined), the wallet a
  quiet line, the amount right-aligned and tabular on the merchant's line, an
  empty note or wallet detail renders nothing, and a matched transfer is
  plain muted text (an unmatched one keeps its pill). The person's colour edge
  stays on every row. The day header is a hairline divider (small caps date,
  rule, the day's net amount and the refresh button at the right; "Daily
  net" is said once, to screen readers, not on every header, 2026-12-18) and a day's rows sit
  in one rounded white group. The day header is not a box at rest: it is
  sticky and paints `--page` (the panel behind the list), flat, so no lighter
  band or square corner shows above the group in any colour preset or mode.
  It pins just below anything already stuck at the top (`--date-top`: the
  demo and local environment banner, whose height it mirrors, and the
  iPhone's top inset), and the next day's header pushes it up and takes its
  place. Pinned, its background is a band the full width of the window (the
  owner's request of 2026-10-20, replacing the rounded bar): a `::before`
  over the header's own height that reaches out to both window edges by
  `--date-bleed-left` and `--date-bleed-right`, `--page` at
  `--date-band-share` (92%) with a 12 px backdrop blur (solid `--page` where
  blur is unsupported) and a `--line` hairline at its foot. The date, the
  daily net and the refresh button stay exactly where they sit at rest, on
  the content column, and the height does not change, so nothing moves; no
  transition is added. Rows and everything in them carry a
  `scroll-margin-top` of the pinned header plus a gap, so a row reached by
  keyboard stops below it. The Entries panel no longer clips sideways on a
  wide screen (nothing in it overflows; a phone's panel still clips), so the
  band can reach the edges. `stuck-date-row.js` sets `data-stuck` from an
  IntersectionObserver per sticky top (root top pulled in to 1 px below
  it), moves a row to the right observer if its top changed, and when a row
  pins writes the two bleeds from the observer's own rectangle (a resize
  re-measures the pinned rows); no scroll listener and no render.
  `tests/e2e/entries-sticky-date.spec.js` (1440 and 390 px) checks the
  pinned top under the banner, the band's edges and hairline, the text
  column, the hand-over to the next day, keyboard focus and no overlap with
  the floating chrome; `tests/e2e/date-row-flat.spec.js` samples pixels at
  rest in every preset and mode (Entries and Splits) and `tests/colour-contrast.test.mjs`
  checks the date and daily net on the band. A phone row is 68 px or more (icon, category,
  merchant and amount, wallet, chips), a wide row keeps the three columns.
- New, edit and view split expense (`split-expense-card.jsx`, from the Splits
  dialog in the phone sheet and the wide dialog, and in the list). Selecting a
  split expense row opens this card, as does the `editing_split_expense`
  link: on a wide screen it opens inline in the list, in place of the row,
  exactly as the Entries inline editor does (`layout="inline"`, the
  `splitInlineEditor` page flag, the bottom bar at its end; no dialog). Its
  layout is compact: the lead card across the top, then the Detail rows in
  two columns (share rows, Category, Group, Currency, Evidence, Note). Date,
  Paid by and Paid using have no row there, since each is a Support chip that
  edits it (a date field over the chip, a native select over the other two;
  a linked split's Paid using chip is locked), and the percent and amount
  editor opens from a share row or the shares chip rather than sitting open
  under the shares; a
  phone opens the sheet, and the household view and the archived batch open
  the dialog (`returnFocusToSplitRow`: a modal Dialog with no trigger
  button would otherwise drop focus on the page). A settlement row still
  edits in its own form. Enter and Space on the focused row open the card,
  Escape and Cancel close it, and the row takes focus back.
  Lead: the group bubble (terracotta; a plane for a foreign currency
  group), what it was, the group, and the total in the group currency
  (`formatCurrencyMinor`, plain ink). Support: date, who paid, the shares
  (`50 / 50`) and how it was paid. Detail: one row per person's share
  (`split-share-rows.js` reads them from the draft), Category, Group, then
  Date, Paid by, Paid using, Currency, Evidence and Note (folded on a phone).
  A share row opens the share editor: the share person's percent and amount,
  linked through the existing `updateSplitExpenseDraft`, so what the card
  shows and saves is what the form saved. The odd cent choice shows under
  the share rows whenever it applies.
  Edit split is the same card on a saved split, titled "Edit split", with
  Delete (quiet, rose, set apart; it asks in the app first), Cancel and
  Save expense in the bottom bar; swiping the phone sheet down asks "Discard
  changes?" when something changed. What a linked entry set (the paid-using
  chip and row) is locked and reads ", set by the linked entry"; the linked
  entry is a "View entry" row. View split (the read-only household view) shows
  the same card with no controls and Close. The save request is the one the
  form sent. Deleting from the card closes it once the split is gone. A
  settled split (in a simplified settlement, `settlementCheckpointId`, or a
  closed group batch, `isArchived`) opens the same card read-only
  (the dialog is titled "View split"; `split-card-lock.js`): a short lock line
  on top ("Settled on 17 May 2026. Undo the settle-up to change it." or
  "Simplified on 20 May 2026. Undo the simplification to change it."), its
  Undo button directly under it, then the card with no fields, no Save
  and no Delete, and Close. After the undo succeeds the card turns editable
  in place (the card is keyed by mode so its share editor opens fresh), and a
  failed undo shows its message in the same place. The household view is
  always read-only without the lock line. The server still refuses a change
  or delete of a settled split (`split_settlement_locked`), so a stale page
  cannot change one. A settlement row is not a card: its dialog and inline
  editor keep the in-place refusal.
- Settings (`settings-panel.jsx`, `settings-section.jsx`,
  `settings-sections.jsx`, `settings-accounts-section.jsx`). The closed page
  is five titled groups of rows (`SettingsGroup`: Household, Things to check,
  Adding entries, Sorting entries, Ask and the app; an eyebrow-ink heading
  over each group's own list): each section is a 52 px row (`SettingsSection`) with its title
  (an `h3` inside the toggle, so specs and assistive tech name the section by
  it) and a status word from `buildSettingsSummaries`
  (`settings-summary-model.js`: people's names, counts, "Not set up" or "1 to
  check" in butter, "All clear", "Basic model"; read-only, from data the
  section already shows, and no money). A run of closed rows is one rounded
  group; an open section keeps its row (tinted, chevron down) and its body
  unfolds under it as a bordered block, which ends the run (sibling selectors
  in `settings-route.css`, so a row never remounts and focus stays on the
  toggle). The long descriptions are gone from the rows; a section keeps
  what it needs as one muted hint or a folded `MoreDetails` row.
  Apple Pay shortcut: a lead ("Apple Pay capture", set up or not), chips
  (Apple-signed, opens the entry to edit), rows Default account (opens the
  priority list, the same drag and up/down controls), Other currencies go to
  (a native select over the row), How to set it up (4 steps, folded) and More
  shortcut settings (folded), Install Apple Shortcut at the bottom, and under
  it one action row that installs the bank alert shortcut with the same
  connection (DOMAIN.md "Bank Alert"). Ask and
  AI: a lead (who answers Ask, one chip for the credit state), Model and
  Last checked rows, then the existing credit line, month line and actions.
  Payment ways: a person chip and two rows per person. Categories: a row per
  category (bubble and name; no slug or colour code) that opens the editor,
  a 44 px delete, "+ Add category" last. Category matching: attention panels
  in pastel pairs, "How matching works" folded, rule groups folded until
  opened. Balance trust rules: three folded rows, the exceptions as rows.
  Unresolved transfers, Error diagnostics and Recent balance activity: flat
  rows in one group. An account's kind is read in words
  (`settings-account-line.js`), never as the stored value.
- Imports review (`import-file-card.jsx`, `import-preview-row-list.jsx`).
  Lead: the file card (the file's label, "N rows will import" from
  `countRowsToImport`, the same count the commit bar says). Support: the
  dates it covers, "Account mapped" or "Map N accounts", the owner. The
  account is shown once: as the card's subtitle when nothing maps it, and as
  the Account row (`StatementAccountMapping`, a native select laid over a
  Detail row, then "Create account") when the person can map it. A statement
  keeps its card-by-card review and has no file card. On a phone the preview
  rows are flat 56 px rows (description, date and category, the amount in its
  money tone) that open the Edit row sheet: a lead with the description and
  amount typed in place, chips (type, date, owner, what needs a look), Detail
  rows for Type, Category, Account, Owner and Note, and Exclude row (or
  Include row) and Done in the bottom bar. It edits through the same
  handlers as the table, which every wider screen keeps. The commit bar is one
  line on a phone. There is no split nudge: nothing in the app suggests splits
  before a commit, so none is drawn.

### Dialogs and small sheets (`sheet-dialog.jsx`)

Every other dialog, confirmation and small sheet shares one frame,
`SheetDialog` (`src/client/sheet-dialog.jsx`, route CSS `sheet-dialog.css`,
which ships with the code that opens a dialog and never with the first-screen
stylesheet). The caller gives it the copy, a lead, the rows or fields and the
actions; it gives them the layout:

- Phone (and a portrait tablet when a caller passes `asSheet`): the shared
  `EntryMobileSheet` (grab handle, swipe down, "Discard changes?" when
  `isDirty`, lifted above the keyboard) with the title and a round 44 px close
  on top, the lead and rows in the body and a `BottomActions` bar
  (`is-sheet-bar`) at the bottom: Cancel (or a destructive action) at the
  start, the primary action at the end under the thumb. A dialog opened from a
  clickable row keeps React's submit, click and key events inside itself
  (`isolateEvents`), and a sheet nested in a modal Radix dialog opts back in to
  pointer events.
- Wide screen: a centred Radix dialog (520 px, `wide` 720 px) with the same
  head, lead, rows and bar (`is-dialog-bar`, Cancel at the start, primary at
  the end). The first field takes focus, so the close button shows no ring.
- In the new look both take its one sheet frame ("New Look", "Sheets,
  dialogs and buttons"): "close" as a word instead of the round × (on a
  phone the bar's quiet Cancel is the one close, none at the top; on a wide
  screen the word at the top left), the accent button reading Done until something changes, and on
  a phone a creating dialog's first field focused on open.
- Fits the window: every desktop dialog (`.note-dialog-content`) is at most
  `min(86vh, 100dvh - 48px)` tall (a `vh` line first for browsers without
  `dvh`) and centred, so its top is never above the window. In `SheetDialog`
  the head (title and close) and the bar (the actions) stay put and only the
  body between them scrolls (`overflow-y: auto`, `overscroll-behavior:
  contain`, its rows keep their own height); a one-off dialog scrolls as one
  box inside the same cap. Transfer details once scrolled as one box, so
  scrolled down its title went off the top (`docs/audits/dialog-fit/`).
  Guard: `tests/e2e/dialog-fit.spec.js` (1280 x 600 to 1440 x 900, and a
  phone).
- Lead: what the dialog is about (`LeadCard`): the item being deleted, the
  account being edited, the planned item being matched, the month a note
  belongs to. A confirmation uses `ConfirmLead`, a rose bubble with the
  consequence as one line under it (`neutral` for a calm ask such as Archive
  account). Support chips mirror values you can read at a glance (type,
  currency, owner, month, "N linked"). Detail rows (`DetailRow`, `PickerRow`,
  `DateRow`) hold the fields; a one-field dialog (a note, a typed
  confirmation) has the field under the lead.
- Destructive: `tone="danger"` makes the primary button pastel rose with the
  rose ink (`lsd-primary is-danger`, never a saturated red) and Cancel the
  quiet button beside it; a typed confirmation (Reset month, Delete month,
  Empty state) keeps the primary disabled until the words match. Reload app
  data is the same ask in neutral. `DeleteRowButton`
  (`delete-row-button.jsx`) is a popover on a wide screen and this sheet on a
  phone.
- A dialog that must be answered (`dismissible={false}`: Set up this login)
  has no close button and no Cancel, ignores Escape, a tap outside and a
  swipe, and is saved with its one button.
- Converted: Edit category (the lead bubble shows the live icon and colour;
  Slug, Icon and Colour are rows), Transfer details (Done in the bar, Convert
  entry or Break connection apart at the start), Delete entry and Delete
  split, Delete split row, Reset and Delete month, Clear unresolved transfers,
  the row, month and Summary notes (`note-sheet-dialog.jsx`, one
  `MonthNoteDialog` that Summary loads on demand), Match bill or dated payment
  (`month-plan-link-dialog.jsx`), the Settings account, person, category and
  match rule editors, Statement checkpoint (fits a phone), Set up this login,
  Reload app data and Empty state, Restore preview row, Set diagnostic post
  date, "Update connected note?" (Cancel, Save only this and Update both), the
  Month Actions list (a sheet of Detail rows on a phone; the popover stays on
  a wide screen), "I've topped up" and the import progress sheet (Close in
  its bar). The Month plan-row sheet already served Add income source, Add
  monthly budget and Add bill or dated payment on a phone; wide screens keep the inline
  add rows.
- The phone picker sheet (`picker-sheet.jsx`, lazy-loaded by
  `ResponsiveSelect` and the Entries multi-select because both are
  first-screen code) is a bottom sheet with the handle, a 44 px close, the
  options as a scrolling list under the title and Close in its bar (Clear and
  Done for several choices).
- Tests: `tests/e2e/dialogs-lead-support-detail.spec.js` (primary, Cancel,
  destructive confirm, tap targets, hidden money; WebKit and Chromium).

## Motion

Hover, press and first-view motion (owner, 2026-10-20). Transforms,
opacity or a clip only: nothing changes size or moves the layout
(`tests/e2e/hover-and-chart-motion.spec.js` measures layout shift on
Summary while the charts play). Everything that moves sits behind
`prefers-reduced-motion: no-preference`, which is also how tests and the
guide screenshots turn it off (`reducedMotion: "reduce"`); before/after
frames are in `docs/audits/hover-and-chart-motion/`.

- **Rows and cards** (`row-motion.js`, `row-motion.css`, loaded by the lazy
  chunks that use it, never `public/styles.css`): Entries rows, the Entries
  and Splits category lists, Spending mix's list, "Earned vs spent by
  month" rows, Plan vs actual's month cards, the Month plan table rows,
  Splits activity rows and the Imports preview rows on a phone carry
  `motion-row`. Under a mouse or trackpad (`hover: hover` and
  `pointer: fine`) or keyboard focus the row takes a 6% wash of its
  category colour (`--row-tint`, through `paletteColour`) or of the strong
  accent, over its own surface (`--row-base`: the card's colour on a card),
  fading in over 180 ms. Every ink keeps AA on it in every preset and mode
  (`tests/colour-contrast.test.mjs`). On a touch screen there is no hover:
  a press shows the wash while the finger is down, 60 ms late so a scroll
  does not flash rows, and nothing stays after a tap. The wash only
  colours; it never touches money tones or hidden money.
- **Category icons**: under a mouse or trackpad the bubble lifts 1.5 px
  and the glyph makes its category's move once (`data-glyph` from
  `glyphMotion`, 220-240 ms ease-out): Food tilts its fork and knife
  (`tilt`), Travel's plane nudges forward (`fly`), Transport and Taxi slide
  (`drive`), Shopping and Groceries bounce, Bills, Tax and Subscriptions
  shake, Salary, Extra income, Investments and Savings nudge up (`rise`, the
  last two by name), and everything else pops (Spending mix's colour dot
  pops too). Never on touch, never on focus.
- **The month chart** (`earned-spent-chart.css`): it waits at its start
  while off screen (`data-chart-motion="armed"`) and plays once when 30% of
  it is seen: columns grow from the baseline (700 ms, 28 ms apart), the
  solid lines draw on (800 ms), the dashed running totals are revealed left
  to right by a clip (800 ms), and the points pop in (320 ms, staggered),
  ending exactly where a still chart is drawn. Once played, a pointer on a
  column widens it by 18% from its centre and dims the other columns; a
  point grows 30%. All of it stays inside the plot, which clips.
- **The Spending mix donut with icon bubbles** (`spending-mix-bubbles.jsx`,
  `donut-bubbles.css`, `donut-bubbles-model.js`; owner mockup 2026-11-11, on
  Summary and the Month page; Entries and Splits keep the Recharts donut
  below): a thick ring with one arc per category, a bubble just outside each
  of the biggest five slices at the slice's middle angle holding the
  category's own icon in its colour (20% fill) with its whole-number share
  beside it, and one three-dot "N more" bubble for the rest, so labels never
  collide (bubbles too close are pushed along the ring; labels go on the
  outer side). The total sits above the ring in the section (`summary-mix-total`).
  A tap, click or focus on a slice or bubble selects it: the ring's middle
  and the pill under it show name, amount and share (amount hidden with
  money; share stays); the slice is still the category's openable figure
  (hover or tap menu: View entries, Ask about this). The "N more" bubble
  selects the rest and opens the whole list (`SpendingMixList`
  `expanded`). It draws in once on first view through
  `use-first-view-motion.js` (arcs one after another by stroke dash, bubbles
  pop in; `data-donut-motion` armed, playing, done; off for reduced motion).
  The svg holds its place by aspect ratio (420 x 380) and the pill's height is
  reserved while the chunk loads.
- **Marks that draw in** (owner mockup 2026-11-11; `use-first-view-motion.js`):
  one hook, one observer per card or tile, plays once when the card first
  scrolls into view (`data-chart-motion` armed, playing, done; `off` for
  reduced motion, with the final state at once). Only transforms and stroke
  dashes animate, so nothing moves the page; every figure is in the DOM from
  the start and only marks draw; money hidden shows no marks that reveal an
  amount. The tiles' lines and bars grow from their start, Miles' ring fills
  clockwise, Bank fees' bars grow up (`summary-tiles.css`); What changed's
  bars grow from a centre line (`summary-changed.css`); each month tile's
  progress bar fills (`summary-intent-outcome.css`); the month chart's
  columns already grow from the baseline (`earned-spent-chart.css`).
- **New marks** (all from figures the card already reads): the Miles tile's ring
  is the bonus furthest through its cap this cycle (`bonusGauge`, the tile
  rows drop to two to make room); Bank fees' bars are the year's standing fees by
  month (`months` on `bankFeesYear`, from rows already classified), the biggest
  month in the accent colour, none under two months; Tax reliefs rows end in
  the share used as a percent; What changed draws each row's change from a
  centre line, rose to the right for up, mint to the left for down, the
  biggest change taking half the track; each month tile under Months against
  plan has a bar of the share of its plan spent (full at the plan, rose once
  over, none without a plan); a tapped column of the month chart shows a pill
  with its exact figure over the plot (no room of its own).
- **The Entries and Splits donut** (`donut-motion.css`, `spending-mix-recharts.jsx`):
  it waits hidden until half of it is seen, then sweeps in clockwise from
  the top (a turning wedge clip on the ring's own layer, 720 ms, so the
  slices arrive one after another), and the labels and the total fade in
  after it; at rest there is no clip. The clip never covers the slices'
  clear targets, so a pointer or a tap reaches a slice while it plays.
  Once played, a pointer on a slice redraws it in its own colour 4.5%
  larger from the centre.

## Openable Figures

Owner principle (2026-10-14, AGENTS.md "Frontend guidance"): on a card,
every figure or statement that has money behind it is quietly openable, so
the person can dig in. It is not a button and does not shout "click me":
the text stays as it is; on hover or keyboard focus (and while its menu is
open) it gains a soft underline and a small chevron after it; on a phone a
tap opens it. The menu is small and in the page, under the figure, with
only the places that apply:

- View entries: Entries narrowed to exactly the money behind the figure,
  over the figure's whole period (a Summary range lists every month of it)
  and in the page's view and scope, so the total Entries leads with is the
  figure, to the cent (`tests/openable-figures.test.mjs` proves it for
  every figure kind, view and scope on the real Worker). The rule is the
  figure's own (`src/domain/money-figures.ts`, DOMAIN.md "Money figure",
  the URL's `entry_figure`): Invested is the Investments category plus the
  transfers into investment accounts less the transfers out, through the
  same `splitMoneyUse` the card used.
- Open plan: the Month page's plan for the period's last month ("Open May
  2026 plan" on a range), at its income part for income figures
  (`#month-plan-income`) or at the plan (`#month-plan`); `use-hash-target.js`
  scrolls there once the page has drawn it. Only figures with a plan line
  offer it (Plan mode, plan figures, money jobs, Month plan rows).
- Open Splits: the group, at its list (`#splits-activity`), for a split
  balance.
- Ask about this: Ask with the question asked and answered at once, as
  before (the Ask page on a phone, the Ask panel beside the page on a
  wider screen). The question never holds an amount; with money hidden the
  spending questions a figure picks by which side of its plan or of income
  it fell become the neutral one ("How did my spending compare with the
  plan in …?"). A category asks "How much did I spend on Groceries in …?",
  a balance "Who owes whom?".

How it is built. A figure carries `data-fig` (what it is: a money figure,
`category`, `plan` or `splits`), and where needed `data-fig-arg` (the
category or the group), `data-fig-ids` (a Month plan row's entries),
`data-fig-plan` (its part of the plan), `data-fig-ask` (its question when
not its own) and `data-fig-note` (a line that explains it, first in the
menu: Not planned yet's old popover). The period is `data-fig-period`
("YYYY-MM:YYYY-MM") on the figure or a parent (the lead group, a month's
card or row); without one it is the page's month. A text figure is
`role="button"` with `tabIndex=0`; parts and rows that are buttons already
stay buttons. One listener in the shell (App.jsx, captured on `document`,
so the row or card around a figure does not act too) takes a tap, a click,
Enter or Space on a `[data-fig]`, loads `figure-menu.js` with a dynamic
import on first use and toggles the menu. The menu is a few DOM nodes the
module draws itself (no React, so its chunk adds no first-screen file),
titled with what it is, first and in bold: a category's colour dot and name
(a Spending mix slice or row, a plan row's category, a Top spending chip),
otherwise the figure's name and period ("Invested · Jun 2025 – May 2026";
`title` in `figureMenu`, `data-fig-name` for a split balance's group). A long
name wraps to two lines. Hidden money keeps the title (no amount is in it).
While a category's menu is open its list row (`data-fig-row`) is marked
(`is-figure-open`) and scrolled into view, never so far that the slice leaves
the screen. The menu is placed under the figure inside the 16 px gutters (above it when there is no
room), each choice a 44 px pill; its first choice takes the focus, Escape
closes it and gives the figure its focus back, a press outside, Back or a
resize closes it, and the figure has `aria-expanded` while it is open. A
choice sends `monies:money-action` (`{ entries: location }` or
`{ askText }`) and the shell navigates. What the menu offers is pure data
(`figure-menu-model.js`, `figureMenu`), tested without a page; the words
are `copy/figure-copy.js`. The first screen carries only the attributes and
the listener (`check:bundle`; Plan vs actual moved to a lazy chunk to
make room).

Where: the Summary and Month lead in Plan and Simple (Spent and its plan,
the plan line, Earned and Spent in Simple, every savings bar part, legend
line and the sentence, the money jobs, the Income and Saved pills or
columns, Not planned yet), Simple's Daily spend and Top spending, Intent vs
Outcome, Earned vs spent, Spending mix (each slice and each row's `›`), the Month
plan rows' actuals, the Entries lead and pills, the Splits lead's balance
and the open group's strip tile (another tile still opens its group), and
every amount on Subscriptions and bills (its two totals, each row's last
charge and 12 months, both prices of "Went up": `data-fig="spent"` with the
exact `data-fig-ids` the server named, the `repeating` figure in
`money-figures.ts`; Ask about this asks "Is Netflix more than usual
in …?", Ask's usual question).
Hidden money: the same menu, no amount in any label. A text figure is the
text itself, like a link in a sentence: it is not held to the 44 px rule,
its row or card is.

One figure cannot be shown as it is: a Month budget line whose refunds are
more than its spending reads $0 actual (it never goes below zero), while
its entries add up to the refund below zero. Daily spend is an average, so
View entries shows the spending it divides.

## Investments over time and Tax reliefs

Two Summary cards (owner-approved, 2026-11-10; DOMAIN.md "Investments Over
Time" and "Tax Relief"), under Subscriptions and bills. Both are lazy code in
Spending mix's chunk (`investments-card.jsx`, `tax-reliefs-card.jsx`,
`summary-cards.css`, words in `copy/summary-cards-copy.js`), registered in
`summary-panel.jsx` beside Subscriptions and bills and rendered only once the
top summary is usable (`cardsUsable`). Each reads its own API
(`GET /api/investments-over-time`, `GET /api/tax-reliefs`, `?view=`) through
`fetchRequiredQuery` into the query cache (`use-summary-card-query.js`,
`queryKeys.investmentsOverTime` and `taxReliefs`) and reads again after a save
that invalidates a page. A failed read, or nothing to show, shows nothing.

- Investments: four figures (Worth on the latest statements, You put in since
  Jan, Grew by in the money tone, Paid out), the chart (worth points at
  statement months only, no line across a gap, a stepped sky line for money
  put in) and one row per account in the person's colour. Compact on a phone
  with "Tap for each account".
- Tax reliefs: a person block per person in their colour with a bar for each
  relief, the room left ("$4,300 more would still count this year."), "Full
  limit reached.", gifts "counted 2½ times, so $1,250 off your income", the
  pill "N days left, until 31 Dec" (the tile's chip is just "N days left") and the IRAS footnote. Never tax saved.
- Figures: both cards count whole amounts, so `data-fig-view="household"`.
  Put in opens as `invested`/`took_out`, each relief amount as `outflow`,
  narrowed to its ids; worth, grew by and paid out open the statements.
  Hidden money hides the bars and room left.
- The December To do is a Reminder card in Ask (kind `tax_relief`, butter
  tone, Later and "Not for this year"), opens Summary.

## What changed card

A Summary card between Money insights and Subscriptions and bills, registered
for Arrange Summary as `changed` and so movable and hideable (owner
decision 2026-11-10; DOMAIN.md "What Changed Card"; `summary-changed-section.jsx`,
words in `copy/summary-changed-copy.js`).

- Loading: it rides in Spending mix's lazy chunk (a chunk of its own added
  two first-screen files); `useSummaryCardQuery` reads
  `GET /api/summary-changed?view=&scope=` through `fetchRequiredQuery` once
  the top summary is usable, only when the Summary range ends in the
  current month. No answer, nothing to compare or a failed read shows no card.
- Desktop and phone share one block: the title, "November so far, against
  the same days of October.", then one row per category: its name, a
  "more than usual" chip (the butter tone), "up $240" or "down $150", and
  "$610 so far" and "$370 at this point last month", each an openable figure
  (`data-fig="spent"` with exact ids and its own month). A tap on the row
  (or its name) opens "Shops behind it": each shop, "up $90" and its "so far"
  figure. On a phone the first 3 rows show, then "Show all N" with a down
  chevron, and "Show fewer" (chevron up) folds them again: Spending mix's
  fold look (`.summary-mix-more`), owner request 2026-11-18.
- Beside another card (owner request, 2026-11-18; "Summary first card
  row"): as many whole rows as fit the content height of the card(s) on its
  grid row, at least 3, and "Show all N" only while some are left out.
- Quiet: one line, "Nothing has moved much so far this month."
- Hidden money: names only, A to Z, no amounts, no up or down, no mark.
- Colours: tokens only; money is not toned (it lists what moved).
- On the Month page (2026-11-14): the same card, unchanged, in Month's grid
  between Money insights and Spending mix (`data-month-card="changed"`), only
  when the month viewed is the month in progress (the rule Summary uses for its
  range). Its code is a lazy import of Spending mix's chunk (which the Month route already loads; a chunk of its own added two first-screen files, check:bundle); it reads its
  own `GET /api/summary-changed` once the page is usable, so the Month page
  response is unchanged. Any other month, or nothing to compare, leaves an empty
  slot that takes no room. Proof: `tests/e2e/summary-leftovers.spec.js`.

## Month wrap-up

A Month page card (owner go-ahead 2026-11-14, no mockup; DOMAIN.md "Month
Wrap-up"; `month-wrap-up-section.jsx`, `month-wrap-up-model.js`,
`month-wrap-up.css`, words in `copy/month-wrap-up-copy.js`, head in
`MONTH_CARD_TITLES.wrapUp`).

- Place: in Month's grid after Money insights, before What changed and
  Spending mix (`data-month-card="wrapUp"`, `id="month-wrap-up"`). An empty
  slot takes no room. No navigation item, banner or notification; the month
  checklist reminder in Ask ("Open September") lands on it
  (`#month-wrap-up`).
- Loading: rides Spending mix's lazy chunk; `useSummaryCardQuery` reads
  `GET /api/month-wrap-up?view=&scope=&month=` through `fetchRequiredQuery`
  once the page is usable, only for a month that can be wrapped up and has
  entries. A failed read shows nothing.
- Head: "Wrap up", "October: 2 of 4 checks done" (the four blockers of
  DOMAIN.md "Done Month" only). Then a What changed box
  (the 3 biggest rows: name, "down $450.00", the month's amount as a
  `spent` figure; "Against September"; "See all" mounts the What changed card
  for that month and scrolls to it). Then one row per check: a dashed circle
  in the accent and one action while something is left, a quiet tick in
  plain ink when done (not hidden). Over plan and the monthly note are
  information: no mark, a muted label, their action kept (`is-info`). A
  statement not out from the bank yet is named with no action. On a phone the
  action sits under the words (44 px target).
- Done (`wrapUp.done`, `month-done.ts`): one line, a tick and "October is
  wrapped up", with no visit needed; under it, only the information still
  worth saying (over plan, a note not written) as info rows. The month in
  progress is never done.
- Colours: tokens only; money tones as text (a debt or over plan rose, owed
  to you mint, the household's "Tim owes Joyce" plain).
- Hidden money: counts and names only, What changed A to Z, no tone, never
  who owes whom ("2 to settle").
- Proof: `tests/e2e/month-wrap-up.spec.js` (390 and 1440, and the phone fit
  check at 320x568, 375x557 and 390x844 on the heavy household).

## Miles and cashback

A Summary card (owner-approved, 2026-11-10; DOMAIN.md "Card Reward Rule"),
registered as `miles`, last in the usual order so nothing under it moves when it
loads (`SUMMARY_CARD_IDS`,
`cardBody`, `NAMES`). Lazy code in Spending mix's chunk
(`card-rewards-section.jsx`, `card-rewards-section.css`,
`card-rewards-model.js`, words in `copy/card-rewards-copy.js`), read once the
top summary is usable (`use-card-rewards.js`, `queryKeys.cardRewards`).

- Totals ("Miles so far", "Cashback so far", kept apart, never converted),
  then each card with what it earned this month (or since its statement day), a
  bonus-cap bar ("$620 of $1,000 bonus spending"), "Used up until 1 Dec", then
  "Best card now" per top category, "Bonus caps" notices and "Looking back" over
  the last 3 whole months. A line says it is an estimate and the card
  statement's points are the final word. With the household pooled (the
  default) the household is one picture with an owner chip per card; each
  person's own cards shows one picture per person. Compact on a phone: the first
  three cards and "Show every card".
- Every spend figure is `data-fig="spent"` with its entry ids and
  `data-fig-view="household"` (a bank pays on the whole charge); View entries
  equals it to the cent (`cardRewardSpendFigureMinor`). Miles open the spending
  that earned them.
- Settings > Cards and rewards: the "Suggest cards from" choice, then one row
  per credit card that opens its rules (unit, usual rate, bonuses with the one
  category list, how it was paid, rate, cap, cycle, exclusions, minimum), Save,
  "Reset to the usual rules" and Undo on the notice. Existing Settings row,
  sheet and field patterns only.

## Subscriptions and bills

A Summary card under Money insights (owner decision D1, 2026-11-10;
DOMAIN.md "Repeating Charge"): one list of every charge that comes back
every month, every 3 or 6 months, or every year, in any category except
transfers, Investments and Savings (D2), found by the fixed rules in
`src/domain/repeating-charges.ts` or said by hand on an entry (owner
decision, 2026-12-02: "Category says what the money is for. Repeating says
how it behaves").

- One answer (owner decision, 2026-12-02): Money insights' "Subscriptions
  and bills came to $X in May" is this card's own figure for that month:
  `GET /api/repeating-charges` carries `months` (each month from the one
  before the card's year to its focus month with a listed charge: amount and
  entry ids, `repeatingMonthTotal`, the same rule as the focus total), and
  `use-repeating-charges.js` hands each answer to the lazy insights module
  (`keepRepeatingMonths`), whose `onCard` makes the first screen's
  `useSummaryInsights` build the insights again. No read of its own, no
  category name; silent until the answer arrives and for a month it does not
  cover; it opens exactly those entries.
- Loading: `subscriptions-section.jsx` is its own lazy chunk; Summary
  renders it only once the top summary is usable (`cardsUsable`, App.jsx's
  `summaryCardsUsable`), and `use-repeating-charges.js` reads
  `GET /api/repeating-charges?view=&scope=` through the shell's
  `fetchRequiredQuery` into the query cache (`queryKeys.repeatingCharges`).
  A save that invalidates a page reads it again. Until the answer arrives a
  reserve (`.subs-reserve`, first-screen CSS) holds its place; a household
  with nothing repeating shows no card. A failed read shows nothing.
- Desktop: the title and one line, two totals ("In October", "Last 12
  months"), "All N · Sorted by cost over 12 months", then a row per charge:
  its category icon, name, chips ("Went up: $38.90 → $42.90 in Sep" in the
  butter tone, "Changes each month", "Not seen since Aug" dashed), the
  line "Insurance · monthly, around the 1st · UOB One • Tim", its usual
  amount ("a month", "a year" or "last one" for a bill that changes) and
  its 12 months. A charge not seen lately is muted on the neutral wash.
  Folds at the end: "N stopped", "N more might repeat" and (with choices)
  "N taken off the list".
- Phone: the four rows most worth a look (went up or not seen lately
  first, then the costliest) with the shorter line ("Monthly · around the
  1st"), no 12 months column, and "See all N ›", which lists the rest in
  place. (The design's sheet for "See all" is a later step.)
- Colours: tokens only; money is never toned here (it is what was paid,
  not over or under anything). Hidden money shows `••••` and "Went up in
  Sep" without its amounts.
- Choices: a row (its name is a button, "Netflix: details and choices";
  a tap on its amounts opens their figure menu instead) opens
  `subscriptions-charge-dialog.jsx` (lazy, `SheetDialog`: a sheet on a
  phone, a small dialog on a wider screen) with Usually, Went up, Last 12
  months, Comes and Paid from, "Found N months in a row in your entries.",
  and Keep it on the list, Rename and Not a subscription or bill (Show again
  for one taken off). A choice saves through `POST
  /api/repeating-charges/choice`, reads the list again through
  `runBackgroundRefresh`, and leaves a line in the card ("Taken off the
  list", "Kept on the list", "Back on the list", "Renamed") with Undo
  ("Undone" after it). The intro says "Tap one to keep it, rename it or take
  it off the list."
- Coming up: two tabs under the totals, "All N" and "Coming up". Coming up
  lists the next 30 days by week ("This week" to Sunday, "Next week",
  "Later"), each row "Usually around 14 Nov" with its last amount ("last
  one") or, for a bill that changes, the range of its last 3 ("last 3").
  These amounts are not figures (nothing has happened yet). Above the list,
  in the plan (sky) tone, the 30 days' total under the "If this keeps up"
  rule: "About $500 to $540 by 10 Dec, if they come as usual" (one amount
  when every bill is fixed, rounded to its step: `roundRange` in `pace.ts`). A phone shows the first five and "3 more by 10 Dec ›". Nothing due:
  "Nothing is due to come in the next 30 days." (`buildComingUp` in
  `subscriptions-model.js`, `upcomingCharges` in the engine.)
- Code: the card rides in Spending mix's lazy chunk (`spending-mix-section`
  re-exports it); a chunk of its own made the bundler move React into a new
  first-screen file. While its answer loads, Summary reserves the height it
  had last time on this device (`monies-map:subs-card-height`), none the
  first time, so nothing under it moves.
- Model: `subscriptions-model.js` (pure): totals are the sums of the listed
  and stopped series the server named, never of might-repeat or taken-off
  ones.
- Rhythms (2026-12-02): a row's amount says "a month", "every 3 months",
  "every 6 months" or "a year"; its line "Bills · every 3 months, around 2
  Jan" (phone: "Every 3 months · around 2 Jan"); the wide card's bar adds
  "Every 3 or 6 months" (a token mix of the sky and plum pastels) beside
  Monthly, Changes each month and Yearly. A series of one amount inside a
  busy payee shows that amount after its name ("Apple Itunes $4.48"),
  hidden with the rest of the money.
- Said by hand: the sheet of a series said by hand adds a Repeats row
  ("Every 3 months, until Jun 2027"), its note reads "You said this repeats
  every 3 months.", and its way off the list is "It doesn't repeat" (the
  mark goes; Undo puts it back) instead of "Not a subscription or bill".
- Opened from an entry (Entries' "Repeats" row on an expense's card, or
  the quiet repeat mark on a row in a listed series): the same sheet
  (`RepeatsSheet`, exported from Spending mix's chunk so Entries adds no
  chunk to the first screen's list) shows the details when the charge is
  on the list, then How often (Every month, Every 3 months, Every 6 months,
  Every year: a picker sheet on a phone, the row's own select on a wider
  screen) and Ends (No end date, or a month up to three years on), Save,
  and "It doesn't repeat" once it was said by hand. Not on the list yet,
  its title is the entry's description and its note "It will show in
  Subscriptions and bills." The Entries row's mark is a 12px repeat icon in
  the muted ink, no words, with a finger-sized target and the name "Netflix
  repeats: details".

### Moving the old subscription categories

Stage 3 of "Category says what the money is for. Repeating says how it
behaves. Only categories get a budget." (owner decision, 2026-12-02;
DOMAIN.md "Repeating Charge", "Moving the old subscription categories").
New installs and the demo households have no monthly or yearly
subscription category: "Apps and software" (`cat-apps-software`, the old
monthly one's colour `#E96A7A`, the `receipt` icon) and the real homes in
`category-match-defaults.ts` take their charges. The cold-start seed adds
Apps and software to an existing household like any missing default; it
never moves anything.

A household that still has either old category (production) sees a panel at
the top of Settings > Categories, and nothing moves until it confirms:

- Code: `retired-categories-panel.jsx` is a lazy chunk the Settings route
  imports only while either old category is in the household's categories
  (and keeps for the visit, so its "Moved" line stays); its copy is
  `copy/retired-categories-copy.js`, which never names the old categories:
  their names come from the household's own data. The arithmetic is
  `src/domain/retired-subscription-categories.ts` (pure: `guessHome`,
  `planRetiredMove`, `splitByWeights`, `moveFingerprint`), shared by the
  panel's preview and the server's write. Reads and the write are
  `app-repository-retired-categories.ts` behind `GET`/`POST
  /api/categories/retired-move` (`src/server/retired-categories-route.ts`).
- Look: the sky attention panel of "Past entries your rules now match" (the
  same `settings-attention-panel`, head, chip and hint), a paper block of
  one row per payee ("Netflix Com · 3 entries", value the destination) that
  opens the one category list (`PickerRow` with `categoryPick`), a folded
  "Your plan in N months" (`MoreDetails`) listing each month's Now and After
  planned amounts by category, and a quiet "Move N entries" that opens a
  neutral confirm sheet (`SheetDialog`, `ConfirmLead`). After the move the
  panel is one line: "Moved N entries. … are gone."
- Rules: a payee's suggestion is its home by name (`guessHome`), else Apps
  and software. A plan line matched to charges follows them whole, to where
  most of their money goes; any other line splits by how its month's
  charges move (the line's person's own, else the household's), to the
  cent; a month with a line and no charges goes to Apps and software. Money
  is plain ink (`money()`, hidden with the totals), never toned.
- Confirm: the server re-reads, refuses a stale proposal (409, nothing
  written: the fingerprint of every entry in the old categories and every
  plan line, plus a guard statement in the batch), then one batch moves
  entries, Splits records, transfer purposes, transfer links' saved
  category, plan lines (a split line keeps its id for the first part, the
  rest are copies with their shares), matching rules, Ask habits (the table
  may be missing), plan matching hints, old monthly budgets, drops rule
  suggestions, removes both categories, and writes an audit event and month
  refresh markers. There is no Undo: the confirm sheet says it cannot be
  undone in one tap and that any entry's category can still be changed by
  hand. A card's reward rules that name an old category (a bonus's
  categories, the ones it leaves out, the ones that earn nothing) name Apps
  and software instead (`moveRewardRuleNames`; a rule covers a category as a
  whole and cannot follow each charge), only if unchanged since read, and
  the panel says so per card. On a phone each shop's row wraps: the shop and
  its count on one line, where it goes on the next
  (`.settings-retired-move-payees`), so no category name is cut short.

## Arrange Summary

Each person can move and hide the cards under the top summary (owner
decisions D1 and D5, 2026-11-10). The top summary always stays first and is
not one of them; Money insights can be moved but never hidden, so a To do
is never out of sight.

- Cards (`summary-card-order.js`): `insights`, `subs` (Subscriptions and
  bills), `investments` (Investments), `taxreliefs` (Tax reliefs), `mix` (Spending mix), `plan` (Plan vs actual, or Earned vs spent
  in Simple) and `accounts` (Accounts), in that usual
  order. Spending mix and the month-by-month card sit side by side when they
  are next to each other (either order); otherwise each takes the width. A
  hidden card is not drawn and reads nothing (Subscriptions and bills makes
  no request).
- Stored as one string, "insights,mix,subs,plan,-accounts" (a leading "-"
  hides): per login in the existing viewer preferences row (POST
  `/api/viewer-preferences/summary-cards`, the app shell's `summaryCards`,
  only when changed), on the device without one (`createPreferenceStore`).
  Reading drops unknown ids and puts a card it does not name back in its
  usual place; Reset saves null.
- Editor (`summary-card-editor.jsx`, lazy): opened from a quiet "Arrange
  cards" (desktop) or "Edit cards" (phone) link at the end of Summary, a
  `SheetDialog` with a row per card (its name and what it shows; a tap on
  the name shows or hides it), Shown or Hidden, and Up and Down 44 px
  buttons (the first card's Up and the last card's Down are greyed out). A
  move is announced to screen readers. Nothing is saved until Done; Cancel,
  Escape or the close button leave it as it was. (Deviation from the design:
  Up and Down on every screen instead of dragging on desktop, and no
  Settings row yet.)
- Registering a card: three one-line additions (the id in
  `SUMMARY_CARD_IDS`, the body in the panel's `cardBody`, the name in the
  editor's `NAMES`), enforced by `tests/summary-card-registry.test.mjs`,
  which fails for a card that exists but is not registered or is drawn
  outside the registered list. `subs` holds Coming up and Bank fees; the
  Summary lead's "more than usual so far" line is part of the top summary
  and Money insights, not a card. Owner decision D5 stands: Money insights
  is movable but never hideable.

## Summary dashboard layout

Owner request, 2026-11-11 ("a lot of unutilised space ... too much at one
glance ... not a dashboard feel"); mockup `Main.dc.html` and `Phone.dc.html`
in the review artifact. Phase 1 is layout only: no new cards, no behaviour
change.

- **One grid.** The lead (spent, earned, kept) and the registered cards are
  items of `.summary-grid` (`summary-body.css`), in the person's order. The
  page's own width decides, through the `shell` container (so a docked Ask
  panel narrows the grid the same way): a phone is one column; from a 724px
  page (760px window) two columns; from a 1,064px page (1,100px window) twelve
  columns with the 16px gap. On Summary the page is up to 1,400px wide
  (`body[data-summary-dashboard] .shell`); every other page keeps 1,200px.
- **Registry, not CSS, owns the spans.** `SUMMARY_CARD_LAYOUT`
  (`summary-card-order.js`) gives each card a default `span` of 12 (4, 6, 8 or
  12), a `minWidth` (a test checks the span is wide enough at 1,064px) and a
  `tile` slot. Usual order and spans: lead 8 + Money insights 4; Intent vs
  Outcome (with the Earned vs spent chart and its pace sentence) 8 + What
  changed this month 4; Spending mix 6 + Subscriptions and bills 6; Miles and
  cashback 6 + Investments 6; Tax reliefs 6 + Accounts 6.
  The lead takes 8 when the first shown card is 4 wide, else the row.
- **Order stays predictable.** Rows fill left to right in the person's order,
  never out of it (no `grid-auto-flow: dense`). `packSummarySpans` grows the
  last card of a row that does not fill it, so hiding a card leaves no hole and
  a moved card keeps its default span until its row asks it to grow. It is
  worked out for 12 and for 2 columns and handed to the CSS as `--s12` and
  `--s2`. A card with no body (What changed outside the month in progress)
  takes no place; a slot that renders nothing (Investments with no data) is
  `display: none`, which can leave a short row.
- **A glance, opened in place.** Plan vs actual shows the latest 6 months
  as small tiles (month, spent, how far over or under plan, in the money
  tones; each opens its month) and **Open the details**, which opens the full
  month cards (the existing Details row pattern, kept in memory only). A link
  to `#month-YYYY-MM` opens them at once. The accounts card shows its first 3
  rows and **Show all N ›**. Subscriptions and bills, What changed
  and Miles and cashback always use their short (phone) form with their own
  Show all (`useCompactSummaryCard`), because on the grid they are a third of
  the page.
- **Summary first card row** (owner request, 2026-11-18: the row was too
  tall to reach the cards below). Earned vs spent's month list
  (`summary-earned-spent.js`) starts with the newest 3 months; the rest stay
  in the page with `hidden` (the chart's month marks still find them) and
  "Show all N" with a down chevron (Spending mix's fold look,
  `.summary-mix-more`: centred, bold, accent ink; owner request 2026-11-18,
  shared with What changed's fold; a button with `aria-expanded`) opens
  them, focus moving to the first month that appeared; "Show fewer", the
  chevron turned up, folds them. The chevron is drawn inline in the lazy
  chunk, so the first screen gains no icon. Folded on every visit;
  no control at 3 months or fewer. What changed (`useRowFit` in
  `summary-changed-section.jsx`), when a ResizeObserver finds another card on
  its grid row, shows as many whole rows as fit that card's content height
  (at least 3) and sets its own height to it (`height: auto`, `min-height`),
  so the bottoms line up; the rows left out are drawn unseen out of the flow
  (`.chg-spare`, `inert`) only to be measured. While anything on the row is
  open (`aria-expanded="true"`) it keeps its count and height, so the month
  list opening never stretches it. Alone on its row (phone, stacked tablet,
  Month wrap-up) it keeps the first 3. Both parts are in lazy chunks: the
  first screen only hands `useState` to the month list.
- **Impact at a glance.** The lead's spent figure is about 56px on a wide
  page (2.6rem on a phone) and "$x over plan" or "$x under plan" is a chip in
  its money tone's own fill and ink (`.summary-lead-slot`, so Month's lead is
  untouched); What changed's up and down figures are 1.1rem. No new colours
  and no new wording: every chip is an existing deterministic fact.
- **Spending mix** (`dashboard` prop): half the row; the total above the
  ring (dots when money is hidden), then the icon-bubble donut (see "Motion"),
  the whole svg up to 460px wide, about 354px on a phone with the legend under
  it. The legend (a colour dot, the name, amount and share, the existing rows)
  goes beside the donut from a 760px card and under it below that.
- **Change notes** (owner, 2026-11-11; rules in `docs/money-insights-copy.md`
  "Change notes under a big number"): a one-line note under a big figure, the
  arrow and whole percent in the money tone (spending up rose, down mint,
  growth mint) and quiet words after it, only where the card already has the
  two figures. Spending mix's total carries one ("▼ 6% vs the 6 months
  before"): the range's complete months against the same number of months
  straight before them, from the stored month totals the Summary page loads
  anyway (`spendChange`, `summary-spend-change.ts`; the month in progress is
  left out of both sides and the note says "(full months only)"). It is left
  out without that history, on an earlier total under $100, under a whole
  percent, and with money hidden. 2026-11-14: the lead card (under the Spent
  figure), Subscriptions and bills, Miles and cashback and Bank fees carry the
  same note, each from a figure its card now reads (see
  `docs/money-insights-copy.md` "Change notes under a big number" for the four
  rules); a card with nothing to compare shows nothing.
- **Subscriptions and bills** on a wide page (1,064px and up): half the row;
  the month's total is the headline (3.25rem), under it a "price rise" chip
  and a "Next: name amount on date" chip (no amount with money hidden), one
  bar of the 12 months' cost by kind (monthly, changes each month, yearly:
  sky, butter and lavender; not shown with money hidden) and the 8 charges
  most worth a look in two columns. Narrower, 4 charges and See all. The tabs,
  Coming up, the choices dialog and the stopped, might-repeat and taken-off
  folds are unchanged (the folds show once the list is not cut short).
- Kept: the layout-shift guard (reserved heights), money hidden, colour presets
  and dark mode, the first-screen budgets, openable figures and the card
  spacing block below.

## Summary tiles

Owner decision, 2026-11-11 (the approved tile mockup; phase 2 of "Summary
dashboard layout"). A tile is a compact glance at a card, built from the data
the card already reads (the same queries, no new read, nothing on the first
screen: the tiles ride in Spending mix's lazy chunk) and opening the whole
card in a dialog or sheet.

- **Which cards.** Coming up, Investments, Miles and cashback, Tax reliefs and
  Bank fees are tiles at every width; Subscriptions and bills is its
  big card on a desktop (1,100px and up) and a tile below it. Coming up and
  Bank fees are registered cards of their own (`tileOnly`: their card form is
  the sheet; Coming up opens Subscriptions and bills on its Coming up tab,
  Bank fees opens a new small card from the page's own `bankFeesYear`, in
  kinds). **Splits** (2026-11-14) is a registered tile-only card too: who owes
  whom right now, from the page's own `splitBalances` (one small row per split
  group that has been used, grouped in SQL by `pages/summary-split-balances.ts`
  with the Splits page's own open-balance rule, no list copy, left out when no
  group was used so the tile is not drawn). The headline is the biggest
  balance in its group's own currency with a chip for who owes whom in the
  Splits page's words ("Serene owes you", "You owe Serene", and for the
  household both names, "Serene owes Ethan", read from the first person's
  side with `between` and no tone of its own (2026-12-18; it said "Net
  balance"); mint when owed to you, rose for a debt, sky for the
  household; hidden money drops the chip, so no words say who owes whom), the rows are the groups, and an all-settled household reads
  "Settled up". The card it opens lists each group; its amount is an openable
  figure (`data-fig="splits"`: Open Splits at that group, and Ask about this).
  Hidden money keeps the group names only.
- **Registry.** `SUMMARY_CARD_LAYOUT[id].tile` is `{ on: "always" | "phone",
  tileOnly? }`; a card without a tile says `noTile: true` and the registry
  test needs one or the other. Arrange cards moves or hides a card and its
  tile as one entry; a hidden card's tile and its `#summary-<id>` link do
  nothing. `showsAsTile(id, isDesktop)` decides the form.
- **Layout.** Consecutive tiles form one full-width block of the grid: 3
  across from a 1,064px page, 2 across below it, each 284px tall (at least 256px
  below, growing with its content; two tiles in a row share the taller height).
  A tile that has nothing to show is not drawn; a reserve of 256px holds its
  place while its chunk loads (layout-shift guard).
- **A tile** is one button: title and "Open ›", a headline (44px on a desktop; see "Summary phone type
  scale"), one status
  chip (mint, rose, butter or sky, from the pastel tokens), a few rows and a
  small mark (a line, a by-kind bar, week bars or progress bars). The models
  are `summary-tiles-model.js` (tested with negatives); `summary-tiles.jsx`
  only draws them. A change note ("▲ 2% since Jan", the arrow and percent in
  the money tone, the rest quiet) shows only where the card has both figures:
  Investments' growth against its starting worth; Subscriptions, Miles and
  Bank fees (2026-11-14) against the month before, with Spending mix's helper
  and words (see "Change notes").
- **Hidden money.** A tile keeps its title and its row names and drops every
  amount, direction, chip and mark (and the change note).
- **Opening.** The existing dialog frame (`SheetDialog`): a bottom sheet on a
  phone, a centred dialog on a desktop, Esc, swipe down and the 44px close
  button close it, focus is trapped and returns to the tile. The URL gets
  `#summary-<card>` (a push, so Back closes it; a link with the hash opens it;
  a hidden or unknown card's hash opens nothing). In-place expansion is not
  used (it would shift the page). A figure inside the dialog opens its menu
  inside the dialog (`figure-menu.js`), which a modal dialog needs.

## Summary card titles

Owner decision, 2026-11-11 ("Can the cards be more uniformed in terms of
titles?"). Every Summary card has a TITLE, a short name for what the card is
(sentence case, no "The", no time word), and ONE quiet SUBTITLE line under it
for the period or basis. All of them are in one list,
`src/client/copy/summary-card-titles.js` (`cardTitle(id)`, `cardSubtitle(id,
context)`), read by the desktop card, the tile, the sheet or dialog a tile
opens (its title; the subtitle is its description), the Arrange cards row
(name and description) and the aria labels. A rename is a one-line edit
there. A subtitle may carry live words (months, a year) from data the card
already has, so each is a small function; with no data (Arrange cards) it
drops them ("By month").

| Card | Title | Subtitle |
|---|---|---|
| `insights` | Money insights | Needs a look, and went well |
| `plan` | Plan vs actual (Simple: Earned vs spent) | By month, Dec 2025 to Nov 2026 |
| `changed` | What changed | November so far, against the same days of October |
| `mix` | Spending mix | By category, Dec 2025 to Nov 2026 |
| `subs` | Subscriptions and bills | A month |
| `coming` | Coming up | Next 30 days |
| `investments` | Investments | On the latest statements |
| `miles` | Miles and cashback | This month, estimate |
| `taxreliefs` | Tax reliefs | For 2026 |
| `bankfees` | Bank fees | This year |
| `splits` | Splits | Who owes whom right now |
| `accounts` | Accounts | Balances on the latest statements |

- One head: `summary-card-head.jsx` (`CardHead`: the title, the subtitle and
  an optional action at the top right such as Open, a chip, a figure or Show
  list). Styled once in `summary-body.css` (title 1rem bold; subtitle 0.8125rem
  muted, 4px under it). The Simple month list is drawn without React, so it
  writes the same markup by hand. The Money insights card wears the same head
  on Summary and on Month (the audience, "Joyce's", is no longer in its
  label: the page head already says who is viewed); Entries and Splits keep
  their eyebrow.
- A tile's subtitle is the card's, on one line under its title; a narrow tile
  cuts it with an ellipsis, never a second wording. An extra sentence that
  says something the subtitle does not (the tax filing year, "less any they
  refunded", what a subscription is) stays as a quiet note under the head.
- The Coming up sheet wears Coming up's title and subtitle, not Subscriptions
  and bills'.
- Month's Spending mix has the same title and subtitle with its one month
  ("By category, Oct 2025"); see "Month cards".
- "Intent vs Outcome" is a retired name (`retired-names.ts`): jargon. The
  other old names (What changed this month, Tax reliefs this year, Bank fees
  this year, Earned vs spent by month, Investments over time) are plain
  phrases used elsewhere (Money insights lines, DOMAIN terms), so they are not
  retired. `Wallets in view` now points to "Accounts".
- Proof: `tests/summary-card-titles.test.mjs` (every registered card has both;
  no "The", no period word at the end; the owner's list word for word) and
  `tests/e2e/summary-card-titles.spec.js` (phone and desktop: same computed
  title and subtitle sizes on every card, tile and sheet share a title).

## Month cards

Owner report, 2026-11-13 ("The month view doesn't get the new cards"): the
Month page (a month picked in the Summary tab) wears the Summary dashboard's
design with the cards it already had; no card or data was added.

- Its cards sit in Summary's grid and slots (`.summary-grid` and
  `.summary-card-slot`, `summary-body.css`), one column at every width, with
  `data-month-card`: Money insights, Spending mix, Money in (Simple), then
  after the plan Monthly note and Accounts (side by side on a wide page).
  The grid owns the 16px between cards; Month's own rules touch only block
  margins, because a phone card runs edge to edge with negative inline
  margins (styles.css). A `margin: 16px 0` on Spending mix and Money in reset
  those and left both cards 24px wider than the screen
  (`tests/e2e/month-phone-fit.spec.js`, with Summary at 390 and 375).
- What changed (the Summary card as it is) joins them for the month in
  progress, after Money insights (see "What changed card").
- Every card wears `CardHead`. Money insights, Spending mix and Accounts use
  Summary's list entries; Money in ("By source, Oct 2025") and Monthly note
  are `MONTH_CARD_TITLES` in the same list
  (`src/client/copy/summary-card-titles.js`).
- Spending mix is Summary's section (`dashboard`): the icon-bubble donut that
  draws in on first view, the same total size, and the change note "▼ 12% vs
  the month before" for a complete month, from figures the tab already holds
  (`selectMonthSpendChange`, docs/flows/month-flow.md). Hidden money shows
  no note.
- The lead stays the compact Month lead (`SpendLeadGroup` inline): its height
  keeps Money insights above the fold on a phone (270px,
  `summary-month-lsd.spec.js`) and its over-plan gap is text, not a chip
  (`money-tones.spec.js`), so it does not take Summary's lead slot sizes.
- Proof: `tests/e2e/month-cards.spec.js` (same computed head sizes as
  Summary's at 390 and 1440, the titles, the note against the API figures,
  the donut's first-view motion, no note with money hidden or in the range's
  first month).

## Summary card spacing

The cards under Money insights (What changed, Subscriptions and bills,
Investments, Tax reliefs, Miles and cashback, Accounts)
share one block of rules at the end of `src/client/summary-body.css`, each
prefixed with `.summary-card-slot` so it wins whichever card stylesheet loads
last (visual polish pass, 2026-11-11; no copy or behaviour changed):

- The dashboard grid owns the 16px between cards ("Summary dashboard layout"
  below); a card has no margin of its own and an empty slot is not drawn (so a
  card with no data leaves no gap).
- Head: a 1rem bold title in the ink colour (Investments and Tax reliefs no
  longer use the small uppercase eyebrow), an optional 0.86rem muted line 4px
  below, then 16px to the content.
- Figure tiles (Subscriptions, Miles, Investments): one bordered paper tile,
  10px 14px, 0.8rem label over a 1.1rem bold figure, 12px apart.
- Progress bars (tax reliefs, miles caps, the Month pace bar): 10px high, fully
  round, on the `--chip` track.
- Marks beside a name (Estimate, owner chip, more than usual, price went up):
  22px high, 0.74rem, 9px side padding.
- Text actions inside a card (Tap for each account) use the accent, 0.86rem,
  bold, 44px tall, like Show all and Show every card.
- Type steps in these cards: 0.8rem captions, 0.86rem second lines, 0.93rem
  row text; no other sizes.
- Under Summary's chart the pace sentence and its quiet note both sit 12px
  below the axis and 14px above the month cards (`.summary-intent .pace-line`,
  `.pace-quiet`); Month's pace bar keeps its own margins.

On a phone the cards keep their full-bleed 12px side padding.

## If this keeps up

The pace (owner decision, 2026-11-10; DOMAIN.md "Pace"; the approved design's
section 5 and decisions D6 to D8): where this month's spending ends if the
month keeps going as it has.

- One pure function: `src/domain/pace.ts` (`buildPaceRange`, `paceTotals`,
  `roundOutward`, `roundRange`). Its facts come from the Subscriptions and
  bills read (`pages/pace-facts.ts`, `buildPaceDto`): the same grouped rows,
  the series, each account's latest entry, plus one read of the view's money
  in over the last 4 months, in the same parallel step. The answer is the
  `pace` field of `GET /api/repeating-charges`; nothing else is read.
- Summary: `PaceChartSection` (in the Subscriptions chunk) inside the `plan`
  card (Arrange Summary) owns the month-by-month chart when the range ends in
  today's month (`renderChart`, so the chart stays in one place in the tree
  whether or not the answer has arrived). The range is part of "Earned vs
  spent by month": `EarnedSpentChart` takes `pace` ({ month, lowMinor,
  highMinor }, the rounded ends) and draws, above the current month's Spent
  column, a dotted block up to the low end and a hatched block to the high end
  (`.ec-pace-low`, `.ec-pace-high`; sky only, aria-hidden, never a figure; the
  left scale reaches the high end; hidden with the Spent series). The sentence
  sits directly under the chart with what is left of what comes in; the plan
  is named only in the Plan view. No bar on Summary (`showBar` false).
- When it cannot show, `PaceQuietNote` is one plain line in the same place
  (`data-pace-quiet`: `early`, `history`, `imports`), words from
  `pace-quiet.ts` (shared with Ask); for `imports` its action opens Imports
  (the page's `handleOpenImports`). Hidden money shows neither chart nor note.
  When the range does not end in today's month there is no pace and no note.
- Imports behind (`paceAccountsBehind`, DOMAIN.md "Pace"): by each account's
  own cadence and only if it matters this month; the dto's `behind` names the
  accounts for the note (the same name on two accounts carries its owner).
- Month: `month-panel.jsx` reads the same answer with `useRepeatingCharges`
  once the page is usable (today's month only) and draws `PaceLine` under the
  lead; the Month insight lines get it too (`MonthSignalInput.pace`):
  paceSteady and paceAhead give the range when the whole range is under the
  plan, and paceOver (Worth knowing) says when even the low end is over it.
- Month's line (`pace-line.jsx`, words in `pace-line-model.js`): a bar with what
  is spent (plain, muted), a dashed sky continuation to the low end, a
  hatched sky block to the high end and a sky plan mark; then "If this keeps
  up: about $4,700 to $5,100 by 30 Nov, under the $5,200 plan." The plan's
  side is named only when the whole range is on one side; over the plan is
  said in words, never in rose. Hidden money draws nothing.
- The year (Summary only, from April; D7): a second sky line under it,
  "If this keeps up, about $82,300 to $83,800 kept in 2026 by 31 Dec."
  (`paceYearWords`, `yearEndKept`), from Summary's own months, quiet when
  the range does not hold every month from January and the last 6.
- Its figure (`data-fig="pace"`): the menu's note is "How this is worked
  out" with its sums (spent so far, everyday spending for the days to go,
  bills still to come, what is counted once, the rounding); its only item
  is Ask about this ("How will Nov 2026 end if this keeps up?"). Never View
  entries or Open plan: nothing in it has happened yet.
- Ask: the `pace` money question (`ask-pace.ts`) answers with the same sums
  on Month's Actual and Planned spend, or a plain reason when it is quiet;
  AI never words it.
- Colour guard: `tests/money-colour-guard.test.mjs` ("a pace is drawn in the
  plan tone only").

## Apple Shortcut Install Boundary

The Settings slice owns the Apple Pay shortcut install workflow. The display
component renders progress and advanced controls, while the Settings panel
creates the private key, builds and copies the authenticated connection URL,
persists the settings, and refreshes the settings query.

The Settings DTO may supply an absolute endpoint for the dedicated production
shortcut gateway. The client resolves relative local/test endpoints and that
absolute production endpoint through the same URL constructor; it does not
hard-code a second routing rule.

The repository-owned Apple-signed file is a reviewed product artifact, not a
source of household configuration. It must contain neither the API key nor a
private connection URL. Apple's setup question injects that private URL only
after the user opens the file. The question targets a plain Text action whose output is
the POST destination; it must not target a URL action because Apple's URL-list
editor can discard a pasted connection URL during setup. The direct-create
route remains responsible for token validation, typed normalization, account
selection, currency enforcement, idempotency, and entry creation.

The artifact input is the device-local Transaction automation's Dictionary with
`value`, `merchant`, and `name` keys. The automation calls the shared shortcut
directly; a legacy helper shortcut is not part of the supported chain. After a
successful POST, the shortcut reads `openUrl` and `accountName` from the
response, opens the saved entry (the Ask page's saved card, with a category
question when it landed in Other and Splits; the Entries link older
Shortcuts were given still opens the entry in Entries), and confirms the
merchant, amount, and account in a notification. It sends a per-run request ID so the server can return the
existing row after an HTTP retry.
The production gateway exposes only that direct-create path, shares D1 with the
protected app, and builds response deep links against the protected app origin.

The reviewed source, exact signed release, and release manifest live under
`shortcuts/apple-pay-api/`; a byte-identical signed download lives under
`public/shortcuts/`. The manifest install path must match the Settings constant
and browser contract. Automated tests verify the checksums, action count, setup
question, POST and response behavior markers, and absence of authentication
material. A personal Shortcuts copy can be used for editing, but it is not the
only source and must never be treated as the release authority.

The install action opens its target window synchronously before asynchronous
save work so browser popup protection does not turn a successful setup into a
dead button. Failure closes the placeholder window and leaves an inline error.

### Summary phone type scale

The owner found Summary's numbers too big on a phone (2026-11-11): the tile
headline was the desktop 44px in a 175px tile, so figures were clipped, a
range wrapped onto three lines and rows ran under the marks. The scale below
is for a phone (a page under 600px) and keeps the desktop's sizes from 1,064px.

| Part | Before | Phone now |
| --- | --- | --- |
| Tile headline | 44px, fixed | `clamp(1rem, min(17cqw, 100cqw / (chars x 0.62)), 1.75rem)` of the tile (about 24px at 390px, 18px at 320px); 44px cap from a 600px page |
| Range headline | "$2,150 to $2,250" | "$2,150 - $2,250" with an en dash (CSS swaps the word; the words stay for a screen reader) |
| Lead spent figure | 41.6px | 36px (56px from 724px, unchanged) |
| Spending mix total | 30px at 390 | `clamp(1.6rem, 7vw, 2.75rem)`, about 27px at 390, one line |
| Investments worth | 28.8px | `clamp(1.35rem, 6vw, 1.8rem)`, about 23px at 390 |
| Bank fees total (sheet) | 44px | `clamp(1.75rem, 8vw, 2.75rem)`, about 31px at 390 |
| What changed up or down amount | 17.6px | 16px |
| Tile title, rows, labels | 16px, 13.8px, 12.8px | 15px, 13.8px, 12.8px (title back to 16px from 600px) |
| Chip or pill | 11.8px, 22px tall, 9px sides | 12px, 26px tall, 10px sides, 1.25 line height |

Rules: nothing under 12px (the donut centre label moved from 11.5px to 12px);
the headline sets its own size from its tile (the tile is a size container,
`container: summary-tile / inline-size`) so it never clips, with `--len` the
characters it holds; a tile is `min-height: 256px` and grows, every part keeps
its size (`flex: none`) so a mark or bar sits in its own space under the rows
and never covers one; two tiles in a row share a height (the cell is a flex
row). A chip always stays on one line: the Tax reliefs tile says "50 days left"
("1 day left", "Last day"); the card keeps "until 31 Dec". A title may
take two lines; at 320px "Open ›" drops under it. Guarded by
`tests/e2e/summary-phone-type.spec.js` (320 to 430 and 768, demo data and a
$1,234,567.89 fee).

## Import Preview Matcher Boundary

The canonical import-preview matcher lives in
[`src/domain/app-repository-import-preview.ts`](/Users/tim/22m/ai-projects/monies_map/src/domain/app-repository-import-preview.ts).

Rules:

- run exact duplicate suppression before any certification-status or
  source-isolation guard
- exact duplicate suppression should auto-skip rows that share the same amount,
  mapped account, and either the same normalized import hash or a perfect
  normalized description match on the same day
- apply certification-status eligibility checks only inside the promotion and
  reconciliation lane, before date-distance or description-similarity scoring
- treat `statement_certified` ledger entries as locked and never eligible for a
  new incoming bank-row reconciliation match
- allow mid-cycle sources such as CSV/XLS to reconcile only against manual
  provisional ledger rows
- allow official PDF statements to reconcile against both manual provisional and
  import provisional rows so month-end statement imports can promote existing
  working rows instead of duplicating them
- keep exact duplicate suppression separate from status-guarded reconciliation
  so overlapping files auto-skip cleanly while recurring-charge heuristics stay
  isolated to the promotion lane

Why:

- To prevent cross-bank false positives on high-velocity recurring charges,
  mid-cycle imports only match pending manual entries. However, official PDF
  statement imports can match against mid-cycle provisional entries to elevate
  them to certified status.
- Repeated overlapping bank exports should still auto-skip truly identical
  rows, even when those rows would be excluded from reconciliation by the
  promotion-lane source guards.

## Statement Mismatch Diagnosis Boundary

The statement check's explanation and fixes come from one pure module,
[`src/domain/statement-mismatch-diagnosis.ts`](/Users/tim/22m/ai-projects/monies_map/src/domain/statement-mismatch-diagnosis.ts),
called once at the end of `buildImportPreview`.

Rules:

- matching rules (date lanes, the velocity rule, merchant similarity) live in
  `src/domain/statement-row-matching.ts`, shared with the preview matcher, so
  a fix the diagnosis proposes is certified by the preview's own matching
  once applied
- approved fixes are applied to the ledger rows the preview reads (never
  written by the preview); `getStatementFixRejection` checks each fix in the
  preview and again in the commit on fresh rows
- the commit writes fixes through `src/domain/import-statement-fixes.ts`
  (statement builders inside the import commit's batch, not a command of
  their own), and rollback undoes them from `import_statement_fixes`
- the client renders the diagnosis in `src/client/statement-fix-suggestions.jsx`
  inside each card of the statement check, keeps approved fixes in
  `ImportsPanel` state, and sends them with every preview and the commit;
  the server's `appliedFixes` replace the client list after each preview
- no AI: the diagnosis and its fixes work identically with the AI binding
  missing
- after commit, `src/domain/statement-compare-projection.ts` runs the same
  diagnosis in `committed` mode for Settings → Compare statement (read
  only); its corrections are written by
  `src/domain/app-repository-statement-corrections.ts`. The client shows
  them in `src/client/statement-correction-suggestions.jsx`, which reuses
  the import review's `FixGroup`, writes on approval (never automatically)
  and keeps the last correction's ids in `SettingsPanel` for its Undo

## Locked statements

A statement PDF that needs a password asks for it in the app's one dialog
frame (`SheetDialog`: a centred dialog on a wide screen, a sheet that lifts
above the keyboard on a phone; "Sheets and the keyboard" applies). The title is
"This statement is locked"; the lead names the file; the field is a password
field with `autocomplete="off"`, a name and data attributes that keep password
managers out, and a 44px show/hide button; the checkbox "Use this password for
my other locked files in this import" is off by default. Open statement is the
primary, Skip this file the quiet one; Escape, a tap outside and the swipe
down skip. A wrong password shows "That password didn't work. Try again." as an
alert, empties the field and refocuses it; after 5 wrong tries only Skip
remains. The typed value is read from the input when answered and cleared at
once: it is never React state. The dialog code and its CSS are lazy with the
Imports route; the first screen carries only `memory-secrets.js` (the
redaction used by the crash report). See `docs/audits/locked-statements.md`.

## Import Page Stages

The Imports page is three steps (`src/client/import-stages.jsx`): Bring
files, Review, Done.

Rules:

- `ImportsPanel` owns the stage: Review while a preview exists, Done after a
  commit until the next file or Close, otherwise Bring files
- Bring files is ordered drop zone, intake queue, import inbox. Any file in
  review folds Bring files to one line; a plain CSV keeps its column mapping
  (`isMappingNeeded`: rows to map and the generic CSV parser) beside the
  preview
- the inbox folds to "Still missing: N of M" and each bank to one row
  (`import-inbox-model.js`: `buildInboxChecklistProgress` ticks off lines
  from the intake model's matches, `isInboxOpenByDefault`, `nextFoldState`
  behind `useFollowingFold`); inside a bank, `groupInboxFilesByOwner`
  puts each owner's accounts under their name and `groupInboxFilesByAccount`
  makes one box per account (or shared statement) listing its missing
  months
- the account check ("Check every account") words each account's statement
  schedule in `import-account-check-model.js` (`describeStatementSchedule`:
  gap runs before the latest saved month, the overdue run after it, and the
  expected line; `countMissingStatements` for the heading). The chip is the
  shared `MetaChip` (butter for a gap, rose for overdue). It reads no
  amount, so hidden money changes nothing
- the account check's columns are Account | Statement | Today, against your
  bank app (`import-account-check.jsx`). Today's field is
  `TodayBalanceCell` (`import-today-balance.jsx`): its figure lives in that
  field's state only (compare only, DOMAIN.md "Today's Balance"), is read by
  `compareTodayBalance` (`import-today-balance-model.js`, the app's
  `parseMoneyInput`; anything that is not money shows nothing), and shows a
  soft money-tone chip; with money hidden the field shows dots (inputmode
  decimal) and its sums show as hidden money. On a phone the columns stack
  and the field carries its column's heading
- pasted rows and the import defaults sit behind "Paste rows or set
  defaults" (the defaults are Detail rows), opened when a plain CSV needs
  mapping; upload status and the AI consent stay beside the drop zone, and
  the explanations (what each file kind does, the trust and rollback notes)
  are one folded "How importing works" row
- Recent imports is one row that opens; the batches are flat rows in one group
  under their day. "Rollback import" and "Roll back this import" ask in
  `ImportRollbackConfirm`: a bottom sheet on a phone, a dialog on a wide
  screen, Cancel and the confirming action in the bottom bar. A refused
  rollback keeps it open and says why (it keeps the `delete-popover` class
  for that reason)
- with a file queued, or Bring files opened again over a file in review
  (`isDropZoneSlim`), `ImportSelectFileStage` renders `isSlim`: the card
  head goes, the drop zone is one line ("Drop more files, or" and Select
  file, still a drop target), the upload status sits beside it on one line
  and the AI consent under it; the OCR/XLS note, trust hint and rollback
  note move into the "Paste rows or set defaults" disclosure
- a file dropped on its own (`processImportFile`) clears
  `activeIntakeItemId`, so the queued file that was in review waits again
  and Skip for now queues the dropped file; the source label of a plain CSV
  (opened from the queue or dropped on its own, `loadParsedImport`) is its
  file name unless `isSourceLabelChosenRef` says the user typed one (or
  took one from the inbox)
- the preview card (`data-import-target="preview-rows"`) renders only with
  a preview or its warnings
- a file dropped anywhere on the page goes to the drop zone's handler
  (`usePageFileDrop`, `import-page-drop.js`), except on the file in review
  (`data-page-drop="off"`), dialogs and popovers
- Recent imports starts closed; its status line shows either way. After a
  commit it reads "File imported: <file>" (the file as picked, else the
  source label) and lists, quieter, the five completed imports before it
  (`buildEarlierImportLines` in `import-history-model.js`: accounts, the
  dates their rows cover, label)
- the full Done card (`ImportDoneCard`) is a sky notice: title with Import
  another file (Close and Review next while a file waits) at the top right,
  then `buildImportDoneSummary`'s
  `confirmation` sentence (file, accounts, statement period or row dates;
  "No further action needed" only when every card balanced), the cards,
  and Roll back at the bottom left with the status pill at the bottom right
- the Bring files styles load with the route (`import-bring-files.css`)
- an official statement is reviewed by `StatementReview` in
  `import-preview-review.jsx`: one header, one section per card with its
  outcome (`getStatementCardStatus`), fixes, read-only rows and the
  breakdown behind a disclosure. The full row editor
  (`ImportPreviewRowsTable`), statement details, card mapping and the other
  checks open on request; a mapping that was needed stays open for that
  review
- `ImportCommitBar` (`import-commit-bar.jsx`) is the only commit control and
  carries the commit summary (`.import-preview-status-row`) and the commit
  question
- the commit rules live in one pure module, `buildImportBlockers`
  (`import-blockers-model.js`). It reads the preview model's facts
  (`import-preview-model.js` no longer decides) and returns
  `{ blockers, remainingCount, isCommitDisabled, commitQuestion, matched }`.
  A blocker is `{ id, kind, effect, label, target, order }`: `effect` is
  `disable` (commit off), `ask` (commit asks first) or `preview` (a CSV
  column still to map); `order` is the fixing order (columns, accounts,
  card accounts, categories, statement check, cards, rows to check, nothing
  to import). The chips, the commit bar's "things left", the disabled
  button and the popover all read it, so they cannot disagree; a matrix test
  pins it to the rules it replaced
- done looks the same everywhere: a finished step (`is-done`) and a done
  file chip use `--pastel-mint`, `--pastel-mint-ink` and a lucide `Check`;
  the current step keeps the terracotta outline. The file chips row leads
  with "Your files:" (styled like "Before you can commit:"); the reviewing
  chip has `FileText`, the outline and bold text and "· reviewing", a
  waiting chip `Clock`, a neutral outline, muted ink and "· waiting"; the
  full file name is the title. The phone sheet uses the same chips
- the Bring files status box comes from `describeUploadStatus`
  (`import-upload-status.js`): a multi-file drop sets the `waiting` tone
  (butter, "Waiting for review"), rendered as a button that jumps to the
  `intake-queue` target (`import-jump.js`: the queue, focus on the first
  enabled Review); it hides once nothing waits. `active`, `success` and
  `error` keep their tones
- `ImportBatchBar` (`import-batch-bar.jsx`) wraps `ImportStepper` in a
  `nav` with this batch's file chips (`buildImportBatchFiles`,
  `import-batch-model.js`: done this session, the file in review, then
  the queue in review order) and the blocker chips. It sticks to the top at
  768 px and wider while a batch is in progress (a file queued, in review
  or just committed), below the sticky environment banner; on a phone it
  scrolls with the page and the commit bar is the only sticky bar
- `useImportStickyBar` (`import-batch-bar.jsx`) says when the bar is stuck:
  an IntersectionObserver on `.import-batch-bar-sentinel`, the 1 px element
  just above the bar, with the root's top moved down by the banner (no
  scroll listener). Stuck (`is-stuck`), the `nav` keeps the height its
  surface had in the page (inline `height`, transparent and click-through
  below the surface), so folding the step descriptions moves nothing below
  and cannot unstick it. `.import-batch-bar-surface` carries the look: a
  solid background (`--panel` over `--bg`) on `::before` and a
  `var(--shadow)` on `::after`, both stretched to the window's edges by
  `--import-bar-bleed-left/right` (measured, so the page never scrolls
  sideways); clip-path keeps the background to the panel width until it
  sticks, then spreads it, while the shadow fades in and the step summaries
  collapse (`grid-template-rows` 1fr to 0fr, padding), 200 ms, none under
  `prefers-reduced-motion`. The step's Change moves to its first line while
  stuck (`is-stuck-only`; one Change is shown at a time), and a Bring files
  line carrying an error (`isBringAlert`, `is-alert`) does not fold. The hook keeps
  `--import-sticky-offset` on the panel at the stuck height (measured by
  laying the surface out stuck for a moment with transitions off), so jump
  targets carry `scroll-margin-top` below the stuck bar
- a blocker's `target` is resolved by `jumpToImportTarget`
  (`import-jump.js`) against `data-import-target` markers on the
  sections that fix it (account mapping, a statement card, the Refresh
  check button, statement details, unknown categories, the column mapping
  grid, the preview); a row to check is the first
  `tr[data-commit-status="needs_review"]`, and a statement opens its row
  editor first. The jump scrolls (smooth unless reduced motion is set) and
  focuses the control
- a waiting file chip opens its file like the queue's Review button; when
  the file in review has changes that would be dropped (row edits,
  mappings, statement fixes the user approved or undid; not fixes "Fix it
  for me" applied) it asks first in a popover, never a browser dialog
- the intake queue keeps the rest of a drop after a commit, orders it with
  `orderIntakeQueue` (ties by name, then content, so arrival order never
  matters) and counts covered rows with `describeIntakeCoverage`
  (`import-intake-model.js`); the Done card (`buildImportDoneSummary`,
  `import-done-model.js`) offers the next queued file
- files sent to Monies Map (DOMAIN.md "Waiting File") join the same queue:
  `waiting-files-model.js` picks the ones not pulled this visit and words
  the row's "Sent from your phone, 12 Nov"; `waiting-files-api.js` fetches
  each file's bytes and removes one. The queue row is the existing row with
  one more line; no new banner or control beyond its Remove
- files that look right (DOMAIN.md "Ready File") sit above the queue in
  `import-ready-files-section.jsx`, the queue's own row shape with an
  avocado edge and heading, and one primary "Save all N"; the queue below
  is headed "N files to look at one by one". The rule is the pure
  `import-ready-files-model.js`; the background check and Save all are
  `import-ready-files.js`; both commit paths build their request in
  `import-commit-request.js`
- moving through a batch lives in `import-batch-model.js`:
  `findNextIntakeItem` (the next file waiting, never the one in review or a
  copy), `skipIntakeItem` (gives the item a `skipOrder`, which
  `orderIntakeQueue` ranks after every file not skipped) and
  `describeCommitLabel` ("Commit and open next" while a file waits, or
  "Save statement balance and open next" for a statement whose rows are all
  covered and that no import saved yet (`saved_again`, every card naming
  an earlier import, keeps "Save it again anyway" and asks first), or
  "Certify and open next" for one whose rows all match
  uncertified ledger entries, by the preview model's `commitKind`; an
  empty statement checkpoint keeps its own words). `commitKind` is
  `empty_checkpoint` only for a statement with no rows; when every row
  is already in the ledger and the cards balance, the preview model's
  `ledgerMatchedStatement` ({ matchedCount, toCertifyCount }) gives the
  commit bar its one-sentence summary. The
  panel opens the next file from the render after the commit's reset
  (`pendingNextItemId`), so it starts from a clean form, and keeps
  `lastCommitSummary` while a file of the batch is open: `ImportDoneCard`
  then renders `compact` (title, status, rows in total, rollback) above the
  review, and in full only when nothing is open. Opening a queued file
  (`handleLoadIntakeItem`) keeps the summary; a single dropped file clears it
- the commit is saved before the refresh: a failed commit returns early with
  the review intact; the refresh after it goes through the shell's
  `runBackgroundRefresh` (prop from `App.jsx`)
- `import-blocker-keys.js` holds the J/K rules (`readBlockerKey`,
  `pickAdjacentBlocker`) and a document `keydown` listener
  (`useImportBlockerKeys`). The cursor is the `order` of the blocker last
  jumped to (chips and "Jump to next" set it too), so the walk carries on
  after that blocker is fixed. A field the jump itself focused (an account
  select) is not treated as typing, so the next press moves on; the key's
  default is prevented so the select keeps its value
- `ImportAskFirst` (`import-batch-bar.jsx`) is the one ask-first popover for
  the waiting chips, the intake queue's Review buttons and "Skip for now";
  `inline` renders it inside the phone sheet, which traps focus
- a card with no account yet (`unknown_account`, or a name still to map)
  gets no card chip while the "Map {n} accounts" chip names it; the commit
  question still lists it
- `ImportProgressSheet` (`import-batch-bar.jsx`) is the phone's import bar,
  built on `EntryMobileSheet`. The panel closes it before a chip's action
  and runs the action in a timeout after Radix FocusScope hands focus back
  to the trigger, so a jump keeps its focus
- "Fix it for me" is a per-viewer preference
  (`statement-fix-preference.js`, browser storage); proven fixes are applied
  once per review, so an Undo is not re-applied
- the review styles load with the route (`import-review.css`,
  `statement-fix-suggestions.css`), not the first-screen stylesheet

## Card Payments At Import

- `src/domain/import-clear-pairs.ts` (server, preview only) marks the rows
  that are one side of a clear transfer pair with the other side in the
  ledger, reusing `findClearTransferPairs`; the commit links them through
  `import-transfer-links.ts`, the same path as investment pairs.
- `src/client/import-clear-pairs-model.js` is the one pure reader of those
  rows: the strip line, the ticked list, "N pairs will link", "links to
  <account>" and the Done card lines all come from it, so they never
  disagree. `import-clear-pairs.jsx` only draws the strip button and the box;
  `import-preview-review.jsx` places them, `imports-panel.jsx` owns the tick
  (`transferMatchDeclined` on the preview row).
- Lazy: all of it lives in the Imports route chunk and `import-review.css`.

## Import Inbox And Intake Boundary

Import Inbox planning belongs to the Imports slice. It is route-level product
state, not app-shell chrome: Summary and Month may show a compact stale banner,
but the checklist, bank-session grouping, and review order live on Imports.

The compact stale banner is optional warmup work. It reuses the Imports cache
when fresh and only starts after Summary or Month is usable; it never delays or
re-fetches the active route merely to update banner wording.

Rules:

- group download work by bank session so a user logs into one institution and
  collects every needed file there
- keep accounting review order separate from download order, with statements
  reviewed oldest period first
- do not require filename conventions for the guided workflow; classify queued
  files from parsed account, period, source, row, and checkpoint evidence
- keep multi-file intake browser-only. Queue items may retain parsed rows,
  checkpoints, and generic CSV text in transient page state, but they must not
  retain `File` objects or persist original PDFs, CSVs, XLS files, OCR images,
  or raw bank files
- keep HSBC image PDFs on the same private browser OCR path as single-file
  import, then load the parsed statement into the normal preview/review flow.
  `imports.parseImageStatement` owns the OCR pass decision (a second pass only
  when the first is doubtful); the panel passes it `parseStatementText` and
  keeps only the AI-fallback and status wiring. The cell reader (`import-ocr-cells.js`)
  loads by dynamic import only when a statement asks for cell reads, so OCR
  code beyond the existing page reader stays off the first screen
- keep split cleanup separate from required bank-file collection
- a folder (dropped, or "Choose a folder") is read in the browser by
  `import-folder-files.js`, with a depth and file cap; it never reaches the
  server. Files that are not bank files are named, not read
- where each queued file's accounts go is worked out in the browser
  (`import-account-memory-model.js`) from the household's remembered accounts
  (DOMAIN.md "Remembered Account"), read once per visit; the preview receives
  them as accounts given by id, and the commit stores the choice in its own
  batch. The queue shows it; the account chooser in review stays the one
  place it is changed
- the visit card (`import-visit-card.jsx`) is a projection of what the
  visit's commits returned and of the after-save "Check my books" report; it
  makes no request of its own. Other checks join its "things left" by adding
  their kind to `AFTER_IMPORT_ITEM_KINDS`

## Ask Turn Boundary

Ask is AI first (owner decision 2026-10-13; docs/flows/ask-flow.md "AI
first"): AI understands, the app validates, rules are the offline backup.

- Client: `ask-turn-api.js` (pure builders `buildTurnHistory`,
  `buildTurnFocus`, the reply reader `readAskTurnResponse`, and the two new
  saves, both existing commands: `saveSplitProposal` →
  `/api/splits/expenses/from-entry`, `saveSettlementDraft` →
  `/api/splits/settlements/create`). `ask-panel.jsx` `readSentence` sends
  every message first and shows the reply with the cards it already has
  (`applyTurnReply`); `readSentenceByRules` is the unchanged rule path.
  `ask-turn-cards.jsx` holds the two new draft cards (Add to Splits,
  settle-up payment), built from `LeadCard`, `DetailRows` and
  `BottomActions` like the plan draft card. All of it ships in the Ask
  chunk.
- Server: `ask-turn-route.ts` (body through `readJsonObject`, AI off
  answers before any data work), `ask-turn-context.ts` (read-only context,
  the focus entry loaded by id from the household's rows),
  `ask-turn.ts` (pure: schema, prompt, validator). A plan change is drafted
  by the plan-draft route's own `draftPlanRequest`; a money question is a
  sentence the answer route's reader reads.
- The model never writes and never supplies a figure the page shows: an
  amount must be one the person wrote, shares come from the entry's own
  amount, answers from the answer route's facts.

## Size Limits

The Worker caps what a person can type or send (`src/server/limited-body.ts`,
`docs/audits/ai-security-review.md` F4 and F5). The caps live in
`src/domain/request-limits.ts` and `src/domain/shortcut-entry-contract.ts`,
which the routes and the page both read (`src/client/input-limits.js`), so
a warning and a refusal always agree. From 80% of a cap the field shows a
quiet line (`limit-hint.jsx`: muted, small, tabular), and past the cap it
says so in plain words in the error ink and the request is not sent:

- Entry description (500) and note (2,000 characters), on the Ask card and
  the Entries composer: "1,640 / 2,000" under the field; past it, "This note
  is too long to save. Keep it to 2,000 characters or fewer.", and
  `createEntryFromDraft` refuses before posting `/api/entries/create`.
- The Ask message (300 characters after spaces collapse, the turn, answer
  and plan routes' cap): "Message is getting long · 259 / 300" above the
  message box; past it, "This message is too long to send…", Send is off
  and Enter keeps the text.
- A receipt photo (1.5 MB as sent): every photo is made smaller on the
  device; a chosen photo from 80% of the cap gets "This photo is large, so
  it's made smaller before it's read."; one still past the cap once made
  smaller is not sent, says so, and is read on the device instead.
- Import help: the mismatch explanation (4 MB of preview) says "This import
  is too big to explain (max 4 MB)…" instead of sending. The statement-text
  fallback (64 KB) is cut to fit before sending, with no message: its reader
  looks at the first 12,000 characters either way. The duplicate ranking
  (256 KB) sends at most 12 pairs, far under its cap.
- A voice clip stops itself at 30 seconds (`VOICE_MAX_RECORD_MS`), under
  the transcribe route's 1 MB cap. Import files and the other write routes
  have no cap yet (F7), so nothing is shown for them.

## Optional AI Assistance Boundary

The optional Workers AI surface is a small client-to-Worker boundary. It is
never loaded as part of route bootstrap, import preview, import commit,
reconciliation refresh, or freshness calculation. The client exposes explicit
actions for narrative drafting, category-rule proposals, candidate ranking,
and a per-file statement-text fallback. The Worker validates every response
against existing DTO data and returns an unavailable result when the binding,
quota, or model is unavailable. Summary, Month, Entries, and Splits render
their Money insights from computed wording only, with no AI request (the
optional rewording route was removed after it produced broken grammar). Each
page's insight speaks only of what that page counts (full cash flow on
Summary and Month, the month's whole list on Entries, settlement obligations
on Splits). When deterministic evidence warrants
it, a signal carries one action that opens an existing surface (the filtered
Entries list, Imports for a statement gap, the split-match or settle-up
view); model output never supplies the target. No AI result bypasses the
existing editor, preview, or review controls. The Money consequence map that
used to sit under "See all insights" is retired (DOMAIN.md): plan variance,
the same-season comparison and bank-proof gaps are check-in signals only.

Receipt reading runs on the Worker (`POST /api/ai-assist/receipt-read`,
DOMAIN.md "Receipt Read") and its one client surface is the Ask page. The
Ask page's two readers (`ask-api.js`) are explicit actions: a typed
sentence goes to the entry-draft route only when the person sends it, and a
receipt photo to the receipt-read route only when they pick, paste or drop
one. Any surface that sends a receipt must: send one image only after the
user supplies it; downscale it (at most 1.5 MiB, JPEG, PNG or WebP) and
strip EXIF and location in the browser first (re-encoding through a canvas
does both, `ask-receipt-image.js`); keep the image in transient page state
only, dropped when the page goes; on `available: false` (or any failure)
read the same image on the device with the app's Tesseract worker into the
same `ReceiptReadDto` (the domain's `readReceiptOcrText`, which Ask calls
through `readReceiptTextOnDevice` in `ask-receipt-image.js` with the
household currency, SGD, as the default so a receipt that prints no
currency raises no currency question); and fill the entry card
or editor from it (`applyReceiptRead` on Ask, `receiptReadToDraftFields`
for the `/api/entries/create` field names), saving nothing until the user
taps Save, through the normal create route. The
composer's mic uses the browser's own speech recognition; only a
browser without one records a clip (at most 30 s), and only on a hold or
tap, for the transcribe route (Workers AI Whisper, 1 allowance unit). The
words fill the message box and are never sent without the person's tap.
Either reader failing leaves
the card manual with a calm note. Opening Ask asks no AI: its "since you
last looked" card is the computed check-in.

A check-in's signals count what the figures beside it count. Summary builds
them from its page DTO, which the Worker already filtered to the view and
scope. The Month DTO's `entries` holds every household entry (plan linking
needs them all), so `selectMonthInsightEntries` (`month-insight-facts.js`)
first keeps the entries the `Actual spend` card counts with the Worker's own
`filterEntriesForView` and `effectiveScopeForView`
(`src/domain/person-view-scope.ts`, over `person-entry-amount.ts`): every
entry for the household, and a person's own entries in the scope at their
own amounts. A scope change therefore changes what the signals count.
Month's statement-gap Quick fix reads
the same wallet health as Summary's: the view's account pills
(`/api/summary-account-pills`), which the Month route load fetches beside
the month page (`fetchRoutePageData` in `App.jsx`) and hands to the panel
as `view.accountPills`. The reference account list has no checkpoint
status, so the check-in never reads it; until the pills load, nothing may
be called sorted (`ready`). The Month Accounts section shows the pills'
balances and health too
(`withMonthAccountHealth`). The Splits check-in follows the view too: its
signals read the active group's open activity from the person's side and in
the group currency (a JPY trip reads JP¥), and the check-in addresses the
person ("Tim's money insights", "Joyce owes you JP¥9,000"). Each page passes
the person's name to `FinancialInsight` as `audienceName` for that label
(empty for the household, which reads "Household money insights"). The
Splits route pins a person view whenever the household has people, so in
practice the Splits check-in is always a person's.

## Scope Controls

A person view's figures follow the route's `scope`. Each layout has one
scope control:

- Desktop and tablet (wider than the phone layout in `use-viewport.js`):
  Month shows the scope pills in its header, and Entries its scope switch; both
  are a grey track with a raised white selection ("Desktop Chrome"). Summary shows
  `SummaryScopeSwitch`: a compact one-click `Direct` / `Shared` /
  `Direct + Shared` switch (`messages.summary.scopeSwitchLabel`) in the title row, after
  "Viewing • Tim", in Plan and Simple alike, with `aria-pressed` on the
  active option and what each scope counts (`messages.views.scopeHint`) as
  that option's `title` tooltip; there is no visible explanation row. The
  title row sits above the full-width Summary lead ("Summary lead" under
  "Where it is used"); the switch never wraps (`flex-wrap: nowrap`) and
  is centred on the title's line. `tests/e2e/summary-workflow.spec.js` and
  `tests/e2e/summary-plan-layout.spec.js` check it is in that row, whole,
  at 1,280, 1,440 and 1,920 px. (Until 2026-10-20 it sat in the Plan view's
  right column above the Income and Saved cards.)
- Phone (`useIsMobileLayout()`): Summary, Month and Entries show the floating
  View and scope bar from `App.jsx` (`stickyScopeConfig`), and Summary does
  not render its switch at all. The bar's sheet holds the view and the scope
  as segmented chips and its lead carries the line saying what the scope
  counts, on every tab. Entries' month and its arrows are the header's only
  (the bar repeats none since 2026-12-18); the Summary tab (Summary or
  Month) adds its month chip ("Summary Tab Month Choice" below), because
  its range moves from the header.

One set of scope words on every screen (2026-12-18): **Direct**, **Shared**,
**Direct + Shared** (the DTO's `scopes` labels, `messages.views.scopeShortLabel`
and `messages.summary.scopeSwitchLabel`; Summary's switch said "Both" and
Month and Entries "Direct ownership" before).

The bar is the phone's Support bar ("Phone Chrome" below): the person's chip
in their colour (`ContextPersonChip`, `getPersonColourVars`), the short scope
name (`messages.views.scopeShortLabel`: `Direct`, `Shared`,
`Direct + Shared`) as quiet text and a caret, then the month control as a chip,
all on one row. The trigger's accessible name stays `Tim · Direct + Shared
View and scope` (`View` for the household, which has one Combined scope:
the chip reads `Household`, there is no scope text and the sheet has no scope
group). Nothing floats above the bar: money shows and hides from the •••
menu, and on Entries the + sits beside the bar ("Phone Chrome").

### Island context line

On phones, narrowing Entries adds a plain summary and **Clear** (accessible
name **Clear all filters**). The summary opens View and scope at its filters.
Search focuses its input immediately; category, account and type summaries open
that picker. An aggregate of more than two filters opens the general filters.
The opening intent is fixed for that sheet visit, and the person chip always
opens the plain view/scope sheet. The visible line and sheet use one resolved
lazy boundary; filter focus is committed within the tap, without another lazy
import delaying the keyboard.
The person chip and month controls stay. For Direct + Shared (and the household),
the summary replaces the secondary scope wording on the same row; the island
keeps its height, with ellipsis only on the summary and 44px action targets.
Direct or Shared scope stays visible and the summary uses a second row above.
Clear removes all entry filters, including figure and multi-month bounds, while
keeping person, month and scope; the default scope wording returns automatically.
A polite status announces the applied filters and clearing. The fixed island
never adds list padding when its context changes; stacked chrome lifts nearby
floating controls instead. Reduced motion suppresses the entry animation.

Month's selected past month offers **Back to this month** when the current
month belongs to the displayed range. The return wording wraps inside its
44px target to leave room for the month arrows. The month is already named in its control;
a stacked context additionally says **Viewing Sep 2026**. All months has no
extra context. Splits' existing floating group bar gains Clear while its search
is active; the group picker remains a separate button. On desktop the floating
bar centres tab labels, puts the chosen month between matching arrows at the
right edge on Entries, and offers Plan | Simple on Summary and Month. In the
Month Plan view the phone island also
offers the other plan mode (Sliders/List), and Undo while the visible sliders
have held changes. These are portals owned by Month and Plan Studio: the shell
owns only the host, with no draft or copied history. Default scope makes room
on the existing row; a non-default scope remains visible and the actions sit
above, clear of the privacy button. Past-month context also moves plan actions
above the row to preserve the month controls. The summary model lives with Entries;
the context buttons load with the mobile context sheet rather than the first
screen, and no server data or API contract changes.

The active scope on Summary is the scope of the request the figures on
screen answer: `buildSummaryPageView` reads it from the Summary owner's
request key and sets `selectedScope` and `scopes` on the page view (the same
names as the Month DTO), so neither the switch nor the bar run ahead of the
figures while the next scope loads. An option sets the route's `scope`, and
the route reloads Summary; no extra request and no DTO field. The scope rules are
imported by `summary-query.js` in the entry chunk, so the Summary and Month
route chunks share them without a new first-screen file.

## Summary Tab Month Choice

Summary and Month are one tab, `Summary`. Its month choice is "All months"
(the Summary page for the header's range, `/summary`) or one month of that
range (the Month page, `/month?month=YYYY-MM`). The URL stays the source of
truth: `getSelectedTabId` still returns `summary` or `month`, the route
registry in `App.jsx` gives the Summary tab `routeIds: ["summary", "month"]`
so it is active on both (`isRouteTabActive` in `app-shell-navigation.jsx`
sets `is-active` and `aria-current`), and old `/month` links, the Shortcut
and guide links open the tab with that month picked. Tapping the Summary tab
opens All months, from a picked month too. The header period control keeps
picking the range on both routes; the months offered are the range's months
(`rangeMonths` of the Summary page DTO).

- Rules: `summary-month-choice.js` (pure). A month choice pins the range on
  screen into the URL (`summary_start`, `summary_end`), because a Summary
  request without both bounds anchors its range on `month`; with both,
  `buildSummaryPageParams` names the range end as the month, so every month
  of a range shares one Summary cache entry, and `seedPinnedSummaryPage`
  stores the page already loaded under the pinned key instead of fetching it
  again. A header range change keeps a picked month inside the new range
  (`clampMonthToRange`). With a month picked, App loads the range's Summary
  page beside the Month page through the Summary owner
  (`loadSummaryRangeContext`): from All months it is a cache hit; a `/month`
  deep link fetches it. It never blocks the Month page or shows its error
  screen; until it lands the header shows the URL's range and the month
  controls wait.
- Phone chip (`SummaryMonthIslandControl` in `summary-month-picker.jsx`,
  entry chunk): in the Support bar beside the View and scope trigger,
  `All months ▾` (`Month` is heard, not shown); with a month picked
  `Sep 2026 ▾`, which opens the sheet too. The step arrows (44 px, disabled
  at the range's ends) show on the desktop floating bar only; a phone hides
  them (2026-12-18) to keep its bar short and its names whole. The
  quiet chip (`.mobile-month-chip`) sits inside a 44 px button and never
  wraps.
- "Pick a month" sheet (`summary-month-sheet.jsx` and its CSS, a lazy chunk
  loaded on first open): a modal Radix dialog with the View and scope
  sheet's classes (bottom sheet, focus trapped, Escape and backdrop close,
  focus starts on the sheet itself). Its head shows the range and a `Change
  range` link that closes the sheet and opens the header's start picker. An
  All months card shows the range's spend against its spend plan with a
  bar, the Summary lead's own figures; then one tile per range month,
  grouped by year, newest first, with the month, its spend in whole dollars
  and a bar against its spend plan. Spend and spend plan are the money jobs'
  split (`splitMoneyUse`): money filed under Investments or Savings is not
  spend, and the savings target and investment plan are not spend plan
  (`summary-month-sheet-model.js`, from the Summary page already loaded:
  metric cards, months, category share by month, `plannedInvestByMonth`); no
  request. The bar track
  is sky (the plan), the fill a neutral grey; over plan the amount and fill
  take the rose money tone (`spendTone`, so spending with no plan is over)
  and the amount adds `· over`. The current choice has the terracotta border
  and, on a tile, a tick. Hidden money shows dots, no tone, no bold and no
  `over`.
- Desktop and tablet (`SummaryMonthSelector`): one compact row under the
  header, `All months` then the range's months newest first, as grey track
  chips with a raised white selected one (`.summary-focus-button`, "Desktop
  Chrome"), with `aria-pressed`. The row wraps rather than clip at the page
  edge. Hidden on a phone.
- Spending mix has no month chips of its own; the month choice drives it.
  All months shows the whole range (`categoryShareChart`). A picked month
  shows that month in the Month content, full width after the money
  insights and before the plan tables (the read-out before the editing
  work, as on All months it sits beside Plan vs actual), from the Month
  page DTO's `categoryShareChart` (no request). One component for both
  (`SpendingMixSection`, `spending-mix-section.jsx`): same card, donut and
  ranked category list ("Summary body" above); no spending shows the Entries
  empty state instead of an empty donut. Its only Month rule (spacing) is in `month-route.css`.
  `summary_focus` is ignored.
- Bundle: the island control, the row and the rules are in the entry chunk
  (about 0.8 kB gzip); the sheet is not. The sheet draws its tick itself and
  takes tone classes from the rules module, so it adds no first-screen file.

## Money Privacy Display Preference

Money privacy is a display layer, not a financial-state change. A new browser
starts with every displayed monetary value masked on Summary, Month, Entries,
and Splits, including individual ledger and split-activity rows. The shared
top-toolbar eye control reveals or hides those figures everywhere at once and
persists only the browser-local preference. Imports use the same display rule:
the raw CSV source field and editable preview amount cells are screened while
hidden, without blocking paste, drag-and-drop, parsing, mapping, or commit. On mobile, the same control floats
above the bottom navigation, and stacks above the Entries or Splits add button
when one is present. Financial Insight stays hidden while totals are masked
because its prose can expose the same figures. Hiding money also hides its
sign, in colour and in words: every money tone (below) turns neutral, and
wording that says which side of zero a hidden figure is on goes too. Month's
Remaining budget drops its "Not planned yet" / "Planned more than you earn" line (the Month
lead's pill hides it with the amount), the Summary lead and the Month plan sheet drop
"under / over plan", "% of plan", "left", "over" and "to come" and keep only
their bar's empty track, wallet pills and Settings drop the statement health
line ("off by"), the Splits lead card says "Balance with <name>" in place of
"<name> owes you" / "You owe <name>" / "Settled up" (and its figure and the
Group spend chip are dots), and Splits activity drops "you lent" /
"you borrowed" / "you paid" / "you received". `tests/e2e/money-tones.spec.js`
reads the hidden pages for any such word.

## Pastel Palette

Colour in the app is a calm 1970s print: an oat page with a hint of
warmth, near-neutral cards, soft chocolate ink, warm grey hairlines and
soft tints of avocado, brick red, dusty teal, faded plum and harvest gold,
with the terracotta accent and the Splits orange panel kept as they were.
(The first print's cream-tan page read too warm and creamy; 2026-10-13 it
moved to oat and its hues were eased a little.) The palette lives once, in `:root` of
`public/styles.css`; a state or category surface uses a fill token, and text
on it uses the same hue's `-ink` token, which meets WCAG AA on that fill.
Do not add saturated fills or new hex colours outside these tokens: a colour
preset (see "Colour presets") re-colours the app only through them.

The token names stayed when the values moved from the pastel set to the 70s
set, so code and older notes that say mint, rose, sky, lavender or butter
mean these colours:

| Token | Fill | Ink | Ink on the panel | Ink on a soft tint | Ink on the full fill | Ink on the Splits wash |
| --- | --- | --- | --- | --- | --- | --- |
| mint (avocado) | `--pastel-mint` #e5e9d5 | `--pastel-mint-ink` #4a5c22 | 7.16 | 6.42 | 5.96 | 5.50 |
| rose (brick red) | `--pastel-rose` #f3e0d9 | `--pastel-rose-ink` #933629 | 7.28 | 6.42 | 5.88 | 5.44 |
| sky (dusty teal) | `--pastel-sky` #d8e6e3 | `--pastel-sky-ink` #2d5d5e | 7.18 | 6.30 | 5.76 | 5.32 |
| lavender (faded plum) | `--pastel-lavender` #ebdfe6 | `--pastel-lavender-ink` #674562 | 7.83 | 6.84 | 6.23 | 5.76 |
| butter (harvest gold) | `--pastel-butter` #f1e6c6 | `--pastel-butter-ink` #63490f | 8.19 | 7.32 | 6.78 | 6.26 |
| neutral (oat) | `--pastel-neutral` #f7f4ee | `--text` #352b24 | 13.39 | 12.89 | 12.57 | 11.56 |

The surfaces: `--bg` #e5dfd4 (the body behind the header), `--page`
#e9e4da (oat, the page every route sits on), `--card` #fefdfb (the lead
and metric cards, near-neutral and a soft step lighter, with
`--card-border` and `--card-shadow`), `--panel` rgba(254, 253, 250, 0.95)
(a paper card), `--text` #352b24 (soft chocolate), `--muted` #6a5f57 (warm
grey-brown) and `--line` rgba(105, 95, 86, 0.2) (a warm grey hairline).
`tests/colour-presets.test.mjs` keeps it calm: the page and body carry a
hint of warmth (Lab chroma 3 to 7), the card and neutral fill stay
near-neutral, the chip half the old cream, and 70s Warm Dark's surfaces
are an espresso charcoal (chroma 5 or less), not brown-orange. `--accent` #934923 and `--accent-strong` #b15e2f did not change.
Harvest gold's ink is a dark mustard: a mid gold such as #b48639 is only
3.2:1 as text on the cream, so gold is a surface, never text.

What each hue means: avocado is money in or going well; brick red is over
plan, money out in a list and debts; dusty teal is a plan and "worth
knowing"; harvest gold is a To do or a warning; faded plum is "think about".

Contrast is against the cream panel, the soft tint (the fill at 60% over the
panel), the full fill, and the Splits wash (the fill at 94% over the darker
end of the orange panel). `tests/colour-contrast.test.mjs` reads `:root` and
checks every one of these pairs, the text and muted inks on every neutral
surface, the person and split group chips, and that the fills stay soft.
`--positive` and `--negative` alias the mint and
rose inks, and each hue has a hairline (`--pastel-mint-line` and so on, the
ink at 22%) for borders. Status surfaces use them at the same three
strengths as money: text (delete actions, form errors, match confidence),
a soft fill (status pills, chips, Imports inbox and intake states), and the
full fill for banners that need attention (the environment banners: demo
sky, local mint; the tab badge; the danger button; statement results). `--muted` keeps 5.59 on the neutral fill; on any
other tint, text uses that tint's ink instead.

## Colour Presets

The 70s Warm palette above is the default. **Settings → Colours** offers
eight more whole schemes, each with its own accent, Splits panel, money
tones, surfaces, category and person colours, and every scheme comes in a
**Light** and a **Dark** mode. Above the preset chips a Light / Dark / Auto
switch (the View and scope sheet's segmented pattern) picks the mode; Auto,
the default, follows the phone's `prefers-color-scheme`, also when it
changes while the app is open. The meaning of every tone stays in both
modes (mint money in, rose out and over plan, sky a plan, butter a To do,
lavender "think about").

| Preset | Id | Light | Dark | Accent / Splits panel (light; dark) |
| --- | --- | --- | --- | --- |
| 70s Warm | `70s` | oat page, near-neutral cards, soft chocolate ink (the default) | espresso charcoal, warm off-white ink | terracotta #b15e2f / terracotta; lifted terracotta #e8996a / soft terracotta |
| 60s Mod | `60s` | cool off-white page, teal-grey ink; mustard eyebrows, tangerine chips | deep teal | teal #0f7d74 / teal; bright teal #5dd3c5 / soft teal |
| 80s Pop | `80s` | lilac-white page, deep indigo ink; electric violet eyebrows, aqua chips | near-black indigo, neon accents | hot magenta #c2108f / magenta into electric violet; neon magenta #ff7ad8 / neon pink into lilac |
| Modern | `modern` | cool grey-blue page, white cards, crisp fintech | slate blue | indigo #4f46e5 / indigo; soft indigo #a9a5ff / periwinkle |
| Black & White | `mono` | grey page, white cards, black ink | white on black | near-black #1a1a1a / black; near-white #f0f0f0 / light grey |
| Code | `code` | Solarized-style base2 page, base3 cards (Code Light) | the terminal look it always had (Code Dark) | blue #1f6aa5 / Solarized orange; cyan #56d4dd / amber #e3b341 |
| Midnight Calm | `midnight` | dusky moonlight-blue page, navy ink, sage eyebrows, low-contrast cards | deep navy ink, moonlight-blue text, sage eyebrows | slate blue #3a5f8f / slate navy; moonlight blue #a6c4ea / moonlight blue |
| Gen Z 2026 | `genz` | soft pink-grey page, digital lavender, bubblegum eyebrows, acid-lime chips | near-black page, lavender, bubblegum eyebrows | digital lavender #7652e0 / lavender; light lavender #c4adff / acid lime |
| Futuristic | `future` | chrome-grey page, graphite ink, steel-blue eyebrows, ice-blue chips | obsidian page, chrome-grey cards, ice-blue eyebrows | deep cyan #00788f / graphite into obsidian; cyan glow #6ae0f7 / chrome silver |

60s Mod (teal, mustard, tangerine) and 80s Pop (hot magenta, electric
violet, aqua) used to share a teal; since 2026-10-13 they differ at a
glance in page, accent, eyebrow, chip and Splits panel, which
`tests/colour-presets.test.mjs` checks by Lab distance and hue, along with
each newer preset's own hues (Midnight's navy and sage, Gen Z's lavender,
bubblegum and lime, Futuristic's cyan and grey Splits panel). The newer
sheets were tuned with the contrast rules below; their light pages sit at
different lightness so no two presets share a page.

Each preset's identity shows beyond the accent, the same way in every
preset and mode:

- **Surfaces.** `--bg` is the body behind the header, `--page` the page a
  route sits on (the route's `.panel`, edge to edge on a phone) and `--card`
  the lead and metric cards on it. The page is never plain or near-white
  (Lab lightness 84 to 94.5 with some hue in light modes; 16 or less in dark
  ones). A card is a soft step lighter than the page (3 to 14 in Lab
  lightness, in both modes) with a `--card-border` hairline and a gentle
  `--card-shadow`: the Summary, Month and Entries lead cards
  (`.lsd-card`), the Summary and Entries metric pills, and the Support rows
  (`.lsd-rows`). A toned pill keeps its soft tint, now 60% of the fill over
  `--card` (`.money-soft`).
- **Chrome.** `--chrome-surface` (the tab bar, the Support bar, the round
  floating buttons and the header's period controls) is a light tint of the
  preset in light modes and a lifted surface in dark ones.
- **Second colour.** `--eyebrow` is the preset's second colour (70s mustard,
  60s mustard, 80s electric violet, Modern cyan, Code magenta in light
  and violet in dark, Midnight sage, Gen Z bubblegum, Futuristic steel
  and ice blue; Black & White a grey). Section eyebrows
  (`.financial-insight-label`, "Ethan's money insights") and the lead
  card's eyebrow (`.lsd-eyebrow`) use it. Plain chips (`.lsd-chip`) take
  `--chip`, a soft tint of a preset hue.
- **Categories and people** come from the preset's own `--cat-*` palette.

How it works:

- **Tokens.** Every colour in the stylesheets is a token. Besides the
  `:root` tokens above, `--paper-rgb` is every white surface,
  `--on-strong-rgb` the text on a strong fill (accent buttons, the Splits
  panel), `--splits-rgb` / `--splits-deep-rgb` the Splits panel and
  `--accent-rgb` / `--accent-strong-rgb` the accent tints. A few hand-tuned
  70s shades are written as `var(--cream-rgb, 255 250 246)` (also
  `--blush-rgb`, `--on-strong-tint-rgb`, `--accent-deep-rgb`,
  `--accent-ink-rgb`, `--ink-rgb`, `--muted-rgb`): only a preset sets them,
  so the default keeps each shade exactly. Shadows and modal scrims stay
  neutral dark in every preset. New CSS uses these tokens, never a raw
  colour. On the tinted page the strong accent is a mark (a ring, an icon,
  large text, 3:1); small accent text on the page uses `--accent` (70s Warm
  Light's strong accent is 3.67:1 on the page): the text actions
  (`.subtle-action`, `.lsd-quiet`, the Show more rows), the phone's month
  carets and steppers and the Splits strip's New and All. The label on an open
  phone tab pill is `--tab-pill-ink`, `--accent` in a light mode and
  `--accent-strong` in a dark one (the dark sheets set it).
- **Sheets.** A preset in a mode is one small stylesheet,
  `public/palettes/<id>-<light|dark>.css` (about 2.5 kB, minified by the
  build like `styles.css`): seventeen sheets, every pair but the 70s Warm
  light default, which is `:root` of the first-screen CSS. A sheet
  overrides the tokens under `:root[data-palette="<id>"]` with
  `:not([data-mode="dark"])` (light) or `[data-mode="dark"]` (dark); 70s
  Warm's dark sheet uses `:root:not([data-palette])[data-mode="dark"]`. Dark
  sheets set `color-scheme: dark`. Black & White's type rules and Code's
  monospace headings are in both of their sheets.
  `src/client/colour-presets.js` lists the presets (name, four swatch dots
  per mode) and the modes; `applyColours({ presetId, mode })` stores both
  (the defaults, 70s Warm and Auto, as nothing), loads the sheet, then sets
  `data-palette` and `data-mode`; a later choice wins over a sheet that
  arrives late.
- **Before the first paint.** The inline script in `index.html` reads
  `localStorage["monies-map:palette"]` and `["monies-map:colour-mode"]`,
  resolves Auto with `matchMedia("(prefers-color-scheme: dark)")`, sets
  `data-mode` (always) and `data-palette` (for a known non-default id), and
  writes the sheet's `<link>` into the head, so the sheet blocks the first
  paint and the default never flashes. Blocked or empty storage means 70s
  Warm in Auto. In Auto it listens for the phone switching, loads the other
  sheet and flips `data-mode` once it is in.
- **Category, person and group colours.** They all come from the category
  palette, so `src/client/palette-colour.js` (`paletteColour`) hands each to
  the page as `var(--cat-<70s hex>, <70s hex>)` and a preset sets one
  `--cat-*` token per palette colour in each mode (dark modes lift them so
  they read on the dark page). Stored colours never change. The donut keeps
  the 70s colour in its `fill` attribute and draws the preset's through
  `style`.
- **Black & White** shows money direction in the type as well as the grey,
  in both modes: money in is bold, money out and over plan italic, a plan
  dotted and a To do wavy underlined; hidden amounts keep none of it.
  Categories are greys told apart by icon and name. Its dark mode is white
  on black.
- **Dark modes** use dark fills with bright inks, and a bright accent and a
  soft, light Splits panel with near-black text on them (dark text keeps
  4.5:1 on a light panel; light text on a dark accent could not also read
  as accent text on the dark page).

`tests/colour-contrast.test.mjs` runs every check against all eighteen
preset and mode pairs: money inks on the page, cards, panel, paper, chips,
soft tint (over the page, a card and the panel), full fill and Splits wash;
text, muted and eyebrow on every neutral surface; the accent; text on a
strong fill; the card step, hairline and shadow; a tinted (never
near-white) page; soft (light) or dark (dark) fills; the money tones told
apart (in, out, plan, To do and think by Lab distance, and from the text;
type in Black & White); person and group chips. `tests/colour-presets.test.mjs`
checks that each sheet sets every colour and surface token, every
preset-only token the stylesheets read and a `--cat-*` colour for every
palette colour the client draws, under only its own selector; that light
and dark differ, Black & White Dark is white on black and Code Dark is the
old Code; that pages differ between presets and the eyebrow is a second
colour; that the category colours read (3:1 on the panel, paper and card,
glyph 3:1 on its tint, label 4.5:1) and stay 8 apart in Lab; that the
Settings swatches match each mode's tokens; and it runs the `index.html`
script against a stand-in page (stored choice, Auto on a light or dark
phone, blocked storage, the phone switching).
`tests/e2e/colour-presets.spec.js` chooses a preset and each mode
(attributes, tokens, the page surface, storage), follows Auto with
`emulateMedia` at load and live, reloads with the dark sheet held back (the
first frame already shows the preset and mode), checks a donut segment and
the lead card, and blocks storage.

## Person Colour

Each person keeps one colour across the app, from the 70s category palette:
`src/client/person-colour.js` (`getPersonColour`) gives Tim dusty teal
(#46788E), Joyce mauve (#B97680), Splits-linked rows the terracotta
(#BF7D51, unchanged) and any other owner (Shared) a stable pick of warm
grey, grey teal, olive, terracotta, deep teal or plum. Entries draws it as the row's 5px edge; the Import inbox
owner groups use `getPersonColourVars`: a chip (16% tint, `--person-ink`),
the solid account edge, a 10% header band and a 6% wash on alternate
months. Each statement card on the import review starts its name with the
account owner's chip (`.statement-card-owner`, the same chip). `--person-ink`
is the colour 55% into the chocolate `--text`, 5.2:1 or more on the chip,
band and wash (`tests/colour-contrast.test.mjs`). Any later per-person cue
reuses these, never new hues.

## Money Colour

Money is coloured only by its direction or outcome, and only through the
money tones. `src/domain/money-tone.ts` decides a tone (projections carry it
as a DTO field where the server builds the figure: metric cards, split group
balances, split activity); `src/client/money-tone-class.js` renders it as
`.money-<tone>` at one strength per element.

| Tone | Means | Colour |
| --- | --- | --- |
| `in` | money in or a good outcome: income, a refund, received, owed to you, on or under plan, savings made, a matched statement | avocado (mint ink) |
| `short` | a deficit, over plan, income still to come, a debt you owe, a statement that is off | brick red (rose ink) |
| `plan` | an intention: planned income, planned spend, a savings target | dusty teal (sky ink) |
| `caution` | something needs a check (a statement not yet checked) | dark mustard on harvest gold (butter ink) |
| `out` | money out in a list: an expense row, a negative day, an Imports expense row, a settle-up you paid (with its minus sign) | brick red (rose ink), text only |
| `neutral` | transfers, zero, counts | plain chocolate ink |

Exactly on plan, and a fully allocated budget, count as `in`; zero
realized savings and no income yet are `neutral`.

Three strengths, never two on one element:

- **Text only** (lists and tables, the default): only the amount's text
  takes the ink; no fill, no border. Entries row amounts and daily net, Month
  Actual and Variance columns and totals, Plan vs actual's detail
  figures, Splits activity (`you lent`, `you borrowed`, `you received`,
  `you paid`),
  Settings statement health, Imports preview amounts and statement rows, and
  the planned cards on Month, and the planned spend in the Summary lead.
- **Soft tint** (compact summary objects): the fill at 60% with a hairline
  in the same hue, and every line in the ink. Summary's Income and Saved
  pills, Month outcome cards (actual income, actual spend over plan,
  realized savings, remaining budget, spend gap), the Entries top's pills with a direction (income,
  difference; the Spent lead, Transfers and Outflow stay plain ink), wallet pills by statement health, and a statement movement
  that is off. Plans stay text-only so a row of cards does not read as a
  traffic light. Balances on the Splits orange (the group tiles) stay plain
  text with no chip: the owner found tinted chips too much there. The
  group's lead card is white, so its balance figure takes the money tone as
  text (mint owed to you, rose when you owe, plain ink at zero and when
  hidden), never a fill.
- **Emphasis** (rare, one per area): the full fill for a banner that needs
  attention: the import statement result, the overlap mismatch hint, and a
  statement card's bank charges and notices (`.statement-bank-charges`, full
  rose with its ink).

The lead card's actual-vs-plan bar (Summary, the Month top, each Intent vs
Outcome month, the Month plan sheet) takes the tone's ink as its fill: the
track a light sky, the fill the muted grey, or rose when over plan.

`tests/money-tone.test.mjs` pins the rule; `tests/e2e/money-tones.spec.js`
reads the computed colours on Summary, Month, Entries and Splits, including
hidden money; `tests/money-colour-guard.test.mjs` fails when a stylesheet
colours with the old raw greens and reds, or a component picks a colour
class by hand.

### Category palette

`src/domain/category-palette.ts` holds the 31 category colours (plus the
fallback), one per former colour, each in a faded 1970s family: harvest
gold, mustard, avocado, olive, rust, burnt orange, tan, brown, dusty teal
(from sea green to denim) and mauve (from lilac through plum to dusty rose).
A category keeps its role's feel where it can (Income and Salary avocado,
Food and Groceries burnt orange, Home and Transfer rust, Travel and Family
denim teal). Each colour is at least 3:1 on the cream panel so a donut
segment or icon reads there, and no colour goes past chroma 52 (faded
print). The closest pair is 8.6 apart in Lab; the original palette had two
oranges 3.0 apart. A category's surface is a faded tint of its colour and
its ink mixes the colour with the chocolate text: an icon's glyph mixes it
70% on its tint (16-34% of the colour); a donut percentage mixes it 62% for
4.5:1. Stored colours are never rewritten: the category DTO
(`app-repository-categories.ts`) shows a former colour, or a calm pastel
colour the picker saved before the 70s palette, as its 70s one and darkens
any other colour toward the text ink only as far as 3:1 on the panel needs,
so the picker, the donut and every icon agree. Split group chips and entry
owner cues draw on the same colours.

| Category (demo) | Former | Colour | Family | On the panel | Glyph on its tint | Label on the panel |
| --- | --- | --- | --- | --- | --- | --- |
| Income | #1F7A63 | #566432 | avocado | 6.22 | 4.86 | 8.37 |
| Transfer | #C97B47 | #AA6647 | rust | 4.32 | 3.99 | 6.56 |
| Savings | #7C8791 | #6E858A | dusty teal | 3.77 | 3.79 | 6.01 |
| Investments | #8FAE4B | #918E54 | olive | 3.28 | 3.50 | 5.42 |
| Salary | #22B573 | #758C4D | avocado | 3.62 | 3.69 | 5.84 |
| Extra Income | #D5A24B | #B48639 | harvest gold | 3.17 | 3.41 | 5.29 |
| Other - Income | #B8875D | #A98466 | tan | 3.29 | 3.49 | 5.42 |
| Apps and software (the retired monthly subscription category's colour) | #E96A7A | #B97680 | mauve | 3.41 | 3.54 | 5.57 |
| (the retired yearly subscription category; kept for a household that still has it) | #F08FA0 | #9F667B | mauve | 4.36 | 4.03 | 6.60 |
| Food & Drinks | #F7A21B | #C67D3F | burnt orange | 3.17 | 3.39 | 5.29 |
| Healthcare | #D4B35D | #A58F45 | mustard | 3.07 | 3.37 | 5.17 |
| Family & Personal | #4F8FD6 | #46788E | dusty teal | 4.68 | 4.24 | 7.03 |
| Baby & Kids | #7EBDC2 | #699696 | dusty teal | 3.17 | 3.46 | 5.35 |
| Home | #F85A53 | #C36351 | rust | 3.89 | 3.76 | 6.13 |
| Church | #F062A6 | #A77899 | mauve | 3.51 | 3.62 | 5.69 |
| Tax | #CC63D8 | #7A587D | mauve | 5.77 | 4.67 | 7.95 |
| Groceries | #F08B43 | #B16739 | burnt orange | 4.17 | 3.91 | 6.41 |
| Travel | #567CC9 | #2C627C | dusty teal | 6.46 | 4.99 | 8.72 |
| Loans | #A06C5B | #7E584A | brown | 6.01 | 4.75 | 8.13 |
| Sports & Hobbies | #66D2CF | #619989 | dusty teal | 3.16 | 3.45 | 5.34 |
| Bills | #62C7B2 | #53806F | dusty teal | 4.34 | 4.07 | 6.65 |
| Education | #7D86F2 | #7C7998 | mauve | 4.03 | 3.91 | 6.27 |
| Insurance | #5EA89B | #376966 | dusty teal | 6.02 | 4.81 | 8.29 |
| Fees | #8B78E6 | #625A7A | mauve | 6.23 | 4.87 | 8.36 |
| Beauty | #D56BDD | #816C93 | mauve | 4.51 | 4.14 | 6.77 |
| Entertainment | #FFA51A | #986C29 | harvest gold | 4.50 | 4.09 | 6.74 |
| Shopping | #D86B73 | #92535F | mauve | 5.60 | 4.57 | 7.80 |
| Gifts | #C98A5A | #8E6849 | tan | 4.81 | 4.25 | 7.03 |
| Other | #717379 | #7D7369 | brown | 4.49 | 4.13 | 6.73 |
| Public Transport | #56A4C9 | #568C99 | dusty teal | 3.62 | 3.71 | 5.89 |
| Taxi | #BDD93C | #7E7541 | olive | 4.51 | 4.12 | 6.75 |
| fallback | #6A7A73 | #8B897A | olive | 3.41 | 3.58 | 5.58 |

Raw colours elsewhere are only neutrals or the terracotta accent the Splits
theme is built on; `tests/money-colour-guard.test.mjs` fails on any other
raw colour in a stylesheet, or a script colour outside this palette.

## Split Currency Display Contract

Every stored amount is in hundredths of its own currency whatever that
currency's minor unit: a ¥12,000 travel expense is `amountMinor` 1,200,000.
`formatCurrencyMinor(amountMinor, currency)` in `src/domain/split-currency.ts`
is the one formatting boundary for a split currency, shared by the Worker
(the group pill `summaryText`) and the client. It uses the currency's own
fraction digits through `Intl.NumberFormat` (JPY `JP¥12,000`, SGD `$12,000.00`,
KWD `KWD 1,234.500`), widens to two digits only when the stored hundredths are
not whole units, and normalizes a malformed code to SGD like
`normalizeSplitCurrency`. No currency is special-cased.

On the client, `moneyWithCurrency(valueMinor, currency)` wraps it with money
privacy, and `money` stays the SGD home-currency formatter. A Splits surface
that shows a group or record amount passes that currency: the group pill, the
totals strip, the expense dialog's share preview, activity cards, history
rows, archived settle-up summaries, same-currency match deltas, checkpoints,
the Splits financial insight facts and the category donut (`SpendingMixChart`
takes an optional `currency`; the donut is built on the page from the open
group's activity by `deriveGroupFigures`, `split-open-period.ts`, so it is
always in the group's currency). `moneyStep(currency)` names the
smallest stored step for the odd-cent choice and is not masked, because it is
a unit label rather than a balance. A home-currency (SGD) ledger amount shown
next to a foreign split amount keeps its own SGD formatting. An entry's
`linkedSplitShares` are already in the entry's home currency (each person's
home share of a travel split, computed in `app-repository-entries.ts` with
`homeCurrencyShareAmounts`), so Entries and Month format them with `money`.

## Route Work Status Boundary

The shell knows whether the active route is ready and whether any protected
workflow is open, from the owners themselves, never from DOM queries, network
idle or an old page left on screen. `route-work-status.js` is pure: the route
key (`buildRouteIdentity` → `buildRouteWorkKey`), an owner registry, a
required-fetch counter and `deriveRouteWork`, which returns
`{ routeKey, ready, busy, requiredCount, usable, reason }`.
`use-route-work-status.js` holds the React bindings. App wraps the rendered
route in `RouteWorkProvider` with the active key, or `null` while a previous
page is still shown. Route panels call `useRouteWorkReport({ ready, busy })`;
only Entries reports real readiness because it owns its page DTO, and App
checks its own route data against the active request. Delegated editors and
list rows call `useRouteWorkBusy(busy)`, which registers nothing until they
are busy. Required refreshes the shell awaits outside its loading counter run
inside `withRequiredWork`. Optional prefetch, banner and AI work is never
counted. Owners keep their drafts; the registry holds only booleans.

## Shell Presentation Boundary

App owns shell state, queries, URL normalization and every handler. Its
chrome is presentation in four modules, all in the entry chunk:
`app-shell-status.jsx` (environment badge, loading and error screens),
`app-shell-navigation.jsx` (route tabs and the "More pages" menu),
`app-shell-period-pickers.jsx` (`PeriodMonthPicker` for the single month
and both range ends) and `login-registration-dialog.jsx`. They take
explicit props, never App state wholesale.

Render crashes are contained by `screen-error-boundary.jsx`. One boundary
wraps only the active page, so navigation keeps working: it shows an in-app
fallback with "Try again" (reloads the page data through
`retryActivePageLoad`, then redraws) and "Reload app". It clears itself when
a navigation starts and again when the requested page settles, because the
previous page stays on screen while the next one loads. A second boundary in
`main.jsx` wraps the whole app and can only offer a reload. A page whose code
failed to download also gets only "Reload app", because `React.lazy` keeps a
failed load failed until the page reloads.

## Shared States

`ui-states.jsx` is the one presentation for "nothing here", "this failed",
"this screen failed", notices and loading; callers pass copy from
`copy/en-SG.js` and own every retry handler. Its stylesheet is
`ui/states.css` (imported by `ui-states.jsx`, so it rides with the entry chunk
and never grows `public/styles.css`; the old `.app-loading-*` and
`.import-stale-banner` rules were removed from `styles.css` for it).

Every state follows Lead · Support · Detail: **one clear lead** (the title, 1.08
rem 800, what is missing or what failed), **one quiet support line** (what to do
about it, 0.94 rem 500, muted, or the tone's ink on a pastel surface), a
**technical Detail** line only where there is one (0.76 rem), and **one primary
action** at the bottom (the `BottomActions` bar: primary last, any other action
quiet beside it). On a phone the primary is full width and at least 50 px tall;
a screen-level state is centred in the viewport (`is-screen`, `min-height:
min(60dvh, 26rem)`) so its action lands mid-screen, not under the status bar.
Colours are tokens only (`data-tone`: `rose`, `sky`, `butter`, `mint`).

- `EmptyState` renders an empty section as one muted line, or, with a `title`
  or an `action`, as a white Lead card (the strong lead shadow, an optional
  44 px icon bubble) saying what is missing, why or what next, and the one next
  step (`action`; `secondary` beside it). `compact` is the same lead and
  support with no card, for a section whose action is nearby (the spending-mix
  empty, the empty Ask chat). Where an action exists it reuses the page's own
  handler and label: Entries with no entries ("+ Add entry"), Entries with
  filters on ("Reset filters"), Splits with no activity ("+ Add expense"), no
  groups ("Create group") and a search with no results ("Clear search"), the
  empty Imports queue ("Select file", opens the file chooser).
- `InlineError` renders a failure inside a section as `role="alert"`, with
  an optional retry button; forms, dialogs and the mobile sheet use it.
- `ErrorPanel` is the screen-level failure: a rose card (pastel fill, rose ink,
  no shadow). `ShellErrorScreen` (shell, reference data and first page load),
  the page error inside the shell, the Entries load error, the FAQ guide
  failure and the screen error boundary all render it, so each is an alert
  with the same layout: the title, the plain-language detail
  (`common.loadFailedDetail`), and a primary `lsd-primary dialog-primary` retry
  (the boundary's "Reload app" is a quiet `lsd-quiet` button beside it). The
  technical reason ("Page request failed with status 503") is not shown: a
  server or network failure adds one plain Detail line, "We couldn't reach your
  data just now." (`describeLoadFailure`, passed as `technical`), and the card
  keeps the reason as `data-technical-detail`. A stored code (credit_card, a
  category slug, a hex colour) is never shown either; screens use the label
  maps in `src/client/enum-labels.js` (`tests/raw-enum-guard.test.mjs`).
- A phone sheet that App opens lazily (View and scope, Pick a month) sits in
  its own `ScreenErrorBoundary level="section"`, so a chunk that cannot load
  leaves the page, the tab bar and the sheet's close in place. A lazy chunk's
  stylesheet that fails to download is ridden out (`preload-recovery.js`,
  Vite's `vite:preloadError`): the sheet opens, perhaps unstyled. Every
  boundary crash and every ridden-out stylesheet is also posted once per page
  load to `/api/error-diagnostics/record` as source `client_crash`
  (`client-crash-report.js`): the message, a trimmed stack, the component
  stack and the page's path only, so the next report is read from Settings,
  Error diagnostics (`app_error_diagnostics`).
- `StateBanner` is a notice above a page: the refresh failure notice (butter,
  "Refresh now" primary, "Dismiss" quiet) and the import inbox banner (sky,
  "Open import inbox" primary). Pastel fill, the tone's ink, one primary action
  of at least 48 px, full width on a phone.
- Loading, first load: `ShellLoadingScreen` (app-shell-status.jsx) shows the
  header and the page's own blocks as quiet placeholders (`.state-skeleton`,
  `SKELETON_SHAPES`: Summary = chips, lead card, insight lines, a chart card;
  Entries = totals strip, insight lines, filter bar, a day of rows; Splits =
  group row, lead card, a day of rows; any other page = lead card and rows) with
  one support line ("Loading..." plus what the shell reports, and the seconds
  after five). No buttons and no figures, so hidden money has nothing to leak.
  Placeholders shimmer only when the person has not asked for reduced motion.
  They never take their own height from data: heights are fixed per block so
  the page replaces them without a jump.
- Loading, later: while a route fetches with the previous page still on screen,
  `AppLoadingOverlay` is one sky pill (`.state-pill`) at the right just under
  the header (clear of the period picker and of the Entries card's Combined
  button), with percent, detail and seconds in its tooltip; only a problem is
  spelled out. The Entries page's own refresh uses the same pill
  (`entries-page-loading`), rendered into the same route grid (not inside the
  card, whose backdrop blur would make it the containing block) and hidden by
  CSS while the shell's pill shows, so at most one notice is visible
  (`tests/e2e/loading-notice.spec.js`).

A page load that fails after the person navigated shows the page
`ErrorPanel` inside the shell, and hides the previous page. Otherwise the
previous page's figures would stay on screen under the new tab or period.

- Navigation and the period picker stay usable.
- "Try loading again" runs `retryActivePageLoad`, and the panel stays up
  (showing "Working...") until the retry settles.
- The previous page is hidden (`display: none` on `.route-page-body`), not
  unmounted, so a draft on it survives the failure and the retry.

Entries can learn that a month failed when the shell does not. Another
tab's save during a month switch clears the Entries cache twice, which
cancels the shell's own load of the page, so the shell stays silent. The
Entries owner then holds a `loadError`, and the panel shows the same page
`ErrorPanel` in place of its totals, insight, filters and rows. It never
shows the previous month's rows or "No entries match this view." Its "Try
loading again" runs the shell's `retryActivePageLoad` (the `onRetryPageLoad`
prop), so the shell and the list recover together. Open drafts and sheets
stay mounted. The split follows the rest of the app: no page for this
request yet means the error panel, while this request's own rows on screen
mean the refresh notice.

Dialogs and sheets that write keep their draft until the write succeeds.
The Month "Match bill or dated payment" dialog (desktop) and sheet (mobile) show
"Saving...", take one submit (a ref guards double clicks), and check the
response. Escape, Cancel and the close button are ignored while the save
is in flight. A failure keeps the dialog or sheet open with its draft and an
`InlineError`; only a success closes it and refreshes the month.
The other Month writes follow the same rule: plan and income row deletes
(the `DeleteRowButton` confirmation shows "Working..." and keeps the row
with the error), the row note and month note dialogs (the table and note
card change only after the save succeeds), and duplicate, reset and delete
month (a failure keeps the Actions popover or confirmation dialog open).
The reset and delete confirmation dialogs render beside the Actions popover,
not inside it, because closing the popover unmounts its content.

## Desktop Chrome

The desktop (761 px and wider) header, scope switches and totals follow
Lead · Support · Detail with one set of tokens in `:root` of
`public/styles.css`, next to the phone's `--chrome-*` tokens: `--radius-control`
(10 px: tabs, period buttons, period box, eye, pills inside a group),
`--radius-group` (14 px: a segmented group),
`--track` (the grey a group sits on, the text ink at 6%), `--shadow-raised`
(a selected segment), `--shadow-pop` (the period picker; both shadows are
colour tokens every colour preset sets, and the radii and type sizes are
layout tokens the same in every preset),
`--type-title` (1.7 rem), `--type-control` (0.875 rem) and `--type-small`
(0.78 rem). The block is "Desktop chrome" in `styles.css`, after
`.pill-disabled`, so the page-width header tightening below it still wins.

- Lead: the page title (`.panel-head h2`, and Month's month name, in ink) is
  the same 1.7 rem on every page. The controls around it are Support and stay
  quiet.
- One control height: the view pills' group, the tabs, the period buttons, the
  period box and the eye are all 36 px, so the header is 57 px tall and stays
  one row at 1,440 px, at 1,280 px with the Ask panel docked (a page 920 px
  wide) and at 1,024 px.
- Segmented groups (view pills, Entries and Month scope, Summary's scope
  switch) are a grey track; the selected segment is raised white at weight
  600, never terracotta. The active person's pill takes that person's colour
  (`getPersonColourVars`, set inline in `App.jsx`, read only while the pill is
  active), the same colour as the Entries row edge. Household is raised
  white. The Summary month row (`.summary-focus-button`) uses the same track
  chips with a raised white selected one, and wraps to a second line instead
  of clipping at the page edge.
- A period that does not apply to the page (Splits, Settings, Imports, FAQ, Check my
  books; `.period-nav-cluster.is-passive`) reads as a plain label with dimmed,
  inert arrows, not as a disabled box. A page that uses the period keeps the
  bordered box and live arrows.
- Totals: the Entries top and its search bar are "Entries top"'s
  (`entries-overview.jsx`, `entries-route.css`); this block does not restyle
  them. Month's totals are the Month lead card's (see "Lead · Support ·
  Detail").
- Bundle: the Entries-only date and empty-state base rules live in
  `entries-route.css`, and rules for classes no component renders were
  removed from `styles.css`, so the block adds few first-screen bytes.
- Proof: `tests/e2e/visual-structure.spec.js` (computed heights, radii, person
  colour, title size, quiet selected states, narrow-page clipping and passive
  period at 1,440, 1,280 docked and 1,024 px) and
  `tests/e2e/header-tab-fit.spec.js`.

## Phone Chrome

The phone's floating chrome follows Lead · Support · Detail (below) and one
set of tokens in `:root` of `public/styles.css`: `--chrome-edge` (12 px, the
inset of the tab bar, the Support bar and the round buttons, so their right
edges line up), `--chrome-radius` (22 px), `--chrome-surface`,
`--chrome-shadow` and `--sheet-radius` (24 px, every bottom sheet). Every
target is at least 44 x 44 px and nothing wraps or scrolls sideways at 375 px.
A control smaller than that keeps its look and carries a centred invisible hit
area (the phone block before "Money tones" in `public/styles.css`); a field, or
a control a parent would clip, grows instead. `tests/e2e/phone-tap-targets.spec.js`
measures what a finger reaches on Summary, Month, Entries, Splits, Imports and
Settings. The Month plan rows' category icon and actual-amount links are left to
the plan-table redesign.

- One dock (2026-12-18, owner's audit: the bars covered about 19% of the
  screen, 25% with the round buttons, and the first row could sit under the
  person bar). The Support bar sits right on the tab bar, 4 px above it, so
  the two read as one dock, and nothing floats above it: the money eye is
  the ••• menu's last row (`MoneyMenuRow` in `app-shell-navigation.jsx`,
  "Hide money totals" / "Show money totals", `aria-pressed`, hidden on a
  wide screen where the header keeps its eye), the Entries + sits beside the
  bar's row (the bar leaves it 62 px), and Splits' "Add expense" sits beside
  the person bar. The bar repeats no month arrows (the header has them). The
  dock covers 124 px of a 844 px phone on Summary and Month (was 180) and
  about 130 px on Entries (was 262); the page's bottom padding follows
  (152 px, 197 px while the context line takes its own row,
  `body[data-island-stacked]`). While picking entries the tab bar steps
  aside, so the pick bar carries the money eye on a phone. Proof: `tests/e2e/mobile-chrome.spec.js`,
  `tests/e2e/money-insights-phone.spec.js`.
- Support bar (`.mobile-context-sticky-bar` in `App.jsx`): one white surface
  (chrome radius and shadow, no border-radius or shadow on anything inside it),
  48 px tall, 76 px above the bottom: the person chip, the scope as quiet text
  and a caret in the trigger, then the month control (Summary tab: the month
  chip). The household gets a neutral chip. A long name gives way: the chip
  ends in an ellipsis, while the scope words and the month chip never do
  (the heavy household's names overlapped the month at 320 to 390 px).
- View and scope sheet (`mobile-context-sheet.jsx`, its CSS and
  `copy/mobile-context-copy.js`, a lazy chunk): Lead is who you are viewing,
  a large person chip with the scope name and what it counts
  (`messages.views.scopeHint`); Support is the view and the scope as two
  segmented groups (`role="group"` named `View` and `Scope`, `aria-pressed`
  chips, 44 px); Detail (Entries only) is the filters as quiet 48 px rows
  (label left, value and chevron right) opening the existing pickers
  (`EntriesFilterStack` with `hideActions`). `Reset filters` (Entries only)
  and `Done` are the bottom bar (`BottomActions` with `is-sheet-bar`), `Done`
  last under the thumb. A grab bar and a swipe down close the sheet
  (`SheetSwipeDismiss`, nothing to lose).
  The choices are unchanged: a person keeps the sheet open, a scope or the
  household closes it, Reset keeps it open; every one sets the same URL params
  (`view`, `scope` or `entries_scope`, `entry_*`).
- Chunking: the dialog itself (Radix Dialog, with the header's month
  pickers and the "More pages" popover in `shell-overlays.jsx`) loads after
  the first screen through `shell-overlays-loader.js`: once the page is
  usable, or the moment its trigger is tapped. `App.jsx` always renders the
  trigger button, with the attributes Radix would give it, and a tap before
  the code arrives opens the dialog when it does. The inside is a further
  `lazy` chunk (with the swipe code and the filter stack). Neither lazy
  module may import modules App imports (the inside receives the person chip
  as an element): doing so makes the bundler split the entry chunk and
  `check:bundle` fails on file count.
- The Ask tab has an identity of its own: its icon and label are `--accent`
  in semibold (600) even while another page is open, and open it is the same
  pill as the others with a stronger accent tint (18% `--accent-strong`, a 40%
  edge, label 700 in `--tab-pill-ink`; the others' open pill is 12%). Only tokens, so every colour
  preset follows; `tests/colour-contrast.test.mjs` checks the label on the bar
  and on the open pill for every preset.
- The round + button (54 px, accent fill with the same lift in the
  accent's shade) shares the tab bar's right edge, centred on the Support
  bar's row. On Splits the receipt button is a 44 px pill with its icon and
  "Add expense" (`messages.shell.addSplitsExpenseShort`; accessible name
  "+ Add expense") at the person bar's height, which leaves it 160 px; a
  wide screen keeps the round receipt button. The More pages popover uses the chrome radius and lift and 44 px
  rows. Proof: `tests/e2e/mobile-chrome.spec.js`.
- The direction button (`scroll-direction-fab.js`, Go to top / Go to
  bottom) shows for five seconds while a long Summary, Month, Entries or
  Splits page scrolls. It wears the chrome surface, hairline and lift with
  the month arrows' `--accent`, and draws lucide's chevron-up / chevron-down
  at their 19 px and 2.2 stroke (never a text glyph;
  `tests/scroll-direction-fab.test.mjs`). It sits at the bottom centre 16 px
  above whatever floats there: the island, its stacked context row, the
  From Ask chip or the Splits group bar; on a wide screen above the floating
  bar. Proof: `tests/e2e/context-scroll-shortcuts.spec.js`.
- The desktop floating bar sits at the bottom left on the Ask field's
  baseline; below 1226 px, where it would cover the Ask field and the + or
  receipt button, it sits just above them, and beside a docked Ask it
  narrows to the space left of the panel. It is at least 760 px wide and
  grows to its controls (`width: max-content`, never past the window), so
  the scope ("Direct + Shared" beside Plan | Simple and the month on Month)
  is never cut to "Direct + Shar…"; only in a window too narrow for it does
  the scope wrap onto two lines (`context-scroll-shortcuts.spec.js`, 1280,
  1440 and 1920 px).

## New Look

Settings' "Try the new look" (owner decision, 2026-12-18; phase 1). A
per-device switch (`new-look-switch.js`: `monies.newLook.v1` through
`deviceStorage()`, `isNewLook()`, `useNewLook()`; default off, changes at
once, another tab follows) that swaps how the app is reached and drawn,
never what it records.

- Loading: the switch is the only first-screen part. App, Summary and
  Entries reach the rest with `import("./new-look.jsx")` only while it is
  on (`NewLookShell`, `NewLookHome`, `NewLookStrip`, `new-look.css`, the
  Inter Tight font link). The new-look modules
  import no first-screen module (a module shared with this chunk would be
  split into a first-screen file of its own): money privacy is a prop,
  colours and money formatting are written locally.
  `tests/first-screen-structure.test.mjs` and `check:bundle`
  (`findNewLookInFirstScreen`) fail when any of it loads with the first
  screen. Off, App renders exactly as before (`main.shell`, no new-look
  attributes or requests). On, nothing draws in the old look first: the
  switch sets `html[data-new-look]` (which every new-look stylesheet is
  scoped under) as it loads, before the first render, and follows every
  change; App starts `new-look.jsx` at boot beside the first reads, and
  the switch starts the two page-group stylesheets pages ask for
  themselves (`loadNewLookImportsStyles`, `loadNewLookSettingsStyles`, at
  boot and when it is turned on). Those loaders live in the switch, so a
  page that asks for them with the switch off downloads no new-look file
  (`tests/e2e/new-look.spec.js` checks each page's first frame).
- Shell (`new-look-shell.jsx`, rules in `new-look-model.js`): the people row
  (current view bold; tap switches view through App's `handleViewChange`;
  a tap or hold on the bold name opens "everything · own only · shared
  only", the existing `direct_plus_shared` / `direct` / `shared` scopes
  through `handleStickyScopeChange`; only a narrower scope shows after the
  name), the month title (Pick a month on Home and Month, the header's
  month picker on Entries), the ask field and the word bar ("home entries
  splits month imports trips settings", always in that order, owner
  decision 2026-12-18: every word 20 px, the current one 800 in the accent
  with a short thick underline, the rest 300 in the soft ink, each tap
  target 44 px or more; a page outside the bar adds its own word after
  the seven; the bar scrolls sideways only to keep the current word in
  view, as little as it can (`wordBarScrollLeft`);
  "trips" opens the trip on now or the latest, reading the trips list
  through its owner `loadTripEvents`, so a tap while it loads adds no
  request; the word is `aria-busy` meanwhile). The shell's today turns over
  at Singapore's midnight and is read again when the app comes back to the
  front (`msUntilNextAppDay`). A sideways swipe more than
  24 px from the left edge moves to the next or previous page in the same
  order (`readSwipe`, `stepPage`), stopping at home and settings (no wrap); parts marked `data-no-page-swipe`, fields, dialogs and
  sideways scrollers keep their own slides. App hides its own chrome with
  `main.shell.is-new-look`; routes and URLs are unchanged. The up and down
  shortcut (`scroll-direction-fab.js`) sits at the left just above the
  foot, clear of the + and Add expense; on a page with an action bar over
  the foot (Imports' commit bar, Home's cards) it sits
  at the top right, below a stuck day header (`--nl-stuck-head-h`); and it steps aside while it would cover a part marked
  `data-keep-clear` (the strip). On the Ask page the foot is the word bar
  only (the page's message box is the ask field) and the box sits above
  it; with the keyboard up the bar steps aside.
- Foot and edges (owner reports 2026-12-19; `new-look.css` "Foot and
  edges", proved on every page and its open states by
  `tests/e2e/new-look-foot-clearance.spec.js` at the three phone sizes with
  an iPhone's safe areas emulated, light and dark). One mechanism, not a
  patch per page: the shell measures the foot (the ask field and the word
  bar, without the home bar's safe area) and sets `--nl-foot-h` on
  `<html>`; every page ends that far plus the safe area above the bottom.
  The page starts below the status bar (`env(safe-area-inset-top)`) and
  scrolls under an opaque band of the page colour there (`.nl-status-band`),
  so no title, row or stuck day header is drawn under the clock. A page's
  one add action floats alone just above the foot, with no band behind it
  (owner report, 2026-12-19: the opaque shelf it sat on, `.nl-shelf`, hid
  the rows under it and is gone): Entries' + and Splits' add expense are
  the same 52 px round button (`--nl-fab-w`, the accent fill; Splits'
  shows a receipt, is named "Add expense" for a screen reader and adds an
  expense to the open split group). A row may pass under it while the page
  scrolls; while it is a child of `<body>` (a child `:has()`, no page
  search) the page ends `--nl-fab-room` (72 px) above the foot, so at the
  end the last row is wholly clear of it, and it steps aside with Ask's
  layer. Splits' floating group bar is not shown in the new look (owner
  decision delegated, 2026-12-19): nothing but the add button floats over
  the list, and the open group stays in the page, in the group strip just
  above its name ("all" opens All groups, a tile switches), with the
  search's own field to clear a search. While rows are picked the page ends above the picked
  rows' bar, which publishes its height (`--nl-pick-bar-h`; it wraps on a
  narrow phone). With the keyboard up Ask's layer is the visible part of
  the screen (`attachKeyboardInset` on the layer, loaded with Ask's files),
  so its way back stays in sight above and the message box below, and the
  word bar, the floats and the scroll shortcut step aside while the layer
  is open. A stuck day header, the foot and the status band are the only
  opaque things allowed over the page's words; of what is small and
  floats only the round add button may pass over a row, and never at the
  page's end.
- Ask layer: the ask field opens the existing Ask (`renderAskDockConversation`,
  popup placement) in a layer over the page. Its top is the way back
  (owner report 2026-12-19): a grabber, and one row "‹ back to {page}"
  (the word bar's word for the page under it, "Back to {page}" to a screen
  reader, the whole row the target) where the "where you were" card was;
  the round button stays ("Close Ask"). A mostly downward pull of more
  than 60 px that starts on the grabber or the row closes it
  (`isPullDown`). The layer is a modal dialog ("Ask"): focus moves
  into it, the page behind (`main`) is inert, closing returns focus to the
  ask field, and Escape closes a sheet, menu or picker open over Ask first
  (`overlayAboveAskLayer`), then the layer. The word bar stays live below
  it. The page it was opened over (route, month, view) is recorded in
  `new-look-bridge.js` (`newLookAskOrigin`, cleared when the layer closes),
  and a chat started there becomes an Ask thread of that page
  (`askThreadPageNow`), not of Ask.
- Ask threads in the shell (DOMAIN.md "Ask Thread"): the ask field's count
  is the threads not archived; its clock opens "Your conversations"
  (`AskThreadsList`) in the layer, with an "Archived" link to
  `AskArchivedThreads` and back. Opening a thread (`resumeAskThread`) goes
  to the page it started on with the layer open. A sideways swipe while
  the layer is open puts the page's thread away (`parkThread`); that page's
  ask field then shows its chip (`askThreadChipLabel`, numbers covered
  while money is hidden), and a tap opens it again. The shell reads the
  thread store (`ask-threads.js`, statically: it has no first-screen
  import) and loads the lists and `resumeAskThread` with the Ask chunk.
- Page insights (owner decision, 2026-12-18; DOMAIN.md "Temporary
  Thread"): with the switch on, `<FinancialInsight>` draws nothing in the
  page and publishes the page's check-in to `page-insights-registry.js`
  (one page at a time, keyed by `pageInsightsKey`; a view, month or scope
  change replaces it; leaving clears it; with money hidden only the key
  and the count). The registry lives in the Money insights chunk and the
  shell never imports it (a module shared with the new look's chunk would
  become a first-screen file): each change is announced as the window
  event `monies:page-insights` and the shell asks once with
  `monies:page-insights-request`. The entry carries the temporary
  thread's lazy component and the block's own parts (`threadParts`: chip,
  openable line, quote and visit hooks), so `financial-insight-thread.jsx`
  imports nothing from the Money insights chunk. The ask field's ✦ is
  then its own button, "Money insights for this page", with a dot
  (`hasNewInsights`: the page's signals and their numbers changed since
  this device opened them; `monies.pageInsightsSeen.v1`); the rest of the
  field opens Ask as before. It opens the Ask layer on the temporary
  thread: the page's messages in its order and words, scrolling, with a
  message box under them. Closing saves nothing and a swipe parks nothing;
  a sent message goes through `startAskFromInsights` to the normal Ask
  turn and becomes a thread of the page. Home publishes Summary's check-in
  (Summary renders `FinancialInsight` beside `NewLookHome`), and the new
  look's Month publishes Month's (`NewLookMonthInsights` in
  `month-panel.jsx`; the new look's Month reports itself ready with
  `useRouteWorkReport` as the classic panel does, so the pace read runs
  and its "If this keeps up" lines are there), built by the same pure `buildMonthCheckIn`
  (`month-check-in.js`) the classic panel uses, from the Month page DTO,
  the Summary page's month row, the pace read and the lead view; the
  classic panel's check-in and its action links
  (`monthCheckInActionTarget`, `monthEntriesLocation`) are unchanged.
- Home, the calm home (`new-look-home.jsx`): one big thing, what is left to
  spend (Summary's lead: plan minus spent), drawn as a number filled with
  ink up to the share left with a 1 px outline above, in one font token
  (`--nl-number-font`: Barlow Condensed Light, self-hosted in `public/fonts/` under the SIL OFL, about 118 px on a 390 phone,
  stepping down for a long amount), "about $X a day for N days" (`new-look-month-model.js`),
  hairline rails with one day marker and one sentence, and the strip on
  one line (as many whole words as fit, then "+N more"). Decision cards come last, at
  the thumb above the ask field, with the only accent on Home: the button
  that names the yes. The cards' source and actions live apart from their
  drawing in `new-look-deck.js` (`useHomeDeck`); their rules (sources,
  grouping, order, the fold, "either of you") in `new-look-deck-model.js`;
  their reads and existing commands in `new-look-deck-data.js`.
- Home's figures (owner decision, 2026-12-19; `new-look-home-figures.jsx`,
  `new-look-home-figures.css`, pure rules in `new-look-home-figures-model.js`,
  `tests/new-look-home-figures.test.mjs`): under the card (under the strip
  when no card shows; the card stays sticky at the thumb, so Home's top is
  unchanged) three sections in the calm style, light words over heavy
  figures between hairlines, no boxes, money tone as text only, named as
  the owner approved them: "this month" (spent, in, kept), "the last 12
  months" (one line a month, newest first, the month's name light, its
  three figures heavy in whole dollars; the name opens that month through
  Summary's `onOpenMonth`) and "coming up · subscriptions and bills".
  Every month's three figures are Summary's lead for that month, the lead
  a one-month Summary shows: `summary-panel.jsx` hands in `leadFor`
  (`monthLeadInputs` and `buildSummaryLeadModel` over the page's own month
  rows; importing `summary-lead-model.js` from the new look's chunk would
  split it into first-screen files). A month with a plan reads as
  Summary's Plan view (spent against the plan, each figure with Open plan),
  one without as its Simple view (spent against what came in). Each amount
  is an openable figure (`spending`, `earned`, `kept`; the month as its
  `data-fig-period`), so View entries totals it. Coming up is Summary's
  (`buildComingUp`, the next 30 days by week), cut to its first 5 charges
  and "N more by …", with no total (a total of what has not happened is a
  pace); not figures. The whole list is one button that opens Summary's
  Coming up sheet (`#summary-coming`, `SummaryTileSheet`, closed as a
  tile's). Its one read is Summary's own Subscriptions and bills answer
  (`useRepeatingCharges`, `GET /api/repeating-charges`, once the page is
  usable; the sheet joins the same cache entry): 180 B gzip on the demo
  data, about 3.1 kB with 12 monthly charges over 6 months. Hidden money:
  dots, no tone, no sign; the section names and words stay.
- The strip (`new-look-strip.jsx`, `new-look-strip-model.js`): a thin bar
  in category colours (`--cat-*` with the palette fallback, as
  `paletteColour`), every category its own part in its own colour (owner
  decision, 2026-12-19: the ones behind "+N more" are thin parts of their
  own, `buildStrip`'s `bar`, never one hatched lump), and the names as
  plain words sized by share (square root, 15–28 px, 15–23 px on a phone;
  300, or 500 over 15%) with a small share number; more than seven shows
  six words and "+N more" (zooms with "all ›"); a hold on the bar
  magnifies with a readout of the category under the thumb, a small one
  too, and picks it on release. On Entries it stands
  for Spending by category and sets `entry_category`, and it always changes
  what the list shows (owner decision, 2026-12-19): "+N more" filters to
  exactly those N smaller categories, a word inside the zoom narrows to
  that one and the same word goes back to the N, "all ›" clears the
  category filter (person, type and other filters stay). The zoom is read
  from the filter (`stripZoomForFilter`), so clearing it in the filters
  sheet zooms out and a filter of the smaller categories shows zoomed; the
  filters row names it ("11 smaller categories", or the one category,
  `describeStripFilter`) with an × beside it (44 px, "Clear the category
  filter") that clears the category filter in one tap; a top word tapped
  again clears it too. Taps go through `nextStripFilter`; the Entries
  wiring and the filters row's words are `new-look-strip-filter.jsx`,
  loaded through `new-look.jsx` (entries-panel.jsx imports no new-look
  module). Home's "+N more" opens Entries with its own smaller categories
  (`buildStrip`'s `zoomFrom` zooms Entries where Home's words end), as a
  word opens it on that one.
- Home's one line shows whole words only (owner decision, 2026-12-19): an
  out-of-sight row of every word is measured and `fitWordCount` picks as
  many as fit before "+N more" (at most six; a second word too long for
  the line leaves one rather than a word cut short), again on resize and
  when the font arrives.
- A tap on the bar (not a word) opens the strip in place into a donut
  (`new-look-strip-donut.jsx`, a lazy chunk of its own loaded on the first
  open; `buildDonut`): a large ring with one slice for every category in
  its own colour, in the strip's order (owner decision, 2026-12-19: no
  grouped, hatched "everything else"; a tiny one keeps a least arc of 7.5
  degrees, `flooredParts`, so it stays in sight and a tap finds it, the
  tiny ones together never more than 30% of the ring, and the rows below
  match the slices one for one), the total in the hole
  (not while money is hidden), and every category under it in two columns
  (name, share, amount while money shows). A slice or a category filters
  as a word does; "close" folds it back. With a category filter it shows
  the selection (owner decision, 2026-12-19): the picked slices in colour
  and the rest faded, picked rows heavy and the others soft, and in the
  hole the picked
  total "of" the whole, which equals the page's Spent (its share instead
  while money is hidden), so one screen never shows two "spent" figures. The hold on the bar still
  magnifies. Styles for these additions are `new-look-strip.css`.
- A phone's spacing (owner report, 2026-12-19: Home's month block, Entries'
  figures and strip, and Splits' group, balance and lines filled a screen
  before the first row): `@media (max-width: 760px)` blocks at the end of
  `new-look.css`, `new-look-entries.css`, `new-look-splits.css` and
  `new-look-home-figures.css` shrink only gaps, margins, padding and line
  boxes (a strip word's share number keeps a short line, so a line of
  words is 44 px, not ~50), never the big figures' size, the colours or
  the 44 px targets; the strip's sized words step to 15–23 px so fewer
  lines wrap. At 390x844 with the demo data the first entry moved from
  631 px to 524 px, Splits' first expense from 708 px to 612 px and the end
  of Home's month block from 425 px to 394 px; the desk is unchanged.
- Fields and choices (component pass, 2026-12-19; `new-look-fields.css`,
  loaded with `new-look.jsx`, every rule under `html[data-new-look]` and
  keyed by the component's own class, never a page root, so a portalled
  sheet gets it too; proved by `tests/new-look-fields.test.mjs` and
  `tests/e2e/new-look-fields.spec.js`). One look, from the tokens:
  - a field (`.trip-form-input`, `.sheet-dialog-field`, a
    `.table-edit-input` outside a table) is a soft 13 px label
    (`--nl-label-size`, 400, never small bold capitals) over a light 22 px
    value on a `--nl-field-line` underline, turning to `--nl-field-focus`
    while focused; no box, radius or shadow. A Detail row's own field
    (`.lsd-row-input`) keeps the row's hairline and shows the accent
    underline only while focused. View and scope's filters are a form:
    each label over its field, the two days side by side;
  - a select shows its value and a soft › (a native select draws it with
    two hairline strokes; the phone trigger and the trips button with a
    generated ›); a day or time shows its value with no calendar glyph,
    the glyph's reach laid invisibly over the whole field so a tap anywhere
    opens the picker;
  - an amount being typed (entry, split, settle up, a plan line, an Ask
    card) takes its own line under the name, left, at `--nl-amount-size`
    and `--nl-amount-weight` (a step down to 16vw on the narrowest phones;
    a long figure scrolls inside its field, never past the sheet), with
    the accent underline while focused and the selection in the accent at
    30%, not the system blue. Every typed amount carries `type="text"`,
    `inputMode="decimal"` (which also masks it while money is hidden) and
    an `enterKeyHint`, through `amountFieldProps()` in `field-keys.js`
    for new code; `tests/new-look-fields.test.mjs` fails on a new amount
    without them (its list of older ones only shrinks). Return: in a
    sheet's form it is the form's Save (the entry sheet, a split, settle
    up, a plan line); an amount on its own finishes and closes the
    keyboard (`finishOnEnter`: the Ask card, step 1 of the plan setup);
    a list of amounts goes on to the next one and finishes the last
    (`advanceOnEnter`: the plan setup's lines). A note stays several lines,
    so Return there is a line break;
  - Support chips are plain words with no icons; one that opens a chooser
    ends in a soft ›;
  - a choice (Plan · Simple, the scope words, a split's share, the period
    picker's years, the odd cent) is words: the picked one 800 in ink with
    a 3 px accent underline, the rest 300 in the soft ink, each 44 px
    tall; they keep their radios, `aria-checked` or `is-active`, and a
    choice a page hides stays hidden;
  - a switch (`.settings-switch`, `.ask-switch`) is "on · off" in words,
    the current one 800 (owner-approved mock): the words are generated
    with empty alt text, so the button keeps `role="switch"`,
    `aria-checked`, its label as its name, a tap and Space, and a 44 px
    reach.
- Colours are tokens only (`--text`, `--muted`, `--line`, `--accent`,
  `--accent-strong`, `--on-strong`, the pastel inks), so every preset and
  light or dark works.
- Month (phase 2b, `new-look-month.jsx`, its own lazy chunk with
  `new-look-month.css`; `MonthPanel` in `month-panel.jsx` mounts it only
  while the switch is on, and passes money privacy as a prop). It reads one
  thing, `GET /api/month-plan/spend` for the page's view, month and scope
  (DOMAIN.md "Month Spend Plan"; `useSpendPlan` in `new-look-plan-data.js`,
  a required read through `fetchRequiredQuery`), and maps it in pure
  view-models (`new-look-plan-model.js`, `tests/new-look-plan-model.test.mjs`).
  The read is owned by a query observer that never fetches on its own
  (`createSpendPlanSource`): the cache never collects it while the page
  shows it, and the last plan stays through a removal, so the setup keeps
  its step and typed amounts. It is read again (`rereadReason`) when the
  Month page under it was read afresh (the plan follows that page, which
  every entry, import, split, Ask and plan change clears), when the family
  was marked stale (`query-mutations.js` marks `["new-look-month-plan"]`
  with every entries, import and month invalidation, without cancelling),
  and when the page is shown again with a read older than 30 s. Only a
  failed first read shows "The month could not be read." with Try again;
  every later read, after a save or a 409 too, is a background refresh
  through `runBackgroundRefresh`, so a failure keeps the plan and raises
  the retryable refresh notice.
  The screen is chosen once per view, month and scope
  (`openingScreen`) and then follows the person's taps:
  - the month (`MonthScreen`; in progress or still to come, funding
    chosen): the big number is left to spend (rounded down; over the plan
    rounded up, full and rose), filled to `shareLeft`, with "of $plan ·
    about $X a day for N days" (both kept, owner decision; nothing a day
    when over); the hairline rails ("the month", "the money") and one
    sentence from `moneyVsMonth.differencePoints` (in step within 4 points,
    as Home); the cash line only when `cashTiming` is set (account, its
    balance, the payments due and the day, "$N short"); the everyday
    categories as name bars (`TypeBars`: the name set large on a 4 px
    spent-against-plan line, "left of $plan" or "+$N / over $plan" in rose);
    the categories spent with no line ("not in the plan"); "bills came to
    $N more than planned" when `billsOverMinor` > 0; the existing
    `PaceLine` ("If this keeps up", plan = left to spend plus the bills,
    nothing when quiet); and two quiet links, "change the plan" (the
    setup) and "the full plan" (the Month panel as it was, for the rest of
    the visit to that month: notes, links, dated payments, deleting
    lines).
  - the setup (`new-look-plan-setup.jsx`), when a month in progress or to
    come has no plan at all (no funding chosen and no income rows), or from
    "change the plan"; a month whose plan exists from its income rows
    opens on the month (owner call, 2026-12-18). 1 of 3, what
    the month can spend: the options from `fundingOptions` as chips
    (for a plan from its income rows, first and chosen, "what it is now"
    with its amount, which Next keeps without saving;
    salaries with each person's amount, day and "same as last 3 months",
    a bonus shown apart and not counted; what usually comes in; last
    month, or "after your first month"; type an amount), the amount large
    in the number font, Next saves `POST /api/month-plan/funding` (nothing
    when the same basis and amount are saved; 409 reads again so the new
    amount shows, with the server's words; 503 and other refusals show the
    server's plain message; nothing moves on). With money hidden step 1
    saves nothing the person cannot see (`fundingStepAction`): a choice
    that would save is off, and so is Next when it would, with "Show money
    totals to change what {month} can spend."; keeping what is there still
    moves on. 2 of 3, set aside first:
    `WordSplit` (the hollow number is left to spend, each word grows with
    the square root of its share, a long name held smaller; with money
    hidden every word is one size) and the
    bills, saving and investing lines. 3 of 3, split the rest: left to
    split and each everyday category with its usual, "fill with usual"
    (held, not saved). Next and Done save only changed lines in one
    `POST /api/month-plan/apply-changes` (`buildPlanChanges`: an update
    with what the line held, so a line changed since refuses with 409 and
    the page reads again). A line saved on this visit holds its saved
    amount until the plan is read again (`withSavedLines`; a line just
    added is read only), so Back then Next sends nothing again; step 1
    likewise skips a save of the basis and amount it just saved. A line
    saves through its one stored row, as Plan Studio does. Read only, each
    with a plain note: a combined line; in a person's view a shared line
    (known by its ownership and splits: the view row's
    `sourcePlannedMinor` is that person's share too), which changes in the
    full plan; and every category line in the household view (owner call:
    each person sets their own). A category with a usual and no line
    becomes a new budget line only in a person's own view (direct to that
    person). Every step has Back (step
    1's goes back to the month when there is one). Amount fields are
    16 px or more and centre themselves on focus, clear of the foot.
  - the month end (`MonthEndScreen`, an ended month with `monthEnd`):
    "you kept" (mint) or "you went over" (rose) against left to spend
    plus the bills, each category under or over its line; where the month
    went lists the most spent first, or A to Z with money hidden. With
    money hidden the big number's words and its figure menu never say
    "over" (`bigWord`).
  From 761 px it is two columns (the mocks' desk panel): the month puts
  "how it's going" (rails and pace) on the right; the setup's steps show
  what happens next, the salaries for comparison, what the categories
  will get, or each category's usual against what it is given; the month
  end lists where the month went. On a phone those side panels stay out.
  Openable figures: the big number's block and each category's figure are
  `plan` figures (Open plan and Ask; `money-figures.ts` has no rule for a
  figure against a plan). Open plan comes to `/month#month-plan`, which
  here is the categories against their plan (`id="month-plan"`), scrolled
  into view. Every figure but the big number keeps its cents when it has
  any ("$12.60", "+$0.40"; `moneyWords` with `exact`). The rails' "$N spent" (everyday spent: spending
  less what paid the bills set aside) is left plain: no money-figures rule
  gives it yet, so View entries could not total it to the cent. Money
  hidden: dots for every amount, no fill, no tone, no sign, no sentence,
  no money rail, the name bars not filled at all (nothing shows a category
  at or over its plan); the setup's amount fields are
  shown as dots and cannot be typed in.
- Sheets, dialogs and buttons (component pass, 2026-12-19; the owner's v10
  mock): one frame and one button set for every sheet and dialog, keyed by
  the components' own classes, never a page, so a portalled or new
  overlay takes it wherever it opens (`new-look-sheet.css`, loaded with
  `new-look.jsx`; `sheet-frame.jsx`). The frames: `.entry-mobile-sheet`
  (EntryMobileSheet, SheetDialog on a phone), `.note-dialog-content`
  (SheetDialog on a wide screen, the picker sheet, View and scope, Pick a
  month and every Radix dialog built on it, Splits' included) and
  `.shell-popover`. A sheet is the page colour, square, flat (no radius,
  no shadow), a rule on top (on every side as a wide screen's dialog), the
  scrim flat with no blur; a 40 x 4 grab handle; one close, never two
  (owner rule, 2026-12-19): on a phone (and in the desk's right column) a
  sheet whose bar has a word that closes it (EntryMobileSheet's own
  Cancel/Close, `closeInBar` from a caller's bar, SheetDialog's default
  quiet Cancel) shows nothing at the top, and a sheet whose bar had none
  gets "close" there, left of the accent (`SheetBarClose`: the picker
  sheet, View and scope, Pick a month, whose top Done goes); otherwise
  (a wide screen's dialog, a bar whose quiet word does something else)
  "close" is a word at the top left in place of the round × (its name
  stays the frame's close label, which starts with the word:
  `SheetCloseWord`); the title light and its line under it soft; a sheet
  head's lead is one column, so a typed amount that asks for its own line
  (new-look-fields.css) stays under the name; the lead's name light and large
  (`--nl-title-size`/`--nl-title-weight`, as typed) and its amount heavy
  and huge (`--nl-amount-size`, shrinking with a 320 px phone; a typed
  amount takes the same size), no icon disc (a caller's own control in its
  place, the category's appearance, stays as a plain mark); hairline rows,
  the label soft and small, the value 19/600. The bar: plain words, then
  the one accent button, 56 px, naming the action (on a wide screen at its
  own width at the end). The accent button is always the accent
  (`SheetPrimaryButton`, `sheetPrimaryState`): while nothing has changed
  it reads Done and only closes the sheet (no request; Enter does the
  same); once something changes it names the act ("Save", "Settle up");
  while saving it stays the accent, not pressable. Only what cannot be
  saved yet (or a dialog that does not track changes, such as a typed
  confirmation, while it is not ready) looks disabled, with a plain
  reason under it. One button set, anywhere in the new look: primary the
  accent; secondary a teal word; danger a rose word, never a fill (a
  confirmation's action too); disabled one look in every preset and mode
  (no fill, a hairline frame, the words in the soft ink, AA on the page);
  an icon action in a sheet the mark alone in teal. Keyboard
  focus is a 2 px accent outline, square, on buttons, links and options,
  never the browser's blue ring (fields mark focus with their own line);
  the frame itself never shows one. A chooser's options are words on
  hairlines (21/300, the chosen one 800 with the accent tick), no colour
  disc. Behaviour, new look only (the old look as it was): a sheet that
  creates something (`focusOnOpen="first-field"`: Add entry, Create
  account, a new category or match rule) focuses its first field on open
  (`data-autofocus`, else the first text field, number or note; never a
  choice, a date, a search in a list, a read-only bank fact or a field in
  a closed fold), so typing starts at once; a sheet that shows or edits
  what is there (the entry sheet, a split) focuses nothing, so no
  keyboard rises (owner decision, 2026-12-19). Enter in a one-line field
  saves the sheet (its form's submit), in a note it starts a new line.
  Pickers and View and scope are choosers and focus nothing. Nothing animates a sheet in; it opens in one frame.
  Pages keep only what is their own (Splits' orange save, the Imports desk
  panel, lowercase fixed titles, the editor in place on a wide screen).
  `tests/new-look-sheet.test.mjs`, `tests/e2e/new-look-sheets.spec.js`;
  timings in `docs/audits/new-look-sheets.md`.
- Undo bar (owner-approved mock "no confirm · undo instead", 2026-12-19;
  `undo-bar.jsx`, `undo-bar-model.js`, `new-look-undo.css`): the new look's
  one notice line, "deleted Cold Storage · undo", on a hairline on the page
  colour just above the foot, lifted above the round add button's room
  (`--nl-fab-room`) or the picked rows' bar when one shows, so it never covers the +, Add expense or the word
  bar. One queue for the page (`undoBar`): the newest line shows, an older
  one comes back when the newer leaves if its own time is not up (two quick
  deletes each keep their Undo), a line from the same source replaces its
  older one (the trip note), and a line's time stands still while the
  pointer or focus is on it. An Undo runs once; it then says what happened
  for 2.5 s, or keeps the refusal in the line with no action. The words go
  in a polite live region; a close × dismisses. While a modal sheet is
  open (the page under it is inert) the line goes inside it, just above
  its top edge, or at the top of the screen when the sheet is tall. Users:
  the background refresh notice ("saved · couldn't refresh · try again",
  no timer, cleared by a route change, as before; App renders the host
  in place of the banner, keeping `.refresh-failure-notice`); the trip note
  and every note it carries (trips, Add to Splits from Pick several,
  category changes, repeats; 9 s, as before); Remove from Splits on an
  entry and delete a Splits row, which in the new look happen at once with
  Undo instead of their ask: the split is archived to Splits history as
  before and Undo is the history's Restore of the same record (link,
  shares, group and batch, a "restored" history event), with the entry's
  link put back in the open editor; a refusal opens the old dialog with
  its reason. Delete entry keeps its ask, because a deleted entry cannot be
  brought back (no restore command; its transfer and plan links go too):
  the ask's lead is type first (`.nl-delete-lead`: the name light and
  large, the amount heavy, the day and the consequence soft, no icon disc).
  No line names an amount.
- Entries (phase 4, `new-look-entries.css`, loaded with `new-look.jsx`;
  CSS only, over the same components, controls and test ids). The shell's
  people row and month say who and when, so the page's "Entries" title and
  "Viewing entries for ..." line are visually hidden (a screen reader
  still has the heading); the search is a line to write on. Spent is one
  heavy figure; Income, Difference, Transfers and Outflow are light labels
  with heavy figures on hairlines (label over figure on a phone), their
  money tone as text only and their menus (`data-fig`) kept; Filters is
  one light hairline row. Rows are the Metro row 'M1' (owner decisions,
  2026-12-19), hairline-separated with no rounded group and no icon
  column; the row's type sizes, spacing and mark are custom properties in
  one block of `new-look-entries.css` ("The row's type and mark", shared
  with Splits), so another pick is a change there. Line one: the shop as
  typed, 26/200, from the row's left edge (after the person's colour
  edge), and the amount at the right, 22/300 with its dollars heavy
  (`<b>`) and cents light (`splitAmountCents`), in its money tone; on
  Splits the view's part beside it, 13/300 in sky ink ("half $11.05"
  when two share it evenly, else "yours $11.27"; `getLinkedSplitShare`,
  from the row's own linked shares, hidden with money hidden). Line two
  runs the full width, under the amount too, tight under the name (no
  gap, 2 px): the category word in its colour mixed half with the ink (AA
  on the page in every preset), a tap on it opens the category list
  (reach 43 px); then the wallet and time and the chips, wrapping only
  when the whole width runs out (6 px between its lines, so a reach never
  covers a neighbour). A note is a third line. The category is also a big
  faint mark of its own icon (68 px, turned -8°, `pointer-events: none`,
  aria-hidden) behind the text, drawn from the amount's box so it sits just
  left of the amount and never crosses a digit; its share of its colour
  is 6% on a light page and 16% on a dark one, which keeps every word over
  it at AA (`tests/colour-contrast.test.mjs`). The old appearance button
  (change a category's icon and colour) is not on the row in the new look;
  Settings' categories keep it. A day is its date 30/200 over a rule and
  its total at the right in plain ink (dollars heavy, cents light), never
  a money tone, so it does not read as another entry. The + is
  the accent, over the foot at the right; the list ends with room for it,
  so the last row scrolls clear, and the up/down shortcut is a plain mark
  (where it sits: the shell above). Pick several marks a row by a heavy name and the tick, its
  bar sits on the ask field. The entry sheet, the delete question, View
  and scope and the category list take the one sheet frame (above); the
  desktop editor in place and the cash pad keep the same language here:
  page colour, a light lowercase title, hairline rows, chips and segments
  as words (the chosen one heavy), plain words for Close and Cancel,
  Delete in rose ink, and one accent button that saves. With the keyboard
  up a sheet's name and foot step down.
  A wide screen keeps the editor in place in the list (the shell's 760 px
  column leaves no room for a second one).
- Lists, menus and states (`new-look-lists.css`, loaded with
  `new-look.jsx`; scoped to each component's own class, never a page root,
  so a portalled popover matches too):
  - The figure menu (`figure-menu.js`, still the lazy, React-free chunk):
    on a phone a sheet from the bottom over a scrim (a modal dialog: the
    grab handle, the figure's name and period soft with Close at the
    right, the figure itself at the amount size and weight, then its
    places as hairline rows with ›); on a wide screen, or inside a dialog,
    the same as a flat popover under the figure with a hairline and no
    shadow. The figure is the one amount the figure's text holds
    (`figureAmount`: none for a range, a sentence or two amounts; the
    hidden mark alone with money hidden), stepping down to stay on one
    line.
  - Choosers: the one category list (below) and every other chooser's list
    (the picker sheet's options, the filter's pick several, the pick-several
    groups) are light hairline rows at the option size, the chosen one
    heavy with the accent ✓, no icon discs. The ••• menus (Plan Studio's
    row menu, an entry's Splits menu, Month's actions, the tab bar's more
    menu) are flat boxes with hairline rows, a removal in rose ink.
  - Empty: one light sentence (the title size, weight 200) and its one
    action as a sky word with ›, no card, disc or fill. An error is the same
    calm shape with one retry word. Loading is flat 12 px hairline-colour
    bars in the boxes the page will fill (each keeps its height, so nothing
    jumps), no slabs, shimmer or spinner, the one word "loading"; those
    rules sit in `ui/states.css` under `html[data-new-look]`, because the
    first screen's loading draws before the new look's stylesheet arrives.
    The latest-data pill is a quiet word on a hairline, no spinner.
- Splits and trips (`new-look-splits.css`, CSS only, loaded with
  `new-look.jsx` and scoped under `html[data-new-look]`, so the switch off
  leaves both pages exactly as they were): the same Splits route, trip
  page and sheets in the calm style, every control, test id and route
  kept. Splits sits on the page colour, not the Splits orange; groups are a
  row of words (the open one heavy, underlined in the Splits orange, its
  balance small under it); the old head's "Splits" and "Viewing splits for
  …" step aside because the shell names the page and the person (the
  refresh line stays). The balance is one heavy figure, its money tone as
  text only (mint owed to you, rose you owe), under the group's name in
  light type; Settle up is the one fill, in the Splits orange (never
  behind a money tone), and History, Simplify settlement, + Add expense,
  Things to check, Usually shared's add and the settled sections are plain
  words or hairline rows. The activity is days as on Entries (the date
  30/200 over a rule, the entry count soft at the right) and the Entries
  row (owner decision, 2026-12-19; `split-row-words.js`): no icon disc,
  the shop as typed (a step smaller, 22 px, when it is long beside two
  amounts), the category word in its colour then "you paid" or "Joyce
  paid" (no amount) on the second line, the big amount what the viewer
  lent (+, mint) or borrowed (-, rose) with "of $22.55", the whole bill,
  small and light in sky ink beside it, and the category's faint mark
  behind, left of the amounts. Money hidden, the household view, a
  refund, a correction and a settle-up keep their own words, with no sign
  and no bill beside it.
  Splits' own sheets and dialogs (a split, Settle up, a group, History,
  Archived, Usually shared, the linked entry; not the shared pickers) have
  a light title, hairline rows, plain-word chips and buttons and one
  accent save; a sheet's rows keep 48 px. The trip page: the trip's name
  light and large, Spent the one heavy figure, each card a section under a
  hairline, the day and payer bars thin rails (ink, a payer's in their
  person colour), the spending mix's rows hairlines. Trips & events and
  the trip editor (a label over a line per field, the icon choice plain
  glyphs underlined) take the new look's own accent, not the Splits
  orange. Money hidden: no tone anywhere and no "you owe" words (the
  existing privacy rules). A wide screen keeps Splits' own layout in the
  shell's column (the open row edits in place there, as before). Only the
  app's own labels, titles and buttons are lowercased, as in the mock;
  whatever a person typed (group, trip and people's names, descriptions,
  notes, shops) keeps its case, and so does a sheet title that carries one.
- Imports and checks (Imports, Check my books, Subscriptions and bills, the
  month wrap-up, and their sheets: the locked statement, link the pairs,
  link two, a statement's check in Settings, a repeating charge, an import
  row, rollback): the pages keep their own markup, controls, states, test
  ids and words; only the look changes, in `new-look-imports.css`, every
  rule under `html[data-new-look]` and in tokens only
  (`tests/new-look-imports-styles.test.mjs`). It loads through the
  switch's `loadNewLookImportsStyles`, never with the first screen: a page or card
  calls `useNewLookImportsStyles()`, which with the switch on waits (React
  `use`, the nearest Suspense) until the stylesheet is in, so no frame draws
  in the old look; the statement check, which Settings mounts, loads it in
  an effect instead so Settings never waits; a failed load (offline, a
  missing chunk) is kept for the visit as an answer `use` reads without
  waiting, so the page draws once in the old look instead of waiting on a
  new try each render, and turning the switch on again tries again. Its sheets carry `nl-imports-sheet`. The calm
  look on them: the shell names the page, so the panel's heading is kept
  only for screen readers; cards, boxes, tinted banners and pills become
  the page, sections and rows on hairlines, chips and blockers as words in
  their tone's ink; the one accent button is the page's own act (Save all,
  Commit, Link N pairs, Open statement, a sheet's primary), every other
  action a word in the sky ink; fields are a line to write on. Imports'
  sticky batch bar is the page under a hairline, and its commit bar sits
  above the shell's ask field and words (`--nl-foot-h`). The wrap-up's
  actions are words, so the classic Month it sits in keeps one accent. From
  761 px these sheets open as the right-hand column (the mocks' desk
  panel). Subscriptions and bills is reached from Settings' row (its card
  sheet over Home); a repeating charge's sheet is also reached from
  Entries. Proved by `tests/e2e/new-look-imports.spec.js`.
- Settings, Help and Ask (phase 4, `new-look-settings.css`, loaded by the
  switch's `useNewLookSettingsStyles` from Settings, Help, Ask, the thread lists,
  Pick a month and the login sheet only while the switch is on; every rule
  is under `html[data-new-look]`, checked by
  `tests/new-look-settings.test.mjs`): the same pages, controls, routes and
  saves restyled. One addition (owner decision, 2026-12-18): at the top of
  Settings, before its groups, three rows drawn as its rows
  (`settings-places.jsx`) open the pages the word bar does not name:
  subscriptions and bills (Summary's card sheet, `/summary#summary-subs`,
  which Home opens too; closing goes back), check my books and help.
  Settings' groups are soft lowercase labels
  over hairline rows (name light, status soft, a status that needs a look a
  word in its tone, never a pill); an open section's body sits on the page
  with no box, and its cards, panels and boxed rows become hairline blocks;
  Reconcile, Ignore and the like are teal words, the one button that saves
  fills with the accent. Colours: the mode is one segmented row (the chosen
  part in ink), the presets are rows with their dots, the chosen one in
  accent with a tick; every preset in light and dark re-colours it, since
  only tokens are used. Settings' sheets (person, account, category, rule,
  reconcile, login) get a light title, hairline rows and the one accent
  button. The page's own heading ("Settings", "FAQ") stays for screen
  readers and is not drawn: the shell's title names the page. From 761 px
  an open section shows in the right column beside the rows, held in sight
  while they scroll (the groups and sections are `display: contents` so
  the rows and the body share one grid; the body's height is capped so it
  never stretches the rows), and opening one closes the others
  (`nextSettingsSectionsOpen` with `single`). Help: the two tabs as one
  segmented row, the contents as hairline rows, the guide in light Inter
  Tight. Ask: what the person wrote in ink with the page colour on it,
  Ask's words with a teal rule, cards on a hairline (soft tag, light title,
  heavy amount in its money tone), the card's yes filled with the accent
  and its other actions (Undo, Discard, Later) as words, the question and
  quick chips as teal words, the message box a line with Send as the
  accent; on a phone it keeps its own lowercase title (it covers the
  shell's top) and its message box sits above the word bar. To do's reminders,
  Done for you and the thread lists are hairline rows. Pick a month lists
  the months as rows (name light, amount heavy in its tone, the chosen one
  marked with an accent edge; the spend bars and legend are not drawn).
  Money hidden: no tone, as before. `tests/e2e/new-look-settings.spec.js`.

- Desktop (owner decision via the canvas, 2026-12-19; the V8desk mocks,
  `Screen.dc.html`'s desk grid `220px | 1fr | 560px`; `new-look-desk.css`
  loaded last with `new-look.jsx`, `new-look-desk.js` in the chunk,
  `useNewLookDesk` in `new-look-switch.js` for the sheets outside it;
  `tests/e2e/new-look-desktop.spec.js`). A phone (up to 760 px) is
  unchanged.
  - From 761 px, the rail: the foot (`.nl-foot`) is a column at the left,
    `--nl-rail-w` wide and the screen's height: "monies map", then the word
    bar's words one under another (`railWords`: the seven in their fixed
    order, then ask, check my books and help; 17 px, 300, the current one
    800 in the accent with a short accent bar at its left and no box, Metro
    type; Ask's thread count beside "ask", the only count). The page sits
    beside it with at most 880 px of content (`--nl-page-w`), centred in
    its column when there is more room (`--nl-page-gap`), Home's big
    number growing with it up to 160 px; the people row and month are its top and the ask
    field its foot, in a band of its own across the page column
    (`.nl-page-foot`, portalled by the shell, opaque in the page colour).
    `--nl-foot-h` is then that band's height (the shell measures it), so
    every page and float ends above it as on a phone; the round add
    button and the picked-rows bar keep to the page column.
    The route grid's one column is `minmax(0, 1fr)`, so a wide child never
    widens the page under the right column. Sheets and Ask open over the
    page as before (Ask's layer reaches the screen's foot).
  - From 1100 px (`NEW_LOOK_DESK_MIN_WIDTH`), the desk: a right column
    (`--nl-side-w`) that takes what is left once the page has about 620 px
    of content, between 340 and 560 px (the mock's 560 from about 1,500
    px; the rail is 200 px with 28 px margins, and the mock's 220 and 40
    from 1440 px), the page's colour behind a rule. The shell portals `.nl-side` there: a slot for the page
    (`setDeskSideSlot`, `useDeskSideSlot`) and, while the slot is empty, a
    quiet note in the mock's words ("open something on the left to see it
    here" and its line). Whatever opens shows in that rectangle, above the
    note (which is hidden while `body[data-desk-column]`, the page flag
    held by whatever is open there), while the page stays visible,
    scrollable and usable:
    - EntryMobileSheet is the column (`useNewLookDesk`): no backdrop, no
      scroll lock, nothing hidden from screen readers (`hideOthers` off),
      focus moved in but neither trapped nor looped (Tab walks on to the
      page, and focus there never closes it), `aria-modal` off,
      `data-desk-column`. Focus returns to its opener on close. With
      nothing changed, Escape closes it and a click on the page closes it,
      as a tap on the backdrop does; with changes (`isDirty`), a click on
      the page leaves it open beside the page and Escape asks "Discard
      changes?" (`useSheetSwipeDismiss` with `deskColumn`; Splits' dialogs
      the same), so work is never dropped. SheetDialog uses it on the desk, so every confirmation and
      small dialog goes there too; a sheet row's picker (`ResponsiveSelect`
      with `hideMobileTrigger`) opens the picker sheet over it.
    - Entries opens the entry's editor and Add entry as that sheet on the
      desk (`entryEditorInSheet`), not in place; Splits opens a split and a
      settlement as its dialog (`splitEditorInSheet`), and Splits' group,
      split and settlement dialogs are not modal there (`modal={false}`, no
      overlay, the dialog focused on open and focus given back to what had
      it on close, `useDeskReturnFocus` in `desk-column.js`).
    - The category list (a popover from 761 px; package C's
      `category-picker-host.jsx` is untouched) is placed as the column by
      its popper wrapper (`:has(> .category-popover)`, a child `:has()`).
    - Every other `.note-dialog-content` is placed in the column too; one
      still modal keeps a transparent backdrop for a click outside.
    - Ask's layer is the column, not modal: the page is not inert, the
      grabber and "back to" row step aside (the page is in sight), the
      round button closes it, Escape closes it and focus returns to the ask
      field; the page's floats stay.
    - Settings: an open section's body is the column (the 761 px grid's
      second column folds into it; its rows keep their height and it
      scrolls). For a fixed child to reach the screen, the desk drops the
      shell's size container (styles.css `container: shell`, whose queries
      start at 725 px and never match a page column of 720 px or less) and
      the Settings panel's blur.
    - Home: the decision cards are the column (`new-look-home.jsx` portals
      them into the slot): "for either of you · N", the card with its yes,
      other and later, the done line with Undo, then up to six next ones as
      hairline rows (title light, whose and "next" soft, amount heavy;
      dots while money is hidden; `upcoming` from `useHomeDeck`). With no
      card the note shows.
  - The new look keeps no empty room for App's import banner while the
    Imports answer is unknown (the old look reserves the last visit's
    height): Home's top is the month, with no gap under it.
  - The Ask page's own title is kept for screen readers only from 761 px:
    the shell's title names the page.
  - Settings' open section in the column takes focus as it opens (a named
    region), and Escape from inside it closes it and gives focus back to
    its row (`settings-section.jsx`).
  - View and scope: on the desk Entries' filters are View and scope's, as
    on a phone (the mock's desk "show only" panel): the Filters row opens
    it in the right column, not modal (`shell-overlays.jsx`, told by App's
    `deskColumn`: that chunk imports nothing more, since an import there
    split a first-screen file in two), and the page has no filter bar of
    its own there. Its filters are the phone's form at every width (each
    label over its line, full-width rows, From and To side by side; the
    wide bar's columns and the days' placement are undone in
    `new-look-fields.css`), with close beside Done in the bar.
  - Entries' rows are the phone's Metro row at every width: the second
    line is the category word, the wallet and its time, then the chips;
    the old wide row's line under the wallet (the time and the owner
    again) is not shown, since the owner chip names the owner.
  - Notices in the page from 761 px: App's import banner
    (`.import-banner-slot`; `StateBanner` is package C's) is drawn as the
    page's words on a hairline with no box: title, its line soft, the
    action a teal word.
  - Month keeps its own two columns inside the page column; its "how it's
    going" is not moved into the right column yet.

## Transfer purpose row ("What is this for?")

A transfer out to someone else in the household (DOMAIN.md "Transfer
Purpose") has one more Detail row in its edit card, after Transfer match:
"What is this for?" (`entry-transfer-purpose-row.jsx`, slotted into
`EntryEditCard` as `transferPurposeRow`, inline and in the phone sheet).

- It is offered when the entry is a transfer out matched to an account whose
  owner is not the entry's owner (and not joint), or already has a purpose
  (`offersTransferPurpose`). The Worker re-checks and answers in plain words.
- It opens the one category list (`PickerRow` with `categoryPick`), limited to
  categories a transfer can pay for (spending categories and Loans). Choosing
  saves at once through `POST /api/transfers/purpose`, like a row's category
  list; the editor's Save is not needed and the draft is untouched.
- Under it, quiet and right-aligned like "Clear time": "Just a transfer"
  (clears it), or for a purpose set like last month "Set like last month" and
  "Undo". An error shows inline under the row.
- The list row: in a person view a transfer with a purpose shows under its
  purpose category with the chip "Transfer to Joyce" or "Tim's transfer to
  you"; the household row keeps "Matched transfer out" and adds " · for
  Home". In a person view the row's category list changes the purpose. No
  chip carries an amount, so hidden money hides nothing new.
- The Entries list keeps ledger rows; `entry-filtering.js` reads them for the
  view and a read row carries `ledgerEntry`, which the inline editor, the
  sheet and `beginEntryEdit` use.

## Category list

Every place a category is chosen opens one list (`category-pick-list.jsx`,
opened by `category-picker-host.jsx`; docs/audits/category-quick-pick.md
has the inventory): a popover under the trigger on a wide screen, the picker
sheet on a phone. It replaces the native select, whose list cannot be
searched.

- A search field sits on top. It filters as you type, ignoring case and
  accents, over the category's name and its everyday words (`kopi` or
  `coffee` finds Food & Drinks; `category-everyday-words.ts`). A name match
  ranks above a word match, then alphabetical. No match shows `No category
  matches "x"` and a Clear search button.
- Order: the best guess first with a small sky "Best guess" tag, then every
  other category alphabetically (locale-aware, numbers in order). The current
  category is checked wherever it sits; if it is the best guess it stays first
  with its check. With no best guess there is no tag, only the alphabetical
  list. A pinned row (the Imports "All categories" no-category choice) stays
  above everything and survives a search.
- Best guess (DOMAIN.md "Category Guess") is asked for once when the list opens,
  only where a description is in hand. The list waits for the answer for up to
  350 ms before it draws, so no row ever moves under a finger; a late answer
  is dropped for that opening. With no answer the list is plain.
- The new look (2026-12-19) draws the list at once instead: "best guess"
  over a held place of one row's height (a hairline bar), then "a to z"
  with every category, the guess in its place too (`keepGuessInList`). The
  guess drops into the held place when it arrives (up to 2.5 s), so no row
  below moves. With a search typed no row is ever put above the results
  (the guess keeps its place among them, untagged), and the keyboard's
  highlight follows its row, not a position, so Enter picks the row it
  shows. With no guess the place closes if the person has not
  touched the list yet, and otherwise stays an empty row. The search is an
  underline (the accent while typing), the rows light at the option size
  with no icon discs, the guess and the current one heavy, the current with
  the accent ✓; the wide screen's popover is flat with a hairline and no
  shadow. Its files load ahead once Entries, Ask or Splits is usable and
  quiet, as optional work through the warmup scheduler's gates
  (`chooser-warmup.js`, offered by `use-route-warmup.js` to
  `route-warmup-scheduler.js` `offerChunk`, as is View and scope's inside
  on a phone; with the parts in `category-picker-parts.js` so the first
  screen never imports the host; never with the switch off, Save-Data or
  offline), and the picker's lazy parts are module loaders
  (`loaded-module.js`, shared with the sheets' package),
  so a loaded list renders without suspending: React's fallback throttle
  had added ~450 ms to the first open. First open at a 4x slower CPU went
  from ~950 ms to ~170 ms (`tests/performance/category-list-open.spec.js`).
- Focus decision: a device with hover and a fine pointer (a mouse or trackpad)
  focuses the search when the list opens, so typing just works. A touch device
  does not: the keyboard would cover the list and the person may want to scroll
  it first. The field is visible at the top and a tap on it focuses it and
  raises the keyboard. Decided by `(hover: hover) and (pointer: fine)`, not by
  screen width, so a touch tablet showing the popover also waits for a tap.
- Sheets and the keyboard: on a phone the category sheet is one stable box,
  never sized by its result count. Keyboard down it is `min(70dvh, 640px)`;
  with the keyboard up (`use-keyboard-inset.js`: `--keyboard-visible-height`,
  `data-keyboard`) it is the visible area above the keyboard minus 12px,
  anchored to its top, the bottom bar hidden (the head's close button closes
  it), rows 44px, the list filling the rest and scrolling inside. The search
  is 16px so iOS does not zoom. Any new sheet with a search field must lift
  above the keyboard (`useKeyboardInset`) and not change height as results
  change.
- Keys with the search focused: Up and Down move through the results, Enter
  picks the highlighted one (typing highlights the first result), Escape closes
  with focus back on the trigger (the row's category label).
- Rows are 44 px on a touch device (52 px in the sheet), the sheet's list
  scrolls under the fixed search, a filter (several choices) toggles and keeps
  the popover open with Clear and Done.
- A pick may save (an Entries row): the list shows the rows busy, and a refused
  save keeps the list open with the message in an alert. It saves through the
  Edit entry card's own command (`persistExistingEntry`: one update, one audit
  event, the same refresh and habit learning); a row linked to Splits opens its
  editor with the new category instead, so the connected split is asked about.
- The Entries row's label is a button that looks like the quiet label it was
  (underline on hover, focus ring, a hit area that reaches above the text).
  The hit area reaches 44 x 44 px on a phone (2026-12-18): up to the row's
  top edge and 12 px each side, and down to 1 px short of the shop name,
  which keeps every tap (it opens the entry). For that the phone row has
  7 px more padding above the label and 4 px under it (rows are 11 px
  taller)
  (`tests/e2e/phone-tap-targets.spec.js` measures it; `phone-fit.spec.js`
  no longer skips it). A row's trip chip reaches 44 px too.
- It lives in lazy chunks (list, popover, styles, copy, guess request); the
  first screen carries only the host and the trigger.
- The last category is always in reach, by scrolling and by search, on a
  phone and a desktop. A popover opened inside a dialog or sheet takes the
  scroll lock while it is open (`category-popover-content.jsx`): the dialog's
  lock cancels wheel and touch scrolling outside the dialog, and the popover
  is drawn outside it. Guard: `tests/e2e/category-list-reach.spec.js`
  (390x664, 320x568, 1280x800).

## Usually shared on Splits

"Usually shared, not on Splits yet" (DOMAIN.md "Usually Shared") is a lazy
section of the Splits page, shown only when the server finds something, between
the settlement status and the activity list, never in a household view. It
re-uses the Review matches callout (the cream row with its one primary button:
"Review", "Hide" when open) and the match card (white, 18 px radius, soft
shadow): per shop the name and entry count, a person chip for who paid (the
Entries person colour), the group's amount as an openable figure
(`data-fig="spent"` with the group's entry ids and months, the figure's menu
offers View entries whose Spent total is the amount to the cent), one plain
line ("Usually half each in Baby River. Shared 8 of 9 times."; the payer chip reads "Joyce paid", so half each names no one), a
tick per entry (all ticked, so the person unticks the ones paid for alone) and
one primary "Add N". Over ten the button asks "Yes, add all N" with Cancel,
inline, never a browser confirm. After an Add a mint notice ("Added 2 entries
to Splits.") carries Undo. On a phone the callout is the whole section; Review
opens the standard list sheet (`split-list-sheet`, swipe down, Close at the
bottom bar). No new control style: money is plain ink, the pastel mint notice
and the Splits terracotta button are the existing tokens.

### Refunds not on Splits yet

The Usually shared section's other callout (DOMAIN.md "Split Refund"), in the
same cream callout with its rows under the count line instead of beside it:
one white row per refund (14 px radius, `--line` border, `--paper`), its
line and date, the amount right-aligned in the money-in tone (text only),
one plain line naming the purchase and how it was shared, and one primary
"Add to Splits". After an Add the section's notice reads "Added the refund
to Splits." with Undo. No new control style or colour; the rows wrap at
320 px (the phone fit check in `tests/e2e/splits-refunds.spec.js`).

## Waiting tap card

An Apple Pay payment that reached the app without its amount (DOMAIN.md
"Waiting Tap") is one line to finish at the top of Entries, above the lead
figures, oldest first; not on the trip view.

- One card per tap (`waiting-tap-card.jsx`, a lazy chunk with its own
  `waiting-tap-card.css`; the Entries page DTO carries `waitingTaps` only when
  one waits, so the first screen and the empty case grow by nothing). Card
  tokens (`--card`, `--card-border`, `--card-shadow`), the person's colour on
  the left edge (`getPersonColourVars`, passed in by Entries so the chunk adds
  no shared module), a clock icon in `--person-ink`.
- A bare tap (DOMAIN.md "Bare Tap", no shop): "Payment on CARD, today
  6:54 pm. No details came through.", a Shop text field on its own row
  above the amount row (focused first when opened from a link), Save
  refuses a missing shop with "Type the shop's name."; Not a payment says
  "Removed the payment on CARD. Nothing was saved."
- The line: "MERCHANT, today 14:02, CARD. The amount didn't come through."
  ("yesterday" or "Sun 15 Nov" for older days).
- Fields: an amount box (`inputmode="decimal"`, the number pad), the
  currency as 44 px pills (the card's own first and pressed; a trip's
  currency on that day, or the person's last currency abroad when they have
  a card for other currencies), and **Save** in the accent fill. On a phone
  Save takes its own row. **Not a payment** is a quiet underlined text
  button under it. Errors are one rose line (`role="alert"`), never a browser
  alert.
- Money hidden: no placeholder figure; nothing on the card is an amount.
- After Save or Not a payment the card becomes one status line ("Saved
  Periplus Bali." / "Removed Periplus Bali. Nothing was saved.") for the
  rest of the visit; the list, month and Summary refresh in the background.
- Opened with `?waiting_tap=<id>` (the Shortcut's `openUrl`, Ask's reminder
  "Add the amount") the card scrolls into view with its amount box focused.
- Saving runs the Apple Pay Shortcut's own save (`saveShortcutEntry`), so
  nothing on the card decides a category, card or rate.

## Trips and events on Entries

A trip or event (DOMAIN.md "Trip or Event") shows and is chosen on Entries
only. Summary and Month do not change.

- Row chip: a plain oat chip (`--chip`, ink text, its icon) with only the
  trip's name, after the other chips (`entry-chip-trip`, entries-route.css).
  No money tone, no person colour. Tapping it opens the picker for that row.
  The dashed variant (`is-suggestion`) is a suggestion that one tap accepts.
- Entry card: one Detail row, "Trip or event", after Category, in the same
  quiet style; empty reads "None".
- Picker (`entries-trip-events.jsx`, a lazy chunk fetched when a picker first
  opens): the category list's shape and classes. A search ("Find or make a
  trip or event"), then Now (trips whose dates hold today, with a Now tag),
  Recent (the three used last), More (A to Z), None when the entry is on one,
  and "New trip or event". A typed name nobody has is offered first as
  `Make "Jeju weekend"`; Enter makes it and puts the entry on it in one
  command, dated the entry's own day. Put-away trips are left out. Popover on
  a wide screen, the picker sheet on a phone (rows at least 44 px, lifted
  above the keyboard).
- Saving: a choice saves at once (`/api/trip-events/entries/set`, no "Are you
  sure?") and a note at the bottom says what happened with Undo
  (`/api/trip-events/undo`, through the change's audit event). A refused save
  keeps the picker open with the reason.
- Data: the Entries page DTO carries `tripEventId` on rows that have one and a
  `tripEvents` map of just those trips (name and icon).
  `use-trip-events-on-entries.js` reads a row's trip from the page by entry id
  (so an open editor's copy never hides it) with a small overlay for changes
  saved since, dropped once a page agrees.
- Filter and trip view: `entry_trip` in the URL (entry-filter-params.js,
  ASK_FILTER_PARAM_KEYS) asks the page for `trip=<id>`: every entry on the
  trip across its months, whatever the page's month (the header month stays
  as it was, a deviation from the mockup, which had the month step out).
  The filter bar and the phone's View and scope sheet have a "Trip or event"
  control opening the Trips & events sheet (`trip-event-views.jsx`); the
  island line names the trip first. The Entries top becomes the trip lead
  (`TripEventLead`): name, dates, days and entries; Spent; one pill per person
  (household view only), While away with a day's average, Before you went;
  Where it went and Day by day as bars (folded into two rows on a phone).
  Quiet Clear, Put away and Delete (with the Undo note). The money insights
  card is not shown in the trip view (it is about the month).
- Figures: every amount carries `data-fig="trip"` and the trip's id; the menu
  (figure-menu-model.js) opens the trip view narrowed: a person pill to that
  person's view, a category bar to `entry_category`, a day or Before / While
  away to `entry_id`. Spent is the list itself, so it offers Open Splits (when
  linked) and Ask only. The rule is `tripEventFigures` in money-figures.ts;
  `tests/openable-figures.test.mjs` proves every pill and bar for five views
  and scopes. Every trip figure's menu also offers "Open Seoul trip", the
  trip's own page (see "Trip page"), except on that page.
- Trips & events sheet: newest first, each with its Spent (an openable
  figure) worked out from one `trip=all` page read through the Entries code,
  so each equals its trip view's lead; put-away ones fold under "N put away ·
  Show"; empty, it teaches what it is for. Each row carries a 44 px arrow
  (aria-label "Open Seoul trip") beside its tap, as Spending mix's rows do:
  the row's tap still opens the trip view, the arrow the trip page. The trip
  view's lead has "Open Seoul trip" first in its quiet actions.

## Trip page

A trip or event's own page (DOMAIN.md "Trip page"; owner approved
2026-11-14 without a mockup), `/trips/<id>`, a lazy route (`trip-panel.jsx`,
`trip-page.css`, copy in `copy/en-SG-trip.js`). It belongs under Entries:
the Entries tab stays lit (its `routeIds`), the header's month control is
passive, and the page keeps the URL's view, month and scope for the way back.

- Layout: Summary's card grid and card head (`summary-grid`,
  `summary-card-slot`, `summary-card-head`), so it reads as the Summary
  dashboard. Twelve columns wide: the header across; Where it went and Day
  by day side by side; Who paid, Still owed and Biggest spending in thirds
  (halves without Still owed). Two columns from a 724 px page, one on a
  phone in that order.
- Header: the trip's icon, its name (h2), "13 – 19 May 2026 · 4 entries"
  (the trip's own dates, else its entries' first and last day), the eyebrow
  "Spent" and the amount, then (only when there are some) the butter
  "Estimate" chip with "2 amounts were paid in another currency and are
  estimates until the card statement comes in.". An empty trip says
  "Nothing is on it yet. Put entries on it from Entries." A quiet "Open in
  Entries" opens the trip view in the household view.
- How firm the total is (under Spent, owner approved 2026-11-22): Still
  owed's rows (`trip-owed`: a label, the amount in plain ink, at most 28rem
  wide) for each part with entries: "Confirmed by the bank", "Not on a
  statement yet", "Estimated". Each amount is a trip figure (its entry ids).
  No tone: an estimate is not an alarm. Then, when there are some, the quiet
  line "1 payment with no amount yet".
- Needs a look (a full-width card after the header, only when it has
  lines): "Payments that may be wrong or missing something"; an entry row
  (`trip-entry`: the name, a quiet line "Wed 8 Apr · why" that may wrap)
  with one `subtle-action` ("Add the amount", "Open", "Add to Splits", "See
  both"). Three show, then Spending mix's fold ("Show all N" with a down
  chevron, "Show fewer"). No amounts, so hidden money changes nothing here.
- Where it went: Summary's Spending mix card itself (`SpendingMixSection`,
  not a copy), titled "Where it went", "By category", with category colours
  from the palette. Its slices and list arrows are trip figures
  (`figureAttrs`: `data-fig-trip-category`) instead of a month's category.
- Day by day ("Tap a day to see what was spent"): one row a day with
  spending: "Wed 13 May", a bar (the accent tint the trip view uses) and the
  amount, plain ink. The row's tap opens that day's entries under it (read
  then, `GET /api/trip-page?trip&day`); a 44 px arrow beside it is the day's
  figure ("View entries for Wed 13 May"). A day before the trip's start date
  (flights bought months ahead) carries a muted second line under its date,
  "Paid in advance" (owner sweep, 2026-12-18), so it is never in the list
  without a reason; the trip's own days and a trip with no dates have none.
- An entry row (a day's, Biggest spending's): its readable name (the note's
  first line), a quiet line (day · category · who paid · the Wallet amount
  of an estimate), the "Estimate" chip when it is one, and the amount signed
  with its money tone (an expense rose, a payback mint), itself a figure
  opening that one entry.
- Who paid ("From each person's cards and accounts"): one row per payer:
  the person's chip (`cr-owner` with `getPersonColourVars`), a bar in their
  colour, the amount (a figure: their entry ids) and their share of Spent.
- Still owed ("For this trip's entries on Splits", only when on Splits):
  "Joyce owes Tim" and the amount (a figure: Open Splits and Ask), or
  "Nobody owes anything for this trip."; "Open Splits" at the top right
  opens the trip's split group.
- Biggest spending ("The 5 largest entries").
- Figures: `data-fig-view="household"` on the page, so every View entries
  opens the household's trip view whatever view the app is in; the menu
  never offers "Open Seoul trip" on the page itself.
- States: "Loading this trip or event…"; a failed read "This trip or event
  didn't load." with "Try again"; a gone trip "This trip or event is gone."
  with "Open Entries"; a day that did not load "These entries didn't load.
  Tap the day to try again.". Hidden money hides every amount and its tone;
  shares stay.
- Data: `trip-page-owner.js` holds the page and the opened days (one read
  when the page opens, through the shell's required read, bypassing the kept
  answer; a superseded read never lands).
- Picking many (`entry-pick-model.js`, pure and unit tested): a wide
  screen's filter bar has "Pick"; Shift-click or Ctrl/Cmd-click on a row
  also starts picking and picks it. On a phone a press and hold (about
  450 ms, cancelled by a move; `useHoldToPick` in entries-list.jsx) starts it
  with a light `navigator.vibrate(10)`, and the click that ends the hold is
  spent. While picking, the row's category bubble is a tick box of the same
  size (nothing moves), the row has `aria-pressed` and a soft accent wash, a
  click anywhere on it toggles it (its category label and chip do not open),
  Shift-click adds the run from the last picked row in screen order, and each
  date heading has "Pick the whole day" ("Pick day" on a phone; a second tap
  takes the day off when all of it is picked). Esc stops. The picked set
  lives in the panel (never the URL) and ends when the month, view, scope or
  any `entry_*` filter changes (`pickScopeKey`); rows stay memoized with an
  `isPicked` boolean and stable handlers.
- The floating bar (`entries-pick-bar.jsx` and `entries-pick.css`, a lazy
  chunk fetched when picking starts): the Splits floating bar's look in the
  same place on a wide screen (the page's own floating bar steps aside), and
  the tab bar's place on a phone (the tab bar, View and scope bar and round
  buttons step aside; every target at least 44 px). It reads "N picked ·
  $total": the picked rows' amounts as the rows show them, through
  `PrivateMoney` and with no money tone. "Put on a trip or event" (T) opens
  the same picker for the picked rows; "Category" opens the one category list
  and saves through the bulk category command (`POST
  /api/entries/update-category` with `changes`), asking "Yes, change all N"
  in the bar over 10 rows. Transfers keep their Transfer category and are
  left out. "Add to Splits" (`entries-pick-splits.jsx`, lazy; the choice is
  a popover under the button on a wide screen and a sheet on a phone, built
  from Add to splits' own group choices and share pills, with no new control
  style) holds the split group (the one used last on Splits, else the
  default, else the first; the only group when there is one), the share
  (the payer's half each, 0% or 100%, worded "Half each", "Joyce owes all of
  it", "All Tim's"; with two payers among the picked rows no one is named:
  "Half each", "The one who didn't pay owes it all", "All on the one who
  paid") and a plain preview ("12 entries to Splits with Joyce,
  half each, in Okaeri"). "Add N" posts the rows that can go (expenses not
  on Splits; the rest are counted, not sent) to `POST
  /api/splits/expenses/add-chosen`, the bulk add command Usually shared
  uses with one group and share for every entry, asking "Yes, add all N" in
  the bar over 10. The note names what was added, what was already on Splits
  and what was left out, with Undo (`remove-added` with `source: "chosen"`).
  Over 200 picked the bar says so and all three refuse (the server
  refuses too). After any change picking ends, the note offers Undo (the
  trip change's audit event; for Category the same command with the old
  categories) and the page refreshes through `runBackgroundRefresh`. T on a
  focused row (not picking) opens the picker for that row; T and Esc are
  ignored while typing or while a dialog or popover is open.
- The New sheet (`trip-event-edit-sheet.jsx`, design 2d): opened from the
  picker's "New trip or event" (with the one entry or the picked rows), the
  Trips & events sheet's quiet "New trip or event" beside Done, the
  empty Trips & events list ("Make your first one", `Start from "Bali trip"
  splits` for the household's split group with the latest expense) and the
  trip lead's quiet "Change". Fields in a dialog sheet (lifted above the
  keyboard): "Start from a split group" (new only; fills name, icon and
  currency from the group, and links it), Name, Icon (seven 44 px radio
  buttons, guessed from the name until one is picked), "Dates (if it has
  some)" as two native date fields, "Paid in (optional)" (a native select:
  "Not abroad" and the currencies in `TRIP_CURRENCIES`) and "Shared costs"
  (`Link "Seoul trip" splits`, or "No link"). From picked rows the dates
  default to their first and last day and the currency to the foreign one
  they were paid in (`POST /api/trip-events/new-defaults`). A new trip with
  dates or a group reads the draft's review list (debounced) and shows one
  line ("37 entries look like part of it. 28 paid in won and 9 already on
  Seoul trip splits. 12 more in these days were paid in dollars."); then the
  bar is "Check them" (save, put the picked rows on it in the same command,
  then open the review list) and "Make it empty" ("Save" when started from
  rows). Otherwise it is Cancel and Save.
- The review list (`trip-event-review-sheet.jsx`): title "Add to Seoul trip"
  with the dates; one folded card per group with its count ("Paid in won · 28
  of 28 ticked", "Also in these dates, in dollars · 0 of 12"), the first
  open; rows are a tick box, the description, "3 Oct · ₩1,260,000 · Shared"
  and the amount as rose money-out text (no tone and no won amount while
  money is hidden). "Booked before you went? · Search" opens a search field;
  its rows join as their own unticked group. Under them the line "Home bills
  in these days (rent, standing orders) are left unticked." when any is
  listed. The bar is Cancel and "Add N entries" (disabled at 0, refused over
  200), saving as `suggestion`; the note says "N entries added to Seoul
  trip" with Undo. The trip lead's quiet "Check entries from these dates"
  (when the trip has dates or a linked group) opens it too.
- The dashed chip: a row whose page entry carries `suggestedTripEventId`
  shows `entry-chip-trip is-suggestion` with "Seoul trip?" while it is on no
  trip (`rowChipOf` in use-trip-events-on-entries.js); one tap saves it as
  `suggestion` and shows "Put on Seoul trip" with Undo; nothing happens
  without the tap. It is the same 22 px chip as the others.
- Add to splits on a group a trip is linked to: the from-entry answer's
  `tripEventFollow` shows "Also put on Seoul trip" with Undo (the follow
  change's own audit event; the split stays).
- The trip lead names the linked group's cash per currency ("Also ₩96,000
  cash on Seoul trip splits, not in Entries"); the amount is an openable
  trip figure whose menu offers Open Splits and Ask.
- Bundle: the picker, note, lead, sheet, the New sheet, the review list and
  their styles are the `entries-trip-events` chunk, and the pick bar is the
  `entries-pick-bar` chunk. The first-screen bytes did not grow from this code; Vite moved its
  ~1 kB preload helper into its own first-screen file once Entries gained a
  dynamic import, so the file-count budget is 8.

## Mobile Sheet

`entry-mobile-sheet.jsx` (`EntryMobileSheet`) is the bottom sheet for the
Month plan sheets, the Entries add and edit sheets, and every dialog on
`SheetDialog` (see "Dialogs and small sheets" under "Lead · Support · Detail":
the import progress sheet, the Claude "I've topped up" sheet, the delete and
note sheets and the Settings editors). It behaves like the modal
desktop dialogs, and swipes down to close (below):

- Focus moves into the sheet on open. The sheet itself takes focus, not a
  field, so opening it does not raise the phone keyboard.
- Focus stays inside the sheet while it is open, including when something
  moves it outside directly.
- It looks and sits the same wherever it opens: a fixed bottom sheet over a
  dimmed backdrop. Its styles in `public/styles.css` are therefore not in
  the 760px phone block but in their own unconditional section, scoped to
  the sheet and its backdrop (which render only in a sheet layout). Month
  also opens it on a portrait tablet, where the page itself keeps its
  desktop layout; before this the sheet rendered at the bottom of the
  scroll-locked page there, out of reach. Rules that restyle the page while
  a sheet is open (`body:has(> .entry-mobile-sheet) ...`) stay in the
  phone block (see "Page State Rules").
- The rest of the page is hidden from screen readers (`aria-hidden`), and
  the backdrop covers the viewport in every layout, so a tap outside the
  sheet lands on the backdrop instead of the page. A touch drag or wheel over
  the backdrop does not scroll the page, and neither do the scroll keys.
- Escape or a backdrop tap closes the sheet, and focus returns to the
  control that opened it.
- Escape is a cancel, as in the desktop dialogs, so the draft is discarded.
- While `isSubmitting` (a save or delete in flight), Escape and backdrop
  taps are ignored, so the pending result and the draft are kept.
- Nested Radix layers (a category editor, the mobile select) close first on
  Escape, leaving the sheet open.
- A portalled dialog still bubbles React events through the component tree
  into the form or row that opened it. `CategoryEditDialog` therefore
  stops `submit`, `click` and `keydown` at its overlay and content, so
  saving a category from a sheet, the desktop composer or a list row
  saves only the category. It leaves `pointerdown` alone, because Radix
  uses it for outside-press dismissal. Any new dialog that can open inside
  a form needs the same guard.
- It is a Radix Dialog with `modal={false}` plus the modal pieces added
  back: a trapped, looping `FocusScope`, `hideOthers` from `aria-hidden`,
  `RemoveScroll` without its scrollbar styles, `overflow: hidden` on
  `<html>`, and a plain backdrop. Radix's own modal mode sets
  `pointer-events: none` and a scroll-lock custom property on `<body>`.
  Both inherit, so on a 2,000-row month every row recomputed its style on
  open and again on close. None of the pieces used here changes an
  inherited style (see "Mobile sheet: a lighter modal" in
  `docs/audits/macro-loading-baseline.md`). Keep it that way: a new modal
  behaviour for the sheet must not restyle `<body>` or the app root.
- Every lock is released on unmount, in any order. The `<html>` lock is
  counted (`page-scroll-lock.js`): the first sheet in saves the page's own
  styles and only the last one out restores them. Sheets opened from a
  sheet (Transfer details or Delete entry? from Edit entry) close together
  with it when their action succeeds, and React runs the outer sheet's
  cleanup first, so a per-sheet save-and-restore left `overflow: hidden`
  on `<html>` and the page never scrolled again (owner report
  2026-10-20). A new lock on the page must be counted the same way;
  `scroll-lock-release.spec.js` closes every kind of dialog and sheet and
  checks the page scrolls.
- It lifts itself above the phone keyboard. iPhone Safari keeps the layout
  viewport when the keyboard opens and only shrinks the visual viewport, so
  `use-keyboard-inset.js` sets `--keyboard-inset` on the sheet (the height
  the keyboard covers; toolbar wobbles under 120 px and pinch zoom are
  ignored), the sheet's `bottom` and `max-height` use it, and the focused
  field scrolls back into view inside the sheet. The phone Splits dialog
  does the same. Every bottom sheet with a `BottomActions` bar is one of
  these two (the Entries edit sheet, the Month plan-row sheet, Create split
  expense, the Claude credit "I've topped up" sheet); `tests/keyboard-inset.test.mjs` fails if a new one is not, and
  tests `attachKeyboardInset` (the hook's body) with a stand-in visual
  viewport. Browser tests cannot open an iPhone keyboard, so this is checked
  by unit test and on a real phone only.
- `headerAction` adds a control before the close button (the Entries edit
  sheet's money eye) and `className` a variant (`is-lead-sheet`).
- Swipe down to close (`sheet-swipe.jsx`, rules in the pure
  `sheet-swipe-controller.js`). The phone Splits expense dialog uses the
  same hook. A grab bar sits in the sheet's top padding (drawn only:
  `aria-hidden`, not a tap target; the ✕ and Cancel stay the keyboard and
  screen-reader ways out). The sheet follows the finger; released past
  30% of its height (80 to 160 px) or flicked down (0.6 px/ms, 24 px or
  more) it is dismissed.
  - Discard rule: each sheet passes `isDirty`, whether its draft changed
    since it opened (the Entries edit sheet's `hasEditingEntryChanges`; the
    others `useDraftChanged(draft, pickFields)`, which keeps the draft it
    opened with). Unchanged, the swipe closes it straight away. Changed, it
    springs back and asks "Discard changes?" in a bar at the sheet's bottom,
    under the thumb: **Discard** (destructive, `lsd-quiet is-danger`) closes
    it through the sheet's own close (the same as Cancel), **Keep editing**
    (`lsd-primary`, focused) keeps the draft. Escape or a tap outside while
    it asks means Keep editing. Never a system confirm. The form behind is
    `inert` while it asks.
  - Where a drag may start: the grab bar and header, or the body
    (`data-sheet-body`) while it is scrolled to its top. Never from a text
    field, an active text selection, a long press (500 ms before moving),
    content scrolled away from its top, or a scrollable list or chip row
    inside the body (`.planned-link-list`, a sideways chip row): those keep
    every touch. Sideways or upward movement hands the gesture back to the
    browser.
  - Scrolling stays native: `touchstart` is passive, `touchmove` cancels
    only a move the controller claimed for the sheet (a clearly downward
    one), and the sheet never sets `touch-action`. A touchmove the browser
    already made uncancelable (it started scrolling) ends the drag. A click
    right after a drag is eaten, so a drag never taps a row.
  - While `isSubmitting` the swipe is ignored, as Escape is.
  - `prefers-reduced-motion`: the sheet still follows the finger (direct
    manipulation), but springing back and sliding away are instant.
  - The styles (`sheet-swipe.css`) and copy (`copy/sheet-swipe-copy.js`)
    ship with the routes, not the first screen.
    `tests/sheet-swipe-controller.test.mjs` proves the rules and pins every
    sheet's `isDirty`; `tests/e2e/sheet-swipe-dismiss.spec.js` proves them
    in WebKit (iPhone 13) and Chromium, including real CDP touch scrolling
    of the body and of a long list inside a sheet.
- The opener is found by `sheet-focus-return.js`, not from
  `document.activeElement` alone: iPhone and iPad Safari (WebKit) do not
  focus a tapped or clicked button, so after a tap `activeElement` is
  `<body>`. The module watches trusted clicks in the capture phase and
  remembers the focusable control each one landed on (a key press clears
  it, because keyboard focus is reliable). The sheet takes that control as
  its opener during its first render, else the focused element, which is
  what Chromium gave before. Script clicks do not count, so the Entries
  floating add button, which forwards its tap to a hidden trigger, is the
  opener rather than the trigger.
- When the opener is no longer on the page (or the sheet opened from a
  link, with no opener), and nothing else has taken focus, closing moves
  focus to the `<main>` landmark (given `tabindex="-1"`) instead of
  `<body>`, so a screen reader carries on from the page content.
- `className` adds a class to the sheet (the Month plan sheet scopes its
  44px close button with it), and `footerContent` replaces the default
  footer (the plan sheet passes `BottomActions`, see "Lead · Support ·
  Detail").
- `npm run test:e2e:webkit` runs the `@webkit`-tagged sheet focus tests in
  WebKit with an iPhone profile (`playwright.webkit.config.js`); it is not
  part of the default suite. The same tests run in Chromium there.

## Page State Rules

Some CSS restyles the rest of the page while something is open: the tab
strip, the sticky View and scope bar, the floating add and totals buttons
and the floating Splits group row give way to the mobile sheet, a dialog or
an inline editor, and the Splits page has its own phone background. These
rules must not use a `:has()` that searches all descendants
(`body:has(.x)`). Chromium then walks the whole page each time an element
such a rule styles is restyled; on the 2,000-row month that was about 25 ms
of style work per sheet open or close at CPU 4x (see "Mobile sheet: page
rules" in `docs/audits/macro-loading-baseline.md`).

- Portalled layers are direct children of `<body>`: Radix portals each
  direct child of `<Dialog.Portal>` there without a wrapper, including the
  sheet's backdrop and content. Their rules use `body:has(> .entry-mobile-sheet)`
  and `body:has(> .note-dialog-overlay)`, which check only `<body>`'s
  children. A dialog that portals into a container, or wraps its overlay,
  would not be seen.
- Elements inside the page hold a flag on `<body>` through
  `page-flags.js`: `ref={pageFlagRef(PAGE_FLAG.entryInlineEditor, inlineEditorRef)}`
  on the Entries inline editor, `splitInlineEditor` on the Splits inline
  card and `splitsPanel` on the Splits panel. The ref sets `data-<flag>`
  while the element is attached (React 19 ref cleanup), so the flag changes
  in the same commit as the element, and CSS reads
  `body[data-entry-inline-editor] ...`. The callback is cached per flag and
  element ref, so rows need no extra hook. `PAGE_FLAG` lists every flag.
- The new look's flags, held only while the switch is on: `entriesPage`
  (a ref on the Entries panel: its up and down shortcut is a plain mark),
  `pageActionBar` (Imports while a batch is open, through a layout effect,
  and a ref on Home's cards: the shortcut moves to the top right)
  and `askKeyboard` (held by `useAskKeyboardFit` through
  `attachKeyboardInset`'s `onKeyboard` while the phone keyboard is up on the
  Ask page, and by the shell while it is up in Ask's layer: the shell's word
  bar steps aside). The round add button (Entries' +, Splits' add expense)
  and the picked rows' bar are direct children of `<body>` and
  are read as `body:has(> …)`, no flag.
- `tests/page-flags.test.mjs` fails on a descendant `:has()` in any
  stylesheet, on a body flag `public/styles.css` or a `new-look*.css` reads
  that the client does not set (or the other way round), and on a dialog overlay that is not a direct child
  of `<Dialog.Portal>`. `tests/e2e/page-chrome-while-editing.spec.js` pins
  the visible behaviour.

## Reference Data Owner

`reference-data-owner.js` owns accounts and categories: the query cache is
authoritative, and the owner keeps the last good DTO on screen while a
refresh runs. Every load and refresh takes a generation, so a superseded
request (for example one cancelled by a cross-tab refresh) never overwrites
newer data or shows the error screen. `use-reference-data.js` is its React
binding; App calls `refresh()` from mutation plans and
`refreshOrShowError(label)` from cross-tab refresh and the retry button.

## Page, Summary And Shell Owners

Summary (`summary-owner.js`), generic route pages (`route-data-owner.js`)
and the app shell (`app-shell-owner.js`) follow the reference-data pattern:
each owner keeps the last applied snapshot (with its request key) and a
generation, so a superseded load or refresh never overwrites newer data,
clears it or raises an error screen. A route-data refresh with
`apply: false` (Settings refreshed while another route is open) takes no
generation. Hooks (`use-summary-data.js`, `use-route-data.js`,
`use-app-shell-state.js`) bind them; App keeps loading status, required
work, the page error screen and the mutation refresh plans.

The Entries panel's page DTO has its own owner (`entries-data-owner.js`,
bound inside `useEntriesPageData`): loads and refreshes take a generation,
and a refresh whose month and view are no longer active returns before it
clears any cache or fetches, so an edit's late refresh can neither
overwrite nor stall the month the person moved to. The owner also tracks
which request the page on screen belongs to (`seed(page, params)` and
applied loads set it). The latest load or refresh can fail while that page
is still another month's or view's. The owner then sets `loadError`, keeps
the page for open drafts, and does not rethrow, so no refresh notice
appears. A load that fails over this request's own page is rethrown, and
the panel reports it through `runBackgroundRefresh`. Aborts and cancels are
never errors.

The panel reads the linked entry (`editing_entry`) straight from the URL and
keeps only whether it already acted on the param's current value
(`linked-entry-request.js`, synced while rendering, not in an effect). The
open effect handles each value once, so an editor closed by a save, a
transfer link or a close is never reopened while the param clear is still
pending.

Refreshes after a save go through `runBackgroundRefresh` from
`use-refresh-notice.js` (owner: `refresh-notice.js`). App uses it for every
background shell, reference-data, route-page and Summary refresh in its
refresh plans, and passes it to the Month, Splits and Entries panels. A
failure resolves to `null`, keeps the saved data on screen and shows the
inline refresh notice with "Refresh now" (it reruns the failed refresh) and
"Dismiss". Aborted and cancelled requests, a shell request overtaken by a
newer one, and failures that land after a route change are silent; a route
change clears the notice. When several refreshes fail together (a page and
its shell), "Refresh now" reruns each of them.

`use-app-sync-subscription.js` owns the cross-tab BroadcastChannel and
storage listeners; its parse and dispatch helpers are pure.

## Layout Breakpoint Boundary

`use-viewport.js` is the only client module that calls `matchMedia` for
layout; nothing else reads `innerWidth` or repeats a query string. It has
three queries (the third, `ASK_DOCK_WIDE_QUERY` `(min-width: 1280px)`,
only says where desktop Ask docks: "Desktop Ask"):

- `MOBILE_LAYOUT_QUERY`, `(max-width: 760px)`, is the phone layout and
  matches the `@media (max-width: 760px)` blocks in `public/styles.css` (a
  unit test checks the stylesheet). Entries, Splits, the responsive pickers,
  the spending chart, the last-period hint, inline editor scrolling, the
  Splits group strip and focus visibility use it.
- `MONTH_SHEET_LAYOUT_QUERY` adds `(max-width: 1024px) and (orientation:
  portrait)`. Month plan and income rows open the mobile sheet on a portrait
  tablet too, while the CSS and every other page keep the desktop layout.
  This difference is deliberate; do not merge the two queries. The CSS has
  no copy of this query: the sheet's own styles apply whenever it renders
  (see "Mobile Sheet").

Render code uses `useIsMobileLayout()` / `useIsMonthSheetLayout()`, built on
`useSyncExternalStore` with one shared `MediaQueryList` per query, so the
value is right on first render and a resize or rotation switches the layout
without a reload. With no window (server render, unit tests) they report
the desktop layout. Event handlers and effects call `isMobileLayout()` /
`isMonthSheetLayout()`, which ask `matchMedia` at that moment. The Month
open handlers must keep this fresh read: the row-open spy in
`tests/e2e/month-page.spec.js` counts it. Focus visibility also treats a
visual viewport of 760px or less (pinch zoom) as mobile.

Between the two layouts there is a CSS-only mid-width range, 761 to
1,099 px (portrait and landscape tablets, small laptops), where the desktop
layout must still fit the screen. It needs no JavaScript, so it has no
query in `use-viewport.js`. Its blocks are
`@media (min-width: 761px) and (max-width: 1099px)` (plus one to 960 px;
the header's and Month's are page-width container queries, below) and
never touch the phone or wide-desktop rules. A header block for 1,100
to 1,199 px follows it (see below).

The header and the Month mid-width rules are container queries on the
page itself: from 761 px `.shell` is `container: shell / inline-size`, and
those blocks read `@container shell (...)`. Without the docked Ask panel the
page is the window less 36 px (the shell's gutters), so a 1,100 to 1,199 px
window is a 1,064 to 1,163 px page and nothing changes; with the panel
docked, the narrower page lays out like a window of its width, so the
header stays one row and the Month tables fit or scroll inside their
section, never under the panel. Other pages keep their window-width rules
(none of them spills past the panel at 1,280 or 1,440 px;
`tests/e2e/header-tab-fit.spec.js` checks every page). The header rules are in
`public/styles.css`, because every page shows the header. The Month rules
are in `src/client/month-mid-width.css`, which `month-panel.jsx` imports,
so they ship with the lazy Month route and stay out of the first-screen
CSS budget (`npm run check:bundle`). That file loads after `styles.css`
and after `month-route.css` (the Month route's general rules), so its
rules win over base rules of the same specificity.

- The header's period controls wrap below the page tabs as one group.
  Before, they widened the page up to 960 px and slid under the tabs from
  961 px, covering Settings and FAQ.
  From 1,100 px the header is one row (pills, tabs, period controls), with
  no second row, hidden tab or sideways scroll. The seven page tabs (Check my
  books, 27 October 2026, is the longest) need the tight spacing at every
  width: at the old desktop spacing the row needed about 1,160 px for six tabs
  and about 1,280 px for seven, and the page never grows past 1,164 px (the
  shell's content width stops growing at a 1,200 px window). From 840 px
  (`@container shell (min-width: 840px)`; it was `(max-width: 1163px)` too,
  a 1,100 to 1,199 px window, until the seventh tab) the header
  gap, view pill and tab padding (5 px a side, it was 7), tab and period gaps
  and the period box (padding, gap, `min-width` 236 px, still wider than the
  Summary range) tighten by about 125 px, leaving about 5 px spare at 1,100 px
  with seven tabs; the text size is unchanged. A wide desktop (1,200 px and
  wider) now has this spacing too, where it had the looser one before
  (before and after screenshots: `docs/audits/ledger-checkup-screen/`);
  phones are pixel-identical to before. `tests/e2e/header-tab-fit.spec.js` checks every page at 1,100,
  1,120, 1,200 and 1,279 px: `elementFromPoint` at each tab's edges and
  centre and each period control, one shared vertical centre for the row,
  and the 1,440 px header height; it also pins the 1,440 (the tight one) and
  390 px header spacing. A two-row header here (period controls below the tabs) was
  tried and rejected because it pushed the page down.
  A page 840 to 1,063 px wide (an 876 to 1,099 px window, or the docked Ask
  panel beside a 1,280 to 1,499 px one) keeps one row too: the same tighter
  spacing, the period box sized to its words (`min-width: 0`), and Imports,
  Settings and FAQ behind the existing "More pages" menu, as on a phone
  (`@container shell (min-width: 840px) and (max-width: 1063px)`;
  `header-tab-fit.spec.js` checks every page at 1,024 px and with the panel
  docked at 1,280 and 1,440 px). The spare room at 1,100 px is a few
  pixels at best and none with a wider system font (Windows, Linux need
  about 30 px more), so the fit is measured, not assumed: `useTightTabs`
  (`app-shell-navigation.jsx`) marks the strip `is-tight` whenever its tabs
  overflow it (re-checked on a header or period-box resize, a page change
  and font load, toggled on the element without a render), and a tight
  strip puts Imports, Settings, FAQ and Check my books behind More pages (as
  below 1,064 px) at any desktop
  width. `header-tab-fit.spec.js` runs on Linux CI too, accepts either
  seven tabs or the tight three plus More pages, never a covered tab, and its wider-text case (0.05 em letter spacing) checks
  the tight state, that no tab is covered, and that widening the window
  brings all seven back. Below
  840 px (a 761 to 875 px window) the wrap above still applies: there one
  row does not fit (at 761 to 960 px the view pills already sit on their
  own row).
- The Month panel and plan sections may shrink below their tables'
  min-content width (a grid item's automatic minimum is its min-content,
  which is the whole table), so `.month-table-wrap` scrolls inside the page
  and the page never scrolls sideways. Tighter cell spacing and two-line
  notes let the tables fit whole from about 900 px; below that the Account
  and Note columns scroll inside the table, while Category, Item and the
  money columns stay on screen. Inline Save and Cancel stick to the visible
  edge of the table. On a portrait tablet the row sheet shows every field.
- From 1,100 to 1,199 px the full-size tables need a little more than the
  route grid: with the Mac's fonts the panel ran into the shell's 18 px
  right gutter, and with wider fonts (Linux CI) the page scrolled sideways.
  A last block in `month-mid-width.css` tightens cell padding to 6 px,
  header letter spacing, the category gap and the note cut-off (160 px,
  still one line), so the tables
  fit the grid whole with about 50 px spare under Verdana. The panel keeps
  its automatic minimum width here: making it shrinkable instead clipped
  the note edit icons. `header-tab-fit.spec.js` checks 1,100 to 1,279 px
  with 0.05em extra letter spacing and money shown: no sideways scroll and
  every note edit icon inside its table.

`tests/e2e/month-mid-width-layout.spec.js` checks this at 820×1180 (full
mobile emulation) and 1024×768. With mobile emulation, as on a real tablet,
a too-wide page grows the layout viewport, which moves controls and the
fixed sheet off screen, so keep new Month and header content shrinkable.

Route warmup reuses `MOBILE_LAYOUT_QUERY` for its narrow-viewport signal,
but its mode also needs `(pointer: coarse)` and stays in
`selectWarmupMode`, because warmup is about the device, not the layout.
`tests/e2e/viewport-breakpoints.spec.js` resizes one page across both
widths.

## Plan Studio

The Month page's Plan view as money jobs (owner decision, 2026-10-15; DOMAIN.md
"Plan Studio"; approved mockups
`docs/proposals/plan-studio/plan-studio-mockups.html`, direction A, Waterfall,
plus C's "What if I save more?"). It sits above the plan tables, which stay
the place for sorting and the sections (Studio's row menu reaches notes,
details, matching entries and removing a line; "Add a line" adds one). Since v2
the tables show only in the List view (Sliders | List), and the sliders stay mounted
(hidden) while they do. Simple view never loads it.

- Of this repeats (owner decision, 2026-12-02, stage 2): a line's foot can
  carry "$48 of this repeats" (`.ps-row-repeats`, muted ink, a quiet 44px
  button); the plan tables put the same words under the planned amount
  (`.month-plan-repeats`). Both are openable figures (`data-fig="spent"`
  with the entry ids, `planRepeatsFigureMinor`), read from `GET
  /api/repeating-charges/month`'s `planCharges` by `plan-repeats-model.js`:
  a category's only line gets all of the month's listed repeating charges in
  it (recorded, plus ones Coming up places in the month at their latest
  recorded charge); lines that share a category get only the recorded ones
  each matched. Never toned, never a second budget, never changes the
  planned amount; hidden money hides it; no new control. When the figure
  equals the line's planned amount to the cent (as shown, so a slider's
  draft counts) the words are "All of this repeats" instead
  (`repeatsWords`); the figure and what it opens are the same.
- Popup dismissal: pinned information, row menus, exact-amount popovers and
  figure menus consume a dismissal press instead of forwarding it to a slider
  or another plan control. Summary/Month header period and More pages menus
  are modal too. Drag/hover/focus explanations remain passive so a
  live thumb or keyboard edit can update its explanation. Phone amount editors
  already use modal sheets. The next press after dismissal can edit normally.
- Loading: `plan-studio.jsx` is its own chunk, imported by `month-panel.jsx`
  when Plan view renders; until it arrives an empty, invisible block
  (`.plan-studio-reserve`, 560 to 640 px) holds its place. Nothing is in the
  first screen (`check:bundle` unchanged) and the studio makes no request of
  its own: it reads the Month page rows and the lead's figures.
- Parts: the big picture card (plan balance banner with its one-tap fix, the
  bar, its legend and hint), how the month is going (money in and spent bars
  with the plan line and "Usual by today"), What if I save more?, then each
  job's rows (Money in, Spend, Save, Invest).
- The bar: Spend, Save, Invest and Left over on one scale; an over-allocation
  is a hatched rose slice past the dashed "Planned in" line; the lines between
  slices are 44px sliders (drag, or arrows, Shift for five steps) that move
  money between neighbours (the last line takes from left over); a job opens
  to one slice per category. Dragging is one Undo step.
- Rows: name, amount (tap for the popover), lock, "view entries" through the
  shared figure menu, a slider with nudge buttons of one step, one line of
  status, and chips (the change from saved, the owner or Shared with each
  person's part). Savings are measured by money kept so far, as the lead's
  Saved is.
- Controls: Undo, Reset to saved, Take from, Save plan (disabled until
  something changed). Notices are an inline status line, never a browser
  dialog. A failed save keeps every edit and offers Try again; a 409 says the
  plan changed and keeps the edits.
- Balanced columns: from a 860 px studio width the cards and each job's rows
  are CSS columns (`column-count: 2`, `break-inside: avoid` on every card and
  row, a job's rows may continue in the second column), so the browser
  balances the two by height and neither runs long beside unused space. Row
  and card heights do not change while editing (fixed footers, reserved
  lines), so nothing jumps between columns. One column on a phone and below
  860 px. `tests/e2e/plan-studio-layout.spec.js` measures it.
- Colour: pastel tokens and money tones only; jobs are palette picks
  (`paletteColour`), rows take a person's colour (income), the category colour
  (spend) or the job colour; hidden money turns every fill grey, drops the
  headline's sign and every status line, and gives screen readers "Amount
  hidden". Motion (rolling numbers, bar flow) is off under
  `prefers-reduced-motion`.
- Plan Studio v2 (2026-10-15, `docs/audits/plan-studio.md` "v2"):
  - Layout: the big picture (headline, bar, Planned in by source) takes the
    full width; the two cards under it (how the month is going, What if I
    save more?) share one row from a 860 px studio width and stack below it
    (a lone card, the household view's, spans the row); the one list under
    them stays in balanced columns. `plan-studio-layout.spec.js` measures
    1280, 1440, 1920 px and a phone.
  - One list grouped by money job (`studioGroups`,
    `plan-studio-v2-model.js`): Money in, Spend (dated lines first with a
    "due 2 Oct" tag), Save, Invest. Planned items and budget buckets are
    storage and are not named in Studio. "Add a line" (Spend) and "Add
    income" open the plan-row sheet; a dated line is stored as a planned
    item, an undated one as a budget bucket (`plan-line-section.js`).
  - Slider popover (`plan-studio-info.jsx`): the same Radix popover as the
    amount editor, anchored to the row's controls; hover or focus on a wide
    screen, the 44px info button on a touch screen (pinned until tapped
    again) and while a slider moves. It reads the row's `history` and the held
    plan; hidden money draws no popover and no info button.
  - Row menu (`plan-studio-menu.jsx`): Edit note, Edit details (the plan-row
    sheet: label, category, date, account, note), Match entries (dated
    lines) and Remove line (asks first). The entries behind a line open from
    its status line, as every figure does. This is the least-clutter way to
    keep every table feature reachable; the Tables view still holds the rest
    (sorting, bulk look at the sections).
  - Sliders | List (`plan-mode-switch.jsx`; named "How to show the plan"; the
    stored values stay `studio` and `tables`): the Plan | Simple control's
    look (`lead-view-switch`). It is drawn inside the toolbar's row, after
    Undo and Discard changes on a phone and at the far right after Save plan
    on a wide screen (`inline`), so it takes no row of its own; over the List
    view, which has no toolbar, it has a row to itself. The sliders stay
    mounted, hidden, once shown, so held changes survive a visit to List (a
    dot on Sliders says they are held). Remembered per login (`plan-mode.js`, `viewer-preference-store.js`;
    the shell reaches it through `app-shell-watch.js`, so the first screen
    carries only `publishAppShell`).
  - Extra income: a quiet line in the pace card with Add to Savings (a
    confirm dialog; Cancel writes nothing); one Save plan request raises
    Savings and adds the same amount to planned money in (the person's Extra
    income line, created or raised: `planExtraIncomeToSavings`,
    `createChangeForRow`).
- Not in the studio: Room to spend per day (the mockup's third what-if
  figure): a per-day figure reads as a safe-to-spend promise, which money
  insights never give. No haptics beyond a short vibration when a touch press
  enters fine control.

## Route Warmup Boundary

Optional work (route code and speculative page data) starts only
when the active route is usable, and it never delays a navigation or a
required read.

- `route-warmup-policy.js` (pure) decides whether one candidate may start and
  which exact destinations are worth considering. Desktop and mobile have
  separate limits; hybrid or unknown devices get the mobile policy.
- `route-warmup-scheduler.js` owns the quiet period, the per-visit budgets
  and the one-at-a-time queue, with an injected clock.
  `route-warmup-engine.js` feeds it browser signals (visibility,
  connection, interaction, editable focus, route work). It is a lazy chunk,
  fetched by `use-route-warmup.js` the first time the page is usable, and
  imports no React and no first-screen module; the tab links' hover and
  focus handlers stay in `use-route-warmup.js` and reach the scheduler
  through `warmupBridge`.
- `route-modules.js` is the only route-code loader, shared by navigation and
  warmup, so a warmed chunk is the one the route uses.
- `query-leases.js` keeps the two fetch paths. Required reads take a lease
  before touching the cache, and fetch again each time a cache clear cancels
  their shared request, so a live caller never receives a cancellation its
  owner would take for "superseded" and leave the page loading. Speculative
  reads are cancelled at their
  deadline unless a required reader joins them (promotion). It also times
  required network fetches: mobile data warmup needs a recent reading of
  500 ms or less.
- `route-warmup-data.js` builds speculative requests with the same key
  builders as the required readers. `route-warmup-admissions.js` lists the
  data families measured cheap enough for mobile, currently only the Entries
  page (gzip bytes and handler p95 on the 10k fixture). Mobile preloads data
  only on a 4g connection without data saver; a browser that reports no
  connection (iPhone Safari) stays code-only.

## In-App Guide Boundary

The FAQ route renders two Markdown guides as tabs: `docs/user-guide.md`
(User guide) and `docs/developer-guide.md` (For developers).

- `guide-markdown.js` is a pure parser for the small Markdown subset the
  guides use (parts, sections, subsections, lists, tips, code, images, inline
  bold, code and links). It gives every heading a stable id and classifies
  links as in-guide anchors, cross-tab anchors (`?faq=developers#id`), app
  routes, public files or outside sites. Tests reuse it to check that every
  link, anchor and image resolves.
- `faq-panel.jsx` owns the tab state in the URL (`faq=developers`; the user
  guide is the default and has no parameter) and loads each guide through its
  own dynamic import, so the developer guide downloads only when its tab
  opens and neither guide reaches the first-screen bundle.
  `sanitizeTabParams` drops `faq` on every other route.
- FAQ styles live in `faq-panel.css`, loaded with the lazy route. Screenshot
  families (`/faq/guide/desktop/`, `/phone/`, `/iphone/`) get a fixed aspect
  ratio so lazy images never shift a deep-linked section.
- The route stays static: it reports ready immediately and never busy.
- Layout (Lead · Support · Detail): the guide is the lead. The contents are
  Support: open beside the guide on a wide screen, one 48 px row ("Contents",
  `aria-expanded`) on a phone, so the first section starts on screen; the guide
  tabs are two equal 48 px segments on a phone. While a guide downloads the
  page shows the shared placeholders and one "Loading guide..." line
  (`.faq-guide-status`); a failed download is the shared rose `ErrorPanel`
  with "Try again".

## Check My Books Page

The Ledger check-up's screen (`/check`; DOMAIN.md "Ledger Check-up",
`docs/flows/check-flow.md`). It is a lazy route (`check-panel.jsx`); the first
screen carries only the tab's name and the registration (about 100 bytes of the
entry chunk and the header's spacing change). It runs only when opened or asked
again.

- Placement: the seventh page tab after FAQ on a wide screen, the fourth item of
  the `•••` "More pages" menu on a phone and in a narrow window. No badge.
- Lead · Support · Detail: the lead is one summary line ("3 things need fixing
  · 5 worth checking · 12 good to know", or "Everything checks out" as the
  shared empty card); the support is three sections (rose "Needs fixing", butter
  "Worth checking", sky "Good to know", the state-banner tones with their
  `-ink`) holding one collapsible group per heading with its count; the detail
  is a row per problem (title, sentence, its lines, the money involved as plain
  text, one fix button or a quiet note, "This is fine").
- A big household (a hundred unlinked transfer pairs) is never a flat list: a
  group shows five rows and "Show N more", "Showing 50 of N" when the report
  sent fewer than exist, "There may be more than shown" when a read hit its
  limit. The first group of the highest section starts open; the open groups are
  remembered per device.
- "Link these N clear pairs": in the open group "Transfers waiting for their
  other side" of "Needs fixing", the first item is one grouped line (a
  `check-item check-clear-pairs`: title, sentence, the newest three pairs as
  evidence, "and N more, <month> to <month>") in place of one card per pair,
  with one `check-fix` button; "N more each need a look one at a time." sits
  under the other cards. The view-model (`clearPairsLine` in `check-model.js`)
  reads `clearTransferPairCount` and `clearTransferPairs`. It
  opens the shared `SheetDialog` (a sheet on a phone, a dialog on a wide
  screen), hosted by the panel so it outlives the group: the count and month
  range, the first ten pairs (date, amount, from account to account; no amount
  while money is hidden), the plain sentence, no-bulk-undo note, an optional cap
  note, Cancel and "Link N pairs". It ends on a result line and Close, and the
  page refreshes behind it. The group's height does not change when the dialog
  opens or closes, and focus returns to the button (or the page title).
- "This is fine" hides a row in place ("Hidden." with "Undo", focus on Undo) and
  moves the counts at once; "Show hidden (N)" lists what was hidden with "Show
  again". A refused write puts the row back and says so.
- States: a skeleton that reserves 460 px (520 px on a phone) with a disabled
  "Checking…" button; the shared rose `ErrorPanel` with "Try again" when the
  first check fails; a butter `StateBanner` with "Try again" when "Check again"
  fails (the earlier result stays); "Could not check this" with "Try again" for a
  check that could not run, which also stops the page saying "Everything checks
  out".
- Hidden money: every amount in a sentence, line or note is `••••`, the amount
  lines and "$N involved" are dropped, and a sentence that says which way money
  went is replaced; counts, headings and buttons stay.
- Accessibility: landmarks per section, group buttons with `aria-expanded` and
  `aria-controls`, every button 44 px or more and named for its problem, a polite
  status line for results, reduced motion turns off the group arrow's turn.
- Data: `check-data-owner.js` is the one owner (see "Page, Summary And Shell
  Owners"); it takes the shell's required read with `bypassCache`, a generation
  per read, and re-reads a read that a write overtook. It must not import
  TanStack Query, `query-leases.js` or `refresh-notice.js` (an import from a route
  chunk splits the entry chunk; `tests/client-route-chunks.test.mjs`).
- "Say what this is" (DOMAIN.md "Payee Rule"; `docs/flows/check-flow.md`):
  the primary button of a "Transfer(s) with no matching entry" card of
  payments out (`inPlaceFor` type `say_what`), with the quiet "Open in
  Entries". It opens `payee-sheet.jsx`, a lazy chunk shared with Settings
  (its CSS, `payee-sheet.css`, comes with it, so the switch row repeats the
  Settings switch's rules instead of relying on `settings-route.css`). The
  shared `SheetDialog`: a LeadCard (the name, the lead line, the owner's
  person chip and "Transfer"), "The bank's words:" with the bank text in a
  monospace span, three radio rows in one card (Spending opens a Category
  row from the one category list, `PickerRow` with `categoryPick`), the
  switch row and the note; Cancel and Save. The save runs through
  `owner.resolveInPlace` like the other fixes here. Requests:
  `payee-api.js`; copy: `copy/payee-copy.js` (linted by
  `tests/payee-copy.test.mjs`).

## Who You Pay

Settings, Category matching: `settings-who-you-pay.jsx`, above "How matching
works". It reads its own route (`GET /api/payee-rules`) when the section
opens, so the Settings payload carries none of it, and renders nothing until
something is remembered. The heading and rows reuse What Ask remembers'
pieces (`settings-habit-heading`, `settings-habit-row`, `DeleteRowButton`
with "Forget this" and its in-app prompt). A row opens the same
`payee-sheet.jsx` without the switch and the note: changing what is
remembered never changes entries.

In the import review, `import-filed-as-before.js` decides the cue: a row the
preview filed as before (`filedAsBefore`) keeps it only while its type and
category are still the remembered ones. The summary strip adds a plain
`import-summary-item` ("N rows filed as you said before"), the phone row line
ends "· as before", and the Edit row sheet adds a sky "As you said before"
chip and the explaining line in the existing `import-row-review` box. The
wide-screen table has no per-row cue; the strip says the count there too.

## Purchases From Another App

DOMAIN.md "Assistant Intake", "Assistant Key", "Source Link".

- Settings' section is `settings-assistant-keys-section.jsx` with its own
  requests (`assistant-keys-api.js`), read only when the section opens, as
  the "Send files" section does: the Settings payload carries none of it. A
  key appears once, right after Make a key, with Copy key; the list shows
  each key's name, whose it is, when it was made and last used, and Stop
  this key, which asks "Yes, stop it" in place (no browser confirm).
- The marker on an entry is the existing bank state chip: `entry-source.js`
  maps `addedBy: "receipt"` to "From {label} · not checked" (the butter
  provisional tone), and More details' Added by row to "A receipt your
  assistant sent". Saving the entry turns the reference into
  `receipt-checked:` and the chip goes back to the plain provisional one.
- A source link is one quiet line, `source-link-note.jsx` ("Open receipt in
  {label}", new tab, `rel="noopener noreferrer"`), under the entry editor,
  the Splits expense card and a trip row in Trips & events; a long label
  wraps. The trip page shows `tripEvent.sourceLink` as a quiet "Open in
  {label}" under its dates (the Trips & events list says the same, not
  "receipt"), and `receipt_unsure` Needs a look lines through
  `needsLookLine` (trip-page-model.js): one plain line per reason, one
  action where it is fixed, "Open receipt in {label}" under it, and a
  generic "This needs a look." for a reason it has no words for.
- Trips another app linked (DOMAIN.md "Sender Trip") are listed in the
  same section under "Trips linked to another app": each trip's name, "Linked
  as {id}" and Unlink, which asks "Yes, unlink" in place, as Stop this key
  does. Unlinking keeps the trip and everything on it.

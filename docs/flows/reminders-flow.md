# Reminders Flow (To do)

To do in Ask, the section called "Reminders" until 2026-12-18 (built 2026-10-28 on the owner's instruction to complete it; DOMAIN.md "Reminder",
[`docs/proposals/reminders/README.md`](../proposals/reminders/README.md) for the
approved proposal and its mockups,
[`docs/audits/reminders.md`](../audits/reminders.md) for the rules as built,
the false-positive analysis, the budgets and the decisions on the proposal's
open questions). Up to a few short cards at the top of the Ask conversation:
a card bill due soon, a statement that should be out but is not imported, a
Splits settle-up that has waited, a subscription whose price changed and
what is left of a month that has ended (its leftovers). Fixed rules decide when each shows. No AI, nothing
pushed, nothing stored on the server.

Owner decision, 2026-12-18 ("To do, one list for what needs the person"):
the places that asked for something on their own joined this list, under
the label **To do**: the scheduled check (Money insights' warning that a bank
account's statement balance can't cover payments due), Check my books' Needs
fixing for unlinked transfer pairs, bank files sent from the phone, possible
split links and category suggestions. Card payments waiting for their amount
or shop left it (the bank file fills them in) and are counted in one muted
line. No new page, tab or route.

## Route Flow

- There is no route of its own and no page: the cards are a section at the
  top of the Ask thread (`reminders-block.jsx`, in the Ask route chunk,
  `ask-panel.jsx`), after the Claude credit notice and before "Since you last
  looked". Chat mode only: add mode (Entries +, Splits receipt) and the Apple
  Pay Shortcut's saved card show none and never ask for them. Never a banner
  over a page, a modal or a browser alert.
- The same section renders in the phone's Ask page, in the desktop docked panel
  (3 cards) and in the popup (2 cards): `placement` decides (`cardLimitFor`).
- A card's main action opens the page that settles it through Ask's own
  `goTo` (so the view, month and scope carry over, and in the dock the page
  opens beside the panel): card bill `/entries` filtered to that card
  (`entry_wallet`), statement `/imports`, Splits `/splits`, price change
  `/entries` searched for the payee (`entry_search`), a month's leftovers
  `/month#month-wrap-up` for that month, and its rows `/entries` in Other for
  the month (`entry_category=Other`), the same `/month#month-wrap-up` for
  unconfirmed estimates (its row opens exactly them) and `/splits`; the scheduled check
  `/summary`, Needs fixing `/check` (when it has no clear pair), waiting files
  `/imports`, split links `/splits?split_mode=matches` (Splits' review of
  possible links) and category suggestions
  `/settings?settings_section=categoryRules`. There is no "‹ Ask" way back:
  design.md "Ask origin" is the way back from Ask to the page that opened it,
  not the other way.
- Needs fixing with clear pairs fixes in place: **Link it / Link both / Link
  all N** lazily loads `todo-link-pairs.jsx`, which renders Check my books'
  own clear pairs dialog (`check-link-pairs-dialog.jsx`) over Ask with its
  preview read and its one command (`POST /api/ledger-checkup/clear-pairs`);
  after it links, the entries, month and summary pages are invalidated and
  To do reads again, once (the read replaces the one the invalidation
  scheduled). The card counts every open transfer pair in the view (not the
  report's first 50 of a kind), so its number, "Link all N" and the dialog
  agree. **This is fine** posts the check-up's own dismissal
  (`POST /api/ledger-checkup/dismiss`, one per problem on the card).
- The cue is the existing 7 px accent dot (`.tab-dot`): on the phone's Ask
  tab (`ShellRouteTabs` `remindersCount`) and on the desktop Ask field's
  sparkle while the panel is closed (`AskDockField` `remindersCount`,
  `.ask-dock-field-dot`). It is the conversation-in-progress dot: one dot for
  both, and the link's label says why ("Ask, 3 things to do", "Ask,
  conversation in progress and 3 things to do"). The Settings tab's number
  for category suggestions is gone (2026-12-18): they are a To do.
- Not in v1: push, email, calendar, Web Notification, home-screen badges,
  a Settings page for reminders.

## State Flow

| State | Owner | Notes |
| --- | --- | --- |
| the answer for a view | the query cache, `queryKeys.reminders(viewId)`, read by `use-reminders.js` | one store; the dot and the "Since you last looked" card read the same entry; no `useState` copy |
| Later, hidden for good, seen, a checklist shown open or finished | `localStorage` `monies.reminders.v1` through `reminders-device-state.js` (read, subscribe) and `reminders-actions.js` (the writes) | per device, versioned, pruned after 90 days, every access in `try/catch`; with storage blocked every reminder shows and a choice holds for the page's life |
| the folded line after a choice, "N more" open, the finished checklists to show | component state in `reminders-block.jsx` | for this visit only |
| money hidden | `useMoneyPrivacy` | the model masks every amount (`••••`), drops tones and the words that say who owes whom |

- Reading: Ask reads the answer once it is usable (`routeUsable`) through the
  shell's required read (`fetchRequiredQuery`: `fetchQueryWithLease`), joining
  a kept answer for 60 seconds, and again when a save that can change a
  reminder invalidates a page (entries, splits, imports, month, summary,
  shell, settings) once it settles, and after a To do card's own fix (Link,
  This is fine). A failure leaves no answer and nothing on screen.
- Choosing: Later (Tomorrow, In 3 days, Next week = the coming Monday, each
  with its date, then the kind's "not for this one") folds the card into one
  muted line, "Back on Thu 15 Oct" with Undo, for the rest of the visit; the
  card is gone on the next visit until its day. A price change has Got it in
  place of Later; Needs fixing has This is fine. The scheduled check, waiting
  files, split links and category suggestions offer only the dated choices. On a phone Later is a bottom sheet (`SheetDialog`), on a wide
  screen a small menu under the button (Radix popover).
- Seen: opening Ask with reminders on show marks every active one seen (the
  "N more" line says the rest exist), so the dot comes back only for a new
  reminder or one returning from Later. Later clears the reminder's seen
  mark, so its day brings the dot back.
- A month's leftovers (2026-12-18, "the month closes itself"): only what is
  left of the month by the done rule the Month page's wrap-up reads
  (`src/domain/month-done.ts`; DOMAIN.md "Done Month"): expenses in Other,
  unconfirmed foreign currency estimates and Splits to settle, one row each
  with its action; nothing that passed, no progress dots, never the note. A
  Splits balance that a Splits reminder on the list says is left out (one
  card per subject; `coveredBy`), with "…and Splits has its own card" in
  place of "Everything else checks out"; it comes back as a row on a device
  that put that reminder away. A month whose only leftover is such a
  balance shows no card. A
  card shown with something left is remembered as open; once the month is
  done the next visit shows one mint line, "September is all in", once, and
  then nothing. A done month this device never showed open shows nothing.

## Data Flow

- `GET /api/reminders[?view=<person id|household>]` (`src/index.ts`,
  `src/domain/pages/reminders.ts` `buildRemindersDto`): read-only, GET only
  (405 otherwise), behind the same access gate as every `/api` route, `Server-
  Timing` as every page API, at most 20 reminders, no AI, no writes, not part of
  any page payload.
- Loader: people, accounts and statement checkpoints (two small reads), card
  payments (transfers into cards since the card bill window), the repeating
  charge engine's listed series (the same rules as Subscriptions and bills
  over a short read of 26 months of expenses grouped in SQL,
  `REPEATING_REMINDER_SQL`, plus one read of the choices and marks, with
  each account's latest entry date on the accounts read; any category,
  owner decision 2026-12-02: never a category's name), Splits (the
  Splits page's own loaders and `buildSplitsPage`), and per month a month's
  leftovers can show for (every statement account has its statement), that
  month's entries and its unconfirmed estimates (`MONTH_ESTIMATES_SQL`, the
  wrap-up's own read), the months read together. The To do reads
  (`src/domain/pages/reminders-todo.ts`) start in the same wave: one
  `db.batch()` with the check-up's unlinked-transfer read and its "This is
  fine" list, the category suggestions and rules, the split records waiting
  for a match and the imported rows near them (`splitMatchRowsForWaitingSql`:
  their days merged into runs in SQL, one date range each), and the bank
  entries the scheduled check reads (accounts with a statement in the last
  40 days, the routine window); and the waiting files counted on their own
  (an additive table: missing means none). 18 round trips in one wave on the
  10k household (`docs/audits/reminders.md`).
- Rules: `src/domain/reminders/` is pure. `account-reminders.ts` (card bill,
  statement), `splits-reminders.ts`, `price-change-reminders.ts`,
  `month-close-reminder.ts` (over `month-done.ts`), `build-reminders.ts`
  (order, one card per subject, the cap) over `facts.ts`, with every number in
  `thresholds.ts`. Reuses `card-bill-projection.ts`, `payeeKey` from
  `account-routines.ts` and the Splits projection; nothing is re-derived.
- Words: `src/client/copy/reminders-copy.js`, fixed templates over the facts,
  linted for jargon (`tests/reminders-copy-lint.test.mjs`).
- Order: payments that need a few words, overdue bills, bills due soonest,
  the scheduled check, Needs fixing, waiting files, split links, category
  suggestions, months' leftovers (oldest month first), statements (oldest
  first), Splits (longest waiting first), price changes; ties, more money
  first, then key.
- Views: a person view reads that person's accounts plus joint ones and
  Splits from that person's side ("with Ethan"); the household view reads
  every account and Splits "between Ethan and Serene". Needs fixing keeps
  the problems on the view's accounts (or on no one's); split links are the
  Splits page's for the view; waiting files and category suggestions are the
  household's and show in every view.

## Ownership Notes

- Rules and thresholds belong to `src/domain/reminders/`; what the page shows
  of them belongs to `reminders-model.js` (pure) and `reminders-block.jsx`;
  what the device remembers belongs to `reminders-device-state.js` (the one
  first-screen file with the Ask tab's dot, `reminders-cue.js`).
- The Ledger check-up owns "what looks wrong"; To do shows only its cheap
  Needs fixing check (the same detector, dismissals and clear pair rule),
  never a second judgement. The Summary check-in owns its headline; a card
  bill or scheduled check card covers that signal (`coveredSignalKeys`).
- To do writes only through existing commands, and only on the person's tap:
  the clear pairs link and the check-up dismissal. No new command, table or
  audit event.

## Visible User Contract

- Cards: an icon bubble, a title, one plain sentence, the amount when there is
  one (plain ink; a late bill and "you owe" are rose, "owed to you" mint;
  text only), the main action and Later. At most 2 cards on a phone, 3 in the
  docked panel, then one 44 px text button, "N more", that opens the rest in
  place. The eyebrow reads "To do" with the number of cards.
- Hidden money: `••••`, no tone, "Agreed on 6 Sep to even out your shared
  costs" (never who pays whom), "Spotify's price changed".
- When there is nothing to do (nothing raised, or every card put away) the
  phone page and the docked panel show one mint line, "Nothing needs you",
  and the dot stays off; the popup shows nothing. It lands with the answer,
  so the thread below moves down once by that line. Nothing shows in add mode
  or when the read fails. When the answer says a To do read failed on the
  server (`todoIncomplete`), the cards it has show but an empty list says
  nothing rather than "Nothing needs you". A "This is fine" hides its card on
  this screen only until the next read; after that the server's answer
  decides (a "Show again" on Check my books brings it back).
- Later and Got it are for this device only, and say so.
- A payment waiting for its amount or shop (DOMAIN.md "Waiting Tap") is not a
  card (2026-12-18): after the cards, one muted line with no action, "Waiting
  on the bank: 1 card payment will fill in when its statement comes in." (or
  "N card payments ... their statements"). It is never counted, never lights
  the dot, needs no masking (no amount) and alone does not make the list
  non-empty. Entries' card for it is unchanged.
- The To do cards: "2 transfers are missing their other side" with **Link
  both** and **This is fine**; "3 bank files you sent are waiting", "Sent
  from your phone yesterday", **Open them**; "2 bank rows may already be on
  Splits", "Check them before they're added twice", **Review**; "1 category
  suggestion to look at", "From entries you've changed", **Review**; "DBS
  Account won't cover October's Ifast Financial payments", "Going by the 30
  Sep statement, it is $30.00 short for the payments due by 20 Oct." (hidden:
  "it can't cover the payments due by 20 Oct", `••••`), **Open**.

## Persisted / Query Contract

- Server: none written. One read-only route (above); payload budget key
  `reminders` in `tests/e2e/api-payload-budget.json`.
- Browser: `localStorage` `monies.reminders.v1` (shape in
  `reminders-device-state.js`); the query cache key `["reminders", viewId]`.
- No change to `schema.sql`.

## Audit Status

Built and shipped 2026-10-28; To do built 2026-12-18 (branch
`sweep/todo-inbox`). Rule tests (`tests/reminders-rules.test.mjs`),
API and Worker tests (`tests/reminders-api.test.mjs`), read budget
(`tests/reminders-budget.test.mjs`), client model and device memory
(`tests/reminders-client-model.test.mjs`), copy lint
(`tests/reminders-copy-lint.test.mjs`) and the browser spec
(`tests/e2e/reminders-in-ask.spec.js`, phone and 1440 docked) pass.

## Known Exceptions / Watch Areas

- The dot needs no request of its own, so it lights only once Ask has read
  the reminders in this visit (the cache), for a reminder back from Later or
  a new one a refresh found; a reminder that arose while the app was closed is
  seen when Ask is opened. The reasons and the measured alternative are in
  `docs/audits/reminders.md` ("The dot").
- A payment from a bank not imported yet is invisible to the card bill rule
  ("Paid from another account").
- The payments a card bill sees are transfers into the card; a bill paid by
  an entry not marked as a transfer still shows until the due date passes.

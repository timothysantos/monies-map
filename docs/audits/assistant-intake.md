# Purchases from another app: privacy, cost and write boundaries

Owner decision 2026-11-28 (a rule change): a purchase the person sends
through this intake is saved straight away, marked as from a receipt and not
yet checked, with Undo, on the same footing as an Apple Pay tap. It is not
Ask and not the app's AI writing. Terms: DOMAIN.md "Assistant Intake",
"Assistant Key", "Source Link". Code: `src/server/assistant-intake-route.ts`,
`src/domain/assistant-intake.ts` (the request, pure),
`src/domain/app-repository-assistant-intake.ts` (keys, records, the
commands), limits in `src/domain/assistant-intake-config.ts`. The pack an
assistant reads: `assistant-intake/README.md`, `send.mjs`, `SETUP.md`.

## The route and where it lives

- `POST /api/intake/purchases` (1 to 20 purchases), `POST
  /api/intake/purchases/preview` (the same, saving nothing),
  `POST /api/intake/purchases/undo` (`clientIds` or `batchId`),
  `POST /api/intake/purchases/status` (1 to 20 `clientIds`).
- On the Shortcut Worker (`monies-map-shortcuts`, `SHORTCUT_API_ONLY`) beside
  the Apple Pay paths, and POST-exempt from Access on the main Worker too.
  Why: the main Worker sits behind Cloudflare Access, which an assistant in
  a shell cannot pass and should not hold a session for; the Shortcut Worker
  is the existing public surface that answers only its listed paths, each
  with its own key, against the same D1. Settings' key routes
  (`/api/settings/assistant-keys…`) stay behind Access and the cross-site
  guard: a key is only ever made in the app.

## Keys and replay

- One key per person and device (at most 5 a person), named, made in
  Settings, shown once, kept only as its SHA-256 (`assistant_keys.key_hash`)
  with its last 4 characters to tell keys apart; looked up by hash, so the
  key is never compared, stored or logged. Stop takes effect at once.
- A key is that person's, in that household: a key row of another household
  or of an inactive person is refused (401) before anything is read. Every
  read and write is scoped to the household; Undo and status read only that
  person's own purchases.
- Every request carries `X-Monies-Nonce` (16 to 100 characters, one use) and
  `X-Monies-Timestamp` (within 5 minutes), stored in the Shortcut's own
  `shortcut_request_nonces` table under the key's scope: a copied request
  cannot be replayed (409). 10 requests a key a minute (429), 150 purchases a
  key a day (429), 256 KiB a body through `readBodyBytes` (413), JSON only
  (415), and a photo or file anywhere is refused (415).
- `clientId` makes a purchase idempotent: the same id and content returns the
  first answer and writes nothing.
- Senders (contract 4, audit 2026-11-29): the household's own app through
  the binding (either person, key id `binding:<person>`) is one sender, a
  person's keys another (`sameSender`). A `clientId` another sender already
  used for that person is refused (it was a resend over the other app's
  purchase before); Undo reaches only the caller's own purchases; a trip
  pairing is seen, changed and taken back only by the sender that made it
  (`list` shows another app's as `linkedByAnotherApp` without its id); a
  purchase naming another sender's `senderTripId` goes on no trip. Status
  stays readable across one person's senders (read only). `bookings` and
  `addEntries` (the whole household's entries) are for the binding only.
  `start` is capped at 10 a day per sender (each makes a Splits group the
  app never deletes; counted from the `assistant_intake_trip_linked` audit
  lines, which now carry the key id).

## Privacy

- No photo, image or file is accepted or stored; this path takes the text an
  assistant read. A card number anywhere (14 to 19 digits that pass the card
  checksum) refuses the purchase before it is read further, and `paidWith`
  may carry at most 4 digits; a refused purchase is never stored, so the
  number is in no row and no log line (tested). A 13-digit product barcode
  is allowed in an item's note. Detection reads full-width digits and any
  run of spaces, tabs, no-break spaces or dashes between groups, and any run
  of whole groups (so "order 1 4111…" and a card followed by its expiry are
  caught; two barcodes are not); trip names (createTrip, start, rename) are
  checked the same way, and every string of a trip operation.
- Stored per purchase: the record (`assistant_intake_purchases`: the client
  id, a hash of the content, the day, the shop, what was done, the answer
  given, what Undo reverses and what the intake wrote), the entry or Splits
  expense it made or changed (the shop, amounts, the items in the note,
  bounded as Receipt Items are), and its source link if one was kept.
- Logs: only the error's name on an unexpected failure; never a key, body,
  shop or amount.
- Source links: a pointer only. Kept only when the link's origin is on the
  household's list in Settings ("Apps that may link back"; empty by
  default, so nothing is kept until the person adds an address). https
  only; refused when it carries a user name or password, a query key that
  names a secret (`key`, `token`, `secret`, `sig`, `auth`, `password`,
  `session`, `code`, `access` …), a query value over 40 characters or an
  anchor that is not a short plain name; at most 300 characters, a label of
  at most 40. Monies Map never follows, fetches or previews it and sends it
  nothing: the page shows it as a plain link opened in a new tab with
  `rel="noopener noreferrer"`. The household's list lives in its own
  settings; another household's list never applies (one household per
  database, and another household's key is refused first).

## Cost

- No AI call and no allowance: the assistant read the receipt; everything
  here is deterministic SQL and string rules (Receipt Match, Receipt Items,
  the Foreign Currency Estimate, the Shortcut's card rules).
- Per request: the key, the nonce and rate checks, the records for its ids
  and the day's count, then one read of the household's facts (people,
  categories, accounts, connections, trips, groups, payment ways, the
  allowed addresses; sent together). Per purchase: Receipt Match's three or
  four bounded reads, the existing command's own reads, one write batch and
  the month refresh after it. A full batch of 20 new entries stays well
  inside the Worker's per-request limit; it is not a page read, so no page
  budget changes. No page read depends on the new tables except the
  `source_links` subquery (by primary key, created on cold start, empty
  unless links were kept).

## Writes

- Deterministic server validation first: the day (at most 1 day ahead, 400
  back), the amount (positive, within the receipt reader's caps), the
  currency (the reader's list), the people (household first names), the
  items (they must add up within the Receipt Items rounding rule, else only
  the total is kept and the split by item dropped, with a note), the shares
  (one stated share is enough; two must make the whole).
- Then match first, Receipt Match's rule: one sure match (the same figure,
  the kept Wallet amount, or the charged amount the assistant saw) is
  updated: its note gets the receipt's lines, its category only when it sat
  in a catch-all, its trip when it was on none, its split when it was not on
  Splits (the Split Payer rule), its source link. Bank facts (amount, date,
  description, wallet) are never written, so a statement-certified entry
  keeps them. A waiting Apple Pay tap at that shop, or the one bare tap on
  the same card that day (within an hour of the receipt's time when given),
  is finished in the new entry's batch. Two candidates, a match only at the
  day's rate, a bare tap on another or unknown card, a tap on another
  person's phone when the receipt names the payer, or a purchase marked
  unsure in its day, shop, total, currency, charged amount, payer or split:
  nothing is saved; it is kept as "needs a look" with its candidates and
  shows on the trip's Needs a look.
- Who paid follows the Split Payer rule: a card with one owner (by its last
  4 digits or its name, surely) is its owner's money, so its owner paid even
  when the purchase named the other person (flag `payer_from_card`; before
  2026-11-29 the entry landed on the other person's card with the named
  person as payer, and Splits and the trip totals disagreed).
- No match: paid by the key's person, a new entry through
  `createEntryRecord` (a Foreign Currency Estimate in another currency, or
  the charged amount the assistant saw) with `external_reference`
  `receipt:<record id>`, which the Entries marker reads; paid by the other
  person and shared, a Splits expense they paid (`createSplitExpenseRecord`,
  card awaiting statement, or cash); paid by them for themselves, nothing.
- Each purchase is one `db.batch()`: the entry (or update, or Splits
  expense), its split, trip, waiting tap, source link, the record and one
  `assistant_intake_purchase` audit event (`entity_type` `assistant_intake`,
  with the batch id). Two command hooks were added for this, each proved by
  `tests/atomic-writes-assistant-intake.test.mjs`: `createSplitExpenseRecord`'s
  `withExpense` and `deleteEntryRecord`'s `withDelete`. `updateEntryRecord`
  now also turns `receipt:` into `receipt-checked:` in its own UPDATE when
  the person saves the entry (the marker goes).
- Never from this path: deleting anything but its own Undo, imports,
  reconciliation, settle-ups, balances or reimbursements (Splits is their one
  owner), people, accounts, categories, trips (it only puts entries on an
  existing one).

## In Monies Map

- A purchase that needs a look and is on no trip (or on a trip since
  deleted) is listed in Check my books, "Purchases from another app that
  need a look" (`sent_purchase_look`, Worth checking), with the trip page's
  own line and action (`src/domain/intake-look.ts`, shared by both). Before
  2026-11-29 it was shown nowhere in the app.

- The entry is marked "From {label} · not checked" until the person saves
  it (Save is open with nothing changed: saving it as it is is the check;
  before 2026-11-29 Save stayed disabled until something was changed, so the
  mark could not be cleared without an edit) or its statement certifies it.
- Ask's hands-off habits never touch an entry another app sent: its
  category and split are what the sender read (`applyHabitsToNewEntry`;
  before 2026-11-29 a sure split habit could add one to Splits on its own).
- The trip page names such an entry by its shop, not by its note's first
  line (the note holds what was sent: a wallet not certain, an exchange
  estimate, the item lines).

## Refusals and retry (contract 5)

Every refusal carries `retry`: `later` (a per-minute limit, 60 s; the daily
caps, until the oldest counted item leaves the 24 hours; no exchange rate,
600 s; Monies Map or D1 failing, 503 and 30 s, `unavailableAnswer`) or
`never` with the `field` to change (everything else). Classified in one
place (`classifyRefusal`, src/server/assistant-intake-answer.ts: 429 and 5xx
later, the rest never, the field from the code); per purchase in
`refused`/`refusedForNow`. An exception inside the route or the binding is
caught and answered 503 later, never a bare 500 (the all-or-nothing tests
now expect 503). The full list is in assistant-intake/README.md "Refusals
and retry"; each class is proved in tests/assistant-intake-contract-5.test.mjs.

## Today where it was made

A purchase may be dated today where it was made: with `timeZone` or
`utcOffset`, its day must not be after that zone's date two hours from now
(`latestPurchaseDay`); with neither, Singapore's today and tomorrow. Never
the Worker's UTC date. Before 2026-11-29 the check was Singapore's date plus
one day for every purchase: a zone ahead of Singapore was never refused, but
a day after today in a zone behind it (Honolulu) was accepted.

## One coherent answer

Each purchase's `message` is one plain sentence of what happened; who paid
and how Monies Map knows is `payer` `{ person, from }`. A purchase that
saved nothing (needs a look, nothing to record, refused) carries no flag
about a category, a card, items or a trip (`coherentFlags`). The card-owner
rule is said in the sentence ("Joyce paid Lily Florist with Citi Rewards,
Joyce's card, and it was all Joyce's own …") and as a neutral fact
(`payer_from_card`), never as a correction of what the sender said.

## Sending again

The same id with changed content (the source corrected it) changes only a
field still exactly as the intake last wrote it (`written_json`): the note,
the category (only one the intake set), the split (payer, group and the
first person's share; never one settled up, edited, moved or removed), the
trip, the link. Anything changed in Monies Map since is kept and named in the
reply ("kept: changed in Monies Map", "kept: removed in Monies Map",
"kept: already settled up on Splits"); the amount, date and shop never change
("kept: amount, date and shop are never changed by a resend"). An entry
deleted in Monies Map is not brought back ("removed in Monies Map"); an
undone purchase is not either. A Splits expense on its own is not changed by
a resend. One batch with the record's new answer and an
`assistant_intake_resent` audit event.

## Preview

`POST /api/intake/purchases/preview` (a sibling address, so the choice is
made before anything is read and a send can never be a preview by a
misspelt flag; `"preview": true` sent to the saving address is refused)
runs the very same code as a send against a database that reads for real
and writes nothing (`src/server/dry-run-database.ts`: a statement that is
not a SELECT, PRAGMA, EXPLAIN or a WITH naming no write answers as an empty
success without running; a batch runs its reads only). So the validation,
matching, shares and the home-currency amount are the send's own. It does
not touch the key's last use or the day's count; it has its own limit (6 a
minute, the one row it writes is that limit's nonce). Proof:
`tests/assistant-intake-preview.test.mjs` dumps every table before and after
(the same rows `scripts/persisted-state-snapshot.mjs` compares) for a mixed
request, a batch of 20, a batch with a refusal and a createTrip, and checks
that a send then answers the same and lands on the balances the preview
said. A preview cannot see what an earlier purchase in the same preview
would have made (two copies both say "saved").

## Balances for verification

Every send and preview answers with `balances`: per Splits group and per
trip the purchases touched, who owes whom (open records only, the Splits
page's rule, `loadOpenSplitOwed`, one grouped statement) and each person's
paid and own share in the home currency (`loadIntakeTripTotals`, one
statement grouped by trip and person, bounded by the trips named). A
preview gives now and after (now plus these purchases); a send gives them
as they are after it. Settling up stays in Monies Map: the intake never
takes a balance or a settle-up.

## Trip and group

- A purchase that names a trip Monies Map does not have is saved on no trip
  with the flag `Trip not found: <name>`; no trip is ever made by itself.
- `createTrip` (once per request): made only when no trip has the name
  (case-insensitive, trimmed) and no open trip covers any of those days;
  otherwise reused (same name) or refused (overlap). Made through the trip
  command (`saveTripEvent`), with `ownSplitsGroup` making a Splits group of
  the same name in the same batch that the trip follows
  (`buildSplitGroupInsertStatement`, also behind `createSplitGroupRecord`),
  and the request's `assistant_intake_trip_created` audit line in that batch
  too (proved by `failingStatement` on each insert). Names that look like an
  address, an email, a key or a long number are refused; at most 60
  characters and 120 days.
- All-or-nothing with the purchases is kept by taking the trip away again
  (one guarded batch) when nothing ended up on it: every purchase refused.
  A trip whose purchases need a look stays, so their lines show on its
  Needs a look (before 2026-11-29 it was taken away and the lines were
  nowhere). A batch's Undo takes the trip away once it is empty. The
  app has no Splits group delete: a group that never held anything goes with
  the trip; one that held an undone split stays, empty of open records, with
  the split in its Splits history.

## Contract and amounts

Every reply carries `contract` (version, addresses, the fields each takes,
the fields a purchase takes, how amounts are written). A field the server
does not know is refused (400 `unknown_field` at the top level; the
purchase refused inside one), never ignored, so a newer sender cannot write
by accident against an older server. Amounts in requests and replies are
decimal numbers as printed with their currency (JPY 1280); the app stores
hundredths for every currency, yen too, and converts only at the edge
(`decimalAmount`). Three decimals are refused (no supported currency), and a
fraction of yen, won, dong or rupiah too (a thousands mark misread).

## Words

A **receipt** is the paper or its photo; it never reaches this route. A
**purchase** is the facts read from it, which is what is sent. The
**sender** is the app or assistant that sends them. Visible names: Settings
"Purchases from another app", "Apps that may link back"; the entry marker
"From {the sender's link label} · not checked", else "From another app ·
not checked". The retired names are in `src/domain/retired-names.ts`.

## Trips a sender links by its own id

`POST /api/intake/trips` (`src/server/assistant-intake-trips.ts`). The
pairing (`intake_trip_links`: household, sender's id, trip, the group made
for it, the name, days and group name last written) is additive and every
reader tolerates it missing; the three "last written" columns of contract 4
are added on the first trip operation to a table made before
(`ensureIntakeTripLinkDateColumns`; the purchase path never reads them).
`dates` moves the days through `saveTripEvent` with the pairing's new days
in its batch, only while the trip still has the days last written (else
kept, "changed in Monies Map"; a pairing from before has none written and
the sender's days apply); entries on it stay. `start` with `allowSecond`
makes a second trip of a name or days already there ("Spring trip (Mar
2031)", `distinctTripEventName`) and never moves anything; its own group is
never a twin of an existing group's name. Every reply's `trip` names its
page (`/trips/<id>`) and its group's (`/splits?split_group=<id>`), as path
and full address on `SHORTCUT_APP_ORIGIN`. `start` makes the trip and its group through `saveTripEvent`
(`newSplitGroup`) with the pairing and its audit line in the same batch, or
pairs an existing trip the person picked; the same id again is a no-op; a
trip of that name or one covering those days is offered, never doubled
unless the sender says `allowSecond`.
`rename` goes through `saveTripEvent` with the pairing's new name and the
group's rename (only while the group still has the old name; guarded in
SQL) in its batch; a name changed in Monies Map is kept. `putAway` and
`bringBack` are the trip command's own. `delete` `unlink` removes the
pairing only; `takeBack` runs the intake's Undo for each purchase this sender sent on the
trip (each one all-or-nothing on its own; one in a settled-up Splits record
stays, is named, and keeps the trip, rather than failing the request
half-way as before 2026-11-29; a matched entry its statement certified goes
through the ordinary Undo, which never deletes it, so the split that was
sent comes off and a trip tag the person set stays), keeps a statement-certified entry (taking off only the note while it is
still as written, the link and the trip tag), deletes the trip with the trip
command's own Undo only when nothing else is on it, and leaves the Splits
group (the app has no group delete); `preview: true` runs it on the
dry-run database. `status`, `list`, `bookings` and `addEntries` read or use
the existing trip and Splits commands. Proved in
`tests/assistant-intake-trips.test.mjs` (including `failingStatement` on
the pairing insert, the group insert and the group rename).

## A trusted caller without a key

Another Worker on the **same Cloudflare account** calls the named entrypoint
`IntakeEntrypoint` (`src/intake-entrypoint.ts`, exported from the deployed
module `src/worker.ts`) through a service binding. Trust model, plainly:

- A named entrypoint has no public address; it is reachable only through a
  binding in a Worker on this account. Whoever can add that binding can
  deploy Workers on the account, and could equally read the database, so
  the binding adds no new trust: protect the Cloudflare account (its members,
  API tokens and 2FA) as the real boundary.
- The caller passes the person's email, which it must itself have verified
  from a Cloudflare Access token. Monies Map maps it to a household person
  through `login_identities` (provider `cloudflare_access`, set when the
  person signs in to Monies Map) and refuses an unknown email (403). Monies
  Map cannot check that the caller verified it; that is the caller's duty
  and part of the account trust above.
- After the identity, the call goes through the HTTP route's own code
  (`handleAuthenticatedIntake`): the same validation, per-minute limit
  (counted under `binding:<person>`), daily cap, idempotency, audit and
  replies. Records carry `key_id` `binding:<person>`.
- Proof in the real runtime: `node tests/runtime/intake-binding.runtime.mjs`
  runs the fixture caller (`tests/fixtures/intake-caller`) and the test
  Worker together under `wrangler dev`, the caller reaching Monies Map only
  through its binding (send, replay, unknown email, unknown field, the
  contract, and no address for the entrypoint). The same logic is unit tested
  in Node (`callIntake`, `src/server/intake-binding.ts`).
- Error 1042: Cloudflare's Workers error table says 1042 is a Worker
  fetching another Worker on the same zone, allowed only with the
  `global_fetch_strictly_public` compatibility flag (also returned for a
  `workers.dev` address no Worker serves). Two Workers on one account's
  `workers.dev` subdomain share that zone, so a plain fetch between them
  fails with 1042 without the flag. This was read from the documentation,
  not reproduced live (it would need a second Worker deployed on the owner's
  account); the binding avoids it entirely.
- The keyed HTTP route stays for an assistant on a computer.

## How to undo

- `node assistant-intake/send.mjs --undo <clientId> …` or
  `--undo-batch <batchId>`, or delete the entry in Entries.
- Undo reverses exactly what that purchase did, in one batch with an
  `assistant_intake_undone` event: a new entry is deleted with the split
  saved with it and a finished tap goes back to waiting (one a statement has
  certified since is refused: roll back that statement); a matched entry gets
  back its note and category while they are still what the intake wrote,
  leaves the trip it was put on and loses the split it was given; a Splits
  expense goes to Splits activity history; its source links go back to what
  they were; a "needs a look" leaves the trip's list.

## Status for a sender

`POST /api/intake/purchases/status` returns, for that person's own ids
only: saved / updated / added to Splits / needs a look / nothing to record /
removed / undone / not found, whether the card's statement confirmed it, the
amount Monies Map holds now in its own currency, each person's share to the
cent and the entry's link. Nothing else of the household. A sender shows
this rather than keeping its own copy as the truth.

## When an entry the intake points at is removed or replaced

A purchase's record holds the id of the entry it made or changed. Every
command that can remove that entry (audit 2026-11-29, M31):

| Command | Survivor | What happens to the record |
|---|---|---|
| Wrong-card clean-up in an import commit (Apple Pay copy replaced by the bank's row, in the ledger or in the same file) | the twin | follows it |
| Statement compare removing a second copy | the copy the statement matched | follows it |
| Estimate paired with its bank row (import commit) | the same entry, updated in place | nothing to do: the id is kept |
| A statement certifying an entry | the same entry | nothing to do |
| Delete from Entries; rolling an import back; deleting or resetting a month; an export that no longer lists a row; a statement replacing an earlier export's rows it does not list | none | "removed" (read from the entry's absence) |

Following (`app-repository-assistant-intake-follow.ts`), in the clean-up's own
`db.batch()` after its removal and trip carry, each statement guarded by "the
removed entry is gone and the survivor is there": the record's `entry_id`
(and `undo_json.entryId`), its source link (`source_links.entity_id`), the
"not checked" marker (`receipt:<record id>` on the survivor, only when the
survivor has no reference of its own and the removed entry carried it), its
trip (the existing carry puts the survivor on the trip; the record's trip
follows the survivor's) and an audit event. The receipt's note and category
were written on the removed entry, so the record stops claiming them. The
record keeps what it was in `undo_json.followed` so rolling the import back
or undoing the statement correction (which bring the removed entry back)
puts the record, link, marker and trip back, in that command's batch.

- Status reads the survivor (confirmed once a statement certified it); a
  resend updates it (link, trip, split as the intake wrote them; bank facts
  and a note the bank's row already has are never written); take back and
  Undo treat it as the bank's: it stays, only the trip tag and link the
  sender wrote come off, and Undo never deletes a survivor.
- No split is moved or doubled: both clean-ups refuse an entry that is on
  Splits, so a sent purchase that put its entry there is never removed
  by them (tested).
- The intake's tables are made on first use: the one read of the records
  (by the removed entries' ids) is tried and a missing table gives no
  statements; a clean-up that removes entries nobody sent a purchase for
  adds that one read and no write.
- Left: undoing a clean-up restores the record as it was at the move, so a
  resend made between the clean-up and its undo is not kept; a survivor that
  is itself removed later makes the record read "removed".

## Unverified

- A real outside assistant reading real receipts end to end (the tests send
  invented JSON as `send.mjs` would).
- The production Shortcut Worker answering the new paths (the route tests
  run the Worker with `SHORTCUT_API_ONLY`).
- (Done) The trip page renders `receipt_unsure` lines and the trip's link:
  the server now also sends `why`, `count`, `entryIds` and `tapId` (a short
  note kept in the record's `written_json.look`; no receipt text, only
  entry ids the household already has), and the page shows one plain line
  and one action per reason. A line kept before this reads as "no payment
  matches it surely". Docs: docs/flows/entries-flow.md "Trip page".

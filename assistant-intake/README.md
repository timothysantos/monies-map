# Sending purchases to Monies Map (for another app or an assistant)

Three words, used the same way everywhere here:

- **Receipt**: the paper or its photo. It stays with you, the sender.
  Monies Map never receives one.
- **Purchase**: the facts read from a receipt (shop, day, total, items, who
  paid, whose is whose). This is what you send.
- **Sender**: you, the app or assistant that sends purchases.

You have read one or more receipts for a person who uses Monies Map, a
household money app. Your job is to send the purchases, as printed, with
`send.mjs` in this folder (or the same requests from your own code). Monies Map does the
rest: it checks every purchase, looks for it among the entries it already
has (an Apple Pay payment, a bank row), works out amounts in the household's
currency, the category, the card, the trip and each person's share, and
saves it at once marked **From <your app> · not checked**. The person can
undo any of it.

Never compute what Monies Map can work out. Send what is printed or what
the person said, in their words.

## Amounts

Every amount, in what you send and in every reply, is a **decimal number as
printed on the receipt, with its currency beside it**: `"¥1,280"` or `1280`
with `JPY`, `"18.45"` or `18.45` with `SGD`. Never minor units (no cents
counts, no ×100). Yen, won, dong and rupiah have no cents: send `1280`, and
replies give `1280`. At most two decimals; no supported currency prints
three (such a total is refused).

## What to read off a receipt (the purchase)

- **day**: the date printed, `YYYY-MM-DD`. It may be today where the
  purchase was made: with `timeZone` or `utcOffset` stated, a day after
  today there (two hours of leeway) is refused; with neither, Singapore's
  today and tomorrow are allowed.
- **time** (optional): the time printed, `HH:MM`, 24-hour, with **timeZone**
  (`"Asia/Tokyo"`) or **utcOffset** (`"+09:00"`) for where the shop is. A
  time with neither is dropped.
- **shop**: the shop's name as printed (at most 120 characters).
- **total** and **currency**: the amount paid as printed (`"¥1,280"`,
  `"18.45"`) and its three-letter code (`JPY`, `SGD`, `EUR` …).
- **charged** (optional): `{ "amount", "currency" }` only when you can see
  what the card was actually charged in another currency (a card slip, the
  bank's notification). Never estimate it.
- **paidWith**: the card or wallet name as the person or receipt says it
  (`"UOB One"`, `"Amaze"`), `"cash"`, or `"unknown"`. At most the last 4
  digits of a card (`"Visa ending 1234"`); those are optional.
- **paidBy** (optional): the first name of who paid, or `"unknown"` (the
  key's own person).
- **items** (optional): each line as printed: `name`, `amount` (a discount
  is negative), `quantity` if printed, and an optional `note` (a product
  code, or a product name or address you looked up; at most 200
  characters). Include tax, service, discount and rounding lines as their
  own items; tax already inside the prices (内消費税, "GST incl.") too. If
  the items do not add up to the total, Monies Map keeps only the total.
- **whose** on an item (optional): a person's first name or `"shared"`.
- **split** (optional): an overall split as said, at most two shares:
  `[{ "person": "Joyce", "share": "40%" }]` (or `"half"`, `"all"`, or an
  amount as printed). One share is enough; the other person has the rest.
  An overall split wins over the items' owners.
- **category** (optional): a plain word (`"groceries"`). Unknown words land
  in Other.
- **trip** (optional): the trip's name as the person calls it. Without it,
  a purchase dated within one open trip goes on that trip. When two open
  trips cover its day, Monies Map never guesses: it is saved on neither and
  the reply says so (flag `trip_unclear`); name the trip (`senderTripId`)
  to place it.
- **note** (optional): anything the person asked you to add (at most 500).
- **source** and **tripSource** (optional): a link back to where you or the
  person keep this receipt, and its trip: `{ "label": "Receipt box",
  "url": "https://receipts.example/p/abc123#items" }`. See "Links" below.
- **unsure** (optional): the fields you could not read surely, for example
  `["total"]`. A purchase unsure in its day, shop, total, currency, charged
  amount, payer or split is **not saved**: it waits for the person as "needs
  a look". Unsure in card, category or items: it is saved and the reply says
  so.
- **clientId**: your own stable id for this purchase, the same every time you
  send it (letters, digits, `.`, `-`, `:`; at most 80). A good one:
  the receipt's date, shop and receipt number, `2031-03-05-hoshi-mart-0042`.
  An id another app already used for this person is refused (`field`
  `clientId`): ids are never shared between apps, so a send can never
  change, or undo, another app's purchase.

## Never send

- A card number. More than the last 4 digits of a card anywhere refuses the
  purchase, however it is spaced (spaces, tabs, dashes, full-width digits).
  The last 4 are optional. A trip name that holds one is refused too.
- Photos or files. This takes text only; send what you read.
- Account numbers, phone numbers, ID numbers, passwords or keys.
- A balance, a "who owes whom", a reimbursement or a settle-up. Splits in
  Monies Map is the one place those live: settling up is done in Monies
  Map. Once purchases are sent, show the person Monies Map's own reply (and
  `--status`), not a balance of your own.

## Ask the person only when you must

Ask only when the split is truly unknown (a shared bill with no sign of who
had what) or when the payer cannot be told. Otherwise send it: unclear
fields go in `unsure`, and Monies Map says what it assumed.

## Two worked examples (invented)

A convenience store receipt in yen, card unknown, prices including tax:

```json
{
  "purchases": [{
    "clientId": "2031-03-05-hoshi-mart-0042",
    "day": "2031-03-05", "time": "14:32", "timeZone": "Asia/Tokyo",
    "shop": "Hoshi Mart Gyoen-mae",
    "total": "¥1,280", "currency": "JPY",
    "paidWith": "unknown",
    "category": "groceries",
    "trip": "Spring trip",
    "items": [
      { "name": "Onigiri salmon", "quantity": 2, "amount": "300", "note": "JAN 4901234567894" },
      { "name": "Green tea 500ml", "amount": "160" },
      { "name": "Egg sandwich", "amount": "420" },
      { "name": "Custard pudding", "amount": "400" },
      { "name": "内消費税 8%", "amount": "94" }
    ],
    "unsure": ["paidWith"]
  }]
}
```

A shared dinner where each person had their own dish, paid by Tim's card:

```json
{
  "purchases": [{
    "clientId": "2031-03-06-lantern-noodle-118",
    "day": "2031-03-06",
    "shop": "Lantern Noodle House",
    "total": "54.20", "currency": "SGD",
    "paidWith": "UOB One", "paidBy": "Tim",
    "category": "food",
    "items": [
      { "name": "Shoyu ramen", "amount": "18.80", "whose": "Tim" },
      { "name": "Miso ramen", "amount": "16.80", "whose": "Joyce" },
      { "name": "Gyoza", "amount": "9.60", "whose": "shared" },
      { "name": "Service charge 10%", "amount": "4.52" },
      { "name": "GST 9%", "amount": "4.48" }
    ],
    "source": { "label": "Receipt box", "url": "https://receipts.example/p/lantern-118" }
  }]
}
```

Monies Map works out Tim's share as SGD 28.29 and Joyce's as SGD 25.91
(own dishes, half the gyoza, service and GST spread in proportion).

## A trip of its own, and settling up

Splits (who owes whom) lives in Monies Map. For each trip to settle on its
own, the trip should follow **its own Splits group**; then its balance is
"Joyce owes Tim SGD 25.91" for that trip alone, and settling it does not mix
with everyday sharing.

- Name the trip on each purchase with `trip`. A trip that is not in Monies
  Map is **never made by itself**: the purchase is saved on no trip and its
  reply says `Trip not found: <name>`.
- To have Monies Map make the trip, send `createTrip` once with the
  purchases: `{ "name": "Spring trip", "startDay": "2031-03-04", "endDay":
  "2031-03-12", "ownSplitsGroup": true }`. It is made only when no trip has
  that name (any case, spaces trimmed) and no open trip already covers those
  days; with `ownSplitsGroup` it gets its own Splits group of the same name,
  which it follows. A second request with the same name reuses the trip. A
  trip nothing ended up on is taken away again (one whose purchases need a
  look stays, so they show on its Needs a look). The name must be plain words
  (no address, email, key or long number).
- Settling up is done in Monies Map, by the person. Never send a balance or
  a settle-up, and once purchases are sent, show the person Monies Map's own
  figures (the reply's `balances`, or `--status`), not a balance of your own.

## Trips by your own id (recommended)

If you keep trips yourself, name each one by **your own stable id**, not its
name: `POST /api/intake/trips` (or `send.mjs`-style requests from your code;
a Worker on the same account uses [WORKER.md](WORKER.md)) with
`{ "operation": …, "senderTripId": "trip-7f3a", … }`. Monies Map pairs the id
with one trip once, so a rename can never make a second trip.

- `start` `{ name, startDay, endDay?, ownSplitsGroup? (default true),
  allowSecond? }`: makes the trip with its own Splits group and links it;
  starting the same `senderTripId` again changes nothing. If a trip of that
  name, or one covering those days, is already there, the answer (409)
  offers it as `candidate`: ask the person, then `start` with `linkTripId` to
  use it, or, when they chose "make a new one", `start` again with
  `"allowSecond": true`. A second trip of a name already there is named with
  its month and year ("Spring trip (Mar 2031)", then "… 2"), and gets its
  own group; nothing already in Monies Map is moved onto it (a purchase
  naming no trip, on a day both cover, goes on neither, flag
  `trip_unclear`). Its own group is never a twin of a group already there:
  one of the name gets the month-year name too, and the reply says so. At
  most 10 trips a day from one app.
- `list`: open trips (name, days, whether they follow a Splits group, any
  `senderTripId` already linked), at most 100, to offer "already in Monies
  Map, use it?".
- `rename` `{ name }`: renames the trip, and its Splits group when the group
  was made for it and still has the name it was made with. A name the person
  changed in Monies Map is kept and the reply says `kept: changed in Monies
  Map`.
- `dates` `{ startDay?, endDay? }` (one or both): moves the trip's days, the
  same way: days the person changed in Monies Map are kept (`kept: changed
  in Monies Map`). Entries already on the trip stay on it; the reply counts
  those now outside the days (`outside`). Send `"preview": true` first to
  see the answer without a change.
- `putAway`, `bringBack`: nothing is deleted.
- `delete` `{ mode }`: `"unlink"` keeps everything in Monies Map (an ordinary
  trip again); `"takeBack"` undoes every purchase sent under the trip, keeps
  an entry its card statement confirmed (only what was sent with it and its
  trip tag come off), deletes the trip only when nothing else is on it, and
  leaves the Splits group (Monies Map does not delete groups). The reply
  lists `removed` and `kept` with why. Send `"preview": true` first.
- `status`: whether the trip is settled (its group owes nothing and nothing
  needs a look), who owes whom to the cent, and counts of purchases saved and
  needing a look.
- `bookings` `{ search }` and `addEntries` `{ entryIds }`: entries from
  before the trip that look like its bookings, and putting chosen ones on it
  (the person's tap, in your app). They show entries of the whole
  household, so only the household's own app through the binding
  (WORKER.md) may use them; a key gets 403 `binding_only`.

Every trip reply's `trip` carries where it is in Monies Map, to link to:
`path` (`/trips/<id>`, the trip's own page) and `link` (the same as a full
address), and, when it follows a Splits group, `splitsGroupPath` and
`splitsGroupLink`. Purchase replies keep their entry's `link`. These pages
are behind the household's sign-in; a person who is signed out signs in and
lands on the same page.

A trip you linked is yours: another app (or another person's key) does not
see its `senderTripId` in `list` (it shows `linkedByAnotherApp: true`),
cannot rename, re-date or take it back, and its purchases naming your id are
put on no trip. `takeBack` undoes only what you sent.

Purchases then carry `senderTripId` instead of `trip`. An id never started
saves the purchase on no trip with the note `No trip is linked as …`.

## Preview first

`node send.mjs --preview purchases.json` (or `POST
/api/intake/purchases/preview` with the same body) answers exactly what a
send would answer, purchase by purchase, and saves **nothing**: no entries,
no splits, no links, no record, no audit line, nothing counted against the
day's limit (previews have their own small limit, 6 a minute). Its reply
also carries `balances`: per Splits group and per trip these purchases
touch, who owes whom now and after, and what each person paid and their own
share in the home currency. A real send's reply carries the same
`balances` as they are after it. Use the preview to check the figures with
the person before sending.

Purchases in one preview are each checked against what Monies Map has now;
two copies of one purchase in the same preview both say "saved", although a
send would find the second already there.

## Fields this server does not know

A field Monies Map does not know is **refused, never ignored**: at the top
level the whole request is refused (400, `"code": "unknown_field"`, naming
the field), in a purchase that purchase is refused. Every reply carries
`contract`: its `version`, the addresses (`operations`), the fields each
address takes, the fields a purchase takes, and how amounts are written.
Check `contract.version` before relying on a newer field. `"preview": true`
sent to the saving address is refused (use the preview address).

## Sending

```sh
node send.mjs --preview purchases.json  # what it would do; nothing saved
node send.mjs purchases.json          # at most 20 at a time
node send.mjs --status ID [ID …]      # what Monies Map holds now
node send.mjs --undo ID [ID …]        # undo purchases
node send.mjs --undo-batch BATCH_ID   # undo one whole send
```

The key is in a file outside any repository (see SETUP.md); never ask the
person to paste it to you, never print it, never put it in a command.

## What comes back, per purchase

- **SAVED**: a new entry, marked "From <your app> · not checked" until the
  person opens and saves it or the card's statement confirms it. In another
  currency it is an estimate at the day's rate (or the charged amount you
  sent) until the statement.
- **UPDATED**: it was already there (an Apple Pay payment or bank row): the
  items went into its note, and its category (if it sat in Other), trip,
  split and link were added. Its amount, date and card never change.
- **ALREADY THERE**: nothing to change.
- **FINISHED A WAITING PAYMENT**: an Apple Pay payment that came in without
  its details is now complete.
- **ADDED TO SPLITS**: the other person paid; the shared part is on Splits.
  Their own statement brings the payment itself.
- **NOTHING TO RECORD**: the other person paid for themselves.
- **NEEDS A LOOK**: not saved, because it could be more than one entry, or
  you marked something important as unsure. The person sorts it in Monies
  Map (it shows on the trip's Needs a look).
- **REMOVED IN MONIES MAP**: the person deleted it; a resend does not bring
  it back. Send it under a new id only if they want it again.
- **NOT SAVED**: refused, with the reason and the field. Nothing was kept,
  so fix it and send again with the same id.

Notes under a line say what was assumed (card not certain, Other, items did
not add up, link not kept). Who paid, and how Monies Map knows, is its own
field: `payer` `{ person, from }` with `from` `said` (in the purchase),
`card` (the card's one owner: a card with one owner is that owner's money,
whoever held it), `sender` (your own person) or `apple_pay` (the phone the
payment was tapped on).

## Refusals and retry

Every refusal, of a whole request or of one purchase, says whether sending
the same thing again can work (contract 5):

- `"retry": "later"`, with `retryAfterSeconds` when it is known: send the
  same request (the same `clientId`s) again after that long.
- `"retry": "never"`, with `field`: it can only work once that field (or
  header) is changed. Sending it again unchanged gets the same answer.

| Refusal | Status | `code` | retry | `field` / after |
|---|---|---|---|---|
| No key, or a key not known or stopped | 401 | `key` | never | `Authorization` |
| Nonce missing or malformed | 400 | `nonce` | never | `X-Monies-Nonce` |
| Request too old or clock wrong | 401 | `timestamp` | never | `X-Monies-Timestamp` (send a new request with the time now) |
| Nonce used before | 409 | `replayed` | never | `X-Monies-Nonce` |
| Not JSON, or a photo or file | 415 | `content_type`, `photo` | never | `Content-Type`, `body` |
| Body too large | 413 | `too_large` | never | `body` |
| No purchases, more than 20, an id twice | 400, 413 | `no_purchases`, `too_many`, `duplicate_client_id` | never | `purchases` |
| A field this server does not know | 400 | `unknown_field` | never | that field |
| `preview` on the saving address | 400 | `preview_flag` | never | `preview` |
| `createTrip` not readable | 400 | `create_trip` | never | `createTrip` |
| Status or Undo ids not readable, or none of this person's | 400, 404 | `clientIds`, `not_found` | never | `clientIds` |
| 10 requests a minute (6 previews) | 429 | `per_minute` | later | 60 seconds |
| 150 purchases a day | 429 | `daily` | later | until the oldest of the day's leaves the count |
| 10 trips started a day | 429 | `daily` | later | the same |
| Monies Map or its database failed | 503 | `unavailable` | later | 30 seconds; nothing was half-saved |
| Through the binding: an email not known | 401, 403 | `email` | never | `email` |
| Trip operations: no such linked trip, deleted, id used by another app | 404, 410, 409 | `not_linked`, `trip_gone`, `id_taken` | never | `senderTripId` |
| Trip operations: a trip of that name, or one on those days | 409 | `name_taken`, `overlaps` | never | `name`, `startDay` (use `linkTripId` or `allowSecond`) |
| Trip operations: bookings or addEntries with a key | 403 | `binding_only` | never | `operation` |
| Trip operations: anything else not readable | 400 | the field's name | never | that field |

One purchase refused (`"outcome": "refused"`) carries the same:

| Why | retry | `field` / after |
|---|---|---|
| Any field not readable or not allowed (a card number, the day, the total, a share, a link, an unknown field…) | never | that field |
| A day after today where it was made, or over 400 days back | never | `day` |
| A person not in the household | never | `paidBy` |
| An id another app already used, or an undone purchase sent again | never | `clientId` |
| A share that does not add up | never | `split` |
| No exchange rate for its currency just now | later | 600 seconds |
| Monies Map failed while saving it | later | 30 seconds |

Not refusals: **NEEDS A LOOK** is kept for the person to sort in Monies Map
(a corrected purchase sent again under the same id is read in full), and
**NOTHING TO RECORD** is final. Notes under a purchase (`flags`) are facts
about what was saved; a purchase that saved nothing carries none about a
category, a card or a trip.

## Sending again

The same id with the same content changes nothing and returns the first
answer. The same id with changed content (you corrected the items, the
category, the split, the trip, the note or the link) updates only what
Monies Map still holds exactly as you last sent it. Anything the person
changed in Monies Map since, a split that was edited, moved, removed or
settled up, and the amount, date and shop, stay as they are; the reply names
each with `kept: changed in Monies Map` (or removed, or settled). Show that
to the person.

## Links

`source` is a pointer back to where the receipt is kept (its photo, its
items). Monies Map never opens, fetches or previews it, and keeps it only
when its address (`https://receipts.example`) is on the household's list in
Settings, "Apps that may link back"; otherwise the reply says it was not
kept. Build a stable link with no secret in it: `https`, a short page id or
`#anchor`, no `key=`, `token=`, `secret=`, `sig=` and no long query value
(those are refused). If your pages need a sign-in, the person signs in
there; the link itself must carry nothing.

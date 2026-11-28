# Sending receipts to Monies Map (for an AI assistant)

You are an assistant (or an app) that has read one or more receipts for a
person who uses Monies Map, a household money app. Your job is to send what
you read, as written, with `send.mjs` in this folder. Monies Map does the
rest: it checks every purchase, looks for it among the entries it already
has (an Apple Pay payment, a bank row), works out amounts in the household's
currency, the category, the card, the trip and each person's share, and
saves it at once marked **From a receipt · not checked**. The person can
undo any of it.

Never compute what Monies Map can work out. Send what is printed or what
the person said, in their words.

## What to read off a receipt

- **day**: the date printed, `YYYY-MM-DD`.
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
  a purchase dated within one open trip goes on that trip.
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

## Never send

- A card number. More than the last 4 digits of a card anywhere refuses the
  purchase. The last 4 are optional.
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

## Sending

```sh
node send.mjs purchases.json          # at most 20 at a time
node send.mjs --status ID [ID …]      # what Monies Map holds now
node send.mjs --undo ID [ID …]        # undo purchases
node send.mjs --undo-batch BATCH_ID   # undo one whole send
```

The key is in a file outside any repository (see SETUP.md); never ask the
person to paste it to you, never print it, never put it in a command.

## What comes back, per purchase

- **SAVED**: a new entry, marked "From a receipt · not checked" until the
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
not add up, link not kept).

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
Settings, "Where receipts come from"; otherwise the reply says it was not
kept. Build a stable link with no secret in it: `https`, a short page id or
`#anchor`, no `key=`, `token=`, `secret=`, `sig=` and no long query value
(those are refused). If your pages need a sign-in, the person signs in
there; the link itself must carry nothing.

# Another of your own apps calling in (a Worker on the same account)

For an app that is itself a Cloudflare Worker on the **same Cloudflare
account** as Monies Map. It calls Monies Map through a **service binding**
instead of a key: nothing to copy between your apps, and nothing reachable
from the internet. Everything else (what a purchase is, amounts, trips,
preview, undo, replies) is as in [README.md](README.md).

## Why a binding, not a URL

- Monies Map exposes a named entrypoint, `IntakeEntrypoint`, on its Shortcut
  Worker (`monies-map-shortcuts`). A named entrypoint has **no address**: the
  only way in is a binding in another Worker's configuration on the same
  account. Anyone who can add such a binding can already deploy Workers on
  that account, which is the trust.
- A plain `fetch()` from one Worker to another Worker's `*.workers.dev`
  address on the same account is a fetch within one zone, which Cloudflare
  refuses with **error 1042** unless the calling Worker sets the
  `global_fetch_strictly_public` compatibility flag (Cloudflare's Workers
  error table). A binding has no such problem and never leaves Cloudflare.

## Configuration (in your app's wrangler.jsonc)

```jsonc
{
  "services": [
    { "binding": "MONIES_MAP", "service": "monies-map-shortcuts", "entrypoint": "IntakeEntrypoint" }
  ]
}
```

## Who is calling

Your app passes the person's **email, which it has itself verified** from
their Cloudflare Access token (the `Cf-Access-Jwt-Assertion` it validated,
never a header a browser could set). Monies Map maps it to a household person
through its own Access sign-ins (the person signed in to Monies Map with that
email at least once) and refuses an email it does not know (status 403). No
key is involved, and none is stored.

## Calls

Each returns `{ status, body }`, exactly what the HTTP route would answer
(the same validation, limits, idempotency by `clientId`, audit lines and
`contract`):

```js
const reply = await env.MONIES_MAP.send(email, { purchases: [/* … */] });
await env.MONIES_MAP.preview(email, { purchases: [/* … */], createTrip: { /* … */ } });
await env.MONIES_MAP.undo(email, { clientIds: ["2031-03-05-hoshi-mart-0042"] });
await env.MONIES_MAP.status(email, { clientIds: ["2031-03-05-hoshi-mart-0042"] });
await env.MONIES_MAP.trips(email, { operation: "start", senderTripId: "trip-7f3a", name: "Spring trip", startDay: "2031-03-04", endDay: "2031-03-12" });
await env.MONIES_MAP.call("send", email, { purchases: [/* … */] }); // any operation by name
await env.MONIES_MAP.contract(); // the contract, to feature-detect
```

A worked example (invented): your app is where Tim keeps a trip and its
receipts. When he makes the trip:

```js
const started = await env.MONIES_MAP.trips(verifiedEmail, {
  operation: "start", senderTripId: tripId, name: "Spring trip", startDay: "2031-03-04", endDay: "2031-03-12"
});
// started.body.outcome === "started"; started.body.trip.splitsGroup === "Spring trip"
```

Each receipt read becomes a purchase with `senderTripId: tripId`, a stable
`clientId` and, if your pages are on the household's list in Settings
("Apps that may link back"), a `source` link back to its page:

```js
const sent = await env.MONIES_MAP.send(verifiedEmail, { purchases: [{
  clientId: "2031-03-06-lantern-noodle-118", senderTripId: tripId,
  day: "2031-03-06", shop: "Lantern Noodle House", total: "54.20", currency: "SGD", paidWith: "UOB One", paidBy: "Tim",
  items: [{ name: "Shoyu ramen", amount: "18.80", whose: "Tim" }, { name: "Miso ramen", amount: "16.80", whose: "Joyce" }, { name: "Gyoza", amount: "9.60", whose: "shared" }, { name: "Service charge 10%", amount: "4.52" }, { name: "GST 9%", amount: "4.48" }],
  source: { label: "Receipt box", url: "https://receipts.example/p/lantern-118" }
}] });
// Show sent.body.balances.groups[0].now.text ("Joyce owes Tim SGD 25.91."), not a balance of your own.
```

Rename, new days, put away, bring back and delete follow from your app the
same way (`trips` operations `rename`, `dates` with `startDay` and/or
`endDay`, `putAway`, `bringBack`, `delete` with `mode: "unlink"` or
`"takeBack"`, and `preview: true` first for `dates` and `delete`). Every
trip reply's `trip.link` is the trip's own page in Monies Map and
`trip.splitsGroupLink` its Splits group, for an "Open in Monies Map" button;
a signed-out person signs in and lands there. When the person chooses "make
a new one" over a trip Monies Map offered as `candidate`, `start` again
with `allowSecond: true`. `list` offers
"this trip is already in Monies Map, use it?" (then `start` with
`linkTripId`), `status` says whether it is settled, `bookings` and
`addEntries` offer what was booked before the trip (through the binding
only: they show the whole household's entries).

Check `contract.version` (4 or later for `dates`, `allowSecond` and the
trip links). What your app sent is its own: a `clientId` or `senderTripId`
another app already used is refused, and Undo and take back reach only
what your app sent.

From contract 5 every refusal (`reply.body`, or one purchase in
`reply.body.results`) says `retry: "later"` (with `retryAfterSeconds`:
queue it and send the same thing again then) or `retry: "never"` with the
`field` to change (show the person what to fix). A failure inside Monies
Map is `{ status: 503, retry: "later" }`, never a thrown error. The full
list is in README.md, "Refusals and retry".

## Local development

Run both Workers in one `wrangler dev`, your app first:

```sh
npx wrangler dev -c path/to/your-app/wrangler.jsonc -c path/to/monies_map/wrangler.shortcuts.jsonc
```

The Monies Map repository's own proof does exactly this with a fixture
caller: `node tests/runtime/intake-binding.runtime.mjs`.

## The keyed address stays

An assistant on a computer keeps using the keyed HTTP address and
`send.mjs` (SETUP.md). The binding is only for a Worker on this account.

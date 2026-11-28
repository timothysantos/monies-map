// Purchases from another app (DOMAIN.md "Assistant Intake", "Assistant
// Key"; docs/audits/assistant-intake.md): another app, or an assistant the
// person runs on their computer, reads the receipts and sends the purchases
// here; the receipts themselves never come. Every limit is a judgement call, not a platform
// limit; change it here only.

// The one public path (POST only) the assistant sends purchases to, and its
// Undo. Both live on the Shortcut Worker beside the Apple Pay routes: that
// Worker is outside Cloudflare Access (an assistant in a shell has no
// Access session) and answers only its listed paths, each with its own key.
export const ASSISTANT_INTAKE_PATH = "/api/intake/purchases";
export const ASSISTANT_INTAKE_UNDO_PATH = "/api/intake/purchases/undo";
// What Monies Map holds now for purchases a sender sent (same key, POST):
// so a sender can show the bank-confirmed amount and each share without
// keeping its own copy as the truth.
export const ASSISTANT_INTAKE_STATUS_PATH = "/api/intake/purchases/status";
// What a send would do, without saving anything (DOMAIN.md "Assistant
// Intake", "Preview"): the same body, the same answers, and the balances
// before and after.
export const ASSISTANT_INTAKE_PREVIEW_PATH = "/api/intake/purchases/preview";
// A sender's trips by its own id (DOMAIN.md "Sender Trip"): start, rename,
// put away, bring back, delete, list, status, bookings, add entries.
export const ASSISTANT_INTAKE_TRIPS_PATH = "/api/intake/trips";
export const ASSISTANT_INTAKE_PATHS = [ASSISTANT_INTAKE_PATH, ASSISTANT_INTAKE_UNDO_PATH, ASSISTANT_INTAKE_STATUS_PATH, ASSISTANT_INTAKE_PREVIEW_PATH, ASSISTANT_INTAKE_TRIPS_PATH] as const;

// Purchases in one request. A day of travel receipts is rarely more.
export const ASSISTANT_INTAKE_MAX_PER_REQUEST = 20;
// Client ids in one status read.
export const ASSISTANT_INTAKE_MAX_STATUS_IDS = 20;

// One request's body. 20 purchases with 40 item lines each, every text at its
// longest, is about 230 KiB; photos are never accepted, so nothing larger is
// ever needed.
export const ASSISTANT_INTAKE_MAX_BODY_BYTES = 256 * 1024;

// Requests one key may send in a minute (a typo loop in a script stops here),
// and purchases one key may send in a day (Singapore day). A heavy travel
// day is about 30 receipts.
export const ASSISTANT_INTAKE_REQUESTS_PER_MINUTE = 10;
export const ASSISTANT_INTAKE_PURCHASES_PER_DAY = 150;
// Previews have their own small limit and never count toward a send's.
export const ASSISTANT_INTAKE_PREVIEWS_PER_MINUTE = 6;
// Trips one sender may start (or link) in a day: each new one makes a
// Splits group, which the app never deletes. A family makes a few a year.
export const ASSISTANT_INTAKE_TRIP_STARTS_PER_DAY = 10;

// A request carries a one-time nonce and its send time; one older or newer
// than this (or a nonce seen before) is refused, so a copied request cannot
// be replayed. The nonces are kept for a day (the Shortcut's own table).
export const ASSISTANT_INTAKE_REQUEST_MAX_AGE_MS = 5 * 60 * 1000;

// Keys a person may have at once (a laptop, a phone, a second assistant).
export const ASSISTANT_KEYS_PER_PERSON = 5;

// Text bounds: what was printed, never a novel.
export const ASSISTANT_INTAKE_LIMITS = {
  clientId: 80,
  shop: 120,
  paidWith: 60,
  paidBy: 40,
  category: 60,
  trip: 80,
  note: 500,
  items: 40,
  itemName: 120,
  itemNote: 200,
  keyName: 40,
  // Days back a purchase may be dated (a receipt found in a coat pocket);
  // more than a day ahead is a misread.
  daysBack: 400,
  // With no time zone stated, a purchase may be dated Singapore's tomorrow
  // (the sender may be ahead); with one, today where it was made
  // (latestPurchaseDay in assistant-intake.ts).
  daysAhead: 1
} as const;

// A purchase's item lines kept in the entry's note, and the item notes
// (a product code or looked-up name) shortened to this inside each line.
export const ASSISTANT_INTAKE_ITEM_NOTE_IN_LINE = 60;

// A waiting tap with no shop (DOMAIN.md "Bare Tap") is taken as the
// purchase only on the same card, the same day, when it is the only one,
// and, when the purchase has a time, within this many minutes of it.
export const ASSISTANT_INTAKE_BARE_TAP_MINUTES = 60;

// The key's look: a prefix the person can recognise, then 32 random bytes.
export const ASSISTANT_KEY_PREFIX = "mm_ai_";

// The contract a sender can read from every reply (`contract`): its version,
// the fields each address takes (any other is refused, 400, naming it), the
// fields a purchase takes, and how amounts are written. Bump the version when
// a field is added; a sender feature-detects with it.
// Version 4 (2026-11-29): the `dates` trip operation, `allowSecond` on
// start, trip replies carry the trip page's and its Splits group's address
// (`path`, `link`, `splitsGroupPath`, `splitsGroupLink`), and a sender sees
// and changes only what it sent itself (a clientId or senderTripId another
// sender already used is refused; bookings and addEntries are for the
// household's own app through the binding only).
// Version 5 (2026-11-29): every refusal (a whole request, or one purchase)
// carries `retry`: "later" (with `retryAfterSeconds` when known) when the
// same thing can work later, "never" with the `field` to change otherwise;
// an unexpected failure is 503 "later", never a bare 500. A purchase's day
// may be today where it was made (its stated zone). Purchase results carry
// `payer` { person, from }. A purchase that saved nothing carries no note
// about a category, card or trip.
export const ASSISTANT_INTAKE_CONTRACT = {
  version: 5,
  operations: {
    send: ASSISTANT_INTAKE_PATH,
    preview: ASSISTANT_INTAKE_PREVIEW_PATH,
    undo: ASSISTANT_INTAKE_UNDO_PATH,
    status: ASSISTANT_INTAKE_STATUS_PATH,
    trips: ASSISTANT_INTAKE_TRIPS_PATH
  },
  tripOperations: ["start", "rename", "dates", "putAway", "bringBack", "delete", "list", "status", "bookings", "addEntries"],
  // Trip operations `preview: true` may be sent with.
  tripPreview: ["dates", "delete"],
  fields: {
    send: ["purchases", "createTrip"],
    preview: ["purchases", "createTrip"],
    undo: ["clientIds", "batchId"],
    status: ["clientIds"],
    trips: ["operation", "senderTripId", "name", "startDay", "endDay", "ownSplitsGroup", "allowSecond", "linkTripId", "mode", "preview", "search", "entryIds"]
  },
  purchaseFields: [
    "clientId", "day", "time", "timeZone", "utcOffset", "shop", "total", "currency", "charged", "paidWith", "paidBy",
    "items", "split", "category", "trip", "senderTripId", "note", "unsure", "source", "tripSource"
  ],
  // What a refusal says about sending it again, and the fields a result may carry.
  refusals: { retry: ["never", "later"], fields: ["retry", "retryAfterSeconds", "field", "code"] },
  resultFields: ["clientId", "outcome", "message", "entryId", "splitExpenseId", "link", "flags", "candidates", "replayed", "field", "kept", "amount", "shares", "payer", "retry", "retryAfterSeconds", "preview"],
  amounts: "Decimal numbers as printed on the receipt (JPY 1280, SGD 11.43), with the currency beside each; never minor units."
} as const;

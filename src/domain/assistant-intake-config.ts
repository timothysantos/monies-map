// Receipts from an assistant (DOMAIN.md "Assistant Intake", "Assistant
// Key"; docs/audits/assistant-intake.md): an outside assistant the person
// runs (Codex, Claude Code, any agent with a shell) reads receipt photos and
// sends the purchases here. Every limit is a judgement call, not a platform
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
export const ASSISTANT_INTAKE_PATHS = [ASSISTANT_INTAKE_PATH, ASSISTANT_INTAKE_UNDO_PATH, ASSISTANT_INTAKE_STATUS_PATH] as const;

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

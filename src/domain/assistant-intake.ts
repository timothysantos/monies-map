// Purchases from another app (DOMAIN.md "Assistant Intake"): the request an
// outside assistant sends, read and checked here, and the arithmetic the
// server does for it. Pure: no database, network or model.
//
// The schema carries only what was printed or said, as it was printed or
// said (a shop name, an amount as on the receipt, a person's first name, a
// share as stated). Everything that can be worked out is worked out by the
// server: amounts in minor units, the shares to the cent (the Receipt Items
// remainder rule), the category, the wallet, the trip, the time on the
// household's clock. A figure the assistant could only have computed is
// never asked for.
//
// Refused outright, before anything is read further: a photo or file (this
// path takes text only), and a card number anywhere (more than the last 4
// digits of a card). Refused purchases are never stored.

import { RECEIPT_CURRENCY_ALLOWLIST } from "./receipt-read";
import { readReceiptItems, receiptItemNoteLines, receiptItemShares, type ReceiptItem } from "./receipt-items";
import {
  ASSISTANT_INTAKE_CONTRACT,
  ASSISTANT_INTAKE_ITEM_NOTE_IN_LINE,
  ASSISTANT_INTAKE_LIMITS,
  ASSISTANT_INTAKE_MAX_PER_REQUEST
} from "./assistant-intake-config";
import { formatForeignAmount } from "./foreign-currency";

// ---- The request -----------------------------------------------------------

export interface IntakeItem {
  name: string;
  quantity: number | null;
  amountMinor: number;
  note: string;
  // A person's first name as written, "shared", or "" when not said.
  whose: string;
}

export interface IntakeShareStatement {
  person: string;
  // A percent (0 to 100), or an amount in the purchase's currency.
  kind: "percent" | "amount";
  value: number;
}

export interface IntakePurchase {
  clientId: string;
  day: string;
  time: string | null;
  // An IANA zone ("Asia/Tokyo") or a UTC offset in minutes; null when not said.
  zone: { kind: "iana"; name: string } | { kind: "offset"; minutes: number } | null;
  shop: string;
  totalMinor: number;
  currency: string;
  charged: { amountMinor: number; currency: string } | null;
  // "cash", "unknown", or a card or wallet name as said (at most the last 4
  // digits of a card).
  paidWith: string;
  paidBy: string;
  items: IntakeItem[];
  split: IntakeShareStatement[];
  category: string;
  trip: string;
  note: string;
  // Fields the assistant could not read surely.
  unsure: string[];
  // Where the purchase, and its trip, came from (the page or app the receipt
  // was read in): a pointer only, kept when its origin is on the
  // household's list (DOMAIN.md "Source Link"). null when not sent.
  source: IntakeSourceLink | null;
  tripSource: IntakeSourceLink | null;
  // The sender's own id for the trip, linked once (DOMAIN.md "Sender
  // Trip"); wins over `trip` (a name). "" when not sent.
  senderTripId: string;
}

export interface IntakeSourceLink {
  label: string;
  url: string;
  origin: string;
}

// ---- Source links ------------------------------------------------------------

export const SOURCE_LINK_LIMITS = { label: 40, url: 300, queryValue: 40, origins: 5 } as const;
// A query key that names a secret: such a link is refused, never stored.
const CREDENTIAL_QUERY_KEY = /(^|[_-])(key|token|secret|sig|signature|auth|password|pass|pwd|session|code|access|credential)s?($|[_-])/i;

/**
 * A link back to where a purchase came from, read and checked: https only,
 * at most SOURCE_LINK_LIMITS.url long, no user name or password, no query
 * key that names a secret and no long query value, a plain #anchor allowed.
 * Never followed, fetched or previewed. A string is the refusal's reason.
 */
export function readSourceLink(raw: unknown): IntakeSourceLink | null | string {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return "must be { \"label\", \"url\" }";
  const value = raw as Record<string, unknown>;
  const label = text(value.label, SOURCE_LINK_LIMITS.label);
  if (!label) return `needs a label of at most ${SOURCE_LINK_LIMITS.label} characters`;
  if (typeof value.url !== "string" || !value.url.trim() || value.url.length > SOURCE_LINK_LIMITS.url) {
    return `needs an https url of at most ${SOURCE_LINK_LIMITS.url} characters`;
  }
  let url: URL;
  try {
    url = new URL(value.url.trim());
  } catch {
    return "url is not an address";
  }
  if (url.protocol !== "https:") return "url must start with https://";
  if (url.username || url.password) return "url must not carry a user name or password";
  for (const [key, item] of url.searchParams) {
    if (CREDENTIAL_QUERY_KEY.test(key)) return `url must not carry "${key}=" (it looks like a key or token)`;
    if (item.length > SOURCE_LINK_LIMITS.queryValue) return "url carries a long query value; use a short page id or #anchor instead";
  }
  if (url.hash.length > SOURCE_LINK_LIMITS.queryValue + 1 || /[=&]/.test(url.hash)) {
    return "url's #anchor must be a short plain name";
  }
  return { label, url: url.toString(), origin: url.origin };
}

/** The household's allowed origins as typed in Settings: https origins only, at most a few. */
export function readSourceOrigins(values: unknown): string[] | string {
  if (!Array.isArray(values)) return "Send a list of addresses.";
  const origins: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    let url: URL;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    } catch {
      return `"${raw.trim().slice(0, 60)}" is not an address.`;
    }
    if (url.protocol !== "https:" || url.username || url.password) return `"${raw.trim().slice(0, 60)}" must be an https address.`;
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  return origins.length > SOURCE_LINK_LIMITS.origins ? `At most ${SOURCE_LINK_LIMITS.origins} addresses.` : origins;
}

export type IntakeRefusalCode =
  | "bad_purchase"
  | "card_number"
  | "photo"
  | "amount"
  | "currency"
  | "day"
  | "shop"
  | "client_id"
  | "items"
  | "split"
  | "unknown_person"
  | "source";

export interface IntakeRefusal {
  code: IntakeRefusalCode;
  field: string;
  message: string;
}

export type IntakeReadPurchase =
  | { ok: true; purchase: IntakePurchase; contentHash: string }
  | { ok: false; clientId: string; refusal: IntakeRefusal };

export type IntakeReadRequest =
  | { ok: true; purchases: IntakeReadPurchase[] }
  | { ok: false; status: number; code: string; error: string };

const CLIENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const OFFSET = /^(?:UTC|GMT)?\s*([+-])(\d{1,2})(?::?(\d{2}))?$/i;
const UNSURE_FIELDS = new Set(["day", "time", "shop", "total", "currency", "charged", "paidWith", "paidBy", "items", "split", "category", "trip"]);
// Keys or values that would carry a photo or file: this path takes text.
const PHOTO_KEY = /^(image|images|photo|photos|picture|file|files|attachment|attachments|base64|data)$/i;

export const INTAKE_REQUEST_MESSAGES = {
  notJson: "The body must be JSON: { \"purchases\": [ … ] }.",
  noPurchases: "Send at least one purchase in \"purchases\".",
  tooMany: `Send at most ${ASSISTANT_INTAKE_MAX_PER_REQUEST} purchases at once.`,
  photo: "Photos and files are not accepted here. Send what you read from the receipt as text.",
  duplicateClientId: (clientId: string) => `The id "${clientId}" is used twice in this request. Give each purchase its own id.`
};

function text(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > max ? null : cleaned;
}

// ---- Card numbers ------------------------------------------------------------

function luhnValid(digits: string) {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * True when the text holds what looks like a full card number: 14 to 19
 * digits (spaces or dashes between groups allowed) that pass the card
 * checksum. A 13-digit product barcode (JAN/EAN) is not one.
 */
export function containsCardNumber(value: string) {
  // Full-width digits (common on Japanese receipts) read as digits, and any
  // run of spaces, tabs, no-break spaces or dashes between groups counts as
  // a gap, so "4111 1111 1111\t1111" is caught as a card is printed.
  const normalized = value.normalize("NFKC");
  for (const run of normalized.matchAll(/\d+(?:[\s‐-―-]{1,3}\d+)*/g)) {
    const groups = run[0].split(/[^\d]+/).filter(Boolean);
    // Any run of whole groups (not digits glued inside one group) of 14 to
    // 19 digits that passes the card checksum: "order 1 4111…" or a card
    // followed by its expiry are still caught; two 13-digit barcodes are not.
    for (let first = 0; first < groups.length; first += 1) {
      let digits = "";
      for (let last = first; last < groups.length && digits.length < 19; last += 1) {
        digits += groups[last];
        if (digits.length >= 14 && digits.length <= 19 && luhnValid(digits)) return true;
      }
    }
  }
  return false;
}

/** How the person paid may name at most the last 4 digits of a card. */
export function paidWithHasTooManyDigits(value: string) {
  return (value.match(/\d/g) ?? []).length > 4;
}

// Every string in a value, with the path it sits at.
function* strings(value: unknown, path: string): Generator<[string, string]> {
  if (typeof value === "string") {
    yield [path, value];
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* strings(item, `${path}[${index}]`);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) yield* strings(item, path ? `${path}.${key}` : key);
  }
}

function hasPhoto(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasPhoto);
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, item]) => PHOTO_KEY.test(key) || hasPhoto(item));
  }
  return typeof value === "string" && /^\s*data:[a-z]+\/[a-z0-9.+-]+;base64,/i.test(value);
}

// ---- Amounts -------------------------------------------------------------------

/**
 * An amount as printed ("¥1,280", "1 280", "12.50", "S$4.20", 12.5) in
 * minor units, or null. Signs and currency words are dropped; at most two
 * decimals. A negative amount only where `allowNegative` (a discount line).
 */
export function readPrintedAmount(value: unknown, { allowNegative = false } = {}): number | null {
  let raw: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    raw = String(value);
  } else if (typeof value === "string") {
    raw = value;
  } else {
    return null;
  }
  const negative = /^\s*[-−(]/.test(raw) || /-\s*$/.test(raw);
  const cleaned = raw.replace(/[−]/g, "-").replace(/[^\d.,\s]/g, "").trim().replace(/\s+/g, "");
  if (!/^\d{1,3}(,\d{3})*(\.\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const minor = Math.round(Number(cleaned.replace(/,/g, "")) * 100);
  if (!Number.isSafeInteger(minor)) return null;
  if (negative) return allowNegative ? -minor : null;
  return minor;
}

// The receipt reader's own caps (receipt-read.ts), in minor units.
const LARGE_UNIT_CURRENCIES = new Set(["IDR", "JPY", "KRW", "VND"]);
function maxTotalMinor(currency: string) {
  return (LARGE_UNIT_CURRENCIES.has(currency) ? 100_000_000 : 1_000_000) * 100;
}

function readCurrency(value: unknown) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return (RECEIPT_CURRENCY_ALLOWLIST as readonly string[]).includes(code) ? code : null;
}

// ---- Time ------------------------------------------------------------------------

function readZone(timeZone: unknown, utcOffset: unknown): IntakePurchase["zone"] | "bad" {
  if (typeof timeZone === "string" && timeZone.trim()) {
    const name = timeZone.trim();
    const offset = OFFSET.exec(name);
    if (offset) return offsetZone(offset);
    try {
      new Intl.DateTimeFormat("en", { timeZone: name });
      return { kind: "iana", name };
    } catch {
      return "bad";
    }
  }
  if (typeof utcOffset === "string" && utcOffset.trim()) {
    const offset = OFFSET.exec(utcOffset.trim());
    return offset ? offsetZone(offset) : "bad";
  }
  return null;
}

function offsetZone(match: RegExpExecArray): IntakePurchase["zone"] | "bad" {
  const minutes = (Number(match[2]) * 60 + Number(match[3] ?? 0)) * (match[1] === "-" ? -1 : 1);
  return Math.abs(minutes) <= 14 * 60 ? { kind: "offset", minutes } : "bad";
}

// Minutes the zone is ahead of UTC at a moment.
function zoneOffsetMinutes(zone: NonNullable<IntakePurchase["zone"]>, at: number) {
  if (zone.kind === "offset") return zone.minutes;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone.name, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
  }).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return Math.round((asUtc - Math.floor(at / 60_000) * 60_000) / 60_000);
}

// A sender's clock or stated zone may be slightly off: a purchase may be
// dated up to this far into the next day where it was made.
export const PURCHASE_DAY_TOLERANCE_MS = 2 * 60 * 60 * 1000;

function dayInZone(zone: NonNullable<IntakePurchase["zone"]>, at: number) {
  if (zone.kind === "offset") return new Date(at + zone.minutes * 60_000).toISOString().slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone.name, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

/**
 * The latest day a purchase may be dated (DOMAIN.md "Assistant Intake",
 * "Today where it was made"): today where it was made, by its stated
 * `timeZone` or `utcOffset` (a receipt in Auckland is dated Auckland's
 * today, which can be Singapore's tomorrow), with a two-hour tolerance.
 * With no zone stated, Singapore's today and the day after (the sender may
 * be ahead of Singapore). Never the Worker's UTC date.
 */
export function latestPurchaseDay(zone: IntakePurchase["zone"], now: Date, singaporeToday: string) {
  if (zone) return dayInZone(zone, now.getTime() + PURCHASE_DAY_TOLERANCE_MS);
  const next = new Date(`${singaporeToday}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** The moment a purchase happened, when its day, time and zone are all known. */
export function purchaseInstant(purchase: Pick<IntakePurchase, "day" | "time" | "zone">): Date | null {
  if (!purchase.time || !purchase.zone) return null;
  const [year, month, day] = purchase.day.split("-").map(Number);
  const [hour, minute] = purchase.time.split(":").map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // Twice, so a zone whose offset changes near the moment settles.
  let instant = wall - zoneOffsetMinutes(purchase.zone, wall) * 60_000;
  instant = wall - zoneOffsetMinutes(purchase.zone, instant) * 60_000;
  return new Date(instant);
}

// ---- Reading one purchase ----------------------------------------------------------

function refuse(clientId: string, code: IntakeRefusalCode, field: string, message: string): IntakeReadPurchase {
  return { ok: false, clientId, refusal: { code, field, message } };
}

function readShareValue(value: unknown): Pick<IntakeShareStatement, "kind" | "value"> | null {
  if (typeof value === "string") {
    const words = value.trim().toLowerCase();
    if (words === "half" || /^50\s*\/\s*50$/.test(words)) return { kind: "percent", value: 50 };
    if (words === "all" || words === "everything" || words === "all of it") return { kind: "percent", value: 100 };
    if (words === "none" || words === "nothing") return { kind: "percent", value: 0 };
    const percent = /^(\d{1,3}(?:\.\d{1,2})?)\s*(%|percent)$/.exec(words);
    if (percent) {
      const number = Number(percent[1]);
      return number <= 100 ? { kind: "percent", value: number } : null;
    }
  }
  const amount = readPrintedAmount(value);
  return amount === null ? null : { kind: "amount", value: amount };
}

async function sha256Hex(textValue: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(textValue));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One purchase as sent, read and bounded; or why it is refused. */
export async function readIntakePurchase(raw: unknown, index: number): Promise<IntakeReadPurchase> {
  const fallbackId = `#${index + 1}`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return refuse(fallbackId, "bad_purchase", "purchase", "Each purchase must be an object.");
  }
  const value = raw as Record<string, unknown>;
  const clientIdText = typeof value.clientId === "string" ? value.clientId.trim() : "";
  const clientId = CLIENT_ID.test(clientIdText) ? clientIdText : "";
  const label = clientId || fallbackId;
  if (!clientId) {
    return refuse(label, "client_id", "clientId", "Give each purchase a clientId of letters, digits, dots, dashes or colons (at most 80), the same every time it is sent.");
  }
  if (hasPhoto(value)) {
    return refuse(label, "photo", "purchase", INTAKE_REQUEST_MESSAGES.photo);
  }
  const unknownField = Object.keys(value).find((field) => !(ASSISTANT_INTAKE_CONTRACT.purchaseFields as readonly string[]).includes(field));
  if (unknownField) {
    return refuse(label, "bad_purchase", unknownField, `This server does not know the field "${unknownField}", so this purchase was not saved.`);
  }
  for (const [path, textValue] of strings(value, "")) {
    if (containsCardNumber(textValue)) {
      return refuse(label, "card_number", path, `What looks like a card number is in ${path}. Never send card numbers; at most the last 4 digits, in paidWith. Nothing was saved for this purchase.`);
    }
  }
  const limits = ASSISTANT_INTAKE_LIMITS;

  const day = typeof value.day === "string" && DAY.test(value.day.trim()) ? value.day.trim() : "";
  if (!day || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    return refuse(label, "day", "day", "The day must be the receipt's date as YYYY-MM-DD.");
  }
  const timeText = typeof value.time === "string" ? value.time.trim() : "";
  if (value.time !== undefined && value.time !== null && value.time !== "" && !TIME.test(timeText)) {
    return refuse(label, "day", "time", "The time must be hours and minutes on a 24-hour clock, like 14:32.");
  }
  const zone = readZone(value.timeZone, value.utcOffset);
  if (zone === "bad") {
    return refuse(label, "day", "timeZone", "The time zone must be a name like Asia/Tokyo or an offset like +09:00.");
  }

  const shop = text(value.shop, limits.shop);
  if (!shop) {
    return refuse(label, "shop", "shop", `The shop's name as printed is needed (at most ${limits.shop} characters).`);
  }
  const currency = readCurrency(value.currency);
  if (!currency) {
    return refuse(label, "currency", "currency", "The currency must be a three-letter code the app knows, like JPY or SGD.");
  }
  const totalMinor = readPrintedAmount(value.total);
  if (totalMinor === null || totalMinor <= 0 || totalMinor > maxTotalMinor(currency)) {
    return refuse(label, "amount", "total", "The total must be the amount printed on the receipt, more than zero.");
  }
  // Yen, won, dong and rupiah are printed without cents: a fraction there is
  // a misread (a thousands mark read as a decimal point), never a price.
  if (LARGE_UNIT_CURRENCIES.has(currency) && totalMinor % 100 !== 0) {
    return refuse(label, "amount", "total", `${currency} has no cents: send the total as printed, like 1280.`);
  }

  let charged: IntakePurchase["charged"] = null;
  if (value.charged !== undefined && value.charged !== null) {
    const chargedValue = value.charged as Record<string, unknown>;
    const chargedCurrency = typeof value.charged === "object" ? readCurrency(chargedValue.currency) : null;
    const chargedMinor = typeof value.charged === "object" ? readPrintedAmount(chargedValue.amount) : null;
    if (!chargedCurrency || chargedMinor === null || chargedMinor <= 0 || chargedMinor > maxTotalMinor(chargedCurrency)) {
      return refuse(label, "amount", "charged", "charged must be { \"amount\": as charged, \"currency\": its code }, or left out.");
    }
    charged = { amountMinor: chargedMinor, currency: chargedCurrency };
  }

  const paidWith = text(value.paidWith, limits.paidWith);
  if (paidWith === null) {
    return refuse(label, "bad_purchase", "paidWith", `paidWith must be a card or wallet name, "cash" or "unknown" (at most ${limits.paidWith} characters).`);
  }
  if (paidWithHasTooManyDigits(paidWith)) {
    return refuse(label, "card_number", "paidWith", "paidWith may name at most the last 4 digits of a card. Nothing was saved for this purchase.");
  }
  const paidBy = text(value.paidBy, limits.paidBy);
  const category = text(value.category, limits.category);
  const trip = text(value.trip, limits.trip);
  const note = text(value.note, limits.note);
  if (paidBy === null || category === null || trip === null || note === null) {
    const field = paidBy === null ? "paidBy" : category === null ? "category" : trip === null ? "trip" : "note";
    return refuse(label, "bad_purchase", field, `${field} is too long or not text.`);
  }

  const rawItems = value.items ?? [];
  if (!Array.isArray(rawItems) || rawItems.length > limits.items) {
    return refuse(label, "items", "items", `items must be a list of at most ${limits.items} lines.`);
  }
  const items: IntakeItem[] = [];
  for (const [itemIndex, rawItem] of rawItems.entries()) {
    const item = rawItem && typeof rawItem === "object" ? rawItem as Record<string, unknown> : null;
    const name = item ? text(item.name, limits.itemName) : null;
    const amountMinor = item ? readPrintedAmount(item.amount, { allowNegative: true }) : null;
    const itemNote = item ? text(item.note, limits.itemNote) : null;
    const whose = item ? text(item.whose, limits.paidBy) : null;
    const quantity = item?.quantity === undefined || item?.quantity === null ? null : Number(item.quantity);
    if (!name || amountMinor === null || itemNote === null || whose === null || (quantity !== null && !(Number.isInteger(quantity) && quantity > 0 && quantity < 10_000))) {
      return refuse(label, "items", `items[${itemIndex}]`, "Each item needs a name and its amount as printed; quantity, note and whose are optional.");
    }
    items.push({ name, quantity, amountMinor, note: itemNote, whose });
  }

  const rawSplit = value.split ?? [];
  if (!Array.isArray(rawSplit) || rawSplit.length > 2) {
    return refuse(label, "split", "split", "split must list at most two shares, like [{ \"person\": \"Joyce\", \"share\": \"40%\" }].");
  }
  const split: IntakeShareStatement[] = [];
  for (const [shareIndex, rawShare] of rawSplit.entries()) {
    const share = rawShare && typeof rawShare === "object" ? rawShare as Record<string, unknown> : null;
    const person = share ? text(share.person, limits.paidBy) : null;
    const stated = share ? readShareValue(share.share) : null;
    if (!person || !stated) {
      return refuse(label, "split", `split[${shareIndex}]`, "Each share needs a person's first name and a share like \"40%\", \"half\" or an amount as printed.");
    }
    split.push({ person, ...stated });
  }

  const source = readSourceLink(value.source);
  const tripSource = readSourceLink(value.tripSource);
  if (typeof source === "string" || typeof tripSource === "string") {
    const field = typeof source === "string" ? "source" : "tripSource";
    return refuse(label, "source", field, `${field} ${typeof source === "string" ? source : tripSource}. Nothing was saved for this purchase.`);
  }

  const unsure = Array.isArray(value.unsure)
    ? value.unsure.filter((field): field is string => typeof field === "string" && UNSURE_FIELDS.has(field.trim())).map((field) => field.trim())
    : [];

  const purchase: IntakePurchase = {
    clientId,
    day,
    time: timeText || null,
    zone,
    shop,
    totalMinor,
    currency,
    charged,
    paidWith: paidWith || "unknown",
    paidBy: paidBy || "",
    items,
    split,
    category: category || "",
    trip: trip || "",
    note: note || "",
    unsure: [...new Set(unsure)],
    source,
    tripSource,
    senderTripId: typeof value.senderTripId === "string" && CLIENT_ID.test(value.senderTripId.trim()) ? value.senderTripId.trim() : ""
  };
  if (value.senderTripId !== undefined && value.senderTripId !== null && !purchase.senderTripId) {
    return refuse(label, "bad_purchase", "senderTripId", "senderTripId must be your own id for the trip (letters, digits, . - : _, at most 80).");
  }
  const { clientId: _clientId, ...content } = purchase;
  return { ok: true, purchase, contentHash: await sha256Hex(JSON.stringify(content)) };
}

/** The request as sent: the purchases, each read or refused; or why none can be. */
export async function readIntakeRequest(body: unknown): Promise<IntakeReadRequest> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, status: 400, code: "not_json", error: INTAKE_REQUEST_MESSAGES.notJson };
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "purchases" && PHOTO_KEY.test(key)) || hasPhoto(record.purchases) || hasPhoto(record.createTrip)) {
    return { ok: false, status: 415, code: "photo", error: INTAKE_REQUEST_MESSAGES.photo };
  }
  const list = record.purchases;
  if (!Array.isArray(list) || !list.length) {
    return { ok: false, status: 400, code: "no_purchases", error: INTAKE_REQUEST_MESSAGES.noPurchases };
  }
  if (list.length > ASSISTANT_INTAKE_MAX_PER_REQUEST) {
    return { ok: false, status: 413, code: "too_many", error: INTAKE_REQUEST_MESSAGES.tooMany };
  }
  const purchases = await Promise.all(list.map((item, index) => readIntakePurchase(item, index)));
  const seen = new Set<string>();
  for (const read of purchases) {
    const id = read.ok ? read.purchase.clientId : read.clientId;
    if (read.ok && seen.has(id)) {
      return { ok: false, status: 400, code: "duplicate_client_id", error: INTAKE_REQUEST_MESSAGES.duplicateClientId(id) };
    }
    seen.add(id);
  }
  return { ok: true, purchases };
}

// ---- People, categories ------------------------------------------------------------

export interface IntakePerson {
  id: string;
  name: string;
}

/**
 * The household person a first name (or "me") means, null for "unknown"
 * or nothing said, or "none" when nobody in the household has that name.
 */
export function matchIntakePerson(said: string, people: IntakePerson[], keyPersonId: string): IntakePerson | null | "none" {
  const word = said.trim().toLowerCase();
  if (!word || word === "unknown") return null;
  if (word === "me" || word === "i" || word === "myself") return people.find((person) => person.id === keyPersonId) ?? null;
  const first = word.split(/\s+/)[0];
  const hits = people.filter((person) => {
    const name = person.name.trim().toLowerCase();
    return name === word || name.split(/\s+/)[0] === first;
  });
  return hits.length === 1 ? hits[0] : "none";
}

function categoryWords(name: string) {
  return name.toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((word) => word && word !== "and");
}

/**
 * The household category a plain word names: the same name, else the one
 * category that has the word (or its plural) as one of its words. null when
 * none or several fit.
 */
export function matchCategoryWord(said: string, categories: string[]): string | null {
  const wanted = categoryWords(said);
  if (!wanted.length) return null;
  const joined = wanted.join(" ");
  const exact = categories.filter((name) => categoryWords(name).join(" ") === joined);
  if (exact.length === 1) return exact[0];
  const singular = (word: string) => word.replace(/(ies)$/, "y").replace(/(?<!s)s$/, "");
  const hits = categories.filter((name) => {
    const words = categoryWords(name).map(singular);
    return wanted.map(singular).every((word) => words.includes(word));
  });
  return hits.length === 1 ? hits[0] : null;
}

// ---- Items and shares --------------------------------------------------------------

export type IntakeItemsRead =
  | { status: "none" }
  | { status: "unreliable" }
  | { status: "ok"; items: ReceiptItem[]; currency: string; totalMinor: number };

/** The purchase's items when they add up to its total (the Receipt Items rule). */
export function readIntakeItems(purchase: Pick<IntakePurchase, "items" | "totalMinor" | "currency">): IntakeItemsRead {
  const result = readReceiptItems({
    total: { amountMinor: purchase.totalMinor, currency: purchase.currency },
    lineItems: purchase.items.map((item) => ({
      description: itemDescription(item),
      amountMinor: item.amountMinor,
      quantity: item.quantity
    }))
  }, purchase.currency);
  return result.status === "ok" ? { status: "ok", items: result.items, currency: result.currency, totalMinor: result.totalMinor } : result;
}

function itemDescription(item: IntakeItem) {
  const note = item.note.length > ASSISTANT_INTAKE_ITEM_NOTE_IN_LINE
    ? `${item.note.slice(0, ASSISTANT_INTAKE_ITEM_NOTE_IN_LINE - 1).trimEnd()}…`
    : item.note;
  return note ? `${item.name} (${note})` : item.name;
}

export type IntakeShares =
  | { kind: "none" }
  | { kind: "shares"; firstMinor: number; secondMinor: number; from: "split" | "items" }
  | { kind: "refused"; field: string; message: string };

/**
 * Each person's share of `amountMinor` (the entry's amount, in its wallet's
 * currency) from what was stated: an overall split wins over the items'
 * owners (a share set by hand wins, as on Ask's card). One stated share is
 * enough, the other person has the rest; two must add up. Worked out
 * exactly, the first person in household order is rounded down to the cent
 * and the second has the rest (receipt-items.ts).
 */
export function intakeShares(
  purchase: Pick<IntakePurchase, "split" | "items" | "totalMinor" | "currency">,
  items: IntakeItemsRead,
  people: [IntakePerson, IntakePerson],
  keyPersonId: string,
  amountMinor: number
): IntakeShares {
  const idOf = (name: string) => {
    const match = matchIntakePerson(name, people, keyPersonId);
    return match && match !== "none" ? match.id : null;
  };
  if (purchase.split.length) {
    // The first person's part of the total, as a fraction num/den.
    const parts = purchase.split.map((share) => ({ ...share, personId: idOf(share.person) }));
    const unknown = parts.find((part) => !part.personId);
    if (unknown) return { kind: "refused", field: "split", message: `${unknown.person} is not in the household.` };
    if (parts.length === 2 && parts[0].personId === parts[1].personId) {
      return { kind: "refused", field: "split", message: "The two shares name the same person." };
    }
    const whole = (part: (typeof parts)[number]) => (part.kind === "percent" ? { num: Math.round(part.value * 100), den: 10_000 } : { num: part.value, den: purchase.totalMinor });
    if (parts.some((part) => part.kind === "amount" && part.value > purchase.totalMinor)) {
      return { kind: "refused", field: "split", message: "A share is more than the total." };
    }
    if (parts.length === 2) {
      const [left, right] = parts.map(whole);
      // Two stated shares must make the whole: percents to 100, amounts to
      // the total within the items' rounding.
      const sum = left.num / left.den + right.num / right.den;
      if (Math.abs(sum - 1) > 0.0005) {
        return { kind: "refused", field: "split", message: "The two shares do not add up to the whole." };
      }
    }
    const stated = parts[0];
    const share = whole(stated);
    const firstNum = stated.personId === people[0].id ? share.num : share.den - share.num;
    const firstMinor = Math.floor((amountMinor * firstNum) / share.den);
    return { kind: "shares", firstMinor, secondMinor: amountMinor - firstMinor, from: "split" };
  }
  const owned = purchase.items.some((item) => item.whose);
  if (!owned || items.status !== "ok") return { kind: "none" };
  const owners = items.items.map((_, index) => {
    const whose = purchase.items[index]?.whose ?? "";
    if (!whose || /^(shared|both|everyone|split)$/i.test(whose)) return "shared";
    return idOf(whose) ?? "?";
  });
  if (owners.includes("?")) {
    const name = purchase.items[owners.indexOf("?")]?.whose ?? "";
    return { kind: "refused", field: "items.whose", message: `${name} is not in the household.` };
  }
  const shares = receiptItemShares(items.items, owners, [people[0].id, people[1].id], amountMinor);
  return shares ? { kind: "shares", ...shares, from: "items" } : { kind: "none" };
}

/** The item lines for the entry's note, with whose each is when shared by items. */
export function intakeItemNoteLines(purchase: Pick<IntakePurchase, "items">, items: IntakeItemsRead, people: IntakePerson[], keyPersonId: string, byItems: boolean) {
  if (items.status !== "ok") return [];
  const names = Object.fromEntries(people.map((person) => [person.id, person.name]));
  const owners = byItems
    ? items.items.map((_, index) => {
        const whose = purchase.items[index]?.whose ?? "";
        const match = whose ? matchIntakePerson(whose, people, keyPersonId) : null;
        return match && match !== "none" ? match.id : "shared";
      })
    : undefined;
  return receiptItemNoteLines({ status: "ok", items: items.items, totalMinor: items.totalMinor, currency: items.currency }, { owners, names });
}

// ---- Words -------------------------------------------------------------------------

export function moneyText(amountMinor: number, currency: string) {
  return formatForeignAmount(Math.abs(amountMinor), currency);
}

// What the assistant is told, per purchase. Plain words: what happened to the
// money, then where to look.
// The fields a purchase may be unsure in, as a sentence names them.
const UNSURE_WORDS: Record<string, string> = { day: "the day", shop: "the shop", total: "the total", currency: "the currency", charged: "the amount charged", paidBy: "who paid", split: "the split" };

export const INTAKE_RESULT_MESSAGES = {
  saved: (shop: string, amount: string, wallet: string) =>
    `Saved ${shop}, ${amount} on ${wallet}. It is marked not checked until you check it or its statement confirms it.`,
  savedShared: (other: string, share: string) => ` Added to Splits: ${other}'s share is ${share}.`,
  updated: (shop: string, date: string, amount: string, changes: string[]) =>
    `${shop} was already in Entries (${date}, ${amount}). Added ${changes.join(", ")}. Its amount, date and wallet stay as they were.`,
  preview: "Preview: nothing was saved.",
  unchanged: (shop: string) => `${shop} is already in Entries with these details. Nothing changed.`,
  completedTap: (shop: string, amount: string, wallet: string) =>
    `Finished the Apple Pay payment that was waiting for its details: ${shop}, ${amount} on ${wallet}.`,
  // One sentence of what happened; who paid and how Monies Map knows is also
  // its own field (`payer`). "card" is the card that made the payer theirs.
  splitOnly: (payer: string, shop: string, amount: string, other: string, share: string, cash = false, card: string | null = null) =>
    `${payer} paid ${shop}, ${amount}${card ? ` with ${card}, ${payer}'s card` : ""}. Added to Splits: ${other}'s share is ${share}. ${cash ? "It was paid in cash, so no statement will bring it." : `${payer}'s own card statement brings the payment itself.`}`,
  nothingToRecord: (payer: string, shop: string, card: string | null = null, cash = false) =>
    `${payer} paid ${shop}${card ? ` with ${card}, ${payer}'s card,` : ""} and it was all ${payer}'s own, so there is nothing to record now${cash ? "." : `. It comes in with ${payer}'s statement.`}`,
  needsLookSeveral: (count: number) => `Not saved: it could be any of ${count} entries already there. Pick the right one in Monies Map, or send it again once that is sorted.`,
  needsLookWeak: (description: string) => `Not saved: it may be ${description}, already in Entries, but the amounts are not close enough to be sure.`,
  needsLookBareTap: (count: number) => count === 1
    ? "Not saved: an Apple Pay payment with no details is waiting, but it is not clearly this one. Finish it in Entries, or say which card was used."
    : `Not saved: ${count} Apple Pay payments with no details are waiting and any could be this one. Finish the right one in Entries.`,
  needsLookTapPerson: (person: string) => `Not saved: an Apple Pay payment at this shop is waiting on ${person}'s phone, but the receipt says someone else paid.`,
  needsLookUnsure: (fields: string[]) => {
    const words = fields.map((field) => UNSURE_WORDS[field] ?? field);
    const list = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}` : words[0];
    return `Not saved: ${list} ${words.length === 1 ? "was" : "were"} marked unsure. Check the receipt and send it again.`;
  },
  needsLookCashWallet: (person: string) => `Not saved: ${person} has no cash wallet set. Choose one in Settings, Payment ways, then send it again.`,
  noRate: (currency: string, home: string) => `Not saved: no ${currency} to ${home} exchange rate could be found just now. Send it again in a few minutes.`,
  replayed: "Already sent with this id; this is the first answer. Nothing changed.",
  dayAhead: (day: string, latest: string) => `The day ${day} is after today where it was made (${latest} there), so it cannot be the receipt's day. Send the day printed on it.`,
  dayTooOld: (day: string, back: number) => `The day ${day} is more than ${back} days ago. Add a purchase that old in Monies Map itself.`,
  replayedDifferent: "This id was already used for a different purchase, so nothing changed. Give a new purchase a new id.",
  undoOtherSender: (shop: string) => `${shop}: not undone. Another app sent it; undo it there, or delete it in Monies Map.`,
  otherSender: (clientId: string) => `Not saved: another app already sent a purchase with the id ${clientId} for this person. Give this one its own id.`,
  resent: (shop: string, fields: string[]) => `${shop}: updated ${fields.join(", ")} from the new copy. Anything changed in Monies Map since was kept.`,
  resentNothing: (shop: string) => `${shop}: nothing to change from the new copy.`,
  resendUndone: "This purchase was undone in Monies Map, so a resend does not bring it back. Send it under a new id if it should be saved.",
  resendSplitOnly: "This purchase is a Splits expense on its own; a resend does not change it. Change it on Splits, or undo it and send it under a new id.",
  removedInMoniesMap: (shop: string) => `${shop} was removed in Monies Map, so a resend does not bring it back. Send it under a new id if it should be saved.`,
  refused: (message: string) => message
};

export const INTAKE_FLAG_MESSAGES = {
  walletNotCertain: (wallet: string) => `Wallet not certain: saved on ${wallet}. Change it in Entries if the card was another.`,
  categoryOther: (said: string) => said
    ? `No category called "${said}", so it is in Other.`
    : "No category was given and none is usual for this shop, so it is in Other.",
  itemsDontAddUp: "The items do not add up to the total, so only the total was kept (and no split by item).",
  timeWithoutZone: "A time without a time zone was left out.",
  tripNotFound: (trip: string) => `Trip not found: ${trip}. It is on no trip; no trip was made. Add createTrip to make it, or make it in Monies Map.`,
  tripUnclear: "Two trips cover this day, so it is on neither. Put it on one in Monies Map, or name the trip with senderTripId.",
  payerFromCard: (card: string, owner: string) => `${card} is ${owner}'s card, so the payment counts as ${owner}'s (Splits follows the card).`,
  tripNotLinked: (id: string) => `No trip is linked as ${id}. It is on no trip; start the trip first.`,
  alreadyOnSplits: "It was already on Splits, so its split was left as it was.",
  chargedOtherCurrency: (currency: string) => `The charged amount is in ${currency}, not the wallet's currency, so the day's rate was used instead.`,
  unsureWallet: "The card was marked unsure.",
  unsureCategory: "The category was marked unsure, so it is in Other.",
  linkNotAllowed: (origin: string) => `The link to ${origin} was not kept: that address is not on the list in Settings, "Apps that may link back".`,
  linkNoList: "The link was not kept: no address is on the list in Settings, \"Apps that may link back\".",
  tripLinkNeedsTrip: "The trip's link was not kept: the purchase is on no trip."
};

// ---- Making a trip for the purchases ------------------------------------------

export interface IntakeCreateTrip {
  name: string;
  startDay: string;
  endDay: string;
  ownSplitsGroup: boolean;
}

// The longest trip the instruction may make: a long holiday, not a year.
export const CREATE_TRIP_MAX_DAYS = 120;

/**
 * A trip name a sender gives becomes a visible trip and Splits group name,
 * so one that looks like an address, an email, a key or a number (a card
 * number spaced out too) is refused.
 */
export function tripNameLooksSecret(name: string) {
  const normalized = name.normalize("NFKC");
  return /:\/\/|www\.|@|=|\d{8,}|[A-Za-z0-9_-]{24,}/i.test(normalized) || containsCardNumber(normalized) || (normalized.match(/\d/g) ?? []).length > 12;
}

/**
 * The request's optional `createTrip` (DOMAIN.md "Assistant Intake", "Trip
 * and group"): a trip the sender asks Monies Map to make once, with its own
 * Splits group when asked. A name that looks like an address, an email, a
 * key or a long number is refused, so nothing secret becomes a visible name.
 */
export function readCreateTrip(raw: unknown): IntakeCreateTrip | null | string {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return "createTrip must be { \"name\", \"startDay\", \"endDay\", \"ownSplitsGroup\" }.";
  const value = raw as Record<string, unknown>;
  const name = text(value.name, 60);
  if (!name) return "createTrip needs a name of at most 60 characters.";
  if (tripNameLooksSecret(name)) return "createTrip's name looks like an address, a key or a number. Give it a plain name, like \"Spring trip\".";
  const startDay = typeof value.startDay === "string" && DAY.test(value.startDay) ? value.startDay : "";
  const endDay = value.endDay === undefined || value.endDay === null || value.endDay === "" ? startDay : typeof value.endDay === "string" && DAY.test(value.endDay) ? value.endDay : "";
  if (!startDay || !endDay || endDay < startDay) return "createTrip needs startDay (and optional endDay, not before it) as YYYY-MM-DD.";
  const span = Math.round((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${startDay}T00:00:00Z`)) / 86_400_000);
  if (!(span <= CREATE_TRIP_MAX_DAYS)) return `createTrip may cover at most ${CREATE_TRIP_MAX_DAYS} days.`;
  if (value.ownSplitsGroup !== undefined && typeof value.ownSplitsGroup !== "boolean") return "createTrip's ownSplitsGroup must be true or false.";
  return { name, startDay, endDay, ownSplitsGroup: value.ownSplitsGroup === true };
}

export const INTAKE_TRIP_MESSAGES = {
  created: (name: string, group: boolean) => `Made the trip ${name}${group ? " with its own Splits group of the same name" : ""}.`,
  wouldCreate: (name: string, group: boolean) => `Would make the trip ${name}${group ? " with its own Splits group of the same name" : ""}.`,
  reused: (name: string, group: string | null) => `The trip ${name} is already there${group ? ` and follows the Splits group ${group}` : " and follows no Splits group"}; the purchases go on it.`,
  overlaps: (name: string, other: string) => `Did not make ${name}: ${other} already covers some of those days. Name ${other} on the purchases, or change its days in Monies Map.`,
  removedEmpty: (name: string) => `Took the trip ${name} away again: none of the purchases was saved onto it.`
};

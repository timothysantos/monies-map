// Purchases from another app (DOMAIN.md "Assistant Intake"; README for the
// assistant in assistant-intake/; docs/audits/assistant-intake.md):
//
// - POST /api/intake/purchases        up to 20 purchases an outside assistant read
// - POST /api/intake/purchases/undo   reverses purchases by client id or batch
// - GET  /api/settings/assistant-keys, POST …/create, …/revoke, …/origins (Settings, behind Access)
//
// The two intake paths are on the Shortcut Worker (outside Cloudflare
// Access, POST only, each answering only to an assistant key). Monies Map
// makes no AI call here and spends no allowance: the assistant read the
// receipt; this route checks, matches and saves, deterministically, through
// the existing commands. Each purchase is all-or-nothing. A purchase that
// does not check out, or could be two things, is never guessed: it is
// refused (nothing kept) or kept as "needs a look" (nothing saved). No key,
// body, photo or card number is logged.

import { createEntryRecord, deleteEntryRecord } from "../domain/app-repository-entry-commands";
import { createSplitExpenseRecord } from "../domain/app-repository-splits";
import {
  applyIntakeEntryUpdate,
  AssistantIntakeRefusedError,
  buildIntakeRecordStatements,
  buildIntakeTripLinkStatement,
  buildSourceLinkStatement,
  countIntakeToday,
  createAssistantKey,
  ensureAssistantIntakeTables,
  findAssistantKey,
  listAssistantKeys,
  loadIntakeRecords,
  loadIntakeRecordsByBatch,
  loadSourceOrigins,
  planSourceLink,
  recordIntakeOutcome,
  revokeAssistantKey,
  saveSourceOrigins,
  touchAssistantKey,
  undoIntakePurchase,
  type AssistantKeyRecord,
  INTAKE_LOOK_CANDIDATES_KEPT,
  type IntakeLookWhy,
  type IntakeRecordInput,
  type IntakeRecordRow,
  type IntakeUndo,
  applyIntakeResend,
  buildIntakeTripCreatedStatement,
  loadIntakeStatus,
  loadIntakeTripCreated,
  loadIntakeTripTotals,
  loadIntakeTripLinks,
  unlinkIntakeTrip,
  removeEmptyIntakeTrip,
  sameSender
} from "../domain/app-repository-assistant-intake";
import { loadOpenSplitOwed } from "../domain/app-repository-splits";
import { saveTripEvent, TripEventRefusedError } from "../domain/app-repository-trip-events";
import { dryRunDatabase } from "./dry-run-database";
import { loadShortcutAccountReferences, loadShortcutConnectionRecords, selectShortcutAccount, shortcutConnectionPriorityIds } from "../domain/app-repository-shortcuts";
import { loadTripEvents } from "../domain/app-repository-trip-events";
import { DEFAULT_HOUSEHOLD_ID } from "../domain/app-repository-constants";
import {
  ASSISTANT_INTAKE_BARE_TAP_MINUTES,
  ASSISTANT_INTAKE_MAX_BODY_BYTES,
  ASSISTANT_INTAKE_PATH,
  ASSISTANT_INTAKE_PATHS,
  ASSISTANT_INTAKE_STATUS_PATH,
  ASSISTANT_INTAKE_PURCHASES_PER_DAY,
  ASSISTANT_INTAKE_REQUEST_MAX_AGE_MS,
  ASSISTANT_INTAKE_REQUESTS_PER_MINUTE,
  ASSISTANT_INTAKE_UNDO_PATH,
  ASSISTANT_INTAKE_LIMITS,
  ASSISTANT_INTAKE_MAX_STATUS_IDS,
  ASSISTANT_INTAKE_PREVIEW_PATH,
  ASSISTANT_INTAKE_PREVIEWS_PER_MINUTE,
  ASSISTANT_INTAKE_CONTRACT,
  ASSISTANT_INTAKE_TRIPS_PATH
} from "../domain/assistant-intake-config";
import {
  INTAKE_FLAG_MESSAGES,
  INTAKE_RESULT_MESSAGES,
  intakeItemNoteLines,
  intakeShares,
  matchCategoryWord,
  matchIntakePerson,
  moneyText,
  purchaseInstant,
  readIntakeItems,
  readCreateTrip,
  readIntakeRequest,
  readSourceOrigins,
  INTAKE_TRIP_MESSAGES,
  latestPurchaseDay,
  type IntakeCreateTrip,
  type IntakePerson,
  type IntakePurchase,
  type IntakeReadPurchase,
  type IntakeSourceLink
} from "../domain/assistant-intake";
import { convertForeignAmount, describeForeignAmount, FxRateUnavailableError } from "../domain/foreign-currency";
import { loadReceiptMatchFacts } from "../domain/receipt-match-projection";
import { chooseReceiptMatch, noteWithReceipt, receiptNoteLines, type ReceiptMatchEntryFact, type ReceiptMatchTapFact } from "../domain/receipt-match";
import { tripEventNameKey } from "../domain/trip-events";
import { HOME_CURRENCY } from "../domain/trip-event-suggestions";
import { isPassThroughWalletName } from "../domain/wallet-pass-through-config";
import { PAYMENT_WAYS_SETTINGS_KEY, parseStoredPaymentWays } from "../domain/payment-ways";
import { splitPayerForEntry } from "../domain/split-payer";
import { ASK_CATCH_ALL_CATEGORIES } from "../domain/ask-habits";
import { isoDateInAppTimeZone } from "../lib/app-calendar";
import { entryTimeInAppTimeZone } from "../lib/entry-time";
import { buildShortcutAppUrl } from "./shortcut-gateway";
import { json } from "./json";
import { readBodyBytes, readJsonObject, RequestBodyTooLargeError, SMALL_JSON_MAX_BYTES } from "./limited-body";
import type { AccountDto } from "../types/dto";

export { ASSISTANT_INTAKE_PATH, ASSISTANT_INTAKE_UNDO_PATH };

export interface AssistantIntakeEnv {
  DB: D1Database;
  FX_RATES_OFFLINE?: string;
  SHORTCUT_APP_ORIGIN?: string;
  SHORTCUT_PUBLIC_ENDPOINT?: string;
}

export const ASSISTANT_KEY_PATHS = {
  list: "/api/settings/assistant-keys",
  create: "/api/settings/assistant-keys/create",
  revoke: "/api/settings/assistant-keys/revoke",
  origins: "/api/settings/assistant-keys/origins",
  unpair: "/api/settings/assistant-keys/unpair"
} as const;

export function isAssistantIntakePath(pathname: string) {
  return (ASSISTANT_INTAKE_PATHS as readonly string[]).includes(pathname);
}

export function isAssistantKeySettingsPath(pathname: string) {
  return Object.values(ASSISTANT_KEY_PATHS).includes(pathname as never);
}

export const INTAKE_AUTH_MESSAGES = {
  noKey: "Send the person's assistant key as Authorization: Bearer <key>.",
  wrongKey: "This key is not recognised, or it was stopped in Settings.",
  noNonce: "Send X-Monies-Nonce (a new random value each request) and X-Monies-Timestamp (now, in milliseconds).",
  expired: "This request is too old or its clock is wrong. Send it again with the time now.",
  replayed: "This request was already received. Send a new one with a new nonce.",
  tooFast: `At most ${ASSISTANT_INTAKE_REQUESTS_PER_MINUTE} requests a minute. Wait a minute and send again.`,
  tooFastPreview: `At most ${ASSISTANT_INTAKE_PREVIEWS_PER_MINUTE} previews a minute. Wait a minute and preview again.`,
  previewFlag: `To see what would happen without saving, send to ${ASSISTANT_INTAKE_PREVIEW_PATH}. This address saves.`,
  daily: (sent: number) => `This key has sent ${sent} purchases in the last day; the most is ${ASSISTANT_INTAKE_PURCHASES_PER_DAY}. Send the rest tomorrow.`,
  tooLarge: "The request is too large. Send fewer purchases at once, and never photos.",
  notJsonType: "Send JSON (Content-Type: application/json). Photos and files are not accepted here.",
  failed: "Monies Map could not save these just now. Nothing was half-saved; send them again."
};

import { answer, RETRY_AFTER_OUTAGE_SECONDS, secondsUntilDayFrees, unavailableAnswer, unknownField } from "./assistant-intake-answer";

// No exchange rate just now: rates are fetched again within minutes.
const NO_RATE_RETRY_SECONDS = 600;
import { handleIntakeTrips } from "./assistant-intake-trips";

function readKey(request: Request) {
  return request.headers.get("Authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1]?.trim()
    || request.headers.get("X-Monies-Assistant-Key")?.trim()
    || "";
}

// The key, a fresh nonce and time, and the per-minute limit: the request's
// right to be read at all. The nonce table is the Shortcut's own.
async function authenticate(request: Request, env: AssistantIntakeEnv, now: number, preview = false): Promise<{ ok: true; key: AssistantKeyRecord } | { ok: false; response: Response }> {
  const keyText = readKey(request);
  if (!keyText) return { ok: false, response: answer(401, { ok: false, code: "key", field: "Authorization", error: INTAKE_AUTH_MESSAGES.noKey }) };
  const key = await findAssistantKey(env.DB, keyText);
  if (!key) return { ok: false, response: answer(401, { ok: false, code: "key", field: "Authorization", error: INTAKE_AUTH_MESSAGES.wrongKey }) };
  const nonce = request.headers.get("X-Monies-Nonce")?.trim() ?? "";
  const stamp = Number(request.headers.get("X-Monies-Timestamp")?.trim());
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(nonce) || !Number.isFinite(stamp)) {
    return { ok: false, response: answer(400, { ok: false, code: "nonce", field: "X-Monies-Nonce", error: INTAKE_AUTH_MESSAGES.noNonce }) };
  }
  if (Math.abs(now - stamp) > ASSISTANT_INTAKE_REQUEST_MAX_AGE_MS) {
    return { ok: false, response: answer(401, { ok: false, code: "timestamp", field: "X-Monies-Timestamp", error: INTAKE_AUTH_MESSAGES.expired }) };
  }
  const limited = await consumeRequestLimit(env, key, nonce, preview);
  return limited ? { ok: false, response: limited } : { ok: true, key };
}

/**
 * The per-minute limit and the one-use nonce, for a keyed request and for a
 * call through a service binding alike (src/intake-entrypoint.ts, which
 * passes a fresh nonce of its own). A refusal, or null to go on.
 */
export async function consumeRequestLimit(env: AssistantIntakeEnv, key: AssistantKeyRecord, nonce: string, preview: boolean): Promise<Response | null> {
  // A preview counts against its own small limit, never a send's.
  const scope = `${preview ? "intake-preview" : "intake"}:${key.id}`;
  const perMinute = preview ? ASSISTANT_INTAKE_PREVIEWS_PER_MINUTE : ASSISTANT_INTAKE_REQUESTS_PER_MINUTE;
  const recent = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM shortcut_request_nonces WHERE scope = ? AND created_at >= datetime('now', '-60 seconds')")
    .bind(scope)
    .first<{ n: number }>();
  if (Number(recent?.n ?? 0) >= perMinute) {
    return answer(429, { ok: false, code: "per_minute", error: preview ? INTAKE_AUTH_MESSAGES.tooFastPreview : INTAKE_AUTH_MESSAGES.tooFast, retry: "later", retryAfterSeconds: 60 });
  }
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM shortcut_request_nonces WHERE created_at < datetime('now', '-24 hours')"),
      env.DB.prepare("INSERT INTO shortcut_request_nonces (nonce, scope) VALUES (?, ?)").bind(`intake:${nonce}`, scope)
    ]);
  } catch {
    return answer(409, { ok: false, code: "replayed", field: "X-Monies-Nonce", error: INTAKE_AUTH_MESSAGES.replayed });
  }
  return null;
}

async function readBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    return { ok: false, response: answer(415, { ok: false, code: "content_type", field: "Content-Type", error: INTAKE_AUTH_MESSAGES.notJsonType }) };
  }
  try {
    const bytes = await readBodyBytes(request, ASSISTANT_INTAKE_MAX_BODY_BYTES);
    try {
      return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
    } catch {
      return { ok: true, body: null };
    }
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return { ok: false, response: answer(413, { ok: false, code: "too_large", field: "body", error: INTAKE_AUTH_MESSAGES.tooLarge }) };
    }
    throw error;
  }
}

// ---- The household facts one request reads once ----------------------------------

interface IntakeFacts {
  people: [IntakePerson, IntakePerson] | null;
  allPeople: IntakePerson[];
  categories: Array<{ id: string; name: string }>;
  accounts: AccountDto[];
  last4: Map<string, string>;
  connections: Awaited<ReturnType<typeof loadShortcutConnectionRecords>>;
  trips: Awaited<ReturnType<typeof loadTripEvents>>["tripEvents"];
  splitGroupCurrency: Map<string, string>;
  splitGroupNames: Map<string, string>;
  tripLinks: Map<string, string>;
  cashAccountByPerson: Map<string, string>;
  origins: string[];
  today: string;
}

async function loadIntakeFacts(db: D1Database, now: Date, key: AssistantKeyRecord): Promise<IntakeFacts> {
  const [peopleRows, categoryRows, accounts, last4Rows, connections, trips, groups, paymentWays, origins, tripLinks] = await Promise.all([
    db.prepare("SELECT id, display_name FROM people WHERE household_id = ? AND is_active = 1 ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, created_at, id")
      .bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; display_name: string }>(),
    db.prepare("SELECT id, name FROM categories WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; name: string }>(),
    loadShortcutAccountReferences(db),
    db.prepare("SELECT id, last4 FROM accounts WHERE household_id = ? AND is_active = 1 AND last4 IS NOT NULL AND last4 <> ''").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; last4: string }>(),
    loadShortcutConnectionRecords(db),
    loadTripEvents(db),
    db.prepare("SELECT id, currency, group_name FROM split_groups WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; currency: string | null; group_name: string }>(),
    db.prepare("SELECT value_json FROM app_settings WHERE key = ?").bind(PAYMENT_WAYS_SETTINGS_KEY).first<{ value_json: string }>().catch(() => null),
    loadSourceOrigins(db),
    loadIntakeTripLinks(db)
  ]);
  const allPeople = peopleRows.results.map((row) => ({ id: row.id, name: row.display_name }));
  const stored = parseStoredPaymentWays(paymentWays?.value_json);
  const cashAccountByPerson = new Map<string, string>();
  for (const [personId, way] of Object.entries(stored.people)) {
    const account = accounts.find((candidate) => candidate.id === way.cashAccountId && candidate.isActive && candidate.kind === "cash");
    if (account) cashAccountByPerson.set(personId, account.id);
  }
  return {
    people: allPeople.length >= 2 ? [allPeople[0], allPeople[1]] : null,
    allPeople,
    categories: categoryRows.results,
    accounts,
    last4: new Map(last4Rows.results.map((row) => [row.id, String(row.last4)])),
    connections,
    trips: trips.tripEvents,
    splitGroupCurrency: new Map(groups.results.map((row) => [row.id, String(row.currency ?? HOME_CURRENCY).toUpperCase()])),
    splitGroupNames: new Map(groups.results.map((row) => [row.id, row.group_name])),
    // Only the trips this sender linked: another app's ids are not this one's.
    tripLinks: new Map(tripLinks.filter((link) => sameSender(link, key)).map((link) => [link.senderTripId, link.tripEventId])),
    cashAccountByPerson,
    origins,
    today: isoDateInAppTimeZone(now)
  };
}

// ---- One purchase ---------------------------------------------------------------------

type Flag = { code: string; message: string };

export type IntakeResult = {
  clientId: string;
  outcome: "saved" | "updated" | "already_there" | "finished_waiting_payment" | "added_to_splits" | "nothing_to_record" | "needs_a_look" | "removed_in_monies_map" | "refused";
  message: string;
  entryId?: string;
  splitExpenseId?: string;
  link?: string;
  flags?: Flag[];
  candidates?: Array<{ kind: "entry" | "tap"; id: string; description: string; date: string; amount: string | null; link: string }>;
  replayed?: boolean;
  field?: string;
  // Who paid and how Monies Map knows: said in the purchase, the card's one
  // owner, the sender's own person, or the Apple Pay phone it was tapped on.
  payer?: { person: string; from: "said" | "card" | "sender" | "apple_pay" };
  // On a refusal: whether the same purchase can work later.
  retry?: "never" | "later";
  retryAfterSeconds?: number;
  // A resend: what was not changed because Monies Map has it otherwise now.
  kept?: Array<{ field: string; reason: string }>;
  // The amount in the wallet's (or Splits group's) currency, and each
  // person's share to the cent.
  // Decimal numbers as printed (JPY 1280, SGD 11.43), never minor units.
  amount?: { amount: number; currency: string };
  shares?: Array<{ person: string; amount: number; currency: string }>;
  preview?: true;
};

function shareMap(people: [IntakePerson, IntakePerson], shares: ReturnType<typeof intakeShares>, payerId: string, amountMinor: number): Record<string, number> {
  return shares.kind === "shares"
    ? { [people[0].id]: shares.firstMinor, [people[1].id]: shares.secondMinor }
    : { [payerId]: amountMinor };
}

// The app keeps every amount as hundredths, yen too (JPY 1,280 is 128000);
// the contract speaks decimal numbers as printed.
export function decimalAmount(minor: number) {
  return Math.round(minor) / 100;
}

function sharesList(people: IntakePerson[], map: Record<string, number>, currency: string) {
  return people.filter((person) => map[person.id] !== undefined).map((person) => ({ person: person.name, amount: decimalAmount(map[person.id]), currency }));
}

interface Context {
  env: AssistantIntakeEnv;
  request: Request;
  key: AssistantKeyRecord;
  facts: IntakeFacts;
  batchId: string;
  now: Date;
  // A preview: env.DB reads for real and writes nothing (dry-run-database.ts).
  preview: boolean;
  // What each purchase does to Splits and to its trip, for the balances.
  effects: IntakeEffect[];
}

// One purchase's effect: on a Splits group (the payer, each one's share) and
// on a trip's totals in the home currency (what each paid, each one's share).
interface IntakeEffect {
  group?: { groupId: string | null; currency: string; payerId: string; shares: Record<string, number> };
  trip?: { tripId: string; paid: Record<string, number>; share: Record<string, number> };
}

// A trip a preview would make: it stands in for the real one in the facts
// and the balances, and is never passed to a command.
const PREVIEW_TRIP_ID = "trip-preview-new";
const PREVIEW_GROUP_ID = "split-group-preview-new";
const realGroupId = (groupId: string | null) => (groupId === PREVIEW_GROUP_ID ? null : groupId);

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function entryLink(ctx: Context, entryId: string, date: string) {
  const url = buildShortcutAppUrl("/entries", ctx.request.url, ctx.env.SHORTCUT_APP_ORIGIN);
  url.searchParams.set("editing_entry", entryId);
  url.searchParams.set("month", date.slice(0, 7));
  return url.toString();
}

function pageLink(ctx: Context, pathname: string, month?: string) {
  const url = buildShortcutAppUrl(pathname, ctx.request.url, ctx.env.SHORTCUT_APP_ORIGIN);
  if (month) url.searchParams.set("month", month);
  return url.toString();
}

// A purchase not saved. `retry` says whether the same purchase can work
// later (`later`: no exchange rate just now, Monies Map briefly failing) or
// only once it is changed (`never`, with the field to change when there is
// one). docs/audits/assistant-intake.md "Refusals and retry".
function refused(clientId: string, message: string, field?: string): IntakeResult {
  return { clientId, outcome: "refused", message, ...(field ? { field } : {}), retry: "never" };
}

// Notes that talk about what was saved (its category, its card, its trip,
// its items) are left off a purchase that saved nothing, so its answer never
// contradicts itself.
const SAVED_ONLY_FLAGS = new Set(["category_other", "wallet_not_certain", "items_dont_add_up", "trip_not_found", "trip_not_linked", "trip_unclear", "charged_other_currency", "already_on_splits"]);
export function coherentFlags(outcome: IntakeResult["outcome"], flags: Flag[]) {
  const savedNothing = outcome === "needs_a_look" || outcome === "nothing_to_record" || outcome === "refused";
  return savedNothing ? flags.filter((flag) => !SAVED_ONLY_FLAGS.has(flag.code)) : flags;
}

function refusedForNow(clientId: string, message: string, retryAfterSeconds: number): IntakeResult {
  return { clientId, outcome: "refused", message, retry: "later", retryAfterSeconds };
}



// The wallet a purchase was paid from, for the person who paid, and whether
// it is sure: the one active card with that last 4 digits, a card or wallet
// named as Wallet names it (the Apple Pay Shortcut's rule, pass-through
// cards included), the person's cash wallet, or else their Default account
// order (not sure).
function resolveWallet(facts: IntakeFacts, purchase: IntakePurchase, payerId: string):
  | { ok: true; account: AccountDto; certain: boolean }
  | { ok: false; reason: "no_cash_wallet" } {
  const said = purchase.paidWith.trim();
  const active = facts.accounts.filter((account) => account.isActive);
  if (/^cash$/i.test(said)) {
    const cashId = facts.cashAccountByPerson.get(payerId);
    const account = active.find((candidate) => candidate.id === cashId);
    return account ? { ok: true, account, certain: true } : { ok: false, reason: "no_cash_wallet" };
  }
  const connection = facts.connections.find((candidate) => candidate.personId === payerId);
  const priority = connection ? shortcutConnectionPriorityIds(facts.accounts, connection) : active.map((account) => account.id);
  const foreignCurrencyAccountId = connection ? connection.stored.foreignCurrencyAccountId || connection.householdForeignCurrencyAccountId : "";
  const unknown = !said || /^unknown$/i.test(said);
  if (!unknown) {
    const last4 = /(\d{4})\D*$/.exec(said)?.[1];
    if (last4) {
      const hits = active.filter((account) => facts.last4.get(account.id) === last4);
      if (hits.length === 1) return { ok: true, account: hits[0], certain: true };
    }
    const named = selectShortcutAccount(facts.accounts, priority, { walletName: said.replace(/\s*(ending|x|•+|\*+)\s*\d{4}\s*$/i, "").trim() || said, amountCurrency: purchase.currency }, { foreignCurrencyAccountId });
    const account = named.account ? active.find((candidate) => candidate.id === named.account!.id) : undefined;
    if (account && (named.account!.resolution === "wallet_name" || (named.account!.resolution === "foreign_currency" && isPassThroughWalletName(said)))) {
      return { ok: true, account, certain: !purchase.unsure.includes("paidWith") };
    }
  }
  const fallback = selectShortcutAccount(facts.accounts, priority, { amountCurrency: purchase.currency }, { foreignCurrencyAccountId });
  const account = fallback.account ? active.find((candidate) => candidate.id === fallback.account!.id) : undefined;
  return account ? { ok: true, account, certain: false } : { ok: false, reason: "no_cash_wallet" };
}

// The entry's amount in the wallet's currency: the total itself, the charged
// amount the assistant saw, or the Foreign Currency Estimate at the day's rate.
async function amountInCurrency(ctx: Context, purchase: IntakePurchase, currency: string, flags: Flag[]) {
  if (purchase.currency === currency) return { amountMinor: purchase.totalMinor, original: null as null | { amountMinor: number; currency: string }, note: "" };
  if (purchase.charged && purchase.charged.currency === currency) {
    return {
      amountMinor: purchase.charged.amountMinor,
      original: { amountMinor: purchase.totalMinor, currency: purchase.currency },
      note: `Receipt: paid ${moneyText(purchase.totalMinor, purchase.currency)}; charged ${moneyText(purchase.charged.amountMinor, currency)}.`
    };
  }
  if (purchase.charged) flags.push({ code: "charged_other_currency", message: INTAKE_FLAG_MESSAGES.chargedOtherCurrency(purchase.charged.currency) });
  const conversion = await convertForeignAmount(ctx.env.DB, {
    amountMinor: purchase.totalMinor,
    fromCurrency: purchase.currency,
    toCurrency: currency,
    offline: ctx.env.FX_RATES_OFFLINE === "true"
  });
  return {
    amountMinor: conversion.amountMinor,
    original: { amountMinor: purchase.totalMinor, currency: purchase.currency },
    note: describeForeignAmount({ originalAmountMinor: purchase.totalMinor, originalCurrency: purchase.currency, accountCurrency: currency, conversion })
  };
}

// The household's money when no wallet is known (accounts are SGD here).
const DEFAULT_MATCH_CURRENCY = "SGD";

// A foreign receipt is compared with the ledger at the saved day rate
// (receipt-match.ts). Make sure that rate is saved before matching: with no
// rate a statement row in the home currency can never be found, and the
// purchase would be saved a second time. Best effort: offline or with every
// source down the match goes on without it.
async function warmMatchRate(ctx: Context, purchase: IntakePurchase, walletCurrency: string | null) {
  const home = (walletCurrency ?? DEFAULT_MATCH_CURRENCY).toUpperCase();
  if (purchase.currency === home) return;
  try {
    await convertForeignAmount(ctx.env.DB, { amountMinor: purchase.totalMinor, fromCurrency: purchase.currency, toCurrency: home, offline: ctx.env.FX_RATES_OFFLINE === "true" });
  } catch (error) {
    if (!(error instanceof FxRateUnavailableError)) throw error;
  }
}

// The trip: the one named, else the one open trip whose dates hold the day.
function resolveTrip(facts: IntakeFacts, purchase: IntakePurchase, date: string, flags: Flag[]): { id: string; addedBy: "person" | "suggestion"; splitGroupId: string | null } | null {
  // The sender's own id for the trip wins: a rename can never miss it.
  if (purchase.senderTripId) {
    const tripId = facts.tripLinks.get(purchase.senderTripId);
    const linked = tripId ? facts.trips.find((trip) => trip.id === tripId) : undefined;
    if (linked) return { id: linked.id, addedBy: "person", splitGroupId: linked.splitGroupId ?? null };
    flags.push({ code: "trip_not_linked", message: INTAKE_FLAG_MESSAGES.tripNotLinked(purchase.senderTripId) });
    return null;
  }
  if (purchase.trip) {
    const key = tripEventNameKey(purchase.trip);
    const named = facts.trips.filter((trip) => tripEventNameKey(trip.name) === key);
    if (named.length === 1) return { id: named[0].id, addedBy: "person", splitGroupId: named[0].splitGroupId ?? null };
    flags.push({ code: "trip_not_found", message: INTAKE_FLAG_MESSAGES.tripNotFound(purchase.trip) });
    return null;
  }
  const covering = facts.trips.filter((trip) => !trip.putAway && trip.startDate && trip.startDate <= date && (trip.endDate ?? trip.startDate) >= date);
  if (covering.length === 1) return { id: covering[0].id, addedBy: "suggestion", splitGroupId: covering[0].splitGroupId ?? null };
  if (covering.length > 1) flags.push({ code: "trip_unclear", message: INTAKE_FLAG_MESSAGES.tripUnclear });
  return null;
}

// A link is kept only when its origin is on the household's list.
function allowedLink(facts: IntakeFacts, link: IntakeSourceLink | null, flags: Flag[]): IntakeSourceLink | null {
  if (!link) return null;
  if (!facts.origins.length) {
    flags.push({ code: "link_not_kept", message: INTAKE_FLAG_MESSAGES.linkNoList });
    return null;
  }
  if (!facts.origins.includes(link.origin)) {
    flags.push({ code: "link_not_kept", message: INTAKE_FLAG_MESSAGES.linkNotAllowed(link.origin) });
    return null;
  }
  return link;
}

// The category: the shop's sure habit, then the word said, then Other (flagged).
function resolveCategory(facts: IntakeFacts, purchase: IntakePurchase, habitCategory: string | null, flags: Flag[]) {
  const names = facts.categories.map((category) => category.name);
  if (purchase.unsure.includes("category")) {
    flags.push({ code: "category_other", message: INTAKE_FLAG_MESSAGES.unsureCategory });
    return "Other";
  }
  if (habitCategory && names.includes(habitCategory)) return habitCategory;
  const named = purchase.category ? matchCategoryWord(purchase.category, names.filter((name) => !ASK_CATCH_ALL_CATEGORIES.has(name) || name === "Other")) : null;
  if (named) return named;
  flags.push({ code: "category_other", message: INTAKE_FLAG_MESSAGES.categoryOther(purchase.category) });
  return "Other";
}

type MatchDecision =
  | { kind: "none" }
  | { kind: "entry"; entry: ReceiptMatchEntryFact }
  | { kind: "tap"; tap: ReceiptMatchTapFact }
  | { kind: "look"; why: IntakeLookWhy; message: string; entries: ReceiptMatchEntryFact[]; taps: ReceiptMatchTapFact[] };

// Receipt Match's rule (receipt-match.ts), with what the intake knows more of:
// one entry is sure when its amount is the same figure (or the kept Wallet
// amount, or the charged amount the assistant saw); one that fits only at the
// day's rate is a weak match, never taken. A bare tap is taken only on the
// same card, the same day, when it is the only one there and close in time.
function decideMatch(
  purchase: IntakePurchase,
  facts: Awaited<ReturnType<typeof loadReceiptMatchFacts>>,
  noteLines: string[],
  payerId: string,
  payerStated: boolean,
  walletId: string | null,
  appTime: string | null,
  peopleNames: Map<string, string>
): MatchDecision {
  const receipt = { merchant: purchase.shop, date: purchase.day, totalMinor: purchase.totalMinor, currency: purchase.currency, noteLines, charged: purchase.charged };
  const result = chooseReceiptMatch(receipt, facts);
  if (result.kind === "none") return { kind: "none" };
  const entries = new Map(facts.entries.map((entry) => [entry.id, entry]));
  const taps = new Map(facts.taps.map((tap) => [tap.id, tap]));
  const options = result.kind === "one" ? [result.option] : result.options;
  const optionEntries = options.filter((option) => option.kind === "entry").map((option) => entries.get(option.id)!).filter(Boolean);
  const optionTaps = options.filter((option) => option.kind === "tap").map((option) => taps.get(option.id)!).filter(Boolean);
  if (optionTaps.length && optionTaps.every((tap) => !tap.merchant)) {
    // Bare taps (no shop came through).
    const fits = optionTaps.filter((tap) => tap.personId === payerId && walletId && (tap.accountId === walletId || tap.otherCurrencyAccountId === walletId)
      && (!appTime || !tap.time || Math.abs(minutes(tap.time) - minutes(appTime)) <= ASSISTANT_INTAKE_BARE_TAP_MINUTES));
    const onCard = optionTaps.filter((tap) => walletId && (tap.accountId === walletId || tap.otherCurrencyAccountId === walletId));
    if (fits.length === 1 && onCard.length === 1) return { kind: "tap", tap: fits[0] };
    return { kind: "look", why: "waiting_tap", message: INTAKE_RESULT_MESSAGES.needsLookBareTap(optionTaps.length), entries: [], taps: optionTaps };
  }
  if (result.kind === "several") {
    return { kind: "look", why: "several", message: INTAKE_RESULT_MESSAGES.needsLookSeveral(options.length), entries: optionEntries, taps: optionTaps };
  }
  if (optionTaps.length === 1) {
    const tap = optionTaps[0];
    if (payerStated && tap.personId && tap.personId !== payerId) {
      return { kind: "look", why: "waiting_tap", message: INTAKE_RESULT_MESSAGES.needsLookTapPerson(peopleNames.get(tap.personId) ?? "another person"), entries: [], taps: [tap] };
    }
    return { kind: "tap", tap };
  }
  const entry = optionEntries[0];
  const same = entry.currency === purchase.currency
    || (entry.originalCurrency === purchase.currency && Math.abs(entry.originalAmountMinor ?? 0) === purchase.totalMinor)
    || (purchase.charged && purchase.charged.currency === entry.currency && purchase.charged.amountMinor === Math.abs(entry.amountMinor));
  if (!same) {
    return { kind: "look", why: "weak", message: INTAKE_RESULT_MESSAGES.needsLookWeak(`${entry.description} on ${entry.date}`), entries: [entry], taps: [] };
  }
  return { kind: "entry", entry };
}

function minutes(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function boundNote(lines: string[]) {
  const text = lines.filter(Boolean).join("\n");
  return text.length > 2000 ? `${text.slice(0, 1999)}…` : text;
}

async function processPurchase(ctx: Context, read: IntakeReadPurchase, previous: IntakeRecordRow | undefined): Promise<IntakeResult> {
  if (!read.ok) return refused(read.clientId, read.refusal.message, read.refusal.field);
  const purchase = read.purchase;
  const { facts, key } = ctx;
  if (previous && !sameSender({ keyId: previous.key_id, personId: key.personId }, key)) {
    return refused(purchase.clientId, INTAKE_RESULT_MESSAGES.otherSender(purchase.clientId), "clientId");
  }
  if (previous) {
    const first = JSON.parse(previous.result_json) as IntakeResult;
    if (previous.content_hash === read.contentHash) {
      return { ...first, replayed: true, message: `${INTAKE_RESULT_MESSAGES.replayed} ${first.message}` };
    }
    if (previous.undone_at) {
      return refused(purchase.clientId, INTAKE_RESULT_MESSAGES.resendUndone, "clientId");
    }
    if (previous.outcome === "split_only") {
      return { ...first, replayed: true, message: INTAKE_RESULT_MESSAGES.resendSplitOnly, kept: [{ field: "split", reason: "kept: a Splits expense on its own is not changed by a resend" }] };
    }
  }
  if (!facts.people) return refused(purchase.clientId, "Monies Map needs two people in the household for this.", "paidBy");
  const people = facts.people;
  const flags: Flag[] = [];
  const peopleNames = new Map(facts.allPeople.map((person) => [person.id, person.name]));

  // The day, and the time on the household's clock (as Apple Pay taps are).
  const instant = purchaseInstant(purchase);
  if (purchase.time && !purchase.zone) flags.push({ code: "time_without_zone", message: INTAKE_FLAG_MESSAGES.timeWithoutZone });
  const date = instant ? isoDateInAppTimeZone(instant) : purchase.day;
  const appTime = instant ? entryTimeInAppTimeZone(instant) : null;
  // Not after today where it was made (its stated zone), never the
  // Worker's UTC date; at most a year and a bit back.
  const latest = latestPurchaseDay(purchase.zone, ctx.now, facts.today);
  if (purchase.day > latest) {
    return refused(purchase.clientId, INTAKE_RESULT_MESSAGES.dayAhead(purchase.day, latest), "day");
  }
  if (daysBetween(facts.today, date) < -ASSISTANT_INTAKE_LIMITS.daysBack) {
    return refused(purchase.clientId, INTAKE_RESULT_MESSAGES.dayTooOld(purchase.day, ASSISTANT_INTAKE_LIMITS.daysBack), "day");
  }

  // Who paid: the one named, else the wallet's one owner, else the key's person.
  const named = matchIntakePerson(purchase.paidBy, facts.allPeople, key.personId);
  if (named === "none") return refused(purchase.clientId, `${purchase.paidBy} is not in the household. Say who paid by first name, or "unknown".`, "paidBy");
  let payerId = named?.id ?? key.personId;
  // Who paid, and how Monies Map knows (a separate fact in the reply).
  let payerFrom: "said" | "card" | "sender" = named ? "said" : "sender";
  let payerCard: string | null = null;
  let wallet = resolveWallet(facts, purchase, payerId);
  if (wallet.ok && wallet.certain && wallet.account.ownerPersonId && !wallet.account.isJoint && wallet.account.ownerPersonId !== payerId) {
    // The Split Payer rule: a card with one owner is that owner's money, so
    // its owner paid, whoever held it (a second card on the account). Said
    // in the reply when the purchase named someone else.
    const card = wallet.account;
    if (named) {
      const owner = facts.allPeople.find((person) => person.id === card.ownerPersonId)?.name ?? "the other person";
      flags.push({ code: "payer_from_card", message: INTAKE_FLAG_MESSAGES.payerFromCard(card.name, owner) });
    }
    payerId = card.ownerPersonId!;
    payerFrom = "card";
    payerCard = card.name;
  }
  if (!named && wallet.ok && !wallet.certain) wallet = resolveWallet(facts, purchase, payerId);
  const payer = facts.allPeople.find((person) => person.id === payerId)!;
  if (purchase.unsure.includes("paidWith")) flags.push({ code: "wallet_not_certain", message: INTAKE_FLAG_MESSAGES.unsureWallet });

  const items = purchase.unsure.includes("items") ? { status: "unreliable" as const } : readIntakeItems(purchase);
  if (purchase.items.length && items.status !== "ok") flags.push({ code: "items_dont_add_up", message: INTAKE_FLAG_MESSAGES.itemsDontAddUp });
  const trip = resolveTrip(facts, purchase, date, flags);
  const source = allowedLink(facts, purchase.source, flags);
  let tripSource = allowedLink(facts, purchase.tripSource, flags);
  if (tripSource && !trip) {
    flags.push({ code: "link_not_kept", message: INTAKE_FLAG_MESSAGES.tripLinkNeedsTrip });
    tripSource = null;
  }

  const recordId = `intake-${crypto.randomUUID()}`;
  const recordBase = {
    id: recordId,
    personId: key.personId,
    keyId: key.id,
    batchId: ctx.batchId,
    clientId: purchase.clientId,
    contentHash: read.contentHash,
    purchaseDate: date,
    merchant: purchase.shop,
    tripEventId: trip?.id ?? null,
    written: { facts: { day: purchase.day, shop: purchase.shop, totalMinor: purchase.totalMinor, currency: purchase.currency } },
    // A purchase that saved nothing before is processed again in full.
    ...(previous && (previous.outcome === "needs_look" || previous.outcome === "nothing_to_record") ? { replacesRecordId: previous.id } : {})
  };
  // One coherent answer: a purchase that saved nothing carries no note that
  // talks as if it was saved (its category, its card, its trip).
  const withFlags = (result: IntakeResult): IntakeResult => {
    const kept = coherentFlags(result.outcome, flags);
    return kept.length ? { ...result, flags: kept } : result;
  };
  const payerFact = (personId: string, from: "said" | "card" | "sender" | "apple_pay" = payerFrom) => ({ person: peopleNames.get(personId) ?? "", from });

  // Sent again after it changed at the source: field by field, never over
  // what was changed in Monies Map since.
  if (previous && previous.content_hash !== read.contentHash && previous.entry_id) {
    try {
      return withFlags(await resendPurchase(ctx, { purchase, previous, contentHash: read.contentHash, items, trip, source, flags }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/^(Split|This group|Who paid|This entry)/.test(message)) return refused(purchase.clientId, `Not saved: ${message}`);
      console.error("Assistant intake resend failed", error instanceof Error ? error.name : "unknown");
      return refusedForNow(purchase.clientId, INTAKE_AUTH_MESSAGES.failed, RETRY_AFTER_OUTAGE_SECONDS);
    }
  }

  // Not sure enough to save: kept as needs a look, nothing saved.
  // The trip page's line needs why and which payments could be it, so a
  // short note of that is kept with the record (IntakeWritten.look).
  const look = async (message: string, why: IntakeLookWhy, candidates: IntakeResult["candidates"] = []) => {
    const result = withFlags({ clientId: purchase.clientId, outcome: "needs_a_look", message, ...(candidates.length ? { candidates } : {}) });
    const entryIds = candidates.filter((candidate) => candidate.kind === "entry").map((candidate) => candidate.id).slice(0, INTAKE_LOOK_CANDIDATES_KEPT);
    const tapId = candidates.find((candidate) => candidate.kind === "tap")?.id;
    await recordIntakeOutcome(ctx.env.DB, {
      ...recordBase,
      outcome: "needs_look",
      result,
      undo: {},
      written: { ...recordBase.written, link: source ? { label: source.label, url: source.url } : null, look: { why, count: candidates.length, ...(entryIds.length ? { entryIds } : {}), ...(tapId ? { tapId } : {}) } }
    });
    return result;
  };
  const decisive = purchase.unsure.filter((field) => ["day", "shop", "total", "currency", "charged", "paidBy", "split"].includes(field));
  if (decisive.length) return look(INTAKE_RESULT_MESSAGES.needsLookUnsure(decisive), "unsure");
  // A wallet is needed only for an entry the key's person paid; the other
  // person's own statement brings theirs.
  if (!wallet.ok && payerId === key.personId) return look(INTAKE_RESULT_MESSAGES.needsLookCashWallet(payer.name), "no_wallet");
  const walletAccount = wallet.ok ? wallet.account : null;
  if (walletAccount && wallet.ok && !wallet.certain && !purchase.unsure.includes("paidWith") && payerId === key.personId) {
    flags.push({ code: "wallet_not_certain", message: INTAKE_FLAG_MESSAGES.walletNotCertain(walletAccount.name) });
  }

  // Already in the ledger?
  const shareByItems = !purchase.split.length && purchase.items.some((item) => item.whose) && items.status === "ok";
  const itemLines = intakeItemNoteLines(purchase, items, facts.allPeople, key.personId, shareByItems);
  await warmMatchRate(ctx, purchase, walletAccount?.currency ?? null);
  const matchFacts = await loadReceiptMatchFacts(ctx.env.DB, { merchant: purchase.shop, date: purchase.day, totalMinor: purchase.totalMinor, currency: purchase.currency }, { today: facts.today, now: ctx.now.getTime() });
  const decision = decideMatch(purchase, matchFacts, [...itemLines, purchase.note].filter(Boolean), payerId, Boolean(named), walletAccount?.id ?? null, appTime, peopleNames);
  const category = resolveCategory(facts, purchase, matchFacts.habitCategory ?? null, flags);
  const categoryId = facts.categories.find((row) => row.name === category)?.id ?? null;

  if (decision.kind === "look") {
    return look(decision.message, decision.why, [
      ...decision.entries.map((entry) => ({ kind: "entry" as const, id: entry.id, description: entry.description, date: entry.date, amount: moneyText(entry.amountMinor, entry.currency), link: entryLink(ctx, entry.id, entry.date) })),
      ...decision.taps.map((tap) => ({ kind: "tap" as const, id: tap.id, description: tap.merchant || `Payment on ${tap.accountName || "a card"}${tap.time ? ` at ${tap.time}` : ""}`, date: tap.date, amount: null, link: pageLink(ctx, "/entries", tap.date.slice(0, 7)) }))
    ]);
  }

  const sharesFor = (amountMinor: number) => intakeShares(purchase, items, people, key.personId, amountMinor);

  try {
    if (decision.kind === "entry") {
      return withFlags(await updateMatchedEntry(ctx, { purchase, decision, recordBase, itemLines, categoryId, trip, source, tripSource, sharesFor, flags }));
    }

    if (decision.kind === "tap" || payerId === key.personId) {
      // A new entry: on the tap's card when it finishes a waiting tap.
      const tap = decision.kind === "tap" ? decision.tap : null;
      const tapAccount = tap ? facts.accounts.find((account) => account.id === tap.accountId) : undefined;
      const tapOther = tap?.otherCurrencyAccountId ? facts.accounts.find((account) => account.id === tap.otherCurrencyAccountId) : undefined;
      const account = tap
        ? (tapAccount && tapAccount.currency.toUpperCase() === purchase.currency ? tapAccount : tapOther ?? tapAccount ?? walletAccount)
        : walletAccount;
      if (!account) return look(INTAKE_RESULT_MESSAGES.needsLookCashWallet(payer.name), "no_wallet");
      const entryPayerId = tap?.personId ?? payerId;
      const currency = account.currency.toUpperCase();
      const amount = await amountInCurrency(ctx, purchase, currency, flags);
      const shares = sharesFor(amount.amountMinor);
      if (shares.kind === "refused") return refused(purchase.clientId, shares.message, shares.field);
      const payerShare = shares.kind === "shares" ? (entryPayerId === people[0].id ? shares.firstMinor : shares.secondMinor) : amount.amountMinor;
      const shared = shares.kind === "shares" && payerShare !== amount.amountMinor;
      const otherPerson = people.find((person) => person.id !== entryPayerId)!;
      const groupId = trip?.splitGroupId && facts.splitGroupCurrency.get(trip.splitGroupId) === currency ? trip.splitGroupId : null;
      const map = shareMap(people, shares, entryPayerId, amount.amountMinor);
      let made: IntakeResult | null = null;
      const entryDate = tap ? tap.date : date;
      const entryTime = tap ? (tap.time || null) : appTime;
      const description = tap?.merchant || purchase.shop;
      const noteFixed = boundNote([amount.note, wallet.ok && !wallet.certain && !tap ? `Wallet not certain: ${account.name}` : ""]);
      const note = boundNote([noteFixed, ...itemLines, purchase.note]);
      const outcome = tap ? "completed_tap" as const : "created" as const;
      const tripLink = trip ? await planTripLink(ctx, trip.id, tripSource, recordId) : null;
      await createEntryRecord(ctx.env.DB, {
        date: entryDate,
        description,
        accountId: account.id,
        categoryName: category,
        amountMinor: amount.amountMinor,
        originalAmountMinor: amount.original?.amountMinor,
        originalCurrency: amount.original?.currency,
        entryType: "expense",
        ownershipType: shared ? "shared" : "direct",
        ownerName: peopleNames.get(entryPayerId),
        note: note || undefined,
        ...(shared && shares.kind === "shares" ? { splitAmountMinor: shares.firstMinor, splitGroupId: realGroupId(groupId) } : {}),
        externalReference: `receipt:${recordId}`,
        time: entryTime
      }, (entryId) => {
        const amountText = amount.original
          ? `${moneyText(amount.original.amountMinor, amount.original.currency)} (${moneyText(amount.amountMinor, currency)})`
          : moneyText(amount.amountMinor, currency);
        const message = tap
          ? INTAKE_RESULT_MESSAGES.completedTap(description, amountText, account.name)
          : INTAKE_RESULT_MESSAGES.saved(description, amountText, account.name)
            + (shared && shares.kind === "shares" ? INTAKE_RESULT_MESSAGES.savedShared(otherPerson.name, moneyText(amount.amountMinor - payerShare, currency)) : "");
        const result = withFlags({
          clientId: purchase.clientId,
          outcome: tap ? "finished_waiting_payment" : "saved",
          message,
          entryId,
          link: entryLink(ctx, entryId, entryDate),
          amount: { amount: decimalAmount(amount.amountMinor), currency },
          shares: sharesList(people, map, currency),
          payer: payerFact(entryPayerId, tap?.personId ? "apple_pay" : payerFrom)
        });
        made = result;
        const undo: IntakeUndo = { entryId, ...(tap ? { tapId: tap.id } : {}), links: [] };
        const statements: D1PreparedStatement[] = [];
        if (tap) statements.push(...tapCompletedStatements(ctx.env.DB, tap.id, entryId, ctx.now.toISOString()));
        if (trip) statements.push(buildIntakeTripLinkStatement(ctx.env.DB, entryId, trip.id, trip.addedBy));
        if (source) {
          statements.push(buildSourceLinkStatement(ctx.env.DB, "entry", entryId, source, recordId));
          undo.links!.push({ kind: "entry", id: entryId, before: null });
        }
        if (tripLink) {
          statements.push(tripLink.statement);
          undo.links!.push(tripLink.undo);
        }
        statements.push(...buildIntakeRecordStatements(ctx.env.DB, {
          ...recordBase,
          outcome,
          entryId,
          result,
          undo,
          written: {
            ...recordBase.written,
            note: note || null,
            noteMode: "created",
            noteBase: noteFixed,
            categoryId,
            split: shared && shares.kind === "shares" ? { payerId: entryPayerId, firstMinor: shares.firstMinor, groupId } : null,
            tripEventId: trip?.id ?? null,
            link: source ? { label: source.label, url: source.url } : null
          }
        }));
        return statements;
      });
      if (shared) ctx.effects.push({ group: { groupId, currency, payerId: entryPayerId, shares: map } });
      if (trip && currency === HOME_CURRENCY) {
        ctx.effects.push({ trip: { tripId: trip.id, paid: { [entryPayerId]: amount.amountMinor }, share: map } });
      }
      if (made) return made;
      const record = (await loadIntakeRecords(ctx.env.DB, key.personId, [purchase.clientId])).get(purchase.clientId);
      return record ? JSON.parse(record.result_json) as IntakeResult : refusedForNow(purchase.clientId, INTAKE_AUTH_MESSAGES.failed, RETRY_AFTER_OUTAGE_SECONDS);
    }

    // Paid by the other person, nothing in the ledger yet.
    const splitCurrency = trip?.splitGroupId && facts.splitGroupCurrency.get(trip.splitGroupId) === purchase.currency ? purchase.currency : HOME_CURRENCY;
    const groupId = trip?.splitGroupId && facts.splitGroupCurrency.get(trip.splitGroupId) === splitCurrency ? trip.splitGroupId : null;
    const amount = await amountInCurrency(ctx, purchase, splitCurrency, flags);
    const shares = sharesFor(amount.amountMinor);
    if (shares.kind === "refused") return refused(purchase.clientId, shares.message, shares.field);
    const payerShare = shares.kind === "shares" ? (payerId === people[0].id ? shares.firstMinor : shares.secondMinor) : amount.amountMinor;
    if (payerShare === amount.amountMinor) {
      const result = withFlags({ clientId: purchase.clientId, outcome: "nothing_to_record", message: INTAKE_RESULT_MESSAGES.nothingToRecord(payer.name, purchase.shop, payerCard, /^cash$/i.test(purchase.paidWith.trim())), payer: payerFact(payerId) });
      await recordIntakeOutcome(ctx.env.DB, { ...recordBase, outcome: "nothing_to_record", result, undo: {} });
      return result;
    }
    const other = people.find((person) => person.id !== payerId)!;
    const cash = /^cash$/i.test(purchase.paidWith.trim());
    let saved: IntakeResult | null = null;
    const map = shareMap(people, shares, payerId, amount.amountMinor);
    await createSplitExpenseRecord(ctx.env.DB, {
      groupId: realGroupId(groupId),
      date,
      description: purchase.shop,
      categoryName: category,
      payerPersonName: payer.name,
      amountMinor: amount.amountMinor,
      note: boundNote([amount.note, ...itemLines, purchase.note]) || undefined,
      currency: splitCurrency,
      paymentMethod: cash ? "cash" : "card",
      paymentStatus: cash ? "recorded" : "awaiting_statement",
      splitAmountMinor: shares.kind === "shares" ? shares.firstMinor : undefined
    }, (splitExpenseId) => {
      const result = withFlags({
        clientId: purchase.clientId,
        outcome: "added_to_splits",
        message: INTAKE_RESULT_MESSAGES.splitOnly(payer.name, purchase.shop, moneyText(amount.amountMinor, splitCurrency), other.name, moneyText(amount.amountMinor - payerShare, splitCurrency), cash, payerCard),
        payer: payerFact(payerId),
        splitExpenseId,
        link: pageLink(ctx, "/splits", date.slice(0, 7)),
        amount: { amount: decimalAmount(amount.amountMinor), currency: splitCurrency },
        shares: sharesList(people, map, splitCurrency)
      });
      saved = result;
      const undo: IntakeUndo = { splitExpenseId, links: [] };
      const statements: D1PreparedStatement[] = [];
      if (source) {
        statements.push(buildSourceLinkStatement(ctx.env.DB, "split_expense", splitExpenseId, source, recordId));
        undo.links!.push({ kind: "split_expense", id: splitExpenseId, before: null });
      }
      statements.push(...buildIntakeRecordStatements(ctx.env.DB, { ...recordBase, outcome: "split_only", splitExpenseId, result, undo }));
      return statements;
    });
    ctx.effects.push({ group: { groupId, currency: splitCurrency, payerId, shares: map } });
    return saved!;
  } catch (error) {
    if (error instanceof FxRateUnavailableError) {
      return refusedForNow(purchase.clientId, INTAKE_RESULT_MESSAGES.noRate(purchase.currency, (walletAccount?.currency ?? HOME_CURRENCY).toUpperCase()), NO_RATE_RETRY_SECONDS);
    }
    // Lost a race with the same client id: the first answer stands.
    const record = (await loadIntakeRecords(ctx.env.DB, key.personId, [purchase.clientId]).catch(() => new Map<string, IntakeRecordRow>())).get(purchase.clientId);
    if (record) return { ...(JSON.parse(record.result_json) as IntakeResult), replayed: true };
    const message = error instanceof Error ? error.message : "";
    if (/^(Unknown|Split|This group|Who paid|This entry)/.test(message)) return refused(purchase.clientId, `Not saved: ${message}`);
    console.error("Assistant intake purchase failed", error instanceof Error ? error.name : "unknown");
    return refusedForNow(purchase.clientId, INTAKE_AUTH_MESSAGES.failed, RETRY_AFTER_OUTAGE_SECONDS);
  }
}

// A purchase sent again under its id after it changed at the source.
async function resendPurchase(ctx: Context, input: {
  purchase: IntakePurchase;
  previous: IntakeRecordRow;
  contentHash: string;
  items: ReturnType<typeof readIntakeItems> | { status: "unreliable" };
  trip: { id: string; addedBy: "person" | "suggestion"; splitGroupId: string | null } | null;
  source: IntakeSourceLink | null;
  flags: Flag[];
}): Promise<IntakeResult> {
  const { purchase, previous } = input;
  const facts = ctx.facts;
  const db = ctx.env.DB;
  const people = facts.people!;
  const entry = await db
    .prepare("SELECT id, amount_minor, currency, original_currency, transaction_date, description FROM transactions WHERE household_id = ? AND id = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, previous.entry_id)
    .first<{ id: string; amount_minor: number; currency: string; original_currency: string | null; transaction_date: string; description: string }>();
  if (!entry) {
    return { clientId: purchase.clientId, outcome: "removed_in_monies_map", message: INTAKE_RESULT_MESSAGES.removedInMoniesMap(previous.merchant) };
  }
  const written = JSON.parse(previous.written_json || "{}") as { noteMode?: "created" | "matched"; noteBase?: string };
  const shareByItems = !purchase.split.length && purchase.items.some((item) => item.whose) && input.items.status === "ok";
  const itemLines = intakeItemNoteLines(purchase, input.items as ReturnType<typeof readIntakeItems>, facts.allPeople, ctx.key.personId, shareByItems);
  const note = written.noteMode === "matched"
    ? noteWithReceipt(written.noteBase ?? "", receiptNoteLines({ merchant: purchase.shop, date: purchase.day, totalMinor: purchase.totalMinor, currency: purchase.currency, noteLines: [...itemLines, purchase.note].filter(Boolean) }, { currency: entry.currency, originalCurrency: entry.original_currency }))
    : boundNote([written.noteBase ?? "", ...itemLines, purchase.note]);
  const habit = (await loadReceiptMatchFacts(db, { merchant: purchase.shop, date: purchase.day, totalMinor: purchase.totalMinor, currency: purchase.currency }, { today: facts.today, now: ctx.now.getTime() })).habitCategory ?? null;
  const category = resolveCategory(facts, purchase, habit, input.flags);
  const categoryId = facts.categories.find((row) => row.name === category)?.id ?? null;
  const amountMinor = Math.abs(Number(entry.amount_minor));
  const shares = intakeShares(purchase, input.items as ReturnType<typeof readIntakeItems>, people, ctx.key.personId, amountMinor);
  if (shares.kind === "refused") return refused(purchase.clientId, shares.message, shares.field);
  const owner = await db.prepare("SELECT COALESCE(CASE WHEN a.is_joint = 1 THEN t.owner_person_id END, a.owner_person_id, t.owner_person_id) AS payer FROM transactions AS t INNER JOIN accounts AS a ON a.id = t.account_id WHERE t.id = ?").bind(entry.id).first<{ payer: string | null }>();
  const payerShare = shares.kind === "shares" ? (owner?.payer === people[0].id ? shares.firstMinor : shares.secondMinor) : amountMinor;
  const groupId = input.trip?.splitGroupId && facts.splitGroupCurrency.get(input.trip.splitGroupId) === entry.currency.toUpperCase() ? input.trip.splitGroupId : null;
  const link = entryLink(ctx, entry.id, entry.transaction_date);
  const words: Record<string, string> = { note: "the note", category: "the category", trip: "the trip", split: "the split", link: "the link to the receipt" };
  const applied = await applyIntakeResend(db, {
    record: previous,
    contentHash: input.contentHash,
    firstPersonId: people[0].id,
    want: {
      note,
      categoryId,
      split: shares.kind === "shares" && payerShare !== amountMinor ? { firstMinor: shares.firstMinor, groupId } : null,
      tripEventId: input.trip?.id ?? null,
      tripAddedBy: input.trip?.addedBy ?? "person",
      link: input.source,
      facts: { day: purchase.day, shop: purchase.shop, totalMinor: purchase.totalMinor, currency: purchase.currency }
    },
    result: (outcome) => outcome.kind === "applied" ? resendResult(purchase.clientId, entry, outcome, link, words, input.flags) : {}
  });
  if (applied.kind === "removed") {
    return { clientId: purchase.clientId, outcome: "removed_in_monies_map", message: INTAKE_RESULT_MESSAGES.removedInMoniesMap(previous.merchant) };
  }
  return resendResult(purchase.clientId, entry, applied, link, words, input.flags);
}

function resendResult(clientId: string, entry: { id: string; description: string; transaction_date: string }, applied: { changed: string[]; kept: Array<{ field: string; reason: string }> }, link: string, words: Record<string, string>, flags: Flag[]): IntakeResult {
  return {
    clientId,
    outcome: applied.changed.length ? "updated" : "already_there",
    message: applied.changed.length
      ? INTAKE_RESULT_MESSAGES.resent(entry.description, applied.changed.map((field) => words[field] ?? field))
      : INTAKE_RESULT_MESSAGES.resentNothing(entry.description),
    entryId: entry.id,
    link,
    ...(applied.kept.length ? { kept: applied.kept } : {}),
    ...(flags.length ? { flags } : {})
  };
}

async function planTripLink(ctx: Context, tripId: string, link: IntakeSourceLink | null, recordId: string) {
  return link ? planSourceLink(ctx.env.DB, "trip", tripId, link, recordId) : null;
}

// The waiting tap's completion, as the Shortcut's own path writes it
// (waiting-tap-statements.ts), in the entry's batch.
function tapCompletedStatements(db: D1Database, tapId: string, entryId: string, now: string) {
  return [
    db
      .prepare("UPDATE waiting_taps SET status = 'completed', completed_by = 'app', entry_id = ?, resolved_at = ? WHERE household_id = ? AND id = ? AND status = 'waiting'")
      .bind(entryId, now, DEFAULT_HOUSEHOLD_ID, tapId),
    db
      .prepare("INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail) VALUES (?, ?, 'waiting_tap', ?, 'waiting_tap_completed', ?)")
      .bind(`audit-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, tapId, `A tap waiting for its amount was completed by a receipt an assistant sent (${entryId}).`)
  ];
}

async function updateMatchedEntry(ctx: Context, input: {
  purchase: IntakePurchase;
  decision: { kind: "entry"; entry: ReceiptMatchEntryFact };
  recordBase: Omit<IntakeRecordInput, "outcome" | "undo" | "result" | "entryId">;
  itemLines: string[];
  categoryId: string | null;
  trip: { id: string; addedBy: "person" | "suggestion"; splitGroupId: string | null } | null;
  source: IntakeSourceLink | null;
  tripSource: IntakeSourceLink | null;
  sharesFor: (amountMinor: number) => ReturnType<typeof intakeShares>;
  flags: Flag[];
}): Promise<IntakeResult> {
  const { purchase, decision } = input;
  const db = ctx.env.DB;
  const fact = decision.entry;
  const row = await db
    .prepare(`
      SELECT t.id, t.note, t.category_id, t.owner_person_id, t.amount_minor, t.currency, t.transaction_date, t.description,
        a.owner_person_id AS account_owner_person_id, a.is_joint, a.account_kind,
        EXISTS (SELECT 1 FROM trip_event_entries WHERE transaction_id = t.id) AS on_trip,
        EXISTS (SELECT 1 FROM split_expenses WHERE linked_transaction_id = t.id AND deleted_at IS NULL) AS on_splits
      FROM transactions AS t INNER JOIN accounts AS a ON a.id = t.account_id
      WHERE t.household_id = ? AND t.id = ?
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, fact.id)
    .first<{ id: string; note: string | null; category_id: string | null; owner_person_id: string | null; amount_minor: number; currency: string; transaction_date: string; description: string; account_owner_person_id: string | null; is_joint: number; account_kind: "bank" | "credit_card" | "loan" | "cash" | "investment"; on_trip: number; on_splits: number }>();
  if (!row) return refusedForNow(purchase.clientId, INTAKE_AUTH_MESSAGES.failed, RETRY_AFTER_OUTAGE_SECONDS);
  const amountMinor = Math.abs(Number(row.amount_minor));
  const shares = input.sharesFor(amountMinor);
  if (shares.kind === "refused") return refused(purchase.clientId, shares.message, shares.field);
  const payerId = splitPayerForEntry({ entryOwnerPersonId: row.owner_person_id, walletOwnerPersonId: row.account_owner_person_id, walletIsJoint: Boolean(row.is_joint) }).payerPersonId;
  const people = ctx.facts.people!;
  const payerShare = shares.kind === "shares" ? (payerId === people[0].id ? shares.firstMinor : shares.secondMinor) : amountMinor;
  const shared = shares.kind === "shares" && payerShare !== amountMinor;
  if (shared && Number(row.on_splits)) input.flags.push({ code: "already_on_splits", message: INTAKE_FLAG_MESSAGES.alreadyOnSplits });
  const lines = receiptNoteLines({ merchant: purchase.shop, date: purchase.day, totalMinor: purchase.totalMinor, currency: purchase.currency, noteLines: [...input.itemLines, purchase.note].filter(Boolean) }, { currency: row.currency, originalCurrency: fact.originalCurrency });
  const note = noteWithReceipt(row.note ?? "", lines);
  const category = ctx.facts.categories.find((item) => item.id === row.category_id)?.name ?? "Other";
  const categoryId = ASK_CATCH_ALL_CATEGORIES.has(category) && input.categoryId && ctx.facts.categories.find((item) => item.id === input.categoryId)?.name !== "Other" ? input.categoryId : null;
  const groupId = input.trip?.splitGroupId && ctx.facts.splitGroupCurrency.get(input.trip.splitGroupId) === row.currency.toUpperCase() ? input.trip.splitGroupId : null;
  const amountText = moneyText(amountMinor, row.currency);
  const link = entryLink(ctx, row.id, row.transaction_date);
  const pending: IntakeResult = { clientId: purchase.clientId, outcome: "updated", message: "", entryId: row.id, link };
  const map = shareMap(people, shares, payerId ?? "", amountMinor);
  // The answer is worked out from what changed and kept with the record in
  // the update's own batch.
  const words: Record<string, string> = { note: "the receipt's lines to its note", category: "its category", trip: "it to the trip", split: "it to Splits", link: "a link to the receipt" };
  const finishResult = (outcome: string, changes: string[]): IntakeResult => {
    const result: IntakeResult = outcome === "unchanged"
      ? { ...pending, outcome: "already_there", message: INTAKE_RESULT_MESSAGES.unchanged(row.description) }
      : { ...pending, message: INTAKE_RESULT_MESSAGES.updated(row.description, row.transaction_date, amountText, changes.map((change) => words[change] ?? change)) };
    const withMoney: IntakeResult = { ...result, amount: { amount: decimalAmount(amountMinor), currency: row.currency.toUpperCase() }, ...(shared ? { shares: sharesList(people, map, row.currency.toUpperCase()) } : {}) };
    return input.flags.length ? { ...withMoney, flags: input.flags } : withMoney;
  };
  const applied = await applyIntakeEntryUpdate(db, {
    record: { ...input.recordBase, result: pending },
    entry: {
      id: row.id,
      date: row.transaction_date,
      description: row.description,
      amountMinor,
      currency: row.currency,
      note: row.note ?? "",
      categoryId: row.category_id,
      payerPersonId: payerId,
      accountKind: row.account_kind,
      onTrip: Boolean(Number(row.on_trip)),
      onSplits: Boolean(Number(row.on_splits))
    },
    note,
    categoryId,
    tripEventId: input.trip?.id ?? null,
    tripAddedBy: input.trip?.addedBy ?? "person",
    split: shared && shares.kind === "shares" ? { firstMinor: shares.firstMinor, splitGroupId: realGroupId(groupId) } : null,
    source: input.source,
    tripSource: input.tripSource,
    finishResult
  });
  if (applied.changes.includes("split") && payerId) {
    ctx.effects.push({ group: { groupId, currency: row.currency.toUpperCase(), payerId, shares: map } });
  }
  if (applied.changes.includes("trip") && input.trip && payerId && row.currency.toUpperCase() === HOME_CURRENCY) {
    const onSplitsBefore = Boolean(Number(row.on_splits));
    ctx.effects.push({ trip: { tripId: input.trip.id, paid: { [payerId]: amountMinor }, share: applied.changes.includes("split") || !onSplitsBefore ? map : {} } });
  }
  return applied.result as IntakeResult;
}

// ---- The routes --------------------------------------------------------------------------

export async function handleAssistantIntake(request: Request, env: AssistantIntakeEnv): Promise<Response> {
  const now = new Date();
  const url = new URL(request.url);
  const preview = url.pathname === ASSISTANT_INTAKE_PREVIEW_PATH;
  try {
    await ensureAssistantIntakeTables(env.DB);
    const auth = await authenticate(request, env, now.getTime(), preview);
    if (!auth.ok) return auth.response;
    return await handleAuthenticatedIntake(request, env, auth.key);
  } catch (error) {
    console.error("Assistant intake failed", error instanceof Error ? error.name : "unknown");
    return unavailableAnswer();
  }
}

/**
 * Everything after the caller is known: the keyed HTTP route and a call
 * through a service binding (src/intake-entrypoint.ts) both come here, so
 * validation, limits, idempotency and audit are one code path.
 */
export async function handleAuthenticatedIntake(request: Request, env: AssistantIntakeEnv, key: AssistantKeyRecord): Promise<Response> {
  const now = new Date();
  const url = new URL(request.url);
  const preview = url.pathname === ASSISTANT_INTAKE_PREVIEW_PATH;
  const body = await readBody(request);
  if (!body.ok) return body.response;

  if (url.pathname === ASSISTANT_INTAKE_TRIPS_PATH) {
    return handleIntakeTrips(env, key, body.body, request);
  }
  const fieldsSent = body.body && typeof body.body === "object" && !Array.isArray(body.body) ? body.body as Record<string, unknown> : {};
  const known = url.pathname === ASSISTANT_INTAKE_UNDO_PATH ? ASSISTANT_INTAKE_CONTRACT.fields.undo
    : url.pathname === ASSISTANT_INTAKE_STATUS_PATH ? ASSISTANT_INTAKE_CONTRACT.fields.status
      : preview ? ASSISTANT_INTAKE_CONTRACT.fields.preview : [...ASSISTANT_INTAKE_CONTRACT.fields.send, "preview"];
  const unknown = unknownField(fieldsSent, known);
  if (unknown) {
    return answer(400, { ok: false, code: "unknown_field", field: unknown, error: `This server does not know the field "${unknown}", so nothing was done. Its contract is in "contract".` });
  }
  if (url.pathname === ASSISTANT_INTAKE_UNDO_PATH) {
    return handleUndo(env, key, body.body);
  }
  if (url.pathname === ASSISTANT_INTAKE_STATUS_PATH) {
    return handleStatus(env, request, key, body.body);
  }

  const bodyObject = body.body && typeof body.body === "object" ? body.body as Record<string, unknown> : {};
  // "preview": true on the saving address is refused rather than saved: a
  // sender that meant a preview must never write by mistake.
  if (!preview && bodyObject.preview !== undefined) {
    return answer(400, { ok: false, code: "preview_flag", field: "preview", error: INTAKE_AUTH_MESSAGES.previewFlag });
  }
  const createTrip = readCreateTrip(bodyObject.createTrip);
  if (typeof createTrip === "string") return answer(400, { ok: false, code: "create_trip", field: "createTrip", error: createTrip });
  const { preview: _preview, createTrip: _createTrip, ...purchasesBody } = bodyObject;
  const read = await readIntakeRequest(purchasesBody);
  if (!read.ok) return answer(read.status, { ok: false, code: read.code, field: read.code === "not_json" || read.code === "photo" ? "body" : "purchases", error: read.error });
  const clientIds = read.purchases.map((item) => (item.ok ? item.purchase.clientId : "")).filter(Boolean);
  const [previous, today] = await Promise.all([loadIntakeRecords(env.DB, key.personId, clientIds), preview ? Promise.resolve({ count: 0, oldest: null }) : countIntakeToday(env.DB, key.id)]);
  const sentToday = today.count;
  const oldestToday = today.oldest;
  const fresh = read.purchases.filter((item) => item.ok && !previous.has(item.purchase.clientId)).length;
  if (!preview && sentToday + fresh > ASSISTANT_INTAKE_PURCHASES_PER_DAY) {
    return answer(429, { ok: false, code: "daily", error: INTAKE_AUTH_MESSAGES.daily(sentToday), retry: "later", retryAfterSeconds: secondsUntilDayFrees(oldestToday, now) });
  }
  if (!preview) await touchAssistantKey(env.DB, key.id);
  const runEnv = preview ? { ...env, DB: dryRunDatabase(env.DB) } : env;
  const facts = await loadIntakeFacts(runEnv.DB, now, key);
  const ctx: Context = { env: runEnv, request, key, facts, batchId: `intake-batch-${crypto.randomUUID()}`, now, preview, effects: [] };
  const trip = createTrip ? await makeRequestedTrip(ctx, createTrip) : null;
  const results: IntakeResult[] = [];
  // One after another: a later purchase can match an entry an earlier one made.
  for (const item of read.purchases) {
    const result = await processPurchase(ctx, item, item.ok ? previous.get(item.purchase.clientId) : undefined);
    results.push(preview ? previewResult(result) : result);
  }
  // A trip this request made that nothing went on is taken away again.
  if (trip?.outcome === "created" && !preview && !ctx.effects.some((effect) => effect.trip?.tripId === trip.tripEventId) && !results.some((result) => result.outcome === "added_to_splits" || result.outcome === "needs_a_look")) {
    const removed = await removeEmptyIntakeTrip(env.DB, { batchId: ctx.batchId, tripEventId: trip.tripEventId, splitGroupId: trip.splitGroupId });
    if (removed.removed) {
      trip.outcome = "removed";
      trip.message = INTAKE_TRIP_MESSAGES.removedEmpty(trip.name);
    }
  }
  const balances = await buildBalances(ctx, preview);
  return answer(200, {
    ok: true,
    ...(preview ? { preview: true } : { batchId: ctx.batchId }),
    results,
    summary: summarize(results),
    ...(trip ? { createTrip: { name: trip.name, outcome: trip.outcome, message: trip.message } } : {}),
    balances
  });
}

// A preview's answer for one purchase: the same words and figures, without
// the ids a real send would have made (an existing entry keeps its own).
function previewResult(result: IntakeResult): IntakeResult {
  const made = result.outcome === "saved" || result.outcome === "finished_waiting_payment" || result.outcome === "added_to_splits";
  const { entryId, splitExpenseId: _splitExpenseId, link, ...rest } = result;
  return {
    ...rest,
    ...(made ? {} : { ...(entryId ? { entryId } : {}), ...(link ? { link } : {}) }),
    message: `${INTAKE_RESULT_MESSAGES.preview} ${result.message}`,
    preview: true
  };
}

type MadeTrip = { name: string; outcome: "created" | "would_create" | "reused" | "refused" | "removed"; message: string; tripEventId: string; splitGroupId: string | null };

/**
 * The request's createTrip: honoured only when no trip has that name
 * (case-insensitive, trimmed) and no open trip covers those days. A name
 * already there is reused. Made through the trip command, with its own
 * Splits group in the same batch when asked, and the request's record of it.
 * A preview only says it would, and stands a placeholder in for it.
 */
async function makeRequestedTrip(ctx: Context, request: IntakeCreateTrip): Promise<MadeTrip> {
  const { facts } = ctx;
  const key = tripEventNameKey(request.name);
  const named = facts.trips.find((trip) => tripEventNameKey(trip.name) === key);
  if (named) {
    const groupName = named.splitGroupId ? named.splitGroupName ?? (await ctx.env.DB.prepare("SELECT group_name FROM split_groups WHERE household_id = ? AND id = ?").bind(DEFAULT_HOUSEHOLD_ID, named.splitGroupId).first<{ group_name: string }>())?.group_name ?? null : null;
    return { name: named.name, outcome: "reused", message: INTAKE_TRIP_MESSAGES.reused(named.name, groupName), tripEventId: named.id, splitGroupId: named.splitGroupId ?? null };
  }
  const overlap = facts.trips.find((trip) => !trip.putAway && trip.startDate && (trip.endDate ?? trip.startDate) >= request.startDay && trip.startDate <= request.endDay);
  if (overlap) {
    return { name: request.name, outcome: "refused", message: INTAKE_TRIP_MESSAGES.overlaps(request.name, overlap.name), tripEventId: "", splitGroupId: null };
  }
  if (ctx.preview) {
    facts.trips.push({ id: PREVIEW_TRIP_ID, name: request.name, iconKey: "plane", startDate: request.startDay, endDate: request.endDay, ...(request.ownSplitsGroup ? { splitGroupId: PREVIEW_GROUP_ID } : {}), entryCount: 0, lastUsedAt: ctx.now.toISOString() });
    if (request.ownSplitsGroup) {
      facts.splitGroupCurrency.set(PREVIEW_GROUP_ID, HOME_CURRENCY);
      facts.splitGroupNames.set(PREVIEW_GROUP_ID, request.name);
    }
    return { name: request.name, outcome: "would_create", message: INTAKE_TRIP_MESSAGES.wouldCreate(request.name, request.ownSplitsGroup), tripEventId: PREVIEW_TRIP_ID, splitGroupId: request.ownSplitsGroup ? PREVIEW_GROUP_ID : null };
  }
  try {
    const saved = await saveTripEvent(ctx.env.DB, { name: request.name, startDate: request.startDay, endDate: request.endDay }, {
      newSplitGroup: request.ownSplitsGroup ? { name: request.name, currency: HOME_CURRENCY } : null,
      withSave: (ids) => [buildIntakeTripCreatedStatement(ctx.env.DB, { batchId: ctx.batchId, tripEventId: ids.tripEventId, splitGroupId: ids.splitGroupId, name: request.name })]
    });
    facts.trips.push(saved.tripEvent);
    if (saved.tripEvent.splitGroupId) {
      facts.splitGroupCurrency.set(saved.tripEvent.splitGroupId, HOME_CURRENCY);
      facts.splitGroupNames.set(saved.tripEvent.splitGroupId, saved.tripEvent.name);
    }
    return { name: saved.tripEvent.name, outcome: "created", message: INTAKE_TRIP_MESSAGES.created(saved.tripEvent.name, request.ownSplitsGroup), tripEventId: saved.tripEvent.id, splitGroupId: saved.tripEvent.splitGroupId ?? null };
  } catch (error) {
    if (error instanceof TripEventRefusedError) {
      return { name: request.name, outcome: "refused", message: `Did not make ${request.name}: ${error.message}`, tripEventId: "", splitGroupId: null };
    }
    throw error;
  }
}

type Balance = { owes: string; to: string; amount: number; currency: string; text: string } | { settled: true; text: string };

function balanceOf(people: [IntakePerson, IntakePerson], owedMinor: number, currency: string): Balance {
  // Positive: the first person owes the second.
  if (owedMinor === 0) return { settled: true, text: "Nobody owes anything." };
  const [debtor, creditor] = owedMinor > 0 ? [people[0], people[1]] : [people[1], people[0]];
  const amountMinor = Math.abs(owedMinor);
  return { owes: debtor.name, to: creditor.name, amount: decimalAmount(amountMinor), currency, text: `${debtor.name} owes ${creditor.name} ${moneyText(amountMinor, currency)}.` };
}

/**
 * For a sender to verify: per Splits group and per trip these purchases
 * touched, the balance between the two people and each one's paid and own
 * share in the home currency. A real send gives them as they are now (after
 * the purchases); a preview gives them now and after. Two reads, grouped in
 * SQL: the open Splits balances per group, and the trips' totals.
 */
async function buildBalances(ctx: Context, preview: boolean) {
  const people = ctx.facts.people;
  if (!people) return { groups: [], trips: [] };
  const groupIds = [...new Set(ctx.effects.filter((effect) => effect.group).map((effect) => effect.group!.groupId))];
  const tripIds = [...new Set(ctx.effects.filter((effect) => effect.trip).map((effect) => effect.trip!.tripId))];
  const realTripIds = tripIds.filter((id) => id !== PREVIEW_TRIP_ID);
  const [owed, totals] = await Promise.all([
    groupIds.length ? loadOpenSplitOwed(ctx.env.DB, { debtorId: people[0].id, creditorId: people[1].id }) : Promise.resolve([]),
    loadIntakeTripTotals(ctx.env.DB, realTripIds, HOME_CURRENCY)
  ]);
  const groupNames = ctx.facts.splitGroupNames;
  const groups = groupIds.map((groupId) => {
    const row = owed.find((item) => (item.groupId ?? null) === (groupId ?? null));
    const currency = row?.currency ?? (groupId ? ctx.facts.splitGroupCurrency.get(groupId) ?? HOME_CURRENCY : HOME_CURRENCY);
    const now = row?.owedMinor ?? 0;
    let delta = 0;
    for (const effect of ctx.effects) {
      if (!effect.group || (effect.group.groupId ?? null) !== (groupId ?? null)) continue;
      // The other person owes the payer their share.
      if (effect.group.payerId === people[1].id) delta += effect.group.shares[people[0].id] ?? 0;
      else if (effect.group.payerId === people[0].id) delta -= effect.group.shares[people[1].id] ?? 0;
    }
    const name = (groupId ? groupNames.get(groupId) : "") || row?.groupName || "";
    return {
      group: groupId ? name || "Splits group" : "Not in a group",
      currency,
      ...(preview ? { now: balanceOf(people, now, currency), after: balanceOf(people, now + delta, currency) } : { now: balanceOf(people, now, currency) })
    };
  });
  const trips = tripIds.map((tripId) => {
    const trip = ctx.facts.trips.find((item) => item.id === tripId);
    const rows = totals.filter((row) => row.trip_event_id === tripId);
    const totalsFor = (personId: string) => {
      const row = rows.find((item) => item.person_id === personId);
      return { paid: Number(row?.paid ?? 0), share: Number(row?.share ?? 0) };
    };
    return {
      trip: trip?.name ?? "",
      currency: HOME_CURRENCY,
      people: people.map((person) => {
        const now = totalsFor(person.id);
        let paid = 0;
        let share = 0;
        for (const effect of ctx.effects) {
          if (effect.trip?.tripId !== tripId) continue;
          paid += effect.trip.paid[person.id] ?? 0;
          share += effect.trip.share[person.id] ?? 0;
        }
        return preview
          ? { person: person.name, paidNow: decimalAmount(now.paid), paidAfter: decimalAmount(now.paid + paid), shareNow: decimalAmount(now.share), shareAfter: decimalAmount(now.share + share) }
          : { person: person.name, paid: decimalAmount(now.paid), share: decimalAmount(now.share) };
      })
    };
  });
  return { groups, trips };
}

const SUMMARY_WORDS: Record<IntakeResult["outcome"], string> = {
  saved: "saved",
  updated: "added to entries already there",
  already_there: "already there",
  finished_waiting_payment: "finished a waiting Apple Pay payment",
  added_to_splits: "added to Splits",
  nothing_to_record: "nothing to record",
  needs_a_look: "need a look",
  removed_in_monies_map: "removed in Monies Map",
  refused: "not saved"
};

function summarize(results: IntakeResult[]) {
  const counts = new Map<IntakeResult["outcome"], number>();
  for (const result of results) counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
  return [...counts].map(([outcome, count]) => `${count} ${SUMMARY_WORDS[outcome]}`).join(", ") + ".";
}

// What Monies Map holds now for this person's sent purchases (at most 20
// ids): saved, updated, needs a look, removed; whether the card's statement
// confirmed the amount; each share to the cent; the entry's link. Only
// those purchases' own rows.
async function handleStatus(env: AssistantIntakeEnv, request: Request, key: AssistantKeyRecord, body: unknown) {
  const value = body && typeof body === "object" ? body as { clientIds?: unknown } : {};
  const ids = value.clientIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > ASSISTANT_INTAKE_MAX_STATUS_IDS || !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 80)) {
    return answer(400, { ok: false, code: "clientIds", field: "clientIds", error: `Send { "clientIds": [ … ] } with 1 to ${ASSISTANT_INTAKE_MAX_STATUS_IDS} ids.` });
  }
  const unique = [...new Set(ids as string[])];
  const statuses = await loadIntakeStatus(env.DB, key.personId, unique);
  return answer(200, {
    ok: true,
    purchases: statuses.map(({ entryId, amountMinor, shares, ...rest }) => {
      const status = {
        ...rest,
        ...(amountMinor !== undefined ? { amount: decimalAmount(amountMinor) } : {}),
        ...(shares ? { shares: shares.map((share) => ({ person: share.person, amount: decimalAmount(share.amountMinor), currency: rest.currency ?? "" })) } : {})
      };
      if (!entryId || !status.date) return status;
      const url = buildShortcutAppUrl("/entries", request.url, env.SHORTCUT_APP_ORIGIN);
      url.searchParams.set("editing_entry", entryId);
      url.searchParams.set("month", status.date.slice(0, 7));
      return { ...status, link: url.toString() };
    })
  });
}

async function handleUndo(env: AssistantIntakeEnv, key: AssistantKeyRecord, body: unknown) {
  const value = body && typeof body === "object" ? body as { clientIds?: unknown; batchId?: unknown } : {};
  let records: IntakeRecordRow[];
  if (typeof value.batchId === "string" && /^intake-batch-[0-9a-f-]{36}$/.test(value.batchId)) {
    records = await loadIntakeRecordsByBatch(env.DB, key.personId, value.batchId);
  } else if (Array.isArray(value.clientIds) && value.clientIds.length && value.clientIds.length <= 20 && value.clientIds.every((id) => typeof id === "string" && id.length <= 80)) {
    const found = await loadIntakeRecords(env.DB, key.personId, value.clientIds as string[]);
    records = (value.clientIds as string[]).map((id) => found.get(id)).filter((row): row is IntakeRecordRow => Boolean(row));
    const missing = (value.clientIds as string[]).filter((id) => !found.has(id));
    if (missing.length && !records.length) {
      return answer(404, { ok: false, code: "not_found", field: "clientIds", error: "No purchase was sent with these ids by this person." });
    }
  } else {
    return answer(400, { ok: false, code: "clientIds", field: "clientIds", error: "Send { \"clientIds\": [ … ] } (at most 20) or { \"batchId\": \"…\" }." });
  }
  const results: Array<{ clientId: string; undone: boolean; message: string }> = [];
  // Only what this sender sent: another app's purchases are undone there, or in Monies Map.
  const mine = records.filter((record) => sameSender({ keyId: record.key_id, personId: key.personId }, key));
  for (const record of records) {
    if (!mine.includes(record)) results.push({ clientId: record.client_id, undone: false, message: INTAKE_RESULT_MESSAGES.undoOtherSender(record.merchant) });
  }
  records = mine;
  for (const record of records) {
    try {
      const undone = await undoIntakePurchase(env.DB, record, (entryId, withDelete) => deleteEntryRecord(env.DB, { entryId, withLinkedSplit: true }, withDelete));
      results.push(undone.undone
        ? { clientId: record.client_id, undone: true, message: undone.detail === "already_gone" ? `${record.merchant}: undone (it had already been removed).` : undone.kept.length ? `${record.merchant}: undone, but its ${undone.kept.join(" and ")} changed since and stayed.` : `${record.merchant}: undone.` }
        : { clientId: record.client_id, undone: false, message: `${record.merchant}: ${undone.reason}` });
    } catch (error) {
      results.push({ clientId: record.client_id, undone: false, message: `${record.merchant}: ${error instanceof Error ? error.message : "could not be undone."}` });
    }
  }
  if (typeof value.batchId === "string" && records.length) {
    const made = await loadIntakeTripCreated(env.DB, value.batchId);
    if (made) {
      const removed = await removeEmptyIntakeTrip(env.DB, { batchId: value.batchId, tripEventId: made.tripEventId, splitGroupId: made.splitGroupId });
      if (removed.removed) results.push({ clientId: "", undone: true, message: INTAKE_TRIP_MESSAGES.removedEmpty(made.name) });
    }
  }
  return answer(200, { ok: true, results });
}

// Settings (behind Access and the cross-site guard): the keys and the
// addresses receipts may link to. The key list never carries a key.
export async function handleAssistantKeySettings(request: Request, env: AssistantIntakeEnv, url: URL): Promise<Response | null> {
  if (!isAssistantKeySettingsPath(url.pathname)) return null;
  await ensureAssistantIntakeTables(env.DB);
  const endpoint = new URL(ASSISTANT_INTAKE_PATH, env.SHORTCUT_PUBLIC_ENDPOINT?.trim() || request.url).toString();
  if (url.pathname === ASSISTANT_KEY_PATHS.list && request.method === "GET") {
    const [list, origins, links, trips] = await Promise.all([listAssistantKeys(env.DB), loadSourceOrigins(env.DB), loadIntakeTripLinks(env.DB), loadTripEvents(env.DB)]);
    // Trips another app linked by its own id, with the trip's name now.
    const pairedTrips = links.map((link) => ({ senderTripId: link.senderTripId, tripId: link.tripEventId, name: trips.tripEvents.find((trip) => trip.id === link.tripEventId)?.name ?? link.writtenName }));
    return answer(200, { ok: true, endpoint, ...list, origins, pairedTrips });
  }
  if (request.method !== "POST") return answer(405, { ok: false, error: "This route only answers POST." });
  let body: Partial<{ personId: unknown; name: unknown; keyId: unknown; origins: unknown; senderTripId: unknown }>;
  try {
    body = await readJsonObject(request, SMALL_JSON_MAX_BYTES);
  } catch {
    return answer(413, { ok: false, error: "Request is too large." });
  }
  try {
    if (url.pathname === ASSISTANT_KEY_PATHS.create) {
      const made = await createAssistantKey(env.DB, { personId: String(body.personId ?? ""), name: String(body.name ?? "") });
      return answer(200, { ok: true, endpoint, ...made });
    }
    if (url.pathname === ASSISTANT_KEY_PATHS.unpair) {
      const senderTripId = typeof (body as { senderTripId?: unknown }).senderTripId === "string" ? (body as { senderTripId: string }).senderTripId : "";
      if (!senderTripId) return answer(400, { ok: false, error: "Choose a linked trip." });
      return answer(200, { ok: true, ...(await unlinkIntakeTrip(env.DB, senderTripId)) });
    }
    if (url.pathname === ASSISTANT_KEY_PATHS.revoke) {
      return answer(200, { ok: true, ...(await revokeAssistantKey(env.DB, { keyId: String(body.keyId ?? "") })) });
    }
    const origins = readSourceOrigins(body.origins);
    if (typeof origins === "string") return answer(400, { ok: false, error: origins });
    return answer(200, { ok: true, ...(await saveSourceOrigins(env.DB, origins)) });
  } catch (error) {
    if (error instanceof AssistantIntakeRefusedError) return answer(400, { ok: false, error: error.message });
    console.error("Assistant key settings failed", error instanceof Error ? error.name : "unknown");
    return answer(500, { ok: false, error: "Monies Map could not save this. Try again." });
  }
}

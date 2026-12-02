// Storage and commands for purchases from another app (DOMAIN.md "Assistant
// Key", "Assistant Intake", "Source Link"; docs/audits/assistant-intake.md).
//
// - Keys: made in Settings, shown once, kept only as a SHA-256, named,
//   revocable, with the time last used. A key is one person's, in one
//   household.
// - Purchase records: one row per purchase the app kept an answer for, so a
//   client id sent again returns the first answer and changes nothing, and
//   Undo knows exactly what to reverse.
// - Source links: where an entry, Splits expense or trip came from.
//
// Every command is all-or-nothing (docs/code-spec.md "Persistence Atomicity
// Contract"): reads and checks first, then its writes, the purchase record,
// one audit event and the month refresh markers in one db.batch(). The
// tables are additive and created on first use (ensureAssistantIntakeTables),
// never on a page read; every reader tolerates them missing.

import { buildAuditEventStatement } from "./app-repository-audit";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import { buildLinkedSplitCategoryFollowStatements } from "./linked-split-category";
import { buildMonthlySnapshotRefreshMarkers, refreshMonthlySnapshotsAfterWrite } from "./app-repository-snapshots";
import { buildLinkedSplitArchiveStatements, buildLinkedSplitUpsertStatements, buildSplitExpenseArchiveStatements } from "./app-repository-splits";
import { ensureAppSettingsTable } from "./app-settings-table";
import { ASSISTANT_KEY_PREFIX, ASSISTANT_KEYS_PER_PERSON, ASSISTANT_INTAKE_LIMITS } from "./assistant-intake-config";
import type { IntakeSourceLink } from "./assistant-intake";

export const ASSISTANT_SOURCE_ORIGINS_KEY = "assistant_source_origins";
const AUDIT_ENTITY = "assistant_intake";

const TABLES = [
  `CREATE TABLE IF NOT EXISTS assistant_keys (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK (length(name) <= 40),
    key_hash TEXT NOT NULL UNIQUE,
    key_hint TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TEXT,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_keys_household_person
    ON assistant_keys (household_id, person_id, revoked_at)`,
  `CREATE TABLE IF NOT EXISTS assistant_intake_purchases (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,
    client_id TEXT NOT NULL CHECK (length(client_id) <= 80),
    content_hash TEXT NOT NULL,
    purchase_date TEXT NOT NULL,
    merchant TEXT NOT NULL CHECK (length(merchant) <= 120),
    outcome TEXT NOT NULL CHECK (outcome IN (
      'created', 'updated', 'unchanged', 'completed_tap', 'split_only', 'nothing_to_record', 'needs_look'
    )),
    entry_id TEXT,
    split_expense_id TEXT,
    trip_event_id TEXT,
    result_json TEXT NOT NULL,
    undo_json TEXT NOT NULL DEFAULT '{}',
    written_json TEXT NOT NULL DEFAULT '{}',
    received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    undone_at TEXT,
    UNIQUE (household_id, person_id, client_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_intake_purchases_key_time
    ON assistant_intake_purchases (key_id, received_at)`,
  `CREATE INDEX IF NOT EXISTS idx_assistant_intake_purchases_trip
    ON assistant_intake_purchases (household_id, trip_event_id, outcome)`,
  `CREATE TABLE IF NOT EXISTS source_links (
    household_id TEXT NOT NULL,
    entity_kind TEXT NOT NULL CHECK (entity_kind IN ('entry', 'split_expense', 'trip')),
    entity_id TEXT NOT NULL,
    label TEXT NOT NULL CHECK (length(label) <= 40),
    url TEXT NOT NULL CHECK (length(url) <= 300 AND substr(url, 1, 8) = 'https://'),
    intake_purchase_id TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (household_id, entity_kind, entity_id)
  )`
];

TABLES.push(`CREATE TABLE IF NOT EXISTS intake_trip_links (
    household_id TEXT NOT NULL,
    sender_trip_id TEXT NOT NULL CHECK (length(sender_trip_id) <= 80),
    trip_event_id TEXT NOT NULL,
    split_group_id TEXT,
    group_made INTEGER NOT NULL DEFAULT 0,
    written_name TEXT NOT NULL,
    key_id TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    written_start_day TEXT,
    written_end_day TEXT,
    written_group_name TEXT,
    PRIMARY KEY (household_id, sender_trip_id)
  )`, `CREATE UNIQUE INDEX IF NOT EXISTS idx_intake_trip_links_trip
    ON intake_trip_links (household_id, trip_event_id)`);

/**
 * The days a sender last wrote on a trip (contract 4, the `dates`
 * operation) are two columns added after the table first shipped. A table
 * made before has them added here, once, on the first trip operation; the
 * purchase path never reads them, so it never waits on this.
 */
export async function ensureIntakeTripLinkDateColumns(db: D1Database) {
  try {
    await db.prepare("SELECT written_start_day, written_end_day, written_group_name FROM intake_trip_links LIMIT 0").all();
  } catch {
    for (const column of ["written_start_day", "written_end_day", "written_group_name"]) {
      await db.prepare(`ALTER TABLE intake_trip_links ADD COLUMN ${column} TEXT`).run().catch(() => null);
    }
  }
}

// Who sent something (contract 4): the household's own app through the
// service binding (either person, key id `binding:<person>`) is one sender;
// a person's keys (an assistant on a computer) are another. A sender may
// change, undo or take back only what it sent itself.
export function isBindingKeyId(keyId: string) {
  return keyId.startsWith("binding:");
}

export function sameSender(sent: { keyId: string; personId: string | null }, caller: { id: string; personId: string }) {
  if (isBindingKeyId(sent.keyId)) return isBindingKeyId(caller.id);
  return !isBindingKeyId(caller.id) && sent.personId === caller.personId;
}

/** Creates the tables on first use (one batch). Only the intake and Settings key routes call it. */
export async function ensureAssistantIntakeTables(db: D1Database) {
  await db.batch(TABLES.map((sql) => db.prepare(sql)));
}

export class AssistantIntakeRefusedError extends Error {}

// ---- Keys ------------------------------------------------------------------------

export interface AssistantKeyDto {
  id: string;
  personId: string;
  personName: string;
  name: string;
  // The key's last 4 characters, so keys can be told apart.
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AssistantKeyRecord {
  id: string;
  householdId: string;
  personId: string;
  personName: string;
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function newKeyText() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const base64 = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${ASSISTANT_KEY_PREFIX}${base64}`;
}

async function activePeople(db: D1Database) {
  const result = await db
    .prepare("SELECT id, display_name FROM people WHERE household_id = ? AND is_active = 1 ORDER BY CASE role WHEN 'owner' THEN 0 ELSE 1 END, created_at, id")
    .bind(DEFAULT_HOUSEHOLD_ID)
    .all<{ id: string; display_name: string }>();
  return result.results.map((row) => ({ id: row.id, name: row.display_name }));
}

/** Settings' list: every key not stopped, newest first, with whose it is. */
export async function listAssistantKeys(db: D1Database): Promise<{ keys: AssistantKeyDto[]; people: Array<{ id: string; name: string }> }> {
  const [people, result] = await Promise.all([
    activePeople(db),
    db
      .prepare(`
        SELECT assistant_keys.id, assistant_keys.person_id, people.display_name, assistant_keys.name, assistant_keys.key_hint,
          assistant_keys.created_at, assistant_keys.last_used_at
        FROM assistant_keys
        INNER JOIN people ON people.id = assistant_keys.person_id AND people.household_id = assistant_keys.household_id
        WHERE assistant_keys.household_id = ? AND assistant_keys.revoked_at IS NULL
        ORDER BY assistant_keys.created_at DESC, assistant_keys.id
        LIMIT 50
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ id: string; person_id: string; display_name: string; name: string; key_hint: string; created_at: string; last_used_at: string | null }>()
  ]);
  return {
    people,
    keys: result.results.map((row) => ({
      id: row.id,
      personId: row.person_id,
      personName: row.display_name,
      name: row.name,
      hint: row.key_hint,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at
    }))
  };
}

/**
 * Makes a key for one person: the key itself is returned this once and only
 * its SHA-256 is kept. At most ASSISTANT_KEYS_PER_PERSON at a time.
 */
export async function createAssistantKey(db: D1Database, input: { personId: string; name: string }) {
  const name = String(input.name ?? "").replace(/\s+/g, " ").trim();
  if (!name || name.length > ASSISTANT_INTAKE_LIMITS.keyName) {
    throw new AssistantIntakeRefusedError(`Give the key a name of at most ${ASSISTANT_INTAKE_LIMITS.keyName} characters.`);
  }
  const people = await activePeople(db);
  const person = people.find((candidate) => candidate.id === input.personId);
  if (!person) throw new AssistantIntakeRefusedError("Choose a person in this household.");
  const count = await db
    .prepare("SELECT COUNT(*) AS n FROM assistant_keys WHERE household_id = ? AND person_id = ? AND revoked_at IS NULL")
    .bind(DEFAULT_HOUSEHOLD_ID, person.id)
    .first<{ n: number }>();
  if (Number(count?.n ?? 0) >= ASSISTANT_KEYS_PER_PERSON) {
    throw new AssistantIntakeRefusedError(`${person.name} already has ${ASSISTANT_KEYS_PER_PERSON} keys. Stop one first.`);
  }
  const key = newKeyText();
  const id = `assistant-key-${crypto.randomUUID()}`;
  await db.batch([
    db
      .prepare("INSERT INTO assistant_keys (id, household_id, person_id, name, key_hash, key_hint) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, DEFAULT_HOUSEHOLD_ID, person.id, name, await sha256Hex(key), key.slice(-4)),
    buildAuditEventStatement(db, {
      entityType: "settings",
      entityId: id,
      action: "assistant_key_created",
      detail: `Made an assistant key "${name}" for ${person.name}.`
    })
  ]);
  return { key, keyInfo: { id, personId: person.id, personName: person.name, name, hint: key.slice(-4), createdAt: new Date().toISOString(), lastUsedAt: null } satisfies AssistantKeyDto };
}

/** Stops a key at once. Its past sends and their Undo stay. */
export async function revokeAssistantKey(db: D1Database, input: { keyId: string }) {
  const row = await db
    .prepare("SELECT assistant_keys.id, assistant_keys.name, people.display_name FROM assistant_keys LEFT JOIN people ON people.id = assistant_keys.person_id WHERE assistant_keys.household_id = ? AND assistant_keys.id = ? AND assistant_keys.revoked_at IS NULL")
    .bind(DEFAULT_HOUSEHOLD_ID, String(input.keyId ?? ""))
    .first<{ id: string; name: string; display_name: string | null }>();
  if (!row) throw new AssistantIntakeRefusedError("That key is already stopped.");
  await db.batch([
    db.prepare("UPDATE assistant_keys SET revoked_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ? AND revoked_at IS NULL").bind(DEFAULT_HOUSEHOLD_ID, row.id),
    buildAuditEventStatement(db, {
      entityType: "settings",
      entityId: row.id,
      action: "assistant_key_revoked",
      detail: `Stopped the assistant key "${row.name}" for ${row.display_name ?? "a person"}.`
    })
  ]);
  return { revoked: true as const };
}

/**
 * The key's record when the text is a live key of an active person in this
 * household; else null. Looked up by its hash, so the key itself is never
 * compared, stored or logged.
 */
export async function findAssistantKey(db: D1Database, keyText: string): Promise<AssistantKeyRecord | null> {
  if (!keyText.startsWith(ASSISTANT_KEY_PREFIX) || keyText.length > 120) return null;
  const row = await db
    .prepare(`
      SELECT assistant_keys.id, assistant_keys.household_id, assistant_keys.person_id, people.display_name
      FROM assistant_keys
      INNER JOIN people ON people.id = assistant_keys.person_id AND people.household_id = assistant_keys.household_id AND people.is_active = 1
      WHERE assistant_keys.key_hash = ? AND assistant_keys.revoked_at IS NULL
    `)
    .bind(await sha256Hex(keyText))
    .first<{ id: string; household_id: string; person_id: string; display_name: string }>();
  if (!row || row.household_id !== DEFAULT_HOUSEHOLD_ID) return null;
  return { id: row.id, householdId: row.household_id, personId: row.person_id, personName: row.display_name };
}

export async function touchAssistantKey(db: D1Database, keyId: string) {
  await db.prepare("UPDATE assistant_keys SET last_used_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?").bind(DEFAULT_HOUSEHOLD_ID, keyId).run();
}

/** Purchases this key sent in the last day (the daily cap), the table's own count. */
export async function countIntakeToday(db: D1Database, keyId: string): Promise<{ count: number; oldest: string | null }> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n, MIN(received_at) AS oldest FROM assistant_intake_purchases WHERE key_id = ? AND received_at >= datetime('now', '-1 day')")
    .bind(keyId)
    .first<{ n: number; oldest: string | null }>();
  return { count: Number(row?.n ?? 0), oldest: row?.oldest ?? null };
}

// ---- Apps that may link back (the allowed origins) ----------------------------------

export async function loadSourceOrigins(db: D1Database): Promise<string[]> {
  await ensureAppSettingsTable(db);
  const row = await db.prepare("SELECT value_json FROM app_settings WHERE key = ?").bind(ASSISTANT_SOURCE_ORIGINS_KEY).first<{ value_json: string }>();
  try {
    const parsed = JSON.parse(row?.value_json ?? "{}") as { origins?: unknown };
    return Array.isArray(parsed.origins) ? parsed.origins.filter((origin): origin is string => typeof origin === "string" && origin.startsWith("https://")) : [];
  } catch {
    return [];
  }
}

export async function saveSourceOrigins(db: D1Database, origins: string[]) {
  await ensureAppSettingsTable(db);
  await db.batch([
    db
      .prepare(`
        INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = CURRENT_TIMESTAMP
      `)
      .bind(ASSISTANT_SOURCE_ORIGINS_KEY, JSON.stringify({ origins })),
    buildAuditEventStatement(db, {
      entityType: "settings",
      entityId: ASSISTANT_SOURCE_ORIGINS_KEY,
      action: "assistant_source_origins_saved",
      detail: `Saved ${origins.length} address${origins.length === 1 ? "" : "es"} receipts may link to.`
    })
  ]);
  return { origins };
}

// ---- Purchase records ------------------------------------------------------------------

export type IntakeOutcome = "created" | "updated" | "unchanged" | "completed_tap" | "split_only" | "nothing_to_record" | "needs_look";

export interface IntakeRecordRow {
  id: string;
  // The sender (sameSender): a resend or Undo from another sender is refused.
  key_id: string;
  client_id: string;
  content_hash: string;
  outcome: IntakeOutcome;
  entry_id: string | null;
  split_expense_id: string | null;
  trip_event_id: string | null;
  result_json: string;
  undo_json: string;
  written_json: string;
  batch_id: string;
  undone_at: string | null;
  merchant: string;
  purchase_date: string;
}

const RECORD_COLUMNS = "id, key_id, client_id, content_hash, outcome, entry_id, split_expense_id, trip_event_id, result_json, undo_json, written_json, batch_id, undone_at, merchant, purchase_date";

/** This person's earlier records for these client ids (the replay check), one read. */
export async function loadIntakeRecords(db: D1Database, personId: string, clientIds: string[]): Promise<Map<string, IntakeRecordRow>> {
  if (!clientIds.length) return new Map();
  const result = await db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM assistant_intake_purchases WHERE household_id = ? AND person_id = ? AND client_id IN (SELECT value FROM json_each(?))`)
    .bind(DEFAULT_HOUSEHOLD_ID, personId, JSON.stringify(clientIds))
    .all<IntakeRecordRow>();
  return new Map(result.results.map((row) => [row.client_id, row]));
}

export async function loadIntakeRecordsByBatch(db: D1Database, personId: string, batchId: string): Promise<IntakeRecordRow[]> {
  const result = await db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM assistant_intake_purchases WHERE household_id = ? AND person_id = ? AND batch_id = ? ORDER BY rowid LIMIT 50`)
    .bind(DEFAULT_HOUSEHOLD_ID, personId, batchId)
    .all<IntakeRecordRow>();
  return result.results;
}

export interface IntakeRecordInput {
  id: string;
  personId: string;
  keyId: string;
  batchId: string;
  clientId: string;
  contentHash: string;
  purchaseDate: string;
  merchant: string;
  outcome: IntakeOutcome;
  entryId?: string | null;
  splitExpenseId?: string | null;
  tripEventId?: string | null;
  result: Record<string, unknown>;
  undo: IntakeUndo;
  // What the intake itself wrote, field by field, so a resend changes a
  // field only while it is still exactly that.
  written?: IntakeWritten;
  // A resend of a purchase that saved nothing before (needs a look, nothing
  // to record): its old record goes in the same batch.
  replacesRecordId?: string;
}

// Why a purchase was not saved, kept for the trip page's Needs a look line:
// `several` more than one payment could be it, `weak` one could be it but
// the amounts are not close enough, `waiting_tap` an Apple Pay payment is
// waiting and it is not clearly this one, `unsure` the assistant marked a
// deciding field unsure, `no_wallet` the payer has no cash wallet.
export type IntakeLookWhy = "several" | "weak" | "waiting_tap" | "unsure" | "no_wallet";
export const INTAKE_LOOK_CANDIDATES_KEPT = 6;
export interface IntakeLook {
  why: IntakeLookWhy;
  // How many payments could be it, and the entries among them.
  count: number;
  entryIds?: string[];
  tapId?: string;
}

export interface IntakeWritten {
  // Only for a purchase kept as needs a look.
  look?: IntakeLook;
  // The purchase's bank facts as sent, which a resend never changes.
  facts?: { day: string; shop: string; totalMinor: number; currency: string };
  // The whole note the intake left, and how a resend rebuilds it: on a new
  // entry the fixed lines (the foreign amount, wallet not certain) then the
  // receipt's; on a matched entry the note before plus the receipt's.
  note?: string | null;
  noteMode?: "created" | "matched";
  noteBase?: string;
  // Only when the intake set it.
  categoryId?: string | null;
  // The split as written: who paid, the first person's share, the group.
  split?: { payerId: string; firstMinor: number; groupId: string | null } | null;
  tripEventId?: string | null;
  link?: { label: string; url: string } | null;
}

// What Undo reverses, written when the purchase is saved.
export interface IntakeUndo {
  entryId?: string;
  // A waiting tap this purchase finished: back to waiting on Undo.
  tapId?: string;
  // A matched entry: its note and category before, and what was written.
  noteBefore?: string | null;
  noteAfter?: string | null;
  categoryIdBefore?: string | null;
  categoryIdAfter?: string | null;
  months?: string[];
  // A trip this purchase put the entry on (it was on none before).
  tripEventId?: string | null;
  // A split this purchase added to an existing entry, or a Splits expense
  // it made on its own.
  linkedSplit?: boolean;
  splitExpenseId?: string | null;
  // Set when a clean-up replaced the entry this purchase made or changed with
  // a twin that stays (app-repository-assistant-intake-follow.ts): the entry
  // is now the bank's, never the intake's to delete.
  followed?: { from: string };
  // Source links written, each with the link it replaced.
  links?: Array<{ kind: SourceLinkKind; id: string; before: { label: string; url: string; intakeId: string | null } | null }>;
}

/** The purchase's record and its one audit event, for the purchase's own batch. */
export function buildIntakeRecordStatements(db: D1Database, input: IntakeRecordInput): D1PreparedStatement[] {
  return [
    ...(input.replacesRecordId
      ? [db.prepare("DELETE FROM assistant_intake_purchases WHERE household_id = ? AND id = ? AND outcome IN ('needs_look', 'nothing_to_record')").bind(DEFAULT_HOUSEHOLD_ID, input.replacesRecordId)]
      : []),
    db
      .prepare(`
        INSERT INTO assistant_intake_purchases (
          id, household_id, person_id, key_id, batch_id, client_id, content_hash, purchase_date, merchant,
          outcome, entry_id, split_expense_id, trip_event_id, result_json, undo_json, written_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        input.id, DEFAULT_HOUSEHOLD_ID, input.personId, input.keyId, input.batchId, input.clientId, input.contentHash,
        input.purchaseDate, input.merchant.slice(0, 120), input.outcome, input.entryId ?? null, input.splitExpenseId ?? null,
        input.tripEventId ?? null, JSON.stringify(input.result), JSON.stringify(input.undo), JSON.stringify(input.written ?? {})
      ),
    buildAuditEventStatement(db, {
      entityType: AUDIT_ENTITY,
      entityId: input.id,
      action: "assistant_intake_purchase",
      detail: JSON.stringify({ batchId: input.batchId, clientId: input.clientId, outcome: input.outcome, entryId: input.entryId ?? null, splitExpenseId: input.splitExpenseId ?? null, tripEventId: input.tripEventId ?? null })
    })
  ];
}

/** A purchase that changes nothing in the ledger (nothing to record, needs a look, already there): its record alone. */
export async function recordIntakeOutcome(db: D1Database, input: IntakeRecordInput) {
  await db.batch(buildIntakeRecordStatements(db, input));
}

// ---- Trips -------------------------------------------------------------------------------

/** Puts a new entry on a trip in the purchase's own batch; nothing when it is already on one. */
export function buildIntakeTripLinkStatement(db: D1Database, entryId: string, tripEventId: string, addedBy: "person" | "suggestion") {
  return db
    .prepare(`
      INSERT INTO trip_event_entries (transaction_id, trip_event_id, household_id, added_by)
      SELECT ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM trip_events WHERE id = ? AND household_id = ?)
      ON CONFLICT (transaction_id) DO NOTHING
    `)
    .bind(entryId, tripEventId, DEFAULT_HOUSEHOLD_ID, addedBy, tripEventId, DEFAULT_HOUSEHOLD_ID);
}

// ---- Source links ---------------------------------------------------------------------------

export type SourceLinkKind = "entry" | "split_expense" | "trip";

export interface SourceLinkDto {
  label: string;
  url: string;
}

async function loadLinkRow(db: D1Database, kind: SourceLinkKind, id: string) {
  try {
    return await db
      .prepare("SELECT label, url, intake_purchase_id FROM source_links WHERE household_id = ? AND entity_kind = ? AND entity_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, kind, id)
      .first<{ label: string; url: string; intake_purchase_id: string | null }>();
  } catch {
    return null;
  }
}

/**
 * The statements that write (or replace) a source link in the purchase's
 * batch, and the undo note with the link it replaced.
 */
export async function planSourceLink(db: D1Database, kind: SourceLinkKind, id: string, link: IntakeSourceLink, intakeId: string) {
  const before = await loadLinkRow(db, kind, id);
  return {
    statement: buildSourceLinkStatement(db, kind, id, link, intakeId),
    undo: { kind, id, before: before ? { label: before.label, url: before.url, intakeId: before.intake_purchase_id } : null }
  };
}

/** Writes (or replaces) one source link; for a new entry or Splits expense, which has none before. */
export function buildSourceLinkStatement(db: D1Database, kind: SourceLinkKind, id: string, link: IntakeSourceLink, intakeId: string) {
  return db
    .prepare(`
      INSERT INTO source_links (household_id, entity_kind, entity_id, label, url, intake_purchase_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT (household_id, entity_kind, entity_id) DO UPDATE SET
        label = excluded.label, url = excluded.url, intake_purchase_id = excluded.intake_purchase_id, updated_at = CURRENT_TIMESTAMP
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, kind, id, link.label, link.url, intakeId);
}

// Puts a link back as it was before this purchase, only while it is still
// the one this purchase wrote.
function buildSourceLinkUndoStatements(db: D1Database, intakeId: string, links: IntakeUndo["links"] = []) {
  return links.map((link) => link.before
    ? db
      .prepare("UPDATE source_links SET label = ?, url = ?, intake_purchase_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND entity_kind = ? AND entity_id = ? AND intake_purchase_id = ?")
      .bind(link.before.label, link.before.url, link.before.intakeId, DEFAULT_HOUSEHOLD_ID, link.kind, link.id, intakeId)
    : db
      .prepare("DELETE FROM source_links WHERE household_id = ? AND entity_kind = ? AND entity_id = ? AND intake_purchase_id = ?")
      .bind(DEFAULT_HOUSEHOLD_ID, link.kind, link.id, intakeId));
}

/** The links of these entries (and their Splits expenses, through the entry), for a screen that shows them. */
export async function loadSourceLinks(db: D1Database, kind: SourceLinkKind, ids: string[]): Promise<Map<string, SourceLinkDto>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  try {
    const result = await db
      .prepare("SELECT entity_id, label, url FROM source_links WHERE household_id = ? AND entity_kind = ? AND entity_id IN (SELECT value FROM json_each(?))")
      .bind(DEFAULT_HOUSEHOLD_ID, kind, JSON.stringify(unique))
      .all<{ entity_id: string; label: string; url: string }>();
    return new Map(result.results.map((row) => [row.entity_id, { label: row.label, url: row.url }]));
  } catch {
    return new Map();
  }
}

// ---- A matched entry -------------------------------------------------------------------------

export interface IntakeEntryUpdateInput {
  record: Omit<IntakeRecordInput, "undo" | "outcome" | "entryId">;
  entry: {
    id: string;
    date: string;
    description: string;
    amountMinor: number;
    currency: string;
    note: string;
    categoryId: string | null;
    payerPersonId: string | null;
    accountKind: "bank" | "credit_card" | "loan" | "cash" | "investment";
    onTrip: boolean;
    onSplits: boolean;
  };
  note: string;
  categoryId: string | null;
  tripEventId: string | null;
  tripAddedBy: "person" | "suggestion";
  split: { firstMinor: number; splitGroupId: string | null } | null;
  source: IntakeSourceLink | null;
  tripSource: IntakeSourceLink | null;
  // The answer as it is kept with the record, worked out from what changed,
  // so the record's answer lands in the same batch (never a second write).
  finishResult?: (outcome: IntakeOutcome, changes: string[]) => Record<string, unknown>;
}

/**
 * The receipt's lines into a matched entry's note, its category when it sat
 * in a catch-all, its trip when it was on none, its split when it was not on
 * Splits, and its source link: all with the purchase's record, one audit
 * event and the month markers in one batch. Bank facts (amount, date,
 * description, wallet) are never written, so a statement-certified entry
 * keeps them. Returns what changed.
 */
export async function applyIntakeEntryUpdate(db: D1Database, input: IntakeEntryUpdateInput) {
  const { entry } = input;
  const months = [entry.date.slice(0, 7)];
  const changes: string[] = [];
  const statements: D1PreparedStatement[] = [];
  const undo: IntakeUndo = { entryId: entry.id, months, links: [] };
  const noteChanged = input.note !== entry.note;
  const categoryChanged = Boolean(input.categoryId) && input.categoryId !== entry.categoryId;
  if (noteChanged || categoryChanged) {
    // A split already linked to the entry and still in its catch-all takes
    // the new category with it (before the entry's write it compares with).
    if (categoryChanged && input.categoryId) {
      statements.push(...buildLinkedSplitCategoryFollowStatements(db, [{ entryId: entry.id, categoryId: input.categoryId }]));
    }
    statements.push(db
      .prepare("UPDATE transactions SET note = ?, category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?")
      .bind(input.note || null, categoryChanged ? input.categoryId : entry.categoryId, DEFAULT_HOUSEHOLD_ID, entry.id));
    if (noteChanged) {
      changes.push("note");
      undo.noteBefore = entry.note || null;
      undo.noteAfter = input.note || null;
    }
    if (categoryChanged) {
      changes.push("category");
      undo.categoryIdBefore = entry.categoryId;
      undo.categoryIdAfter = input.categoryId;
    }
  }
  if (input.tripEventId && !entry.onTrip) {
    statements.push(buildIntakeTripLinkStatement(db, entry.id, input.tripEventId, input.tripAddedBy));
    undo.tripEventId = input.tripEventId;
    changes.push("trip");
  }
  if (input.split && !entry.onSplits) {
    const split = await buildLinkedSplitUpsertStatements(db, {
      entryId: entry.id,
      entry: {
        date: entry.date,
        description: entry.description,
        amountMinor: Math.abs(entry.amountMinor),
        currency: entry.currency,
        payerPersonId: entry.payerPersonId,
        categoryId: categoryChanged ? input.categoryId : entry.categoryId,
        note: input.note || null,
        accountKind: entry.accountKind
      },
      splitAmountMinor: input.split.firstMinor,
      splitGroupId: input.split.splitGroupId
    });
    statements.push(...split.statements);
    undo.linkedSplit = true;
    undo.splitExpenseId = split.splitExpenseId;
    changes.push("split");
  }
  for (const [kind, id, link] of [["entry", entry.id, input.source], ["trip", input.tripEventId ?? "", input.tripSource]] as const) {
    if (!link || !id) continue;
    const existing = await loadLinkRow(db, kind, id);
    if (existing && existing.url === link.url && existing.label === link.label) continue;
    const planned = await planSourceLink(db, kind, id, link, input.record.id);
    statements.push(planned.statement);
    undo.links!.push(planned.undo);
    if (kind === "entry") changes.push("link");
  }
  const outcome: IntakeOutcome = statements.length ? "updated" : "unchanged";
  const resultChanges = changes;
  const entryLink = undo.links!.find((link) => link.kind === "entry");
  const result = input.finishResult ? input.finishResult(outcome, resultChanges) : { ...input.record.result, changes: resultChanges };
  statements.push(...buildIntakeRecordStatements(db, {
    ...input.record,
    outcome,
    entryId: entry.id,
    splitExpenseId: undo.splitExpenseId ?? null,
    undo,
    result,
    written: {
      ...input.record.written,
      note: noteChanged ? input.note || null : entry.note || null,
      noteMode: "matched",
      noteBase: entry.note,
      ...(categoryChanged ? { categoryId: input.categoryId } : {}),
      split: undo.linkedSplit && input.split && entry.payerPersonId ? { payerId: entry.payerPersonId, firstMinor: input.split.firstMinor, groupId: input.split.splitGroupId } : null,
      tripEventId: undo.tripEventId ?? null,
      link: entryLink && input.source ? { label: input.source.label, url: input.source.url } : null
    }
  }));
  const touchesTotals = categoryChanged || undo.linkedSplit;
  if (touchesTotals) statements.push(...buildMonthlySnapshotRefreshMarkers(db, months));
  await db.batch(statements);
  if (touchesTotals) await refreshMonthlySnapshotsAfterWrite(db, months);
  return { outcome, changes: resultChanges, splitExpenseId: undo.splitExpenseId ?? null, result };
}

// ---- Undo ------------------------------------------------------------------------------------

export type IntakeUndoResult =
  | { undone: true; outcome: IntakeOutcome; detail: "reversed" | "already_gone" | "kept_changed"; kept: string[] }
  | { undone: false; reason: string };

/**
 * Reverses exactly what one purchase did, in one batch with an audit event:
 * - a new entry (or a finished waiting tap) is deleted with the split saved
 *   with it, and the tap goes back to waiting; one a statement has
 *   certified since is refused (roll back that statement instead);
 * - a matched entry gets back its note and category (only while they are
 *   still what the purchase wrote), leaves the trip it was put on and loses
 *   the split it was given;
 * - a Splits expense made on its own goes to Splits activity history;
 * - its source links go back to what they were;
 * - a purchase that saved nothing (needs a look, nothing to record) is
 *   marked undone, so it leaves the trip's Needs a look.
 * `deleteEntry` is the entry command's delete, run with this undo's own
 * statements in its batch.
 */
export async function undoIntakePurchase(
  db: D1Database,
  record: IntakeRecordRow,
  deleteEntry: (entryId: string, withDelete: () => D1PreparedStatement[]) => Promise<unknown>
): Promise<IntakeUndoResult> {
  if (record.undone_at) return { undone: false, reason: "That purchase is already undone." };
  const undo = JSON.parse(record.undo_json || "{}") as IntakeUndo;
  const markUndone = () => [
    db
      .prepare("UPDATE assistant_intake_purchases SET undone_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ? AND undone_at IS NULL")
      .bind(DEFAULT_HOUSEHOLD_ID, record.id),
    buildAuditEventStatement(db, {
      entityType: AUDIT_ENTITY,
      entityId: record.id,
      action: "assistant_intake_undone",
      detail: JSON.stringify({ clientId: record.client_id, outcome: record.outcome, entryId: record.entry_id })
    }),
    ...buildSourceLinkUndoStatements(db, record.id, undo.links)
  ];

  // An entry a clean-up replaced with its twin is the twin's: Undo reverses
  // only what was sent (trip tag, link), as for a matched entry, and never
  // deletes the survivor.
  const sentEntry = record.outcome === "created" || record.outcome === "completed_tap";
  if (sentEntry && !undo.followed) {
    const entry = record.entry_id
      ? await db
        .prepare("SELECT id, bank_certification_status FROM transactions WHERE household_id = ? AND id = ?")
        .bind(DEFAULT_HOUSEHOLD_ID, record.entry_id)
        .first<{ id: string; bank_certification_status: string }>()
      : null;
    if (!entry) {
      await db.batch(markUndone());
      return { undone: true, outcome: record.outcome, detail: "already_gone", kept: [] };
    }
    if (entry.bank_certification_status === "statement_certified") {
      return { undone: false, reason: "Its card statement has confirmed this entry since, so it stays. Roll back that statement import to remove it." };
    }
    const tapBack = undo.tapId
      ? [db
          .prepare("UPDATE waiting_taps SET status = 'waiting', completed_by = NULL, entry_id = NULL, resolved_at = NULL WHERE household_id = ? AND id = ? AND status = 'completed' AND entry_id = ?")
          .bind(DEFAULT_HOUSEHOLD_ID, undo.tapId, entry.id)]
      : [];
    await deleteEntry(entry.id, () => [...tapBack, ...markUndone()]);
    return { undone: true, outcome: record.outcome, detail: "reversed", kept: [] };
  }

  if (record.outcome === "updated" || (sentEntry && undo.followed)) {
    const entryId = undo.entryId ?? record.entry_id ?? "";
    const current = await db
      .prepare(`
        SELECT transactions.id, transactions.note, transactions.category_id, trip_event_entries.trip_event_id
        FROM transactions LEFT JOIN trip_event_entries ON trip_event_entries.transaction_id = transactions.id
        WHERE transactions.household_id = ? AND transactions.id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, entryId)
      .first<{ id: string; note: string | null; category_id: string | null; trip_event_id: string | null }>()
      .catch(() => null);
    if (!current) {
      await db.batch(markUndone());
      return { undone: true, outcome: record.outcome, detail: "already_gone", kept: [] };
    }
    const kept: string[] = [];
    const statements: D1PreparedStatement[] = [];
    if (undo.noteAfter !== undefined) {
      if ((current.note ?? null) === (undo.noteAfter ?? null)) {
        statements.push(db.prepare("UPDATE transactions SET note = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?").bind(undo.noteBefore ?? null, DEFAULT_HOUSEHOLD_ID, entryId));
      } else {
        kept.push("note");
      }
    }
    if (undo.categoryIdAfter !== undefined) {
      if (current.category_id === undo.categoryIdAfter) {
        // The split that followed goes back by the same rule.
        if (undo.categoryIdBefore) {
          statements.push(...buildLinkedSplitCategoryFollowStatements(db, [{ entryId, categoryId: undo.categoryIdBefore }]));
        }
        statements.push(db.prepare("UPDATE transactions SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?").bind(undo.categoryIdBefore ?? null, DEFAULT_HOUSEHOLD_ID, entryId));
      } else {
        kept.push("category");
      }
    }
    if (undo.tripEventId && current.trip_event_id === undo.tripEventId) {
      statements.push(db.prepare("DELETE FROM trip_event_entries WHERE household_id = ? AND transaction_id = ? AND trip_event_id = ?").bind(DEFAULT_HOUSEHOLD_ID, entryId, undo.tripEventId));
    }
    if (undo.linkedSplit) {
      statements.push(...await buildLinkedSplitArchiveStatements(db, entryId));
    }
    const months = undo.months ?? [];
    statements.push(...markUndone(), ...buildMonthlySnapshotRefreshMarkers(db, months));
    await db.batch(statements);
    await refreshMonthlySnapshotsAfterWrite(db, months);
    return { undone: true, outcome: record.outcome, detail: kept.length ? "kept_changed" : "reversed", kept };
  }

  if (record.outcome === "split_only" && undo.splitExpenseId) {
    const archive = await buildSplitExpenseArchiveStatements(db, undo.splitExpenseId);
    await db.batch([...archive, ...markUndone()]);
    return { undone: true, outcome: record.outcome, detail: archive.length ? "reversed" : "already_gone", kept: [] };
  }

  await db.batch(markUndone());
  return { undone: true, outcome: record.outcome, detail: "reversed", kept: [] };
}

// ---- Needs a look (the trip page) --------------------------------------------------------------

export interface IntakeLookRow {
  id: string;
  date: string;
  name: string;
  sourceLink?: { label: string; url: string };
  // Absent on a line kept before the reason was recorded.
  why?: IntakeLookWhy;
  count?: number;
  entryIds?: string[];
  tapId?: string;
}

/** Purchases an assistant sent for this trip that were not saved because they need the person. */
// The read, for a page that sends it in one batch with its other reads
// (the trip page), and its rows as the page gets them.
export function buildIntakeNeedsLookStatement(db: D1Database, tripEventId: string) {
  return db
    .prepare(`
      SELECT id, purchase_date, merchant, written_json FROM assistant_intake_purchases
      WHERE household_id = ? AND trip_event_id = ? AND outcome = 'needs_look' AND undone_at IS NULL
      ORDER BY purchase_date, id
      LIMIT 50
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, tripEventId);
}

const LOOK_WHY = new Set<string>(["several", "weak", "waiting_tap", "unsure", "no_wallet"]);

export function readIntakeNeedsLookRows(rows: Array<{ id: string; purchase_date: string; merchant: string; written_json: string | null }>): IntakeLookRow[] {
  return rows.map((row) => {
    let written: IntakeWritten = {};
    try {
      written = JSON.parse(row.written_json || "{}") as IntakeWritten;
    } catch {
      written = {};
    }
    const link = written.link ?? null;
    const look = written.look;
    const known = look && LOOK_WHY.has(look.why) ? look : null;
    return {
      id: row.id,
      date: row.purchase_date,
      name: row.merchant,
      ...(link?.url.startsWith("https://") ? { sourceLink: { label: link.label, url: link.url } } : {}),
      ...(known ? { why: known.why } : {}),
      ...(known && Number.isInteger(known.count) && known.count > 0 ? { count: known.count } : {}),
      ...(known && Array.isArray(known.entryIds) && known.entryIds.length ? { entryIds: known.entryIds.filter((id) => typeof id === "string").slice(0, INTAKE_LOOK_CANDIDATES_KEPT) } : {}),
      ...(known && typeof known.tapId === "string" ? { tapId: known.tapId } : {})
    };
  });
}

// ---- A resend: a purchase sent again under its id after it changed at the source ----

export interface IntakeResendWant {
  note: string;
  categoryId: string | null;
  // The first person's share, when shared; null when not shared.
  split: { firstMinor: number; groupId: string | null } | null;
  tripEventId: string | null;
  tripAddedBy: "person" | "suggestion";
  link: IntakeSourceLink | null;
  facts: NonNullable<IntakeWritten["facts"]>;
}

export type IntakeResendResult =
  | { kind: "removed" }
  | { kind: "applied"; changed: string[]; kept: Array<{ field: string; reason: string }> };

export const INTAKE_KEPT_REASONS = {
  changed: "kept: changed in Monies Map",
  removed: "kept: removed in Monies Map",
  settled: "kept: already settled up on Splits",
  bankFacts: "kept: amount, date and shop are never changed by a resend"
};

/**
 * Applies a purchase sent again after it changed at the source, field by
 * field: a field is written only while it is still exactly what the intake
 * last wrote there; anything the person, a statement or another command
 * changed since is kept and named. Bank facts are never changed. A split
 * that was settled, edited, moved or removed is never recreated or changed.
 * An entry deleted in Monies Map is not brought back. One batch with the
 * record's new answer, what it wrote and an audit event.
 */
export async function applyIntakeResend(
  db: D1Database,
  input: { record: IntakeRecordRow; contentHash: string; want: IntakeResendWant; firstPersonId: string; result: (outcome: IntakeResendResult) => Record<string, unknown> }
): Promise<IntakeResendResult> {
  const written = JSON.parse(input.record.written_json || "{}") as IntakeWritten;
  const undo = JSON.parse(input.record.undo_json || "{}") as IntakeUndo;
  const entryId = input.record.entry_id ?? "";
  const row = entryId
    ? await db
      .prepare(`
        SELECT t.id, t.note, t.category_id, t.transaction_date, t.description, t.amount_minor, t.currency, t.owner_person_id,
          a.owner_person_id AS account_owner_person_id, a.is_joint, a.account_kind,
          (SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = t.id) AS trip_event_id
        FROM transactions AS t INNER JOIN accounts AS a ON a.id = t.account_id
        WHERE t.household_id = ? AND t.id = ?
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, entryId)
      .first<{ id: string; note: string | null; category_id: string | null; transaction_date: string; description: string; amount_minor: number; currency: string; owner_person_id: string | null; account_owner_person_id: string | null; is_joint: number; account_kind: "bank" | "credit_card" | "loan" | "cash" | "investment"; trip_event_id: string | null }>()
    : null;
  if (!row) return { kind: "removed" };

  const changed: string[] = [];
  const kept: Array<{ field: string; reason: string }> = [];
  const statements: D1PreparedStatement[] = [];
  const nextWritten: IntakeWritten = { ...written, facts: written.facts };
  const months = [row.transaction_date.slice(0, 7)];
  let touchesTotals = false;

  const oldFacts = written.facts;
  if (oldFacts && (oldFacts.day !== input.want.facts.day || oldFacts.shop !== input.want.facts.shop || oldFacts.totalMinor !== input.want.facts.totalMinor || oldFacts.currency !== input.want.facts.currency)) {
    kept.push({ field: "amount", reason: INTAKE_KEPT_REASONS.bankFacts });
  }

  // Note.
  if (input.want.note !== (written.note ?? "")) {
    if ((row.note ?? "") === (written.note ?? "")) {
      statements.push(db.prepare("UPDATE transactions SET note = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?").bind(input.want.note || null, DEFAULT_HOUSEHOLD_ID, row.id));
      nextWritten.note = input.want.note || null;
      undo.noteAfter = input.want.note || null;
      if (undo.noteBefore === undefined) undo.noteBefore = written.noteMode === "matched" ? (written.noteBase ?? null) : null;
      changed.push("note");
    } else {
      kept.push({ field: "note", reason: INTAKE_KEPT_REASONS.changed });
    }
  }

  // Category: only one the intake set, and still as it set it.
  if (written.categoryId !== undefined && input.want.categoryId && input.want.categoryId !== written.categoryId) {
    if (row.category_id === written.categoryId) {
      statements.push(...buildLinkedSplitCategoryFollowStatements(db, [{ entryId: row.id, categoryId: input.want.categoryId }]));
      statements.push(db.prepare("UPDATE transactions SET category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ?").bind(input.want.categoryId, DEFAULT_HOUSEHOLD_ID, row.id));
      nextWritten.categoryId = input.want.categoryId;
      undo.categoryIdAfter = input.want.categoryId;
      if (undo.categoryIdBefore === undefined) undo.categoryIdBefore = written.categoryId;
      touchesTotals = true;
      changed.push("category");
    } else {
      kept.push({ field: "category", reason: INTAKE_KEPT_REASONS.changed });
    }
  }

  // Trip.
  if ((input.want.tripEventId ?? null) !== (written.tripEventId ?? null)) {
    if ((row.trip_event_id ?? null) === (written.tripEventId ?? null)) {
      if (row.trip_event_id) {
        statements.push(db.prepare("DELETE FROM trip_event_entries WHERE household_id = ? AND transaction_id = ?").bind(DEFAULT_HOUSEHOLD_ID, row.id));
      }
      if (input.want.tripEventId) statements.push(buildIntakeTripLinkStatement(db, row.id, input.want.tripEventId, input.want.tripAddedBy));
      nextWritten.tripEventId = input.want.tripEventId;
      undo.tripEventId = input.want.tripEventId;
      changed.push("trip");
    } else {
      kept.push({ field: "trip", reason: INTAKE_KEPT_REASONS.changed });
    }
  }

  // Split.
  const split = await db
    .prepare(`
      SELECT se.id, se.payer_person_id, se.split_group_id,
        (SELECT amount_minor FROM split_expense_shares WHERE split_expense_id = se.id AND person_id = ?) AS first_minor,
        CASE WHEN b.closed_on IS NOT NULL OR EXISTS (
          SELECT 1 FROM split_settlement_checkpoint_items AS ci
          INNER JOIN split_settlement_checkpoints AS cp ON cp.id = ci.checkpoint_id
          WHERE ci.record_kind = 'expense' AND ci.record_id = se.id AND cp.status NOT IN ('reopened', 'voided')
        ) THEN 1 ELSE 0 END AS settled
      FROM split_expenses AS se LEFT JOIN split_batches AS b ON b.id = se.split_batch_id
      WHERE se.household_id = ? AND se.linked_transaction_id = ? AND se.deleted_at IS NULL
    `)
    .bind(input.firstPersonId, DEFAULT_HOUSEHOLD_ID, row.id)
    .first<{ id: string; payer_person_id: string; split_group_id: string | null; first_minor: number | null; settled: number }>();
  const wantSplit = input.want.split;
  const was = written.split ?? null;
  const sameAsWritten = (was && split && split.payer_person_id === was.payerId && (split.split_group_id ?? null) === was.groupId && Number(split.first_minor) === was.firstMinor);
  const splitDiffers = !(was === null ? wantSplit === null : wantSplit !== null && wantSplit.firstMinor === was.firstMinor && (wantSplit.groupId ?? null) === was.groupId);
  if (splitDiffers) {
    const payerId = was?.payerId ?? (row.is_joint ? row.owner_person_id : row.account_owner_person_id ?? row.owner_person_id);
    if (was === null && split) {
      kept.push({ field: "split", reason: INTAKE_KEPT_REASONS.changed });
    } else if (was !== null && !split) {
      kept.push({ field: "split", reason: INTAKE_KEPT_REASONS.removed });
    } else if (split && Number(split.settled)) {
      kept.push({ field: "split", reason: INTAKE_KEPT_REASONS.settled });
    } else if (split && !sameAsWritten) {
      kept.push({ field: "split", reason: INTAKE_KEPT_REASONS.changed });
    } else if (!wantSplit) {
      statements.push(...await buildLinkedSplitArchiveStatements(db, row.id));
      nextWritten.split = null;
      touchesTotals = true;
      changed.push("split");
    } else if (payerId) {
      const upsert = await buildLinkedSplitUpsertStatements(db, {
        entryId: row.id,
        entry: {
          date: row.transaction_date,
          description: row.description,
          amountMinor: Math.abs(Number(row.amount_minor)),
          currency: row.currency,
          payerPersonId: payerId,
          categoryId: nextWritten.categoryId ?? row.category_id,
          note: (nextWritten.note ?? row.note) || null,
          accountKind: row.account_kind
        },
        splitAmountMinor: wantSplit.firstMinor,
        ...(split ? {} : { splitGroupId: wantSplit.groupId })
      });
      statements.push(...upsert.statements);
      nextWritten.split = { payerId, firstMinor: wantSplit.firstMinor, groupId: split ? split.split_group_id ?? null : wantSplit.groupId };
      if (!split) undo.linkedSplit = true;
      touchesTotals = true;
      changed.push("split");
    }
  }

  // Source link.
  const wantLink = input.want.link ? { label: input.want.link.label, url: input.want.link.url } : null;
  const wasLink = written.link ?? null;
  if (JSON.stringify(wantLink) !== JSON.stringify(wasLink)) {
    const current = await loadLinkRow(db, "entry", row.id);
    const currentLink = current ? { label: current.label, url: current.url } : null;
    if (JSON.stringify(currentLink) === JSON.stringify(wasLink)) {
      if (input.want.link) {
        statements.push(buildSourceLinkStatement(db, "entry", row.id, input.want.link, input.record.id));
      } else {
        statements.push(db.prepare("DELETE FROM source_links WHERE household_id = ? AND entity_kind = 'entry' AND entity_id = ?").bind(DEFAULT_HOUSEHOLD_ID, row.id));
      }
      if (!undo.links?.some((link) => link.kind === "entry")) {
        undo.links = [...(undo.links ?? []), { kind: "entry", id: row.id, before: current ? { label: current.label, url: current.url, intakeId: current.intake_purchase_id } : null }];
      }
      nextWritten.link = wantLink;
      changed.push("link");
    } else {
      kept.push({ field: "link", reason: INTAKE_KEPT_REASONS.changed });
    }
  }
  nextWritten.facts = written.facts ?? input.want.facts;

  const outcome: IntakeResendResult = { kind: "applied", changed, kept };
  statements.push(
    db
      .prepare("UPDATE assistant_intake_purchases SET content_hash = ?, result_json = ?, written_json = ?, undo_json = ? WHERE household_id = ? AND id = ?")
      .bind(input.contentHash, JSON.stringify(input.result(outcome)), JSON.stringify(nextWritten), JSON.stringify(undo), DEFAULT_HOUSEHOLD_ID, input.record.id),
    buildAuditEventStatement(db, {
      entityType: AUDIT_ENTITY,
      entityId: input.record.id,
      action: "assistant_intake_resent",
      detail: JSON.stringify({ clientId: input.record.client_id, entryId: row.id, changed, kept: kept.map((item) => item.field) })
    })
  );
  if (touchesTotals) statements.push(...buildMonthlySnapshotRefreshMarkers(db, months));
  await db.batch(statements);
  if (touchesTotals) await refreshMonthlySnapshotsAfterWrite(db, months);
  return outcome;
}

// ---- What a sender may read back ------------------------------------------------------

export interface IntakeStatusDto {
  clientId: string;
  state: "saved" | "updated" | "added_to_splits" | "needs_a_look" | "nothing_to_record" | "removed" | "undone" | "not_found";
  // Whether the card's statement has confirmed the amount, and the amount
  // Monies Map holds now in its own currency (the bank's, once confirmed).
  confirmed?: boolean;
  amountMinor?: number;
  currency?: string;
  date?: string;
  // Each person's share to the cent, from Splits (or all the payer's).
  shares?: Array<{ person: string; amountMinor: number }>;
  link?: string;
}

/**
 * For a sender: what Monies Map holds now for purchases this person sent,
 * by client id. Only those purchases' own entry or Splits expense; three
 * reads, bounded by the ids.
 */
export async function loadIntakeStatus(db: D1Database, personId: string, clientIds: string[]): Promise<Array<IntakeStatusDto & { entryId?: string }>> {
  const records = await loadIntakeRecords(db, personId, clientIds);
  const entryIds = [...records.values()].map((record) => record.entry_id).filter((id): id is string => Boolean(id) );
  const splitIds = [...records.values()].filter((record) => record.outcome === "split_only").map((record) => record.split_expense_id).filter((id): id is string => Boolean(id));
  const [entries, shares] = await Promise.all([
    entryIds.length
      ? db.prepare(`
          SELECT t.id, t.amount_minor, t.currency, t.transaction_date, t.bank_certification_status, owner.display_name AS owner_name, account_owner.display_name AS account_owner_name
          FROM transactions AS t
          LEFT JOIN people AS owner ON owner.id = t.owner_person_id
          LEFT JOIN accounts AS a ON a.id = t.account_id
          LEFT JOIN people AS account_owner ON account_owner.id = a.owner_person_id
          WHERE t.household_id = ? AND t.id IN (SELECT value FROM json_each(?))
        `).bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(entryIds)).all<{ id: string; amount_minor: number; currency: string; transaction_date: string; bank_certification_status: string; owner_name: string | null; account_owner_name: string | null }>()
      : Promise.resolve({ results: [] as Array<{ id: string; amount_minor: number; currency: string; transaction_date: string; bank_certification_status: string; owner_name: string | null; account_owner_name: string | null }> }),
    entryIds.length || splitIds.length
      ? db.prepare(`
          SELECT se.id AS split_id, se.linked_transaction_id, se.total_amount_minor, se.currency, se.expense_date, p.display_name, s.amount_minor
          FROM split_expenses AS se
          INNER JOIN split_expense_shares AS s ON s.split_expense_id = se.id
          INNER JOIN people AS p ON p.id = s.person_id
          WHERE se.household_id = ? AND se.deleted_at IS NULL
            AND (se.linked_transaction_id IN (SELECT value FROM json_each(?)) OR se.id IN (SELECT value FROM json_each(?)))
          ORDER BY CASE p.role WHEN 'owner' THEN 0 ELSE 1 END, p.created_at
        `).bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(entryIds), JSON.stringify(splitIds)).all<{ split_id: string; linked_transaction_id: string | null; total_amount_minor: number; currency: string; expense_date: string; display_name: string; amount_minor: number }>()
      : Promise.resolve({ results: [] as Array<{ split_id: string; linked_transaction_id: string | null; total_amount_minor: number; currency: string; expense_date: string; display_name: string; amount_minor: number }> })
  ]);
  const entryById = new Map(entries.results.map((row) => [row.id, row]));
  const sharesBy = new Map<string, Array<{ person: string; amountMinor: number }>>();
  const splitById = new Map<string, { total: number; currency: string; date: string }>();
  for (const row of shares.results) {
    const keyId = row.linked_transaction_id ?? row.split_id;
    const list = sharesBy.get(keyId) ?? [];
    list.push({ person: row.display_name, amountMinor: Math.abs(Number(row.amount_minor)) });
    sharesBy.set(keyId, list);
    splitById.set(row.split_id, { total: Number(row.total_amount_minor), currency: row.currency, date: row.expense_date });
  }
  return clientIds.map((clientId) => {
    const record = records.get(clientId);
    if (!record) return { clientId, state: "not_found" as const };
    if (record.undone_at) return { clientId, state: "undone" as const };
    if (record.outcome === "needs_look") return { clientId, state: "needs_a_look" as const };
    if (record.outcome === "nothing_to_record") return { clientId, state: "nothing_to_record" as const };
    if (record.outcome === "split_only") {
      const split = record.split_expense_id ? splitById.get(record.split_expense_id) : undefined;
      if (!split) return { clientId, state: "removed" as const };
      return { clientId, state: "added_to_splits" as const, confirmed: false, amountMinor: split.total, currency: split.currency, date: split.date, shares: sharesBy.get(record.split_expense_id!) ?? [] };
    }
    const entry = record.entry_id ? entryById.get(record.entry_id) : undefined;
    if (!entry) return { clientId, state: "removed" as const };
    const amountMinor = Math.abs(Number(entry.amount_minor));
    return {
      clientId,
      state: record.outcome === "created" || record.outcome === "completed_tap" ? "saved" as const : "updated" as const,
      confirmed: entry.bank_certification_status === "statement_certified",
      amountMinor,
      currency: entry.currency,
      date: entry.transaction_date,
      shares: sharesBy.get(entry.id) ?? [{ person: entry.owner_name ?? entry.account_owner_name ?? "", amountMinor }],
      entryId: entry.id
    };
  });
}

// ---- A trip the intake made -----------------------------------------------------

export function buildIntakeTripCreatedStatement(db: D1Database, input: { batchId: string; tripEventId: string; splitGroupId: string | null; name: string }) {
  return buildAuditEventStatement(db, {
    entityType: AUDIT_ENTITY,
    entityId: input.batchId,
    action: "assistant_intake_trip_created",
    detail: JSON.stringify({ tripEventId: input.tripEventId, splitGroupId: input.splitGroupId, name: input.name })
  });
}

/**
 * Takes away a trip (and the Splits group made with it) that a request made
 * when nothing ended up on it: the request's purchases were all refused or
 * need a look, or its Undo took them off. Guarded in SQL, so a trip or group
 * that holds anything stays. One batch with an audit event.
 */
export async function removeEmptyIntakeTrip(db: D1Database, input: { batchId: string; tripEventId: string; splitGroupId: string | null }) {
  const statements: D1PreparedStatement[] = [
    db.prepare(`
      DELETE FROM trip_events WHERE household_id = ? AND id = ?
        AND NOT EXISTS (SELECT 1 FROM trip_event_entries WHERE trip_event_id = ?)
    `).bind(DEFAULT_HOUSEHOLD_ID, input.tripEventId, input.tripEventId)
  ];
  if (input.splitGroupId) {
    const empty = `
      NOT EXISTS (SELECT 1 FROM split_expenses WHERE split_group_id = ?)
      AND NOT EXISTS (SELECT 1 FROM split_settlements WHERE split_group_id = ?)
      AND NOT EXISTS (SELECT 1 FROM trip_events WHERE split_group_id = ?)`;
    statements.push(
      db.prepare(`DELETE FROM split_batches WHERE household_id = ? AND split_group_id = ? AND ${empty}`)
        .bind(DEFAULT_HOUSEHOLD_ID, input.splitGroupId, input.splitGroupId, input.splitGroupId, input.splitGroupId),
      db.prepare(`DELETE FROM split_groups WHERE household_id = ? AND id = ? AND ${empty}`)
        .bind(DEFAULT_HOUSEHOLD_ID, input.splitGroupId, input.splitGroupId, input.splitGroupId, input.splitGroupId)
    );
  }
  statements.push(buildAuditEventStatement(db, {
    entityType: AUDIT_ENTITY,
    entityId: input.batchId,
    action: "assistant_intake_trip_removed",
    detail: JSON.stringify({ tripEventId: input.tripEventId, splitGroupId: input.splitGroupId })
  }));
  const results = await db.batch(statements);
  return { removed: Number(results[0]?.meta?.changes ?? 0) > 0 };
}

/** The trip a request made, if any (for its batch's Undo). */
export async function loadIntakeTripCreated(db: D1Database, batchId: string) {
  const row = await db
    .prepare("SELECT detail FROM audit_events WHERE household_id = ? AND entity_type = ? AND entity_id = ? AND action = 'assistant_intake_trip_created' LIMIT 1")
    .bind(DEFAULT_HOUSEHOLD_ID, AUDIT_ENTITY, batchId)
    .first<{ detail: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.detail) as { tripEventId: string; splitGroupId: string | null; name: string };
  } catch {
    return null;
  }
}

// ---- Balances for a sender to verify --------------------------------------------

export interface IntakeTripTotalsRow {
  trip_event_id: string;
  person_id: string | null;
  paid: number;
  share: number;
}

/**
 * Each touched trip's totals per person in the home currency: what each
 * paid (the wallet's one owner, else the entry's owner) and each one's own
 * share (from Splits, else all the payer's). Grouped in SQL over the trips'
 * own entries; bounded by the trips named.
 */
export async function loadIntakeTripTotals(db: D1Database, tripEventIds: string[], homeCurrency: string): Promise<IntakeTripTotalsRow[]> {
  if (!tripEventIds.length) return [];
  try {
    const result = await db
      .prepare(`
        WITH te AS (
          SELECT tee.trip_event_id, ABS(t.amount_minor) AS amount,
            COALESCE(CASE WHEN a.is_joint = 1 THEN t.owner_person_id END, a.owner_person_id, t.owner_person_id) AS payer,
            se.id AS split_id, se.total_amount_minor AS split_total
          FROM trip_event_entries AS tee
          INNER JOIN transactions AS t ON t.id = tee.transaction_id AND t.household_id = tee.household_id
          INNER JOIN accounts AS a ON a.id = t.account_id
          LEFT JOIN imports AS i ON i.id = t.import_id
          LEFT JOIN split_expenses AS se ON se.household_id = t.household_id AND se.linked_transaction_id = t.id AND se.deleted_at IS NULL
          WHERE tee.household_id = ? AND tee.trip_event_id IN (SELECT value FROM json_each(?))
            AND t.entry_type = 'expense' AND upper(t.currency) = ?
            AND (t.import_id IS NULL OR i.status = 'completed')
        )
        SELECT trip_event_id, person_id, SUM(paid) AS paid, SUM(share) AS share FROM (
          SELECT trip_event_id, payer AS person_id, amount AS paid, CASE WHEN split_id IS NULL THEN amount ELSE 0 END AS share FROM te
          UNION ALL
          SELECT te.trip_event_id, s.person_id, 0, CASE WHEN te.split_total > 0 THEN (s.amount_minor * te.amount) / te.split_total ELSE 0 END
          FROM te INNER JOIN split_expense_shares AS s ON s.split_expense_id = te.split_id
        )
        GROUP BY trip_event_id, person_id
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(tripEventIds), homeCurrency)
      .all<IntakeTripTotalsRow>();
    return result.results;
  } catch {
    return [];
  }
}

// ---- Trips a sender links by its own id (DOMAIN.md "Sender Trip") ----------

export interface IntakeTripLink {
  senderTripId: string;
  tripEventId: string;
  splitGroupId: string | null;
  groupMade: boolean;
  writtenName: string;
  // The sender that linked it (isBindingKeyId, sameSender).
  keyId: string;
  personId: string | null;
  // The days the sender last wrote (only with `withDates`; null when the
  // link was made before they were kept).
  writtenStartDay?: string | null;
  // The name its own group was given when it differed from the trip's.
  writtenGroupName?: string | null;
  writtenEndDay?: string | null;
}

type TripLinkRow = { sender_trip_id: string; trip_event_id: string; split_group_id: string | null; group_made: number; written_name: string; key_id: string; key_person_id: string | null; written_start_day?: string | null; written_end_day?: string | null; written_group_name?: string | null };
const toTripLink = (row: TripLinkRow): IntakeTripLink => ({
  senderTripId: row.sender_trip_id,
  tripEventId: row.trip_event_id,
  splitGroupId: row.split_group_id,
  groupMade: Number(row.group_made) === 1,
  writtenName: row.written_name,
  keyId: row.key_id,
  personId: isBindingKeyId(row.key_id) ? row.key_id.slice("binding:".length) : row.key_person_id,
  ...("written_start_day" in row ? { writtenStartDay: row.written_start_day ?? null, writtenEndDay: row.written_end_day ?? null, writtenGroupName: row.written_group_name ?? null } : {})
});

/**
 * Every pairing in the household (a few dozen at most); none when the table
 * is missing. `withDates` (trip operations only, after
 * ensureIntakeTripLinkDateColumns) adds the days the sender last wrote.
 */
export async function loadIntakeTripLinks(db: D1Database, { withDates = false } = {}): Promise<IntakeTripLink[]> {
  try {
    const result = await db
      .prepare(`
        SELECT l.sender_trip_id, l.trip_event_id, l.split_group_id, l.group_made, l.written_name, l.key_id, k.person_id AS key_person_id
          ${withDates ? ", l.written_start_day, l.written_end_day, l.written_group_name" : ""}
        FROM intake_trip_links AS l
        LEFT JOIN assistant_keys AS k ON k.id = l.key_id AND k.household_id = l.household_id
        WHERE l.household_id = ? ORDER BY l.created_at, l.sender_trip_id LIMIT 500
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<TripLinkRow>();
    return result.results.map(toTripLink);
  } catch {
    return [];
  }
}

export function buildIntakeTripLinkInsert(db: D1Database, input: { senderTripId: string; tripEventId: string; splitGroupId: string | null; groupMade: boolean; writtenName: string; keyId: string; startDay?: string | null; endDay?: string | null; groupName?: string | null }) {
  return [
    db
      .prepare("INSERT INTO intake_trip_links (household_id, sender_trip_id, trip_event_id, split_group_id, group_made, written_name, key_id, written_start_day, written_end_day, written_group_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(DEFAULT_HOUSEHOLD_ID, input.senderTripId, input.tripEventId, input.splitGroupId, input.groupMade ? 1 : 0, input.writtenName, input.keyId, input.startDay ?? null, input.endDay ?? null, input.groupName ?? null),
    buildAuditEventStatement(db, {
      entityType: AUDIT_ENTITY,
      entityId: input.senderTripId,
      action: "assistant_intake_trip_linked",
      detail: JSON.stringify({ tripEventId: input.tripEventId, splitGroupId: input.splitGroupId, groupMade: input.groupMade, keyId: input.keyId })
    })
  ];
}

/** Trips this sender started in the last day (the daily cap on `start`). */
export async function countIntakeTripStartsToday(db: D1Database, keyId: string) {
  const row = await db
    .prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM audit_events WHERE household_id = ? AND entity_type = ? AND action = 'assistant_intake_trip_linked' AND created_at >= datetime('now', '-1 day') AND json_extract(detail, '$.keyId') = ?")
    .bind(DEFAULT_HOUSEHOLD_ID, AUDIT_ENTITY, keyId)
    .first<{ n: number; oldest: string | null }>()
    .catch(() => null);
  return { count: Number(row?.n ?? 0), oldest: row?.oldest ?? null };
}

/** The days a sender wrote, kept with the pairing in the trip save's batch. */
export function buildIntakeTripLinkDates(db: D1Database, senderTripId: string, startDay: string | null, endDay: string | null) {
  return db
    .prepare("UPDATE intake_trip_links SET written_start_day = ?, written_end_day = ? WHERE household_id = ? AND sender_trip_id = ?")
    .bind(startDay, endDay, DEFAULT_HOUSEHOLD_ID, senderTripId);
}

export function buildIntakeTripLinkRename(db: D1Database, senderTripId: string, name: string, groupName: string | null = null) {
  return db
    .prepare("UPDATE intake_trip_links SET written_name = ?, written_group_name = COALESCE(?, written_group_name) WHERE household_id = ? AND sender_trip_id = ?")
    .bind(name, groupName, DEFAULT_HOUSEHOLD_ID, senderTripId);
}

// The Splits group made for a trip follows its new name, only while it still
// carries the name the sender gave it.
export function buildIntakeGroupRename(db: D1Database, input: { splitGroupId: string; from: string; to: string }) {
  return db
    .prepare("UPDATE split_groups SET group_name = ? WHERE household_id = ? AND id = ? AND group_name = ?")
    .bind(input.to, DEFAULT_HOUSEHOLD_ID, input.splitGroupId, input.from);
}

/** Unpairs a trip: the trip and everything on it stay as ordinary Monies Map data. */
export async function unlinkIntakeTrip(db: D1Database, senderTripId: string) {
  const results = await db.batch([
    db.prepare("DELETE FROM intake_trip_links WHERE household_id = ? AND sender_trip_id = ?").bind(DEFAULT_HOUSEHOLD_ID, senderTripId),
    buildAuditEventStatement(db, {
      entityType: AUDIT_ENTITY,
      entityId: senderTripId,
      action: "assistant_intake_trip_unlinked",
      detail: JSON.stringify({ senderTripId })
    })
  ]);
  return { unlinked: Number(results[0]?.meta?.changes ?? 0) > 0 };
}

/** The purchases a sender's records put on this trip, not undone (for "take back"). */
export async function loadIntakeRecordsForTrip(db: D1Database, tripEventId: string): Promise<Array<IntakeRecordRow & { person_id: string }>> {
  const result = await db
    .prepare(`SELECT ${RECORD_COLUMNS}, person_id FROM assistant_intake_purchases WHERE household_id = ? AND trip_event_id = ? AND undone_at IS NULL ORDER BY rowid LIMIT 500`)
    .bind(DEFAULT_HOUSEHOLD_ID, tripEventId)
    .all<IntakeRecordRow & { person_id: string }>();
  return result.results;
}

/**
 * A statement-certified entry a sender made is never removed: "take back"
 * takes off only what the sender wrote (its note, while still as written,
 * its link and its trip tag), in one batch, and marks the purchase undone.
 */
export async function stripIntakeFromCertifiedEntry(db: D1Database, record: IntakeRecordRow, tripEventId: string) {
  const written = JSON.parse(record.written_json || "{}") as IntakeWritten;
  const entryId = record.entry_id ?? "";
  const statements: D1PreparedStatement[] = [];
  if (written.note !== undefined) {
    const back = written.noteMode === "matched" ? (written.noteBase || null) : null;
    statements.push(db.prepare("UPDATE transactions SET note = ?, updated_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ? AND note IS ?").bind(back, DEFAULT_HOUSEHOLD_ID, entryId, written.note ?? null));
  }
  statements.push(
    db.prepare("DELETE FROM source_links WHERE household_id = ? AND entity_kind = 'entry' AND entity_id = ? AND intake_purchase_id = ?").bind(DEFAULT_HOUSEHOLD_ID, entryId, record.id),
    db.prepare("DELETE FROM trip_event_entries WHERE household_id = ? AND transaction_id = ? AND trip_event_id = ?").bind(DEFAULT_HOUSEHOLD_ID, entryId, tripEventId),
    db.prepare("UPDATE assistant_intake_purchases SET undone_at = CURRENT_TIMESTAMP WHERE household_id = ? AND id = ? AND undone_at IS NULL").bind(DEFAULT_HOUSEHOLD_ID, record.id),
    buildAuditEventStatement(db, {
      entityType: AUDIT_ENTITY,
      entityId: record.id,
      action: "assistant_intake_certified_kept",
      detail: JSON.stringify({ clientId: record.client_id, entryId, tripEventId })
    })
  );
  await db.batch(statements);
}

/** What a trip holds now: its entries, how many came from purchases a sender sent, its group's open records. */
export async function loadTripHoldings(db: D1Database, tripEventId: string, splitGroupId: string | null) {
  const [entries, group] = await Promise.all([
    db.prepare("SELECT transaction_id FROM trip_event_entries WHERE household_id = ? AND trip_event_id = ? LIMIT 1000").bind(DEFAULT_HOUSEHOLD_ID, tripEventId).all<{ transaction_id: string }>(),
    splitGroupId
      ? db.prepare(`
          SELECT
            (SELECT COUNT(*) FROM split_expenses WHERE household_id = ? AND split_group_id = ? AND deleted_at IS NULL) AS expenses,
            (SELECT COUNT(*) FROM split_settlements WHERE household_id = ? AND split_group_id = ? AND deleted_at IS NULL) AS settlements
        `).bind(DEFAULT_HOUSEHOLD_ID, splitGroupId, DEFAULT_HOUSEHOLD_ID, splitGroupId).first<{ expenses: number; settlements: number }>()
      : Promise.resolve(null)
  ]);
  return { entryIds: entries.results.map((row) => row.transaction_id), groupExpenses: Number(group?.expenses ?? 0), groupSettlements: Number(group?.settlements ?? 0) };
}

/** Counts of a trip's purchases from senders, for its status. */
export async function loadIntakeTripCounts(db: D1Database, tripEventId: string) {
  try {
    const result = await db
      .prepare("SELECT outcome, COUNT(*) AS n FROM assistant_intake_purchases WHERE household_id = ? AND trip_event_id = ? AND undone_at IS NULL GROUP BY outcome")
      .bind(DEFAULT_HOUSEHOLD_ID, tripEventId)
      .all<{ outcome: IntakeOutcome; n: number }>();
    const counts = { saved: 0, needsALook: 0, nothingToRecord: 0 };
    for (const row of result.results) {
      if (row.outcome === "needs_look") counts.needsALook += Number(row.n);
      else if (row.outcome === "nothing_to_record") counts.nothingToRecord += Number(row.n);
      else counts.saved += Number(row.n);
    }
    return counts;
  } catch {
    return { saved: 0, needsALook: 0, nothingToRecord: 0 };
  }
}

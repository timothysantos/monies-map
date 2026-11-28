// When a clean-up removes one entry in favour of a twin that stays (a
// wrong-card Apple Pay copy replaced by the bank's row; a statement's second
// copy), a purchase another app sent for the removed entry follows it to the
// survivor (docs/audits/assistant-intake.md, "When an entry the intake points
// at is removed or replaced"): the purchase's record, its source link, its
// "not checked" marker and its trip tag. The clean-up adds these statements to
// its own batch, after the removal, so the move and the removal commit or fail
// together; each statement runs only while the removed entry is really gone
// and the survivor really there.
//
// The intake's tables are made on first use and may not exist: the one read
// below is the existence check (it is tried, and a missing table means no
// statements), so a household that never used the intake pays one failed read
// on a clean-up that removes entries and nothing else.
//
// A removal with no twin (a person deleting the entry, an import rolled back,
// a month cleared) needs nothing here: the record reads "removed" from the
// entry's absence, which status, resend and take back already handle.
//
// There is no split to move: both clean-ups refuse an entry that is on
// Splits, so a sent purchase that put its entry there is never removed by
// them (tests/assistant-intake-follows-survivor.test.mjs).
import { buildAuditEventStatement } from "./app-repository-audit";
import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";

export interface IntakeSurvivorPair {
  removedEntryId: string;
  survivorEntryId: string;
}

type Json = Record<string, unknown>;

// What a record looked like before it followed, kept inside its own undo
// JSON so the clean-up's own Undo (or the import's rollback) can put it back.
interface FollowedFrom {
  from: string;
  undo: Json;
  written: Json;
  tripEventId: string | null;
  marker: boolean;
}

interface FollowRow {
  id: string;
  client_id: string;
  entry_id: string;
  trip_event_id: string | null;
  undo_json: string;
  written_json: string;
  external_reference: string | null;
}

const parse = (text: string | null): Json => {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" ? value as Json : {};
  } catch {
    return {};
  }
};

const GONE = "NOT EXISTS (SELECT 1 FROM transactions WHERE household_id = ? AND id = ?)";
const HERE = "EXISTS (SELECT 1 FROM transactions WHERE household_id = ? AND id = ?)";

/** The statements that carry the sent purchases of removed entries to their survivors; none when no purchase was sent for them. */
export async function buildIntakeFollowStatements(db: D1Database, pairs: IntakeSurvivorPair[]): Promise<D1PreparedStatement[]> {
  const survivorOf = new Map(pairs.map((pair) => [pair.removedEntryId, pair.survivorEntryId]));
  if (!survivorOf.size) return [];
  let found: FollowRow[];
  try {
    found = (await db
      .prepare(`
        SELECT p.id, p.client_id, p.entry_id, p.trip_event_id, p.undo_json, p.written_json, t.external_reference
        FROM assistant_intake_purchases AS p
        LEFT JOIN transactions AS t ON t.household_id = p.household_id AND t.id = p.entry_id
        WHERE p.household_id = ? AND p.undone_at IS NULL AND p.entry_id IN (SELECT value FROM json_each(?))
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify([...survivorOf.keys()]))
      .all<FollowRow>()).results;
  } catch {
    return [];
  }
  const statements: D1PreparedStatement[] = [];
  for (const row of found) {
    const removed = row.entry_id;
    const survivor = survivorOf.get(removed);
    if (!survivor || survivor === removed) continue;
    const undo = parse(row.undo_json);
    const written = parse(row.written_json);
    const marker = row.external_reference === `receipt:${row.id}`;
    const first = undo.followed as FollowedFrom | undefined;
    const followed: FollowedFrom = first ?? { from: removed, undo: { ...undo }, written: { ...written }, tripEventId: row.trip_event_id, marker };
    if (first && marker) followed.marker = true;
    // The receipt's note and category were written on the removed entry;
    // the survivor never had them from the purchase, so Undo does not claim them.
    const { noteBefore: _nb, noteAfter: _na, categoryIdBefore: _cb, categoryIdAfter: _ca, ...undoKept } = undo;
    const { note: _n, noteMode: _m, noteBase: _b, categoryId: _c, ...writtenKept } = written;
    const links = Array.isArray(undoKept.links)
      ? (undoKept.links as Array<Json>).map((link) => link.kind === "entry" && link.id === removed ? { ...link, id: survivor } : link)
      : undoKept.links;
    const nextUndo = { ...undoKept, entryId: survivor, ...(links ? { links } : {}), followed };
    const gone = [DEFAULT_HOUSEHOLD_ID, removed];
    const here = [DEFAULT_HOUSEHOLD_ID, survivor];
    statements.push(
      db
        .prepare(`
          UPDATE source_links SET entity_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE household_id = ? AND entity_kind = 'entry' AND entity_id = ? AND intake_purchase_id = ?
            AND ${GONE} AND ${HERE}
            AND NOT EXISTS (SELECT 1 FROM source_links WHERE household_id = ? AND entity_kind = 'entry' AND entity_id = ?)
        `)
        .bind(survivor, DEFAULT_HOUSEHOLD_ID, removed, row.id, ...gone, ...here, DEFAULT_HOUSEHOLD_ID, survivor)
    );
    if (marker) {
      statements.push(db
        .prepare(`UPDATE transactions SET external_reference = ? WHERE household_id = ? AND id = ? AND external_reference IS NULL AND ${GONE}`)
        .bind(`receipt:${row.id}`, DEFAULT_HOUSEHOLD_ID, survivor, ...gone));
    }
    statements.push(
      db
        .prepare(`
          UPDATE assistant_intake_purchases
          SET entry_id = ?, undo_json = ?, written_json = ?,
            trip_event_id = COALESCE((SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?), trip_event_id)
          WHERE household_id = ? AND id = ? AND entry_id = ? AND ${GONE} AND ${HERE}
        `)
        .bind(survivor, JSON.stringify(nextUndo), JSON.stringify(writtenKept), survivor, DEFAULT_HOUSEHOLD_ID, row.id, removed, ...gone, ...here),
      db
        .prepare(`
          INSERT INTO audit_events (id, household_id, entity_type, entity_id, action, detail)
          SELECT ?, ?, 'assistant_intake', ?, 'assistant_intake_followed_survivor', ?
          WHERE EXISTS (SELECT 1 FROM assistant_intake_purchases WHERE household_id = ? AND id = ? AND entry_id = ?)
        `)
        .bind(`audit-${crypto.randomUUID()}`, DEFAULT_HOUSEHOLD_ID, row.id, JSON.stringify({ clientId: row.client_id, from: removed, to: survivor }), DEFAULT_HOUSEHOLD_ID, row.id, survivor)
    );
  }
  return statements;
}

/**
 * The clean-up's own Undo (a statement correction undone, an import rolled
 * back) brings the removed entries back; the purchases that followed them go
 * back too: record, link, marker and trip tag. Runs after the entries are
 * put back in the same batch. `restoredEntryIds` are the entries put back.
 */
export async function buildIntakeFollowBackStatements(db: D1Database, restoredEntryIds: string[]): Promise<D1PreparedStatement[]> {
  if (!restoredEntryIds.length) return [];
  let found: Array<{ id: string; client_id: string; entry_id: string; undo_json: string }>;
  try {
    found = (await db
      .prepare(`
        SELECT id, client_id, entry_id, undo_json FROM assistant_intake_purchases
        WHERE household_id = ? AND undone_at IS NULL AND json_extract(undo_json, '$.followed.from') IN (SELECT value FROM json_each(?))
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(restoredEntryIds))
      .all<{ id: string; client_id: string; entry_id: string; undo_json: string }>()).results;
  } catch {
    return [];
  }
  const statements: D1PreparedStatement[] = [];
  for (const row of found) {
    const followed = parse(row.undo_json).followed as FollowedFrom;
    const back = followed.from;
    const survivor = row.entry_id;
    statements.push(
      db
        .prepare(`
          UPDATE source_links SET entity_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE household_id = ? AND entity_kind = 'entry' AND entity_id = ? AND intake_purchase_id = ? AND ${HERE}
            AND NOT EXISTS (SELECT 1 FROM source_links WHERE household_id = ? AND entity_kind = 'entry' AND entity_id = ?)
        `)
        .bind(back, DEFAULT_HOUSEHOLD_ID, survivor, row.id, DEFAULT_HOUSEHOLD_ID, back, DEFAULT_HOUSEHOLD_ID, back)
    );
    if (followed.marker) {
      statements.push(db
        .prepare("UPDATE transactions SET external_reference = NULL WHERE household_id = ? AND id = ? AND external_reference = ?")
        .bind(DEFAULT_HOUSEHOLD_ID, survivor, `receipt:${row.id}`));
    }
    if (followed.tripEventId) {
      statements.push(db
        .prepare(`
          INSERT INTO trip_event_entries (transaction_id, trip_event_id, household_id, added_by)
          SELECT ?, ?, ?, 'person' WHERE ${HERE} AND EXISTS (SELECT 1 FROM trip_events WHERE id = ?)
          ON CONFLICT (transaction_id) DO NOTHING
        `)
        .bind(back, followed.tripEventId, DEFAULT_HOUSEHOLD_ID, DEFAULT_HOUSEHOLD_ID, back, followed.tripEventId));
    }
    statements.push(
      db
        .prepare(`
          UPDATE assistant_intake_purchases SET entry_id = ?, undo_json = ?, written_json = ?, trip_event_id = ?
          WHERE household_id = ? AND id = ? AND entry_id = ? AND ${HERE}
        `)
        .bind(back, JSON.stringify(followed.undo), JSON.stringify(followed.written), followed.tripEventId, DEFAULT_HOUSEHOLD_ID, row.id, survivor, DEFAULT_HOUSEHOLD_ID, back),
      buildAuditEventStatement(db, {
        entityType: "assistant_intake",
        entityId: row.id,
        action: "assistant_intake_followed_back",
        detail: JSON.stringify({ clientId: row.client_id, from: survivor, to: back })
      })
    );
  }
  return statements;
}

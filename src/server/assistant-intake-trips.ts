// A sender's trips (DOMAIN.md "Sender Trip"; assistant-intake/README.md
// "Trips"): `POST /api/intake/trips` with `{ "operation": … }`. The sending
// app is where a trip is made, renamed, put away and deleted; Monies Map
// follows. A trip is named by the sender's own stable `senderTripId`, paired
// once with a Monies Map trip, so a rename can never make a second trip or
// break the pairing. Every write goes through the existing trip, Splits and
// entry commands, each all-or-nothing with its audit event.
//
// Operations: start, rename, putAway, bringBack, delete (unlink or take
// back, with preview), list, status, bookings, addEntries.

import { deleteEntryRecord } from "../domain/app-repository-entry-commands";
import { loadOpenSplitOwed } from "../domain/app-repository-splits";
import {
  deleteTripEvent,
  loadTripEvents,
  putAwayTripEvent,
  saveTripEvent,
  searchTripEventSuggestions,
  setTripEventEntries,
  TripEventRefusedError
} from "../domain/app-repository-trip-events";
import {
  buildIntakeGroupRename,
  buildIntakeTripLinkInsert,
  buildIntakeTripLinkRename,
  loadIntakeRecordsForTrip,
  loadIntakeTripCounts,
  loadIntakeTripLinks,
  loadTripHoldings,
  stripIntakeFromCertifiedEntry,
  undoIntakePurchase,
  unlinkIntakeTrip,
  type AssistantKeyRecord,
  type IntakeTripLink
} from "../domain/app-repository-assistant-intake";
import { DEFAULT_HOUSEHOLD_ID } from "../domain/app-repository-constants";
import { ASSISTANT_INTAKE_CONTRACT } from "../domain/assistant-intake-config";
import { moneyText, readCreateTrip } from "../domain/assistant-intake";
import { HOME_CURRENCY } from "../domain/trip-event-suggestions";
import { tripEventNameKey, type TripEventDto } from "../domain/trip-events";
import { todayInAppTimeZone } from "../lib/app-calendar";
import { answer, unknownField, unknownFieldAnswer } from "./assistant-intake-answer";
import { dryRunDatabase } from "./dry-run-database";

const SENDER_TRIP_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const OPERATIONS = ["start", "rename", "putAway", "bringBack", "delete", "list", "status", "bookings", "addEntries"] as const;
type Operation = (typeof OPERATIONS)[number];
const MAX_LISTED = 100;
const MAX_ADD = 20;

export const INTAKE_TRIP_OP_MESSAGES = {
  started: (name: string, group: boolean) => `Made the trip ${name}${group ? ", with its own Splits group of the same name" : ""}, and linked it.`,
  linked: (name: string) => `Linked the trip ${name}, as it is in Monies Map.`,
  alreadyLinked: (name: string) => `Already linked: ${name}. Nothing changed.`,
  nameTaken: (name: string) => `A trip called ${name} is already in Monies Map. To use it, start again with its linkTripId.`,
  overlaps: (name: string) => `${name} already covers some of those days. To use it, start again with its linkTripId.`,
  linkedElsewhere: (name: string) => `${name} is already linked to another trip of a sending app.`,
  notLinked: "No trip is linked with this senderTripId. Start it first.",
  tripGone: "The linked trip was deleted in Monies Map. Start it again, or unlink it.",
  renamed: (name: string) => `Renamed the trip to ${name}.`,
  renamedGroup: (name: string) => ` Its Splits group is now ${name} too.`,
  keptTripName: (name: string) => `Kept the trip's name ${name}: it was renamed in Monies Map.`,
  keptGroupName: (name: string) => ` Kept the Splits group's name ${name}: it was renamed in Monies Map.`,
  putAway: (name: string) => `Put ${name} away. Nothing was deleted; bring it back any time.`,
  broughtBack: (name: string) => `Brought ${name} back.`,
  unlinked: (name: string) => `Unlinked ${name}. It stays in Monies Map as an ordinary trip, with everything on it.`,
  previewPrefix: "Preview: nothing was changed.",
  added: (count: number, name: string) => `Put ${count} ${count === 1 ? "entry" : "entries"} on ${name}.`
};

function readSenderTripId(value: unknown) {
  return typeof value === "string" && SENDER_TRIP_ID.test(value.trim()) ? value.trim() : null;
}

function tripView(trip: TripEventDto, link: IntakeTripLink | null, groupName: string | null) {
  return {
    tripId: trip.id,
    name: trip.name,
    ...(trip.startDate ? { startDay: trip.startDate } : {}),
    ...(trip.endDate ? { endDay: trip.endDate } : {}),
    putAway: Boolean(trip.putAway),
    splitsGroup: groupName,
    ...(link ? { senderTripId: link.senderTripId } : {})
  };
}

async function groupNames(db: D1Database) {
  const result = await db.prepare("SELECT id, group_name FROM split_groups WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; group_name: string }>();
  return new Map(result.results.map((row) => [row.id, row.group_name]));
}

/**
 * One trip operation for this key's person. `preview` (delete only) runs the
 * same code against a database that writes nothing.
 */
export async function handleIntakeTrips(env: { DB: D1Database }, key: AssistantKeyRecord, raw: unknown): Promise<Response> {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const unknown = unknownField(body, ASSISTANT_INTAKE_CONTRACT.fields.trips);
  if (unknown) return unknownFieldAnswer(unknown);
  const operation = OPERATIONS.find((item) => item === body.operation) as Operation | undefined;
  if (!operation) {
    return answer(400, { ok: false, code: "operation", error: `operation must be one of ${OPERATIONS.join(", ")}.` });
  }
  const preview = body.preview === true;
  if (preview && operation !== "delete") return answer(400, { ok: false, code: "preview", error: "Only delete can be previewed." });
  const db = preview ? dryRunDatabase(env.DB) : env.DB;
  const [links, tripsLoaded, groups] = await Promise.all([loadIntakeTripLinks(db), loadTripEvents(db), groupNames(db)]);
  const trips = tripsLoaded.tripEvents;
  const linkFor = (tripId: string) => links.find((link) => link.tripEventId === tripId) ?? null;
  const groupOf = (trip: TripEventDto) => (trip.splitGroupId ? groups.get(trip.splitGroupId) ?? null : null);

  if (operation === "list") {
    const open = trips.filter((trip) => !trip.putAway).slice(0, MAX_LISTED);
    return answer(200, { ok: true, trips: open.map((trip) => tripView(trip, linkFor(trip.id), groupOf(trip))) });
  }

  const senderTripId = readSenderTripId(body.senderTripId);
  if (!senderTripId) return answer(400, { ok: false, code: "senderTripId", error: "Give senderTripId: your own stable id for the trip (letters, digits, . - : _, at most 80)." });
  const link = links.find((item) => item.senderTripId === senderTripId) ?? null;
  const linkedTrip = link ? trips.find((trip) => trip.id === link.tripEventId) ?? null : null;

  try {
    if (operation === "start") {
      if (link && linkedTrip) return answer(200, { ok: true, outcome: "already_linked", message: INTAKE_TRIP_OP_MESSAGES.alreadyLinked(linkedTrip.name), trip: tripView(linkedTrip, link, groupOf(linkedTrip)) });
      if (typeof body.linkTripId === "string" && body.linkTripId) {
        const chosen = trips.find((trip) => trip.id === body.linkTripId);
        if (!chosen) return answer(404, { ok: false, code: "trip", error: "That trip is not in this household's Monies Map." });
        const other = linkFor(chosen.id);
        if (other) return answer(409, { ok: false, code: "linked_elsewhere", error: INTAKE_TRIP_OP_MESSAGES.linkedElsewhere(chosen.name) });
        await db.batch(buildIntakeTripLinkInsert(db, { senderTripId, tripEventId: chosen.id, splitGroupId: chosen.splitGroupId ?? null, groupMade: false, writtenName: chosen.name, keyId: key.id }));
        return answer(200, { ok: true, outcome: "linked", message: INTAKE_TRIP_OP_MESSAGES.linked(chosen.name), trip: tripView(chosen, { senderTripId } as IntakeTripLink, groupOf(chosen)) });
      }
      const request = readCreateTrip({ name: body.name, startDay: body.startDay, endDay: body.endDay, ownSplitsGroup: body.ownSplitsGroup ?? true });
      if (typeof request === "string" || !request) return answer(400, { ok: false, code: "start", error: typeof request === "string" ? request.replace(/^createTrip/, "start") : "start needs a name and startDay." });
      const named = trips.find((trip) => tripEventNameKey(trip.name) === tripEventNameKey(request.name));
      if (named) return answer(409, { ok: false, code: "name_taken", error: INTAKE_TRIP_OP_MESSAGES.nameTaken(named.name), candidate: tripView(named, linkFor(named.id), groupOf(named)) });
      const overlap = trips.find((trip) => !trip.putAway && trip.startDate && (trip.endDate ?? trip.startDate) >= request.startDay && trip.startDate <= request.endDay);
      if (overlap) return answer(409, { ok: false, code: "overlaps", error: INTAKE_TRIP_OP_MESSAGES.overlaps(overlap.name), candidate: tripView(overlap, linkFor(overlap.id), groupOf(overlap)) });
      const saved = await saveTripEvent(db, { name: request.name, startDate: request.startDay, endDate: request.endDay }, {
        newSplitGroup: request.ownSplitsGroup ? { name: request.name, currency: HOME_CURRENCY } : null,
        withSave: (ids) => buildIntakeTripLinkInsert(db, { senderTripId, tripEventId: ids.tripEventId, splitGroupId: ids.splitGroupId, groupMade: request.ownSplitsGroup, writtenName: request.name, keyId: key.id })
      });
      return answer(200, { ok: true, outcome: "started", message: INTAKE_TRIP_OP_MESSAGES.started(saved.tripEvent.name, request.ownSplitsGroup), trip: tripView(saved.tripEvent, { senderTripId } as IntakeTripLink, request.ownSplitsGroup ? request.name : null) });
    }

    if (!link) return answer(404, { ok: false, code: "not_linked", error: INTAKE_TRIP_OP_MESSAGES.notLinked });
    if (operation === "delete" && body.mode === "unlink") {
      if (!preview) await unlinkIntakeTrip(db, senderTripId);
      const name = linkedTrip?.name ?? link.writtenName;
      return answer(200, { ok: true, ...(preview ? { preview: true } : {}), outcome: "unlinked", message: `${preview ? `${INTAKE_TRIP_OP_MESSAGES.previewPrefix} ` : ""}${INTAKE_TRIP_OP_MESSAGES.unlinked(name)}`, removed: [], kept: [{ what: "trip", name, why: "Unlinking keeps everything in Monies Map." }] });
    }
    if (!linkedTrip) return answer(410, { ok: false, code: "trip_gone", error: INTAKE_TRIP_OP_MESSAGES.tripGone });
    const trip = linkedTrip;

    if (operation === "rename") {
      const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
      if (!name || name.length > 60 || /:\/\/|www\.|@|=|\d{8,}|[A-Za-z0-9_-]{24,}/i.test(name)) {
        return answer(400, { ok: false, code: "name", error: "rename needs a plain name of at most 60 characters." });
      }
      if (trip.name !== link.writtenName) {
        return answer(200, { ok: true, outcome: "kept", message: INTAKE_TRIP_OP_MESSAGES.keptTripName(trip.name), kept: [{ field: "name", reason: "kept: changed in Monies Map" }], trip: tripView(trip, link, groupOf(trip)) });
      }
      const groupName = link.groupMade && link.splitGroupId ? groups.get(link.splitGroupId) ?? null : null;
      const groupFollows = Boolean(groupName && groupName === link.writtenName);
      const saved = await saveTripEvent(db, { tripEventId: trip.id, name, iconKey: trip.iconKey, startDate: trip.startDate, endDate: trip.endDate, currency: trip.currency, splitGroupId: trip.splitGroupId }, {
        withSave: () => [
          buildIntakeTripLinkRename(db, senderTripId, name),
          ...(groupFollows && link.splitGroupId ? [buildIntakeGroupRename(db, { splitGroupId: link.splitGroupId, from: link.writtenName, to: name })] : [])
        ]
      });
      const message = INTAKE_TRIP_OP_MESSAGES.renamed(name)
        + (groupFollows ? INTAKE_TRIP_OP_MESSAGES.renamedGroup(name) : groupName ? INTAKE_TRIP_OP_MESSAGES.keptGroupName(groupName) : "");
      return answer(200, {
        ok: true,
        outcome: "renamed",
        message,
        ...(groupName && !groupFollows ? { kept: [{ field: "splitsGroup", reason: "kept: changed in Monies Map" }] } : {}),
        trip: tripView(saved.tripEvent, link, groupFollows ? name : groupOf(saved.tripEvent))
      });
    }

    if (operation === "putAway" || operation === "bringBack") {
      const saved = await putAwayTripEvent(db, { tripEventId: trip.id, putAway: operation === "putAway" });
      return answer(200, { ok: true, outcome: operation === "putAway" ? "put_away" : "brought_back", message: operation === "putAway" ? INTAKE_TRIP_OP_MESSAGES.putAway(trip.name) : INTAKE_TRIP_OP_MESSAGES.broughtBack(trip.name), trip: tripView(saved.tripEvent, link, groupOf(saved.tripEvent)) });
    }

    if (operation === "status") {
      const people = await db.prepare("SELECT id, display_name FROM people WHERE household_id = ? AND is_active = 1 ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'partner' THEN 1 ELSE 2 END, created_at, id LIMIT 2").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; display_name: string }>();
      const [first, second] = people.results;
      const [owed, counts] = await Promise.all([
        trip.splitGroupId && first && second ? loadOpenSplitOwed(db, { debtorId: first.id, creditorId: second.id }) : Promise.resolve([]),
        loadIntakeTripCounts(db, trip.id)
      ]);
      const row = owed.find((item) => item.groupId === trip.splitGroupId);
      const owedMinor = row?.owedMinor ?? 0;
      const currency = row?.currency ?? HOME_CURRENCY;
      const balance = !trip.splitGroupId
        ? { text: "This trip follows no Splits group, so it has no balance of its own." }
        : owedMinor === 0
          ? { settled: true, text: "Nobody owes anything." }
          : (() => {
              const [debtor, creditor] = owedMinor > 0 ? [first, second] : [second, first];
              return { owes: debtor.display_name, to: creditor.display_name, amount: Math.abs(owedMinor) / 100, currency, text: `${debtor.display_name} owes ${creditor.display_name} ${moneyText(Math.abs(owedMinor), currency)}.` };
            })();
      return answer(200, {
        ok: true,
        trip: tripView(trip, link, groupOf(trip)),
        settled: Boolean(trip.splitGroupId) && owedMinor === 0 && counts.needsALook === 0,
        balance,
        purchases: counts
      });
    }

    if (operation === "bookings") {
      const found = await searchTripEventSuggestions(db, { tripEventId: trip.id, query: typeof body.search === "string" ? body.search : "", today: todayInAppTimeZone() });
      return answer(200, {
        ok: true,
        trip: tripView(trip, link, groupOf(trip)),
        before: found.before,
        bookings: found.group.entries.slice(0, 50).map((entry) => ({ entryId: entry.id, day: entry.date, name: entry.description, amount: Math.abs(entry.amountMinor) / 100, currency: HOME_CURRENCY }))
      });
    }

    if (operation === "addEntries") {
      const ids = Array.isArray(body.entryIds) ? body.entryIds.filter((id): id is string => typeof id === "string" && id.length <= 80) : [];
      if (!ids.length || ids.length > MAX_ADD) return answer(400, { ok: false, code: "entryIds", error: `Give 1 to ${MAX_ADD} entryIds, from bookings.` });
      const changed = await setTripEventEntries(db, { changes: ids.map((entryId) => ({ entryId, tripEventId: trip.id })), addedBy: "suggestion", onlyEntriesOnNoTrip: true });
      return answer(200, { ok: true, outcome: "added", message: INTAKE_TRIP_OP_MESSAGES.added(changed.changed, trip.name), undoId: changed.undoId });
    }

    // delete, take back what this sender added.
    if (body.mode !== "takeBack") return answer(400, { ok: false, code: "mode", error: "delete needs mode \"unlink\" (keep everything) or \"takeBack\" (undo what was sent under this trip)." });
    return answer(200, { ok: true, ...(preview ? { preview: true } : {}), ...(await takeBack(db, trip, link, preview, groups)) });
  } catch (error) {
    if (error instanceof TripEventRefusedError) return answer(400, { ok: false, code: "trip", error: error.message });
    throw error;
  }
}

/**
 * Takes back what the senders sent under a trip: every purchase on it is
 * undone through the intake's own Undo (an entry it made is deleted with its
 * split; one it matched gets back its note and category); an entry its card
 * statement has certified is never removed, only what was written on it
 * (its note while still as written, its link) and its trip tag; the trip is
 * deleted (with the trip command's own Undo) only when nothing else is on
 * it; the Splits group stays, since the app has no group delete. The answer
 * lists what was removed, what stayed and why. A preview runs the same code
 * writing nothing, and works out what would be left from the same lists.
 */
async function takeBack(db: D1Database, trip: TripEventDto, link: IntakeTripLink, preview: boolean, groups: Map<string, string>) {
  const records = await loadIntakeRecordsForTrip(db, trip.id);
  const certifiedRows = records.length
    ? await db.prepare("SELECT id FROM transactions WHERE household_id = ? AND bank_certification_status = 'statement_certified' AND id IN (SELECT value FROM json_each(?))")
      .bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(records.map((record) => record.entry_id).filter(Boolean))).all<{ id: string }>()
    : { results: [] as Array<{ id: string }> };
  const certified = new Set(certifiedRows.results.map((row) => row.id));
  const removed: Array<{ what: string; name: string }> = [];
  const kept: Array<{ what: string; name: string; why: string }> = [];
  const leavesTrip = new Set<string>();
  for (const record of records) {
    const entryId = record.entry_id ?? "";
    if (entryId && certified.has(entryId)) {
      await stripIntakeFromCertifiedEntry(db, record, trip.id);
      leavesTrip.add(entryId);
      kept.push({ what: "entry", name: record.merchant, why: "Its card statement confirmed it, so it stays; the details sent with it and its trip tag were taken off." });
      continue;
    }
    const result = await undoIntakePurchase(db, record, (id, withDelete) => deleteEntryRecord(db, { entryId: id, withLinkedSplit: true }, withDelete));
    if (result.undone) {
      if (record.outcome === "created" || record.outcome === "completed_tap") {
        if (entryId) leavesTrip.add(entryId);
        removed.push({ what: "entry", name: record.merchant });
      } else if (record.outcome === "updated") {
        // A matched entry was already there; it leaves the trip only if the sender put it on.
        const undo = JSON.parse(record.undo_json || "{}") as { tripEventId?: string | null };
        if (undo.tripEventId && entryId) leavesTrip.add(entryId);
        removed.push({ what: "details", name: record.merchant });
        if (result.kept.length) kept.push({ what: "details", name: record.merchant, why: `Its ${result.kept.join(" and ")} changed in Monies Map since, so they stay.` });
      } else if (record.outcome === "split_only") {
        removed.push({ what: "splits_expense", name: record.merchant });
      } else {
        removed.push({ what: "kept_purchase", name: record.merchant });
      }
    } else {
      kept.push({ what: "purchase", name: record.merchant, why: result.reason });
    }
  }
  const holdings = await loadTripHoldings(db, trip.id, trip.splitGroupId ?? null);
  const others = holdings.entryIds.filter((id) => !leavesTrip.has(id));
  let tripDeleted = false;
  if (!others.length) {
    await deleteTripEvent(db, { tripEventId: trip.id });
    await unlinkIntakeTrip(db, link.senderTripId);
    tripDeleted = true;
    removed.push({ what: "trip", name: trip.name });
  } else {
    kept.push({ what: "trip", name: trip.name, why: `${others.length} ${others.length === 1 ? "entry" : "entries"} not sent by an app ${others.length === 1 ? "is" : "are"} on it.` });
  }
  if (trip.splitGroupId) {
    const name = groups.get(trip.splitGroupId) ?? trip.name;
    kept.push({ what: "splits_group", name, why: "Monies Map does not delete a Splits group; what was undone is in its Splits history." });
  }
  const prefix = preview ? `${INTAKE_TRIP_OP_MESSAGES.previewPrefix} ` : "";
  return {
    outcome: tripDeleted ? "taken_back" : "taken_back_trip_kept",
    message: `${prefix}${preview ? "Would take back" : "Took back"} ${removed.filter((item) => item.what !== "trip").length} of the ${records.length} purchases sent under ${trip.name}${tripDeleted ? ` and ${preview ? "would delete" : "deleted"} the trip` : ""}.`,
    removed,
    kept
  };
}

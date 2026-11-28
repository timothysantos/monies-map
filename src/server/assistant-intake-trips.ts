// A sender's trips (DOMAIN.md "Sender Trip"; assistant-intake/README.md
// "Trips"): `POST /api/intake/trips` with `{ "operation": … }`. The sending
// app is where a trip is made, renamed, re-dated, put away and deleted;
// Monies Map follows. A trip is named by the sender's own stable
// `senderTripId`, paired once with a Monies Map trip, so a rename can never
// make a second trip or break the pairing. Every write goes through the
// existing trip, Splits and entry commands, each all-or-nothing with its
// audit event.
//
// A sender (sameSender: the household's own app through the binding, or a
// person's keys) sees and changes only the pairings it made itself, and takes
// back only the purchases it sent itself.
//
// Operations: start, rename, dates, putAway, bringBack, delete (unlink or
// take back), list, status, bookings, addEntries. `preview: true` runs
// dates or delete against a database that writes nothing.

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
  buildIntakeTripLinkDates,
  buildIntakeTripLinkInsert,
  buildIntakeTripLinkRename,
  countIntakeTripStartsToday,
  ensureIntakeTripLinkDateColumns,
  isBindingKeyId,
  loadIntakeRecordsForTrip,
  loadIntakeTripCounts,
  loadIntakeTripLinks,
  loadTripHoldings,
  sameSender,
  stripIntakeFromCertifiedEntry,
  undoIntakePurchase,
  unlinkIntakeTrip,
  type AssistantKeyRecord,
  type IntakeTripLink
} from "../domain/app-repository-assistant-intake";
import { DEFAULT_HOUSEHOLD_ID } from "../domain/app-repository-constants";
import { ASSISTANT_INTAKE_CONTRACT, ASSISTANT_INTAKE_TRIP_STARTS_PER_DAY } from "../domain/assistant-intake-config";
import { containsCardNumber, CREATE_TRIP_MAX_DAYS, moneyText, readCreateTrip, tripNameLooksSecret } from "../domain/assistant-intake";
import { SplitSettlementLockedError } from "../domain/split-settlement-lock";
import { HOME_CURRENCY } from "../domain/trip-event-suggestions";
import { distinctTripEventName, tripEventNameKey, type TripEventDto } from "../domain/trip-events";
import { todayInAppTimeZone } from "../lib/app-calendar";
import { answer, unknownField, unknownFieldAnswer } from "./assistant-intake-answer";
import { secondsUntilDayFrees } from "./assistant-intake-answer";
import { dryRunDatabase } from "./dry-run-database";
import { buildShortcutAppUrl } from "./shortcut-gateway";

const SENDER_TRIP_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const OPERATIONS = ASSISTANT_INTAKE_CONTRACT.tripOperations;
type Operation = (typeof OPERATIONS)[number];
const PREVIEWABLE: readonly Operation[] = ["delete", "dates"];
const MAX_LISTED = 100;
const MAX_ADD = 20;

function ownGroupWords(trip: string, group: string | null) {
  if (!group) return "";
  return group === trip ? ", with its own Splits group of the same name" : `, with its own Splits group ${group} (a group called ${trip} is already there)`;
}

export const INTAKE_TRIP_OP_MESSAGES = {
  started: (name: string, group: string | null) => `Made the trip ${name}${ownGroupWords(name, group)}, and linked it.`,
  startedSecond: (name: string, asked: string, group: string | null) => `Made a second trip, ${name}${name !== asked ? ` (a trip called ${asked} is already there)` : ""}${ownGroupWords(name, group)}, and linked it. Nothing already in Monies Map was moved onto it.`,
  linked: (name: string) => `Linked the trip ${name}, as it is in Monies Map.`,
  alreadyLinked: (name: string) => `Already linked: ${name}. Nothing changed.`,
  nameTaken: (name: string) => `A trip called ${name} is already in Monies Map. To use it, start again with its linkTripId; to make a separate one anyway, start again with allowSecond: true.`,
  overlaps: (name: string) => `${name} already covers some of those days. To use it, start again with its linkTripId; to make a separate one anyway, start again with allowSecond: true.`,
  linkedElsewhere: (name: string) => `${name} is already linked to another trip of a sending app.`,
  idTakenElsewhere: "This senderTripId is already used by another app. Give the trip an id of your own.",
  notLinked: "No trip is linked with this senderTripId. Start it first.",
  tripGone: "The linked trip was deleted in Monies Map. Start it again, or unlink it.",
  renamed: (name: string) => `Renamed the trip to ${name}.`,
  renamedGroup: (name: string) => ` Its Splits group is now ${name} too.`,
  keptTripName: (name: string) => `Kept the trip's name ${name}: it was renamed in Monies Map.`,
  keptGroupName: (name: string) => ` Kept the Splits group's name ${name}: it was renamed in Monies Map.`,
  dated: (name: string, start: string, end: string) => `${name} now runs ${start === end ? `on ${start}` : `from ${start} to ${end}`}.`,
  datedOutside: (count: number) => ` ${count} ${count === 1 ? "entry on it falls" : "entries on it fall"} outside those days and ${count === 1 ? "stays" : "stay"} on it.`,
  datedSame: (name: string) => `${name} already has those days. Nothing changed.`,
  keptDates: (name: string) => `Kept the days of ${name}: they were changed in Monies Map.`,
  putAway: (name: string) => `Put ${name} away. Nothing was deleted; bring it back any time.`,
  broughtBack: (name: string) => `Brought ${name} back.`,
  unlinked: (name: string) => `Unlinked ${name}. It stays in Monies Map as an ordinary trip, with everything on it.`,
  previewPrefix: "Preview: nothing was changed.",
  added: (count: number, name: string) => `Put ${count} ${count === 1 ? "entry" : "entries"} on ${name}.`,
  bindingOnly: "Bookings are offered only to the household's own app on its Cloudflare account, as they show entries from the whole household.",
  tooManyStarts: `At most ${ASSISTANT_INTAKE_TRIP_STARTS_PER_DAY} trips a day may be started from another app. Start the rest tomorrow, or make them in Monies Map.`,
  keptSettled: "Sent by this app and since settled up on Splits, so it stays. Change it in Monies Map if it should go.",
  cardNumber: (field: string) => `What looks like a card number is in ${field}. Never send card numbers. Nothing was done.`
};

function readSenderTripId(value: unknown) {
  return typeof value === "string" && SENDER_TRIP_ID.test(value.trim()) ? value.trim() : null;
}

// Every string a body carries, with where it is.
function* bodyStrings(value: unknown, path: string): Generator<[string, string]> {
  if (typeof value === "string") yield [path, value];
  else if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* bodyStrings(item, `${path}[${index}]`);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) yield* bodyStrings(item, path ? `${path}.${key}` : key);
}

// Where the sending app can send the person: the trip's own page and its
// Splits group in Monies Map (both behind the household's sign-in; Access
// brings the person back to the same address after signing in).
interface Paths { requestUrl: string; appOrigin?: string }
function appLink(paths: Paths, pathname: string, search = "") {
  const url = buildShortcutAppUrl(pathname, paths.requestUrl, paths.appOrigin);
  url.search = search;
  return url.toString();
}

export function tripPaths(tripId: string, splitGroupId: string | null | undefined) {
  return {
    path: `/trips/${encodeURIComponent(tripId)}`,
    ...(splitGroupId ? { splitsGroupPath: `/splits?${new URLSearchParams({ split_group: splitGroupId }).toString()}` } : {})
  };
}

function tripView(trip: TripEventDto, link: Pick<IntakeTripLink, "senderTripId"> | null, groupName: string | null, paths: Paths) {
  const where = tripPaths(trip.id, trip.splitGroupId);
  return {
    tripId: trip.id,
    name: trip.name,
    ...(trip.startDate ? { startDay: trip.startDate } : {}),
    ...(trip.endDate ? { endDay: trip.endDate } : {}),
    putAway: Boolean(trip.putAway),
    splitsGroup: groupName,
    ...(link ? { senderTripId: link.senderTripId } : {}),
    path: where.path,
    link: appLink(paths, where.path),
    ...(where.splitsGroupPath ? { splitsGroupPath: where.splitsGroupPath, splitsGroupLink: appLink(paths, "/splits", `?${new URLSearchParams({ split_group: trip.splitGroupId! }).toString()}`) } : {})
  };
}

async function groupNames(db: D1Database) {
  const result = await db.prepare("SELECT id, group_name FROM split_groups WHERE household_id = ?").bind(DEFAULT_HOUSEHOLD_ID).all<{ id: string; group_name: string }>();
  return new Map(result.results.map((row) => [row.id, row.group_name]));
}

function readDay(value: unknown) {
  return typeof value === "string" && DAY.test(value.trim()) && !Number.isNaN(Date.parse(`${value.trim()}T00:00:00Z`)) ? value.trim() : null;
}

/**
 * One trip operation for this caller. `preview` (dates and delete) runs the
 * same code against a database that writes nothing.
 */
export async function handleIntakeTrips(env: { DB: D1Database; SHORTCUT_APP_ORIGIN?: string }, key: AssistantKeyRecord, raw: unknown, request: Request): Promise<Response> {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const unknown = unknownField(body, ASSISTANT_INTAKE_CONTRACT.fields.trips);
  if (unknown) return unknownFieldAnswer(unknown);
  const operation = OPERATIONS.find((item) => item === body.operation) as Operation | undefined;
  if (!operation) {
    return answer(400, { ok: false, code: "operation", error: `operation must be one of ${OPERATIONS.join(", ")}.` });
  }
  for (const [path, text] of bodyStrings(body, "")) {
    if (containsCardNumber(text)) return answer(400, { ok: false, code: "card_number", field: path, error: INTAKE_TRIP_OP_MESSAGES.cardNumber(path) });
  }
  if (body.preview !== undefined && typeof body.preview !== "boolean") return answer(400, { ok: false, code: "preview", error: "preview must be true or false." });
  const preview = body.preview === true;
  if (preview && !PREVIEWABLE.includes(operation)) return answer(400, { ok: false, code: "preview", error: "Only dates and delete can be previewed." });
  if (body.allowSecond !== undefined && typeof body.allowSecond !== "boolean") return answer(400, { ok: false, code: "allowSecond", error: "allowSecond must be true or false." });
  const paths: Paths = { requestUrl: request.url, appOrigin: env.SHORTCUT_APP_ORIGIN };
  // The days a sender last wrote are columns added later: made on the real
  // database before a preview switches to the one that writes nothing.
  await ensureIntakeTripLinkDateColumns(env.DB);
  const db = preview ? dryRunDatabase(env.DB) : env.DB;
  const [allLinks, tripsLoaded, groups] = await Promise.all([loadIntakeTripLinks(db, { withDates: true }), loadTripEvents(db), groupNames(db)]);
  const links = allLinks.filter((link) => sameSender(link, key));
  const trips = tripsLoaded.tripEvents;
  const anyLinkFor = (tripId: string) => allLinks.find((link) => link.tripEventId === tripId) ?? null;
  const ownLinkFor = (tripId: string) => links.find((link) => link.tripEventId === tripId) ?? null;
  const groupOf = (trip: TripEventDto) => (trip.splitGroupId ? groups.get(trip.splitGroupId) ?? null : null);
  const view = (trip: TripEventDto, link: Pick<IntakeTripLink, "senderTripId"> | null, groupName = groupOf(trip)) => tripView(trip, link, groupName, paths);

  if (operation === "list") {
    const open = trips.filter((trip) => !trip.putAway).slice(0, MAX_LISTED);
    return answer(200, {
      ok: true,
      trips: open.map((trip) => ({ ...view(trip, ownLinkFor(trip.id)), ...(anyLinkFor(trip.id) && !ownLinkFor(trip.id) ? { linkedByAnotherApp: true } : {}) }))
    });
  }

  const senderTripId = readSenderTripId(body.senderTripId);
  if (!senderTripId) return answer(400, { ok: false, code: "senderTripId", error: "Give senderTripId: your own stable id for the trip (letters, digits, . - : _, at most 80)." });
  const link = links.find((item) => item.senderTripId === senderTripId) ?? null;
  const takenElsewhere = !link && allLinks.some((item) => item.senderTripId === senderTripId);
  const linkedTrip = link ? trips.find((trip) => trip.id === link.tripEventId) ?? null : null;

  try {
    if (operation === "start") {
      if (takenElsewhere) return answer(409, { ok: false, code: "id_taken", error: INTAKE_TRIP_OP_MESSAGES.idTakenElsewhere });
      if (link && linkedTrip) return answer(200, { ok: true, outcome: "already_linked", message: INTAKE_TRIP_OP_MESSAGES.alreadyLinked(linkedTrip.name), trip: view(linkedTrip, link) });
      const starts = await countIntakeTripStartsToday(env.DB, key.id);
      if (starts.count >= ASSISTANT_INTAKE_TRIP_STARTS_PER_DAY) {
        return answer(429, { ok: false, code: "daily", error: INTAKE_TRIP_OP_MESSAGES.tooManyStarts, retry: "later", retryAfterSeconds: secondsUntilDayFrees(starts.oldest, new Date()) });
      }
      if (typeof body.linkTripId === "string" && body.linkTripId) {
        const chosen = trips.find((trip) => trip.id === body.linkTripId);
        if (!chosen) return answer(404, { ok: false, code: "trip", error: "That trip is not in this household's Monies Map." });
        if (anyLinkFor(chosen.id)) return answer(409, { ok: false, code: "linked_elsewhere", error: INTAKE_TRIP_OP_MESSAGES.linkedElsewhere(chosen.name) });
        await db.batch(buildIntakeTripLinkInsert(db, { senderTripId, tripEventId: chosen.id, splitGroupId: chosen.splitGroupId ?? null, groupMade: false, writtenName: chosen.name, keyId: key.id, startDay: chosen.startDate ?? null, endDay: chosen.endDate ?? null }));
        return answer(200, { ok: true, outcome: "linked", message: INTAKE_TRIP_OP_MESSAGES.linked(chosen.name), trip: view(chosen, { senderTripId }) });
      }
      const request = readCreateTrip({ name: body.name, startDay: body.startDay, endDay: body.endDay, ownSplitsGroup: body.ownSplitsGroup ?? true });
      if (typeof request === "string" || !request) return answer(400, { ok: false, code: "start", error: typeof request === "string" ? request.replace(/^createTrip/, "start") : "start needs a name and startDay." });
      const named = trips.find((trip) => tripEventNameKey(trip.name) === tripEventNameKey(request.name));
      const overlap = trips.find((trip) => !trip.putAway && trip.startDate && (trip.endDate ?? trip.startDate) >= request.startDay && trip.startDate <= request.endDay);
      const second = body.allowSecond === true;
      if (named && !second) return answer(409, { ok: false, code: "name_taken", error: INTAKE_TRIP_OP_MESSAGES.nameTaken(named.name), candidate: view(named, ownLinkFor(named.id)) });
      if (overlap && !second) return answer(409, { ok: false, code: "overlaps", error: INTAKE_TRIP_OP_MESSAGES.overlaps(overlap.name), candidate: view(overlap, ownLinkFor(overlap.id)) });
      // A second one, chosen by the person in the sending app: its own name
      // (the name with its month and year when the name is taken, by a trip
      // or by a Splits group it would make) and its own group. Nothing is
      // moved onto it; a purchase with no trip named on a day both cover is
      // put on neither (flag trip_unclear).
      const name = second && named ? distinctTripEventName(request.name, request.startDay, trips.map((trip) => trip.name)) : request.name;
      // Its own group is never a twin of a group already there: one of that
      // name gets the month-year name too.
      const groupName = request.ownSplitsGroup ? distinctTripEventName(name, request.startDay, groups.values()) : null;
      const saved = await saveTripEvent(db, { name, startDate: request.startDay, endDate: request.endDay }, {
        newSplitGroup: groupName ? { name: groupName, currency: HOME_CURRENCY } : null,
        withSave: (ids) => buildIntakeTripLinkInsert(db, { senderTripId, tripEventId: ids.tripEventId, splitGroupId: ids.splitGroupId, groupMade: Boolean(groupName), writtenName: name, keyId: key.id, startDay: request.startDay, endDay: request.endDay, groupName })
      });
      const isSecond = Boolean(second && (named || overlap));
      return answer(200, {
        ok: true,
        outcome: isSecond ? "started_second" : "started",
        message: isSecond ? INTAKE_TRIP_OP_MESSAGES.startedSecond(saved.tripEvent.name, request.name, groupName) : INTAKE_TRIP_OP_MESSAGES.started(saved.tripEvent.name, groupName),
        trip: view(saved.tripEvent, { senderTripId }, groupName)
      });
    }

    if (takenElsewhere || !link) return answer(404, { ok: false, code: "not_linked", error: INTAKE_TRIP_OP_MESSAGES.notLinked });
    if (operation === "delete" && body.mode === "unlink") {
      if (!preview) await unlinkIntakeTrip(db, senderTripId);
      const name = linkedTrip?.name ?? link.writtenName;
      return answer(200, { ok: true, ...(preview ? { preview: true } : {}), outcome: "unlinked", message: `${preview ? `${INTAKE_TRIP_OP_MESSAGES.previewPrefix} ` : ""}${INTAKE_TRIP_OP_MESSAGES.unlinked(name)}`, removed: [], kept: [{ what: "trip", name, why: "Unlinking keeps everything in Monies Map." }] });
    }
    if (!linkedTrip) return answer(410, { ok: false, code: "trip_gone", error: INTAKE_TRIP_OP_MESSAGES.tripGone });
    const trip = linkedTrip;

    if (operation === "rename") {
      const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
      if (!name || name.length > 60 || tripNameLooksSecret(name)) {
        return answer(400, { ok: false, code: "name", error: "rename needs a plain name of at most 60 characters." });
      }
      if (trip.name !== link.writtenName) {
        return answer(200, { ok: true, outcome: "kept", message: INTAKE_TRIP_OP_MESSAGES.keptTripName(trip.name), kept: [{ field: "name", reason: "kept: changed in Monies Map" }], trip: view(trip, link) });
      }
      const groupName = link.groupMade && link.splitGroupId ? groups.get(link.splitGroupId) ?? null : null;
      // The group follows while it still has the name it was made with (the
      // trip's, or its month-year name when that was taken); its new name is
      // never a twin of another group's.
      const groupWritten = link.writtenGroupName ?? link.writtenName;
      const groupFollows = Boolean(groupName && groupName === groupWritten);
      const newGroupName = groupFollows && link.splitGroupId
        ? distinctTripEventName(name, trip.startDate, [...groups].filter(([id]) => id !== link.splitGroupId).map(([, group]) => group))
        : null;
      const saved = await saveTripEvent(db, { tripEventId: trip.id, name, iconKey: trip.iconKey, startDate: trip.startDate, endDate: trip.endDate, currency: trip.currency, splitGroupId: trip.splitGroupId }, {
        withSave: () => [
          buildIntakeTripLinkRename(db, senderTripId, name, newGroupName),
          ...(newGroupName && link.splitGroupId ? [buildIntakeGroupRename(db, { splitGroupId: link.splitGroupId, from: groupWritten, to: newGroupName })] : [])
        ]
      });
      const message = INTAKE_TRIP_OP_MESSAGES.renamed(name)
        + (newGroupName ? INTAKE_TRIP_OP_MESSAGES.renamedGroup(newGroupName) : groupName ? INTAKE_TRIP_OP_MESSAGES.keptGroupName(groupName) : "");
      return answer(200, {
        ok: true,
        outcome: "renamed",
        message,
        ...(groupName && !groupFollows ? { kept: [{ field: "splitsGroup", reason: "kept: changed in Monies Map" }] } : {}),
        trip: view(saved.tripEvent, link, newGroupName ?? groupOf(saved.tripEvent))
      });
    }

    if (operation === "dates") {
      return answer(200, { ok: true, ...(preview ? { preview: true } : {}), ...(await changeDates(db, trip, link, body, preview, view)) });
    }

    if (operation === "putAway" || operation === "bringBack") {
      const saved = await putAwayTripEvent(db, { tripEventId: trip.id, putAway: operation === "putAway" });
      return answer(200, { ok: true, outcome: operation === "putAway" ? "put_away" : "brought_back", message: operation === "putAway" ? INTAKE_TRIP_OP_MESSAGES.putAway(trip.name) : INTAKE_TRIP_OP_MESSAGES.broughtBack(trip.name), trip: view(saved.tripEvent, link) });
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
        trip: view(trip, link),
        settled: Boolean(trip.splitGroupId) && owedMinor === 0 && counts.needsALook === 0,
        balance,
        purchases: counts
      });
    }

    if (operation === "bookings" || operation === "addEntries") {
      // Bookings show entries from the whole household (both people, their
      // amounts): only for the household's own app on its account, never for
      // a key that could be copied off a computer.
      if (!isBindingKeyId(key.id)) return answer(403, { ok: false, code: "binding_only", error: INTAKE_TRIP_OP_MESSAGES.bindingOnly });
    }

    if (operation === "bookings") {
      const found = await searchTripEventSuggestions(db, { tripEventId: trip.id, query: typeof body.search === "string" ? body.search : "", today: todayInAppTimeZone() });
      return answer(200, {
        ok: true,
        trip: view(trip, link),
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
    return answer(200, { ok: true, ...(preview ? { preview: true } : {}), ...(await takeBack(db, trip, link, preview, groups, key)) });
  } catch (error) {
    if (error instanceof TripEventRefusedError) return answer(400, { ok: false, code: "trip", field: operation === "dates" ? "startDay" : operation === "start" ? "name" : "operation", error: error.message });
    throw error;
  }
}

/**
 * A linked trip's days, as the sending app now has them (`dates`: startDay
 * and/or endDay). Like rename, the sender's days are written only while the
 * trip still has the days it last wrote; days changed in Monies Map since
 * are kept and named. Only the dates change: entries already on the trip
 * stay on it, and none is added (the reply counts those now outside).
 */
async function changeDates(
  db: D1Database,
  trip: TripEventDto,
  link: IntakeTripLink,
  body: Record<string, unknown>,
  preview: boolean,
  view: (trip: TripEventDto, link: Pick<IntakeTripLink, "senderTripId"> | null) => ReturnType<typeof tripView>
) {
  const prefix = preview ? `${INTAKE_TRIP_OP_MESSAGES.previewPrefix} ` : "";
  const sentStart = body.startDay === undefined ? undefined : readDay(body.startDay);
  const sentEnd = body.endDay === undefined ? undefined : readDay(body.endDay);
  if (sentStart === null || sentEnd === null || (sentStart === undefined && sentEnd === undefined)) {
    throw new TripEventRefusedError("dates needs startDay and/or endDay as YYYY-MM-DD.");
  }
  const start = sentStart ?? trip.startDate ?? sentEnd!;
  const end = sentEnd ?? (trip.endDate && trip.endDate >= start ? trip.endDate : start);
  if (end < start) throw new TripEventRefusedError("The last day can't be before the first.");
  const span = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
  if (span > CREATE_TRIP_MAX_DAYS) throw new TripEventRefusedError(`A trip may cover at most ${CREATE_TRIP_MAX_DAYS} days.`);
  // Kept when the days were changed in Monies Map since the sender last
  // wrote them. A link made before days were kept has none written: the
  // sender's days apply.
  const written = link.writtenStartDay !== undefined && (link.writtenStartDay !== null || link.writtenEndDay !== null);
  if (written && ((trip.startDate ?? null) !== link.writtenStartDay || (trip.endDate ?? null) !== link.writtenEndDay)) {
    return { outcome: "kept", message: `${prefix}${INTAKE_TRIP_OP_MESSAGES.keptDates(trip.name)}`, kept: [{ field: "dates", reason: "kept: changed in Monies Map" }], trip: view(trip, link) };
  }
  if (trip.startDate === start && trip.endDate === end) {
    return { outcome: "unchanged", message: `${prefix}${INTAKE_TRIP_OP_MESSAGES.datedSame(trip.name)}`, trip: view(trip, link) };
  }
  const outside = await db
    .prepare(`
      SELECT COUNT(*) AS n FROM trip_event_entries AS tee
      INNER JOIN transactions AS t ON t.id = tee.transaction_id AND t.household_id = tee.household_id
      WHERE tee.household_id = ? AND tee.trip_event_id = ? AND (t.transaction_date < ? OR t.transaction_date > ?)
    `)
    .bind(DEFAULT_HOUSEHOLD_ID, trip.id, start, end)
    .first<{ n: number }>();
  const outsideCount = Number(outside?.n ?? 0);
  await saveTripEvent(db, { tripEventId: trip.id, name: trip.name, iconKey: trip.iconKey, startDate: start, endDate: end, currency: trip.currency, splitGroupId: trip.splitGroupId }, {
    withSave: () => [buildIntakeTripLinkDates(db, link.senderTripId, start, end)]
  });
  return {
    outcome: "dated",
    message: `${prefix}${INTAKE_TRIP_OP_MESSAGES.dated(trip.name, start, end)}${outsideCount ? INTAKE_TRIP_OP_MESSAGES.datedOutside(outsideCount) : ""}`,
    ...(outsideCount ? { outside: outsideCount } : {}),
    // The trip as it is now (a preview: as it would be).
    trip: view({ ...trip, startDate: start, endDate: end }, link)
  };
}

/**
 * Takes back what this sender sent under a trip: every purchase it sent on
 * it is undone through the intake's own Undo (an entry it made is deleted
 * with its split; one it matched gets back its note and category, and
 * leaves the trip only if the sender put it on). An entry it made that its
 * card statement has certified is never removed, only what was written on
 * it (its note while still as written, its link) and its trip tag. Each
 * purchase is all-or-nothing on its own; one that cannot be undone (a split
 * already settled up) stays and is named, and the trip is then kept. The
 * trip is deleted (with the trip command's own Undo) only when nothing else
 * is on it; the Splits group stays, since the app has no group delete. A
 * preview runs the same code writing nothing.
 */
async function takeBack(db: D1Database, trip: TripEventDto, link: IntakeTripLink, preview: boolean, groups: Map<string, string>, key: AssistantKeyRecord) {
  const records = (await loadIntakeRecordsForTrip(db, trip.id)).filter((record) => sameSender({ keyId: record.key_id, personId: record.person_id }, key));
  const certifiedRows = records.length
    ? await db.prepare("SELECT id FROM transactions WHERE household_id = ? AND bank_certification_status = 'statement_certified' AND id IN (SELECT value FROM json_each(?))")
      .bind(DEFAULT_HOUSEHOLD_ID, JSON.stringify(records.map((record) => record.entry_id).filter(Boolean))).all<{ id: string }>()
    : { results: [] as Array<{ id: string }> };
  const certified = new Set(certifiedRows.results.map((row) => row.id));
  const removed: Array<{ what: string; name: string }> = [];
  const kept: Array<{ what: string; name: string; why: string }> = [];
  const leavesTrip = new Set<string>();
  // Entries this app sent that stay (settled up since, or confirmed by a
  // statement before Undo could remove them): its own, so never counted as
  // entries it did not send.
  const keptOwn = new Set<string>();
  let stuck = 0;
  for (const record of records) {
    const entryId = record.entry_id ?? "";
    const sentEntry = record.outcome === "created" || record.outcome === "completed_tap";
    // An entry a clean-up replaced with its twin is no longer one this app made.
    const followed = Boolean((JSON.parse(record.undo_json || "{}") as { followed?: unknown }).followed);
    const made = sentEntry && !followed;
    try {
      if (sentEntry && entryId && certified.has(entryId)) {
        // The bank confirmed it: the entry stays, only what was sent comes off.
        await stripIntakeFromCertifiedEntry(db, record, trip.id);
        leavesTrip.add(entryId);
        kept.push({ what: "entry", name: record.merchant, why: "Its card statement confirmed it, so it stays; the details sent with it and its trip tag were taken off. If it was shared, it stays on Splits." });
        continue;
      }
      const result = await undoIntakePurchase(db, record, (id, withDelete) => deleteEntryRecord(db, { entryId: id, withLinkedSplit: true }, withDelete));
      if (result.undone) {
        if (made) {
          if (entryId) leavesTrip.add(entryId);
          removed.push({ what: "entry", name: record.merchant });
        } else if (record.outcome === "updated" || followed) {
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
        stuck += 1;
        if (entryId) keptOwn.add(entryId);
        kept.push({ what: "purchase", name: record.merchant, why: result.reason });
      }
    } catch (error) {
      if (!(error instanceof SplitSettlementLockedError)) throw error;
      stuck += 1;
      if (entryId) keptOwn.add(entryId);
      kept.push({ what: "purchase", name: record.merchant, why: INTAKE_TRIP_OP_MESSAGES.keptSettled });
    }
  }
  const holdings = await loadTripHoldings(db, trip.id, trip.splitGroupId ?? null);
  const others = holdings.entryIds.filter((id) => !leavesTrip.has(id) && !keptOwn.has(id));
  let tripDeleted = false;
  if (!others.length && !stuck) {
    await deleteTripEvent(db, { tripEventId: trip.id });
    await unlinkIntakeTrip(db, link.senderTripId);
    tripDeleted = true;
    removed.push({ what: "trip", name: trip.name });
  } else if (others.length) {
    kept.push({ what: "trip", name: trip.name, why: `${others.length} ${others.length === 1 ? "entry" : "entries"} this app did not send ${others.length === 1 ? "is" : "are"} on it${keptOwn.size ? `, and ${keptOwn.size} it sent ${keptOwn.size === 1 ? "stays" : "stay"} (above)` : ""}.` });
  } else {
    kept.push({ what: "trip", name: trip.name, why: `${keptOwn.size || stuck} ${(keptOwn.size || stuck) === 1 ? "purchase" : "purchases"} this app sent ${(keptOwn.size || stuck) === 1 ? "stays" : "stay"} on it (above), so the trip stays.` });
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

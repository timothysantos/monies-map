// The New trip sheet's "Its own Splits group" choice (lazy with the sheet).
// It starts on for a new trip in a household of two people, who share costs,
// and off when changing a trip, when the household is one person, or when the
// sheet was started from a group that already exists.

import { distinctTripEventName, tripEventNameKey } from "../domain/trip-events";
import { todayInAppTimeZone } from "./app-dates";

/**
 * @param {{ editing: boolean, people: number, startGroupId?: string }} input
 */
export function shouldMakeOwnGroup({ editing, people, startGroupId = "" }) {
  return !editing && people >= 2 && !startGroupId;
}

/**
 * "Its own Splits group" against the groups already there (DOMAIN.md "Trip
 * or Event", "Its own Splits group"): when a group has the typed name, the
 * trip uses that group (`clashGroup`, said in one line), never a dead end;
 * when the person chose a separate one instead, it is made under the name
 * with the trip's month and year (`separateName`, the server's own rule).
 *
 * @param {{ editing: boolean, form: { name: string, startDate?: string, ownGroup: boolean, separateGroup?: boolean }, splitGroups: Array<{ id: string, name: string }>, today?: string }} input
 * @returns {{ clashGroup: { id: string, name: string } | null, separateName: string }}
 */
export function ownGroupChoice({ editing, form, splitGroups, today = todayInAppTimeZone() }) {
  const key = tripEventNameKey(form.name);
  if (editing || !form.ownGroup || !key) return { clashGroup: null, separateName: "" };
  const clash = splitGroups.find((group) => tripEventNameKey(group.name) === key) ?? null;
  if (!clash) return { clashGroup: null, separateName: "" };
  if (!form.separateGroup) return { clashGroup: clash, separateName: "" };
  return { clashGroup: null, separateName: distinctTripEventName(form.name, form.startDate || today, splitGroups.map((group) => group.name)) };
}

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { loadTripEvents } from "./trip-events-api";

/**
 * The trip or event a Splits group belongs to (its `splitGroupId`), for the
 * lead's link back to the trip page (design.md "Trip page": the trip already
 * links to its group). Existing data only: the household's trip list, read
 * through the shared lease once Splits has painted, so a picker or another
 * group joins the same request. Null while it loads, when it fails, when the
 * group has no trip, and for "no group". A put-away trip still has its page,
 * so it keeps the link.
 * @param {string} groupId
 * @returns {{ id: string, name: string, iconKey: string } | null}
 */
export function useSplitGroupTrip(groupId) {
  const queryClient = useQueryClient();
  const [trips, setTrips] = useState(/** @type {any[] | null} */ (null));
  const wanted = Boolean(groupId) && groupId !== "split-group-none";

  useEffect(() => {
    if (!wanted || trips) return undefined;
    const controller = new AbortController();
    loadTripEvents(queryClient, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setTrips(result.tripEvents); })
      .catch(() => {
        // No link back: the group's own page is whole without it.
      });
    return () => controller.abort();
  }, [queryClient, trips, wanted]);

  return findGroupTrip(trips ?? [], wanted ? groupId : "");
}

/**
 * @param {Array<{ id: string, name: string, iconKey: string, splitGroupId?: string }>} trips
 * @param {string} groupId
 */
export function findGroupTrip(trips, groupId) {
  if (!groupId) return null;
  const trip = trips.find((item) => item.splitGroupId === groupId);
  return trip ? { id: trip.id, name: trip.name, iconKey: trip.iconKey } : null;
}

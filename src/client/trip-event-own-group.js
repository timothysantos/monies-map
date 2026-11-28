// The New trip sheet's "Its own Splits group" choice (lazy with the sheet).
// It starts on for a new trip in a household of two people, who share costs,
// and off when changing a trip, when the household is one person, or when the
// sheet was started from a group that already exists.

/**
 * @param {{ editing: boolean, people: number, startGroupId?: string }} input
 */
export function shouldMakeOwnGroup({ editing, people, startGroupId = "" }) {
  return !editing && people >= 2 && !startGroupId;
}

import { loadPageShell } from "./app-shell";

// This module is only for shared route interpretation and context resolution.
// Keep routing rules narrow here; route-specific business logic belongs in the
// relevant page module.
export async function loadRoutePageContext(db: D1Database, selectedViewId: string) {
  return loadPageShell(db, selectedViewId);
}

// Page routes all need the same fallback month behavior when the requested
// route month is not tracked yet.
export function resolveEffectiveMonth(trackedMonths: string[], selectedMonth: string) {
  return trackedMonths.includes(selectedMonth)
    ? selectedMonth
    : trackedMonths[trackedMonths.length - 1] ?? selectedMonth;
}

// A read that needs a value the page context settles (the view, checked
// against the people; the month, checked against the tracked months) starts
// with the value the request asked for, beside the context's own reads, and
// is read again only when the context settles on another value (a view that
// is not a person here, a month with nothing in it). Production waits a
// network trip for every read made after another, so the usual request
// waits one step instead of two (docs/audits/speed-pass-2026-10.md).
export function readAsRequested<K, T>(requested: K, settled: Promise<K>, read: (value: K) => Promise<T>): Promise<T> {
  const early = read(requested);
  // Dropped when the context settles elsewhere: never an unhandled rejection.
  early.catch(() => undefined);
  return settled.then((value) => (value === requested ? early : read(value)));
}

// Route modules should agree on whether a person view is valid or should fall
// back to household.
export function resolvePageViewId(selectedViewId: string, householdPeople: Array<{ id: string; name: string }>) {
  return selectedViewId === "household" || householdPeople.some((person) => person.id === selectedViewId)
    ? selectedViewId
    : "household";
}

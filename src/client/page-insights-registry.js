// Page insights (owner decision, 2026-12-18; design.md "New look", "Page
// insights"; DOMAIN.md "Temporary Thread"). With the new look on, Money
// insights leave the page: <FinancialInsight> draws nothing there and
// publishes what it would have shown to this small registry, and the new
// look's shell offers them from the ask field's left icon, as a temporary
// thread in the Ask layer.
//
// One page's insights at a time: the page on screen publishes them, a
// change of view, month or scope replaces them, and leaving the page clears
// them. Memory only, nothing goes to the server.
//
// Which insights this device has already opened is remembered per page key
// (`monies.pageInsightsSeen.v1` through deviceStorage(), a short hash of
// the page's signals, never their words or an amount), so the icon can
// show a dot when they changed. With money hidden nothing is published but the page
// key and how many insights there are: no line, no amount, no tone.
//
// Lives in the Money insights chunk (only financial-insight.jsx imports
// it). The shell never imports it: a module shared between the new look's
// chunk and this one would become a first-screen file of its own. The two
// talk through window events instead, as "Ask about this" does: every
// change is announced as PAGE_INSIGHTS_EVENT (detail: the entry or null),
// and PAGE_INSIGHTS_REQUEST_EVENT asks for the current one again (the
// shell may load after the page published).

import { deviceStorage } from "./device-storage";

export const PAGE_INSIGHTS_SEEN_KEY = "monies.pageInsightsSeen.v1";
export const PAGE_INSIGHTS_EVENT = "monies:page-insights";
export const PAGE_INSIGHTS_REQUEST_EVENT = "monies:page-insights-request";
const SEEN_VERSION = 1;
const MAX_SEEN_PAGES = 60;

/**
 * @typedef {{ fact: string, think?: string, kind?: string, key?: string }} InsightLineWords
 * @typedef {{
 *   sourceId?: string,
 *   pageKey: string,
 *   page: string,
 *   hidden: boolean,
 *   count: number,
 *   fingerprint: string,
 *   insights?: any,
 *   Thread?: any,
 *   parts?: any,
 *   isNew?: () => boolean
 * }} PageInsightsEntry
 */

/**
 * The key one page's insights are known by: the page and person view (the
 * check-in's memory key, with its Splits group) and what they are about
 * (the month and scope, or the group).
 * @param {{ memoryKey: string, contextKey: string }} checkIn
 */
export function pageInsightsKey(checkIn) {
  return `${checkIn?.memoryKey ?? ""}|${checkIn?.contextKey ?? ""}`;
}

// What a signal is, for "changed": its identity, kind and the number that
// decides whether it moved. Not the composed words: those rotate from visit
// to visit (rests, the year's trivia), which is no change.
function signalMark(signal) {
  return `${signal?.key ?? ""}~${signal?.kind ?? ""}~${signal?.numbers?.primaryMinor ?? ""}`;
}

// A short hash (FNV-1a, 32 bits): enough to tell "changed" on one device,
// and it keeps no words or amounts.
function hash(text) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value.toString(36);
}

/**
 * The fingerprint of a page's insights: their signals, in any order ("" for
 * none, as a calm line is no news).
 * @param {Array<{ key: string, kind?: string, numbers?: { primaryMinor?: number } }> | null | undefined} signals
 */
export function insightsFingerprint(signals) {
  const marks = (Array.isArray(signals) ? signals : []).map(signalMark).sort();
  return marks.length ? hash(marks.join("\n")) : "";
}

/**
 * What the page publishes. With money hidden only the page key and the
 * count go out (the page itself then reads "Reveal money totals…").
 * @param {{ checkIn: any, view: any, moneyHidden: boolean, insights?: any }} input
 * @returns {PageInsightsEntry}
 */
export function pageInsightsEntry({ checkIn, view, moneyHidden, insights = undefined }) {
  const count = view ? 1 + (view.also?.length ?? 0) : 0;
  const base = { pageKey: pageInsightsKey(checkIn), page: String(checkIn?.page ?? ""), count };
  if (moneyHidden) return { ...base, hidden: true, fingerprint: "" };
  return { ...base, hidden: false, fingerprint: insightsFingerprint(checkIn?.signals), insights };
}

/**
 * The registry: the page on screen's insights. With a `target` (the
 * window), each change is announced there and a request is answered.
 * @param {{ target?: EventTarget | null }} [options]
 */
export function createPageInsights({ target = null } = {}) {
  /** @type {PageInsightsEntry | null} */
  let current = null;
  const listeners = new Set();
  const announce = () => {
    target?.dispatchEvent(new CustomEvent(PAGE_INSIGHTS_EVENT, { detail: current }));
  };
  const notify = () => {
    for (const listener of [...listeners]) listener();
    announce();
  };
  target?.addEventListener(PAGE_INSIGHTS_REQUEST_EVENT, announce);
  return {
    /**
     * A page's insights, replacing whatever was there (another view, month
     * or scope of the same page, or the page before).
     * @param {string} sourceId @param {PageInsightsEntry} entry
     */
    publish(sourceId, entry) {
      current = { ...entry, sourceId };
      notify();
    },
    /** The page went: its insights go, unless another page has published since. */
    clear(sourceId) {
      if (!current || current.sourceId !== sourceId) return;
      current = null;
      notify();
    },
    getSnapshot: () => current,
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

export const pageInsights = createPageInsights({ target: typeof window === "undefined" ? null : window });

/** @returns {Record<string, string>} page key → fingerprint last opened */
export function readSeenInsights(storage = deviceStorage()) {
  try {
    const value = JSON.parse(storage?.getItem(PAGE_INSIGHTS_SEEN_KEY) ?? "null");
    if (!value || value.v !== SEEN_VERSION || !value.seen || typeof value.seen !== "object" || Array.isArray(value.seen)) return {};
    return Object.fromEntries(Object.entries(value.seen).filter(([key, print]) => typeof key === "string" && typeof print === "string"));
  } catch {
    return {};
  }
}

/**
 * Remembers that this device opened a page's insights as they are now. The
 * newest page goes last; over the cap the oldest is forgotten.
 * @param {string} pageKey @param {string} fingerprint
 */
export function markInsightsSeen(pageKey, fingerprint, storage = deviceStorage()) {
  if (!pageKey || !fingerprint) return;
  const seen = readSeenInsights(storage);
  delete seen[pageKey];
  seen[pageKey] = fingerprint;
  const keys = Object.keys(seen);
  const kept = Object.fromEntries(keys.slice(Math.max(0, keys.length - MAX_SEEN_PAGES)).map((key) => [key, seen[key]]));
  try {
    storage?.setItem(PAGE_INSIGHTS_SEEN_KEY, JSON.stringify({ v: SEEN_VERSION, seen: kept }));
  } catch {
    // Not remembered on this device: the dot shows again next time.
  }
}

/**
 * The dot: the page's insights changed since this device last opened them
 * (or were never opened here). Never while money is hidden, and never for a
 * page with nothing to show.
 * @param {PageInsightsEntry | null} entry @param {Record<string, string>} seen
 */
export function hasNewInsights(entry, seen) {
  if (!entry || entry.hidden || !entry.fingerprint) return false;
  return seen[entry.pageKey] !== entry.fingerprint;
}

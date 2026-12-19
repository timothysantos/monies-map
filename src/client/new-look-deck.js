import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { newLookCopy } from "./copy/new-look-copy";
import { newLookActions } from "./new-look-bridge";
import { DECK_FOLD_STORAGE_KEY, buildDeck, deckDecisionCount, foldDeck, isDeckFolded, isFoldSwipe, readFold } from "./new-look-deck-model";
import { deckQueryKey, entriesPagePath, householdEntriesPageKey, loadDeckSources, runCardYes } from "./new-look-deck-data";

// Home's decisions, apart from how they are drawn (design.md "New look",
// "Cards waiting"): the card source (the household's deck, grouped, with
// the fold) and its actions (yes through the existing commands with Undo,
// other, later and the fold). Home renders what this returns; a different
// home layout can render the same deck without touching the rules.

const copy = newLookCopy;
// "All clear" shows this long where the card was.
const ALL_CLEAR_MS = 2500;

// Read and written in try/catch inside the page (never at import), so a
// blocked or full store only means the fold is not remembered. Not through
// deviceStorage(): a first-screen module shared with this chunk would be
// split into a first-screen file of its own (check:bundle).
function readStoredFold(today) {
  try {
    return readFold(window.localStorage.getItem(DECK_FOLD_STORAGE_KEY), today);
  } catch {
    return null;
  }
}

function writeStoredFold(fold) {
  try {
    if (fold) window.localStorage.setItem(DECK_FOLD_STORAGE_KEY, JSON.stringify(fold));
    else window.localStorage.removeItem(DECK_FOLD_STORAGE_KEY);
  } catch {
    // Not remembered: the fold lasts for this visit.
  }
}


// A read that failed is tried again after this long, a few times.
const RETRY_MS = 10_000;
const RETRY_MAX = 3;
// Coming back to the page (focus, the tab shown again) reads the cards
// again, at most this often: the other person may have decided some.
const REVISIT_MS = 30_000;

/**
 * The deck's sources for the month, through the required-read lease
 * (query-leases.js), read for the household once the page is usable,
 * again whenever Home is shown again (a navigation back, the app brought
 * back to the front), and again after a failed read.
 */
function useDeckSources({ month, enabled, fetchRequiredQuery }) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => deckQueryKey(month), [month]);
  const hash = hashKey(queryKey);
  const subscribe = useCallback((listener) => queryClient.getQueryCache().subscribe((event) => {
    if (event?.query?.queryHash === hash) listener();
  }), [hash, queryClient]);
  const read = useCallback(() => queryClient.getQueryData(queryKey) ?? null, [queryClient, queryKey]);
  const sources = useSyncExternalStore(subscribe, read, read);
  const [failures, setFailures] = useState(0);
  const lastRead = useRef(0);

  const load = useCallback((bypassCache = false) => {
    if (!fetchRequiredQuery || !month) return Promise.resolve();
    lastRead.current = Date.now();
    const controller = new AbortController();
    return fetchRequiredQuery({
      queryKey,
      bypassCache,
      signal: controller.signal,
      abortMessage: "Cards request aborted.",
      fetcher: ({ signal }) => loadDeckSources({
        month,
        signal,
        // The household's Entries page through Entries' own cache key, so
        // Home and a later visit to Entries share one copy.
        readEntriesPage: ({ month: pageMonth, signal: pageSignal }) => fetchRequiredQuery({
          queryKey: householdEntriesPageKey(pageMonth),
          // A fresh read of the cards is a fresh read of the page too.
          bypassCache,
          signal: pageSignal,
          abortMessage: "Cards request aborted.",
          fetcher: async ({ signal: requestSignal }) => {
            const response = await fetch(entriesPagePath(pageMonth), { cache: "no-store", signal: requestSignal });
            if (!response.ok) throw new Error(`Entries page failed (${response.status}).`);
            return response.json();
          }
        })
      })
    }).then(() => setFailures(0)).catch((error) => {
      if (error?.name !== "AbortError") setFailures((count) => count + 1);
    });
  }, [fetchRequiredQuery, month, queryKey]);

  // The first read, or a fresh one each time Home is shown again (the
  // cards kept from before show meanwhile).
  useEffect(() => {
    if (!enabled) return;
    void load(Boolean(queryClient.getQueryData(queryKey)));
  }, [enabled, load, queryClient, queryKey]);

  // A failed read is tried again, a few times.
  useEffect(() => {
    if (!enabled || failures === 0 || failures > RETRY_MAX) return undefined;
    const timer = window.setTimeout(() => void load(true), RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, failures, load]);

  useEffect(() => {
    if (!enabled) return undefined;
    const revisit = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRead.current >= REVISIT_MS) void load(true);
    };
    window.addEventListener("focus", revisit);
    document.addEventListener("visibilitychange", revisit);
    return () => {
      window.removeEventListener("focus", revisit);
      document.removeEventListener("visibilitychange", revisit);
    };
  }, [enabled, load]);

  return { sources, refresh: () => load(true) };
}

/**
 * @param {{ month: string, today: string, enabled: boolean, fetchRequiredQuery: any }} input
 */
export function useHomeDeck({ month, today, enabled, fetchRequiredQuery }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { sources, refresh } = useDeckSources({ month, enabled, fetchRequiredQuery });
  const [fold, setFold] = useState(() => readStoredFold(today));
  // A group opened with "other": its decisions show one at a time.
  const [openKind, setOpenKind] = useState("");
  // Cards decided on this screen leave at once; the next read agrees.
  const [settled, setSettled] = useState(() => new Set());
  const [decided, setDecided] = useState(0);
  const [done, setDone] = useState(/** @type {null | { text: string, error?: boolean, undo?: () => Promise<void> }} */ (null));
  const [clearing, setClearing] = useState(false);
  const [busy, setBusy] = useState(false);
  const cards = useMemo(() => {
    if (!sources) return [];
    const all = buildDeck(/** @type {any} */ (sources), { openKind });
    return all.filter((card) => !settled.has(card.key) && !(card.itemKeys ?? []).some((key) => settled.has(key)));
  }, [openKind, settled, sources]);
  const folded = cards.length > 0 && isDeckFolded(fold, cards, today);
  const card = folded ? null : cards[0] ?? null;
  const hadCards = useRef(false);
  useEffect(() => {
    if (cards.length) {
      hadCards.current = true;
      return undefined;
    }
    if (!hadCards.current) return undefined;
    hadCards.current = false;
    setClearing(true);
    const timer = window.setTimeout(() => setClearing(false), ALL_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [cards.length]);

  const actions = newLookActions();
  const afterSave = (yes) => {
    const payload = { month: yes.month || month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true };
    if (yes.kind === "split") actions.onSplitMutation?.(payload);
    else actions.onEntryMutation?.(payload);
    void refresh();
  };
  const markSettled = (target, on) => setSettled((current) => {
    const next = new Set(current);
    for (const key of [target.key, ...(target.itemKeys ?? [])]) {
      if (on) next.add(key);
      else next.delete(key);
    }
    return next;
  });

  async function sayYes(target) {
    if (!target || busy) return;
    const { yes } = target;
    if (yes.kind === "open") {
      navigate({ pathname: yes.pathname, search: location.search });
      return;
    }
    setBusy(true);
    markSettled(target, true);
    try {
      const result = await runCardYes(yes);
      setDecided((count) => count + target.count);
      setDone({
        text: copy.done[yes.kind](result.done, yes, result.skipped),
        undo: result.undo ? async () => {
          try {
            await result.undo.run();
            markSettled(target, false);
            setDecided((count) => Math.max(0, count - target.count));
            setDone({ text: copy.done.undone });
            afterSave(yes);
          } catch {
            setDone({ text: copy.done.undoFailed, error: true });
          }
        } : undefined
      });
      afterSave(yes);
    } catch {
      markSettled(target, false);
      setDone({ text: copy.done.failed, error: true });
      // Refused, most often because someone decided it since: read the
      // cards again so a stale one leaves.
      void refresh();
    } finally {
      setBusy(false);
    }
  }

  function chooseOther(target) {
    if (!target) return;
    const other = target.other;
    if (other.kind === "open-group") {
      setOpenKind(other.groupKind);
      return;
    }
    if (other.kind === "entry") {
      // The entry's own editor, as entry-deep-link.js builds the link.
      const params = new URLSearchParams({ view: "household", month: other.month, editing_entry: other.entryId });
      navigate({ pathname: "/entries", search: `?${params.toString()}` });
      return;
    }
    navigate({ pathname: other.pathname, search: location.search });
  }

  function foldNow() {
    const next = foldDeck(cards, today);
    writeStoredFold(next);
    setFold(next);
  }

  function unfold() {
    writeStoredFold(null);
    setFold(null);
  }

  // The card's handle pulled down folds the deck (isFoldSwipe): only from
  // the handle and only with the page at its top, so a scroll never does.
  const swipe = useRef(/** @type {null | { x: number, y: number, scrollY: number }} */ (null));
  const handleTouch = {
    onTouchStart: (event) => {
      const touch = event.touches[0];
      swipe.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY, scrollY: window.scrollY } : null;
    },
    onTouchEnd: (event) => {
      const touch = event.changedTouches[0];
      const start = swipe.current;
      swipe.current = null;
      if (!start || !touch) return;
      if (isFoldSwipe({ onHandle: true, scrollY: Math.max(start.scrollY, window.scrollY), startX: start.x, startY: start.y, endX: touch.clientX, endY: touch.clientY })) foldNow();
    }
  };

  const remaining = deckDecisionCount(cards);
  const state = card ? "cards" : folded ? "folded" : clearing ? "clear" : "idle";
  return {
    state,
    card,
    // The decisions after this one, for the desk's list beside the card.
    upcoming: card ? cards.slice(1) : [],
    remaining,
    position: { index: decided + 1, total: decided + remaining },
    done,
    busy,
    yes: () => sayYes(card),
    other: () => chooseOther(card),
    fold: foldNow,
    unfold,
    undo: () => {
      const undo = done?.undo;
      setDone(null);
      if (undo) void undo();
    },
    handleTouch
  };
}

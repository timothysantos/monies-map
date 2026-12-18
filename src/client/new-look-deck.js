import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { newLookCopy } from "./copy/new-look-copy";
import { newLookActions } from "./new-look-bridge";
import { DECK_FOLD_STORAGE_KEY, buildDeck, deckDecisionCount, foldDeck, isDeckFolded, readFold } from "./new-look-deck-model";
import { deckQueryKey, loadDeckSources, runCardYes } from "./new-look-deck-data";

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

// A finger moved down this far, and clearly down, folds the deck.
const FOLD_SWIPE_PX = 60;

/**
 * The deck's sources for the month, through the required-read lease
 * (query-leases.js), read for the household once the page is usable.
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
  const [failed, setFailed] = useState(false);

  const load = useCallback((bypassCache = false) => {
    if (!fetchRequiredQuery || !month) return Promise.resolve();
    const controller = new AbortController();
    return fetchRequiredQuery({
      queryKey,
      bypassCache,
      signal: controller.signal,
      abortMessage: "Cards request aborted.",
      fetcher: ({ signal }) => loadDeckSources({ month, signal })
    }).then(() => setFailed(false)).catch((error) => {
      if (error?.name !== "AbortError") setFailed(true);
    });
  }, [fetchRequiredQuery, month, queryKey]);

  useEffect(() => {
    if (enabled && !sources && !failed) void load(false);
  }, [enabled, failed, load, sources]);

  return { sources, refresh: () => load(true) };
}

/**
 * The new look's Home (design.md "New look", "Home"; owner changes
 * 2026-12-18): the month block on top (the filling number, the amount a day
 * and the days left, the money against the month, and the strip, always),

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
  const [done, setDone] = useState(/** @type {null | { text: string, tone?: string, undo?: () => Promise<void> }} */ (null));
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
            setDone({ text: copy.done.undoFailed, tone: "short" });
          }
        } : undefined
      });
      afterSave(yes);
    } catch {
      markSettled(target, false);
      setDone({ text: copy.done.failed, tone: "short" });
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

  // The card swiped down folds the deck.
  const swipe = useRef(/** @type {null | { x: number, y: number }} */ (null));
  const cardTouch = {
    onTouchStart: (event) => {
      const touch = event.touches[0];
      swipe.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null;
    },
    onTouchEnd: (event) => {
      const touch = event.changedTouches[0];
      const start = swipe.current;
      swipe.current = null;
      if (!start || !touch) return;
      const dy = touch.clientY - start.y;
      if (dy >= FOLD_SWIPE_PX && dy > 1.5 * Math.abs(touch.clientX - start.x)) foldNow();
    }
  };

  const remaining = deckDecisionCount(cards);
  const state = card ? "cards" : folded ? "folded" : clearing ? "clear" : "idle";
  return {
    state,
    card,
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
    cardTouch
  };
}

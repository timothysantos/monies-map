import { memo, useSyncExternalStore } from "react";

// Just paid on its own (design.md "Cash pad"): the new look's + on a phone
// opens the pad over Entries, loading only the pad's chunk, not Ask's. It
// opens once the chunk is here, not through Suspense, whose reveal React
// holds back for up to 300 ms. Kept out of App.jsx so the shell only
// renders the host and calls open/preload.
let LoadedCashPad = null;
const loadCashPad = () => import("./cash-pad-sheet").then((module) => {
  LoadedCashPad = module.default;
  return LoadedCashPad;
});

/** The + was pressed: start the pad's chunk, so the tap opens it at once. */
export function preloadJustPaid() {
  void loadCashPad().catch(() => undefined);
}

// Ask's mark that the + already showed the pad (the same name as Ask's own
// PAD_SHOWN_STATE, which lives in Ask's chunk), so Type it instead lands on
// the new entry, not the pad again.
export const JUST_PAID_SHOWN_STATE = Object.freeze({ newEntryPadShown: true });

// The new look's Just paid host. The + opens it through this small store,
// so opening the pad re-renders only the host, never the whole shell.
let newLookPadOpenNow = false;
const newLookPadListeners = new Set();
function setNewLookPadOpen(open) {
  newLookPadOpenNow = open;
  for (const listener of [...newLookPadListeners]) listener();
}
export function openJustPaid() {
  if (LoadedCashPad) {
    setNewLookPadOpen(true);
    return;
  }
  loadCashPad().then(() => setNewLookPadOpen(true), () => undefined);
}
function subscribeNewLookPad(listener) {
  newLookPadListeners.add(listener);
  return () => newLookPadListeners.delete(listener);
}
const readNewLookPad = () => newLookPadOpenNow;

/**
 * @param {{ people: any[], accounts: any[], categories: any[], viewId: string, onTypeInstead: () => void, onEntryMutation: (change: any) => void, onSplitMutation: (change: any) => void }} props
 */
function NewLookPadHostView({ people, accounts, categories, viewId, onTypeInstead, onEntryMutation, onSplitMutation }) {
  const open = useSyncExternalStore(subscribeNewLookPad, readNewLookPad, readNewLookPad);
  const CashPadSheet = LoadedCashPad;
  if (!open || !CashPadSheet) return null;
  return (
    <CashPadSheet
      open
      onOpenChange={setNewLookPadOpen}
      people={people}
      accounts={accounts}
      categories={categories}
      viewId={viewId}
      onTypeInstead={() => {
        setNewLookPadOpen(false);
        onTypeInstead();
      }}
      onChanged={(month) => {
        onEntryMutation({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
        onSplitMutation({ month, invalidateEntries: true, invalidateMonth: true, invalidateSummary: true });
      }}
    />
  );
}
export const JustPaidHost = memo(NewLookPadHostView);

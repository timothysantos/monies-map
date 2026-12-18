// Words of the new look's undo bar (undo-bar.jsx; design.md "New look",
// "Undo bar"). Lower case, as the owner-approved mock sets them ("deleted
// Cold Storage · undo"). The lines never name an amount, so they read the
// same with money hidden.
export const undoBarCopy = Object.freeze({
  undo: "undo",
  working: "…",
  dismiss: "Dismiss",
  // A background refresh after a save failed (refresh-notice.js): the save
  // is kept, only the screen may be behind.
  refreshFailed: "saved · couldn't refresh",
  refreshAgain: "try again",
  // Entries and Splits: the record is archived on Splits and the undo
  // restores the same record (restoreSplitRecord), so nothing is retyped.
  tookOffSplits: (name) => `took ${name} off splits`,
  backOnSplits: (name) => `${name} is back on splits`,
  deletedSplit: (name) => `deleted ${name}`,
  restoredSplit: (name) => `${name} is back`,
  thisSplit: "this split",
  thisEntry: "this entry"
});

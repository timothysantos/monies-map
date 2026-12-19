// Entries page copy. It ships with the route that shows it, not with the first
// screen: src/client/copy/en-SG.js holds the copy every page needs.
import { messages } from "./en-SG";

// "Repeats" on an expense (DOMAIN.md "Repeating Charge", "said by hand"):
// the card's row, the row's quiet mark and the note after a save. The sheet
// itself speaks with Subscriptions and bills' words (subscriptions-copy.js).
const REPEATS_EVERY = { monthly: "Every month", quarterly: "Every 3 months", half_yearly: "Every 6 months", yearly: "Every year" };
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthYear = (month) => `${SHORT_MONTHS[Number(String(month).slice(5, 7)) - 1] ?? ""} ${String(month).slice(0, 4)}`;

export const repeatsMessages = {
  label: "Repeats",
  no: "No",
  // "Every 3 months, until Jun 2027".
  value: (series) => `${REPEATS_EVERY[series.period] ?? REPEATS_EVERY.monthly}${series.endsMonth ? `, until ${monthYear(series.endsMonth)}` : ""}`,
  // The row's mark has no words; this is its name for a screen reader.
  mark: (name) => `${name} repeats: details`,
  done: (current) => (current ? `Repeats ${(REPEATS_EVERY[current.period] ?? REPEATS_EVERY.monthly).toLowerCase()}` : "No longer repeats"),
  saveFailed: "That didn't save. Try again."
};

export const entriesMessages = {
  viewing: (label) => `Viewing entries for ${label}`,
  wallet: "By wallet",
  category: "By category",
  person: "By people",
  resetFilters: "Reset filters",
  // The Filters' run of days (entry_day_from, entry_day_to).
  dayFrom: "From",
  dayTo: "To",
  allWallets: "All wallets",
  allCategories: "All categories",
  searchPlaceholder: "Shop, note or amount",
  filter: "Filter",
  filtered: "Filtered",
  allPeople: "All people",
  type: "By type",
  allTypes: "All types",
  totalsLabel: "Entry totals",
  // The Entries top (entries-overview.jsx, design.md "Entries top").
  totals: {
    spentEyebrow: (monthLabel) => `Spent · ${monthLabel}`,
    shareAside: (name) => `${name}'s share`,
    pillShare: (name) => `${name}'s`,
    spendingByCategory: "Spending by category",
    filters: "Filters",
    filtersAll: "All entries",
    filtersOn: (count) => `${count} ${count === 1 ? "filter" : "filters"} on`,
    // The new look's × beside the filters row (owner wording, 2026-12-19).
    clearCategory: "Clear the category filter"
  },
  totalSpend: "Spend",
  totalTransfersOut: "Transfers",
  totalOutflow: "Outflow",
  totalIncome: "Income",
  totalDifference: "Difference",
  dateNet: "Daily net",
  // The new look's row on Splits (owner-approved words, 2026-12-19): the
  // viewer's part beside the amount, "half $11.05" when the split is even.
  splitShareHalf: (amount) => `half ${amount}`,
  splitShareYours: (amount) => `yours ${amount}`,
  addEntry: messages.shell.addEntry,
  editCategory: "Category",
  editDate: "Date",
  editType: "Type",
  editAmount: "Amount",
  editDescription: "Description",
  editWallet: "Wallet",
  editOwner: "Owner",
  editPostDate: "Posted date",
  editTime: "Time",
  editSplit: "Split %",
  editNote: "Note",
  editTransferDirection: "Transfer direction",
  scope: "Scope",
  shared: "Shared",
  offsetsCategory: " • offsets category",
  split: "Split",
  counterpart: "Counterpart",
  doneEdit: "Done",
  cancelEdit: "Cancel",
  saveCategoryPrompt: "Save this category?",
  saveCategoryPromptDetail: "Apply this category change to the entry now.",
  saveCategoryNow: "Save category",
  addToSplits: "Add to splits",
  // The entry edit card (entry-edit-card.jsx, design.md "Lead · Support · Detail").
  // Added by (DOMAIN.md): the bank state chip names the tool that saved a
  // provisional entry, More details says who added it, and a list row
  // carries a small glyph beside its amount.
  source: {
    // The same words as Ask's saved card (copy/ask-copy.js card.bankState).
    applePayProvisional: "Apple Pay · not checked yet",
    askProvisional: "Ask · not checked yet",
    // An entry an assistant saved from a receipt (DOMAIN.md "Assistant
    // Intake"), until the person saves it or its statement confirms it.
    // The sender's own name for itself when its link was kept ("From Receipt
    // box · not checked"), else "another app".
    fromAppProvisional: (label) => `From ${label || "another app"} · not checked`,
    fromApp: (label) => label || "Another app",
    addedBy: "Added by",
    applePayShortcut: "Apple Pay shortcut",
    ask: "Ask",
    addedWithApplePay: "Added with Apple Pay",
    addedInAsk: "Added in Ask"
  },
  editCard: {
    sheetContext: (ownerLabel, monthLabel) => [ownerLabel, monthLabel].filter(Boolean).join(" · "),
    detailsLabel: "Entry details",
    notSet: "Not set",
    clearTime: "Clear time",
    whatWasIt: "What was it?",
    notePlaceholder: "Add a note",
    moreDetails: "More details",
    fewerDetails: "Fewer details",
    moreDetailsOpen: "Date, wallet, time, posted date, type",
    moreDetailsLocked: "Time, posted date, type",
    // The same, when the entry has an Added by row.
    moreDetailsOpenAddedBy: "Date, wallet, time, posted date, type, added by",
    moreDetailsLockedAddedBy: "Time, posted date, type, added by",
    transferOut: "Transfer out",
    transferIn: "Transfer in",
    splits: "Splits",
    viewSplit: "View split",
    // The Splits row of an entry on Splits opens a small menu: View split,
    // and Remove from Splits (keeps the entry, removes only its split).
    splitsMenuLabel: "Splits: View split or Remove from Splits",
    removeFromSplits: "Remove from Splits",
    // Its confirmation: the full words in the title, and a short button
    // ("Remove from Splits" wraps to two lines at 320 px).
    removeFromSplitsTitle: "Remove from Splits?",
    removeFromSplitsNote: "The entry stays in Entries. Only its split on Splits is removed.",
    removeFromSplitsConfirm: "Remove",
    deleteEntry: "Delete entry",
    // Deleting an entry that is also in Splits asks about its split (owner,
    // 2026-12-02). The split is named by its group and share: "half each"
    // for an even share (the app never says 50/50), else the payer's share
    // first ("70/30"). A settled split stays in Splits, so its settled
    // balance never changes.
    deleteLinkedSplit: {
      halfEach: "half each",
      shareLabel: (payerPercent) => `${payerPercent}/${100 - payerPercent}`,
      question: (label) => `This entry is also in Splits${label ? ` (${label})` : ""}. Remove it from Splits too?`,
      settled: (label) => `This entry is also in Splits${label ? ` (${label})` : ""}, and that split is already settled. Deleting the entry keeps the split in Splits, so the settled balance does not change.`,
      removeBoth: "Remove from both",
      keepInSplits: "Keep it in Splits"
    },
    transferMatch: "Transfer match",
    manageTransfer: "Manage transfer"
  },
  // A transfer to someone in the household that says what it pays for
  // (DOMAIN.md "Transfer Purpose"). Owner-approved design, 2026-10-20.
  transferPurpose: {
    label: "What is this for?",
    clear: "Just a transfer",
    rememberedCue: "Set like last month",
    undo: "Undo",
    saving: "Saving...",
    sentChip: (name) => `Transfer to ${name}`,
    receivedChip: (name) => `${name}'s transfer to you`,
    householdChip: (transferLabel, categoryName) => `${transferLabel} · for ${categoryName}`,
    failed: "That didn't save. Try again."
  },
  noSpendBreakdown: "No spend rows in this view.",
  noSpendBreakdownDetail: "Spending shows up here once entries are recorded.",
  noEntries: "No entries match this view.",
  noEntriesFilteredDetail: "Try fewer filters, or a different month.",
  noEntriesYet: "No entries yet.",
  noEntriesYetDetail: "Add one here, or bring in a bank file from Imports.",
  walletViewMismatchTitle: "This wallet is outside the current view.",
  walletViewMismatchDetail: (walletLabel, ownerLabel, viewLabel) => `No entries match ${viewLabel}'s view. ${walletLabel} belongs to ${ownerLabel}, and there are no shared rows for this wallet this month.`,
  walletViewMismatchHouseholdAction: "View household",
  walletViewMismatchOwnerAction: (ownerLabel) => `View ${ownerLabel}`
};

// The one row of chips above the Ask composer (design.md "Ask page"), and
// the question line above it. Pure apart from the handlers it is given:
// which chips show follows the page's mode and the card's state.
//
// - Chat mode, no card: Scan receipt, Add entry, Add expense (Paste is in
//   the + menu).
// - Add mode: "‹ Entries" (or Splits, Ask) first, back to where the person
//   came from (on the phone's Ask page, where the header has its own back
//   link, only while the card is untouched); then a pending question's answers, or what fits the card:
//   Just paid (the quick pad), Scan receipt, Paste, Transfer, Income on an
//   empty expense (with NEW_ENTRY_PAD.justPaidFirst Just paid comes first of
//   all, ahead of the way back, and filled); Split with
//   <partner>, Add a note, Different card once it has content; Swap
//   direction for a transfer; Edit in form last, to the Entries composer or
//   the Splits expense dialog.
// - Saved: the main way on first and filled (Back to Entries or Splits, for
//   a card the + opened there; else Open this entry), Open this entry, Open
//   on Splits when it was shared, Undo. A card the Apple Pay Shortcut saved
//   offers Open this entry, then a category question when it landed in
//   Other, and Splits. A habit's suggestion comes before all of these:
//   Do this (filled), Not this time, Open this entry.
// - A split suggestion (ask-split-suggestion.js), when the person usually
//   splits entries like this one: one question, "You usually split this
//   with <name>. Add it to <group>?", with "Split 50/50 in <group>" (filled)
//   and "Not this time". On a draft it comes after a reader's questions; on
//   the Apple Pay card after the Other question, in place of the plain
//   Splits chips.
//
// These are the card's chips, shown only while the card is the newest
// thing in the conversation; findActiveItem and buildChipRow (below) pick
// the row for whatever is newest.

import { isCardEmpty, isUnchangedSinceUndo, SHARED_OWNER } from "./ask-card-model";
import { canRememberCash } from "./cash-pad-model";
import { cashPadCopy } from "./copy/cash-pad-copy";
import { formatSuggestedShare } from "./ask-split-suggestion";
import { askCopy, formatCardDate } from "./copy/ask-copy";
import { askHabitsCopy } from "./copy/ask-habits-copy";
import { askPlanCopy, formatMonthYear } from "./copy/ask-plan-copy";
import { isZeroDecimalCurrency } from "../domain/cash-entry";
import { isMoneyPrivacyHidden, moneyWithCurrency } from "./formatters";

/** @typedef {{ key: string, label: string, onClick: () => void, primary?: boolean, back?: boolean, disabled?: boolean }} AskChip */

const MAX_OPTION_CHIPS = 4;
const MAX_PLAN_OPTION_CHIPS = 6;
const NOT_A_SPEND_CATEGORY = new Set(["Other", "Transfer", "Income", "Salary", "Other - Income", "Extra Income", "Savings", "Investments"]);

// An amount the person wrote in a currency with no cents, in whole units:
// "IDR 35,000", not "IDR 35,000.00" (cash-entry.ts ZERO_DECIMAL_CURRENCIES).
// Any other amount is moneyWithCurrency's.
function moneyInOwnCurrency(valueMinor, currency = "SGD") {
  if (isMoneyPrivacyHidden() || !isZeroDecimalCurrency(currency) || valueMinor % 100 !== 0) {
    return moneyWithCurrency(valueMinor, currency);
  }
  return `${String(currency).toUpperCase()} ${new Intl.NumberFormat("en-SG").format(valueMinor / 100)}`;
}

export function describeQuestion(question, context) {
  if (!question) {
    return "";
  }
  if (question.reason === "foreign_currency" && question.foreignAmount) {
    return askCopy.questions.foreignAmount(moneyInOwnCurrency(question.foreignAmount.amountMinor, question.foreignAmount.currency));
  }
  if (question.reason === "transfer_from") {
    return askCopy.questions.transferFrom;
  }
  if (["unclear", "old_date", "future_date", "invalid_amount", "unsupported_currency"].includes(question.reason) && !question.options?.length) {
    const label = {
      description: askCopy.card.descriptionLabel,
      amountMinor: askCopy.card.amountLabel,
      date: askCopy.card.rows.date,
      accountId: askCopy.card.rows.wallet
    }[question.field];
    if (label) {
      return askCopy.questions.checkField(label);
    }
  }
  return askCopy.questions[question.field] ?? "";
}

const sameWalletName = (left, right) => String(left ?? "").trim().toLowerCase() === String(right ?? "").trim().toLowerCase();

// A question about the wallet ("Which wallet was it?", or the note that the
// wallet was left off) is answered when the person picks the wallet on the
// card: the question goes, and the card is the newest thing again, with
// Save. Any other question, or any other field, stays as it is.
export function pendingAfterCardChange(pending, patch) {
  if (pending?.kind !== "turn-question" || pending.about !== "wallet") return pending ?? null;
  return patch?.accountId || patch?.transferAccountId ? null : pending;
}

export function describeOption(option, question, context, today) {
  if (option.date) {
    return formatCardDate(option.date, today, { withYear: false });
  }
  if (option.accountId) {
    const accounts = context.accounts ?? [];
    const account = accounts.find((item) => item.id === option.accountId);
    const name = account?.name ?? option.accountName ?? option.accountId;
    // Two wallets with one name read as the wallet picker shows them
    // ("UOB One - Tim"), so the two chips are not the same words.
    const shared = account && accounts.some((other) => other.id !== account.id && other.isActive !== false && sameWalletName(other.name, account.name));
    return shared && account.ownerLabel ? `${name} - ${account.ownerLabel}` : name;
  }
  if (typeof option.amountMinor === "number") {
    return moneyInOwnCurrency(option.amountMinor, option.currency ?? "SGD");
  }
  if (option.personName && typeof option.splitBasisPoints === "number") {
    return askCopy.shareOption(option.personName, Math.round(option.splitBasisPoints / 100));
  }
  if (option.personName) {
    return option.personName;
  }
  return option.value ?? "";
}

// The spend categories this month's entries use most, for a saved entry
// that landed in Other.
export function suggestCategories(entries, categories, limit = 3) {
  const counts = new Map();
  for (const entry of entries ?? []) {
    if (entry.entryType === "expense" && !NOT_A_SPEND_CATEGORY.has(entry.categoryName)) {
      counts.set(entry.categoryName, (counts.get(entry.categoryName) ?? 0) + 1);
    }
  }
  const known = new Set((categories ?? []).map((category) => category.name));
  const ranked = [...counts.entries()]
    .filter(([name]) => known.has(name))
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([name]) => name);
  for (const category of (categories ?? []).slice().sort((left, right) => left.name.localeCompare(right.name))) {
    if (ranked.length >= limit) break;
    if (!NOT_A_SPEND_CATEGORY.has(category.name) && !ranked.includes(category.name)) {
      ranked.push(category.name);
    }
  }
  return ranked.slice(0, limit);
}

function backLabel(intent) {
  return askCopy.backLabels[intent.from] ?? askCopy.backLabels.entries;
}

// The split suggestion's question and its two chips, while the card can
// still take it (not answered, not on Splits).
function suggestionChips(card, splitSuggestion, actions) {
  if (!splitSuggestion || card.variant !== "expense" || card.splitSuggestionAnswer) {
    return null;
  }
  if (card.status === "saved" ? card.saved?.splitExpenseId : card.share.on || card.fields.ownerName === SHARED_OWNER) {
    return null;
  }
  return {
    prompt: askCopy.questions.usualSplit(splitSuggestion.otherPersonName, splitSuggestion.groupName),
    items: /** @type {AskChip[]} */ ([
      {
        key: "suggested-split",
        label: askCopy.chips.suggestedSplit(formatSuggestedShare(splitSuggestion.basisPoints), splitSuggestion.groupName),
        primary: true,
        onClick: actions.acceptSplitSuggestion
      },
      { key: "suggested-split-no", label: askCopy.chips.notThisTime, onClick: actions.declineSplitSuggestion }
    ])
  };
}

// The card suggestion's question and its two chips (ask-card-suggestion.js),
// while the card can still take it. The shop is shown as typed, cut short.
function cardSuggestionChips(card, cardSuggestion, actions) {
  if (!cardSuggestion || card.variant !== "expense" || card.cardSuggestionAnswer) {
    return null;
  }
  const merchant = cardSuggestion.merchant.length > 32 ? `${cardSuggestion.merchant.slice(0, 31).trimEnd()}…` : cardSuggestion.merchant;
  return {
    prompt: askCopy.questions.usualCard(merchant, cardSuggestion.accountName),
    items: /** @type {AskChip[]} */ ([
      { key: "suggested-card", label: askCopy.chips.suggestedCard(cardSuggestion.accountName), primary: true, onClick: actions.acceptCardSuggestion },
      { key: "suggested-card-no", label: askCopy.chips.keepCard(cardSuggestion.currentAccountName), onClick: actions.declineCardSuggestion }
    ])
  };
}

// What the household's habits suggest for a saved entry (ask-habits-ui.jsx
// shows the sentence under the card): "Do this" is the one filled chip and
// comes first, "Not this time" next, and the category and Splits chips it
// would answer wait until it is answered (Ask audit A12).
function habitChips({ habitSuggestion, actions, busy }) {
  if (!habitSuggestion) {
    return null;
  }
  return /** @type {AskChip[]} */ ([
    { key: "habit-apply", label: askHabitsCopy.suggestion.apply, primary: true, disabled: busy, onClick: actions.applyHabit },
    { key: "habit-dismiss", label: askHabitsCopy.suggestion.dismiss, disabled: busy, onClick: actions.dismissHabit }
  ]);
}

// "Remember this for cash" under a saved card whose wallet the person picked
// when Ask asked where the cash came from ("kopi 2.40 cash" with no cash
// wallet; card.cashFor is whose cash): one chip, never applied by itself.
// Once tapped, the line says what it did instead of the chip.
function rememberCashChip(card, context, actions) {
  if (!card.cashFor || !actions.rememberCash) return null;
  const account = (context.accounts ?? []).find((item) => item.id === card.fields.accountId);
  if (card.cashRemembered) return { prompt: cashPadCopy.rememberedCash(card.cashRemembered), chip: null };
  if (!canRememberCash(account, card.cashFor)) return null;
  return { prompt: "", chip: { key: "remember-cash", label: cashPadCopy.rememberCash, onClick: () => actions.rememberCash(card.cashFor, account) } };
}

// The saved card's chips. The filled "Back to Entries" or "Back to Splits"
// is for a card the + opened there; from the Ask tab itself, Open this
// entry is the filled one (Ask audit A25).
function savedChips({ intent, card, context, splitGroups, entries, splitSuggestion, cardSuggestion, habitSuggestion = null, habitBusy = false, actions }) {
  /** @type {AskChip[]} */
  const items = [];
  let prompt = "";
  const remember = rememberCashChip(card, context, actions);
  if (remember?.prompt) prompt = remember.prompt;
  const habit = habitChips({ habitSuggestion, actions, busy: habitBusy });
  if (habit) {
    items.push(...habit, { key: "open-entry", label: askCopy.chips.openEntry, onClick: actions.openEntry });
    if (card.saved?.splitExpenseId) {
      items.push({ key: "open-splits", label: askCopy.chips.openOnSplits, onClick: actions.openOnSplits });
    }
    if (remember?.chip) items.push(remember.chip);
    if (!intent.savedEntryId && !card.saved?.transferLinkedEntryId) {
      items.push({ key: "undo", label: askCopy.chips.undo, onClick: actions.undo });
    }
    return { items, prompt };
  }
  if (intent.savedEntryId) {
    items.push({ key: "open-entry", label: askCopy.chips.openEntry, primary: true, onClick: actions.openEntry });
    // One question at a time: the card first, since the rest follow it.
    const cardAsk = cardSuggestionChips(card, cardSuggestion, actions);
    if (cardAsk) {
      items[0] = { ...items[0], primary: undefined };
      items.push(...cardAsk.items);
      return { items, prompt: cardAsk.prompt };
    }
    if (card.variant === "expense" && card.fields.categoryName === "Other") {
      prompt = askCopy.questions.otherCategory;
      for (const name of suggestCategories(entries, context.categories)) {
        items.push({ key: `category-${name}`, label: name, onClick: () => actions.category(name) });
      }
      items.push({ key: "choose-category", label: askCopy.chips.chooseCategory, onClick: actions.chooseCategory });
    }
    const canShare = card.variant === "expense" && !card.saved?.splitExpenseId && (context.people ?? []).length > 1 && splitGroups.length > 0;
    const suggested = !prompt && canShare ? suggestionChips(card, splitSuggestion, actions) : null;
    if (suggested) {
      // The suggestion's chip is the filled one while it is asked.
      items[0] = { ...items[0], primary: undefined };
      items.push(...suggested.items);
      return { items, prompt: suggested.prompt };
    }
    if (canShare) {
      prompt ||= askCopy.questions.shareOnSplits;
      if (splitGroups.length === 1) {
        items.push({ key: "share", label: askCopy.chips.shareOnSplits, onClick: () => actions.shareSaved(splitGroups[0].id) });
      } else {
        const groups = splitGroups.filter((group) => group.id !== "split-group-none")
          .sort((a, b) => (b.lastAddedAt ?? "").localeCompare(a.lastAddedAt ?? ""));
        const ungrouped = splitGroups.find((group) => group.id === "split-group-none");
        if (ungrouped) groups.push(ungrouped);
        for (const group of groups) {
          items.push({ key: `share-${group.id}`, label: group.id === "split-group-none" ? askCopy.chips.splitWithoutGroup : askCopy.chips.addToGroup(group.name), onClick: () => actions.shareSaved(group.id) });
        }
      }
    }
    if (card.saved?.splitExpenseId) {
      items.push({ key: "open-splits", label: askCopy.chips.openOnSplits, onClick: actions.openOnSplits });
    }
    return { items, prompt };
  }
  if (intent.from === "splits") {
    items.push({ key: "back-splits", label: askCopy.chips.backTo(askCopy.backLabels.splits), primary: true, onClick: actions.backToSplits });
  } else if (intent.mode !== "chat" && intent.from !== "ask") {
    items.push({ key: "back-entries", label: askCopy.chips.backTo(askCopy.backLabels.entries), primary: true, onClick: actions.backToEntries });
  }
  items.push({ key: "open-entry", label: askCopy.chips.openEntry, primary: !items.length || undefined, onClick: actions.openEntry });
  if (card.saved?.splitExpenseId) {
    items.push({ key: "open-splits", label: askCopy.chips.openOnSplits, onClick: actions.openOnSplits });
  }
  if (remember?.chip) items.push(remember.chip);
  // Undo removes the new entry; a transfer already linked to its other side
  // would leave that side changed, so it has no Undo here.
  if (!card.saved?.transferLinkedEntryId) {
    items.push({ key: "undo", label: askCopy.chips.undo, onClick: actions.undo });
  }
  return { items, prompt };
}

export function buildAskChips({ intent, card, context, splitGroups = [], entries = [], today, partner = "", splitSuggestion = null, cardSuggestion = null, habitSuggestion = null, habitBusy = false, headerBack = false, justPaidFirst = false, asideCard = null, actions }) {
  const isAddMode = intent.mode !== "chat";
  if (!card) {
    if (intent.savedEntryId) {
      return { items: /** @type {AskChip[]} */ ([{ key: "back-entries", label: askCopy.chips.backTo(askCopy.backLabels.entries), primary: true, onClick: actions.backToEntries }]), prompt: "" };
    }
    return {
      items: /** @type {AskChip[]} */ ([
        // The unsaved card New chat put aside (Ask audit A10), first.
        ...(asideCard ? [{ key: "bring-back", label: askCopy.chips.bringBack, primary: true, onClick: actions.bringBack }] : []),
        // Paste lives in the message box's + menu: four chips did not fit a
        // phone, and Add expense was cut off (Ask audit A18).
        { key: "scan", label: askCopy.chips.scanReceipt, onClick: actions.scanReceipt },
        { key: "add-entry", label: askCopy.chips.addEntry, onClick: actions.addEntry },
        { key: "add-expense", label: askCopy.chips.addExpense, onClick: actions.addExpense }
      ]),
      prompt: ""
    };
  }
  if (card.status === "saved") {
    return savedChips({ intent, card, context, splitGroups, entries, splitSuggestion, cardSuggestion, habitSuggestion, habitBusy, actions });
  }

  /** @type {AskChip[]} */
  const items = [];
  const question = card.questions?.[0] ?? null;
  // The card question comes before the split question: one at a time.
  const suggested = question ? null : cardSuggestionChips(card, cardSuggestion, actions) ?? suggestionChips(card, splitSuggestion, actions);
  const emptyExpense = !suggested && !question && card.variant !== "transfer" && card.variant !== "income" && isCardEmpty(card);
  // On an empty new expense, Just paid is the next step: first, ahead of the
  // way back, and filled (quick-pad-config.ts NEW_ENTRY_PAD.justPaidFirst).
  if (emptyExpense && justPaidFirst && actions.cash) {
    items.push({ key: "cash", label: askCopy.chips.cash, primary: true, onClick: actions.cash });
  }
  // With the header's back link, the chip is a second way back only for a
  // card nobody has started (docs/flows/ask-flow.md "Back to where you were").
  if (isAddMode && !(headerBack && (card.touched || card.origin))) {
    items.push({ key: "back", label: askCopy.chips.back(backLabel(intent)), back: true, onClick: actions.back });
  }
  // Brought back by Undo and not changed: Discard comes first (Ask audit A11).
  if (isUnchangedSinceUndo(card)) {
    items.push({ key: "discard", label: askCopy.card.discard, onClick: actions.discard });
  }
  let prompt = "";
  if (suggested) {
    prompt = suggested.prompt;
    items.push(...suggested.items);
  } else if (question) {
    prompt = describeQuestion(question, context);
    for (const [index, option] of (question.options ?? []).slice(0, MAX_OPTION_CHIPS).entries()) {
      const label = describeOption(option, question, context, today);
      if (label) {
        items.push({ key: `answer-${index}`, label, onClick: () => actions.answer(question, option) });
      }
    }
  } else if (card.variant === "transfer") {
    items.push({ key: "swap", label: askCopy.chips.swapDirection, onClick: actions.swap });
    items.push({ key: "note", label: askCopy.chips.addNote, onClick: actions.addNote });
  } else if (card.variant === "income") {
    items.push({ key: "note", label: askCopy.chips.addNote, onClick: actions.addNote });
    items.push({ key: "wallet", label: askCopy.chips.differentWallet, onClick: actions.differentWallet });
  } else if (emptyExpense) {
    // Just paid opens the quick pad (design.md "Cash pad"): first after the
    // way back, so it shows without scrolling the row (or first of all, above).
    if (actions.cash && !justPaidFirst) {
      items.push({ key: "cash", label: askCopy.chips.cash, onClick: actions.cash });
    }
    items.push({ key: "scan", label: askCopy.chips.scanReceipt, onClick: actions.scanReceipt });
    items.push({ key: "paste", label: askCopy.chips.paste, onClick: actions.paste });
    items.push({ key: "transfer", label: askCopy.chips.transfer, onClick: () => actions.variant("transfer") });
    items.push({ key: "income", label: askCopy.chips.income, onClick: () => actions.variant("income") });
  } else {
    if ((context.people ?? []).length > 1 && card.fields.ownerName !== SHARED_OWNER) {
      items.push(card.share.on
        ? { key: "share-off", label: askCopy.chips.notShared, onClick: actions.shareOff }
        : { key: "share-on", label: partner ? askCopy.chips.splitWith(partner) : askCopy.chips.shareOnSplits, onClick: actions.shareOn });
    }
    items.push({ key: "note", label: askCopy.chips.addNote, onClick: actions.addNote });
    items.push({ key: "card", label: askCopy.chips.differentCard, onClick: actions.differentWallet });
  }
  if (isAddMode) {
    items.push({ key: "edit-in-form", label: askCopy.chips.editInForm, onClick: actions.editInForm });
  }
  return { items, prompt };
}

// The chip row while an answer, a follow-up question or a view change is
// the newest thing in the conversation (docs/flows/ask-flow.md "Search and
// filter"):
// - a follow-up question: its options only, with the question above;
// - a view change: Switch to <view> first and filled, then the usual chips;
// - an answer: Open in Entries first and filled, then the usual chips.
export function buildFilterChips({ focus, base, viewLabel = "", actions }) {
  const rest = base.items.map((item) => ({ ...item, primary: false }));
  if (focus.kind === "question") {
    const question = focus.questions[0];
    return {
      prompt: question.reason === "unknown" ? askCopy.filter.unknownCategoryQuestion(question.word) : askCopy.filter.questions[question.field] ?? "",
      items: /** @type {AskChip[]} */ (question.options.map((option) => ({
        key: `filter-${question.field}-${option.key}`,
        label: option.label,
        onClick: () => actions.chooseFilterOption(option)
      })))
    };
  }
  if (focus.kind === "view") {
    return {
      prompt: askCopy.filter.switchPrompt,
      items: /** @type {AskChip[]} */ ([{ key: "switch-view", label: askCopy.filter.switchTo(viewLabel), primary: true, onClick: actions.switchView }, ...rest])
    };
  }
  return {
    prompt: base.prompt,
    items: /** @type {AskChip[]} */ ([{ key: "open-in-entries", label: askCopy.chips.openInEntries, primary: true, onClick: actions.openInEntries }, ...rest])
  };
}

// Which thread item owns the chip row and the composer's primary button
// (docs/flows/ask-flow.md "State Flow"): always the newest one.
// - an open follow-up question or view change;
// - else an answer, a money answer, an insight answer or an open check
//   before one that is the newest settled item and sits below the card;
// - else the card, while the person has said nothing since it (a message
//   that changes the card moves it below that message; notes such as
//   "Saved to Entries." do not count);
// - else nothing: the usual chips.
// Status lines ("Reading your message…") never count.
export function findActiveItem({ thread = [], card = null, cardSlot = 0, pending = null }) {
  if (pending) {
    return pending;
  }
  const settled = thread.filter((item) => item.kind !== "status");
  // The reply-source caption is not an item the chips belong to.
  const last = settled.filter((item) => item.kind !== "source").at(-1);
  if (last?.kind === "answer" && (!card || cardSlot < settled.length)) {
    return { kind: "answer", filter: last.filter };
  }
  // A money answer, or the check before one while it is still open.
  if (last?.kind === "money-answer" && (!card || cardSlot < settled.length)) {
    return { kind: "money-answer", itemId: last.id, links: last.answer?.links ?? [] };
  }
  if (last?.kind === "money-check" && last.status === "open" && (!card || cardSlot < settled.length)) {
    return { kind: "money-check", itemId: last.id, candidate: last.candidate };
  }
  // An insight answer: its links and follow-up questions, as a money answer's.
  if (last?.kind === "insight-answer" && (!card || cardSlot < settled.length)) {
    return { kind: "insight-answer", itemId: last.id, links: last.answer?.links ?? [] };
  }
  // A receipt's change card for the entry already there, still to answer.
  if (last?.kind === "change-draft" && last.receiptId && last.status === "draft" && (!card || cardSlot < settled.length)) {
    return { kind: "receipt-change", itemId: last.id, receiptId: last.receiptId };
  }
  if (card && !settled.slice(cardSlot).some((item) => item.kind === "me")) {
    return { kind: "card" };
  }
  return null;
}

// The chip row while a receipt asks which entry it is (several fit): one
// chip per entry ("Toast Box, 12 Nov, $7.60"), then It's a new one and Not
// now. While a receipt's change card waits: It's a new one.
export function buildReceiptChips({ focus, today, actions }) {
  const copy = askCopy.receipts;
  if (focus.kind === "receipt-change") {
    return { prompt: "", items: /** @type {AskChip[]} */ ([{ key: "receipt-new", label: copy.newOne, onClick: () => actions.receiptIsNew(focus.receiptId) }]) };
  }
  return {
    prompt: copy.which,
    items: /** @type {AskChip[]} */ ([
      ...focus.options.map((option) => {
        const day = formatCardDate(option.date, today, { withYear: false });
        return {
          key: `receipt-option-${option.id}`,
          label: option.kind === "tap" ? copy.whichTap(option.description, day) : copy.whichEntry(option.description, day, moneyInOwnCurrency(option.amountMinor ?? 0, option.currency)),
          onClick: () => actions.chooseReceiptEntry(focus.receiptId, option.id)
        };
      }),
      { key: "receipt-new", label: copy.newOne, onClick: () => actions.receiptIsNew(focus.receiptId) },
      { key: "receipt-not-now", label: copy.notNow, onClick: () => actions.receiptNotNow(focus.receiptId) }
    ])
  };
}

// The queue's own chip, first and filled: Next receipt when one is read and
// none is open, or "Back to the 2 left" once only receipts put off remain.
export function withReceiptChips(row, { progress, hasReady, open, actions }) {
  if (!progress?.total || open) return row;
  const chip = hasReady
    ? { key: "receipt-next", label: askCopy.receipts.next, primary: true, onClick: actions.nextReceipt }
    : !progress.working && !progress.left && progress.skipped && progress.total > 1
      ? { key: "receipt-back", label: askCopy.receipts.backToLeft(progress.skipped), primary: true, onClick: actions.backToLeftReceipts }
      : null;
  if (!chip) return row;
  return { ...row, items: [chip, ...row.items.filter((item) => item.key !== chip.key).map((item) => ({ ...item, primary: false }))] };
}

// The chip row for the active item. The card's chips show only while it
// is active; an unsaved card further up is never lost: the row then offers
// "Back to the unsaved entry", which makes it the newest item again. An
// answer for a month with no entries (canOpenAnswer false) has no Entries
// page to open.
export function buildChipRow({ active, intent, card, context, splitGroups = [], entries = [], today, partner = "", splitSuggestion = null, cardSuggestion = null, habitSuggestion = null, habitBusy = false, viewLabel = "", canOpenAnswer = true, moneyLabels = null, headerBack = false, justPaidFirst = false, asideCard = null, actions }) {
  if (active?.kind === "card") {
    return buildAskChips({ intent, card, context, splitGroups, entries, today, partner, splitSuggestion, cardSuggestion, habitSuggestion, habitBusy, headerBack, justPaidFirst, actions });
  }
  const rest = card && card.status !== "saved"
    ? { items: /** @type {AskChip[]} */ ([{ key: "back-to-card", label: askCopy.chips.backToCard, onClick: actions.backToCard }]), prompt: "" }
    : buildAskChips({ intent, card: null, context, today, asideCard: card ? null : asideCard, actions });
  if (!active || (active.kind === "answer" && !canOpenAnswer)) {
    return rest;
  }
  if (active.kind === "money-answer" || active.kind === "insight-answer" || active.kind === "money-check") {
    return buildMoneyChips({ focus: active, base: rest, labels: moneyLabels, actions });
  }
  if (active.kind === "plan-question") {
    return buildPlanQuestionChips({ focus: active, actions });
  }
  if (active.kind === "turn-question") {
    return buildTurnQuestionChips({ focus: active, actions });
  }
  if (active.kind === "receipt-which" || active.kind === "receipt-change") {
    return buildReceiptChips({ focus: active, today, actions });
  }
  // A message that had no connection: Try again first and filled, then the
  // way back to an unsaved card or the usual chips.
  if (active.kind === "retry") {
    return {
      prompt: "",
      items: /** @type {AskChip[]} */ ([
        { key: "retry", label: askCopy.chips.tryAgain, primary: true, onClick: actions.retry },
        ...rest.items.map((item) => ({ ...item, primary: false }))
      ])
    };
  }
  return buildFilterChips({ focus: active, base: rest, viewLabel, actions });
}

// The chip row while a plan draft asks something (docs/flows/ask-flow.md
// "Planning by chat"): which month, which line or whose new line, one chip
// per option and nothing else until one is tapped (or something new is
// said). Two lines with the same name show whose each is.
export function buildPlanQuestionChips({ focus, actions }) {
  const { question } = focus;
  const labels = question.options.map((option) => option.label ?? "");
  const repeated = new Set(labels.filter((label, index) => labels.indexOf(label) !== index));
  const optionLabel = (option) => {
    if (question.field === "month") return formatMonthYear(option);
    if (question.field === "line" && (repeated.has(option.label) || !option.label) && option.ownerLabel) return askPlanCopy.lineWithOwner(option.label, option.ownerLabel);
    return option.label;
  };
  const prompt = question.field === "month"
    ? askPlanCopy.questions.month
    : question.field === "line" ? askPlanCopy.questions.line(question.name) : askPlanCopy.questions.owner(question.line);
  return {
    prompt,
    items: /** @type {AskChip[]} */ (question.options.slice(0, MAX_PLAN_OPTION_CHIPS).map((option, index) => ({
      key: `plan-${question.field}-${typeof option === "string" ? option : option.rowId ?? option.key ?? index}`,
      label: optionLabel(option),
      onClick: () => actions.answerPlanQuestion(option)
    })))
  };
}

// The chip row while Ask asks something back after a turn (docs/flows/
// ask-flow.md "AI first"): the question, and one chip per answer; a tap
// sends the answer as the next message.
export function buildTurnQuestionChips({ focus, actions }) {
  return {
    prompt: focus.question,
    items: /** @type {AskChip[]} */ (focus.options.slice(0, MAX_OPTION_CHIPS).map((option, index) => ({
      key: `turn-${index}-${option}`,
      label: option,
      onClick: () => actions.answerTurnQuestion(option)
    })))
  };
}

// The chip row for a money answer: its links to the screens (the first
// filled: Open in Entries, Open Month or Open Splits), then the usual
// chips. For the check before an answer: resolve it through the existing
// routes (Mark as settlement or Link as transfer, filled) or keep it as it
// is (It's real spending), and nothing else until one is tapped.
export function buildMoneyChips({ focus, base, labels = null, actions }) {
  if (focus.kind === "money-check") {
    return {
      prompt: "",
      items: /** @type {AskChip[]} */ ([
        { key: "skew-resolve", label: labels?.resolve ?? "", primary: true, onClick: actions.resolveCheck },
        { key: "skew-keep", label: labels?.keep ?? "", onClick: actions.keepCheck }
      ])
    };
  }
  const rest = base.items.map((item) => ({ ...item, primary: false }));
  return {
    prompt: base.prompt,
    items: /** @type {AskChip[]} */ ([
      ...focus.links.map((link, index) => ({ key: `money-link-${link.kind}-${index}`, label: link.label, primary: index === 0, onClick: () => actions.openAnswerLink(link) })),
      ...rest
    ])
  };
}

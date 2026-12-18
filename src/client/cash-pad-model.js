// The quick pad's view model (design.md "Cash pad"), pure: the quiet line,
// "Paid with", the Again chips, the waiting taps, the chips after Save, the
// rows that need a few words, the waiting list's labels and the Save body.
// The pad component only draws what this returns.

import { formatCashAmount, formatCashFigure, isPadDefaultDescription, padTextToMinor } from "../domain/cash-entry";
import { cashPadCopy } from "./copy/cash-pad-copy";

const NOT_A_CHIP = new Set(["Other", "Other - Income", "Transfer", "Income", "Salary", "Extra Income", "Savings", "Investments"]);
export const CASH_CATEGORY_CHIPS = 3;

/**
 * The quiet line under the title: "Tim's cash · IDR · Today · Tim", or the
 * card's name when it was paid by card: "UOB One · IDR · Today · Tim".
 * @param {{ walletName?: string | null, currency: string, date: string, today: string, personName: string }} input
 */
export function describeCashLine({ walletName, currency, date, today, personName }) {
  const day = date === today ? cashPadCopy.today : cashPadCopy.yesterday;
  return [walletName || cashPadCopy.chooseWallet, currency, day, personName].filter(Boolean);
}

export const DETAILS_CLOSED = Object.freeze({ open: false, saveOnPick: false });

/**
 * Whether "Remember this for cash" may be offered for the wallet a person
 * just picked for a cash payment: an active cash account of their own or a
 * joint one, the wallets the Payment ways command accepts for it (`only:
 * "cash"`, app-repository-payment-ways.ts). A bank account picked for cash
 * is never offered: cash means a cash account.
 * @param {{ kind?: string, isActive?: boolean, ownerPersonId?: string, isJoint?: boolean } | null | undefined} account
 * @param {string} personId
 */
export function canRememberCash(account, personId) {
  return Boolean(account && personId && account.isActive !== false && account.kind === "cash"
    && (account.ownerPersonId === personId || account.isJoint));
}

/**
 * The details panel behind the quiet line, and whether a wallet picked in
 * it saves the payment. Save asking which wallet ("asked") opens it ready to
 * save on the pick: the person already said Save, and Undo follows. The
 * quiet line ("line") and Done ("done") open and close it by hand, and a
 * panel touched by hand never saves on a pick. A finished save ("sent":
 * saved, waiting, or refused for another reason) closes it, so what
 * happened shows where the keys were.
 * @param {{ open: boolean, saveOnPick: boolean }} details
 * @param {"asked" | "line" | "done" | "sent"} event
 */
export function nextCashDetails(details, event) {
  if (event === "asked") return { open: true, saveOnPick: true };
  if (event === "line") return { open: !details.open, saveOnPick: false };
  return DETAILS_CLOSED;
}

/**
 * "Paid with": Cash first, then the person's own cards as the server
 * ordered them (most recently used first). Names only.
 * @param {Array<{ id: string, name: string }>} cards
 */
export function payWayChoices(cards = []) {
  return [{ value: "cash", label: cashPadCopy.cash }, ...cards.map((card) => ({ value: card.id, label: card.name }))];
}

/** "Periplus Bali, 14:02": a tap Apple Pay sent without its amount. */
export function tapButtonLabel(tap) {
  return cashPadCopy.taps.button(tap.merchant, tap.time);
}

/**
 * One payment that needs a few words: "Rp 85,000 · 14:02 · UOB One";
 * while money is hidden, no figure: "14:02 · UOB One".
 */
export function quickRowLabel(entry, areTotalsVisible, today) {
  const when = entry.time || (entry.date === today ? cashPadCopy.today : entry.date);
  return [areTotalsVisible ? formatCashAmount(entry.amountMinor, entry.currency) : "", when, entry.accountName].filter(Boolean).join(" · ");
}

/** "Coffee 35,000"; names only while money is hidden. */
export function againChipLabel(chip, areTotalsVisible) {
  return areTotalsVisible ? `${chip.description} ${formatCashFigure(chip.amountMinor, chip.currency)}` : chip.description;
}

/** "Coffee, Rp 35,000"; the name only while money is hidden. */
export function savedWhat({ description, amountMinor, currency }, areTotalsVisible) {
  return areTotalsVisible ? `${description}, ${formatCashAmount(amountMinor, currency)}` : description;
}

/**
 * The category chips after Save, in the Category Guess order: the guess for
 * the description first, then the person's most used cash categories, each
 * once, never the category it already has or a catch-all, and only the
 * household's own categories.
 */
export function cashCategoryChips({ current, guess = null, usual = [], categoryNames = [] }) {
  const known = new Set(categoryNames);
  const chips = [];
  for (const name of [guess, ...usual]) {
    if (!name || NOT_A_CHIP.has(name) || name === current || !known.has(name) || chips.includes(name)) continue;
    chips.push(name);
    if (chips.length >= CASH_CATEGORY_CHIPS) break;
  }
  return chips;
}

/**
 * The Save body. `again` (an Again chip the person tapped) fills the
 * description, category and note; the amount is what is on the pad.
 * `cardId`: paid by one of the person's cards. `tapId`: the amount for a
 * waiting Apple Pay tap (its shop and card come from the tap).
 * `newPayment`: saved although a tap on that card waits.
 */
// `description` and `categoryName`: what the person typed and chose on the
// pad before Save (2026-12-18). A typed shop is a different payment from the
// Again chip's: none of the chip's words, category or note go with it. A
// category chosen on the pad, Other included, is the person's: the chip's
// never replaces it (Other is sent as no category).
export function buildCashBody({ requestId, personId, padText, currency, date, accountId = "", again = null, cardId = "", tapId = "", newPayment = false, description = "", categoryName = "" }) {
  const amountMinor = padTextToMinor(padText, currency);
  if (!amountMinor) return null;
  if (tapId) {
    return { requestId, personId, amountMinor, currency, date, tapId };
  }
  return {
    requestId,
    personId,
    amountMinor,
    currency,
    date,
    ...(cardId ? { way: "card", accountId: cardId } : accountId ? { accountId } : {}),
    ...(cardId && newPayment ? { newPayment: true } : {}),
    ...((() => {
      const typed = description.trim();
      const fromAgain = typed ? null : again;
      const category = categoryName || fromAgain?.categoryName || "";
      return {
        ...(typed ? { description: typed } : fromAgain?.description ? { description: fromAgain.description } : {}),
        ...(category && category !== "Other" ? { categoryName: category } : {}),
        ...(fromAgain?.note ? { note: fromAgain.note } : {})
      };
    })())
  };
}

/** "Rp 35,000" on a pad that typed "35000" (whole units, grouped). */
export function padAmountText(padText, currency) {
  const minor = padTextToMinor(padText, currency);
  return minor ? formatCashAmount(minor, currency) : formatCashAmount(0, currency);
}

/**
 * The new look's recent shops under "where" (owner-approved mock): the
 * shops of the person's recent payments the pad already has (the Again
 * chips from the defaults read), so no request of their own. One word per
 * shop, newest first, at most `limit`; the pad's own "Cash" or "Card
 * payment" name is not a shop. Each sets the shop and its last category, never the
 * amount.
 * @param {Array<{ description?: string, categoryName?: string | null }>} again
 * @returns {Array<{ shop: string, categoryName: string }>}
 */
export function recentShopWords(again = [], limit = 4) {
  const seen = new Set();
  const words = [];
  for (const chip of again) {
    const shop = String(chip?.description ?? "").trim();
    const key = shop.toLowerCase();
    if (!shop || seen.has(key) || isPadDefaultDescription(shop)) continue;
    seen.add(key);
    words.push({ shop, categoryName: chip.categoryName ?? "" });
    if (words.length >= limit) break;
  }
  return words;
}

/**
 * The new look's Save names the amount being saved ("save $84.20"); with
 * money hidden, or nothing typed yet, it is the plain word.
 * @param {{ padText: string, currency: string, areTotalsVisible: boolean }} input
 */
export function padSaveLabel({ padText, currency, areTotalsVisible }) {
  const minor = padTextToMinor(padText, currency);
  if (!minor || !areTotalsVisible) return cashPadCopy.newLook.saveBare;
  return cashPadCopy.newLook.save(formatCashAmount(minor, currency));
}

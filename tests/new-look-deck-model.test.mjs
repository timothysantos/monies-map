import assert from "node:assert/strict";
import test from "node:test";

import {
  DECK_MAX,
  buildDeck,
  buildDeckItems,
  canActOnCard,
  cardWhoseLine,
  dayAfter,
  deckDecisionCount,
  entriesLeftInOther,
  foldDeck,
  groupDeck,
  isDeckFolded,
  isFoldSwipe,
  readFold
} from "../src/client/new-look-deck-model.js";

const TODAY = "2026-12-18";
const entry = (overrides) => ({
  id: "e1",
  date: "2026-12-16",
  description: "Cold Storage",
  accountName: "UOB One",
  categoryName: "Other",
  entryType: "expense",
  ownershipType: "direct",
  ownerName: "Serene",
  amountMinor: 4_210,
  ...overrides
});
const sharedGroup = {
  key: "fairprice",
  shopName: "FairPrice",
  groupId: "split-group-none",
  groupName: "Non-group expenses",
  basisPoints: 5000,
  ownerPersonId: "person-serene",
  ownerName: "Serene",
  payerPersonId: "person-serene",
  payerName: "Serene",
  payerShareBasisPoints: 5000,
  otherPersonId: "person-ethan",
  otherPersonName: "Ethan",
  currency: "SGD",
  entries: [{ id: "s1", date: "2026-12-17", description: "FAIRPRICE XTRA", amountMinor: 8_420, currency: "SGD", ownerPersonId: "person-serene", ownerName: "Serene" }]
};
const pair = { fromEntryId: "t-out", toEntryId: "t-in", date: "2026-12-01", amountMinor: 150_000, currency: "SGD", fromAccountName: "DBS", toAccountName: "UOB One" };
const others = (count, guess = "Groceries") => Array.from({ length: count }, (_, index) => ({ entry: entry({ id: `o${index}`, date: `2026-12-${String(10 + index).padStart(2, "0")}`, amountMinor: 1_000 + index }), guess }));

test("only spending left in Other is a source, newest first, at most twelve", () => {
  const entries = [
    entry({ id: "old", date: "2026-12-01" }),
    entry({ id: "new", date: "2026-12-17" }),
    entry({ id: "income", entryType: "income" }),
    entry({ id: "food", categoryName: "Food" }),
    entry({ id: "refund", amountMinor: -500 }),
    ...Array.from({ length: 14 }, (_, index) => entry({ id: `x${index}`, date: "2026-12-10" }))
  ];
  const picked = entriesLeftInOther(entries);
  assert.equal(picked.length, 12);
  assert.equal(picked[0].id, "new");
  assert.ok(!picked.some((item) => ["income", "food", "refund"].includes(item.id)));
  assert.deepEqual(entriesLeftInOther(null), []);
});

test("single decisions stay single cards, each with its existing command", () => {
  const deck = buildDeck({
    otherEntries: [{ entry: entry({}), guess: "Groceries" }],
    clearPairs: [pair],
    sharedGroups: [sharedGroup],
    waitingFiles: { count: 2, newestDate: "2026-12-18" }
  });
  assert.deepEqual(deck.map((card) => card.kind), ["transfer", "files", "shared", "category"], "same size: by urgency");
  assert.ok(deck.every((card) => !card.group && card.count === 1));
  const [transfer, files, shared, category] = deck;
  assert.deepEqual(transfer.yes, { kind: "link", fromEntryId: "t-out", toEntryId: "t-in" });
  assert.equal(transfer.detail, "DBS to UOB One");
  assert.deepEqual(files.yes, { kind: "open", pathname: "/imports" });
  assert.equal(files.fileCount, 2);
  assert.deepEqual(shared.yes, { kind: "split", entryId: "s1", splitGroupId: "split-group-none", payerShareBasisPoints: 5000 });
  assert.equal(shared.yesWords, "add to Splits, half each with Ethan");
  assert.deepEqual(deck.map((card) => card.yesButton), ["yes, link them", "yes, open Imports", "yes, add it", "yes, file it"]);
  assert.deepEqual(category.yes, { kind: "category", entryId: "e1", categoryName: "Groceries", month: "2026-12" });
  assert.deepEqual(category.other, { kind: "entry", entryId: "e1", month: "2026-12" });
});

test("like decisions become one card with one yes; the biggest group comes first", () => {
  const deck = buildDeck({
    otherEntries: [...others(6), { entry: entry({ id: "food1" }), guess: "Food" }],
    clearPairs: [pair, { ...pair, fromEntryId: "t2-out", toEntryId: "t2-in", amountMinor: 50_000 }],
    sharedGroups: [{ ...sharedGroup, entries: [...sharedGroup.entries, { ...sharedGroup.entries[0], id: "s2" }] }],
    waitingFiles: { count: 3, newestDate: TODAY }
  });
  assert.deepEqual(deck.map((card) => [card.kind, card.count]), [["category", 7], ["transfer", 2], ["shared", 2], ["files", 1]]);
  const [category, transfer, shared] = deck;
  assert.equal(category.title, "7 left in Other");
  assert.equal(category.yesWords, "file all 7 by best guess");
  assert.equal(category.yesButton, "yes, file all 7", "the button names the yes");
  assert.equal(category.yes.kind, "category");
  assert.equal(category.yes.changes.length, 7);
  assert.deepEqual(category.yes.changes.find((change) => change.entryId === "food1"), { entryId: "food1", categoryName: "Food" }, "each by its own best guess");
  assert.deepEqual(category.other, { kind: "open-group", groupKind: "category" });
  assert.equal(transfer.title, "2 transfers to link");
  assert.equal(transfer.yesButton, "yes, link all 2");
  assert.equal(transfer.note, "you can unlink them later from either entry's details", "said before the tap");
  assert.deepEqual(transfer.yes, { kind: "link", pairs: [{ fromEntryId: "t-out", toEntryId: "t-in" }, { fromEntryId: "t2-out", toEntryId: "t2-in" }] });
  assert.equal(transfer.amountMinor, 200_000);
  assert.equal(shared.title, "2 usually shared");
  assert.deepEqual(shared.yes.items.map((item) => item.entryId), ["s1", "s2"]);
  assert.equal(cardWhoseLine(category), "the household's · either of you");
  assert.equal(deckDecisionCount(deck), 12);
});

test("'other' on a group opens its decisions one at a time", () => {
  const items = buildDeckItems({ otherEntries: others(3), clearPairs: [pair] });
  const opened = groupDeck(items, { openKind: "category" });
  assert.deepEqual(opened.map((card) => card.kind), ["transfer", "category", "category", "category"]);
  assert.ok(opened.every((card) => !card.group));
  assert.equal(groupDeck(items).length, 2, "closed again: one group and the pair");
});

test("an Other entry with no guess, or a guess of Other, makes no card", () => {
  const deck = buildDeck({
    otherEntries: [
      { entry: entry({ id: "a" }), guess: null },
      { entry: entry({ id: "b" }), guess: "Other" },
      { entry: entry({ id: "c" }), guess: "  " },
      { entry: entry({ id: "d", categoryName: "Food" }), guess: "Groceries" }
    ]
  });
  assert.deepEqual(deck, []);
});

test("an uneven usual split names both shares", () => {
  const [card] = buildDeck({ sharedGroups: [{ ...sharedGroup, basisPoints: 7000 }] });
  assert.equal(card.yesWords, "add to Splits, Serene 70%, Ethan 30%");
});

test("cards are the household's: either person may decide any card", () => {
  const deck = buildDeck({ otherEntries: [{ entry: entry({ ownerName: "Serene" }), guess: "Groceries" }], sharedGroups: [sharedGroup] });
  for (const card of deck) {
    assert.equal(canActOnCard(card, "person-ethan"), true, "Ethan may decide Serene's card");
    assert.equal(canActOnCard(card, "person-serene"), true);
    assert.equal(canActOnCard(card, "household"), true);
    assert.match(cardWhoseLine(card), /· either of you$/);
  }
  assert.equal(cardWhoseLine(deck.find((card) => card.kind === "category")), "Serene's UOB One · either of you");
  assert.equal(canActOnCard(null, "person-ethan"), false, "no card, nothing to act on");
  assert.equal(canActOnCard(deck[0], ""), false, "nobody signed in acts on nothing");
});

test("a shared entry names no owner on its Other card", () => {
  const [card] = buildDeck({ otherEntries: [{ entry: entry({ ownershipType: "shared", ownerName: "Ethan" }), guess: "Food" }] });
  assert.equal(cardWhoseLine(card), "UOB One · either of you");
});

test("the folded deck stays folded until tomorrow or a new decision", () => {
  const deck = buildDeck({ otherEntries: others(3), clearPairs: [pair] });
  const fold = foldDeck(deck, TODAY);
  assert.equal(fold.until, "2026-12-19");
  assert.deepEqual(fold.keys, ["category:o0", "category:o1", "category:o2", `transfer:t-out:t-in`], "a group's own decisions, not the group");
  assert.equal(isDeckFolded(fold, deck, TODAY), true);
  assert.equal(isDeckFolded(fold, deck, "2026-12-19"), false, "tomorrow it opens");
  // A decision done since keeps it folded; a new one opens it.
  assert.equal(isDeckFolded(fold, buildDeck({ otherEntries: others(2), clearPairs: [pair] }), TODAY), true);
  assert.equal(isDeckFolded(fold, buildDeck({ otherEntries: others(4), clearPairs: [pair] }), TODAY), false, "a new decision arrived");
  assert.equal(isDeckFolded(null, deck, TODAY), false);
  // Kept on the device as JSON; a stale or broken one is no fold.
  assert.deepEqual(readFold(JSON.stringify(fold), TODAY), fold);
  assert.equal(readFold(JSON.stringify(fold), "2026-12-19"), null);
  assert.equal(readFold("not json", TODAY), null);
  assert.equal(readFold(JSON.stringify({ until: "soon", keys: [] }), TODAY), null);
  assert.equal(dayAfter("2026-12-31"), "2027-01-01");
});

test("the deck holds at most thirty decisions and no decision twice", () => {
  const many = Array.from({ length: 40 }, (_, index) => ({ entry: entry({ id: `e${index}`, date: `2026-12-${String((index % 28) + 1).padStart(2, "0")}` }), guess: "Food" }));
  const items = buildDeckItems({ otherEntries: [...many, many[0]] });
  assert.equal(items.length, DECK_MAX);
  assert.equal(new Set(items.map((card) => card.key)).size, items.length);
  assert.equal(items[0].date >= items.at(-1).date, true, "newest first");
  const [group] = groupDeck(items);
  assert.equal(group.count, DECK_MAX);
});

test("only a pull down on the card's handle, with the page at its top, folds the deck", () => {
  const pull = (overrides) => isFoldSwipe({ onHandle: true, scrollY: 0, startX: 200, startY: 500, endX: 210, endY: 600, ...overrides });
  assert.equal(pull({}), true);
  assert.equal(pull({ onHandle: false }), false, "a drag on the card's words is a scroll");
  assert.equal(pull({ scrollY: 240 }), false, "the page was scrolled: an ordinary scroll back up");
  assert.equal(pull({ endY: 560 }), false, "60px or less is a tap or a wobble");
  assert.equal(pull({ endX: 330 }), false, "mostly sideways");
  assert.equal(pull({ endY: 400 }), false, "up is not a fold");
});

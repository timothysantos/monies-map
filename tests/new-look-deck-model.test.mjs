import assert from "node:assert/strict";
import test from "node:test";

import {
  DECK_MAX,
  buildDeck,
  canActOnCard,
  cardWhoseLine,
  dayAfter,
  entriesLeftInOther,
  isPutAway,
  putAway,
  readLater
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

test("only spending left in Other is a source, newest first, at most five", () => {
  const entries = [
    entry({ id: "old", date: "2026-12-01" }),
    entry({ id: "new", date: "2026-12-17" }),
    entry({ id: "income", entryType: "income" }),
    entry({ id: "food", categoryName: "Food" }),
    entry({ id: "refund", amountMinor: -500 }),
    ...Array.from({ length: 6 }, (_, index) => entry({ id: `x${index}`, date: "2026-12-10" }))
  ];
  const picked = entriesLeftInOther(entries);
  assert.equal(picked.length, 5);
  assert.equal(picked[0].id, "new");
  assert.ok(!picked.some((item) => ["income", "food", "refund"].includes(item.id)));
  assert.deepEqual(entriesLeftInOther(null), []);
});

test("the deck orders transfers, files, usually shared, then Other, each with an existing command", () => {
  const deck = buildDeck({
    otherEntries: [{ entry: entry({}), guess: "Groceries" }],
    clearPairs: [pair],
    sharedGroups: [sharedGroup],
    waitingFiles: { count: 2, newestDate: "2026-12-18" },
    today: TODAY
  });
  assert.deepEqual(deck.map((card) => card.kind), ["transfer", "files", "shared", "category"]);
  const [transfer, files, shared, category] = deck;
  assert.deepEqual(transfer.yes, { kind: "link", fromEntryId: "t-out", toEntryId: "t-in" });
  assert.equal(transfer.detail, "DBS to UOB One");
  assert.deepEqual(files.yes, { kind: "open", pathname: "/imports" });
  assert.equal(files.count, 2);
  assert.deepEqual(shared.yes, { kind: "split", entryId: "s1", splitGroupId: "split-group-none", payerShareBasisPoints: 5000 });
  assert.equal(shared.yesWords, "add to Splits, half each with Ethan");
  assert.equal(shared.title, "FairPrice");
  assert.deepEqual(category.yes, { kind: "category", entryId: "e1", categoryName: "Groceries", month: "2026-12" });
  assert.deepEqual(category.other, { kind: "entry", entryId: "e1", month: "2026-12" });
});

test("an Other entry with no guess, or a guess of Other, makes no card", () => {
  const deck = buildDeck({
    otherEntries: [
      { entry: entry({ id: "a" }), guess: null },
      { entry: entry({ id: "b" }), guess: "Other" },
      { entry: entry({ id: "c" }), guess: "  " },
      { entry: entry({ id: "d", categoryName: "Food" }), guess: "Groceries" }
    ],
    today: TODAY
  });
  assert.deepEqual(deck, []);
});

test("an uneven usual split names both shares", () => {
  const [card] = buildDeck({ sharedGroups: [{ ...sharedGroup, basisPoints: 7000 }], today: TODAY });
  assert.equal(card.yesWords, "add to Splits, Serene 70%, Ethan 30%");
});

test("cards are the household's: either person may decide any card", () => {
  const deck = buildDeck({ otherEntries: [{ entry: entry({ ownerName: "Serene" }), guess: "Groceries" }], sharedGroups: [sharedGroup], today: TODAY });
  for (const card of deck) {
    assert.equal(canActOnCard(card, "person-ethan"), true, "Ethan may decide Serene's card");
    assert.equal(canActOnCard(card, "person-serene"), true);
    assert.equal(canActOnCard(card, "household"), true);
    assert.match(cardWhoseLine(card), /· either of you can decide$/);
  }
  assert.equal(cardWhoseLine(deck.find((card) => card.kind === "category")), "Serene's UOB One · either of you can decide");
  assert.equal(cardWhoseLine({ owner: "", accountName: "" }), "the household's · either of you can decide");
  assert.equal(canActOnCard(null, "person-ethan"), false, "no card, nothing to act on");
  assert.equal(canActOnCard(deck[0], ""), false, "nobody signed in acts on nothing");
});

test("a shared entry names no owner on its Other card", () => {
  const [card] = buildDeck({ otherEntries: [{ entry: entry({ ownershipType: "shared", ownerName: "Ethan" }), guess: "Food" }], today: TODAY });
  assert.equal(cardWhoseLine(card), "UOB One · either of you can decide");
});

test("Later puts a card away on this device until tomorrow", () => {
  const sources = { otherEntries: [{ entry: entry({}), guess: "Groceries" }], clearPairs: [pair], today: TODAY };
  const later = putAway({}, "category:e1", TODAY);
  assert.deepEqual(later, { "category:e1": "2026-12-19" });
  assert.deepEqual(buildDeck({ ...sources, later }).map((card) => card.kind), ["transfer"]);
  assert.equal(isPutAway(later, "category:e1", "2026-12-19"), false, "tomorrow it is back");
  assert.deepEqual(buildDeck({ ...sources, later, today: "2026-12-19" }).map((card) => card.kind), ["transfer", "category"]);
  // Stored choices whose day has come, or that are not dates, are dropped.
  assert.deepEqual(readLater(JSON.stringify({ a: "2026-12-19", b: "2026-12-18", c: 5, d: "soon" }), TODAY), { a: "2026-12-19" });
  assert.deepEqual(readLater("not json", TODAY), {});
  assert.equal(dayAfter("2026-12-31"), "2027-01-01");
});

test("the deck holds at most thirty cards and no card twice", () => {
  const many = Array.from({ length: 40 }, (_, index) => ({ entry: entry({ id: `e${index}`, date: `2026-12-${String((index % 28) + 1).padStart(2, "0")}` }), guess: "Food" }));
  const deck = buildDeck({ otherEntries: [...many, many[0]], today: TODAY });
  assert.equal(deck.length, DECK_MAX);
  assert.equal(new Set(deck.map((card) => card.key)).size, deck.length);
  assert.equal(deck[0].date >= deck.at(-1).date, true, "newest first");
});

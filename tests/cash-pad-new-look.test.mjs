import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { padSaveLabel, recentShopWords } from "../src/client/cash-pad-model.js";

// The new look's add screen (owner-approved mock "add · i paid"): recent
// shops under "where" from the pad's own defaults read, and Save naming the
// amount.

test("recent shops: one word per shop, newest first, at most four, from the Again chips", () => {
  const again = [
    { description: "FairPrice", categoryName: "Groceries", amountMinor: 8420, currency: "SGD" },
    { description: "Grab", categoryName: "Transport", amountMinor: 1480, currency: "SGD" },
    { description: "fairprice", categoryName: "Food & Drinks", amountMinor: 300, currency: "SGD" },
    { description: "Cold Storage", categoryName: null, amountMinor: 2255, currency: "SGD" },
    { description: "Shell", categoryName: "Transport", amountMinor: 6000, currency: "SGD" },
    { description: "Koufu", categoryName: "Food & Drinks", amountMinor: 650, currency: "SGD" }
  ];
  assert.deepEqual(recentShopWords(again), [
    { shop: "FairPrice", categoryName: "Groceries" },
    { shop: "Grab", categoryName: "Transport" },
    { shop: "Cold Storage", categoryName: "" },
    { shop: "Shell", categoryName: "Transport" }
  ]);
});

test("recent shops leave out the pad's own names and blanks, and are empty with no history", () => {
  assert.deepEqual(recentShopWords([{ description: "Cash" }, { description: "Card payment" }, { description: "  " }, {}]), []);
  assert.deepEqual(recentShopWords(), []);
  assert.deepEqual(recentShopWords([{ description: " Grab " }], 1), [{ shop: "Grab", categoryName: "" }]);
});

test("save names the amount being saved, in its currency", () => {
  assert.equal(padSaveLabel({ padText: "84.2", currency: "SGD", areTotalsVisible: true }), "save $84.20");
  assert.match(padSaveLabel({ padText: "35000", currency: "IDR", areTotalsVisible: true }), /^save Rp\s?35,000$/);
});

test("save is the plain word with nothing typed or with money hidden", () => {
  assert.equal(padSaveLabel({ padText: "", currency: "SGD", areTotalsVisible: true }), "save");
  assert.equal(padSaveLabel({ padText: "0", currency: "SGD", areTotalsVisible: true }), "save");
  assert.equal(padSaveLabel({ padText: "84.2", currency: "SGD", areTotalsVisible: false }), "save");
});

test("the + marks the history entry with Ask's own pad-shown key, so Type it instead lands on the entry", async () => {
  const { PAD_SHOWN_STATE } = await import("../src/client/new-entry-pad.js");
  // The + and its pad live in just-paid-host.jsx (App.jsx only renders the
  // host and needs nothing of new-entry-pad, tests/new-entry-pad.test.mjs).
  const host = readFileSync(new URL("../src/client/just-paid-host.jsx", import.meta.url), "utf8");
  assert.match(host, new RegExp(`JUST_PAID_SHOWN_STATE = Object\\.freeze\\(\\{ ${PAD_SHOWN_STATE}: true \\}\\)`));
  const app = readFileSync(new URL("../src/client/App.jsx", import.meta.url), "utf8");
  assert.match(app, /"entries", JUST_PAID_SHOWN_STATE\)/);
});

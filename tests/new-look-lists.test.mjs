// The new look's lists, menus and the Entries row (design.md "New look"):
// the figure menu's large figure, the row's cents, and when the category
// list's files load ahead (chooser-warmup.js).
import assert from "node:assert/strict";
import test from "node:test";

import { figureAmount, HIDDEN_FIGURE } from "../src/client/figure-menu-model.js";
import { splitAmountCents } from "../src/client/entry-row-display.js";
import { resetChooserWarmup, shouldWarmChoosers, warmChoosers } from "../src/client/chooser-warmup.js";

test("the menu's figure is the one amount the figure's text holds, as the page writes it", () => {
  assert.equal(figureAmount({ fig: "spending", text: "$5,458.23" }), "$5,458.23");
  assert.equal(figureAmount({ fig: "spent", text: "spent $5,458.23 ›" }), "$5,458.23");
  assert.equal(figureAmount({ fig: "kept", text: "−$1,584.37" }), "−$1,584.37");
  assert.equal(figureAmount({ fig: "splits", text: "¥12,000" }), "¥12,000");
  assert.equal(figureAmount({ fig: "spent", text: "SGD 1,234.00" }), "SGD 1,234.00");
});

test("no amount, two amounts, or a figure that is a range or a sentence: the menu shows none", () => {
  assert.equal(figureAmount({ fig: "spent", text: "" }), "");
  assert.equal(figureAmount({ fig: "plan", text: "Remaining $500 of $3,000" }), "");
  assert.equal(figureAmount({ fig: "pace", text: "$4,100 to $4,600" }), "");
  assert.equal(figureAmount({ fig: "pace", text: "$4,100" }), "");
  assert.equal(figureAmount({ fig: "insight", text: "You spent $40 more" }), "");
  assert.equal(figureAmount({ fig: "category", text: "Groceries" }), "");
});

test("with money hidden the figure is the hidden mark alone: no amount, no sign", () => {
  assert.equal(figureAmount({ fig: "kept", text: "-$••••", hidden: true }), HIDDEN_FIGURE);
  assert.equal(figureAmount({ fig: "kept", text: "••••", hidden: true }), HIDDEN_FIGURE);
  // Even text that still shows a sum (a stale node) gives no amount away.
  assert.equal(figureAmount({ fig: "spent", text: "$12.40", hidden: true }), HIDDEN_FIGURE);
  assert.equal(figureAmount({ fig: "spent", text: "", hidden: true }), "");
});

test("a row amount splits into its whole part and its cents; whole yen and hidden money have no cents", () => {
  assert.deepEqual(splitAmountCents("-$880.26"), ["-$880", ".26"]);
  assert.deepEqual(splitAmountCents("$123,456.78"), ["$123,456", ".78"]);
  assert.deepEqual(splitAmountCents("¥12,000"), ["¥12,000", ""]);
  assert.deepEqual(splitAmountCents("••••"), ["••••", ""]);
  assert.deepEqual(splitAmountCents(""), ["", ""]);
});

test("the category list loads ahead only with the new look, on the pages that choose categories, online and without Save-Data", () => {
  const on = { routeId: "entries", newLook: true, phone: true };
  assert.equal(shouldWarmChoosers(on), true);
  assert.equal(shouldWarmChoosers({ ...on, routeId: "ask" }), true);
  assert.equal(shouldWarmChoosers({ ...on, routeId: "splits" }), true);
  assert.equal(shouldWarmChoosers({ ...on, newLook: false }), false);
  assert.equal(shouldWarmChoosers({ ...on, routeId: "summary" }), false);
  assert.equal(shouldWarmChoosers({ ...on, saveData: true }), false);
  assert.equal(shouldWarmChoosers({ ...on, online: false }), false);
});

test("a phone loads the sheet and the list, a wide screen the popover and the list, once a visit; a failed load is tried again", async () => {
  resetChooserWarmup();
  const asked = [];
  const loaders = {
    sheet: () => { asked.push("sheet"); return Promise.resolve(); },
    popover: () => { asked.push("popover"); return Promise.resolve(); },
    list: () => { asked.push("list"); return Promise.resolve(); }
  };
  assert.equal(warmChoosers({ routeId: "entries", newLook: true, phone: true }, loaders), true);
  assert.equal(warmChoosers({ routeId: "splits", newLook: true, phone: true }, loaders), false);
  assert.deepEqual(asked, ["sheet", "list"]);

  resetChooserWarmup();
  asked.length = 0;
  assert.equal(warmChoosers({ routeId: "entries", newLook: false, phone: false }, loaders), false);
  assert.equal(warmChoosers({ routeId: "entries", newLook: true, phone: false }, loaders), true);
  assert.deepEqual(asked, ["popover", "list"]);

  resetChooserWarmup();
  const failing = { ...loaders, list: () => Promise.reject(new Error("offline")) };
  assert.equal(warmChoosers({ routeId: "entries", newLook: true, phone: true }, failing), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(warmChoosers({ routeId: "entries", newLook: true, phone: true }, loaders), true);
  resetChooserWarmup();
});

const { getLinkedSplitShare } = await import("../src/client/entry-row-display.js");
const { splitRowWords } = await import("../src/client/split-row-words.js");

const linked = (shares, extra = {}) => ({ linkedSplitExpenseId: "split-1", ownershipType: "direct", linkedSplitShares: shares, ...extra });

test("a row on Splits shows the view's part: 'half' when two share it evenly, otherwise 'yours'", () => {
  const even = linked([{ personId: "tim", amountMinor: 1105, ratioBasisPoints: 5000 }, { personId: "joyce", amountMinor: 1105, ratioBasisPoints: 5000 }]);
  assert.deepEqual(getLinkedSplitShare(even, "household"), { amountMinor: 1105, even: true });
  const uneven = linked([{ personId: "tim", amountMinor: 1128, ratioBasisPoints: 5000 }, { personId: "joyce", amountMinor: 1127, ratioBasisPoints: 5000 }].map((share, index) => ({ ...share, ratioBasisPoints: index ? 4998 : 5002 })));
  assert.deepEqual(getLinkedSplitShare(uneven, "joyce"), { amountMinor: 1127, even: false });
  // Three people at a third each is not "half".
  const three = linked([1, 2, 3].map((n) => ({ personId: `p${n}`, amountMinor: 500, ratioBasisPoints: 3333 })));
  assert.equal(getLinkedSplitShare(three, "p2").even, false);
});

test("a row not on Splits, or with no shares, shows no part", () => {
  assert.equal(getLinkedSplitShare({ ownershipType: "direct" }, "household"), null);
  assert.equal(getLinkedSplitShare(linked([]), "household"), null);
  assert.equal(getLinkedSplitShare({ linkedSplitShares: [{ personId: "tim", amountMinor: 5, ratioBasisPoints: 10000 }] }, "tim"), null);
});

const expense = { kind: "expense", paidByPersonName: "Joyce", totalAmountMinor: 2255, shares: [{ personId: "tim", personName: "Tim" }, { personId: "joyce", personName: "Joyce" }] };

test("a split expense row: you lent is +, you borrowed is -, the whole bill beside it, and who paid with no amount", () => {
  assert.deepEqual(splitRowWords({ ...expense, viewerTone: "short" }, "tim", { showDirection: true }), { paidLine: "Joyce paid", sign: "-", showTotal: true, isPlainExpense: true });
  assert.deepEqual(splitRowWords({ ...expense, viewerTone: "in" }, "joyce", { showDirection: true }), { paidLine: "you paid", sign: "+", showTotal: true, isPlainExpense: true });
});

test("money hidden, the household view, a refund, a correction or a settle-up: no sign and no bill beside it", () => {
  assert.deepEqual(splitRowWords({ ...expense, viewerTone: "in" }, "joyce", { showDirection: false }), { paidLine: "you paid", sign: "", showTotal: false, isPlainExpense: true });
  assert.equal(splitRowWords({ ...expense, viewerTone: "neutral" }, "household", { showDirection: false }).paidLine, "Joyce paid");
  assert.equal(splitRowWords({ ...expense, refundOf: { description: "x" } }, "tim", { showDirection: true }).paidLine, null);
  assert.equal(splitRowWords({ ...expense, correction: {} }, "tim", { showDirection: true }).showTotal, false);
  assert.equal(splitRowWords({ kind: "settlement" }, "tim", { showDirection: true }).sign, "");
});

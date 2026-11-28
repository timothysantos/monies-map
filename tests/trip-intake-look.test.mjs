// The trip page's lines for purchases another app sent that were not saved
// (DOMAIN.md "Assistant Intake", "Trip page"), and the trip's own link back:
// one plain line per reason, one action that goes where it is fixed, "Open
// receipt in {label}" when the line has a link, and a generic line for any
// reason the page has no words for (never nothing).
import assert from "node:assert/strict";
import test from "node:test";

import { readTripPage } from "../src/client/trip-page-api.js";
import { needsLookLine } from "../src/client/trip-page-model.js";
import { tripPageCopy } from "../src/client/copy/en-SG-trip.js";
import { openReceiptIn, openTripIn } from "../src/client/copy/source-link-copy.js";
import { findRetiredNames } from "../src/domain/retired-names.ts";

const SEARCH = "?view=person-tim&month=2026-11&scope=direct";
const LINK = { label: "Family receipt box", url: "https://receipts.example/p/kiosk" };
const base = { reason: "receipt_unsure", id: "intake-1", date: "2026-11-21", name: "Tide Kiosk" };
const line = (item, groupName = "") => needsLookLine(item, { tripId: "trip-1", search: SEARCH, groupName });
const params = (target) => [target.pathname, Object.fromEntries([...new URLSearchParams(target.search)].map(([key]) => [key, new URLSearchParams(target.search).getAll(key).join(",")]))];
const readOne = (item) => readTripPage({ ok: true, tripPage: { tripEvent: { id: "trip-1", name: "Seoul trip" }, spentMinor: 0, needsLook: [item] } }).needsLook;

test("several payments could be it: the count in words, and See them opens exactly those entries", () => {
  const two = line({ ...base, why: "several", count: 2, entryIds: ["e-1", "e-2"] });
  assert.equal(two.why, "A purchase was sent from another app, but two payments could be it.");
  assert.equal(two.action, "See them");
  assert.deepEqual(params(two.target), ["/entries", { view: "household", month: "2026-11", scope: "direct_plus_shared", entries_scope: "direct_plus_shared", entry_id: "e-1,e-2" }]);
  assert.equal(line({ ...base, why: "several", count: 4, entryIds: ["e-1", "e-2", "e-3", "e-4"] }).why, "A purchase was sent from another app, but 4 payments could be it.");
  // Negative: with no entry among them (only waiting payments) there is nothing to filter to; Entries opens at that day's month.
  const none = line({ ...base, why: "several", count: 2 });
  assert.deepEqual(params(none.target), ["/entries", { view: "household", month: "2026-11" }]);
  assert.equal(none.action, "Open Entries");
});

test("one payment may be it but not surely: See it opens that entry", () => {
  const weak = line({ ...base, why: "weak", count: 1, entryIds: ["e-9"] });
  assert.equal(weak.why, "A purchase was sent from another app, but the payment that may be it doesn't match closely enough.");
  assert.equal(weak.action, "See it");
  assert.deepEqual(params(weak.target), ["/entries", { view: "household", month: "2026-11", scope: "direct_plus_shared", entries_scope: "direct_plus_shared", entry_id: "e-9" }]);
});

test("a waiting Apple Pay payment: Add the details opens it at the top of Entries, as a payment with no amount does", () => {
  const waiting = line({ ...base, why: "waiting_tap", count: 1, tapId: "tap-5" });
  assert.equal(waiting.why, "A purchase was sent from another app, but it isn't clear which waiting Apple Pay payment it belongs to.");
  assert.equal(waiting.action, "Add the details");
  assert.deepEqual(params(waiting.target), ["/entries", { view: "household", month: "2026-11", waiting_tap: "tap-5" }]);
});

test("marked unsure has no action in the app; no cash wallet opens Payment ways", () => {
  const unsure = line({ ...base, why: "unsure", count: 0 });
  assert.equal(unsure.why, "A purchase was sent from another app, but part of it was marked unsure, so it wasn't saved. Send it again once it is checked.");
  assert.equal(unsure.action, null);
  assert.equal(unsure.target, null);
  const wallet = line({ ...base, why: "no_wallet" });
  assert.equal(wallet.why, "A purchase was sent from another app, but there is no cash wallet to put it on.");
  assert.equal(wallet.action, "Choose a cash wallet");
  assert.deepEqual(params(wallet.target), ["/settings", { settings_section: "paymentWays" }]);
});

test("a line kept before the reason was recorded still says something true and opens Entries", () => {
  const old = line(base);
  assert.equal(old.why, "A purchase was sent from another app, but no payment matches it surely.");
  assert.equal(old.action, "Open Entries");
  assert.deepEqual(params(old.target), ["/entries", { view: "household", month: "2026-11" }]);
  // A reason the page has no words for is read as no reason.
  assert.equal(line({ ...base, why: "from_the_future" }).why, old.why);
});

test("an unknown future reason is shown as a generic line, never dropped", () => {
  const items = readOne({ reason: "made_up_later", id: "x-1", date: "2026-11-10", name: "Never dropped", sourceLink: LINK });
  assert.equal(items.length, 1);
  assert.equal(items[0].reason, "unknown");
  const generic = line(items[0]);
  assert.equal(generic.name, "Never dropped");
  assert.equal(generic.why, "This needs a look.");
  assert.equal(generic.action, "Open Entries");
  assert.deepEqual(params(generic.target), ["/entries", { view: "household", month: "2026-11" }]);
  assert.deepEqual(items[0].sourceLink, LINK);
  // Even a line with almost nothing in it is one line.
  const bare = readOne({ reason: "made_up_later" });
  assert.equal(bare.length, 1);
  assert.equal(line(bare[0]).why, "This needs a look.");
  assert.equal(line(bare[0]).target, null);
  // A known reason missing what its action needs is generic too, not dropped.
  const noOther = readOne({ reason: "maybe_copy", id: "e-3", date: "2026-11-10", name: "No other" });
  assert.equal(noOther.length, 1);
  assert.equal(line(noOther[0]).why, "This needs a look.");
  // Negative: something that is not a line at all is not made into one.
  assert.deepEqual(readOne("nonsense"), []);
});

test("the reader keeps the intake fields as sent, and only https links", () => {
  const [item] = readOne({ ...base, why: "several", count: 2, entryIds: ["e-1", "e-2", 7], tapId: "t-1", sourceLink: LINK });
  assert.deepEqual(item, { ...base, why: "several", count: 2, entryIds: ["e-1", "e-2"], tapId: "t-1", sourceLink: LINK });
  const [unsafe] = readOne({ ...base, sourceLink: { label: "x", url: "javascript:alert(1)" } });
  assert.equal(unsafe.sourceLink, undefined);
  const page = readTripPage({ ok: true, tripPage: { tripEvent: { id: "trip-1", name: "Seoul trip", sourceLink: { label: "Family receipt box", url: "https://receipts.example/trips/seoul" } }, spentMinor: 0 } });
  assert.deepEqual(page.tripEvent.sourceLink, { label: "Family receipt box", url: "https://receipts.example/trips/seoul" });
  const none = readTripPage({ ok: true, tripPage: { tripEvent: { id: "trip-1", name: "Seoul trip", sourceLink: { label: "x", url: "http://insecure.example" } }, spentMinor: 0 } });
  assert.equal(none.tripEvent.sourceLink, undefined);
});

test("every visible string is plain words and names no outside tool", () => {
  const strings = [
    tripPageCopy.lookWhy.receipt_unsure({ count: 2, why: "several" }),
    tripPageCopy.lookWhy.receipt_unsure({ why: "weak" }),
    tripPageCopy.lookWhy.receipt_unsure({ why: "waiting_tap" }),
    tripPageCopy.lookWhy.receipt_unsure({ why: "unsure" }),
    tripPageCopy.lookWhy.receipt_unsure({ why: "no_wallet" }),
    tripPageCopy.lookWhy.receipt_unsure({}),
    tripPageCopy.lookWhy.unknown({}),
    openTripIn("Family receipt box"),
    openReceiptIn("Family receipt box")
  ];
  for (const text of strings) assert.deepEqual(findRetiredNames(text), [], text);
  assert.equal(openTripIn("Family receipt box"), "Open in Family receipt box");
  assert.equal(openReceiptIn("Family receipt box"), "Open receipt in Family receipt box");
});

test("a line names the purchase and the app that sent it, never a receipt sent (a receipt is the paper or its photo)", () => {
  assert.equal(line({ ...base, why: "several", count: 2, entryIds: ["e-1", "e-2"], sourceLink: LINK }).why, "A purchase was sent from Family receipt box, but two payments could be it.");
  assert.equal(line({ ...base, why: "unsure", sourceLink: LINK }).why, "A purchase was sent from Family receipt box, but part of it was marked unsure, so it wasn't saved. Send it again once it is checked.");
  for (const why of ["several", "weak", "waiting_tap", "unsure", "no_wallet", "made_up"]) {
    assert.doesNotMatch(line({ ...base, why, count: 2 }).why, /receipt was sent/i, why);
  }
});

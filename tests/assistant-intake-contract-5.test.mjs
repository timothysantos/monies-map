// Contract version 5 of the intake (docs/audits/assistant-intake.md
// "Refusals and retry", "Today where it was made"): every refusal says
// whether the same thing can work later (`retry: "later"`, with
// `retryAfterSeconds`) or only once changed (`retry: "never"`, naming the
// field); a purchase may be dated today where it was made; take back names
// what this app sent and was since settled up truthfully; each purchase's
// answer is one coherent sentence with who paid as its own field. Real
// Worker on a local D1 seeded with the demo household (Tim, Joyce).
// Invented data only.
import assert from "node:assert/strict";
import test from "node:test";

import worker from "../src/index.ts";
import { latestPurchaseDay } from "../src/domain/assistant-intake.ts";
import { callIntake } from "../src/server/intake-binding.ts";
import { createSeededTemplate, failingStatement, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { dayBack, JOYCE, makeKey, post, send, sharedDinner, TIM } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const trips = (fetchWorker, key, body) => post(fetchWorker, key, "/api/intake/trips", body);
const never = (payload, field) => assert.deepEqual([payload.retry, payload.field], ["never", field], JSON.stringify(payload));

test("refusals that will never work until changed say so and name the field", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  never((await post(fetchWorker, null, "/api/intake/purchases", { purchases: [sharedDinner()] })).payload, "Authorization");
  never((await post(fetchWorker, "mm_ai_not-a-key", "/api/intake/purchases", { purchases: [sharedDinner()] })).payload, "Authorization");
  never((await post(fetchWorker, key, "/api/intake/purchases", { purchases: [sharedDinner()] }, { nonce: "short" })).payload, "X-Monies-Nonce");
  never((await post(fetchWorker, key, "/api/intake/purchases", { purchases: [sharedDinner()] }, { timestamp: Date.now() - 3_600_000 })).payload, "X-Monies-Timestamp");
  never((await send(fetchWorker, key, [sharedDinner()], undefined, { dryRun: true })).payload, "dryRun");
  never((await post(fetchWorker, key, "/api/intake/purchases", {}, { raw: "{\"purchases\": []}" })).payload, "purchases");
  never((await trips(fetchWorker, key, { operation: "status", senderTripId: "never-started" })).payload, "senderTripId");
  const env = { DB: db, ...template.config.vars };
  never((await callIntake(env, "send", "stranger@elsewhere.example", { purchases: [sharedDinner()] })).body, "email");

  // One purchase refused: never, with its field; the others are unaffected.
  const reply = await send(fetchWorker, key, [
    { clientId: "bad-total", day: dayBack(1), shop: "Tea Stall", total: "-3.20", currency: "SGD" },
    { clientId: "yen-cents", day: dayBack(1), shop: "Hoshi Mart", total: "1280.50", currency: "JPY" },
    sharedDinner()
  ]);
  const [badTotal, yen, dinner] = reply.payload.results;
  assert.deepEqual([badTotal.outcome, badTotal.retry, badTotal.field], ["refused", "never", "total"]);
  assert.deepEqual([yen.retry, yen.field], ["never", "total"]);
  assert.equal(dinner.outcome, "saved");
  assert.equal(dinner.retry, undefined, "a saved purchase carries no retry");
  assert.equal(reply.payload.contract.version, 5);
  assert.deepEqual(reply.payload.contract.refusals.retry, ["never", "later"]);
});

test("refusals that can work later say so, with when: a per-minute limit, the daily cap, no exchange rate yet, a failure in Monies Map", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  // No exchange rate for this currency just now (the test Worker is offline).
  const euro = await send(fetchWorker, key, [{ clientId: "euro-1", day: dayBack(2), shop: "Café du Port", total: "12.50", currency: "EUR", paidWith: "UOB One" }]);
  const [noRate] = euro.payload.results;
  assert.deepEqual([noRate.outcome, noRate.retry, noRate.retryAfterSeconds], ["refused", "later", 600], JSON.stringify(noRate));
  assert.equal(noRate.field, undefined);

  // The daily cap: later, when the oldest of the day's purchases leaves the count.
  const [keyRow] = await rows(db, "SELECT id FROM assistant_keys");
  const statements = [];
  for (let index = 0; index < 150; index += 1) {
    statements.push(db.prepare("INSERT INTO assistant_intake_purchases (id, household_id, person_id, key_id, batch_id, client_id, content_hash, purchase_date, merchant, outcome, result_json, received_at) VALUES (?, 'household-1', ?, ?, 'b', ?, 'h', ?, 'Shop', 'nothing_to_record', '{}', datetime('now', '-2 hours'))")
      .bind(`intake-cap-${index}`, TIM, keyRow.id, `cap-${index}`, dayBack(1)));
  }
  await db.batch(statements);
  const capped = await send(fetchWorker, key, [{ ...sharedDinner(), clientId: "over-cap" }]);
  assert.equal(capped.status, 429);
  assert.equal(capped.payload.retry, "later");
  assert.ok(capped.payload.retryAfterSeconds > 21 * 3600 && capped.payload.retryAfterSeconds <= 22 * 3600, String(capped.payload.retryAfterSeconds));

  // The per-minute limit.
  const key2 = await makeKey(fetchWorker, TIM, "Second laptop");
  let last;
  for (let index = 0; index < 11; index += 1) last = await post(fetchWorker, key2, "/api/intake/purchases/status", { clientIds: ["x"] });
  assert.deepEqual([last.status, last.payload.retry, last.payload.retryAfterSeconds], [429, "later", 60]);

  // Monies Map failing underneath (its database): 503, later, never a bare 500.
  const failing = failingStatement(db, /FROM assistant_intake_purchases WHERE household_id = \? AND person_id = \? AND client_id/);
  const key3 = await makeKey(fetchWorker, JOYCE, "Joyce laptop");
  const response = await worker.fetch(new Request("http://127.0.0.1/api/intake/purchases", {
    method: "POST",
    headers: { authorization: `Bearer ${key3}`, "content-type": "application/json", "x-monies-nonce": crypto.randomUUID().replace(/-/g, ""), "x-monies-timestamp": String(Date.now()) },
    body: JSON.stringify({ purchases: [sharedDinner({ clientId: "j-1" })] })
  }), { DB: failing.db, ...template.config.vars });
  assert.equal(failing.state.fired, true);
  const body = await response.json();
  assert.deepEqual([response.status, body.retry, body.retryAfterSeconds, body.code], [503, "later", 30, "unavailable"]);
});

test("today where it was made: +9, +13 and -10 around midnight, never the Worker's UTC date", () => {
  const offset = (minutes) => ({ kind: "offset", minutes });
  // 23:30 UTC on 1 March: Tokyo (+9) is 08:30 on 2 March, Tongatapu (+13)
  // 12:30 on 2 March, Honolulu (-10) 13:30 on 1 March; Singapore is 2 March.
  const lateUtc = new Date("2031-03-01T23:30:00Z");
  assert.equal(latestPurchaseDay(offset(9 * 60), lateUtc, "2031-03-02"), "2031-03-02");
  assert.equal(latestPurchaseDay(offset(13 * 60), lateUtc, "2031-03-02"), "2031-03-02");
  assert.equal(latestPurchaseDay(offset(-10 * 60), lateUtc, "2031-03-02"), "2031-03-01");
  // 10:59 UTC on 1 March: Tongatapu has just passed midnight into 2 March,
  // a day Singapore (18:59 on 1 March) has not reached.
  const tongaMidnight = new Date("2031-03-01T11:01:00Z");
  assert.equal(latestPurchaseDay(offset(13 * 60), tongaMidnight, "2031-03-01"), "2031-03-02");
  assert.equal(latestPurchaseDay({ kind: "iana", name: "Pacific/Tongatapu" }, tongaMidnight, "2031-03-01"), "2031-03-02");
  // Two hours of tolerance for a clock a little fast: 22:30 in Tokyo still
  // allows tomorrow's date there, 21:30 does not.
  assert.equal(latestPurchaseDay(offset(9 * 60), new Date("2031-03-01T13:30:00Z"), "2031-03-01"), "2031-03-02");
  assert.equal(latestPurchaseDay(offset(9 * 60), new Date("2031-03-01T12:30:00Z"), "2031-03-01"), "2031-03-01");
  // Honolulu just before its midnight: its today, not Singapore's.
  assert.equal(latestPurchaseDay({ kind: "iana", name: "Pacific/Honolulu" }, new Date("2031-03-02T09:00:00Z"), "2031-03-02"), "2031-03-02");
  assert.equal(latestPurchaseDay({ kind: "iana", name: "Pacific/Honolulu" }, new Date("2031-03-02T07:00:00Z"), "2031-03-02"), "2031-03-01");
  // No zone stated: Singapore's today and the next day.
  assert.equal(latestPurchaseDay(null, lateUtc, "2031-03-02"), "2031-03-03");
});

test("a purchase dated today in its own zone is saved; a day after today there is refused, never, on day", async (t) => {
  const { fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const inZone = (zone, add = 0) => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + add * 86_400_000));
    return day;
  };
  const reply = await send(fetchWorker, key, [
    { clientId: "tonga-today", day: inZone("Pacific/Tongatapu"), timeZone: "Pacific/Tongatapu", shop: "Nuku'alofa Market", total: "9.00", currency: "SGD", paidWith: "UOB One" },
    { clientId: "tokyo-today", day: inZone("Asia/Tokyo"), utcOffset: "+09:00", shop: "Hoshi Mart", total: "4.00", currency: "SGD", paidWith: "UOB One" },
    { clientId: "honolulu-tomorrow", day: inZone("Pacific/Honolulu", 1), timeZone: "Pacific/Honolulu", shop: "Shave Ice Stand", total: "5.00", currency: "SGD", paidWith: "UOB One" }
  ]);
  const [tonga, tokyo, honolulu] = reply.payload.results;
  assert.equal(tonga.outcome, "saved", JSON.stringify(tonga));
  assert.equal(tokyo.outcome, "saved", JSON.stringify(tokyo));
  // Honolulu's tomorrow is more than two hours away unless it is late evening there.
  const honoluluHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Pacific/Honolulu", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  if (honoluluHour < 22) {
    assert.deepEqual([honolulu.outcome, honolulu.retry, honolulu.field], ["refused", "never", "day"], JSON.stringify(honolulu));
    assert.match(honolulu.message, /is after today where it was made/);
  }
});

test("take back, preview and real, names a purchase this app sent and was since settled up as its own, kept", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, { operation: "start", senderTripId: "t-settled", name: "Settled trip", startDay: dayBack(6), endDay: dayBack(1) });
  const sent = await send(fetchWorker, key, [{ ...sharedDinner(), senderTripId: "t-settled" }]);
  const [split] = await rows(db, "SELECT split_batch_id FROM split_expenses WHERE linked_transaction_id = ?", sent.payload.results[0].entryId);
  await db.prepare("UPDATE split_batches SET closed_on = ? WHERE id = ?").bind(dayBack(0), split.split_batch_id).run();
  for (const preview of [true, false]) {
    const reply = await trips(fetchWorker, key, { operation: "delete", senderTripId: "t-settled", mode: "takeBack", ...(preview ? { preview: true } : {}) });
    assert.equal(reply.status, 200, JSON.stringify(reply.payload));
    const text = JSON.stringify(reply.payload);
    assert.ok(!text.includes("did not send"), text);
    assert.deepEqual(reply.payload.kept.map((item) => item.what), ["purchase", "trip", "splits_group"]);
    assert.equal(reply.payload.kept[0].why, "Sent by this app and since settled up on Splits, so it stays. Change it in Monies Map if it should go.");
    assert.equal(reply.payload.kept[1].why, "1 purchase this app sent stays on it (above), so the trip stays.");
  }
});

test("one coherent answer per purchase: nothing saved carries no note about a category, card or trip; who paid is its own field", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const [card] = await rows(db, "SELECT id, account_name FROM accounts WHERE household_id = 'household-1' AND owner_person_id = ? AND COALESCE(is_joint, 0) = 0 AND is_active = 1 AND account_kind = 'credit_card' LIMIT 1", JOYCE);
  await db.prepare("UPDATE accounts SET last4 = '7777' WHERE id = ?").bind(card.id).run();
  const reply = await send(fetchWorker, key, [
    // Tim says he paid, with Joyce's card, for himself alone: the card makes it Joyce's.
    { clientId: "own-1", day: dayBack(2), shop: "Lily Florist", total: "30.00", currency: "SGD", paidBy: "Tim", paidWith: "Visa ending 7777", category: "flowers and plants", trip: "No such trip" },
    // Unsure in its total, with an unknown category: needs a look only.
    { clientId: "look-1", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", paidWith: "unknown", category: "snacks?", unsure: ["total"] },
    sharedDinner()
  ]);
  const [own, look, dinner] = reply.payload.results;
  assert.equal(own.outcome, "nothing_to_record", JSON.stringify(own));
  assert.equal(own.message, `Joyce paid Lily Florist with ${card.account_name}, Joyce's card, and it was all Joyce's own, so there is nothing to record now. It comes in with Joyce's statement.`);
  assert.deepEqual(own.payer, { person: "Joyce", from: "card" });
  assert.deepEqual(own.flags.map((flag) => flag.code), ["payer_from_card"]);
  assert.equal(own.flags[0].message, `${card.account_name} is Joyce's card, so the payment counts as Joyce's (Splits follows the card).`);

  assert.equal(look.outcome, "needs_a_look");
  assert.equal(look.message, "Not saved: the total was marked unsure. Check the receipt and send it again.");
  assert.equal(look.flags, undefined, "no note that talks as if it was saved");

  assert.deepEqual(dinner.payer, { person: "Tim", from: "said" });
  assert.ok(!/you marked/i.test(JSON.stringify(reply.payload.results.map((result) => [result.message, result.flags]))), "no reply blames the sender");
});

test("Check my books lists a purchase that needs a look and is on no trip (or on a trip since deleted), with the trip page's line and action; one on a trip stays on its trip page", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  await api("/api/settings/assistant-keys/origins", { origins: ["https://receipts.example"] });
  const key = await makeKey(fetchWorker);
  await trips(fetchWorker, key, { operation: "start", senderTripId: "t-look", name: "Coast trip", startDay: dayBack(9), endDay: dayBack(7) });
  const reply = await send(fetchWorker, key, [
    { clientId: "loose-look", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", unsure: ["total"], source: { label: "Receipt box", url: "https://receipts.example/p/1" } },
    { clientId: "trip-look", day: dayBack(8), shop: "Harbour Kiosk", total: "6.00", currency: "SGD", unsure: ["shop"], senderTripId: "t-look" }
  ]);
  assert.deepEqual(reply.payload.results.map((result) => result.outcome), ["needs_a_look", "needs_a_look"]);
  const sentOf = async () => (await api("/api/ledger-checkup")).payload.findings.filter((item) => item.kind === "sent_purchase_look");
  const listed = await sentOf();
  assert.deepEqual(listed.map((item) => [item.title, item.tier, item.summary, item.fix, item.fixNote]), [
    ["Pier Cafe", "check", "A purchase was sent from Receipt box, but part of it was marked unsure, so it wasn't saved. Send it again once it is checked.", null, "It is fixed where it was sent from, not here."]
  ]);
  const report = (await api("/api/ledger-checkup")).payload;
  assert.equal(report.kindCounts.sent_purchase_look.check, 1);

  // The trip is deleted in Monies Map: its purchase now has nowhere else, so it is listed too.
  const [trip] = await rows(db, "SELECT id FROM trip_events WHERE name = 'Coast trip'");
  await api("/api/trip-events/delete", { tripEventId: trip.id });
  assert.deepEqual((await sentOf()).map((item) => item.title).sort(), ["Harbour Kiosk", "Pier Cafe"]);

  // Sorted: the sender sends it again, checked, and it is saved: it leaves the list.
  await send(fetchWorker, key, [{ clientId: "loose-look", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", paidWith: "UOB One" }]);
  assert.deepEqual((await sentOf()).map((item) => item.title), ["Harbour Kiosk"]);
});

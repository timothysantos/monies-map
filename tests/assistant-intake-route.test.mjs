// Purchases from another app (DOMAIN.md "Assistant Intake"; docs/audits/
// assistant-intake.md): POST /api/intake/purchases, its Undo and status
// reads, and Settings' key routes. Real Worker, real local D1 (demo
// household: Tim the owner, Joyce the partner). Every receipt is invented.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createSeededTemplate, dumpDatabase, openSeededDatabase, rows, snapshotTotals } from "./support/d1-workspace.mjs";
import { enableShortcut, TOKEN } from "./support/foreign-wallet.mjs";
import { dayBack, JOYCE, konbini, makeKey, post, saveYenRate, send, setOrigins, sharedDinner, status, TIM, undo } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const entryCount = async (db) => (await rows(db, "SELECT COUNT(*) AS n FROM transactions"))[0].n;
const entry = async (db, id) => (await rows(db, `
  SELECT t.description, t.amount_minor, t.currency, t.original_amount_minor, t.original_currency, t.transaction_date, t.transaction_time,
    t.external_reference, t.note, t.bank_certification_status, a.account_name, c.name AS category, p.display_name AS owner
  FROM transactions AS t JOIN accounts AS a ON a.id = t.account_id
  LEFT JOIN categories AS c ON c.id = t.category_id LEFT JOIN people AS p ON p.id = t.owner_person_id
  WHERE t.id = ?`, id))[0];
const shares = (db, entryId) => rows(db, `
  SELECT s.person_id, s.amount_minor FROM split_expenses AS se JOIN split_expense_shares AS s ON s.split_expense_id = se.id
  WHERE se.linked_transaction_id = ? AND se.deleted_at IS NULL ORDER BY s.person_id DESC`, entryId);

async function shortcutPost(fetchWorker, body) {
  const response = await fetchWorker(`/api/shortcuts/entries/create?shortcut_token=${TOKEN}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  return { status: response.status, payload: await response.json() };
}

async function captureLogs(run) {
  const lines = [];
  const originals = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    originals[level] = console[level];
    console[level] = (...args) => lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  }
  try {
    return { result: await run(), lines };
  } finally {
    Object.assign(console, originals);
  }
}

test("a Japanese convenience store receipt in yen is saved at once as a provisional estimate, with its items, and no key in any log", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  await saveYenRate(db);
  const key = await makeKey(fetchWorker);
  const before = await entryCount(db);

  const { result: reply, lines } = await captureLogs(() => send(fetchWorker, key, [konbini()]));

  assert.equal(reply.status, 200, JSON.stringify(reply.payload));
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "saved", JSON.stringify(result));
  assert.equal(await entryCount(db), before + 1);
  const saved = await entry(db, result.entryId);
  assert.deepEqual(
    { ...saved, note: undefined, external_reference: saved.external_reference.replace(/intake-[0-9a-f-]+/, "<id>") },
    {
      description: "Hoshi Mart Gyoen-mae", amount_minor: 1143, currency: "SGD", original_amount_minor: 128000, original_currency: "JPY",
      transaction_date: dayBack(2), transaction_time: "13:32", external_reference: "receipt:<id>", note: undefined,
      bank_certification_status: "provisional", account_name: "UOB One", category: "Groceries", owner: "Tim"
    }
  );
  assert.match(saved.note, /Paid JPY 1,280\. Saved as about SGD 11\.43/);
  assert.match(saved.note, /Receipt items:\n- 2× Onigiri salmon \(JAN 4901234567894\) JPY 300/);
  assert.match(saved.note, /内消費税 8% JPY 94 \(included\)/);
  assert.match(result.message, /^Saved Hoshi Mart Gyoen-mae, JPY 1,280 \(SGD 11\.43\) on UOB One\./);
  assert.match(result.link, /\/entries\?editing_entry=txn-.*&month=/);
  // The marker: the entries page reads it as "receipt".
  const pageEntry = async () => {
    const page = await (await fetchWorker(`/api/entries-page?month=${dayBack(2).slice(0, 7)}&view=household`)).json();
    const find = (value) => {
      if (Array.isArray(value)) return value.map(find).find(Boolean);
      if (value && typeof value === "object") return value.id === result.entryId ? value : Object.values(value).map(find).find(Boolean);
      return undefined;
    };
    return JSON.stringify(find(page) ?? null);
  };
  assert.match(await pageEntry(), /"addedBy":"receipt"/);
  // Opened and saved by the person: checked, the marker goes.
  const saveBack = await post(fetchWorker, null, "/api/entries/update", {
    entryId: result.entryId, date: saved.transaction_date, description: saved.description, accountName: "UOB One",
    categoryName: "Groceries", ownershipType: "direct", note: saved.note
  });
  assert.equal(saveBack.status, 200, JSON.stringify(saveBack.payload));
  assert.match((await entry(db, result.entryId)).external_reference, /^receipt-checked:intake-/);
  assert.doesNotMatch(await pageEntry(), /"addedBy"/);
  const [audit] = await rows(db, "SELECT detail FROM audit_events WHERE action = 'assistant_intake_purchase'");
  assert.match(audit.detail, /"outcome":"created"/);
  assert.equal(lines.some((line) => line.includes(key) || line.includes(key.slice(6, 20))), false);
  // Only the key's hash is kept.
  const everything = JSON.stringify(await dumpDatabase(db));
  assert.equal(everything.includes(key), false);
  assert.equal(everything.includes(createHash("sha256").update(key).digest("hex")), true);
});

test("a shared dinner with whose each dish is goes on Splits with shares to the cent, service and GST spread", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const reply = await send(fetchWorker, key, [sharedDinner()]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "saved", JSON.stringify(result));
  const saved = await entry(db, result.entryId);
  assert.equal(saved.amount_minor, 5420);
  assert.equal(saved.category, "Food & Drinks");
  assert.deepEqual(await shares(db, result.entryId), [{ person_id: TIM, amount_minor: 2829 }, { person_id: JOYCE, amount_minor: 2591 }]);
  assert.match(saved.note, /Shoyu ramen SGD 18\.80 · Tim/);
  assert.match(saved.note, /Gyoza SGD 9\.60 · shared/);
  assert.match(result.message, /Added to Splits: Joyce's share is SGD 25\.91\./);
});

test("a stationery receipt with a discount line, and a card slip with no items, are saved on the card named", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const reply = await send(fetchWorker, key, [
    { clientId: "pen-1", day: dayBack(4), shop: "Paper Crane Stationers", total: "18.45", currency: "SGD", paidWith: "UOB One", category: "shopping",
      items: [{ name: "Gel pen 0.5", amount: "12.00" }, { name: "Notebook A5", amount: "8.50" }, { name: "Member discount", amount: "-2.05" }] },
    { clientId: "slip-1", day: dayBack(4), shop: "Harbour Optics", total: "45.00", currency: "SGD", paidWith: "UOB One ending 1234" }
  ]);
  const [pen, slip] = reply.payload.results;
  assert.equal(pen.outcome, "saved");
  const penEntry = await entry(db, pen.entryId);
  assert.deepEqual([penEntry.amount_minor, penEntry.category], [1845, "Shopping"]);
  assert.match(penEntry.note, /Member discount SGD -2\.05/);
  assert.equal(slip.outcome, "saved");
  const slipEntry = await entry(db, slip.entryId);
  assert.deepEqual([slipEntry.amount_minor, slipEntry.account_name, slipEntry.category], [4500, "UOB One", "Other"]);
  assert.deepEqual(slip.flags.map((flag) => flag.code), ["category_other"]);
});

test("paid by the other person: shared goes to Splits as their expense; all theirs records nothing", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const before = await entryCount(db);
  const reply = await send(fetchWorker, key, [
    { clientId: "joyce-half", day: dayBack(2), shop: "Kiosk Ferry Snacks", total: "12.40", currency: "SGD", paidBy: "Joyce", paidWith: "Citi Rewards", split: [{ person: "Joyce", share: "half" }] },
    { clientId: "joyce-own", day: dayBack(2), shop: "Lily Florist", total: "30.00", currency: "SGD", paidBy: "Joyce" }
  ]);
  const [half, own] = reply.payload.results;
  assert.equal(half.outcome, "added_to_splits", JSON.stringify(half));
  assert.equal(own.outcome, "nothing_to_record");
  assert.equal(await entryCount(db), before);
  const [split] = await rows(db, "SELECT payer_person_id, total_amount_minor, payment_method, payment_status, linked_transaction_id FROM split_expenses WHERE id = ?", half.splitExpenseId);
  assert.deepEqual(split, { payer_person_id: JOYCE, total_amount_minor: 1240, payment_method: "card", payment_status: "awaiting_statement", linked_transaction_id: null });
  const splitShares = await rows(db, "SELECT person_id, amount_minor FROM split_expense_shares WHERE split_expense_id = ? ORDER BY person_id DESC", half.splitExpenseId);
  assert.deepEqual(splitShares, [{ person_id: TIM, amount_minor: 620 }, { person_id: JOYCE, amount_minor: 620 }]);
  assert.match(half.message, /Tim's share is SGD 6\.20/);
});

test("the same client id twice changes nothing and returns the first answer", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const first = await send(fetchWorker, key, [sharedDinner()]);
  const dump = await dumpDatabase(db);
  const second = await send(fetchWorker, key, [sharedDinner()]);
  assert.equal(second.payload.results[0].replayed, true);
  assert.equal(second.payload.results[0].entryId, first.payload.results[0].entryId);
  const after = await dumpDatabase(db);
  for (const table of ["transactions", "split_expenses", "split_expense_shares", "assistant_intake_purchases"]) {
    assert.deepEqual(after[table], dump[table], table);
  }
});

test("a batch of 20 saves 20, and 21 is refused whole", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const purchases = Array.from({ length: 20 }, (_, index) => ({
    clientId: `kiosk-${index}`, day: dayBack(1 + (index % 5)), shop: `Corner Kiosk ${index + 1}`, total: `${index + 1}.10`, currency: "SGD", paidWith: "UOB One"
  }));
  const before = await entryCount(db);
  const reply = await send(fetchWorker, key, purchases);
  assert.equal(reply.status, 200);
  assert.deepEqual([...new Set(reply.payload.results.map((result) => result.outcome))], ["saved"]);
  assert.equal(await entryCount(db), before + 20);
  assert.equal(reply.payload.summary, "20 saved.");
  const tooMany = await send(fetchWorker, key, [...purchases, { ...purchases[0], clientId: "kiosk-20" }]);
  assert.equal(tooMany.status, 413);
});

test("a receipt for an Apple Pay estimate already there updates that entry, never its bank facts", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  await saveYenRate(db);
  await enableShortcut(db);
  const tap = await shortcutPost(fetchWorker, { date: dayBack(2), description: "Hoshi Mart Gyoen-mae", name: "UOB One", amount: "JP¥1,280" });
  assert.equal(tap.status, 200, JSON.stringify(tap.payload));
  const before = await entry(db, tap.payload.entryId);
  const key = await makeKey(fetchWorker);
  const count = await entryCount(db);

  const reply = await send(fetchWorker, key, [konbini({ paidWith: "unknown" })]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "updated", JSON.stringify(result));
  assert.equal(result.entryId, tap.payload.entryId);
  assert.equal(await entryCount(db), count);
  const after = await entry(db, tap.payload.entryId);
  for (const field of ["description", "amount_minor", "transaction_date", "account_name", "original_amount_minor", "external_reference"]) {
    assert.equal(after[field], before[field], field);
  }
  assert.match(after.note, /Receipt items:/);
});

test("a receipt on the card of a waiting tap with no details finishes that tap", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  await enableShortcut(db);
  const held = await shortcutPost(fetchWorker, { date: dayBack(0), name: "UOB One", requestId: "apple-pay-20261128120000000", clientVersion: "apple-pay-api-2026-11-17-v8", amount: "" });
  assert.equal(held.status, 202, JSON.stringify(held.payload));
  const key = await makeKey(fetchWorker);
  const reply = await send(fetchWorker, key, [{ clientId: "bare-1", day: dayBack(0), shop: "Blue Door Bakery", total: "7.80", currency: "SGD", paidWith: "UOB One" }]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "finished_waiting_payment", JSON.stringify(result));
  const [tapRow] = await rows(db, "SELECT status, entry_id FROM waiting_taps");
  assert.deepEqual(tapRow, { status: "completed", entry_id: result.entryId });
  assert.deepEqual([(await entry(db, result.entryId)).description, (await entry(db, result.entryId)).amount_minor], ["Blue Door Bakery", 780]);

  // Undo puts the tap back to waiting and removes the entry.
  const undone = await undo(fetchWorker, key, { clientIds: ["bare-1"] });
  assert.equal(undone.payload.results[0].undone, true);
  assert.deepEqual(await rows(db, "SELECT status, entry_id FROM waiting_taps"), [{ status: "waiting", entry_id: null }]);
  assert.equal(await entry(db, result.entryId), undefined);
});

test("two entries that could be it: nothing is saved, it needs a look with both as candidates", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  for (const accountName of ["UOB One", "UOB Lady's"]) {
    const created = await api("/api/entries/create", { accountName, categoryName: "Food & Drinks", date: dayBack(2), description: "Lantern Noodle House", amountMinor: 5420, entryType: "expense", ownershipType: "direct" });
    assert.equal(created.status, 200, JSON.stringify(created.payload));
  }
  const key = await makeKey(fetchWorker);
  const before = await entryCount(db);
  const reply = await send(fetchWorker, key, [sharedDinner({ day: dayBack(2) })]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "needs_a_look", JSON.stringify(result));
  assert.equal(result.candidates.length, 2);
  assert.equal(await entryCount(db), before);
  assert.deepEqual((await rows(db, "SELECT outcome FROM assistant_intake_purchases")).map((row) => row.outcome), ["needs_look"]);
});

test("refused, nothing kept: an unknown person, a card number, an impossible day; flagged: unknown category, items that do not add up", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const dump = await dumpDatabase(db);
  const reply = await send(fetchWorker, key, [
    { clientId: "who-1", day: dayBack(1), shop: "Tea Stall", total: "3.20", currency: "SGD", paidBy: "Alex" },
    { clientId: "card-1", day: dayBack(1), shop: "Tea Stall", total: "3.20", currency: "SGD", note: "card 4111 1111 1111 1111" },
    { clientId: "card-2", day: dayBack(1), shop: "Tea Stall", total: "3.20", currency: "SGD", paidWith: "Visa 41111111" },
    { clientId: "day-1", day: dayBack(-5), shop: "Tea Stall", total: "3.20", currency: "SGD" }
  ]);
  assert.deepEqual(reply.payload.results.map((result) => [result.outcome, result.field]), [
    ["refused", "paidBy"], ["refused", "note"], ["refused", "paidWith"], ["refused", "day"]
  ]);
  const after = await dumpDatabase(db);
  assert.equal(JSON.stringify(after).includes("4111"), false);
  assert.deepEqual(after.transactions, dump.transactions);
  assert.deepEqual(after.assistant_intake_purchases, []);

  const flagged = await send(fetchWorker, key, [
    { clientId: "cat-1", day: dayBack(1), shop: "Moon Gadgets", total: "20.00", currency: "SGD", paidWith: "UOB One", category: "spaceships" },
    { clientId: "sum-1", day: dayBack(1), shop: "Fig & Olive Deli", total: "20.00", currency: "SGD", paidWith: "UOB One", category: "groceries",
      items: [{ name: "Olives", amount: "6.00", whose: "Joyce" }, { name: "Bread", amount: "5.00", whose: "Tim" }] }
  ]);
  const [cat, sum] = flagged.payload.results;
  assert.equal(cat.outcome, "saved");
  assert.deepEqual(cat.flags.map((flag) => flag.code), ["category_other"]);
  assert.equal((await entry(db, cat.entryId)).category, "Other");
  assert.equal(sum.outcome, "saved");
  assert.deepEqual(sum.flags.map((flag) => flag.code), ["items_dont_add_up"]);
  const sumEntry = await entry(db, sum.entryId);
  assert.equal(sumEntry.amount_minor, 2000);
  assert.deepEqual(await shares(db, sum.entryId), []);
  assert.doesNotMatch(sumEntry.note ?? "", /Olives/);
});

test("keys: another household's, a stopped one, none, a replayed nonce, a photo and an oversize body are refused before anything is read", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const other = "mm_ai_another-household-key-0000000000000000000000";
  await db.prepare("INSERT INTO assistant_keys (id, household_id, person_id, name, key_hash, key_hint) VALUES ('assistant-key-x', 'household-other', ?, 'Theirs', ?, '0000')")
    .bind(TIM, createHash("sha256").update(other).digest("hex")).run();
  const purchase = [konbini()];
  assert.equal((await send(fetchWorker, other, purchase)).status, 401);
  assert.equal((await send(fetchWorker, null, purchase)).status, 401);
  assert.equal((await send(fetchWorker, "mm_ai_wrong", purchase)).status, 401);

  const nonce = "nonce-repeated-0123456789";
  assert.equal((await send(fetchWorker, key, [sharedDinner()], { nonce })).status, 200);
  assert.equal((await send(fetchWorker, key, [sharedDinner()], { nonce })).status, 409);
  assert.equal((await send(fetchWorker, key, purchase, { timestamp: Date.now() - 10 * 60 * 1000 })).status, 401);
  assert.equal((await send(fetchWorker, key, [{ ...konbini(), image: "data:image/jpeg;base64,AAAA" }])).status, 415);
  assert.equal((await post(fetchWorker, key, "/api/intake/purchases", null, { contentType: "multipart/form-data; boundary=x", raw: "--x--" })).status, 415);
  assert.equal((await post(fetchWorker, key, "/api/intake/purchases", null, { raw: JSON.stringify({ purchases: [konbini({ note: "x".repeat(300 * 1024) })] }) })).status, 413);

  const keys = await (await fetchWorker("/api/settings/assistant-keys")).json();
  assert.equal(keys.keys.length, 1);
  assert.equal(JSON.stringify(keys).includes(key), false);
  const revoked = await fetchWorker("/api/settings/assistant-keys/revoke", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keyId: keys.keys[0].id }) });
  assert.equal(revoked.status, 200);
  assert.equal((await send(fetchWorker, key, [sharedDinner({ clientId: "after-stop" })])).status, 401);
});

test("only the Shortcut Worker's listed paths answer there, and the intake is one of them", async (t) => {
  const apiOnly = { ...template, config: { ...template.config, vars: { ...template.config.vars, SHORTCUT_API_ONLY: "true" } } };
  const { fetch: fetchWorker } = await openSeededDatabase(t, apiOnly);
  // Settings' key routes are not on it: the key is made in the app.
  assert.equal((await fetchWorker("/api/settings/assistant-keys")).status, 404);
  assert.equal((await send(fetchWorker, "mm_ai_none", [konbini()])).status, 401);
  assert.equal((await fetchWorker("/api/intake/purchases")).status, 405);
});

test("undo reverses exactly one purchase: the entry and its split go, balances back to the cent", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const before = await dumpDatabase(db);
  const sent = await send(fetchWorker, key, [sharedDinner(), { clientId: "keep-1", day: dayBack(3), shop: "Corner Kiosk", total: "2.00", currency: "SGD", paidWith: "UOB One" }]);
  const dinnerId = sent.payload.results[0].entryId;
  const reply = await undo(fetchWorker, key, { clientIds: ["dinner-1"] });
  assert.deepEqual(reply.payload.results.map((result) => result.undone), [true]);
  assert.equal(await entry(db, dinnerId), undefined);
  // Month totals: only the kiosk's SGD 2.00 is left of the batch, to the cent.
  const month = dayBack(3).slice(0, 7);
  const totals = await snapshotTotals(db, month);
  const beforeTotals = Object.fromEntries((before.monthly_snapshots ?? [])
    .filter((row) => `${row.year}-${String(row.month).padStart(2, "0")}` === month)
    .map((row) => [row.person_scope, row.total_expense_minor]));
  const diffs = Object.fromEntries(totals.map((row) => [row.person_scope, row.total_expense_minor - (beforeTotals[row.person_scope] ?? 0)]));
  assert.ok(Object.values(diffs).every((diff) => diff === 0 || diff === 200), JSON.stringify(diffs));
  assert.ok(Object.values(diffs).includes(200), JSON.stringify(diffs));
  const active = await rows(db, "SELECT id FROM split_expenses WHERE deleted_at IS NULL");
  assert.equal(active.length, before.split_expenses.filter((row) => !row.deleted_at).length);
  assert.ok(await entry(db, sent.payload.results[1].entryId));
  assert.equal((await undo(fetchWorker, key, { clientIds: ["dinner-1"] })).payload.results[0].undone, false);
  // Undo a whole batch.
  const batch = await undo(fetchWorker, key, { batchId: sent.payload.batchId });
  assert.deepEqual(batch.payload.results.map((result) => result.undone), [false, true]);
});

test("source links: kept only for an address on the household's list, refused with a key in it, removed by Undo", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const link = { label: "Receipt box", url: "https://receipts.example/purchases/abc123#items" };
  // An empty list: the link is dropped with a flag, never stored.
  const none = await send(fetchWorker, key, [{ ...sharedDinner(), source: link }]);
  assert.equal(none.payload.results[0].outcome, "saved");
  assert.deepEqual(none.payload.results[0].flags.map((flag) => flag.code), ["link_not_kept"]);
  assert.deepEqual(await rows(db, "SELECT * FROM source_links"), []);

  assert.equal((await setOrigins(fetchWorker, ["receipts.example"])).payload.origins[0], "https://receipts.example");
  const kept = await send(fetchWorker, key, [{ ...sharedDinner({ clientId: "dinner-2", shop: "Paper Lantern Cafe" }), source: link }]);
  const entryId = kept.payload.results[0].entryId;
  assert.deepEqual(await rows(db, "SELECT entity_kind, entity_id, label, url FROM source_links"), [{ entity_kind: "entry", entity_id: entryId, label: "Receipt box", url: link.url }]);
  const elsewhere = await send(fetchWorker, key, [{ ...sharedDinner({ clientId: "dinner-3", shop: "Kopi Corner" }), source: { label: "Other", url: "https://elsewhere.example/p/1" } }]);
  assert.match(elsewhere.payload.results[0].flags[0].message, /elsewhere\.example was not kept/);

  const refusedLinks = await send(fetchWorker, key, [
    { ...sharedDinner({ clientId: "l1" }), source: { label: "x", url: "https://receipts.example/p?token=abc" } },
    { ...sharedDinner({ clientId: "l2" }), source: { label: "x", url: "javascript:alert(1)" } },
    { ...sharedDinner({ clientId: "l3" }), source: { label: "x", url: "data:text/html,hi" } },
    { ...sharedDinner({ clientId: "l4" }), source: { label: "x", url: `https://receipts.example/p?id=${"a".repeat(60)}` } }
  ]);
  assert.deepEqual(refusedLinks.payload.results.map((result) => [result.outcome, result.field]), [["refused", "source"], ["refused", "source"], ["refused", "source"], ["refused", "source"]]);
  await undo(fetchWorker, key, { clientIds: ["dinner-2"] });
  assert.deepEqual(await rows(db, "SELECT * FROM source_links"), []);
});

test("a resend after it changed at the source never undoes what the person did in Monies Map", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const first = await send(fetchWorker, key, [sharedDinner()]);
  const entryId = first.payload.results[0].entryId;
  // The person files it under Groceries and edits the split by hand.
  assert.equal((await api("/api/entries/update-category", { changes: [{ entryId, fromCategoryName: "Food & Drinks", categoryName: "Groceries" }] })).status, 200);
  const [split] = await rows(db, "SELECT id FROM split_expenses WHERE linked_transaction_id = ?", entryId);
  await db.prepare("UPDATE split_expense_shares SET amount_minor = CASE person_id WHEN ? THEN 2710 ELSE 2710 END WHERE split_expense_id = ?").bind(TIM, split.id).run();

  // The source changes the category, a dish's owner and the note.
  const resent = await send(fetchWorker, key, [sharedDinner({ category: "Entertainment", note: "Birthday dinner", items: sharedDinner().items.map((item) => (item.name === "Gyoza" ? { ...item, whose: "Joyce" } : item)) })]);
  const [result] = resent.payload.results;
  assert.equal(result.outcome, "updated", JSON.stringify(result));
  assert.deepEqual(result.kept.map((item) => [item.field, item.reason]), [["category", "kept: changed in Monies Map"], ["split", "kept: changed in Monies Map"]]);
  const now = await entry(db, entryId);
  assert.equal(now.category, "Groceries");
  assert.match(now.note, /Birthday dinner/);
  assert.deepEqual((await shares(db, entryId)).map((row) => row.amount_minor), [2710, 2710]);

  // Deleted in Monies Map: a resend does not bring it back.
  assert.equal((await api("/api/entries/delete", { entryId })).status, 200);
  const gone = await send(fetchWorker, key, [sharedDinner({ note: "Again" })]);
  assert.equal(gone.payload.results[0].outcome, "removed_in_monies_map");
  assert.equal(await entry(db, entryId), undefined);
});

test("a resend changes a field the intake wrote and nobody touched, and leaves a statement-certified amount alone", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const first = await send(fetchWorker, key, [sharedDinner()]);
  const entryId = first.payload.results[0].entryId;
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified', amount_minor = 5430 WHERE id = ?").bind(entryId).run();
  const resent = await send(fetchWorker, key, [sharedDinner({ total: "60.00", category: "Entertainment", items: [] , split: [{ person: "Joyce", share: "40%" }] })]);
  const [result] = resent.payload.results;
  assert.equal(result.outcome, "updated", JSON.stringify(result));
  assert.deepEqual(result.kept.map((item) => item.field), ["amount"]);
  const now = await entry(db, entryId);
  assert.deepEqual([now.amount_minor, now.category, now.bank_certification_status], [5430, "Entertainment", "statement_certified"]);
  // 60% of the certified 54.30 for Tim (the first person), rounded down.
  assert.deepEqual((await shares(db, entryId)).map((row) => row.amount_minor), [3258, 2172]);
});

test("a resend after the split was settled up does not change the split", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const first = await send(fetchWorker, key, [sharedDinner()]);
  const entryId = first.payload.results[0].entryId;
  const [split] = await rows(db, "SELECT split_batch_id FROM split_expenses WHERE linked_transaction_id = ?", entryId);
  await db.prepare("UPDATE split_batches SET closed_on = ? WHERE id = ?").bind(dayBack(0), split.split_batch_id).run();
  const resent = await send(fetchWorker, key, [sharedDinner({ split: [{ person: "Joyce", share: "all" }] })]);
  assert.deepEqual(resent.payload.results[0].kept.map((item) => [item.field, item.reason]), [["split", "kept: already settled up on Splits"]]);
  assert.deepEqual((await shares(db, entryId)).map((row) => row.amount_minor), [2829, 2591]);
});

test("status: what Monies Map holds now, for this person's own ids only, at most 20 at once", async (t) => {
  const { db, fetch: fetchWorker } = await openSeededDatabase(t, template);
  const timKey = await makeKey(fetchWorker, TIM);
  const joyceKey = await makeKey(fetchWorker, JOYCE, "Joyce's phone");
  const sent = await send(fetchWorker, timKey, [sharedDinner()]);
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified', amount_minor = 5430 WHERE id = ?").bind(sent.payload.results[0].entryId).run();

  const mine = await status(fetchWorker, timKey, ["dinner-1", "never-sent"]);
  assert.equal(mine.status, 200);
  const [dinner, missing] = mine.payload.purchases;
  assert.deepEqual({ ...dinner, link: undefined }, {
    clientId: "dinner-1", state: "saved", confirmed: true, amount: 54.3, currency: "SGD", date: dayBack(3),
    shares: [{ person: "Tim", amount: 28.29, currency: "SGD" }, { person: "Joyce", amount: 25.91, currency: "SGD" }], link: undefined
  });
  assert.match(dinner.link, /editing_entry=/);
  assert.deepEqual(missing, { clientId: "never-sent", state: "not_found" });
  // Joyce's key does not see Tim's purchases.
  assert.deepEqual((await status(fetchWorker, joyceKey, ["dinner-1"])).payload.purchases, [{ clientId: "dinner-1", state: "not_found" }]);
  assert.equal((await status(fetchWorker, timKey, Array.from({ length: 21 }, (_, index) => `id-${index}`))).status, 400);
  // Bounded: 20 ids at most, each a handful of fields (the contract rides along).
  assert.ok(JSON.stringify(mine.payload).length < 3000);
});

test("a kept link shows where each screen shows it: the entry, its Splits expense, the trip in the list and on its page, and a Needs a look line", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  await setOrigins(fetchWorker, ["https://receipts.example"]);
  const trip = await api("/api/trip-events/save", { name: "Harbour weekend", startDate: dayBack(5), endDate: dayBack(0), currency: "SGD" });
  assert.equal(trip.status, 200, JSON.stringify(trip.payload));
  const tripId = trip.payload.tripEvent.id;
  const entryLink = { label: "Receipt box", url: "https://receipts.example/p/dinner#items" };
  const tripLink = { label: "Receipt box", url: "https://receipts.example/trips/harbour" };
  // Two entries that could be it for the second purchase: a Needs a look line.
  for (const accountName of ["UOB One", "UOB Lady's"]) {
    await api("/api/entries/create", { accountName, categoryName: "Other", date: dayBack(1), description: "Tide Kiosk", amountMinor: 900, entryType: "expense", ownershipType: "direct" });
  }
  const reply = await send(fetchWorker, key, [
    { ...sharedDinner(), trip: "Harbour weekend", source: entryLink, tripSource: tripLink },
    { clientId: "unsure-1", day: dayBack(1), shop: "Tide Kiosk", total: "9.00", currency: "SGD", trip: "Harbour weekend", source: { label: "Receipt box", url: "https://receipts.example/p/kiosk" } }
  ]);
  const [dinner, unsure] = reply.payload.results;
  assert.equal(dinner.outcome, "saved", JSON.stringify(dinner));
  assert.equal(unsure.outcome, "needs_a_look", JSON.stringify(unsure));

  const month = dayBack(3).slice(0, 7);
  const entriesPage = await (await fetchWorker(`/api/entries-page?month=${month}&view=household`)).json();
  assert.match(JSON.stringify(entriesPage), /"sourceLink":\{"label":"Receipt box","url":"https:\/\/receipts\.example\/p\/dinner#items"\}/);
  const splitsPage = await (await fetchWorker(`/api/splits-page?month=${month}&view=household`)).json();
  assert.match(JSON.stringify(splitsPage), /receipts\.example\/p\/dinner#items/);
  const tripList = await (await fetchWorker("/api/trip-events")).json();
  assert.deepEqual(tripList.tripEvents.find((item) => item.id === tripId).sourceLink, tripLink);
  const tripPage = (await (await fetchWorker(`/api/trip-page?trip=${tripId}`)).json()).tripPage;
  assert.deepEqual(tripPage.tripEvent.sourceLink, tripLink);
  const look = tripPage.needsLook.find((item) => item.reason === "receipt_unsure");
  const kiosk = (await rows(db, "SELECT id FROM transactions WHERE description = 'Tide Kiosk' ORDER BY id")).map((row) => row.id);
  assert.deepEqual(look, { reason: "receipt_unsure", id: look.id, date: dayBack(1), name: "Tide Kiosk", sourceLink: { label: "Receipt box", url: "https://receipts.example/p/kiosk" }, why: "several", count: 2, entryIds: look.entryIds });
  assert.deepEqual([...look.entryIds].sort(), kiosk);

  // Undo takes the purchase's links with it, and the unsure line leaves the trip.
  await undo(fetchWorker, key, { clientIds: ["dinner-1", "unsure-1"] });
  assert.deepEqual(await rows(db, "SELECT * FROM source_links"), []);
  const after = (await (await fetchWorker(`/api/trip-page?trip=${tripId}`)).json()).tripPage;
  assert.equal(after.needsLook?.some((item) => item.reason === "receipt_unsure") ?? false, false);
  assert.equal(after.tripEvent.sourceLink, undefined);
});

test("each reason a purchase is kept as needs a look reaches the trip page with why, how many and which entries", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const trip = await api("/api/trip-events/save", { name: "Harbour weekend", startDate: dayBack(5), endDate: dayBack(0), currency: "SGD" });
  const tripId = trip.payload.tripEvent.id;
  await saveYenRate(db);
  const tide = await api("/api/entries/create", { accountName: "UOB One", categoryName: "Other", date: dayBack(1), description: "Tide Kiosk", amountMinor: 1143, entryType: "expense", ownershipType: "direct" });
  const reply = await send(fetchWorker, key, [
    // The one entry that day is in SGD and the receipt in yen, close at the day's rate: not sure.
    { clientId: "weak-1", day: dayBack(1), shop: "Tide Kiosk", total: "1280", currency: "JPY", trip: "Harbour weekend" },
    { clientId: "unsure-total", day: dayBack(2), shop: "Pier Cafe", total: "12.00", currency: "SGD", unsure: ["total"], trip: "Harbour weekend" }
  ]);
  const outcomes = reply.payload.results.map((result) => [result.clientId, result.outcome]);
  assert.deepEqual(outcomes, [["weak-1", "needs_a_look"], ["unsure-total", "needs_a_look"]], JSON.stringify(reply.payload));
  const lines = (await (await fetchWorker(`/api/trip-page?trip=${tripId}`)).json()).tripPage.needsLook.filter((item) => item.reason === "receipt_unsure");
  const byName = Object.fromEntries(lines.map((item) => [item.name, item]));
  assert.deepEqual(byName["Tide Kiosk"], { reason: "receipt_unsure", id: byName["Tide Kiosk"].id, date: dayBack(1), name: "Tide Kiosk", why: "weak", count: 1, entryIds: [tide.payload.entryId] });
  assert.deepEqual(byName["Pier Cafe"], { reason: "receipt_unsure", id: byName["Pier Cafe"].id, date: dayBack(2), name: "Pier Cafe", why: "unsure" });
  // A line kept before the reason was recorded still lists, with no reason.
  await db.prepare("UPDATE assistant_intake_purchases SET written_json = '{}' WHERE merchant = 'Pier Cafe'").run();
  const old = (await (await fetchWorker(`/api/trip-page?trip=${tripId}`)).json()).tripPage.needsLook.find((item) => item.name === "Pier Cafe");
  assert.deepEqual(old, { reason: "receipt_unsure", id: old.id, date: dayBack(2), name: "Pier Cafe" });
});

test("a waiting Apple Pay payment that may be it, and cash with no cash wallet, are kept as needs a look with their reason; paid by the other person in cash is still recorded", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  await enableShortcut(db);
  const trip = await api("/api/trip-events/save", { name: "Harbour weekend", startDate: dayBack(5), endDate: dayBack(0), currency: "SGD" });
  const tripId = trip.payload.tripEvent.id;
  // Two payments with no details on the same card the same day: either could be it.
  for (const requestId of ["apple-pay-20261128090000000", "apple-pay-20261128091500000"]) {
    const held = await shortcutPost(fetchWorker, { date: dayBack(0), name: "UOB One", requestId, clientVersion: "apple-pay-api-2026-11-17-v8", amount: "" });
    assert.equal(held.status, 202, JSON.stringify(held.payload));
  }
  const key = await makeKey(fetchWorker);
  const before = await entryCount(db);
  const reply = await send(fetchWorker, key, [
    { clientId: "tap-1", day: dayBack(0), shop: "Blue Door Bakery", total: "7.80", currency: "SGD", paidWith: "UOB One", trip: "Harbour weekend" },
    { clientId: "cash-1", day: dayBack(1), shop: "Night Market Satay", total: "14.00", currency: "SGD", paidWith: "cash", trip: "Harbour weekend" },
    { clientId: "cash-joyce", day: dayBack(1), shop: "Night Market Drinks", total: "6.00", currency: "SGD", paidWith: "cash", paidBy: "Joyce", split: [{ person: "Joyce", share: "half" }] }
  ]);
  const [tap, cash, joyce] = reply.payload.results;
  assert.equal(tap.outcome, "needs_a_look", JSON.stringify(tap));
  assert.match(tap.message, /2 Apple Pay payments with no details are waiting/);
  assert.equal(tap.candidates.length, 2);
  assert.equal(cash.outcome, "needs_a_look", JSON.stringify(cash));
  assert.match(cash.message, /Tim has no cash wallet set/);
  assert.equal(joyce.outcome, "added_to_splits", JSON.stringify(joyce));
  assert.equal(await entryCount(db), before);
  assert.deepEqual((await rows(db, "SELECT status FROM waiting_taps")).map((row) => row.status), ["waiting", "waiting"]);
  const lines = (await (await fetchWorker(`/api/trip-page?trip=${tripId}`)).json()).tripPage.needsLook.filter((item) => item.reason === "receipt_unsure");
  const byName = Object.fromEntries(lines.map((item) => [item.name, item]));
  assert.equal(byName["Blue Door Bakery"].why, "waiting_tap");
  assert.equal(byName["Blue Door Bakery"].count, 2);
  assert.ok(byName["Blue Door Bakery"].tapId);
  assert.equal(byName["Night Market Satay"].why, "no_wallet");
});

test("a yen receipt whose charged S$ equals a statement row with no yen on it updates that row instead of saving a second entry", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  // No saved yen rate: the statement row (Amaze, S$ only) can be reached
  // only through the charged amount the sender saw.
  const bank = await api("/api/entries/create", { accountName: "UOB One", categoryName: "Food & Drinks", date: dayBack(2), description: "AMAZE* HOSHI MART GYOEN", amountMinor: 1143, entryType: "expense", ownershipType: "direct" });
  assert.equal(bank.status, 200, JSON.stringify(bank.payload));
  const bankId = bank.payload.entryId ?? bank.payload.entry?.id;
  const key = await makeKey(fetchWorker);
  const count = await entryCount(db);

  const reply = await send(fetchWorker, key, [konbini({ charged: { amount: "11.43", currency: "SGD" } })]);
  const [result] = reply.payload.results;
  assert.equal(result.outcome, "updated", JSON.stringify(result));
  assert.equal(result.entryId, bankId);
  assert.equal(await entryCount(db), count);
  const after = await entry(db, bankId);
  assert.equal(after.amount_minor, 1143);
  assert.equal(after.description, "AMAZE* HOSHI MART GYOEN");
  assert.match(after.note, /Receipt items:/);

  // A charged amount that is not the row's figure is a different purchase:
  // with no rate to compare yen, it is saved as its own entry.
  const other = await send(fetchWorker, key, [konbini({ clientId: "konbini-2", charged: { amount: "11.48", currency: "SGD" } })]);
  assert.notEqual(other.payload.results[0].entryId, bankId, JSON.stringify(other.payload.results[0]));
});

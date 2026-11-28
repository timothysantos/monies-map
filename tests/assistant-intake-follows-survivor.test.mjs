// A purchase another app sent is recorded with the id of the entry it made or
// updated (docs/audits/assistant-intake.md, "When an entry the intake points
// at is removed or replaced"). Statement clean-ups that remove one entry for
// a twin that stays (a wrong-card Apple Pay copy; a statement's second copy)
// move the record, its source link, its "not checked" marker and its trip to
// the survivor in the clean-up's own batch; a removal with no survivor leaves
// the record reporting "removed". Real Worker, local D1, demo household.
// Invented shops except where the sanitized card fixtures name them.
import assert from "node:assert/strict";
import test from "node:test";

import { assertSameDatabase, createSeededTemplate, dumpDatabase, failingStatement, openSeededDatabase, rows, snapshotTotals } from "./support/d1-workspace.mjs";
import { countingDatabase } from "./support/d1-counting.mjs";
import { dayBack, makeKey, send, setOrigins, status, undo, post } from "./support/assistant-intake.mjs";
import {
  LADYS_FILE,
  ONE_CARD_FILE,
  commitBody,
  commitFile,
  createCards,
  previewFile,
  saveApplePayEntries
} from "./support/wrong-card-scenario.mjs";
import {
  STATEMENT_MONTH,
  commitBody as statementCommitBody,
  compareLadysCard,
  previewStatement,
  setUpWrongCardScenario
} from "./support/uob-wrong-card-scenario.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const ONE_LABEL = "CC_TXN_History_14Oct2026-onecard";
const LADY_LABEL = "CC_TXN_History_13Oct2026-ladys";
const LINK = { label: "Receipt box", url: "https://receipts.example/purchases/cs-1" };

const record = async (db, clientId) => (await rows(db, "SELECT id, entry_id, outcome, trip_event_id, undone_at, undo_json, written_json FROM assistant_intake_purchases WHERE client_id = ?", clientId))[0];
const linksOf = (db) => rows(db, "SELECT entity_id, label, url, intake_purchase_id FROM source_links WHERE entity_kind = 'entry' ORDER BY url");
const tripOf = async (db, entryId) => (await rows(db, "SELECT trip_event_id FROM trip_event_entries WHERE transaction_id = ?", entryId))[0]?.trip_event_id ?? null;
const splitCount = async (db) => (await rows(db, "SELECT COUNT(*) AS n FROM split_expenses WHERE deleted_at IS NULL"))[0].n;
const ledgerExpenseMinor = async (db, month) => Number((await rows(db, "SELECT COALESCE(SUM(amount_minor), 0) AS n FROM transactions WHERE entry_type = 'expense' AND substr(transaction_date, 1, 7) = ?", month))[0].n);
const entryRow = async (db, id) => (await rows(db, "SELECT id, description, amount_minor, account_id, external_reference, bank_certification_status, note, category_id FROM transactions WHERE id = ?", id))[0];

// Tim's October trip, then the Apple Pay entries on Lady's Card (the wrong
// card for all three), then a purchase from another app for the Cold Storage
// one: it updates that entry (note, trip, link back) and keeps its bank facts.
async function sentOnAppleTap(t) {
  const workspace = await openSeededDatabase(t, template);
  const { api, fetch: fetchWorker } = workspace;
  await createCards(api);
  const entryIds = await saveApplePayEntries(workspace);
  const key = await makeKey(fetchWorker);
  assert.equal((await setOrigins(fetchWorker, ["receipts.example"])).payload.ok, true);
  const trip = await api("/api/trip-events/save", { name: "Singapore October", startDate: "2026-10-09", endDate: "2026-10-13" });
  assert.equal(trip.status, 200, JSON.stringify(trip.payload));
  const tripEventId = trip.payload.tripEvent.id;
  const started = await post(fetchWorker, key, "/api/intake/trips", { operation: "start", senderTripId: "oct-1", linkTripId: tripEventId });
  assert.equal(started.status, 200, JSON.stringify(started.payload));
  const sent = await send(fetchWorker, key, [{
    clientId: "cs-1", day: "2026-10-11", shop: "Cold Storage", total: "1.80", currency: "SGD", paidWith: "unknown",
    note: "Weekly milk", senderTripId: "oct-1", source: LINK
  }]);
  const [result] = sent.payload.results;
  assert.equal(result.outcome, "updated", JSON.stringify(result));
  assert.equal(result.entryId, entryIds[0]);
  return { ...workspace, key, entryIds, tripEventId, fetchWorker };
}

async function removeWrongCardCopies({ api }) {
  await commitFile(api, await previewFile(api, ONE_CARD_FILE, ONE_LABEL), ONE_LABEL);
  const preview = await previewFile(api, LADYS_FILE, LADY_LABEL);
  assert.equal(preview.wrongCardDuplicates.length, 3);
  // Only what the page offers as removable (high confidence): an entry on
  // Splits comes back as a note.
  return { preview, body: commitBody(preview, LADY_LABEL, { remove: preview.wrongCardDuplicates.filter((card) => card.confidence === "high") }) };
}

test("wrong-card clean-up: the purchase's record, link and trip follow the bank's row; one entry, no second split, balances unchanged", async (t) => {
  const ctx = await sentOnAppleTap(t);
  const { api, db, fetchWorker, key, entryIds, tripEventId } = ctx;
  const [before] = await rows(db, "SELECT id, note, category_id FROM transactions WHERE id = ?", entryIds[0]);
  assert.match(before.note, /Weekly milk/);
  const { preview, body } = await removeWrongCardCopies(ctx);
  const twin = preview.wrongCardDuplicates.find((card) => card.transactionId === entryIds[0]).twin;
  assert.equal(twin.kind, "ledger");
  const splitsBefore = await splitCount(db);

  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));

  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", entryIds[0]))[0].n, 0, "the Apple Pay copy is gone");
  const moved = await record(db, "cs-1");
  assert.equal(moved.entry_id, twin.id, "the record points at the bank's row");
  assert.equal(moved.outcome, "updated");
  assert.equal(moved.trip_event_id, tripEventId);
  assert.deepEqual(await linksOf(db), [{ entity_id: twin.id, label: LINK.label, url: LINK.url, intake_purchase_id: moved.id }]);
  assert.equal(await tripOf(db, twin.id), tripEventId);
  assert.equal(await splitCount(db), splitsBefore, "no split was made or doubled");
  assert.equal(JSON.parse(moved.undo_json).entryId, twin.id);
  assert.equal(JSON.parse(moved.undo_json).noteAfter, undefined, "the receipt's note is not on the bank's row, so Undo does not claim it");
  assert.equal((await snapshotTotals(db, "2026-10")).find((row) => row.person_scope === "household").total_expense_minor, await ledgerExpenseMinor(db, "2026-10"), "the month total is the ledger's, with the purchase counted once");
  const audit = await rows(db, "SELECT entity_id, detail FROM audit_events WHERE action = 'assistant_intake_followed_survivor'");
  assert.deepEqual(audit.map((row) => row.entity_id), [moved.id]);
  assert.deepEqual(JSON.parse(audit[0].detail), { clientId: "cs-1", from: entryIds[0], to: twin.id });

  // Status names the bank's row; a statement has not confirmed it yet.
  const state = await status(fetchWorker, key, ["cs-1"]);
  assert.deepEqual(state.payload.purchases.map((row) => [row.state, row.confirmed, row.amount, row.date]), [["updated", false, 1.8, "2026-10-11"]]);
  // A resend with a new link back updates the survivor (that link was the intake's own); its note is the bank row's own and its bank facts stay.
  const factsBefore = await entryRow(db, twin.id);
  const resent = await send(fetchWorker, key, [{
    clientId: "cs-1", day: "2026-10-11", shop: "Cold Storage", total: "1.80", currency: "SGD", paidWith: "unknown",
    note: "Weekly milk", senderTripId: "oct-1", source: { ...LINK, url: "https://receipts.example/purchases/cs-1b" }
  }]);
  assert.notEqual(resent.payload.results[0].outcome, "removed_in_monies_map", JSON.stringify(resent.payload));
  const factsAfter = await entryRow(db, twin.id);
  for (const field of ["description", "amount_minor", "account_id", "bank_certification_status"]) assert.equal(factsAfter[field], factsBefore[field], field);
  assert.equal(factsAfter.note, factsBefore.note, "the bank row's own note is left alone");
  assert.deepEqual((await linksOf(db)).map((row) => [row.entity_id, row.url]), [[twin.id, "https://receipts.example/purchases/cs-1b"]]);
  // A statement confirms the row: status says so; take back keeps it and loses only what was sent.
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE id = ?").bind(twin.id).run();
  assert.deepEqual((await status(fetchWorker, key, ["cs-1"])).payload.purchases.map((row) => [row.state, row.confirmed]), [["updated", true]]);
  const undone = await undo(fetchWorker, key, { clientIds: ["cs-1"] });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", twin.id))[0].n, 1, "the bank's row stays");
  assert.equal(await tripOf(db, twin.id), null, "its trip tag was what the app sent");
  assert.deepEqual(await linksOf(db), []);
  for (const field of ["description", "amount_minor", "account_id"]) assert.equal((await entryRow(db, twin.id))[field], factsBefore[field], field);
  assert.equal((await entryRow(db, twin.id)).bank_certification_status, "statement_certified");
});

test("wrong-card clean-up with the twin in the same file: the record follows the new row", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { api, db, fetch: fetchWorker } = workspace;
  await createCards(api);
  const entryIds = await saveApplePayEntries(workspace);
  await commitFile(api, await previewFile(api, LADYS_FILE, LADY_LABEL), LADY_LABEL);
  const key = await makeKey(fetchWorker);
  await setOrigins(fetchWorker, ["receipts.example"]);
  const sent = await send(fetchWorker, key, [{ clientId: "fp-1", day: "2026-10-11", shop: "FairPrice finest", total: "7.84", currency: "SGD", paidWith: "unknown", note: "Bread", source: { label: "Receipt box", url: "https://receipts.example/purchases/fp-1" } }]);
  assert.equal(sent.payload.results[0].outcome, "updated", JSON.stringify(sent.payload));
  assert.equal(sent.payload.results[0].entryId, entryIds[2]);
  const second = await previewFile(api, ONE_CARD_FILE, ONE_LABEL);
  assert.ok(second.wrongCardDuplicates.every((card) => card.twin.kind === "this_file"));

  const importId = await commitFile(api, second, ONE_LABEL, { remove: second.wrongCardDuplicates });

  const moved = await record(db, "fp-1");
  const [survivor] = await rows(db, "SELECT id, import_id, amount_minor FROM transactions WHERE id = ?", moved.entry_id);
  assert.deepEqual([survivor.import_id, survivor.amount_minor], [importId, 784], "the record points at the row this import made");
  assert.deepEqual((await linksOf(db)).map((row) => row.entity_id), [moved.entry_id]);
  assert.equal((await status(fetchWorker, key, ["fp-1"])).payload.purchases[0].state, "updated");
});

test("rolling the clean-up back puts the record, its link and the entry back where they were", async (t) => {
  const ctx = await sentOnAppleTap(t);
  const { api, db, entryIds, fetchWorker, key } = ctx;
  const { body } = await removeWrongCardCopies(ctx);
  const recordBefore = await record(db, "cs-1");
  const linkBefore = await linksOf(db);
  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.notEqual((await record(db, "cs-1")).entry_id, entryIds[0]);

  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));

  const back = await record(db, "cs-1");
  assert.deepEqual(back, recordBefore);
  assert.deepEqual(await linksOf(db), linkBefore);
  assert.equal((await status(fetchWorker, key, ["cs-1"])).payload.purchases[0].state, "updated");
});

test("taking back the trip keeps the bank's row the purchase followed to and removes only what was sent", async (t) => {
  const ctx = await sentOnAppleTap(t);
  const { api, db, fetchWorker, key } = ctx;
  const { body } = await removeWrongCardCopies(ctx);
  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const survivorId = (await record(db, "cs-1")).entry_id;
  await db.prepare("UPDATE transactions SET bank_certification_status = 'statement_certified' WHERE id = ?").bind(survivorId).run();
  const before = await entryRow(db, survivorId);

  const taken = await post(fetchWorker, key, "/api/intake/trips", { operation: "delete", senderTripId: "oct-1", mode: "takeBack" });

  assert.equal(taken.status, 200, JSON.stringify(taken.payload));
  const after = await entryRow(db, survivorId);
  assert.deepEqual([after.description, after.amount_minor, after.account_id, after.bank_certification_status], [before.description, before.amount_minor, before.account_id, "statement_certified"], "the bank's row stays whole");
  assert.equal(await tripOf(db, survivorId), null);
  assert.deepEqual(await linksOf(db), []);
  assert.notEqual((await record(db, "cs-1")).undone_at, null);
  assert.deepEqual(taken.payload.removed.filter((item) => item.name === "Cold Storage").map((item) => item.what), ["details"]);
});

test("an entry the sender put on Splits is never removed by the clean-up, so there is no split to move or double", async (t) => {
  const ctx = await sentOnAppleTap(t);
  const { api, db, fetchWorker, key, entryIds } = ctx;
  const splitsBefore = await splitCount(db);
  const sent = await send(fetchWorker, key, [{
    clientId: "cs-2", day: "2026-10-11", shop: "CS Fresh", total: "9.70", currency: "SGD", paidWith: "unknown", paidBy: "Tim",
    split: [{ person: "Joyce", share: "50%" }], note: "Salad", senderTripId: "oct-1"
  }]);
  assert.equal(sent.payload.results[0].entryId, entryIds[1], JSON.stringify(sent.payload));
  assert.equal(await splitCount(db), splitsBefore + 1);
  const { preview, body } = await removeWrongCardCopies(ctx);
  const note = preview.wrongCardDuplicates.find((card) => card.transactionId === entryIds[1]);
  assert.deepEqual([note.isLinked, note.confidence], [true, "medium"], "an entry on Splits is only a note, never offered for removal");
  assert.equal(body.wrongCardDuplicates.length, 2);
  const refused = await api("/api/imports/commit", { ...body, wrongCardDuplicates: [...body.wrongCardDuplicates, { transactionId: entryIds[1], twinKind: note.twin.kind, twinId: note.twin.id }] });
  assert.equal(refused.status, 400, "asking for it anyway is refused");
  assert.equal(await splitCount(db), splitsBefore + 1);

  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));

  assert.equal((await record(db, "cs-2")).entry_id, entryIds[1]);
  assert.equal(await splitCount(db), splitsBefore + 1);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM split_expenses WHERE linked_transaction_id = ?", entryIds[1]))[0].n, 1);
});

// The statement's second copy of OpenAI sits on Lady's Card; the One Card
// row the statement certified is its twin.
async function statementDuplicates(t) {
  const workspace = await openSeededDatabase(t, template);
  const { api, fetch: fetchWorker } = workspace;
  const scenario = await setUpWrongCardScenario(api);
  const key = await makeKey(fetchWorker);
  await setOrigins(fetchWorker, ["receipts.example"]);
  const trip = await api("/api/trip-events/save", { name: "April trip", startDate: "2026-04-18", endDate: "2026-04-22" });
  const started = await post(fetchWorker, key, "/api/intake/trips", { operation: "start", senderTripId: "apr-1", linkTripId: trip.payload.tripEvent.id });
  assert.equal(started.status, 200, JSON.stringify(started.payload));
  // Sent for the hand-recorded OpenAI entry: matched and updated.
  const sent = await send(fetchWorker, key, [{
    clientId: "ai-1", day: "2026-04-20", shop: "OpenAI", total: "29.49", currency: "SGD", paidWith: "unknown",
    note: "Subscription", senderTripId: "apr-1", source: { label: "Receipt box", url: "https://receipts.example/purchases/ai-1" }
  }]);
  assert.equal(sent.payload.results[0].outcome, "updated", JSON.stringify(sent.payload));
  assert.equal(sent.payload.results[0].entryId, scenario.entryIds.openai);
  const committed = await api("/api/imports/commit", statementCommitBody(scenario.statement, await previewStatement(api, scenario.statement)));
  assert.equal(committed.status, 200, JSON.stringify(committed.payload));
  const corrections = (await compareLadysCard(api, scenario.statement, scenario.ladysCardId)).statementDiagnosis.findings.map((finding) => finding.fix);
  assert.deepEqual(corrections.map((fix) => fix.kind), ["remove_duplicate_entry", "remove_duplicate_entry"]);
  return { ...workspace, ...scenario, key, fetchWorker, corrections, tripEventId: trip.payload.tripEvent.id };
}

test("statement compare removing a second copy: the record, link and trip follow the copy the statement certified; take back keeps it", async (t) => {
  const ctx = await statementDuplicates(t);
  const { api, db, fetchWorker, key, entryIds, ladysCardId, corrections, tripEventId } = ctx;
  const openaiFix = corrections.find((fix) => fix.entryId === entryIds.openai);
  const survivorId = openaiFix.coveredByEntryId;
  assert.equal((await entryRow(db, survivorId)).bank_certification_status, "statement_certified");
  const splitsBefore = await splitCount(db);
  const applied = await api("/api/accounts/checkpoints/statement-corrections/apply", { accountId: ladysCardId, checkpointMonth: STATEMENT_MONTH, corrections });
  assert.equal(applied.status, 200, JSON.stringify(applied.payload));

  const moved = await record(db, "ai-1");
  assert.equal(moved.entry_id, survivorId);
  assert.equal(await tripOf(db, survivorId), tripEventId);
  assert.deepEqual(await linksOf(db), [{ entity_id: survivorId, label: "Receipt box", url: "https://receipts.example/purchases/ai-1", intake_purchase_id: moved.id }]);
  assert.equal(await splitCount(db), splitsBefore);
  assert.equal((await snapshotTotals(db, "2026-04")).find((row) => row.person_scope === "household").total_expense_minor, await ledgerExpenseMinor(db, "2026-04"), "the month total is the ledger's, with the 29.49 counted once");
  assert.deepEqual((await status(fetchWorker, key, ["ai-1"])).payload.purchases.map((row) => [row.state, row.confirmed, row.amount]), [["updated", true, 29.49]]);

  const undone = await undo(fetchWorker, key, { clientIds: ["ai-1"] });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", survivorId))[0].n, 1, "the certified row stays");
  assert.equal(await tripOf(db, survivorId), null);
  assert.deepEqual(await linksOf(db), []);
});

test("undoing the statement correction puts the record, link and marker back on the restored entry", async (t) => {
  const ctx = await statementDuplicates(t);
  const { api, db, entryIds, ladysCardId, corrections } = ctx;
  const recordBefore = await record(db, "ai-1");
  const linkBefore = await linksOf(db);
  const applied = await api("/api/accounts/checkpoints/statement-corrections/apply", { accountId: ladysCardId, checkpointMonth: STATEMENT_MONTH, corrections });
  assert.equal(applied.status, 200, JSON.stringify(applied.payload));
  assert.notEqual((await record(db, "ai-1")).entry_id, entryIds.openai);

  const undone = await api("/api/accounts/checkpoints/statement-corrections/undo", { correctionIds: applied.payload.correctionIds });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));

  assert.deepEqual(await record(db, "ai-1"), recordBefore);
  assert.deepEqual(await linksOf(db), linkBefore);
});

test("an entry the intake made (marked not checked) removed as a second copy hands the marker to the survivor", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { api, db, fetch: fetchWorker } = workspace;
  const scenario = await setUpWrongCardScenario(api);
  // OpenAI exists only as a purchase another app sent, on Lady's Card.
  const deleted = await api("/api/entries/delete", { entryId: scenario.entryIds.openai });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.payload));
  const key = await makeKey(fetchWorker);
  const sent = await send(fetchWorker, key, [{ clientId: "ai-2", day: "2026-04-20", shop: "OpenAI", total: "29.49", currency: "SGD", paidWith: "UOB Lady's Card", note: "Subscription" }]);
  const [result] = sent.payload.results;
  assert.equal(result.outcome, "saved", JSON.stringify(sent.payload));
  const created = await record(db, "ai-2");
  assert.equal((await entryRow(db, created.entry_id)).external_reference, `receipt:${created.id}`);
  const committed = await api("/api/imports/commit", statementCommitBody(scenario.statement, await previewStatement(api, scenario.statement)));
  assert.equal(committed.status, 200, JSON.stringify(committed.payload));
  const corrections = (await compareLadysCard(api, scenario.statement, scenario.ladysCardId)).statementDiagnosis.findings.map((finding) => finding.fix).filter((fix) => fix?.entryId === created.entry_id);
  assert.deepEqual(corrections.map((fix) => fix.kind), ["remove_duplicate_entry"]);
  const survivorId = corrections[0].coveredByEntryId;
  assert.equal((await entryRow(db, survivorId)).external_reference ?? null, null);

  const applied = await api("/api/accounts/checkpoints/statement-corrections/apply", { accountId: scenario.ladysCardId, checkpointMonth: STATEMENT_MONTH, corrections });
  assert.equal(applied.status, 200, JSON.stringify(applied.payload));

  const moved = await record(db, "ai-2");
  assert.equal(moved.entry_id, survivorId);
  assert.equal(moved.outcome, "created");
  assert.equal((await entryRow(db, survivorId)).external_reference, `receipt:${created.id}`, "the marker follows");
  assert.deepEqual((await status(fetchWorker, key, ["ai-2"])).payload.purchases.map((row) => [row.state, row.confirmed]), [["saved", true]]);
  // Take back: the bank's row stays (Undo would delete a new entry; this one is the bank's).
  const undone = await undo(fetchWorker, key, { clientIds: ["ai-2"] });
  assert.equal(undone.status, 200, JSON.stringify(undone.payload));
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", survivorId))[0].n, 1, "a survivor is never deleted by Undo");
  assert.equal((await entryRow(db, survivorId)).bank_certification_status, "statement_certified");
});

test("the move is all or nothing with the clean-up: a failure at the record's move leaves the Apple Pay copy, the record and the link as they were", async (t) => {
  const ctx = await sentOnAppleTap(t);
  const { api, db, entryIds } = ctx;
  const { body } = await removeWrongCardCopies(ctx);
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /UPDATE assistant_intake_purchases\s+SET entry_id = /);

  const { status: code } = await api("/api/imports/commit", body, { database: faulty.db });

  assert.equal(faulty.state.fired, true, "the fault was reached");
  assert.notEqual(code, 200);
  assertSameDatabase(await dumpDatabase(db), before);
  assert.equal((await record(db, "cs-1")).entry_id, entryIds[0]);
});

test("a failure at the statement correction's record move leaves the correction unapplied", async (t) => {
  const ctx = await statementDuplicates(t);
  const { api, db, ladysCardId, corrections } = ctx;
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /UPDATE assistant_intake_purchases\s+SET entry_id = /);

  const { status: code } = await api("/api/accounts/checkpoints/statement-corrections/apply", { accountId: ladysCardId, checkpointMonth: STATEMENT_MONTH, corrections }, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.notEqual(code, 200);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("clean-ups work when the intake tables were never made, with no extra statement", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { api, db } = workspace;
  await createCards(api);
  const entryIds = await saveApplePayEntries(workspace);
  await db.batch([db.prepare("DROP TABLE IF EXISTS assistant_intake_purchases"), db.prepare("DROP TABLE IF EXISTS assistant_keys")]);
  const ctx = { api, db };
  const { body } = await removeWrongCardCopies(ctx);

  const commit = await api("/api/imports/commit", body);
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  assert.equal((await rows(db, `SELECT COUNT(*) AS n FROM transactions WHERE id IN (${entryIds.map(() => "?").join(", ")})`, ...entryIds))[0].n, 0);
  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));
  assert.equal((await rows(db, `SELECT COUNT(*) AS n FROM transactions WHERE id IN (${entryIds.map(() => "?").join(", ")})`, ...entryIds))[0].n, 3);
});

test("a clean-up with no sent purchase on the removed entries adds one read of the intake records and no write", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { api, db } = workspace;
  await createCards(api);
  await saveApplePayEntries(workspace);
  await post(workspace.fetch, await makeKey(workspace.fetch), "/api/intake/purchases/status", { clientIds: ["x"] });
  const { body } = await removeWrongCardCopies({ api, db });
  const counting = countingDatabase(db);

  const commit = await api("/api/imports/commit", body, { database: counting.db });

  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const touching = counting.calls.filter((call) => /assistant_intake_purchases/.test(call.sql));
  assert.equal(touching.length, 1, JSON.stringify(touching.map((call) => call.sql)));
  assert.match(touching[0].sql, /^SELECT/);
});

// ---- No survivor: the record reports "removed", never a stale entry ------------------------

async function sentOnManualEntry(t, extra = {}) {
  const workspace = await openSeededDatabase(t, template);
  const { api, fetch: fetchWorker } = workspace;
  const key = await makeKey(fetchWorker);
  const entryId = (await import("./support/d1-workspace.mjs")).createEntry(api, { description: "Blue Door Bakery", amountMinor: 640, date: dayBack(3), categoryName: "Food & Drinks", ...extra });
  const id = await entryId;
  const sent = await send(fetchWorker, key, [{ clientId: "bb-1", day: dayBack(3), shop: "Blue Door Bakery", total: "6.40", currency: "SGD", paidWith: "unknown", note: "Morning bun" }]);
  assert.equal(sent.payload.results[0].outcome, "updated", JSON.stringify(sent.payload));
  assert.equal(sent.payload.results[0].entryId, id);
  return { ...workspace, key, fetchWorker, entryId: id };
}

async function assertRemovedHere({ db, fetchWorker, key }) {
  assert.equal((await status(fetchWorker, key, ["bb-1"])).payload.purchases[0].state, "removed");
  const resent = await send(fetchWorker, key, [{ clientId: "bb-1", day: dayBack(3), shop: "Blue Door Bakery", total: "6.40", currency: "SGD", paidWith: "unknown", note: "Morning bun, warm" }]);
  assert.equal(resent.payload.results[0].outcome, "removed_in_monies_map", JSON.stringify(resent.payload.results));
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE description = 'Blue Door Bakery'"))[0].n, 0, "a resend never brings it back");
}

test("no survivor: an entry deleted from Entries leaves the record reporting removed, and a resend does not bring it back", async (t) => {
  const ctx = await sentOnManualEntry(t);
  const deleted = await ctx.api("/api/entries/delete", { entryId: ctx.entryId });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.payload));
  await assertRemovedHere(ctx);
  assert.equal((await record(ctx.db, "bb-1")).undone_at, null);
});

test("no survivor: rolling back the import that made the entry leaves the record reporting removed", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { api, db, fetch: fetchWorker } = workspace;
  const rowsIn = [{ date: dayBack(3), description: "BLUE DOOR BAKERY SINGAPORE SG", expense: "6.40", income: "", account: "Citi Rewards", category: "Other", type: "expense" }];
  const preview = await api("/api/imports/preview", { sourceLabel: "Citi activity", sourceType: "csv", rows: rowsIn, ownershipType: "direct", ownerName: "Tim" });
  assert.equal(preview.status, 200, JSON.stringify(preview.payload));
  const commit = await api("/api/imports/commit", { sourceLabel: "Citi activity", sourceType: "csv", parserKey: "citibank_credit_card_activity_csv", rows: preview.payload.preview.previewRows.filter((row) => row.commitStatus === "included") });
  assert.equal(commit.status, 200, JSON.stringify(commit.payload));
  const key = await makeKey(fetchWorker);
  const sent = await send(fetchWorker, key, [{ clientId: "bb-1", day: dayBack(3), shop: "Blue Door Bakery", total: "6.40", currency: "SGD", paidWith: "unknown", note: "Morning bun" }]);
  assert.equal(sent.payload.results[0].outcome, "updated", JSON.stringify(sent.payload));

  const rollback = await api("/api/imports/rollback", { importId: commit.payload.importId });
  assert.equal(rollback.status, 200, JSON.stringify(rollback.payload));

  await assertRemovedHere({ db, fetchWorker, key });
});

test("no survivor: deleting the month's plan (which clears its entries) leaves the record reporting removed", async (t) => {
  const ctx = await sentOnManualEntry(t);
  const month = dayBack(3).slice(0, 7);
  const deleted = await ctx.api(`/api/months/delete?month=${month}`, {});
  assert.equal(deleted.status, 200, JSON.stringify(deleted.payload));
  await assertRemovedHere(ctx);
});

test("no survivor: an export that no longer lists the entry removes it and the record reports removed; rolling that back brings the entry and its record state back", async (t) => {
  const workspace = await openSeededDatabase(t, template);
  const { api, db, fetch: fetchWorker } = workspace;
  const row = (date, description, expense) => ({ date, description, expense, income: "", account: "Citi Rewards", category: "Other", type: "expense" });
  const day = dayBack(5);
  const importExport = async (label, exportRows) => {
    const preview = await api("/api/imports/preview", { sourceLabel: label, sourceType: "csv", rows: exportRows, ownershipType: "direct", ownerName: "Tim" });
    assert.equal(preview.status, 200, JSON.stringify(preview.payload));
    const commit = await api("/api/imports/commit", { sourceLabel: label, sourceType: "csv", parserKey: "citibank_credit_card_activity_csv", rows: preview.payload.preview.previewRows.filter((item) => item.commitStatus === "included"), noLongerListedEntries: preview.payload.preview.noLongerListedEntries ?? [] });
    assert.equal(commit.status, 200, JSON.stringify(commit.payload));
    return commit.payload.importId;
  };
  await importExport("Citi activity A", [row(day, "COFFEE CORNER SINGAPORE SG", "4.20"), row(dayBack(4), "BLUE DOOR BAKERY SINGAPORE SG", "6.40"), row(dayBack(3), "BOOKSHOP SINGAPORE SG", "12.00")]);
  const key = await makeKey(fetchWorker);
  const sent = await send(fetchWorker, key, [{ clientId: "bb-1", day: dayBack(4), shop: "Blue Door Bakery", total: "6.40", currency: "SGD", paidWith: "unknown", note: "Morning bun" }]);
  assert.equal(sent.payload.results[0].outcome, "updated", JSON.stringify(sent.payload));
  const entryId = sent.payload.results[0].entryId;

  const second = await importExport("Citi activity B", [row(day, "COFFEE CORNER SINGAPORE SG", "4.20"), row(dayBack(3), "BOOKSHOP SINGAPORE SG", "12.00"), row(dayBack(2), "BAKERY TWO SINGAPORE SG", "3.50")]);

  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ?", entryId))[0].n, 0);
  assert.equal((await status(fetchWorker, key, ["bb-1"])).payload.purchases[0].state, "removed");
  assert.equal((await api("/api/imports/rollback", { importId: second })).status, 200);
  assert.equal((await status(fetchWorker, key, ["bb-1"])).payload.purchases[0].state, "updated", "the entry is back, so the record is current again");
});

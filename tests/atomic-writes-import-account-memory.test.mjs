// Remembered accounts (DOMAIN.md "Remembered Account", friction fix 1): the
// import commit stores which account each kind of bank file went to, in the
// commit's own batch, and GET /api/imports/account-memory reads it back for
// the household's active accounts only. Runs against a real local D1
// seeded with the demo household.
import assert from "node:assert/strict";
import test from "node:test";

import {
  assertSameDatabase,
  createSeededTemplate,
  dumpDatabase,
  failingStatement,
  openSeededDatabase,
  rows
} from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const IMPORT_CSV = [
  "date,description,amount,account,category,note",
  "2026-05-18,MEMORY IMPORT FIRST,-12.34,UOB One,Groceries,card ending: 0001",
  "2026-05-19,MEMORY IMPORT SECOND,-56.78,UOB One,Groceries,card ending: 0001"
].join("\n");
const KEY = "ocbc_360_activity_csv|last4:0001";

async function commitBody(api, accountMemory) {
  const { status, payload } = await api("/api/imports/preview", {
    sourceLabel: "Memory CSV",
    sourceType: "csv",
    csv: IMPORT_CSV,
    ownershipType: "direct",
    ownerName: "Tim"
  });
  assert.equal(status, 200, JSON.stringify(payload));
  return {
    sourceLabel: "Memory CSV",
    sourceType: "csv",
    parserKey: "ocbc_360_activity_csv",
    rows: payload.preview.previewRows,
    accountMemory
  };
}

async function accountIdNamed(db, name) {
  const [account] = await rows(db, "SELECT id FROM accounts WHERE account_name = ?", name);
  assert.ok(account, `no account named ${name}`);
  return account.id;
}

test("a commit remembers the account each kind of file went to, and the memory reads it back", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const uobOne = await accountIdNamed(db, "UOB One");

  const { status, payload } = await api("/api/imports/commit", await commitBody(api, [{ key: KEY, accountId: uobOne }]));

  assert.equal(status, 200, JSON.stringify(payload));
  assert.equal(payload.created, true);
  assert.deepEqual(await rows(db, "SELECT household_id, memory_key, account_id FROM import_account_memory"), [
    { household_id: "household-1", memory_key: KEY, account_id: uobOne }
  ]);
  // The memory is part of the import's audited commit, not a command of its own.
  assert.deepEqual(await rows(db, "SELECT action FROM audit_events WHERE entity_id = ?", payload.importId), [{ action: "import_committed" }]);

  const read = await api("/api/imports/account-memory");
  assert.equal(read.status, 200);
  assert.deepEqual(read.payload.remembered, [{ key: KEY, accountId: uobOne }]);
  assert.ok(Array.isArray(read.payload.cardLast4));
});

test("choosing again replaces what was remembered", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const uobOne = await accountIdNamed(db, "UOB One");
  const citi = await accountIdNamed(db, "Citi Rewards");
  await db.prepare("INSERT INTO import_account_memory (household_id, memory_key, account_id) VALUES ('household-1', ?, ?)").bind(KEY, citi).run();

  const { status } = await api("/api/imports/commit", await commitBody(api, [{ key: KEY, accountId: uobOne }]));

  assert.equal(status, 200);
  assert.deepEqual(await rows(db, "SELECT memory_key, account_id FROM import_account_memory"), [{ memory_key: KEY, account_id: uobOne }]);
});

test("a commit that fails on its memory write leaves no import and no memory", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const uobOne = await accountIdNamed(db, "UOB One");
  const body = await commitBody(api, [{ key: KEY, accountId: uobOne }]);
  const before = await dumpDatabase(db);
  const faulty = failingStatement(db, /INSERT INTO import_account_memory/);

  const { status, payload } = await api("/api/imports/commit", body, { database: faulty.db });

  assert.equal(faulty.state.fired, true);
  assert.equal(status, 400);
  assert.match(payload.error, /injected_failure_missing_table/);
  assertSameDatabase(await dumpDatabase(db), before);
});

test("a key that carries a full number, a file name or another household's account is never stored", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const uobOne = await accountIdNamed(db, "UOB One");

  const { status, payload } = await api("/api/imports/commit", await commitBody(api, [
    { key: "ocbc_360_activity_csv|last4:123456789012", accountId: uobOne },
    { key: "ocbc_360_activity_csv|file:TransactionHistory_20261214.csv", accountId: uobOne },
    { key: "ocbc_360_activity_csv|name:UOB One", accountId: uobOne },
    // A full card number as a section name, from a crafted or broken page.
    { key: "uob_credit_card_pdf|name:4111111111111111", accountId: uobOne },
    { key: "uob_credit_card_pdf|name:4111 1111 1111 1111", accountId: uobOne },
    { key: KEY, accountId: "account-of-another-household" }
  ]));

  // The import itself is saved; only the bad memory is dropped.
  assert.equal(status, 200, JSON.stringify(payload));
  assert.equal(payload.created, true);
  assert.deepEqual(await rows(db, "SELECT memory_key FROM import_account_memory"), []);
});

test("an archived account and another household's rows are never offered", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const uobOne = await accountIdNamed(db, "UOB One");
  const citi = await accountIdNamed(db, "Citi Rewards");
  await db.batch([
    db.prepare("INSERT INTO households (id, name) VALUES ('household-other', 'Another household')"),
    db.prepare("INSERT INTO import_account_memory (household_id, memory_key, account_id) VALUES ('household-1', 'citibank_credit_card_activity_csv|last4:6349', ?)").bind(citi),
    db.prepare("INSERT INTO import_account_memory (household_id, memory_key, account_id) VALUES ('household-1', ?, ?)").bind(KEY, uobOne),
    db.prepare("INSERT INTO import_account_memory (household_id, memory_key, account_id) VALUES ('household-other', 'uob_credit_card_pdf|last4:9999', ?)").bind(uobOne),
    db.prepare("UPDATE accounts SET is_active = 0 WHERE id = ?").bind(citi)
  ]);

  const { status, payload } = await api("/api/imports/account-memory");

  assert.equal(status, 200);
  assert.deepEqual(payload.remembered, [{ key: KEY, accountId: uobOne }]);
});

test("with no memory table yet the commit still saves and nothing is remembered", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const uobOne = await accountIdNamed(db, "UOB One");
  await db.prepare("DROP TABLE import_account_memory").run();

  const { status, payload } = await api("/api/imports/commit", await commitBody(api, [{ key: KEY, accountId: uobOne }]));
  assert.equal(status, 200, JSON.stringify(payload));
  assert.equal(payload.created, true);

  const read = await api("/api/imports/account-memory");
  assert.equal(read.status, 200);
  assert.deepEqual(read.payload.remembered, []);
});

// Remembered accounts (DOMAIN.md "Remembered Account", friction fix 1): the
// keys a bank file carries, which account each goes to and in what order,
// what the preview is given and what the commit asks to remember.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { buildImportAccountIdentities, isImportAccountMemoryKey, normalizeMemoryName } from "../src/domain/import-account-memory.ts";
import {
  applyRememberedAccounts,
  buildAccountMemoryWrites,
  countQueueAccounts,
  describeFileAccounts,
  resolveImportAccounts
} from "../src/client/import-account-memory-model.js";
import { parseOcbcActivityCsv } from "../src/lib/statement-import/ocbc-activity-csv.ts";

const ACCOUNTS = [
  { id: "acct-one", name: "UOB One Card", ownerLabel: "Tim", isActive: true },
  { id: "acct-ladys", name: "UOB Lady's Card", ownerLabel: "Tim", isActive: true },
  { id: "acct-ocbc-tim", name: "OCBC 360 Account", ownerLabel: "Tim", isActive: true },
  { id: "acct-ocbc-joyce", name: "OCBC 360 Account", ownerLabel: "Joyce", isActive: true },
  { id: "acct-hsbc", name: "HSBC Revolution", ownerLabel: "Tim", isActive: true },
  { id: "acct-old", name: "Old Card", ownerLabel: "Tim", isActive: false }
];
const STATEMENT = {
  parserKey: "uob_credit_card_pdf",
  rows: [],
  checkpoints: [
    { accountName: "UOB One Card", checkpointMonth: "2026-12" },
    { accountName: "UOB LADY'S CARD 5500-0000-0000-4417", checkpointMonth: "2026-12" }
  ]
};
const OCBC_360 = new URL("./fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv", import.meta.url);

test("a statement carries one key per card section; a number in a name keeps only its last four digits", () => {
  assert.deepEqual(buildImportAccountIdentities(STATEMENT), [
    { key: "uob_credit_card_pdf|name:uob one card", label: "UOB One Card", isGuess: false },
    { key: "uob_credit_card_pdf|name:uob lady s card 4417", label: "UOB LADY'S CARD 5500-0000-0000-4417", isGuess: false }
  ]);
  assert.deepEqual(buildImportAccountIdentities({
    parserKey: "hsbc_credit_card_pdf",
    rows: [],
    checkpoints: [{ accountName: "HSBC VISA REVOLUTION", accountLast4: "4417" }]
  }), [{ key: "hsbc_credit_card_pdf|last4:4417", label: "HSBC VISA REVOLUTION", last4: "4417", isGuess: false }]);
  assert.equal(normalizeMemoryName("Card 1234567890123456"), "card 3456");
});

test("negative: a card number in a section name keeps only its last four digits, whatever separates its digits", () => {
  for (const [separator, label] of [
    ["slash", "Visa 4111/1111/1111/1111"],
    ["dot", "Visa 4111.1111.1111.1111"],
    ["space", "Visa 4111 1111 1111 1111"],
    ["hyphen", "Visa 4111-1111-1111-1111"],
    ["none", "Visa 4111111111111111"]
  ]) {
    assert.equal(normalizeMemoryName(label), "visa 1111", separator);
    const [identity] = buildImportAccountIdentities({ parserKey: "uob_credit_card_pdf", rows: [], checkpoints: [{ accountName: label }] });
    assert.equal(identity.key, "uob_credit_card_pdf|name:visa 1111", separator);
  }
  // Four digits or fewer, and digits split by words, stay as they are.
  assert.equal(normalizeMemoryName("OCBC 360 Account"), "ocbc 360 account");
});

test("negative: a key with five or more digits in a row is never a key, whatever separates them", () => {
  for (const key of [
    "x|name:4111111111111111",
    "x|name:4111 1111 1111 1111",
    "x|name:visa 41111",
    "x|name:card 12 345",
    "x4111111111111111|name:visa",
    "ocbc_12_345_csv|last4:0001"
  ]) {
    assert.equal(isImportAccountMemoryKey(key), false, key);
  }
  for (const key of ["ocbc_360_activity_csv|last4:0001", "uob_credit_card_pdf|name:visa 1111", "uob_credit_card_pdf|name:uob one 360 card"]) {
    assert.equal(isImportAccountMemoryKey(key), true, key);
  }
});

test("an activity export is remembered by the number it names: a card ending in its rows, or the account in its heading", async () => {
  const parsed = parseOcbcActivityCsv(await readFile(OCBC_360, "utf8"), "TransactionHistory_20260628140517-ocbc-360-sanitized.csv");
  assert.equal(parsed.accountLast4, "0000");
  assert.deepEqual(buildImportAccountIdentities(parsed), [
    { key: "ocbc_360_activity_csv|last4:0000", label: "OCBC 360", last4: "0000", isGuess: false }
  ]);
  assert.deepEqual(buildImportAccountIdentities({
    parserKey: "citibank_credit_card_activity_csv",
    accountSource: "selected_account",
    checkpoints: [],
    rows: [
      { account: "Citi Rewards", note: "card ending: 6349" },
      { account: "Citi Rewards", note: "card ending: 6349" }
    ]
  }), [{ key: "citibank_credit_card_activity_csv|last4:6349", label: "Citi Rewards", last4: "6349", isGuess: true }]);
});

test("negative: a plain CSV, an export without a number and a full number are never keys", () => {
  assert.deepEqual(buildImportAccountIdentities({ parserKey: "generic_csv", checkpoints: [], rows: [{ account: "UOB One", note: "card ending: 1111" }] }), []);
  assert.deepEqual(buildImportAccountIdentities({ parserKey: "ocbc_360_activity_csv", checkpoints: [], rows: [{ account: "OCBC 360" }] }), []);
  // Two cards in one export with no single number: nothing to key on.
  assert.deepEqual(buildImportAccountIdentities({
    parserKey: "citibank_credit_card_activity_csv",
    checkpoints: [],
    rows: [{ account: "Citi", note: "card ending: 1111" }, { account: "Citi", note: "card ending: 2222" }]
  }), []);
  assert.equal(isImportAccountMemoryKey("ocbc_360_activity_csv|last4:000000000001"), false);
  assert.equal(isImportAccountMemoryKey("ocbc_360_activity_csv|file:TransactionHistory.csv"), false);
  assert.equal(isImportAccountMemoryKey("ocbc_360_activity_csv|last4:0001"), true);
});

test("a name match comes first, then the account it went to last time, then a statement's card number", () => {
  const memory = {
    remembered: [
      { key: "uob_credit_card_pdf|name:uob one card", accountId: "acct-ladys" },
      { key: "uob_credit_card_pdf|name:uob lady s card 4417", accountId: "acct-ladys" },
      { key: "hsbc_credit_card_pdf|last4:4417", accountId: "acct-hsbc" }
    ],
    cardLast4: [{ last4: "4417", accountId: "acct-one" }, { last4: "9999", accountId: "acct-hsbc" }]
  };
  assert.deepEqual(resolveImportAccounts({ parsed: STATEMENT, accounts: ACCOUNTS, memory }).map(({ status, source, accountId }) => ({ status, source, accountId })), [
    // Exact name of one account: the memory does not move it.
    { status: "matched", source: "name", accountId: "acct-one" },
    { status: "remembered", source: "memory", accountId: "acct-ladys" }
  ]);
  const hsbc = (last4) => ({ parserKey: "hsbc_credit_card_pdf", rows: [], checkpoints: [{ accountName: "HSBC VISA", accountLast4: last4 }] });
  // Memory before the card number: the person changed it last time.
  assert.equal(resolveImportAccounts({ parsed: hsbc("4417"), accounts: ACCOUNTS, memory }).at(0).accountId, "acct-hsbc");
  assert.deepEqual(resolveImportAccounts({ parsed: hsbc("9999"), accounts: ACCOUNTS, memory }).map(({ status, source }) => ({ status, source })), [
    { status: "remembered", source: "card_last4" }
  ]);
});

test("negative: an archived account is never offered, and two accounts of one name do not match by name", () => {
  const parsed = { parserKey: "ocbc_360_activity_csv", checkpoints: [], accountLast4: "0000", rows: [{ account: "OCBC 360 Account" }] };
  const archived = resolveImportAccounts({ parsed, accounts: ACCOUNTS, memory: { remembered: [{ key: "ocbc_360_activity_csv|last4:0000", accountId: "acct-old" }] } });
  assert.deepEqual(archived.map(({ status }) => status), ["needs_choice"]);
  assert.deepEqual(describeFileAccounts(archived), { state: "needs_choice", last4: "0000", accountIds: [] });
  // A guessed label never counts as the file naming its account.
  const guessed = resolveImportAccounts({ parsed: { ...parsed, accountSource: "selected_account", rows: [{ account: "UOB One Card" }] }, accounts: ACCOUNTS });
  assert.deepEqual(guessed.map(({ status }) => status), ["needs_choice"]);
});

test("the preview gets the remembered accounts; a statement's card-number match is left to the server", () => {
  const memory = { remembered: [{ key: "uob_credit_card_pdf|name:uob lady s card 4417", accountId: "acct-ladys" }] };
  const resolutions = resolveImportAccounts({ parsed: STATEMENT, accounts: ACCOUNTS, memory });
  const withRows = { ...STATEMENT, rows: [{ date: "2026-12-01", account: "UOB LADY'S CARD 5500-0000-0000-4417" }, { date: "2026-12-02", account: "UOB One Card" }] };
  // The remembered section's rows go with it; the other section's stay.
  assert.deepEqual(applyRememberedAccounts(withRows, resolutions, ACCOUNTS).rows, [
    { date: "2026-12-01", account: "UOB Lady's Card", statementAccountName: "UOB LADY'S CARD 5500-0000-0000-4417", accountId: "acct-ladys" },
    { date: "2026-12-02", account: "UOB One Card" }
  ]);
  const applied = applyRememberedAccounts(STATEMENT, resolutions, ACCOUNTS);
  assert.deepEqual(applied.checkpoints, [
    { accountName: "UOB One Card", checkpointMonth: "2026-12" },
    { accountName: "UOB Lady's Card", detectedAccountName: "UOB LADY'S CARD 5500-0000-0000-4417", accountId: "acct-ladys", checkpointMonth: "2026-12" }
  ]);

  const activity = { parserKey: "ocbc_360_activity_csv", checkpoints: [], accountLast4: "0000", rows: [{ date: "2026-12-01", account: "OCBC 360" }] };
  const activityResolutions = resolveImportAccounts({ parsed: activity, accounts: ACCOUNTS, memory: { remembered: [{ key: "ocbc_360_activity_csv|last4:0000", accountId: "acct-ocbc-joyce" }] } });
  assert.deepEqual(applyRememberedAccounts(activity, activityResolutions, ACCOUNTS), {
    ...activity,
    accountSource: "remembered",
    rows: [{ date: "2026-12-01", account: "OCBC 360 Account", statementAccountName: "OCBC 360", accountId: "acct-ocbc-joyce" }]
  });
  // Nothing remembered: the file is passed on as it was.
  const plain = resolveImportAccounts({ parsed: activity, accounts: ACCOUNTS, memory: null });
  assert.equal(applyRememberedAccounts(activity, plain, ACCOUNTS), activity);
});

test("the commit remembers the account each label went to, a changed choice included", () => {
  const resolutions = [
    { key: "uob_credit_card_pdf|name:uob one card", label: "UOB One Card" },
    { key: "uob_credit_card_pdf|name:uob lady s card 4417", label: "UOB LADY'S CARD 5500-0000-0000-4417" },
    { key: "ocbc_360_activity_csv|last4:0000", label: "OCBC 360" }
  ];
  assert.deepEqual(buildAccountMemoryWrites({
    resolutions,
    accounts: ACCOUNTS,
    statementCheckpoints: [
      { accountName: "UOB One Card" },
      { detectedAccountName: "UOB LADY'S CARD 5500-0000-0000-4417", accountName: "UOB One Card", accountId: "acct-one" }
    ],
    previewRows: [
      { statementAccountName: "OCBC 360", accountId: "acct-ocbc-tim", commitStatus: "included" },
      { statementAccountName: "OCBC 360", accountId: "acct-ocbc-tim", commitStatus: "included" },
      { statementAccountName: "OCBC 360", accountId: "acct-ocbc-joyce", commitStatus: "skipped" }
    ]
  }), [
    { key: "uob_credit_card_pdf|name:uob one card", accountId: "acct-one" },
    { key: "uob_credit_card_pdf|name:uob lady s card 4417", accountId: "acct-one" },
    { key: "ocbc_360_activity_csv|last4:0000", accountId: "acct-ocbc-tim" }
  ]);
  // Rows split over two accounts: nothing to remember for that label.
  assert.deepEqual(buildAccountMemoryWrites({
    resolutions: resolutions.slice(2),
    previewRows: [{ statementAccountName: "OCBC 360", accountId: "acct-ocbc-tim" }, { statementAccountName: "OCBC 360", accountId: "acct-ocbc-joyce" }]
  }), []);
});

test("the queue counts files that go where they went last time and files that need an account once", () => {
  assert.deepEqual(countQueueAccounts([
    { accountResolutions: [{ status: "remembered", accountId: "a" }, { status: "matched", accountId: "b" }] },
    { accountResolutions: [{ status: "remembered", accountId: "c" }] },
    { accountResolutions: [{ status: "remembered", accountId: "c" }, { status: "needs_choice" }] },
    { accountResolutions: [{ status: "matched", accountId: "d" }] },
    { accountResolutions: [] },
    {}
  ]), { rememberedCount: 2, needsChoiceCount: 1 });
});

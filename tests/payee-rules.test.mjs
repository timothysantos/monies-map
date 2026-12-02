// The pure rules behind "Say what this is" and "Who you pay" (DOMAIN.md
// "Payee Rule"): the name a person reads, whether later payments can be
// matched safely, what each answer files, and the account-and-words match.
import assert from "node:assert/strict";
import test from "node:test";

import {
  isPayeeAnswer,
  matchPayeeRule,
  payeeDisplayName,
  payeeMatchKey,
  payeeNameQuality,
  payeeOutcome
} from "../src/domain/payee-rules.ts";

test("the name keeps every name word and drops the bank's rail words", () => {
  assert.equal(payeeDisplayName("FAST PAYMENT via PayNow-UEN to KOPI CORNER PTE LTD"), "Kopi Corner");
  assert.equal(payeeDisplayName("FAST PAYMENT via PayNow-Mobile to LIM MEI LING"), "Lim Mei Ling");
  assert.equal(payeeDisplayName("BILL PAYMENT HB PLATINUM CARD"), "HB Platinum card");
  assert.equal(payeeDisplayName("FAST PAYMENT via PayNow-Mobile to TAN ** LI**"), "Tan Li");
  assert.equal(payeeDisplayName("FAST PAYMENT via PayNow-Mobile to JOHN"), "John");
});

test("a masked or too-short name is never remembered; a lone first name only with a warning", () => {
  assert.equal(payeeNameQuality("FAST PAYMENT via PayNow-UEN to KOPI CORNER PTE LTD"), "ok");
  assert.equal(payeeNameQuality("FAST PAYMENT via PayNow-Mobile to LIM MEI LING"), "ok");
  assert.equal(payeeNameQuality("BILL PAYMENT HB PLATINUM CARD"), "ok");
  assert.equal(payeeNameQuality("FAST PAYMENT via PayNow-Mobile to TAN ** LI**"), "masked");
  assert.equal(payeeNameQuality("FAST PAYMENT via PayNow-Mobile to AB"), "masked");
  assert.equal(payeeNameQuality("FAST PAYMENT via PayNow-Mobile to JOHN"), "first_name_only");
  // One word, but the bank says it is a company.
  assert.equal(payeeNameQuality("FAST PAYMENT via PayNow-UEN to STARBUCKS"), "ok");
});

test("each answer files its own type and category", () => {
  assert.deepEqual(payeeOutcome("spending", "Eating out"), { entryType: "expense", categoryName: "Eating out" });
  assert.deepEqual(payeeOutcome("investing", "Eating out"), { entryType: "expense", categoryName: "Investments" });
  assert.deepEqual(payeeOutcome("own_account", "Eating out"), { entryType: "transfer", categoryName: "Transfer" });
  assert.equal(isPayeeAnswer("spending"), true);
  assert.equal(isPayeeAnswer("income"), false);
  assert.equal(isPayeeAnswer(undefined), false);
});

test("a rule matches only the same account and the same bank words", () => {
  const description = "FAST PAYMENT via PayNow-UEN to KOPI CORNER PTE LTD";
  const rules = [{ id: "r1", accountId: "acct-a", matchKey: payeeMatchKey(description) }];
  assert.equal(matchPayeeRule(rules, "acct-a", description)?.id, "r1");
  // A reference number that changes every month does not change the key.
  assert.equal(matchPayeeRule(rules, "acct-a", `${description} 20261103123456`)?.id, "r1");
  assert.equal(matchPayeeRule(rules, "acct-b", description), null, "another account is another payee");
  assert.equal(matchPayeeRule(rules, "acct-a", "FAST PAYMENT via PayNow-UEN to KOPI KING PTE LTD"), null);
  assert.equal(matchPayeeRule(rules, null, description), null);
  assert.equal(matchPayeeRule([], "acct-a", description), null);
});

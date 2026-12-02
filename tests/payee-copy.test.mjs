// The words of "Say what this is" and "Who you pay" (owner-approved
// 2026-12-02, PROPOSAL 1): exactly the approved strings, in plain words, with
// no app jargon, no retired name and never the bank word "payee".
import assert from "node:assert/strict";
import test from "node:test";

import { payeeCopy } from "../src/client/copy/payee-copy.js";
import { isFiledAsBefore, countFiledAsBefore } from "../src/client/import-filed-as-before.js";
import { findAppJargon } from "../src/domain/money-signals/tone.ts";
import { findRetiredNames } from "../src/domain/retired-names.ts";

const { sheet, settings, imports } = payeeCopy;

test("the sheet says the approved words", () => {
  assert.equal(sheet.title(4), "What are these payments?");
  assert.equal(sheet.title(1), "What is this payment?");
  assert.equal(sheet.lead(4, "Everyday account", "3 Nov"), "4 payments from Everyday account, the latest on 3 Nov");
  assert.equal(sheet.lead(1, "Everyday account", "6 Nov"), "A payment from Everyday account on 6 Nov");
  assert.equal(sheet.bankWords, "The bank's words: ");
  assert.deepEqual([sheet.spending, sheet.spendingHint], ["Spending", "Counts as spent, in the category you choose."]);
  assert.deepEqual([sheet.investing, sheet.investingHint], ["Investing", "Counts as invested, not spent."]);
  assert.deepEqual([sheet.ownAccount, sheet.ownAccountHint], ["Another card or account of yours", "Stays a move of your own money and is not counted as spent. You won't be asked about it again."]);
  assert.equal(sheet.remember("Kopi Corner"), "File later payments to Kopi Corner the same way");
  assert.equal(sheet.rememberHint("Everyday account"), "Only payments from Everyday account with these bank words. Change or forget it in Settings, Category matching.");
  assert.equal(sheet.maskedHint(2), "The bank hides part of this name, so later payments can't be matched safely. Only these 2 payments change.");
  assert.equal(sheet.firstNameHint("John", "Joint account"), "The bank only says \"John\", which could be more than one person. Turn this on only if every John you pay from Joint account is the same person.");
  assert.equal(sheet.note(4), "This changes the 4 payments above. The bank's dates, amounts and words stay as they are.");
  assert.deepEqual([sheet.save, sheet.cancel], ["Save", "Cancel"]);
});

test("Who you pay and the import review say the approved words", () => {
  assert.equal(settings.title, "Who you pay");
  assert.equal(settings.hint, "Payments you told us about. Later payments from the same account with the same bank words are filed this way when you import.");
  assert.equal(settings.line({ answer: "spending", categoryName: "Eating out", accountName: "Everyday account" }), "Spending · Eating out · from Everyday account");
  assert.equal(settings.line({ answer: "investing", categoryName: null, accountName: "Everyday account" }), "Investing · from Everyday account");
  assert.equal(settings.line({ answer: "own_account", categoryName: null, accountName: "Everyday account" }), "Another card or account of yours · from Everyday account");
  assert.equal(settings.forget, "Forget this");
  assert.equal(settings.forgetPrompt("Kopi Corner"), "Monies Map will ask about Kopi Corner again. Your entries are not changed.");
  assert.equal(imports.filed(4), "4 rows filed as you said before");
  assert.equal(imports.rowLine, "as before");
  assert.equal(imports.chip, "As you said before");
  assert.equal(
    imports.detail({ name: "Kopi Corner", answer: "spending", categoryName: "Eating out" }),
    "You said payments to Kopi Corner are spending on Eating out. Changing this row changes only this row; change it for later payments in Settings, Category matching."
  );
  assert.match(imports.detail({ name: "HB Platinum card", answer: "own_account", categoryName: "Transfer" }), /are a move to another card or account of yours\./);
  assert.match(imports.detail({ name: "Growth Invest", answer: "investing", categoryName: "Investments" }), /are investing\./);
});

function strings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (typeof value === "function") {
    try {
      strings(value(3, "Everyday account", "3 Nov"), out);
    } catch {
      strings(value({ answer: "spending", categoryName: "Eating out", accountName: "Everyday account", name: "Kopi Corner" }), out);
    }
  } else if (value && typeof value === "object") Object.values(value).forEach((item) => strings(item, out));
  return out;
}

test("no string uses app jargon, a retired name or the word payee", () => {
  const all = strings(payeeCopy);
  assert.ok(all.length > 20, `walked ${all.length} strings`);
  const offences = all.flatMap((text) => [...findAppJargon(text), ...findRetiredNames(text), ...(/payee/i.test(text) ? ["payee"] : [])].map((problem) => `"${text}" (${problem})`));
  assert.deepEqual(offences, []);
});

test("a row keeps its 'as before' cue only while it is still filed that way, and skipped rows are not counted", () => {
  const filed = { filedAsBefore: { entryType: "expense", categoryName: "Eating out" }, entryType: "expense", categoryName: "Eating out" };
  assert.equal(isFiledAsBefore(filed), true);
  assert.equal(isFiledAsBefore({ ...filed, categoryName: "Groceries" }), false, "the person changed it");
  assert.equal(isFiledAsBefore({ ...filed, entryType: "transfer" }), false);
  assert.equal(isFiledAsBefore({ entryType: "expense", categoryName: "Eating out" }), false);
  assert.equal(countFiledAsBefore([filed, { ...filed, commitStatus: "skipped" }, { ...filed, categoryName: "Groceries" }, filed]), 2);
});

// An entry's bank state names it in plain words on Entries, Imports and Ask
// alike (2026-12-18: "provisional" is not a word people use).
import assert from "node:assert/strict";
import test from "node:test";

import { bankStateCopy } from "../src/client/copy/bank-state-copy.js";
import { entriesMessages } from "../src/client/copy/en-SG-entries.js";
import { askCopy } from "../src/client/copy/ask-copy.js";
import { bankStateChipLabel } from "../src/client/entry-source.js";

test("an entry the bank has not checked reads the same on Entries and in Ask", () => {
  assert.equal(bankStateCopy.manual, "Not checked by the bank yet");
  assert.equal(bankStateCopy.imported, "Imported · not checked yet");
  // Ask's saved card and the Entries chip use the same words for a tool's entry.
  assert.equal(bankStateChipLabel({ addedBy: "ask", bankCertificationStatus: "manual_provisional" }, bankStateCopy.manual), askCopy.card.bankState.notChecked("ask"));
  assert.equal(bankStateChipLabel({ addedBy: "apple_pay_shortcut", bankCertificationStatus: "manual_provisional" }, bankStateCopy.manual), askCopy.card.bankState.notChecked("apple_pay_shortcut"));
  assert.equal(bankStateCopy.manual, askCopy.card.bankState.notChecked(undefined));
});

test("no bank state label says provisional", () => {
  const labels = [bankStateCopy.manual, bankStateCopy.imported, entriesMessages.source.applePayProvisional, entriesMessages.source.askProvisional, entriesMessages.source.fromAppProvisional("Receipt box")];
  for (const label of labels) assert.doesNotMatch(label, /provisional/i, label);
  // A checked entry keeps its own label, whatever tool saved it.
  assert.equal(bankStateChipLabel({ addedBy: "ask", bankCertificationStatus: "statement_certified" }, "Statement certified"), "Statement certified");
});

// The example questions on Ask's empty conversation (src/client/copy/ask-copy.js
// `examples`): fixed words, three of them, each one the rule readers answer
// with AI off (ask-answer-intent.ts, the reader the turn route's rules use
// too), never read as a new entry, and in plain words.
import assert from "node:assert/strict";
import test from "node:test";

import { askCopy } from "../src/client/copy/ask-copy.js";
import { readAnswerIntent } from "../src/domain/ask-answer-intent.ts";
import { readCommandIntent } from "../src/domain/ask-rules-intent.ts";
import { findAppJargon } from "../src/domain/money-signals/tone.ts";
import { findRetiredNames } from "../src/domain/retired-names.ts";

const people = [{ id: "person-tim", name: "Tim" }, { id: "person-joyce", name: "Joyce" }];
const context = { today: "2026-12-18", month: "2026-12", people, vocabulary: ["Groceries", "Food & Drinks", "UOB One"] };

test("three fixed examples, each answered by the rules with AI off", () => {
  assert.equal(askCopy.examples.items.length, 3);
  assert.deepEqual(
    askCopy.examples.items.map((text) => readAnswerIntent(text, context)?.kind),
    ["spending", "plan", "owed"]
  );
  for (const text of askCopy.examples.items) {
    assert.equal(readCommandIntent(text), null, `${text} is not a command or a page`);
    assert.deepEqual(findAppJargon(text), [], text);
    assert.deepEqual(findRetiredNames(text), [], text);
  }
});

test("a sentence that is not a question is not an example the rules would answer", () => {
  // The guard the examples rely on: the reader refuses what it cannot answer.
  assert.equal(readAnswerIntent("koufu lunch 12.50 on citi", context), null);
});

test("Add entry and Add shared cost say what they do", () => {
  assert.equal(askCopy.chips.addEntry, "Add entry");
  assert.equal(askCopy.chips.addExpense, "Add shared cost");
  assert.notEqual(askCopy.chips.addEntry, askCopy.chips.addExpense);
});

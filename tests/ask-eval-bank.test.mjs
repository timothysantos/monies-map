// The Ask eval bank's shape, checked without a model (tests/fixtures/ask-eval-
// utterances.json, tests/support/ask-eval-bank.mjs). Each entry is a
// realistic message with the answer a good model records for it; the real
// Worker route runs it on a seeded household with that recorded answer in
// place of the model, and the result must be the action and reply the entry
// expects. This proves the server's side of "the model states intent, the
// server completes": names, days, months, amounts and shares are read from
// what the person said, a refused answer is repaired once, and what cannot
// be repaired comes back as a question with chips. The Worker replay itself
// (about 7 minutes: a seeded household and 248 real turns on local D1) is
// tests/slow/ask-eval-bank-replay.test.mjs, run by `npm run test:ask-bank`.
// The same bank runs
// against the real model with `npm run eval:ask` (docs/flows/ask-flow.md,
// "Eval bank"); that run is manual and not in CI.
import assert from "node:assert/strict";
import test from "node:test";

import { ASK_TURN_ACTIONS, ASK_TURN_SCHEMA, parseAskTurnAction } from "../src/domain/ask-turn.ts";
import { loadBank } from "./support/ask-eval-bank.mjs";

const bank = loadBank();

// Whether a recorded answer is shaped as the schema the model is given asks
// (a model off-schema is exercised on purpose by `legacySchema` entries).
function conforms(value, schema) {
  if (schema.anyOf) return schema.anyOf.some((option) => conforms(value, option));
  const types = [].concat(schema.type ?? []);
  if (value === null) return types.includes("null");
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (Array.isArray(value)) return types.includes("array") && value.every((item) => conforms(item, schema.items ?? {}));
  if (typeof value === "object") {
    if (!types.includes("object")) return false;
    const properties = schema.properties ?? {};
    return Object.keys(value).every((key) => key in properties && conforms(value[key], properties[key]))
      && (schema.required ?? []).every((key) => key in value);
  }
  if (typeof value === "string") return types.includes("string");
  if (typeof value === "number") return types.includes("number");
  if (typeof value === "boolean") return types.includes("boolean");
  return false;
}

test("the bank is big, varied and covers every Ask action and the owner's own messages", () => {
  assert.ok(bank.length >= 100, `${bank.length} entries`);
  assert.equal(new Set(bank.map((entry) => entry.id)).size, bank.length, "ids are unique");
  assert.equal(new Set(bank.map((entry) => entry.text)).size > bank.length * 0.8, true, "messages are varied");
  const covered = new Set(bank.flatMap((entry) => [entry.model.action, ...(entry.then ?? []).map((answer) => answer.action), ...(entry.repair ? [entry.repair.action] : [])]));
  for (const action of ASK_TURN_ACTIONS) assert.ok(covered.has(action), `no entry records ${action}`);
  const texts = bank.map((entry) => entry.text.toLowerCase());
  for (const owner of [
    "add to splits, all joyce",
    "i meant all splits share is joyce, i'm the owner",
    "add to splits, joyce's share 1.6",
    "make all grab rides transport",
    "this is a transfer to uob one",
    "how did september go?",
    "settle up with joyce",
    "move $50 from shopping to groceries"
  ]) {
    assert.ok(texts.includes(owner), `missing the owner's message: ${owner}`);
  }
  // Typos, shorthand, partial information and unit ambiguities are in there on purpose.
  for (const kind of [/lunh|chnage|spnd|okeri/, /\bsept\b|\byest|k on citi/, /\b1\.6\b/, /\bfifty\b|4,50|\$1\.6/]) {
    assert.ok(texts.some((text) => kind.test(text)), `no entry for ${kind}`);
  }
});

test("every recorded answer is an action the model could give: it parses, and fits the schema it is given", () => {
  for (const entry of bank) {
    for (const [label, answer] of [["model", entry.model], ...(entry.then ?? []).map((later, index) => [`then ${index + 1}`, later]), ["repair", entry.repair]]) {
      if (!answer) continue;
      const parsed = parseAskTurnAction(answer);
      assert.ok(parsed, `${entry.id}: ${label} does not parse`);
      assert.equal(parsed.action, answer.action);
      if (!entry.legacySchema) assert.ok(conforms(answer, ASK_TURN_SCHEMA), `${entry.id}: ${label} does not fit ASK_TURN_SCHEMA: ${JSON.stringify(answer)}`);
    }
    assert.ok(entry.expect.actions.length && entry.expect.kinds.length, `${entry.id}: expects an action and a reply`);
  }
  // The model-facing schema carries nothing computed: a share is a person and what was said.
  const share = ASK_TURN_SCHEMA.properties.split.anyOf[0].properties.shares.items;
  assert.deepEqual(Object.keys(share.properties).sort(), ["all", "person", "value"]);
});

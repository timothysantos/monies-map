// The Ask eval bank replayed through the real Worker route, without a model
// (tests/fixtures/ask-eval-utterances.json, tests/support/ask-eval-bank.mjs).
// Each entry's recorded model answer stands in for the model on a seeded
// household, and the result must be the action and reply the entry expects.
// It takes several minutes (each turn is many local D1 round trips), so it
// is not in `npm run test:unit`: run it with `npm run test:ask-bank` for any
// change under src/domain/ask-* or src/server/ask-* and before merging Ask
// work; CI runs it on every pull request. The bank's shape and schema checks
// stay in the unit suite (tests/ask-eval-bank.test.mjs).
import assert from "node:assert/strict";
import test from "node:test";

import worker from "../../src/index.ts";
import { todayInAppTimeZone } from "../../src/lib/app-calendar.ts";
import { bankDates, checkExpectation, fill, loadBank, seedBankHousehold } from "../support/ask-eval-bank.mjs";
import { createSeededTemplate, openSeededDatabase } from "../support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const TODAY = todayInAppTimeZone();
const bank = loadBank();

// A stand-in for the model that answers each call from the entry's recording.
function recorded(...answers) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push(input.messages.at(-1).content);
      const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
      return { choices: [{ message: { role: "assistant", content: JSON.stringify(answer) } }] };
    }
  };
}

test("the bank replayed through the Worker: each recorded answer ends as the entry expects", async (t) => {
  const { db, api } = await openSeededDatabase(t, template);
  const seed = await seedBankHousehold({ db, api, today: TODAY });
  const dates = bankDates(TODAY);
  const failures = [];
  const firstPrompts = [];
  let repairsAttempted = 0;
  let repairsFixed = 0;

  for (const entry of bank) {
    const month = entry.setup?.month ?? dates.month;
    // `then` answers the model's later calls after a look_up (hands-off
    // lookups, docs/flows/ask-flow.md); {{entryId}} is the saved entry the
    // lookups will find.
    const answers = [entry.model, ...fill(entry.then ?? [], dates, { entryId: seed.entryId }), ...(entry.repair ? [entry.repair] : [])];
    const ai = recorded(...answers);
    await db.prepare("DELETE FROM ai_assist_daily_usage").run();
    const response = await worker.fetch(new Request("http://127.0.0.1/api/ask/turn", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: entry.text,
        history: entry.setup?.history ?? [],
        viewId: "person-tim",
        scope: "direct_plus_shared",
        month,
        page: "ask",
        focus: seed.focus(entry.setup?.focus ?? "none", month)
      })
    }), { DB: db, ...template.config.vars, AI: ai, AI_ASSIST_ENABLED: "true" });
    const payload = await response.json();
    firstPrompts.push(ai.calls[0] ?? "");

    const wanted = { ...entry, expect: { ...entry.expect, fields: { ...(entry.expect.fields ?? {}), ...(entry.unit?.fields ?? {}) } } };
    const problems = checkExpectation(wanted, payload, dates, { entryId: seed.entryId });
    if (entry.unit?.calls !== undefined && ai.calls.length !== entry.unit.calls) problems.push(`${ai.calls.length} model calls, wanted ${entry.unit.calls}`);
    if (entry.unit?.repaired !== undefined && payload.repaired !== entry.unit.repaired) problems.push(`repaired ${payload.repaired}, wanted ${entry.unit.repaired}`);
    if (entry.unit?.repaired === undefined && payload.repaired !== undefined) problems.push(`unexpectedly repaired: ${payload.repaired}`);
    if (payload.repaired !== undefined) {
      repairsAttempted += 1;
      repairsFixed += payload.repaired ? 1 : 0;
    }
    // The reply says which provider produced it (here the Workers AI binding), and only its name.
    if (payload.mode === "ai" && payload.provider !== "workers-ai") problems.push(`provider ${payload.provider}, wanted workers-ai`);
    // The page never sees why a question is asked.
    if (payload.reply?.kind === "clarify" && "error" in payload.reply) problems.push("the reply leaks the validator error");
    if (problems.length) failures.push(`${entry.id}  "${entry.text}"\n    - ${problems.join("\n    - ")}`);
  }

  assert.deepEqual(failures, [], `${failures.length} of ${bank.length} entries differ:\n${failures.join("\n")}`);
  // Measure: a prompt stays about 2k tokens (4 characters a token), and no phone, card or amount from the household's records goes in it.
  const average = firstPrompts.reduce((sum, prompt) => sum + prompt.length, 0) / firstPrompts.length;
  assert.ok(average < 8_000, `average prompt ${Math.round(average)} characters`);
  for (const prompt of firstPrompts) assert.doesNotMatch(prompt, /91234567|42\.50|4250|4,250/);
  assert.ok(repairsAttempted >= 4 && repairsFixed >= 2, `repairs attempted ${repairsAttempted}, fixed ${repairsFixed}`);
});

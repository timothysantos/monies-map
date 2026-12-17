// Settings lists the saved error diagnostics, but a row's full saved response
// body (up to 20 KB each) shows only once that row is opened. The Settings
// page used to send all 50 bodies on every load (~1.1 MB on the scale
// household); now it sends whether a row has a body, and the row reads its
// body when opened, from GET /api/error-diagnostics/body.
import assert from "node:assert/strict";
import test from "node:test";

import { createSeededTemplate, openSeededDatabase } from "./support/d1-workspace.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

const LONG_BODY = `<!DOCTYPE html>\n<html><body>${"Worker exceeded resource limits. ".repeat(500)}</body></html>`;

async function record(database, fields) {
  const response = await database.fetch("/api/error-diagnostics/record", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "import_preview", action: "Preview import", errorMessage: "Preview failed", ...fields })
  });
  assert.equal(response.status, 200);
  return (await response.json()).diagnosticId;
}

test("the Settings page sends whether a diagnostic has a body, not the body, and the opened row reads it whole", async (t) => {
  const database = await openSeededDatabase(t, template);
  const withBody = await record(database, { responseExcerpt: "Worker exceeded resource limits.", responseBody: LONG_BODY, status: 503 });
  const withoutBody = await record(database, { responseExcerpt: "Only an excerpt", status: 500 });

  const { settingsPage: page } = await (await database.fetch("/api/settings-page")).json();
  const rows = new Map(page.errorDiagnostics.map((row) => [row.id, row]));
  assert.deepEqual(Object.keys(rows.get(withBody)).filter((key) => key === "responseBody"), []);
  assert.equal(rows.get(withBody).hasResponseBody, true);
  assert.equal(rows.get(withBody).responseExcerpt, "Worker exceeded resource limits.");
  assert.equal(rows.get(withBody).status, 503);
  assert.equal(rows.get(withoutBody).hasResponseBody, false);
  assert.equal(rows.get(withoutBody).responseExcerpt, "Only an excerpt");
  assert.ok(JSON.stringify(page.errorDiagnostics).length < 2_000, "no body travels with the list");

  const opened = await database.fetch(`/api/error-diagnostics/body?id=${encodeURIComponent(withBody)}`);
  assert.equal(opened.status, 200);
  assert.deepEqual(await opened.json(), { id: withBody, responseBody: LONG_BODY });

  const noBody = await database.fetch(`/api/error-diagnostics/body?id=${encodeURIComponent(withoutBody)}`);
  assert.equal(noBody.status, 200);
  assert.deepEqual(await noBody.json(), { id: withoutBody, responseBody: "" });
});

test("a diagnostic body is read only for this household's saved rows", async (t) => {
  const database = await openSeededDatabase(t, template);
  await database.db.prepare("INSERT INTO households (id, name) VALUES ('household-other', 'Other')").run();
  await database.db.prepare(`
    INSERT INTO app_error_diagnostics (id, household_id, source, action, error_message, response_body)
    VALUES ('diagnostic-other', 'household-other', 'api', 'Preview import', 'Failed', 'someone else''s body')
  `).run();

  const foreign = await database.fetch("/api/error-diagnostics/body?id=diagnostic-other");
  assert.equal(foreign.status, 404);
  assert.doesNotMatch(await foreign.text(), /someone else/);

  assert.equal((await database.fetch("/api/error-diagnostics/body?id=diagnostic-missing")).status, 404);
  assert.equal((await database.fetch("/api/error-diagnostics/body")).status, 400);
  assert.equal((await database.fetch("/api/error-diagnostics/body?id=diagnostic-other", { method: "POST" })).status, 404);
});

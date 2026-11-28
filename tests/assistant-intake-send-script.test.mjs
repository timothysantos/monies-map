// assistant-intake/send.mjs against the real Worker (served over HTTP on a
// free local port, real local D1): it reads the key from a file outside the
// repository, never prints it, previews (nothing saved, balances first),
// sends, and prints amounts as decimal numbers with their currency, yen
// without cents. Invented purchases only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import worker from "../src/index.ts";
import { createSeededTemplate, openSeededDatabase, rows } from "./support/d1-workspace.mjs";
import { dayBack, makeKey, sharedDinner } from "./support/assistant-intake.mjs";

let template;
test.before(async () => {
  template = await createSeededTemplate();
});
test.after(async () => {
  await template?.dispose();
});

async function serve(t, db) {
  const server = createServer(async (incoming, outgoing) => {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const request = new Request(`http://127.0.0.1${incoming.url}`, {
      method: incoming.method,
      headers: Object.entries(incoming.headers).filter(([, value]) => typeof value === "string"),
      body: chunks.length ? Buffer.concat(chunks) : undefined
    });
    const response = await worker.fetch(request, { DB: db, ...template.config.vars });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/intake/purchases`;
}

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.resolve("assistant-intake/send.mjs"), ...args], { env: { ...process.env, ...env } });
    let out = "";
    child.stdout.on("data", (data) => { out += data; });
    child.stderr.on("data", (data) => { out += data; });
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("send.mjs previews, sends and reads back, with yen as yen, and never prints the key", async (t) => {
  const { db, fetch: fetchWorker, api } = await openSeededDatabase(t, template);
  const key = await makeKey(fetchWorker);
  const group = await api("/api/splits/groups/create", { name: "Yen weekend", currency: "JPY", expenseSource: "mixed" });
  await api("/api/trip-events/save", { name: "Yen weekend", startDate: dayBack(4), endDate: dayBack(0), currency: "JPY", splitGroupId: group.payload.groupId });
  const url = await serve(t, db);
  const folder = await mkdtemp(path.join(os.tmpdir(), "monies-send-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const keyFile = path.join(folder, "assistant-key");
  await writeFile(keyFile, key);
  const file = path.join(folder, "purchases.json");
  await writeFile(file, JSON.stringify({ purchases: [
    { clientId: "yen-1", day: dayBack(2), shop: "Hoshi Mart Gyoen-mae", total: "¥1,280", currency: "JPY", paidBy: "Joyce", paidWith: "cash", trip: "Yen weekend", split: [{ person: "Joyce", share: "half" }] },
    sharedDinner()
  ] }));
  const env = { MONIES_MAP_INTAKE_URL: url, MONIES_MAP_ASSISTANT_KEY_FILE: keyFile, MONIES_MAP_ASSISTANT_KEY: "" };

  const previewed = await run(["--preview", file], env);
  assert.equal(previewed.code, 0, previewed.out);
  assert.match(previewed.out, /^PREVIEW: nothing was saved\./);
  assert.match(previewed.out, /Splits, Yen weekend: now Nobody owes anything\. After these: Tim owes Joyce JPY 640\./);
  assert.match(previewed.out, /\[WOULD BE ADDED TO SPLITS\] yen-1: .*\n {4}amount: JPY 1,280; shares: Tim JPY 640, Joyce JPY 640/);
  assert.match(previewed.out, /amount: SGD 54\.20; shares: Tim SGD 28\.29, Joyce SGD 25\.91/);
  assert.equal((await rows(db, "SELECT COUNT(*) AS n FROM assistant_intake_purchases"))[0].n, 0);

  const sent = await run([file], env);
  assert.equal(sent.code, 0, sent.out);
  assert.match(sent.out, /Splits, Yen weekend: Monies Map now shows: Tim owes Joyce JPY 640\./);
  assert.match(sent.out, /\[ADDED TO SPLITS\] yen-1/);
  const status = await run(["--status", "yen-1"], env);
  assert.match(status.out, /yen-1: added_to_splits, JPY 1,280 \(not confirmed yet\); shares: Tim JPY 640, Joyce JPY 640/);
  for (const output of [previewed.out, sent.out, status.out]) {
    assert.equal(output.includes(key), false);
    assert.equal(output.includes(key.slice(6, 20)), false);
  }
  // Without a key it says where to put one, and sends nothing.
  const none = await run([file], { ...env, MONIES_MAP_ASSISTANT_KEY_FILE: path.join(folder, "missing") });
  assert.equal(none.code, 1);
  assert.match(none.out, /No key\. Make one in Monies Map, Settings, "Purchases from another app"/);
});

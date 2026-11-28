// Runtime proof (not part of the unit run; `node tests/runtime/intake-binding.runtime.mjs`):
// two Workers in the real Workers runtime under `wrangler dev`, the fixture
// caller (tests/fixtures/intake-caller) and the test Monies Map Worker, the
// caller reaching IntakeEntrypoint only through its service binding. Checks:
// an Access-verified email of the household sends a purchase (and the same
// client id again changes nothing); an unknown email is refused; the
// entrypoint is not an address on the internet (the Monies Map Worker's own
// fetch has no path for it); the contract is readable through the binding.
// Uses its own port and a throwaway local D1 (needs `npm run build` once for
// dist/, which the test Worker serves).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const port = Number(process.env.INTAKE_BINDING_PORT ?? 8827);
const base = `http://127.0.0.1:${port}`;
const persist = await mkdtemp(path.join(os.tmpdir(), "monies-intake-binding-"));
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", X_LOCAL_OBSERVABILITY: "false" };

const migrate = spawnSync(process.execPath, [wrangler, "d1", "execute", "monies-map-test", "--config", "wrangler.test.jsonc", "--local", "--persist-to", persist, "--file", "schema.sql"], { cwd: root, env, encoding: "utf8" });
assert.equal(migrate.status, 0, migrate.stderr);

const dev = spawn(process.execPath, [wrangler, "dev", "-c", "tests/fixtures/intake-caller/wrangler.jsonc", "-c", "wrangler.test.jsonc", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", persist], { cwd: root, env });
let log = "";
dev.stdout.on("data", (data) => { log += data; });
dev.stderr.on("data", (data) => { log += data; });

const day = (back) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
};

async function waitForReady() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${base}/app/api/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`wrangler dev did not start:\n${log}`);
}

const call = async (operation, email, body) => (await fetch(`${base}/call`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operation, email, body }) })).json();

try {
  await waitForReady();
  const reseed = await fetch(`${base}/app/api/demo/reseed`, { method: "POST" });
  assert.equal(reseed.status, 200, await reseed.text());
  // The household's own Access mapping: Tim's login email.
  const registered = await fetch(`${base}/app/api/login-identities/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Access-Authenticated-User-Email": "tim@household.example" },
    body: JSON.stringify({ personId: "person-tim" })
  });
  assert.equal(registered.status, 200, await registered.text());

  const purchase = { clientId: "binding-1", day: day(2), shop: "Lantern Noodle House", total: "54.20", currency: "SGD", paidWith: "UOB One", split: [{ person: "Joyce", share: "half" }] };
  const sent = await call("send", "Tim@Household.example", { purchases: [purchase] });
  assert.equal(sent.status, 200, JSON.stringify(sent));
  assert.equal(sent.body.results[0].outcome, "saved", JSON.stringify(sent.body));
  assert.deepEqual(sent.body.results[0].shares, [{ person: "Tim", amount: 27.1, currency: "SGD" }, { person: "Joyce", amount: 27.1, currency: "SGD" }]);
  const again = await call("send", "tim@household.example", { purchases: [purchase] });
  assert.equal(again.body.results[0].replayed, true);
  const unknown = await call("send", "someone@elsewhere.example", { purchases: [purchase] });
  assert.deepEqual([unknown.status, unknown.body.ok], [403, false]);
  const extra = await call("send", "tim@household.example", { purchases: [purchase], dryRun: true });
  assert.deepEqual([extra.status, extra.body.field], [400, "dryRun"]);
  const contract = await (await fetch(`${base}/contract`)).json();
  assert.equal(contract.version, 5);
  const refused = await call("send", "tim@household.example", { purchases: [{ ...purchase, clientId: "binding-2", total: "-1" }] });
  assert.deepEqual([refused.body.results[0].retry, refused.body.results[0].field], ["never", "total"]);
  // Contract 4 through the binding: a trip, its page's address, its days
  // moved (a preview first), a deliberate second one of the same name.
  const trip = { operation: "start", senderTripId: "rt-trip-1", name: "Runtime trip", startDay: day(6), endDay: day(1) };
  const started = await call("trips", "tim@household.example", trip);
  assert.equal(started.body.outcome, "started", JSON.stringify(started));
  assert.equal(started.body.trip.path, `/trips/${started.body.trip.tripId}`);
  assert.ok(started.body.trip.link.endsWith(started.body.trip.path));
  assert.match(started.body.trip.splitsGroupPath, /^\/splits\?split_group=/);
  const seen = await call("trips", "tim@household.example", { operation: "dates", senderTripId: "rt-trip-1", startDay: day(3), preview: true });
  assert.deepEqual([seen.body.preview, seen.body.trip.startDay], [true, day(3)]);
  const dated = await call("trips", "tim@household.example", { operation: "dates", senderTripId: "rt-trip-1", startDay: day(3) });
  assert.equal(dated.body.outcome, "dated", JSON.stringify(dated));
  const status = await call("trips", "tim@household.example", { operation: "status", senderTripId: "rt-trip-1" });
  assert.equal(status.body.trip.startDay, day(3));
  const twin = await call("trips", "tim@household.example", { ...trip, senderTripId: "rt-trip-2" });
  assert.equal(twin.body.code, "name_taken");
  const second = await call("trips", "tim@household.example", { ...trip, senderTripId: "rt-trip-2", allowSecond: true });
  assert.equal(second.body.outcome, "started_second", JSON.stringify(second));
  assert.match(second.body.trip.name, /^Runtime trip \(/);
  // The entrypoint is not an address: Monies Map's own fetch has no path for it.
  const direct = await fetch(`${base}/app/IntakeEntrypoint/send`, { method: "POST", body: "{}" });
  assert.notEqual(direct.status, 200);
  console.log("intake binding: ok (send, replay, unknown email, unknown field, contract 5 (retry on a refusal), trip page address, dates with preview, a second trip, no public address)");
} catch (error) {
  console.error(error);
  console.error(log.slice(-3000));
  process.exitCode = 1;
} finally {
  dev.kill("SIGTERM");
  if (dev.exitCode === null && dev.signalCode === null) await new Promise((resolve) => dev.once("exit", resolve));
  await rm(persist, { recursive: true, force: true });
}

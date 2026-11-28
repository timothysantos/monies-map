#!/usr/bin/env node
// Sends purchases read from receipts to Monies Map, and prints what it did
// with each in plain words. No dependencies: Node 18 or later.
//
//   node send.mjs purchases.json            send the purchases in the file
//   node send.mjs --preview purchases.json  what sending them would do; nothing is saved
//   node send.mjs --status ID [ID …]        what Monies Map holds now for those ids
//   node send.mjs --undo ID [ID …]          undo those purchases
//   node send.mjs --undo-batch BATCH_ID     undo every purchase of one send
//
// The key is read from the MONIES_MAP_ASSISTANT_KEY environment variable,
// else from a file outside this folder (MONIES_MAP_ASSISTANT_KEY_FILE, by
// default ~/.config/monies-map/assistant-key). Never from an argument, and it
// is never printed. The address is MONIES_MAP_INTAKE_URL, else the file
// ~/.config/monies-map/intake-url (Settings shows it beside the key).

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const configDir = path.join(homedir(), ".config", "monies-map");

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readSecretFile(file, what) {
  if (!existsSync(file)) return "";
  const real = realpathSync(file);
  // A key kept in a repository is one push away from being public.
  const repoRoot = path.dirname(here);
  if (real.startsWith(repoRoot + path.sep)) fail(`The ${what} file is inside the repository (${real}). Move it to ${configDir}.`);
  return readFileSync(real, "utf8").trim();
}

const key = process.env.MONIES_MAP_ASSISTANT_KEY?.trim()
  || readSecretFile(process.env.MONIES_MAP_ASSISTANT_KEY_FILE || path.join(configDir, "assistant-key"), "key");
if (!key) fail(`No key. Make one in Monies Map, Settings, "Purchases from another app", and put it in ${path.join(configDir, "assistant-key")}.`);
const intakeUrl = process.env.MONIES_MAP_INTAKE_URL?.trim() || readSecretFile(path.join(configDir, "intake-url"), "address");
if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(intakeUrl)) {
  fail(`No address. Copy it from Settings into ${path.join(configDir, "intake-url")}, or set MONIES_MAP_INTAKE_URL.`);
}

async function post(pathname, body) {
  const url = new URL(pathname, intakeUrl);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        "x-monies-nonce": randomBytes(18).toString("base64url"),
        "x-monies-timestamp": String(Date.now())
      },
      body: JSON.stringify(body)
    });
  } catch (error) {
    fail(`Could not reach Monies Map (${error.cause?.code ?? error.message}). Nothing was sent.`);
  }
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    fail(`Monies Map answered ${response.status} without JSON. Nothing is known to be saved; send again later.`);
  }
  if (!response.ok || payload.ok === false) fail(`Not sent (${response.status}): ${payload.error ?? "unknown error"}`);
  return payload;
}

const LABELS = {
  saved: "SAVED",
  updated: "UPDATED",
  already_there: "ALREADY THERE",
  finished_waiting_payment: "FINISHED A WAITING PAYMENT",
  added_to_splits: "ADDED TO SPLITS",
  nothing_to_record: "NOTHING TO RECORD",
  needs_a_look: "NEEDS A LOOK",
  removed_in_monies_map: "REMOVED IN MONIES MAP",
  // Shown for a preview, before the outcome it would have.
  preview: "WOULD BE",
  refused: "NOT SAVED"
};

// Amounts arrive as decimal numbers with their currency (JPY 1280, SGD 11.43).
function money(amount, currency) {
  const digits = Number.isInteger(amount) ? 0 : 2;
  return `${currency} ${new Intl.NumberFormat("en", { minimumFractionDigits: digits, maximumFractionDigits: 2 }).format(amount)}`;
}

function printBalances(payload) {
  const balances = payload.balances ?? { groups: [], trips: [] };
  if (payload.createTrip) console.log(payload.createTrip.message);
  for (const group of balances.groups) {
    const now = group.now?.text ?? "";
    console.log(group.after ? `Splits, ${group.group}: now ${now} After these: ${group.after.text}` : `Splits, ${group.group}: Monies Map now shows: ${now}`);
  }
  for (const trip of balances.trips) {
    for (const person of trip.people) {
      console.log(person.paidAfter !== undefined
        ? `Trip ${trip.trip}, ${person.person}: paid ${money(person.paidNow, trip.currency)} → ${money(person.paidAfter, trip.currency)}; own share ${money(person.shareNow, trip.currency)} → ${money(person.shareAfter, trip.currency)}`
        : `Trip ${trip.trip}, ${person.person}: paid ${money(person.paid, trip.currency)}; own share ${money(person.share, trip.currency)}`);
    }
  }
}

function printResults(payload) {
  if (payload.preview) console.log("PREVIEW: nothing was saved. This is what sending would do.");
  printBalances(payload);
  for (const result of payload.results) {
    const label = LABELS[result.outcome] ?? result.outcome;
    console.log(`[${payload.preview ? `${LABELS.preview} ${label}` : label}] ${result.clientId}: ${result.message}`);
    if (result.amount) {
      const shares = (result.shares ?? []).map((share) => `${share.person} ${money(share.amount, share.currency)}`).join(", ");
      console.log(`    amount: ${money(result.amount.amount, result.amount.currency)}${shares ? `; shares: ${shares}` : ""}`);
    }
    for (const flag of result.flags ?? []) console.log(`    note: ${flag.message}`);
    for (const kept of result.kept ?? []) console.log(`    ${kept.field}: ${kept.reason}`);
    for (const candidate of result.candidates ?? []) {
      console.log(`    could be: ${candidate.description}, ${candidate.date}${candidate.amount ? `, ${candidate.amount}` : ""} ${candidate.link}`);
    }
    if (result.link) console.log(`    open: ${result.link}`);
  }
  console.log(payload.summary);
  if (payload.batchId) console.log(`Batch: ${payload.batchId} (node send.mjs --undo-batch ${payload.batchId} undoes all of it)`);
}

const [first, ...rest] = process.argv.slice(2);
if (first === "--status") {
  if (!rest.length) fail("Name at least one id.");
  const payload = await post("/api/intake/purchases/status", { clientIds: rest });
  for (const item of payload.purchases) {
    const shares = (item.shares ?? []).map((share) => `${share.person} ${money(share.amount, share.currency)}`).join(", ");
    console.log(`${item.clientId}: ${item.state}${item.amount !== undefined ? `, ${money(item.amount, item.currency)}${item.confirmed ? " (confirmed by the statement)" : " (not confirmed yet)"}` : ""}${shares ? `; shares: ${shares}` : ""}${item.link ? ` ${item.link}` : ""}`);
  }
} else if (first === "--undo" || first === "--undo-batch") {
  if (!rest.length) fail("Name what to undo.");
  const payload = await post("/api/intake/purchases/undo", first === "--undo" ? { clientIds: rest } : { batchId: rest[0] });
  for (const item of payload.results) console.log(`${item.undone ? "[UNDONE]" : "[KEPT]"} ${item.clientId}: ${item.message}`);
} else if ((first === "--preview" && rest[0]) || (first && !first.startsWith("--"))) {
  const file = first === "--preview" ? rest[0] : first;
  let body;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    body = Array.isArray(parsed) ? { purchases: parsed } : parsed;
  } catch (error) {
    fail(`Could not read ${file}: ${error.message}`);
  }
  if (!Array.isArray(body.purchases) || !body.purchases.length) fail("The file needs a list of purchases, or { \"purchases\": [ … ] }.");
  if (body.purchases.length > 20) fail("At most 20 purchases at a time. Split the file.");
  printResults(await post(first === "--preview" ? "/api/intake/purchases/preview" : "/api/intake/purchases", body));
} else {
  fail("Usage: node send.mjs [--preview] purchases.json | --status ID … | --undo ID … | --undo-batch BATCH_ID");
}

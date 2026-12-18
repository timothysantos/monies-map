import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { nextSettingsSectionsOpen } from "../src/client/settings-workflow.js";
import { loadNewLookSettingsStyles, retryNewLookSettingsStyles } from "../src/client/new-look-switch.js";

// Settings, Help and Ask in the new look (design.md "New look", "Settings,
// Help and Ask").

test("each section opens and closes on its own unless only one may be open", () => {
  const current = { people: true, accounts: false, colours: false };
  assert.deepEqual(nextSettingsSectionsOpen(current, "accounts"), { people: true, accounts: true, colours: false });
  assert.deepEqual(nextSettingsSectionsOpen(current, "people"), { people: false, accounts: false, colours: false });
  assert.deepEqual(nextSettingsSectionsOpen(current, "accounts", { open: true }), { people: true, accounts: true, colours: false });
});

test("on the new look's wide screen opening one closes the others, and closing touches nothing else", () => {
  const current = { people: true, accounts: false, colours: true };
  assert.deepEqual(nextSettingsSectionsOpen(current, "accounts", { single: true }), { people: false, accounts: true, colours: false });
  // A key not in the list yet (a section added later) still opens alone.
  assert.deepEqual(nextSettingsSectionsOpen(current, "paymentWays", { open: true, single: true }), { people: false, accounts: false, colours: false, paymentWays: true });
  // Closing never opens another.
  assert.deepEqual(nextSettingsSectionsOpen(current, "colours", { single: true }), { people: true, accounts: false, colours: false });
});

test("the styles load once, and a failed load is kept for the visit until a retry", async () => {
  let calls = 0;
  const failing = () => { calls += 1; return Promise.reject(new Error("offline")); };
  assert.equal(await loadNewLookSettingsStyles(failing), null);
  // Negative: asking again (each render) does not start another load.
  assert.equal(await loadNewLookSettingsStyles(failing), null);
  assert.equal(calls, 1);
  retryNewLookSettingsStyles();
  const ok = () => { calls += 1; return Promise.resolve({}); };
  await Promise.all([loadNewLookSettingsStyles(ok), loadNewLookSettingsStyles(ok)]);
  assert.equal(calls, 2);
});

// Splits a selector list at its top-level commas (not those inside :is()).
function splitSelectors(group) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < group.length; index += 1) {
    const char = group[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(group.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(group.slice(start));
  return parts.map((part) => part.trim());
}

test("every rule in the new look's Settings styles waits for the switch and uses tokens, not new colours", async () => {
  const css = await readFile(new URL("../src/client/new-look-settings.css", import.meta.url), "utf8");
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [...body.matchAll(/([^{}]+)\{/g)].map((match) => match[1].trim()).filter((selector) => !selector.startsWith("@"));
  assert.ok(selectors.length > 50);
  for (const group of selectors) {
    for (const selector of splitSelectors(group)) {
      assert.match(selector, /^html\[data-new-look\]/, `not scoped to the new look: ${selector}`);
    }
  }
  assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b/i, "a raw hex colour");
  assert.doesNotMatch(body, /rgba?\(\s*\d/i, "a raw rgb colour");
});

// Settings' row to Subscriptions and bills writes out the card sheet's hash
// (importing summary-card-order.js would split first-screen files); it must
// stay the one Summary opens the sheet from.
test("the Subscriptions and bills row opens the card's own sheet hash", async () => {
  const { summaryTileHash, summaryTileFromHash } = await import("../src/client/summary-card-order.js");
  const source = await readFile(new URL("../src/client/settings-places.jsx", import.meta.url), "utf8");
  const written = /SUBSCRIPTIONS_SHEET_HASH = "([^"]+)"/.exec(source)?.[1];
  assert.equal(written, summaryTileHash("subs"));
  assert.equal(summaryTileFromHash(written), "subs");
});

// The Ask entry card's chips while it saves (cb1cbc85 / 459ddc25 left the
// wallet chip tappable in every state, so a tap mid-save opened the draft
// wallet picker and could change the card being saved). A draft's chips
// edit it and a saved card's wallet chip opens the saved wallet picker; a
// saving card's chips are plain text.
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

register("data:text/javascript," + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context); }"
));
globalThis.React = React;

const { MoneyPrivacyProvider } = await import("../src/client/money-privacy.jsx");
const { AskEntryCard, savedCardState } = await import("../src/client/ask-entry-card.jsx");

const h = React.createElement;

const context = {
  people: [{ id: "person-tim", name: "Tim" }, { id: "person-joyce", name: "Joyce" }],
  accounts: [{ id: "acc-uob", name: "UOB One", currency: "SGD" }],
  categories: [{ name: "Groceries", colorHex: "#88aa77", iconKey: "shopping-cart" }]
};

function card(status) {
  return {
    status,
    variant: "expense",
    origin: "message",
    clientId: "card-1",
    fields: {
      description: "Kopi and kaya toast",
      amountMinor: 2550,
      amountInput: "25.50",
      date: "2026-05-24",
      accountId: "acc-uob",
      accountName: "UOB One",
      ownerName: "Tim",
      categoryName: "Groceries"
    },
    share: { on: false },
    saved: status === "saved" ? { entryId: "txn-1", bankCertificationStatus: "manual_provisional" } : undefined
  };
}

function render(status) {
  globalThis.window = { localStorage: { getItem: () => "true", setItem() {} }, matchMedia: () => ({ matches: false }) };
  globalThis.document = { documentElement: { dataset: {} } };
  try {
    return renderToStaticMarkup(h(MoneyPrivacyProvider, null, h(AskEntryCard, {
      card: card(status),
      context,
      today: "2026-05-24",
      onChange() {},
      onOpenField() {}
    })));
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
}

const walletButton = /<button[^>]*aria-label="Change wallet, UOB One"/;
const ownerButton = /<button[^>]*aria-label="Change owner, Tim"/;

test("a draft card's wallet and owner chips open their pickers", () => {
  const html = render("draft");
  assert.match(html, walletButton);
  assert.match(html, ownerButton);
});

test("a saved card's wallet chip opens the saved wallet picker; its owner is fixed", () => {
  const html = render("saved");
  assert.match(html, walletButton);
  assert.doesNotMatch(html, ownerButton);
});

test("negative: while the card saves, no chip can be tapped and no picker can open", () => {
  const html = render("saving");
  assert.doesNotMatch(html, walletButton);
  assert.doesNotMatch(html, ownerButton);
  assert.doesNotMatch(html, /class="lsd-chip-hit/);
  assert.doesNotMatch(html, /is-tappable/);
  // The chips still say what the card holds.
  assert.match(html, /UOB One/);
  assert.match(html, />Tim</);
});

// The saved card's bank state chip (savedCardState): plain words, never
// "provisional" (2026-12-18).
const savedCard = (saved, origin = undefined) => ({ status: "saved", origin, saved });

test("a saved entry the bank has not checked says so in plain words, naming the tool", () => {
  assert.equal(savedCardState(savedCard({ addedBy: "ask", bankCertificationStatus: "manual_provisional" })).label, "Ask · not checked yet");
  assert.equal(savedCardState(savedCard({ addedBy: "apple_pay_shortcut", bankCertificationStatus: "manual_provisional", bankCertificationLabel: "Manual provisional" }, "saved")).label, "Apple Pay · not checked yet");
  // An entry opened from Entries with no tool, imported or by hand.
  assert.equal(savedCardState(savedCard({ bankCertificationStatus: "import_provisional", bankCertificationLabel: "Import provisional" }, "saved")).label, "Not checked by the bank yet");
  assert.equal(savedCardState(savedCard({ addedBy: "receipt", bankCertificationStatus: "manual_provisional" }, "saved")).label, "From another app · not checked");
  // A card Ask saved before the chip existed is Ask's.
  assert.equal(savedCardState(savedCard({})).label, "Ask · not checked yet");
  for (const saved of [{ addedBy: "ask", bankCertificationStatus: "manual_provisional" }, { bankCertificationStatus: "import_provisional", bankCertificationLabel: "Import provisional" }]) {
    assert.doesNotMatch(savedCardState(savedCard(saved, "saved")).label, /provisional/i);
  }
});

test("a checked entry keeps its words and lock; a draft has no chip", () => {
  const checked = savedCardState(savedCard({ addedBy: "ask", bankCertificationStatus: "statement_certified", bankCertificationLabel: "Statement certified" }, "saved"));
  assert.deepEqual(checked, { label: "Statement certified", tone: "mint", locked: true });
  assert.equal(savedCardState({ status: "draft" }), null);
  assert.equal(savedCardState(savedCard({}, "saved")), null, "an opened entry with no state says nothing");
});

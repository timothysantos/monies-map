// Two wallets with one name (production, 2026-12-08): the household has a
// "UOB One" for each person. "I paid Shok 15.75 by PayNow from UOB One today
// for aquarium tickets" drafted no wallet, said it could not find "UOB One",
// then asked "Which wallet was it?" with two chips that both read "UOB One";
// a tap sent "UOB One" again, so the question came back for ever and Save
// never showed. Now: same-named wallets are told apart the way the wallet
// picker does ("UOB One - Tim"), a tap names exactly one, the person's own is
// drafted with the assumption said, and picking the wallet on the card
// answers a wallet question.
import assert from "node:assert/strict";
import test from "node:test";

import { findWallet, parseAskTurnAction, validateAskTurnAction, walletQuestion } from "../src/domain/ask-turn.ts";
import { parseEntrySentence } from "../src/domain/entry-draft.ts";
import { describeOption, findActiveItem, pendingAfterCardChange } from "../src/client/ask-chips.js";
import { readAskTurnResponse } from "../src/client/ask-turn-api.js";

const TODAY = "2026-12-08";
const TEXT = "I paid Shok 15.75 by PayNow from UOB One today for aquarium tickets";

function account(id, name, ownerPersonId, extra = {}) {
  const ownerLabel = ownerPersonId === "person-primary" ? "Tim" : ownerPersonId === "person-partner" ? "Joyce" : "Shared";
  return { id, institutionId: "inst-uob", name, institution: "UOB", kind: "bank", ownerLabel, ...(ownerPersonId ? { ownerPersonId } : {}), currency: "SGD", isJoint: !ownerPersonId, isActive: true, ...extra };
}

const ACCOUNTS = [
  account("acct-citi", "Citi Rewards", "person-primary", { kind: "credit_card", institution: "Citibank" }),
  account("acct-uob-tim", "UOB One", "person-primary"),
  account("acct-uob-joyce", "UOB One", "person-partner"),
  account("acct-dbs", "DBS Multiplier", "person-partner", { institution: "DBS" })
];

function makeContext(overrides = {}) {
  const people = [{ id: "person-primary", name: "Tim" }, { id: "person-partner", name: "Joyce" }];
  const { entry = {}, ...rest } = overrides;
  return {
    today: TODAY,
    month: "2026-12",
    viewId: "household",
    askerPersonId: "person-primary",
    scope: "direct_plus_shared",
    page: "ask",
    people,
    entry: {
      today: TODAY,
      accounts: ACCOUNTS,
      people,
      categoryNames: ["Food & Drinks", "Entertainment", "Other", "Other - Income", "Transfer"],
      categoryMatchRules: [],
      defaultAccountPriorityIds: ["acct-citi"],
      viewerName: "Tim",
      ...entry
    },
    groups: [],
    planLines: [],
    focus: null,
    history: [],
    text: TEXT,
    ...rest
  };
}

function act(action, fields = {}) {
  const parsed = parseAskTurnAction({ action, ...fields });
  assert.ok(parsed, `${action} parses`);
  return parsed;
}

const draftEntry = (entry) => act("draft_entry", { entry: { type: "expense", description: "Shok aquarium tickets", amount: "15.75", date: "today", ...entry } });

const DRAFT_FOCUS = {
  kind: "draft",
  draft: { variant: "expense", description: "Shok aquarium tickets", date: TODAY, accountName: "", categoryName: "Other", ownerName: "Tim", amountMinor: 1_575, shareOn: false, splitGroupName: "" }
};

// ---- 2. The person's own wallet is drafted, and said ------------------------

test("the owner's message: the asker's own UOB One is drafted, ready to save, and the assumption says which", () => {
  const reply = validateAskTurnAction(draftEntry({ wallet: "UOB One" }), makeContext());
  assert.equal(reply.kind, "entry_draft");
  assert.equal(reply.draft.fields.accountId.value, "acct-uob-tim");
  assert.equal(reply.draft.fields.amountMinor.value, 1_575);
  assert.deepEqual(reply.draft.missing, []);
  assert.equal(reply.draft.createBody.accountId, "acct-uob-tim");
  // No wallet question is left on the card.
  assert.equal(reply.draft.questions.some((question) => question.field === "accountId"), false);
  // Said in plain words, without chips, so Save stays on the composer.
  assert.deepEqual(reply.assumptions[0], { text: 'Two wallets are called "UOB One". I used UOB One - Tim.', chips: [] });
  assert.equal(reply.assumptions.some((line) => line.chips.length), false);
});

test("Joyce asking gets her own UOB One, and the entry's stated owner beats the asker", () => {
  const hers = validateAskTurnAction(draftEntry({ wallet: "UOB One" }), makeContext({ askerPersonId: "person-partner", entry: { viewerName: "Joyce" } }));
  assert.equal(hers.draft.fields.accountId.value, "acct-uob-joyce");
  assert.match(hers.assumptions[0].text, /UOB One - Joyce/);

  const forJoyce = validateAskTurnAction(draftEntry({ wallet: "UOB One", owner: "Joyce" }), makeContext({ text: "Joyce paid Shok 15.75 from UOB One today" }));
  assert.equal(forJoyce.draft.fields.accountId.value, "acct-uob-joyce");
});

test("the model left the wallet out: the rules' reading of the words still drafts the asker's own, with the assumption", () => {
  const reply = validateAskTurnAction(draftEntry({}), makeContext());
  assert.equal(reply.draft.fields.accountId.value, "acct-uob-tim");
  assert.match(reply.assumptions[0].text, /I used UOB One - Tim\./);
});

test("a wallet the person qualified is theirs to name: no assumption line", () => {
  for (const [text, wallet, id] of [
    ["paid Shok 15.75 from UOB One - Joyce today", "UOB One - Joyce", "acct-uob-joyce"],
    ["paid Shok 15.75 from Joyce's UOB One today", "Joyce's UOB One", "acct-uob-joyce"],
    // The model dropped the owner; the message still has it.
    ["paid Shok 15.75 from UOB One - Joyce today", "UOB One", "acct-uob-joyce"],
    ["paid Shok 15.75 from my UOB One today", "my UOB One", "acct-uob-tim"]
  ]) {
    const reply = validateAskTurnAction(draftEntry({ wallet }), makeContext({ text }));
    assert.equal(reply.kind, "entry_draft", text);
    assert.equal(reply.draft.fields.accountId.value, id, `${text} / ${wallet}`);
    assert.equal((reply.assumptions ?? []).some((line) => /wallet/i.test(line.text)), false, text);
  }
});

// ---- Negatives ---------------------------------------------------------------

test("negative: with no one signed in and the household in view, neither UOB One is guessed; the wallet is left off with chips that tell them apart", () => {
  const reply = validateAskTurnAction(draftEntry({ wallet: "UOB One" }), makeContext({ askerPersonId: undefined, entry: { viewerName: undefined } }));
  assert.equal(reply.kind, "entry_draft");
  assert.equal(reply.draft.fields.accountId, undefined);
  assert.equal(reply.draft.createBody, undefined);
  assert.deepEqual(reply.assumptions[0].chips, ["On UOB One - Tim", "On UOB One - Joyce"]);
});

test("negative: two same-named wallets of one person cannot be told apart by owner, so nothing is assumed", () => {
  const accounts = [account("acct-a", "UOB One", "person-primary"), account("acct-b", "UOB One", "person-primary")];
  const reply = validateAskTurnAction(draftEntry({ wallet: "UOB One" }), makeContext({ entry: { accounts } }));
  assert.equal(reply.draft.fields.accountId, undefined);
});

test("negative: an owner's name alone is not a wallet, and a wallet nobody has stays unknown", () => {
  const context = makeContext();
  assert.equal(findWallet("Joyce", context), "unknown");
  assert.equal(findWallet("POSB", context), "unknown");
  // Differently named wallets that both fit still ask (no owner preference).
  const accounts = [account("acct-one", "UOB One", "person-primary"), account("acct-lady", "UOB Lady's", "person-partner")];
  assert.equal(findWallet("UOB", makeContext({ entry: { accounts } })), "unknown");
});

test("negative: a saved entry's wallet is never moved on an assumption; Ask asks, with chips that tell the two apart", () => {
  const focus = { kind: "saved_entry", entry: { entryId: "txn-1", description: "SHOK", categoryName: "Other", date: TODAY, entryType: "expense", accountName: "Citi Rewards", currency: "SGD", amountMinor: 1_575, payerPersonId: "person-primary", linkedToSplits: false } };
  const reply = validateAskTurnAction(act("edit_saved_entry", { entry: { wallet: "UOB One" } }), makeContext({ focus, text: "it was on UOB One" }));
  assert.equal(reply.kind, "clarify");
  assert.deepEqual(reply.options, ["UOB One - Tim", "UOB One - Joyce"]);
  const answered = validateAskTurnAction(act("edit_saved_entry", { entry: { wallet: "UOB One" } }), makeContext({ focus, text: "UOB One - Joyce" }));
  assert.equal(answered.kind, "change");
  assert.equal(answered.change.save[0].body.accountId, "acct-uob-joyce");
});

// ---- 1. Chips tell them apart, and a tap names one ---------------------------

test("the wallet question's chips read as the wallet picker does, and each one resolves to that wallet", () => {
  const context = makeContext({ askerPersonId: undefined, entry: { viewerName: undefined } });
  const question = walletQuestion(context, "UOB One");
  assert.equal(question.kind, "clarify");
  assert.equal(question.question, "Which wallet was it?");
  assert.deepEqual(question.options, ["UOB One - Tim", "UOB One - Joyce"]);
  assert.equal(question.error.code, "ambiguous_name");
  for (const [chip, id] of [["UOB One - Tim", "acct-uob-tim"], ["UOB One - Joyce", "acct-uob-joyce"]]) {
    // The tap is the next message; the model may repeat it whole or drop the owner.
    for (const wallet of [chip, "UOB One"]) {
      const reply = validateAskTurnAction(act("edit_draft", { entry: { wallet } }), makeContext({ askerPersonId: undefined, entry: { viewerName: undefined }, focus: DRAFT_FOCUS, text: chip }));
      assert.equal(reply.kind, "draft_patch", `${chip} / ${wallet}`);
      assert.equal(reply.patch.accountId, id, `${chip} / ${wallet}`);
    }
  }
  // The assumption's chip ("On UOB One - Joyce") resolves the same way.
  const tapped = validateAskTurnAction(act("edit_draft", { entry: { wallet: "UOB One" } }), makeContext({ focus: DRAFT_FOCUS, text: "On UOB One - Joyce" }));
  assert.equal(tapped.patch.accountId, "acct-uob-joyce");
});

test("a bare \"UOB One\" about the card being filled takes the card owner's, and says so", () => {
  const reply = validateAskTurnAction(act("edit_draft", { entry: { wallet: "UOB One" } }), makeContext({ focus: DRAFT_FOCUS, text: "UOB One" }));
  assert.equal(reply.kind, "draft_patch");
  assert.equal(reply.patch.accountId, "acct-uob-tim");
  assert.match(reply.assumptions[0].text, /I used UOB One - Tim\./);
  const hers = validateAskTurnAction(act("edit_draft", { entry: { wallet: "UOB One" } }), makeContext({ focus: { kind: "draft", draft: { ...DRAFT_FOCUS.draft, ownerName: "Joyce" } }, text: "UOB One" }));
  assert.equal(hers.patch.accountId, "acct-uob-joyce");
});

test("wallet names that differ keep their plain names on chips", () => {
  const accounts = [account("acct-one", "UOB One", "person-primary"), account("acct-lady", "UOB Lady's", "person-partner")];
  assert.deepEqual(walletQuestion(makeContext({ entry: { accounts } }), "UOB").options, ["UOB One", "UOB Lady's"]);
});

// ---- No AI: the rules' reader -------------------------------------------------

const RULES_CONTEXT = { ...makeContext().entry, foreignCurrencyAccountId: "" };

test("no AI: the rules read the owner's message onto the viewer's own UOB One, with no wallet question", () => {
  const draft = parseEntrySentence(TEXT, RULES_CONTEXT);
  assert.equal(draft.fields.accountId.value, "acct-uob-tim");
  assert.equal(draft.fields.accountId.source, "default");
  assert.equal(draft.fields.amountMinor.value, 1_575);
  assert.deepEqual(draft.missing, []);
  assert.equal(draft.questions.some((question) => question.field === "accountId"), false);
  assert.ok(draft.flags.includes("same_name_account"));
});

test("no AI: a chip's words name exactly that wallet and are not read as the owner or the description", () => {
  for (const [text, id] of [["UOB One - Joyce", "acct-uob-joyce"], ["On UOB One - Tim", "acct-uob-tim"], ["lunch 12 Joyce's UOB One", "acct-uob-joyce"]]) {
    const draft = parseEntrySentence(text, RULES_CONTEXT);
    assert.equal(draft.fields.accountId?.value, id, text);
    assert.equal(draft.fields.accountId.source, "sentence", text);
    assert.equal(draft.flags.includes("same_name_account"), false, text);
    // The name went with the wallet: it is not read as who the entry is for.
    assert.notEqual(draft.fields.ownerName?.source, "sentence", text);
    assert.doesNotMatch(draft.fields.description?.value ?? "", /joyce|tim/i, text);
  }
});

test("negative, no AI: a person merely named beside the wallet is still a person, not whose wallet it is", () => {
  const draft = parseEntrySentence("lunch 12 with Joyce UOB One", RULES_CONTEXT);
  // The viewer's own, as for a bare "UOB One"; Joyce stays the companion.
  assert.equal(draft.fields.accountId.value, "acct-uob-tim");
  assert.ok(draft.flags.includes("same_name_account"));
  assert.equal(draft.fields.ownershipType.value, "shared");
});

test("negative, no AI: nobody to prefer, so the rules ask, and the two options carry their own wallet ids", () => {
  const draft = parseEntrySentence(TEXT, { ...RULES_CONTEXT, viewerName: undefined });
  assert.equal(draft.fields.accountId, undefined);
  const question = draft.questions.find((item) => item.field === "accountId");
  assert.equal(question.reason, "ambiguous");
  assert.deepEqual(question.options.map((option) => option.accountId), ["acct-uob-tim", "acct-uob-joyce"]);
  // The page labels them apart.
  const context = { accounts: ACCOUNTS };
  assert.deepEqual(question.options.map((option) => describeOption(option, question, context, TODAY)), ["UOB One - Tim", "UOB One - Joyce"]);
  assert.equal(describeOption({ accountId: "acct-citi", accountName: "Citi Rewards" }, question, context, TODAY), "Citi Rewards");
});

// ---- 3. Picking the wallet on the card answers a wallet question -------------

test("a wallet question is answered by setting the wallet on the card; any other question stays", () => {
  const walletPending = { kind: "turn-question", question: "Which wallet was it?", options: ["UOB One - Tim", "UOB One - Joyce"], about: "wallet" };
  assert.equal(pendingAfterCardChange(walletPending, { accountId: "acct-uob-joyce" }), null);
  assert.equal(pendingAfterCardChange(walletPending, { transferAccountId: "acct-uob-joyce" }), null);
  // Then the card is the newest thing again, so the composer shows Save.
  const card = { status: "draft" };
  assert.equal(findActiveItem({ thread: [], card, cardSlot: 0, pending: walletPending }).kind, "turn-question");
  assert.deepEqual(findActiveItem({ thread: [], card, cardSlot: 0, pending: pendingAfterCardChange(walletPending, { accountId: "acct-uob-joyce" }) }), { kind: "card" });
  // Negatives: another field, an emptied wallet, another question.
  assert.equal(pendingAfterCardChange(walletPending, { description: "Shok" }), walletPending);
  assert.equal(pendingAfterCardChange(walletPending, { accountId: "" }), walletPending);
  const who = { kind: "turn-question", question: "Who paid?", options: ["Tim", "Joyce"] };
  assert.equal(pendingAfterCardChange(who, { accountId: "acct-uob-joyce" }), who);
  assert.equal(pendingAfterCardChange(null, { accountId: "acct-uob-joyce" }), null);
});

test("the page learns a question or an assumption is about the wallet, and nothing else about why", () => {
  const clarify = readAskTurnResponse({ ok: true, mode: "ai", action: "edit_draft", reply: { kind: "clarify", question: "Which wallet was it?", options: ["UOB One - Tim", "UOB One - Joyce"], about: "wallet", error: { code: "ambiguous_name" } } });
  assert.equal(clarify.reply.about, "wallet");
  assert.equal("error" in clarify.reply, false);
  const other = readAskTurnResponse({ ok: true, mode: "ai", action: "edit_draft", reply: { kind: "clarify", question: "Who paid?", options: ["Tim"], about: "<b>" } });
  assert.equal("about" in other.reply, false);
});

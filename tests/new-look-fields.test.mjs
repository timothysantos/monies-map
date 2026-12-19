// Fields and choices in the new look (design.md "New look", "Fields and
// choices"): the keyboard rules typed fields share (field-keys.js), the
// attributes every typed amount carries, and the shape of the component
// stylesheet (new-look-fields.css): scoped to the switch, keyed by
// component, tokens only, and switches that stay switches.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { advanceOnEnter, amountFieldProps, finishOnEnter, isPlainEnter } from "../src/client/field-keys.js";

const CLIENT = new URL("../src/client/", import.meta.url);
const read = (name) => readFileSync(new URL(name, CLIENT), "utf8");

function keyEvent(key, extra = {}) {
  const event = { key, shiftKey: false, isComposing: false, keyCode: key === "Enter" ? 13 : 0, prevented: false, ...extra };
  event.preventDefault = () => { event.prevented = true; };
  return event;
}

// A field in a list: just enough of the DOM for advanceOnEnter.
function fieldList(count, { disabled = [] } = {}) {
  const log = [];
  const scope = { querySelectorAll: () => fields };
  const fields = Array.from({ length: count }, (_, index) => ({
    index,
    disabled: disabled.includes(index),
    closest: (selector) => (selector === ".list" ? scope : null),
    focus() { log.push(`focus ${index}`); },
    blur() { log.push(`blur ${index}`); }
  }));
  return { fields, log };
}

test("an amount is a text field with the decimal pad, no autofill and its Return label", () => {
  assert.deepEqual(amountFieldProps("done"), { type: "text", inputMode: "decimal", autoComplete: "off", enterKeyHint: "done" });
  assert.equal(amountFieldProps("next").enterKeyHint, "next");
  // Never type=number: it drops a typed "12." and changes on a wheel.
  assert.notEqual(amountFieldProps("done").type, "number");
});

test("only a plain Return counts: not Shift+Return, not while an input method composes", () => {
  assert.equal(isPlainEnter(keyEvent("Enter")), true);
  assert.equal(isPlainEnter(keyEvent("Enter", { shiftKey: true })), false);
  assert.equal(isPlainEnter(keyEvent("Enter", { isComposing: true })), false);
  // Safari reports a composing Return as keyCode 229 without isComposing.
  assert.equal(isPlainEnter(keyEvent("Enter", { keyCode: 229 })), false);
  // React keeps it on the native event.
  assert.equal(isPlainEnter(keyEvent("Enter", { nativeEvent: { isComposing: true } })), false);
  assert.equal(isPlainEnter(keyEvent("a")), false);
});

test("Return finishes a field on its own: the keyboard closes and no line break is typed", () => {
  const blurred = [];
  const event = keyEvent("Enter", { currentTarget: { blur: () => blurred.push(true) } });
  assert.equal(finishOnEnter(event), true);
  assert.equal(event.prevented, true);
  assert.deepEqual(blurred, [true]);

  // Any other key is left alone.
  const typing = keyEvent("5", { currentTarget: { blur: () => blurred.push("wrong") } });
  assert.equal(finishOnEnter(typing), false);
  assert.equal(typing.prevented, false);
  assert.deepEqual(blurred, [true]);
});

test("Return in a list of amounts moves to the next one, skips a disabled one, and finishes the last", () => {
  const where = { scopeSelector: ".list", selector: "input" };
  const { fields, log } = fieldList(4, { disabled: [2] });
  assert.equal(advanceOnEnter(keyEvent("Enter", { currentTarget: fields[0] }), where), true);
  assert.equal(advanceOnEnter(keyEvent("Enter", { currentTarget: fields[1] }), where), true);
  assert.equal(advanceOnEnter(keyEvent("Enter", { currentTarget: fields[3] }), where), true);
  assert.deepEqual(log, ["focus 1", "focus 3", "blur 3"]);
});

test("Return in a field outside any list only finishes it, and a composing Return is not taken", () => {
  const { fields, log } = fieldList(2);
  const stray = { ...fields[0], closest: () => null, blur() { log.push("blur stray"); }, focus() { log.push("focus stray"); } };
  advanceOnEnter(keyEvent("Enter", { currentTarget: stray }), { scopeSelector: ".list", selector: "input" });
  const composing = keyEvent("Enter", { currentTarget: fields[0], isComposing: true });
  assert.equal(advanceOnEnter(composing, { scopeSelector: ".list", selector: "input" }), false);
  assert.equal(composing.prevented, false);
  assert.deepEqual(log, ["blur stray"]);
});

// Every typed amount names its type and its Return key. Files below still
// owe it; the list only shrinks (a new amount field must carry both).
const AMOUNTS_STILL_TO_FIX = new Set([
  "account-dialog.jsx",
  "import-preview-row-list.jsx",
  "import-statement-recovery.jsx",
  "import-today-balance.jsx",
  "settings-card-rewards-section.jsx",
  "settings-reconciliation-dialog.jsx",
  "splits-panel.jsx"
]);

function amountInputs(source) {
  return [...source.matchAll(/<input\b[\s\S]*?\/>/g)]
    .map((match) => match[0])
    .filter((tag) => /inputMode=\{?"decimal"|amountFieldProps\(/.test(tag));
}

test("every typed amount says type=text and its Return key (the decimal pad, never type=number)", () => {
  const missing = [];
  const fixedSince = [];
  for (const name of readdirSync(CLIENT).filter((file) => /\.jsx?$/.test(file))) {
    const inputs = amountInputs(read(name));
    const bad = inputs.filter((tag) => !/amountFieldProps\(/.test(tag) && !(/\btype="text"/.test(tag) && /enterKeyHint=/.test(tag)));
    if (AMOUNTS_STILL_TO_FIX.has(name)) {
      if (inputs.length && !bad.length) fixedSince.push(name);
      continue;
    }
    for (const tag of bad) missing.push(`${name}: ${tag.split("\n").slice(0, 2).join(" ").trim()}`);
  }
  assert.deepEqual(missing, [], "use amountFieldProps() from field-keys.js (or type=\"text\" and an enterKeyHint)");
  assert.deepEqual(fixedSince, [], "these now pass: take them off AMOUNTS_STILL_TO_FIX");
});

test("the amounts this pass fixed use the shared props and their Return rule", () => {
  // The Ask card: only with the new look (the old look's field as it was).
  assert.match(read("ask-entry-card.jsx"), /className="ask-card-amount-input"[\s\S]*?\{\.\.\.\(newLook \? amountFieldProps\("done"\) : \{ inputMode: "decimal", autoComplete: "off" \}\)\}[\s\S]*?onKeyDown=\{newLook \? finishOnEnter : undefined\}/);
  assert.match(read("month-plan-sheet.jsx"), /\{\.\.\.amountFieldProps\("done"\)\}/);
  const setup = read("new-look-plan-setup.jsx");
  assert.match(setup, /data-funding-typed=""\s+\{\.\.\.amountFieldProps\("done"\)\}\s+onKeyDown=\{finishOnEnter\}/);
  assert.match(setup, /className="nlm-amount"\s+\{\.\.\.amountFieldProps\("next"\)\}[\s\S]*?advanceOnEnter\(event, \{ scopeSelector: "\.nlm-grid", selector: "input\.nlm-amount" \}\)/);
});

const CSS = read("new-look-fields.css");
// A selector list split on its top-level commas (not those inside :is()).
function selectorParts(selector) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of selector) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  return [...parts, current.trim()];
}

const rules = [...CSS.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1].trim(), body: match[2] }));

test("the fields stylesheet is the switch's alone and keyed by component, never a page root", () => {
  assert.ok(rules.length > 20);
  for (const { selector } of rules) {
    for (const part of selectorParts(selector)) {
      assert.match(part, /^html\[data-new-look\]/, `not scoped to the new look: ${part}`);
    }
    assert.doesNotMatch(selector, /\.(entries-panel-root|panel-splits|settings-page|ask-page|import-panel|shell)\b/, `a page root: ${selector}`);
    // A search of a whole subtree on every change is not allowed (code-spec).
    assert.doesNotMatch(selector, /:has\((?!\s*>)/, `a descendant :has(): ${selector}`);
  }
});

test("the fields stylesheet uses tokens only: no new hex or rgb colours", () => {
  const body = CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b/i);
  // An accent tint is rgb(var(--accent-strong-rgb) / a), never a literal.
  for (const colour of body.matchAll(/rgba?\(\s*([^\s/,)]+)/g)) {
    assert.match(colour[1], /^var\(--[a-z-]+-rgb$/, `a raw colour: ${colour[0]}`);
  }
});

test("a switch stays a switch: its words are drawn, unread, and say on and off by its aria-checked", () => {
  const switchRules = rules.filter(({ selector }) => selector.includes(".settings-switch") && selector.includes('[role="switch"]'));
  const content = (selector) => switchRules.find((rule) => rule.selector.endsWith(selector) && /content:/.test(rule.body))?.body.match(/content:\s*([^;]+);/)?.[1];
  // Off: "on ·" soft, "off" heavy; on: "on" heavy, "· off" soft.
  assert.equal(content('[role="switch"]::before'), '"on ·" / ""');
  assert.equal(content('[role="switch"]::after'), '"off" / ""');
  assert.equal(content('[role="switch"][aria-checked="true"]::before'), '"on" / ""');
  assert.equal(content('[role="switch"][aria-checked="true"]::after'), '"· off" / ""');
  // Every generated word has empty alt text, so a screen reader reads the
  // switch's own name and state, never "on · off".
  for (const match of CSS.matchAll(/content:\s*("[^"]*")\s*(\/\s*"")?;/g)) {
    assert.ok(match[2], `generated text without empty alt: ${match[0]}`);
  }
  // The switches keep role=switch and aria-checked in their markup.
  for (const name of ["settings-ask-remembers-section.jsx", "payee-sheet.jsx", "ask-entry-card.jsx"]) {
    assert.match(read(name), /role="switch"\s+aria-checked=\{/, name);
  }
});

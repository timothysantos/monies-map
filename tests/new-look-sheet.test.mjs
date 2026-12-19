// The new look's one sheet frame and button set (design.md "New look",
// "Sheets, dialogs and buttons"): which field takes focus when a sheet
// opens, the "close" word that replaces the round ×, the stylesheet's own
// rules (keyed by components, never a page; no rounded corners, shadows or
// raw colours), and the colours its buttons and focus use, in every colour
// preset in light and dark.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import test from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { contrast, loadPresets, ROOT } from "./support/colour-presets.mjs";

register("data:text/javascript," + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context); }"
));
globalThis.React = React;

const { FIRST_FIELD_SELECTOR, SheetCloseWord, SheetPrimaryView, canTakeOpenFocus, sheetPrimaryState } = await import("../src/client/sheet-frame.jsx");

// A selector list split at its top-level commas (not those inside :is()).
function splitSelectors(list) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < list.length; index += 1) {
    const char = list[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(list.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts;
}

const css = readFileSync(path.join(ROOT, "src/client/new-look-sheet.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("the field that takes focus on open is one the person types into", () => {
  const selectors = FIRST_FIELD_SELECTOR.split(",").map((part) => part.trim());
  for (const typed of ["input:not([type])", "input[type=text]", "input[type=number]", "textarea", "[data-autofocus]"]) {
    assert.ok(selectors.includes(typed), `${typed} can take focus`);
  }
  // A choice is not typed into: a select, a box to tick, a date, a search.
  for (const choice of ["select", "input[type=checkbox]", "input[type=radio]", "input[type=date]", "input[type=search]", "button"]) {
    assert.ok(!selectors.includes(choice), `${choice} never takes focus on open`);
  }
});

test("a field takes focus on open only when it can be typed in and is drawn", () => {
  assert.equal(canTakeOpenFocus({}), true);
  assert.equal(canTakeOpenFocus({ role: "textbox", drawn: true }), true);
  // The ones skipped.
  assert.equal(canTakeOpenFocus(null), false);
  assert.equal(canTakeOpenFocus({ disabled: true }), false);
  assert.equal(canTakeOpenFocus({ readOnly: true }), false, "a bank fact that cannot change");
  assert.equal(canTakeOpenFocus({ hidden: true }), false);
  assert.equal(canTakeOpenFocus({ drawn: false }), false, "inside a closed More details");
  assert.equal(canTakeOpenFocus({ role: "combobox" }), false, "a list's own search");
  // A sheet that names its field gets it, read-only or not, but never a
  // disabled or undrawn one.
  assert.equal(canTakeOpenFocus({ autofocus: true, readOnly: true }), true);
  assert.equal(canTakeOpenFocus({ autofocus: true, disabled: true }), false);
  assert.equal(canTakeOpenFocus({ autofocus: true, drawn: false }), false);
});

test("the close word shows 'close' and keeps the frame's own name, which starts with it", () => {
  const html = renderToStaticMarkup(React.createElement(SheetCloseWord, { label: "Close edit entry", onClose: () => {}, className: "entry-composer-close" }));
  assert.match(html, /^<button type="button" class="nl-sheet-close entry-composer-close" aria-label="Close edit entry">close<\/button>$/);
  const disabled = renderToStaticMarkup(React.createElement(SheetCloseWord, { label: "Close dialog", disabled: true, onClose: () => {} }));
  assert.match(disabled, /disabled=""/);
  assert.doesNotMatch(disabled, /<svg/);
});

test("the accent button: Done with nothing changed, the act once something has, disabled only when it cannot save", () => {
  const state = (options) => sheetPrimaryState({ newLook: true, ...options });
  assert.equal(state({ isDirty: true }), "act");
  // An entry with nothing changed: Done, which only closes.
  assert.equal(state({ disabled: true, isDirty: false }), "done");
  // Something that saves without a change (a receipt to confirm) still acts.
  assert.equal(state({ disabled: false, isDirty: false }), "act");
  // Changed but not savable, or a dialog that does not track changes
  // (a typed confirmation): disabled, with a reason.
  assert.equal(state({ disabled: true, isDirty: true }), "blocked");
  assert.equal(state({ disabled: true }), "blocked");
  assert.equal(state({ disabled: true, busy: true, isDirty: true }), "busy");
  // The old look is as it was: never Done.
  assert.equal(sheetPrimaryState({ newLook: false, disabled: true, isDirty: false }), "disabled");
  assert.equal(sheetPrimaryState({ newLook: false, busy: true }), "disabled");
  assert.equal(sheetPrimaryState({ newLook: false }), "act");
});

test("Done is a plain button that closes; a blocked button says why under it", () => {
  const done = renderToStaticMarkup(React.createElement(SheetPrimaryView, { state: "done", label: "Save", onDone: () => {} }));
  assert.equal(done, '<button type="button" class="lsd-primary dialog-primary is-done">Done</button>');
  const act = renderToStaticMarkup(React.createElement(SheetPrimaryView, { state: "act", label: "Save" }));
  assert.equal(act, '<button type="submit" class="lsd-primary dialog-primary">Save</button>');
  const blocked = renderToStaticMarkup(React.createElement(SheetPrimaryView, { state: "blocked", label: "Save", reasonId: "r1" }));
  assert.match(blocked, /<button type="submit" class="lsd-primary dialog-primary" disabled="" aria-describedby="r1">Save<\/button>/);
  assert.match(blocked, /<span id="r1" class="nl-sheet-blocked-reason">Fill in what is missing above to save\.<\/span>/);
  const busy = renderToStaticMarkup(React.createElement(SheetPrimaryView, { state: "busy", label: "Saving..." }));
  assert.match(busy, /class="lsd-primary dialog-primary is-busy" disabled=""/);
  assert.doesNotMatch(busy, /blocked-reason/);
});

test("every rule is scoped to the new look and keyed by a component, never a page", () => {
  const selectors = [...css.matchAll(/([^{}@]+)\{[^{}]*\}/g)].map(([, selector]) => selector.trim()).filter(Boolean);
  assert.ok(selectors.length > 30);
  for (const list of selectors) {
    for (const selector of splitSelectors(list)) {
      assert.match(selector, /^html\[data-new-look\]/, `${selector} is under the switch`);
      assert.doesNotMatch(selector, /\.(entries-panel-root|panel-splits|settings-page|ask-page|import-panel|shell\.is-new-look)\b/, `${selector} names a page`);
      // A descendant :has() makes the browser search the page on every change.
      assert.doesNotMatch(selector, /:has\(\s*[^>+~\s]/, `${selector} has no descendant :has()`);
    }
  }
});

test("no rounded corners, shadows or raw colours: square, flat and tokens only", () => {
  for (const [, value] of css.matchAll(/border-radius:\s*([^;]+);/g)) {
    // The grab handle's ends are the one round thing (the mock's own).
    assert.ok(value === "0" || value === "2px", `border-radius ${value}`);
  }
  assert.match(css, /\.sheet-drag-handle-bar\s*\{[^}]*border-radius:\s*2px/);
  for (const [, value] of css.matchAll(/box-shadow:\s*([^;]+);/g)) {
    assert.equal(value, "none");
  }
  // Colours are tokens; the only raw colours are the neutral scrims.
  const raw = [...css.matchAll(/(#[0-9a-f]{3,8}\b|rgba?\([^)]*\))/gi)].map(([colour]) => colour);
  assert.deepEqual(raw, ["rgba(18, 12, 8, 0.35)", "rgba(0, 0, 0, 0.55)"]);
  // Nothing animates a sheet in.
  assert.doesNotMatch(css, /transition:|@keyframes/);
});

test("one disabled look, readable in every preset, light and dark", () => {
  const disabled = css.match(/:is\(\.lsd-primary, \.dialog-primary\):disabled,[^{]*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(disabled, /background:\s*none/);
  assert.match(disabled, /color:\s*var\(--nl-soft\)/);
  assert.match(disabled, /opacity:\s*1/, "never faded, so it stays readable");
  for (const preset of loadPresets()) {
    const page = preset.rgb("--page");
    // --nl-soft is --muted: the disabled words on the page.
    assert.ok(contrast(preset.rgb("--muted"), page) >= 4.5, `${preset.id} disabled words ${contrast(preset.rgb("--muted"), page).toFixed(2)}:1`);
  }
});

test("the accent button, the words and the focus outline meet contrast in every preset", () => {
  for (const preset of loadPresets()) {
    const page = preset.rgb("--page");
    const fill = preset.rgb("--accent-strong");
    const on = preset.rgb("--on-strong-rgb");
    const label = (name, a, b, min) => assert.ok(contrast(a, b) >= min, `${preset.id} ${name} ${contrast(a, b).toFixed(2)}:1`);
    label("primary words on the accent", on, fill, 4.5);
    label("secondary words (sky ink) on the page", preset.rgb("--pastel-sky-ink"), page, 4.5);
    label("danger words (rose ink) on the page", preset.rgb("--pastel-rose-ink"), page, 4.5);
    // A focus outline is a mark, not text: 3:1 (WCAG 1.4.11).
    label("the focus outline on the page", fill, page, 3);
  }
  assert.match(css, /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--nl-gold-fill\)/);
});

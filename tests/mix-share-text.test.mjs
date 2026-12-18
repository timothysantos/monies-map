// Spending mix's ranked list and its donut bubbles say a sliver the same
// way: "<1%", never "0.0%" (2026-12-18 review).
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

import * as React from "react";

register("data:text/javascript," + encodeURIComponent(
  "export async function load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context); }"
));
globalThis.React = React;

const { mixShareText } = await import("../src/client/category-visuals.jsx");
const { shareText } = await import("../src/client/donut-bubbles-model.js");

test("a sliver reads <1% in the list as on its bubble; a real share keeps its tenth", () => {
  assert.equal(mixShareText(4, 1_000), "<1%");
  assert.equal(shareText(4 / 1_000), "<1%");
  assert.equal(mixShareText(1, 100_000), "<1%");
  assert.equal(mixShareText(384, 1_000), "38.4%");
  assert.equal(mixShareText(5, 1_000), "0.5%");
  assert.equal(mixShareText(0, 1_000), "0.0%");
  assert.equal(mixShareText(10, 0), "0.0%");
});

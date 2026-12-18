// The new look's styles for Imports and the checks (design.md "New look",
// "Imports and checks"): one shared load that a failure never breaks, and a
// stylesheet that can only apply with the switch on and only in tokens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement, Suspense, use } from "react";
import { prerenderToNodeStream } from "react-dom/static";

import {
  loadNewLookImportsStyles,
  resetNewLookImportsStyles,
  retryNewLookImportsStyles
} from "../src/client/new-look-switch.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const CSS = readFileSync(path.join(ROOT, "src/client/new-look-imports.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("every page and dialog that asks shares one load", async () => {
  resetNewLookImportsStyles();
  let loads = 0;
  const load = () => {
    loads += 1;
    return Promise.resolve("styles");
  };
  const first = loadNewLookImportsStyles(load);
  const second = loadNewLookImportsStyles(load);
  assert.equal(first, second);
  assert.equal(await first, "styles");
  await loadNewLookImportsStyles(load);
  assert.equal(loads, 1);
});

test("negative: a failed load never rejects, and is not tried again until a retry", async () => {
  resetNewLookImportsStyles();
  let loads = 0;
  const failing = () => {
    loads += 1;
    return Promise.reject(new Error("offline"));
  };
  assert.equal(await loadNewLookImportsStyles(failing), null);
  const after = loadNewLookImportsStyles(failing);
  // React's use() reads these and returns without waiting.
  assert.equal(after.status, "fulfilled");
  assert.equal(after.value, null);
  assert.equal(await after, null);
  assert.equal(loads, 1);
  retryNewLookImportsStyles();
  assert.equal(await loadNewLookImportsStyles(() => {
    loads += 1;
    return Promise.resolve("styles");
  }), "styles");
  assert.equal(loads, 2);
  // A retry never drops a load that worked.
  retryNewLookImportsStyles();
  assert.equal(await loadNewLookImportsStyles(failing), "styles");
  assert.equal(loads, 2);
  resetNewLookImportsStyles();
});

test("negative: a page waiting on styles that fail to load renders once in the old styles", async () => {
  resetNewLookImportsStyles();
  let loads = 0;
  const failing = () => {
    loads += 1;
    return Promise.reject(new Error("chunk 404"));
  };
  function Page() {
    use(loadNewLookImportsStyles(failing));
    return createElement("p", null, "page");
  }
  const tree = createElement(Suspense, { fallback: createElement("i", null, "wait") }, createElement(Page));
  let timer;
  const stalled = new Promise((resolve) => {
    timer = setTimeout(() => resolve("stalled"), 1500);
  });
  const rendered = (async () => {
    const { prelude } = await prerenderToNodeStream(tree);
    let html = "";
    for await (const chunk of prelude) html += chunk;
    return html;
  })();
  const result = await Promise.race([rendered, stalled]);
  clearTimeout(timer);
  assert.notEqual(result, "stalled", "the page kept waiting on a new load each render");
  assert.match(result, /page/);
  assert.equal(loads, 1);
  resetNewLookImportsStyles();
});

test("every rule applies only with the new look on (html[data-new-look])", () => {
  const selectors = [];
  // Selector lists before each block, outside @media wrappers.
  const pattern = /([^{}]+)\{/g;
  for (const match of CSS.matchAll(pattern)) {
    const selector = match[1].trim();
    if (!selector || selector.startsWith("@")) continue;
    selectors.push(selector);
  }
  assert.ok(selectors.length > 20);
  const unscoped = selectors.filter((selector) => {
    // Split the top-level selector list (commas outside :is(...)).
    const parts = [];
    let depth = 0;
    let current = "";
    for (const char of selector) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      if (char === "," && depth === 0) {
        parts.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    parts.push(current);
    return parts.some((part) => !part.trim().startsWith("html[data-new-look]"));
  });
  assert.deepEqual(unscoped, []);
});

test("negative: no raw colour, only the palette tokens", () => {
  assert.deepEqual(CSS.match(/#[0-9a-f]{3,8}\b|rgba?\(\s*\d/gi) ?? [], []);
});

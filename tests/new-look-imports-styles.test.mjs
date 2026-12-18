// The new look's styles for Imports and the checks (design.md "New look",
// "Imports and checks"): one shared load that a failure never breaks, and a
// stylesheet that can only apply with the switch on and only in tokens.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { loadNewLookImportsStyles, resetNewLookImportsStyles } from "../src/client/new-look-imports-styles.js";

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

test("negative: a failed load never rejects, and the next ask tries again", async () => {
  resetNewLookImportsStyles();
  let loads = 0;
  const failing = () => {
    loads += 1;
    return Promise.reject(new Error("offline"));
  };
  assert.equal(await loadNewLookImportsStyles(failing), null);
  assert.equal(await loadNewLookImportsStyles(() => {
    loads += 1;
    return Promise.resolve("styles");
  }), "styles");
  assert.equal(loads, 2);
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

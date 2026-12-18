// The new look's stylesheet asks only for files the app serves: a missing
// font file would be a failed request on every visit with the new look on.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

test("every file new-look.css names is in public/", () => {
  const css = readFileSync(path.join(ROOT, "src/client/new-look.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const local = [...css.matchAll(/url\(\s*["']?(\/[^"')]+)["']?\s*\)/g)].map((match) => match[1]);
  const missing = local.filter((file) => !existsSync(path.join(ROOT, "public", file)));
  assert.deepEqual(missing, []);
});

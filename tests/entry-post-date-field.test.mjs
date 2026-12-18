import assert from "node:assert/strict";
import test from "node:test";

import { showsPostDateField } from "../src/client/entry-helpers.js";

// The new-entry form leaves out Posted date (the bank's) for an entry typed
// by hand, shows it for a draft that carries one, and keeps it once shown, so
// clearing the date mid-edit never takes the field away.
test("Posted date: hidden for a hand-typed draft, shown for one that has it, and kept once cleared", () => {
  assert.equal(showsPostDateField(false, undefined), false);
  assert.equal(showsPostDateField(false, ""), false);
  assert.equal(showsPostDateField(false, "2026-12-03"), true);
  // Cleared after it showed: still shown.
  assert.equal(showsPostDateField(true, undefined), true);
  assert.equal(showsPostDateField(true, ""), true);
});

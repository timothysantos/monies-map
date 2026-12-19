// A lazy chunk that draws the moment it is in (src/client/loaded-module.js):
// React holds a Suspense boundary's content back 300 ms after its fallback
// shows, so a sheet whose inside was React.lazy waited about 300 ms on its
// first open even with the chunk loaded (View and scope, the category
// list; docs/audits/new-look-sheets.md). Once the module is in, nothing
// suspends; a failed load is forgotten so the next open tries again.
import assert from "node:assert/strict";
import test from "node:test";

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

globalThis.React = React;
const { moduleLoader } = await import("../src/client/loaded-module.js");

const h = React.createElement;
const sheetModule = { default: ({ name }) => h("p", null, `sheet for ${name}`) };

test("the chunk is fetched once, however often it is asked for", async () => {
  let calls = 0;
  const loader = moduleLoader(async () => { calls += 1; return sheetModule; });
  assert.equal(loader.peek(), null);
  const [first, second] = await Promise.all([loader.preload(), loader.preload()]);
  assert.equal(first, sheetModule);
  assert.equal(second, sheetModule);
  await loader.preload();
  assert.equal(calls, 1);
  assert.equal(loader.peek(), sheetModule);
});

test("a failed load is forgotten, so the next ask tries again", async () => {
  let calls = 0;
  const loader = moduleLoader(async () => {
    calls += 1;
    if (calls === 1) throw new Error("offline");
    return sheetModule;
  });
  await assert.rejects(loader.preload(), /offline/);
  assert.equal(loader.peek(), null);
  assert.equal(await loader.preload(), sheetModule);
  assert.equal(calls, 2);
});

test("Lazy suspends before the module is in and draws at once after, with no fallback", async () => {
  const loader = moduleLoader(async () => sheetModule);
  const tree = () => h(React.Suspense, { fallback: h("i", null, "waiting") }, h(loader.Lazy, { name: "view and scope" }));
  // Not loaded yet: React shows the fallback (the 300 ms hold starts here).
  assert.equal(renderToStaticMarkup(tree()), "<i>waiting</i>");
  await loader.preload();
  // A fresh lazy after the preload: the first render does not suspend.
  const warm = moduleLoader(async () => sheetModule);
  await warm.preload();
  assert.equal(
    renderToStaticMarkup(h(React.Suspense, { fallback: h("i", null, "waiting") }, h(warm.Lazy, { name: "view and scope" }))),
    "<p>sheet for view and scope</p>"
  );
});

test("useLoadedModule gives null while the chunk is on its way and the module once it is in", async () => {
  const loader = moduleLoader(async () => sheetModule);
  function Sheet() {
    const module = loader.useLoadedModule(true);
    return module ? h(module.default, { name: "category" }) : h("div", { "aria-busy": "true" });
  }
  assert.equal(renderToStaticMarkup(h(Sheet)), '<div aria-busy="true"></div>');
  await loader.preload();
  assert.equal(renderToStaticMarkup(h(Sheet)), "<p>sheet for category</p>");
});

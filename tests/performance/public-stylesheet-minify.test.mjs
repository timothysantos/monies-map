import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { Features } from "lightningcss";

import viteConfig, { contentHash, fingerprintIndexHtml, lightningcssTargets, minifyPublicStylesheet } from "../../vite.config.js";

// Vite 8's default build target (baseline-widely-available), as Vite passes
// it to the route CSS minifier.
const VITE_DEFAULT_CSS_TARGET = ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"];

test("Vite's default CSS target converts to lightningcss versions", () => {
  assert.deepEqual(lightningcssTargets(VITE_DEFAULT_CSS_TARGET), {
    chrome: 111 << 16,
    edge: 111 << 16,
    firefox: 114 << 16,
    safari: (16 << 16) | (4 << 8),
    ios_saf: (16 << 16) | (4 << 8)
  });
  assert.deepEqual(lightningcssTargets(["safari17", "safari16.4"]), { safari: (16 << 16) | (4 << 8) });
});

test("a CSS target lightningcss cannot take is refused instead of dropped", () => {
  assert.throws(() => lightningcssTargets(["es2020"]), /Unsupported CSS target "es2020"/);
  assert.throws(() => lightningcssTargets(["chrome111", "netscape4"]), /Unsupported CSS target "netscape4"/);
});

// Runs the plugin on a small stylesheet in a temporary output directory,
// with the CSS options Vite would pass to its own route CSS minifier.
async function minifyWithPlugin(css) {
  const outDir = await mkdtemp(path.join(tmpdir(), "monies-map-styles-"));
  try {
    await writeFile(path.join(outDir, "styles.css"), [
      "/* Kept out of the shipped file. */",
      ".panel {",
      "  color: #ff0000;",
      "  -webkit-appearance: none;",
      "  appearance: none;",
      "}",
      "",
      ".sheet-backdrop {",
      "  backdrop-filter: blur(4px);",
      "}",
      "",
      "@media (max-width: 760px) {",
      "  .panel {",
      "    padding: 0px 12px 0px 12px;",
      "  }",
      "}",
      ""
    ].join("\n"));
    const warnings = [];
    const plugin = minifyPublicStylesheet();
    assert.equal(plugin.apply, "build");
    plugin.configResolved({
      root: outDir,
      build: { outDir: ".", cssTarget: VITE_DEFAULT_CSS_TARGET },
      css,
      logger: { warn: (message) => warnings.push(message) }
    });
    await plugin.writeBundle();
    assert.deepEqual(warnings, []);
    return await readFile(path.join(outDir, "styles.css"), "utf8");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

test("the build minifies the copied styles.css in place with the prefixes the targets need", async () => {
  // With the app's own CSS options (shared with route CSS). Safari 16.4
  // needs -webkit-backdrop-filter; no target needs
  // -webkit-appearance (Safari takes appearance from 15.4).
  assert.equal(
    await minifyWithPlugin(viteConfig.css ?? {}),
    ".panel{color:red;appearance:none}.sheet-backdrop{-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px)}@media (width<=760px){.panel{padding:0 12px}}"
  );
});

test("styles.css takes the lightningcss options route CSS gets", async () => {
  // Vite spreads css.lightningcss into its route CSS minify call; the
  // plugin does the same, so an option set there reaches both.
  assert.equal(
    await minifyWithPlugin({ lightningcss: { exclude: Features.VendorPrefixes } }),
    ".panel{color:red;-webkit-appearance:none;appearance:none}.sheet-backdrop{backdrop-filter:blur(4px)}@media (width<=760px){.panel{padding:0 12px}}"
  );
});

test("the colour preset sheets are minified in place as well", async () => {
  const outDir = await mkdtemp(path.join(tmpdir(), "monies-map-palettes-"));
  try {
    await writeFile(path.join(outDir, "styles.css"), ".panel {\n  color: red;\n}\n");
    await mkdir(path.join(outDir, "palettes"));
    await writeFile(path.join(outDir, "palettes", "modern.css"), [
      "/* A preset. */",
      ':root[data-palette="modern"] {',
      "  --accent: #3730a3;",
      "  --paper-rgb: 255 255 255;",
      "}",
      ""
    ].join("\n"));
    const plugin = minifyPublicStylesheet();
    plugin.configResolved({
      root: outDir,
      build: { outDir: ".", cssTarget: VITE_DEFAULT_CSS_TARGET },
      css: viteConfig.css ?? {},
      logger: { warn: (message) => assert.fail(message) }
    });
    await plugin.writeBundle();
    assert.equal(await readFile(path.join(outDir, "palettes", "modern.css"), "utf8"), ":root[data-palette=modern]{--accent:#3730a3;--paper-rgb:255 255 255}");
    assert.equal(await readFile(path.join(outDir, "styles.css"), "utf8"), ".panel{color:red}");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

// /styles.css and the preset sheets kept their names and were revalidated on
// every visit; a full build also writes them under /assets/ (cached for a
// year by public/_headers) with their content in the name, and the built
// index.html links those.
const INDEX_HTML = [
  "<head>",
  '<link rel="stylesheet" href="/styles.css" />',
  "<script>",
  '  var PALETTE_DIR = "/palettes/";',
  "  document.write('<link rel=\"stylesheet\" href=\"' + PALETTE_DIR + sheet + '.css\" />');",
  "</script>",
  "</head>"
].join("\n");

async function buildWithIndex({ palette = ":root[data-palette=modern] {\n  --accent: #3730a3;\n}\n", html = INDEX_HTML } = {}) {
  const outDir = await mkdtemp(path.join(tmpdir(), "monies-map-fingerprint-"));
  await writeFile(path.join(outDir, "index.html"), html);
  await writeFile(path.join(outDir, "styles.css"), ".panel {\n  color: red;\n}\n");
  await mkdir(path.join(outDir, "palettes"));
  await writeFile(path.join(outDir, "palettes", "modern-dark.css"), palette);
  await writeFile(path.join(outDir, "palettes", "mono-light.css"), ":root[data-palette=mono] {\n  --accent: #111;\n}\n");
  const plugin = minifyPublicStylesheet();
  plugin.configResolved({
    root: outDir,
    build: { outDir: ".", cssTarget: VITE_DEFAULT_CSS_TARGET },
    css: {},
    logger: { warn: (message) => assert.fail(message) }
  });
  await plugin.writeBundle();
  return outDir;
}

test("a full build links fingerprinted copies of styles.css and the preset sheets, and keeps the plain ones", async () => {
  const outDir = await buildWithIndex();
  try {
    const html = await readFile(path.join(outDir, "index.html"), "utf8");
    const stylesHref = `/assets/styles-${contentHash(".panel{color:red}")}.css`;
    assert.match(stylesHref, /^\/assets\/styles-[A-Za-z0-9]{10}\.css$/);
    assert.ok(html.includes(`<link rel="stylesheet" href="${stylesHref}" />`), html);
    assert.equal(html.includes('href="/styles.css"'), false);
    assert.equal(await readFile(path.join(outDir, stylesHref), "utf8"), ".panel{color:red}");
    assert.equal(await readFile(path.join(outDir, "styles.css"), "utf8"), ".panel{color:red}", "the plain copy stays for a page opened before a deploy");

    const paletteDir = /var PALETTE_DIR = "(\/assets\/palettes-[A-Za-z0-9]{10}\/)";/.exec(html)?.[1];
    assert.ok(paletteDir, html);
    assert.deepEqual((await readdir(path.join(outDir, paletteDir))).sort(), ["modern-dark.css", "mono-light.css"]);
    assert.equal(await readFile(path.join(outDir, paletteDir, "modern-dark.css"), "utf8"), ":root[data-palette=modern]{--accent:#3730a3}");
    assert.equal(await readFile(path.join(outDir, "palettes", "modern-dark.css"), "utf8"), ":root[data-palette=modern]{--accent:#3730a3}");

    // A changed preset sheet moves every sheet to a new folder; an unchanged
    // build lands on the same names.
    const again = await buildWithIndex();
    const changed = await buildWithIndex({ palette: ":root[data-palette=modern] {\n  --accent: #3730a4;\n}\n" });
    try {
      assert.equal(await readFile(path.join(again, "index.html"), "utf8"), html);
      const changedHtml = await readFile(path.join(changed, "index.html"), "utf8");
      assert.ok(changedHtml.includes(`href="${stylesHref}"`), "styles.css did not change, so its name did not");
      assert.equal(changedHtml.includes(paletteDir), false);
    } finally {
      await rm(again, { recursive: true, force: true });
      await rm(changed, { recursive: true, force: true });
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test("a page that does not link the stylesheets as expected fails the build instead of shipping unfingerprinted", async () => {
  assert.throws(() => fingerprintIndexHtml("<head></head>", { stylesHref: "/assets/styles-x.css", paletteDir: "/assets/palettes-x/" }), /href="\/styles.css" once, found 0/);
  assert.throws(() => fingerprintIndexHtml(`${INDEX_HTML}${INDEX_HTML}`, { stylesHref: "/assets/styles-x.css", paletteDir: "/assets/palettes-x/" }), /found 2/);
  await assert.rejects(buildWithIndex({ html: '<link rel="stylesheet" href="/styles.css" />' }), /PALETTE_DIR/);
});

test("the shipped index.html holds the two lines the build rewrites", async () => {
  const html = await readFile(path.resolve(import.meta.dirname, "../../index.html"), "utf8");
  assert.doesNotThrow(() => fingerprintIndexHtml(html, { stylesHref: "/assets/styles-x.css", paletteDir: "/assets/palettes-x/" }));
});

test("public/_headers keeps /assets/ for a year, so the fingerprinted copies are not revalidated", async () => {
  const headers = await readFile(path.resolve(import.meta.dirname, "../../public/_headers"), "utf8");
  assert.match(headers, /\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  await access(path.resolve(import.meta.dirname, "../../public/styles.css"));
});

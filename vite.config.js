import { createHash } from "node:crypto";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { transform } from "lightningcss";

const apiOrigin = process.env.VITE_API_ORIGIN ?? "http://127.0.0.1:8787";

// Vite's esbuild-style CSS targets ("chrome111", "safari16.4") as
// lightningcss version numbers, as Vite converts them for route CSS.
const LIGHTNINGCSS_BROWSERS = { chrome: "chrome", edge: "edge", firefox: "firefox", safari: "safari", ios: "ios_saf", opera: "opera" };
export function lightningcssTargets(cssTarget) {
  const targets = {};
  for (const entry of [cssTarget].flat()) {
    const match = /^([a-z]+)(\d+)(?:\.(\d+))?$/.exec(entry);
    const browser = match && LIGHTNINGCSS_BROWSERS[match[1]];
    if (!browser) throw new Error(`Unsupported CSS target "${entry}"`);
    const version = (Number(match[2]) << 16) | (Number(match[3] ?? 0) << 8);
    if (!targets[browser] || version < targets[browser]) targets[browser] = version;
  }
  return targets;
}

// public/ is copied into the build as-is, so the first-screen stylesheet
// would ship unminified. Minify the copy with the minifier, options and
// browser targets Vite uses for route CSS; it keeps its /styles.css URL.
// The colour preset sheets (public/palettes/*.css) are minified the same way.
// For those targets lightningcss adds the prefixes Safari 16.4 needs
// (-webkit-backdrop-filter, unprefixed only from Safari 18) and drops ones
// no target needs, exactly as it does for route CSS.
export function minifyPublicStylesheet() {
  let config;
  return {
    name: "monies-map:minify-public-stylesheet",
    apply: "build",
    configResolved(resolved) {
      config = resolved;
    },
    async writeBundle() {
      const outDir = path.resolve(config.root, config.build.outDir);
      const minified = new Map();
      const palettes = (await readdir(path.join(outDir, "palettes")).catch(() => []))
        .filter((name) => name.endsWith(".css"))
        .map((name) => path.join("palettes", name));
      for (const name of ["styles.css", ...palettes]) {
        const file = path.join(outDir, name);
        const { code, warnings } = transform({
          ...config.css.lightningcss,
          filename: name,
          code: await readFile(file),
          minify: true,
          targets: lightningcssTargets(config.build.cssTarget)
        });
        for (const warning of warnings) config.logger.warn(`[${name} minify] ${warning.message}`);
        await writeFile(file, code);
        minified.set(name, code);
      }
      await fingerprintPublicStylesheets(outDir, minified);
    }
  };
}

// /styles.css and /palettes/*.css keep their names, so a browser had to
// revalidate them (a round trip before the first paint) on every visit. The
// build also writes them under /assets/, which public/_headers caches for a
// year, with their content in the name: styles-<hash>.css and
// palettes-<hash>/<sheet>.css (one hash over every preset sheet). The built
// index.html links those; the plain copies stay for a page opened before a
// deploy. colour-presets.js reads the palette folder the page set
// (window.__MONIES_MAP_PALETTE_DIR__).
export function contentHash(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("base64url").replace(/[-_]/g, "").slice(0, 10);
}

const STYLES_LINK = 'href="/styles.css"';
const PALETTE_DIR_LINE = 'var PALETTE_DIR = "/palettes/";';

export function fingerprintIndexHtml(html, { stylesHref, paletteDir }) {
  for (const marker of [STYLES_LINK, PALETTE_DIR_LINE]) {
    const count = html.split(marker).length - 1;
    if (count !== 1) throw new Error(`index.html should hold ${marker} once, found ${count}; the stylesheets were not fingerprinted.`);
  }
  return html
    .replace(STYLES_LINK, `href="${stylesHref}"`)
    .replace(PALETTE_DIR_LINE, `var PALETTE_DIR = ${JSON.stringify(paletteDir)};`);
}

async function fingerprintPublicStylesheets(outDir, minified) {
  const indexPath = path.join(outDir, "index.html");
  // Only a full build has a page to point at the copies.
  if (!(await access(indexPath).then(() => true, () => false))) return;
  const styles = minified.get("styles.css");
  const stylesHref = `/assets/styles-${contentHash(styles)}.css`;
  await mkdir(path.join(outDir, "assets"), { recursive: true });
  await writeFile(path.join(outDir, stylesHref), styles);
  const sheets = [...minified.keys()].filter((name) => name.startsWith("palettes")).sort();
  const paletteDir = `/assets/palettes-${contentHash(...sheets.flatMap((name) => [name, minified.get(name)]))}/`;
  await mkdir(path.join(outDir, paletteDir), { recursive: true });
  for (const name of sheets) {
    await writeFile(path.join(outDir, paletteDir, path.basename(name)), minified.get(name));
  }
  await writeFile(indexPath, fingerprintIndexHtml(await readFile(indexPath, "utf8"), { stylesHref, paletteDir }));
}

export default defineConfig(({ command }) => ({
  plugins: [react(), minifyPublicStylesheet()],
  // React Router's package exports always resolve to its development build,
  // which only drops its dev warnings at runtime. The build uses its own
  // production build instead: smaller on the first screen, same behaviour.
  resolve: command === "build"
    ? {
        alias: [
          { find: /^react-router$/, replacement: path.resolve("node_modules/react-router/dist/production/index.mjs") },
          { find: /^react-router\/dom$/, replacement: path.resolve("node_modules/react-router/dist/production/dom-export.mjs") }
        ]
      }
    : undefined,
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": apiOrigin
    }
  },
  build: {
    outDir: "dist",
    manifest: true
  }
}));

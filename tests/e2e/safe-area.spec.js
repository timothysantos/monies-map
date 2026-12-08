import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

import { reseedDemo } from "./helpers";

// The notch and the home indicator (design.md "Safe areas"). index.html asks
// for the whole screen (viewport-fit=cover), so a notched iPhone reports real
// env(safe-area-inset-*) values, and every bottom bar, floating button and
// sheet bar adds them to its own gap. Chromium normally reports 0; here the
// DevTools protocol sets an iPhone's insets: the home indicator in portrait
// (34 px, a home-screen app or Safari with its bar hidden), and the notch on
// both sides in landscape (59 px, plus 21 px at the bottom).

const PORTRAIT = { viewport: { width: 390, height: 844 }, insets: { top: 0, bottom: 34, left: 0, right: 0 } };
const LANDSCAPE = { viewport: { width: 852, height: 393 }, insets: { top: 0, bottom: 21, left: 59, right: 59 } };
const PAGES = ["/entries?view=person-tim&month=2026-04", "/splits?view=person-tim&month=2026-04", "/ask?view=person-tim&month=2026-04", "/summary?view=person-tim&month=2026-04"];

async function withInsets(page, { viewport, insets }) {
  await page.setViewportSize(viewport);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
}

// Controls on screen that reach into a side strip, or fixed controls that
// reach into the bottom strip (content that scrolls may pass under it).
function controlsInInsets(page, insets) {
  return page.evaluate((insets) => {
    const out = [];
    for (const element of document.querySelectorAll('button, a[href], input, textarea, [role="tab"], [role="button"]')) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) continue;
      if (getComputedStyle(element).visibility === "hidden" || element.closest('[aria-hidden="true"], [inert]')) continue;
      let fixed = false;
      for (let node = element; node; node = node.parentElement) {
        if (getComputedStyle(node).position === "fixed") { fixed = true; break; }
      }
      const intoSide = (insets.left && box.left < insets.left - 0.5) || (insets.right && box.right > innerWidth - insets.right + 0.5);
      const intoBottom = fixed && insets.bottom && box.bottom > innerHeight - insets.bottom + 0.5;
      if (intoSide || intoBottom) {
        const name = (element.getAttribute("aria-label") || element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30);
        out.push(`${element.tagName.toLowerCase()} "${name}" (left ${Math.round(box.left)}, right gap ${Math.round(innerWidth - box.right)}, bottom gap ${Math.round(innerHeight - box.bottom)})`);
      }
    }
    return out;
  }, insets);
}

test("index.html asks for the whole screen, so a notched iPhone reports its safe areas", () => {
  const html = readFileSync("index.html", "utf8");
  const viewport = html.match(/<meta name="viewport" content="([^"]+)"/)?.[1] ?? "";
  expect(viewport).toContain("viewport-fit=cover");
  // Never block the person's own zoom.
  expect(viewport).not.toMatch(/user-scalable=no|maximum-scale=1(\.0)?\b/);
});

test.describe("safe areas on a notched iPhone", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.goto("/");
    await reseedDemo(page);
  });

  test("portrait: the tab bar and every floating control stay above the home indicator", async ({ page }) => {
    await withInsets(page, PORTRAIT);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator("main, .ask-page").first()).toBeVisible({ timeout: 60_000 });
      await page.waitForTimeout(500);
      expect(await controlsInInsets(page, PORTRAIT.insets), path).toEqual([]);
    }
    // The tab bar keeps its own 10 px above the indicator.
    await page.goto(PAGES[0]);
    const tabs = page.getByRole("link", { name: "Entries" }).last();
    await expect(tabs).toBeVisible({ timeout: 60_000 });
    const gap = await page.evaluate(() => {
      const bar = [...document.querySelectorAll("a")].find((link) => link.textContent.trim() === "Entries" && link.getBoundingClientRect().bottom > innerHeight / 2);
      let node = bar;
      while (node && getComputedStyle(node).position !== "fixed") node = node.parentElement;
      return node ? innerHeight - node.getBoundingClientRect().bottom : null;
    });
    expect(gap).toBeGreaterThanOrEqual(34 + 10 - 1);
  });

  test("landscape: nothing to tap sits under the notch on either side", async ({ page }) => {
    await withInsets(page, LANDSCAPE);
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator("main, .ask-page").first()).toBeVisible({ timeout: 60_000 });
      await page.waitForTimeout(500);
      expect(await controlsInInsets(page, LANDSCAPE.insets), path).toEqual([]);
    }
  });

  test("negative: with no insets (a desktop, an older iPhone) nothing moves from where it was", async ({ page }) => {
    await page.setViewportSize(PORTRAIT.viewport);
    await page.goto(PAGES[0]);
    await expect(page.getByRole("link", { name: "Entries" }).last()).toBeVisible({ timeout: 60_000 });
    const gap = await page.evaluate(() => {
      const bar = [...document.querySelectorAll("a")].find((link) => link.textContent.trim() === "Entries" && link.getBoundingClientRect().bottom > innerHeight / 2);
      let node = bar;
      while (node && getComputedStyle(node).position !== "fixed") node = node.parentElement;
      return node ? innerHeight - node.getBoundingClientRect().bottom : null;
    });
    expect(gap).toBe(10);
    expect(await page.evaluate(() => getComputedStyle(document.body).paddingLeft)).toBe("0px");
  });
});

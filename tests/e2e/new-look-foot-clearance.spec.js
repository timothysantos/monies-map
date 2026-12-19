import { copyFile, mkdir } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { fakeKeyboard, setKeyboard } from "./fit-check";
import { STRESS, seedStressHousehold } from "./fit-stress-fixture";
import { postJson } from "./helpers";

// The new look's foot clearance (design.md "New look", "Foot and edges"):
// with Settings' "Try the new look" on, on every page and its main open
// states, at three phone sizes with an iPhone's status bar and home bar
// (the safe areas, emulated), in light and dark, with the heavy household.
// At the top, in the middle and at the bottom of each page:
//   (a) the last row or control is wholly in sight above the foot (the ask
//       field and the word bar) and anything floating over it;
//   (b) nothing fixed or stuck (an action bar, the +, add expense, the
//       scroll shortcut) overlaps the foot, the status bar, a screen edge
//       or another fixed thing, and nothing small that floats draws over a
//       row's words or controls (only an opaque band the full width of the
//       screen may hide the page under it). The one exception is a page's
//       round add button (Entries' +, Splits' add expense): it floats alone
//       with no band behind it (owner report, 2026-12-19), so a row passes
//       under it while the page scrolls, and (a) proves that at the end of
//       the page nothing is left under it;
//   (c) nothing draws under the status bar: a stuck day header sits below
//       it, and the page scrolls under an opaque band there.
// Every problem of a run is collected and reported together.

const NEW_LOOK_KEY = "monies.newLook.v1";
// The phone sizes of the fit check, each with the safe areas of a phone of
// that size (a notch phone's status bar and home bar; an SE's status bar).
const PHONES = [
  { width: 320, height: 568, safe: { top: 20, bottom: 0 }, keyboard: 260 },
  { width: 375, height: 557, safe: { top: 20, bottom: 0 }, keyboard: 291 },
  { width: 390, height: 844, safe: { top: 47, bottom: 34 }, keyboard: 336 }
];
const SCHEMES = ["light", "dark"];
const THIS_MONTH = STRESS.month;
const addMonths = (month, count) => {
  const [year, value] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, value - 1 + count, 1));
  return date.toISOString().slice(0, 7);
};
const LAST_MONTH = addMonths(THIS_MONTH, -1);
const OCBC_360 = new URL("../fixtures/ocbc-activity/TransactionHistory_20260628140517-ocbc-360-sanitized.csv", import.meta.url);

test.use({ hasTouch: true });

// --- Seeding -----------------------------------------------------------------

async function seedHousehold(page) {
  await seedStressHousehold(page);
  // Two entries left in Other: Home has cards waiting.
  for (let index = 0; index < 2; index += 1) {
    await postJson(page, "/api/entries/create", {
      date: `${THIS_MONTH}-0${index + 1}`, description: "October groceries", accountName: "UOB One", categoryName: "Other",
      amountMinor: 1_200 + index, entryType: "expense", ownershipType: "direct", ownerName: STRESS.joyce
    });
  }
  // Okaeri: older splits settled up last month (Splits' history), then
  // newer open ones.
  const okaeri = await postJson(page, "/api/splits/groups/create", { name: "Okaeri", currency: "SGD", expenseSource: "mixed" });
  const shared = (description, date, amountMinor) => postJson(page, "/api/splits/expenses/create", {
    groupId: okaeri.groupId, date, description, categoryName: "Food & Drinks", payerPersonName: STRESS.tim,
    amountMinor, splitAmountMinor: amountMinor / 2, currency: "SGD", paymentMethod: "cash", paymentStatus: "recorded"
  });
  for (let index = 0; index < 5; index += 1) await shared(`Okaeri dinner ${index + 1}`, `${LAST_MONTH}-0${index + 2}`, 10_000 + index * 2_000);
  const checkpoint = await postJson(page, "/api/splits/checkpoints/create", { viewerPersonId: "person-tim", date: `${LAST_MONTH}-20`, currency: "SGD" });
  const transfer = await postJson(page, "/api/entries/create", {
    date: `${LAST_MONTH}-21`, description: "Okaeri settle-up", accountName: "UOB One", categoryName: "Transfer",
    amountMinor: checkpoint.amountMinor, entryType: "transfer", transferDirection: "in", ownershipType: "direct", ownerName: STRESS.tim
  });
  await postJson(page, "/api/splits/checkpoints/match", { checkpointId: checkpoint.checkpointId, transactionId: transfer.entryId });
  for (let index = 0; index < 5; index += 1) await shared(`Okaeri lunch ${index + 1}`, `${THIS_MONTH}-0${index + 1}`, 3_000 + index * 500);
  // The long group has many splits, so Splits is long enough to scroll.
  const groups = (await (await page.request.get("/api/trip-events?with=split-groups")).json()).splitGroups;
  const group = groups.find((item) => item.name === STRESS.group);
  for (let index = 0; index < 14; index += 1) {
    await postJson(page, "/api/splits/expenses/create", {
      groupId: group.id, date: `${THIS_MONTH}-0${1 + (index % 9)}`, description: `${STRESS.longShop.slice(0, 34)} ${index + 1}`,
      categoryName: "Food & Drinks", payerPersonName: STRESS.tim, amountMinor: 12_345 + index, note: "", splitBasisPoints: 5000, splitAmountMinor: 6_172
    });
  }
  // This month in progress: salaries, a plan and its funding.
  for (const offset of [-4, -3, -2, -1]) {
    const month = addMonths(THIS_MONTH, offset);
    await postJson(page, "/api/entries/create", { date: `${month}-25`, description: "SALARY HARBOURLINE LOGISTICS PTE LTD", accountName: "UOB One", categoryName: "Salary", amountMinor: 600_000, entryType: "income", ownershipType: "direct", ownerName: STRESS.tim });
    await postJson(page, "/api/entries/create", { date: `${month}-14`, description: "NETFLIX.COM 866-579-7172", accountName: "Citi Rewards", categoryName: "Entertainment", entryType: "expense", ownershipType: "direct", ownerName: STRESS.joyce, amountMinor: 1998 });
  }
  const planRow = (month, fields) => postJson(page, "/api/month-plan/save", { month, note: "", ownershipType: "direct", ownerName: STRESS.tim, planDate: null, accountName: null, ...fields });
  for (const month of [THIS_MONTH, LAST_MONTH]) {
    await planRow(month, { rowId: `foot-rent-${month}`, sectionKey: "planned_items", categoryName: "Home", label: "Rent", planDate: `${month}-01`, accountName: "UOB One", plannedMinor: 200_000 });
    await planRow(month, { rowId: `foot-groceries-${month}`, sectionKey: "budget_buckets", categoryName: "Groceries", label: "Groceries", plannedMinor: 60_000 });
    await planRow(month, { rowId: `foot-long-${month}`, sectionKey: "budget_buckets", categoryName: "Kids' enrichment classes and weekend tuition", label: "Kids' enrichment classes and weekend tuition", plannedMinor: 12_345_600 });
    await postJson(page, "/api/month-plan/funding", { month, viewId: "household", basis: "typed", amountMinor: 1_000_000, scope: "direct_plus_shared" });
  }
  const tripEvents = (await (await page.request.get("/api/trip-events")).json()).tripEvents ?? [];
  return { group, okaeriId: okaeri.groupId, trip: tripEvents.find((trip) => trip.name === STRESS.trip) };
}

// --- The audit, in the page --------------------------------------------------

function auditInPage({ state, keyboard }) {
  const problems = [];
  const width = window.innerWidth;
  const height = typeof window.__fitLayoutHeight === "function" ? window.__fitLayoutHeight() : window.innerHeight;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;left:0;top:env(safe-area-inset-top,0px);height:env(safe-area-inset-bottom,0px);width:1px;visibility:hidden;pointer-events:none";
  document.body.append(probe);
  const safeTop = probe.getBoundingClientRect().top;
  const safeBottom = probe.getBoundingClientRect().height;
  probe.remove();

  const describe = (element) => {
    if (!element || element === document.body) return "body";
    const tag = element.tagName.toLowerCase();
    const cls = typeof element.className === "string" && element.className.trim() ? `.${element.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
    const name = (element.getAttribute("aria-label") || element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 28);
    return `${tag}${cls}${name ? ` "${name}"` : ""}`;
  };
  const say = (text) => problems.push(`${state}: ${text}`);
  // The add button floats alone (owner report, 2026-12-19): no opaque band
  // above the foot for it, and nothing floats over the list beside it.
  if (document.querySelector(".nl-shelf")) say("an opaque shelf band is drawn above the foot");
  if (document.querySelector("html[data-new-look] body > .splits-group-bar")) say("Splits' group bar floats over the list");
  const round = (value) => Math.round(value);
  const shown = (element) => {
    if (element.closest('[aria-hidden="true"], [inert]') && !element.matches(".nl-band")) return false;
    if (element.checkVisibility && !element.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) return false;
    const box = element.getBoundingClientRect();
    return box.width > 2 && box.height > 2;
  };
  const intersects = (a, b, slack = 1) => a.left < b.right - slack && b.left < a.right - slack && a.top < b.bottom - slack && b.top < a.bottom - slack;
  const onScreen = (box) => box.right > 0 && box.left < width && box.bottom > 0 && box.top < height;

  // Everything fixed or sticky, once.
  const positioned = new Map();
  for (const element of document.body.querySelectorAll("*")) {
    const position = getComputedStyle(element).position;
    if (position === "fixed" || position === "sticky") positioned.set(element, position);
  }
  const positionedAncestor = (element) => {
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      if (positioned.has(node)) return node;
    }
    return null;
  };
  const isLayer = (box) => box.width >= width * 0.9 && box.height >= height * 0.6;
  // An opaque band the full width of the screen: the foot, the status bar's
  // band, a stuck day header. Content may pass under it.
  const isBand = (element, box) => {
    if (element.matches(".nl-foot, .nl-band")) return true;
    if (box.width < width * 0.9) return false;
    const colour = getComputedStyle(element).backgroundColor;
    const alpha = colour.startsWith("rgba") ? Number(colour.split(",")[3].replace(")", "")) : colour === "transparent" ? 0 : 1;
    return alpha >= 0.95;
  };

  const modals = [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].filter(shown);
  const modal = modals.at(-1) ?? null;
  const foot = document.querySelector(".nl-foot");
  const footBox = foot && shown(foot) ? foot.getBoundingClientRect() : null;
  // The foot is under an open sheet when the sheet is drawn over its middle.
  const footInSight = footBox && (() => {
    const hit = document.elementFromPoint(footBox.left + footBox.width / 2, footBox.top + Math.min(20, footBox.height / 2));
    return Boolean(hit && foot.contains(hit));
  })();

  // What floats: top-level fixed things and stuck sticky things, shown and
  // at least partly on screen.
  const floating = [];
  for (const [element, position] of positioned) {
    if (!shown(element)) continue;
    const parent = element.parentElement ? positionedAncestor(element.parentElement) : null;
    if (position === "fixed" && parent && positioned.get(parent) === "fixed") continue;
    const box = element.getBoundingClientRect();
    if (!onScreen(box)) continue;
    if (position === "sticky") {
      const style = getComputedStyle(element);
      const top = parseFloat(style.top);
      const bottom = parseFloat(style.bottom);
      const stuckTop = !Number.isNaN(top) && Math.abs(box.top - top) <= 1.5 && window.scrollY > 0;
      const stuckBottom = !Number.isNaN(bottom) && Math.abs(height - box.bottom - bottom) <= 1.5;
      if (!stuckTop && !stuckBottom) continue;
      // Sticky inside a sheet's own scroller: the sheet's business.
      if (modal && modal.contains(element)) continue;
    }
    if (modal && !modal.contains(element) && !element.contains(modal) && !footInSight) {
      // Behind an open sheet's scrim.
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (hit && !element.contains(hit)) continue;
    }
    // A stuck day header is part of its list: an opaque band of its own
    // (entries-route.css, splits-activity-list.css).
    floating.push({ element, box, position, band: position === "sticky" || isBand(element, box), layer: isLayer(box) });
  }

  for (const item of floating) {
    if (item.layer) continue;
    const { element, box } = item;
    const name = describe(element);
    if (!element.matches(".nl-band") && box.top < safeTop - 0.5) say(`${name} is under the status bar (top ${round(box.top)} < ${round(safeTop)})`);
    if (box.left < -0.5 || box.right > width + 0.5) say(`${name} is cut off by the screen's side (${round(box.left)}–${round(box.right)} of ${width})`);
    // Its words too: a label wider than its button runs off the screen.
    const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      // Drawn words, even those hidden from screen readers (a label the
      // button's name already says).
      if (!node.textContent.trim() || !node.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      // Words a box clips (an ellipsis) do not draw past it.
      let clipped = false;
      for (let box = node.parentElement; box && box !== element.parentElement; box = box.parentElement) {
        if (getComputedStyle(box).overflowX !== "visible") clipped = true;
      }
      if (clipped) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      if (text.width > 2 && (text.left < -0.5 || text.right > width + 0.5)) {
        say(`${name}'s words "${node.textContent.trim().slice(0, 20)}" run off the screen's side (${round(text.left)}–${round(text.right)} of ${width})`);
        break;
      }
      // Or out of its own button, over whatever is beside it.
      if (text.width > 2 && (text.left < box.left - 1 || text.right > box.right + 1)) {
        say(`${name}'s words "${node.textContent.trim().slice(0, 20)}" run out of it (${round(text.left)}–${round(text.right)}, its box ${round(box.left)}–${round(box.right)})`);
        break;
      }
    }
    if (box.bottom > height + 0.5) say(`${name} runs off the bottom of the screen (${round(box.bottom)} > ${height})`);
    if (!element.matches(".nl-foot") && footInSight && intersects(box, footBox) && !element.contains(foot) && !foot.contains(element)) {
      say(`${name} overlaps the foot (its bottom ${round(box.bottom)}, the foot's top ${round(footBox.top)})`);
    }
  }
  // Two floating things on top of each other (bands may meet a band).
  const small = floating.filter((item) => !item.layer && !item.element.matches(".nl-foot"));
  for (let first = 0; first < small.length; first += 1) {
    for (let second = first + 1; second < small.length; second += 1) {
      const a = small[first];
      const b = small[second];
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
      if (a.band && b.band) continue;
      if (intersects(a.box, b.box)) say(`${describe(a.element)} overlaps ${describe(b.element)}`);
    }
  }

  // Content: words (each line of a text node) and controls, outside
  // anything fixed or sticky.
  const root = modal ?? document.querySelector(".shell.is-new-look") ?? document.body;
  const boxes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  for (let element = walker.currentNode; element; element = walker.nextNode()) {
    if (!(element instanceof HTMLElement) || element === root) continue;
    // On the page, what floats is not content (a page that is itself a
    // fixed layer, like Ask's, is); in a sheet, all of it is.
    if (!modal && positionedAncestor(element) && !isLayer(positionedAncestor(element).getBoundingClientRect())) continue;
    if (foot && foot.contains(element)) continue;
    const control = element.matches("button, a[href], input:not([type=hidden]), select, textarea, [role='button'], [role='tab'], [role='switch']");
    let hasText = false;
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) {
        hasText = true;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width > 2 && rect.height > 2) boxes.push({ element, box: rect });
        }
      }
    }
    if (control && !hasText && shown(element)) boxes.push({ element, box: element.getBoundingClientRect() });
  }
  const visible = boxes.filter(({ element, box }) => onScreen(box) && shown(element));
  // Inside something fixed or sticky (or the foot): what floats over a row.
  const floatingAt = (node) => (foot && foot.contains(node) ? foot : positionedAncestor(node));

  // (b) Nothing small that floats is drawn over content that shows: under
  // it there is the content, with no opaque band between.
  const bands = floating.filter((item) => item.band).map((item) => item.element);
  const sample = (rect) => {
    const xs = [rect.left + 2, rect.left + rect.width / 2, rect.right - 2];
    const ys = [rect.top + rect.height / 2];
    return xs.flatMap((x) => ys.map((y) => [x, y])).filter(([x, y]) => x >= 0 && x < width && y >= 0 && y < height);
  };
  const reported = new Set();
  for (const item of small) {
    if (item.band || item.element.matches(".scroll-direction-fab, .entries-fab, .nl-band")) continue;
    for (const { element, box } of visible) {
      if (item.element.contains(element) || !intersects(item.box, box, 0.5)) continue;
      const overlap = { left: Math.max(item.box.left, box.left), right: Math.min(item.box.right, box.right), top: Math.max(item.box.top, box.top), bottom: Math.min(item.box.bottom, box.bottom) };
      overlap.width = overlap.right - overlap.left;
      overlap.height = overlap.bottom - overlap.top;
      for (const [x, y] of sample(overlap)) {
        const stack = document.elementsFromPoint(x, y);
        const over = stack.findIndex((node) => item.element.contains(node));
        const under = stack.findIndex((node) => element.contains(node) || node === element);
        if (over === -1 || under === -1 || under < over) continue;
        const hidden = stack.slice(over + 1, under).some((node) => bands.some((band) => band.contains(node)));
        const key = `${describe(item.element)}|${describe(element)}`;
        if (!hidden && !reported.has(key)) {
          reported.add(key);
          say(`${describe(item.element)} is drawn over ${describe(element)}`);
        }
        break;
      }
    }
  }

  // (c) Nothing shows under the status bar: what is drawn there is an
  // opaque band, a sheet's scrim or the Ask layer, never the page's words.
  if (safeTop > 0) {
    for (const { element, box } of visible) {
      if (box.top >= safeTop - 0.5 || box.bottom <= 0) continue;
      const y = Math.max(0, box.top + 1);
      const hit = document.elementFromPoint(Math.min(width - 1, Math.max(0, box.left + box.width / 2)), Math.min(y, safeTop - 1));
      if (hit && (element.contains(hit) || hit === element)) {
        say(`${describe(element)} draws under the status bar (top ${round(box.top)})`);
        break;
      }
    }
  }

  // (a) At the bottom of the page (or of the sheet), the last content is
  // wholly in sight: nothing at all is drawn over it.
  const scrollEnd = modal ? true : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
  if (scrollEnd && !keyboard && visible.length) {
    // Words behind a full-screen layer (Ask's page over the shell's title)
    // are not the page's last content.
    const drawn = visible.filter(({ element, box }) => {
      const hit = document.elementFromPoint(Math.min(width - 1, box.left + box.width / 2), Math.min(height - 1, Math.max(0, box.top + box.height / 2)));
      if (!hit || element.contains(hit) || hit.contains(element)) return true;
      const over = floatingAt(hit);
      return Boolean(over && !isLayer(over.getBoundingClientRect()));
    });
    if (!drawn.length) return { problems, safeTop, safeBottom };
    const last = drawn.reduce((low, item) => (item.box.bottom > low.box.bottom ? item : low));
    const { element, box } = last;
    const covering = new Set();
    // Just inside its corners: a hairline that meets the row is no cover.
    const inset = Math.min(4, box.width / 4, box.height / 4);
    for (const [x, y] of [[box.left + inset, box.top + inset], [box.left + box.width / 2, box.bottom - inset], [box.right - inset, box.top + inset], [box.right - inset, box.bottom - inset], [box.left + inset, box.bottom - inset]]) {
      if (x < 0 || x >= width || y < 0) continue;
      if (y >= height) {
        covering.add("the bottom of the screen");
        continue;
      }
      const hit = document.elementFromPoint(x, y);
      if (!hit || element.contains(hit) || hit.contains(element)) continue;
      const over = floatingAt(hit);
      if (over) covering.add(describe(over));
    }
    if (covering.size) say(`the last content ${describe(element)} (bottom ${round(box.bottom)}) is under ${[...covering].join(", ")}`);
  }
  return { problems, safeTop, safeBottom };
}

// --- Driving ------------------------------------------------------------------

async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.waitForTimeout(350);
}

async function scrollPage(page, where) {
  await page.evaluate((to) => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const y = to === "top" ? 0 : to === "middle" ? Math.round(max / 2) : max;
    window.scrollTo({ top: y, behavior: "instant" });
  }, where);
  await settle(page);
  // Lazy rows may grow the page once the end is in sight.
  if (where === "bottom") {
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await settle(page);
  }
}

async function scrollSheets(page) {
  await page.evaluate(() => {
    const modal = [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].at(-1);
    if (!modal) return;
    for (const element of [modal, ...modal.querySelectorAll("*")]) {
      const style = getComputedStyle(element);
      if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1) element.scrollTop = element.scrollHeight;
    }
  });
  await settle(page);
}

function auditor(page, phone, problems) {
  return async function audit(state, { sheet = false, keyboard = false, scroll = ["top", "middle", "bottom"] } = {}) {
    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      const positions = sheet || keyboard ? ["here"] : scroll;
      for (const where of positions) {
        if (where !== "here") await scrollPage(page, where);
        if (sheet && !keyboard) await scrollSheets(page);
        if (where === "here") await settle(page);
        const label = `${phone.width}x${phone.height} ${scheme} ${state}${where === "here" ? "" : ` (${where})`}`;
        const result = await page.evaluate(auditInPage, { state: label, keyboard });
        // NL_FOOT_SHOTS=<dir> keeps a picture of every state looked at.
        if (process.env.NL_FOOT_SHOTS && (!process.env.NL_FOOT_SCHEME || process.env.NL_FOOT_SCHEME === scheme)) {
          await page.screenshot({ path: `${process.env.NL_FOOT_SHOTS}/${phone.width}x${phone.height}-${scheme}-${state.replace(/[^a-z0-9]+/gi, "-")}-${where}.png` });
        }
        problems.push(...result.problems);
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
  };
}

async function open(page, url, ready) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await expect.poll(() => page.evaluate(() => window.__MONIES_MAP_ROUTE_WORK__?.usable ?? false), { timeout: 60_000 }).toBe(true);
  if (ready) await expect(page.locator(ready).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".nl-foot")).toBeVisible();
  await settle(page);
}

// A state the run could not reach is reported, not skipped silently.
async function reach(page, problems, label, step) {
  try {
    await step();
    return true;
  } catch (error) {
    await page.screenshot({ path: test.info().outputPath(`unreached-${label.replace(/[^a-z]+/gi, "-")}.png`) }).catch(() => {});
    problems.push(`${label}: could not open this state (${String(error.message).split("\n")[0]})`);
    return false;
  }
}

for (const phone of PHONES) {
  test(`every new-look page clears the foot, the status bar and the screen's edges at ${phone.width}x${phone.height}`, async ({ page }, testInfo) => {
    test.setTimeout(900_000);
    await fakeKeyboard(page);
    await page.addInitScript((key) => {
      window.localStorage.setItem("monies-map:money-totals-visible", "true");
      window.localStorage.setItem(key, "on");
    }, NEW_LOOK_KEY);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: phone.safe.top, bottom: phone.safe.bottom, left: 0, right: 0 } });
    await page.setViewportSize({ width: phone.width, height: phone.height });
    const { group, okaeriId, trip } = await seedHousehold(page);
    const problems = [];
    const audit = auditor(page, phone, problems);
    const view = `view=household&month=${THIS_MONTH}`;

    // Home: cards waiting, folded, idle.
    await open(page, "/summary", ".nl-home");
    if (await reach(page, problems, "home cards", () => expect(page.locator(".nl-card")).toBeVisible({ timeout: 30_000 }))) {
      await audit("home, cards waiting");
      await page.locator("[data-card-action='later']").click();
      await expect(page.locator(".nl-folded")).toBeVisible();
      await audit("home, folded");
      await page.locator(".nl-folded").click();
      await page.locator(".nl-card-yes-button").click();
      await expect(page.locator(".nl-card")).toHaveCount(0, { timeout: 30_000 });
    }
    await audit("home, idle");

    // Subscriptions and bills (Home's sheet).
    await open(page, "/summary#summary-subs", ".nl-home");
    if (await reach(page, problems, "subscriptions and bills", () => expect(page.locator(".summary-tile-sheet")).toBeVisible({ timeout: 30_000 }))) {
      await audit("subscriptions and bills", { sheet: true });
    }

    // Entries: the list, pick several, filters, the insights thread.
    await open(page, `/entries?${view}`, ".entry-row-main");
    await audit("entries");
    const rows = page.locator(".entry-row-main");
    await page.evaluate(() => window.scrollTo(0, 0));
    await rows.nth(0).click({ modifiers: ["Meta"] });
    await rows.nth(1).click({ modifiers: ["Meta"] });
    if (await reach(page, problems, "entries, pick several", () => expect(page.locator(".entries-pick-bar")).toBeVisible())) {
      await audit("entries, pick several");
      await page.locator(".entries-pick-bar").getByRole("button", { name: "Cancel" }).click();
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(".entries-totals-rows .lsd-row[data-row='filters']").click();
    if (await reach(page, problems, "entries, filters", () => expect(page.locator(".mobile-context-dialog")).toBeVisible())) {
      await audit("entries, filters", { sheet: true });
      await page.keyboard.press("Escape");
    }
    // Ask's layer over Entries: its way back stays in sight below the status
    // bar, with the keyboard up too.
    await page.locator(".nl-ask-open").click();
    const layer = page.getByRole("dialog", { name: "Ask" });
    if (await reach(page, problems, "the ask layer", () => expect(layer.locator(".ask-input")).toBeVisible({ timeout: 30_000 }))) {
      await audit("the ask layer", { sheet: true });
      await layer.locator(".ask-input").focus();
      await setKeyboard(page, phone.keyboard);
      await audit("the ask layer, keyboard up", { keyboard: true });
      const room = await page.evaluate(() => {
        const probe = document.createElement("div");
        probe.style.cssText = "position:fixed;top:env(safe-area-inset-top,0px)";
        document.body.append(probe);
        const safeTop = probe.getBoundingClientRect().top;
        probe.remove();
        const viewport = window.visualViewport;
        const bottom = viewport.offsetTop + viewport.height;
        return ["Back to entries", "Close Ask"].map((name) => {
          const button = document.querySelector(`.nl-ask-layer > [aria-label='${name}']`);
          const box = button?.getBoundingClientRect();
          return !box ? `${name} is missing` : box.top < safeTop - 0.5 || box.bottom > bottom + 0.5 || box.height < 44 ? `${name} is out of sight or small (${Math.round(box.top)}–${Math.round(box.bottom)}, safe top ${safeTop}, keyboard at ${bottom})` : "";
        }).filter(Boolean);
      });
      problems.push(...room.map((text) => `${phone.width}x${phone.height} the ask layer, keyboard up: ${text}`));
      await setKeyboard(page, 0);
      await page.keyboard.press("Escape");
      await expect(layer).toHaveCount(0);
    }
    await page.getByRole("button", { name: /^Money insights for this page/ }).click();
    if (await reach(page, problems, "insights thread", () => expect(page.locator(".nl-insight-msg").first()).toBeVisible({ timeout: 30_000 }))) {
      await audit("the insights thread", { sheet: true });
      await page.keyboard.press("Escape");
    }

    // Splits: a group with its round add expense (no group bar floats over
    // the list in the new look), settle up, history.
    await open(page, `/splits?view=person-tim&month=${THIS_MONTH}&split_group=${group.id}`, "article.panel-splits .splits-lead");
    await audit("splits, a group (add expense)");
    await page.evaluate(() => window.scrollTo(0, 0));
    if (await reach(page, problems, "splits, settle up", async () => {
      await page.locator(".splits-lead").getByRole("button", { name: "Settle up" }).click({ timeout: 10_000 });
      await expect(page.getByRole("dialog")).toBeVisible();
    })) {
      await audit("splits, settle up", { sheet: true });
      await page.keyboard.press("Escape");
    }
    await open(page, `/splits?view=person-tim&month=${THIS_MONTH}&split_group=${okaeriId}`, "article.panel-splits .splits-lead");
    const history = page.locator(".split-settled-section-toggle").first();
    if (await reach(page, problems, "splits, history", async () => {
      await history.scrollIntoViewIfNeeded({ timeout: 10_000 });
      await history.click();
      await expect(page.locator(".split-settled-section .split-activity-card").first()).toBeVisible({ timeout: 30_000 });
    })) {
      await audit("splits, history open");
    }

    // Month: in progress, the setup's three steps (keyboard up), month end.
    await open(page, `/month?${view}&scope=direct_plus_shared`, ".nlm-page[data-month-screen]");
    await audit("month, in progress");
    if (await reach(page, problems, "month setup", async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator("[data-month-action='change-plan']").click();
      await expect(page.locator("[data-setup-step]")).toBeVisible();
    })) {
      for (const step of ["1", "2", "3"]) {
        await expect(page.locator(`[data-setup-step='${step}']`)).toBeVisible();
        await audit(`month setup step ${step}`);
        const field = page.locator(step === "1" ? "[data-funding-typed]" : ".nlm-line .nlm-amount").first();
        if (step === "1") await page.locator("[data-funding-basis='typed']").click().catch(() => {});
        if (await field.count()) {
          await field.focus();
          await setKeyboard(page, phone.keyboard);
          await audit(`month setup step ${step}, keyboard up`, { keyboard: true });
          await setKeyboard(page, 0);
          await page.locator(":focus").blur().catch(() => {});
        }
        if (step !== "3") await page.locator("[data-setup-action='next']").click();
      }
    }
    await open(page, `/month?view=household&month=${LAST_MONTH}&scope=direct_plus_shared`, ".nlm-page[data-month-screen]");
    await audit("month, month end");

    // Imports: empty, then a file's review with the commit bar.
    await open(page, `/imports?view=household`, ".import-panel");
    await audit("imports, bring files");
    if (await reach(page, problems, "imports, a batch open", async () => {
      const folder = testInfo.outputPath("files");
      await mkdir(folder, { recursive: true });
      const file = `${folder}/TransactionHistory_20260628140517.csv`;
      await copyFile(OCBC_360, file);
      await page.locator("input[type=file]").first().setInputFiles([file]);
      // One file goes straight to its review.
      const commit = page.locator(".import-commit-bar .import-commit-button");
      await expect(commit.first()).toBeVisible({ timeout: 60_000 });
    })) {
      await audit("imports, a batch open (commit bar)");
    }

    // Check my books, a trip, Settings, Help, Ask.
    await open(page, `/check?view=household`, ".check-panel");
    await audit("check my books");
    if (trip) {
      await open(page, `/trips/${trip.id}?${view}`, "[data-trip-spent]");
      await audit("a trip");
    } else {
      problems.push("a trip: the heavy household's trip was not found");
    }
    await open(page, `/settings?view=household`, ".settings-section-toggle");
    await audit("settings, rows");
    await page.locator(".settings-group .settings-section-toggle", { has: page.locator(".settings-section-title", { hasText: /^Accounts$/ }) }).click();
    await expect(page.locator(".settings-section.is-open")).toHaveCount(1);
    await audit("settings, accounts open");
    await open(page, `/faq?view=household`, ".faq-tab");
    await audit("help");
    await open(page, `/ask?view=household`, ".ask-composer");
    await audit("ask");
    await page.locator(".ask-input").focus();
    await setKeyboard(page, phone.keyboard);
    await audit("ask, keyboard up", { keyboard: true });
    await setKeyboard(page, 0);

    expect(problems, `foot and edge problems at ${phone.width}x${phone.height}:\n${problems.join("\n")}`).toEqual([]);
  });
}

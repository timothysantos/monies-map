import { devices, expect, test } from "@playwright/test";

import { reseedDemo } from "./helpers";

// Ask threads (DOMAIN.md "Ask Thread"; docs/flows/ask-flow.md "Threads"):
// with the new look on, a chat is kept on this device as a thread tied to
// the page it started on, and stays the same thread across a reload; with
// the new look off nothing is kept beyond the tab, as before. Thread text
// never leaves the device: no request carries the thread store.

const iPhone = devices["iPhone 12 Pro"].viewport;
const THREADS_KEY = "monies.askThreads.v1";

async function trackedMonth(page) {
  const response = await page.request.get("/api/app-shell");
  const shell = await response.json();
  return shell.trackedMonths.at(-1);
}

async function send(page, text) {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("textbox", { name: "Message" }).press("Enter");
}

const readThreads = (page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "null"), THREADS_KEY);

test.describe("Ask threads on a phone", () => {
  test.use({ viewport: iPhone });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies-map:money-totals-visible", "true"));
    await page.goto("/");
    await reseedDemo(page);
  });

  test("with the new look on, a chat is kept as one thread for its page, across a reload", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("monies.newLook.v1", "on"));
    const sentBodies = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") sentBodies.push(request.postData() ?? "");
    });
    const month = await trackedMonth(page);
    await page.goto(`/ask?view=person-tim&month=${month}&scope=direct_plus_shared`);
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();

    await send(page, "how much on bills?");
    await expect(page.locator(".ask-answer").last()).toHaveAttribute("data-ask-answer", /^\d+$/);

    await expect.poll(async () => (await readThreads(page))?.threads?.length ?? 0).toBe(1);
    const [thread] = (await readThreads(page)).threads;
    expect(thread.title).toBe("how much on bills?");
    expect(thread.page).toEqual({ route: "ask", month, viewId: "person-tim", path: `/ask?view=person-tim&month=${month}&scope=direct_plus_shared` });
    expect(thread.archivedAt).toBeNull();
    const firstCount = thread.items.length;
    expect(thread.items[0]).toMatchObject({ kind: "me", text: "how much on bills?" });

    // A reload keeps the conversation and the same thread; the next message joins it.
    await page.reload();
    await expect(page.locator(".ask-answer").last()).toBeVisible();
    await send(page, "how much on groceries?");
    await expect.poll(async () => (await readThreads(page)).threads[0].items.length).toBeGreaterThan(firstCount);
    const after = await readThreads(page);
    expect(after.threads).toHaveLength(1);
    expect(after.threads[0].id).toBe(thread.id);

    // The thread's words never travel: no request body carries them.
    expect(sentBodies.some((body) => body.includes(THREADS_KEY) || body.includes(thread.id))).toBe(false);
  });

  test("with the new look off, nothing is kept beyond the tab", async ({ page }) => {
    const month = await trackedMonth(page);
    await page.goto(`/ask?view=person-tim&month=${month}&scope=direct_plus_shared`);
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
    await send(page, "how much on bills?");
    await expect(page.locator(".ask-answer").last()).toHaveAttribute("data-ask-answer", /^\d+$/);
    // Give a stray write the chance to land before checking there is none.
    await page.waitForTimeout(300);
    expect(await readThreads(page)).toBeNull();
  });
});

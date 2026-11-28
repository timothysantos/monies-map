// Purchases from another app in route tests (DOMAIN.md "Assistant Intake"):
// a key made through Settings' route, and purchases sent the way
// assistant-intake/send.mjs sends them (Bearer key, a fresh nonce and the
// time). Every shop, amount and person here is invented.
import { randomUUID } from "node:crypto";

import { saveRate } from "./foreign-wallet.mjs";

export const TIM = "person-tim";
export const JOYCE = "person-joyce";

// A day this purchase could have been made: `back` days before today in
// Singapore, so the route's day check holds whenever the test runs.
export function dayBack(back = 2) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - back);
  return day.toISOString().slice(0, 10);
}

export async function makeKey(fetchWorker, personId = TIM, name = "Test laptop") {
  const response = await fetchWorker("/api/settings/assistant-keys/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ personId, name })
  });
  const payload = await response.json();
  if (!payload.ok) throw new Error(`key: ${JSON.stringify(payload)}`);
  return payload.key;
}

export async function setOrigins(fetchWorker, origins) {
  const response = await fetchWorker("/api/settings/assistant-keys/origins", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ origins })
  });
  return { status: response.status, payload: await response.json() };
}

export async function post(fetchWorker, key, pathname, body, { nonce = randomUUID().replace(/-/g, ""), timestamp = Date.now(), contentType = "application/json", raw } = {}) {
  const headers = { "content-type": contentType, "x-monies-nonce": nonce, "x-monies-timestamp": String(timestamp) };
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetchWorker(pathname, { method: "POST", headers, body: raw ?? JSON.stringify(body) });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { text };
  }
  return { status: response.status, payload };
}

export const send = (fetchWorker, key, purchases, options, extra = {}) => post(fetchWorker, key, "/api/intake/purchases", { purchases, ...extra }, options);
export const preview = (fetchWorker, key, purchases, options, extra = {}) => post(fetchWorker, key, "/api/intake/purchases/preview", { purchases, ...extra }, options);
export const undo = (fetchWorker, key, body, options) => post(fetchWorker, key, "/api/intake/purchases/undo", body, options);
export const status = (fetchWorker, key, clientIds, options) => post(fetchWorker, key, "/api/intake/purchases/status", { clientIds }, options);

// A saved yen rate (the test Worker converts offline): 1 SGD = 112 JPY.
export async function saveYenRate(db) {
  await saveRate(db, { quote: "JPY", quotePerBase: 112, rateDate: dayBack(3) });
}

// A Japanese convenience store receipt: prices include the 8% tax, which is
// printed as its own line and not added again.
export function konbini(overrides = {}) {
  return {
    clientId: "konbini-1",
    day: dayBack(2),
    time: "14:32",
    timeZone: "Asia/Tokyo",
    shop: "Hoshi Mart Gyoen-mae",
    total: "¥1,280",
    currency: "JPY",
    paidWith: "UOB One",
    category: "groceries",
    items: [
      { name: "Onigiri salmon", quantity: 2, amount: "300", note: "JAN 4901234567894" },
      { name: "Green tea 500ml", amount: "160" },
      { name: "Egg sandwich", amount: "420" },
      { name: "Custard pudding", amount: "400" },
      { name: "内消費税 8%", amount: "94" }
    ],
    ...overrides
  };
}

// A shared dinner: whose each dish is, service and GST spread by share.
export function sharedDinner(overrides = {}) {
  return {
    clientId: "dinner-1",
    day: dayBack(3),
    shop: "Lantern Noodle House",
    total: "54.20",
    currency: "SGD",
    paidWith: "UOB One",
    paidBy: "Tim",
    category: "Food & Drinks",
    items: [
      { name: "Shoyu ramen", amount: "18.80", whose: "Tim" },
      { name: "Miso ramen", amount: "16.80", whose: "Joyce" },
      { name: "Gyoza", amount: "9.60", whose: "shared" },
      { name: "Service charge 10%", amount: "4.52" },
      { name: "GST 9%", amount: "4.48" }
    ],
    ...overrides
  };
}

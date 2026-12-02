// Payee rules (DOMAIN.md "Payee Rule"; on screen "Who you pay"): what the
// person said a payment with no other side is ("Say what this is" on Check my
// books), kept so later payments from the same account with the same bank
// words are filed the same way when a file is imported. Pure and
// deterministic: no AI, no reads, no writes (app-repository-payee-rules.ts
// stores them; the import preview applies them, so nothing is saved without
// the person's Commit tap).
//
// A rule is tied to the sending account and the bank words, keyed the way
// Ask habits key a shop (`habitMerchantKey`: a PayNow company code when the
// bank gives one, else the words with numbers removed). A name the bank hides
// part of, or cuts too short, is never remembered: only the payments the
// person was shown change.

import { habitMerchantKey } from "./ask-habits";

export const PAYEE_ANSWERS = ["spending", "investing", "own_account"] as const;
export type PayeeAnswer = typeof PAYEE_ANSWERS[number];

// The category the Investing answer files under (money-jobs.ts reads it as
// invested, not spent) and the one a move of the household's own money keeps.
export const INVESTING_CATEGORY_NAME = "Investments";
export const OWN_ACCOUNT_CATEGORY_NAME = "Transfer";

// Categories the Spending answer cannot pick: they are not spending.
export const NOT_SPENDING_CATEGORIES: ReadonlySet<string> = new Set(["Transfer", "Income", "Other - Income"]);

export function isPayeeAnswer(value: unknown): value is PayeeAnswer {
  return typeof value === "string" && (PAYEE_ANSWERS as readonly string[]).includes(value);
}

// What an answer does to an entry: its type and the category it is filed in.
export function payeeOutcome(answer: PayeeAnswer, spendingCategoryName: string | null): { entryType: "expense" | "transfer"; categoryName: string } {
  if (answer === "own_account") return { entryType: "transfer", categoryName: OWN_ACCOUNT_CATEGORY_NAME };
  if (answer === "investing") return { entryType: "expense", categoryName: INVESTING_CATEGORY_NAME };
  return { entryType: "expense", categoryName: spendingCategoryName ?? "" };
}

// Words that say how money moved, not who to (account-routines.ts keeps the
// same list for its payee names), dropped from the name a person reads.
const RAIL_WORDS = new Set([
  "IBG", "GIRO", "COLL", "INWARD", "DR", "CR", "FAST", "PAYNOW", "PAYMENT", "PAYMENTS", "TRANS", "TRANSACTION", "OTHR",
  "OTHER", "VIA", "FUND", "FUNDS", "TRANSFER", "TO", "FROM", "PL", "PTE", "LTD", "LLP", "THE", "UEN", "MOBILE", "NRIC",
  "DEBIT", "BILL", "INTERNET", "BANKING", "INB", "QR", "CODE", "SGQR", "PAYLAH", "PAYEE"
]);
// Words that say the payee is a company or a bill, not a person.
const COMPANY_WORDS = new Set(["UEN", "PTE", "LTD", "LLP", "BILL", "GIRO", "SGQR", "QR", "COLL"]);
// Plain nouns that read lower case after the first word ("HB Platinum card").
const PLAIN_NOUNS = new Set(["CARD", "ACCOUNT", "SAVINGS", "CREDIT"]);
// Brands written in capitals keep them.
const KEEP_CAPS = new Set(["HDB", "IRAS", "CPF", "NTUC", "OCBC", "UOB", "DBS", "POSB", "HSBC", "SP", "M1", "CDP", "SRS"]);

function isCodeWord(word: string) {
  return (word.match(/\d/g)?.length ?? 0) >= 3 || /^\d+$/.test(word);
}

function upperWords(description: string) {
  return String(description ?? "").toUpperCase().replace(/[^A-Z0-9*]+/g, " ").trim().split(" ").filter(Boolean);
}

// The name words of a payment line: rails, codes and stray letters go.
function nameWords(description: string) {
  return upperWords(description).filter((word) => !isCodeWord(word) && !RAIL_WORDS.has(word.replace(/\*/g, "")) && word.replace(/\*/g, "").length > 0);
}

function readable(word: string, index: number) {
  const bare = word.replace(/\*/g, "");
  if (KEEP_CAPS.has(bare) || (bare.length <= 2 && index === 0)) return bare;
  if (index > 0 && PLAIN_NOUNS.has(bare)) return bare.toLowerCase();
  return bare[0] + bare.slice(1).toLowerCase();
}

// The payee as a person would say it, every name word kept (a person's full
// name has three): "FAST PAYMENT via PayNow-Mobile to LIM MEI LING" reads
// "Lim Mei Ling", "BILL PAYMENT HB PLATINUM CARD" reads "HB Platinum card".
export function payeeDisplayName(description: string): string {
  const words = nameWords(description).filter((word) => word.replace(/\*/g, "").length > 0);
  const name = words.slice(0, 5).map(readable).filter(Boolean).join(" ");
  return name || String(description ?? "").trim().slice(0, 40);
}

// Whether later payments can be matched safely by these bank words:
// - "masked": the bank hides part of the name (asterisks), or what is left is
//   under 3 letters: never remembered;
// - "first_name_only": one name word and nothing says it is a company: the
//   switch starts off, with a warning, and the person may turn it on;
// - "ok": remembered by default.
export type PayeeNameQuality = "ok" | "first_name_only" | "masked";

export function payeeNameQuality(description: string): PayeeNameQuality {
  const words = nameWords(description);
  const letters = words.join("").replace(/[^A-Z]/g, "");
  if (/\*/.test(String(description ?? "")) || letters.length < 3 || !payeeMatchKey(description)) {
    return "masked";
  }
  const isCompany = upperWords(description).some((word) => COMPANY_WORDS.has(word));
  return words.length === 1 && !isCompany ? "first_name_only" : "ok";
}

export function payeeMatchKey(description: string | null | undefined): string {
  return habitMerchantKey(description);
}

export interface PayeeRule {
  id: string;
  accountId: string;
  matchKey: string;
  name: string;
  bankWords: string;
  answer: PayeeAnswer;
  categoryName: string | null;
}

// The rule for a payment out of an account, or null. Only the same sending
// account and the same key: the same words from another account are not the
// same payee.
export function matchPayeeRule<Rule extends Pick<PayeeRule, "accountId" | "matchKey">>(
  rules: readonly Rule[],
  accountId: string | null | undefined,
  description: string | null | undefined
): Rule | null {
  if (!accountId || !rules.length) return null;
  const key = payeeMatchKey(description);
  if (!key) return null;
  return rules.find((rule) => rule.accountId === accountId && rule.matchKey === key) ?? null;
}

// Detector: an entry not in any bank file (DOMAIN.md "Not In Any Bank File").
//
// An entry the person or one of their tools made (Apple Pay, Ask, a manual
// add, a purchase another app sent) waits, provisional, for its bank's own
// record. Once a saved statement of its account covers its day, and the days
// the bank takes to post it, and still does not list it, the purchase was
// usually paid with another card, or the shop cancelled it. That is all this
// says: a heads-up ("Good to know"), never a change.
//
// Beside it, when there is exactly one, the bank's own row of the same
// purchase on another of the household's accounts: an imported row (a
// statement or an export, not a hand-made entry) of the same amount,
// currency and direction, dated at most 3 days apart, that no other open
// entry could also be, and that has not already taken in a hand-made entry.
// "Move to {account}" (app-repository-unlisted-entry-move.ts) merges the
// entry into that row; the command runs this same rule again first.
//
// Pure: the loader (loader.ts) and the command read the facts.
import { accountLabel, accountPeople, addDays, clip, daysBetween, entryLink, finding, money, personLabel, shortDate } from "./helpers";
import type { CheckupContext, DetectedFinding } from "./types";

// A bank row this many days either side of the entry can be its purchase.
export const UNLISTED_CANDIDATE_DAYS = 3;
// A purchase reaches its statement up to this many days after its day, so a
// statement covers an entry only when it (or the next one) covers these days too.
export const UNLISTED_POSTING_DAYS = 7;

export type UnlistedEntrySource = "apple_pay" | "ask" | "another_app" | "by_hand";

export interface UnlistedEntryFact {
  id: string;
  accountId: string;
  date: string;
  description: string;
  amountMinor: number;
  currency: string;
  entryType: "expense" | "income";
  source: UnlistedEntrySource;
  ownerPersonId: string | null;
  categoryName: string | null;
  // The other people on the entry's split, if it has one.
  splitPersonIds: string[];
}

// A saved statement's period on one account.
export interface UnlistedStatementPeriod {
  accountId: string;
  start: string;
  end: string;
}

// Every entry of the entries' amounts near their days: the bank rows that may
// be the same purchase, and the open entries that could claim those rows too.
export interface UnlistedNearbyRow {
  id: string;
  accountId: string;
  date: string;
  description: string;
  amountMinor: number;
  currency: string;
  entryType: "expense" | "income" | "transfer";
  transferGroupId: string | null;
  // A statement or export row (not a hand-made entry), or one a statement certified.
  isBankRow: boolean;
  // A bank row that has already taken in a hand-made or tool-made entry.
  isPaired: boolean;
  // A hand-made or tool-made entry still waiting for its bank's row.
  isOpenProvisional: boolean;
}

export interface UnlistedEntryFacts {
  entries: UnlistedEntryFact[];
  periods: UnlistedStatementPeriod[];
  nearby: UnlistedNearbyRow[];
  // Entries another finding already speaks for (a wrong-card copy).
  skipEntryIds?: ReadonlySet<string>;
}

export interface UnlistedAssessment {
  entry: UnlistedEntryFact;
  // The one bank row that is the same purchase, or null.
  candidate: UnlistedNearbyRow | null;
  // More than one row (or a row another open entry could also be) fits.
  ambiguous: boolean;
}

// Whether the account's saved statements cover the day and the posting days after it.
export function statementCovers(periods: readonly UnlistedStatementPeriod[], accountId: string, date: string) {
  const own = periods.filter((period) => period.accountId === accountId);
  const covered = (day: string) => own.some((period) => period.start <= day && day <= period.end);
  return covered(date) && covered(addDays(date, UNLISTED_POSTING_DAYS));
}

function sameMoney(row: UnlistedNearbyRow, entry: { amountMinor: number; currency: string; entryType: string }) {
  return row.amountMinor === entry.amountMinor && row.currency === entry.currency && row.entryType === entry.entryType;
}

export function assessUnlistedEntries(facts: UnlistedEntryFacts): UnlistedAssessment[] {
  const assessments: UnlistedAssessment[] = [];
  for (const entry of facts.entries) {
    if (facts.skipEntryIds?.has(entry.id) || entry.amountMinor <= 0 || !statementCovers(facts.periods, entry.accountId, entry.date)) {
      continue;
    }
    const fits = facts.nearby.filter((row) => (
      row.id !== entry.id
      && row.isBankRow
      && !row.isPaired
      && row.transferGroupId === null
      && row.accountId !== entry.accountId
      && sameMoney(row, entry)
      && Math.abs(daysBetween(entry.date, row.date)) <= UNLISTED_CANDIDATE_DAYS
    ));
    // Another open entry that could be that same bank row's purchase.
    const contested = (row: UnlistedNearbyRow) => facts.nearby.some((other) => (
      other.id !== entry.id
      && other.id !== row.id
      && other.isOpenProvisional
      && other.transferGroupId === null
      && sameMoney(other, row)
      && Math.abs(daysBetween(other.date, row.date)) <= UNLISTED_CANDIDATE_DAYS
    ));
    const only = fits.length === 1 && !contested(fits[0]) ? fits[0] : null;
    assessments.push({ entry, candidate: only, ambiguous: fits.length > 0 && !only });
  }
  return assessments;
}

const SOURCE_WORDS: Record<UnlistedEntrySource, string> = {
  apple_pay: "Apple Pay",
  ask: "Ask",
  another_app: "From another app",
  by_hand: "Added by hand"
};

// What the page needs to act on the entry (the finding's words say the rest).
export interface UnlistedEntryAction {
  entryId: string;
  // The entry's own words and day, for the delete question before Remove.
  description: string;
  date: string;
  bankEntryId: string | null;
  bankAccountName: string | null;
}

export function detectUnlistedEntries(facts: UnlistedEntryFacts, context: CheckupContext): DetectedFinding[] {
  return assessUnlistedEntries(facts).map(({ entry, candidate, ambiguous }) => {
    const card = accountLabel(context, entry.accountId);
    const amount = money(entry.amountMinor, entry.currency);
    const day = shortDate(entry.date, context.today);
    const others = entry.splitPersonIds.filter((id) => id !== entry.ownerPersonId);
    const sourceLine = [
      `${SOURCE_WORDS[entry.source]}, on ${card}`,
      entry.categoryName ?? "",
      others.length ? `split with ${others.map((id) => personLabel(context, id)).join(" and ")}` : ""
    ].filter(Boolean).join(" · ");
    const bankCard = candidate ? accountLabel(context, candidate.accountId) : null;
    const summary = candidate
      ? `${bankCard}'s statement has ${money(candidate.amountMinor, candidate.currency)} at ${clip(candidate.description, 40)} on ${shortDate(candidate.date, context.today)}.`
      : ambiguous
        ? `More than one other file lists ${amount} near that day.`
        : `No other file lists ${amount} near that day.`;
    const action: UnlistedEntryAction = { entryId: entry.id, description: entry.description, date: entry.date, bankEntryId: candidate?.id ?? null, bankAccountName: bankCard };
    return {
      ...finding({
        kind: "unlisted_entry",
        subject: entry.id,
        tier: "note",
        title: `${clip(entry.description, 40)} · ${amount} · ${day}`,
        summary,
        evidence: [{ role: "fact", label: sourceLine, accountName: card, date: entry.date }],
        amountMinor: entry.amountMinor,
        currency: entry.currency,
        occurredOn: entry.date,
        personIds: [...accountPeople(context.accounts.get(entry.accountId)), ...(entry.ownerPersonId ? [entry.ownerPersonId] : [])],
        // "Move to another card" opens the entry, where its Wallet is chosen.
        fix: entryLink(entry.id, entry.date, "Move to another card"),
        facts: [entry.id, entry.amountMinor, entry.date, entry.accountId, candidate?.id ?? null, ambiguous ? 1 : 0]
      }),
      unlisted: action
    };
  });
}

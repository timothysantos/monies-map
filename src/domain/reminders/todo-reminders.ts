// The To do kinds that join the reminders (owner decision, 2026-12-18;
// DOMAIN.md "Reminder"): what needs the person from the places that asked
// for something on their own (Check my books' Needs fixing, waiting bank
// files, possible split links, category suggestions). Each is a fixed rule
// over facts the app already holds; nothing here reads a clock, a database
// or a model. Keys change when what the card is about changes (a new
// problem, a newer file), so a new one lights the Ask dot and an old Later
// does not hide it.
import type {
  CategorySuggestionsReminderDto,
  NeedsFixingReminderDto,
  ScheduledCheckReminderDto,
  SplitLinksReminderDto,
  WaitingFilesReminderDto
} from "../../types/dto";
import { hashFacts } from "../ledger-checkup/helpers";
import { accountInView, type ReminderInputs } from "./facts";

const keyOf = (ids: string[]) => hashFacts([...ids].sort());

// The one shortfall the scheduled check speaks about for a view: the active
// bank account in the view with the largest gap (name breaks a tie). To do
// and the month plan's cash timing line (month-spend-plan.ts) both pick it
// here, so they never name different accounts.
export function pickScheduledShortfall(input: Pick<ReminderInputs, "viewId" | "accounts" | "upcomingShortfalls">) {
  const accounts = new Map(input.accounts.map((account) => [account.id, account]));
  const [pick] = (input.upcomingShortfalls ?? [])
    .map((item) => ({ ...item, account: accounts.get(item.accountId) }))
    .filter((item) => item.account && item.account.kind === "bank" && accountInView(item.account, input.viewId) && item.shortfall.payments.length && item.shortfall.shortMinor > 0)
    .sort((left, right) => right.shortfall.shortMinor - left.shortfall.shortMinor || left.account!.name.localeCompare(right.account!.name));
  return pick?.account ? { accountId: pick.accountId, account: pick.account, shortfall: pick.shortfall } : null;
}

// The scheduled check, as Money insights says it: one card, for the active
// bank account in this view with the largest gap. Keyed like the insight
// (account and first short day), so "Since you last looked" can leave it out.
export function scheduledCheckReminders(input: Pick<ReminderInputs, "viewId" | "accounts" | "upcomingShortfalls">): ScheduledCheckReminderDto[] {
  const pick = pickScheduledShortfall(input);
  if (!pick) {
    return [];
  }
  const { shortfall } = pick;
  const payees = [...new Set(shortfall.payments.filter((payment) => payment.dueDate <= shortfall.firstShortDate).map((payment) => payment.payee))];
  return [{
    key: `scheduled_check:${pick.accountId}:${shortfall.firstShortDate}`,
    kind: "scheduled_check",
    accountId: pick.accountId,
    accountName: pick.account.name,
    currency: pick.account.currency,
    statementEndDate: shortfall.statementEndDate,
    shortMinor: shortfall.shortMinor,
    firstShortDate: shortfall.firstShortDate,
    payees
  }];
}

// Only "Needs fixing" from the cheap checks reaches To do; "Worth checking"
// and "Good to know" stay on Check my books. Today that is the transfers
// whose two sides are not linked (the other Needs fixing checks need reads
// the reminders' budget cannot carry: docs/audits/reminders.md).
const NEEDS_FIXING_GROUPS = { unmatched_transfer: "transfers" } as const;

export function needsFixingReminders(input: Pick<ReminderInputs, "viewId" | "ledgerFindings" | "clearTransferPairs">): NeedsFixingReminderDto[] {
  const inView = (personIds: string[]) => input.viewId === "household" || personIds.length === 0 || personIds.includes(input.viewId);
  const findings = (input.ledgerFindings ?? []).filter((finding) => (
    finding.tier === "high"
    && !finding.dismissed
    && finding.kind in NEEDS_FIXING_GROUPS
    && inView(finding.personIds)
  ));
  if (!findings.length) {
    return [];
  }
  const ids = new Set(findings.map((finding) => finding.id));
  // A clear pair counts only while its own finding is on the card (not
  // marked fine, and in this view).
  const clearPairCount = (input.clearTransferPairs ?? []).filter((pair) => ids.has(pair.findingId)).length;
  return [{
    key: `needs_fixing:transfers:${keyOf([...ids])}`,
    kind: "needs_fixing",
    group: "transfers",
    count: findings.length,
    clearPairCount,
    findings: findings.map((finding) => ({ id: finding.id, evidenceKey: finding.evidenceKey }))
  }];
}

// Files are the household's (whoever sent them), so every view shows them.
export function waitingFilesReminders(input: Pick<ReminderInputs, "waitingFiles">): WaitingFilesReminderDto[] {
  const files = input.waitingFiles;
  if (!files || files.count <= 0 || !files.newestDate) {
    return [];
  }
  return [{ key: `waiting_files:${files.newestId}`, kind: "waiting_files", count: files.count, newestDate: files.newestDate }];
}

export function splitLinksReminders(input: Pick<ReminderInputs, "splitLinkIds">): SplitLinksReminderDto[] {
  const ids = input.splitLinkIds ?? [];
  return ids.length ? [{ key: `split_links:${keyOf(ids)}`, kind: "split_links", count: ids.length }] : [];
}

export function categorySuggestionsReminders(input: Pick<ReminderInputs, "categorySuggestionIds">): CategorySuggestionsReminderDto[] {
  const ids = input.categorySuggestionIds ?? [];
  return ids.length ? [{ key: `category_suggestions:${keyOf(ids)}`, kind: "category_suggestions", count: ids.length }] : [];
}

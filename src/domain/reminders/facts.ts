// The narrow facts the reminder rules read. The loader
// (src/domain/pages/reminders.ts) fills them from D1; the tests build them
// by hand. Every rule is a pure function of these and `today`.
import type { CardBillTransactionRow } from "../card-bill-projection";
import type { RepeatingPeriod } from "../repeating-charges";
import type { TaxReliefsYear } from "../tax-reliefs";
import type { UpcomingShortfallDto } from "../../types/dto";

export interface ReminderCheckpoint {
  // The statement's month (the account's checkpoint month).
  month: string;
  statementEndDate?: string;
  // Negative when a card owes money (the ledger's sign).
  statementBalanceMinor: number;
  paymentDueDate?: string;
  minimumPaymentMinor?: number;
}

export interface ReminderAccount {
  id: string;
  name: string;
  kind: string;
  currency: string;
  isActive: boolean;
  isJoint: boolean;
  ownerPersonId?: string;
  // The account's latest entry date (the loader reads it for the repeating
  // charge rules); absent in hand-built facts.
  latestDate?: string;
  checkpoints: ReminderCheckpoint[];
}

export interface ReminderPerson {
  id: string;
  name: string;
}

// A charge of a repeating series (DOMAIN.md "Repeating Charge"), in the
// household's day order.
export interface ReminderChargeRow {
  accountId: string;
  date: string;
  description: string;
  // Positive, whatever the ledger's sign.
  amountMinor: number;
  currency: string;
  // The series' rhythm, as the repeating charge engine found it (or the
  // household said it on an entry).
  period: RepeatingPeriod;
  // The series it belongs to ("NETFLIX COM|monthly"), and its name as the
  // card shows it. Absent: the charges are grouped by payee and period.
  seriesKey?: string;
  payeeName?: string;
  // A charge made in another currency: never read (rates move every month).
  isForeign: boolean;
}

export interface ReminderSettleUp {
  id: string;
  fromPersonId?: string;
  toPersonId?: string;
  amountMinor: number;
  currency: string;
  settlementDate: string;
  status: string;
  // Set once someone marked it paid.
  settledAt?: string;
}

export interface ReminderSplitGroup {
  id: string;
  name: string;
  currency: string;
  // From the viewer's side: positive means the other person owes them. In
  // the household view, positive means the second person owes the first.
  balanceMinor: number;
  // The oldest record still open (not archived, not in a settle-up).
  oldestOpenDate?: string;
  // Home-currency basis points per unit of the group's currency (a foreign
  // group's balance is compared to the $20 floor through this).
  homeRateBasisPoints?: number;
}

export interface ReminderSplitsFacts {
  settleUps: ReminderSettleUp[];
  groups: ReminderSplitGroup[];
}

export interface ReminderInputs {
  today: string;
  // "household" or a person's id.
  viewId: string;
  // In the household's order: the first two are the settle-up pair.
  people: ReminderPerson[];
  accounts: ReminderAccount[];
  // Transfers into card accounts (the payments), for the card bill rule.
  cardPayments: CardBillTransactionRow[];
  charges: ReminderChargeRow[];
  splits: ReminderSplitsFacts;
  // Per month the card can ask about (month-close-reminder.ts): expenses of
  // that month still in Other (no category) for this view, and its foreign
  // currency estimates the bank has not confirmed. A month not listed was
  // not read.
  monthClose: Record<string, { otherEntryCount: number; estimateCount: number }>;
  // Payees the household said are "Not a subscription or bill" on
  // Subscriptions and bills (repeating_charge_choices): no price change
  // reminder for them.
  notRepeatingPayeeKeys?: string[];
  // The year's tax relief facts, read only in December (the one month its
  // reminder can show). Absent: no tax relief reminder.
  taxRelief?: TaxReliefsYear;
  // The scheduled check's answer for each bank account that has one
  // (account-routines.ts findUpcomingShortfall). Absent: none.
  upcomingShortfalls?: Array<{ accountId: string; shortfall: UpcomingShortfallDto }>;
  // Check my books' findings from the cheap checks the reminders run (every
  // tier, dismissed ones flagged), and the clear transfer pairs among them.
  // Absent: none.
  ledgerFindings?: Array<{ id: string; kind: string; tier: "high" | "check" | "note"; evidenceKey: string; dismissed: boolean; personIds: string[] }>;
  clearTransferPairs?: Array<{ findingId: string }>;
  // Bank files sent from the share sheet still waiting (DOMAIN.md "Waiting
  // File"): how many, the newest one's id and the household day it arrived.
  waitingFiles?: { count: number; newestId: string; newestDate: string };
  // The possible split links the Splits page shows in this view (their ids).
  splitLinkIds?: string[];
  // The category rule suggestions Settings lists (their ids).
  categorySuggestionIds?: string[];
  // Quick payments still waiting for a few words (DOMAIN.md "Quick Entry"),
  // newest first, already limited to the last few days. Absent: none.
  quickWords?: Array<{ entryId: string; personId: string; date: string; time: string }>;
}

// A person view reads the accounts that person owns plus joint ones; the
// household view reads every account.
export function accountInView(account: ReminderAccount, viewId: string) {
  return account.isActive && (viewId === "household" || account.isJoint || account.ownerPersonId === viewId);
}

export function personName(people: ReminderPerson[], personId: string | undefined) {
  return people.find((person) => person.id === personId)?.name ?? "";
}

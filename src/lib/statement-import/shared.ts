import { classifyBankCharge } from "../../domain/bank-charges";
export const IMPORT_HEADERS = ["date", "description", "expense", "income", "account", "category", "note", "type"];

export const MONTHS: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12
};

export interface StatementCheckpointDraft {
  accountName: string;
  checkpointMonth: string;
  statementStartDate?: string;
  statementEndDate?: string;
  statementBalanceMinor: number;
  previousBalanceMinor?: number;
  // Last four digits of the card or account number printed on the
  // statement section, so a section can be matched to its account even when
  // the bank's product name differs from the account name.
  accountLast4?: string;
  // What the statement asks for: pay by this date (the statement date when
  // the bank prints "IMMEDIATE"), and the minimum that avoids a late charge.
  paymentDueDate?: string;
  minimumPaymentMinor?: number;
  // The bank's own notices about the card ("past due", a penalty interest
  // rate), shown with the statement's review.
  notices?: StatementNotice[];
  // An investment statement: its value at period end. The checkpoint's
  // statementBalanceMinor is the statement's total assets, kept as a market
  // value (never reconciled against ledger activity, DOMAIN.md "Investment
  // Statement Value").
  investmentValue?: StatementInvestmentValue;
  note?: string;
}

export interface StatementInvestmentValue {
  // The account number printed on the statement (iFAST: "P0000194"), which
  // the bank rows paying it carry in their text.
  accountReference: string;
  currency: string;
  totalAssetsMinor: number;
  marketValueMinor: number;
  cashMinor: number;
  incomeMinor: number;
  // StashAway's summary row, kept for the preview and not saved: where the
  // statement starts, the month's net deposits less withdrawals, its returns
  // (negative in a loss) and the fees it charged (negative).
  openingMinor?: number;
  cashflowMinor?: number;
  returnsMinor?: number;
  feesMinor?: number;
}

export type StatementNotice =
  | { code: "past_due" }
  | { code: "penalty_interest"; annualRatePercent: number };

export type StatementAccountSource = "file_name" | "selected_account";

export interface ParsedStatementImport {
  parserKey: string;
  sourceLabel: string;
  rows: Record<string, string>[];
  checkpoints: StatementCheckpointDraft[];
  warnings: string[];
  // Set only when the file itself does not say which account it is from:
  // the account was read from the file's name, or is the one selected for
  // the upload. The preview says so and keeps the account choice in view.
  accountSource?: StatementAccountSource;
  // An activity export that names its one account by number: that number's
  // last four digits (the rest is never kept). Remembered accounts key on it
  // (src/domain/import-account-memory.ts).
  accountLast4?: string;
  // Set only when the rows a parser could read do not add up to the
  // statement's printed totals. The import shows the readable rows and stays
  // blocked until the rows in the preview add up to these totals.
  reconciliation?: StatementReconciliationDiagnostic;
}

// A row the statement shows that the parser could not complete. "leftover-amount":
// an amount the parser read on a line it could not attach to a row, and it is
// exactly the missing difference. "unread-amount": a dated, described row whose
// amount could not be read; the user types it from the PDF.
export interface StatementReconciliationCandidate {
  id: string;
  evidence: "leftover-amount" | "unread-amount";
  // An import row without amount fields; the amount is added on confirmation.
  row: Record<string, string>;
  amountMinor?: number;
  isCredit: boolean;
}

export interface StatementReconciliationDiagnostic {
  // The printed purchases and credits totals the rows must add up to; a total
  // the parser could not read is left out and not checked.
  expectedDebitMinor?: number;
  expectedCreditMinor?: number;
  candidates: StatementReconciliationCandidate[];
}

export interface SpreadsheetCell {
  row: number;
  column: number;
  value: string | number;
}

export function statementRowsToCsv(rows: Record<string, string>[]) {
  const lines = [IMPORT_HEADERS.join(",")];
  for (const row of rows) {
    lines.push(IMPORT_HEADERS.map((header) => csvCell(row[header] ?? "")).join(","));
  }
  return lines.join("\n");
}

export function cleanLines(text: string) {
  return text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0 && line !== "•");
}

export function getPdfLayoutLines(text: string) {
  const markerIndex = text.indexOf("__PDF_LAYOUT_TEXT__");
  if (markerIndex < 0) {
    return [];
  }
  const endIndex = text.indexOf("__PDF_SPACED_LAYOUT_TEXT__", markerIndex);
  const layoutText = endIndex >= 0
    ? text.slice(markerIndex + "__PDF_LAYOUT_TEXT__".length, endIndex)
    : text.slice(markerIndex + "__PDF_LAYOUT_TEXT__".length);
  return cleanLines(layoutText);
}

export function getPdfSpacedLayoutLines(text: string) {
  const markerIndex = text.indexOf("__PDF_SPACED_LAYOUT_TEXT__");
  if (markerIndex < 0) {
    return [];
  }
  return cleanLines(text.slice(markerIndex + "__PDF_SPACED_LAYOUT_TEXT__".length));
}

export function findDateAfter(lines: string[], label: string) {
  const index = lines.findIndex((line) => line === label);
  if (index < 0) {
    return undefined;
  }
  return findLongDate(lines.slice(index + 1, index + 6));
}

export function findLongDate(lines: string[]) {
  for (const line of lines) {
    const match = line.match(/^(\d{2}) ([A-Z]{3}) (\d{4})$/);
    if (match) {
      return formatDate(Number(match[3]), MONTHS[match[2]], Number(match[1]));
    }
  }
  return undefined;
}

export function isShortStatementDate(value: string) {
  return /^\d{2} [A-Z]{3}$/.test(value);
}

export function isSavingsDateLine(value: string) {
  return /^\d{2} [A-Za-z]{3}$/.test(value);
}

export function dateFromShortStatementDate(value: string, statementYear: number, statementMonth: number) {
  const [day, monthLabel] = value.split(" ");
  const month = MONTHS[monthLabel.toUpperCase()];
  const year = month > statementMonth ? statementYear - 1 : statementYear;
  return formatDate(year, month, Number(day));
}

export function dateFromCompactStatementDate(day: string, monthLabel: string, statementYear: number, statementMonth: number) {
  const month = MONTHS[monthLabel.toUpperCase()];
  const year = month > statementMonth ? statementYear - 1 : statementYear;
  return formatDate(year, month, Number(day));
}

export function dateFromNumericStatementDate(day: string, monthValue: string, statementYear: number, statementMonth: number) {
  const month = Number(monthValue);
  const year = month > statementMonth ? statementYear - 1 : statementYear;
  return formatDate(year, month, Number(day));
}

export function dateFromShortParts(day: string, monthLabel: string, statementYear: number, statementMonth: number) {
  return dateFromCompactStatementDate(day, monthLabel, statementYear, statementMonth);
}

export function dateFromSavingsDate(value: string, year: string) {
  const [day, monthLabel] = value.split(" ");
  return formatDate(Number(year), MONTHS[monthLabel.toUpperCase()], Number(day));
}

export function findStatementMonthFromFileName(fileName?: string) {
  const match = fileName?.match(/(?:^|[-_])(January|February|March|April|May|June|July|August|September|October|November|December)-(\d{4})/i);
  if (!match) {
    return undefined;
  }
  const month = {
    JANUARY: 1,
    FEBRUARY: 2,
    MARCH: 3,
    APRIL: 4,
    MAY: 5,
    JUNE: 6,
    JULY: 7,
    AUGUST: 8,
    SEPTEMBER: 9,
    OCTOBER: 10,
    NOVEMBER: 11,
    DECEMBER: 12
  }[match[1].toUpperCase()];
  return month ? `${match[2]}-${String(month).padStart(2, "0")}` : undefined;
}

export function previousMonth(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, monthNumber - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function getMonthEndDateFromMonth(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, monthNumber, 0));
  return formatDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

// Card statements print the statement (closing) date but not the day the
// cycle opened. Cycles run monthly, so the cycle opens the day after the same
// date a month earlier (clamped to that month's length). The earliest row
// wins when it is older, so no printed row ever falls before the start.
export function estimateMonthlyStatementCycleStartDate(statementDate: string, earliestRowDate?: string) {
  const [year, month, day] = statementDate.split("-").map(Number);
  const previousMonthEnd = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  const previousStatementDate = new Date(Date.UTC(year, month - 2, Math.min(day, previousMonthEnd)));
  previousStatementDate.setUTCDate(previousStatementDate.getUTCDate() + 1);
  const estimate = formatDate(previousStatementDate.getUTCFullYear(), previousStatementDate.getUTCMonth() + 1, previousStatementDate.getUTCDate());
  return earliestRowDate && earliestRowDate < estimate ? earliestRowDate : estimate;
}

export function formatDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function isMoneyLine(value: string) {
  return /^\d{1,3}(?:,\d{3})*\.\d{2}(?: CR)?$/i.test(value) || /^\d+\.\d{2}(?: CR)?$/i.test(value);
}

export function parseMoneyLineToMinor(value?: string) {
  if (!value || !isMoneyLine(value)) {
    return undefined;
  }
  return Math.round(Number(value.replace(/,/g, "").replace(/\s*CR$/i, "")) * 100);
}

export function cellMoneyToMinor(value: string | number | undefined) {
  if (typeof value === "number") {
    return Math.round(value * 100);
  }
  const normalized = cellString(value).replace(/[$,\s]/g, "");
  if (!normalized || normalized === "-") {
    return 0;
  }
  const numeric = Number(normalized);
  return Number.isFinite(numeric) ? Math.round(numeric * 100) : 0;
}

export function parseCitibankMoneyToMinor(value: string) {
  return Math.round(Number(value.replace(/[-(),]/g, "")) * 100);
}

export function parseCitibankSignedMoneyToMinor(value: string) {
  const normalized = value.trim();
  const isNegative = normalized.startsWith("-") || /^\(.+\)$/.test(normalized) || normalized.endsWith(")");
  const minor = parseCitibankMoneyToMinor(value);
  return isNegative ? -minor : minor;
}

export function parseCitibankLastSignedMoney(value: string) {
  const moneyMatches = Array.from(value.matchAll(/-?\(?\d{1,3}(?:,\d{3})*\.\d{2}\)?/g));
  const match = moneyMatches.at(-1)?.[0];
  return match ? parseCitibankSignedMoneyToMinor(match) : undefined;
}

export function parseOcbcMoneyToMinor(value: string) {
  return Math.round(Number(value.replace(/[(),\s]/g, "")) * 100);
}

export function parseOcbcLastMoney(value: string) {
  const moneyMatches = Array.from(value.matchAll(/\(?\s*\d{1,3}(?:\s*,\s*\d{3})*\s*\.\s*\d{2}\s*\)?/g));
  const match = moneyMatches.at(-1)?.[0];
  return match ? parseOcbcMoneyToMinor(match) : undefined;
}

export function parseCitibankGrandTotalFromPreviousLines(lines: string[], grandTotalIndex: number) {
  for (let index = grandTotalIndex - 1; index >= Math.max(0, grandTotalIndex - 8); index -= 1) {
    const amount = parseCitibankLastSignedMoney(lines[index]);
    if (amount != null) {
      return amount;
    }
  }
  return undefined;
}

// A statement whose rows do not add up to its own printed balance is never
// imported short. The message says how far apart they are, and for a
// statement with a running balance, the first row where they part, so the
// person knows where to look in the PDF.
export class StatementDoesNotAddUpError extends Error {
  readonly expectedMinor?: number;
  readonly foundMinor?: number;
  readonly rowDate?: string;

  constructor(message: string, detail: { expectedMinor?: number; foundMinor?: number; rowDate?: string } = {}) {
    super(message);
    this.name = "StatementDoesNotAddUpError";
    this.expectedMinor = detail.expectedMinor;
    this.foundMinor = detail.foundMinor;
    this.rowDate = detail.rowDate;
  }
}

export function statementTotalsError(what: string, expectedMinor: number, foundMinor: number) {
  return new StatementDoesNotAddUpError(
    `${what}: the rows read come to ${plainMoney(foundMinor)}, but the statement says ${plainMoney(expectedMinor)}. `
      + `They are ${plainMoney(Math.abs(expectedMinor - foundMinor))} apart, so nothing was imported.`,
    { expectedMinor, foundMinor }
  );
}

export function statementRowError(
  what: string,
  row: { date: string; description?: string },
  amounts?: { expectedMinor: number; foundMinor: number }
) {
  const where = `${plainDate(row.date)}${row.description ? ` (${row.description})` : ""}`;
  const why = amounts
    ? `The statement's balance changes by ${plainMoney(amounts.expectedMinor)} there, but the row reads ${plainMoney(amounts.foundMinor)}.`
    : "The row's amount does not fit the balance printed beside it.";
  return new StatementDoesNotAddUpError(
    `${what}: the rows stop adding up on ${where}. ${why} Nothing was imported.`,
    { ...amounts, rowDate: row.date }
  );
}

function plainMoney(valueMinor: number) {
  const amount = (Math.abs(valueMinor) / 100).toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${valueMinor < 0 ? "-" : ""}$${amount}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "2026-05-22" as "22 May 2026"; anything else is shown as it is.
function plainDate(isoDate: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  return match ? `${Number(match[3])} ${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}` : isoDate;
}

export function minorToDecimal(value: number) {
  return (value / 100).toFixed(2);
}

export function compactDescription(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function cleanUobSavingsDescription(value: string) {
  return compactDescription(value
    .replace(/\s+Please note that\b.*$/i, "")
    .replace(/\s+omissions or unauthorised debits\b.*$/i, "")
    .replace(/\s+the entries above shall be deemed\b.*$/i, "")
    .replace(/\s+Account Transaction Details\b.*$/i, "")
    .replace(/\s+Date Description Withdrawals SGD\b.*$/i, "")
    .replace(/\s+United Overseas Bank\b.*$/i, "")
    .replace(/\s+Page \d+ of \d+\b.*$/i, "")
    .replace(/\s+may match \d{4}-\d{2}-\d{2}\b.*$/i, ""));
}

export function cleanOcbcDescription(value: string) {
  return compactDescription(value
    .replace(/\s+\bOversea-Chinese Banking Corporation Limited\b.*$/i, "")
    .replace(/\s+\bOCBC Bank\s+65 Chulia Street\b.*$/i, "")
    .replace(/\s+\bDeposit Insurance Scheme\b.*$/i, "")
    .replace(/\s+\bTRANSACTION CODE DESCRIPTION\b.*$/i, "")
    .replace(/\s+\bAPPLICATIONS FOR (?:INDIVIDUALS|BUSINESSES)\b.*$/i, "")
    .replace(/\s+\bContact for Consumer Banking\b.*$/i, "")
    .replace(/\s+\bTransaction Value Date Date Description\b.*$/i, "")
    .replace(/\s+\bSTATEMENT OF ACCOUNT\b.*$/i, "")
    .replace(/-\s*\d{4}\s+/g, "")
    .replace(/\bSINGAPORE\s+SG\b/gi, "")
    .replace(/\bSG\b$/i, ""));
}

export function findUobSavingsPeriod(lines: string[]) {
  for (const line of lines) {
    const match = line.match(/^Period: (\d{2}) ([A-Za-z]{3}) (\d{4}) to (\d{2}) ([A-Za-z]{3}) (\d{4})$/);
    if (!match) {
      continue;
    }
    return {
      startDate: formatDate(Number(match[3]), MONTHS[match[2].toUpperCase()], Number(match[1])),
      endDate: formatDate(Number(match[6]), MONTHS[match[5].toUpperCase()], Number(match[4]))
    };
  }
  return undefined;
}

export function parseSavingsOverviewBalance(lines: string[]) {
  const index = lines.findIndex((line) => /^Account Overview as at /i.test(line));
  if (index < 0) {
    return undefined;
  }
  for (let cursor = index; cursor < Math.min(lines.length, index + 30); cursor += 1) {
    if (lines[cursor] === "Deposits") {
      const amount = parseMoneyLineToMinor(lines[cursor + 1]);
      if (amount != null) {
        return amount;
      }
    }
  }
  return undefined;
}

export function parseSavingsOpeningBalance(lines: string[]) {
  const index = lines.findIndex((line) => /^BALANCE B\/F$/i.test(line));
  return index >= 0 ? parseMoneyLineToMinor(lines[index + 1]) : undefined;
}

export function findOcbcStatementDate(lines: string[]) {
  const index = lines.findIndex((line) => /^STATEMENT DATE\b/i.test(line));
  const candidate = index >= 0 ? lines[index + 1] : lines.find((line) => /^\d{2}\s*-\s*\d{2}\s*-\s*\d{4}\b/.test(line));
  const match = candidate?.match(/^(\d{2})\s*-\s*(\d{2})\s*-\s*(\d{4})/);
  return match ? formatDate(Number(match[3]), Number(match[2]), Number(match[1])) : undefined;
}

// The values line under OCBC's "STATEMENT DATE PAYMENT DUE DATE ... TOTAL
// MINIMUM DUE" header: "01 - 10 - 2026 23 - 10 - 2026 S $ 5 , 000 S $ 4 ,
// 966 . 85 S $ 33 . 15". The due date may read "IMMEDIATE" (the account is
// past due) or "N . A" (nothing to pay).
// The values line under "STATEMENT DATE  PAYMENT DUE DATE  TOTAL CREDIT LIMIT
// TOTAL AVAILABLE CREDIT LIMIT  TOTAL MINIMUM DUE" holds three S$ amounts in
// that order; the minimum is the third. OCBC drops the cents from a round
// figure ("S $ 5 , 000", "S $ 0"), so the last amount with cents can be the
// available credit: a card with nothing due once read its available credit
// as the minimum. Anything other than three amounts reads no minimum.
function ocbcTotalMinimumDue(values: string) {
  const amounts = values.split(/S\s*\$/).slice(1).map((part) => /^\s*(\d[\d\s,]*(?:\.\s*\d{2})?)/.exec(part)?.[1]);
  if (amounts.length !== 3 || amounts.some((amount) => amount == null)) {
    return undefined;
  }
  return parseOcbcMoneyToMinor(amounts[2] as string);
}

export function findOcbcPaymentTerms(lines: string[], statementDate: string) {
  const index = lines.findIndex((line) => /^STATEMENT DATE\s+PAYMENT DUE DATE\b/i.test(line));
  const values = index >= 0 ? lines[index + 1] ?? "" : "";
  const dates = Array.from(values.matchAll(/(\d{2})\s*-\s*(\d{2})\s*-\s*(\d{4})/g));
  const isImmediate = /^\d{2}\s*-\s*\d{2}\s*-\s*\d{4}\s+IMMEDIATE\b/i.test(values);
  const paymentDueDate = dates[1]
    ? formatDate(Number(dates[1][3]), Number(dates[1][2]), Number(dates[1][1]))
    : isImmediate ? statementDate : undefined;
  const minimumPaymentMinor = values ? ocbcTotalMinimumDue(values) : undefined;
  return {
    ...(paymentDueDate ? { paymentDueDate } : {}),
    ...(minimumPaymentMinor ? { minimumPaymentMinor } : {})
  };
}

// The notice OCBC prints beside the card's name: "Just a reminder that your
// account is past due" or "You are currently being charged a penalty
// interest rate of 30 . 78 % per annum".
export function findOcbcCardNotices(lines: string[]): StatementNotice[] {
  const notices: StatementNotice[] = [];
  const text = lines.join(" ");
  if (/account is past due/i.test(text)) {
    notices.push({ code: "past_due" });
  }
  const penalty = text.match(/penalty interest rate of\s+(\d{1,2})\s*\.\s*(\d{1,2})\s*%/i);
  if (penalty) {
    notices.push({ code: "penalty_interest", annualRatePercent: Number(`${penalty[1]}.${penalty[2]}`) });
  }
  return notices;
}

export function findOcbc360Period(lines: string[]) {
  for (const line of lines) {
    const match = line.match(/^360 ACCOUNT\s+(\d{1,2})\s+([A-Z]{3})\s+(\d{4})\s+TO\s+(\d{1,2})\s+([A-Z]{3})\s+(\d{4})$/i);
    if (!match) {
      continue;
    }
    return {
      startDate: formatDate(Number(match[3]), MONTHS[match[2].toUpperCase()], Number(match[1])),
      endDate: formatDate(Number(match[6]), MONTHS[match[5].toUpperCase()], Number(match[4]))
    };
  }
  return undefined;
}

export function parseLongDateCell(value: string) {
  const match = value.trim().match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
  if (!match) {
    return undefined;
  }

  const month = MONTHS[match[2].slice(0, 3).toUpperCase()];
  return month ? formatDate(Number(match[3]), month, Number(match[1])) : undefined;
}

export function cellString(value: string | number | undefined) {
  if (value == null) {
    return "";
  }
  return String(value).replace(/\r/g, "\n").trim();
}

export function isTransferDescription(description: string) {
  const normalized = description.replace(/\s+/g, "");
  return /PAYMT THRU E-BANK|Bill Payment|mBK-|Funds? Transfer|MONEYSEND|MONEY SEND|PAYMENT BY INTERNET|PAYMENT VIA|FAST PAYMENT|INB|OTHR Transfer/i.test(description)
    || /PAYMENTVIA|FASTPAYMENT|FUNDSTRANSFER|FUNDTRANSFER|PAYMTTHRUE-BANK|PAYMENTBYINTERNET|MONEYSEND|TSFTO/i.test(normalized);
}

export function inferCategory(description: string, isIncome: boolean) {
  const normalized = description.toUpperCase();
  // A bank's own charge, or its reversal, is a fee. Money in that is not a
  // reversal ("INTEREST CREDIT" on savings) is income, not a fee.
  const bankCharge = classifyBankCharge(description);
  if (bankCharge && (!isIncome || bankCharge.isReversal)) {
    return "Fees";
  }
  if (/PAYNOW-FAST.*WISE ASIA-PACIFIC/.test(normalized)) {
    return "Family & Personal";
  }
  if (isIncome && /SALA|SALARY/.test(normalized)) {
    return "Salary";
  }
  if (/NEW CREATION CHURCH/.test(normalized)) {
    return "Church";
  }
  // OCBC's monthly account fee is a row of exactly these words; a condo or
  // restaurant "service charge" carries a name with it.
  if (/CONVERSION ?FEE|CONVERSIONFEES?/.test(normalized) || /^SERVICE CHARGE$/.test(normalized.trim())) {
    return "Fees";
  }
  if (/SINGLIFE|INCOMEINSURANCE/.test(normalized)) {
    return "Insurance";
  }
  if (/AXSPTELTD|KEPPEL ELECTRIC|M1LIMITED|M1APP|STARHUB|VIVIFI/.test(normalized)) {
    return "Bills";
  }
  if (/JOSEPHPRINCE/.test(normalized)) {
    return "Church";
  }
  if (/BUS\/MRT/.test(normalized)) {
    return "Public Transport";
  }
  if (/GRAB\*|TADA|GOPAY-GOJEK/.test(normalized)) {
    return "Taxi";
  }
  if (/FAIRPRICE|CS FRESH|FINEST|MARKET PLACE|COLD STORAGE|DON DON DONKI|GROCER|NITORI/.test(normalized)) {
    return "Groceries";
  }
  // What the money is for, never how often it comes (owner decision,
  // 2026-12-02): Repeats says that.
  if (/GOOGLE\*?YOUTUBE|YOUTUBEPREMIUM|NETFLIX/.test(normalized)) {
    return "Entertainment";
  }
  if (/APPLE\.COM\/BILL|OPENAI/.test(normalized)) {
    return "Apps and software";
  }
  if (/KINOKUNIYA|BOOK/.test(normalized)) {
    return "Education";
  }
  // "The Daily Cut" is a salad bar, not a barber.
  if (/SALON|BEAUTY/.test(normalized)) {
    return "Beauty";
  }
  if (/SHAW THEATRES|SHAW CONCESSIONS|GOLDENVILLAGE|GOLDEN VILLAGE/.test(normalized)) {
    return "Entertainment";
  }
  if (/IKEA|MUJI|HANDS|TAKASHIMAYA|TOOBUKU|THINK|SHOPEE|AMAZON|AMZON/.test(normalized)) {
    return "Shopping";
  }
  if (/TAX/.test(normalized)) {
    return "Tax";
  }
  if (/AMAZE\*|JALAIRLINE|JAPAN AIRLINES|TWAYAIR|TWAY AIR|TWAYAIRLINES/.test(normalized)) {
    return "Travel";
  }
  if (/RESTAURANT|CUIS|THAI|TOAST|FOOD|YTF|BAGUETTE|SUSHI|ELEVEN|GOCHISO|CHOCOLATE|GYG|GASTRONOMIA|COFFEE|LANTERN|KENNY ROGERS|YAKINIKU|WINGSTOP|MCDONALD|SUBWAY|HAWKERS|STARBUCKS|DIN TAI FUNG|TORI-Q|NANTSUTTEI|SABAI|FR WISMA/.test(normalized)) {
    return "Food & Drinks";
  }
  if (isIncome) {
    return "Other - Income";
  }
  return "Other";
}

export function compareImportRowsByDate(left: Record<string, string>, right: Record<string, string>) {
  return `${left.date}|${left.account}|${left.description}`.localeCompare(`${right.date}|${right.account}|${right.description}`);
}

export function labelFromFile(fileName: string | undefined, fallback: string) {
  return fileName ? fileName.replace(/\.(?:csv|pdf|xls|xlsx)$/i, "") : fallback;
}

function csvCell(value: string) {
  if (!/[",\n]/.test(value)) {
    return value;
  }
  return `"${value.replace(/"/g, "\"\"")}"`;
}

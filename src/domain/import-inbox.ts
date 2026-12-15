import { isoDateInAppTimeZone } from "../lib/app-calendar";
import { nextMonthKey } from "./app-repository-helpers";
import { readStatementSchedule, type StatementDue, type StatementSchedule } from "./statement-schedule";
import type {
  AccountDto,
  ImportBatchDto,
  ImportInboxAccountCheckDto,
  ImportInboxAccountDto,
  ImportInboxDto,
  ImportInboxExpectedFileDto,
  ImportInboxSessionDto
} from "../types/dto";

type BuildImportInboxInput = {
  accounts: AccountDto[];
  recentImports: ImportBatchDto[];
  pendingSplitMatchCount: number;
  now?: Date;
  // When a statement after the latest saved one counts as missing
  // (statement-schedule.ts): from its expected day, or for the month
  // wrap-up's month in progress, from the 1st of the month after it.
  statementDue?: StatementDue;
};

type SupportedImportProfile = {
  statementFileTypes: string[];
  activityFileTypes: string[];
  portalUrl?: string;
  downloadInstructions: string[];
};

const STATEMENT_ACCOUNT_KINDS = new Set(["bank", "credit_card"]);
const DEFAULT_STATEMENT_FILE_TYPES = ["PDF statement"];
const IMPORT_ACTIVITY_FRESH_DAYS = 14;

const SUPPORTED_IMPORT_PROFILES: Array<{
  institutionPattern: RegExp;
  profile: SupportedImportProfile;
}> = [
  {
    institutionPattern: /citi|citibank/i,
    profile: {
      statementFileTypes: ["PDF statement"],
      activityFileTypes: ["CSV current activity"],
      portalUrl: "https://www.citibank.com.sg/",
      downloadInstructions: [
        "Open Citi online banking.",
        "Download each missing credit-card statement PDF.",
        "Download current activity CSV only after required statements."
      ]
    }
  },
  {
    institutionPattern: /uob/i,
    profile: {
      statementFileTypes: ["PDF statement"],
      activityFileTypes: ["XLS current transactions"],
      portalUrl: "https://pib.uob.com.sg/",
      downloadInstructions: [
        "Open UOB Personal Internet Banking.",
        "Download each missing statement PDF for cards and accounts.",
        "Download current transactions XLS only after required statements."
      ]
    }
  },
  {
    institutionPattern: /ocbc/i,
    profile: {
      statementFileTypes: ["PDF statement"],
      activityFileTypes: ["CSV current activity"],
      portalUrl: "https://internet.ocbc.com/",
      downloadInstructions: [
        "Open OCBC Digital Banking.",
        "Download each missing card or account statement PDF.",
        "Download current activity CSV only after required statements."
      ]
    }
  },
  {
    institutionPattern: /hsbc/i,
    profile: {
      statementFileTypes: ["PDF statement with private OCR when image-only"],
      activityFileTypes: [],
      portalUrl: "https://www.hsbc.com.sg/online-banking/",
      downloadInstructions: [
        "Open HSBC Singapore online banking.",
        "Download the missing Visa statement PDF.",
        "Image-only PDFs are read with private browser OCR after drop."
      ]
    }
  }
];

export function buildImportInbox({
  accounts,
  recentImports,
  pendingSplitMatchCount,
  now = new Date(),
  statementDue = "expected_date"
}: BuildImportInboxInput): ImportInboxDto {
  // "Today" is the household's day in Singapore, not the Worker's UTC day.
  const today = isoDateInAppTimeZone(now);
  const currentMonth = today.slice(0, 7);
  const statementTargetMonth = previousMonthKey(currentMonth);
  const importCountByAccountName = buildImportCountByAccountName(recentImports);
  const activeStatementAccounts = accounts
    .filter((account) => account.isActive && STATEMENT_ACCOUNT_KINDS.has(account.kind))
    .sort(compareAccounts);
  const scheduleByAccountId = new Map(activeStatementAccounts.map((account) => [
    account.id,
    readStatementSchedule({ checkpoints: scheduleCheckpoints(account), today, due: statementDue })
  ]));

  const accountModels = activeStatementAccounts.map((account) => buildInboxAccount({
    account,
    importCountByAccountName,
    schedule: scheduleByAccountId.get(account.id) ?? null
  }));
  const expectedFiles = accountModels.flatMap((accountModel) => buildExpectedFilesForAccount({
    account: accountModel,
    sourceAccount: activeStatementAccounts.find((account) => account.id === accountModel.accountId)!,
    schedule: scheduleByAccountId.get(accountModel.accountId) ?? null,
    currentMonth,
    statementTargetMonth,
    now
  }));
  const sharedStatementGroups = buildSharedStatementGroups(recentImports);
  const mergedExpectedFiles = mergeSharedStatementFiles(expectedFiles, sharedStatementGroups);
  const sessions = buildInstitutionSessions(accountModels, mergedExpectedFiles);
  const reviewQueue = [...mergedExpectedFiles].sort(compareExpectedFileReviewOrder);
  const requiredFileCount = mergedExpectedFiles.filter((file) => file.priority === "required").length;
  const optionalFileCount = mergedExpectedFiles.filter((file) => file.priority === "optional").length;

  return {
    generatedAt: now.toISOString(),
    currentMonth,
    summary: {
      activeAccountCount: activeStatementAccounts.length,
      currentAccountCount: accountModels.filter((account) => account.status === "current").length,
      staleAccountCount: accountModels.filter((account) => account.status === "statement_due").length,
      requiredFileCount,
      optionalFileCount,
      institutionCount: sessions.filter((session) => session.status !== "current").length,
      pendingSplitMatchCount
    },
    sessions,
    accountChecks: activeStatementAccounts.map((account) => buildAccountCheck(account, expectedFiles, scheduleByAccountId.get(account.id) ?? null)),
    reviewQueue,
    cleanup: {
      pendingSplitMatchCount,
      status: pendingSplitMatchCount > 0 ? "needs_review" : "clear",
      detail: pendingSplitMatchCount > 0
        ? `${pendingSplitMatchCount} split match${pendingSplitMatchCount === 1 ? "" : "es"} waiting after bank files are current.`
        : "No split cleanup is waiting."
    }
  };
}

function buildInboxAccount({
  account,
  importCountByAccountName,
  schedule
}: {
  account: AccountDto;
  importCountByAccountName: Map<string, number>;
  schedule: StatementSchedule | null;
}): ImportInboxAccountDto {
  const hasImportHistory = (importCountByAccountName.get(account.name) ?? 0) > 0;
  const latestCertifiedMonth = account.latestCheckpointMonth;
  // Current: no statement missing between saved ones or overdue after them.
  const status = schedule
    ? (schedule.gapMonths.length || schedule.overdueMonths.length ? "statement_due" : "current")
    : hasImportHistory ? "statement_due" : "needs_setup";

  return {
    accountId: account.id,
    accountName: account.name,
    institution: account.institution,
    ownerLabel: account.ownerLabel,
    kind: account.kind,
    status,
    latestCertifiedMonth,
    latestActivityImportAt: account.latestImportAt,
    nextExpectedStatementMonth: latestCertifiedMonth
      ? nextMonthKey(latestCertifiedMonth)
      : undefined
  };
}

// The account's saved statements for its schedule: the history, plus the
// latest one's end date when the history row was saved without it.
function scheduleCheckpoints(account: AccountDto) {
  const checkpoints = (account.checkpointHistory ?? []).map((checkpoint) => ({
    month: checkpoint.month,
    ...(checkpoint.statementEndDate ? { statementEndDate: checkpoint.statementEndDate } : {})
  }));
  const latestMonth = account.latestCheckpointMonth;
  if (latestMonth) {
    const latest = checkpoints.find((checkpoint) => checkpoint.month === latestMonth);
    if (!latest) {
      checkpoints.push({ month: latestMonth, ...(account.latestCheckpointEndDate ? { statementEndDate: account.latestCheckpointEndDate } : {}) });
    } else if (!latest.statementEndDate && account.latestCheckpointEndDate) {
      latest.statementEndDate = account.latestCheckpointEndDate;
    }
  }
  return checkpoints;
}

// Missing months come from the account's own expected files (before shared
// statements are merged), so a card on a shared statement still lists them.
// An account with a saved statement also says when its next one is expected
// (dates only, never money).
function buildAccountCheck(
  account: AccountDto,
  expectedFiles: ImportInboxExpectedFileDto[],
  schedule: StatementSchedule | null
): ImportInboxAccountCheckDto {
  const latestStatement = account.checkpointHistory?.find((statement) => statement.month === account.latestCheckpointMonth);
  const isOff = Boolean(account.latestCheckpointMonth) && Number(account.latestCheckpointDeltaMinor ?? 0) !== 0;
  return {
    accountId: account.id,
    accountName: account.name,
    ownerLabel: account.ownerLabel,
    ...(account.ownerPersonId ? { ownerPersonId: account.ownerPersonId } : {}),
    kind: account.kind,
    balance: !account.latestCheckpointMonth ? "no_statement" : isOff ? "off" : "matched",
    ...(account.latestCheckpointMonth ? { latestStatementMonth: account.latestCheckpointMonth } : {}),
    ...(account.latestCheckpointEndDate ? { latestStatementEndDate: account.latestCheckpointEndDate } : {}),
    ...(isOff ? { deltaMinor: Number(account.latestCheckpointDeltaMinor) } : {}),
    ...(isOff && latestStatement?.difference ? { difference: latestStatement.difference } : {}),
    ...(account.latestTransactionDate ? { latestEntryDate: account.latestTransactionDate } : {}),
    ...(account.balanceOnDateMinor != null ? { todayBalanceMinor: account.balanceOnDateMinor } : {}),
    missingStatementMonths: expectedFiles
      .filter((file) => file.accountId === account.id && file.sourceType === "pdf_statement" && file.periodMonth)
      .map((file) => file.periodMonth as string)
      .sort(),
    ...(schedule?.expected ? { expectedStatement: schedule.expected } : {})
  };
}

function buildExpectedFilesForAccount({
  account,
  sourceAccount,
  schedule,
  currentMonth,
  statementTargetMonth,
  now
}: {
  account: ImportInboxAccountDto;
  sourceAccount: AccountDto;
  schedule: StatementSchedule | null;
  currentMonth: string;
  statementTargetMonth: string;
  now: Date;
}): ImportInboxExpectedFileDto[] {
  const files: ImportInboxExpectedFileDto[] = [];
  const profile = getSupportedImportProfile(account.institution);
  // With a statement saved: the months missing between saved ones and those
  // out since the latest. With none, last month's (no day can be guessed).
  const missingMonths = schedule
    ? [...schedule.gapMonths, ...schedule.overdueMonths]
    : [statementTargetMonth];

  for (const month of missingMonths) {
    files.push({
      id: `${account.accountId}:${month}:statement`,
      institution: account.institution,
      accountId: account.accountId,
      accountName: account.accountName,
      ownerLabel: account.ownerLabel,
      sourceType: "pdf_statement",
      priority: "required",
      periodMonth: month,
      label: `${account.accountName} ${month} statement`,
      detail: `Download the ${month} PDF statement while signed in to ${account.institution}.`,
      supportedFileTypes: profile.statementFileTypes,
      reviewOrder: getMonthOrder(month) * 10
    });
  }

  if (profile.activityFileTypes.length && isActivityImportStale(sourceAccount.latestImportAt, now)) {
    files.push({
      id: `${account.accountId}:${currentMonth}:activity`,
      institution: account.institution,
      accountId: account.accountId,
      accountName: account.accountName,
      ownerLabel: account.ownerLabel,
      sourceType: "activity_export",
      priority: "optional",
      periodMonth: currentMonth,
      label: `${account.accountName} ${currentMonth} activity`,
      detail: `Optional: download current activity after required statements are collected.`,
      supportedFileTypes: profile.activityFileTypes,
      reviewOrder: getMonthOrder(currentMonth) * 10 + 1
    });
  }

  return files;
}

function buildInstitutionSessions(
  accounts: ImportInboxAccountDto[],
  expectedFiles: ImportInboxExpectedFileDto[]
): ImportInboxSessionDto[] {
  const accountsByInstitution = groupBy(accounts, (account) => account.institution);
  const filesByInstitution = groupBy(expectedFiles, (file) => file.institution);

  return Array.from(accountsByInstitution.entries())
    .map(([institution, institutionAccounts]) => {
      const sessionFiles = (filesByInstitution.get(institution) ?? []).sort(compareExpectedFileDownloadOrder);
      const requiredFileCount = sessionFiles.filter((file) => file.priority === "required").length;
      const optionalFileCount = sessionFiles.filter((file) => file.priority === "optional").length;
      const profile = getSupportedImportProfile(institution);
      const status: ImportInboxSessionDto["status"] = requiredFileCount > 0
        ? "needs_files"
        : optionalFileCount > 0 ? "optional" : "current";
      return {
        institution,
        status,
        requiredFileCount,
        optionalFileCount,
        portalUrl: profile.portalUrl,
        downloadInstructions: profile.downloadInstructions,
        accounts: institutionAccounts.sort((left, right) => left.accountName.localeCompare(right.accountName)),
        expectedFiles: sessionFiles
      };
    })
    .sort((left, right) => {
      const leftRank = getSessionStatusRank(left.status);
      const rightRank = getSessionStatusRank(right.status);
      return leftRank - rightRank || left.institution.localeCompare(right.institution);
    });
}

// Accounts whose latest statements arrived on one PDF (a bank's combined card
// statement) share that statement: the inbox asks for it once.
function buildSharedStatementGroups(recentImports: ImportBatchDto[]) {
  const groupByAccountName = new Map<string, Set<string>>();
  const statements = recentImports
    .filter((importBatch) => importBatch.sourceType === "pdf" && importBatch.status === "completed" && (importBatch.accountNames?.length ?? 0) > 1)
    .sort((left, right) => right.importedAt.localeCompare(left.importedAt));
  for (const statement of statements) {
    const names = statement.accountNames.map(normalizeAccountLabel);
    if (names.some((name) => groupByAccountName.has(name))) {
      continue;
    }
    const group = new Set(names);
    for (const name of names) {
      groupByAccountName.set(name, group);
    }
  }
  return groupByAccountName;
}

function mergeSharedStatementFiles(files: ImportInboxExpectedFileDto[], groupByAccountName: Map<string, Set<string>>) {
  const merged: ImportInboxExpectedFileDto[] = [];
  const taken = new Set<string>();
  for (const file of files) {
    if (taken.has(file.id)) {
      continue;
    }
    const group = file.sourceType === "pdf_statement" ? groupByAccountName.get(file.accountName) : undefined;
    const siblings = group
      ? files.filter((other) => (
        other.sourceType === "pdf_statement"
        && other.institution === file.institution
        && other.periodMonth === file.periodMonth
        && group.has(other.accountName)
      ))
      : [file];
    if (siblings.length < 2) {
      merged.push(file);
      continue;
    }
    for (const sibling of siblings) {
      taken.add(sibling.id);
    }
    const names = siblings.map((sibling) => sibling.accountName);
    const owners = new Set(siblings.map((sibling) => sibling.ownerLabel));
    merged.push({
      ...file,
      id: siblings.map((sibling) => sibling.id).join("+"),
      accountName: joinNames(names),
      ownerLabel: owners.size === 1 ? file.ownerLabel : joinNames(Array.from(owners)),
      label: `${file.institution} statement ${file.periodMonth} (${joinNames(names)})`,
      detail: `One ${file.institution} statement covers ${joinNames(names)}. Download the ${file.periodMonth} PDF statement while signed in to ${file.institution}.`,
      reviewOrder: Math.min(...siblings.map((sibling) => sibling.reviewOrder)),
      coveredAccounts: siblings.map((sibling) => ({ accountId: sibling.accountId, accountName: sibling.accountName }))
    });
  }
  return merged;
}

function joinNames(names: string[]) {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function buildImportCountByAccountName(recentImports: ImportBatchDto[]) {
  const counts = new Map<string, number>();
  for (const importBatch of recentImports) {
    for (const accountName of importBatch.accountNames ?? []) {
      const normalizedName = normalizeAccountLabel(accountName);
      counts.set(normalizedName, (counts.get(normalizedName) ?? 0) + 1);
    }
  }
  return counts;
}

function normalizeAccountLabel(value: string) {
  return value.split(" - ")[0]?.trim() ?? value.trim();
}

function getSupportedImportProfile(institution: string): SupportedImportProfile {
  return SUPPORTED_IMPORT_PROFILES.find((item) => item.institutionPattern.test(institution))?.profile ?? {
    statementFileTypes: DEFAULT_STATEMENT_FILE_TYPES,
    activityFileTypes: [],
    downloadInstructions: [
      `Open ${institution} online banking.`,
      "Download the missing statement PDFs listed here.",
      "Drop the files without renaming them."
    ]
  };
}

function isActivityImportStale(latestImportAt: string | undefined, now: Date) {
  if (!latestImportAt) {
    return true;
  }

  const importedAt = new Date(latestImportAt);
  if (Number.isNaN(importedAt.getTime())) {
    return true;
  }

  return now.getTime() - importedAt.getTime() > IMPORT_ACTIVITY_FRESH_DAYS * 24 * 60 * 60 * 1000;
}

function previousMonthKey(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, monthNumber - 2, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function getMonthOrder(month: string) {
  const [year, monthNumber] = month.split("-").map(Number);
  return year * 12 + monthNumber;
}

function compareExpectedFileDownloadOrder(left: ImportInboxExpectedFileDto, right: ImportInboxExpectedFileDto) {
  return left.accountName.localeCompare(right.accountName)
    || left.periodMonth.localeCompare(right.periodMonth)
    || getPriorityRank(left.priority) - getPriorityRank(right.priority);
}

function compareExpectedFileReviewOrder(left: ImportInboxExpectedFileDto, right: ImportInboxExpectedFileDto) {
  return left.reviewOrder - right.reviewOrder
    || left.institution.localeCompare(right.institution)
    || left.accountName.localeCompare(right.accountName);
}

function compareAccounts(left: AccountDto, right: AccountDto) {
  return left.institution.localeCompare(right.institution)
    || left.name.localeCompare(right.name);
}

function getPriorityRank(priority: ImportInboxExpectedFileDto["priority"]) {
  return priority === "required" ? 0 : 1;
}

function getSessionStatusRank(status: ImportInboxSessionDto["status"]) {
  if (status === "needs_files") {
    return 0;
  }
  if (status === "optional") {
    return 1;
  }
  return 2;
}

function groupBy<T>(items: T[], getKey: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = getKey(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

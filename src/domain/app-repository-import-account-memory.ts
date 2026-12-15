// Storage for remembered accounts (DOMAIN.md "Remembered Account";
// import-account-memory.ts holds the keys). The household remembers which
// account each kind of bank file went to when one was last saved. The
// memory is written only by the import commit, inside its own all-or-nothing
// batch (app-repository-import-commit.ts), under that commit's audit event;
// it has no command of its own. The table is additive: a reader treats it
// missing as nothing remembered, and the commit writes nothing then.

import { DEFAULT_HOUSEHOLD_ID } from "./app-repository-constants";
import {
  ACCOUNT_MEMORY_READ_LIMIT,
  ACCOUNT_MEMORY_WRITE_LIMIT,
  isImportAccountMemoryKey
} from "./import-account-memory";

export interface ImportAccountMemoryWrite {
  key: string;
  accountId: string;
}

export interface ImportAccountMemoryDto {
  // What each kind of file went to last time, active accounts only.
  remembered: Array<{ key: string; accountId: string }>;
  // The card or account numbers' last four digits the household's statements
  // already tied to one active account (accounts.last4): the preview matches
  // a statement section by them when its name matches no account.
  cardLast4: Array<{ last4: string; accountId: string }>;
}

const isMissingTable = (error: unknown) => /no such table/i.test(String((error as Error)?.message ?? error));

// Two reads sent together; the household's own rows only, joined to its
// active accounts so an archived account is never offered.
export async function loadImportAccountMemory(db: D1Database): Promise<ImportAccountMemoryDto> {
  const [remembered, cardLast4] = await Promise.all([
    db
      .prepare(`
        SELECT memory.memory_key AS key, memory.account_id AS accountId
        FROM import_account_memory AS memory
        INNER JOIN accounts ON accounts.id = memory.account_id
          AND accounts.household_id = memory.household_id
          AND accounts.is_active = 1
        WHERE memory.household_id = ?
        ORDER BY memory.updated_at DESC, memory.memory_key
        LIMIT ${ACCOUNT_MEMORY_READ_LIMIT}
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ key: string; accountId: string }>()
      .then((result) => result.results)
      .catch((error) => {
        if (isMissingTable(error)) return [];
        throw error;
      }),
    db
      .prepare(`
        SELECT last4, MIN(id) AS accountId
        FROM accounts
        WHERE household_id = ? AND is_active = 1 AND last4 IS NOT NULL
        GROUP BY last4
        HAVING COUNT(*) = 1
        LIMIT ${ACCOUNT_MEMORY_READ_LIMIT}
      `)
      .bind(DEFAULT_HOUSEHOLD_ID)
      .all<{ last4: string; accountId: string }>()
      .then((result) => result.results)
  ]);
  return { remembered, cardLast4 };
}

// The commit body's `accountMemory`, as far as it can be trusted: well-formed
// keys, one account per key (the last wins), at most the write limit. Anything
// else is dropped; the commit itself never fails over its memory.
export function readImportAccountMemoryWrites(value: unknown): ImportAccountMemoryWrite[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const byKey = new Map<string, string>();
  for (const item of value.slice(0, ACCOUNT_MEMORY_WRITE_LIMIT)) {
    const key = (item as { key?: unknown })?.key;
    const accountId = (item as { accountId?: unknown })?.accountId;
    if (isImportAccountMemoryKey(key) && typeof accountId === "string" && accountId.length > 0 && accountId.length <= 80) {
      byKey.set(key, accountId);
    }
  }
  return [...byKey].map(([key, accountId]) => ({ key, accountId }));
}

// Whether the table exists yet (one cheap read the commit sends with its
// others). False means the commit remembers nothing this time.
export async function hasImportAccountMemoryTable(db: D1Database): Promise<boolean> {
  try {
    await db.prepare("SELECT 1 FROM import_account_memory WHERE household_id = ? LIMIT 1").bind(DEFAULT_HOUSEHOLD_ID).first();
    return true;
  } catch (error) {
    if (isMissingTable(error)) return false;
    throw error;
  }
}

// The upserts the commit adds to its batch: only for the household's active
// accounts.
export function buildImportAccountMemoryStatements(
  db: D1Database,
  writes: ImportAccountMemoryWrite[],
  activeAccountIds: Set<string>
): D1PreparedStatement[] {
  return writes
    .filter((write) => activeAccountIds.has(write.accountId))
    .map((write) => db
      .prepare(`
        INSERT INTO import_account_memory (household_id, memory_key, account_id, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT (household_id, memory_key) DO UPDATE SET
          account_id = excluded.account_id,
          updated_at = excluded.updated_at
      `)
      .bind(DEFAULT_HOUSEHOLD_ID, write.key, write.accountId));
}

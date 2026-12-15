// Remembered accounts for import files (DOMAIN.md "Remembered Account").
// A bank file says what it is (its parser: the bank and the kind of file)
// and, usually, which account it is: a card or account number's last four
// digits, or a statement's own name for a card section. That pair is the
// file's key; the household remembers which account each key went to when a
// file was last saved, so the next file of the same kind goes there by
// itself. A key never holds a full account or card number, and never the
// file's name: a file with neither of the two identities is not remembered.
//
// Pure and shared: the Imports page builds the keys from the file it read,
// and the server checks every key it is asked to store.

export const ACCOUNT_MEMORY_WRITE_LIMIT = 20;
export const ACCOUNT_MEMORY_READ_LIMIT = 200;
const NAME_LIMIT = 60;
const KEY_PATTERN = /^[a-z0-9_]{1,60}\|(?:last4:[0-9A-Z]{4}|name:[a-z0-9][a-z0-9 ]{0,59})$/;
const LAST4_PATTERN = /^[0-9A-Z]{4}$/;
const CARD_ENDING_NOTE = /card ending:\s*([0-9]{4})\b/i;

export interface ImportAccountMemoryFile {
  parserKey?: string;
  checkpoints?: Array<{ accountName?: string; detectedAccountName?: string; accountLast4?: string }>;
  rows?: Array<Record<string, string | undefined>>;
  // Set by a parser when the file does not say which account it is from
  // (ParsedStatementImport.accountSource): its rows' account is a guess.
  accountSource?: string;
  // The last four digits of the one account an activity export names.
  accountLast4?: string;
}

export interface ImportAccountIdentity {
  key: string;
  // The account label the file's rows (or statement section) carry; the
  // account chooser shows it as "Detected: {label}".
  label: string;
  last4?: string;
  // The label is a guess (the file's name, or the account chosen for the
  // upload), not something the file itself says.
  isGuess: boolean;
}

// Digits in a row, counting across anything that is not a letter (spaces,
// punctuation, underscores): "4111 1111", "4111.1111", "12_345".
const DIGIT_RUN = /\d(?:[^a-z\d]*\d)*/gi;
const hasLongDigitRun = (text: string) => (text.match(DIGIT_RUN) ?? []).some((run) => run.replace(/\D/g, "").length > 4);

// A key is the parser and one identity, and never holds more than four
// digits in a row anywhere, so a full card or account number can never be
// stored, whatever a page sends.
export function isImportAccountMemoryKey(value: unknown): value is string {
  if (typeof value !== "string" || !KEY_PATTERN.test(value)) {
    return false;
  }
  const [parserKey, identity] = value.split("|");
  return !hasLongDigitRun(parserKey) && !hasLongDigitRun(identity.slice(identity.indexOf(":") + 1));
}

// "UOB Lady's Card" -> "uob lady s card". Punctuation becomes spaces first;
// then a run of more than four digits (a number printed in a section name,
// whatever separates its groups) keeps only its last four.
export function normalizeMemoryName(label: string) {
  return String(label ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\d(?:[ \d]*\d)?/g, (run) => {
      const digits = run.replace(/\D/g, "");
      return digits.length > 4 ? digits.slice(-4) : run;
    })
    .trim()
    .slice(0, NAME_LIMIT)
    .trim();
}

// The keys a parsed file carries, one per account label in it. A plain CSV
// (no bank parser) carries none: its columns are mapped by hand.
export function buildImportAccountIdentities(file: ImportAccountMemoryFile): ImportAccountIdentity[] {
  const parserKey = String(file.parserKey ?? "").toLowerCase();
  if (!parserKey || parserKey === "generic_csv" || !/^[a-z0-9_]{1,60}$/.test(parserKey)) {
    return [];
  }
  const isGuess = Boolean(file.accountSource);
  const identities = new Map<string, ImportAccountIdentity>();
  const add = (label: string, last4: string | undefined) => {
    const name = normalizeMemoryName(label);
    const key = last4 && LAST4_PATTERN.test(last4)
      ? `${parserKey}|last4:${last4}`
      : name ? `${parserKey}|name:${name}` : "";
    if (key && isImportAccountMemoryKey(key) && !identities.has(label)) {
      identities.set(label, { key, label, ...(last4 && LAST4_PATTERN.test(last4) ? { last4 } : {}), isGuess });
    }
  };

  const checkpoints = file.checkpoints ?? [];
  if (checkpoints.length) {
    // A statement: one key per card or account section.
    for (const checkpoint of checkpoints) {
      const label = checkpoint.detectedAccountName ?? checkpoint.accountName ?? "";
      if (label) {
        add(label, checkpoint.accountLast4);
      }
    }
    return [...identities.values()];
  }

  // An activity export: one key per account label, and only when the file
  // names the card or account by its last four digits. The label alone is
  // the parser's default or a guess, not the file's own word.
  const rowsByLabel = new Map<string, Array<Record<string, string | undefined>>>();
  for (const row of file.rows ?? []) {
    const label = row.statementAccountName ?? row.account ?? row.accountName ?? "";
    if (!label) continue;
    rowsByLabel.set(label, [...(rowsByLabel.get(label) ?? []), row]);
  }
  for (const [label, rows] of rowsByLabel) {
    const endings = new Set(rows.map((row) => CARD_ENDING_NOTE.exec(row.note ?? "")?.[1]).filter(Boolean));
    const last4 = endings.size === 1
      ? [...endings][0]
      : endings.size === 0 && rowsByLabel.size === 1 ? file.accountLast4 : undefined;
    if (last4) {
      add(label, last4);
    }
  }
  return [...identities.values()];
}

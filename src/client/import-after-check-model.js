// What to look at after an import, read from the "Check my books" report
// (GET /api/ledger-checkup): payments that may be recorded twice and
// transfers with no other side. The report's own detectors decide; this only
// counts the kinds an import can cause and words nothing itself.
const DOUBLE_KINDS = ["wrong_card_duplicate", "duplicate_entry"];
const TRANSFER_KINDS = ["unmatched_transfer"];

export function summarizeAfterImportCheck(report) {
  if (!report) {
    return null;
  }
  const doubleCount = countKinds(report.kindCounts, DOUBLE_KINDS);
  const transferCount = countKinds(report.kindCounts, TRANSFER_KINDS);
  if (!doubleCount && !transferCount) {
    return null;
  }
  return {
    doubleCount,
    transferCount,
    // Pairs clear enough to link in one step; never more than the transfers.
    clearPairCount: Math.min(Math.max(0, Number(report.clearTransferPairCount) || 0), Math.floor(transferCount / 2)),
    totalCount: doubleCount + transferCount
  };
}

function countKinds(kindCounts = {}, kinds) {
  return kinds.reduce((total, kind) => {
    const counts = kindCounts[kind] ?? {};
    // "note" findings are background, not something an import just caused.
    return total + (Number(counts.high) || 0) + (Number(counts.check) || 0);
  }, 0);
}

// Friction fix 2, the visit card's "things left": each finding of these
// kinds that an evidence line ties to a file saved in this visit (same
// account, inside that file's dates) becomes one item, with the file's chip
// and the finding's own fix. This is the extension point for the other
// after-import checks: a kind added here is listed with no other change
// ("not in any bank file" is one: a statement saved in this visit is what
// shows an entry it does not list). The check page's own wording is used as
// it is. "Charged again" is decided in the file's review before its commit,
// so nothing of it is left afterwards.
const UNLISTED_KINDS = ["unlisted_entry"];
export const AFTER_IMPORT_ITEM_KINDS = [...DOUBLE_KINDS, ...TRANSFER_KINDS, ...UNLISTED_KINDS];
// Kinds the check page files as "good to know" that still belong on the
// visit card, because this visit's own statement raised them.
const NOTE_KINDS_LISTED = new Set(UNLISTED_KINDS);

/**
 * @param {{ findings?: object[] } | null} report the "Check my books" report
 * @param {{ id: string, label: string, accounts: { name: string, firstDate?: string, lastDate?: string }[] }[]} files the visit's saved files
 * @param {{ kinds?: string[] }} [options]
 * @returns {{ id: string, kind: string, fileId: string, fileLabel: string, text: string, path: string }[]}
 */
export function listAfterImportItems(report, files = [], { kinds = AFTER_IMPORT_ITEM_KINDS } = {}) {
  if (!report?.findings?.length || !files.length) {
    return [];
  }
  const wanted = new Set(kinds);
  return report.findings.flatMap((finding) => {
    if (!wanted.has(finding.kind) || finding.dismissed || (finding.tier === "note" && !NOTE_KINDS_LISTED.has(finding.kind))) {
      return [];
    }
    const file = files.find((candidate) => (finding.evidence ?? []).some((line) => candidate.accounts.some((account) => (
      line.accountName === account.name
      && (!line.date || ((!account.firstDate || line.date >= account.firstDate) && (!account.lastDate || line.date <= account.lastDate)))
    ))));
    return file
      ? [{ id: finding.id, kind: finding.kind, fileId: file.id, fileLabel: file.label, text: finding.title, path: finding.fix?.path ?? "/check" }]
      : [];
  });
}

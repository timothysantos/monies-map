// "Link both" on To do's transfers card (owner decision, 2026-12-18): the
// Check my books clear pairs dialog itself (check-link-pairs-dialog.jsx), its
// preview read and its one command (POST /api/ledger-checkup/clear-pairs).
// Loaded only when the person presses the button, so neither the dialog nor
// the check page's API ships with the first screen or the Ask route.
import { CheckLinkPairsDialog } from "./check-link-pairs-dialog";
import { postLinkClearPairs, requestClearPairsPreview } from "./check-api";

const owner = {
  loadClearPairs: ({ viewId, signal = undefined }) => requestClearPairsPreview({ viewId, signal }),
  linkClearPairs: (pairs) => postLinkClearPairs(pairs)
};

/** @param {{ viewId: string, pairCount: number, areTotalsVisible: boolean, formatMoney: (minor: number, currency: string) => string, onClose: () => void, onLinked: () => void }} props */
export default function TodoLinkPairs({ viewId, pairCount, areTotalsVisible, formatMoney, onClose, onLinked }) {
  return (
    <CheckLinkPairsDialog
      owner={owner}
      viewId={viewId}
      pairCount={pairCount}
      areTotalsVisible={areTotalsVisible}
      formatMoney={formatMoney}
      onClose={onClose}
      onLinked={onLinked}
    />
  );
}

import { checkCopy } from "./copy/check-copy";

// One entry "Not in any bank file" (DOMAIN.md "Not In Any Bank File", the
// approved mockup): what it is, where it came from, and either the bank row
// on another card that is the same purchase ("Move to {account}") or the line
// that no other file lists it ("Remove"). "Move to another card" opens the
// entry, where its Wallet is chosen; "This is fine" is the page's own.
export function CheckUnlistedRow({ row, isMoving = false, onMove, onMoveAnother, onRemove, onHide }) {
  const item = row.unlisted;
  const copy = checkCopy.unlisted;
  const source = row.evidence[0]?.label ?? "";
  return (
    <li className="check-item check-unlisted" data-finding-id={row.id} data-kind={row.kind}>
      <h5 className="check-item-title">{row.title}</h5>
      {source ? <p className="check-unlisted-source">{source}</p> : null}
      <p className={item.accountName ? "check-item-summary check-unlisted-match" : "check-item-summary"}>{row.summary}</p>
      <div className="check-item-actions">
        {item.accountName ? (
          <>
            <button
              type="button"
              className="check-fix is-primary"
              aria-label={copy.actionFor(item.moveLabel, row.title)}
              disabled={isMoving}
              onClick={() => onMove(row)}
            >
              {isMoving ? copy.moving : item.moveLabel}
            </button>
            <button type="button" className="lsd-quiet check-open" aria-label={copy.actionFor(copy.moveAnother, row.title)} onClick={() => onMoveAnother(row)}>{copy.moveAnother}</button>
          </>
        ) : (
          <>
            <button type="button" className="check-fix" aria-label={copy.actionFor(copy.moveAnother, row.title)} onClick={() => onMoveAnother(row)}>{copy.moveAnother}</button>
            <button type="button" className="lsd-quiet check-open" aria-label={copy.actionFor(copy.remove, row.title)} onClick={() => onRemove(row)}>{copy.remove}</button>
          </>
        )}
        <button type="button" className="lsd-quiet check-fine" aria-label={checkCopy.item.thisIsFineFor(row.title)} onClick={() => onHide(row)}>{checkCopy.item.thisIsFine}</button>
      </div>
      {item.moveNote ? <p className="check-item-note check-unlisted-note">{item.moveNote}</p> : null}
    </li>
  );
}

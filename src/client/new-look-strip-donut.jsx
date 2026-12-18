import { useId, useMemo } from "react";

import { newLookCopy } from "./copy/new-look-copy";
import { buildDonut, categoryColour } from "./new-look-strip-model";

const copy = newLookCopy.strip;
const moneyFormat = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });
const money = (minor) => moneyFormat.format(minor / 100);
// The ring: a 200 unit box, the ring's middle at 80, 26 thick.
const RADIUS = 80;
const RING = 26;
const ROUND = 2 * Math.PI * RADIUS;
// A hairline of page between slices, as a share of the ring.
const SLICE_GAP = 0.004;

/**
 * The strip opened into a donut (owner decision, 2026-12-19; design.md "New
 * look", "The strip"): a large ring in the category colours, the slices in
 * the strip's order with "everything else" hatched, the total in the middle
 * (not while money is hidden), and every category under it in two columns:
 * its name, share and amount (amounts only while money shows). A slice or a
 * category filters as a word does; "close" folds it back into the strip.
 * With a category filter (`filter`) it shows the selection: the picked
 * slices in colour and the rest faded, picked rows heavy, and in the middle
 * the picked total "of" the whole (its share while money is hidden), so it
 * says what the page's Spent says.
 * Loaded on the first open, never before (new-look-strip.jsx).
 * @param {{ share: any[], categories: any[], selected: string[], filter?: string[], top?: number, areTotalsVisible: boolean, onPick: (categoryName: string) => void, onRest: () => void, onClose: () => void }} props
 */
export default function NewLookStripDonut({ share, categories, selected, filter = [], top = undefined, areTotalsVisible, onPick, onRest, onClose }) {
  const donut = useMemo(() => buildDonut(share, top, filter), [filter, share, top]);
  const hatch = `nl-donut-hatch-${useId().replace(/[^a-z0-9]/gi, "")}`;
  const colour = (name) => categoryColour(categories, name);
  const faded = (item) => donut.filtered && !item.picked;
  return (
    <div className="nl-donut" role="group" aria-label={copy.donutLabel}>
      <div className="nl-donut-head">
        <button type="button" className="nl-link nl-donut-close" data-donut-close="" onClick={onClose}>{copy.close}</button>
      </div>
      <div className="nl-donut-ring">
        <svg viewBox="0 0 200 200" aria-hidden="true">
          <defs>
            <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" className="nl-donut-hatch-back" />
              <rect width="3" height="6" className="nl-donut-hatch-line" />
            </pattern>
          </defs>
          {donut.slices.map((slice) => {
            const length = Math.max(0, slice.end - slice.start - (donut.slices.length > 1 ? SLICE_GAP : 0)) * ROUND;
            return (
              <circle
                key={slice.key}
                cx="100"
                cy="100"
                r={RADIUS}
                fill="none"
                strokeWidth={RING}
                strokeDasharray={`${length} ${ROUND}`}
                strokeDashoffset={-slice.start * ROUND}
                transform="rotate(-90 100 100)"
                className={`nl-donut-slice${slice.isRest ? " is-rest" : ""}${faded(slice) ? " is-faded" : ""}`}
                style={{ stroke: faded(slice) ? undefined : slice.isRest ? `url(#${hatch})` : colour(slice.categoryName) }}
                data-slice={slice.isRest ? "more" : slice.label}
                onClick={() => (slice.isRest ? onRest() : onPick(slice.categoryName))}
              />
            );
          })}
        </svg>
        {donut.filtered ? (
          <div className="nl-donut-total" data-donut-total="picked">
            <strong>{areTotalsVisible ? money(donut.pickedMinor) : donut.pickedShare}</strong>
            {areTotalsVisible ? <span>{copy.ofWhole(money(donut.totalMinor))}</span> : null}
          </div>
        ) : areTotalsVisible ? (
          <div className="nl-donut-total" data-donut-total="all">
            <strong>{money(donut.totalMinor)}</strong>
            <span>{copy.spentWord}</span>
          </div>
        ) : null}
      </div>
      <div className="nl-donut-rows">
        {donut.rows.map((row) => (
          <button
            key={row.key}
            type="button"
            className={`nl-donut-row${selected.includes(row.categoryName) || row.picked ? " is-selected" : ""}${faded(row) ? " is-faded" : ""}`}
            aria-pressed={selected.includes(row.categoryName) || row.picked}
            data-donut-row={row.label}
            onClick={() => onPick(row.categoryName)}
          >
            <span className="nl-donut-swatch" style={{ background: colour(row.categoryName) }} aria-hidden="true" />
            <span className="nl-donut-name">{row.label}</span>
            <span className="nl-donut-share">{row.share}</span>
            {areTotalsVisible ? <span className="nl-donut-amount">{money(row.valueMinor)}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

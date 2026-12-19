import { useMemo } from "react";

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
 * look", "The strip"): a large ring in the category colours, one slice for
 * every category in its own colour in the strip's order (a tiny one keeps a
 * least arc; none is lumped into "everything else"), the total in the middle
 * (not while money is hidden), and every category under it in two columns:
 * its name, share and amount (amounts only while money shows). A slice or a
 * category filters as a word does; "close" folds it back into the strip.
 * With a category filter (`filter`) it shows the selection: the picked
 * slices in colour and the rest faded, picked rows heavy, and in the middle
 * the picked total "of" the whole (its share while money is hidden), so it
 * says what the page's Spent says.
 * Loaded on the first open, never before (new-look-strip.jsx).
 * @param {{ share: any[], categories: any[], selected: string[], filter?: string[], areTotalsVisible: boolean, onPick: (categoryName: string) => void, onClose: () => void }} props
 */
export default function NewLookStripDonut({ share, categories, selected, filter = [], areTotalsVisible, onPick, onClose }) {
  const donut = useMemo(() => buildDonut(share, filter), [filter, share]);
  const colour = (name) => categoryColour(categories, name);
  const faded = (item) => donut.filtered && !item.picked;
  return (
    <div className="nl-donut" role="group" aria-label={copy.donutLabel}>
      <div className="nl-donut-head">
        <button type="button" className="nl-link nl-donut-close" data-donut-close="" onClick={onClose}>{copy.close}</button>
      </div>
      <div className="nl-donut-ring">
        <svg viewBox="0 0 200 200" aria-hidden="true">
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
                className={`nl-donut-slice${faded(slice) ? " is-faded" : ""}`}
                style={{ stroke: faded(slice) ? undefined : colour(slice.categoryName) }}
                data-slice={slice.label}
                onClick={() => onPick(slice.categoryName)}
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

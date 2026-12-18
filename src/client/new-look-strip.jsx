import { useMemo, useRef, useState } from "react";

import { newLookCopy } from "./copy/new-look-copy";
import { buildStrip, restCategoryNames, segmentIndexAt } from "./new-look-strip-model";
import { useHold } from "./new-look-hold";

const copy = newLookCopy.strip;
const moneyFormat = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });
const money = (minor) => moneyFormat.format(minor / 100);
// The magnifier shows this many segments around the one under the thumb.
const BAND_SIZE = 5;

// A category's colour as the colour preset shows it (palette-colour.js),
// read from the category list. Written here rather than imported: a module
// the first screen and this lazy chunk both import is split into a
// first-screen file of its own (scripts/check-initial-bundle.mjs).
function categoryColour(categories, name) {
  const hex = (categories ?? []).find((category) => category.name === name)?.colorHex;
  return typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `var(--cat-${hex.slice(1).toLowerCase()}, ${hex})` : "var(--muted)";
}

/**
 * The strip (design.md "New look", "The strip"; owner change 2026-12-18):
 * one thin bar in category colours, and under it the category names
 * themselves as plain words in their colours, sized and weighted by share,
 * each followed by its small share number ("bills 32", "<1"). A tap on a
 * word (or a colour) shows only that category (`onPick`): on Entries the
 * word goes heavy and the rest fade to grey, a second tap clears it. More
 * than seven: the top six and "+N more", which zooms the bar and the words
 * into the rest with "all ›" to go back. A hold on the bar magnifies it
 * with a readout of the category under the thumb; letting go picks it.
 * Shares stay when money is hidden; amounts do not.
 * Compact (Home's month block): one line, the top four words and "+N more".
 * With `onZoom` the page owns the zoom (owner decision, 2026-12-19): Entries
 * reads it from its category filter (`zoomFrom`, where the zoom starts in
 * the strip's order, null when out), so "+N more" and "all ›" change the
 * list; Home's "+N more" opens Entries instead.
 * @param {{ share: any[], categories: any[], selected?: string[], onPick: (categoryName: string) => void, label?: string, areTotalsVisible: boolean, compact?: boolean, zoomFrom?: number | null, onZoom?: (on: boolean, restNames: string[]) => void }} props
 */
export function NewLookStrip({ share, categories, selected = [], onPick, label = copy.label, areTotalsVisible, compact = false, zoomFrom = null, onZoom = undefined }) {
  const [ownZoom, setOwnZoom] = useState(false);
  const zoom = onZoom ? zoomFrom !== null : ownZoom;
  const top = compact ? 4 : undefined;
  // "+N more" hands the page the names behind it (Home opens Entries with them).
  const setZoom = (on) => (onZoom ? onZoom(on, on ? restCategoryNames(share, top) : []) : setOwnZoom(on));
  const [scrub, setScrub] = useState(/** @type {number | null} */ (null));
  const barRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const scrubRef = useRef(/** @type {number | null} */ (null));
  const from = onZoom ? zoomFrom : null;
  const strip = useMemo(() => buildStrip(share, compact ? { zoom, zoomFrom: from, top, wordMax: 18 } : { zoom, zoomFrom: from }), [compact, from, share, top, zoom]);

  const fractionAt = (clientX) => {
    const box = barRef.current?.getBoundingClientRect();
    return box && box.width ? (clientX - box.left) / box.width : 0;
  };
  const pick = (segment) => {
    if (!segment) return;
    if (segment.isRest) {
      setZoom(true);
      return;
    }
    onPick(segment.categoryName);
  };
  const scrubTo = (point) => {
    const index = segmentIndexAt(strip.segments, fractionAt(point.clientX));
    scrubRef.current = index;
    setScrub(index);
  };
  const hold = useHold({
    onHold: scrubTo,
    onHoldMove: scrubTo,
    onRelease: () => {
      const index = scrubRef.current;
      scrubRef.current = null;
      setScrub(null);
      if (index !== null) pick(strip.segments[index]);
    }
  });

  if (!strip.segments.length) {
    return <p className="nl-strip-empty">{copy.empty}</p>;
  }
  const amount = (minor) => (areTotalsVisible ? money(minor) : "••••");
  const scrubbed = scrub === null ? null : strip.segments[scrub];
  const bandStart = scrub === null ? 0 : Math.max(0, Math.min(strip.segments.length - BAND_SIZE, scrub - 2));
  const band = scrub === null ? [] : strip.segments.slice(bandStart, bandStart + BAND_SIZE);
  const isSelected = (segment) => !segment.isRest && selected.includes(segment.categoryName);
  const anySelected = strip.segments.some(isSelected);
  const faded = (segment) => anySelected && !isSelected(segment);
  const colour = (segment) => (segment.isRest ? undefined : categoryColour(categories, segment.categoryName));

  return (
    <section className={`nl-strip${compact ? " is-compact" : ""}`} aria-label={label} data-no-page-swipe="" data-keep-clear="">
      {strip.zoomed ? (
        <div className="nl-strip-trail">
          <button type="button" className="nl-link" data-strip-back="" onClick={() => setZoom(false)}>{copy.trailAll} ›</button>
          <span>{copy.zoomedTop(strip.segments.length, amount(strip.shownTotalMinor))}</span>
        </div>
      ) : null}
      {scrubbed ? (
        <div className="nl-strip-magnifier" role="status">
          <div className="nl-strip-readout">
            <strong>{scrubbed.label}</strong>
            <span>{areTotalsVisible ? `${money(scrubbed.valueMinor)} · ${scrubbed.share}` : scrubbed.share}</span>
          </div>
          <div className="nl-strip-band" aria-hidden="true">
            {band.map((segment, offset) => (
              <span
                key={segment.key}
                className={`nl-strip-band-part${bandStart + offset === scrub ? " is-under" : ""}${segment.isRest ? " is-rest" : ""}`}
                style={{ flexGrow: Math.max(segment.width, 0.08), background: colour(segment) }}
              >
                {segment.label}
              </span>
            ))}
          </div>
          <p className="nl-strip-holding">{copy.holding}</p>
        </div>
      ) : null}
      {/* The bar is for a finger (tap a colour, hold to magnify); the words
          under it are the buttons a keyboard and a screen reader use. */}
      <div
        ref={barRef}
        className="nl-strip-bar"
        aria-hidden="true"
        {...hold}
        onClick={(event) => pick(strip.segments[segmentIndexAt(strip.segments, fractionAt(event.clientX))])}
      >
        {strip.segments.map((segment, index) => (
          <span
            key={segment.key}
            className={`nl-strip-part${segment.isRest ? " is-rest" : ""}${faded(segment) ? " is-faded" : ""}${scrub === index ? " is-under" : ""}`}
            style={{ flexGrow: segment.width, background: faded(segment) ? undefined : colour(segment) }}
            data-strip-part={segment.label}
          />
        ))}
      </div>
      <div className="nl-strip-words">
        {strip.segments.map((segment) => (
          <button
            key={segment.key}
            type="button"
            className={`nl-strip-word${segment.isRest ? " is-rest" : ""}${isSelected(segment) ? " is-selected" : ""}${faded(segment) ? " is-faded" : ""}`}
            style={/** @type {import("react").CSSProperties} */ ({
              "--nl-word-size": `${segment.word.size}px`,
              "--nl-word-weight": isSelected(segment) ? 900 : segment.word.weight,
              color: faded(segment) ? undefined : colour(segment)
            })}
            aria-pressed={segment.isRest ? undefined : isSelected(segment)}
            aria-label={segment.isRest ? copy.more(segment.count) : `${segment.label}, ${segment.share}`}
            data-strip-word={segment.isRest ? "more" : segment.label}
            onClick={() => pick(segment)}
          >
            <span className="nl-strip-name">{segment.label}</span>
            {segment.isRest ? null : <span className="nl-strip-share">{segment.shareNumber}</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

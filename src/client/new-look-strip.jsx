import { useMemo, useRef, useState } from "react";

import { newLookCopy } from "./copy/new-look-copy";
import { buildStrip, segmentIndexAt } from "./new-look-strip-model";
import { useHold } from "./new-look-hold";

const copy = newLookCopy.strip;
const moneyFormat = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });
const money = (minor) => moneyFormat.format(minor / 100);

// A category's colour as the colour preset shows it (palette-colour.js),
// read from the category list. Written here rather than imported: a module
// the first screen and this lazy chunk both import is split into a
// first-screen file of its own (scripts/check-initial-bundle.mjs).
function categoryColour(categories, name) {
  const hex = (categories ?? []).find((category) => category.name === name)?.colorHex;
  return typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `var(--cat-${hex.slice(1).toLowerCase()}, ${hex})` : "var(--muted)";
}
// The magnifier shows this many segments around the one under the thumb.
const BAND_SIZE = 5;

/**
 * The strip (design.md "New look", "The strip"): one thin bar in category
 * colours with name pills and shares under it. A tap on a colour or a name
 * shows only that category (`onPick`); "everything else" zooms into the
 * rest with an "all › everything else" trail; a hold magnifies the bar with
 * a readout of the category under the thumb, and letting go picks it.
 * Shares stay when money is hidden; amounts do not.
 * @param {{ share: any[], categories: any[], selected?: string[], onPick: (categoryName: string) => void, label?: string, areTotalsVisible: boolean }} props
 */
export function NewLookStrip({ share, categories, selected = [], onPick, label = copy.label, areTotalsVisible }) {
  const [zoom, setZoom] = useState(false);
  const [scrub, setScrub] = useState(/** @type {number | null} */ (null));
  const barRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const scrubRef = useRef(/** @type {number | null} */ (null));
  const strip = useMemo(() => buildStrip(share, { zoom }), [share, zoom]);
  const colourOf = useMemo(() => {
    const colours = new Map();
    for (const item of [...buildStrip(share).segments, ...buildStrip(share, { zoom: true }).segments]) {
      if (!item.isRest) colours.set(item.key, categoryColour(categories, item.categoryName));
    }
    return colours;
  }, [categories, share]);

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
  const swatch = (segment) => (segment.isRest ? undefined : colourOf.get(segment.key));

  return (
    <section className="nl-strip" aria-label={label} data-no-page-swipe="">
      {strip.zoomed ? (
        <div className="nl-strip-trail">
          <button type="button" className="nl-link" onClick={() => setZoom(false)}>{copy.trailAll}</button>
          <span aria-hidden="true"> › </span>
          <span>{copy.trailRest}</span>
        </div>
      ) : null}
      <div className="nl-strip-top">
        <span>{strip.zoomed ? copy.zoomedTop(strip.segments.length, amount(strip.shownTotalMinor)) : copy.spent(amount(strip.totalMinor))}</span>
      </div>
      {scrubbed ? (
        <div className="nl-strip-magnifier" role="status">
          <div className="nl-strip-readout">
            <strong>{scrubbed.isRest ? copy.everythingElse(scrubbed.count) : scrubbed.label}</strong>
            <span>{areTotalsVisible ? `${money(scrubbed.valueMinor)} · ${scrubbed.share}` : scrubbed.share}</span>
          </div>
          <div className="nl-strip-band" aria-hidden="true">
            {band.map((segment, offset) => (
              <span
                key={segment.key}
                className={`nl-strip-band-part${bandStart + offset === scrub ? " is-under" : ""}${segment.isRest ? " is-rest" : ""}`}
                style={{ flexGrow: Math.max(segment.width, 0.08), background: swatch(segment) }}
              >
                {segment.isRest ? copy.trailRest : segment.label}
              </span>
            ))}
          </div>
          <p className="nl-strip-holding">{copy.holding}</p>
        </div>
      ) : null}
      {/* The bar is for a finger (tap a colour, hold to magnify); the
          pills under it are the buttons a keyboard and a screen reader use. */}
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
            className={`nl-strip-part${segment.isRest ? " is-rest" : ""}${anySelected && !isSelected(segment) ? " is-dimmed" : ""}${scrub === index ? " is-under" : ""}`}
            style={{ flexGrow: segment.width, background: swatch(segment) }}
            data-strip-part={segment.isRest ? "everything else" : segment.label}
          />
        ))}
      </div>
      <div className="nl-strip-pills">
        {strip.segments.map((segment) => (
          <button
            key={segment.key}
            type="button"
            className={`nl-strip-pill${isSelected(segment) ? " is-selected" : ""}${anySelected && !isSelected(segment) ? " is-dimmed" : ""}`}
            aria-pressed={segment.isRest ? undefined : isSelected(segment)}
            data-strip-pill={segment.isRest ? "everything else" : segment.label}
            onClick={() => pick(segment)}
          >
            <span className={`nl-strip-dot${segment.isRest ? " is-rest" : ""}`} style={{ background: swatch(segment) }} aria-hidden="true" />
            <span className="nl-strip-name">{segment.isRest ? copy.everythingElse(segment.count) : segment.label}</span>
            <b>{segment.share}</b>
          </button>
        ))}
      </div>
    </section>
  );
}

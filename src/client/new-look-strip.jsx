import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";

import { newLookCopy } from "./copy/new-look-copy";
import { buildStrip, categoryColour, fitWordCount, restCategoryNames, segmentIndexAt } from "./new-look-strip-model";
import { useHold } from "./new-look-hold";

// The donut loads on the first tap of the bar, never before.
const NewLookStripDonut = lazy(() => import("./new-look-strip-donut.jsx"));

const copy = newLookCopy.strip;
const moneyFormat = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD" });
const money = (minor) => moneyFormat.format(minor / 100);
// The magnifier shows this many segments around the one under the thumb.
const BAND_SIZE = 5;

/**
 * The strip (design.md "New look", "The strip"; owner change 2026-12-18):
 * one thin bar in category colours, and under it the category names
 * themselves as plain words in their colours, sized and weighted by share,
 * each followed by its small share number ("bills 32", "<1"). A tap on a
 * word (or a colour) shows only that category (`onPick`): on Entries the
 * word goes heavy and the rest fade to grey, a second tap clears it. More
 * than seven: the top six and "+N more", which zooms the bar and the words
 * into the rest with "all ›" to go back. A hold on the bar magnifies it
 * with a readout of the category under the thumb; letting go picks it. A
 * tap on the bar opens it into a donut with every category
 * (new-look-strip-donut.jsx); "close" folds it back.
 * Shares stay when money is hidden; amounts do not.
 * Compact (Home's month block): one line, as many whole words as fit (at
 * least two, measured; owner decision 2026-12-19) and "+N more".
 * With `onZoom` the page owns the zoom (owner decision, 2026-12-19): Entries
 * reads it from its category filter (`zoomFrom`, where the zoom starts in
 * the strip's order, null when out), so "+N more" and "all ›" change the
 * list; Home's "+N more" opens Entries instead.
 * @param {{ share: any[], categories: any[], selected?: string[], onPick: (categoryName: string) => void, label?: string, areTotalsVisible: boolean, compact?: boolean, filter?: string[], zoomFrom?: number | null, onZoom?: (on: boolean, restNames: string[]) => void }} props
 */
export function NewLookStrip({ share, categories, selected = [], onPick, label = copy.label, areTotalsVisible, compact = false, filter = undefined, zoomFrom = null, onZoom = undefined }) {
  const [ownZoom, setOwnZoom] = useState(false);
  const zoom = onZoom ? zoomFrom !== null : ownZoom;
  const [open, setOpen] = useState(false);
  // The donut shows the page's category filter (Entries), else what is picked.
  const donutFilter = filter ?? selected;
  const fit = useCompactFit(compact, share);
  const top = compact ? fit.top : undefined;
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

  if (open) {
    return (
      <section className={`nl-strip is-open${compact ? " is-compact" : ""}`} aria-label={label} data-no-page-swipe="" data-keep-clear="">
        <Suspense fallback={null}>
          <NewLookStripDonut
            share={share}
            categories={categories}
            selected={selected}
            filter={donutFilter}
            top={top}
            areTotalsVisible={areTotalsVisible}
            onPick={onPick}
            onRest={() => setZoom(true)}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      </section>
    );
  }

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
        data-strip-open=""
        onClick={() => setOpen(true)}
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
      {compact ? <MeasureRow share={share} measureRef={fit.measureRef} /> : null}
    </section>
  );
}

// Home's one-line strip shows as many whole words as fit: every word and
// the widest "+N more" are laid out once, out of sight, in one line, and
// fitWordCount picks the count from their edges. Measured again when the
// strip's width or the words' font changes.
function useCompactFit(compact, share) {
  const measureRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [top, setTop] = useState(4);
  useLayoutEffect(() => {
    const row = measureRef.current;
    const words = row?.previousElementSibling;
    if (!compact || !row || !(words instanceof HTMLElement)) return undefined;
    const measure = () => {
      const parts = [...row.children].map((node) => /** @type {HTMLElement} */ (node));
      const rest = parts.pop();
      if (!rest || !parts.length) return;
      const rights = parts.map((node) => node.offsetLeft + node.offsetWidth);
      const gap = parts.length > 1 ? parts[1].offsetLeft - rights[0] : 0;
      const shown = fitWordCount({ rights, gap, restWidth: rest.offsetWidth, available: words.clientWidth });
      setTop((current) => (current === shown ? current : shown));
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(words);
    observer?.observe(row);
    document.fonts?.ready.then(measure).catch(() => {});
    return () => observer?.disconnect();
  }, [compact, share]);
  return { top, measureRef };
}

function MeasureRow({ share, measureRef }) {
  const all = useMemo(() => buildStrip(share, { top: Number.MAX_SAFE_INTEGER, wordMax: 18 }), [share]);
  const restCount = Math.max(2, all.segments.length - 2);
  return (
    <div ref={measureRef} className="nl-strip-words nl-strip-measure" aria-hidden="true">
      {all.segments.map((segment) => (
        <span
          key={segment.key}
          style={/** @type {import("react").CSSProperties} */ ({ "--nl-word-size": `${segment.word.size}px`, "--nl-word-weight": segment.word.weight })}
        >
          <span className="nl-strip-name">{segment.label}</span>
          <span className="nl-strip-share">{segment.shareNumber}</span>
        </span>
      ))}
      <span><span className="nl-strip-name">{`+${restCount} more`}</span></span>
    </div>
  );
}

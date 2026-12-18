import { useMemo, useState } from "react";

import { newLookCopy } from "./copy/new-look-copy";
import { NewLookStrip } from "./new-look-strip";
import { describeStripFilter, nextStripFilter, stripZoomForFilter } from "./new-look-strip-model";

/**
 * The Entries strip as the category filter (owner decision, 2026-12-19;
 * design.md "New look", "The strip"): its zoom is read from the filter
 * (`stripZoomForFilter`), so clearing it in the filters sheet zooms the
 * strip out, and every tap sets the filter (`nextStripFilter`): "+N more"
 * the N smaller categories, a word inside the zoom that one and the same
 * word again the N, "all ›" none. Where the last zoom started is kept so
 * one category picked inside it stays inside.
 * @param {{ share: any[], categories: any[], filter: string[], onFilter: (categoryNames: string[]) => void, areTotalsVisible: boolean }} props
 */
export function NewLookStripFilter({ share, categories, filter, onFilter, areTotalsVisible }) {
  const [lastFrom, setLastFrom] = useState(/** @type {number | null} */ (null));
  const zoom = useMemo(() => stripZoomForFilter(share, filter, { lastFrom }), [filter, lastFrom, share]);
  const tap = (input) => {
    const next = nextStripFilter({ share, categories: filter, zoom, tap: input });
    setLastFrom(next.from);
    onFilter(next.categories);
  };
  return (
    <NewLookStrip
      share={share}
      categories={categories}
      selected={zoom ? (zoom.picked ? [zoom.picked] : []) : filter}
      filter={filter}
      areTotalsVisible={areTotalsVisible}
      zoomFrom={zoom?.from ?? null}
      onZoom={(on) => tap(on ? { rest: true } : { back: true })}
      onPick={(categoryName) => tap({ categoryName })}
    />
  );
}

/**
 * The filters row's words for a category filter the strip set, when it is
 * the only filter: "11 smaller categories", or the one category. Anything
 * else keeps the row's own words (`fallback`).
 * @param {{ share: any[], filter: string[], activeFilterCount: number, fallback: string }} props
 */
export function NewLookFilterWords({ share, filter, activeFilterCount, fallback }) {
  return stripFilterWords(share, filter, activeFilterCount) || fallback;
}

/** The words NewLookFilterWords shows, "" to keep the row's own. */
export function stripFilterWords(share, filter, activeFilterCount) {
  if (activeFilterCount !== 1) return "";
  const described = describeStripFilter(share, filter);
  if (!described) return "";
  return "smaller" in described ? newLookCopy.strip.smallerCategories(described.smaller) : described.name;
}

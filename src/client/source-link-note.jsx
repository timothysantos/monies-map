// A quiet link back to where a purchase came from (DOMAIN.md "Source
// Link"): the page the household listed in Settings, opened in a new tab
// and told nothing about this page. Monies Map never fetches it.
import { openReceiptIn, openTripIn } from "./copy/source-link-copy";

/** @param {{ link?: { label: string, url: string } | null, className?: string, trip?: boolean }} props */
export function SourceLinkNote({ link, className = "", trip = false }) {
  if (!link?.url || !/^https:\/\//.test(link.url)) return null;
  return (
    <p className={`lsd-note source-link-note ${className}`.trim()} data-source-link="">
      <a href={link.url} target="_blank" rel="noopener noreferrer">{trip ? openTripIn(link.label) : openReceiptIn(link.label)}</a>
    </p>
  );
}

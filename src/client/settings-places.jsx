import { ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";

import { settingsMessages } from "./copy/en-SG-settings";

// The new look's way to the pages its word bar does not name (owner
// decision, 2026-12-18; design.md "New look", "Settings, Help and Ask"):
// three rows at the top of Settings, drawn as its rows, each opening the
// existing page. Subscriptions and bills opens as Summary's card sheet, as
// its tile does (#summary-subs, Back closes it). Shown only while the new
// look is on: with it off Settings is unchanged.

// summaryTileHash("subs") (summary-card-order.js), written out: importing
// that first-screen module here would split it, and what it shares with
// Summary, into first-screen files of their own (npm run check:bundle).
const SUBSCRIPTIONS_SHEET_HASH = "#summary-subs";
/** @param {{ viewId?: string | null }} props */
export function SettingsPlaces({ viewId = null }) {
  const search = viewId ? `?${new URLSearchParams({ view: viewId }).toString()}` : "";
  const places = [
    { key: "subscriptions", label: settingsMessages.places.subscriptions, to: { pathname: "/summary", search, hash: SUBSCRIPTIONS_SHEET_HASH }, state: { summaryTile: true } },
    { key: "check", label: settingsMessages.places.check, to: { pathname: "/check", search } },
    { key: "help", label: settingsMessages.places.help, to: { pathname: "/faq", search } }
  ];
  return (
    <nav className="settings-list settings-places" aria-label={settingsMessages.places.label}>
      {places.map((place) => (
        <section key={place.key} className="settings-section">
          <Link className="settings-section-toggle" to={place.to} state={place.state} data-settings-place={place.key}>
            <span className="settings-section-title">{place.label}</span>
            <span className="settings-section-value">
              <ChevronRight size={16} aria-hidden="true" />
            </span>
          </Link>
        </section>
      ))}
    </nav>
  );
}

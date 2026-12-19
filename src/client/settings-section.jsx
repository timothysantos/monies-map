import { useEffect, useRef } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { settingsMessages } from "./copy/en-SG-settings";
import { useNewLookDesk } from "./new-look-switch";
import { PAGE_FLAG, pageFlagRef } from "./page-flags";
import { ScreenErrorBoundary } from "./screen-error-boundary";
import { MetaChip } from "./ui-components";

// One Settings section in the page's list (design.md, "Lead · Support ·
// Detail"; "Settings"). Closed, it is one 48 px row in the list: the title on
// the left, a short status word on the right ("Ethan, Serene", 6, "1 to
// check") and a chevron. Open, the row stays in place (tinted, chevron down)
// and the section's body unfolds under it. The title stays an h3 inside the
// toggle button so specs and assistive tech name the section by it.
//
// The list's rounded groups come from CSS in settings-route.css: a run of
// closed rows is one group, and an open section's body breaks the run.
// That keeps every row a stable element, so focus stays on the toggle that
// was pressed.
/**
 * @param {{
 *   id?: string, title: string, value?: any, valueTone?: string,
 *   isOpen: boolean, onToggle: () => void, className?: string, children?: any
 * }} props
 */
export function SettingsSection({ id, title, value = null, valueTone = undefined, isOpen, onToggle, className = "", children = null }) {
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  // On the new look's desk the open body is the right column (design.md
  // "New Look", "Desktop"): like everything there, it takes focus as it
  // opens, and Escape closes it and gives focus back to its row.
  const inDeskColumn = useNewLookDesk();
  const toggleRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const bodyRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  useEffect(() => {
    if (isOpen && inDeskColumn) bodyRef.current?.focus({ preventScroll: true });
  }, [inDeskColumn, isOpen]);
  const closeOnEscape = (event) => {
    // A dialog or menu opened from the section handles its own Escape.
    // (a portalled one bubbles here through React, so only keys from the
    // body's own elements count).
    if (!inDeskColumn || event.key !== "Escape" || event.defaultPrevented || !bodyRef.current?.contains(event.target)) return;
    event.preventDefault();
    onToggle();
    toggleRef.current?.focus({ preventScroll: true });
  };
  const flagRef = pageFlagRef(PAGE_FLAG.deskColumn, bodyRef);
  return (
    <section id={id} className={`settings-section${isOpen ? " is-open" : ""}${className ? ` ${className}` : ""}`}>
      <button ref={toggleRef} type="button" className="settings-section-toggle" onClick={onToggle} aria-expanded={isOpen}>
        <h3 className="settings-section-title">{title}</h3>
        <span className="settings-section-value">
          {value ? (valueTone ? <MetaChip tone={valueTone}>{value}</MetaChip> : <span className="settings-section-status">{value}</span>) : null}
          <Chevron size={16} aria-hidden="true" />
        </span>
      </button>
      {/* On the new look's desk the open body is the right column. */}
      {isOpen ? (
        <div
          className="settings-section-body"
          // Only the desk column holds the page's desk-column flag.
          ref={inDeskColumn ? flagRef : bodyRef}
          tabIndex={inDeskColumn ? -1 : undefined}
          aria-label={inDeskColumn ? title : undefined}
          role={inDeskColumn ? "region" : undefined}
          onKeyDown={inDeskColumn ? closeOnEscape : undefined}
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}

// Contains a crash inside one section (a data shape it cannot draw) so the
// rest of Settings stays usable. The fallback is the app's own "could not be
// shown" panel with Try again and Reload app; it takes the section's place.
/** @param {{ children?: any }} props */
export function GuardedSettingsSection({ children }) {
  return <ScreenErrorBoundary level="section">{children}</ScreenErrorBoundary>;
}

// A titled run of Settings rows (owner sweep, 2026-12-18): the page's rows sit
// in a few plain groups (Household, Things to check, Adding entries, Sorting
// entries, Ask and the app), so a row that needs a look is never row 14 of
// one flat list. Each group is its own rounded list (settings-route.css).
/** @param {{ id: keyof typeof settingsMessages.groups, children?: any }} props */
export function SettingsGroup({ id, children = null }) {
  const headingId = `settings-group-${id}`;
  return (
    <section className="settings-group" aria-labelledby={headingId} data-settings-group={id}>
      <h3 id={headingId} className="settings-group-title">{settingsMessages.groups[id]}</h3>
      <div className="settings-list">{children}</div>
    </section>
  );
}

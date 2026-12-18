import { Ellipsis, Eye, EyeOff, Sparkles } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { messages } from "./copy/en-SG";
import { useMoneyPrivacy } from "./money-privacy";
import { useOverlayTriggerFallback, useShellOverlays } from "./shell-overlays-loader";

// A tab is active on every route it stands for: Summary covers /summary
// (All months) and /month (one month picked), so it lists both route ids.
export function isRouteTabActive(tab, selectedTabId) {
  return (tab.routeIds ?? [tab.id]).includes(selectedTabId);
}

// Route tabs plus the "More pages" menu for the secondary routes. App owns
// the tab list, each link's target (URL normalization) and the warmup
// intent handlers; this component only lays them out. On a phone the
// primary tabs fill the bottom bar, one grid column each, then the •••
// menu (`--primary-tab-count`), so adding a primary tab is one registry line.
// A primary tab marked `phoneOnly` (Ask) shows in the phone's bar only; the
// wide header hides it.
export function ShellRouteTabs({
  primaryTabs,
  secondaryTabs,
  selectedTabId,
  buildTabTarget,
  getNavIntentProps,
  askInProgress = false,
  remindersCount = 0,
  className = "",
  showPhoneOnly = false,
  includeOverflow = true,
  ariaLabel = messages.tabs.ariaLabel
}) {
  // A conversation left in progress on Ask, or a To do this device has not
  // seen: one small accent dot on its tab (the same dot for both), named in
  // the link's label for screen readers.
  const showsAskDot = (tab) => tab.id === "ask" && (askInProgress || remindersCount > 0);
  const askDotLabel = () => {
    if (askInProgress) return remindersCount > 0 ? messages.tabs.askInProgressAndReminders(remindersCount) : messages.tabs.askInProgress;
    return messages.tabs.askReminders(remindersCount);
  };
  const ariaLabelFor = (tab) => (showsAskDot(tab) ? askDotLabel() : undefined);
  const renderTabLabel = (tab) => (
    <span className="tab-label-with-badge">
      {tab.icon === "ask" ? <Sparkles size={15} aria-hidden="true" className="tab-icon" /> : null}
      <span>{tab.label}</span>
      {showsAskDot(tab) ? <span className="tab-dot" aria-hidden="true" /> : null}
    </span>
  );
  const renderTabLink = (tab, className) => {
    const isActive = isRouteTabActive(tab, selectedTabId);
    return (
      <Link
        key={tab.id}
        {...getNavIntentProps(tab.id)}
        className={`${className} ${isActive ? "is-active" : ""}`}
        aria-current={isActive ? "page" : undefined}
        to={buildTabTarget(tab)}
        aria-label={ariaLabelFor(tab)}
      >
        {renderTabLabel(tab)}
      </Link>
    );
  };

  const navRef = useRef(/** @type {HTMLElement | null} */ (null));
  useTightTabs(navRef, includeOverflow, selectedTabId);

  return (
    <nav
      ref={navRef}
      className={`tab-strip ${className}`.trim()}
      aria-label={ariaLabel}
      style={/** @type {import("react").CSSProperties} */ ({ "--primary-tab-count": primaryTabs.length })}
    >
      {primaryTabs.map((tab) => renderTabLink(tab, tab.phoneOnly && !showPhoneOnly ? "tab tab-phone-only" : "tab"))}
      {secondaryTabs.map((tab) => renderTabLink(tab, "tab tab-secondary"))}
      {includeOverflow ? (
        <OverflowMenu modal={selectedTabId === "month" || selectedTabId === "summary"} isActive={secondaryTabs.some((tab) => isRouteTabActive(tab, selectedTabId))}>
          {secondaryTabs.map((tab) => renderTabLink(tab, "tab-overflow-link"))}
          <MoneyMenuRow />
        </OverflowMenu>
      ) : null}
    </nav>
  );
}

// Show or hide money, the last row of the ••• menu on a phone (design.md
// "Phone Chrome"): the phone has no floating eye, so the bottom chrome covers
// less of the page. A wide screen keeps the header's eye and hides this row.
function MoneyMenuRow() {
  const { areTotalsVisible, toggleTotalsVisibility } = useMoneyPrivacy();
  const Icon = areTotalsVisible ? Eye : EyeOff;
  return (
    <button type="button" className="tab-overflow-link tab-overflow-money" aria-pressed={areTotalsVisible} onClick={toggleTotalsVisibility}>
      <Icon size={18} aria-hidden="true" />
      <span>{areTotalsVisible ? messages.shell.hideMoney : messages.shell.showMoney}</span>
    </button>
  );
}

// The ••• trigger and its "More pages" popover, which loads after the first
// screen (shell-overlays-loader.js).
function OverflowMenu({ modal, isActive, children }) {
  const [open, setOpen] = useState(false);
  const overlays = useShellOverlays(open);
  const buttonRef = useRef(/** @type {HTMLButtonElement | null} */ (null));
  const fallbackProps = useOverlayTriggerFallback({ open, onOpen: () => setOpen(true), loaded: Boolean(overlays), buttonRef });
  const trigger = (
    <button ref={buttonRef} type="button" className={`tab tab-overflow-trigger ${isActive ? "is-active" : ""}`} aria-label="More pages" {...(overlays ? {} : fallbackProps)}>
      <Ellipsis size={18} />
    </button>
  );
  if (!overlays) return trigger;
  return (
    <overlays.ShellPopover open={open} onOpenChange={setOpen} modal={modal} trigger={trigger} className="tab-overflow-popover" align="end">
      <div className="tab-overflow-list">{children}</div>
    </overlays.ShellPopover>
  );
}

// When the tabs do not fit their strip, the strip is marked tight and the
// secondary pages move behind "More pages", as on a narrower page. The width
// rules leave a few pixels at 1,100 px at best, and a wider system font
// (Windows, Linux) needs about 30 px more, so the fit is measured, not
// assumed. Toggled on the element itself (no render), re-checked whenever the
// header's width or its period box changes, on each page and once the fonts
// have loaded.
function useTightTabs(navRef, enabled, selectedTabId) {
  useLayoutEffect(() => {
    const nav = navRef.current;
    const bar = nav?.parentElement;
    if (!enabled || !nav || !bar || typeof ResizeObserver === "undefined") return undefined;
    let lastWidth = -1;
    const check = (force = false) => {
      const width = bar.clientWidth;
      if (!force && width === lastWidth) return;
      lastWidth = width;
      nav.classList.remove("is-tight");
      if (nav.scrollWidth > nav.clientWidth + 1) nav.classList.add("is-tight");
    };
    check(true);
    const observer = new ResizeObserver(() => check());
    observer.observe(bar);
    // The period box is sized to its words, which can change after data loads
    // with the header's width unchanged; it never resizes with the tabs.
    const period = bar.querySelector(".period-display");
    const periodObserver = period ? new ResizeObserver(() => check(true)) : null;
    if (period) periodObserver.observe(period);
    let live = true;
    document.fonts?.ready.then(() => { if (live) check(true); });
    return () => {
      live = false;
      observer.disconnect();
      periodObserver?.disconnect();
    };
  }, [enabled, navRef, selectedTabId]);
}

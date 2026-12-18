// The new look's month on Home (design.md "New look", "The month"): what is
// left to spend (the month's spending plan minus what was spent, both from
// Summary's own lead figures, summary-lead-model.js), "about $X a day for N
// days" (owner decision, 2026-12-18: keep the amount a day AND the days
// left), and the money against the month (two rails with one day marker and
// a plain sentence). Pure: the figures come in, nothing is fetched.

// A difference of this many points or fewer reads as "in step".
const IN_STEP_POINTS = 4;

/** Days in a "YYYY-MM" month. */
export function daysInMonth(month) {
  const [year, monthNumber] = String(month).split("-").map(Number);
  if (!year || !monthNumber) return 0;
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

/**
 * @param {{ plannedMinor: number | null | undefined, spentMinor: number | null | undefined, month: string, today: string }} input
 *   today is "YYYY-MM-DD" in the app's time zone (Singapore).
 */
export function buildMonthGauge({ plannedMinor, spentMinor, month, today }) {
  const days = daysInMonth(month);
  const todayMonth = String(today).slice(0, 7);
  // A past month is all gone; a month to come has not started.
  const day = month < todayMonth ? days : month > todayMonth ? 0 : Math.min(days, Number(String(today).slice(8, 10)) || 0);
  // Today still counts as a day to spend in.
  const daysLeft = month === todayMonth ? Math.max(0, days - day + 1) : month > todayMonth ? days : 0;
  const planned = Number.isFinite(plannedMinor) && plannedMinor > 0 ? Math.round(plannedMinor) : 0;
  const spent = Number.isFinite(spentMinor) ? Math.round(spentMinor) : 0;
  const hasPlan = planned > 0;
  const leftMinor = hasPlan ? planned - spent : null;
  const monthShare = days ? day / days : 0;
  const spentShare = hasPlan ? spent / planned : null;
  // Whole dollars, rounded down, so "about" never offers more than is left.
  const perDayMinor = hasPlan && leftMinor > 0 && daysLeft > 0
    ? Math.floor(leftMinor / daysLeft / 100) * 100
    : null;
  const points = spentShare === null ? null : Math.round(spentShare * 100) - Math.round(monthShare * 100);
  return {
    hasPlan,
    plannedMinor: planned,
    spentMinor: spent,
    leftMinor,
    isOver: hasPlan && leftMinor < 0,
    // How full the number is drawn: the share of the plan still left.
    level: hasPlan ? Math.max(0, Math.min(1, leftMinor / planned)) : 0,
    perDayMinor,
    daysLeft,
    day,
    days,
    monthShare,
    spentShare,
    pace: points === null || day === 0
      ? null
      : points > IN_STEP_POINTS
        ? { verdict: "ahead", points }
        : points < -IN_STEP_POINTS
          ? { verdict: "behind", points: -points }
          : { verdict: "in_step", points: Math.abs(points) }
  };
}

/**
 * Which words the month's number takes. With money hidden one neutral label
 * and the days left, whatever the money did: "over the plan" against "left
 * to spend", or an amount a day against none, would show the sign.
 * @returns {{ label: "left" | "over" | "spent" | "hidden", sub: "perDay" | "daysLeft" | "" }}
 */
export function monthGaugeWords(gauge, { moneyShown }) {
  const daysOnly = gauge.daysLeft > 0 ? "daysLeft" : "";
  if (!moneyShown) return { label: "hidden", sub: daysOnly };
  return {
    label: !gauge.hasPlan ? "spent" : gauge.isOver ? "over" : "left",
    sub: gauge.hasPlan && gauge.perDayMinor !== null ? "perDay" : daysOnly
  };
}

// Singapore keeps UTC+8 all year (no daylight saving), the app's time zone.
const APP_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How long until the app's next day starts (a little after midnight). */
export function msUntilNextAppDay(nowMs) {
  const intoDay = ((nowMs + APP_OFFSET_MS) % DAY_MS + DAY_MS) % DAY_MS;
  return DAY_MS - intoDay + 1_000;
}

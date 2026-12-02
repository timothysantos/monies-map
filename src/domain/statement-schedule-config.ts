// When an account's statements are expected (src/domain/statement-schedule.ts).
// These are estimates, which is why every line that uses them says "around":
// banks publish the PDF a few days after the statement closes, and we do not
// know each bank's exact day. A change here is a one-line edit that
// tests/statement-schedule.test.mjs then pins.
export const STATEMENT_SCHEDULE_CONFIG = Object.freeze({
  // Days between a statement's closing day and the day it can be downloaded.
  publishLagDays: 3,
  // How many of the latest saved statements set the usual closing day (the
  // middle of their end days), so a day that drifts (9th to 11th) settles.
  closingDaySample: 3
});

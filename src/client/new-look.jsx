// The new look's one way in (design.md "New look"): everything it adds loads
// from here with a dynamic import, and only while Settings' "Try the new
// look" is on for this device (new-look-switch.js). With the switch off
// nothing here is downloaded (tests/first-screen-structure.test.mjs).
//
// Each page group's look is CSS only, scoped under html[data-new-look] (set
// by the switch at boot), so it changes nothing while the switch is off. All
// four land with the shell, so no page draws a frame in the old look first:
// Entries' and Splits' come in this chunk; Imports' and Settings' the switch
// starts beside it (new-look-switch.js). The component layers (sheets and
// buttons, ...) come after the pages', which keep only what is their own.
import "./new-look.css";
import "./new-look-entries.css";
import "./new-look-splits.css";
import "./new-look-strip.css";
import "./new-look-sheet.css";
// Fields, amounts, choices and switches, keyed by component (any page).
import "./new-look-fields.css";
// Lists, menus and states (figure menu, choosers, empty and loading).
import "./new-look-lists.css";
// The desk (rail, page and right column) comes last: it places the frames
// above, never restyles them.
import "./new-look-desk.css";

export { NewLookShell } from "./new-look-shell";
export { NewLookHome } from "./new-look-home";
export { NewLookStrip } from "./new-look-strip";
export { NewLookFilterWords, NewLookStripFilter } from "./new-look-strip-filter";
export { UndoBarHost } from "./undo-bar";

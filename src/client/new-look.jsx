// The new look's one way in (design.md "New look"): everything it adds loads
// from here with a dynamic import, and only while Settings' "Try the new
// look" is on for this device (new-look-switch.js). With the switch off
// nothing here is downloaded (tests/first-screen-structure.test.mjs).
export { NewLookShell } from "./new-look-shell";
export { NewLookHome } from "./new-look-home";
export { NewLookStrip } from "./new-look-strip";
import "./new-look.css";
import "./new-look-entries.css";

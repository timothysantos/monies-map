// The Worker's module as deployed (every wrangler config's "main"): the app's
// fetch handler, and IntakeEntrypoint, reachable only through a service
// binding from another Worker on this account (src/intake-entrypoint.ts).
// Tests import src/index.ts directly, outside the Workers runtime.
export { default } from "./index";
export { IntakeEntrypoint } from "./intake-entrypoint";

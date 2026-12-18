# Refactor Decisions

This document records the current intended answers to the remaining design
questions before the first slice refactor lands.

It is narrower than `docs/architecture.md`, `docs/code-spec.md`, and
`docs/implementation-order.md`. Those docs define the plan. This one answers
the open shape questions that are still likely to cause drift if left implicit.

Use this document with:

- [`docs/preimplementation-checklist.md`](./preimplementation-checklist.md)
- [`docs/known-coupling-targets.md`](./known-coupling-targets.md)
- [`docs/implementation-prompt-template.md`](./implementation-prompt-template.md)

## 1. App Shell Shape

Current intended shape:

- `App.jsx` remains the route shell, top-level composition layer, and
  migration bridge.
- `App.jsx` should own route selection, shell-level loading, and cross-tab
  coordination.
- if a slice introduces a replacement path, the old path must be removed in
  the same slice once the new path passes the slice tests; compatibility
  fallbacks are not allowed to linger as hidden debt.
- Slice-specific query orchestration, data shaping, and invalidation should move
  out of `App.jsx` as each slice gets its own query boundary.

Do not keep:

- page-specific shaping logic that belongs to a slice
- mutation invalidation rules that only one slice needs
- derived state graphs that can live in selectors or slice helpers

Exit signal:

- `App.jsx` reads like shell composition, not like a hidden dashboard service.

## 2. Shared Helpers

Current intended rule:

- a helper stays shared only if at least two slices need the same stable
  concept and the public API stays small.
- otherwise the helper belongs behind a slice deep module.

Shared helper candidates should be judged by:

- whether the helper is truly domain-stable
- whether the helper hides query, state, and mutation details cleanly
- whether the helper can be named in `DOMAIN.md`
- whether the helper is still used without becoming a dependency knot

Do not keep shared:

- logic that only looks shared because the current app is still monolithic
- helpers that mix formatting with persistence or invalidation

Exit signal:

- `monies-client-service.js` stays thin and intentional, not a dumping ground.

## 3. Mobile Flows

Current intended rule:

- a mobile flow is a distinct workflow only when the container, workflow lock,
  or save/dismiss behavior materially differs from desktop.
- a mobile flow is a wrapper when it is only a responsive container around the
  same underlying workflow state and contract.

Decision rule:

- if the workflow must survive refresh, broadcast invalidation, or sheet close
  differently on mobile, treat it as a separate workflow.
- if only layout changes, treat it as the same workflow with a responsive
  wrapper.

Practical targets:

- entries quick entry and entry edit are protected workflows on mobile.
- month and split dialogs are separate only where their save, dismiss, or
  focus contracts differ in behavior, not merely in layout.

Exit signal:

- mobile-specific code is present only where the workflow behavior actually
  differs.

## 4. Money Editing Primitive

Current intended rule:

- money editing should converge on one shared draft contract for the common
  behavior: type a replacement value, preserve the draft while editing, and
  normalize on blur.
- the primitive should track both visible draft text and minor-value state.

Required behavior:

- replacement typing should not require select-all.
- backspace and overwrite should work naturally.
- blur should normalize the visible string.
- shared behavior should work across entries, month budgets, splits, and import
  reconciliation fields.

Do not keep:

- ad hoc money-input behavior that resets the draft differently in each slice
- focus handling that forces select-all as the default interaction

Exit signal:

- money fields behave consistently across core workflows, even if the container
  differs.

## 5. Bootstrap Dependencies

Current intended rule:

- bootstrap is compatibility only, not the target architecture.
- slice work should cut over to the new path in the same change whenever
  possible instead of keeping both old and new paths alive.
- any bootstrap dependency that survives a slice move is a bug unless the same
  slice explicitly documents why the old path must remain and removes it before
  the slice is considered complete.

Migration rule:

- the first slice should reduce bootstrap usage, not add a new hidden fallback.
- after a slice has a query boundary, that slice should own its route data and
  invalidation.
- if a page still needs bootstrap during migration, the fallback must be narrow
  and obvious in the code, and it must be deleted in the same slice once the
  replacement passes the slice tests.
- legacy routes and links are temporary migration debt, not a safety layer.
- delete legacy routes once the replacement path is proven in the same slice.

Exit signal:

- `bootstrap` no longer acts as the default source for unrelated screens.

## 6. Invalidation Shape

Current intended rule:

- use the narrowest exact query key set that can be defended by the scenario
  catalog and current behavior guardrails.
- broad query buckets are migration scaffolding, not the final contract.

Decision rule:

- if a mutation only affects one slice, invalidate that slice and only the
  dependent slices named in the query map.
- if the mutation affects a shared aggregate, invalidate the aggregate query
  explicitly rather than falling back to a broad bucket.
- if a workflow lock is active, mark stale first and defer visible replacement.

Exit signal:

- invalidation is readable from the mutation site without guessing which other
  page happened to depend on it.

## 7. Import Account Creation Refresh Exception

Current intended rule:

- imports commit and rollback should use narrow slice invalidation, not shell
  refresh.
- creating a new account from within the imports workflow is a special case
  because it changes shared account metadata that the shell and other slices
  consume.
- that special case should be isolated behind a named helper and treated as an
  exception, not a pattern to reuse casually.

Why:

- the imports workflow can create a new account that must appear in account
  selectors and other shared reference DTOs immediately.
- a shell refresh is acceptable for that specific metadata change, but it must
  stay narrowly scoped to account creation.

Exit signal:

- `refreshShell: true` appears only in the named import account-creation refresh
  plan, not in general import commit / rollback flow.

## 8. Navigation: One Summary Tab For Summary And Month

Decision (owner-approved, 2026-10-11):

- Summary and Month are one `Summary` tab. Its month choice is "All months"
  (the Summary page) or one month of the header's range (the Month page).
- The two routes stay: `/summary` is All months and `/month?month=YYYY-MM`
  a picked month, so bookmarks, the Shortcut and guide links keep working
  and the URL stays the source of truth. The route registry maps one tab to
  both route ids (`routeIds`); no route was renamed and no page DTO changed.
- The header keeps the range on both routes. The month is picked in the
  phone's floating island (with a "Pick a month" sheet) or the desktop month
  row under the header. A month choice pins the range into the URL.
- The phone's bottom bar holds the primary tabs (Summary, Entries, Splits)
  plus the ••• menu; its grid has one column per primary tab, so the Ask
  tab another branch adds is one `primary: true` registry line.
- Spending Mix lost its own month chips: the tab's month choice drives it.
  All months shows the range; a picked month shows that month in the Month
  content, below the money insights, from the Month page DTO's
  `categoryShareChart` (the same projection as Summary's
  `categoryShareByMonth`, so no request and no wait for the range page).
- With a month picked, the range's Summary page loads beside the Month page
  through the Summary owner; it is optional for the Month page (never its
  error screen), and from All months it is already cached.
- The range nobody chose stays the 12 months ending this month, and the
  page opens on its answer (2026-12-18): the DTO's `focusMonth` makes the
  lead show this month alone while Money insights, the pace and Ask's brief
  keep the history. Continuity is unchanged: a chosen range lives in the URL,
  wins and has no focus. Rejected: a one-month default range (shipped first
  on the branch; it silenced the pace, the history-based insights and Ask's
  brief), and opening the Summary tab on the Month page (`/month`), which
  would land the first screen on a lazy route the bundle budget does not
  measure and break "the Summary tab link always opens `/summary`".

Rejected:

- a Range / Month segmented switch on the page (the first prototype): it
  added a control above every Summary and Month page for what the island
  already holds.
- renaming `/month`: it would break saved links and the Shortcut.

Details: design.md, "Summary Tab Month Choice"; `docs/flows/summary-flow.md`
and `docs/flows/month-flow.md`.

## 9. What This Means For The First Slice

For the first slice refactor:

- keep the shell and compatibility shape in `App.jsx` only as long as needed
- move slice-specific query and mutation work behind the slice boundary
- use the shared money primitive where it exists; otherwise add it as a small
  shared helper with explicit tests
- remove hidden broad invalidation as soon as the slice owns its query contract

## 10. Stop Condition

If the code proves one of these decisions wrong, update this document before
continuing the refactor.

## Route-owned phone plan actions (2026-10-16)

Keep the shell's island host free of plan draft state. Month portals its existing
mode choice into it; Plan Studio portals Undo from its own held-change history.
The route publishes saving state so both actions respect the existing save lock,
even though the portal is outside its inert subtree. List edits retain their
existing save semantics and do not gain a fabricated undo history.

The filter context line and View and scope body share one resolved lazy boundary.
A summary tap mounts/focuses search synchronously; the body captures the opening
intent once. Avoid a second lazy import between that tap and field focus, and
never re-derive activation intent while the person edits the open sheet.

## Phone chrome is one dock (2026-12-18)

The owner's app-wide audit found the phone's bottom chrome covering about
19% of the screen (25% with the round money and + buttons). Decision, built
without a mock-up under the owner's "build on my recommendations" rule and
recorded in design.md "Phone Chrome": the Support bar sits on the tab bar
as one dock, the money eye moves into the ••• menu (`MoneyMenuRow`), the
Entries + and Splits' "Add expense" sit beside the bar instead of above
it, and the bar drops its month arrows (the header has them; the Summary
tab's chip opens Pick a month). This is CSS and markup inside the existing
shell components: no new first-screen module, no new state, the same URL
params. A later merge of the tab bar and the Support bar into one element
would be the next step if the owner wants the last 4 px and one surface.

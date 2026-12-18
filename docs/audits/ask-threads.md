# Ask threads: storage and privacy

Owner decision, 2026-12-18 (the new-look redesign): Ask conversations become
threads tied to the page they started on, archived by themselves after 7 days
unopened, never deleted by archiving. DOMAIN.md "Ask Thread";
`docs/flows/ask-flow.md` "Threads".

## Where threads live, and why that meets the AI storage rule

AGENTS.md ("Optional AI Assistance"): never persist prompts, responses,
images or files unless a reviewed design changes that rule. That rule is
about the server.

- Before this change Ask conversations were never on the server: the
  conversation store mirrors to the tab's sessionStorage only
  (`monies.askConversation.v1`), and the turn route reads the bounded recent
  conversation per request and keeps none of it. Checked: no route or table
  stores conversation text.
- Threads stay on the device too: localStorage `monies.askThreads.v1`
  through `deviceStorage()`. No request sends the thread store or a thread
  id; nothing new goes to the AI provider. A message the person sends still
  goes to the turn route exactly as before. The browser spec checks that no
  request body carries the store key or a thread id.
- What changes: with the new look on, the conversation's text now outlives
  the browser tab on this device (up to the cap), where before it was gone
  when the tab closed. This is the owner-approved behaviour of threads; with
  the new look off nothing is written.

## What a thread keeps

The conversation store's own item rules (`storableThreadItems`): the
person's messages, Ask's notes and answers, money answers, plan drafts and
turn drafts with settled statuses, at most 60 items, text clamped to 1,000
characters. Never a photo, audio, any blob: or data: value, a status line,
the entry card or the words typed but not sent. Read back through the same
checks; anything unreadable, another version, or a page path that is not an
app path (`//host`, a scheme, a backslash) is dropped.

## Caps and removal

At most 40 threads and 200,000 characters. Over either, the oldest archived
thread goes first, then the oldest by last message; the thread just written
stays and, alone over the size cap, loses its oldest messages. That is the
only way a thread is removed; archiving never removes anything.

## Failure

Every storage access is in try/catch. Blocked storage (Safari with cookies
blocked) or a full store: threads live in memory for the page's life, and a
failed write is not read back over by older stored data.

## Money hidden

Titles and put-away chips cover every number (amounts as people type them,
"12.50", "$12.50", "SGD 1,200", "3k") while money is hidden, or use the
words the page showed in place of a money question.

## Unverified / open

- A shared device: threads are per browser profile, not per person. Anyone
  using the same browser sees the household's threads, as they would see
  the app itself. A "forget my conversations" control is not built (no
  visible UI without approval).
- Two tabs writing at once: each operation re-reads the store first, so a
  write from another tab is usually kept, but two writes in the same moment
  can lose one thread update.
- A thread reopened days later may hold a plan draft or turn draft still
  marked draft; saving it goes through the same stale checks the tab's
  conversation has (a save that already landed is refused as stale).
- `isNewLook()` is a stub (`src/client/new-look-switch.js`, key
  `monies.newLook.v1`) until the shell branch's switch lands.

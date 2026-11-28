# Setting up an assistant to send receipts (one page)

For the person who uses Monies Map. Works with any assistant that can run a
command on your computer (Codex, Claude Code, or similar). It reads your
receipt photos; Monies Map checks and saves what it read. Monies Map makes
no AI call for this and uses none of its daily allowance.

1. In Monies Map, open **Settings**, then **Receipts from an assistant**.
2. Choose whose key it is and give it a name you will recognise (like
   "Laptop assistant"), then tap **Make a key**. The key is shown once:
   tap **Copy key**.
3. On your computer, make the folder `~/.config/monies-map` and save the key
   in a file named `assistant-key` in it (just the key, nothing else). Keep
   it out of any project folder. On a Mac:
   `mkdir -p ~/.config/monies-map && pbpaste > ~/.config/monies-map/assistant-key && chmod 600 ~/.config/monies-map/assistant-key`
4. Copy the **Address** shown beside the key into a file named `intake-url`
   in the same folder.
5. Optional: if the app or page where you keep your receipts should be
   linked from your entries, add its address (like
   `https://receipts.example`) under **Where receipts come from**. With
   nothing there, no link is kept.
6. Tell your assistant: "Read `assistant-intake/README.md` in the Monies Map
   repository, then read these receipt photos and send them with
   `node assistant-intake/send.mjs`." Never paste the key into the chat.
7. Check the reply: each purchase says what happened. New ones show as
   **From a receipt · not checked** in Entries until you open and save them
   or the card statement confirms them.

To undo: `node assistant-intake/send.mjs --undo <id>` (or `--undo-batch`
with the batch the reply named), or delete the entry in Entries. To stop a
key: Settings, **Stop this key**; it stops at once.

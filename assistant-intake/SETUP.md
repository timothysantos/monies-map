# Setting up another app to send purchases (one page)

For the person who uses Monies Map. Works with any app or assistant that can
run a command on your computer. It reads your receipts and sends the
purchases (shop, day, total, items, who paid); the receipts themselves stay
with it. Monies Map checks and saves the purchases. Monies Map makes
no AI call for this and uses none of its daily allowance.

1. In Monies Map, open **Settings**, then **Purchases from another app**.
2. Choose whose key it is and give it a name you will recognise (like
   "Travel app"), then tap **Make a key**. The key is shown once:
   tap **Copy key**.
3. On your computer, make the folder `~/.config/monies-map` and save the key
   in a file named `assistant-key` in it (just the key, nothing else). Keep
   it out of any project folder. On a Mac:
   `mkdir -p ~/.config/monies-map && pbpaste > ~/.config/monies-map/assistant-key && chmod 600 ~/.config/monies-map/assistant-key`
4. Copy the **Address** shown beside the key into a file named `intake-url`
   in the same folder.
5. Optional: if the app or page where you keep your receipts should be
   linked from your entries, add its address (like
   `https://receipts.example`) under **Apps that may link back**. With
   nothing there, no link is kept.
6. Optional: for a trip to settle on its own, have it sent with
   `createTrip` and `"ownSplitsGroup": true`, or started by its own id with
   `POST /api/intake/trips` (see README.md, "Trips by your own id"), and check
   first with `node assistant-intake/send.mjs --preview <file>`, which shows
   who would owe whom without saving anything.
7. Tell your app or assistant: "Read `assistant-intake/README.md` in the Monies Map
   repository, then read these receipts and send the purchases with
   `node assistant-intake/send.mjs`." Never paste the key into the chat.
8. Check the reply: each purchase says what happened. New ones show as
   **From <your app> · not checked** in Entries until you open and save them
   or the card statement confirms them.

To undo: `node assistant-intake/send.mjs --undo <id>` (or `--undo-batch`
with the batch the reply named), or delete the entry in Entries. To stop a
key: Settings, **Stop this key**; it stops at once.

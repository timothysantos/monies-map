// An entry's bank state, in plain words (2026-12-18: "provisional" is not a
// word people use). The same words as Ask's saved card ("Ask · not checked
// yet", "Not checked by the bank yet"), so Entries, Imports and Ask name an
// entry the bank has not checked the same way. A checked entry keeps
// "Statement certified".
export const bankStateCopy = {
  imported: "Imported · not checked yet",
  manual: "Not checked by the bank yet"
};

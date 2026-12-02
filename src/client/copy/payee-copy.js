// The words of "Say what this is" and "Who you pay" (DOMAIN.md "Payee Rule";
// owner-approved 2026-12-02, PROPOSAL 1). "Payee" is bank jargon and never
// shows: the list is "Who you pay".

const plural = (count, one, many) => (count === 1 ? one : many);

// What the person said, as the row lines and the import's edit sheet say it.
function said(answer, categoryName) {
  if (answer === "spending") return `spending on ${categoryName}`;
  if (answer === "investing") return "investing";
  return "a move to another card or account of yours";
}

export const payeeCopy = {
  sheet: {
    title: (count) => (count === 1 ? "What is this payment?" : "What are these payments?"),
    lead: (count, accountName, date) => (count === 1
      ? `A payment from ${accountName} on ${date}`
      : `${count} payments from ${accountName}, the latest on ${date}`),
    bankWords: "The bank's words: ",
    transferChip: "Transfer",
    choices: "What these payments are",
    spending: "Spending",
    spendingHint: "Counts as spent, in the category you choose.",
    category: "Category",
    chooseCategory: "Choose a category",
    investing: "Investing",
    investingHint: "Counts as invested, not spent.",
    ownAccount: "Another card or account of yours",
    ownAccountHint: "Stays a move of your own money and is not counted as spent. You won't be asked about it again.",
    remember: (name) => `File later payments to ${name} the same way`,
    rememberShort: "File later payments the same way",
    rememberHint: (accountName) => `Only payments from ${accountName} with these bank words. Change or forget it in Settings, Category matching.`,
    maskedHint: (count) => (count === 1
      ? "The bank hides part of this name, so later payments can't be matched safely. Only this payment changes."
      : `The bank hides part of this name, so later payments can't be matched safely. Only these ${count} payments change.`),
    firstNameHint: (name, accountName) => `The bank only says "${name}", which could be more than one person. Turn this on only if every ${name} you pay from ${accountName} is the same person.`,
    note: (count) => (count === 1
      ? "This changes the payment above. The bank's dates, amounts and words stay as they are."
      : `This changes the ${count} payments above. The bank's dates, amounts and words stay as they are.`),
    save: "Save",
    cancel: "Cancel"
  },

  // Settings, Category matching.
  settings: {
    title: "Who you pay",
    hint: "Payments you told us about. Later payments from the same account with the same bank words are filed this way when you import.",
    line: (rule) => {
      const from = `from ${rule.accountName}`;
      if (rule.answer === "spending") return `Spending · ${rule.categoryName ?? ""} · ${from}`;
      if (rule.answer === "investing") return `Investing · ${from}`;
      return `Another card or account of yours · ${from}`;
    },
    forget: "Forget this",
    forgetPrompt: (name) => `Monies Map will ask about ${name} again. Your entries are not changed.`
  },

  // The import review.
  imports: {
    filed: (count) => `${count} ${plural(count, "row", "rows")} filed as you said before`,
    rowLine: "as before",
    chip: "As you said before",
    detail: (filed) => `You said payments to ${filed.name} are ${said(filed.answer, filed.categoryName)}. Changing this row changes only this row; change it for later payments in Settings, Category matching.`
  }
};

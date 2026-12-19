// Keyboard rules for typed fields (design.md "New look", "Fields and
// choices"): an amount opens the phone's number pad with a decimal point,
// and the Return key says what it will do and then does it.
// - "done": Return finishes the field and closes the keyboard (a field on
//   its own, such as an Ask card's amount or the plan's month figure);
// - "next": Return moves to the next field of its list, and finishes the
//   last one;
// - a field inside a sheet's <form> keeps the browser's own Return, which
//   submits the form (its Save).
// Return while an input method is composing (Chinese, Japanese) is the
// composer's own key and is never taken.

/**
 * A key event from React or the DOM: React keeps `isComposing` on the
 * native event only.
 * @typedef {{ key: string, shiftKey?: boolean, isComposing?: boolean, keyCode?: number,
 *   nativeEvent?: { isComposing?: boolean }, preventDefault: () => void, currentTarget: any }} FieldKeyEvent
 */

/**
 * The attributes every typed amount carries: a text field (never
 * type=number, which drops a typed "12." and scrolls on a wheel), the
 * decimal pad, no autofill and its Return label. Hidden money masks any
 * field with this inputMode (public/styles.css), so keep it.
 * @param {"done" | "next" | "go"} enterKeyHint
 * @returns {{ type: "text", inputMode: "decimal", autoComplete: "off", enterKeyHint: "done" | "next" | "go" }}
 */
export function amountFieldProps(enterKeyHint) {
  return { type: "text", inputMode: "decimal", autoComplete: "off", enterKeyHint };
}

/**
 * Whether a key event is a plain Return (not Shift+Return, not composing).
 * @param {FieldKeyEvent} event
 */
export function isPlainEnter(event) {
  const composing = event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229;
  return event.key === "Enter" && !event.shiftKey && !composing;
}

/**
 * Return finishes the field: it loses the focus, so the keyboard closes.
 * @param {FieldKeyEvent} event
 */
export function finishOnEnter(event) {
  if (!isPlainEnter(event)) {
    return false;
  }
  event.preventDefault();
  event.currentTarget.blur();
  return true;
}

/**
 * Return moves to the next enabled field matching `selector` inside the
 * nearest `scopeSelector` ancestor, in document order; on the last it
 * finishes the field.
 * @param {FieldKeyEvent} event
 * @param {{ scopeSelector: string, selector: string }} where
 */
export function advanceOnEnter(event, { scopeSelector, selector }) {
  if (!isPlainEnter(event)) {
    return false;
  }
  event.preventDefault();
  const field = event.currentTarget;
  const fields = [...(field.closest(scopeSelector)?.querySelectorAll(selector) ?? [])].filter((candidate) => !candidate.disabled);
  const index = fields.indexOf(field);
  const next = index === -1 ? null : fields[index + 1];
  if (next) {
    next.focus();
  } else {
    field.blur();
  }
  return true;
}

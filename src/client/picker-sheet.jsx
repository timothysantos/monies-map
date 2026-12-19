import "./picker-sheet.css";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, X } from "lucide-react";
import { useState } from "react";

import { useNewLook } from "./new-look-switch";
import { moduleLoader } from "./loaded-module";
import { paletteColour } from "./palette-colour";
import { SheetBarClose } from "./sheet-frame";
import { SheetSwipeDismiss } from "./sheet-swipe";
import { useKeyboardInset } from "./use-keyboard-inset";
import { BottomActions } from "./ui-components";

// The phone's picker sheet (design.md, "Lead · Support · Detail"): the title
// and a round close button on top, the options as a list that scrolls under
// them, and the bar at the bottom where the thumb is, with the grab handle
// and swipe down to close. ResponsiveSelect and the Entries multi-select load
// it only when a picker opens (React.lazy), because they are first-screen code.
// It renders inside the caller's own Dialog.Root, which keeps focus, scroll
// lock and focus return exactly as they were.
//
// - Single choice: tapping an option chooses it and closes; the bar has Close.
// - Several choices (`multiple`): options toggle; the bar has Clear and Done.
// - A category list (`categoryPick`): the same sheet holds the shared category
//   list (search, best guess first) in place of the plain options. The list is
//   its own chunk, fetched only when a category list opens (or warmed with
//   `preloadCategoryPickList`), and drawn the moment it is in: not through
//   React.lazy, whose Suspense reveal React holds back 300 ms (loaded-module.js).
const categoryPickList = moduleLoader(() => import("./category-pick-list"));
export const preloadCategoryPickList = categoryPickList.preload;

export default function PickerSheet({
  title,
  description,
  closeLabel,
  options,
  selectedValues,
  multiple = false,
  categoryPick = undefined,
  onChoose,
  onClear = undefined,
  onClose
}) {
  // The category list has a search field: with the keyboard up the sheet is
  // sized to the visible area above it (picker-sheet.css), whatever the
  // result count. Other pickers have no field and need nothing.
  const [sheet, setSheet] = useState(/** @type {HTMLElement | null} */ (null));
  // The new look (sheet-frame.jsx): the one way out is the bar's close, at
  // the thumb (none at the top), and an option is a word with no colour
  // disc (new-look-sheet.css).
  const newLook = useNewLook();
  useKeyboardInset(categoryPick ? sheet : null, { scrollFocused: false });
  const CategoryPickList = categoryPickList.useLoadedModule(Boolean(categoryPick))?.default ?? null;
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="note-dialog-overlay" />
      <Dialog.Content
        ref={setSheet}
        className={`note-dialog-content split-dialog-content mobile-select-dialog is-picker-sheet${categoryPick ? " is-category-sheet" : ""}`}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <SheetSwipeDismiss onClose={onClose} />
        <div className="note-dialog-head mobile-select-head">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description className="sr-only">{description}</Dialog.Description>
          {newLook ? null : (
            <button
              type="button"
              className="icon-action subtle-cancel mobile-select-close"
              aria-label={closeLabel}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          )}
        </div>
        {categoryPick && !CategoryPickList ? (
          <div className="mobile-select-options" data-sheet-body aria-busy="true" />
        ) : categoryPick ? (
            <CategoryPickList
              variant="sheet"
              options={options}
              value={multiple ? selectedValues : selectedValues[0]}
              multiple={multiple}
              pinned={categoryPick.pinned}
              description={categoryPick.description}
              searchLabel={categoryPick.searchLabel}
              searchPlaceholder={categoryPick.searchPlaceholder}
              onChoose={onChoose}
              onClose={onClose}
            />
        ) : (
        <div className="mobile-select-options" data-sheet-body>
          {options.map((option) => {
            const isSelected = selectedValues.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                className={`mobile-select-option ${isSelected ? "is-selected" : ""}`}
                aria-pressed={multiple ? isSelected : undefined}
                onClick={() => onChoose(option.value)}
              >
                <span className="mobile-select-option-main">
                  {option.iconKey && !newLook ? (
                    <span
                      className="mobile-select-option-icon"
                      style={{ "--category-color": paletteColour(option.colorHex) ?? "rgb(var(--accent-strong-rgb) / 0.16)" }}
                      aria-hidden="true"
                    >
                      {option.icon}
                    </span>
                  ) : null}
                  <span>{option.label}</span>
                </span>
                {isSelected ? <Check size={18} /> : null}
              </button>
            );
          })}
        </div>
        )}
        {multiple ? (
          <BottomActions
            className="is-sheet-bar"
            quietLabel="Clear"
            onQuiet={onClear}
            secondary={newLook ? <SheetBarClose label={closeLabel} onClose={onClose} /> : null}
            primary={<button type="button" className="lsd-primary" onClick={onClose}>Done</button>}
          />
        ) : (
          <BottomActions
            className="is-sheet-bar"
            secondary={newLook
              ? <SheetBarClose label={closeLabel} onClose={onClose} />
              : <button type="button" className="lsd-quiet" onClick={onClose}>Close</button>}
          />
        )}
      </Dialog.Content>
    </Dialog.Portal>
  );
}

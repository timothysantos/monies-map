import { settingsMessages } from "./copy/en-SG-settings";
import { newLookStore, useNewLook } from "./new-look-switch";
import { SettingsSection } from "./settings-section";

// Settings > Try the new look (owner decision, 2026-12-18; design.md "New
// look"): one switch for this device, off by default. It changes the app at
// once; turning it off brings the usual look straight back.
export function SettingsNewLookSection({ isOpen, onToggle }) {
  const on = useNewLook();
  const names = settingsMessages.newLookChoices;

  return (
    <SettingsSection
      id="settings-new-look"
      title={settingsMessages.newLookTitle}
      value={on ? names.on : names.off}
      isOpen={isOpen}
      onToggle={onToggle}
    >
      <div className="settings-colour-modes" role="group" aria-label={settingsMessages.newLookTitle}>
        {["off", "on"].map((option) => (
          <button
            key={option}
            type="button"
            className="settings-colour-mode"
            aria-pressed={(option === "on") === on}
            data-new-look-choice={option}
            onClick={() => newLookStore.set(option === "on")}
          >
            {names[option]}
          </button>
        ))}
      </div>
      <p className="settings-hint">{settingsMessages.newLookHint}</p>
    </SettingsSection>
  );
}

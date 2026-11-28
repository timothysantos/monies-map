import { useEffect, useId, useState } from "react";

import { shortMonthText } from "../lib/short-month";
import { createAssistantKey, requestAssistantKeys, revokeAssistantKey, saveAssistantOrigins, unlinkSenderTrip } from "./assistant-keys-api";
import { settingsMessages as copy } from "./copy/en-SG-settings";
import { SettingsSection } from "./settings-section";

// "28 Nov" from the server's UTC "2026-11-28 08:15:00".
function shortDate(value) {
  if (!value) return "";
  const date = new Date(`${String(value).replace(" ", "T")}${/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? "" : "Z"}`);
  return Number.isNaN(date.getTime()) ? "" : shortMonthText(new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", timeZone: "Asia/Singapore" }).format(date));
}

// Settings > Purchases from another app (DOMAIN.md "Assistant Key",
// "Source Link"): make a key for a person (shown once), see each key's
// name and last use, stop one, and list the addresses links may point to.
// Reads its own route when opened, so the Settings payload carries none of
// it, as the "Send files" section does.
export function SettingsAssistantKeysSection({ isOpen, onToggle }) {
  const formId = useId();
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [personId, setPersonId] = useState("");
  const [name, setName] = useState("");
  const [madeKey, setMadeKey] = useState("");
  const [confirmStop, setConfirmStop] = useState("");
  const [originsText, setOriginsText] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen || state) return undefined;
    const controller = new AbortController();
    void requestAssistantKeys({ signal: controller.signal }).then((next) => {
      if (controller.signal.aborted) return;
      if (!next.ok) {
        setError(copy.fileIntakeLoadFailed);
        return;
      }
      setState(next);
      setPersonId((current) => current || next.people?.[0]?.id || "");
      setOriginsText((next.origins ?? []).join("\n"));
    });
    return () => controller.abort();
  }, [isOpen, state]);

  const keys = state?.keys ?? [];

  async function refresh() {
    const next = await requestAssistantKeys();
    if (next.ok) setState(next);
  }

  async function handleMake(event) {
    event.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    setError("");
    setStatus("");
    const made = await createAssistantKey(personId, name.trim());
    setIsSaving(false);
    if (!made.ok) {
      setError(made.error || copy.assistantKeysFailed);
      return;
    }
    setMadeKey(made.key);
    setName("");
    await refresh();
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(madeKey);
      setStatus(copy.assistantKeysCopied);
    } catch {
      setStatus("");
    }
  }

  async function handleStop(key) {
    setIsSaving(true);
    const result = await revokeAssistantKey(key.id);
    setIsSaving(false);
    setConfirmStop("");
    if (!result.ok) {
      setError(result.error || copy.assistantKeysFailed);
      return;
    }
    setStatus(copy.assistantKeysStopped(key.name));
    await refresh();
  }

  async function handleUnlink(trip) {
    setIsSaving(true);
    const result = await unlinkSenderTrip(trip.senderTripId);
    setIsSaving(false);
    setConfirmStop("");
    if (!result.ok) {
      setError(result.error || copy.assistantKeysFailed);
      return;
    }
    setStatus(copy.linkedTripsUnlinked(trip.name));
    await refresh();
  }

  async function handleOrigins(event) {
    event.preventDefault();
    setIsSaving(true);
    setError("");
    const result = await saveAssistantOrigins(originsText.split(/\s+/).filter(Boolean));
    setIsSaving(false);
    if (!result.ok) {
      setError(result.error || copy.assistantKeysFailed);
      return;
    }
    setOriginsText(result.origins.join("\n"));
    setStatus(copy.assistantOriginsSaved);
  }

  return (
    <SettingsSection
      id="settings-assistant-keys"
      title={copy.assistantKeysTitle}
      value={state ? (keys.length ? copy.assistantKeysCount(keys.length) : copy.assistantKeysOff) : null}
      isOpen={isOpen}
      onToggle={onToggle}
    >
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {status ? <p className="settings-shortcut-status" role="status" aria-live="polite">{status}</p> : null}
      <p className="settings-hint">{copy.assistantKeysLead}</p>
      {state ? (
        <div className="settings-detail-block settings-shortcut-advanced-content settings-assistant-keys">
          <label className="table-edit-field settings-form-wide">
            <span>{copy.assistantKeysAddress}</span>
            <input className="table-edit-input" value={state.endpoint} readOnly />
          </label>
          <form className="settings-assistant-key-form" onSubmit={(event) => void handleMake(event)}>
            <label className="table-edit-field" htmlFor={`${formId}-person`}>
              <span>{copy.assistantKeysFor}</span>
              <select id={`${formId}-person`} className="table-edit-input" value={personId} onChange={(event) => setPersonId(event.target.value)}>
                {(state.people ?? []).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
              </select>
            </label>
            <label className="table-edit-field" htmlFor={`${formId}-name`}>
              <span>{copy.assistantKeysName}</span>
              <input id={`${formId}-name`} className="table-edit-input" value={name} maxLength={40} placeholder={copy.assistantKeysNamePlaceholder} onChange={(event) => setName(event.target.value)} autoComplete="off" />
            </label>
            <div className="settings-actions">
              <button type="submit" className="subtle-action" disabled={isSaving || !name.trim() || !personId}>{copy.assistantKeysMake}</button>
            </div>
          </form>
          {madeKey ? (
            <div className="table-edit-field settings-form-wide settings-assistant-made-key" data-assistant-made-key="">
              <input className="table-edit-input" value={madeKey} readOnly autoComplete="off" spellCheck="false" aria-label={copy.assistantKeysNewKey} />
              <small className="field-help">{copy.assistantKeysShownOnce}</small>
              <div className="settings-actions">
                <button type="button" className="subtle-action" onClick={() => void handleCopy()}>{copy.assistantKeysCopy}</button>
              </div>
            </div>
          ) : null}
          <small className="field-help">{copy.assistantKeysHelp}</small>
          {keys.length ? (
            <ul className="settings-assistant-key-list" aria-label={copy.assistantKeysTitle}>
              {keys.map((key) => (
                <li key={key.id} className="settings-assistant-key-row" data-assistant-key={key.name}>
                  <span className="settings-assistant-key-text">
                    <strong>{key.name}</strong>
                    <span className="settings-hint">{copy.assistantKeysRow(key.personName, shortDate(key.createdAt), shortDate(key.lastUsedAt))}</span>
                  </span>
                  {confirmStop === key.id ? (
                    <span className="settings-actions">
                      <button type="button" className="subtle-action is-danger" disabled={isSaving} onClick={() => void handleStop(key)}>{copy.assistantKeysStopConfirm}</button>
                      <button type="button" className="subtle-action" onClick={() => setConfirmStop("")}>{copy.assistantKeysCancel}</button>
                    </span>
                  ) : (
                    <button type="button" className="subtle-action" onClick={() => setConfirmStop(key.id)}>{copy.assistantKeysStop}</button>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="settings-hint">{copy.assistantKeysNone}</p>}
          {state.pairedTrips?.length ? (
            <ul className="settings-assistant-key-list" aria-label={copy.linkedTripsTitle} data-linked-trips="">
              <li className="settings-assistant-key-text"><strong>{copy.linkedTripsTitle}</strong></li>
              {state.pairedTrips.map((trip) => (
                <li key={trip.senderTripId} className="settings-assistant-key-row" data-linked-trip={trip.senderTripId}>
                  <span className="settings-assistant-key-text">
                    <strong>{trip.name}</strong>
                    <span className="settings-hint">{copy.linkedTripsRow(trip.senderTripId)}</span>
                  </span>
                  {confirmStop === `trip:${trip.senderTripId}` ? (
                    <span className="settings-actions">
                      <button type="button" className="subtle-action is-danger" disabled={isSaving} onClick={() => void handleUnlink(trip)}>{copy.linkedTripsUnlinkConfirm}</button>
                      <button type="button" className="subtle-action" onClick={() => setConfirmStop("")}>{copy.assistantKeysCancel}</button>
                    </span>
                  ) : (
                    <button type="button" className="subtle-action" onClick={() => setConfirmStop(`trip:${trip.senderTripId}`)}>{copy.linkedTripsUnlink}</button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          <form className="table-edit-field settings-form-wide" onSubmit={(event) => void handleOrigins(event)}>
            <label htmlFor={`${formId}-origins`}>{copy.assistantOriginsTitle}</label>
            <textarea id={`${formId}-origins`} className="table-edit-input" rows={2} value={originsText} onChange={(event) => setOriginsText(event.target.value)} spellCheck="false" autoComplete="off" />
            <small className="field-help">{copy.assistantOriginsHelp}</small>
            <div className="settings-actions">
              <button type="submit" className="subtle-action" disabled={isSaving}>{copy.assistantOriginsSave}</button>
            </div>
          </form>
        </div>
      ) : null}
    </SettingsSection>
  );
}

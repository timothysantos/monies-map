import { ChevronRight } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";

import { checkCopy } from "./copy/check-copy";
import { payeeCopy } from "./copy/payee-copy";
import { DeleteRowButton } from "./delete-row-button";
import { forgetPayeeRule, requestPayeeRules, updatePayeeRule } from "./payee-api";
import { DetailRows } from "./ui-components";

const PayeeSheet = lazy(() => import("./payee-sheet").then((module) => ({ default: module.PayeeSheet })));

const copy = payeeCopy.settings;

// Settings, Category matching: "Who you pay" (DOMAIN.md "Payee Rule"). What
// the person said payments are on Check my books, one row each: tap to
// change it (the same sheet), × to forget it. Entries are never changed
// here. It reads its own route, so the Settings page DTO does not carry it,
// and it shows nothing until something is remembered.
export function SettingsWhoYouPay({ categories }) {
  const [rules, setRules] = useState([]);
  const [editing, setEditing] = useState(null);

  const load = useCallback(async (signal) => {
    const next = await requestPayeeRules({ signal });
    if (signal?.aborted) return;
    setRules(next?.rules ?? []);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, [load]);

  async function forget(rule) {
    const result = await forgetPayeeRule(rule.id, checkCopy.inPlace.fixFailed);
    if (!result.ok) throw new Error(result.error);
    await load();
  }

  async function save(body) {
    const result = await updatePayeeRule(body, checkCopy.inPlace.fixFailed);
    if (!result.ok) return false;
    setEditing(null);
    await load();
    return true;
  }

  if (!rules.length) {
    return null;
  }

  return (
    <div className="settings-who-you-pay" data-who-you-pay>
      <h4 className="settings-habit-heading">{copy.title}</h4>
      <p className="settings-hint">{copy.hint}</p>
      <DetailRows label={copy.title}>
        {rules.map((rule) => (
          <div key={rule.id} className="lsd-row settings-split-row settings-habit-row" data-payee-rule={rule.id}>
            <button type="button" className="settings-row-main" onClick={() => setEditing(rule)}>
              <span className="settings-row-text">
                <strong>{rule.name}</strong>
                <small>{copy.line(rule)}</small>
              </span>
              <ChevronRight size={16} aria-hidden="true" className="lsd-row-chevron" />
            </button>
            <DeleteRowButton
              label={rule.name}
              triggerLabel={`${copy.forget}: ${rule.name}`}
              confirmLabel={copy.forget}
              destructive={false}
              buttonClassName="settings-row-icon"
              prompt={copy.forgetPrompt(rule.name)}
              onConfirm={() => forget(rule)}
            />
          </div>
        ))}
      </DetailRows>
      {editing ? (
        <Suspense fallback={null}>
          <PayeeSheet rule={editing} categories={categories} onClose={() => setEditing(null)} onSave={save} />
        </Suspense>
      ) : null}
    </div>
  );
}

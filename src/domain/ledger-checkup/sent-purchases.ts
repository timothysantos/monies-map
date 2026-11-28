// Detector: a purchase another app sent that needs a look and is on no trip
// (DOMAIN.md "Assistant Intake", "needs a look"). One on a trip shows on that
// trip's own page; one on no trip (or whose trip was since deleted) had no
// place in the app, so it is listed here, with the trip page's own line and
// action (src/domain/intake-look.ts). It leaves the list when the person
// sorts it (the sender sends it again, or it is undone).
import { intakeLookAction, intakeLookWhy } from "../intake-look";
import { clip, finding, shortDate } from "./helpers";
import type { CheckupContext, DetectedFinding } from "./types";

export interface SentPurchaseLookFact {
  // The purchase's record (assistant_intake_purchases.id).
  id: string;
  date: string;
  shop: string;
  personId: string;
  why: string | null;
  count: number;
  entryIds: string[];
  tapId: string | null;
  // The sender's own name for itself, when its link back was kept.
  sourceLabel: string | null;
}

export interface SentPurchaseFacts {
  looks: SentPurchaseLookFact[];
}

export const SENT_PURCHASE_FIX_NOTE = "It is fixed where it was sent from, not here.";

export function detectSentPurchaseLooks(facts: SentPurchaseFacts, context: CheckupContext): DetectedFinding[] {
  return facts.looks.map((look) => {
    const item = {
      date: look.date,
      why: look.why ?? undefined,
      count: look.count,
      entryIds: look.entryIds,
      tapId: look.tapId ?? undefined,
      sourceLink: look.sourceLabel ? { label: look.sourceLabel } : null
    };
    const action = intakeLookAction(item);
    return finding({
      kind: "sent_purchase_look",
      subject: look.id,
      tier: "check",
      title: clip(look.shop),
      summary: intakeLookWhy(item),
      evidence: [{ role: "fact", label: `Dated ${shortDate(look.date, context.today)}, on no trip` }],
      amountMinor: null,
      occurredOn: look.date,
      personIds: [look.personId],
      fix: action,
      fixNote: SENT_PURCHASE_FIX_NOTE,
      facts: [look.id, look.why, look.count, look.entryIds.join(","), look.tapId]
    });
  });
}

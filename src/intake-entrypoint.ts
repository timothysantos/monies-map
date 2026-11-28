// Purchases from another of the household's own Workers, through a service
// binding (DOMAIN.md "Assistant Intake", "Trusted Caller"; docs/audits/
// assistant-intake.md "A trusted caller without a key";
// assistant-intake/WORKER.md).
//
// `IntakeEntrypoint` is a named WorkerEntrypoint: it is not reachable from
// the internet at all, only from a Worker on the same Cloudflare account
// whose configuration binds to it ("services": [{ "binding", "service",
// "entrypoint": "IntakeEntrypoint" }]). Making such a binding takes the
// right to deploy Workers on this account, so the binding is the trust.
//
// The caller passes the person's email, which it has itself verified from a
// Cloudflare Access token; Monies Map maps it to a household person through
// its own Access identity mapping (login_identities, provider
// "cloudflare_access") and refuses an email it does not know. After that the
// call goes through exactly the HTTP route's code (handleAuthenticatedIntake):
// the same validation, limits, idempotency, audit and replies.

import { WorkerEntrypoint } from "cloudflare:workers";

import type { AssistantIntakeEnv } from "./server/assistant-intake-route";
import { ASSISTANT_INTAKE_CONTRACT } from "./domain/assistant-intake-config";
import { callIntake, type IntakeOperation, type IntakeReply } from "./server/intake-binding";

export class IntakeEntrypoint extends WorkerEntrypoint<AssistantIntakeEnv> {
  /** Any operation by name: send, preview, undo, status, trips. */
  async call(operation: IntakeOperation, email: string, body: unknown): Promise<IntakeReply> {
    return callIntake(this.env, operation, email, body);
  }

  async send(email: string, body: unknown) {
    return callIntake(this.env, "send", email, body);
  }

  async preview(email: string, body: unknown) {
    return callIntake(this.env, "preview", email, body);
  }

  async undo(email: string, body: unknown) {
    return callIntake(this.env, "undo", email, body);
  }

  async status(email: string, body: unknown) {
    return callIntake(this.env, "status", email, body);
  }

  async trips(email: string, body: unknown) {
    return callIntake(this.env, "trips", email, body);
  }

  /** The contract, for a caller to feature-detect before relying on a field. */
  async contract() {
    return ASSISTANT_INTAKE_CONTRACT;
  }
}

import { clock } from "../../core/clock";
import {
  deliveryOf,
  recordDelivered,
} from "../owner-requests/owner-request-delivery";
import { inOwnerRequestsTurn } from "../owner-requests/owner-requests-lock";
import type {
  Delivered,
  DoneSeen,
} from "../owner-requests/submitted-request-events";
import { readAll, stateOf } from "../owner-requests/submitted-request-state";
import { recordDoneSeen } from "./answer-submitted-request";

/**
 * The gate's verdict on card `id` (`recordDelivered`), written only while the card, read again in the owner-requests
 * turn, is still open and waiting for the gate at `now` (the gate's tick): an answer, a withdrawal or his edit that
 * landed since the gate read it wins, and nothing is written (undefined).
 */
export function recordDeliveredIfPending(
  id: string,
  verdict: Omit<Delivered, "at" | "id" | "kind" | "schemaVersion">,
  now: Date,
  at = clock
) {
  return inOwnerRequestsTurn(() => {
    const d = readAll().get(id);
    if (
      !d ||
      stateOf(d, now) !== "open" ||
      // His hand edit is his own answer to its moment (amendment O): never delivered, so never pushed, by the gate.
      d.handEditedAt !== undefined ||
      deliveryOf(d, now).state !== "pending"
    ) {
      return undefined;
    }
    return recordDelivered(id, verdict, at());
  });
}

/**
 * The watcher's look for card `id`'s step done (`recordDoneSeen`), written only while the card, read again in the
 * owner-requests turn, is still open at `now`: his answer or a withdrawal that landed since the watcher read it wins,
 * and nothing is written (undefined).
 */
export function recordDoneSeenIfOpen(
  id: string,
  outcome: Pick<DoneSeen, "error" | "eventId" | "paidAt" | "payee" | "state">,
  now = clock()
) {
  return inOwnerRequestsTurn(() => {
    const d = readAll().get(id);
    return d && stateOf(d, now) === "open"
      ? recordDoneSeen(id, outcome)
      : undefined;
  });
}

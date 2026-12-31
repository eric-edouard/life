import { closeSync, fsyncSync, openSync } from "node:fs";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { notDone } from "../../core/refused";
import type { PurchaseAttempt } from "../asks/purchase";
import { inOwnerRequestsTurn } from "./owner-requests-lock";
import {
  Handed,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  PurchaseResult,
} from "./submitted-request-events";
import { readAll, readHandedPurchases } from "./submitted-request-state";

/** The answer and the attempt are one line. Neither the window nor the card leaves Life until it is durable. */
export function flushPurchase() {
  const fd = openSync(OWNER_REQUESTS, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function readPurchases() {
  const attempts = new Map<
    string,
    { attempt: PurchaseAttempt; outcome: "unknown" | "paid" | "notPaid" }
  >();
  for (const { attempt } of readHandedPurchases())
    attempts.set(attempt.browser, { attempt, outcome: "unknown" });
  for (const card of readAll().values()) {
    const attempt = card.answer?.purchase;
    if (attempt)
      attempts.set(attempt.browser, {
        attempt,
        outcome: card.purchaseResult?.outcome === "paid" ? "paid" : "unknown",
      });
    const report = card.answer?.purchaseReport;
    if (report) {
      const prior = attempts.get(report.attempt);
      if (
        prior?.outcome === "unknown" &&
        prior.attempt.assignment === card.assignment
      )
        prior.outcome = report.outcome;
    }
  }
  return attempts;
}

export function requireUnsettledPurchase(id: string, assignment?: string) {
  const prior = readPurchases().get(id);
  if (
    [...readAll().values()].some(
      (c) =>
        c.answer?.purchase?.browser === id &&
        (!c.purchaseResult || c.purchaseResult.outcome === "bankCheck")
    )
  )
    throw notDone("Wait for the purchase to end.");
  if (
    !prior ||
    prior.outcome !== "unknown" ||
    prior.attempt.assignment !== assignment
  )
    throw notDone("This purchase is settled or belongs to another assignment.");
  return prior.attempt;
}

export function refuseRepeatPurchase(
  next:
    | Extract<PurchaseAttempt, { kind: "hand" }>
    | Omit<Extract<PurchaseAttempt, { kind: "automatic" }>, "lastFour">
) {
  for (const { attempt, outcome } of readPurchases().values()) {
    if (
      attempt.browser === next.browser ||
      (outcome === "unknown" &&
        attempt.seller === next.seller &&
        (attempt.kind === "hand" ||
          next.kind === "hand" ||
          (attempt.amount === next.amount &&
            attempt.currency === next.currency)))
    ) {
      throw notDone(
        `Purchase ${attempt.browser} may have been paid. Ask how it ended on its assignment with purchaseReport before trying again.`
      );
    }
  }
}

export function recordHandOver(
  attempt: Extract<PurchaseAttempt, { kind: "hand" }>,
  stillHere: () => boolean
) {
  return inOwnerRequestsTurn(() => {
    refuseRepeatPurchase(attempt);
    if (!stillHere()) throw notDone("The shopping browser closed.");
    appendJsonl(OWNER_REQUESTS, Handed, [
      {
        at: clock().toISOString(),
        attempt,
        id: attempt.browser,
        kind: "purchase-handed",
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    ]);
    flushPurchase();
  });
}

export function recordPurchaseResult(
  id: string,
  outcome: PurchaseResult["outcome"],
  order?: string
) {
  return inOwnerRequestsTurn(() => {
    const card = readAll().get(id);
    if (
      !card?.answer?.purchase ||
      (card.purchaseResult && card.purchaseResult.outcome !== "bankCheck")
    )
      throw notDone("No payment is waiting.");
    appendJsonl(OWNER_REQUESTS, PurchaseResult, [
      {
        at: clock().toISOString(),
        id,
        kind: "purchase-result",
        outcome,
        ...(order !== undefined ? { order } : {}),
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    ]);
    flushPurchase();
  });
}

/** Gateway startup: the old private browser pipes are gone. Never replay a payment. */
export async function settleInterruptedPurchases() {
  const pending = [...readAll().values()].filter(
    (c) =>
      c.answer?.purchase !== undefined &&
      (!c.purchaseResult || c.purchaseResult.outcome === "bankCheck")
  );
  for (const c of pending) await recordPurchaseResult(c.id, "unknown");
}

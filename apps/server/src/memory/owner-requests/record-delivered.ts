import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { notDone } from "../../core/refused";
import {
  Delivered,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "./submitted-request-events";

/** Appends the gate's verdict on card `id` (bundle E's writer): a hold names until when. */
export function recordDelivered(
  id: string,
  verdict: Omit<Delivered, "at" | "id" | "kind" | "schemaVersion">,
  now = clock()
) {
  if (
    verdict.verdict === "hold" &&
    (verdict.until === undefined || verdict.until === "")
  ) {
    throw notDone("a hold names until when.");
  }
  const line: Delivered = {
    ...verdict,
    at: now.toISOString(),
    id,
    kind: "delivered",
    schemaVersion: OWNER_REQUESTS_VERSION,
  };
  appendJsonl(OWNER_REQUESTS, Delivered, [line]);
  return line;
}

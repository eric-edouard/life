import { expect, spyOn, test } from "bun:test";

import { DAY, MIN } from "../../core/clock";
import { NO_LONGER_OPEN } from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { deliveredAtOf } from "../../memory/owner-requests/owner-request-delivery";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { settleStoredRequests } from "../../memory/owner-requests/submitted-requests";
import * as speakers from "../../voice-server/voice-server-speakers";
import { readOpenRequestForOwner } from "./open-requests";

test("readOpenRequestForOwner looks up a single submitted request directly without reading the voice naming queue (#722)", async () => {
  const namingSpy = spyOn(speakers, "readNamingQueue");
  try {
    const submitted = await submitOwnerRequest("planner", {
      context: "Testing direct single-ref lookup.",
      deadline: new Date(Date.now() + DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "ok", label: "OK" },
        { id: "no", label: "No" },
      ],
      question: "Confirm direct lookup?",
      title: "Direct lookup test",
    });
    const card = await readOpenRequestForOwner(submitted.id);
    expect(card.ref).toBe(submitted.id);
    expect(card.title).toBe("Direct lookup test");
    expect(namingSpy).not.toHaveBeenCalled();

    await expect(
      readOpenRequestForOwner("req_nonexistent_direct_lookup")
    ).rejects.toThrow(NO_LONGER_OPEN);
    expect(namingSpy).not.toHaveBeenCalled();
  } finally {
    namingSpy.mockRestore();
  }
});

test("deliveredAtOf and settleStoredRequests memoize unchanged snapshots across repeated asks (#2419)", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");
  const card = {
    agent: "agt_memo_test",
    ask: "test",
    at: "2026-12-25T10:00:00.000Z",
    delivered: {
      at: "2026-12-25T10:01:00.000Z",
      id: "req_memo_test",
      kind: "delivered" as const,
      schemaVersion: 3 as const,
      verdict: "deliver" as const,
    },
    shownAt: "2026-12-25T10:01:00.000Z",
  };
  const first = deliveredAtOf(card, now);
  const second = deliveredAtOf(card, new Date(now.getTime() + 5 * MIN));
  expect(first).toBe("2026-12-25T10:01:00.000Z");
  expect(second).toBe(first);

  const snapshot = [...readAll().values()];
  const settled1 = settleStoredRequests(snapshot, now);
  const settled2 = settleStoredRequests(snapshot, now);
  // Same memoized array returned without re-running full cross-card settlement.
  expect(settled2).toBe(settled1);
});

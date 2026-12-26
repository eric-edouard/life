import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { clock, DAY, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { NO_LONGER_OPEN } from "../../memory/needs-owner/answer-owner-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { deliveredAtOf } from "../../memory/owner-requests/owner-request-delivery";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { settleStoredRequests } from "../../memory/owner-requests/submitted-requests";
import {
  CORRECTIONS,
  INFERRED,
  LEDGER,
  MATTER_LOG,
} from "../../memory/store/memory-paths";
import { InferredPerson } from "../../records/inferred-person";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import * as speakers from "../../voice-server/voice-server-speakers";
import { readOpenRequestForOwner, readOpenRequests } from "./open-requests";

afterEach(() => {
  for (const f of [CORRECTIONS, INFERRED, LEDGER, MATTER_LOG, OWNER_REQUESTS]) {
    rmSync(f, { force: true });
  }
});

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

test("deliveredAtOf and settleStoredRequests memoize unchanged snapshots across repeated asks (#2419)", async () => {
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

  // Appending a deletion to CORRECTIONS invalidates the memoized snapshot.
  await recordCorrection({
    kind: "deleted",
    refs: ["matter_0000000a0b01"],
    said: "delete matter_0000000a0b01",
    withSources: false,
  });
  const settled3 = settleStoredRequests(snapshot, now);
  expect(settled3).not.toBe(settled1);
});

test("readOpenRequestForOwner attaches guessed-person confirm card with parity to readOpenRequests", async () => {
  const namingSpy = spyOn(speakers, "readNamingQueue").mockResolvedValue([]);
  try {
    const guessedEmail = "tessa@example.com";
    const guessedRef = "person:inf_tessa-lookup";
    appendJsonl(INFERRED, InferredPerson, [
      {
        area: null,
        at: "2026-12-20T10:00:00.000Z",
        confidence: 0.75,
        evidence: [{ quote: "Hey, it's Tessa", unit: "unit_tessa_lookup" }],
        id: "inf_tessa-lookup",
        madeBy: {
          engine: "claude",
          model: "test",
          prompt: "test",
          run: "test",
        },
        name: "Tessa Bloom",
        namesAndHandles: [guessedEmail],
        person: null,
        project: null,
        relation: "contractor",
        schemaVersion: 1,
      },
    ]);
    const stepId = "entry_000000000b03";
    mkdirSync(dirname(LEDGER), { recursive: true });
    appendJsonl(LEDGER, LedgerEntry, [
      action({
        after: { list: "Home", title: "Confirm Tessa invoice" },
        id: stepId,
        target: "reminder:tessa01",
      }),
    ]);
    seedMatterEvents([
      {
        at: clock().toISOString(),
        goal: "Confirm Tessa's invoice",
        id: "matter_0000000a0b03",
        matterKey: "matter_0000000a0b03",
        people: [guessedRef],
        primary: { at: clock().toISOString(), ref: "msg:gmail|tessa1" },
        steps: [{ kind: "todo_item", ref: stepId }],
        title: "Tessa invoice",
      },
    ]);
    const submitted = await submitOwnerRequest(
      "planner",
      {
        context: "Send Tessa a reply by email.",
        deadline: new Date(Date.now() + DAY).toISOString(),
        draft: {
          channel: "gmail",
          subject: "Invoice",
          text: "Thanks Tessa, looks good!",
          to: guessedEmail,
        },
        onSilence: "wait",
        options: [
          { id: "send", label: "Send", outgoing: true },
          { id: "wait", label: "Don't send" },
        ],
        question: "Send this to Tessa?",
        title: "Reply to Tessa",
      },
      undefined,
      () =>
        Promise.resolve({
          channel: "gmail",
          subject: "Invoice",
          text: "Thanks Tessa, looks good!",
          to: guessedEmail,
        })
    );

    const single = await readOpenRequestForOwner(submitted.id);
    expect(namingSpy).not.toHaveBeenCalled();
    const full = await readOpenRequests();
    const fromFull = full.find((c) => c.ref === submitted.id);
    expect(fromFull).toBeDefined();
    expect(single.confirm).toHaveLength(1);
    expect(single.confirm[0]?.ref).toBe(guessedRef);
    expect(single.confirm).toEqual(fromFull?.confirm ?? []);
  } finally {
    namingSpy.mockRestore();
  }
});

test("readOpenRequestForOwner suppresses a your-move card when an open submitted request is on its matter", async () => {
  const namingSpy = spyOn(speakers, "readNamingQueue");
  try {
    const matterId = "matter_0000000a0b02";
    const itemId = "entry_000000000b01";
    const moveRef = `move:${matterId}/${itemId}`;
    mkdirSync(dirname(LEDGER), { recursive: true });
    appendJsonl(LEDGER, LedgerEntry, [
      action({
        after: { list: "Home", title: "Renew permit" },
        id: itemId,
        target: "reminder:permit01",
      }),
    ]);
    seedMatterEvents([
      {
        at: clock().toISOString(),
        goal: "Permit renewed",
        id: matterId,
        matterKey: matterId,
        primary: { at: clock().toISOString(), ref: "msg:gmail|permit01" },
        steps: [{ kind: "todo_item", ref: itemId }],
        title: "Renew permit",
      },
    ]);

    const openMove = await readOpenRequestForOwner(moveRef);
    expect(openMove.ref).toBe(moveRef);
    expect(openMove.group).toBe("your move");
    expect(namingSpy).not.toHaveBeenCalled();

    await submitOwnerRequest("planner", {
      context: "Agent card on the same matter supersedes the your-move card.",
      deadline: new Date(Date.now() + DAY).toISOString(),
      onSilence: null,
      options: [
        { id: "ok", label: "OK" },
        { id: "no", label: "No" },
      ],
      question: "Proceed with renewal?",
      subject: itemId,
      title: "Renew permit?",
    });

    await expect(readOpenRequestForOwner(moveRef)).rejects.toThrow(
      NO_LONGER_OPEN
    );
    expect(namingSpy).not.toHaveBeenCalled();
  } finally {
    namingSpy.mockRestore();
  }
});

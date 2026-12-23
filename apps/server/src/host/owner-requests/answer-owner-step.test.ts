import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { readCorrections } from "../../memory/corrections/corrections";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import {
  laterUntilOf,
  readLaterUntil,
} from "../../memory/owner-requests/defer-owner-request";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { answerWithResult } from "./answer-result";
import { undoAnswer } from "./answer-undo";

// owner-step-not-a-matter: a step he owes that no matter holds raises no card (his ruling of 22 Dec 2026). A phone may
// still show one it read before: a tap on it records nothing, and an answer given before stays his to undo. Made-up ids.

const REF = "move:obs_000000000075/obs_000000000075";

beforeEach(() => rmSync(CORRECTIONS, { force: true }));
afterAll(() => rmSync(CORRECTIONS, { force: true }));

test("owner-step-not-a-matter: a tap on an owner step's old card is refused and records nothing", async () => {
  const checks = spyOn(
    await import("../../memory/needs-owner/owner-request-model"),
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue({ generation: 0, key: "none", requestsForOwner: [] });
  try {
    await expect(
      answerWithResult(
        REF,
        { cardVersion: "0000000000000000", options: ["done"] },
        { reader: { clientId: "test", kind: "app" }, report: () => undefined }
      )
    ).rejects.toThrow("Not done");
    expect(readCorrections()).toEqual([]);
  } finally {
    checks.mockRestore();
  }
});

test("owner-step-not-a-matter: his Later on an owner step's card, given before, is still his to undo", async () => {
  await recordCorrection({
    kind: "deferred",
    ref: REF,
    until: new Date(Date.now() + DAY).toISOString(),
  });
  expect(readLaterUntil()(REF)).toBeDefined();
  await undoAnswer(REF);
  expect(laterUntilOf(REF)).toBeUndefined();
});

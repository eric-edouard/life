import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { readCorrections } from "../../memory/corrections/corrections";
import type { InboxRequestForOwner } from "../../memory/owner-requests/owner-request-model";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { answerWithResult } from "./answer-result";

// owner-step-not-a-matter: a step he owes that no matter holds is an owner step, never a matter of one; its your move
// card is on no matter, and his Mark step done ends the step alone. Made-up ids throughout.

const STEP = {
  at: "2026-11-01T09:00:00.000Z",
  day: "2026-11-01",
  kind: "to_do",
  quote: "I'll call the plumber",
  ref: "obs_000000000075",
  text: "Call the plumber",
};
const CARD = {
  about: [],
  cardVersion: "0000000000000000",
  group: "your move",
  matter: null,
  options: LIFE_OWNER_REQUESTS["your move"].options,
  pushId: "",
  ref: `move:${STEP.ref}/${STEP.ref}`,
  subject: STEP.ref,
  title: STEP.text,
} as unknown as InboxRequestForOwner;

beforeEach(() => rmSync(CORRECTIONS, { force: true }));
afterAll(() => rmSync(CORRECTIONS, { force: true }));

test("owner-step-not-a-matter: Mark step done on an owner step's card ends its step, with no matter to close", async () => {
  const checks = spyOn(
    await import("../../memory/owner-requests/owner-request-model"),
    "readRequestsForOwner"
  ).mockResolvedValue([CARD]);
  const people = spyOn(
    await import("../../memory/people/read-people"),
    "readPeople"
  ).mockResolvedValue({} as never);
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBookAndRecords"
  ).mockResolvedValue({
    book: [],
    ownerSteps: [{ id: STEP.ref, lifecycle: "open", steps: [STEP] }],
  } as never);
  try {
    await answerWithResult(
      CARD.ref,
      { cardVersion: CARD.cardVersion, options: ["done"] },
      { reader: { clientId: "test", kind: "app" }, report: () => undefined }
    );
    expect(
      readCorrections().map((c) =>
        c.kind === "outdated" ? c.observations : c.kind
      )
    ).toEqual([[STEP.ref]]);
  } finally {
    for (const s of [checks, people, book]) {
      s.mockRestore();
    }
  }
});

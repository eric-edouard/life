import { describe, expect, it } from "bun:test";

import type { MatterRowNow, PersonRow } from "./person-now";
import { personNowOf } from "./person-now";

const HUGE_NAME_PADDING = 5500;

const matterRow = (
  id: string,
  name: string,
  isNeeded: boolean
): MatterRowNow => ({
  goal: { by: "life", text: `Goal for ${id}` },
  id,
  name,
  needsYou: isNeeded,
  nextStep: { by: "life", kind: "do", text: `Next for ${id}` },
  openedAt: "2026-12-11T04:00:00.000Z",
  pendingOwnerRequestCount: 0,
  people: {},
  status: "moving",
});

const personRow: PersonRow = {
  kind: "person",
  name: "Bo",
  needsYou: true,
  ref: "person:bo",
};

describe("personNowOf open matter ordering (parity-2026-12-11-gmail-html-and-person-now)", () => {
  it("puts needsYou matters ahead of passive matters so a large group matter cannot hide an active ask", () => {
    const passive = matterRow(
      "matter_000000000000",
      `Huge passive group matter ${"x".repeat(HUGE_NAME_PADDING)}`,
      false
    );
    const firstAsk = matterRow("matter_000000000001", "Send travel plan", true);
    const secondAsk = matterRow("matter_000000000002", "Confirm pickup", true);

    const now = personNowOf({
      communicationStyle: [],
      details: [],
      episodes: [],
      knows: [],
      matters: [passive, firstAsk, secondAsk],
      pictures: [],
      reach: [],
      requestsForOwner: [],
      row: personRow,
      situation: [],
      today: "2026-12-11",
    });

    expect(now.open.map((m) => m.id)).toStrictEqual([
      firstAsk.id,
      secondAsk.id,
    ]);
    expect(now.more?.open).toStrictEqual(1);
  });
});

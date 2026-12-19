import { describe, expect, it } from "bun:test";

import { gateMatterFixture } from "../../test-data/test-matters";
import { automaticAssignmentBlockOf, waitingIdsOf } from "./matter-list";

const NOW = new Date("2026-12-11T10:00:00.000Z");

const FUTURE_WATCH = {
  ends: false,
  expects: "Confirmation from vendor",
  triggers: [{ person: "person:p-one" }],
  until: "2026-12-20T00:00:00.000Z",
};

const seeded = (
  id: string,
  nextStep?: Parameters<typeof gateMatterFixture>[0]["nextStep"]
): ReturnType<typeof gateMatterFixture> =>
  gateMatterFixture({
    at: "2026-12-11T09:00:00.000Z",
    id,
    nextLook: "2026-12-20T09:00:00.000Z",
    ...(nextStep ? { nextStep } : {}),
    steps: [{ ref: `msg:whatsapp|${id}`, text: "Follow up with vendor" }],
    watch: FUTURE_WATCH,
  });

describe("waitingIdsOf actionable do matters (babysit-2026-12-11-do-matter-watch-assignment)", () => {
  it("does not mark nextStep.kind === do matters as waiting even when a future watch is present", () => {
    const actionable = seeded("matter_00000000d001", {
      kind: "do",
      text: "Draft reply confirming the delivery window",
    });
    const waitingEvent = seeded("matter_00000000d002", {
      kind: "wait_event",
      text: "Wait for vendor confirmation",
      waitsOn: "Vendor confirmation",
    });
    const waitingOwner = seeded("matter_00000000d003", {
      kind: "wait_owner",
      text: "Owner calls the clinic directly",
      waitsOn: "Owner phone call",
    });
    const noDirection = seeded("matter_00000000d004");
    const waiting = waitingIdsOf(
      [actionable, waitingEvent, waitingOwner, noDirection],
      NOW
    );
    expect(waiting.has(actionable.id)).toBe(false);
    expect(waiting.has(waitingEvent.id)).toBe(true);
    expect(waiting.has(waitingOwner.id)).toBe(true);
    expect(waiting.has(noDirection.id)).toBe(true);
  });
});

describe("automatic assignment do matters (babysit-2026-12-11-do-matter-watch-assignment)", () => {
  it("unblocks automatic assignment for an actionable do matter with a future watch", () => {
    const actionable = seeded("matter_00000000d010", {
      kind: "do",
      text: "Check invoice details and prepare summary",
    });
    const waiting = waitingIdsOf([actionable], NOW);
    const block = automaticAssignmentBlockOf(
      {
        id: actionable.id,
        nextStep: {
          at: "2026-12-11T09:00:00.000Z",
          by: "life",
          kind: "do",
          text: "Check invoice details and prepare summary",
        },
        projects: [],
        steps: [
          {
            at: "2026-12-11T09:00:00.000Z",
            ref: `msg:whatsapp|${actionable.id}`,
          },
        ],
      },
      {
        dismissed: new Set(),
        isHeld: (): undefined => undefined,
        isHis: (): boolean => true,
        isParked: (): boolean => false,
        isWaiting: (id: string): boolean => waiting.has(id),
        requestsForOwner: [],
      }
    );
    expect(block).toBeNull();
  });
});

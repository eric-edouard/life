import { describe, expect, it } from "bun:test";

import type { MatterNow, RawRef } from "../../records/matter-event";
import { matterNowFixture } from "../../test-data/test-matters";
import type { BuildOutcome } from "./matter-observer-action-parts";
import { ObserverAction } from "./matter-observer-action-parts";
import { buildObserverAction } from "./matter-observer-actions";

const AT = "2026-12-02T10:00:00.000Z";
const source: RawRef = {
  at: AT,
  quote: "Please send the invoice",
  ref: "msg:whatsapp|timing",
};
const build = (
  over: Partial<ObserverAction>,
  existing?: MatterNow
): BuildOutcome =>
  buildObserverAction(
    ObserverAction.parse({
      ...(existing
        ? { action: "revise", id: existing.id }
        : {
            action: "open",
            evidence: "strong",
            goal: "Send the invoice",
            impact: "medium",
            matterKey: "send-invoice",
            steps: [
              { kind: "to_do", ref: source.ref, text: "Send the invoice" },
            ],
            title: "Send invoice",
          }),
      sources: [source],
      ...over,
    }),
    {
      at: AT,
      byId: new Map(existing ? [[existing.id, existing]] : []),
      items: [],
      lookup: [],
      nowMs: Date.parse(AT),
      policyHashOf: () => "test-policy",
      readInRun: new Map([[source.ref, { text: source.quote }]]),
      roundNotes: new Map(),
    }
  );
const nextLook = (
  over: Partial<ObserverAction>,
  existing?: MatterNow
): string | null | undefined => {
  const result = build(over, existing);
  if ("rejection" in result) {
    throw new Error(result.rejection.reason);
  }
  return result.drafts.find((e) => e.kind === "opened" || e.kind === "revised")
    ?.nextLook;
};

describe("observer timing validation", () => {
  it.each(["2026-12-02T09:59:00Z", AT])(
    "matter-deadline-passed: refuse %s",
    (deadline) => {
      expect(build({ deadline })).toMatchObject({
        rejection: { reason: "deadline_passed" },
      });
    }
  );
  it.each(["2026-12-02T09:59:00Z", AT, "2027-01-01T10:01:00Z"])(
    "matter-next-look-bounds: refuse %s",
    (look) => {
      expect(build({ nextLook: look })).toMatchObject({
        rejection: { reason: "next_check_out_of_range" },
      });
    }
  );
  it.each([
    ["2026-12-02T10:01:00Z", "2026-12-02T10:15:00.000Z"],
    ["2027-01-01T10:00:00Z", "2027-01-01T10:00:00.000Z"],
  ])("matter-next-look-bounds: clamp %s to %s", (look, expected) => {
    expect(nextLook({ nextLook: look })).toBe(expected);
  });
});

describe("observer deadline scheduling", () => {
  it.each([
    [
      "2026-12-03T10:00:00Z",
      "2026-12-04T10:00:00Z",
      "2026-12-03T10:00:00.000Z",
    ],
    [
      "2026-12-02T10:05:00Z",
      "2026-12-02T10:01:00Z",
      "2026-12-02T10:05:00.000Z",
    ],
  ])(
    "matter-next-look-deadline-clamp: %s bounds %s",
    (deadline, look, expected) => {
      expect(nextLook({ deadline, nextLook: look })).toBe(expected);
    }
  );
  it.each([
    ["2026-12-05T10:00:00Z", "2026-12-04T10:00:00.000Z"],
    ["2027-03-01T10:00:00Z", "2027-01-01T10:00:00.000Z"],
    ["2026-12-02T10:05:00Z", undefined],
    ["2026-12-03T10:15:00Z", undefined],
  ])("matter-deadline-default-look: %s schedules %s", (deadline, expected) => {
    expect(nextLook({ deadline })).toBe(expected);
  });
});

describe("observer timing on revisions", () => {
  const existing = matterNowFixture({
    deadline: "2026-12-05T10:00:00Z",
    id: "matter_0000000000a1",
    nextLook: "2026-12-03T10:00:00Z",
    primary: source,
    steps: [{ ref: source.ref }],
  });
  it("matter-next-look-deadline-clamp: an existing deadline also bounds a revised look", () => {
    expect(nextLook({ nextLook: "2026-12-06T10:00:00Z" }, existing)).toBe(
      "2026-12-05T10:00:00.000Z"
    );
  });
  it("matter-deadline-passed: an inherited past deadline permits revisions and never clamps a future look", () => {
    const overdue = { ...existing, deadline: "2026-12-01T10:00:00Z" };
    expect(nextLook({}, overdue)).toBeUndefined();
    expect(nextLook({ nextLook: "2026-12-02T10:01:00Z" }, overdue)).toBe(
      "2026-12-02T10:15:00.000Z"
    );
  });
  it("matter-deadline-default-look: clearing a look still leaves the deadline's day-before look", () => {
    const cleared: Partial<ObserverAction> = { nextLook: null };
    expect(nextLook(cleared, existing)).toBe("2026-12-04T10:00:00.000Z");
    expect(
      nextLook({ ...cleared, deadline: "2026-12-02T10:05:00Z" }, existing)
    ).toBeNull();
  });
  it("keeps an active snooze and leaves an unrelated revision's existing look alone", () => {
    expect(nextLook({}, existing)).toBeUndefined();
    expect(
      nextLook(
        { nextLook: "2026-12-02T10:01:00Z" },
        { ...existing, snoozedUntil: "2026-12-04T10:00:00Z" }
      )
    ).toBe("2026-12-04T10:00:00Z");
  });
});

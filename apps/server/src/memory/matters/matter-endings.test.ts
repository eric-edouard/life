import { describe, expect, it } from "bun:test";

import type { MatterNow } from "../../records/matter-event";
import { MatterEvent } from "../../records/matter-event";
import { NO_DELETIONS } from "../corrections/deletions";
import { projectMatterEvents } from "./matter-events";
import { draftEventIdOf } from "./matter-writer";

// Finding 6/7 ending table (B-MATTERS plan): record endings fold-close, every Drop drops, a suspected ending asks him.
const RAW = "msg:whatsapp|w1";
const RAW_LATER = "msg:whatsapp|w2";
const INSTANTS: Record<string, string> = {
  [RAW]: "2026-12-01T08:00:00Z",
  [RAW_LATER]: "2026-12-05T08:00:00Z",
};
const STEPS = ["mev_0000000000a1", "mev_0000000000a2"] as const;
const SUSPECTED = { kind: "closing" };

/** The landlord matter with two owed steps, then `then` (each a step ending or a suspicion, on a later raw line). */
const foldTwoStepsThen = (
  ...then: Record<string, unknown>[]
): MatterNow | undefined => {
  const events = [
    {
      at: "2026-12-01T09:00:00Z",
      by: "owner",
      goal: "Get the deposit back",
      kind: "opened",
      origin: "ask",
      primary: { at: INSTANTS[RAW], ref: RAW },
      said: "get my deposit back",
    },
    ...STEPS.map((id, i) => ({
      at: `2026-12-01T09:0${i + 1}:00Z`,
      id,
      kind: "step",
      owes: "owner",
      refs: [{ at: INSTANTS[RAW], ref: RAW }],
      stepKind: "to_do",
      text: `Step ${i}`,
    })),
    ...then.map((e) => ({
      at: "2026-12-06T09:00:00Z",
      kind: "step_ended",
      refs: [{ at: INSTANTS[RAW_LATER], ref: RAW_LATER }],
      ...e,
    })),
  ].map((e, i) =>
    MatterEvent.parse({
      by: "model",
      id: draftEventIdOf(i + 1),
      matterId: "matter_00000000000a",
      ...e,
    })
  );
  return projectMatterEvents(events, (ref) => INSTANTS[ref], NO_DELETIONS)
    .matters[0];
};
const ending = (
  step: string,
  end: string,
  by = "code"
): Record<string, unknown> => ({ by, ending: end, step });

describe("matter endings", () => {
  it("matter-folds-closed-when-last-actionable-step-ends & matter-all-drops-dropped: the last ending closes at once; all Drops close dropped", () => {
    expect(
      foldTwoStepsThen(...STEPS.map((s) => ending(s, "done", "model")))?.closed
    ).toMatchObject({ ending: "done", proof: "model" });
    expect(
      foldTwoStepsThen(...STEPS.map((s) => ending(s, "dropped")))?.closed
        ?.ending
    ).toBe("dropped");
    expect(
      foldTwoStepsThen(ending(STEPS[0], "dropped"), ending(STEPS[1], "done"))
        ?.closed?.ending
    ).toBe("done");
  });

  it("matter-link-only-endings-ask-him & matter-mixed-endings-ask-him: Life's suspicion (closing) asks him and no later record ending closes it", () => {
    expect(foldTwoStepsThen(SUSPECTED)?.lifecycle).toBe("closing");
    const mixed = foldTwoStepsThen(
      ending(STEPS[0], "done"),
      SUSPECTED,
      ending(STEPS[1], "done")
    );
    expect(mixed?.lifecycle).toBe("closing");
    expect(mixed?.steps.every((s) => s.ending)).toBe(true);
  });
});

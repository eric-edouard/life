import { activityWordsOf } from "@life/push-relay/apns-request";
import type { HeyLifePhase } from "@life/push-relay/push";
import type { z } from "zod";

/** Raw Hey Life entry state before wire-length shaping (`activityWordsOf`). */
export type HeyLifePhaseInput =
  | { answer: string; entry: number; kind: "answered" }
  | {
      canContinue: boolean;
      entry: number;
      kind: "entryEnded";
      text: string;
    }
  | { entry: number; kind: "answering"; step?: string };

/**
 * Shapes a Hey Life Live Activity state for `/notifications/hey-life`, clamping every text field (`asked`,
 * `firstLine`, `line`, `step`) to the push schema's 300-unit bound via `activityWordsOf`. Pure.
 */
export function heyLifeStateOf(input: {
  asked?: string | null;
  phase: HeyLifePhaseInput;
  wakeStart: string;
}): {
  asked?: string;
  phase: z.infer<typeof HeyLifePhase>;
  wakeStart: string;
} {
  const asked = activityWordsOf(input.asked);
  let phase: z.infer<typeof HeyLifePhase>;
  if (input.phase.kind === "answered") {
    const firstLine = activityWordsOf(input.phase.answer.split(/\r?\n/)[0]);
    phase = {
      answered: {
        entry: input.phase.entry,
        ...(firstLine !== undefined ? { firstLine } : {}),
      },
    };
  } else if (input.phase.kind === "entryEnded") {
    const line = activityWordsOf(input.phase.text);
    phase =
      line === undefined
        ? { answering: { entry: input.phase.entry } }
        : {
            entryEnded: {
              canContinue: input.phase.canContinue,
              entry: input.phase.entry,
              line,
            },
          };
  } else {
    const step = activityWordsOf(input.phase.step);
    phase = {
      answering: {
        entry: input.phase.entry,
        ...(step !== undefined ? { step } : {}),
      },
    };
  }
  return {
    ...(asked !== undefined ? { asked } : {}),
    phase,
    wakeStart: input.wakeStart,
  };
}

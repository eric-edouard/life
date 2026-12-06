import { z } from "zod";
import { ContextMarkdown } from "./fields";
import type { MatterIconKey } from "./matter-icon";

// A matter's id, its direction's parts and his pins on it (the matters themselves: `records/matter-event.ts`; legacy
// snapshots: `records/matter-version.ts`).

/** A matter's id: minted by code, never by a model. */
export const MatterId = z.string().regex(/^matter_[0-9a-f]{12}$/);

/** A matter's goal in words: one line, where it is going (Life's draft or his word). */
export const GoalText = z.string().trim().min(1).max(200);

/**
 * What a next step is: `do` (nothing blocks it: it can be done now), `wait_event` (something must arrive: a message, a
 * mail, a delivery, a date), `wait_owner` (something only he does: a call, a visit, a payment by his hand). The fourth
 * kind, `wait_decision` (an open decision he has not answered), is worked out when read (`nextStepNow`), never stored.
 */
export const NextStepKind = z.enum(["do", "wait_event", "wait_owner"]);

/**
 * A matter's next step, Life's draft or his word: one line saying what moves it now, its kind, for a wait what it waits
 * on, and its `context` (Markdown, as a card's: its `life:` links checked before it is written; Life's drafts from
 * `memory-matter-directions.v4` on).
 */
export const NextStep = z
  .object({
    context: ContextMarkdown.optional(),
    kind: NextStepKind,
    text: z.string().trim().min(1).max(200),
    waitsOn: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .refine((n) => n.kind === "do" || n.waitsOn, "a wait says what it waits on");
export type NextStep = z.infer<typeof NextStep>;

/**
 * What pins something to a matter: all of its steps' ids (a re-group finds it by them) and, beside them, its id when
 * written (from 21 Nov 2026; older lines lack it), which settles a tie between matters holding the same steps.
 */
export const PINNED = {
  matter: z.string().min(1).optional(),
  steps: z.array(z.string().min(1)).min(1),
};

/** How many later records a direction is shown, and compared with: the newest. */
export const LATER_SHOWN = 12;

/** Something pinned to a matter (`pinnedOf`), with when it was written. */
export interface Pin {
  at: string;
  matter?: string;
  steps: readonly string[];
}

/** His important mark on a matter, on or off, as pinned to its steps (`matter-important`): the latest for a matter wins. */
export interface ImportantPin extends Pin {
  important: boolean;
}

/** His word of which project a matter is of, as pinned to its steps (`matter-project`): the latest for a matter wins. */
export interface ProjectPin extends Pin {
  project: string;
}

/** His pick of a matter's icon, as pinned to its steps (`matter-icon`): the latest for a matter wins; null gives it back to Life. */
export interface IconPin extends Pin {
  icon: MatterIconKey | null;
}

/** His word of a matter's direction, pinned to its steps (`matter-direction`: a goal, a next step, or both). */
export interface DirectionPin extends Pin {
  by: "owner";
  goal?: string;
  nextStep?: NextStep;
}

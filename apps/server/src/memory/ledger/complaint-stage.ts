import { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { InferredPerson } from "../../records/inferred-person";

// Where a complaint about one of Life's cards points (`stageOf`): frozen into his complaint's ask when made, then
// recorded by `complaint-record.ts`.

/** The stage that makes each kind of Life's card: where a complaint about it points. Its prompt, when a model's, comes from the caller (`stageOf`). */
const STAGES: Record<RequestForOwnerGroup, string> = {
  // An agent question takes no complaint; a row of one would be a bug's.
  "agent question": "unknown",
  "at organization": "organizations",
  "contacts card": "contacts",
  ending: "matter-observer",
  // Written by code from a fixed list (`fix-owner-requests.ts`), no model.
  fix: "fixes",
  // Its prompt is the guess's own (`guessPromptOf`), never the episodes prompt now.
  "guessed person": "episodes",
  name: "names",
  "new matter": "matter-observer",
  "same person": "names",
  voice: "voice naming",
  "your move": "matter-observer",
};

/** The prompt the guess about who `ref` is was made with (its latest record's `madeBy`, as the card reads it), or `unknown`. */
const guessPromptOf = (
  ref: unknown,
  inferred: readonly Pick<InferredPerson, "id" | "madeBy">[]
) =>
  inferred.findLast((p) => `person:${p.id}` === ref)?.madeBy.prompt ??
  "unknown";

/** What `stageOf` is told: the guesses (`readInferred`) and each model stage's current prompt, by stage. */
export interface StageInputs {
  inferred: readonly Pick<InferredPerson, "id" | "madeBy">[];
  prompts: Readonly<Partial<Record<string, string>>>;
}

/** Card `card`'s kind, the stage that made it and the prompt it was made with: frozen into his complaint when made. */
export function stageOf(card: unknown, { inferred, prompts }: StageInputs) {
  const c = card as { group?: unknown; ref?: unknown } | null;
  const group = RequestForOwnerGroup.safeParse(c?.group);
  if (!group.success) {
    return { kind: "unknown" as const, prompt: null, stage: "unknown" };
  }
  const stage = STAGES[group.data];
  return {
    kind: group.data,
    prompt:
      group.data === "guessed person"
        ? guessPromptOf(c?.ref, inferred)
        : (prompts[stage] ?? null),
    stage,
  };
}

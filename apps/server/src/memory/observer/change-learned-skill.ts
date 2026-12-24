import { z } from "zod";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { notDone } from "../../core/refused";
import { LearnedSkillEvent, LearnedSkillId } from "../../records/learned-skill";
import { readLearnedSkillsCatalog } from "../reads/learned-skills";
import { locked } from "../store/memory-lock";
import { LEARNED_SKILLS } from "../store/memory-paths";

export const SkillChange = z.strictObject({
  id: LearnedSkillId,
  revision: z.iso.datetime(),
  kind: z.enum(["edited", "disabled", "enabled", "removed"]),
  text: z.string().trim().min(1).max(2000).optional(),
});

export async function changeLearnedSkill(input: z.infer<typeof SkillChange>) {
  const change = SkillChange.parse(input);
  const done = await locked(() => {
    const current = readLearnedSkillsCatalog().find((s) => s.id === change.id);
    if (
      !current ||
      current.at !== change.revision ||
      current.status === "retired" ||
      (current.status === "removed" && change.kind !== "enabled") ||
      (change.kind === "edited") !== (change.text !== undefined)
    ) {
      throw notDone(
        "This skill changed. Reopen it before making another change."
      );
    }
    const at = new Date(
      Math.max(clock().getTime(), Date.parse(current.at) + 1)
    ).toISOString();
    const event = LearnedSkillEvent.parse({
      id: current.id,
      at,
      schemaVersion: 1,
      kind: change.kind,
      ...(change.kind === "edited"
        ? { description: current.description, text: change.text }
        : {}),
    });
    appendJsonl(LEARNED_SKILLS, LearnedSkillEvent, [event]);
    return Promise.resolve({ id: current.id, at });
  });
  if (done === null) {
    throw notDone("Life is updating memory. Try again shortly.");
  }
  return done;
}

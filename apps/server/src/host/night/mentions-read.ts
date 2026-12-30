import { tiesNow } from "../../memory/identity/party";
import {
  placementOf,
  readMentions,
  readPeople,
} from "../../memory/people/read-people";

/** The kept mention counts and how they were placed, shared without a terminal context. */
export const readMentionSummary = async () => {
  const kept = await readMentions();
  return kept ? await readMentionPlacements(kept) : undefined;
};
const readMentionPlacements = async (
  kept: NonNullable<Awaited<ReturnType<typeof readMentions>>>
) => {
  const people = await readPeople();
  const ties = tiesNow(people);
  const all = Object.values(kept).flat();
  const byProof: Record<string, number> = {};
  for (const item of all) {
    const proof = placementOf(item, people, ties)?.proof ?? "unknown";
    byProof[proof] = (byProof[proof] ?? 0) + 1;
  }
  return { byProof, days: Object.keys(kept).length, mentions: all.length };
};

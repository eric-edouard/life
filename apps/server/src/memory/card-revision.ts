import { clock } from "../core/clock";
import { appendJsonl } from "../core/files";
import { LIFE_ASKER, OWNER_ASKER } from "../core/names";
import { DECISIONS, DECISIONS_VERSION, Line } from "./decision-lines";
import { decisionsNow } from "./decisions";

// His "Change something…" on a draft card (his ruling of 4 Dec 2026): his words go to the agent that asked it, never
// to Ask Life, and the card stays where it is, being redone, until its asker's card `revises` it in its place
// (`contestOfAskIn`) or `REVISION_WAIT` passes. Only this gesture revises a card: his other words never do.

/**
 * His words `words` asking card `id`'s asker to change its draft: one `revision-asked` line; its asker hears
 * `decision.revision_asked` (a paired agent's poll, the desk's wake). Refused on a card not open, with no draft or a
 * batch, or asked by no agent (his own app's, Life's).
 */
export function askRevision(id: string, words: string, now = clock()) {
  const d = decisionsNow(now).find((x) => x.id === id);
  if (d?.state !== "open") {
    throw new Error(`Not done: ${id} is ${d ? d.state : "no card"}.`);
  }
  if (d.drafts.length !== 1) {
    throw new Error(
      "Not done: only a card with one draft is changed this way."
    );
  }
  if (d.asker === OWNER_ASKER || d.asker === LIFE_ASKER) {
    throw new Error("Not done: no agent asked it: edit its draft by hand.");
  }
  appendJsonl(DECISIONS, Line, [
    {
      at: now.toISOString(),
      id,
      kind: "revision-asked",
      schemaVersion: DECISIONS_VERSION,
      words,
    },
  ]);
  return { kind: "revising", ref: id };
}

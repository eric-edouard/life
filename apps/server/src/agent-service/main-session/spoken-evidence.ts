import type { Database } from "bun:sqlite";

import { ownerWorkSince } from "../../core/settings";
import { readAsksForRefs } from "../../host/owner-requests/asks";
import { isGoneOf } from "../../host/owner-requests/life-thread";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isCut, isGone } from "../../memory/corrections/deletions";
import { askEntryOf } from "./thread-entries";

/** Only an original request root proves a match. Page offsets, speaker guesses and adjacent words do not. */
export function readSpokenEvidence(
  db: Database,
  conversation: string,
  refs: readonly string[]
) {
  const evidence = new Map<string, string>();
  const deleted = deletionsNow();
  const since = ownerWorkSince();
  const visible = new Set(
    refs.filter((ref) => !isGone(ref, deleted) && !isCut(ref, deleted))
  );
  for (const a of readAsksForRefs([...visible])) {
    const source = a.instruction;
    if (
      !source ||
      !visible.has(source.ref) ||
      a.via !== "watch" ||
      (a.after.confidence !== "low" && a.after.confidence !== "high") ||
      a.after.conversation !== conversation ||
      (since !== undefined && Date.parse(source.at) < Date.parse(since))
    )
      continue;
    const entry = askEntryOf(db, a.id);
    if (!entry || entry.deleted_at !== null || isGoneOf(deleted.refs, entry))
      continue;
    const trigger =
      a.after.trigger === "press"
        ? "press"
        : a.after.trigger === "continuation"
          ? "follow-up"
          : "wake";
    const decision =
      a.after.confidence === "low"
        ? a.why === "speaker not identified"
          ? "speaker unverified"
          : "low confidence"
        : "matched";
    const outcome =
      entry.error !== null
        ? "ended with an error"
        : entry.answered_at !== null
          ? "answer recorded"
          : "no outcome recorded";
    evidence.set(source.ref, `${trigger} ${decision}, ${outcome}`);
  }
  return evidence;
}

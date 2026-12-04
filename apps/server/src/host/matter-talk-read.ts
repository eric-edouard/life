import type { Database } from "bun:sqlite";
import { findAttentionMatter } from "../memory/attention-store";
import { readDesk } from "./desk-read";

// What a matter's conversation adds to `read_matter` (plan step 6, "The matter and its seat"): who moves next and his
// words told to its workers, read from the desk by the matter's id, never a scan of the ledger.

/** One of his messages in a matter's conversation, as its worker was handed it: when, his words, and its kind (`redraft`: a change he asked of a draft). */
interface Told {
  at: string;
  kind: string;
  words: string;
}

/**
 * Matter `id`'s conversation and attention state: since when he holds it (`ownerHoldsSince`, absent while Life does),
 * his words told to its workers (`told`, oldest first; a deleted thread entry's words never), plus its current wait,
 * next check, deadline, cited evidence (`sources`), and open premises (`unknowns`) when present.
 */
export function readMatterTalk(id: string) {
  const attention = findAttentionMatter(id);
  const read = readDesk((db) => toldOnMatterOf(db, id), [] as Told[]);
  return {
    ...(attention?.ownerHoldsSince
      ? { ownerHoldsSince: attention.ownerHoldsSince }
      : {}),
    ...(attention?.wait
      ? {
          wait: {
            ends: attention.wait.ends,
            expects: attention.wait.expects,
            since: attention.wait.since,
          },
        }
      : {}),
    ...(attention?.nextCheck ? { nextCheck: attention.nextCheck } : {}),
    ...(attention?.deadline ? { deadline: attention.deadline } : {}),
    ...(attention?.sources.length ? { sources: attention.sources } : {}),
    ...(attention?.unknowns.length ? { unknowns: attention.unknowns } : {}),
    told: read.state === "ok" ? read.value : [],
  };
}

/** His words told to matter `id`'s workers, oldest first; a deleted thread entry's never. */
export const toldOnMatterOf = (db: Database, id: string) =>
  db
    .query<Told, [string]>(
      "select h.handed_at as at, h.kind, e.words from handed_work h join assignment s on s.id = h.assignment_id join thread_entry e on e.id = h.entry_id where s.matter_id = ? and e.deleted_at is null and e.words is not null order by h.handed_at, h.rowid"
    )
    .all(id);

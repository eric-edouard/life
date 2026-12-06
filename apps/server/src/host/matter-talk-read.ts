import type { Database } from "bun:sqlite";
import { instructionsFor, modeOf } from "../memory/instructions";
import { subjectOfMatter } from "../memory/matters/matter-filter";
import { readMatterByIdIndexed } from "../memory/matters/matter-index";
import { matterNowOfLegacy } from "../memory/matters/matter-legacy";
import { readMattersNow } from "../memory/matters/matter-store";
import type { MatterMode, MatterNow } from "../records/matter-event";
import { readDesk } from "./desk-read";
import {
  type MatterWorkLease,
  type MatterWorkRow,
  matterWorkOf,
} from "./move-read";

// What a matter's conversation adds to `read_matter` (plan step 6, "The matter and its seat"): who moves next and his
// words told to its workers, read from the desk by the matter's id, never a scan of the ledger; and the matter as
// `MatterNow` reads it (#2443, wire v2), beside the fields the phone still decodes until its UI ships.

/** One of his messages in a matter's conversation, as its worker was handed it: when, his words, and its kind (`redraft`: a change he asked of a draft). */
interface Told {
  at: string;
  kind: string;
  words: string;
}

/**
 * Matter `id`'s conversation and matter state: since when he holds it (`ownerHoldsSince`, absent while Life does),
 * his words told to its workers (`told`, oldest first; a deleted thread entry's words never), plus its current wait,
 * next look, deadline, cited evidence (`sources`), and open premises (`unknowns`) when present.
 */
export function readMatterTalk(id: string) {
  const stored = readMattersNow().find((m) => m.id === id);
  const read = readDesk((db) => toldOnMatterOf(db, id), [] as Told[]);
  // The log's matter (`stored` is it in the old fields' shape); the legacy store's on an install not moved yet.
  const now =
    readMatterByIdIndexed(id) ?? (stored && matterNowOfLegacy(stored));
  const work = readDesk((db) => workOf(matterWorkOf(db, id)), IDLE);
  return {
    ...(now &&
      matterWireOf(
        now,
        now.mode ??
          modeOf(
            instructionsFor(
              stored
                ? subjectOfMatter(stored)
                : { matter: id, people: now.people, projects: now.projects }
            )
          ),
        work.state === "ok" ? work.value : IDLE
      )),
    ...(stored?.ownerHoldsSince
      ? { ownerHoldsSince: stored.ownerHoldsSince }
      : {}),
    ...(stored?.wait
      ? {
          wait: {
            expects: stored.wait.expects,
            since: stored.wait.since,
          },
        }
      : {}),
    ...(stored?.nextLook ? { nextLook: stored.nextLook } : {}),
    ...(stored?.deadline ? { deadline: stored.deadline } : {}),
    ...(stored?.sources.length ? { sources: stored.sources } : {}),
    ...(stored?.unknowns.length ? { unknowns: stored.unknowns } : {}),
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

/** A matter's worker as `read_matter` gives it (#2443): its agent, its lease, its last turn's outcome. */
interface MatterWork {
  agent?: string;
  lastResult?: string;
  lease: MatterWorkLease;
}

const IDLE: MatterWork = { lease: "idle" };

/** The desk's `matter_work` row as `MatterWork`; idle with no agent when no worker holds it. Pure. */
const workOf = (row: MatterWorkRow | null): MatterWork =>
  row
    ? {
        agent: row.agent_id,
        lease: row.lease,
        ...(row.last_result && { lastResult: row.last_result }),
      }
    : IDLE;

/** One dated line of a matter's history: what happened (`kind`), when, and its words or record when it has them. */
interface HistoryLine {
  at: string;
  ending?: string;
  kind: "opened" | "step" | "watch" | "deferred" | "closed";
  ref?: string;
  text?: string;
}

/** `m`'s history, oldest first: its opening, each step (at its first record's instant), its watch, his deferral, its close. Pure. */
function matterHistoryOf(m: MatterNow): HistoryLine[] {
  const lines: HistoryLine[] = [
    { at: m.primary.at, kind: "opened", ref: m.primary.ref, text: m.goal },
    ...m.steps.map(
      (s): HistoryLine => ({
        at: s.refs[0]?.at ?? m.primary.at,
        kind: "step",
        ...(s.refs[0] && { ref: s.refs[0].ref }),
        ...(s.text && { text: s.text }),
        ...(s.ending && { ending: s.ending }),
      })
    ),
    ...(m.watch
      ? [{ at: m.watch.since, kind: "watch" as const, text: m.watch.expects }]
      : []),
    ...(m.deferredAt ? [{ at: m.deferredAt, kind: "deferred" as const }] : []),
    ...(m.closed
      ? [{ at: m.closed.at, ending: m.closed.ending, kind: "closed" as const }]
      : []),
  ];
  return lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * `read_matter`'s v2 fields (#2443, section 4): `lifecycle`, `closed` (its ending, who proved it, the records it rests
 * on), `control`, `mode` (his on it, else his instructions'), `watch` (what it waits for, from whom, until when), `work`
 * and `history`. Added beside the old fields, none removed until the phone ships. Pure.
 */
const matterWireOf = (m: MatterNow, mode: MatterMode, work: MatterWork) => ({
  control: m.control,
  history: matterHistoryOf(m),
  lifecycle: m.lifecycle,
  mode,
  work,
  ...(m.closed && {
    closed: {
      at: m.closed.at,
      ending: m.closed.ending,
      proof: m.closed.proof,
      refs: m.closed.refs,
    },
  }),
  ...(m.watch && {
    watch: {
      expects: m.watch.expects,
      ...(m.watch.who && { who: m.watch.who }),
      ...(m.watch.until && { until: m.watch.until }),
    },
  }),
});

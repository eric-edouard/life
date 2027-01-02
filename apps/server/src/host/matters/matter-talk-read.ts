import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import type {
  MatterWorkLease,
  MatterWorkRow,
} from "../../agent-service-reads/move-read";
import { matterWorkOf } from "../../agent-service-reads/move-read";
import { toldOnMatterOf } from "../../agent-service-reads/thread-reads";
import { visibleRawSourcesSyncOf } from "../../memory/matters/matter-direct";
import { renderMatterDocument } from "../../memory/matters/matter-document";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import type { MatterNow } from "../../records/matter-event";

// What a matter's conversation adds to `read_matter` (plan step 6, "The matter and its seat"): his words told to its
// workers, read from the agent service by the matter's id, never a scan of the ledger; and the matter as `MatterNow` reads it
// (#2443, wire v2), read from the matter index.

const matterDocumentFieldsOf = (
  now: MatterNow,
  openStepChars?: number
): {
  body?: string;
  bodySuppressed?: true;
  deadline?: string;
  document: string;
  ownerNotes?: MatterNow["ownerNotes"];
  unknowns?: string[];
} => ({
  document: renderMatterDocument(now, openStepChars),
  ...(now.body !== undefined &&
  now.body.length > 0 &&
  now.bodySuppressed !== true
    ? { body: now.body }
    : {}),
  ...(now.bodySuppressed === true ? { bodySuppressed: true } : {}),
  ...(now.ownerNotes !== undefined && now.ownerNotes.length > 0
    ? { ownerNotes: now.ownerNotes }
    : {}),
  ...(now.deadline !== undefined &&
  now.deadline !== null &&
  now.deadline.length > 0
    ? { deadline: now.deadline }
    : {}),
  ...(now.unknowns !== undefined && now.unknowns.length > 0
    ? { unknowns: now.unknowns }
    : {}),
});

/**
 * Matter `id`'s conversation and matter state: the matter as its events read (`matterWireOf`), his words told to its
 * workers (`told`, oldest first; a deleted thread entry's words never), and its deadline, cited evidence (`sources`)
 * and open premises (`unknowns`) when present. `openStepChars`: `renderMatterDocument`'s.
 */
export function readMatterTalk(id: string, openStepChars?: number) {
  const now = readMatterById(id);
  const read = readAgentServiceStore(
    (db) => toldOnMatterOf(db, id),
    [] as ReturnType<typeof toldOnMatterOf>
  );
  const work = readAgentServiceStore(
    (db) => workOf(matterWorkOf(db, id)),
    IDLE
  );
  const sources = now ? visibleRawSourcesSyncOf(now) : [];
  return {
    ...(now && matterWireOf(now, work.state === "ok" ? work.value : IDLE)),
    ...(now === null || now === undefined
      ? {}
      : matterDocumentFieldsOf(now, openStepChars)),
    ...(sources.length > 0 ? { sources } : {}),
    told: read.state === "ok" ? read.value : [],
  };
}

/** A matter's worker as `read_matter` gives it (#2443): its agent, its lease, its last turn's outcome. */
interface MatterWork {
  agent?: string;
  lastResult?: string;
  lease: MatterWorkLease;
}

const IDLE: MatterWork = { lease: "idle" };

/** The agent service's `matter_work` row as `MatterWork`; idle with no agent when no worker holds it. Pure. */
const workOf = (row: MatterWorkRow | null): MatterWork =>
  row
    ? {
        agent: row.agent_id,
        lease: row.lease,
        ...(row.last_result !== null && row.last_result.length > 0
          ? { lastResult: row.last_result }
          : {}),
      }
    : IDLE;

/** A matter closed because its mail went to junk or trash, as its history says it. */
const JUNKED = "Closed: its mail was moved to junk or trash";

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
    ...m.steps.map((s): HistoryLine => ({
      at: s.refs[0]?.at ?? m.primary.at,
      kind: "step",
      ...(s.refs[0] && { ref: s.refs[0].ref }),
      ...(s.text !== undefined && s.text.length > 0 ? { text: s.text } : {}),
      ...(s.ending === undefined ? {} : { ending: s.ending }),
    })),
    ...(m.watch
      ? [{ at: m.watch.since, kind: "watch" as const, text: m.watch.expects }]
      : []),
    ...(m.deferredAt !== undefined && m.deferredAt.length > 0
      ? [{ at: m.deferredAt, kind: "deferred" as const }]
      : []),
    ...(m.closed
      ? [
          {
            at: m.closed.at,
            ending: m.closed.ending,
            kind: "closed" as const,
            ...(m.closed.why === "junked" && { text: JUNKED }),
          },
        ]
      : []),
  ];
  return lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * `read_matter`'s v2 fields (#2443, section 4): `lifecycle`, `closed` (its ending, who proved it, the records it rests
 * on), `control`, `watch` (what it waits for, from whom, until when), `work`
 * and `history`. Pure.
 */
const matterWireOf = (m: MatterNow, work: MatterWork) => ({
  control: m.control,
  ...(m.heldSince !== undefined && m.heldSince.length > 0
    ? { heldSince: m.heldSince }
    : {}),
  history: matterHistoryOf(m),
  lifecycle: m.lifecycle,
  work,
  ...(m.closed && {
    closed: {
      at: m.closed.at,
      ending: m.closed.ending,
      proof: m.closed.proof,
      // A closing may cite one turn twice, by two quotes: each record is one link.
      refs: [...new Map(m.closed.refs.map((r) => [r.ref, r])).values()],
      ...(m.closed.why && { why: m.closed.why }),
    },
  }),
  ...(m.watch && {
    watch: {
      expects: m.watch.expects,
      ...(m.watch.who !== undefined && m.watch.who !== ""
        ? { who: m.watch.who }
        : {}),
      ...(m.watch.until !== undefined && m.watch.until !== ""
        ? { until: m.watch.until }
        : {}),
    },
  }),
});

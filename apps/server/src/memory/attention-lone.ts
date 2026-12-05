import { clock } from "../core/clock";
import type { AttentionMatter } from "../records/attention";
import { PersonRef } from "../records/fields";
import type { Observation } from "../records/observation";
import { isAttentionMoveHidden, liveMatterBook } from "./attention-book";
import { subjectOfMatter } from "./attention-filter";
import {
  attentionMatterIdOf,
  recheckOf,
  sourceVersionsOf,
} from "./attention-state";
import { appendAllUnlessMoved, readAttentionMatters } from "./attention-store";
import { sweepAttentionMatters } from "./attention-sweep";
import { type Deletions, isGone, sourceRefOf } from "./deletions";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { isOwedByHim, type MatterView } from "./matter-read";
import { readMatterRecords } from "./matters";
import { deletionsNow } from "./memory-files";
import { OWNER } from "./read-truth";
import { readPeople } from "./who";
import { dayNow } from "./zones";

const uniq = <T>(list: T[]) => [...new Set(list)];

// A step he owes that no matter holds (a lone observation) was never read again by any model: its card asked him for
// weeks though his reply that it was done sat in Life (case look-2-lone-step-never-read). Each becomes a one-step
// attention matter, so the observer reads it like any other.

/** The step kinds he owes that an observation carries (a to-do item closes by his tick in his list, never here). */
const OWED_OBSERVATION_TYPES: readonly Observation["type"][] = [
  "promise",
  "to_do",
];

/**
 * The one-step attention matter for a lone observation of a step he owes, shown as its card shows today: offered when
 * it was said (no arrival wakes for it), at its own instant (never ahead of matters that moved since), its next check
 * its private recheck from then, or sooner the look before it asks him (`dueAtOf`). Pure.
 */
export function loneStepMatterOf(
  o: Observation,
  policyHashOf: (m: AttentionMatter) => string
): AttentionMatter {
  const matterKey = `step:${o.id}`;
  const sourceRef =
    o.source.channel === "voice"
      ? o.source.ref
      : sourceRefOf(o.source.channel, o.source.ref);
  const sources = [
    {
      at: o.at,
      channel: o.source.channel,
      quote: o.quote.slice(0, 300),
      sourceRef,
    },
  ];
  const id = attentionMatterIdOf(matterKey, sourceRef);
  const subjects = [...o.subjects, o.speaker];
  const m: AttentionMatter = {
    areas: o.area ? [o.area] : [],
    at: o.at,
    deadline: null,
    delivery: "offer",
    evidence: "strong",
    feedback: null,
    goal: o.text.slice(0, 200),
    id,
    impact: "medium",
    materialChange: "none",
    matterKey,
    nextCheck: recheckOf({ at: o.at, id }),
    notifiedAt: o.at,
    notifiedDeadline: null,
    notifiedVersions: sourceVersionsOf(sources),
    people: uniq(
      subjects.filter((s) => s !== OWNER && PersonRef.safeParse(s).success)
    ),
    policyHash: "0000000000000000",
    primarySource: sourceRef,
    projects: uniq(
      subjects.flatMap((s) =>
        s.startsWith("project:") ? [s.slice("project:".length)] : []
      )
    ),
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources,
    state: "offered",
    steps: [
      {
        kind: o.type === "promise" ? "promise" : "to_do",
        ref: o.id,
        ...(o.when ? { due: o.when } : {}),
      },
    ],
    title: o.text.slice(0, 160),
    unknowns: [],
  };
  return { ...m, policyHash: policyHashOf(m) };
}

/** The lone observations of steps he owes in `book` (no stored matter holds them), as one-step matters, none he deleted. Pure. */
export function loneStepMattersOf(
  book: readonly Pick<MatterView, "lone" | "steps">[],
  observations: readonly Observation[],
  d: Deletions,
  policyHashOf: (m: AttentionMatter) => string
): AttentionMatter[] {
  const byId = new Map(observations.map((o) => [o.id, o]));
  return book.flatMap((v) => {
    const o = v.lone ? byId.get(v.steps[0]?.ref ?? "") : undefined;
    if (!(o && OWED_OBSERVATION_TYPES.includes(o.type))) {
      return [];
    }
    const m = loneStepMatterOf(o, policyHashOf);
    return isGone(m.id, d) ? [] : [m];
  });
}

/** Seeds every lone step he owes into the attention store (`appendAllUnlessMoved`), before the sweep reads it. */
export async function seedLoneSteps(now: Date) {
  const records = await readMatterRecords(await readPeople());
  const rules = attentionRulesNow(now);
  const seeded = loneStepMattersOf(
    liveMatterBook(records, dayNow(now)),
    records.observations,
    deletionsNow(),
    (m) => attentionPolicyHash(subjectOfMatter(m), rules)
  );
  return appendAllUnlessMoved(seeded);
}

/**
 * `look-at`: the lone steps seeded, then the observer looks now at `ids`, or (`moves`) at every open matter with a step
 * he owes and a card he sees, `parallel` sweeps side by side. It writes only what the night writes.
 */
export async function lookAt(
  ids: readonly string[],
  opts: { limit?: number; moves?: boolean; parallel?: number } = {}
) {
  const now = clock();
  const seeded = await seedLoneSteps(now);
  const picked = opts.moves
    ? readAttentionMatters(deletionsNow(), (await readPeople()).refOf)
        .filter(
          (m) =>
            (m.state === "open" || m.state === "offered") &&
            m.steps.some((s) => isOwedByHim(s.kind)) &&
            !isAttentionMoveHidden(m, now)
        )
        .map((m) => m.id)
    : ids;
  const only = picked.slice(0, opts.limit ?? picked.length);
  const lanes = Math.max(1, opts.parallel ?? 4);
  const results = await Promise.all(
    Array.from({ length: lanes }, (_, lane) =>
      sweepAttentionMatters({
        only: only.filter((_id, i) => i % lanes === lane),
      })
    )
  );
  const applied = results.flatMap((r) => r.applied);
  return {
    closed: uniq(applied.filter((m) => m.closedAt).map((m) => m.id)),
    failed: results.flatMap((r) => r.failed),
    lookedAt: only.length,
    seeded: seeded.length,
  };
}

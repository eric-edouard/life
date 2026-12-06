import { clock } from "../../core/clock";
import { PersonRef, slug } from "../../records/fields";
import { loneStepKeyOf, type Matter } from "../../records/matter-version";
import type { Observation } from "../../records/observation";
import { type Deletions, isGone, sourceRefOf } from "../deletions";
import { matterPolicyHash, matterRulesNow } from "../instructions";
import { deletionsNow } from "../memory-files";
import { OWNER } from "../read-truth";
import { readPeople } from "../who";
import { dayNow } from "../zones";
import { liveMatterBook } from "./matter-book";
import { matterGateOf } from "./matter-delivery";
import { subjectOfMatter } from "./matter-filter";
import { matterIdOf, recheckOf, sourceVersionsOf } from "./matter-state";
import { appendAllUnlessMoved, readMatters } from "./matter-store";
import { sweepMatters } from "./matter-sweep";
import { isOwedByHim, type MatterView } from "./matter-view";
import { readMatterRecords } from "./matters";

const uniq = <T>(list: T[]) => [...new Set(list)];

// A step he owes that no matter holds (a lone observation) was never read again by any model: its card asked him for
// weeks though his reply that it was done sat in Life (case look-2-lone-step-never-read). Each becomes a one-step
// matter, so the observer reads it like any other.

/**
 * The one-step matter for a lone observation of a step he owes, shown as its card shows today: offered when
 * it was said (no arrival wakes for it), at its own instant (never ahead of matters that moved since), its next look
 * its private recheck from then, or sooner the look before it asks him (`dueAtOf`). Pure.
 */
export function loneStepMatterOf(
  o: Observation,
  policyHashOf: (m: Matter) => string
): Matter {
  const matterKey = loneStepKeyOf(o.id);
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
  const id = matterIdOf(matterKey, sourceRef);
  const steps: Matter["steps"] = [
    {
      kind: o.type === "promise" ? "promise" : "to_do",
      ref: o.id,
      ...(o.when ? { due: o.when } : {}),
    },
  ];
  const subjects = [...o.subjects, o.speaker];
  const m: Matter = {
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
    nextLook: recheckOf({ at: o.at, id, sources, steps }),
    notifiedAt: o.at,
    notifiedDeadline: null,
    notifiedVersions: sourceVersionsOf(sources),
    people: uniq(
      subjects.filter((s) => s !== OWNER && PersonRef.safeParse(s).success)
    ),
    policyHash: "0000000000000000",
    primarySource: sourceRef,
    projects: uniq(
      subjects.flatMap((s) => {
        const project = s.slice("project:".length);
        return s.startsWith("project:") && slug.safeParse(project).success
          ? [project]
          : [];
      })
    ),
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources,
    state: "offered",
    steps,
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
  policyHashOf: (m: Matter) => string
): Matter[] {
  const byId = new Map(observations.map((o) => [o.id, o]));
  return book.flatMap((v) => {
    const o = v.lone ? byId.get(v.steps[0]?.ref ?? "") : undefined;
    if (!(o && isOwedByHim(o.type))) {
      return [];
    }
    const m = loneStepMatterOf(o, policyHashOf);
    return isGone(m.id, d) ? [] : [m];
  });
}

/** Seeds every lone step he owes into the matter store (`appendAllUnlessMoved`), before the sweep reads it. */
export async function seedLoneSteps(now: Date) {
  const records = await readMatterRecords(await readPeople());
  const rules = matterRulesNow(now);
  const seeded = loneStepMattersOf(
    liveMatterBook(records, dayNow(now)),
    records.observations,
    deletionsNow(),
    (m) => matterPolicyHash(subjectOfMatter(m), rules)
  );
  return appendAllUnlessMoved(seeded);
}

/**
 * `look-at`: the lone steps seeded, then the observer looks now at `ids`, or (`moves`) at every open matter with a step
 * he owes and a card he sees, quiet ones included ("Done, or still on?" lists them), `parallel` sweeps side by side. It
 * writes only what the night writes.
 */
export async function lookAt(
  ids: readonly string[],
  opts: { limit?: number; moves?: boolean; parallel?: number } = {}
) {
  const now = clock();
  const seeded = await seedLoneSteps(now);
  const picked = opts.moves
    ? readMatters(deletionsNow(), (await readPeople()).refOf)
        .filter(
          (m) =>
            (m.state === "open" || m.state === "offered") &&
            m.steps.some((s) => isOwedByHim(s.kind) && !s.ending) &&
            matterGateOf(m, now) !== "hidden"
        )
        .map((m) => m.id)
    : ids;
  const only = picked.slice(0, opts.limit ?? picked.length);
  const lanes = Math.min(Math.max(1, opts.parallel ?? 4), only.length);
  const results = await Promise.all(
    Array.from({ length: lanes }, (_, lane) =>
      sweepMatters({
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

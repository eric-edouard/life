import { join } from "node:path";
import { z } from "zod";
import { writeJson } from "../core/files";
import { callCharsOf } from "../models/llm";
import type { AttentionMatter } from "../records/attention";
import type { MadeBy } from "../records/fields";
import { GoalText } from "../records/matter";
import { sourceVersionsOf } from "./attention-state";
import { readAttentionMatters } from "./attention-store";
import type { Decision } from "./decision-lines";
import { decisionsNow } from "./decisions";
import { begin, readsOf } from "./run";
import { clip } from "./units";

// Group by ending (docs/glossary.md: fold): a matter is one outcome the owner can recognise as finished, so open
// matters that end in the same outcome become one. The model judges which do (`groupByEnding`, one call over every
// open matter); code folds each group (`foldOf`): the oldest matter keeps its id and takes every step and source, each
// other one gets a last revision `foldedInto` it and reads as gone (`readAttentionMatters`). Steps keep their refs, so
// cards, desk anchors, pins and deletions, all keyed by step, follow them. Run once by the fold migration on the
// owner's OK of the exact list (`host/migrate.ts`).

export const ENDINGS_PROMPT = "memory-matter-endings.v1";
const CALL_ID = /^m(\d+)$/;
/** The characters of a matter's primary quote a call is shown. */
const QUOTE_CHARS = 160;

/** One group the model gave: two or more open matters with one ending, its name and goal. Matters as ids, the survivor first. */
export const FoldGroup = z
  .object({
    goal: GoalText,
    matters: z.array(z.string()).min(2),
    title: z.string().trim().min(1).max(160),
  })
  .strict();
export type FoldGroup = z.infer<typeof FoldGroup>;

const isOpen = (m: AttentionMatter) =>
  m.state === "open" || m.state === "offered";

/** What a call is shown of one matter: words, people and places it belongs, never its sources' ids. Pure. */
const shownOf = (m: AttentionMatter, i: number) => {
  const quote =
    m.sources.find((s) => s.sourceRef === m.primarySource)?.quote ??
    m.sources[0]?.quote;
  return {
    goal: m.goal,
    id: `m${i + 1}`,
    title: m.title,
    ...(m.nextStep ? { next: m.nextStep.text } : {}),
    ...(quote ? { quote: clip(quote, QUOTE_CHARS) } : {}),
    ...(m.people.length ? { people: m.people } : {}),
    ...(m.projects.length ? { projects: m.projects } : {}),
    ...(m.areas.length ? { areas: m.areas } : {}),
    steps: m.steps.length,
  };
};

/**
 * Every open matter in one call, never cut by a size: two parts of one ending in two calls are never compared, so they
 * stay two matters. Past `limit` the quotes and next steps go; past it still, it throws. Pure.
 */
export function oneCallOf(open: readonly AttentionMatter[], limit: number) {
  const full = open.map(shownOf);
  if (JSON.stringify(full).length <= limit) {
    return full;
  }
  const short = full.map(({ next: _n, quote: _q, ...rest }) => rest);
  if (JSON.stringify(short).length <= limit) {
    return short;
  }
  throw new Error(
    `${open.length} open matters exceed one call (${limit} characters): grouping by ending needs them all in one`
  );
}

/**
 * The groups of `open` (live, in the store's order: oldest first) the model says end in one outcome, each matter in at
 * most one group, its ids real and the oldest first, all in one call (`oneCallOf`). Writes nothing.
 */
export async function groupByEnding(live: readonly AttentionMatter[]) {
  const open = live.filter(isOpen);
  const step = await begin("matter-endings", "main", {
    prompt: ENDINGS_PROMPT,
  });
  const order = new Map(open.map((m, i) => [m.id, i]));
  const shown = oneCallOf(open, callCharsOf(step.llm));
  const groups: FoldGroup[] = [];
  const placed = new Set<string>();
  await step.attempt(async () => {
    const reply = await step.ask({
      dir: join(step.dir, "call-1"),
      input: { matters: shown },
      prompt: ENDINGS_PROMPT,
      reads: readsOf(open.map((m) => ({ source: "memory", unit: m.id }))),
    });
    const list = (reply as { groups?: unknown } | null)?.groups;
    for (const raw of Array.isArray(list) ? list : []) {
      const g = FoldGroup.safeParse(raw);
      if (!g.success) {
        continue;
      }
      const ids = [
        ...new Set(
          g.data.matters.flatMap((key) => {
            const m = open[Number(CALL_ID.exec(key)?.[1]) - 1];
            return m && !placed.has(m.id) ? [m.id] : [];
          })
        ),
      ].toSorted((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      if (ids.length >= 2) {
        for (const id of ids) {
          placed.add(id);
        }
        groups.push({ ...g.data, matters: ids });
      }
    }
  });
  await step.end({ groups: groups.length });
  return { groups, madeBy: step.madeBy(ENDINGS_PROMPT) };
}

const union = <T>(lists: readonly (readonly T[])[]) => [
  ...new Set(lists.flat()),
];
const earliest = (values: (string | null)[]) =>
  values.filter((v): v is string => v !== null).toSorted()[0] ?? null;
const latest = (values: (string | null)[]) =>
  values
    .filter((v): v is string => v !== null)
    .toSorted()
    .at(-1) ?? null;

/**
 * The revisions that fold `group` over `live`: the survivor's (its id, key and primary source; the group's title and
 * goal; every step, source, person, project and area; the earliest deadline and check, the latest snooze; the highest
 * impact, strong evidence and offer when any has them; every rejected closure; the survivor's wait, else the first
 * member's; deferred only when every member is; its policy hash anew; offered,
 * and never offered again for the fold itself, when any was) and one `foldedInto` revision per other matter. None when
 * any of its matters is no longer live and open, or it holds fewer than two. Pure.
 */
export function foldOf(
  group: FoldGroup,
  live: readonly AttentionMatter[],
  at: string,
  madeBy: MadeBy,
  policyHashOf: (m: AttentionMatter) => string
): AttentionMatter[] {
  const byId = new Map(live.map((m) => [m.id, m]));
  const members = [...new Set(group.matters)].map((id) => byId.get(id));
  const [survivor, ...absorbed] = members;
  if (
    !survivor ||
    absorbed.length === 0 ||
    members.some((m) => !(m && isOpen(m)))
  ) {
    return [];
  }
  const all = members as AttentionMatter[];
  const steps = [
    ...new Map(all.flatMap((m) => m.steps).map((s) => [s.ref, s])).values(),
  ];
  const sources = [
    ...new Map(
      all.flatMap((m) => m.sources).map((s) => [`${s.sourceRef}\0${s.at}`, s])
    ).values(),
  ];
  const notifiedAt = earliest(all.map((m) => m.notifiedAt));
  const folded: AttentionMatter = {
    ...survivor,
    areas: union(all.map((m) => m.areas)),
    at,
    deadline: earliest(all.map((m) => m.deadline)),
    delivery: all.some((m) => m.delivery === "offer") ? "offer" : "private",
    evidence: all.some((m) => m.evidence === "strong") ? "strong" : "uncertain",
    goal: group.goal,
    impact: (["high", "medium", "low"] as const).find((i) =>
      all.some((m) => m.impact === i)
    ) as AttentionMatter["impact"],
    madeBy,
    materialChange: "none",
    nextCheck: earliest(all.map((m) => m.nextCheck)),
    people: union(all.map((m) => m.people)),
    projects: union(all.map((m) => m.projects)),
    rev: survivor.rev + 1,
    snoozedUntil: latest(all.map((m) => m.snoozedUntil)),
    sources,
    steps,
    title: group.title,
    unknowns: union(all.map((m) => m.unknowns)).slice(0, 8),
    ...(notifiedAt
      ? {
          notifiedAt,
          notifiedDeadline: earliest(all.map((m) => m.notifiedDeadline)),
          notifiedVersions: sourceVersionsOf(sources),
          state: "offered" as const,
        }
      : {}),
  };
  const rejected = union(all.map((m) => m.rejectedClosures ?? []));
  if (rejected.length > 0) {
    folded.rejectedClosures = rejected;
  }
  // The survivor's wait, else the first member's; deferred only while every member is (one not deferred still asks).
  const wait = survivor.wait ?? all.find((m) => m.wait)?.wait;
  if (wait) {
    folded.wait = wait;
  }
  const deferredAt = all.every((m) => m.deferredAt)
    ? latest(all.map((m) => m.deferredAt ?? null))
    : null;
  folded.deferredAt = deferredAt ?? undefined;
  // He holds the fold when he held any member: since the earliest.
  const [held] = all.flatMap((m) => m.ownerHoldsSince ?? []).toSorted();
  folded.ownerHoldsSince = held;
  folded.policyHash = policyHashOf(folded);
  return [
    folded,
    ...(absorbed as AttentionMatter[]).map((m) => ({
      ...m,
      at,
      foldedInto: survivor.id,
      madeBy,
      rev: m.rev + 1,
    })),
  ];
}

/** One matter as the fold list shows it: its id, words, state, steps and the open cards on it. */
const listedOf = (m: AttentionMatter, cards: readonly Decision[]) => ({
  cards: cards
    .filter(
      (d) =>
        d.state === "open" &&
        (d.matter === m.id || m.steps.some((s) => s.ref === d.subject))
    )
    .map((d) => d.id),
  goal: m.goal,
  id: m.id,
  state: m.state,
  steps: m.steps.map((s) => s.ref),
  title: m.title,
});

/**
 * The fold list, before and after, written to `out` (never in memory/): every open matter's id, then each group the
 * model gave, its title and goal and each of its matters as it reads now (steps, open cards). What the owner OKs; run
 * on a copy (`scripts/replay.ts --group`); `only`: those matters alone, a small sample first.
 */
export async function writeFoldList(out: string, only?: readonly string[]) {
  const live = readAttentionMatters().filter(
    (m) => !only || only.includes(m.id)
  );
  const cards = decisionsNow();
  const { groups, madeBy } = await groupByEnding(live);
  const byId = new Map(live.map((m) => [m.id, m]));
  writeJson(out, {
    groups: groups.map((g) => ({
      goal: g.goal,
      matters: g.matters.flatMap((id) => {
        const m = byId.get(id);
        return m ? [listedOf(m, cards)] : [];
      }),
      title: g.title,
    })),
    madeBy,
    open: live.filter(isOpen).map((m) => m.id),
  });
  return { failed: 0, groups: groups.length };
}

import { join } from "node:path";
import { z } from "zod";
import { appendJsonl } from "../core/files";
import { isPromptVersion } from "../models/prompt-parts";
import { Link, LinkBatch } from "../records/link";
import { readBatches } from "./endings";
import { isLaterCandidate, laterRecordsOf } from "./matter-later-records";
import {
  episodeAt,
  isEnded,
  type MatterStepNow,
  type MatterView,
  matterPeopleOf,
} from "./matter-read";
import { ACTIONABLE } from "./matter-records";
import { isFullMatter, readMatterBookAndRecords } from "./matters";
import { LINKS } from "./memory-files";
import { foundQuotes } from "./quote-check";
import { OWNER } from "./read-truth";
import { begin, chunks, inBatches, readsOf } from "./run";
import type { People } from "./who";
import { dayNow } from "./zones";

// A link ties an open step to a later record's checked words. The batch remembers even an empty
// verdict. Each new prompt sees only still-open steps and a night takes its usual bounded share.
export const LINKS_PROMPT = "memory-links.v5";
/** The most open steps, and later steps, one call is shown. */
const OPEN_MAX = 40;
const LATER_MAX = 40;
/** The most calls a night makes, and the most of them one matter takes: a long backlog neither starves nor is starved. */
const NIGHT_CALLS = 100;
const SUBJECT_CALLS = 10;
/** What a call's reply is allowed, in tokens, for the count shown before a run. */
const REPLY_TOKENS = 400;

/** A step as a call is shown it: `id` is an observation's or an episode's. */
interface Shown {
  at: string;
  day: string;
  due?: string;
  id: string;
  modality?: string | null;
  quote: string;
  said_by?: string;
  text: string;
  type: string;
}
/** What one call judges: some of a matter's open steps against some of its later steps. */
interface Call {
  later: Shown[];
  open: Shown[];
}
/** One matter's due work tonight: its open steps, and its later steps in the chunks to judge, newest first. `subject` is the matter's id. */
export interface SubjectWork {
  chunks: Shown[][];
  name: string;
  open: Shown[];
  subject: string;
}

/**
 * One matter's work: the later steps that some open step has not been judged against yet (a pair is judged once a
 * batch of the current prompt holds the open step in `open` and the later one in `offered`), newest first, in chunks of `LATER_MAX`, with
 * the open steps they are due for. Nothing when nothing is due.
 */
export function subjectWorkOf(
  matter: { id: string; name: string },
  open: Shown[],
  later: Shown[],
  batches: LinkBatch[]
): SubjectWork | null {
  const judged = new Set(
    batches
      .filter((b) => isPromptVersion(b.madeBy.prompt, LINKS_PROMPT))
      .flatMap((b) => b.open.flatMap((o) => b.offered.map((l) => `${o} ${l}`)))
  );
  const isDue = (o: Shown, l: Shown) =>
    isLater(o, l) && !judged.has(`${o.id} ${l.id}`);
  const due = later
    .filter((l) => open.some((o) => isDue(o, l)))
    .toSorted((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const dueOpen = open.filter((o) => due.some((l) => isDue(o, l)));
  return due.length > 0
    ? {
        chunks: chunks(due, LATER_MAX),
        name: matter.name,
        open: dueOpen,
        subject: matter.id,
      }
    : null;
}

/** The calls a night takes: the matters whose newest due record is newest first, each up to `SUBJECT_CALLS`, `NIGHT_CALLS` in all. */
export function nightOf(work: SubjectWork[]) {
  const callsOf = (w: SubjectWork) => Math.ceil(w.open.length / OPEN_MAX);
  let room = NIGHT_CALLS;
  return work
    .toSorted(
      (a, b) =>
        (b.chunks[0]?.[0]?.at ?? "").localeCompare(
          a.chunks[0]?.[0]?.at ?? ""
        ) || a.subject.localeCompare(b.subject)
    )
    .flatMap((w) => {
      const each = callsOf(w);
      // At least one chunk while the night has room for it: someone with very many open things is never left out.
      const n = Math.min(
        w.chunks.length,
        Math.max(
          Math.floor(Math.min(room, SUBJECT_CALLS) / each),
          Number(each <= room)
        )
      );
      room -= n * each;
      return n > 0 ? [{ ...w, chunks: w.chunks.slice(0, n) }] : [];
    });
}

/** Whether `l` can end `o`: said after it; an episode from the same day on (a call that settles it the same day counts, the words decide). */
export const isLater = (o: Shown, l: Shown) =>
  o.id !== l.id && (l.type === "episode" ? l.day >= o.day : l.at > o.at);

const Reply = z.object({
  links: z
    .array(
      z.object({
        ...Link.shape,
        earlier: z.string(),
        later: z.string(),
        quote: z.string(),
      })
    )
    .default([]),
});

/**
 * A reply's links as kept: both ends among those shown, the later one said after the earlier, and the words given
 * found in the later step's own quote (stored as found there). Anything else is dropped, never trusted. Every
 * link that passes is kept; `endingsOf` alone decides which one ends a thing.
 */
export function keptLinks(reply: unknown, call: Call): Link[] {
  const open = new Map(call.open.map((o) => [o.id, o]));
  const later = new Map(call.later.map((o) => [o.id, o]));
  return Reply.parse(reply).links.flatMap((l) => {
    const [a, b] = [open.get(l.earlier), later.get(l.later)];
    const [found] = b ? foundQuotes([l.quote], [{ text: b.quote }]) : [];
    const tasks =
      l.relation === "ended_with_followups" && found && l.followups
        ? foundQuotes(l.followups, [{ text: found.text }]).map((q) => q.text)
        : [];
    return a &&
      b &&
      isLater(a, b) &&
      found &&
      (b.modality !== "plan" || l.relation === "moved")
      ? [
          Link.parse({
            ...(tasks.length &&
            tasks.length === l.followups?.length &&
            new Set(tasks).size === tasks.length
              ? { followups: tasks }
              : {}),
            earlier: a.id,
            later: b.id,
            quote: found.text.slice(0, 300),
            relation: l.relation,
            ...(l.relation === "moved" && l.when ? { when: l.when } : {}),
          }),
        ]
      : [];
  });
}

/**
 * A matter's steps split for a call: the open ones (promises, waits and to-dos of his that are observations no link
 * ended) and later evidence. A dated step may also be rescheduled by a settled plan.
 */
export function splitSteps(
  steps: MatterStepNow[],
  byId: ReadonlyMap<string, { modality?: string | null }>
) {
  const isOpen = (s: MatterStepNow) =>
    byId.has(s.ref) && ACTIONABLE.includes(s.kind) && !isEnded(s);
  const open = steps.filter(isOpen);
  const dated = open.some((s) => s.when || s.movedAt);
  return {
    later: steps.filter((s) => {
      const o = byId.get(s.ref);
      return (
        s.kind === "episode" ||
        (o && isLaterCandidate(o.modality, isOpen(s), dated))
      );
    }),
    open,
  };
}

/**
 * Whether another matter's record is out of reach of `m`'s later records: always (an ending never ties two matters:
 * September's rent is not ended by November's), unless `m` is full, or its latest direction cites the record as showing
 * it over (`endingRecords`: a matter that looks over, its links step then judges the records that show it). A full matter takes no more steps (`isFullMatter`),
 * so its story goes on in other matters by design, and only their records can end its open steps. Its own steps are
 * always out of reach here: they come in through `splitSteps`. Pure.
 */
export const isOutOfReach = (
  m: Pick<MatterView, "areas" | "endingRecords" | "steps">,
  held: ReadonlySet<string>,
  id: string
) =>
  held.has(id) &&
  !m.endingRecords?.includes(id) &&
  (!isFullMatter(m) || m.steps.some((s) => s.ref === id));

/**
 * The open matters, each with its open steps (promises, waits and to-dos of his with no ending: a step a link already
 * ended is not judged again) and its later records (`splitSteps`, then `laterRecordsOf`), as a call is shown them. A
 * dated matter of one also sees episodes on its scheduled day. The records are read once, the book built from them.
 */
async function readOpenMatters(people: People) {
  const { book, records } = await readMatterBookAndRecords(people, dayNow());
  const byId = new Map(records.observations.map((o) => [o.id, o]));
  const held = new Set(
    book.flatMap((m) => (m.lone ? [] : m.steps.map((s) => s.ref)))
  );
  const episodesByDay = Map.groupBy(records.episodes, (e) => e.day);
  const said = (speaker: string) =>
    speaker === OWNER ? "me" : people.nameOf(speaker);
  const shown = (s: MatterStepNow): Shown => {
    const o = byId.get(s.ref);
    return {
      at: s.at,
      day: s.day,
      due: s.when,
      id: s.ref,
      modality: o?.modality,
      quote: s.quote,
      said_by: o && said(o.speaker),
      text: s.text,
      type: s.kind,
    };
  };
  return book.flatMap((m) => {
    // A matter Life reads over (`endingRecords`) is closed as probably done, and still judged: a link ends its steps for good.
    if (
      !(m.open || m.endingRecords) ||
      (m.lone && !m.openSteps.some((s) => s.when || s.movedAt))
    ) {
      return [];
    }
    const { later, open } = splitSteps(m.steps, byId);
    if (!open.length) {
      return [];
    }
    const matterPeople = new Set(matterPeopleOf(m));
    const others = laterRecordsOf(
      open,
      matterPeople,
      records.observations,
      (id) => isOutOfReach(m, held, id),
      records.refOf,
      open.some((s) => s.when || s.movedAt)
    ).map(
      (o): Shown => ({
        at: o.at,
        day: o.date,
        id: o.id,
        modality: o.modality,
        quote: o.quote,
        said_by: said(o.speaker),
        text: o.text,
        type: o.type,
      })
    );
    // A dated matter of one has no placed episode, and may have no named person.
    const episodes = m.lone
      ? (episodesByDay.get(open[0]?.when ?? "") ?? [])
      : [];
    return [
      {
        id: m.id,
        later: [
          ...later.map(shown),
          ...others,
          ...episodes.map((e) => ({
            at: episodeAt(e),
            day: e.day,
            id: e.id,
            quote: e.what,
            text: e.title,
            type: "episode",
          })),
        ],
        name: m.name,
        open: open.map(shown),
      },
    ];
  });
}

/**
 * What the links step has to judge: for each open matter, its open steps and its later records (`readOpenMatters`)
 * not judged yet by the current prompt (a prompt bump asks every still-open step again; an ended one is never open).
 * `counts` is the whole of what is due, before the night's cap.
 */
export async function readLinkWork(people: People) {
  const batches = readBatches();
  const work = (await readOpenMatters(people)).flatMap(
    (m) => subjectWorkOf(m, m.open, m.later, batches) ?? []
  );
  const calls = work.flatMap((w) =>
    w.chunks.flatMap((later) =>
      chunks(w.open, OPEN_MAX).map((open) => ({ later, open }))
    )
  );
  const chars = (list: Shown[]) =>
    list.reduce((n, o) => n + o.text.length + o.quote.length + 60, 0);
  return {
    counts: {
      calls: calls.length,
      matters: work.length,
      open: new Set(work.flatMap((w) => w.open.map((o) => o.id))).size,
      // A ceiling: what is shown at 3 characters a token, plus a full reply for each call.
      tokens: Math.round(
        calls.reduce((n, c) => n + chars(c.open) + chars(c.later), 0) / 3 +
          calls.length * REPLY_TOKENS
      ),
    },
    work: nightOf(work),
  };
}
export type LinkWork = NonNullable<Awaited<ReturnType<typeof readLinkWork>>>;

/** The same evidence envelope for a nightly call and its prompt regression cases. */
export function linkInputOf(call: Call, matter: string, today: string) {
  const shown = ({ at: _at, ...s }: Shown) => s;
  return {
    later: call.later.map(shown),
    matter,
    open: call.open.map(shown),
    today,
  };
}

/**
 * Judges the night's work (`readLinkWork`), a few matters at a time: each chunk of later steps against the matter's
 * open steps, one appended line per chunk once all its calls returned (a failed call leaves the chunk due). A failure
 * costs that matter's chunk only, never the night.
 */
export async function links(pending: LinkWork) {
  const step = await begin("links", "main", { prompt: LINKS_PROMPT });
  let found = 0;
  await inBatches(pending.work, step, async (w, dir) => {
    for (const [i, later] of w.chunks.entries()) {
      // biome-ignore lint/performance/noAwaitInLoops: one matter's chunks in order, each appended when whole
      await step.attempt(
        async () => {
          const kept: Link[] = [];
          for (const [j, open] of chunks(w.open, OPEN_MAX).entries()) {
            // biome-ignore lint/performance/noAwaitInLoops: a chunk's calls in order, a failed one leaves it due
            const reply = await step.ask({
              dir: join(dir, `${i + 1}-${j + 1}`),
              input: linkInputOf({ later, open }, w.name, dayNow(step.now)),
              prompt: LINKS_PROMPT,
              reads: readsOf(
                [...later, ...open].map((s) => ({
                  source: "memory",
                  unit: s.id,
                }))
              ),
            });
            kept.push(...keptLinks(reply, { later, open }));
          }
          appendJsonl(LINKS, LinkBatch, [
            {
              at: step.now.toISOString(),
              links: kept,
              madeBy: step.madeBy(LINKS_PROMPT),
              offered: later.map((o) => o.id),
              open: w.open.map((o) => o.id),
              schemaVersion: 1,
              subject: w.subject,
            },
          ]);
          found += kept.length;
        },
        { page: w.subject }
      );
    }
  });
  return step.end({ links: found, matters: pending.work.length });
}

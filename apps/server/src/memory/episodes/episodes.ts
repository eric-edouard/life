import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { daysBefore } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { packed, topKeys } from "../../core/lists";
import { redact } from "../../core/redact";
import { callCharsOf } from "../../models/llm";
import { isPromptVersion } from "../../models/prompt-parts";
import type { Correction } from "../../records/correction";
import { Episode } from "../../records/episode";
import type { InferredPerson } from "../../records/inferred-person";
import type { MemoryLabel } from "../../records/memory-label";
import type { Unit } from "../../records/unit";
import { KEEP_AT } from "../../records/unit";
import type { Verdict } from "../../records/verdict";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import {
  deletionsNow,
  isRereadSince,
  readCorrections,
  readLabels,
  refuseIfDeletedSince,
  rereadAt,
} from "../corrections/corrections";
import { isHiddenUntilRedone, shownKeyOf } from "../corrections/deletions";
import { episodesNow, hiding, wrongIdsOf } from "../corrections/status-folds";
import type { Truth } from "../identity/read-truth";
import { readEpisodeLinesForWindow } from "../index/memory-reads";
import {
  contextPeopleBy,
  levelsWith,
  personallyClose,
} from "../people/closeness";
import { readStays, where } from "../people/places";
import { readPeople } from "../people/read-people";
import { episodeNow, namedIn, nearNames } from "../people/who";
import {
  emailNameOf,
  emailsOf,
  emailsShown,
  involvedOf,
  refContext,
} from "../runs/model-context";
import { begin, readsOf } from "../runs/run";
import { runAt } from "../runs/run-ids";
import { EPISODES } from "../store/memory-paths";
import { localTime } from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import type { Evidence } from "../units/gather";
import { readUnitDays, readUnitsFor } from "../units/read-units";
import { appendVerdicts } from "../units/record-verdicts";
import { areaLookup } from "../units/tags";
import { unitNow } from "../units/unit-now";
import type { Verdicts } from "../units/unit-verdicts";
import {
  readVerdicts,
  readVerdictsRaw,
  verdictOf,
} from "../units/unit-verdicts";
import { voiceText } from "../units/unit-words";
import { publishUnits } from "../units/unit-writer";
import type { Built } from "../units/units";
import {
  answeredBy,
  checkPeople,
  earlierGuessOf,
  oldGuessesIn,
  unknownIn,
} from "./episode-people";
import { parseDay } from "./episode-reply";
import { recordInferred } from "./record-inferred";

// `bun life memory episodes`: what happened in the owner's life, day by day. For each day of the window with a unit not yet
// judged on its current content, the deep-tier model reads the day (`EPISODES_PROMPT`): those units in full, the ones
// judged already as stubs, where his phone stayed, the day's episodes as they stand and those of the day before that may
// continue into it. It returns a verdict per new unit (memory/verdicts.jsonl: what it is, its area, topics,
// importance), the episodes new or changed and those gone (memory/episodes/<day>.jsonl) and who the day's unknown handles
// and names are (memory/people-inferred.jsonl).
// Extraction then reads an episode's units together (extract.ts). Units are written here too (units.ts builds them).

export const EPISODES_PROMPT = "memory-episodes.v13";
const TOPICS_SHOWN = 40;
/** An episode of an earlier day is shown to the next days until the day after it ends. */
const CARRY_DAYS = 1;

/** The most frequent topics of these verdicts: the vocabulary the next calls are asked to reuse. */
export function topTopics(verdicts: Iterable<Verdict>, n = TOPICS_SHOWN) {
  const counts = new Map<string, number>();
  for (const v of verdicts) {
    for (const t of v.topics) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return topKeys(counts, n);
}

/** The areas of the projects a chat belongs to (`Project.chats`), by the chat's key and by its WhatsApp id. */
export function chatAreas(truth: Truth) {
  const out = new Map<string, string[]>();
  for (const c of truth.chats) {
    const areas = truth.projects
      .filter((p) => p.chats.includes(c.id))
      .map((p) => p.area);
    for (const key of [c.id, c.whatsapp]) {
      if (typeof key === "string" && key !== "" && areas.length > 0) {
        out.set(key, [...new Set(areas)]);
      }
    }
  }
  return out;
}

/** Whether an episode line is state for this prompt: made by it, or hidden by him (his correction holds whatever made it). */
const isState = (m: Episode, corrections: Correction[]) =>
  isPromptVersion(m.madeBy.prompt, EPISODES_PROMPT) ||
  hiding(corrections, m.id).length > 0;

/**
 * What a reading of `day` is shown as `earlier`: its own episodes as they stand, those of the days before that may
 * continue into it, ending no earlier than the day before, and its own episodes the owner hid, each with his correction
 * (`hidden`: what he said, in his words), so it is not made again. The day's own episodes by an older prompt are not
 * state: under a new prompt the day is read as if for the first time; a day before keeps whatever prompt read it, so a
 * trip crossing a reread's first day continues under its id (#1852).
 */
export function earlierFor(
  day: string,
  lines: Episode[],
  corrections: Correction[]
): (Episode & { hidden?: { kind: string; note?: string } })[] {
  const since = daysBefore(day, CARRY_DAYS);
  const shown = episodesNow(
    lines.filter(
      (m) => m.day < day || (m.day === day && isState(m, corrections))
    ),
    corrections,
    { includeStale: true }
  ).filter((m) => m.day === day || daysOf(m)[1] >= since);
  return [...shown, ...hiddenOn(day, lines, corrections)];
}

/** What his corrections `c` make of `day`'s reading: `earlier`'s ids, those he hid, those of `before` he deleted. */
function correctedOf(
  day: string,
  before: Episode[],
  lines: Episode[],
  c: Correction[]
) {
  const standing = new Set(
    episodesNow(before, c, { includeStale: true }).map((m) => m.id)
  );
  const earlier = earlierFor(day, lines, c);
  return {
    corrections: c,
    deleted: new Set(
      before.flatMap((m) =>
        standing.has(m.id) || hiding(c, m.id).length > 0 ? [] : [m.id]
      )
    ),
    earlier: new Set(earlier.map((m) => m.id)),
    hidden: new Set(earlier.flatMap((m) => (m.hidden ? [m.id] : []))),
  };
}

/** `day`'s episodes the owner hid (`hiding`), each with his latest correction of it. */
const hiddenOn = (day: string, lines: Episode[], corrections: Correction[]) =>
  lines.flatMap((m) => {
    const c = m.day === day ? hiding(corrections, m.id).at(-1) : undefined;
    return c ? [{ ...m, hidden: { kind: c.kind, note: c.note } }] : [];
  });

/**
 * What a reading of `day` leaves in its file: the day's lines that are state, but those `gone`, then the reading's
 * episodes, one line per episode (`episodesNow`'s merge: the last line wins, units and copies joined), each kept to the
 * day's units still there (`units`, ids) and dropped with none; a `within` naming no episode here or in `earlier` is null.
 */
export function dayFileOf(
  day: string,
  reading: { gone: string[]; episodes: Episode[] },
  ctx: {
    corrections: Correction[];
    earlier: Set<string>;
    lines: Episode[];
    units: Set<string>;
  }
) {
  const kept = ctx.lines.filter(
    (m) =>
      m.day === day &&
      isState(m, ctx.corrections) &&
      !reading.gone.includes(m.id)
  );
  const merged = episodesNow([...kept, ...reading.episodes], []).flatMap(
    (m) => {
      const units = m.units.filter((u) => ctx.units.has(u));
      return units.length > 0
        ? [{ ...m, copies: m.copies.filter((u) => units.includes(u)), units }]
        : [];
    }
  );
  const ids = new Set(merged.map((m) => m.id)).union(ctx.earlier);
  return merged.map((m) =>
    typeof m.within === "string" && m.within !== "" && !ids.has(m.within)
      ? { ...m, within: null }
      : m
  );
}

const ratio = (a: number, b: number) => (b === 0 ? null : a / b);

/**
 * How the verdicts compare with the owner's labels (memory/labels.jsonl): a unit is "kept" at importance KEEP_AT or more,
 * a code-rule drop is a skip, and a label whose unit is gone is only counted in `missing`.
 */
export function agreement(
  labels: MemoryLabel[],
  units: Map<string, Unit>,
  verdicts: Verdicts
) {
  const pairs = labels.flatMap((l) => {
    const u = units.get(l.unitId);
    const v = u && verdictOf(verdicts, u);
    return u && (v || (typeof u.drop === "string" && u.drop !== ""))
      ? [{ important: l.important, kept: !!v && v.importance >= KEEP_AT }]
      : [];
  });
  const count = (kept: boolean, important: boolean) =>
    pairs.filter((p) => p.kept === kept && p.important === important).length;
  const [tp, fp, fn, tn] = [
    count(true, true),
    count(true, false),
    count(false, true),
    count(false, false),
  ];
  return {
    agreement: ratio(tp + tn, pairs.length),
    labeled: pairs.length,
    missing: labels.length - pairs.length,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
  };
}

/** Whether a unit has a verdict on its current content by this prompt, not older than his `reread` of it: the cache. */
const judged = (u: Unit, verdicts: Verdicts, rereads: Map<string, string>) => {
  const v = verdictOf(verdicts, u);
  return (
    v !== undefined &&
    isPromptVersion(v.madeBy.prompt, EPISODES_PROMPT) &&
    !isRereadSince(rereads, u.id, runAt(v.madeBy.run))
  );
};

/** Whether a day must be read: one of its units has no verdict on its current content by this prompt, or was reread since. */
export const unread = (
  units: Built[],
  verdicts: Verdicts,
  rereads = new Map<string, string>()
) => units.some((b) => !judged(b.unit, verdicts, rereads));

/** The verdicts of a reading of the day worth keeping: for the units not judged yet on their content, or reread since (the cache). */
export const fresh = (
  said: Verdict[],
  units: Built[],
  verdicts: Verdicts,
  rereads = new Map<string, string>()
) => {
  const byId = new Map(units.map((b) => [b.unit.id, b.unit]));
  return said.filter((v) => {
    const u = byId.get(v.unit);
    return u !== undefined && !judged(u, verdicts, rereads);
  });
};

export async function writeDay(day: string, list: Episode[]) {
  await mkdir(EPISODES, { recursive: true });
  writeWhole(
    join(EPISODES, `${day}.jsonl`),
    list.map((m) => `${JSON.stringify(Episode.parse(m))}\n`).join("")
  );
}

/** The new units one reading of a day sends: in time order, as many as fit one call (`chars`), at least one. */
export function dayPartOf(units: Built[], chars: number) {
  const sorted = units.toSorted((a, b) =>
    a.unit.start.localeCompare(b.unit.start)
  );
  return packed(sorted, chars, (b) => b.text.length)[0] ?? [];
}

/**
 * Days holding stored units of a source not read tonight, turned on but unreadable (`skipped`) or failing (`failed`):
 * they wait for it, since read without them their episodes would lose theirs.
 */
export function heldDaysOf(
  stored: Unit[],
  { failed, skipped }: Pick<Evidence, "failed" | "skipped">
) {
  const waiting = new Set([...skipped, ...failed]);
  return new Set(
    stored.filter((u) => waiting.has(u.source)).map((u) => u.date)
  );
}

/** Reads the days of `evidence`'s units (its window, `gather`), oldest first, each one not read yet. */
export async function episodes(evidence: Evidence, limit = Infinity) {
  const step = await begin(
    "episodes",
    "deep",
    {
      prompt: EPISODES_PROMPT,
      ...evidence.window,
    },
    evidence.engine
  );
  const { built: all, failed, read: sources, skipped, truth } = evidence;
  // A source that could not be read counts as a failure: the night must not commit a partial day.
  step.stats.failed += failed.length;
  const days = [...new Set(all.map((b) => b.unit.date))].sort();
  let verdicts = readVerdicts();
  // Unfiltered cache so a unit whose current hash is in `oldHashes` is never sent back to the model on every run.
  let cachedVerdicts = readVerdictsRaw();
  const {
    outsideDirectory,
    canon,
    corrections,
    inferred,
    isOrganization,
    refOf,
    resolve,
  } = await readPeople();
  // Area hints: the chats' projects.
  const hints = chatAreas(truth);
  const levels = levelsWith({ canon, corrections, isOrganization });
  const refs = refContext(
    { canon, outsideDirectory, truth },
    personallyClose(levels),
    contextPeopleBy(levels)
  );
  const emails = emailsOf({ canon, outsideDirectory, truth });
  const emailNamed = emailNameOf(emails);
  const inDirectory = refs.directory.people.map((p) => ({ ...p, id: p.ref }));
  const taken = new Set(inferred.map((p) => p.id));
  const answered = answeredBy(resolve, inferred);
  const projects = new Set(truth.projects.map((p) => p.id));
  const named: InferredPerson[] = [];
  const areas = areaLookup(truth.areas);
  const madeBy = step.madeBy(EPISODES_PROMPT);
  const firstDay = days[0];
  const lastDay = days.at(-1);
  let lines =
    firstDay !== undefined && lastDay !== undefined
      ? readEpisodeLinesForWindow({
          extraIds: wrongIdsOf(corrections),
          from: daysBefore(firstDay, CARRY_DAYS),
          to: lastDay,
        })
      : [];
  const rereads = rereadAt(corrections, lines);
  let read = 0;
  let found = 0;
  let invalid = 0;
  // Units the model gave no verdict for: their day is read again next time.
  let missing = 0;
  const held = heldDaysOf(
    readUnitDays(skipped.length + failed.length > 0 ? days : []),
    evidence
  );
  // Oldest day first: a day sees what the days before it planned.
  for (const day of days) {
    const units = all.filter(
      (b) =>
        b.unit.date === day &&
        (typeof b.unit.drop !== "string" || b.unit.drop === "")
    );
    if (held.has(day)) {
      continue;
    }
    // A day is read whole, in one call when it fits (every day, on his engine); one too long for a call is read in
    // parts, in time order: each part its next new units, those judged as stubs, the rest left for the next part.
    // The new conversations' words, fetched once for the day: each part takes the ones still new.
    const heardState: { value: Built[] | undefined } = { value: undefined };
    let before = lines.filter((m) => m.day === day);
    while (
      step.stats.calls + step.stats.failed < limit &&
      unread(units, cachedVerdicts, rereads)
    ) {
      // Who they are today, as the units and the directory show them; his corrections as they stand now, so a hide or
      // deletion recorded while an earlier day or part was read is not shown standing (cached: `readCorrections`).
      const verdictsNow = verdicts;
      const cachedVerdictsNow = cachedVerdicts;
      const linesNow = lines;
      const earlier = earlierFor(day, linesNow, readCorrections()).map((m) =>
        episodeNow(m, refOf)
      );
      // New: not judged on its current content by this prompt (or reread since); the rest go as stubs.
      const isNew = (b: Built) => !judged(b.unit, cachedVerdictsNow, rereads);
      const beforeNow = before;
      const got = await step.attempt(async () => {
        refuseIfDeletedSince(evidence.at);
        // The new conversations with their words: fetched only now, for the day being read; as many as fit, at least one.
        heardState.value ??= await voiceText(
          units.filter(isNew),
          resolve,
          truth
        );
        const spoken = dayPartOf(
          heardState.value.filter(isNew),
          callCharsOf(step.llm)
        );
        const texts = new Map(spoken.map((b) => [b.unit.id, b.text]));
        const shown = units.filter((b) => !isNew(b) || texts.has(b.unit.id));
        // Where he was: the voice server's stays, none on an install without it; the voice server set up but unreadable fails the attempt.
        const stays =
          (voiceServerMissing() ?? "") !== ""
            ? []
            : ((await readStays({ at: day })) ?? []);
        // Known: answered (`answeredBy`), or answered earlier in this run (one person, one id).
        const unknown = unknownIn(
          spoken,
          (s, from) =>
            answered(s, from) ||
            named.some((p) => p.namesAndHandles.includes(s))
        );
        // Older guesses on this day's units, judged again by this prompt.
        for (const [key, seen] of oldGuessesIn(
          spoken,
          [...inferred, ...named],
          resolve
        )) {
          if (!unknown.has(key)) {
            unknown.set(key, seen);
          }
        }
        // Who an unknown speaker could be, in the directory: shown with the rest of what the day involves beyond its context.
        const near = new Map(
          [...unknown.keys()].map((k) => [
            k,
            nearNames(k, inDirectory).map((p) => p.ref),
          ])
        );
        const involved = involvedOf(
          refs,
          new Set([
            ...units.flatMap(({ unit }) => unitNow(unit, refOf).people),
            ...namedIn(
              [...texts.values(), ...units.map((b) => b.unit.title)],
              (s) => resolve(s) ?? emailNamed(s),
              refs.directory.projects
            ),
            ...earlier.flatMap((m) => m.people.map((p) => p.ref)),
            ...[...near.values()].flat(),
            ...[...unknown.keys()].flatMap(
              (k) => earlierGuessOf(resolve(k)) ?? []
            ),
          ])
        );
        const json = await step.ask({
          context: {
            ...refs.context,
            people: emailsShown(refs.context.people, emails),
            topics: topTopics(verdictsNow.values()),
          },
          dir: join(step.dir, day),
          input: {
            day,
            earlier: earlier.map(
              ({
                end,
                hidden,
                id,
                madeBy: { run },
                people,
                place,
                start,
                title,
                what,
                within,
              }) => ({
                end,
                hidden,
                id,
                people,
                start,
                // Told from words he deleted since: only its frame goes back to the model.
                ...(isHiddenUntilRedone(
                  shownKeyOf.episode(id),
                  runAt(run),
                  deletionsNow()
                )
                  ? { place: null }
                  : { place, title, what }),
                within,
              })
            ),
            involved: {
              ...involved,
              people: emailsShown(involved.people, emails),
            },
            stays: stays
              .toSorted((a, b) => a.arrivedAt.localeCompare(b.arrivedAt))
              .map((s) => ({
                from: localTime(s.arrivedAt),
                place: where(s),
                to:
                  typeof s.leftAt === "string" && s.leftAt !== ""
                    ? localTime(s.leftAt)
                    : s.leftAt,
              })),
            units: shown.map(({ unit }) => {
              const text = texts.get(unit.id);
              return {
                areaHint: hints.get(unit.key),
                end: localTime(unit.end),
                id: unit.id,
                people: unitNow(unit, refOf).people,
                source: unit.source,
                start: localTime(unit.start),
                title: redact(unit.title),
                ...(text === undefined
                  ? { read: verdictOf(verdictsNow, unit)?.reason }
                  : { text }),
              };
            }),
            unknown: [...unknown].map(([key, seen]) => ({
              // Life's earlier guess for it: the same person, not an answer.
              earlier: earlierGuessOf(resolve(key)),
              key,
              near: near.get(key) ?? [],
              units: seen.map((b) => b.unit.id),
            })),
          },
          prompt: EPISODES_PROMPT,
          reads: readsOf(
            shown.map(({ unit }) => ({ source: unit.source, unit: unit.id }))
          ),
        });
        refuseIfDeletedSince(evidence.at);
        // His corrections as they stand once the reply is back: lock-free appends may land during the call (#2581).
        const fixed = correctedOf(day, beforeNow, linesNow, readCorrections());
        const reading = parseDay(json, {
          ...fixed,
          areas,
          before: beforeNow,
          day,
          madeBy,
          people: new Set(refs.directory.people.map((p) => p.ref)),
          resolve,
          units: new Map(shown.map((b) => [b.unit.id, b.unit])),
        });
        // A reply that judged none of the new units is a failed reading, never a day replaced by nothing (#1852); the
        // day waits for the next run.
        if (
          fresh(reading.verdicts, units, cachedVerdictsNow, rereads).length ===
          0
        ) {
          throw new Error(
            `episodes ${day}: the reply judged none of its ${texts.size} new units`
          );
        }
        const who = checkPeople(reading.who, {
          areas,
          at: step.now.toISOString(),
          madeBy,
          people: new Set(refs.directory.people.map((p) => p.ref)),
          projects,
          resolve,
          taken,
          units: spoken,
          unknown,
        });
        return { ...reading, fixed, sent: texts.size, who };
      });
      if (!got) {
        break;
      }
      // The episodes first: the verdicts mark the day as read. A unit judged on this content by this prompt keeps its
      // verdict (the cache), whatever the new reading of its day says.
      const kept = dayFileOf(day, got, {
        ...got.fixed,
        lines,
        units: new Set(units.map((b) => b.unit.id)),
      });
      await writeDay(day, kept);
      // Who the day's unknown people are (the resolver's from the next run on), before the verdicts mark the day read.
      recordInferred(got.who);
      const judgedNow = fresh(got.verdicts, units, cachedVerdicts, rereads);
      appendVerdicts(judgedNow);
      named.push(...got.who);
      verdicts = readVerdicts();
      cachedVerdicts = readVerdictsRaw();
      missing += got.sent - judgedNow.length;
      lines = [...lines.filter((m) => m.day !== day), ...kept].toSorted(
        (a, b) => a.day.localeCompare(b.day)
      );
      read += 1;
      found += got.episodes.length;
      invalid += got.invalid;
      // An id a part took over is not taken again by the next.
      before = before.filter((p) => !got.episodes.some((e) => e.id === p.id));
    }
  }
  const labels = readLabels();
  return step.end({
    agreement: agreement(
      labels,
      new Map(readUnitsFor(labels.map((l) => l.unitId)).map((u) => [u.id, u])),
      readVerdicts()
    ),
    days: days.length,
    episodes: found,
    invalid,
    missing,
    /** Who Life now thinks they are: a name and a relation, never the handles. */
    people: named.map((p) => ({ name: p.name, relation: p.relation })),
    read,
    sources,
    units: all.length,
  });
}

/**
 * One gathered window's units published, then its episodes: what a hand run and the backfill do, one way (the night
 * records the two steps apart). A source that failed publishes nothing: a partial day is never published.
 */
export async function episodesStep(evidence: Evidence) {
  if (evidence.failed.length === 0) {
    await publishUnits(evidence);
  }
  return await episodes(evidence);
}

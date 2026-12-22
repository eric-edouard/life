import { readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  firstMessagesSince,
  isThreadQuietSince,
  recentOwnerAsksBefore,
} from "../../agent-service-reads/thread-reads";
import { clock, DAY, daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { FIRST_MESSAGE_STATE } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import {
  deletionsNow,
  hasDeletedSince,
  refuseIfDeletedSince,
} from "../../memory/corrections/corrections";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { hiddenIdsIn } from "../../memory/index/hidden-source-reads";
import { isOpenableRef } from "../../memory/lookups/find-refs";
import {
  lifeVoice,
  standingInstructionsFor,
} from "../../memory/matters/instructions";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { visibleMatterBookOf } from "../../memory/matters/matter-hidden-sources";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import {
  nextStepNow,
  readMatterBookAndRecords,
} from "../../memory/matters/matters";
import { openAgentQuestions } from "../../memory/needs-owner/matter-list";
import { readOwnerSituationNow } from "../../memory/pages/situation-reads";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { lifeRefsOf } from "../../memory/refs/refs";
import { meContext } from "../../memory/runs/model-context";
import { begin, inputsOf, readsOf } from "../../memory/runs/run";
import { readIndex } from "../../memory/store/read-index";
import { dayNow, dayStart, localTime } from "../../memory/time/zone-store";
import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { isGoneOf } from "./life-thread";

// Life's first message (docs/glossary.md): the one short message Life may say first when he opens the app, or nothing.
// Prepared here after the pages refresh, by one tool-free call that chooses what, how and whether; it waits in
// `FIRST_MESSAGE_STATE` and becomes a thread entry only when his phone reports the app opened
// (`agent-service/main-session/first-message-on-open.ts`), if every record it names still reads the same.

export const FIRST_MESSAGE_PROMPT = "life-first-message.v1";

/** The most records one message may name (the owner, 22 Dec 2026: "the one to three things that matter now"). */
const MOST_REFS = 3;
/** How far back the call sees its own first messages and what he did with them. */
const PAST_DAYS = 30;

/** What waits for his next opening: `message` null when Life chose to say nothing. */
const Prepared = z
  .object({
    built: z.iso.datetime(),
    day: z.string(),
    /** The digest of what the call was shown (`inputsOf`), the clock left out. */
    inputs: z.string(),
    message: z.string().nullable(),
    /** Each record `message` names, with the digest of what the call was shown of it. */
    refs: z.record(z.string(), z.string()),
    /** The instant from which it no longer holds; null: the end of `day`. */
    until: z.iso.datetime().nullable(),
  })
  .strict();
export type Prepared = z.infer<typeof Prepared>;

const Reply = z
  .object({
    message: z.string().trim().min(1).nullable(),
    until: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/u)
      .nullable(),
  })
  .strict();

/** What Life prepared to say first, none when nothing is (or it can't be read: the next pass writes it again). */
export function readPreparedFirstMessage(): Prepared | undefined {
  try {
    return Prepared.parse(
      JSON.parse(readFileSync(FIRST_MESSAGE_STATE, "utf-8"))
    );
  } catch {
    return undefined;
  }
}

const dropPrepared = () => rmSync(FIRST_MESSAGE_STATE, { force: true });

/** Whether `p` still holds at `now`: prepared today, before its `until`, and nothing deleted since. */
export const isPreparedCurrent = (p: Prepared, now: Date) =>
  p.day === dayNow(now) &&
  (p.until === null || now.getTime() < Date.parse(p.until)) &&
  !hasDeletedSince(new Date(p.built));

/**
 * Until when `m` is asleep: it waits on an event, and neither its deadline nor an open step comes due before the wait
 * ends. The one seam with the shared asleep check (the quiet attention plan's PR 2), which replaces this function.
 */
const asleepUntilOf = (m: MatterNow | undefined, now: Date) => {
  if (m?.nextStep?.kind !== "wait_event") {
    return undefined;
  }
  const [until] = activeWaitsOfMatter(m)
    .flatMap(([, w]) => w.until ?? [])
    .filter((at) => Date.parse(at) > now.getTime())
    .toSorted((a, b) => Date.parse(a) - Date.parse(b));
  const dues = [
    m.deadline,
    ...m.steps.map((s) => (s.ending ? undefined : s.due)),
  ];
  return until !== undefined &&
    dues.every((d) => !d || Date.parse(d) >= Date.parse(until))
    ? until
    : undefined;
};

/** A step as the call is shown it. */
const stepOf = (s: MatterStepNow, nameOf: People["nameOf"]) => ({
  day: s.day,
  due: s.when,
  kind: s.kind,
  text: s.text,
  with: s.with === undefined ? undefined : nameOf(s.with),
});

/**
 * Every record Life may bring up now, each as the call is shown it: his open matters (never one he snoozed to a later
 * day or dismissed), what he owes that no matter holds, and what Life noted since yesterday that is on
 * neither. What he hides from memory is left out. Read again when he opens the app: a record that reads differently, or
 * is no longer here, is not brought up.
 */
export async function readFirstMessageRecords(people: People, now: Date) {
  const today = dayNow(now);
  const { book, ownerSteps, records } = await readMatterBookAndRecords(
    people,
    today
  );
  const asks = openAgentQuestions(now);
  const stored = new Map(readOpenMatters().map((m) => [m.id, m]));
  const matters = visibleMatterBookOf(book.filter(isOpenMatter)).flatMap(
    (v) => {
      const m = stored.get(v.id);
      if (
        m === undefined ||
        m.dismissedAt !== undefined ||
        (m.snoozedUntil && Date.parse(m.snoozedUntil) > now.getTime())
      ) {
        return [];
      }
      const next = nextStepNow(v, asks);
      const last = v.steps.at(-1);
      return [
        {
          asleepUntil: asleepUntilOf(m, now),
          deadline: m.deadline ?? undefined,
          goal: v.goal?.text,
          important: v.important || undefined,
          last: last && stepOf(last, people.nameOf),
          name: v.name,
          next: next && { kind: next.kind, text: next.text },
          open: v.openSteps.map((s) => stepOf(s, people.nameOf)),
          putOff: m.deferredAt,
          ref: v.id,
          uncertain: m.evidence === "uncertain" || undefined,
          waitsFor: activeWaitsOfMatter(m).map(([, w]) => w.expects),
        },
      ];
    }
  );
  const owed = visibleMatterBookOf(ownerSteps).flatMap((v) => {
    // shortcut: a to-do he typed that no matter holds has no page a link opens, add it here once one does.
    const s = v.openSteps.find((o) => isOpenableRef(o.ref));
    return s ? [{ ...stepOf(s, people.nameOf), ref: s.ref }] : [];
  });
  const hidden = hiddenSourcesNow();
  const hiddenIds = readIndex((db) => hiddenIdsIn(db, hidden))?.observations;
  const held = new Set([
    ...book.flatMap((v) => v.steps.map((s) => s.ref)),
    ...ownerSteps.flatMap((v) => v.steps.map((s) => s.ref)),
  ]);
  const since = daysBefore(today, 1);
  const noted = records.observations
    .filter(
      (o) =>
        o.date >= since &&
        !held.has(o.id) &&
        !records.retired.has(o.id) &&
        !hidden.includes(o.source.channel) &&
        !hiddenIds?.has(o.id)
    )
    .map((o) => ({ day: o.date, kind: o.type, ref: o.id, text: o.text }));
  const all = [...matters, ...owed, ...noted];
  return {
    matters,
    noted,
    owed,
    /** Each record by its ref, as the digest of what the call is shown of it. */
    shown: new Map(
      all.map((r) => [r.ref, digest("sha256", JSON.stringify(r), 16)])
    ),
  };
}

/** What passed between him and Life lately, oldest first: Life's first messages with what he did with them, and his last asks. */
const readThread = (now: Date) => {
  const read = readAgentServiceStore((db) => {
    const gone = deletionsNow().refs;
    const since = new Date(now.getTime() - PAST_DAYS * DAY).toISOString();
    return {
      asks: recentOwnerAsksBefore(db, Number.MAX_SAFE_INTEGER)
        .map((e) => e.words)
        .toReversed(),
      isQuiet: isThreadQuietSince(db, dayStart(dayNow(now)).toISOString()),
      said: firstMessagesSince(db, since, DAY)
        .filter((e) => !isGoneOf(gone, e))
        .map((e) => ({
          at: localTime(e.at),
          nextAsk: e.next ?? undefined,
          reactions: (JSON.parse(e.reactions) as { by: string; with: string }[])
            .filter((r) => r.by === "owner")
            .map((r) => r.with),
          said: e.said,
        })),
    };
  }, undefined);
  return read.state === "ok" ? read.value : undefined;
};

/** The reply checked: silence, or a message whose links are all to records it was shown. Throws why it can't be used. */
export function firstMessageOf(
  reply: unknown,
  shown: ReadonlyMap<string, string>
) {
  const { message, until } = Reply.parse(reply);
  if (message === null) {
    return { message, refs: {}, until };
  }
  const refs = lifeRefsOf(message);
  if (refs.length === 0 || refs.length > MOST_REFS) {
    throw new Error(`a first message names 1 to ${MOST_REFS} records`);
  }
  const unknown = refs.filter((r) => !shown.has(r));
  if (unknown.length > 0) {
    throw new Error(`a first message names records it was not shown`);
  }
  if (message.includes("```")) {
    throw new Error("a first message has no blocks");
  }
  return {
    message,
    refs: Object.fromEntries(refs.map((r) => [r, shown.get(r) ?? ""])),
    until,
  };
}

/**
 * Prepares what Life would say first at his next opening. Skips, with no call, while the thread is not his to be spoken
 * to first (he asked something today, or Life already spoke) and when what it would show is what it was last shown.
 * `isDryRun`: asks whatever the day held, writes nothing but the run's log lines, and returns what Life would say.
 */
export async function prepareFirstMessage(now = clock(), isDryRun = false) {
  const thread = readThread(now);
  if (!isDryRun && !thread?.isQuiet) {
    dropPrepared();
    return { failed: 0 };
  }
  const people = await readPeople();
  const { shown, ...records } = await readFirstMessageRecords(people, now);
  const input = {
    asks: thread?.asks ?? [],
    instructions: standingInstructionsFor({ step: "first_message" }, now).block,
    matters: records.matters,
    noted: records.noted,
    owed: records.owed,
    said: thread?.said ?? [],
    situation: readOwnerSituationNow().text,
    today: dayNow(now),
  };
  const inputs = inputsOf(FIRST_MESSAGE_PROMPT, input);
  const last = readPreparedFirstMessage();
  if (
    !isDryRun &&
    (shown.size === 0 ||
      (last?.inputs === inputs && isPreparedCurrent(last, now)))
  ) {
    return { failed: 0 };
  }
  const step = await begin(
    "first-message",
    "main",
    { prompt: FIRST_MESSAGE_PROMPT },
    undefined,
    { ephemeral: isDryRun }
  );
  const ask = async () => {
    const reply = await step.ask({
      context: { ...meContext(people.truth), voice: lifeVoice() },
      dir: step.dir,
      input: { ...input, now: localTime(now.toISOString()) },
      prompt: FIRST_MESSAGE_PROMPT,
      reads: readsOf(
        [...shown.keys()].map((unit) => ({ source: "memory", unit }))
      ),
    });
    refuseIfDeletedSince(step.now);
    const { until, ...said } = firstMessageOf(reply, shown);
    return {
      ...said,
      built: step.now.toISOString(),
      day: input.today,
      inputs,
      until:
        until === null
          ? null
          : dayStart(input.today, undefined, until).toISOString(),
    } satisfies Prepared;
  };
  const prepared = await step.attempt(ask);
  if (prepared && !isDryRun) {
    writePrivate(FIRST_MESSAGE_STATE, JSON.stringify(prepared));
  }
  return {
    ...step.end({ said: prepared?.message ? 1 : 0 }),
    prepared,
    shown: {
      matters: records.matters.length,
      noted: records.noted.length,
      owed: records.owed.length,
    },
    wouldAppear: thread?.isQuiet ?? false,
  };
}

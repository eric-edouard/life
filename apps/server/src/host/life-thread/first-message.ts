import { readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { ownerDayAt } from "../../agent-service-reads/owner-day";
import {
  firstMessagesSince,
  hasSpokenFirstSince,
  ownerAsksSince,
} from "../../agent-service-reads/thread-reads";
import { clock, DAY, daysBefore, HOUR } from "../../core/clock";
import { digest } from "../../core/hash";
import { FIRST_MESSAGE_STATE } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { shownRecipientOf } from "../../memory/asks/draft";
import {
  deletionsNow,
  hasDeletedSince,
  refuseIfDeletedSince,
} from "../../memory/corrections/corrections";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import { hiddenIdsIn } from "../../memory/index/hidden-source-reads";
import { readDraftShown } from "../../memory/lookups/draft-shown";
import { isOpenableRef } from "../../memory/lookups/find-refs";
import {
  lifeVoice,
  standingInstructionsFor,
} from "../../memory/matters/instructions";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { visibleMatterBookOf } from "../../memory/matters/matter-hidden-sources";
import {
  readMergedInto,
  readOpenMatters,
} from "../../memory/matters/matter-index-reads";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import {
  nextStepNow,
  readMatterBookAndRecords,
} from "../../memory/matters/matters";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { readOpenSubmittedRequests } from "../../memory/owner-requests/submitted-requests";
import { readOwnerSituationNow } from "../../memory/pages/situation-reads";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { lifeRefsOf } from "../../memory/refs/refs";
import { meContext } from "../../memory/runs/model-context";
import { begin, inputsOf, isDue, readsOf } from "../../memory/runs/run";
import { readIndex } from "../../memory/store/read-index";
import {
  dayNow,
  dayStart,
  localDate,
  localTime,
} from "../../memory/time/zone-store";
import { when } from "../../memory/time/zone-time";
import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { BLOCKS } from "../../wire/answer-blocks";
import { isGoneOf } from "./life-thread";

// Life's first message (docs/glossary.md): the one short message Life may say first when he opens the app, or nothing.
// Prepared here after the pages refresh, by one tool-free call that chooses what, how and whether; it waits in
// `FIRST_MESSAGE_STATE` and becomes a thread entry only when his phone reports the app opened
// (`agent-service/main-session/first-message-on-open.ts`), if every record it names still reads the same.

export const FIRST_MESSAGE_PROMPT = "life-first-message.v3";

/** The most records one message may name (the owner, 22 Dec 2026: "the one to three things that matter now"). */
const MOST_REFS = 3;
/** How far back the call sees its own first messages and what he did with them. */
const PAST_DAYS = 30;
/** How long a prepared message stands while other things move: only its own records, hour or day end it sooner. */
const STANDS_FOR = 2 * HOUR;

/** What waits for his next opening: `message` null when Life chose to say nothing. */
const Prepared = z
  .object({
    /** The instant before anything it rests on was read. */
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
    /** Answers he may tap to the message's one question (the `question` block's, checked whole by `BLOCKS`). */
    question: z
      .object({
        answers: z.array(z.string()),
        recommended: z.string().nullish(),
      })
      .strict()
      .nullish(),
    until: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/u)
      .nullable(),
  })
  .strict();

/** What code puts between a first message's words and its question: the model never writes a block itself. */
const QUESTION_FENCE = "\n\n```life:question\n";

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

/** Whether `p` is still of now: prepared today, before its `until`, and nothing deleted since. */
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
    dues.every(
      (d) => typeof d !== "string" || Date.parse(d) >= Date.parse(until)
    )
    ? until
    : undefined;
};

/** A day the call is shown, its weekday first: a "tomorrow" or a "Friday" in a step's words counts from it. */
const namedDay = (day: string) => `${when(day).weekday} ${day}`;

/** A step as the call is shown it. `due` is a whole day: an hour stands in its words alone. */
const stepOf = (s: MatterStepNow, nameOf: People["nameOf"]) => ({
  due: s.when,
  kind: s.kind,
  recordedOn: namedDay(s.day),
  text: s.text,
  with: s.with === undefined ? undefined : nameOf(s.with),
});

/** Whether he put `m` off to a later day or dismissed it: neither it nor its cards are brought up. */
const isPutAside = (m: MatterNow, now: Date) =>
  m.dismissedAt !== undefined ||
  Date.parse(m.snoozedUntil ?? "") > now.getTime();

/**
 * His agents' cards waiting for his answer that Life may bring up: by the one visibility rule, never one on a sensitive
 * subject nor on a matter he put aside. That last is the first message's alone: his screens keep such a card, since a
 * matter's snooze hides the matter, never a draft waiting in a chat.
 */
const readOpenCards = (
  people: People,
  stored: ReadonlyMap<string, MatterNow>,
  now: Date
) => {
  const isShown = readDraftShown("firstMessage", now);
  const mergedInto = readMergedInto();
  return readOpenSubmittedRequests(now).filter((d) => {
    const m = stored.get(mergedInto(d.matter) ?? "");
    return (
      isShown(d) &&
      !(m && isPutAside(m, now)) &&
      !requestInstructionsOf(withDraftPerson(people, d), now).some(
        (i) => i.effect.kind === "sensitive"
      )
    );
  });
};

/** A card as the call is shown it. */
const cardOf = (d: ReturnType<typeof readOpenCards>[number]) => ({
  askedAt: `${when(localDate(d.at)).weekday} ${localTime(d.at)}`,
  context: d.context,
  draft: d.draft && {
    subject: d.draft.subject,
    text: d.draft.text,
    to: shownRecipientOf(d.draft),
  },
  matter: d.matter,
  options: d.options.map((o) => o.label),
  question: d.question,
  ref: d.id,
  title: d.title,
  waitsUntil: localTime(d.deadline),
});

/**
 * Every record Life may bring up now, each as the call is shown it: his open matters (never one he snoozed to a later
 * day or dismissed), his agents' open cards, what he owes that no matter holds, and what Life noted since yesterday that is on
 * neither. What he hides from memory is left out. Read again when he opens the app: a record that reads differently, or
 * is no longer here, is not brought up.
 */
async function readFirstMessageRecords(people: People, now: Date) {
  const today = dayNow(now);
  const { book, ownerSteps, records } = await readMatterBookAndRecords(
    people,
    today
  );
  const stored = new Map(readOpenMatters().map((m) => [m.id, m]));
  const cards = readOpenCards(people, stored, now);
  const matters = visibleMatterBookOf(book.filter(isOpenMatter)).flatMap(
    (v) => {
      const m = stored.get(v.id);
      if (m === undefined || isPutAside(m, now)) {
        return [];
      }
      const next = nextStepNow(v, cards);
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
        hiddenIds?.has(o.id) !== true
    )
    .map((o) => ({
      kind: o.type,
      recordedOn: namedDay(o.date),
      ref: o.id,
      text: o.text,
    }));
  const waitingForAnswer = cards.map(cardOf);
  const all = [...matters, ...waitingForAnswer, ...owed, ...noted];
  return {
    matters,
    noted,
    owed,
    /** Each record by its ref, as the digest of what the call is shown of it. */
    shown: new Map(
      all.map((r) => [r.ref, digest("sha256", JSON.stringify(r), 16)])
    ),
    waitingForAnswer,
  };
}

/** Who put each reaction on an entry, as its row keeps them. */
const Reactions = z.array(z.object({ by: z.string(), with: z.string() }));

/** What passed between him and Life lately, oldest first: Life's first messages with what he did with them, and his last asks. */
const readThread = (now: Date) => {
  const read = readAgentServiceStore((db) => {
    const gone = deletionsNow().refs;
    const since = new Date(now.getTime() - PAST_DAYS * DAY).toISOString();
    const today = dayStart(dayNow(now)).toISOString();
    const day = ownerDayAt(db, now);
    return {
      asks: ownerAsksSince(db, today)
        .filter((e) => !isGoneOf(gone, e))
        .map((e) => ({
          at: localTime(e.at),
          files: e.files ?? undefined,
          words: e.words,
        })),
      /** Whether an opening now could say one: his day is known and Life hasn't spoken first in it. */
      maySpeak: day !== undefined && !hasSpokenFirstSince(db, day.began),
      said: firstMessagesSince(db, since, DAY)
        .filter((e) => !isGoneOf(gone, e))
        .map((e) => ({
          at: localTime(e.at),
          nextAsk: e.next ?? undefined,
          reactions: Reactions.parse(JSON.parse(e.reactions))
            .filter((r) => r.by === "owner")
            .map((r) => r.with),
          said: e.said.split(QUESTION_FENCE, 1).join(""),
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
  const { message, question, until } = Reply.parse(reply);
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
    throw new Error("a first message writes no block itself");
  }
  const tappable =
    question &&
    BLOCKS.question.body.parse({
      answers: question.answers,
      recommended: question.recommended ?? undefined,
    });
  return {
    message: tappable
      ? `${message}${QUESTION_FENCE}${JSON.stringify(tappable)}\n\`\`\``
      : message,
    refs: Object.fromEntries(refs.map((r) => [r, shown.get(r) ?? ""])),
    until,
  };
}

/** What the call is shown at `now`, the clock left out, with each record's digest and the whole's (`inputsOf`). */
async function readFirstMessageInput(
  thread: ReturnType<typeof readThread>,
  now: Date
) {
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
    waitingForAnswer: records.waitingForAnswer,
  };
  return {
    input,
    inputs: inputsOf(FIRST_MESSAGE_PROMPT, input),
    people,
    shown,
  };
}

/**
 * Whether `p` can't be said and is asked again: none, no longer of now, a record it names reads differently, or what
 * the call is shown moved and `p` has stood its two hours. His opening asks this too, so a message a failed or skipped
 * pass left behind is never said.
 */
const isStale = (
  p: Prepared | undefined,
  { inputs, shown }: { inputs: string; shown: ReadonlyMap<string, string> },
  now: Date
) =>
  !p ||
  !isPreparedCurrent(p, now) ||
  Object.entries(p.refs).some(([ref, was]) => shown.get(ref) !== was) ||
  isDue(p, inputs, now, STANDS_FOR);

/** The message that waits for his opening, when every check of `isStale` passes now. */
export async function readFirstMessageToSay(now: Date) {
  const prepared = readPreparedFirstMessage();
  const thread = readThread(now);
  if (typeof prepared?.message !== "string" || thread?.maySpeak !== true) {
    return undefined;
  }
  return isStale(prepared, await readFirstMessageInput(thread, now), now)
    ? undefined
    : { ...prepared, message: prepared.message };
}

/**
 * Prepares what Life would say first at his next opening. No call once Life spoke first in his day (`ownerDayAt`), nor while what is
 * prepared stands (`isStale`). `isDryRun`: asks whatever the day held, writes nothing but the run's log lines, and
 * returns what Life would say.
 */
export async function prepareFirstMessage(now = clock(), isDryRun = false) {
  const thread = readThread(now);
  if (!isDryRun && thread?.maySpeak !== true) {
    dropPrepared();
    return { failed: 0 };
  }
  const read = await readFirstMessageInput(thread, now);
  const { input, inputs, people, shown } = read;
  if (
    !isDryRun &&
    (shown.size === 0 || !isStale(readPreparedFirstMessage(), read, now))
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
      input: {
        ...input,
        now: `${when(input.today).weekday} ${localTime(now.toISOString())}`,
      },
      prompt: FIRST_MESSAGE_PROMPT,
      reads: readsOf(
        [...shown.keys()].map((unit) => ({ source: "memory", unit }))
      ),
    });
    // Since `now`, before any read: what came while they ran may be missing from them.
    refuseIfDeletedSince(now);
    const { until: hour, ...said } = firstMessageOf(reply, shown);
    const until = hour === null ? null : dayStart(input.today, undefined, hour);
    const isPast = until !== null && until.getTime() <= now.getTime();
    if (isPast && said.message !== null) {
      throw new Error("a first message is already past its own hour");
    }
    return {
      ...said,
      built: now.toISOString(),
      day: input.today,
      inputs,
      until: until === null || isPast ? null : until.toISOString(),
    } satisfies Prepared;
  };
  const prepared = await step.attempt(ask);
  if (prepared && !isDryRun) {
    writePrivate(FIRST_MESSAGE_STATE, JSON.stringify(prepared));
  }
  return {
    ...step.end({ said: typeof prepared?.message === "string" ? 1 : 0 }),
    prepared,
    shown: {
      matters: input.matters.length,
      noted: input.noted.length,
      owed: input.owed.length,
      waitingForAnswer: input.waitingForAnswer.length,
    },
    wouldAppear: thread?.maySpeak === true,
  };
}

import { z } from "zod";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { ownerDayAt } from "../../agent-service-reads/owner-day";
import {
  isPutOff,
  nextTimeOf,
  openRemindersOf,
  undeletedReminders,
} from "../../agent-service-reads/reminder-reads";
import { isOnEvent } from "../../agent-service-reads/reminder-schedule";
import {
  firstMessagesSince,
  hasSpokenFirstSince,
  ownerAsksSince,
  toldNowSince,
  workerUpdatesSince,
} from "../../agent-service-reads/thread-reads";
import { clock, DAY, daysBefore, HOUR } from "../../core/clock";
import { readPreferences } from "../../core/settings";
import {
  deletionsNow,
  refuseIfDeletedSince,
} from "../../memory/corrections/corrections";
import {
  lifeVoice,
  standingInstructionsFor,
} from "../../memory/matters/instructions";
import { readOwnerSituationNow } from "../../memory/pages/situation-reads";
import { readPeople } from "../../memory/people/read-people";
import {
  begin,
  inputsOf,
  isDue,
  meContext,
  readsOf,
} from "../../memory/runs/run";
import {
  dayNow,
  dayStart,
  localDate,
  localTime,
} from "../../memory/time/zone-store";
import { when } from "../../memory/time/zone-time";
import { ownerMomentNow } from "../owner-requests/owner-state";
import type { Prepared } from "./first-message-records";
import {
  dropPreparedFirstMessage,
  FIRST_MESSAGE_PROMPT,
  firstMessageOf,
  isPreparedCurrent,
  QUESTION_FENCE,
  readFirstMessageRecords,
  readPreparedFirstMessage,
  writePreparedFirstMessage,
} from "./first-message-records";
import { isGoneOf } from "./life-thread";

export {
  firstMessageOf,
  isPreparedCurrent,
  readFirstMessageRecords,
  readPreparedFirstMessage,
  refsLinkedBy,
  rewritePreparedTell,
} from "./first-message-records";
export type { Prepared } from "./first-message-records";

// Life's first message (docs/glossary.md): the one short message Life may say first when he opens the app, or nothing.
// Prepared here after the pages refresh, by one tool-free call that chooses what, how and whether; it waits in
// `FIRST_MESSAGE_STATE` and becomes a thread entry only when his phone reports the app opened
// (`agent-service/main-session/first-message-on-open.ts`), if every record it names still reads the same. The same call
// may choose one thing to tell him now ("tell now"), which the agent service's tick delivers
// (`agent-service/main-session/tell-now.ts`).

/** How far back the call sees its own first messages and what he did with them. */
const PAST_DAYS = 30;
/** How long a prepared message stands while other things move: only its own records, hour or day end it sooner. */
const STANDS_FOR = 2 * HOUR;

/** Who put each reaction on an entry, as its row keeps them. */
const Reactions = z.array(z.object({ by: z.string(), with: z.string() }));

/** A past or coming instant as the call reads it: weekday, day and time. */
const dayAndTime = (at: string) =>
  `${when(localDate(at)).weekday} ${localTime(at)}`;

/**
 * What passed between him and Life lately, oldest first: Life's first messages with what he did with them, what it told
 * him now, his last asks, and the reminders that wait or rang today.
 */
const readThread = (now: Date) => {
  const read = readAgentServiceStore((db) => {
    const gone = deletionsNow().refs;
    const since = new Date(now.getTime() - PAST_DAYS * DAY).toISOString();
    const today = dayStart(dayNow(now)).toISOString();
    const day = ownerDayAt(db, now);
    const reminders = openRemindersOf(db);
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
      reminders: reminders.flatMap((r) => {
        // A good moment's time is only when Life starts looking: shown as a ring, it would pass for one that will sound.
        const isLookedFor =
          !isOnEvent(r.schedule) && r.schedule.look === "good_moment";
        const next = isLookedFor && !isPutOff(r) ? undefined : nextTimeOf(r);
        return next
          ? [{ next: dayAndTime(next.toInstant().toString()), title: r.title }]
          : [];
      }),
      rang: undeletedReminders(db).flatMap((r) =>
        r.rang_at !== null &&
        r.rang_at >= today &&
        // Settled without a sound (`quiet`): done at the very moment its entry was written.
        !(r.answered === "done" && r.answered_at === r.rang_at)
          ? [{ at: localTime(r.rang_at), title: r.title }]
          : []
      ),
      told: [
        ...toldNowSince(db, since),
        // Include today's recurring/follow-up worker posts (`insertLateReplyEntry`) so `life-first-message.v6` avoids double-briefing.
        ...workerUpdatesSince(db, today),
      ]
        .filter((e) => !isGoneOf(gone, e))
        .toSorted((a, b) => a.at.localeCompare(b.at) || a.id - b.id)
        .map((e) => ({ at: dayAndTime(e.at), said: e.said })),
    };
  }, undefined);
  return read.state === "ok" ? read.value : undefined;
};

/** His interruption level as one plain fact. */
const LEVEL_SAID = {
  asked: "Only what I ask: nothing you tell notifies them",
  high: "Urgent only",
  medium: "Life decides",
} as const;

/**
 * What the call is shown at `now`, the clock and his moment left out, with each record's digest and the whole's
 * (`inputsOf`). `mayWrite`: whether it may write an opening `message`.
 */
async function readFirstMessageInput(
  thread: ReturnType<typeof readThread>,
  mayWrite: boolean,
  now: Date
) {
  const people = await readPeople();
  const { shown, things, ...records } = await readFirstMessageRecords(
    people,
    now
  );
  const standing = standingInstructionsFor({ step: "first_message" }, now);
  const input = {
    asks: thread?.asks ?? [],
    instructions: standing.block,
    interruptions: LEVEL_SAID[readPreferences().minInterruptImpact],
    matters: records.matters,
    mayWrite,
    noted: records.noted,
    notified: records.notified,
    owed: records.owed,
    rang: thread?.rang ?? [],
    reminders: thread?.reminders ?? [],
    said: thread?.said ?? [],
    situation: readOwnerSituationNow().text,
    today: dayNow(now),
    told: thread?.told ?? [],
    ...(records.voicesToName ? { voicesToName: records.voicesToName } : {}),
    waitingForAnswer: records.waitingForAnswer,
  };
  return {
    input,
    voice: lifeVoice(standing.lines),
    inputs: inputsOf(FIRST_MESSAGE_PROMPT, input),
    mayWrite,
    people,
    shown,
    things,
  };
}

/**
 * Whether `p` can't be said and is asked again: none, no longer of now, written before he could hear one, a record it
 * names reads differently, or what the call is shown moved and `p` has stood its two hours.
 */
const isStale = (
  p: Prepared | undefined,
  {
    inputs,
    mayWrite,
    shown,
  }: {
    inputs: string;
    mayWrite: boolean;
    shown: ReadonlyMap<string, string>;
  },
  now: Date
) =>
  !p ||
  !isPreparedCurrent(p, now) ||
  (mayWrite && !p.mayWrite) ||
  Object.entries(p.refs).some(([ref, was]) => shown.get(ref) !== was) ||
  isDue(p, inputs, now, STANDS_FOR);

/** The message that waits for his opening, when every check of `isStale` passes now. */
export async function readFirstMessageToSay(now: Date) {
  const prepared = readPreparedFirstMessage();
  const thread = readThread(now);
  if (typeof prepared?.message !== "string" || thread?.maySpeak !== true) {
    return undefined;
  }
  return isStale(prepared, await readFirstMessageInput(thread, true, now), now)
    ? undefined
    : { ...prepared, message: prepared.message };
}

/**
 * Prepares what Life would say first at his next opening, and what it would tell him now. No call while what is
 * prepared stands (`isStale`), but at once for a record or deadline it has not seen. `isDryRun`: asks whatever the day
 * held, writes nothing but the run's log lines, and returns what Life would say.
 */
export async function prepareFirstMessage(now = clock(), isDryRun = false) {
  const thread = readThread(now);
  if (!isDryRun && !thread) {
    dropPreparedFirstMessage();
    return { failed: 0 };
  }
  const mayWrite = isDryRun || thread?.maySpeak === true;
  const read = await readFirstMessageInput(thread, mayWrite, now);
  const { input, inputs, people, shown, things } = read;
  // Noted lines are news, not a new thing to act on: they wait the two hours.
  const due = [...things].flatMap(([ref, t]) =>
    ref.startsWith("obs_") ? [] : [`${ref}:${t.deadline}`]
  );
  const last = readPreparedFirstMessage();
  const isNew =
    last?.due === null || due.some((d) => last?.due?.includes(d) !== true);
  if (!isDryRun && (shown.size === 0 || !(isNew || isStale(last, read, now)))) {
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
      context: { ...meContext(people.truth), voice: read.voice },
      dir: step.dir,
      input: {
        ...input,
        moment: (await ownerMomentNow(now)).line,
        now: `${when(input.today).weekday} ${localTime(now.toISOString())}`,
      },
      prompt: FIRST_MESSAGE_PROMPT,
      reads: readsOf(
        [...shown.keys()].map((unit) => ({ source: "memory", unit }))
      ),
    });
    // Since `now`, before any read: what came while they ran may be missing from them.
    refuseIfDeletedSince(now);
    const checked = firstMessageOf(reply, shown);
    // A small hour gone today that comes again within 12 hours is tonight's: "00:59", said at 18:00.
    const instantOf = (hour: string | null) => {
      if (hour === null) {
        return null;
      }
      const today = dayStart(input.today, undefined, hour);
      const next = dayStart(daysBefore(input.today, -1), undefined, hour);
      return hour < "05:00" &&
        today <= now &&
        next.getTime() - now.getTime() <= 12 * HOUR
        ? next
        : today;
    };
    const isPast = (at: Date | null) =>
      at !== null && at.getTime() <= now.getTime();
    const until = instantOf(checked.until);
    // Code holds it: no second opening message in his day, whatever the reply.
    const said = mayWrite ? checked : { ...checked, message: null, refs: {} };
    if (isPast(until) && said.message !== null) {
      throw new Error("a first message is already past its own hour");
    }
    const tellUntil = instantOf(checked.tell?.until ?? null);
    const tell =
      checked.tell && !isPast(tellUntil)
        ? {
            message: checked.tell.message,
            things: Object.fromEntries(
              checked.tell.refs.map((r) => [r, things.get(r)?.digest ?? ""])
            ),
            until: tellUntil?.toISOString() ?? null,
          }
        : null;
    return {
      built: now.toISOString(),
      day: input.today,
      due,
      inputs,
      mayWrite,
      message: said.message,
      refs: said.refs,
      tell,
      until: until === null || isPast(until) ? null : until.toISOString(),
    } satisfies Prepared;
  };
  const prepared = await step.attempt(ask);
  if (prepared && !isDryRun) {
    writePreparedFirstMessage(prepared);
  }
  return {
    ...step.end({
      said: typeof prepared?.message === "string" ? 1 : 0,
      told: prepared?.tell ? 1 : 0,
    }),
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

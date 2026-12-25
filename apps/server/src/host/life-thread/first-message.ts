import { readFileSync, rmSync } from "node:fs";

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
import { digest } from "../../core/hash";
import { FIRST_MESSAGE_STATE } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { readPreferences } from "../../core/settings";
import { shownRecipientOf } from "../../memory/asks/draft";
import {
  deletionsNow,
  hasDeletedSince,
  refuseIfDeletedSince,
} from "../../memory/corrections/corrections";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import {
  hiddenIdsIn,
  readIndex,
  readRawUnitsByIds,
} from "../../memory/index/memory-reads";
import { isOpenableRef, readDraftShown } from "../../memory/lookups/find-refs";
import {
  lifeVoice,
  standingInstructionsFor,
} from "../../memory/matters/instructions";
import { visibleMatterBookOf } from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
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
import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { readNamingQueue } from "../../voice-server/voice-server-speakers";
import { BLOCKS } from "../../wire/answer-blocks";
import { ownerMomentNow } from "../owner-requests/owner-state";
import { isGoneOf } from "./life-thread";

// Life's first message (docs/glossary.md): the one short message Life may say first when he opens the app, or nothing.
// Prepared here after the pages refresh, by one tool-free call that chooses what, how and whether; it waits in
// `FIRST_MESSAGE_STATE` and becomes a thread entry only when his phone reports the app opened
// (`agent-service/main-session/first-message-on-open.ts`), if every record it names still reads the same. The same call
// may choose one thing to tell him now ("tell now"), which the agent service's tick delivers
// (`agent-service/main-session/tell-now.ts`).

export const FIRST_MESSAGE_PROMPT = "life-first-message.v5";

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
    /**
     * Each matter, card and owed record's ref and deadline as the call was shown them: a new one asks again before two
     * hours. Null: a tell was dropped unsaid, so the next pass asks again.
     */
    due: z.array(z.string()).nullable(),
    /** The digest of what the call was shown (`inputsOf`), the clock left out. */
    inputs: z.string(),
    /** Whether the call could write `message`: Life had not spoken first in his day. */
    mayWrite: z.boolean(),
    message: z.string().nullable(),
    /** Each record `message` names, with the digest of what the call was shown of it. */
    refs: z.record(z.string(), z.string()),
    /** What to tell him now, until it is delivered or dropped; `things`: each record it names as `thingOf` read it. */
    tell: z
      .object({
        /** Not looked at again before this: until when the gate held it. */
        after: z.iso.datetime().optional(),
        message: z.string(),
        things: z.record(z.string(), z.string()),
        /** Null: the chance closes after today. */
        until: z.iso.datetime().nullable(),
      })
      .strict()
      .nullable(),
    /** The instant from which it no longer holds; null: the end of `day`. */
    until: z.iso.datetime().nullable(),
  })
  .strict();
export type Prepared = z.infer<typeof Prepared>;

const Hour = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/u)
  .nullable();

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
    tell: z
      .object({ message: z.string().trim().min(1), until: Hour })
      .strict()
      .nullish(),
    until: Hour,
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

const writePrepared = (p: Prepared) =>
  writePrivate(FIRST_MESSAGE_STATE, JSON.stringify(p));

/** Replaces what `p` holds of its tell, unless a later pass has replaced `p` since it was read. */
export const rewritePreparedTell = (
  p: Prepared,
  { due = p.due, tell }: Partial<Pick<Prepared, "due">> & Pick<Prepared, "tell">
) => {
  if (readPreparedFirstMessage()?.built === p.built) {
    writePrepared({ ...p, due, tell });
  }
};

/** Whether `p` is still of now: prepared today, before its `until`, and nothing deleted since. */
export const isPreparedCurrent = (p: Prepared, now: Date) =>
  p.day === dayNow(now) &&
  (p.until === null || now.getTime() < Date.parse(p.until)) &&
  !hasDeletedSince(new Date(p.built));

const localTimeOf = (at: string | null | undefined) =>
  typeof at === "string" ? localTime(at) : undefined;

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

/**
 * What a tell rests on in a record: its deadline, next step and open steps, never what drifts on its own
 * (`asleepUntil`). The same record is told again only when this changes.
 */
export interface Thing {
  deadline: string;
  digest: string;
  /** What his instructions on it are read by (`requestInstructionsOf`). */
  subject: Parameters<typeof requestInstructionsOf>[0];
}

const thingOf = (
  deadline: string | undefined,
  state: unknown,
  subject: Thing["subject"] = {}
): Thing => ({
  deadline: deadline ?? "",
  digest: digest("sha256", JSON.stringify([deadline, state]), 16),
  subject,
});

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
export async function readFirstMessageRecords(people: People, now: Date) {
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
          asleepUntil: localTimeOf(asleepUntilOf(m, now)),
          deadline: localTimeOf(m.deadline),
          goal: v.goal?.text,
          important: v.important || undefined,
          last: last && stepOf(last, people.nameOf),
          name: v.name,
          next: next && { kind: next.kind, text: next.text },
          open: v.openSteps.map((s) => stepOf(s, people.nameOf)),
          putOff: localTimeOf(m.deferredAt),
          ref: v.id,
          uncertain: m.evidence === "uncertain" || undefined,
          waitsFor: activeWaitsOfMatter(m).map(([, w]) => w.expects),
        },
      ];
    }
  );
  const observations = new Map(records.observations.map((o) => [o.id, o]));
  const units = new Map(
    readRawUnitsByIds(records.observations.map((o) => o.unit)).map((u) => [
      u.id,
      u.key,
    ])
  );
  /** The chats records `refs` were read in, as his instructions name one (`channel:<chat key>`). */
  const chatsOf = (refs: readonly string[]) => [
    ...new Set(
      refs.flatMap((ref) => units.get(observations.get(ref)?.unit ?? "") ?? [])
    ),
  ];
  /** Who and where record `ref` is about, for his instructions: what its observation names, and who its step is with. */
  const subjectOf = (ref: string, stepWith?: string): Thing["subject"] => {
    const o = observations.get(ref);
    const about = [
      ...(o?.subjects ?? []),
      o?.about,
      o?.speaker,
      stepWith,
    ].flatMap((r) => (r === undefined ? [] : [records.refOf(r)]));
    return {
      channels: o ? [o.source.channel, ...chatsOf([ref])] : [],
      people: about.filter((r) => r.startsWith("person:")),
      // An instruction names a project by its id alone (`project:<id>`).
      projects: about.flatMap((r) =>
        r.startsWith("project:") ? [r.slice("project:".length)] : []
      ),
    };
  };
  const withs = new Map<string, string | undefined>();
  const owed = visibleMatterBookOf(ownerSteps).flatMap((v) => {
    // shortcut: a to-do he typed that no matter holds has no page a link opens, add it here once one does.
    const s = v.openSteps.find((o) => isOpenableRef(o.ref));
    if (!s) {
      return [];
    }
    withs.set(s.ref, s.with);
    return [{ ...stepOf(s, people.nameOf), ref: s.ref }];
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
      by: o.speakerName ?? people.nameOf(o.speaker),
      kind: o.type,
      recordedOn: namedDay(o.date),
      ref: o.id,
      text: o.text,
      via: o.source.channel,
    }));
  const waitingForAnswer = cards.map(cardOf);
  const waitingVoices = (
    await readNamingQueue(undefined, 500).catch(() => [])
  ).filter((item) => item.kind !== "several");
  const voicesToName =
    waitingVoices.length > 0
      ? {
          conversations: waitingVoices.reduce(
            (sum, item) => sum + item.conversations,
            0
          ),
          count: waitingVoices.length,
          ref: "voices" as const,
          todayCount: waitingVoices.filter((item) =>
            item.clips.some(
              (c) => c.at !== null && c.at !== "" && localDate(c.at) === today
            )
          ).length,
        }
      : undefined;
  const all = [
    ...matters,
    ...waitingForAnswer,
    ...owed,
    ...noted,
    ...(voicesToName ? [voicesToName] : []),
  ];
  const things = new Map<string, Thing>([
    ...matters.map(
      (m) =>
        [
          m.ref,
          thingOf(
            m.deadline,
            [m.next?.text, m.open.map((s) => [s.text, s.due])],
            {
              channels: chatsOf(
                book
                  .filter((v) => v.id === m.ref)
                  .flatMap((v) => v.steps.map((s) => s.ref))
              ),
              matter: m.ref,
            }
          ),
        ] as const
    ),
    ...cards.map(
      (d) =>
        [
          d.id,
          thingOf(d.deadline, d.question, withDraftPerson(people, d)),
        ] as const
    ),
    ...owed.map(
      (o) =>
        [
          o.ref,
          thingOf(o.due, o.text, subjectOf(o.ref, withs.get(o.ref))),
        ] as const
    ),
    ...noted.map(
      (o) => [o.ref, thingOf(undefined, o.text, subjectOf(o.ref))] as const
    ),
    ...(voicesToName
      ? [
          [
            voicesToName.ref,
            thingOf(undefined, [voicesToName.count, voicesToName.todayCount]),
          ] as const,
        ]
      : []),
  ]);
  return {
    matters,
    noted,
    /** The open cards whose push went to their phone today: beside the records, so a push never makes one read differently. */
    notified: cards.flatMap((d) => {
      const l = d.delivered;
      return l?.verdict === "deliver" &&
        l.silent !== true &&
        localDate(l.at) === today
        ? [{ at: localTime(l.at), ref: d.id }]
        : [];
    }),
    owed,
    things,
    /** Each record by its ref, as the digest of what the call is shown of it. */
    shown: new Map(
      all.map((r) => [r.ref, digest("sha256", JSON.stringify(r), 16)])
    ),
    voicesToName,
    waitingForAnswer,
  };
}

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
        // Include today's recurring/follow-up worker posts (`insertLateReplyEntry`) so `life-first-message.v5` avoids double-briefing.
        ...workerUpdatesSince(db, today),
      ]
        .filter((e) => !isGoneOf(gone, e))
        .toSorted((a, b) => a.at.localeCompare(b.at) || a.id - b.id)
        .map((e) => ({ at: dayAndTime(e.at), said: e.said })),
    };
  }, undefined);
  return read.state === "ok" ? read.value : undefined;
};

/** A link target that can be a record's: `life:` and a ref, so never a `life://` app link, however it is encoded. */
const RECORD_TARGET = /^life:[a-z]/u;
const WRITTEN_RECORD_LINK = /\]\(life:[a-z][^)\s]*\)/gu;
/** An address written out, which a phone may make tappable. */
const BARE_ADDRESS =
  /\b[a-z][\w+.-]*:\/\/|\bwww\.|\bmailto:|\b[\w-]+\.[a-z]{2,}\//iu;

/**
 * Whether `message` holds a link or image a Markdown reader finds that is no record's, or an address written out:
 * planted text must never put one in Life's own voice.
 */
const isLinkingElsewhere = (message: string) => {
  const targets: string[] = [];
  const see = (target: string) => {
    targets.push(target);
    return "";
  };
  Bun.markdown.render(message, {
    image: (_: unknown, { src }: { src: string }) => see(src),
    link: (_: unknown, { href }: { href: string }) => see(href),
  });
  return (
    targets.some((t) => !RECORD_TARGET.test(t)) ||
    BARE_ADDRESS.test(message.replace(WRITTEN_RECORD_LINK, "]"))
  );
};

/** The records that words of the model's in Life's voice link, each once. Throws when they hold any other link, an address or a block. */
export const refsLinkedBy = (message: string) => {
  if (isLinkingElsewhere(message)) {
    throw new Error("it links only to records");
  }
  if (message.includes("```")) {
    throw new Error("it writes no block itself");
  }
  return [...new Set(lifeRefsOf(message))];
};

/** The records `message` links: 1 to `MOST_REFS`, all shown. Throws why it can't be used. */
const refsOfMessage = (
  message: string,
  shown: ReadonlyMap<string, unknown>
) => {
  const refs = refsLinkedBy(message);
  if (refs.length === 0 || refs.length > MOST_REFS) {
    throw new Error(`a first message names 1 to ${MOST_REFS} records`);
  }
  if (refs.some((r) => !shown.has(r))) {
    throw new Error(`a first message names records it was not shown`);
  }
  return refs;
};

/**
 * The reply checked: each of `message` and `tell` is silence or words whose links are all to records it was shown. A
 * record it tells now is left out of the opening: then no `message`. Throws why it can't be used.
 */
export function firstMessageOf(
  reply: unknown,
  shown: ReadonlyMap<string, string>
) {
  const { message, question, tell, until } = Reply.parse(reply);
  const rawTold = tell
    ? { ...tell, refs: refsOfMessage(tell.message, shown) }
    : null;
  // Never interrupt with `tell` for voices alone: voices belong in `message` only.
  const told =
    rawTold?.refs.every((r) => r === "voices") === true ? null : rawTold;
  const refs = message === null ? [] : refsOfMessage(message, shown);
  if (message === null || refs.some((r) => told?.refs.includes(r) === true)) {
    return { message: null, refs: {}, tell: told, until };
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
    tell: told,
    until,
  };
}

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
 * names reads differently, or what
 * the call is shown moved and `p` has stood its two hours. His opening asks this too, so a message a failed or skipped
 * pass left behind is never said.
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
    dropPrepared();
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
    const instantOf = (hour: string | null) =>
      hour === null ? null : dayStart(input.today, undefined, hour);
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
    writePrepared(prepared);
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

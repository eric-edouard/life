import { readFileSync, rmSync } from "node:fs";

import { z } from "zod";

import { daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { FIRST_MESSAGE_STATE } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { shownRecipientOf } from "../../memory/asks/draft";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import { hiddenSourcesNow } from "../../memory/corrections/hidden-sources";
import {
  hiddenIdsIn,
  readIndex,
  readRawUnitsByIds,
} from "../../memory/index/memory-reads";
import { isOpenableRef, readDraftShown } from "../../memory/lookups/find-refs";
import { visibleMatterBookOf } from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  readMergedInto,
  readOpenMatters,
} from "../../memory/matters/matter-index-reads";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import {
  asleepUntilOf,
  nextStepNow,
  readMatterBookAndRecords,
} from "../../memory/matters/matters";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { readOpenSubmittedRequests } from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { lifeRefsOf } from "../../memory/refs/refs";
import { dayNow, localDate, localTime } from "../../memory/time/zone-store";
import { when } from "../../memory/time/zone-time";
import type { MatterNow } from "../../records/matter-event";
import { activeWaitsOfMatter } from "../../records/matter-event";
import { readNamingQueue } from "../../voice-server/voice-server-speakers";
import { BLOCKS } from "../../wire/answer-blocks";

export const FIRST_MESSAGE_PROMPT = "life-first-message.v6";

/** The most records one message may name (the owner, 22 Dec 2026: "the one to three things that matter now"). */
const MOST_REFS = 3;

/** What code puts between a first message's words and its question: the model never writes a block itself. */
export const QUESTION_FENCE = "\n\n```life:question\n";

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

export const dropPreparedFirstMessage = () =>
  rmSync(FIRST_MESSAGE_STATE, { force: true });

export const writePreparedFirstMessage = (p: Prepared) =>
  writePrivate(FIRST_MESSAGE_STATE, JSON.stringify(p));

/** Replaces what `p` holds of its tell, unless a later pass has replaced `p` since it was read. */
export const rewritePreparedTell = (
  p: Prepared,
  { due = p.due, tell }: Partial<Pick<Prepared, "due">> & Pick<Prepared, "tell">
) => {
  if (readPreparedFirstMessage()?.built === p.built) {
    writePreparedFirstMessage({ ...p, due, tell });
  }
};

/** Whether `p` is still of now: prepared today, before its `until`, and nothing deleted since. */
export const isPreparedCurrent = (p: Prepared, now: Date) =>
  p.day === dayNow(now) &&
  (p.until === null || now.getTime() < Date.parse(p.until)) &&
  !hasDeletedSince(new Date(p.built));

const localTimeOf = (at: string | null | undefined) =>
  typeof at === "string" ? localTime(at) : undefined;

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
 * Every record Life may bring up now, each as the call is shown it.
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

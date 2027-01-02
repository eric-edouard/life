import { z } from "zod";

import { MatterId } from "../matter-id";

/**
 * What is on his screen, as refs (never pixels): the tab, the thing open, up to 20 refs in view, and the open thing's
 * title when he told Life about it (`title`: his words then read "About <title>: …", the title never his words).
 */
export const MainSessionScreen = z
  .object({
    open: z.string().min(1).max(200).optional(),
    tab: z.string().min(1).max(40).optional(),
    title: z.string().min(1).max(500).optional(),
    visible: z.array(z.string().min(1).max(200)).max(20).optional(),
  })
  .strict();
export type MainSessionScreen = z.infer<typeof MainSessionScreen>;

/**
 * His own words of an ask: what he typed, without the "About <title>: " his phone puts before them when he tells Life
 * about the open thing (`screen.title`; his pick of 30 Nov 2026), so the title never passes as his words (#2329). With
 * no title, his words as sent: an ask of his own may start with "About" while a card is open.
 */
export function hisOwnWordsOf(ask: Pick<MainSessionAsk, "screen" | "words">) {
  const words = ask.words ?? "";
  const title = ask.screen?.title;
  if (title === undefined || title === "") {
    return words;
  }
  const about = `About ${title}`;
  if (words === about) {
    return "";
  }
  return words.startsWith(`${about}: `) ? words.slice(about.length + 2) : words;
}

/**
 * What changed on his phone since his last ask, each named from one closed list: a permission's state (`location`,
 * `notifications`, `microphone`, `bluetooth`, `apple_health`) or a screen he opened (`opened`). His phone keeps one per key, the latest. Data for the main session's prompt only: never his words,
 * never a turn of its own, never stored.
 * Privacy: goes to the model provider he chose with his next ask, like his screen's refs (SECURITY.md, "What leaves the
 * Mac"); nothing else.
 */
export const PHONE_CHANGE_KEYS = [
  "location",
  "notifications",
  "microphone",
  "bluetooth",
  "apple_health",
  "opened",
] as const;
/** Every value a phone change can take, for any key: a permission's state or a screen's name. */
export const PHONE_CHANGE_VALUES = [
  "allowed",
  "asked",
  "not asked",
  "half",
  "quiet",
  "while open",
  "approximate",
  "off",
  "settings",
  "connection",
  "diagnostics",
  "profile",
  "pendant",
] as const;
const PhoneChange = z
  .object({
    at: z.iso.datetime(),
    key: z.enum(PHONE_CHANGE_KEYS),
    value: z.enum(PHONE_CHANGE_VALUES),
  })
  .strict();
export type PhoneChange = z.infer<typeof PhoneChange>;
/**
 * His phone's changes as the main session gets them: one this Life doesn't name (an older or newer phone's key or
 * value) is dropped, never his ask. At most 20 come.
 */
const PhoneChanges = z
  .array(z.unknown())
  .max(20)
  .transform((changes) =>
    changes.flatMap((change) => {
      const known = PhoneChange.safeParse(change);
      return known.success ? [known.data] : [];
    })
  );

/**
 * A file he attached to his ask: `id`, what the connector's upload answered (`file_` and the bytes' sha256, so the
 * same bytes are one file), with its `name` and `type` (mime) as his phone gave them; each ask keeps its own.
 */
export const AskFile = z
  .object({
    id: z.string().regex(/^file_[0-9a-f]{64}$/),
    name: z.string().trim().min(1).max(255),
    type: z
      .string()
      .regex(/^[a-z]+\/[a-z0-9.+-]+$/i)
      .max(100),
  })
  .strict();
export type AskFile = z.infer<typeof AskFile>;

/** Whether an ask is one he asks (his words, files or pendant press), not his Stop, a reaction or his presence. */
export const isAskOf = (a: {
  files?: unknown[];
  press?: unknown;
  words?: string;
}) => a.press !== undefined || Boolean(a.words) || Boolean(a.files?.length);

export const PressTurns = z.array(
  z.strictObject({
    text: z.string().trim().min(1),
    who: z.enum(["owner", "other", "unsure"]),
  })
);

const PendantPress = z
  .strictObject({
    at: z.iso.datetime({ offset: true }),
    id: z.string().min(1).max(120),
    /** The pendant was paused at the press: nothing was heard. Never sent when the phone doesn't know. */
    isPaused: z.literal(true).optional(),
    turns: PressTurns.max(128).refine(
      (turns) => turns.map((t) => t.text).join(" ").length <= 8000
    ),
  })
  .refine((p) => p.isPaused === undefined || p.turns.length === 0, {
    message: "A press on a paused pendant heard nothing.",
  });

/** How a press on a paused pendant ends when his instruction needed sound: said, never a failure. */
export const PENDANT_PAUSED =
  "Your pendant is paused, so Life didn’t hear you.";

export const ownerPressWordsOf = (turns: z.infer<typeof PressTurns>) =>
  turns
    .filter((t) => t.who === "owner")
    .map((t) => t.text)
    .join(" ");

/** A reaction: one emoji. */
const Reaction = z.string().min(1).max(16);

/** A ring his phone has set: its reminder at that revision and when it sounds (`PhoneRing`); `repeat`: every time from then on. */
export const HeldRing = z.strictObject({
  /** Set as an alarm, not a notification. */
  alarm: z.literal(true).optional(),
  at: z.iso.datetime({ offset: true }),
  id: z.string().min(1).max(40),
  repeat: z.literal(true).optional(),
  revision: z.number().int().min(1),
  /** Set by his wall clock, as `PhoneRing.wall`: it follows him to a new zone. */
  wall: z.string().max(16).optional(),
});

export type HeldRing = z.infer<typeof HeldRing>;

/** A phone asking what to ring by itself: whether it may show notifications, and, once it has set them, what it holds. */
export const PhoneRinging = z.strictObject({
  held: z.array(HeldRing).max(64).optional(),
  /** Whether he refused Life's alarms; left out: iOS hasn't asked him. */
  isAlarmRefused: z.boolean().optional(),
  isAllowed: z.boolean(),
  /** Its push token, so a ring it holds is not pushed to it. */
  pushToken: z.string().max(512).optional(),
});
export type PhoneRinging = z.infer<typeof PhoneRinging>;

/** His tap on a reminder: Done or Later on its ring, Stop, or Undo of the newest of these or of his change. It names the reminder as his phone showed it, so a repeat or a late tap changes nothing else. */
export const ReminderAnswer = z
  .strictObject({
    answer: z.enum(["done", "later", "stop", "undo"]),
    /** The answer an Undo saw, as its reminder gives it: a newer one is never taken back. With a Later: when he said it. */
    answeredAt: z.iso.datetime({ offset: true }).optional(),
    /** When a Later rings again, or `minutes` from now; neither: an hour. */
    at: z.iso.datetime({ offset: true }).optional(),
    /** The time the ring was for, when his phone rang it by itself: Life may not have rung it yet, its `ring` unknown. */
    due: z.iso.datetime({ offset: true }).optional(),
    id: z.string().min(1).max(40),
    minutes: z.number().int().min(1).optional(),
    revision: z.number().int().min(1),
    /** Its newest ring; 0: it never rang. */
    ring: z.number().int().min(0),
  })
  .refine(
    (r) =>
      (r.at === undefined && r.minutes === undefined) ||
      (r.answer === "later" && (r.at === undefined || r.minutes === undefined)),
    "`at` or `minutes`, one of them, goes with `later` alone"
  )
  .refine(
    (r) => r.due === undefined || r.answer === "done" || r.answer === "later",
    "`due` goes with `done` and `later`"
  )
  .refine(
    (r) =>
      r.answeredAt === undefined || r.answer === "undo" || r.answer === "later",
    "`answeredAt` goes with `undo` and `later`"
  );
export type ReminderAnswer = z.infer<typeof ReminderAnswer>;

/** The kinds of work the main session hands to an agent (`forward_owner_ask_to_agent`). */
export const HANDED_KINDS = [
  "booking",
  "lookup",
  "other",
  "redraft",
  "reply",
  "research",
] as const;
/** ... and `project`, a retired one-off project's handed work (#2443), still read from older rows. */
export type HandedKind = (typeof HANDED_KINDS)[number] | "project";

const STOPPED_OUTCOME: Record<HandedKind, string> = {
  booking: "Stopped, nothing booked",
  lookup: "Stopped",
  other: "Stopped",
  project: "Stopped",
  redraft: "Stopped, nothing sent",
  reply: "Stopped, nothing sent",
  research: "Stopped",
};

/** Plain outcome line shown on a handed-work row once his Undo stopped it. */
export const stoppedOutcomeOf = (kind: HandedKind): string =>
  STOPPED_OUTCOME[kind];

/** His Undo on one handed work row: its thread entry and kind. */
export const HandedStop = z.strictObject({
  entry: z.number().int().min(1),
  kind: z.enum([...HANDED_KINDS, "project"]),
});
export type HandedStop = z.infer<typeof HandedStop>;

/** His "That was me" on a "Hey Life" Life refused for its voice: the refused thread entry and the clip he heard, in seconds of its recording. */
export const ConfirmVoice = z.strictObject({
  end: z.number().positive(),
  entry: z.number().int().min(1),
  start: z.number().min(0),
});
export type ConfirmVoice = z.infer<typeof ConfirmVoice>;

/**
 * His ask (`MainSessionAskFields`, its fields; `MainSessionAsk`, checked whole): his words, the files he attached (`files`, with his words or alone), his screen, the catalog version his phone draws, and the key that makes a retry ask once; `tap`: his words are what he tapped (a quick edit's label, an offer), so a redraft on them is `edit:tap` (a question's answer goes without it, under the question's own key, `questionAskKeyOf`); with his words or files, `phoneChanges`, `wroteAt` (when he wrote them, his phone's clock: words sent late, offline) and `matter` (the matter open on his screen, carried alongside words and files into Ask Life) and `continues` (the entry of an interrupted ask his Continue takes up: his new words, never a replay). `siri`: Siri handed these words over (his phone's intent, on his unlocked iPhone), so they go with a key and nothing else; they are his ask like any. Or, with
 * no words: `stop` (the ask its `key` names cancelled, or with `handed` one handed work by entry and kind stopped; refused without one), `react` (his reaction to one of Life's entries, null to take it off: kept
 * on it, one at a time, never his word for an act, and it starts no turn), `opened` (his phone's app opened on the thread, alone: Life may say its first message), `reminder` (his tap on a reminder, alone), `confirmVoice` (his "That was me" on a refused wake, alone), or nothing (foreground or composing: prepare T3 without a turn).
 */
export const MainSessionAskFields = z
  .object({
    /** Only with a "Hey Life" wake's words: he explicitly tapped Send on the preview, so no intent screening is needed. */
    byTap: z.literal(true).optional(),
    /** Only with `stop: true` and `wakeStart`: why the wake was cancelled (`spoken_cancelled` surfaces a calm thread note). */
    cancelReason: z.literal("spoken_cancelled").optional(),
    catalog: z.number().int().min(1).optional(),
    /** Only with a "Hey Life" wake's words: his request ended for good because he turned to something else, so its message card waits for his Send. */
    closed: z.literal(true).optional(),
    confirmVoice: ConfirmVoice.optional(),
    continues: z.number().int().min(1).optional(),
    files: z.array(AskFile).min(1).optional(),
    /** His tap on an answer to Life's question in a notification, under that question's key: nobody watches the chat, so its ending always owes his phone a push, and a question that no longer waits refuses it. */
    fromNotification: z.literal(true).optional(),
    /** Only with `stop: true`: stops the handed work named by entry and kind (his Undo on an under-way row). */
    handed: HandedStop.optional(),
    /** How he entered his words: typed on keyboard, dictated via speech-to-text, or heard in a live voice conversation (omitted when unknown or from another surface). */
    input: z.enum(["typed", "dictated", "live"]).optional(),
    /** Only with a "Hey Life" wake's words: some kept words after his confirmed greeting were not in a turn confirmed as his voice, so its message card waits for his Send. */
    isPartlyUnconfirmed: z.literal(true).optional(),
    key: z.string().min(1).max(200).optional(),
    matter: MatterId.optional(),
    opened: z.literal(true).optional(),
    phoneChanges: PhoneChanges.optional(),
    press: PendantPress.optional(),
    react: z
      .object({ entry: z.number().int().min(1), with: Reaction.nullable() })
      .strict()
      .optional(),
    reminder: ReminderAnswer.optional(),
    /** Only with `input: "live"`: what the voice that heard him took his words to mean. Data for Life, never his words. */
    reading: z.string().trim().min(1).max(8000).optional(),
    ringing: PhoneRinging.optional(),
    screen: MainSessionScreen.optional(),
    siri: z.literal(true).optional(),
    /** Captured audio start of a tapped or verified "Hey Life" ask (may precede `wakeStart` by pre-roll); only with `wakeStart`. Over `WAKE_TOLERANCE_MS` after it, the ask is a follow-up of that wake. */
    speechStart: z.iso
      .datetime({ offset: true })
      .transform((at) => new Date(at).toISOString())
      .optional(),
    stop: z.literal(true).optional(),
    tap: z.literal(true).optional(),
    /** The "Hey Life" wake (its phone mark's `start`) whose live words these are, sent by his tap in its bubble. */
    wakeStart: z.iso
      .datetime({ offset: true })
      .transform((at) => new Date(at).toISOString())
      .optional(),
    words: z.string().trim().min(1).max(8000).optional(),
    wroteAt: z.iso.datetime().optional(),
  })
  .strict();
export const MainSessionAsk = MainSessionAskFields.refine(
  ({ press, key, screen: _screen, ...rest }) =>
    press === undefined ||
    (key !== undefined && Object.keys(rest).length === 0),
  { message: "A press goes only with a key and optional screen." }
)
  .refine(
    (a) =>
      [isAskOf(a) || undefined, a.react, a.stop].filter((x) => x !== undefined)
        .length <= 1,
    {
      message: "`words` (or `files`), `react` and `stop` go one at a time",
    }
  )
  .refine(
    (a) =>
      isAskOf(a) ||
      !(
        a.phoneChanges !== undefined ||
        (a.wroteAt !== undefined &&
          a.wroteAt !== "" &&
          !(
            a.stop === true &&
            (a.wakeStart !== undefined || a.key !== undefined)
          )) ||
        (a.matter !== undefined && a.matter !== "") ||
        (a.continues !== undefined && a.continues !== 0)
      ),
    {
      message:
        "`phoneChanges`, `matter` and `continues` go only with `words` or `files`; `wroteAt` also with a Stop's key or wake",
    }
  )
  .refine(
    ({ key, siri, words, ...rest }) =>
      !siri ||
      (key !== undefined &&
        words !== undefined &&
        Object.values(rest).every((v: unknown) => v === undefined)),
    { message: "`siri` goes only with `words` and a key" }
  )
  .refine(
    (a) =>
      a.input === undefined ||
      (a.words !== undefined &&
        a.siri !== true &&
        a.tap !== true &&
        a.wakeStart === undefined),
    {
      message:
        "`input` goes only with `words` and not with `siri`, `tap` or `wakeStart`",
    }
  )
  .refine((a) => a.reading === undefined || a.input === "live", {
    message: '`reading` goes only with `input: "live"`',
  })
  .refine(
    (a) =>
      a.wakeStart === undefined || a.words !== undefined || a.stop === true,
    {
      message: "`wakeStart` goes only with `words` or `stop`",
    }
  )
  .refine((a) => a.opened === undefined || Object.keys(a).length === 1, {
    message: "`opened` goes alone",
  })
  .refine(
    ({ key: _key, reminder, ...rest }) =>
      reminder === undefined || Object.keys(rest).length === 0,
    { message: "`reminder` goes alone" }
  )
  .refine(
    ({ key: _key, ringing, ...rest }) =>
      ringing === undefined || Object.keys(rest).length === 0,
    { message: "`ringing` goes alone" }
  )
  .refine(
    ({ key: _key, confirmVoice, ...rest }) =>
      confirmVoice === undefined || Object.keys(rest).length === 0,
    { message: "`confirmVoice` goes alone" }
  )
  .refine((a) => a.speechStart === undefined || a.wakeStart !== undefined, {
    message: "`speechStart` goes only with `wakeStart`",
  })
  .refine(
    (a) =>
      a.byTap === undefined ||
      (a.wakeStart !== undefined && a.words !== undefined),
    { message: "`byTap` goes only with `wakeStart` and `words`" }
  )
  .refine(
    (a) =>
      a.closed === undefined ||
      (a.wakeStart !== undefined && a.words !== undefined),
    { message: "`closed` goes only with `wakeStart` and `words`" }
  )
  .refine(
    (a) =>
      a.isPartlyUnconfirmed === undefined ||
      (a.wakeStart !== undefined && a.words !== undefined),
    {
      message: "`isPartlyUnconfirmed` goes only with `wakeStart` and `words`",
    }
  )
  .refine(
    (a) =>
      a.cancelReason === undefined ||
      (a.stop === true && a.wakeStart !== undefined),
    { message: "`cancelReason` goes only with `stop` and `wakeStart`" }
  )
  .refine(
    (a) =>
      a.fromNotification === undefined ||
      (a.key !== undefined && a.words !== undefined),
    { message: "`fromNotification` goes only with `words` and a key" }
  )
  .refine(
    (a) =>
      a.handed === undefined || (a.stop === true && a.wakeStart === undefined),
    { message: "`handed` goes only with `stop` (not `wakeStart`)" }
  );
export type MainSessionAsk = z.infer<typeof MainSessionAsk>;

import { z } from "zod";

// What a push to his phone may say, the one schema Life and its voice server share: ids only (a card's or an
// appointment's push id, a kind, a level), never words, a ref, a name or a count (`Push`, what `POST /notifications`
// takes). The one exception is the Live Activity's state (`LifeActivityPush`, the owner's rulings of
// 21 Dec 2026), which only the voice server composes and the relay forwards (`RelayPush`). The words an alert shows are fixed per
// kind where it is sent (`apns-request.ts`, the voice server), and the phone writes the card's own text itself, from the
// connector.

/** A push id as it travels: 16 hex of an HMAC of a card's or an appointment's ref, under a key that never leaves the Mac. */
export const PUSH_ID = /^[0-9a-f]{16}$/;

/**
 * An Android phone's push token, as Google makes it: never hex, and never one of Apple's, which hold no colon. So the
 * token alone says whose service a push goes through.
 */
export const GOOGLE_TOKEN = /^[\w-]{10,64}:[\w-]{20,512}$/;

/** How a push interrupts him: Apple's `interruption-level` (passive: Notification Center only, no sound). */
export const PushLevel = z.enum(["passive", "active", "time-sensitive"]);

export type PushLevel = z.infer<typeof PushLevel>;

const pushId = z.string().regex(PUSH_ID);

/** An alert that names what it is about: the phone reads that from the connector and writes the notification's words. */
const alertSchemaOf = <Kind extends string>(kind: Kind) =>
  z
    .object({
      kind: z.literal(kind),
      level: PushLevel.optional(),
      pushId,
    })
    .strict();

/** An ask's words as a Live Activity shows them: the ask, a step, the answer's first line, a reason. */
const ActivityWords = z.string().min(1).max(300);
/** An instant as the phone's default JSON coding reads a `Date`: seconds since 1 January 2001. */
const ReferenceSeconds = z.number().finite();
const entryId = z.number().int().positive();
const bare = z.object({}).strict();
/** Where an ask Life took stands, as Swift's synthesized coding writes the phone's phases: one key, the case's name. */
const entryPhases = [
  z
    .object({
      answering: z
        .object({ entry: entryId, step: ActivityWords.optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      answered: z
        .object({ entry: entryId, firstLine: ActivityWords.optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      entryEnded: z
        .object({
          canContinue: z.boolean(),
          entry: entryId,
          line: ActivityWords,
        })
        .strict(),
    })
    .strict(),
] as const;

/** The phases Life pushes, of any ask. A phone-known one (`sending`, `waiting`, `ended`) is the phone's alone. */
export const EntryPhase = z.union(entryPhases);
export type EntryPhase = z.infer<typeof EntryPhase>;

/** The phases of the phone's `SpokenAskState.Phase` the Mac pushes: an ask by voice is heard before Life takes it. */
export const HeyLifePhase = z.union([
  z.object({ listening: bare }).strict(),
  z.object({ transcribing: bare }).strict(),
  ...entryPhases,
]);
export type HeyLifePhase = z.infer<typeof HeyLifePhase>;

/** A "Hey Life" ask: the phone's `SpokenAskState`. */
const HeyLifeLead = z
  .object({
    asked: ActivityWords.optional(),
    id: z.uuid(),
    joinsUntil: ReferenceSeconds,
    phase: HeyLifePhase,
    wakes: z
      .array(
        z.object({ end: ReferenceSeconds, start: ReferenceSeconds }).strict()
      )
      .min(1)
      .max(8),
  })
  .strict();

/** An ask typed in the app: the phone's `AskedState`. */
const AskedLead = z
  .object({ asked: ActivityWords.optional(), phase: EntryPhase })
  .strict();

/** The longest an agent's step or title is: a few share one 4 KB push. */
export const AGENT_WORDS_MAX = 80;
const AgentWords = z.string().min(1).max(AGENT_WORDS_MAX);

/** One agent at work, as the agents pill shows it: its provider's mark, its step, its matter and how far it is. */
export const ActivityAgent = z
  .object({
    doing: AgentWords.optional(),
    done: z.number().int().nonnegative().optional(),
    isSilent: z.boolean(),
    provider: z.string().min(1).max(40).optional(),
    title: AgentWords.optional(),
    total: z.number().int().positive().optional(),
  })
  .strict();
export type ActivityAgent = z.infer<typeof ActivityAgent>;

/** What shows beside any ask: what needs the owner now, and the agents at work. */
export const ActivityAround = z
  .object({
    /** Every agent at work; `agents` holds the first few. */
    agentCount: z.number().int().nonnegative(),
    agents: z.array(ActivityAgent).max(3),
    /** The answer has been up a while and work it handed over still runs: the agents are the news. */
    agentsLead: z.boolean(),
    needs: z.enum(["faceID"]).optional(),
  })
  .strict();
export type ActivityAround = z.infer<typeof ActivityAround>;

/**
 * What the Live Activity shows: the phone's `LifeActivityState` exactly as ActivityKit decodes its `content-state`
 * (default coding, so instants in `ReferenceSeconds`). The one push that carries words (the owner's rulings, 21 Dec
 * 2026: "privacy not an issue, ITS LITTERALLY THEIR PHONE AND DECIDED TO TALK TO IT", and 22 Dec 2026 for what he types
 * and his agents' work): his ask, Life's step, the answer's first line or the reason, and his agents' steps and titles.
 */
export const LifeActivityState = ActivityAround.extend({
  /** When the computer wrote it. */
  at: ReferenceSeconds,
  id: z.uuid(),
  lead: z.union([
    z.object({ heyLife: z.object({ state: HeyLifeLead }).strict() }).strict(),
    z.object({ asked: z.object({ state: AskedLead }).strict() }).strict(),
  ]),
}).strict();
export type LifeActivityState = z.infer<typeof LifeActivityState>;

/** A Live Activity push: start it (push-to-start), move it, or end it with its last state. */
export const LifeActivityPush = z
  .object({
    event: z.enum(["start", "update", "end"]),
    kind: z.literal("liveActivity"),
    /** Apple's: 10 for news, 5 for what may wait (agents alone, a sign of life), which costs no budget. */
    priority: z.union([z.literal(5), z.literal(10)]),
    state: LifeActivityState,
    /** Seconds since 1970 when it turns stale (ActivityKit's `stale-date`). */
    staleAt: z.number().int().positive().optional(),
    /** How long an end stays on the Lock Screen, in seconds. */
    stays: z.number().int().min(0).max(14_400).optional(),
  })
  .strict();
export type LifeActivityPush = z.infer<typeof LifeActivityPush>;

export const Push = z.discriminatedUnion("kind", [
  alertSchemaOf("requestForOwner.new"),
  alertSchemaOf("calendar.added"),
  // Incoming message notification for a chat: `pushId` is an opaque HMAC of the canonical chat ref, zero private text.
  alertSchemaOf("chat.message"),
  // A local exact alert rule matched an incoming event: its id is an opaque HMAC of the alert id, zero private text.
  alertSchemaOf("exactAlert.matched"),
  alertSchemaOf("thread.heard"),
  alertSchemaOf("thread.answered"),
  alertSchemaOf("thread.failed"),
  // A new Life for his computer is ready. No push id on purpose: a phone that doesn't know the kind reads one as a card.
  z.object({ kind: z.literal("hostUpdate.available") }).strict(),
  // His computer is being moved to another computer: opaque event kind only, zero PII.
  z.object({ kind: z.literal("hostMove.started") }).strict(),
  // Setup's own proof that a notification reaches this phone: nothing to name, nothing to open.
  z.object({ kind: z.literal("notifications.test") }).strict(),
  // An alert about nothing to name: the Pendant's audio waits for the app.
  z.object({ kind: z.literal("voice.waiting") }).strict(),
  // Background: chat notifications dismissed on another device, read, or muted. Opaque chat pushIds only.
  z
    .object({
      kind: z.literal("chat.messages.removed"),
      removed: z.array(pushId).min(1).max(100),
    })
    .strict(),
  // Background: the app reads his open requests at once (its badge follows from what it reads), or collects what is ready. Apple
  // holds a 4 KB payload, hence the cap on what one removal carries.
  z
    .object({
      kind: z.literal("requestsForOwner.removed"),
      removed: z.array(pushId).min(1).max(100),
    })
    .strict(),
  z.object({ kind: z.literal("voice.ready") }).strict(),
]);

export type Push = z.infer<typeof Push>;

/** What may go through Google: ids only, so never a Live Activity's words, and no `voice.ready`, which wakes an iPhone's sync. */
export type GooglePush = Exclude<Push, { kind: "voice.ready" }>;

export const isForGoogle = (push: RelayPush): push is GooglePush =>
  push.kind !== "liveActivity" &&
  push.kind !== "heyLife.activity" &&
  push.kind !== "voice.ready";

/**
 * What a computer on Life 0.17.0 or older pushes for a "Hey Life" ask. One relay serves every install, so it takes this
 * until none runs those: `asLifeActivity` (`apns-request.ts`) turns it into the state above.
 * shortcut: goes once every install is past 0.17.0.
 */
export const HeyLifeActivityPush = z
  .object({
    event: z.enum(["start", "update", "end"]),
    kind: z.literal("heyLife.activity"),
    staleAt: z.number().int().positive().optional(),
    state: HeyLifeLead,
  })
  .strict();
export type HeyLifeActivityPush = z.infer<typeof HeyLifeActivityPush>;

/** What the relay forwards and the APNs builder composes: an ids-only push, or the Live Activity's state. */
export const RelayPush = z.discriminatedUnion("kind", [
  LifeActivityPush,
  HeyLifeActivityPush,
  ...Push.options,
]);

export type RelayPush = z.infer<typeof RelayPush>;

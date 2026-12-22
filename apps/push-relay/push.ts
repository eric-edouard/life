import { z } from "zod";

// What a push to his phone may say, the one schema Life and its voice server share: ids only (a card's or an
// appointment's push id, a kind, a level), never words, a ref, a name or a count (`Push`, what `POST /notifications`
// takes). The one exception is the Hey Life Live Activity's state (`HeyLifeActivityPush`, the owner's ruling of
// 21 Dec 2026), which only the voice server composes and the relay forwards (`RelayPush`). The words an alert shows are fixed per
// kind where it is sent (`apns-request.ts`, the voice server), and the phone writes the card's own text itself, from the
// connector.

/** A push id as it travels: 16 hex of an HMAC of a card's or an appointment's ref, under a key that never leaves the Mac. */
export const PUSH_ID = /^[0-9a-f]{16}$/;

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

/** A Hey Life ask's words as a Live Activity shows them: the ask, a step, the answer's first line, a reason. */
const ActivityWords = z.string().min(1).max(300);
/** An instant as the phone's default JSON coding reads a `Date`: seconds since 1 January 2001. */
const ReferenceSeconds = z.number().finite();
const entryId = z.number().int().positive();
const bare = z.object({}).strict();
/**
 * The phases of the phone's `HeyLifeState.Phase` the Mac pushes, as Swift's synthesized coding writes them: one key,
 * the case's name. A phone-known end (`ended`) is the phone's alone and never travels.
 */
export const HeyLifePhase = z.union([
  z.object({ listening: bare }).strict(),
  z.object({ transcribing: bare }).strict(),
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
]);

/**
 * A Hey Life ask's Live Activity state: the phone's `HeyLifeState` exactly as ActivityKit decodes its `content-state`
 * (default coding, so instants in `ReferenceSeconds`). The one push that carries words (the owner's ruling, 21 Dec
 * 2026: "privacy not an issue, ITS LITTERALLY THEIR PHONE AND DECIDED TO TALK TO IT"): his ask, Life's step, the
 * answer's first line or the reason, only on a change of state, never his words as he speaks.
 */
export const HeyLifeActivityState = z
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

export type HeyLifeActivityState = z.infer<typeof HeyLifeActivityState>;

/** A Hey Life Live Activity push: start it (push-to-start), move it, or end it with its last state. */
export const HeyLifeActivityPush = z
  .object({
    event: z.enum(["start", "update", "end"]),
    kind: z.literal("heyLife.activity"),
    state: HeyLifeActivityState,
    /** Seconds since 1970 when it turns stale (ActivityKit's `stale-date`). */
    staleAt: z.number().int().positive().optional(),
  })
  .strict();

export type HeyLifeActivityPush = z.infer<typeof HeyLifeActivityPush>;

export const Push = z.discriminatedUnion("kind", [
  alertSchemaOf("requestForOwner.new"),
  alertSchemaOf("calendar.added"),
  // A local exact alert rule matched an incoming event: its id is an opaque HMAC of the alert id, zero private text.
  alertSchemaOf("exactAlert.matched"),
  alertSchemaOf("thread.heard"),
  alertSchemaOf("thread.answered"),
  alertSchemaOf("thread.failed"),
  // A new Life for his computer is ready. No push id on purpose: a phone that doesn't know the kind reads one as a card.
  z.object({ kind: z.literal("hostUpdate.available") }).strict(),
  // An alert about nothing to name: the Pendant's audio waits for the app.
  z.object({ kind: z.literal("voice.waiting") }).strict(),
  // Background: the app reads its inbox at once (its badge follows from what it reads), or collects what is ready. Apple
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

/** What the relay forwards and the APNs builder composes: an ids-only push, or a Hey Life Live Activity's state. */
export const RelayPush = z.discriminatedUnion("kind", [
  HeyLifeActivityPush,
  ...Push.options,
]);

export type RelayPush = z.infer<typeof RelayPush>;

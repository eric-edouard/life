import { z } from "zod";

// What a push to his phone may say, the one schema Life and its voice server share: ids only (a card's or an
// appointment's push id, a kind, a level), never words, a ref, a name or a count. The words an alert shows are fixed per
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

export const Push = z.discriminatedUnion("kind", [
  alertSchemaOf("decision.new"),
  alertSchemaOf("calendar.added"),
  // A quick suggestion Life made for a chat (on arrival or after a blocked send): its id is the chat's and newest message's.
  alertSchemaOf("chat.suggestions_ready"),
  alertSchemaOf("thread.heard"),
  alertSchemaOf("thread.answered"),
  alertSchemaOf("thread.failed"),
  // An alert about nothing to name: the Pendant's audio waits for the app.
  z.object({ kind: z.literal("voice.waiting") }).strict(),
  // Background: the app reads its inbox at once (its badge follows from what it reads), or collects what is ready. Apple
  // holds a 4 KB payload, hence the cap on what one removal carries.
  z
    .object({
      kind: z.literal("decisions.removed"),
      removed: z.array(pushId).min(1).max(100),
    })
    .strict(),
  z.object({ kind: z.literal("voice.ready") }).strict(),
]);

export type Push = z.infer<typeof Push>;

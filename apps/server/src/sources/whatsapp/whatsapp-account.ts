import { z } from "zod";

// Moving WhatsApp on Windows from its text-only link to the bridge. Setup's page reads `WhatsappSetup` from
// `GET /whatsapp` and posts `WhatsappAccountAnswer` to `POST /whatsapp/account`.

/** The one question of the move: "Are your saved WhatsApp chats from this account?", with the bridge's `number`. */
export interface WhatsappAccountQuestion {
  /** The account just linked, as `+<digits>`. */
  number: string;
}

/** What `GET /whatsapp` answers. */
export interface WhatsappSetup {
  /** Asked while nothing proves the linked account is the saved chats' own; gone once answered or proven. */
  account?: WhatsappAccountQuestion;
  /** The old text-only link: `idle` when there is none. Nothing links it anew: Messaging links the bridge. */
  state: string;
}

/**
 * His answer, naming the number he was shown. `same`: true stands as the proof; false signs that account out of the
 * bridge and leaves the archive untouched, so the network's row asks for a sign-in again. 204 done; 409 the question
 * changed or Life can't take it yet (ask again); 502 the sign-out failed and the question stays.
 */
export const WhatsappAccountAnswer = z.strictObject({
  number: z.string().regex(/^\+\d+$/u),
  same: z.boolean(),
});

import { z } from "zod";

import { ContextMarkdown } from "./fields";

// A matter's id and direction. Events and their projection live in records/matter-event.ts.

/** A matter's goal in words: one line, where it is going (Life's draft or his word). */
export const GoalText = z.string().trim().min(1).max(200);

const ANSWER_WORDS = new Set([
  "agreed",
  "all right",
  "allez",
  "alright",
  "approve",
  "approved",
  "bon",
  "c'est bon",
  "cest bon",
  "compris",
  "confirmed",
  "correct",
  "d'accord",
  "dac",
  "daccord",
  "do it",
  "done",
  "entendu",
  "exact",
  "fais le",
  "fais-le",
  "fine",
  "go",
  "go ahead",
  "go for it",
  "got it",
  "k",
  "kk",
  "merci",
  "nah",
  "no",
  "non",
  "nope",
  "ok",
  "okay",
  "ouais",
  "oui",
  "parfait",
  "please",
  "please do",
  "proceed",
  "right",
  "send",
  "send it",
  "sounds good",
  "sure",
  "thank you",
  "thanks",
  "tres bien",
  "très bien",
  "true",
  "understood",
  "vas y",
  "vas-y",
  "ya",
  "yeah",
  "yep",
  "yes",
  "yes please",
  "yup",
]);
const EDGE_NOISE =
  /^[\s"'“”‘’()[\].,!?;:…👍👌✅🙏-]+|[\s"'“”‘’()[\].,!?;:…👍👌✅🙏-]+$/gu;

/**
 * Whether `text` is a bare confirmation, acknowledgement, or answer word (e.g. "Yes", "Oui!", "OK", "Go ahead.")
 * that must never become a matter's title or goal on its own. Pure.
 */
export const isAnswerWord = (text: string): boolean => {
  const normalized = text
    .replaceAll("’", "'")
    .replace(EDGE_NOISE, "")
    .replaceAll(/\s+/g, " ")
    .toLowerCase();
  return normalized.length === 0 || ANSWER_WORDS.has(normalized);
};

/**
 * What a next step is: `do` (nothing blocks it: it can be done now), `wait_event` (something must arrive: a message, a
 * mail, a delivery, a date), `wait_owner` (something only he does: a call, a visit, a payment by his hand). The fourth
 * kind, `wait_owner_request` (an open request he has not answered), is worked out when read (`nextStepNow`), never stored.
 */
export const NextStepKind = z.enum(["do", "wait_event", "wait_owner"]);

/**
 * A matter's next step, Life's draft or his word: one line saying what moves it now, its kind, for a wait what it waits
 * on, and its `context` (Markdown, as a card's: its `life:` links checked before it is written; Life's drafts from
 * `memory-matter-directions.v4` on).
 */
export const NextStep = z
  .object({
    context: ContextMarkdown.optional(),
    kind: NextStepKind,
    /** The model's mark that this step is his payment (a bill, a transfer, a debt), in whatever language `text` is. */
    pays: z.literal(true).optional(),
    text: z.string().trim().min(1).max(200),
    waitsOn: z.string().trim().min(1).max(120).optional(),
  })
  .strict()
  .refine((n) => n.kind === "do" || n.waitsOn, "a wait says what it waits on");

export type NextStep = z.infer<typeof NextStep>;

/**
 * What pins something to a matter: all of its steps' ids (a re-group finds it by them) and, beside them, its id when
 * written (from 21 Nov 2026; older lines lack it), which settles a tie between matters holding the same steps.
 */
export const PINNED = {
  matter: z.string().min(1).optional(),
  steps: z.array(z.string().min(1)).min(1),
};

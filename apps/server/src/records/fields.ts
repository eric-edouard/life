import { z } from "zod";

import { Engine } from "../core/engine";

// The field shapes the records share: slugs, dates, ids, importance.

export const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lowercase-slug");

export const isoDate = z.iso.date();

/** `--MM-DD`, or `YYYY-MM-DD` when the year is known. */
export const Birthday = z
  .string()
  .regex(/^(--|\d{4}-)\d{2}-\d{2}$/)
  .refine((b) => isoDate.safeParse(b.replace("--", "2000-")).success);

/** Whether two birthdays are the same day: month and day equal, and the years too when both are known. */
export const isSameBirthday = (a: string, b: string) =>
  a.slice(-5) === b.slice(-5) &&
  (a.startsWith("--") || b.startsWith("--") || a.slice(0, 4) === b.slice(0, 4));

export const isoDateTime = z.iso.datetime({ offset: true });

/** A context in Markdown, as an asker or he writes it: a card's, his next step's (`contextProblemOf` checks its `life:` links). */
export const ContextMarkdown = z.string().max(20_000);

export const Importance = z.int().min(0).max(3);

/** A unit id anywhere in a text (global: `text.match(UNIT_ID)` lists them). */
export const UNIT_ID = /unit_[0-9a-f]{12}/g;
export const UnitId = z.string().regex(new RegExp(`^${UNIT_ID.source}$`));

/** 16 hex of SHA-256 over a unit's content. */
export const ContentHash = z.string().regex(/^[0-9a-f]{16}$/);

/** What a subject ref starts with: its three kinds. */
export const SUBJECT_PREFIX = /^(?:person|project|area):/;

/** person:<slug>, project:<slug> or area:<slug> (design §3.2). */
export const SubjectRef = z
  .string()
  .regex(/^(?:person:(?:inf_|con_)?|(?:project|area):(?:inf_)?)[a-z0-9-]+$/);

export const EpisodeId = z.string().regex(/^ep_[0-9a-f]{12}$/);

/** One of his instructions (`memory/matters/instructions.ts`). */
export const InstructionId = z.string().regex(/^ins_[0-9a-f]{12}$/);

export const PersonRef = z.string().regex(/^person:(?:inf_|con_)?[a-z0-9-]+$/);

/** Who made a model's output: engine and model (switching engines re-runs nothing), the prompt version, the run. */
export const MadeBy = z
  .object({
    engine: Engine.default("claude"),
    model: z.string(),
    prompt: z.string(),
    run: z.string(),
  })
  .strict();

export type MadeBy = z.infer<typeof MadeBy>;

/** The most characters a kept quote holds. */
export const QUOTE_CHARS = 200;
/** Words found verbatim in a message a model call was shown (`foundQuotes`), with that message's time. */
export const FoundQuote = z
  .object({ at: isoDateTime, text: z.string().min(1).max(QUOTE_CHARS) })
  .strict();
export type FoundQuote = z.infer<typeof FoundQuote>;

/**
 * A stored record read back: undefined when absent or in an older version (then it is due); its data in the current
 * shape. Any other shape (a newer or unknown version, a current version that fails) throws: a write or a migration is
 * wrong, never silently read as none.
 */
export const storedRecordOf = <
  T extends z.ZodObject<{ schemaVersion: z.ZodLiteral<number> }>,
>(
  record: T,
  value: unknown
): z.infer<T> | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const parsed = record.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  const version = z.object({ schemaVersion: z.number() }).safeParse(value)
    .data?.schemaVersion;
  if (version !== undefined && version < record.shape.schemaVersion.value) {
    return undefined;
  }
  throw new Error(`an unknown stored shape: ${parsed.error.message}`);
};

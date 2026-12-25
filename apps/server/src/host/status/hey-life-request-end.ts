import { z } from "zod";

import { begin, readsOf } from "../../memory/runs/run";

// Where a "Hey Life" request ends and whether it is a genuine request (`read_hey_life_request_end`): the provider he
// chose reads the words heard since the wake and classifies `"request"` (with the last line still for Life),
// `"cancelled"` (the speaker explicitly called it off), or `"no_request"` (accidental wake with no real ask).
// Used both live while his phone listens and once at final dispatch before waking the main session. Fails open
// (`{ intent: null, last: null }`) on any error, refusal, timeout or malformed reply so real requests are never lost.
//
// Privacy: the lines, as text, go to the AI provider Life already uses (SECURITY.md, "What leaves the Mac"). They may
// hold words of people nearby. Life keeps and logs none of them. Off with Hey Life itself.

export const REQUEST_END_PROMPT = "hey-life-request-end.v2";
/** Past this his phone goes by the quiet alone, and final screening fails open to `"request"`. */
const LIMIT_MS = 3000;
/** More than an ask can hold: 2 minutes of speech, a line for each second or so. */
const MAX_LINES = 200;
const MAX_CHARS = 6000;

export type HeyLifeIntent = "request" | "cancelled" | "no_request";

export interface HeyLifeRequestEndResult {
  intent?: HeyLifeIntent;
  last: number | null;
}

export const HeyLifeLines = z
  .array(z.string().trim().min(1))
  .min(1)
  .max(MAX_LINES)
  .refine((lines) => lines.join("").length <= MAX_CHARS, {
    message: `at most ${MAX_CHARS} characters`,
  });

const EMPTY_RESULT: HeyLifeRequestEndResult = { last: null };

/** Parses the model's reply into a validated `{ intent, last }`, or `{ last: null }` on any invalid shape. */
const parseReply = (reply: unknown, count: number): HeyLifeRequestEndResult => {
  const intentReply = z
    .discriminatedUnion("intent", [
      z.object({
        intent: z.literal("request"),
        last: z.int().min(1).max(count),
      }),
      z.object({ intent: z.literal("cancelled") }),
      z.object({ intent: z.literal("no_request") }),
    ])
    .safeParse(reply);
  if (intentReply.success) {
    return intentReply.data.intent === "request"
      ? { intent: "request", last: intentReply.data.last }
      : { intent: intentReply.data.intent, last: null };
  }
  const legacyLast = z
    .object({ last: z.int().min(1).max(count) })
    .safeParse(reply).data?.last;
  return legacyLast === undefined
    ? EMPTY_RESULT
    : { intent: "request", last: legacyLast };
};

async function askRequestEnd(
  lines: readonly string[]
): Promise<HeyLifeRequestEndResult> {
  const run = await begin(
    "hey-life-request-end",
    "instant",
    { prompt: REQUEST_END_PROMPT },
    undefined,
    { ephemeral: true }
  );
  let result: HeyLifeRequestEndResult = EMPTY_RESULT;
  try {
    const reply = await run.ask({
      dir: run.dir,
      input: { lines: lines.map((text, i) => ({ line: i + 1, text })) },
      prompt: REQUEST_END_PROMPT,
      reads: readsOf([{ source: "voice", unit: "live" }]),
      timeoutMs: LIMIT_MS,
    });
    result = parseReply(reply, lines.length);
  } catch {
    // Its `model.run` line says what failed: here it is no answer.
  }
  run.end({
    ...(result.intent !== undefined ? { intent: result.intent } : {}),
    lines: lines.length,
    ok: result.intent === undefined ? 0 : 1,
  });
  return result;
}

/**
 * Classifies `lines` (counted from 1) on the instant tier: `"request"` with `last` (1..N), `"cancelled"`,
 * `"no_request"`, or `{ last: null }` (no answer on failure, limit, >3 s, or junk — callers fail open).
 */
export async function readHeyLifeRequestEnd(
  lines: readonly string[]
): Promise<HeyLifeRequestEndResult> {
  const clean = lines.map((l) => l.trim()).filter((l) => l.length > 0);
  if (clean.length === 0) {
    return EMPTY_RESULT;
  }
  const trimmed =
    clean.join("").length > MAX_CHARS
      ? [clean.join(" ").slice(0, MAX_CHARS)]
      : clean.slice(0, MAX_LINES);
  // The call has the same limit and sends nothing after it. A step before it (finding hosts, checking a program) may
  // still be waited on: callers are answered on time.
  const late = Promise.withResolvers<HeyLifeRequestEndResult>();
  const timer = setTimeout(() => late.resolve(EMPTY_RESULT), LIMIT_MS);
  try {
    return await Promise.race([
      askRequestEnd(trimmed).catch(() => EMPTY_RESULT),
      late.promise,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

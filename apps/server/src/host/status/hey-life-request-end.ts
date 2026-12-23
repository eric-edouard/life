import { z } from "zod";

import { begin, readsOf } from "../../memory/runs/run";

// Where a "Hey Life" request ends (`read_hey_life_request_end`): the provider he chose reads the live words heard since
// the wake and names the last line still for Life; for a follow-up, line 1 is the request it adds to. His phone asks
// while it listens, and decides; this sends nothing.
//
// Privacy: the lines, as text, go to the AI provider Life already uses (SECURITY.md, "What leaves the Mac"). They may
// hold words of people nearby. Life keeps and logs none of them. Off with Hey Life itself.

export const REQUEST_END_PROMPT = "hey-life-request-end.v1";
/** Past this his phone goes by the quiet alone. */
const LIMIT_MS = 3000;
/** More than an ask can hold: 2 minutes of speech, a line for each second or so. */
const MAX_LINES = 200;
const MAX_CHARS = 6000;

export const HeyLifeLines = z
  .array(z.string().trim().min(1))
  .min(1)
  .max(MAX_LINES)
  .refine((lines) => lines.join("").length <= MAX_CHARS, {
    message: `at most ${MAX_CHARS} characters`,
  });

/** The model's reply as a line's number, or null when it names none of the `count` lines. */
const lastOf = (reply: unknown, count: number) =>
  z.object({ last: z.int().min(1).max(count) }).safeParse(reply).data?.last ??
  null;

async function askRequestEnd(lines: readonly string[]) {
  const run = await begin(
    "hey-life-request-end",
    "instant",
    { prompt: REQUEST_END_PROMPT },
    undefined,
    { ephemeral: true }
  );
  let last: number | null = null;
  try {
    const reply = await run.ask({
      dir: run.dir,
      input: { lines: lines.map((text, i) => ({ line: i + 1, text })) },
      prompt: REQUEST_END_PROMPT,
      reads: readsOf([{ source: "voice", unit: "live" }]),
      timeoutMs: LIMIT_MS,
    });
    last = lastOf(reply, lines.length);
  } catch {
    // Its `model.run` line says what failed: here it is no answer.
  }
  run.end({ lines: lines.length, ok: last === null ? 0 : 1 });
  return last;
}

/** The last of `lines` still said to Life, counted from 1; null for no answer (a failure, a limit, over 3 s, junk). */
export async function readHeyLifeRequestEnd(
  lines: readonly string[]
): Promise<{ last: number | null }> {
  // The call has the same limit and sends nothing after it. A step before it (finding hosts, checking a program) may
  // still be waited on: his phone is answered on time.
  const late = Promise.withResolvers<null>();
  const timer = setTimeout(() => late.resolve(null), LIMIT_MS);
  try {
    return {
      last: await Promise.race([
        askRequestEnd(lines).catch(() => null),
        late.promise,
      ]),
    };
  } finally {
    clearTimeout(timer);
  }
}

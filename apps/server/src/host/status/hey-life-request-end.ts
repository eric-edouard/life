import { z } from "zod";

import { clock } from "../../core/clock";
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
/** Short-TTL in-memory cache for definite intent results so live preview checks and final dispatch coalesce cleanly. */
const CACHE_TTL_MS = 15_000;
const CACHE_MAX = 32;
/** More than an ask can hold: 2 minutes of speech, a line for each second or so. */
const MAX_LINES = 200;
const MAX_CHARS = 6000;

interface CachedResult {
  at: number;
  result: HeyLifeRequestEndResult;
}

const exactCache = new Map<string, CachedResult>();
const exactInFlight = new Map<string, Promise<HeyLifeRequestEndResult>>();
const singleLineCache = new Map<
  string,
  { at: number; intent: HeyLifeIntent }
>();
const singleLineInFlight = new Map<string, Promise<HeyLifeRequestEndResult>>();

const normalizeLine = (line: string) =>
  line.trim().toLowerCase().replaceAll(/\s+/g, " ");

const normalizeJoined = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]+/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();

const putBounded = <K, V>(map: Map<K, V>, key: K, value: V) => {
  map.delete(key);
  map.set(key, value);
  while (map.size > CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
};

export const clearHeyLifeRequestEndCache = () => {
  exactCache.clear();
  exactInFlight.clear();
  singleLineCache.clear();
  singleLineInFlight.clear();
};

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
  return EMPTY_RESULT;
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
export function readHeyLifeRequestEnd(
  lines: readonly string[]
): Promise<HeyLifeRequestEndResult> {
  const clean = lines.map((l) => l.trim()).filter((l) => l.length > 0);
  if (clean.length === 0) {
    return Promise.resolve(EMPTY_RESULT);
  }
  const trimmed =
    clean.join("").length > MAX_CHARS
      ? [clean.join(" ").slice(0, MAX_CHARS)]
      : clean.slice(0, MAX_LINES);
  const now = clock().getTime();
  const exactKey = trimmed.map(normalizeLine).join("\n");
  const exactHit = exactCache.get(exactKey);
  if (exactHit !== undefined && now - exactHit.at < CACHE_TTL_MS) {
    return Promise.resolve(exactHit.result);
  }
  const joinedKey = normalizeJoined(trimmed.join(" "));
  if (trimmed.length === 1 && joinedKey !== "") {
    const singleHit = singleLineCache.get(joinedKey);
    if (singleHit !== undefined && now - singleHit.at < CACHE_TTL_MS) {
      return Promise.resolve({
        intent: singleHit.intent,
        last: singleHit.intent === "request" ? 1 : null,
      });
    }
  }
  const pendingExact = exactInFlight.get(exactKey);
  if (pendingExact !== undefined) {
    return pendingExact;
  }
  if (trimmed.length === 1 && joinedKey !== "") {
    const pendingSingle = singleLineInFlight.get(joinedKey);
    if (pendingSingle !== undefined) {
      return pendingSingle;
    }
  }
  // The call has the same limit and sends nothing after it. A step before it (finding hosts, checking a program) may
  // still be waited on: callers are answered on time.
  let runPromise: Promise<HeyLifeRequestEndResult> | undefined;
  runPromise = (async (): Promise<HeyLifeRequestEndResult> => {
    const late = Promise.withResolvers<HeyLifeRequestEndResult>();
    const timer = setTimeout(() => late.resolve(EMPTY_RESULT), LIMIT_MS);
    try {
      const result = await Promise.race([
        askRequestEnd(trimmed).catch(() => EMPTY_RESULT),
        late.promise,
      ]);
      if (result.intent !== undefined) {
        const storedAt = clock().getTime();
        putBounded(exactCache, exactKey, { at: storedAt, result });
        if (
          joinedKey !== "" &&
          (result.intent !== "request" || result.last === trimmed.length)
        ) {
          putBounded(singleLineCache, joinedKey, {
            at: storedAt,
            intent: result.intent,
          });
        }
      }
      return result;
    } finally {
      clearTimeout(timer);
      if (exactInFlight.get(exactKey) === runPromise) {
        exactInFlight.delete(exactKey);
      }
      if (
        trimmed.length === 1 &&
        joinedKey !== "" &&
        singleLineInFlight.get(joinedKey) === runPromise
      ) {
        singleLineInFlight.delete(joinedKey);
      }
    }
  })();
  exactInFlight.set(exactKey, runPromise);
  if (trimmed.length === 1 && joinedKey !== "") {
    singleLineInFlight.set(joinedKey, runPromise);
  }
  return runPromise;
}

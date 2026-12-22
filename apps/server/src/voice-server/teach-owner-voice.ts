import { existsSync } from "node:fs";

import { z } from "zod";

import { DAY, SECOND } from "../core/clock";
import { call, writeVoiceServer } from "./voice-server-call";
import type { Store } from "./voice-store";
import { readStore, storeFiles } from "./voice-store";
import { dbOf } from "./voice-store-db";
import { LIVE } from "./voice-turns";

// Teaching Life the owner's voice from the computer's setup, through the pendant: whether Life knows it, the turns said
// since the page opened, the clip he plays and his yes. Life picks nothing: he listens and says whose voice it is.

/** How far behind this computer's clock the phone's may run and still have its sentence found. */
const PHONE_CLOCK_BEHIND_MS = 5 * SECOND;
/** The exact lookup's own bound (`POST /owner-voice/candidates`). */
const MAX_EXACT_TURNS = 50;

const REASONS = [
  "too_short",
  "overlap",
  "media",
  "someone_else",
  "quiet",
  "no_audio",
  "answered",
  "model_unavailable",
  "identity_unavailable",
] as const;

export const OwnerVoice = z.object({
  state: z.enum(["ready", "needed", "unavailable", "retry", "busy"]),
});
/** Whether Life knows the owner's voice, or `down` when the voice server gives no answer. */
type OwnerVoiceState = z.infer<typeof OwnerVoice>["state"] | "down";

const Turn = z.object({ jobId: z.string(), turnIndex: z.number() });
export const OwnerVoiceTurns = z.object({
  candidates: z.array(
    Turn.extend({
      end: z.number(),
      start: z.number(),
      words: z.array(z.object({ text: z.string() })),
    })
  ),
  unavailable: z.array(Turn.extend({ reason: z.enum(REASONS) })).optional(),
});
export const OwnerVoiceClip = z.object({ wav: z.string() });
export const OwnerVoiceConfirmed = z.object({
  reason: z.enum(REASONS).nullable(),
  state: z.enum(["added", "refused"]),
});

export async function readOwnerVoiceState(): Promise<{
  state: OwnerVoiceState;
}> {
  try {
    const answer = await call("/owner-voice", { timeoutS: 10 });
    return { state: OwnerVoice.parse(answer).state };
  } catch {
    return { state: "down" };
  }
}

/**
 * The newest turns said since `since`, newest first. A turn that began up to `PHONE_CLOCK_BEHIND_MS` earlier counts only
 * if it ended after `since`, so one wholly from before the page opened never does.
 */
export function turnsSaidSince(store: Store, since: number) {
  return (
    dbOf(store)
      .query<
        {
          end_at: string | null;
          job_id: string;
          start_at: string;
          turn_index: number;
        },
        [string]
      >(
        `select t.job_id, t.turn_index, t.start_at, t.end_at from turns t
          join conversations c on c.id = t.conversation_id where ${LIVE} and t.start_at >= ?`
      )
      // A day wider than asked: the stored text only narrows the scan, the instants below decide.
      .all(new Date(since - DAY).toISOString())
      .map((t) => ({
        end: Date.parse(t.end_at ?? t.start_at),
        jobId: t.job_id,
        start: Date.parse(t.start_at),
        turnIndex: t.turn_index,
      }))
      .filter(
        (t) =>
          t.start >= since ||
          (t.start >= since - PHONE_CLOCK_BEHIND_MS && t.end > since)
      )
      .sort((a, b) => b.start - a.start || b.turnIndex - a.turnIndex)
      .slice(0, MAX_EXACT_TURNS)
      .map(({ jobId, turnIndex }) => ({ jobId, turnIndex }))
  );
}

const readTurnsSaidSince = (since: number, dir?: string) => {
  if (!existsSync(storeFiles(dir).file)) {
    return [];
  }
  const store = readStore(dir);
  try {
    return turnsSaidSince(store, since);
  } finally {
    store.close();
  }
};

/**
 * What was heard since `since`: the turns he can play (`candidates`, newest first), those that cannot teach a voice and why
 * (`unavailable`), and how many the voice server has not judged yet (`checking`). No turn at all means nothing arrived.
 */
export async function findOwnerVoiceTurns(since: number, dir?: string) {
  const none = { candidates: [], checking: 0, unavailable: [] };
  const { state } = await readOwnerVoiceState();
  // Any other state can still learn one: a computer that only recognizes voices says `unavailable` until it knows his.
  if (state === "ready" || state === "down") {
    return { ...none, state };
  }
  const turns = readTurnsSaidSince(since, dir);
  if (turns.length === 0) {
    return { ...none, state };
  }
  const { candidates, unavailable = [] } = OwnerVoiceTurns.parse(
    await call("/owner-voice/candidates", {
      body: { exact: true, turns },
      timeoutS: 30,
    })
  );
  return {
    candidates: candidates.map(({ end, jobId, start, turnIndex, words }) => ({
      end,
      jobId,
      start,
      text: words.map((w) => w.text.trim()).join(" "),
      turnIndex,
    })),
    checking: turns.length - candidates.length - unavailable.length,
    state,
    unavailable,
  };
}

/** The clip of one offered turn as the voice server cuts it, a WAV in base64. */
export const readOwnerVoiceClip = async (jobId: string, turnIndex: number) =>
  OwnerVoiceClip.parse(
    await call(
      `/owner-voice/clip?jobId=${encodeURIComponent(jobId)}&turnIndex=${turnIndex}`,
      { timeoutS: 15 }
    )
  );

/** His "That's me" on a turn he played: the one write here, refused with a reason when the turn can no longer teach his voice. */
export const confirmOwnerVoice = async (turn: {
  end: number;
  jobId: string;
  start: number;
  turnIndex: number;
}) =>
  OwnerVoiceConfirmed.parse(
    await writeVoiceServer({
      body: turn,
      method: "POST",
      path: "/owner-voice/confirm",
      timeoutS: 30,
    })
  );

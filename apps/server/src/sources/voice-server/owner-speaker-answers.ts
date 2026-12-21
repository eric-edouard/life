import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { parseTurnRef } from "./voice-turns";

// Host-side record of turns and recordings the owner answered or confirmed as a speaker.
// Used by the wake hearing (`host/watcher/hear-wake-words.ts`) so an owner confirmation never
// releases a held or unasked wake span, while automatic voice recognition still can.

export const OWNER_SPEAKER_ANSWERS = join(
  LIFE_STATE_DIR,
  "watch",
  "owner-speaker-answers.jsonl"
);

const OwnerSpeakerAnswerSchema = z.object({
  at: z.string(),
  jobId: z.string().min(1),
  turnIndex: z.number().int().min(0).optional(),
});
type OwnerSpeakerAnswerRecord = z.infer<typeof OwnerSpeakerAnswerSchema>;

let cached:
  | {
      jobs: Set<string>;
      mtimeMs: number;
      path: string;
      size: number;
      turns: Set<string>;
    }
  | undefined;

const readAnswered = (file = OWNER_SPEAKER_ANSWERS) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) {
    cached = undefined;
    return { jobs: new Set<string>(), turns: new Set<string>() };
  }
  if (
    cached &&
    cached.path === file &&
    cached.size === stat.size &&
    cached.mtimeMs === stat.mtimeMs
  ) {
    return cached;
  }
  const jobs = new Set<string>();
  const turns = new Set<string>();
  const text = readFileSync(file, "utf-8");
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = OwnerSpeakerAnswerSchema.safeParse(JSON.parse(line));
      if (!parsed.success) {
        continue;
      }
      if (parsed.data.turnIndex !== undefined) {
        turns.add(`${parsed.data.jobId}:${parsed.data.turnIndex}`);
      } else {
        jobs.add(parsed.data.jobId);
      }
    } catch {
      // Ignore a partial trailing line rather than blocking wake hearing.
    }
  }
  cached = { jobs, mtimeMs: stat.mtimeMs, path: file, size: stat.size, turns };
  return cached;
};

/**
 * Records that the owner answered or confirmed speaker identity for `jobId` (whole recording when
 * `turnIndex` is omitted, or that specific turn). Cross-process safe via O_APPEND JSONL.
 */
export function recordOwnerSpeakerAnswer(
  jobId: string,
  turnIndex?: number,
  now = clock().getTime(),
  file = OWNER_SPEAKER_ANSWERS
): void {
  if (!jobId) {
    return;
  }
  const record: OwnerSpeakerAnswerRecord = {
    at: new Date(now).toISOString(),
    jobId,
    ...(typeof turnIndex === "number" &&
    Number.isInteger(turnIndex) &&
    turnIndex >= 0
      ? { turnIndex }
      : {}),
  };
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  cached = undefined;
}

/** Whether the owner manually answered or confirmed speaker identity for this turn ref (`<job>:<turn>@<at>`). */
export function isOwnerAnsweredTurn(
  ref: string,
  file = OWNER_SPEAKER_ANSWERS
): boolean {
  const parsed = parseTurnRef(ref);
  if (!parsed) {
    return false;
  }
  const { jobs, turns } = readAnswered(file);
  return (
    jobs.has(parsed.jobId) || turns.has(`${parsed.jobId}:${parsed.turnIndex}`)
  );
}

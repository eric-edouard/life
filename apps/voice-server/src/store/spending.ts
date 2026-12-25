import type { Db } from "@voice/db";
import { intelligenceRuns } from "@voice/db/schema";
import { voiceNoteHearings } from "@voice/db/schema/voice-note-hearings";
import {
  and,
  count,
  gte,
  inArray,
  isNotNull,
  lt,
  notInArray,
} from "drizzle-orm";

export function voiceNoteSpending(db: Db, from: Date, to: Date) {
  return db
    .select({
      billableSeconds: voiceNoteHearings.billableSeconds,
      doneAt: voiceNoteHearings.doneAt,
      route: voiceNoteHearings.route,
      seconds: voiceNoteHearings.seconds,
    })
    .from(voiceNoteHearings)
    .where(
      and(
        isNotNull(voiceNoteHearings.doneAt),
        gte(voiceNoteHearings.doneAt, from),
        lt(voiceNoteHearings.doneAt, to)
      )
    )
    .all();
}

export function modelSpending(db: Db, from: Date, to: Date) {
  return db
    .select({
      at: intelligenceRuns.createdAt,
      inputTokens: intelligenceRuns.inputTokens,
      latencyMs: intelligenceRuns.latencyMs,
      model: intelligenceRuns.model,
      outputTokens: intelligenceRuns.outputTokens,
      provider: intelligenceRuns.provider,
      raw: intelligenceRuns.raw,
    })
    .from(intelligenceRuns)
    .where(
      and(
        gte(intelligenceRuns.createdAt, from),
        lt(intelligenceRuns.createdAt, to),
        // Settled, and on his plans through the Mac (the paid APIs' runs are older, and none runs now).
        notInArray(intelligenceRuns.state, [...PENDING_RUNS]),
        inArray(intelligenceRuns.provider, MAC_PROVIDERS)
      )
    )
    .all();
}

export function unsettledModels(db: Db, from: Date, to: Date) {
  return db
    .select({ n: count() })
    .from(intelligenceRuns)
    .where(
      and(
        gte(intelligenceRuns.createdAt, from),
        lt(intelligenceRuns.createdAt, to),
        inArray(intelligenceRuns.state, PENDING_RUNS),
        inArray(intelligenceRuns.provider, MAC_PROVIDERS)
      )
    )
    .get();
}

export const PENDING_RUNS = ["running", "waiting"] as const;

export const MAC_PROVIDERS = ["claude-code", "codex", "openrouter"] as const;

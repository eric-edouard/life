import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { readProviderTurnTimes } from "../../agent-service-reads/thread-reads";
import { cached } from "../../core/cached";
import { clock, DAY } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { readLedgerAsksSince } from "../../memory/ledger/ledger-store";
import type { LedgerEntry } from "../../records/ledger-entry";
import { readVoiceServerStatus } from "../../voice-server/voice-server-status";
import {
  isVoiceRefusalAsk,
  parseTurnRef,
  voiceRefusalTurnRefsOf,
  withVoiceTurnLookup,
} from "../../voice-server/voice-turns";
import { safe } from "../health/safe-read";

// Deterministic Hey Life readiness and missed-wake recovery read for his phone (`read_hey_life_readiness`).
// Purely local, read-only, no model call, no telemetry: IDs, counts and times only, never words.

export const MISSED_WAKE_DAYS = 30;
export const READINESS_WAKE_DAYS = 7;

/** Two phone-stamped wake starts within 1 s identify the same "Hey Life" wake. */
const WAKE_DEDUPE_MS = 1000;

export interface MissedWakeTurn {
  at: string;
  jobId: string;
  turnIndex: number;
}

export type HeyLifeReadiness = {
  missedWakeTurns: MissedWakeTurn[];
  observedAt: string;
  provider: {
    lastAnswerAt: string | null;
    lastFailureAt: string | null;
  };
  voiceServerReachable: boolean;
  wakes: {
    refusedForVoice: number;
    verified: number;
    windowDays: number;
  };
};

const askAtMsOf = (a: LedgerEntry): number =>
  Date.parse(a.instruction?.at ?? a.at);

const wakeStartMsOf = (a: LedgerEntry): number | undefined => {
  if (typeof a.after.wakeStart !== "string") {
    return undefined;
  }
  const ms = Date.parse(a.after.wakeStart);
  return Number.isFinite(ms) ? ms : undefined;
};

const matchesAnyWake = (
  seen: readonly number[],
  wakeMs: number | undefined
): boolean =>
  wakeMs !== undefined &&
  seen.some((ms) => Math.abs(ms - wakeMs) <= WAKE_DEDUPE_MS);

const isVerifiedOwnerWake = (a: LedgerEntry): boolean =>
  a.kind === "ask" &&
  a.via === "watch" &&
  a.after.agent === AGENT_SERVICE_ID &&
  a.after.confidence === "high" &&
  a.after.markedWakeEnd === undefined &&
  a.after.trigger === undefined &&
  a.after.to === undefined;

const isOrdinaryVoiceRefusal = (a: LedgerEntry): boolean =>
  a.after.agent === AGENT_SERVICE_ID &&
  a.after.markedWakeEnd === undefined &&
  isVoiceRefusalAsk(a);

const isSilentVoiceUnknownEnd = (a: LedgerEntry): boolean =>
  a.after.agent === AGENT_SERVICE_ID &&
  a.after.markedWakeEnd === "voiceUnknown" &&
  isVoiceRefusalAsk(a);

const turnKeysOfAsk = (a: LedgerEntry): string[] => {
  const keys = new Set<string>();
  if (typeof a.instruction?.ref === "string") {
    const first = parseTurnRef(a.instruction.ref);
    if (first) {
      keys.add(`${first.jobId}:${first.turnIndex}`);
    }
  }
  if (Array.isArray(a.after.turnRefs)) {
    for (const ref of a.after.turnRefs) {
      if (typeof ref !== "string") {
        continue;
      }
      const parsed = parseTurnRef(ref);
      if (parsed) {
        keys.add(`${parsed.jobId}:${parsed.turnIndex}`);
      }
    }
  }
  return [...keys];
};

const dedupeByWakeStart = (asks: readonly LedgerEntry[]): LedgerEntry[] => {
  const out: LedgerEntry[] = [];
  const seenWakes: number[] = [];
  const seenIds = new Set<string>();
  for (const a of asks) {
    if (seenIds.has(a.id)) {
      continue;
    }
    const wakeMs = wakeStartMsOf(a);
    if (matchesAnyWake(seenWakes, wakeMs)) {
      continue;
    }
    seenIds.add(a.id);
    if (wakeMs !== undefined) {
      seenWakes.push(wakeMs);
    }
    out.push(a);
  }
  return out;
};

/**
 * Classifies spoken wake asks within `[sinceMs, nowMs]` into verified owner wakes and non-superseded voice
 * refusals (ordinary refusals + `voiceUnknown` marked-wake ends), dropping continuations, presses and superseded
 * ends and deduplicating by wake start.
 */
function classifyWakeAsks(
  asks: readonly LedgerEntry[],
  sinceMs: number
): { missed: LedgerEntry[]; verified: LedgerEntry[] } {
  const inWindow = asks.filter((a) => {
    const ms = askAtMsOf(a);
    // One released by his "That was me" is still a voice Life missed: its refusal is what counts.
    return (
      a.after.ownerConfirmed !== true && Number.isFinite(ms) && ms >= sinceMs
    );
  });

  // Any non-marked-end watch ask's turns supersede a historical silent marked-wake end on the same recording.
  const ordinaryTurnKeys = new Set<string>();
  for (const a of inWindow) {
    if (
      a.kind === "ask" &&
      a.via === "watch" &&
      a.after.agent === AGENT_SERVICE_ID &&
      a.after.markedWakeEnd === undefined &&
      a.after.trigger !== "press"
    ) {
      for (const key of turnKeysOfAsk(a)) {
        ordinaryTurnKeys.add(key);
      }
    }
  }

  const verified = dedupeByWakeStart(inWindow.filter(isVerifiedOwnerWake));
  const verifiedWakes = verified.flatMap((a) => {
    const ms = wakeStartMsOf(a);
    return ms === undefined ? [] : [ms];
  });

  // Ordinary refusals take precedence over silent ends when both share a wake start.
  const ordinaryRefusals = inWindow.filter(
    (a) =>
      isOrdinaryVoiceRefusal(a) &&
      !matchesAnyWake(verifiedWakes, wakeStartMsOf(a))
  );
  const silentEnds = inWindow.filter((a) => {
    if (!isSilentVoiceUnknownEnd(a)) {
      return false;
    }
    if (matchesAnyWake(verifiedWakes, wakeStartMsOf(a))) {
      return false;
    }
    return !turnKeysOfAsk(a).some((key) => ordinaryTurnKeys.has(key));
  });

  const missed = dedupeByWakeStart([...ordinaryRefusals, ...silentEnds]);
  return { missed, verified };
}

/**
 * Recovers missed wake turn refs over the last 30 days from ledger asks (`parseTurnRef` on `span.ref` for
 * historical ordinary refusals, exact `turnRefs` on new refusals and silent `voiceUnknown` ends).
 * Deduplicates by wake start and by `(jobId, turnIndex)`, drops continuations and superseded ends.
 */
export function missedWakeTurnsOf(
  asks: readonly LedgerEntry[],
  nowMs = clock().getTime()
): MissedWakeTurn[] {
  const { missed } = classifyWakeAsks(asks, nowMs - MISSED_WAKE_DAYS * DAY);
  const byTurn = new Map<string, MissedWakeTurn>();
  withVoiceTurnLookup((turnsOfJob) => {
    for (const a of missed) {
      for (const turn of voiceRefusalTurnRefsOf(a, turnsOfJob)) {
        const key = `${turn.jobId}:${turn.turnIndex}`;
        const existing = byTurn.get(key);
        if (!existing || Date.parse(turn.at) > Date.parse(existing.at)) {
          byTurn.set(key, turn);
        }
      }
    }
  });
  return [...byTurn.values()].toSorted(
    (a, b) =>
      Date.parse(b.at) - Date.parse(a.at) ||
      a.jobId.localeCompare(b.jobId) ||
      a.turnIndex - b.turnIndex
  );
}

/** Counts verified owner wakes vs wakes refused for voice over the last 7 days. */
export function wakeCountsOf(
  asks: readonly LedgerEntry[],
  nowMs = clock().getTime()
): HeyLifeReadiness["wakes"] {
  const { missed, verified } = classifyWakeAsks(
    asks,
    nowMs - READINESS_WAKE_DAYS * DAY
  );
  return {
    refusedForVoice: missed.length,
    verified: verified.length,
    windowDays: READINESS_WAKE_DAYS,
  };
}

/** Local Hey Life readiness and 30-day missed wake turns for his phone. No model, no telemetry, no words. */
export async function readHeyLifeReadiness(
  now = clock(),
  probeVoiceServer: () => Promise<{ ok: boolean }> = () =>
    cached("voice-server", 30_000, () => safe(readVoiceServerStatus))
): Promise<HeyLifeReadiness> {
  const voiceCheck = probeVoiceServer();
  const nowMs = now.getTime();
  const asks = readLedgerAsksSince(nowMs - MISSED_WAKE_DAYS * DAY);
  const providerRead = readAgentServiceStore(
    (db) => readProviderTurnTimes(db),
    { lastAnswerAt: null, lastFailureAt: null }
  );
  const provider =
    providerRead.state === "ok"
      ? providerRead.value
      : { lastAnswerAt: null, lastFailureAt: null };
  return {
    missedWakeTurns: missedWakeTurnsOf(asks, nowMs),
    observedAt: now.toISOString(),
    provider,
    voiceServerReachable: (await voiceCheck).ok,
    wakes: wakeCountsOf(asks, nowMs),
  };
}

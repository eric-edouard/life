import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { readHeyLifeRequestEnd } from "../../host/status/hey-life-request-end";
import type {
  HeyLifeIntent,
  HeyLifeRequestEndResult,
} from "../../host/status/hey-life-request-end";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import {
  errorAnswerOf,
  SPOKEN_CANCELLED,
  SPOKEN_NO_REQUEST,
  WAKE_ALREADY_ASKED,
} from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { markRequestClosed } from "../store/thread-writes";
import type { ScreeningLive } from "./ask-registry";
import { isStoppedAhead, screeningLiveOf } from "./ask-registry";
import { postLiveActivities, trackLiveActivity } from "./live-activities";
import type { Ask } from "./main-session-prompt";
import { STOPPED } from "./main-turn-end";
import { storedAnswerOf } from "./stored-ask-answers";
import {
  followUpStartOf,
  recordWakeDismissedEntry,
  wakeEntryOf,
} from "./thread-entries";

/** User-facing calm line when fast wake intent screening classifies a wake as cancelled or no-request. */
export const wakeDismissalLineOf = (
  intent: HeyLifeIntent | undefined
): string | undefined =>
  intent === "cancelled"
    ? SPOKEN_CANCELLED
    : intent === "no_request"
      ? SPOKEN_NO_REQUEST
      : undefined;

export const shouldScreenLiveWakeAsk = (
  ask: Ask,
  hasStored: boolean
): boolean =>
  !hasStored &&
  ask.wakeStart !== undefined &&
  ask.spoken === undefined &&
  ask.byTap !== true &&
  ask.closed !== true &&
  ask.words !== undefined &&
  ask.words !== "" &&
  followUpStartOf({
    speechStart: ask.speechStart,
    wakeStart: ask.wakeStart,
  }) === undefined;

/**
 * Screens a live "Hey Life" wake's words before opening a thread entry, deduplicating concurrent retries under the
 * same ask key while screening is in flight.
 */
export function screenLiveWake(
  agentService: AgentService,
  ask: Ask,
  wakeStart: string,
  hearers: Set<(l: MainSessionLine) => void>,
  startAskLife: (
    existingEntry: number | undefined,
    onRegistered?: () => void
  ) => Promise<MainSessionAnswer>
): Promise<MainSessionAnswer> {
  const { key } = ask;
  const screeningMap =
    screeningLiveOf.get(agentService.db) ?? new Map<string, ScreeningLive>();
  screeningLiveOf.set(agentService.db, screeningMap);
  const clearScreening = () => {
    if (key !== undefined) {
      screeningMap.delete(key);
    }
  };
  const promise = (async (): Promise<MainSessionAnswer> => {
    const screened: HeyLifeRequestEndResult = await readHeyLifeRequestEnd([
      ask.words ?? "",
    ]).catch((): HeyLifeRequestEndResult => ({ last: null }));
    const recheckedStored =
      key === undefined ? undefined : storedAnswerOf(agentService.db, key, ask);
    if (recheckedStored?.kind !== undefined) {
      clearScreening();
      return recheckedStored;
    }
    if (isStoppedAhead(agentService.db, ask)) {
      clearScreening();
      return { kind: "error", what: STOPPED };
    }
    const recheckedWake =
      recheckedStored === undefined
        ? wakeEntryOf(
            agentService.db,
            wakeStart,
            ask.wroteAt ?? clock().toISOString(),
            ask.speechStart
          )
        : undefined;
    if (recheckedWake !== undefined) {
      clearScreening();
      log("spoken.dropped", {
        entryId: recheckedWake,
        why: "wake already asked",
      });
      if (ask.closed === true) {
        markRequestClosed(agentService.db, recheckedWake);
      }
      return {
        ...errorAnswerOf(recheckedWake, WAKE_ALREADY_ASKED),
        code: "wake_already_asked",
      };
    }
    const dismissal = wakeDismissalLineOf(screened.intent);
    if (dismissal !== undefined) {
      const entry = recordWakeDismissedEntry(agentService.db, {
        error: dismissal,
        key: key ?? null,
        wakeSentAt: ask.wroteAt ?? clock().toISOString(),
        wakeStart,
      });
      clearScreening();
      trackLiveActivity(agentService.db, ask, entry);
      void postLiveActivities(agentService.db);
      return errorAnswerOf(entry, dismissal, "wake_dismissed");
    }
    return await startAskLife(recheckedStored?.entry, clearScreening);
  })().finally(() => {
    if (key !== undefined && screeningMap.get(key)?.promise === promise) {
      screeningMap.delete(key);
    }
  });
  if (key !== undefined) {
    screeningMap.set(key, { hearers, promise });
  }
  return promise;
}

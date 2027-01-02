import type { Database } from "bun:sqlite";

import { z } from "zod";

import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import {
  agentOf,
  assignmentOf,
  readCursor,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
import { estimateOf } from "../../agent-service-reads/agent-service-turn-reads";
import { shownAskFilesOf } from "../../agent-service-reads/ask-files";
import { readEntrySounds } from "../../agent-service-reads/entry-sounds";
import {
  discreetCursorOf,
  reminderPushIdOf,
  reminderRingsByEntry,
  remindersShown,
} from "../../agent-service-reads/reminder-reads";
import { readSoundlessEntries } from "../../agent-service-reads/soundless-entries";
import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import {
  handedActivityOf,
  handedWorkOfEntry,
  hasPendingEventMatching,
  hasThreadEntryBefore,
  isEntryUnderWay,
  quietLineOf,
  recentThreadEntryIds,
  SPOKEN_KEY,
  THREAD_PAGE,
  threadEntriesAskedIn,
  threadEntryProgressOf,
  threadEntryWithRepliesOf,
  threadPushIdOf,
} from "../../agent-service-reads/thread-reads";
import { hasLiveVoice } from "../../core/live-voice-providers";
import { settings } from "../../core/settings";
import { wakePartsOf } from "../../core/wake-words";
import { requestAnswerEventMatchOf } from "../../events/events";
import { readLedgerAsksByIds } from "../../memory/ledger/ledger-store";
import { isReminderRef } from "../../memory/refs/refs";
import { readEventZone, zoneAt } from "../../memory/time/zone-store";
import {
  isVoiceRefusalAsk,
  parseTurnRef,
  voiceRefusalWakeTurnOf,
  withVoiceTurnLookup,
} from "../../voice-server/voice-turns";
import type { UsageStatusContext } from "../../wire/main-session-wire";
import {
  presentThreadFailure,
  receiptOfStored,
  remindersOfActs,
  startsLiveVoiceOfStored,
  stoppedOutcomeOf,
} from "../../wire/main-session-wire";
import { clippedLineOf, driverOfAssignment } from "../agents/agent-work";
import { isOwnersApp } from "../connector/tool-call";
import type { ThreadCaller } from "./life-thread-state";
import { ASK_UUID, storedRefsOf } from "./life-thread-state";
import type { ReplyAboutReads } from "./reply-about";
import { replyOf } from "./reply-about";

/** How long an ask with neither answer nor error nor a turn at work on it (`isEntryUnderWay`) is taken to be on its way: past it, it ended unanswered (`STALLED`). */
const UNDER_WAY_FOR = 10 * 60_000;
/** The error an ask past `UNDER_WAY_FOR` with no answer reads with. */
export const STALLED = "Life did not answer.";

const PeerDirectWire = z.object({
  asked: z.string().optional(),
  peerId: z.string().min(1),
  peerName: z.string().min(1),
  replied: z.string(),
});

function parsePeerDirect(raw: string | null | undefined) {
  if (raw === null || raw === undefined || raw === "") {
    return undefined;
  }
  try {
    const parsed = PeerDirectWire.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return {
        ...(parsed.data.asked === undefined
          ? {}
          : { asked: parsed.data.asked }),
        peerId: parsed.data.peerId,
        peerName: parsed.data.peerName,
        replied: parsed.data.replied,
      };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseHostUpdateKey(
  askKey: string | null
): { target: string } | undefined {
  if (askKey === null || !askKey.startsWith("host_update:")) {
    return undefined;
  }
  const target = askKey.slice("host_update:".length).trim();
  return target.length > 0 ? { target } : undefined;
}

export const usageContextAt = (now: Date): UsageStatusContext => ({
  canSwitchBackup: !settings().agentService?.roleSelections?.main,
  choices: readAgentChoices(),
  currentInstanceId: selectionOf({ role: "main" })?.instanceId,
  now,
  timeZoneOf: zoneAt,
});

/**
 * Each spoken entry's wake ownership (`wakeStart`), root wake association (`rootWakeStart`, inherited across the
 * verified continuation chain), and captured speech bounds (`speechStart`, `speechEnd`) via one batched ledger read.
 * Wake ownership stays distinct from root association for deduplication, notification and submission.
 * `withTurnEnds` adds each turn of an ask of several (`turnsSaid`) with its end, as the voice store has it; none for a
 * turn the store does not have in the ask's first recording.
 */
export function spokenAsksOf(
  rows: readonly Pick<ThreadEntryRow, "askKey">[],
  { withTurnEnds = false }: { withTurnEnds?: boolean } = {}
) {
  const keys = rows.flatMap((e) =>
    e.askKey !== null && SPOKEN_KEY.test(e.askKey) ? [e.askKey] : []
  );
  const asks = new Map<
    string,
    {
      isPress: boolean;
      isVoiceUnverified: boolean;
      /** The recording its first turn is in. */
      jobId?: string;
      /** Why a wake his phone marked ended with no ask of his words. */
      markedWakeEnd?: string;
      refusedTurn?: { jobId: string; turnIndex: number };
      rootWakeStart?: string;
      saidAt: string;
      speechEnd?: string;
      speechStart?: string;
      turnsSaid?: { at: string; end?: string }[];
      wake: boolean;
      wakeStart?: string;
    }
  >();
  // Newest line first: an ask's own line wins over any later reading of it.
  withVoiceTurnLookup((turnsOfJob) => {
    for (const a of keys.length > 0 ? readLedgerAsksByIds(keys) : []) {
      if (asks.has(a.id) || a.via !== "watch") continue;
      const ownWakeStart =
        typeof a.after.wakeStart === "string" ? a.after.wakeStart : undefined;
      const rootWakeStart =
        ownWakeStart ??
        (typeof a.after.rootWakeStart === "string"
          ? a.after.rootWakeStart
          : undefined);
      const speechStart = a.instruction?.at;
      const speechEnd = a.timing?.ended;
      const isVoiceUnverified = isVoiceRefusalAsk(a, {
        includeContinuations: true,
      });
      const refused = isVoiceUnverified
        ? voiceRefusalWakeTurnOf(a, turnsOfJob)
        : undefined;
      const jobId = parseTurnRef(a.instruction?.ref ?? "")?.jobId;
      const turnsSaid =
        withTurnEnds && Array.isArray(a.after.turnsSaid)
          ? a.after.turnsSaid.flatMap((t: unknown) => {
              if (
                typeof t !== "object" ||
                t === null ||
                !("at" in t) ||
                typeof t.at !== "string"
              ) {
                return [];
              }
              const at = Date.parse(t.at);
              const end =
                jobId === undefined
                  ? undefined
                  : turnsOfJob(jobId).find((s) => Date.parse(s.at) === at)?.end;
              return [
                { at: t.at, ...(typeof end === "string" ? { end } : {}) },
              ];
            })
          : undefined;
      asks.set(a.id, {
        isPress: a.after.trigger === "press",
        isVoiceUnverified,
        ...(jobId !== undefined ? { jobId } : {}),
        ...(typeof a.after.markedWakeEnd === "string"
          ? { markedWakeEnd: a.after.markedWakeEnd }
          : {}),
        ...(refused
          ? {
              refusedTurn: {
                jobId: refused.jobId,
                turnIndex: refused.turnIndex,
              },
            }
          : {}),
        ...(rootWakeStart !== undefined ? { rootWakeStart } : {}),
        saidAt: a.instruction?.at ?? a.at,
        ...(speechEnd !== undefined ? { speechEnd } : {}),
        ...(speechStart !== undefined ? { speechStart } : {}),
        ...(turnsSaid !== undefined ? { turnsSaid } : {}),
        wake: a.after.confidence === "high" && a.after.trigger === undefined,
        ...(ownWakeStart !== undefined ? { wakeStart: ownWakeStart } : {}),
      });
    }
  });
  return asks;
}

/** The error entry `e` reads with: its own, or `STALLED` once nothing works on it any more. */
export const threadErrorOf = (
  db: Database,
  e: {
    answer: string | null;
    asked_at: string;
    error: string | null;
    id: number;
  },
  now: Date
) =>
  e.error ??
  (e.answer === null &&
  now.getTime() - Date.parse(e.asked_at) > UNDER_WAY_FOR &&
  !isEntryUnderWay(db, e.id)
    ? STALLED
    : null);

/** Explicit wait state and next wake time when an open assignment paused intentionally (never internal defaults or raw wake memos). */
function explicitWaitOf(s: ReturnType<typeof assignmentOf>): {
  waiting?: true;
  waitUntil?: string;
} {
  if (!s || s.closed_at !== null || s.wait_is_default === 1) {
    return {};
  }
  const rawReason = s.wait_reason?.trim() ?? "";
  if (rawReason === "first turn" || rawReason.startsWith("default wait:")) {
    return {};
  }
  const rawUntil = s.wait_until?.trim() ?? "";
  const waitUntil =
    rawUntil !== "" && Number.isFinite(Date.parse(rawUntil))
      ? rawUntil
      : undefined;
  if (rawReason === "" && waitUntil === undefined) {
    return {};
  }
  return {
    waiting: true,
    ...(waitUntil === undefined ? {} : { waitUntil }),
  };
}

/** Shapes raw thread_entry rows with files, handed work, grounded in-flight progress, the reminder each rings and those its answer names, live; a ring that stopped mattering is left out. */
function shapeEntries(db: Database, all: ThreadEntryRow[], now: Date) {
  const rings = reminderRingsByEntry(db);
  const rows = all.filter((e) => {
    const until = rings.get(e.id)?.until;
    return until === undefined || Date.parse(until) > now.getTime();
  });
  const spoken = spokenAsksOf(rows);
  const soundless = readSoundlessEntries(db);
  const sounds = readEntrySounds(db);
  const choices = readAgentChoices();
  return rows.map((e) => {
    const source = e.askKey === null ? undefined : spoken.get(e.askKey);
    const error = threadErrorOf(db, e, now);
    const progress =
      e.answer === null && error === null
        ? threadEntryProgressOf(db, e.id)
        : null;
    const isSpokenKey = e.askKey !== null && SPOKEN_KEY.test(e.askKey);
    const words = e.words !== null && e.words !== "" ? e.words : undefined;
    const refusedTurn = isSpokenKey ? source?.refusedTurn : undefined;
    const speechStart = isSpokenKey
      ? source?.speechStart
      : (e.wakeSpeechStart ?? e.wakeStart ?? undefined);
    const rawTapEnd =
      e.wakeStart !== null ? (e.wakeSentAt ?? e.asked_at) : undefined;
    const speechEnd = isSpokenKey
      ? source?.speechEnd
      : rawTapEnd !== undefined &&
          speechStart !== undefined &&
          Date.parse(rawTapEnd) < Date.parse(speechStart)
        ? speechStart
        : rawTapEnd;
    return {
      ...e,
      error,
      isSoundless: soundless.has(e.id),
      isVoiceUnverified:
        source?.isVoiceUnverified === true &&
        e.answered_at !== null &&
        e.answer === null &&
        e.error !== null,
      markedWakeEnd: isSpokenKey ? source?.markedWakeEnd : undefined,
      reminder: rings.get(e.id),
      reminders:
        rings.has(e.id) || e.answered_at === null
          ? []
          : remindersShown(
              db,
              [
                ...remindersOfActs(e.acts),
                ...storedRefsOf(e).filter(isReminderRef),
              ],
              e.answered_at,
              now,
              new Set(remindersOfActs(e.acts))
            ),
      rootWakeStart: e.wakeStart ?? source?.rootWakeStart,
      // An ask answered inside another's reply is told of with that reply's sound.
      sound:
        sounds.get(e.id) ??
        (e.replyEntry === null ? undefined : sounds.get(e.replyEntry)),
      speechEnd,
      speechStart,
      wakeStart: e.wakeStart ?? source?.wakeStart,
      spoken:
        isSpokenKey && (words !== undefined || refusedTurn !== undefined)
          ? {
              ...(words !== undefined
                ? {
                    opening:
                      source?.wake === true
                        ? wakePartsOf(words)?.opening
                        : undefined,
                  }
                : {}),
              ...(refusedTurn === undefined ? {} : { turn: refusedTurn }),
            }
          : undefined,
      files: shownAskFilesOf(db, e.id),
      handed: handedWorkOfEntry(db, e.id).map((h) => {
        const activity = handedActivityOf(db, e.id, h);
        const running = activity === "running";
        const q = quietLineOf(db, h.assignment_id);
        const line = q && q.at >= h.handed_at ? q : undefined;
        const etaMs =
          running &&
          line?.eta !== undefined &&
          line.eta !== null &&
          line.eta !== ""
            ? Date.parse(line.eta) - Date.parse(h.handed_at)
            : Number.NaN;
        const s = assignmentOf(db, h.assignment_id);
        const a = s ? agentOf(db, s.agent_id) : null;
        const wait =
          !running && activity === "assigned" ? explicitWaitOf(s) : {};
        const fallbackTitle = [
          a?.name?.trim(),
          line?.doing,
          s?.said?.trim(),
        ].find((v) => v !== undefined && v !== "");
        const provider = driverOfAssignment(db, h.assignment_id, choices);
        return {
          doing: running ? (line?.doing ?? null) : null,
          estimateMs:
            Number.isFinite(etaMs) && etaMs >= 0
              ? etaMs
              : estimateOf(db, h.kind),
          kind: h.kind,
          matter: h.matter,
          ...(provider === null ? {} : { provider }),
          running,
          ...(fallbackTitle === undefined
            ? {}
            : { title: clippedLineOf(fallbackTitle, 80) }),
          ...wait,
          ...(activity !== "running" && activity !== "assigned"
            ? { activity }
            : {}),
          ...(activity === "stopped"
            ? { outcome: stoppedOutcomeOf(h.kind) }
            : {}),
          since: h.handed_at,
        };
      }),
      progress,
    };
  });
}

/** Finds the exact thread entry matching an opaque thread notification `pushId` (`thread:<id>`, or a reminder's: its ring standing now), including the one holding its answer (`replyEntry`). */
export function entryByPushIdOf(db: Database, pushId: string, now: Date) {
  const id =
    recentThreadEntryIds(db).find(
      (entryId) => threadPushIdOf(entryId) === pushId
    ) ??
    [...reminderRingsByEntry(db)].find(
      ([, r]) => reminderPushIdOf(r.id) === pushId
    )?.[0];
  if (id === undefined) {
    return null;
  }
  const rows = threadEntryWithRepliesOf(db, id);
  const matched = rows.find((r) => r.id === id);
  const replyEntry = matched?.replyEntry ?? null;
  const shared =
    replyEntry === null ? [] : threadEntryWithRepliesOf(db, replyEntry);
  const combined = [
    ...new Map([...shared, ...rows].map((r) => [r.id, r])).values(),
  ];
  // The phone makes its Lock Screen notification of this read: the full words stay in the chat.
  const isDiscreet = readCursor(db, discreetCursorOf(id)) !== null;
  const entries = shapeEntries(db, combined, now).map((e) =>
    isDiscreet && e.id === id
      ? {
          ...e,
          answer: [e.reminder?.title, e.reminder?.line]
            .flatMap((l) => l ?? [])
            .join("\n\n"),
          refs: "[]",
        }
      : e
  );
  return { entries, matchedEntryId: id };
}

export type ThreadRow = NonNullable<
  ReturnType<typeof entryByPushIdOf>
>["entries"][number];

type HandedWire = ThreadRow["handed"][number] & {
  matterStatus?: string;
  title?: string;
};

function enrichHanded(
  handed: readonly HandedWire[],
  looks: ReadonlyMap<string, { status?: string; title?: string }>
): HandedWire[] {
  const out: HandedWire[] = [];
  for (const h of handed) {
    const look =
      h.matter !== null && h.matter !== "" ? looks.get(h.matter) : undefined;
    const matterStatus = look?.status;
    const matterTitle =
      look?.title !== undefined && look.title !== ""
        ? clippedLineOf(look.title, 80)
        : undefined;
    out.push({
      ...h,
      ...(matterTitle === undefined ? {} : { title: matterTitle }),
      ...(matterStatus === undefined ? {} : { matterStatus }),
    });
  }
  return out;
}

// Old thread rows can name another device even when setup could not be checked.
// Retire those directions for ledger-confirmed refusals. Only the ledger supplies the flag.
const OLD_VOICE_DIRECTIONS =
  "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer, or in Settings › Pendant › Voices and words › Voice recognition on iPhone.";

export function wireThreadEntryOf(
  e: ThreadRow,
  looks: ReadonlyMap<string, { status?: string }>,
  caller: ThreadCaller,
  usageCtx: UsageStatusContext,
  withPeople: (answer: string) => string,
  aboutReads: ReplyAboutReads,
  matchedEntryId?: number
) {
  const { isHisPhone } = caller;
  const presented = presentThreadFailure(
    e.isVoiceUnverified && e.error === OLD_VOICE_DIRECTIONS
      ? "Life couldn’t check your voice. Say “Hey Life” to try again."
      : e.error,
    usageCtx
  );
  const wakeStart = isHisPhone === true ? e.rootWakeStart : e.wakeStart;
  const peerDirect = parsePeerDirect(e.peerDirect);
  const hostUpdate = parseHostUpdateKey(e.askKey);
  const { about, words } = replyOf(e, aboutReads);
  return {
    ...(about === undefined ? {} : { about }),
    answer: e.answer === null ? null : withPeople(e.answer),
    answeredAt: e.answered_at,
    askKey:
      isOwnersApp(caller) &&
      e.askKey !== null &&
      (ASK_UUID.test(e.askKey) ||
        (matchedEntryId === e.id && SPOKEN_KEY.test(e.askKey)))
        ? e.askKey
        : undefined,
    at: e.asked_at,
    canContinue: presented?.canContinue === true ? true : undefined,
    error: presented?.text ?? null,
    ...(presented?.action !== undefined
      ? { failureAction: presented.action }
      : {}),
    files: e.files,
    follows: e.follows,
    handed: enrichHanded(e.handed, looks),
    ...(hostUpdate !== undefined ? { hostUpdate } : {}),
    id: e.id,
    ...(presented?.isBlocked === true ? { isBlocked: true } : {}),
    ...(e.isSoundless ? { isSoundless: true } : {}),
    kind: "entry" as const,
    ...(isOwnersApp(caller) && e.isVoiceUnverified
      ? { isVoiceUnverified: true }
      : {}),
    ...(isHisPhone === true && e.markedWakeEnd !== undefined
      ? { markedWakeEnd: e.markedWakeEnd }
      : {}),
    memoryReceipt: receiptOfStored(e.acts),
    ...(peerDirect !== undefined ? { peerDirect } : {}),
    ...(isOwnersApp(caller) && e.pressId !== null
      ? {
          pressId: e.pressId,
          ...(e.isPendantPaused === 1 ? { isPendantPaused: true } : {}),
        }
      : {}),
    progress: e.progress ?? undefined,
    replyEntry: isOwnersApp(caller) ? (e.replyEntry ?? undefined) : undefined,
    reactions: JSON.parse(e.reactions) as unknown[],
    refs: storedRefsOf(e).filter((r) => !isReminderRef(r)),
    ...(e.reminder ? { reminder: e.reminder } : {}),
    ...(e.reminders.length > 0 ? { reminders: e.reminders } : {}),
    ...(isOwnersApp(caller) && e.sound !== undefined ? { sound: e.sound } : {}),
    ...(isHisPhone === true && e.speechEnd !== undefined
      ? { speechEnd: e.speechEnd }
      : {}),
    ...(isHisPhone === true && e.speechStart !== undefined
      ? { speechStart: e.speechStart }
      : {}),
    timeZone: readEventZone(e.asked_at),
    ...(e.heardByVoice === null
      ? {}
      : { voiceExchange: { heard: e.heardByVoice } }),
    spoken: isHisPhone === true ? e.spoken : undefined,
    ...(startsLiveVoiceOfStored(e.acts) && hasLiveVoice()
      ? { startsLiveVoice: true }
      : {}),
    ...(wakeStart !== undefined ? { wakeStart } : {}),
    words,
  };
}

/** The entries asked in [`from`, `to`) with their handed work (its kind, since when, whether it runs, its quiet line, its estimate and its assignment's matter), and whether any is older. */
export function threadEntriesInWindowOf(
  db: Database,
  {
    from,
    to,
    now,
    beforeId,
  }: {
    from: string;
    to: string;
    now: Date;
    beforeId?: number;
  }
) {
  const rows = threadEntriesAskedIn(db, from, to, { beforeId });
  const isOlder = hasThreadEntryBefore(db, from);
  return {
    entries: shapeEntries(db, rows, now),
    isOlder,
    nextEntryId: rows.length === THREAD_PAGE ? rows[0]?.id : undefined,
  };
}

/** The cards whose `requestForOwner.answered` an asker's turn has not ended on yet. */
export const runningOf = (db: Database, ids: readonly string[]) =>
  new Set(
    ids.filter((id) => {
      const { base, glob } = requestAnswerEventMatchOf(id);
      return hasPendingEventMatching(db, base, glob);
    })
  );

import type { Database } from "bun:sqlite";

import { z } from "zod";

import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import {
  agentOf,
  assignmentOf,
  readAgentServiceStore,
  readCursor,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
import { estimateOf } from "../../agent-service-reads/agent-service-turn-reads";
import { shownAskFilesOf } from "../../agent-service-reads/ask-files";
import { readEntrySounds } from "../../agent-service-reads/entry-sounds";
import { readMainSessionActivity } from "../../agent-service-reads/main-session-activity";
import { projectMainSessionForWire } from "../../agent-service-reads/main-session-status";
import { entriesHeldByMainTurn } from "../../agent-service-reads/main-turn-hold";
import { openQuestionsOf } from "../../agent-service-reads/open-questions";
import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import {
  discreetCursorOf,
  reminderById,
  reminderPushIdOf,
  reminderRingsByEntry,
  remindersShown,
  undeletedReminders,
} from "../../agent-service-reads/reminder-reads";
import { readSoundlessEntries } from "../../agent-service-reads/soundless-entries";
import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import {
  deletedThreadEntriesOf,
  handedActivityOf,
  handedWorkOfEntry,
  hasPendingEventMatching,
  hasThreadEntryBefore,
  isEntryUnderWay,
  isGoneOf,
  quietLineOf,
  quietLineRefOf,
  quietLinesOf,
  recentThreadEntryIds,
  shownEntryOf,
  SPOKEN_KEY,
  THREAD_PAGE,
  threadEntriesAskedIn,
  threadEntriesUpTo,
  threadEntryProgressOf,
  threadEntryWithRepliesOf,
  threadPushIdOf,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import { clock, DAY } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import { hasLiveVoice } from "../../core/live-voice-providers";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import { settings } from "../../core/settings";
import { lap } from "../../core/trace";
import { wakePartsOf } from "../../core/wake-words";
import { requestAnswerEventMatchOf } from "../../events/events";
import { readAccessStatuses } from "../../memory/asks/access";
import { isListedRequest } from "../../memory/asks/needs";
import {
  deletionsNow,
  readCorrections,
} from "../../memory/corrections/corrections";
import type {
  DeletionCopy,
  DeletionThreadReads,
} from "../../memory/delete-from-memory";
import { readLedgerAsksByIds } from "../../memory/ledger/ledger-store";
import {
  ICON_PICKS,
  iconNow,
  readIconPicks,
} from "../../memory/ledger/read-ledger";
import { readDraftShown } from "../../memory/lookups/find-refs";
import type { MatterView } from "../../memory/matters/matters";
import { readMatterBook } from "../../memory/matters/matters";
import {
  readRequestMatters,
  requestMattersStampOf,
} from "../../memory/needs-owner/owner-request-model";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import { rateOffersOf } from "../../memory/owner-requests/owner-request-after-answer";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  agentQuestionsNow,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import { readPeople, readPeopleStamp } from "../../memory/people/read-people";
import { isReminderRef, threadEntryRefOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { dayNow, readEventZone, zoneAt } from "../../memory/time/zone-store";
import { holdsWholeWords, locate } from "../../memory/units/quote-check";
import { isSavedLineRef } from "../../memory/units/units";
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
import type { Caller } from "../connector/tool-call";
import { isOwnersApp } from "../connector/tool-call";
import { turnedOffSetupOf } from "../integrations/integrations";
import type {
  HiddenVisibilityNow,
  RequestVisibilityTarget,
} from "../messaging/hidden-in-life";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../messaging/hidden-in-life";
import { cardForApp } from "../open-requests/card-for-app";
import {
  answerVersionOf,
  isSafePaymentCard,
  readOpenRequests,
  requestWithEventZones,
  scheduledCardProjectionOf,
  SHOWN_NAMING_WAIT_MS,
  unchangedOf,
} from "../open-requests/open-requests";
import { withRequestChatFiles } from "../open-requests/owner-request-chat-files";
import { cardPushLevelsNow } from "../owner-requests/owner-request-push";
import type { ClosedCardReads } from "./life-thread-items";
import {
  closedCardOf,
  endedMoveItemsOf,
  readOwnMessagesOf,
} from "./life-thread-items";
import { withPeopleLinked } from "./link-people";
import type { ReplyAboutReads } from "./reply-about";
import { replyOf, replyRefOnScreenOf, titleOnScreenOf } from "./reply-about";

// The Life thread (`read_life_conversation`): his asks to Life and its answers (the agent service's `thread_entry` rows), the agents' cards
// as they were delivered and answered (`requests-for-owner.jsonl`) and Life's own checks, merged by time, a few days a page. Never
// a second copy: each item's state is worked out when read, by `itemStateOf` alone. An entry his deletion names
// (`thread:<id>`) or whose answer cites what he deleted is hidden here, at read; the agent service blanks the named ones in place
// on its tick (`agent-service/main-session/thread-deletions.ts`), the only writer of its store.

/** How many days of the thread a page holds. */
const PAGE_DAYS = 3;
/** An ask's key as his phone names it. */
export const ASK_UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;

/** A thread item's state, the only place that names one. The phone alone adds `queued` (answered while offline). */
export const ITEM_STATES = [
  "later",
  "needs_you",
  "outdated",
  "scheduled",
  "settled",
  "under_way",
  "waiting_on_someone",
] as const;
export type ItemState = (typeof ITEM_STATES)[number];

/**
 * Where a thread item stands: a scheduled card is `scheduled`; an open check needs him, unless his Later holds it
 * (`later`, its until); a card he answered is under way while its asker's turn runs on it (`running`; handed work
 * too), waiting on someone when its matter is (`matterStatus`), else settled; a withdrawn or lapsed card is outdated.
 * Pure.
 */
export function itemStateOf(x: {
  isOpen: boolean;
  later?: string;
  matterStatus?: MatterView["status"];
  requestForOwner?: Pick<SubmittedRequestForOwner, "state">;
  running: boolean;
}): ItemState {
  if (x.requestForOwner?.state === "scheduled") {
    return "scheduled";
  }
  if (x.isOpen) {
    return x.later ? "later" : "needs_you";
  }
  if (
    x.requestForOwner?.state === "withdrawn" ||
    x.requestForOwner?.state === "lapsed"
  ) {
    return "outdated";
  }
  if (x.running) {
    return "under_way";
  }
  return x.matterStatus === "waiting_on_someone"
    ? "waiting_on_someone"
    : "settled";
}

type ThreadRow = NonNullable<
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

const usageContextAt = (now: Date): UsageStatusContext => ({
  canSwitchBackup: !settings().agentService?.roleSelections?.main,
  choices: readAgentChoices(),
  currentInstanceId: selectionOf({ role: "main" })?.instanceId,
  now,
  timeZoneOf: zoneAt,
});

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

const aboutReadsOf = (
  requests: readonly SubmittedRequestForOwner[],
  gone: ReadonlySet<string>,
  visibility: HiddenVisibilityNow | undefined
): ReplyAboutReads => ({
  gone,
  requests: new Map(requests.map((d) => [d.id, d])),
  visibility,
});

type ThreadCaller = Pick<Caller, "carriesOut" | "isHisPhone" | "isMacApp">;

// Old thread rows can name another device even when setup could not be checked.
// Retire those directions for ledger-confirmed refusals. Only the ledger supplies the flag.
const OLD_VOICE_DIRECTIONS =
  "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer, or in Settings › Pendant › Voices and words › Voice recognition on iPhone.";

function wireThreadEntryOf(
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

/** How long an ask with neither answer nor error nor a turn at work on it (`isEntryUnderWay`) is taken to be on its way: past it, it ended unanswered (`STALLED`). */
const UNDER_WAY_FOR = 10 * 60_000;
/** The error an ask past `UNDER_WAY_FOR` with no answer reads with. */
export const STALLED = "Life did not answer.";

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

const storedRefsOf = (e: Pick<ThreadEntryRow, "refs">) =>
  JSON.parse(e.refs) as string[];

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
function entryByPushIdOf(db: Database, pushId: string, now: Date) {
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

/** The entries asked in [`from`, `to`) with their handed work (its kind, since when, whether it runs, its quiet line, its estimate and its assignment's matter), and whether any is older. */
function entriesOf(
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
const runningOf = (db: Database, ids: readonly string[]) =>
  new Set(
    ids.filter((id) => {
      const { base, glob } = requestAnswerEventMatchOf(id);
      return hasPendingEventMatching(db, base, glob);
    })
  );

interface MatterLook {
  /** Its icon's key (`iconNow`: his pick, else Life's), the ask row's face when no one is behind the card. */
  icon?: string;
  status: MatterView["status"];
  title: string;
}

/** Each matter's status, title, and icon key (`iconNow`). */
function readLooksOf(b: readonly MatterView[]) {
  const picks = readIconPicks();
  return new Map<string, MatterLook>(
    b.map((m) => [
      m.id,
      { icon: iconNow(m, picks)?.key, status: m.status, title: m.name },
    ])
  );
}

/** `read`'s answer, read again only when `keyOf()` moves; a read that fails is read again next time. */
function readOnChange<T>(keyOf: () => string, read: () => Promise<T>) {
  let last: { key: string; value: Promise<T> } | undefined;
  return () => {
    const key = keyOf();
    if (last?.key !== key) {
      const entry = { key, value: read() };
      last = entry;
      entry.value.catch(() => {
        if (last === entry) {
          last = undefined;
        }
      });
      return entry.value;
    }
    return last.value;
  };
}

const looksKey = () =>
  JSON.stringify([requestMattersStampOf([ICON_PICKS]), dayNow()]);

/** Each matter's status and icon, read again only when what the book reads changed, his day did or an icon pick landed: from the open requests' own read of the matters, built again only when a file moved since. */
const matterLooks = readOnChange(looksKey, async () =>
  readLooksOf(await readRequestMatters(dayNow()))
);

/** The same for one pushed exchange, which reads no open requests: the matters alone. */
const pushedLooks = readOnChange(looksKey, async () =>
  readLooksOf(await readMatterBook(await readPeople(), dayNow()))
);

/** Who people are, read again only when what `readPeople` reads moved (the people stamp): a poll reads stats, not truth/. */
const peopleNow = readOnChange(readPeopleStamp, () => readPeople());

/** An answer with the people he knows linked to their pages (`withPeopleLinked`), but one he hid. */
const peopleLinkerOf =
  (
    people: Awaited<ReturnType<typeof readPeople>>,
    visibility: HiddenVisibilityNow
  ) =>
  (answer: string) =>
    withPeopleLinked(answer, people, (ref) => visibility.isRefHidden(ref));

/** An open check with its matters' icons (`MatterLook`), for the row's face. Pure. */
export const withMatterIcons = <
  C extends {
    matter: { id: string } | null;
    onMatters: readonly { id: string }[];
  },
>(
  c: C,
  looks: ReadonlyMap<string, MatterLook>
) => {
  const iconOf = <M extends { id: string }>(m: M) => {
    const icon = looks.get(m.id)?.icon;
    return icon ? { ...m, icon } : m;
  };
  return {
    ...c,
    matter: c.matter && iconOf(c.matter),
    onMatters: c.onMatters.map(iconOf),
  };
};

/** Whether a thread entry references any hidden person, chat or matter via its stored refs or handed work. */
function isThreadEntryTouchingHidden(
  e: Pick<ThreadRow, "handed" | "refs">,
  visibility: HiddenVisibilityNow | undefined
): boolean {
  if (visibility === undefined || !hasAnyHidden(visibility.hidden)) {
    return false;
  }
  if (storedRefsOf(e).some((ref) => visibility.isRefHidden(ref))) {
    return true;
  }
  return e.handed.some((h) => visibility.isMatterIdHidden(h.matter));
}

async function readPushIdConversation(
  pushId: string,
  caller: ThreadCaller,
  now: Date
) {
  // The one wait: what he deleted and the exchange are read after it, together.
  const [looks, visibility, people] = await Promise.all([
    pushedLooks(),
    readHiddenSubjectsNow(now),
    peopleNow(),
  ]);
  const withPeople = peopleLinkerOf(people, visibility);
  const gone = deletionsNow().refs;
  const matched = readAgentServiceStore(
    (db) => entryByPushIdOf(db, pushId, now),
    null
  );
  const usageCtx = usageContextAt(now);
  const found = matched.state === "ok" ? matched.value : null;
  const requests: SubmittedRequestForOwner[] = [];
  const seenRequestIds = new Set<string>();
  for (const e of found?.entries ?? []) {
    const ref = replyRefOnScreenOf(e.screen);
    if (ref !== null && !seenRequestIds.has(ref)) {
      seenRequestIds.add(ref);
      const req = readSubmittedRequestById(ref, now);
      if (req) {
        requests.push(req);
      }
    }
  }
  const aboutReads = aboutReadsOf(requests, gone, visibility);
  const entryItems = (found?.entries ?? [])
    .filter((e) => !isGoneOf(gone, e))
    .map((e) => {
      // Never expose hidden subject names or excerpts in Lock Screen notification previews while keeping the full
      // private answer readable inside the thread.
      const redacted = isThreadEntryTouchingHidden(e, visibility)
        ? {
            ...e,
            answer: "Open Life to read.",
            heardByVoice: null,
            peerDirect: null,
            refs: "[]",
            reminder: e.reminder
              ? { ...e.reminder, line: undefined, title: "Private reminder" }
              : undefined,
            screen: null,
            words: null,
          }
        : e;
      return wireThreadEntryOf(
        redacted,
        looks,
        caller,
        usageCtx,
        withPeople,
        aboutReads,
        found?.matchedEntryId
      );
    });
  const version = answerVersionOf(
    JSON.stringify({
      items: entryItems,
      matchedEntryId: found?.matchedEntryId ?? null,
    })
  );
  return {
    earlier: null,
    items: entryItems,
    matchedEntryId: found?.matchedEntryId ?? null,
    opening: undefined,
    version,
  };
}

function readThreadStorePage(
  from: string,
  to: string,
  now: Date,
  gone: ReadonlySet<string>,
  o: ThreadCaller & { before?: string; beforeId?: number }
) {
  const empty = {
    entries: [] as ThreadRow[],
    isOlder: false,
    nextEntryId: undefined as number | undefined,
    openQuestions: [] as number[],
    deleted: [] as { id: number; askKey: string | undefined }[],
  };
  const agentService = readAgentServiceStore((db) => {
    const held = entriesHeldByMainTurn(db, now);
    const page = entriesOf(db, { from, to, now, beforeId: o.beforeId });
    return {
      ...page,
      entries: page.entries.filter((e) => !held.has(e.id)),
      openQuestions:
        o.before === undefined
          ? [...new Set(openQuestionsOf(db, gone).map((q) => q.entry))].filter(
              (id) => !held.has(id)
            )
          : [],
      deleted:
        o.before === undefined
          ? deletedThreadEntriesOf(db, gone).map(({ id, key }) => ({
              id,
              askKey:
                isOwnersApp(o) && key !== null && ASK_UUID.test(key)
                  ? key
                  : undefined,
            }))
          : [],
    };
  }, empty);
  return agentService.state === "ok" ? agentService.value : empty;
}

function promptSuggestionFor(
  visibleEntries: readonly ThreadRow[],
  before: string | undefined
) {
  if (
    before !== undefined ||
    settings().agentService?.promptSuggestions === false
  ) {
    return undefined;
  }
  const storedSuggestion = readPromptSuggestion();
  if (storedSuggestion === null) {
    return undefined;
  }
  const latestEntry = visibleEntries.reduce<ThreadRow | undefined>(
    (best, e) => (best === undefined || e.id > best.id ? e : best),
    undefined
  );
  // Offer only when the latest undeleted thread entry is settled (not running/failed) and is the one it was made for.
  return latestEntry !== undefined &&
    latestEntry.answered_at !== null &&
    latestEntry.error === null &&
    latestEntry.progress === null &&
    latestEntry.id === storedSuggestion.entry
    ? storedSuggestion
    : undefined;
}

function buildConversationItems({
  aboutReads,
  before,
  cards,
  closed,
  closedReads,
  ended,
  caller,
  laterUntil,
  looks,
  open,
  pushLevels,
  running,
  scheduled,
  to,
  usageCtx,
  visibleEntries,
  withPeople,
}: {
  aboutReads: ReplyAboutReads;
  before: string | undefined;
  cards: readonly SubmittedRequestForOwner[];
  closed: readonly SubmittedRequestForOwner[];
  closedReads: ClosedCardReads | null;
  ended: ReturnType<typeof endedMoveItemsOf>;
  caller: ThreadCaller;
  laterUntil: ReturnType<typeof readLaterUntil>;
  looks: ReadonlyMap<string, MatterLook>;
  open: ReadonlyMap<string, RequestForOwner>;
  pushLevels: Awaited<ReturnType<typeof cardPushLevelsNow>>;
  running: ReadonlySet<string>;
  scheduled: ReadonlyMap<
    string,
    Awaited<ReturnType<typeof scheduledCardProjectionOf>>
  >;
  to: string;
  usageCtx: UsageStatusContext;
  visibleEntries: readonly ThreadRow[];
  withPeople: (answer: string) => string;
}) {
  const askItemOf = <D>(d: SubmittedRequestForOwner, requestForOwner: D) => {
    const isScheduled = d.state === "scheduled" && scheduled.has(d.id);
    const isOpen = open.has(d.id) || isScheduled;
    const later = isScheduled ? undefined : laterUntil(d.id, d.deadline);
    const pushLevel = open.has(d.id) ? pushLevels.get(d.id) : undefined;
    return {
      at: d.at,
      isOpen,
      kind: "ask" as const,
      later: later ?? null,
      ...(pushLevel === undefined ? {} : { pushLevel }),
      ref: d.id,
      requestForOwner,
      state: itemStateOf({
        isOpen,
        later,
        matterStatus: d.matter ? looks.get(d.matter)?.status : undefined,
        requestForOwner: d,
        running: running.has(d.id),
      }),
      timeZone: readEventZone(d.at),
    };
  };
  return [
    ...visibleEntries.map((e) =>
      wireThreadEntryOf(e, looks, caller, usageCtx, withPeople, aboutReads)
    ),
    ...cards.flatMap((d) => {
      const ownerRequest = open.get(d.id);
      const request = ownerRequest
        ? cardForApp(caller)(requestWithEventZones(ownerRequest))
        : scheduled.get(d.id);
      return request ? [askItemOf(d, withMatterIcons(request, looks))] : [];
    }),
    ...(closedReads
      ? closed.map((d) => askItemOf(d, closedCardOf(d, closedReads)))
      : []),
    // Life's own requests for the owner, never asked at an instant, and the steps of his he ended: on the first page, as
    // now. The phones draw none of his steps, "looks done" checks or broken setup as chat rows; every link, block and page that names one reads it here.
    ...(before
      ? []
      : [...open.values()]
          .filter((c) => c.group !== "agent question")
          .map((c) =>
            lifeRequestThreadItemOf(
              cardForApp(caller)(c),
              c.at ?? to,
              laterUntil,
              looks
            )
          )),
    ...ended,
  ].toSorted((a, b) => a.at.localeCompare(b.at));
}

/** How loud his phone may notify each open card (`cardPushLevelsNow`). Unread, none may: his thread still shows. */
const readPushLevels = (
  open: readonly RequestForOwner[],
  now: Date
): ReturnType<typeof cardPushLevelsNow> =>
  cardPushLevelsNow(open, now).catch((e: unknown) => {
    log("run.error", { ...errorOf(e), step: "thread.push-levels" });
    return new Map();
  });

/**
 * What a page waits for: the open requests, the matters' looks, who people are and, with `isLeveled`, how loud each open
 * card may notify. Read again when a correction of his
 * (a deletion) or a line on a card (an answer, an Undo, one released) landed meanwhile: the cards are read after the
 * waits, so the open ones must be as new as they are.
 */
async function readAwaitedParts(now: Date, isLeveled: boolean) {
  for (;;) {
    const stamp = readChangeStamp([CORRECTIONS, OWNER_REQUESTS]);
    // An ending check shows on its matter's page, never in the thread or its count (`isListedRequest`).
    const allOpen = await readOpenRequests({
      coldNamingWaitMs: SHOWN_NAMING_WAIT_MS,
    });
    const looks = await matterLooks();
    lap("matter_looks", looks.size);
    const people = await peopleNow();
    lap("people");
    const pushLevels = isLeveled
      ? await readPushLevels(allOpen, now)
      : new Map<string, never>();
    lap("push_levels", pushLevels.size);
    if (readChangeStamp([CORRECTIONS, OWNER_REQUESTS]) === stamp) {
      return { allOpen, looks, people, pushLevels };
    }
  }
}

/**
 * `read_life_conversation`: the thread's page of `PAGE_DAYS` days ending at `before` (none: now), oldest first: his entries (but
 * one whose answer cites what he deleted) and the cards delivered in it, each with its state (`itemStateOf`); the
 * first page also holds Life's own open checks, as now (`c.at` when one has it), the steps of his he ended that he
 * can still undo, and `openQuestions`, the entries whose question still waits (`openQuestionsOf`). For his phone each open
 * card whose loudness is decided carries it (`pushLevel`, `none` for quiet); one without it is not decided in this read.
 * `earlier`: pass it as `before` for the page before, null when there is none. With `ifNot` its version, only `unchangedOf` it.
 */
export async function readLifeConversation(
  o: ThreadCaller & {
    beforeId?: number;
    before?: string;
    ifNot?: string;
    includeHidden?: boolean;
    /** Read to be given to a voice provider: what touches a subject he hid stays out, his own asks too. */
    isForProvider?: boolean;
    pushId?: string;
  } = {}
) {
  const now = clock();
  if (o.pushId) {
    return await readPushIdConversation(o.pushId, o, now);
  }
  const to = o.before ?? now.toISOString();
  const from = new Date(Date.parse(to) - PAGE_DAYS * DAY).toISOString();
  // The page's one wait. Everything it draws is read after it, in one go: a pause lets his deletion or answer land.
  // Open cards are on the first page alone.
  const awaited = await readAwaitedParts(
    now,
    o.isHisPhone === true && o.before === undefined
  );
  const { looks, people, pushLevels } = awaited;
  const hiddenNow = await readHiddenSubjectsNow(now);
  const visibility = o.includeHidden === true ? undefined : hiddenNow;
  const hiddenStamp =
    o.includeHidden === true ? "include-hidden" : (visibility?.stamp ?? "");
  const isHiddenCard = (c: RequestVisibilityTarget): boolean =>
    visibility !== undefined && visibility.isRequestHidden(c);
  const gone = deletionsNow().refs;
  const { entries, isOlder, nextEntryId, openQuestions, deleted } =
    readThreadStorePage(from, to, now, gone, o);
  const all = agentQuestionsNow(now);
  const offers = rateOffersOf(all);
  lap("thread", entries.length);
  // A card he answered since the open requests were read is closed, with its answer.
  const settled = new Set(
    all.filter((d) => d.state !== "open").map((d) => d.id)
  );
  const allOpen = awaited.allOpen.filter(
    (c) => isSafePaymentCard(c) && !settled.has(c.ref) && !isHiddenCard(c)
  );
  const open = new Map(allOpen.filter(isListedRequest).map((c) => [c.ref, c]));
  // Every card still open belongs to the first page, however old: what waits on him is never a page away.
  // Filter unsafe open payment cards before splitting `open` vs `closed` so withheld cards never reappear via `closedCardOf`.
  // One visibility rule (`DRAFT_READERS.lifeThread`): his history shows, a card he put off stays as `later`; a card
  // waiting its turn or deleted (its step's too) never shows, open or closed.
  const isShown = readDraftShown("lifeThread", now);
  const cards = all.filter(
    (d) =>
      (open.has(d.id) || d.state === "scheduled" ? !o.before : d.at >= from) &&
      d.at < to &&
      isShown(d) &&
      !isHiddenCard({
        draft: d.draft,
        matter:
          d.matter !== undefined && d.matter !== "" ? { id: d.matter } : null,
        subject: d.subject,
      })
  );
  const runningRead = readAgentServiceStore(
    (db) =>
      runningOf(
        db,
        cards.map((d) => d.id)
      ),
    new Set<string>()
  );
  const running =
    runningRead.state === "ok" ? runningRead.value : new Set<string>();
  lap("cards", cards.length);
  const scheduledList = cards.filter(
    (d) => !open.has(d.id) && d.state === "scheduled"
  );
  const scheduledAccess =
    scheduledList.length > 0 ? readAccessStatuses() : undefined;
  const scheduled = new Map(
    await Promise.all(
      scheduledList.map(
        async (d) =>
          [
            d.id,
            await scheduledCardProjectionOf(d, people, scheduledAccess),
          ] as const
      )
    )
  );
  const closed = cards.filter((d) => !open.has(d.id) && !scheduled.has(d.id));
  const closedReads =
    closed.length > 0
      ? {
          access: readAccessStatuses(),
          offers,
          ownMessages: isOwnersApp(o)
            ? readOwnMessagesOf(closed, { gone, now })
            : new Map(),
          people,
        }
      : null;
  const laterUntil = readLaterUntil(now);
  // Keep direct questions from the owner (`words` present) visible privately without unhiding; suppress unsolicited
  // notices/recaps (`words` absent) that cite hidden subjects.
  const visibleEntries = entries.filter(
    (e) =>
      !isGoneOf(gone, e) &&
      ((o.isForProvider !== true && e.words !== null && e.words !== "") ||
        !isThreadEntryTouchingHidden(e, visibility))
  );
  const promptSuggestion = promptSuggestionFor(visibleEntries, o.before);
  const setupTurnedOff = o.before === undefined ? turnedOffSetupOf() : [];
  const mainSession =
    o.before === undefined
      ? (() => {
          const { isRunning, sessionId } = readMainSessionActivity();
          return projectMainSessionForWire({
            isTurnRunning: isRunning,
            now,
            sessionId,
          });
        })()
      : undefined;
  const items = buildConversationItems({
    aboutReads: aboutReadsOf(all, gone, visibility),
    before: o.before,
    cards,
    closed,
    closedReads,
    ended: o.before ? [] : endedMoveItemsOf(readCorrections(), now, gone),
    caller: o,
    laterUntil,
    looks,
    open,
    pushLevels,
    running,
    scheduled,
    to,
    usageCtx: usageContextAt(now),
    visibleEntries,
    // Showing what he hid for a while never links a person he hid.
    withPeople: peopleLinkerOf(people, hiddenNow),
  });
  // An undated request is placed at `to`, the instant of the read: in the version, no two reads would ever match.
  const version = answerVersionOf(
    JSON.stringify(
      {
        hiddenStamp,
        items,
        deleted,
        mainSession,
        openQuestions,
        promptSuggestion,
        setupTurnedOff,
      },
      (key, value: unknown) => (key === "at" && value === to ? null : value)
    )
  );
  lap("page", items.length);
  if (o.ifNot === version) {
    return unchangedOf(version);
  }
  const withFiles = (item: (typeof items)[number]) =>
    item.kind === "ask"
      ? {
          ...item,
          requestForOwner: withRequestChatFiles(item.requestForOwner),
        }
      : item;
  const isOlderCard = all.some((d) => d.at < from);
  const shownItems = items.map(withFiles);
  lap("files");
  return {
    deleted: deleted.length ? deleted : undefined,
    earlier: isOlder || isOlderCard ? from : null,
    ...(nextEntryId === undefined
      ? {}
      : { nextEntries: { beforeId: nextEntryId, before: to } }),
    items: shownItems,
    // The first page's alone, for every page his phone holds: the entries whose question he can still tap.
    ...(o.before === undefined ? { openQuestions, setupTurnedOff } : {}),
    ...(mainSession !== undefined ? { mainSession } : {}),
    ...(promptSuggestion ? { promptSuggestion } : {}),
    askJoinGapMs: ASK_JOIN_GAP_MS,
    version,
  };
}

/** Life's own open request `c` as a thread item placed at `at`. */
const lifeRequestThreadItemOf = (
  c: RequestForOwner,
  at: string,
  laterUntil: ReturnType<typeof readLaterUntil>,
  looks: ReadonlyMap<string, MatterLook>
) => {
  const later = laterUntil(c.ref, c.deadline);
  return {
    at,
    isOpen: true,
    kind: "ask" as const,
    later: later ?? null,
    ref: c.ref,
    requestForOwner: withMatterIcons(requestWithEventZones(c), looks),
    state: itemStateOf({ isOpen: true, later, running: false }),
    timeZone: readEventZone(at),
  };
};

export { isGoneOf } from "../../agent-service-reads/thread-reads";

/** How many of his entries before the one handed an agent reads with it, within `DAY`. */
const AROUND = 10;

/**
 * The talk around his thread entry `entry`, as an agent given work from it reads it (`read_assignment_origin_conversation`): that
 * entry and up to `AROUND` before it within a day, his words and Life's answers with what each answer cited (`refs`: the
 * chats and messages it read, so the agent starts from them), oldest first; none he deleted (blanked, named by a
 * deletion, or citing what one removed), as `readLifeConversation` hides them.
 */
export function conversationAroundOf(db: Database, entry: number) {
  const at = shownEntryOf(db, entry)?.asked_at;
  if (!at) {
    return [];
  }
  const gone = deletionsNow().refs;
  return threadEntriesUpTo(
    db,
    entry,
    new Date(Date.parse(at) - DAY).toISOString(),
    at,
    AROUND
  )
    .filter((e) => !isGoneOf(gone, e))
    .toReversed()
    .map((e) => ({
      answer: e.answer,
      at: e.asked_at,
      ...(e.heardByVoice === null ? {} : { heardByVoice: e.heardByVoice }),
      id: e.id,
      refs: JSON.parse(e.refs) as string[],
      words: e.words,
    }));
}

/** Every string an entry's stored acts hold, whatever their kind (a receipt's line, saved words, words told an agent), but the refs. */
const actTextsOf = (acts: string): string[] => {
  const texts: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      texts.push(v);
    } else if (Array.isArray(v)) {
      for (const item of v) {
        walk(item);
      }
    } else if (typeof v === "object" && v !== null) {
      for (const [key, item] of Object.entries(v)) {
        if (key !== "ref") {
          walk(item);
        }
      }
    }
  };
  walk(JSON.parse(acts));
  return texts;
};

/** The lines he told Life that an entry saved: each one's own words are on it. */
const savedLineRefsOf = (acts: string) =>
  (receiptOfStored(acts)?.rows ?? []).flatMap(({ ref }) =>
    ref !== undefined && isSavedLineRef(ref) ? [ref] : []
  );

/** Whether a deletion's `holds` finds its words in entry `e`: its words, what was open as he wrote them (its reply header shows the title), answer, refs, and every text its acts hold, which can quote an earlier entry (saved words, words told an agent). */
export const isEntryHolding = (
  holds: Parameters<DeletionThreadReads["holding"]>[0],
  e: Pick<
    ThreadEntryRow,
    "acts" | "answer" | "heardByVoice" | "refs" | "screen" | "words"
  >
): boolean =>
  holds(
    [
      e.words,
      e.heardByVoice,
      titleOnScreenOf(e.screen),
      e.answer,
      ...actTextsOf(e.acts),
    ],
    [...(JSON.parse(e.refs) as string[]), ...savedLineRefsOf(e.acts)]
  );

/**
 * The thread entries not yet blanked whose words, answer or refs hold what a deletion removes (`holds`), his reminders, and the quiet
 * lines whose words hold it (an agent's `doing` may quote it): its preview's.
 * Every entry is read: a deletion is rare and the thread small (ponytail: a scan; by day if it ever grows large).
 */
export const threadEntriesHolding: DeletionThreadReads["holding"] = (holds) => {
  const read = readAgentServiceStore(
    (db) => ({
      entries: undeletedThreadEntriesOf(db),
      quiet: quietLinesOf(db),
      reminders: undeletedReminders(db),
    }),
    { entries: [], quiet: [], reminders: [] },
    // A deletion finds its copies while the agent service is off too.
    true
  );
  const { entries, quiet, reminders } =
    read.state === "ok"
      ? read.value
      : { entries: [], quiet: [], reminders: [] };
  return [
    ...entries.flatMap((e): DeletionCopy[] =>
      isEntryHolding(holds, e)
        ? [{ id: threadEntryRefOf(e.id), kind: "thread entry" }]
        : []
    ),
    ...quiet.flatMap((q): DeletionCopy[] =>
      holds([q.doing], [])
        ? [{ id: quietLineRefOf(q), kind: "quiet line" }]
        : []
    ),
    // A reminder goes with the ask that set it, and with any words it holds.
    ...reminders.flatMap((r): DeletionCopy[] =>
      holds(
        [
          r.said,
          r.title,
          r.line ?? "",
          r.before ?? "",
          JSON.stringify(r.schedule),
        ],
        [
          r.id,
          ...(r.asked_entry === null ? [] : [threadEntryRefOf(r.asked_entry)]),
        ]
      )
        ? [{ id: r.id, kind: "reminder" }]
        : []
    ),
  ];
};

/** What a deletion reads of the thread (`DeletionThreadReads`): the entries holding its words, and one entry's words while he still sees it. */
export const deletionThreadReads: DeletionThreadReads = {
  entryWords: (entry) => {
    const read = readAgentServiceStore(
      (db) => {
        const e = shownEntryOf(db, entry);
        return e ? (e.words ?? e.heardByVoice ?? "") : undefined;
      },
      undefined,
      true
    );
    return read.state === "ok" ? read.value : undefined;
  },
  holding: threadEntriesHolding,
  reminderWords: (id) => {
    const read = readAgentServiceStore(
      (db) => reminderById(db, id)?.title,
      undefined,
      true
    );
    return read.state === "ok" ? read.value : undefined;
  },
  saidAloud: (ref, words) => {
    const read = readAgentServiceStore(
      (db) =>
        undeletedThreadEntriesOf(db).some(
          (e) =>
            // Heard by the pendant, or sent from the "Hey Life" bubble, which has only its wake.
            ((e.askKey !== null && SPOKEN_KEY.test(e.askKey)) ||
              e.wakeStart !== null) &&
            savedLineRefsOf(e.acts).includes(ref) &&
            e.words !== null &&
            // A saved quote may stop mid-word (`locate` took it); a short one needs whole words.
            (locate(words, [e.words]) !== null ||
              holdsWholeWords(e.words, words))
        ),
      false,
      true
    );
    return read.state === "ok" && read.value;
  },
};

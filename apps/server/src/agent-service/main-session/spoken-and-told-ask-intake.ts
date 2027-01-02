import {
  assignmentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import {
  isSuperseded,
  forwardedAskReceiptOf,
  openTakerOf,
  toldToOf,
} from "../../agent-service-reads/forwarded-ask-reads";
import { reportToDeveloper } from "../../core/developer-reporting";
import { readLines } from "../../core/file-lines";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { ownerWorkSince } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { readAskForRef } from "../../host/acts/asks";
import { readHeyLifeRequestEnd } from "../../host/status/hey-life-request-end";
import type { HeyLifeRequestEndResult } from "../../host/status/hey-life-request-end";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { parseLedgerEntry } from "../../memory/ledger/read-ledger";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { LEDGER } from "../../memory/store/memory-paths";
import { localTime } from "../../memory/time/zone-store";
import type { LedgerEntry, MarkedWakeEnd } from "../../records/ledger-entry";
import { isSpokenOrForwardedOwnerAsk } from "../../records/ledger-entry";
import { readOwnerVoiceState } from "../../voice-server/teach-owner-voice";
import { hasRequestClosedBetween } from "../../voice-server/voice-server-speech";
import { parseTurnRef } from "../../voice-server/voice-turns";
import { PressTurns } from "../../wire/main-session-wire";
import { roleAssignmentOf, roleStartBlockOf } from "../assignments/role-agents";
import type { AgentService } from "../store/agent-service-writes";
import {
  queue,
  readSpokenAndForwardedOwnerAsksCursor,
  recordToldWork,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { moveHandedWork } from "../store/handed-results";
import { postLiveActivities, trackLiveActivity } from "./live-activities";
import { askLife, isAsking, wakeDismissalLineOf } from "./main-session";
import {
  askEntryOf,
  endEntryWith,
  isWakeAfterCancel,
  openEntry,
  recordWakeDismissedEntry,
  tappedEntryHolding,
} from "./thread-entries";
import { sendThreadReceipt, startThreadPushRetries } from "./thread-pushes";

// The agent service's one intake of his asks of the agent service in the ledger, of two kinds (`isSpokenOrForwardedOwnerAsk` takes both), each tick:
// his spoken asks ("hey Life", `host/watcher/hear.ts`) and the told asks (below). Its stored cursor keeps
// its old name, `spoken-asks`. Every spoken ask is one ask of the main session, as his words through Ask Life are (his decision of 27 Nov
// 2026: "The main session"; it hands work on with `forward_owner_ask_to_agent`), and always ends with something he sees (his "Yes,
// always reply" of that day): its thread entry, opened with one push that Life heard him, then its
// answer or its error (`askLife`). Its receipt is that entry (`ask_key`: the ask's id), so an ask is asked once;
// it waits in the cursor until its entry is answered. One cut by a restart (its turn begun, held by no process) ends
// with a line saying so, never asked again (`storedAnswerOf`): its acts would run twice. His words the main session handed to one agent
// (`after.to`, `forward_owner_ask_to_agent`) go to that assignment, else its agent's open one, else (its agent ended) to a new
// worker's, registered on the worker brief (`roleAssignmentOf`); these are the told asks, their receipt their `ask.told` event row, looked for across every agent. An assignment
// that closes gives back what it never handed (`giveBack`). From its own cursor, at most `ROWS_PER_TICK` new lines a
// tick, plus the asks that wait; never dropped, no age limit.

const ROWS_PER_TICK = 1000;

/**
 * Where his words told to assignment `to` go: there while it is open, else its agent's open assignment on the same
 * matter (or both off-matter) outside requests-only mode; no destination when there is none or its agent moved to
 * another matter (they go to a new worker, `roleAssignmentOf`).
 */
function toldPlaceOf(
  db: AgentService["db"],
  to: string,
  matterNow: (id: string) => string
) {
  const s = assignmentOf(db, to);
  if (!s || s.closed_at === null) {
    return s?.id ?? null;
  }
  const now =
    ownerWorkSince() === undefined
      ? currentAssignmentOf(db, s.agent_id)
      : undefined;
  if (now?.closed_at !== null) {
    return undefined;
  }
  if (s.matter_id === null && now.matter_id === null) {
    return now.id;
  }
  if (s.matter_id === null || now.matter_id === null) {
    return undefined;
  }
  return matterNow(s.matter_id) === matterNow(now.matter_id)
    ? now.id
    : undefined;
}

/** A told ask's `ask.told` facts: where his words are and the assignment they were told to, never the words. */
const payloadOf = (a: LedgerEntry, to: string, place?: string) => ({
  ...(to === place &&
    a.after.subjectRef !== undefined && { subjectRef: a.after.subjectRef }),
  ask: a.id,
  at: a.instruction?.at ?? a.at,
  by: { to, why: "told" as const },
});

/**
 * Why spoken ask `a` opens no entry of its own, when it never will: a silent marked-wake end already closed
 * its recording (final: never re-credited), or his tap's entry holds it (`entryId`). Pure; the tick tells
 * spoken health once (`spoken.dropped`).
 */
const droppedOf = (db: AgentService["db"], a: LedgerEntry) => {
  if (isAfterSilentMarkedWakeEnd(a)) {
    return { why: "ended silently" as const };
  }
  const held = sentByTapOf(db, a);
  if (held === undefined) {
    return undefined;
  }
  if (held.isCancelled) {
    return { entryId: held.id, why: "cancelled by owner" as const };
  }
  return laterWordsOf(db, a, held.sentAt) !== undefined
    ? undefined
    : { entryId: held.id, why: "sent by tap" as const };
};

/** Each turn of ask `a` with words, when the hearing put several in it. */
const turnsSaidOf = (a: LedgerEntry) =>
  (Array.isArray(a.after.turnsSaid) ? a.after.turnsSaid : []).flatMap(
    (t: unknown) =>
      typeof t === "object" &&
      t !== null &&
      "at" in t &&
      "quote" in t &&
      typeof t.at === "string" &&
      typeof t.quote === "string" &&
      t.quote !== ""
        ? [{ at: t.at, quote: t.quote }]
        : []
  );

/**
 * The turns of spoken ask `a` he said after his tap or speech-end send went (`sentAt`, ms), when the send holds it and
 * one span held both (both recordings heard together): what he said after it is words of their own, asked as a
 * continuation, never dropped with the words the send already took — unless a later verified send or cancellation
 * already covers that turn (`tappedEntryHolding`), or his request had closed before it (`hasRequestClosedBetween`).
 */
const laterWordsOf = (
  db: AgentService["db"],
  a: LedgerEntry,
  sentAt: number
) => {
  const later = turnsSaidOf(a).filter(
    (t) =>
      Date.parse(t.at) > sentAt &&
      tappedEntryHolding(db, { saidAt: t.at }) === undefined &&
      !hasRequestClosedBetween(a.instruction?.at ?? a.at, t.at)
  );
  const first = later[0];
  return first && { at: first.at, words: later.map((t) => t.quote).join(" ") };
};

/**
 * The turns of ask `a` left to ask when not all of them are: those after the send that holds it (`isLater`), or, when
 * none holds it, those outside what he dropped with his × (`dropWakeRest`), a turn before its own "Hey Life" counting as
 * said there. Undefined: it is asked whole.
 */
const turnsLeftOf = (db: AgentService["db"], a: LedgerEntry) => {
  const held = sentByTapOf(db, a);
  if (held) {
    const later = held.isCancelled
      ? undefined
      : laterWordsOf(db, a, held.sentAt);
    return later && { ...later, isLater: true };
  }
  if (a.after.trigger === "press") {
    return undefined;
  }
  const { wakeStart } = a.after;
  const said = turnsSaidOf(a).map((t) => ({
    ...t,
    held: tappedEntryHolding(db, {
      saidAt:
        typeof wakeStart === "string" &&
        Date.parse(t.at) < Date.parse(wakeStart)
          ? wakeStart
          : t.at,
    }),
  }));
  const isHeld = (t: (typeof said)[number]) =>
    t.held !== undefined &&
    !(
      t.held.isCancelled &&
      typeof wakeStart === "string" &&
      isWakeAfterCancel(wakeStart, t.held.sentAt)
    );
  const left = said.filter((t) => !isHeld(t));
  const [first] = left;
  return first && said.some((t) => isHeld(t) && t.held?.isCancelled === true)
    ? {
        at: first.at,
        isLater: false,
        words: left.map((t) => t.quote).join(" "),
      }
    : undefined;
};

/** Batch wake asks currently undergoing fast intent screening: retained in `cursor.waiting` until settled. */
const screeningBatchOf = new WeakMap<AgentService["db"], Set<string>>();

const isScreeningBatch = (db: AgentService["db"], id: string) =>
  screeningBatchOf.get(db)?.has(id) === true;

/** Whether ask `a` needs nothing more here: told and received, or spoken and its entry answered or deleted, or dropped. */
function isSettled(db: AgentService["db"], a: LedgerEntry) {
  const to = toldToOf(a);
  if (typeof to === "string" && to !== "") {
    return isSuperseded(db, to, a) || Boolean(forwardedAskReceiptOf(db, a.id));
  }
  if (isScreeningBatch(db, a.id)) {
    return false;
  }
  const e = askEntryOf(db, a.id);
  if (!e) {
    return droppedOf(db, a) !== undefined;
  }
  return (e.deleted_at ?? "") !== "" || (e.answered_at ?? "") !== "";
}

/**
 * A silent marked-wake end (`markedWakeEnd`) is final: any non-press spoken ask on a turn of that recording
 * never re-credits or runs it. Only his own "That was me" on it does (`confirmed-wake.ts`).
 */
const isAfterSilentMarkedWakeEnd = (a: LedgerEntry): boolean => {
  if (
    a.after.markedWakeEnd !== undefined ||
    a.after.trigger === "press" ||
    a.after.ownerConfirmed === true
  ) {
    return false;
  }
  const ref = a.instruction?.ref;
  const jobId =
    ref !== undefined && ref !== "" ? parseTurnRef(ref)?.jobId : undefined;
  return (
    jobId !== undefined &&
    readAskForRef(`wake:${jobId}`)?.after.markedWakeEnd !== undefined
  );
};

/**
 * A spoken ask (or a marked wake's end) said while a wake he sent by his tap in the bubble stood: from that wake's
 * start to his tap (`tappedEntryHolding`), whichever wake of his ask it came from, with a matched wake mark or none,
 * said at its matched wake's start (talk just before "Hey Life" starts its first turn earlier; `saidAtOf`).
 * The entry his tap (or his phone's send at his speech end) made is its answer, so it opens none; words he said after
 * that send are asked on their own, as a continuation, whether the hearing put them in a span of their own or in the
 * same span (`laterWordsOf`). A press is his own act and always runs.
 */
const sentByTapOf = (db: AgentService["db"], a: LedgerEntry) =>
  a.after.trigger === "press"
    ? undefined
    : tappedEntryHolding(db, {
        ...(typeof a.after.rootWakeStart === "string" && {
          rootWakeStart: a.after.rootWakeStart,
        }),
        saidAt: a.instruction?.at ?? a.at,
        ...(a.timing?.ended !== undefined && { saidEnd: a.timing.ended }),
        ...(typeof a.after.wakeStart === "string" && {
          wakeStart: a.after.wakeStart,
        }),
      });

/** When and where spoken ask `a` was said, when the hearing recorded it: its local time, conversation, turn and trigger, and whether someone else spoke in between. */
const spokenOf = (a: LedgerEntry) => {
  const { conversation, trigger, turns } = a.after;
  const turn = Array.isArray(turns) ? turns[0] : undefined;
  const how =
    trigger === "press"
      ? ("press" as const)
      : trigger === "continuation"
        ? ("continuation" as const)
        : ("wake" as const);
  const at = localTime(a.instruction?.at ?? a.at);
  // Someone else spoke between his words (`hear-wake-words.ts`): only that fact, never their words.
  const between = {
    ...(a.after.interjected === true && { interjected: true as const }),
    // Refused for its voice, then his tap said it was him.
    ...(a.after.ownerConfirmed === true && { confirmedAt: localTime(a.at) }),
  };
  return typeof conversation === "string" && typeof turn === "number"
    ? { at, conversation, ...between, trigger: how, turn }
    : { at, ...between, trigger: how };
};

/** What he sees on a spoken ask said before his requests-only boundary (`ownerWorkSince`). */
const TOO_OLD = "That request was too old. Say it again if you still want it.";

/** What he sees on words heard with low confidence (his misheard wake): no turn runs on them. */
export const NOT_SURE = "Life wasn't sure that was for it. Say it again.";

/** The profile was ready, but this wake was not recognized as his. */
export const VOICE_UNVERIFIED =
  "Life didn’t recognize your voice. Say “Hey Life” to try again.";

/** What he sees when a wake his phone marked ended with no ask of his words (`markedWakeEnd`): never anyone's words. */
export const MARKED_WAKE_ENDS: Record<MarkedWakeEnd, string> = {
  noRequest: "Life didn't hear “Hey Life”, so it did nothing.",
  notYou: "That wasn't your voice, so Life did nothing.",
  voiceUnknown: VOICE_UNVERIFIED,
  wordsFailed: "Your words didn't come through. Say it again.",
};

/**
 * Whether `a` ended with nothing to tell him: his phone thought it heard "Hey Life", and the hearing found none in his
 * words or a voice that is not known as his. Mostly talk or a TV, so it stands in his thread and its Live Activity ends,
 * with no notification (the owner, 25 Dec 2026). Lost words, and a voice Life was never taught, still notify.
 */
const isFalseWake = (a: LedgerEntry, needsProfile: boolean) =>
  !needsProfile &&
  a.after.markedWakeEnd !== undefined &&
  a.after.markedWakeEnd !== "wordsFailed";

/** Only a current profile check can say whether setup would help. */
export const VOICE_NOT_SET_UP =
  "Life didn’t know your voice yet, so it did nothing.";
export const VOICE_UNCHECKED =
  "Life couldn’t check your voice. Say “Hey Life” to try again.";
const CHECK_VOICE = Symbol("unverified voice");
const wakeFailures = new Map([
  [VOICE_UNVERIFIED, "wake_voice_unverified"],
  [VOICE_UNCHECKED, "wake_voice_unverified"],
  [VOICE_NOT_SET_UP, "wake_voice_not_set_up"],
  [MARKED_WAKE_ENDS.noRequest, "wake_no_request"],
  [MARKED_WAKE_ENDS.wordsFailed, "wake_transcript_failed"],
] as const);

const MARKED_WAKE_LINES = new Map<unknown, string>(
  Object.entries(MARKED_WAKE_ENDS)
);

/** Why spoken ask `a` should end without starting a turn, or undefined when ready for the main session. */
const spokenRejectionOf = (
  a: LedgerEntry
): string | typeof CHECK_VOICE | undefined => {
  if (a.after.trigger === "press") return undefined;
  const ended = MARKED_WAKE_LINES.get(a.after.markedWakeEnd);
  if (ended !== undefined) {
    return a.after.markedWakeEnd === "voiceUnknown" ? CHECK_VOICE : ended;
  }
  const said = Date.parse(a.instruction?.at ?? a.at);
  const since = ownerWorkSince();
  // However old, it runs, told when it was said (the owner's decision of 19 Dec 2026); "already received" stops repeats.
  if (since !== undefined && said < Date.parse(since)) {
    return TOO_OLD;
  }
  if (a.why === "speaker not identified" && a.after.confidence === "low") {
    return CHECK_VOICE;
  }
  return a.after.confidence === "low" ? NOT_SURE : undefined;
};

function dispatchSpokenAsk(
  agentService: AgentService,
  a: LedgerEntry,
  before: ReturnType<typeof askEntryOf>,
  left: ReturnType<typeof turnsLeftOf>
) {
  const { db } = agentService;
  const instruction = a.instruction;
  const press =
    a.after.trigger === "press" &&
    instruction?.ref.startsWith("press:") === true
      ? {
          at: instruction.at,
          id: instruction.ref.slice("press:".length),
          turns: PressTurns.parse(a.after.pressTurns ?? []),
        }
      : undefined;
  const answered = askLife(
    agentService,
    {
      // His tap stood in for the voice check: a message these words ask for waits for his Send.
      ...(a.after.ownerConfirmed === true && { isPartlyUnconfirmed: true }),
      key: a.id,
      press,
      spoken:
        left?.isLater === true
          ? { ...spokenOf(a), at: localTime(left.at), trigger: "continuation" }
          : spokenOf(a),
      words: left?.words ?? a.instruction?.quote ?? "",
    },
    () => undefined
  );
  // Receipt push fires only once the thread entry is durably registered.
  // When the phone's on-device wake detector already showed instant local "On it." (`wakeStart`, its mark's start),
  // skip the redundant server `thread.heard` push (avoiding a duplicate banner) and mark receipt
  // satisfied for spoken-health.
  const registeredId = askEntryOf(db, a.id)?.id;
  let heard: Promise<void> | undefined;
  if (!before && registeredId !== undefined) {
    if (typeof a.after.wakeStart === "string") {
      log("spoken.direct", { askId: a.id, entryId: registeredId });
    } else {
      heard = sendThreadReceipt(db, registeredId);
    }
  }
  Promise.all([answered, heard])
    .then(() => startThreadPushRetries(db, registeredId))
    .catch((error: unknown) =>
      log("agent-service.asks", { ...errorOf(error), ok: false, what: "main" })
    );
}

/**
 * Spoken ask `a`, asked of the main session unless this process waits on it: one receipt push once the entry is
 * registered (`thread:<id>`), grounded step progress recorded as real tool steps arrive, then one outcome push with
 * the same pushId/collapse-id so APNs replaces the receipt with the answer or failure on iPhone and Watch. Zero owner
 * text leaves through APNs; the phone's notification service fetches the private preview locally.
 */
function askSpoken(
  agentService: AgentService,
  a: LedgerEntry,
  why: string | undefined,
  needsProfile = false
) {
  const { db } = agentService;
  if (isAsking(agentService, a.id) || isScreeningBatch(db, a.id)) {
    return;
  }
  const before = askEntryOf(db, a.id);
  if (why !== undefined) {
    const asked = { key: a.id, words: a.instruction?.quote };
    const id = before?.id ?? openEntry(db, asked);
    trackLiveActivity(db, asked, id);
    const isQuiet = isFalseWake(a, needsProfile);
    // A refusal goes straight to its outcome, with no receipt due; a quiet one owes no push at all.
    log("spoken.direct", { askId: a.id, entryId: id, isQuiet });
    endEntryWith(db, id, why, true, isQuiet);
    // Privacy: fixed failure only to PostHog EU under Share error reports. No speech or speaker data.
    const failure = wakeFailures.get(why);
    if (failure !== undefined) {
      reportToDeveloper(
        LIFE_STATE_DIR,
        failure,
        Date.parse(a.instruction?.at ?? a.at)
      );
    }
    startThreadPushRetries(db, id);
    void postLiveActivities(db);
    return;
  }
  // Not waited for: a turn of minutes never holds the tick.
  // Held by a send that took its first turns: only what he said after it, as a continuation. Never what he dropped.
  const left = turnsLeftOf(db, a);
  const words = left?.words ?? a.instruction?.quote ?? "";
  const shouldScreen =
    before === null &&
    a.after.trigger !== "press" &&
    a.after.trigger !== "continuation" &&
    left?.isLater !== true &&
    words.trim() !== "";
  if (shouldScreen) {
    const screening = screeningBatchOf.get(db) ?? new Set<string>();
    screeningBatchOf.set(db, screening);
    screening.add(a.id);
    void readHeyLifeRequestEnd([words])
      .catch((): HeyLifeRequestEndResult => ({ last: null }))
      .then((screened) => {
        screening.delete(a.id);
        if (
          isAsking(agentService, a.id) ||
          askEntryOf(db, a.id) !== null ||
          droppedOf(db, a) !== undefined
        ) {
          return;
        }
        const dismissal = wakeDismissalLineOf(screened.intent);
        if (dismissal !== undefined) {
          const wakeStart =
            typeof a.after.wakeStart === "string"
              ? a.after.wakeStart
              : typeof a.after.rootWakeStart === "string"
                ? a.after.rootWakeStart
                : undefined;
          const id = recordWakeDismissedEntry(db, {
            error: dismissal,
            key: a.id,
            wakeSentAt: a.timing?.ended ?? a.at,
            wakeStart,
          });
          trackLiveActivity(db, { key: a.id, wakeStart }, id);
          log("spoken.direct", { askId: a.id, entryId: id, isQuiet: true });
          void postLiveActivities(db);
          return;
        }
        dispatchSpokenAsk(agentService, a, null, turnsLeftOf(db, a));
      })
      .catch((error: unknown) => {
        screening.delete(a.id);
        log("agent-service.asks", {
          ...errorOf(error),
          ok: false,
          what: "screen",
        });
      });
    return;
  }
  dispatchSpokenAsk(agentService, a, before, left);
}

/** Receives his new asks of the agent service, each once: a spoken one asked of the main session, a told one queued for its agent. */
export async function receiveSpokenAndForwardedOwnerAsks(
  agentService: AgentService
) {
  const { db } = agentService;
  startThreadPushRetries(db);
  const cursor = readSpokenAndForwardedOwnerAsksCursor(db);
  // Its page's lines only (`readLines`): a tick parses no more of the ledger than it reads.
  const rows = Array.from(
    readLines(LEDGER, cursor.line, cursor.line + ROWS_PER_TICK),
    parseLedgerEntry
  );
  const candidates = [
    ...cursor.waiting.flatMap((id) => readLedgerAskById(id) ?? []),
    ...rows.flatMap((a) => (a && isSpokenOrForwardedOwnerAsk(a) ? [a] : [])),
  ];
  const pending = (a: LedgerEntry) => {
    const dropped =
      toldToOf(a) === undefined && askEntryOf(db, a.id) === null
        ? droppedOf(db, a)
        : undefined;
    if (dropped) {
      // Told once, as the tick drops it: spoken health owes it no entry.
      log("spoken.dropped", { askId: a.id, ...dropped });
      return false;
    }
    return !isSettled(db, a);
  };
  // A paused service may see both the initial low-confidence wake and its confirmation together.
  const all = [...new Map(candidates.map((a) => [a.id, a])).values()].filter(
    pending
  );
  // Keep the order of the wakes. Only a voice refusal needs the check, at most once per batch.
  let checked: Awaited<ReturnType<typeof readOwnerVoiceState>> | undefined;
  for (const a of all) {
    if ((toldToOf(a) ?? "") !== "") continue;
    let why = spokenRejectionOf(a);
    if (checked === undefined && why === CHECK_VOICE) {
      checked = await readOwnerVoiceState(1);
      why = spokenRejectionOf(a);
    }
    // A cancellation or a newer tap during the read owns that wake.
    if (checked && !pending(a)) continue;
    if (why !== CHECK_VOICE) {
      askSpoken(agentService, a, why);
      continue;
    }
    const state = checked?.state;
    const reason =
      state === "needed"
        ? VOICE_NOT_SET_UP
        : state === "ready"
          ? VOICE_UNVERIFIED
          : VOICE_UNCHECKED;
    askSpoken(agentService, a, reason, state === "needed");
  }
  let resolvedMerges: ((id: string) => string) | undefined;
  const matterNow = (id: string) => (resolvedMerges ??= readMergedInto())(id);
  const told = all.flatMap((a) => {
    const to = toldToOf(a);
    return typeof to === "string" && to !== ""
      ? [{ a, place: toldPlaceOf(db, to, matterNow), to }]
      : [];
  });
  db.transaction(() => {
    for (const { a, place } of told) {
      recordToldWork(db, a);
      if (typeof place === "string" && place !== "") {
        // Told to one that closed unread: its result is owed by the one that takes it.
        moveHandedWork(db, a.id, place);
      }
    }
    queue(
      db,
      ASK_TOLD,
      told.flatMap(({ a, place, to }) =>
        typeof place === "string" && place !== ""
          ? [
              {
                assignment: place,
                eventId: a.id,
                payload: payloadOf(a, to, place),
              },
            ]
          : []
      )
    );
  })();
  const since = ownerWorkSince();
  const orphans = told.filter(
    ({ place, a }) =>
      (place ?? "") === "" &&
      (since === undefined ||
        Date.parse(a.instruction?.at ?? a.at) >= Date.parse(since))
  );
  if (orphans.length > 0) {
    let newest = "";
    for (const { a } of orphans) {
      if (a.at > newest) {
        newest = a.at;
      }
    }
    const blocked = await roleStartBlockOf(
      agentService,
      "worker",
      () => newest
    );
    try {
      db.transaction(() => {
        // His words told to one ended assignment stay together, also across ticks: two workers would act on them at once.
        const places = new Map<string, ReturnType<typeof roleAssignmentOf>>();
        queue(
          db,
          ASK_TOLD,
          orphans.flatMap(({ a, to }) => {
            if (forwardedAskReceiptOf(db, a.id)) {
              return [];
            }
            const taker = places.has(to)
              ? undefined
              : openTakerOf(db, to, since);
            const target =
              places.get(to) ??
              (taker === undefined ? undefined : { assignment: taker }) ??
              roleAssignmentOf(agentService, "worker", undefined, blocked);
            places.set(to, target);
            if ("assignment" in target) {
              moveHandedWork(db, a.id, target.assignment);
            }
            return "assignment" in target
              ? [
                  {
                    assignment: target.assignment,
                    eventId: a.id,
                    payload: payloadOf(a, to),
                  },
                ]
              : [];
          })
        );
      })();
    } catch (error) {
      // Registering the worker failed: its asks wait for the next tick.
      log("agent-service.asks", { ...errorOf(error), ok: false });
    }
  }
  // The cursor as it stands now (an assignment that closed meanwhile gave asks back into it), in one transaction.
  const waiting = db.transaction(() => {
    const ids = [
      ...new Set([
        ...readSpokenAndForwardedOwnerAsksCursor(db).waiting,
        ...all.map((a) => a.id),
      ]),
    ].filter((id) => {
      const a = readLedgerAskById(id);
      return a ? !isSettled(db, a) : false;
    });
    saveSpokenAndForwardedOwnerAsksCursor(db, {
      line: cursor.line + rows.length,
      waiting: ids,
    });
    return ids;
  })();
  if (all.length > 0) {
    log("agent-service.asks", {
      received: all.length - waiting.length,
      waiting,
    });
  }
}

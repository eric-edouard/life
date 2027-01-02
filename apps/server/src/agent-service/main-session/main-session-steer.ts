import { isAssistantEntry } from "../../agent-service-reads/forwarded-ask-reads";
import { isQuestionAskKey } from "../../agent-service-reads/open-questions";
import { isEntryOpen } from "../../agent-service-reads/thread-history-reads";
import { deletionsNow } from "../../memory/corrections/corrections";
import { threadEntryRefOf } from "../../memory/refs/refs";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import {
  errorAnswerOf,
  hisOwnWordsOf,
  NO_ANSWER,
  PENDANT_PAUSED,
} from "../../wire/main-session-wire";
import type { Runtime } from "../contracts/contract";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import {
  linkThreadEntryTurn,
  unlinkThreadEntryTurn,
} from "../store/thread-writes";
import type { ActiveAsk } from "./ask-registry";
import { currentAskOf, owePushIfAway } from "./ask-registry";
import { isIsolatedAccess } from "./main-session-fresh";
import type {
  openItemsDigestOf,
  ToldOpenItems,
} from "./main-session-open-items";
import type { Ask, SteeredTurnEntry } from "./main-session-prompt";
import { steeredOf } from "./main-session-prompt";
import type { FollowUp, TurnState } from "./main-session-turn-state";
import { askScopeOfAsk, screenKeyOf } from "./main-session-turn-state";
import { STOPPED } from "./main-turn-end";
import { answerEntry, endEntryWith, recordTold } from "./thread-entries";

/** What he sees on words that may never have reached the model: only he sends them again. */
const UNSURE = "Life may not have got this. Send it again if it still matters.";

export const NOTHING = { refs: [], text: "" };

/** Resolves when `before` settles, or at once with `"aborted"` if `signal` aborts while it waits. */
async function waitForTurn(
  before: Promise<unknown>,
  signal: AbortSignal
): Promise<"ready" | "aborted"> {
  if (signal.aborted) {
    return "aborted";
  }
  const abort = Promise.withResolvers<"aborted">();
  const onAbort = () => abort.resolve("aborted");
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([
      abort.promise,
      (async (): Promise<"ready" | "aborted"> => {
        await Promise.allSettled([before]);
        return signal.aborted ? "aborted" : "ready";
      })(),
    ]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

const markHandleOpening = (handle: ActiveAsk): void => {
  handle.launched = Promise.withResolvers<void>();
  handle.phase = "opening";
};

/**
 * How his message `entry` ends with a turn whose end is told on another of his messages (`ran`): with what Life had said
 * on it (`left`), else that the pendant was paused, else with no words of its own beside that one's answer, or the same failure.
 */
export const endOfMessage = (
  entry: number,
  ran: MainSessionAnswer,
  { isPendantPaused, isUnsure }: Pick<FollowUp, "isPendantPaused" | "isUnsure">,
  left: { refs: string[]; text: string }
): MainSessionAnswer => {
  if (left.text) {
    return { acts: [], entry, kind: "reply", ...left };
  }
  if (ran.kind === "error") {
    return errorAnswerOf(
      entry,
      ran.what,
      ran.code === "blocked" || ran.code === "interrupted" ? ran.code : null,
      ran.action
    );
  }
  if (isPendantPaused === true) {
    return { acts: [], entry, kind: "reply", refs: [], text: PENDANT_PAUSED };
  }
  if (isUnsure) {
    return errorAnswerOf(entry, UNSURE);
  }
  // That his pendant was paused answers the press alone, never what else he asked.
  return ran.text === PENDANT_PAUSED
    ? errorAnswerOf(entry, NO_ANSWER)
    : { acts: [], entry, kind: "reply", replyEntry: ran.entry, ...NOTHING };
};

/** Stores that end on `end.entry`, in the turn's own settlement; one answered on its own before (`answerFollowUp`) keeps that answer. */
export const storeEnd = (
  db: AgentService["db"],
  entry: number,
  end: MainSessionAnswer,
  storedError?: string
): void => {
  if (!isEntryOpen(db, entry)) {
    return;
  }
  if (end.kind === "reply") {
    // The turn's last answer tells him.
    answerEntry(db, entry, end);
    return;
  }
  endEntryWith(db, entry, storedError ?? end.what, true);
  owePushIfAway(db, entry, "thread.failed");
};

/**
 * A wake for a busy agent steers its running turn; it never queues (his ruling of 4 Dec 2026): ask `ask` goes into the
 * main session's turn opening or running, and ends with it. Words its runtime refuses are offered again at the turn's next
 * step, in order, or to its successor once it ended; his Stop ends the wait. Undefined when no turn is left to steer: the ask has
 * claimed the next (`opening`) and opens it.
 */
export async function steerIntoTurn(
  db: AgentService["db"],
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer | undefined> {
  let isWaiting = false;
  for (
    let running = currentAskOf.get(db);
    running?.launched;
    running = currentAskOf.get(db)
  ) {
    const isSameMode =
      running.accessMode === (isIsolatedAccess() ? "isolated" : "full");
    const opening = running.phase === "opening" ? running.launched : undefined;
    const steer =
      isSameMode && opening === undefined && running.ended !== undefined
        ? running.steer
        : undefined;
    const taken = await steer?.(ask, entry, say);
    if (taken !== undefined && running.ended !== undefined) {
      asked();
      say({ entry, kind: "thinking" });
      handle.phase = "running";
      const sharedTurn = running;
      handle.cancelRun = async () => {
        // Stop on a steered ask stops the shared turn, too. Runtime fences never abort this owner signal.
        sharedTurn.abort.abort();
        await sharedTurn.cancelRun?.();
      };
      // A Stop that came while the steer was on its way stops the turn it went into.
      if (handle.abort.signal.aborted) {
        await handle.cancelRun();
      }
      // Its own answer, given before the turn ends or with it; a turn that ends without one ends it the same.
      const end = await Promise.race([
        taken.answered.promise,
        running.ended.then((ran) => endOfMessage(entry, ran, taken, NOTHING)),
      ]);
      handle.failureCategory = sharedTurn.failureCategory;
      return end;
    }
    if (!(opening || isWaiting)) {
      isWaiting = true;
      say({ kind: "status", state: "queued" });
    }
    const waited = await waitForTurn(
      opening
        ? opening.promise
        : isSameMode
          ? Promise.race([
              running.ended ?? running.launched.promise,
              ...(running.moved ? [running.moved.promise] : []),
            ])
          : (running.ended ?? running.launched.promise),
      handle.abort.signal
    );
    if (waited === "aborted") {
      // Keyed Stop while waiting: end now, claiming no turn.
      endEntryWith(db, entry, STOPPED, true);
      return { entry, kind: "error", what: STOPPED };
    }
  }
  // No turn: this ask claims the next before any await, so the asks woken with it steer into it.
  handle.accessMode = isIsolatedAccess() ? "isolated" : "full";
  markHandleOpening(handle);
  currentAskOf.set(db, handle);
  return undefined;
}

/** His words of ask `ask` on entry `entry`, as its turn counts them (`hisWordsIn`). */
export const askWordsOf = (
  db: AgentService["db"],
  ask: Ask,
  entry: number
): TurnState["words"][number] => ({
  ask: askScopeOfAsk(ask.key, entry),
  isFromConnectedAssistant:
    ask.fromConnectedAssistant === true || isAssistantEntry(db, entry),
  isLive: ask.input === "live",
  isSpoken: ask.spoken !== undefined || ask.input === "live",
  isPendantPaused: ask.press?.isPaused === true,
  isPress: ask.press !== undefined,
  isTap:
    (ask.press !== undefined && ask.words === "") ||
    ask.tap === true ||
    isQuestionAskKey(ask.key ?? null),
  screen: screenKeyOf(ask.screen),
  text: ask.press
    ? ask.words === ""
      ? (ask.pressInstruction ?? "")
      : (ask.words ?? "")
    : hisOwnWordsOf(ask),
});

/** Still-open original ask and confirmed, unanswered, non-deleted steered entries of this turn, oldest first. */
export const openTurnEntriesOf = (
  db: AgentService["db"],
  state: TurnState,
  excludeEntry?: number
): SteeredTurnEntry[] => {
  const gone = deletionsNow().refs;
  const isVisibleOpen = (id: number) =>
    id !== excludeEntry &&
    !gone.has(threadEntryRefOf(id)) &&
    isEntryOpen(db, id);
  const open: SteeredTurnEntry[] = [];
  if (isVisibleOpen(state.entry)) {
    open.push({
      entry: state.entry,
      role: "original",
      words: state.words[0]?.text ?? "",
    });
  }
  for (const [id, followUp] of state.followUps) {
    if (followUp.isUndecided || followUp.isUnsure || !isVisibleOpen(id)) {
      continue;
    }
    open.push({
      entry: id,
      role: "follow_up",
      words: followUp.words,
    });
  }
  return open;
};

export interface SteerOpenItems {
  beginSteer: () => void;
  openItems: () => ToldOpenItems | undefined;
  recordOpenItems: (
    holds: ReturnType<typeof openItemsDigestOf>["holds"]
  ) => void;
  restateOpenItems: () => void;
}

/**
 * How turn `turn`'s run `ref` takes his next ask: its words count as this turn's (`hisWordsIn`) from before the turn can
 * act on them, and its entry is this turn's, so a restart refuses to replay it (`storedAnswerOf`), as it does this ask.
 * Words the runtime refuses are taken back. Taken, the answer of its own this ask may get before the turn ends.
 */
export const steerOf =
  (
    db: AgentService["db"],
    runtime: Runtime,
    ref: string,
    state: TurnState,
    turn: number,
    accessMode: "full" | "isolated",
    openState: SteerOpenItems
  ) =>
  async (next: Ask, nextEntry: number, say: (l: MainSessionLine) => void) => {
    if (accessMode !== (isIsolatedAccess() ? "isolated" : "full")) {
      return undefined;
    }
    linkThreadEntryTurn(db, nextEntry, turn);
    const words = askWordsOf(db, next, nextEntry);
    state.words.push(words);
    const followUp: FollowUp = {
      answered: Promise.withResolvers<MainSessionAnswer>(),
      catalog: next.catalog,
      say,
      isUnsure: false,
      isPendantPaused: words.isPendantPaused,
      isSpoken: words.isSpoken,
      isUndecided: true,
      words: words.text,
    };
    state.followUps.set(nextEntry, followUp);
    const steered = steeredOf(
      db,
      next,
      nextEntry,
      openTurnEntriesOf(db, state, nextEntry),
      openState.openItems()
    );
    recordTold(db, nextEntry, steered.told);
    openState.beginSteer();
    // A steer that threw may have reached the model: kept as taken, never given twice. It ends with the turn.
    let isTaken: boolean;
    try {
      isTaken = await runtime.steer(ref, steered.text);
    } catch {
      followUp.isUnsure = true;
      isTaken = true;
    }
    if (!isTaken) {
      openState.restateOpenItems();
      // Untold too: an ask the turn never took told no card (`postedSinceOf`).
      unlinkThreadEntryTurn(db, nextEntry);
      state.words.splice(state.words.indexOf(words), 1);
      state.followUps.delete(nextEntry);
      return undefined;
    }
    followUp.isUndecided = false;
    const { settled } = state;
    // Confirmed only after the run already entered settlement: never let it vanish into an already-formed reply.
    if (
      state.isSettling === true &&
      (settled === undefined || settled.answer.kind === "reply")
    ) {
      followUp.isUnsure = true;
    }
    if (followUp.isUnsure || state.isSettling === true) {
      openState.restateOpenItems();
    } else {
      openState.recordOpenItems(steered.openHolds);
    }
    if (settled) {
      const end = endOfMessage(nextEntry, settled.answer, followUp, NOTHING);
      runAgentServiceTransaction(db, () => {
        linkThreadEntryTurn(db, nextEntry, turn);
        storeEnd(db, nextEntry, end, settled.storedError);
      });
      followUp.answered.resolve(end);
    }
    return followUp;
  };

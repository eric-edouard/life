import { rmSync } from "node:fs";

import { selectionOf } from "../../agent-service-reads/agent-selection-read";
import { agentOf, turnOf } from "../../agent-service-reads/agent-service-read";
import { moveOn } from "../../agent-service-reads/move-read";
import {
  isEntryOpen,
  latestRootThreadEntryOf,
} from "../../agent-service-reads/thread-history-reads";
import { MAIN_ASK } from "../../agent-service-reads/turn-event-reads";
import { clock } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { AGENT_SERVICE_PROMPT_SUGGESTION } from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { settings } from "../../core/settings";
import type {
  MainSessionAnswer,
  MainSessionLine,
  PrePromptRefusal,
} from "../../wire/main-session-wire";
import {
  COULD_NOT_FINISH,
  encodeStoredFailure,
  errorAnswerOf,
  presentPrePromptRefusal,
} from "../../wire/main-session-wire";
import { closeTurnToolAccess } from "../agent-turns/active-turns";
import { runAgentTurn } from "../agent-turns/run-agent-turn";
import { readMainBrief } from "../assignments/agent-packet";
import { standingAgentOf, standingPlaceOf } from "../assignments/role-agents";
import { sessionAgentFor } from "../assignments/session-agent";
import type { Runtime } from "../contracts/contract";
import { PrePromptCancelled } from "../contracts/contract";
import { movedLinesOf } from "../moves/moved-lines";
import {
  NO_AGENT_CHOICE,
  programLabelOf,
  runtimeFor,
  runtimeRefusalOf,
} from "../runtimes/runtime-for";
import { verifyTurnCredential } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import {
  endFullSession,
  updateAgentProfile,
} from "../store/agent-session-writes";
import { unlinkThreadEntryTurn } from "../store/thread-writes";
import type { ActiveAsk } from "./ask-registry";
import { owePushIfAway } from "./ask-registry";
import { mainSessionDigest } from "./main-session-digest";
import {
  carriedOf,
  isIsolatedAccess,
  missedExchangesOf,
  sessionForAsk,
} from "./main-session-fresh";
import { hearAnswer, recordMainTurnSpan } from "./main-session-lines";
import type { Ask } from "./main-session-prompt";
import { messageOf } from "./main-session-prompt";
import { readDraftChat, readOpenName } from "./main-session-screen";
import {
  askWordsOf,
  endOfMessage,
  openTurnEntriesOf,
  steerOf,
  storeEnd,
} from "./main-session-steer";
import type { TurnState } from "./main-session-turn-state";
import { lifeReacts, turnsIn } from "./main-session-turn-state";
import {
  COULD_NOT_START,
  endOfMainTurn,
  PRE_PROMPT_FAILURE_CATEGORY,
  STOP_WAIT,
  STOPPED,
  settleMainSessionAnswer,
} from "./main-turn-end";
import { messageAnswers } from "./message-answers";
import { endEntryWith, recordTold } from "./thread-entries";

/** What his phone says while the main session is stopped. */
export const MAIN_STOPPED = "Life's main session is stopped.";

/** The main session's agent and its own assignment: registered when none stands, else why there is none. */
async function resolveMainAgent(agentService: AgentService) {
  const { db } = agentService;
  if (standingAgentOf(db, "main")?.status === "stopped") {
    return { why: MAIN_STOPPED };
  }
  return await standingPlaceOf(agentService, "main", readMainBrief());
}

/** Both kinds of main-thread answer require a live claim, including a fresh read-only update session. */
export function answerNow(
  db: AgentService["db"],
  runtime: Runtime,
  ...args: Parameters<Runtime["talk"]>
) {
  const [agent] = args;
  const grant = verifyTurnCredential(
    db,
    agent.id,
    agent.agentToolConnection.key
  );
  if (!grant || grant.turnId !== agent.turnId) {
    throw new PrePromptCancelled("turn credential unavailable");
  }
  return runtime.talk(...args);
}

/** One ask's turn, run now through the unified agent-turn lifecycle. */
export async function runMainAsk(
  agentService: AgentService,
  ask: Ask,
  entry: number,
  say: (l: MainSessionLine) => void,
  handle: ActiveAsk,
  asked: () => void
): Promise<MainSessionAnswer> {
  const { db } = agentService;
  const failed = (what: string): MainSessionAnswer => ({
    entry,
    kind: "error",
    what,
  });
  const failBeforeTurn = (what: string, isEnded = ask.spoken !== undefined) => {
    endEntryWith(db, entry, what, isEnded);
    return failed(what);
  };
  /** Fails on a classified pre-prompt refusal: owner sees fixed copy and action, raw reason goes to the log only. */
  const failOnRefusal = (refusal: PrePromptRefusal, rawWhy: string) => {
    log("agent-service.turn", { ok: false, what: "main.failed", why: rawWhy });
    const raw = encodeStoredFailure({
      failure: "pre_prompt_refusal",
      ...refusal,
    });
    const presented = presentPrePromptRefusal(refusal);
    handle.failureCategory = PRE_PROMPT_FAILURE_CATEGORY[refusal.reason];
    endEntryWith(db, entry, raw, ask.spoken !== undefined);
    return errorAnswerOf(
      entry,
      presented.text,
      presented.canContinue ? "interrupted" : null,
      presented.action
    );
  };
  /** Fails on a reason of Life's own: he sees the plain line, the log the reason. */
  const failOnOwnReason = (why: string) => {
    log("agent-service.turn", { ok: false, what: "main.failed", why });
    return failBeforeTurn(COULD_NOT_START);
  };
  if (handle.abort.signal.aborted) {
    return failBeforeTurn(STOPPED, true);
  }
  let main: Awaited<ReturnType<typeof resolveMainAgent>>;
  try {
    main = await resolveMainAgent(agentService);
  } catch (error) {
    return failOnOwnReason(errorOf(error).error);
  }
  if ("why" in main) {
    if (main.why === MAIN_STOPPED) {
      return failBeforeTurn(main.why);
    }
    const service = settings().agentService;
    if (
      service?.setupProvider === "none" &&
      !service.defaultSelection &&
      !service.roleSelections?.main &&
      !standingAgentOf(db, "main")
    ) {
      return failOnRefusal({ reason: "memory_only" }, main.why);
    }
    if (main.why === NO_AGENT_CHOICE) {
      return failOnRefusal({ reason: "no_agent_choice" }, main.why);
    }
    if ("isHis" in main) {
      if (main.refusal !== undefined) {
        return failOnRefusal(main.refusal, main.why);
      }
      const targetId = selectionOf({ role: "main" })?.instanceId;
      return failOnRefusal(
        {
          ...(targetId !== undefined
            ? { program: programLabelOf(targetId) }
            : {}),
          reason: "account_unavailable",
        },
        main.why
      );
    }
    return failOnOwnReason(main.why);
  }
  const { s } = main;
  const { a } = main;
  // His switch of its runtime: this turn is its first there, told its move lines, as a worker's (`movedLinesOf`).
  const m = moveOn(db, s);
  const move = m?.moved_at !== undefined && m.moved_at !== "" ? m.ask : null;
  // An instance that can't run refuses with a fixed classified reason; raw provider/host text goes to logs only.
  // Skip re-checking when `standingPlaceOf` already verified the freshly registered runtime in this ask.
  const runtime = runtimeFor(agentService, a.runtime);
  let blocked: Awaited<ReturnType<typeof runtimeRefusalOf>>;
  try {
    blocked =
      main.isChecked === true
        ? undefined
        : await runtimeRefusalOf(agentService, a.runtime, "interactive");
  } catch (error) {
    return failOnOwnReason(errorOf(error).error);
  }
  if (blocked !== undefined || !runtime) {
    return failOnRefusal(
      blocked?.refusal ?? {
        program: programLabelOf(a.runtime),
        reason: "account_unavailable",
      },
      blocked?.detail ?? `no runtime ${a.runtime}`
    );
  }
  const state: TurnState = {
    acts: [],
    askKey: ask.key,
    catalog: ask.catalog,
    entry,
    followUps: new Map(),
    isInApp:
      ask.inApp === true &&
      ask.spoken === undefined &&
      ask.fromNotification !== true,
    isTap: ask.tap === true || (ask.press !== undefined && ask.words === ""),
    say,
    words: [askWordsOf(agentService.db, ask, entry)],
  };
  let claimedTurn: number | undefined;
  /** His Stop, or a fence, reached the running turn. */
  const stopped = Promise.withResolvers<void>();
  let turnTraceId: string | undefined;
  const started = performance.now();
  const answers = messageAnswers(
    entry,
    () => openTurnEntriesOf(db, state).map((e) => e.entry),
    (on) => {
      const from = state.followUps.get(on) ?? { catalog: ask.catalog, say };
      return hearAnswer(
        agentService,
        on,
        from.catalog,
        from.say,
        (emoji) => lifeReacts(agentService, on, emoji, from.say),
        () => turnTraceId
      );
    }
  );
  const turnState: { answer?: MainSessionAnswer; isDispatched: boolean } = {
    isDispatched: false,
  };
  try {
    const result = await runAgentTurn(agentService, {
      agent: a,
      assignmentId: s.id,
      cause: MAIN_ASK,
      context: {
        awaitEnd: (run, { ref, turn }) =>
          endOfMainTurn(runtime, { ...run, ref: ref ?? "" }, stopped.promise, {
            onLate: () => closeTurnToolAccess(db, turn),
          }),
        entry,
        mode: "ask",
        onDispatched: () => {
          turnState.isDispatched = true;
          asked();
          const brief = readMainBrief();
          if (a.brief !== brief) {
            updateAgentProfile(db, a.id, { brief });
          }
        },
        prepareSettleInTx: async (end, isOwnFailure) => {
          // Stop steering into a run that already ended so arrivals during settlement wait for the next turn.
          delete handle.steer;
          state.isSettling = true;
          const ranModel =
            claimedTurn === undefined
              ? undefined
              : turnOf(db, claimedTurn)?.model;
          const ranInstanceId =
            ranModel?.includes(":") === true
              ? ranModel.slice(0, ranModel.indexOf(":"))
              : a.runtime;
          const last = answers.last(end.ok);
          const settled = await settleMainSessionAnswer(
            end,
            last.heard,
            state,
            last.entry,
            isOwnFailure === true && !turnState.isDispatched,
            handle.abort.signal.aborted,
            ranInstanceId
          );
          recordMainTurnSpan(
            "main-session.turn.settle",
            performance.now() - started,
            entry,
            claimedTurn,
            turnTraceId,
            settled.answer.kind === "reply"
          );
          const ends = new Map<number, MainSessionAnswer>([
            [last.entry, settled.answer],
          ]);
          for (const [on, followUp] of [
            [
              entry,
              {
                isPendantPaused: state.words[0]?.isPendantPaused,
                isUnsure: false,
              },
            ] as const,
            ...state.followUps,
          ]) {
            if (!ends.has(on)) {
              ends.set(
                on,
                endOfMessage(
                  on,
                  settled.answer,
                  followUp,
                  await answers.leftOn(on)
                )
              );
            }
          }
          const opening = ends.get(entry) ?? settled.answer;
          turnState.answer =
            opening.kind === "reply"
              ? { ...opening, acts: state.acts }
              : opening;
          handle.failureCategory = settled.failure;
          const kind =
            settled.answer.kind === "reply"
              ? "thread.answered"
              : "thread.failed";
          return (txDb) => {
            settled.write(txDb);
            const fullSession =
              end.isContextFull === true
                ? agentOf(txDb, a.id)?.session
                : undefined;
            if (
              fullSession !== undefined &&
              fullSession !== null &&
              fullSession !== ""
            ) {
              endFullSession(txDb, a.id, fullSession, clock().toISOString());
            }
            let isTold = owePushIfAway(txDb, last.entry, kind);
            state.settled = settled;
            for (const [on, own] of ends) {
              const followUp = state.followUps.get(on);
              // Still on its way: it leaves the turn, whose end would answer it (`endUnansweredEntriesOfTurn`).
              // Refused, it goes to the next turn; taken, it ends itself (`steerOf`).
              if (followUp?.isUndecided === true) {
                unlinkThreadEntryTurn(txDb, on);
                continue;
              }
              if (on !== last.entry) {
                // One answered on its own was told then.
                const isOpen = isEntryOpen(txDb, on);
                storeEnd(txDb, on, own, settled.storedError);
                // He left this one, and is there for the one that holds the answer: one push still tells him.
                if (isOpen && own.kind === "reply" && !isTold) {
                  isTold = owePushIfAway(txDb, on, "thread.answered");
                }
              }
              followUp?.answered.resolve(own);
            }
          };
        },
      },
      dispatch: async ({ signal, turn }) => {
        const isAborted = (): boolean => signal.aborted;
        claimedTurn = turn;
        turnsIn(db).set(turn, state);
        if (isAborted()) {
          throw new PrePromptCancelled("cancelled");
        }
        const isolated = isIsolatedAccess();
        const accessMode = isolated ? "isolated" : "full";
        handle.accessMode = accessMode;
        const opened = await sessionForAsk(db, runtime, a, isolated);
        const session = opened.ref;
        const isFresh = session === null;
        const moved = movedLinesOf(agentService, move)
          .map((l) => `${l}\n\n`)
          .join("");
        const [digest, openName, draftChat, computerNow] = await Promise.all([
          mainSessionDigest(agentService, session, opened.compaction),
          readOpenName(ask.screen),
          readDraftChat(ask.screen),
          isolated ? undefined : agentService.computerNow?.(),
        ]);
        if (isAborted()) {
          throw new PrePromptCancelled("cancelled");
        }
        const message = messageOf(
          db,
          ask,
          entry,
          openName ?? digest.matterNameOf(ask.screen?.open),
          draftChat
        );
        recordTold(db, entry, message.told);
        const agent = sessionAgentFor(db, a, {
          assignmentId: s.id,
          cause: MAIN_ASK,
          isLiveVoice: ask.input === "live",
          session,
          turnId: turn,
        });
        const { recordBackup } = agent;
        if (recordBackup) {
          // Before the run begins, so a restart in the middle of it leaves no record either.
          agent.recordBackup = (selection) => {
            digest.forget();
            recordBackup(selection);
          };
        }
        turnTraceId = agent.agentToolConnection.traceId;
        recordMainTurnSpan(
          "main-session.turn.claim",
          performance.now() - started,
          entry,
          turn,
          turnTraceId
        );
        // Any new main-session ask supersedes the previous turn's ephemeral prompt suggestion.
        rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
        const carried = isFresh
          ? carriedOf(db, entry, message.interruptedEntries)
          : move !== null
            ? missedExchangesOf(
                db,
                a.id,
                a.runtime,
                session,
                entry,
                message.interruptedEntries
              )
            : "";
        const run = await answerNow(
          db,
          runtime,
          agent,
          session,
          `${moved}${carried}${digest.text}${computerNow === undefined ? "" : `${computerNow}\n\n`}${message.text}`,
          (u) => {
            answers.hear(u);
            // A step ended: what the runtime refused before may go in now (`steerIntoTurn`).
            if (
              u.kind === "working" &&
              u.state !== "in_progress" &&
              u.state !== "pending"
            ) {
              handle.moved?.resolve();
              handle.moved = Promise.withResolvers<void>();
            }
          },
          signal,
          isFresh,
          isolated
            ? undefined
            : (suggestionText) => {
                const latest = latestRootThreadEntryOf(db);
                if (
                  latest &&
                  latest.deleted_at === null &&
                  latest.answered_at !== null &&
                  latest.turn_id === turn
                ) {
                  writePrivate(
                    AGENT_SERVICE_PROMPT_SUGGESTION,
                    JSON.stringify({ entry: latest.id, text: suggestionText })
                  );
                }
              }
        );
        void digest.follow(run);
        const cancelRun = async () => {
          state.isStopped = true;
          stopped.resolve();
          // Never waited on past its end: a runtime that ignores it has its session stopped (`endOfMainTurn`).
          await Promise.race([
            runtime.cancel(run.ref).catch((error: unknown) => {
              log("agent-service.runtime", {
                ...errorOf(error),
                ok: false,
                ref: run.ref,
                what: "cancel",
              });
            }),
            run.ended,
            Bun.sleep(STOP_WAIT),
          ]);
        };
        handle.phase = "running";
        handle.moved ??= Promise.withResolvers<void>();
        handle.cancelRun = cancelRun;
        handle.steer = steerOf(db, runtime, run.ref, state, turn, accessMode, {
          beginSteer: () => digest.beginSteer(run.ref),
          openItems: digest.openItems,
          recordOpenItems: (holds) => digest.recordOpenItems(run.ref, holds),
          restateOpenItems: () => digest.restateOpenItems(run.ref),
        });
        handle.launched?.resolve();
        if (isAborted()) {
          await cancelRun();
        }
        return {
          cancel: cancelRun,
          isFresh,
          run,
          session: {
            link: run.link,
            ref: run.ref,
            rulesDigest: sha256Hex(agent.rules ?? ""),
          },
        };
      },
      move,
      signal: handle.abort.signal,
    });
    if (result.kind === "busy") {
      return failBeforeTurn("Life is still answering your last words.");
    }
    if (result.kind === "refused") {
      // Only his Stop reads as his; any other refusal before the prompt is Life's own, its reason logged.
      const isHandleAborted = (): boolean => handle.abort.signal.aborted;
      if (isHandleAborted()) {
        return failBeforeTurn(STOPPED, true);
      }
      if (result.reason === "cancelled") {
        return result.refusal !== undefined
          ? failOnRefusal(result.refusal, result.why)
          : failOnOwnReason(result.why);
      }
      return failBeforeTurn(
        "Life's main session is busy or closed: send your words again."
      );
    }
    if (turnState.answer) {
      return turnState.answer;
    }
    log("agent-service.turn", {
      ok: false,
      what: "main.failed",
      why: `no answer settled (${result.kind})`,
    });
    return errorAnswerOf(
      entry,
      turnState.isDispatched ? COULD_NOT_FINISH : COULD_NOT_START
    );
  } finally {
    if (claimedTurn !== undefined) {
      turnsIn(db).delete(claimedTurn);
    }
  }
}

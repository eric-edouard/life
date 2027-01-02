import { isQuestionAskKey } from "../../agent-service-reads/open-questions";
import { askKeySpentAt } from "../../agent-service-reads/thread-history-reads";
import { clock } from "../../core/clock";
import type {
  MainSessionAnswer,
  MainSessionLine,
} from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import type { UnsentThreadPush } from "../store/thread-push-queue";
import { oweThreadPush } from "../store/thread-push-queue";
import type { Ask } from "./main-session-prompt";
import type { FollowUp } from "./main-session-turn-state";
import type { AskFailure } from "./main-turn-end";

/** How many asks are kept by his app's key: a retry of one replays its lines and ends as it does, never asks twice. */
export const ASKS_KEPT = 20;

export type AskPhase = "queued" | "opening" | "running" | "settled";

export interface ActiveAsk {
  abort: AbortController;
  accessMode: "full" | "isolated";
  cancelRun?: () => Promise<void>;
  /** Its answer, once its turn is under way. */
  ended?: Promise<MainSessionAnswer>;
  entry: number;
  /** Fixed diagnostic category independent of dynamic failure wording. */
  failureCategory?: AskFailure;
  /** Settles once its turn is running (its `steer` set) or never will: what an ask during `opening` waits on. */
  launched?: PromiseWithResolvers<void>;
  /** Settles at its running turn's next step ended: when words its runtime refused are offered again. */
  moved?: PromiseWithResolvers<void>;
  phase: AskPhase;
  startedAt: number;
  /** Gives its running turn his next ask's words (`Runtime.steer`): the answer of its own they may get, when the runtime took them. */
  steer?: (
    next: Ask,
    entry: number,
    say: (l: MainSessionLine) => void
  ) => Promise<FollowUp | undefined>;
}

export interface Heard extends ActiveAsk {
  end: Promise<MainSessionAnswer>;
  hearers: Set<(l: MainSessionLine) => void>;
  lines: MainSessionLine[];
}

export interface ScreeningLive {
  hearers: Set<(l: MainSessionLine) => void>;
  promise: Promise<MainSessionAnswer>;
}

export const asksOf = new WeakMap<AgentService["db"], Map<string, Heard>>();

/** The ask currently opening or running on `db`'s main session: what a new ask steers into. */
export const currentAskOf = new WeakMap<AgentService["db"], ActiveAsk>();

export const screeningLiveOf = new WeakMap<
  AgentService["db"],
  Map<string, ScreeningLive>
>();

/** Owes his phone a notification of entry `pushEntry` (defaulting to `entry`) when no phone hears ask `entry` now: he left, so he is told. A spoken ask has its own (`askSpoken`). */
export const owePushIfAway = (
  db: AgentService["db"],
  entry: number,
  kind: UnsentThreadPush["kind"],
  pushEntry = entry
): boolean => {
  let owed = false;
  const asks = asksOf.get(db)?.values() ?? [];
  for (const ask of asks) {
    if (ask.entry === entry && ask.hearers.size === 0) {
      oweThreadPush(db, kind, pushEntry, clock());
      owed = true;
    }
  }
  return owed;
};

/** Streams `line` to every phone currently watching ask `entry`, and keeps it in the ask's replay buffer. */
export const sayOnAsk = (
  db: AgentService["db"],
  entry: number,
  line: MainSessionLine
): void => {
  const asks = asksOf.get(db)?.values() ?? [];
  for (const ask of asks) {
    if (ask.entry !== entry) {
      continue;
    }
    ask.lines.push(line);
    for (const hearer of ask.hearers) {
      hearer(line);
    }
  }
};

/** Whether this process is asking the main session the ask kept under key `key` (queued, opening, or running). */
export const isAsking = (agentService: AgentService, key: string) => {
  const h = asksOf.get(agentService.db)?.get(key);
  return Boolean(h && h.phase !== "settled");
};

export const stopPhaseOf = (
  h: Pick<Heard, "lines" | "phase">
): "queued" | "streaming" | "tool_running" => {
  if (h.phase === "queued" || h.phase === "opening") {
    return "queued";
  }
  for (let i = h.lines.length - 1; i >= 0; i -= 1) {
    const kind = h.lines[i]?.kind;
    if (kind === "step") {
      return "tool_running";
    }
    if (kind === "words" || kind === "block") {
      return "streaming";
    }
  }
  return "streaming";
};

/**
 * Whether his Stop spent `ask`'s key before Life had it. Only a question's key is used again, by a later tap on it, so
 * there the Stop holds for what he wrote up to it.
 */
export const isStoppedAhead = (db: AgentService["db"], ask: Ask) => {
  const stoppedAt =
    ask.key === undefined ? undefined : askKeySpentAt(db, ask.key);
  return (
    stoppedAt !== undefined &&
    !(
      isQuestionAskKey(ask.key ?? null) &&
      ask.wroteAt !== undefined &&
      Date.parse(ask.wroteAt) > Date.parse(stoppedAt)
    )
  );
};

export const replayKnownAsk = (
  known: Heard,
  hear: (l: MainSessionLine) => void,
  left?: AbortSignal
): Promise<MainSessionAnswer> => {
  for (const l of known.lines) {
    hear(l);
  }
  known.hearers.add(hear);
  left?.addEventListener("abort", () => {
    known.hearers.delete(hear);
  });
  return known.end;
};

export const rememberHeardAsk = (
  byKey: Map<string, Heard>,
  key: string,
  handle: ActiveAsk,
  end: Promise<MainSessionAnswer>,
  hearers: Set<(l: MainSessionLine) => void>,
  lines: MainSessionLine[]
): void => {
  byKey.set(key, Object.assign(handle, { end, hearers, lines }));
  // Only an ask that ended is forgotten: a running one is never asked twice.
  const oldest = [...byKey].find(([, h]) => h.phase === "settled")?.[0];
  if (byKey.size > ASKS_KEPT && oldest !== undefined) {
    byKey.delete(oldest);
  }
};

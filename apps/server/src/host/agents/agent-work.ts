import type { Database } from "bun:sqlite";

import type { AgentChoices } from "../../agent-service-reads/agent-choices";
import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import {
  latestTurnOfAgent,
  turnPlanOf,
  turnsEndedSince,
} from "../../agent-service-reads/agent-reads";
import type {
  AgentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  activeAgents,
  agentOf,
  agentWaitOf,
  assignmentOf,
  readAgentServiceStore,
  runSelectionOf,
} from "../../agent-service-reads/agent-service-read";
import { quietLineOf } from "../../agent-service-reads/thread-reads";
import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, MIN } from "../../core/clock";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { flagsOf } from "./agents-now";

// The phone's overview of agents' work (glossary, "agent work overview"): every worker's turn under way, and those that
// ended in the last few minutes, in the agents' own words (its task list's step, else its quiet line) and its matter's
// title, with what runs it in T3's words (its provider's driver for the mark, the instance's and model's names; the
// owner's ask of 21 Dec 2026). Never the main session's (his Life tab is its conversation). A slim projection of the
// rows `agentsNow` reads, for a poll: no people, matter book or spending.

/** How long a finished turn stays listed, so a ring that leaves the pill is explained. */
const FINISHED_FOR = 10 * MIN;
/** At most this many finished turns. */
const FINISHED_MAX = 10;
/** The longest title shown, in characters. */
const TITLE_MAX = 80;

/** One agent's turn, as the overview shows it. */
export interface AgentWork {
  /** When it ended (finished only). */
  endedAt: string | null;
  /** When it said it expects the work done (ISO, its quiet line's); null: not said. */
  eta: string | null;
  /** Claimed, its model not yet answering. */
  isStarting: boolean;
  /** No call heard from it for over an hour (`flagsOf`): its progress is not moving. */
  isSilent: boolean;
  /** Its matter, to open; null: none. */
  matter: string | null;
  /** How it ended (finished only): `done`, `failed`, `cancelled`… */
  outcome: string | null;
  /** When the turn started. */
  since: string;
  /** What runs it, as T3's catalog names it: `driver` (T3's provider kind: `claudeAgent`, `codex`…, for its mark), `label` (the instance's name), `model` (the model's name, else its id; null: the instance's default). */
  runsOn: { driver: string | null; label: string; model: string | null };
  /** Its task list: steps done, of how many; null when it wrote none this turn. */
  steps: { done: number; total: number } | null;
  /** What it is about: its matter's title, else his words for it, else its quiet line. */
  title: string;
  /** What it does now, in its own words: its running step, else its quiet line; null: not said. */
  doing: string | null;
  turn: number;
}

export interface AgentWorkNow {
  finished: AgentWork[];
  running: AgentWork[];
}

/** The first line of `s`, in at most `max` units. */
export const clippedLineOf = (s: string, max: number) => {
  const line = s.split("\n")[0]?.trim() ?? "";
  return line.length > max
    ? `${sliceWellFormedOf(line, max - 1).trimEnd()}…`
    : line;
};

/** What turn `t` of `a` ran on, in T3's words (`AgentWork.runsOn`). */
function runsOnOf(a: AgentRow, t: TurnRow, choices: AgentChoices | undefined) {
  // The turn's own snapshot (`<instance>:<model>`, `default` the instance's own) beats the agent's selection now.
  const [ranOn, ranModel] =
    t.model?.includes(":") === true
      ? [
          t.model.slice(0, t.model.indexOf(":")),
          t.model.slice(t.model.indexOf(":") + 1),
        ]
      : [undefined, undefined];
  const instanceId = ranOn ?? a.runtime;
  const instance = choices?.instances.find((i) => i.instanceId === instanceId);
  const model =
    ranModel === undefined
      ? (runSelectionOf(a).model ?? null)
      : ranModel === "default"
        ? null
        : ranModel;
  return {
    driver: instance?.driver ?? null,
    label: instance?.label ?? instanceId,
    model: instance?.models.find((m) => m.id === model)?.name ?? model,
  };
}

/** Turn `t` of worker `a`, as the overview shows it. */
function workOf(
  db: Database,
  a: AgentRow,
  t: TurnRow,
  now: number,
  choices: AgentChoices | undefined
): AgentWork {
  const s = assignmentOf(db, t.assignment_id);
  const line = quietLineOf(db, t.assignment_id);
  const plan = turnPlanOf(db, t.id);
  const matterId = t.matter_id ?? s?.matter_id ?? null;
  const matter =
    matterId === null ? null : readMatterById(readMergedInto()(matterId));
  const isOpen = t.ended_at === null;
  const title =
    matter?.title ?? s?.said ?? line?.doing ?? a.brief.split("\n")[0] ?? "";
  return {
    doing: plan?.running ?? line?.doing ?? null,
    endedAt: t.ended_at,
    eta: isOpen ? (line?.eta ?? null) : null,
    isSilent:
      isOpen && s !== null
        ? flagsOf(agentWaitOf(a, s), t, 0, now).silent
        : false,
    isStarting: isOpen && t.begun_at === null,
    matter: matter ? matter.id : null,
    outcome: t.outcome,
    runsOn: runsOnOf(a, t, choices),
    since: t.started_at,
    steps:
      plan && plan.total > 0 ? { done: plan.done, total: plan.total } : null,
    title: clippedLineOf(title, TITLE_MAX),
    turn: t.id,
  };
}

/** Every worker's open turn, oldest first, and the workers' turns that ended in the last `FINISHED_FOR`, newest first. */
export function agentWorkOf(
  db: Database,
  now: number,
  choices = readAgentChoices()
): AgentWorkNow {
  const workers = activeAgents(db).filter((a) => a.role === null);
  const running = workers.flatMap((a) => {
    const t = latestTurnOfAgent(db, a.id);
    return t && t.ended_at === null ? [workOf(db, a, t, now, choices)] : [];
  });
  const since = new Date(now - FINISHED_FOR).toISOString();
  const finished = turnsEndedSince(db, since, FINISHED_MAX * 3).flatMap((t) => {
    const a = agentOf(db, t.agent_id);
    return a && a.role === null ? [workOf(db, a, t, now, choices)] : [];
  });
  return { finished: finished.slice(0, FINISHED_MAX), running };
}

/** The overview now; nothing while the agent service's store can't be read. */
export const readAgentWork = (now = clock()): AgentWorkNow => {
  const read = readAgentServiceStore((db) => agentWorkOf(db, now.getTime()), {
    finished: [],
    running: [],
  });
  return read.state === "ok" ? read.value : { finished: [], running: [] };
};

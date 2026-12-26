import type { Database } from "bun:sqlite";

import { readActiveHelpers } from "../../agent-service-reads/active-helpers";
import type { AgentChoices } from "../../agent-service-reads/agent-choices";
import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import {
  latestTurnOfAgent,
  latestTurnOfAssignment,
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
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { quietLineOf } from "../../agent-service-reads/thread-reads";
import { agentDisplayTitleOf } from "../../core/agent-role";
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
function runsOnOf(
  a: AgentRow,
  t: TurnRow | undefined,
  choices: AgentChoices | undefined
) {
  // The turn's own snapshot (`<instance>:<model>`, `default` the instance's own) beats the agent's selection now.
  const [ranOn, ranModel] =
    t?.model?.includes(":") === true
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

/** The provider kind that assignment `id`'s agent runs on, for its mark; null when unknown. */
export function driverOfAssignment(
  db: Database,
  id: string,
  choices: AgentChoices | undefined
) {
  const s = assignmentOf(db, id);
  const a = s && agentOf(db, s.agent_id);
  return a ? runsOnOf(a, latestTurnOfAssignment(db, id), choices).driver : null;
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
    matter?.title ?? s?.said ?? line?.doing ?? agentDisplayTitleOf(a);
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

/** Raw matter ID bound to a turn or its assignment, if any. */
const turnMatterIdOf = (
  db: Database,
  t: Pick<TurnRow, "assignment_id" | "matter_id">
): string | null =>
  t.matter_id ?? assignmentOf(db, t.assignment_id)?.matter_id ?? null;

/** Every worker's open turn, oldest first, and the workers' turns that ended in the last `FINISHED_FOR`, newest first. */
export function agentWorkOf(
  db: Database,
  now: number,
  choices = readAgentChoices(),
  includeReminders = false,
  isMatterHidden?: (matterId: string) => boolean
): AgentWorkNow {
  const isTurnHidden = (t: TurnRow, work: AgentWork): boolean => {
    if (isMatterHidden === undefined) {
      return false;
    }
    const rawMatterId = turnMatterIdOf(db, t);
    return (
      (rawMatterId !== null && isMatterHidden(rawMatterId)) ||
      (work.matter !== null && isMatterHidden(work.matter))
    );
  };
  const workers = activeAgents(db).filter(
    (a) => a.role === null || (includeReminders && a.role === "reminders")
  );
  const running = workers.flatMap((a) => {
    const t = latestTurnOfAgent(db, a.id);
    if (!t || t.ended_at !== null) return [];
    const work = workOf(db, a, t, now, choices);
    if (isTurnHidden(t, work)) return [];
    if (a.role === "reminders") work.title = "Checking reminders";
    return [work];
  });
  const since = new Date(now - FINISHED_FOR).toISOString();
  const finished = turnsEndedSince(db, since, FINISHED_MAX * 3).flatMap((t) => {
    const a = agentOf(db, t.agent_id);
    if (!a || a.role !== null) return [];
    const work = workOf(db, a, t, now, choices);
    return isTurnHidden(t, work) ? [] : [work];
  });
  return { finished: finished.slice(0, FINISHED_MAX), running };
}

/** Local connector only. Live Activities keep their existing worker-only projection. */
export function phoneAgentWorkOf(
  db: Database,
  now: number,
  isMatterHidden?: (matterId: string) => boolean
): AgentWorkNow {
  const choices = readAgentChoices();
  const work = agentWorkOf(db, now, choices, true, isMatterHidden);
  for (const helper of readActiveHelpers()) {
    const parent = turnOf(db, helper.parent);
    if (!parent || parent.ended_at !== null) continue;
    if (isMatterHidden !== undefined) {
      const parentMatterId = turnMatterIdOf(db, parent);
      if (parentMatterId !== null && isMatterHidden(parentMatterId)) continue;
    }
    const instance = choices?.instances.find(
      (i) => i.instanceId === helper.instance
    );
    work.running.push({
      doing: null,
      endedAt: null,
      eta: null,
      isSilent: false,
      isStarting: helper.starting,
      matter: null,
      outcome: null,
      runsOn: {
        driver: instance?.driver ?? helper.driver,
        label: instance?.label ?? helper.driver ?? "Agent",
        model:
          instance?.models.find((m) => m.id === helper.model)?.name ??
          helper.model,
      },
      since: helper.since ?? parent.started_at,
      steps: null,
      title: "Subtask",
      turn: helper.id,
    });
  }
  work.running.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  return work;
}

/** The overview now; nothing while the agent service's store can't be read. */
export const readAgentWork = (
  now = clock(),
  isMatterHidden?: (matterId: string) => boolean
): AgentWorkNow => {
  const read = readAgentServiceStore(
    (db) => phoneAgentWorkOf(db, now.getTime(), isMatterHidden),
    {
      finished: [],
      running: [],
    }
  );
  return read.state === "ok" ? read.value : { finished: [], running: [] };
};

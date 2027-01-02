import { z } from "zod";

import {
  activeProjectOwnerOf,
  agentChangeOf,
  agentSelectionOf,
  readAgentServiceStore,
  readStartFacts,
  runtimeOf,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
import {
  nextOfHanded,
  RESULT_ARRIVES,
} from "../../agent-service-reads/agent-service-turn-reads";
import { holderOfMatter } from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { off } from "../../core/outputs";
import { notDone } from "../../core/refused";
import { matterOfSteps } from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { AgentChange } from "../../records/registered-agent";
import { ask } from "../acts/asks";
import { requested } from "../acts/change-todo-item";
import type { Caller, ProgressStep, ToolCall } from "../connector/tool-call";
import { isOwnersApp } from "../connector/tool-call";

// His word about a registered agent, from a chat (`change_registered_agent`): one ask of the agent service (`AGENT_SERVICE_ID`) in
// the ledger, with the change it names (`after.agentChange`). The connector starts nothing: the agent service applies it within a
// tick (`agent-service/moves/agent-changes.ts`), and this waits a few seconds for what it did. Only Life-side facts are checked here
// (his subject's matter); which agent, its status, the runtime and the folder are the agent service's.

/** What an agent handing his words on may add beside them (a start here, `forward_owner_ask_to_agent`). */
export const HANDED_CONTEXT_SAYS =
  "Only what {{owner}}'s words leave out, in your words: what \"that\" refers to, file paths, what you found. Never a limit or missing permission {{owner}} didn't state. Read beside {{owner}}'s words, never as them; attached files go along.";

/** What the connector takes: the change, with a matter named by any of its ids (`step`), and his words. */
export const RegisteredAgentChange = AgentChange.omit({
  matter: true,
  steps: true,
}).extend({
  action: AgentChange.shape.action.describe(
    "start (on `step`: goes to {{owner}}'s pick, its active last worker, its project's owner, or a new worker named after the matter; with `project`: starts a lasting owner for that project or returns its active owner; with no subject: registers a new worker), stop, resume, re_point (onto a new `step`), rename (`name`), change_model, hand_over (a move: `step` with `runtime`, the matter to a new agent on that runtime; `step` with `agent`, the matter to that agent; or `agent` with `runtime`, the whole agent to that runtime; answered once taken with the move's id, or why not; its phase is then on `read_matter`'s `move` or the agent's `switch`)"
  ),
  agent: AgentChange.shape.agent.describe(
    "The agent (agt_…), all but start; with hand_over and a `step`, the agent the matter moves to; with start and a `step`, {{owner}}'s explicit pick of registered agent"
  ),
  context: AgentChange.shape.context.describe(HANDED_CONTEXT_SAYS),
  folder: AgentChange.shape.folder.describe(
    "Where its sessions start, an absolute folder (start); none: a folder of its own"
  ),
  model: AgentChange.shape.model.describe(
    "Its model, an id its instance lists in `read_registered_agents`' `choices` (start, change_model); none: its setting's, else the instance's default"
  ),
  name: AgentChange.shape.name.describe(
    'Its name, {{owner}}\'s to set (start, rename): its sessions are titled "Life · <name>", a worker session followed by the matter of its running turn ("Life · <name> · <matter>")'
  ),
  options: AgentChange.shape.options.describe(
    "Its model's options (start, change_model), each `{id, value}` as `read_registered_agents`' `choices` list them for its instance and model (an effort, a mode); none: its setting's"
  ),
  project: AgentChange.shape.project.describe(
    "A project id from `truth/` (start): makes this worker the lasting owner of that project; starting one for a project that already has an active owner returns that owner"
  ),
  runtime: AgentChange.shape.runtime.describe(
    "The instance it runs on, an `instanceId` from `read_registered_agents`' `choices` (T3's ready instances); none: the agent service's default"
  ),
  said: z
    .string()
    .min(1)
    .max(8000)
    .describe("{{owner}}'s own words, verbatim: a start's are its brief"),
  step: z
    .string()
    .min(1)
    .optional()
    .describe("A matter's id, or one of its steps' ids, as its subject"),
});
export type RegisteredAgentChange = z.infer<typeof RegisteredAgentChange>;

/** How long the connector waits for the agent service to apply his word (a start: its three stages): past it, `unconfirmed`. A tick is 5 s and may sit inside a 30 s message poll, so 15 s shows healthy starts unconfirmed. */
export const WAIT_MS = 20_000;
const POLL_MS = 500;

/** The matter `step` names (its id, or a step's): its anchors (that step first, then the rest of its steps), its steps as listed and its goal. */
async function matterNamed(step: string) {
  const v = matterOfSteps(await readMatterBook(await readPeople(), dayNow()), [
    step,
  ]);
  if (!v) {
    throw notDone(`no matter ${step}.`);
  }
  const refs = v.steps.map((s) => s.ref);
  return {
    goal: v.goal,
    id: v.id,
    refs,
    steps: refs.includes(step)
      ? [step, ...refs.filter((r) => r !== step)]
      : refs,
  };
}

/** His change with its Life-side facts read: the matter or project named. Throws when the matter or project is not his. */
async function withSubject({
  step,
  ...rest
}: Omit<RegisteredAgentChange, "said">) {
  const change: AgentChange = { ...rest };
  if (rest.project !== undefined) {
    if (rest.action !== "start") {
      throw notDone("`project` goes with a start alone.");
    }
    if (step !== undefined) {
      throw notDone("start an agent on a `step` or a `project`, not both.");
    }
    const people = await readPeople();
    if (!people.truth.projects.some((p) => p.id === rest.project)) {
      throw notDone(`no project ${rest.project}.`);
    }
  }
  const matter =
    step !== undefined && step !== "" ? await matterNamed(step) : undefined;
  change.steps = matter?.steps;
  change.matter = matter?.id;
  return change;
}

/** What the connector reports for a start, in order: the agent service's three facts. */
export const START_STAGES = [
  "agent_service_accepted",
  "session_open",
  "turn_begun",
] as const satisfies readonly ProgressStep[];

/** The start's stages as the agent service's store has written them so far (`readStartFacts`): each with its time and detail. */
function stagesOf(s: ReturnType<typeof readStartFacts>) {
  const { change, session, turn } = s;
  return [
    ...(change?.agent_id !== undefined &&
    change.agent_id !== null &&
    change.agent_id !== "" &&
    (change.error === null || change.error === "")
      ? [
          {
            agent: change.agent_id,
            at: change.applied_at,
            stage: START_STAGES[0],
          },
        ]
      : []),
    ...(session
      ? [
          {
            at: session.started_at,
            link: session.link,
            session: session.ref,
            stage: START_STAGES[1],
          },
        ]
      : []),
    ...(turn?.begun_at !== undefined &&
    turn.begun_at !== null &&
    turn.begun_at !== ""
      ? [{ at: turn.begun_at, stage: START_STAGES[2] }]
      : []),
  ];
}

/** Why a start did not happen, from what the agent service wrote: its refusal, or the agent it ended before its first turn began. */
function startFailure(s: ReturnType<typeof readStartFacts>) {
  if (
    s.change?.error !== undefined &&
    s.change.error !== null &&
    s.change.error !== ""
  ) {
    return s.change.error;
  }
  return s.assignment?.why_not_started ?? null;
}

/** A start's answer from the facts read: `started`, `not_started` (refused, or its agent ended before it began) or `unconfirmed`. */
function startResult(
  s: ReturnType<typeof readStartFacts> | null,
  isSubjectHeld: boolean,
  stages: ReturnType<typeof stagesOf>,
  askId: string,
  change: AgentChange,
  limitMs: number
) {
  const reason = s ? startFailure(s) : null;
  const isStarted = stages.length === START_STAGES.length;
  let state: "not_started" | "started" | "unconfirmed" = "unconfirmed";
  if (reason !== null && reason !== "") {
    state = "not_started";
  } else if (isStarted) {
    state = "started";
  }
  return {
    action: "start",
    agent: s?.agent?.id ?? null,
    ask: askId,
    assignment: s?.assignment?.id ?? null,
    failed: isStarted
      ? null
      : {
          reason:
            reason ?? `no answer from the agent service in ${limitMs / 1000} s`,
          stage: START_STAGES[stages.length] ?? START_STAGES[2],
        },
    model: s?.agent
      ? agentSelectionOf(s.agent).model
      : (selectionOf(change)?.model ?? null),
    // A subject held by an active agent has one running.
    nothingRunning: state === "not_started" && !isSubjectHeld,
    runtime: s?.agent?.runtime ?? runtimeOf(change) ?? null,
    stages,
    state,
  };
}

function isSubjectHeldOf(
  db: Parameters<typeof holderOfMatter>[0],
  change: AgentChange
) {
  if (change.matter !== undefined && change.matter !== "") {
    return holderOfMatter(db, change.matter) !== null;
  }
  if (change.project !== undefined && change.project !== "") {
    return activeProjectOwnerOf(db, change.project) !== undefined;
  }
  return false;
}

/** A start: reports each stage once as its fact appears, ends at the last, a refusal, or the limit. */
async function waitForStart(
  line: { id: string },
  change: AgentChange,
  { report }: ToolCall,
  limitMs: number
) {
  let reported = 0;
  for (let waited = 0; ; waited += POLL_MS) {
    const read = readAgentServiceStore(
      (db) => ({
        isSubjectHeld: isSubjectHeldOf(db, change),
        s: readStartFacts(db, line.id, change),
      }),
      null
    );
    const { isSubjectHeld, s } =
      read.state === "ok" && read.value
        ? read.value
        : { isSubjectHeld: false, s: null };
    const stages = s ? stagesOf(s) : [];
    for (const { stage, ...detail } of stages.slice(reported)) {
      report({ step: stage, ...detail });
    }
    reported = stages.length;
    const failure = s ? startFailure(s) : null;
    if (
      reported === START_STAGES.length ||
      (failure !== null && failure !== "") ||
      waited >= limitMs
    ) {
      return startResult(s, isSubjectHeld, stages, line.id, change, limitMs);
    }
    await Bun.sleep(POLL_MS);
  }
}

/**
 * A start on his words in Ask Life: over once the agent service took it or refused it, never waiting for the worker's first
 * turn. What becomes of it reaches his conversation by itself, a first turn that never begins included (`settleAgentTurn`).
 */
async function waitForHandoff(
  line: { id: string },
  change: AgentChange,
  { report }: ToolCall,
  limitMs: number
) {
  for (let waited = 0; ; waited += POLL_MS) {
    const read = readAgentServiceStore((db) => {
      const {
        agent,
        assignment,
        change: taken,
      } = readStartFacts(db, line.id, change);
      const why = taken?.error ?? undefined;
      return why === undefined && agent !== null && assignment !== null
        ? {
            handed: {
              agent: agent.id,
              assignment: assignment.id,
              model: agentSelectionOf(agent).model,
              next: nextOfHanded(db, agent.id, assignment.id),
              runtime: agent.runtime,
            },
          }
        : { why };
    }, null);
    const { handed, why } = (read.state === "ok" ? read.value : null) ?? {};
    if (handed !== undefined) {
      report({ step: START_STAGES[0] });
      return {
        action: "start" as const,
        ...handed,
        result: `${RESULT_ARRIVES}; so does word that it could not start`,
        state: "handed" as const,
      };
    }
    if (why !== undefined || waited >= limitMs) {
      return {
        action: "start" as const,
        agent: null,
        failed: {
          reason:
            why ?? `no answer from the agent service in ${limitMs / 1000} s`,
        },
        state:
          why === undefined
            ? ("unconfirmed" as const)
            : ("not_started" as const),
      };
    }
    await Bun.sleep(POLL_MS);
  }
}

/** Any other action: done when the agent service applied it, refused with its reason (a throw), or not yet. */
async function waitForChange(
  line: { id: string },
  change: AgentChange,
  limitMs: number
) {
  for (let waited = 0; waited < limitMs; waited += POLL_MS) {
    const read = readAgentServiceStore(
      (db) => agentChangeOf(db, line.id),
      null
    );
    const done = read.state === "ok" ? read.value : null;
    if (done?.error !== undefined && done.error !== null && done.error !== "") {
      throw notDone(`${done.error}.`);
    }
    if (done) {
      return {
        action: change.action,
        agent: done.agent_id ?? change.agent ?? null,
        state: "done" as const,
      };
    }
    await Bun.sleep(POLL_MS);
  }
  return {
    action: change.action,
    agent: change.agent ?? null,
    state: "unconfirmed" as const,
  };
}

/** Where his word about a registered agent came from: a chat (`connector`), a CLI session (`session`), or Ask Life (with its ref and, for a start, the thread `entry` they are in). */
export type AgentChangeSource =
  | { via: "connector" }
  | { via: "session" }
  | {
      entry?: number | undefined;
      ref: string;
      /** The agent that asked for it on his words: a start never lands on it. */
      startedBy?: string | undefined;
      via: "ask-life";
    };

/** Records his word as one ask of the agent service, its Life-side facts read. */
async function recordAgentAsk(
  { said, ...rest }: RegisteredAgentChange,
  source: AgentChangeSource
) {
  const why = off("agentService");
  if (why !== undefined && why !== "") {
    throw notDone(why);
  }
  const change = await withSubject(rest);
  const askSpec =
    source.via === "ask-life"
      ? {
          instruction: {
            at: clock().toISOString(),
            quote: said,
            ref: source.ref,
          },
          via: "connector" as const,
          why: "asked through Tell Life",
        }
      : {
          instruction: requested(source.via, said),
          via: source.via,
          why:
            source.via === "session"
              ? "asked in the terminal"
              : "asked in a chat",
        };
  const line = ask(
    askSpec.instruction,
    {
      agent: AGENT_SERVICE_ID,
      agentChange: change,
      confidence: "high",
      ...(source.via === "ask-life" &&
        source.entry !== undefined && { entry: source.entry }),
      ...(source.via === "ask-life" &&
        source.startedBy !== undefined && { startedBy: source.startedBy }),
    },
    askSpec.via,
    askSpec.why
  );
  return { change, line };
}

/** His words of Ask Life's thread `entry` start a worker: handed on, answered once the agent service took them (`waitForHandoff`). */
export async function startOnOwnerAsk(
  change: RegisteredAgentChange & { action: "start" },
  call: ToolCall,
  source: { entry: number; ref: string; startedBy?: string | undefined },
  limitMs = WAIT_MS
) {
  call.report({ limitSeconds: limitMs / 1000, plan: [START_STAGES[0]] });
  const asked = await recordAgentAsk(change, { ...source, via: "ask-life" });
  return await waitForHandoff(asked.line, asked.change, call, limitMs);
}

/**
 * Records his word as an ask of the agent service, then reports what the agent service did with it (JSON): a start's stages, each as its
 * fact is written (`report`), then `started`, `not_started` or `unconfirmed`; another change `done` (a move `asked`, at once to his own apps),
 * `unconfirmed`, or refused (a throw). On a matter, his words reach the agent verbatim as `said` (its brief), never saved as the matter's
 * goal. Each call is a new ask: a repeated start for a matter its agent already holds answers with that agent.
 */
export async function changeRegisteredAgent(
  asked: RegisteredAgentChange,
  call: ToolCall & Pick<Caller, "isHisPhone" | "isMacApp"> = {
    reader: { clientId: "life", kind: "app" },
    report: () => undefined,
  },
  limitMs = WAIT_MS,
  source: AgentChangeSource = { via: "connector" }
) {
  const isStart = asked.action === "start";
  if (isStart) {
    call.report({
      limitSeconds: limitMs / 1000,
      plan: [...START_STAGES],
    });
  }
  const { change, line } = await recordAgentAsk(asked, source);
  if (isStart) {
    return await waitForStart(line, change, call, limitMs);
  }
  if (change.action !== "hand_over") {
    return await waitForChange(line, change, limitMs);
  }
  // A move takes minutes (a turn running on it ends, the new one starts): its phase is read, never waited for here.
  // His apps follow it by its id, a refusal included, and end a call sooner than the agent service may answer.
  const taken = isOwnersApp(call)
    ? "done"
    : (await waitForChange(line, change, limitMs)).state;
  return {
    action: "hand_over",
    agent: change.agent ?? null,
    move: line.id,
    state: taken === "done" ? ("asked" as const) : taken,
  };
}

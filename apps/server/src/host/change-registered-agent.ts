import { z } from "zod";
import { clock } from "../core/clock";
import { DESK_AGENT } from "../core/names";
import { off } from "../core/outputs";
import {
  agentChangeOf,
  modelOf,
  readDesk,
  readStartFacts,
  runtimeOf,
  standingAgents,
} from "../desk-store/desk-read";
import { holderOfMatter } from "../desk-store/move-read";
import { matterOfSteps } from "../memory/matters/matter-steps";
import { readMatterBook } from "../memory/matters/matters";
import { recordCorrection } from "../memory/memory-files";
import { readPeople } from "../memory/who";
import { dayNow } from "../memory/zones";
import { GoalText } from "../records/matter";
import { AgentChange } from "../records/registered-agent";
import { ask } from "./asks";
import { requested } from "./change-todo-item";
import type { ToolCall } from "./http/mcp-tool";

// His word about a registered agent, from a chat (`change_registered_agent`): one ask of the desk (`DESK_AGENT`) in
// the ledger, with the change it names (`after.agentChange`). The connector starts nothing: the desk applies it within a
// tick (`desk/moves/agent-changes.ts`), and this waits a few seconds for what it did. Only Life-side facts are checked here
// (his subject's matter); which agent, its status, the runtime and the folder are the desk's.

/** What the connector takes: the change, with a matter named by any of its ids (`step`), and his words. */
export const RegisteredAgentChange = AgentChange.omit({
  matter: true,
  steps: true,
}).extend({
  action: AgentChange.shape.action.describe(
    "start (on `step`: the matter goes to a capable registered agent profile; with no subject: registers a new runtime-profile registered agent), stop, resume, re_point (onto a new `step`), rename (`name`), change_model, hand_over (a move: `step` with `runtime`, the matter to a new agent on that runtime; `step` with `agent`, the matter to that agent; or `agent` with `runtime`, the whole agent to that runtime; answered at once with the move's id, its phase then on `read_matter`'s `move` or the agent's `switch`), continue_on_mac (his app only: opens the `agent`'s session on his Mac, pi in Terminal, Claude in his Claude app; refused while a turn runs; while open there its wakes wait, and resume once he closes it)"
  ),
  agent: AgentChange.shape.agent.describe(
    "The agent (agt_…), all but start; with hand_over and a `step`, the agent the matter moves to; with start and a `step`, his explicit pick of registered agent"
  ),
  effort: AgentChange.shape.effort.describe(
    "Its effort, when its runtime takes one (start, change_model); none: the desk's default"
  ),
  folder: AgentChange.shape.folder.describe(
    "Where its sessions start, an absolute folder (start); none: a folder of its own"
  ),
  model: AgentChange.shape.model.describe(
    "Its model (start, change_model); none: the desk's default for its runtime"
  ),
  name: AgentChange.shape.name.describe(
    'Its name, his to set (start, rename): its sessions are titled "Agent: <name>"'
  ),
  runtime: AgentChange.shape.runtime.describe(
    "claude, codex or pi; none: the desk's default"
  ),
  said: z
    .string()
    .min(1)
    .max(8000)
    .describe(
      "His own words, verbatim: a start's are its brief, and on a matter without an owner goal its goal (at most 200 characters)"
    ),
  step: z
    .string()
    .min(1)
    .optional()
    .describe("A matter's id, or one of its steps' ids, as its subject"),
});
export type RegisteredAgentChange = z.infer<typeof RegisteredAgentChange>;

/** How long the connector waits for the desk to apply his word (a start: its three stages): past it, `unconfirmed`. A tick is 5 s and may sit inside a 30 s message poll, so 15 s shows healthy starts unconfirmed. */
export const WAIT_MS = 20_000;
const POLL_MS = 500;

/** The matter `step` names (its id, or a step's): its anchors (that step first, then the rest of its steps), its steps as listed and its goal. */
async function matterNamed(step: string) {
  const v = matterOfSteps(await readMatterBook(await readPeople(), dayNow()), [
    step,
  ]);
  if (!v) {
    throw new Error(`Not done: no matter ${step}.`);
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

/** His change with its Life-side facts read: the matter named and its anchors. Throws when the matter is not his. */
async function withSubject({
  step,
  ...rest
}: Omit<RegisteredAgentChange, "said">) {
  const change: AgentChange = { ...rest };
  const matter = step ? await matterNamed(step) : undefined;
  change.steps = matter?.steps;
  change.matter = matter?.id;
  return { change, matter };
}

/** Whether starting this matter writes an owner goal. */
export const willSaveGoalOf = (
  matter: { goal?: { by: string } | null } | null | undefined
) => Boolean(matter && matter.goal?.by !== "owner");

/** A matter start's words become his goal for it (his `matter-direction`, pinned to its steps) unless he already set one, so a later follow-up start never overwrites his existing goal. */
async function saveGoal(
  matter: Awaited<ReturnType<typeof matterNamed>>,
  said: string
) {
  if (!willSaveGoalOf(matter)) {
    return;
  }
  if (!GoalText.safeParse(said).success) {
    throw new Error(
      "Not done: on a matter, `said` is its goal too: at most 200 characters."
    );
  }
  await recordCorrection({
    goal: said,
    kind: "matter-direction",
    matter: matter.id,
    steps: matter.refs,
  });
}

/** What the connector reports for a start, in order: the desk's three facts (a matter start's `goal_saved` comes before them). */
export const START_STAGES = [
  "desk_accepted",
  "session_open",
  "turn_begun",
] as const;

/** The start's stages as the desk's store has written them so far (`readStartFacts`): each with its time and detail. */
function stagesOf(s: ReturnType<typeof readStartFacts>) {
  const { change, session, turn } = s;
  return [
    ...(change?.agent_id && !change.error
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
    ...(turn?.begun_at ? [{ at: turn.begun_at, stage: START_STAGES[2] }] : []),
  ];
}

/** Why a start did not happen, from what the desk wrote: its refusal, or the agent it ended before its first turn began. */
function startFailure(s: ReturnType<typeof readStartFacts>) {
  if (s.change?.error) {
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
  let state = "unconfirmed";
  if (reason) {
    state = "not_started";
  } else if (isStarted) {
    state = "started";
  }
  return {
    action: "start",
    agent: s?.agent?.id ?? null,
    ask: askId,
    failed: isStarted
      ? null
      : {
          reason: reason ?? `no answer from the desk in ${limitMs / 1000} s`,
          stage: START_STAGES[stages.length] ?? START_STAGES[2],
        },
    model: s?.agent ? modelOf(s.agent).model : (change.model ?? null),
    // A subject held by an active agent has one running.
    nothingRunning: state === "not_started" && !isSubjectHeld,
    runtime: s?.agent?.runtime ?? runtimeOf(change),
    stages,
    state,
  };
}

function isSubjectHeldOf(
  db: Parameters<typeof holderOfMatter>[0],
  change: AgentChange
) {
  return change.matter
    ? holderOfMatter(db, change.matter) !== null
    : standingAgents(db).length > 0;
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
    const read = readDesk(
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
    if (
      reported === START_STAGES.length ||
      (s && startFailure(s)) ||
      waited >= limitMs
    ) {
      return startResult(s, isSubjectHeld, stages, line.id, change, limitMs);
    }
    // biome-ignore lint/performance/noAwaitInLoops: polls the desk's facts
    await Bun.sleep(POLL_MS);
  }
}

/** Any other action: done when the desk applied it, refused with its reason (a throw), or not yet. */
async function waitForChange(
  line: { id: string },
  change: AgentChange,
  limitMs: number
) {
  for (let waited = 0; waited < limitMs; waited += POLL_MS) {
    const read = readDesk((db) => agentChangeOf(db, line.id), null);
    const done = read.state === "ok" ? read.value : null;
    if (done?.error) {
      throw new Error(`Not done: ${done.error}.`);
    }
    if (done) {
      return {
        action: change.action,
        agent: done.agent_id ?? change.agent ?? null,
        state: "done",
      };
    }
    // biome-ignore lint/performance/noAwaitInLoops: polls the desk's answer
    await Bun.sleep(POLL_MS);
  }
  return {
    action: change.action,
    agent: change.agent ?? null,
    state: "unconfirmed",
  };
}

/** Where his word about a registered agent came from: a chat (`connector`), a CLI session (`session`), or Ask Life (with its ref). */
export type AgentChangeSource =
  | { via: "connector" }
  | { via: "session" }
  | { ref: string; via: "ask-life" };

/**
 * Records his word as an ask of the desk, then reports what the desk did with it (JSON): a start's stages, each as its
 * fact is written (`report`), then `started`, `not_started` or `unconfirmed`; another change `done`, `unconfirmed`, or
 * refused (a throw). A start on a matter with no owner goal yet saves his words as its goal (`goal_saved`, leaving an
 * existing owner goal untouched): the one place a start's goal is written. Each call is a new ask: a repeated start for
 * a matter its agent already holds answers with that agent.
 */
export async function changeRegisteredAgent(
  { said, ...rest }: RegisteredAgentChange,
  call: ToolCall = {
    reader: { clientId: "life", kind: "app" },
    report: () => undefined,
  },
  limitMs = WAIT_MS,
  source: AgentChangeSource = { via: "connector" }
) {
  const why = off("desk");
  if (why) {
    throw new Error(`Not done: ${why}`);
  }
  const { change, matter } = await withSubject(rest);
  const isStart = change.action === "start";
  if (isStart) {
    call.report({
      limitSeconds: limitMs / 1000,
      plan: [
        ...(willSaveGoalOf(matter) ? ["goal_saved"] : []),
        ...START_STAGES,
      ],
    });
    if (matter && willSaveGoalOf(matter)) {
      await saveGoal(matter, said);
      call.report({ at: clock().toISOString(), step: "goal_saved" });
    }
  }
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
    { agent: DESK_AGENT, agentChange: change, confidence: "high" },
    askSpec.via,
    askSpec.why
  );
  if (change.action === "hand_over") {
    // A move takes minutes (a turn running on it ends, the new one starts): its phase is read, never waited for here.
    return {
      action: "hand_over",
      agent: change.agent ?? null,
      move: line.id,
      state: "asked",
    };
  }
  return isStart
    ? waitForStart(line, change, call, limitMs)
    : waitForChange(line, change, limitMs);
}

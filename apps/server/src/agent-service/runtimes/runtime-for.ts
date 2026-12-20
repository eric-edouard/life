import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import {
  readActiveAgentRuntimes,
  selectionOf,
} from "../../agent-service-reads/agent-service-read";
import type { ParkedSession } from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { settings } from "../../core/settings";
import type { AgentService } from "../store/agent-service-writes";
import { switchAgentSession } from "../store/agent-session-writes";
import type { Runtime } from "./contract";

// Which runtime runs an agent: the one the agent service drives for its T3 instance (`runtimeFor`). An instance it
// drives no runtime for, or one that can't run, refuses with its reason; nothing runs in its place (no fallback, the
// owner's direction of 19 Dec 2026).

const now = () => clock().toISOString();

/** A start's refusal while nothing he set names what it runs on (a fresh install): his to pick. */
export const NO_AGENT_CHOICE =
  "no agent choice is set: pick one in Settings › Agents";

/** The runtime `agentService` drives for instance `name`, if any: the one lookup every agent service caller uses. */
export const runtimeFor = (
  agentService: AgentService,
  name: string
): Runtime | undefined =>
  agentService.runtimes[name] ?? agentService.instances?.runtime(name);

/**
 * The instance ids the agent service answers for now: its own runtimes', what an active agent or his settings name, and
 * what T3 listed last (`readAgentChoices`). Sorted.
 */
export function instanceIdsOf(agentService: AgentService) {
  const s = settings().agentService;
  const named = [
    s?.defaultSelection?.instanceId,
    ...Object.values(s?.roleSelections ?? {}).map((r) => r?.instanceId),
    ...Object.keys(s?.instanceDefaults ?? {}),
  ];
  const active = agentService.instances
    ? readActiveAgentRuntimes(agentService.db)
    : [];
  const listed = agentService.instances
    ? (readAgentChoices()?.instances.map((i) => i.instanceId) ?? [])
    : [];
  return [
    ...new Set([
      ...Object.keys(agentService.runtimes),
      ...(agentService.instances ? [...named, ...active, ...listed] : []),
    ]),
  ]
    .filter((id): id is string => typeof id === "string")
    .toSorted();
}

/** Why `runtime` can't run now: its own block, or none the agent service drives by that name. */
export const blockOf = async (
  agentService: AgentService,
  runtime: string,
  mode?: "interactive"
) => {
  const r = runtimeFor(agentService, runtime);
  return r
    ? await r.block(mode)
    : `${runtime} is not an instance the agent service runs: pick another in Settings › Agents`;
};

/**
 * Why `start` can't run: none while the selection it takes (`selectionOf`: the one it names, else its role's, else the
 * agent service's default) runs. Every start asks here once, never naming an instance itself.
 */
export async function startBlockOf(
  agentService: AgentService,
  start: Parameters<typeof selectionOf>[0]
) {
  const selection = selectionOf(start);
  return selection
    ? await blockOf(
        agentService,
        selection.instanceId,
        start.role === "main" ? "interactive" : undefined
      )
    : NO_AGENT_CHOICE;
}

/**
 * Agent `id` switched to `runtime`, in the caller's transaction: its open session parked (`why_ended` `'runtime'`),
 * the parked `reusable` one reopened, else a fresh one at its next wake (what was handed to the old session handed again).
 */
export function switchAgentRuntime(
  db: AgentService["db"],
  id: string,
  runtime: string,
  reusable: ParkedSession | null
) {
  switchAgentSession(db, { agentId: id, at: now(), reusable, runtime });
}

/**
 * Whether agent `a`'s session is seen stopped (its runtime says idle or gone; none at all is), so a switch of its
 * runtime never leaves two sessions on one agent's agent tool server. Anything else, a failed look included, waits.
 */
export async function isSessionDone(agentService: AgentService, a: AgentRow) {
  if (a.session === null) {
    return true;
  }
  const state = await runtimeFor(agentService, a.runtime)
    ?.state(a.session)
    .catch(() => null);
  return state === "idle" || state === "gone";
}

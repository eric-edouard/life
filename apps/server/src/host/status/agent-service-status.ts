import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { readJson } from "../../core/files";
import { holder } from "../../core/lock";
import { AGENT_SERVICE_PARKED } from "../../core/paths";
import { isActiveAgentStatus } from "../../wire/agent-status";
import { agentsNow } from "../agents/agents-now";
import type { Card } from "../health/card";
import { firstOf } from "../health/card";

// The status card "Agents": the agent service's helper and its registered agents, read from its store read-only (no matter
// book). Red when the agent service is on and a store step failed since its helper started (it parks, for days if nothing starts
// it again, its reason in `AGENT_SERVICE_PARKED`: `agent-service.ts`), its store unreadable or its helper not running; amber when
// an agent shows amber.

/** The card at `now`. */
export function agentServiceCard(now: number): Card {
  const read = readAgentServiceStore((db) => agentsNow(db, now), []);
  const helper = holder("agent-service");
  const parked = readJson<{ at: string; error: string }>(AGENT_SERVICE_PARKED);
  const failed =
    read.state !== "off" &&
    helper !== null &&
    parked &&
    Date.parse(parked.at) >= helper.since.getTime()
      ? parked
      : undefined;
  const agents = read.state === "ok" ? read.value : [];
  const amber = agents.filter((a) => a.amber.length > 0);
  const active = agents.filter((a) => isActiveAgentStatus(a.status)).length;
  return {
    ...firstOf(
      [read.state === "off", { tone: "idle", word: "off" }],
      [failed !== undefined, { tone: "bad", word: "store step failed" }],
      [read.state === "unreadable", { tone: "bad", word: "unreadable" }],
      [!helper, { tone: "bad", word: "not running" }],
      [amber.length > 0, { tone: "warn", word: `${amber.length} amber` }],
      [true, { tone: active > 0 ? "ok" : "idle", word: `${active} active` }]
    ),
    ...(failed && { at: failed.at }),
    group: "outputs",
    headline: failed
      ? failed.error
      : `${active} agent${active === 1 ? "" : "s"} active`,
    id: "agents",
    name: "Agents",
  };
}

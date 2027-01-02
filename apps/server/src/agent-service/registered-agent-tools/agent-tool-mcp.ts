import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { rolePolicyOf } from "../../agent-service-reads/agent-role-policy";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { notDone, Refused } from "../../core/refused";
import { buildServer } from "../../host/http/mcp";
import { lifeServerOf, saysOf, tool } from "../../host/http/mcp-tool";
import type {
  AgentToolRole,
  SharedWrite,
} from "../../host/http/tools/shared-write";
import { ACTS_ON_HIS_WORDS, inputAt } from "../../host/http/tools/shared-write";
import { SHARED_WRITES } from "../../host/http/tools/shared-writes";
import { canSignInNow } from "../../memory/asks/access";
import { BLOCKS, blockGuideOf } from "../../wire/answer-blocks";
import { readSpokenEvidence } from "../main-session/spoken-evidence";
import { isReadingThisLife } from "../runtimes/connector-reads";
import type { TurnCredentialGrant } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { agentToolCallerOf } from "./agent-tool-caller";
import { artifactToolsOf } from "./artifact-tools";
import { keptFileToolsOf } from "./kept-file-tools";
import { mainSessionToolsOf } from "./main-session-tools";
import { outsideWorkToolsOf } from "./outside-work-tools";
import { peerToolsOf } from "./peer-tools";
import type { RegisteredAgentTool } from "./registered-agent-tool";
import { agentToolRoleOf, ANY_TURN } from "./registered-agent-tool";
import { refuseAgentToolCall } from "./turn-refusal";
import { workToolsOf } from "./work-tools";

// The agent tool server's MCP tool surface (`agent-tool-server.ts` serves it on `/mcp/<agt_…>`): an agent's own work (`work-tools.ts`), the
// main session's (`main-session-tools.ts`), outside work (`outside-work-tools.ts`), and the writes the connector shares
// (`SHARED_WRITES`), each shown as its role line then the connector's line, its tool page served beside the agent tool server
// (`readsServerOf`), or then its whole text to an agent with no reads there (`sharedWithAgentTools`). Each agent's tool server lists
// only the tools of its role (`allowedAgentRoles`, `agentToolRoleOf`); each tool's run gets its caller (`agentToolCallerOf`).

/** His words, as the agent tool server finds them in his ask: the main session's `said`. */
const HIS_WORDS =
  "on {{owner}}'s words (`said`, {{owner}}'s own words from this or a recent ask)";

/**
 * A shared write's first line through the agent tool server of an agent in `role`, by the roles whose agent tool server
 * lists it (`allowedAgentRoles`) and its `said`: the main session passes his words wherever a write takes them; a worker
 * quotes its assignment's words only where `said` is required (a card's optional `said` is the main session's alone).
 */
function roleLineOf(
  roles: readonly AgentToolRole[],
  role: AgentToolRole,
  said: z.ZodType | undefined
) {
  if (roles.length === 1 && roles[0] === "main") {
    return `The main session only, ${HIS_WORDS}: `;
  }
  if (role === "main" && said !== undefined) {
    return `The main session, ${HIS_WORDS}: `;
  }
  return role === "worker" && said?.isOptional() === false
    ? "In `said`, quote the owner's words this assignment was given: "
    : "";
}

/** System/design reads omitted from narrow roles (`reminders`, `peers`) so their `/reads` stays focused. */
const NARROW_ROLE_EXCLUDED_READS = [
  "read_design_catalog",
  "read_processing_runs",
  "read_memory_changes",
  "read_system_resource_samples",
  "read_calendar",
  "read_chat_list",
  "search_chat_messages",
  "read_integrations",
] as const;

/**
 * The connector's reads agent `id` gets beside its agent tool server (`/reads/<agt_…>`): `buildServer("reads")`, with the tool
 * pages of every tool its role holds (its turn's, `grant`), which its agent tool server points to (`registeredAgentToolServer`).
 */
export function readsServerOf(
  agentService: AgentService,
  id: string,
  grant?: TurnCredentialGrant
) {
  const agent = agentOf(agentService.db, id);
  const role = agentToolRoleOf(agent, grant?.power);
  const policy = rolePolicyOf(agent?.role);
  if (policy?.readsScope === "lookups_only")
    return buildServer("reads", { onlyLifeLookups: true });
  const server = buildServer("reads", {
    agentRole: role,
    ...(role === "main" ? { isMainSession: true } : {}),
    ...(policy?.readsScope === "narrow"
      ? { excludeTools: NARROW_ROLE_EXCLUDED_READS }
      : {}),
    // The setup list is for the turns that can act on the computer.
    ...(role === "reader" ? { excludeTools: ["read_integrations"] } : {}),
  });
  if (role === "main") {
    server.spokenEvidence = (conversation, refs) =>
      readSpokenEvidence(agentService.db, conversation, refs);
    server.pages.set(
      "answer_blocks",
      Object.entries(BLOCKS)
        .map(([kind, block]) => blockGuideOf(kind, block))
        .join("\n")
    );
  } else if (role === "host_update") {
    server.pages.set("answer_blocks", blockGuideOf("visual", BLOCKS.visual));
  }
  const allowed = [
    ...registeredAgentToolsOf(agentService, id),
    ...SHARED_WRITES,
  ].filter(
    (t) => t.allowedAgentRoles.includes(role) && t.isOffered?.() !== false
  );
  if (role !== "worker" || !canSignInNow()) {
    server.pages.set(
      "signin",
      role === "main"
        ? "Only a worker with website sign-in tools can ask for a sign-in. Use `forward_owner_ask_to_agent` (or `change_registered_agent` `start` when no worker is active) to hand the task to a worker. Never ask for a password or recovery key."
        : "Website sign-in is unavailable in this role or on this computer. Report the missing access. Never ask for a password or recovery key."
    );
  }
  for (const t of allowed) {
    const [, page] = saysOf(t.says);
    if (page !== undefined && page.length > 0) {
      server.pages.set(t.name, page);
    }
  }
  return server;
}

/** A tool's whole text to an agent with no reads beside its agent tool server (a second Life): its line, then its page. */
const wholeTextOf = (line: string, page: string | undefined) =>
  page === undefined ? line : `${line}\n\n${page}`;

/** Agent `id`'s own registered agent tools, every role's: each server keeps its role's (`allowedAgentRoles`). */
const registeredAgentToolsOf = (agentService: AgentService, id: string) => [
  ...workToolsOf(agentService, id),
  ...mainSessionToolsOf(agentService),
  ...artifactToolsOf(agentService),
  ...outsideWorkToolsOf(agentService, id),
  ...peerToolsOf(agentService),
  ...keptFileToolsOf(agentService),
];

/** The assignment a managed-turn call acts on: strictly the granted `(turnId, assignmentId, subjectId)`. */
const grantedAssignmentOf = (
  agentService: AgentService,
  id: string,
  grant: TurnCredentialGrant
): { s: AssignmentRow; turn: ReturnType<typeof turnOf> & object } => {
  const turn = turnOf(agentService.db, grant.turnId);
  const s = assignmentOf(agentService.db, grant.assignmentId);
  if (
    turn === null ||
    turn.ended_at !== null ||
    turn.agent_id !== id ||
    s === null ||
    s.closed_at !== null ||
    (s.matter_id ?? undefined) !== (grant.subjectId ?? undefined)
  ) {
    throw notDone("this turn's authority has ended.");
  }
  return { s, turn };
};

/** An agent service act's answer, or its refusal (`{ error }`) thrown as the agent tool server's: its words unchanged. */
const refusedOrAnswerOf = <T>(r: T): T => {
  if (typeof r === "object" && r !== null && "error" in r) {
    const why = r.error;
    throw new Refused(
      "not_done",
      typeof why === "string" ? why : JSON.stringify(why)
    );
  }
  return r;
};

const AGENT_TOOL_INPUTS = new Map<string, z.ZodObject>();

/**
 * Registered agent tool `name`'s input, cached on its first server and reused (`compiledToolOf` then compiles it once):
 * the agent tool server's definitions are built per request, while each tool's input shape is fixed by its name.
 */
const agentToolInputOf = (key: string, input: z.ZodObject): z.ZodObject => {
  const known = AGENT_TOOL_INPUTS.get(key) ?? input;
  AGENT_TOOL_INPUTS.set(key, known);
  return known;
};

/**
 * Agent `id`'s tool server: the tools of its role (`agentToolRoleOf`, its turn's power from `grant`), registered as the connector's are (`tool()`), each refused
 * unless the agent is active (`read_agent_turn_context` aside), and each acting strictly on its managed turn's granted assignment (`grantedAssignmentOf`).
 */
export function registeredAgentToolServer(
  agentService: AgentService,
  id: string,
  grant: TurnCredentialGrant,
  options?: { allowedTools?: ReadonlySet<string> }
) {
  const server = lifeServerOf(
    "registered-agent-tools",
    // Declared here, not by the first tool: a role with none still answers an empty list. `listChanged` false: each
    // request builds its own server, so the list never changes under one, and Claude keeps no stream open to hear it.
    new McpServer(
      { name: "agent_service", version: "1" },
      { capabilities: { tools: { listChanged: false } } }
    )
  );
  // A turn of read-only power gets the reader's tools alone, whatever its runtime let through (`AgentPower`).
  const role = agentToolRoleOf(agentOf(agentService.db, id), grant.power);
  server.agentRole = role;
  // Every session of his own Life reads beside its agent tool server (`isReadingThisLife`): a tool shows its line and points
  // to its page there; a second Life's agent, with no reads, gets its line and its page (`wholeTextOf`).
  const hasReads = isReadingThisLife();
  const agentTool = ({
    allowedAgentRoles,
    run,
    turnRules = ANY_TURN,
    ...def
  }: RegisteredAgentTool<z.ZodObject>) =>
    allowedAgentRoles.includes(role) &&
    tool(server, {
      ...def,
      says: hasReads
        ? def.says
        : wholeTextOf(saysOf(def.says)[0], saysOf(def.says)[1]),
      input: agentToolInputOf(`${role}:${def.name}`, def.input),
      run: async (args, call) => {
        const a = agentOf(agentService.db, id);
        if (!turnRules.whileInactive && a?.status !== "active") {
          throw notDone(`${id} is not active.`);
        }
        const at = grantedAssignmentOf(agentService, id, grant);
        refuseAgentToolCall(agentService, turnRules, args, at.turn, a, at.s);
        const r = await run(
          args,
          at.s,
          at.turn,
          agentToolCallerOf(agentService, a, at.s, at.turn, call, grant.power)
        );
        return refusedOrAnswerOf(r) ?? "Done.";
      },
    });
  /**
   * A write the connector shares (`SharedWrite`), a `write` as every tool here but a read: its role line, then the
   * connector's line and its tool page (opened from the reads beside the agent tool server, `readsServerOf`), or, to an agent
   * with no reads there, its whole text.
   */
  const sharedWithAgentTools = (w: SharedWrite<z.ZodObject>) => {
    const roleOmit = w.omitForRole?.[role];
    const surface =
      roleOmit && roleOmit.length > 0
        ? {
            ...w.agentTool,
            omit: [...(w.agentTool?.omit ?? []), ...roleOmit],
          }
        : w.agentTool;
    const input = inputAt(w.input, surface);
    const rawSaid = new Map<string, unknown>(Object.entries(input.shape)).get(
      "said"
    );
    const saidSchema = rawSaid instanceof z.ZodType ? rawSaid : undefined;
    const roleLine = roleLineOf(w.allowedAgentRoles, role, saidSchema);
    const [line, page] = saysOf(w.says);
    return agentTool({
      access: "write",
      allowedAgentRoles: w.allowedAgentRoles,
      input,
      isLoadedAtStart: w.isLoadedAtStart,
      isOffered: w.isOffered,
      name: w.name,
      run: (args, _s, _turn, caller) => w.run(args, caller),
      says:
        hasReads && typeof page === "string" && page !== ""
          ? [`${roleLine}${line}`, page]
          : `${roleLine}${wholeTextOf(line, page)}`,
      // The main session's newest words are its own turn's; a worker's may wait unread.
      turnRules:
        w.turnRules ?? (role === "worker" ? ACTS_ON_HIS_WORDS : undefined),
    });
  };
  const allowedTools = options?.allowedTools;
  for (const t of registeredAgentToolsOf(agentService, id)) {
    if (
      allowedTools === undefined ||
      (t.access === "read" && allowedTools.has(t.name))
    ) {
      agentTool(t);
    }
  }
  if (allowedTools === undefined) {
    for (const w of SHARED_WRITES) {
      sharedWithAgentTools(w);
    }
  }
  return server;
}

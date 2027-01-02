import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";

import type { AgentPower } from "../../core/agent-role";
import { agentToolUrlsOf } from "../../core/agent-tool-wire";
import { same } from "../../core/secret";
import { newTraceId } from "../../core/trace";
import { AGENT_TOOL_PORT } from "../../host/connector/connector-http";

// Each managed turn's tool-server credential:
// Managed turns started by the agent service receive an ephemeral random turn token (`trn_<hex>`) bound to
// `(turnId, agentId, assignmentId, subjectId)` and revoked immediately when the turn settles, cancels, rolls back,
// or changes subject. Only a live `trn_` credential arms the embedded T3's MCP doors (`t3-turn.ts`) and authenticates
// against the agent tool server.

/** Prefix identifying a turn-scoped revocable bearer token, the only credential the agent tool server accepts. */
export const TURN_CREDENTIAL_PREFIX = "trn_";
const TURN_TOKEN_BYTES = 32;

/** A revocable in-memory credential bound to one claimed agent service turn and its subject. */
export interface TurnCredentialGrant {
  readonly isolated?: boolean;
  readonly agentId: string;
  readonly assignmentId: string;
  readonly key: string;
  /** What the turn may do, read once as it is claimed (`readAssignmentPower`): its session's tool shape and its agent tool server's role. */
  readonly power: AgentPower;
  readonly subjectId?: string | null;
  readonly traceId: string;
  readonly turnId: number;
}

// A turn ID is unique only inside the service database that claimed it. A turn holds its own grant and the keys of the
// threads its agent delegated to (`agent-tool-server.ts`): each child its own random key, the turn's binding and power,
// revoked with the turn.
interface TurnGrants {
  isolated?: AbortController;
  childKeys: Set<string>;
  grant: TurnCredentialGrant;
}
const grants = new WeakMap<Database, Map<number, TurnGrants>>();

const newKey = () =>
  `${TURN_CREDENTIAL_PREFIX}${randomBytes(TURN_TOKEN_BYTES).toString("hex")}`;

export function issueTurnCredential(
  db: Database,
  input: Omit<TurnCredentialGrant, "key" | "traceId"> & { traceId?: string }
): TurnCredentialGrant {
  const turns = grants.get(db) ?? new Map<number, TurnGrants>();
  const grant: TurnCredentialGrant = {
    ...input,
    key: newKey(),
    traceId: input.traceId ?? newTraceId(),
  };
  turns.get(input.turnId)?.isolated?.abort();
  turns.set(input.turnId, { childKeys: new Set(), grant });
  grants.set(db, turns);
  return grant;
}

/**
 * A new key for a thread delegated under the live full-power turn whose own key is `turnKey`: the turn's binding (turn, agent,
 * assignment, subject, power), a key of its own, revoked with the turn; none once that turn is revoked.
 */
export function issueChildTurnCredential(
  db: Database,
  turnKey: string
): string | undefined {
  for (const turn of grants.get(db)?.values() ?? []) {
    if (
      turn.grant.isolated !== true &&
      turn.grant.power === "full" &&
      same(turnKey, turn.grant.key)
    ) {
      const key = newKey();
      turn.childKeys.add(key);
      return key;
    }
  }
  return undefined;
}

/** Sets turn `turnId`'s power on its live credential (its key unchanged), read once it was claimed; none once revoked. */
export const setTurnCredentialPower = (
  db: Database,
  turnId: number,
  power: AgentPower
): void => {
  const turn = grants.get(db)?.get(turnId);
  if (turn) {
    if (power !== "full") turn.childKeys.clear();
    turn.isolated?.abort();
    turn.grant = { ...turn.grant, power };
  }
};

/** Updates turn `turnId`'s bound `subjectId` on its live credential when a worker attaches to or drops its own Matter mid-turn. */
export const setTurnCredentialSubject = (
  db: Database,
  turnId: number,
  subjectId: string | null
): void => {
  const turn = grants.get(db)?.get(turnId);
  if (turn) {
    turn.isolated?.abort();
    turn.grant = { ...turn.grant, subjectId };
  }
};

/** Revokes turn `turnId`'s credential and every key delegated under it. */
export function revokeTurnCredential(db: Database, turnId: number): void {
  closeIsolatedAccess(db, turnId);
  grants.get(db)?.delete(turnId);
}

export function revokeAgentTurnCredentials(
  db: Database,
  agentId: string
): void {
  const turns = grants.get(db);
  if (!turns) {
    return;
  }
  for (const [id, turn] of turns) {
    if (turn.grant.agentId === agentId) {
      revokeTurnCredential(db, id);
    }
  }
}

export function activeTurnCredentialOf(
  db: Database,
  turnId: number
): TurnCredentialGrant | undefined {
  return grants.get(db)?.get(turnId)?.grant;
}

/** The live turn grant `given` authenticates for agent `agentId`: the turn's own key or a key delegated under it. */
export function verifyTurnCredential(
  db: Database,
  agentId: string,
  given: string
): TurnCredentialGrant | undefined {
  for (const { childKeys, grant } of grants.get(db)?.values() ?? []) {
    if (
      grant.agentId === agentId &&
      (same(given, grant.key) ||
        (grant.isolated !== true &&
          grant.power === "full" &&
          [...childKeys].some((k) => same(given, k))))
    ) {
      return grant;
    }
  }
  return undefined;
}

/** Where agent `id`'s session reaches its agent tool server, and its live turn bearer token (`""` when no turn is claimed, which arms nothing). */
export const agentToolConnectionOf = (
  id: string,
  token?: string,
  traceId?: string
) => ({
  key: token ?? "",
  ...(typeof traceId === "string" && traceId !== "" ? { traceId } : {}),
  url: agentToolUrlsOf(`http://127.0.0.1:${AGENT_TOOL_PORT}`, id).mcp,
});

export function closeIsolatedAccess(db: Database, turnId: number) {
  grants.get(db)?.get(turnId)?.isolated?.abort();
}

/** One isolated launch per root grant. A retired launch cannot be armed again. */
export function bindIsolatedAccess(db: Database, grant: TurnCredentialGrant) {
  const turn = grants.get(db)?.get(grant.turnId);
  if (!turn || turn.grant !== grant || turn.isolated)
    throw new Error("Inactive agent grant");
  turn.isolated = new AbortController();
  return turn.isolated;
}

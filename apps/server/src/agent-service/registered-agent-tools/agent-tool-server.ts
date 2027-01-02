import { createMcpHandler } from "@modelcontextprotocol/server";

import {
  agentOf,
  assignmentOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { isPluginReadsThread } from "../../agent-service-reads/t3-thread-class";
import { DOOR_PATH, parseSpend } from "../../core/agent-tool-wire";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { newTraceId, recordSpan } from "../../core/trace";
import { text } from "../../host/connector/connector-http";
import type { LifeServer } from "../../host/http/mcp-tool";
import { activeTurnOf } from "../agent-turns/active-turns";
import { spendingStopInTurn } from "../owner-requests/spending-stop";
import { portBodyOf } from "../runtimes/agent-tool-port-requests";
import { isReadingThisLife } from "../runtimes/connector-reads";
import type { TurnCredentialGrant } from "../runtimes/session-tool-credentials";
import {
  issueChildTurnCredential,
  revokeTurnCredential,
  TURN_CREDENTIAL_PREFIX,
  verifyTurnCredential,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { readsServerOf, registeredAgentToolServer } from "./agent-tool-mcp";
import { isReadsDoorOnly } from "./registered-agent-tool";

// The agents' own paths of the agent tool server (the agent service spec, 5.2), the agent service's HTTP server on loopback only: `/mcp/<agt_…>`
// (its MCP tools in `agent-tool-mcp.ts`), `/reads/<agt_…>` and `/spending/<agt_…>`. Its other paths, his main session's and the embedded T3's, are
// answered beside this file (`agent-tool-port.ts`). Each managed turn authenticates with its ephemeral revocable turn credential
// (`trn_…`, `session-tool-credentials.ts`), which T3's MCP gateway sends for the armed turn (patch 0015). It is the one MCP server of the
// sessions the agent service starts: their agent tool server and the connector's reads (`READS_SERVER`), on every runtime alike.

const BEARER = /^Bearer /;
const READS_IDLE_S = 60;
const MCP_IDLE_S = 130;

/** `POST /spending/<agt_…>`: the spending stop's answer for agent `id`'s running turn, `{ usd }` billed so far. */
async function spendingFetch(
  agentService: AgentService,
  id: string,
  req: Request,
  grant: TurnCredentialGrant
) {
  const spend = await portBodyOf(req, parseSpend);
  if (spend === undefined) {
    return text("not a spend", 400);
  }
  return Response.json({
    stop: spendingStopInTurn(agentService, id, spend.usd, grant.turnId),
  });
}

/** Authenticates a bearer token for agent `id`: requires a live turn-scoped grant (`trn_…`). */
export function authenticateAgentRequest(
  agentService: AgentService,
  id: string,
  given: string
): { grant: TurnCredentialGrant; ok: true } | { ok: false } {
  const a = agentOf(agentService.db, id);
  if (!(a && given.startsWith(TURN_CREDENTIAL_PREFIX))) {
    return { ok: false };
  }
  const grant = verifyTurnCredential(agentService.db, id, given);
  if (!grant) {
    return { ok: false };
  }
  const t = turnOf(agentService.db, grant.turnId);
  const s = assignmentOf(agentService.db, grant.assignmentId);
  if (
    !t ||
    t.ended_at !== null ||
    (isReadsDoorOnly(a) &&
      (t.session === null || !isPluginReadsThread(t.session))) ||
    t.agent_id !== id ||
    t.assignment_id !== grant.assignmentId ||
    !s ||
    s.closed_at !== null ||
    (s.matter_id ?? undefined) !== (grant.subjectId ?? undefined)
  ) {
    revokeTurnCredential(agentService.db, grant.turnId);
    return { ok: false };
  }
  return { grant, ok: true };
}

/**
 * The agent tool server's requests, each carrying its live turn's revocable bearer token (`trn_…`; else 401, the same
 * for an unknown agent, wrong key, or revoked turn):
 * `/mcp/<agt_…>`, its tools (`agent-tool-mcp.ts`); `/reads/<agt_…>`, the connector's reads and the tool pages of every tool its role holds
 * (`readsServerOf`: no tool that writes is registered), on his own Life and a frozen copy only (`isReadingThisLife`);
 * `POST /spending/<agt_…>`, `{ usd }` its running turn was billed so far, the spending stop's answer
 * (`{ stop }`, the line that ends the turn, null while under it: `spendingStopInTurn`). 404 for any other path: none answers without a key.
 */
export function agentToolRequestHandler(agentService: AgentService) {
  const paths: Record<
    string,
    (req: Request, id: string, grant: TurnCredentialGrant) => Promise<Response>
  > = {
    mcp: (req, id, grant) => {
      const { traceId } = grant;
      return servedOnce(
        registeredAgentToolServer(agentService, id, grant),
        req,
        "registered-agent-tools",
        {
          agent: id,
          traceId,
          turn: String(grant.turnId),
        }
      );
    },
    reads: async (req, id, grant) => {
      if (!isReadingThisLife()) {
        return text("not found", 404);
      }
      const { traceId } = grant;
      const spanId = newTraceId();
      const started = performance.now();
      try {
        const res = await servedOnce(
          readsServerOf(agentService, id, grant),
          req,
          `reads:${id}`,
          {
            readsFor: id,
            traceId,
          }
        );
        recordSpan("agent-tool-server.reads", performance.now() - started, {
          counters: { status: res.status },
          ok: res.ok,
          spanId,
          traceId,
        });
        return res;
      } catch (error) {
        recordSpan("agent-tool-server.reads", performance.now() - started, {
          ok: false,
          spanId,
          traceId,
        });
        throw error;
      }
    },
    spending: (req, id, grant) => spendingFetch(agentService, id, req, grant),
  };
  return async (
    req: Request,
    server?: Pick<Bun.Server<undefined>, "timeout">
  ) => {
    const url = new URL(req.url);
    const [, path, id] = DOOR_PATH.exec(url.pathname) ?? [];
    const serve =
      typeof path === "string" && path !== "" ? paths[path] : undefined;
    if (serve === undefined || typeof id !== "string" || id === "") {
      return text("not found", 404);
    }
    const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
    const auth = authenticateAgentRequest(agentService, id, given);
    if (
      !auth.ok ||
      (auth.grant.isolated === true && path !== "spending") ||
      (path !== "spending" &&
        activeTurnOf(agentService.db, auth.grant.turnId)?.isToolAccessClosed ===
          true) ||
      (path !== "reads" && isReadsDoorOnly(agentOf(agentService.db, id)))
    ) {
      return text("unauthorized", 401);
    }
    // Life's T3 patch 0015: a delegated child validated by T3's McpGatewayHttp carries its root's live `trn_` token
    // plus `x-t3-child-thread`; bind its request to a child credential revoked with the root turn.
    const childThread = req.headers.get("x-t3-child-thread")?.trim();
    let effectiveGrant = auth.grant;
    if (childThread !== undefined) {
      if (!childThread) return text("unauthorized", 401);
      const childKey = issueChildTurnCredential(agentService.db, given);
      const childAuth =
        childKey === undefined
          ? { ok: false as const }
          : authenticateAgentRequest(agentService, id, childKey);
      if (!childAuth.ok) {
        return text("unauthorized", 401);
      }
      effectiveGrant = childAuth.grant;
    }
    // A cold read of the open requests or a matter can wait on a shared projection for tens of seconds.
    // Keep only authenticated reads connected. Never replay a disconnected call.
    if (path === "reads") {
      server?.timeout(req, READS_IDLE_S);
    }
    // A signed-in site's save reads up to 10 MiB back from its page (`read_signed_in_site`, `USE_MS`).
    if (path === "mcp") {
      server?.timeout(req, MCP_IDLE_S);
    }
    return await serve(req, id, effectiveGrant);
  };
}

/**
 * One MCP request served by `server`, built for it (its tools read live settings), as `clientId` with `extra`; the
 * server closed once the response's body ends, its reader goes (Bun calls no `flush` on a cancel) or the handler
 * throws, so no request leaves one behind.
 */
async function servedOnce(
  server: LifeServer,
  req: Request,
  clientId: string,
  extra: Record<string, string>
) {
  const close = () =>
    server.mcp.close().catch((error: unknown) => {
      log("agent-service.runtime", {
        ...errorOf(error),
        clientId,
        ok: false,
        what: "mcp.close",
      });
    });
  let res: Response;
  try {
    res = await createMcpHandler(() => server.mcp, {}).fetch(req, {
      authInfo: { clientId, extra, scopes: [], token: "" },
    });
  } catch (error) {
    await close();
    throw error;
  }
  if (!res.body) {
    await close();
    return res;
  }
  // A transformer's `cancel` (Streams spec, called by Bun) is not in TypeScript's lib yet.
  const closing: Transformer<Uint8Array, Uint8Array> & {
    cancel: () => unknown;
  } = { cancel: close, flush: close };
  const body = res.body.pipeThrough(new TransformStream(closing));
  return new Response(body, res);
}

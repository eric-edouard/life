import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  agentOf,
  assignmentOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import {
  agentToolUrlsOf,
  DOOR_PATH,
  parseSpend,
} from "../../core/agent-tool-wire";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { settings } from "../../core/settings";
import {
  newTraceId,
  parseTraceId,
  recordSpan,
  TRACE_HEADER,
} from "../../core/trace";
import {
  AGENT_TOOL_PORT,
  MAIN_SESSION_PATH,
  PROVIDER_SETUP_PATH,
  text,
} from "../../host/connector/connector-http";
import { localAdmission } from "../../host/connector/local-key";
import { UNSURE_STATUS } from "../../host/connector/provider-setup-call";
import type { LifeServer } from "../../host/http/mcp-tool";
import type { MainSessionLine } from "../../wire/main-session-wire";
import {
  IN_APP_HEADER,
  isAskOf,
  MainSessionAsk,
} from "../../wire/main-session-wire";
import {
  askLife,
  cancelMainSessionWake,
  keepMainSession,
  reactToEntry,
  STOP_NEEDS_KEY,
  stopMainSession,
} from "../main-session/main-session";
import { spendingStopInTurn } from "../owner-requests/spending-stop";
import { isReadingThisLife } from "../runtimes/connector-reads";
import type { TurnCredentialGrant } from "../runtimes/session-tool-credentials";
import {
  issueChildTurnCredential,
  revokeTurnCredential,
  TURN_CREDENTIAL_PREFIX,
  verifyTurnCredential,
} from "../runtimes/session-tool-credentials";
import {
  ProviderActUnsure,
  ProviderSetupAsk,
  t3RefusalDetailOf,
} from "../runtimes/t3/t3-provider-setup";
import { T3_RUNTIMES } from "../runtimes/t3/t3-runtime";
import { claimT3Tools } from "../runtimes/t3/t3-tool-claims";
import {
  T3_CLAIM_PATH,
  T3_OWNER_PAIRING_PATH,
} from "../runtimes/t3/t3-tool-wire";
import type { AgentService } from "../store/agent-service-writes";
import { readsServerOf, registeredAgentToolServer } from "./agent-tool-mcp";

// The agent tool server (the agent service spec, 5.2): the agent service's HTTP server for its registered agents, on loopback only, at `/mcp/<agt_…>`
// (its MCP tools in `agent-tool-mcp.ts`). Each managed turn authenticates with its ephemeral revocable turn credential
// (`trn_…`, `session-tool-credentials.ts`), claimed once by the embedded T3 bridge (`t3-tool-claims.ts`). Its other path is the main session's
// (`MAIN_SESSION_PATH`, `main-session.ts`), for the connector, by the local key. It is the one MCP bridge of the
// sessions the agent service starts: their agent tool server and the connector's reads (`READS_SERVER`), on every runtime alike.

const BEARER = /^Bearer /;
const READS_IDLE_S = 60;
const MCP_IDLE_S = 130;

/** What Siri says while his `phone.siri` setting is off: nothing is asked. */
const SIRI_OFF = "Siri is off in Life's settings.";

/** The main session's admission, built once (`keyRefusal` reads the key once): loopback `Host`, no `Origin`, the local key. */
let admission: ReturnType<typeof localAdmission> | undefined;
const admissionOf = () => {
  admission ??= localAdmission();
  return admission;
};

/**
 * His words to the main session (`MAIN_SESSION_PATH`), from the connector, by the local key: a POST of `MainSessionAsk`.
 * With words, its lines as NDJSON, the last its `answer`, the request never timed out while it runs; with none, his
 * Stop, his reaction to an entry, or his presence (check the provider without a turn): `{done}` and why not.
 */
async function mainSessionFetch(
  agentService: AgentService,
  req: Request,
  server?: Pick<Bun.Server<undefined>, "timeout">
) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  const ask = MainSessionAsk.safeParse(await req.json().catch(() => null));
  if (!ask.success) {
    return text("not an ask", 400);
  }
  if (!isAskOf(ask.data)) {
    const { react, stop } = ask.data;
    let why: string | undefined;
    if (stop) {
      if (ask.data.wakeStart !== undefined) {
        await cancelMainSessionWake(
          agentService,
          ask.data.wakeStart,
          ask.data.wroteAt
        );
      } else {
        why =
          ask.data.key === undefined
            ? STOP_NEEDS_KEY
            : await stopMainSession(agentService, ask.data.key);
      }
    } else if (react) {
      why = reactToEntry(agentService, react.entry, react.with);
    } else {
      why = await keepMainSession(agentService);
    }
    return Response.json({ done: (why ?? "") === "", why });
  }
  server?.timeout(req, 0);
  const encoder = new TextEncoder();
  const left = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    cancel: () => left.abort(),
    async start(c) {
      const say = (l: MainSessionLine) => {
        try {
          c.enqueue(encoder.encode(`${JSON.stringify(l)}\n`));
        } catch {
          // The connector went: the turn runs on, and a retry under its key hears it.
        }
      };
      const { matter, siri } = ask.data;
      const inApp =
        req.headers.get(IN_APP_HEADER) === "1" && !siri
          ? { inApp: true as const }
          : {};
      say({
        // Every ask goes through Ask Life: on a matter screen, with files, or handed over by Siri (his words, his 19 Dec 2026 ruling).
        answer:
          siri && settings().phone?.siri === false
            ? { kind: "error", what: SIRI_OFF }
            : await askLife(
                agentService,
                matter
                  ? {
                      ...ask.data,
                      ...inApp,
                      screen: ask.data.screen ?? { open: matter },
                    }
                  : { ...ask.data, ...inApp },
                say,
                left.signal
              ),
        kind: "answer",
      });
      try {
        c.close();
      } catch {
        // already closed by the connector
      }
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson" },
  });
}

/** A bridge's claim, as it asks. */
const T3_CLAIM = z.object({
  door: z.string(),
  secret: z.string(),
  thread: z.string(),
});

/**
 * A T3 thread's tool bridge claiming its turn (`t3-tool-claims.ts`): `{ door, secret, thread }` by POST, with no
 * `Origin` (no page asks); the door's address and the armed turn's credential, once, else 401.
 */
async function t3ClaimFetch(agentService: AgentService, req: Request) {
  if (req.method !== "POST" || req.headers.get("origin") !== null) {
    return text("unauthorized", HTTP_UNAUTHORIZED);
  }
  const body = await bodyOf(req, (v) => T3_CLAIM.safeParse(v).data);
  const c =
    body === undefined
      ? undefined
      : await claimT3Tools(body.thread, body.door, body.secret, (turnKey) =>
          issueChildTurnCredential(agentService.db, turnKey)
        );
  log("agent-service.runtime", {
    agent: c?.agentId,
    door: body?.door.slice(0, 10),
    ok: c !== undefined,
    what: "t3.tools_claimed",
  });
  if (!c) {
    return text("unauthorized", HTTP_UNAUTHORIZED);
  }
  return Response.json({
    key: c.key,
    // The door on this server, as the bridge reached it (loopback only: no `Origin`, and the server listens on 127.0.0.1).
    url: agentToolUrlsOf(new URL(req.url).origin, c.agentId)[c.door],
  });
}

/**
 * His own T3 app's one-use pairing credential for the embedded server (`T3_OWNER_PAIRING_PATH`), by the local key
 * (`T3_OWNER_PAIRING_SCOPES`), on loopback (the server listens on 127.0.0.1 alone). Starts the server if it isn't running.
 */
async function t3OwnerPairingFetch(req: Request) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  try {
    return Response.json(await T3_RUNTIMES.ownerPairingCredential());
  } catch (error) {
    return text(
      `the embedded T3 server can't pair: ${errorOf(error).error}`,
      503
    );
  }
}

/**
 * His provider setup on the embedded T3 (`PROVIDER_SETUP_PATH`): one ask of setup's pages (`ProviderSetupAsk`), by
 * the local key, on loopback. Starts the server if it isn't running. 422 with T3's words when T3 refuses it,
 * `UNSURE_STATUS` when it may have happened.
 */
async function t3ProviderSetupFetch(req: Request) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  const ask = ProviderSetupAsk.safeParse(await req.json().catch(() => null));
  if (!ask.success) {
    return text("not a provider setup ask", 400);
  }
  try {
    return Response.json(await T3_RUNTIMES.providerSetup(ask.data));
  } catch (error) {
    return error instanceof ProviderActUnsure
      ? text(error.message, UNSURE_STATUS)
      : text(t3RefusalDetailOf(errorOf(error).error), 422);
  }
}

/** A request's JSON body parsed by the agent tool server's wire (`parse`), or none (no JSON, or not its shape). */
const bodyOf = async <T>(
  req: Request,
  parse: (v: unknown) => T | undefined
): Promise<T | undefined> => parse(await req.json().catch(() => undefined));

const HTTP_UNAUTHORIZED = 401;

/** `POST /spending/<agt_…>`: the spending stop's answer for agent `id`'s running turn, `{ usd }` billed so far. */
async function spendingFetch(
  agentService: AgentService,
  id: string,
  req: Request,
  grant: TurnCredentialGrant
) {
  const spend = await bodyOf(req, parseSpend);
  if (spend === undefined) {
    return text("not a spend", 400);
  }
  return Response.json({
    stop: await spendingStopInTurn(agentService, id, spend.usd, grant.turnId),
  });
}

/** Authenticates a bearer token for agent `id`: requires a live turn-scoped grant (`trn_…`). */
function authenticateAgentRequest(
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
 * (`{ stop }`, the line that ends the turn, null while under it: `spendingStopInTurn`). `MAIN_SESSION_PATH`, by the
 * local key (`mainSessionFetch`). 404 for any other path: none answers without a key.
 */
export function agentToolRequestHandler(agentService: AgentService) {
  const paths: Record<
    string,
    (req: Request, id: string, grant: TurnCredentialGrant) => Promise<Response>
  > = {
    mcp: (req, id, grant) => {
      const traceId =
        grant.traceId ??
        parseTraceId(req.headers.get(TRACE_HEADER)) ??
        newTraceId();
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
      const traceId =
        grant.traceId ??
        parseTraceId(req.headers.get(TRACE_HEADER)) ??
        newTraceId();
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
    if (url.pathname === MAIN_SESSION_PATH) {
      return await mainSessionFetch(agentService, req, server);
    }
    if (url.pathname === T3_CLAIM_PATH) {
      return await t3ClaimFetch(agentService, req);
    }
    if (url.pathname === T3_OWNER_PAIRING_PATH) {
      return await t3OwnerPairingFetch(req);
    }
    if (url.pathname === PROVIDER_SETUP_PATH) {
      // T3's start and a provider's update can each take most of a minute (`CALL_TIMEOUT_MS`).
      server?.timeout(req, MCP_IDLE_S);
      return await t3ProviderSetupFetch(req);
    }
    const [, path, id] = DOOR_PATH.exec(url.pathname) ?? [];
    const serve = path && paths[path];
    if (!(serve && id)) {
      return text("not found", 404);
    }
    const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
    const auth = authenticateAgentRequest(agentService, id, given);
    if (!auth.ok) {
      return text("unauthorized", 401);
    }
    // Life's T3 patch 0015: a delegated child validated by T3's McpGatewayHttp carries its root's live `trn_` token
    // plus `x-t3-child-thread`; bind its request to a child credential revoked with the root turn.
    const childThread = req.headers.get("x-t3-child-thread")?.trim();
    let effectiveGrant = auth.grant;
    if (childThread !== undefined && childThread !== "") {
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
    // A cold inbox or matter read can wait on a shared projection for tens of seconds.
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
  const close = () => server.mcp.close().catch(() => undefined);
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

/** Serves the agent tool server on loopback (`AGENT_TOOL_PORT`). */
export function startAgentToolServer(agentService: AgentService) {
  Bun.serve({
    development: false,
    fetch: agentToolRequestHandler(agentService),
    hostname: "127.0.0.1",
    maxRequestBodySize: 256 * 1024,
    port: AGENT_TOOL_PORT,
  });
}

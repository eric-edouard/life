import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  DOOR_PATH,
  parseGuardBody,
  parseSpend,
} from "../../../../claude-plugin/agent-tool-wire";
import { agentSessionReferences } from "../../agent-service-reads/agent-reads";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { clock, MIN } from "../../core/clock";
import { same } from "../../core/secret";
import {
  AGENT_TOOL_PORT,
  MAIN_SESSION_PATH,
  text,
} from "../../host/connector/connector-http";
import { localAdmission } from "../../host/connector/local-key";
import type { LifeServer } from "../../host/http/mcp-tool";
import type { MainSessionLine } from "../../wire/main-session-wire";
import { isAskOf, MainSessionAsk } from "../../wire/main-session-wire";
import {
  askMainSession,
  keepMainSession,
  reactToEntry,
  STOP_NEEDS_KEY,
  stopMainSession,
} from "../main-session/main-session";
import { tellMatter } from "../main-session/main-session-handed-work";
import { spendingStopInTurn } from "../owner-requests/spending-stop";
import { isReadingThisLife } from "../runtimes/connector-reads";
import { readSendFacts } from "../runtimes/host-sessions";
import type { SendFacts } from "../runtimes/send-guard";
import { sendRefusalOf } from "../runtimes/send-guard";
import {
  keyOf,
  writeSessionToolCredentialFile,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { readsServerOf, registeredAgentToolServer } from "./agent-tool-mcp";

// The agent tool server (the agent service spec, 5.2): the agent service's HTTP server for its registered agents, on loopback only, at `/mcp/<agt_…>`
// (its MCP tools in `agent-tool-mcp.ts`). An agent is known by its key alone, `HMAC(agentServiceKey, its id)` (`session-tool-credentials.ts`):
// derived, given to the sessions the agent service starts in the runtime's environment, and to the Life plugin, for a session of
// the agent he opens himself, in that session's session credential file (`writeSessionToolCredentialFile`). Its other path is the main session's
// (`MAIN_SESSION_PATH`, `main-session.ts`), for the connector, by the local key. It is the one MCP bridge of the
// sessions the agent service starts: their agent tool server and the connector's reads (`READS_SERVER`), on every runtime alike.

const BEARER = /^Bearer /;

const FACTS_FOR_MS = 10 * MIN;
let facts: { at: number; facts: SendFacts } | undefined;
/** The send guard's facts, read again every `FACTS_FOR_MS`: reading Mail on every guarded call would slow each one. */
function guardFacts() {
  if (!facts || clock().getTime() - facts.at > FACTS_FOR_MS) {
    facts = { at: clock().getTime(), facts: readSendFacts() };
  }
  return facts.facts;
}

/** The main session's admission, built once (`keyRefusal` reads the key once): loopback `Host`, no `Origin`, the local key. */
let admission: ReturnType<typeof localAdmission> | undefined;
const admissionOf = () => {
  admission ??= localAdmission();
  return admission;
};

/**
 * His words to the main session (`MAIN_SESSION_PATH`), from the connector, by the local key: a POST of `MainSessionAsk`.
 * With words, its lines as NDJSON, the last its `answer`, the request never timed out while it runs; with none, his
 * Stop, his reaction to an entry, or his presence (the session kept open): `{done}` and why not.
 */
async function mainSessionFetch(
  agentService: AgentService,
  req: Request,
  server?: Bun.Server<undefined>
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
      why =
        ask.data.key === undefined
          ? STOP_NEEDS_KEY
          : await stopMainSession(agentService, ask.data.key);
    } else if (react) {
      why = reactToEntry(agentService, react.entry, react.with);
    } else {
      why = await keepMainSession(agentService);
    }
    return Response.json({ done: (why ?? "") === "", why });
  }
  server?.timeout(req, 0);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(c) {
      const say = (l: MainSessionLine) => {
        try {
          c.enqueue(encoder.encode(`${JSON.stringify(l)}\n`));
        } catch {
          // The connector went: the turn runs on, and a retry under its key hears it.
        }
      };
      const { matter, words } = ask.data;
      say({
        // His words in a matter's conversation go to its worker, never to the main session's reading; with none, an ask about it.
        answer:
          matter && words
            ? await tellMatter(
                agentService,
                { ...ask.data, matter, words },
                say
              )
            : await askMainSession(agentService, ask.data, say),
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

/** A request's JSON body parsed by the agent tool server's wire (`parse`), or none (no JSON, or not its shape). */
const bodyOf = async <T>(
  req: Request,
  parse: (v: unknown) => T | undefined
): Promise<T | undefined> => parse(await req.json().catch(() => undefined));

/** `POST /spending/<agt_…>`: the spending stop's answer for agent `id`'s running turn, `{ usd }` billed so far. */
async function spendingFetch(
  agentService: AgentService,
  id: string,
  req: Request
) {
  const spend = await bodyOf(req, parseSpend);
  return spend === undefined
    ? text("not a spend", 400)
    : Response.json({
        stop: await spendingStopInTurn(agentService, id, spend.usd),
      });
}

/**
 * The agent tool server's requests, each with that agent's key as a bearer (else 401, the same for an unknown agent and a wrong key):
 * `/mcp/<agt_…>`, its tools (`agent-tool-mcp.ts`); `/reads/<agt_…>`, the connector's reads and its shared writes' tool pages
 * (`readsServerOf`: no tool that writes is registered), on his own Life and a frozen copy only (`isReadingThisLife`); `POST /guard/<agt_…>`, the send guard's answer for one tool call (`{ refusal }`, null when
 * it may run); `POST /spending/<agt_…>`, `{ usd }` its running turn was billed so far, the spending stop's answer
 * (`{ stop }`, the line that ends the turn, null while under it: `spendingStopInTurn`). `MAIN_SESSION_PATH`, by the
 * local key (`mainSessionFetch`). 404 for any other path: none answers without a key.
 */
export function agentToolRequestHandler(
  agentService: AgentService,
  readFacts = guardFacts
) {
  const paths: Record<string, (req: Request, id: string) => Promise<Response>> =
    {
      guard: async (req) => {
        const call = await bodyOf(req, parseGuardBody);
        return call === undefined
          ? text("not a call", 400)
          : Response.json({
              refusal: sendRefusalOf(call, readFacts()) ?? null,
            });
      },
      mcp: (req, id) =>
        servedOnce(
          registeredAgentToolServer(agentService, id),
          req,
          "registered-agent-tools",
          {
            agent: id,
          }
        ),
      reads: (req, id) =>
        isReadingThisLife()
          ? servedOnce(readsServerOf(agentService, id), req, `reads:${id}`, {
              readsFor: id,
            })
          : Promise.resolve(text("not found", 404)),
      spending: (req, id) => spendingFetch(agentService, id, req),
    };
  return async (req: Request, server?: Bun.Server<undefined>) => {
    const url = new URL(req.url);
    if (url.pathname === MAIN_SESSION_PATH) {
      return await mainSessionFetch(agentService, req, server);
    }
    const [, path, id] = DOOR_PATH.exec(url.pathname) ?? [];
    const serve = path && paths[path];
    if (!(serve && id)) {
      return text("not found", 404);
    }
    const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
    if (!(agentOf(agentService.db, id) && same(given, keyOf(id)))) {
      return text("unauthorized", 401);
    }
    return await serve(req, id);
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
  } catch (e) {
    await close();
    throw e;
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

/** Writes the session credential file of every session the agent service recorded (`writeSessionToolCredentialFile`): those it started before they existed too. */
export function writeSessionToolCredentials(agentService: AgentService) {
  for (const s of agentSessionReferences(agentService.db)) {
    writeSessionToolCredentialFile(s.agentId, s.ref);
  }
}

/** Serves the agent tool server on loopback (`AGENT_TOOL_PORT`), its sessions' agent tool server files written first (`writeSessionToolCredentials`). */
export function startAgentToolServer(agentService: AgentService) {
  writeSessionToolCredentials(agentService);
  Bun.serve({
    development: false,
    fetch: agentToolRequestHandler(agentService),
    hostname: "127.0.0.1",
    maxRequestBodySize: 256 * 1024,
    port: AGENT_TOOL_PORT,
  });
}

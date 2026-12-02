import { createMcpHandler } from "@modelcontextprotocol/server";
import { clock, MIN } from "../core/clock";
import { same } from "../core/secret";
import { agentOf, agentOfSession } from "../host/desk-read";
import { DOOR_PORT, MAIN_SESSION_PATH, text } from "../host/http/http";
import { keyRefusal } from "../host/http/local-key";
import {
  MainSessionAsk,
  type MainSessionLine,
} from "../records/main-session-wire";
import type { Desk } from "./desk-store";
import { doorOf, keyOf } from "./door-keys";
import { doorServer } from "./door-mcp";
import {
  askMainSession,
  keepMainSession,
  reactToEntry,
  stopMainSession,
} from "./main-session";
import { readSendFacts } from "./runtimes/host-sessions";
import { SEND_GUARD_HOOK, type SendFacts, sendRefusalOf } from "./send-guard";
import { spendingStopInTurn } from "./spending-stop";

// The door (the desk spec, 5.2): the desk's HTTP server for its registered agents, on loopback only, at `/mcp/<agt_…>`
// (its MCP tools in `door-mcp.ts`). An agent is known by its key alone, `HMAC(deskKey, its id)` (`door-keys.ts`):
// derived, never stored, given to the sessions the desk starts in the runtime's environment, and to the Life plugin for
// a session of the agent he opens himself (`/session`, below). Its other path is the main session's
// (`MAIN_SESSION_PATH`, `main-session.ts`), for the connector, by the local key.

const BEARER = /^Bearer /;
const DOOR_PATH = /^\/(mcp|guard|spending)\/(agt_[0-9a-f]+)$/;
const SESSION_PATH = /^\/session\/([\w-]{1,100})$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost"]);

const FACTS_FOR_MS = 10 * MIN;
let facts: { at: number; facts: SendFacts } | undefined;
/** The send guard's facts, read again every `FACTS_FOR_MS`: reading Mail on every guarded call would slow each one. */
function guardFacts() {
  if (!facts || clock().getTime() - facts.at > FACTS_FOR_MS) {
    facts = { at: clock().getTime(), facts: readSendFacts() };
  }
  return facts.facts;
}

/** The local key's gate, built once (`keyRefusal` reads the key once). */
let refusal: ReturnType<typeof keyRefusal> | undefined;
const refusalOf = () => {
  refusal ??= keyRefusal();
  return refusal;
};

/**
 * His words to the main session (`MAIN_SESSION_PATH`), from the connector, by the local key: a POST of `MainSessionAsk`.
 * With words, its lines as NDJSON, the last its `answer`, the request never timed out while it runs; with none, his
 * Stop, his reaction to an entry, or his presence (the session kept open): `{done}` and why not.
 */
async function mainSessionFetch(
  desk: Desk,
  req: Request,
  server?: Bun.Server<undefined>
) {
  const refused = req.method === "POST" ? await refusalOf()(req) : null;
  if (req.method !== "POST" || refused) {
    return refused ?? text("POST only", 405);
  }
  const ask = MainSessionAsk.safeParse(await req.json().catch(() => null));
  if (!ask.success) {
    return text("not an ask", 400);
  }
  if (!ask.data.words) {
    const { react, stop } = ask.data;
    let why: string | undefined;
    if (stop) {
      why = await stopMainSession(desk, ask.data.key);
    } else if (react) {
      why = reactToEntry(desk, react.entry, react.with);
    } else {
      why = await keepMainSession(desk);
    }
    return Response.json({ done: !why, why });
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
      say({
        answer: await askMainSession(desk, ask.data, say),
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

/** `POST /spending/<agt_…>`: the spending stop's answer for agent `id`'s running turn, `{ usd }` billed so far. */
async function spendingFetch(desk: Desk, id: string, req: Request) {
  const { usd } = (await req.json()) as { usd?: unknown };
  return typeof usd === "number" && usd >= 0
    ? Response.json({ stop: await spendingStopInTurn(desk, id, usd) })
    : text("not a spend", 400);
}

/**
 * The door's requests, each with that agent's key as a bearer (else 401, the same for an unknown agent and a wrong key):
 * `/mcp/<agt_…>`, its tools (`door-mcp.ts`); `POST /guard/<agt_…>`, the send guard's answer for one tool call (`{ refusal }`, null when
 * it may run); `POST /spending/<agt_…>`, `{ usd }` its running turn was billed so far, the spending stop's answer
 * (`{ stop }`, the line that ends the turn, null while under it: `spendingStopInTurn`). And one without a key, for the Life plugin: `/session/<ref>`, the door of the agent whose session that
 * is (`{ agent, key, url, matcher }`, the guard's tool matcher), else 404; by a loopback `Host` only, so no web page
 * reaches it. `MAIN_SESSION_PATH`, by the local key (`mainSessionFetch`). 404 for any other path.
 */
export function doorFetch(desk: Desk, readFacts = guardFacts) {
  return async (req: Request, server?: Bun.Server<undefined>) => {
    const url = new URL(req.url);
    if (url.pathname === MAIN_SESSION_PATH) {
      return await mainSessionFetch(desk, req, server);
    }
    const ref = SESSION_PATH.exec(url.pathname)?.[1];
    if (ref) {
      const agent = LOOPBACK.has(url.hostname) && agentOfSession(desk.db, ref);
      return agent
        ? Response.json({
            agent,
            ...doorOf(agent),
            matcher: SEND_GUARD_HOOK.matcher,
          })
        : text("not found", 404);
    }
    const [, path, id] = DOOR_PATH.exec(url.pathname) ?? [];
    if (!id) {
      return text("not found", 404);
    }
    const given = req.headers.get("authorization")?.replace(BEARER, "") ?? "";
    if (!(agentOf(desk.db, id) && same(given, keyOf(id)))) {
      return text("unauthorized", 401);
    }
    if (path === "spending") {
      return await spendingFetch(desk, id, req);
    }
    if (path === "guard") {
      return Response.json({
        refusal: sendRefusalOf(await req.json(), readFacts()) ?? null,
      });
    }
    return createMcpHandler(() => doorServer(desk, id), {}).fetch(req, {
      authInfo: {
        clientId: "door",
        extra: { agent: id },
        scopes: [],
        token: "",
      },
    });
  };
}

/** Serves the door on loopback (`DOOR_PORT`). */
export function openDoor(desk: Desk) {
  Bun.serve({
    development: false,
    fetch: doorFetch(desk),
    hostname: "127.0.0.1",
    maxRequestBodySize: 256 * 1024,
    port: DOOR_PORT,
  });
}

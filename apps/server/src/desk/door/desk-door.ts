import { createMcpHandler } from "@modelcontextprotocol/server";
import { clock, MIN } from "../../core/clock";
import { same } from "../../core/secret";
import { agentOf } from "../../desk-store/desk-read";
import { DOOR_PORT, MAIN_SESSION_PATH, text } from "../../host/http/http";
import { keyRefusal } from "../../host/http/local-key";
import { buildServer } from "../../host/http/mcp";
import {
  isAskOf,
  MainSessionAsk,
  type MainSessionLine,
} from "../../records/main-session-wire";
import { spendingStopInTurn } from "../decisions/spending-stop";
import {
  askMainSession,
  keepMainSession,
  reactToEntry,
  stopMainSession,
} from "../main-session/main-session";
import { tellMatter } from "../main-session/main-session-handed-work";
import {
  followOutsideAnswer,
  receiveOutsideAnswer,
  receiveOutsideStep,
} from "../main-session/main-session-outside";
import { isReadingThisLife } from "../runtimes/connector-reads";
import { keyOf, writeDoorFile } from "../runtimes/door-keys";
import { readSendFacts } from "../runtimes/host-sessions";
import { type SendFacts, sendRefusalOf } from "../runtimes/send-guard";
import type { Desk } from "../store/desk-writes";
import { doorServer } from "./door-mcp";

// The door (the desk spec, 5.2): the desk's HTTP server for its registered agents, on loopback only, at `/mcp/<agt_…>`
// (its MCP tools in `door-mcp.ts`). An agent is known by its key alone, `HMAC(deskKey, its id)` (`door-keys.ts`):
// derived, given to the sessions the desk starts in the runtime's environment, and to the Life plugin, for a session of
// the agent he opens himself, in that session's door file (`writeDoorFile`). Its other path is the main session's
// (`MAIN_SESSION_PATH`, `main-session.ts`), for the connector, by the local key. It is the one MCP bridge of the
// sessions the desk starts: their door and the connector's reads (`READS_SERVER`), on every runtime alike.

const BEARER = /^Bearer /;
const DOOR_PATH = /^\/(mcp|reads|guard|spending)\/(agt_[0-9a-f]+)$/;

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
 * Stop, his reaction to an entry, the outside answerer's word on an ask (`answer_ask`), or his presence (the session
 * kept open): `{done}` and why not.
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
  if (!isAskOf(ask.data)) {
    const { answer, react, stop } = ask.data;
    let why: string | undefined;
    if (answer?.step) {
      why = receiveOutsideStep(desk, answer.entry, answer.step);
    } else if (answer?.follows && answer.text) {
      why = await followOutsideAnswer(desk, answer.entry, answer.text);
    } else if (answer) {
      why = receiveOutsideAnswer(
        desk,
        answer.entry,
        answer.text,
        answer.partial
      );
    } else if (stop) {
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
      const { matter, words } = ask.data;
      say({
        // His words in a matter's conversation go to its worker, never to the main session's reading; with none, an ask about it.
        answer:
          matter && words
            ? await tellMatter(desk, { ...ask.data, matter, words }, say)
            : await askMainSession(desk, ask.data, say),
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
 * `/mcp/<agt_…>`, its tools (`door-mcp.ts`); `/reads/<agt_…>`, the connector's reads (`buildServer("reads")`: no tool that
 * writes is registered), on his own Life and a frozen copy only (`isReadingThisLife`); `POST /guard/<agt_…>`, the send guard's answer for one tool call (`{ refusal }`, null when
 * it may run); `POST /spending/<agt_…>`, `{ usd }` its running turn was billed so far, the spending stop's answer
 * (`{ stop }`, the line that ends the turn, null while under it: `spendingStopInTurn`). `MAIN_SESSION_PATH`, by the
 * local key (`mainSessionFetch`). 404 for any other path: none answers without a key.
 */
export function doorFetch(desk: Desk, readFacts = guardFacts) {
  return async (req: Request, server?: Bun.Server<undefined>) => {
    const url = new URL(req.url);
    if (url.pathname === MAIN_SESSION_PATH) {
      return await mainSessionFetch(desk, req, server);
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
    if (path === "reads") {
      return isReadingThisLife()
        ? await createMcpHandler(() => buildServer("reads").mcp, {}).fetch(
            req,
            {
              authInfo: {
                clientId: `reads:${id}`,
                extra: { readsFor: id },
                scopes: [],
                token: "",
              },
            }
          )
        : text("not found", 404);
    }
    if (path === "guard") {
      return Response.json({
        refusal: sendRefusalOf(await req.json(), readFacts()) ?? null,
      });
    }
    return createMcpHandler(() => doorServer(desk, id).mcp, {}).fetch(req, {
      authInfo: {
        clientId: "door",
        extra: { agent: id },
        scopes: [],
        token: "",
      },
    });
  };
}

/** Writes the door file of every session the desk recorded (`writeDoorFile`): those it started before they existed too. */
export function writeDoorFiles(desk: Desk) {
  for (const s of desk.db
    .query<{ agent_id: string; ref: string }, []>(
      "select agent_id, ref from session union select id, session from agent where session is not null"
    )
    .all()) {
    writeDoorFile(s.agent_id, s.ref);
  }
}

/** Serves the door on loopback (`DOOR_PORT`), its sessions' door files written first (`writeDoorFiles`). */
export function openDoor(desk: Desk) {
  writeDoorFiles(desk);
  Bun.serve({
    development: false,
    fetch: doorFetch(desk),
    hostname: "127.0.0.1",
    maxRequestBodySize: 256 * 1024,
    port: DOOR_PORT,
  });
}

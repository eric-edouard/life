import { createInterface } from "node:readline";

import { T3_TOOL_ENV } from "./t3-tool-wire";

// A T3 thread's tool bridge (`t3-tool-claims.ts` says why): a stdio MCP server T3 starts each time it loads a thread,
// one per door (the agent tool server's tools, the connector's reads). At its start it claims its turn's
// credential once from the agent tool server, by the bridge secret T3 gave it and the thread T3 named
// (`T3CODE_THREAD_ID`), then relays each JSON-RPC message, a line on stdin, to that door over loopback under that
// credential, and each answer back as a line on stdout. It never claims again: a bridge that outlives its turn keeps
// the old, revoked credential, and every call it relays is refused. A failed claim refuses every request (fails
// closed). Kept apart from Life's command line, bundled for Life.app (`scripts/packaging/helper.ts`); imports only its
// wire. Privacy: talks only to Life's agent tool server on 127.0.0.1.

const env = process.env;
const claimUrl = env[T3_TOOL_ENV.claimUrl] ?? "";
const door = env[T3_TOOL_ENV.door] ?? "";
const secret = env[T3_TOOL_ENV.secret] ?? "";
const thread = env[T3_TOOL_ENV.thread] ?? "";

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Claimed {
  key: string;
  url: string;
}

/** The one claim of this bridge: its door and credential, or why none. */
let claim: Promise<Claimed | string> | undefined;
const claimed = () => {
  claim ??= (async () => {
    if (!(claimUrl && door && secret && thread)) {
      return "this bridge was started without its thread or claim";
    }
    try {
      const r = await fetch(claimUrl, {
        body: JSON.stringify({ door, secret, thread }),
        headers: { "content-type": "application/json" },
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) {
        return `Life gave this thread no turn to act in (${r.status})`;
      }
      const v: unknown = await r.json();
      return typeof v === "object" &&
        v !== null &&
        "key" in v &&
        "url" in v &&
        typeof v.key === "string" &&
        typeof v.url === "string"
        ? { key: v.key, url: v.url }
        : "Life's claim answer was not one";
    } catch (e) {
      return `Life's agent tool server did not answer: ${messageOf(e)}`;
    }
  })();
  return claim;
};

// The MCP session the server named at the handshake: one per bridge, the same id on every later answer.
const mcp: { session?: string } = {};
/** Keeps the first session id the server names (its handshake's); later answers repeat it. */
const rememberSession = (id: string | null) => {
  if (id !== null) {
    mcp.session ??= id;
  }
};
const write = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
const refuse = (id: unknown, why: string) =>
  write({
    error: { code: -32_001, message: `Not done: ${why}.` },
    id,
    jsonrpc: "2.0",
  });

/** The JSON-RPC messages of one answer: a JSON body, or an event stream's `data:` lines. */
const messagesOf = (type: string, body: string): unknown[] => {
  if (type.includes("text/event-stream")) {
    return body
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .flatMap((l) => {
        try {
          const v: unknown = JSON.parse(l.slice(5).trim());
          return [v];
        } catch {
          return [];
        }
      });
  }
  if (body.trim() === "") {
    return [];
  }
  const v: unknown = JSON.parse(body);
  return Array.isArray(v) ? v.map((x: unknown) => x) : [v];
};

async function relay(line: string) {
  let m: { id?: unknown; method?: unknown };
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  const isRequest = m.id !== undefined && typeof m.method === "string";
  const c = await claimed();
  if (typeof c === "string") {
    if (isRequest) {
      refuse(m.id, c);
    }
    return;
  }
  try {
    const r = await fetch(c.url, {
      body: line,
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${c.key}`,
        "content-type": "application/json",
        ...(mcp.session === undefined ? {} : { "mcp-session-id": mcp.session }),
      },
      method: "POST",
      redirect: "error",
    });
    rememberSession(r.headers.get("mcp-session-id"));
    if (r.status === 401) {
      if (isRequest) {
        refuse(m.id, "this turn's authority has ended");
      }
      return;
    }
    const body = await r.text();
    if (!r.ok && isRequest) {
      refuse(m.id, `Life's tools answered ${r.status}`);
      return;
    }
    for (const out of messagesOf(r.headers.get("content-type") ?? "", body)) {
      write(out);
    }
  } catch (e) {
    if (isRequest) {
      refuse(m.id, `Life's tools did not answer: ${messageOf(e)}`);
    }
  }
}

// Claimed at start, while the load that started it is the armed one.
void claimed();
createInterface({ input: process.stdin }).on("line", (line) => {
  void relay(line);
});

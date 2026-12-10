// The question cases' record/replay proxy (docs/operations.md, "Measuring"): Claude Code's model requests
// (`ANTHROPIC_BASE_URL`) and the copy's reads of the voice server (`voice.url`) go to one each, and it answers each request
// from its recordings by the request's fingerprint, so a case asked again over the same frozen copy costs nothing and
// reads nothing live. `replay` answers only from the recordings (a miss is refused and its
// request kept beside them, to see what changed); `record` asks the provider on a miss and keeps the reply; `fresh`
// asks the provider every time and keeps the newest reply. Only replies are kept, never requests but a miss's. Each
// proxy answers only under its own random path (`url`), so no other process on the Mac reads its recordings or its
// upstream through it.

import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { digest } from "@life/server/src/core/hash";
import { readLines } from "../../apps/server/src/core/file-lines";
import { RULES_HEADING } from "../../apps/server/src/core/life-names";

export type ReplayMode = "fresh" | "record" | "replay";

/** One kept reply: the request's fingerprint, the upstream's status, content type and body as it came. */
interface Recording {
  body: string;
  fp: string;
  status: number;
  type: string;
}

const ANTHROPIC = "https://api.anthropic.com";
/** What Claude Code adds of its own to a message's text (the date, its folder, its reminders), outside Life's part. */
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>\s*/g;
/** A file Claude Code saved a long tool answer to: its path names the case's agent folder and a fresh id. */
const SAVED_FILE = /\/\S*?\/\.claude\/projects\/[^\s"]*/g;
/**
 * The instructions of Life's servers (those its `mcp__<server>__…` tools name) as Claude Code puts them in its text: a
 * `## <server>` block of its "MCP Server Instructions", in its system text or a reminder. Life's instructions hold no
 * blank line, so a block ends at the first one.
 */
const instructionsOf = (servers: string[], texts: string[]) => {
  if (servers.length === 0) {
    return [];
  }
  const block = new RegExp(
    `^## (${servers.map((n) => n.replace(/\W/g, "\\$&")).join("|")})\n[\\s\\S]*?(?=\\n\\n|<\\/system-reminder>|$(?![\\s\\S]))`,
    "gm"
  );
  return texts.flatMap((t) => [...t.matchAll(block)].map((m) => m[0]));
};
/** The server a tool `mcp__<server>__<tool>` belongs to. */
const MCP_SERVER = /^mcp__(.+?)__/;
/** Every string in `v`, at any depth. */
const stringsIn = (v: unknown): string[] => {
  if (typeof v === "string") {
    return [v];
  }
  return v && typeof v === "object" ? Object.values(v).flatMap(stringsIn) : [];
};
/** A block's tool call, when it is a tool's answer: answers to calls made at once come back in the order they ended. */
const answeredOf = (b: unknown) =>
  (b as { tool_use_id?: string } | null)?.tool_use_id ?? "";

/** Drops what is Claude Code's own and changes from run to run: its reminders and cache marks. */
const lifePartOf = (v: unknown): unknown => {
  if (typeof v === "string") {
    return v.replace(REMINDER, "").replace(SAVED_FILE, "<saved file>");
  }
  if (Array.isArray(v)) {
    return v
      .map(lifePartOf)
      .sort((a, b) => answeredOf(a).localeCompare(answeredOf(b)))
      .filter(
        (b) =>
          !(
            b &&
            typeof b === "object" &&
            (b as { type?: string; text?: string }).type === "text" &&
            (b as { text: string }).text.trim() === ""
          )
      );
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => k !== "cache_control")
        .map(([k, x]) => [k, lifePartOf(x)])
    );
  }
  return v;
};

/**
 * A request's fingerprint: its method, path and body. A model request's body counts everything that shapes the answer
 * (model, messages, Life's tools `mcp__…` and its servers' instructions, an ask's rules (`RULES_HEADING`, the system prompt's
 * last part), thinking, effort, streaming, limits), without what Claude Code adds of its own
 * and changes from run to run: its system prompt, metadata, built-in tools, reminders, its environment message
 * (`role: "system"`, which names the agent's folder), the paths of long answers it saved, and the order answers to calls
 * made at once came back in. So a Claude Code update alone asks nothing again.
 */
export function fingerprintOf(method: string, path: string, body: string) {
  const r = (body.startsWith("{") ? JSON.parse(body) : null) as {
    messages?: { role?: string }[];
    system?: unknown;
    tools?: { name?: string }[];
  } | null;
  const asked = r?.messages
    ? lifePartOf({
        ...r,
        messages: r.messages.filter((m) => m.role !== "system"),
        metadata: undefined,
        system: undefined,
        tools: (r.tools ?? []).filter((t) => t.name?.startsWith("mcp__")),
      })
    : body;
  const instructions = instructionsOf(
    [
      ...new Set(
        (r?.tools ?? []).flatMap(
          (t) => MCP_SERVER.exec(t.name ?? "")?.[1] ?? []
        )
      ),
    ],
    stringsIn([r?.system, r?.messages])
  );
  const rules = stringsIn(r?.system).flatMap((t) =>
    t.includes(RULES_HEADING) ? [t.slice(t.indexOf(RULES_HEADING))] : []
  );
  // Only when there are any: a request without them keeps the fingerprint it had.
  return digest(
    "sha256",
    JSON.stringify({
      asked,
      ...(instructions.length > 0 ? { instructions } : {}),
      ...(rules.length > 0 ? { rules } : {}),
      method,
      path,
    }),
    64
  );
}

/** A stream's event lines. */
const EVENT = /^event: \S+$/gm;
/**
 * A reply worth keeping: a success, and a stream only once complete (its last event `message_stop`). Never a failure
 * (a 401, a rate limit, a 5xx) nor a stream cut or failed midway (overloaded mid-answer), which a retry must ask again.
 */
const isKept = (status: number, type: string, body: string) =>
  status >= 200 &&
  status < 300 &&
  (!type.startsWith("text/event-stream") ||
    body.match(EVENT)?.at(-1) === "event: message_stop");

/**
 * Starts the proxy before `upstream` (the model provider by default) over the recordings at `file` (JSONL, appended),
 * at `url`, which holds its secret path. `misses` lists each fingerprint replay refused.
 */
export function replayProxy(
  file: string,
  mode: ReplayMode,
  upstream = ANTHROPIC
) {
  const kept = new Map<string, Recording>();
  for (const line of readLines(file, 0)) {
    const r = JSON.parse(line) as Recording;
    kept.set(r.fp, r);
  }
  mkdirSync(dirname(file), { recursive: true });
  const misses: string[] = [];
  const asked = { provider: 0, replayed: 0 };
  const secret = `/${randomBytes(16).toString("hex")}`;
  const server = Bun.serve({
    async fetch(req) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(`${secret}/`)) {
        return new Response("not this proxy's caller", { status: 403 });
      }
      const path = `${url.pathname.slice(secret.length)}${url.search}`;
      const body = await req.text();
      const fp = fingerprintOf(req.method, path, body);
      const hit = mode === "fresh" ? undefined : kept.get(fp);
      if (hit) {
        asked.replayed += 1;
        return new Response(hit.body, {
          headers: { "content-type": hit.type },
          status: hit.status,
        });
      }
      if (mode === "replay") {
        misses.push(fp);
        const seen = join(dirname(file), "misses");
        mkdirSync(seen, { recursive: true });
        writeFileSync(
          join(seen, `${fp}.txt`),
          `${req.method} ${path}\n${body}`
        );
        // A 400, which Claude Code never retries: a miss stays a miss.
        return Response.json(
          {
            error: {
              message: `no recording for ${fp}`,
              type: "invalid_request_error",
            },
            type: "error",
          },
          { status: 400 }
        );
      }
      const headers = new Headers(req.headers);
      headers.delete("host");
      headers.delete("content-length");
      headers.set("accept-encoding", "identity");
      asked.provider += 1;
      const res = await fetch(`${upstream}${path}`, {
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
        headers,
        method: req.method,
      });
      const text = await res.text();
      const type = res.headers.get("content-type") ?? "text/plain";
      if (isKept(res.status, type, text)) {
        const r: Recording = { body: text, fp, status: res.status, type };
        kept.set(fp, r);
        appendFileSync(file, `${JSON.stringify(r)}\n`);
      }
      return new Response(text, {
        headers: { "content-type": type },
        status: res.status,
      });
    },
    hostname: "127.0.0.1",
    // A model's answer can take minutes before its first byte; 255 s is Bun's longest wait.
    idleTimeout: 255,
    port: 0,
  });
  return {
    asked,
    misses,
    stop: () => server.stop(true),
    url: `http://127.0.0.1:${server.port}${secret}`,
  };
}

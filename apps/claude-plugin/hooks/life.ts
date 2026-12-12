import type { EngineInterface, Register } from "claude-code";
import type { Fetch, SessionToolCredentials } from "../agent-tool-wire";
import {
  callRegisteredAgentTool,
  FILE_TOOLS,
  sessionCredentialsDirOf,
} from "../agent-tool-wire";
import {
  guardRefusalOf,
  isGuarded,
  isHisTurn,
  lookUpSession,
  registeredAgentTools,
} from "./session-tools";
import { fileAgentSessions } from "./sidebar";

// The Life plugin: in a registered agent's session that the agent service did not start (he opened it in the Claude app), found
// by its session credential file (`lookUpSession`), it gives the session its agent tool server (the agent tool server's own tools, relayed), adds the agent's packet to each turn he typed, and runs
// the agent service's send guard before every tool call, refusing them all but the file tools when the guard fails. And it runs
// with no permission asks, as the agent service runs it (its no-ask mode): his Claude app imports a session in bypass as accept
// edits, so the plugin turns each `ask` into `allow` (`tool.check`), only while the agent service names the session an agent's;
// a deny and an organization's ceiling stand, and the guard still answers every call (his words of 26 Nov 2026: "it
// should be fully transparent regarding the permissions mode"). In any other session every hook passes the event on
// untouched. It never starts a turn, sets a wait or decides: the agent service does. At each start of a session he runs (not
// one the agent service runs), it files the agents' sessions in his Claude app's sidebar (`sidebar.ts`), in the background.

/**
 * A session's answer: its agent's agent tool server; none (no agent's); or `down` (an agent's whose session credential file can't be read now: the
 * guard's matcher it last gave), read again after `RETRY_MS`.
 */
type Seen = SessionToolCredentials | null | { down: string };

/** How long a failed lookup stands before the session credential file is read again. */
const RETRY_MS: number = 30_000;
const DOWN =
  "Life can't read this registered agent's session credentials: Life's send guard refuses every shell and MCP call until it can.";

/** Each session's answer, by session id; a failed one only for `RETRY_MS`. */
const seen = new Map<string, { at: number; seen: Promise<Seen> }>();
/** Whether this process ever held an agent's session: only then does a failed hook refuse a call. */
let isAgentProcess = false;
/** The agent tools registered for each session, by the name the model calls (`mcp__<plugin>__<tool>`). */
const registered = new Map<string, Map<string, string>>();

/** The most sessions one process keeps answers and tools for: past it, the oldest go (a lookup is only read again). */
const MAX_SESSIONS: number = 200;
/** `map` with its oldest entries dropped past `MAX_SESSIONS` (a Map keeps insertion order). */
function keepRecent<V>(map: Map<string, V>) {
  for (const key of map.keys()) {
    if (map.size <= MAX_SESSIONS) {
      return;
    }
    map.delete(key);
  }
}

const isDown = (s: Seen): s is { down: string } => s !== null && "down" in s;
const hasCredentials = (s: Seen): s is SessionToolCredentials =>
  s !== null && "key" in s;

/** Whether the agent service started this run: its agent id environment variable is set (`session-runtime.ts`, `claude-query-options.ts`). */
const isAgentServiceRunOf = async ($: EngineInterface): Promise<boolean> =>
  (await $.env.get("LIFE_DESK_AGENT")) !== undefined;

const fetchOf =
  ($: EngineInterface): Fetch =>
  (url, init) =>
    $.http.fetch(url, init);

/**
 * Reads once whose session `id` is (its session credential file), and remembers an agent's, so a later run of it whose file can't be
 * read fails closed; a run the agent service started (its guard's environment set) is left to the agent service's own agent tool server and guard.
 */
async function lookUp($: EngineInterface, id: string): Promise<Seen> {
  const known = `agent-session:${id}`;
  const isAgentServiceRun = await isAgentServiceRunOf($);
  const agentToolConnection = await lookUpSession(
    (path) => $.fs.read(path),
    sessionCredentialsDirOf((await $.env.get("HOME")) ?? ""),
    id
  ).catch(() => null);
  if (agentToolConnection) {
    await $.store.set(known, agentToolConnection.matcher);
  }
  if (agentToolConnection || isAgentServiceRun) {
    return isAgentServiceRun ? null : agentToolConnection;
  }
  const matcher = await $.store.get(known);
  return typeof matcher === "string" ? { down: matcher } : null;
}

async function seenOf($: EngineInterface) {
  const id = await $.session.id();
  const kept = seen.get(id);
  if (!kept || (isDown(await kept.seen) && Date.now() - kept.at > RETRY_MS)) {
    seen.delete(id);
    seen.set(id, { at: Date.now(), seen: lookUp($, id) });
    keepRecent(seen);
  }
  const s = await (seen.get(id)?.seen ?? null);
  isAgentProcess ||= hasCredentials(s) || isDown(s);
  if (hasCredentials(s) && !registered.has(id)) {
    // Life down: its tools are registered at a later hook, and meanwhile the guard refuses what it guards.
    const tools = await registerAgentTools($, s).catch(() => undefined);
    if (tools) {
      registered.set(id, tools);
      keepRecent(registered);
    }
  }
  return { id, s };
}

/** Registers the registered agent tools as the agent tool server lists them, each answered at `tool.call` by the agent tool server itself. */
async function registerAgentTools(
  $: EngineInterface,
  agentToolConnection: SessionToolCredentials
) {
  const listed = await registeredAgentTools(fetchOf($), agentToolConnection);
  await Promise.all(
    listed.map((t) =>
      $.tool.register({
        description: t.description ?? t.name,
        inputSchema: t.inputSchema,
        isDeferred: false,
        name: t.name,
      })
    )
  );
  const tools = new Map(
    listed.map((t) => [`mcp__${$.plugin.name}__${t.name}`, t.name])
  );
  return tools;
}

/** A call's arguments, as the guard reads `tool_input`: the event less its envelope. */
function inputOf(e: object) {
  const {
    agentId: _a,
    requestMeta: _r,
    tool: _t,
    tool_use_id: _u,
    ...input
  } = e as Record<string, unknown>;
  return input;
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    const r = await next(e);
    await seenOf($);
    // Never awaited and never failing: a sidebar problem must not hold or break a session's start.
    isAgentServiceRunOf($)
      .then((startedByService) =>
        startedByService
          ? undefined
          : fileAgentSessions((s, t, a) => $.mcp.call(s, t, a))
      )
      .catch(() => undefined);
    return r;
  });

  on("prompt.submit", async ($, e, next) => {
    if (e.command || !isHisTurn(e.origin.kind)) {
      return next(e);
    }
    const { s } = await seenOf($);
    if (!hasCredentials(s)) {
      return next(e);
    }
    // The agent service's own words: with several assignments open, the list of them in place of a packet.
    const packet = await callRegisteredAgentTool(
      fetchOf($),
      s,
      "read_agent_turn_context",
      {}
    );
    return next({ ...e, context: [...(e.context ?? []), packet.text] });
    // A context hook: on any failure his prompt goes on without the packet.
  }).catch((_$, e, next) => next(e));

  on("tool.check", async ($, e, next) => {
    const verdict = (await next(e)) as { decision: string };
    if (verdict.decision !== "ask" || e.ceiling) {
      return verdict;
    }
    const { s } = await seenOf($);
    return hasCredentials(s)
      ? {
          decision: "allow",
          reason: "Life: an agent's session runs with no asks",
        }
      : verdict;
    // A failed lookup leaves the verdict beneath: it asks.
  }).catch((_$, e, next) => next(e));

  on("tool.call", async ($, e, next) => {
    const tool = String(e.tool);
    const { id, s } = await seenOf($);
    if (isDown(s)) {
      // A file tool is never refused by the guard: denying it while Life is down would hold him back for nothing.
      return isGuarded(s.down, tool) && !FILE_TOOLS.has(tool)
        ? { deny: DOWN }
        : next(e);
    }
    if (!hasCredentials(s)) {
      return next(e);
    }
    // Its own registered agent tools are answered by the agent tool server, whose rules hold; every other guarded call asks the guard.
    const own = registered.get(id)?.get(tool);
    if (own) {
      const r = await callRegisteredAgentTool(fetchOf($), s, own, inputOf(e));
      return r.isError ? { deny: r.text } : { result: r.text };
    }
    // A file tool's call is never refused by the guard (`FILE_TOOLS`): asking it would hold him back while Life is down.
    if (!isGuarded(s.matcher, tool) || FILE_TOOLS.has(tool)) {
      return next(e);
    }
    const why = await guardRefusalOf(fetchOf($), s, tool, inputOf(e));
    return why ? { deny: why } : next(e);
  }).catch((_$, e, next) => {
    if (next.called || !isAgentProcess) {
      return next(e);
    }
    return { deny: "Life's send guard failed, so this call is refused." };
  });
};

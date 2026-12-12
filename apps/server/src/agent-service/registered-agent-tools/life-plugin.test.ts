import { expect, test as it } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Fetch } from "../../../../claude-plugin/agent-tool-wire";
import {
  callRegisteredAgentTool,
  AGENTS_SECTION as PLUGIN_AGENTS_SECTION,
  SESSION_CREDENTIALS_SUBDIR,
  sessionCredentialsDirOf,
} from "../../../../claude-plugin/agent-tool-wire";
import { register as registerPlugin } from "../../../../claude-plugin/hooks/life";
import {
  guardRefusalOf,
  isGuarded,
  isHisTurn,
  lookUpSession,
  registeredAgentTools,
} from "../../../../claude-plugin/hooks/session-tools";
import type { McpCall } from "../../../../claude-plugin/hooks/sidebar";
import { fileAgentSessions } from "../../../../claude-plugin/hooks/sidebar";
import { clock, HOUR, iso } from "../../core/clock";
import { AGENT_TOOL_PORT } from "../../host/connector/connector-http";
import { openAssignment, register } from "../assignments/assignment-writes";
import {
  SESSION_TOOL_CREDENTIALS_DIR,
  writeSessionToolCredentialFile,
} from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { seeding } from "../test-support/test-agent-service";
import {
  agentToolRequestHandler,
  writeSessionToolCredentials,
} from "./agent-tool-server";

// The Life plugin (session-tools.ts, and life.ts through a fake engine) against the agent service's own agent tool server (`agentToolRequestHandler`): a session he opened himself finds its agent's agent tool server, its
// calls act outside an agent service turn, and the send guard answers. Made-up agents, briefs and sessions.

const WIRE_AGENTS_SECTION_EXPORT =
  /export const AGENTS_SECTION = "(?<section>.*)"/u;

const dir = mkdtempSync(join(tmpdir(), "life-plugin-"));
const agentService: AgentService = {
  db: openAgentServiceStore(join(dir, "desk.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};
// His addresses and the repos agents post to, made up: the test never reads this Mac's Mail.
const handle = agentToolRequestHandler(agentService, () => ({
  ownAddresses: ["owner@example.test"],
  postRepos: [],
}));
/** The plugin's fetch, served by the agent tool server in this process. */
const fetch: Fetch = async (url, init) => {
  const r = await handle(new Request(url, init));
  return { status: r.status, text: await r.text() };
};

/** A made-up agent whose session `ref` the agent service started, no agent service turn running. */
function agentWithSession(ref: string) {
  const id = register(agentService, {
    brief: "Test brief: a made-up bakery's order",
    folder: dir,
    runtime: "fake",
  });
  seeding(agentService.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'fake', ?, ?, ?)",
    [id, ref, `fake://${ref}`, clock().toISOString()]
  );
  seeding(agentService.db).run("update agent set session = ? where id = ?", [
    ref,
    id,
  ]);
  writeSessionToolCredentialFile(id, ref, sessionCredentialsDir);
  return id;
}

/** His home here: the agent tool server files the plugin reads are under it, as Life.app keeps them under his. */
const home = mkdtempSync(join(tmpdir(), "life-plugin-home-"));
const sessionCredentialsDir = sessionCredentialsDirOf(home);
const readText = (path: string) => Bun.file(path).text();
/** The plugin's lookup of session `ref`, from the agent tool server files. */
const lookUp = (ref: string) =>
  lookUpSession(readText, sessionCredentialsDir, ref);

it("a session is an agent's only by its session credential file: no route answers without a key", async () => {
  const id = agentWithSession("sess-bakery-1");
  expect(await lookUp("sess-unknown")).toBeNull();
  expect(await lookUp("../sess-bakery-1")).toBeNull();
  const agentToolConnection = await lookUp("sess-bakery-1");
  expect(agentToolConnection?.agent).toBe(id);
  expect(agentToolConnection?.url).toBe(
    `http://127.0.0.1:${AGENT_TOOL_PORT}/mcp/${id}`
  );
  const keyless = await handle(
    new Request("http://127.0.0.1/session/sess-bakery-1")
  );
  expect(keyless.status).toBe(404);
});

it("the agent service writes a session credential file, private, for every session it recorded, an old one too", () => {
  const id = agentWithSession("sess-bakery-old");
  seeding(agentService.db).run(
    "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'fake', 'sess-bakery-older', 'fake://x', ?)",
    [id, clock().toISOString()]
  );
  writeSessionToolCredentials(agentService);
  const file = join(SESSION_TOOL_CREDENTIALS_DIR, "sess-bakery-older.json");
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ agent: id });
  expect((statSync(file).mode % 0o1000).toString(8)).toBe("600");
});
it("his turn outside an agent service turn reads the packet and acts on the agent's one open assignment", async () => {
  agentWithSession("sess-bakery-2");
  const agentToolConnection = await lookUp("sess-bakery-2");
  if (!agentToolConnection) {
    throw new Error("no agent tool server");
  }
  expect(
    (await registeredAgentTools(fetch, agentToolConnection)).map((t) => t.name)
  ).toContain("submit_request_for_owner");
  const packet = await callRegisteredAgentTool(
    fetch,
    agentToolConnection,
    "read_agent_turn_context",
    {}
  );
  expect(packet.isError).toBe(false);
  expect(packet.text).toContain("The agent service is not running your turn");
  expect(packet.text).toContain("Test brief: a made-up bakery's order");
  const notes = await callRegisteredAgentTool(
    fetch,
    agentToolConnection,
    "replace_matter_work_notes",
    {
      text: "Test notes: he asked for a blue cake.",
    }
  );
  expect(notes.isError).toBe(false);
  const early = await callRegisteredAgentTool(
    fetch,
    agentToolConnection,
    "set_assignment_wake_conditions",
    {
      events: [],
      reason: "Test: the baker's answer",
      until: iso(clock().getTime() + HOUR),
    }
  );
  // No plan card (his yes of 25 Nov 2026): his turn may wait with no card.
  expect(early.isError).toBe(false);
});

it("with several assignments open, his turn names one: none named lists them", async () => {
  const id = agentWithSession("sess-bakery-3");
  const second = openAssignment(agentService, id, {
    matter: "obs_test_cake",
    openedBy: "owner",
  });
  const agentToolConnection = await lookUp("sess-bakery-3");
  if (!agentToolConnection) {
    throw new Error("no agent tool server");
  }
  const listed = await callRegisteredAgentTool(
    fetch,
    agentToolConnection,
    "replace_matter_work_notes",
    { text: "x" }
  );
  expect(listed.isError).toBe(true);
  expect(listed.text).toContain(second);
  const named = await callRegisteredAgentTool(
    fetch,
    agentToolConnection,
    "replace_matter_work_notes",
    {
      assignment: second,
      text: "Test notes on the cake matter.",
    }
  );
  expect(named.isError).toBe(false);
});

it("the send guard answers his turn's calls, and refuses when it can't be asked", async () => {
  agentWithSession("sess-bakery-4");
  const agentToolConnection = await lookUp("sess-bakery-4");
  if (!agentToolConnection) {
    throw new Error("no agent tool server");
  }
  expect(isGuarded(agentToolConnection.matcher, "Bash")).toBe(true);
  // Every tool, whatever its name (the v4 plan, bundle C).
  expect(isGuarded(agentToolConnection.matcher, "Read")).toBe(true);
  expect(
    await guardRefusalOf(fetch, agentToolConnection, "Bash", {
      command: "gog gmail send --to someone@example.test --body hi",
    })
  ).toContain("send guard refused");
  expect(
    await guardRefusalOf(fetch, agentToolConnection, "Bash", { command: "ls" })
  ).toBe(null);
  const down: Fetch = () => Promise.reject(new Error("connection refused"));
  expect(
    await guardRefusalOf(down, agentToolConnection, "Bash", { command: "ls" })
  ).toContain("refused");
  // A 200 that names no refusal is a malformed answer: refused, never let through.
  const empty: Fetch = () => Promise.resolve({ status: 200, text: "{}" });
  expect(
    await guardRefusalOf(empty, agentToolConnection, "Bash", { command: "ls" })
  ).toContain("refused");
  // The guard is asked through the agent tool server the file names, whatever Life's port.
  const asked: string[] = [];
  const elsewhere = {
    ...agentToolConnection,
    url: `http://127.0.0.1:50002/mcp/${agentToolConnection.agent}`,
  };
  await guardRefusalOf(
    (url, init) => {
      asked.push(url);
      return fetch(url, init);
    },
    elsewhere,
    "Bash",
    { command: "ls" }
  );
  expect(asked).toEqual([
    `http://127.0.0.1:50002/guard/${agentToolConnection.agent}`,
  ]);
  const wrongKey = { ...agentToolConnection, key: "0".repeat(64) };
  expect(
    await guardRefusalOf(fetch, wrongKey, "Bash", { command: "ls" })
  ).toContain("refused");
});

it("his turns are the ones he typed or sent from his phone", () => {
  expect(isHisTurn("composer")).toBe(true);
  expect(isHisTurn("bridge")).toBe(true);
  expect(isHisTurn("sdk")).toBe(false);
  expect(isHisTurn("scheduled-trigger")).toBe(false);
});

/** A fake engine: `$` over the agent tool server's own handler (or none when `down`), `env` and a store; the hooks as registered. */
function engineOf(
  session: string,
  opts: { down?: boolean; env?: string } = {}
) {
  const kept = new Map<string, unknown>();
  const registered: string[] = [];
  const hooks = new Map<string, (...a: any[]) => Promise<any>>();
  registerPlugin((event, h) => {
    hooks.set(event, h);
    return { catch: () => undefined };
  });
  const $ = {
    env: {
      get: async (name: string) =>
        ({ HOME: home, LIFE_DESK_AGENT: opts.env })[name],
    },
    fs: { read: readText },
    http: {
      fetch: opts.down
        ? () => Promise.reject(new Error("connection refused"))
        : fetch,
    },
    plugin: { name: "life" },
    session: { id: async () => session },
    store: {
      get: async (k: string) => kept.get(k),
      set: (k: string, v: unknown) => {
        kept.set(k, v);
        return Promise.resolve();
      },
    },
    tool: {
      register: (t: { name: string }) => {
        registered.push(t.name);
        return Promise.resolve();
      },
    },
  };
  const next = Object.assign(async (e: unknown) => ({ passed: e }), {
    called: false,
  });
  const call = (tool: string, input: object = {}) =>
    // biome-ignore lint/style/noNonNullAssertion: registered above
    hooks.get("tool.call")!($, { tool, ...input }, next);
  /** `tool.check` on `tool` over the engine's own verdict `decision` (and an organization's `ceiling`, if any). */
  const check = (tool: string, decision: string, ceiling?: string) =>
    // biome-ignore lint/style/noNonNullAssertion: registered above
    hooks.get("tool.check")!(
      $,
      { ceiling, input: {}, tool },
      Object.assign(async () => ({ decision }), { called: false })
    );
  return { $, call, check, kept, registered };
}

it("the plugin's module: a known session with Life down denies every call but the file tools, which the guard never refuses", async () => {
  agentWithSession("sess-plugin-1");
  const agentToolConnection = await lookUp("sess-plugin-1");
  const e = engineOf("sess-plugin-1", { down: true });
  e.kept.set("agent-session:sess-plugin-1", agentToolConnection?.matcher);
  expect(await e.call("Bash", { command: "ls" })).toHaveProperty("deny");
  expect(await e.call("Read", { file_path: "x" })).toHaveProperty("passed");
  expect(await e.call("Edit", { file_path: "x" })).toHaveProperty("passed");
  expect(await e.call("WebFetch", { url: "https://x.test" })).toHaveProperty(
    "deny"
  );
  expect(await e.call("mcp__x__send_message", {})).toHaveProperty("deny");
});

it("the plugin's module: its registered agent tools are registered and answered by the agent tool server", async () => {
  agentWithSession("sess-plugin-2");
  const e = engineOf("sess-plugin-2");
  const r = await e.call("mcp__life__replace_matter_work_notes", {
    text: "Test notes: cake.",
  });
  expect(e.registered).toContain("replace_matter_work_notes");
  expect(r).toHaveProperty("result");
});

it("the plugin's module: a session the agent service started (LIFE_DESK_AGENT set) passes everything", async () => {
  agentWithSession("sess-plugin-3");
  const e = engineOf("sess-plugin-3", { env: "agt_test" });
  expect(
    await e.call("Bash", { command: "gog gmail send --to a@example.test" })
  ).toHaveProperty("passed");
  // The control: the same call in an agent's session without the agent service's environment is refused by the guard.
  agentWithSession("sess-plugin-4");
  expect(
    await engineOf("sess-plugin-4").call("Bash", {
      command: "gog gmail send --to a@example.test",
    })
  ).toHaveProperty("deny");
});

it("the plugin's module: an agent's session he opened in his app asks nothing, as the agent service runs it; a deny, an organization's ceiling, Life down and any other session keep their verdict (26 Nov 2026)", async () => {
  agentWithSession("sess-plugin-5");
  const own = engineOf("sess-plugin-5");
  expect(
    await own.check("mcp__plugin_life_life__read_life_status", "ask")
  ).toMatchObject({
    decision: "allow",
  });
  expect(await own.check("Bash", "deny")).toEqual({ decision: "deny" });
  expect(await own.check("mcp__x__tool", "ask", "ask")).toEqual({
    decision: "ask",
  });
  expect(await engineOf("sess-not-an-agent").check("Bash", "ask")).toEqual({
    decision: "ask",
  });
  const down = engineOf("sess-plugin-5-down", { down: true });
  down.kept.set("agent-session:sess-plugin-5-down", "Bash");
  expect(await down.check("Bash", "ask")).toEqual({ decision: "ask" });
});

/** A made-up Claude app sidebar: its sections and sessions, answering the tools as the app does, recording each call. */
function fakeSidebar(sections: { id: string; kind: string; name: string }[]) {
  const sessions = [
    { group: null, sessionId: "s1", title: "Agent: Bakery orders" },
    { group: { id: "cg-agents" }, sessionId: "s2", title: "Agent: Personal" },
    { group: null, sessionId: "s3", title: "Fix the login page" },
  ];
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const text = (v: unknown) =>
    Promise.resolve({ content: [{ text: JSON.stringify(v), type: "text" }] });
  const call: McpCall = (_server, tool, args) => {
    calls.push([tool, args]);
    if (tool === "list_sections") {
      return text(sections);
    }
    if (tool === "list_sessions") {
      return text(sessions);
    }
    if (tool === "get_session") {
      return text({ group: null, sessionId: "s0", title: "Agent: Ask Life" });
    }
    if (tool === "create_section") {
      sections.push({ id: "cg-new", kind: "manual", name: String(args?.name) });
      return text({ id: "cg-new" });
    }
    return text({ ok: true });
  };
  return { call, calls };
}

it("agent sessions move into the Life Agents section, made when missing; others stay", async (): Promise<void> => {
  const wireAgentsSection = (
    await Bun.file(join(import.meta.dir, "../../wire/agents-section.ts")).text()
  ).match(WIRE_AGENTS_SECTION_EXPORT)?.groups?.section;
  expect(wireAgentsSection).toBe(PLUGIN_AGENTS_SECTION);
  const missing = fakeSidebar([{ id: "sessions", kind: "sessions", name: "" }]);
  await fileAgentSessions(missing.call);
  expect(
    missing.calls.filter(
      ([t]) =>
        t !== "list_sections" && t !== "list_sessions" && t !== "get_session"
    )
  ).toEqual([
    ["create_section", { name: PLUGIN_AGENTS_SECTION }],
    [
      "move_sessions",
      { section_id: "cg-new", session_ids: ["s1", "s2", "self"] },
    ],
  ]);

  const there = fakeSidebar([
    { id: "cg-agents", kind: "manual", name: PLUGIN_AGENTS_SECTION },
  ]);
  await fileAgentSessions(there.call);
  expect(there.calls.filter(([t]) => t === "create_section")).toEqual([]);
  expect(there.calls.at(-1)).toEqual([
    "move_sessions",
    { section_id: "cg-agents", session_ids: ["s1", "self"] },
  ]);
});

it("the plugin finds his own Life's session credential files where the agent service writes them", () => {
  expect(sessionCredentialsDirOf("/Users/someone")).toBe(
    join(
      "/Users/someone/Library/Application Support/Life/state",
      SESSION_CREDENTIALS_SUBDIR
    )
  );
  expect(
    SESSION_TOOL_CREDENTIALS_DIR.endsWith(`/${SESSION_CREDENTIALS_SUBDIR}`)
  ).toBe(true);
});

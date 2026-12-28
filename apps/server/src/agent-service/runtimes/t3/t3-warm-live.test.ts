import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createMcpHandler } from "@modelcontextprotocol/server";

import { fakeModels } from "../../../../../../scripts/e2e/fake-models";
import type { FakeModelsOptions } from "../../../../../../scripts/e2e/fake-models";
import { watchedDoors } from "../../../../../../scripts/e2e/watched-doors";
import { AGENT_ACTS_ENV, ROOT_SESSIONS_ENV } from "../../../core/agent-acts";
import { embeddedT3Dir } from "../../../core/platform";
import { buildServer } from "../../../host/http/mcp";
import { register } from "../../assignments/assignment-writes";
import type { Agent } from "../../contracts/contract";
import { registeredAgentToolServer } from "../../registered-agent-tools/agent-tool-mcp";
import { openAgentServiceStore } from "../../store/agent-service-writes";
import { fakeRuntime } from "../../test-support/fake-runtime";
import { guardToolHooksOf } from "../send-guard-env";
import { SEND_FACTS_ENV } from "../tool-guard";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// warm-session-live: the real embedded T3 server (`LIFE_EMBEDDED_T3_DIR`), the real Claude Code and Life's two real tool
// servers, on a made-up model. After a turn Claude opens no stream again, so its process answers the next turns, each
// under its own key; it has no scheduled-job tool; what it leaves in the background ends it. The control turns both
// causes back on and must fail the way his Mac did, or this test could not see them. Skipped where either is missing.

const CLAUDE = Bun.which("claude");
const BUILT = embeddedT3Dir();
const GUARD = join(import.meta.dir, "..", "send-guard-hook.ts");
const dir = mkdtempSync(join(tmpdir(), "life-t3-warm-live-"));
// Windows frees an ended process's files a moment late. The retries last 1.5 s: a process that outlived its job still fails.
afterAll(
  () => rmSync(dir, { force: true, maxRetries: 5, recursive: true }),
  60_000
);

const CONTEXT = "CALL-mcp__agent_service__read_agent_turn_context";
const READ = "CALL-mcp__life_connector__read_matters";
const LISTEN = "subscriptions/listen";
/** T3 ends an idle session after 2 minutes unless told otherwise (`DEFAULT_IDLE_TIMEOUT_MS`, its ProviderSessionManager). */
const PAST_T3_IDLE_MS = 130_000;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const at = s.address();
      s.close(() =>
        at !== null && typeof at === "object"
          ? resolve(at.port)
          : reject(new Error("no port"))
      );
    });
  });

/** A T3 server of its own on one agent; `isControl`: the tool lists say they change and Claude keeps its scheduled jobs. */
async function startLife(isControl: boolean, options: FakeModelsOptions = {}) {
  const base = mkdtempSync(join(dir, "life-"));
  const work = join(base, "work");
  const login = join(base, "claude-login");
  for (const d of [work, login, join(base, "t3", "userdata")]) {
    mkdirSync(d, { recursive: true });
  }
  const agentService = {
    db: openAgentServiceStore(join(base, "agent-service.sqlite")),
    runtimes: { fake: fakeRuntime().runtime },
  };
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  const doors = watchedDoors((req, { key, path }) => {
    const server =
      path === "mcp"
        ? registeredAgentToolServer(agentService, id, {
            agentId: id,
            assignmentId: "asg_test",
            key,
            power: key === "trn_reads" ? "reads" : "full",
            traceId: "trace_test",
            turnId: 1,
          })
        : buildServer("reads");
    if (isControl) {
      server.mcp.server.registerCapabilities({ tools: { listChanged: true } });
    }
    return createMcpHandler(() => server.mcp).fetch(req, {
      authInfo: { clientId: "test", extra: {}, scopes: [], token: "" },
    });
  });
  const models = fakeModels(
    100,
    0,
    {
      Bash: {
        command: "sleep 120",
        description: "Wait",
        run_in_background: true,
      },
    },
    options
  );
  writeFileSync(
    join(login, ".claude.json"),
    JSON.stringify({ hasCompletedOnboarding: true })
  );
  const environment = Object.entries({
    ANTHROPIC_API_KEY: "sk-made-up",
    ANTHROPIC_BASE_URL: models.url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    ...(isControl ? { CLAUDE_CODE_DISABLE_CRON: "0" } : {}),
  }).map(([name, value]) => ({ name, sensitive: false, value }));
  writeFileSync(
    join(base, "t3", "userdata", "settings.json"),
    JSON.stringify({
      providerInstances: {
        claudeAgent: {
          config: { binaryPath: CLAUDE, homePath: login },
          driver: "claudeAgent",
          enabled: true,
          environment,
        },
      },
    })
  );
  const port = await freePort();
  let server: Awaited<ReturnType<typeof startT3Server>> | undefined;
  const unloaded: string[] = [];
  const door = (path: string) => ({
    enabled: true,
    transport: { type: "http", url: `${doors.url}/${path}/host-armed` },
  });
  const runtimes = t3RuntimesOf({
    ...REAL_T3_RUNTIME_DEPS,
    clientOf: (endpoint) => {
      const client = t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS);
      return {
        ...client,
        // A made-up Life arms its agent tool server alone (`isReadingThisLife`): the reads join here, as on his own.
        armMcpDoors: async (input) => {
          const own = input.doors.agent_service;
          await client.armMcpDoors?.({
            ...input,
            doors: own
              ? {
                  ...input.doors,
                  life_connector: { ...own, url: `${doors.url}/reads/${id}` },
                }
              : input.doors,
          });
        },
        unloadThread: async (threadId) => {
          unloaded.push(threadId);
          await client.unloadThread?.(threadId);
        },
      };
    },
    holdTurnSession: () => true,
    keepTurnPlan: () => undefined,
    prepare: () =>
      Promise.resolve({
        mcpServers: {
          agent_service: door("mcp"),
          life_connector: door("reads"),
        },
        toolHooks: guardToolHooksOf(GUARD),
      }),
    start: async (settings) => {
      server = await startT3Server(REAL_T3_SERVER_DEPS, {
        base: join(base, "t3"),
        env: {
          [AGENT_ACTS_ENV]: join(base, "acts.jsonl"),
          BUN_BE_BUN: "1",
          [ROOT_SESSIONS_ENV]: join(base, "roots.json"),
          [SEND_FACTS_ENV]: JSON.stringify({}),
        },
        files: embeddedT3FilesOf(BUILT ?? ""),
        port,
        settings,
      });
      return server;
    },
  });
  const runtime = runtimes.runtime("claudeAgent");
  /** One turn under key `key`, then a pause: what it called, and whether its session was unloaded by its end. */
  const turn = async (
    key: string,
    message: string,
    ref: string | null,
    over: Partial<Agent> = {}
  ) => {
    const [from, before] = [doors.heard.length, unloaded.length];
    const run = await runtime.talk(
      {
        agentToolConnection: { key, url: `${doors.url}/mcp/${id}` },
        folder: work,
        id,
        isMainSession: true,
        power: "full",
        rules: "Test rules.",
        selection: { instanceId: "claudeAgent", model: null },
        title: "Life",
        ...over,
      },
      ref,
      `${key} ${message}`,
      () => undefined,
      undefined,
      ref === null
    );
    const end = await run.ended;
    expect(end.ok || end.why).toBe(true);
    await doors.quietAfterTurn();
    const heard = doors.heard.slice(from);
    return {
      calls: heard
        .filter((h) => h.method === "tools/call")
        .map((h) => `${h.path} ${h.key}`),
      heard,
      ref: run.ref,
      unloads: unloaded.length - before,
    };
  };
  return {
    doors,
    models,
    session: (ref: string) => runtime.session(ref),
    stop: async () => {
      await server?.stop();
      await models.server.stop(true);
      await doors.server.stop(true);
      // Windows deletes no file that is still open.
      agentService.db.close();
    },
    turn,
  };
}

/** Whether a request offers `CronCreate`: a tool's definition, or a line of the loadable tools' names. `ScheduleWakeup`'s help says the word too. */
const offersCron = (body: string) =>
  body.includes('"name":"CronCreate"') || body.includes("\\nCronCreate\\n");

/** Whether a request offers the tool `name`: a definition, or a line of the loadable tools' names. */
const offersTool = (body: string, name: string) =>
  body.includes(`"name":"${name}"`) || body.includes(`\\n${name}\\n`);

const isLive = BUILT !== undefined && CLAUDE !== null;

test.skipIf(!isLive)(
  "the control, with both causes on, is seen: a stream opened, the session ended, Claude's scheduled jobs offered",
  async () => {
    const life = await startLife(true);
    try {
      const first = await life.turn("trn_first", `${CONTEXT} ${READ}`, null);
      expect(first.heard.map((h) => h.method)).toContain(LISTEN);
      expect(first.unloads).toBe(1);
      expect(life.models.heard.some((h) => offersCron(h.body))).toBe(true);
      // A thread the main session's setting does not cover is offered what that one is not, so its absence there is seen.
      await life.turn("trn_worker", CONTEXT, null, { isMainSession: false });
      const worker = life.models.heard.filter((h) =>
        h.body.includes("trn_worker")
      );
      for (const name of ["Workflow", "ScheduleWakeup"]) {
        expect(worker.some((h) => offersTool(h.body, name))).toBe(true);
      }
    } finally {
      await life.stop();
    }
  },
  120_000
);

test.skipIf(!isLive)(
  "a main session's Claude process answers turn after turn, each under its own key, until it leaves work behind",
  async () => {
    const life = await startLife(false);
    try {
      const first = await life.turn("trn_first", `${CONTEXT} ${READ}`, null);
      expect(first.calls).toEqual(["mcp trn_first", "reads trn_first"]);
      expect(first.unloads).toBe(0);
      expect(life.doors.heard.filter((h) => h.isOpen)).toEqual([]);

      // The same process: neither server is greeted or listed again, only called, under the new key.
      const second = await life.turn(
        "trn_second",
        `${CONTEXT} ${READ}`,
        first.ref
      );
      expect(second.heard.map((h) => `${h.path} ${h.method} ${h.key}`)).toEqual(
        ["mcp tools/call trn_second", "reads tools/call trn_second"]
      );
      expect(second.unloads).toBe(0);

      // A read-only turn between two full ones: its own thread, no native tool, and the full session is untouched.
      const reads = await life.turn("trn_reads", `CALL-Bash ${CONTEXT}`, null, {
        isMainSession: false,
        power: "reads",
      });
      expect(reads.ref).not.toBe(first.ref);
      expect(reads.unloads).toBe(1);
      expect(
        life.models.heard.some(
          (h) =>
            h.body.includes("trn_reads") && h.body.includes("a read-only turn")
        )
      ).toBe(true);
      const third = await life.turn("trn_third", CONTEXT, first.ref);
      expect(third.calls).toEqual(["mcp trn_third"]);
      expect(third.unloads).toBe(0);

      // Past T3's own 2 idle minutes the process still answers (`idleTimeoutMsOnThreads`, T3 patch 0017).
      await Bun.sleep(PAST_T3_IDLE_MS);
      const later = await life.turn("trn_later", CONTEXT, first.ref);
      expect(later.heard.map((h) => `${h.path} ${h.method} ${h.key}`)).toEqual([
        "mcp tools/call trn_later",
      ]);

      // No scheduled-job tool was ever offered.
      expect(life.models.heard.some((h) => offersCron(h.body))).toBe(false);
      // Nor, on these main-session threads, a tool Life leaves off them (`claudeDisallowedToolsOnThreads`, patch 0006).
      const main = life.models.heard.filter(
        (h) => !h.body.includes("trn_reads")
      );
      for (const name of [
        "Artifact",
        "Workflow",
        "ScheduleWakeup",
        "ReportFindings",
      ]) {
        expect(main.some((h) => offersTool(h.body, name))).toBe(false);
      }

      // A command left in the background ends the process, by Life's unload or T3's own stop: the next turn's greets
      // the servers anew, as the first did, so nothing of this turn acts in it.
      await life.turn("trn_leaving", "CALL-Bash", first.ref);
      const last = await life.turn("trn_last", CONTEXT, first.ref);
      const greeting = first.heard[0]?.method;
      expect(greeting).not.toBe("tools/call");
      expect(last.heard[0]?.method).toBe(greeting);
      expect(last.calls).toEqual(["mcp trn_last"]);
    } finally {
      await life.stop();
    }
  },
  400_000
);

/** Waits until `read` answers, a minute at most: a wait that fails says which one. */
const until = async <T>(what: string, read: () => Promise<T | undefined>) => {
  for (const started = performance.now(); ; await Bun.sleep(100)) {
    const found = await read();
    if (found !== undefined) {
      return found;
    }
    if (performance.now() - started > 60_000) {
      throw new Error(`waited a minute for ${what}`);
    }
  }
};

/** Claude Code's own request to summarize a session, by its opening. */
const isSummary = (body: string) =>
  body.includes("create a detailed summary of the conversation");

test.skipIf(!isLive)(
  "ask-life-waits-for-compaction: a full main session is compacted on a copy and swapped in between asks, never inside one",
  async () => {
    // LONG-ASK fills the session past 65% of where Claude compacts; the summary itself takes 20 seconds.
    const life = await startLife(false, {
      costOf: (body) =>
        isSummary(body)
          ? { delayMs: 20_000, inputTokens: 300_000 }
          : body.includes("LONG-ASK")
            ? // As a real answer takes: T3 starts a copy only while a turn runs.
              { delayMs: 1500, inputTokens: 300_000 }
            : { inputTokens: 20_000 },
    });
    const summaries = () =>
      life.models.heard.filter((h) => isSummary(h.body)).length;
    try {
      const first = await life.turn("trn_first", `LONG-ASK ${CONTEXT}`, null);
      expect(first.unloads).toBe(0);
      const beforeCopy = life.doors.heard.length;
      await until("the copy's summary", () =>
        Promise.resolve(summaries() || undefined)
      );
      expect(await life.session(first.ref)).toEqual({ state: "idle" });

      // Asked while the copy is being made: answered at once, on the original session's warm process.
      const askedAt = performance.now();
      const during = await life.turn("trn_during", CONTEXT, first.ref);
      expect(performance.now() - askedAt).toBeLessThan(15_000);
      expect(during.calls).toEqual(["mcp trn_during"]);
      expect(during.unloads).toBe(0);
      expect(during.heard.map((h) => h.method)).toEqual(["tools/call"]);

      const swapped = await until(
        "the swap",
        async () => (await life.session(first.ref)).compaction
      );
      // The made-up model answers the first with a tool call, refused in the copy, and Claude asks again.
      const forTheCopy = summaries();
      // The copy greeted neither of Life's doors, which are shut between turns.
      expect(life.doors.heard.length - beforeCopy).toBe(during.heard.length);

      // The next ask starts on the short session: its rules said again, the ask made meanwhile still in it.
      const from = life.models.heard.length;
      const after = await life.turn("trn_after", CONTEXT, first.ref);
      expect(after.calls).toEqual(["mcp trn_after"]);
      expect(after.unloads).toBe(0);
      const asked = life.models.heard
        .slice(from)
        .filter((h) => h.body.includes("trn_after"));
      expect(asked.length).toBeGreaterThan(0);
      for (const { body } of asked) {
        expect(body).toContain("Test rules.");
        expect(body).toContain("trn_during");
        expect(body).not.toContain("LONG-ASK");
      }
      expect(summaries()).toBe(forTheCopy);
      expect((await life.session(first.ref)).compaction).toBe(swapped);
      expect((await life.turn("trn_last", CONTEXT, first.ref)).unloads).toBe(0);
    } finally {
      await life.stop();
    }
  },
  180_000
);

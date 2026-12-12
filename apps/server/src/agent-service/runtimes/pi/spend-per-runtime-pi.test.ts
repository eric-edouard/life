import { describe, expect, it, spyOn } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openTurn } from "../../../agent-service-reads/agent-service-read";
import { iso, MIN } from "../../../core/clock";
import { setSettings } from "../../../core/settings";
import { register } from "../../assignments/assignment-writes";
import { agentToolRequestHandler } from "../../registered-agent-tools/agent-tool-server";
import { runtimeFakeCommand } from "../../test-support/runtime-fakes";
import {
  expectSpendRecorded,
  readCutSpend,
  readRecordedSpend,
} from "../../test-support/spend-checks";
import { setup } from "../../test-support/test-agent-service";
import { TEST_LAUNCH_WITHIN_MS } from "../../test-support/test-launch";
import { wakeDue } from "../../wakes/wake-due";
import type { Agent, RunEnd, Runtime } from "../contract";
import { agentToolConnectionOf } from "../session-tool-credentials";
import { PI_EXTENSION_COMMAND, stopAtSpendingStop } from "./pi-extension";
import { piRowOf, piRuntime } from "./pi-runtime";
import { SUBAGENT } from "./pi-subagent";

// desk-spend-every-end-per-runtime, pi: a completed, failed, cancelled and stopped turn of the pi runtime (over a made-up
// pi process) and one a restart cut (its session file read) each record what it spent on the turn's row; and a pi turn
// whose subagent's calls cross the spending stop is stopped inside the turn, not only counted at its end.

const dir = join(tmpdir(), `life-pi-spend-${crypto.randomUUID()}`);

const agent: Agent = {
  agentToolConnection: agentToolConnectionOf("agt_made"),
  effort: "low",
  folder: tmpdir(),
  id: "agt_made",
  model: "default",
  title: "Made-up agent",
};

/** A made-up pi: each prompt's model call spends 100 in and 10 out, then ends by its mark (`[fail]`, `[hang]` until aborted, `[wrong]`: five invalid calls). */
const FAKE_PI = runtimeFakeCommand(`
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin });
const say = (m) => console.log(JSON.stringify(m));
const usage = { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110 };
const settle = (stopReason, extra = {}) => {
  say({ type: "message_end", message: { role: "assistant", stopReason, errorMessage: stopReason === "error" ? "500 upstream" : undefined, usage } });
  say({ type: "agent_settled", ...extra });
};
rl.on("line", (raw) => {
  const m = JSON.parse(raw);
  if (m.type === "get_commands") {
    say({ id: m.id, type: "response", success: true, data: { commands: [{ name: ${JSON.stringify(PI_EXTENSION_COMMAND)} }] } });
  } else if (m.type === "prompt") {
    say({ id: m.id, type: "response", success: true });
    say({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "working" } });
    if (m.message.includes("[fail]")) settle("error");
    else if (m.message.includes("[wrong]")) {
      for (let i = 0; i < 5; i += 1) say({ type: "tool_execution_end", toolName: "read", isError: true, result: { content: [{ type: "text", text: "Validation failed for tool read" }] } });
    } else if (!m.message.includes("[hang]")) settle("stop");
  } else if (m.type === "abort") {
    settle("aborted", { aborted: true });
  }
});
rl.on("close", () => process.exit(0));
`);

/** The pi runtime on pi's own session files under `dir`, its process the made-up pi. */
const runtime = (): Runtime => {
  const row = piRowOf(false, { claude: dir, dir, provider: {} });
  return piRuntime(
    {
      ...row,
      readSessionState: (): Promise<"idle"> => Promise.resolve("idle"),
      spawn: (): ReturnType<typeof row.spawn> =>
        Promise.resolve({
          command: FAKE_PI,
          env: {},
          inForceFile: join(dir, "in-force.txt"),
        }),
    },
    TEST_LAUNCH_WITHIN_MS
  );
};

/** The end of a pi turn on prompt `prompt`; `isCancelled`: cancelled once begun. */
const endOf = async (prompt: string, isCancelled = false): Promise<RunEnd> => {
  const rt = runtime();
  const run = await rt.start(agent, prompt);
  if (isCancelled) {
    await run.begun;
    await rt.cancel(run.ref);
  }
  const end = await run.ended;
  await rt.stop(run.ref);
  return end;
};

/** A made-up assistant message of a pi session file, `ms` after `after`. */
const callLine = (after: string, ms: number): string =>
  `{"type":"message","timestamp":"${iso(Date.parse(after) + ms)}","message":{"role":"assistant","usage":{"input":50,"output":7,"cacheRead":0,"cacheWrite":0,"totalTokens":57}}}\n`;

/** The turn's own call (0.10) and its subagent's two (1.20 each), as pi's extension hears them after the subagent's result. */
const SUBAGENT_HEARD: { ctx: unknown; event: unknown } = {
  ctx: {
    sessionManager: {
      getBranch: (): object[] => [
        { message: { content: "Go", role: "user" }, type: "message" },
        {
          message: { role: "assistant", usage: { cost: { total: 0.1 } } },
          type: "message",
        },
      ],
    },
  },
  event: {
    details: { usage: [{ cost: { total: 1.2 } }, { cost: { total: 1.2 } }] },
    toolCallId: "c1",
    toolName: SUBAGENT,
  },
};

/**
 * Agent `id`'s in-turn spending stop as pi's extension runs it (`stopAtSpendingStop`), its agent tool server answered in-process:
 * the subagent's result heard, what the extension answers its next call.
 */
const nextCallAfterSubagent = async (id: string): Promise<unknown> => {
  const on = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const pi = {
    on: (name: string, f: (event: unknown, ctx: unknown) => unknown): void => {
      on.set(name, f);
    },
  } as unknown as ExtensionAPI;
  stopAtSpendingStop(pi, {
    key: agentToolConnectionOf(id).key,
    url: `http://127.0.0.1/mcp/${id}`,
  });
  on.get("agent_start")?.({}, {});
  await on.get("tool_result")?.(SUBAGENT_HEARD.event, SUBAGENT_HEARD.ctx);
  return on.get("tool_call")?.(
    { toolName: "bash" },
    { abort: (): void => undefined }
  );
};

describe("the pi runtime's spend per turn", () => {
  it.each([
    { prompt: "Go", isCancelled: false, why: undefined },
    { prompt: "[fail]", isCancelled: false, why: "500 upstream" },
    { prompt: "[hang]", isCancelled: true, why: "cancelled" },
    {
      prompt: "[wrong]",
      isCancelled: false,
      why: "read was called wrong 5 times",
    },
  ])(
    "desk-spend-every-end-per-runtime: pi records usage for $prompt",
    async ({ prompt, isCancelled, why }) => {
      const end = await endOf(prompt, isCancelled);
      expect(end.why).toBe(why);
      expectSpendRecorded(await readRecordedSpend(end));
    }
  );

  it("desk-spend-every-end-per-runtime: a pi turn a restart cut keeps what its session file says it spent since it started", async () => {
    const row = await readCutSpend(
      runtime().readSpentSince ?? ((): undefined => undefined),
      (ref, after) =>
        Bun.write(
          join(dir, "sessions", `2026-11-18_${ref}.jsonl`),
          [-MIN, MIN, 2 * MIN].map((ms) => callLine(after, ms)).join("")
        )
    );
    expect(row).toStrictEqual({ outcome: "cut", tokensIn: 100, tokensOut: 14 });
  });
});

describe("the pi runtime's spending stop inside a turn", () => {
  it("desk-spend-every-end-per-runtime: a pi subagent whose calls cross the spending stop stops the turn inside it", async () => {
    const { agentService } = setup();
    // A stop at 2.00: 2% of 100; the turn's own call alone (0.10) is far under it.
    setSettings({ budget: { monthlyUsd: 100 } });
    const id = register(agentService, { brief: "Test brief", runtime: "fake" });
    await wakeDue(agentService);
    // The extension's call to its agent tool server, answered by the agent tool server in-process.
    const agentToolConnection = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (
          input: string | URL | Request,
          init?: RequestInit
        ): Promise<Response> =>
          agentToolRequestHandler(agentService)(new Request(input, init)),
        // \`fetch\` also carries \`preconnect\`; this mock never opens a connection.
        { preconnect: globalThis.fetch.preconnect }
      )
    );
    try {
      expect(await nextCallAfterSubagent(id)).toMatchObject({
        block: true,
        reason: expect.stringContaining("This work has used 2.50 dollars"),
      });
      expect(openTurn(agentService.db, id)?.stopped_spending).toBe(1);
    } finally {
      agentToolConnection.mockRestore();
      setSettings({ budget: null });
    }
  });
});

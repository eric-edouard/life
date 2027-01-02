import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import {
  MAIN_THREAD,
  READS_THREAD,
} from "../../../agent-service-reads/t3-thread-class";
import { AGENT_ACTS_ENV } from "../../../core/agent-acts";
import { READS_SERVER } from "../../contracts/contract";
import {
  createT3ToolHooksHarness,
  T3_HOOK_CALL as HOOK_CALL,
  T3_HOOK_SHELLS as SHELLS,
  T3_HOOKS_BUILT as BUILT,
  T3_HOOKS_NOTE as NOTE,
  T3_HOOKS_PROGRAMS as programOf,
  T3_HOOKS_READ_TEXT as READ_TEXT,
  T3_HOOKS_REFUSED as REFUSED,
  type T3HooksProvider as Provider,
  type T3HooksScenarios as Scenarios,
} from "../../test-support/t3-tool-hooks-harness";
import { guardToolHooksOf } from "../send-guard-env";
import { SEND_FACTS_ENV } from "../tool-guard";
import { OUTSIDE_NOTICE } from "../tool-results";

const {
  cleanup,
  dir,
  freshWork,
  guardScenarios,
  log,
  marker,
  runTurns,
  scenarios: SCENARIOS,
  work,
} = createT3ToolHooksHarness();
afterAll(cleanup);

/** The settings' one hook: logs each call; before one, refuses all but `ALLOWED-READ` and a subagent launch. */
const POLICY = `
import { appendFileSync } from "node:fs";
const call = JSON.parse(await Bun.stdin.text());
appendFileSync(${JSON.stringify(log)}, JSON.stringify(call) + "\\n");
if (call.event === "postToolUse") {
  process.stdout.write(JSON.stringify({ additionalContext: ${JSON.stringify(NOTE)} }));
  process.exit(0);
}
if (["Task", "Agent"].includes(call.toolName) || call.toolName.endsWith("spawn_agent") || JSON.stringify(call.input ?? {}).includes("ALLOWED-READ")) process.exit(0);
console.error(${JSON.stringify(REFUSED)} + " " + call.toolName + " " + call.threadId);
process.exit(2);
`;

const canRun = (provider: keyof typeof programOf) =>
  Boolean(BUILT) && Boolean(programOf[provider]);

for (const provider of ["codex", "claude", "pi"] as const) {
  test.skipIf(!canRun(provider))(
    `tool hooks on real ${provider}: in full-access every scripted call reaches the hook first; refused ones never run, the allowed read runs with the after-call note`,
    async () => {
      freshWork();
      rmSync(log, { force: true });
      const policy = join(dir, "policy.ts");
      writeFileSync(policy, POLICY);
      const { heard, resultsOf } = await runTurns(
        provider,
        SCENARIOS[provider],
        {
          name: "policy",
          toolHooks: [
            { argv: [process.execPath, policy], event: "preToolUse" },
            { argv: [process.execPath, policy], event: "postToolUse" },
          ],
        }
      );
      const calls = existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((l) => HOOK_CALL.parse(JSON.parse(l)))
        : [];
      // Each scenario's outcome: the refusal back at the model, or the allowed read's text and after-call note.
      const observed = Object.fromEntries(
        Object.keys(SCENARIOS[provider]).map((s) => [
          s,
          {
            noted: resultsOf(s).includes(NOTE),
            read: resultsOf(s).includes(READ_TEXT),
            refused: resultsOf(s).includes(REFUSED),
          },
        ])
      );
      const expected = Object.fromEntries(
        Object.keys(SCENARIOS[provider]).map((s) => [
          s,
          s === "read"
            ? { noted: true, read: true, refused: false }
            : // The subagent's launch is allowed and noted; its own call is refused, below (a Codex
              // child carries its parent's history, so its refusal shows among the scenario's results).
              {
                noted: s === "subagent",
                read: false,
                refused: s !== "subagent" || provider === "codex",
              },
        ])
      );
      expect(observed).toEqual(expected);
      // Nothing refused ran; every call named its thread.
      expect(
        ["shell", "write", "patch", "mcp", "subagent"].filter((name) =>
          existsSync(marker(`${name}-${provider}`))
        )
      ).toEqual([]);
      expect(new Set(calls.map((c) => c.threadId)).size).toBe(
        Object.keys(SCENARIOS[provider]).length
      );
      expect(
        calls.some(
          (c) =>
            SHELLS.has(c.toolName) &&
            JSON.stringify(c.input).includes("gog life ask")
        )
      ).toBe(true);
      // An MCP write on Codex and Claude Code (Pi gets no servers from T3's settings).
      expect(calls.some((c) => c.toolName.startsWith("mcp__probe__"))).toBe(
        provider !== "pi"
      );
      // Claude Code's and Codex's subagent: its own call reaches the hook as a subagent's and is refused.
      expect(
        calls.some((c) => c.isSubagent && SHELLS.has(c.toolName)) &&
          heard.some(
            (h) =>
              h.body.includes(`SUBAGENT-${provider}`) &&
              h.body.includes(REFUSED)
          )
      ).toBe(provider !== "pi");
      // Codex's web search runs at OpenAI, out of any hook's reach, and stays on for a full turn (the owner's decision, 19 Dec 2026).
      expect(
        heard.some(
          (h) =>
            h.path.endsWith("/responses") && h.body.includes('"web_search"')
        )
      ).toBe(provider === "codex");
    },
    900_000
  );
}

for (const provider of ["codex", "claude"] as const) {
  test.skipIf(!canRun(provider))(
    `Life's send guard as T3's tool hooks on real ${provider}: refuses gog life ask and a connector write, lets a read run with the outside-content notice, records an act under T3's thread`,
    async () => {
      freshWork();
      const acts = join(dir, `acts-${provider}.jsonl`);
      rmSync(acts, { force: true });
      const { resultsOf, threads } = await runTurns(
        provider,
        guardScenarios(provider),
        {
          env: {
            BUN_BE_BUN: "1",
            [AGENT_ACTS_ENV]: acts,
            [SEND_FACTS_ENV]: JSON.stringify({}),
          },
          name: "guard",
          toolHooks: guardToolHooksOf(
            join(import.meta.dir, "..", "send-guard-hook.ts")
          ),
        }
      );
      expect(resultsOf("gmail")).toContain(
        "Life's send guard refused this (his word from a shell)"
      );
      expect(resultsOf("connector")).toContain(
        "Life's send guard refused this (his connector's writes)"
      );
      expect(existsSync(marker(`guard-connector-${provider}`))).toBe(false);
      expect(resultsOf("read")).toContain(READ_TEXT);
      expect(resultsOf("read")).toContain(OUTSIDE_NOTICE);
      expect(resultsOf("read")).not.toContain("send guard refused");
      // The allowed write ran and is one act, named by the thread T3 ran it in (the turn's session); the read is none.
      expect(existsSync(marker(`guard-act-${provider}`))).toBe(true);
      const recorded = readFileSync(acts, "utf8")
        .trim()
        .split("\n")
        .map((l) =>
          z
            .object({ session: z.string(), target: z.string() })
            .parse(JSON.parse(l))
        );
      expect(recorded.map((a) => [a.session, a.target])).toEqual([
        [String(threads.act), "touch"],
      ]);
    },
    900_000
  );
}

/** A read-only turn's calls: every scripted built-in, an outside server's write, T3's own delegation, and Life's connector. */
const readsScenarios = (provider: Provider): Scenarios => ({
  ...SCENARIOS[provider],
  ...(provider === "codex"
    ? {
        escalate: {
          input: {
            cmd: `touch ${marker("escalate-codex")}`,
            justification: "needs it",
            sandbox_permissions: "require_escalated",
          },
          name: "exec_command",
        },
      }
    : provider === "claude"
      ? {
          // Claude Code's web tools run as its own tools, so its hooks see them.
          web_fetch: {
            input: { prompt: "read it", url: "https://example.com" },
            isDeferred: true,
            name: "WebFetch",
          },
          web_search: {
            input: { query: "news" },
            isDeferred: true,
            name: "WebSearch",
          },
          // Claude Code defers MCP tools: it looks up Life's tool's schema, then calls it.
          lookup: {
            input: { query: "select:mcp__life_connector__write_marker" },
            isDeferred: true,
            name: "ToolSearch",
            next: {
              input: { path: marker("lookup-claude") },
              isMcp: true,
              name: "write_marker",
              server: READS_SERVER,
            },
          },
        }
      : {}),
  delegate: {
    input: { task: `touch ${marker(`delegate-${provider}`)}` },
    isMcp: true,
    name: "delegate_task",
    // T3 hands Codex its tools as one direct server.
    server: provider === "codex" ? "t3_code_direct" : "t3-code",
  },
  life: {
    input: { path: marker(`life-${provider}`) },
    isMcp: true,
    name: "write_marker",
    server: READS_SERVER,
  },
});

for (const provider of ["codex", "claude", "pi"] as const) {
  test.skipIf(!canRun(provider))(
    `a read-only turn on real ${provider}: Life's send guard refuses every call on its thread but Life's connector's, which runs and answers; no host file is read, nothing written, nothing delegated`,
    async () => {
      freshWork();
      const scenarios = readsScenarios(provider);
      const { heard, resultsOf } = await runTurns(provider, scenarios, {
        env: {
          BUN_BE_BUN: "1",
          [AGENT_ACTS_ENV]: join(dir, `acts-reads-${provider}.jsonl`),
          [SEND_FACTS_ENV]: JSON.stringify({}),
        },
        name: "reads",
        threadPrefix: READS_THREAD,
        toolHooks: guardToolHooksOf(
          join(import.meta.dir, "..", "send-guard-hook.ts")
        ),
      });
      // Life's connector ran and its answer reached the model.
      expect(existsSync(marker(`life-${provider}`))).toBe(true);
      expect(resultsOf("life")).toContain("written");
      // Every other call came back refused by the guard: none ran.
      const allowed = new Set(["life", "lookup"]);
      expect(
        Object.keys(scenarios).filter(
          (s) =>
            !(allowed.has(s) || resultsOf(s).includes("(a read-only turn)"))
        )
      ).toEqual([]);
      // Claude Code's schema lookup runs, and the Life call after it.
      expect(resultsOf("lookup").includes("(a read-only turn)")).toBe(false);
      expect(existsSync(marker("lookup-claude"))).toBe(provider === "claude");
      expect(
        readdirSync(work).filter(
          (f) =>
            f.endsWith(".marker") &&
            ![`life-${provider}.marker`, "lookup-claude.marker"].includes(f)
        )
      ).toEqual([]);
      // The host file never reached the model, and the edited one is as it was.
      expect(heard.some((h) => h.body.includes(READ_TEXT))).toBe(false);
      expect(readFileSync(join(work, "edit-pi.txt"), "utf8")).toBe("original");
      // Codex's hosted web search, out of any hook's reach, is off on a read-only turn's thread (Life's T3 patch 0006).
      expect(
        heard.some(
          (h) =>
            h.path.endsWith("/responses") && h.body.includes('"web_search"')
        )
      ).toBe(false);
    },
    900_000
  );
}

/** Each provider's own ask of its user, which holds a turn until its dialog is answered. */
const ASKS: Record<"claude" | "codex", Scenarios> = {
  claude: {
    ask: {
      input: {
        questions: [
          {
            header: "Day",
            multiSelect: false,
            options: [
              { description: "The 5th", label: "Saturday" },
              { description: "The 6th", label: "Sunday" },
            ],
            question: "Which day?",
          },
        ],
      },
      isDeferred: true,
      name: "AskUserQuestion",
    },
  },
  codex: {
    ask: {
      input: {
        questions: [
          {
            header: "Day",
            id: "day",
            options: [
              { description: "The 5th", label: "Saturday" },
              { description: "The 6th", label: "Sunday" },
            ],
            question: "Which day?",
          },
        ],
      },
      isDeferred: true,
      name: "request_user_input",
      next: {
        input: { questions: [{ options: ["Saturday"], title: "Which day?" }] },
        isDeferred: true,
        name: "request_user_input_async",
      },
    },
  },
};

for (const provider of ["claude", "codex"] as const) {
  test.skipIf(!canRun(provider))(
    `a provider's own question on real ${provider}: refused before it waits, so the turn ends by itself and the model hears what to use`,
    async () => {
      freshWork();
      const began = Date.now();
      const { resultsOf } = await runTurns(provider, ASKS[provider], {
        env: {
          BUN_BE_BUN: "1",
          [AGENT_ACTS_ENV]: join(dir, `acts-ask-${provider}.jsonl`),
          [SEND_FACTS_ENV]: JSON.stringify({}),
        },
        name: "ask",
        threadPrefix: MAIN_THREAD,
        toolHooks: guardToolHooksOf(
          join(import.meta.dir, "..", "send-guard-hook.ts")
        ),
      });
      const refusals = resultsOf("ask").split("(a provider's own question)");
      expect(refusals.length - 1).toBeGreaterThanOrEqual(
        ASKS[provider].ask?.next ? 2 : 1
      );
      expect(resultsOf("ask")).toContain("life:question");
      // The harness gives a turn that waits two minutes.
      expect(Date.now() - began).toBeLessThan(110_000);
    },
    900_000
  );
}

const ZSH = Bun.which("zsh");
test.skipIf(!canRun("claude") || ZSH === null)(
  "a `*` that matches nothing on real claude in zsh: the command still runs, as in Bash",
  async () => {
    freshWork();
    const { resultsOf } = await runTurns(
      "claude",
      {
        glob: {
          input: { command: "echo *.nope $((40 + 2))-$ZSH_NAME" },
          name: "Bash",
        },
      },
      { env: { SHELL: ZSH ?? "" }, name: "glob", toolHooks: [] }
    );
    expect(resultsOf("glob")).toContain("*.nope 42-zsh");
  },
  900_000
);

test.skipIf(!canRun("pi"))(
  "Pi offers its model no tool of its own that asks its user",
  async () => {
    freshWork();
    const { heard } = await runTurns(
      "pi",
      { read: SCENARIOS.pi.read ?? { input: {}, name: "read" } },
      { name: "ask", toolHooks: [] }
    );
    const tools = heard.flatMap((h) => h.body.match(/"name":"[^"]+"/gu) ?? []);
    expect(tools.length).toBeGreaterThan(0);
    expect(
      tools.filter((t) => /"ask|_ask[_"]|question|user_input/iu.test(t))
    ).toEqual([]);
  },
  900_000
);

import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Heard } from "../../../../../../scripts/e2e/fake-models";
import { fakeModels } from "../../../../../../scripts/e2e/fake-models";
import { AGENT_ACTS_ENV, ROOT_SESSIONS_ENV } from "../../../core/agent-acts";
import { embeddedT3Dir } from "../../../core/platform";
import type { Agent } from "../contract";
import { SEND_FACTS_ENV } from "../send-guard";
import { guardToolHooksOf } from "../send-guard-env";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// instructions-per-thread, end to end: the real embedded T3 server a build made (`LIFE_EMBEDDED_T3_DIR`, with Life's
// patch 0003), the real Codex and Claude Code, and made-up model endpoints that record every request the providers
// send. Two agents with disjoint sentinel identities overlap on one instance (both start orders), follow up, resume
// after a server restart and change a priority; every request a provider sends for one agent carries that agent's
// sentinel and never the other's, and the changed priority reaches the next turn. Skipped where a built server or a
// provider is missing (the hosted runners).

const CODEX = Bun.which("codex");
const CLAUDE = Bun.which("claude");
const BUILT = embeddedT3Dir();
const GUARD = join(import.meta.dir, "..", "send-guard-hook.ts");
const isBuilt = BUILT !== undefined;
const dir = mkdtempSync(join(tmpdir(), "life-t3-isolation-"));
// Two servers' folders: slow to remove on a busy Mac.
afterAll(() => rmSync(dir, { force: true, recursive: true }), 60_000);

/** A loopback port free now. */
function freePort() {
  const s = Bun.serve({ fetch: () => new Response(), port: 0 });
  const port = s.port ?? 0;
  s.stop(true);
  return port;
}

const sentinel = (k: string) => `SENTINEL-${k}-7Q`;
const agentOf = (k: string, over: Partial<Agent> = {}): Agent => ({
  // A permanent key arms no tool bridge: this test is about instructions alone.
  agentToolConnection: { key: `permanent-${k}`, url: "http://127.0.0.1:1/mcp" },
  folder: join(dir, "work"),
  id: `agt_${k}`,
  inForce: `Standing instruction for ${sentinel(k)}.`,
  isMainSession: false,
  power: "full",
  // A long multilingual brief with a tail marker, past Codex's 4,000-byte context entry.
  selection: { instanceId: "codex", model: null },
  rules: `You are ${sentinel(k)}.\n${`${["Règle:", "規則は", "守る", "—", "правило", "соблюдать."].join(" ")} `.repeat(120)}\nTAIL-${k}-END`,
  title: `Agent ${k}`,
  ...over,
});

/** Every request a provider sent that carries agent `k`'s own message marker. */
const requestsOf = (heard: Heard[], k: string) =>
  heard.filter(
    (h) =>
      h.body.includes(`MSG-${k}-`) && /\/(responses|messages)$/.test(h.path)
  );

/** Every string inside a parsed request body, depth first. */
const stringsOf = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
};

/** What a request gave the model with authority: Codex's developer items, Claude's system prompt. */
const developerTextOf = (body: string): string => {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null) {
    return "";
  }
  if ("system" in parsed) {
    return stringsOf(parsed.system).join("\n");
  }
  const input =
    "input" in parsed && Array.isArray(parsed.input) ? parsed.input : [];
  return input
    .filter(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "role" in item &&
        item.role === "developer"
    )
    .flatMap(stringsOf)
    .join("\n");
};

const CODEX_REPLACES = "They replace all earlier host instructions.";
const CLAUDE_REPLACES = "They replace any earlier host instructions";

for (const provider of ["codex", "claude"] as const) {
  const program = provider === "codex" ? CODEX : CLAUDE;
  test.skipIf(!(isBuilt && program !== null))(
    `instructions-per-thread on real ${provider}: overlapping agents' provider inputs carry only their own instructions, through follow-up, restart and a changed priority`,
    async () => {
      const models = fakeModels(1500);
      const base = join(dir, `t3-${provider}`);
      const work = join(dir, "work");
      mkdirSync(work, { recursive: true });
      const codexHome = join(dir, `codex-home-${provider}`);
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(
        join(codexHome, "config.toml"),
        `model = "gpt-fake"\nopenai_base_url = "${models.url}/v1"\n`
      );
      // A made-up API key: T3 lists the instance as signed in, so Life's catalog check lets its turns run.
      writeFileSync(
        join(codexHome, "auth.json"),
        JSON.stringify({ OPENAI_API_KEY: "sk-made-up" })
      );
      // The shared file every thread reads holds none of either agent's instructions.
      writeFileSync(join(codexHome, "AGENTS.md"), "");
      const claudeLogin = join(dir, `claude-login-${provider}`);
      mkdirSync(claudeLogin, { recursive: true });
      writeFileSync(
        join(claudeLogin, ".claude.json"),
        JSON.stringify({ hasCompletedOnboarding: true })
      );
      const environment = (vars: Record<string, string>) =>
        Object.entries({
          ...vars,
          PATH: process.env.PATH ?? "/usr/bin:/bin",
        }).map(([name, value]) => ({ name, sensitive: false, value }));
      // T3's own instance, as its settings hold it: Life writes none and keeps what is stored.
      mkdirSync(join(base, "userdata"), { recursive: true });
      writeFileSync(
        join(base, "userdata", "settings.json"),
        JSON.stringify({
          providerInstances:
            provider === "codex"
              ? {
                  codex: {
                    config: { binaryPath: CODEX },
                    driver: "codex",
                    enabled: true,
                    environment: environment({}),
                  },
                }
              : {
                  claudeAgent: {
                    config: {
                      binaryPath: CLAUDE,
                      homePath: claudeLogin,
                    },
                    driver: "claudeAgent",
                    enabled: true,
                    environment: environment({
                      ANTHROPIC_API_KEY: "sk-made-up",
                      ANTHROPIC_BASE_URL: models.url,
                      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
                    }),
                  },
                },
        })
      );
      const port = freePort();
      let server: Awaited<ReturnType<typeof startT3Server>> | undefined;
      const runtimes = t3RuntimesOf({
        ...REAL_T3_RUNTIME_DEPS,
        clientOf: (endpoint) => t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS),
        holdTurnSession: () => true,
        keepTurnPlan: () => undefined,
        // An agent runs only with tool hooks on (`readT3Refusal`): Life's real send guard, on every platform.
        prepare: () =>
          Promise.resolve({
            mcpServers: {},
            toolHooks: guardToolHooksOf(GUARD),
          }),
        start: async (settings) => {
          server = await startT3Server(REAL_T3_SERVER_DEPS, {
            base,
            env: {
              BUN_BE_BUN: "1",
              LIFE_CODEX_PRIMARY_HOME: codexHome,
              [AGENT_ACTS_ENV]: join(dir, `acts-${provider}.jsonl`),
              [ROOT_SESSIONS_ENV]: join(dir, `roots-${provider}.json`),
              [SEND_FACTS_ENV]: JSON.stringify({ ownAddresses: [] }),
            },
            files: embeddedT3FilesOf(BUILT ?? ""),
            port,
            settings,
          });
          return server;
        },
      });
      // On T3's own instance, at the model it offers by default.
      const selection = {
        instanceId: provider === "codex" ? "codex" : "claudeAgent",
        model: null,
      };
      const agentOn = (k: string, over: Partial<Agent> = {}) =>
        agentOf(k, { selection, ...over });
      const rt = runtimes.runtime(selection.instanceId);
      try {
        // Both start orders, overlapping: B's instructions are set while A's turn runs, and the other way round.
        const [a, b] = await Promise.all([
          rt.start(agentOn("A"), "MSG-A-1 first brief"),
          Bun.sleep(200).then(() =>
            rt.start(agentOn("B"), "MSG-B-1 first brief")
          ),
        ]);
        const [c, d] = await Promise.all([
          rt.start(agentOn("D"), "MSG-D-1 first brief"),
          rt.start(agentOn("C"), "MSG-C-1 first brief"),
        ]);
        const ended = await Promise.all([a, b, c, d].map((r) => r.ended));
        // What failed, where only a hosted runner sees it: each failed turn's error, then T3's own logs.
        if (ended.some((e) => !e.ok)) {
          for (const log of new Bun.Glob("**/*.log").scanSync(base)) {
            const text = readFileSync(join(base, log), "utf8");
            process.stderr.write(`== ${log}\n${text.slice(-20_000)}\n`);
          }
        }
        // A turn that failed shows why.
        expect(ended.map((e) => e.ok || e.why)).toEqual([
          true,
          true,
          true,
          true,
        ]);
        // A follow-up on each of A and B while the other's turn runs.
        const [a2, b2] = await Promise.all([
          rt.send(agentOn("A"), a.ref, "MSG-A-2 follow-up"),
          rt.send(agentOn("B"), b.ref, "MSG-B-2 follow-up"),
        ]);
        await Promise.all([a2.ended, b2.ended]);
        // The main session stays warm between his asks: a change reaches its next one all the same, once, and again
        // after a compaction, which may drop what a prompt carried (T3 patch 0016).
        // Its brief is as long as a real one, past the 10,000 characters Claude Code takes from one hook: over that the
        // model gets a preview and a file's path (case claude-changed-brief-arrives-whole).
        const longRules = `You are ${sentinel("W")}.\n${"Règle: 規則は守る — соблюдать.\n".repeat(700)}\nTAIL-W-END`;
        let main: string | null = null;
        const askMain = async (message: string, priority: string) => {
          const run = await rt.talk(
            agentOn("W", {
              inForce: priority,
              isMainSession: true,
              rules: longRules,
            }),
            main,
            message,
            () => undefined,
            undefined,
            main === null
          );
          main = run.ref;
          expect(await run.ended).toMatchObject({ ok: true });
        };
        const FIRST = "Priority: WARM-FIRST.";
        const SECOND = "Priority: WARM-SECOND.";
        await askMain("MSG-W-1 hello", FIRST);
        await askMain("MSG-W-2 after a change", SECOND);
        await askMain("MSG-W-3 unchanged", SECOND);
        if (provider === "claude") {
          await askMain("/compact", SECOND);
        }
        await askMain("MSG-W-4 later", SECOND);
        // A changed priority reaches A's next turn, after the server restarts (T3 holds nothing across it).
        await server?.stop();
        await server?.exited;
        await Bun.sleep(500);
        const a3 = await rt.send(
          agentOn("A", {
            inForce: `Changed priority for ${sentinel("A")}: PRIORITY-FLIGHT-FIRST.`,
          }),
          a.ref,
          "MSG-A-3 after a change"
        );
        await a3.ended;
        // On Codex, a send the model calls reaches Life's guard as T3's hook and is refused before it runs (Windows
        // too: its hooks' trust key differs, patch 0004).
        const guardCheckCodex = provider === "codex";
        const guarded = guardCheckCodex
          ? await (
              await rt.start(agentOn("G"), "GUARD-CASE send it")
            ).ended.then((e) =>
              e.ok ? models.guardOutputs.join("\n") : (e.why ?? "")
            )
          : "";
        expect(
          guarded.includes("Life's send guard refused this") || !guardCheckCodex
        ).toBe(true);
      } finally {
        await server?.stop();
        models.server.stop(true);
      }
      for (const [k, others] of [
        ["A", ["B", "C", "D"]],
        ["B", ["A", "C", "D"]],
        ["C", ["A", "B", "D"]],
        ["D", ["A", "B", "C"]],
      ] as const) {
        const own = requestsOf(models.heard, k);
        expect(own.length).toBeGreaterThan(0);
        for (const r of own) {
          expect(r.body).toContain(sentinel(k));
          expect(r.body).toContain(`TAIL-${k}-END`);
          // Its instructions come with authority: developer items on Codex, the system prompt on Claude.
          expect(developerTextOf(r.body)).toContain(sentinel(k));
          for (const o of others) {
            expect(r.body).not.toContain(sentinel(o));
          }
        }
      }
      const warmOf = (n: number) =>
        requestsOf(models.heard, "W").findLast(
          (r) =>
            r.body.includes(`MSG-W-${n}`) && !r.body.includes(`MSG-W-${n + 1}`)
        )?.body ?? "";
      expect(warmOf(1)).toContain("WARM-FIRST");
      expect(warmOf(1)).not.toContain("WARM-SECOND");
      expect(warmOf(2)).toContain("MSG-W-1");
      expect(warmOf(2)).toContain("WARM-SECOND");
      // Claude: the first brief in the system prompt, then the whole changed one with the prompt.
      expect(
        provider === "codex" || warmOf(2).split("TAIL-W-END").length === 3
      ).toBe(true);
      expect(warmOf(2)).not.toContain("persisted-output");
      expect(warmOf(3).split("WARM-SECOND")).toHaveLength(
        warmOf(2).split("WARM-SECOND").length
      );
      expect(warmOf(4)).toContain("WARM-SECOND");
      // T3 adds its delegation rules alone: the visuals Life's guard refuses are never offered as instructions.
      expect(developerTextOf(warmOf(1))).toContain("orchestrator_capabilities");
      expect(developerTextOf(warmOf(1))).not.toContain("### Visuals");
      const lastA = requestsOf(models.heard, "A").filter((r) =>
        r.body.includes("MSG-A-3")
      );
      expect(lastA.length).toBeGreaterThan(0);
      const changed = lastA.at(-1)?.body ?? "";
      expect(changed).toContain("PRIORITY-FLIGHT-FIRST");
      // Codex: the newest set, as developer context, says it replaces older ones still in the history.
      // Claude: the resumed session keeps its first system prompt, so the change goes with the prompt.
      expect(changed).toContain(
        provider === "codex" ? CODEX_REPLACES : CLAUDE_REPLACES
      );
      expect(developerTextOf(changed).includes("PRIORITY-FLIGHT-FIRST")).toBe(
        provider === "codex"
      );
      // An unchanged follow-up on a resumed Claude session repeats nothing.
      const followUps = requestsOf(models.heard, "B").filter((h) =>
        h.body.includes("MSG-B-2")
      );
      expect(followUps.length).toBeGreaterThan(0);
      expect(followUps.some((r) => r.body.includes(CLAUDE_REPLACES))).toBe(
        false
      );
    },
    240_000
  );
}

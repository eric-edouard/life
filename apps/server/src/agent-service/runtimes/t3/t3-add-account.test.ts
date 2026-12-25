import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { z } from "zod";

import { AgentChoices } from "../../../agent-service-reads/agent-choices";
import { builtInOf } from "../../../agent-service-reads/agent-service-read";
import { memoryCodexHome } from "../../../core/codex-login";
import { AGENT_CHOICES } from "../../../core/paths";
import { embeddedT3Dir } from "../../../core/platform";
import { agentEnvOf, guardToolHooksOf } from "../send-guard-env";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import type { ProviderRow } from "./t3-provider-setup-view";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// Another account, end to end: the real embedded T3 server a build made (`LIFE_EMBEDDED_T3_DIR`, with Life's patch 0007)
// and the real Codex, on a made-up home in a scratch folder. Setup's "Add another account" asks T3 for a second instance
// of the Codex one; T3 builds it from its driver's defaults, its sign-in in a home of its own. Once that account signs in
// (a made-up API key), both are in the owner's agent choices and pass the turn's check. The server gets the agents'
// environment as Life gives it (`agentEnvOf`), so Codex runs where Life says: the first account in Life's home, its
// sign-in terminal included, and the added one in its own, whatever `CODEX_HOME` the server itself was given. A Codex
// wrapper records each process's home; a made-up model endpoint records whose key a turn carried. Skipped where a
// built server or Codex is missing (the hosted runners).

const CODEX = Bun.which("codex");
const BUILT = embeddedT3Dir();
const GUARD = join(import.meta.dir, "..", "send-guard-hook.ts");
const dir = mkdtempSync(join(tmpdir(), "life-t3-add-account-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

const freePort = () => {
  const s = Bun.serve({ fetch: () => new Response(), port: 0 });
  const { port } = s;
  void s.stop(true);
  return port;
};

const Settings = z.object({
  providerInstances: z.record(
    z.string(),
    z.looseObject({
      config: z
        .looseObject({ shadowHomePath: z.string().optional() })
        .optional(),
    })
  ),
});

test.skipIf(!(BUILT !== undefined && CODEX !== null))(
  "Add another account: T3 makes a second Codex instance with its own sign-in; both are listed and selectable",
  async () => {
    const base = join(dir, "t3");
    // Life's own Codex home (the test run's, never a real one): it holds the first account, and every added one
    // shares it.
    const codexHome = memoryCodexHome;
    expect(codexHome).toContain("life-tests-");
    mkdirSync(codexHome, { recursive: true });
    const keys: string[] = [];
    const model = Bun.serve({
      fetch: (request) => {
        keys.push(request.headers.get("authorization") ?? "");
        return new Response("made up", { status: 400 });
      },
      port: 0,
    });
    writeFileSync(
      join(codexHome, "config.toml"),
      `model = "gpt-fake"\nopenai_base_url = "http://127.0.0.1:${model.port}/v1"\n`
    );
    // His own Codex home, which nothing may run on.
    const userHome = join(base, "his-home");
    const hisCodexHome = join(userHome, ".codex");
    mkdirSync(hisCodexHome, { recursive: true });
    writeFileSync(join(hisCodexHome, "AGENTS.md"), "made up\n");
    const homes = join(dir, "codex-homes");
    writeFileSync(homes, "");
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    // No proxy answers, so a sign-in the test starts reaches no one.
    writeFileSync(
      join(bin, "codex"),
      `#!/bin/sh\necho "$CODEX_HOME" >> '${homes}'\nHTTPS_PROXY=http://127.0.0.1:9 exec '${CODEX}' "$@"\n`
    );
    chmodSync(join(bin, "codex"), 0o755);
    const firstKey = JSON.stringify({ OPENAI_API_KEY: "sk-made-up-first" });
    writeFileSync(join(codexHome, "auth.json"), firstKey);
    mkdirSync(join(base, "userdata"), { recursive: true });
    const userSettings = join(base, "userdata", "settings.json");
    writeFileSync(
      userSettings,
      JSON.stringify({
        providerInstances: {
          // As T3's default instance: Codex on T3's PATH, naming no home of its own.
          codex: { driver: "codex", enabled: true },
        },
      })
    );
    let server: Awaited<ReturnType<typeof startT3Server>> | undefined;
    let endpoint: Parameters<typeof t3ClientOf>[0] | undefined;
    const runtimes = t3RuntimesOf({
      ...REAL_T3_RUNTIME_DEPS,
      clientOf: (at) => {
        endpoint = at;
        return t3ClientOf(at, REAL_T3_CLIENT_DEPS);
      },
      holdTurnSession: () => true,
      keepTurnPlan: () => undefined,
      prepare: () =>
        Promise.resolve({ mcpServers: {}, toolHooks: guardToolHooksOf(GUARD) }),
      start: async (settings) => {
        server = await startT3Server(REAL_T3_SERVER_DEPS, {
          base,
          env: {
            ...agentEnvOf(),
            HOME: userHome,
            PATH: [bin, join(CODEX ?? "", ".."), "/usr/bin", "/bin"].join(
              delimiter
            ),
            SHELL: "/bin/sh",
          },
          files: embeddedT3FilesOf(BUILT ?? ""),
          port: freePort(),
          settings,
        });
        return server;
      },
    });
    try {
      const rowsOf = async (
        ask: Parameters<typeof runtimes.providerSetup>[0]
      ) => {
        const result = await runtimes.providerSetup(ask);
        if (!Array.isArray(result)) {
          throw new TypeError("expected provider rows");
        }
        return result;
      };
      /** The `CODEX_HOME` a terminal of `instanceId` gets: where `codex login` typed there signs in. */
      const terminalHomeOf = async (instanceId: string) => {
        if (endpoint === undefined) {
          throw new TypeError("no server");
        }
        const client = t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS);
        const out = join(dir, `terminal-${instanceId}`);
        const ids = { terminalId: "term-1", threadId: `login-${instanceId}` };
        await client.rpc("terminal.open", {
          ...ids,
          cols: 80,
          cwd: dir,
          providerInstanceId: instanceId,
          rows: 24,
        });
        // A shell drops what is typed before it is up.
        await Bun.sleep(3000);
        await client.rpc("terminal.write", {
          ...ids,
          data: `echo "home=$CODEX_HOME" > '${out}'\r`,
        });
        for (let i = 0; i < 120 && !existsSync(out); i++) {
          await Bun.sleep(250);
        }
        await Bun.sleep(100);
        return readFileSync(out, "utf8").trim();
      };
      /** Waits for a turn on `instanceId` to reach the model with `key`; every key seen meanwhile. */
      const turnKeysOf = async (instanceId: string, key: string) => {
        keys.length = 0;
        await runtimes.runtime(instanceId).start(
          {
            agentToolConnection: {
              key: `permanent-${instanceId}`,
              url: "http://127.0.0.1:1/mcp",
            },
            folder: dir,
            id: `agt_${instanceId}`,
            inForce: "Made-up priority.",
            isMainSession: false,
            power: "full",
            rules: "Made-up brief.",
            selection: { instanceId, model: null },
            title: "Made-up agent",
          },
          "made-up ask"
        );
        for (let i = 0; i < 120 && !keys.includes(key); i++) {
          await Bun.sleep(250);
        }
        return [...new Set(keys)];
      };
      /** T3's rows once `isDone` holds of them: T3 probes an instance after it lists it. */
      const listedOnce = async (isDone: (rows: ProviderRow[]) => boolean) => {
        for (let i = 0; i < 120; i++) {
          const rows = await rowsOf({ op: "list" });
          if (isDone(rows)) {
            return rows;
          }
          await Bun.sleep(500);
        }
        return await rowsOf({ op: "list" });
      };
      const before = await listedOnce((rows) =>
        rows.some((r) => r.instanceId === "codex" && r.ready)
      );
      expect(before.find((r) => r.instanceId === "codex")).toMatchObject({
        canAddAccount: true,
        canRemove: false,
        signedIn: true,
      });
      expect(await terminalHomeOf("codex")).toBe(`home=${codexHome}`);

      await rowsOf({ instanceId: "codex", op: "add-account" });
      // T3 starts the new instance once its settings hold it, then lists it.
      const after = await listedOnce((rows) =>
        rows.some(
          (r) =>
            !before.some((b) => b.instanceId === r.instanceId) && r.canSignIn
        )
      );
      const added = after.find(
        (r) => !before.some((b) => b.instanceId === r.instanceId)
      );
      expect(added).toMatchObject({
        // Offered again once this one is in use.
        canAddAccount: false,
        canRemove: true,
        canSignIn: true,
        enabled: true,
        label: "Codex 2",
        signedIn: false,
      });
      const id = added?.instanceId ?? "";
      expect(id).toMatch(/^codex_[0-9a-f]{12}$/u);

      // Its sign-in is its own: a home under T3's state, beside the shared one, which keeps the first account's.
      const stored = Settings.parse(
        JSON.parse(readFileSync(userSettings, "utf8"))
      ).providerInstances[id];
      const accountHome = stored?.config?.shadowHomePath ?? "";
      expect(accountHome.startsWith(base)).toBe(true);
      expect(realpathSync(join(accountHome, "config.toml"))).toBe(
        realpathSync(join(codexHome, "config.toml"))
      );
      expect(existsSync(join(accountHome, "auth.json"))).toBe(false);
      // He signs it in (here a made-up key in its own home); the first account's sign-in is untouched.
      writeFileSync(
        join(accountHome, "auth.json"),
        JSON.stringify({ OPENAI_API_KEY: "sk-made-up-second" })
      );
      await rowsOf({ instanceId: id, op: "enable" });
      const signedIn = await listedOnce((rows) =>
        rows.some((r) => r.instanceId === id && r.signedIn)
      );
      // The picker follows the change (as after his tap), now that T3 lists it signed in.
      await runtimes.refreshChoices();
      expect(readFileSync(join(codexHome, "auth.json"), "utf8")).toBe(firstKey);
      expect(
        signedIn
          .filter((r) => r.instanceId === "codex" || r.instanceId === id)
          .map((r) => [r.instanceId, r.signedIn])
      ).toEqual([
        ["codex", true],
        [id, true],
      ]);

      // Both in the owner's agent choices, and both pass a turn's check.
      const choices = AgentChoices.parse(
        JSON.parse(readFileSync(AGENT_CHOICES, "utf8"))
      );
      expect(
        choices.instances.map((i) => [i.instanceId, i.label, i.driver])
      ).toEqual([
        ["codex", "Codex", "codex"],
        [id, "Codex 2", "codex"],
      ]);
      // Added accounts share their provider's built-in default (keyed by driver).
      expect(builtInOf(id, choices)).toMatchObject({
        driver: "codex",
        instanceId: id,
        modelId: "gpt-6.3-astra",
        options: [{ id: "reasoningEffort", value: "medium" }],
      });
      // Each account's effort is its reasoning option, as T3's catalog marks it (patch 0008).
      expect(
        choices.instances.map((i) =>
          i.models.some((m) => m.options.some((o) => o.role === "reasoning"))
        )
      ).toEqual([true, true]);
      expect(
        await Promise.all(
          ["codex", id].map((each) => runtimes.runtime(each).block())
        )
      ).toEqual([undefined, undefined]);

      // The added account's sessions, sign-in terminal, sign-in and sign-out run in its own home, not the inherited one.
      const [first, second] = [
        "Bearer sk-made-up-first",
        "Bearer sk-made-up-second",
      ];
      expect(await turnKeysOf(id, second)).toEqual([second]);
      // The added account's turn may still be retrying beside this one.
      expect(await turnKeysOf("codex", first)).toContain(first);
      expect(await terminalHomeOf(id)).toBe(`home=${accountHome}`);
      await rowsOf({ instanceId: "codex", op: "disable" });
      await Bun.sleep(2000);
      writeFileSync(homes, "");
      await rowsOf({ instanceId: id, op: "sign-out" });
      expect(existsSync(join(accountHome, "auth.json"))).toBe(false);
      expect(readFileSync(join(codexHome, "auth.json"), "utf8")).toBe(firstKey);
      // Sign-out ran Codex there; only what the sign-in starts is counted from here.
      expect(readFileSync(homes, "utf8")).toContain(accountHome);
      writeFileSync(homes, "");
      // A sign-in answers with its step, not the rows; the server's stop ends it.
      await runtimes.providerSetup({ instanceId: id, op: "sign-in" });
      for (let i = 0; i < 120 && readFileSync(homes, "utf8") === ""; i++) {
        await Bun.sleep(250);
      }
      expect([
        ...new Set(readFileSync(homes, "utf8").trim().split("\n")),
      ]).toEqual([accountHome]);
      expect(existsSync(join(hisCodexHome, "auth.json"))).toBe(false);
      await rowsOf({ instanceId: "codex", op: "enable" });

      // Removing the added account drops it from T3 and from the owner's choices.
      await rowsOf({ instanceId: id, op: "remove-account" });
      const afterRemove = await listedOnce((rows) =>
        rows.every((r) => r.instanceId !== id)
      );
      expect(afterRemove.some((r) => r.instanceId === id)).toBe(false);
      await runtimes.refreshChoices();
      const afterChoices = AgentChoices.parse(
        JSON.parse(readFileSync(AGENT_CHOICES, "utf8"))
      );
      expect(afterChoices.instances.map((i) => i.instanceId)).toEqual([
        "codex",
      ]);
    } finally {
      void model.stop(true);
      await server?.stop();
    }
  },
  180_000
);

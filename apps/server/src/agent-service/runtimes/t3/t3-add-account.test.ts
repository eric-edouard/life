import { afterAll, expect, test } from "bun:test";
import {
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
import { AGENT_CHOICES } from "../../../core/paths";
import { embeddedT3Dir } from "../../../core/platform";
import { guardToolHooksOf } from "../send-guard-env";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import type { ProviderRow } from "./t3-provider-setup";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// Another account, end to end: the real embedded T3 server a build made (`LIFE_EMBEDDED_T3_DIR`, with Life's patch 0007)
// and the real Codex, on a made-up home in a scratch folder. Setup's "Add another account" asks T3 for a second instance
// of the Codex one; T3 builds it from its driver's defaults, its sign-in in a home of its own. Once that account signs in
// (a made-up API key), both are in the owner's agent choices and pass the turn's check. Skipped where a built server or
// Codex is missing (the hosted runners).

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
    // Life's own Codex home, outside T3's HOME: it holds the first account, and every added one shares it.
    const codexHome = join(base, "life-codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(
      join(codexHome, "config.toml"),
      'model = "gpt-fake"\nopenai_base_url = "http://127.0.0.1:9/v1"\n'
    );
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
    const runtimes = t3RuntimesOf({
      ...REAL_T3_RUNTIME_DEPS,
      clientOf: (endpoint) => t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS),
      prepare: () =>
        Promise.resolve({ mcpServers: {}, toolHooks: guardToolHooksOf(GUARD) }),
      start: async (settings) => {
        server = await startT3Server(REAL_T3_SERVER_DEPS, {
          base,
          env: {
            BUN_BE_BUN: "1",
            LIFE_CODEX_PRIMARY_HOME: codexHome,
            PATH: [join(CODEX ?? "", ".."), "/usr/bin", "/bin"].join(delimiter),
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
      await server?.stop();
    }
  },
  180_000
);

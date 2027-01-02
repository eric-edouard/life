import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import * as agentChoices from "../../agent-service-reads/agent-choices";
import { clock, MIN } from "../../core/clock";
import * as secret from "../../core/secret";
import {
  SETTINGS,
  Settings,
  setSettings,
  settings,
  writeSettings,
} from "../../core/settings";
import {
  settingDefinitionOf,
  settingsWithOf,
  settingValueOf,
} from "../../wire/settings/setting-definitions";
import { CHANGE_SETTING } from "../http/tools/setting-tools";
import type { WriteCaller } from "../http/tools/shared-write";
import { checkIsolatedRuntimeAssets } from "../platform/isolated-runtime-assets";
import { readSettingsView } from "../setup/settings-view";
import { isolatedPreflightDeps } from "./isolated-access-preflight";
import { changeSettingOf } from "./settings-gate";

const PI_MODEL = "openrouter/deepseek/deepseek-v4-flash-0826";
const BARE_PI_MODEL = "deepseek/deepseek-v4-flash-0826";
const ALT_PI_MODEL = "openrouter/anthropic/claude-sonnet-4.5";
const BARE_ALT_PI_MODEL = "anthropic/claude-sonnet-4.5";

let savedSettingsRaw: string;
const spies: { mockRestore: () => void }[] = [];
const tempDirs: string[] = [];

const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-agent-access-"));
  tempDirs.push(dir);
  return dir;
};

const writeFileDeep = (path: string, content = "ok", mode?: number) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
  if (mode !== undefined) chmodSync(path, mode);
};

const makeDisposableLayout = (windows: boolean) => {
  const root = makeTempDir();
  writeFileDeep(
    join(root, "bin", windows ? "node.exe" : "node"),
    "#!/bin/sh\n",
    0o755
  );
  writeFileDeep(join(root, "isolated-pi", windows ? "windows.mjs" : "mac.mjs"));
  writeFileDeep(join(root, "isolated-pi", "extension.mjs"));
  writeFileDeep(join(root, "isolated-pi", "transport.mjs"));
  writeFileDeep(
    join(
      root,
      "isolated-pi",
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "package.json"
    ),
    "{}"
  );
  writeFileDeep(
    join(
      root,
      "isolated-pi",
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "dist",
      "bundle",
      "cli.js"
    )
  );
  writeFileDeep(
    join(root, "isolated-pi", "node_modules", "jiti", "package.json"),
    "{}"
  );
  writeFileDeep(join(root, "isolated-pi", "node_modules", "jiti", "LICENSE"));
  if (windows) {
    writeFileDeep(join(root, "isolated-pi", "supervisor.exe"));
  }
  const sandboxExec = join(root, "sandbox-exec");
  writeFileDeep(sandboxExec, "#!/bin/sh\n", 0o755);
  return { root, sandboxExec };
};

const freshPiCatalog = (
  at = clock().toISOString(),
  models = [
    { id: PI_MODEL, name: "DeepSeek Flash", options: [] },
    { id: ALT_PI_MODEL, name: "Sonnet", options: [] },
  ]
) => ({
  at,
  instances: [
    {
      driver: "pi",
      instanceId: "pi",
      label: "OpenRouter",
      models,
    },
    {
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      label: "Claude",
      models: [{ id: "claude-sonnet-4-5", name: "Sonnet", options: [] }],
    },
  ],
});

const readyPiSettings = () => {
  writeSettings(
    SETTINGS,
    Settings.parse({
      agentService: {
        defaultSelection: { instanceId: "pi", model: PI_MODEL },
      },
      engine: "openrouter",
      sources: [],
    })
  );
};

const callerOf = (
  overrides: Partial<WriteCaller> & {
    isHisPhone?: boolean;
    isMacApp?: boolean;
  } = {}
): WriteCaller => ({
  acted: () => {},
  agentNameOf: () => "Agent",
  askedVia: { via: "connector", why: "test" },
  askLifeRefOf: () => undefined,
  byOf: () => ({ clientId: "test" }),
  can: {
    actsOnHisTurnOnly: false,
    isHisRead: true,
    requiresSaid: false,
    word: "his",
    writesQuietLine: false,
  },
  hisWords: (s) => s ?? "",
  hisWordsEntryOf: () => undefined,
  isMainSession: () => false,
  isSpoken: () => false,
  needsTapConfirm: false,
  ownsFaceIdRequest: () => false,
  reader: { kind: "owner" },
  report: () => {},
  server: { mode: "connector" },
  submitFaceIdRequest: () => Promise.resolve({ id: "test" }),
  submitRequestForOwner: (_ask, _mail, id) => Promise.resolve({ id }),
  ...overrides,
});

beforeEach(() => {
  savedSettingsRaw = readFileSync(SETTINGS, "utf8");
});

afterEach(() => {
  for (const s of spies.splice(0)) s.mockRestore();
  writeFileSync(SETTINGS, savedSettingsRaw, "utf8");
  for (const d of tempDirs.splice(0))
    rmSync(d, { force: true, recursive: true });
});

describe("D06a agentAccess schema, wire row, and downgrade safety", () => {
  test("defaults to full when absent, stores isolated, and deletes key on full or reset", () => {
    const def = settingDefinitionOf("agentAccess");
    if (!def) throw new Error("missing definition");
    expect(def).toBeDefined();
    expect(def.label).toBe("Access for new agent work");
    expect(def.default).toBe("full");
    expect(def.rules).toEqual([]);
    expect(def.choices).toEqual([
      { label: "Full Access", value: "full" },
      { label: "Ask me first", value: "ask" },
      { label: "Isolated", value: "isolated" },
    ]);

    expect(settingValueOf(def, {})).toBe("full");
    const ask = settingsWithOf({}, def, "ask");
    expect(ask).toEqual({ agentAccess: "ask" });
    expect(settingValueOf(def, ask)).toBe("ask");

    const isolated = settingsWithOf({}, def, "isolated");
    expect(isolated).toEqual({ agentAccess: "isolated" });
    expect(settingValueOf(def, isolated)).toBe("isolated");

    const backToFull = settingsWithOf(isolated, def, "full");
    expect("agentAccess" in backToFull).toBe(false);
    expect(backToFull).toEqual({});

    const reset = settingsWithOf(isolated, def, null);
    expect("agentAccess" in reset).toBe(false);
    expect(reset).toEqual({});
  });

  test("strict schema blocks older host on isolated settings and accepts reverted full settings", () => {
    const olderHostSchema = z
      .object({
        engine: z.enum(["claude", "codex", "openrouter"]).optional(),
      })
      .strict();

    const isolatedJson = { agentAccess: "isolated", engine: "openrouter" };
    expect(Settings.safeParse(isolatedJson).success).toBe(true);
    expect(olderHostSchema.safeParse(isolatedJson).success).toBe(false);

    const def = settingDefinitionOf("agentAccess");
    if (!def) throw new Error("missing definition");
    const reverted = settingsWithOf(isolatedJson, def, "full");
    expect("agentAccess" in reverted).toBe(false);
    expect(olderHostSchema.safeParse(reverted).success).toBe(true);

    // Malformed values rejected.
    expect(Settings.safeParse({ agentAccess: "partial" }).success).toBe(false);
    expect(Settings.safeParse({ agentAccess: true }).success).toBe(false);
  });

  test("wire row exposes info.effect mode descriptions and overlayRowOf recovery/limitation caption", async () => {
    const view = await readSettingsView({ key: "agentAccess" });
    expect(view.settings).toHaveLength(1);
    const row = view.settings[0];
    if (!row) throw new Error("missing row");
    expect(row.key).toBe("agentAccess");
    expect(row.label).toBe("Access for new agent work");
    expect(row.rules).toBeUndefined();
    expect(row.info.effect).toContain("Full Access");
    expect(row.info.effect).toContain("Ask me first");
    expect(row.info.effect).toContain("Isolated");
    expect(row.caption).toContain("new work only");
    expect(row.caption).toContain("another computer");
    expect(row.caption).toContain("Stop");
    expect(row.caption).toContain("OpenRouter");
    expect(row.caption).toContain("project override");
  });
});

describe("D06a owner-only enforcement and bulk/retention rejection", () => {
  const stubReadyIsolated = () => {
    readyPiSettings();
    spies.push(
      spyOn(secret, "readOpenRouterKey").mockReturnValue("sk-or-test"),
      spyOn(agentChoices, "readAgentChoices").mockReturnValue(freshPiCatalog()),
      spyOn(isolatedPreflightDeps, "checkAssets").mockResolvedValue({
        ok: true,
      }),
      spyOn(isolatedPreflightDeps, "readIsolatedModel").mockResolvedValue({
        isCurrent: () => true,
      })
    );
  };

  test("allows paired phone tap and paired Mac tap in both directions and reset", async () => {
    stubReadyIsolated();
    const phone = callerOf({ isHisPhone: true });
    const mac = callerOf({ isMacApp: true });

    const toIso = await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: "isolated" }] },
      phone
    );
    expect(toIso).toEqual([
      { default: "full", key: "agentAccess", value: "isolated" },
    ]);
    expect(settings().agentAccess).toBe("isolated");

    // No-op retry while isolated.
    await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: "isolated" }] },
      mac
    );
    expect(settings().agentAccess).toBe("isolated");

    // Back to full via Mac tap deletes key from settings.json.
    await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: "full" }] },
      mac
    );
    const rawAfterFull = Settings.parse(
      JSON.parse(readFileSync(SETTINGS, "utf8"))
    );
    expect("agentAccess" in rawAfterFull).toBe(false);

    // Back to isolated, then null reset deletes key.
    await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: "isolated" }] },
      mac
    );
    await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: null }] },
      phone
    );
    const rawAfterReset = Settings.parse(
      JSON.parse(readFileSync(SETTINGS, "utf8"))
    );
    expect("agentAccess" in rawAfterReset).toBe(false);
  });

  test("rejects agent, assistant, spoken, typed, CLI, setup, overview, bulk mixed, and retention edits", async () => {
    stubReadyIsolated();
    // Assistant / non-owner connector with said
    await expect(
      CHANGE_SETTING.run(
        {
          changes: [{ key: "agentAccess", value: "isolated" }],
          said: "turn on isolated",
        },
        callerOf({ isHisPhone: false, isMacApp: false })
      )
    ).rejects.toThrow(/phone or Mac/i);

    // Phone caller with said (typed/spoken words, not direct tap)
    await expect(
      CHANGE_SETTING.run(
        {
          changes: [{ key: "agentAccess", value: "isolated" }],
          said: "turn on isolated",
        },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/phone or Mac/i);

    // Direct changeSettingOf from CLI / overview / agent (no isPairedOwnerTap)
    for (const from of ["tap", "typed", "spoken", "agent"] as const) {
      await expect(
        changeSettingOf(
          [{ key: "agentAccess", value: "isolated" }],
          "test",
          from,
          { by: "tap" }
        )
      ).rejects.toThrow(/phone or Mac/i);
      await expect(
        changeSettingOf([{ key: "agentAccess", value: "ask" }], "test", from, {
          by: "tap",
        })
      ).rejects.toThrow(/phone or Mac/i);
      await expect(
        changeSettingOf([{ key: "agentAccess", value: "full" }], "test", from, {
          by: "tap",
        })
      ).rejects.toThrow(/phone or Mac/i);
      await expect(
        changeSettingOf([{ key: "agentAccess", value: null }], "test", from, {
          by: "tap",
        })
      ).rejects.toThrow(/phone or Mac/i);
    }

    // Setup may choose full or ask (even bundled with initial settings), never isolated, reset, or duplicate agentAccess entries.
    await expect(
      changeSettingOf(
        [
          { key: "agentAccess", value: "ask" },
          { key: "agentAccess", value: "isolated" },
        ],
        "test",
        "setup",
        { by: "tap" }
      )
    ).rejects.toThrow(/phone or Mac/i);
    await expect(
      changeSettingOf(
        [{ key: "agentAccess", value: "isolated" }],
        "test",
        "setup",
        { by: "tap" }
      )
    ).rejects.toThrow(/phone or Mac/i);
    await expect(
      changeSettingOf([{ key: "agentAccess", value: null }], "test", "setup", {
        by: "tap",
      })
    ).rejects.toThrow(/phone or Mac/i);
    await changeSettingOf(
      [
        { key: "agentAccess", value: "ask" },
        { key: "phone.haptics", value: false },
      ],
      "setup",
      "setup",
      { by: "tap" }
    );
    expect(settings().agentAccess).toBe("ask");
    await changeSettingOf(
      [{ key: "agentAccess", value: "full" }],
      "setup",
      "setup",
      { by: "tap" }
    );
    expect(settings().agentAccess).toBeUndefined();

    // Bulk mixed change (built-in + built-in)
    await expect(
      CHANGE_SETTING.run(
        {
          changes: [
            { key: "agentAccess", value: "isolated" },
            { key: "phone.haptics", value: false },
          ],
        },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/on its own/i);

    // Bulk mixed change with plugin key rejected before splitting plugin writes
    await expect(
      CHANGE_SETTING.run(
        {
          changes: [
            { key: "agentAccess", value: "isolated" },
            { key: "plugin.demo.enabled", value: true },
          ],
        },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/on its own/i);

    // Retention edit combined with agentAccess
    await expect(
      CHANGE_SETTING.run(
        {
          acceptsRetention: BARE_PI_MODEL,
          changes: [{ key: "agentAccess", value: "isolated" }],
        },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/retention|Settings/i);

    // Malformed value via paired owner tap
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "partial" }] },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/Not done/i);
  });
});

describe("D06a preflight, readIsolatedModel, and stale-write lock", () => {
  test("strips openrouter/ prefix and verifies both default agents and Ask Life selections", async () => {
    writeSettings(
      SETTINGS,
      Settings.parse({
        agentService: {
          defaultSelection: { instanceId: "pi", model: PI_MODEL },
          roleSelections: {
            main: { instanceId: "pi", model: ALT_PI_MODEL },
          },
        },
        engine: "openrouter",
        sources: [],
      })
    );
    spies.push(
      spyOn(secret, "readOpenRouterKey").mockReturnValue("sk-or-test"),
      spyOn(agentChoices, "readAgentChoices").mockReturnValue(freshPiCatalog()),
      spyOn(isolatedPreflightDeps, "checkAssets").mockResolvedValue({
        ok: true,
      })
    );
    const seenModels: string[] = [];
    spies.push(
      spyOn(isolatedPreflightDeps, "readIsolatedModel").mockImplementation(
        (model) => {
          seenModels.push(model);
          return Promise.resolve({ isCurrent: () => true });
        }
      )
    );

    await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: "isolated" }] },
      callerOf({ isHisPhone: true })
    );
    expect(seenModels.toSorted()).toEqual(
      [BARE_ALT_PI_MODEL, BARE_PI_MODEL].toSorted()
    );
    expect(settings().agentAccess).toBe("isolated");
  });

  test("refuses Isolated when service off, key missing, catalog stale, non-Pi default/main, or unsupported model", async () => {
    const phone = callerOf({ isHisPhone: true });
    spies.push(
      spyOn(isolatedPreflightDeps, "checkAssets").mockResolvedValue({
        ok: true,
      })
    );
    const readIso = spyOn(
      isolatedPreflightDeps,
      "readIsolatedModel"
    ).mockResolvedValue({ isCurrent: () => true });
    spies.push(readIso);
    const keySpy = spyOn(secret, "readOpenRouterKey").mockReturnValue(
      "sk-or-test"
    );
    spies.push(keySpy);
    const choicesSpy = spyOn(agentChoices, "readAgentChoices").mockReturnValue(
      freshPiCatalog()
    );
    spies.push(choicesSpy);

    // 1. Service off
    writeSettings(
      SETTINGS,
      Settings.parse({ agentService: { off: true }, sources: [] })
    );
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        phone
      )
    ).rejects.toThrow(/Run agents/i);

    // 2. Key missing
    readyPiSettings();
    keySpy.mockReturnValue(undefined);
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        phone
      )
    ).rejects.toThrow(/Connect OpenRouter/i);
    keySpy.mockReturnValue("sk-or-test");

    // 3. Catalog older than 1 minute
    const staleAt = new Date(clock().getTime() - MIN - 1000).toISOString();
    choicesSpy.mockReturnValue(freshPiCatalog(staleAt));
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        phone
      )
    ).rejects.toThrow(/not up to date/i);
    choicesSpy.mockReturnValue(freshPiCatalog());

    // 4. Ask Life (main) on non-Pi instance
    writeSettings(
      SETTINGS,
      Settings.parse({
        agentService: {
          defaultSelection: { instanceId: "pi", model: PI_MODEL },
          roleSelections: {
            main: { instanceId: "claudeAgent", model: "claude-sonnet-4-5" },
          },
        },
        sources: [],
      })
    );
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        phone
      )
    ).rejects.toThrow(/Ask Life must use a signed-in OpenRouter/i);

    // 5. Unsupported model from readIsolatedModel
    readyPiSettings();
    readIso.mockResolvedValue(undefined);
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        phone
      )
    ).rejects.toThrow(/not supported for Isolated/i);
    expect(settings().agentAccess).toBeUndefined();
  });

  test("returning to Full Access skips Pi, catalog, key, and asset checks", async () => {
    writeSettings(
      SETTINGS,
      Settings.parse({
        agentAccess: "isolated",
        agentService: { off: true },
        sources: [],
      })
    );
    spies.push(
      spyOn(secret, "readOpenRouterKey").mockReturnValue(undefined),
      spyOn(agentChoices, "readAgentChoices").mockReturnValue(undefined)
    );
    const assetSpy = spyOn(
      isolatedPreflightDeps,
      "checkAssets"
    ).mockResolvedValue({ missing: "embeddedT3Dir", ok: false });
    const modelSpy = spyOn(
      isolatedPreflightDeps,
      "readIsolatedModel"
    ).mockResolvedValue(undefined);
    spies.push(assetSpy, modelSpy);

    await CHANGE_SETTING.run(
      { changes: [{ key: "agentAccess", value: "full" }] },
      callerOf({ isHisPhone: true })
    );
    expect(settings().agentAccess).toBeUndefined();
    expect(assetSpy).not.toHaveBeenCalled();
    expect(modelSpy).not.toHaveBeenCalled();
  });

  test("rejects stale writes under setSettings lock when settings, route, or key change during preflight", async () => {
    readyPiSettings();
    const keySpy = spyOn(secret, "readOpenRouterKey").mockReturnValue(
      "sk-or-test"
    );
    spies.push(
      keySpy,
      spyOn(agentChoices, "readAgentChoices").mockReturnValue(freshPiCatalog()),
      spyOn(isolatedPreflightDeps, "checkAssets").mockResolvedValue({
        ok: true,
      })
    );

    // Case A: settings mutated on disk during async readIsolatedModel
    const readIso = spyOn(
      isolatedPreflightDeps,
      "readIsolatedModel"
    ).mockImplementation(() => {
      setSettings({ updateChecks: false });
      return Promise.resolve({ isCurrent: () => true });
    });
    spies.push(readIso);

    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/Settings changed while checking/i);
    expect(settings().agentAccess).toBeUndefined();

    // Case B: route.isCurrent() flips to false after initial preflight check, before lock recheck
    readyPiSettings();
    let calls = 0;
    readIso.mockResolvedValue({
      isCurrent: () => {
        calls += 1;
        return calls === 1;
      },
    });
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/model route changed/i);
    expect(settings().agentAccess).toBeUndefined();

    // Case C: OpenRouter key disappears during async preflight
    readyPiSettings();
    readIso.mockImplementation(() => {
      keySpy.mockReturnValue(undefined);
      return Promise.resolve({ isCurrent: () => true });
    });
    await expect(
      CHANGE_SETTING.run(
        { changes: [{ key: "agentAccess", value: "isolated" }] },
        callerOf({ isHisPhone: true })
      )
    ).rejects.toThrow(/credentials changed/i);
    expect(settings().agentAccess).toBeUndefined();
  });
});

describe("D06a checkIsolatedRuntimeAssets with disposable layouts", () => {
  test("passes on complete macOS and Windows disposable layouts", async () => {
    const mac = makeDisposableLayout(false);
    expect(
      await checkIsolatedRuntimeAssets({
        dir: mac.root,
        sandboxExecPath: mac.sandboxExec,
        windows: false,
      })
    ).toEqual({ ok: true });

    const win = makeDisposableLayout(true);
    expect(
      await checkIsolatedRuntimeAssets({ dir: win.root, windows: true })
    ).toEqual({ ok: true });
  });

  test("fails when embeddedT3Dir is absent, a required asset is missing, or an asset is a symlink", async () => {
    expect(await checkIsolatedRuntimeAssets({ dir: undefined })).toEqual({
      missing: "embeddedT3Dir",
      ok: false,
    });

    // Missing supervisor.exe on Windows
    const win = makeDisposableLayout(true);
    rmSync(join(win.root, "isolated-pi", "supervisor.exe"));
    expect(
      await checkIsolatedRuntimeAssets({ dir: win.root, windows: true })
    ).toEqual({ missing: "isolated-pi/supervisor.exe", ok: false });

    // Missing sandbox-exec on macOS
    const mac = makeDisposableLayout(false);
    rmSync(mac.sandboxExec);
    expect(
      await checkIsolatedRuntimeAssets({
        dir: mac.root,
        sandboxExecPath: mac.sandboxExec,
        windows: false,
      })
    ).toEqual({ missing: mac.sandboxExec, ok: false });

    // Missing Pi bundle cli.js
    const mac2 = makeDisposableLayout(false);
    rmSync(
      join(
        mac2.root,
        "isolated-pi",
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
        "dist",
        "bundle",
        "cli.js"
      )
    );
    expect(
      await checkIsolatedRuntimeAssets({
        dir: mac2.root,
        sandboxExecPath: mac2.sandboxExec,
        windows: false,
      })
    ).toEqual({
      missing:
        "isolated-pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      ok: false,
    });

    // Symlink in place of transport.mjs rejected
    const mac3 = makeDisposableLayout(false);
    const transport = join(mac3.root, "isolated-pi", "transport.mjs");
    const target = join(mac3.root, "other.mjs");
    writeFileDeep(target, "export {};\n");
    rmSync(transport);
    symlinkSync(target, transport);
    expect(
      await checkIsolatedRuntimeAssets({
        dir: mac3.root,
        sandboxExecPath: mac3.sandboxExec,
        windows: false,
      })
    ).toEqual({ missing: "isolated-pi/transport.mjs", ok: false });
  });
});

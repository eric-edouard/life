import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PluginSettingField } from "./contract";
import { PluginManifest, PluginSettingFieldSchema } from "./contract";
import {
  listPluginSettingRows,
  listSettingsPlugins,
  pluginSettingsPath,
  preparePluginSettingChange,
  readPluginAllowedChats,
  readPluginSettings,
  writePluginSetting,
} from "./plugin-settings";
import { setPluginEnabled, setPluginPendingApproval } from "./plugin-state";

const createdDirs: string[] = [];

function makeTempDir(prefix = "life-plugin-settings-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

const SAMPLE_FIELDS: PluginSettingField[] = [
  {
    caption: "Enable background sync.",
    default: true,
    key: "autoSync",
    label: "Auto sync",
    type: "boolean",
  },
  {
    default: 10,
    key: "maxItems",
    label: "Max items",
    type: "number",
  },
  {
    default: "fast",
    key: "mode",
    label: "Mode",
    type: "choice",
    choices: ["fast", "thorough"],
  },
  {
    key: "endpoint",
    label: "Endpoint",
    type: "string",
  },
];

afterEach(() => {
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("PluginSettingFieldSchema & manifest validation", () => {
  test("rejects reserved keys, missing choices, mismatched default, and duplicate keys", () => {
    expect(
      PluginSettingFieldSchema.safeParse({
        key: "__proto__",
        label: "Bad",
        type: "string",
      }).success
    ).toBe(false);
    expect(
      PluginSettingFieldSchema.safeParse({
        key: "constructor",
        label: "Bad",
        type: "string",
      }).success
    ).toBe(false);
    expect(
      PluginSettingFieldSchema.safeParse({
        key: "mode",
        label: "Mode",
        type: "choice",
      }).success
    ).toBe(false);
    expect(
      PluginSettingFieldSchema.safeParse({
        choices: ["a", "b"],
        default: "c",
        key: "mode",
        label: "Mode",
        type: "choice",
      }).success
    ).toBe(false);
    expect(
      PluginSettingFieldSchema.safeParse({
        default: "not-a-number",
        key: "count",
        label: "Count",
        type: "number",
      }).success
    ).toBe(false);
    expect(
      PluginManifest.safeParse({
        command: ["bun", "index.mjs"],
        id: "dup-settings",
        name: "Dup",
        settings: [
          { key: "foo", label: "Foo 1", type: "string" },
          { key: "foo", label: "Foo 2", type: "string" },
        ],
      }).success
    ).toBe(false);
  });
});

describe("plugin-settings read/write/reset & row projection", () => {
  test("reads defaults when missing or corrupt, writes atomically, rejects invalid types, and resets via null", () => {
    const dataRoot = makeTempDir();

    // Missing file -> defaults only.
    expect(readPluginSettings("acme", SAMPLE_FIELDS, dataRoot)).toEqual({
      autoSync: true,
      maxItems: 10,
      mode: "fast",
    });

    // Corrupt JSON -> falls back to defaults.
    const settingsFile = pluginSettingsPath("acme", dataRoot);
    mkdirSync(join(settingsFile, ".."), { recursive: true });
    writeFileSync(settingsFile, "{corrupt");
    expect(readPluginSettings("acme", SAMPLE_FIELDS, dataRoot)).toEqual({
      autoSync: true,
      maxItems: 10,
      mode: "fast",
    });

    // Write valid values.
    expect(
      writePluginSetting("acme", SAMPLE_FIELDS, "autoSync", false, dataRoot)
    ).toEqual({ after: false, before: true, default: true });
    expect(
      writePluginSetting("acme", SAMPLE_FIELDS, "maxItems", 25, dataRoot)
    ).toEqual({ after: 25, before: 10, default: 10 });
    expect(
      writePluginSetting("acme", SAMPLE_FIELDS, "mode", "thorough", dataRoot)
    ).toEqual({ after: "thorough", before: "fast", default: "fast" });
    expect(
      writePluginSetting(
        "acme",
        SAMPLE_FIELDS,
        "endpoint",
        "https://local",
        dataRoot
      )
    ).toEqual({ after: "https://local", before: null, default: null });

    expect(readPluginSettings("acme", SAMPLE_FIELDS, dataRoot)).toEqual({
      autoSync: false,
      endpoint: "https://local",
      maxItems: 25,
      mode: "thorough",
    });

    // Rejects wrong types and out-of-range choices.
    expect(() =>
      writePluginSetting("acme", SAMPLE_FIELDS, "autoSync", "yes", dataRoot)
    ).toThrow(/expects a boolean/);
    expect(() =>
      writePluginSetting("acme", SAMPLE_FIELDS, "maxItems", "10", dataRoot)
    ).toThrow(/expects a number/);
    expect(() =>
      writePluginSetting("acme", SAMPLE_FIELDS, "mode", "unknown", dataRoot)
    ).toThrow(/one of \[fast, thorough\]/);

    // Reset via null restores default / removes key.
    expect(
      writePluginSetting("acme", SAMPLE_FIELDS, "autoSync", null, dataRoot)
    ).toEqual({ after: true, before: false, default: true });
    expect(
      writePluginSetting("acme", SAMPLE_FIELDS, "endpoint", null, dataRoot)
    ).toEqual({ after: null, before: "https://local", default: null });

    expect(readPluginSettings("acme", SAMPLE_FIELDS, dataRoot)).toEqual({
      autoSync: true,
      maxItems: 25,
      mode: "thorough",
    });
  });

  test("listPluginSettingRows emits wire-compatible rows and changePluginSetting updates them", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const pluginDir = join(pluginsDir, "acme");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "acme",
        name: "Acme",
        permissions: { memoryRead: ["messages"] },
        settings: SAMPLE_FIELDS,
      })
    );
    writeFileSync(join(pluginDir, "index.mjs"), "export default {};\n");
    await setPluginEnabled("acme", true, pluginsDir);

    const rows = listPluginSettingRows(pluginsDir, dataRoot);
    expect(rows).toEqual([
      {
        caption: "tools",
        control: { kind: "switch" },
        default: false,
        info: {
          default: "false",
          effect: "Enables or disables this plugin.",
          title: "Acme",
          what: "tools",
        },
        isChanged: true,
        key: "plugin.acme._enabled",
        label: "Acme",
        rules: ["typed", "confirm"],
        section: "plugins",
        value: true,
      },
      {
        caption: "Comma-separated chat refs (blank for all chats)",
        control: { kind: "text" },
        default: null,
        info: {
          default: "all chats",
          effect:
            "Restricts message reads and message.received events to these chats.",
          title: "Acme: Allowed chats",
          what: "Comma-separated chat refs (blank for all chats)",
        },
        isChanged: false,
        key: "plugin.acme._chats",
        label: "Acme: Allowed chats",
        rules: ["typed"],
        section: "plugins",
        value: null,
      },
      {
        caption: "Enable background sync.",
        control: { kind: "switch" },
        default: true,
        info: {
          default: "true",
          effect: "Passed to the plugin on startup.",
          title: "Acme: Auto sync",
          what: "Enable background sync.",
        },
        isChanged: false,
        key: "plugin.acme.autoSync",
        label: "Acme: Auto sync",
        rules: ["typed"],
        section: "plugins",
        value: true,
      },
      {
        control: { kind: "number" },
        default: 10,
        info: {
          default: "10",
          effect: "Passed to the plugin on startup.",
          title: "Acme: Max items",
          what: "Plugin setting.",
        },
        isChanged: false,
        key: "plugin.acme.maxItems",
        label: "Acme: Max items",
        rules: ["typed"],
        section: "plugins",
        value: 10,
      },
      {
        choices: [
          { label: "fast", value: "fast" },
          { label: "thorough", value: "thorough" },
        ],
        control: { kind: "pills" },
        default: "fast",
        info: {
          default: "fast",
          effect: "Passed to the plugin on startup.",
          title: "Acme: Mode",
          what: "Plugin setting.",
        },
        isChanged: false,
        key: "plugin.acme.mode",
        label: "Acme: Mode",
        rules: ["typed"],
        section: "plugins",
        value: "fast",
      },
      {
        control: { kind: "text" },
        default: null,
        info: {
          default: "unset",
          effect: "Passed to the plugin on startup.",
          title: "Acme: Endpoint",
          what: "Plugin setting.",
        },
        isChanged: false,
        key: "plugin.acme.endpoint",
        label: "Acme: Endpoint",
        rules: ["typed"],
        section: "plugins",
        value: null,
      },
    ]);

    expect(
      await preparePluginSettingChange(
        "plugin.acme.mode",
        "thorough",
        pluginsDir,
        dataRoot
      ).commit()
    ).toEqual({
      after: "thorough",
      before: "fast",
      default: "fast",
      label: "Acme: Mode",
    });

    const updated = listPluginSettingRows(pluginsDir, dataRoot).find(
      (r) => r.key === "plugin.acme.mode"
    );
    expect(updated?.value).toBe("thorough");
    expect(updated?.isChanged).toBe(true);

    expect(() =>
      preparePluginSettingChange(
        "plugin.acme.missing",
        "x",
        pluginsDir,
        dataRoot
      )
    ).toThrow(/no setting/);
  });

  test("includes disabled and settings-less plugins, manages _enabled/_chats, and refuses enabling while pendingApproval", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();

    // Plugin with no manifest settings, disabled.
    const bareDir = join(pluginsDir, "bare");
    mkdirSync(bareDir, { recursive: true });
    writeFileSync(
      join(bareDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["events", "annotations"],
        command: ["bun", "index.mjs"],
        events: ["message.received"],
        id: "bare",
        name: "Bare Plugin",
      })
    );
    writeFileSync(join(bareDir, "index.mjs"), "export default {};\n");
    await setPluginEnabled("bare", true, pluginsDir);
    await setPluginEnabled("bare", false, pluginsDir);

    // Plugin pending approval.
    const pendingDir = join(pluginsDir, "pending-one");
    mkdirSync(pendingDir, { recursive: true });
    writeFileSync(
      join(pendingDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["actions"],
        command: ["bun", "index.mjs"],
        id: "pending-one",
        name: "Pending One",
      })
    );
    writeFileSync(join(pendingDir, "index.mjs"), "export default {};\n");
    setPluginPendingApproval(
      "pending-one",
      "req_123",
      "2026-12-26T00:00:00Z",
      pluginsDir
    );

    const rows = listPluginSettingRows(pluginsDir, dataRoot);
    const bareEnabled = rows.find((r) => r.key === "plugin.bare._enabled");
    expect(bareEnabled?.value).toBe(false);
    expect(bareEnabled?.isChanged).toBe(false);
    expect(bareEnabled?.caption).toBe("events, annotations · disabled");

    const pendingEnabled = rows.find(
      (r) => r.key === "plugin.pending-one._enabled"
    );
    expect(pendingEnabled?.value).toBe(false);
    expect(pendingEnabled?.caption).toBe("actions · pending approval");

    // Disabled plugin can update _chats and be re-enabled via _enabled.
    expect(
      await preparePluginSettingChange(
        "plugin.bare._chats",
        " wa:1 , tg:2, wa:1 ",
        pluginsDir,
        dataRoot
      ).commit()
    ).toEqual({
      after: "wa:1, tg:2",
      before: null,
      default: null,
      label: "Bare Plugin: Allowed chats",
    });
    expect(readPluginAllowedChats("bare", dataRoot)).toEqual(["wa:1", "tg:2"]);
    expect(
      listPluginSettingRows(pluginsDir, dataRoot).find(
        (r) => r.key === "plugin.bare._chats"
      )?.value
    ).toBe("wa:1, tg:2");

    // Clearing _chats via blank string or null restores unrestricted (null).
    expect(
      await preparePluginSettingChange(
        "plugin.bare._chats",
        "   ",
        pluginsDir,
        dataRoot
      ).commit()
    ).toEqual({
      after: null,
      before: "wa:1, tg:2",
      default: null,
      label: "Bare Plugin: Allowed chats",
    });
    expect(readPluginAllowedChats("bare", dataRoot)).toBeNull();

    // Enabling a normal disabled plugin requires confirmation and succeeds when confirmed.
    expect(() =>
      preparePluginSettingChange(
        "plugin.bare._enabled",
        true,
        pluginsDir,
        dataRoot
      )
    ).toThrow(/needs your confirmation/);
    const enableChange = preparePluginSettingChange(
      "plugin.bare._enabled",
      true,
      pluginsDir,
      dataRoot,
      { confirmed: true }
    );
    expect(await enableChange.commit()).toEqual({
      after: true,
      before: false,
      default: false,
      label: "Bare Plugin",
    });
    expect(
      listPluginSettingRows(pluginsDir, dataRoot).find(
        (r) => r.key === "plugin.bare._enabled"
      )?.caption
    ).toBe("events, annotations");

    // Strictly refuses changing _enabled on a plugin that is pendingApproval (true, false, or null reset)
    // so setting false cannot strip pendingApproval and unlock a subsequent enable.
    expect(() =>
      preparePluginSettingChange(
        "plugin.pending-one._enabled",
        false,
        pluginsDir,
        dataRoot
      )
    ).toThrow(/pending approval.*bun life plugin enable pending-one --yes/);

    expect(() =>
      preparePluginSettingChange(
        "plugin.pending-one._enabled",
        true,
        pluginsDir,
        dataRoot
      )
    ).toThrow(/pending approval.*bun life plugin enable pending-one --yes/);

    expect(() =>
      preparePluginSettingChange(
        "plugin.pending-one._enabled",
        null,
        pluginsDir,
        dataRoot
      )
    ).toThrow(/pending approval.*bun life plugin enable pending-one --yes/);

    // Invalid types for built-in rows are rejected.
    expect(() =>
      preparePluginSettingChange(
        "plugin.bare._enabled",
        "yes",
        pluginsDir,
        dataRoot
      )
    ).toThrow(/expects a boolean/);
    expect(() =>
      preparePluginSettingChange("plugin.bare._chats", 42, pluginsDir, dataRoot)
    ).toThrow(/expects a string/);
  });

  test("listSettingsPlugins reports needsApproval, path-free errors, facts, and omits empty optional arrays", () => {
    const pluginsDir = makeTempDir();
    const secretsDir = makeTempDir();

    // 1. Folder dropped directly without approval -> needsApproval: true, isEnabled: false.
    const droppedDir = join(pluginsDir, "dropped-one");
    mkdirSync(droppedDir, { recursive: true });
    writeFileSync(
      join(droppedDir, "plugin.json"),
      JSON.stringify({
        capabilities: ["tools", "actions"],
        command: ["bun", "index.mjs"],
        id: "dropped-one",
        name: "Dropped One",
        permissions: {
          memoryRead: ["day"],
          network: ["api.github.com", "generativelanguage.googleapis.com"],
          secrets: ["API_KEY"],
        },
      })
    );

    // 2. Invalid manifest folder -> path-free error, isEnabled: false.
    const brokenDir = join(pluginsDir, "broken-one");
    mkdirSync(brokenDir, { recursive: true });
    writeFileSync(join(brokenDir, "plugin.json"), "{bad-json");

    // 3. Missing plugin.json -> path-free error without leaking local directory path.
    const missingDir = join(pluginsDir, "missing-manifest");
    mkdirSync(missingDir, { recursive: true });

    // 4. Missing or empty capabilities -> plain update sentence, never a raw schema error.
    const noCapsDir = join(pluginsDir, "no-caps");
    mkdirSync(noCapsDir, { recursive: true });
    writeFileSync(
      join(noCapsDir, "plugin.json"),
      JSON.stringify({
        command: ["bun", "index.mjs"],
        id: "no-caps",
        name: "No Caps",
      })
    );
    const emptyCapsDir = join(pluginsDir, "empty-caps");
    mkdirSync(emptyCapsDir, { recursive: true });
    writeFileSync(
      join(emptyCapsDir, "plugin.json"),
      JSON.stringify({
        capabilities: [],
        command: ["bun", "index.mjs"],
        id: "empty-caps",
        name: "Empty Caps",
      })
    );

    const summaries = listSettingsPlugins(pluginsDir, secretsDir);
    const byId = new Map(summaries.map((s) => [s.id, s]));

    expect(byId.get("dropped-one")).toEqual({
      capabilities: ["tools", "actions"],
      id: "dropped-one",
      isEnabled: false,
      isPendingApproval: false,
      missingSecrets: ["API_KEY"],
      name: "Dropped One",
      needsApproval: true,
      reads: ["day"],
      talksTo: ["api.github.com", "Google"],
    });

    expect(byId.get("broken-one")).toEqual({
      error: "Its plugin.json file isn’t valid JSON.",
      id: "broken-one",
      isEnabled: false,
      isPendingApproval: false,
      name: "broken-one",
    });

    expect(byId.get("missing-manifest")).toEqual({
      error: "Its plugin.json file is missing.",
      id: "missing-manifest",
      isEnabled: false,
      isPendingApproval: false,
      name: "missing-manifest",
    });
    expect(byId.get("missing-manifest")?.error).not.toContain(pluginsDir);
    expect(byId.get("no-caps")).toEqual({
      error: "Update this plugin so it lists what it does.",
      id: "no-caps",
      isEnabled: false,
      isPendingApproval: false,
      name: "no-caps",
    });
    expect(byId.get("empty-caps")).toEqual({
      error: "Update this plugin so it lists what it does.",
      id: "empty-caps",
      isEnabled: false,
      isPendingApproval: false,
      name: "empty-caps",
    });
  });
});

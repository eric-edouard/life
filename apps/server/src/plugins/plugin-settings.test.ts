import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PluginSettingField } from "./contract";
import { PluginManifest, PluginSettingFieldSchema } from "./contract";
import {
  preparePluginSettingChange,
  listPluginSettingRows,
  pluginSettingsPath,
  readPluginSettings,
  writePluginSetting,
} from "./plugin-settings";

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
        entry: "index.mjs",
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

  test("listPluginSettingRows emits wire-compatible rows and changePluginSetting updates them", () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const pluginDir = join(pluginsDir, "acme");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, "plugin.json"),
      JSON.stringify({
        entry: "index.mjs",
        id: "acme",
        name: "Acme",
        settings: SAMPLE_FIELDS,
      })
    );
    writeFileSync(join(pluginDir, "index.mjs"), "export default {};\n");

    const rows = listPluginSettingRows(pluginsDir, dataRoot);
    expect(rows).toEqual([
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
        section: "developer",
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
        section: "developer",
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
        section: "developer",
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
        section: "developer",
        value: null,
      },
    ]);

    expect(
      preparePluginSettingChange(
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
});

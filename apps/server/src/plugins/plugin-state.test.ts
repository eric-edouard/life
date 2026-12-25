import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closePlugins, loadPlugins } from "./loader";
import {
  installPluginFromDir,
  listInstalledPlugins,
  readPluginState,
  removeInstalledPlugin,
  setPluginEnabled,
} from "./plugin-state";

const createdDirs: string[] = [];

function makeTempDir(prefix = "life-plugin-state-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function makeSourcePlugin(
  manifest: Record<string, unknown>,
  files: Record<string, string> = {}
): string {
  const dir = makeTempDir("life-plugin-src-");
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(manifest, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

afterEach(() => {
  closePlugins();
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("plugin-state lifecycle", () => {
  test("readPluginState returns empty disabled list when state.json is missing", () => {
    const pluginsDir = join(makeTempDir(), "plugins");
    expect(readPluginState(pluginsDir)).toEqual({ disabled: [] });
    expect(listInstalledPlugins(pluginsDir)).toEqual([]);
  });

  test("installPluginFromDir copies plugin, lists metadata without executing it, and supports --force", () => {
    const pluginsDir = makeTempDir();
    const markerPath = join(makeTempDir(), "should-not-run.txt");
    const src = makeSourcePlugin(
      {
        entry: "index.mjs",
        id: "lifecycle-esm",
        name: "Lifecycle ESM",
        permissions: {
          dataDir: true,
          network: ["api.example.com"],
          secrets: ["EXAMPLE_TOKEN"],
        },
      },
      {
        "index.mjs": `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(markerPath)}, "executed");
export default { id: "lifecycle-esm", name: "Lifecycle ESM" };
`,
      }
    );

    const installed = installPluginFromDir(src, { dir: pluginsDir });
    expect(installed).toEqual({
      dir: "lifecycle-esm",
      enabled: true,
      id: "lifecycle-esm",
      mode: "esm",
      name: "Lifecycle ESM",
      permissions: {
        dataDir: true,
        network: ["api.example.com"],
        secrets: ["EXAMPLE_TOKEN"],
      },
    });
    expect(existsSync(markerPath)).toBe(false);

    expect(listInstalledPlugins(pluginsDir)).toEqual([installed]);
    expect(existsSync(markerPath)).toBe(false);

    // Duplicate without force is refused.
    expect(() => installPluginFromDir(src, { dir: pluginsDir })).toThrow(
      /already installed/
    );

    // Overwrite succeeds with force: true.
    writeFileSync(
      join(src, "plugin.json"),
      JSON.stringify({
        entry: "index.mjs",
        id: "lifecycle-esm",
        name: "Lifecycle ESM v2",
      })
    );
    const updated = installPluginFromDir(src, { dir: pluginsDir, force: true });
    expect(updated.name).toBe("Lifecycle ESM v2");
    expect(listInstalledPlugins(pluginsDir)[0]?.name).toBe("Lifecycle ESM v2");
  });

  test("setPluginEnabled(false) causes loadPlugins to skip disabled plugin without executing it, and setPluginEnabled(true) re-enables it", async () => {
    const pluginsDir = makeTempDir();
    const markerPath = join(makeTempDir(), "loaded.txt");
    const src = makeSourcePlugin(
      {
        entry: "index.mjs",
        id: "lifecycle-toggle",
        name: "Lifecycle Toggle",
      },
      {
        "index.mjs": `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(markerPath)}, "loaded");
export default { id: "lifecycle-toggle", name: "Lifecycle Toggle" };
`,
      }
    );

    installPluginFromDir(src, { dir: pluginsDir });
    setPluginEnabled("lifecycle-toggle", false, pluginsDir);
    expect(readPluginState(pluginsDir)).toEqual({
      disabled: ["lifecycle-toggle"],
    });
    expect(listInstalledPlugins(pluginsDir)[0]?.enabled).toBe(false);

    const skippedRes = await loadPlugins(pluginsDir);
    expect(skippedRes.loaded).toEqual([]);
    expect(skippedRes.skipped).toEqual([
      { dir: "lifecycle-toggle", reason: "disabled" },
    ]);
    expect(existsSync(markerPath)).toBe(false);

    setPluginEnabled("lifecycle-toggle", true, pluginsDir);
    expect(readPluginState(pluginsDir)).toEqual({ disabled: [] });
    expect(listInstalledPlugins(pluginsDir)[0]?.enabled).toBe(true);

    const loadedRes = await loadPlugins(pluginsDir);
    expect(loadedRes.loaded).toEqual(["lifecycle-toggle"]);
    expect(loadedRes.skipped).toEqual([]);
    expect(readFileSync(markerPath, "utf-8")).toBe("loaded");
  });

  test("removeInstalledPlugin removes plugin folder, clears disabled state, and honours purgeData", () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const src = makeSourcePlugin(
      {
        command: ["bun", "server.mjs"],
        id: "lifecycle-sub",
        name: "Lifecycle Subprocess",
      },
      { "server.mjs": "console.log('ok');\n" }
    );

    installPluginFromDir(src, { dir: pluginsDir });
    setPluginEnabled("lifecycle-sub", false, pluginsDir);
    const pluginDataDir = join(dataRoot, "lifecycle-sub");
    mkdirSync(pluginDataDir, { recursive: true });
    writeFileSync(join(pluginDataDir, "cache.json"), "{}");

    // Remove without purgeData keeps plugin-data/<id>.
    expect(
      removeInstalledPlugin("lifecycle-sub", {
        dataDir: dataRoot,
        dir: pluginsDir,
        purgeData: false,
      })
    ).toBe(true);
    expect(existsSync(join(pluginsDir, "lifecycle-sub"))).toBe(false);
    expect(readPluginState(pluginsDir)).toEqual({ disabled: [] });
    expect(existsSync(pluginDataDir)).toBe(true);

    // Removing a non-existent plugin returns false, still purges data when requested.
    expect(
      removeInstalledPlugin("lifecycle-sub", {
        dataDir: dataRoot,
        dir: pluginsDir,
        purgeData: true,
      })
    ).toBe(false);
    expect(existsSync(pluginDataDir)).toBe(false);
  });

  test("refuses built-in plugin ids (money and built-in source names like notes)", () => {
    const pluginsDir = makeTempDir();
    const moneySrc = makeSourcePlugin(
      { entry: "index.mjs", id: "money", name: "Fake Money" },
      { "index.mjs": "export default { id: 'money', name: 'Fake Money' };" }
    );
    expect(() => installPluginFromDir(moneySrc, { dir: pluginsDir })).toThrow(
      /built-in id "money"/
    );

    const notesSrc = makeSourcePlugin(
      { entry: "index.mjs", id: "notes", name: "Fake Notes" },
      { "index.mjs": "export default { id: 'notes', name: 'Fake Notes' };" }
    );
    expect(() => installPluginFromDir(notesSrc, { dir: pluginsDir })).toThrow(
      /built-in id "notes"/
    );
  });

  test("refuses path traversal and symlink escapes before copying", () => {
    const pluginsDir = makeTempDir();
    const outsideDir = makeTempDir();
    const evilPath = join(outsideDir, "evil.mjs");
    writeFileSync(evilPath, "export default {};\n");

    const traversalSrc = makeSourcePlugin({
      entry: "../evil.mjs",
      id: "evil-traversal",
      name: "Evil Traversal",
    });
    expect(() =>
      installPluginFromDir(traversalSrc, { dir: pluginsDir })
    ).toThrow(/escapes plugin folder/);
    expect(existsSync(join(pluginsDir, "evil-traversal"))).toBe(false);

    const symlinkSrc = makeSourcePlugin({
      entry: "link.mjs",
      id: "evil-symlink",
      name: "Evil Symlink",
    });
    symlinkSync(evilPath, join(symlinkSrc, "link.mjs"));
    expect(() => installPluginFromDir(symlinkSrc, { dir: pluginsDir })).toThrow(
      /escapes plugin folder/
    );
    expect(existsSync(join(pluginsDir, "evil-symlink"))).toBe(false);
  });

  test("loadPlugins fails closed without throwing when state.json is malformed", async () => {
    const pluginsDir = makeTempDir();
    const markerPath = join(pluginsDir, "should-not-run.txt");
    const src = makeSourcePlugin(
      { entry: "index.mjs", id: "corrupt-state-probe", name: "Probe" },
      {
        "index.mjs": `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(markerPath)}, "ran");
export default { id: "corrupt-state-probe", name: "Probe" };`,
      }
    );
    installPluginFromDir(src, { dir: pluginsDir });
    writeFileSync(join(pluginsDir, "state.json"), "{not-valid-json");

    const result = await loadPlugins(pluginsDir);
    expect(result.loaded).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.dir).toBe(pluginsDir);
    expect(existsSync(markerPath)).toBe(false);
  });
});

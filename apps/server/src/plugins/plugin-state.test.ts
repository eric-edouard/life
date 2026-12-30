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
  setPluginPendingApproval,
  settlePluginApproval,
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
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "lifecycle-demo",
        name: "Lifecycle Demo",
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
export default { id: "lifecycle-demo", name: "Lifecycle Demo" };
`,
      }
    );

    const installed = installPluginFromDir(src, { dir: pluginsDir });
    expect(installed.installId).toBeString();
    expect(installed).toEqual({
      capabilities: ["tools"],
      dir: "lifecycle-demo",
      enabled: true,
      hasCommand: true,
      id: "lifecycle-demo",
      installId: installed.installId,
      name: "Lifecycle Demo",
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
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "lifecycle-demo",
        name: "Lifecycle Demo v2",
      })
    );
    const updated = installPluginFromDir(src, { dir: pluginsDir, force: true });
    expect(updated.name).toBe("Lifecycle Demo v2");
    expect(listInstalledPlugins(pluginsDir)[0]?.name).toBe("Lifecycle Demo v2");
  });

  test("setPluginEnabled(false) causes loadPlugins to skip disabled plugin without executing it, and setPluginEnabled(true) re-enables it", async () => {
    const pluginsDir = makeTempDir();
    const markerPath = join(makeTempDir(), "loaded.txt");
    const src = makeSourcePlugin(
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "lifecycle-toggle",
        name: "Lifecycle Toggle",
      },
      {
        "index.mjs": `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(markerPath)}, "loaded");
process.stdin.once("data",()=>console.log(JSON.stringify({id:1,result:{ id: "lifecycle-toggle", name: "Lifecycle Toggle" }})));
`,
      }
    );

    installPluginFromDir(src, { dir: pluginsDir });
    await setPluginEnabled("lifecycle-toggle", false, pluginsDir);
    expect(readPluginState(pluginsDir)).toMatchObject({
      disabled: ["lifecycle-toggle"],
    });
    expect(listInstalledPlugins(pluginsDir)[0]?.enabled).toBe(false);

    const skippedRes = await loadPlugins(pluginsDir);
    expect(skippedRes.loaded).toEqual([]);
    expect(skippedRes.skipped).toEqual([
      { dir: "lifecycle-toggle", reason: "disabled" },
    ]);
    expect(existsSync(markerPath)).toBe(false);

    await setPluginEnabled("lifecycle-toggle", true, pluginsDir);
    expect(readPluginState(pluginsDir)).toMatchObject({ disabled: [] });
    expect(listInstalledPlugins(pluginsDir)[0]?.enabled).toBe(true);

    const loadedRes = await loadPlugins(pluginsDir);
    expect(loadedRes.loaded).toEqual(["lifecycle-toggle"]);
    expect(loadedRes.skipped).toEqual([]);
    expect(readFileSync(markerPath, "utf-8")).toBe("loaded");
  });

  test("removeInstalledPlugin removes plugin folder, clears disabled state, and honours purgeData", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const src = makeSourcePlugin(
      {
        capabilities: ["payments"],
        command: ["bun", "server.mjs"],
        id: "lifecycle-sub",
        name: "Lifecycle Subprocess",
      },
      { "server.mjs": "console.log('ok');\n" }
    );

    installPluginFromDir(src, { dir: pluginsDir });
    await setPluginEnabled("lifecycle-sub", false, pluginsDir);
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
    expect(readPluginState(pluginsDir)).toMatchObject({ disabled: [] });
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

  test("allows example-bank plugin id while refusing built-in source ids like notes", () => {
    const pluginsDir = makeTempDir();
    const bankSrc = makeSourcePlugin(
      {
        capabilities: ["payments"],
        command: ["bun", "index.mjs"],
        id: "example-bank",
        name: "Example Bank",
      },
      {
        "index.mjs":
          "export default { id: 'example-bank', name: 'Example Bank' };",
      }
    );
    const installed = installPluginFromDir(bankSrc, {
      dir: pluginsDir,
      enabled: true,
    });
    expect(installed.id).toBe("example-bank");

    const notesSrc = makeSourcePlugin(
      {
        capabilities: ["source"],
        command: ["bun", "index.mjs"],
        id: "notes",
        name: "Fake Notes",
      },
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
      capabilities: ["tools"],
      command: ["../evil.mjs"],
      id: "evil-traversal",
      name: "Evil Traversal",
    });
    expect(() =>
      installPluginFromDir(traversalSrc, { dir: pluginsDir })
    ).toThrow(/escapes plugin folder/);
    expect(existsSync(join(pluginsDir, "evil-traversal"))).toBe(false);

    const symlinkSrc = makeSourcePlugin({
      capabilities: ["tools"],
      command: ["./link.mjs"],
      id: "evil-symlink",
      name: "Evil Symlink",
    });
    symlinkSync(evilPath, join(symlinkSrc, "link.mjs"));
    expect(() => installPluginFromDir(symlinkSrc, { dir: pluginsDir })).toThrow(
      /escapes plugin folder/
    );
    expect(existsSync(join(pluginsDir, "evil-symlink"))).toBe(false);
  });

  test("a failed force copy revokes the existing installation before replacing any files", () => {
    const dir = makeTempDir();
    const src = makeSourcePlugin({
      capabilities: ["tools"],
      id: "copy-demo",
      name: "Demo",
      command: ["bun", "server.mjs"],
    });
    const old = installPluginFromDir(src, { dir });
    const outside = join(makeTempDir(), "outside");
    writeFileSync(outside, "example");
    symlinkSync(outside, join(src, "unexpected"));
    expect(() => installPluginFromDir(src, { dir, force: true })).toThrow(
      /escapes plugin folder/
    );
    const state = readPluginState(dir);
    expect(state.disabled).toContain("copy-demo");
    expect(state.installs?.["copy-demo"]).not.toBe(old.installId);
  });

  test("loadPlugins fails closed without throwing when state.json is malformed", async () => {
    const pluginsDir = makeTempDir();
    const markerPath = join(pluginsDir, "should-not-run.txt");
    const src = makeSourcePlugin(
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "corrupt-state-probe",
        name: "Probe",
      },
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

  test("pending approval skips plugin fail-closed in loadPlugins, settles allow/deny, and preserves unrelated entries", async () => {
    const pluginsDir = makeTempDir();
    const markerA = join(makeTempDir(), "ran-a.txt");
    const markerB = join(makeTempDir(), "ran-b.txt");
    const srcA = makeSourcePlugin(
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "pending-alpha",
        name: "Pending Alpha",
      },
      {
        "index.mjs": `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(markerA)}, "ran");
process.stdin.once("data",()=>console.log(JSON.stringify({id:1,result:{ id: "pending-alpha", name: "Pending Alpha" }})));`,
      }
    );
    const srcB = makeSourcePlugin(
      {
        capabilities: ["tools"],
        command: ["bun", "index.mjs"],
        id: "pending-beta",
        name: "Pending Beta",
      },
      {
        "index.mjs": `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(markerB)}, "ran");
process.stdin.once("data",()=>console.log(JSON.stringify({id:1,result:{ id: "pending-beta", name: "Pending Beta" }})));`,
      }
    );

    installPluginFromDir(srcA, { dir: pluginsDir, enabled: false });
    installPluginFromDir(srcB, { dir: pluginsDir, enabled: false });
    setPluginPendingApproval(
      "pending-alpha",
      "dec_111111111111",
      "2026-12-25T10:00:00.000Z",
      pluginsDir,
      readPluginState(pluginsDir).installs?.["pending-alpha"]
    );
    setPluginPendingApproval(
      "pending-beta",
      "dec_222222222222",
      "2026-12-25T10:01:00.000Z",
      pluginsDir,
      readPluginState(pluginsDir).installs?.["pending-beta"]
    );

    // listInstalledPlugins reports pendingApproval + requestId without executing either plugin.
    const listed = listInstalledPlugins(pluginsDir);
    expect(listed.find((p) => p.id === "pending-alpha")).toMatchObject({
      enabled: false,
      pendingApproval: true,
      requestId: "dec_111111111111",
    });
    expect(listed.find((p) => p.id === "pending-beta")).toMatchObject({
      enabled: false,
      pendingApproval: true,
      requestId: "dec_222222222222",
    });

    // loadPlugins skips both as "pending approval" without executing them.
    const skipped = await loadPlugins(pluginsDir);
    expect(skipped.loaded).toEqual([]);
    expect(skipped.skipped).toEqual([
      { dir: "pending-alpha", reason: "pending approval" },
      { dir: "pending-beta", reason: "pending approval" },
    ]);
    expect(existsSync(markerA)).toBe(false);
    expect(existsSync(markerB)).toBe(false);

    // Fast-path no-op for unrelated requestId.
    expect(
      await settlePluginApproval("dec_999999999999", ["allow"], pluginsDir)
    ).toBeNull();

    // Settling alpha with "allow" enables alpha and preserves beta's pendingApproval.
    expect(
      await settlePluginApproval("dec_111111111111", ["allow"], pluginsDir)
    ).toEqual({ approved: true, id: "pending-alpha" });
    expect(readPluginState(pluginsDir)).toMatchObject({
      disabled: ["pending-beta"],
      pendingApproval: {
        "pending-beta": {
          requestedAt: "2026-12-25T10:01:00.000Z",
          requestId: "dec_222222222222",
        },
      },
    });

    // Explicitly toggling alpha preserves beta's pendingApproval.
    await setPluginEnabled("pending-alpha", false, pluginsDir);
    expect(readPluginState(pluginsDir).pendingApproval).toMatchObject({
      "pending-beta": {
        requestedAt: "2026-12-25T10:01:00.000Z",
        requestId: "dec_222222222222",
      },
    });
    await setPluginEnabled("pending-alpha", true, pluginsDir);

    // Settling beta with "deny" clears pendingApproval and keeps beta disabled.
    expect(
      await settlePluginApproval("dec_222222222222", ["deny"], pluginsDir)
    ).toEqual({ approved: false, id: "pending-beta" });
    expect(readPluginState(pluginsDir)).toMatchObject({
      disabled: ["pending-beta"],
    });

    // Now alpha loads and beta is skipped as "disabled".
    const afterSettle = await loadPlugins(pluginsDir);
    expect(afterSettle.loaded).toEqual(["pending-alpha"]);
    expect(afterSettle.skipped).toEqual([
      { dir: "pending-beta", reason: "disabled" },
    ]);
    expect(readFileSync(markerA, "utf-8")).toBe("ran");
    expect(existsSync(markerB)).toBe(false);

    // Removing a pending-approval plugin cleans its own entry while preserving unrelated pending approvals.
    setPluginPendingApproval(
      "pending-alpha",
      "dec_333333333333",
      "2026-12-25T10:02:00.000Z",
      pluginsDir,
      readPluginState(pluginsDir).installs?.["pending-alpha"]
    );
    setPluginPendingApproval(
      "pending-beta",
      "dec_444444444444",
      "2026-12-25T10:03:00.000Z",
      pluginsDir,
      readPluginState(pluginsDir).installs?.["pending-beta"]
    );
    expect(removeInstalledPlugin("pending-beta", { dir: pluginsDir })).toBe(
      true
    );
    expect(readPluginState(pluginsDir)).toMatchObject({
      disabled: ["pending-alpha"],
      pendingApproval: {
        "pending-alpha": {
          requestedAt: "2026-12-25T10:02:00.000Z",
          requestId: "dec_333333333333",
        },
      },
    });
  });
});

test("Side chat needs a declared key and an exclusive approved installation", async () => {
  const dir = makeTempDir();
  const chat = {
    url: "https://example.com/v1",
    model: "example-large",
    secret: "CHAT_KEY",
  };
  const manifest = {
    id: "side-chat",
    name: "Side chat",
    permissions: { secrets: ["CHAT_KEY"] },
    chat,
    capabilities: ["chat"],
  };
  for (const bad of [
    { chat: undefined },
    { chat: { ...chat, url: "http://example.com" } },
    { permissions: {} },
    { capabilities: [] },
    ...["model", "messages", "tools", "tool_choice", "stream"].map((k) => ({
      chat: { ...chat, request: { [k]: true } },
    })),
  ]) {
    expect(() =>
      installPluginFromDir(makeSourcePlugin({ ...manifest, ...bad }), { dir })
    ).toThrow();
  }
  const source = makeSourcePlugin(manifest);
  const old = installPluginFromDir(source, { dir, enabled: false });
  setPluginPendingApproval(
    manifest.id,
    "req_test",
    new Date().toISOString(),
    dir,
    old.installId
  );
  expect(listInstalledPlugins(dir)[0]?.enabled).toBe(false);
  await settlePluginApproval("req_test", ["allow"], dir);
  expect(listInstalledPlugins(dir)[0]?.enabled).toBe(true);
  const second = makeSourcePlugin({
    ...manifest,
    id: "side-chat-two",
    command: ["bun", "server.ts"],
  });
  expect(() => installPluginFromDir(second, { dir })).toThrow("other chat");
  await setPluginEnabled(manifest.id, false, dir);
  expect(installPluginFromDir(second, { dir }).enabled).toBe(true);
  await expect(setPluginEnabled(manifest.id, true, dir)).rejects.toThrow(
    "other chat"
  );
  removeInstalledPlugin(manifest.id, { dir, secretsDir: makeTempDir() });
  expect(
    installPluginFromDir(source, { dir, enabled: false }).installId
  ).not.toBe(old.installId);
});

test("setPluginEnabled refuses symlinked, replaced-symlink, and invalid plugin folders without stamping an installId", async () => {
  const root = makeTempDir();
  const pluginsDir = join(root, "plugins");
  const outside = join(root, "outside");
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(
    join(outside, "plugin.json"),
    JSON.stringify({
      capabilities: ["tools"],
      command: ["bun", "index.mjs"],
      id: "sym-plug",
      name: "Symlink Plugin",
    })
  );
  symlinkSync(outside, join(pluginsDir, "sym-plug"));

  expect(listInstalledPlugins(pluginsDir)[0]?.enabled).toBe(false);
  await expect(setPluginEnabled("sym-plug", true, pluginsDir)).rejects.toThrow(
    /symlinked plugin folder/
  );
  expect(readPluginState(pluginsDir).installs?.["sym-plug"]).toBeUndefined();

  // Missing plugin.json and mismatched manifest id are refused without stamping an installId.
  const emptyDir = join(pluginsDir, "empty-plug");
  mkdirSync(emptyDir, { recursive: true });
  await expect(
    setPluginEnabled("empty-plug", true, pluginsDir)
  ).rejects.toThrow();
  expect(readPluginState(pluginsDir).installs?.["empty-plug"]).toBeUndefined();

  const mismatchDir = join(pluginsDir, "mismatch-plug");
  mkdirSync(mismatchDir, { recursive: true });
  writeFileSync(
    join(mismatchDir, "plugin.json"),
    JSON.stringify({
      capabilities: ["tools"],
      command: ["bun", "index.mjs"],
      id: "other-id",
      name: "Mismatch",
    })
  );
  await expect(
    setPluginEnabled("mismatch-plug", true, pluginsDir)
  ).rejects.toThrow(/does not match folder/);
  expect(
    readPluginState(pluginsDir).installs?.["mismatch-plug"]
  ).toBeUndefined();

  // A previously approved plugin later replaced by a symlink is also refused.
  const swappedDir = join(pluginsDir, "swapped-plug");
  mkdirSync(swappedDir, { recursive: true });
  writeFileSync(
    join(swappedDir, "plugin.json"),
    JSON.stringify({
      capabilities: ["tools"],
      command: ["bun", "index.mjs"],
      id: "swapped-plug",
      name: "Swapped",
    })
  );
  await setPluginEnabled("swapped-plug", true, pluginsDir);
  await setPluginEnabled("swapped-plug", false, pluginsDir);
  rmSync(swappedDir, { force: true, recursive: true });
  symlinkSync(outside, swappedDir);
  await expect(
    setPluginEnabled("swapped-plug", true, pluginsDir)
  ).rejects.toThrow(/symlinked plugin folder/);
});

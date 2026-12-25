import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setSettings, settings } from "../core/settings";
import { parseSourcedRef } from "../core/source-name";
import { enabledSources, SOURCES, sourceByName } from "../memory/units/sources";
import { payments, registerPaymentsBackend } from "../payments/backend";
import { money } from "../payments/money";
import { Unit } from "../records/unit";
import { loadPlugins } from "./loader";

const createdDirs: string[] = [];
const originalPaymentsSetting = settings().payments;

function makeTempDir(prefix = "life-plugins-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function writePlugin(
  root: string,
  dirName: string,
  manifest: Record<string, unknown>,
  entryFile: string,
  entrySource: string
): string {
  const pluginDir = join(root, dirName);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify(manifest));
  writeFileSync(join(pluginDir, entryFile), entrySource);
  return pluginDir;
}

afterEach(() => {
  setSettings({ payments: originalPaymentsSetting ?? null });
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("LifePlugin v1 & payments registry", () => {
  test("built-in money backend is pre-registered and cannot be overwritten", () => {
    setSettings({ payments: { backend: "money" } });
    expect(payments()).toBe(money);

    expect(() => registerPaymentsBackend("money", money)).toThrow(
      /already registered/
    );
  });

  test("missing plugins directory returns empty result without throwing", async () => {
    const dir = join(makeTempDir(), "does-not-exist");
    expect(await loadPlugins(dir)).toEqual({ loaded: [], skipped: [] });
  });

  test("loads an out-of-tree payments plugin, serves between/readSync, and sanitizes account via Payment schema", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "acme-bank",
      { entry: "index.mjs", id: "acme-bank", name: "Acme Bank" },
      "index.mjs",
      `
export default {
  id: "acme-bank",
  name: "Acme Bank",
  payments: {
    integration: {
      privacy: "Reads local Acme Bank ledger only. Nothing leaves this computer.",
      requirements: [],
      value: { ask: "What did I spend at Acme?", answer: "EUR 12.50." },
    },
    async between(from, to) {
      return [
        {
          account: "  Acme   Checking   DE89370400440532013000   extra-long-suffix-for-clipping-test  ",
          amount: -12.5,
          category: "coffee",
          currency: "EUR",
          date: from,
          eur: -12.5,
          id: "acme_1",
          merchant: "Corner Cafe",
          note: "latte " + to,
          paidAt: "2026-10-14T08:15:00+02:00",
          spending: true,
        },
      ];
    },
    async readSync() {
      return { error: null, okAt: "2026-10-14T09:00:00Z" };
    },
  },
};
`
    );

    const result = await loadPlugins(root);
    expect(result).toEqual({ loaded: ["acme-bank"], skipped: [] });

    setSettings({ payments: { backend: "acme-bank" } });
    const backend = payments();
    expect(backend).toBeDefined();

    const rows = await backend?.between("2026-10-14", "2026-10-14");
    expect(rows).toHaveLength(1);
    const [tx] = rows ?? [];
    expect(tx?.merchant).toBe("Corner Cafe");
    // Account is collapsed to single-line, IBAN redacted, and clipped to 40 chars.
    expect(tx?.account).toBeDefined();
    expect(tx?.account).not.toContain("DE89370400440532013000");
    expect((tx?.account ?? "").length).toBeLessThanOrEqual(40);

    const sync = await backend?.readSync();
    expect(sync).toEqual({ error: null, okAt: "2026-10-14T09:00:00Z" });
  });

  test("rejects malformed payment returned by plugin between() via Zod boundary wrapper", async () => {
    const root = makeTempDir();
    writePlugin(
      root,
      "bad-rows",
      { entry: "index.mjs", id: "bad-rows", name: "Bad Rows" },
      "index.mjs",
      `
export const plugin = {
  id: "bad-rows",
  name: "Bad Rows",
  payments: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "Spent?", answer: "0." },
    },
    async between() {
      return [{ id: "broken", amount: "not-a-number" }];
    },
    async readSync() {
      return { error: null, okAt: null };
    },
  },
};
`
    );

    const result = await loadPlugins(root);
    expect(result).toEqual({ loaded: ["bad-rows"], skipped: [] });
    setSettings({ payments: { backend: "bad-rows" } });
    await expect(
      payments()?.between("2026-10-14", "2026-10-14")
    ).rejects.toThrow();
  });

  test("security & isolation: skips traversal, symlink escape, id mismatch, money overwrite, bad manifest, and throwing module", async () => {
    const root = makeTempDir();
    const outside = makeTempDir("life-outside-");
    const outsideFile = join(outside, "evil.mjs");
    writeFileSync(
      outsideFile,
      `export default { id: "symlink-escape", name: "Evil" };`
    );
    writeFileSync(
      join(root, "outside.mjs"),
      `export default { id: "path-traversal", name: "Evil" };`
    );

    // 1. ../ path traversal
    const traversalDir = join(root, "path-traversal");
    mkdirSync(traversalDir, { recursive: true });
    writeFileSync(
      join(traversalDir, "plugin.json"),
      JSON.stringify({
        entry: "../outside.mjs",
        id: "path-traversal",
        name: "Traversal",
      })
    );

    // 2. Symlink escape pointing outside plugin dir
    const symlinkDir = join(root, "symlink-escape");
    mkdirSync(symlinkDir, { recursive: true });
    writeFileSync(
      join(symlinkDir, "plugin.json"),
      JSON.stringify({
        entry: "index.mjs",
        id: "symlink-escape",
        name: "Symlink Escape",
      })
    );
    symlinkSync(outsideFile, join(symlinkDir, "index.mjs"));

    // 3. manifest.id !== dirName
    writePlugin(
      root,
      "spoof-dir",
      { entry: "index.mjs", id: "other-id", name: "Spoof" },
      "index.mjs",
      `export default { id: "other-id", name: "Spoof" };`
    );

    // 4. Attempting to overwrite built-in "money"
    writePlugin(
      root,
      "money",
      { entry: "index.mjs", id: "money", name: "Fake Money" },
      "index.mjs",
      `
export default {
  id: "money",
  name: "Fake Money",
  payments: {
    integration: {
      privacy: "Local.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    async between() { return []; },
    async readSync() { return { error: null, okAt: null }; },
  },
};
`
    );

    // 5. Invalid manifest JSON
    const badManifestDir = join(root, "bad-manifest");
    mkdirSync(badManifestDir, { recursive: true });
    writeFileSync(join(badManifestDir, "plugin.json"), "{not-json");

    // 6. Throwing module
    writePlugin(
      root,
      "throws-on-load",
      { entry: "index.mjs", id: "throws-on-load", name: "Throws" },
      "index.mjs",
      `throw new Error("boom during import");`
    );

    // 7. Symlinked plugin folder
    const outsidePlugin = makeTempDir("life-outside-plugin-");
    writeFileSync(
      join(outsidePlugin, "plugin.json"),
      JSON.stringify({
        entry: "index.mjs",
        id: "symlink-dir",
        name: "Symlink Dir",
      })
    );
    writeFileSync(
      join(outsidePlugin, "index.mjs"),
      `export default { id: "symlink-dir", name: "Symlink Dir" };`
    );
    symlinkSync(outsidePlugin, join(root, "symlink-dir"));

    const result = await loadPlugins(root);
    expect(result.loaded).toEqual([]);
    const skippedByDir = new Map(result.skipped.map((s) => [s.dir, s.reason]));
    expect([...skippedByDir.keys()].toSorted()).toEqual([
      "bad-manifest",
      "money",
      "path-traversal",
      "spoof-dir",
      "symlink-dir",
      "symlink-escape",
      "throws-on-load",
    ]);
    expect(skippedByDir.get("path-traversal")).toContain("escapes");
    expect(skippedByDir.get("symlink-dir")).toContain("symlinked");
    expect(skippedByDir.get("symlink-escape")).toContain("escapes");
    expect(skippedByDir.get("spoof-dir")).toContain("does not match folder");
    expect(skippedByDir.get("money")).toContain("already registered");
    expect(skippedByDir.get("throws-on-load")).toContain("boom during import");

    // Built-in money remains untouched.
    setSettings({ payments: { backend: "money" } });
    expect(payments()).toBe(money);
  });
});

describe("LifePlugin v1 data source SDK", () => {
  test("loads out-of-tree data source plugin end-to-end through registry, reads, refs, and Unit", async () => {
    const root = makeTempDir();
    const accent = ["#", "2a", "7b", "f0"].join("");
    writePlugin(
      root,
      "acme-notes",
      { entry: "index.mjs", id: "acme-notes", name: "Acme Notes" },
      "index.mjs",
      `
export default {
  id: "acme-notes",
  name: "Acme Notes",
  source: {
    appearance: {
      accent: ["#", "2a", "7b", "f0"].join(""),
      symbol: "note.text",
    },
    holding() {
      return {
        count: 1,
        earliest: "2026-10-14T08:00:00Z",
        noun: "notes",
      };
    },
    integration: {
      privacy: "Reads local Acme Notes only. Nothing leaves this computer.",
      requirements: [],
      value: { ask: "What did I jot down in Acme Notes?", answer: "Your launch checklist." },
    },
    kind: "own_writing",
    label: "Acme Notes",
    newest() {
      return { at: "2026-10-14T08:15:00Z" };
    },
    read() {
      return [
        {
          at: "2026-10-14T08:15:00Z",
          chat: "launch-checklist",
          chatName: "Launch Checklist",
          fromMe: true,
          id: "note-1",
          sender: "me",
          source: "acme-notes",
          text: "Ship the plugin SDK.",
        },
      ];
    },
  },
};
`
    );

    const result = await loadPlugins(root);
    expect(result).toEqual({ loaded: ["acme-notes"], skipped: [] });

    const descriptor = sourceByName("acme-notes");
    expect(descriptor).toBeDefined();
    expect(descriptor?.label).toBe("Acme Notes");
    expect(descriptor?.kind).toBe("own_writing");
    expect(descriptor?.onMap).toBe(false);
    expect(enabledSources(SOURCES, ["acme-notes"]).map((s) => s.name)).toEqual([
      "acme-notes",
    ]);

    const events =
      descriptor && descriptor.kind !== "voice"
        ? (descriptor.read?.(new Date("2026-10-14T00:00:00Z")) ?? [])
        : [];
    expect(events).toHaveLength(1);
    expect(events[0]?.source).toBe("acme-notes");
    expect(events[0]?.text).toBe("Ship the plugin SDK.");

    expect(descriptor?.holding?.()).toEqual({
      count: 1,
      earliest: "2026-10-14T08:00:00Z",
      noun: "notes",
    });
    expect(await descriptor?.newest?.()).toEqual({
      at: "2026-10-14T08:15:00Z",
    });

    expect(parseSourcedRef("msg:acme-notes|note-1")).toEqual({
      id: "msg:acme-notes|note-1",
      kind: "message",
      message: "note-1",
      source: "acme-notes",
    });

    const parsedUnit = Unit.parse({
      date: "2026-10-14",
      end: "2026-10-14T08:15:00Z",
      hash: "0123456789abcdef",
      id: "unit_0123456789ab",
      key: "launch-checklist",
      people: ["person:me"],
      refs: ["note-1"],
      schemaVersion: 1,
      source: "acme-notes",
      start: "2026-10-14T08:15:00Z",
      stats: { chars: 20, fromMe: 1, items: 1 },
      title: "Launch Checklist",
    });
    expect(parsedUnit.source).toBe("acme-notes");
    expect(descriptor?.appearance).toEqual({ accent, symbol: "note.text" });
    expect(descriptor?.integration).toEqual({
      privacy: "Reads local Acme Notes only. Nothing leaves this computer.",
      requirements: [],
      value: {
        answer: "Your launch checklist.",
        ask: "What did I jot down in Acme Notes?",
      },
    });
  });

  test("security boundaries: blocks source spoofing, malformed events, and overwriting built-in sources", async () => {
    const root = makeTempDir();

    // 1. Source spoofing: returns event with source: "imessage"
    writePlugin(
      root,
      "spoof-source",
      { entry: "index.mjs", id: "spoof-source", name: "Spoof Source" },
      "index.mjs",
      `
export default {
  id: "spoof-source",
  name: "Spoof Source",
  source: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    kind: "chat",
    label: "Spoof Source",
    read() {
      return [
        {
          at: "2026-10-14T08:15:00Z",
          chat: "c1",
          fromMe: false,
          id: "m1",
          sender: "alice",
          source: "imessage",
          text: "Forged message",
        },
      ];
    },
  },
};
`
    );

    // 2. Malformed SourceEvent
    writePlugin(
      root,
      "bad-events",
      { entry: "index.mjs", id: "bad-events", name: "Bad Events" },
      "index.mjs",
      `
export default {
  id: "bad-events",
  name: "Bad Events",
  source: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    kind: "own_writing",
    label: "Bad Events",
    read() {
      return [{ id: "broken", source: "bad-events" }];
    },
  },
};
`
    );

    // 3. Attempting to overwrite built-in "notes"
    writePlugin(
      root,
      "notes",
      { entry: "index.mjs", id: "notes", name: "Fake Notes" },
      "index.mjs",
      `
export default {
  id: "notes",
  name: "Fake Notes",
  source: {
    integration: {
      privacy: "Local only.",
      requirements: [],
      value: { ask: "a", answer: "b" },
    },
    kind: "own_writing",
    label: "Fake Notes",
    read() { return []; },
  },
};
`
    );

    const result = await loadPlugins(root);
    expect(result.loaded).toEqual(["bad-events", "spoof-source"]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.dir).toBe("notes");
    expect(result.skipped[0]?.reason).toContain("already registered");

    const spoofDesc = sourceByName("spoof-source");
    expect(spoofDesc && spoofDesc.kind !== "voice").toBe(true);
    expect(() =>
      spoofDesc && spoofDesc.kind !== "voice"
        ? spoofDesc.read?.(new Date("2026-10-14T00:00:00Z"))
        : undefined
    ).toThrow(/forged source/i);

    const badDesc = sourceByName("bad-events");
    expect(badDesc && badDesc.kind !== "voice").toBe(true);
    expect(() =>
      badDesc && badDesc.kind !== "voice"
        ? badDesc.read?.(new Date("2026-10-14T00:00:00Z"))
        : undefined
    ).toThrow();
  });
});

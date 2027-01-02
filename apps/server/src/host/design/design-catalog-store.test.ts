import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { rowsOf } from "../../core/jsonl";
import { OwnerChange } from "../../records/owner-change";
import { runCommander } from "../commands/cli-output";
import { buildDesignCommand } from "../commands/design-command";
import { OWNER_CHANGES } from "../health/owner-changes";
import { defaultBasics, DesignRevision } from "./design-basics";
import { designCatalogAt } from "./design-catalog-store";

const authorization = {
  allowedBy: "Test design change",
  from: "terminal" as const,
};

test("design basics have one default, serialized revisions, and undo survives reopening", async () => {
  const custom = ["ABCDEF", "123456"].map((hex) => `#${hex}`).join("/");
  const state = mkdtempSync(join(tmpdir(), "design-basics-"));
  try {
    const store = designCatalogAt(state);
    const initial = store.read();
    expect(initial.basics).toEqual(defaultBasics);
    await expect(
      store.change({ kind: "set", name: "unknown", value: "20" }, authorization)
    ).rejects.toThrow("Unknown");
    await expect(
      store.change(
        { kind: "set", name: "answer.body.size", value: "999" },
        authorization
      )
    ).rejects.toThrow("between");
    await expect(
      store.change(
        {
          kind: "set",
          name: "owner.background",
          value: custom.split("/")[1] ?? "",
        },
        authorization
      )
    ).rejects.toThrow("light/dark");
    await expect(
      store.change(
        { kind: "set", name: "owner.alignment", value: "left" },
        authorization
      )
    ).rejects.toThrow("right, center");
    await Promise.all([
      store.change(
        { kind: "set", name: "answer.body.size", value: "23" },
        authorization
      ),
      designCatalogAt(state).change(
        {
          kind: "set",
          name: "owner.background",
          value: custom,
        },
        authorization
      ),
    ]);
    const next = designCatalogAt(state).read();
    expect(next.basics["answer.body.size"]).toBe("23");
    expect(next.basics["owner.background"]).toBe(custom);
    expect(next.version).not.toBe(initial.version);
    await store.change({ kind: "undo" }, authorization);
    await store.change({ kind: "undo" }, authorization);
    const undone = store.read();
    expect(undone.basics).toEqual(initial.basics);
    expect(undone.version).not.toBe(initial.version);
    expect(
      readFileSync(join(state, "design-history.jsonl"), "utf8")
        .trim()
        .split("\n")
    ).toHaveLength(4);
    await expect(store.change({ kind: "undo" }, authorization)).rejects.toThrow(
      "No design change"
    );
  } finally {
    rmSync(state, { force: true, recursive: true });
  }
});

test("undo restores the exact former value after a bundled fallback refresh", async () => {
  const state = mkdtempSync(join(tmpdir(), "design-basics-"));
  const key = "answer.body.size";
  const before = defaultBasics[key];
  try {
    const store = designCatalogAt(state);
    await store.change({ kind: "set", name: key, value: "23" }, authorization);
    defaultBasics[key] = "23";
    await store.change({ kind: "undo" }, authorization);
    expect(store.read().basics[key]).toBe(before);
  } finally {
    if (before !== undefined) {
      defaultBasics[key] = before;
    }
    rmSync(state, { force: true, recursive: true });
  }
});

test("designResetAllIsOneUndo: resetAll resets multiple changed basics in one history entry, survives reopen and default refreshes, skips untouched keys, and restores all in one undo", async () => {
  const custom = ["ABCDEF", "123456"].map((hex) => `#${hex}`).join("/");
  const state = mkdtempSync(join(tmpdir(), "design-reset-all-"));
  const changedKey = "answer.body.size";
  const untouchedKey = "thread.turnGap";
  const changedDefaultBefore = defaultBasics[changedKey];
  const untouchedDefaultBefore = defaultBasics[untouchedKey];
  try {
    const store = designCatalogAt(state);
    // Already at defaults: resetAll is a no-op and appends no empty undo step.
    const unchanged = await store.change({ kind: "resetAll" }, authorization);
    expect(unchanged.basics).toEqual(defaultBasics);
    await expect(store.change({ kind: "undo" }, authorization)).rejects.toThrow(
      "No design change"
    );

    await store.change(
      { kind: "set", name: changedKey, value: "23" },
      authorization
    );
    await store.change(
      {
        kind: "set",
        name: "owner.background",
        value: custom,
      },
      authorization
    );
    const reset = await store.change({ kind: "resetAll" }, authorization);
    expect(reset.basics).toEqual(defaultBasics);
    const lines = readFileSync(join(state, "design-history.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(3);
    const entry = DesignRevision.parse(JSON.parse(lines[2] ?? "{}"));
    expect(entry.kind).toBe("resetAll");
    if (entry.kind !== "resetAll") {
      throw new Error("Expected resetAll revision");
    }
    expect(Object.keys(entry.previous).sort()).toEqual([
      changedKey,
      "owner.background",
    ]);
    expect(entry.previous[changedKey]).toBe("23");
    expect(entry.previous["owner.background"]).toBe(custom);
    expect(entry.values[changedKey]).toBe(changedDefaultBefore);
    expect(entry.values[untouchedKey]).toBeUndefined();

    // After a bundled default refresh, untouched keys take the new default, reset keys keep reset-time defaults,
    // and reopening + one undo restores the exact pre-reset custom values.
    defaultBasics[changedKey] = "21";
    defaultBasics[untouchedKey] = "24";
    const reopened = designCatalogAt(state);
    expect(reopened.read().basics[changedKey]).toBe(changedDefaultBefore);
    expect(reopened.read().basics[untouchedKey]).toBe("24");
    const undone = await reopened.change({ kind: "undo" }, authorization);
    expect(undone.basics[changedKey]).toBe("23");
    expect(undone.basics["owner.background"]).toBe(custom);
    expect(undone.basics[untouchedKey]).toBe("24");

    // Concurrent set + resetAll serialize cleanly under the file lock.
    await Promise.all([
      reopened.change(
        { kind: "set", name: changedKey, value: "22" },
        authorization
      ),
      designCatalogAt(state).change({ kind: "resetAll" }, authorization),
    ]);
    expect(
      readFileSync(join(state, "design-history.jsonl"), "utf8")
        .trim()
        .split("\n")
    ).toHaveLength(6);
  } finally {
    if (changedDefaultBefore !== undefined) {
      defaultBasics[changedKey] = changedDefaultBefore;
    }
    if (untouchedDefaultBefore !== undefined) {
      defaultBasics[untouchedKey] = untouchedDefaultBefore;
    }
    rmSync(state, { force: true, recursive: true });
  }
});

test("design-cli-basic-writes: validated CLI changes use one history and audit writer", async () => {
  const run = (args: string[]) => runCommander(buildDesignCommand, args);
  const store = designCatalogAt();
  const before = rowsOf(OWNER_CHANGES, OwnerChange).length;
  expect(
    await run([
      "set",
      "answer.body.size",
      "23",
      "--said",
      "Make the text larger",
    ])
  ).toBe(0);
  expect(store.read().basics["answer.body.size"]).toBe("23");
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
    act: "design",
    allowedBy: "Make the text larger",
    from: "terminal",
  });
  expect(await run(["undo", "--said", "Undo that"])).toBe(0);
  expect(await run(["reset-all", "--said", "Reset the design"])).toBe(0);
  const afterReset = rowsOf(OWNER_CHANGES, OwnerChange).length;
  expect(afterReset).toBeGreaterThan(before);
  expect(await run(["reset-all", "--said", "Reset again"])).toBe(0);
  expect(rowsOf(OWNER_CHANGES, OwnerChange)).toHaveLength(afterReset);
  for (const args of [
    ["set", "answer.body.size", "999", "--said", "Too large"],
    ["set", "answer.body.size", "23"],
    ["undo", "--said", " "],
  ]) {
    expect(await run(args)).toBe(2);
  }
  expect(rowsOf(OWNER_CHANGES, OwnerChange)).toHaveLength(afterReset);
});

test("design-audit-state-isolation: a custom catalog keeps its audit in that same state directory", async () => {
  const state = mkdtempSync(join(tmpdir(), "design-audit-"));
  const before = rowsOf(OWNER_CHANGES, OwnerChange).length;
  try {
    await designCatalogAt(state).change(
      { kind: "set", name: "answer.body.size", value: "23" },
      authorization
    );
    const audit: unknown = JSON.parse(
      readFileSync(join(state, "owner-changes.jsonl"), "utf8")
    );
    expect(audit).toMatchObject({
      act: "design",
      allowedBy: authorization.allowedBy,
      from: "terminal",
    });
    expect(rowsOf(OWNER_CHANGES, OwnerChange)).toHaveLength(before);
  } finally {
    rmSync(state, { force: true, recursive: true });
  }
});

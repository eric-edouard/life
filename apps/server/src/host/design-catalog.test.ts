import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultBasics } from "../records/design-basics";
import { designCatalogAt } from "./design-catalog";

test("design basics have one default, serialized revisions, and undo survives reopening", async () => {
  const custom = ["ABCDEF", "123456"].map((hex) => `#${hex}`).join("/");
  const state = mkdtempSync(join(tmpdir(), "design-basics-"));
  try {
    const store = designCatalogAt(state);
    const initial = store.read();
    expect(initial.basics).toEqual(defaultBasics);
    await expect(
      store.change({ kind: "set", name: "unknown", value: "20" })
    ).rejects.toThrow("Unknown");
    await expect(
      store.change({ kind: "set", name: "answer.body.size", value: "999" })
    ).rejects.toThrow("between");
    await expect(
      store.change({
        kind: "set",
        name: "owner.background",
        value: custom.split("/")[1] ?? "",
      })
    ).rejects.toThrow("light/dark");
    await expect(
      store.change({ kind: "set", name: "owner.alignment", value: "left" })
    ).rejects.toThrow("right, center");
    await Promise.all([
      store.change({ kind: "set", name: "answer.body.size", value: "23" }),
      designCatalogAt(state).change({
        kind: "set",
        name: "owner.background",
        value: custom,
      }),
    ]);
    const next = designCatalogAt(state).read();
    expect(next.basics["answer.body.size"]).toBe("23");
    expect(next.basics["owner.background"]).toBe(custom);
    expect(next.version).not.toBe(initial.version);
    await store.change({ kind: "undo" });
    await store.change({ kind: "undo" });
    const undone = store.read();
    expect(undone.basics).toEqual(initial.basics);
    expect(undone.version).not.toBe(initial.version);
    expect(
      readFileSync(join(state, "design-history.jsonl"), "utf8")
        .trim()
        .split("\n")
    ).toHaveLength(4);
    await expect(store.change({ kind: "undo" })).rejects.toThrow(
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
    await store.change({ kind: "set", name: key, value: "23" });
    defaultBasics[key] = "23";
    await store.change({ kind: "undo" });
    expect(store.read().basics[key]).toBe(before);
  } finally {
    if (before !== undefined) {
      defaultBasics[key] = before;
    }
    rmSync(state, { force: true, recursive: true });
  }
});

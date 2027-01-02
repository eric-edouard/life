import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { findRef, readsOnce } from "../memory/lookups/find-refs";
import { openById } from "../memory/reads/open-by-id";
import { parseRef } from "../memory/refs/refs";
import { extractThreadVisuals, readThreadVisual } from "./thread-visual-reads";

function makeThreadDb() {
  const db = new Database(":memory:");
  db.exec(`
    create table thread_entry (
      id integer primary key,
      answer text,
      refs text,
      answered_at text,
      deleted_at text
    );
  `);
  return db;
}

describe("life:visual:<entryId> systemic refs", () => {
  test("parses visual:<entryId> and zero-based visual:<entryId>:<index>, rejecting malformed forms", () => {
    expect(parseRef("visual:42")).toEqual({
      entryId: 42,
      id: "visual:42",
      index: 0,
      kind: "visual",
    });
    expect(parseRef("visual:42:1")).toEqual({
      entryId: 42,
      id: "visual:42:1",
      index: 1,
      kind: "visual",
    });
    expect("error" in parseRef("visual:0")).toBe(true);
    expect("error" in parseRef("visual:42:-1")).toBe(true);
    expect("error" in parseRef("visual:abc")).toBe(true);
  });

  test("extracts only closed valid visuals in zero-based order and resolves via openById", async () => {
    const db = makeThreadDb();
    const v0 = { fallback: "€32 spent", html: '<div class="card">€32</div>' };
    const v1 = { fallback: "2 places", html: '<div class="card">2</div>' };
    const answer = [
      "Here is your day.",
      `\`\`\`life:visual\n${JSON.stringify(v0)}\n\`\`\``,
      `\`\`\`life:visual\n${JSON.stringify(v1)}\n\`\`\``,
      // Unclosed fence must be rejected.
      `\`\`\`life:visual\n{"html":"<p>unclosed</p>","fallback":"unclosed"}`,
    ].join("\n");
    db.query(
      "insert into thread_entry (id, answer, refs, answered_at, deleted_at) values (42, ?, '[\"msg:whatsapp|ok\"]', '2026-12-22T00:00:00Z', null)"
    ).run(answer);
    // Incomplete (unanswered) entry must not resolve.
    db.query(
      "insert into thread_entry (id, answer, refs, answered_at, deleted_at) values (43, ?, '[]', null, null)"
    ).run(`\`\`\`life:visual\n${JSON.stringify(v0)}\n\`\`\``);
    // Deleted entry must not resolve.
    db.query(
      "insert into thread_entry (id, answer, refs, answered_at, deleted_at) values (44, ?, '[]', '2026-12-22T00:00:00Z', '2026-12-22T00:05:00Z')"
    ).run(`\`\`\`life:visual\n${JSON.stringify(v0)}\n\`\`\``);

    expect(extractThreadVisuals(answer)).toEqual([v0, v1]);
    expect(readThreadVisual(db, 42, 0)).toEqual(v0);
    expect(readThreadVisual(db, 42, 1)).toEqual(v1);
    expect(readThreadVisual(db, 42, 2)).toBeUndefined();
    expect(readThreadVisual(db, 43, 0)).toBeUndefined();
    expect(readThreadVisual(db, 44, 0)).toBeUndefined();
    // Privacy: entry citing a deleted ref must be hidden even when deleted_at is null.
    expect(
      readThreadVisual(db, 42, 0, new Set(["msg:whatsapp|ok"]))
    ).toBeUndefined();

    const reads = readsOnce(undefined, (id, idx) =>
      readThreadVisual(db, id, idx)
    );
    const hit = await findRef(
      { entryId: 42, id: "visual:42:1", index: 1, kind: "visual" },
      reads
    );
    expect(hit).toEqual({ found: true, kind: "visual", visual: v1 });

    const opened = await openById(
      "visual:42",
      undefined,
      undefined,
      () => Promise.resolve(""),
      reads
    );
    expect(opened).toEqual({ kind: "visual", visual: v0 });

    const missing = await openById(
      "visual:44",
      undefined,
      undefined,
      () => Promise.resolve(""),
      reads
    );
    expect(typeof missing === "string" ? missing : "").toContain(
      "visual not found"
    );
  });
});

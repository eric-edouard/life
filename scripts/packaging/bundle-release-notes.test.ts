import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import { copyReleaseNotes, fullReleaseNotesOf } from "./bundle-release-notes";

test("fullReleaseNotesOf strips verified tag header and keeps full untruncated notes past 8000 chars", () => {
  const longBody = Array.from(
    { length: 200 },
    (_, i) => `- Release improvement number ${i + 1} with full detail.`
  ).join("\n");
  expect(longBody.length).toBeGreaterThan(9000);
  const verified = [
    "Life v1.2.0",
    `Commit: ${"a".repeat(40)}`,
    "Since: v1.1.0",
    "Voice server contract: unchanged",
    "Independent privacy audit: safe",
    "",
    longBody,
    "",
  ].join("\n");
  const extracted = fullReleaseNotesOf(verified);
  expect(extracted).toBe(`${longBody}\n`);
  expect(extracted).not.toContain("Independent privacy audit:");
  expect(extracted).not.toContain("Commit:");
});

test("copyReleaseNotes writes untruncated notes when present and falls back to empty file on rehearsals", async () => {
  using dir = testWorkspace();
  const source = join(dir.path, "approved-notes.md");
  const outWithNotes = join(dir.path, "with-notes");
  const outFallback = join(dir.path, "fallback");

  await writeFile(source, "- First line\n- Second line\n", "utf-8");
  const written = await copyReleaseNotes(outWithNotes, source);
  expect(written).toBe(join(outWithNotes, "release-notes.md"));
  expect(await readFile(written, "utf-8")).toBe(
    "- First line\n- Second line\n"
  );

  const empty = await copyReleaseNotes(
    outFallback,
    join(dir.path, "missing.md")
  );
  expect(empty).toBe(join(outFallback, "release-notes.md"));
  expect(await readFile(empty, "utf-8")).toBe("");
});

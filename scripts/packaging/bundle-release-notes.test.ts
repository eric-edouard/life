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

test("copyReleaseNotes writes untruncated notes, allows unset local builds, and rejects missing or empty release files", async () => {
  using dir = testWorkspace();
  const source = join(dir.path, "approved-notes.md");
  const blank = join(dir.path, "empty-notes.md");
  const outWithNotes = join(dir.path, "with-notes");
  const outLocal = join(dir.path, "local");

  await writeFile(source, "- First line\n- Second line\n", "utf-8");
  const written = await copyReleaseNotes(outWithNotes, source);
  expect(written).toBe(join(outWithNotes, "release-notes.md"));
  expect(await readFile(written, "utf-8")).toBe(
    "- First line\n- Second line\n"
  );

  // Local dev build without LIFE_RELEASE_NOTES_FILE writes an empty file cleanly.
  const local = await copyReleaseNotes(outLocal, "");
  expect(local).toBe(join(outLocal, "release-notes.md"));
  expect(await readFile(local, "utf-8")).toBe("");

  // Release build with explicit LIFE_RELEASE_NOTES_FILE fails closed if missing or empty.
  await expect(
    copyReleaseNotes(join(dir.path, "missing"), join(dir.path, "missing.md"))
  ).rejects.toThrow("Release notes file not found");

  await writeFile(blank, "   \n", "utf-8");
  await expect(
    copyReleaseNotes(join(dir.path, "blank"), blank)
  ).rejects.toThrow("Release notes file is empty");
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  bundledReleaseNotesCandidates,
  MAX_BUNDLED_RELEASE_NOTES_BYTES,
  readBundledReleaseNotes,
} from "./bundled-release-notes";

const dirs: string[] = [];
const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-notes-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

describe("readBundledReleaseNotes", () => {
  test("prefers LIFE_RELEASE_NOTES_PATH override when present", () => {
    const dir = makeTempDir();
    const notesPath = join(dir, "custom-notes.md");
    writeFileSync(notesPath, "# Life 1.2.0\n\n- Faster updates\n");
    expect(
      readBundledReleaseNotes({
        envPath: notesPath,
        execPath: join(dir, "missing", "life"),
      })
    ).toBe("# Life 1.2.0\n\n- Faster updates");
  });

  test("resolves macOS app bundle Contents/Resources/release-notes.md from execPath", () => {
    const dir = makeTempDir();
    const macosBin = join(dir, "Life.app", "Contents", "MacOS", "Life");
    const resourcesDir = join(dir, "Life.app", "Contents", "Resources");
    mkdirSync(join(dir, "Life.app", "Contents", "MacOS"), { recursive: true });
    mkdirSync(resourcesDir, { recursive: true });
    writeFileSync(
      join(resourcesDir, "release-notes.md"),
      "Mac bundled full notes"
    );
    expect(readBundledReleaseNotes({ envPath: "", execPath: macosBin })).toBe(
      "Mac bundled full notes"
    );
  });

  test("resolves Windows app-dir resources/release-notes.md and release-notes.md beside execPath", () => {
    const dir = makeTempDir();
    const appDir = join(dir, "LifeWin");
    const resourcesDir = join(appDir, "resources");
    mkdirSync(resourcesDir, { recursive: true });
    writeFileSync(
      join(resourcesDir, "release-notes.md"),
      "Windows packaged resources notes"
    );
    expect(
      readBundledReleaseNotes({
        envPath: "",
        execPath: join(appDir, "life.exe"),
      })
    ).toBe("Windows packaged resources notes");

    const fallbackDir = join(dir, "LifeWinFlat");
    mkdirSync(fallbackDir, { recursive: true });
    writeFileSync(
      join(fallbackDir, "release-notes.md"),
      "Windows bundled full notes"
    );
    expect(
      readBundledReleaseNotes({
        envPath: "",
        execPath: join(fallbackDir, "life.exe"),
      })
    ).toBe("Windows bundled full notes");
  });

  test("returns undefined cleanly when file is missing or empty", () => {
    const dir = makeTempDir();
    const emptyPath = join(dir, "empty.md");
    writeFileSync(emptyPath, "   \n  ");
    expect(
      readBundledReleaseNotes({
        envPath: emptyPath,
        execPath: join(dir, "nope", "life"),
      })
    ).toBeUndefined();
    expect(
      readBundledReleaseNotes({
        envPath: join(dir, "does-not-exist.md"),
        execPath: join(dir, "nope", "life"),
      })
    ).toBeUndefined();
  });

  test("caps read size at 64 KiB for oversized files", () => {
    const dir = makeTempDir();
    const bigPath = join(dir, "big.md");
    writeFileSync(bigPath, "A".repeat(MAX_BUNDLED_RELEASE_NOTES_BYTES + 4096));
    const result = readBundledReleaseNotes({
      envPath: bigPath,
      execPath: join(dir, "nope", "life"),
    });
    expect(result).toBeDefined();
    expect(Buffer.byteLength(result ?? "", "utf8")).toBe(
      MAX_BUNDLED_RELEASE_NOTES_BYTES
    );
  });

  test("lists deduplicated candidates in priority order", () => {
    const candidates = bundledReleaseNotesCandidates({
      envPath: "/tmp/override.md",
      execPath: "/Applications/Life.app/Contents/MacOS/Life",
    });
    expect(candidates[0]).toBe("/tmp/override.md");
    expect(candidates).toContain(
      "/Applications/Life.app/Contents/Resources/release-notes.md"
    );
  });
});

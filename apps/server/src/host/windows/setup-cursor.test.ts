import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isSetupCursor,
  readSetupCursor,
  SETUP_CURSOR_VALUES,
  setupCursorFileOf,
  writeSetupCursor,
} from "./setup-cursor";

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-cursor-"));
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

describe("Windows durable setup cursor", () => {
  test("returns null when missing, corrupted, or outside the allowlist", () => {
    const dir = makeDir();
    expect(readSetupCursor(dir)).toBeNull();

    writeFileSync(setupCursorFileOf(dir), "{not json", "utf-8");
    expect(readSetupCursor(dir)).toBeNull();

    writeFileSync(
      setupCursorFileOf(dir),
      JSON.stringify({ step: "agents" }),
      "utf-8"
    );
    expect(readSetupCursor(dir)).toBeNull();
    expect(isSetupCursor("agents")).toBe(false);
    expect(isSetupCursor("")).toBe(false);
    expect(isSetupCursor(null)).toBe(false);
  });

  test("persists allowlisted values atomically, distinguishes done from missing, and clears cleanly", () => {
    const dirA = makeDir();
    const dirB = makeDir();

    for (const step of SETUP_CURSOR_VALUES) {
      expect(isSetupCursor(step)).toBe(true);
      writeSetupCursor(step, dirA);
      expect(readSetupCursor(dirA)).toBe(step);
      expect(readSetupCursor(dirB)).toBeNull();
    }

    // No temp files left behind.
    expect(readdirSync(dirA)).toEqual(["setup-cursor.json"]);

    writeSetupCursor("done", dirA);
    expect(readSetupCursor(dirA)).toBe("done");

    writeSetupCursor(null, dirA);
    expect(readSetupCursor(dirA)).toBeNull();
  });
});

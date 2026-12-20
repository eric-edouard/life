import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR } from "../../core/clock";
import { pilotBuild } from "./pilot-build";

test("one host learns a newer external build without a desktop release", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-"));
  const at = Date.parse("2026-01-02T00:00:00Z");
  let reads = 0;
  let build = "20260101.1320";
  const read = () => {
    reads++;
    return Promise.resolve({
      build,
      expires: build.startsWith("https")
        ? "2026-01-03T00:00:00Z"
        : "2026-01-02T01:30:00Z",
    });
  };
  try {
    expect(pilotBuild(dir, at, read)).toBeUndefined();
    expect(pilotBuild(dir, at, read)).toBeUndefined();
    await Promise.resolve();
    expect(pilotBuild(dir, at + 1, read)).toBe(build);
    expect(reads).toBe(1);
    build = "20260102.0020";
    pilotBuild(dir, at + HOUR, read);
    await Promise.resolve();
    expect(pilotBuild(dir, at + HOUR + 1, read)).toBe(build);
    expect(pilotBuild(dir, at + 1.5 * HOUR, read)).toBeUndefined();
    expect(reads).toBe(2);
    build = "https://example.invalid";
    pilotBuild(dir, at + 2 * HOUR, read);
    await Promise.resolve();
    expect(pilotBuild(dir, at + 2 * HOUR + 1, read)).toBeUndefined();
    pilotBuild(dir, at + 3 * HOUR, () => Promise.reject(new Error("offline")));
    await Promise.resolve();
    expect(pilotBuild(dir, at + 3 * HOUR + 1, read)).toBeUndefined();
    expect(reads).toBe(3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

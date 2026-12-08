import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOwnerOnly } from "./voice-server-call";

test("a file others can read is refused on the Mac and read on Windows, whose mode bits are not permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-secrets-"));
  const file = join(dir, "secrets.json");
  try {
    writeFileSync(file, "{}");
    chmodSync(file, 0o666);
    expect(() => readOwnerOnly(file, false)).toThrow("readable by others");
    expect(readOwnerOnly(file, true)).toBe("{}");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

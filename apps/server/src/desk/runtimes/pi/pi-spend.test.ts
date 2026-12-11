import { describe, expect, it, spyOn } from "bun:test";
import { appendFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPiSpentSince } from "./pi-connection";

const fs: typeof import("node:fs") = await import("node:fs");
const ROWS = 5000;
const INPUT = 10;
const TOTAL: number = ROWS * INPUT;
const MAX_APPEND_BYTES = 9000;
const SINCE = "2026-12-01T10:00:00Z";
const rowOf = (input = INPUT): string =>
  JSON.stringify({
    type: "message",
    timestamp: "2026-12-01T11:00:00Z",
    message: {
      role: "assistant",
      usage: {
        input,
        cacheWrite: 0,
        cacheRead: 2,
        output: 3,
        cost: { total: 0.1, totalFromProvider: true },
      },
    },
  });
const fixtureOf = async (): Promise<{
  file: string;
  [Symbol.asyncDispose]: () => Promise<void>;
}> => {
  const dir = await mkdtemp(join(tmpdir(), "pi-spend-"));
  const file = join(dir, "session.jsonl");
  await writeFile(
    file,
    `${Array.from({ length: ROWS }, () => rowOf()).join("\n")}\n`
  );
  return {
    file,
    [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }),
  };
};

describe("desk-pi-spend-incremental-cursor", () => {
  it("does no IO when unchanged and reads only appended bytes after growth", async () => {
    await using fixture = await fixtureOf();
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL);
    const read = spyOn(fs, "readSync");
    try {
      expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL);
      expect(read).not.toHaveBeenCalled();
      await appendFile(fixture.file, `{"type":\n${rowOf()}\n`);
      expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(
        TOTAL + INPUT
      );
      expect(
        read.mock.calls.reduce(
          (sum, call): number => sum + Number(Reflect.get(call, "3")),
          0
        )
      ).toBeLessThan(MAX_APPEND_BYTES);
    } finally {
      read.mockRestore();
    }
  });
  it("waits for a complete line and keeps totals private and windows separate", async () => {
    await using fixture = await fixtureOf();
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL);
    await appendFile(fixture.file, rowOf());
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL);
    await appendFile(fixture.file, "\n");
    const usage = readPiSpentSince(fixture.file, SINCE);
    expect(usage?.tokensIn).toBe(TOTAL + INPUT);
    Object.assign(usage ?? {}, { tokensIn: 0 });
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL + INPUT);
    expect(
      readPiSpentSince(fixture.file, "2026-12-02T00:00:00Z")
    ).toBeUndefined();
  });
  it("skips damaged rows and the cut-off row completed by session repair", async () => {
    await using fixture = await fixtureOf();
    const total: number = TOTAL + INPUT + INPUT;
    await appendFile(fixture.file, `{"type":\n${rowOf()}\n{"message":`);
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL + INPUT);
    // Repair adds a newline after the cut-off row; a later call must still count.
    await appendFile(fixture.file, `\n${rowOf()}\n`);
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(total);
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(total);
  });
  it("resets on truncation, replacement and removal", async () => {
    await using fixture = await fixtureOf();
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(TOTAL);
    await writeFile(fixture.file, `${rowOf()}\n`);
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(INPUT);
    await rename(fixture.file, `${fixture.file}.old`);
    await writeFile(fixture.file, `${rowOf()}\n${rowOf()}\n`);
    expect(readPiSpentSince(fixture.file, SINCE)?.tokensIn).toBe(INPUT + INPUT);
    await rm(fixture.file);
    expect(readPiSpentSince(fixture.file, SINCE)).toBeUndefined();
  });
});

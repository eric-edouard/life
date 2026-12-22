import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { newId, sameSecret, sha256Hasher, sha256Hex, sha256Of } from "./hash";

const TWO_IDS = /^agt_[0-9a-f]{12} dec_[0-9a-f]{12}$/;

test("a frozen copy makes the same ids on every run; his Life makes random ones", async () => {
  const run = async () => {
    const p = Bun.spawn(
      [
        "bun",
        "-e",
        `import { newId, sameSecret } from ${JSON.stringify(join(import.meta.dir, "hash.ts"))}; console.log(newId("agt"), newId("dec"));`,
      ],
      {
        env: { ...process.env, LIFE_NOW: "2026-03-01T10:00:00.000Z" },
        stdout: "pipe",
      }
    );
    return (await new Response(p.stdout).text()).trim();
  };
  const first = await run();
  expect(first).toMatch(TWO_IDS);
  expect(await run()).toBe(first);
  expect(newId("agt")).not.toBe(newId("agt"));
});

test("voice-token-hash-boundary: one byte comparator handles empty and multibyte secrets", () => {
  expect(sameSecret("", "")).toBe(false);
  expect(sameSecret("é", "ab")).toBe(false);
  expect(sameSecret("é", "é")).toBe(true);
  expect(
    sameSecret(Buffer.from("abcd", "hex"), Buffer.from("ABCD", "hex"))
  ).toBe(true);
  expect(sameSecret(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
});

test("one-shot and multipart SHA-256 preserve the standard digest and byte order", () => {
  const expected =
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  expect(sha256Hex("abc")).toBe(expected);
  expect(sha256Hex(new Uint8Array([97, 98, 99]).buffer)).toBe(expected);
  expect(
    sha256Hasher()
      .update("a")
      .update(new Uint8Array([98, 99]))
      .digest("hex")
  ).toBe(expected);
  expect(sha256Hasher().update("b").update("ac").digest("hex")).not.toBe(
    expected
  );
});

test("a large file's sha256 is the whole file's, and other work gets its turns while it is read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hash-"));
  const path = join(dir, "film.mp4");
  writeFileSync(path, "");
  truncateSync(path, 100_000_000);
  let turns = 0;
  const timer = setInterval(() => {
    turns += 1;
  }, 1);
  try {
    expect(await sha256Of(path)).toBe(sha256Hex(new Uint8Array(100_000_000)));
    expect(turns).toBeGreaterThan(5);
  } finally {
    clearInterval(timer);
    rmSync(dir, { recursive: true });
  }
});

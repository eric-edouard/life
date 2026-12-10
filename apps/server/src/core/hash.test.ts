import { expect, test } from "bun:test";
import { join } from "node:path";
import { newId } from "./hash";

const TWO_IDS = /^agt_[0-9a-f]{12} dec_[0-9a-f]{12}$/;

test("a frozen copy makes the same ids on every run; his Life makes random ones", async () => {
  const run = async () => {
    const p = Bun.spawn(
      [
        "bun",
        "-e",
        `import { newId } from ${JSON.stringify(join(import.meta.dir, "hash.ts"))}; console.log(newId("agt"), newId("dec"));`,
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

import { sameSecret } from "./hash";

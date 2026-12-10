import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maskCredentials, readCredentialFiles } from "./scrub-check";

// Built at run time, so this file never holds a credential-shaped string itself.
const KEY = `sk-ant-${"x".repeat(24)}`;
const dir = mkdtempSync(join(tmpdir(), "scrub-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

test("a committed credential is found by path, and masked in logs", () => {
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "leak.ts"), `const key = "${KEY}";\n`);
  writeFileSync(join(dir, "clean.ts"), "const key = process.env.KEY;\n");
  git("add", ".");
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    expect(readCredentialFiles(["."])).toEqual(["leak.ts"]);
  } finally {
    process.chdir(cwd);
  }
  expect(maskCredentials(`failed: ${KEY} rejected`)).toBe(
    "failed: [credential] rejected"
  );
});

test("Resend, Fly, Stripe, Slack, Google and npm key shapes are masked; a near miss is not", () => {
  // regression case: scrub-new-credential-shapes
  // Made-up shapes, built by concatenation so no file holds one.
  const x = (n: number) => "a1B2".repeat(n).slice(0, n);
  for (const key of [
    `re_${x(8)}_${x(24)}`,
    `FlyV1 ${x(48)}`,
    `fo1_${x(32)}`,
    `sk_${"live"}_${x(24)}`,
    `rk_${"test"}_${x(24)}`,
    `xox${"b"}-${x(24)}`,
    `AI${"za"}${x(35)}`,
    `npm_${x(36)}`,
  ]) {
    expect(maskCredentials(`k=${key} end`)).toBe("k=[credential] end");
  }
  for (const nearMiss of [
    `re_${x(5)}`,
    `sk_live_${x(5)}`,
    `npm_${x(10)}`,
    "AIzaShort",
  ]) {
    expect(maskCredentials(nearMiss)).toBe(nearMiss);
  }
});

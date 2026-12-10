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

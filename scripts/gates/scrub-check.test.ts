import { expect, test as it } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";
import {
  credentialLines,
  maskCredentials,
  readCredentialFiles,
} from "./scrub-check";

// Built at run time, so this file never holds a credential-shaped string itself.
const KEY = `sk-ant-${"x".repeat(24)}`;

it("a committed credential is found by path, and masked in logs", () => {
  using ws = testWorkspace();
  const dir = ws.path;
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: dir });
  git("init", "-q");
  writeFileSync(join(dir, "leak.ts"), `const key = "${KEY}";\n`);
  writeFileSync(join(dir, "clean.ts"), "const key = process.env.KEY;\n");
  git("add", ".");
  expect(readCredentialFiles(["."], dir)).toStrictEqual(["leak.ts"]);
  expect(maskCredentials(`failed: ${KEY} rejected`)).toBe(
    "failed: [credential] rejected"
  );
});

it("Resend, Fly, Stripe, Slack, Google and npm key shapes are masked; a near miss is not", () => {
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

it("script-credentials-split-chunks-masked: every split and unterminated tail is masked before output", () => {
  const key = `hf_${"a".repeat(34)}`;
  for (let split = 1; split < key.length; split += 1) {
    let output = "";
    const lines = credentialLines((text) => {
      output += text;
    });
    lines.write(`é ${key.slice(0, split)}`);
    expect(output).toBe("");
    lines.write(`${key.slice(split)}\r\nlast ${key}`);
    lines.end();
    expect(output).toBe("é [credential]\r\nlast [credential]");
  }
  let output = "";
  const lines = credentialLines((text) => {
    output += text;
  });
  const begin = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  const end = ["-----END", "PRIVATE KEY-----"].join(" ");
  lines.write(`${begin}\nsecret-body\n${end}\nsafe\n`);
  lines.end();
  expect(maskCredentials(`${begin}\nsecret-body\n${end}`)).toBe("[credential]");
  expect(output).not.toContain("secret-body");
  expect(output).toEndWith("safe\n");
});

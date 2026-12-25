import { expect, test as it } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  credentialLines,
  homePathPatternOf,
  maskCredentials,
  readCredentialFiles,
  readHomePathFiles,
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

it("scrub-killed-grep-fails-closed: a git grep a signal kills fails the scan; a plain no-match passes", () => {
  // regression case: scrub-killed-grep-fails-closed
  using ws = testWorkspace();
  const bin = join(ws.path, "bin");
  mkdirSync(bin);
  const fakeGit = join(bin, "git");
  // Bun resolves a command from the PATH it started with, so the scan runs in a child that has the fake git first.
  const probe = join(ws.path, "probe.ts");
  writeFileSync(
    probe,
    `import { readCredentialFiles } from ${JSON.stringify(join(import.meta.dir, "scrub-check.ts"))};
try {
  console.log(JSON.stringify(readCredentialFiles(["."], ${JSON.stringify(ws.path)})));
} catch (e) {
  console.log(\`threw: \${(e as Error).message}\`);
}
`
  );
  const scan = (script: string): string => {
    writeFileSync(fakeGit, script);
    chmodSync(fakeGit, 0o755);
    return Bun.spawnSync([process.execPath, probe], {
      env: { ...Bun.env, PATH: `${bin}:${Bun.env.PATH}` },
      stderr: "pipe",
      stdout: "pipe",
    })
      .stdout.toString()
      .trim();
  };
  // Killed mid-scan: no exit code. Before Bun 1.5's types this read as "no hits".
  expect(scan("#!/bin/sh\nkill -9 $$\n")).toStartWith(
    "threw: scrub: git grep failed"
  );
  // Exit 1 is git grep's "nothing found".
  expect(scan("#!/bin/sh\nexit 1\n")).toBe("[]");
});

it("Resend, Fly, Stripe, Slack, Google and npm key shapes are masked; a near miss is not", () => {
  // regression case: scrub-new-credential-shapes
  // Made-up shapes, built by concatenation so no file holds one.
  const x = (n: number) => "a1B2".repeat(n).slice(0, n);
  for (const key of [
    `re_${x(8)}_${x(24)}`,
    `FlyV1 ${x(48)}`,
    `fo1_${x(32)}`,
    ["sk", "live", x(24)].join("_"),
    ["rk", "test", x(24)].join("_"),
    ["xox", `b-${x(24)}`].join(""),
    ["AI", "za", x(35)].join(""),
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

it("scrub catches the owner's home path in tracked files without flagging infrastructure domains or CI runners (#2862)", () => {
  using ws = testWorkspace();
  const dir = ws.path;
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], { cwd: dir });
  git("init", "-q");
  writeFileSync(
    join(dir, "leaked-mac.md"),
    "Run /Users/madeupowner/Work/life/tools/heavy.sh\n"
  );
  writeFileSync(
    join(dir, "leaked-win.md"),
    "Path C:\\Users\\madeupowner\\Life\n"
  );
  writeFileSync(
    join(dir, "clean-domain.md"),
    "Package com.madeupowner.life and feedback@madeupowner.com\n"
  );
  git("add", ".");
  expect(
    readHomePathFiles(["."], dir, undefined, "/Users/madeupowner")
  ).toStrictEqual(["leaked-mac.md", "leaked-win.md"]);
  expect(homePathPatternOf("/Users/runner")).toBeUndefined();
  expect(homePathPatternOf("/home/runner")).toBeUndefined();
});

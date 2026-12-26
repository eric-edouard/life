import { Database } from "bun:sqlite";
import { expect, test as it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  credentialLines,
  homePathPatternOf,
  maskCredentials,
  readCredentialFiles,
  readHomePathFiles,
  scanDirectory,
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

it("scanDirectory catches credentials, home paths, truth/ PII, and SQLite text outside a git repo, and passes when clean", async () => {
  using truthWs = testWorkspace();
  using targetWs = testWorkspace();
  const truthDir = join(truthWs.path, "truth");
  mkdirSync(truthDir, { recursive: true });
  writeFileSync(
    join(truthDir, "people.yaml"),
    `schemaVersion: 1
people:
  - id: me
    name: Zara Kestrel
    aliases: []
    handles:
      email: [zara@kestrel.example]
      phone: ["+33612345678"]
      whatsapp: []
    projects: []
  - id: niko
    name: Niko Halvorsen
    aliases: [NikoH]
    handles:
      email: []
      phone: ["+33698765432"]
      whatsapp: []
    projects: []
`
  );

  // Planted credential, home path, personal name + phone, SQLite text, and binary file.
  writeFileSync(join(targetWs.path, "secret.txt"), `token=${KEY}\n`);
  writeFileSync(
    join(targetWs.path, "path.md"),
    "See /Users/madeupuser/Documents/notes.md\n"
  );
  writeFileSync(
    join(targetWs.path, "chat.jsonl"),
    '{"text":"Call Niko Halvorsen at +33 6 98 76 54 32"}\n'
  );
  writeFileSync(
    join(targetWs.path, "blob.bin"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe])
  );
  const dbPath = join(targetWs.path, "archive.sqlite");
  const db = new Database(dbPath);
  try {
    db.run("CREATE TABLE messages (id INTEGER PRIMARY KEY, body TEXT)");
    db.run("INSERT INTO messages (body) VALUES (?)", [
      "Message from Zara Kestrel",
    ]);
  } finally {
    db.close();
  }

  const dirty = await scanDirectory(targetWs.path, {
    home: "/Users/madeupuser",
    truthDir,
  });
  expect(dirty.clean).toBe(false);
  expect(dirty.findings).toContainEqual({
    file: "secret.txt",
    kind: "credential",
  });
  expect(dirty.findings).toContainEqual({
    file: "path.md",
    kind: "home-path",
  });
  expect(dirty.findings).toContainEqual({
    file: "chat.jsonl",
    kind: "personal",
    term: "Niko Halvorsen",
  });
  expect(dirty.findings).toContainEqual({
    file: "chat.jsonl",
    kind: "personal",
    term: "33 6 98 76 54 32",
  });
  expect(dirty.findings).toContainEqual({
    file: "archive.sqlite",
    kind: "personal",
    term: "Zara Kestrel",
  });
  // Binary file was skipped without error.
  expect(dirty.findings.some((f) => f.file === "blob.bin")).toBe(false);

  // Scrub every finding and verify clean pass.
  writeFileSync(join(targetWs.path, "secret.txt"), "token=[credential]\n");
  writeFileSync(
    join(targetWs.path, "path.md"),
    "See /Users/synthetic/Documents/notes.md\n"
  );
  writeFileSync(
    join(targetWs.path, "chat.jsonl"),
    '{"text":"Call Synthetic Person Two at +15550000002"}\n'
  );
  const cleanDb = new Database(dbPath);
  try {
    cleanDb.run("UPDATE messages SET body = ?", [
      "Message from Synthetic Person One",
    ]);
  } finally {
    cleanDb.close();
  }

  const clean = await scanDirectory(targetWs.path, {
    home: "/Users/madeupuser",
    truthDir,
  });
  expect(clean).toStrictEqual({ clean: true, findings: [] });
});

it("mask-credentials-without-node-modules: mask CLI works with absent or half-populated node_modules", () => {
  // regression case: mask-credentials-without-node-modules
  // Outside the repo tree so Bun cannot walk up to the repo's own node_modules.
  const dir = mkdtempSync(join(tmpdir(), "mask-credentials-"));
  try {
    const script = join(dir, "mask-credentials.ts");
    copyFileSync(join(import.meta.dir, "mask-credentials.ts"), script);

    const run = () =>
      Bun.spawnSync([process.execPath, script, "--mask"], {
        cwd: dir,
        stdin: Buffer.from(`leaked: ${KEY}\n`),
        stderr: "pipe",
        stdout: "pipe",
      });

    // 1) Completely absent node_modules (before `bun install`).
    const absent = run();
    expect(absent.exitCode).toBe(0);
    expect(absent.stdout.toString()).toBe("leaked: [credential]\n");

    // 2) Empty node_modules/ directory (mid-`bun install`, when Bun disables auto-install).
    mkdirSync(join(dir, "node_modules"));
    const partial = run();
    expect(partial.exitCode).toBe(0);
    expect(partial.stdout.toString()).toBe("leaked: [credential]\n");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

import { expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import type { MainCommit } from "./merge-trace";
import {
  doorMergeMessageOf,
  pushedFileOf,
  readPushed,
  untracedOf,
} from "./merge-trace";

const H = "a".repeat(40);
const T = "b".repeat(40);
const commit = (sha: string, subject: string, body = ""): MainCommit => ({
  body,
  sha,
  subject,
});

test("merge trace: a squash without the door's trailer and an unrecorded direct commit are listed", () => {
  // regression case: merge-trace-lists-untraced
  const door = commit(
    "1",
    "Fix a thing (#12)",
    `${doorMergeMessageOf(H, T)}\n`
  );
  const button = commit("2", "Fix another (#13)", "* squashed commits");
  const pushed = commit("3", "docs: a line");
  const skipped = commit("4", "docs: pushed with --no-verify");
  const listed = untracedOf(
    [door, button, pushed, skipped],
    (sha) => sha === "3"
  );
  expect(listed.map((c) => c.sha)).toEqual(["2", "4"]);
  expect(doorMergeMessageOf(H, null)).toBe(`Merged-through-door: ${H} none`);
  expect(() => doorMergeMessageOf("abc", T)).toThrow("not a door trailer");
});

const repoWith = (dir: string, count: number) => {
  gitOut(dir, ["init", "-q", "-b", "main"]);
  return Array.from({ length: count }, (_, i) => {
    writeFileSync(join(dir, "f.txt"), String(i));
    gitOut(dir, ["add", "."]);
    gitOut(dir, [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-qm",
      `c${i}`,
    ]);
    return gitOut(dir, ["rev-parse", "HEAD"]).trim();
  });
};

test("merge trace: a later push's range never launders a commit an earlier push skipped the check for", () => {
  const dir = mkdtempSync(join(tmpdir(), "merge-trace-"));
  try {
    const [a, b, c] = repoWith(dir, 3);
    // b was pushed with --no-verify (nothing recorded); the next checked push moves main b..c.
    writeFileSync(pushedFileOf(dir), `${b}..${c} 2026-12-10T00:00:00Z\n`);
    const pushed = readPushed(dir);
    expect([a, b, c].map((sha) => pushed.has(String(sha)))).toEqual([
      false,
      false,
      true,
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("pre-push records each main range once its check passed, and nothing when it failed", () => {
  const dir = mkdtempSync(join(tmpdir(), "pre-push-"));
  try {
    const [a, b] = repoWith(dir, 2);
    const stubs = join(dir, "stubs");
    mkdirSync(stubs);
    const push = (checkExit: number) => {
      writeFileSync(
        join(stubs, "bun"),
        `#!/bin/sh\n[ "$1" = scripts/gates/outgoing.ts ] && exit ${checkExit}\nexit 0\n`
      );
      chmodSync(join(stubs, "bun"), 0o755);
      const env = { HOME: dir, PATH: `${stubs}:/usr/bin:/bin` };
      expect(env.PATH.startsWith(stubs)).toBe(true);
      return Bun.spawnSync(["sh", join(LIFE_CODE_DIR, ".githooks/pre-push")], {
        cwd: dir,
        env,
        stdin: Buffer.from(
          `refs/heads/main ${b} refs/heads/main ${a}\nrefs/heads/x ${b} refs/heads/x ${"0".repeat(40)}\n`
        ),
      }).exitCode;
    };
    expect(push(1)).toBe(1);
    expect(readPushed(dir).size).toBe(0);
    expect(push(0)).toBe(0);
    expect(readFileSync(pushedFileOf(dir), "utf8")).toStartWith(`${a}..${b} `);
    expect([...readPushed(dir)]).toEqual([String(b)]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

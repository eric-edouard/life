import "../../../test-data/only-in-tests";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CodexResolveResult } from "./codex-binary";
import { loginWithCodex } from "./codex-sign-in";

const fakeResolve = (): Promise<CodexResolveResult> =>
  Promise.resolve({
    binary: {
      identity: {
        ctimeMs: 0,
        dev: 0,
        ino: 0,
        mtimeMs: 0,
        path: "/stub/codex",
        sha256: "0".repeat(64),
        size: 0,
      },
      sourcePath: "/stub/codex",
      stagedPath: "/stub/codex",
    },
    ok: true,
    rejections: [],
  });

const signedIn = {
  code: 0,
  stdout: "Logged in using ChatGPT\n",
  timedOut: false,
};
const signedOut = { code: 1, stderr: "Not logged in", timedOut: false };

test("sign-in reuses Life's signed-in Codex home without opening a login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-codex-reuse-"));
  const ran: string[][] = [];
  let reused = 0;
  try {
    const code = await loginWithCodex({
      codexHome: join(dir, "codex"),
      onReused: () => {
        reused += 1;
      },
      resolveBinary: fakeResolve,
      runExec: (cmd) => {
        ran.push(cmd);
        return Promise.resolve(signedIn);
      },
    });
    expect(code).toBe(0);
    expect(reused).toBe(1);
    expect(ran).toEqual([["/stub/codex", "login", "status"]]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("a signed-out home gets one login, in that home alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-codex-login-"));
  const codexHome = join(dir, "codex");
  const ran: (string | undefined)[][] = [];
  try {
    const code = await loginWithCodex({
      codexHome,
      resolveBinary: fakeResolve,
      runExec: (cmd, opts) => {
        ran.push([cmd.slice(1).join(" "), opts?.env?.CODEX_HOME]);
        return Promise.resolve(cmd[2] === "status" ? signedOut : signedIn);
      },
    });
    expect(code).toBe(0);
    expect(ran).toEqual([
      ["login status", codexHome],
      ["login", codexHome],
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

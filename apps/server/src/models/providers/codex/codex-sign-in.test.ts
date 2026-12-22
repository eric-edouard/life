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

test("D4: loginWithCodex reuses signed-in personal & private homes and fires onReused without running login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-codex-reuse-"));
  const codexHome = join(dir, "codex");
  const ran: string[][] = [];
  let reused = 0;
  let secondSignIns = 0;
  try {
    const code = await loginWithCodex({
      codexHome,
      isOwn: true,
      onReused: () => {
        reused += 1;
      },
      onSecondSignIn: () => {
        secondSignIns += 1;
      },
      resolveBinary: fakeResolve,
      runExec: (cmd) => {
        ran.push(cmd);
        return Promise.resolve({
          code: 0,
          stdout: "Logged in using ChatGPT\n",
          timedOut: false,
        });
      },
    });
    expect(code).toBe(0);
    expect(reused).toBe(1);
    expect(secondSignIns).toBe(0);
    expect(ran).toEqual([
      ["/stub/codex", "login", "status"],
      ["/stub/codex", "login", "status"],
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("D4: loginWithCodex explains distinct auth context via onSecondSignIn before private memory login", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-codex-second-"));
  const codexHome = join(dir, "codex");
  const events: string[] = [];
  let statusCalls = 0;
  try {
    const code = await loginWithCodex({
      codexHome,
      isOwn: true,
      onReused: () => {
        events.push("reused");
      },
      onSecondSignIn: () => {
        events.push("second-sign-in");
      },
      resolveBinary: fakeResolve,
      runExec: (cmd, opts) => {
        const isPrivate = opts?.env?.CODEX_HOME === codexHome;
        if (cmd[2] === "status") {
          statusCalls += 1;
          events.push(isPrivate ? "status-private" : "status-personal");
          // Personal home is already signed in; private memory home needs its own login.
          return Promise.resolve({
            code: statusCalls === 1 ? 0 : 1,
            timedOut: false,
          });
        }
        events.push(isPrivate ? "login-private" : "login-personal");
        return Promise.resolve({ code: 0, timedOut: false });
      },
    });
    expect(code).toBe(0);
    expect(events).toEqual([
      "status-personal",
      "status-private",
      "second-sign-in",
      "login-private",
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
